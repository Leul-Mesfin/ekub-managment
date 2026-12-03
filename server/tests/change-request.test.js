'use strict';
/**
 * Unit tests for change request 2026-12: per-group fixed/percentage penalties, group vote
 * outcomes, the verifiable vote seed, and plain-language Scheduler results.
 * Run: npm test
 */
process.env.JWT_SECRET ||= 'test'; process.env.DB_HOST ||= 'x'; process.env.DB_NAME ||= 'x'; process.env.DB_USER ||= 'x';
process.env.CHAPA_SECRET_KEY ||= 'x'; process.env.CHAPA_WEBHOOK_SECRET ||= 'whsec'; process.env.CHAPA_TRANSFER_KEY ||= 'x'; process.env.SCHEDULER_SECRET ||= 'x';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const contribution = require('../src/modules/contributions/contributions.rules');
const lottery = require('../src/modules/lottery/lottery.rules');
const votes = require('../src/modules/votes/votes.service');
const scheduler = require('../src/modules/scheduler/scheduler.service');

test('penalty: a fixed amount set for the group replaces the percentage', () => {
  const amt = 50000; // ETB 500
  assert.equal(contribution.penaltyPerCycle(amt, { rateBp: 500, fixedSantim: 0 }), 2500);
  assert.equal(contribution.penaltyPerCycle(amt, { rateBp: 500, fixedSantim: 7500 }), 7500);
  assert.equal(contribution.penaltyPerCycle(amt, 1000), 5000); // legacy: plain basis points
  // Two weekly cycles late with a fixed ETB 75 penalty.
  assert.equal(contribution.penaltyFor(amt, '2026-03-10', '2026-03-18', 'WEEKLY', { rateBp: 500, fixedSantim: 7500 }), 15000);
  assert.equal(contribution.penaltyDue(amt, '2026-03-10', '2026-03-18', 'WEEKLY', { rateBp: 500, fixedSantim: 7500 }, 7500), 7500);
});

test('votes: required YES votes round up and are at least one', () => {
  assert.equal(votes.required(100, 9), 9);
  assert.equal(votes.required(50, 9), 5);
  assert.equal(votes.required(75, 4), 3);
  assert.equal(votes.required(1, 3), 1);
});

test('votes: approved when the threshold is reached, rejected when it no longer can be', () => {
  const v = { threshold_percent: 75, eligible_voters: 4 }; // 3 YES needed
  assert.equal(votes.outcome(v, 2, 0), 'OPEN');
  assert.equal(votes.outcome(v, 3, 1), 'APPROVED');
  assert.equal(votes.outcome(v, 1, 1), 'OPEN'); // 2 still to vote, 3 reachable
  assert.equal(votes.outcome(v, 2, 2), 'REJECTED'); // at most 2 YES possible
  const unanimous = { threshold_percent: 100, eligible_voters: 5 };
  assert.equal(votes.outcome(unanimous, 4, 0), 'OPEN');
  assert.equal(votes.outcome(unanimous, 4, 1), 'REJECTED'); // one NO blocks a unanimous vote
  assert.equal(votes.outcome(unanimous, 5, 0), 'APPROVED');
});

test('votes: a vote-awarded round stays verifiable like a draw', () => {
  const voteId = 7; const roundId = 12; const nominee = 31;
  const seed = crypto.createHash('sha256').update(`vote|${voteId}|${roundId}|${nominee}`).digest('hex');
  const eligible = [nominee];
  const winner = eligible[lottery.deriveIndex(seed, eligible.length)];
  assert.equal(winner, nominee);
  const hash = lottery.resultHash(roundId, eligible, seed, winner);
  assert.equal(hash, lottery.resultHash(roundId, [nominee], seed, nominee));
});

test('scheduler: job results are described in plain language', () => {
  assert.equal(scheduler.describe({ opened: 0, ready: 0, drawn: 1, contested: 0 }), '1 lottery draw completed.');
  assert.equal(scheduler.describe({ abandoned: 2, confirmed: 1, checked: 3 }), '1 Chapa payment confirmed, 2 unpaid checkouts expired.');
  assert.equal(scheduler.describe({ started: 0, opened: 0, ready: 0, votesClosed: 0 }), 'Finished. There was nothing to do.');
  assert.ok(!scheduler.describe({ resumed: 3 }).includes('{'));
});
