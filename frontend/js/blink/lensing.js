// Gravitational lensing by black holes (Nemiroff & Bonnell; Keeton & Petters 2005 weak-field series). Pure maths.
import { dot, cross } from './skytime.js';
import { smoothstep } from './util.js';

export const SHADOW_PER_RS = 2.598, MU_MAX = 1e4, MAX_LENSES = 4, ACTIVE_MIN_PX = 0.5;
export const LENS_REAL = 0, LENS_ENLARGED = 1, LENS_CAPPED = 2, LENS_FLOATS = 12;
export const GM_SUN = 1.3271244e20, C_LIGHT = 299792458, RS_SUN_KM = 2 * GM_SUN / (C_LIGHT * C_LIGHT) / 1000;
const HALF_PI = Math.PI / 2, TINY = 1e-300, len3 = (a) => Math.sqrt(dot(a, a));

export const einsteinAngle = (rs, Dd, rho = 1) => Math.sqrt(2 * rs * rho / Dd);
export const pointLensMu = (u) => { const b = (u * u + 2) / (2 * u * Math.sqrt(u * u + 4)); return { plus: b + 0.5, minus: b - 0.5, total: Math.abs(b + 0.5) + Math.abs(b - 0.5) }; };
export function alphaHat(b, m) {
  const bc2 = 4 * SHADOW_PER_RS * m, x = m / Math.max(b, bc2), a = 4 * x + 3.75 * Math.PI * x * x + (128 / 3) * x ** 3;
  return b >= bc2 ? a : a * bc2 / Math.max(b, TINY);
}
export function alphaHatPrime(b, m) {
  if (b < 4 * SHADOW_PER_RS * m) return -alphaHat(b, m) / Math.max(b, TINY);
  const x = m / b; return -(4 * x + 7.5 * Math.PI * x * x + 128 * x ** 3) / b;
}
export const taperWeight = (theta, lens) => (!(lens.taperOut > 0) ? 1 : 1 - smoothstep(lens.taperIn, lens.taperOut, theta));
const taperWeightPrime = (theta, lens) => {
  if (!(lens.taperOut > lens.taperIn) || theta <= lens.taperIn || theta >= lens.taperOut) return 0;
  const w = lens.taperOut - lens.taperIn, t = (theta - lens.taperIn) / w; return -6 * t * (1 - t) / w;
};
export const deflection = (theta, lens, rho) => (!(theta > 0) || theta >= HALF_PI || !(rho > 0) ? 0 : rho * taperWeight(theta, lens) * alphaHat(lens.Dd * Math.sin(theta), 0.5 * lens.rsDrawn));
export function deflectionPrime(theta, lens, rho) {
  if (!(theta > 0) || theta >= HALF_PI || !(rho > 0)) return 0;
  const b = lens.Dd * Math.sin(theta), m = 0.5 * lens.rsDrawn;
  return rho * (taperWeightPrime(theta, lens) * alphaHat(b, m) + taperWeight(theta, lens) * alphaHatPrime(b, m) * lens.Dd * Math.cos(theta));
}
export function rhoOf(srcRel, lensRel, lensDir) {
  const d = [srcRel[0] - lensRel[0], srcRel[1] - lensRel[1], srcRel[2] - lensRel[2]];
  if (!(dot(d, lensDir) > 0)) return 0;
  const Ds = len3(srcRel); return Ds > 0 ? Math.min(1, len3(d) / Ds) : 0;
}
export function deflectVec(n, lens, rho) {
  const l = lens.dir, c = dot(n, l), s = len3(cross(n, l)); if (s < TINY) return [0, 0, 0];
  const a = deflection(Math.atan2(s, c), lens, rho) / s;
  return [a * (l[0] - c * n[0]), a * (l[1] - c * n[1]), a * (l[2] - c * n[2])];
}
function rotateBy(n, v) {
  const phi = len3(v); if (phi < TINY) return [n[0], n[1], n[2]];
  const cs = Math.cos(phi), sn = Math.sin(phi) / phi; return [n[0] * cs + v[0] * sn, n[1] * cs + v[1] * sn, n[2] * cs + v[2] * sn];
}
export const inverseDir = (n, lens, rho = 1) => rotateBy(n, deflectVec(n, lens, rho));
export function inverseDirSum(n, lenses, rhos) {
  let vx = 0, vy = 0, vz = 0;
  for (let i = 0; i < lenses.length; i++) { const d = deflectVec(n, lenses[i], Array.isArray(rhos) ? rhos[i] : rhos); vx += d[0]; vy += d[1]; vz += d[2]; }
  return rotateBy(n, [vx, vy, vz]);
}
export function forwardImages(beta, lens, rho, steps = 2) {
  const sgn = beta < 0 ? -1 : 1, bAbs = Math.abs(beta);
  if (!(rho > 0)) return [{ theta: beta, mu: 1, dropped: false }, { theta: 0, mu: 0, dropped: true }];
  const thE = lens.thetaEInf * Math.sqrt(rho), root = Math.sqrt(bAbs * bAbs + 4 * thE * thE);
  return [0, 1].map((k) => {
    let th = 0.5 * (k === 0 ? bAbs + root : bAbs - root);
    for (let i = 0; i < steps; i++) { const a = Math.abs(th), al = th < 0 ? -deflection(a, lens, rho) : deflection(a, lens, rho), fp = 1 - deflectionPrime(a, lens, rho); if (Math.abs(fp) > 1e-12) th -= (th - al - bAbs) / fp; }
    const a = Math.abs(th), fp = 1 - deflectionPrime(a, lens, rho), dropped = a < lens.thetaC;
    return { theta: sgn * th, mu: dropped ? 0 : bAbs > 0 && fp > 1e-12 ? Math.min(MU_MAX, Math.abs(th / bAbs / fp)) : MU_MAX, dropped };
  });
}
export function lensParams(item, pxPerRad) {
  const r = item.rel, d = len3(r), Dd = item.dist > 0 ? item.dist : d, rsDrawn = item.rsDrawn ?? item.rs * (item.factor > 0 ? item.factor : 1), tp = item.taper;
  return { dir: d > 0 ? [r[0] / d, r[1] / d, r[2] / d] : [0, 0, 1], Dd, rsDrawn, thetaEInf: einsteinAngle(rsDrawn, Dd, 1), thetaC: 2 * SHADOW_PER_RS * rsDrawn / Dd, taperIn: tp ? tp.inPx / pxPerRad : 0, taperOut: tp ? tp.outPx / pxPerRad : 0, mode: item.mode === 'enlarged' ? LENS_ENLARGED : item.mode === 'capped' ? LENS_CAPPED : LENS_REAL };
}
export function packLenses(items, pxPerRad) {
  const act = items.filter((it) => (it.mode === 'real' || it.mode === 'enlarged' || it.mode === 'capped') && it.thetaEPx >= ACTIVE_MIN_PX && it.dist > 0).sort((a, b) => b.thetaEPx - a.thetaEPx).slice(0, MAX_LENSES);
  const data = new Float32Array(MAX_LENSES * LENS_FLOATS);
  act.forEach((it, i) => { const p = lensParams(it, pxPerRad); data.set([p.dir[0], p.dir[1], p.dir[2], p.Dd, p.thetaEInf, p.thetaC, p.taperIn, p.taperOut, p.mode, p.rsDrawn, 0, 0], i * LENS_FLOATS); });
  return { data, count: act.length, items: act };
}
