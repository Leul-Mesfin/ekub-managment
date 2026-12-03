'use strict';
/** Read-only query helpers composing data across modules (Reports never mutate state). */
const db = require('../../core/db');

const groupRounds = (groupId) => db.query(
  `SELECT r.round_id, r.round_number, r.due_date, r.status, r.pool_total, m.full_name AS winner_name,
          (SELECT COUNT(DISTINCT c.member_id) FROM contributions c WHERE c.round_id = r.round_id AND c.status IN ('ON_TIME','LATE')) AS payers,
          (SELECT COUNT(*) FROM contributions c WHERE c.round_id = r.round_id AND c.status = 'LATE') AS late_count,
          (SELECT COUNT(*) FROM contributions c WHERE c.round_id = r.round_id AND c.status = 'OVERDUE') AS overdue_count,
          (SELECT COALESCE(SUM(c.penalty_amount),0) FROM contributions c WHERE c.round_id = r.round_id AND c.status IN ('ON_TIME','LATE')) AS penalties,
          p.status AS payout_status, p.amount AS payout_amount
     FROM rounds r LEFT JOIN members m ON m.member_id = r.winner_member_id LEFT JOIN payouts p ON p.round_id = r.round_id
    WHERE r.group_id = ? ORDER BY r.round_number`, [groupId],
);

const groupMembers = (groupId) => db.query(
  `SELECT m.member_id, m.full_name, m.state, gm.has_won, gm.status AS membership,
          COALESCE(SUM(CASE WHEN c.status IN ('ON_TIME','LATE') THEN c.amount END),0) AS paid,
          COALESCE(SUM(CASE WHEN c.status IN ('ON_TIME','LATE') THEN c.penalty_amount END),0) AS penalties,
          COALESCE(SUM(CASE WHEN c.status = 'OVERDUE' THEN c.amount + c.penalty_amount END),0) AS overdue,
          SUM(c.status = 'ON_TIME') AS on_time, SUM(c.status = 'LATE') AS late
     FROM group_members gm JOIN members m ON m.member_id = gm.member_id
     LEFT JOIN contributions c ON c.member_id = gm.member_id AND c.round_id IN (SELECT round_id FROM rounds WHERE group_id = gm.group_id)
    WHERE gm.group_id = ? GROUP BY m.member_id, m.full_name, m.state, gm.has_won, gm.status ORDER BY m.full_name`, [groupId],
);

function memberStatus(memberId) {
  return db.query(
    `SELECT m.member_id, m.full_name, m.phone, m.state, m.chapa_account_verified,
            (SELECT COUNT(*) FROM group_members gm WHERE gm.member_id = m.member_id AND gm.status = 'ACTIVE') AS groups_active,
            (SELECT COUNT(*) FROM group_members gm WHERE gm.member_id = m.member_id AND gm.has_won = 1) AS wins,
            (SELECT COALESCE(SUM(c.amount),0) FROM contributions c WHERE c.member_id = m.member_id AND c.status IN ('ON_TIME','LATE')) AS paid,
            (SELECT COALESCE(SUM(c.penalty_amount),0) FROM contributions c WHERE c.member_id = m.member_id AND c.status IN ('ON_TIME','LATE')) AS penalties,
            (SELECT COUNT(*) FROM contributions c WHERE c.member_id = m.member_id AND c.status = 'ON_TIME') AS on_time,
            (SELECT COUNT(*) FROM contributions c WHERE c.member_id = m.member_id AND c.status = 'LATE') AS late,
            (SELECT COUNT(*) FROM contributions c WHERE c.member_id = m.member_id AND c.status = 'OVERDUE') AS overdue_count,
            (SELECT COALESCE(SUM(c.amount + c.penalty_amount),0) FROM contributions c WHERE c.member_id = m.member_id AND c.status = 'OVERDUE') AS overdue_amount,
            (SELECT COALESCE(SUM(p.amount),0) FROM payouts p WHERE p.member_id = m.member_id AND p.status = 'DISBURSED') AS received
       FROM members m WHERE m.person_type = 'MEMBER' ${memberId ? 'AND m.member_id = ?' : ''} ORDER BY m.full_name`,
    memberId ? [memberId] : [],
  );
}

