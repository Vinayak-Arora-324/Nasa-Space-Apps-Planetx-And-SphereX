// Star motion in the 3D view (docs/object-framework.md section 21.6.2): the 10-float vertex, CPU positions at the clock's date, host refresh, context stars carried
// to 2016.0, payloads without motion columns, the time bar's line and the shared credits. Scene3D is built on a recording WebGL stub (no GPU needed).
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = { addEventListener() {}, removeEventListener() {}, devicePixelRatio: 1 };
globalThis.document = { addEventListener() {}, removeEventListener() {} };
globalThis.fetch = () => Promise.reject(new Error('offline'));
const { Scene3D } = await import('../js/blink/scene3d.js');
import * as ST from '../js/blink/scene3d-stars.js';
import { makeStar, makeStarAt, starPosAt } from '../js/blink/starmotion.js';
import { contextStars, radecToXyz } from '../js/blink/scene3d-math.js';
import { starsNotice, statusSegments } from '../js/blink/timebar.js';
import { jdFromCalendar } from '../js/blink/skytime.js';
import * as O from '../js/blink/scene3d-objects.js';
import * as R from '../js/blink/scene3d-registry.js';
import { AU_PER_PC } from '../js/blink/scene3d-frames.js';

const glStub = new Proxy({}, { get: (t, k) => {
  if (k in t) return t[k];
  if (/^[A-Z_0-9]+$/.test(String(k))) return 1;
  if (k === 'getShaderParameter' || k === 'getProgramParameter') return () => true;
  if (k === 'getExtension') return () => null;
  return () => ({});
}, set: (t, k, v) => { t[k] = v; return true; } });
const el = () => ({ addEventListener() {}, removeEventListener() {}, getContext: (n) => (n === 'webgl2' ? glStub : {}), style: {}, classList: { toggle() {}, add() {} },
  matches: () => false, hidden: true, getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }), width: 800, height: 600, clientWidth: 800, clientHeight: 600 });
const scene = () => new Scene3D({ canvas: el(), labels: el(), card: el(), ra: 269.45, dec: 4.69, radius: 3 });

