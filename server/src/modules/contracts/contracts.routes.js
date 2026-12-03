'use strict';
const { numericIds } = require('../../core/params');
const router = require('express').Router();
const { authenticate, requireRole } = require('../../middleware/auth');
const { validate, z, dateStr } = require('../../core/validate');
const wrap = require('../../core/wrap');
const service = require('./contracts.service');
const { actorFromReq } = require('../audit/audit.service');
const { ForbiddenError } = require('../../core/errors');

function ctx(req) {
  return { actor: actorFromReq(req), ip: req.ip, userAgent: String(req.get('user-agent') || '').slice(0, 500) };
}

/** Resource-level guard: members act only on their own record. */
function ownOrStaff(req) {
  const memberId = Number(req.params.memberId);
  if (req.user.role === 'MEMBER' && req.user.memberId !== memberId) throw new ForbiddenError();
  return memberId;
}

const signatureField = z.string().startsWith('data:image/png;base64,', 'A valid signature is required.');

const ctrl = {
  template: async (req, res) => {
    const tpl = service.getTemplate(req.params.type);
    res.json({ type: tpl.type, version: tpl.version, text: tpl.text, hash: tpl.hash });
  },
  list: async (req, res) => res.json(await service.contractsFor(ownOrStaff(req))),
  sign: async (req, res) => res.status(201).json(await service.signOwn(ownOrStaff(req), req.body, ctx(req))),
  guarantor: async (req, res) => res.status(201).json(await service.coSignGuarantor(ownOrStaff(req), req.body, ctx(req))),
  signatureImage: async (req, res) => {
    const file = await service.signatureFile(req.params.ref, req.user);
    res.set('Cache-Control', 'private, max-age=300');
    res.sendFile(file);
  },
};

router.use(authenticate);
router.get('/templates/:type', wrap(ctrl.template));
router.get('/signatures/:ref', requireRole('ADMIN', 'RECORD_OFFICER', 'AUDITOR', 'MEMBER'), wrap(ctrl.signatureImage));
router.get('/:memberId', requireRole('ADMIN', 'RECORD_OFFICER', 'AUDITOR', 'MEMBER'), wrap(ctrl.list));
router.post('/:memberId/sign', requireRole('ADMIN', 'RECORD_OFFICER', 'MEMBER'), validate(z.object({
  signatureDataUrl: signatureField, textHash: z.string().length(64),
})), wrap(ctrl.sign));
router.post('/:memberId/guarantor', requireRole('ADMIN', 'RECORD_OFFICER', 'MEMBER'), validate(z.object({
  fullName: z.string().trim().min(3, 'Enter the guarantor\'s full name.').max(150),
  nationalId: z.string().trim().min(5, 'Enter a valid national ID number.').max(30).regex(/^[A-Za-z0-9/-]+$/, 'Use letters, digits, / or - only.'),
  phone: z.string().trim().regex(/^(\+251|0)(9|7)\d{8}$/, 'Enter an Ethiopian phone number, for example 0911223344.'),
  address: z.string().trim().max(300).optional().default(''),
  dateOfBirth: dateStr,
  signatureDataUrl: signatureField,
  textHash: z.string().length(64),
  acknowledged: z.literal(true, { errorMap: () => ({ message: 'The guarantor must accept the agreement.' }) }),
})), wrap(ctrl.guarantor));

numericIds(router);

module.exports = router;
