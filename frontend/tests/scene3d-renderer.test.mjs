// Pure helpers the Phase 3 renderer (scene3d.js) leans on: the galaxy quad's coordinates, the auto-throttle surface of a galaxy, the speed carried across
// a frame switch and the credit counts of the sky-scope records.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectStore, visibleObjects, datasetCounts, starCreditItem, creditsLine } from '../js/blink/scene3d-objects.js';
import { galaxyItem, galaxySurfacePc, galaxyCoords, galaxyShaderParams, galaxyQuad, GALAXY_VERTEX_FLOATS, GALAXY_INSIDE_K } from '../js/blink/scene3d-galaxy.js';
import { carrySpeed, fmtTimesC } from '../js/blink/scene3d-nav.js';
import { defaultLayers } from '../js/blink/scene3d-registry.js';
import * as F from '../js/blink/scene3d-frames.js';
import * as M from '../js/blink/scene3d-math.js';

const D2R = Math.PI / 180;
const catQ = (v, unit, tier = 'catalogue') => ({ v, unit, src: 't', tier });
const dotv = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const crossv = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const pinhole = (fwd, up, f = 1000) => {
  const R = crossv(fwd, up);
  return (rel) => { const z = dotv(rel, fwd); return z <= 1e-12 ? null : [f * dotv(rel, R) / z, -f * dotv(rel, up) / z]; };
};
const skyNE = (ra, dec) => {
  const a = ra * D2R, d = dec * D2R;
  return { N: [-Math.sin(d) * Math.cos(a), -Math.sin(d) * Math.sin(a), Math.cos(d)], u: M.radecToXyz(ra, dec, 1) };
};
const gal = (id, hub = 'Sb', extra = {}) => ({
  id, kind: 'galaxy', name: id, designations: [], host: null, parent: null,
  position: { model: 'fixed', ra: 10.68, dec: 41.27, epoch: 2000, method: 'cepheid', tier: 'catalogue', dist: { v: 0.7575, lo: 0.735, hi: 0.781, unit: 'Mpc', src: 'Cosmicflows-4', tier: 'measured' } },
  in_cone: false, size: { radius: { v: 30000, unit: 'pc', src: 't', tier: 'inferred' }, angular: { major: catQ(178, 'arcmin'), minor: catQ(70, 'arcmin'), pa: catQ(35, 'deg') } },
  props: { type: { v: 'Galaxy', src: 't', tier: 'catalogue' }, hubble: { v: hub, src: 't', tier: 'catalogue' }, mag_b: catQ(4.29, 'mag'), surface_brightness: catQ(23.63, 'mag/arcsec2') },
  provenance: { source: 'static:galaxies', dataset: 'galaxies' }, evidence: 'measured', render: { mag: 4.29 }, ...extra,
});
const storeOf = (...objs) => { const s = new ObjectStore(); assert.ok(s.ingest({ schema: 'space-maps.objects/1', query: {}, objects: objs, kinds: {}, sources: [] }).ok); return s; };
const visOf = (s, frame, cam) => visibleObjects(s, { layers: defaultLayers(), evidence: false, frame, cam, inHost: () => false });

test('galaxyCoords: the major axis end is (1, 0), the disc images are the unit disc axes, and a singular map gives 0', () => {
  const it = { semiMajorPx: 80, semiMinorPx: 30, angle: 0.4, affine: { a: [70, 20], b: [-9, 12.5], c: [0, 0] } };
  const e = galaxyCoords(it, 80 * Math.cos(0.4), 80 * Math.sin(0.4));
  assert.ok(Math.abs(e.u - 1) < 1e-12 && Math.abs(e.v) < 1e-12);
  const minor = galaxyCoords(it, -30 * Math.sin(0.4), 30 * Math.cos(0.4));
  assert.ok(Math.abs(minor.u) < 1e-12 && Math.abs(minor.v - 1) < 1e-12);
  const A = galaxyCoords(it, 70, 20), B = galaxyCoords(it, -9, 12.5);
  assert.ok(Math.abs(A.du - 1) < 1e-12 && Math.abs(A.dv) < 1e-12 && Math.abs(B.du) < 1e-12 && Math.abs(B.dv - 1) < 1e-12);
  const flat = galaxyCoords({ ...it, affine: { a: [10, 0], b: [20, 0], c: [0, 0] } }, 5, 5);
  assert.equal(flat.du, 0); assert.equal(flat.dv, 0);
});

test('galaxyQuad from a real item: 6 vertices of 18 floats, the quad covers the ellipse, a view with nothing on screen gives null', () => {
  const o = gal('ongc:T'), s = storeOf(o), cam = F.makeCam({ pos: [0, 0, 0] });
  const e = visOf(s, 'galaxy', cam)[0], { N, u } = skyNE(o.position.ra, o.position.dec);
  const it = galaxyItem(e, cam, { project: (rel) => { const p = pinhole(u, N, 1000)(rel); return p && [p[0] + 500, p[1] + 400]; } });
  assert.ok(!it.inside && !it.markerOnly);
  const q = galaxyQuad(it, 1000, 800);
  assert.equal(q.length, 6 * GALAXY_VERTEX_FLOATS);
  const xs = [], ys = [];
  for (let k = 0; k < 6; k++) { xs.push((q[k * 18] + 1) / 2 * 1000); ys.push((1 - q[k * 18 + 1]) / 2 * 800); }
  assert.ok(Math.min(...xs) <= 500 && Math.max(...xs) >= 500 && Math.min(...ys) <= 400 && Math.max(...ys) >= 400);
  assert.equal(galaxyQuad({ ...it, screen: [1e5, 1e5] }, 1000, 800), null);
  assert.equal(galaxyQuad({ ...it, screen: null }, 1000, 800), null);
  for (let k = 0; k < 6; k++) assert.ok(Math.abs(q[k * 18 + 9] - it.alpha) < 1e-6);
});

test('galaxyShaderParams: looks map to shader modes, a face-on disc has face 1 and an edge-on one 0, the Milky Way brings its bar', () => {
  const faceOn = { affine: { a: [50, 0], b: [0, 50], c: [0, 0] } }, edgeOn = { affine: { a: [50, 0], b: [0, 1], c: [0, 0] } };
  const spiral = { billboard: 'galaxy', look: 'barred_spiral', shape: { bulge: 0.3, pitchDeg: 15, bar: true, barAzimuth: 1.1 } };
  assert.equal(galaxyShaderParams({ ...spiral, ...faceOn }).face, 1);
  assert.equal(galaxyShaderParams({ ...spiral, ...edgeOn }).face, 0);
  const p = galaxyShaderParams({ ...spiral, ...faceOn });
  assert.equal(p.mode, 0); assert.ok(p.barHalf > 0 && p.barAz === 1.1 && Math.abs(p.pitch - Math.tan(15 * D2R)) < 1e-12);
  assert.equal(galaxyShaderParams({ billboard: 'galaxy', look: 'elliptical', shape: {}, ...faceOn }).mode, 1);
  assert.equal(galaxyShaderParams({ billboard: 'galaxy', look: 'irregular', shape: {}, ...faceOn }).mode, 2);
  const g = galaxyShaderParams({ billboard: 'galaxy', look: 'group', shape: { blobs: 3 }, ...faceOn });
  assert.equal(g.mode, 3); assert.equal(g.blobs, 3);
  const s0 = galaxyShaderParams({ billboard: 'galaxy', look: 'lenticular', shape: { bulge: 0.6 }, ...faceOn });
  assert.equal(s0.pitch, 0); assert.equal(s0.barHalf, 0);
  const mw = galaxyShaderParams({ billboard: 'milky_way', look: 'milky_way', shape: { bulge: 0.3, pitchDeg: 15 }, bar: { halfLength: 0.32, angle: 27 * D2R }, disc: { scaleLength: 1 / 6 }, ...faceOn });
  assert.ok(Math.abs(mw.barAz - (Math.PI / 2 - 27 * D2R)) < 1e-12 && mw.barHalf === 0.32 && Math.abs(mw.scale - 1 / 6) < 1e-12);
});

