/** Blacklist: flagged-member review (BR-B-01), active entries, history, Admin clearance with audit comment. */
import { api } from '../api.js';
import { initShell, roleBase } from '../shell.js';
import { h, clear, fmt, card, table, badge, pageHead, loading, alertBox, modal, field, showErrors, formData, toast } from '../ui.js';

const { user, main } = await initShell({ roles: ['ADMIN', 'AUDITOR', 'RECORD_OFFICER'], active: 'blacklist' });
const isAdmin = user.role === 'ADMIN';
const base = roleBase(user.role);

function commentAction(title, url, okMsg, kind, intro) {
  const f = h('form', { novalidate: true, class: 'stack' }, intro ? alertBox('info', null, intro) : null,
    field('Audit comment', h('textarea', { class: 'input', name: 'comment' }), { name: 'comment', hint: 'Required, at least 10 characters. Stored in the immutable audit log.' }));
  modal({ title, body: f, actions: [{ label: 'Cancel' }, { label: title, kind, onClick: async () => {
    try { await api(url, { method: 'POST', body: formData(f) }); toast(okMsg, 'success'); render(); } catch (e) { e.handled = true; if (!showErrors(f, e)) toast(e.message, 'error'); return true; }
  } }] });
}

const REASON = { CONSECUTIVE_OVERDUE: 'Consecutive overdue', POST_PAYOUT_DEFAULT: 'Post-payout default', MANUAL_ADMIN: 'Manual (Admin)' };

async function render() {
  clear(main, loading());
  try {
    const [flagged, entries] = await Promise.all([
      user.role === 'RECORD_OFFICER' ? Promise.resolve([]) : api('/blacklist/flagged'),
      api('/blacklist', { query: { all: '1' } }),
    ]);
    const active = entries.filter((e) => !e.cleared_at);
    const cleared = entries.filter((e) => e.cleared_at);
    const memberLink = (r) => h('a', { href: `${base}/member.html?id=${r.member_id}`, text: `${r.full_name} (${fmt.memberCode(r.member_id)})` });
    clear(main,
      pageHead('Blacklist', 'The blacklist applies to every group on the platform and is lifted only by explicit Admin action with an audit comment (BR-B-03).'),
      user.role !== 'RECORD_OFFICER' ? card('Flagged for review', table([
        { label: 'Member', render: memberLink }, { label: 'National ID', key: 'national_id' }, { label: 'Phone', key: 'phone' },
        { label: 'Overdue contributions', num: true, key: 'overdue_count' }, { label: 'Owed incl. penalties', num: true, render: (r) => fmt.etb(r.overdue_total) },
        isAdmin ? { label: '', cls: 'actions', render: (r) => [
          h('button', { class: 'btn sm', type: 'button', text: 'Dismiss', onclick: () => commentAction('Dismiss flag', `/blacklist/flagged/${r.member_id}/dismiss`, 'Flag dismissed. Member returned to AT RISK.', 'primary') }),
          h('button', { class: 'btn sm danger', type: 'button', text: 'Confirm blacklist', onclick: () => commentAction('Confirm blacklist', `/blacklist/flagged/${r.member_id}/confirm`, 'Member blacklisted.', 'danger', 'The member will be blocked from every group on the platform.') }),
        ] } : null,
      ].filter(Boolean), flagged, { empty: 'No members are flagged. Members with three consecutive overdue contributions appear here.' }), { subtitle: 'Three consecutive OVERDUE contributions (BR-B-01).' }) : null,
      card('Active blacklist', table([
        { label: 'Member', render: memberLink }, { label: 'National ID', key: 'national_id' }, { label: 'Reason', render: (r) => badge('FAILED', REASON[r.reason]) },
        { label: 'Comment', render: (r) => r.listing_comment || '-' }, { label: 'Listed', render: (r) => fmt.datetime(r.listed_at) },
        { label: 'By', render: (r) => r.listed_by_username || 'Scheduler' },
        isAdmin ? { label: '', cls: 'actions', render: (r) => h('button', { class: 'btn sm', type: 'button', text: 'Clear', onclick: () => commentAction('Clear blacklist entry', `/blacklist/${r.blacklist_id}/clear`, 'Blacklist entry cleared.', 'primary', 'Clearing restores the member to ACTIVE.') }) } : null,
      ].filter(Boolean), active, { empty: 'Nobody is blacklisted.' })),
      card('Cleared entries', table([
        { label: 'Member', render: memberLink }, { label: 'Reason', render: (r) => REASON[r.reason] },
        { label: 'Listed', render: (r) => fmt.datetime(r.listed_at) }, { label: 'Cleared', render: (r) => fmt.datetime(r.cleared_at) },
        { label: 'Cleared by', key: 'cleared_by_username' }, { label: 'Audit comment', key: 'audit_comment' },
      ], cleared, { empty: 'No cleared entries.' })));
  } catch (e) { clear(main, alertBox('error', 'Could not load the blacklist.', e.message)); }
}
render();
