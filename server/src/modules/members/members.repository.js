'use strict';
const db = require('../../core/db');

const MEMBER_SELECT = `
  SELECT m.member_id, m.user_id, m.person_type, m.full_name, m.national_id, m.phone, m.address, m.date_of_birth, m.state,
         m.chapa_account_details, m.chapa_account_verified, m.joined_at, m.photo_ref, m.id_photo_ref, u.username, u.email, u.status AS user_status,
         (SELECT COUNT(*) FROM group_members gm WHERE gm.member_id = m.member_id AND gm.status = 'ACTIVE') AS active_groups
    FROM members m LEFT JOIN users u ON u.user_id = m.user_id`;

const findById = (id, conn) => db.one(`${MEMBER_SELECT} WHERE m.member_id = ?`, [id], conn);
const lockById = (id, conn) => db.one('SELECT * FROM members WHERE member_id = ? FOR UPDATE', [id], conn);
const findByNationalId = (nid, conn) => db.one('SELECT * FROM members WHERE national_id = ?', [nid], conn);

function list({ q, state, groupId, personType = 'MEMBER' }, limit = 200) {
  const where = ['m.person_type = ?'];
  const params = [personType];
  if (state) { where.push('m.state = ?'); params.push(state); }
  if (groupId) { where.push("EXISTS (SELECT 1 FROM group_members gm WHERE gm.member_id = m.member_id AND gm.group_id = ? AND gm.status = 'ACTIVE')"); params.push(groupId); }
  if (q) {
    const idMatch = /^m-?0*(\d+)$/i.exec(q.trim());
    if (idMatch) { where.push('m.member_id = ?'); params.push(Number(idMatch[1])); } else {
      where.push('(m.full_name LIKE ? OR m.national_id LIKE ? OR m.phone LIKE ? OR u.email LIKE ?)');
      params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
    }
  }
  return db.query(`${MEMBER_SELECT} WHERE ${where.join(' AND ')} ORDER BY m.full_name LIMIT ?`, [...params, limit]);
}

async function insert(m, conn) {
  const r = await db.query(
    `INSERT INTO members (person_type, full_name, national_id, phone, address, date_of_birth, state, chapa_account_details, chapa_account_verified)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [m.personType, m.fullName, m.nationalId, m.phone, m.address || null, m.dateOfBirth, m.state, m.chapaAccountDetails || null, m.chapaAccountVerified ? 1 : 0],
    conn,
  );
  return r.insertId;
}

const promoteGuarantor = (memberId, m, conn) => db.query(
  `UPDATE members SET person_type = 'MEMBER', full_name = ?, phone = ?, address = ?, date_of_birth = ?, state = 'PENDING' WHERE member_id = ?`,
  [m.fullName, m.phone, m.address || null, m.dateOfBirth, memberId], conn,
);

const setPhotos = (memberId, photoRef, idPhotoRef, conn) => db.query(
  'UPDATE members SET photo_ref = COALESCE(?, photo_ref), id_photo_ref = COALESCE(?, id_photo_ref) WHERE member_id = ?', [photoRef || null, idPhotoRef || null, memberId], conn,
);

const linkUser = (memberId, userId, conn) => db.query('UPDATE members SET user_id = ? WHERE member_id = ?', [userId, memberId], conn);
const setState = (memberId, state, conn) => db.query('UPDATE members SET state = ? WHERE member_id = ?', [state, memberId], conn);
const setAccount = (memberId, details, verified, conn) => db.query(
  'UPDATE members SET chapa_account_details = ?, chapa_account_verified = ? WHERE member_id = ?', [details, verified ? 1 : 0, memberId], conn,
);
const updateContact = (memberId, c, conn) => db.query('UPDATE members SET phone = ?, address = ? WHERE member_id = ?', [c.phone, c.address || null, memberId], conn);

const hasActiveWin = async (memberId, conn) => Boolean(await db.one(
  `SELECT 1 FROM group_members gm JOIN equb_groups g ON g.group_id = gm.group_id
    WHERE gm.member_id = ? AND gm.has_won = 1 AND gm.status = 'ACTIVE' AND g.status <> 'CLOSED' LIMIT 1`, [memberId], conn,
));

const openMemberships = async (memberId, conn) => (await db.one(
  `SELECT COUNT(*) AS n FROM group_members gm JOIN equb_groups g ON g.group_id = gm.group_id
    WHERE gm.member_id = ? AND gm.status = 'ACTIVE' AND g.status <> 'CLOSED'`, [memberId], conn,
)).n;

const membersOfGroup = (groupId, conn) => db.query('SELECT member_id FROM group_members WHERE group_id = ?', [groupId], conn);

module.exports = {
  findById, lockById, findByNationalId, list, insert, promoteGuarantor, setPhotos, linkUser, setState, setAccount, updateContact,
  hasActiveWin, openMemberships, membersOfGroup,
};
