// Procedural visuals for comets (coma + anti-solar ion tail + curved dust tail) and close-up
// asteroids / dwarf planets (3D ray-marched irregular rocky & icy bodies) in the Sun's system frame.
// Pure and DOM-free so node tests can verify tail geometry, activity scaling and body descriptors.
import { cross, dot, norm, KM_PER_AU } from './scene3d-math.js';
import { toAu } from './scene3d-registry.js';

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const lerp3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const lin3 = (c) => [Math.pow(clamp(c[0], 0, 1), 2.2), Math.pow(clamp(c[1], 0, 1), 2.2), Math.pow(clamp(c[2], 0, 1), 2.2)];

/** Deterministic hash in [0, 1) from record id + salt (FNV-1a). */
function hashSmall(id, salt = '') {
  let h = 2166136261;
  const s = `${id || ''}|${salt}`;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
}

// Known physical radii (km) for prominent dwarf planets when size.radius is absent from a SkyBoT record.
const KNOWN_DWARF_KM = {
  pluto: 1188, eris: 1163, haumea: 780, makemake: 715, gonggong: 615, quaoar: 555, ceres: 470, sedna: 498, orcus: 455,
};

/**
 * Estimated physical radius (AU) for a dwarf planet, asteroid or comet nucleus for close-up 3D rendering.
 * Uses catalog size.radius when present, else known dwarf-planet radius or a magnitude/class estimate.
 */
export function smallBodyRadiusAu(o) {
  const r = toAu(o && o.size && o.size.radius);
  if (Number.isFinite(r) && r > 0) return r;
  const name = String((o && o.name) || '').toLowerCase();
  if (o && o.kind === 'dwarf_planet') {
    for (const [k, km] of Object.entries(KNOWN_DWARF_KM)) if (name.includes(k)) return km / KM_PER_AU;
    return 520 / KM_PER_AU;
  }
  if (o && o.kind === 'comet') return 12 / KM_PER_AU;
  const mag = (o && o.render && Number.isFinite(o.render.mag)) ? o.render.mag : 16;
  // Illustrative size floor so flying up to a numbered asteroid resolves a rocky body.
  const km = clamp(320 * Math.pow(10, -0.14 * (mag - 10)), 8, 260);
  return km / KM_PER_AU;
}

/**
 * Procedural 3D surface descriptor for a close-up asteroid or dwarf planet (`BODY_FS` `u_kind == 2`).
 * Returns { isDwarf, seed, axis: [ax, ay, az], colA, colB, colC, rough, pole, W0, Wdot, surf, rAu }.
 */
export function smallBodyVisual(o) {
  const id = (o && (o.id || o.name)) || 'small';
  const kind = (o && o.kind) || 'asteroid';
  const isDwarf = kind === 'dwarf_planet';
  const cls = String((o && o.props && o.props.class && o.props.class.v) || '');
  const icy = isDwarf && !/ceres/i.test(String(o && o.name || '')) || /centaur|tno|kbo|trans/i.test(cls);
  const h0 = hashSmall(id, 'a'), h1 = hashSmall(id, 'b'), h2 = hashSmall(id, 'c'), h3 = hashSmall(id, 'd');
  const seed = hashSmall(id, 'seed') * 97.0;

  let colA, colB, colC, axis, rough;
  if (icy) {
    // Icy Kuiper-belt dwarf planet / TNO (Pluto/Charon/Eris-like nitrogen frost + dark reddish tholins)
    colA = lin3(lerp3([0.28, 0.20, 0.17], [0.34, 0.32, 0.36], h0));
    colB = lin3(lerp3([0.62, 0.52, 0.44], [0.68, 0.66, 0.68], h1));
    colC = lin3(lerp3([0.88, 0.84, 0.80], [0.92, 0.94, 0.98], h2));
    axis = [1.0, 0.96 + 0.04 * h0, 0.92 + 0.07 * h1];
    rough = 0.78;
  } else if (isDwarf) {
    // Ceres-like dark carbonaceous dwarf planet with bright evaporite spots
    colA = lin3([0.20, 0.20, 0.21]);
    colB = lin3([0.42, 0.41, 0.40]);
    colC = lin3([0.82, 0.84, 0.86]);
    axis = [1.0, 0.98, 0.93];
    rough = 0.92;
  } else {
    // Irregular rocky/metallic/carbonaceous asteroid (triaxial potato shape)
    const cType = h0 < 0.45;
    colA = lin3(cType ? lerp3([0.14, 0.14, 0.15], [0.22, 0.20, 0.19], h1) : lerp3([0.30, 0.26, 0.22], [0.42, 0.36, 0.30], h1));
    colB = lin3(cType ? lerp3([0.32, 0.31, 0.30], [0.44, 0.40, 0.37], h2) : lerp3([0.56, 0.50, 0.43], [0.68, 0.60, 0.50], h2));
    colC = lin3(lerp3([0.70, 0.67, 0.62], [0.84, 0.80, 0.74], h3));
    axis = [1.0, 0.62 + 0.28 * h1, 0.50 + 0.30 * h2];
    rough = 0.95;
  }

  return {
    isDwarf: isDwarf ? 1 : 0,
    seed,
    axis,
    colA, colB, colC,
    rough,
    surf: icy ? 1.18 : 1.12,
    pole: [h2 * 360, -70 + 140 * h3],
    W0: h0 * 360,
    Wdot: (isDwarf ? 120 + 600 * h1 : 400 + 1400 * h1) * (h3 < 0.3 ? -1 : 1),
    rAu: smallBodyRadiusAu(o),
  };
}

