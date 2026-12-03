'use strict';
/**
 * Member self-registration (change request 2026-12).
 *   1. An Admin or Record Officer creates a one-time registration link (with a QR code),
 *      optionally tied to an Equb group. Only the SHA-256 of the link token is stored.
 *   2. The applicant opens the link, enters their details, verifies the Chapa payout
 *      account, uploads a photo of themselves and of their ID, chooses a password, reads
 *      and signs the member agreement. Submitting uses up the link.
 *   3. A Record Officer or Admin reviews the application (photos, ID, details) and approves
 *      or rejects it. Approval creates the member, the portal account (username = email),
 *      the signed contract and the group admission in one transaction, then emails the member.
 */
const crypto = require('crypto');
const QRCode = require('qrcode');
const db = require('../../core/db');
const config = require('../../config/env');
const settings = require('../../core/settings');
const notifier = require('../../core/notifier');
const images = require('../../core/images');
const audit = require('../audit/audit.service');
const auth = require('../auth/auth.service');
const authRepo = require('../auth/auth.repository');
const members = require('../members/members.service');
const contracts = require('../contracts/contracts.service');
const groups = require('../groups/groups.service');
const chapa = require('../chapa/chapa.service');
const { t } = require('../../core/i18n');
const { eatDate, toSqlDateTime } = require('../../core/time');
const { ValidationError, ConflictError, NotFoundError } = require('../../core/errors');

const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const joinUrl = (raw) => `${config().publicBaseUrl}/join.html?token=${raw}`;

// ---------- Invites ----------
async function createInvite({ groupId, note, days }, actor) {
  if (groupId) {
    const g = await groups.get(groupId);
    if (g.status !== 'OPEN') throw new ConflictError(`"${g.name}" has already started and is not accepting new members.`, { fields: { groupId: 'Choose a group that is still open.' } });
  }
  const validDays = days || (await settings.getInt('registration_link_days', 7));
  const raw = crypto.randomBytes(24).toString('hex');
  const expiresAt = toSqlDateTime(new Date(Date.now() + validDays * 86400000));
  const r = await db.query(
    'INSERT INTO registration_invites (token_hash, group_id, note, created_by, expires_at) VALUES (?, ?, ?, ?, ?)',
    [sha256(raw), groupId || null, note || null, actor.actorUserId, expiresAt],
  );
  await audit.record(actor, 'REGISTRATION_LINK_CREATED', 'registration_invites', r.insertId, { groupId: groupId || null, note: note || null, validDays }, 'SUCCESS');
  const link = joinUrl(raw);
  const qr = await QRCode.toDataURL(link, { errorCorrectionLevel: 'M', margin: 2, width: 320 });
  return { inviteId: r.insertId, link, qr, expiresAt };
}

function inviteStatus(i) {
  if (i.used_at) return 'USED';
  if (i.revoked_at) return 'REVOKED';
  if (new Date(i.expires_at) <= new Date()) return 'EXPIRED';
  return 'ACTIVE';
}

async function listInvites() {
  const rows = await db.query(
    `SELECT i.invite_id, i.group_id, i.note, i.created_at, i.expires_at, i.used_at, i.revoked_at, g.name AS group_name, u.username AS created_by_username,
            a.application_id, a.full_name AS applicant_name, a.status AS application_status
       FROM registration_invites i LEFT JOIN equb_groups g ON g.group_id = i.group_id LEFT JOIN users u ON u.user_id = i.created_by
       LEFT JOIN member_applications a ON a.invite_id = i.invite_id
      ORDER BY i.invite_id DESC LIMIT 200`,
  );
  return rows.map((i) => ({ ...i, status: inviteStatus(i) }));
}

async function revokeInvite(inviteId, actor) {
  const i = await db.one('SELECT * FROM registration_invites WHERE invite_id = ?', [inviteId]);
  if (!i) throw new NotFoundError('Link not found.');
  if (inviteStatus(i) !== 'ACTIVE') throw new ConflictError('Only an unused, unexpired link can be revoked.');
  await db.query('UPDATE registration_invites SET revoked_at = UTC_TIMESTAMP() WHERE invite_id = ?', [inviteId]);
  await audit.record(actor, 'REGISTRATION_LINK_REVOKED', 'registration_invites', inviteId, null, 'SUCCESS');
}

async function findUsableInvite(raw, conn) {
  if (!/^[a-f0-9]{48}$/.test(String(raw || ''))) throw new NotFoundError('This registration link is not valid.');
  const i = await db.one(`SELECT * FROM registration_invites WHERE token_hash = ?${conn ? ' FOR UPDATE' : ''}`, [sha256(raw)], conn);
  if (!i) throw new NotFoundError('This registration link is not valid.');
  const status = inviteStatus(i);
  if (status === 'USED') throw new ConflictError('This registration link has already been used. Each link works only once. Ask the office for a new link.');
  if (status === 'REVOKED') throw new ConflictError('This registration link was cancelled by the office. Ask for a new link.');
  if (status === 'EXPIRED') throw new ConflictError('This registration link has expired. Ask the office for a new link.');
  return i;
}

