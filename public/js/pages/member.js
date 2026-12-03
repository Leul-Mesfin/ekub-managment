/** Member detail: profile, payout account, contracts and signatures, groups, contributions, payouts. */
import { api, download, imageUrl } from '../api.js';
import { initShell, roleBase } from '../shell.js';
import { h, clear, fmt, card, table, badge, pageHead, loading, alertBox, modal, field, input, select, showErrors, formData, toast, qs, dl, confirmDialog, photoPicker, zoomImage } from '../ui.js';

const { user, main } = await initShell({ roles: ['ADMIN', 'RECORD_OFFICER', 'AUDITOR'], active: 'members' });
const base = roleBase(user.role);
const id = Number(qs('id'));
const canEdit = ['ADMIN', 'RECORD_OFFICER'].includes(user.role);

function formModal(title, form, submitLabel, send, done = 'Saved.') {
  modal({ title, body: form, actions: [{ label: 'Cancel' }, { label: submitLabel, kind: 'primary', onClick: async () => {
    try { await send(formData(form)); toast(done, 'success'); render(); } catch (e) { e.handled = true; if (!showErrors(form, e)) toast(e.message, 'error'); return true; }
  } }] });
}

async function assignGroup() {
  const open = await api('/groups', { query: { status: 'OPEN' } });
  const f = h('form', { novalidate: true }, field('Group', select('groupId', [{ value: '', label: 'Select an open group' }, ...open.map((g) => ({ value: g.group_id, label: `${g.name} (${g.member_count}/${g.max_members})` }))]), { name: 'groupId', hint: 'Blacklist, contract and payout account rules are enforced (BR-M-02, BR-M-03).' }));
  formModal('Assign to group', f, 'Assign', (d) => api(`/members/${id}/groups`, { method: 'POST', body: { groupId: Number(d.groupId) } }), 'Member assigned to group.');
}

async function exitGroup(g) {
  const f = h('form', { novalidate: true }, field('Reason', h('textarea', { class: 'input', name: 'reason' }), { name: 'reason' }));
  const warn = g.has_won
    ? alertBox('error', 'This member has already received the pool.', 'Exiting triggers immediate blacklisting and activates the guarantor\'s joint liability (BR-P-03).')
    : alertBox('warning', 'The member has not yet won.', 'Exiting forfeits all contributions paid to this group (BR-M-04).');
  modal({ title: `Exit ${g.name}`, body: h('div', { class: 'stack' }, warn, f), actions: [{ label: 'Cancel' }, { label: 'Confirm exit', kind: 'danger', onClick: async () => {
    try { await api(`/members/${id}/groups/${g.group_id}/exit`, { method: 'POST', body: { reason: formData(f).reason, confirm: true } }); toast('Member exited the group.', 'success'); render(); } catch (e) { e.handled = true; if (!showErrors(f, e)) toast(e.message, 'error'); return true; }
  } }] });
}

async function editAccount() {
  const banks = await api('/chapa/banks');
  const f = h('form', { class: 'form-grid', novalidate: true },
    field('Bank or wallet', select('bankCode', banks.map((b) => ({ value: b.id, label: b.name }))), { name: 'bankCode', full: true }),
    field('Account number', input('accountNumber', { inputmode: 'numeric' }), { name: 'accountNumber' }),
    field('Account holder name', input('accountName'), { name: 'accountName' }));
  formModal('Update payout account', f, 'Verify and save', (d) => api(`/members/${id}/payout-account`, { method: 'PUT', body: d }), 'Account verified and saved.');
}

function editContact(m) {
  const f = h('form', { class: 'form-grid', novalidate: true },
    field('Phone', input('phone', { value: m.phone }), { name: 'phone' }),
    field('Address', input('address', { value: m.address || '' }), { name: 'address' }));
  formModal('Update contact details', f, 'Save', (d) => api(`/members/${id}/contact`, { method: 'PUT', body: d }));
}

function blacklistManually() {
  const f = h('form', { novalidate: true }, field('Audit comment', h('textarea', { class: 'input', name: 'comment' }), { name: 'comment', hint: 'Required. Recorded in the immutable audit log.' }));
  formModal('Add to blacklist', f, 'Blacklist member', (d) => api(`/blacklist/members/${id}`, { method: 'POST', body: d }), 'Member blacklisted.');
}

