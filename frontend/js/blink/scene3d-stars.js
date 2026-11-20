// The 3D star layer's motion (docs/object-framework.md section 21.6.2), pure so tests can run it without WebGL.
//
// Star vertex layout, 10 floats (stride 40 bytes): x y z abs r g b vx vy vz
//   x y z      position at the reference epoch REF_EPOCH (2016.0, Gaia DR3): parsecs in the galaxy buffer; AU relative to the host star in a system-frame buffer
//   abs        absolute G magnitude;  r g b  colour
//   vx vy vz   velocity: pc per Julian year in the galaxy buffer; AU per year, star minus host, in a system-frame buffer
// The vertex shader draws  pos + vel * u_dtYears  with u_dtYears = clock Julian year - REF_EPOCH. A clock change costs one uniform; nothing is refilled.
// CPU positions (picking, labels, the autopilot, host resolver) are the same sum in doubles (livePositions / starPosNow).
import { makeStar, makeStarAt, starPosAt } from './starmotion.js';

export const REF_EPOCH = 2016.0;
export const STAR_FLOATS = 10;
export const STAR_STRIDE = STAR_FLOATS * 4;
export const HOST_REFRESH_YEARS = 1;               // hosted records follow a moving host once the clock has moved this far since the last refresh (and on settle)
const J2000_JD = 2451545.0;

/** The clock's Julian year (TT) from a Julian date. */
export const julianYearOfJd = (jd) => 2000 + (jd - J2000_JD) / 365.25;
/** Years from the reference epoch: the u_dtYears uniform. */
export const dtYearsOf = (jd, ref = REF_EPOCH) => julianYearOfJd(jd) - ref;

const fin = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * A Gaia row's motion. xyz (pc, ICRS) is at `epoch`; pmra (includes cos dec), pmdec in mas/yr, rv km/s or null.
 * Returns { pos, vel (pc/yr), hasRv } with pos at REF_EPOCH (exactly xyz when epoch is REF_EPOCH), or null when the row has no proper motion
 * (a payload without the columns, or a null value) or no distance: that star stays fixed and its card says "motion not available".
 */
export function gaiaMotion(xyz, pmra, pmdec, rv, epoch = REF_EPOCH) {
  if (!fin(pmra) || !fin(pmdec) || !(Math.hypot(xyz[0], xyz[1], xyz[2]) > 0)) return null;
  const st = makeStarAt(xyz, pmra, pmdec, fin(rv) ? rv : null, epoch);
  const pos = Math.abs(epoch - REF_EPOCH) < 1e-9 ? [xyz[0], xyz[1], xyz[2]] : starPosAt(st, REF_EPOCH);
  return { pos, vel: st.vel, hasRv: fin(rv) };
}
/**
 * A context star (contextStars: ra, dec deg, pmra, pmdec mas/yr, plx mas, rv km/s, epoch 1991.25): makeStar, then carried once to REF_EPOCH so that
 * every buffer position is at one epoch. Without pm in the record it is fixed at its catalogue position (null motion).
 */
export function contextMotion(c) {
  const st = makeStar(c.ra, c.dec, c.pmra, c.pmdec, c.plx, c.rv, Number.isFinite(c.epoch) ? c.epoch : 1991.25);
  const pm = fin(c.pmra) && fin(c.pmdec);
  return { pos: starPosAt(st, REF_EPOCH), vel: st.vel, hasRv: fin(c.rv), pm };
}

/** out[3i..] = pos0 + vel * dt for n stars (doubles). Returns out. */
export function livePositions(pos0, vel, n, dt, out) {
  for (let k = 0, m = 3 * n; k < m; k++) out[k] = pos0[k] + vel[k] * dt;
  return out;
}
/** One star's position at dt years from the reference epoch. */
export function starPosNow(pos0, vel, i, dt) {
  return [pos0[3 * i] + vel[3 * i] * dt, pos0[3 * i + 1] + vel[3 * i + 1] * dt, pos0[3 * i + 2] + vel[3 * i + 2] * dt];
}
/** Write position and velocity of star i into a 10-float-per-star array (galaxy buffer, pc and pc/yr). */
export function putStarMotion(gal, i, pos, vel) {
  const o = STAR_FLOATS * i;
  gal[o] = pos[0]; gal[o + 1] = pos[1]; gal[o + 2] = pos[2];
  gal[o + 7] = vel[0]; gal[o + 8] = vel[1]; gal[o + 9] = vel[2];
}
/**
 * The system-frame copy of the galaxy buffer: positions in AU from the host's position at the reference epoch, velocities in AU/yr relative to the host
 * (so pos + vel * dt is the star seen from the host at any date). host: { pos: [x, y, z] pc at REF_EPOCH, vel: [..] pc/yr }.
 */
export function systemStarData(gal, pos0, vel, n, host, auPerPc) {
  const d = new Float32Array(gal);
  for (let i = 0; i < n; i++) {
    const o = STAR_FLOATS * i;
    for (let k = 0; k < 3; k++) {
      d[o + k] = (pos0[3 * i + k] - host.pos[k]) * auPerPc;
      d[o + 7 + k] = (vel[3 * i + k] - host.vel[k]) * auPerPc;
    }
  }
  return d;
}
/** Count the stars with a measured motion and, of those, the ones with a radial velocity (the time bar's "radial velocities for N of M"). */
export function motionCounts(meta) {
  let m = 0, n = 0;
  for (const s of meta) if (s.pm) { m++; if (Number.isFinite(s.pm.rv)) n++; }
  return { rv: n, moving: m };
}
