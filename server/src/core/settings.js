'use strict';
/**
 * Runtime configuration table reader (Section 3.5.7.4). Values are read at
 * request time with a short cache TTL so changes need no restart.
 *
 * Business rules can be overridden per Equb group (group_rules). A rule read for a
 * group returns the group's own value when one is set, otherwise the system default.
 */
const db = require('./db');

const TTL_MS = 30 * 1000;
let cache = null;
let groupCache = null;
let loadedAt = 0;

/** Rules an Admin may set differently for individual groups. */
const GROUP_RULE_KEYS = [
  'grace_period_days', 'penalty_rate_bp', 'penalty_fixed_amount', 'early_winner_percent',
  'vote_threshold_percent', 'vote_duration_days',
];

async function load() {
  if (!cache || Date.now() - loadedAt > TTL_MS) {
    const rows = await db.query('SELECT config_key, config_value, description, updated_at FROM system_config ORDER BY config_key');
    const overrides = await db.query('SELECT group_id, config_key, config_value FROM group_rules');
    cache = Object.fromEntries(rows.map((r) => [r.config_key, r]));
    groupCache = new Map();
    for (const o of overrides) {
      if (!groupCache.has(o.group_id)) groupCache.set(o.group_id, {});
      groupCache.get(o.group_id)[o.config_key] = o.config_value;
    }
    loadedAt = Date.now();
  }
}

async function all() {
  await load();
  return cache;
}

function raw(key, groupId) {
  const g = groupId && groupCache.get(Number(groupId));
  if (g && g[key] !== undefined) return g[key];
  return cache[key] ? cache[key].config_value : undefined;
}

async function getInt(key, fallback, groupId) {
  await load();
  const v = parseInt(raw(key, groupId), 10);
  return Number.isFinite(v) ? v : fallback;
}

async function getString(key, fallback, groupId) {
  await load();
  const v = raw(key, groupId);
  return v === undefined ? fallback : v;
}

/** { config_key: [{ group_id, config_value }] } for the Settings screen. */
async function groupOverrides() {
  await load();
  const out = {};
  for (const [groupId, rules] of groupCache) {
    for (const [key, value] of Object.entries(rules)) {
      (out[key] = out[key] || []).push({ group_id: groupId, config_value: value });
    }
  }
  return out;
}

/** Effective rules of one group: [{ key, value, source: 'GROUP' | 'DEFAULT' }]. */
async function effectiveForGroup(groupId) {
  await load();
  const g = groupCache.get(Number(groupId)) || {};
  return GROUP_RULE_KEYS.map((key) => ({
    key,
    value: g[key] !== undefined ? g[key] : (cache[key] ? cache[key].config_value : null),
    source: g[key] !== undefined ? 'GROUP' : 'DEFAULT',
  }));
}

function invalidate() { cache = null; groupCache = null; }

module.exports = { all, getInt, getString, invalidate, groupOverrides, effectiveForGroup, GROUP_RULE_KEYS };
