'use strict';
const db = require('../../core/db');

const SELECT = `
  SELECT p.*, m.full_name, m.phone, m.state AS member_state, m.user_id AS member_user_id, m.chapa_account_details, m.chapa_account_verified,
         r.round_number, r.group_id, r.pool_total, r.status AS round_status, g.name AS group_name,
         lr.drawn_at, lr.is_early_winner, lr.result_hash,
         au.username AS approved_by_username, du.username AS disbursed_by_username,
         (SELECT rc.receipt_number FROM receipts rc WHERE rc.payout_id = p.payout_id ORDER BY rc.receipt_id DESC LIMIT 1) AS receipt_number
    FROM payouts p
    JOIN members m ON m.member_id = p.member_id
    JOIN rounds r ON r.round_id = p.round_id
    JOIN equb_groups g ON g.group_id = r.group_id
    LEFT JOIN lottery_results lr ON lr.round_id = p.round_id
    LEFT JOIN users au ON au.user_id = p.approved_by
    LEFT JOIN users du ON du.user_id = p.disbursed_by`;

const findById = (id, conn) => db.one(`${SELECT} WHERE p.payout_id = ?`, [id], conn);
const lockById = (id, conn) => db.one('SELECT * FROM payouts WHERE payout_id = ? FOR UPDATE', [id], conn);

function list(f) {
  const where = [];
  const params = [];
  if (f.status) { where.push('p.status IN (?)'); params.push(Array.isArray(f.status) ? f.status : [f.status]); }
  if (f.memberId) { where.push('p.member_id = ?'); params.push(f.memberId); }
  if (f.groupId) { where.push('r.group_id = ?'); params.push(f.groupId); }
  return db.query(`${SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY ${f.queue ? 'lr.drawn_at ASC' : 'p.created_at DESC'} LIMIT 500`, params);
}

async function update(id, fields, conn) {
  const keys = Object.keys(fields);
  await db.query(`UPDATE payouts SET ${keys.map((k) => `\`${k}\` = ?`).join(', ')} WHERE payout_id = ?`, [...keys.map((k) => fields[k]), id], conn);
}

module.exports = { findById, lockById, list, update };
