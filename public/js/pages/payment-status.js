/** Return page after Chapa checkout: polls payment status until confirmed (status polling fallback). */
import { api, download } from '../api.js';
import { initShell } from '../shell.js';
import { h, clear, fmt, card, pageHead, alertBox, dl, badge, loading, toast } from '../ui.js';

const { main } = await initShell({ roles: ['MEMBER'], active: 'pay' });
const txRef = new URLSearchParams(location.search).get('tx_ref');
const box = h('div');
clear(main, pageHead('Payment status', `Chapa reference ${txRef || '-'}`), box);

let tries = 0;
async function check() {
  tries++;
  try {
    const s = await api(`/contributions/payments/${encodeURIComponent(txRef)}`);
    const c = s.contribution;
    if (s.status === 'CONFIRMED') {
      clear(box, card(null, h('div', { class: 'card-body stack' },
        alertBox('success', 'Payment confirmed.', 'Chapa confirmed your payment and your contribution has been recorded.'),
        dl([['Group', c.group_name], ['Round', c.round_number], ['Amount', fmt.etb(c.amount)], ['Late penalty', Number(c.penalty_amount) ? fmt.etb(c.penalty_amount) : '-'],
          ['Status', badge(c.status)], ['Receipt', c.receipt_number], ['Chapa tx_ref', h('span', { class: 'mono', text: txRef })], ['Confirmed', fmt.datetime(c.paid_at)]]),
        h('div', { class: 'page-actions' },
          h('button', { class: 'btn', type: 'button', text: 'Download receipt', onclick: () => download(`/contributions/receipts/${c.receipt_number}/pdf`, `${c.receipt_number}.pdf`).catch((e) => toast(e.message, 'error')) }),
          h('a', { class: 'btn primary', href: '/member/dashboard.html', text: 'Back to dashboard' })))));
      return;
    }
    if (s.status === 'ABANDONED') {
      clear(box, alertBox('warning', 'Payment not completed.', 'This checkout expired without a confirmed payment. No contribution was recorded. You can start a new payment.'), h('a', { class: 'btn primary', href: '/member/pay.html', text: 'Pay contribution' }));
      return;
    }
    clear(box, card(null, h('div', { class: 'card-body stack' }, loading('Waiting for confirmation from Chapa...'),
      h('p', { class: 'small muted', text: 'Your contribution is recorded only after Chapa confirms the charge. If you closed the Chapa page without paying, the checkout will expire after 24 hours.' }),
      h('a', { class: 'btn', href: '/member/dashboard.html', text: 'Back to dashboard' }))));
    if (tries < 20) setTimeout(check, Math.min(1500 * tries, 6000));
  } catch (e) {
    clear(box, alertBox('error', 'Could not check the payment.', e.message));
  }
}
if (txRef) check(); else clear(box, alertBox('error', null, 'No payment reference was provided.'));
