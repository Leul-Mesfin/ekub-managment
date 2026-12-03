/** Reports (FR-9.1, FR-9.2): preview on screen, export to PDF or CSV. */
import { api, download } from '../api.js';
import { initShell } from '../shell.js';
import { h, clear, card, table, pageHead, loading, alertBox, field, input, select, toast } from '../ui.js';

const { user, main } = await initShell({ roles: ['ADMIN', 'RECORD_OFFICER', 'AUDITOR'], active: 'reports' });
const groups = await api('/groups');

const TYPES = [
  { id: 'group-summary', label: 'Group contribution summary', needs: ['group'] },
  { id: 'member-status', label: 'Member status report', needs: [] },
  { id: 'lottery-log', label: 'Lottery result log', needs: ['groupOptional'] },
  { id: 'chapa-transactions', label: 'Chapa transaction report', needs: ['dates'] },
  { id: 'payout-history', label: 'Payout history', needs: ['groupOptional'] },
];

const type = select('type', TYPES.map((t) => ({ value: t.id, label: t.label })));
const group = select('groupId', groups.map((g) => ({ value: g.group_id, label: g.name })));
const groupOpt = select('groupOpt', [{ value: '', label: 'All groups' }, ...groups.map((g) => ({ value: g.group_id, label: g.name }))]);
const from = input('from', { type: 'date' });
const to = input('to', { type: 'date' });
const fGroup = field('Group', group);
const fGroupOpt = field('Group', groupOpt);
const fFrom = field('From', from);
const fTo = field('To', to);
const out = h('div');

function params() {
  const t = TYPES.find((x) => x.id === type.value);
  const p = {};
  if (t.needs.includes('group')) p.groupId = group.value;
  if (t.needs.includes('groupOptional') && groupOpt.value) p.groupId = groupOpt.value;
  if (t.needs.includes('dates')) { p.from = from.value; p.to = to.value; }
  return p;
}

function sync() {
  const t = TYPES.find((x) => x.id === type.value);
  fGroup.classList.toggle('hidden', !t.needs.includes('group'));
  fGroupOpt.classList.toggle('hidden', !t.needs.includes('groupOptional'));
  fFrom.classList.toggle('hidden', !t.needs.includes('dates'));
  fTo.classList.toggle('hidden', !t.needs.includes('dates'));
  preview();
}

async function preview() {
  if (type.value === 'group-summary' && !group.value) { clear(out, h('div', { class: 'empty', text: 'Create a group to use this report.' })); return; }
  clear(out, loading('Generating report...'));
  try {
    const r = await api(`/reports/${type.value}`, { query: params() });
    clear(out, card(r.title, h('div', null, r.subtitle ? h('div', { class: 'card-body small muted', text: r.subtitle }) : null,
      table(r.columns.map((c) => ({ label: c.label, key: c.key, num: c.align === 'right' })), r.totals ? [...r.rows, r.totals] : r.rows, { empty: 'No records for the selected criteria.' }))));
  } catch (e) { clear(out, alertBox('error', null, e.message)); }
}

const exp = (format) => download(`/reports/${type.value}`, `${type.value}.${format}`, { ...params(), format }).catch((e) => toast(e.message, 'error'));
[type, group, groupOpt, from, to].forEach((el) => el.addEventListener('change', type === el ? sync : preview));

clear(main,
  pageHead('Reports', 'Generate and export reports in PDF or CSV.', [
    h('button', { class: 'btn', type: 'button', text: 'Export CSV', onclick: () => exp('csv') }),
    h('button', { class: 'btn primary', type: 'button', text: 'Export PDF', onclick: () => exp('pdf') }),
  ]),
  card(null, h('div', { class: 'card-body' }, h('div', { class: 'filters' }, field('Report', type), fGroup, fGroupOpt, fFrom, fTo))),
  out);
out.style.marginTop = '16px';
if (user.role === 'RECORD_OFFICER' && type.options.length) type.value = 'group-summary';
sync();
