/**
 * Payouts. Admin: approval queue sorted by draw date (FR-7.1), approve via Chapa
 * Transfer API or for cash, reject, retry failures. Record Officer: disburse cash
 * payouts (UC-09). Auditor: read-only with transfer references. Member: own payouts.
 */
import { api, download, imageUrl } from '../api.js';
import { initShell } from '../shell.js';
import { h, clear, fmt, card, table, badge, pageHead, loading, alertBox, modal, field, showErrors, formData, toast, dl } from '../ui.js';

const { user, main } = await initShell({ roles: ['ADMIN', 'RECORD_OFFICER', 'AUDITOR', 'MEMBER'], active: 'payouts' });
const isAdmin = user.role === 'ADMIN';

function gateRow(ok, label, detail) {
  return h('div', { class: 'row' }, h('span', { text: label }), ok === null ? h('span', { class: 'muted', text: 'Not required' }) : badge(ok ? 'SUCCESS' : 'FAILED', ok ? 'Satisfied' : detail || 'Missing'));
}

function textAction(title, label, url, okMsg, kind = 'primary', key = 'reason') {
  const f = h('form', { novalidate: true }, field(label, h('textarea', { class: 'input', name: key }), { name: key }));
  modal({ title, body: f, actions: [{ label: 'Cancel' }, { label: title, kind, onClick: async () => {
    try { await api(url, { method: 'POST', body: formData(f) }); toast(okMsg, 'success'); render(); } catch (e) { e.handled = true; if (!showErrors(f, e)) toast(e.message, 'error'); return true; }
  } }] });
}

