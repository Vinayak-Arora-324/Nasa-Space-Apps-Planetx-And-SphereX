// Tests for SkyTransition (Warp & Aperture), embedded 3D bridge, and Aladin/app integration invariants.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { installEnv, fakeEl } from '../dev/stubs/env.mjs';
import { RecordingContext } from '../dev/stubs/recording-ctx.mjs';
import {
  SkyTransition,
  createTransitionState,
  stepTransition,
  normalizeMode,
  readStoredMode,
  bvToRgb,
  STORAGE_KEY,
} from '../js/blink/sky-transition.js';
import {
  MSG_READY,
  MSG_BACK,
  MSG_PATCH,
  MIN_RETURN_FOV,
  safeReturnFov,
  buildScene3dUrl,
  isEmbeddedWindow,
  postToParent,
  parseBridgeMessage,
} from '../js/blink/scene3d-bridge.js';
import { Sphere } from '../js/blink/sphere.js';

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeCanvas(w = 1280, h = 720) {
  const ctx = new RecordingContext('transition');
  const el = fakeEl();
  el.width = w;
  el.height = h;
  el.clientWidth = w;
  el.clientHeight = h;
  el.getContext = () => ctx;
  return { el, ctx };
}

test('state machine moves cleanly through in -> hold -> out -> done and fires justCovered once', () => {
  const st = createTransitionState({
    mode: 'warp',
    direction: 'enter',
    originX: 0.25,
    originY: 0.75,
    timing: { inDur: 0.5, minHoldMs: 200, maxHoldMs: 5000, outDur: 0.5 },
  });

  let coveredCount = 0;
  for (let i = 0; i < 40; i++) {
    const r = stepTransition(st, 0.02);
    if (r.justCovered) coveredCount++;
    if (st.phase === 'hold') break;
  }
  assert.equal(st.phase, 'hold');
  assert.equal(coveredCount, 1);
  assert.equal(st.cover, 1);
  assert.equal(st.focusX, 0.5);
  assert.equal(st.focusY, 0.5);

  for (let i = 0; i < 30; i++) stepTransition(st, 0.02);
  assert.equal(st.phase, 'hold');
  assert.equal(st.cover, 1);

  st.ready = true;
  stepTransition(st, 0.02);
  assert.equal(st.phase, 'out');
  for (let i = 0; i < 40 && st.phase !== 'done'; i++) stepTransition(st, 0.02);
  assert.equal(st.phase, 'done');
  assert.equal(st.cover, 0);
});

test('hold phase enforces minHoldMs even when ready immediately and exits on maxHoldMs safety timeout', () => {
  const fast = createTransitionState({
    mode: 'aperture',
    timing: { inDur: 0.2, minHoldMs: 300, maxHoldMs: 2000, outDur: 0.2 },
  });
  fast.ready = true;
  for (let i = 0; i < 15 && fast.phase === 'in'; i++) stepTransition(fast, 0.02);
  assert.equal(fast.phase, 'hold');
  stepTransition(fast, 0.05);
  assert.equal(fast.phase, 'hold', 'must hold until minHoldMs elapses');
  for (let i = 0; i < 10 && fast.phase === 'hold'; i++) stepTransition(fast, 0.05);
  assert.equal(fast.phase, 'out');

  const stuck = createTransitionState({
    mode: 'warp',
    timing: { inDur: 0.1, minHoldMs: 100, maxHoldMs: 500, outDur: 0.1 },
  });
  for (let i = 0; i < 60 && stuck.phase !== 'done'; i++) stepTransition(stuck, 0.05);
  assert.equal(stuck.phase, 'done', 'maxHoldMs must guarantee completion even if ready never arrives');
});

test('reducedMotion skips streaks/motion and completes fast crossfade', () => {
  installEnv();
  const { el, ctx } = makeCanvas();
  const tr = new SkyTransition(el, { reducedMotion: () => true });
  let covered = 0, finished = 0;
  tr.start({
    mode: 'warp',
    direction: 'enter',
    onCovered: () => { covered++; tr.markReady(); },
    onDone: () => { finished++; },
  });
  for (let i = 0; i < 40 && tr.active; i++) tr.stepAndRender(0.02);
  assert.equal(tr.active, false);
  assert.equal(covered, 1);
  assert.equal(finished, 1);
  assert.equal(el.hidden, true);
  const ops = ctx.take();
  assert.ok(ops.some((o) => o.k === 'fillRect'), 'reduced motion renders clean ground fade');
  assert.ok(!ops.some((o) => o.k === 'stroke'), 'reduced motion draws no warp streaks or iris rings');
});

