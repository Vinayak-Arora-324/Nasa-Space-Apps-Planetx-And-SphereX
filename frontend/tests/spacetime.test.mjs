import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../js/blink/spacetime.js';

const near = (a, b, rel, msg) => assert.ok(Math.abs(a - b) <= rel * Math.abs(b), `${msg || ''} ${a} vs ${b}`);
const R_SUN_KM = 695700;

test('the Sun: r_s 2.953 km, light bent 1.75″ at the limb, clocks slow by 2.12 × 10⁻⁶', () => {
  const c = S.curvatureOf(1, R_SUN_KM);
  near(c.rsKm, 2.9532, 1e-4, 'r_s');
  near(c.bendArcsec, 1.751, 1e-3, 'deflection');
  near(c.clockSlow, 2.1225e-6, 1e-3, 'clock');
  assert.equal(c.horizon, false);
});

test('Earth: mass from the JPL GM, light bent 0.57 mas, clocks slow by 7.0 × 10⁻¹⁰', () => {
  const m = S.massOf('planet', { name: 'Earth' });
  assert.equal(m.tier, 'measured');
  near(m.msun, 3.003e-6, 1e-3, 'mass');
  const c = S.curvatureOf(m.msun, 6371);
  near(c.bendArcsec * 1000, 0.574, 1e-2, 'deflection mas');
  near(c.clockSlow, 6.96e-10, 1e-2, 'clock');
});

test('a black hole sits at its horizon: eps 1, no grazing deflection, its sheet starts at r_s', () => {
  const rs = 8.9 * S.RS_SUN_KM, c = S.curvatureOf(8.9, rs);
  assert.equal(c.horizon, true); assert.equal(c.bendArcsec, null); assert.equal(c.clockSlow, 1);
  assert.equal(S.embedZ(rs, rs, rs), 0);
  near(S.embedZ(5 * rs, rs, rs), 2 * Math.sqrt(rs * 4 * rs), 1e-12, 'Flamm');
});

test('the embedding is continuous and rising at the surface, and flat at the centre', () => {
  const R = 1, rs = 0.1;
  const inside = S.embedZ(R - 1e-9, R, rs), outside = S.embedZ(R + 1e-9, R, rs);
  near(inside, outside, 1e-6, 'continuity');
  assert.equal(S.embedZ(0, R, rs), 0);
  assert.ok(S.embedZ(0.5, R, rs) < S.embedZ(1, R, rs) && S.embedZ(1, R, rs) < S.embedZ(2, R, rs));
  // the slope matches on both sides: dz/dr = sqrt(rs/(R - rs)) at R
  const h = 1e-6, sIn = (S.embedZ(R, R, rs) - S.embedZ(R - h, R, rs)) / h, sOut = (S.embedZ(R + h, R, rs) - S.embedZ(R, R, rs)) / h;
  near(sIn, Math.sqrt(rs / (R - rs)), 1e-4, 'inner slope'); near(sOut, Math.sqrt(rs / (R - rs)), 1e-4, 'outer slope');
});

test('a tiny r_s does not lose the embedding to cancellation', () => {
  const z = S.embedZ(1, 1, 1e-15);
  near(z, Math.sqrt(1e-15) / 2, 1e-6, 'z(R) ≈ sqrt(rs R)/2');
});

test('the drawn depth grows with the curvature, and a black hole is drawn at its true depth', () => {
  assert.ok(S.depthTarget(1e-9) < S.depthTarget(4e-6) && S.depthTarget(4e-6) < S.depthTarget(0.3));
  const sun = S.wellShape({ R: 1, rs: 4.245e-6, rOut: 20 });
  assert.ok(sun.exaggeration > 100, `${sun.exaggeration}`);
  near(sun.depth, S.depthTarget(4.245e-6) * 20, 1e-9, 'drawn depth');
  const bh = S.wellShape({ R: 1, rs: 1, rOut: 20 });
  assert.equal(bh.exaggeration, 1);
  assert.equal(bh.zOf(1), 0);
});

