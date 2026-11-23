// Real-image loader and resident set (docs/object-framework.md sections 22.8 to 22.10, slice I3): the policy of scene3d-images.js, run in node with an injected
// fetch, clock, decoder and uploader. The drawing itself is in scene3d-renderer.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createImageManager, deviceClass, imagesOffFromSearch, tileUrl, imagePlan, TILE_BYTES, MiB, IMG_PHONE, IMG_DESKTOP, FADE_MS, RETRY_MS, GRACE_MS } from '../js/blink/scene3d-images.js';
import { tilePxRad, imageTiles } from '../js/blink/hips-tiles.js';

const flush = () => new Promise((r) => setImmediate(r));
const settle = async () => { for (let i = 0; i < 6; i++) await flush(); };

/** A rig: a manual clock, a fetch that answers per url (default a 200 with a host and a date), counters. */
function rig({ env = {}, search = '', tilesOf, answer } = {}) {
  const r = { t: 1000, urls: [], inFlight: 0, maxInFlight: 0, released: [], handles: 0, pending: [] };
  const fetchFn = (url) => {
    r.urls.push(url); r.inFlight++; r.maxInFlight = Math.max(r.maxInFlight, r.inFlight);
    return new Promise((res) => {
      const done = () => { r.inFlight--; const a = answer ? answer(url, r.urls.filter((u) => u === url).length) : { status: 200, host: 'irsa.ipac.caltech.edu', fetched: '2026-11-20' };
        res({ status: a.status, headers: { get: (k) => (k === 'X-Hips-Host' ? a.host ?? null : k === 'X-Hips-Fetched' ? a.fetched ?? null : null) }, blob: async () => ({ url }) }); };
      if (r.hold) r.pending.push(done); else done();
    });
  };
  const m = createImageManager({ fetch: fetchFn, now: () => r.t, decode: async (b) => ({ url: b.url, close() {} }), upload: () => ({ tex: ++r.handles }), release: (h) => r.released.push(h),
    env, search, tilesOf: tilesOf || ((rec) => ({ k: 3, tiles: rec.tiles, majorArcmin: 60, minorArcmin: 30, paDeg: 10 })) });
  r.m = m;
  return r;
}
const W = (id, px, ntiles = 3) => ({ id, px, rec: { tiles: Array.from({ length: ntiles }, (_, i) => i + 1000 * Number(id.replace(/\D/g, '') || 1)) } });

test('device class: a phone is innerWidth <= 768 or deviceMemory < 4 (T 256, 24 MiB, 4 images); everything else T 512, 96 MiB, 12 images', () => {
  assert.deepEqual(deviceClass({ innerWidth: 1280, deviceMemory: 8 }), IMG_DESKTOP);
  assert.deepEqual(deviceClass({ innerWidth: 768 }), IMG_PHONE); assert.deepEqual(deviceClass({ innerWidth: 769 }), IMG_DESKTOP);
  assert.deepEqual(deviceClass({ innerWidth: 1280, deviceMemory: 2 }), IMG_PHONE); assert.deepEqual(deviceClass({ innerWidth: 1280, deviceMemory: 4 }), IMG_DESKTOP);
  assert.deepEqual(deviceClass({}), IMG_DESKTOP, 'unknown: desktop');
  assert.equal(IMG_PHONE.T, 256); assert.equal(IMG_PHONE.budgetBytes, 24 * MiB); assert.equal(IMG_PHONE.maxImages, 4);
  assert.equal(IMG_DESKTOP.T, 512); assert.equal(IMG_DESKTOP.budgetBytes, 96 * MiB); assert.equal(IMG_DESKTOP.maxImages, 12);
  assert.equal(TILE_BYTES, 1398101, 'a 512 x 512 RGBA8 tile with mips: 1.33 MiB, on a phone too');
  assert.equal(rig({ env: { innerWidth: 375 } }).m.device.T, 256);
});

test('the phone asks for the order T = 256 gives (one lower for M31 than the desktop) and keeps the 512 px tiles', () => {
  const rec = { kind: 'galaxy', position: { ra: 10.6847, dec: 41.269 }, size: { angular: { major: [177.8, 0], minor: [69.7, 0], pa: [35, 0] } }, render: { mag: 3.4 } };
  const d = imagePlan(rec, { T: 512 }), p = imagePlan(rec, { T: 256 });
  assert.equal(d.k, 4); assert.equal(p.k, 3); assert.ok(p.tiles.length <= d.tiles.length);
  const phone = rig({ env: { innerWidth: 375 }, tilesOf: undefined });
  const seen = []; const m = createImageManager({ fetch: async () => ({ status: 204, headers: { get: () => null } }), now: () => 0, decode: async () => ({}), upload: () => 1, env: { innerWidth: 375 },
    tilesOf: (r, o) => { seen.push(o.T); return imagePlan(r, o); } });
  m.frame([{ id: 'm31', rec, px: 300 }]); assert.deepEqual(seen, [256]);
  assert.equal(phone.m.device.maxImages, 4);
});

