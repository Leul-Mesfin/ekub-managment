'use strict';
/**
 * End-to-end test helpers. DESTRUCTIVE: the suite creates users, groups and money movements
 * and moves due dates backwards to simulate time. Run only against a fresh scratch database.
 * See server/tests/e2e/README.md.
 */
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const crypto = require('crypto');
const PROJ = path.resolve(__dirname, '../../..');
const mysql = require(path.join(PROJ, 'node_modules/mysql2/promise'));
require(path.join(PROJ, 'node_modules/dotenv')).config({ path: path.join(PROJ, '.env'), quiet: true });

const BASE = `${process.env.E2E_BASE_URL || `http://127.0.0.1:${process.env.PORT || 3000}`}/api/v1`;
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD || 'AdminPass123';
const STATE = path.join(os.tmpdir(), 'ekub-e2e-state.json');
let ipCounter = 1;
const nextIp = () => `10.9.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`;

async function http(method, p, { token, body, headers = {}, raw = false, ip } = {}) {
  const h = { ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  if (body !== undefined && typeof body !== 'string') h['Content-Type'] = 'application/json';
  if (ip) h['X-Forwarded-For'] = ip;
  const t0 = Date.now();
  const res = await fetch(BASE + p, { method, headers: h, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) });
  const ms = Date.now() - t0;
  if (raw) { const buf = Buffer.from(await res.arrayBuffer()); return { status: res.status, buf, headers: res.headers, ms }; }
  const text = await res.text();
  let data = null; try { data = text ? JSON.parse(text) : null; } catch (_) { data = text; }
  return { status: res.status, data, headers: res.headers, ms };
}

async function login(username, password) {
  const r = await http('POST', '/auth/login', { body: { username, password }, ip: nextIp() });
  if (r.status !== 200) throw new Error(`login ${username} failed ${r.status} ${JSON.stringify(r.data)}`);
  return r.data.token;
}

let root;
async function db() {
  if (!root) {
    root = await mysql.createConnection({
      host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 3306), user: process.env.DB_MIGRATE_USER || 'root', password: process.env.DB_MIGRATE_PASSWORD || '',
      database: process.env.DB_NAME, timezone: 'Z', dateStrings: true,
    });
  }
  return root;
}
async function q(sql, params = []) { const [rows] = await (await db()).query(sql, params); return rows; }
async function q1(sql, params = []) { return (await q(sql, params))[0]; }
async function appConn() {
  return mysql.createConnection({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 3306), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME });
}

// ---- PNG generator (RGBA), optional ink ----
function crc32(buf) { let c, crc = 0xffffffff; for (let n = 0; n < buf.length; n++) { c = (crc ^ buf[n]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; } return (crc ^ 0xffffffff) >>> 0; }
function chunk(type, data) { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); }
function png({ ink = true, w = 60, h = 20, colorType = 6 } = {}) {
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 1;
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = colorType; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const rows = [];
  for (let y = 0; y < h; y++) {
    const row = Buffer.alloc(1 + w * bpp);
    for (let x = 0; x < w; x++) {
      const o = 1 + x * bpp;
      const dark = ink && y === Math.floor(h / 2) && x > 5 && x < w - 5;
      if (colorType === 6) { row[o] = dark ? 0 : 255; row[o + 1] = dark ? 0 : 255; row[o + 2] = dark ? 0 : 255; row[o + 3] = dark ? 255 : 0; }
      else if (colorType === 2) { row[o] = row[o + 1] = row[o + 2] = dark ? 0 : 255; }
      else row[o] = dark ? 0 : 255;
    }
    rows.push(row);
  }
  const idat = zlib.deflateSync(Buffer.concat(rows));
  const buf = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
  return `data:image/png;base64,${buf.toString('base64')}`;
}

// ---- results ----
const results = [];
function rec(id, title, pass, note = '') {
  results.push({ id, title, result: pass === null ? 'INFO' : pass ? 'PASS' : 'FAIL', note: String(note).slice(0, 400) });
  console.log(`${pass === null ? 'INFO' : pass ? 'PASS' : 'FAIL'}  [${id}] ${title}${note ? ` -- ${String(note).slice(0, 300)}` : ''}`);
}
async function step(id, title, fn) {
  try { const out = await fn(); if (out === undefined) return; if (typeof out === 'object' && out !== null && 'pass' in out) rec(id, title, out.pass, out.note); else rec(id, title, Boolean(out)); }
  catch (e) { rec(id, title, false, `EXCEPTION ${e.message}`); }
}

function eatToday() { return new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hmac = (s, p) => crypto.createHmac('sha256', s).update(p).digest('hex');

module.exports = { ADMIN_PASSWORD, STATE, http, login, q, q1, db, appConn, png, rec, step, results, eatToday, sleep, hmac, nextIp, BASE, PROJ };
