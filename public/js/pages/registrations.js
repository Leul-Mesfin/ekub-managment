/**
 * Self-Registration (Admin, Record Officer) - change request 2026-12.
 * Create one-time registration links / QR codes, and review the applications members submit:
 * check the photo and ID photo, then approve (creates the member) or reject.
 */
import { api, imageUrl } from '../api.js';
import { initShell } from '../shell.js';
import { h, clear, fmt, card, table, badge, pageHead, loading, alertBox, modal, field, input, select, showErrors, formData, toast, dl, zoomImage } from '../ui.js';

const { user, main } = await initShell({ roles: ['ADMIN', 'RECORD_OFFICER'], active: 'registrations' });
const base = user.role === 'ADMIN' ? '/admin' : '/officer';
let tab = new URLSearchParams(location.search).get('tab') || 'review';

function showInvite(r, groupName) {
  const linkInput = input('link', { value: r.link, readonly: true });
  const copy = async () => { try { await navigator.clipboard.writeText(r.link); toast('Link copied.', 'success'); } catch (_) { linkInput.select(); } };
  const share = navigator.share ? h('button', { class: 'btn', type: 'button', text: 'Share', onclick: () => navigator.share({ title: 'Join Addis Digital Ekub', text: 'Register as an Ekub member with this link:', url: r.link }).catch(() => {}) }) : null;
  modal({
    title: 'Registration link ready',
    wide: true,
    body: h('div', { class: 'stack' },
      alertBox('info', 'This link works once.', 'Give it to one person only. Only the QR code and link shown now can be used; they are not shown again. If it is lost, revoke it and create a new one.'),
      h('div', { class: 'qr-box' },
        h('img', { src: r.qr, alt: 'QR code for the registration link' }),
        h('div', { class: 'link stack' },
          dl([['Group', groupName || 'None - the office assigns a group later'], ['Valid until', fmt.datetime(r.expiresAt)]]),
          h('div', { class: 'link-field' }, linkInput, h('button', { class: 'btn', type: 'button', text: 'Copy', onclick: copy })),
          h('div', { class: 'page-actions' }, share, h('button', { class: 'btn', type: 'button', text: 'Print QR code', onclick: () => window.print() }))))),
  });
}

async function createInvite() {
  const groups = await api('/groups', { query: { status: 'OPEN' } });
  const f = h('form', { novalidate: true, class: 'form-grid' },
    field('Group', select('groupId', [{ value: '', label: 'No group - assign later' }, ...groups.map((g) => ({ value: g.group_id, label: `${g.name} (${fmt.etb(g.contribution_amount)} ${g.cycle_interval.toLowerCase()}, ${g.member_count}/${g.max_members})` }))]), { name: 'groupId', full: true, hint: 'The member joins this group when you approve the registration.' }),
    field('For whom', input('note', { placeholder: 'For example: Almaz, shop 12' }), { name: 'note', optional: true, hint: 'A note for staff. The applicant does not see it.' }),
    field('Valid for (days)', input('days', { type: 'number', min: 1, max: 30, value: 7 }), { name: 'days' }));
  modal({ title: 'Create registration link', body: f, actions: [{ label: 'Cancel' }, { label: 'Create link', kind: 'primary', onClick: async () => {
    try {
      const d = formData(f);
      const r = await api('/registrations/invites', { method: 'POST', body: { groupId: d.groupId || null, note: d.note, days: d.days } });
      const g = groups.find((x) => String(x.group_id) === String(d.groupId));
      showInvite(r, g && g.name);
      if (tab === 'links') render();
    } catch (e) { e.handled = true; if (!showErrors(f, e)) toast(e.message, 'error'); return true; }
  } }] });
}

async function revoke(i) {
  try { await api(`/registrations/invites/${i.invite_id}/revoke`, { method: 'POST' }); toast('Link revoked. It can no longer be used.', 'success'); render(); } catch (e) { toast(e.message, 'error'); }
}

function photoTile(src, caption) {
  if (!src) return h('div', { class: 'photo-tile empty-photo', text: `${caption}: not available` });
  return h('div', { class: 'photo-tile' }, h('img', { src, alt: caption, onclick: () => zoomImage(src, caption) }), h('div', { class: 'cap', text: `${caption} (click to enlarge)` }));
}

