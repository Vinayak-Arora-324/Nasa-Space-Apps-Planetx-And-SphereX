// Patch view: streaming, playback, renderer driving, overlay drawing and pointer interaction.
import { SkyRenderer } from './skygl.js';
import { streamFrames } from '../api.js';
import { makeWcs } from '../wcs.js';
import { loadKnown, loadLinked, positionAt, pathUntil } from './movers.js';
import { computeLimits, findUnexplained } from './analysis.js';
import { buildCard } from './hover.js';
import { clamp } from './util.js';
import { reduceMotion } from './fly.js';

const BASE_FPS = 4, HOLD = 0.6, MAX_ZOOM = 16, ACCENT = '#F2B84B';
const FALLBACK_LIM = { model: { lo: 0, hi: 1 }, raw: { lo: 0, hi: 1 }, trail: { lo: 0, hi: 1 }, leftover: { lo: -1, hi: 1 }, diff: { lo: -1, hi: 1 } };
export const TINTS = [null, [0.55, 0.7, 1], [0.6, 0.85, 1], [0.78, 0.95, 0.85], [1, 0.92, 0.65], [1, 0.72, 0.5], [1, 0.52, 0.45]];
export const MODES = [
  ['video', 'Video', 'Every frame is lined up on the same stars, so the sky plays as one clip. The stars hold still; anything that slides is moving.'],
  ['blink', 'Blink', 'Hard cuts between frames. A moving object jumps while everything else stays put.'],
  ['diff', 'Difference', 'Each frame minus the one before it. Fixed stars cancel to grey; a mover leaves a bright spot where it is and a dark one where it was.'],
  ['trail', 'Trails', 'Frames stacked as they play. Fixed stars stay points; a mover draws a line.'],
];

export class Session {
  constructor(target) { Object.assign(this, { target, frames: [], byId: new Map(), status: 'loading', error: null, failed: 0, progress: null, selected: null, npix: 0, scale: 6.15, t0: performance.now(), ctl: new AbortController(), known: [], linked: [], cands: [], moverNote: '', active: false, limits: null, limitsLocked: false }); }
  get movers() { return [...this.known, ...this.linked, ...this.cands]; }
  abort() { if (this.status === 'loading') this.status = 'cancelled'; this.ctl.abort(); }
}

