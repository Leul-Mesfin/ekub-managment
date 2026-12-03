'use strict';
const db = require('../../core/db');

const rowsFor = (roundId, memberId, conn) => db.query(
  'SELECT * FROM contributions WHERE round_id = ? AND member_id = ? ORDER BY contribution_id FOR UPDATE', [roundId, memberId], conn,
);
const lockById = (id, conn) => db.one('SELECT * FROM contributions WHERE contribution_id = ? FOR UPDATE', [id], conn);

async function insert(c, conn) {
  const r = await db.query(
    `INSERT INTO contributions (round_id, member_id, amount, penalty_amount, payment_method, chapa_tx_ref, status, due_date, paid_at, recorded_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [c.roundId, c.memberId, c.amount, c.penalty || 0, c.method || null, c.txRef || null, c.status, c.dueDate, c.paidAt || null, c.recordedBy || null], conn,
  );
  return r.insertId;
}

async function update(id, fields, conn) {
  const keys = Object.keys(fields);
  if (!keys.length) return;
  await db.query(`UPDATE contributions SET ${keys.map((k) => `\`${k}\` = ?`).join(', ')} WHERE contribution_id = ?`, [...keys.map((k) => fields[k]), id], conn);
}

// ----- pending payments (Chapa) -----
async function insertPending(p, conn) {
  const r = await db.query(
    `INSERT INTO pending_payments (contribution_id, chapa_tx_ref, amount, status, expires_at, idempotency_key)
     VALUES (?, ?, ?, 'PENDING', DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? HOUR), ?)`,
    [p.contributionId, p.txRef, p.amount, p.ttlHours, p.idempotencyKey], conn,
  );
  return r.insertId;
}
const lockPendingByTxRef = (txRef, conn) => db.one('SELECT * FROM pending_payments WHERE chapa_tx_ref = ? FOR UPDATE', [txRef], conn);
const findPendingByTxRef = (txRef) => db.one(
  `SELECT pp.*, c.member_id, c.round_id, c.status AS contribution_status FROM pending_payments pp
     JOIN contributions c ON c.contribution_id = pp.contribution_id WHERE pp.chapa_tx_ref = ?`, [txRef],
);
const activePendingFor = (roundId, memberId, conn) => db.one(
  `SELECT pp.* FROM pending_payments pp JOIN contributions c ON c.contribution_id = pp.contribution_id
    WHERE c.round_id = ? AND c.member_id = ? AND pp.status = 'PENDING' AND pp.expires_at > UTC_TIMESTAMP()
    ORDER BY pp.pp_id DESC LIMIT 1`, [roundId, memberId], conn,
);
const updatePending = (ppId, status, checkoutUrl, conn) => db.query(
  `UPDATE pending_payments SET status = ?, checkout_url = COALESCE(?, checkout_url),
     confirmed_at = IF(? = 'CONFIRMED', UTC_TIMESTAMP(), confirmed_at) WHERE pp_id = ?`,
  [status, checkoutUrl, status, ppId], conn,
);
const expiredPending = () => db.query("SELECT chapa_tx_ref FROM pending_payments WHERE status = 'PENDING' AND expires_at <= UTC_TIMESTAMP() ORDER BY pp_id LIMIT 200");
const openPending = () => db.query("SELECT chapa_tx_ref FROM pending_payments WHERE status = 'PENDING' AND expires_at > UTC_TIMESTAMP() ORDER BY pp_id DESC LIMIT 100");
const listPending = () => db.query(
  `SELECT pp.pp_id, pp.chapa_tx_ref, pp.amount, pp.status, pp.initiated_at, pp.expires_at, pp.confirmed_at,
          c.member_id, m.full_name, g.name AS group_name, r.round_number
     FROM pending_payments pp JOIN contributions c ON c.contribution_id = pp.contribution_id
     JOIN members m ON m.member_id = c.member_id JOIN rounds r ON r.round_id = c.round_id JOIN equb_groups g ON g.group_id = r.group_id
    ORDER BY pp.pp_id DESC LIMIT 200`,
);

// ----- reads -----
const LIST_SELECT = `
  SELECT c.contribution_id, c.round_id, c.member_id, c.amount, c.penalty_amount, c.payment_method, c.chapa_tx_ref, c.status,
         c.due_date, c.paid_at, c.voided_at, c.void_reason, c.created_at, u.username AS recorded_by_username,
         m.full_name, r.round_number, g.group_id, g.name AS group_name,
         (SELECT rc.receipt_number FROM receipts rc WHERE rc.contribution_id = c.contribution_id ORDER BY rc.receipt_id DESC LIMIT 1) AS receipt_number
    FROM contributions c
    JOIN members m ON m.member_id = c.member_id
    JOIN rounds r ON r.round_id = c.round_id
    JOIN equb_groups g ON g.group_id = r.group_id
    LEFT JOIN users u ON u.user_id = c.recorded_by`;

function list(f, limit = 500) {
  const where = [];
  const params = [];
  if (f.memberId) { where.push('c.member_id = ?'); params.push(f.memberId); }
  if (f.groupId) { where.push('g.group_id = ?'); params.push(f.groupId); }
  if (f.roundId) { where.push('c.round_id = ?'); params.push(f.roundId); }
  if (f.status) { where.push('c.status = ?'); params.push(f.status); }
  if (f.method) { where.push('c.payment_method = ?'); params.push(f.method); }
  if (f.txRef) { where.push('c.chapa_tx_ref LIKE ?'); params.push(`%${f.txRef}%`); }
  if (f.from) { where.push('COALESCE(c.paid_at, c.created_at) >= ?'); params.push(`${f.from} 00:00:00`); }
  if (f.to) { where.push('COALESCE(c.paid_at, c.created_at) < DATE_ADD(?, INTERVAL 1 DAY)'); params.push(`${f.to} 00:00:00`); }
  if (f.excludeTransient) where.push("c.status NOT IN ('PENDING_PAYMENT','ABANDONED')");
  return db.query(`${LIST_SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY COALESCE(c.paid_at, c.created_at) DESC, c.contribution_id DESC LIMIT ?`, [...params, limit]);
}

const findById = (id) => db.one(`${LIST_SELECT} WHERE c.contribution_id = ?`, [id]);

/** Finalized rounds for a member (newest first) with an overdue flag, per group, for streak calculation. */
const finalizedRounds = (memberId, conn) => db.query(
  `SELECT r.group_id, r.round_number, MAX(c.status = 'OVERDUE') AS overdue
     FROM contributions c JOIN rounds r ON r.round_id = c.round_id
    WHERE c.member_id = ? AND c.status IN ('ON_TIME','LATE','OVERDUE')
    GROUP BY r.group_id, r.round_id, r.round_number
    ORDER BY r.group_id, r.round_number DESC`,
  [memberId], conn,
);

/** Overdue rows in groups where the member has already received a disbursed payout (FR-8.3). */
const postPayoutOverdue = (memberId, conn) => db.query(
  `SELECT DISTINCT r.group_id FROM contributions c JOIN rounds r ON r.round_id = c.round_id
    WHERE c.member_id = ? AND c.status = 'OVERDUE'
      AND EXISTS (SELECT 1 FROM payouts p JOIN rounds pr ON pr.round_id = p.round_id
                   WHERE p.member_id = c.member_id AND pr.group_id = r.group_id AND p.status = 'DISBURSED')`,
  [memberId], conn,
);

module.exports = {
  rowsFor, lockById, insert, update, insertPending, lockPendingByTxRef, findPendingByTxRef, activePendingFor, updatePending,
  expiredPending, openPending, listPending, list, findById, finalizedRounds, postPayoutOverdue,
};
