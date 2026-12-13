// Solar System planet visual metadata, IAU spin frames and procedural exoplanet descriptors.
import { radecToXyz, cross, norm, rotateView } from './scene3d-math.js';

const D2R = Math.PI / 180, BASE = './data/planets/';
export const J2000_JD = 2451545.0;
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const lerp3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
export const lin3 = (c) => [Math.pow(clamp(c[0], 0, 1), 2.2), Math.pow(clamp(c[1], 0, 1), 2.2), Math.pow(clamp(c[2], 0, 1), 2.2)];
export function hashStr(id, salt = '') {
  let h = 2166136261; const s = `${id || ''}|${salt}`;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
}

const mkPlanet = (tex, pole, W0, Wdot, atmCol, atmAmp, bump, ocean, rough, surf, extra) => ({ tex: BASE + tex, pole, W0, Wdot, atmCol, atmAmp, bump, ocean, rough, surf, ...extra });
export const PLANET_VISUALS = {
  Mercury: mkPlanet('mercury.webp', [281.01, 61.45], 329.5469, 6.1385025, [0, 0, 0], 0, 1.45, 0, 0.9, 1.15),
  Venus: mkPlanet('venus_atmosphere.webp', [272.76, 67.16], 160.20, -1.4813688, [1, 0.78, 0.42], 0.68, 0, 0, 0.35, 1.25, { cloudDrift: -88 }),
  Earth: mkPlanet('earth_daymap.webp', [0, 90], 190.147, 360.9856235, [0.16, 0.48, 1], 0.92, 0.38, 1, 0.2, 1.25, { clouds: BASE + 'earth_clouds.webp', night: BASE + 'earth_nightmap.webp' }),
  Moon: mkPlanet('moon.webp', [269.99, 66.54], 38.3213, 13.17635815, [0, 0, 0], 0, 1.65, 0, 0.95, 1.12),
  Mars: mkPlanet('mars.webp', [317.68, 52.89], 176.630, 350.89198226, [0.92, 0.44, 0.22], 0.38, 1.05, 0, 0.75, 1.18),
  Jupiter: mkPlanet('jupiter.webp', [268.06, 64.50], 284.95, 870.536, [0.68, 0.76, 0.92], 0.22, 0, 0, 0.3, 1.22),
  Saturn: mkPlanet('saturn.webp', [40.59, 83.54], 38.90, 810.7939, [0.88, 0.80, 0.56], 0.22, 0, 0, 0.3, 1.20, { ringTex: BASE + 'saturn_ring_alpha.webp', ring: { inner: 1.11, outer: 2.33 } }),
  Uranus: mkPlanet('uranus.webp', [257.31, -15.18], 203.81, -501.1600928, [0.34, 0.82, 0.94], 0.48, 0, 0, 0.25, 1.22),
  Neptune: mkPlanet('neptune.webp', [299.33, 42.95], 253.18, 536.3128492, [0.16, 0.44, 1], 0.58, 0, 0, 0.25, 1.22),
};
export const planetVisual = (name) => (name && PLANET_VISUALS[name]) || null;

export function planetBasis(vis, jd = J2000_JD) {
  const [raDeg, decDeg] = vis && vis.pole ? vis.pole : [0, 90], z = radecToXyz(raDeg, decDeg, 1);
  const a = raDeg * D2R, n = Math.abs(decDeg) > 89.999 ? [1, 0, 0] : [-Math.sin(a), Math.cos(a), 0], q = norm(cross(z, n));
  const rate = vis && Number.isFinite(vis.cloudDrift) ? vis.cloudDrift : (vis && Number.isFinite(vis.Wdot) ? vis.Wdot : 0);
  const w = (((vis && Number.isFinite(vis.W0) ? vis.W0 : 0) + rate * (jd - J2000_JD)) % 360) * D2R, cw = Math.cos(w), sw = Math.sin(w);
  return { x: [cw * n[0] + sw * q[0], cw * n[1] + sw * q[1], cw * n[2] + sw * q[2]], y: [-sw * n[0] + cw * q[0], -sw * n[1] + cw * q[1], -sw * n[2] + cw * q[2]], z };
}
export function viewToBody3(R, basis) {
  const xv = rotateView(R, basis.x), yv = rotateView(R, basis.y), zv = rotateView(R, basis.z);
  return new Float32Array([xv[0], yv[0], zv[0], xv[1], yv[1], zv[1], xv[2], yv[2], zv[2]]);
}

