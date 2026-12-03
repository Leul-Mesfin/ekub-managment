import { h, fmt, field, input, select, alertBox } from '../ui.js';

/** Group create/edit form (FR-3.1). */
export function groupForm(existing) {
  return h('form', { class: 'form-grid', novalidate: true },
    field('Group name', input('name', { value: existing ? existing.name : '', placeholder: 'e.g. Merkato Traders Alpha' }), { full: true, name: 'name' }),
    field('Contribution amount (ETB)', input('contributionAmount', { inputmode: 'decimal', value: existing ? fmt.etbInput(existing.contribution_amount) : '', placeholder: '500.00' }), { name: 'contributionAmount' }),
    field('Maximum members', input('maxMembers', { type: 'number', min: '2', max: '200', value: existing ? existing.max_members : '', placeholder: '15' }), { name: 'maxMembers', hint: 'One round is created per member when the group starts.' }),
    field('Cycle interval', select('cycleInterval', [{ value: 'WEEKLY', label: 'Weekly' }, { value: 'MONTHLY', label: 'Monthly' }].map((o) => ({ ...o, selected: existing && existing.cycle_interval === o.value }))), { name: 'cycleInterval' }),
    field('Start date', input('startDate', { type: 'date', value: existing ? existing.start_date : '', min: fmt.todayEat() }), { name: 'startDate', hint: 'Round 1 is due on the start date.' }),
    h('div', { class: 'full' }, alertBox('info', 'Parameters freeze when the first round begins.', 'The contribution amount and cycle interval cannot be changed after the group starts (BR-C-01).')));
}
