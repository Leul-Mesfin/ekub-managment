'use strict';
/**
 * Nightly backup worker (Section 3.5.4.5): mysqldump --single-transaction,
 * encrypted (gpg when BACKUP_GPG_RECIPIENT is set, otherwise AES-256-GCM with
 * BACKUP_ENCRYPTION_KEY), written to BACKUP_DIR, copied offsite with rclone when
 * BACKUP_OFFSITE_REMOTE is set (NFR-REL-02), 30-day rolling retention in both places.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const config = require('../../config/env');

function runDump(outFile) {
  const c = config();
  const user = c.db.migrateUser || c.db.user;
  const password = c.db.migrateUser ? c.db.migratePassword : c.db.password;
  return new Promise((resolve, reject) => {
    const args = ['--single-transaction', '--routines', '--triggers', '-h', c.db.host, '-P', String(c.db.port), '-u', user, c.db.name];
    const env = { ...process.env, MYSQL_PWD: password };
    const proc = spawn(c.backup.mysqldumpPath, args, { env });
    const out = fs.createWriteStream(outFile, { mode: 0o600 }); // plaintext dump: owner-only while it exists
    proc.stdout.pipe(out);
    let err = '';
    let exitCode = null;
    let flushed = false;
    // Resolve only when mysqldump has exited AND the file is fully flushed, so encryption never reads a partial dump.
    const settle = () => {
      if (exitCode === null || !flushed) return;
      if (exitCode === 0) resolve(); else reject(new Error(`mysqldump exited with ${exitCode}: ${err.slice(0, 300)}`));
    };
    proc.stderr.on('data', (d) => { err += d.toString(); });
    proc.on('error', reject);
    out.on('error', reject);
    out.on('finish', () => { flushed = true; settle(); });
    proc.on('close', (code) => { exitCode = code; settle(); });
  });
}

function encryptAes(inFile, outFile, keyHex) {
  const key = crypto.createHash('sha256').update(keyHex).digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(fs.readFileSync(inFile)), cipher.final()]);
  fs.writeFileSync(outFile, Buffer.concat([Buffer.from('EKUBAES1'), iv, cipher.getAuthTag(), data]), { mode: 0o600 });
}

function encryptGpg(inFile, outFile, recipient) {
  return new Promise((resolve, reject) => {
    const proc = spawn('gpg', ['--batch', '--yes', '--trust-model', 'always', '-r', recipient, '-o', outFile, '-e', inFile]);
    proc.on('error', reject);
    proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`gpg exited with ${code}`))));
  });
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, args);
    let err = '';
    proc.stderr.on('data', (d) => { err += d.toString(); });
    proc.on('error', reject);
    proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${path.basename(cmd)} exited with ${code}: ${err.slice(0, 300)}`))));
  });
}

/** NFR-REL-02 / Section 3.5.4.5: copy the encrypted file to the offsite remote and apply retention there. */
async function copyOffsite(file, c) {
  const remote = c.offsiteRemote.replace(/\/$/, '');
  await run(c.rclonePath, ['copyto', file, `${remote}/${path.basename(file)}`]);
  await run(c.rclonePath, ['delete', remote, '--min-age', `${c.retentionDays}d`, '--include', 'ekub-backup-*']);
  return remote;
}

function prune(dir, days) {
  const cutoff = Date.now() - days * 86400000;
  let removed = 0;
  for (const f of fs.readdirSync(dir)) {
    if (!/^ekub-backup-.*\.(gpg|enc)$/.test(f)) continue;
    const full = path.join(dir, f);
    if (fs.statSync(full).mtimeMs < cutoff) { fs.unlinkSync(full); removed++; }
  }
  return removed;
}

async function runBackup() {
  const c = config().backup;
  fs.mkdirSync(c.dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const plain = path.join(c.dir, `.tmp-${stamp}.sql`);
  let target;
  try {
    await runDump(plain);
    if (c.gpgRecipient) {
      target = path.join(c.dir, `ekub-backup-${stamp}.sql.gpg`);
      await encryptGpg(plain, target, c.gpgRecipient);
    } else {
      if (!c.encryptionKey) throw new Error('No backup encryption configured (set BACKUP_GPG_RECIPIENT or BACKUP_ENCRYPTION_KEY).');
      target = path.join(c.dir, `ekub-backup-${stamp}.sql.enc`);
      encryptAes(plain, target, c.encryptionKey);
    }
  } finally {
    if (fs.existsSync(plain)) fs.unlinkSync(plain);
  }
  const removed = prune(c.dir, c.retentionDays);
  const result = { file: path.basename(target), bytes: fs.statSync(target).size, pruned: removed, offsite: null };
  if (c.offsiteRemote) result.offsite = await copyOffsite(target, c); // a failure fails the job (and is audit-logged)
  return result;
}

/** Decrypts an AES backup for restore (see ops/restore.md). */
function decryptAes(inFile, outFile, keyHex) {
  const buf = fs.readFileSync(inFile);
  if (buf.subarray(0, 8).toString() !== 'EKUBAES1') throw new Error('Not an Ekub AES backup file.');
  const key = crypto.createHash('sha256').update(keyHex).digest();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(8, 20));
  decipher.setAuthTag(buf.subarray(20, 36));
  fs.writeFileSync(outFile, Buffer.concat([decipher.update(buf.subarray(36)), decipher.final()]));
}

module.exports = { runBackup, decryptAes };

if (require.main === module && process.argv[2] === 'decrypt') {
  decryptAes(process.argv[3], process.argv[4], config().backup.encryptionKey);
  console.log(`Decrypted to ${process.argv[4]}`);
}
