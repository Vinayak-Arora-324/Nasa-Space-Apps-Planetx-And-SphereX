// Tests for the Cutout Diorama window-to-sky intro ("Push Thru") state machine, pacing, and rendering.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  shouldRunIntro, pushLayerTransform, createIntroState, stepIntroClock,
  WindowIntro, MIN_HOLD_MS, MAX_WAIT_MS, PAN_DURATION_S,
  WEATHER_KINDS, computeSolarProfile, parseIntroOverrides,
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

test('computeSolarProfile adapts lighting across solar phases, polar extremes, and weather gloom', () => {
  const night = computeSolarProfile({ sunAlt: -26, sunAz: 10, weatherKind: 'clear' });
  const twilight = computeSolarProfile({ sunAlt: -7, sunAz: 278, weatherKind: 'clear' });
  const sunrise = computeSolarProfile({ sunAlt: 3, sunAz: 95, weatherKind: 'clear' });
  const sunnyDay = computeSolarProfile({ sunAlt: 44, sunAz: 155, weatherKind: 'clear' });
  const sunset = computeSolarProfile({ sunAlt: 3, sunAz: 265, weatherKind: 'clear' });
  const rainyDay = computeSolarProfile({ sunAlt: 44, sunAz: 155, weatherKind: 'rain', cloudCover: 95, intensity: 0.8 });
  const polarDay = computeSolarProfile({ sunAlt: 18, sunAz: 15, weatherKind: 'clear' });
  const polarNight = computeSolarProfile({ sunAlt: -35, sunAz: 180, weatherKind: 'snow', intensity: 0.7 });
  const foggyDay = computeSolarProfile({ sunAlt: 35, sunAz: 110, weatherKind: 'fog', intensity: 0.85 });

  assert.equal(night.phase, 'night');
  assert.equal(twilight.phase, 'twilight');
  assert.equal(sunrise.phase, 'sunrise');
  assert.equal(sunnyDay.phase, 'day');
  assert.equal(sunset.phase, 'sunset');
  assert.equal(polarDay.phase, 'day');
  assert.equal(polarNight.phase, 'night');

  assert.ok(sunnyDay.sunlightStrength > 0.75, 'clear daytime has strong direct sunlight');
  assert.ok(sunnyDay.lampWarmth < 0.25, 'clear sunny day dims the indoor lantern');
  assert.ok(rainyDay.lampWarmth > 0.7, 'rainy afternoon keeps cozy indoor lantern lit');
  assert.ok(rainyDay.sunlightStrength < 0.15, 'rainy afternoon suppresses harsh sunbeams');
  assert.ok(sunrise.sunXNorm < 0.5 && sunset.sunXNorm > 0.5, 'morning sun enters from left/east, evening from right/west');
  assert.ok(sunrise.goldenK > 0.8 && sunset.goldenK > 0.8, 'sunrise and sunset peak golden glow');
  // Fog significantly washes out distant building contrast into milky mist
  const fogDist = Math.abs(foggyDay.building[0] - foggyDay.skyHor[0]);
  const clearDist = Math.abs(sunnyDay.building[0] - sunnyDay.skyHor[0]);
  assert.ok(fogDist < clearDist * 0.65, 'fog washes distant skyline contrast into horizon mist');
});

test('parseIntroOverrides parses preview query params and ignores invalid values', () => {
  const p = parseIntroOverrides('?intro=1&weather=storm&sun=sunset&hour=17.5&cloud=85');
  assert.equal(p.weatherKind, 'storm');
  assert.equal(p.sunAlt, 3.0);
  assert.equal(p.sunAz, 265);
  assert.equal(p.hour, 17.5);
  assert.equal(p.cloudCover, 85);

  const bad = parseIntroOverrides('?weather=tornado&sun=mars&hour=abc&cloud=NaN');
  assert.equal(bad.weatherKind, undefined);
  assert.equal(bad.sunAlt, undefined);
  assert.equal(bad.hour, undefined);
  assert.equal(bad.cloudCover, undefined);
});

test('WindowIntro renders every weather state without errors and drives onAscend from 0 to 1 before finish', () => {
  const ctx = new RecordingContext('intro');
  for (const m of ['roundRect', 'quadraticCurveTo', 'bezierCurveTo', 'scale', 'ellipse']) if (!ctx[m]) ctx[m] = () => {};
  const canvas = { width: 0, height: 0, hidden: true, style: {}, getContext: () => ctx };
  const stage = { style: {} };
  const origWin = globalThis.window;
  globalThis.window = { innerWidth: 1280, innerHeight: 720, devicePixelRatio: 1, addEventListener() {}, removeEventListener() {} };
  try {
    const ascents = [];
    let doneCount = 0;
    const intro = new WindowIntro(canvas, stage, {
      onAscend: (p) => ascents.push(p),
      onDone: () => { doneCount++; },
    });
    intro.setEnvironment({ sunAlt: 38, sunAz: 160, weatherKind: 'clear', immediate: true });
    intro.start();
    intro.setReady({ ready: true, tilesReady: true });

    // Render every weather kind across solar phases during visible window/push frames
    const alts = [-22, -7, 3, 40, 3, 25, -10];
    WEATHER_KINDS.forEach((kind, idx) => {
      intro.setEnvironment({ sunAlt: alts[idx], sunAz: idx % 2 ? 95 : 265, weatherKind: kind, cloudCover: 75, intensity: 0.7, windSpeed: 22, immediate: true });
      intro.state.phase = 'pan';
      intro.state.t = 0.25;
      intro.frame(0.05, intro.state.startMs + MIN_HOLD_MS + 500 + idx * 100);
      assert.ok(ctx.take().length > 15, `renders ${kind} diorama without error`);
    });

    // Ascent frame above the window renders atmospheric limb & parting clouds cleanly
    intro.setEnvironment({ sunAlt: 35, sunAz: 160, weatherKind: 'partly_cloudy', cloudCover: 50, intensity: 0.5, immediate: true });
    intro.state.phase = 'pan';
    intro.state.t = 0.72;
    intro.frame(0.05, intro.state.startMs + MIN_HOLD_MS + 1500);
    assert.ok(ctx.take().length > 0, 'renders ascent atmospheric layer cleanly');

    // Finish full pan through ascent
    intro.state.t = 0.5;
    intro.accelerate();
    for (let i = 0; i < 80 && intro.active; i++) intro.frame(0.05, intro.state.startMs + 6000 + i * 50);
    assert.equal(intro.active, false);
    assert.equal(doneCount, 1);
    assert.ok(ascents.length >= 3, 'invokes onAscend across ascent frames');
    assert.equal(ascents.at(-1), 1, 'reaches ascent=1 before finish');
  } finally {
    globalThis.window = origWin;
  }
});
