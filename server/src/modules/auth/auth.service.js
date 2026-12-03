'use strict';
/**
 * Auth module (Table 3.4): credential management, bcrypt-12 hashing, JWT
 * issuance and verification, account lockout after 5 failed attempts for 15
 * minutes, single-use password reset tokens with 30-minute expiry, and the
 * user administration used by the Admin "Manage Users" screen.
 */
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const config = require('../../config/env');
const db = require('../../core/db');
const repo = require('./auth.repository');
const audit = require('../audit/audit.service');
const notifier = require('../../core/notifier');
const mailer = require('../../core/mailer');
const { t } = require('../../core/i18n');
const { AuthError, ValidationError, ConflictError, NotFoundError, ForbiddenError } = require('../../core/errors');
const { toSqlDateTime } = require('../../core/time');

const BCRYPT_COST = 12; // BR-A-03, NFR-SEC-02
const LOCK_THRESHOLD = 5; // FR-1.4
const LOCK_MINUTES = 15;

const hashPassword = (pw) => bcrypt.hash(pw, BCRYPT_COST);
let dummy;
const dummyHash = () => (dummy = dummy || bcrypt.hashSync(crypto.randomBytes(8).toString('hex'), BCRYPT_COST));

const listNotifications = (userId) => repo.listNotifications(userId);
const markNotificationsRead = (userId) => repo.markNotificationsRead(userId);

function issueToken(user) {
  const jti = crypto.randomUUID();
  const expiresIn = config().jwt.expiresInSeconds;
  const token = jwt.sign({ sub: user.user_id, role: user.role, jti }, config().jwt.secret, { algorithm: 'HS256', expiresIn });
  return { token, expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString() };
}

function publicUser(u) {
  return { id: u.user_id, username: u.username, email: u.email, role: u.role };
}

async function login(loginName, password, actor) {
  const user = await repo.findByLogin(loginName.trim());
  if (!user) {
    await bcrypt.compare(password, dummyHash()); // timing equalisation for unknown usernames
    await audit.record(actor, 'AUTH_LOGIN', 'users', null, { login: loginName.slice(0, 80) }, 'FAILED');
    throw new AuthError(t('auth.invalidCredentials'));
  }
  if (user.status === 'SUSPENDED') {
    await audit.record({ ...actor, actorUserId: user.user_id }, 'AUTH_LOGIN', 'users', user.user_id, { reason: 'suspended' }, 'FAILED');
    throw new AuthError(t('auth.suspended'));
  }
  if (user.locked_until && new Date(user.locked_until) > new Date()) {
    const minutes = Math.ceil((new Date(user.locked_until) - Date.now()) / 60000);
    throw new AuthError(t('auth.locked', { minutes }), { lockedMinutesRemaining: minutes });
  }
  if (user.status === 'LOCKED') await repo.unlockExpired(user.user_id);

  const ok = await bcrypt.compare(password, user.password_hash);
  if (!ok) {
    const updated = await repo.recordFailure(user.user_id, LOCK_MINUTES, LOCK_THRESHOLD);
    const nowLocked = updated.failed_attempts >= LOCK_THRESHOLD;
    await audit.record({ ...actor, actorUserId: user.user_id }, nowLocked ? 'AUTH_ACCOUNT_LOCKED' : 'AUTH_LOGIN', 'users', user.user_id,
      { failedAttempts: updated.failed_attempts }, 'FAILED');
    if (nowLocked) throw new AuthError(t('auth.locked', { minutes: LOCK_MINUTES }), { lockedMinutesRemaining: LOCK_MINUTES });
    throw new AuthError(t('auth.invalidCredentials'), { attemptsRemaining: LOCK_THRESHOLD - updated.failed_attempts });
  }
  await repo.clearFailures(user.user_id);
  await audit.record({ ...actor, actorUserId: user.user_id }, 'AUTH_LOGIN', 'users', user.user_id, null, 'SUCCESS');
  return { ...issueToken(user), user: publicUser(user) };
}

