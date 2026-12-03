'use strict';
/**
 * MySQL driver wrapper (component "MySQL Driver", Table 3.6).
 * - Connection pool issuing parameterized queries only (NFR-SEC-03).
 * - All timestamps are stored and read in UTC (Section 3.5.6.6).
 * - withTransaction() runs a unit of financial work inside one ACID transaction.
 */
const mysql = require('mysql2/promise');
const config = require('../config/env');

let pool;

function getPool() {
  if (!pool) {
    const c = config().db;
    pool = mysql.createPool({
      host: c.host,
      port: c.port,
      user: c.user,
      password: c.password,
      database: c.name,
      connectionLimit: 15,
      waitForConnections: true,
      timezone: 'Z',
      dateStrings: ['DATE'],
      supportBigNumbers: true,
      bigNumberStrings: false,
      decimalNumbers: true,
      namedPlaceholders: false,
    });
    pool.on('connection', (conn) => {
      conn.query("SET time_zone = '+00:00'");
    });
  }
  return pool;
}

async function query(sql, params = [], conn) {
  const executor = conn || getPool();
  const [rows] = await executor.query(sql, params);
  return rows;
}

async function one(sql, params = [], conn) {
  const rows = await query(sql, params, conn);
  return rows[0] || null;
}

async function withTransaction(fn, isolation = 'REPEATABLE READ') {
  const conn = await getPool().getConnection();
  try {
    await conn.query(`SET TRANSACTION ISOLATION LEVEL ${isolation}`);
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    try { await conn.rollback(); } catch (_) { /* ignore */ }
    throw err;
  } finally {
    conn.release();
  }
}

async function healthCheck() {
  await query('SELECT 1 AS ok');
}

async function close() {
  if (pool) { await pool.end(); pool = null; }
}

module.exports = { getPool, query, one, withTransaction, healthCheck, close };
