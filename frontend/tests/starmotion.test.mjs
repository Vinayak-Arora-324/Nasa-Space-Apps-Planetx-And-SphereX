// Star-motion module: parity with skytime.makeStar/starAt as recorded at e4b6943 (fixtures/starmotion-baseline.json.gz,
// made by dev/starmotion-baseline.mjs), plus the 3D entry points.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import * as SM from '../js/blink/starmotion.js';
import * as T from '../js/blink/skytime.js';
import { loadRows, EPOCHS } from '../dev/starmotion-baseline.mjs';

const base = JSON.parse(zlib.gunzipSync(fs.readFileSync(fileURLToPath(new URL('./fixtures/starmotion-baseline.json.gz', import.meta.url)))));
const S = base.scale, ang = (a, b) => T.angleBetween(a, b) * Math.PI / 180;

test('skytime re-exports the starmotion functions', () => {
  assert.equal(T.makeStar, SM.makeStar); assert.equal(T.starAt, SM.starAt);
});

test('baseline: all rewind stars at the 8 parity epochs match the recorded skytime outputs (1e-12 rad)', () => {
  assert.equal(base.stars.length, 3145);
  assert.deepEqual(base.epochs, EPOCHS);
  let worst = 0;
  for (const b of base.stars) {
    const st = SM.makeStar(...b.args);
    assert.equal(st.r, b.r, `${b.hip} r`);
    st.pos.forEach((x, i) => assert.equal(Math.round(x * S.pos), b.pos[i], `${b.hip} pos`));
    st.vel.forEach((x, i) => assert.equal(Math.round(x * S.vel), b.vel[i], `${b.hip} vel`));
    EPOCHS.forEach((e, k) => {
      const a = SM.starAt(st, e), v = b.v[k].map((x) => x / S.v);
      worst = Math.max(worst, Math.abs(a.v[0] - v[0]), Math.abs(a.v[1] - v[1]), Math.abs(a.v[2] - v[2]));
      assert.ok(ang(a.v, v) < 1e-12, `${b.hip}@${e}`);
      assert.ok(Math.abs(a.dmag - b.dmag[k] / S.dmag) < 1e-12, `${b.hip}@${e} dmag`);
    });
  }
  assert.ok(worst < 1e-13, `component error ${worst} (fixture rounding only)`);
});

test('makeStarAt equals makeStar with plx = 1000 / r', () => {
  for (const { row: [, ra, dec, pmra, pmdec, plx, rv], epoch } of loadRows().filter((_, i) => i % 7 === 0)) {
    if (!(plx > 0)) continue;
    const a = SM.makeStar(ra, dec, pmra, pmdec, plx, rv, epoch), r = 1000 / plx;
    const D = Math.PI / 180, xyz = [r * Math.cos(dec * D) * Math.cos(ra * D), r * Math.cos(dec * D) * Math.sin(ra * D), r * Math.sin(dec * D)];
    const b = SM.makeStarAt(xyz, pmra, pmdec, rv, epoch);
    assert.ok(Math.abs(b.r - a.r) / a.r < 1e-12);
    const vn = Math.hypot(...a.vel) || 1;
    for (let i = 0; i < 3; i++) {
      assert.ok(Math.abs(b.pos[i] - a.pos[i]) <= 1e-12 * a.r);
      assert.ok(Math.abs(b.vel[i] - a.vel[i]) <= 1e-12 * vn);
    }
  }
});

test('starPosAt matches starAt in direction within 1" over 1900-2100, all rewind stars', () => {
  let worst = 0, worstHip = 0;
  for (const { row: [hip, ra, dec, pmra, pmdec, plx, rv], epoch } of loadRows()) {
    const st = SM.makeStar(ra, dec, pmra, pmdec, plx, rv, epoch);
    for (const e of [1900, 1950, 2016, 2050, 2100]) {
      const p = SM.starPosAt(st, e), n = Math.hypot(...p), s = ang(p.map((x) => x / n), SM.starAt(st, e).v) * 206264.806;
      if (s > worst) { worst = s; worstHip = hip; }
    }
  }
  assert.ok(worst < 1, `worst ${worst}" at HIP ${worstHip}`);
  const out = [9, 9, 9];
  assert.equal(SM.starPosAt(SM.makeStar(10, 20, 100, 0, 5, 0, 2000), 2000, out), out);
});

test("Barnard's star (HIP 87937) moves 19.85' to 1900 and 14.55' to 2100 from 2016.0 (XHIP values)", () => {
  const row = loadRows().find((x) => x.row[0] === 87937), [, ra, dec, pmra, pmdec, plx, rv] = row.row;
  const st = SM.makeStar(ra, dec, pmra, pmdec, plx, rv, row.epoch);
  const back = ang(SM.starAt(st, 2016).v, SM.starAt(st, 1900).v) * 60 * 180 / Math.PI;
  const fwd = ang(SM.starAt(st, 2016).v, SM.starAt(st, 2100).v) * 60 * 180 / Math.PI;
  console.log(`Barnard: 2016 -> 1900 ${back.toFixed(3)}', 2016 -> 2100 ${fwd.toFixed(3)}'`);
  // §20.7 expected 20.1' and 14.5' (flat 10.39"/yr); XHIP's 10.31"/yr and the perspective term give a little less.
  assert.ok(Math.abs(back - 20.1) < 0.3, `${back}`);
  assert.ok(Math.abs(fwd - 14.5) < 0.3, `${fwd}`);
});

test('hasMotion, and a star without rv has no radial velocity component', () => {
  const st = SM.makeStar(100, 20, 500, -300, 100, null, 1991.25);
  assert.ok(SM.hasMotion(st));
  const u = st.pos.map((x) => x / st.r);
  assert.ok(Math.abs(u[0] * st.vel[0] + u[1] * st.vel[1] + u[2] * st.vel[2]) < 1e-3 * Math.hypot(...st.vel));   // only the tiny relativistic term of eraStarpv remains
  assert.equal(SM.hasMotion(SM.makeStar(100, 20, 0, 0, 100, 0, 1991.25)), false);
  assert.equal(SM.hasMotion(SM.makeStar(100, 20, 0, 0, 0, 0, 1991.25)), false);
});

test('a star without parallax: starPosAt is the unit direction plus sky motion', () => {
  const st = SM.makeStar(10, 20, 3600, 0, 0, 0, 2000), p = SM.starPosAt(st, 2100);
  assert.equal(st.r, 0);
  assert.ok(Math.abs(Math.hypot(...p) - 1) < 1e-3);
});
