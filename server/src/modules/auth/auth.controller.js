'use strict';
const service = require('./auth.service');
const { actorFromReq } = require('../audit/audit.service');

module.exports = {
  login: async (req, res) => res.json(await service.login(req.body.username, req.body.password, actorFromReq(req))),
  logout: async (req, res) => { await service.logout(req.user, actorFromReq(req)); res.json({ ok: true }); },
  refresh: async (req, res) => res.json(await service.refresh(req.user)),
  me: async (req, res) => res.json(await service.me(req.user)),
  forgot: async (req, res) => res.json(await service.forgotPassword(req.body.email, actorFromReq(req))),
  reset: async (req, res) => res.json(await service.resetPassword(req.body.token, req.body.password, actorFromReq(req))),
  change: async (req, res) => res.json(await service.changePassword(req.user, req.body.currentPassword, req.body.newPassword, actorFromReq(req))),
  listUsers: async (_req, res) => res.json(await service.listUsers()),
  createUser: async (req, res) => res.status(201).json(await service.createStaffUser(req.body, actorFromReq(req))),
  setStatus: async (req, res) => { await service.setUserStatus(Number(req.params.id), req.body.status, req.user, actorFromReq(req)); res.json({ ok: true }); },
  setPassword: async (req, res) => { await service.adminResetPassword(Number(req.params.id), req.body.password, actorFromReq(req)); res.json({ ok: true }); },
  passwordLink: async (req, res) => res.json(await service.resendPasswordLink(Number(req.params.id), actorFromReq(req))),
  notifications: async (req, res) => res.json(await service.listNotifications(req.user.id)),
  markRead: async (req, res) => { await service.markNotificationsRead(req.user.id); res.json({ ok: true }); },
};
