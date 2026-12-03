'use strict';
/**
 * Members module (Table 3.4): member CRUD, the member state machine
 *   PENDING -> ACTIVE -> AT_RISK -> FLAGGED -> BLACKLISTED, ACTIVE <-> AWARDED -> EXITED
 * national ID uniqueness validation, and Chapa account detail storage.
 * Registration (UC-02) persists member, user account, signature, contract and
 * group assignment in one database transaction.
 */
const crypto = require('crypto');
const db = require('../../core/db');
const repo = require('./members.repository');
const audit = require('../audit/audit.service');
const contracts = require('../contracts/contracts.service');
const groups = require('../groups/groups.service');
const chapa = require('../chapa/chapa.service');
const auth = require('../auth/auth.service');
const authRepo = require('../auth/auth.repository');
const { t } = require('../../core/i18n');
const images = require('../../core/images');
const notifier = require('../../core/notifier');
const config = require('../../config/env');
const { eatDate } = require('../../core/time');
const { ValidationError, ConflictError, NotFoundError } = require('../../core/errors');

const blacklist = () => require('../blacklist/blacklist.service'); // lazy: Blacklist depends on Members
const rounds = () => require('../rounds/rounds.service');

const memberCode = (id) => `M-${String(id).padStart(5, '0')}`;

const STATE_TRANSITIONS = {
  PENDING: ['ACTIVE'],
  ACTIVE: ['AT_RISK', 'AWARDED', 'EXITED', 'BLACKLISTED', 'FLAGGED'],
  AT_RISK: ['ACTIVE', 'AWARDED', 'FLAGGED', 'BLACKLISTED', 'EXITED'],
  FLAGGED: ['BLACKLISTED', 'AT_RISK', 'ACTIVE', 'AWARDED'],
  AWARDED: ['ACTIVE', 'AT_RISK', 'EXITED', 'BLACKLISTED', 'FLAGGED'],
  BLACKLISTED: ['ACTIVE', 'AWARDED', 'EXITED'],
  EXITED: ['ACTIVE'],
};

async function setState(memberId, to, actor, conn, details) {
  const m = await repo.lockById(memberId, conn);
  if (!m) throw new NotFoundError('Member not found.');
  if (m.state === to) return m.state;
  if (!(STATE_TRANSITIONS[m.state] || []).includes(to)) throw new ConflictError(`Member state cannot change from ${m.state} to ${to}.`);
  await repo.setState(memberId, to, conn);
  await audit.record(actor, `MEMBER_STATE_${to}`, 'members', memberId, { from: m.state, ...(details || {}) }, 'SUCCESS', conn);
  return to;
}

/**
 * Re-evaluates standing from the member's current overdue streak (computed by
 * the Contributions module). FLAGGED, BLACKLISTED, EXITED and PENDING are only
 * left through explicit actions.
 */
async function applyStanding(memberId, overdueStreak, actor, conn) {
  const m = await repo.lockById(memberId, conn);
  if (!m || ['PENDING', 'FLAGGED', 'BLACKLISTED', 'EXITED'].includes(m.state)) return m && m.state;
  let target;
  if (overdueStreak > 0) target = 'AT_RISK';
  else target = (await repo.hasActiveWin(memberId, conn)) ? 'AWARDED' : 'ACTIVE';
  if (target !== m.state) await setState(memberId, target, actor, conn, { overdueStreak });
  return target;
}

async function getMemberRow(memberId, conn) {
  const m = await repo.findById(memberId, conn);
  if (!m) throw new NotFoundError('Member not found.');
  return m;
}

function ageOn(dob, today) {
  const [y, mo, d] = dob.split('-').map(Number);
  const [ty, tm, td] = today.split('-').map(Number);
  return ty - y - ((tm < mo || (tm === mo && td < d)) ? 1 : 0);
}

/** FR-2.2 / UC-02 step 3: national ID uniqueness and blacklist absence. */
async function validateCandidate(nationalId, actor) {
  const nid = String(nationalId).trim();
  const existing = await repo.findByNationalId(nid);
  if (existing && (await blacklist().isMemberBlacklisted(existing.member_id))) {
    await audit.record(actor, 'REGISTRATION_BLOCKED_BLACKLIST', 'members', existing.member_id, null, 'FAILED');
    throw new ConflictError(t('members.blacklisted'), { fields: { nationalId: t('members.blacklisted') } });
  }
  if (existing && existing.person_type === 'MEMBER') {
    throw new ConflictError(t('members.duplicateId'), { fields: { nationalId: `${t('members.duplicateId')} (${memberCode(existing.member_id)})` }, memberId: existing.member_id });
  }
  return { available: true, existingGuarantor: Boolean(existing) };
}

