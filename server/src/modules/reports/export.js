'use strict';
/** CSV and PDF export of tabular reports (FR-9.2). */
const PDFDocument = require('pdfkit');

function csvCell(v) {
  if (v === null || v === undefined) return '';
  let s = v instanceof Date ? v.toISOString() : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // spreadsheet formula injection guard
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCsv(rows, columns) {
  if (!rows.length && !columns) return '';
  const cols = columns || Object.keys(rows[0]).map((k) => ({ key: k, label: k }));
  const lines = [cols.map((c) => csvCell(c.label)).join(',')];
  for (const r of rows) lines.push(cols.map((c) => csvCell(r[c.key])).join(','));
  return `﻿${lines.join('\r\n')}\r\n`;
}

/** Renders a report { title, subtitle, columns, rows, totals } to a PDF buffer (landscape A4). */
function toPdf(report) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 36 });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const pageW = doc.page.width - 72;
    const header = () => {
      doc.fontSize(9).fillColor('#667085').text('Addis Digital Ekub Association - Web-Based Ekub Management System', 36, 24);
    };
    header();
    doc.moveDown(0.6).fontSize(16).fillColor('#0f2a4a').text(report.title, 36);
    if (report.subtitle) doc.fontSize(9).fillColor('#475467').text(report.subtitle);
    doc.fontSize(8).fillColor('#667085').text(`Generated ${new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Addis_Ababa', dateStyle: 'medium', timeStyle: 'short' }).format(new Date())} EAT`);
    doc.moveDown(0.8);

    const cols = report.columns;
    const weights = cols.map((c) => c.width || 1);
    const totalW = weights.reduce((a, b) => a + b, 0);
    const widths = weights.map((w) => (w / totalW) * pageW);
    const drawRow = (cells, bold, shade) => {
      const heights = cells.map((c, i) => doc.heightOfString(String(c ?? ''), { width: widths[i] - 6, fontSize: 8 }));
      const h = Math.max(...heights, 10) + 6;
      if (doc.y + h > doc.page.height - 40) { doc.addPage(); header(); doc.y = 44; }
      const y = doc.y;
      if (shade) doc.rect(36, y, pageW, h).fill(shade);
      let x = 36;
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8).fillColor('#101828');
      cells.forEach((c, i) => { doc.text(String(c ?? ''), x + 3, y + 3, { width: widths[i] - 6, align: cols[i].align || 'left' }); x += widths[i]; });
      doc.y = y + h;
    };
    drawRow(cols.map((c) => c.label), true, '#eef2f6');
    report.rows.forEach((r, idx) => drawRow(cols.map((c) => r[c.key]), false, idx % 2 ? '#fafbfc' : null));
    if (report.totals) drawRow(cols.map((c) => report.totals[c.key] ?? ''), true, '#eef2f6');
    if (!report.rows.length) doc.moveDown().font('Helvetica').fontSize(9).fillColor('#667085').text('No records for the selected criteria.');
    doc.end();
  });
}

module.exports = { toCsv, toPdf };