export const EXO_TYPE = { none: 0, lava: 1, rocky: 2, temperate: 3, subneptune: 4, gasgiant: 5 };
const radiusEarthOf = (o) => {
  const q = o && o.size && o.size.radius; if (!q || !Number.isFinite(q.v) || q.v <= 0) return null;
  return q.unit === 'Rjup' ? q.v * 11.209 : q.unit === 'km' ? q.v / 6371 : q.unit === 'Rsun' ? q.v * 109.1 : q.v;
};
const massEarthOf = (o) => {
  const pr = (o && o.props) || {}, q = pr.mass && Number.isFinite(pr.mass.v) ? pr.mass : pr.msini && Number.isFinite(pr.msini.v) ? pr.msini : null;
  return q && q.v > 0 ? (q.unit === 'Mjup' ? q.v * 317.828 : q.v) : null;
};
export const exoEqTempK = (lumLsun, distAu) => clamp(255 * Math.pow(Number.isFinite(lumLsun) && lumLsun > 0 ? lumLsun : 1, 0.25) / Math.sqrt(Math.max(Number.isFinite(distAu) && distAu > 0 ? distAu : 1, 1e-4)), 25, 4500);
export function hostLightColor(hostModel) {
  const rgb = hostModel && Array.isArray(hostModel.rgb) && hostModel.rgb.length >= 3 ? hostModel.rgb : null;
  if (!rgb) return [1, 1, 1];
  const lin = lin3(rgb), m = Math.max(lin[0], lin[1], lin[2], 1e-4);
  return [lerp(1, lin[0] / m, 0.5), lerp(1, lin[1] / m, 0.5), lerp(1, lin[2] / m, 0.5)];
}

