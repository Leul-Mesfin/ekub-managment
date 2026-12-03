'use strict';
/**
 * Payment reminders (change request 2026-12). Every morning the Scheduler emails each
 * member who still owes the contribution of an open round:
 *   - DUE_SOON  : payment_reminder_days before the due date,
 *   - DUE_TODAY : on the due date.
 * Each reminder is sent once per member, round and kind (email_reminders).
 * Overdue and penalty notices are sent by the Penalty module.
 */
const db = require('../../core/db');
const settings = require('../../core/settings');
const notifier = require('../../core/notifier');
const rounds = require('../rounds/rounds.service');
const contributions = require('../contributions/contributions.service');
const { eatDate, addDays } = require('../../core/time');
const { santimToEtbString } = require('../../core/money');

async function claim(memberId, roundId, kind, conn) {
  const r = await db.query('INSERT IGNORE INTO email_reminders (member_id, round_id, kind) VALUES (?, ?, ?)', [memberId, roundId, kind], conn);
  return r.affectedRows === 1;
}

async function sendDueReminders() {
  const today = eatDate();
  const days = await settings.getInt('payment_reminder_days', 2);
  const horizon = addDays(today, Math.max(0, days));
  let sent = 0;
  for (const r of await rounds.listByStatus(['OPEN', 'COLLECTING'])) {
    if (r.due_date < today || r.due_date > horizon) continue;
    const kind = r.due_date === today ? 'DUE_TODAY' : 'DUE_SOON';
    const pol = await contributions.policy(r.group_id);
    for (const o of await rounds.obligations(r.round_id)) {
      const owed = Number(r.contribution_amount) - Number(o.paid);
      if (owed <= 0 || Number(o.pending_rows) > 0) continue;
      await db.withTransaction(async (conn) => {
        if (!(await claim(o.member_id, r.round_id, kind, conn))) return;
        const m = await db.one('SELECT user_id FROM members WHERE member_id = ?', [o.member_id], conn);
        if (!m || !m.user_id) return;
        const when = kind === 'DUE_TODAY' ? 'today' : `on ${r.due_date}`;
        await notifier.portal(m.user_id, 'REMINDER', kind === 'DUE_TODAY' ? 'Your Ekub contribution is due today' : 'Upcoming Ekub contribution',
          `Your contribution of ETB ${santimToEtbString(owed)} for ${r.group_name}, round ${r.round_number}, is due ${when}. `
          + `Pay through the member portal (Pay Contribution) or at the office. After a ${pol.grace}-day grace period a late penalty of `
          + `${contributions.describePenalty(pol)} is charged for each late cycle, and members with overdue contributions cannot win the lottery.`, conn);
        sent++;
      });
    }
  }
  return { remindersSent: sent };
}

module.exports = { sendDueReminders };
