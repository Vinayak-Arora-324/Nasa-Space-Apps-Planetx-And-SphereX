import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  tileDir, ang2pixNest, pixCornerDirs, tilePxRad, tileMesh, imageOrder, ellipseTiles, imageTiles, imagePlaneVertex, planeCoords, skyBasis,
  psiAt, imageAlpha, imageEligible, starMaskDiscs, MASK_K, MASK_M0, MASK_R_MIN, MASK_R_MAX,
} from '../js/blink/hips-tiles.js';

const FX = JSON.parse(fs.readFileSync(new URL('./fixtures/hips/hips-fixture.json', import.meta.url)));
const D2R = Math.PI / 180, R2D = 180 / Math.PI;
const radec = (ra, dec) => [Math.cos(dec * D2R) * Math.cos(ra * D2R), Math.cos(dec * D2R) * Math.sin(ra * D2R), Math.sin(dec * D2R)];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const angle = (a, b) => Math.atan2(Math.hypot(...cross(a, b)), dot(a, b));          // rad
const tilePx = (k, a, b) => angle(a, b) / tilePxRad(k);                              // an angle in tile pixels of order k

test('tileDir matches astropy-healpix at the HiPS in-tile pixel layout (<= 0.05 tile px)', () => {
  assert.ok(FX.samples.length >= 200);
  let worst = 0;
  for (const s of FX.samples) {
    const e = tilePx(s.k, tileDir(s.k, s.n, s.x, s.y), radec(s.ra, s.dec));
    worst = Math.max(worst, e);
    assert.ok(e <= 0.05, `k=${s.k} n=${s.n} (${s.x}, ${s.y}) off by ${e} px`);
  }
  assert.ok(worst < 0.05);
});

test('tile layout: corners of the order-0 tile 0 (base face 0), row 0 at the top', () => {
  const ra = (d) => (Math.atan2(d[1], d[0]) * R2D + 360) % 360, dec = (d) => Math.asin(d[2]) * R2D;
  const [tl, tr, br, bl] = pixCornerDirs(0, 0);
  // (x, y) = (0,0) top-left: the face's south corner (RA 45, Dec 0); (1,0) top-right: the west corner (RA 0, Dec 41.8);
  // (1,1) bottom-right: the north pole; (0,1) bottom-left: the east corner (RA 90, Dec 41.8)
  assert.ok(Math.abs(ra(tl) - 45) < 1e-9 && Math.abs(dec(tl)) < 1e-9);
  assert.ok(Math.abs(ra(tr)) < 1e-9 && Math.abs(dec(tr) - Math.asin(2 / 3) * R2D) < 1e-9);
  assert.ok(Math.abs(dec(br) - 90) < 1e-9);
  assert.ok(Math.abs(ra(bl) - 90) < 1e-9 && Math.abs(dec(bl) - Math.asin(2 / 3) * R2D) < 1e-9);
});

test('ang2pixNest agrees with astropy-healpix and with tileDir', () => {
  for (const c of FX.ang2pix) assert.equal(ang2pixNest(c.nside, c.ra, c.dec), c.ipix, `nside ${c.nside} ${c.ra} ${c.dec}`);
  for (const s of FX.samples) {
    const d = tileDir(s.k, s.n, s.x, s.y), ra = (Math.atan2(d[1], d[0]) * R2D + 360) % 360, dec = Math.asin(d[2]) * R2D;
    const idx = ang2pixNest(2 ** (s.k + 9), ra, dec);
    assert.equal(Math.floor(idx / 4 ** 9), s.n);
  }
});

test('real DSS2 tiles: bright stars sit where tileDir puts their pixels (x = col / 512, y = row / 512)', () => {
  assert.ok(FX.stars.length >= 8);
  for (const s of FX.stars) {
    assert.equal(ang2pixNest(2 ** s.k, s.ra, s.dec), s.n, `${s.star}: tile`);
    const d = tileDir(s.k, s.n, s.col / 512, s.row / 512), e = tilePx(s.k, d, radec(s.ra, s.dec));
    assert.ok(e <= 2, `${s.star} k=${s.k}: ${e.toFixed(2)} px`);
    // the offset recorded when the fixture was made (python layout, independent of this code)
    assert.ok(Math.abs(e - s.offsetPx) <= 0.25, `${s.star}: ${e.toFixed(2)} vs recorded ${s.offsetPx}`);
  }
});