async function review(a) {
  const body = h('div', { class: 'stack' }, loading());
  const urls = [];
  const m = modal({
    title: `Registration: ${a.full_name}`,
    wide: true,
    body,
    onClose: () => urls.forEach((u) => URL.revokeObjectURL(u)),
    actions: a.status === 'PENDING' ? [
      { label: 'Close' },
      { label: 'Reject', kind: 'danger', onClick: () => { rejectApp(a); } },
      { label: 'Approve', kind: 'success', onClick: async () => {
        try {
          const r = await api(`/registrations/applications/${a.application_id}/approve`, { method: 'POST' });
          toast(`${a.full_name} is now member ${r.memberCode}${r.groupJoined ? ` in ${r.groupJoined}` : ''}. An approval email was sent to ${r.username}.`, 'success', 9000);
          render();
        } catch (e) { toast(e.message, 'error', 9000); return true; }
      } },
    ] : [],
  });
  const load = async (kind) => { try { const u = await imageUrl(`/registrations/applications/${a.application_id}/files/${kind}`); urls.push(u); return u; } catch (_) { return null; } };
  const [photo, idPhoto, sig] = await Promise.all([load('photo'), load('idphoto'), load('signature')]);
  const acct = a.payout_account;
  clear(body,
    a.status !== 'PENDING' ? alertBox(a.status === 'APPROVED' ? 'success' : 'warning', `Application ${a.status.toLowerCase()}.`, `${a.reviewed_by_username ? `By ${a.reviewed_by_username}` : ''} ${fmt.datetime(a.reviewed_at)}${a.review_note ? ` - ${a.review_note}` : ''}`) : alertBox('info', 'Check before approving:', 'the face in the photo matches the ID card, the name and ID number match the ID card, and the person is at least 18.'),
    h('div', { class: 'photo-grid' }, photoTile(photo, 'Photo'), photoTile(idPhoto, 'ID card'), photoTile(sig, 'Signature')),
    dl([
      ['Full name', a.full_name], ['National ID', a.national_id], ['Date of birth', fmt.date(a.date_of_birth)], ['Phone', a.phone],
      ['Email (username)', a.email], ['Address', a.address], ['Group', a.group_name || 'None - assign after approval'],
      ['Payout account', acct ? `${acct.accountName} - ${acct.accountNumberMasked} (bank ${acct.bankCode}), verified with Chapa` : '-'],
      ['Agreement', `${a.template_version}, signed ${fmt.datetime(a.signed_at)} from ${a.ip_address || '-'}`],
      ['Submitted', fmt.datetime(a.submitted_at)], ['Link note', a.invite_note],
      a.member_id ? ['Member', h('a', { href: `${base}/member.html?id=${a.member_id}`, text: fmt.memberCode(a.member_id) })] : null,
    ].filter(Boolean)));
  return m;
}

function rejectApp(a) {
  const f = h('form', { novalidate: true }, field('Reason (emailed to the applicant)', h('textarea', { class: 'input', name: 'reason', rows: 3, placeholder: 'For example: the ID photo is not readable. Please come to the office.' }), { name: 'reason' }));
  modal({ title: `Reject ${a.full_name}`, body: f, actions: [{ label: 'Cancel' }, { label: 'Reject application', kind: 'danger', onClick: async () => {
    try { await api(`/registrations/applications/${a.application_id}/reject`, { method: 'POST', body: formData(f) }); toast('Application rejected and the applicant was emailed.', 'success'); render(); } catch (e) { e.handled = true; if (!showErrors(f, e)) toast(e.message, 'error'); return true; }
  } }] });
}

async function render() {
  clear(main, loading());
  try {
    const [apps, invites] = await Promise.all([api('/registrations/applications'), api('/registrations/invites')]);
    const pending = apps.filter((a) => a.status === 'PENDING');
    const tabs = h('div', { class: 'tabs', role: 'tablist' },
      [['review', `Waiting for review (${pending.length})`], ['all', 'All applications'], ['links', 'Registration links']].map(([k, label]) => h('button', {
        type: 'button', role: 'tab', class: tab === k ? 'active' : '', 'aria-selected': String(tab === k), text: label,
        onclick: () => { tab = k; history.replaceState(null, '', `?tab=${k}`); render(); },
      })));
    const appColumns = [
      { label: 'Applicant', render: (a) => h('div', null, h('strong', { text: a.full_name }), h('div', { class: 'small muted', text: a.email })) },
      { label: 'Phone', key: 'phone' },
      { label: 'Group', render: (a) => a.group_name || h('span', { class: 'muted', text: 'Not set' }) },
      { label: 'Submitted (EAT)', render: (a) => fmt.datetime(a.submitted_at) },
      { label: 'Status', render: (a) => badge(a.status) },
      { label: '', cls: 'actions', render: (a) => h('button', { class: `btn sm${a.status === 'PENDING' ? ' primary' : ''}`, type: 'button', text: a.status === 'PENDING' ? 'Review' : 'View', onclick: (e) => { e.stopPropagation(); review(a); } }) },
    ];
    let body;
    if (tab === 'links') {
      body = card(null, table([
        { label: 'Created (EAT)', render: (i) => fmt.datetime(i.created_at) },
        { label: 'Group', render: (i) => i.group_name || '-' },
        { label: 'Note', render: (i) => i.note || '-' },
        { label: 'Created by', key: 'created_by_username' },
        { label: 'Valid until', render: (i) => fmt.datetime(i.expires_at) },
        { label: 'Status', render: (i) => badge(i.status === 'ACTIVE' ? 'OPEN' : i.status === 'USED' ? 'CLOSED' : 'CANCELLED', fmt.label(i.status)) },
        { label: 'Applicant', render: (i) => (i.applicant_name ? h('span', null, i.applicant_name, ' ', badge(i.application_status)) : '-') },
        { label: '', cls: 'actions', render: (i) => (i.status === 'ACTIVE' ? h('button', { class: 'btn sm', type: 'button', text: 'Revoke', onclick: () => revoke(i) }) : null) },
      ], invites, { empty: 'No registration links yet. Create one and give it to the new member.' }));
    } else {
      const rows = tab === 'review' ? pending : apps;
      body = card(null, table(appColumns, rows, { empty: tab === 'review' ? 'No registrations are waiting for review.' : 'No applications yet.', onRow: review }));
    }
    clear(main,
      pageHead('Self-Registration', 'New members register themselves with a one-time link or QR code. You check their photo and ID before they become members.',
        [h('button', { class: 'btn primary', type: 'button', text: 'Create registration link', onclick: createInvite })]),
      tabs, body);
  } catch (e) { clear(main, alertBox('error', 'Could not load registrations.', e.message)); }
}
render();
