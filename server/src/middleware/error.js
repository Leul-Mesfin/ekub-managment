'use strict';
/**
 * Centralized error handling (Section 3.5.6.4). Registered as the final
 * middleware. Typed errors map to their HTTP status; unexpected exceptions
 * return 500 with no internal details exposed.
 */
const crypto = require('crypto');
const logger = require('../core/logger');
const { AppError } = require('../core/errors');

function requestId(req, res, next) {
  req.id = crypto.randomUUID();
  res.set('X-Request-Id', req.id);
  const started = Date.now();
  res.on('finish', () => {
    if (req.path.startsWith('/api/')) {
      logger.info('request', {
        requestId: req.id, userId: req.user ? req.user.id : null, method: req.method,
        path: req.route ? req.baseUrl + req.route.path : req.path, status: res.statusCode, ms: Date.now() - started,
      });
    }
  });
  next();
}

function notFound(req, res, next) {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'The requested endpoint does not exist.' } });
  }
  next();
}

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, _next) {
  if (err instanceof AppError) {
    if (err.status >= 500) logger.warn('application error', { requestId: req.id, code: err.code, chapaCode: err.chapaCode, msg: err.message });
    return res.status(err.status).json({
      error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}), ...(err.chapaCode ? { chapaCode: err.chapaCode } : {}) },
    });
  }
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'The submitted data is too large.' } });
  }
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Malformed JSON request body.' } });
  }
  if (err && (err.code === 'ECONNREFUSED' || err.code === 'PROTOCOL_CONNECTION_LOST' || err.code === 'ER_CON_COUNT_ERROR')) {
    logger.error('database unavailable', { requestId: req.id, code: err.code });
    return res.status(503).json({ error: { code: 'SERVICE_UNAVAILABLE', message: 'The service is temporarily unavailable. Please try again shortly.' } });
  }
  logger.error('unhandled error', { requestId: req.id, error: err });
  res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred. Please try again.', requestId: req.id } });
}

module.exports = { requestId, notFound, errorHandler };