function lotteryLog(groupId) {
  return db.query(
    `SELECT lr.round_id, g.name AS group_name, r.round_number, m.full_name AS winner_name, lr.drawn_at, lr.triggered_by,
            JSON_LENGTH(lr.eligible_members_json) AS eligible_count, lr.is_early_winner, lr.result_hash
       FROM lottery_results lr JOIN rounds r ON r.round_id = lr.round_id JOIN equb_groups g ON g.group_id = r.group_id
       JOIN members m ON m.member_id = lr.winner_member_id ${groupId ? 'WHERE g.group_id = ?' : ''} ORDER BY lr.drawn_at DESC`,
    groupId ? [groupId] : [],
  );
}

function chapaTransactions(from, to) {
  const range = [];
  const p1 = []; const p2 = [];
  if (from) { range.push('>= ?'); p1.push(`${from} 00:00:00`); p2.push(`${from} 00:00:00`); }
  const where = (col) => {
    const parts = [];
    if (from) parts.push(`${col} >= ?`);
    if (to) parts.push(`${col} < DATE_ADD(?, INTERVAL 1 DAY)`);
    return parts.length ? `AND ${parts.join(' AND ')}` : '';
  };
  if (to) { p1.push(`${to} 00:00:00`); p2.push(`${to} 00:00:00`); }
  return db.query(
    `SELECT 'DEPOSIT' AS kind, pp.chapa_tx_ref AS reference, pp.amount, pp.status, pp.initiated_at AS created_at, pp.confirmed_at AS completed_at,
            m.full_name, g.name AS group_name, r.round_number
       FROM pending_payments pp JOIN contributions c ON c.contribution_id = pp.contribution_id
       JOIN members m ON m.member_id = c.member_id JOIN rounds r ON r.round_id = c.round_id JOIN equb_groups g ON g.group_id = r.group_id
      WHERE 1=1 ${where('pp.initiated_at')}
     UNION ALL
     SELECT 'TRANSFER', COALESCE(p.chapa_transfer_ref, p.idempotency_key), p.amount, p.status, p.approved_at, p.disbursed_at,
            m.full_name, g.name, r.round_number
       FROM payouts p JOIN members m ON m.member_id = p.member_id JOIN rounds r ON r.round_id = p.round_id JOIN equb_groups g ON g.group_id = r.group_id
      WHERE p.disbursement_method = 'CHAPA' ${where('p.approved_at')}
     ORDER BY created_at DESC`,
    [...p1, ...p2],
  );
}

function payoutHistory(groupId) {
  return db.query(
    `SELECT p.payout_id, g.name AS group_name, r.round_number, m.full_name, p.amount, p.status, p.disbursement_method, p.chapa_transfer_ref,
            p.approved_at, p.disbursed_at, au.username AS approved_by, lr.is_early_winner,
            (SELECT rc.receipt_number FROM receipts rc WHERE rc.payout_id = p.payout_id LIMIT 1) AS receipt_number
       FROM payouts p JOIN rounds r ON r.round_id = p.round_id JOIN equb_groups g ON g.group_id = r.group_id
       JOIN members m ON m.member_id = p.member_id LEFT JOIN users au ON au.user_id = p.approved_by
       LEFT JOIN lottery_results lr ON lr.round_id = p.round_id
      ${groupId ? 'WHERE g.group_id = ?' : ''} ORDER BY p.created_at DESC`,
    groupId ? [groupId] : [],
  );
}

