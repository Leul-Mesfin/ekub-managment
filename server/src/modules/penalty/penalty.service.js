'use strict';
/**
 * Penalty module (Table 3.4, Figure 2.13 Nightly Penalty Accrual):
 *  - scans every round whose grace period has expired,
 *  - classifies unpaid obligations as OVERDUE (BR-C-02) and accrues the 5% per
 *    cycle penalty (BR-C-03, FR-8.1),
 *  - flags members with three consecutive overdue contributions for Admin
 *    blacklist review (BR-B-01, FR-8.2),
 *  - automatically blacklists post-payout defaulters and notifies the guarantor
 *    (BR-B-02, FR-8.3).
 * One round is processed per transaction, yielding to the event loop between rounds.
 */
const db = require('../../core/db');
const contributions = require('../contributions/contributions.service');
const members = require('../members/members.service');
const blacklist = require('../blacklist/blacklist.service');
const rounds = require('../rounds/rounds.service');
const audit = require('../audit/audit.service');
const notifier = require('../../core/notifier');
const { t } = require('../../core/i18n');
const { eatDate, addDays } = require('../../core/time');
const { santimToEtbString } = require('../../core/money');

const repo = {
  /** Rounds past their due date; each group's own grace period is applied in runNightly. */
  roundsPastDue: (today) => db.query(
    `SELECT r.round_id, r.group_id, r.due_date FROM rounds r
      WHERE r.status <> 'SCHEDULED' AND r.due_date < ? ORDER BY r.due_date, r.round_id`,
    [today],
  ),
  membersWithOverdue: () => db.query("SELECT DISTINCT member_id FROM contributions WHERE status = 'OVERDUE'"),
};

async function runNightly(actor = audit.SCHEDULER) {
  const pol = await contributions.policy();
  const today = eatDate();
  const newlyOverdue = new Set();
  let roundsScanned = 0; let overdueCreated = 0;

  for (const { round_id: roundId, group_id: groupId, due_date: dueDate } of await repo.roundsPastDue(today)) {
    const gpol = await contributions.policy(groupId); // per-group grace period and penalty
    if (addDays(dueDate, gpol.grace) >= today) continue;
    await db.withTransaction(async (conn) => {
      await rounds.lockById(roundId, conn);
      const round = await rounds.getRound(roundId);
      for (const o of await rounds.obligations(roundId, conn)) {
        if (Number(o.paid) >= Number(round.contribution_amount)) continue;
        const r = await contributions.markOverdue(round, o.member_id, today, gpol, conn);
        if (r.created) {
          newlyOverdue.add(o.member_id); overdueCreated++;
          const m = await members.getMemberRow(o.member_id, conn);
          if (m.user_id) {
            await notifier.portal(m.user_id, 'PENALTY', 'Contribution overdue - late penalty applied',
              `Your contribution of ETB ${santimToEtbString(r.outstanding)} for ${round.group_name}, round ${round.round_number} (due ${round.due_date}) was not paid within the ${gpol.grace}-day grace period. `
              + `A late penalty of ETB ${santimToEtbString(r.penalty)} has been added. The penalty for this group is ${contributions.describePenalty(gpol)} for each late cycle until the contribution is paid. `
              + 'Overdue members cannot win the lottery until they pay.', conn);
          }
        }
      }
    });
    roundsScanned++;
    await new Promise((resolve) => setImmediate(resolve));
  }

  let flagged = 0; let blacklisted = 0;
  for (const { member_id: memberId } of await repo.membersWithOverdue()) {
    await db.withTransaction(async (conn) => {
      const streak = await contributions.refreshStanding(memberId, actor, conn);
      const m = await members.getMemberRow(memberId, conn);
      if (m.state === 'BLACKLISTED') return;

      const defaultedGroups = await contributions.postPayoutOverdueGroups(memberId, conn);
      if (defaultedGroups.length) {
        const id = await blacklist.blacklistPostPayoutDefaulter(memberId, `Overdue contribution after receiving a payout (group ${defaultedGroups.map((g) => g.group_id).join(', ')}).`, actor, conn);
        if (id) blacklisted++;
        return;
      }
      if (streak >= pol.flagAt && newlyOverdue.has(memberId) && m.state !== 'FLAGGED') {
        await members.setState(memberId, 'FLAGGED', actor, conn, { consecutiveOverdue: streak });
        await audit.record(actor, 'BLACKLIST_REVIEW_FLAGGED', 'members', memberId, { consecutiveOverdue: streak }, 'SUCCESS', conn);
        await notifier.portalToRole('ADMIN', 'BLACKLIST', t('notifications.flaggedTitle'), t('notifications.flaggedBody', { name: m.full_name, code: members.memberCode(memberId), count: streak }), conn);
        flagged++;
      } else if (newlyOverdue.has(memberId)) {
        await notifier.sms(m.phone, 'Addis Digital Ekub: you have an overdue contribution. A late penalty applies for each cycle until it is paid. Check your email or the member portal for details.', conn);
      }
    });
    await new Promise((resolve) => setImmediate(resolve));
  }

  const advanced = await rounds.advanceStatuses(actor);
  return { roundsScanned, overdueCreated, flagged, blacklisted, ...advanced };
}

module.exports = { runNightly };
