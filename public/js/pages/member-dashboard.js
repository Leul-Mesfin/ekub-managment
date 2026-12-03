/** Member Portal dashboard (Figure 2.19): balance, group, cycle progress, recent contributions. */
import { api, download } from '../api.js';
import { initShell } from '../shell.js';
import { h, clear, fmt, card, table, badge, loading, alertBox, toast } from '../ui.js';

const { main } = await initShell({ roles: ['MEMBER'], active: 'dashboard' });
clear(main, loading());

const receiptLink = (n) => (n ? h('a', { href: '#', onclick: (e) => { e.preventDefault(); download(`/contributions/receipts/${n}/pdf`, `${n}.pdf`).catch((err) => toast(err.message, 'error')); } }, `${n} `, h('span', { class: 'small', text: '(PDF)' })) : '-');

try {
  const [me, summary, recent, payouts] = await Promise.all([
    api('/members/me'), api('/contributions/summary'), api('/contributions'), api('/payouts'),
  ]);
  const sel = new URLSearchParams(location.search).get('group');
  const groups = summary.filter((s) => s.group.status !== 'CLOSED' || summary.length === 1);
  const current = groups.find((s) => String(s.group.group_id) === sel) || groups[0] || summary[0];

  const body = [];
  const status = current ? current.lotteryStatus : 'NONE';
  body.push(h('div', { class: 'page-head' },
    h('div', null, h('p', { class: 'muted', text: 'Welcome back,' }),
      h('h1', null, me.full_name, ' ', current ? badge(status === 'INELIGIBLE_OVERDUE' ? 'OVERDUE' : status === 'WON' ? 'AWARDED' : status, status === 'ELIGIBLE' ? 'Eligible' : null) : null),
      h('p', { class: 'small muted', text: `Member ID ${me.member_code}` })),
    h('div', { class: 'page-actions' },
      summary.length > 1 ? h('select', { class: 'input', 'aria-label': 'Select group', onchange: (e) => { location.search = `?group=${e.target.value}`; } },
        summary.map((s) => h('option', { value: s.group.group_id, selected: current && s.group.group_id === current.group.group_id, text: s.group.name }))) : null,
      h('a', { class: 'btn primary', href: '/member/pay.html', text: 'Pay contribution' }))));

  const pendingGuarantor = payouts.find((p) => p.is_early_winner && ['PENDING_APPROVAL', 'CANCELLED', 'DISBURSEMENT_FAILED'].includes(p.status));
  if (pendingGuarantor && !(me.contracts || []).some((c) => c.status === 'SIGNED' && c.guarantor_signed_at)) {
    body.push(alertBox('warning', 'Guarantor required.', h('span', null, 'You won an early round. Your payout is released only after a guarantor co-signs. ', h('a', { href: '/member/guarantor.html', text: 'Nominate a guarantor' }))));
  }
  if (me.state === 'BLACKLISTED') body.push(alertBox('error', 'Your membership is blacklisted.', 'Contact the Equb Manager at the Merkato office.'));
  if (current && current.payable.some((p) => p.overdue)) body.push(alertBox('error', 'You have an overdue contribution.', 'Overdue members are not eligible for the lottery draw, and a late penalty accrues each cycle until it is paid.'));

  if (!current) {
    body.push(card(null, h('div', { class: 'empty', text: 'You are not assigned to any Ekub group yet.' })));
  } else {
    const g = current.group;
    const pct = current.totalRounds ? Math.round((current.roundsDrawn / current.totalRounds) * 100) : 0;
    const bar = h('span');
    bar.style.width = `${pct}%`;
    body.push(h('div', { class: 'grid grid-3' },
      h('div', { class: 'card kpi' }, h('div', { class: 'label', text: 'Running balance' }),
        h('div', { class: 'value', text: fmt.etb(current.cumulativePaid) }),
        h('div', { class: 'hint', text: `${current.contributionsRecorded} contribution(s) recorded${current.penaltiesPaid ? `, ${fmt.etb(current.penaltiesPaid)} penalties paid` : ''}` }),
        current.pending ? h('div', { class: 'hint' }, 'Pending: ', h('strong', { text: fmt.etb(current.pending) })) : null),
      h('div', { class: 'card kpi' }, h('div', { class: 'label', text: 'My group' }),
        h('div', { class: 'value' }, h('span', { text: g.name })),
        h('div', { class: 'hint', text: `${fmt.etb(g.contribution_amount)} / ${g.cycle_interval === 'WEEKLY' ? 'week' : 'month'} - ${current.totalRounds || '-'} members` }),
        h('div', { class: 'hint' }, 'Next due: ', h('strong', { text: current.nextDueDate ? fmt.date(current.nextDueDate) : '-' })),
        current.penaltyRule ? h('div', { class: 'hint', text: `Late penalty: ${current.penaltyRule} per late cycle, after ${current.graceDays} day(s) grace` }) : null),
      h('div', { class: 'card kpi' }, h('div', { class: 'label', text: 'Cycle progress' }),
        h('div', { class: 'value', text: current.totalRounds ? `Round ${current.currentRound || current.roundsDrawn} / ${current.totalRounds}` : 'Not started' }),
        h('div', { class: 'progress' }, bar),
        h('div', { class: 'hint', text: current.wonRound ? `You won round ${current.wonRound}.` : current.totalRounds ? `${current.totalRounds - current.roundsDrawn} round(s) remaining` : `Starts ${fmt.date(g.start_date)}` }))));
    body[body.length - 1].querySelectorAll('.value')[1].style.fontSize = '20px';

    if (current.payable.length) {
      body.push(card('Amounts due', table([
        { label: 'Round', key: 'roundNumber' },
        { label: 'Due date', render: (p) => fmt.date(p.dueDate) },
        { label: 'Contribution', num: true, render: (p) => fmt.etb(p.outstanding) },
        { label: 'Late penalty', num: true, render: (p) => (p.penalty ? fmt.etb(p.penalty) : '-') },
        { label: 'Status', render: (p) => (p.overdue ? badge('OVERDUE') : p.inGrace ? badge('LATE', 'In grace period') : badge('OPEN', 'Due')) },
        { label: '', cls: 'actions', render: (p) => h('a', { class: 'btn sm primary', href: `/member/pay.html?roundId=${p.roundId}`, text: 'Pay now' }) },
      ], current.payable)));
    }
  }

  const rows = recent.filter((r) => !current || r.group_id === current.group.group_id).slice(0, 5);
  body.push(card('Recent contributions', table([
    { label: 'Date', render: (r) => fmt.date(r.paid_at || r.due_date) },
    { label: 'Round', key: 'round_number' },
    { label: 'Amount', num: true, render: (r) => fmt.etb(r.amount) },
    { label: 'Status', render: (r) => badge(r.status) },
    { label: 'Receipt', render: (r) => receiptLink(r.receipt_number) },
  ], rows, { empty: 'No contributions recorded yet.' }), { actions: [h('a', { class: 'btn sm ghost', href: '/member/history.html', text: 'View full history' })] }));

  clear(main, ...body);
} catch (e) {
  clear(main, alertBox('error', 'Could not load your dashboard.', e.message));
}
