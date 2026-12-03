'use strict';
/**
 * Monetary helpers. All amounts are 64-bit integers in santim
 * (1 ETB = 100 santim) to eliminate floating-point errors (Section 3.5.4.1).
 */
const { ValidationError } = require('./errors');

/** Parse an ETB string such as "500" or "500.25" into integer santim, exactly. */
function etbToSantim(input, field = 'amount') {
  const s = String(input ?? '').trim().replace(/,/g, '');
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(s)) {
    throw new ValidationError(`Enter ${field} as a number in ETB with at most two decimal places.`, { field });
  }
  const [whole, frac = ''] = s.split('.');
  return parseInt(whole, 10) * 100 + parseInt((frac + '00').slice(0, 2), 10);
}

function santimToEtbString(santim) {
  const n = Number(santim) || 0;
  const neg = n < 0;
  const abs = Math.abs(n);
  const whole = Math.floor(abs / 100).toLocaleString('en-US');
  const frac = String(abs % 100).padStart(2, '0');
  return `${neg ? '-' : ''}${whole}.${frac}`;
}

/** Percentage in basis points applied to santim, rounded down to the santim. */
function applyBasisPoints(santim, bp) {
  return Math.floor((Number(santim) * Number(bp)) / 10000);
}

module.exports = { etbToSantim, santimToEtbString, applyBasisPoints };