test('a record without a position angle gets the tiles of a circle of its major axis', () => {
  const base = { kind: 'nebula', position: { ra: 83.82, dec: -5.39 }, size: { angular: { major: [90, 0], minor: [60, 0] } } };
  const withPa = imageTiles({ ...base, size: { angular: { major: [90, 0], minor: [60, 0], pa: [0, 0] } } }, { T: 512 });
  const circ = imagePlan(base, { T: 512 });
  assert.equal(circ.minorArcmin, null); assert.equal(circ.paDeg, null); assert.ok(circ.tiles.length >= withPa.tiles.length);
});

test('the proxy URL: Dir is 10000 x floor(n / 10000)', () => {
  assert.equal(tileUrl(4, 1234), '/api/hips/dss2-color/Norder4/Dir0/Npix1234.jpg');
  assert.equal(tileUrl(9, 2512345), '/api/hips/dss2-color/Norder9/Dir2510000/Npix2512345.jpg');
});

test('?images=0: nothing is requested, uploaded or drawn', async () => {
  assert.equal(imagesOffFromSearch('?images=0'), true); assert.equal(imagesOffFromSearch('?ra=1&images=0'), true); assert.equal(imagesOffFromSearch('?images=1'), false); assert.equal(imagesOffFromSearch(''), false);
  const r = rig({ search: '?images=0' });
  assert.equal(r.m.enabled, false);
  for (let i = 0; i < 5; i++) { r.m.frame([W('a', 100)]); await settle(); }
  assert.equal(r.urls.length, 0); assert.equal(r.handles, 0); assert.equal(r.m.draw('a', 1), 0); assert.deepEqual(r.m.imagesDrawn(), []); assert.equal(r.m.imageInfo('a'), null);
});

test('the resident set: images under 24 px are not wanted, the rest are ranked by size and capped by the image count (12 desktop, 4 phone)', async () => {
  const wanted = [W('i1', 30), W('i2', 500), W('i3', 23.9), W('i4', 200), W('i5', 90), W('i6', 400), W('i7', 60)];
  const d = rig(); d.m.frame(wanted); await settle();
  assert.deepEqual([...new Set(d.urls.map((u) => u))].length > 0, true);
  const order = (r) => [...new Set(r.urls.map((u) => Number(u.match(/Npix(\d+)/)[1]) / 1000 | 0))];
  assert.ok(!d.m.has('i3'), 'under 24 px: not wanted'); assert.ok(d.m.has('i1') && d.m.has('i7') && d.m.has('i2'));
  const p = rig({ env: { innerWidth: 375 } }); p.m.frame(wanted); await settle();
  assert.deepEqual(['i2', 'i6', 'i4', 'i5'].map((id) => p.m.has(id)), [true, true, true, true]); assert.ok(!p.m.has('i7') && !p.m.has('i1'), 'only the 4 largest');
  // the biggest image's tiles are asked for first
  assert.match(p.urls[0], /Npix2000$|Npix2000\.jpg/);
  void order;
});

test('at most 4 tile requests are in flight, and the rest follow as they finish', async () => {
  const r = rig(); r.hold = true;
  r.m.frame([W('a', 200, 10)]); await settle();
  assert.equal(r.urls.length, 4); assert.equal(r.m.stats().inFlight, 4);
  r.pending.splice(0).forEach((f) => f()); await settle(); r.m.frame([W('a', 200, 10)]); await settle();
  assert.equal(r.urls.length, 8); assert.ok(r.maxInFlight <= 4);
  r.pending.splice(0).forEach((f) => f()); await settle(); r.m.frame([W('a', 200, 10)]); await settle();
  assert.equal(r.urls.length, 10);
});