async function logout(reqUser, actor) {
  await repo.denylist(reqUser.jti, toSqlDateTime(new Date(reqUser.exp * 1000)));
  await audit.record(actor, 'AUTH_LOGOUT', 'users', reqUser.id, null, 'INFO');
}

/** Sliding session: an active client exchanges its valid token for a fresh 30-minute token. */
async function refresh(reqUser) {
  const user = await repo.findById(reqUser.id);
  await repo.denylist(reqUser.jti, toSqlDateTime(new Date(reqUser.exp * 1000)));
  return { ...issueToken(user), user: publicUser(user) };
}

async function me(reqUser) {
  const user = await repo.findById(reqUser.id);
  const out = publicUser(user);
  if (user.role === 'MEMBER') {
    const m = await db.one('SELECT member_id, full_name, state FROM members WHERE user_id = ?', [user.user_id]);
    if (m) Object.assign(out, { memberId: m.member_id, fullName: m.full_name, memberState: m.state });
  }
  out.unreadNotifications = (await db.one('SELECT COUNT(*) AS n FROM portal_notifications WHERE user_id = ? AND read_at IS NULL', [user.user_id])).n;
  return out;
}

async function forgotPassword(email, actor) {
  const user = await repo.findByEmail(email.trim().toLowerCase());
  if (user && user.status !== 'SUSPENDED') {
    const raw = crypto.randomBytes(32).toString('hex');
    const hash = crypto.createHash('sha256').update(raw).digest('hex');
    await repo.createReset(user.user_id, hash);
    const link = `${config().publicBaseUrl}/reset-password.html?token=${raw}`;
    await notifier.email(user.email, 'Password reset - Addis Digital Ekub',
      `A password reset was requested for your account.\nOpen this link within 30 minutes to set a new password:\n${link}\nIf you did not request this, ignore this message.`);
    await audit.record({ ...actor, actorUserId: user.user_id }, 'AUTH_PASSWORD_RESET_REQUESTED', 'users', user.user_id, null, 'INFO');
  }
  return { message: t('auth.resetSent') };
}

function checkStrength(pw) {
  if (typeof pw !== 'string' || pw.length < 8 || !/[A-Za-z]/.test(pw) || !/\d/.test(pw)) {
    throw new ValidationError('Password must be at least 8 characters and contain letters and numbers.', { fields: { password: 'Use at least 8 characters with letters and numbers.' } });
  }
}

async function resetPassword(rawToken, newPassword, actor) {
  checkStrength(newPassword);
  const hash = crypto.createHash('sha256').update(String(rawToken)).digest('hex');
  const pwHash = await hashPassword(newPassword);
  return db.withTransaction(async (conn) => {
    const reset = await repo.findReset(hash, conn);
    if (!reset) throw new ValidationError(t('auth.resetInvalid'));
    await repo.useReset(reset.reset_id, conn);
    await repo.setPassword(reset.user_id, pwHash, conn);
    await audit.record({ ...actor, actorUserId: reset.user_id }, 'AUTH_PASSWORD_RESET', 'users', reset.user_id, null, 'SUCCESS', conn);
    return { message: t('auth.passwordChanged') };
  });
}

async function changePassword(reqUser, current, next, actor) {
  checkStrength(next);
  const user = await repo.findById(reqUser.id);
  if (!(await bcrypt.compare(current, user.password_hash))) {
    throw new ValidationError('The current password is incorrect.', { fields: { currentPassword: 'The current password is incorrect.' } });
  }
  const hash = await hashPassword(next);
  await db.withTransaction(async (conn) => {
    await repo.setPassword(user.user_id, hash, conn);
    await audit.record(actor, 'AUTH_PASSWORD_CHANGED', 'users', user.user_id, null, 'SUCCESS', conn);
  });
  return { message: t('auth.passwordChanged') };
}

// ----- User administration (Admin) -----
const listUsers = () => repo.listUsers();

const INVITE_MINUTES = 72 * 60;
const ROLE_NAME = { ADMIN: 'Admin (Equb Manager)', RECORD_OFFICER: 'Record Officer', AUDITOR: 'Auditor' };

