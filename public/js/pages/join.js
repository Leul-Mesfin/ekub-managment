/**
 * Public self-registration page (change request 2026-12), opened from a one-time link or QR code.
 *   1. Your details  - identity, contact, payout account (verified with Chapa), password, photos
 *   2. Agreement     - read to the end and accept
 *   3. Sign & submit - signature; the application then waits for staff approval
 */
import { api } from '../api.js';
import { h, clear, fmt, card, alertBox, field, input, passwordInput, select, showErrors, clearErrors, formData, toast, busy, dl, loading, photoPicker, themeToggle } from '../ui.js';
import { createSignaturePad } from '../signature-pad.js';

const root = document.getElementById('app');
const token = new URLSearchParams(location.search).get('token') || '';
const page = h('div', { class: 'join-page' });
clear(root, h('div', { class: 'auth-theme' }, themeToggle()), page);

function header(sub) {
  return h('div', { class: 'join-head' }, h('div', { class: 'auth-logo', text: 'E' }), h('h1', { text: 'Join Addis Digital Ekub' }), h('p', { class: 'sub', text: sub }));
}

clear(page, header('Member registration'), loading());

let info;
try {
  info = await api(`/registrations/public/${encodeURIComponent(token)}`);
} catch (e) {
  clear(page, header('Member registration'), card(null, h('div', { class: 'card-body stack' },
    alertBox('error', 'This link cannot be used.', e.message),
    h('p', { class: 'muted', text: 'Registration links are given by the Addis Digital Ekub office (Merkato). Each link works for one person, one time.' }),
    h('a', { class: 'btn', href: '/login.html', text: 'Go to sign in' }))));
  throw e;
}

const state = { step: 1, accountVerified: false, verifiedKey: '', acknowledged: false };
const msg = h('div');

// ---------- Step 1: details ----------
const f1 = h('form', { novalidate: true, autocomplete: 'on' });
const fullName = input('fullName', { placeholder: 'First, father and grandfather name', autocomplete: 'name' });
const bank = select('bankCode', [{ value: '', label: 'Select bank or wallet' }, ...info.banks.map((b) => ({ value: b.id, label: `${b.name}${b.type === 'WALLET' ? ' (mobile wallet)' : ''}` }))]);
const acctNo = input('accountNumber', { inputmode: 'numeric', placeholder: 'Account or wallet number' });
const acctName = input('accountName', { placeholder: 'Name on the account' });
const verifyStatus = h('div', { class: 'field-hint', text: 'Your winnings are paid to this account. It must be verified.' });
const verifyBtn = h('button', { class: 'btn', type: 'button', text: 'Verify account' });
const pw = passwordInput('password', { autocomplete: 'new-password' });
const pw2 = passwordInput('confirm', { autocomplete: 'new-password' });
const photo = photoPicker('photo', { buttonText: 'Take or choose photo', placeholder: 'Your photo', capture: 'user' });
const idPhoto = photoPicker('idPhoto', { buttonText: 'Photo of ID card', placeholder: 'ID card', capture: 'environment' });

fullName.addEventListener('input', () => { if (!acctName.dataset.touched) acctName.value = fullName.value; });
acctName.addEventListener('input', () => { acctName.dataset.touched = '1'; });
const acctKey = () => `${bank.value}|${acctNo.value.trim()}|${acctName.value.trim()}`;
[bank, acctNo, acctName].forEach((el) => el.addEventListener('input', () => {
  if (state.accountVerified && acctKey() !== state.verifiedKey) { state.accountVerified = false; clear(verifyStatus, 'Account details changed. Verify again.'); }
}));
verifyBtn.addEventListener('click', () => busy(verifyBtn, async () => {
  clearErrors(f1);
  try {
    const r = await api(`/registrations/public/${encodeURIComponent(token)}/verify-account`, { method: 'POST', body: { bankCode: bank.value, accountNumber: acctNo.value.trim(), accountName: acctName.value.trim() } });
    state.accountVerified = r.verified;
    state.verifiedKey = acctKey();
    if (r.verified) clear(verifyStatus, h('span', { class: 'badge green', text: 'Verified' }), ` ${r.bankName} account confirmed.`);
    else showErrors(f1, { details: { fields: { accountNumber: r.reason } } });
  } catch (e) { e.handled = true; if (!showErrors(f1, e)) toast(e.message, 'error'); }
}));

