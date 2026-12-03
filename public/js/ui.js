/**
 * UI helpers. All user-provided data is inserted with textContent, never
 * innerHTML (Section 3.5.5.5 XSS prevention).
 */

export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, v);
    }
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === undefined || c === null || c === false) continue;
    el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function clear(el, ...children) {
  el.replaceChildren();
  append(el, children);
  return el;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
export function icon(paths) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  }
  return svg;
}

// ---------- formatting (EAT, ETB) ----------
const TZ = 'Africa/Addis_Ababa';
const dtf = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
const df = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric' });
const dfEat = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, day: '2-digit', month: 'short', year: 'numeric' });

export const fmt = {
  etb(santim, withCurrency = true) {
    const n = Number(santim) || 0;
    const s = (Math.abs(n) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return `${n < 0 ? '-' : ''}${withCurrency ? 'ETB ' : ''}${s}`;
  },
  etbInput(santim) { return ((Number(santim) || 0) / 100).toFixed(2); },
  datetime(v) { return v ? dtf.format(new Date(v)) : ''; },
  date(v) {
    if (!v) return '';
    // Calendar dates (due dates) are already EAT dates; instants are rendered in EAT.
    if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return df.format(new Date(`${v}T00:00:00Z`));
    return dfEat.format(new Date(v));
  },
  memberCode(id) { return id ? `M-${String(id).padStart(5, '0')}` : ''; },
  label(s) { return s ? String(s).replace(/_/g, ' ').toLowerCase().replace(/(^|\s)\S/g, (c) => c.toUpperCase()) : ''; },
  todayEat() { return new Date(Date.now() + 3 * 3600 * 1000).toISOString().slice(0, 10); },
  initials(name) { return String(name || '?').split(/\s+/).slice(0, 2).map((p) => p[0]).join('').toUpperCase(); },
};

const BADGE = {
  green: ['APPLIED', 'YES', 'ACTIVE', 'ON_TIME', 'SUCCESS', 'SIGNED', 'DISBURSED', 'CONFIRMED', 'PAID', 'PAID_OUT', 'ELIGIBLE', 'OPEN', 'WON', 'SENT', 'VERIFIED'],
  amber: ['LATE', 'AT_RISK', 'PENDING', 'PENDING_PAYMENT', 'PENDING_APPROVAL', 'AWAITING_PAYOUT', 'READY_FOR_DRAW', 'PAYMENT_IN_PROGRESS', 'APPROVED', 'PAID_LATE', 'UNPAID', 'COLLECTING', 'INFO', 'RUNNING', 'LOCKED'],
  red: ['NO', 'OVERDUE', 'BLACKLISTED', 'FAILED', 'DISBURSEMENT_FAILED', 'FLAGGED', 'CONTESTED', 'SUSPENDED', 'INELIGIBLE_OVERDUE', 'REJECTED'],
  blue: ['AWARDED', 'DRAWN', 'SCHEDULED', 'FROZEN', 'CHAPA', 'ADMIN', 'MEMBER'],
  violet: ['RECORD_OFFICER', 'AUDITOR', 'SCHEDULER', 'EARLY', 'VOTE'],
  gray: ['EXPIRED', 'REVOKED', 'USED', 'CLOSED', 'EXITED', 'VOIDED', 'ABANDONED', 'CANCELLED', 'MANUAL', 'CASH', 'SYSTEM', 'CYCLE_COMPLETE'],
};
const LABELS = { INELIGIBLE_OVERDUE: 'Ineligible (overdue)', RECORD_OFFICER: 'Record Officer', MANUAL: 'Cash', PAYMENT_IN_PROGRESS: 'In progress', CYCLE_COMPLETE: 'Cycle complete', PENDING_APPROVAL: 'Pending approval' };

export function badge(status, text) {
  const s = String(status || '').toUpperCase();
  const color = Object.keys(BADGE).find((k) => BADGE[k].includes(s)) || 'gray';
  return h('span', { class: `badge ${color}`, text: text || LABELS[s] || fmt.label(s) });
}

// ---------- feedback ----------
let toastHost;
export function toast(message, kind = 'info', ms = 4500) {
  if (!toastHost) { toastHost = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' }); document.body.appendChild(toastHost); }
  const t = h('div', { class: `toast ${kind}`, text: message });
  toastHost.appendChild(t);
  setTimeout(() => t.remove(), ms);
}

export function alertBox(kind, title, body) {
  return h('div', { class: `alert ${kind}`, role: kind === 'error' ? 'alert' : 'status' }, h('div', null, title ? h('strong', { text: title }) : null, title && body ? ' ' : null, body || null));
}

export function loading(text = 'Loading...') { return h('div', { class: 'loading', text }); }

export function modal({ title, body, actions = [], wide = false, onClose }) {
  const close = () => { backdrop.remove(); document.removeEventListener('keydown', esc); if (onClose) onClose(); };
  const esc = (e) => { if (e.key === 'Escape') close(); };
  const foot = h('div', { class: 'modal-foot' });
  const box = h('div', { class: `modal${wide ? ' wide' : ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('div', { class: 'modal-head' }, h('h2', { text: title }), h('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: close }, icon(['M6 6l12 12', 'M18 6L6 18']))),
    h('div', { class: 'modal-body' }, body),
    foot);
  const backdrop = h('div', { class: 'modal-backdrop', onclick: (e) => { if (e.target === backdrop) close(); } }, box);
  for (const a of actions) {
    const b = h('button', { class: `btn ${a.kind || ''}`, type: 'button', text: a.label });
    b.addEventListener('click', async () => {
      if (!a.onClick) return close();
      await busy(b, async () => { const keep = await a.onClick(close); if (keep !== true && a.closes !== false) close(); });
    });
    foot.appendChild(b);
  }
  if (!actions.length) foot.appendChild(h('button', { class: 'btn', text: 'Close', onclick: close }));
  document.addEventListener('keydown', esc);
  document.body.appendChild(backdrop);
  const first = box.querySelector('input, select, textarea');
  if (first) setTimeout(() => first.focus(), 30);
  return { close, box };
}

/** Confirmation dialog; resolves true/false. */
export function confirmDialog(title, message, { confirmLabel = 'Confirm', kind = 'primary' } = {}) {
  return new Promise((resolve) => {
    let decided = false;
    modal({
      title,
      body: typeof message === 'string' ? h('p', { text: message }) : message,
      actions: [
        { label: 'Cancel', onClick: () => { decided = true; resolve(false); } },
        { label: confirmLabel, kind, onClick: () => { decided = true; resolve(true); } },
      ],
      onClose: () => { if (!decided) resolve(false); },
    });
  });
}

/** Disables a button and shows a spinner while fn runs. Errors are shown as toasts unless handled. */
export async function busy(button, fn) {
  const original = [...button.childNodes];
  button.disabled = true;
  button.replaceChildren(h('span', { class: 'spinner' }), ' Working...');
  try {
    return await fn();
  } catch (e) {
    if (!e.handled) toast(e.message || 'Something went wrong.', 'error');
    return undefined;
  } finally {
    button.disabled = false;
    button.replaceChildren(...original);
  }
}

// ---------- forms ----------
export function field(label, input, { hint, optional, full, name } = {}) {
  // A password field (passwordInput) is a wrapper around the real <input>.
  const control = input.classList && input.classList.contains('pw-wrap') ? input.querySelector('input') : input;
  const wrap = h('div', { class: `field${full ? ' full' : ''}`, dataset: { field: name || control.name || '' } });
  const id = control.id || `f-${Math.random().toString(36).slice(2, 9)}`;
  control.id = id;
  wrap.appendChild(h('label', { for: id }, label, optional ? h('span', { class: 'opt', text: ' (optional)' }) : null));
  wrap.appendChild(input);
  if (hint) wrap.appendChild(h('div', { class: 'field-hint', text: hint }));
  return wrap;
}

export function input(name, attrs = {}) {
  return h('input', { class: 'input', name, type: 'text', autocomplete: 'off', ...attrs });
}

export function select(name, options, attrs = {}) {
  const s = h('select', { class: 'input', name, ...attrs });
  for (const o of options) s.appendChild(h('option', { value: o.value, text: o.label, selected: o.selected || false }));
  return s;
}

export function clearErrors(form) {
  form.querySelectorAll('.field.invalid').forEach((f) => f.classList.remove('invalid'));
  form.querySelectorAll('.field-error').forEach((e) => e.remove());
}

/** NFR-USE-02: inline, plain-English, field-level errors. Returns true if any field matched. */
export function showErrors(form, err) {
  clearErrors(form);
  const fields = (err && err.details && err.details.fields) || {};
  let matched = false;
  for (const [name, msg] of Object.entries(fields)) {
    const key = name.split('.').pop();
    const wrap = form.querySelector(`.field[data-field="${CSS.escape(name)}"]`) || form.querySelector(`.field[data-field="${CSS.escape(key)}"]`);
    if (!wrap) continue;
    wrap.classList.add('invalid');
    wrap.appendChild(h('div', { class: 'field-error', text: msg }));
    matched = true;
  }
  const first = form.querySelector('.field.invalid .input');
  if (first) first.focus();
  return matched;
}

export function formData(form) {
  const out = {};
  for (const el of form.querySelectorAll('input[name], select[name], textarea[name]')) {
    if (el.type === 'checkbox') out[el.name] = el.checked;
    else out[el.name] = el.value.trim();
  }
  return out;
}

// ---------- tables ----------
/**
 * columns: [{ label, key | render(row), num, cls }]
 */
export function table(columns, rows, { empty = 'No records found.', onRow } = {}) {
  if (!rows || !rows.length) return h('div', { class: 'empty', text: empty });
  const thead = h('thead', null, h('tr', null, columns.map((c) => h('th', { class: c.num ? 'num' : c.cls || '', text: c.label }))));
  const tbody = h('tbody');
  for (const r of rows) {
    const tr = h('tr', onRow ? { onclick: () => onRow(r) } : null);
    if (onRow) tr.style.cursor = 'pointer';
    for (const c of columns) {
      const v = c.render ? c.render(r) : r[c.key];
      const empty = v === undefined || v === null || v === '' || (Array.isArray(v) && !v.filter(Boolean).length);
      tr.appendChild(h('td', { class: c.num ? 'num' : c.cls || '' }, empty ? (c.cls === 'actions' ? '' : '-') : v));
    }
    tbody.appendChild(tr);
  }
  return h('div', { class: 'table-wrap' }, h('table', { class: 'table' }, thead, tbody));
}

export function card(title, body, { subtitle, actions } = {}) {
  return h('section', { class: 'card' },
    title ? h('div', { class: 'card-head' }, h('div', null, h('h2', { text: title }), subtitle ? h('p', { text: subtitle }) : null), actions ? h('div', { class: 'page-actions' }, actions) : null) : null,
    body);
}

export function kpi(label, value, { tone, hint, href, prefix } = {}) {
  const tag = href ? 'a' : 'div';
  return h(tag, { class: `card kpi ${tone || ''}`, href },
    h('div', { class: 'label', text: label }),
    h('div', { class: 'value' }, prefix ? h('small', { text: prefix }) : null, String(value)),
    hint ? h('div', { class: 'hint', text: hint }) : null);
}

export function dl(pairs) {
  const d = h('dl', { class: 'dl' });
  for (const [k, v] of pairs) { d.appendChild(h('dt', { text: k })); d.appendChild(h('dd', null, v === undefined || v === null || v === '' ? '-' : v)); }
  return d;
}

export function qs(name) { return new URLSearchParams(location.search).get(name); }

export function pageHead(title, subtitle, actions) {
  return h('div', { class: 'page-head' },
    h('div', null, h('h1', { text: title }), subtitle ? h('p', { text: subtitle }) : null),
    actions ? h('div', { class: 'page-actions' }, actions) : null);
}

// ---------- Change request 2026-12 ----------
const EYE = ['M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z', 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z'];
const EYE_OFF = ['M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94', 'M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19', 'M14.12 14.12a3 3 0 1 1-4.24-4.24', 'M1 1l22 22'];
const SUN = ['M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10z', 'M12 1v2', 'M12 21v2', 'M4.22 4.22l1.42 1.42', 'M18.36 18.36l1.42 1.42', 'M1 12h2', 'M21 12h2', 'M4.22 19.78l1.42-1.42', 'M18.36 5.64l1.42-1.42'];
const MOON = ['M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z'];

/** Password input with an eye button to show or hide the password. Use it like input(); the wrapper's .input is the field. */
export function passwordInput(name, attrs = {}) {
  const inp = input(name, { type: 'password', ...attrs });
  const btn = h('button', { type: 'button', class: 'pw-toggle', 'aria-label': 'Show password', title: 'Show password', 'aria-pressed': 'false' }, icon(EYE));
  btn.addEventListener('click', () => {
    const show = inp.type === 'password';
    inp.type = show ? 'text' : 'password';
    btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    btn.setAttribute('aria-pressed', String(show));
    btn.title = show ? 'Hide password' : 'Show password';
    btn.replaceChildren(icon(show ? EYE_OFF : EYE));
    inp.focus();
  });
  const wrap = h('div', { class: 'pw-wrap' }, inp, btn);
  wrap.input = inp;
  return wrap;
}

/** Light/dark theme switch (theme.js keeps the choice). */
export function themeToggle(cls = 'icon-btn') {
  const btn = h('button', { type: 'button', class: `${cls} theme-toggle` });
  const paint = () => {
    const dark = window.ekubTheme && window.ekubTheme.current() === 'dark';
    btn.replaceChildren(icon(dark ? SUN : MOON));
    btn.setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
    btn.title = dark ? 'Light theme' : 'Dark theme';
  };
  btn.addEventListener('click', () => { if (window.ekubTheme) window.ekubTheme.toggle(); });
  window.addEventListener('ekub-theme', paint);
  paint();
  return btn;
}

/** Reads an image file and returns a JPEG data URL no larger than maxSide pixels (keeps uploads small). */
export function shrinkImage(file, maxSide = 1400, quality = 0.85) {
  return new Promise((resolve, reject) => {
    if (!file || !String(file.type).startsWith('image/')) { reject(new Error('Choose a photo (JPG or PNG).')); return; }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * scale);
      c.height = Math.round(img.naturalHeight * scale);
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('This file could not be read as a photo.')); };
    img.src = url;
  });
}

/**
 * Photo chooser with preview. capture: 'user' (front camera) or 'environment' (back camera) on phones.
 * Returns { element, value() } where value() is the resized data URL or ''.
 */
export function photoPicker(name, { buttonText = 'Choose photo', placeholder = 'No photo yet', capture } = {}) {
  let dataUrl = '';
  const preview = h('div', { class: 'ph', text: placeholder });
  const file = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/*', class: 'sr-only', capture: capture || null });
  const btn = h('button', { type: 'button', class: 'btn sm', text: buttonText, onclick: () => file.click() });
  const status = h('div', { class: 'field-hint' });
  file.addEventListener('change', async () => {
    const f = file.files && file.files[0];
    if (!f) return;
    try {
      dataUrl = await shrinkImage(f);
      clear(holder, h('img', { src: dataUrl, alt: 'Selected photo' }));
      status.textContent = `${f.name} - ready (${Math.round((dataUrl.length * 0.75) / 1024)} KB)`;
      btn.textContent = 'Change photo';
    } catch (e) {
      dataUrl = '';
      status.textContent = e.message;
    }
  });
  const holder = h('div', null, preview);
  const element = h('div', null, h('div', { class: 'photo-pick', dataset: { photo: name } }, holder, h('div', null, btn, file)), status);
  return { element, value: () => dataUrl };
}

/** Shows an image large in a dialog. */
export function zoomImage(src, title) {
  modal({ title, body: h('div', { class: 'img-zoom' }, h('img', { src, alt: title })), wide: true });
}
