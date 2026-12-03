/**
 * Settings (Admin): business rules (system default + per-group values), scheduler jobs and
 * email delivery. Values are read at request time, so changes apply without a restart.
 */
import { api } from '../api.js';
import { initShell } from '../shell.js';
import { h, clear, fmt, card, table, badge, pageHead, loading, alertBox, modal, field, input, showErrors, formData, toast, confirmDialog } from '../ui.js';

const { main } = await initShell({ roles: ['ADMIN'], active: 'settings' });

const LABEL = {
  grace_period_days: ['Grace period', 'Days after the due date before an unpaid contribution becomes OVERDUE.'],
  penalty_rate_bp: ['Late penalty (percentage)', 'Basis points of the contribution per late cycle: 500 = 5%. Used when no fixed penalty is set.'],
  penalty_fixed_amount: ['Late penalty (fixed amount)', 'Fixed ETB amount per late cycle. 0 = use the percentage instead.'],
  early_winner_percent: ['Early winner threshold', 'Winners in this first % of rounds need a guarantor before payout.'],
  vote_threshold_percent: ['Group vote approval', 'Share of voting members who must vote YES to give a round to a nominated member.'],
  vote_duration_days: ['Group vote duration', 'Days a group vote stays open.'],
  lottery_draw_time: ['Daily lottery draw time', 'Time (EAT, HH:MM) when the Scheduler runs due draws.'],
  consecutive_overdue_flag: ['Overdue contributions before flagging', 'Consecutive overdue contributions that flag a member for blacklist review.'],
  pending_payment_ttl_hours: ['Chapa checkout expiry', 'Hours before an unpaid Chapa checkout is abandoned.'],
  payment_reminder_days: ['Payment reminder', 'Days before the due date when members get a reminder email.'],
  registration_link_days: ['Registration link validity', 'Days a one-time self-registration link stays valid.'],
};
const ORDER = Object.keys(LABEL);

function show(key, v) {
  if (v === null || v === undefined) return '-';
  switch (key) {
    case 'grace_period_days': return `${v} day(s)`;
    case 'penalty_rate_bp': return `${Number(v) / 100}% per cycle`;
    case 'penalty_fixed_amount': return Number(v) > 0 ? `${fmt.etb(v)} per cycle` : 'Not used';
    case 'early_winner_percent': return `First ${v}% of rounds`;
    case 'vote_threshold_percent': return `${v}% must vote YES`;
    case 'vote_duration_days': return `${v} day(s)`;
    case 'lottery_draw_time': return `${v} EAT`;
    case 'pending_payment_ttl_hours': return `${v} hour(s)`;
    case 'payment_reminder_days': return Number(v) === 0 ? 'On the due date only' : `${v} day(s) before, and on the due date`;
    case 'registration_link_days': return `${v} day(s)`;
    default: return String(v);
  }
}
const editValue = (key, v) => (key === 'penalty_fixed_amount' ? fmt.etbInput(v) : v);

function edit(s, data) {
  const perGroup = data.groupRuleKeys.includes(s.config_key);
  const own = new Map((data.overrides[s.config_key] || []).map((o) => [o.group_id, o.config_value]));
  const hint = s.config_key === 'penalty_fixed_amount' ? 'Amount in ETB, for example 50. Enter 0 to use the percentage penalty.' : s.config_key === 'penalty_rate_bp' ? '500 = 5%, 1000 = 10%.' : LABEL[s.config_key] ? LABEL[s.config_key][1] : s.description;
  const valueInput = input('value', { value: editValue(s.config_key, s.config_value) });
  const f = h('form', { novalidate: true, class: 'stack' }, field('Value', valueInput, { name: 'value', hint }));

  let scopeAll; let groupBox;
  if (perGroup) {
    scopeAll = h('input', { type: 'radio', name: 'scope', value: 'ALL', checked: true });
    const scopeSome = h('input', { type: 'radio', name: 'scope', value: 'GROUPS' });
    groupBox = h('div', { class: 'scope-groups hidden', dataset: { field: 'groupIds' } },
      data.groups.length ? data.groups.map((g) => h('label', { class: 'check' }, h('input', { type: 'checkbox', value: g.group_id, dataset: { gid: g.group_id } }),
        h('span', null, h('strong', { text: g.name }), h('span', { class: 'muted', text: ` - ${fmt.label(g.status)}${own.has(g.group_id) ? `, now ${show(s.config_key, own.get(g.group_id))}` : ''}` }))))
        : h('div', { class: 'muted', text: 'There are no open or running groups.' }));
    const sync = () => groupBox.classList.toggle('hidden', scopeAll.checked);
    scopeAll.addEventListener('change', sync); scopeSome.addEventListener('change', sync);
    f.append(h('div', { class: 'field', dataset: { field: 'scope' } }, h('label', { text: 'Apply to' }),
      h('label', { class: 'check' }, scopeAll, h('span', null, h('strong', { text: 'All groups (default)' }), h('span', { class: 'muted', text: ' - every group that does not have its own value' }))),
      h('label', { class: 'check' }, scopeSome, h('span', null, h('strong', { text: 'Only the groups I select' })))),
    groupBox);
  }
  modal({ title: `Change: ${LABEL[s.config_key] ? LABEL[s.config_key][0] : s.config_key}`, body: f, actions: [{ label: 'Cancel' }, { label: 'Save', kind: 'primary', onClick: async () => {
    const body = { value: formData(f).value, scope: 'ALL' };
    if (perGroup && !scopeAll.checked) {
      body.scope = 'GROUPS';
      body.groupIds = [...groupBox.querySelectorAll('input[type=checkbox]:checked')].map((c) => Number(c.value));
    }
    try {
      await api(`/system/settings/${s.config_key}`, { method: 'PUT', body });
      toast(body.scope === 'GROUPS' ? `Saved for ${body.groupIds.length} group(s).` : 'Default saved. It applies to every group without its own value.', 'success');
      render();
    } catch (e) { e.handled = true; if (!showErrors(f, e)) toast(e.message, 'error'); return true; }
  } }] });
}

