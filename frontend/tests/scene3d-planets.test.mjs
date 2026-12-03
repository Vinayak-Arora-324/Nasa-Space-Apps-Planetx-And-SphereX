import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLANET_VISUALS, planetVisual, planetBasis, viewToBody3, J2000_JD, EXO_TYPE, exoEqTempK, exoplanetVisual, hostLightColor } from '../js/blink/scene3d-planets.js';
import * as M from '../js/blink/scene3d-math.js';
import * as S from '../js/blink/scene3d-shaders.js';
import { kindSpec } from '../js/blink/scene3d-registry.js';
import { Scene3D } from '../js/blink/scene3d.js';

const FRONTEND = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BODIES = ['Mercury', 'Venus', 'Earth', 'Moon', 'Mars', 'Jupiter', 'Saturn', 'Uranus', 'Neptune'];

test('every Solar System planet and the Moon has a visual entry and every referenced texture file exists on disk', () => {
  for (const name of BODIES) {
    const v = planetVisual(name);
    assert.ok(v, name);
    for (const k of ['tex', 'clouds', 'night', 'ringTex']) {
      if (!v[k]) continue;
      const rel = v[k].replace(/^\.\//, '');
      const full = path.join(FRONTEND, rel);
      assert.ok(fs.existsSync(full), `${name}.${k} missing: ${full}`);
      assert.ok(fs.statSync(full).size > 1000, `${name}.${k} unexpectedly small`);
    }
  }
  assert.equal(planetVisual('TRAPPIST-1 e'), null);
  assert.ok(fs.existsSync(path.join(FRONTEND, 'data/planets/LICENSE.md')));
});

test('planetBasis returns a right-handed orthonormal frame for every body and advances rotation with JD', () => {
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const len = (a) => Math.hypot(a[0], a[1], a[2]);
  for (const name of BODIES) {
    const v = PLANET_VISUALS[name];
    const b0 = planetBasis(v, J2000_JD);
    assert.ok(Math.abs(len(b0.x) - 1) < 1e-12, `${name} |x|`);
    assert.ok(Math.abs(len(b0.y) - 1) < 1e-12, `${name} |y|`);
    assert.ok(Math.abs(len(b0.z) - 1) < 1e-12, `${name} |z|`);
    assert.ok(Math.abs(dot(b0.x, b0.y)) < 1e-12, `${name} x.y`);
    assert.ok(Math.abs(dot(b0.y, b0.z)) < 1e-12, `${name} y.z`);
    assert.ok(Math.abs(dot(b0.z, b0.x)) < 1e-12, `${name} z.x`);
    const c = M.cross(b0.x, b0.y);
    assert.ok(Math.hypot(c[0] - b0.z[0], c[1] - b0.z[1], c[2] - b0.z[2]) < 1e-12, `${name} right-handed`);
    // Advancing by 0.25 day rotates x around z toward +y for prograde and -y for retrograde.
    const b1 = planetBasis(v, J2000_JD + 0.25);
    assert.ok(Math.hypot(b1.z[0] - b0.z[0], b1.z[1] - b0.z[1], b1.z[2] - b0.z[2]) < 1e-12, `${name} pole fixed`);
    const rate = Number.isFinite(v.cloudDrift) ? v.cloudDrift : v.Wdot;
    const expectedSin = Math.sin(((rate * 0.25) % 360) * Math.PI / 180);
    assert.ok(Math.abs(dot(b1.x, b0.y) - expectedSin) < 1e-12, `${name} rotation step`);
  }
});

test('viewToBody3 maps rotated view-space basis vectors back to body-fixed cardinal axes', () => {
  const R = M.lookRotation(M.norm([0.4, -0.7, 0.5]), [0, 0, 1]);
  const basis = planetBasis(PLANET_VISUALS.Saturn, J2000_JD + 100.5);
  const mat = viewToBody3(R, basis);
  const mul = (m, v) => [
    m[0] * v[0] + m[3] * v[1] + m[6] * v[2],
    m[1] * v[0] + m[4] * v[1] + m[7] * v[2],
    m[2] * v[0] + m[5] * v[1] + m[8] * v[2],
  ];
  const bx = mul(mat, M.rotateView(R, basis.x));
  const by = mul(mat, M.rotateView(R, basis.y));
  const bz = mul(mat, M.rotateView(R, basis.z));
  assert.ok(Math.hypot(bx[0] - 1, bx[1], bx[2]) < 1e-6);
  assert.ok(Math.hypot(by[0], by[1] - 1, by[2]) < 1e-6);
  assert.ok(Math.hypot(bz[0], bz[1], bz[2] - 1) < 1e-6);
});

test('BODY_FS and BODY_UNIFORMS wire planet textures, linear fallback colour and Evidence-mode isolation', () => {
  for (const name of ['u_body', 'u_texFlags', 'u_pMat', 'u_atmCol', 'u_ringR', 'u_tex', 'u_clouds', 'u_night', 'u_ringTex']) {
    assert.ok(S.BODY_UNIFORMS.includes(name), `BODY_UNIFORMS missing ${name}`);
    assert.ok(S.BODY_FS.includes(name), `BODY_FS missing ${name}`);
  }
  assert.match(S.BODY_FS, /textureGrad\(u_tex, eqUv, duvDx, duvDy\)/);
  assert.match(S.BODY_FS, /sampleRing\(/);

  // Exercise _drawBody against a recording WebGL2 stub to verify linearised u_col and Evidence-mode flags.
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
  sc.R = M.lookRotation([1, 0, 0], [0, 0, 1]);
  sc.tanX = 0.6; sc.tanY = 0.45;
  const spec = kindSpec('planet');
  const body = { kind: 1, rel: [0.005, 0, 0], dist: 0.005, rAu: 4.26e-5, s: 1, e: { spec, o: { name: 'Earth', kind: 'planet' }, sysAu: [1, 0, 0] } };

  log.length = 0;
  sc.evidence = false;
  sc._drawBody(body, 0);
  const colCall = log.find((c) => c[0] === 'uniform3f' && c[1] && c[1].name === 'u_col');
  const pMatNormal = log.find((c) => c[0] === 'uniform4f' && c[1] && c[1].name === 'u_pMat');
  const rgb = spec.sphere({ name: 'Earth' }, { evidence: false }).rgb;
  assert.ok(colCall && Math.abs(colCall[2] - Math.pow(rgb[0], 2.2)) < 1e-6, 'u_col must be linearised sRGB');
  assert.ok(pMatNormal && pMatNormal[3] === 1 && pMatNormal[5] > 0.5, 'Earth normal view sets ocean + atmosphere');

  log.length = 0;
  sc.evidence = true;
  sc._drawBody(body, 0);
  const texEv = log.find((c) => c[0] === 'uniform4f' && c[1] && c[1].name === 'u_texFlags');
  const pMatEv = log.find((c) => c[0] === 'uniform4f' && c[1] && c[1].name === 'u_pMat');
  assert.deepEqual(texEv.slice(2), [0, 0, 0, 0], 'Evidence view disables planet textures');
  assert.deepEqual(pMatEv.slice(2), [0, 0, 0, 0], 'Evidence view disables bump, ocean, roughness and atmosphere');

  // Exoplanet rendering: sends procedural archetype, palettes, and host starlight; Evidence mode clears them.
  const exoSpec = kindSpec('exoplanet');
  const hotJup = {
    id: 'nea:51 Peg b', kind: 'exoplanet', name: '51 Peg b',
    size: { radius: { v: 1.2, unit: 'Rjup' } },
    position: { elements: { a_au: { v: 0.0527, unit: 'au' }, period_d: { v: 4.23, unit: 'd' } } },
    props: { mass: { v: 0.47, unit: 'Mjup' } },
  };
  const exoBody = { kind: 1, rel: [0.004, 0, 0], dist: 0.004, rAu: 5.7e-4, s: 1, e: { spec: exoSpec, o: hotJup, sysAu: [0.0527, 0, 0] } };
  log.length = 0;
  sc.evidence = false;
  sc._drawBody(exoBody, 0);
  const exoNormal = log.find((c) => c[0] === 'uniform4f' && c[1] && c[1].name === 'u_exo');
  assert.ok(exoNormal && exoNormal[2] === EXO_TYPE.gasgiant && exoNormal[4] > 0.5, 'Hot Jupiter sets gasgiant archetype + high heat');

  log.length = 0;
  sc.evidence = true;
  sc._drawBody(exoBody, 0);
  const exoEv = log.find((c) => c[0] === 'uniform4f' && c[1] && c[1].name === 'u_exo');
  assert.equal(exoEv[2], 0, 'Evidence view disables procedural exoplanet shader');
  sc.dispose();
});

test('exoEqTempK and exoplanetVisual classify physical exoplanets into the 5 archetypes deterministically', () => {
  assert.ok(Math.abs(exoEqTempK(1.0, 1.0) - 255) < 1e-9);
  assert.ok(exoEqTempK(0.58, 0.0154) > 1500, '55 Cnc e is scorching lava temperature');
  assert.ok(exoEqTempK(5.5e-4, 0.02925) > 200 && exoEqTempK(5.5e-4, 0.02925) < 260, 'TRAPPIST-1 e is temperate');

  const mkExo = (id, r, unit, a, per, mass) => ({
    id, kind: 'exoplanet', name: id,
    size: { radius: { v: r, unit } },
    position: { elements: { a_au: { v: a, unit: 'au' }, period_d: { v: per, unit: 'd' } } },
    props: mass ? { mass: { v: mass, unit: 'Mearth' } } : {},
  });

  // 1. Lava world (55 Cnc e)
  const lava = exoplanetVisual(mkExo('nea:55 Cnc e', 1.87, 'Rearth', 0.0154, 0.74, 8.0), { hostModel: { lumLsun: { v: 0.58 } } });
  assert.equal(lava.type, EXO_TYPE.lava);
  assert.ok(lava.heat > 0.5 && lava.locked);

  // 2. Cold rocky cratered world
  const rocky = exoplanetVisual(mkExo('nea:ColdRock b', 1.1, 'Rearth', 3.5, 2400, 1.3), { hostModel: { lumLsun: { v: 0.8 } } });
  assert.equal(rocky.type, EXO_TYPE.rocky);
  assert.ok(rocky.bump > 1.0);

  // 3. Temperate rocky world (at least one of a few ids hits temperate ocean class)
  const temps = ['nea:HZ-1', 'nea:HZ-2', 'nea:HZ-3', 'nea:HZ-4', 'nea:HZ-5'].map((id) =>
    exoplanetVisual(mkExo(id, 1.05, 'Rearth', 1.0, 365, 1.1), { hostModel: { lumLsun: { v: 1.0 } } }));
  assert.ok(temps.some((v) => v.type === EXO_TYPE.temperate), 'habitable-zone rocky worlds classify as temperate');
  assert.deepEqual(exoplanetVisual(mkExo('nea:HZ-1', 1.05, 'Rearth', 1.0, 365, 1.1), { hostModel: { lumLsun: { v: 1.0 } } }), temps[0], 'deterministic');

  // 4. Sub-Neptune (and density disambiguation: puffy 1.8 Rearth low mass -> subneptune)
  const subN = exoplanetVisual(mkExo('nea:K2-18 b', 2.61, 'Rearth', 0.143, 32.9, 8.6), { hostModel: { lumLsun: { v: 0.023 } } });
  assert.equal(subN.type, EXO_TYPE.subneptune);
  const puffy = exoplanetVisual(mkExo('nea:Puffy b', 1.8, 'Rearth', 0.5, 130, 1.8), { hostModel: { lumLsun: { v: 1.0 } } });
  assert.equal(puffy.type, EXO_TYPE.subneptune, 'low-density 1.8 Rearth classifies as subneptune');

  // 5. Gas giant / Hot Jupiter
  const hj = exoplanetVisual(mkExo('nea:51 Peg b', 1.2, 'Rjup', 0.0527, 4.23, 150), { hostModel: { lumLsun: { v: 1.36 } } });
  assert.equal(hj.type, EXO_TYPE.gasgiant);
  assert.ok(hj.heat > 0.5 && hj.ring === null, 'Hot Jupiter has thermal glow and no ice ring');

  // Host starlight colour
  const mStar = hostLightColor({ rgb: [1.0, 0.52, 0.28] });
  const aStar = hostLightColor({ rgb: [0.72, 0.84, 1.0] });
  assert.ok(mStar[0] > mStar[2], 'M-dwarf light is warmer (red > blue)');
  assert.ok(aStar[2] > aStar[0], 'A-star light is cooler (blue > red)');
  assert.deepEqual(hostLightColor(null), [1, 1, 1]);
});
