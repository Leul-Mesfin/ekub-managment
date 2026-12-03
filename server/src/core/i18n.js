'use strict';
/**
 * User-visible strings live in locales/en.json (Section 3.5.6.6) so an
 * Amharic translation can be added without source changes.
 */
const fs = require('fs');
const path = require('path');

const strings = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../locales/en.json'), 'utf8'));

function t(key, vars = {}) {
  const parts = key.split('.');
  let v = strings;
  for (const p of parts) v = v && v[p];
  if (typeof v !== 'string') return key;
  return v.replace(/\{(\w+)\}/g, (_, k) => (vars[k] !== undefined ? String(vars[k]) : `{${k}}`));
}

module.exports = { t };
