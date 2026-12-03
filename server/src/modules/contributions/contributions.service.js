'use strict';
/**
 * Contributions module (Table 3.4): contribution recording, Chapa payment
 * initialization, late/overdue classification, digital receipt generation with
 * the Chapa tx_ref, and round pool total updates.
 *
 * A contribution is "recorded" only when its status is ON_TIME or LATE:
 *   - Chapa: only after the webhook confirms the charge (BR-C-05).
 *   - Cash: when a Record Officer records it (UC-04).
 * PENDING_PAYMENT and ABANDONED rows track checkout attempts and never count.
 */
const crypto = require('crypto');
const db = require('../../core/db');
const repo = require('./contributions.repository');
const rules = require('./contributions.rules');
const rounds = require('../rounds/rounds.service');
const groups = require('../groups/groups.service');
const members = require('../members/members.service');
const chapa = require('../chapa/chapa.service');
const audit = require('../audit/audit.service');
const settings = require('../../core/settings');
const notifier = require('../../core/notifier');
const receipts = require('../../core/receipts');
const logger = require('../../core/logger');
const { t } = require('../../core/i18n');
const { etbToSantim, santimToEtbString } = require('../../core/money');
const { eatDate, toSqlDateTime, addDays } = require('../../core/time');
const { ConflictError, NotFoundError, ValidationError, ForbiddenError } = require('../../core/errors');

const PAID = ['ON_TIME', 'LATE'];

function summarize(rows, required) {
  const paid = rows.filter((r) => PAID.includes(r.status)).reduce((s, r) => s + Number(r.amount), 0);
  return {
    paid,
    outstanding: Math.max(0, Number(required) - paid),
    overdueRow: rows.find((r) => r.status === 'OVERDUE') || null,
    pendingRow: rows.find((r) => r.status === 'PENDING_PAYMENT') || null,
    // Penalty already collected on earlier (partial) payments of this obligation (BR-C-03).
    penaltyPaid: rows.filter((r) => PAID.includes(r.status)).reduce((sum, r) => sum + Number(r.penalty_amount), 0),
  };
}

/**
 * Business rules in force for a group (system defaults overridden by the group's own
 * rules). Without a group id the system defaults are returned.
 */
async function policy(groupId) {
  const rateBp = await settings.getInt('penalty_rate_bp', 500, groupId);
  const fixedSantim = await settings.getInt('penalty_fixed_amount', 0, groupId);
  return {
    grace: await settings.getInt('grace_period_days', 7, groupId),
    rateBp,
    fixedSantim,
    penalty: { rateBp, fixedSantim },
    ttlHours: await settings.getInt('pending_payment_ttl_hours', 24),
    flagAt: await settings.getInt('consecutive_overdue_flag', 3, groupId),
  };
}

/** Human description of a group's late penalty, e.g. "5% of the contribution" or "ETB 50.00". */
function describePenalty(pol) {
  return pol.fixedSantim > 0 ? `ETB ${santimToEtbString(pol.fixedSantim)}` : `${pol.rateBp / 100}% of the contribution`;
}

/** Consecutive-overdue streak (max across groups) and member standing update. */
async function refreshStanding(memberId, actor, conn) {
  const rowsByGroup = new Map();
  for (const r of await repo.finalizedRounds(memberId, conn)) {
    if (!rowsByGroup.has(r.group_id)) rowsByGroup.set(r.group_id, []);
    rowsByGroup.get(r.group_id).push(Boolean(r.overdue));
  }
  let streak = 0;
  for (const flags of rowsByGroup.values()) streak = Math.max(streak, rules.leadingOverdue(flags));
  await members.applyStanding(memberId, streak, actor, conn);
  return streak;
}

async function assertActiveMembership(groupId, memberId, conn) {
  const gm = await groups.membership(groupId, memberId, conn);
  if (!gm || gm.status !== 'ACTIVE') throw new ConflictError(t('contributions.notMember'));
  return gm;
}