async function openDetail(p) {
  const d = await api(`/payouts/${p.payout_id}`);
  const x = d.payout;
  const g = d.gates;
  const sig = h('div');
  if (d.guarantor && d.guarantor.signatureRef && user.role !== 'MEMBER') {
    const img = h('img', { class: 'sig-img', alt: 'Guarantor signature' });
    imageUrl(`/contracts/signatures/${encodeURIComponent(d.guarantor.signatureRef)}`).then((u) => { img.src = u; }).catch(() => {});
    sig.appendChild(img);
  }
  const blocked = !g.lotteryRecorded || g.memberBlacklisted || (g.earlyWinner && !g.guarantorSigned);
  const body = h('div', { class: 'stack' },
    x.status === 'DISBURSEMENT_FAILED' ? alertBox('error', 'Chapa transfer failed.', x.failure_reason) : null,
    x.status === 'CANCELLED' ? alertBox('warning', 'Payout paused.', x.failure_reason) : null,
    h('div', { class: 'grid grid-2' },
      h('div', null, h('h3', { text: 'Winner' }), dl([
        ['Name', x.full_name], ['Member ID', fmt.memberCode(x.member_id)], ['Phone', x.phone], ['State', badge(x.member_state)],
        ['Payout account', d.account ? `${d.account.bankCode} ${d.account.accountNumberMasked} (${d.account.accountName})` : '-'],
      ])),
      h('div', null, h('h3', { text: 'Round' }), dl([
        ['Group', x.group_name], ['Round', x.round_number], ['Drawn', fmt.datetime(x.drawn_at)], ['Pool total', fmt.etb(x.pool_total)],
        ['Payout amount', h('strong', { text: fmt.etb(x.status === 'PENDING_APPROVAL' ? x.pool_total : x.amount) })], ['Status', badge(x.status)],
        ['Transfer ref', x.chapa_transfer_ref ? h('span', { class: 'mono', text: x.chapa_transfer_ref }) : '-'], ['Receipt', x.receipt_number || '-'],
      ]))),
    h('div', { class: 'receipt' }, h('h4', { text: 'Release conditions (BR-P-01)' }),
      gateRow(g.lotteryRecorded, 'Lottery result recorded'),
      gateRow(g.earlyWinner ? g.guarantorSigned : null, 'Guarantor co-signature (early winner)', 'Not signed'),
      gateRow(g.accountVerified, 'Payout account verified (Chapa)', 'Not verified'),
      gateRow(!g.memberBlacklisted, 'Winner not blacklisted', 'Blacklisted')),
    d.guarantor ? h('div', null, h('h3', { text: 'Guarantor' }), dl([['Name', d.guarantor.name], ['Phone', d.guarantor.phone], ['Co-signed', fmt.datetime(d.guarantor.signedAt)]]), sig) : null);
  body.querySelectorAll('h3').forEach((e) => { e.style.marginBottom = '8px'; });

  const actions = [{ label: 'Close' }];
  if (isAdmin && x.status === 'PENDING_APPROVAL') {
    actions.unshift({ label: 'Reject', kind: 'danger', onClick: () => textAction('Reject payout', 'Reason', `/payouts/${x.payout_id}/reject`, 'Payout rejected and paused.', 'danger') });
    if (!blocked) {
      actions.push({ label: 'Approve for cash', onClick: () => approve(x, 'CASH') });
      actions.push({ label: 'Approve and transfer via Chapa', kind: 'primary', onClick: () => approve(x, 'CHAPA') });
    }
  }
  if (isAdmin && x.status === 'DISBURSEMENT_FAILED') {
    actions.push({ label: 'Switch to cash', onClick: async () => { try { await api(`/payouts/${x.payout_id}/switch-to-cash`, { method: 'POST' }); toast('Payout switched to cash disbursement.', 'success'); render(); } catch (e) { toast(e.message, 'error'); } } });
    actions.push({ label: 'Retry Chapa transfer', kind: 'primary', onClick: () => approve(x, 'RETRY') });
  }
  if (isAdmin && x.status === 'APPROVED' && x.disbursement_method === 'CHAPA') {
    // An approved Chapa transfer that never completed (e.g. the server restarted). The server only
    // accepts this after a few minutes and reuses the same Chapa reference, so it cannot pay twice.
    actions.push({ label: 'Resume Chapa transfer', kind: 'primary', onClick: () => approve(x, 'RETRY') });
  }
  if (isAdmin && x.status === 'CANCELLED') actions.push({ label: 'Reopen', kind: 'primary', onClick: async () => { await api(`/payouts/${x.payout_id}/reopen`, { method: 'POST' }); toast('Payout returned to the queue.', 'success'); render(); } });
  if (['RECORD_OFFICER', 'ADMIN'].includes(user.role) && x.status === 'APPROVED' && x.disbursement_method === 'CASH') {
    actions.push({ label: 'Mark cash disbursed', kind: 'primary', onClick: () => textAction('Mark cash disbursed', 'Confirmation note', `/payouts/${x.payout_id}/disbursed`, 'Payout disbursed. Receipt issued.', 'primary', 'note') });
  }
  if (x.receipt_number) actions.unshift({ label: 'Download receipt', onClick: () => { download(`/contributions/receipts/${x.receipt_number}/pdf`, `${x.receipt_number}.pdf`); return true; } });
  modal({ title: `Payout #${x.payout_id}`, body, actions, wide: true });
  if (blocked && isAdmin && x.status === 'PENDING_APPROVAL') body.prepend(alertBox('warning', 'Approval is blocked.', g.earlyWinner && !g.guarantorSigned ? 'This is an early winner. The winner must nominate a guarantor who co-signs before approval (BR-G-03).' : 'One or more release conditions are not satisfied.'));
}

async function approve(x, method) {
  try {
    const res = method === 'RETRY'
      ? await api(`/payouts/${x.payout_id}/retry`, { method: 'POST' })
      : await api(`/payouts/${x.payout_id}/approve`, { method: 'POST', body: { method } });
    if (res.status === 'DISBURSED') toast(`Transfer confirmed by Chapa. Reference ${res.chapa_transfer_ref}.`, 'success', 8000);
    else if (res.status === 'DISBURSEMENT_FAILED') toast(`Chapa transfer failed: ${res.failure_reason}`, 'error', 9000);
    else toast('Payout approved for cash disbursement. A Record Officer will disburse it.', 'success');
  } catch (e) { toast(e.message, 'error'); }
  render();
}

