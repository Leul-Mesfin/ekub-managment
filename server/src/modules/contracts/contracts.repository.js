'use strict';
const db = require('../../core/db');

async function insertSigned(c, conn) {
  const r = await db.query(
    `INSERT INTO contracts (member_id, template_version, contract_text_hash, signature_image_ref, ip_address, user_agent, signed_at, status)
     VALUES (?, ?, ?, ?, ?, ?, COALESCE(?, UTC_TIMESTAMP()), 'SIGNED')`,
    [c.memberId, c.version, c.textHash, c.signatureRef, c.ip, c.userAgent, c.signedAt || null], conn,
  );
  return r.insertId;
}

const activeForMember = (memberId, conn) => db.one(
  "SELECT * FROM contracts WHERE member_id = ? AND status = 'SIGNED' ORDER BY contract_id DESC LIMIT 1 FOR UPDATE",
  [memberId], conn,
);

const listForMember = (memberId) => db.query(
  `SELECT c.*, gm.full_name AS guarantor_name, gm.national_id AS guarantor_national_id, gm.phone AS guarantor_phone
     FROM contracts c LEFT JOIN members gm ON gm.member_id = c.guarantor_member_id
    WHERE c.member_id = ? ORDER BY c.contract_id DESC`,
  [memberId],
);

const setGuarantor = (contractId, g, conn) => db.query(
  `UPDATE contracts SET guarantor_member_id = ?, guarantor_text_hash = ?, guarantor_sig_ref = ?, guarantor_signed_at = UTC_TIMESTAMP(),
          guarantor_ip_address = ?, guarantor_user_agent = ? WHERE contract_id = ?`,
  [g.guarantorMemberId, g.textHash, g.signatureRef, g.ip, g.userAgent, contractId], conn,
);

const activateLiability = (memberId, conn) => db.query(
  "UPDATE contracts SET joint_liability_active = 1 WHERE member_id = ? AND status = 'SIGNED' AND guarantor_member_id IS NOT NULL",
  [memberId], conn,
);

/** BR-G-02: is this person already guaranteeing another active early winner? */
const activeGuaranteesBy = (guarantorMemberId, excludeMemberId, conn) => db.query(
  `SELECT c.contract_id, m.full_name FROM contracts c JOIN members m ON m.member_id = c.member_id
    WHERE c.guarantor_member_id = ? AND c.status = 'SIGNED' AND c.member_id <> ?
      AND m.state NOT IN ('EXITED')`,
  [guarantorMemberId, excludeMemberId], conn,
);

const signatureOwner = (ref) => db.one(
  'SELECT member_id, guarantor_member_id FROM contracts WHERE signature_image_ref = ? OR guarantor_sig_ref = ? LIMIT 1', [ref, ref],
);

const guarantorFor = (memberId, conn) => db.one(
  `SELECT g.* FROM contracts c JOIN members g ON g.member_id = c.guarantor_member_id
    WHERE c.member_id = ? AND c.status = 'SIGNED' AND c.guarantor_signed_at IS NOT NULL ORDER BY c.contract_id DESC LIMIT 1`,
  [memberId], conn,
);

module.exports = { insertSigned, activeForMember, listForMember, setGuarantor, activateLiability, activeGuaranteesBy, signatureOwner, guarantorFor };
