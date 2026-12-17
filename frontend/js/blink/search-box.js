// The sky page's object search (docs/object-framework.md section 23): what the box shows while a name is typed.
// Two sources answer: /api/search (the bundled catalogues and the solar-system ephemeris, at once) and, after a
// pause in typing, /api/search/remote (Sesame for the exact name, SsODNet for asteroids and comets). The local
// rows show first; the remote ones join them when they come, without duplicating an object already listed.
// No DOM here: app.js renders `state` and calls `pick`; the tests drive it with fake fetchers and timers.

export const LOCAL_DELAY_MS = 120;     // a pause this long in typing asks the local index
export const REMOTE_DELAY_MS = 450;    // and this long asks Sesame and SsODNet
export const REMOTE_MIN_CHARS = 3;     // shorter names are not sent to Sesame (they rarely name one object)
export const MAX_ROWS = 10;

const KIND_LABEL = {
  sun: 'Star', planet: 'Planet', moon: 'Moon', dwarf_planet: 'Dwarf planet', asteroid: 'Asteroid', comet: 'Comet',
  star: 'Star', nebula: 'Nebula', cluster: 'Star cluster', galaxy: 'Galaxy', black_hole: 'Black hole',
  exoplanet: 'Exoplanet', object: 'Object',
};
export const kindLabel = (k) => KIND_LABEL[k] || 'Object';

const LY_PER_PC = 3.261563777, AU_PER_PC = 206264.806;
const sig = (v, n) => Number(v.toPrecision(n)).toLocaleString('en-US');
/** "1.52 AU", "8.6 ly", "1,340 ly", "2.54 million ly", "1.2 billion ly"; '' when unknown. */
export function fmtDistance(pc) {
  if (!(pc > 0) || !Number.isFinite(pc)) return '';
  const au = pc * AU_PER_PC;
  if (au < 2000) return `${au < 10 ? au.toFixed(2) : sig(au, 3)} AU`;
  const ly = pc * LY_PER_PC;
  if (ly < 10) return `${ly.toFixed(1)} ly`;
  if (ly < 1e6) return `${sig(ly, 3)} ly`;
  if (ly < 1e9) return `${sig(ly / 1e6, 3)} million ly`;
  return `${sig(ly / 1e9, 3)} billion ly`;
}

/** The second line of a row: "Nebula · 1,270 ly · M 42". */
export function resultSub(r) {
  const parts = [r.kind === 'sun' ? 'Our star' : kindLabel(r.kind), fmtDistance(r.dist_pc)];
  if (r.matched && r.matched !== r.name) parts.push(r.matched);
  return parts.filter(Boolean).join(' · ');
}

/**
 * Local rows first, then the remote rows that are not already listed. A remote row for an object already listed
 * (the same id) adds nothing, except a Sesame row whose name was the one typed: it moves its object to the top,
 * because the exact name SIMBAD knows beats a partial match in the catalogues.
 */
export function mergeResults(local, remote, q = '') {
  const out = [...(local || [])], ids = new Set(out.map((r) => r.id));
  const nq = normName(q);
  for (const r of remote || []) {
    if (ids.has(r.id)) {
      const i = out.findIndex((x) => x.id === r.id);
      if (i > 0 && r.source && r.source.endsWith('sesame')) { const [x] = out.splice(i, 1); out.unshift({ ...x, ...(r.matched ? { matched: r.matched } : {}) }); }
      continue;
    }
    ids.add(r.id);
    // a Sesame hit that is the exact name typed leads; asteroids and comets follow the catalogue rows
    if (r.source && r.source.includes('sesame') && nq && (normName(r.name) === nq || normName(r.matched || '') === nq)) out.unshift(r);
    else out.push(r);
  }
  return out.slice(0, MAX_ROWS);
}
export const normName = (s) => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9α-ω]+/g, '');

/**
 * The state machine behind the box. setQuery() on every keystroke; `onChange(state)` after every change.
 * state: { q, local: [], remote: [], rows: [], localBusy, remote: 'idle' | 'waiting' | 'loading' | 'done' | 'error', error }.
 * A newer query aborts the older requests, and an answer for an older query is never shown.
 */
