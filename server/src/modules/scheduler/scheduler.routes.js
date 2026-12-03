'use strict';
const { numericIds } = require('../../core/params');
const router = require('express').Router();
const { authenticate, requireRole } = require('../../middleware/auth');
const { validate, z } = require('../../core/validate');
const wrap = require('../../core/wrap');
const scheduler = require('./scheduler.service');
const settings = require('../../core/settings');
const mailer = require('../../core/mailer');
const db = require('../../core/db');
const audit = require('../audit/audit.service');
const { etbToSantim } = require('../../core/money');
const { ValidationError, NotFoundError } = require('../../core/errors');

const int = (min, max) => (v) => /^\d{1,5}$/.test(v) && Number(v) >= min && Number(v) <= max;
const EDITABLE = {
  grace_period_days: int(0, 30),
  penalty_rate_bp: int(0, 5000),
  penalty_fixed_amount: int(0, 100000000), // santim (the screen sends ETB, converted below)
  early_winner_percent: int(1, 99),
  lottery_draw_time: (v) => /^([01]\d|2[0-3]):[0-5]\d$/.test(v),
  consecutive_overdue_flag: int(1, 99),
  pending_payment_ttl_hours: int(1, 999),
  vote_threshold_percent: int(1, 100),
  vote_duration_days: int(1, 30),
  payment_reminder_days: int(0, 14),
  registration_link_days: int(1, 30),
};

function normalizeValue(key, value) {
  if (key === 'penalty_fixed_amount') {
    try { return String(etbToSantim(value || '0', 'fixed penalty')); } catch (_) { throw new ValidationError('Enter an amount in ETB, for example 50 or 50.00.', { fields: { value: 'Enter an amount in ETB.' } }); }
  }
  return value;
}

router.use(authenticate);

// System configuration (Section 3.5.7.4): read at request time with a short cache TTL; no restart needed.
router.get('/settings', requireRole('ADMIN', 'AUDITOR'), wrap(async (_req, res) => res.json(Object.values(await settings.all()))));

/** Defaults plus the groups that have their own value for each business rule. */
router.get('/rules', requireRole('ADMIN', 'AUDITOR'), wrap(async (_req, res) => {
  const groups = await db.query("SELECT group_id, name, status FROM equb_groups WHERE status <> 'CLOSED' ORDER BY name");
  res.json({ settings: Object.values(await settings.all()), overrides: await settings.groupOverrides(), groupRuleKeys: settings.GROUP_RULE_KEYS, groups });
}));
router.get('/rules/group/:groupId', requireRole('ADMIN', 'RECORD_OFFICER', 'AUDITOR'), wrap(async (req, res) => res.json(await settings.effectiveForGroup(Number(req.params.groupId)))));

/**
 * Change a rule. scope ALL: the system default (used by every group without its own value).
 * scope GROUPS: only the selected groups get this value (change request 2026-12).
 */
