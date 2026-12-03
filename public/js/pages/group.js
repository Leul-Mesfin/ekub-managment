/** Group detail: parameters, roster with current-round status (FR-3.3), rounds and lifecycle actions. */
import { api, download } from '../api.js';
import { initShell, roleBase } from '../shell.js';
import { h, clear, fmt, card, table, badge, pageHead, loading, alertBox, modal, field, input, showErrors, formData, toast, qs, dl, confirmDialog, select } from '../ui.js';

const { user, main } = await initShell({ roles: ['ADMIN', 'RECORD_OFFICER', 'AUDITOR'], active: 'groups' });
const base = roleBase(user.role);
const id = Number(qs('id'));
const isAdmin = user.role === 'ADMIN';

async function act(fn, ok) {
  try { await fn(); if (ok) toast(ok, 'success'); await render(); } catch (e) { toast(e.message, 'error'); }
}

function textModal(title, label, hint, submitLabel, onSubmit) {
  const f = h('form', { novalidate: true }, field(label, h('textarea', { class: 'input', name: 'text' }), { name: 'comment', hint }));
  modal({ title, body: f, actions: [{ label: 'Cancel' }, { label: submitLabel, kind: 'primary', onClick: async () => {
    try { await onSubmit(formData(f).text); await render(); } catch (e) { e.handled = true; if (!showErrors(f, e)) toast(e.message, 'error'); return true; }
  } }] });
}

async function editGroup(g) {
  const { groupForm } = await import('./group-form.js');
  const form = groupForm(g);
  modal({ title: 'Edit group parameters', body: form, actions: [{ label: 'Cancel' }, { label: 'Save changes', kind: 'primary', onClick: async () => {
    try { await api(`/groups/${id}`, { method: 'PUT', body: formData(form) }); toast('Group updated.', 'success'); await render(); } catch (e) { e.handled = true; if (!showErrors(form, e)) toast(e.message, 'error'); return true; }
  } }] });
}

async function drawRound(r) {
  const preview = await api(`/lottery/${r.round_id}/eligible`);
  const ok = await confirmDialog('Run lottery draw', h('div', null,
    h('p', { text: `${preview.count} member(s) are eligible for round ${r.round_number}. The winner is selected with a cryptographically secure random seed; the seed, eligible list and SHA-256 hash are stored permanently.` }),
    preview.count === 0 ? alertBox('warning', null, 'No eligible members. The round will be marked CONTESTED.') : null), { confirmLabel: 'Run draw' });
  if (!ok) return;
  await act(async () => {
    const out = await api(`/lottery/${r.round_id}/draw`, { method: 'POST' });
    if (out.contested) toast('No eligible members. Round marked CONTESTED.', 'error');
    else toast(`Winner: ${out.winnerName}${out.earlyWinner ? ' (early winner, guarantor required)' : ''}.`, 'success', 8000);
  });
}