export class PatchView {
  constructor(canvas, hoverEl, cb) {
    Object.assign(this, { canvas, hoverEl, cb, renderer: null, session: null, rendererError: null, mode: 'video', layer: 'model', speed: 1, playing: !reduceMotion(), pos: 0, zoom: 1, cx: 0, cy: 0, base: 1, rings: false, selectedKey: null, dirty: true, opacity: 0, loopVisit: null, lastIdx: -1, drag: null, outAcc: 0, wcs: null });
    try { this.renderer = new SkyRenderer(canvas); } catch (e) { this.rendererError = e; }
    this._bind();
  }
  begin(target) {
    const s = new Session(target), scale = (s.scale = Math.max(6.15, target.width * 3600 / 1000));
    s.params = { ra: target.ra, dec: target.dec, fov: target.width, scale, detectors: target.band, per_visit: 6, max_frames: 400, model: 'progressive' };
    streamFrames(s.params, {
      signal: s.ctl.signal,
      onStart: (m) => { s.npix = m.npix; s.scale = m.scale_arcsec || scale; s.total = m.selected; s.startMeta = m; this._changed(s); },
      onProgress: (m) => { s.progress = m; this._changed(s); },
      onFrame: (meta, img, _fl, bg, left) => this._addFrame(s, meta, img, bg, left),
      onModel: (meta, bg, left) => this._addModel(s, meta, bg, left), onEnd: () => {},
    }).then(() => { if (s.status === 'loading') s.status = s.frames.length ? 'ready' : 'empty'; s.loadedMs = performance.now() - s.t0; this._finalize(s); this._loadMovers(s); })
      .catch((e) => { if (s.ctl.signal.aborted) { s.status = s.frames.length ? 'ready' : 'cancelled'; return this._finalize(s); } s.error = e.message || String(e); s.status = s.frames.length ? 'ready' : 'error'; this._finalize(s); if (s.frames.length) this._loadMovers(s); });
    return s;
  }
  _addFrame(s, meta, img, bg, left) {
    if (!meta.ok) { s.failed++; return this._changed(s); }
    const m = meta.model || {}, f = { id: meta.id, mjd: meta.mjd, meta, img, bg: bg || null, left: left || null, sources: m.sources || [], psf: m.psf_fwhm_px || 2, noise: m.noise || 0.01, quality: m.quality, unexp: null, modelPending: !!(s.startMeta?.model === 'progressive' && !meta.model) };
    let lo = 0, hi = s.frames.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (s.frames[mid].mjd <= f.mjd) lo = mid + 1; else hi = mid; }
    s.frames.splice(lo, 0, f); s.byId.set(f.id, f);
    let v = 0; s.frames.forEach((x, i) => { if (i && x.mjd - s.frames[i - 1].mjd > 20) v++; x.visit = v; x.idx = i; }); s.visits = v + 1;
    if (s.active) this._push(s, f); this._changed(s);
  }
  _addModel(s, meta, bg, left) {
    const f = s.byId.get(meta.id); if (!f) return; const m = meta.model || {};
    Object.assign(f, { bg, left, sources: m.sources || [], psf: m.psf_fwhm_px || f.psf || 2, noise: m.noise || f.noise || 0.01, quality: m.quality, unexp: null, modelPending: false });
    f.meta.model = m;
    const nBg = s.frames.reduce((n, x) => n + (x.bg ? 1 : 0), 0);
    if (!s.modelLimits && nBg > 0) { s.limits = computeLimits(s.frames); if (nBg >= Math.min(3, s.frames.length)) s.modelLimits = true; }
    if (s.active && this.renderer && this._gridFor === s) this.renderer.setModel(f.id, { background: bg, leftover: left, sources: f.sources, psfFwhmPx: f.psf, noise: f.noise }, { fade: true });
    this.dirty = true; this.cb.onFramesChanged(); this._changed(s);
  }
  rawFrames(s = this.session) { const out = []; if (s) s.frames.forEach((f, i) => { if (f.modelPending) out.push(i + 1); }); return out; }
  _uploadFrame(f) { this.renderer.setFrame(f.id, { img: f.img, background: f.bg || f.img, leftover: f.left || new Float32Array(f.img.length), sources: f.sources, psfFwhmPx: f.psf, noise: f.noise }); }
  _push(s, f) { this._uploadFrame(f); if (!s.limitsLocked && (s.frames.length >= 3 || s.status !== 'loading')) this._lock(s); else if (!s.limits) s.limits = computeLimits(s.frames); this.cb.onFramesChanged(); this.dirty = true; }
  _lock(s) { s.limits = computeLimits(s.frames); s.limitsLocked = !!s.limits && (s.frames.length >= 3 || s.status !== 'loading'); const nBg = s.frames.reduce((n, x) => n + (x.bg ? 1 : 0), 0); s.modelLimits = nBg > 0 && (nBg >= Math.min(3, s.frames.length) || s.status !== 'loading'); }
  _finalize(s) { if (s.active && s.frames.length) { this._lock(s); this.cb.onFramesChanged(); } this._changed(s); }
  _changed(s) { this.cb.onUpdate(s); this.dirty = true; }
  async _loadMovers(s) {
    const { ra, dec, fov, scale, detectors } = s.params, p = { ra, dec, fov, scale, detectors, per_visit: 6, max_frames: 400 };
    const [k, l] = await Promise.allSettled([loadKnown(p, s.ctl.signal), loadLinked(p, s.ctl.signal)]);
    if (k.status === 'fulfilled') s.known = k.value; if (l.status === 'fulfilled') s.linked = l.value;
    s.moverNote = k.status === 'rejected' && l.status === 'rejected' ? 'Moving-object lookup is unavailable right now.' : '';
    s.moversLoaded = true; this.cb.onMovers?.(s); this.dirty = true;
  }
  _initGrid(s) { this.renderer.setGrid(s.npix); this._gridFor = s; this.wcs = makeWcs(s.target.ra, s.target.dec, s.scale, s.npix); }
  activate(s) {
    const r = this.renderer;
    if (this.session && this.session !== s) { this.session.active = false; if (r) for (const f of this.session.frames) r.dropFrame(f.id); }
    this.session = s; s.active = true; if (!r) return;
    if (s.npix) this._initGrid(s); for (const f of s.frames) this._uploadFrame(f); if (s.frames.length) this._lock(s);
    this.pos = 0; this.lastIdx = -1; this.playing = !reduceMotion(); this.loopVisit = null; this.zoom = 1; this._fit();
    this.cb.onFramesChanged(); this.cb.onUpdate(s); this.dirty = true;
  }
  ensureGrid() { const s = this.session; if (!s || !this.renderer || !s.npix || this._gridFor === s) return; this._initGrid(s); this._fit(); for (const f of s.frames) this._push(s, f); }
  deactivate() { const s = this.session; if (s) { s.active = false; if (this.renderer) for (const f of s.frames) this.renderer.dropFrame(f.id); } this.session = this._gridFor = this.wcs = null; this.hideHover(); this.dirty = true; }
  resize() { if (this.renderer) { this.renderer.resize(); this._fit(); } this.dirty = true; }
  _fit() { const s = this.session; if (!s || !this.renderer || !s.npix) return; this.base = Math.max((this.canvas.clientWidth || 1) / s.npix, (this.canvas.clientHeight || 1) / s.npix); if (this.zoom <= 1.0001) { this.zoom = 1; this.cx = this.cy = (s.npix - 1) / 2; } this._applyView(); }
  _applyView() {
    const s = this.session, r = this.renderer; if (!s || !r) return;
    const n = s.npix, ppd = this.base * this.zoom, hw = (this.canvas.clientWidth || 1) / 2 / ppd, hh = (this.canvas.clientHeight || 1) / 2 / ppd, c = (n - 1) / 2;
    this.cx = hw >= c + 0.5 ? c : clamp(this.cx, hw - 0.5, n - 0.5 - hw); this.cy = hh >= c + 0.5 ? c : clamp(this.cy, hh - 0.5, n - 0.5 - hh);
    r.setView({ cx: this.cx, cy: this.cy, pxPerData: ppd }); this.dirty = true;
  }
  toScreen(x, y) { return this.renderer.toScreen(x, y); }
  fieldDeg() { const s = this.session; return s?.npix && this.base ? Math.max(this.canvas.clientWidth || 1, this.canvas.clientHeight || 1) / (this.base * this.zoom) * (s.scale / 3600) : null; }
  get frames() { return this.session ? this.session.frames : []; }
  get n() { return this.frames.length; }
  bounds() {
    const F = this.frames, n = F.length; if (this.loopVisit === null || !n) return [0, Math.max(0, n - 1)];
    let lo = -1, hi = -1; for (let i = 0; i < n; i++) if (F[i].visit === this.loopVisit) { if (lo < 0) lo = i; hi = i; }
    return lo < 0 ? [0, n - 1] : [lo, hi];
  }
  setLoopVisit(v) { this.loopVisit = v; const [lo, hi] = this.bounds(); if (this.pos < lo || this.pos > hi) this.pos = lo; this.dirty = true; }
  setPlaying(v) { const [lo, hi] = this.bounds(); this.playing = v && hi > lo; this.dirty = true; }
  seek(i) { this.pos = clamp(i, 0, Math.max(0, this.n - 1)); this.playing = false; this.dirty = true; const [lo, hi] = this.bounds(); if (this.loopVisit !== null && (this.pos < lo - 1e-9 || this.pos > hi + 1e-9)) this.loopVisit = null; }
  _state() {
    if (!this.n) return null;
    const [lo, hi] = this.bounds(), p = clamp(this.pos, lo, hi), a = Math.floor(p), b = this.mode === 'video' && a < this.n - 1 ? a + 1 : null, t = b !== null ? p - a : 0, F = this.frames;
    return { a, b, t, p, mjd: F[a].mjd + (b !== null ? t * (F[b].mjd - F[a].mjd) : 0), nearest: this.mode === 'video' ? Math.round(p) : a };
  }
  get current() { const st = this._state(); return st ? this.frames[st.nearest] : null; }

  frame(dt, ctx, _dpr, uiVisible) {
    const s = this.session, r = this.renderer; if (!s || !r || !s.npix) return;
    this.ensureGrid(); const [lo, hi] = this.bounds();
    if (this.playing && hi > lo) { if (this.pos < lo || this.pos > hi + HOLD) this.pos = lo; this.pos += dt * BASE_FPS * this.speed; const cycle = hi - lo + HOLD; if (this.pos >= lo + cycle) this.pos -= cycle; this.dirty = true; }
    const st = this._state(); if (!st) return;
    if (st.nearest !== this.lastIdx) { this.lastIdx = st.nearest; this.cb.onFrameIndex(st.nearest, st, this.frames[st.nearest]); }
    if (r.fading) this.dirty = true;
    if (this.dirty && this.opacity > 0) {
      const F = this.frames, lim = s.limits || FALLBACK_LIM, key = this.mode === 'diff' ? 'diff' : this.layer, aId = F[st.a].id;
      r.render({ a: aId, b: st.b !== null ? F[st.b].id : null, t: st.t, mode: this.mode, layer: this.layer, lim: lim[key] || lim.model, stretch: key === 'leftover' || key === 'diff' ? 'linear' : 'asinh', tint: TINTS[s.target.band] || [1, 1, 1], trail: this.mode === 'trail' ? F.slice(lo, st.a + 1).map((f) => f.id) : null, prev: st.a > lo ? F[st.a - 1].id : aId });
      this.dirty = false;
    }
    if (this.opacity > 0.5) this._drawOverlay(ctx, st, uiVisible);
  }
  visibleMovers() { return this.session ? this.session.movers.filter((m) => this.rings || m.kind === 'candidate' || m.key === this.selectedKey) : []; }
  _unexplained(f) { return f.unexp || (f.unexp = this.layer === 'raw' || !f.left ? [] : findUnexplained(f.left, this.session.npix, f.noise, f.psf, f.sources)); }
  _drawOverlay(ctx, st, uiVisible) {
    const r = this.renderer, items = [], placed = []; ctx.save(); ctx.font = '500 11px "IBM Plex Mono", ui-monospace, monospace';
    for (const m of this.visibleMovers()) { const p = positionAt(m, st.mjd); if (p) items.push({ m, sel: m.key === this.selectedKey, q: r.toScreen(p.x, p.y) }); }
    for (const { m, sel, q } of items) {
      if (this.mode === 'trail') { const path = pathUntil(m, st.mjd); if (path.length > 1) { ctx.strokeStyle = 'rgba(242,184,75,0.65)'; ctx.setLineDash([]); ctx.lineWidth = 1; ctx.beginPath(); path.forEach((pt, i) => { const z = r.toScreen(pt.x, pt.y); i ? ctx.lineTo(z.x, z.y) : ctx.moveTo(z.x, z.y); }); ctx.stroke(); } }
      ctx.strokeStyle = ACCENT; ctx.lineWidth = sel ? 3 : 1.5; ctx.setLineDash(m.kind === 'candidate' ? [4, 4] : []); ctx.beginPath(); ctx.arc(q.x, q.y, 20, 0, Math.PI * 2); ctx.stroke();
    }
    ctx.setLineDash([]); ctx.fillStyle = ACCENT; ctx.shadowColor = 'rgba(5,7,11,.9)'; ctx.shadowBlur = 4;
    items.forEach(({ m, q }, i) => {
      const tw = ctx.measureText(m.short).width, cands = [[q.x + 16, q.y - 16], [q.x - 16 - tw, q.y + 24], [q.x - 16 - tw, q.y - 16], [q.x + 16, q.y + 24], [q.x - tw / 2, q.y - 25], [q.x - tw / 2, q.y + 32]];
      let best = cands[0], bestScore = Infinity;
      for (let k = 0; k < cands.length; k++) {
        const [lx, ly] = cands[k], x0 = lx - 2, y0 = ly - 12, x1 = lx + tw + 2, y1 = ly + 2; let score = k * 0.01;
        for (const b of placed) if (x0 < b[2] && x1 > b[0] && y0 < b[3] && y1 > b[1]) score += 100;
        for (let j = 0; j < items.length; j++) if (j !== i) { const o = items[j].q; if (Math.hypot(Math.max(x0 - o.x, 0, o.x - x1), Math.max(y0 - o.y, 0, o.y - y1)) < 22) score += 10; }
        if (score < bestScore) { bestScore = score; best = cands[k]; } if (score < 1) break;
      }
      ctx.fillText(m.short, best[0], best[1]); placed.push([best[0] - 2, best[1] - 12, best[0] + tw + 2, best[1] + 2]);
    });
    ctx.shadowBlur = 0;
    if (uiVisible && this.layer !== 'raw' && this.mode !== 'diff' && this.frames[st.nearest]) {
      ctx.strokeStyle = 'rgba(233,230,223,0.75)'; ctx.lineWidth = 1.25; ctx.setLineDash([1.5, 3.5]); ctx.lineCap = 'round';
      for (const u of this._unexplained(this.frames[st.nearest])) { const q = r.toScreen(u.x, u.y); ctx.beginPath(); ctx.arc(q.x, q.y, 11, 0, Math.PI * 2); ctx.stroke(); }
    }
    ctx.restore();
  }
  _bind() {
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => { if (!this.session?.npix) return; c.setPointerCapture(e.pointerId); this.drag = { x: e.clientX, y: e.clientY, cx: this.cx, cy: this.cy, moved: false, allowed: this.cb.clickAllowed() }; this.hideHover(); });
    c.addEventListener('pointermove', (e) => { const d = this.drag; if (!d) return this._hover(e); const dx = e.clientX - d.x, dy = e.clientY - d.y; if (!d.moved && Math.hypot(dx, dy) > 6) d.moved = true; if (d.moved) { const ppd = this.base * this.zoom; this.cx = d.cx - dx / ppd; this.cy = d.cy - dy / ppd; this._applyView(); } });
    const up = (e) => { const d = this.drag; this.drag = null; if (d && e.type !== 'pointercancel' && !d.moved && d.allowed) this._click(e); };
    c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up); c.addEventListener('pointerleave', () => { this.hideHover(); this.cb.onCursor(null); });
    c.addEventListener('wheel', (e) => {
      if (!this.session?.npix) return; e.preventDefault(); const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
      if (dy > 0 && this.zoom <= 1.0001) { if ((this.outAcc += dy) > 90) { this.outAcc = 0; this.cb.onLeave(); } return; }
      this.outAcc = 0; const rect = c.getBoundingClientRect(), sx = e.clientX - rect.left, sy = e.clientY - rect.top, d0 = this.renderer.toData(sx, sy);
      this.zoom = clamp(this.zoom * Math.exp(-dy * 0.0015), 1, MAX_ZOOM); const ppd = this.base * this.zoom;
      this.cx = d0.x - (sx - rect.width / 2) / ppd; this.cy = d0.y - (sy - rect.height / 2) / ppd; this._applyView(); this.hideHover();
    }, { passive: false });
  }
  _rel(e) { const r = this.canvas.getBoundingClientRect(); return { sx: e.clientX - r.left, sy: e.clientY - r.top }; }
  _moversAt(sx, sy, rad, all = false, st = this._state()) {
    if (!st || !this.session) return []; const out = [];
    for (const m of all ? this.session.movers : this.visibleMovers()) { const p = positionAt(m, st.mjd); if (p) { const q = this.renderer.toScreen(p.x, p.y), d = Math.hypot(q.x - sx, q.y - sy); if (d <= rad) out.push({ m, d }); } }
    return out.sort((a, b) => a.d - b.d).map((o) => o.m);
  }
  _click(e) {
    const { sx, sy } = this._rel(e), hit = this._moversAt(sx, sy, 24)[0]; if (hit) return this.cb.onPickMover(hit.key);
    if (this.wcs) { const d = this.renderer.toData(sx, sy), sky = this.wcs.toSky(d.x, d.y); this.cb.onRecentre(sky.ra, sky.dec); }
  }
  _hover(e) {
    const s = this.session, r = this.renderer; if (!s || !r || !this.wcs) return;
    const { sx, sy } = this._rel(e), d = r.toData(sx, sy); this.cb.onCursor(this.wcs.toSky(d.x, d.y));
    const st = this._state(); if (!st) return;
    const f = this.frames[st.nearest], movers = this._moversAt(sx, sy, 16, true, st);
    let srcs = []; try { srcs = r.sourceAt(sx, sy, f.id, 10) || []; } catch (_) { /* noop */ }
    if (s.target.named) { const c0 = (s.npix - 1) / 2, near = f.sources.filter((q) => !q.cat && Math.hypot(q.x - c0, q.y - c0) < 3.5).sort((p, q) => q.flux - p.flux)[0]; if (near) srcs = srcs.map((q) => (q === near ? { ...q, cat: { catalog: 'SIMBAD', id: s.target.named.name, parallax_mas: s.target.named.plx } } : q)); }
    if (movers.length) srcs = srcs.filter((q) => !movers.some((m) => { const p = positionAt(m, st.mjd); return p && Math.hypot(p.x - q.x, p.y - q.y) < 3; }));
    let node = movers.length || srcs.length ? buildCard(srcs, movers, s.scale) : null;
    if (!node && this.layer !== 'raw' && this.mode !== 'diff' && this.cb.uiVisible() && this._unexplained(f).some((q) => { const p = r.toScreen(q.x, q.y); return Math.hypot(p.x - sx, p.y - sy) < 16; })) { node = document.createElement('div'); node.textContent = 'Possible faint object — try Advanced options'; }
    if (!node) return this.hideHover();
    const h = this.hoverEl; h.replaceChildren(node); h.hidden = false;
    h.style.left = `${Math.round(sx + 16 + h.offsetWidth > this.canvas.clientWidth ? sx - 16 - h.offsetWidth : sx + 16)}px`;
    h.style.top = `${Math.round(clamp(sy - h.offsetHeight / 2, 8, this.canvas.clientHeight - h.offsetHeight - 8))}px`;
  }
  hideHover() { if (this.hoverEl) this.hoverEl.hidden = true; }
  setOpacity(v) { this.opacity = v; this.canvas.style.opacity = String(v); if (v <= 0.001) this.hideHover(); this.dirty = true; }
}
