'use strict';
/**
 * Scheduler module (Table 3.4): node-cron orchestrator. The Scheduler is the
 * automated system actor (BR-A-01): it has no human login and records its audit
 * entries with actor_type SCHEDULER.
 *   - Penalty accrual: nightly at 00:00 EAT
 *   - Lottery draws: daily at the configured draw time (system_config.lottery_draw_time)
 *   - Round lifecycle + group start: hourly
 *   - Chapa checkout confirmation / expiry: every 2 minutes
 *   - Payment reminder emails: daily at 08:00 EAT
 *   - Group vote closing: hourly with the round lifecycle job
 *   - Resume interrupted Chapa payout transfers: every 15 minutes
 *   - Notification outbox delivery: every minute
 *   - Database backup: nightly at 01:00 EAT
 * Missed runs are not back-filled (Section 3.5.7.1). During shutdown no new job starts.
 */
const cron = require('node-cron');
const db = require('../../core/db');
const logger = require('../../core/logger');
const settings = require('../../core/settings');
const notifier = require('../../core/notifier');
const audit = require('../audit/audit.service');
const penalty = require('../penalty/penalty.service');
const lottery = require('../lottery/lottery.service');
const rounds = require('../rounds/rounds.service');
const groups = require('../groups/groups.service');
const contributions = require('../contributions/contributions.service');
const payouts = require('../payouts/payouts.service');
const { NotFoundError } = require('../../core/errors');
const authRepo = require('../auth/auth.repository');
const { runBackup } = require('./backup');
const reminders = require('../reminders/reminders.service');
const votes = require('../votes/votes.service');

const TZ = 'Africa/Addis_Ababa';
let draining = false;
const running = new Set();
const tasks = [];

const JOBS = {
  penalty: { label: 'Nightly penalty accrual', run: () => penalty.runNightly() },
  lottery: { label: 'Scheduled lottery draws', run: async () => ({ ...(await rounds.advanceStatuses()), ...(await lottery.runDueDraws()) }) },
  rounds: { label: 'Round lifecycle, group start and vote closing', run: async () => ({ ...(await groups.startDueGroups()), ...(await rounds.advanceStatuses()), ...(await votes.expireDue()) }) },
  reminders: { label: 'Payment reminder emails', run: () => reminders.sendDueReminders() },
  payments: { label: 'Confirm paid and expire abandoned Chapa checkouts', run: async () => ({ ...(await contributions.syncPending()), ...(await contributions.expireAbandoned()) }) },
  payouts: { label: 'Resume interrupted Chapa transfers', run: () => payouts.resumeStale() },
  outbox: { label: 'Deliver queued notifications', run: () => notifier.flushOutbox(), quiet: true },
  backup: { label: 'Encrypted database backup', run: () => runBackup() },
  housekeeping: { label: 'Expired session purge', run: async () => { await authRepo.purgeDenylist(); return { ok: true }; }, quiet: true },
};

async function runJob(name, trigger = 'cron') {
  const job = JOBS[name];
  if (!job) throw new NotFoundError(`Unknown scheduler job "${name}".`);
  if (draining) return { skipped: 'shutting down' };
  if (running.has(name)) return { skipped: 'already running' };
  running.add(name);
  let runId = null;
  if (!job.quiet) {
    const r = await db.query("INSERT INTO scheduler_runs (job_name, started_at) VALUES (?, UTC_TIMESTAMP())", [name]);
    runId = r.insertId;
    logger.info('scheduler job start', { job: name, trigger });
  }
  try {
    const summary = await job.run();
    if (runId) {
      await db.query("UPDATE scheduler_runs SET status = 'SUCCESS', finished_at = UTC_TIMESTAMP(), summary = ? WHERE run_id = ?", [JSON.stringify(summary), runId]);
      await audit.record(audit.SCHEDULER, `SCHEDULER_${name.toUpperCase()}`, 'scheduler_runs', runId, { trigger, ...summary }, 'SUCCESS');
      logger.info('scheduler job success', { job: name, summary });
    }
    return summary;
  } catch (e) {
    logger.error('scheduler job failed', { job: name, error: e.message });
    if (runId) {
      await db.query("UPDATE scheduler_runs SET status = 'FAILED', finished_at = UTC_TIMESTAMP(), summary = ? WHERE run_id = ?", [e.message.slice(0, 1000), runId]);
      await audit.record(audit.SCHEDULER, `SCHEDULER_${name.toUpperCase()}`, 'scheduler_runs', runId, { trigger, error: e.message }, 'FAILED');
    }
    throw e;
  } finally {
    running.delete(name);
  }
}

