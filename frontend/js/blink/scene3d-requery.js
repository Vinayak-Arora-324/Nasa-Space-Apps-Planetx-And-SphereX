// Cone re-query policy & LRU cache for small bodies when the sky clock settles on another day. Pure.
import { SKYBOT_JD_RANGE } from './skyclock.js';
import { VIEW_JD_RANGE } from './scene3d-motion.js';
import { calendarFromJd, MONTHS } from './skytime.js';

export const REQUERY_CAP_MS = 5000, CACHE_SIZE = 8, NOTICE_MS = 5000;
const MJD0 = 2400000.5, SMALL = new Set(['asteroid', 'comet', 'dwarf_planet']);

export const dayOf = (mjd) => Math.round(mjd);
export const skybotRangeText = () => `${calendarFromJd(SKYBOT_JD_RANGE.lo).year}–${calendarFromJd(SKYBOT_JD_RANGE.hi).year}`;
export const coneKey = (c) => `${Number(c.ra).toFixed(5)}|${Number(c.dec).toFixed(5)}|${Number(c.radius)}`;

export function checkRequery({ mjd, payloadMjd }) {
  const day = dayOf(mjd), payloadDay = Number.isFinite(payloadMjd) ? dayOf(payloadMjd) : null, jd = day + MJD0;
  const why = payloadDay === null ? 'no-payload' : payloadDay === day ? 'same-day'
    : jd < VIEW_JD_RANGE.min || jd > VIEW_JD_RANGE.max ? 'outside-view'
    : jd < SKYBOT_JD_RANGE.lo || jd > SKYBOT_JD_RANGE.hi ? 'outside-skybot' : null;
  return { go: why === null, why, day, payloadDay };
}

export function fmtDay(mjd) {
  if (!Number.isFinite(mjd)) return 'n/a';
  const c = calendarFromJd(mjd + MJD0 + 1e-7);
  return `${c.day} ${MONTHS[c.month - 1].slice(0, 3)} ${c.year}`;
}

export class PayloadCache {
  constructor(size = CACHE_SIZE) { this.max = size; this.map = new Map(); }
  _k(cone, day) { return `${typeof cone === 'string' ? cone : coneKey(cone)}@${day}`; }
  get size() { return this.map.size; }
  has(cone, day) { return this.map.has(this._k(cone, day)); }
  get(cone, day) {
    const k = this._k(cone, day), v = this.map.get(k);
    if (v === undefined) return null;
    this.map.delete(k); this.map.set(k, v);
    return v;
  }
  set(cone, day, payload) {
    const k = this._k(cone, day);
    this.map.delete(k); this.map.set(k, payload);
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
  }
}

export function smallBodyIds(payload) {
  const ids = new Set();
  for (const o of Array.isArray(payload?.objects) ? payload.objects : []) if (o && SMALL.has(o.kind) && typeof o.id === 'string') ids.add(o.id);
  return ids;
}

export function populationDiff(before, after) {
  let entered = 0, left = 0;
  for (const id of after) if (!before.has(id)) entered++;
  for (const id of before) if (!after.has(id)) left++;
  return { entered, left, changed: entered > 0 || left > 0 };
}

const bodies = (n) => `${n.toLocaleString('en-US')} small ${n === 1 ? 'body' : 'bodies'}`;
export function populationText(diff, mjd) {
  if (!diff?.changed) return '';
  const when = fmtDay(mjd);
  if (diff.entered && diff.left) return `${bodies(diff.entered)} entered the cone and ${diff.left.toLocaleString('en-US')} left on ${when}`;
  return diff.entered ? `${bodies(diff.entered)} entered the cone on ${when}` : `${bodies(diff.left)} left the cone on ${when}`;
}

export function skybotState(payload) {
  const row = Array.isArray(payload?.sources) ? payload.sources.find((s) => s?.id === 'skybot') : null;
  if (row) return row.status === 'ok' ? { ok: true, error: null } : { ok: false, error: row.error || 'SkyBoT did not answer' };
  const kinds = payload?.kinds || {}, bad = [...SMALL].map((k) => kinds[k]).find((k) => k?.status === 'error');
  return bad ? { ok: false, error: bad.error || 'SkyBoT did not answer' } : { ok: true, error: null };
}

