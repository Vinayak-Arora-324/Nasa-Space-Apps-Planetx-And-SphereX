// A searched object in the 3D view (docs/object-framework.md section 24.5): Scene3D.selectTarget picks the first id it has and flies
// autopilot straight to it, star selection and autopilot survive star list rebuilds and hip->gdr3 deduplication, a solar-system body
// (including the Sun) switches to the Solar system scene and flies there, and user takeover prevents hijacking the camera.
// Scene3D is built on a WebGL stub (no GPU needed), as in scene3d-stars.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = { addEventListener() {}, removeEventListener() {}, devicePixelRatio: 1 };
globalThis.document = { addEventListener() {}, removeEventListener() {} };
globalThis.fetch = () => Promise.reject(new Error('offline'));
const { Scene3D } = await import('../js/blink/scene3d.js');
import { radecToXyz } from '../js/blink/scene3d-math.js';
import * as F from '../js/blink/scene3d-frames.js';

const glStub = new Proxy({}, { get: (t, k) => {
  if (k in t) return t[k];
  if (/^[A-Z_0-9]+$/.test(String(k))) return 1;
  if (k === 'getShaderParameter' || k === 'getProgramParameter') return () => true;
  if (k === 'getExtension') return () => null;
  return () => ({});
}, set: (t, k, v) => { t[k] = v; return true; } });
const el = () => ({ addEventListener() {}, removeEventListener() {}, getContext: (n) => (n === 'webgl2' ? glStub : {}), style: {}, classList: { toggle() {}, add() {} },
  matches: () => false, hidden: true, getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }), width: 800, height: 600, clientWidth: 800, clientHeight: 600 });
const scene = (ra = 346.6, dec = -5.04) => new Scene3D({ canvas: el(), labels: el(), card: el(), ra, dec, radius: 3 });

const FIELDS = ['id', 'x', 'y', 'z', 'abs_g', 'bp_rp', 'd_lo', 'd_hi', 'pmra', 'pmdec', 'rv'];
const row = (id, xyz, absG = 13.2) => [id, ...xyz, absG, 2.8, 1.8, 1.9, 0, 0, 0];
const gaia = (rows) => ({ epoch: 2016, fields: FIELDS, rows });
const HOST = '2635476908753563008', hostXyz = radecToXyz(346.6263919, -5.0434618, 12.43);
const objects = (objs) => ({ schema: 'space-maps.objects/1', query: { ra: 346.6, dec: -5, radius: 3, mjd: 61000, kinds: [] }, objects: objs, kinds: {}, sources: [] });
const EXO = { id: 'nea:T b', kind: 'exoplanet', name: 'T b', designations: [], host: 'gdr3:' + HOST, parent: 'gdr3:' + HOST,
  position: { model: 'orbit', host_radec: [346.6, -5], phase_known: true, tier: 'illustrative', src: 't', elements: { period_d: { v: 1.5, unit: 'd', src: 't', tier: 'measured' }, a_au: { v: 0.0115, unit: 'au', src: 't', tier: 'catalogue' }, e: { v: 0.006, src: 't', tier: 'measured' }, i_deg: { v: 89.7, src: 't', tier: 'measured' }, omega_deg: { v: 336, src: 't', tier: 'measured' }, t_conj_mjd: { v: 57322, src: 't', tier: 'measured' }, t_peri_mjd: null, node_deg: null } },
  in_cone: true, size: null, props: {}, provenance: { source: 't' }, evidence: 'illustrative', render: { mag: 17 } };
const OGLE_HOST = { id: 'neahost:OGLE-2014-BLG-0124L', kind: 'star', name: 'OGLE-2014-BLG-0124L', designations: [], host: null, parent: null,
  position: { model: 'fixed', ra: 270.6217083, dec: -28.39625, dist: { v: 3500, lo: 3300, hi: 3700, unit: 'pc', src: 't', tier: 'derived' }, method: 'lens-model', epoch: null },
  in_cone: true, size: null, props: { mass: { v: 0.9, unit: 'Msun', src: 't', tier: 'derived' } }, provenance: { source: 't' }, evidence: 'derived', render: {} };