/** Applies one payment amount (<= outstanding) to a member's obligation for a round. */
async function applyPayment(conn, { round, memberId, amount, paidAt, paidEat, method, txRef, recordedBy, actor }) {
  const pol = await policy(round.group_id);
  const rows = await repo.rowsFor(round.round_id, memberId, conn);
  const s = summarize(rows, round.contribution_amount);
  if (s.outstanding <= 0) throw new ConflictError(t('contributions.alreadyPaid'));
  if (amount > s.outstanding) throw new ConflictError(`The amount exceeds the outstanding ETB ${santimToEtbString(s.outstanding)} for round ${round.round_number}.`);
  if (!s.overdueRow && !['OPEN', 'COLLECTING'].includes(round.status)) throw new ConflictError(t('contributions.roundClosed'));

  const penalty = rules.penaltyDue(round.contribution_amount, round.due_date, paidEat, round.cycle_interval, pol.penalty, s.penaltyPaid);
  const cls = rules.classify(round.due_date, paidEat, pol.grace);
  let contributionId;
  if (s.overdueRow && amount === Number(s.overdueRow.amount)) {
    contributionId = s.overdueRow.contribution_id;
    await repo.update(contributionId, { status: 'LATE', payment_method: method, paid_at: toSqlDateTime(paidAt), penalty_amount: penalty, recorded_by: recordedBy || null, chapa_tx_ref: txRef || s.overdueRow.chapa_tx_ref }, conn);
  } else {
    if (s.overdueRow) await repo.update(s.overdueRow.contribution_id, { amount: Number(s.overdueRow.amount) - amount }, conn);
    contributionId = await repo.insert({
      roundId: round.round_id, memberId, amount, penalty, method, txRef, status: cls.status, dueDate: round.due_date, paidAt: toSqlDateTime(paidAt), recordedBy,
    }, conn);
  }
  const receipt = await receipts.issueContributionReceipt({ contributionId, amount, penalty, chapaRef: txRef }, conn);
  const pool = await rounds.afterContribution(round.round_id, actor, conn);
  await audit.record(actor, 'CONTRIBUTION_RECORDED', 'contributions', contributionId, {
    roundId: round.round_id, memberId, amount, penalty, method, status: cls.status, daysLate: cls.daysLate, receipt: receipt.receiptNumber, poolTotal: pool,
  }, 'SUCCESS', conn);
  return { contributionId, receiptNumber: receipt.receiptNumber, status: cls.status, penalty, amount, poolTotal: pool, roundNumber: round.round_number };
}

/** Outstanding obligations of a member in a group, oldest first (used for SPLIT allocation and the portal). */
async function outstandingFor(groupId, memberId, conn) {
  const list = await rounds.listByGroup(groupId);
  const out = [];
  for (const r of list) {
    if (r.status === 'SCHEDULED') continue;
    const rows = await repo.rowsFor(r.round_id, memberId, conn);
    const s = summarize(rows, r.contribution_amount);
    if (s.outstanding > 0 && (s.overdueRow || ['OPEN', 'COLLECTING'].includes(r.status))) out.push({ round: r, ...s });
  }
  return out;
}

