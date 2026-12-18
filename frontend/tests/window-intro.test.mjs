// Tests for the Cutout Diorama window-to-sky intro ("Push Thru") state machine, pacing, and rendering.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  shouldRunIntro, pushLayerTransform, createIntroState, stepIntroClock,
  WindowIntro, MIN_HOLD_MS, MAX_WAIT_MS, PAN_DURATION_S,
} from '../js/blink/window-intro.js';
import { RecordingContext } from '../dev/stubs/recording-ctx.mjs';

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('shouldRunIntro runs on fresh root, skips navigation/reduced-motion, respects ?intro flag', () => {
  assert.equal(shouldRunIntro('', false), true);
  assert.equal(shouldRunIntro('', true), false);
  assert.equal(shouldRunIntro('?from=3d', false), false);
  assert.equal(shouldRunIntro('?ra=83.8&dec=-5.4', false), false);
  assert.equal(shouldRunIntro('?look=83.8,-5.4', false), false);
  assert.equal(shouldRunIntro('?intro=0', false), false);
  assert.equal(shouldRunIntro('?intro=1', false), true);
  assert.equal(shouldRunIntro('?intro=1', true), false);
});

test('pushLayerTransform increases parallax scale with depth and fades every layer out by e=1', () => {
  const mid = [0, 1, 2, 3, 4, 5].map((d) => pushLayerTransform(d, 0.5));
  for (let d = 1; d <= 5; d++) assert.ok(mid[d].scale > mid[d - 1].scale, `L${d} scales faster than L${d - 1}`);
  for (let d = 1; d <= 5; d++) assert.equal(pushLayerTransform(d, 1).alpha, 0, `L${d} fully faded at e=1`);
  assert.equal(pushLayerTransform(2, 0).scale, 1);
  assert.equal(pushLayerTransform(2, 0).alpha, 1);
});

test('stepIntroClock holds through MIN_HOLD_MS, absorbs cold tile loads slowly, and accelerates on user skip', () => {
  const st = createIntroState(0);
  // Ready immediately, but before MIN_HOLD_MS: stays in hold
  stepIntroClock(st, 0.2, { ready: true, tilesReady: true, nowMs: 500 });
  assert.equal(st.phase, 'hold');
  assert.equal(st.t, 0);

  // Slow connection: past MAX_WAIT_MS transitions to pan even without tilesReady, running at slowed pace
  const stSlow = createIntroState(0);
  stepIntroClock(stSlow, 0.5, { ready: false, tilesReady: false, nowMs: MAX_WAIT_MS + 10 });
  assert.equal(stSlow.phase, 'pan');
  const slowT = stSlow.t;
  assert.ok(slowT < 0.5 / PAN_DURATION_S, 'early pan runs slower while tiles are still loading');

  // Once tilesReady arrives, pan runs at normal pace and reveals UI in final third
  const stReady = createIntroState(0);
  stepIntroClock(stReady, 0.5, { ready: true, tilesReady: true, nowMs: MIN_HOLD_MS + 50 });
  assert.equal(stReady.phase, 'pan');
  assert.ok(stReady.t > slowT, 'ready tiles pan faster than cold-loading tiles');

  // Fast-forward skips hold and finishes cleanly
  const stSkip = createIntroState(0);
  stSkip.fastForward = true;
  let out;
  for (let i = 0; i < 60 && stSkip.phase !== 'done'; i++) {
    out = stepIntroClock(stSkip, 0.05, { ready: true, tilesReady: true, nowMs: 100 + i * 50 });
  }
  assert.equal(stSkip.phase, 'done');
  assert.equal(out.done, true);
  assert.equal(out.stageScale, 1);
  assert.equal(out.stageBlur, 0);
  assert.equal(out.uiReveal, 1);
});

test('WindowIntro renders Cutout Diorama without errors across night & day and releases canvas on finish', () => {
  const ctx = new RecordingContext('intro');
  for (const m of ['roundRect', 'quadraticCurveTo', 'bezierCurveTo', 'scale']) if (!ctx[m]) ctx[m] = () => {};
  const canvas = { width: 0, height: 0, hidden: true, style: {}, getContext: () => ctx };
  const stage = { style: {} };
  const origWin = globalThis.window;
  globalThis.window = { innerWidth: 1280, innerHeight: 720, devicePixelRatio: 1, addEventListener() {}, removeEventListener() {} };
  try {
    let doneCount = 0;
    const intro = new WindowIntro(canvas, stage, { onDone: () => { doneCount++; } });
    intro.start();
    assert.equal(intro.active, true);
    assert.equal(canvas.hidden, false);
    assert.equal(canvas.width, 1280);
    assert.equal(canvas.height, 720);

    // Night render
    intro.setReady({ ready: true, tilesReady: true, dayK: 0 });
    intro.frame(0.1, intro.state.startMs + MIN_HOLD_MS + 100);
    assert.ok(ctx.take().length > 20, 'draws diorama layers at night');

    // Daytime render mid-pan
    intro.setReady({ dayK: 1 });
    intro.state.t = 0.5;
    intro.frame(0.1, intro.state.startMs + MIN_HOLD_MS + 1000);
    assert.ok(ctx.take().length > 10, 'draws diorama layers during daytime');

    // Complete pan -> frees backing bitmap & clears stage styles
    intro.accelerate();
    for (let i = 0; i < 60 && intro.active; i++) intro.frame(0.08, intro.state.startMs + 5000 + i * 80);
    assert.equal(intro.active, false);
    assert.equal(doneCount, 1);
    assert.equal(canvas.hidden, true);
    assert.equal(canvas.width, 0);
    assert.equal(canvas.height, 0);
    assert.equal(stage.style.transform, '');
    assert.equal(stage.style.filter, '');
  } finally {
    globalThis.window = origWin;
  }
});

test('index.html wires intro-canvas and preload hints', () => {
  const html = readFileSync(path.join(rootDir, 'index.html'), 'utf8');
  assert.ok(html.includes('id="intro-canvas"'), 'index.html includes intro-canvas');
  assert.ok(html.includes('rel="preconnect" href="https://cdn.jsdelivr.net"'), 'preconnects Aladin CDN');
  assert.ok(html.includes('rel="preload" href="data/rewind-stars.json"'), 'preloads rewind stars');
});
