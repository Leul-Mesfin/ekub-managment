/**
 * Contract Registration Workflow (UC-02, Figure 2.17):
 *   1. Member Details  - identity, payout account (verified with Chapa), group admission
 *   2. Terms Review    - the contract must be scrolled to the end and acknowledged
 *   3. Sign & Submit   - canvas signature, persisted with the contract in one transaction
 */
import { api } from '../api.js';
import { initShell } from '../shell.js';
import { h, clear, fmt, card, pageHead, loading, alertBox, field, input, select, showErrors, clearErrors, formData, toast, busy, dl, photoPicker } from '../ui.js';
import { createSignaturePad } from '../signature-pad.js';

const { user, main } = await initShell({ roles: ['RECORD_OFFICER', 'ADMIN'], active: 'register' });
clear(main, loading());

const [banks, groups, template] = await Promise.all([api('/chapa/banks'), api('/groups', { query: { status: 'OPEN' } }), api('/contracts/templates/member')]);

const state = { step: 1, accountVerified: false, verifiedKey: '', acknowledged: false, scrolledToEnd: false, idChecked: '' };
const msg = h('div');

// ---------- Step 1 ----------
const f1 = h('form', { novalidate: true, autocomplete: 'off' });
const nid = input('nationalId', { placeholder: 'Government-issued ID number' });
const bank = select('bankCode', [{ value: '', label: 'Select bank or wallet' }, ...banks.map((b) => ({ value: b.id, label: `${b.name}${b.type === 'WALLET' ? ' (mobile wallet)' : ''}` }))]);
const acctNo = input('accountNumber', { inputmode: 'numeric', placeholder: 'Account or wallet number' });
const acctName = input('accountName', { placeholder: 'Name on the account' });
const fullName = input('fullName', { placeholder: 'First, father and grandfather name' });
const verifyStatus = h('div', { class: 'field-hint', text: 'The payout account must be verified before registration (BR-M-02).' });
const verifyBtn = h('button', { class: 'btn', type: 'button', text: 'Verify account' });
fullName.addEventListener('input', () => { if (!acctName.dataset.touched) acctName.value = fullName.value; });
acctName.addEventListener('input', () => { acctName.dataset.touched = '1'; });
const acctKey = () => `${bank.value}|${acctNo.value.trim()}|${acctName.value.trim()}`;
[bank, acctNo, acctName].forEach((el) => el.addEventListener('input', () => {
  if (state.accountVerified && acctKey() !== state.verifiedKey) { state.accountVerified = false; clear(verifyStatus, 'Account details changed. Verify again.'); }
}));

verifyBtn.addEventListener('click', () => busy(verifyBtn, async () => {
  clearErrors(f1);
  try {
    const r = await api('/chapa/verify-account', { method: 'POST', body: { bankCode: bank.value, accountNumber: acctNo.value.trim(), accountName: acctName.value.trim() } });
    state.accountVerified = r.verified;
    state.verifiedKey = acctKey();
    if (r.verified) clear(verifyStatus, h('span', { class: 'badge green', text: 'Verified' }), ` ${r.bankName} account confirmed by Chapa account lookup.`);
    else showErrors(f1, { details: { fields: { accountNumber: r.reason } } });
  } catch (e) { e.handled = true; if (!showErrors(f1, e)) toast(e.message, 'error'); }
}));

nid.addEventListener('blur', async () => {
  const v = nid.value.trim();
  if (v.length < 5 || v === state.idChecked) return;
  try { await api('/members/validate', { method: 'POST', body: { nationalId: v } }); state.idChecked = v; const w = nid.closest('.field'); w.classList.remove('invalid'); w.querySelectorAll('.field-error').forEach((e) => e.remove()); } catch (e) { showErrors(f1, e); }
});

const photo = photoPicker('photo', { buttonText: 'Take or choose photo', placeholder: 'Member photo', capture: 'user' });
const idPhoto = photoPicker('idPhoto', { buttonText: 'Photo of ID card', placeholder: 'ID card', capture: 'environment' });

const groupBox = h('div', { class: 'stack' });
if (!groups.length) groupBox.appendChild(alertBox('warning', null, 'There are no groups accepting members. An Admin must create a group first.'));
for (const g of groups) {
  const full = g.member_count >= g.max_members;
  groupBox.appendChild(h('label', { class: 'check' }, h('input', { type: 'checkbox', name: `g_${g.group_id}`, value: g.group_id, disabled: full }),
    h('span', null, h('strong', { text: g.name }), h('span', { class: 'muted', text: ` - ${fmt.etb(g.contribution_amount)} ${g.cycle_interval.toLowerCase()}, ${g.member_count}/${g.max_members} members, starts ${fmt.date(g.start_date)}${full ? ' (full)' : ''}` }))));
}

