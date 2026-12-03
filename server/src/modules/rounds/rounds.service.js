'use strict';
/**
 * Rounds module (Table 3.4): round lifecycle management
 *   SCHEDULED -> OPEN -> COLLECTING -> READY_FOR_DRAW -> DRAWN -> AWAITING_PAYOUT -> PAID_OUT -> CLOSED
 *   READY_FOR_DRAW -> CONTESTED -> READY_FOR_DRAW (Admin resolves dispute)
 * and computation of round pool totals.
 *
 * Calendar: round i is due on start_date + (i-1) cycle intervals. Round 1 opens when
 * the group starts; round i (i >= 2) opens on the due date of round i-1.
 */
const db = require('../../core/db');
const repo = require('./rounds.repository');
const audit = require('../audit/audit.service');
const settings = require('../../core/settings');
const { NotFoundError, ConflictError } = require('../../core/errors');
const { eatDate, addInterval, addDays } = require('../../core/time');

const TRANSITIONS = {
  SCHEDULED: ['OPEN'],
  OPEN: ['COLLECTING', 'READY_FOR_DRAW'],
  COLLECTING: ['READY_FOR_DRAW'],
  READY_FOR_DRAW: ['DRAWN', 'CONTESTED'],
  CONTESTED: ['READY_FOR_DRAW'],
  DRAWN: ['AWAITING_PAYOUT'],
  AWAITING_PAYOUT: ['PAID_OUT'],
  PAID_OUT: ['CLOSED'],
  CLOSED: [],
};

function assertTransition(from, to) {
  if (!(TRANSITIONS[from] || []).includes(to)) {
    throw new ConflictError(`A round cannot move from ${from} to ${to}.`);
  }
}

async function transition(roundId, to, actor, conn, details) {
  const round = await repo.lockById(roundId, conn);
  if (!round) throw new NotFoundError('Round not found.');
  if (round.status === to) return round;
  assertTransition(round.status, to);
  await repo.setStatus(roundId, to, conn);
  await audit.record(actor, `ROUND_${to}`, 'rounds', roundId, { from: round.status, ...(details || {}) }, 'SUCCESS', conn);
  return { ...round, status: to };
}

function openDateFor(startDate, cycle, roundNumber) {
  return roundNumber <= 1 ? null : addInterval(startDate, cycle, roundNumber - 2);
}

/** Called once when a group's first round begins (rounds are created by the Scheduler / start action). */
async function generateRounds(group, count, actor, conn) {
  const ids = [];
  for (let i = 1; i <= count; i++) {
    const due = addInterval(group.start_date, group.cycle_interval, i - 1);
    ids.push(await repo.insertRound(group.group_id, i, due, conn));
  }
  await audit.record(actor, 'ROUNDS_GENERATED', 'equb_groups', group.group_id, { count }, 'SUCCESS', conn);
  // Round 1 opens immediately.
  await transition(ids[0], 'OPEN', actor, conn);
  return ids;
}

/** Recompute pool and move OPEN -> COLLECTING on the first recorded contribution. */
async function afterContribution(roundId, actor, conn) {
  const total = await repo.recomputePool(roundId, conn);
  const round = await repo.lockById(roundId, conn);
  if (round.status === 'OPEN') await transition(roundId, 'COLLECTING', actor, conn, { reason: 'first contribution recorded' });
  return total;
}

const recomputePool = (roundId, conn) => repo.recomputePool(roundId, conn);

/**
 * A member is finalized for a round when the full amount is paid or the obligation
 * is classified OVERDUE (grace period expired) -- BR-L-04.
 */
async function isFinalized(round, conn) {
  const obs = await repo.obligations(round.round_id, conn);
  if (!obs.length) return false;
  return obs.every((o) => Number(o.paid) >= Number(round.contribution_amount) || Number(o.overdue_rows) > 0);
}

/** Scheduler job: SCHEDULED -> OPEN when its open date is reached; OPEN/COLLECTING -> READY_FOR_DRAW when finalized. */
async function advanceStatuses(actor = audit.SCHEDULER) {
  const today = eatDate();
  const grace = await settings.getInt('grace_period_days', 7);
  let opened = 0; let ready = 0;
  const rounds = await repo.listByStatus(['SCHEDULED', 'OPEN', 'COLLECTING']);
  for (const r of rounds) {
    await db.withTransaction(async (conn) => {
      if (r.status === 'SCHEDULED') {
        const openOn = openDateFor(r.start_date, r.cycle_interval, r.round_number);
        if (openOn && openOn <= today) { await transition(r.round_id, 'OPEN', actor, conn); opened++; }
        return;
      }
      // Finalization can only happen on/after the due date (or after grace for unpaid members).
      if (r.due_date > today) return;
      if (await isFinalized(r, conn)) {
        await transition(r.round_id, 'READY_FOR_DRAW', actor, conn, { graceEnds: addDays(r.due_date, grace) });
        ready++;
      }
    });
    await new Promise((resolve) => setImmediate(resolve)); // yield to the event loop between rounds
  }
  return { opened, ready };
}

async function getRound(roundId) {
  const r = await repo.findById(roundId);
  if (!r) throw new NotFoundError('Round not found.');
  return r;
}

async function roundDetail(roundId) {
  const round = await getRound(roundId);
  const obligations = await repo.obligations(roundId);
  return { round, obligations };
}

const listByGroup = (groupId) => repo.listByGroup(groupId);
const listByStatus = (statuses) => repo.listByStatus(statuses);

/**
 * A group has one round per member. When a member who has not won leaves a started group,
 * one round would have nobody left to win it (it would become CONTESTED and the group could
 * never close). Remove the surplus: the last round that has not opened yet.
 * Returns the removed round number, or null (with an Admin alert) if none could be removed.
 */
async function removeSurplusRound(group, actor, conn) {
  const b = await repo.balance(group.group_id, conn);
  if (Number(b.open_rounds) <= Number(b.unwon_members)) return null;
  const r = await repo.lastRemovableRound(group.group_id, conn);
  if (!r) {
    await audit.record(actor, 'ROUND_SURPLUS_UNRESOLVED', 'equb_groups', group.group_id, { openRounds: b.open_rounds, unwonMembers: b.unwon_members }, 'INFO', conn);
    await require('../../core/notifier').portalToRole('ADMIN', 'LOTTERY', 'Round without a possible winner',
      `"${group.name}" has more rounds left than members who can still win. The last round has already opened, so it must be resolved manually.`, conn);
    return null;
  }
  await repo.deleteRound(r.round_id, conn);
  await audit.record(actor, 'ROUND_REMOVED', 'equb_groups', group.group_id, { roundNumber: r.round_number, reason: 'member exited before winning' }, 'SUCCESS', conn);
  return r.round_number;
}

async function closeRound(roundId, actor) {
  return db.withTransaction((conn) => transition(roundId, 'CLOSED', actor, conn));
}

async function resolveContested(roundId, comment, actor) {
  return db.withTransaction((conn) => transition(roundId, 'READY_FOR_DRAW', actor, conn, { resolution: comment }));
}

module.exports = {
  TRANSITIONS, assertTransition, transition, generateRounds, afterContribution, recomputePool, advanceStatuses,
  getRound, roundDetail, listByGroup, listByStatus, closeRound, removeSurplusRound, resolveContested, isFinalized, openDateFor,
  lockById: repo.lockById, setWinner: repo.setWinner, obligations: repo.obligations,
};
