'use strict';
/**
 * Configuration loader (Section 3.5.7.1 Startup Behavior).
 * Reads every required environment variable once at startup. A missing
 * variable is a fatal startup error rather than a runtime crash later.
 * Secrets (JWT, DB, Chapa) live only in the environment (BR-A-04, NFR-SEC-07).
 */
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../../.env'), quiet: true });

const REQUIRED = [
  'JWT_SECRET',
  'DB_HOST',
  'DB_NAME',
  'DB_USER',
  'CHAPA_SECRET_KEY',
  'CHAPA_WEBHOOK_SECRET',
  'SCHEDULER_SECRET',
];

function load() {
  const missing = REQUIRED.filter((k) => !process.env[k] || process.env[k].trim() === '');
  if (missing.length) {
    const err = new Error(`Fatal: missing required environment variables: ${missing.join(', ')}. Run "npm run setup" or copy .env.example to .env.`);
    err.fatal = true;
    throw err;
  }
  const env = process.env.NODE_ENV || 'development';
  const chapaMode = (process.env.CHAPA_MODE || 'sandbox-sim').toLowerCase();
  if (!['live', 'sandbox-sim'].includes(chapaMode)) {
    const err = new Error(`Fatal: CHAPA_MODE must be "live" or "sandbox-sim" (got "${chapaMode}").`);
    err.fatal = true;
    throw err;
  }
  // The sandbox simulator exposes an unauthenticated "pay" endpoint that marks any pending
  // checkout as paid. It must never run in production.
  if (env === 'production' && chapaMode !== 'live') {
    const err = new Error('Fatal: CHAPA_MODE=sandbox-sim is not allowed when NODE_ENV=production. Set CHAPA_MODE=live with real Chapa keys.');
    err.fatal = true;
    throw err;
  }
  const root = path.resolve(__dirname, '../../..');
  return Object.freeze({
    env,
    port: parseInt(process.env.PORT || '3000', 10),
    publicBaseUrl: (process.env.PUBLIC_BASE_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/$/, ''),
    jwt: {
      secret: process.env.JWT_SECRET,
      expiresInSeconds: 30 * 60, // FR-1.2, NFR-SEC-04
    },
    db: {
      host: process.env.DB_HOST,
      port: parseInt(process.env.DB_PORT || '3306', 10),
      name: process.env.DB_NAME,
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD || '',
      migrateUser: process.env.DB_MIGRATE_USER || '',
      migratePassword: process.env.DB_MIGRATE_PASSWORD || '',
    },
    chapa: {
      mode: chapaMode, // 'live' | 'sandbox-sim'
      baseUrl: (process.env.CHAPA_BASE_URL || 'https://api.chapa.co/v1').replace(/\/$/, ''),
      secretKey: process.env.CHAPA_SECRET_KEY,
      webhookSecret: process.env.CHAPA_WEBHOOK_SECRET,
      // Chapa authorizes transfers with the same secret key; a separate key is optional.
      transferKey: (process.env.CHAPA_TRANSFER_KEY || '').trim() || process.env.CHAPA_SECRET_KEY,
      // Not used by hosted checkout or transfers (public key = front-end inline JS, encryption key = Direct Charge).
      publicKey: process.env.CHAPA_PUBLIC_KEY || '',
      encryptionKey: process.env.CHAPA_ENCRYPTION_KEY || '',
      testMode: /^CHASECK_TEST-/.test(process.env.CHAPA_SECRET_KEY || ''),
    },
    schedulerSecret: process.env.SCHEDULER_SECRET,
    mail: {
      // Gmail: SMTP_HOST=smtp.gmail.com, SMTP_PORT=465, SMTP_USER=you@gmail.com, SMTP_PASS=<16-character App Password>.
      // Without SMTP_USER/SMTP_PASS, emails are printed to the console instead of being sent.
      host: process.env.SMTP_HOST || 'smtp.gmail.com',
      port: parseInt(process.env.SMTP_PORT || '465', 10),
      user: (process.env.SMTP_USER || '').trim(),
      pass: (process.env.SMTP_PASS || '').replace(/s+/g, ''),
      from: process.env.MAIL_FROM || (process.env.SMTP_USER ? `Addis Digital Ekub <${process.env.SMTP_USER.trim()}>` : 'Addis Digital Ekub <no-reply@localhost>'),
    },
    backup: {
      dir: path.resolve(root, process.env.BACKUP_DIR || 'backups'),
      mysqldumpPath: process.env.MYSQLDUMP_PATH || 'mysqldump',
      gpgRecipient: process.env.BACKUP_GPG_RECIPIENT || '',
      encryptionKey: process.env.BACKUP_ENCRYPTION_KEY || '',
      retentionDays: 30,
      offsiteRemote: process.env.BACKUP_OFFSITE_REMOTE || '', // rclone remote, e.g. "offsite:ekub-backups"
      rclonePath: process.env.RCLONE_PATH || 'rclone',
    },
    paths: {
      root,
      public: path.join(root, 'public'),
      signatures: path.join(root, 'storage', 'signatures'),
      photos: path.join(root, 'storage', 'photos'),
      receipts: path.join(root, 'storage', 'receipts'),
      reports: path.join(root, 'storage', 'reports'),
      locales: path.join(root, 'locales'),
    },
    timezone: 'Africa/Addis_Ababa',
  });
}

let cached;
module.exports = function config() {
  if (!cached) cached = load();
  return cached;
};
module.exports.load = load; // uncached, for tests
