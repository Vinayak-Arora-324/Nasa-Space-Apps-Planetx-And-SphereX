// A searched object in the 3D view (docs/object-framework.md section 24.5): Scene3D.selectTarget picks the first id it has, a star selection
// survives the star list being rebuilt, a solar-system body switches to the Solar system scene, and a hosted record falls back to its host star.
// Scene3D is built on a WebGL stub (no GPU needed), as in scene3d-stars.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = { addEventListener() {}, removeEventListener() {}, devicePixelRatio: 1 };
globalThis.document = { addEventListener() {}, removeEventListener() {} };
globalThis.fetch = () => Promise.reject(new Error('offline'));
const { Scene3D } = await import('../js/blink/scene3d.js');
import { radecToXyz } from '../js/blink/scene3d-math.js';

const glStub = new Proxy({}, { get: (t, k) => {
  if (k in t) return t[k];
  if (/^[A-Z_0-9]+$/.test(String(k))) return 1;
  if (k === 'getShaderParameter' || k === 'getProgramParameter') return () => true;
  if (k === 'getExtension') return () => null;
  return () => ({});
}, set: (t, k, v) => { t[k] = v; return true; } });
const el = () => ({ addEventListener() {}, removeEventListener() {}, getContext: (n) => (n === 'webgl2' ? glStub : {}), style: {}, classList: { toggle() {}, add() {} },
  matches: () => false, hidden: true, getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }), width: 800, height: 600, clientWidth: 800, clientHeight: 600 });
const scene = () => new Scene3D({ canvas: el(), labels: el(), card: el(), ra: 346.6, dec: -5.04, radius: 3 });

const FIELDS = ['id', 'x', 'y', 'z', 'abs_g', 'bp_rp', 'd_lo', 'd_hi', 'pmra', 'pmdec', 'rv'];
const row = (id, xyz) => [id, ...xyz, 13.2, 2.8, 1.8, 1.9, 0, 0, 0];
const gaia = (rows) => ({ epoch: 2016, fields: FIELDS, rows });
const HOST = '2635476908753563008', hostXyz = radecToXyz(346.6263919, -5.0434618, 12.43);
const objects = (objs) => ({ schema: 'space-maps.objects/1', query: { ra: 346.6, dec: -5, radius: 3, mjd: 61000, kinds: [] }, objects: objs, kinds: {}, sources: [] });
const EXO = { id: 'nea:T b', kind: 'exoplanet', name: 'T b', designations: [], host: 'gdr3:' + HOST, parent: 'gdr3:' + HOST,
  position: { model: 'orbit', host_radec: [346.6, -5], phase_known: true, tier: 'illustrative', src: 't', elements: { period_d: { v: 1.5, unit: 'd', src: 't', tier: 'measured' }, a_au: { v: 0.0115, unit: 'au', src: 't', tier: 'catalogue' }, e: { v: 0.006, src: 't', tier: 'measured' }, i_deg: { v: 89.7, src: 't', tier: 'measured' }, omega_deg: { v: 336, src: 't', tier: 'measured' }, t_conj_mjd: { v: 57322, src: 't', tier: 'measured' }, t_peri_mjd: null, node_deg: null } },
  in_cone: true, size: null, props: {}, provenance: { source: 't' }, evidence: 'illustrative', render: { mag: 17 } };
const planet = (name, xyz) => ({ id: `ss:${name.toLowerCase()}`, kind: 'planet', name, designations: [], host: 'ss:sun', parent: 'ss:sun',
  position: { model: 'state', mjd: 61000, xyz_au: xyz, geo: { ra: 0, dec: 0, dist_au: 1 }, method: 'ephemeris', src: 't', tier: 'measured' },
  in_cone: false, size: null, props: {}, provenance: { source: 't' }, evidence: 'measured', render: {} });

test('nothing loaded yet: no selection, so the page tries again after the next load', () => {
  const sc = scene();
  assert.equal(sc.selectTarget(['gdr3:' + HOST]), null);
  assert.equal(sc.selectTarget([]), null);
  assert.equal(sc.sel, null);
});

test('a Gaia star is selected by its key, the first id the view has wins', () => {
  const sc = scene(); sc.setGaia(gaia([row(HOST, hostXyz)]));
  assert.equal(sc.selectTarget(['hip:999999', 'gdr3:' + HOST]), 'star');
  assert.equal(sc.sel.kind, 'star'); assert.equal(sc.sel.id, 'gdr3:' + HOST);
  assert.equal(sc.sel.idx, sc._starIdx('gdr3:' + HOST));
});

test('a star selection follows its key when the star list is rebuilt (the Gaia stars arriving after the objects)', () => {
  const sc = scene(); sc.setGaia(gaia([row(HOST, hostXyz)]));
  sc.selectTarget(['gdr3:' + HOST]);
  sc.setGaia(gaia([row('1', [1, 2, 3]), row('2', [2, 3, 4]), row(HOST, hostXyz)]));   // the host's index moves
  assert.ok(sc.sel, 'still selected');
  assert.equal(sc.sel.id, 'gdr3:' + HOST); assert.equal(sc.sel.idx, sc._starIdx('gdr3:' + HOST));
  sc.setGaia(gaia([row('1', [1, 2, 3])]));                                             // and gone when the star is
  assert.equal(sc.sel, null);
});

test('a planet switches to the Solar system scene and is selected there', () => {
  const sc = scene();
  assert.ok(sc.setObjects(objects([planet('Earth', [1, 0, 0]), planet('Mars', [1.2, 0.8, 0.02])])).ok);
  assert.equal(sc.scene, 'stars');
  assert.equal(sc.selectTarget(['ss:mars']), 'solar');
  assert.equal(sc.scene, 'solar');
  assert.deepEqual({ kind: sc.sel.kind, id: sc.sel.id }, { kind: 'planet', id: 'ss:mars' });
});

test('an exoplanet is selected, or its host star when it is not drawn in this frame', () => {
  const sc = scene(); sc.setGaia(gaia([row(HOST, hostXyz)]));
  assert.ok(sc.setObjects(objects([planet('Earth', [1, 0, 0]), EXO])).ok);
  const r = sc.selectTarget(['nea:T b']);
  assert.ok(r === 'object' || r === 'host', r);
  if (r === 'host') assert.equal(sc.sel.id, 'gdr3:' + HOST);
  else assert.equal(sc.sel.id, 'nea:T b');
});
