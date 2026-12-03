'use strict';
/**
 * Contracts module (Table 3.4): digital contract templates, electronic signature
 * capture via canvas pad, guarantor co-signature workflow (FR-6.2, FR-6.3), and
 * immutable archival with IP address, user agent, server timestamp and the
 * SHA-256 hash of the exact contract text shown at signing (Section 3.5.5.7).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('../../core/db');
const repo = require('./contracts.repository');
const signature = require('./signature');
const audit = require('../audit/audit.service');
const notifier = require('../../core/notifier');
const { t } = require('../../core/i18n');
const { eatDate } = require('../../core/time');
const { ValidationError, ConflictError, NotFoundError, ForbiddenError } = require('../../core/errors');

const TEMPLATES = {
  member: { version: 'MA-1.0', file: 'member-agreement-v1.txt' },
  guarantor: { version: 'GA-1.0', file: 'guarantor-agreement-v1.txt' },
};

const cache = {};
function getTemplate(type) {
  const tpl = TEMPLATES[type];
  if (!tpl) throw new NotFoundError('Unknown contract template.');
  if (!cache[type]) {
    const text = fs.readFileSync(path.join(__dirname, 'templates', tpl.file), 'utf8').replace(/\r\n/g, '\n');
    cache[type] = { type, version: tpl.version, text, hash: crypto.createHash('sha256').update(text, 'utf8').digest('hex') };
  }
  return cache[type];
}

/** The client must echo the hash of the text it displayed; a mismatch means a stale or altered text. */
function assertTextHash(type, clientHash) {
  const tpl = getTemplate(type);
  if (clientHash && clientHash !== tpl.hash) {
    throw new ConflictError('The contract text has changed since it was displayed. Reload and review the current version before signing.');
  }
  return tpl;
}

/** Used inside the member registration transaction (UC-02 step 9). Caller discards the file on rollback. */
async function signMemberContract(memberId, { signatureDataUrl, textHash }, ctx, conn) {
  const tpl = assertTextHash('member', textHash);
  const sig = signature.store(signatureDataUrl, 'member');
  try {
    const contractId = await repo.insertSigned({
      memberId, version: tpl.version, textHash: tpl.hash, signatureRef: sig.ref, ip: ctx.ip, userAgent: ctx.userAgent,
    }, conn);
    await audit.record(ctx.actor, 'CONTRACT_SIGNED', 'contracts', contractId, { memberId, template: tpl.version, textHash: tpl.hash, signatureSha256: sig.sha256 }, 'SUCCESS', conn);
    return { contractId, signatureRef: sig.ref };
  } catch (e) {
    signature.discard(sig.ref);
    throw e;
  }
}

/**
 * Self-registration: the applicant signed the agreement online (signature, IP, user agent
 * and time captured at submission). On approval the signed contract is recorded with
 * those original evidence fields.
 */
async function recordOnlineSignature(memberId, app, actor, conn) {
  const tpl = getTemplate('member');
  if (app.contract_text_hash !== tpl.hash) {
    throw new ConflictError('The member agreement has changed since this application was signed. Reject the application and send the applicant a new link.');
  }
  const contractId = await repo.insertSigned({
    memberId, version: app.template_version, textHash: app.contract_text_hash, signatureRef: app.signature_ref,
    ip: app.ip_address, userAgent: app.user_agent, signedAt: app.signed_at,
  }, conn);
  await audit.record(actor, 'CONTRACT_SIGNED', 'contracts', contractId, { memberId, template: app.template_version, textHash: app.contract_text_hash, signedOnline: true, applicationId: app.application_id }, 'SUCCESS', conn);
  return contractId;
}

/** POST /contracts/:memberId/sign - a member without an active signed contract signs it. */
async function signOwn(memberId, body, ctx) {
  let ref;
  try {
    return await db.withTransaction(async (conn) => {
      const existing = await repo.activeForMember(memberId, conn);
      if (existing) throw new ConflictError('This member already has a signed contract.');
      const out = await signMemberContract(memberId, body, ctx, conn);
      ref = out.signatureRef;
      return out;
    });
  } catch (e) {
    if (ref) signature.discard(ref);
    throw e;
  }
}

/** Read-only check: does the member have an early-winner payout not yet disbursed? */
const pendingEarlyWin = (memberId, conn) => db.one(
  `SELECT lr.round_id, p.payout_id, p.status, g.name AS group_name, r.round_number
     FROM lottery_results lr
     JOIN payouts p ON p.round_id = lr.round_id
     JOIN rounds r ON r.round_id = lr.round_id
     JOIN equb_groups g ON g.group_id = r.group_id
    WHERE lr.winner_member_id = ? AND lr.is_early_winner = 1 AND p.status IN ('PENDING_APPROVAL','APPROVED','DISBURSEMENT_FAILED','CANCELLED')
    ORDER BY lr.drawn_at LIMIT 1`,
  [memberId], conn,
);

