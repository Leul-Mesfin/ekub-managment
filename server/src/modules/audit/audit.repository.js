'use strict';
const db = require('../../core/db');

async function insert(e, conn) {
  await db.query(
    `INSERT INTO audit_log (actor_user_id, actor_type, action, target_entity, target_id, outcome, details_json, ip_address)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [e.actorUserId || null, e.actorType || 'USER', e.action, e.entity || null, e.targetId || null,
      e.outcome || 'SUCCESS', e.details ? JSON.stringify(e.details) : null, e.ip || null],
    conn,
  );
}

function buildFilter(f) {
  const where = [];
  const params = [];
  if (f.userId) { where.push('a.actor_user_id = ?'); params.push(f.userId); }
  if (f.actorType) { where.push('a.actor_type = ?'); params.push(f.actorType); }
  if (f.action) { where.push('a.action LIKE ?'); params.push(`%${f.action}%`); }
  if (f.entity) { where.push('a.target_entity = ?'); params.push(f.entity); }
  if (f.targetId) { where.push('a.target_id = ?'); params.push(f.targetId); }
  if (f.outcome) { where.push('a.outcome = ?'); params.push(f.outcome); }
  if (f.from) { where.push('a.occurred_at >= ?'); params.push(`${f.from} 00:00:00`); }
  if (f.to) { where.push('a.occurred_at < DATE_ADD(?, INTERVAL 1 DAY)'); params.push(`${f.to} 00:00:00`); }
  return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
}

async function list(f, limit = 50, offset = 0) {
  const { sql, params } = buildFilter(f);
  const rows = await db.query(
    `SELECT a.log_id, a.actor_user_id, a.actor_type, u.username, a.action, a.target_entity, a.target_id,
            a.outcome, a.details_json, a.ip_address, a.occurred_at
       FROM audit_log a LEFT JOIN users u ON u.user_id = a.actor_user_id
       ${sql} ORDER BY a.log_id DESC LIMIT ? OFFSET ?`,
    [...params, limit, offset],
  );
  const total = await db.one(`SELECT COUNT(*) AS n FROM audit_log a ${sql}`, params);
  return { rows, total: total.n };
}

async function distinctActions() {
  const rows = await db.query('SELECT DISTINCT action FROM audit_log ORDER BY action');
  return rows.map((r) => r.action);
}

async function distinctEntities() {
  const rows = await db.query('SELECT DISTINCT target_entity FROM audit_log WHERE target_entity IS NOT NULL ORDER BY target_entity');
  return rows.map((r) => r.target_entity);
}

module.exports = { insert, list, distinctActions, distinctEntities };
