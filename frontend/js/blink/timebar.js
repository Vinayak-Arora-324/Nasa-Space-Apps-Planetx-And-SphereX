// Time bar for the 3D view: pure layout/formatting helpers + DOM controller TimeBar.
import { calendarFromJd, jdFromCalendar, deltaT, utFromTt, JD2000 } from './skytime.js';
import { clockText } from './skyclock.js';
import { el, pad2 } from './util.js';

export const COMPACT_PX = 520;
export const layoutFor = (w) => { const compact = Number.isFinite(w) && w > 0 && w <= COMPACT_PX; return { compact, showTime: !compact, stepsInMenu: compact }; };
export const readoutText = (ct, layout) => (layout?.showTime === false ? ct.date : `${ct.date} ${ct.time}`);
export const dateFields = (clock) => { const c = calendarFromJd(Math.round(utFromTt(clock.jd) * 1440) / 1440 + 1e-7); return { date: `${pad2(c.year, 4)}-${pad2(c.month)}-${pad2(c.day)}`, hour: c.hour }; };
export function jdFromFields(date, hour = 0) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || '').trim()); if (!m) return null;
  const y = +m[1], mo = +m[2], d = +m[3], h = +hour;
  return mo >= 1 && mo <= 12 && d >= 1 && d <= 31 && Number.isFinite(h) && h >= 0 && h < 24 ? jdFromCalendar(y, mo, d + h / 24) + deltaT(y + (mo - 0.5) / 12) / 86400 : null;
}
export function keyAction(e) {
  if (!e || e.ctrlKey || e.altKey || e.metaKey || e.target?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName || '')) return null;
  return e.code === 'KeyP' ? (e.repeat ? null : 'toggle') : e.code === 'KeyN' ? (e.repeat ? null : 'now') : e.code === 'Comma' ? (e.shiftKey ? (e.repeat ? null : 'reverse') : 'slower') : e.code === 'Period' ? 'faster' : null;
}
export const limitMessage = (c) => (c.jd <= c.minJd || c.jd >= c.maxJd ? `The 3D view covers ${calendarFromJd(c.minJd).year}–${calendarFromJd(c.maxJd).year}` : '');
export const starsNotice = (c, epoch = 2016, motion = null) => (!(Math.abs(c.jd - (JD2000 + (epoch - 2000) * 365.25)) > 365.25) ? '' : motion?.moving > 0 ? `Stars moved by their measured motions (radial velocities for ${motion.rv} of ${motion.moving})` : `Stars shown at their Gaia DR3 epoch (${Number(epoch).toFixed(1)}); proper motion not applied.`);
export const statusSegments = ({ summary = '', clock, epoch = 2016, requery = [], motion = null }) => [summary, starsNotice(clock, epoch, motion), limitMessage(clock), ...requery].filter(Boolean);
export const LEGEND = [
  { style: 'solid', label: 'measured', title: 'Solid line: a measured orbit' },
  { style: 'dashed', label: 'derived', title: 'Dashed line: an orbit derived from measurements' },
  { style: 'dotted', label: 'illustrative', title: 'Dotted line: an illustrative orbit (its orientation or phase is not known)' },
];