export class SearchController {
  // the timers are wrapped: the browser's setTimeout throws "Illegal invocation" when called as a method of another object
  constructor({ fetchLocal, fetchRemote, onChange = () => {}, setTimer = (f, ms) => setTimeout(f, ms), clearTimer = (t) => clearTimeout(t),
    localDelay = LOCAL_DELAY_MS, remoteDelay = REMOTE_DELAY_MS, remoteMinChars = REMOTE_MIN_CHARS }) {
    Object.assign(this, { fetchLocal, fetchRemote, onChange, setTimer, clearTimer, localDelay, remoteDelay, remoteMinChars });
    this.state = { q: '', local: [], remoteRows: [], rows: [], localBusy: false, remote: 'idle', error: '' };
    this._tLocal = null; this._tRemote = null; this._acLocal = null; this._acRemote = null; this._seq = 0;
  }
  _emit() { this.state.rows = mergeResults(this.state.local, this.state.remoteRows, this.state.q); this.onChange(this.state); }
  _cancel() {
    if (this._tLocal) this.clearTimer(this._tLocal);
    if (this._tRemote) this.clearTimer(this._tRemote);
    this._tLocal = this._tRemote = null;
    for (const ac of [this._acLocal, this._acRemote]) if (ac) ac.abort();
    this._acLocal = this._acRemote = null;
  }
  setQuery(raw) {
    const q = String(raw || '').trim();
    if (q === this.state.q) return;
    this._cancel();
    const seq = ++this._seq;
    const wantRemote = q.length >= this.remoteMinChars;
    // keep the rows of the previous query on screen while the new ones come, unless the box was cleared
    this.state = { ...this.state, q, localBusy: !!q, remote: wantRemote ? 'waiting' : 'idle', error: '',
      ...(q ? {} : { local: [], remoteRows: [] }), ...(wantRemote ? {} : { remoteRows: [] }) };
    this._emit();
    if (!q) return;
    this._tLocal = this.setTimer(() => this._runLocal(q, seq), this.localDelay);
    if (wantRemote) this._tRemote = this.setTimer(() => this._runRemote(q, seq), this.remoteDelay);
  }
  async _runLocal(q, seq) {
    this._tLocal = null;
    const ac = this._acLocal = new AbortController();
    try {
      const j = await this.fetchLocal(q, ac.signal);
      if (seq !== this._seq) return;
      this.state.local = (j && j.results) || [];
      // remote rows of an older query no longer fit this one
      if (this.state.remote !== 'done') this.state.remoteRows = [];
    } catch (e) {
      if (seq !== this._seq || (e && e.name === 'AbortError')) return;
      this.state.local = [];
    }
    this.state.localBusy = false;
    this._emit();
  }
  async _runRemote(q, seq) {
    this._tRemote = null;
    const ac = this._acRemote = new AbortController();
    this.state.remote = 'loading'; this._emit();
    try {
      const j = await this.fetchRemote(q, ac.signal);
      if (seq !== this._seq) return;
      this.state.remoteRows = (j && j.results) || [];
      const errs = j && j.errors ? Object.keys(j.errors) : [];
      this.state.remote = errs.length && !this.state.remoteRows.length ? 'error' : 'done';
      this.state.error = errs.length ? `${errs.map((k) => (k === 'sesame' ? 'SIMBAD' : 'the minor-planet list')).join(' and ')} did not answer` : '';
    } catch (e) {
      if (seq !== this._seq || (e && e.name === 'AbortError')) return;
      this.state.remote = 'error'; this.state.error = 'the online lookup did not answer';
    }
    this._emit();
  }
  /** Settled: nothing more is coming for this query. */
  get settled() { return !this.state.localBusy && this.state.remote !== 'waiting' && this.state.remote !== 'loading'; }
  clear() { this._cancel(); this._seq++; this.state = { q: '', local: [], remoteRows: [], rows: [], localBusy: false, remote: 'idle', error: '' }; this.onChange(this.state); }
}

/** The 3D page's URL parameters for a picked row: the ids it tries to select (section 23.5). */
export function selectParams(r) {
  return (r && Array.isArray(r.select) ? r.select : []).filter((s) => typeof s === 'string' && s).slice(0, 8);
}
