'use strict';
/**
 * Forward-only schema migration runner (Section 3.5.7.1).
 * Runs with the privileged migration account, then (re)applies the
 * least-privilege grants for the application account:
 *   - audit_log: INSERT and SELECT only (Section 2.7.4, 3.3.2.2)
 *   - lottery_results: INSERT and SELECT only (immutable draw records)
 *   - financial tables: no DELETE (soft-immutable, voidable only)
 */
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const config = require('../config/env');
const logger = require('../core/logger');

const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

const GRANTS = {
  audit_log: 'SELECT, INSERT',
  lottery_results: 'SELECT, INSERT',
  contributions: 'SELECT, INSERT, UPDATE',
  payouts: 'SELECT, INSERT, UPDATE',
  receipts: 'SELECT, INSERT, UPDATE',
  pending_payments: 'SELECT, INSERT, UPDATE',
  blacklist: 'SELECT, INSERT, UPDATE',
  contracts: 'SELECT, INSERT, UPDATE',
  chapa_log: 'SELECT, INSERT',
  winner_vote_ballots: 'SELECT, INSERT',
  member_applications: 'SELECT, INSERT, UPDATE',
  schema_migrations: 'SELECT',
};
const DEFAULT_GRANT = 'SELECT, INSERT, UPDATE, DELETE';

function splitStatements(sql) {
  return sql
    .split('\n')
    .filter((l) => !l.trim().startsWith('--'))
    .join('\n')
    .split(/;\s*(?:\r?\n|$)/)
    .map((s) => s.trim())
    .filter(Boolean);
}

async function migrate({ quiet = false } = {}) {
  const c = config().db;
  const user = c.migrateUser || c.user;
  const password = c.migrateUser ? c.migratePassword : c.password;
  const conn = await mysql.createConnection({ host: c.host, port: c.port, user, password, multipleStatements: false });
  try {
    await conn.query(`CREATE DATABASE IF NOT EXISTS \`${c.name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    await conn.query(`USE \`${c.name}\``);
    await conn.query("SET time_zone = '+00:00'");
    await conn.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version VARCHAR(100) PRIMARY KEY, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP) ENGINE=InnoDB`);
    const [done] = await conn.query('SELECT version FROM schema_migrations');
    const applied = new Set(done.map((r) => r.version));
    const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
    let count = 0;
    for (const file of files) {
      if (applied.has(file)) continue;
      const statements = splitStatements(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'));
      for (const stmt of statements) await conn.query(stmt);
      await conn.query('INSERT INTO schema_migrations (version) VALUES (?)', [file]);
      count++;
      if (!quiet) logger.info('migration applied', { file });
    }

    // Least-privilege grants for the application account (only when a separate migration account is used).
    if (c.migrateUser && c.migrateUser !== c.user) {
      const [tables] = await conn.query('SELECT table_name AS t FROM information_schema.tables WHERE table_schema = ?', [c.name]);
      const [hosts] = await conn.query('SELECT Host AS h FROM mysql.user WHERE User = ?', [c.user]);
      for (const { h } of hosts) {
        await conn.query(`REVOKE ALL PRIVILEGES, GRANT OPTION FROM ?@?`, [c.user, h]).catch(() => {});
        for (const { t } of tables) {
          const privs = GRANTS[t] || DEFAULT_GRANT;
          await conn.query(`GRANT ${privs} ON \`${c.name}\`.\`${t}\` TO ?@?`, [c.user, h]);
        }
      }
      await conn.query('FLUSH PRIVILEGES');
    }
    return count;
  } finally {
    await conn.end();
  }
}

module.exports = { migrate };

if (require.main === module) {
  migrate()
    .then((n) => { logger.info('migrations complete', { applied: n }); process.exit(0); })
    .catch((e) => { logger.error('migration failed', { error: e }); process.exit(1); });
}
