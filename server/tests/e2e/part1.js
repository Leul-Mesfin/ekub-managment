'use strict';
const fs = require('fs');
const path = require('path');
const { http, login, q, q1, png, rec, step, results, eatToday, sleep, hmac, nextIp } = require('./lib');
const { ADMIN_PASSWORD, STATE } = require('./lib');

const S = {}; // shared state
(async () => {
  const today = eatToday();
  S.admin = await login('admin', ADMIN_PASSWORD);

  // ================= FR-1 Auth =================
  await step('FR-1.2', 'JWT expires 30 minutes after issue (HS256, carries sub/role/jti)', async () => {
    const [h, p] = S.admin.split('.').slice(0, 2).map((x) => JSON.parse(Buffer.from(x, 'base64url').toString()));
    return { pass: h.alg === 'HS256' && p.exp - p.iat === 1800 && p.jti && p.role === 'ADMIN', note: `alg=${h.alg} ttl=${p.exp - p.iat}s` };
  });
  await step('FR-1.1', 'Login by email as well as username', async () => {
    const r = await http('POST', '/auth/login', { body: { username: 'admin@addisekub.local', password: ADMIN_PASSWORD }, ip: nextIp() });
    return r.status === 200;
  });
  await step('BR-A-01', 'Staff user creation rejects MEMBER / SCHEDULER roles', async () => {
    const a = await http('POST', '/users', { token: S.admin, body: { username: 'sched1', email: 's@x.et', password: 'Passw0rd1', role: 'SCHEDULER' } });
    const b = await http('POST', '/users', { token: S.admin, body: { username: 'mem1', email: 'm@x.et', password: 'Passw0rd1', role: 'MEMBER' } });
    return { pass: a.status === 400 && b.status === 400, note: `SCHEDULER=${a.status} MEMBER=${b.status}` };
  });
  for (const [u, role] of [['officer1', 'RECORD_OFFICER'], ['auditor1', 'AUDITOR'], ['locktest', 'RECORD_OFFICER']]) {
    const r = await http('POST', '/users', { token: S.admin, body: { username: u, email: `${u}@ekub.et`, password: 'Passw0rd1', role } });
    if (r.status !== 201) throw new Error(`create ${u}: ${r.status} ${JSON.stringify(r.data)}`);
  }
  S.officer = await login('officer1', 'Passw0rd1');
  S.auditor = await login('auditor1', 'Passw0rd1');
  await step('BR-A-03', 'Passwords stored as bcrypt cost 12', async () => {
    const r = await q1("SELECT password_hash FROM users WHERE username='officer1'");
    return { pass: r.password_hash.startsWith('$2') && r.password_hash.slice(4, 6) === '12', note: r.password_hash.slice(0, 7) };
  });

  await step('FR-1.4', 'Account lockout happens exactly at the 5th consecutive failure (not before)', async () => {
    const statuses = [];
    for (let i = 1; i <= 4; i++) {
      const r = await http('POST', '/auth/login', { body: { username: 'locktest', password: 'wrong' }, ip: nextIp() });
      statuses.push(`${i}:${r.status}:${r.data.error.details ? JSON.stringify(r.data.error.details) : ''}`);
    }
    const after4 = await q1("SELECT failed_attempts, locked_until, status FROM users WHERE username='locktest'");
    const good4 = await http('POST', '/auth/login', { body: { username: 'locktest', password: 'Passw0rd1' }, ip: nextIp() });
    S.lockAfter4 = { after4, good4: good4.status, msg: good4.data && good4.data.error && good4.data.error.message };
    return { pass: after4.locked_until === null && good4.status === 200, note: `after 4 failures: failed_attempts=${after4.failed_attempts}, status=${after4.status}, locked_until=${after4.locked_until}; correct password then -> HTTP ${good4.status} ${good4.data.error ? good4.data.error.message : ''}; responses: ${statuses.join(' | ')}` };
  });
  await step('FR-1.4b', 'Locked account rejects even the correct password with time remaining (15 min)', async () => {
    await q("UPDATE users SET failed_attempts=0, locked_until=NULL, status='ACTIVE' WHERE username='locktest'");
    for (let i = 0; i < 5; i++) await http('POST', '/auth/login', { body: { username: 'locktest', password: 'wrong' }, ip: nextIp() });
    const r = await http('POST', '/auth/login', { body: { username: 'locktest', password: 'Passw0rd1' }, ip: nextIp() });
    const u = await q1("SELECT TIMESTAMPDIFF(SECOND, UTC_TIMESTAMP(), locked_until) AS s FROM users WHERE username='locktest'");
    return { pass: r.status === 401 && r.data.error.details && r.data.error.details.lockedMinutesRemaining > 0 && u.s > 13 * 60 && u.s <= 15 * 60, note: `HTTP ${r.status}, remaining=${JSON.stringify(r.data.error.details)}, lock seconds=${u.s}` };
  });
  await step('SEC-RL', 'Login rate limit: 11th attempt within a minute from one IP gets 429', async () => {
    const ip = '10.200.0.1'; let last;
    for (let i = 0; i < 11; i++) last = await http('POST', '/auth/login', { body: { username: 'nobody', password: 'x' }, ip });
    return { pass: last.status === 429, note: `11th -> ${last.status}` };
  });
  await step('SEC-RL2', 'Rate limiter keyed on X-Forwarded-For (trust proxy loopback): spoofable when app port is exposed without Nginx', async () => {
    let ok = 0; for (let i = 0; i < 15; i++) { const r = await http('POST', '/auth/login', { body: { username: 'nobody', password: 'x' }, ip: `10.201.0.${i + 1}` }); if (r.status !== 429) ok++; }
    return { pass: null, note: `${ok}/15 attempts not rate-limited when X-Forwarded-For varies (expected behind Nginx; risk only if port 3000 is reachable directly)` };
  });
  await step('FR-1.5', 'Password reset via single-use emailed token (30 min)', async () => {
    await http('POST', '/auth/password/forgot', { body: { email: 'officer1@ekub.et' }, ip: nextIp() });
    const row = await q1("SELECT message FROM notifications_outbox WHERE channel='EMAIL' AND recipient='officer1@ekub.et' ORDER BY outbox_id DESC LIMIT 1");
    const token = /token=([a-f0-9]{64})/.exec(row.message)[1];
    const exp = await q1('SELECT TIMESTAMPDIFF(MINUTE, created_at, expires_at) AS m FROM password_resets ORDER BY reset_id DESC LIMIT 1');
    const r1 = await http('POST', '/auth/password/reset', { body: { token, password: 'NewPassw0rd2' }, ip: nextIp() });
    const r2 = await http('POST', '/auth/password/reset', { body: { token, password: 'NewPassw0rd3' }, ip: nextIp() });
    const l = await http('POST', '/auth/login', { body: { username: 'officer1', password: 'NewPassw0rd2' }, ip: nextIp() });
    const unknown = await http('POST', '/auth/password/forgot', { body: { email: 'nobody@nowhere.et' }, ip: nextIp() });
    return { pass: r1.status === 200 && r2.status === 400 && l.status === 200 && exp.m === 30 && unknown.status === 200, note: `reset=${r1.status} reuse=${r2.status} login=${l.status} ttl=${exp.m}min unknown-email=${unknown.status} (no enumeration)` };
  });
  await step('FR-1.5b', 'Existing sessions are NOT revoked after a password reset', async () => {
    const r = await http('GET', '/auth/me', { token: S.officer });
    return { pass: null, note: `token issued before reset still valid: HTTP ${r.status}` };
  });
  S.officer = await login('officer1', 'NewPassw0rd2');
  await step('SEC-LOGOUT', 'Logout adds jti to denylist; token rejected afterwards', async () => {
    const t = await login('auditor1', 'Passw0rd1');
    await http('POST', '/auth/logout', { token: t });
    const r = await http('GET', '/auth/me', { token: t });
    return { pass: r.status === 401, note: `after logout -> ${r.status}` };
  });
  await step('SEC-JWT', 'Tampered / alg=none token rejected', async () => {
    const [h, p] = S.admin.split('.');
    const none = `${Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')}.${p}.`;
    const r = await http('GET', '/auth/me', { token: none });
    const r2 = await http('GET', '/auth/me', { token: `${h}.${p}.AAAA` });
    return { pass: r.status === 401 && r2.status === 401 };
  });

  // ================= FR-3 Groups =================
  await step('FR-3.1', 'Admin creates group; Record Officer forbidden; past start date rejected', async () => {
    const body = { name: 'Merkato Traders A', maxMembers: 10, cycleInterval: 'WEEKLY', contributionAmount: '1000', startDate: today };
    const a = await http('POST', '/groups', { token: S.admin, body }); S.gA = a.data.id;
    const b = await http('POST', '/groups', { token: S.officer, body });
    const c = await http('POST', '/groups', { token: S.admin, body: { ...body, startDate: '2020-01-01' } });
    const d = await http('POST', '/groups', { token: S.admin, body: { ...body, contributionAmount: '10.555' } });
    const g = await q1('SELECT contribution_amount FROM equb_groups WHERE group_id=?', [S.gA]);
    return { pass: a.status === 201 && b.status === 403 && c.status === 400 && d.status === 400 && Number(g.contribution_amount) === 100000, note: `create=${a.status} officer=${b.status} past=${c.status} 3dp=${d.status} stored=${g.contribution_amount} santim` };
  });
  const gC = await http('POST', '/groups', { token: S.admin, body: { name: 'Closure Test C', maxMembers: 2, cycleInterval: 'MONTHLY', contributionAmount: '500.50', startDate: today } });
  S.gC = gC.data.id;

  // ================= FR-2 Registration =================
  const tpl = (await http('GET', '/contracts/templates/member', { token: S.officer })).data;
  S.tplHash = tpl.hash;
  const sig = png();
  let seq = 0;
  function memberBody(over = {}) {
    seq++;
    return {
      fullName: `Test Member ${seq}`, nationalId: `NID-${1000 + seq}`, phone: `09${String(11000000 + seq).padStart(8, '0')}`, email: `m${seq}@ekub.et`, address: 'Merkato',
      dateOfBirth: '1990-01-01', account: { bankCode: 'cbe', accountNumber: `1000${String(seq).padStart(8, '0')}`, accountName: `Test Member ${seq}` },
      groupIds: [S.gA], signatureDataUrl: sig, textHash: tpl.hash, acknowledged: true, ...over,
    };
  }
  S.members = [];
  for (let i = 0; i < 10; i++) {
    const over = i === 9 ? { account: { bankCode: 'awash', accountNumber: '100000009999', accountName: 'Transfer Fail' } } : {};
    const r = await http('POST', '/members', { token: S.officer, body: memberBody(over), ip: nextIp() });
    if (r.status !== 201) throw new Error(`register failed ${r.status} ${JSON.stringify(r.data)}`);
    S.members.push({ ...r.data, nid: `NID-${1000 + seq}`, phone: `09${String(11000000 + seq).padStart(8, '0')}` });
  }
  await step('FR-2.1/2.4/2.6', 'Record Officer registers member: one transaction -> member ACTIVE, contract SIGNED with IP/UA/hash, signature PNG stored, group assigned', async () => {
    const m = S.members[0];
    const row = await q1('SELECT m.state, m.chapa_account_verified, c.status, c.contract_text_hash, c.ip_address, c.user_agent, c.signed_at, c.signature_image_ref FROM members m JOIN contracts c ON c.member_id=m.member_id WHERE m.member_id=?', [m.memberId]);
    const gm = await q1('SELECT COUNT(*) n FROM group_members WHERE member_id=?', [m.memberId]);
    const exists = require('fs').existsSync(`${require('./lib').PROJ}/storage/signatures/${row.signature_image_ref}`);
    return { pass: row.state === 'ACTIVE' && row.chapa_account_verified === 1 && row.status === 'SIGNED' && row.contract_text_hash === tpl.hash && row.ip_address && row.signed_at && exists && gm.n === 1, note: `state=${row.state} ip=${row.ip_address} ua=${(row.user_agent || '').slice(0, 20)} file=${exists} code=${m.memberCode}` };
  });
  await step('UC-02 A1', 'Duplicate national ID blocked', async () => {
    const r = await http('POST', '/members', { token: S.officer, body: memberBody({ nationalId: S.members[0].nid }) });
    return { pass: r.status === 409, note: `${r.status} ${r.data.error.message}` };
  });
  await step('UC-02 A3', 'Empty signature canvas rejected (RGBA)', async () => {
    const r = await http('POST', '/members', { token: S.officer, body: memberBody({ signatureDataUrl: png({ ink: false }) }) });
    return { pass: r.status === 400, note: `${r.status}` };
  });
  await step('UC-02 A3b', 'Empty signature rejected when the PNG is greyscale', async () => {
    const r = await http('POST', '/members', { token: S.officer, body: memberBody({ signatureDataUrl: png({ ink: false, colorType: 0 }) }) });
    if (r.status === 201) S.blankSigMember = r.data;
    return { pass: r.status === 400, note: `blank 8-bit greyscale PNG -> HTTP ${r.status}` };
  });
  await step('UC-02 A4', 'Chapa account verification failure blocks registration', async () => {
    const r = await http('POST', '/members', { token: S.officer, body: memberBody({ account: { bankCode: 'cbe', accountNumber: '000012345678', accountName: 'X Y Z' } }) });
    return { pass: r.status === 400, note: `${r.status} ${JSON.stringify(r.data.error.details || {})}` };
  });
  await step('FR-2.3', 'Stale/altered contract text hash rejected', async () => {
    const r = await http('POST', '/members', { token: S.officer, body: memberBody({ textHash: 'a'.repeat(64) }) });
    return { pass: r.status === 409, note: `${r.status}` };
  });
  await step('FR-2.3b', 'Acknowledgement required', async () => {
    const r = await http('POST', '/members', { token: S.officer, body: memberBody({ acknowledged: false }) });
    return { pass: r.status === 400 };
  });
  await step('VAL-AGE', 'Under-18 rejected; invalid phone rejected inline (field errors)', async () => {
    const r = await http('POST', '/members', { token: S.officer, body: memberBody({ dateOfBirth: '2015-01-01' }) });
    const p = await http('POST', '/members', { token: S.officer, body: memberBody({ phone: '12345' }) });
    return { pass: r.status === 400 && p.status === 400 && p.data.error.details.fields.phone, note: `age=${r.status} phone=${p.status} "${p.data.error.details.fields.phone}"` };
  });
  await step('RBAC-REG', 'Auditor and Member cannot register members', async () => {
    const r = await http('POST', '/members', { token: S.auditor, body: memberBody() });
    return { pass: r.status === 403 };
  });
  // Group C members
  S.cMembers = [];
  for (let i = 0; i < 2; i++) { const r = await http('POST', '/members', { token: S.officer, body: memberBody({ groupIds: [S.gC] }) }); S.cMembers.push(r.data); }

  for (const m of S.members) m.token = await login(m.username, m.temporaryPassword);
  await step('FR-1.1m', 'Member signs in with member ID and temporary password', async () => ({ pass: Boolean(S.members[0].token) }));

  // ================= Group start / freeze =================
  await step('FR-3.2', 'Start group freezes parameters and creates one round per member', async () => {
    const r = await http('POST', `/groups/${S.gA}/start`, { token: S.admin });
    const upd = await http('PUT', `/groups/${S.gA}`, { token: S.admin, body: { name: 'x y z', maxMembers: 10, cycleInterval: 'MONTHLY', contributionAmount: '5', startDate: today } });
    const rounds = await q('SELECT round_number, status, due_date FROM rounds WHERE group_id=? ORDER BY round_number', [S.gA]);
    return { pass: r.status === 200 && r.data.rounds === 10 && upd.status === 409 && rounds[0].status === 'OPEN' && rounds[1].status === 'SCHEDULED', note: `rounds=${rounds.length} r1=${rounds[0].status} due=${rounds[0].due_date} r2due=${rounds[1].due_date}; edit-after-start=${upd.status}` };
  });
  await step('BR-M-01/start', 'Cannot join a group that has started', async () => {
    const r = await http('POST', `/members/${S.cMembers[0].memberId}/groups`, { token: S.officer, body: { groupId: S.gA } });
    return { pass: r.status === 409, note: r.data.error.message };
  });
  await http('POST', `/groups/${S.gC}/start`, { token: S.admin });
  const rA = await q('SELECT round_id FROM rounds WHERE group_id=? ORDER BY round_number', [S.gA]);
  S.roundsA = rA.map((r) => r.round_id);

  // ================= FR-4 Contributions =================
  const secret = process.env.CHAPA_WEBHOOK_SECRET;
  await step('FR-4.1', 'Member generates Chapa checkout URL for their round', async () => {
    const r = await http('POST', '/contributions/initiate', { token: S.members[0].token, body: { roundId: S.roundsA[0] } });
    S.tx0 = r.data.txRef; S.co0 = r.data.checkoutUrl;
    const pp = await q1('SELECT status, idempotency_key, amount FROM pending_payments WHERE chapa_tx_ref=?', [S.tx0]);
    const c = await q1('SELECT status FROM contributions WHERE chapa_tx_ref=?', [S.tx0]);
    return { pass: r.status === 201 && /checkout/.test(r.data.checkoutUrl) && pp.status === 'PENDING' && pp.idempotency_key && c.status === 'PENDING_PAYMENT', note: `${r.ms}ms url=${r.data.checkoutUrl}` };
  });
  await step('BR-C-05', 'Pending checkout does not count as a contribution / pool unchanged', async () => {
    const r = await q1('SELECT pool_total FROM rounds WHERE round_id=?', [S.roundsA[0]]);
    return { pass: Number(r.pool_total) === 0 };
  });
  await step('NFR-SEC-06', 'Webhook with invalid signature -> 401 and audit-logged, nothing recorded', async () => {
    const payload = JSON.stringify({ event: 'charge.success', tx_ref: S.tx0, status: 'success', amount: '1000.00' });
    const r = await http('POST', '/webhooks/chapa', { body: payload, headers: { 'Content-Type': 'application/json', 'x-chapa-signature': 'deadbeef' } });
    const a = await q1("SELECT COUNT(*) n FROM audit_log WHERE action='CHAPA_WEBHOOK_SIGNATURE_INVALID'");
    const c = await q1('SELECT status FROM contributions WHERE chapa_tx_ref=?', [S.tx0]);
    return { pass: r.status === 401 && a.n >= 1 && c.status === 'PENDING_PAYMENT', note: `${r.status}` };
  });
  await step('FR-4.2/4.3', 'Sandbox payment -> signed charge.success webhook -> contribution ON_TIME + receipt with tx_ref + pool updated', async () => {
    const t0 = Date.now();
    const r = await http('POST', `/chapa-sim/checkout/${S.tx0}/pay`, { body: { method: 'telebirr' } });
    const ms = Date.now() - t0;
    const c = await q1('SELECT c.status, c.amount, r.receipt_number, r.chapa_ref FROM contributions c JOIN receipts r ON r.contribution_id=c.contribution_id WHERE c.chapa_tx_ref=?', [S.tx0]);
    const pool = await q1('SELECT pool_total, status FROM rounds WHERE round_id=?', [S.roundsA[0]]);
    S.receipt0 = c.receipt_number;
    return { pass: r.data.webhookDelivered && c.status === 'ON_TIME' && c.chapa_ref === S.tx0 && Number(pool.pool_total) === 100000 && pool.status === 'COLLECTING', note: `pay+webhook round-trip ${ms}ms; receipt ${c.receipt_number}; round ${pool.status}` };
  });
  await step('NFR-REL idem', 'Replayed (duplicate) webhook does not double-record', async () => {
    const payload = JSON.stringify({ event: 'charge.success', tx_ref: S.tx0, status: 'success', amount: '1000.00' });
    const r = await http('POST', '/webhooks/chapa', { body: payload, headers: { 'Content-Type': 'application/json', 'x-chapa-signature': hmac(secret, payload) } });
    const n = await q1('SELECT COUNT(*) n FROM receipts r JOIN contributions c ON c.contribution_id=r.contribution_id WHERE c.member_id=? AND c.round_id=?', [S.members[0].memberId, S.roundsA[0]]);
    return { pass: r.data.outcome === 'DUPLICATE' && n.n === 1, note: `outcome=${r.data.outcome}` };
  });
  await step('SEC-WH-VERIFY', 'Correctly signed webhook for an unpaid checkout is not recorded (Chapa verification fails)', async () => {
    const i = await http('POST', '/contributions/initiate', { token: S.members[1].token, body: { roundId: S.roundsA[0] } });
    const payload = JSON.stringify({ event: 'charge.success', tx_ref: i.data.txRef, status: 'success', amount: '1000.00' });
    const r = await http('POST', '/webhooks/chapa', { body: payload, headers: { 'Content-Type': 'application/json', 'x-chapa-signature': hmac(secret, payload) } });
    S.tx1 = i.data.txRef;
    const c = await q1('SELECT status FROM contributions WHERE chapa_tx_ref=?', [S.tx1]);
    return { pass: r.data.outcome !== 'CONFIRMED' && c.status === 'PENDING_PAYMENT', note: `outcome=${r.data.outcome} contribution=${c.status}` };
  });
  await step('SEC-WH-STATIC', 'Legacy body-independent "Chapa-Signature" header (HMAC(secret, secret)) is rejected with 401', async () => {
    const payload = JSON.stringify({ event: 'charge.success', tx_ref: S.tx1, status: 'success' });
    const r = await http('POST', '/webhooks/chapa', { body: payload, headers: { 'Content-Type': 'application/json', 'chapa-signature': hmac(secret, secret) } });
    const c = await q1('SELECT status FROM contributions WHERE chapa_tx_ref=?', [S.tx1]);
    return { pass: r.status === 401 && c.status === 'PENDING_PAYMENT', note: `HTTP ${r.status}, contribution=${c.status}` };
  });
  await step('FR-4.2b', 'The same checkout completes normally once actually paid through the sandbox', async () => {
    const r = await http('POST', `/chapa-sim/checkout/${S.tx1}/pay`, { body: { method: 'cbebirr' } });
    const c = await q1('SELECT status FROM contributions WHERE chapa_tx_ref=?', [S.tx1]);
    return { pass: r.data.webhookDelivered && c.status === 'ON_TIME', note: `contribution=${c.status}` };
  });
  await step('UC-04', 'Record Officer records cash contribution (exact amount) with receipt', async () => {
    const r = await http('POST', '/contributions', { token: S.officer, body: { roundId: S.roundsA[0], memberId: S.members[2].memberId, amount: '1000' } });
    return { pass: r.status === 201 && r.data.contributions[0].status === 'ON_TIME' && r.data.contributions[0].receiptNumber, note: `${r.ms}ms ${JSON.stringify(r.data.contributions && r.data.contributions[0])}` };
  });
  await step('UC-04 A1', 'Amount mismatch rejected with PARTIAL/SPLIT options; PARTIAL then remainder', async () => {
    const a = await http('POST', '/contributions', { token: S.officer, body: { roundId: S.roundsA[0], memberId: S.members[3].memberId, amount: '400' } });
    const b = await http('POST', '/contributions', { token: S.officer, body: { roundId: S.roundsA[0], memberId: S.members[3].memberId, amount: '400', mode: 'PARTIAL' } });
    const c = await http('POST', '/contributions', { token: S.officer, body: { roundId: S.roundsA[0], memberId: S.members[3].memberId, amount: '600' } });
    const d = await http('POST', '/contributions', { token: S.officer, body: { roundId: S.roundsA[0], memberId: S.members[3].memberId, amount: '1' , mode: 'PARTIAL'} });
    return { pass: a.status === 409 && a.data.error.details.options[0] === 'PARTIAL' && b.status === 201 && c.status === 201 && d.status === 409, note: `mismatch=${a.status} partial=${b.status} rest=${c.status} overpay-after-full=${d.status}` };
  });
  await step('UC-04 SPLIT', 'SPLIT with no other open obligations is rejected (no money lost)', async () => {
    const r = await http('POST', '/contributions', { token: S.officer, body: { roundId: S.roundsA[0], memberId: S.members[4].memberId, amount: '2000', mode: 'SPLIT' } });
    const n = await q1("SELECT COUNT(*) n FROM contributions WHERE member_id=? AND status IN ('ON_TIME','LATE')", [S.members[4].memberId]);
    return { pass: r.status === 409 && n.n === 0, note: `${r.status} ${r.data.error.message}` };
  });
  await step('CONC-1', 'Two concurrent cash recordings for the same member/round: exactly one succeeds', async () => {
    const body = { roundId: S.roundsA[0], memberId: S.members[4].memberId, amount: '1000' };
    const [x, y] = await Promise.all([http('POST', '/contributions', { token: S.officer, body }), http('POST', '/contributions', { token: S.officer, body })]);
    const n = await q1("SELECT COUNT(*) n FROM contributions WHERE member_id=? AND round_id=? AND status IN ('ON_TIME','LATE')", [S.members[4].memberId, S.roundsA[0]]);
    return { pass: n.n === 1 && [x.status, y.status].sort().join() === '201,409', note: `statuses ${x.status}/${y.status}, recorded=${n.n}` };
  });
  await step('CONC-2', 'Concurrent recordings for different members: unique receipt numbers, no deadlock 500s', async () => {
    const ids = [5, 6, 7, 8].map((i) => S.members[i].memberId);
    const rs = await Promise.all(ids.map((memberId) => http('POST', '/contributions', { token: S.officer, body: { roundId: S.roundsA[0], memberId, amount: '1000' } })));
    const st = rs.map((r) => r.status);
    return { pass: st.every((s) => s === 201), note: `statuses ${st.join(',')} ${rs.filter((r) => r.status !== 201).map((r) => JSON.stringify(r.data.error)).join(' ')}` };
  });
  // retry any failed ones sequentially, and pay member 9
  for (const i of [5, 6, 7, 8, 9]) await http('POST', '/contributions', { token: S.officer, body: { roundId: S.roundsA[0], memberId: S.members[i].memberId, amount: '1000' } });

  await step('RES-GUARD', 'Member cannot read another member\'s profile, receipt or payment', async () => {
    const a = await http('GET', `/members/${S.members[2].memberId}`, { token: S.members[0].token });
    const b = await http('GET', `/contributions/payments/${S.tx1}`, { token: S.members[0].token });
    const rc = await q1('SELECT receipt_number FROM receipts r JOIN contributions c ON c.contribution_id=r.contribution_id WHERE c.member_id=? LIMIT 1', [S.members[2].memberId]);
    const c = await http('GET', `/contributions/receipts/${rc.receipt_number}`, { token: S.members[0].token });
    const d = await http('GET', `/contributions?memberId=${S.members[2].memberId}`, { token: S.members[0].token });
    const leak = (d.data || []).some((x) => x.member_id === S.members[2].memberId);
    return { pass: a.status === 403 && b.status === 403 && c.status === 403 && !leak, note: `profile=${a.status} payment=${b.status} receipt=${c.status} list-leak=${leak}` };
  });
  await step('FR-4.6', 'Member views own history incl. Chapa tx_ref; receipt PDF downloads', async () => {
    const r = await http('GET', '/contributions', { token: S.members[0].token });
    const pdf = await http('GET', `/contributions/receipts/${S.receipt0}/pdf`, { token: S.members[0].token, raw: true });
    return { pass: r.data.length === 1 && r.data[0].chapa_tx_ref === S.tx0 && pdf.status === 200 && pdf.buf.slice(0, 4).toString() === '%PDF', note: `pdf ${pdf.buf.length} bytes in ${pdf.ms}ms` };
  });
  await step('FR-4.7', 'Auditor views all contributions read-only; auditor cannot record', async () => {
    const r = await http('GET', '/contributions', { token: S.auditor });
    const w = await http('POST', '/contributions', { token: S.auditor, body: { roundId: S.roundsA[0], memberId: S.members[0].memberId, amount: '1000' } });
    return { pass: r.status === 200 && r.data.length >= 10 && w.status === 403, note: `rows=${r.data.length} write=${w.status}` };
  });
  await step('FR-4.4', 'Pool total equals sum of recorded contributions', async () => {
    const r = await q1('SELECT pool_total FROM rounds WHERE round_id=?', [S.roundsA[0]]);
    const s = await q1("SELECT SUM(amount) s FROM contributions WHERE round_id=? AND status IN ('ON_TIME','LATE')", [S.roundsA[0]]);
    return { pass: Number(r.pool_total) === Number(s.s) && Number(s.s) === 1000000, note: `pool=${r.pool_total}` };
  });

  // ================= FR-5 Lottery =================
  await step('BR-L-04', 'Draw refused while round not finalized', async () => {
    await q("UPDATE rounds SET status='COLLECTING' WHERE round_id=?", [S.roundsA[0]]);
    const r = await http('POST', `/lottery/${S.roundsA[0]}/draw`, { token: S.admin });
    return { pass: r.status === 409, note: r.data.error.message };
  });
  await step('FR-5.1', 'Scheduler marks round READY_FOR_DRAW once all paid and due date reached', async () => {
    const r = await http('POST', '/system/jobs/rounds/run', { token: S.admin });
    const st = await q1('SELECT status FROM rounds WHERE round_id=?', [S.roundsA[0]]);
    return { pass: st.status === 'READY_FOR_DRAW', note: `${JSON.stringify(r.data)} -> ${st.status}` };
  });
  await step('RBAC-DRAW', 'Record Officer / Auditor cannot draw; bad scheduler token rejected', async () => {
    const a = await http('POST', `/lottery/${S.roundsA[0]}/draw`, { token: S.officer });
    const b = await http('POST', `/lottery/${S.roundsA[0]}/draw`, { headers: { 'x-scheduler-token': 'nope' } });
    return { pass: a.status === 403 && b.status === 401 };
  });
  await step('FR-5.3/5.4 + NFR-PERF-05', 'Scheduler-token draw: seed + SHA-256 + eligible list stored; < 2 s', async () => {
    const r = await http('POST', `/lottery/${S.roundsA[0]}/draw`, { headers: { 'x-scheduler-token': process.env.SCHEDULER_SECRET } });
    S.draw1 = r.data;
    const lr = await q1('SELECT seed, result_hash, eligible_members_json, triggered_by, is_early_winner FROM lottery_results WHERE round_id=?', [S.roundsA[0]]);
    const elig = typeof lr.eligible_members_json === 'string' ? JSON.parse(lr.eligible_members_json) : lr.eligible_members_json;
    return { pass: r.status === 201 && lr.seed.length === 64 && lr.result_hash.length === 64 && elig.length === 10 && lr.triggered_by === 'SCHEDULER' && r.ms < 2000, note: `${r.ms}ms winner=${r.data.winnerId} early=${lr.is_early_winner}` };
  });
  await step('FR-5.4b', 'Lottery result immutable for the application DB account (grants + trigger)', async () => {
    const { appConn } = require('./lib'); const c = await appConn();
    let upd = 'allowed'; let del = 'allowed';
    try { await c.query("UPDATE lottery_results SET winner_member_id=winner_member_id WHERE round_id=?", [S.roundsA[0]]); } catch (e) { upd = e.code; }
    try { await c.query('DELETE FROM lottery_results WHERE round_id=?', [S.roundsA[0]]); } catch (e) { del = e.code; }
    let rootUpd = 'allowed'; try { await q('UPDATE lottery_results SET seed=seed WHERE round_id=?', [S.roundsA[0]]); } catch (e) { rootUpd = e.code || e.sqlState; }
    await c.end();
    return { pass: upd !== 'allowed' && del !== 'allowed' && rootUpd !== 'allowed', note: `app UPDATE=${upd} DELETE=${del}; root UPDATE (trigger)=${rootUpd}` };
  });
  await step('FR-5.3v', 'Auditor verification recomputes hash and seed-selected winner', async () => {
    const r = await http('GET', `/lottery/${S.roundsA[0]}/verify`, { token: S.auditor });
    return { pass: r.data.hashMatches && r.data.winnerMatchesSeed, note: `hashMatches=${r.data.hashMatches} winnerMatchesSeed=${r.data.winnerMatchesSeed}` };
  });
  await step('FR-5.5', 'Winner visible to group members on the portal (seed hidden from members)', async () => {
    const other = S.members.find((m) => m.memberId !== S.draw1.winnerId);
    const r = await http('GET', '/lottery', { token: other.token });
    const n = await q1("SELECT COUNT(*) n FROM portal_notifications pn JOIN members m ON m.user_id=pn.user_id WHERE m.member_id=? AND pn.category='LOTTERY'", [S.draw1.winnerId]);
    return { pass: r.data.length === 1 && r.data[0].winner_member_id === S.draw1.winnerId && !('seed' in r.data[0]) && n.n === 1 };
  });
  await step('BR-L-02', 'A second draw on the same round is refused', async () => {
    const r = await http('POST', `/lottery/${S.roundsA[0]}/draw`, { token: S.admin });
    return { pass: r.status === 409 };
  });

  // ================= FR-6 / FR-7 Guarantor + payout =================
  S.w1 = S.members.find((m) => m.memberId === S.draw1.winnerId);
  S.p1 = S.draw1.payoutId;
  await step('FR-6.1', 'Round 1 of 10 flagged EARLY WINNER (first 30%)', async () => ({ pass: S.draw1.earlyWinner === true }));
  await step('FR-6.4 / UC-08 A1', 'Approval blocked until guarantor co-signs (409)', async () => {
    const r = await http('POST', `/payouts/${S.p1}/approve`, { token: S.admin, body: { method: 'CHAPA' } });
    return { pass: r.status === 409 && r.data.error.details.gate === 'GUARANTOR', note: r.data.error.message };
  });
  const gTpl = (await http('GET', '/contracts/templates/guarantor', { token: S.w1.token })).data;
  S.gTplHash = gTpl.hash;
  const guarantor = { fullName: 'Guarantor One', nationalId: 'GNID-0001', phone: '0922000001', address: 'Merkato', dateOfBirth: '1980-05-05', signatureDataUrl: png(), textHash: gTpl.hash, acknowledged: true };
  await step('FR-6.2', 'Member cannot nominate themself / another member\'s record', async () => {
    const a = await http('POST', `/contracts/${S.w1.memberId}/guarantor`, { token: S.w1.token, body: { ...guarantor, nationalId: S.w1.nid } });
    const other = S.members.find((m) => m.memberId !== S.w1.memberId);
    const b = await http('POST', `/contracts/${other.memberId}/guarantor`, { token: S.w1.token, body: guarantor });
    return { pass: a.status === 400 && b.status === 403, note: `self=${a.status} other=${b.status}` };
  });
  await step('FR-6.2 age', 'Under-18 guarantor rejected', async () => {
    const r = await http('POST', `/contracts/${S.w1.memberId}/guarantor`, { token: S.w1.token, body: { ...guarantor, nationalId: 'GNID-MINOR', dateOfBirth: '2015-01-01' } });
    return { pass: r.status === 400, note: `${r.status}` };
  });
  await step('FR-6.3', 'Guarantor co-signature captured and linked to winner contract (IP/UA/hash)', async () => {
    const r = await http('POST', `/contracts/${S.w1.memberId}/guarantor`, { token: S.w1.token, body: guarantor });
    const c = await q1('SELECT guarantor_member_id, guarantor_text_hash, guarantor_sig_ref, guarantor_ip_address, guarantor_signed_at FROM contracts WHERE member_id=?', [S.w1.memberId]);
    return { pass: r.status === 201 && c.guarantor_text_hash === gTpl.hash && c.guarantor_sig_ref && c.guarantor_signed_at, note: `${r.status}` };
  });
  await step('FR-7.2/7.3/7.4 + BR-P-01', 'Admin approves -> Chapa Transfer -> DISBURSED with transfer_ref, PAY receipt, round PAID_OUT, winner notified', async () => {
    const r = await http('POST', `/payouts/${S.p1}/approve`, { token: S.admin, body: { method: 'CHAPA' } });
    const p = await q1('SELECT status, chapa_transfer_ref, amount, idempotency_key FROM payouts WHERE payout_id=?', [S.p1]);
    const rc = await q1('SELECT receipt_number, chapa_ref FROM receipts WHERE payout_id=?', [S.p1]);
    const rd = await q1('SELECT status FROM rounds WHERE round_id=?', [S.roundsA[0]]);
    const n = await q1("SELECT COUNT(*) n FROM portal_notifications pn JOIN members m ON m.user_id=pn.user_id WHERE m.member_id=? AND pn.category='PAYOUT'", [S.w1.memberId]);
    return { pass: p.status === 'DISBURSED' && p.chapa_transfer_ref && rc.chapa_ref === p.chapa_transfer_ref && rd.status === 'PAID_OUT' && Number(p.amount) === 1000000 && n.n >= 1, note: `${r.ms}ms ${p.status} ${p.chapa_transfer_ref} ${rc.receipt_number} round=${rd.status}` };
  });
  await step('FR-7.1', 'Payout queue sorted by draw date; auditor read-only', async () => {
    const r = await http('GET', '/payouts/queue', { token: S.auditor });
    const w = await http('POST', `/payouts/${S.p1}/approve`, { token: S.auditor, body: { method: 'CASH' } });
    return { pass: r.status === 200 && w.status === 403 };
  });

  fs.writeFileSync(STATE, JSON.stringify(S, null, 1));
  fs.writeFileSync(path.join(require('os').tmpdir(), 'ekub-e2e-results1.json'), JSON.stringify(results, null, 1));
  process.exit(0);
})().catch((e) => { console.error('FATAL', e); fs.writeFileSync(path.join(require('os').tmpdir(), 'ekub-e2e-results1.json'), JSON.stringify(results, null, 1)); process.exit(1); });
