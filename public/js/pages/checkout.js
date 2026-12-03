/**
 * Local Chapa sandbox checkout (CHAPA_MODE=sandbox-sim). Stands in for the
 * hosted Chapa checkout page during development: the member chooses Telebirr,
 * CBE Birr, bank transfer or card, and a signed charge.success webhook is sent
 * to the API server exactly as Chapa would.
 */
import { h, clear, fmt, alertBox, busy } from '../ui.js';

const root = document.getElementById('app');
const txRef = new URLSearchParams(location.search).get('tx_ref');
const BASE = '/api/v1/chapa-sim';

async function load() {
  const res = await fetch(`${BASE}/checkout/${encodeURIComponent(txRef || '')}`);
  const data = await res.json();
  if (!res.ok) throw new Error((data.error && data.error.message) || 'Unknown checkout.');
  return data;
}

function frame(...body) {
  const logo = h('div', { class: 'auth-logo', text: 'C' });
  logo.style.background = '#7dc400';
  clear(root, h('div', { class: 'auth-page' }, h('div', { class: 'auth-card' }, logo,
    h('h1', { text: 'Chapa Checkout' }), h('p', { class: 'sub', text: 'Sandbox simulator - no real money is moved' }), ...body)));
}

(async () => {
  let info;
  try { info = await load(); } catch (e) { frame(alertBox('error', null, e.message)); return; }
  if (info.status !== 'PENDING') {
    frame(alertBox('info', null, `This checkout is ${info.status.toLowerCase()}.`), h('a', { class: 'btn block', href: info.returnUrl, text: 'Return to Ekub' }));
    return;
  }
  const methods = [['telebirr', 'telebirr'], ['cbebirr', 'CBE Birr'], ['bank', 'Bank transfer'], ['card', 'Debit card']];
  let chosen = 'telebirr';
  const list = h('div', { class: 'pay-methods' });
  const render = () => clear(list, methods.map(([v, label]) => {
    const radio = h('input', { type: 'radio', name: 'm', value: v, checked: v === chosen });
    const opt = h('label', { class: `pay-method${v === chosen ? ' selected' : ''}` }, radio, label);
    radio.addEventListener('change', () => { chosen = v; render(); });
    return opt;
  }));
  render();
  const pay = h('button', { class: 'btn primary block', type: 'button', text: `Pay ${fmt.etb(info.amount)}` });
  pay.style.marginTop = '18px';
  const cancel = h('a', { class: 'btn ghost block', href: info.returnUrl, text: 'Cancel and return' });
  cancel.style.marginTop = '8px';
  const msg = h('div');
  pay.addEventListener('click', () => busy(pay, async () => {
    const res = await fetch(`${BASE}/checkout/${encodeURIComponent(txRef)}/pay`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ method: chosen }) });
    const data = await res.json();
    if (!res.ok) { clear(msg, alertBox('error', null, (data.error && data.error.message) || 'Payment failed.')); return; }
    location.href = data.returnUrl;
  }));
  const summary = h('div', { class: 'receipt' },
    h('div', { class: 'row' }, h('span', { text: 'Merchant' }), h('span', { text: 'Addis Digital Ekub Association' })),
    h('div', { class: 'row' }, h('span', { text: 'Payer' }), h('span', { text: info.payer })),
    h('div', { class: 'row' }, h('span', { text: 'For' }), h('span', { text: info.description })),
    h('div', { class: 'row' }, h('span', { text: 'Reference' }), h('span', { class: 'mono', text: info.txRef })),
    h('div', { class: 'row' }, h('span', { text: 'Amount' }), h('strong', { text: fmt.etb(info.amount) })));
  summary.style.marginBottom = '16px';
  frame(summary, h('h3', { text: 'Choose a payment method' }), h('div', { class: 'small muted', text: ' ' }), list, msg, pay, cancel);
})();