/**
 * POST /contracts/:memberId/guarantor (FR-6.2, FR-6.3, BR-G-02, BR-G-03).
 * Captures the guarantor's identity and electronic co-signature and links it
 * to the early winner's contract.
 */
async function coSignGuarantor(memberId, body, ctx) {
  const members = require('../members/members.service'); // lazy: Members depends on Contracts
  const tpl = assertTextHash('guarantor', body.textHash);
  let sig;
  try {
    return await db.withTransaction(async (conn) => {
      const contract = await repo.activeForMember(memberId, conn);
      if (!contract) throw new ConflictError('The member has no signed contract.');
      if (contract.guarantor_signed_at) throw new ConflictError('A guarantor has already co-signed this member\'s contract.');
      const early = await pendingEarlyWin(memberId, conn);
      if (!early) throw new ConflictError('A guarantor is only required for an early winner awaiting payout.');

      const principal = await members.getMemberRow(memberId, conn);
      if (members.ageOn(body.dateOfBirth, eatDate()) < 18) {
        throw new ValidationError('A guarantor must be at least 18 years old.', { fields: { dateOfBirth: 'A guarantor must be at least 18 years old.' } });
      }
      if (principal.national_id === body.nationalId.trim()) throw new ValidationError('The member cannot act as their own guarantor.', { fields: { nationalId: 'Enter a different person.' } });

      const guarantor = await members.findOrCreateGuarantorPerson({
        fullName: body.fullName, nationalId: body.nationalId, phone: body.phone, address: body.address, dateOfBirth: body.dateOfBirth,
      }, ctx.actor, conn);

      const existing = await repo.activeGuaranteesBy(guarantor.member_id, memberId, conn);
      if (existing.length) {
        throw new ConflictError(`This person is already serving as guarantor for another active early winner (${existing[0].full_name}). BR-G-02.`);
      }
      sig = signature.store(body.signatureDataUrl, 'guarantor');
      await repo.setGuarantor(contract.contract_id, {
        guarantorMemberId: guarantor.member_id, textHash: tpl.hash, signatureRef: sig.ref, ip: ctx.ip, userAgent: ctx.userAgent,
      }, conn);
      await audit.record(ctx.actor, 'GUARANTOR_COSIGNED', 'contracts', contract.contract_id, {
        memberId, guarantorMemberId: guarantor.member_id, template: tpl.version, textHash: tpl.hash, signatureSha256: sig.sha256, payoutId: early.payout_id,
      }, 'SUCCESS', conn);
      await notifier.portalToRole('ADMIN', 'PAYOUT', 'Guarantor co-signed',
        `${principal.full_name} (${members.memberCode(memberId)}) now has a guarantor. Payout #${early.payout_id} for ${early.group_name} round ${early.round_number} can be reviewed.`, conn);
      return { contractId: contract.contract_id, guarantorMemberId: guarantor.member_id };
    });
  } catch (e) {
    if (sig) signature.discard(sig.ref);
    throw e;
  }
}

async function contractsFor(memberId) {
  return repo.listForMember(memberId);
}

/** Returns the absolute file path of a signature image the caller may view. */
async function signatureFile(ref, reqUser) {
  const owner = await repo.signatureOwner(ref);
  if (!owner) throw new NotFoundError('Signature not found.');
  if (reqUser.role === 'MEMBER' && owner.member_id !== reqUser.memberId) throw new ForbiddenError();
  const file = signature.resolve(ref);
  if (!file) throw new NotFoundError('Signature not found.');
  return file;
}

/** BR-B-02 / BR-P-03: activate the guarantor's joint liability and notify the guarantor. */
async function activateJointLiability(memberId, principalName, actor, conn) {
  const guarantor = await repo.guarantorFor(memberId, conn);
  await repo.activateLiability(memberId, conn);
  if (guarantor) {
    await notifier.sms(guarantor.phone, t('notifications.liabilityBody', { name: guarantor.full_name, principal: principalName }), conn);
    await audit.record(actor, 'GUARANTOR_LIABILITY_ACTIVATED', 'members', memberId, { guarantorMemberId: guarantor.member_id }, 'SUCCESS', conn);
  }
  return guarantor;
}

const hasGuarantorSignature = async (memberId, conn) => Boolean(await repo.guarantorFor(memberId, conn));
const activeContract = (memberId, conn) => repo.activeForMember(memberId, conn);

module.exports = {
  getTemplate, signMemberContract, signOwn, coSignGuarantor, contractsFor, signatureFile, activateJointLiability,
  hasGuarantorSignature, activeContract, pendingEarlyWin, discardSignature: signature.discard, recordOnlineSignature, storeSignature: signature.store,
};
