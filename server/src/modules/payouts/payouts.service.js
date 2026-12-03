'use strict';
/**
 * Payouts module (Table 3.4): payout queue, Admin approval gate, Chapa Transfer
 * API orchestration, payout receipt with transfer_ref, guarantor gate for early
 * winners, and DISBURSEMENT_FAILED handling (BR-P-01 - BR-P-04, FR-7.1 - FR-7.6).
 *
 * Approval is committed (status APPROVED, idempotency key fixed) before the
 * outbound Chapa call, so a crash or retry can never approve or disburse twice;
 * the transfer outcome and receipt are then committed atomically.
 */
const crypto = require('crypto');
const db = require('../../core/db');
const repo = require('./payouts.repository');
const chapa = require('../chapa/chapa.service');
const contracts = require('../contracts/contracts.service');
const rounds = require('../rounds/rounds.service');
const groups = require('../groups/groups.service');
const members = require('../members/members.service');
const audit = require('../audit/audit.service');
const notifier = require('../../core/notifier');
const receipts = require('../../core/receipts');
const { t } = require('../../core/i18n');
const { santimToEtbString } = require('../../core/money');
const { toSqlDateTime } = require('../../core/time');
const { ConflictError, NotFoundError, ForbiddenError } = require('../../core/errors');

async function gates(payout, conn) {
  const early = Boolean(payout.is_early_winner);
  const guarantorSigned = early ? await contracts.hasGuarantorSignature(payout.member_id, conn) : true;
  return {
    lotteryRecorded: Boolean(payout.result_hash),
    earlyWinner: early,
    guarantorSigned,
    accountVerified: Boolean(payout.chapa_account_verified),
    memberBlacklisted: payout.member_state === 'BLACKLISTED',
  };
}

async function detail(payoutId, user) {
  const p = await repo.findById(payoutId);
  if (!p) throw new NotFoundError('Payout not found.');
  if (user && user.role === 'MEMBER' && p.member_id !== user.memberId) throw new ForbiddenError();
  const acct = chapa.decodeAccount(p.chapa_account_details);
  const contractList = await contracts.contractsFor(p.member_id);
  const active = contractList.find((c) => c.status === 'SIGNED');
  const { chapa_account_details: _omit, ...safe } = p;
  return {
    payout: safe,
    gates: await gates(p),
    account: acct ? { bankCode: acct.bankCode, accountName: acct.accountName, accountNumberMasked: acct.accountNumber.replace(/.(?=.{4})/g, '*') } : null,
    guarantor: active && active.guarantor_member_id ? {
      name: active.guarantor_name, phone: active.guarantor_phone, signedAt: active.guarantor_signed_at, signatureRef: active.guarantor_sig_ref, jointLiabilityActive: Boolean(active.joint_liability_active),
    } : null,
  };
}

function assertGates(g, method) {
  if (!g.lotteryRecorded) throw new ConflictError('The lottery result for this round has not been recorded (BR-P-01).');
  if (g.memberBlacklisted) throw new ConflictError('The winner is blacklisted. The payout cannot be approved.');
  if (g.earlyWinner && !g.guarantorSigned) throw new ConflictError(t('payouts.guarantorMissing'), { gate: 'GUARANTOR' });
  if (method === 'CHAPA' && !g.accountVerified) throw new ConflictError(t('payouts.accountUnverified'), { gate: 'ACCOUNT' });
}

/** UC-08 / UC-09: Admin approves. CHAPA triggers the Transfer API immediately; CASH queues for a Record Officer. */
async function approve(payoutId, method, actor) {
  await db.withTransaction(async (conn) => {
    const locked = await repo.lockById(payoutId, conn);
    if (!locked) throw new NotFoundError('Payout not found.');
    if (locked.status !== 'PENDING_APPROVAL') throw new ConflictError(t('payouts.notPending'));
    const p = await repo.findById(payoutId, conn);
    assertGates(await gates(p, conn), method);
    const amount = await rounds.recomputePool(p.round_id, conn);
    if (amount <= 0) throw new ConflictError('The round pool is empty; nothing can be paid out.');
    await repo.update(payoutId, {
      status: 'APPROVED', disbursement_method: method, amount, approved_by: actor.actorUserId, approved_at: toSqlDateTime(),
      idempotency_key: locked.idempotency_key || `PAYOUT-${payoutId}-${crypto.randomBytes(6).toString('hex')}`,
    }, conn);
    await audit.record(actor, 'PAYOUT_APPROVED', 'payouts', payoutId, { method, amount }, 'SUCCESS', conn);
  });
  if (method === 'CHAPA') return disburseViaChapa(payoutId, actor);
  await notifier.portalToRole('RECORD_OFFICER', 'PAYOUT', 'Cash payout approved', `Payout #${payoutId} was approved for cash disbursement.`);
  return repo.findById(payoutId);
}

