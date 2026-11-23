// The real-image loader and resident set of the 3D view (docs/object-framework.md sections 22.8 to 22.10, slice I3). No WebGL and no DOM here: every
// side effect is injected (fetch, clock, decoder, uploader), so the whole policy runs in node. scene3d.js owns the drawing; hips-tiles.js owns the maths.
//
// WHAT IT DOES
//   Each frame scene3d.js hands it the images it WANTS (eligible objects on screen, >= 24 px semi-major, with their on-screen size). The manager ranks them by size,
//   keeps the top `maxImages` that fit the texture budget, fetches their HiPS tiles from our own proxy (/api/hips/dss2-color/...), decodes them off the main thread,
//   uploads them (one texImage2D a frame) and fades an image in over 400 ms once ALL its tiles are uploaded (no patchwork). A failed or 204 tile leaves the
//   procedural look and is tried again after 60 s, at most 3 more times per tile for the session. Images nobody wants are dropped, least recently seen first, once the
//   budget (or the image count) is exceeded and they have been unseen for 30 s.
//
// DEVICE CLASS (section 22.10)
//   phone    window.innerWidth <= 768 css px, or navigator.deviceMemory < 4:  T = 256, 24 MiB, 4 images
//   desktop  otherwise:                                                        T = 512, 96 MiB, 12 images
//   T picks the HiPS ORDER (imageTiles({ T })): at T = 256 one order lower, so about a quarter of the tiles. A HiPS tile is always 512 x 512 pixels, and on a phone
//   it is KEPT at 512 (no downsampling on upload): the budget counts every tile at 512 x 512 x 4 x 4/3 = 1,398,101 bytes (RGBA8 with a full mip chain), phone or not.
//   So 24 MiB holds 18 tiles on a phone and 96 MiB holds 72 on a desktop.
//
// API (createImageManager(opts) -> manager)
//   imagePlan(rec, { T }) is the default tilesOf: imageTiles, with a circle of the major axis for a record without a position angle.
//   opts: fetch(url) -> Promise<Response-like { status, headers.get(name), blob() }>   now() -> ms   decode(blob) -> Promise<bitmap>   upload(bitmap) -> handle | null
//         release(handle)   env { innerWidth, deviceMemory }   search (location.search)   base (default '/api/hips/dss2-color')   tilesOf(rec, { T }) -> { k, tiles, ... } | null
//   manager.enabled            false with ?images=0 (and then nothing below does anything: no request, no upload)
//   manager.device             { phone, T, budgetBytes, maxImages }
//   manager.frame(wanted)      once a frame, before drawing. wanted: [{ id, rec, px }]  (px: the on-screen semi-major axis). Starts requests, makes at most one upload, evicts.
//   manager.draw(id, geoAlpha) -> alpha     the renderer calls it when it is about to draw an image: geoAlpha is the geometric alpha (imageAlpha); the result is geoAlpha
//                              times the fade-in, 0 until every tile is uploaded. Records it as the image's drawn alpha and as its last draw.
//   manager.tilesReady(id) -> [{ n, tex }] | null   the uploaded tiles, in plan order, once ALL are uploaded
//   manager.imageInfo(id) -> { order, tiles, pxArcsec, host, fetched, alpha } | null     null until all tiles are uploaded. pxArcsec: one tile pixel at that order in
//        arcsec (tilePxRad). host: the X-Hips-Host that answered most often (ties: first seen); 'cache' and missing values count as unknown, so a real host name wins
//        over them; if every tile came from the disk cache without a recorded host it is 'cache', and null when no header was seen. fetched: the LATEST X-Hips-Fetched
//        (YYYY-MM-DD) of its tiles, null if none. alpha: what the last draw() returned this frame (0 when it was not drawn).
//   manager.imagesDrawn() -> ids whose drawn alpha this frame is > 0
//   manager.stats()            { images, bytes, inFlight, requests, uploads }   for the checks
//   manager.reset()            the GL context was lost: forget every texture (not the retry counts) and start again
//
// The images are fetched with `fetch(url)` of a relative URL like the rest of the page's /api calls; the proxy answers 200 with a JPEG (headers X-Hips-Host and
// X-Hips-Fetched), or 204 with X-Upstream: unavailable.
import { imageTiles, tilePxRad } from './hips-tiles.js';

