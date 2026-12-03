'use strict';
const { numericIds } = require('../../core/params');
const router = require('express').Router();
const { authenticate, requireRole } = require('../../middleware/auth');
const wrap = require('../../core/wrap');
const service = require('./reports.service');
const audit = require('../audit/audit.service');
const { toCsv, toPdf } = require('./export');
const { NotFoundError, ValidationError } = require('../../core/errors');

const DATE = /^\d{4}-\d{2}-\d{2}$/;

async function render(req, res, type, params) {
  const def = service.REPORTS[type];
  if (!def) throw new NotFoundError('Unknown report.');
  for (const n of def.needs) if (!params[n]) throw new ValidationError(`The ${n} parameter is required for this report.`);
  const report = await def.fn(params);
  const format = req.query.format || 'json';
  await audit.record(audit.actorFromReq(req), 'REPORT_GENERATED', 'reports', null, { type, format, params }, 'INFO');
  if (format === 'csv') {
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="${type}.csv"`);
    return res.send(toCsv(report.rows, report.columns));
  }
  if (format === 'pdf') {
    res.set('Content-Type', 'application/pdf');
    res.set('Content-Disposition', `attachment; filename="${type}.pdf"`);
    return res.send(await toPdf(report));
  }
  res.json(report);
}

function params(req) {
  const p = {};
  if (req.params.id) p.groupId = Number(req.params.id);
  if (req.query.groupId) p.groupId = Number(req.query.groupId);
  if (req.query.memberId) p.memberId = Number(req.query.memberId);
  if (req.query.from && DATE.test(req.query.from)) p.from = req.query.from;
  if (req.query.to && DATE.test(req.query.to)) p.to = req.query.to;
  return p;
}

router.use(authenticate);
router.get('/dashboard', requireRole('ADMIN', 'RECORD_OFFICER', 'AUDITOR'), wrap(async (req, res) => res.json(await service.dashboard(req.user.role))));
// Representative endpoints from Table 3.8
router.get('/group/:id/summary', requireRole('ADMIN', 'RECORD_OFFICER', 'AUDITOR'), wrap((req, res) => render(req, res, 'group-summary', params(req))));
// Table 3.12: Record Officers have Reports R, and /reports/chapa-transactions already allowed them.
router.get('/chapa/transactions', requireRole('ADMIN', 'RECORD_OFFICER', 'AUDITOR'), wrap((req, res) => render(req, res, 'chapa-transactions', params(req))));
router.get('/:type', requireRole('ADMIN', 'RECORD_OFFICER', 'AUDITOR'), wrap((req, res) => render(req, res, req.params.type, params(req))));

numericIds(router);

module.exports = router;
