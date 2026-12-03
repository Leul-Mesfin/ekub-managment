/** Member list with search and state filter. */
import { api } from '../api.js';
import { initShell, roleBase } from '../shell.js';
import { h, clear, fmt, card, table, badge, pageHead, loading, alertBox, input, select, field, qs } from '../ui.js';

const { user, main } = await initShell({ roles: ['ADMIN', 'RECORD_OFFICER', 'AUDITOR'], active: 'members' });
const base = roleBase(user.role);

const q = input('q', { placeholder: 'Name, member ID, national ID or phone', value: qs('q') || '' });
const state = select('state', [{ value: '', label: 'All states' }, ...['ACTIVE', 'AT_RISK', 'FLAGGED', 'AWARDED', 'BLACKLISTED', 'EXITED', 'PENDING'].map((s) => ({ value: s, label: fmt.label(s), selected: qs('state') === s }))]);
const type = select('personType', [{ value: 'MEMBER', label: 'Members' }, { value: 'GUARANTOR', label: 'Guarantors only' }]);
const results = h('div');

async function load() {
  clear(results, loading());
  try {
    const rows = await api('/members', { query: { q: q.value.trim(), state: state.value, personType: type.value } });
    clear(results, table([
      { label: 'Member ID', render: (m) => h('a', { href: `${base}/member.html?id=${m.member_id}`, text: fmt.memberCode(m.member_id) }) },
      { label: 'Full name', key: 'full_name' },
      { label: 'Phone', key: 'phone' },
      { label: 'Groups', num: true, key: 'active_groups' },
      { label: 'Payout account', render: (m) => (m.person_type === 'GUARANTOR' ? '-' : m.chapa_account_verified ? badge('VERIFIED') : badge('PENDING', 'Unverified')) },
      { label: 'Joined', render: (m) => fmt.date(m.joined_at) },
      { label: 'State', render: (m) => (m.person_type === 'GUARANTOR' ? badge('SYSTEM', 'Guarantor') : badge(m.state)) },
    ], rows, { empty: 'No members match your search.', onRow: (m) => { location.href = `${base}/member.html?id=${m.member_id}`; } }));
  } catch (e) { clear(results, alertBox('error', null, e.message)); }
}

let t;
q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(load, 250); });
state.addEventListener('change', load);
type.addEventListener('change', load);

const actions = [];
if (user.role === 'RECORD_OFFICER') actions.push(h('a', { class: 'btn primary', href: '/officer/register.html', text: 'Register member' }));
if (user.role === 'ADMIN') actions.push(h('a', { class: 'btn primary', href: '/admin/register.html', text: 'Register member' }));

clear(main,
  pageHead(user.role === 'RECORD_OFFICER' ? 'Member List' : 'Members', 'Every member is uniquely identified by national ID and may belong to several groups (BR-M-01).', actions),
  card(null, h('div', null, h('div', { class: 'card-body' }, h('div', { class: 'filters' }, field('Search', q), field('State', state), field('Show', type))), results)));
load();
