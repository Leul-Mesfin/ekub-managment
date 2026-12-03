/** FR-4.6: complete contribution history with receipts and Chapa references; downloadable. */
import { api, download } from '../api.js';
import { initShell } from '../shell.js';
import { h, clear, fmt, card, table, badge, pageHead, loading, alertBox, toast, kpi } from '../ui.js';

const { main } = await initShell({ roles: ['MEMBER'], active: 'history' });
clear(main, loading());

try {
  const [rows, summary] = await Promise.all([api('/contributions', { query: { includeTransient: '1' } }), api('/contributions/summary')]);
  const paid = summary.reduce((s, g) => s + g.cumulativePaid, 0);
  const pending = summary.reduce((s, g) => s + g.pending, 0);
  const pen = summary.reduce((s, g) => s + g.penaltiesPaid, 0);
  clear(main,
    pageHead('My History', 'Every contribution and receipt in chronological order.', [
      h('button', { class: 'btn', type: 'button', text: 'Download CSV', onclick: () => download('/contributions', 'my-contributions.csv', { format: 'csv' }).catch((e) => toast(e.message, 'error')) }),
    ]),
    h('div', { class: 'grid grid-3' },
      kpi('Cumulative paid', fmt.etb(paid), { tone: 'green' }),
      kpi('Cumulative pending', fmt.etb(pending), { tone: pending ? 'amber' : '', hint: 'Including any late penalties' }),
      kpi('Penalties paid', fmt.etb(pen))),
    card('Contributions and receipts', table([
      { label: 'Date (EAT)', render: (r) => fmt.datetime(r.paid_at || r.created_at) },
      { label: 'Group', key: 'group_name' },
      { label: 'Round', key: 'round_number' },
      { label: 'Due date', render: (r) => fmt.date(r.due_date) },
      { label: 'Amount', num: true, render: (r) => fmt.etb(r.amount) },
      { label: 'Penalty', num: true, render: (r) => (Number(r.penalty_amount) ? fmt.etb(r.penalty_amount) : '-') },
      { label: 'Method', render: (r) => (r.payment_method ? badge(r.payment_method) : '-') },
      { label: 'Chapa reference', render: (r) => (r.chapa_tx_ref ? h('span', { class: 'mono', text: r.chapa_tx_ref }) : '-') },
      { label: 'Status', render: (r) => badge(r.status) },
      { label: 'Receipt', render: (r) => (r.receipt_number ? h('a', { href: '#', onclick: (e) => { e.preventDefault(); download(`/contributions/receipts/${r.receipt_number}/pdf`, `${r.receipt_number}.pdf`).catch((err) => toast(err.message, 'error')); }, text: r.receipt_number }) : '-') },
    ], rows, { empty: 'No contributions yet.' })));
} catch (e) {
  clear(main, alertBox('error', 'Could not load your history.', e.message));
}
