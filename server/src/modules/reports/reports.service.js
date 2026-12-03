'use strict';
/**
 * Reports module (Table 3.4): group contribution summaries, member status
 * reports, Chapa transaction reports, lottery result logs and payout histories,
 * exportable to PDF and CSV (FR-9.1, FR-9.2). Reports only read.
 */
const repo = require('./reports.repository');
const { santimToEtbString } = require('../../core/money');
const { NotFoundError } = require('../../core/errors');

const etb = (v) => santimToEtbString(v);
const ts = (d) => (d ? new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Addis_Ababa', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(d)) : '');
const memberCode = (id) => `M-${String(id).padStart(5, '0')}`;

async function groupSummary({ groupId }) {
  const g = await repo.groupInfo(groupId);
  if (!g) throw new NotFoundError('Group not found.');
  const rounds = await repo.groupRounds(groupId);
  const totals = rounds.reduce((t, r) => ({ pool: t.pool + Number(r.pool_total), pen: t.pen + Number(r.penalties) }), { pool: 0, pen: 0 });
  return {
    title: `Group Contribution Summary - ${g.name}`,
    subtitle: `${g.cycle_interval} cycle, ETB ${etb(g.contribution_amount)} per member, ${g.max_members} max members, starts ${g.start_date}, status ${g.status}`,
    columns: [
      { key: 'round_number', label: 'Round', width: 0.6 }, { key: 'due_date', label: 'Due date' }, { key: 'status', label: 'Round status', width: 1.3 },
      { key: 'payers', label: 'Paid members', align: 'right' }, { key: 'late_count', label: 'Late', align: 'right', width: 0.6 }, { key: 'overdue_count', label: 'Overdue', align: 'right', width: 0.7 },
      { key: 'pool', label: 'Pool (ETB)', align: 'right' }, { key: 'pen', label: 'Penalties (ETB)', align: 'right' }, { key: 'winner_name', label: 'Winner', width: 1.4 }, { key: 'payout_status', label: 'Payout', width: 1.3 },
    ],
    rows: rounds.map((r) => ({ ...r, pool: etb(r.pool_total), pen: etb(r.penalties), winner_name: r.winner_name || '', payout_status: r.payout_status || '' })),
    totals: { round_number: 'Total', pool: etb(totals.pool), pen: etb(totals.pen) },
    extra: { members: (await repo.groupMembers(groupId)).map((m) => ({ ...m, paid_etb: etb(m.paid), overdue_etb: etb(m.overdue), penalties_etb: etb(m.penalties) })) },
  };
}

async function memberStatus({ memberId }) {
  const rows = await repo.memberStatus(memberId);
  if (memberId && !rows.length) throw new NotFoundError('Member not found.');
  return {
    title: memberId ? `Member Status Report - ${rows[0].full_name}` : 'Member Status Report - All Members',
    columns: [
      { key: 'code', label: 'Member ID', width: 0.9 }, { key: 'full_name', label: 'Name', width: 1.6 }, { key: 'state', label: 'State' },
      { key: 'groups_active', label: 'Groups', align: 'right', width: 0.6 }, { key: 'on_time', label: 'On time', align: 'right', width: 0.6 }, { key: 'late', label: 'Late', align: 'right', width: 0.5 },
      { key: 'overdue_count', label: 'Overdue', align: 'right', width: 0.6 }, { key: 'paid_etb', label: 'Paid (ETB)', align: 'right' }, { key: 'penalties_etb', label: 'Penalties (ETB)', align: 'right' },
      { key: 'overdue_etb', label: 'Owed (ETB)', align: 'right' }, { key: 'received_etb', label: 'Received (ETB)', align: 'right' },
    ],
    rows: rows.map((r) => ({ ...r, code: memberCode(r.member_id), paid_etb: etb(r.paid), penalties_etb: etb(r.penalties), overdue_etb: etb(r.overdue_amount), received_etb: etb(r.received) })),
  };
}

async function lotteryLog({ groupId }) {
  const rows = await repo.lotteryLog(groupId);
  return {
    title: 'Lottery Result Log',
    subtitle: 'Each draw stores its seed, eligible members and a SHA-256 result hash. Use the Auditor verification screen to recompute.',
    columns: [
      { key: 'group_name', label: 'Group', width: 1.2 }, { key: 'round_number', label: 'Round', width: 0.5 }, { key: 'winner_name', label: 'Winner', width: 1.3 },
      { key: 'drawn', label: 'Drawn (EAT)', width: 1.2 }, { key: 'triggered_by', label: 'Trigger', width: 0.8 }, { key: 'eligible_count', label: 'Eligible', align: 'right', width: 0.6 },
      { key: 'early', label: 'Early', width: 0.5 }, { key: 'result_hash', label: 'Result hash (SHA-256)', width: 3 },
    ],
    rows: rows.map((r) => ({ ...r, drawn: ts(r.drawn_at), early: r.is_early_winner ? 'Yes' : 'No' })),
  };
}

async function chapaTransactions({ from, to }) {
  const rows = await repo.chapaTransactions(from, to);
  return {
    title: 'Chapa Transaction Report',
    subtitle: `Deposits (tx_ref) and payout transfers (transfer_ref)${from || to ? `, ${from || 'start'} to ${to || 'today'}` : ''}`,
    columns: [
      { key: 'kind', label: 'Type', width: 0.8 }, { key: 'reference', label: 'Chapa reference', width: 2.2 }, { key: 'full_name', label: 'Member', width: 1.3 },
      { key: 'group_name', label: 'Group', width: 1.1 }, { key: 'round_number', label: 'Round', width: 0.5 }, { key: 'amount_etb', label: 'Amount (ETB)', align: 'right' },
      { key: 'status', label: 'Status', width: 1.2 }, { key: 'created', label: 'Initiated (EAT)', width: 1.2 }, { key: 'completed', label: 'Completed (EAT)', width: 1.2 },
    ],
    rows: rows.map((r) => ({ ...r, amount_etb: etb(r.amount), created: ts(r.created_at), completed: ts(r.completed_at) })),
  };
}

async function payoutHistory({ groupId }) {
  const rows = await repo.payoutHistory(groupId);
  return {
    title: 'Payout History',
    columns: [
      { key: 'payout_id', label: '#', width: 0.4 }, { key: 'group_name', label: 'Group', width: 1.2 }, { key: 'round_number', label: 'Round', width: 0.5 },
      { key: 'full_name', label: 'Winner', width: 1.3 }, { key: 'amount_etb', label: 'Amount (ETB)', align: 'right' }, { key: 'status', label: 'Status', width: 1.3 },
      { key: 'disbursement_method', label: 'Method', width: 0.7 }, { key: 'chapa_transfer_ref', label: 'Transfer ref', width: 1.6 }, { key: 'receipt_number', label: 'Receipt', width: 1.2 },
      { key: 'disbursed', label: 'Disbursed (EAT)', width: 1.2 },
    ],
    rows: rows.map((r) => ({ ...r, amount_etb: etb(r.amount), disbursed: ts(r.disbursed_at), disbursement_method: r.disbursement_method || '', chapa_transfer_ref: r.chapa_transfer_ref || '' })),
  };
}

const REPORTS = {
  'group-summary': { fn: groupSummary, needs: ['groupId'] },
  'member-status': { fn: memberStatus, needs: [] },
  'lottery-log': { fn: lotteryLog, needs: [] },
  'chapa-transactions': { fn: chapaTransactions, needs: [] },
  'payout-history': { fn: payoutHistory, needs: [] },
};

async function dashboard(role) {
  if (role === 'ADMIN') return { kpis: await repo.adminKpis(), activity: await repo.recentActivity(8) };
  if (role === 'RECORD_OFFICER') return { kpis: await repo.officerKpis() };
  return { kpis: await repo.auditorKpis(), activity: await repo.recentActivity(8) };
}

module.exports = { REPORTS, dashboard };