const NEBULA = { id: 'ongc:NGC1976', kind: 'nebula', name: 'Orion Nebula', designations: ['M 42'], host: null, parent: null,
  position: { model: 'fixed', ra: 83.82, dec: -5.39, dist: { v: 412, unit: 'pc', src: 't', tier: 'measured' }, method: 'maser', epoch: null },
  in_cone: true, size: { angular: { major: { v: 1.0, unit: 'deg', src: 't', tier: 'catalogue' } }, radius: null }, props: { subtype: { v: 'HII', src: 't', tier: 'catalogue' } }, provenance: { source: 't' }, evidence: 'measured', render: {} };
const planet = (name, xyz) => ({ id: `ss:${name.toLowerCase()}`, kind: 'planet', name, designations: [], host: 'ss:sun', parent: 'ss:sun',
  position: { model: 'state', mjd: 61000, xyz_au: xyz, geo: { ra: 0, dec: 0, dist_au: 1 }, method: 'ephemeris', src: 't', tier: 'measured' },
  in_cone: false, size: null, props: {}, provenance: { source: 't' }, evidence: 'measured', render: {} });
const sunRec = () => ({ id: 'ss:sun', kind: 'sun', name: 'Sun', designations: [], host: 'ss:sun', parent: null,
  position: { model: 'state', mjd: 61000, xyz_au: [0, 0, 0], geo: { ra: 0, dec: 0, dist_au: 1 }, method: 'ephemeris', src: 't', tier: 'measured' },
  in_cone: false, size: null, props: {}, provenance: { source: 't' }, evidence: 'measured', render: {} });

test('nothing loaded yet: no selection, so the page tries again after the next load', () => {
  const sc = scene();
  assert.equal(sc.selectTarget(['gdr3:' + HOST]), null);
  assert.equal(sc.selectTarget([]), null);
  assert.equal(sc.sel, null);
  assert.equal(sc.ap, null);
});

test('a Gaia star is selected by its key, starts autopilot, and cancels any pending intro', () => {
  const sc = scene(); sc.intro(4); sc.setGaia(gaia([row(HOST, hostXyz)]));
  assert.equal(sc.selectTarget(['hip:999999', 'gdr3:' + HOST]), 'star');
  assert.equal(sc.sel.kind, 'star'); assert.equal(sc.sel.id, 'gdr3:' + HOST);
  assert.equal(sc.sel.idx, sc._starIdx('gdr3:' + HOST));
  assert.equal(sc.ap?.type, 'star');
  assert.equal(sc.ap.sel.id, 'gdr3:' + HOST);
  assert.equal(sc.introActive, false);
});

test('star selection and autopilot follow the key when the star list is rebuilt (Gaia arriving after objects)', () => {
  const sc = scene(270.6217083, -28.39625);
  assert.ok(sc.setObjects(objects([planet('Earth', [1, 0, 0]), OGLE_HOST])).ok);
  assert.equal(sc.selectTarget(['neahost:OGLE-2014-BLG-0124L']), 'star');
  assert.equal(sc.ap?.type, 'star');
  const beforeIdx = sc.sel.idx;
  // Gaia stars arrive mid-flight and shift indices
  sc.setGaia(gaia([row('1', [1, 2, 3]), row('2', [2, 3, 4]), row('3', [3, 4, 5])]));
  assert.ok(sc.sel, 'still selected');
  assert.equal(sc.sel.id, 'neahost:OGLE-2014-BLG-0124L');
  assert.notEqual(sc.sel.idx, beforeIdx);
  assert.equal(sc.sel.idx, sc._starIdx('neahost:OGLE-2014-BLG-0124L'));
  assert.equal(sc.ap?.type, 'star', 'autopilot keeps flying');
  assert.equal(sc.ap.sel.idx, sc.sel.idx);
  // Stepping autopilot carries the camera right up to OGLE-2014-BLG-0124L
  for (let i = 0; i < 400 && sc.ap; i++) {
    sc._stepAutopilot(0.05);
    const sw = F.stepFrame(sc.cam, sc._scan());
    if (sw) sc._onFrameChange(sw, sc.cam.frame);
  }
  assert.equal(sc.ap, null);
  assert.equal(sc.cam.frame, 'system');
  assert.equal(sc.cam.host.key, 'neahost:OGLE-2014-BLG-0124L');
});

