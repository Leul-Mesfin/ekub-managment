/**
 * Record Contribution Payment (UC-04, Figure 2.18). Designed for speed: the group
 * context is pre-filled, members are found by typeahead, the amount defaults to
 * what the member owes, and the live pool total is shown.
 */
import { api, download } from '../api.js';
import { initShell } from '../shell.js';
import { h, clear, fmt, card, pageHead, loading, alertBox, field, input, select, showErrors, clearErrors, toast, busy, qs, confirmDialog, dl, badge } from '../ui.js';

const { main } = await initShell({ roles: ['RECORD_OFFICER', 'ADMIN'], active: 'record' });
clear(main, loading());

let openRounds = await api('/rounds/open');
const state = { round: null, member: null, payable: [], target: null };

const roundSel = select('roundId', [{ value: '', label: openRounds.length ? 'Select group and round' : 'No rounds are open' },
  ...openRounds.map((r) => ({ value: r.round_id, label: `${r.group_name} - Round ${r.round_number} (due ${fmt.date(r.due_date)})`, selected: String(r.round_id) === qs('roundId') }))]);
const search = input('q', { placeholder: 'Search by name or member ID...', autocomplete: 'off', disabled: true });
const list = h('div', { class: 'typeahead-list hidden', role: 'listbox' });
const details = h('div');
const amount = input('amount', { inputmode: 'decimal', placeholder: '0.00' });
const date = input('paymentDate', { type: 'date', value: fmt.todayEat(), max: fmt.todayEat() });
const obligationSel = select('obligation', []);
const obligationField = field('Paying for', obligationSel, { name: 'obligation' });
const confirmBtn = h('button', { class: 'btn primary block', type: 'button', text: 'Confirm Payment', disabled: true });
const preview = h('div', { class: 'receipt' }, h('h4', { text: 'Contribution receipt' }), h('p', { class: 'muted small', text: 'The receipt appears here after the payment is recorded.' }));
const poolBox = h('div', { class: 'kpi', text: '' });
const form = h('form', { novalidate: true, autocomplete: 'off' });

function renderPool() {
  if (!state.round) { clear(poolBox); return; }
  clear(poolBox, h('div', { class: 'label', text: 'Round pool total' }), h('div', { class: 'value', text: fmt.etb(state.round.pool_total) }),
    h('div', { class: 'hint', text: `${state.round.group_name}, round ${state.round.round_number} of ${state.round.total_rounds} - fixed rate ${fmt.etb(state.round.contribution_amount)}` }));
}

function pickRound() {
  state.round = openRounds.find((r) => String(r.round_id) === roundSel.value) || null;
  state.member = null;
  search.disabled = !state.round;
  search.value = '';
  clear(details);
  confirmBtn.disabled = true;
  renderPool();
  if (state.round) search.focus();
}
roundSel.addEventListener('change', pickRound);

let timer;
let active = -1;
let results = [];
search.addEventListener('input', () => {
  clearTimeout(timer);
  timer = setTimeout(async () => {
    const q = search.value.trim();
    if (!state.round || q.length < 1) { list.classList.add('hidden'); return; }
    results = (await api('/members', { query: { groupId: state.round.group_id, q } })).slice(0, 12);
    active = results.length ? 0 : -1;
    renderList();
  }, 180);
});
search.addEventListener('keydown', (e) => {
  if (list.classList.contains('hidden')) return;
  if (e.key === 'ArrowDown') { active = Math.min(active + 1, results.length - 1); renderList(); e.preventDefault(); }
  if (e.key === 'ArrowUp') { active = Math.max(active - 1, 0); renderList(); e.preventDefault(); }
  if (e.key === 'Enter') { e.preventDefault(); if (results[active]) choose(results[active]); }
  if (e.key === 'Escape') list.classList.add('hidden');
});
search.addEventListener('blur', () => setTimeout(() => list.classList.add('hidden'), 150));

function renderList() {
  clear(list, results.length ? results.map((m, i) => h('div', { class: `typeahead-item${i === active ? ' active' : ''}`, role: 'option', onmousedown: (e) => { e.preventDefault(); choose(m); } },
    h('span', { text: m.full_name }), h('span', { class: 'muted small', text: fmt.memberCode(m.member_id) }))) : h('div', { class: 'typeahead-item muted', text: 'No matching member in this group.' }));
  list.classList.remove('hidden');
}

