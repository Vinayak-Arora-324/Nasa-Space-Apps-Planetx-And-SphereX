// Space motion of stars, shared by the whole-sky rewind (rewind.js, through skytime.js) and the 3D star layer.
// Pure functions; the arithmetic of makeStar/starAt is moved verbatim from skytime.js (bit-identical results).
//
// Accuracy (what is and is not modelled):
//   - Straight-line motion through space from position, proper motion, parallax and radial velocity, with the
//     light-time correction used by ERFA eraStarpm (tested against ERFA in tests/skytime.test.mjs).
//   - Stars without a positive parallax move on the sky with constant proper motion (r = 0, unit-direction position).
//   - Not modelled: perspective acceleration beyond the straight line, orbits/binaries, aberration, gravitational deflection.
//   - starPosAt is geometric (no light-time term); its direction differs from starAt by < 1" over 1900-2100 (§21.6.1).
const D2R = Math.PI / 180, AS2R = D2R / 3600;
const KMS_PCYR = 1.0227121650537077e-6;            // 1 km/s in parsec per Julian year
const C_PCYR = 299792.458 * KMS_PCYR;              // speed of light in parsec per Julian year
const unit = (a) => { const n = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / n, a[1] / n, a[2] / n]; };

/**
 * Prepare a star for propagation. ra/dec degrees at `epoch` (Julian year), pm in mas/yr (pmra includes cos dec),
 * plx in mas, rv in km/s. Stars without a positive parallax move on the sky with constant proper motion.
 */
export function makeStar(ra, dec, pmra, pmdec, plx, rv, epoch) {
  const a = ra * D2R, d = dec * D2R, sa = Math.sin(a), ca = Math.cos(a), sd = Math.sin(d), cd = Math.cos(d);
  const u = [cd * ca, cd * sa, sd], p = [-sa, ca, 0], q = [-sd * ca, -sd * sa, cd];
  const ma = (pmra || 0) * AS2R / 1000, md = (pmdec || 0) * AS2R / 1000;
  if (!(plx > 0)) return { epoch, r: 0, pos: u, vel: [ma * p[0] + md * q[0], ma * p[1] + md * q[1], ma * p[2] + md * q[2]] };
  const r = 1000 / plx;
  const t = [r * (ma * p[0] + md * q[0]), r * (ma * p[1] + md * q[1]), r * (ma * p[2] + md * q[2])];
  // Observed -> inertial velocity (special-relativistic light-time terms, as ERFA eraStarpv).
  const bsr = (rv || 0) * KMS_PCYR / C_PCYR, bst = Math.hypot(t[0], t[1], t[2]) / C_PCYR;
  let br = bsr, bt = bst, dop = 1, del = 0;
  for (let i = 0; i < 100; i++) {
    dop = 1 + br; const w = br * br + bt * bt; del = -w / (Math.sqrt(1 - w) + 1);
    const nbr = dop * bsr + del, nbt = dop * bst;
    if (Math.abs(nbr - br) < 1e-15 && Math.abs(nbt - bt) < 1e-15) { br = nbr; bt = nbt; break; }
    br = nbr; bt = nbt;
  }
  const vr = C_PCYR * (dop * bsr + del);
  return { epoch, r, pos: [r * u[0], r * u[1], r * u[2]], vel: [dop * t[0] + vr * u[0], dop * t[1] + vr * u[1], dop * t[2] + vr * u[2]] };
}
/**
 * Where a star appears at Julian year `epj`: { v (ICRS unit vector), dmag (brightness change from distance) }.
 * Straight-line space motion with the light-time correction of ERFA eraStarpm.
 */
export function starAt(st, epj) {
  const dt = epj - st.epoch, P = st.pos, V = st.vel;
  if (!st.r) return { v: unit([P[0] + V[0] * dt, P[1] + V[1] * dt, P[2] + V[2] * dt]), dmag: 0 };
  let te = dt, x = 0, y = 0, z = 0, r2 = st.r;
  for (let k = 0; k < 3; k++) {
    x = P[0] + V[0] * te; y = P[1] + V[1] * te; z = P[2] + V[2] * te;
    r2 = Math.hypot(x, y, z); te = dt + (st.r - r2) / C_PCYR;
  }
  return { v: [x / r2, y / r2, z / r2], dmag: 5 * Math.log10(r2 / st.r) };
}

/**
 * The same state from a 3D position in parsecs (the 3D view's entry): ra/dec from the direction, plx = 1000 / |xyz|.
 * pm in mas/yr (pmra includes cos dec), rv in km/s (null/undefined = 0), epoch in Julian years.
 */
export function makeStarAt(xyzPc, pmra, pmdec, rv, epoch) {
  const [x, y, z] = xyzPc, r = Math.hypot(x, y, z);
  const ra = Math.atan2(y, x) / D2R, dec = Math.atan2(z, Math.hypot(x, y)) / D2R;
  return makeStar(ra, dec, pmra, pmdec, 1000 / r, rv, epoch);
}
/**
 * Geometric position in parsecs at Julian year `epj`: pos + vel * dt, no light-time term. For a star without parallax
 * (r = 0) pos is the unit direction and vel the sky motion in radians/yr, so the result is a point near the unit sphere.
 */
export function starPosAt(st, epj, out = [0, 0, 0]) {
  const dt = epj - st.epoch, P = st.pos, V = st.vel;
  out[0] = P[0] + V[0] * dt; out[1] = P[1] + V[1] * dt; out[2] = P[2] + V[2] * dt;
  return out;
}
/** False when the velocity is exactly zero (nothing to propagate). */
export const hasMotion = (st) => st.vel[0] !== 0 || st.vel[1] !== 0 || st.vel[2] !== 0;