export const TILE_PX = 512;
export const TILE_BYTES = Math.floor(TILE_PX * TILE_PX * 4 * 4 / 3);
export const MiB = 1024 * 1024;
export const IMG_PHONE = { phone: true, T: 256, budgetBytes: 24 * MiB, maxImages: 4 };
export const IMG_DESKTOP = { phone: false, T: 512, budgetBytes: 96 * MiB, maxImages: 12 };
export const MAX_IN_FLIGHT = 4, FADE_MS = 400, RETRY_MS = 60000, RETRY_MAX = 3, GRACE_MS = 30000, MIN_PX = 24;
export const HIPS_BASE = '/api/hips/dss2-color';
const ARCSEC_PER_RAD = 180 / Math.PI * 3600;

/** `?images=0` turns every image off (section 22.10); `search` is location.search. */
export const imagesOffFromSearch = (search) => { try { return new URLSearchParams(search || '').get('images') === '0'; } catch { return false; } };
/** The device class of section 22.10. */
export function deviceClass(env = {}) {
  const phone = (Number.isFinite(env.innerWidth) && env.innerWidth <= 768) || (Number.isFinite(env.deviceMemory) && env.deviceMemory < 4);
  return phone ? { ...IMG_PHONE } : { ...IMG_DESKTOP };
}
/** The proxy URL of tile n at order k: Dir is 10000 * floor(n / 10000). */
export const tileUrl = (k, n, base = HIPS_BASE) => `${base}/Norder${k}/Dir${10000 * Math.floor(n / 10000)}/Npix${n}.jpg`;

/**
 * imageTiles for a record, but a record without a position angle is clipped by a CIRCLE of the major axis (section 22.9.2), so its tiles are those of that circle (the
 * minor axis dropped): { k, tiles, majorArcmin, minorArcmin (null: a circle), paDeg (null: none) }.
 */
export function imagePlan(rec, opts) {
  const p = imageTiles(rec, opts);
  if (!p || p.paDeg != null || p.minorArcmin == null) return p;
  const an = rec.size && rec.size.angular;
  return imageTiles({ ...rec, size: { ...rec.size, angular: { ...an, minor: null } } }, opts);
}