function safe(name) {
  return () => runJob(name).catch(() => { /* already logged */ });
}

function start() {
  const opts = { timezone: TZ };
  tasks.push(cron.schedule('0 0 * * *', safe('penalty'), opts));
  tasks.push(cron.schedule('0 1 * * *', safe('backup'), opts));
  tasks.push(cron.schedule('5 * * * *', safe('rounds'), opts));
  tasks.push(cron.schedule('*/2 * * * *', safe('payments'), opts));
  tasks.push(cron.schedule('7,22,37,52 * * * *', safe('payouts'), opts));
  tasks.push(cron.schedule('* * * * *', safe('outbox'), opts));
  tasks.push(cron.schedule('30 3 * * *', safe('housekeeping'), opts));
  tasks.push(cron.schedule('0 8 * * *', safe('reminders'), opts));
  // Lottery: check each minute whether the configured draw time (EAT) has been reached.
  tasks.push(cron.schedule('* * * * *', async () => {
    const at = await settings.getString('lottery_draw_time', '10:00').catch(() => '10:00');
    const now = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
    if (now === at) await runJob('lottery').catch(() => {});
  }, opts));
  logger.info('scheduler registered', { jobs: Object.keys(JOBS) });
}

/** Graceful shutdown: refuse new jobs and wait for running ones. */
async function drain(timeoutMs = 25000) {
  draining = true;
  tasks.forEach((t) => t.stop());
  const until = Date.now() + timeoutMs;
  while (running.size && Date.now() < until) await new Promise((r) => setTimeout(r, 200));
  return running.size === 0;
}

/** Plain-language result of a job run, for the Admin ("Run now" and the audit log). */
const RESULT_TEXT = {
  started: ['group started', 'groups started'], opened: ['round opened', 'rounds opened'], ready: ['round ready for the draw', 'rounds ready for the draw'],
  drawn: ['lottery draw completed', 'lottery draws completed'], contested: ['round could not be drawn (no eligible members)', 'rounds could not be drawn (no eligible members)'],
  confirmed: ['Chapa payment confirmed', 'Chapa payments confirmed'], abandoned: ['unpaid checkout expired', 'unpaid checkouts expired'],
  resumed: ['payout transfer resumed', 'payout transfers resumed'], sent: ['notification sent', 'notifications sent'],
  overdueCreated: ['contribution marked overdue', 'contributions marked overdue'], flagged: ['member flagged for blacklist review', 'members flagged for blacklist review'],
  blacklisted: ['member blacklisted', 'members blacklisted'], remindersSent: ['payment reminder sent', 'payment reminders sent'],
  votesClosed: ['group vote closed', 'group votes closed'],
};
function describe(summary) {
  if (!summary || typeof summary !== 'object') return 'Finished.';
  if (summary.skipped) return `Not run: ${summary.skipped}.`;
  if (summary.file) return `Backup saved as ${summary.file} (${Math.round(summary.bytes / 1024)} KB)${summary.pruned ? `, ${summary.pruned} old backup(s) removed` : ''}.`;
  const parts = Object.entries(RESULT_TEXT).filter(([k]) => Number(summary[k]) > 0).map(([k, [one, many]]) => `${summary[k]} ${Number(summary[k]) === 1 ? one : many}`);
  return parts.length ? `${parts.join(', ')}.` : 'Finished. There was nothing to do.';
}

const recentRuns = () => db.query('SELECT * FROM scheduler_runs ORDER BY run_id DESC LIMIT 50');
const jobList = () => Object.entries(JOBS).map(([name, j]) => ({ name, label: j.label, running: running.has(name) }));

module.exports = { start, drain, runJob, recentRuns, jobList, describe };
