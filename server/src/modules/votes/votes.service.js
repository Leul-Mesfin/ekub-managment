'use strict';
/**
 * Group votes (change request 2026-12). When a member faces an urgent need, the group
 * can agree to give that member the next round instead of drawing a winner:
 *   1. The Admin opens a vote for the group's next undrawn round and nominates a member.
 *   2. Every other active member of the group votes YES or NO in the member portal.
 *   3. The vote is APPROVED as soon as the YES votes reach the group's threshold
 *      (vote_threshold_percent, set by the Admin per group). It is REJECTED as soon as the
 *      threshold can no longer be reached, and EXPIRED if it is still undecided at closes_at.
 *   4. When that round is drawn, an APPROVED vote awards it to the nominee (lottery record
 *      triggered_by = VOTE) and the vote becomes APPLIED. If the nominee is no longer
 *      eligible (for example overdue), the normal lottery runs and the vote is CANCELLED.
 */
const db = require('../../core/db');
const settings = require('../../core/settings');
const notifier = require('../../core/notifier');
const audit = require('../audit/audit.service');
const { toSqlDateTime } = require('../../core/time');
const { ConflictError, NotFoundError, ForbiddenError, ValidationError } = require('../../core/errors');

const UNDRAWN = ['SCHEDULED', 'OPEN', 'COLLECTING', 'READY_FOR_DRAW', 'CONTESTED'];

const repo = {
  group: (groupId, conn) => db.one('SELECT * FROM equb_groups WHERE group_id = ? FOR UPDATE', [groupId], conn),
  nextRound: (groupId, conn) => db.one(
    `SELECT * FROM rounds WHERE group_id = ? AND winner_member_id IS NULL AND status IN (?) ORDER BY round_number LIMIT 1`,
    [groupId, UNDRAWN], conn,
  ),
  activeMembers: (groupId, conn) => db.query(
    `SELECT gm.member_id, gm.has_won, m.full_name, m.state, m.user_id FROM group_members gm JOIN members m ON m.member_id = gm.member_id
      WHERE gm.group_id = ? AND gm.status = 'ACTIVE' ORDER BY m.full_name`,
    [groupId], conn,
  ),
  liveVoteForRound: (roundId, conn) => db.one("SELECT * FROM winner_votes WHERE round_id = ? AND status IN ('OPEN','APPROVED') LIMIT 1 FOR UPDATE", [roundId], conn),
  lock: (voteId, conn) => db.one('SELECT * FROM winner_votes WHERE vote_id = ? FOR UPDATE', [voteId], conn),
  tally: (voteId, conn) => db.one(
    "SELECT COALESCE(SUM(choice = 'YES'), 0) AS yes, COALESCE(SUM(choice = 'NO'), 0) AS no FROM winner_vote_ballots WHERE vote_id = ?",
    [voteId], conn,
  ),
  setStatus: (voteId, status, conn) => db.query('UPDATE winner_votes SET status = ?, decided_at = UTC_TIMESTAMP() WHERE vote_id = ?', [status, voteId], conn),
  list: (where, params) => db.query(
    `SELECT v.*, g.name AS group_name, r.round_number, r.due_date, m.full_name AS nominee_name, u.username AS created_by_username,
            (SELECT COUNT(*) FROM winner_vote_ballots b WHERE b.vote_id = v.vote_id AND b.choice = 'YES') AS yes_votes,
            (SELECT COUNT(*) FROM winner_vote_ballots b WHERE b.vote_id = v.vote_id AND b.choice = 'NO') AS no_votes
       FROM winner_votes v JOIN equb_groups g ON g.group_id = v.group_id JOIN rounds r ON r.round_id = v.round_id
       JOIN members m ON m.member_id = v.nominee_member_id LEFT JOIN users u ON u.user_id = v.created_by
      ${where} ORDER BY v.status = 'OPEN' DESC, v.vote_id DESC LIMIT 200`,
    params,
  ),
};