/** Single-use link that lets a new staff member choose their own password (valid 72 hours). */
async function sendPasswordSetupLink(user, conn) {
  const raw = crypto.randomBytes(32).toString('hex');
  await repo.createReset(user.user_id, crypto.createHash('sha256').update(raw).digest('hex'), INVITE_MINUTES, conn);
  const link = `${config().publicBaseUrl}/reset-password.html?token=${raw}&setup=1`;
  await notifier.email(user.email, 'Your Addis Digital Ekub staff account',
    `An account was created for you on the Addis Digital Ekub system.
Role: ${ROLE_NAME[user.role] || user.role}
Username: ${user.username}

`
    + `Open this link within 72 hours to choose your password:
${link}

After that, sign in at ${config().publicBaseUrl}/login.html.`, conn);
  return link;
}

/**
 * Admin creates a staff account. The Admin never chooses or sees the password: the new
 * staff member receives an email link to set it (change request 2026-12).
 */
async function createStaffUser({ username, email, role }, actor) {
  if (!['ADMIN', 'RECORD_OFFICER', 'AUDITOR'].includes(role)) {
    // BR-A-01: Scheduler can never be assigned; Member accounts are created through registration.
    throw new ValidationError('Staff accounts can be Admin, Record Officer or Auditor.');
  }
  const taken = await repo.usernameOrEmailTaken(username, email.toLowerCase());
  if (taken) throw new ConflictError(taken.username === username ? 'This username is already in use.' : 'This email address is already in use.');
  const unusable = await hashPassword(crypto.randomBytes(24).toString('hex')); // replaced when the link is used
  return db.withTransaction(async (conn) => {
    const id = await repo.createUser({ username, email: email.toLowerCase(), passwordHash: unusable, role }, conn);
    await audit.record(actor, 'USER_CREATED', 'users', id, { username, role }, 'SUCCESS', conn);
    const link = await sendPasswordSetupLink({ user_id: id, username, email: email.toLowerCase(), role }, conn);
    await audit.record(actor, 'USER_PASSWORD_LINK_SENT', 'users', id, null, 'INFO', conn);
    // Without SMTP settings the email is only printed in the server console, so show the link to the Admin.
    return { id, emailed: mailer.enabled(), setupLink: mailer.enabled() ? undefined : link };
  });
}

/** Admin re-sends a password link (forgotten password, expired invitation). */
async function resendPasswordLink(userId, actor) {
  const user = await repo.findById(userId);
  if (!user) throw new NotFoundError('User not found.');
  return db.withTransaction(async (conn) => {
    const link = await sendPasswordSetupLink(user, conn);
    await audit.record(actor, 'USER_PASSWORD_LINK_SENT', 'users', userId, null, 'INFO', conn);
    return { emailed: mailer.enabled(), to: user.email, setupLink: mailer.enabled() ? undefined : link };
  });
}

async function setUserStatus(userId, status, reqUser, actor) {
  const user = await repo.findById(userId);
  if (!user) throw new NotFoundError('User not found.');
  if (user.user_id === reqUser.id && status === 'SUSPENDED') throw new ForbiddenError('You cannot suspend your own account.');
  await repo.setStatus(userId, status);
  await audit.record(actor, status === 'SUSPENDED' ? 'USER_SUSPENDED' : 'USER_REACTIVATED', 'users', userId, { previous: user.status }, 'SUCCESS');
}

async function adminResetPassword(userId, password, actor) {
  checkStrength(password);
  const user = await repo.findById(userId);
  if (!user) throw new NotFoundError('User not found.');
  const hash = await hashPassword(password);
  await db.withTransaction(async (conn) => {
    await repo.setPassword(userId, hash, conn);
    await audit.record(actor, 'USER_PASSWORD_SET_BY_ADMIN', 'users', userId, null, 'SUCCESS', conn);
  });
}

module.exports = {
  hashPassword, checkStrength, login, logout, refresh, me, forgotPassword, resetPassword, changePassword,
  listUsers, createStaffUser, resendPasswordLink, setUserStatus, adminResetPassword, BCRYPT_COST, listNotifications, markNotificationsRead,
};
