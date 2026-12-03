'use strict';
/**
 * Pure contribution rules. Each financial calculation lives in exactly one
 * function (Section 3.3.2.1).
 */
const { daysBetween, intervalDays } = require('../../core/time');
const { applyBasisPoints } = require('../../core/money');

/**
 * BR-C-02: ON_TIME if confirmed on or before the due date; LATE if confirmed
 * within the grace period; after the grace period the obligation is OVERDUE
 * and a later payment is recorded as LATE (Figure 2.9: "Member pays overdue + penalty").
 */
function classify(dueDate, paidEatDate, graceDays) {
  const daysLate = Math.max(0, daysBetween(dueDate, paidEatDate));
  if (daysLate === 0) return { status: 'ON_TIME', daysLate: 0, afterGrace: false };
  return { status: 'LATE', daysLate, afterGrace: daysLate > graceDays };
}

/** Is an unpaid obligation OVERDUE as of the given EAT date? */
function isOverdue(dueDate, asOfEatDate, graceDays) {
  return daysBetween(dueDate, asOfEatDate) > graceDays;
}

/**
 * Penalty charged for one late cycle. `penalty` is either a rate in basis points
 * (number) or a group policy { rateBp, fixedSantim }: a fixed amount above 0 set by
 * the Admin for the group replaces the percentage.
 */
function penaltyPerCycle(contributionAmount, penalty) {
  if (penalty && typeof penalty === 'object') {
    if (Number(penalty.fixedSantim) > 0) return Number(penalty.fixedSantim);
    return applyBasisPoints(contributionAmount, penalty.rateBp);
  }
  return applyBasisPoints(contributionAmount, penalty);
}

/**
 * BR-C-03: 5% (configurable per group, in basis points, or a fixed amount) of the
 * contribution amount per cycle late, accumulating until paid. Any part of a cycle
 * counts as a full cycle.
 */
function penaltyFor(contributionAmount, dueDate, asOfEatDate, cycleInterval, penalty) {
  const daysLate = daysBetween(dueDate, asOfEatDate);
  if (daysLate <= 0) return 0;
  const cycles = Math.ceil(daysLate / intervalDays(cycleInterval));
  return penaltyPerCycle(contributionAmount, penalty) * cycles;
}

/**
 * BR-C-03 for part-payments: the penalty still to charge on an obligation is the penalty
 * accrued so far minus what earlier partial payments of the same obligation already paid,
 * so the penalty keeps accumulating "until the contribution is paid in full".
 */
function penaltyDue(contributionAmount, dueDate, asOfEatDate, cycleInterval, rateBp, alreadyCharged = 0) {
  return Math.max(0, penaltyFor(contributionAmount, dueDate, asOfEatDate, cycleInterval, rateBp) - Number(alreadyCharged || 0));
}

/**
 * Consecutive OVERDUE count from the most recent finalized round backwards.
 * Input: array of booleans (true = overdue) ordered newest first.
 */
function leadingOverdue(flagsNewestFirst) {
  let n = 0;
  for (const f of flagsNewestFirst) { if (!f) break; n++; }
  return n;
}

module.exports = { classify, isOverdue, penaltyPerCycle, penaltyFor, penaltyDue, leadingOverdue };
