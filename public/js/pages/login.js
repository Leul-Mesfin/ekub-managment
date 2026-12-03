import { api, session, homeFor } from '../api.js';
import { h, field, input, passwordInput, themeToggle, showErrors, clearErrors, alertBox, busy, clear } from '../ui.js';

const root = document.getElementById('app');
const reason = new URLSearchParams(location.search).get('reason');
const notices = {
  idle: ['info', 'Your session ended after 30 minutes of inactivity. Please sign in again.'],
  expired: ['info', 'Your session has expired. Please sign in again.'],
  logout: ['success', 'You have been signed out.'],
  reset: ['success', 'Your password has been changed. Sign in with your new password.'],
};

if (session.token && !reason) {
  api('/auth/me').then((u) => { location.href = homeFor(u.role); }).catch(() => session.clear());
}

const msg = h('div');
if (notices[reason]) msg.appendChild(alertBox(notices[reason][0], null, notices[reason][1]));

const username = input('username', { placeholder: 'Your email address or username', autocomplete: 'username', required: true });
const passwordBox = passwordInput('password', { placeholder: 'Enter your password', autocomplete: 'current-password', required: true });
const password = passwordBox.input;
const submit = h('button', { class: 'btn primary block', type: 'submit', text: 'Login' });
submit.style.marginTop = '22px';

const form = h('form', { novalidate: true },
  field('Email or username', username, { name: 'username', hint: 'Members sign in with their email address.' }),
  field('Password', passwordBox, { name: 'password' }),
  submit);

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  clearErrors(form);
  clear(msg);
  const fields = {};
  if (!username.value.trim()) fields.username = 'Enter your email address or username.';
  if (!password.value) fields.password = 'Enter your password.';
  if (Object.keys(fields).length) { showErrors(form, { details: { fields } }); return; }
  await busy(submit, async () => {
    try {
      const res = await api('/auth/login', { method: 'POST', body: { username: username.value.trim(), password: password.value } });
      session.set(res.token, res.expiresAt);
      location.href = homeFor(res.user.role);
    } catch (err) {
      err.handled = true;
      if (!showErrors(form, err)) {
        const d = err.details || {};
        const extra = d.attemptsRemaining !== undefined ? ` ${d.attemptsRemaining} attempt(s) remaining before the account is locked for 15 minutes.` : '';
        msg.appendChild(alertBox(d.lockedMinutesRemaining ? 'warning' : 'error', null, err.message + extra));
      }
      password.value = '';
      password.focus();
    }
  });
});

const logo = h('div', { class: 'auth-logo' });
logo.textContent = 'E';
const msgWrap = h('div');
msgWrap.style.marginBottom = '14px';
msgWrap.appendChild(msg);

clear(root, h('div', { class: 'auth-theme' }, themeToggle()), h('div', { class: 'auth-page' },
  h('div', null,
    h('div', { class: 'auth-card' },
      logo,
      h('h1', { text: 'Addis Digital Ekub' }),
      h('p', { class: 'sub', text: 'Sign in to your account' }),
      msgWrap,
      form,
      h('div', { class: 'auth-foot' }, h('a', { href: '/forgot-password.html', text: 'Forgot Password?' }))),
    h('p', { class: 'auth-org', text: 'Web-Based Ekub Management System - Addis Digital Ekub Association, Merkato' }))));
username.focus();
