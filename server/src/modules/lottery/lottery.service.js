'use strict';
/**
 * Lottery module (Table 3.4): cryptographic winner selection, persistence of
 * seed, SHA-256 result hash and eligible-member JSON, early-winner detection,
 * and the Auditor verification endpoint (UC-06, FR-5.1 - FR-5.5).
 */
const db = require('../../core/db');
const rules = require('./lottery.rules');
const rounds = require('../rounds/rounds.service');
const groups = require('../groups/groups.service');
const members = require('../members/members.service');
const audit = require('../audit/audit.service');
const notifier = require('../../core/notifier');
const settings = require('../../core/settings');
const votes = require('../votes/votes.service');
const crypto = require('crypto');
const { t } = require('../../core/i18n');
const { eatDate, toSqlDateTime } = require('../../core/time');
const { ConflictError, NotFoundError, ForbiddenError } = require('../../core/errors');

const repo = {
  /** BR-L-01, BR-L-02, FR-5.2: active, not yet awarded in this cycle, no OVERDUE entries in the group, not blacklisted. */
  eligible: (roundId, groupId, conn) => db.query(
    `SELECT gm.member_id FROM group_members gm JOIN members m ON m.member_id = gm.member_id
      WHERE gm.group_id = ? AND gm.status = 'ACTIVE' AND gm.has_won = 0 AND m.state NOT IN ('BLACKLISTED','FLAGGED')
        AND NOT EXISTS (SELECT 1 FROM contributions c JOIN rounds r ON r.round_id = c.round_id
                         WHERE c.member_id = gm.member_id AND r.group_id = ? AND c.status = 'OVERDUE')
      ORDER BY gm.member_id`,
    [groupId, groupId], conn,
  ),
  insert: async (x, conn) => (await db.query(
    `INSERT INTO lottery_results (round_id, winner_member_id, seed, result_hash, eligible_members_json, drawn_at, is_early_winner, triggered_by, witness_user_id, vote_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [x.roundId, x.winnerId, x.seed, x.hash, JSON.stringify(x.eligible), x.drawnAt, x.early ? 1 : 0, x.triggeredBy, x.witness || null, x.voteId || null], conn,
  )).insertId,
  byRound: (roundId) => db.one(
    `SELECT lr.*, m.full_name AS winner_name, r.round_number, r.group_id, r.pool_total, g.name AS group_name, u.username AS witness_username
       FROM lottery_results lr JOIN rounds r ON r.round_id = lr.round_id JOIN equb_groups g ON g.group_id = r.group_id
       JOIN members m ON m.member_id = lr.winner_member_id LEFT JOIN users u ON u.user_id = lr.witness_user_id
      WHERE lr.round_id = ?`, [roundId],
  ),
  list: (groupIds) => db.query(
    `SELECT lr.lottery_id, lr.round_id, lr.winner_member_id, lr.result_hash, lr.seed, lr.drawn_at, lr.is_early_winner, lr.triggered_by, lr.vote_id,
            JSON_LENGTH(lr.eligible_members_json) AS eligible_count, m.full_name AS winner_name, r.round_number, r.pool_total,
            g.group_id, g.name AS group_name, p.status AS payout_status
       FROM lottery_results lr JOIN rounds r ON r.round_id = lr.round_id JOIN equb_groups g ON g.group_id = r.group_id
       JOIN members m ON m.member_id = lr.winner_member_id LEFT JOIN payouts p ON p.round_id = lr.round_id
      ${groupIds ? 'WHERE g.group_id IN (?)' : ''} ORDER BY lr.drawn_at DESC LIMIT 500`,
    groupIds ? [groupIds] : [],
  ),
  insertPayout: async (roundId, memberId, amount, conn) => (await db.query(
    "INSERT INTO payouts (round_id, member_id, amount, status) VALUES (?, ?, ?, 'PENDING_APPROVAL')", [roundId, memberId, amount], conn,
  )).insertId,
};

/**
 * UC-06 Run Lottery Draw. triggeredBy: 'SCHEDULER' | 'ADMIN'.
 * If the group approved a vote for this round, the nominee is awarded the round instead
 * of a random draw (triggered_by = VOTE). The record stays verifiable: the eligible list
 * is the nominee alone and the seed is derived from the vote, so the recomputed hash and
 * the seed-selected winner still match.
 */
async function draw(roundId, triggeredBy, actor) {
  return db.withTransaction(async (conn) => {
    const locked = await rounds.lockById(roundId, conn);
    if (!locked) throw new NotFoundError('Round not found.');
    if (locked.status !== 'READY_FOR_DRAW') {
      // BR-L-04: no draw until every eligible member's contribution status is finalized.
      throw new ConflictError(`The draw cannot run while the round is ${locked.status}. All contributions must be finalized first (BR-L-04).`);
    }
    const round = await rounds.getRound(roundId);
    const earlyPercent = await settings.getInt('early_winner_percent', 30, round.group_id);
    let eligibleIds = (await repo.eligible(roundId, round.group_id, conn)).map((r) => r.member_id);

    const vote = await votes.approvedForRound(roundId, conn);
    let voteId = null;
    if (vote && eligibleIds.includes(vote.nominee_member_id)) {
      voteId = vote.vote_id;
      eligibleIds = [vote.nominee_member_id];
      triggeredBy = 'VOTE';
    } else if (vote) {
      await votes.markNotApplicable(vote, 'nominee is no longer eligible (overdue, blacklisted, flagged or already won)', actor, conn);
    }

    if (eligibleIds.length === 0) { // UC-06 A1
      await rounds.transition(roundId, 'CONTESTED', actor, conn, { reason: 'empty eligible pool' });
      await notifier.portalToRole('ADMIN', 'LOTTERY', t('notifications.drawContestedTitle'), t('notifications.drawContestedBody', { group: round.group_name, round: round.round_number }), conn);
      return { contested: true };
    }

    const seed = voteId
      ? crypto.createHash('sha256').update(`vote|${voteId}|${roundId}|${vote.nominee_member_id}`).digest('hex')
      : rules.newSeed();
    const index = rules.deriveIndex(seed, eligibleIds.length); // UC-06 A2: single member -> index 0, list still persisted
    const winnerId = eligibleIds[index];
    const hash = rules.resultHash(roundId, eligibleIds, seed, winnerId);
    const early = rules.isEarlyWinner(round.round_number, Number(round.total_rounds), earlyPercent);
    const drawnAt = new Date();

    const lotteryId = await repo.insert({
      roundId, winnerId, seed, hash, eligible: eligibleIds, drawnAt: toSqlDateTime(drawnAt), early, triggeredBy, witness: actor.actorUserId, voteId,
    }, conn);
    if (voteId) await votes.markApplied(vote, actor, conn);
    await rounds.setWinner(roundId, winnerId, conn);
    await rounds.transition(roundId, 'DRAWN', actor, conn, { lotteryId });
    await groups.markWon(round.group_id, winnerId, conn);
    await audit.record(actor, 'LOTTERY_DRAWN', 'lottery_results', lotteryId, {
      roundId, winnerId, eligibleCount: eligibleIds.length, seed, resultHash: hash, earlyWinner: early, triggeredBy,
    }, 'SUCCESS', conn);

    const winner = await members.getMemberRow(winnerId, conn);
    if (['ACTIVE', 'AT_RISK'].includes(winner.state)) await members.setState(winnerId, 'AWARDED', actor, conn, { roundId });

    const pool = await rounds.recomputePool(roundId, conn);
    const payoutId = await repo.insertPayout(roundId, winnerId, pool, conn);
    await audit.record(actor, 'PAYOUT_QUEUED', 'payouts', payoutId, { roundId, memberId: winnerId, amount: pool, earlyWinner: early }, 'SUCCESS', conn);
    await rounds.transition(roundId, 'AWAITING_PAYOUT', actor, conn, { payoutId, guarantorRequired: early });

    const extra = (voteId ? 'Your group voted to give you this round. ' : '')
      + (early ? t('notifications.earlyWinnerExtra') : 'Your payout is awaiting approval by the Equb Manager.');
    if (winner.user_id) await notifier.portal(winner.user_id, 'LOTTERY', t('notifications.winnerTitle'), t('notifications.winnerBody', { group: round.group_name, round: round.round_number, extra }), conn);
    await notifier.sms(winner.phone, `Addis Digital Ekub: you won ${round.group_name} round ${round.round_number}. ${extra}`, conn);
    // Every other member of the group learns the result of the round (portal + email).
    const others = await db.query(
      `SELECT m.user_id FROM group_members gm JOIN members m ON m.member_id = gm.member_id
        WHERE gm.group_id = ? AND gm.status = 'ACTIVE' AND gm.member_id <> ? AND m.user_id IS NOT NULL`, [round.group_id, winnerId], conn,
    );
    const remaining = Number(round.total_rounds) - Number(round.round_number);
    for (const o of others) {
      await notifier.portal(o.user_id, 'LOTTERY', `${round.group_name}: round ${round.round_number} result`,
        `${winner.full_name} ${voteId ? 'was awarded' : 'won'} round ${round.round_number} of ${round.group_name}${voteId ? ' by group vote' : ' in the lottery draw'}. `
        + (remaining > 0 ? `${remaining} round(s) remain. Keep paying on time to stay eligible for the next draw.` : 'This was the last round of the cycle.'), conn);
    }
    await notifier.portalToRole('ADMIN', 'PAYOUT', 'New payout awaiting approval', `${winner.full_name} won ${round.group_name} round ${round.round_number}.${early ? ' Early winner: guarantor required.' : ''}`, conn);

    return { lotteryId, winnerId, winnerName: winner.full_name, eligibleCount: eligibleIds.length, earlyWinner: early, resultHash: hash, payoutId, awardedByVote: Boolean(voteId), voteId };
  });
}

/** Scheduler: run draws for rounds that are READY_FOR_DRAW and whose due date has arrived. */
async function runDueDraws() {
  const today = eatDate();
  let drawn = 0; let contested = 0;
  for (const r of await rounds.listByStatus(['READY_FOR_DRAW'])) {
    if (r.due_date > today) continue;
    try {
      const out = await draw(r.round_id, 'SCHEDULER', audit.SCHEDULER);
      if (out.contested) contested++; else drawn++;
    } catch (e) {
      await audit.record(audit.SCHEDULER, 'LOTTERY_DRAW_SKIPPED', 'rounds', r.round_id, { reason: e.message }, 'FAILED');
    }
  }
  return { drawn, contested };
}

/** Auditor verification: recompute the SHA-256 hash and the seed-selected winner from stored fields. */
async function verify(roundId) {
  const lr = await repo.byRound(roundId);
  if (!lr) throw new NotFoundError('No draw has been recorded for this round.');
  const eligible = typeof lr.eligible_members_json === 'string' ? JSON.parse(lr.eligible_members_json) : lr.eligible_members_json;
  const recomputedHash = rules.resultHash(lr.round_id, eligible, lr.seed, lr.winner_member_id);
  const selected = eligible[rules.deriveIndex(lr.seed, eligible.length)];
  return {
    roundId: lr.round_id, groupName: lr.group_name, roundNumber: lr.round_number, drawnAt: lr.drawn_at, triggeredBy: lr.triggered_by,
    winnerMemberId: lr.winner_member_id, winnerName: lr.winner_name, eligibleMemberIds: eligible, seed: lr.seed,
    storedHash: lr.result_hash, recomputedHash, hashMatches: recomputedHash === lr.result_hash,
    seedSelectedMemberId: selected, winnerMatchesSeed: selected === lr.winner_member_id, earlyWinner: Boolean(lr.is_early_winner),
    canonicalInput: `${lr.round_id}|${eligible.join(',')}|${lr.seed}|${lr.winner_member_id}`,
    voteId: lr.vote_id || null,
    voteSeedMatches: lr.vote_id ? require('crypto').createHash('sha256').update(`vote|${lr.vote_id}|${lr.round_id}|${lr.winner_member_id}`).digest('hex') === lr.seed : null,
  };
}

/** FR-5.5: results are public to the members of the group. */
async function results(user, groupId) {
  if (user.role === 'MEMBER') {
    const mine = (await groups.groupsForMember(user.memberId)).map((g) => g.group_id);
    if (groupId && !mine.includes(groupId)) throw new ForbiddenError();
    if (!mine.length) return [];
    const rows = await repo.list(groupId ? [groupId] : mine);
    return rows.map(({ seed, ...r }) => r);
  }
  return repo.list(groupId ? [groupId] : null);
}

async function eligiblePreview(roundId) {
  const round = await rounds.getRound(roundId);
  const ids = (await repo.eligible(roundId, round.group_id)).map((r) => r.member_id);
  return { roundId, eligibleMemberIds: ids, count: ids.length };
}

module.exports = { draw, runDueDraws, verify, results, eligiblePreview };
