// Moving-object data: known (SkyBoT), linked candidates, and the on-demand blind search.
import { qs, getJSON } from '../api.js';
import { dirName } from './util.js';

export { dirName };
export const LINKED_MIN_CONFIDENCE = 0.4, LINKED_MAX = 8, CAND_MAX = 12;
const pts = (pos) => (pos || []).filter((q) => isFinite(q.x) && isFinite(q.y) && isFinite(q.mjd)).map((q) => ({ mjd: q.mjd, x: q.x, y: q.y })).sort((a, b) => a.mjd - b.mjd);

export async function loadCoverage(signal) { try { return ((await getJSON('/api/coverage', {}, signal)).fields || []).filter((f) => isFinite(f.ra) && isFinite(f.dec)); } catch (_) { return []; } }
export async function loadKnown(params, signal) {
  return ((await getJSON('/api/movers/known', params, signal)).objects || []).map((o, i) => ({
    key: `k${i}:${o.name}`, kind: 'known', label: o.name || `K${i + 1}`, short: (o.name || `K${i + 1}`).replace(/^\(\d+\)\s*/, ''),
    sub: [o.number ? `asteroid ${o.number}` : 'known solar-system object', o.class].filter(Boolean).join(' · '),
    rate: o.rate_arcsec_h, pa: o.pa_deg, vmag: o.vmag, snr: o.stack?.snr, detected: o.stack ? o.stack.detected : null, pts: pts(o.positions),
  })).filter((m) => m.pts.length).sort((a, b) => (b.detected ? 1 : 0) - (a.detected ? 1 : 0) || (a.vmag || 99) - (b.vmag || 99));
}
export async function loadLinked(params, signal) {
  return ((await getJSON('/api/movers/linked', params, signal)).movers || []).map((o, i) => ({
    key: `m${i}:${o.id}`, kind: 'linked', label: o.id || `M${i + 1}`, short: o.id || `M${i + 1}`, sub: 'mover candidate found in these frames',
    rate: o.rate_arcsec_h, pa: o.pa_deg, confidence: o.confidence, pts: pts(o.positions),
  })).filter((m) => m.pts.length && !(m.confidence < LINKED_MIN_CONFIDENCE)).sort((a, b) => b.confidence - a.confidence).slice(0, LINKED_MAX);
}
export class SearchJob {
  constructor(params, onUpdate) { Object.assign(this, { params, onUpdate, job: null, timer: 0, stopped: false }); }
  async start() {
    try { this.job = (await getJSON('/api/movers/search/start', this.params)).job; this.stopped ? this.cancel() : this._poll(); }
    catch (e) { this.onUpdate({ state: 'error', error: e.message, progress: 0, candidates: [] }); }
  }
  async _poll() {
    if (this.stopped) return;
    try {
      const s = await getJSON('/api/movers/search/status', { job: this.job }); if (this.stopped) return;
      const list = s.candidates || [];
      this.onUpdate({
        state: s.state, progress: s.progress || 0, tried: s.tried, total: s.total, found: list.length,
        candidates: list.map((o, i) => ({ key: `c:${o.id}`, kind: 'candidate', label: o.id || `C${i + 1}`, short: o.id || `C${i + 1}`, sub: 'unknown mover candidate', rate: o.rate_arcsec_h, pa: o.pa_deg, confidence: o.confidence, snr: o.snr, pts: pts(o.positions) })).filter((m) => m.pts.length).sort((a, b) => (b.confidence || 0) - (a.confidence || 0)).slice(0, CAND_MAX),
      });
      if (s.state === 'running') this.timer = setTimeout(() => this._poll(), 1500);
    } catch (e) { if (!this.stopped) this.onUpdate({ state: 'error', error: e.message, progress: 0, candidates: [] }); }
  }
  cancel() { this.stopped = true; clearTimeout(this.timer); if (this.job) fetch(`/api/movers/search/cancel?${qs({ job: this.job })}`).catch(() => {}); }
}
export function positionAt(m, mjd) {
  const p = m.pts; if (!p.length) return null;
  if (mjd <= p[0].mjd) return { x: p[0].x, y: p[0].y };
  const last = p.at(-1); if (mjd >= last.mjd) return { x: last.x, y: last.y };
  let lo = 0, hi = p.length - 1; while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (p[mid].mjd <= mjd) lo = mid; else hi = mid; }
  const t = (mjd - p[lo].mjd) / (p[hi].mjd - p[lo].mjd || 1);
  return { x: p[lo].x + (p[hi].x - p[lo].x) * t, y: p[lo].y + (p[hi].y - p[lo].y) * t };
}
export function pathUntil(m, mjd) {
  const out = m.pts.filter((q) => q.mjd <= mjd + 1e-9), cur = positionAt(m, mjd);
  if (cur && (!out.length || out.at(-1).mjd < mjd)) out.push({ mjd, x: cur.x, y: cur.y });
  return out;
}