async function removeOverride(key, groupId, groupName) {
  if (!(await confirmDialog('Use the default again', `Remove the own value of "${groupName}" for this rule? The group will follow the default.`, { confirmLabel: 'Remove' }))) return;
  try { await api(`/system/settings/${key}/groups/${groupId}`, { method: 'DELETE' }); toast('Group now follows the default.', 'success'); render(); } catch (e) { toast(e.message, 'error'); }
}

async function run(job) {
  if (!(await confirmDialog('Run job now', `Run "${job.label}" now? Scheduled jobs normally run automatically.`, { confirmLabel: 'Run now' }))) return;
  try { const r = await api(`/system/jobs/${job.name}/run`, { method: 'POST' }); toast(`${job.label}: ${r.message}`, 'success', 9000); } catch (e) { toast(e.message, 'error'); }
  render();
}

async function testEmail(btn) {
  btn.disabled = true;
  try {
    const r = await api('/system/email/test', { method: 'POST' });
    toast(r.console ? `Email is not configured, so the test message was printed in the server console (to ${r.to}).` : `Test email sent to ${r.to}. Check the inbox (and spam folder).`, r.console ? 'info' : 'success', 9000);
  } catch (e) { toast(e.message, 'error', 10000); }
  btn.disabled = false;
}

async function render() {
  clear(main, loading());
  try {
    const [data, jobs, mode, email] = await Promise.all([api('/system/rules'), api('/system/jobs'), api('/chapa/mode'), api('/system/email')]);
    const groupName = new Map(data.groups.map((g) => [g.group_id, g.name]));
    const rows = [...data.settings].sort((a, b) => ORDER.indexOf(a.config_key) - ORDER.indexOf(b.config_key));
    const testBtn = h('button', { class: 'btn sm', type: 'button', text: 'Send test email', onclick: (e) => testEmail(e.currentTarget) });
    clear(main,
      pageHead('Settings', 'Business rules apply without a restart. Rules marked "per group" can have a different value for selected groups.'),
      mode.mode !== 'live' ? alertBox('info', 'Chapa sandbox simulator is active.', 'Payments and transfers use the local sandbox simulator. Set CHAPA_MODE=live with Chapa API keys in the server environment to use the real gateway.') : alertBox('success', null, 'Chapa gateway: live API mode.'),
      card('Business rules', table([
        { label: 'Rule', render: (s) => h('div', null, h('strong', { text: LABEL[s.config_key] ? LABEL[s.config_key][0] : s.config_key }), h('div', { class: 'small muted', text: LABEL[s.config_key] ? LABEL[s.config_key][1] : s.description })) },
        { label: 'Default (all groups)', render: (s) => h('strong', { text: show(s.config_key, s.config_value) }) },
        { label: 'Groups with their own value', render: (s) => {
          if (!data.groupRuleKeys.includes(s.config_key)) return h('span', { class: 'small muted', text: 'System-wide' });
          const own = data.overrides[s.config_key] || [];
          if (!own.length) return h('span', { class: 'small muted', text: 'None' });
          return h('div', { class: 'rule-overrides' }, own.map((o) => h('span', { class: 'chip' },
            `${groupName.get(o.group_id) || `Group #${o.group_id}`}: ${show(s.config_key, o.config_value)}`,
            h('button', { type: 'button', 'aria-label': 'Remove group value', title: 'Use the default for this group', text: '×', onclick: () => removeOverride(s.config_key, o.group_id, groupName.get(o.group_id) || `Group #${o.group_id}`) }))));
        } },
        { label: '', cls: 'actions', render: (s) => h('button', { class: 'btn sm', type: 'button', text: 'Change', onclick: () => edit(s, data) }) },
      ], rows.filter((s) => LABEL[s.config_key]))),
      card('Email delivery', h('div', { class: 'card-body stack' },
        email.enabled
          ? alertBox('success', 'Email is on.', 'Members receive emails for due payments, penalties, lottery results, payouts, votes and registration. Staff receive password links.')
          : alertBox('warning', 'Email is not configured.', 'Messages are printed in the server console instead of being sent. Add SMTP_USER and SMTP_PASS (a Gmail App Password) to .env and restart the server.'),
        h('div', null, testBtn))),
      card('Scheduler jobs', table([
        { label: 'Job', key: 'label' },
        { label: 'State', render: (j) => (j.running ? badge('RUNNING') : badge('SCHEDULED', 'Idle')) },
        { label: '', cls: 'actions', render: (j) => h('button', { class: 'btn sm', type: 'button', text: 'Run now', onclick: () => run(j) }) },
      ], jobs.jobs), { subtitle: 'These run automatically: penalties 00:00, backup 01:00, reminders 08:00, rounds hourly, payments every 2 minutes, lottery at the draw time (EAT).' }));
  } catch (e) { clear(main, alertBox('error', 'Could not load settings.', e.message)); }
}
render();
