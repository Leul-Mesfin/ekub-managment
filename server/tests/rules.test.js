'use strict';
/**
 * Unit tests for the pure business rules (NFR-MAIN-02), with boundary cases.
 * Run: npm test
 */
process.env.JWT_SECRET ||= 'test'; process.env.DB_HOST ||= 'x'; process.env.DB_NAME ||= 'x'; process.env.DB_USER ||= 'x';
process.env.CHAPA_SECRET_KEY ||= 'x'; process.env.CHAPA_WEBHOOK_SECRET ||= 'whsec'; process.env.CHAPA_TRANSFER_KEY ||= 'x'; process.env.SCHEDULER_SECRET ||= 'x';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const zlib = require('zlib');
const contribution = require('../src/modules/contributions/contributions.rules');
const lottery = require('../src/modules/lottery/lottery.rules');
const money = require('../src/core/money');
const time = require('../src/core/time');

test('money: ETB strings convert to integer santim exactly', () => {
  assert.equal(money.etbToSantim('500'), 50000);
  assert.equal(money.etbToSantim('500.5'), 50050);
  assert.equal(money.etbToSantim('0.01'), 1);
  assert.equal(money.etbToSantim('10,000.00'), 1000000);
  assert.throws(() => money.etbToSantim('1.234'));
  assert.throws(() => money.etbToSantim('-5'));
  assert.throws(() => money.etbToSantim('abc'));
  assert.equal(money.santimToEtbString(123456), '1,234.56');
  assert.equal(money.applyBasisPoints(50000, 500), 2500);
  assert.equal(money.applyBasisPoints(33, 500), 1); // floors to the santim
});

test('time: interval arithmetic and month-end clamping', () => {
  assert.equal(time.addInterval('2026-01-31', 'MONTHLY'), '2026-02-28');
  assert.equal(time.addInterval('2026-01-01', 'WEEKLY', 2), '2026-01-15');
  assert.equal(time.daysBetween('2026-01-01', '2026-01-08'), 7);
  assert.equal(time.eatDate(new Date('2026-01-01T21:30:00Z')), '2026-01-02'); // EAT is UTC+3
});

test('BR-C-02: ON_TIME on the due date, LATE after it, overdue only after the grace period', () => {
  assert.deepEqual(contribution.classify('2026-03-10', '2026-03-10', 7), { status: 'ON_TIME', daysLate: 0, afterGrace: false });
  assert.equal(contribution.classify('2026-03-10', '2026-03-09', 7).status, 'ON_TIME');
  assert.equal(contribution.classify('2026-03-10', '2026-03-11', 7).status, 'LATE');
  assert.equal(contribution.classify('2026-03-10', '2026-03-17', 7).afterGrace, false); // day 7: still within grace
  assert.equal(contribution.classify('2026-03-10', '2026-03-18', 7).afterGrace, true);
  assert.equal(contribution.isOverdue('2026-03-10', '2026-03-17', 7), false);
  assert.equal(contribution.isOverdue('2026-03-10', '2026-03-18', 7), true);
});

test('BR-C-03: 5% per cycle, accumulating, any part of a cycle counts', () => {
  const amt = 50000; // ETB 500
  assert.equal(contribution.penaltyFor(amt, '2026-03-10', '2026-03-10', 'WEEKLY', 500), 0);
  assert.equal(contribution.penaltyFor(amt, '2026-03-10', '2026-03-11', 'WEEKLY', 500), 2500);
  assert.equal(contribution.penaltyFor(amt, '2026-03-10', '2026-03-17', 'WEEKLY', 500), 2500);
  assert.equal(contribution.penaltyFor(amt, '2026-03-10', '2026-03-18', 'WEEKLY', 500), 5000);
  assert.equal(contribution.penaltyFor(amt, '2026-03-10', '2026-04-15', 'MONTHLY', 500), 5000);
});