// Payouts whose Chapa transfer is running in this process (single-process deployment, Section 3.5.3.4).
const inFlight = new Set();
// An APPROVED Chapa payout untouched for this long is treated as interrupted (crash/restart).
const STALE_APPROVAL_MINUTES = 5;

/** FR-7.3 / FR-7.6 / NFR-REL-04: call the Transfer API with retries; record success or DISBURSEMENT_FAILED. */
async function disburseViaChapa(payoutId, actor) {
  if (inFlight.has(payoutId)) throw new ConflictError('A Chapa transfer for this payout is already in progress.');
  inFlight.add(payoutId);
  try {
    return await disburseOnce(payoutId, actor);
  } finally {
    inFlight.delete(payoutId);
  }
}

async function disburseOnce(payoutId, actor) {
  const p = await repo.findById(payoutId);
  if (p.status !== 'APPROVED' || p.disbursement_method !== 'CHAPA') throw new ConflictError('This payout is not approved for Chapa disbursement.');
  try {
    const { transferRef, attempts } = await chapa.transfer({
      account: p.chapa_account_details, amountSantim: Number(p.amount), idempotencyKey: p.idempotency_key,
      narration: `${p.group_name} round ${p.round_number}`,
    });
    await db.withTransaction(async (conn) => {
      const locked = await repo.lockById(payoutId, conn);
      if (locked.status !== 'APPROVED') return;
      await repo.update(payoutId, { attempts: locked.attempts + attempts }, conn);
      await finalize(conn, p, { transferRef, method: 'CHAPA', actor });
    });
  } catch (e) {
    const code = e.chapaCode || 'TRANSFER_ERROR';
    await db.withTransaction(async (conn) => {
      const locked = await repo.lockById(payoutId, conn);
      await repo.update(payoutId, { status: 'DISBURSEMENT_FAILED', failure_reason: `${code}: ${e.message}`.slice(0, 1000), attempts: locked.attempts + (e.attempts || 1) }, conn);
      await audit.record(actor, 'PAYOUT_DISBURSEMENT_FAILED', 'payouts', payoutId, { chapaCode: code, message: e.message }, 'FAILED', conn);
      await notifier.portalToRole('ADMIN', 'PAYOUT', t('notifications.payoutFailedTitle'), t('notifications.payoutFailedBody', { id: payoutId, code }), conn);
    });
  }
  return repo.findById(payoutId);
}

/** Shared completion: DISBURSED + permanent receipt + round PAID_OUT + winner notice + group closure check. */
async function finalize(conn, p, { transferRef, method, note, actor }) {
  await repo.update(p.payout_id, {
    status: 'DISBURSED', chapa_transfer_ref: transferRef || null, disbursed_at: toSqlDateTime(), disbursed_by: actor.actorUserId || null,
    disbursement_note: note || null, failure_reason: null,
  }, conn);
  const rc = await receipts.issuePayoutReceipt({ payoutId: p.payout_id, amount: Number(p.amount), transferRef }, conn);
  await rounds.transition(p.round_id, 'PAID_OUT', actor, conn, { payoutId: p.payout_id });
  await audit.record(actor, 'PAYOUT_DISBURSED', 'payouts', p.payout_id, { method, transferRef, amount: p.amount, receipt: rc.receiptNumber }, 'SUCCESS', conn);
  const amount = santimToEtbString(p.amount);
  if (p.member_user_id) {
    await notifier.portal(p.member_user_id, 'PAYOUT', t('notifications.payoutTitle'),
      method === 'CASH' ? `ETB ${amount} for ${p.group_name}, round ${p.round_number}, was paid to you in cash. Receipt ${rc.receiptNumber}.`
        : t('notifications.payoutBody', { amount, group: p.group_name, round: p.round_number, ref: transferRef }), conn);
  }
  await notifier.sms(p.phone, `Addis Digital Ekub: payout of ETB ${amount} for ${p.group_name} round ${p.round_number} completed. Receipt ${rc.receiptNumber}.`, conn);
  if (await groups.closeIfComplete(p.group_id, actor, conn)) await members.onGroupClosed(p.group_id, actor, conn);
  return rc;
}

/** UC-09 step 6: Record Officer disburses the cash and marks the payout DISBURSED with a confirmation note. */
async function markCashDisbursed(payoutId, note, actor) {
  return db.withTransaction(async (conn) => {
    const locked = await repo.lockById(payoutId, conn);
    if (!locked) throw new NotFoundError('Payout not found.');
    if (locked.status !== 'APPROVED' || locked.disbursement_method !== 'CASH') throw new ConflictError('Only payouts approved for cash can be marked as disbursed.');
    const p = await repo.findById(payoutId, conn);
    const rc = await finalize(conn, p, { method: 'CASH', note, actor });
    return { receiptNumber: rc.receiptNumber };
  });
}

