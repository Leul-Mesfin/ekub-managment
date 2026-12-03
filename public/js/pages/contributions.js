/** Contribution ledger: Admin (with void) and Auditor (read-only, FR-4.7). */
import { api, download } from '../api.js';
import { initShell } from '../shell.js';
import { h, clear, fmt, card, table, badge, pageHead, loading, alertBox, modal, field, input, select, showErrors, formData, toast } from '../ui.js';

const { user, main } = await initShell({ roles: ['ADMIN', 'AUDITOR'], active: 'contributions' });
const groups = await api('/groups');

const f = {
  groupId: select('groupId', [{ value: '', label: 'All groups' }, ...groups.map((g) => ({ value: g.group_id, label: g.name }))]),
  status: select('status', [{ value: '', label: 'All statuses' }, ...['ON_TIME', 'LATE', 'OVERDUE', 'VOIDED', 'PENDING_PAYMENT', 'ABANDONED'].map((s) => ({ value: s, label: fmt.label(s) }))]),
  method: select('method', [{ value: '', label: 'All methods' }, { value: 'CHAPA', label: 'Chapa' }, { value: 'MANUAL', label: 'Cash' }]),
  txRef: input('txRef', { placeholder: 'Chapa tx_ref' }),
  from: input('from', { type: 'date' }),
  to: input('to', { type: 'date' }),
};
const results = h('div');
const query = () => ({ groupId: f.groupId.value, status: f.status.value, method: f.method.value, txRef: f.txRef.value.trim(), from: f.from.value, to: f.to.value, includeTransient: '1' });

function voidModal(c) {
  const form = h('form', { novalidate: true, class: 'stack' },
    alertBox('warning', 'Receipts are never deleted.', 'Voiding marks this contribution and its receipt VOIDED with your reason. Optionally issue a replacement with the corrected amount (BR-C-04).'),
    field('Audit reason', h('textarea', { class: 'input', name: 'reason' }), { name: 'reason' }),
    field('Replacement amount (ETB)', input('replacementAmount', { inputmode: 'decimal', placeholder: 'Leave empty for no replacement' }), { name: 'replacementAmount', optional: true }));
  modal({ title: `Void contribution ${c.receipt_number || `#${c.contribution_id}`}`, body: form, actions: [{ label: 'Cancel' }, { label: 'Void contribution', kind: 'danger', onClick: async () => {
    try {
      const r = await api(`/contributions/${c.contribution_id}/void`, { method: 'POST', body: formData(form) });
      toast(r.replacement ? `Voided. Replacement receipt ${r.replacement.receiptNumber} issued.` : 'Contribution voided.', 'success');
      load();
    } catch (e) { e.handled = true; if (!showErrors(form, e)) toast(e.message, 'error'); return true; }
  } }] });
}

async function load() {
  clear(results, loading());
  try {
    const rows = await api('/contributions', { query: query() });
    const total = rows.filter((r) => ['ON_TIME', 'LATE'].includes(r.status)).reduce((s, r) => s + Number(r.amount), 0);
    clear(results,
      h('div', { class: 'card-body small muted', text: `${rows.length} record(s). Recorded total ${fmt.etb(total)}.` }),
      table([
        { label: 'Receipt', render: (c) => (c.receipt_number ? h('a', { href: '#', onclick: (e) => { e.preventDefault(); download(`/contributions/receipts/${c.receipt_number}/pdf`, `${c.receipt_number}.pdf`).catch((err) => toast(err.message, 'error')); }, text: c.receipt_number }) : '-') },
        { label: 'Member', render: (c) => `${c.full_name} (${fmt.memberCode(c.member_id)})` },
        { label: 'Group', key: 'group_name' }, { label: 'Round', key: 'round_number' },
        { label: 'Amount', num: true, render: (c) => fmt.etb(c.amount) },
        { label: 'Penalty', num: true, render: (c) => (Number(c.penalty_amount) ? fmt.etb(c.penalty_amount) : '-') },
        { label: 'Method', render: (c) => (c.payment_method ? badge(c.payment_method) : '-') },
        { label: 'Chapa tx_ref', render: (c) => (c.chapa_tx_ref ? h('span', { class: 'mono', text: c.chapa_tx_ref }) : '-') },
        { label: 'Paid (EAT)', render: (c) => fmt.datetime(c.paid_at) },
        { label: 'Recorded by', render: (c) => c.recorded_by_username || (c.payment_method === 'CHAPA' ? 'Chapa webhook' : '-') },
        { label: 'Status', render: (c) => (c.status === 'VOIDED' ? h('span', { title: c.void_reason || '' }, badge('VOIDED')) : badge(c.status)) },
        user.role === 'ADMIN' ? { label: '', cls: 'actions', render: (c) => (['ON_TIME', 'LATE', 'OVERDUE'].includes(c.status) ? h('button', { class: 'btn sm', type: 'button', text: 'Void', onclick: () => voidModal(c) }) : '') } : null,
      ].filter(Boolean), rows, { empty: 'No contributions match the filters.' }));
  } catch (e) { clear(results, alertBox('error', null, e.message)); }
}

Object.values(f).forEach((el) => el.addEventListener('change', load));
clear(main,
  pageHead('Contributions', user.role === 'AUDITOR' ? 'Read-only contribution histories for all members, including Chapa transaction references.' : 'All recorded contributions. Voiding requires an audit reason.',
    [h('button', { class: 'btn', type: 'button', text: 'Export CSV', onclick: () => download('/contributions', 'contributions.csv', { ...query(), format: 'csv' }).catch((e) => toast(e.message, 'error')) })]),
  card(null, h('div', null, h('div', { class: 'card-body' }, h('div', { class: 'filters' },
    field('Group', f.groupId), field('Status', f.status), field('Method', f.method), field('Chapa reference', f.txRef), field('From', f.from), field('To', f.to))), results)));
load();
