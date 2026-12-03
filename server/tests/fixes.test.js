'use strict';
/**
 * Regression tests for the defects found in the December 2026 test run (docs/test-report.md).
 * Pure unit tests: no database or network needed. Run: npm test
 */
process.env.JWT_SECRET ||= 'test'; process.env.DB_HOST ||= 'x'; process.env.DB_NAME ||= 'x'; process.env.DB_USER ||= 'x';
process.env.CHAPA_SECRET_KEY ||= 'x'; process.env.CHAPA_WEBHOOK_SECRET ||= 'whsec'; process.env.CHAPA_TRANSFER_KEY ||= 'x'; process.env.SCHEDULER_SECRET ||= 'x';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const zlib = require('zlib');
const crypto = require('crypto');

// ---------- PNG builder ----------
function crc32(buf) { let c; let crc = 0xffffffff; for (let n = 0; n < buf.length; n++) { c = (crc ^ buf[n]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; } return (crc ^ 0xffffffff) >>> 0; }
function chunk(type, data) { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); }
function png({ ink, colorType = 6, interlace = 0, bitDepth = 8, w = 40, h = 10 }) {
  const bpp = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = bitDepth; ihdr[9] = colorType; ihdr[12] = interlace;
  const rows = [];
  for (let y = 0; y < h; y++) {
    const row = Buffer.alloc(1 + w * bpp, 0);
    for (let x = 0; x < w; x++) {
      const o = 1 + x * bpp; const dark = ink && y === 5 && x > 5 && x < 30;
      if (colorType === 6) { row.fill(dark ? 0 : 255, o, o + 3); row[o + 3] = dark ? 255 : 0; }
      else if (colorType === 2) row.fill(dark ? 0 : 255, o, o + 3);
      else if (colorType === 4) { row[o] = dark ? 0 : 255; row[o + 1] = 255; }
      else row[o] = dark ? 0 : 255;
    }
    rows.push(row);
  }
  const parts = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr)];
  if (colorType === 3) parts.push(chunk('PLTE', Buffer.from([255, 255, 255, 0, 0, 0])));
  parts.push(chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(parts);
}

test('UC-02 A3: blank signatures are rejected in every PNG layout, inked ones accepted', () => {
  const { hasInk } = require('../src/modules/contracts/signature');
  for (const colorType of [0, 2, 4, 6]) {
    assert.equal(hasInk(png({ ink: false, colorType })), false, `blank colorType ${colorType}`);
    assert.equal(hasInk(png({ ink: true, colorType })), true, `inked colorType ${colorType}`);
  }
  // Layouts that cannot be inspected are refused rather than accepted unchecked.
  assert.throws(() => hasInk(png({ ink: false, colorType: 3 })), /signature pad/);
  assert.throws(() => hasInk(png({ ink: false, colorType: 6, interlace: 1 })), /signature pad/);
});

test('NFR-SEC-06: the body-independent legacy Chapa-Signature header is not accepted', () => {
  const chapa = require('../src/modules/chapa/chapa.service');
  const secret = process.env.CHAPA_WEBHOOK_SECRET;
  const body = JSON.stringify({ event: 'charge.success', tx_ref: 'EKB-1' });
  const h = (p) => crypto.createHmac('sha256', secret).update(p).digest('hex');
  assert.equal(chapa.verifyWebhookSignature(body, { 'chapa-signature': h(secret) }), false);
  assert.equal(chapa.verifyWebhookSignature(body, { 'x-chapa-signature': h(secret) }), false);
  assert.equal(chapa.verifyWebhookSignature(body, { 'x-chapa-signature': h(body) }), true);
  assert.equal(chapa.verifyWebhookSignature('', { 'x-chapa-signature': h('') }), false);
});

test('BR-C-03: penalty keeps accruing across partial payments until paid in full', () => {
  const rules = require('../src/modules/contributions/contributions.rules');
  // ETB 1,000 weekly, 5%: half paid 2 days late, the rest 23 days late (4 cycles = 20% in total).
  const first = rules.penaltyDue(100000, '2026-03-01', '2026-03-03', 'WEEKLY', 500, 0);
  assert.equal(first, 5000);
  const second = rules.penaltyDue(100000, '2026-03-01', '2026-03-24', 'WEEKLY', 500, first);
  assert.equal(second, 15000);
  assert.equal(first + second, rules.penaltyFor(100000, '2026-03-01', '2026-03-24', 'WEEKLY', 500));
  // Two halves paid the same day are never charged twice.
  assert.equal(rules.penaltyDue(100000, '2026-03-01', '2026-03-03', 'WEEKLY', 500, first), 0);
});

test('Config: the Chapa sandbox simulator cannot run in production', () => {
  const { load } = require('../src/config/env');
  const saved = { NODE_ENV: process.env.NODE_ENV, CHAPA_MODE: process.env.CHAPA_MODE };
  try {
    process.env.NODE_ENV = 'production'; process.env.CHAPA_MODE = 'sandbox-sim';
    assert.throws(() => load(), /not allowed when NODE_ENV=production/);
    delete process.env.CHAPA_MODE; // default is sandbox-sim
    assert.throws(() => load(), /not allowed when NODE_ENV=production/);
    process.env.CHAPA_MODE = 'live';
    assert.equal(load().chapa.mode, 'live');
    process.env.NODE_ENV = 'development'; process.env.CHAPA_MODE = 'simulator';
    assert.throws(() => load(), /must be "live" or "sandbox-sim"/);
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test('NFR-REL-04: Transfer API retries 5xx 3 times with backoff and records the real attempt count', async () => {
  const calls = [];
  let status = 500;
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => { b += d; });
    req.on('end', () => { calls.push(JSON.parse(b)); res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ status: 'failed', message: 'nope' })); });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const saved = { ...process.env };
  process.env.CHAPA_MODE = 'live'; process.env.CHAPA_BASE_URL = `http://127.0.0.1:${srv.address().port}/v1`;
  // Fresh module instances that see the live configuration, with chapa_log writes stubbed out.
  for (const k of Object.keys(require.cache)) if (k.replace(/\\/g, '/').includes('/server/src/')) delete require.cache[k];
  const repo = require('../src/modules/chapa/chapa.repository');
  repo.log = async () => {};
  const chapa = require('../src/modules/chapa/chapa.service');
  const account = chapa.encodeAccount({ bankCode: 'cbe', accountNumber: '100012345678', accountName: 'Test' });
  try {
    await assert.rejects(chapa.transfer({ account, amountSantim: 123456, idempotencyKey: 'PAYOUT-T-1' }, { baseDelayMs: 10 }), (e) => e.attempts === 4);
    assert.equal(calls.length, 4);
    assert.equal(new Set(calls.map((c) => c.reference)).size, 1, 'same idempotent reference on every retry');
    assert.equal(calls[0].amount, '1234.56');
    calls.length = 0; status = 400;
    await assert.rejects(chapa.transfer({ account, amountSantim: 100, idempotencyKey: 'PAYOUT-T-2' }, { baseDelayMs: 10 }), (e) => e.attempts === 1);
    assert.equal(calls.length, 1, '4xx is not retried');
    await assert.rejects(chapa.transfer({ account, amountSantim: 100, idempotencyKey: '' }), /idempotency/);
  } finally {
    srv.close();
    process.env = saved;
    for (const k of Object.keys(require.cache)) if (k.replace(/\\/g, '/').includes('/server/src/')) delete require.cache[k];
  }
});