export function requeryStatus({ state, mjd, playing = false, rate = 1, now = 0 }) {
  const out = [], chk = checkRequery({ mjd, payloadMjd: state.payloadMjd }), moving = playing && rate !== 0, from = fmtDay(state.payloadMjd);
  if (state.fetchingDay !== null || state.pendingDay !== null) out.push(`Fetching the small bodies for ${fmtDay(state.pendingDay ?? state.fetchingDay)}…`);
  if (state.notice && now < state.notice.until) out.push(state.notice.text);
  if (chk.why === 'outside-skybot' || chk.why === 'outside-view') out.push(`SkyBoT serves ${skybotRangeText()}; small bodies are the ones from ${from}, moved along their orbits`);
  else if (state.fail && !moving && chk.go) out.push(`SkyBoT did not answer; small bodies are the ones from ${from}, moved along their orbits`);
  else if (moving && chk.go) out.push(`Small bodies: the ${state.nSmall.toLocaleString('en-US')} in the cone on ${from}, moved along their orbits; pause to fetch the ones there on ${fmtDay(chk.day)}`);
  return out;
}

export class Requerier {
  constructor({ cone, fetchObjects, now = () => Date.now(), onIngest = () => {} }) {
    this.cone = cone; this.fetchObjects = fetchObjects; this.now = now; this.onIngest = onIngest;
    this.cache = new PayloadCache(); this._ids = new Set(); this._ctl = null; this._lastStart = -Infinity; this._pending = null;
    this.state = { payloadMjd: null, payloadDay: null, nSmall: 0, fetchingDay: null, pendingDay: null, fail: null, notice: null };
  }
  _setPayload(payload) {
    const m = Number.isFinite(payload?.query?.mjd) ? payload.query.mjd : null;
    this._ids = smallBodyIds(payload);
    Object.assign(this.state, { payloadMjd: m, payloadDay: m === null ? null : dayOf(m), nSmall: this._ids.size });
  }
  seed(payload) { this._setPayload(payload); if (this.state.payloadDay !== null) this.cache.set(this.cone, this.state.payloadDay, payload); }
  _cancel() { if (this._ctl) { this._ctl.abort(); this._ctl = null; } this._pending = null; this.state.fetchingDay = null; this.state.pendingDay = null; }
  abort() { this._cancel(); }
  _ingest(payload, day, fromCache) {
    const before = this._ids;
    this._setPayload(payload);
    const diff = populationDiff(before, this._ids);
    this.state.fail = null;
    this.state.notice = diff.changed ? { text: populationText(diff, day), until: this.now() + NOTICE_MS } : null;
    this.onIngest(payload, { day, fromCache, entered: diff.entered, left: diff.left });
  }
  onSettle(mjd) {
    const chk = checkRequery({ mjd, payloadMjd: this.state.payloadMjd });
    if (!chk.go) { this._cancel(); if (chk.why === 'same-day') this.state.fail = null; return chk; }
    const cached = this.cache.get(this.cone, chk.day);
    if (cached) { this._cancel(); this._ingest(cached, chk.day, true); return chk; }
    this._pending = this.state.pendingDay = chk.day;
    this.tick();
    return chk;
  }
  tick() {
    if (this._pending === null) return;
    const t = this.now();
    if (t - this._lastStart < REQUERY_CAP_MS) return;
    const day = this._pending;
    this._pending = this.state.pendingDay = null;
    this._start(day, t);
  }
  _start(day, t) {
    if (this._ctl) this._ctl.abort();
    const ctl = this._ctl = new AbortController();
    this._lastStart = t; this.state.fetchingDay = day;
    Promise.resolve().then(() => this.fetchObjects({ ra: this.cone.ra, dec: this.cone.dec, radius: this.cone.radius, mjd: day }, ctl.signal)).then((payload) => {
      if (this._ctl !== ctl || ctl.signal.aborted) return;
      this._ctl = null; this.state.fetchingDay = null;
      const sb = skybotState(payload);
      if (!sb.ok) { this.state.fail = { kind: 'skybot', day, error: sb.error }; return; }
      this.cache.set(this.cone, day, payload);
      this._ingest(payload, day, false);
    }, (err) => {
      if (this._ctl !== ctl || ctl.signal.aborted) return;
      this._ctl = null; this.state.fetchingDay = null;
      this.state.fail = { kind: 'network', day, error: err?.message ? err.message : String(err) };
    });
  }
}
