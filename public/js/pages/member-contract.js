/** Member: view signed contract (text, hash, signature) and change password. */
import { api, imageUrl } from '../api.js';
import { initShell } from '../shell.js';
import { h, clear, fmt, card, pageHead, loading, alertBox, dl, badge, field, input, passwordInput, showErrors, clearErrors, formData, busy } from '../ui.js';

const isPassword = location.pathname.endsWith('change-password.html');
const { user, main } = await initShell({ roles: ['MEMBER', 'ADMIN', 'RECORD_OFFICER', 'AUDITOR'], active: isPassword ? 'password' : 'contract' });

if (isPassword) {
  const form = h('form', { novalidate: true, class: 'stack' },
    field('Current password', passwordInput('currentPassword', { autocomplete: 'current-password' }), { name: 'currentPassword' }),
    field('New password', passwordInput('newPassword', { autocomplete: 'new-password' }), { name: 'newPassword', hint: 'At least 8 characters with letters and numbers.' }),
    field('Confirm new password', passwordInput('confirm', { autocomplete: 'new-password' }), { name: 'confirm' }));
  const msg = h('div');
  const btn = h('button', { class: 'btn primary', type: 'submit', text: 'Change password' });
  form.append(msg, h('div', null, btn));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(btn, async () => {
      clearErrors(form); clear(msg);
      const d = formData(form);
      if (d.newPassword !== d.confirm) { showErrors(form, { details: { fields: { confirm: 'The passwords do not match.' } } }); return; }
      try {
        const r = await api('/auth/password/change', { method: 'POST', body: { currentPassword: d.currentPassword, newPassword: d.newPassword } });
        form.reset();
        clear(msg, alertBox('success', null, r.message));
      } catch (err) { if (!showErrors(form, err)) clear(msg, alertBox('error', null, err.message)); }
    });
  });
  const wrap = card(null, h('div', { class: 'card-body' }, form));
  wrap.style.maxWidth = '520px';
  clear(main, pageHead('Change Password', 'Passwords are stored only as bcrypt hashes.'), wrap);
} else {
  clear(main, loading());
  try {
    const [m, tpl] = await Promise.all([api('/members/me'), api('/contracts/templates/member')]);
    const c = (m.contracts || []).find((x) => x.status === 'SIGNED');
    const img = h('img', { class: 'sig-img', alt: 'Your signature' });
    if (c && c.signature_image_ref) imageUrl(`/contracts/signatures/${encodeURIComponent(c.signature_image_ref)}`).then((u) => { img.src = u; }).catch(() => {});
    clear(main,
      pageHead('My Contract', 'Your electronically signed Member Agreement of Duties and Financial Obligations.'),
      c ? card('Signature record', h('div', { class: 'card-body grid grid-2' },
        dl([['Contract', `#${c.contract_id} (${c.template_version})`], ['Status', badge(c.status)], ['Signed (EAT)', fmt.datetime(c.signed_at)],
          ['Text fingerprint (SHA-256)', h('span', { class: 'mono', text: c.contract_text_hash })],
          ['Matches current template', c.contract_text_hash === tpl.hash ? 'Yes' : 'No - you signed an earlier version']]),
        h('div', null, img))) : alertBox('warning', 'No signed contract on record.', 'Visit the Merkato office to sign your contract.'),
      card('Agreement text', h('div', { class: 'card-body' }, h('div', { class: 'contract-text', text: tpl.text }))));
  } catch (e) {
    clear(main, alertBox('error', 'Could not load your contract.', e.message));
  }
}
void user;
