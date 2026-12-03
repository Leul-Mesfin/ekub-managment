/** Ekub group list; Admin creates groups (FR-3.1). */
import { api } from '../api.js';
import { initShell, roleBase } from '../shell.js';
import { h, clear, fmt, card, table, badge, pageHead, loading, alertBox, modal, showErrors, formData, toast, qs } from '../ui.js';
import { groupForm } from './group-form.js';

const { user, main } = await initShell({ roles: ['ADMIN', 'RECORD_OFFICER', 'AUDITOR'], active: 'groups' });
const base = roleBase(user.role);

function openCreate() {
  const form = groupForm();
  modal({
    title: 'Create Ekub group',
    body: form,
    actions: [
      { label: 'Cancel' },
      { label: 'Create group', kind: 'primary', onClick: async () => {
        try {
          const r = await api('/groups', { method: 'POST', body: formData(form) });
          toast('Group created.', 'success');
          location.href = `${base}/group.html?id=${r.id}`;
        } catch (e) { e.handled = true; if (!showErrors(form, e)) toast(e.message, 'error'); return true; }
      } },
    ],
  });
}

async function render() {
  clear(main, loading());
  try {
    const groups = await api('/groups');
    clear(main,
      pageHead('Ekub Groups', 'Each group has a fixed contribution amount and cycle; one member receives the pool each round.',
        user.role === 'ADMIN' ? [h('button', { class: 'btn primary', type: 'button', text: 'Create group', onclick: openCreate })] : null),
      card(null, table([
        { label: 'Name', render: (g) => h('a', { href: `${base}/group.html?id=${g.group_id}`, text: g.name }) },
        { label: 'Cycle', render: (g) => fmt.label(g.cycle_interval) },
        { label: 'Contribution', num: true, render: (g) => fmt.etb(g.contribution_amount) },
        { label: 'Members', num: true, render: (g) => `${g.member_count} / ${g.max_members}` },
        { label: 'Start date', render: (g) => fmt.date(g.start_date) },
        { label: 'Current round', render: (g) => (g.current_round_number ? `Round ${g.current_round_number} of ${g.total_rounds}` : g.total_rounds ? `${g.rounds_drawn} of ${g.total_rounds} drawn` : '-') },
        { label: 'Pool', num: true, render: (g) => (g.current_pool_total !== null ? fmt.etb(g.current_pool_total) : '-') },
        { label: 'Status', render: (g) => badge(g.status) },
      ], groups, { empty: 'No groups yet.' })));
    if (user.role === 'ADMIN' && qs('new')) openCreate();
  } catch (e) {
    clear(main, alertBox('error', 'Could not load groups.', e.message));
  }
}
render();
