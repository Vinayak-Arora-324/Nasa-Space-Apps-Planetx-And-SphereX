// Galaxy and Milky Way billboard items and clip-space quad builder (pure).
import * as F from './scene3d-frames.js';
import { smoothstep, radecToXyz, cross, norm } from './scene3d-math.js';
import { hashUnit } from './scene3d-orbits.js';
import { INF_PC, relOfEntry, skyFade, projectAxes, arcminOf, ellipseAxes } from './scene3d-nebula.js';
import { galaxyLook, galaxySemiMajorPc, isMilkyWay } from './scene3d-registry.js';

export const GALAXY_MIN_PX = 3, GALAXY_SKY_FADE_PC = 1e5, GALAXY_FADE_PC = [2e4, 4e4], MW_DISC_SCALES = 6, GALAXY_INSIDE_K = 0.05, GALAXY_VERTEX_FLOATS = 18;
const D2R = Math.PI / 180, MW_ALPHA = 0.3;
const MW_DEFAULTS = { ngp_ra: 192.85948, ngp_dec: 27.12825, l_node: 32.93192, thin_disc_scale_length: 2600, thin_disc_scale_height: 300, bar_half_length: 5000, bar_angle: 27 };
const num = (q) => (q && Number.isFinite(q.v) ? q.v : null);
const scale = (v, k) => [v[0] * k, v[1] * k, v[2] * k];
const addv = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export function galaxyFade(cam) { const w = F.worldPc(cam); return 1 - smoothstep(GALAXY_FADE_PC[0], GALAXY_FADE_PC[1], Math.hypot(w[0], w[1], w[2])); }
export function galaxySurfacePc(o, distPc) {
  if (isMilkyWay(o)) {
    const q = o.props && o.props.thin_disc_scale_length, R = MW_DISC_SCALES * (q && Number.isFinite(q.v) ? q.v : MW_DEFAULTS.thin_disc_scale_length);
    return distPc > R ? distPc - R : Infinity;
  }
  return Math.max(distPc - (galaxySemiMajorPc(o) || 0), GALAXY_INSIDE_K * distPc);
}
export function galaxyBase(o, aArcmin, bArcmin) {
  const pr = o.props || {}; let sb = num(pr.surface_brightness);
  if (sb == null) {
    const mag = num(pr.mag_b) ?? (o.render && Number.isFinite(o.render.mag) ? o.render.mag : null) ?? num(pr.mag_v);
    if (mag == null || !(aArcmin > 0) || !(bArcmin > 0)) return 0.1;
    sb = mag + 2.5 * Math.log10(Math.PI * aArcmin * bArcmin) + 8.89;
  }
  return clamp(0.35 * Math.pow(10, -0.4 * (sb - 22.5)), 0.04, 0.6);
}
export function galaxyItem(e, cam, ctx = {}) {
  const { project, evidence = false } = ctx;
  if (typeof project !== 'function') return null;
  const o = e.o, p = o.position || {}, ang = (o.size && o.size.angular) || {}, rel = relOfEntry(e, cam);
  if (!rel || !Number.isFinite(p.ra) || !Number.isFinite(p.dec)) return null;
  const atInf = !!e.atInfinity, upc = F.unitsPerPc(cam), dist = Math.hypot(rel[0], rel[1], rel[2]);
  const sFade = atInf ? (ctx.skyFade != null ? ctx.skyFade : skyFade(cam, (e.spec && e.spec.skyFadePc) || GALAXY_SKY_FADE_PC)) : 1;
  const majorAm = arcminOf(ang.major), minorAm = arcminOf(ang.minor), paQ = ang.pa, paKnown = !!paQ && Number.isFinite(paQ.v);
  const minorUnknown = !(minorAm > 0), paUnknown = !paKnown, hollow = e.spec.markerStyle(o) === 'hollow', L = galaxyLook(o), tilt = hashUnit(e.id, 'tilt') < 0.5 ? -1 : 1;
  const base = { id: e.id, kind: e.kind, billboard: 'galaxy', rel, dist, rgb: e.spec.color(o), look: L.look, hubble: L.hubble,
    shape: { ...L, barAzimuth: Math.PI * hashUnit(e.id, 'bar') }, seed: hashUnit(e.id, 'look'), tilt, mode: evidence ? 'outline' : 'glow',
    skyFade: sFade, hollow, atInfinity: atInf, candidate: false, paUnknown, minorUnknown, markerAlpha: sFade, screen: project(rel) };
  if (!(majorAm > 0)) return { ...base, radiusUnits: 0, alpha: 0, fade: 0, lineAlpha: 0, pxRadius: 0, semiMajorPx: 0, semiMinorPx: 0, angle: 0, affine: null, cov: null, inside: false, markerOnly: true, dashed: false };
  const D = atInf ? INF_PC : Math.hypot(e.galPc[0], e.galPc[1], e.galPc[2]), minor = minorUnknown || (evidence && paUnknown) ? majorAm : minorAm;
  const { u, Mh, mh } = ellipseAxes(p.ra, p.dec, paKnown ? paQ.v : evidence ? 0 : 180 * hashUnit(e.id, 'pa'));
  const rho = Math.tan((majorAm * D2R / 60) / 2), r = D * upc * rho, q = clamp(Math.tan((minor * D2R / 60) / 2) / rho, 0, 1);
  let axes;
  if (L.look === 'elliptical') {
    const B = scale(mh, r * q); axes = [scale(Mh, r), B, atInf ? null : scale(u, Math.hypot(B[0], B[1], B[2]))];
  } else {
    const ci = q, si = Math.sqrt(Math.max(1 - q * q, 0)), t = si > 0 ? Math.min(0.1, (0.99 * ci) / si) : 0.1;
    const kB = 1 / (1 - (rho * si) ** 2), kC = 1 / (1 - (t * rho * ci) ** 2), beta = Math.sqrt(Math.max(ci * ci - (t * si * kC) ** 2, 0)) / kB;
    axes = [scale(Mh, r), addv(scale(mh, r * beta), scale(u, r * tilt * si)), scale(addv(scale(u, -ci), scale(mh, tilt * si)), r * t)];
  }
  const pj = projectAxes(rel, axes, project), dashed = evidence && (hollow || paUnknown);
  if (pj.inside) return { ...base, radiusUnits: r, alpha: 0, fade: 0, lineAlpha: 0, pxRadius: Infinity, semiMajorPx: null, semiMinorPx: null, angle: null, affine: null, cov: null, inside: true, markerOnly: false, dashed };
  const fade = atInf ? 1 : smoothstep(1, 3, dist / r), alpha = galaxyBase(o, majorAm / 2, minor / 2) * (atInf ? sFade : fade);
  return { ...base, radiusUnits: r, alpha, fade, lineAlpha: sFade, pxRadius: pj.semiMajorPx, semiMajorPx: pj.semiMajorPx, semiMinorPx: pj.semiMinorPx, angle: pj.angle,
    cov: pj.cov, affine: { a: pj.ax[0], b: pj.ax[1], c: pj.ax[2] }, inside: false, markerOnly: pj.semiMajorPx < GALAXY_MIN_PX, dashed };
}
export function galacticAxes(ngpRa, ngpDec, lNodeDeg) {
  const n = radecToXyz(ngpRa, ngpDec, 1), a = ngpRa * D2R, node = [-Math.sin(a), Math.cos(a), 0], l = lNodeDeg * D2R, nxn = cross(n, node);
  const x = norm(addv(scale(node, Math.cos(l)), scale(nxn, -Math.sin(l))));
  return { n, x, y: cross(n, x) };
}
export function milkyWayItem(e, cam, ctx = {}) {
  const { project, evidence = false } = ctx;
  if (typeof project !== 'function') return null;
  const o = e.o, pr = o.props || {}, rel = relOfEntry(e, cam); if (!rel) return null;
  const val = (k) => num(pr[k]) ?? MW_DEFAULTS[k], upc = F.unitsPerPc(cam), dist = Math.hypot(rel[0], rel[1], rel[2]);
  const g = ctx.galaxyFade != null ? ctx.galaxyFade : galaxyFade(cam), present = 1 - g;
  const ax = galacticAxes(val('ngp_ra'), val('ngp_dec'), val('l_node')), Rpc = MW_DISC_SCALES * val('thin_disc_scale_length'), R = Rpc * upc, zh = val('thin_disc_scale_height') * upc, phi = val('bar_angle') * D2R;
  const base = { id: e.id, kind: e.kind, billboard: 'milky_way', rel, dist, radiusUnits: R, rgb: e.spec.color(o), look: 'milky_way', hubble: null, shape: galaxyLook(o),
    seed: hashUnit(e.id, 'look'), tilt: 1, skyFade: 1, hollow: false, atInfinity: false, candidate: false, paUnknown: false, minorUnknown: false, galaxyFade: g, markerAlpha: present,
    screen: project(rel), disc: { radiusUnits: R, scaleLength: 1 / MW_DISC_SCALES, thickness: zh / R }, bar: { halfLength: val('bar_half_length') / Rpc, angle: phi, dir: [Math.sin(phi), Math.cos(phi)] } };
  const marker = { ...base, mode: 'marker', alpha: 0, fade: 0, lineAlpha: 0, dashed: false };
  if (evidence) return { ...marker, pxRadius: 0, semiMajorPx: 0, semiMinorPx: 0, angle: 0, affine: null, cov: null, inside: false, markerOnly: true };
  const pj = projectAxes(rel, [scale(ax.y, R), scale(ax.x, -R), scale(ax.n, zh)], project);
  if (pj.inside) return { ...marker, mode: 'glow', pxRadius: Infinity, semiMajorPx: null, semiMinorPx: null, angle: null, affine: null, cov: null, inside: true, markerOnly: false };
  const fade = smoothstep(1, 3, dist / R);
  return { ...base, mode: 'glow', alpha: MW_ALPHA * fade * present, fade, lineAlpha: 0, dashed: false, pxRadius: pj.semiMajorPx, semiMajorPx: pj.semiMajorPx, semiMinorPx: pj.semiMinorPx,
    angle: pj.angle, cov: pj.cov, affine: { a: pj.ax[0], b: pj.ax[1], c: pj.ax[2] }, inside: false, markerOnly: pj.semiMajorPx < GALAXY_MIN_PX };
}
export function galaxyCoords(it, dx, dy) {
  const ct = Math.cos(it.angle || 0), sn = Math.sin(it.angle || 0), a = Math.max(it.semiMajorPx, 1e-6), b = Math.max(it.semiMinorPx, 0.5);
  const out = { u: (dx * ct + dy * sn) / a, v: (-dx * sn + dy * ct) / b, du: 0, dv: 0 }, m = it.affine;
  if (m) { const det = m.a[0] * m.b[1] - m.a[1] * m.b[0]; if (Math.abs(det) > 1e-9) { out.du = (dx * m.b[1] - dy * m.b[0]) / det; out.dv = (m.a[0] * dy - m.a[1] * dx) / det; } }
  return out;
}
export function galaxyShaderParams(it) {
  const sh = it.shape || {}, m = it.affine;
  let face = 1;
  if (m) { const det = Math.abs(m.a[0] * m.b[1] - m.a[1] * m.b[0]), a2 = m.a[0] * m.a[0] + m.a[1] * m.a[1]; face = a2 > 0 ? smoothstep(0.03, 0.15, det / a2) : 0; }
  const P = { mode: 0, bulge: 0.3, pitch: 0, barHalf: 0, barAz: 0, scale: 0.28, face, blobs: 0 };
  if (it.billboard === 'milky_way') return { ...P, bulge: sh.bulge ?? 0.3, pitch: Math.tan((sh.pitchDeg || 15) * D2R), barHalf: it.bar.halfLength, barAz: Math.PI / 2 - it.bar.angle, scale: it.disc.scaleLength };
  if (it.look === 'elliptical') return { ...P, mode: 1, bulge: 1 };
  if (it.look === 'irregular') return { ...P, mode: 2, bulge: 0, scale: 0.35 };
  if (it.look === 'group') return { ...P, mode: 3, bulge: 0, blobs: sh.blobs || 2 };
  const spiral = it.look === 'spiral' || it.look === 'barred_spiral';
  return { ...P, bulge: sh.bulge ?? 0.3, pitch: spiral ? Math.tan((sh.pitchDeg || 15) * D2R) : 0, barHalf: sh.bar ? 0.32 : 0, barAz: sh.barAzimuth || 0 };
}
export function galaxyQuad(it, W, H, { quad = 1.3, rect = null } = {}) {
  if (!it.screen || !(it.semiMajorPx > 0)) return null;
  let g = rect;
  if (!g) {
    const a = it.semiMajorPx, b = Math.max(it.semiMinorPx, 0.5), th = it.angle || 0, ct = Math.cos(th), sn = Math.sin(th);
    const ex = quad * (Math.abs(a * ct) + Math.abs(b * sn)), ey = quad * (Math.abs(a * sn) + Math.abs(b * ct));
    g = [it.screen[0] - ex, it.screen[1] - ey, it.screen[0] + ex, it.screen[1] + ey];
  }
  const x0 = Math.max(0, g[0]), x1 = Math.min(W, g[2]), y0 = Math.max(0, g[1]), y1 = Math.min(H, g[3]);
  if (!(x1 > x0 && y1 > y0)) return null;
  const P = galaxyShaderParams(it), data = new Float32Array(6 * GALAXY_VERTEX_FLOATS);
  let k = 0;
  for (const [cx, cy] of [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]]) {
    const px = cx < 0 ? x0 : x1, py = cy < 0 ? y0 : y1, c = galaxyCoords(it, px - it.screen[0], py - it.screen[1]);
    data.set([px / W * 2 - 1, 1 - py / H * 2, c.u, c.v, c.du, c.dv, it.rgb[0], it.rgb[1], it.rgb[2], it.alpha, P.mode, it.seed * 97, P.bulge, P.face, P.mode === 3 ? P.blobs : P.pitch, P.barHalf, P.barAz, P.scale], k);
    k += GALAXY_VERTEX_FLOATS;
  }
  return data;
}