const cols = [
  { label: '#', key: 'payout_id' },
  { label: 'Winner', key: 'full_name' },
  { label: 'Group', key: 'group_name' },
  { label: 'Round', key: 'round_number' },
  { label: 'Drawn', render: (p) => fmt.datetime(p.drawn_at) },
  { label: 'Amount', num: true, render: (p) => fmt.etb(p.status === 'PENDING_APPROVAL' ? p.pool_total : p.amount) },
  { label: 'Early', render: (p) => (p.is_early_winner ? badge('EARLY', 'Early winner') : '-') },
  { label: 'Method', render: (p) => (p.disbursement_method ? badge(p.disbursement_method) : '-') },
  { label: 'Status', render: (p) => badge(p.status) },
];

async function render() {
  clear(main, loading());
  try {
    if (user.role === 'MEMBER') {
      const rows = await api('/payouts');
      clear(main, pageHead('My Payouts', 'Lottery winnings are transferred to your verified account after the Equb Manager approves them.'),
        card(null, table([
          { label: 'Group', key: 'group_name' }, { label: 'Round', key: 'round_number' }, { label: 'Drawn', render: (p) => fmt.datetime(p.drawn_at) },
          { label: 'Amount', num: true, render: (p) => fmt.etb(p.status === 'PENDING_APPROVAL' ? p.pool_total : p.amount) },
          { label: 'Status', render: (p) => badge(p.status) },
          { label: 'Transfer ref', render: (p) => (p.chapa_transfer_ref ? h('span', { class: 'mono', text: p.chapa_transfer_ref }) : '-') },
          { label: 'Receipt', render: (p) => (p.receipt_number ? h('a', { href: '#', onclick: (e) => { e.preventDefault(); download(`/contributions/receipts/${p.receipt_number}/pdf`, `${p.receipt_number}.pdf`); }, text: p.receipt_number }) : '-') },
        ], rows, { empty: 'You have not won a draw yet.' })));
      return;
    }
    if (user.role === 'RECORD_OFFICER') {
      const [cash, all] = await Promise.all([api('/payouts', { query: { status: 'APPROVED' } }), api('/payouts')]);
      clear(main, pageHead('Cash Payouts', 'Payouts approved by the Admin for cash disbursement (UC-09).'),
        card('Awaiting cash disbursement', table(cols, cash.filter((p) => p.disbursement_method === 'CASH'), { empty: 'No cash payouts are waiting.', onRow: openDetail })),
        card('All payouts', table(cols, all, { onRow: openDetail })));
      return;
    }
    const [queue, all] = await Promise.all([api('/payouts/queue'), api('/payouts')]);
    const failed = all.filter((p) => p.status === 'DISBURSEMENT_FAILED');
    clear(main,
      pageHead(isAdmin ? 'Payout Queue' : 'Payouts', isAdmin ? 'Winners awaiting approval, sorted by draw date. Payouts are disbursed only after explicit approval (FR-7.2).' : 'All payouts with Chapa transfer references (read-only).'),
      failed.length ? alertBox('error', `${failed.length} transfer(s) failed.`, 'Open each failed payout to retry, correct the member\'s account, or switch to cash.') : null,
      card('Awaiting approval', table(cols, queue, { empty: 'No payouts are awaiting approval.', onRow: openDetail })),
      card('Payout history', table([...cols, { label: 'Transfer ref', render: (p) => (p.chapa_transfer_ref ? h('span', { class: 'mono', text: p.chapa_transfer_ref }) : '-') }], all, { onRow: openDetail }),
        { actions: [h('button', { class: 'btn sm', type: 'button', text: 'Export CSV', onclick: () => download('/reports/payout-history', 'payout-history.csv', { format: 'csv' }) })] }));
  } catch (e) {
    clear(main, alertBox('error', 'Could not load payouts.', e.message));
  }
}
render();