test('a star selection and autopilot drop cleanly when the star is removed from the list', () => {
  const sc = scene(); sc.setGaia(gaia([row(HOST, hostXyz)]));
  sc.selectTarget(['gdr3:' + HOST]);
  assert.equal(sc.ap?.type, 'star');
  sc.setGaia(gaia([row('1', [1, 2, 3])]));
  assert.equal(sc.sel, null);
  assert.equal(sc.ap, null);
});

test('a bright Hipparcos star migrates to its matching Gaia star without breaking selection or autopilot', () => {
  const sc = scene(10, 20);
  const xyz = radecToXyz(10, 20, 50);
  const absG = 5 - 5 * Math.log10(50 / 10);
  sc.setContext([{ hip: 12345, name: 'Test Star', ra: 10, dec: 20, d: 50, vmag: 5, absMag: absG, bpRp: 0.5, pmra: 0, pmdec: 0, rv: 0, epoch: 1991.25 }]);
  assert.equal(sc.selectTarget(['hip:12345']), 'star');
  assert.equal(sc.sel.id, 'hip:12345');
  assert.equal(sc.ap?.type, 'star');
  // Gaia cone arrives with the same star (slightly refined distance)
  sc.setGaia(gaia([row('999888', radecToXyz(10, 20, 52), absG)]));
  assert.equal(sc.sel?.id, 'gdr3:999888');
  assert.equal(sc.ap?.type, 'star');
  assert.equal(sc.ap.sel.id, 'gdr3:999888');
});

test('a planet switches to the Solar system scene, selects it, and flies there', () => {
  const sc = scene();
  assert.ok(sc.setObjects(objects([planet('Earth', [1, 0, 0]), planet('Mars', [1.2, 0.8, 0.02])])).ok);
  assert.equal(sc.scene, 'stars');
  assert.equal(sc.selectTarget(['ss:mars']), 'solar');
  assert.equal(sc.scene, 'solar');
  assert.deepEqual({ kind: sc.sel.kind, id: sc.sel.id }, { kind: 'planet', id: 'ss:mars' });
  assert.equal(sc.ap?.type, 'object');
  assert.equal(sc.ap.sel.id, 'ss:mars');
});

test('the Sun waits while solar objects load, then switches to the Solar system scene and flies there', () => {
  const sc = scene();
  assert.equal(sc.selectTarget(['ss:sun'], { waitSolar: true }), null);
  assert.ok(sc.setObjects(objects([sunRec(), planet('Earth', [1, 0, 0])])).ok);
  assert.equal(sc.selectTarget(['ss:sun'], { waitSolar: false }), 'solar');
  assert.equal(sc.scene, 'solar');
  assert.equal(sc.sel.id, 'ss:sun');
  assert.equal(sc.ap?.type, 'star');
  assert.equal(sc.ap.sel.id, 'ss:sun');
});

test('an exoplanet selects itself (or its host) and starts flying via its host star', () => {
  const sc = scene(); sc.setGaia(gaia([row(HOST, hostXyz)]));
  assert.ok(sc.setObjects(objects([planet('Earth', [1, 0, 0]), EXO])).ok);
  const r = sc.selectTarget(['nea:T b']);
  assert.ok(r === 'object' || r === 'host', r);
  assert.equal(sc.ap?.type, 'star');
  assert.equal(sc.ap.sel.id, 'gdr3:' + HOST);
  if (r === 'host') assert.equal(sc.sel.id, 'gdr3:' + HOST);
  else { assert.equal(sc.sel.id, 'nea:T b'); assert.equal(sc.ap.then?.id, 'nea:T b'); }
});

test('a nebula is selected and starts galaxy-frame autopilot to it', () => {
  const sc = scene(83.82, -5.39);
  assert.ok(sc.setObjects(objects([planet('Earth', [1, 0, 0]), NEBULA])).ok);
  assert.equal(sc.selectTarget(['ongc:NGC1976']), 'object');
  assert.equal(sc.sel.id, 'ongc:NGC1976');
  assert.equal(sc.ap?.type, 'galaxy');
  assert.equal(sc.ap.sel.id, 'ongc:NGC1976');
});