test('BR-B-01: consecutive overdue streak counts from the most recent round', () => {
  assert.equal(contribution.leadingOverdue([true, true, true, false]), 3);
  assert.equal(contribution.leadingOverdue([false, true, true]), 0);
  assert.equal(contribution.leadingOverdue([]), 0);
});

test('BR-G-01: early winner is within the first 30% of rounds (integer arithmetic)', () => {
  assert.equal(lottery.isEarlyWinner(1, 10), true);
  assert.equal(lottery.isEarlyWinner(3, 10), true);
  assert.equal(lottery.isEarlyWinner(4, 10), false);
  assert.equal(lottery.isEarlyWinner(4, 15), true); // 26.7%
  assert.equal(lottery.isEarlyWinner(5, 15), false); // 33.3%
  assert.equal(lottery.isEarlyWinner(1, 3), false); // 33.3%
});

test('BR-L-03: seed deterministically selects the winner; hash is reproducible', () => {
  const seed = lottery.newSeed();
  assert.match(seed, /^[a-f0-9]{64}$/);
  const i = lottery.deriveIndex(seed, 15);
  assert.equal(lottery.deriveIndex(seed, 15), i);
  assert.ok(i >= 0 && i < 15);
  assert.equal(lottery.deriveIndex(seed, 1), 0);
  assert.throws(() => lottery.deriveIndex(seed, 0));
  const h1 = lottery.resultHash(7, [3, 5, 9], seed, 5);
  assert.equal(h1, lottery.resultHash(7, [3, 5, 9], seed, 5));
  assert.notEqual(h1, lottery.resultHash(7, [3, 5, 9], seed, 9));
  assert.equal(h1, crypto.createHash('sha256').update(`7|3,5,9|${seed}|5`).digest('hex'));
});

test('lottery selection is approximately uniform', () => {
  const n = 5; const counts = new Array(n).fill(0); const trials = 5000;
  for (let t = 0; t < trials; t++) counts[lottery.deriveIndex(lottery.newSeed(), n)]++;
  for (const c of counts) assert.ok(Math.abs(c - trials / n) < trials / n * 0.15, `bucket ${c} deviates`);
});

test('NFR-SEC-06: Chapa webhook HMAC-SHA256 verification', () => {
  const chapa = require('../src/modules/chapa/chapa.service');
  const body = JSON.stringify({ event: 'charge.success', tx_ref: 'EKB-1' });
  const good = crypto.createHmac('sha256', 'whsec').update(body).digest('hex');
  assert.equal(chapa.verifyWebhookSignature(body, { 'x-chapa-signature': good }), true);
  assert.equal(chapa.verifyWebhookSignature(body, { 'x-chapa-signature': 'bad' }), false);
  assert.equal(chapa.verifyWebhookSignature(`${body} `, { 'x-chapa-signature': good }), false);
  assert.equal(chapa.verifyWebhookSignature(body, {}), false);
});

test('UC-02 A3: an empty signature canvas is rejected', () => {
  const { hasInk } = require('../src/modules/contracts/signature');
  const make = (ink) => {
    const w = 20, hh = 10; const raw = Buffer.alloc((w * 4 + 1) * hh);
    if (ink) raw[1 + 5 * 4 + 3] = 255;
    const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(zlib.crc32(td)); return Buffer.concat([l, td, c]); };
    const ih = Buffer.alloc(13); ih.writeUInt32BE(w, 0); ih.writeUInt32BE(hh, 4); ih[8] = 8; ih[9] = 6;
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  };
  assert.equal(hasInk(make(false)), false);
  assert.equal(hasInk(make(true)), true);
});

test('CSV export neutralises spreadsheet formula injection', () => {
  const { toCsv } = require('../src/modules/reports/export');
  const out = toCsv([{ a: '=HYPERLINK("x")', b: 'plain, text' }]);
  assert.ok(out.includes("'=HYPERLINK"));
  assert.ok(out.includes('"plain, text"'));
});