/** Votes needed for approval: ceil(threshold% of the eligible voters), at least one. */
function required(thresholdPercent, voters) {
  return Math.max(1, Math.ceil((Number(thresholdPercent) * Number(voters)) / 100));
}

/** OPEN -> APPROVED / REJECTED as soon as the outcome is certain. */
function outcome(vote, yes, no) {
  const need = required(vote.threshold_percent, vote.eligible_voters);
  if (yes >= need) return 'APPROVED';
  if (Number(vote.eligible_voters) - no < need) return 'REJECTED';
  return 'OPEN';
}

async function notifyGroup(groupId, title, body, conn, { except } = {}) {
  for (const m of await repo.activeMembers(groupId, conn)) {
    if (m.user_id && m.member_id !== except) await notifier.portal(m.user_id, 'VOTE', title, body, conn);
  }
}

/** Candidates for the Admin's "Start a vote" form. */
async function candidates(groupId) {
  const round = await repo.nextRound(groupId);
  const members = (await repo.activeMembers(groupId)).filter((m) => !m.has_won && !['BLACKLISTED', 'FLAGGED'].includes(m.state));
  return {
    round: round ? { round_id: round.round_id, round_number: round.round_number, due_date: round.due_date, status: round.status } : null,
    members: members.map((m) => ({ member_id: m.member_id, full_name: m.full_name })),
    thresholdPercent: await settings.getInt('vote_threshold_percent', 100, groupId),
    durationDays: await settings.getInt('vote_duration_days', 3, groupId),
  };
}

