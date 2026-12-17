// Direction-only sky constants, ellipsoid projection and nebula billboard item (pure).
import * as F from './scene3d-frames.js';
import { smoothstep } from './scene3d-math.js';
import { hashUnit, skyBasis } from './scene3d-orbits.js';
import { nebulaLook } from './scene3d-registry.js';

export const INF_PC = 1e7, MW_FADE_PC = 800, SKY_FADE_PC = MW_FADE_PC, SKY_PICK_MIN = 0.25, NEBULA_MIN_PX = 3;
const D2R = Math.PI / 180, ARCMIN_PER = { arcmin: 1, arcsec: 1 / 60, deg: 60 };
const SH2_BRIGHT = { 1: 0.08, 2: 0.14, 3: 0.22, faint: 0.08, moderate: 0.14, bright: 0.22 };
const add = (a, b, s = 1) => [a[0] + s * b[0], a[1] + s * b[1], a[2] + s * b[2]];

export const arcminOf = (q) => (q && Number.isFinite(q.v) && ARCMIN_PER[q.unit || 'arcmin'] ? q.v * ARCMIN_PER[q.unit || 'arcmin'] : null);
export function skyFade(cam, scalePc = SKY_FADE_PC) { const w = F.worldPc(cam); return 1 / (1 + (Math.hypot(w[0], w[1], w[2]) / scalePc) ** 2); }
export const infinityPickable = (fade) => fade >= SKY_PICK_MIN;
export function relOfEntry(entry, cam) {
  if (entry.atInfinity && entry.dir) { const k = INF_PC * F.unitsPerPc(cam); return [entry.dir[0] * k, entry.dir[1] * k, entry.dir[2] * k]; }
  return cam.frame === 'system' || !entry.galPc ? null : F.relFromCam(cam, entry.galPc);
}
export function ellipseAxes(ra, dec, paDeg) {
  const B0 = skyBasis(ra, dec), cp = Math.cos(paDeg * D2R), sp = Math.sin(paDeg * D2R);
  return { u: B0.u, Mh: [0, 1, 2].map((k) => cp * B0.N[k] + sp * B0.E[k]), mh: [0, 1, 2].map((k) => -sp * B0.N[k] + cp * B0.E[k]) };
}
export function nebulaBase(o, aArcmin, bArcmin) {
  const pr = o.props || {}, v = (q) => (q && Number.isFinite(q.v) ? q.v : null);
  const mag = o.render && Number.isFinite(o.render.mag) ? o.render.mag : (v(pr.vmag) ?? v(pr.bmag));
  if (mag != null && aArcmin > 0 && bArcmin > 0) return Math.min(Math.max(0.5 * Math.pow(10, -0.4 * (mag + 2.5 * Math.log10(Math.PI * aArcmin * bArcmin) - 20)), 0.06), 0.5);
  const br = pr.sh2_bright && pr.sh2_bright.v;
  return SH2_BRIGHT[typeof br === 'string' ? br.toLowerCase() : br] ?? 0.1;
}
export function projectAxes(center, axes, project) {
  const [A, B, C = null] = axes, screen = project(center), ax = [];
  let sxx = 0, sxy = 0, syy = 0, inside = !screen;
  if (!inside) for (const v of [A, B, C]) {
    if (!v) { ax.push([0, 0]); continue; }
    const p1 = project(add(center, v)), p2 = project(add(center, v, -1));
    if (!p1 || !p2) { inside = true; break; }
    const x = (p1[0] - p2[0]) / 2, y = (p1[1] - p2[1]) / 2;
    ax.push([x, y]); sxx += x * x; sxy += x * y; syy += y * y;
  }
  if (inside) return { semiMajorPx: null, semiMinorPx: null, angle: null, cov: null, inside: true, screen, ax: null };
  const mean = (sxx + syy) / 2, R = Math.hypot((sxx - syy) / 2, sxy);
  return { semiMajorPx: Math.sqrt(mean + R), semiMinorPx: Math.sqrt(Math.max(mean - R, 0)), angle: 0.5 * Math.atan2(2 * sxy, sxx - syy), cov: { xx: sxx, xy: sxy, yy: syy }, inside: false, screen, ax };
}
export function nebulaItem(e, cam, ctx = {}) {
  const { project, evidence = false, nearFade = 1 } = ctx;
  if (typeof project !== 'function') return null;
  const o = e.o, p = o.position || {}, ang = (o.size && o.size.angular) || {}, rel = relOfEntry(e, cam);
  if (!rel || !Number.isFinite(p.ra) || !Number.isFinite(p.dec)) return null;
  const atInf = !!e.atInfinity, upc = F.unitsPerPc(cam), dist = Math.hypot(rel[0], rel[1], rel[2]);
  const sFade = atInf ? (ctx.skyFade != null ? ctx.skyFade : skyFade(cam)) : 1;
  const majorAm = arcminOf(ang.major), minorAm = arcminOf(ang.minor), paQ = ang.pa, paKnown = !!paQ && Number.isFinite(paQ.v);
  const minorUnknown = !(minorAm > 0), paUnknown = !paKnown, hollow = e.spec.markerStyle(o) === 'hollow';
  const base = { id: e.id, kind: e.kind, billboard: 'nebula', rel, dist, rgb: e.spec.color(o), look: nebulaLook(o), seed: hashUnit(e.id, 'look'),
    mode: evidence ? 'outline' : 'glow', nearFade, skyFade: sFade, hollow, atInfinity: atInf, candidate: false, paUnknown, minorUnknown, markerAlpha: nearFade * sFade, screen: project(rel) };
  if (!(majorAm > 0)) return { ...base, radiusUnits: 0, alpha: 0, fade: 0, lineAlpha: 0, pxRadius: 0, semiMajorPx: 0, semiMinorPx: 0, angle: 0, inside: false, markerOnly: true, dashed: false };
  const D = atInf ? INF_PC : Math.hypot(e.galPc[0], e.galPc[1], e.galPc[2]), minor = minorUnknown || (evidence && paUnknown) ? majorAm : minorAm;
  const { u, Mh, mh } = ellipseAxes(p.ra, p.dec, paKnown ? paQ.v : evidence ? 0 : 180 * hashUnit(e.id, 'pa'));
  const lenA = D * upc * Math.tan((majorAm * D2R / 60) / 2), lenB = D * upc * Math.tan((minor * D2R / 60) / 2);
  const axes = [Mh.map((x) => x * lenA), mh.map((x) => x * lenB)], pj = projectAxes(rel, atInf ? axes : [...axes, u.map((x) => x * lenB)], project);
  const dashed = evidence && (hollow || paUnknown);
  if (pj.inside) return { ...base, radiusUnits: lenA, alpha: 0, fade: 0, lineAlpha: 0, pxRadius: Infinity, semiMajorPx: null, semiMinorPx: null, angle: null, inside: true, markerOnly: false, dashed };
  const fade = atInf ? 1 : smoothstep(1, 3, dist / lenA), alpha = nebulaBase(o, majorAm / 2, minor / 2) * (atInf ? sFade : fade) * nearFade;
  return { ...base, radiusUnits: lenA, alpha, fade, lineAlpha: nearFade * sFade, pxRadius: pj.semiMajorPx, semiMajorPx: pj.semiMajorPx, semiMinorPx: pj.semiMinorPx, angle: pj.angle, inside: false, markerOnly: pj.semiMajorPx < NEBULA_MIN_PX, dashed };
}