const BARNARD = { id: '4472832130942575872', pmra: -801.551, pmdec: 10362.394, plx: 546.98, rv: -110.47, ra: 269.45, dec: 4.69 };
const bxyz = radecToXyz(BARNARD.ra, BARNARD.dec, 1000 / BARNARD.plx);
const FIELDS = ['id', 'x', 'y', 'z', 'abs_g', 'bp_rp', 'd_lo', 'd_hi', 'pmra', 'pmdec', 'rv'];
const row = (id, xyz, pmra, pmdec, rv) => [id, ...xyz, 13.2, 2.8, 1.8, 1.9, pmra, pmdec, rv];
const payload = (rows, fields = FIELDS) => ({ epoch: 2016, fields, rows });
const idxOf = (sc, key) => sc._starIdx(key);
const arcmin = (a, b) => Math.acos(Math.min(1, (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (Math.hypot(...a) * Math.hypot(...b)))) * 180 / Math.PI * 60;
const jdOfYear = (y) => 2451545 + (y - 2000) * 365.25;
const at = (sc, year) => { sc.clock.setJd(jdOfYear(year)); sc._setStarDate(); };

test('vertex layout: 10 floats, position at 2016.0 then velocity; the shader reads location 3 and u_dtYears', async () => {
  assert.equal(ST.STAR_FLOATS, 10); assert.equal(ST.STAR_STRIDE, 40);
  const sc = scene(); sc.setGaia(payload([row(BARNARD.id, bxyz, BARNARD.pmra, BARNARD.pmdec, BARNARD.rv)]));
  const i = idxOf(sc, 'gdr3:' + BARNARD.id), g = sc.st.gal;
  assert.equal(g.length, 10 * sc.st.n);
  assert.deepEqual([...g.subarray(10 * i, 10 * i + 3)].map((v) => +v.toFixed(3)), bxyz.map((v) => +v.toFixed(3)), 'position at the catalogue epoch');
  const want = makeStarAt(bxyz, BARNARD.pmra, BARNARD.pmdec, BARNARD.rv, 2016).vel;
  for (let k = 0; k < 3; k++) assert.ok(Math.abs(g[10 * i + 7 + k] - want[k]) <= 1e-6 * Math.hypot(...want), `velocity ${k}`);
  assert.deepEqual([...g.subarray(0, 10)].slice(7), [0, 0, 0], 'the Sun does not move');
  const shaders = await import('../js/blink/scene3d-shaders.js');
  assert.match(shaders.STAR_VS, /layout\(location=3\) in vec3 a_vel/); assert.match(shaders.STAR_VS, /a_pos \+ a_vel\*u_dtYears/);
  assert.ok(shaders.SPRITE_UNIFORMS_STAR.includes('u_dtYears'));
});

test('system-frame buffer: AU from the host at 2016.0 and AU/yr relative to the host', () => {
  const sc = scene(); sc.setGaia(payload([row(BARNARD.id, bxyz, BARNARD.pmra, BARNARD.pmdec, BARNARD.rv), row('2', [3, 4, 5], 100, -50, 20)]));
  const h = idxOf(sc, 'gdr3:' + BARNARD.id), j = idxOf(sc, 'gdr3:2');
  const d = ST.systemStarData(sc.st.gal, sc.st.pos0, sc.st.vel, sc.st.n, { pos: [...sc.st.pos0.subarray(3 * h, 3 * h + 3)], vel: [...sc.st.vel.subarray(3 * h, 3 * h + 3)] }, AU_PER_PC);
  assert.deepEqual([...d.subarray(10 * h, 10 * h + 3)], [0, 0, 0]); assert.deepEqual([...d.subarray(10 * h + 7, 10 * h + 10)], [0, 0, 0]);
  // star j seen from the host at dt years = (pos_j + vel_j dt) - (pos_h + vel_h dt), in AU
  const dt = 50, pj = ST.starPosNow(sc.st.pos0, sc.st.vel, j, dt), ph = ST.starPosNow(sc.st.pos0, sc.st.vel, h, dt);
  for (let k = 0; k < 3; k++) {
    const drawn = d[10 * j + k] + d[10 * j + 7 + k] * dt, want = (pj[k] - ph[k]) * AU_PER_PC;
    assert.ok(Math.abs(drawn - want) <= 1e-5 * Math.abs(want) + 1e-2, `axis ${k}: ${drawn} vs ${want}`);
  }
});

test('CPU positions at the clock date equal starPosAt (picking, _starPc, the host resolver, near stars)', () => {
  const sc = scene(); sc.setGaia(payload([row(BARNARD.id, bxyz, BARNARD.pmra, BARNARD.pmdec, BARNARD.rv)]));
  const i = idxOf(sc, 'gdr3:' + BARNARD.id), st = makeStarAt(bxyz, BARNARD.pmra, BARNARD.pmdec, BARNARD.rv, 2016.0);
  for (const y of [1900, 1987.3, 2016, 2063, 2100]) {
    at(sc, y);
    const want = starPosAt(st, ST.julianYearOfJd(sc.clock.jd)), got = sc._starPc(i), live = sc._pos();
    for (let k = 0; k < 3; k++) { assert.ok(Math.abs(got[k] - want[k]) < 1e-9, `${y} axis ${k}`); assert.ok(Math.abs(live[3 * i + k] - want[k]) < 1e-9); }
    assert.deepEqual(sc.store.hostPc ? sc.store._resolver.pc('gdr3:' + BARNARD.id) : got, got, 'the host resolver follows the clock');
  }
  assert.ok(sc.perf.starPosMs.n > 0, 'scene.perf reports the CPU position cost');
});

test("Barnard's star (Gaia DR3 values) moves about 20.1' from 2016 to 1900 and 14.5' to 2100", () => {
  const sc = scene(); sc.setGaia(payload([row(BARNARD.id, bxyz, BARNARD.pmra, BARNARD.pmdec, BARNARD.rv)]));
  const i = idxOf(sc, 'gdr3:' + BARNARD.id); at(sc, 2016); const p16 = sc._starPc(i);
  at(sc, 1900); const a = arcmin(p16, sc._starPc(i));
  at(sc, 2100); const b = arcmin(p16, sc._starPc(i));
  // pm x dt is 20.09' and 14.55'; the star was 0.7 % farther in 1900 (rv -110 km/s), so the angle seen from the Sun is 0.7 % smaller then and 0.5 % larger in 2100
  assert.ok(Math.abs(a - 20.1) < 0.2, `to 1900: ${a}`); assert.ok(Math.abs(b - 14.5) < 0.2, `to 2100: ${b}`);
  const d16 = Math.hypot(...p16); at(sc, 1900); assert.ok(Math.abs(Math.hypot(...sc._starPc(i)) - d16 - 0.0131) < 0.001, 'rv -110 km/s: 0.0131 pc farther in 1900');
});

test('hosted records follow a moving host: refreshed after more than 1 sky-year, and on settle', () => {
  const sc = scene();
  const HOSTID = '2635476908753563008', hostXyz = radecToXyz(346.6263919, -5.0434618, 12.43);
  sc.setGaia(payload([row(HOSTID, hostXyz, 5000, 0, 0)]));
  const exo = { id: 'nea:T b', kind: 'exoplanet', name: 'T b', designations: [], host: 'gdr3:' + HOSTID, parent: 'gdr3:' + HOSTID,
    position: { model: 'orbit', host_radec: [346.6, -5], phase_known: true, tier: 'illustrative', src: 't', elements: { period_d: { v: 1.5, unit: 'd', src: 't', tier: 'measured' }, a_au: { v: 0.0115, unit: 'au', src: 't', tier: 'catalogue' }, e: { v: 0.006, src: 't', tier: 'measured' }, i_deg: { v: 89.7, src: 't', tier: 'measured' }, omega_deg: { v: 336, src: 't', tier: 'measured' }, t_conj_mjd: { v: 57322, src: 't', tier: 'measured' }, t_peri_mjd: null, node_deg: null } },
    in_cone: true, size: null, props: {}, provenance: { source: 't' }, evidence: 'illustrative', render: { mag: 17 } };
  const earth = { id: 'ss:earth', kind: 'planet', name: 'Earth', designations: [], host: 'ss:sun', parent: 'ss:sun', position: { model: 'state', mjd: 61000, xyz_au: [1, 0, 0], geo: { ra: 0, dec: 0, dist_au: 1 }, method: 'ephemeris', src: 't', tier: 'measured' },
    in_cone: false, size: null, props: {}, provenance: { source: 't' }, evidence: 'measured', render: {} };
  assert.ok(sc.setObjects({ schema: 'space-maps.objects/1', query: { ra: 346.6, dec: -5, radius: 3, mjd: 61000, kinds: [] }, objects: [earth, exo], kinds: {}, sources: [] }).ok);
  const hostIdx = idxOf(sc, 'gdr3:' + HOSTID), galPc = () => sc.store.placement('nea:T b').galPc.slice();
  const near = (a, b, e) => a.every((v, k) => Math.abs(v - b[k]) <= e);
  sc._setStarDate(); sc._refreshHosts(true);
  const off0 = galPc().map((v, k) => v - sc._starPc(hostIdx)[k]);
  assert.ok(near(galPc(), sc._starPc(hostIdx).map((v, k) => v + off0[k]), 1e-12));
  const y0 = ST.julianYearOfJd(sc.clock.jd), p0 = galPc();
  at(sc, y0 + 0.5); assert.deepEqual(galPc(), p0, 'under a sky-year: not refreshed');
  at(sc, y0 + 3); const p3 = galPc();
  assert.ok(!near(p3, p0, 1e-9), 'after more than a sky-year the planet has followed its host');
  assert.ok(near(p3, sc._starPc(hostIdx).map((v, k) => v + off0[k]), 1e-9), 'and sits at the host as it is then');
  at(sc, y0 + 3.5); assert.deepEqual(galPc(), p3, 'half a year more: still the last refresh');
  sc.clock._emit('settle', { jd: sc.clock.jd });
  assert.ok(near(galPc(), sc._starPc(hostIdx).map((v, k) => v + off0[k]), 1e-9), 'settle brings it up to date');
  assert.notDeepEqual(galPc(), p3);
});

test('context stars are carried from 1991.25 to 2016.0 once; their buffer position is at 2016.0', () => {
  const data = { epoch: 1991.25, fields: ['hip', 'ra_deg', 'dec_deg', 'plx_mas', 'vmag', 'bv', 'pmra_masyr', 'pmdec_masyr', 'rv_kms'], names: { 87937: 'Barnard' },
    stars: [[87937, 269.4486, 4.7394, 548.31, 9.5, 1.74, -797.84, 10326.93, -110.6]] };
  const [c] = contextStars(data), mo = ST.contextMotion(c), st = makeStar(c.ra, c.dec, c.pmra, c.pmdec, c.plx, c.rv, 1991.25), want = starPosAt(st, 2016.0);
  for (let k = 0; k < 3; k++) assert.ok(Math.abs(mo.pos[k] - want[k]) < 1e-12);
  const catalogue = radecToXyz(c.ra, c.dec, c.d);
  assert.ok(Math.abs(arcmin(catalogue, mo.pos) - 25 * 10.33 / 60) < 0.1, 'about 25 years of Barnard\'s motion');
  const sc = scene(); sc.setContext([c]);
  const i = idxOf(sc, 'hip:87937'); assert.ok(i > 0);
  for (let k = 0; k < 3; k++) assert.ok(Math.abs(sc.st.pos0[3 * i + k] - want[k]) < 1e-12);
  assert.deepEqual(sc.st.meta[i].pm, { pmra: c.pmra, pmdec: c.pmdec, rv: -110.6 });
  assert.deepEqual(sc.starMotion, { rv: 1, moving: 1 });
});

test('a payload without the motion columns leaves the stars fixed and the card says "motion not available"', () => {
  const sc = scene(); sc.setGaia(payload([['9', 3, 4, 5, 13, 2, 1, 2]], FIELDS.slice(0, 8)));
  const i = idxOf(sc, 'gdr3:9');
  assert.equal(sc.st.meta[i].pm, null); assert.deepEqual([...sc.st.vel.subarray(3 * i, 3 * i + 3)], [0, 0, 0]);
  at(sc, 1900); assert.deepEqual(sc._starPc(i), [3, 4, 5]);
  assert.deepEqual(sc.starMotion, { rv: 0, moving: 0 });
  const row = R.starMotionRow({ kind: 'gaia', pm: sc.st.meta[i].pm }, { clockYear: 1900, epoch: 2016 });
  assert.equal(row[1], 'motion not available');
  assert.match(starsNotice({ jd: jdFromCalendar(1900, 1, 1) }, 2016, sc.starMotion), /proper motion not applied/, 'and the time bar does not claim a motion');
});

test('rows with a proper motion but no radial velocity are counted for the time bar; archive stars stay fixed', () => {
  const sc = scene(); sc.setGaia(payload([row('1', [3, 4, 5], 100, -50, 20), row('2', [-3, 4, 5], 100, -50, null), row('3', [1, 4, 5], null, null, null)]));
  assert.deepEqual(sc.starMotion, { rv: 1, moving: 2 });
  assert.equal(R.starMotionRow({ kind: 'gaia', pm: sc.st.meta[idxOf(sc, 'gdr3:2')].pm }, { clockYear: 2100, epoch: 2016 })[2], 'inferred');
  assert.equal(R.starMotionRow({ kind: 'obj', pm: null }, {})[1], 'not applied: the record has no proper motion');
});

test('time bar: the stars line says what moves, N of M with a radial velocity, while the clock is over a year from 2016.0', () => {
  const mo = { rv: 120, moving: 500 };
  assert.equal(starsNotice({ jd: jdFromCalendar(2100, 1, 1) }, 2016, mo), 'Stars moved by their measured motions (radial velocities for 120 of 500)');
  assert.equal(starsNotice({ jd: jdFromCalendar(2016, 6, 1) }, 2016, mo), '');
  assert.deepEqual(statusSegments({ summary: '', clock: { jd: jdFromCalendar(1900, 6, 1), minJd: 0, maxJd: 1e9 }, motion: mo }), ['Stars moved by their measured motions (radial velocities for 120 of 500)']);
});

test('credits: scene3d-objects re-exports the registry functions, with identical output', () => {
  for (const k of ['creditItems', 'creditsLine', 'starCreditItem', 'STAR_CREDIT_TEXT']) assert.equal(O[k], R[k], k);
  const sources = [{ id: 'static:nebulae', status: 'ok', count: 2, provenance: { dataset: 'nebulae', credit: 'Credits: OpenNGC', licence_name: 'CC BY-SA 4.0' } },
    { id: 'static:galaxies', status: 'ok', count: 1, provenance: { dataset: 'galaxies', credit: 'Galaxy credit', licence_name: null } }];
  const extra = [R.starCreditItem(true), null];
  assert.equal(O.creditsLine(sources, { nebulae: 2, galaxies: 1 }, extra), R.creditsLine(sources, { nebulae: 2, galaxies: 1 }, extra));
  assert.equal(O.creditsLine(sources, { nebulae: 2, galaxies: 1 }, extra), 'PN distances: Chornay & Walton 2021 (Gaia EDR3); HII-region distances: Shen et al. 2025 (Gaia DR3) | Stars: Gaia DR3 | OpenNGC (Mattia Verga), CC BY-SA 4.0 | Cosmicflows-4 (Tully et al. 2023), Extragalactic Distance Database, EDD terms | Gaia: Credit: ESA/Gaia/DPAC · CC BY-NC 3.0 IGO');
  assert.deepEqual(O.creditItems(sources, null, extra), R.creditItems(sources, null, extra));
});

test('Earth, Moon and planet cards carry the ephemeris rows after the position rows; nothing for other records', () => {
  const sc = scene(); sc.clock.setJd(jdOfYear(2050));
  const mk = (id, kind, name) => ({ id, kind, o: { name } });
  const mars = sc._ephemRows(mk('ss:mars', 'planet', 'Mars')), moon = sc._ephemRows(mk('ss:moon', 'moon', 'Moon')), earth = sc._ephemRows(mk('ss:earth', 'planet', 'Earth'));
  for (const x of [mars, moon, earth]) {
    const labels = x.rows.map((r) => r[0]);
    assert.deepEqual(labels.slice(0, 2), ['Ephemeris', 'Accuracy']); assert.equal(labels[labels.length - 1], 'Convention');
    assert.equal(x.rows[x.rows.length - 1][1], 'Geometric position (where it is)'); assert.match(x.rows[1][1], /^Within .* km of JPL DE441 for dates in /); assert.equal(x.rows[1][2], 'measured');
  }
  assert.match(moon.rows[0][1], /moon98/); assert.match(earth.rows[0][1], /Earth–Moon barycentre/);
  assert.equal(sc._ephemRows(mk('nea:b', 'exoplanet', 'b')), null); assert.equal(sc._ephemRows(mk('mp:1', 'dwarf_planet', 'Ceres')), null);
});