function tempPassword() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  let s = '';
  const bytes = crypto.randomBytes(10);
  for (let i = 0; i < 10; i++) s += alphabet[bytes[i] % alphabet.length];
  return `${s}7`;
}

/** UC-02 Register Member with digital contract, payout account verification and group admission. */
async function register(input, ctx) {
  const actor = ctx.actor;
  const today = eatDate();
  if (ageOn(input.dateOfBirth, today) < 18) {
    throw new ValidationError('Members must be at least 18 years old.', { fields: { dateOfBirth: 'Members must be at least 18 years old.' } });
  }
  await validateCandidate(input.nationalId, actor);

  // UC-02 step 7: verify the payout account with Chapa (A4 blocks registration).
  const acct = await chapa.verifyAccount(input.account);
  if (!acct.verified) {
    throw new ValidationError(t('members.accountNotVerified'), { fields: { accountNumber: acct.reason } });
  }

  const email = input.email.trim().toLowerCase();
  if (await authRepo.findByEmail(email)) throw new ConflictError('This email address is already used by another account.', { fields: { email: 'This email address is already in use.' } });
  const password = tempPassword();
  const passwordHash = await auth.hashPassword(password);
  let signatureRef;
  // Optional photos taken by the Record Officer at the desk.
  const photoRef = input.photoDataUrl ? images.store(input.photoDataUrl, 'photo', 'photo') : null;
  let idPhotoRef = null;
  try { idPhotoRef = input.idPhotoDataUrl ? images.store(input.idPhotoDataUrl, 'idphoto', 'idPhoto') : null; } catch (e) { images.discard(photoRef); throw e; }

  try {
    const result = await db.withTransaction(async (conn) => {
      const nid = input.nationalId.trim();
      const existing = await repo.findByNationalId(nid, conn);
      let memberId;
      const data = {
        personType: 'MEMBER', fullName: input.fullName.trim(), nationalId: nid, phone: input.phone.trim(), address: input.address,
        dateOfBirth: input.dateOfBirth, state: 'PENDING', chapaAccountDetails: acct.details, chapaAccountVerified: true,
      };
      if (existing) { // a previously recorded guarantor becoming a member
        memberId = existing.member_id;
        await repo.promoteGuarantor(memberId, data, conn);
        await repo.setAccount(memberId, acct.details, true, conn);
      } else {
        memberId = await repo.insert(data, conn);
      }
      // Members sign in with their email address (change request 2026-12); the M-00000 code stays as the member number.
      const username = email;
      const userId = await authRepo.createUser({ username, email, passwordHash, role: 'MEMBER' }, conn);
      await repo.linkUser(memberId, userId, conn);
      if (photoRef || idPhotoRef) await repo.setPhotos(memberId, photoRef, idPhotoRef, conn);

      const signed = await contracts.signMemberContract(memberId, { signatureDataUrl: input.signatureDataUrl, textHash: input.textHash }, ctx, conn);
      signatureRef = signed.signatureRef;

      for (const groupId of [...new Set(input.groupIds)]) await groups.addMember(groupId, memberId, actor, conn);

      await setState(memberId, 'ACTIVE', actor, conn, { reason: 'contract signed and group assigned' });
      await audit.record(actor, 'MEMBER_REGISTERED', 'members', memberId, { memberCode: memberCode(memberId), groups: input.groupIds, contractId: signed.contractId, bank: acct.bankName }, 'SUCCESS', conn);
      await notifier.email(email, 'Welcome to Addis Digital Ekub',
        `Dear ${input.fullName.trim()},

You are now registered as an Ekub member (member number ${memberCode(memberId)}).
`
        + `Sign in at ${config().publicBaseUrl}/login.html with your email address ${email} and the temporary password the Record Officer gave you, then change it.

`
        + 'You will receive emails about your due payments, penalties, lottery results and payouts.', conn);
      return { memberId, memberCode: memberCode(memberId), username, temporaryPassword: password, contractId: signed.contractId };
    });
    return result;
  } catch (e) {
    images.discard(photoRef); images.discard(idPhotoRef);
    if (signatureRef) contracts.discardSignature(signatureRef);
    if (e && e.code === 'ER_DUP_ENTRY') throw new ConflictError(t('members.duplicateId'));
    throw e;
  }
}