async function render() {
  clear(main, loading());
  try {
    const [{ group: g, roster, rounds }, rules] = await Promise.all([api(`/groups/${id}`), api(`/system/rules/group/${id}`).catch(() => [])]);
    const rule = (k) => rules.find((r) => r.key === k) || {};
    const src = (k) => (rule(k).source === 'GROUP' ? h('span', { class: 'badge blue', text: 'This group' }) : h('span', { class: 'badge gray', text: 'Default' }));
    const ruleRow = (label, k, text) => [label, h('span', null, `${text} `, src(k))];
    const actions = [];
    if (isAdmin && g.status === 'OPEN') {
      actions.push(h('button', { class: 'btn', type: 'button', text: 'Edit parameters', onclick: () => editGroup(g) }));
      actions.push(h('button', { class: 'btn primary', type: 'button', text: 'Start group now', onclick: async () => {
        if (await confirmDialog('Start group', `Starting freezes the parameters and creates ${g.member_count} rounds (one per member). New members can no longer join. Continue?`, { confirmLabel: 'Start group' })) {
          await act(() => api(`/groups/${id}/start`, { method: 'POST' }), 'Group started. Round 1 is open.');
        }
      } }));
    }
    if (user.role !== 'MEMBER') {
      actions.push(h('button', { class: 'btn', type: 'button', text: 'Summary PDF', onclick: () => download(`/reports/group/${id}/summary`, `group-${id}-summary.pdf`, { format: 'pdf' }).catch((e) => toast(e.message, 'error')) }));
    }

    const rosterTable = table([
      { label: 'Member', render: (m) => h('a', { href: `${base}/member.html?id=${m.member_id}`, text: m.full_name }) },
      { label: 'ID', render: (m) => fmt.memberCode(m.member_id) },
      { label: 'State', render: (m) => badge(m.state) },
      { label: 'Current round', render: (m) => (m.membership_status === 'EXITED' ? badge('EXITED') : m.current_round_status ? badge(m.current_round_status) : '-') },
      { label: 'Paid this round', num: true, render: (m) => fmt.etb(m.current_round_paid) },
      { label: 'Won', render: (m) => (m.has_won ? badge('WON', 'Won') : '-') },
      { label: 'Payout account', render: (m) => (m.chapa_account_verified ? badge('VERIFIED') : badge('PENDING', 'Unverified')) },
    ], roster, { empty: 'No members assigned yet. Register members from the Record Officer portal.' });

    const roundTable = table([
      { label: 'Round', key: 'round_number' },
      { label: 'Due date', render: (r) => fmt.date(r.due_date) },
      { label: 'Pool total', num: true, render: (r) => fmt.etb(r.pool_total) },
      { label: 'Status', render: (r) => badge(r.status) },
      { label: 'Winner', render: (r) => r.winner_name || '-' },
      { label: '', cls: 'actions', render: (r) => {
        const b = [];
        if (user.role === 'RECORD_OFFICER' && ['OPEN', 'COLLECTING'].includes(r.status)) b.push(h('a', { class: 'btn sm primary', href: `/officer/record-contribution.html?roundId=${r.round_id}`, text: 'Record' }));
        if (isAdmin && r.status === 'READY_FOR_DRAW') b.push(h('button', { class: 'btn sm primary', type: 'button', text: 'Run draw', onclick: () => drawRound(r) }));
        if (isAdmin && r.status === 'CONTESTED') b.push(h('button', { class: 'btn sm', type: 'button', text: 'Resolve', onclick: () => textModal('Resolve contested round', 'Resolution', 'Describe how the dispute was resolved. The round returns to READY FOR DRAW.', 'Resolve', (t) => api(`/rounds/${r.round_id}/resolve`, { method: 'POST', body: { comment: t } })) }));
        if (isAdmin && r.status === 'PAID_OUT') b.push(h('button', { class: 'btn sm', type: 'button', text: 'Close round', onclick: async () => { if (await confirmDialog('Close round', `Close round ${r.round_number}?`)) act(() => api(`/rounds/${r.round_id}/close`, { method: 'POST' }), 'Round closed.'); } }));
        if (user.role === 'AUDITOR' && r.winner_member_id) b.push(h('a', { class: 'btn sm', href: `/auditor/lottery.html?roundId=${r.round_id}`, text: 'Verify' }));
        return b.length ? b : '';
      } },
    ], rounds, { empty: g.status === 'OPEN' ? `Rounds are created when the group starts on ${fmt.date(g.start_date)}.` : 'No rounds.' });

    clear(main,
      pageHead(g.name, `${fmt.label(g.cycle_interval)} Ekub - ${fmt.etb(g.contribution_amount)} per member per cycle`, actions),
      h('div', { class: 'grid grid-4' },
        h('div', { class: 'card kpi' }, h('div', { class: 'label', text: 'Status' }), h('div', { class: 'value' }, badge(g.status)), h('div', { class: 'hint', text: g.frozen_at ? `Frozen ${fmt.datetime(g.frozen_at)}` : 'Parameters editable' })),
        h('div', { class: 'card kpi blue' }, h('div', { class: 'label', text: 'Members' }), h('div', { class: 'value', text: `${g.member_count} / ${g.max_members}` })),
        h('div', { class: 'card kpi green' }, h('div', { class: 'label', text: 'Current pool' }), h('div', { class: 'value', text: g.current_pool_total !== null ? fmt.etb(g.current_pool_total) : '-' }), h('div', { class: 'hint', text: g.current_round_number ? `Round ${g.current_round_number}` : '' })),
        h('div', { class: 'card kpi violet' }, h('div', { class: 'label', text: 'Draws completed' }), h('div', { class: 'value', text: `${g.rounds_drawn} / ${g.total_rounds || '-'}` }))),
      card('Group parameters', h('div', { class: 'card-body' }, dl([
        ['Contribution amount', fmt.etb(g.contribution_amount)], ['Cycle interval', fmt.label(g.cycle_interval)], ['Maximum members', g.max_members],
        ['Start date', fmt.date(g.start_date)], ['Created by', g.created_by_username], ['Created', fmt.datetime(g.created_at)],
        ['Next due date', g.next_due_date ? fmt.date(g.next_due_date) : '-'], ['Closed', g.closed_at ? fmt.datetime(g.closed_at) : '-'],
      ]))),
      rules.length ? card('Business rules for this group', h('div', { class: 'card-body' }, dl([
        ruleRow('Grace period', 'grace_period_days', `${rule('grace_period_days').value} day(s)`),
        ruleRow('Late penalty', Number(rule('penalty_fixed_amount').value) > 0 ? 'penalty_fixed_amount' : 'penalty_rate_bp', Number(rule('penalty_fixed_amount').value) > 0 ? `${fmt.etb(rule('penalty_fixed_amount').value)} per late cycle` : `${Number(rule('penalty_rate_bp').value) / 100}% of the contribution per late cycle`),
        ruleRow('Early winner threshold', 'early_winner_percent', `First ${rule('early_winner_percent').value}% of rounds need a guarantor`),
        ruleRow('Group vote approval', 'vote_threshold_percent', `${rule('vote_threshold_percent').value}% of members must vote YES`),
        ruleRow('Group vote duration', 'vote_duration_days', `${rule('vote_duration_days').value} day(s)`),
      ])), { subtitle: isAdmin ? 'Change these in Settings > Business rules, choosing this group.' : null }) : null,
      card('Member roster', rosterTable, { subtitle: 'Active members and their contribution status for the current round.' }),
      card('Rounds', roundTable, { subtitle: 'SCHEDULED, OPEN, COLLECTING, READY FOR DRAW, DRAWN, AWAITING PAYOUT, PAID OUT, CLOSED' }));
  } catch (e) {
    clear(main, alertBox('error', 'Could not load this group.', e.message));
  }
}
render();
