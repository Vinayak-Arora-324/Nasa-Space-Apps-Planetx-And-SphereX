import test from 'node:test';
import assert from 'node:assert/strict';
import { smallBodyRadiusAu, smallBodyVisual, cometActivity, cometQuad, COMET_VERTEX_FLOATS } from '../js/blink/scene3d-smallbodies.js';
import * as S from '../js/blink/scene3d-shaders.js';
import * as M from '../js/blink/scene3d-math.js';
import { Scene3D } from '../js/blink/scene3d.js';

test('cometActivity scales inversely with heliocentric distance and stays positive at outer orbits', () => {
  const inner = cometActivity([0.5, 0, 0], 'comet:1P');
  const mid = cometActivity([1.5, 0, 0], 'comet:1P');
  const outer = cometActivity([6.0, 0, 0], 'comet:1P');
  assert.ok(inner.act > mid.act && mid.act > outer.act);
  assert.ok(inner.tailAu > mid.tailAu && mid.tailAu > outer.tailAu);
  assert.ok(outer.act > 0 && outer.comaAu > 0);
});

test('cometQuad builds a camera-facing anti-solar ribbon with 6 vertices of 11 floats and velocity-swept dust bend', () => {
  // Comet at +X (1 AU from Sun), camera at [1, -0.5, 0] looking +Y at the comet.
  const q1 = cometQuad({ id: 'comet:C/2020 F3', rel: [0, 0.5, 0], sysAu: [1, 0, 0], velAu: [0, 0, 0.02], pxPerRad: 1000 });
  assert.ok(q1 instanceof Float32Array);
  assert.equal(q1.length, 6 * COMET_VERTEX_FLOATS);
  // Vertex with u = 1 (tail tip) must sit farther along +X (anti-solar) than nucleus at rel.x = 0.
  const tipIdx = [0, 1, 2, 3, 4, 5].find((i) => Math.abs(q1[i * COMET_VERTEX_FLOATS + 3] - 1) < 1e-6);
  assert.ok(tipIdx !== undefined);
  assert.ok(q1[tipIdx * COMET_VERTEX_FLOATS] > 0.01, 'tail extends anti-solar along +X');
  // Reversing orbital velocity reverses the sign of dustBend (float index 7).
  const q2 = cometQuad({ id: 'comet:C/2020 F3', rel: [0, 0.5, 0], sysAu: [1, 0, 0], velAu: [0, 0, -0.02], pxPerRad: 1000 });
  const b1 = q1[7], b2 = q2[7];
  assert.ok(Math.abs(b1) > 0.05 && Math.sign(b1) === -Math.sign(b2), `velocity flips dust bend: ${b1} vs ${b2}`);
  assert.equal(cometQuad({ id: 'x', rel: [0, 0, 0], sysAu: [1, 0, 0] }), null);
});

test('smallBodyRadiusAu and smallBodyVisual distinguish dwarf planets from irregular rocky asteroids', () => {
  const pluto = { id: 'mp:134340', kind: 'dwarf_planet', name: 'Pluto', props: { class: { v: 'TNO' } }, render: { mag: 14.2 } };
  const ceres = { id: 'mp:1', kind: 'dwarf_planet', name: 'Ceres', props: { class: { v: 'MB>Middle' } }, render: { mag: 7.5 } };
  const ast = { id: 'mp:433', kind: 'asteroid', name: 'Eros', props: { class: { v: 'NEA>Amor' } }, render: { mag: 11.2 } };

  assert.ok(Math.abs(smallBodyRadiusAu(pluto) * M.KM_PER_AU - 1188) < 1);
  assert.ok(Math.abs(smallBodyRadiusAu(ceres) * M.KM_PER_AU - 470) < 1);
  assert.ok(smallBodyRadiusAu(ast) > 0);

  const vp = smallBodyVisual(pluto), vc = smallBodyVisual(ceres), va = smallBodyVisual(ast);
  assert.equal(vp.isDwarf, 1); assert.equal(vc.isDwarf, 1); assert.equal(va.isDwarf, 0);
  assert.ok(vp.axis[1] > 0.9 && va.axis[2] < 0.85, 'dwarf planets are nearly round; asteroids are irregular triaxial');
  assert.deepEqual(smallBodyVisual(ast), va, 'deterministic');
});

