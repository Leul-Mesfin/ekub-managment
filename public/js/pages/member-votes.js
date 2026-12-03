/** Member: group votes in my groups - vote YES or NO on giving a round to a member in need. */
import { api } from '../api.js';
import { initShell } from '../shell.js';
import { h, clear, fmt, card, badge, pageHead, loading, alertBox, toast, confirmDialog, dl } from '../ui.js';

const { main } = await initShell({ roles: ['MEMBER'], active: 'votes' });

function bar(v) {
  const yes = Number(v.yes_votes); const no = Number(v.no_votes); const total = Number(v.eligible_voters);
  const b = h('div', { class: 'vote-bar' }, h('div', { class: 'yes' }), h('div', { class: 'no' }));
  b.children[0].style.width = `${(yes / total) * 100}%`;
  b.children[1].style.width = `${(no / total) * 100}%`;
  return h('div', { class: 'stack' }, b, h('div', { class: 'small muted', text: `${yes} YES and ${no} NO so far, out of ${total} voters. ${v.required} YES votes are needed (${v.threshold_percent}%).` }));
}

async function vote(v, choice) {
  const text = choice === 'YES'
    ? `Vote YES: ${v.nominee_name} receives round ${v.round_number} of ${v.group_name} without a lottery draw. Votes cannot be changed.`
    : `Vote NO: round ${v.round_number} should be decided by the normal lottery draw. Votes cannot be changed.`;
  if (!(await confirmDialog(`Vote ${choice}`, text, { confirmLabel: `Vote ${choice}`, kind: choice === 'YES' ? 'success' : 'danger' }))) return;
  try {
    const r = await api(`/votes/${v.vote_id}/ballot`, { method: 'POST', body: { choice } });
    toast(r.status === 'OPEN' ? 'Your vote was recorded.' : `Your vote was recorded. The vote is now ${r.status.toLowerCase()}.`, 'success', 7000);
    render();
  } catch (e) { toast(e.message, 'error'); }
}

function voteCard(v) {
  const open = v.status === 'OPEN' && new Date(v.closes_at) > new Date();
  let action;
  if (v.is_nominee) action = alertBox('info', null, 'Your group is voting on giving this round to you. You do not vote.');
  else if (v.my_choice) action = h('p', null, 'You voted ', badge(v.my_choice), '.');
  else if (open) action = h('div', { class: 'vote-actions' },
    h('button', { class: 'btn success', type: 'button', text: 'Vote YES', onclick: () => vote(v, 'YES') }),
    h('button', { class: 'btn danger', type: 'button', text: 'Vote NO', onclick: () => vote(v, 'NO') }));
  else action = h('p', { class: 'muted', text: 'You did not vote.' });
  return h('section', { class: 'card vote-card' },
    h('div', { class: 'card-head' }, h('div', null, h('h2', { text: `${v.group_name}: round ${v.round_number}` }), h('p', { text: `Proposed: give this round to ${v.nominee_name}` })), badge(v.status)),
    h('div', { class: 'card-body stack' },
      dl([['Reason', v.reason], ['Round due', fmt.date(v.due_date)], ['Voting closes (EAT)', fmt.datetime(v.closes_at)]]),
      bar(v),
      action));
}

async function render() {
  clear(main, loading());
  try {
    const votes = await api('/votes');
    const open = votes.filter((v) => v.status === 'OPEN');
    const past = votes.filter((v) => v.status !== 'OPEN');
    clear(main,
      pageHead('Group Votes', 'Sometimes a member faces an emergency. Your group can agree to give them the next round instead of drawing a winner.'),
      open.length ? h('div', null, open.map(voteCard)) : card(null, h('div', { class: 'empty', text: 'There is no open vote in your groups.' })),
      past.length ? h('div', null, h('h2', { text: 'Past votes' }), past.map(voteCard)) : null);
    const pastTitle = main.querySelector('h2:not(.card h2)');
    if (pastTitle) pastTitle.style.margin = '8px 0 12px';
  } catch (e) { clear(main, alertBox('error', 'Could not load votes.', e.message)); }
}
render();
