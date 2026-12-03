'use strict';
const { numericIds } = require('../../core/params');
const router = require('express').Router();
const { authenticate, requireRole } = require('../../middleware/auth');
const { validate, z, etb, dateStr } = require('../../core/validate');
const wrap = require('../../core/wrap');
const service = require('./groups.service');
const { actorFromReq } = require('../audit/audit.service');
const { ForbiddenError } = require('../../core/errors');

const groupSchema = z.object({
  name: z.string().trim().min(3, 'Enter a group name of at least 3 characters.').max(100),
  maxMembers: z.coerce.number().int('Enter a whole number.').min(2, 'A group needs at least 2 members.').max(200, 'At most 200 members.'),
  cycleInterval: z.enum(['WEEKLY', 'MONTHLY'], { errorMap: () => ({ message: 'Select weekly or monthly.' }) }),
  contributionAmount: etb,
  startDate: dateStr,
});

const ctrl = {
  list: async (req, res) => res.json(await service.list(req.query.status)),
  detail: async (req, res) => {
    const id = Number(req.params.id);
    if (req.user.role === 'MEMBER') {
      const mine = await service.groupsForMember(req.user.memberId);
      if (!mine.some((g) => g.group_id === id)) throw new ForbiddenError();
      const d = await service.detail(id);
      // Members see the group schedule and winners, not other members' contact data.
      return res.json({ group: d.group, rounds: d.rounds, roster: d.roster.map((m) => ({ full_name: m.full_name, has_won: m.has_won })) });
    }
    res.json(await service.detail(id));
  },
  create: async (req, res) => res.status(201).json(await service.create(req.body, actorFromReq(req))),
  update: async (req, res) => { await service.update(Number(req.params.id), req.body, actorFromReq(req)); res.json({ ok: true }); },
  start: async (req, res) => res.json(await service.start(Number(req.params.id), actorFromReq(req))),
};

router.use(authenticate);
router.get('/', requireRole('ADMIN', 'RECORD_OFFICER', 'AUDITOR'), wrap(ctrl.list));
router.get('/:id', requireRole('ADMIN', 'RECORD_OFFICER', 'AUDITOR', 'MEMBER'), wrap(ctrl.detail));
router.post('/', requireRole('ADMIN'), validate(groupSchema), wrap(ctrl.create));
router.put('/:id', requireRole('ADMIN'), validate(groupSchema), wrap(ctrl.update));
router.post('/:id/start', requireRole('ADMIN'), wrap(ctrl.start));

numericIds(router);

module.exports = router;
