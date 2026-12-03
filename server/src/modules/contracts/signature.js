'use strict';
/**
 * Signature Pad server side (Table 3.6): accepts a base64-encoded PNG emitted
 * by the canvas signature pad, rejects empty canvases (UC-02 A3), and stores
 * the image as an immutable, content-addressed asset.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const config = require('../../config/env');
const { ValidationError } = require('../../core/errors');

const MAX_BYTES = 400 * 1024;
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function decodeDataUrl(dataUrl) {
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) throw new ValidationError('The signature must be a PNG image from the signature pad.', { fields: { signature: 'A valid signature is required.' } });
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length > MAX_BYTES) throw new ValidationError('The signature image is too large.');
  if (!buf.subarray(0, 8).equals(PNG_SIG)) throw new ValidationError('The signature is not a valid PNG image.');
  return buf;
}

// Bytes per pixel for the 8-bit, non-paletted PNG layouts we can inspect.
const BPP = { 0: 1, 2: 3, 4: 2, 6: 4 }; // greyscale, RGB, greyscale+alpha, RGBA

/**
 * Returns true if the PNG contains at least one visible, non-white pixel (UC-02 A3).
 * Layouts that cannot be inspected (palette, 16-bit, interlaced) are rejected instead of
 * being accepted unchecked; the canvas pad always produces 8-bit, non-interlaced RGBA.
 */
function hasInk(buf) {
  let offset = 8; let width = 0; let height = 0; let colorType = 0; let bitDepth = 8; let interlace = 0;
  const idat = [];
  while (offset < buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const data = buf.subarray(offset + 8, offset + 8 + len);
    if (type === 'IHDR') { width = data.readUInt32BE(0); height = data.readUInt32BE(4); bitDepth = data[8]; colorType = data[9]; interlace = data[12]; }
    if (type === 'IDAT') idat.push(data);
    if (type === 'IEND') break;
    offset += 12 + len;
  }
  if (!width || !height || bitDepth !== 8 || !BPP[colorType] || interlace !== 0 || width * height > 4_000_000) {
    throw new ValidationError('The signature must be a PNG image from the signature pad.', { fields: { signature: 'A valid signature is required.' } });
  }
  let raw;
  try { raw = zlib.inflateSync(Buffer.concat(idat)); } catch (_) {
    throw new ValidationError('The signature is not a valid PNG image.', { fields: { signature: 'A valid signature is required.' } });
  }
  const bpp = BPP[colorType];
  if (raw.length < height * (width * bpp + 1)) throw new ValidationError('The signature is not a valid PNG image.', { fields: { signature: 'A valid signature is required.' } });
  const stride = width * bpp;
  // Undo PNG filters row by row, then look for any pixel that is not fully transparent / pure white.
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const start = y * (stride + 1);
    const filter = raw[start];
    const row = Buffer.from(raw.subarray(start + 1, start + 1 + stride));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? row[i - bpp] : 0; const b = prev[i]; const c = i >= bpp ? prev[i - bpp] : 0;
      let v = row[i];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += Math.floor((a + b) / 2);
      else if (filter === 4) { const p = a + b - c; const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c); v += (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c); }
      row[i] = v & 0xff;
    }
    for (let x = 0; x < width; x++) {
      const px = x * bpp;
      const grey = colorType === 0 || colorType === 4;
      const alpha = colorType === 6 ? row[px + 3] : colorType === 4 ? row[px + 1] : 255;
      const white = grey ? row[px] > 245 : (row[px] > 245 && row[px + 1] > 245 && row[px + 2] > 245);
      if (alpha > 32 && !white) return true;
    }
    prev = row;
  }
  return false;
}

/** Persists the signature PNG; returns { ref, sha256 }. Files are written read-only. */
function store(dataUrl, prefix) {
  const buf = decodeDataUrl(dataUrl);
  if (!hasInk(buf)) throw new ValidationError('The signature pad is empty. Please sign before submitting.', { fields: { signature: 'A valid signature is required.' } });
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  const name = `${prefix}-${Date.now()}-${sha256.slice(0, 16)}.png`;
  const dir = config().paths.signatures;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), buf, { mode: 0o444, flag: 'wx' });
  return { ref: name, sha256 };
}

function resolve(ref) {
  if (!/^[a-z]+-\d+-[a-f0-9]{16}\.png$/.test(String(ref || ''))) return null;
  const file = path.join(config().paths.signatures, ref);
  return fs.existsSync(file) ? file : null;
}

/** Removes a file written by a transaction that later rolled back (never a committed asset). */
function discard(ref) {
  const file = resolve(ref);
  if (file) { try { fs.chmodSync(file, 0o644); fs.unlinkSync(file); } catch (_) { /* ignore */ } }
}

module.exports = { store, resolve, discard, hasInk, decodeDataUrl };
