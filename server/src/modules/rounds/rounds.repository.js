'use strict';
const db = require('../../core/db');

const ROUND_SELECT = `
  SELECT r.*, g.name AS group_name, g.cycle_interval, g.contribution_amount, g.start_date, g.status AS group_status,
         (SELECT COUNT(*) FROM rounds r2 WHERE r2.group_id = r.group_id) AS total_rounds,
         wm.full_name AS winner_name
    FROM rounds r
    JOIN equb_groups g ON g.group_id = r.group_id
    LEFT JOIN members wm ON wm.member_id = r.winner_member_id`;

const findById = (id, conn) => db.one(`${ROUND_SELECT} WHERE r.round_id = ?`, [id], conn);
const lockById = (id, conn) => db.one('SELECT * FROM rounds WHERE round_id = ? FOR UPDATE', [id], conn);
const listByGroup = (groupId) => db.query(`${ROUND_SELECT} WHERE r.group_id = ? ORDER BY r.round_number`, [groupId]);
const listByStatus = (statuses) => db.query(`${ROUND_SELECT} WHERE r.status IN (?) ORDER BY r.due_date, r.round_id`, [statuses]);

async function insertRound(groupId, roundNumber, dueDate, conn) {
  const r = await db.query('INSERT INTO rounds (group_id, round_number, due_date) VALUES (?, ?, ?)', [groupId, roundNumber, dueDate], conn);
  return r.insertId;
}

const setStatus = (roundId, status, conn) => db.query('UPDATE rounds SET status = ? WHERE round_id = ?', [status, roundId], conn);
const setWinner = (roundId, memberId, conn) => db.query('UPDATE rounds SET winner_member_id = ? WHERE round_id = ?', [memberId, roundId], conn);

/** Single source of truth for the round pool total (Section 3.3.2.1). */
async function recomputePool(roundId, conn) {
  const row = await db.one(
    "SELECT COALESCE(SUM(amount), 0) AS total FROM contributions WHERE round_id = ? AND status IN ('ON_TIME','LATE')",
    [roundId], conn,
  );
  await db.query('UPDATE rounds SET pool_total = ? WHERE round_id = ?', [row.total, roundId], conn);
  return row.total;
}

/** Per-member obligation for a round: paid sum, outstanding OVERDUE rows, in-flight checkouts. */
const obligations = (roundId, conn) => db.query(
  `SELECT gm.member_id, m.full_name, m.state, gm.has_won,
          COALESCE(SUM(CASE WHEN c.status IN ('ON_TIME','LATE') THEN c.amount END), 0) AS paid,
          SUM(c.status = 'OVERDUE') AS overdue_rows,
          SUM(c.status = 'LATE') AS late_rows,
          SUM(c.status = 'PENDING_PAYMENT') AS pending_rows
     FROM rounds r
     JOIN group_members gm ON gm.group_id = r.group_id AND gm.status = 'ACTIVE'
     JOIN members m ON m.member_id = gm.member_id
     LEFT JOIN contributions c ON c.round_id = r.round_id AND c.member_id = gm.member_id
    WHERE r.round_id = ?
    GROUP BY gm.member_id, m.full_name, m.state, gm.has_won
    ORDER BY m.full_name`,
  [roundId], conn,
);

/** Rounds still to be won vs active members still to win, for a group. */
const balance = (groupId, conn) => db.one(
  `SELECT
     (SELECT COUNT(*) FROM rounds WHERE group_id = ? AND winner_member_id IS NULL AND status <> 'CLOSED') AS open_rounds,
     (SELECT COUNT(*) FROM group_members WHERE group_id = ? AND status = 'ACTIVE' AND has_won = 0) AS unwon_members`,
  [groupId, groupId], conn,
);
/** Highest-numbered round that has not opened and has no money or draw attached. */
const lastRemovableRound = (groupId, conn) => db.one(
  `SELECT r.round_id, r.round_number FROM rounds r
    WHERE r.group_id = ? AND r.status = 'SCHEDULED'
      AND NOT EXISTS (SELECT 1 FROM contributions c WHERE c.round_id = r.round_id)
    ORDER BY r.round_number DESC LIMIT 1 FOR UPDATE`,
  [groupId], conn,
);
const deleteRound = (roundId, conn) => db.query("DELETE FROM rounds WHERE round_id = ? AND status = 'SCHEDULED'", [roundId], conn);

module.exports = { balance, lastRemovableRound, deleteRound, findById, lockById, listByGroup, listByStatus, insertRound, setStatus, setWinner, recomputePool, obligations };