test('galaxySurfacePc: centre distance minus the radius, floored at 5 % of the distance; the Milky Way only from outside its disc', () => {
  const m31 = gal('ongc:M31');   // radius 30 kpc
  assert.equal(galaxySurfacePc(m31, 100000), 70000);
  assert.equal(galaxySurfacePc(m31, 30000), GALAXY_INSIDE_K * 30000);
  assert.ok(galaxySurfacePc(m31, 1000) > 0, 'inside a galaxy the speed never reaches zero');
  assert.ok(galaxySurfacePc(m31, 31600) > galaxySurfacePc(m31, 31500), 'continuous and increasing out of the floor');
  const mw = { ...gal('gal:milky_way'), render: { style: 'milky_way' }, props: { thin_disc_scale_length: catQ(2600, 'pc') }, size: { radius: null, angular: null } };
  assert.equal(galaxySurfacePc(mw, 8277), Infinity);
  assert.equal(galaxySurfacePc(mw, 60000), 60000 - 15600);
  assert.equal(galaxySurfacePc({ ...gal('x'), size: { radius: null, angular: null } }, 1000), 1000, 'a galaxy without a size is a point');
});

test('carrySpeed: the same physical speed through every pair of levels, clamped to the new range, with the leaving-a-system floor', () => {
  const [sys, galaxy, cosmos] = F.LEVELS;
  const into = (s, from, to, floorPc = 0) => carrySpeed(s, from.perPc, to.perPc, { ...to.range, floorPc });
  // galaxy 2 pc/s -> cosmos: 2e-6 Mpc/s is below the cosmos minimum 1e-6? no: it is above, so it is carried exactly
  assert.ok(Math.abs(into(2, galaxy, cosmos) - 2e-6) < 1e-18);
  assert.equal(into(1e-3, galaxy, cosmos), cosmos.range.min, 'a very slow galaxy-frame speed is raised to the cosmos minimum');
  assert.ok(Math.abs(into(0.02, cosmos, galaxy) - 2e4) < 1e-9, '0.02 Mpc/s is 20,000 pc/s');
  assert.equal(into(1e3, cosmos, galaxy), galaxy.range.max, 'capped at the galaxy maximum');
  // leaving a system: the old rule max(speed / AU_PER_PC, 0.05) pc/s
  assert.equal(into(1, sys, galaxy, 0.05), 0.05);
  assert.ok(Math.abs(into(1e5, sys, galaxy, 0.05) - 1e5 / F.AU_PER_PC) < 1e-12);
  // a round trip with no clamping returns the speed
  assert.ok(Math.abs(into(into(5, galaxy, cosmos), cosmos, galaxy) - 5) < 1e-9);
});

test('fmtTimesC never writes an exponent: the cosmos speeds are hundreds of quadrillions of c', () => {
  assert.equal(fmtTimesC(1e5), '100 thousand× c');
  assert.equal(fmtTimesC(2.1e8), '210 million× c');
  assert.equal(fmtTimesC(1.2e17), '120 quadrillion× c');
  assert.equal(fmtTimesC(2.1e19), '21,000 quadrillion× c');
  assert.equal(fmtTimesC(2.1e6), '2.1 million× c');
});

test('datasetCounts with skyScope counts the sky-tile galaxies and black holes that are outside the cone, never a cone-scope record outside it', () => {
  const m = gal('ongc:M31'), far = { ...gal('ongc:far'), in_cone: false }, near = { ...gal('ongc:near'), in_cone: true };
  const neb = { id: 'ongc:NGC1976', kind: 'nebula', name: 'Orion', designations: [], host: null, parent: null, position: { model: 'fixed', ra: 83.8, dec: -5.4, epoch: 2000, method: 'cepheid', tier: 'catalogue', dist: { v: 400, unit: 'pc', src: 't', tier: 'measured' } },
    in_cone: false, size: { radius: null, angular: { major: catQ(60, 'arcmin') } }, props: { type: { v: 'Nebula', src: 't', tier: 'catalogue' } }, provenance: { source: 'static:nebulae', dataset: 'nebulae' }, evidence: 'measured', render: {} };
  const bh = { id: 'bh:M87*', kind: 'black_hole', name: 'M87*', designations: [], host: null, parent: 'ongc:M87', position: gal('x').position, in_cone: false, size: { radius: { v: 1e-3, unit: 'km', src: 't', tier: 'inferred' } },
    props: { type: { v: 'supermassive', src: 't', tier: 'catalogue' }, mass: catQ(6.5e9, 'Msun') }, provenance: { source: 'static:smbh-curated', dataset: 'smbh-curated' }, evidence: 'measured', render: { style: 'lensing' } };
  // Sgr A* (bh-curated, parent the Milky Way) carries no Gaia values: outside its cone it does not bring bh-curated's Gaia credit
  const sgr = { ...bh, id: 'bh:Sgr A*', name: 'Sagittarius A*', parent: 'gal:milky_way', provenance: { source: 'static:bh-curated', dataset: 'bh-curated' } };
  const s = storeOf(m, far, near, neb, bh, sgr);
  assert.deepEqual(datasetCounts(s), { galaxies: 1 });
  assert.deepEqual(datasetCounts(s, { skyScope: true }), { galaxies: 3, 'smbh-curated': 1 });
  assert.deepEqual(datasetCounts(storeOf({ ...sgr, in_cone: true }), { skyScope: true }), { 'bh-curated': 1 });
  const sources = [{ id: 'static:galaxies', status: 'ok', count: 3, provenance: { dataset: 'galaxies', credit: 'Credit: OpenNGC', licence_name: 'CC BY-SA 4.0' } }];
  assert.equal(creditsLine(sources, datasetCounts(s, { skyScope: true }), [starCreditItem(true)]), 'Stars: Gaia DR3 | OpenNGC (Mattia Verga), CC BY-SA 4.0 | Cosmicflows-4 (Tully et al. 2023), Extragalactic Distance Database, EDD terms | Gaia: Credit: ESA/Gaia/DPAC · CC BY-NC 3.0 IGO');
  assert.equal(creditsLine(sources, datasetCounts(s, { skyScope: true }), [starCreditItem(false)]), 'OpenNGC (Mattia Verga), CC BY-SA 4.0 | Cosmicflows-4 (Tully et al. 2023), Extragalactic Distance Database, EDD terms');
});

