'use strict';
/**
 * Member photo and ID-document photo storage (change request 2026-12).
 * Accepts a base64 JPEG or PNG data URL (the browser downsizes images before upload),
 * checks the file signature, and stores it as a read-only, content-addressed file under
 * storage/photos. Files are served only through authenticated endpoints.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config/env');
const { ValidationError } = require('./errors');

const MAX_BYTES = 3 * 1024 * 1024;
const TYPES = {
  jpeg: { ext: 'jpg', magic: Buffer.from([0xff, 0xd8, 0xff]), mime: 'image/jpeg' },
  png: { ext: 'png', magic: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), mime: 'image/png' },
};
const REF = /^(photo|idphoto)-\d+-[a-f0-9]{16}\.(jpg|png)$/;

function store(dataUrl, prefix, field) {
  const fieldErr = (msg) => new ValidationError(msg, { fields: { [field]: msg } });
  const m = /^data:image\/(jpeg|png);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) throw fieldErr('Upload a JPG or PNG photo.');
  const type = TYPES[m[1]];
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > MAX_BYTES) throw fieldErr('The photo is too large. Use a photo under 3 MB.');
  if (buf.length < 1024 || !buf.subarray(0, type.magic.length).equals(type.magic)) throw fieldErr('The file is not a valid JPG or PNG photo.');
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  const name = `${prefix}-${Date.now()}-${sha.slice(0, 16)}.${type.ext}`;
  const dir = config().paths.photos;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), buf, { mode: 0o444, flag: 'wx' });
  return name;
}

function resolve(ref) {
  if (!REF.test(String(ref || ''))) return null;
  const file = path.join(config().paths.photos, ref);
  return fs.existsSync(file) ? file : null;
}

const mimeOf = (ref) => (String(ref).endsWith('.png') ? 'image/png' : 'image/jpeg');

function discard(ref) {
  const file = resolve(ref);
  if (file) { try { fs.chmodSync(file, 0o644); fs.unlinkSync(file); } catch (_) { /* ignore */ } }
}

/** Express helper: stream a stored photo or 404. */
function send(res, ref) {
  const file = resolve(ref);
  if (!file) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'No photo on file.' } });
  res.set('Cache-Control', 'private, no-store');
  res.type(mimeOf(ref));
  return res.sendFile(file);
}

module.exports = { store, resolve, discard, send };
