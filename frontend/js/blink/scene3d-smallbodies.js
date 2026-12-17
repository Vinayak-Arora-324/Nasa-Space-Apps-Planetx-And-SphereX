// Procedural visuals for comets (coma + ion/dust tails) and close-up asteroids / dwarf planets.
import { cross, dot, norm, KM_PER_AU } from './scene3d-math.js';
import { toAu } from './scene3d-registry.js';
import { clamp, lerp3, lin3, hashStr } from './scene3d-planets.js';

const KNOWN_DWARF_KM = { pluto: 1188, eris: 1163, haumea: 780, makemake: 715, gonggong: 615, quaoar: 555, ceres: 470, sedna: 498, orcus: 455 };
export function smallBodyRadiusAu(o) {
  const r = toAu(o && o.size && o.size.radius);
  if (Number.isFinite(r) && r > 0) return r;
  const name = String((o && o.name) || '').toLowerCase();
  if (o && o.kind === 'dwarf_planet') { for (const [k, km] of Object.entries(KNOWN_DWARF_KM)) if (name.includes(k)) return km / KM_PER_AU; return 520 / KM_PER_AU; }
  if (o && o.kind === 'comet') return 12 / KM_PER_AU;
  const mag = o && o.render && Number.isFinite(o.render.mag) ? o.render.mag : 16;
  return clamp(320 * Math.pow(10, -0.14 * (mag - 10)), 8, 260) / KM_PER_AU;
}

export function smallBodyVisual(o) {
  const id = (o && (o.id || o.name)) || 'small', isDwarf = (o && o.kind) === 'dwarf_planet';
  const cls = String((o && o.props && o.props.class && o.props.class.v) || '');
  const icy = (isDwarf && !/ceres/i.test(String((o && o.name) || ''))) || /centaur|tno|kbo|trans/i.test(cls);
  const [h0, h1, h2, h3] = ['a', 'b', 'c', 'd'].map((s) => hashStr(id, s)), seed = hashStr(id, 'seed') * 97;
  let colA, colB, colC, axis, rough;
  if (icy) {
    colA = lin3(lerp3([0.28, 0.2, 0.17], [0.34, 0.32, 0.36], h0)); colB = lin3(lerp3([0.62, 0.52, 0.44], [0.68, 0.66, 0.68], h1));
    colC = lin3(lerp3([0.88, 0.84, 0.8], [0.92, 0.94, 0.98], h2)); axis = [1, 0.96 + 0.04 * h0, 0.92 + 0.07 * h1]; rough = 0.78;
  } else if (isDwarf) {
    colA = lin3([0.2, 0.2, 0.21]); colB = lin3([0.42, 0.41, 0.4]); colC = lin3([0.82, 0.84, 0.86]); axis = [1, 0.98, 0.93]; rough = 0.92;
  } else {
    const cType = h0 < 0.45;
    colA = lin3(cType ? lerp3([0.14, 0.14, 0.15], [0.22, 0.2, 0.19], h1) : lerp3([0.3, 0.26, 0.22], [0.42, 0.36, 0.3], h1));
    colB = lin3(cType ? lerp3([0.32, 0.31, 0.3], [0.44, 0.4, 0.37], h2) : lerp3([0.56, 0.5, 0.43], [0.68, 0.6, 0.5], h2));
    colC = lin3(lerp3([0.7, 0.67, 0.62], [0.84, 0.8, 0.74], h3)); axis = [1, 0.62 + 0.28 * h1, 0.5 + 0.3 * h2]; rough = 0.95;
  }
  return { isDwarf: isDwarf ? 1 : 0, seed, axis, colA, colB, colC, rough, surf: icy ? 1.18 : 1.12,
    pole: [h2 * 360, -70 + 140 * h3], W0: h0 * 360, Wdot: (isDwarf ? 120 + 600 * h1 : 400 + 1400 * h1) * (h3 < 0.3 ? -1 : 1), rAu: smallBodyRadiusAu(o) };
}

export const COMET_VERTEX_FLOATS = 11;
export function cometActivity(sysAu, id = '') {
  const rAu = Math.hypot(sysAu[0], sysAu[1], sysAu[2]);
  const act = clamp(1.35 / (0.16 + rAu * rAu), 0.18, 2.4) * (0.78 + 0.44 * hashStr(id, 'act'));
  return { rAu, act, tailAu: clamp(0.065 * Math.pow(act, 0.85), 0.018, 0.36), comaAu: clamp(0.0085 * Math.sqrt(act), 0.0025, 0.028), seed: hashStr(id, 'seed') * 97 };
}
export function cometQuad({ id, rel, sysAu, velAu = null, pxPerRad = 800, alpha = 1 }) {
  const dist = Math.hypot(rel[0], rel[1], rel[2]), rLen = Math.hypot(sysAu[0], sysAu[1], sysAu[2]);
  if (!(dist > 1e-9) || !(alpha > 1e-3) || !(rLen > 1e-9)) return null;
  const { act, tailAu, comaAu, seed } = cometActivity(sysAu, id);
  const antiSun = [sysAu[0] / rLen, sysAu[1] / rLen, sysAu[2] / rLen], viewDir = [rel[0] / dist, rel[1] / dist, rel[2] / dist];
  let side = cross(viewDir, antiSun), sLen = Math.hypot(side[0], side[1], side[2]);
  const foreshort = clamp(sLen, 0.08, 1);
  side = sLen < 1e-4 ? norm(cross(viewDir, Math.abs(viewDir[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0])) : [side[0] / sLen, side[1] / sLen, side[2] / sLen];
  const td = norm(cross(side, viewDir)), sgn = dot(td, antiSun) >= 0 ? 1 : -1, tAxis = [td[0] * sgn, td[1] * sgn, td[2] * sgn];
  let dustBend = 0.24 * (hashStr(id, 'bend') < 0.5 ? 1 : -1);
  if (velAu) { const vl = Math.hypot(velAu[0], velAu[1], velAu[2]); if (vl > 1e-12) dustBend = clamp(-dot([velAu[0] / vl, velAu[1] / vl, velAu[2] / vl], side) * 0.42, -0.45, 0.45); }
  const pxScale = dist / Math.max(pxPerRad, 1), headR = Math.max(comaAu, 6.5 * pxScale);
  const tailL = Math.max(tailAu * foreshort, 28 * pxScale * Math.min(1.4, Math.sqrt(act)) * (0.25 + 0.75 * foreshort));
  const halfW = Math.max(headR * 1.8, tailL * 0.34), uStart = -headR / tailL, effAct = act * alpha, headRatio = headR / tailL, aspectW = halfW / tailL;
  const out = new Float32Array(6 * COMET_VERTEX_FLOATS);
  let k = 0;
  for (const [u, v] of [[uStart, -1], [1, -1], [1, 1], [uStart, -1], [1, 1], [uStart, 1]]) {
    const along = u * tailL, across = v * halfW;
    out[k++] = rel[0] + tAxis[0] * along + side[0] * across; out[k++] = rel[1] + tAxis[1] * along + side[1] * across; out[k++] = rel[2] + tAxis[2] * along + side[2] * across;
    out[k++] = u; out[k++] = v; out[k++] = effAct; out[k++] = seed; out[k++] = dustBend; out[k++] = foreshort; out[k++] = headRatio; out[k++] = aspectW;
  }
  return out;
}