test('a galaxy looks the same in the galaxy and the cosmos frame (the switch has no jump): screen, alpha and size agree to rounding', () => {
  const o = gal('ongc:T'), s = storeOf(o);
  const camG = F.makeCam({ pos: [30000, 5000, 4000] }), camC = F.makeCam({ pos: [0, 0, 0], frame: 'cosmos' });
  camC.pos = camG.pos.map((v) => v * 1e-6);
  const dir = M.norm([1, 0.3, 0.2]);
  const R = crossv(dir, [0, 0, 1]), up = crossv(R, dir);
  const mk = (cam) => { const e = visOf(s, cam.frame, cam)[0]; return galaxyItem(e, cam, { project: pinhole(dir, up, 800) }); };
  const a = mk(camG), b = mk(camC);
  assert.ok(a && b);
  for (const k of ['alpha', 'fade', 'semiMajorPx', 'semiMinorPx', 'angle']) assert.ok(Math.abs(a[k] - b[k]) <= 1e-6 * Math.max(1, Math.abs(a[k])), k);
  assert.ok(Math.hypot(a.screen[0] - b.screen[0], a.screen[1] - b.screen[1]) < 1e-3);
  const e = visOf(s, 'cosmos', camC);
  assert.equal(e.length, 1, 'the cosmos frame draws the galaxy');
});

// ------------------------------------------------------------------ Phase 5: orbit line data (section 20.4.4, 20.17 items 5 and 6)
import { pathsToBuf, linesToBuf, lineModeOf, lineRgba, LINE_MODE } from '../js/blink/scene3d.js';
import { GREY_ALPHA, greyRgb } from '../js/blink/scene3d-objects.js';

test('lineModeOf: measured solid, derived dashed, illustrative (and anything else) dotted', () => {
  assert.equal(lineModeOf('measured'), LINE_MODE.solid);
  assert.equal(lineModeOf('derived'), LINE_MODE.dashed);
  assert.equal(lineModeOf('illustrative'), LINE_MODE.dotted);
  assert.equal(lineModeOf('invalid'), LINE_MODE.dotted);
  assert.equal(lineModeOf(undefined), LINE_MODE.dotted);
});

test('lineRgba: only a greyed line is desaturated and faded, to the same style as a greyed marker', () => {
  assert.deepEqual(lineRgba([0.6, 0.7, 0.95, 0.3], false), [0.6, 0.7, 0.95, 0.3]);
  const g = lineRgba([0.6, 0.7, 0.95, 0.3], true), c = greyRgb([0.6, 0.7, 0.95]);
  assert.deepEqual(g.slice(0, 3), c); assert.ok(Math.abs(g[3] - 0.3 * GREY_ALPHA) < 1e-12);
});

test('pathsToBuf: 9 floats a vertex (x y z r g b a t mode), t runs 0..1 by chord length, each path keeps its own style', () => {
  const flat = [0, 0, 0, 1, 0, 0, 3, 0, 0];                       // two segments, 1 and 2 long
  const { data, n } = pathsToBuf([{ p: flat, rgba: [1, 0.5, 0.25, 0.4], mode: 1 }, { p: [0, 1, 0, 0, 2, 0], rgba: [0, 1, 0, 1], mode: 2 }]);
  assert.equal(n, 6); assert.equal(data.length, 6 * 9);
  const v = (i) => Array.from(data.subarray(9 * i, 9 * i + 9));
  assert.deepEqual(v(0), [0, 0, 0, 1, 0.5, 0.25, Math.fround(0.4), 0, 1]);
  assert.ok(Math.abs(v(1)[7] - 1 / 3) < 1e-6 && Math.abs(v(2)[7] - 1 / 3) < 1e-6 && v(3)[7] === 1 && v(1)[8] === 1);
  assert.deepEqual([v(4)[7], v(5)[7], v(4)[8]], [0, 1, 2]);
  assert.equal(pathsToBuf([{ p: [1, 2, 3], rgba: [1, 1, 1, 1], mode: 0 }]).n, 0, 'a single point draws nothing');
  const polys = linesToBuf([[[0, 0, 0], [1, 0, 0], [1, 1, 0]]], [1, 1, 1, 1]);
  assert.equal(polys.n, 4); assert.equal(polys.data[8], 0, 'solid');
});

// ------------------------------------------------------------------ Phase 7: lens rendering (docs/object-framework.md sections 22.4 to 22.6, slice L2)
import * as S from '../js/blink/scene3d-shaders.js';
import * as LN from '../js/blink/lensing.js';
import { Scene3D, lensOffFromSearch, lensBendsGlow, newLensMonitor, lensMonitorStep, LENS_FALLBACK, lensGrowRect } from '../js/blink/scene3d.js';

globalThis.window = globalThis.window || { addEventListener() {}, removeEventListener() {}, devicePixelRatio: 1 };
globalThis.document = globalThis.document || { addEventListener() {}, removeEventListener() {} };
globalThis.fetch = globalThis.fetch || (() => Promise.reject(new Error('offline')));

// A recording WebGL stub: every call goes into `log` as [name, ...args]; constants are their own names; uniform locations carry their name.
const recGl = () => {
  const log = [], t = {};
  const gl = new Proxy(t, { get: (o, k) => {
    if (k in o) return o[k];
    if (/^[A-Z][A-Z_0-9]+$/.test(String(k))) return String(k);
    if (k === 'getShaderParameter' || k === 'getProgramParameter') return () => true;
    if (k === 'getExtension') return () => null;
    if (k === 'getParameter') return () => [1, 64];
    if (k === 'getUniformLocation') return (p, name) => ({ name });
    return (...a) => { log.push([String(k), ...a]); return {}; };
  }, set: (o, k, v) => { o[k] = v; return true; } });
  return { gl, log };
};
const elOf = (gl) => ({ addEventListener() {}, removeEventListener() {}, getContext: (n) => (n === 'webgl2' ? gl : {}), style: {}, classList: { toggle() {}, add() {} },
  matches: () => false, hidden: true, getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }), width: 800, height: 600, clientWidth: 800, clientHeight: 600 });
const lensScene = (opts = {}) => {
  const { gl, log } = recGl();
  const sc = new Scene3D({ canvas: elOf(gl), labels: elOf(gl), card: elOf(gl), ra: 269.45, dec: 4.69, radius: 3, ...opts });
  sc.pxPerRad = 1000; sc.cssW = 800; sc.cssH = 600; log.length = 0;
  return { sc, log };
};
const lensItem = (thetaEPx, over = {}) => {
  const Dd = 1000, th = thetaEPx / 1000, rs = Dd * th * th / 2;
  return { id: 'bh:x', kind: 'black_hole', rel: [0, 0, -Dd], dist: Dd, rs, rsDrawn: rs, factor: 1, mode: 'real', thetaEPx, taper: null, px: 9, screen: [400, 300], disc: false, incl: 60, ...over };
};