/** Member photo and ID photo (change request 2026-12). */
function photosCard(m) {
  const tile = (kind, caption, has) => {
    if (!has) return h('div', { class: 'photo-tile empty-photo', text: `No ${caption.toLowerCase()} on file` });
    const img = h('img', { alt: caption });
    imageUrl(`/members/${id}/photo/${kind}`).then((u) => { img.src = u; img.onclick = () => zoomImage(u, `${m.full_name} - ${caption}`); }).catch(() => { img.alt = `${caption} unavailable`; });
    return h('div', { class: 'photo-tile' }, img, h('div', { class: 'cap', text: caption }));
  };
  const upload = canEdit && m.person_type === 'MEMBER' ? h('button', { class: 'btn sm', type: 'button', text: 'Add / replace photos', onclick: () => uploadPhotos() }) : null;
  return card('Photos', h('div', { class: 'card-body' }, h('div', { class: 'photo-grid' }, tile('photo', 'Photo', m.photo_ref), tile('id', 'ID card', m.id_photo_ref))), { actions: upload ? [upload] : null });
}

function uploadPhotos() {
  const photo = photoPicker('photo', { buttonText: 'Choose photo', placeholder: 'Photo', capture: 'user' });
  const idPhoto = photoPicker('idPhoto', { buttonText: 'Choose ID photo', placeholder: 'ID card', capture: 'environment' });
  const f = h('form', { novalidate: true, class: 'form-grid' },
    h('div', { class: 'field', dataset: { field: 'photo' } }, h('label', { text: 'Member photo' }), photo.element),
    h('div', { class: 'field', dataset: { field: 'idPhoto' } }, h('label', { text: 'ID card' }), idPhoto.element));
  modal({ title: 'Member photos', body: f, actions: [{ label: 'Cancel' }, { label: 'Save photos', kind: 'primary', onClick: async () => {
    try {
      await api(`/members/${id}/photos`, { method: 'POST', body: { photoDataUrl: photo.value() || undefined, idPhotoDataUrl: idPhoto.value() || undefined } });
      toast('Photos saved.', 'success'); render();
    } catch (e) { e.handled = true; if (!showErrors(f, e)) toast(e.message, 'error'); return true; }
  } }] });
}

async function sigImage(ref) {
  const img = h('img', { class: 'sig-img', alt: 'Signature' });
  imageUrl(`/contracts/signatures/${encodeURIComponent(ref)}`).then((u) => { img.src = u; }).catch(() => { img.alt = 'Signature unavailable'; });
  return img;
}