test('at most one upload a frame; an image is shown only when ALL its tiles are uploaded, then fades in over 400 ms', async () => {
  const r = rig();
  r.m.frame([W('a', 200, 3)]); await settle();
  assert.equal(r.urls.length, 3);
  const up = [];
  for (let i = 0; i < 3; i++) { r.m.frame([W('a', 200, 3)]); up.push(r.handles); assert.equal(r.m.draw('a', 1), 0, 'not before the last tile'); assert.equal(r.m.imageInfo('a') === null, i < 2); r.t += 16; }
  assert.deepEqual(up, [1, 2, 3], 'one texImage2D a frame');
  assert.equal(r.m.tilesReady('a').length, 3);
  const t0 = r.t - 16;                                  // the frame that uploaded the last tile
  r.t = t0; assert.equal(r.m.draw('a', 1), 0, 'the fade starts at 0');
  r.t = t0 + FADE_MS / 2; assert.ok(Math.abs(r.m.draw('a', 1) - 0.5) < 1e-9); assert.deepEqual(r.m.imagesDrawn(), ['a']);
  assert.ok(Math.abs(r.m.imageInfo('a').alpha - 0.5) < 1e-9);
  r.t = t0 + FADE_MS; assert.equal(r.m.draw('a', 1), 1);
  r.t += 5000; assert.equal(r.m.draw('a', 0.3), 0.3, 'the geometric alpha scales it'); assert.equal(r.m.draw('a', 0), 0);
  r.m.frame([W('a', 200, 3)]); assert.deepEqual(r.m.imagesDrawn(), [], 'a frame without a draw: not drawn');
});

test('a 204 or failed tile keeps the procedural look, is retried after 60 s, and at most 3 times in the session', async () => {
  const r = rig({ answer: () => ({ status: 204 }) });
  const w = [W('a', 200, 1)];
  r.m.frame(w); await settle(); assert.equal(r.urls.length, 1);
  r.t += RETRY_MS - 1; r.m.frame(w); await settle(); assert.equal(r.urls.length, 1, 'not before 60 s');
  r.t += 1; r.m.frame(w); await settle(); assert.equal(r.urls.length, 2);
  r.t += RETRY_MS; r.m.frame(w); await settle(); assert.equal(r.urls.length, 3);
  r.t += RETRY_MS; r.m.frame(w); await settle(); assert.equal(r.urls.length, 4, 'the first try and 3 retries');
  for (let i = 0; i < 5; i++) { r.t += RETRY_MS * 2; r.m.frame(w); await settle(); }
  assert.equal(r.urls.length, 4, 'no 5th request this session');
  assert.equal(r.m.imageInfo('a'), null); assert.equal(r.m.draw('a', 1), 0); assert.equal(r.m.tilesReady('a'), null);
  const bad = rig({ answer: (u, n) => (n < 2 ? { status: 500 } : { status: 200, host: 'h' }) });
  bad.m.frame(w); await settle(); bad.t += RETRY_MS; bad.m.frame(w); await settle(); bad.m.frame(w); bad.t += 1000;
  assert.equal(bad.m.imageInfo('a').host, 'h', 'a retry that works shows the image');
});

test('a thrown fetch is a failed tile, not an exception', async () => {
  const r = rig(); const m = createImageManager({ fetch: () => Promise.reject(new Error('network')), now: () => r.t, decode: async () => ({}), upload: () => 1, tilesOf: (rec) => ({ k: 3, tiles: rec.tiles }) });
  m.frame([W('a', 100, 2)]); await settle(); assert.equal(m.stats().inFlight, 0); assert.equal(m.imageInfo('a'), null);
});

test('budget and eviction: over budget, the least recently seen unwanted image goes after 30 s; an evicted image falls back to procedural', async () => {
  const r = rig({ env: { innerWidth: 375 } });                      // phone: 24 MiB = 18 tiles, 4 images
  const A = W('a', 300, 8), B = W('b', 200, 8), C = W('c', 100, 8);
  const load = async (list) => { for (let i = 0; i < 40; i++) { r.m.frame(list); await settle(); r.t += 16; } };
  await load([A, B]);
  assert.equal(r.m.stats().bytes, 16 * TILE_BYTES); assert.ok(r.m.imageInfo('a') && r.m.imageInfo('b'));
  r.m.frame([A, B, C]); assert.ok(!r.m.has('c'), 'a third image of 8 tiles does not fit 24 MiB: it stays procedural');
  const tA = r.t;
  await load([C]);                                                  // A and B are no longer wanted; C is
  assert.ok(r.m.stats().bytes > 24 * MiB, 'over budget, but A and B are inside the grace period');
  assert.ok(r.m.has('a') && r.m.has('b'));
  r.t = tA + GRACE_MS - 100; r.m.frame([C]); assert.ok(r.m.has('a'), 'under 30 s unseen: kept');
  r.t += 5000; r.m.frame([C]);
  assert.ok(!r.m.has('a') || !r.m.has('b'), 'past the grace: the least recently seen goes');
  assert.ok(r.m.stats().bytes <= 24 * MiB, 'only until it fits again');
  assert.equal(r.released.length, 8, 'one image\'s 8 textures released'); assert.equal(r.m.imageInfo('a'), null); assert.equal(r.m.draw('a', 1), 0);
  assert.ok(r.m.has('c'));
});

