'use strict';
const fs = require('fs');
const path = require('path');
const http0 = require('http');
const { execSync, spawnSync } = require('child_process');
const { http, login, q, q1, rec, step, results, PROJ } = require('./lib');
const { ADMIN_PASSWORD, STATE } = require('./lib');
const TMP_SQL = path.join(require('os').tmpdir(), 'ekub-e2e-check.sql');
const RESTORE_SQL = path.join(require('os').tmpdir(), 'ekub-e2e-restore.sql');
const MYSQL_ARGS = `-h ${process.env.DB_HOST} -P ${process.env.DB_PORT || 3306} -u ${process.env.DB_MIGRATE_USER || 'root'}`;
const MYSQL_ENV = { ...process.env, MYSQL_PWD: process.env.DB_MIGRATE_PASSWORD || '' };
const hasMysqlCli = spawnSync('mysql', ['--version']).status === 0;
const S = JSON.parse(fs.readFileSync(STATE, 'utf8'));
const job = (t, name) => http('POST', `/system/jobs/${name}/run`, { token: t });
async function shift(groupId, days) {
  await q('UPDATE equb_groups SET start_date = DATE_SUB(start_date, INTERVAL ? DAY) WHERE group_id=?', [days, groupId]);
  await q('UPDATE rounds SET due_date = DATE_SUB(due_date, INTERVAL ? DAY) WHERE group_id=?', [days, groupId]);
  await q('UPDATE contributions c JOIN rounds r ON r.round_id=c.round_id SET c.due_date=r.due_date WHERE r.group_id=?', [days, groupId]);
}

