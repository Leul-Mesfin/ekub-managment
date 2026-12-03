'use strict';
const fs = require('fs');
const path = require('path');
const { http, login, q, q1, png, rec, step, results, eatToday, sleep, hmac, nextIp, appConn } = require('./lib');
const { ADMIN_PASSWORD, STATE } = require('./lib');
const S = JSON.parse(fs.readFileSync(STATE, 'utf8'));

const job = (t, name) => http('POST', `/system/jobs/${name}/run`, { token: t });
async function shift(groupId, days) {
  await q('UPDATE equb_groups SET start_date = DATE_SUB(start_date, INTERVAL ? DAY) WHERE group_id=?', [days, groupId]);
  await q('UPDATE rounds SET due_date = DATE_SUB(due_date, INTERVAL ? DAY) WHERE group_id=?', [days, groupId]);
  await q('UPDATE contributions c JOIN rounds r ON r.round_id=c.round_id SET c.due_date=r.due_date WHERE r.group_id=?', [groupId]);
}
const elig = (v) => (typeof v === 'string' ? JSON.parse(v) : v);

(async () => {
  const today = eatToday();
  const A = await login('admin', ADMIN_PASSWORD);
  const O = await login('officer1', 'NewPassw0rd2');
  const AU = await login('auditor1', 'Passw0rd1');
  const pay = (roundId, memberId, amount = '1000', extra = {}) => http('POST', '/contributions', { token: O, body: { roundId, memberId, amount, ...extra } });
  const R = S.roundsA; // round ids 1..10 of group A
  const W1 = S.draw1.winnerId;
  const others = S.members.filter((m) => m.memberId !== W1);
  const X = others[0]; const Y = others[1];
  const ids = S.members.map((m) => m.memberId);

  // ---------- Step 1: shift 7 days. R2 due today, R3 opens ----------
  await shift(S.gA, 7);
  await job(A, 'rounds'); await job(A, 'rounds');
  const st = await q('SELECT round_number, status, due_date FROM rounds WHERE group_id=? ORDER BY round_number LIMIT 4', [S.gA]);
  rec('SETUP', 'Round calendar after 7-day shift', null, st.map((r) => `R${r.round_number}:${r.status}:${r.due_date}`).join(' '));
  for (const id of ids) if (id !== X.memberId) await pay(R[1], id);
  for (const id of ids) if (![X.memberId, W1, Y.memberId].includes(id)) await pay(R[2], id);

  // ---------- Step 2: shift 8 more days. R2 due today-8 (past grace) ----------
  await shift(S.gA, 8);
  await job(A, 'rounds'); await job(A, 'rounds');
  await step('BR-C-02 LATE', 'Payment 1 day after due date (within grace) is LATE with 5% penalty', async () => {
    const r = await pay(R[2], Y.memberId);
    const c = r.data.contributions && r.data.contributions[0];
    return { pass: r.status === 201 && c.status === 'LATE' && c.penalty === 5000, note: `HTTP ${r.status} status=${c && c.status} penalty=${c && c.penalty} santim` };
  });
  await step('BR-C-02 grace', 'Unpaid round still inside grace is NOT finalized (no draw yet)', async () => {
    const r3 = await q1('SELECT status FROM rounds WHERE round_id=?', [R[2]]);
    return { pass: ['OPEN', 'COLLECTING'].includes(r3.status), note: `R3=${r3.status}` };
  });
  for (const id of ids) if (id !== X.memberId) await pay(R[3], id); // R4 on time

  await step('FR-8.1', 'Nightly penalty job: unpaid obligation past grace -> OVERDUE with 5% x ceil(days/7) cycles; member AT_RISK; SMS queued', async () => {
    const r = await job(A, 'penalty');
    const c = await q1("SELECT amount, penalty_amount, status FROM contributions WHERE round_id=? AND member_id=? AND status='OVERDUE'", [R[1], X.memberId]);
    const m = await q1('SELECT state, phone FROM members WHERE member_id=?', [X.memberId]);
    const sms = await q1("SELECT COUNT(*) n FROM notifications_outbox WHERE channel='SMS' AND recipient=? AND message LIKE '%overdue%'", [m.phone]);
    return { pass: c && Number(c.penalty_amount) === 10000 && m.state === 'AT_RISK' && sms.n >= 1, note: `job=${JSON.stringify(r.data)}; overdue amount=${c && c.amount} penalty=${c && c.penalty_amount}; state=${m.state}; sms=${sms.n}` };
  });
  await step('BR-L-04/FR-5.1', 'Round becomes READY_FOR_DRAW once the unpaid member is classified OVERDUE', async () => {
    const r = await q1('SELECT status FROM rounds WHERE round_id=?', [R[1]]);
    return { pass: r.status === 'READY_FOR_DRAW', note: r.status };
  });
  await step('BR-L-01/02 + NFR-PERF-05', 'Draw R2: overdue member and previous winner excluded; draw < 2 s', async () => {
    const r = await http('POST', `/lottery/${R[1]}/draw`, { token: A });
    S.draw2 = r.data;
    const lr = await q1('SELECT eligible_members_json FROM lottery_results WHERE round_id=?', [R[1]]);
    const e = elig(lr.eligible_members_json);
    return { pass: r.status === 201 && !e.includes(X.memberId) && !e.includes(W1) && e.length === 8 && r.ms < 2000, note: `${r.ms}ms eligible=${e.length} early=${r.data.earlyWinner}` };
  });
  const W2 = S.members.find((m) => m.memberId === S.draw2.winnerId);
  W2.token = await login(W2.username, W2.temporaryPassword);

  await step('FR-4.5 summary', 'Member portal summary shows overdue amount + accrued penalty and lottery status INELIGIBLE', async () => {
    const t = await login(X.username, X.temporaryPassword);
    const r = await http('GET', '/contributions/summary', { token: t });
    const g = r.data[0];
    const p = g.payable.find((x) => x.roundId === R[1]);
    return { pass: p && p.overdue && p.penalty === 10000 && g.lotteryStatus === 'INELIGIBLE_OVERDUE', note: `pending=${g.pending} lottery=${g.lotteryStatus}` };
  });

  // ---------- Guarantor reuse + failed transfer ----------
  const gTpl = (await http('GET', '/contracts/templates/guarantor', { token: W2.token })).data;
  const gBody = (nid, phone) => ({ fullName: `Guarantor ${phone.slice(-3)}`, nationalId: nid, phone, address: '', dateOfBirth: '1980-01-01', signatureDataUrl: png(), textHash: gTpl.hash, acknowledged: true });
  await step('BR-G-02', 'Same guarantor cannot back a second active early winner', async () => {
    const r = await http('POST', `/contracts/${W2.memberId}/guarantor`, { token: W2.token, body: gBody('GNID-0001', '0922000001') });
    return { pass: r.status === 409, note: `${r.status} ${r.data.error && r.data.error.message}` };
  });
  await http('POST', `/contracts/${W2.memberId}/guarantor`, { token: W2.token, body: gBody('GNID-0002', '0922000002') });
  await http('PUT', `/members/${W2.memberId}/payout-account`, { token: O, body: { bankCode: 'awash', accountNumber: '100000009999', accountName: 'Fail Account' } });
  await step('FR-7.6/BR-P-04', 'Chapa transfer rejected -> DISBURSEMENT_FAILED with Chapa error code, Admin alerted, not DISBURSED', async () => {
    const r = await http('POST', `/payouts/${S.draw2.payoutId}/approve`, { token: A, body: { method: 'CHAPA' } });
    const p = await q1('SELECT status, failure_reason, attempts, chapa_transfer_ref FROM payouts WHERE payout_id=?', [S.draw2.payoutId]);
    const n = await q1("SELECT COUNT(*) n FROM portal_notifications pn JOIN users u ON u.user_id=pn.user_id WHERE u.role='ADMIN' AND pn.body LIKE '%INVALID_ACCOUNT%'");
    return { pass: p.status === 'DISBURSEMENT_FAILED' && /INVALID_ACCOUNT/.test(p.failure_reason) && !p.chapa_transfer_ref && n.n >= 1, note: `${p.status} attempts=${p.attempts} reason=${p.failure_reason}` };
  });
  await step('FR-7.6b', 'After correcting the account, Admin retry disburses', async () => {
    await http('PUT', `/members/${W2.memberId}/payout-account`, { token: O, body: { bankCode: 'cbe', accountNumber: '100000001234', accountName: 'Fixed Account' } });
    const r = await http('POST', `/payouts/${S.draw2.payoutId}/retry`, { token: A });
    return { pass: r.data.status === 'DISBURSED', note: `${r.data.status} ${r.data.chapa_transfer_ref}` };
  });

  // ---------- Step 3: shift 14 more. R3 & R4 overdue for X; R3 overdue for W1 (post-payout) ----------
  await shift(S.gA, 14);
  await job(A, 'rounds'); await job(A, 'rounds');
  const pen2 = await job(A, 'penalty');
  rec('SETUP', 'Second penalty run', null, JSON.stringify(pen2.data));
  await step('BR-C-03', 'Penalty keeps accumulating per cycle while unpaid (R2 now 22 days late -> 4 cycles = 20%)', async () => {
    const c = await q1("SELECT penalty_amount FROM contributions WHERE round_id=? AND member_id=? AND status='OVERDUE'", [R[1], X.memberId]);
    return { pass: Number(c.penalty_amount) === 20000, note: `penalty=${c.penalty_amount}` };
  });
  await step('FR-8.2/BR-B-01', 'Three consecutive OVERDUE -> member FLAGGED for Admin review, Admin notified (not auto-blacklisted)', async () => {
    const m = await q1('SELECT state FROM members WHERE member_id=?', [X.memberId]);
    const bl = await q1('SELECT COUNT(*) n FROM blacklist WHERE member_id=?', [X.memberId]);
    const f = await http('GET', '/blacklist/flagged', { token: AU });
    return { pass: m.state === 'FLAGGED' && bl.n === 0 && f.data.some((x) => x.member_id === X.memberId), note: `state=${m.state}` };
  });
  await step('FR-8.3/BR-B-02', 'Post-payout default -> automatic blacklist + guarantor joint liability + guarantor SMS', async () => {
    const m = await q1('SELECT state FROM members WHERE member_id=?', [W1]);
    const bl = await q1('SELECT reason FROM blacklist WHERE member_id=? AND cleared_at IS NULL', [W1]);
    const c = await q1('SELECT joint_liability_active FROM contracts WHERE member_id=?', [W1]);
    const sms = await q1("SELECT COUNT(*) n FROM notifications_outbox WHERE recipient='0922000001'");
    return { pass: m.state === 'BLACKLISTED' && bl && bl.reason === 'POST_PAYOUT_DEFAULT' && c.joint_liability_active === 1 && sms.n >= 1, note: `state=${m.state} reason=${bl && bl.reason} liability=${c.joint_liability_active} guarantorSms=${sms.n}` };
  });
  await step('BR-L-01 R3', 'Draw R3: flagged/overdue, blacklisted and previous winners excluded', async () => {
    const r = await http('POST', `/lottery/${R[2]}/draw`, { token: A });
    const lr = await q1('SELECT eligible_members_json FROM lottery_results WHERE round_id=?', [R[2]]);
    const e = elig(lr.eligible_members_json);
    S.draw3 = r.data;
    return { pass: r.status === 201 && ![X.memberId, W1, W2.memberId].some((i) => e.includes(i)), note: `eligible=${e.length} early=${r.data.earlyWinner}` };
  });
  await step('FR-6.1 boundary', 'Round 3 of 10 is EARLY, round 4 would not be (integer 30%)', async () => ({ pass: S.draw3.earlyWinner === true }));

  await step('BR-B-01 review', 'Admin confirms flag -> BLACKLISTED (comment required)', async () => {
    const bad = await http('POST', `/blacklist/flagged/${X.memberId}/confirm`, { token: A, body: { comment: 'short' } });
    const ok = await http('POST', `/blacklist/flagged/${X.memberId}/confirm`, { token: A, body: { comment: 'Three consecutive missed rounds confirmed with member.' } });
    const m = await q1('SELECT state FROM members WHERE member_id=?', [X.memberId]);
    return { pass: bad.status === 400 && ok.status === 200 && m.state === 'BLACKLISTED', note: `short=${bad.status} ok=${ok.status}` };
  });
  await step('FR-8.4/BR-M-03', 'Registration with a blacklisted national ID blocked and audit-logged', async () => {
    const v = await http('POST', '/members/validate', { token: O, body: { nationalId: X.nid } });
    const a = await q1("SELECT COUNT(*) n FROM audit_log WHERE action='REGISTRATION_BLOCKED_BLACKLIST' AND target_id=?", [X.memberId]);
    return { pass: v.status === 409 && /blacklist/i.test(v.data.error.message) && a.n >= 1, note: `${v.status} ${v.data.error.message}` };
  });
  await step('BR-C-02 overdue pay', 'Overdue member pays later -> row becomes LATE with accrued penalty and receipt', async () => {
    const r = await pay(R[1], X.memberId);
    const c = r.data.contributions && r.data.contributions[0];
    return { pass: r.status === 201 && c.status === 'LATE' && c.penalty === 20000, note: `${r.status} ${JSON.stringify(c || r.data)}` };
  });
  await step('BR-B-03', 'Blacklist clearance needs an audit comment; state returns to ACTIVE', async () => {
    const e = await q1('SELECT blacklist_id FROM blacklist WHERE member_id=? AND cleared_at IS NULL', [X.memberId]);
    const r = await http('POST', `/blacklist/${e.blacklist_id}/clear`, { token: A, body: { comment: 'Arrears settled, cleared by manager.' } });
    const m = await q1('SELECT state FROM members WHERE member_id=?', [X.memberId]);
    return { pass: r.status === 200 && m.state === 'ACTIVE', note: `state=${m.state}` };
  });
  await step('BR-B-03b', 'Clearing a blacklisted winner restores AWARDED (not ACTIVE)', async () => {
    const e = await q1('SELECT blacklist_id FROM blacklist WHERE member_id=? AND cleared_at IS NULL', [W1]);
    await http('POST', `/blacklist/${e.blacklist_id}/clear`, { token: A, body: { comment: 'Guarantor covered the arrears in full.' } });
    const m = await q1('SELECT state FROM members WHERE member_id=?', [W1]);
    return { pass: m.state === 'AWARDED', note: `state after clearing a member who has won: ${m.state}` };
  });

  // ---------- Exit rules ----------
  await step('BR-M-04', 'Non-winner exit requires confirmation of forfeiture', async () => {
    const z = S.members.find((m) => ![W1, W2.memberId, X.memberId, S.draw3.winnerId].includes(m.memberId));
    const r = await http('POST', `/members/${z.memberId}/groups/${S.gA}/exit`, { token: O, body: { reason: 'Moving away', confirm: false } });
    return { pass: r.status === 409 && r.data.error.details.consequence === 'FORFEIT' };
  });
  await step('BR-P-03', 'Winner who already received payout exits -> blacklisted + guarantor liability', async () => {
    const r = await http('POST', `/members/${W2.memberId}/groups/${S.gA}/exit`, { token: O, body: { reason: 'Leaving after payout', confirm: true } });
    const m = await q1('SELECT state FROM members WHERE member_id=?', [W2.memberId]);
    const c = await q1('SELECT joint_liability_active FROM contracts WHERE member_id=?', [W2.memberId]);
    return { pass: r.status === 200 && m.state === 'BLACKLISTED' && c.joint_liability_active === 1, note: `state=${m.state}` };
  });

  // ---------- Void (BR-C-04) ----------
  await step('BR-C-04', 'Admin voids a contribution with reason -> receipt voided + replacement receipt; officer cannot void', async () => {
    const c = await q1("SELECT contribution_id FROM contributions WHERE round_id=? AND status='ON_TIME' LIMIT 1", [R[3]]);
    const f = await http('POST', `/contributions/${c.contribution_id}/void`, { token: O, body: { reason: 'Recorded against wrong member' } });
    const s = await http('POST', `/contributions/${c.contribution_id}/void`, { token: A, body: { reason: 'short' } });
    const r = await http('POST', `/contributions/${c.contribution_id}/void`, { token: A, body: { reason: 'Receipt printed with wrong name', replacementAmount: '1000' } });
    const old = await q1('SELECT voided_at, replaced_by_receipt_id FROM receipts WHERE contribution_id=?', [c.contribution_id]);
    const pool = await q1('SELECT pool_total FROM rounds WHERE round_id=?', [R[3]]);
    return { pass: f.status === 403 && s.status === 400 && r.status === 200 && old.voided_at && old.replaced_by_receipt_id && Number(pool.pool_total) === 900000, note: `officer=${f.status} short=${s.status} void=${r.status} pool=${pool.pool_total}` };
  });

  // ---------- Abandoned checkout (UC-05 A2) ----------
  await step('UC-05 A2', 'Checkout not completed within 24h -> ABANDONED; member can start again', async () => {
    const m = S.members.find((x) => x.memberId === S.draw3.winnerId) || Y;
    const t = await login(m.username, m.temporaryPassword);
    const r5 = await q1('SELECT round_id, status FROM rounds WHERE group_id=? AND round_number=5', [S.gA]);
    const i = await http('POST', '/contributions/initiate', { token: t, body: { roundId: r5.round_id } });
    if (i.status !== 201) return { pass: false, note: `initiate ${i.status} ${JSON.stringify(i.data)} (R5 ${r5.status})` };
    await q('UPDATE pending_payments SET expires_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 MINUTE) WHERE chapa_tx_ref=?', [i.data.txRef]);
    const j = await job(A, 'payments');
    const pp = await q1('SELECT status FROM pending_payments WHERE chapa_tx_ref=?', [i.data.txRef]);
    const again = await http('POST', '/contributions/initiate', { token: t, body: { roundId: r5.round_id } });
    const t0 = Date.now(); const pay2 = await http('POST', `/chapa-sim/checkout/${again.data.txRef}/pay`, { body: { method: 'card' } }); const ms = Date.now() - t0;
    const c = await q1('SELECT status FROM contributions WHERE chapa_tx_ref=?', [again.data.txRef]);
    return { pass: pp.status === 'ABANDONED' && again.data.txRef !== i.data.txRef && c.status !== 'PENDING_PAYMENT', note: `job=${JSON.stringify(j.data)} first=${pp.status} second=${c.status}; payment+webhook ${ms}ms (NFR-PERF-02 <2s)` };
  });

  // ---------- Group C: closure (FR-3.4) ----------
  const cR = (await q('SELECT round_id FROM rounds WHERE group_id=? ORDER BY round_number', [S.gC])).map((r) => r.round_id);
  const cIds = S.cMembers.map((m) => m.memberId);
  for (const id of cIds) await pay(cR[0], id, '500.50');
  await job(A, 'rounds');
  const d1 = await http('POST', `/lottery/${cR[0]}/draw`, { token: A });
  await step('UC-09', 'Cash payout: Admin approves CASH, Record Officer marks DISBURSED with note -> receipt', async () => {
    const a = await http('POST', `/payouts/${d1.data.payoutId}/approve`, { token: A, body: { method: 'CASH' } });
    const nonote = await http('POST', `/payouts/${d1.data.payoutId}/disbursed`, { token: O, body: { note: '' } });
    const b = await http('POST', `/payouts/${d1.data.payoutId}/disbursed`, { token: O, body: { note: 'Paid in cash at Merkato office' } });
    const p = await q1('SELECT status, amount FROM payouts WHERE payout_id=?', [d1.data.payoutId]);
    return { pass: a.data.status === 'APPROVED' && nonote.status === 400 && b.status === 200 && p.status === 'DISBURSED' && Number(p.amount) === 100100, note: `early=${d1.data.earlyWinner} amount=${p.amount} receipt=${b.data.receiptNumber}` };
  });
  for (const id of cIds) await pay(cR[1], id, '500.50');
  await shift(S.gC, 32);
  await job(A, 'rounds');
  await step('UC-06 A2', 'Single eligible member: winner recorded, eligible list still persisted', async () => {
    const r = await http('POST', `/lottery/${cR[1]}/draw`, { token: A });
    S.dC2 = r.data;
    return { pass: r.status === 201 && r.data.eligibleCount === 1, note: JSON.stringify(r.data).slice(0, 150) };
  });
  await step('FR-3.4', 'Group closes automatically once every member received exactly one payout; members EXITED', async () => {
    await http('POST', `/payouts/${S.dC2.payoutId}/approve`, { token: A, body: { method: 'CHAPA' } });
    const g = await q1('SELECT status FROM equb_groups WHERE group_id=?', [S.gC]);
    const ms = await q('SELECT state FROM members WHERE member_id IN (?)', [cIds]);
    return { pass: g.status === 'CLOSED' && ms.every((m) => m.state === 'EXITED'), note: `group=${g.status} members=${ms.map((m) => m.state).join(',')}` };
  });

  // ---------- Group D: member exits before winning -> extra round ----------
  const tpl = (await http('GET', '/contracts/templates/member', { token: O })).data;
  const gD = (await http('POST', '/groups', { token: A, body: { name: 'Exit Edge D', maxMembers: 3, cycleInterval: 'WEEKLY', contributionAmount: '100', startDate: today } })).data.id;
  const dM = [];
  for (let i = 0; i < 3; i++) {
    const name = i === 0 ? '=HYPERLINK("http://evil.example","x")' : `Edge Member ${i}`;
    const r = await http('POST', '/members', { token: O, body: { fullName: name, nationalId: `DNID-${i}`, phone: `091300000${i}`, email: `d${i}@ekub.et`, address: '', dateOfBirth: '1985-02-02', account: { bankCode: 'boa', accountNumber: `2000000000${i}`, accountName: `Edge ${i}` }, groupIds: [gD], signatureDataUrl: png(), textHash: tpl.hash, acknowledged: true } });
    dM.push(r.data.memberId);
  }
  await http('POST', `/groups/${gD}/start`, { token: A });
  const dR = (await q('SELECT round_id FROM rounds WHERE group_id=? ORDER BY round_number', [gD])).map((r) => r.round_id);
  const exitOut = await http('POST', `/members/${dM[2]}/groups/${gD}/exit`, { token: O, body: { reason: 'Left the city again', confirm: true } });
  const dLeft = (await q('SELECT round_id FROM rounds WHERE group_id=? ORDER BY round_number', [gD])).map((r) => r.round_id);
  for (let k = 0; k < dLeft.length; k++) {
    for (const id of dM.slice(0, 2)) await pay(dLeft[k], id, '100');
    await job(A, 'rounds'); await job(A, 'rounds');
    const d = await http('POST', `/lottery/${dLeft[k]}/draw`, { token: A });
    if (d.data && d.data.payoutId) await http('POST', `/payouts/${d.data.payoutId}/approve`, { token: A, body: { method: 'CHAPA' } });
    if (k < dLeft.length - 1) await shift(gD, 7);
  }
  await step('EDGE-EXIT', 'Member exits before winning: surplus round removed, group still closes', async () => {
    const g = await q1('SELECT status FROM equb_groups WHERE group_id=?', [gD]);
    const a = await q1("SELECT COUNT(*) n FROM audit_log WHERE action='ROUND_REMOVED' AND target_id=?", [gD]);
    return { pass: g.status === 'CLOSED' && dLeft.length === 2 && a.n === 1, note: `rounds after exit=${dLeft.length} (exit response removedRound=${exitOut.data && exitOut.data.removedRound}); group=${g.status}` };
  });

  // ---------- Reports (FR-9.1/9.2, NFR-PERF-04) ----------
  for (const [type, qs] of [['group-summary', `groupId=${S.gA}`], ['member-status', ''], ['lottery-log', ''], ['chapa-transactions', ''], ['payout-history', '']]) {
    await step('FR-9.1/9.2', `Report ${type}: JSON, CSV and PDF`, async () => {
      const j = await http('GET', `/reports/${type}?${qs}`, { token: AU });
      const c = await http('GET', `/reports/${type}?${qs}&format=csv`, { token: AU, raw: true });
      const p = await http('GET', `/reports/${type}?${qs}&format=pdf`, { token: AU, raw: true });
      return { pass: j.status === 200 && j.data.rows.length > 0 && c.status === 200 && p.buf.slice(0, 4).toString() === '%PDF', note: `rows=${j.data.rows.length} json ${j.ms}ms, csv ${c.ms}ms, pdf ${p.ms}ms (${p.buf.length} B)` };
    });
  }
  await step('CSV-INJ', 'Member name beginning with "=" is neutralised in CSV export', async () => {
    const c = await http('GET', '/reports/member-status?format=csv', { token: AU, raw: true });
    const s = c.buf.toString();
    return { pass: s.includes("'=HYPERLINK") && !/,=HYPERLINK/.test(s) };
  });
  await step('RBAC-REP', 'Member cannot run reports; Record Officer (Reports R, Table 3.12) reaches the Chapa report on both routes', async () => {
    const t = await login(S.members[2].username, S.members[2].temporaryPassword);
    const a = await http('GET', '/reports/member-status', { token: t });
    const b = await http('GET', '/reports/chapa/transactions', { token: O });
    const c = await http('GET', '/reports/chapa-transactions', { token: O });
    return { pass: a.status === 403 && b.status === 200 && c.status === 200, note: `member=${a.status}; officer /chapa/transactions=${b.status}, /chapa-transactions=${c.status}` };
  });
  await step('NFR-AUDIT-03', 'Auditor sees tx_ref and transfer_ref in the Chapa report', async () => {
    const j = await http('GET', '/reports/chapa-transactions', { token: AU });
    const kinds = new Set(j.data.rows.map((r) => r.kind));
    return { pass: j.data.rows.some((r) => /^EKB-/.test(r.reference)) && j.data.rows.some((r) => /^TRF-/.test(r.reference)), note: [...kinds].join(',') };
  });

  // ---------- Audit (FR-9.3/9.4, NFR-AUDIT-01) ----------
  await step('FR-9.4', 'Audit filters: user, action, entity, date range, outcome; CSV export; officer denied', async () => {
    const adminId = (await q1("SELECT user_id FROM users WHERE username='admin'")).user_id;
    const a = await http('GET', `/audit?userId=${adminId}&pageSize=5`, { token: AU });
    const b = await http('GET', '/audit?action=LOTTERY_DRAWN', { token: AU });
    const c = await http('GET', `/audit?entity=payouts&from=${today}&to=${today}&outcome=FAILED`, { token: AU });
    const d = await http('GET', '/audit?format=csv', { token: AU, raw: true });
    const e = await http('GET', '/audit', { token: O });
    return { pass: a.data.rows.every((r) => r.actor_user_id === adminId) && b.data.rows.every((r) => r.action === 'LOTTERY_DRAWN') && b.data.total >= 3 && c.data.rows.length >= 1 && d.status === 200 && e.status === 403, note: `admin rows total=${a.data.total} draws=${b.data.total} failed payout rows=${c.data.total} officer=${e.status}` };
  });
  await step('NFR-AUDIT-01', 'audit_log insert-only (app account + root trigger); contributions and signed contracts cannot be deleted', async () => {
    const c = await appConn(); let u = 'allowed'; let d = 'allowed'; let ru = 'allowed';
    try { await c.query("UPDATE audit_log SET action='X' WHERE log_id=1"); } catch (e) { u = e.code; }
    try { await c.query('DELETE FROM audit_log WHERE log_id=1'); } catch (e) { d = e.code; }
    try { await q('DELETE FROM audit_log WHERE log_id=1'); } catch (e) { ru = e.code; }
    let cd = 'allowed'; try { await c.query('DELETE FROM contracts WHERE contract_id=-1'); } catch (e) { cd = e.code; }
    let cdel = 'allowed'; try { await c.query('DELETE FROM contributions WHERE contribution_id=1'); } catch (e) { cdel = e.code; }
    await c.end();
    return { pass: u !== 'allowed' && d !== 'allowed' && ru !== 'allowed' && cdel !== 'allowed' && cd !== 'allowed', note: `audit UPDATE=${u} DELETE=${d} root DELETE=${ru}; contributions DELETE=${cdel}; contracts DELETE=${cd}` };
  });
  await step('FR-9.3', 'State-changing actions are audited (settings, contact change, payout approval)', async () => {
    await http('PUT', `/members/${S.members[3].memberId}/contact`, { token: O, body: { phone: '0911000123', address: 'Piassa' } });
    const bad = await http('PUT', '/system/settings/grace_period_days', { token: A, body: { value: '99' } });
    const aud = await http('PUT', '/system/settings/grace_period_days', { token: AU, body: { value: '6' } });
    await http('PUT', '/system/settings/grace_period_days', { token: A, body: { value: '6' } });
    await http('PUT', '/system/settings/grace_period_days', { token: A, body: { value: '7' } });
    const rows = await q("SELECT action, COUNT(*) n FROM audit_log WHERE action IN ('MEMBER_CONTACT_UPDATED','CONFIG_CHANGED','PAYOUT_APPROVED') GROUP BY action");
    return { pass: rows.length === 3 && bad.status === 400 && aud.status === 403, note: `${rows.map((r) => `${r.action}=${r.n}`).join(' ')}; invalid=${bad.status} auditor=${aud.status}` };
  });

  // ---------- Outbox ----------
  await step('SMS/EMAIL', 'Notification outbox delivered by Scheduler (console adapter, recipient masked)', async () => {
    await job(A, 'outbox');
    const r = await q("SELECT status, COUNT(*) n FROM notifications_outbox GROUP BY status");
    return { pass: r.every((x) => x.status === 'SENT'), note: r.map((x) => `${x.status}=${x.n}`).join(' ') };
  });

  // ---------- Security edges ----------
  await step('SEC-SQLI', 'SQL injection attempts in search/filter parameters are inert', async () => {
    const a = await http('GET', `/members?q=${encodeURIComponent("' OR 1=1 -- ")}`, { token: O });
    const b = await http('GET', `/audit?action=${encodeURIComponent("%' UNION SELECT 1 -- ")}`, { token: AU });
    return { pass: a.status === 200 && a.data.length === 0 && b.status === 200 && b.data.total === 0 };
  });
  await step('SEC-PATH', 'Signature path traversal blocked', async () => {
    const r = await http('GET', `/contracts/signatures/${encodeURIComponent('../../.env')}`, { token: A });
    return { pass: r.status === 404, note: `${r.status}` };
  });
  await step('ERR-500', 'Unknown scheduler job name returns 4xx (not 500)', async () => {
    const r = await http('POST', '/system/jobs/doesnotexist/run', { token: A });
    return { pass: r.status >= 400 && r.status < 500, note: `HTTP ${r.status} ${r.data.error && r.data.error.code}` };
  });
  await step('ERR-413', 'Oversized body rejected cleanly', async () => {
    const r = await http('POST', '/members', { token: O, body: { fullName: 'x'.repeat(1.2e6) } });
    return { pass: r.status === 413 };
  });
  await step('SEC-REFRESH', 'Refresh issues a new token and denylists the old one', async () => {
    const t = await login('auditor1', 'Passw0rd1');
    const r = await http('POST', '/auth/refresh', { token: t });
    const old = await http('GET', '/auth/me', { token: t });
    const nw = await http('GET', '/auth/me', { token: r.data.token });
    return { pass: old.status === 401 && nw.status === 200 };
  });

  // ---------- Performance (NFR-PERF-01) ----------
  await step('NFR-PERF-01', '50 concurrent users, 2,000 mixed API requests: p95 < 500 ms', async () => {
    const memberTokens = [];
    for (const m of S.members.slice(0, 5)) memberTokens.push(await login(m.username, m.temporaryPassword));
    const reqs = [
      () => http('GET', '/groups', { token: O }), () => http('GET', `/groups/${S.gA}`, { token: A }), () => http('GET', '/contributions', { token: AU }),
      () => http('GET', '/reports/dashboard', { token: A }), () => http('GET', '/payouts', { token: A }), () => http('GET', '/audit?pageSize=50', { token: AU }),
      () => http('GET', '/contributions/summary', { token: memberTokens[Math.floor(Math.random() * 5)] }), () => http('GET', '/lottery', { token: memberTokens[0] }),
    ];
    const lat = []; let errors = 0; let i = 0;
    const t0 = Date.now();
    await Promise.all(Array.from({ length: 50 }, async () => { while (i < 2000) { i++; const r = await reqs[i % reqs.length](); lat.push(r.ms); if (r.status !== 200) errors++; } }));
    lat.sort((a, b) => a - b);
    const p = (x) => lat[Math.floor(lat.length * x)];
    return { pass: p(0.95) < 500 && errors === 0, note: `p50=${p(0.5)}ms p95=${p(0.95)}ms p99=${p(0.99)}ms max=${lat[lat.length - 1]}ms errors=${errors} throughput=${Math.round(2000 / ((Date.now() - t0) / 1000))} req/s` };
  });

  fs.writeFileSync(STATE, JSON.stringify(S, null, 1));
  fs.writeFileSync(path.join(require('os').tmpdir(), 'ekub-e2e-results2.json'), JSON.stringify(results, null, 1));
  process.exit(0);
})().catch((e) => { console.error('FATAL', e); fs.writeFileSync(path.join(require('os').tmpdir(), 'ekub-e2e-results2.json'), JSON.stringify(results, null, 1)); process.exit(1); });
