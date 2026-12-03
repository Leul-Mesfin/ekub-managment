'use strict';
const { numericIds } = require('../../core/params');
const router = require('express').Router();
const { authenticate, requireRole } = require('../../middleware/auth');
const { validate, z, dateStr } = require('../../core/validate');
const wrap = require('../../core/wrap');
const service = require('./members.service');
const { actorFromReq } = require('../audit/audit.service');
const { ForbiddenError } = require('../../core/errors');
const images = require('../../core/images');

const phone = z.string().trim().regex(/^(\+251|0)(9|7)\d{8}$/, 'Enter an Ethiopian phone number, for example 0911223344.');
const nationalId = z.string().trim().min(5, 'Enter a valid national ID number.').max(30).regex(/^[A-Za-z0-9/-]+$/, 'Use letters, digits, / or - only.');
const account = z.object({
  bankCode: z.string().trim().min(1, 'Select a bank or wallet.').max(30),
  accountNumber: z.string().trim().regex(/^\d{8,16}$/, 'Enter digits only (8 to 16).'),
  accountName: z.string().trim().min(3, 'Enter the account holder name.').max(60),
});

const registerSchema = z.object({
  fullName: z.string().trim().min(3, 'Enter the member\'s full name.').max(150),
  nationalId,
  phone,
  email: z.string().trim().email('Enter a valid email address.').max(120),
  address: z.string().trim().max(300).optional().default(''),
  dateOfBirth: dateStr,
  account,
  groupIds: z.array(z.coerce.number().int().positive()).min(1, 'Select at least one Equb group.'),
  signatureDataUrl: z.string().startsWith('data:image/png;base64,', 'A valid signature is required.'),
  textHash: z.string().length(64),
  acknowledged: z.literal(true, { errorMap: () => ({ message: 'The member must read and accept the contract.' }) }),
  photoDataUrl: z.string().optional(),
  idPhotoDataUrl: z.string().optional(),
});

function ctx(req) {
  return { actor: actorFromReq(req), ip: req.ip, userAgent: String(req.get('user-agent') || '').slice(0, 500) };
}

const ctrl = {
  list: async (req, res) => res.json(await service.list({
    q: req.query.q ? String(req.query.q).slice(0, 60) : '', state: req.query.state || null,
    groupId: req.query.groupId ? Number(req.query.groupId) : null,
    personType: req.query.personType === 'GUARANTOR' ? 'GUARANTOR' : 'MEMBER',
  })),
  me: async (req, res) => res.json(await service.profile(req.user.memberId)),
  profile: async (req, res) => {
    const id = Number(req.params.id);
    if (req.user.role === 'MEMBER' && req.user.memberId !== id) throw new ForbiddenError();
    res.json(await service.profile(id));
  },
  validate: async (req, res) => res.json(await service.validateCandidate(req.body.nationalId, actorFromReq(req))),
  register: async (req, res) => res.status(201).json(await service.register(req.body, ctx(req))),
  assign: async (req, res) => res.status(201).json(await service.assignToGroup(Number(req.params.id), req.body.groupId, actorFromReq(req))),
  exit: async (req, res) => res.json(await service.exitGroup(Number(req.params.id), Number(req.params.groupId), req.body, actorFromReq(req))),
  contact: async (req, res) => { await service.updateContact(Number(req.params.id), req.body, actorFromReq(req)); res.json({ ok: true }); },
  account: async (req, res) => res.json(await service.updatePayoutAccount(Number(req.params.id), req.body, actorFromReq(req))),
};

router.use(authenticate);
router.get('/', requireRole('ADMIN', 'RECORD_OFFICER', 'AUDITOR'), wrap(ctrl.list));
router.get('/me', requireRole('MEMBER'), wrap(ctrl.me));
router.post('/validate', requireRole('ADMIN', 'RECORD_OFFICER'), validate(z.object({ nationalId })), wrap(ctrl.validate));
router.post('/', requireRole('ADMIN', 'RECORD_OFFICER'), validate(registerSchema), wrap(ctrl.register));
router.get('/:id', requireRole('ADMIN', 'RECORD_OFFICER', 'AUDITOR', 'MEMBER'), wrap(ctrl.profile));
router.get('/:id/photo/:kind', requireRole('ADMIN', 'RECORD_OFFICER', 'AUDITOR', 'MEMBER'), wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (req.user.role === 'MEMBER' && req.user.memberId !== id) throw new ForbiddenError();
  const m = await service.getMemberRow(id);
  return images.send(res, req.params.kind === 'id' ? m.id_photo_ref : m.photo_ref);
}));
router.post('/:id/photos', requireRole('ADMIN', 'RECORD_OFFICER'), validate(z.object({ photoDataUrl: z.string().optional(), idPhotoDataUrl: z.string().optional() })), wrap(async (req, res) => {
  res.json(await service.updatePhotos(Number(req.params.id), req.body, actorFromReq(req)));
}));
router.post('/:id/groups', requireRole('ADMIN', 'RECORD_OFFICER'), validate(z.object({ groupId: z.coerce.number().int().positive('Select a group.') })), wrap(ctrl.assign));
router.post('/:id/groups/:groupId/exit', requireRole('ADMIN', 'RECORD_OFFICER'), validate(z.object({
  reason: z.string().trim().min(5, 'Give a reason for the exit.').max(500), confirm: z.boolean().default(false),
})), wrap(ctrl.exit));
router.put('/:id/contact', requireRole('ADMIN', 'RECORD_OFFICER'), validate(z.object({ phone, address: z.string().trim().max(300).optional().default('') })), wrap(ctrl.contact));
router.put('/:id/payout-account', requireRole('ADMIN', 'RECORD_OFFICER'), validate(account), wrap(ctrl.account));

numericIds(router);

module.exports = router;
