'use strict';
const { numericIds } = require('../../core/params');
const router = require('express').Router();
const { authenticate, requireRole } = require('../../middleware/auth');
const { validate, z } = require('../../core/validate');
const wrap = require('../../core/wrap');
const service = require('./votes.service');
const { actorFromReq } = require('../audit/audit.service');

router.use(authenticate);
router.get('/', requireRole('ADMIN', 'RECORD_OFFICER', 'AUDITOR', 'MEMBER'), wrap(async (req, res) => {
  res.json(await service.list(req.user, req.query.groupId ? Number(req.query.groupId) : null));
}));
router.get('/candidates', requireRole('ADMIN'), wrap(async (req, res) => res.json(await service.candidates(Number(req.query.groupId)))));
router.get('/:id/ballots', requireRole('ADMIN', 'AUDITOR'), wrap(async (req, res) => res.json(await service.ballots(Number(req.params.id)))));
router.post('/', requireRole('ADMIN'), validate(z.object({
  groupId: z.coerce.number().int().positive('Select a group.'),
  nomineeMemberId: z.coerce.number({ invalid_type_error: 'Select the member to nominate.' }).int().positive('Select the member to nominate.'),
  reason: z.string().trim().min(10, 'Explain the member\'s situation in at least 10 characters.').max(1000),
})), wrap(async (req, res) => res.status(201).json(await service.open(req.body, actorFromReq(req)))));
router.post('/:id/ballot', requireRole('MEMBER'), validate(z.object({ choice: z.enum(['YES', 'NO'], { errorMap: () => ({ message: 'Choose YES or NO.' }) }) })),
  wrap(async (req, res) => res.json(await service.cast(Number(req.params.id), req.user.memberId, req.body.choice, actorFromReq(req)))));
router.post('/:id/cancel', requireRole('ADMIN'), wrap(async (req, res) => res.json(await service.cancel(Number(req.params.id), actorFromReq(req)))));

numericIds(router);

module.exports = router;
