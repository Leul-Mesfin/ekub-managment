'use strict';
/**
 * Lottery integrity primitives (BR-L-03, FR-5.3, Section 3.5.5.7).
 *
 * The 32-byte seed comes from crypto.randomBytes (a CSPRNG). The winner index is
 * derived from the seed by unbiased rejection sampling over SHA-256(seed || counter),
 * which is equivalent to crypto.randomInt(0, n) in distribution but, unlike an
 * unseeded randomInt call, lets any Auditor recompute from the stored seed that the
 * recorded winner is exactly the one the seed selects.
 */
const crypto = require('crypto');

const RANGE = 2 ** 48;

function newSeed() {
  return crypto.randomBytes(32).toString('hex');
}

function deriveIndex(seedHex, n) {
  if (!Number.isInteger(n) || n <= 0) throw new Error('Eligible pool must not be empty.');
  if (n === 1) return 0;
  const limit = RANGE - (RANGE % n);
  for (let counter = 0; counter < 1000; counter++) {
    const h = crypto.createHash('sha256').update(Buffer.from(seedHex, 'hex')).update(String(counter)).digest();
    const v = h.readUIntBE(0, 6);
    if (v < limit) return v % n;
  }
  throw new Error('Rejection sampling did not converge.');
}

/** SHA-256 over (round_id, eligible_member_ids, seed, winner_id). */
function resultHash(roundId, eligibleIds, seedHex, winnerId) {
  const canonical = `${roundId}|${eligibleIds.join(',')}|${seedHex}|${winnerId}`;
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/** BR-G-01 / FR-6.1: within the first N% (default 30%) of the rounds in the cycle. Integer arithmetic only. */
function isEarlyWinner(roundNumber, totalRounds, percent = 30) {
  return roundNumber * 100 <= totalRounds * percent;
}

module.exports = { newSeed, deriveIndex, resultHash, isEarlyWinner };
