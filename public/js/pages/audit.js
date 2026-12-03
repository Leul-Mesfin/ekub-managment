/** Immutable audit log with filters by user, date range, action and entity (FR-9.3, FR-9.4). */
import { api, download } from '../api.js';
import { initShell } from '../shell.js';
import { h, clear, fmt, card, table, badge, pageHead, loading, alertBox, field, input, select, toast, qs, modal } from '../ui.js';

const { main } = await initShell({ roles: ['ADMIN', 'AUDITOR'], active: 'audit' });
const [users, facets] = await Promise.all([api('/users').catch(() => []), api('/audit/facets')]);

const f = {
  userId: select('userId', [{ value: '', label: 'All users' }, ...users.map((u) => ({ value: u.user_id, label: `${u.username} (${fmt.label(u.role)})` }))]),
  actorType: select('actorType', [{ value: '', label: 'All actors' }, ...['USER', 'SCHEDULER', 'CHAPA', 'SYSTEM'].map((v) => ({ value: v, label: fmt.label(v) }))]),
  action: select('action', [{ value: '', label: 'All actions' }, ...facets.actions.map((a) => ({ value: a, label: fmt.label(a) }))]),
  entity: select('entity', [{ value: '', label: 'All entities' }, ...facets.entities.map((a) => ({ value: a, label: a }))]),
  outcome: select('outcome', [{ value: '', label: 'Any outcome' }, ...['SUCCESS', 'FAILED', 'INFO'].map((v) => ({ value: v, label: fmt.label(v), selected: qs('outcome') === v }))]),
  from: input('from', { type: 'date' }),
  to: input('to', { type: 'date' }),
};
let page = 1;
const results = h('div');
const query = () => Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.value]));

function showDetails(r) {
  let details = r.details_json;
  if (typeof details === 'string') { try { details = JSON.parse(details); } catch (_) { /* keep */ } }
  modal({ title: `Audit entry #${r.log_id}`, body: h('div', { class: 'stack' },
    h('dl', { class: 'dl' }, ...[['Time (EAT)', fmt.datetime(r.occurred_at)], ['Actor', r.username || fmt.label(r.actor_type)], ['Action', r.action], ['Target', r.target_entity ? `${r.target_entity} #${r.target_id || '-'}` : '-'], ['Outcome', r.outcome], ['IP address', r.ip_address || '-']]
      .flatMap(([k, v]) => [h('dt', { text: k }), h('dd', { text: String(v) })])),
    h('pre', { class: 'mono contract-text', text: details ? JSON.stringify(details, null, 2) : 'No details.' })) });
}

async function load() {
  clear(results, loading());
  try {
    const r = await api('/audit', { query: { ...query(), page, pageSize: 50 } });
    const pages = Math.max(1, Math.ceil(r.total / r.pageSize));
    clear(results,
      table([
        { label: 'Time (EAT)', render: (x) => h('span', { class: 'nowrap', text: fmt.datetime(x.occurred_at) }) },
        { label: 'Actor', render: (x) => (x.username ? x.username : badge(x.actor_type)) },
        { label: 'Action', render: (x) => fmt.label(x.action) },
        { label: 'Target', render: (x) => (x.target_entity ? `${x.target_entity}${x.target_id ? ` #${x.target_id}` : ''}` : '-') },
        { label: 'Outcome', render: (x) => badge(x.outcome) },
        { label: 'IP', render: (x) => x.ip_address || '-' },
      ], r.rows, { empty: 'No audit entries match the filters.', onRow: showDetails }),
      h('div', { class: 'pager' }, h('span', { text: `${r.total} entries - page ${page} of ${pages}` }),
        h('div', { class: 'page-actions' },
          h('button', { class: 'btn sm', type: 'button', text: 'Previous', disabled: page <= 1, onclick: () => { page--; load(); } }),
          h('button', { class: 'btn sm', type: 'button', text: 'Next', disabled: page >= pages, onclick: () => { page++; load(); } }))));
  } catch (e) { clear(results, alertBox('error', null, e.message)); }
}

Object.values(f).forEach((el) => el.addEventListener('change', () => { page = 1; load(); }));
clear(main,
  pageHead('Audit Log', 'Insert-only record of every state-changing operation. Entries cannot be edited or deleted at the database level.',
    [h('button', { class: 'btn', type: 'button', text: 'Export CSV', onclick: () => download('/audit', 'audit-log.csv', { ...query(), format: 'csv' }).catch((e) => toast(e.message, 'error')) })]),
  card(null, h('div', null, h('div', { class: 'card-body' }, h('div', { class: 'filters' },
    field('User', f.userId), field('Actor type', f.actorType), field('Action', f.action), field('Entity', f.entity), field('Outcome', f.outcome), field('From', f.from), field('To', f.to))), results)));
load();