/** Public: what the join page needs to render the form. */
async function inviteInfo(raw) {
  const i = await findUsableInvite(raw);
  const group = i.group_id ? await groups.get(i.group_id) : null;
  const tpl = contracts.getTemplate('member');
  return {
    expiresAt: i.expires_at,
    group: group ? { name: group.name, contributionAmount: group.contribution_amount, cycleInterval: group.cycle_interval, startDate: group.start_date, maxMembers: group.max_members, memberCount: group.member_count } : null,
    contract: { version: tpl.version, text: tpl.text, hash: tpl.hash },
    banks: await chapa.listBanks(),
  };
}

/** Public: Chapa payout account check for the join page (link token required). */
async function verifyAccountForInvite(raw, account) {
  await findUsableInvite(raw);
  const r = await chapa.verifyAccount(account);
  return { verified: r.verified, reason: r.reason, bankName: r.bankName };
}

// ---------- Submission ----------
async function submit(raw, input, ctx) {
  await findUsableInvite(raw); // fail fast before storing files
  if (members.ageOn(input.dateOfBirth, eatDate()) < 18) {
    throw new ValidationError('Members must be at least 18 years old.', { fields: { dateOfBirth: 'Members must be at least 18 years old.' } });
  }
  auth.checkStrength(input.password);
  const email = input.email.trim().toLowerCase();
  const nid = input.nationalId.trim();
  await members.validateCandidate(nid, ctx.actor);
  if (await authRepo.findByEmail(email)) throw new ConflictError('This email address is already registered. Sign in instead, or use another email.', { fields: { email: 'This email address is already in use.' } });
  const dup = await db.one("SELECT application_id FROM member_applications WHERE status = 'PENDING' AND (national_id = ? OR email = ?) LIMIT 1", [nid, email]);
  if (dup) throw new ConflictError('An application with this national ID or email is already waiting for review.');

  const tpl = contracts.getTemplate('member');
  if (input.textHash !== tpl.hash) throw new ConflictError('The agreement text has changed. Reload the page, read the current agreement and sign again.');
  const acct = await chapa.verifyAccount(input.account);
  if (!acct.verified) throw new ValidationError(t('members.accountNotVerified'), { fields: { accountNumber: acct.reason } });

  const passwordHash = await auth.hashPassword(input.password);
  const files = [];
  try {
    files.push(images.store(input.photoDataUrl, 'photo', 'photo'));
    files.push(images.store(input.idPhotoDataUrl, 'idphoto', 'idPhoto'));
    const sig = contracts.storeSignature(input.signatureDataUrl, 'member');
    files.push(sig.ref);

    return await db.withTransaction(async (conn) => {
      const invite = await findUsableInvite(raw, conn); // locked: a link can be used only once
      const r = await db.query(
        `INSERT INTO member_applications (invite_id, group_id, full_name, national_id, phone, email, address, date_of_birth, chapa_account_details,
           password_hash, photo_ref, id_photo_ref, signature_ref, template_version, contract_text_hash, ip_address, user_agent, signed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP())`,
        [invite.invite_id, invite.group_id, input.fullName.trim(), nid, input.phone.trim(), email, input.address || null, input.dateOfBirth,
          acct.details, passwordHash, files[0], files[1], sig.ref, tpl.version, tpl.hash, ctx.ip, ctx.userAgent], conn,
      );
      await db.query('UPDATE registration_invites SET used_at = UTC_TIMESTAMP() WHERE invite_id = ?', [invite.invite_id], conn);
      await audit.record(ctx.actor, 'REGISTRATION_SUBMITTED', 'member_applications', r.insertId, { inviteId: invite.invite_id, groupId: invite.group_id, bank: acct.bankName, signatureSha256: sig.sha256 }, 'SUCCESS', conn);
      for (const role of ['RECORD_OFFICER', 'ADMIN']) {
        await notifier.portalToRole(role, 'REGISTRATION', 'New member registration to review',
          `${input.fullName.trim()} registered online and is waiting for approval. Open Self-Registration to check the photos and approve.`, conn);
      }
      await notifier.email(email, 'Registration received - Addis Digital Ekub',
        `Dear ${input.fullName.trim()},\n\nWe received your Ekub registration. A Record Officer will check your details and ID photo.\n`
        + `You will get another email when your registration is approved. After that you can sign in at ${config().publicBaseUrl}/login.html with this email address (${email}) and the password you chose.`, conn);
      return { applicationId: r.insertId };
    });
  } catch (e) {
    for (const f of files) { images.discard(f); contracts.discardSignature(f); }
    throw e;
  }
}

// ---------- Review ----------
const APP_SELECT = `
  SELECT a.application_id, a.invite_id, a.group_id, a.full_name, a.national_id, a.phone, a.email, a.address, a.date_of_birth,
         a.chapa_account_details, a.template_version, a.ip_address, a.signed_at, a.status, a.reviewed_at, a.review_note, a.member_id, a.submitted_at,
         g.name AS group_name, g.status AS group_status, u.username AS reviewed_by_username, i.note AS invite_note
    FROM member_applications a LEFT JOIN equb_groups g ON g.group_id = a.group_id LEFT JOIN users u ON u.user_id = a.reviewed_by
    JOIN registration_invites i ON i.invite_id = a.invite_id`;