const g = info.group;
f1.append(
  g ? alertBox('info', `You are joining "${g.name}".`, `${fmt.etb(g.contributionAmount)} ${g.cycleInterval.toLowerCase()}, starting ${fmt.date(g.startDate)} (${g.memberCount}/${g.maxMembers} members).`) : null,
  h('h3', { text: 'Your details' }),
  h('div', { class: 'form-grid' },
    field('Full name', fullName, { name: 'fullName', full: true }),
    field('National ID number', input('nationalId', { placeholder: 'As written on your ID card' }), { name: 'nationalId' }),
    field('Date of birth', input('dateOfBirth', { type: 'date', max: fmt.todayEat() }), { name: 'dateOfBirth' }),
    field('Phone number', input('phone', { type: 'tel', placeholder: '0911223344', autocomplete: 'tel' }), { name: 'phone' }),
    field('Email address', input('email', { type: 'email', placeholder: 'you@example.com', autocomplete: 'email' }), { name: 'email', hint: 'This is your username for signing in. We email your due dates, penalties and lottery results here.' }),
    field('Address', input('address', { placeholder: 'Sub-city, woreda, shop location', autocomplete: 'street-address' }), { name: 'address', full: true, optional: true })),
  h('h3', { text: 'Photos' }),
  h('div', { class: 'form-grid' },
    h('div', { class: 'field', dataset: { field: 'photo' } }, h('label', { text: 'Your photo (face clearly visible)' }), photo.element),
    h('div', { class: 'field', dataset: { field: 'idPhoto' } }, h('label', { text: 'Your ID card (front, readable)' }), idPhoto.element)),
  h('h3', { text: 'Payout account (Chapa)' }),
  h('div', { class: 'form-grid' },
    field('Bank or mobile wallet', bank, { name: 'bankCode' }),
    field('Account / wallet number', acctNo, { name: 'accountNumber' }),
    field('Account holder name', acctName, { name: 'accountName' }),
    h('div', { class: 'field' }, h('label', { text: ' ' }), verifyBtn, verifyStatus)),
  h('h3', { text: 'Choose a password' }),
  h('div', { class: 'form-grid' },
    field('Password', pw, { name: 'password', hint: 'At least 8 characters with letters and numbers.' }),
    field('Confirm password', pw2, { name: 'confirm' })));
f1.querySelectorAll('h3').forEach((x, i) => { x.style.margin = i === 0 ? '14px 0 14px' : '22px 0 12px'; });

// ---------- Step 2: agreement ----------
const contractBox = h('div', { class: 'contract-text', tabindex: '0', 'aria-label': 'Member agreement', text: info.contract.text });
const ack = h('input', { type: 'checkbox', name: 'acknowledged', disabled: true });
const scrollHint = h('div', { class: 'field-hint', text: 'Scroll to the end of the agreement to accept it.' });
contractBox.addEventListener('scroll', () => {
  if (contractBox.scrollTop + contractBox.clientHeight >= contractBox.scrollHeight - 8) { ack.disabled = false; scrollHint.textContent = 'You may now accept the agreement.'; }
});
ack.addEventListener('change', () => { state.acknowledged = ack.checked; });
const f2 = h('div', null,
  h('h3', { text: `Member Agreement ${info.contract.version}` }),
  h('p', { class: 'small muted', text: 'Read the agreement. It explains your duties, the contribution schedule, late penalties and the lottery.' }),
  contractBox,
  h('label', { class: 'check' }, ack, h('span', { text: 'I have read the Agreement of Duties and Financial Obligations and I accept its terms.' })),
  scrollHint);
f2.querySelector('h3').style.marginBottom = '6px';
contractBox.style.marginTop = '12px';
f2.querySelector('.check').style.marginTop = '14px';

// ---------- Step 3: sign ----------
const pad = createSignaturePad({ hint: 'Sign here' });
const summaryBox = h('div');
const submitBtn = h('button', { class: 'btn primary', type: 'button', text: 'Submit registration' });
const f3 = h('div', { class: 'stack' },
  h('h3', { text: 'Sign and submit' }),
  pad.element,
  h('div', { class: 'page-actions' }, h('button', { class: 'btn', type: 'button', text: 'Clear signature', onclick: () => pad.clear() })),
  summaryBox,
  h('div', { class: 'field-hint', text: 'After you submit, a Record Officer checks your photos and ID. You will get an email when you are approved.' }),
  h('div', null, submitBtn));

// ---------- Stepper ----------
const steps = ['1. Your details', '2. Agreement', '3. Sign & submit'];
const stepper = h('div', { class: 'stepper' });
const panel = h('div', { class: 'card-body' });
const back = h('button', { class: 'btn', type: 'button', text: 'Back' });
const next = h('button', { class: 'btn primary', type: 'button', text: 'Continue' });
const nav = h('div', { class: 'modal-foot' }, back, next);

