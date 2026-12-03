'use strict';
/**
 * Schema-based request validation (Section 3.5.5.5). Invalid input returns
 * 400 with field-level, plain-English messages (NFR-USE-02) and never
 * reaches the service layer.
 */
const { z } = require('zod');
const { ValidationError } = require('./errors');

function validate(schema, source = 'body') {
  return (req, _res, next) => {
    const result = schema.safeParse(req[source] ?? {});
    if (!result.success) {
      const fields = {};
      for (const issue of result.error.issues) {
        const key = issue.path.join('.') || '_';
        if (!fields[key]) fields[key] = issue.message;
      }
      return next(new ValidationError('Please correct the highlighted fields.', { fields }));
    }
    if (source === 'body') req.body = result.data;
    else req.valid = result.data;
    next();
  };
}

const id = z.coerce.number({ invalid_type_error: 'Must be a number.' }).int().positive();
const etb = z.union([z.string(), z.number()]).transform((v) => String(v)).refine((v) => /^\d{1,12}(\.\d{1,2})?$/.test(v.replace(/,/g, '').trim()), 'Enter an amount in ETB, for example 500 or 500.00.');
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the date format YYYY-MM-DD.');

module.exports = { validate, z, id, etb, dateStr };