test('tileMesh: layout, uv orientation and the 8 x 8 interpolation error at orders 2 to 9', () => {
  const g = 8, m = tileMesh(3, 100, g);
  assert.equal(m.dirs.length, 81 * 3); assert.equal(m.uvs.length, 81 * 2); assert.equal(m.indices.length, 64 * 6);
  assert.deepEqual([...m.uvs.slice(0, 2)], [0, 0]);                               // vertex 0: top-left, u = x = 0, v = y = 0 = the TOP row
  assert.deepEqual([...m.uvs.slice(80 * 2)], [1, 1]);                             // the last: bottom-right
  const d0 = tileDir(3, 100, 1 / 8, 3 / 8), v = 3 * 9 + 1;
  assert.ok(angle(d0, [m.dirs[v * 3], m.dirs[v * 3 + 1], m.dirs[v * 3 + 2]]) < 1e-15);
  assert.ok(m.indices.every((i) => i < 81));
  // the margin: 2 cells past every edge, the face formulas continued, uv outside [0, 1]
  const mg = tileMesh(3, 100, g, 2), w = 13;
  assert.equal(mg.cells, 12); assert.equal(mg.dirs.length, w * w * 3); assert.equal(mg.indices.length, 144 * 6); assert.ok(mg.indices.every((i) => i < w * w));
  assert.deepEqual([...mg.uvs.slice(0, 2)], [-0.25, -0.25]); assert.deepEqual([...mg.uvs.slice((w * w - 1) * 2)], [1.25, 1.25]);
  const vi = (2 + 3) * w + (2 + 1);                                                // the margin mesh's (1, 3) is the plain mesh's
  assert.ok(angle(d0, [mg.dirs[vi * 3], mg.dirs[vi * 3 + 1], mg.dirs[vi * 3 + 2]]) < 1e-15);
  for (let k = 2; k <= 9; k++) {
    let worst = 0;
    for (const n of [0, 1, 7 * 4 ** k + 5, 4 ** k + 3, 5 * 4 ** k + 4 ** k - 1, 12 * 4 ** k - 1, 3 * 4 ** k + 4 ** k / 2, 9 * 4 ** k + 13 % 4 ** k]) {
      const mm = tileMesh(k, n, 8), V = (i, j) => { const o = (j * 9 + i) * 3; return [mm.dirs[o], mm.dirs[o + 1], mm.dirs[o + 2]]; };
      for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) {
        const a = V(i, j), b = V(i + 1, j), c = V(i, j + 1), d = V(i + 1, j + 1);
        const mid = [0, 1, 2].map((t) => (a[t] + b[t] + c[t] + d[t]) / 4), l = Math.hypot(...mid), u = mid.map((x) => x / l);
        worst = Math.max(worst, tilePx(k, u, tileDir(k, n, (i + 0.5) / 8, (j + 0.5) / 8)));
      }
    }
    assert.ok(worst <= 0.5, `order ${k}: ${worst.toFixed(3)} px`);
  }
});

test('imageOrder: the section 22.10 formula, desktop and phone', () => {
  // formula: min(9, round(log2(T * s0 / A))), s0 = 412.3". Crab, M51, SMC and the LMC reproduce the table.
  // The table's M42 (6) and M31 (5) rows do not follow its own formula (they would span 838 and 828 px, over T * sqrt 2 = 724): see the report.
  const desk = { Crab: 8, M51: 13.71, M42: 90, M31: 177.83, SMC: 299.92, LMC: 646 };
  assert.deepEqual(Object.fromEntries(Object.entries(desk).map(([k, a]) => [k, imageOrder(a)])), { Crab: 9, M51: 8, M42: 5, M31: 4, SMC: 4, LMC: 2 });
  assert.deepEqual(Object.fromEntries(Object.entries(desk).map(([k, a]) => [k, imageOrder(a, { T: 256 })])), { Crab: 8, M51: 7, M42: 4, M31: 3, SMC: 3, LMC: 1 });
  assert.equal(imageOrder(0.01), 9); assert.equal(imageOrder(5000), 0);
  assert.ok(Math.abs(tilePxRad(0) * R2D * 3600 - 412.3) < 0.1);
  // the Crab at order 9 spans 596 px
  assert.ok(Math.abs(8 * 60 / (tilePxRad(9) * R2D * 3600) - 596) < 1);
});

