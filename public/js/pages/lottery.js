/**
 * Lottery: Admin runs draws for READY_FOR_DRAW rounds and resolves CONTESTED ones;
 * all roles see results (FR-5.5); the Auditor recomputes the SHA-256 hash and the
 * seed-selected winner to verify draw integrity (Lottery Verification API).
 */
import { api, download } from '../api.js';
import { initShell } from '../shell.js';
import { h, clear, fmt, card, table, badge, pageHead, loading, alertBox, modal, field, showErrors, formData, toast, qs, confirmDialog, dl, select } from '../ui.js';

const { user, main } = await initShell({ roles: ['ADMIN', 'RECORD_OFFICER', 'AUDITOR', 'MEMBER'], active: 'lottery' });
const isAdmin = user.role === 'ADMIN';
const canVerify = ['ADMIN', 'AUDITOR'].includes(user.role);

async function verify(roundId) {
  try {
    const v = await api(`/lottery/${roundId}/verify`);
    const ok = v.hashMatches && v.winnerMatchesSeed;
    modal({
      title: `Verify draw - ${v.groupName}, round ${v.roundNumber}`,
      wide: true,
      body: h('div', { class: 'stack' },
        alertBox(ok ? 'success' : 'error', ok ? 'Draw integrity verified.' : 'Verification failed.',
          ok ? 'The recomputed SHA-256 hash matches the stored hash, and the stored seed selects the recorded winner.' : 'The stored record does not reproduce. Escalate to the Equb Manager.'),
        v.voteId ? alertBox('info', `Awarded by group vote #${v.voteId}.`, `No random draw was held: the group voted to give this round to the winner. The seed is SHA-256("vote|${v.voteId}|round|winner") - ${v.voteSeedMatches ? 'it matches the stored seed' : 'it DOES NOT match the stored seed'}. The ballots are listed under Group Votes.`) : null,
        dl([
          ['Winner', `${v.winnerName} (${fmt.memberCode(v.winnerMemberId)})`],
          ['Drawn', `${fmt.datetime(v.drawnAt)} by ${v.triggeredBy === 'VOTE' ? 'group vote' : fmt.label(v.triggeredBy)}`],
          ['Early winner', v.earlyWinner ? 'Yes' : 'No'],
          ['Eligible members', h('span', { class: 'mono', text: v.eligibleMemberIds.map(fmt.memberCode).join(', ') })],
          ['Seed', h('span', { class: 'mono', text: v.seed })],
          ['Hash input', h('span', { class: 'mono', text: v.canonicalInput })],
          ['Stored hash', h('span', { class: 'mono', text: v.storedHash })],
          ['Recomputed hash', h('span', { class: 'mono', text: v.recomputedHash })],
          ['Hash matches', badge(v.hashMatches ? 'SUCCESS' : 'FAILED', v.hashMatches ? 'Yes' : 'No')],
          ['Seed selects member', `${fmt.memberCode(v.seedSelectedMemberId)} - ${v.winnerMatchesSeed ? 'matches the recorded winner' : 'DOES NOT match'}`],
        ]),
        h('p', { class: 'small muted', text: 'Method: hash = SHA-256(round_id | eligible ids | seed | winner_id). Winner index = first value of SHA-256(seed || counter) (48-bit) below the largest multiple of n, modulo n.' })),
    });
  } catch (e) { toast(e.message, 'error'); }
}

async function draw(r) {
  const preview = await api(`/lottery/${r.round_id}/eligible`);
  if (!(await confirmDialog('Run lottery draw', `${preview.count} eligible member(s) for ${r.group_name} round ${r.round_number}. Run the draw now?`, { confirmLabel: 'Run draw' }))) return;
  try {
    const out = await api(`/lottery/${r.round_id}/draw`, { method: 'POST' });
    if (out.contested) toast('No eligible members. Round marked CONTESTED and Admin notified.', 'error', 8000);
    else toast(`${out.awardedByVote ? 'Awarded by group vote to' : 'Winner:'} ${out.winnerName}${out.earlyWinner ? ' - early winner, guarantor required' : ''}. Payout queued.`, 'success', 9000);
  } catch (e) { toast(e.message, 'error'); }
  render();
}