test('user takeover or go:false keeps selectTarget from hijacking the camera', () => {
  const sc1 = scene(); sc1.setGaia(gaia([row(HOST, hostXyz)]));
  assert.equal(sc1.selectTarget(['gdr3:' + HOST], { go: false }), 'star');
  assert.equal(sc1.ap, null);

  const sc2 = scene(); sc2.setGaia(gaia([row(HOST, hostXyz)]));
  sc2.resetView(); // user-initiated action sets userMoved
  assert.equal(sc2.userMoved, true);
  assert.equal(sc2.selectTarget(['gdr3:' + HOST]), 'star');
  assert.equal(sc2.ap, null);
});

const smallBody = (id, kind, name, xyz) => ({
  id, kind, name, designations: [], host: 'ss:sun', parent: 'ss:sun',
  position: { model: 'state', mjd: 61000, xyz_au: xyz, geo: { ra: 0, dec: 0, dist_au: 2 }, method: 'orbit-propagation', src: 'skybot', tier: 'catalogue' },
  in_cone: true, size: null, props: {}, provenance: { source: 'skybot' }, evidence: 'measured', render: { mag: 7 },
});
const wave = (objs, kinds) => ({
  schema: 'space-maps.objects/1',
  query: { ra: 346.6, dec: -5, radius: 3, mjd: 61000, kinds: Object.keys(kinds) },
  objects: objs, kinds, sources: [],
});

test('two-wave objects: Wave 1 flies straight to Neptune and Wave 2 merges small bodies without resetting camera or autopilot', () => {
  const sc = scene(1.69, -0.78);
  assert.ok(sc.setObjects(wave([planet('Earth', [1, 0, 0]), planet('Neptune', [29.8, 1.78, -0.01])], { planet: { status: 'ok', count: 2 } })).ok);
  assert.equal(sc.selectTarget(['ss:neptune']), 'solar');
  assert.equal(sc.scene, 'solar');
  assert.equal(sc.ap?.type, 'object');
  assert.equal(sc.ap.sel.id, 'ss:neptune');
  // Advance autopilot partway
  for (let i = 0; i < 30; i++) sc._stepAutopilot(0.05);
  const midPos = sc.cam.pos.slice();
  // Wave 2 (SkyBoT small bodies) arrives later and merges
  assert.ok(sc.setObjects(wave([smallBody('mp:1', 'dwarf_planet', '1 Ceres', [2.7, 0.3, 0.1])], { dwarf_planet: { status: 'ok', count: 1 }, asteroid: { status: 'ok', count: 0 }, comet: { status: 'ok', count: 0 } }), { merge: true }).ok);
  assert.equal(sc.scene, 'solar');
  assert.deepEqual(sc.cam.pos, midPos, 'camera was not reset back to Earth');
  assert.equal(sc.sel?.id, 'ss:neptune', 'selection preserved');
  assert.equal(sc.ap?.type, 'object', 'autopilot preserved');
  assert.equal(sc.ap.sel.id, 'ss:neptune');
  assert.equal(sc.store.get('mp:1')?.name, '1 Ceres', 'small body merged into store');
});

test('two-wave objects: searching for a small body waits for Wave 2, then switches to Solar system and flies there', () => {
  const sc = scene();
  assert.ok(sc.setObjects(wave([planet('Earth', [1, 0, 0])], { planet: { status: 'ok', count: 1 } })).ok);
  assert.equal(sc.selectTarget(['mp:1']), null);
  assert.equal(sc.scene, 'stars');
  assert.ok(sc.setObjects(wave([smallBody('mp:1', 'dwarf_planet', '1 Ceres', [2.7, 0.3, 0.1])], { dwarf_planet: { status: 'ok', count: 1 } }), { merge: true }).ok);
  assert.equal(sc.selectTarget(['mp:1']), 'solar');
  assert.equal(sc.scene, 'solar');
  assert.equal(sc.sel?.id, 'mp:1');
  assert.equal(sc.ap?.type, 'object');
  assert.equal(sc.ap.sel.id, 'mp:1');
});

