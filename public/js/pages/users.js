/** Manage Users (Admin): staff accounts, suspension, unlock, password set. Every account has exactly one role (BR-A-01). */
import { api } from '../api.js';
import { initShell } from '../shell.js';
import { h, clear, fmt, card, table, badge, pageHead, loading, alertBox, modal, field, input, passwordInput, select, showErrors, formData, toast, confirmDialog } from '../ui.js';

const { user, main } = await initShell({ roles: ['ADMIN'], active: 'users' });

function createUser() {
  const f = h('form', { class: 'form-grid', novalidate: true },
    field('Username', input('username', { autocomplete: 'off' }), { name: 'username' }),
    field('Email', input('email', { type: 'email' }), { name: 'email' }),
    field('Role', select('role', [{ value: 'RECORD_OFFICER', label: 'Record Officer' }, { value: 'AUDITOR', label: 'Auditor' }, { value: 'ADMIN', label: 'Admin (Equb Manager)' }]), { name: 'role' }),
    h('div', { class: 'full' }, alertBox('info', null, 'You do not choose a password. The new staff member receives an email with a link to set their own password (valid for 72 hours). Member accounts are created through member registration.')));
  modal({ title: 'Create staff account', body: f, actions: [{ label: 'Cancel' }, { label: 'Create account', kind: 'primary', onClick: async () => {
    try {
      const d = formData(f);
      const r = await api('/users', { method: 'POST', body: d });
      render();
      if (r.emailed) toast(`Account created. A link to set the password was emailed to ${d.email}.`, 'success', 8000);
      else showLink('Account created', d.email, r.setupLink);
    } catch (e) { e.handled = true; if (!showErrors(f, e)) toast(e.message, 'error'); return true; }
  } }] });
}

/** Email is not configured: show the set-password link so the Admin can pass it on. */
function showLink(title, email, link) {
  const box = input('link', { value: link, readonly: true });
  modal({ title, body: h('div', { class: 'stack' },
    alertBox('warning', 'Email is not set up yet.', `Send this link to ${email} yourself (it works once, for 72 hours). Set SMTP_USER and SMTP_PASS in .env to email it automatically.`),
    h('div', { class: 'link-field' }, box, h('button', { class: 'btn', type: 'button', text: 'Copy', onclick: async () => { try { await navigator.clipboard.writeText(link); toast('Link copied.', 'success'); } catch (_) { box.select(); } } }))) });
}

async function sendLink(u) {
  if (!(await confirmDialog('Send password link', `Email ${u.email} a link to set a new password? The current password keeps working until the link is used.`, { confirmLabel: 'Send link' }))) return;
  try {
    const r = await api(`/users/${u.user_id}/password-link`, { method: 'POST' });
    if (r.emailed) toast(`Password link sent to ${r.to}.`, 'success'); else showLink('Password link', r.to, r.setupLink);
  } catch (e) { toast(e.message, 'error'); }
}

function setPassword(u) {
  const f = h('form', { novalidate: true }, field('New password', passwordInput('password', { autocomplete: 'new-password' }), { name: 'password', hint: 'Also unlocks the account. Prefer "Send link" so only the user knows the password.' }));
  modal({ title: `Set password for ${u.username}`, body: f, actions: [{ label: 'Cancel' }, { label: 'Set password', kind: 'primary', onClick: async () => {
    try { await api(`/users/${u.user_id}/password`, { method: 'POST', body: formData(f) }); toast('Password updated.', 'success'); render(); } catch (e) { e.handled = true; if (!showErrors(f, e)) toast(e.message, 'error'); return true; }
  } }] });
}

async function setStatus(u, status) {
  const verb = status === 'SUSPENDED' ? 'Suspend' : u.status === 'LOCKED' ? 'Unlock' : 'Reactivate';
  if (!(await confirmDialog(`${verb} account`, `${verb} ${u.username}?`, { confirmLabel: verb, kind: status === 'SUSPENDED' ? 'danger' : 'primary' }))) return;
  try { await api(`/users/${u.user_id}/status`, { method: 'PATCH', body: { status } }); toast(`Account ${verb.toLowerCase()}ed.`, 'success'); render(); } catch (e) { toast(e.message, 'error'); }
}

async function render() {
  clear(main, loading());
  try {
    const users = await api('/users');
    const isLocked = (u) => u.status === 'LOCKED' || (u.locked_until && new Date(u.locked_until) > new Date());
    clear(main,
      pageHead('Manage Users', 'Staff accounts and member portal accounts.', [h('button', { class: 'btn primary', type: 'button', text: 'Create staff account', onclick: createUser })]),
      card(null, table([
        { label: 'Username', key: 'username' },
        { label: 'Name', render: (u) => u.full_name || '-' },
        { label: 'Email', key: 'email' },
        { label: 'Role', render: (u) => badge(u.role, fmt.label(u.role)) },
        { label: 'Status', render: (u) => (isLocked(u) ? badge('LOCKED') : badge(u.status)) },
        { label: 'Last sign-in (EAT)', render: (u) => fmt.datetime(u.last_login_at) },
        { label: '', cls: 'actions', render: (u) => [
          h('button', { class: 'btn sm', type: 'button', text: 'Send link', title: 'Email a link to set a new password', onclick: () => sendLink(u) }),
          h('button', { class: 'btn sm', type: 'button', text: 'Set password', onclick: () => setPassword(u) }),
          isLocked(u) ? h('button', { class: 'btn sm', type: 'button', text: 'Unlock', onclick: () => setStatus(u, 'ACTIVE') }) : null,
          u.user_id !== user.id ? (u.status === 'SUSPENDED'
            ? h('button', { class: 'btn sm', type: 'button', text: 'Reactivate', onclick: () => setStatus(u, 'ACTIVE') })
            : h('button', { class: 'btn sm', type: 'button', text: 'Suspend', onclick: () => setStatus(u, 'SUSPENDED') })) : null,
        ] },
      ], users)));
  } catch (e) { clear(main, alertBox('error', 'Could not load users.', e.message)); }
}
render();
