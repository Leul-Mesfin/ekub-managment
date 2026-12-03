'use strict';
/**
 * Route parameter guard: numeric IDs in the URL (/:id, /:memberId, ...) must be positive
 * integers. Anything else (for example an unresolved Postman variable) is answered with
 * 404 instead of reaching the database.
 */
const { NotFoundError } = require('./errors');

const NUMERIC = ['id', 'memberId', 'groupId', 'roundId'];

function numericIds(router) {
  for (const name of NUMERIC) {
    router.param(name, (_req, _res, next, value) => {
      if (!/^[1-9]\d{0,9}$/.test(String(value))) return next(new NotFoundError(`Record not found: "${String(value).slice(0, 40)}" is not a valid ID.`));
      return next();
    });
  }
  return router;
}

module.exports = { numericIds };