/** UC-04 Record Contribution (cash, by Record Officer). */
async function recordManual(input, actor) {
  const amount = etbToSantim(input.amount);
  const paidEat = input.paymentDate || eatDate();
  if (paidEat > eatDate()) throw new ValidationError('The payment date cannot be in the future.', { fields: { paymentDate: 'Use today or an earlier date.' } });
  const paidAt = paidEat === eatDate() ? new Date() : new Date(`${paidEat}T09:00:00+03:00`);

  const result = await db.withTransaction(async (conn) => {
    await rounds.lockById(input.roundId, conn);
    const round = await rounds.getRound(input.roundId);
    await assertActiveMembership(round.group_id, input.memberId, conn);
    if (await repo.activePendingFor(round.round_id, input.memberId, conn)) {
      throw new ConflictError('This member has a Chapa payment in progress for this round. Wait for it to complete or expire, or reconcile it.');
    }
    const rows = await repo.rowsFor(round.round_id, input.memberId, conn);
    const s = summarize(rows, round.contribution_amount);
    if (s.outstanding <= 0) throw new ConflictError(t('contributions.alreadyPaid'));
    if (!s.overdueRow && !['OPEN', 'COLLECTING'].includes(round.status)) throw new ConflictError(t('contributions.roundClosed'));

    // UC-04 A1: amount mismatch -> offer partial or split.
    if (amount < s.outstanding && input.mode !== 'PARTIAL') {
      throw new ConflictError(t('contributions.mismatch', { expected: santimToEtbString(s.outstanding) }), { expected: s.outstanding, options: ['PARTIAL'] });
    }
    if (amount > s.outstanding && input.mode !== 'SPLIT') {
      throw new ConflictError(t('contributions.mismatch', { expected: santimToEtbString(s.outstanding) }), { expected: s.outstanding, options: ['SPLIT'] });
    }

    const base = { memberId: input.memberId, paidAt, paidEat, method: 'MANUAL', recordedBy: actor.actorUserId, actor };
    const results = [];
    if (amount <= s.outstanding) {
      results.push(await applyPayment(conn, { ...base, round, amount }));
    } else {
      // SPLIT: selected round first, then the member's other outstanding obligations in this group.
      let remaining = amount;
      results.push(await applyPayment(conn, { ...base, round, amount: s.outstanding }));
      remaining -= s.outstanding;
      for (const o of await outstandingFor(round.group_id, input.memberId, conn)) {
        if (remaining <= 0) break;
        if (o.round.round_id === round.round_id) continue;
        const part = Math.min(remaining, o.outstanding);
        results.push(await applyPayment(conn, { ...base, round: o.round, amount: part }));
        remaining -= part;
      }
      if (remaining > 0) {
        throw new ConflictError(`The amount exceeds everything this member owes in the group by ETB ${santimToEtbString(remaining)}. Record a smaller amount.`);
      }
    }
    await refreshStanding(input.memberId, actor, conn);
    const member = await members.getMemberRow(input.memberId, conn);
    if (member.user_id) {
      for (const r of results) {
        await notifier.portal(member.user_id, 'CONTRIBUTION', t('notifications.contributionConfirmedTitle'),
          t('notifications.contributionConfirmedBody', { amount: santimToEtbString(r.amount + r.penalty), group: round.group_name, round: r.roundNumber, receipt: r.receiptNumber }), conn);
      }
    }
    return { contributions: results, poolTotal: results[0].poolTotal };
  });
  return result;
}

/** UC-05 Initiate Chapa Payment (member). Returns { checkoutUrl }. */
async function initiateChapa(memberId, roundId, user) {
  const pol = await policy();
  const actor = { actorUserId: user.id, actorType: 'USER' };
  const member = await members.getMemberRow(memberId);
  if (['BLACKLISTED'].includes(member.state)) throw new ForbiddenError('Blacklisted members cannot make payments online. Contact the office.');

  const prepared = await db.withTransaction(async (conn) => {
    await rounds.lockById(roundId, conn);
    const round = await rounds.getRound(roundId);
    const gpol = await policy(round.group_id);
    await assertActiveMembership(round.group_id, memberId, conn);
    const existing = await repo.activePendingFor(round.round_id, memberId, conn);
    if (existing && existing.checkout_url) return { reuse: true, checkoutUrl: existing.checkout_url, txRef: existing.chapa_tx_ref };

    const rows = await repo.rowsFor(round.round_id, memberId, conn);
    const s = summarize(rows, round.contribution_amount);
    if (s.outstanding <= 0) throw new ConflictError(t('contributions.alreadyPaid'));
    if (!s.overdueRow && !['OPEN', 'COLLECTING'].includes(round.status)) throw new ConflictError(t('contributions.roundClosed'));

    const today = eatDate();
    const penalty = rules.penaltyDue(round.contribution_amount, round.due_date, today, round.cycle_interval, gpol.penalty, s.penaltyPaid);
    const txRef = chapa.newTxRef();
    let contributionId;
    if (s.overdueRow) {
      contributionId = s.overdueRow.contribution_id;
      await repo.update(contributionId, { chapa_tx_ref: txRef, penalty_amount: penalty }, conn);
    } else {
      contributionId = await repo.insert({
        roundId: round.round_id, memberId, amount: s.outstanding, penalty, method: 'CHAPA', txRef, status: 'PENDING_PAYMENT', dueDate: round.due_date,
      }, conn);
    }
    const ppId = await repo.insertPending({ contributionId, txRef, amount: s.outstanding + penalty, ttlHours: pol.ttlHours, idempotencyKey: crypto.randomUUID() }, conn);
    await audit.record(actor, 'CHAPA_PAYMENT_INITIATED', 'pending_payments', ppId, { txRef, roundId: round.round_id, memberId, amount: s.outstanding, penalty }, 'INFO', conn);
    return { ppId, contributionId, txRef, amount: s.outstanding + penalty, round, overdue: Boolean(s.overdueRow) };
  });
  if (prepared.reuse) return { checkoutUrl: prepared.checkoutUrl, txRef: prepared.txRef };

  try {
    const { checkoutUrl } = await chapa.initializePayment({
      txRef: prepared.txRef, amountSantim: prepared.amount, email: member.email, fullName: member.full_name, phone: member.phone,
      title: `${prepared.round.group_name} R${prepared.round.round_number}`,
    });
    await repo.updatePending(prepared.ppId, 'PENDING', checkoutUrl);
    await repo.update(prepared.contributionId, { chapa_checkout_url: checkoutUrl });
    return { checkoutUrl, txRef: prepared.txRef };
  } catch (e) {
    await db.withTransaction(async (conn) => {
      await repo.updatePending(prepared.ppId, 'ABANDONED', null, conn);
      if (!prepared.overdue) await repo.update(prepared.contributionId, { status: 'ABANDONED' }, conn);
      await audit.record(actor, 'CHAPA_PAYMENT_INIT_FAILED', 'pending_payments', prepared.ppId, { txRef: prepared.txRef, chapaCode: e.chapaCode }, 'FAILED', conn);
    });
    throw e;
  }
}

