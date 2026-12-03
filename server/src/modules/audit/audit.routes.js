'use strict';
const { numericIds } = require('../../core/params');
const router = require('express').Router();
const { authenticate, requireRole } = require('../../middleware/auth');
const { validate, z, dateStr } = require('../../core/validate');
const ctrl = require('./audit.controller');
const wrap = require('../../core/wrap');

const filterSchema = z.object({
  userId: z.coerce.number().int().positive().optional(),
  actorType: z.enum(['USER', 'SCHEDULER', 'SYSTEM', 'CHAPA']).optional(),
  action: z.string().max(80).optional(),
  entity: z.string().max(50).optional(),
  targetId: z.coerce.number().int().positive().optional(),
  outcome: z.enum(['SUCCESS', 'FAILED', 'INFO']).optional(),
  from: dateStr.optional(),
  to: dateStr.optional(),
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().positive().max(500).default(50),
  format: z.enum(['json', 'csv']).default('json'),
});

// FR-9.4: Auditor filters the audit log. Admin has Audit R (Table 3.12).
router.get('/', authenticate, requireRole('AUDITOR', 'ADMIN'), validate(filterSchema, 'query'), wrap(ctrl.list));
router.get('/facets', authenticate, requireRole('AUDITOR', 'ADMIN'), wrap(ctrl.facets));

numericIds(router);

module.exports = router;
