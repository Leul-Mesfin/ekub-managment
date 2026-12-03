/** Forgot password (request link) and reset password (set new) pages - FR-1.5. */
import { api } from '../api.js';
import { h, field, input, passwordInput, themeToggle, showErrors, clearErrors, alertBox, busy, clear } from '../ui.js';

const root = document.getElementById('app');
const token = new URLSearchParams(location.search).get('token');
const isReset = location.pathname.endsWith('reset-password.html');
const isSetup = new URLSearchParams(location.search).get('setup') === '1'; // first password for a new staff account
const msg = h('div');
msg.style.marginBottom = '14px';

function frame(title, sub, body) {
  const logo = h('div', { class: 'auth-logo', text: 'E' });
  clear(root, h('div', { class: 'auth-theme' }, themeToggle()), h('div', { class: 'auth-page' }, h('div', { class: 'auth-card' }, logo, h('h1', { text: title }), h('p', { class: 'sub', text: sub }), msg, body,
    h('div', { class: 'auth-foot' }, h('a', { href: '/login.html', text: 'Back to sign in' })))));
}

if (!isReset) {
  const email = input('email', { type: 'email', placeholder: 'you@example.com', autocomplete: 'email' });
  const submit = h('button', { class: 'btn primary block', type: 'submit', text: 'Send reset link' });
  submit.style.marginTop = '20px';
  const form = h('form', { novalidate: true }, field('Registered email address', email, { name: 'email' }), submit);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearErrors(form); clear(msg);
    await busy(submit, async () => {
      try {
        const r = await api('/auth/password/forgot', { method: 'POST', body: { email: email.value.trim() } });
        clear(msg, alertBox('success', null, `${r.message} The link is valid for 30 minutes.`));
        form.reset();
      } catch (err) { err.handled = true; if (!showErrors(form, err)) clear(msg, alertBox('error', null, err.message)); }
    });
  });
  frame('Reset your password', 'Enter the email address registered to your account.', form);
} else {
  const pwBox = passwordInput('password', { autocomplete: 'new-password' });
  const pw2Box = passwordInput('confirm', { autocomplete: 'new-password' });
  const pw = pwBox.input;
  const pw2 = pw2Box.input;
  const submit = h('button', { class: 'btn primary block', type: 'submit', text: isSetup ? 'Save password' : 'Set new password' });
  submit.style.marginTop = '20px';
  const form = h('form', { novalidate: true },
    field(isSetup ? 'Password' : 'New password', pwBox, { name: 'password', hint: 'At least 8 characters with letters and numbers.' }),
    h('div', { class: 'field' }), field(isSetup ? 'Confirm password' : 'Confirm new password', pw2Box, { name: 'confirm' }), submit);
  if (!token) clear(msg, alertBox('error', null, 'This reset link is incomplete. Request a new one.'));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearErrors(form); clear(msg);
    if (pw.value !== pw2.value) { showErrors(form, { details: { fields: { confirm: 'The passwords do not match.' } } }); return; }
    await busy(submit, async () => {
      try {
        await api('/auth/password/reset', { method: 'POST', body: { token, password: pw.value } });
        location.href = '/login.html?reason=reset';
      } catch (err) { err.handled = true; if (!showErrors(form, err)) clear(msg, alertBox('error', null, err.message)); }
    });
  });
  frame(isSetup ? 'Welcome - choose your password' : 'Choose a new password', isSetup ? 'Set the password for your new staff account. You will use it to sign in.' : 'Your new password replaces the old one immediately.', form);
}