async function choose(m) {
  list.classList.add('hidden');
  search.value = `${m.full_name} (${fmt.memberCode(m.member_id)})`;
  state.member = m;
  clear(details, loading());
  const summary = await api(`/contributions/summary/${m.member_id}`);
  const g = summary.find((s) => s.group.group_id === state.round.group_id);
  state.payable = g ? g.payable : [];
  clear(obligationSel, state.payable.map((p) => h('option', { value: p.roundId, text: `Round ${p.roundNumber} - ${fmt.etb(p.outstanding)}${p.penalty ? ` + ${fmt.etb(p.penalty)} penalty` : ''}${p.overdue ? ' (overdue)' : ''}` })));
  const pre = state.payable.find((p) => p.roundId === state.round.round_id) || state.payable[0];
  if (pre) obligationSel.value = String(pre.roundId);
  setTarget();
  clear(details, h('div', { class: 'card', }, h('div', { class: 'card-body' },
    h('div', { class: 'small muted', text: 'MEMBER DETAILS (READ-ONLY)' }),
    dl([
      ['Name', m.full_name], ['ID', fmt.memberCode(m.member_id)], ['Group', state.round.group_name], ['Fixed rate', fmt.etb(state.round.contribution_amount)],
      ['Running balance', g ? fmt.etb(g.cumulativePaid) : '-'], ['State', badge(m.state)],
    ]),
    !state.payable.length ? alertBox('success', null, 'This member has no outstanding contribution in this group.') : null)));
  details.querySelector('.small').style.marginBottom = '10px';
  confirmBtn.disabled = !state.payable.length;
  amount.focus();
  amount.select();
}

function setTarget() {
  state.target = state.payable.find((p) => String(p.roundId) === obligationSel.value) || null;
  amount.value = state.target ? fmt.etbInput(state.target.outstanding) : '';
  obligationField.classList.toggle('hidden', state.payable.length < 2);
}
obligationSel.addEventListener('change', setTarget);

async function submit(mode = 'EXACT') {
  clearErrors(form);
  if (!state.target) return;
  try {
    const r = await api('/contributions', { method: 'POST', body: { roundId: state.target.roundId, memberId: state.member.member_id, amount: amount.value, paymentDate: date.value, mode } });
    const first = r.contributions[0];
    toast(`Payment recorded. Receipt ${first.receiptNumber}.`, 'success');
    clear(preview, h('h4', { text: 'Contribution receipt' }),
      ...r.contributions.flatMap((c) => [
        row('Receipt No', c.receiptNumber), row('Member', state.member.full_name), row('Round', String(c.roundNumber)),
        row('Amount', fmt.etb(c.amount)), c.penalty ? row('Late penalty', fmt.etb(c.penalty)) : null, row('Date', fmt.date(date.value)),
        h('div', { class: 'row' }, h('span', { text: 'Status' }), badge(c.status === 'ON_TIME' ? 'CONFIRMED' : c.status, c.status === 'ON_TIME' ? 'Confirmed' : 'Late')),
        h('hr', { class: 'sep' }),
      ]),
      h('button', { class: 'btn block', type: 'button', text: 'Print Receipt', onclick: () => Promise.all(r.contributions.map((c) => download(`/contributions/receipts/${c.receiptNumber}/pdf`, `${c.receiptNumber}.pdf`))).catch((e) => toast(e.message, 'error')) }));
    openRounds = await api('/rounds/open');
    state.round = openRounds.find((x) => x.round_id === state.round.round_id) || { ...state.round, pool_total: r.poolTotal };
    renderPool();
    search.value = ''; clear(details); state.member = null; confirmBtn.disabled = true; amount.value = '';
    search.focus();
  } catch (e) {
    if (e.status === 409 && e.details && e.details.options) {
      const opt = e.details.options[0];
      const ok = await confirmDialog(opt === 'PARTIAL' ? 'Record as partial payment?' : 'Split across contributions?',
        opt === 'PARTIAL'
          ? `${e.message} Record ${fmt.etb(Math.round(Number(amount.value) * 100))} as a partial payment? The remaining balance stays outstanding.`
          : `${e.message} Split the amount across this round and the member's other outstanding rounds in this group?`,
        { confirmLabel: opt === 'PARTIAL' ? 'Record partial' : 'Split payment' });
      if (ok) return submit(opt);
      return;
    }
    if (!showErrors(form, e)) toast(e.message, 'error');
  }
}
const row = (k, v) => h('div', { class: 'row' }, h('span', { text: k }), h('span', { text: v }));
confirmBtn.addEventListener('click', () => busy(confirmBtn, () => submit()));

form.append(
  field('Group and round', roundSel, { name: 'roundId' }),
  h('div', { class: 'field typeahead' }, h('label', { text: 'Search Member' }), search, list),
  details,
  obligationField,
  h('div', { class: 'form-grid' },
    field('Payment Amount (ETB)', amount, { name: 'amount', hint: 'Defaults to the amount owed. Penalties are added automatically.' }),
    field('Payment Date', date, { name: 'paymentDate' })),
  confirmBtn);
form.querySelectorAll(':scope > *').forEach((el, i) => { if (i) el.style.marginTop = '14px'; });
form.addEventListener('submit', (e) => { e.preventDefault(); confirmBtn.click(); });

clear(main,
  pageHead('Record Contribution Payment', 'Record a cash contribution and issue a receipt. Members paying digitally use Chapa from the Member Portal.'),
  h('div', { class: 'split' },
    card(null, h('div', { class: 'card-body' }, form)),
    h('div', { class: 'stack' }, card(null, poolBox), card('Receipt preview', h('div', { class: 'card-body' }, preview)))));
pickRound();
