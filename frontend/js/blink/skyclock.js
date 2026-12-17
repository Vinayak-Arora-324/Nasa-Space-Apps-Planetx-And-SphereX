// Shared sky clock (TT Julian Day, signed rate in sky days/s, play/pause, range, tweenTo). Pure: no DOM/WebGL.
import { calendarFromJd, fmtYear, MONTHS, ttFromUt, utFromTt } from './skytime.js';
import { clamp, pad2, smooth } from './util.js';

export const RATES = [1 / 24, 0.25, 1, 7, 30.436875, 365.25, 3652.5], SETTLE_MS = 1500;
export const SKYBOT_JD_RANGE = { lo: 2411410.5, hi: 2473539.5, checked: '2026-11-20' };
export const jdNow = (ms) => ttFromUt(ms / 86400000 + 2440587.5);
const RATE_UNITS = [['yr', 365.25], ['mo', 30.436875], ['wk', 7], ['day', 1], ['h', 1 / 24], ['min', 1 / 1440]];

export class SkyClock {
  constructor({ jd, minJd, maxJd, rate = 1, nowMs = () => Date.now() }) {
    Object.assign(this, { minJd, maxJd, jd: clamp(jd, minJd, maxJd), rate, playing: false, held: false, nowMs, _dir: rate < 0 ? -1 : 1, _last: null, _changedAt: null, _fired: true, _tween: null, _res: { jd: clamp(jd, minJd, maxJd), changed: false, limit: null }, _on: { change: [], limit: [], settle: [], rate: [] } });
  }
  get mjd() { return this.jd - 2400000.5; }
  on(ev, fn) { const l = this._on[ev]; if (!l) throw new Error(`unknown clock event ${ev}`); l.push(fn); return () => { const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); }; }
  _emit(ev, p) { for (const fn of this._on[ev].slice()) fn(p); }
  _touch() { this._changedAt = null; this._fired = false; }
  _set(jd, source) { if (jd === this.jd) return false; this.jd = jd; this._touch(); this._emit('change', { jd, source }); return true; }

  play() { this._tween = null; if (!this.playing) { this.playing = true; this._last = null; this._fired = false; } }
  pause() { this._tween = null; if (this.playing) { this.playing = false; this._last = null; this._touch(); } }
  toggle() { this.playing ? this.pause() : this.play(); }
  setRate(r) { if (Number.isFinite(r) && r !== this.rate) { this.rate = r; if (r !== 0) this._dir = r < 0 ? -1 : 1; this._fired = false; this._emit('rate', { rate: r }); } }
  faster() { const a = Math.abs(this.rate); this.setRate((this.rate === 0 ? this._dir : Math.sign(this.rate)) * (RATES.find((x) => x > a * (1 + 1e-9)) ?? RATES.at(-1))); }
  slower() { const a = Math.abs(this.rate); let prev = RATES[0]; for (const x of RATES) if (x < a * (1 - 1e-9)) prev = x; this.setRate((this.rate === 0 ? this._dir : Math.sign(this.rate)) * prev); }
  reverse() { if (this.rate === 0) this._dir = -this._dir; else this.setRate(-this.rate); }
  setJd(jd, { source = 'user' } = {}) { this._tween = null; return this._set(clamp(jd, this.minJd, this.maxJd), source); }
  jumpToNow() { return this.setJd(jdNow(this.nowMs()), { source: 'now' }); }
  tweenTo(jd, { durationMs = 1000, ease = smooth } = {}) { this.playing = false; this._last = null; this._fired = false; this._tween = { from: this.jd, to: clamp(jd, this.minJd, this.maxJd), t0: null, dur: Math.max(0, durationMs), ease }; }
  hold(on) { on = !!on; if (on !== this.held) { this.held = on; this._touch(); } }

  tick(wallMs) {
    const res = this._res, tw = this._tween; res.changed = false; res.limit = null;
    if (this._changedAt === null) this._changedAt = wallMs;
    if (tw) {
      if (tw.t0 === null) tw.t0 = wallMs;
      const f = tw.dur > 0 ? Math.min(1, (wallMs - tw.t0) / tw.dur) : 1, jd = f >= 1 ? tw.to : tw.from + (tw.to - tw.from) * tw.ease(f);
      if (f >= 1) { this._tween = null; this._touch(); }
      res.changed = this._set(jd, 'tween');
    } else if (this.playing) {
      if (this._last !== null && this.rate !== 0) {
        const raw = this.jd + this.rate * (wallMs - this._last) / 1000, jd = clamp(raw, this.minJd, this.maxJd);
        res.changed = this._set(jd, 'play');
        if (jd !== raw) { this.playing = false; this._last = null; this._touch(); res.limit = jd === this.minJd ? 'min' : 'max'; this._emit('limit', { end: res.limit, jd }); }
        else this._last = wallMs;
      } else this._last = wallMs;
    }
    if (!this._fired && this.settled(wallMs)) { this._fired = true; this._emit('settle', { jd: this.jd }); }
    res.jd = this.jd; return res;
  }
  settled(wallMs, quietMs = SETTLE_MS) { if (this._changedAt === null) this._changedAt = wallMs; return (!this.playing || this.rate === 0) && !this._tween && !this.held && wallMs - this._changedAt >= quietMs; }
}

function rateText(rate) {
  const a = Math.abs(rate); if (a === 0) return '0';
  const [unit, size] = RATE_UNITS.find(([, s]) => a >= s * (1 - 1e-9)) || RATE_UNITS.at(-1), v = Number((a / size).toFixed(2));
  return `${rate < 0 ? '−' : ''}${v} ${unit === 'day' && v !== 1 ? 'days' : unit}/s`;
}
export function clockText(clock) {
  const c = calendarFromJd(Math.round(utFromTt(clock.jd) * 1440) / 1440 + 1e-7);
  return { date: `${c.day} ${MONTHS[c.month - 1].slice(0, 3)} ${c.year >= 1000 ? c.year : fmtYear(c.year)}`, time: `${pad2(c.hour)}:${pad2(c.minute)} UT`, rate: rateText(clock.rate), dir: !clock.playing || clock.rate === 0 ? 0 : clock.rate < 0 ? -1 : 1, julian: c.julian };
}
