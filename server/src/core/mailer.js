'use strict';
/**
 * Email adapter (Table 3.6, notification channel). Sends through SMTP (Gmail by default)
 * when SMTP_USER and SMTP_PASS are set; otherwise prints the message to the console so
 * development works without credentials. Messages are queued in notifications_outbox and
 * delivered by the Scheduler, so a slow or failing mail server never blocks a request.
 */
const nodemailer = require('nodemailer');
const config = require('../config/env');
const logger = require('./logger');

let transport;

function enabled() {
  const m = config().mail;
  return Boolean(m.user && m.pass);
}

function getTransport() {
  if (!transport) {
    const m = config().mail;
    transport = nodemailer.createTransport({
      host: m.host,
      port: m.port,
      secure: m.port === 465,
      auth: { user: m.user, pass: m.pass },
      connectionTimeout: 15000,
      greetingTimeout: 15000,
      socketTimeout: 30000,
    });
  }
  return transport;
}

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Plain text body rendered as a simple branded HTML email. Links become clickable. */
function toHtml(subject, text) {
  const body = escapeHtml(text)
    .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" style="color:#2563eb">$1</a>')
    .replace(/\n/g, '<br>');
  return `<!doctype html><html><body style="margin:0;background:#f4f6fa;font-family:Segoe UI,Arial,sans-serif;color:#101828">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #e4e7ec;border-radius:10px">
<tr><td style="background:#1b2f4f;color:#ffffff;padding:16px 24px;border-radius:10px 10px 0 0;font-weight:700;font-size:16px">Addis Digital Ekub</td></tr>
<tr><td style="padding:24px"><h2 style="margin:0 0 12px;font-size:17px">${escapeHtml(subject)}</h2><div style="font-size:14px;line-height:1.6">${body}</div></td></tr>
<tr><td style="padding:14px 24px;border-top:1px solid #e4e7ec;color:#667085;font-size:12px">Addis Digital Ekub Association, Merkato, Addis Ababa. This is an automated message.</td></tr>
</table></td></tr></table></body></html>`;
}

async function send({ to, subject, text }) {
  const subj = subject || 'Addis Digital Ekub';
  if (!enabled()) {
    const masked = String(to).replace(/^(.).*(@.*)$/, '$1***$2');
    // eslint-disable-next-line no-console
    console.log(`\n[EMAIL CONSOLE ADAPTER] to ${masked} | ${subj}\n${text}\n`);
    return { console: true };
  }
  const info = await getTransport().sendMail({ from: config().mail.from, to, subject: subj, text, html: toHtml(subj, text) });
  logger.info('email sent', { messageId: info.messageId });
  return { messageId: info.messageId };
}

/** Admin check from the Settings page: confirms the SMTP login works. */
async function verify() {
  if (!enabled()) return { enabled: false };
  await getTransport().verify();
  return { enabled: true, ok: true };
}

module.exports = { send, verify, enabled, toHtml };