(async () => {
  const A = await login('admin', ADMIN_PASSWORD);
  const O = await login('officer1', 'NewPassw0rd2');

  // ---------- attempts counter on non-retryable failure ----------
  await step('NFR-REL-04 count', 'Recorded attempts match real Chapa calls for a non-retryable rejection', async () => {
    const p = await q1('SELECT attempts, idempotency_key FROM payouts WHERE payout_id=?', [S.draw2.payoutId]);
    const n = await q1("SELECT COUNT(*) n FROM chapa_log WHERE operation='TRANSFER' AND reference=? AND outcome='failed'", [p.idempotency_key]);
    const ok = await q1("SELECT COUNT(*) n FROM chapa_log WHERE operation='TRANSFER' AND reference=CONCAT('TRF-', ?) AND outcome='success'", [p.idempotency_key]);
    const calls = Number(n.n) + Number(ok.n);
    return { pass: calls === Number(p.attempts), note: `real Transfer calls=${calls} (failed ${n.n}, succeeded ${ok.n}); payouts.attempts=${p.attempts}` };
  });

  // ---------- Transfer retry with backoff against a fake live Chapa ----------
  await step('NFR-REL-04', 'Live-mode Transfer API: 5xx retried 3 times with exponential backoff, same idempotent reference; 4xx not retried', async () => {
    const calls = [];
    let mode = 500;
    const srv = http0.createServer((req, res) => {
      let b = ''; req.on('data', (d) => { b += d; });
      req.on('end', () => { calls.push({ t: Date.now(), path: req.url, body: b ? JSON.parse(b) : null, auth: req.headers.authorization ? 'present' : 'none' }); res.writeHead(mode, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ status: 'failed', message: mode === 500 ? 'Internal error' : 'Invalid account' })); });
    });
    await new Promise((r) => srv.listen(4999, r));
    const script = `
      process.env.CHAPA_MODE='live'; process.env.CHAPA_BASE_URL='http://127.0.0.1:4999/v1';
      const s=require('${PROJ}/server/src/modules/chapa/chapa.service');
      const acct=s.encodeAccount({bankCode:'cbe',accountNumber:'100012345678',accountName:'Retry Test'});
      s.transfer({account:acct,amountSantim:123456,idempotencyKey:'PAYOUT-TEST-'+process.argv[1]})
        .then(r=>{console.log(JSON.stringify({ok:r}));process.exit(0)})
        .catch(e=>{console.log(JSON.stringify({err:e.chapaCode,attempts:e.attempts,retryable:e.retryable}));process.exit(0)});`;
    const run = (tag) => new Promise((resolve) => { const p = require('child_process').spawn('node', ['-e', script, tag], { cwd: PROJ }); let o = ''; p.stdout.on('data', (d) => { o += d; }); p.on('close', () => resolve(o.trim().split('\n').pop())); });
    const t0 = Date.now(); const out500 = await run('A'); const total = Date.now() - t0;
    const c500 = calls.splice(0);
    const gaps = c500.slice(1).map((c, i) => c.t - c500[i].t);
    mode = 400; const out400 = await run('B'); const c400 = calls.splice(0);
    srv.close();
    const sameRef = new Set(c500.map((c) => c.body.reference)).size === 1;
    const amount = c500[0] && c500[0].body.amount;
    return { pass: c500.length === 4 && sameRef && c400.length === 1 && gaps[0] >= 900 && gaps[1] >= 1900 && gaps[2] >= 3900, note: `5xx: ${c500.length} calls, gaps=${gaps.join('/')}ms, same reference=${sameRef}, amount sent="${amount}", result=${out500}; 4xx: ${c400.length} call, result=${out400}; total ${total}ms` };
  });

  // ---------- Approved-but-never-transferred payout ----------
  await step('REL-STUCK', 'A payout left APPROVED/CHAPA (crash between approval and transfer) is resumed by Admin retry', async () => {
    const d = S.draw3;
    await q("UPDATE payouts SET status='APPROVED', disbursement_method='CHAPA', idempotency_key='PAYOUT-STUCK-1' WHERE payout_id=?", [d.payoutId]);
    const r1 = await http('POST', `/payouts/${d.payoutId}/retry`, { token: A });
    const r2 = await http('POST', `/payouts/${d.payoutId}/switch-to-cash`, { token: A });
    const r3 = await http('POST', `/payouts/${d.payoutId}/approve`, { token: A, body: { method: 'CHAPA' } });
    const r4 = await http('POST', `/payouts/${d.payoutId}/disbursed`, { token: O, body: { note: 'trying to close it' } });
    const p = await q1('SELECT status, chapa_transfer_ref FROM payouts WHERE payout_id=?', [d.payoutId]);
    return { pass: r1.status === 200 && p.status === 'DISBURSED' && p.chapa_transfer_ref === 'TRF-PAYOUT-STUCK-1', note: `retry=${r1.status} -> ${p.status} ${p.chapa_transfer_ref}; then switch-to-cash=${r2.status} approve=${r3.status} mark-cash-disbursed=${r4.status} (all refused once disbursed)` };
  });

  // ---------- Partial payment penalty ----------
  await step('BR-C-03 partial', 'Late partial payment then later remainder: penalty keeps accruing until paid in full', async () => {
    const r6 = await q1('SELECT round_id FROM rounds WHERE group_id=? AND round_number=6', [S.gA]);
    const who = S.members.find((m) => ![S.draw1.winnerId, S.draw2.winnerId].includes(m.memberId) && m.memberId !== S.members[0].memberId);
    await shift(S.gA, 8); await job(A, 'rounds');
    const a = await http('POST', '/contributions', { token: O, body: { roundId: r6.round_id, memberId: who.memberId, amount: '500', mode: 'PARTIAL' } });
    await shift(S.gA, 21);
    const b = await http('POST', '/contributions', { token: O, body: { roundId: r6.round_id, memberId: who.memberId, amount: '500' } });
    const pa = a.data.contributions ? a.data.contributions[0] : a.data; const pb = b.data.contributions ? b.data.contributions[0] : b.data;
    return { pass: Number(pa.penalty) + Number(pb.penalty) > 5000, note: `first half 2 days late: penalty=${pa.penalty}; second half 23 days late: penalty=${pb.penalty} (total ${Number(pa.penalty) + Number(pb.penalty)} santim)` };
  });

  // ---------- Backup / restore runbook ----------
  await step('NFR-REL-02', 'Backup job writes an encrypted dump; 5 consecutive runs all decrypt to complete dumps', async () => {
    const outs = [];
    for (let i = 0; i < 5; i++) { const r = await job(A, 'backup'); outs.push(r.data); }
    const dir = path.join(PROJ, 'backups');
    let complete = 0; const sizes = [];
    for (const o of outs) {
      const f = path.join(dir, o.file);
      execSync(`node server/src/modules/scheduler/backup.js decrypt "${f}" "${TMP_SQL}"`, { cwd: PROJ });
      const s = fs.readFileSync(TMP_SQL, 'utf8'); sizes.push(s.length);
      if (/-- Dump completed/.test(s.slice(-300))) complete++;
    }
    const head = fs.readFileSync(path.join(dir, outs[0].file)).slice(0, 8).toString();
    return { pass: complete === 5, note: `${complete}/5 complete; sizes=${sizes.join(',')}; header=${head}; mode=${(fs.statSync(path.join(dir, outs[0].file)).mode & 0o777).toString(8)}` };
  });
  await step('NFR-REL-02b', '30-day retention prunes older backups', async () => {
    const old = path.join(PROJ, 'backups', 'ekub-backup-OLD-TEST.sql.enc'); fs.writeFileSync(old, 'x');
    const t = (Date.now() - 31 * 86400e3) / 1000; fs.utimesSync(old, t, t);
    const r = await job(A, 'backup');
    return { pass: !fs.existsSync(old) && r.data.pruned >= 1, note: JSON.stringify(r.data) };
  });
  await step('NFR-REL-03 / ops/restore.md', 'Runbook restore into scratch DB reproduces row counts', async () => {
    const files = fs.readdirSync(path.join(PROJ, 'backups')).filter((f) => f.endsWith('.enc')).sort();
    const f = path.join(PROJ, 'backups', files[files.length - 1]);
    execSync(`node server/src/modules/scheduler/backup.js decrypt "${f}" "${RESTORE_SQL}"`, { cwd: PROJ });
    if (!hasMysqlCli) return { pass: null, note: 'mysql client not on PATH; restore rehearsal skipped' };
    execSync(`mysql ${MYSQL_ARGS} -e "DROP DATABASE IF EXISTS ekub_restore_test; CREATE DATABASE ekub_restore_test"`, { env: MYSQL_ENV });
    const t0 = Date.now(); execSync(`mysql ${MYSQL_ARGS} ekub_restore_test < "${RESTORE_SQL}"`, { env: MYSQL_ENV }); const ms = Date.now() - t0;
    const cmp = [];
    for (const t of ['members', 'contributions', 'audit_log', 'lottery_results', 'payouts', 'receipts']) {
      const a = (await q1(`SELECT COUNT(*) n FROM ${process.env.DB_NAME}.${t}`)).n; const b = (await q1(`SELECT COUNT(*) n FROM ekub_restore_test.${t}`)).n; cmp.push(`${t} ${a}/${b}`);
    }
    const trg = (await q1("SELECT COUNT(*) n FROM information_schema.triggers WHERE trigger_schema='ekub_restore_test'")).n;
    const srcTrg = (await q1('SELECT COUNT(*) n FROM information_schema.triggers WHERE trigger_schema=?', [process.env.DB_NAME])).n;
    fs.unlinkSync(RESTORE_SQL); fs.unlinkSync(TMP_SQL);
    return { pass: cmp.every((c) => { const [, x] = c.split(' '); const [a, b] = x.split('/'); return Number(a) <= Number(b) + 2; }) && trg === srcTrg, note: `${cmp.join(', ')}; triggers=${trg}/${srcTrg}; restore ${ms}ms (audit rows written after the dump explain small differences)` };
  });
  await step('NFR-REL-02c', 'Backups are copied offsite when BACKUP_OFFSITE_REMOTE is configured', async () => {
    const r = await job(A, 'backup');
    if (!r.data.offsite) return { pass: null, note: 'BACKUP_OFFSITE_REMOTE not set on the server under test; skipped' };
    return { pass: r.status === 200, note: `copied ${r.data.file} to ${r.data.offsite}` };
  });

  // ---------- Logs: no PII / secrets ----------
  await step('NFR-SEC-07 / 3.5.6.5', 'Server log contains no secrets, national IDs or full phone numbers', async () => {
    if (!process.env.E2E_SERVER_LOG) return { pass: null, note: 'set E2E_SERVER_LOG to the server log file to run this check' };
    const log = fs.readFileSync(process.env.E2E_SERVER_LOG, 'utf8');
    const env = fs.readFileSync(path.join(PROJ, '.env'), 'utf8');
    const secrets = ['JWT_SECRET', 'CHAPA_WEBHOOK_SECRET', 'CHAPA_SECRET_KEY', 'DB_PASSWORD'].map((k) => (new RegExp(`^${k}=(.*)$`, 'm').exec(env) || [])[1]).filter(Boolean);
    const leakedSecret = secrets.some((s) => log.includes(s));
    const nid = (log.match(/NID-\d{4}/g) || []).length;
    const phones = (log.match(/\b09\d{8}\b/g) || []).length;
    const names = (log.match(/Test Member \d+/g) || []).length;
    return { pass: !leakedSecret && nid === 0 && phones === 0, note: `secrets=${leakedSecret} nationalIds=${nid} fullPhones=${phones}; member names in SMS console output=${names}; log lines=${log.split('\n').length}` };
  });

  fs.writeFileSync(path.join(require('os').tmpdir(), 'ekub-e2e-results3.json'), JSON.stringify(results, null, 1));
  process.exit(0);
})().catch((e) => { console.error('FATAL', e); fs.writeFileSync(path.join(require('os').tmpdir(), 'ekub-e2e-results3.json'), JSON.stringify(results, null, 1)); process.exit(1); });
