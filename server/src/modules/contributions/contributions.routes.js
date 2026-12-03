'use strict';
const { numericIds } = require('../../core/params');
const router = require('express').Router();
const { authenticate, requireRole } = require('../../middleware/auth');
const { validate, z, etb, dateStr } = require('../../core/validate');
const wrap = require('../../core/wrap');
const service = require('./contributions.service');
const receipts = require('../../core/receipts');
const { actorFromReq } = require('../audit/audit.service');
const { toCsv } = require('../reports/export');
const { santimToEtbString } = require('../../core/money');

const ctrl = {
  list: async (req, res) => {
    const q = req.valid;
    const rows = await service.list({
      memberId: q.memberId, groupId: q.groupId, roundId: q.roundId, status: q.status, method: q.method, txRef: q.txRef, from: q.from, to: q.to,
      excludeTransient: q.includeTransient !== '1',
    }, req.user);
    if (q.format === 'csv') {
      res.set('Content-Type', 'text/csv');
      res.set('Content-Disposition', 'attachment; filename="contributions.csv"');
      return res.send(toCsv(rows.map((r) => ({
        receipt: r.receipt_number, member: r.full_name, member_id: r.member_id, group: r.group_name, round: r.round_number,
        amount_etb: santimToEtbString(r.amount), penalty_etb: santimToEtbString(r.penalty_amount), status: r.status, method: r.payment_method,
        chapa_tx_ref: r.chapa_tx_ref, due_date: r.due_date, paid_at_utc: r.paid_at ? new Date(r.paid_at).toISOString() : '',
      }))));
    }
    res.json(rows);
  },
  summary: async (req, res) => res.json(await service.memberSummary(req.user.memberId)),
  memberSummary: async (req, res) => res.json(await service.memberSummary(Number(req.params.memberId))),
  record: async (req, res) => res.status(201).json(await service.recordManual(req.body, actorFromReq(req))),
  initiate: async (req, res) => res.status(201).json(await service.initiateChapa(req.user.memberId, req.body.roundId, req.user)),
  status: async (req, res) => res.json(await service.checkPayment(req.params.txRef, req.user)),
  reconcile: async (req, res) => res.json(await service.reconcile(req.params.txRef, actorFromReq(req))),
  pending: async (_req, res) => res.json(await service.listPending()),
  void: async (req, res) => res.json(await service.voidContribution(Number(req.params.id), req.body, actorFromReq(req))),
  receipt: async (req, res) => res.json(await service.receiptFor(req.params.number, req.user)),
  receiptPdf: async (req, res) => {
    const r = await service.receiptFor(req.params.number, req.user);
    const file = await receipts.pdfFor(r);
    res.set('Content-Disposition', `attachment; filename="${r.receipt_number}.pdf"`);
    res.sendFile(file);
  },
};

const listSchema = z.object({
  memberId: z.coerce.number().int().positive().optional(),
  groupId: z.coerce.number().int().positive().optional(),
  roundId: z.coerce.number().int().positive().optional(),
  status: z.enum(['PENDING_PAYMENT', 'ON_TIME', 'LATE', 'OVERDUE', 'VOIDED', 'ABANDONED']).optional(),
  method: z.enum(['CHAPA', 'MANUAL']).optional(),
  txRef: z.string().max(100).optional(),
  from: dateStr.optional(),
  to: dateStr.optional(),
  includeTransient: z.string().optional(),
  format: z.enum(['json', 'csv']).default('json'),
});

router.use(authenticate);
router.get('/', requireRole('ADMIN', 'RECORD_OFFICER', 'AUDITOR', 'MEMBER'), validate(listSchema, 'query'), wrap(ctrl.list));
router.get('/summary', requireRole('MEMBER'), wrap(ctrl.summary));
router.get('/summary/:memberId', requireRole('ADMIN', 'RECORD_OFFICER', 'AUDITOR'), wrap(ctrl.memberSummary));
router.post('/', requireRole('ADMIN', 'RECORD_OFFICER'), validate(z.object({
  roundId: z.coerce.number().int().positive('Select a round.'),
  memberId: z.coerce.number().int().positive('Select a member.'),
  amount: etb,
  paymentDate: dateStr.optional(),
  mode: z.enum(['EXACT', 'PARTIAL', 'SPLIT']).default('EXACT'),
})), wrap(ctrl.record));
router.post('/initiate', requireRole('MEMBER'), validate(z.object({ roundId: z.coerce.number().int().positive() })), wrap(ctrl.initiate));
router.get('/payments/pending', requireRole('ADMIN', 'RECORD_OFFICER', 'AUDITOR'), wrap(ctrl.pending));
router.get('/payments/:txRef', requireRole('ADMIN', 'RECORD_OFFICER', 'AUDITOR', 'MEMBER'), wrap(ctrl.status));
router.post('/payments/:txRef/reconcile', requireRole('ADMIN', 'RECORD_OFFICER'), wrap(ctrl.reconcile));
router.post('/:id/void', requireRole('ADMIN'), validate(z.object({
  reason: z.string().trim().min(10, 'Give an audit reason of at least 10 characters.').max(1000),
  replacementAmount: etb.optional().or(z.literal('').transform(() => undefined)),
})), wrap(ctrl.void));
router.get('/receipts/:number', requireRole('ADMIN', 'RECORD_OFFICER', 'AUDITOR', 'MEMBER'), wrap(ctrl.receipt));
router.get('/receipts/:number/pdf', requireRole('ADMIN', 'RECORD_OFFICER', 'AUDITOR', 'MEMBER'), wrap(ctrl.receiptPdf));

numericIds(router);

module.exports = router;
