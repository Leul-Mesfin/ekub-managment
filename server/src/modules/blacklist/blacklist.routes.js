'use strict';
const { numericIds } = require('../../core/params');
const router = require('express').Router();
const { authenticate, requireRole } = require('../../middleware/auth');
const { validate, z } = require('../../core/validate');
const wrap = require('../../core/wrap');
const service = require('./blacklist.service');
const { actorFromReq } = require('../audit/audit.service');

const comment = z.object({ comment: z.string().trim().min(10, 'An audit comment of at least 10 characters is required.').max(1000) });

const ctrl = {
  list: async (req, res) => res.json(await service.list(req.query.all === '1')),
  flagged: async (_req, res) => res.json(await service.flagged()),
  check: async (req, res) => res.json({ blacklisted: await service.isNationalIdBlacklisted(String(req.query.nationalId || '')) }),
  confirm: async (req, res) => res.json(await service.confirmFlag(Number(req.params.memberId), req.body.comment, actorFromReq(req))),
  dismiss: async (req, res) => { await service.dismissFlag(Number(req.params.memberId), req.body.comment, actorFromReq(req)); res.json({ ok: true }); },
  add: async (req, res) => res.status(201).json(await service.manualAdd(Number(req.params.memberId), req.body.comment, actorFromReq(req))),
  clear: async (req, res) => { await service.clear(Number(req.params.id), req.body.comment, actorFromReq(req)); res.json({ ok: true }); },
};

router.use(authenticate);
router.get('/', requireRole('ADMIN', 'RECORD_OFFICER', 'AUDITOR'), wrap(ctrl.list));
router.get('/flagged', requireRole('ADMIN', 'AUDITOR'), wrap(ctrl.flagged));
router.get('/check', requireRole('ADMIN', 'RECORD_OFFICER'), wrap(ctrl.check));
router.post('/flagged/:memberId/confirm', requireRole('ADMIN'), validate(comment), wrap(ctrl.confirm));
router.post('/flagged/:memberId/dismiss', requireRole('ADMIN'), validate(comment), wrap(ctrl.dismiss));
router.post('/members/:memberId', requireRole('ADMIN'), validate(comment), wrap(ctrl.add));
router.post('/:id/clear', requireRole('ADMIN'), validate(comment), wrap(ctrl.clear));

numericIds(router);

module.exports = router;
