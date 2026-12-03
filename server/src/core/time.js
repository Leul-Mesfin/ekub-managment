'use strict';
/**
 * Time helpers. Timestamps are stored in UTC; calendar dates (due dates,
 * group start dates) are interpreted in East Africa Time (UTC+3).
 */
const EAT_OFFSET_MS = 3 * 60 * 60 * 1000;

/** Calendar date (YYYY-MM-DD) in EAT for a given instant. */
function eatDate(d = new Date()) {
  return new Date(d.getTime() + EAT_OFFSET_MS).toISOString().slice(0, 10);
}

function addDays(dateStr, days) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function addMonths(dateStr, months) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.toISOString().slice(0, 10);
}

function daysBetween(fromDateStr, toDateStr) {
  const a = Date.parse(`${fromDateStr}T00:00:00Z`);
  const b = Date.parse(`${toDateStr}T00:00:00Z`);
  return Math.round((b - a) / 86400000);
}

function intervalDays(cycleInterval) {
  return cycleInterval === 'WEEKLY' ? 7 : 30;
}

/** Advance a date by one cycle interval. */
function addInterval(dateStr, cycleInterval, n = 1) {
  return cycleInterval === 'WEEKLY' ? addDays(dateStr, 7 * n) : addMonths(dateStr, n);
}

/** UTC Date -> 'YYYY-MM-DD HH:MM:SS' for DATETIME columns. */
function toSqlDateTime(d = new Date()) {
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

module.exports = { eatDate, addDays, addMonths, daysBetween, intervalDays, addInterval, toSqlDateTime };