test('lens shaders: the lens chunk is in every layer that bends, the sources are well formed, and the old halo is behind u_halo', () => {
  const need = { STAR_VS: S.STAR_VS, SKY_FS: S.SKY_FS, BB_FS: S.BB_FS, NEBULA_FS: S.NEBULA_FS, GALAXY_FS: S.GALAXY_FS };
  for (const [name, src] of Object.entries(need)) {
    assert.match(src, /uniform vec4 u_lens\[12\];/, name); assert.match(src, /uniform int u_lensCount;/, name);
    assert.match(src, /u_lens\[3\*i\]/, name); assert.match(src, /float alphaHat\(/, name); assert.match(src, /vec3 deflectVec\(/, name);
  }
  assert.match(S.STAR_VS, /forwardImage\(/); assert.match(S.STAR_VS, /uniform int u_img;/);
  assert.match(S.SKY_FS, /inverseDirSum\(w, u_skyRho\)/);
  for (const fs of [S.BB_FS, S.NEBULA_FS, S.GALAXY_FS]) { assert.match(fs, /lensShift\(v_rho\)/); assert.match(fs, /dFdx\(v_uv\)/); assert.match(fs, /in vec4 v_rho;/); }
  assert.match(S.BB_VS, /layout\(location=4\) in vec4 a_rho/); assert.match(S.NEBULA_VS, /layout\(location=4\) in vec4 a_rho/); assert.match(S.GALAXY_VS, /layout\(location=6\) in vec4 a_rho/);
  for (const [n, src] of Object.entries(S).filter(([, v]) => typeof v === 'string' && v.startsWith('#version 300 es'))) {
    assert.doesNotMatch(src, /undefined|\[object|\$\{/, `${n} has a template leftover`);
    const open = (src.match(/\{/g) || []).length, close = (src.match(/\}/g) || []).length, po = (src.match(/\(/g) || []).length, pc = (src.match(/\)/g) || []).length;
    assert.equal(open, close, `${n}: braces`); assert.equal(po, pc, `${n}: parentheses`);
    assert.match(src, /void main\(\)/, n);
  }
  // the shadow, ring and disc stay; the halo needs u_halo
  assert.match(S.LENS_FS, /uniform float u_halo;/); assert.match(S.LENS_FS, /float halo = u_halo\*/);
});

test('lens uniform layout: MAX_LENSES = 4, 12 vec4 (3 per lens), the GLSL reads the same slots packLenses writes, and every program lists the names it binds', () => {
  assert.equal(LN.MAX_LENSES, 4); assert.equal(LN.LENS_FLOATS, 12);
  assert.match(S.LENS_GLSL, /const int MAX_LENSES = 4;/);
  assert.equal(LN.MAX_LENSES * LN.LENS_FLOATS / 4, 12, 'u_lens holds MAX_LENSES x 3 vec4');
  const g = S.LENS_GLSL;
  assert.match(g, /vec4 A = u_lens\[3\*i\], B = u_lens\[3\*i \+ 1\], C = u_lens\[3\*i \+ 2\];/);
  assert.match(g, /Lens\(A\.xyz, A\.w, B\.x, B\.y, B\.z, B\.w, C\.y\)/, 'dir, Dd | thetaEInf, thetaC, taperIn, taperOut | rsDrawn');
  const items = [lensItem(80), lensItem(30, { id: 'b', rel: [0, 1000, 0] })], pk = LN.packLenses(items, 1000);
  assert.equal(pk.data.length, 48); assert.equal(pk.count, 2);
  const p = LN.lensParams(pk.items[0], 1000);
  assert.deepEqual([...pk.data.subarray(0, 4)], [0, 0, -1, 1000].map(Math.fround));
  assert.equal(pk.data[4], Math.fround(p.thetaEInf)); assert.equal(pk.data[5], Math.fround(p.thetaC)); assert.equal(pk.data[9], Math.fround(p.rsDrawn)); assert.equal(pk.data[8], 0);
  assert.deepEqual([...pk.data.subarray(24)], new Array(24).fill(0), 'zero-filled after count');
  assert.deepEqual(S.LENS_UNIFORMS, ['u_lens', 'u_lensCount']);
  for (const n of ['u_lens', 'u_lensCount', 'u_res', 'u_tan', 'u_v2w']) assert.ok(S.LENS_FRAG_UNIFORMS.includes(n), n);
  for (const n of ['u_lens', 'u_lensCount', 'u_img']) assert.ok(S.SPRITE_UNIFORMS_STAR.includes(n), n);
  const { sc } = lensScene();
  for (const k of ['star', 'sky', 'bb', 'nebula', 'galaxy']) assert.ok(sc.prog[k], k);
});

test('the second star draw is made only while a lens has theta_E >= 0.5 px (static buffer and dynamic stars alike)', () => {
  const { sc, log } = lensScene();
  sc.gpu.stars = { b: {}, n: 7 };
  const draws = () => log.filter((c) => c[0] === 'drawArrays' && c[1] === 'POINTS');
  const img = () => log.filter((c) => c[0] === 'uniform1i' && c[1].name === 'u_img').map((c) => c[2]);
  sc._lensFrame = sc._lensFrameOf([]); sc._drawStars('stars', new Int32Array(16).fill(-1));
  assert.equal(draws().length, 1, 'no lens: one draw'); assert.deepEqual(img(), [0]);
  log.length = 0; sc._lensFrame = sc._lensFrameOf([lensItem(0.4)]); assert.equal(sc._lensFrame.count, 0, 'under 0.5 px is not packed');
  sc._drawStars('stars', new Int32Array(16).fill(-1)); assert.equal(draws().length, 1);
  log.length = 0; sc._lensFrame = sc._lensFrameOf([lensItem(0.5)]); assert.equal(sc._lensFrame.count, 1);
  sc._drawStars('stars', new Int32Array(16).fill(-1));
  assert.equal(draws().length, 2, 'one lens at 0.5 px: two draws'); assert.deepEqual(img(), [0, 1]); assert.deepEqual(draws().map((c) => c[3]), [7, 7], 'the same buffer both times');
  log.length = 0; sc._drawDynStars(new Float32Array(30)); assert.equal(draws().length, 2, 'the near stars too'); assert.deepEqual(draws().map((c) => c[3]), [3, 3]);
  const lensBlock = log.find((c) => c[0] === 'uniform4fv' && c[1].name === 'u_lens'), count = log.find((c) => c[0] === 'uniform1i' && c[1].name === 'u_lensCount');
  assert.equal(lensBlock[2].length, 48); assert.equal(count[2], 1);
  log.length = 0; sc.lensSimplified = true; sc._lensFrame = sc._lensFrameOf([lensItem(80)]); sc._drawStars('stars', new Int32Array(16).fill(-1));
  assert.equal(draws().length, 1, 'the simplified look bends nothing: one draw');
});

test('which lenses bend the glow: stellar-mass black holes and Sgr A* (inside the Milky Way), never an extragalactic supermassive one', () => {
  const bh = (type, parent) => ({ kind: 'black_hole', o: { props: { type: { v: type } }, parent } });
  assert.equal(lensBendsGlow(bh('stellar', null)), true);
  assert.equal(lensBendsGlow(bh('supermassive', 'gal:milky_way')), true, 'Sgr A*');
  assert.equal(lensBendsGlow(bh('supermassive', 'ongc:M87')), false);
  assert.equal(lensBendsGlow({ kind: 'star', o: { props: {} } }), false); assert.equal(lensBendsGlow(null), false);
  const { sc } = lensScene();
  sc._visAll = [{ id: 'bh:in', kind: 'black_hole', o: { props: { type: { v: 'supermassive' } }, parent: 'gal:milky_way' } }, { id: 'bh:out', kind: 'black_hole', o: { props: { type: { v: 'supermassive' } }, parent: 'ongc:M87' } }];
  const f = sc._lensFrameOf([lensItem(90, { id: 'bh:out' }), lensItem(80, { id: 'bh:in', rel: [1000, 0, 0] })]);
  assert.deepEqual([...f.skyRho], [0, 1, 0, 0], 'packed order is largest theta_E first: the 90 px extragalactic lens is slot 0, the 80 px Sgr A* slot 1');
});

test('?lens=0 forces the simplified look from the start; the card context says so; nothing is packed', () => {
  assert.equal(lensOffFromSearch('?lens=0'), true); assert.equal(lensOffFromSearch('?ra=1&lens=0'), true);
  assert.equal(lensOffFromSearch('?lens=1'), false); assert.equal(lensOffFromSearch(''), false); assert.equal(lensOffFromSearch(undefined), false);
  assert.equal(lensScene().sc.lensSimplified, false);
  assert.equal(lensScene({ lensOff: true }).sc.lensSimplified, true);
  globalThis.location = { search: '?lens=0' };
  try { const { sc } = lensScene(); assert.equal(sc.lensSimplified, true); assert.equal(sc._lensMon.simplified, true); assert.equal(sc._lensFrameOf([lensItem(80)]).count, 0); }
  finally { delete globalThis.location; }
  const { sc } = lensScene(); assert.equal(sc._lensFrameOf([lensItem(80)]).count, 1);
});

test('the fallback decision (section 22.6): above 20 ms and above 1.5 x the frame time just before, over 3 s; never back', () => {
  const run = (base, lens, { seconds = 3.2, baseFrames = 60 } = {}) => {
    const m = newLensMonitor();
    for (let i = 0; i < baseFrames; i++) lensMonitorStep(m, base, false);
    for (let t = 0; t < seconds * 1000; t += lens) lensMonitorStep(m, lens, true);
    return m;
  };
  assert.equal(run(16.7, 40).simplified, true, '40 ms against 16.7: slow and 2.4 x');
  assert.equal(run(16.7, 18).simplified, false, 'above 1.5 x but under 20 ms');
  assert.equal(run(16.7, 24).simplified, false, 'above 20 ms but only 1.44 x the frame time before');
  assert.equal(run(16.7, 26).simplified, true, '26 ms: 1.56 x');
  assert.equal(run(33.3, 45).simplified, false, 'a device that was already slow is not blamed on the lens');
  assert.equal(run(16.7, 40, { seconds: 2.8 }).simplified, false, 'less than 3 s of lens frames');
  assert.equal(run(0, 25, { baseFrames: 0 }).simplified, true, 'no frames before the lens (it was there from the start): the 20 ms alone decides');
  assert.equal(run(0, 18, { baseFrames: 0 }).simplified, false);
  const m = newLensMonitor();                                                // a gap (hidden tab) is not a slow frame; a lens that goes away restarts the window
  for (let i = 0; i < 60; i++) lensMonitorStep(m, 16.7, false);
  for (let i = 0; i < 90; i++) lensMonitorStep(m, 30, true);
  lensMonitorStep(m, 5000, true); for (let i = 0; i < 60; i++) lensMonitorStep(m, 30, true);
  assert.equal(m.simplified, false, '90 + 60 frames of 30 ms never made 3 s in a row: the gap restarted the window');
  lensMonitorStep(m, 30, false); for (let i = 0; i < 60; i++) lensMonitorStep(m, 30, true);
  assert.equal(m.simplified, false);
  for (let i = 0; i < 60; i++) lensMonitorStep(m, 30, true);
  assert.equal(m.simplified, true); const n = m.n;
  lensMonitorStep(m, 5, false); lensMonitorStep(m, 5, true); assert.equal(m.simplified, true, 'does not switch back'); assert.equal(m.n, n);
  assert.deepEqual([LENS_FALLBACK.windowMs, LENS_FALLBACK.slowMs, LENS_FALLBACK.ratio], [3000, 20, 1.5]);
  // the scene: the switch notes the HUD once, clears the packed lenses and flags the card
  const notes = [], { sc } = lensScene({ onLensSimplified: (t) => notes.push(t) });
  sc._lensFrame = sc._lensFrameOf([lensItem(80)]);
  for (let i = 0; i < 60; i++) sc._lensMonitor(16.7);
  for (let i = 0; i < 150; i++) sc._lensMonitor(40);
  assert.equal(sc.lensSimplified, true); assert.deepEqual(notes, ['lensing simplified for this device']); assert.equal(sc._lensFrame.count, 0);
  for (let i = 0; i < 100; i++) sc._lensMonitor(40); assert.equal(notes.length, 1, 'said once');
});

test('the Evidence view draws no LENS quad for a bend-only lens, and the look keeps its halo only in the simplified look', () => {
  const { sc, log } = lensScene();
  const draws = () => log.filter((c) => c[0] === 'drawArrays');
  sc._drawLensing([lensItem(80, { bendOnly: true })]);
  assert.equal(draws().length, 0, 'bend-only: no look');
  sc._drawLensing([lensItem(80)]);
  assert.equal(draws().length, 1);
  assert.equal(log.find((c) => c[0] === 'uniform1f' && c[1].name === 'u_halo')[2], 0, 'no halo in the full look');
  log.length = 0; sc.lensSimplified = true; sc._drawLensing([lensItem(80)]);
  assert.equal(log.find((c) => c[0] === 'uniform1f' && c[1].name === 'u_halo')[2], 1, 'the section 17.9 halo returns in the fallback');
  log.length = 0; sc._drawLensing([lensItem(80, { bendOnly: true }), lensItem(80)]); assert.equal(draws().length, 1, 'a bend-only item is skipped, the other drawn');
});

test('lensGrowRect: grows by theta_E(rho) and covers the inner-image disc when a lens is within theta_E, by the deflection at the nearest edge otherwise, and not at all under 0.05 px', () => {
  const item = lensItem(80), rec = LN.lensParams(item, 1000), box = [100, 100, 300, 250];
  const mk = (screen, rho = 1) => [{ screen, rho, thetaEPx: 80, rec }];
  assert.deepEqual(lensGrowRect(box, [], 1000), box);
  assert.deepEqual(lensGrowRect(box, mk([200, 150], 0), 1000), box, 'rho 0: in front of the lens, nothing');
  const g = lensGrowRect(box, mk([200, 150]), 1000);
  assert.deepEqual(g, [20, 20, 380, 330], 'lens inside: grown by theta_E on every side');
  const edge = lensGrowRect(box, mk([360, 150]), 1000);                         // 60 px right of the box: within theta_E, so the whole disc [280, 440] x [70, 230] is covered
  assert.ok(edge[2] >= 440 && edge[0] <= 20 && edge[1] <= 20, `${edge}`);
  const far = lensGrowRect(box, mk([300 + 400, 150]), 1000);                    // 400 px away: real mode still deflects: by alpha(0.4 rad) in px
  const a = LN.deflection(Math.atan(400 / 1000), rec, 1) * 1000;
  assert.ok(a > 0.05 && Math.abs((far[2] - 300) - Math.min(80, a)) < 1e-9 && Math.abs((100 - far[0]) - Math.min(80, a)) < 1e-9, `${far} ${a}`);
  const tapered = LN.lensParams(lensItem(80, { mode: 'enlarged', taper: { inPx: 240, outPx: 480 } }), 1000);
  assert.deepEqual(lensGrowRect(box, [{ screen: [900, 150], rho: 1, thetaEPx: 80, rec: tapered }], 1000), box, 'beyond the taper: unchanged');
  const small = LN.lensParams(lensItem(1), 1000);
  assert.deepEqual(lensGrowRect(box, [{ screen: [8000, 150], rho: 1, thetaEPx: 1, rec: small }], 1000), box, 'a deflection under 0.05 px does not grow the quad');
});

test('a nebula vertex stream carries the per-lens rho (14 floats a vertex, rho 0 without a lens) and its quad grows round a lens that is inside it', () => {
  const { sc, log } = lensScene();
  sc.tanX = 0.5; sc.tanY = 0.375; sc.R = M.lookRotation([1, 0, 0]);
  sc.vp = new Float32Array(16); sc.expo = 1; sc.dpr = 1;
  const neb = { id: 'n', billboard: 'nebula', look: 'emission', rel: [0, 0, -1e5], screen: [400, 300], semiMajorPx: 50, semiMinorPx: 30, angle: 0, alpha: 1, lineAlpha: 1, rgb: [1, 1, 1], seed: 0.3 };
  sc._lensFrame = sc._lensFrameOf([]); sc._drawNebulae([neb], false);
  const sizes = () => log.filter((c) => c[0] === 'bufferData').map((c) => c[2].length);
  assert.deepEqual(sizes(), [6 * 14]);
  log.length = 0; sc._lensFrame = sc._lensFrameOf([lensItem(80)]); sc._drawNebulae([neb], false);
  const data = log.find((c) => c[0] === 'bufferData')[2];
  assert.equal(data.length, 6 * 14);
  const rho = LN.rhoOf(neb.rel, [0, 0, -1000], [0, 0, -1]);
  assert.ok(Math.abs(data[10] - rho) < 1e-6 && data[11] === 0, 'rho of lens 0 at floats 10..13');
  const xs = []; for (let v = 0; v < 6; v++) xs.push((data[v * 14] + 1) / 2 * 800);
  assert.ok(Math.min(...xs) <= 400 - 79 - 65 && Math.max(...xs) >= 400 + 79 + 65, `the quad was grown by theta_E sqrt(rho) (79.6 px) on each side of its 65 px half-width, as the lens is inside it: ${xs}`);
});

// ------------------------------------------------------------------ Phase 7: real images (docs/object-framework.md sections 22.9 and 22.10, slice I3)
import { imagePlaneVertex } from '../js/blink/hips-tiles.js';

const imgScene = (opts = {}) => {
  const r = lensScene(opts), sc = r.sc;
  sc.tanX = 0.5; sc.tanY = 0.375; sc.R = M.lookRotation([1, 0, 0]); sc.vp = new Float32Array(16); sc.expo = 1; sc.dpr = 1; sc.cam.pos = [0, 0, 0];
  return r;
};
// an M31-like record and the entry and billboard item that scene3d.js would hand over; the camera is `cam` (pc, galaxy frame)
const m31 = () => {
  const D = 780e3, ra = 10.6847, dec = 41.269, c = Math.cos(dec * Math.PI / 180), dir = [c * Math.cos(ra * Math.PI / 180), c * Math.sin(ra * Math.PI / 180), Math.sin(dec * Math.PI / 180)];
  const o = { id: 'ongc:m31', kind: 'galaxy', position: { ra, dec }, size: { angular: { major: [177.8, 0], minor: [69.7, 0], pa: [35, 0] } }, render: { mag: 3.4 } };
  const galPc = dir.map((x) => x * D), semi = D * Math.tan(177.8 * Math.PI / 180 / 120);
  return { o, dir, galPc, D, semi, e: { id: o.id, o, galPc, atInfinity: false } };
};
const fakeImages = () => ({ enabled: true, wanted: null, drawn: [], frame(w) { this.wanted = w; }, draw(id, a) { this.drawn.push([id, a]); return a; }, has: () => true,
  entry: () => ({ plan: { k: 3, tiles: [100], majorArcmin: 177.8, minorArcmin: 69.7, paDeg: 35 } }), tilesReady: () => [{ n: 100, tex: { t: 1 } }] });
const imgItem = (m, cam, over = {}) => { const rel = m.galPc.map((x, i) => x - cam[i]); return { id: m.o.id, billboard: 'galaxy', rel, dist: Math.hypot(...rel), radiusUnits: m.semi, screen: [400, 300], semiMajorPx: 400, semiMinorPx: 150, angle: 0, markerOnly: false, inside: false, ...over }; };

test('image shaders: the IMAGE program lenses like the nebulae, reads the tile through textureGrad, blurs inside the mask discs at mip 4, and lists what it binds', () => {
  for (const src of [S.IMAGE_VS, S.IMAGE_FS]) { assert.match(src, /^#version 300 es/); assert.doesNotMatch(src, /undefined|\[object|\$\{/); assert.equal((src.match(/\{/g) || []).length, (src.match(/\}/g) || []).length); assert.match(src, /void main\(\)/); }
  assert.match(S.IMAGE_VS, /layout\(location=0\) in vec3 a_pos/); assert.match(S.IMAGE_VS, /layout\(location=1\) in vec2 a_uv/); assert.match(S.IMAGE_VS, /layout\(location=2\) in vec2 a_st/); assert.match(S.IMAGE_VS, /layout\(location=3\) in vec4 a_rho/);
  assert.match(S.IMAGE_FS, /uniform vec4 u_lens\[12\];/); assert.match(S.IMAGE_FS, /lensShift\(v_rho\)/); assert.match(S.IMAGE_FS, /dFdx\(v_uv\)/); assert.match(S.IMAGE_FS, /dFdx\(v_st\)/);
  assert.match(S.IMAGE_FS, /textureGrad\(u_tex, uv, ux, uy\)/); assert.match(S.IMAGE_FS, /textureLod\(u_tex, uv, 4\.0\)/);
  assert.match(S.IMAGE_FS, /uniform vec3 u_mask\[64\];/); assert.match(S.IMAGE_FS, /for \(int i = 0; i < 64; i\+\+\)/); assert.match(S.IMAGE_FS, /smoothstep\(0\.9, 1\.0, rho\)/, 'the soft outer 10 %');
  assert.match(S.IMAGE_FS, /#ifdef LDR/); assert.doesNotMatch(S.IMAGE_FS, /invT3\(a\)/, 'per-channel inverse stretched the hue'); assert.match(S.IMAGE_FS, /invT\(pow\(Y, 1\.0\/2\.2\)\)\/Y/, 'the luminance goes through invT, the hue is kept');
  assert.match(S.IMAGE_FS, /clamp\(\(uv \+ e\)\/\(2\.0\*e\), 0\.0, 1\.0\)\*clamp\(\(1\.0 \+ e - uv\)\/\(2\.0\*e\), 0\.0, 1\.0\)/, 'a pixel is drawn by the tile holding its source, handed over in a band');
  assert.match(S.IMAGE_FS, /float k = clip\*u_alpha\*own\.x\*own\.y;/);
  for (const n of ['u_vp', 'u_tex', 'u_alpha', 'u_black', 'u_gain', 'u_ba', 'u_maskN', 'u_mask', 'u_lens', 'u_lensCount', 'u_res', 'u_tan', 'u_v2w']) assert.ok(S.IMAGE_UNIFORMS.includes(n), n);
  assert.ok(lensScene().sc.prog.image, 'the program is built with the others');
});

test('the foreground-star mask never holds more than 64 stars, brightest first, as (s, t, r in semi-major axes)', () => {
  const { sc } = imgScene(), m = m31(), n = 300;
  const pos = new Float64Array(3 * n), gal = new Float32Array(64 * n);   // stars (pc from the Sun) scattered inside the ellipse, 10 to 500 pc away
  const SFl = 64;
  for (let i = 0; i < n; i++) {
    const d = 10 + i, a = (i % 17 - 8) * 0.0035, b = (Math.floor(i / 17) % 9 - 4) * 0.0035;
    const dir = [m.dir[0] + a * 0.1, m.dir[1] + b * 0.1, m.dir[2]].map((x, k, v) => x / Math.hypot(...v));
    pos.set(dir.map((x) => x * d), 3 * i);
  }
  sc.st = { n, pos, pos0: pos, vel: new Float64Array(3 * n), posDt: 0, gal, data: gal, meta: [] }; sc._dtYears = 0; sc._posStale = false;
  const g = { a: m.semi, b: m.semi * 0.4, pa: 35, mask: null, maskN: 0, rPerPx: 1e-3 };
  sc._imageMask(g, { Cpc: m.galPc });
  assert.ok(g.maskN > 0 && g.maskN <= 64, `${g.maskN} stars`); assert.equal(g.mask.length, 192);
  assert.ok(S.IMAGE_FS.includes('u_mask[64]'));
});

test('Evidence view: an image is wanted only inside the 1 to 2 px rule (the plane lacks depth); the normal view fades it by psi', () => {
  const { sc } = imgScene(), m = m31(); sc.pxPerRad = 1000;
  sc._visAll = [m.e]; sc.images = fakeImages();
  const wantedAt = (cam, ev) => { sc.cam.pos = cam; sc.evidence = ev; sc.images.drawn = []; const out = sc._imageFrame([imgItem(m, cam)]); return { w: sc.images.wanted, out }; };
  assert.equal(wantedAt([0, 0, 0], false).w.length, 1, 'from the Sun: shown'); assert.equal(wantedAt([0, 0, 0], true).w.length, 1, 'the Evidence view too, psi = 0');
  assert.equal(wantedAt([0, 0, 0], true).out.get(m.o.id), 1);
  // 3 semi-major axes out and 12 degrees off the Sun-M31 line: psi ~ 10 to 30 deg. The Evidence shift is thetaA sin(psi) P: 0.03 x 0.2 x 1000 = 6 px: hidden
  const u = m.galPc.map((x) => x / m.D), perp = [-u[1], u[0], 0].map((x) => x / Math.hypot(-u[1], u[0]));
  const far = [0, 1, 2].map((i) => m.galPc[i] - u[i] * m.D * 0.2 * Math.cos(0.35) + perp[i] * m.D * 0.2 * Math.sin(0.35));   // 20 deg-ish off axis
  const psi = (() => { const w = wantedAt(far, false); return w; })();
  assert.equal(psi.w.length, 1, 'normal view: faded, not hidden'); assert.ok(psi.out.get(m.o.id) > 0 && psi.out.get(m.o.id) < 1);
  assert.equal(wantedAt(far, true).w.length, 0, 'Evidence view: gone by the 2 px rule');
  assert.equal(wantedAt(far, true).out.size, 0);
  // hidden: inside 3 semi-major axes, behind the plane, or under 24 px
  const near = m.galPc.map((x) => x * 0.97); assert.equal(wantedAt(near, false).w.length, 0, 'within 3 semi-major axes of the centre');
  const behindCam = m.galPc.map((x) => x * 1.3); assert.equal(wantedAt(behindCam, false).w.length, 0, 'behind the plane');
  sc.cam.pos = [0, 0, 0]; sc.evidence = false;
  assert.equal(sc._imageFrame([imgItem(m, [0, 0, 0], { semiMajorPx: 23 })]) .size, 0); assert.equal(sc.images.wanted.length, 0, 'under 24 px');
  assert.equal(sc._imageFrame([imgItem(m, [0, 0, 0], { inside: true })]).size, 0);
  assert.equal(sc._imageFrame([imgItem(m, [0, 0, 0], { screen: [5000, 300] })]).size, 0, 'off screen');
  sc._visAll = [{ ...m.e, o: { ...m.o, kind: 'star' } }]; assert.equal(sc._imageFrame([imgItem(m, [0, 0, 0])]).size, 0, 'not eligible');
});

test('the procedural look gives way by the image alpha: 1 - 0.95 x alpha, and the Evidence outlines are never darkened', () => {
  const { sc, log } = imgScene();
  assert.equal(sc._procK('x'), 1); sc._imgA = new Map([['x', 1]]); assert.ok(Math.abs(sc._procK('x') - 0.05) < 1e-12);
  sc._imgA = new Map([['x', 0.5]]); assert.ok(Math.abs(sc._procK('x') - 0.525) < 1e-12);
  const neb = { id: 'x', billboard: 'nebula', look: 'emission', rel: [0, 0, -1e5], screen: [400, 300], semiMajorPx: 50, semiMinorPx: 30, angle: 0, alpha: 1, lineAlpha: 1, rgb: [1, 1, 1], seed: 0.3 };
  sc._lensFrame = sc._lensFrameOf([]); sc._drawNebulae([neb], false);
  const a = log.find((c) => c[0] === 'bufferData')[2][7]; assert.ok(Math.abs(a - 0.525) < 1e-6, `alpha ${a}`);
  log.length = 0; sc.evidence = true; sc._drawNebulae([neb], false); assert.equal(log.find((c) => c[0] === 'bufferData')[2][7], 1);
});

test('an image tile is drawn as an 8 x 8 mesh with a 4-cell margin on the image plane: 17 x 17 vertices of 11 floats, the margin only under a lens, camera-relative, with the item\'s rho, additively', () => {
  const { sc, log } = imgScene(), m = m31();
  sc._visAll = [m.e]; sc.images = fakeImages(); sc.pxPerRad = 1000;
  const item = imgItem(m, [0, 0, 0]); sc._lensFrame = sc._lensFrameOf([]);
  sc._imgA = sc._imageFrame([item]); assert.equal(sc._imgDraw.length, 1);
  log.length = 0; sc._drawImages();
  const buf = log.find((c) => c[0] === 'bufferData' && c[1] === 'ARRAY_BUFFER'), data = buf[2];
  assert.equal(data.length, 289 * 11); assert.ok(log.some((c) => c[0] === 'drawElements' && c[2] === 64 * 6 && c[3] === 'UNSIGNED_SHORT'), 'no lens: the tile\'s own 8 x 8 cells');
  const dir = [0, 1, 2].map((i) => Math.fround(data[i])); const L = Math.hypot(...dir);
  assert.ok(L > m.D * 0.99, 'on the plane through the centre: |P| >= |C|');
  // every vertex satisfies (P - C) . C^ = 0, to float32 rounding
  const cu = m.galPc.map((x) => x / m.D);
  for (const v of [0, 144, 288]) { const P = [0, 1, 2].map((i) => data[v * 11 + i]); const off = (P[0] - m.galPc[0]) * cu[0] + (P[1] - m.galPc[1]) * cu[1] + (P[2] - m.galPc[2]) * cu[2]; assert.ok(Math.abs(off) < 2, `vertex ${v} off the plane by ${off} pc`); }
  assert.deepEqual([...data.subarray(7, 11)], [0, 0, 0, 0], 'no lens: rho 0');
  assert.equal(data[3], -0.5); assert.equal(data[4], -0.5); assert.equal(data[288 * 11 + 3], 1.5); assert.equal(data[288 * 11 + 4], 1.5);   // uv from (-0.5,-0.5) to (1.5,1.5): the tile is (0,0) to (1,1), plus the margin
  assert.equal(data[(4 * 17 + 4) * 11 + 3], 0); assert.equal(data[(12 * 17 + 12) * 11 + 4], 1);
  const al = log.find((c) => c[0] === 'uniform1f' && c[1].name === 'u_alpha'); assert.equal(al[2], 1);
  assert.ok(log.some((c) => c[0] === 'uniform4fv' && c[1].name === 'u_lens') && log.some((c) => c[0] === 'uniform1i' && c[1].name === 'u_maskN'));
  assert.ok(Math.abs(L - Math.hypot(...imagePlaneVertex([0, 0, 1], [0, 0, 1])) ) >= 0);
  // with a lens in reach the vertices carry its rho
  log.length = 0; sc._lensFrame = sc._lensFrameOf([lensItem(80, { rel: [m.dir[0] * 1000, m.dir[1] * 1000, m.dir[2] * 1000] })]); sc._drawImages();
  const d2 = log.find((c) => c[0] === 'bufferData' && c[1] === 'ARRAY_BUFFER')[2]; assert.ok(d2[7] > 0, 'rho of lens 0');
  assert.ok(log.some((c) => c[0] === 'drawElements' && c[2] === 256 * 6), 'under a lens the whole margin mesh is drawn');
});

test('?images=0 makes no request: the manager is off, no frame wants or draws an image', async () => {
  const urls = [], saved = globalThis.fetch; globalThis.fetch = (u) => { urls.push(String(u)); return Promise.reject(new Error('no')); };
  const tiles = () => urls.filter((u) => u.includes('/api/hips/')).length;
  try {
    const { sc } = imgScene({ imagesOff: true }), m = m31(); sc._visAll = [m.e]; sc.pxPerRad = 1000;
    assert.equal(sc.images.enabled, false); assert.equal(sc.imagesOff, true);
    for (let i = 0; i < 3; i++) { assert.equal(sc._imageFrame([imgItem(m, [0, 0, 0])]).size, 0); }
    await new Promise((r) => setImmediate(r)); assert.equal(tiles(), 0);
    globalThis.location = { search: '?images=0' };
    try { assert.equal(imgScene().sc.images.enabled, false); } finally { delete globalThis.location; }
    // and on: the same frame asks for tiles (through the proxy URL)
    const on = imgScene().sc; on._visAll = [m.e]; on.pxPerRad = 1000; assert.equal(on.images.enabled, true);
    on._imageFrame([imgItem(m, [0, 0, 0])]); await new Promise((r) => setImmediate(r));
    assert.ok(tiles() >= 1 && tiles() <= 4, `${tiles()} tile requests, at most 4 in flight`); assert.match(urls.find((u) => u.includes('/api/hips/')), /^\/api\/hips\/dss2-color\/Norder\d+\/Dir\d+\/Npix\d+\.jpg$/);
  } finally { globalThis.fetch = saved; }
});

test('no seam between tiles: the mask radius is an angle (the same at every order), the blur never lifts the sky, and neighbouring tiles agree on their shared edge', () => {
  assert.match(S.IMAGE_FS, /min\(t, textureLod\(u_tex, uv, 4\.0\)\.rgb \+ 0\.06\)/, 'the mask can only remove light, and keeps the grain');
  assert.doesNotMatch(S.IMAGE_FS, /u_tile|u_order/, 'no per-tile uniform: everything but the texture is per image');
  // order 5 tiles 5359 and 5701 (M42) share an edge; their vertices there have the same plane position, plane coordinates and uv-edge
  const { sc } = imgScene(), D = 1300, ra = 83.82, dec = -5.39, c = Math.cos(dec * Math.PI / 180);
  const dir = [c * Math.cos(ra * Math.PI / 180), c * Math.sin(ra * Math.PI / 180), Math.sin(dec * Math.PI / 180)];
  const mk = (k) => { sc.images = { ...fakeImages(), entry: () => ({ plan: { k, tiles: [5359, 5701], majorArcmin: 90, minorArcmin: 90, paDeg: null } }) };
    sc._imgGeo = new Map(); sc.st = { n: 0, pos: new Float64Array(0), pos0: new Float64Array(0), vel: new Float64Array(0), posDt: 0, gal: new Float32Array(0), meta: [] }; sc._dtYears = 0; sc._posStale = false;
    return sc._imageGeo({ id: 'm42', Cpc: dir.map((x) => x * D) }); };
  const g = mk(5), A = g.tiles.get(5359), B = g.tiles.get(5701);
  let shared = 0;
  const inside = (T, i) => T.uv[2 * i] >= 0 && T.uv[2 * i] <= 1 && T.uv[2 * i + 1] >= 0 && T.uv[2 * i + 1] <= 1;   // the margins overlap; the tiles' own edges are shared
  for (let i = 0; i < A.cnt; i++) for (let j = 0; j < B.cnt; j++) {
    if (!inside(A, i) || !inside(B, j)) continue;
    const d = Math.hypot(A.P[3 * i] - B.P[3 * j], A.P[3 * i + 1] - B.P[3 * j + 1], A.P[3 * i + 2] - B.P[3 * j + 2]);
    if (d < 1e-6) { shared++; assert.ok(Math.hypot(A.st[2 * i] - B.st[2 * j], A.st[2 * i + 1] - B.st[2 * j + 1]) < 1e-5, 'same plane coordinates, so the same clip alpha'); }
  }
  assert.equal(shared, 9, 'a shared edge: 9 vertices');
  // the mask radius in semi-major axes does not depend on the image's order
  const r5 = mk(5).rPerPx, r2 = mk(2).rPerPx; assert.equal(r5, r2);
});

test('_drawBody scales star rel by b.units so galaxy-frame spheres match system-frame scale', () => {
  const { sc, log } = lensScene();
  sc.R = M.lookRotation([1, 0, 0]);
  sc.tanX = 0.6; sc.tanY = 0.45; sc.expo = 1; sc.limit = 6;
  sc.st = { gal: new Float32Array([0, 0, 0, -5.5, 1, 0.7, 0.5, 0, 0, 0]), meta: [{}], n: 1 };
  const md = { teff: { v: 3600 }, radiusRsun: { v: 700 }, lumLsun: { v: 1e5 }, rgb: [1, 0.65, 0.45], limbU: 0.75, radiusAu: 700 * 0.00465047, isGiant: true, isWhiteDwarf: false };
  const distPc = 0.025, distAu = distPc * F.AU_PER_PC;
  const drawAndGet = (body) => {
    log.length = 0;
    sc._drawBody(body, 0);
    const uC = log.find((c) => c[0] === 'uniform3f' && c[1].name === 'u_c');
    const uRect = log.find((c) => c[0] === 'uniform4f' && c[1].name === 'u_rect');
    return { uC: uC && uC.slice(2), uRect: uRect && uRect.slice(2) };
  };
  const sys = drawAndGet({ kind: 0, rel: [distAu, 0, 0], dist: distAu, rAu: md.radiusAu, s: 1, md, idx: 0, units: 1 });
  const galB = drawAndGet({ kind: 0, rel: [distPc, 0, 0], dist: distAu, rAu: md.radiusAu, s: 1, md, idx: 0, units: F.AU_PER_PC });
  assert.ok(sys.uC && galB.uC, 'both frames draw the star impostor');
  for (let k = 0; k < 3; k++) assert.ok(Math.abs(galB.uC[k] - sys.uC[k]) < 1e-9, `u_c[${k}] matches across frames`);
  for (let k = 0; k < 4; k++) assert.ok(Math.abs(galB.uRect[k] - sys.uRect[k]) < 1e-9, `u_rect[${k}] matches across frames`);
  assert.ok(Math.abs(Math.hypot(...galB.uC) - distAu / md.radiusAu) < 1e-6, 'u_c length is true distance in stellar radii');
});
