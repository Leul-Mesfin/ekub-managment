/**
 * Guarantor co-signature for early winners (FR-6.2, FR-6.3, BR-G-02, BR-G-03).
 * Used by the member (own record) or by a Record Officer / Admin with ?memberId=.
 */
import { api } from '../api.js';
import { initShell, roleBase } from '../shell.js';
import { h, clear, fmt, card, pageHead, loading, alertBox, field, input, showErrors, clearErrors, formData, busy, qs, dl } from '../ui.js';
import { createSignaturePad } from '../signature-pad.js';

const { user, main } = await initShell({ roles: ['MEMBER', 'RECORD_OFFICER', 'ADMIN'], active: user0() });
function user0() { return location.pathname.startsWith('/member/') ? 'guarantor' : 'members'; }
clear(main, loading());

const memberId = user.role === 'MEMBER' ? user.memberId : Number(qs('memberId'));

try {
  const [m, payouts, tpl] = await Promise.all([
    api(user.role === 'MEMBER' ? '/members/me' : `/members/${memberId}`),
    api('/payouts', user.role === 'MEMBER' ? undefined : { query: { memberId } }),
    api('/contracts/templates/guarantor'),
  ]);
  const signed = (m.contracts || []).find((c) => c.status === 'SIGNED' && c.guarantor_signed_at);
  const early = payouts.find((p) => p.is_early_winner && ['PENDING_APPROVAL', 'CANCELLED', 'DISBURSEMENT_FAILED', 'APPROVED'].includes(p.status));
  const head = pageHead('Guarantor co-signature', 'Early winners (first 30% of rounds) must nominate a guarantor who accepts joint liability before the payout is released.');

  if (signed) {
    clear(main, head, card('Guarantor on record', h('div', { class: 'card-body stack' },
      alertBox('success', 'A guarantor has co-signed.', 'The payout can now be reviewed by the Equb Manager.'),
      dl([['Guarantor', signed.guarantor_name], ['Phone', signed.guarantor_phone], ['Co-signed (EAT)', fmt.datetime(signed.guarantor_signed_at)], ['Agreement hash', h('span', { class: 'mono', text: signed.guarantor_text_hash })]]))));
  } else if (!early) {
    clear(main, head, card(null, h('div', { class: 'card-body' }, alertBox('info', 'No guarantor is required.', `${user.role === 'MEMBER' ? 'You do' : `${m.full_name} does`} not have an early-winner payout awaiting release.`))));
  } else {
    const pad = createSignaturePad({ hint: 'Guarantor signature' });
    const contract = h('div', { class: 'contract-text', tabindex: '0', text: tpl.text });
    const ack = h('input', { type: 'checkbox', name: 'acknowledged', disabled: true });
    contract.addEventListener('scroll', () => { if (contract.scrollTop + contract.clientHeight >= contract.scrollHeight - 8) ack.disabled = false; });
    const form = h('form', { class: 'form-grid', novalidate: true },
      field('Guarantor full name', input('fullName'), { name: 'fullName' }),
      field('Guarantor national ID', input('nationalId'), { name: 'nationalId', hint: 'Must not be guaranteeing another active early winner (BR-G-02).' }),
      field('Phone number', input('phone', { type: 'tel', placeholder: '0911223344' }), { name: 'phone' }),
      field('Date of birth', input('dateOfBirth', { type: 'date', max: fmt.todayEat() }), { name: 'dateOfBirth' }),
      field('Address', input('address'), { name: 'address', full: true, optional: true }));
    const msg = h('div');
    const submit = h('button', { class: 'btn primary', type: 'button', text: 'Submit co-signature' });
    submit.addEventListener('click', () => busy(submit, async () => {
      clearErrors(form); clear(msg);
      if (!ack.checked) { clear(msg, alertBox('error', null, 'The guarantor must scroll through and accept the agreement.')); return; }
      if (pad.isEmpty()) { clear(msg, alertBox('error', null, 'The guarantor must sign on the pad.')); return; }
      try {
        await api(`/contracts/${memberId}/guarantor`, { method: 'POST', body: { ...formData(form), acknowledged: true, signatureDataUrl: pad.toDataURL(), textHash: tpl.hash } });
        clear(main, head, card(null, h('div', { class: 'card-body stack' },
          alertBox('success', 'Guarantor co-signature recorded.', 'The Equb Manager has been notified that the payout can be reviewed.'),
          h('a', { class: 'btn primary', href: user.role === 'MEMBER' ? '/member/dashboard.html' : `${roleBase(user.role)}/member.html?id=${memberId}`, text: 'Done' }))));
      } catch (e) { if (!showErrors(form, e)) clear(msg, alertBox('error', null, e.message)); }
    }));
    clear(main, head,
      alertBox('warning', `Early winner: ${early.group_name}, round ${early.round_number}.`, `The payout of ${fmt.etb(early.pool_total)} is blocked until the guarantor co-signs (BR-G-03).`),
      card('1. Guarantor details', h('div', { class: 'card-body' }, form)),
      card('2. Guarantor agreement', h('div', { class: 'card-body stack' }, contract, h('label', { class: 'check' }, ack, h('span', { text: 'The guarantor has read the agreement and accepts joint liability for the member\'s remaining contributions.' })))),
      card('3. Guarantor signature', h('div', { class: 'card-body stack' }, pad.element,
        h('div', { class: 'page-actions' }, h('button', { class: 'btn', type: 'button', text: 'Clear signature', onclick: () => pad.clear() }), submit), msg)));
  }
} catch (e) {
  clear(main, alertBox('error', 'Could not load guarantor information.', e.message));
}