function resolve(r) {
  const f = h('form', { novalidate: true }, field('Resolution', h('textarea', { class: 'input', name: 'comment' }), { name: 'comment', hint: 'Recorded in the audit log. The round returns to READY FOR DRAW.' }));
  modal({ title: `Resolve ${r.group_name} round ${r.round_number}`, body: f, actions: [{ label: 'Cancel' }, { label: 'Resolve', kind: 'primary', onClick: async () => {
    try { await api(`/rounds/${r.round_id}/resolve`, { method: 'POST', body: formData(f) }); toast('Round returned to READY FOR DRAW.', 'success'); render(); } catch (e) { e.handled = true; if (!showErrors(f, e)) toast(e.message, 'error'); return true; }
  } }] });
}

async function render() {
  clear(main, loading());
  try {
    const parts = [];
    const results = await api('/lottery');
    if (isAdmin) {
      const pending = await api('/rounds', { query: { status: 'READY_FOR_DRAW,CONTESTED' } });
      parts.push(pageHead('Lottery Draws', 'Draws run automatically at the configured draw time once all contributions are finalized (BR-L-04). The Admin may also run a ready draw as witness.'));
      parts.push(card('Rounds ready for draw', table([
        { label: 'Group', key: 'group_name' }, { label: 'Round', render: (r) => `${r.round_number} / ${r.total_rounds}` },
        { label: 'Due date', render: (r) => fmt.date(r.due_date) }, { label: 'Pool', num: true, render: (r) => fmt.etb(r.pool_total) },
        { label: 'Status', render: (r) => badge(r.status) },
        { label: '', cls: 'actions', render: (r) => (r.status === 'CONTESTED' ? h('button', { class: 'btn sm', type: 'button', text: 'Resolve dispute', onclick: () => resolve(r) }) : h('button', { class: 'btn sm primary', type: 'button', text: 'Run draw', onclick: () => draw(r) })) },
      ], pending, { empty: 'No rounds are waiting for a draw.' })));
    } else if (user.role === 'AUDITOR') {
      parts.push(pageHead('Lottery Verification', 'Recompute each draw\'s SHA-256 hash and seed-selected winner from the stored record.',
        [h('button', { class: 'btn', type: 'button', text: 'Export log (CSV)', onclick: () => download('/reports/lottery-log', 'lottery-log.csv', { format: 'csv' }) })]));
    } else {
      parts.push(pageHead('Lottery Results', user.role === 'MEMBER' ? 'Winners of the draws in your groups. Each draw is recorded permanently and can be independently verified by the Auditor.' : 'Results of all lottery draws.'));
    }
    let groupFilter = null;
    if (user.role === 'MEMBER') {
      const groups = [...new Map(results.map((r) => [r.group_id, r.group_name])).entries()];
      if (groups.length > 1) {
        groupFilter = select('g', [{ value: '', label: 'All my groups' }, ...groups.map(([v, l]) => ({ value: v, label: l }))]);
      }
    }
    const rowsFor = (rows) => table([
      { label: 'Group', key: 'group_name' }, { label: 'Round', key: 'round_number' },
      { label: 'Winner', render: (r) => (user.role === 'MEMBER' && r.winner_member_id === user.memberId ? h('strong', { text: `${r.winner_name} (you)` }) : r.winner_name) },
      { label: 'Drawn (EAT)', render: (r) => fmt.datetime(r.drawn_at) },
      { label: 'Eligible', num: true, key: 'eligible_count' },
      { label: 'Pool', num: true, render: (r) => fmt.etb(r.pool_total) },
      { label: 'How', render: (r) => (r.triggered_by === 'VOTE' ? badge('VOTE', 'Group vote') : badge('SCHEDULED', 'Lottery')) },
      { label: 'Early', render: (r) => (r.is_early_winner ? badge('EARLY', 'Early') : '-') },
      { label: 'Result hash', render: (r) => h('span', { class: 'mono', title: r.result_hash, text: `${r.result_hash.slice(0, 16)}...` }) },
      canVerify ? { label: '', cls: 'actions', render: (r) => h('button', { class: 'btn sm', type: 'button', text: 'Verify', onclick: () => verify(r.round_id) }) } : null,
    ].filter(Boolean), rows, { empty: 'No draws have taken place yet.' });
    const holder = h('div', null, rowsFor(results));
    if (groupFilter) groupFilter.addEventListener('change', () => clear(holder, rowsFor(results.filter((r) => !groupFilter.value || String(r.group_id) === groupFilter.value))));
    parts.push(card('Draw results', holder, { actions: groupFilter ? [groupFilter] : null }));
    clear(main, ...parts);
    if (canVerify && qs('roundId')) verify(Number(qs('roundId')));
  } catch (e) {
    clear(main, alertBox('error', 'Could not load lottery data.', e.message));
  }
}
render();