test('hasTarget checks availability without mutating state, and force:true flies even after userMoved (including across scenes)', () => {
  const sc = scene(83.82, -5.39);
  assert.equal(sc.hasTarget(['ongc:NGC1976']), false);
  assert.ok(sc.setObjects(wave([planet('Earth', [1, 0, 0]), NEBULA], { planet: { status: 'ok', count: 1 }, nebula: { status: 'ok', count: 1 } })).ok);
  // User manually switched to Solar system scene before target flight
  sc.setScene('solar');
  assert.equal(sc.userMoved, true);
  assert.equal(sc.scene, 'solar');
  assert.equal(sc.hasTarget(['ongc:NGC1976']), true);
  assert.equal(sc.scene, 'solar', 'hasTarget did not switch scenes');
  assert.equal(sc.sel, null, 'hasTarget did not mutate selection');
  assert.equal(sc.ap, null, 'hasTarget did not start autopilot');
  // Explicit click on "Go to Orion Nebula" uses force:true
  assert.equal(sc.selectTarget(['ongc:NGC1976'], { go: true, force: true }), 'object');
  assert.equal(sc.scene, 'stars');
  assert.equal(sc.sel?.id, 'ongc:NGC1976');
  assert.equal(sc.ap?.type, 'galaxy');
});

test('refined userMoved: right-click or touch tap on empty sky does not cancel auto-fly, while touch drag or left-click does', () => {
  const sc = scene();
  // Right-click on canvas should not set userMoved
  sc._pdown({ pointerType: 'mouse', button: 2, clientX: 400, clientY: 300 });
  assert.equal(sc.userMoved, false);
  // Touch tap on empty sky should not set userMoved
  sc._pdown({ pointerType: 'touch', pointerId: 1, clientX: 400, clientY: 300 });
  sc._pup({ pointerType: 'touch', pointerId: 1, clientX: 400, clientY: 300 });
  assert.equal(sc.userMoved, false);
  // Touch drag >= 8px sets userMoved
  sc._pdown({ pointerType: 'touch', pointerId: 2, clientX: 400, clientY: 300 });
  sc._pmove({ pointerType: 'touch', pointerId: 2, clientX: 420, clientY: 300 });
  sc._pup({ pointerType: 'touch', pointerId: 2, clientX: 420, clientY: 300 });
  assert.equal(sc.userMoved, true);

  const sc2 = scene();
  sc2._pdown({ pointerType: 'mouse', button: 0, clientX: 400, clientY: 300 });
  assert.equal(sc2.userMoved, true);
});

const stepToArrival = (sc, maxSteps = 500) => {
  for (let i = 0; i < maxSteps && sc.ap; i++) {
    sc._stepAutopilot(0.05);
    const prev = sc.cam.frame, sw = F.stepFrame(sc.cam, sc._scan());
    if (sw) sc._onFrameChange(sw, prev);
  }
};

test('flyThrough: Solar system (Neptune) -> Nebula flies continuously out of the Solar system to Orion Nebula without teleporting', () => {
  const sc = scene(1.69, -0.78);
  assert.ok(sc.setObjects(wave([planet('Earth', [1, 0, 0]), planet('Neptune', [29.8, 1.78, -0.01])], { planet: { status: 'ok', count: 2 } })).ok);
  assert.equal(sc.selectTarget(['ss:neptune']), 'solar');
  stepToArrival(sc);
  assert.equal(sc.scene, 'solar');
  const nepCam = sc.cam.pos.slice();
  assert.ok(Math.hypot(nepCam[0] - 29.8, nepCam[1] - 1.78, nepCam[2] + 0.01) < 0.01, 'arrived at Neptune');

  // Retarget cone in-place to Orion Nebula and merge new local wave without resetting camera
  sc.retargetCone(83.82, -5.39, 3);
  assert.ok(sc.setObjects(wave([planet('Earth', [1, 0, 0]), planet('Neptune', [29.8, 1.78, -0.01]), NEBULA], { planet: { status: 'ok', count: 2 }, nebula: { status: 'ok', count: 1 } }), { merge: true, retarget: true }).ok);
  assert.deepEqual(sc.cam.pos, nepCam, 'retarget merge did not reset camera back to Earth');

  // Fly continuously from Neptune straight to Orion Nebula
  assert.equal(sc.selectTarget(['ongc:NGC1976'], { go: true, force: true, flyThrough: true }), 'object');
  assert.equal(sc.scene, 'solar', 'starts flight right from Neptune without teleporting');
  assert.equal(sc.ap?.type, 'galaxy');
  stepToArrival(sc);
  assert.equal(sc.ap, null);
  assert.equal(sc.cam.frame, 'galaxy', 'exited Solar system automatically mid-flight');
  const nebPc = sc.store.placement('ongc:NGC1976').galPc;
  const distToNeb = Math.hypot(sc.cam.pos[0] - nebPc[0], sc.cam.pos[1] - nebPc[1], sc.cam.pos[2] - nebPc[2]);
  assert.ok(distToNeb < 20, `arrived near Orion Nebula (dist=${distToNeb} pc)`);
});