/**
 * Webhook confirmation (FR-4.2, FR-4.3). Idempotent: a webhook delivered more
 * than once never double-records (pending_payments row lock + status check).
 */
async function confirmChapaPayment(txRef, payload = {}) {
  const actor = audit.CHAPA;
  return db.withTransaction(async (conn) => {
    const pp = await repo.lockPendingByTxRef(txRef, conn);
    if (!pp) {
      await audit.record(actor, 'CHAPA_WEBHOOK_UNKNOWN_TX', 'pending_payments', null, { txRef }, 'FAILED', conn);
      return { outcome: 'UNKNOWN_TX' };
    }
    if (pp.status === 'CONFIRMED') return { outcome: 'DUPLICATE' };
    // Both the webhook body amount and the amount Chapa reports on verification must match.
    const reported = [payload.amount, payload.verifiedAmount].filter((v) => v !== undefined && v !== null);
    for (const value of reported) {
      let paid;
      try { paid = etbToSantim(value); } catch (_) { paid = -1; }
      if (paid !== Number(pp.amount)) {
        await audit.record(actor, 'CHAPA_AMOUNT_MISMATCH', 'pending_payments', pp.pp_id, { txRef, expected: pp.amount, received: value }, 'FAILED', conn);
        await notifier.portalToRole('ADMIN', 'CHAPA', 'Chapa amount mismatch', `Payment ${txRef} was confirmed by Chapa with an unexpected amount. Manual review required.`, conn);
        return { outcome: 'AMOUNT_MISMATCH' };
      }
    }
    const row = await repo.lockById(pp.contribution_id, conn);
    await rounds.lockById(row.round_id, conn);
    const round = await rounds.getRound(row.round_id);
    const now = new Date();
    const paidEat = eatDate(now);
    const pol = await policy(round.group_id);
    const cls = rules.classify(round.due_date, paidEat, pol.grace);

    // Duplicate funds: obligation already met through another channel -> keep the money on record, flag for refund review.
    const others = (await repo.rowsFor(row.round_id, row.member_id, conn)).filter((r) => r.contribution_id !== row.contribution_id);
    const alreadyPaid = summarize(others, round.contribution_amount).outstanding <= 0;

    await repo.update(row.contribution_id, {
      status: cls.status, payment_method: 'CHAPA', paid_at: toSqlDateTime(now), chapa_tx_ref: txRef,
    }, conn);
    await repo.updatePending(pp.pp_id, 'CONFIRMED', null, conn);
    const receipt = await receipts.issueContributionReceipt({ contributionId: row.contribution_id, amount: Number(row.amount), penalty: Number(row.penalty_amount), chapaRef: txRef }, conn);
    const pool = await rounds.afterContribution(row.round_id, actor, conn);
    await audit.record(actor, 'CONTRIBUTION_CONFIRMED_BY_CHAPA', 'contributions', row.contribution_id, {
      txRef, chapaReference: payload.reference || null, status: cls.status, amount: row.amount, penalty: row.penalty_amount, receipt: receipt.receiptNumber, poolTotal: pool,
    }, 'SUCCESS', conn);
    if (alreadyPaid) {
      await audit.record(actor, 'DUPLICATE_PAYMENT_REVIEW', 'contributions', row.contribution_id, { txRef }, 'INFO', conn);
      await notifier.portalToRole('ADMIN', 'CHAPA', 'Possible duplicate payment', `Chapa payment ${txRef} arrived for an obligation that was already paid. Review for refund.`, conn);
    }
    await refreshStanding(row.member_id, actor, conn);
    const member = await members.getMemberRow(row.member_id, conn);
    const total = santimToEtbString(Number(row.amount) + Number(row.penalty_amount));
    if (member.user_id) {
      await notifier.portal(member.user_id, 'CONTRIBUTION', t('notifications.contributionConfirmedTitle'),
        t('notifications.contributionConfirmedBody', { amount: total, group: round.group_name, round: round.round_number, receipt: receipt.receiptNumber }), conn);
    }
    await notifier.sms(member.phone, `Addis Digital Ekub: ETB ${total} received for ${round.group_name} round ${round.round_number}. Receipt ${receipt.receiptNumber}.`, conn);
    return { outcome: 'CONFIRMED', receiptNumber: receipt.receiptNumber, contributionId: row.contribution_id };
  });
}

