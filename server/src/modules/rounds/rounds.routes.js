'use strict';
const { numericIds } = require('../../core/params');
const router = require('express').Router();
const { authenticate, requireRole } = require('../../middleware/auth');
const { validate, z } = require('../../core/validate');
const wrap = require('../../core/wrap');
const service = require('./rounds.service');
const { actorFromReq } = require('../audit/audit.service');

const ctrl = {
  detail: async (req, res) => res.json(await service.roundDetail(Number(req.params.id))),
  open: async (req, res) => res.json(await service.listByStatus(['OPEN', 'COLLECTING'])),
  byStatus: async (req, res) => {
    const allowed = Object.keys(service.TRANSITIONS);
    const statuses = String(req.query.status || '').split(',').filter((s) => allowed.includes(s));
    res.json(statuses.length ? await service.listByStatus(statuses) : []);
  },
  close: async (req, res) => { await service.closeRound(Number(req.params.id), actorFromReq(req)); res.json({ ok: true }); },
  resolve: async (req, res) => { await service.resolveContested(Number(req.params.id), req.body.comment, actorFromReq(req)); res.json({ ok: true }); },
};

router.use(authenticate);
router.get('/open', requireRole('ADMIN', 'RECORD_OFFICER', 'AUDITOR'), wrap(ctrl.open));
router.get('/', requireRole('ADMIN', 'RECORD_OFFICER', 'AUDITOR'), wrap(ctrl.byStatus));
router.get('/:id', requireRole('ADMIN', 'RECORD_OFFICER', 'AUDITOR'), wrap(ctrl.detail));
router.post('/:id/close', requireRole('ADMIN'), wrap(ctrl.close));
router.post('/:id/resolve', requireRole('ADMIN'), validate(z.object({ comment: z.string().trim().min(5, 'Describe how the dispute was resolved.').max(1000) })), wrap(ctrl.resolve));

numericIds(router);

module.exports = router;