async function render() {
  clear(main, loading());
  try {
    const [m, contributions, payouts] = await Promise.all([
      api(`/members/${id}`),
      api('/contributions', { query: { memberId: id, includeTransient: '1' } }),
      api('/payouts', { query: { memberId: id } }),
    ]);
    const actions = [];
    if (canEdit && m.person_type === 'MEMBER') {
      actions.push(h('button', { class: 'btn', type: 'button', text: 'Edit contact', onclick: () => editContact(m) }));
      actions.push(h('button', { class: 'btn', type: 'button', text: 'Payout account', onclick: editAccount }));
      actions.push(h('button', { class: 'btn primary', type: 'button', text: 'Assign to group', onclick: assignGroup }));
    }
    if (user.role === 'ADMIN' && !m.blacklisted && m.person_type === 'MEMBER') actions.push(h('button', { class: 'btn danger', type: 'button', text: 'Blacklist', onclick: blacklistManually }));
    actions.push(h('button', { class: 'btn', type: 'button', text: 'Status report (PDF)', onclick: () => download('/reports/member-status', `member-${m.member_code}.pdf`, { memberId: id, format: 'pdf' }).catch((e) => toast(e.message, 'error')) }));

    const contractCards = [];
    for (const c of m.contracts) {
      contractCards.push(h('div', { class: 'card' }, h('div', { class: 'card-body' }, h('div', { class: 'grid grid-2' },
        h('div', null, dl([
          ['Contract', `#${c.contract_id} (${c.template_version})`], ['Status', badge(c.status)], ['Signed', fmt.datetime(c.signed_at)],
          ['Text hash (SHA-256)', h('span', { class: 'mono', text: c.contract_text_hash })], ['Signer IP', c.ip_address], ['Device', h('span', { class: 'small', text: c.user_agent || '-' })],
        ]), c.signature_image_ref ? await sigImage(c.signature_image_ref) : null),
        h('div', null, c.guarantor_member_id ? h('div', null, dl([
          ['Guarantor', `${c.guarantor_name} (${c.guarantor_national_id})`], ['Guarantor phone', c.guarantor_phone], ['Co-signed', fmt.datetime(c.guarantor_signed_at)],
          ['Joint liability', c.joint_liability_active ? badge('FAILED', 'Activated') : badge('PENDING', 'Not activated')],
          ['Agreement hash', h('span', { class: 'mono', text: c.guarantor_text_hash || '-' })],
        ]), c.guarantor_sig_ref ? await sigImage(c.guarantor_sig_ref) : null) : h('p', { class: 'muted', text: 'No guarantor recorded.' }))))));
    }

    const needsGuarantor = payouts.some((p) => p.is_early_winner && ['PENDING_APPROVAL', 'CANCELLED', 'DISBURSEMENT_FAILED'].includes(p.status)) && !m.contracts.some((c) => c.guarantor_signed_at);
    clear(main,
      pageHead(m.full_name, `${m.member_code} - ${m.person_type === 'GUARANTOR' ? 'Guarantor record' : 'Member'}`, actions),
      m.blacklisted ? alertBox('error', 'This member is on the platform blacklist.', 'Registration in new groups is blocked until an Admin clears the entry (BR-B-03).') : null,
      needsGuarantor && canEdit ? alertBox('warning', 'Early winner without a guarantor.', h('span', null, 'The payout is blocked until a guarantor co-signs. ', h('a', { href: `${base}/guarantor.html?memberId=${id}`, text: 'Capture guarantor co-signature' }))) : null,
      h('div', { class: 'grid grid-2' },
        card('Profile', h('div', { class: 'card-body' }, dl([
          ['State', badge(m.state)], ['National ID', m.national_id], ['Date of birth', fmt.date(m.date_of_birth)], ['Phone', m.phone], ['Email', m.email || '-'],
          ['Address', m.address || '-'], ['Portal username (sign-in)', m.username || '-'], ['Joined', fmt.datetime(m.joined_at)],
        ]))),
        card('Payout account (Chapa)', h('div', { class: 'card-body' }, m.payout_account ? dl([
          ['Provider', m.payout_account.bankCode], ['Account holder', m.payout_account.accountName], ['Account number', m.payout_account.accountNumberMasked],
          ['Verification', m.chapa_account_verified ? badge('VERIFIED') : badge('PENDING', 'Not verified')],
        ]) : h('p', { class: 'muted', text: 'No payout account recorded.' })))),
      m.person_type === 'MEMBER' ? photosCard(m) : null,
      card('Group memberships', table([
        { label: 'Group', render: (g) => h('a', { href: `${base}/group.html?id=${g.group_id}`, text: g.name }) },
        { label: 'Contribution', num: true, render: (g) => fmt.etb(g.contribution_amount) },
        { label: 'Joined', render: (g) => fmt.date(g.joined_at) },
        { label: 'Won', render: (g) => (g.has_won ? badge('WON', 'Won') : '-') },
        { label: 'Membership', render: (g) => badge(g.membership_status) },
        { label: 'Group status', render: (g) => badge(g.status) },
        { label: '', cls: 'actions', render: (g) => (canEdit && g.membership_status === 'ACTIVE' && g.status !== 'CLOSED' ? h('button', { class: 'btn sm', type: 'button', text: 'Exit group', onclick: () => exitGroup(g) }) : '') },
      ], m.groups, { empty: 'Not assigned to any group.' })),
      card('Contracts and signatures', h('div', { class: 'card-body stack' }, contractCards.length ? contractCards : h('p', { class: 'muted', text: 'No contract on record.' }))),
      card('Contributions', table([
        { label: 'Receipt', render: (c) => (c.receipt_number ? h('a', { href: '#', onclick: (e) => { e.preventDefault(); download(`/contributions/receipts/${c.receipt_number}/pdf`, `${c.receipt_number}.pdf`); }, text: c.receipt_number }) : '-') },
        { label: 'Group', key: 'group_name' }, { label: 'Round', key: 'round_number' },
        { label: 'Amount', num: true, render: (c) => fmt.etb(c.amount) },
        { label: 'Penalty', num: true, render: (c) => (Number(c.penalty_amount) ? fmt.etb(c.penalty_amount) : '-') },
        { label: 'Method', render: (c) => (c.payment_method ? badge(c.payment_method) : '-') },
        { label: 'Chapa tx_ref', render: (c) => (c.chapa_tx_ref ? h('span', { class: 'mono', text: c.chapa_tx_ref }) : '-') },
        { label: 'Due', render: (c) => fmt.date(c.due_date) },
        { label: 'Paid', render: (c) => fmt.datetime(c.paid_at) },
        { label: 'Status', render: (c) => badge(c.status) },
      ], contributions, { empty: 'No contributions yet.' })),
      card('Payouts', table([
        { label: 'Group', key: 'group_name' }, { label: 'Round', key: 'round_number' },
        { label: 'Amount', num: true, render: (p) => fmt.etb(p.amount) },
        { label: 'Early winner', render: (p) => (p.is_early_winner ? badge('EARLY', 'Early') : '-') },
        { label: 'Status', render: (p) => badge(p.status) },
        { label: 'Transfer ref', render: (p) => (p.chapa_transfer_ref ? h('span', { class: 'mono', text: p.chapa_transfer_ref }) : '-') },
        { label: 'Disbursed', render: (p) => fmt.datetime(p.disbursed_at) },
      ], payouts, { empty: 'No payouts.' })));
  } catch (e) {
    clear(main, alertBox('error', 'Could not load this member.', e.message));
  }
}
render();
