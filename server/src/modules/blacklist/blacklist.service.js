'use strict';
/**
 * Blacklist module (Table 3.4): platform-wide blacklist maintenance, enforcement
 * at member registration and group join time (BR-M-03, FR-8.4), flagged-member
 * review (BR-B-01), automatic post-payout default blacklisting (BR-B-02), and
 * Admin override with a mandatory audit comment (BR-B-03).
 */
const db = require('../../core/db');
const audit = require('../audit/audit.service');
const notifier = require('../../core/notifier');
const members = require('../members/members.service');
const contracts = require('../contracts/contracts.service');
const { t } = require('../../core/i18n');
const { NotFoundError, ConflictError } = require('../../core/errors');

// ---- repository ----
const repo = {
  active: (memberId, conn) => db.one('SELECT * FROM blacklist WHERE member_id = ? AND cleared_at IS NULL ORDER BY blacklist_id DESC LIMIT 1', [memberId], conn),
  insert: async (memberId, reason, comment, userId, conn) => (await db.query(
    'INSERT INTO blacklist (member_id, reason, listing_comment, listed_by) VALUES (?, ?, ?, ?)', [memberId, reason, comment, userId || null], conn,
  )).insertId,
  clear: (id, userId, comment, conn) => db.query('UPDATE blacklist SET cleared_at = UTC_TIMESTAMP(), cleared_by = ?, audit_comment = ? WHERE blacklist_id = ?', [userId, comment, id], conn),
  list: (includeCleared) => db.query(
    `SELECT b.*, m.full_name, m.national_id, m.phone, m.state, lu.username AS listed_by_username, cu.username AS cleared_by_username
       FROM blacklist b JOIN members m ON m.member_id = b.member_id
       LEFT JOIN users lu ON lu.user_id = b.listed_by LEFT JOIN users cu ON cu.user_id = b.cleared_by
      ${includeCleared ? '' : 'WHERE b.cleared_at IS NULL'} ORDER BY b.listed_at DESC`,
  ),
  flagged: () => db.query(
    `SELECT m.member_id, m.full_name, m.national_id, m.phone, m.state,
            (SELECT COUNT(*) FROM contributions c WHERE c.member_id = m.member_id AND c.status = 'OVERDUE') AS overdue_count,
            (SELECT COALESCE(SUM(c.amount + c.penalty_amount), 0) FROM contributions c WHERE c.member_id = m.member_id AND c.status = 'OVERDUE') AS overdue_total
       FROM members m WHERE m.state = 'FLAGGED' ORDER BY m.full_name`,
  ),
};

async function isMemberBlacklisted(memberId, conn) {
  return Boolean(await repo.active(memberId, conn));
}

async function isNationalIdBlacklisted(nationalId) {
  return Boolean(await db.one(
    'SELECT 1 FROM blacklist b JOIN members m ON m.member_id = b.member_id WHERE m.national_id = ? AND b.cleared_at IS NULL LIMIT 1', [nationalId],
  ));
}

/** Adds a blacklist entry and moves the member to BLACKLISTED. Idempotent for already-listed members. */
async function addEntry(memberId, reason, comment, actor, conn) {
  if (await repo.active(memberId, conn)) return null;
  const m = await members.getMemberRow(memberId, conn);
  const id = await repo.insert(memberId, reason, comment, actor.actorUserId, conn);
  await members.setState(memberId, 'BLACKLISTED', actor, conn, { reason });
  await audit.record(actor, 'BLACKLIST_ADDED', 'blacklist', id, { memberId, reason, comment }, 'SUCCESS', conn);
  await notifier.portalToRole('ADMIN', 'BLACKLIST', t('notifications.blacklistedTitle'), `${m.full_name} (${members.memberCode(memberId)}) was blacklisted: ${reason}.`, conn);
  if (m.user_id) await notifier.portal(m.user_id, 'BLACKLIST', 'Account blacklisted', 'Your membership has been placed on the platform blacklist. Contact the Equb Manager.', conn);
  return id;
}

/** BR-B-02 / FR-8.3: automatic blacklisting of a post-payout defaulter with guarantor notice. */
async function blacklistPostPayoutDefaulter(memberId, details, actor, conn) {
  const m = await members.getMemberRow(memberId, conn);
  const id = await addEntry(memberId, 'POST_PAYOUT_DEFAULT', details, actor, conn);
  if (id) await contracts.activateJointLiability(memberId, m.full_name, actor, conn);
  return id;
}

/** Admin confirms blacklisting of a FLAGGED member (Figure 2.8: FLAGGED -> BLACKLISTED). */
async function confirmFlag(memberId, comment, actor) {
  return db.withTransaction(async (conn) => {
    const m = await members.lockById(memberId, conn);
    if (!m) throw new NotFoundError('Member not found.');
    if (m.state !== 'FLAGGED') throw new ConflictError('Only members flagged for review can be confirmed.');
    return { id: await addEntry(memberId, 'CONSECUTIVE_OVERDUE', comment, actor, conn) };
  });
}

/** Admin dismisses a flag after review; the member returns to AT_RISK. */
async function dismissFlag(memberId, comment, actor) {
  return db.withTransaction(async (conn) => {
    const m = await members.lockById(memberId, conn);
    if (!m || m.state !== 'FLAGGED') throw new ConflictError('This member is not flagged for review.');
    await members.setState(memberId, 'AT_RISK', actor, conn, { reviewComment: comment });
    await audit.record(actor, 'BLACKLIST_FLAG_DISMISSED', 'members', memberId, { comment }, 'SUCCESS', conn);
  });
}

async function manualAdd(memberId, comment, actor) {
  return db.withTransaction(async (conn) => {
    const m = await members.lockById(memberId, conn);
    if (!m) throw new NotFoundError('Member not found.');
    if (await repo.active(memberId, conn)) throw new ConflictError('This member is already blacklisted.');
    return { id: await addEntry(memberId, 'MANUAL_ADMIN', comment, actor, conn) };
  });
}

/** BR-M-03 / BR-B-03: removal requires explicit Admin action backed by an audit comment. */
async function clear(blacklistId, comment, actor) {
  return db.withTransaction(async (conn) => {
    const entry = await db.one('SELECT * FROM blacklist WHERE blacklist_id = ? FOR UPDATE', [blacklistId], conn);
    if (!entry) throw new NotFoundError('Blacklist entry not found.');
    if (entry.cleared_at) throw new ConflictError('This entry has already been cleared.');
    await repo.clear(blacklistId, actor.actorUserId, comment, conn);
    // Return to the state the member would otherwise hold: AWARDED while they hold a win in an open group.
    const next = (await members.hasActiveWin(entry.member_id, conn)) ? 'AWARDED' : 'ACTIVE';
    await members.setState(entry.member_id, next, actor, conn, { reason: 'blacklist cleared', comment });
    await audit.record(actor, 'BLACKLIST_CLEARED', 'blacklist', blacklistId, { memberId: entry.member_id, comment }, 'SUCCESS', conn);
  });
}

module.exports = {
  isMemberBlacklisted, isNationalIdBlacklisted, addEntry, blacklistPostPayoutDefaulter, confirmFlag, dismissFlag, manualAdd, clear,
  list: (includeCleared) => repo.list(includeCleared), flagged: () => repo.flagged(),
};