async function adminKpis() {
  return db.one(
    `SELECT
       (SELECT COUNT(*) FROM members WHERE person_type = 'MEMBER' AND state IN ('ACTIVE','AT_RISK','FLAGGED','AWARDED')) AS active_members,
       (SELECT COUNT(*) FROM equb_groups WHERE status <> 'CLOSED') AS active_groups,
       (SELECT COALESCE(SUM(pool_total),0) FROM rounds WHERE status IN ('OPEN','COLLECTING','READY_FOR_DRAW')) AS pooled_this_cycle,
       (SELECT COALESCE(SUM(amount),0) FROM contributions WHERE status IN ('ON_TIME','LATE') AND paid_at >= DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-01')) AS contributions_this_month,
       (SELECT COUNT(*) FROM payouts WHERE status = 'PENDING_APPROVAL') AS pending_payouts,
       (SELECT COUNT(*) FROM payouts WHERE status = 'DISBURSEMENT_FAILED') AS failed_payouts,
       (SELECT COUNT(*) FROM members WHERE state = 'FLAGGED') AS flagged_members,
       (SELECT COUNT(*) FROM rounds WHERE status = 'READY_FOR_DRAW') AS pending_draws,
       (SELECT COUNT(*) FROM rounds WHERE status = 'CONTESTED') AS contested_rounds`,
  );
}

async function officerKpis() {
  return db.one(
    `SELECT
       (SELECT COUNT(*) FROM contributions WHERE status IN ('ON_TIME','LATE') AND paid_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 DAY)) AS contributions_24h,
       (SELECT COALESCE(SUM(amount),0) FROM contributions WHERE status IN ('ON_TIME','LATE') AND paid_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 DAY)) AS amount_24h,
       (SELECT COUNT(*) FROM rounds WHERE status IN ('OPEN','COLLECTING')) AS open_rounds,
       (SELECT COUNT(*) FROM pending_payments WHERE status = 'PENDING') AS pending_checkouts,
       (SELECT COUNT(*) FROM payouts WHERE status = 'APPROVED' AND disbursement_method = 'CASH') AS cash_payouts_waiting,
       (SELECT COUNT(*) FROM contributions WHERE status = 'OVERDUE') AS overdue_contributions,
       (SELECT COUNT(*) FROM members WHERE person_type = 'MEMBER') AS total_members`,
  );
}

async function auditorKpis() {
  return db.one(
    `SELECT
       (SELECT COALESCE(SUM(amount),0) FROM contributions WHERE status IN ('ON_TIME','LATE')) AS total_collected,
       (SELECT COALESCE(SUM(amount),0) FROM payouts WHERE status = 'DISBURSED') AS total_disbursed,
       (SELECT COUNT(*) FROM pending_payments WHERE status = 'CONFIRMED') AS chapa_deposits,
       (SELECT COUNT(*) FROM payouts WHERE disbursement_method = 'CHAPA' AND status = 'DISBURSED') AS chapa_transfers,
       (SELECT COUNT(*) FROM lottery_results) AS draws,
       (SELECT COUNT(*) FROM contributions WHERE status = 'VOIDED') AS voided_contributions,
       (SELECT COUNT(*) FROM audit_log WHERE occurred_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 DAY)) AS audit_24h,
       (SELECT COUNT(*) FROM audit_log WHERE outcome = 'FAILED' AND occurred_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 7 DAY)) AS failed_events_7d`,
  );
}

const recentActivity = (limit = 10) => db.query(
  `SELECT a.log_id, a.occurred_at, a.actor_type, u.username, a.action, a.target_entity, a.target_id, a.outcome
     FROM audit_log a LEFT JOIN users u ON u.user_id = a.actor_user_id ORDER BY a.log_id DESC LIMIT ?`, [limit],
);

const groupInfo = (groupId) => db.one('SELECT * FROM equb_groups WHERE group_id = ?', [groupId]);
const memberName = (memberId) => db.one('SELECT full_name FROM members WHERE member_id = ?', [memberId]);

module.exports = { groupRounds, groupMembers, memberStatus, lotteryLog, chapaTransactions, payoutHistory, adminKpis, officerKpis, auditorKpis, recentActivity, groupInfo, memberName };
