/**
 * Portal shell: role-specific sidebar navigation, top bar, notifications and
 * session handling for the four portals (Admin, Record Officer, Member, Auditor).
 */
import { api, session, homeFor, trackActivity, logout } from './api.js';
import { h, icon, clear, fmt, loading, themeToggle } from './ui.js';

const I = {
  dashboard: ['M3 13h8V3H3z', 'M13 21h8V11h-8z', 'M13 3h8v6h-8z', 'M3 21h8v-6H3z'],
  users: ['M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2', 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', 'M22 21v-2a4 4 0 0 0-3-3.87', 'M16 3.13a4 4 0 0 1 0 7.75'],
  groups: ['M4 6h16', 'M4 12h16', 'M4 18h10'],
  member: ['M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2', 'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z'],
  register: ['M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2', 'M8.5 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', 'M20 8v6', 'M23 11h-6'],
  money: ['M2 7h20v10H2z', 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M6 12h.01', 'M18 12h.01'],
  payout: ['M12 2v20', 'M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6'],
  lottery: ['M12 2l3 7h7l-5.5 4.5 2 7.5L12 16.5 5.5 21l2-7.5L2 9h7z'],
  shield: ['M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z'],
  ban: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M4.93 4.93l14.14 14.14'],
  report: ['M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z', 'M14 2v6h6', 'M8 13h8', 'M8 17h8'],
  log: ['M4 4h16v16H4z', 'M8 8h8', 'M8 12h8', 'M8 16h5'],
  settings: ['M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z'],
  history: ['M3 12a9 9 0 1 0 3-6.7L3 8', 'M3 3v5h5', 'M12 7v5l4 2'],
  key: ['M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.78 7.78 5.5 5.5 0 0 1 7.78-7.78zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4'],
  contract: ['M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z', 'M14 2v6h6', 'M9 15l2 2 4-4'],
  link: ['M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71', 'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71'],
  bell: ['M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9', 'M13.73 21a2 2 0 0 1-3.46 0'],
  logout: ['M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4', 'M16 17l5-5-5-5', 'M21 12H9'],
  menu: ['M3 6h18', 'M3 12h18', 'M3 18h18'],
  card: ['M1 4h22v16H1z', 'M1 10h22'],
  qr: ['M3 3h7v7H3z', 'M14 3h7v7h-7z', 'M3 14h7v7H3z', 'M14 14h3v3h-3z', 'M20 14h1', 'M14 20h1', 'M18 18h3v3h-3z'],
  vote: ['M9 11l3 3 8-8', 'M20 12v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h9'],
};

const NAV = {
  ADMIN: {
    title: 'Ekub Admin',
    items: [
      ['dashboard', 'Dashboard', '/admin/dashboard.html', I.dashboard],
      ['section', 'Operations'],
      ['users', 'Manage Users', '/admin/users.html', I.users],
      ['groups', 'Ekub Groups', '/admin/groups.html', I.groups],
      ['members', 'Members', '/admin/members.html', I.member],
      ['registrations', 'Self-Registration', '/admin/registrations.html', I.qr],
      ['contributions', 'Contributions', '/admin/contributions.html', I.money],
      ['lottery', 'Lottery Draws', '/admin/lottery.html', I.lottery],
      ['votes', 'Group Votes', '/admin/votes.html', I.vote],
      ['payouts', 'Payout Queue', '/admin/payouts.html', I.payout],
      ['blacklist', 'Blacklist', '/admin/blacklist.html', I.ban],
      ['section', 'Oversight'],
      ['reports', 'Reports', '/admin/reports.html', I.report],
      ['audit', 'Audit Log', '/admin/audit.html', I.log],
      ['settings', 'Settings', '/admin/settings.html', I.settings],
      ['password', 'Change Password', '/admin/change-password.html', I.key],
    ],
  },
  RECORD_OFFICER: {
    title: 'Officer Panel',
    items: [
      ['dashboard', 'Dashboard', '/officer/dashboard.html', I.dashboard],
      ['section', 'Daily work'],
      ['register', 'Register Member', '/officer/register.html', I.register],
      ['registrations', 'Self-Registration', '/officer/registrations.html', I.qr],
      ['record', 'Record Contribution', '/officer/record-contribution.html', I.money],
      ['members', 'Member List', '/officer/members.html', I.member],
      ['groups', 'Ekub Groups', '/officer/groups.html', I.groups],
      ['payments', 'Chapa Payments', '/officer/payments.html', I.card],
      ['payouts', 'Cash Payouts', '/officer/payouts.html', I.payout],
      ['lottery', 'Lottery Draw', '/officer/lottery.html', I.lottery],
      ['reports', 'Reports', '/officer/reports.html', I.report],
      ['password', 'Change Password', '/officer/change-password.html', I.key],
    ],
  },
  AUDITOR: {
    title: 'Audit Portal',
    items: [
      ['dashboard', 'Dashboard', '/auditor/dashboard.html', I.dashboard],
      ['section', 'Financial records'],
      ['contributions', 'Contributions', '/auditor/contributions.html', I.money],
      ['chapa', 'Chapa Transactions', '/auditor/chapa.html', I.card],
      ['payouts', 'Payouts', '/auditor/payouts.html', I.payout],
      ['lottery', 'Lottery Verification', '/auditor/lottery.html', I.shield],
      ['votes', 'Group Votes', '/auditor/votes.html', I.vote],
      ['section', 'Registry'],
      ['members', 'Members', '/auditor/members.html', I.member],
      ['groups', 'Ekub Groups', '/auditor/groups.html', I.groups],
      ['blacklist', 'Blacklist', '/auditor/blacklist.html', I.ban],
      ['section', 'Governance'],
      ['audit', 'Audit Log', '/auditor/audit.html', I.log],
      ['reports', 'Reports', '/auditor/reports.html', I.report],
      ['password', 'Change Password', '/auditor/change-password.html', I.key],
    ],
  },
  MEMBER: {
    title: 'My Ekub',
    items: [
      ['dashboard', 'Dashboard', '/member/dashboard.html', I.dashboard],
      ['pay', 'Pay Contribution', '/member/pay.html', I.card],
      ['history', 'My History', '/member/history.html', I.history],
      ['lottery', 'Lottery Results', '/member/lottery.html', I.lottery],
      ['votes', 'Group Votes', '/member/votes.html', I.vote],
      ['payouts', 'My Payouts', '/member/payouts.html', I.payout],
      ['guarantor', 'Guarantor', '/member/guarantor.html', I.link],
      ['contract', 'My Contract', '/member/contract.html', I.contract],
      ['password', 'Change Password', '/member/change-password.html', I.key],
    ],
  },
};

const ROLE_LABEL = { ADMIN: 'Admin (Equb Manager)', RECORD_OFFICER: 'Record Officer', AUDITOR: 'Auditor', MEMBER: 'Member' };

export const roleBase = (role) => ({ ADMIN: '/admin', RECORD_OFFICER: '/officer', AUDITOR: '/auditor', MEMBER: '/member' }[role]);

/**
 * Builds the page frame. Returns { user, main } where main is the content container.
 * roles: roles allowed on this page; active: nav key to highlight.
 */
export async function initShell({ roles, active, crumb }) {
  if (!session.token) { location.href = '/login.html'; return new Promise(() => {}); }
  trackActivity();
  const root = document.getElementById('app');
  clear(root, loading());
  let user;
  try {
    user = await api('/auth/me');
  } catch (_) {
    return new Promise(() => {});
  }
  if (roles && !roles.includes(user.role)) { location.href = homeFor(user.role); return new Promise(() => {}); }

  const nav = NAV[user.role];
  const navEl = h('nav', { class: 'nav', 'aria-label': 'Main navigation' });
  for (const item of nav.items) {
    if (item[0] === 'section') { navEl.appendChild(h('div', { class: 'nav-section', text: item[1] })); continue; }
    const [key, label, href, ic] = item;
    navEl.appendChild(h('a', { href, class: key === active ? 'active' : '', 'aria-current': key === active ? 'page' : null }, icon(ic), h('span', { text: label })));
  }
  navEl.appendChild(h('a', { href: '#', onclick: (e) => { e.preventDefault(); logout(); } }, icon(I.logout), h('span', { text: 'Logout' })));

  const sidebar = h('aside', { class: 'sidebar' },
    h('div', { class: 'brand' }, h('div', { class: 'brand-mark', text: 'E' }), h('div', { class: 'brand-text' }, h('strong', { text: nav.title }), h('span', { text: 'Addis Digital Ekub' }))),
    navEl,
    h('div', { class: 'sidebar-foot' }, 'Logged in as ', h('strong', { text: user.username })));

  const bell = h('button', { class: 'icon-btn', 'aria-label': 'Notifications', type: 'button' }, icon(I.bell));
  if (user.unreadNotifications > 0) bell.appendChild(h('span', { class: 'dot' }));
  bell.addEventListener('click', () => toggleNotifications(bell));

  const topbar = h('header', { class: 'topbar' },
    h('button', { class: 'icon-btn menu-btn', 'aria-label': 'Open menu', type: 'button', onclick: () => document.body.classList.toggle('nav-open') }, icon(I.menu)),
    h('div', { class: 'crumb', text: crumb || ROLE_LABEL[user.role] }),
    h('div', { class: 'spacer' }),
    themeToggle(),
    bell,
    h('div', { class: 'user-chip' },
      h('div', { class: 'avatar', text: fmt.initials(user.fullName || user.username) }),
      h('div', { class: 'who' }, h('strong', { text: user.fullName || user.username }), h('span', { text: ROLE_LABEL[user.role] }))));

  const main = h('main', { class: 'content', id: 'main' });
  clear(root, h('div', { class: 'layout' }, sidebar, h('div', { class: 'backdrop-mobile', onclick: () => document.body.classList.remove('nav-open') }),
    h('div', { class: 'main' }, topbar, main)));
  return { user, main };
}

let panel = null;
async function toggleNotifications(anchor) {
  if (panel) { panel.remove(); panel = null; return; }
  panel = h('div', { class: 'panel', role: 'dialog', 'aria-label': 'Notifications' },
    h('div', { class: 'card-head' }, h('h3', { text: 'Notifications' })),
    h('div', { class: 'panel-list' }, loading()));
  anchor.closest('.topbar').appendChild(panel);
  const list = panel.querySelector('.panel-list');
  try {
    const items = await api('/auth/notifications');
    clear(list, items.length ? items.map((n) => h('div', { class: `notif${n.read_at ? '' : ' unread'}` },
      h('strong', { text: n.title }), h('p', { text: n.body }), h('time', { text: fmt.datetime(n.created_at) }))) : h('div', { class: 'empty', text: 'No notifications yet.' }));
    if (items.some((n) => !n.read_at)) {
      await api('/auth/notifications/read', { method: 'POST' });
      const dot = anchor.querySelector('.dot');
      if (dot) dot.remove();
    }
  } catch (e) {
    clear(list, h('div', { class: 'empty', text: e.message }));
  }
}

export { I as icons };
