// Straight-line star space motion with ERFA eraStarpm light-time correction (shared by rewind and 3D views).
import { D2R, R2D, unit } from './skytime.js';
const AS2R = D2R / 3600, KMS_PCYR = 1.0227121650537077e-6, C_PCYR = 299792.458 * KMS_PCYR;

export function makeStar(ra, dec, pmra, pmdec, plx, rv, epoch) {
  const a = ra * D2R, d = dec * D2R, sa = Math.sin(a), ca = Math.cos(a), sd = Math.sin(d), cd = Math.cos(d);
  const u = [cd * ca, cd * sa, sd], ma = (pmra || 0) * AS2R / 1000, md = (pmdec || 0) * AS2R / 1000;
  const vx = -ma * sa - md * sd * ca, vy = ma * ca - md * sd * sa, vz = md * cd;
  if (!(plx > 0)) return { epoch, r: 0, pos: u, vel: [vx, vy, vz] };
  const r = 1000 / plx, tx = r * vx, ty = r * vy, tz = r * vz;
  const bsr = (rv || 0) * KMS_PCYR / C_PCYR, bst = Math.hypot(tx, ty, tz) / C_PCYR;
  let br = bsr, bt = bst, dop = 1, del = 0;
  for (let i = 0; i < 100; i++) {
    dop = 1 + br; const w = br * br + bt * bt; del = -w / (Math.sqrt(1 - w) + 1);
    const nbr = dop * bsr + del, nbt = dop * bst;
    if (Math.abs(nbr - br) < 1e-15 && Math.abs(nbt - bt) < 1e-15) { br = nbr; bt = nbt; break; }
    br = nbr; bt = nbt;
  }
  const vr = C_PCYR * (dop * bsr + del);
  return { epoch, r, pos: [r * u[0], r * u[1], r * u[2]], vel: [dop * tx + vr * u[0], dop * ty + vr * u[1], dop * tz + vr * u[2]] };
}

export function starAt(st, epj) {
  const dt = epj - st.epoch, P = st.pos, V = st.vel;
  if (!st.r) return { v: unit([P[0] + V[0] * dt, P[1] + V[1] * dt, P[2] + V[2] * dt]), dmag: 0 };
  let te = dt, x = 0, y = 0, z = 0, r2 = st.r;
  for (let k = 0; k < 3; k++) { x = P[0] + V[0] * te; y = P[1] + V[1] * te; z = P[2] + V[2] * te; r2 = Math.hypot(x, y, z); te = dt + (st.r - r2) / C_PCYR; }
  return { v: [x / r2, y / r2, z / r2], dmag: 5 * Math.log10(r2 / st.r) };
}

export const makeStarAt = ([x, y, z], pmra, pmdec, rv, epoch) =>
  makeStar(Math.atan2(y, x) * R2D, Math.atan2(z, Math.hypot(x, y)) * R2D, pmra, pmdec, 1000 / Math.hypot(x, y, z), rv, epoch);

export function starPosAt(st, epj, out = [0, 0, 0]) {
  const dt = epj - st.epoch, P = st.pos, V = st.vel;
  out[0] = P[0] + V[0] * dt; out[1] = P[1] + V[1] * dt; out[2] = P[2] + V[2] * dt;
  return out;
}
export const hasMotion = (st) => st.vel[0] !== 0 || st.vel[1] !== 0 || st.vel[2] !== 0;