export function createImageManager({ fetch: fetchFn, now = () => Date.now(), decode, upload, release = () => {}, env = {}, search = '', base = HIPS_BASE, tilesOf = imagePlan } = {}) {
  const enabled = !imagesOffFromSearch(search) && typeof fetchFn === 'function';
  const device = deviceClass(env);
  const ents = new Map();               // id -> entry
  let admitted = [];                    // this frame's ids, best first
  let inFlight = 0, requests = 0, uploads = 0;

  const bytesOf = (e) => { let n = 0; for (const t of e.tiles.values()) if (t.tex) n++; return n * TILE_BYTES; };
  const ready = (e) => { for (const t of e.tiles.values()) if (t.state !== 'ready') return false; return e.tiles.size > 0; };

  function drop(e) {
    for (const t of e.tiles.values()) { if (t.tex) { try { release(t.tex); } catch (_) { /* gone with the context */ } t.tex = null; } if (t.bitmap) { if (t.bitmap.close) t.bitmap.close(); t.bitmap = null; } t.gone = true; }
    ents.delete(e.id);
  }
  const plans = new Map();              // id -> the tile plan (computed once: it depends on the record and T only)
  function planFor(w) {
    if (!plans.has(w.id)) plans.set(w.id, tilesOf(w.rec, { T: device.T }));
    const plan = plans.get(w.id);
    return plan && plan.tiles.length ? plan : null;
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
    const k = e.plan.k, url = tileUrl(k, t.n, base), t0 = now();
    t.state = 'loading'; t.attempts++; inFlight++; requests++;
    const fail = () => { if (t.gone) return; t.state = t.attempts > RETRY_MAX ? 'dead' : 'failed'; t.retryAt = now() + RETRY_MS; };
    return Promise.resolve().then(() => fetchFn(url)).then((r) => {
      if (!r || r.status !== 200) throw new Error('tile ' + (r ? r.status : 'none'));
      const h = (x) => (r.headers && r.headers.get ? r.headers.get(x) : null);
      t.host = h('X-Hips-Host'); t.fetched = h('X-Hips-Fetched');
      return r.blob();
    }).then((blob) => decode(blob)).then((bm) => {
      if (t.gone) { if (bm && bm.close) bm.close(); return; }
      t.bitmap = bm; t.state = 'decoded'; t.t0 = t0;
    }).catch(fail).finally(() => { inFlight--; });
  }

  function frame(wanted) {
    if (!enabled) return;
    const t = now();
    for (const e of ents.values()) e.alpha = 0;
    // 1. admit the top images that fit the count and the budget (a wanted image already resident is always kept)
    const list = [...wanted].filter((w) => w && w.rec && w.px >= MIN_PX).sort((a, b) => b.px - a.px);
    admitted = [];
    let bytes = 0;
    for (const w of list) {
      if (admitted.length >= device.maxImages) break;
      const plan = planFor(w);
      if (!plan) continue;
      const need = plan.tiles.length * TILE_BYTES;
      if (bytes + need > device.budgetBytes && admitted.length) continue;
      const e = entryFor(w, plan);
      bytes += need; admitted.push(e.id); e.lastSeen = t;
    }
    const keep = new Set(admitted);
    // 2. at most one upload a frame, for the best-ranked image that has a decoded tile
    for (const id of admitted) {
      const e = ents.get(id);
      let up = null;
      for (const tl of e.tiles.values()) if (tl.state === 'decoded') { up = tl; break; }
      if (!up) continue;
      let h = null;
      try { h = upload(up.bitmap); } catch (_) { h = null; }
      if (up.bitmap && up.bitmap.close) up.bitmap.close();
      up.bitmap = null; uploads++;
      if (h) { up.tex = h; up.state = 'ready'; if (e.readyAt == null && ready(e)) e.readyAt = t; }
      else { up.state = 'failed'; up.retryAt = t + RETRY_MS; if (up.attempts > RETRY_MAX) up.state = 'dead'; }
      break;
    }
    // 3. eviction: over the budget or the image count, drop what nobody wants, least recently seen first, past the grace period
    let total = 0; for (const e of ents.values()) total += bytesOf(e);
    while (total > device.budgetBytes || ents.size > device.maxImages) {
      let v = null;
      for (const e of ents.values()) if (!keep.has(e.id) && t - Math.max(e.lastSeen, e.drawnAt) >= GRACE_MS && (!v || Math.max(e.lastSeen, e.drawnAt) < Math.max(v.lastSeen, v.drawnAt))) v = e;
      if (!v) break;
      total -= bytesOf(v); drop(v);
    }
    // 4. requests: at most MAX_IN_FLIGHT at once, best image first; a failed tile waits its 60 s
    for (const id of admitted) {
      const e = ents.get(id);
      for (const tl of e.tiles.values()) {
        if (inFlight >= MAX_IN_FLIGHT) return;
        if (tl.state === 'idle' || (tl.state === 'failed' && t >= tl.retryAt)) start(e, tl);
      }
    }
  }

  function draw(id, geoAlpha) {
    const e = ents.get(id), t = now();
    if (!enabled || !e || e.readyAt == null || !(geoAlpha > 0)) return 0;
    const fade = Math.min(1, Math.max(0, (t - e.readyAt) / FADE_MS));
    e.alpha = geoAlpha * fade;
    if (e.alpha > 0) e.drawnAt = t;
    return e.alpha;
  }
  function tilesReady(id) {
    const e = ents.get(id);
    if (!e || !ready(e)) return null;
    return e.plan.tiles.map((n) => ({ n, tex: e.tiles.get(n).tex }));
  }
  function imageInfo(id) {
    const e = ents.get(id);
    if (!e || !ready(e)) return null;
    const count = new Map(); let fetched = null, sawCache = false, sawAny = false;
    for (const t of e.tiles.values()) {
      if (t.host) { sawAny = true; if (t.host === 'cache') sawCache = true; else count.set(t.host, (count.get(t.host) || 0) + 1); }
      if (t.fetched && (fetched == null || t.fetched > fetched)) fetched = t.fetched;
    }
    let host = null, best = 0;
    for (const [h, n] of count) if (n > best) { host = h; best = n; }
    if (host == null && sawAny && sawCache) host = 'cache';
    return { order: e.plan.k, tiles: e.plan.tiles.length, pxArcsec: tilePxRad(e.plan.k) * ARCSEC_PER_RAD, host, fetched, alpha: e.alpha };
  }
  const imagesDrawn = () => [...ents.values()].filter((e) => e.alpha > 0).map((e) => e.id);
  function reset() {
    for (const e of [...ents.values()]) { for (const t of e.tiles.values()) t.tex = null; drop(e); }
    admitted = [];
  }
  const stats = () => ({ images: ents.size, bytes: [...ents.values()].reduce((s, e) => s + bytesOf(e), 0), inFlight, requests, uploads });
  return { enabled, device, frame, draw, tilesReady, imageInfo, imagesDrawn, stats, reset, has: (id) => ents.has(id), entry: (id) => ents.get(id) };
}