/**
 * Self-registration approval: creates the member, portal account (username = email, the
 * password the applicant chose), photos and the contract the applicant signed online,
 * inside the caller's transaction. Group admission is done by the caller.
 */
async function createFromApplication(app, actor, conn) {
  const existing = await repo.findByNationalId(app.national_id, conn);
  if (existing && existing.person_type === 'MEMBER') throw new ConflictError(`${t('members.duplicateId')} (${memberCode(existing.member_id)})`);
  if (existing && (await blacklist().isMemberBlacklisted(existing.member_id, conn))) throw new ConflictError(t('members.blacklisted'));
  if (await authRepo.findByEmail(app.email)) throw new ConflictError('This email address is already used by another account.');
  const data = {
    personType: 'MEMBER', fullName: app.full_name, nationalId: app.national_id, phone: app.phone, address: app.address,
    dateOfBirth: app.date_of_birth, state: 'PENDING', chapaAccountDetails: app.chapa_account_details, chapaAccountVerified: true,
  };
  let memberId;
  if (existing) {
    memberId = existing.member_id;
    await repo.promoteGuarantor(memberId, data, conn);
    await repo.setAccount(memberId, app.chapa_account_details, true, conn);
  } else {
    memberId = await repo.insert(data, conn);
  }
  const userId = await authRepo.createUser({ username: app.email, email: app.email, passwordHash: app.password_hash, role: 'MEMBER' }, conn);
  await repo.linkUser(memberId, userId, conn);
  await repo.setPhotos(memberId, app.photo_ref, app.id_photo_ref, conn);
  const contractId = await contracts.recordOnlineSignature(memberId, app, actor, conn);
  return { memberId, userId, contractId, memberCode: memberCode(memberId) };
}

/** Contracts module: guarantor identity is stored as a Person (members row with person_type GUARANTOR). */
async function findOrCreateGuarantorPerson(g, actor, conn) {
  const nid = g.nationalId.trim();
  const existing = await repo.findByNationalId(nid, conn);
  if (existing) {
    if (await blacklist().isMemberBlacklisted(existing.member_id, conn)) throw new ConflictError('The nominated guarantor is on the platform blacklist.');
    return existing;
  }
  const id = await repo.insert({
    personType: 'GUARANTOR', fullName: g.fullName.trim(), nationalId: nid, phone: g.phone.trim(), address: g.address, dateOfBirth: g.dateOfBirth, state: 'ACTIVE',
  }, conn);
  await audit.record(actor, 'GUARANTOR_RECORDED', 'members', id, null, 'SUCCESS', conn);
  return repo.findById(id, conn);
}

/** Assign an existing member to another group (BR-M-01, BR-M-02, BR-M-03). */
async function assignToGroup(memberId, groupId, actor) {
  return db.withTransaction(async (conn) => {
    const m = await repo.lockById(memberId, conn);
    if (!m || m.person_type !== 'MEMBER') throw new NotFoundError('Member not found.');
    if (await blacklist().isMemberBlacklisted(memberId, conn)) throw new ConflictError(t('members.blacklisted'));
    if (!(await contracts.activeContract(memberId, conn))) throw new ConflictError('The member must sign the digital contract before joining a group (BR-M-02).');
    if (!m.chapa_account_verified) throw new ConflictError('The member\'s payout account must be verified before joining a group (BR-M-02).');
    const gmId = await groups.addMember(groupId, memberId, actor, conn);
    if (m.state === 'EXITED') await setState(memberId, 'ACTIVE', actor, conn, { reason: 'joined a new group' });
    return { gmId };
  });
}

/** BR-M-04 / BR-P-03: voluntary exit from a group. */
async function exitGroup(memberId, groupId, { reason, confirm }, actor) {
  return db.withTransaction(async (conn) => {
    const gm = await groups.membership(groupId, memberId, conn);
    if (!gm || gm.status !== 'ACTIVE') throw new NotFoundError('The member is not an active member of this group.');
    const m = await repo.lockById(memberId, conn);
    if (!confirm) {
      throw new ConflictError(gm.has_won
        ? 'This member has already received the pool. Exiting will blacklist the member and activate the guarantor\'s joint liability (BR-P-03). Confirm to continue.'
        : 'This member has not yet won. Exiting forfeits all contributions paid to this group (BR-M-04). Confirm to continue.',
      { requiresConfirmation: true, consequence: gm.has_won ? 'BLACKLIST' : 'FORFEIT' });
    }
    await groups.exitMember(gm.gm_id, conn);
    await audit.record(actor, 'GROUP_MEMBER_EXITED', 'group_members', gm.gm_id, { groupId, memberId, reason, consequence: gm.has_won ? 'BLACKLIST' : 'FORFEIT' }, 'SUCCESS', conn);
    if (gm.has_won) {
      await blacklist().addEntry(memberId, 'POST_PAYOUT_DEFAULT', `Withdrew from group #${groupId} after receiving a payout. ${reason}`, actor, conn);
      await contracts.activateJointLiability(memberId, m.full_name, actor, conn);
    } else if ((await repo.openMemberships(memberId, conn)) === 0 && !['BLACKLISTED', 'FLAGGED'].includes(m.state)) {
      await setState(memberId, 'EXITED', actor, conn, { reason: 'left last group' });
    }
    let removedRound = null;
    const group = await groups.lockById(groupId, conn);
    if (group && group.status === 'FROZEN') removedRound = await rounds().removeSurplusRound(group, actor, conn);
    return { ok: true, removedRound };
  });
}