f1.append(
  h('h3', { text: '1. Member Details' }),
  h('div', { class: 'form-grid' },
    field('Full name', fullName, { name: 'fullName', full: true }),
    field('National ID number', nid, { name: 'nationalId', hint: 'Checked for uniqueness and against the blacklist.' }),
    field('Date of birth', input('dateOfBirth', { type: 'date', max: fmt.todayEat() }), { name: 'dateOfBirth' }),
    field('Phone number', input('phone', { type: 'tel', placeholder: '0911223344' }), { name: 'phone' }),
    field('Email address', input('email', { type: 'email', placeholder: 'The member signs in with this email' }), { name: 'email', hint: 'Used as the portal username, and for due-date, penalty and lottery emails.' }),
    field('Address', input('address', { placeholder: 'Sub-city, woreda, shop location' }), { name: 'address', full: true, optional: true })),
  h('h3', { text: 'Photos' }),
  h('div', { class: 'form-grid' },
    h('div', { class: 'field', dataset: { field: 'photo' } }, h('label', null, 'Member photo', h('span', { class: 'opt', text: ' (optional)' })), photo.element),
    h('div', { class: 'field', dataset: { field: 'idPhoto' } }, h('label', null, 'ID card', h('span', { class: 'opt', text: ' (optional)' })), idPhoto.element)),
  h('h3', { text: 'Payout account (Chapa)' }),
  h('div', { class: 'form-grid' },
    field('Bank or mobile wallet', bank, { name: 'bankCode' }),
    field('Account / wallet number', acctNo, { name: 'accountNumber' }),
    field('Account holder name', acctName, { name: 'accountName' }),
    h('div', { class: 'field' }, h('label', { text: ' ' }), verifyBtn, verifyStatus)),
  h('h3', { text: 'Equb group admission' }),
  h('div', { class: 'field', dataset: { field: 'groupIds' } }, groupBox));
f1.querySelectorAll('h3').forEach((x, i) => { x.style.margin = i === 0 ? '0 0 14px' : '22px 0 12px'; });

// ---------- Step 2 ----------
const contractBox = h('div', { class: 'contract-text', tabindex: '0', 'aria-label': 'Contract text', text: template.text });
const ack = h('input', { type: 'checkbox', name: 'acknowledged', disabled: true });
const acceptedChip = h('span', { class: 'badge gray', text: 'Accepted: No' });
const scrollHint = h('div', { class: 'field-hint', text: 'Scroll to the end of the agreement to enable acceptance.' });
contractBox.addEventListener('scroll', () => {
  if (contractBox.scrollTop + contractBox.clientHeight >= contractBox.scrollHeight - 8) { state.scrolledToEnd = true; ack.disabled = false; scrollHint.textContent = 'The member may now accept the agreement.'; }
});
ack.addEventListener('change', () => { state.acknowledged = ack.checked; acceptedChip.className = `badge ${ack.checked ? 'green' : 'gray'}`; acceptedChip.textContent = `Accepted: ${ack.checked ? 'Yes' : 'No'}`; });
const f2 = h('div', null,
  h('div', { class: 'page-head' }, h('div', null, h('h3', { text: '2. Contract Terms' }), h('p', { class: 'small', text: `Member Agreement ${template.version}. The member must read the agreement before signing (FR-2.3).` })), acceptedChip),
  contractBox,
  h('label', { class: 'check' }, ack, h('span', { text: 'The member has read the Agreement of Duties and Financial Obligations and accepts its terms.' })),
  scrollHint);
f2.querySelector('.check').style.marginTop = '14px';

// ---------- Step 3 ----------
const pad = createSignaturePad({ hint: 'Member signature' });
const summaryBox = h('div');
const persistBtn = h('button', { class: 'btn primary', type: 'button', text: 'Persist Contract' });
const f3 = h('div', null,
  h('h3', { text: '3. Member Signature' }),
  h('div', { class: 'split' },
    h('div', null, pad.element, h('div', { class: 'page-actions' }, h('button', { class: 'btn', type: 'button', text: 'Clear Signature', onclick: () => pad.clear() }))),
    h('div', null, summaryBox, h('div', { class: 'field-hint', text: 'Clicking Persist Contract captures the signature as a PNG and saves the member, contract, signature, payout account and group admission in one transaction.' }), persistBtn)));
f3.querySelector('h3').style.marginBottom = '12px';
f3.querySelector('.page-actions').style.marginTop = '10px';
persistBtn.style.marginTop = '12px';

// ---------- Stepper ----------
const steps = ['1. Member Details', '2. Terms Review', '3. Sign & Submit'];
const stepper = h('div', { class: 'stepper' });
const panel = h('div', { class: 'card-body' });
const back = h('button', { class: 'btn', type: 'button', text: 'Back' });
const next = h('button', { class: 'btn primary', type: 'button', text: 'Continue' });
const nav = h('div', { class: 'modal-foot' }, back, next);

function data() {
  const d = formData(f1);
  d.groupIds = [...f1.querySelectorAll('input[type=checkbox][name^=g_]:checked')].map((c) => Number(c.value));
  d.account = { bankCode: d.bankCode, accountNumber: d.accountNumber, accountName: d.accountName };
  return d;
}

