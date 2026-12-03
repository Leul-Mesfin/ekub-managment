'use strict';
const db = require('../../core/db');

const findByLogin = (login) => db.one('SELECT * FROM users WHERE username = ? OR email = ? LIMIT 1', [login, login]);
const findById = (id, conn) => db.one('SELECT * FROM users WHERE user_id = ?', [id], conn);
const findByEmail = (email) => db.one('SELECT * FROM users WHERE email = ?', [email]);

/**
 * FR-1.4. MySQL/MariaDB evaluate single-table UPDATE assignments left to right, so a
 * column read after it has been assigned already holds the new value. The lock columns
 * are therefore assigned BEFORE failed_attempts is incremented: they see the old count
 * (old + 1 = this attempt), which is also correct under SIMULTANEOUS_ASSIGNMENT mode.
 */
async function recordFailure(userId, lockMinutes, threshold) {
  await db.query(
    `UPDATE users SET
       locked_until = IF(failed_attempts + 1 >= ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? MINUTE), locked_until),
       status = IF(failed_attempts + 1 >= ? AND status = 'ACTIVE', 'LOCKED', status),
       failed_attempts = failed_attempts + 1
     WHERE user_id = ?`,
    [threshold, lockMinutes, threshold, userId],
  );
  return findById(userId);
}

const clearFailures = (userId) => db.query(
  "UPDATE users SET failed_attempts = 0, locked_until = NULL, status = IF(status = 'LOCKED', 'ACTIVE', status), last_login_at = UTC_TIMESTAMP() WHERE user_id = ?",
  [userId],
);

const unlockExpired = (userId) => db.query(
  "UPDATE users SET failed_attempts = 0, locked_until = NULL, status = 'ACTIVE' WHERE user_id = ? AND status = 'LOCKED'",
  [userId],
);

const denylist = (jti, expiresAt) => db.query('INSERT IGNORE INTO token_denylist (jti, expires_at) VALUES (?, ?)', [jti, expiresAt]);
const purgeDenylist = () => db.query('DELETE FROM token_denylist WHERE expires_at < UTC_TIMESTAMP()');

const createReset = (userId, tokenHash, minutes = 30, conn) => db.query(
  'INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES (?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? MINUTE))',
  [userId, tokenHash, minutes], conn,
);
const findReset = (tokenHash, conn) => db.one(
  'SELECT * FROM password_resets WHERE token_hash = ? AND used_at IS NULL AND expires_at > UTC_TIMESTAMP() FOR UPDATE',
  [tokenHash], conn,
);
const useReset = (resetId, conn) => db.query('UPDATE password_resets SET used_at = UTC_TIMESTAMP() WHERE reset_id = ?', [resetId], conn);
const setPassword = (userId, hash, conn) => db.query(
  "UPDATE users SET password_hash = ?, failed_attempts = 0, locked_until = NULL, status = IF(status = 'LOCKED', 'ACTIVE', status) WHERE user_id = ?",
  [hash, userId], conn,
);

const listUsers = () => db.query(
  `SELECT u.user_id, u.username, u.email, u.role, u.status, u.failed_attempts, u.locked_until, u.last_login_at, u.created_at,
          m.member_id, m.full_name
     FROM users u LEFT JOIN members m ON m.user_id = u.user_id ORDER BY u.role, u.username`,
);

async function createUser({ username, email, passwordHash, role }, conn) {
  const r = await db.query('INSERT INTO users (username, email, password_hash, role) VALUES (?, ?, ?, ?)', [username, email, passwordHash, role], conn);
  return r.insertId;
}

const setStatus = (userId, status) => db.query(
  'UPDATE users SET status = ?, failed_attempts = 0, locked_until = NULL WHERE user_id = ?', [status, userId],
);

const usernameOrEmailTaken = (username, email) => db.one('SELECT user_id, username, email FROM users WHERE username = ? OR email = ?', [username, email]);

const listNotifications = (userId) => db.query(
  'SELECT notification_id, category, title, body, read_at, created_at FROM portal_notifications WHERE user_id = ? ORDER BY notification_id DESC LIMIT 100',
  [userId],
);
const markNotificationsRead = (userId) => db.query('UPDATE portal_notifications SET read_at = UTC_TIMESTAMP() WHERE user_id = ? AND read_at IS NULL', [userId]);

module.exports = {
  listNotifications, markNotificationsRead,
  findByLogin, findById, findByEmail, recordFailure, clearFailures, unlockExpired, denylist, purgeDenylist,
  createReset, findReset, useReset, setPassword, listUsers, createUser, setStatus, usernameOrEmailTaken,
};
