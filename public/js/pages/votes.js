/**
 * Group Votes (Admin; read-only for Auditor) - change request 2026-12.
 * The Admin opens a vote to give a group's next round to one member (for example after an
 * emergency). Members vote in their portal; the group's threshold decides the outcome.
 */
import { api } from '../api.js';
import { initShell } from '../shell.js';
import { h, clear, fmt, card, table, badge, pageHead, loading, alertBox, modal, field, select, showErrors, formData, toast, confirmDialog } from '../ui.js';

const { user, main } = await initShell({ roles: ['ADMIN', 'AUDITOR'], active: 'votes' });
const isAdmin = user.role === 'ADMIN';

function tally(v) {
  const yes = Number(v.yes_votes); const no = Number(v.no_votes); const total = Number(v.eligible_voters);
  const bar = h('div', { class: 'vote-bar', title: `${yes} yes, ${no} no of ${total}` },
    h('div', { class: 'yes' }), h('div', { class: 'no' }));
  bar.children[0].style.width = `${(yes / total) * 100}%`;
  bar.children[1].style.width = `${(no / total) * 100}%`;
  return h('div', null, bar, h('div', { class: 'small muted', text: `${yes} yes, ${no} no of ${total} voters - ${v.required} YES needed (${v.threshold_percent}%)` }));
}

async function startVote() {
  const groups = await api('/groups', { query: { status: 'FROZEN' } });
  if (!groups.length) { toast('Votes can be held only in groups that have started.', 'error'); return; }
  const groupSel = select('groupId', [{ value: '', label: 'Select a group' }, ...groups.map((g) => ({ value: g.group_id, label: g.name }))]);
  const nominee = select('nomineeMemberId', [{ value: '', label: 'Select the group first' }], { disabled: true });
  const info = h('div');
  const f = h('form', { novalidate: true, class: 'stack' },
    field('Group', groupSel, { name: 'groupId' }),
    info,
    field('Member who should receive the round', nominee, { name: 'nomineeMemberId' }),
    field('Reason (members see this)', h('textarea', { class: 'input', name: 'reason', rows: 3, placeholder: 'For example: hospital costs after an accident. The family asked the group for help.' }), { name: 'reason' }));
  groupSel.addEventListener('change', async () => {
    clear(info); nominee.disabled = true;
    if (!groupSel.value) return;
    try {
      const c = await api('/votes/candidates', { query: { groupId: groupSel.value } });
      if (!c.round) { clear(info, alertBox('warning', null, 'This group has no round left to award.')); return; }
      clear(nominee, h('option', { value: '', text: 'Select a member' }), c.members.map((m) => h('option', { value: m.member_id, text: m.full_name })));
      nominee.disabled = false;
      clear(info, alertBox('info', `The vote is for round ${c.round.round_number} (due ${fmt.date(c.round.due_date)}).`,
        `${c.thresholdPercent}% of the other members must vote YES. Voting stays open ${c.durationDays} day(s). Change these in Settings for this group.`));
    } catch (e) { clear(info, alertBox('error', null, e.message)); }
  });
  modal({ title: 'Start a group vote', body: f, actions: [{ label: 'Cancel' }, { label: 'Start vote and notify members', kind: 'primary', onClick: async () => {
    try {
      const r = await api('/votes', { method: 'POST', body: formData(f) });
      toast(`Vote opened for round ${r.roundNumber}. ${r.voters} members were notified by email; ${r.required} YES votes are needed.`, 'success', 9000);
      render();
    } catch (e) { e.handled = true; if (!showErrors(f, e)) toast(e.message, 'error'); return true; }
  } }] });
}

async function ballots(v) {
  const rows = await api(`/votes/${v.vote_id}/ballots`);
  modal({ title: `Votes cast - ${v.group_name}, round ${v.round_number}`, body: table([
    { label: 'Member', key: 'full_name' }, { label: 'Vote', render: (b) => badge(b.choice) }, { label: 'When (EAT)', render: (b) => fmt.datetime(b.cast_at) },
  ], rows, { empty: 'Nobody has voted yet.' }) });
}

async function cancel(v) {
  if (!(await confirmDialog('Cancel vote', `Cancel the vote to give round ${v.round_number} of ${v.group_name} to ${v.nominee_name}? The round will be decided by the lottery. Members are notified.`, { confirmLabel: 'Cancel vote', kind: 'danger' }))) return;
  try { await api(`/votes/${v.vote_id}/cancel`, { method: 'POST' }); toast('Vote cancelled.', 'success'); render(); } catch (e) { toast(e.message, 'error'); }
}

async function render() {
  clear(main, loading());
  try {
    const votes = await api('/votes');
    clear(main,
      pageHead('Group Votes', 'When a member needs help, the group can agree to give them the next round instead of a lottery draw.',
        isAdmin ? [h('button', { class: 'btn primary', type: 'button', text: 'Start a vote', onclick: startVote })] : null),
      alertBox('info', 'How it works:', 'every other member of the group votes YES or NO in their portal. When enough members say YES (the group\'s threshold), the nominated member receives that round when it is complete, without a draw. If the threshold cannot be reached, or time runs out, the round goes to the normal lottery.'),
      card(null, table([
        { label: 'Group / round', render: (v) => h('div', null, h('strong', { text: v.group_name }), h('div', { class: 'small muted', text: `Round ${v.round_number}, due ${fmt.date(v.due_date)}` })) },
        { label: 'Nominee', render: (v) => h('div', null, h('strong', { text: v.nominee_name }), h('div', { class: 'small muted', text: v.reason })) },
        { label: 'Votes', render: (v) => tally(v) },
        { label: 'Status', render: (v) => badge(v.status) },
        { label: 'Closes (EAT)', render: (v) => fmt.datetime(v.closes_at) },
        { label: '', cls: 'actions', render: (v) => [
          h('button', { class: 'btn sm', type: 'button', text: 'Ballots', onclick: () => ballots(v) }),
          isAdmin && ['OPEN', 'APPROVED'].includes(v.status) ? h('button', { class: 'btn sm', type: 'button', text: 'Cancel', onclick: () => cancel(v) }) : null,
        ] },
      ], votes, { empty: 'No votes yet.' })));
  } catch (e) { clear(main, alertBox('error', 'Could not load votes.', e.message)); }
}
render();