test('flyThrough: Deep space (Orion Nebula) -> Neptune flies continuously into the Solar system and stops at Neptune', () => {
  const sc = scene(83.82, -5.39);
  assert.ok(sc.setObjects(wave([planet('Earth', [1, 0, 0]), planet('Neptune', [29.8, 1.78, -0.01]), NEBULA], { planet: { status: 'ok', count: 2 }, nebula: { status: 'ok', count: 1 } })).ok);
  assert.equal(sc.selectTarget(['ongc:NGC1976']), 'object');
  stepToArrival(sc);
  assert.equal(sc.cam.frame, 'galaxy');
  const startPc = sc.cam.pos.slice();
  assert.ok(Math.hypot(...startPc) > 300, 'camera is out near Orion Nebula');

  assert.equal(sc.selectTarget(['ss:neptune'], { go: true, force: true, flyThrough: true }), 'solar');
  assert.equal(sc.ap?.type, 'world-object');
  assert.equal(sc.cam.frame, 'galaxy', 'does not teleport back to Earth');
  assert.deepEqual(sc.cam.pos, startPc);

  stepToArrival(sc);
  assert.equal(sc.ap, null);
  assert.equal(sc.scene, 'solar', 'entered Solar system frame automatically on approach');
  assert.equal(sc.sel?.id, 'ss:neptune');
  const dAu = Math.hypot(sc.cam.pos[0] - 29.8, sc.cam.pos[1] - 1.78, sc.cam.pos[2] + 0.01);
  assert.ok(dAu < 0.01, `arrived at Neptune (d=${dAu} AU)`);
});

test('flyThrough: Planet -> Planet flies directly from Neptune to Mars without snapping to Earth', () => {
  const sc = scene();
  assert.ok(sc.setObjects(wave([planet('Earth', [1, 0, 0]), planet('Mars', [1.2, 0.8, 0.02]), planet('Neptune', [29.8, 1.78, -0.01])], { planet: { status: 'ok', count: 3 } })).ok);
  sc.selectTarget(['ss:neptune']);
  stepToArrival(sc);
  const fromNep = sc.cam.pos.slice();
  assert.equal(sc.selectTarget(['ss:mars'], { go: true, force: true, flyThrough: true }), 'object');
  assert.equal(sc.ap?.type, 'object');
  assert.deepEqual(sc.ap.obj.from, fromNep, 'flight departs directly from Neptune, not Earth');
  stepToArrival(sc);
  assert.ok(Math.hypot(sc.cam.pos[0] - 1.2, sc.cam.pos[1] - 0.8, sc.cam.pos[2] - 0.02) < 0.01);
});

test('Scene3D._key ignores flight shortcuts while focus is in an input or contentEditable element', () => {
  const sc = scene();
  sc.setGaia(gaia([row(HOST, hostXyz)]));
  sc.selectTarget(['gdr3:' + HOST]);
  assert.equal(sc.ap?.type, 'star');
  for (const code of ['KeyW', 'KeyH', 'Tab', 'KeyG', 'Escape']) {
    sc._key({ code, target: { tagName: 'INPUT' }, preventDefault() {} }, true);
    sc._key({ code, target: { tagName: 'DIV', isContentEditable: true }, preventDefault() {} }, true);
  }
  assert.equal(sc.userMoved, false, 'typing in search input does not set userMoved');
  assert.equal(sc.ap?.type, 'star', 'typing in search input does not cancel autopilot');
});