/** Member state on group closure: EXITED when no other open memberships remain. */
async function onGroupClosed(groupId, actor, conn) {
  for (const { member_id: id } of await repo.membersOfGroup(groupId, conn)) {
    const m = await repo.lockById(id, conn);
    if (['ACTIVE', 'AWARDED', 'AT_RISK'].includes(m.state) && (await repo.openMemberships(id, conn)) === 0) {
      await setState(id, 'EXITED', actor, conn, { reason: 'cycle completed' });
    }
  }
}

async function updateContact(memberId, c, actor) {
  return db.withTransaction(async (conn) => {
    const m = await repo.lockById(memberId, conn);
    if (!m) throw new NotFoundError('Member not found.');
    await repo.updateContact(memberId, c, conn);
    await audit.record(actor, 'MEMBER_CONTACT_UPDATED', 'members', memberId, null, 'SUCCESS', conn);
  });
}

/** Staff add or replace a member's photo or ID photo. */
async function updatePhotos(memberId, { photoDataUrl, idPhotoDataUrl }, actor) {
  const photoRef = photoDataUrl ? images.store(photoDataUrl, 'photo', 'photo') : null;
  const idRef = idPhotoDataUrl ? images.store(idPhotoDataUrl, 'idphoto', 'idPhoto') : null;
  if (!photoRef && !idRef) throw new ValidationError('Choose a photo to upload.');
  await db.withTransaction(async (conn) => {
    const m = await repo.lockById(memberId, conn);
    if (!m) throw new NotFoundError('Member not found.');
    await repo.setPhotos(memberId, photoRef, idRef, conn);
    await audit.record(actor, 'MEMBER_PHOTOS_UPDATED', 'members', memberId, { photo: Boolean(photoRef), idPhoto: Boolean(idRef) }, 'SUCCESS', conn);
  });
  return { ok: true };
}

async function updatePayoutAccount(memberId, account, actor) {
  const acct = await chapa.verifyAccount(account);
  if (!acct.verified) throw new ValidationError(t('members.accountNotVerified'), { fields: { accountNumber: acct.reason } });
  return db.withTransaction(async (conn) => {
    const m = await repo.lockById(memberId, conn);
    if (!m) throw new NotFoundError('Member not found.');
    await repo.setAccount(memberId, acct.details, true, conn);
    await audit.record(actor, 'MEMBER_PAYOUT_ACCOUNT_UPDATED', 'members', memberId, { bank: acct.bankName }, 'SUCCESS', conn);
    return { verified: true, bankName: acct.bankName };
  });
}

async function profile(memberId) {
  const m = await getMemberRow(memberId);
  const acct = chapa.decodeAccount(m.chapa_account_details);
  return {
    ...m,
    member_code: memberCode(m.member_id),
    payout_account: acct ? { bankCode: acct.bankCode, accountName: acct.accountName, accountNumberMasked: acct.accountNumber.replace(/.(?=.{4})/g, '*') } : null,
    groups: await groups.groupsForMember(memberId),
    contracts: await contracts.contractsFor(memberId),
    blacklisted: await blacklist().isMemberBlacklisted(memberId),
  };
}

const list = (filters) => repo.list(filters);

module.exports = {
  memberCode, ageOn, setState, applyStanding, getMemberRow, validateCandidate, register, createFromApplication, findOrCreateGuarantorPerson,
  assignToGroup, exitGroup, onGroupClosed, updateContact, updatePhotos, updatePayoutAccount, profile, list,
  lockById: repo.lockById, hasActiveWin: repo.hasActiveWin,
};