function isStaleApproval(p) {
  return p.status === 'APPROVED' && p.disbursement_method === 'CHAPA' && !inFlight.has(p.payout_id)
    && (!p.approved_at || Date.now() - new Date(p.approved_at).getTime() > STALE_APPROVAL_MINUTES * 60000);
}

/**
 * Admin retries a failed Chapa transfer (e.g. after the member's account was corrected), or
 * resumes one that was approved but interrupted before Chapa answered (Section 3.5.7: transfer
 * retries survive restarts). The payout keeps its idempotency key, which is sent to Chapa as the
 * transfer reference, so a transfer that did reach Chapa is never paid twice.
 */
async function retry(payoutId, actor) {
  await db.withTransaction(async (conn) => {
    const locked = await repo.lockById(payoutId, conn);
    if (!locked) throw new NotFoundError('Payout not found.');
    if (locked.status === 'APPROVED' && locked.disbursement_method === 'CHAPA') {
      if (!isStaleApproval(locked)) throw new ConflictError('This Chapa transfer started moments ago. Wait a few minutes before retrying.');
      await audit.record(actor, 'PAYOUT_RESUMED', 'payouts', payoutId, { approvedAt: locked.approved_at }, 'INFO', conn);
      return;
    }
    if (locked.status !== 'DISBURSEMENT_FAILED') throw new ConflictError('Only failed or interrupted Chapa disbursements can be retried.');
    const p = await repo.findById(payoutId, conn);
    assertGates(await gates(p, conn), 'CHAPA');
    await repo.update(payoutId, { status: 'APPROVED', disbursement_method: 'CHAPA', approved_by: actor.actorUserId, approved_at: toSqlDateTime() }, conn);
    await audit.record(actor, 'PAYOUT_RETRY', 'payouts', payoutId, { previousFailure: locked.failure_reason }, 'INFO', conn);
  });
  return disburseViaChapa(payoutId, actor);
}

/** Scheduler: resume Chapa transfers that were approved but interrupted (e.g. by a restart). */
async function resumeStale(actor = audit.SCHEDULER) {
  let resumed = 0;
  for (const p of await repo.list({ status: ['APPROVED'] })) {
    if (!isStaleApproval(p)) continue;
    await audit.record(actor, 'PAYOUT_RESUMED', 'payouts', p.payout_id, { approvedAt: p.approved_at }, 'INFO');
    await disburseViaChapa(p.payout_id, actor).catch(() => {});
    resumed++;
  }
  return { resumed };
}

/** Admin resolves a failed transfer by switching to cash disbursement. */
async function switchToCash(payoutId, actor) {
  return db.withTransaction(async (conn) => {
    const locked = await repo.lockById(payoutId, conn);
    if (!locked || locked.status !== 'DISBURSEMENT_FAILED') throw new ConflictError('Only failed disbursements can be switched to cash.');
    await repo.update(payoutId, { status: 'APPROVED', disbursement_method: 'CASH', approved_by: actor.actorUserId, approved_at: toSqlDateTime() }, conn);
    await audit.record(actor, 'PAYOUT_SWITCHED_TO_CASH', 'payouts', payoutId, null, 'INFO', conn);
  });
}

/** UC-08 A3: Admin rejects with a reason; the payout is paused (CANCELLED) and can be reopened. */
async function reject(payoutId, reason, actor) {
  return db.withTransaction(async (conn) => {
    const locked = await repo.lockById(payoutId, conn);
    if (!locked || locked.status !== 'PENDING_APPROVAL') throw new ConflictError(t('payouts.notPending'));
    await repo.update(payoutId, { status: 'CANCELLED', failure_reason: `Rejected: ${reason}` }, conn);
    await audit.record(actor, 'PAYOUT_REJECTED', 'payouts', payoutId, { reason }, 'SUCCESS', conn);
  });
}

async function reopen(payoutId, actor) {
  return db.withTransaction(async (conn) => {
    const locked = await repo.lockById(payoutId, conn);
    if (!locked || locked.status !== 'CANCELLED') throw new ConflictError('Only paused payouts can be reopened.');
    await repo.update(payoutId, { status: 'PENDING_APPROVAL' }, conn);
    await audit.record(actor, 'PAYOUT_REOPENED', 'payouts', payoutId, null, 'INFO', conn);
  });
}

const queue = () => repo.list({ status: ['PENDING_APPROVAL'], queue: true });
async function list(filters, user) {
  if (user.role === 'MEMBER') filters = { ...filters, memberId: user.memberId };
  const rows = await repo.list(filters);
  return rows.map(({ chapa_account_details: _omit, ...r }) => r);
}

module.exports = { detail, approve, disburseViaChapa, markCashDisbursed, retry, resumeStale, switchToCash, reject, reopen, queue, list };