test('an unwanted image stays resident while under budget (a quick return needs no new load)', async () => {
  const r = rig(); const A = W('a', 300, 3);
  for (let i = 0; i < 10; i++) { r.m.frame([A]); await settle(); r.t += 16; }
  const n = r.urls.length; r.t += 10 * 60000; r.m.frame([]); r.m.frame([A]); await settle();
  assert.ok(r.m.has('a')); assert.equal(r.urls.length, n); assert.ok(r.m.imageInfo('a'));
});

test('the image count caps the residents: more than 12 on a desktop evicts the oldest past the grace', async () => {
  const r = rig(); const all = Array.from({ length: 14 }, (_, i) => W(`n${i + 1}`, 500 - i, 1));
  for (let i = 0; i < 40; i++) { r.m.frame(all.slice(0, 12)); await settle(); r.t += 16; }
  assert.equal(r.m.stats().images, 12);
  r.t += GRACE_MS + 1000; const next = [W('n13', 600, 1), ...all.slice(0, 11)]; for (let i = 0; i < 5; i++) { r.m.frame(next); await settle(); r.t += 16; }
  assert.ok(r.m.stats().images <= 12); assert.ok(!r.m.has('n12'), 'the one no longer wanted went'); assert.ok(r.m.has('n13'));
});

test('imageInfo: order, tile count, pixel scale, the host that answered most often (cache is unknown), the latest fetch date, the drawn alpha', async () => {
  const hosts = ['a.example', 'a.example', 'b.example', 'cache', 'cache', 'cache'], dates = ['2026-11-01', '2026-11-20', '2026-11-05', '2026-10-30', '2026-11-19', '2026-11-02'];
  const r = rig({ answer: (url) => { const i = Number(url.match(/Npix(\d+)/)[1]) % 1000; return { status: 200, host: hosts[i], fetched: dates[i] }; } });
  const rec = { tiles: [0, 1, 2, 3, 4, 5] }, w = [{ id: 'a', px: 100, rec }];
  for (let i = 0; i < 12; i++) { r.m.frame(w); await settle(); r.t += 16; }
  const info = r.m.imageInfo('a');
  assert.equal(info.order, 3); assert.equal(info.tiles, 6); assert.ok(Math.abs(info.pxArcsec - tilePxRad(3) * 206264.806) < 1e-6); assert.ok(Math.abs(info.pxArcsec - 51.5) < 0.2 / 4, 'order 3: 51.5 arcsec');
  assert.equal(info.host, 'a.example', 'a.example answered 2 tiles, the cache 3 (unknown), b.example 1'); assert.equal(info.fetched, '2026-11-20'); assert.equal(info.alpha, 0);
  const c = rig({ answer: () => ({ status: 200, host: 'cache', fetched: '2026-11-02' }) });
  for (let i = 0; i < 6; i++) { c.m.frame([W('a', 100, 2)]); await settle(); c.t += 16; }
  assert.equal(c.m.imageInfo('a').host, 'cache'); assert.equal(c.m.imageInfo('a').fetched, '2026-11-02');
  const n = rig({ answer: () => ({ status: 200 }) });
  for (let i = 0; i < 6; i++) { n.m.frame([W('a', 100, 2)]); await settle(); n.t += 16; }
  assert.equal(n.m.imageInfo('a').host, null); assert.equal(n.m.imageInfo('a').fetched, null);
});

test('reset (a lost context) forgets every texture and loads again', async () => {
  const r = rig(); const w = [W('a', 100, 2)];
  for (let i = 0; i < 6; i++) { r.m.frame(w); await settle(); r.t += 16; }
  assert.ok(r.m.imageInfo('a')); const n = r.urls.length;
  r.m.reset(); assert.equal(r.m.imageInfo('a'), null);
  for (let i = 0; i < 6; i++) { r.m.frame(w); await settle(); r.t += 16; }
  assert.ok(r.urls.length > n); assert.ok(r.m.imageInfo('a'));
});