// ------------------------------------------------------------------ Comets: coma + ion tail + dust tail
export const COMET_VERTEX_FLOATS = 11;   // x y z (rel AU), u v (tail coords), act, seed, dustBend, foreshort, r, g

/**
 * Heliocentric outgassing activity and tail dimensions (AU) of a comet at heliocentric position `sysAu`.
 * Activity scales roughly with insolation (1 / r^2), floored softly so distant active comets remain recognizable.
 */
export function cometActivity(sysAu, id = '') {
  const rAu = Math.hypot(sysAu[0], sysAu[1], sysAu[2]);
  const h = hashSmall(id, 'act');
  const act = clamp(1.35 / (0.16 + rAu * rAu), 0.18, 2.4) * (0.78 + 0.44 * h);
  const tailAu = clamp(0.065 * Math.pow(act, 0.85), 0.018, 0.36);
  const comaAu = clamp(0.0085 * Math.sqrt(act), 0.0025, 0.028);
  return { rAu, act, tailAu, comaAu, seed: hashSmall(id, 'seed') * 97.0 };
}

/**
 * Builds a camera-facing 3D ribbon quad (6 vertices of COMET_VERTEX_FLOATS floats) for one comet in the Sun's system frame.
 *   rel       camera-relative nucleus position in AU
 *   sysAu     heliocentric position in AU (anti-solar direction = normalize(sysAu))
 *   velAu     optional orbital velocity vector (AU/day) used to bend the dust tail behind the orbit
 *   pxPerRad  screen pixels per radian (ensures the coma & tail stay visible from solar-system overview)
 * Returns Float32Array or null when the comet is behind or at the camera.
 */
export function cometQuad({ id, rel, sysAu, velAu = null, pxPerRad = 800, alpha = 1 }) {
  const dist = Math.hypot(rel[0], rel[1], rel[2]);
  if (!(dist > 1e-9) || !(alpha > 1e-3)) return null;
  const rLen = Math.hypot(sysAu[0], sysAu[1], sysAu[2]);
  if (!(rLen > 1e-9)) return null;

  const { act, tailAu, comaAu, seed } = cometActivity(sysAu, id);
  const antiSun = [sysAu[0] / rLen, sysAu[1] / rLen, sysAu[2] / rLen];
  const viewDir = [rel[0] / dist, rel[1] / dist, rel[2] / dist];

  // Cross-tail axis perpendicular to both the view ray and the anti-solar tail axis.
  let side = cross(viewDir, antiSun);
  let sLen = Math.hypot(side[0], side[1], side[2]);
  const foreshort = clamp(sLen, 0.08, 1.0);
  if (sLen < 1e-4) {
    // Looking almost straight down the tail: fall back to any axis perpendicular to viewDir.
    const ref = Math.abs(viewDir[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    side = norm(cross(viewDir, ref));
  } else {
    side = [side[0] / sLen, side[1] / sLen, side[2] / sLen];
  }
  // Project tail axis into the camera-facing plane around `side` so the quad stays flat to the eye.
  const tailDir = norm(cross(side, viewDir));
  // Ensure tailDir points along +antiSun (not -antiSun).
  const dirSign = dot(tailDir, antiSun) >= 0 ? 1 : -1;
  const tAxis = [tailDir[0] * dirSign, tailDir[1] * dirSign, tailDir[2] * dirSign];

  // Dust tail lags behind orbital velocity: project -velAu onto `side` to get signed curve direction.
  let dustBend = 0.24 * (hashSmall(id, 'bend') < 0.5 ? 1 : -1);
  if (velAu) {
    const vl = Math.hypot(velAu[0], velAu[1], velAu[2]);
    if (vl > 1e-12) {
      const lag = -dot([velAu[0] / vl, velAu[1] / vl, velAu[2] / vl], side);
      dustBend = clamp(lag * 0.42, -0.45, 0.45);
    }
  }

  // World-space sizes, floored gently in angular size so comets show recognizable comas/tails across the Solar System.
  const pxScale = dist / Math.max(pxPerRad, 1);
  const headR = Math.max(comaAu, 6.5 * pxScale);
  const tailL = Math.max(tailAu * foreshort, 28.0 * pxScale * Math.min(1.4, Math.sqrt(act)) * (0.25 + 0.75 * foreshort));
  const halfW = Math.max(headR * 1.8, tailL * 0.34);
  const uStart = -headR / tailL;   // extends slightly sunward of the nucleus to cover the full coma

  const out = new Float32Array(6 * COMET_VERTEX_FLOATS);
  // 2 triangles covering u in [uStart, 1], v in [-1, 1]
  const corners = [
    [uStart, -1], [1, -1], [1, 1],
    [uStart, -1], [1, 1], [uStart, 1],
  ];
  let k = 0;
  const effAct = act * alpha;
  const headRatio = headR / tailL;   // coma radius in u units
  const aspectW = halfW / tailL;     // half-width in u units
  for (const [u, v] of corners) {
    const along = u * tailL, across = v * halfW;
    out[k++] = rel[0] + tAxis[0] * along + side[0] * across;
    out[k++] = rel[1] + tAxis[1] * along + side[1] * across;
    out[k++] = rel[2] + tAxis[2] * along + side[2] * across;
    out[k++] = u;
    out[k++] = v;
    out[k++] = effAct;
    out[k++] = seed;
    out[k++] = dustBend;
    out[k++] = foreshort;
    out[k++] = headRatio;
    out[k++] = aspectW;
  }
  return out;
}
