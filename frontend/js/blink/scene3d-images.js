// HiPS real-image loader and resident tile budget manager (pure: fetch/clock/decode/upload injected).
import { imageTiles, tilePxRad } from './hips-tiles.js';

export const TILE_PX = 512, TILE_BYTES = Math.floor(TILE_PX * TILE_PX * 4 * 4 / 3), MiB = 1024 * 1024;
export const IMG_PHONE = { phone: true, T: 256, budgetBytes: 24 * MiB, maxImages: 4 };
export const IMG_DESKTOP = { phone: false, T: 512, budgetBytes: 96 * MiB, maxImages: 12 };
export const MAX_IN_FLIGHT = 4, FADE_MS = 400, RETRY_MS = 60000, RETRY_MAX = 3, GRACE_MS = 30000, MIN_PX = 24;
export const HIPS_BASE = '/api/hips/dss2-color';
const ARCSEC_PER_RAD = 180 / Math.PI * 3600;

export const imagesOffFromSearch = (s) => { try { return new URLSearchParams(s || '').get('images') === '0'; } catch { return false; } };
export function deviceClass(env = {}) {
  const phone = (Number.isFinite(env.innerWidth) && env.innerWidth <= 768) || (Number.isFinite(env.deviceMemory) && env.deviceMemory < 4);
  return { ...(phone ? IMG_PHONE : IMG_DESKTOP) };
}
export const tileUrl = (k, n, base = HIPS_BASE) => `${base}/Norder${k}/Dir${10000 * Math.floor(n / 10000)}/Npix${n}.jpg`;

export function imagePlan(rec, opts) {
  const p = imageTiles(rec, opts);
  if (!p || p.paDeg != null || p.minorArcmin == null) return p;
  return imageTiles({ ...rec, size: { ...rec.size, angular: { ...rec.size?.angular, minor: null } } }, opts);
}

