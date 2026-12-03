/** UC-05 Initiate Chapa Payment: choose what to pay, then redirect to Chapa checkout (NFR-USE-04). */
import { api } from '../api.js';
import { initShell } from '../shell.js';
import { h, clear, fmt, card, table, badge, pageHead, loading, alertBox, toast, busy, qs } from '../ui.js';

const { main } = await initShell({ roles: ['MEMBER'], active: 'pay' });
clear(main, loading());

async function pay(btn, roundId) {
  await busy(btn, async () => {
    const r = await api('/contributions/initiate', { method: 'POST', body: { roundId } });
    location.href = r.checkoutUrl;
  });
}

try {
  const summary = await api('/contributions/summary');
  const items = summary.flatMap((s) => s.payable.map((p) => ({ ...p, group: s.group })));
  const preselect = Number(qs('roundId'));
  const body = [pageHead('Pay Contribution', 'Pay securely with telebirr, CBE Birr, bank transfer or debit card through Chapa.')];
  if (!items.length) {
    body.push(card(null, h('div', { class: 'card-body stack' }, alertBox('success', 'You are up to date.', 'You have no contribution due right now.'),
      h('div', { class: 'small muted', text: summary.length ? `Next due date: ${fmt.date(summary.map((s) => s.nextDueDate).filter(Boolean).sort()[0]) || '-'}` : '' }))));
  } else {
    if (items.some((i) => i.overdue)) body.push(alertBox('warning', 'Overdue contributions include a late penalty.', 'The penalty is 5% of the contribution amount for each cycle the payment is late (BR-C-03).'));
    body.push(card('Amounts due', table([
      { label: 'Group', render: (p) => p.group.name },
      { label: 'Round', key: 'roundNumber' },
      { label: 'Due date', render: (p) => fmt.date(p.dueDate) },
      { label: 'Contribution', num: true, render: (p) => fmt.etb(p.outstanding) },
      { label: 'Penalty', num: true, render: (p) => (p.penalty ? fmt.etb(p.penalty) : '-') },
      { label: 'Total', num: true, render: (p) => h('strong', { text: fmt.etb(p.outstanding + p.penalty) }) },
      { label: 'Status', render: (p) => (p.overdue ? badge('OVERDUE') : p.inGrace ? badge('LATE', 'Late (grace period)') : badge('OPEN', 'Due')) },
      { label: '', cls: 'actions', render: (p) => { const b = h('button', { class: `btn sm ${p.roundId === preselect ? 'primary' : 'primary'}`, type: 'button', text: 'Pay with Chapa' }); b.addEventListener('click', () => pay(b, p.roundId)); return b; } },
    ], items)));
    body.push(card('How it works', h('div', { class: 'card-body' }, h('ol', { class: 'small' },
      h('li', { text: 'You are redirected to the Chapa checkout page to complete the payment.' }),
      h('li', { text: 'When Chapa confirms the charge, your contribution is recorded and a receipt with the Chapa reference is issued automatically.' }),
      h('li', { text: 'A checkout that is not completed within 24 hours expires and nothing is recorded.' })))));
  }
  clear(main, ...body);
} catch (e) {
  clear(main, alertBox('error', 'Could not load amounts due.', e.message));
}