test('ellipseTiles: inside the bounding cone, and holds every tile whose centre is inside the ellipse', () => {
  assert.ok(FX.ellipses.length >= 20);
  for (const c of FX.ellipses) {
    const tiles = ellipseTiles(c.ra, c.dec, c.major, c.minor, c.pa, c.k), set = new Set(tiles), cone = new Set(c.cone);
    assert.deepEqual(tiles, [...new Set(tiles)].sort((a, b) => a - b));
    assert.ok(tiles.length > 0, c.name);
    for (const n of tiles) assert.ok(cone.has(n), `${c.name} k=${c.k}: tile ${n} is outside the cone`);
    for (const n of c.centreInside) assert.ok(set.has(n), `${c.name} k=${c.k}: tile ${n} (centre inside) missing`);
  }
});

test('ellipseTiles: the order-0 case and a tiny object', () => {
  assert.deepEqual(ellipseTiles(10, 10, 0.01, 0.01, 0, 9), [ang2pixNest(512, 10, 10)]);
  assert.ok(ellipseTiles(10, 10, 1, 1, 0, 0).length >= 1);
});

test('imageTiles: order from imageOrder, one lower above 12 tiles', () => {
  const rec = (ra, dec, major, minor, pa) => ({ position: { ra, dec }, size: { angular: { major: [major, 1], minor: minor == null ? null : [minor, 1], pa: pa == null ? null : [pa, 1] } } });
  const crab = imageTiles(rec(83.6332083, 22.0144722, 8, 4, null)), lmc = imageTiles(rec(80.89375, -69.7561111, 646, 550, 170));
  assert.equal(crab.k, 9); assert.ok(crab.tiles.length >= 1 && crab.tiles.length <= 4);
  assert.equal(lmc.k, 2); assert.ok(lmc.tiles.length >= 1 && lmc.tiles.length <= 12);
  const phone = imageTiles(rec(83.6332083, 22.0144722, 8, 4, null), { T: 256 }); assert.equal(phone.k, 8);
  const capped = imageTiles(rec(150, 20, 800, 700, 0), { maxTiles: 2 });
  assert.ok(capped.tiles.length <= 2 || capped.k === 0);
  assert.equal(imageTiles({ position: { ra: 1, dec: 1 }, size: null }), null);
  // runtime Quantity form
  assert.equal(imageTiles({ position: { ra: 83.6332083, dec: 22.0144722 }, size: { angular: { major: { v: 480, unit: 'arcsec' }, minor: { v: 4, unit: 'arcmin' }, pa: { v: 0, unit: 'deg' } } } }).k, 9);
});

test('imagePlaneVertex: projects back to dir from the Sun and lies on the plane', () => {
  const C = [120, -340, 77], L = Math.hypot(...C), Ch = C.map((x) => x / L);
  for (const [ra, dec] of [[0, 0], [10, 20], [200, -50], [33, 80]]) {
    const dir = radec(ra, dec).map((x, i) => x + 0.003 * C[i] / L), l = Math.hypot(...dir), d = dir.map((x) => x / l);
    const P = imagePlaneVertex(d, C), lp = Math.hypot(...P);
    if (dot(d, Ch) <= 0) continue;
    for (let i = 0; i < 3; i++) assert.ok(Math.abs(P[i] / lp - d[i]) < 1e-12);
    assert.ok(Math.abs(dot(P, Ch) - L) < 1e-9 * L);                        // on the plane (P - C) . C^ = 0
    assert.ok(Math.abs(dot([P[0] - C[0], P[1] - C[1], P[2] - C[2]], Ch)) < 1e-9 * L);
  }
  const P = imagePlaneVertex(Ch, C); for (let i = 0; i < 3; i++) assert.ok(Math.abs(P[i] - C[i]) < 1e-9);
});