async function open({ groupId, nomineeMemberId, reason }, actor) {
  const threshold = await settings.getInt('vote_threshold_percent', 100, groupId);
  const days = await settings.getInt('vote_duration_days', 3, groupId);
  return db.withTransaction(async (conn) => {
    const group = await repo.group(groupId, conn);
    if (!group) throw new NotFoundError('Group not found.');
    if (group.status !== 'FROZEN') throw new ConflictError('A vote can only be held after the group has started and before it closes.');
    const round = await repo.nextRound(groupId, conn);
    if (!round) throw new ConflictError('This group has no round left to award.');
    if (await repo.liveVoteForRound(round.round_id, conn)) throw new ConflictError(`Round ${round.round_number} already has an open or approved vote.`);
    const roster = await repo.activeMembers(groupId, conn);
    const nominee = roster.find((m) => m.member_id === nomineeMemberId);
    if (!nominee) throw new ValidationError('The nominee must be an active member of this group.', { fields: { nomineeMemberId: 'Select an active member of this group.' } });
    if (nominee.has_won) throw new ValidationError('This member has already received a payout in this group.', { fields: { nomineeMemberId: 'This member has already won.' } });
    if (['BLACKLISTED', 'FLAGGED'].includes(nominee.state)) throw new ValidationError('A blacklisted or flagged member cannot be nominated.', { fields: { nomineeMemberId: 'This member cannot be nominated.' } });
    const voters = roster.filter((m) => m.member_id !== nomineeMemberId).length;
    if (voters < 1) throw new ConflictError('There are no other members to vote.');

    const closesAt = toSqlDateTime(new Date(Date.now() + days * 86400000));
    const r = await db.query(
      `INSERT INTO winner_votes (group_id, round_id, nominee_member_id, reason, threshold_percent, eligible_voters, created_by, closes_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [groupId, round.round_id, nomineeMemberId, reason, threshold, voters, actor.actorUserId, closesAt], conn,
    );
    const voteId = r.insertId;
    await audit.record(actor, 'VOTE_OPENED', 'winner_votes', voteId, { groupId, roundId: round.round_id, nomineeMemberId, threshold, voters }, 'SUCCESS', conn);
    const need = required(threshold, voters);
    await notifyGroup(groupId, `Vote: give round ${round.round_number} of ${group.name} to ${nominee.full_name}`,
      `The Equb Manager has opened a vote in ${group.name}. Proposal: ${nominee.full_name} receives the payout of round ${round.round_number} (due ${round.due_date}) without a lottery draw.\n`
      + `Reason: ${reason}\n`
      + `${need} of ${voters} members must vote YES (${threshold}%). Voting closes in ${days} day(s). Sign in to the member portal and open "Group Votes" to vote.`, conn, { except: nomineeMemberId });
    if (nominee.user_id) {
      await notifier.portal(nominee.user_id, 'VOTE', `Your group is voting on giving you round ${round.round_number}`,
        `The members of ${group.name} are voting on giving you the payout of round ${round.round_number}. You will be told the result. Reason recorded: ${reason}`, conn);
    }
    return { voteId, roundNumber: round.round_number, required: need, voters };
  });
}

async function finish(vote, status, actor, conn) {
  await repo.setStatus(vote.vote_id, status, conn);
  await audit.record(actor, `VOTE_${status}`, 'winner_votes', vote.vote_id, { roundId: vote.round_id, nomineeMemberId: vote.nominee_member_id }, 'SUCCESS', conn);
  const info = await db.one(
    `SELECT g.name AS group_name, r.round_number, m.full_name AS nominee_name FROM winner_votes v JOIN equb_groups g ON g.group_id = v.group_id
       JOIN rounds r ON r.round_id = v.round_id JOIN members m ON m.member_id = v.nominee_member_id WHERE v.vote_id = ?`, [vote.vote_id], conn,
  );
  const text = {
    APPROVED: `The group agreed: ${info.nominee_name} will receive the payout of round ${info.round_number} when the round is complete. No lottery draw will be held for this round.`,
    REJECTED: `The vote to give round ${info.round_number} to ${info.nominee_name} did not reach the required number of YES votes. The round will be decided by the normal lottery draw.`,
    EXPIRED: `Voting time ended before enough members voted. Round ${info.round_number} will be decided by the normal lottery draw.`,
    CANCELLED: `The Equb Manager cancelled the vote about round ${info.round_number}. The round will be decided by the normal lottery draw.`,
  }[status];
  if (text) {
    await notifyGroup(vote.group_id, `Vote result in ${info.group_name}: ${status.toLowerCase()}`, text, conn);
    await notifier.portalToRole('ADMIN', 'VOTE', `Vote #${vote.vote_id} ${status.toLowerCase()}`, `${info.group_name}, round ${info.round_number}: ${text}`, conn);
  }
}

async function cast(voteId, memberId, choice, actor) {
  return db.withTransaction(async (conn) => {
    const vote = await repo.lock(voteId, conn);
    if (!vote) throw new NotFoundError('Vote not found.');
    if (vote.status !== 'OPEN') throw new ConflictError('This vote is closed.');
    if (new Date(vote.closes_at) <= new Date()) throw new ConflictError('Voting time for this vote has ended.');
    if (vote.nominee_member_id === memberId) throw new ForbiddenError('The nominated member does not vote.');
    const gm = await db.one("SELECT 1 AS ok FROM group_members WHERE group_id = ? AND member_id = ? AND status = 'ACTIVE'", [vote.group_id, memberId], conn);
    if (!gm) throw new ForbiddenError('Only active members of this group can vote.');
    const already = await db.one('SELECT choice FROM winner_vote_ballots WHERE vote_id = ? AND member_id = ?', [voteId, memberId], conn);
    if (already) throw new ConflictError(`You have already voted ${already.choice}. Votes cannot be changed.`);
    await db.query('INSERT INTO winner_vote_ballots (vote_id, member_id, choice) VALUES (?, ?, ?)', [voteId, memberId, choice], conn);
    await audit.record(actor, 'VOTE_CAST', 'winner_votes', voteId, { memberId, choice }, 'SUCCESS', conn);
    const t = await repo.tally(voteId, conn);
    const status = outcome(vote, Number(t.yes), Number(t.no));
    if (status !== 'OPEN') await finish(vote, status, audit.SYSTEM || actor, conn);
    return { status, yes: Number(t.yes), no: Number(t.no), required: required(vote.threshold_percent, vote.eligible_voters) };
  });
}

async function cancel(voteId, actor) {
  return db.withTransaction(async (conn) => {
    const vote = await repo.lock(voteId, conn);
    if (!vote) throw new NotFoundError('Vote not found.');
    if (!['OPEN', 'APPROVED'].includes(vote.status)) throw new ConflictError(`A ${vote.status} vote cannot be cancelled.`);
    await finish(vote, 'CANCELLED', actor, conn);
    return { ok: true };
  });
}

/** Scheduler: close OPEN votes whose voting time has ended. */
async function expireDue() {
  const due = await db.query("SELECT vote_id FROM winner_votes WHERE status = 'OPEN' AND closes_at <= UTC_TIMESTAMP()");
  let expired = 0;
  for (const { vote_id: id } of due) {
    await db.withTransaction(async (conn) => {
      const vote = await repo.lock(id, conn);
      if (!vote || vote.status !== 'OPEN') return;
      const t = await repo.tally(id, conn);
      const status = outcome(vote, Number(t.yes), Number(t.no));
      await finish(vote, status === 'OPEN' ? 'EXPIRED' : status, audit.SCHEDULER, conn);
      expired++;
    });
  }
  return { votesClosed: expired };
}

/** Used by the Lottery module inside the draw transaction. */
const approvedForRound = (roundId, conn) => db.one("SELECT * FROM winner_votes WHERE round_id = ? AND status = 'APPROVED' LIMIT 1 FOR UPDATE", [roundId], conn);
async function markApplied(vote, actor, conn) {
  await repo.setStatus(vote.vote_id, 'APPLIED', conn);
  await audit.record(actor, 'VOTE_APPLIED', 'winner_votes', vote.vote_id, { roundId: vote.round_id, nomineeMemberId: vote.nominee_member_id }, 'SUCCESS', conn);
}
async function markNotApplicable(vote, reason, actor, conn) {
  await repo.setStatus(vote.vote_id, 'CANCELLED', conn);
  await audit.record(actor, 'VOTE_NOT_APPLIED', 'winner_votes', vote.vote_id, { roundId: vote.round_id, reason }, 'INFO', conn);
}

async function list(user, groupId) {
  if (user.role === 'MEMBER') {
    const rows = await repo.list(
      `WHERE v.group_id IN (SELECT group_id FROM group_members WHERE member_id = ? AND status = 'ACTIVE')${groupId ? ' AND v.group_id = ?' : ''}`,
      groupId ? [user.memberId, groupId] : [user.memberId],
    );
    const mine = await db.query('SELECT vote_id, choice FROM winner_vote_ballots WHERE member_id = ?', [user.memberId]);
    const byVote = new Map(mine.map((b) => [b.vote_id, b.choice]));
    return rows.map((v) => ({ ...v, my_choice: byVote.get(v.vote_id) || null, is_nominee: v.nominee_member_id === user.memberId, required: required(v.threshold_percent, v.eligible_voters) }));
  }
  const rows = await repo.list(groupId ? 'WHERE v.group_id = ?' : '', groupId ? [groupId] : []);
  return rows.map((v) => ({ ...v, required: required(v.threshold_percent, v.eligible_voters) }));
}

async function ballots(voteId) {
  return db.query(
    `SELECT b.member_id, m.full_name, b.choice, b.cast_at FROM winner_vote_ballots b JOIN members m ON m.member_id = b.member_id
      WHERE b.vote_id = ? ORDER BY b.cast_at`, [voteId],
  );
}

module.exports = { required, outcome, candidates, open, cast, cancel, expireDue, approvedForRound, markApplied, markNotApplicable, list, ballots };
