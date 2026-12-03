'use strict';
/**
 * Notification Sink (Table 3.7) and SMS Adapter (Table 3.6).
 * - Portal notifications are written to portal_notifications.
 * - SMS / email messages are queued in notifications_outbox (status PENDING)
 *   and delivered by the Scheduler retry job; member-facing flows are never
 *   blocked on delivery (Table 3.14). In development the adapter prints to the
 *   console instead of calling an external gateway (Section 3.5.3.3).
 */
const db = require('./db');
const logger = require('./logger');
const mailer = require('./mailer');

/**
 * Portal notification. Members also receive the same message by email (change request
 * 2026-12: due payments, penalties, winning, payouts, votes). Staff get portal-only alerts.
 */
async function portal(userId, category, title, body, conn) {
  if (!userId) return;
  await db.query(
    'INSERT INTO portal_notifications (user_id, category, title, body) VALUES (?, ?, ?, ?)',
    [userId, category, title, body], conn,
  );
  await db.query(
    `INSERT INTO notifications_outbox (channel, recipient, subject, message)
     SELECT 'EMAIL', email, ?, ? FROM users WHERE user_id = ? AND role = 'MEMBER' AND status <> 'SUSPENDED'`,
    [`${String(title).slice(0, 120)} - Addis Digital Ekub`, body, userId], conn,
  );
}

async function portalToRole(role, category, title, body, conn) {
  await db.query(
    `INSERT INTO portal_notifications (user_id, category, title, body)
     SELECT user_id, ?, ?, ? FROM users WHERE role = ? AND status <> 'SUSPENDED'`,
    [category, title, body, role], conn,
  );
}

async function queue(channel, recipient, message, subject, conn) {
  if (!recipient) return;
  await db.query(
    'INSERT INTO notifications_outbox (channel, recipient, subject, message) VALUES (?, ?, ?, ?)',
    [channel, recipient, subject || null, message], conn,
  );
}

const sms = (phone, message, conn) => queue('SMS', phone, message, null, conn);
const email = (to, subject, message, conn) => queue('EMAIL', to, message, subject, conn);

/** EMAIL goes through the SMTP mailer. SMS uses a console adapter until an SMS gateway is contracted. */
async function deliver(item) {
  if (item.channel === 'EMAIL') {
    await mailer.send({ to: item.recipient, subject: item.subject, text: item.message });
    return true;
  }
  const masked = String(item.recipient).replace(/.(?=.{3})/g, '*');
  // eslint-disable-next-line no-console
  console.log(`\n[SMS ADAPTER] to ${masked}\n${item.message}\n`);
  return true;
}

/** Scheduler job: deliver queued messages with exponential backoff. */
async function flushOutbox() {
  const items = await db.query(
    "SELECT * FROM notifications_outbox WHERE status = 'PENDING' AND next_attempt_at <= UTC_TIMESTAMP() ORDER BY outbox_id LIMIT 100",
  );
  let sent = 0;
  for (const item of items) {
    try {
      await deliver(item);
      await db.query("UPDATE notifications_outbox SET status = 'SENT', sent_at = UTC_TIMESTAMP(), attempts = attempts + 1 WHERE outbox_id = ?", [item.outbox_id]);
      sent++;
    } catch (e) {
      const attempts = item.attempts + 1;
      const status = attempts >= 5 ? 'FAILED' : 'PENDING';
      await db.query(
        'UPDATE notifications_outbox SET attempts = ?, status = ?, last_error = ?, next_attempt_at = DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? MINUTE) WHERE outbox_id = ?',
        [attempts, status, e.message, 2 ** attempts, item.outbox_id],
      );
      logger.warn('notification delivery failed', { outboxId: item.outbox_id, attempts });
    }
  }
  return { processed: items.length, sent };
}

module.exports = { portal, portalToRole, sms, email, flushOutbox };