test('planeCoords: the catalogue ellipse in the plane, PA east of north', () => {
  const ra = 83.63, dec = 22.01, D = 2000, C = radec(ra, dec).map((x) => x * D), major = 60, minor = 30, pa = 35;
  const a = D * Math.tan(major * D2R / 120), b = D * Math.tan(minor * D2R / 120);
  const B = skyBasis(C);
  assert.ok(Math.abs(dot(B.east, [0, 0, 1])) < 1e-12); assert.ok(dot(B.north, [0, 0, 1]) > 0);   // east is horizontal, north points up
  assert.ok(dot(B.east, [-Math.sin(ra * D2R), Math.cos(ra * D2R), 0]) > 0.999999);
  // the major-axis tip: from the centre, `a` along the PA direction
  const mh = [0, 1, 2].map((i) => Math.cos(pa * D2R) * B.north[i] + Math.sin(pa * D2R) * B.east[i]);
  const tip = C.map((x, i) => x + a * mh[i]);
  const [s, t] = planeCoords(tip, C, pa, a, b); assert.ok(Math.abs(s - 1) < 1e-12 && Math.abs(t) < 1e-12);
  // the same tip seen as a ray from the Sun, through the vertex map
  const dir = tip.map((x) => x / Math.hypot(...tip)), P = imagePlaneVertex(dir, C), [s2, t2] = planeCoords(P, C, pa, a, b);
  assert.ok(Math.abs(s2 - 1) < 1e-9 && Math.abs(t2) < 1e-9);
  // PA 0: the major axis points to the north: the tangent point towards the pole has s > 0
  const n = C.map((x, i) => x + a * B.north[i]); assert.ok(Math.abs(planeCoords(n, C, 0, a, b)[0] - 1) < 1e-12);
  const e = C.map((x, i) => x + a * B.east[i]); assert.ok(Math.abs(planeCoords(e, C, 90, a, b)[0] - 1) < 1e-12);   // PA 90: east
  // the minor axis tip at PA
  const mn = [0, 1, 2].map((i) => -Math.sin(pa * D2R) * B.north[i] + Math.cos(pa * D2R) * B.east[i]);
  const [s3, t3] = planeCoords(C.map((x, i) => x + b * mn[i]), C, pa, a, b); assert.ok(Math.abs(s3) < 1e-12 && Math.abs(t3 - 1) < 1e-12);
});