const data = () => {
  const d = formData(f1);
  d.account = { bankCode: d.bankCode, accountNumber: d.accountNumber, accountName: d.accountName };
  return d;
};

function show(step) {
  state.step = step;
  clear(stepper, steps.map((s, i) => h('div', { class: `step${i + 1 === step ? ' active' : i + 1 < step ? ' done' : ''}`, text: s })));
  clear(panel, step === 1 ? f1 : step === 2 ? f2 : f3);
  back.classList.toggle('hidden', step === 1);
  next.classList.toggle('hidden', step === 3);
  if (step === 3) {
    const d = data();
    clear(summaryBox, h('div', { class: 'receipt' }, h('h4', { text: 'Your registration' }), dl([
      ['Name', d.fullName], ['National ID', d.nationalId], ['Phone', d.phone], ['Email (username)', d.email],
      ['Payout account', `${bank.options[bank.selectedIndex].text} ${d.accountNumber}`], ['Group', g ? g.name : 'Assigned by the office'],
    ])));
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function validateStep1() {
  clearErrors(f1);
  const d = data();
  const errs = {};
  if (d.fullName.length < 3) errs.fullName = 'Enter your full name.';
  if (d.nationalId.length < 5) errs.nationalId = 'Enter your national ID number.';
  if (!d.dateOfBirth) errs.dateOfBirth = 'Enter your date of birth.';
  if (!/^(\+251|0)(9|7)\d{8}$/.test(d.phone)) errs.phone = 'Enter an Ethiopian phone number, for example 0911223344.';
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(d.email)) errs.email = 'Enter a valid email address.';
  if (!photo.value()) errs.photo = 'Add a photo of yourself.';
  if (!idPhoto.value()) errs.idPhoto = 'Add a photo of your ID card.';
  if (!d.bankCode) errs.bankCode = 'Select a bank or wallet.';
  if (!state.accountVerified) errs.accountNumber = 'Verify your payout account before continuing.';
  if (d.password.length < 8 || !/[A-Za-z]/.test(d.password) || !/\d/.test(d.password)) errs.password = 'Use at least 8 characters with letters and numbers.';
  else if (d.password !== d.confirm) errs.confirm = 'The passwords do not match.';
  if (Object.keys(errs).length) { showErrors(f1, { details: { fields: errs } }); return false; }
  return true;
}

back.addEventListener('click', () => show(state.step - 1));
next.addEventListener('click', () => {
  if (state.step === 1 && validateStep1()) show(2);
  else if (state.step === 2) { if (!state.acknowledged) toast('Scroll through and accept the agreement to continue.', 'error'); else show(3); }
});

submitBtn.addEventListener('click', () => busy(submitBtn, async () => {
  clear(msg);
  if (pad.isEmpty()) { clear(msg, alertBox('error', null, 'Please sign on the signature pad.')); return; }
  const d = data();
  try {
    await api('/registrations/public', { method: 'POST', body: {
      token, fullName: d.fullName, nationalId: d.nationalId, phone: d.phone, email: d.email, address: d.address, dateOfBirth: d.dateOfBirth,
      account: d.account, password: d.password, photoDataUrl: photo.value(), idPhotoDataUrl: idPhoto.value(),
      signatureDataUrl: pad.toDataURL(), textHash: info.contract.hash, acknowledged: true,
    } });
    clear(page, header('Registration sent'), card(null, h('div', { class: 'card-body stack' },
      alertBox('success', 'Thank you. Your registration was sent.', `We emailed a confirmation to ${d.email}. A Record Officer will check your details and photos. When you are approved you will get another email, and you can sign in with your email address and the password you chose.`),
      h('p', { class: 'muted', text: 'This registration link has now been used and will not work again.' }),
      h('a', { class: 'btn primary', href: '/login.html', text: 'Go to sign in' }))));
    window.scrollTo({ top: 0 });
  } catch (e) {
    const fields = (e.details && e.details.fields) || {};
    if (Object.keys(fields).some((k) => !['signature', 'signatureDataUrl'].includes(k))) { show(1); showErrors(f1, e); }
    clear(msg, alertBox('error', 'Your registration was not sent.', e.message));
  }
}));

clear(page, header('Fill in your details, read the agreement and sign. It takes about 5 minutes.'), msg,
  h('section', { class: 'card' }, h('div', { class: 'card-body' }, stepper), panel, nav),
  h('p', { class: 'auth-org', text: 'Addis Digital Ekub Association, Merkato, Addis Ababa' }));
msg.style.marginBottom = '14px';
show(1);
