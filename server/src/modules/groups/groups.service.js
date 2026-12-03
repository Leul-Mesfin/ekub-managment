'use strict';
/**
 * Groups module (Table 3.4): Equb group creation (FR-3.1), parameter freezing once
 * the first round starts (FR-3.2, BR-C-01), roster display (FR-3.3), member
 * assignment, and automatic closure when every member has received exactly one
 * payout (FR-3.4).
 */
const db = require('../../core/db');
const repo = require('./groups.repository');
const rounds = require('../rounds/rounds.service');
const audit = require('../audit/audit.service');
const { etbToSantim } = require('../../core/money');
const { eatDate } = require('../../core/time');
const { NotFoundError, ConflictError, ValidationError } = require('../../core/errors');

function normalize(input) {
  return {
    name: input.name.trim(),
    cycleInterval: input.cycleInterval,
    contributionAmount: etbToSantim(input.contributionAmount, 'contribution amount'),
    maxMembers: Number(input.maxMembers),
    startDate: input.startDate,
  };
}

async function create(input, actor) {
  const g = normalize(input);
  if (g.startDate < eatDate()) throw new ValidationError('The start date cannot be in the past.', { fields: { startDate: 'Choose today or a future date.' } });
  return db.withTransaction(async (conn) => {
    const id = await repo.insert({ ...g, createdBy: actor.actorUserId }, conn);
    await audit.record(actor, 'GROUP_CREATED', 'equb_groups', id, { name: g.name, cycleInterval: g.cycleInterval, contributionAmount: g.contributionAmount, maxMembers: g.maxMembers, startDate: g.startDate }, 'SUCCESS', conn);
    return { id };
  });
}

async function update(groupId, input, actor) {
  const g = normalize(input);
  return db.withTransaction(async (conn) => {
    const current = await repo.lockById(groupId, conn);
    if (!current) throw new NotFoundError('Group not found.');
    if (current.status !== 'OPEN') throw new ConflictError('Group parameters are frozen once the first round has begun (BR-C-01).');
    const count = await repo.activeMemberCount(groupId, conn);
    if (g.maxMembers < count) throw new ValidationError(`The group already has ${count} members.`, { fields: { maxMembers: `Must be at least ${count}.` } });
    await repo.update(groupId, g, conn);
    await audit.record(actor, 'GROUP_UPDATED', 'equb_groups', groupId, { before: { name: current.name, contribution_amount: current.contribution_amount, max_members: current.max_members, start_date: current.start_date }, after: g }, 'SUCCESS', conn);
  });
}

async function get(groupId) {
  const g = await repo.findById(groupId);
  if (!g) throw new NotFoundError('Group not found.');
  return g;
}

/** FR-3.3: roster of members with their contribution status for the current round. */
async function detail(groupId) {
  const group = await get(groupId);
  const roster = await repo.roster(groupId);
  const roundList = await rounds.listByGroup(groupId);
  let currentObligations = [];
  if (group.current_round_id) currentObligations = await rounds.obligations(group.current_round_id);
  const byMember = new Map(currentObligations.map((o) => [o.member_id, o]));
  for (const m of roster) {
    const o = byMember.get(m.member_id);
    m.current_round_paid = o ? Number(o.paid) : 0;
    m.current_round_status = !o ? null
      : Number(o.paid) >= Number(group.contribution_amount) ? (Number(o.late_rows) > 0 ? 'PAID_LATE' : 'PAID')
        : Number(o.overdue_rows) > 0 ? 'OVERDUE' : Number(o.pending_rows) > 0 ? 'PAYMENT_IN_PROGRESS' : 'UNPAID';
  }
  return { group, roster, rounds: roundList };
}

const list = (status) => repo.list(status);
const groupsForMember = (memberId) => repo.groupsForMember(memberId);

/**
 * Starts the group: freezes parameters and generates one round per member
 * (each member receives the pool exactly once). Invoked by the Scheduler on the
 * start date, or by the Admin to begin immediately.
 */
async function start(groupId, actor) {
  return db.withTransaction(async (conn) => {
    const g = await repo.lockById(groupId, conn);
    if (!g) throw new NotFoundError('Group not found.');
    if (g.status !== 'OPEN') throw new ConflictError('This group has already started.');
    const count = await repo.activeMemberCount(groupId, conn);
    if (count < 2) throw new ConflictError('A group needs at least two members before its first round can begin.');
    await repo.freeze(groupId, conn);
    await audit.record(actor, 'GROUP_FROZEN', 'equb_groups', groupId, { members: count }, 'SUCCESS', conn);
    await rounds.generateRounds(g, count, actor, conn);
    return { rounds: count };
  });
}

/** Scheduler job: start OPEN groups whose start date has been reached. */
async function startDueGroups(actor = audit.SCHEDULER) {
  const due = await repo.openGroupsDueToStart(eatDate());
  let started = 0;
  for (const g of due) {
    try { await start(g.group_id, actor); started++; } catch (e) {
      await audit.record(actor, 'GROUP_START_SKIPPED', 'equb_groups', g.group_id, { reason: e.message }, 'INFO');
    }
  }
  return { started };
}

/** Validates and adds a member to a group (called by Members module, which enforces blacklist and contract rules). */
async function addMember(groupId, memberId, actor, conn) {
  const g = await repo.lockById(groupId, conn);
  if (!g) throw new NotFoundError('Group not found.');
  if (g.status !== 'OPEN') throw new ConflictError(`"${g.name}" has already started; new members cannot join.`);
  const existing = await repo.membership(groupId, memberId, conn);
  if (existing) throw new ConflictError(`This member already belongs to "${g.name}" (BR-M-01).`);
  const count = await repo.activeMemberCount(groupId, conn);
  if (count >= g.max_members) throw new ConflictError(`"${g.name}" is full (${g.max_members} members).`);
  const id = await repo.addMember(groupId, memberId, conn);
  await audit.record(actor, 'GROUP_MEMBER_ASSIGNED', 'group_members', id, { groupId, memberId }, 'SUCCESS', conn);
  return id;
}

async function closeIfComplete(groupId, actor, conn) {
  const c = await repo.payoutCompletion(groupId, conn);
  if (c.members > 0 && c.paid_members >= c.members && c.unfinished_rounds === 0) {
    const g = await repo.lockById(groupId, conn);
    if (g.status !== 'CLOSED') {
      await repo.close(groupId, conn);
      await audit.record(actor, 'GROUP_CLOSED', 'equb_groups', groupId, { reason: 'every member received exactly one payout' }, 'SUCCESS', conn);
      return true;
    }
  }
  return false;
}

module.exports = {
  create, update, get, detail, list, start, startDueGroups, addMember, closeIfComplete, groupsForMember,
  membership: repo.membership, exitMember: repo.exitMember, markWon: repo.markWon, roster: repo.roster, lockById: repo.lockById,
};