test('psiAt and imageAlpha: the fade and the hide rules', () => {
  const C = [100, 0, 0];
  assert.ok(Math.abs(psiAt(C, [40, 0, 0])) < 1e-9);                       // the camera on the Sun's side of the object, on the line: psi 0
  assert.ok(Math.abs(psiAt(C, [0, 0, 0])) < 1e-9);                        // the camera at the Sun
  assert.ok(Math.abs(psiAt(C, [200, 0, 0]) - 180) < 1e-9);                // beyond the object, looking back at the Sun: psi 180
  assert.ok(Math.abs(psiAt(C, [100, 50, 0]) - 90) < 1e-9);
  assert.ok(Math.abs(psiAt(C, [150, 0, 0]) - 180) < 1e-9);
  const base = { psiDeg: 0, camDist: 100, semiMajorLin: 5, behind: false, semiMajorPx: 100, evidence: false, thetaA: 0.026, P: 1000 };
  assert.equal(imageAlpha(base), 1);
  assert.equal(imageAlpha({ ...base, psiDeg: 10 }), 1);
  assert.equal(imageAlpha({ ...base, psiDeg: 30 }), 0);
  assert.ok(Math.abs(imageAlpha({ ...base, psiDeg: 20 }) - 0.5) < 1e-12);
  // nearer than 3 semi-major axes it fades out, gone at 2 (the camera arrives at 3 a: the image is whole there)
  assert.equal(imageAlpha({ ...base, camDist: 15 }), 1); assert.equal(imageAlpha({ ...base, camDist: 10 }), 0); assert.equal(imageAlpha({ ...base, camDist: 9 }), 0);
  assert.ok(Math.abs(imageAlpha({ ...base, camDist: 12.5 }) - 0.5) < 1e-12); assert.ok(imageAlpha({ ...base, camDist: 14.95 }) > 0.99);
  assert.equal(imageAlpha({ ...base, behind: true }), 0);
  assert.equal(imageAlpha({ ...base, semiMajorPx: 23.9 }), 0); assert.equal(imageAlpha({ ...base, semiMajorPx: 24 }), 1);
  // Evidence: M31 (thetaA 0.026, P 1000): 26 px * sin(psi): full at <= 1 px
  const ev = { ...base, evidence: true }, psi1 = Math.asin(1 / 26) * R2D;
  assert.ok(Math.abs(psi1 - 2.2) < 0.02);
  assert.equal(imageAlpha({ ...ev, psiDeg: psi1 - 1e-6 }), 1);
  assert.equal(imageAlpha({ ...ev, psiDeg: 0 }), 1);
  assert.equal(imageAlpha({ ...ev, psiDeg: Math.asin(2 / 26) * R2D + 1e-6 }), 0);
  const mid = imageAlpha({ ...ev, psiDeg: Math.asin(1.5 / 26) * R2D }); assert.ok(Math.abs(mid - 0.5) < 1e-9);
  assert.equal(imageAlpha({ ...ev, psiDeg: 0, behind: true }), 0);
  assert.equal(imageAlpha({ ...ev, psiDeg: 30 }), 0);                    // the normal view's fade does not apply in Evidence, the 2 px rule does
});

test('imageEligible: exactly 250 nebulae and 219 galaxies in the committed tiles', () => {
  const root = new URL('../data/objects/', import.meta.url), load = (dir, kind) => {
    const out = [];
    for (const f of fs.readdirSync(new URL(`${dir}/tiles/`, root))) for (const o of JSON.parse(fs.readFileSync(new URL(`${dir}/tiles/${f}`, root))).objects) out.push({ ...o, kind: o.kind || kind });
    return out;
  };
  const neb = load('nebulae', 'nebula'), gal = load('galaxies', 'galaxy');
  assert.equal(neb.filter(imageEligible).length, 250);
  assert.equal(gal.filter(imageEligible).length, 219);
  const maj = (o) => (o.size && o.size.angular && o.size.angular.major ? o.size.angular.major[0] : 0);
  assert.equal(gal.filter((o) => maj(o) >= 5).length, 266);
  // examples
  const byId = (a, id) => a.find((o) => o.id === id);
  assert.ok(imageEligible(byId(neb, 'ongc:NGC1976'))); assert.ok(!imageEligible(byId(neb, 'ongc:NGC1952')));          // M42 yes, the Crab (8') no
  for (const id of ['ongc:NGC0224', 'ongc:NGC0292', 'ongc:ESO056-115', 'ongc:NGC5194']) assert.ok(imageEligible(byId(gal, id)), id);
  // never: clusters and black holes, galaxies without a magnitude, small ones
  const big = { size: { angular: { major: [60, 1] } }, render: { mag: 5 } };
  assert.ok(!imageEligible({ ...big, kind: 'cluster' })); assert.ok(!imageEligible({ ...big, kind: 'black_hole' }));
  assert.ok(!imageEligible({ kind: 'galaxy', size: big.size, render: {} })); assert.ok(imageEligible({ kind: 'galaxy', ...big }));
  assert.ok(!imageEligible({ kind: 'galaxy', size: { angular: { major: [4.9, 1] } }, render: { mag: 5 } }));
  assert.ok(!imageEligible({ kind: 'galaxy', size: { angular: { major: [60, 1] } }, render: { mag: 20 } }));          // SB 24.x: too faint
  assert.ok(imageEligible({ kind: 'nebula', size: { angular: { major: { v: 10, unit: 'arcmin' } } }, render: {} }));
  assert.ok(!imageEligible({ kind: 'nebula', size: { angular: { major: [9.99, 1] } } })); assert.ok(!imageEligible({ kind: 'nebula', size: null }));
});