const pickBand = (bands, teqK) => bands.find((b) => teqK < b[0]) || bands[bands.length - 1];
const ROCKY_BANDS = [
  [175, [[0.32, 0.36, 0.44], [0.46, 0.48, 0.54]], [[0.62, 0.66, 0.74], [0.76, 0.78, 0.84]], [[0.88, 0.92, 0.97], [0.88, 0.92, 0.97]], [[0.45, 0.65, 0.92], [0.45, 0.65, 0.92]], (rE, h4) => (rE > 1.1 ? 0.22 * h4 : 0)],
  [450, [[0.36, 0.22, 0.16], [0.42, 0.34, 0.26]], [[0.74, 0.42, 0.26], [0.76, 0.62, 0.44]], [[0.88, 0.68, 0.50], [0.82, 0.78, 0.72]], [[0.92, 0.46, 0.24], [0.95, 0.76, 0.44]], (rE, h4) => (rE > 0.85 ? 0.18 + 0.32 * h4 : 0)],
  [Infinity, [[0.22, 0.20, 0.21], [0.36, 0.28, 0.22]], [[0.48, 0.42, 0.38], [0.74, 0.56, 0.36]], [[0.72, 0.64, 0.56], [0.92, 0.80, 0.58]], [[0.95, 0.68, 0.38], [0.95, 0.68, 0.38]], (rE, h4) => (rE > 1 ? 0.15 + 0.42 * h4 : 0)],
];
const SUBNEP_BANDS = [
  [260, [[0.14, 0.34, 0.72], [0.24, 0.56, 0.68]], [[0.32, 0.58, 0.88], [0.54, 0.82, 0.88]], [[0.78, 0.90, 0.98], [0.78, 0.90, 0.98]], [[0.18, 0.48, 1], [0.34, 0.82, 0.94]], 0.58],
  [650, [[0.20, 0.36, 0.54], [0.34, 0.46, 0.52]], [[0.46, 0.64, 0.74], [0.68, 0.74, 0.76]], [[0.82, 0.88, 0.92], [0.88, 0.84, 0.76]], [[0.36, 0.68, 0.92], [0.76, 0.74, 0.68]], 0.62],
  [Infinity, [[0.22, 0.20, 0.32], [0.34, 0.24, 0.22]], [[0.46, 0.42, 0.54], [0.64, 0.48, 0.38]], [[0.74, 0.66, 0.72], [0.88, 0.68, 0.50]], [[0.55, 0.52, 0.88], [0.94, 0.58, 0.34]], 0.54],
];
const GAS_BANDS = [
  [180, [[0.54, 0.34, 0.22], [0.60, 0.48, 0.32]], [[0.86, 0.76, 0.62], [0.92, 0.86, 0.70]], [[0.78, 0.32, 0.20], [0.70, 0.56, 0.42]], [[0.78, 0.78, 0.84], [0.78, 0.78, 0.84]], 0.24, true],
  [380, [[0.54, 0.58, 0.66], [0.68, 0.62, 0.50]], [[0.88, 0.90, 0.94], [0.94, 0.90, 0.80]], [[0.74, 0.78, 0.86], [0.86, 0.74, 0.56]], [[0.58, 0.76, 0.96], [0.58, 0.76, 0.96]], 0.38, true],
  [850, [[0.08, 0.16, 0.42], [0.14, 0.26, 0.48]], [[0.18, 0.38, 0.74], [0.28, 0.52, 0.78]], [[0.46, 0.68, 0.92], [0.62, 0.76, 0.88]], [[0.20, 0.52, 1], [0.20, 0.52, 1]], 0.55, true],
  [Infinity, [[0.10, 0.08, 0.14], [0.16, 0.09, 0.10]], [[0.36, 0.18, 0.18], [0.48, 0.24, 0.16]], [[1.3, 0.36, 0.08], [1.9, 0.68, 0.18]], [[0.88, 0.36, 0.18], [1, 0.56, 0.24]], 0.48, false],
];