function show(step) {
  state.step = step;
  clear(stepper, steps.map((s, i) => h('div', { class: `step${i + 1 === step ? ' active' : i + 1 < step ? ' done' : ''}`, text: s })));
  clear(panel, step === 1 ? f1 : step === 2 ? f2 : f3);
  back.classList.toggle('hidden', step === 1);
  next.classList.toggle('hidden', step === 3);
  if (step === 3) {
    const d = data();
    const selected = groups.filter((g) => d.groupIds.includes(g.group_id)).map((g) => g.name).join(', ');
    clear(summaryBox, h('div', { class: 'receipt' }, h('h4', { text: 'Registration summary' }), dl([
      ['Name', d.fullName], ['National ID', d.nationalId], ['Phone', d.phone], ['Payout account', `${bank.options[bank.selectedIndex].text} ${d.accountNumber}`], ['Groups', selected], ['Contract', `${template.version}, accepted`],
    ])));
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function validateStep1() {
  clearErrors(f1);
  const d = data();
  const errs = {};
  if (d.fullName.length < 3) errs.fullName = 'Enter the member\'s full name.';
  if (d.nationalId.length < 5) errs.nationalId = 'Enter a valid national ID number.';
  if (!d.dateOfBirth) errs.dateOfBirth = 'Enter the date of birth.';
  if (!/^(\+251|0)(9|7)\d{8}$/.test(d.phone)) errs.phone = 'Enter an Ethiopian phone number, for example 0911223344.';
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(d.email)) errs.email = 'Enter a valid email address.';
  if (!d.bankCode) errs.bankCode = 'Select a bank or wallet.';
  if (!state.accountVerified) errs.accountNumber = 'Verify the payout account before continuing.';
  if (!d.groupIds.length) errs.groupIds = 'Select at least one Equb group.';
  if (Object.keys(errs).length) { showErrors(f1, { details: { fields: errs } }); return false; }
  return true;
}

back.addEventListener('click', () => show(state.step - 1));
next.addEventListener('click', () => busy(next, async () => {
  if (state.step === 1) {
    if (!validateStep1()) return;
    try { await api('/members/validate', { method: 'POST', body: { nationalId: data().nationalId } }); } catch (e) { showErrors(f1, e); toast(e.message, 'error'); return; }
    show(2);
  } else if (state.step === 2) {
    if (!state.acknowledged) { toast('The member must scroll through and accept the agreement.', 'error'); return; }
    show(3);
  }
}));

persistBtn.addEventListener('click', () => busy(persistBtn, async () => {
  clear(msg);
  if (pad.isEmpty()) { clear(msg, alertBox('error', null, 'A valid signature is required. Ask the member to sign on the pad.')); return; }
  const d = data();
  try {
    const r = await api('/members', { method: 'POST', body: {
      fullName: d.fullName, nationalId: d.nationalId, phone: d.phone, email: d.email, address: d.address, dateOfBirth: d.dateOfBirth,
      account: d.account, groupIds: d.groupIds, signatureDataUrl: pad.toDataURL(), textHash: template.hash, acknowledged: true,
      photoDataUrl: photo.value() || undefined, idPhotoDataUrl: idPhoto.value() || undefined,
    } });
    done(r, d);
  } catch (e) {
    const fields = (e.details && e.details.fields) || {};
    if (Object.keys(fields).some((k) => !['signature', 'signatureDataUrl'].includes(k))) { show(1); showErrors(f1, e); }
    clear(msg, alertBox('error', 'Registration was not saved.', e.message));
  }
}));

function done(r, d) {
  const base = user.role === 'ADMIN' ? '/admin' : '/officer';
  clear(main,
    pageHead('Member registered', 'The member record, signed contract, payout account and group admission were saved in one transaction.'),
    card('Confirmation', h('div', { class: 'card-body stack' },
      alertBox('success', `${d.fullName} is now an active member.`, `Member ID ${r.memberCode}. Contract #${r.contractId} signed.`),
      dl([['Member number', r.memberCode], ['Username (email)', r.username], ['Temporary password', h('span', { class: 'mono', text: r.temporaryPassword })]]),
      alertBox('warning', 'Give the temporary password to the member now.', 'It is shown only once. The member signs in with their email address and should change the password after the first sign-in. A welcome email was sent.'),
      h('div', { class: 'page-actions no-print' },
        h('button', { class: 'btn', type: 'button', text: 'Print', onclick: () => window.print() }),
        h('a', { class: 'btn', href: `${base}/member.html?id=${r.memberId}`, text: 'View member' }),
        h('a', { class: 'btn primary', href: `${base === '/admin' ? '/admin/members.html' : '/officer/register.html'}`, text: base === '/admin' ? 'Back to members' : 'Register another member' })))));
}

clear(main,
  pageHead('Contract Registration Workflow', 'Enter member details, manage contract terms acceptance, and capture an electronic signature.'),
  msg,
  h('section', { class: 'card' }, h('div', { class: 'card-body' }, stepper), panel, nav));
msg.style.marginBottom = '14px';
show(1);