/** Status polling fallback (Table 1.1) used by the payment status page and the reconciliation screen. */
async function checkPayment(txRef, user) {
  const pp = await repo.findPendingByTxRef(txRef);
  if (!pp) throw new NotFoundError('Payment not found.');
  if (user && user.role === 'MEMBER' && pp.member_id !== user.memberId) throw new ForbiddenError();
  if (pp.status === 'PENDING' || pp.status === 'ABANDONED') {
    try {
      const v = await chapa.verifyTransaction(txRef);
      if (v.paid) await confirmChapaPayment(txRef, { verifiedAmount: v.amount });
    } catch (e) {
      logger.warn('chapa verify failed', { txRef, chapaCode: e.chapaCode });
    }
  }
  const fresh = await repo.findPendingByTxRef(txRef);
  const contribution = await repo.findById(fresh.contribution_id);
  return { txRef, status: fresh.status, amount: fresh.amount, expiresAt: fresh.expires_at, contribution };
}

async function reconcile(txRef, actor) {
  const before = await repo.findPendingByTxRef(txRef);
  if (!before) throw new NotFoundError('Payment not found.');
  const result = await checkPayment(txRef, null);
  await audit.record(actor, 'CHAPA_RECONCILIATION', 'pending_payments', before.pp_id, { txRef, before: before.status, after: result.status }, 'INFO');
  return result;
}

/**
 * Scheduler: confirm open checkouts that Chapa reports as paid. Covers payments whose webhook
 * never arrived (for example the server is not publicly reachable) and members who closed the
 * Chapa page before being redirected back.
 */
async function syncPending() {
  let checked = 0; let confirmed = 0;
  for (const { chapa_tx_ref: txRef } of await repo.openPending()) {
    checked++;
    let v;
    try { v = await chapa.verifyTransaction(txRef); } catch (_) { continue; } // gateway down: retry on the next run
    if (v.paid) { await confirmChapaPayment(txRef, { verifiedAmount: v.amount }); confirmed++; }
  }
  return { checked, confirmed };
}