export function createImageManager({ fetch: fetchFn, now = () => Date.now(), decode, upload, release = () => {}, env = {}, search = '', base = HIPS_BASE, tilesOf = imagePlan } = {}) {
  const enabled = !imagesOffFromSearch(search) && typeof fetchFn === 'function';
  const device = deviceClass(env), ents = new Map(), plans = new Map();
  let admitted = [], inFlight = 0, requests = 0, uploads = 0;

  const bytesOf = (e) => { let n = 0; for (const t of e.tiles.values()) if (t.tex) n++; return n * TILE_BYTES; };
  const ready = (e) => { for (const t of e.tiles.values()) if (t.state !== 'ready') return false; return e.tiles.size > 0; };

  function drop(e) {
    for (const t of e.tiles.values()) {
      if (t.tex) { try { release(t.tex); } catch (_) {} t.tex = null; }
      if (t.bitmap) { t.bitmap.close?.(); t.bitmap = null; }
      t.gone = true;
    }
    ents.delete(e.id);
  }
  function planFor(w) {
    if (!plans.has(w.id)) plans.set(w.id, tilesOf(w.rec, { T: device.T }));
    const p = plans.get(w.id);
    return p?.tiles.length ? p : null;
  }
  function entryFor(w, plan) {
    let e = ents.get(w.id);
    if (e) return e;
    e = { id: w.id, plan, tiles: new Map(), lastSeen: now(), readyAt: null, alpha: 0, drawnAt: -Infinity };
    for (const n of plan.tiles) e.tiles.set(n, { n, state: 'idle', attempts: 0, retryAt: 0, bitmap: null, tex: null, host: null, fetched: null, gone: false });
    ents.set(w.id, e);
    return e;
  }

  function start(e, t) {
    const url = tileUrl(e.plan.k, t.n, base), t0 = now();
    t.state = 'loading'; t.attempts++; inFlight++; requests++;
    const fail = () => { if (!t.gone) { t.state = t.attempts > RETRY_MAX ? 'dead' : 'failed'; t.retryAt = now() + RETRY_MS; } };
    return Promise.resolve().then(() => fetchFn(url)).then((r) => {
      if (!r || r.status !== 200) throw new Error('tile ' + (r ? r.status : 'none'));
      t.host = r.headers?.get?.('X-Hips-Host') ?? null;
      t.fetched = r.headers?.get?.('X-Hips-Fetched') ?? null;
      return r.blob();
    }).then((blob) => decode(blob)).then((bm) => {
      if (t.gone) { bm?.close?.(); return; }
      t.bitmap = bm; t.state = 'decoded'; t.t0 = t0;
    }).catch(fail).finally(() => { inFlight--; });
  }

  function frame(wanted) {
    if (!enabled) return;
    const t = now();
    for (const e of ents.values()) e.alpha = 0;
    const list = [...wanted].filter((w) => w?.rec && w.px >= MIN_PX).sort((a, b) => b.px - a.px);
    admitted = [];
    for (let bytes = 0, i = 0; i < list.length && admitted.length < device.maxImages; i++) {
      const w = list[i], plan = planFor(w);
      if (!plan) continue;
      const need = plan.tiles.length * TILE_BYTES;
      if (bytes + need > device.budgetBytes && admitted.length) continue;
      const e = entryFor(w, plan);
      bytes += need; admitted.push(e.id); e.lastSeen = t;
    }
    const keep = new Set(admitted);
    for (const id of admitted) {
      const e = ents.get(id);
      let up = null;
      for (const tl of e.tiles.values()) if (tl.state === 'decoded') { up = tl; break; }
      if (!up) continue;
      let h = null;
      try { h = upload(up.bitmap); } catch (_) { h = null; }
      up.bitmap?.close?.(); up.bitmap = null; uploads++;
      if (h) { up.tex = h; up.state = 'ready'; if (e.readyAt == null && ready(e)) e.readyAt = t; }
      else { up.state = up.attempts > RETRY_MAX ? 'dead' : 'failed'; up.retryAt = t + RETRY_MS; }
      break;
    }
    let total = 0; for (const e of ents.values()) total += bytesOf(e);
    while (total > device.budgetBytes || ents.size > device.maxImages) {
      let v = null;
      for (const e of ents.values()) if (!keep.has(e.id) && t - Math.max(e.lastSeen, e.drawnAt) >= GRACE_MS && (!v || Math.max(e.lastSeen, e.drawnAt) < Math.max(v.lastSeen, v.drawnAt))) v = e;
      if (!v) break;
      total -= bytesOf(v); drop(v);
    }
    for (const id of admitted) for (const tl of ents.get(id).tiles.values()) {
      if (inFlight >= MAX_IN_FLIGHT) return;
      if (tl.state === 'idle' || (tl.state === 'failed' && t >= tl.retryAt)) start(ents.get(id), tl);
    }
  }

  function draw(id, geoAlpha) {
    const e = ents.get(id), t = now();
    if (!enabled || !e || e.readyAt == null || !(geoAlpha > 0)) return 0;
    e.alpha = geoAlpha * Math.min(1, Math.max(0, (t - e.readyAt) / FADE_MS));
    if (e.alpha > 0) e.drawnAt = t;
    return e.alpha;
  }
  function tilesReady(id) {
    const e = ents.get(id);
    return e && ready(e) ? e.plan.tiles.map((n) => ({ n, tex: e.tiles.get(n).tex })) : null;
  }
  function imageInfo(id) {
    const e = ents.get(id);
    if (!e || !ready(e)) return null;
    const count = new Map(); let fetched = null, sawCache = false, sawAny = false, host = null, best = 0;
    for (const t of e.tiles.values()) {
      if (t.host) { sawAny = true; if (t.host === 'cache') sawCache = true; else count.set(t.host, (count.get(t.host) || 0) + 1); }
      if (t.fetched && (fetched == null || t.fetched > fetched)) fetched = t.fetched;
    }
    for (const [h, n] of count) if (n > best) { host = h; best = n; }
    if (host == null && sawAny && sawCache) host = 'cache';
    return { order: e.plan.k, tiles: e.plan.tiles.length, pxArcsec: tilePxRad(e.plan.k) * ARCSEC_PER_RAD, host, fetched, alpha: e.alpha };
  }
  const imagesDrawn = () => [...ents.values()].filter((e) => e.alpha > 0).map((e) => e.id);
  const reset = () => { for (const e of [...ents.values()]) { for (const t of e.tiles.values()) t.tex = null; drop(e); } admitted = []; };
  const stats = () => ({ images: ents.size, bytes: [...ents.values()].reduce((s, e) => s + bytesOf(e), 0), inFlight, requests, uploads });
  return { enabled, device, frame, draw, tilesReady, imageInfo, imagesDrawn, stats, reset, has: (id) => ents.has(id), entry: (id) => ents.get(id) };
}