test('both warp and aperture modes render cleanly across enter and leave directions and accept tuple or object star catalogs', () => {
  installEnv();
  for (const mode of ['warp', 'aperture']) {
    for (const direction of ['enter', 'leave']) {
      const { el, ctx } = makeCanvas(1280, 720);
      const tr = new SkyTransition(el, { reducedMotion: () => false });
      tr.seedCatalog(mode === 'warp'
        ? [[1, 83.82, -5.39, 0, 0, 10, 0, 1.5, -0.15], [2, 266.4, -29.0, 0, 0, 10, 0, 2.2, 1.45]]
        : [{ v: 1.2, bv: -0.1 }, { v: 3.1, bv: 1.2 }]);
      let covered = 0, done = 0;
      tr.start({
        mode,
        direction,
        originX: 0.3,
        originY: 0.6,
        label: 'Orion Nebula',
        sublabel: '05h 35m · -05° 23′',
        timing: { inDur: 0.2, minHoldMs: 100, maxHoldMs: 1000, outDur: 0.2 },
        onCovered: () => { covered++; tr.markReady(); },
        onDone: () => { done++; },
      });
      for (let i = 0; i < 80 && tr.active; i++) tr.stepAndRender(0.025);
      assert.equal(covered, 1, `${mode}/${direction} fires onCovered once`);
      assert.equal(done, 1, `${mode}/${direction} completes`);
      assert.equal(el.hidden, true, `${mode}/${direction} hides canvas on completion`);
      const ops = ctx.take();
      assert.ok(ops.some((o) => o.k === 'fill' && o.path.some((p) => p[0] === 'A')), `${mode}/${direction} draws starfield / bokeh discs`);
      if (mode === 'warp') {
        assert.ok(ops.some((o) => o.k === 'stroke' && o.path.some((p) => p[0] === 'L')), `${mode}/${direction} draws radial starlight streaks`);
      } else {
        assert.ok(ops.some((o) => o.k === 'stroke' && o.path.some((p) => p[0] === 'A')), `${mode}/${direction} draws optical iris rings`);
      }
    }
  }
});

test('rapid re-start cancels previous run cleanly without firing stale callbacks', async () => {
  installEnv();
  const { el } = makeCanvas();
  const tr = new SkyTransition(el, { reducedMotion: () => false });
  let firstDone = 0, secondDone = 0;
  const p1 = tr.start({ mode: 'warp', onDone: () => { firstDone++; } });
  const p2 = tr.start({
    mode: 'aperture',
    timing: { inDur: 0.1, minHoldMs: 0, maxHoldMs: 500, outDur: 0.1 },
    onCovered: () => tr.markReady(),
    onDone: () => { secondDone++; },
  });
  assert.equal(await p1, false, 'cancelled first run resolves false');
  for (let i = 0; i < 40 && tr.active; i++) tr.stepAndRender(0.02);
  assert.equal(await p2, true, 'second run resolves true');
  assert.equal(firstDone, 0, 'cancelled run must not fire onDone');
  assert.equal(secondDone, 1, 'active run fires onDone once');
});

test('mode helpers parse URL query and storage fallbacks safely', () => {
  assert.equal(normalizeMode('aperture'), 'aperture');
  assert.equal(normalizeMode('invalid'), 'warp');
  const fakeStore = { getItem: (k) => (k === STORAGE_KEY ? 'aperture' : null) };
  assert.equal(readStoredMode('', fakeStore), 'aperture');
  assert.equal(readStoredMode('?transition=warp', fakeStore), 'warp');
  assert.equal(readStoredMode('?transition=unknown', fakeStore), 'aperture');
  assert.equal(bvToRgb(-0.2).length, 3);
  assert.equal(bvToRgb(1.6).length, 3);
});

test('scene3d-bridge safeReturnFov never returns Aladin at narrow 4° FoV', () => {
  assert.ok(safeReturnFov(4, 85) >= MIN_RETURN_FOV);
  assert.equal(safeReturnFov(4, 85), 85);
  assert.equal(safeReturnFov(62, 85), 62);
  assert.equal(safeReturnFov(140, 85), 95);
  assert.equal(safeReturnFov(NaN, 70), 70);
});

