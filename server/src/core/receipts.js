'use strict';
/**
 * Receipt generation (BR-C-04, BR-P-02, FR-4.3, FR-7.4). Receipts are created
 * inside the same transaction as the financial record they evidence and are
 * never deleted; they can only be voided with a reason and replaced.
 */
const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');
const db = require('./db');
const config = require('../config/env');
const { santimToEtbString } = require('./money');
const { eatDate } = require('./time');

async function nextNumber(prefix, conn) {
  const day = eatDate().replace(/-/g, '');
  const like = `${prefix}-${day}-%`;
  const row = await db.one('SELECT receipt_number FROM receipts WHERE receipt_number LIKE ? ORDER BY receipt_number DESC LIMIT 1 FOR UPDATE', [like], conn);
  const seq = row ? parseInt(row.receipt_number.split('-')[2], 10) + 1 : 1;
  return `${prefix}-${day}-${String(seq).padStart(4, '0')}`;
}

async function issueContributionReceipt({ contributionId, amount, penalty, chapaRef }, conn) {
  const number = await nextNumber('RCP', conn);
  const r = await db.query(
    "INSERT INTO receipts (receipt_number, type, contribution_id, amount, penalty_amount, chapa_ref) VALUES (?, 'CONTRIBUTION', ?, ?, ?, ?)",
    [number, contributionId, amount, penalty || 0, chapaRef || null], conn,
  );
  return { receiptId: r.insertId, receiptNumber: number };
}

async function issuePayoutReceipt({ payoutId, amount, transferRef }, conn) {
  const number = await nextNumber('PAY', conn);
  const r = await db.query(
    "INSERT INTO receipts (receipt_number, type, payout_id, amount, chapa_ref) VALUES (?, 'PAYOUT', ?, ?, ?)",
    [number, payoutId, amount, transferRef || null], conn,
  );
  return { receiptId: r.insertId, receiptNumber: number };
}

async function voidForContribution(contributionId, reason, replacementReceiptId, conn) {
  await db.query(
    'UPDATE receipts SET voided_at = UTC_TIMESTAMP(), void_reason = ?, replaced_by_receipt_id = ? WHERE contribution_id = ? AND voided_at IS NULL',
    [reason, replacementReceiptId || null, contributionId], conn,
  );
}

const RECEIPT_SELECT = `
  SELECT rc.*, COALESCE(c.member_id, p.member_id) AS member_id, m.full_name, m.national_id,
         g.name AS group_name, r.round_number, c.status AS contribution_status, c.payment_method, c.paid_at,
         p.status AS payout_status, p.disbursement_method, p.disbursed_at, rep.receipt_number AS replaced_by_number
    FROM receipts rc
    LEFT JOIN contributions c ON c.contribution_id = rc.contribution_id
    LEFT JOIN payouts p ON p.payout_id = rc.payout_id
    LEFT JOIN rounds r ON r.round_id = COALESCE(c.round_id, p.round_id)
    LEFT JOIN equb_groups g ON g.group_id = r.group_id
    LEFT JOIN members m ON m.member_id = COALESCE(c.member_id, p.member_id)
    LEFT JOIN receipts rep ON rep.receipt_id = rc.replaced_by_receipt_id`;

const findByNumber = (number) => db.one(`${RECEIPT_SELECT} WHERE rc.receipt_number = ?`, [number]);

function fmtEat(d) {
  if (!d) return '';
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Addis_Ababa', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(d));
}

/** Renders (once) and returns the PDF path for a receipt. */
async function pdfFor(receipt) {
  const dir = config().paths.receipts;
  fs.mkdirSync(dir, { recursive: true });
  const suffix = receipt.voided_at ? '-VOID' : '';
  const file = path.join(dir, `${receipt.receipt_number}${suffix}.pdf`);
  if (fs.existsSync(file)) return file;
  await new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A5', margin: 40 });
    const out = fs.createWriteStream(file);
    doc.pipe(out);
    doc.fontSize(15).fillColor('#0f2a4a').text('Addis Digital Ekub Association', { align: 'left' });
    doc.fontSize(9).fillColor('#555').text('Merkato, Addis Ababa');
    doc.moveDown(0.8);
    doc.fontSize(12).fillColor('#111').text(receipt.type === 'PAYOUT' ? 'PAYOUT RECEIPT' : 'CONTRIBUTION RECEIPT');
    doc.moveTo(40, doc.y + 4).lineTo(380, doc.y + 4).strokeColor('#cccccc').stroke();
    doc.moveDown(0.8);
    const rows = [
      ['Receipt No.', receipt.receipt_number],
      ['Issued', fmtEat(receipt.issued_at)],
      ['Member', `${receipt.full_name} (M-${String(receipt.member_id).padStart(5, '0')})`],
      ['Group', receipt.group_name],
      ['Round', String(receipt.round_number)],
      ['Amount', `ETB ${santimToEtbString(receipt.amount)}`],
    ];
    if (receipt.penalty_amount) rows.push(['Late penalty', `ETB ${santimToEtbString(receipt.penalty_amount)}`], ['Total received', `ETB ${santimToEtbString(Number(receipt.amount) + Number(receipt.penalty_amount))}`]);
    if (receipt.type === 'CONTRIBUTION') rows.push(['Payment method', receipt.payment_method === 'CHAPA' ? 'Chapa' : 'Cash (recorded by officer)'], ['Status', receipt.contribution_status]);
    else rows.push(['Disbursement', receipt.disbursement_method === 'CASH' ? 'Cash' : 'Chapa Transfer']);
    if (receipt.chapa_ref) rows.push([receipt.type === 'PAYOUT' ? 'Chapa transfer ref.' : 'Chapa tx_ref', receipt.chapa_ref]);
    for (const [k, v] of rows) {
      const y = doc.y;
      doc.fontSize(9).fillColor('#666').text(k, 40, y, { width: 120 });
      doc.fontSize(10).fillColor('#111').text(v || '-', 165, y, { width: 215 });
      doc.moveDown(0.35);
    }
    if (receipt.voided_at) {
      doc.moveDown(1).fontSize(14).fillColor('#b42318').text('VOIDED', { align: 'left' });
      doc.fontSize(9).fillColor('#444').text(`Voided ${fmtEat(receipt.voided_at)}. Reason: ${receipt.void_reason || '-'}${receipt.replaced_by_number ? `. Replaced by ${receipt.replaced_by_number}` : ''}`);
    }
    doc.moveDown(2).fontSize(8).fillColor('#888').text('This receipt was generated electronically by the Web-Based Ekub Management System and is recorded in the immutable audit log.');
    doc.end();
    out.on('finish', resolve);
    out.on('error', reject);
  });
  await db.query('UPDATE receipts SET pdf_path = ? WHERE receipt_id = ? AND pdf_path IS NULL', [path.relative(config().paths.root, file), receipt.receipt_id]);
  return file;
}

module.exports = { issueContributionReceipt, issuePayoutReceipt, voidForContribution, findByNumber, pdfFor };