export class TimeBar {
  constructor({ root, clock, doc = root.ownerDocument, onKeysHandled = () => {}, statusHost = null, legendHost = null, onStatusChange = null }) {
    Object.assign(this, { root, clock, doc, layout: layoutFor(0), _raf: 0, _lastPaint: -1e9, _editing: false, _onStatusChange: onStatusChange });
    root.classList.add('timebar'); root.setAttribute('role', 'group'); root.setAttribute('aria-label', 'Sky time');
    const mk = (tag, props = {}, ...kids) => el(tag, { _doc: doc, ...props }, ...kids);
    const btn = (cls, label, text, key, extra = {}) => mk('button', { type: 'button', class: `btn tb-btn ${cls}`, 'aria-label': label, title: key ? `${label} (${key})` : label, text, ...extra });
    this.nowBtn = btn('tb-now', 'Jump to now', 'Now', 'N', { onclick: () => { clock.jumpToNow(); this.refresh(); } });
    this.slowerBtn = btn('tb-step', 'Slower', '◀◀', ',', { onclick: () => { clock.slower(); this.refresh(); } });
    this.playBtn = btn('tb-play', 'Play', '▶', 'P', { 'aria-pressed': 'false', onclick: () => { clock.toggle(); this.refresh(); } });
    this.fasterBtn = btn('tb-step', 'Faster', '▶▶', '.', { onclick: () => { clock.faster(); this.refresh(); } });
    this.rateEl = mk('span', { class: 'tb-rate mono', 'aria-label': 'Rate' });
    this.readoutBtn = btn('tb-readout mono', 'Set the date and time', '', null, { 'aria-expanded': 'false', 'aria-haspopup': 'dialog', onclick: () => this._setEdit(!this._editing) });
    this.moreBtn = btn('tb-more-btn', 'More time controls', '⋯', null, { 'aria-expanded': 'false', onclick: () => this._setMenu(this.menu.hidden) });
    this.row = mk('div', { class: 'tb-row' }); this.menu = mk('div', { class: 'tb-menu', hidden: true });
    this.edit = this._buildEdit(mk); this.statusEl = mk('p', { class: 'tb-status', hidden: true });
    this.legendEl = mk('p', { class: 'tb-legend' }, ...(legendHost ? [] : ['Orbit lines: ']), ...LEGEND.map((l) => mk('span', { class: 'tb-key', title: l.title }, mk('i', { class: `tb-swatch ${l.style}` }), l.label)));
    root.append(this.row, this.menu, this.edit.form);
    (statusHost || root).append(this.statusEl);
    (legendHost || root).append(this.legendEl);
    this._place();
    this._off = [clock.on('change', () => this._schedule()), clock.on('rate', () => this.refresh()), clock.on('limit', () => this.refresh())];
    const acts = { toggle: () => clock.toggle(), slower: () => clock.slower(), faster: () => clock.faster(), now: () => clock.jumpToNow(), reverse: () => clock.reverse() };
    this._onKey = (e) => { const a = keyAction(e); if (a) { acts[a](); this.refresh(); onKeysHandled(a); } };
    window.addEventListener('keydown', this._onKey);
    this._ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => this._measure()) : null;
    this._ro?.observe(root); this._measure(); this.refresh();
  }
  _buildEdit(mk) {
    const apply = () => { const jd = jdFromFields(date.value, hour.value === '' ? 0 : hour.value); if (jd !== null) { this.clock.setJd(jd, { source: 'user' }); this.refresh(); } };
    const date = mk('input', { type: 'date', class: 'tb-date', min: '1900-01-01', max: '2100-12-31', 'aria-label': 'Date (UT)', onchange: apply });
    const hour = mk('input', { type: 'number', class: 'tb-hour mono', min: '0', max: '23', step: '1', 'aria-label': 'Hour (UT)', onchange: apply });
    const form = mk('form', { class: 'tb-edit', hidden: true, role: 'dialog', 'aria-label': 'Set the sky date', onsubmit: (e) => { e.preventDefault(); apply(); this._setEdit(false); }, onkeydown: (e) => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); this._setEdit(false); } } }, mk('label', { class: 'tb-field' }, 'Date', date), mk('label', { class: 'tb-field' }, 'Hour (UT)', hour), mk('button', { type: 'submit', class: 'btn tb-btn', text: 'Go' }), mk('button', { type: 'button', class: 'btn quiet tb-btn', text: 'Close', onclick: () => this._setEdit(false) }));
    return { form, date, hour };
  }
  _setEdit(open) {
    if (open === this._editing) return; this._editing = open;
    if (open) { const f = dateFields(this.clock); this.edit.date.value = f.date; this.edit.hour.value = String(f.hour); this.edit.form.hidden = false; this.clock.hold(true); this._setMenu(false); }
    else { this.edit.form.hidden = true; this.clock.hold(false); }
    try { (open ? this.edit.date : this.readoutBtn).focus({ preventScroll: true }); } catch (_) { /* detached */ }
    this.readoutBtn.setAttribute('aria-expanded', String(open)); this.refresh();
  }
  _setMenu(open) { this.menu.hidden = !open || !this.layout.stepsInMenu; this.moreBtn.setAttribute('aria-expanded', String(!this.menu.hidden)); }
  _place() {
    const L = this.layout; this.row.textContent = this.menu.textContent = '';
    if (L.compact) { this.row.append(this.nowBtn, this.playBtn, this.rateEl, this.readoutBtn, this.moreBtn); this.menu.append(this.slowerBtn, this.fasterBtn); }
    else this.row.append(this.nowBtn, this.slowerBtn, this.playBtn, this.fasterBtn, this.rateEl, this.readoutBtn);
    this.root.dataset.compact = L.compact ? '1' : '0'; this._setMenu(false);
  }
  _measure() {
    const next = layoutFor((this.root.parentElement ? this.root.parentElement.clientWidth : this.root.clientWidth) || (typeof window !== 'undefined' ? window.innerWidth : 0));
    if (next.compact !== this.layout.compact) { this.layout = next; this._place(); this.refresh(); }
  }
  setStatus(lines) {
    const text = (lines || []).filter(Boolean).join(' · ');
    if (text !== this._statusText) {
      this._statusText = text;
      this.statusEl.textContent = text;
      this.statusEl.hidden = !text;
      this._onStatusChange?.(text);
    }
  }
  _schedule() { if (!this._raf && typeof requestAnimationFrame === 'function') this._raf = requestAnimationFrame((t) => { this._raf = 0; if (t - this._lastPaint >= 90) this.refresh(t); else this._schedule(); }); }
  refresh(t) {
    this._lastPaint = typeof t === 'number' ? t : (typeof performance !== 'undefined' ? performance.now() : 0);
    const ct = clockText(this.clock), p = !!this.clock.playing;
    this.readoutBtn.textContent = readoutText(ct, this.layout); this.rateEl.textContent = ct.rate;
    this.playBtn.textContent = p ? '❚❚' : '▶'; this.playBtn.setAttribute('aria-pressed', String(p)); this.playBtn.title = `${p ? 'Pause' : 'Play'} (P)`;
    this.root.classList.toggle('playing', p);
  }
  dispose() { window.removeEventListener('keydown', this._onKey); this._off.forEach((f) => f()); this._ro?.disconnect(); if (this._raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this._raf); if (this._editing) this.clock.hold(false); }
}