test('starMaskDiscs: the brightest stars inside the ellipse, by magnitude', () => {
  const ra = 10, dec = 41, D = 800, C = radec(ra, dec).map((x) => x * D), major = 120, minor = 60, pa = 35;
  const a = D * Math.tan(major * D2R / 120), b = D * Math.tan(minor * D2R / 120);
  const B = skyBasis(C), dirAt = (s, t) => { const mh = [0, 1, 2].map((i) => Math.cos(pa * D2R) * B.north[i] + Math.sin(pa * D2R) * B.east[i]), nh = [0, 1, 2].map((i) => -Math.sin(pa * D2R) * B.north[i] + Math.cos(pa * D2R) * B.east[i]); const p = C.map((x, i) => x + s * a * mh[i] + t * b * nh[i]); const l = Math.hypot(...p); return p.map((x) => x / l); };
  const stars = [{ id: 'in-bright', mag: 3, dir: dirAt(0.2, 0.1) }, { id: 'in-faint', mag: 12, dir: dirAt(-0.5, 0.3) }, { id: 'out', mag: 1, dir: dirAt(1.2, 0) }, { id: 'out-minor', mag: 2, dir: dirAt(0, 1.3) },
    { id: 'behind', mag: 0, dir: C.map((x) => -x / D) }, { id: 'mid', mag: 8, pos: dirAt(0.1, 0.05).map((x) => x * 50) }];
  for (let i = 0; i < 100; i++) stars.push({ id: 'f' + i, mag: 14 + i / 10, dir: dirAt(((i * 37) % 100) / 100 - 0.5, ((i * 53) % 100) / 100 - 0.5) });
  const r = starMaskDiscs(stars, C, pa, a, b);
  assert.equal(r.length, 64); assert.deepEqual(r.slice(0, 3).map((d) => d.id), ['in-bright', 'mid', 'in-faint']);
  assert.ok(!r.some((d) => ['out', 'out-minor', 'behind'].includes(d.id)));
  assert.ok(Math.abs(r[0].s - 0.2) < 1e-3 && Math.abs(r[0].t - 0.1) < 1e-3);
  // a star on the nucleus (inside 5 % of a) is never masked: it is the object's own light (M110's nucleus, Phase 7 tour)
  const nuc = starMaskDiscs([{ id: 'nucleus', mag: 1, dir: dirAt(0.03, 0.01) }, { id: 'just-out', mag: 2, dir: dirAt(0.06, 0) }], C, pa, a, b);
  assert.deepEqual(nuc.map((d) => d.id), ['just-out']);              // gnomonic: close to the construction (the points are on the plane already)
  assert.ok(r.every((d, i) => i === 0 || d.mag >= r[i - 1].mag));
  assert.equal(starMaskDiscs(stars, C, pa, a, b, { max: 2 }).length, 2);
  // radius by magnitude, clamped
  const R = (m) => Math.min(MASK_R_MAX, Math.max(MASK_R_MIN, MASK_K * 10 ** (-0.2 * (m - MASK_M0))));
  assert.equal(r[0].r, R(3)); assert.equal(r[1].r, R(8)); assert.equal(R(-5), MASK_R_MAX); assert.equal(R(30), MASK_R_MIN);
  assert.ok(r[0].r > r[1].r && r[1].r > r[2].r - 1e-12);
});

// The committed showcase list the backend prewarm is checked against (frontend/dev/make_showcase_tiles.mjs) is current.
import { showcaseTiles } from './fixtures/hips/showcase.mjs';
test('showcase-tiles.json matches imageTiles', () => {
  const want = JSON.parse(fs.readFileSync(new URL('./fixtures/hips/showcase-tiles.json', import.meta.url), 'utf8'));
  assert.deepEqual(showcaseTiles(), want);
});
