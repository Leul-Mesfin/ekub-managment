'use strict';
const { numericIds } = require('../../core/params');
const router = require('express').Router();
const { authenticate, requireRole } = require('../../middleware/auth');
const { validate, z } = require('../../core/validate');
const wrap = require('../../core/wrap');
const service = require('./payouts.service');
const { actorFromReq } = require('../audit/audit.service');

const strip = (rows) => rows.map(({ chapa_account_details: _omit, ...r }) => r);

const ctrl = {
  queue: async (_req, res) => res.json(strip(await service.queue())),
  list: async (req, res) => res.json(await service.list({
    status: req.query.status ? String(req.query.status).split(',') : null,
    memberId: req.query.memberId ? Number(req.query.memberId) : null,
    groupId: req.query.groupId ? Number(req.query.groupId) : null,
  }, req.user)),
  detail: async (req, res) => res.json(await service.detail(Number(req.params.id), req.user)),
  approve: async (req, res) => res.json(strip([await service.approve(Number(req.params.id), req.body.method, actorFromReq(req))])[0]),
  reject: async (req, res) => { await service.reject(Number(req.params.id), req.body.reason, actorFromReq(req)); res.json({ ok: true }); },
  reopen: async (req, res) => { await service.reopen(Number(req.params.id), actorFromReq(req)); res.json({ ok: true }); },
  retry: async (req, res) => res.json(strip([await service.retry(Number(req.params.id), actorFromReq(req))])[0]),
  cash: async (req, res) => { await service.switchToCash(Number(req.params.id), actorFromReq(req)); res.json({ ok: true }); },
  disbursed: async (req, res) => res.json(await service.markCashDisbursed(Number(req.params.id), req.body.note, actorFromReq(req))),
};

router.use(authenticate);
router.get('/queue', requireRole('ADMIN', 'AUDITOR'), wrap(ctrl.queue));
router.get('/', requireRole('ADMIN', 'RECORD_OFFICER', 'AUDITOR', 'MEMBER'), wrap(ctrl.list));
router.get('/:id', requireRole('ADMIN', 'RECORD_OFFICER', 'AUDITOR', 'MEMBER'), wrap(ctrl.detail));
router.post('/:id/approve', requireRole('ADMIN'), validate(z.object({ method: z.enum(['CHAPA', 'CASH']).default('CHAPA') })), wrap(ctrl.approve));
router.post('/:id/reject', requireRole('ADMIN'), validate(z.object({ reason: z.string().trim().min(5, 'Give a reason for the rejection.').max(1000) })), wrap(ctrl.reject));
router.post('/:id/reopen', requireRole('ADMIN'), wrap(ctrl.reopen));
router.post('/:id/retry', requireRole('ADMIN'), wrap(ctrl.retry));
router.post('/:id/switch-to-cash', requireRole('ADMIN'), wrap(ctrl.cash));
router.post('/:id/disbursed', requireRole('RECORD_OFFICER', 'ADMIN'), validate(z.object({ note: z.string().trim().min(5, 'Enter a confirmation note.').max(1000) })), wrap(ctrl.disbursed));

numericIds(router);

module.exports = router;
