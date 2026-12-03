'use strict';
/**
 * Typed application errors (Section 3.5.6.4). Services throw these;
 * the central error middleware maps them to HTTP status codes.
 */
class AppError extends Error {
  constructor(message, status, code, details) {
    super(message);
    this.name = this.constructor.name;
    this.status = status;
    this.code = code;
    if (details) this.details = details;
  }
}
class ValidationError extends AppError {
  constructor(message, details) { super(message, 400, 'VALIDATION_ERROR', details); }
}
class AuthError extends AppError {
  constructor(message, details) { super(message || 'Authentication required.', 401, 'AUTH_ERROR', details); }
}
class ForbiddenError extends AppError {
  constructor(message) { super(message || 'You do not have permission to perform this action.', 403, 'FORBIDDEN'); }
}
class NotFoundError extends AppError {
  constructor(message) { super(message || 'Record not found.', 404, 'NOT_FOUND'); }
}
class ConflictError extends AppError {
  constructor(message, details) { super(message, 409, 'BUSINESS_RULE_CONFLICT', details); }
}
class ChapaError extends AppError {
  constructor(message, chapaCode, details) {
    super(message || 'The Chapa payment gateway is unavailable.', 503, 'CHAPA_ERROR', details);
    this.chapaCode = chapaCode || 'CHAPA_UNAVAILABLE';
  }
}

module.exports = { AppError, ValidationError, AuthError, ForbiddenError, NotFoundError, ConflictError, ChapaError };
