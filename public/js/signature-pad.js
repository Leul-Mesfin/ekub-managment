/**
 * Signature Pad component (Table 3.6): canvas-based capture used for member
 * registration and guarantor co-signing. Emits a base64-encoded PNG.
 * Works with mouse, pen and touch (Pointer Events).
 */
import { h } from './ui.js';

export function createSignaturePad({ hint = 'Sign above the line' } = {}) {
  const canvas = h('canvas', { 'aria-label': 'Signature pad' });
  const wrap = h('div', { class: 'sig-wrap' }, canvas, h('div', { class: 'sig-line' }), h('div', { class: 'sig-hint', text: hint }));
  const ctx = canvas.getContext('2d');
  let drawing = false;
  let strokes = 0;
  let last = null;
  let points = 0;

  function resize() {
    const ratio = Math.max(window.devicePixelRatio || 1, 1);
    const rect = canvas.getBoundingClientRect();
    if (!rect.width) return;
    const data = strokes ? canvas.toDataURL('image/png') : null;
    canvas.width = Math.round(rect.width * ratio);
    canvas.height = Math.round(rect.height * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.lineWidth = 2.2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#0b1f3a';
    if (data) { const img = new Image(); img.onload = () => ctx.drawImage(img, 0, 0, rect.width, rect.height); img.src = data; }
  }

  const pos = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };

  canvas.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    drawing = true;
    last = pos(e);
    ctx.beginPath();
    ctx.arc(last.x, last.y, 1, 0, Math.PI * 2);
    ctx.fillStyle = '#0b1f3a';
    ctx.fill();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drawing) return;
    const p = pos(e);
    ctx.beginPath();
    ctx.moveTo(last.x, last.y);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
    last = p;
    points++;
  });
  const end = () => { if (drawing) { drawing = false; strokes++; wrap.dispatchEvent(new CustomEvent('signature-change')); } };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('pointerleave', end);

  const ro = new ResizeObserver(() => resize());
  ro.observe(canvas);

  return {
    element: wrap,
    clear() { ctx.clearRect(0, 0, canvas.width, canvas.height); strokes = 0; points = 0; wrap.dispatchEvent(new CustomEvent('signature-change')); },
    isEmpty() { return strokes === 0 || points < 5; },
    toDataURL() { return canvas.toDataURL('image/png'); },
  };
}
