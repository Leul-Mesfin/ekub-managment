'use strict';
const db = require('../../core/db');

const log = (e, conn) => db.query(
  'INSERT INTO chapa_log (direction, operation, reference, http_status, outcome, error_code, amount) VALUES (?, ?, ?, ?, ?, ?, ?)',
  [e.direction, e.operation, e.reference || null, e.httpStatus || null, e.outcome, e.errorCode || null, e.amount ?? null], conn,
);

const findSimCharge = (txRef) => db.one(
  "SELECT log_id, amount FROM chapa_log WHERE operation = 'SIM_CHARGE' AND reference = ? AND outcome = 'success' LIMIT 1", [txRef],
);

const pendingForCheckout = (txRef) => db.one(
  `SELECT pp.chapa_tx_ref, pp.amount, pp.status, pp.expires_at, m.full_name, g.name AS group_name, r.round_number
     FROM pending_payments pp
     JOIN contributions c ON c.contribution_id = pp.contribution_id
     JOIN members m ON m.member_id = c.member_id
     JOIN rounds r ON r.round_id = c.round_id
     JOIN equb_groups g ON g.group_id = r.group_id
    WHERE pp.chapa_tx_ref = ?`, [txRef],
);

module.exports = { log, findSimCharge, pendingForCheckout };