router.put('/settings/:key', requireRole('ADMIN'), validate(z.object({
  value: z.string().trim().min(1, 'Enter a value.').max(50),
  scope: z.enum(['ALL', 'GROUPS']).default('ALL'),
  groupIds: z.array(z.coerce.number().int().positive()).optional().default([]),
})), wrap(async (req, res) => {
  const key = req.params.key;
  const check = EDITABLE[key];
  if (!check) throw new ValidationError('This setting cannot be changed here.');
  const value = normalizeValue(key, req.body.value);
  if (!check(value)) throw new ValidationError('The value is not valid for this setting.', { fields: { value: 'Invalid value.' } });
  const actor = audit.actorFromReq(req);
  if (req.body.scope === 'GROUPS') {
    if (!settings.GROUP_RULE_KEYS.includes(key)) throw new ValidationError('This setting applies to the whole system and cannot be set per group.');
    const ids = [...new Set(req.body.groupIds)];
    if (!ids.length) throw new ValidationError('Select at least one group.', { fields: { groupIds: 'Select at least one group.' } });
    await db.withTransaction(async (conn) => {
      const found = await db.query('SELECT group_id FROM equb_groups WHERE group_id IN (?)', [ids], conn);
      if (found.length !== ids.length) throw new NotFoundError('One of the selected groups does not exist.');
      for (const groupId of ids) {
        const before = await db.one('SELECT config_value FROM group_rules WHERE group_id = ? AND config_key = ? FOR UPDATE', [groupId, key], conn);
        await db.query(
          'INSERT INTO group_rules (group_id, config_key, config_value, updated_by) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE config_value = VALUES(config_value), updated_by = VALUES(updated_by)',
          [groupId, key, value, req.user.id], conn,
        );
        await audit.record(actor, 'GROUP_RULE_CHANGED', 'equb_groups', groupId, { key, before: before ? before.config_value : null, after: value }, 'SUCCESS', conn);
      }
    });
  } else {
    await db.withTransaction(async (conn) => {
      const before = await db.one('SELECT config_value FROM system_config WHERE config_key = ? FOR UPDATE', [key], conn);
      await db.query('UPDATE system_config SET config_value = ?, updated_by = ? WHERE config_key = ?', [value, req.user.id, key], conn);
      await audit.record(actor, 'CONFIG_CHANGED', 'system_config', null, { key, before: before && before.config_value, after: value }, 'SUCCESS', conn);
    });
  }
  settings.invalidate();
  res.json({ ok: true });
}));

/** Remove a group's own value so the group follows the system default again. */
router.delete('/settings/:key/groups/:groupId', requireRole('ADMIN'), wrap(async (req, res) => {
  const groupId = Number(req.params.groupId);
  await db.withTransaction(async (conn) => {
    const before = await db.one('SELECT config_value FROM group_rules WHERE group_id = ? AND config_key = ? FOR UPDATE', [groupId, req.params.key], conn);
    if (!before) throw new NotFoundError('This group has no own value for this setting.');
    await db.query('DELETE FROM group_rules WHERE group_id = ? AND config_key = ?', [groupId, req.params.key], conn);
    await audit.record(audit.actorFromReq(req), 'GROUP_RULE_REMOVED', 'equb_groups', groupId, { key: req.params.key, before: before.config_value }, 'SUCCESS', conn);
  });
  settings.invalidate();
  res.json({ ok: true });
}));

router.get('/jobs', requireRole('ADMIN', 'AUDITOR'), wrap(async (_req, res) => res.json({ jobs: scheduler.jobList() })));
router.post('/jobs/:name/run', requireRole('ADMIN'), wrap(async (req, res) => {
  await audit.record(audit.actorFromReq(req), 'SCHEDULER_MANUAL_TRIGGER', 'scheduler_runs', null, { job: req.params.name }, 'INFO');
  const summary = await scheduler.runJob(req.params.name, `manual:${req.user.username}`);
  res.json({ summary, message: scheduler.describe(summary) });
}));

/** Email status for the Settings page; "test" sends a test email to the signed-in Admin. */
router.get('/email', requireRole('ADMIN'), wrap(async (_req, res) => res.json({ enabled: mailer.enabled() })));
router.post('/email/test', requireRole('ADMIN'), wrap(async (req, res) => {
  const user = await db.one('SELECT email FROM users WHERE user_id = ?', [req.user.id]);
  try {
    await mailer.verify();
    const r = await mailer.send({ to: user.email, subject: 'Test email from Addis Digital Ekub', text: 'Email delivery is working. Members will receive due payment, penalty, lottery, payout and vote emails.' });
    res.json({ ok: true, to: user.email, console: Boolean(r.console) });
  } catch (e) {
    throw new ValidationError(`The email could not be sent: ${e.message}. Check SMTP_USER and SMTP_PASS (a Gmail App Password) in .env.`);
  }
}));

numericIds(router);

module.exports = router;