test('scene3d-bridge builds embedded vs public URLs and validates same-origin postMessage strictly', () => {
  const pub = buildScene3dUrl({ ra: 83.82, dec: -5.39, width: 1, band: 3, named: { name: 'Orion', plx: 2.5 }, sel: ['ngc:1976'] }, { embedded: false });
  const emb = buildScene3dUrl({ ra: 83.82, dec: -5.39, width: 0.5, band: 2, sel: ['ngc:1976'] }, { embedded: true });
  assert.ok(pub.startsWith('scene3d.html?'));
  assert.ok(!pub.includes('embedded=1'));
  assert.ok(pub.includes('width=1') && pub.includes('band=3') && pub.includes('plx=2.5'));
  assert.ok(emb.includes('embedded=1') && !emb.includes('width=') && !emb.includes('band='));

  const childWin = { name: 'child' };
  const parentWin = { messages: [], postMessage(p, o) { this.messages.push([p, o]); } };
  const fakeChild = { parent: parentWin };
  assert.equal(isEmbeddedWindow(fakeChild, '?ra=10&embedded=1'), true);
  assert.equal(isEmbeddedWindow(fakeChild, '?ra=10'), false);
  assert.equal(isEmbeddedWindow({ parent: null }, '?embedded=1'), false);
  assert.equal(postToParent({ type: MSG_READY, hasGaia: true }, { win: fakeChild, origin: 'https://example.test' }), true);
  assert.deepEqual(parentWin.messages[0], [{ type: MSG_READY, hasGaia: true }, 'https://example.test']);

  // Valid same-origin messages
  assert.deepEqual(parseBridgeMessage({ origin: 'https://a.test', source: childWin, data: { type: MSG_READY, hasGaia: true } }, 'https://a.test', childWin), { type: MSG_READY, hasGaia: true, error: false });
  assert.deepEqual(parseBridgeMessage({ origin: 'https://a.test', source: childWin, data: { type: MSG_BACK, ra: 83.82, dec: -5.39 } }, 'https://a.test', childWin), { type: MSG_BACK, ra: 83.82, dec: -5.39 });
  assert.deepEqual(parseBridgeMessage({ origin: 'https://a.test', source: childWin, data: { type: MSG_PATCH, ra: 83.82, dec: -5.39, name: 'Orion', plx: 2.4, width: 1, band: 4 } }, 'https://a.test', childWin), { type: MSG_PATCH, ra: 83.82, dec: -5.39, width: 1, band: 4, name: 'Orion', plx: 2.4 });

  // Security & malformed payload rejections
  assert.equal(parseBridgeMessage({ origin: 'https://evil.test', source: childWin, data: { type: MSG_BACK, ra: 10, dec: 10 } }, 'https://a.test', childWin), null, 'rejects foreign origin');
  assert.equal(parseBridgeMessage({ origin: 'https://a.test', source: { other: true }, data: { type: MSG_BACK, ra: 10, dec: 10 } }, 'https://a.test', childWin), null, 'rejects foreign source window');
  assert.equal(parseBridgeMessage({ origin: 'https://a.test', source: childWin, data: { type: MSG_PATCH, ra: 83.82, dec: 120 } }, 'https://a.test', childWin), null, 'rejects out-of-range declination');
  assert.equal(parseBridgeMessage({ origin: 'https://a.test', source: childWin, data: { type: 'unknown' } }, 'https://a.test', childWin), null);
});

test('Sphere.soften no longer applies live CSS blur filter during zooms', () => {
  const host = fakeEl();
  host.style.filter = 'blur(4px)';
  const sp = new Sphere(host);
  sp._sd = 4;
  sp.soften(4);
  assert.equal(host.style.filter, '');
  assert.equal(sp._sd, 0);
});

test('index.html, app.js and scene3d-main.js wire embedded 3D host and remove getViewDataURL transition stalls', () => {
  const html = readFileSync(path.join(rootDir, 'index.html'), 'utf8');
  const appSrc = readFileSync(path.join(rootDir, 'js/blink/app.js'), 'utf8');
  const s3dSrc = readFileSync(path.join(rootDir, 'js/blink/scene3d-main.js'), 'utf8');
  assert.ok(html.includes('id="scene3d-host"'), 'index.html provides embedded 3D host container');
  assert.ok(html.includes('id="transition-canvas"'), 'index.html provides transition canvas overlay');
  assert.ok(!appSrc.includes('skyShown('), 'app.js removes 200ms getViewDataURL polling stalls');
  assert.ok(!appSrc.includes('sphere.loaded('), 'app.js stops polling sphere.loaded() during transitions/intro');
  assert.ok(s3dSrc.includes('MSG_READY') && s3dSrc.includes('MSG_BACK') && s3dSrc.includes('MSG_PATCH'), 'scene3d-main.js handles embedded ready/back/patch handoffs');
});