export function exoplanetVisual(o, { hostModel = null, sysAu = null } = {}) {
  const id = (o && (o.id || o.name)) || 'exo', rE = radiusEarthOf(o) ?? 2, mE = massEarthOf(o), dens = mE != null && rE > 0 ? mE / (rE * rE * rE) : null;
  const el = (o && o.position && o.position.elements) || {}, liveDist = Array.isArray(sysAu) && sysAu.length >= 3 ? Math.hypot(sysAu[0], sysAu[1], sysAu[2]) : null;
  const aAu = el.a_au && Number.isFinite(el.a_au.v) && el.a_au.v > 0 ? el.a_au.v : null, distAu = liveDist > 0 ? liveDist : (aAu ?? 1);
  const periodD = el.period_d && Number.isFinite(el.period_d.v) && el.period_d.v > 0 ? el.period_d.v : 365.25 * Math.pow(distAu, 1.5);
  const teqK = exoEqTempK(hostModel && hostModel.lumLsun && Number.isFinite(hostModel.lumLsun.v) ? hostModel.lumLsun.v : 1, distAu);
  const [h0, h1, h2, h3, h4] = ['a', 'b', 'c', 'd', 'e'].map((s) => hashStr(id, s)), seed = hashStr(id, 'seed') * 97;
  const isRocky = (rE < 2 && !(dens != null && dens < 0.45 && rE > 1.5)) || (dens != null && dens >= 0.55 && rE < 2.4);
  let type, archetype, heat, param, colA, colB, colC, atmCol, atmAmp, bump, rough, surf, ring = null;
  if (isRocky && teqK >= 900) {
    type = EXO_TYPE.lava; archetype = 'lava'; heat = clamp((teqK - 850) / 1350, 0.15, 1); param = 0.25 + 0.65 * h1;
    colA = lin3(lerp3([0.1, 0.09, 0.1], [0.18, 0.13, 0.12], h0)); colB = lin3(lerp3([0.28, 0.22, 0.2], [0.42, 0.28, 0.22], h2));
    colC = lerp3([1.4, 0.32, 0.04], [2, 0.72, 0.12], clamp(heat * 0.8 + 0.2 * h3, 0, 1));
    atmCol = [1, 0.38, 0.12]; atmAmp = 0.22 + 0.35 * heat; bump = 1.25; rough = 0.85; surf = 1.1;
  } else if (isRocky && teqK >= 175 && teqK <= 355 && h0 > 0.22) {
    type = EXO_TYPE.temperate; archetype = 'temperate'; heat = clamp((teqK - 175) / 180, 0, 1); param = 0.3 + 0.5 * h1;
    colA = lin3(lerp3([0.05, 0.16, 0.42], [0.06, 0.26, 0.38], h2));
    colB = lin3(lerp3([0.16, 0.34, 0.18], [0.48, 0.38, 0.24], clamp(heat * 0.7 + 0.3 * h3, 0, 1)));
    colC = lin3(lerp3([0.52, 0.44, 0.36], [0.68, 0.58, 0.46], h4));
    atmCol = lerp3([0.16, 0.48, 1], [0.24, 0.62, 0.96], h2); atmAmp = 0.75 + 0.22 * h1; bump = 0.65; rough = 0.3; surf = 1.25;
  } else if (isRocky) {
    const [, a, b, c, at, ampFn] = pickBand(ROCKY_BANDS, teqK);
    type = EXO_TYPE.rocky; archetype = 'rocky'; heat = clamp((teqK - 60) / 750, 0, 1); param = 0.2 + 0.7 * h1;
    colA = lin3(lerp3(a[0], a[1], h2)); colB = lin3(lerp3(b[0], b[1], h3)); colC = lin3(lerp3(c[0], c[1], h4));
    atmCol = lerp3(at[0], at[1], h2); atmAmp = ampFn(rE, h4); bump = 1.45; rough = 0.88; surf = 1.16;
  } else if (rE < 6) {
    const [, a, b, c, at, amp] = pickBand(SUBNEP_BANDS, teqK);
    type = EXO_TYPE.subneptune; archetype = 'subneptune'; heat = clamp((teqK - 80) / 950, 0, 1); param = 0.25 + 0.65 * h1;
    colA = lin3(lerp3(a[0], a[1], h2)); colB = lin3(lerp3(b[0], b[1], h3)); colC = lin3(lerp3(c[0], c[1], h4));
    atmCol = lerp3(at[0], at[1], h2); atmAmp = amp; bump = 0; rough = 0.28; surf = 1.22;
  } else {
    const [, a, b, c, at, amp, linC] = pickBand(GAS_BANDS, teqK);
    type = EXO_TYPE.gasgiant; archetype = 'gasgiant'; heat = clamp((teqK - 100) / 1600, 0, 1); param = 0.25 + 0.7 * h1;
    colA = lin3(lerp3(a[0], a[1], h2)); colB = lin3(lerp3(b[0], b[1], h3));
    colC = linC ? lin3(lerp3(c[0], c[1], h4)) : lerp3(c[0], c[1], clamp((teqK - 850) / 1400, 0, 1));
    atmCol = lerp3(at[0], at[1], h2); atmAmp = amp; bump = 0; rough = 0.3; surf = 1.22;
    if (teqK < 340 && distAu > 0.35 && h2 < 0.22) ring = { inner: 1.26 + 0.14 * h3, outer: 2.02 + 0.3 * h4 };
  }
  const locked = periodD < 18 || distAu < 0.12;
  const Wdot = locked ? 360 / Math.max(periodD, 0.25) : (type >= 4 ? 600 + 380 * h1 : 180 + 260 * h1) * (h4 < 0.12 ? -1 : 1);
  return { type, archetype, seed, heat, param, teqK, rEarth: rE, densityRel: dens, locked, colA, colB, colC, atmCol, atmAmp, bump, rough, surf, ring,
    pole: [h3 * 360, locked ? 78 + 11 * h4 : 52 + 36 * h4], W0: h0 * 360, Wdot };
}
