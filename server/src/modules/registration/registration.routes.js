'use strict';
const { numericIds } = require('../../core/params');
const express = require('express');
const rateLimit = require('express-rate-limit');
const { authenticate, requireRole } = require('../../middleware/auth');
const { validate, z, dateStr } = require('../../core/validate');
const wrap = require('../../core/wrap');
const images = require('../../core/images');
const signature = require('../contracts/signature');
const service = require('./registration.service');
const audit = require('../audit/audit.service');

const router = express.Router();

// ---------- Public (link token is the credential) ----------
const publicLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 60, standardHeaders: true, legacyHeaders: false,
  message: { error: { code: 'RATE_LIMITED', message: 'Too many requests from this device. Wait a few minutes and try again.' } },
});
const token = z.string().regex(/^[a-f0-9]{48}$/, 'This registration link is not valid.');
const account = z.object({
  bankCode: z.string().trim().min(1, 'Select a bank or wallet.').max(30),
  accountNumber: z.string().trim().regex(/^\d{8,16}$/, 'Enter digits only (8 to 16).'),
  accountName: z.string().trim().min(3, 'Enter the account holder name.').max(60),
});
const submitSchema = z.object({
  token,
  fullName: z.string().trim().min(3, 'Enter your full name.').max(150),
  nationalId: z.string().trim().min(5, 'Enter a valid national ID number.').max(30).regex(/^[A-Za-z0-9/-]+$/, 'Use letters, digits, / or - only.'),
  phone: z.string().trim().regex(/^(\+251|0)(9|7)\d{8}$/, 'Enter an Ethiopian phone number, for example 0911223344.'),
  email: z.string().trim().email('Enter a valid email address.').max(120),
  address: z.string().trim().max(300).optional().default(''),
  dateOfBirth: dateStr,
  account,
  password: z.string().min(8, 'Use at least 8 characters with letters and numbers.').max(200),
  photoDataUrl: z.string().min(1, 'Add a photo of yourself.'),
  idPhotoDataUrl: z.string().min(1, 'Add a photo of your ID card.'),
  signatureDataUrl: z.string().startsWith('data:image/png;base64,', 'Sign the agreement on the signature pad.'),
  textHash: z.string().length(64),
  acknowledged: z.literal(true, { errorMap: () => ({ message: 'Read and accept the agreement.' }) }),
});

const ctx = (req) => ({ actor: { actorType: 'SYSTEM', ip: req.ip }, ip: req.ip, userAgent: String(req.get('user-agent') || '').slice(0, 500) });

router.get('/public/:token', publicLimiter, wrap(async (req, res) => res.json(await service.inviteInfo(req.params.token))));
router.post('/public/:token/verify-account', publicLimiter, validate(account), wrap(async (req, res) => res.json(await service.verifyAccountForInvite(req.params.token, req.body))));
router.post('/public', publicLimiter, validate(submitSchema), wrap(async (req, res) => res.status(201).json(await service.submit(req.body.token, req.body, ctx(req)))));

// ---------- Staff ----------
router.use(authenticate, requireRole('ADMIN', 'RECORD_OFFICER'));
router.get('/invites', wrap(async (_req, res) => res.json(await service.listInvites())));
router.post('/invites', validate(z.object({
  groupId: z.union([z.coerce.number().int().positive(), z.literal(''), z.null()]).optional().transform((v) => (v ? Number(v) : null)),
  note: z.string().trim().max(150).optional().default(''),
  days: z.coerce.number().int().min(1, 'At least 1 day.').max(30, 'At most 30 days.').optional(),
})), wrap(async (req, res) => res.status(201).json(await service.createInvite(req.body, audit.actorFromReq(req)))));
router.post('/invites/:id/revoke', wrap(async (req, res) => { await service.revokeInvite(Number(req.params.id), audit.actorFromReq(req)); res.json({ ok: true }); }));

router.get('/applications', wrap(async (req, res) => res.json(await service.listApplications(['PENDING', 'APPROVED', 'REJECTED'].includes(req.query.status) ? req.query.status : null))));
router.get('/applications/pending-count', wrap(async (_req, res) => res.json({ count: await service.pendingCount() })));
router.get('/applications/:id', wrap(async (req, res) => res.json(await service.getApplication(Number(req.params.id)))));
router.get('/applications/:id/files/:kind', wrap(async (req, res) => {
  const ref = await service.fileRef(Number(req.params.id), req.params.kind);
  if (req.params.kind === 'signature') {
    const file = signature.resolve(ref);
    if (!file) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'No signature on file.' } });
    res.set('Cache-Control', 'private, no-store');
    return res.type('image/png').sendFile(file);
  }
  return images.send(res, ref);
}));
router.post('/applications/:id/approve', wrap(async (req, res) => res.json(await service.approve(Number(req.params.id), audit.actorFromReq(req)))));
router.post('/applications/:id/reject', validate(z.object({ reason: z.string().trim().min(5, 'Tell the applicant why (at least 5 characters).').max(1000) })),
  wrap(async (req, res) => res.json(await service.reject(Number(req.params.id), req.body.reason, audit.actorFromReq(req)))));

numericIds(router);

module.exports = router;
