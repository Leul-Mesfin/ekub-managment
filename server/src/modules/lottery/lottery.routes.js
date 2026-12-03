'use strict';
const { numericIds } = require('../../core/params');
const router = require('express').Router();
const { authenticate, requireRole, isScheduler } = require('../../middleware/auth');
const wrap = require('../../core/wrap');
const service = require('./lottery.service');
const audit = require('../audit/audit.service');

const ctrl = {
  results: async (req, res) => res.json(await service.results(req.user, req.query.groupId ? Number(req.query.groupId) : null)),
  verify: async (req, res) => {
    const out = await service.verify(Number(req.params.roundId));
    await audit.record(audit.actorFromReq(req), 'LOTTERY_VERIFIED', 'rounds', out.roundId, { hashMatches: out.hashMatches, winnerMatchesSeed: out.winnerMatchesSeed }, 'INFO');
    res.json(out);
  },
  eligible: async (req, res) => res.json(await service.eligiblePreview(Number(req.params.roundId))),
  draw: async (req, res) => {
    const out = await service.draw(Number(req.params.roundId), 'ADMIN', audit.actorFromReq(req));
    res.status(201).json(out);
  },
};

// POST /api/v1/lottery/:roundId/draw - Scheduler (internal bearer secret) or Admin.
router.post('/:roundId/draw', (req, res, next) => {
  if (isScheduler(req)) {
    return service.draw(Number(req.params.roundId), 'SCHEDULER', audit.SCHEDULER).then((o) => res.status(201).json(o)).catch(next);
  }
  next();
}, authenticate, requireRole('ADMIN'), wrap(ctrl.draw));

router.use(authenticate);
router.get('/', requireRole('ADMIN', 'RECORD_OFFICER', 'AUDITOR', 'MEMBER'), wrap(ctrl.results));
router.get('/:roundId/verify', requireRole('AUDITOR', 'ADMIN'), wrap(ctrl.verify));
router.get('/:roundId/eligible', requireRole('ADMIN', 'AUDITOR', 'RECORD_OFFICER'), wrap(ctrl.eligible));

numericIds(router);

module.exports = router;
