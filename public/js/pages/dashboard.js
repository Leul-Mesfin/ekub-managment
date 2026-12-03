/** Role dashboards for Admin, Record Officer and Auditor. */
import { api } from '../api.js';
import { initShell } from '../shell.js';
import { h, clear, fmt, kpi, card, table, badge, pageHead, loading, alertBox } from '../ui.js';

const { user, main } = await initShell({ roles: ['ADMIN', 'RECORD_OFFICER', 'AUDITOR'], active: 'dashboard' });
clear(main, loading());

function activityTable(rows) {
  return table([
    { label: 'Timestamp', render: (r) => h('span', { class: 'nowrap', text: fmt.datetime(r.occurred_at) }) },
    { label: 'User', render: (r) => r.username || fmt.label(r.actor_type) },
    { label: 'Action', render: (r) => `${fmt.label(r.action)}${r.target_entity ? ` - ${r.target_entity} #${r.target_id || ''}` : ''}` },
    { label: 'Status', render: (r) => badge(r.outcome) },
  ], rows, { empty: 'No activity recorded yet.' });
}

try {
  const [dash, groups, rounds] = await Promise.all([
    api('/reports/dashboard'),
    api('/groups'),
    user.role !== 'AUDITOR' ? api('/rounds/open') : Promise.resolve([]),
  ]);
  const k = dash.kpis;
  const body = [];

  if (user.role === 'ADMIN') {
    body.push(pageHead('Overview Dashboard', 'Operational command centre for the Addis Digital Ekub Association.', [
      h('a', { class: 'btn', href: '/admin/groups.html?new=1', text: 'New Ekub group' }),
      h('a', { class: 'btn primary', href: '/admin/payouts.html', text: 'Review payouts' }),
    ]));
    const alerts = [];
    if (k.failed_payouts > 0) alerts.push(alertBox('error', 'Payout transfers failed.', `${k.failed_payouts} Chapa transfer(s) need manual resolution in the payout queue.`));
    if (k.contested_rounds > 0) alerts.push(alertBox('warning', 'Contested rounds.', `${k.contested_rounds} round(s) had no eligible members at draw time. Resolve them in Lottery Draws.`));
    if (alerts.length) body.push(h('div', { class: 'stack' }, alerts));
    body.push(h('div', { class: 'grid grid-5' },
      kpi('Total active members', k.active_members, { tone: 'blue', href: '/admin/members.html' }),
      kpi('Active groups', k.active_groups, { tone: 'green', href: '/admin/groups.html' }),
      kpi('Funds pooled this cycle', fmt.etb(k.pooled_this_cycle, false), { tone: 'amber', prefix: 'ETB', hint: `${fmt.etb(k.contributions_this_month)} this month` }),
      kpi('Pending payouts', k.pending_payouts, { tone: 'violet', href: '/admin/payouts.html', hint: `${k.pending_draws} round(s) ready for draw` }),
      kpi('Flagged for review', k.flagged_members, { tone: k.flagged_members ? 'red' : '', href: '/admin/blacklist.html', hint: 'Blacklist review (BR-B-01)' })));
    body.push(h('div', { class: 'split' },
      card('Recent System Activity', activityTable(dash.activity), { actions: [h('a', { class: 'btn sm', href: '/admin/audit.html', text: 'Full audit log' })] }),
      card('Current rounds', table([
        { label: 'Group', key: 'group_name' },
        { label: 'Round', render: (r) => `${r.round_number} / ${r.total_rounds}` },
        { label: 'Pool', num: true, render: (r) => fmt.etb(r.pool_total) },
        { label: 'Status', render: (r) => badge(r.status) },
      ], rounds, { empty: 'No rounds are collecting.', onRow: (r) => { location.href = `/admin/group.html?id=${r.group_id}`; } }))));
  } else if (user.role === 'RECORD_OFFICER') {
    body.push(pageHead('Officer Dashboard', 'Daily contribution collection and member services.', [
      h('a', { class: 'btn', href: '/officer/register.html', text: 'Register member' }),
      h('a', { class: 'btn primary', href: '/officer/record-contribution.html', text: 'Record contribution' }),
    ]));
    if (k.cash_payouts_waiting > 0) body.push(alertBox('warning', 'Cash payouts approved.', `${k.cash_payouts_waiting} payout(s) are approved for cash disbursement.`));
    body.push(h('div', { class: 'grid grid-4' },
      kpi('Contributions (24 h)', k.contributions_24h, { tone: 'blue', hint: fmt.etb(k.amount_24h) }),
      kpi('Open rounds', k.open_rounds, { tone: 'green' }),
      kpi('Chapa checkouts pending', k.pending_checkouts, { tone: 'amber', href: '/officer/payments.html' }),
      kpi('Overdue contributions', k.overdue_contributions, { tone: k.overdue_contributions ? 'red' : '' })));
    body.push(card('Rounds collecting contributions', table([
      { label: 'Group', key: 'group_name' },
      { label: 'Round', render: (r) => `${r.round_number} / ${r.total_rounds}` },
      { label: 'Due date', render: (r) => fmt.date(r.due_date) },
      { label: 'Fixed amount', num: true, render: (r) => fmt.etb(r.contribution_amount) },
      { label: 'Pool total', num: true, render: (r) => fmt.etb(r.pool_total) },
      { label: 'Status', render: (r) => badge(r.status) },
      { label: '', cls: 'actions', render: (r) => h('a', { class: 'btn sm primary', href: `/officer/record-contribution.html?roundId=${r.round_id}`, text: 'Record' }) },
    ], rounds, { empty: 'No rounds are open.' })));
  } else {
    body.push(pageHead('Audit Dashboard', 'Independent, read-only view of all financial records (BR-A-02).'));
    body.push(h('div', { class: 'grid grid-4' },
      kpi('Total collected', fmt.etb(k.total_collected, false), { tone: 'green', prefix: 'ETB', href: '/auditor/contributions.html' }),
      kpi('Total disbursed', fmt.etb(k.total_disbursed, false), { tone: 'blue', prefix: 'ETB', href: '/auditor/payouts.html' }),
      kpi('Chapa deposits / transfers', `${k.chapa_deposits} / ${k.chapa_transfers}`, { tone: 'amber', href: '/auditor/chapa.html' }),
      kpi('Lottery draws', k.draws, { tone: 'violet', href: '/auditor/lottery.html' })));
    body.push(h('div', { class: 'grid grid-3' },
      kpi('Voided contributions', k.voided_contributions, { hint: 'Each void carries an audit reason' }),
      kpi('Audit entries (24 h)', k.audit_24h),
      kpi('Failed events (7 days)', k.failed_events_7d, { tone: k.failed_events_7d ? 'red' : '', href: '/auditor/audit.html?outcome=FAILED' })));
    body.push(card('Recent System Activity', activityTable(dash.activity), { actions: [h('a', { class: 'btn sm', href: '/auditor/audit.html', text: 'Full audit log' })] }));
  }

  body.push(card('Ekub groups', table([
    { label: 'Name', key: 'name' },
    { label: 'Cycle', render: (g) => fmt.label(g.cycle_interval) },
    { label: 'Contribution', num: true, render: (g) => fmt.etb(g.contribution_amount) },
    { label: 'Members', num: true, render: (g) => `${g.member_count} / ${g.max_members}` },
    { label: 'Progress', render: (g) => (g.total_rounds ? `${g.rounds_drawn} of ${g.total_rounds} drawn` : `Starts ${fmt.date(g.start_date)}`) },
    { label: 'Status', render: (g) => badge(g.status) },
  ], groups, { empty: 'No groups have been created yet.', onRow: (g) => { location.href = `${user.role === 'ADMIN' ? '/admin' : user.role === 'AUDITOR' ? '/auditor' : '/officer'}/group.html?id=${g.group_id}`; } })));

  clear(main, ...body);
} catch (e) {
  clear(main, alertBox('error', 'Could not load the dashboard.', e.message));
}