function present(a) {
  const acct = chapa.decodeAccount(a.chapa_account_details);
  const { chapa_account_details: _omit, ...rest } = a;
  return { ...rest, payout_account: acct ? { bankCode: acct.bankCode, accountName: acct.accountName, accountNumberMasked: acct.accountNumber.replace(/.(?=.{4})/g, '*') } : null };
}

async function listApplications(status) {
  const rows = await db.query(`${APP_SELECT} ${status ? 'WHERE a.status = ?' : ''} ORDER BY a.status = 'PENDING' DESC, a.application_id DESC LIMIT 200`, status ? [status] : []);
  return rows.map(present);
}

async function getApplication(id) {
  const a = await db.one(`${APP_SELECT} WHERE a.application_id = ?`, [id]);
  if (!a) throw new NotFoundError('Application not found.');
  return present(a);
}

async function fileRef(id, kind) {
  const a = await db.one('SELECT photo_ref, id_photo_ref, signature_ref FROM member_applications WHERE application_id = ?', [id]);
  if (!a) throw new NotFoundError('Application not found.');
  return { photo: a.photo_ref, idphoto: a.id_photo_ref, signature: a.signature_ref }[kind] || null;
}

async function approve(id, actor) {
  return db.withTransaction(async (conn) => {
    const app = await db.one('SELECT * FROM member_applications WHERE application_id = ? FOR UPDATE', [id], conn);
    if (!app) throw new NotFoundError('Application not found.');
    if (app.status !== 'PENDING') throw new ConflictError(`This application was already ${app.status.toLowerCase()}.`);
    const created = await members.createFromApplication(app, actor, conn);
    let groupName = null;
    if (app.group_id) {
      await groups.addMember(app.group_id, created.memberId, actor, conn); // errors if the group started or is full
      groupName = (await groups.get(app.group_id)).name;
    }
    await members.setState(created.memberId, 'ACTIVE', actor, conn, { reason: 'self-registration approved' });
    await db.query("UPDATE member_applications SET status = 'APPROVED', reviewed_by = ?, reviewed_at = UTC_TIMESTAMP(), member_id = ? WHERE application_id = ?",
      [actor.actorUserId, created.memberId, id], conn);
    await audit.record(actor, 'REGISTRATION_APPROVED', 'member_applications', id, { memberId: created.memberId, contractId: created.contractId, groupId: app.group_id }, 'SUCCESS', conn);
    await audit.record(actor, 'MEMBER_REGISTERED', 'members', created.memberId, { memberCode: created.memberCode, selfRegistered: true, applicationId: id, groups: app.group_id ? [app.group_id] : [] }, 'SUCCESS', conn);
    await notifier.email(app.email, 'Your Ekub registration is approved',
      `Dear ${app.full_name},\n\nYour registration has been approved. Your member number is ${created.memberCode}.\n`
      + `${groupName ? `You have joined the group "${groupName}".\n` : 'The office will add you to an Equb group.\n'}`
      + `Sign in at ${config().publicBaseUrl}/login.html\nUsername: ${app.email}\nPassword: the password you chose when you registered.\n\n`
      + 'You will receive emails about your due payments, penalties, lottery results and payouts.', conn);
    return { memberId: created.memberId, memberCode: created.memberCode, username: app.email, groupJoined: groupName };
  });
}

async function reject(id, note, actor) {
  return db.withTransaction(async (conn) => {
    const app = await db.one('SELECT * FROM member_applications WHERE application_id = ? FOR UPDATE', [id], conn);
    if (!app) throw new NotFoundError('Application not found.');
    if (app.status !== 'PENDING') throw new ConflictError(`This application was already ${app.status.toLowerCase()}.`);
    await db.query("UPDATE member_applications SET status = 'REJECTED', reviewed_by = ?, reviewed_at = UTC_TIMESTAMP(), review_note = ? WHERE application_id = ?",
      [actor.actorUserId, note, id], conn);
    await audit.record(actor, 'REGISTRATION_REJECTED', 'member_applications', id, { reason: note }, 'SUCCESS', conn);
    await notifier.email(app.email, 'Your Ekub registration was not approved',
      `Dear ${app.full_name},\n\nYour registration could not be approved.\nReason: ${note}\n\nPlease contact the Addis Digital Ekub office. They can send you a new registration link.`, conn);
    return { ok: true };
  });
}

const pendingCount = async () => (await db.one("SELECT COUNT(*) AS n FROM member_applications WHERE status = 'PENDING'")).n;

module.exports = {
  createInvite, listInvites, revokeInvite, inviteInfo, verifyAccountForInvite, submit,
  listApplications, getApplication, fileRef, approve, reject, pendingCount,
};