test('COMET shader, BODY small-body path and upgraded galaxy/nebula shaders wire cleanly', () => {
  assert.deepEqual(S.COMET_UNIFORMS, ['u_vp', 'u_time']);
  assert.match(S.BODY_FS, /u_kind == 2/);
  assert.match(S.BODY_FS, /asteroidSdf\(/);
  assert.match(S.SKY_FS, /textureGrad\(u_sky, uv, dux, duy\)/);
  assert.match(S.NEBULA_FS, /ridge\(/);
  assert.match(S.GALAXY_FS, /dustEdge/);

  globalThis.window = globalThis.window || { addEventListener() {}, removeEventListener() {}, devicePixelRatio: 1 };
  globalThis.document = globalThis.document || { addEventListener() {}, removeEventListener() {} };
  globalThis.cancelAnimationFrame = globalThis.cancelAnimationFrame || (() => {});
  const log = [];
  const gl = new Proxy({}, {
    get(o, k) {
      if (k in o) return o[k];
      if (/^[A-Z][A-Z_0-9]+$/.test(String(k))) return String(k);
      if (k === 'getShaderParameter' || k === 'getProgramParameter') return () => true;
      if (k === 'getExtension') return () => null;
      if (k === 'getParameter') return () => [1, 64];
      if (k === 'getUniformLocation') return (_p, name) => ({ name });
      return (...a) => { log.push([String(k), ...a]); return {}; };
    },
  });
  const el = { addEventListener() {}, removeEventListener() {}, getContext: (n) => (n === 'webgl2' ? gl : {}), style: {}, classList: { toggle() {}, add() {} },
    matches: () => false, hidden: true, width: 800, height: 600, clientWidth: 800, clientHeight: 600 };
  const sc = new Scene3D({ canvas: el, labels: el, card: el, ra: 0, dec: 0, radius: 3, imagesOff: true });
  sc.R = M.lookRotation([0, 1, 0], [0, 0, 1]);
  sc.tanX = 0.6; sc.tanY = 0.45; sc.pxPerRad = 1000;
  sc.cam = { frame: 'system', host: { key: 'ss:sun', idx: 0, pc: [0, 0, 0] }, pos: [1, -0.5, 0], yaw: 0, pitch: 0 };

  const cometEntry = { id: 'comet:1P', kind: 'comet', sysAu: [1, 0, 0], o: { id: 'comet:1P', kind: 'comet', name: '1P/Halley' } };
  log.length = 0;
  sc.evidence = false;
  sc._drawComets([cometEntry]);
  assert.ok(log.some((c) => c[0] === 'drawArrays' && c[1] === 'TRIANGLES' && c[3] === 6), 'draws comet ribbon quad');

  log.length = 0;
  sc.evidence = true;
  sc._drawComets([cometEntry]);
  assert.ok(!log.some((c) => c[0] === 'drawArrays'), 'Evidence mode skips comet tail visuals');

  // Close-up asteroid body draw (u_kind == 2)
  log.length = 0;
  sc.evidence = false;
  const ast = { id: 'mp:433', kind: 'asteroid', name: 'Eros', props: {}, render: { mag: 11 } };
  sc._drawBody({ kind: 2, rel: [0, 0.002, 0], dist: 0.002, rAu: 1e-4, s: 1, e: { o: ast, sysAu: [1, 0, 0] } }, 0);
  const kindCall = log.find((c) => c[0] === 'uniform1i' && c[1] && c[1].name === 'u_kind');
  assert.equal(kindCall[2], 2);
  sc.dispose();
});
