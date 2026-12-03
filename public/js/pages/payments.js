/**
 * Chapa payments: Record Officer reconciliation screen (Table 1.1 mitigation for
 * webhook delivery failure) and Auditor Chapa transaction report.
 */
import { api, download } from '../api.js';
import { initShell } from '../shell.js';
import { h, clear, fmt, card, table, badge, pageHead, loading, alertBox, field, input, toast, busy } from '../ui.js';

const isAuditorPage = location.pathname.startsWith('/auditor/');
const { user, main } = await initShell({ roles: ['RECORD_OFFICER', 'ADMIN', 'AUDITOR'], active: isAuditorPage ? 'chapa' : 'payments' });

async function reconcile(btn, txRef) {
  await busy(btn, async () => {
    const r = await api(`/contributions/payments/${encodeURIComponent(txRef)}/reconcile`, { method: 'POST' });
    toast(r.status === 'CONFIRMED' ? `Payment confirmed with Chapa. Receipt issued.` : `Chapa reports this payment as not completed (${fmt.label(r.status)}).`, r.status === 'CONFIRMED' ? 'success' : 'info');
    render();
  });
}

async function render() {
  clear(main, loading());
  try {
    if (user.role === 'AUDITOR') {
      const from = input('from', { type: 'date' });
      const to = input('to', { type: 'date' });
      const out = h('div');
      const load = async () => {
        clear(out, loading());
        const r = await api('/reports/chapa/transactions', { query: { from: from.value, to: to.value } });
        clear(out, table(r.columns.map((c) => ({ label: c.label, num: c.align === 'right', render: (x) => (c.key === 'reference' ? h('span', { class: 'mono', text: x.reference || '-' }) : c.key === 'status' ? badge(x.status) : x[c.key]) })), r.rows, { empty: 'No Chapa transactions.' }));
      };
      [from, to].forEach((el) => el.addEventListener('change', load));
      const exp = (format) => download('/reports/chapa/transactions', `chapa-transactions.${format}`, { from: from.value, to: to.value, format }).catch((e) => toast(e.message, 'error'));
      clear(main,
        pageHead('Chapa Transactions', 'All deposit references (tx_ref) and payout transfer references (transfer_ref), stored permanently (NFR-AUDIT-03).',
          [h('button', { class: 'btn', type: 'button', text: 'Export CSV', onclick: () => exp('csv') }), h('button', { class: 'btn primary', type: 'button', text: 'Export PDF', onclick: () => exp('pdf') })]),
        card(null, h('div', null, h('div', { class: 'card-body' }, h('div', { class: 'filters' }, field('From', from), field('To', to))), out)));
      load();
      return;
    }
    const rows = await api('/contributions/payments/pending');
    const pending = rows.filter((r) => r.status === 'PENDING');
    clear(main,
      pageHead('Chapa Payments', 'Member checkouts initiated through Chapa. If a webhook was not received, check the payment with Chapa to reconcile it.'),
      alertBox('info', null, 'A contribution is recorded only when Chapa confirms the charge (BR-C-05). Checkouts not completed within 24 hours are marked ABANDONED automatically.'),
      card('Awaiting confirmation', table([
        { label: 'tx_ref', render: (r) => h('span', { class: 'mono', text: r.chapa_tx_ref }) },
        { label: 'Member', render: (r) => `${r.full_name} (${fmt.memberCode(r.member_id)})` },
        { label: 'Group / round', render: (r) => `${r.group_name} / ${r.round_number}` },
        { label: 'Amount', num: true, render: (r) => fmt.etb(r.amount) },
        { label: 'Initiated (EAT)', render: (r) => fmt.datetime(r.initiated_at) },
        { label: 'Expires', render: (r) => fmt.datetime(r.expires_at) },
        { label: '', cls: 'actions', render: (r) => { const b = h('button', { class: 'btn sm primary', type: 'button', text: 'Check with Chapa' }); b.addEventListener('click', () => reconcile(b, r.chapa_tx_ref)); return b; } },
      ], pending, { empty: 'No checkouts are waiting for confirmation.' })),
      card('Recent checkouts', table([
        { label: 'tx_ref', render: (r) => h('span', { class: 'mono', text: r.chapa_tx_ref }) },
        { label: 'Member', key: 'full_name' }, { label: 'Group / round', render: (r) => `${r.group_name} / ${r.round_number}` },
        { label: 'Amount', num: true, render: (r) => fmt.etb(r.amount) },
        { label: 'Initiated', render: (r) => fmt.datetime(r.initiated_at) }, { label: 'Confirmed', render: (r) => fmt.datetime(r.confirmed_at) },
        { label: 'Status', render: (r) => badge(r.status) },
      ], rows)));
  } catch (e) { clear(main, alertBox('error', 'Could not load payments.', e.message)); }
}
render();