/** Scheduler: expire checkouts older than the TTL as ABANDONED (UC-05 A2), after a last verification with Chapa. */
async function expireAbandoned() {
  let abandoned = 0; let confirmed = 0;
  for (const { chapa_tx_ref: txRef } of await repo.expiredPending()) {
    let v = { paid: false };
    try { v = await chapa.verifyTransaction(txRef); } catch (_) { continue; } // gateway down: retry on the next run
    if (v.paid) { await confirmChapaPayment(txRef, { verifiedAmount: v.amount }); confirmed++; continue; }
    await db.withTransaction(async (conn) => {
      const pp = await repo.lockPendingByTxRef(txRef, conn);
      if (!pp || pp.status !== 'PENDING') return;
      await repo.updatePending(pp.pp_id, 'ABANDONED', null, conn);
      const row = await repo.lockById(pp.contribution_id, conn);
      if (row.status === 'PENDING_PAYMENT') await repo.update(row.contribution_id, { status: 'ABANDONED' }, conn);
      await audit.record(audit.SCHEDULER, 'CHAPA_PAYMENT_ABANDONED', 'pending_payments', pp.pp_id, { txRef }, 'INFO', conn);
      abandoned++;
    });
  }
  return { abandoned, confirmed };
}

/** Admin voids a contribution with an audit reason; optionally issues a replacement (BR-C-04). */
async function voidContribution(contributionId, { reason, replacementAmount }, actor) {
  return db.withTransaction(async (conn) => {
    const row = await repo.lockById(contributionId, conn);
    if (!row) throw new NotFoundError('Contribution not found.');
    if (!['ON_TIME', 'LATE', 'OVERDUE'].includes(row.status)) throw new ConflictError(`A ${row.status} contribution cannot be voided.`);
    await rounds.lockById(row.round_id, conn);
    await repo.update(contributionId, { status: 'VOIDED', voided_at: toSqlDateTime(), void_reason: reason }, conn);
    let replacement = null;
    if (replacementAmount && row.status !== 'OVERDUE') {
      const amount = etbToSantim(replacementAmount);
      const newId = await repo.insert({
        roundId: row.round_id, memberId: row.member_id, amount, penalty: row.penalty_amount, method: row.payment_method === 'CHAPA' ? 'MANUAL' : row.payment_method,
        status: row.status, dueDate: row.due_date, paidAt: toSqlDateTime(new Date(row.paid_at)), recordedBy: actor.actorUserId,
      }, conn);
      const rc = await receipts.issueContributionReceipt({ contributionId: newId, amount, penalty: row.penalty_amount, chapaRef: row.chapa_tx_ref }, conn);
      replacement = { contributionId: newId, receiptNumber: rc.receiptNumber, receiptId: rc.receiptId };
    }
    await receipts.voidForContribution(contributionId, reason, replacement ? replacement.receiptId : null, conn);
    const pool = await rounds.recomputePool(row.round_id, conn);
    await audit.record(actor, 'CONTRIBUTION_VOIDED', 'contributions', contributionId, { reason, previousStatus: row.status, amount: row.amount, replacement, poolTotal: pool }, 'SUCCESS', conn);
    await refreshStanding(row.member_id, actor, conn);
    return { voided: contributionId, replacement };
  });
}

// ---------- Penalty module hooks ----------
/** Creates (if missing) or re-prices the OVERDUE row for an unpaid obligation. Returns true if newly created. */
async function markOverdue(round, memberId, asOfEat, _defaults, conn) {
  const pol = await policy(round.group_id);
  const rows = await repo.rowsFor(round.round_id, memberId, conn);
  const s = summarize(rows, round.contribution_amount);
  if (s.outstanding <= 0) return { created: false, outstanding: 0 };
  if (await repo.activePendingFor(round.round_id, memberId, conn)) return { created: false, skipped: 'checkout in progress' };
  const penalty = rules.penaltyDue(round.contribution_amount, round.due_date, asOfEat, round.cycle_interval, pol.penalty, s.penaltyPaid);
  if (s.overdueRow) {
    if (Number(s.overdueRow.penalty_amount) !== penalty || Number(s.overdueRow.amount) !== s.outstanding) {
      await repo.update(s.overdueRow.contribution_id, { penalty_amount: penalty, amount: s.outstanding }, conn);
      await audit.record(audit.SCHEDULER, 'PENALTY_ACCRUED', 'contributions', s.overdueRow.contribution_id, { penalty, previous: s.overdueRow.penalty_amount }, 'SUCCESS', conn);
    }
    return { created: false, outstanding: s.outstanding, penalty };
  }
  const id = await repo.insert({ roundId: round.round_id, memberId, amount: s.outstanding, penalty, status: 'OVERDUE', dueDate: round.due_date }, conn);
  await audit.record(audit.SCHEDULER, 'CONTRIBUTION_OVERDUE', 'contributions', id, { roundId: round.round_id, memberId, amount: s.outstanding, penalty, graceEnded: addDays(round.due_date, pol.grace) }, 'SUCCESS', conn);
  return { created: true, outstanding: s.outstanding, penalty };
}

