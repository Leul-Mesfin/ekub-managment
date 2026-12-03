'use strict';
const db = require('../../core/db');

const GROUP_SELECT = `
  SELECT g.*, u.username AS created_by_username,
         (SELECT COUNT(*) FROM group_members gm WHERE gm.group_id = g.group_id AND gm.status = 'ACTIVE') AS member_count,
         (SELECT COUNT(*) FROM rounds r WHERE r.group_id = g.group_id) AS total_rounds,
         (SELECT COUNT(*) FROM rounds r WHERE r.group_id = g.group_id AND r.winner_member_id IS NOT NULL) AS rounds_drawn,
         (SELECT r.round_id FROM rounds r WHERE r.group_id = g.group_id AND r.status IN ('OPEN','COLLECTING') ORDER BY r.round_number LIMIT 1) AS current_round_id,
         (SELECT r.round_number FROM rounds r WHERE r.group_id = g.group_id AND r.status IN ('OPEN','COLLECTING') ORDER BY r.round_number LIMIT 1) AS current_round_number,
         (SELECT r.pool_total FROM rounds r WHERE r.group_id = g.group_id AND r.status IN ('OPEN','COLLECTING') ORDER BY r.round_number LIMIT 1) AS current_pool_total,
         (SELECT r.due_date FROM rounds r WHERE r.group_id = g.group_id AND r.status IN ('SCHEDULED','OPEN','COLLECTING') ORDER BY r.round_number LIMIT 1) AS next_due_date
    FROM equb_groups g LEFT JOIN users u ON u.user_id = g.created_by`;

const list = (status) => db.query(`${GROUP_SELECT} ${status ? 'WHERE g.status = ?' : ''} ORDER BY g.status = 'CLOSED', g.created_at DESC`, status ? [status] : []);
const findById = (id, conn) => db.one(`${GROUP_SELECT} WHERE g.group_id = ?`, [id], conn);
const lockById = (id, conn) => db.one('SELECT * FROM equb_groups WHERE group_id = ? FOR UPDATE', [id], conn);

async function insert(g, conn) {
  const r = await db.query(
    'INSERT INTO equb_groups (name, cycle_interval, contribution_amount, max_members, start_date, created_by) VALUES (?, ?, ?, ?, ?, ?)',
    [g.name, g.cycleInterval, g.contributionAmount, g.maxMembers, g.startDate, g.createdBy], conn,
  );
  return r.insertId;
}

const update = (id, g, conn) => db.query(
  'UPDATE equb_groups SET name = ?, cycle_interval = ?, contribution_amount = ?, max_members = ?, start_date = ? WHERE group_id = ?',
  [g.name, g.cycleInterval, g.contributionAmount, g.maxMembers, g.startDate, id], conn,
);

const freeze = (id, conn) => db.query("UPDATE equb_groups SET status = 'FROZEN', frozen_at = UTC_TIMESTAMP() WHERE group_id = ?", [id], conn);
const close = (id, conn) => db.query("UPDATE equb_groups SET status = 'CLOSED', closed_at = UTC_TIMESTAMP() WHERE group_id = ?", [id], conn);

const roster = (groupId, conn) => db.query(
  `SELECT gm.gm_id, gm.member_id, gm.joined_at, gm.has_won, gm.status AS membership_status, gm.exited_at,
          m.full_name, m.phone, m.state, m.chapa_account_verified
     FROM group_members gm JOIN members m ON m.member_id = gm.member_id
    WHERE gm.group_id = ? ORDER BY gm.status, m.full_name`,
  [groupId], conn,
);

const activeMemberCount = async (groupId, conn) => (await db.one(
  "SELECT COUNT(*) AS n FROM group_members WHERE group_id = ? AND status = 'ACTIVE'", [groupId], conn,
)).n;

const membership = (groupId, memberId, conn) => db.one(
  'SELECT * FROM group_members WHERE group_id = ? AND member_id = ? FOR UPDATE', [groupId, memberId], conn,
);

async function addMember(groupId, memberId, conn) {
  const r = await db.query('INSERT INTO group_members (group_id, member_id) VALUES (?, ?)', [groupId, memberId], conn);
  return r.insertId;
}

const exitMember = (gmId, conn) => db.query("UPDATE group_members SET status = 'EXITED', exited_at = UTC_TIMESTAMP() WHERE gm_id = ?", [gmId], conn);
const markWon = (groupId, memberId, conn) => db.query('UPDATE group_members SET has_won = 1 WHERE group_id = ? AND member_id = ?', [groupId, memberId], conn);

const groupsForMember = (memberId) => db.query(
  `SELECT g.group_id, g.name, g.cycle_interval, g.contribution_amount, g.status, g.start_date, gm.has_won, gm.status AS membership_status, gm.joined_at
     FROM group_members gm JOIN equb_groups g ON g.group_id = gm.group_id
    WHERE gm.member_id = ? ORDER BY g.status = 'CLOSED', g.name`,
  [memberId],
);

const openGroupsDueToStart = (today) => db.query("SELECT * FROM equb_groups WHERE status = 'OPEN' AND start_date <= ?", [today]);

/** FR-3.4: every active member has received exactly one disbursed payout. */
const payoutCompletion = (groupId, conn) => db.one(
  `SELECT
     (SELECT COUNT(*) FROM group_members WHERE group_id = ? AND status = 'ACTIVE') AS members,
     (SELECT COUNT(DISTINCT p.member_id) FROM payouts p JOIN rounds r ON r.round_id = p.round_id
       WHERE r.group_id = ? AND p.status = 'DISBURSED') AS paid_members,
     (SELECT COUNT(*) FROM rounds WHERE group_id = ? AND status NOT IN ('PAID_OUT','CLOSED')) AS unfinished_rounds`,
  [groupId, groupId, groupId], conn,
);

module.exports = {
  list, findById, lockById, insert, update, freeze, close, roster, activeMemberCount, membership, addMember,
  exitMember, markWon, groupsForMember, openGroupsDueToStart, payoutCompletion,
};
