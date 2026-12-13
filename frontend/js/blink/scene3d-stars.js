// 3D star motion (10 floats/star: x y z abs r g b vx vy vz; pos at REF_EPOCH, vel per Julian year).
import { makeStar, makeStarAt, starPosAt } from './starmotion.js';

export const REF_EPOCH = 2016.0, STAR_FLOATS = 10, STAR_STRIDE = STAR_FLOATS * 4, HOST_REFRESH_YEARS = 1;
const J2000_JD = 2451545.0;
const fin = (v) => typeof v === 'number' && Number.isFinite(v);

export const julianYearOfJd = (jd) => 2000 + (jd - J2000_JD) / 365.25;
export const dtYearsOf = (jd, ref = REF_EPOCH) => julianYearOfJd(jd) - ref;

export function gaiaMotion(xyz, pmra, pmdec, rv, epoch = REF_EPOCH) {
  if (!fin(pmra) || !fin(pmdec) || !(Math.hypot(xyz[0], xyz[1], xyz[2]) > 0)) return null;
  const st = makeStarAt(xyz, pmra, pmdec, fin(rv) ? rv : null, epoch);
  const pos = Math.abs(epoch - REF_EPOCH) < 1e-9 ? [xyz[0], xyz[1], xyz[2]] : starPosAt(st, REF_EPOCH);
  return { pos, vel: st.vel, hasRv: fin(rv) };
}

export function contextMotion(c) {
  const st = makeStar(c.ra, c.dec, c.pmra, c.pmdec, c.plx, c.rv, Number.isFinite(c.epoch) ? c.epoch : 1991.25);
  return { pos: starPosAt(st, REF_EPOCH), vel: st.vel, hasRv: fin(c.rv), pm: fin(c.pmra) && fin(c.pmdec) };
}

export function livePositions(pos0, vel, n, dt, out) {
  for (let k = 0, m = 3 * n; k < m; k++) out[k] = pos0[k] + vel[k] * dt;
  return out;
}

export const starPosNow = (pos0, vel, i, dt) => [pos0[3 * i] + vel[3 * i] * dt, pos0[3 * i + 1] + vel[3 * i + 1] * dt, pos0[3 * i + 2] + vel[3 * i + 2] * dt];

export function putStarMotion(gal, i, pos, vel) {
  const o = STAR_FLOATS * i;
  gal[o] = pos[0]; gal[o + 1] = pos[1]; gal[o + 2] = pos[2];
  gal[o + 7] = vel[0]; gal[o + 8] = vel[1]; gal[o + 9] = vel[2];
}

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

export function motionCounts(meta) {
  let moving = 0, rv = 0;
  for (const s of meta) if (s.pm) { moving++; if (Number.isFinite(s.pm.rv)) rv++; }
  return { rv, moving };
}