test('masses: catalogue star, inferred star, white dwarf, black hole, exoplanet (minimum), asteroid from its size, none for a nebula', () => {
  assert.deepEqual(S.massOf('star', null, { starModel: { massMsun: { v: 0.93, tier: 'catalogue', src: 'FLAME' } } }), { msun: 0.93, tier: 'catalogue', src: 'FLAME' });
  const guess = S.massOf('star', null, { starModel: { lumLsun: { v: 1 } } });
  assert.equal(guess.tier, 'inferred'); near(guess.msun, 1, 1e-12);
  assert.equal(S.massOf('star', null, { starModel: { isWhiteDwarf: true } }).msun, 0.6);
  assert.equal(S.massOf('black_hole', { props: { mass: { v: 4.297e6, unit: 'Msun', tier: 'measured' } } }).msun, 4.297e6);
  const exo = S.massOf('exoplanet', { props: { msini: { v: 1, unit: 'Mjup', tier: 'measured' } } });
  assert.equal(exo.minimum, true); near(exo.msun, 9.546e-4, 1e-3);
  const ast = S.massOf('asteroid', { name: '(433) Eros', size: { radius: { v: 8.4, unit: 'km' } } });
  assert.equal(ast.tier, 'illustrative');
  near(ast.msun * S.M_SUN_KG, (4 / 3) * Math.PI * 8400 ** 3 * 2000, 1e-9, 'kg');
  assert.equal(S.massOf('dwarf_planet', { name: '1 Ceres' }).tier, 'measured');
  assert.equal(S.massOf('nebula', { props: {} }), null);
  assert.equal(S.massOf('exoplanet', { props: {} }), null);
});

test('the grid: GL_LINES vertices, centred on the body, the bottom ring R under it, alpha fading to 0 at the rim', () => {
  const g = S.wellGrid({ center: [5, 0, 0], R: 1, rs: 1e-6, dist: 10, up: [0, 0, 1] });
  assert.equal(g.data.length, g.n * S.LINE_FLOATS);
  assert.equal(g.n % 2, 0);
  assert.equal(g.rOut, Math.max(S.GRID_R_OUT * 1, S.GRID_VIEW_FRAC * 10));
  let minZ = Infinity, maxR = 0, rimAlpha = 1;
  for (let i = 0; i < g.n; i++) {
    const o = i * S.LINE_FLOATS, dx = g.data[o] - 5, dy = g.data[o + 1], r = Math.hypot(dx, dy);
    minZ = Math.min(minZ, g.data[o + 2]);
    if (r > maxR) { maxR = r; rimAlpha = g.data[o + 6]; }
  }
  near(maxR, g.rOut, 1e-5, 'rim radius');
  assert.ok(rimAlpha < 1e-6, `rim alpha ${rimAlpha}`);
  assert.ok(minZ >= -1 - 1e-6 && minZ < -0.99, `bottom ${minZ}`);
});

test('the card rows: units that read well, the minimum-mass label and the drawn depth', () => {
  const rows = S.cardRows(S.curvatureOf(1, R_SUN_KM), S.massOf('sun'), { exaggeration: 300 });
  const get = (l) => rows.find((r) => r[0] === l);
  assert.equal(get('Light bent at the edge')[1], '1.75″');
  assert.equal(get('Schwarzschild radius')[1], '2.95 km');
  assert.match(get('Surface clocks run slow by')[1], /^2\.1 × 10⁻⁶ \(67 s a year\)$/);
  assert.equal(get('Grid depth')[2], 'illustrative');
  const earth = S.massOf('planet', { name: 'Earth' });
  assert.equal(S.cardRows(S.curvatureOf(earth.msun, 6371), earth).find((r) => r[0] === 'Schwarzschild radius')[1], '8.87 mm');
  const exo = { msun: 1e-3, tier: 'measured', src: 'x', minimum: true };
  assert.equal(S.cardRows(S.curvatureOf(1e-3, 70000), exo)[0][0], 'Mass used (minimum)');
});

test('sci: plain in the middle range, powers of ten outside it', () => {
  assert.equal(S.sci(1000), '1000');
  assert.equal(S.sci(4.245e-6), '4.2 × 10⁻⁶');
  assert.equal(S.sci(9.996e-6), '1.0 × 10⁻⁵');
  assert.equal(S.sci(123456), '1.2 × 10⁵');
});
