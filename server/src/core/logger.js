'use strict';
/**
 * Structured JSON logger (Section 3.5.6.5). Writes one JSON object per line
 * to stdout. PII (national IDs, phone numbers, signature bytes) must never be
 * passed in; callers log only opaque identifiers and outcomes.
 */
const REDACT = new Set(['password', 'password_hash', 'national_id', 'phone', 'signature', 'signatureDataUrl', 'token', 'authorization', 'secret']);

function scrub(obj, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 4) return obj;
  if (obj instanceof Error) return { name: obj.name, message: obj.message, stack: obj.stack };
  const out = Array.isArray(obj) ? [] : {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = REDACT.has(k) ? '[REDACTED]' : scrub(v, depth + 1);
  }
  return out;
}

function write(level, msg, fields) {
  const line = { ts: new Date().toISOString(), level, msg, ...scrub(fields || {}) };
  try {
    process.stdout.write(JSON.stringify(line) + '\n');
  } catch (_) { /* stdout failure: nothing else we can do */ }
}

module.exports = {
  info: (msg, f) => write('info', msg, f),
  warn: (msg, f) => write('warn', msg, f),
  error: (msg, f) => write('error', msg, f),
  debug: (msg, f) => { if (process.env.LOG_LEVEL === 'debug') write('debug', msg, f); },
};