const postPayoutOverdueGroups = (memberId, conn) => repo.postPayoutOverdue(memberId, conn);

// ---------- Reads ----------
async function list(filters, user) {
  if (user.role === 'MEMBER') filters = { ...filters, memberId: user.memberId };
  return repo.list(filters);
}

async function receiptFor(number, user) {
  const r = await receipts.findByNumber(number);
  if (!r) throw new NotFoundError('Receipt not found.');
  if (user.role === 'MEMBER' && r.member_id !== user.memberId) throw new ForbiddenError();
  return r;
}

/** Member Portal: cumulative paid, pending, next due date, lottery status and cycle progress per group. */
async function memberSummary(memberId) {
  const today = eatDate();
  const out = [];
  for (const g of await groups.groupsForMember(memberId)) {
    const pol = await policy(g.group_id);
    const roundList = await rounds.listByGroup(g.group_id);
    const rows = await repo.list({ memberId, groupId: g.group_id, excludeTransient: false });
    const paidRows = rows.filter((r) => PAID.includes(r.status));
    const cumulativePaid = paidRows.reduce((s, r) => s + Number(r.amount), 0);
    const penaltiesPaid = paidRows.reduce((s, r) => s + Number(r.penalty_amount), 0);
    const payable = [];
    let pending = 0;
    for (const r of roundList) {
      if (r.status === 'SCHEDULED') continue;
      const own = rows.filter((c) => c.round_id === r.round_id);
      const s = summarize(own, r.contribution_amount);
      if (s.outstanding <= 0) continue;
      if (!s.overdueRow && !['OPEN', 'COLLECTING'].includes(r.status)) continue;
      const penalty = rules.penaltyDue(r.contribution_amount, r.due_date, today, r.cycle_interval, pol.penalty, s.penaltyPaid);
      pending += s.outstanding + penalty;
      payable.push({ roundId: r.round_id, roundNumber: r.round_number, dueDate: r.due_date, outstanding: s.outstanding, penalty, overdue: Boolean(s.overdueRow), status: r.status, inGrace: today > r.due_date && !rules.isOverdue(r.due_date, today, pol.grace) });
    }
    const next = roundList.find((r) => ['SCHEDULED', 'OPEN', 'COLLECTING'].includes(r.status) && !payable.some((p) => p.roundId === r.round_id) && r.due_date >= today && !paidRows.some((p) => p.round_id === r.round_id));
    const hasOverdue = rows.some((r) => r.status === 'OVERDUE');
    const won = roundList.find((r) => r.winner_member_id === memberId);
    out.push({
      group: g,
      cumulativePaid, penaltiesPaid, pending, payable,
      penaltyRule: describePenalty(pol), graceDays: pol.grace,
      nextDueDate: payable.length ? payable[0].dueDate : (next ? next.due_date : null),
      lotteryStatus: g.has_won ? 'WON' : hasOverdue ? 'INELIGIBLE_OVERDUE' : g.status === 'CLOSED' ? 'CYCLE_COMPLETE' : 'ELIGIBLE',
      wonRound: won ? won.round_number : null,
      totalRounds: roundList.length,
      roundsDrawn: roundList.filter((r) => r.winner_member_id).length,
      currentRound: (roundList.find((r) => ['OPEN', 'COLLECTING'].includes(r.status)) || {}).round_number || null,
      nextDrawDate: (roundList.find((r) => ['OPEN', 'COLLECTING', 'READY_FOR_DRAW', 'SCHEDULED'].includes(r.status)) || {}).due_date || null,
      contributionsRecorded: paidRows.length,
    });
  }
  return out;
}

module.exports = {
  recordManual, initiateChapa, confirmChapaPayment, checkPayment, reconcile, syncPending, expireAbandoned, voidContribution,
  markOverdue, refreshStanding, postPayoutOverdueGroups, list, receiptFor, memberSummary, outstandingFor, policy, describePenalty,
  listPending: repo.listPending, findById: repo.findById,
};
