'use strict';
const { numericIds } = require('../../core/params');
const express = require('express');
const rateLimit = require('express-rate-limit');
const { authenticate, requireRole } = require('../../middleware/auth');
const { validate, z } = require('../../core/validate');
const wrap = require('../../core/wrap');
const ctrl = require('./auth.controller');

const authRouter = express.Router();
const usersRouter = express.Router();

// Section 3.5.5.5: login attempts capped at 10 per minute per IP, in addition to per-account lockout.
const loginLimiter = rateLimit({
  windowMs: 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false,
  message: { error: { code: 'RATE_LIMITED', message: 'Too many sign-in attempts from this device. Wait one minute and try again.' } },
});

authRouter.post('/login', loginLimiter, validate(z.object({
  username: z.string().trim().min(1, 'Enter your username.').max(120),
  password: z.string().min(1, 'Enter your password.').max(200),
})), wrap(ctrl.login));
authRouter.post('/logout', authenticate, wrap(ctrl.logout));
authRouter.post('/refresh', authenticate, wrap(ctrl.refresh));
authRouter.get('/me', authenticate, wrap(ctrl.me));
authRouter.post('/password/forgot', loginLimiter, validate(z.object({ email: z.string().trim().email('Enter a valid email address.') })), wrap(ctrl.forgot));
authRouter.post('/password/reset', loginLimiter, validate(z.object({
  token: z.string().regex(/^[a-f0-9]{64}$/, 'Invalid reset token.'),
  password: z.string().min(8, 'Use at least 8 characters.').max(200),
})), wrap(ctrl.reset));
authRouter.post('/password/change', authenticate, validate(z.object({
  currentPassword: z.string().min(1, 'Enter your current password.'),
  newPassword: z.string().min(8, 'Use at least 8 characters.').max(200),
})), wrap(ctrl.change));
authRouter.get('/notifications', authenticate, wrap(ctrl.notifications));
authRouter.post('/notifications/read', authenticate, wrap(ctrl.markRead));

usersRouter.use(authenticate);
usersRouter.get('/', requireRole('ADMIN', 'AUDITOR'), wrap(ctrl.listUsers));
usersRouter.use(requireRole('ADMIN'));
usersRouter.post('/', validate(z.object({
  username: z.string().trim().min(3, 'Use at least 3 characters.').max(80).regex(/^[A-Za-z0-9._-]+$/, 'Use letters, numbers, dot, dash or underscore.'),
  email: z.string().trim().email('Enter a valid email address.').max(120),
  role: z.enum(['ADMIN', 'RECORD_OFFICER', 'AUDITOR'], { errorMap: () => ({ message: 'Select a role.' }) }),
})), wrap(ctrl.createUser));
usersRouter.patch('/:id/status', validate(z.object({ status: z.enum(['ACTIVE', 'SUSPENDED']) })), wrap(ctrl.setStatus));
usersRouter.post('/:id/password-link', wrap(ctrl.passwordLink));
usersRouter.post('/:id/password', validate(z.object({ password: z.string().min(8).max(200) })), wrap(ctrl.setPassword));

numericIds(authRouter);
numericIds(usersRouter);

module.exports = { authRouter, usersRouter };
