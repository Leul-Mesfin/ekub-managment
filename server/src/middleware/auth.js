'use strict';
/**
 * Auth Middleware (Table 3.6). Verifies the JWT in the Authorization: Bearer
 * header on every protected request, rejects denylisted tokens (logout), and
 * enforces RBAC by comparing the caller's role to the route's annotation.
 */
const jwt = require('jsonwebtoken');
const config = require('../config/env');
const db = require('../core/db');
const { AuthError, ForbiddenError } = require('../core/errors');

async function authenticate(req, _res, next) {
  try {
    const header = req.get('authorization') || '';
    const m = header.match(/^Bearer\s+(.+)$/i);
    if (!m) throw new AuthError('Please sign in to continue.');
    let payload;
    try {
      payload = jwt.verify(m[1], config().jwt.secret, { algorithms: ['HS256'] });
    } catch (e) {
      throw new AuthError(e.name === 'TokenExpiredError' ? 'Your session has expired. Please sign in again.' : 'Invalid session. Please sign in again.');
    }
    const denied = await db.one('SELECT jti FROM token_denylist WHERE jti = ?', [payload.jti]);
    if (denied) throw new AuthError('Your session has ended. Please sign in again.');
    const user = await db.one('SELECT user_id, username, role, status FROM users WHERE user_id = ?', [payload.sub]);
    if (!user || user.status === 'SUSPENDED') throw new AuthError('This account is not active.');
    if (user.role !== payload.role) throw new AuthError('Your role has changed. Please sign in again.');
    req.user = { id: user.user_id, username: user.username, role: user.role, jti: payload.jti, exp: payload.exp };
    if (user.role === 'MEMBER') {
      const mem = await db.one('SELECT member_id FROM members WHERE user_id = ?', [user.user_id]);
      req.user.memberId = mem ? mem.member_id : null;
    }
    next();
  } catch (e) {
    next(e);
  }
}

/** Route-level RBAC annotation: requireRole('ADMIN', 'AUDITOR'). */
function requireRole(...roles) {
  return (req, _res, next) => {
    if (!req.user) return next(new AuthError());
    if (!roles.includes(req.user.role)) return next(new ForbiddenError());
    next();
  };
}

/** Scheduler internal service account: bearer secret from environment (Table 3.12). */
function isScheduler(req) {
  const header = req.get('x-scheduler-token');
  return Boolean(header && header === config().schedulerSecret);
}

module.exports = { authenticate, requireRole, isScheduler };
