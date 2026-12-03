// Solar System planet visual metadata, IAU spin frames and texture paths for scene3d.js.
// Pure and DOM-free so node tests can verify orientation math and texture descriptors.
//
// Spin axes (alpha0, delta0 in ICRS degrees) and prime-meridian rotation (W0 deg at J2000, Wdot deg/day)
// follow the IAU WGCCRE 2015 report (Archinal et al. 2018). Textures live under frontend/data/planets/
// (Solar System Scope 2K NASA-derived equirectangular maps, CC BY 4.0; see LICENSE.md there).
import { radecToXyz, cross, norm, rotateView } from './scene3d-math.js';

const D2R = Math.PI / 180;
export const J2000_JD = 2451545.0;
const BASE = './data/planets/';

/**
 * Per-body illustrative surface, atmosphere, relief and spin parameters, keyed by IAU English name.
 *   tex      equirectangular sRGB albedo map (2048x1024 WebP)
 *   clouds   optional cloud density map (Earth)
 *   night    optional night-side emissive map (Earth)
 *   ringTex  optional 1D radial RGBA ring map (Saturn; inner..outer in planetary radii)
 *   pole     [raDeg, decDeg] IAU J2000 north spin pole in ICRS
 *   W0, Wdot prime-meridian longitude at J2000 (deg) and sidereal rotation rate (deg/day; negative = retrograde)
 *   atmCol   linear-light Rayleigh/haze rim scattering colour [r, g, b]
 *   atmAmp   atmospheric scattering strength (0 for airless bodies)
 *   bump     micro-relief normal perturbation scale from albedo luminance gradients
 *   ocean    1 when water specular glint should be derived from the day map (Earth), else 0
 *   rough    surface diffuse roughness (0 = Lambert, 1 = airless regolith / Lommel-Seeliger-like limb)
 *   surf     linear albedo radiance multiplier (calibrated against ACES tonemapping)
 *   ring     optional { inner, outer } in planetary radii
 */
export const PLANET_VISUALS = {
  Mercury: {
    tex: BASE + 'mercury.webp',
    pole: [281.01, 61.45], W0: 329.5469, Wdot: 6.1385025,
    atmCol: [0, 0, 0], atmAmp: 0, bump: 1.45, ocean: 0, rough: 0.9, surf: 1.15,
  },
  Venus: {
    tex: BASE + 'venus_atmosphere.webp',
    pole: [272.76, 67.16], W0: 160.20, Wdot: -1.4813688, cloudDrift: -88.0,
    atmCol: [1.0, 0.78, 0.42], atmAmp: 0.68, bump: 0, ocean: 0, rough: 0.35, surf: 1.25,
  },
  Earth: {
    tex: BASE + 'earth_daymap.webp',
    clouds: BASE + 'earth_clouds.webp',
    night: BASE + 'earth_nightmap.webp',
    pole: [0.0, 90.0], W0: 190.147, Wdot: 360.9856235,
    atmCol: [0.16, 0.48, 1.0], atmAmp: 0.92, bump: 0.38, ocean: 1, rough: 0.2, surf: 1.25,
  },
  Moon: {
    tex: BASE + 'moon.webp',
    pole: [269.99, 66.54], W0: 38.3213, Wdot: 13.17635815,
    atmCol: [0, 0, 0], atmAmp: 0, bump: 1.65, ocean: 0, rough: 0.95, surf: 1.12,
  },
  Mars: {
    tex: BASE + 'mars.webp',
    pole: [317.68, 52.89], W0: 176.630, Wdot: 350.89198226,
    atmCol: [0.92, 0.44, 0.22], atmAmp: 0.38, bump: 1.05, ocean: 0, rough: 0.75, surf: 1.18,
  },
  Jupiter: {
    tex: BASE + 'jupiter.webp',
    pole: [268.06, 64.50], W0: 284.95, Wdot: 870.536,
    atmCol: [0.68, 0.76, 0.92], atmAmp: 0.22, bump: 0, ocean: 0, rough: 0.3, surf: 1.22,
  },
  Saturn: {
    tex: BASE + 'saturn.webp',
    ringTex: BASE + 'saturn_ring_alpha.webp',
    ring: { inner: 1.11, outer: 2.33 },
    pole: [40.59, 83.54], W0: 38.90, Wdot: 810.7939,
    atmCol: [0.88, 0.80, 0.56], atmAmp: 0.22, bump: 0, ocean: 0, rough: 0.3, surf: 1.20,
  },
  Uranus: {
    tex: BASE + 'uranus.webp',
    pole: [257.31, -15.18], W0: 203.81, Wdot: -501.1600928,
    atmCol: [0.34, 0.82, 0.94], atmAmp: 0.48, bump: 0, ocean: 0, rough: 0.25, surf: 1.22,
  },
  Neptune: {
    tex: BASE + 'neptune.webp',
    pole: [299.33, 42.95], W0: 253.18, Wdot: 536.3128492,
    atmCol: [0.16, 0.44, 1.0], atmAmp: 0.58, bump: 0, ocean: 0, rough: 0.25, surf: 1.22,
  },
};

export const planetVisual = (name) => (name && PLANET_VISUALS[name]) || null;

/**
 * Orthonormal body-fixed basis { x, y, z } in ICRS at TT Julian Day `jd`:
 *   z  north spin pole
 *   x  equatorial prime meridian (0° longitude, rotated by W(jd))
 *   y  z × x (90° east longitude)
 */
export function planetBasis(vis, jd = J2000_JD) {
  const [raDeg, decDeg] = vis && vis.pole ? vis.pole : [0, 90];
  const z = radecToXyz(raDeg, decDeg, 1);
  // IAU ascending node of the body equator on the ICRS equator (for Earth dec = 90°, +X is the vernal equinox).
  let n;
  if (Math.abs(decDeg) > 89.999) {
    n = [1, 0, 0];
  } else {
    const a = raDeg * D2R;
    n = [-Math.sin(a), Math.cos(a), 0];
  }
  const q = norm(cross(z, n));
  const rate = vis && Number.isFinite(vis.cloudDrift) ? vis.cloudDrift : (vis && Number.isFinite(vis.Wdot) ? vis.Wdot : 0);
  const wDeg = (vis && Number.isFinite(vis.W0) ? vis.W0 : 0) + rate * (jd - J2000_JD);
  const w = (wDeg % 360) * D2R;
  const cw = Math.cos(w), sw = Math.sin(w);
  const x = [cw * n[0] + sw * q[0], cw * n[1] + sw * q[1], cw * n[2] + sw * q[2]];
  const y = [-sw * n[0] + cw * q[0], -sw * n[1] + cw * q[1], -sw * n[2] + cw * q[2]];
  return { x, y, z };
}

/**
 * Column-major 3x3 matrix mapping a view-space sphere normal `n` into body-fixed coordinates `(x, y, z)`,
 * where `R` is the camera's world-to-view rotation matrix (column-major 4x4 from lookRotation).
 */
export function viewToBody3(R, basis) {
  const xv = rotateView(R, basis.x);
  const yv = rotateView(R, basis.y);
  const zv = rotateView(R, basis.z);
  return new Float32Array([
    xv[0], yv[0], zv[0],
    xv[1], yv[1], zv[1],
    xv[2], yv[2], zv[2],
  ]);
}

// ------------------------------------------------------------------ Physics-driven procedural exoplanets
export const EXO_TYPE = { none: 0, lava: 1, rocky: 2, temperate: 3, subneptune: 4, gasgiant: 5 };
const R_EARTH_PER_RJUP = 11.209, M_EARTH_PER_MJUP = 317.828, R_EARTH_KM = 6371;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const lerp3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const lin3 = (c) => [Math.pow(clamp(c[0], 0, 1), 2.2), Math.pow(clamp(c[1], 0, 1), 2.2), Math.pow(clamp(c[2], 0, 1), 2.2)];

/** Deterministic hash in [0, 1) from record id + salt (FNV-1a). */
function hashExo(id, salt = '') {
  let h = 2166136261;
  const s = `${id || ''}|${salt}`;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
}

function radiusEarthOf(o) {
  const q = o && o.size && o.size.radius;
  if (!q || !Number.isFinite(q.v) || q.v <= 0) return null;
  if (q.unit === 'Rjup') return q.v * R_EARTH_PER_RJUP;
  if (q.unit === 'km') return q.v / R_EARTH_KM;
  if (q.unit === 'Rsun') return q.v * 109.1;
  return q.v;
}

function massEarthOf(o) {
  const pr = (o && o.props) || {};
  const q = (pr.mass && Number.isFinite(pr.mass.v)) ? pr.mass : (pr.msini && Number.isFinite(pr.msini.v) ? pr.msini : null);
  if (!q || q.v <= 0) return null;
  return q.unit === 'Mjup' ? q.v * M_EARTH_PER_MJUP : q.v;
}

/**
 * Estimated equilibrium temperature (K) for an exoplanet assuming Bond albedo ~0.3:
 *   T_eq = 255 * L_star^(1/4) / sqrt(r_AU), clamped to [25, 4500] K.
 */
export function exoEqTempK(lumLsun, distAu) {
  const L = Number.isFinite(lumLsun) && lumLsun > 0 ? lumLsun : 1.0;
  const d = Number.isFinite(distAu) && distAu > 0 ? distAu : 1.0;
  return clamp(255 * Math.pow(L, 0.25) / Math.sqrt(Math.max(d, 1e-4)), 25, 4500);
}

/**
 * Incident starlight tint (linear RGB) from the host star's sRGB blackbody colour, blended 50% toward
 * neutral white to mimic human visual adaptation while keeping warm M-dwarf and cool A-star hues distinct.
 */
export function hostLightColor(hostModel) {
  const rgb = hostModel && Array.isArray(hostModel.rgb) && hostModel.rgb.length >= 3 ? hostModel.rgb : null;
  if (!rgb) return [1, 1, 1];
  const lin = lin3(rgb);
  const m = Math.max(lin[0], lin[1], lin[2], 1e-4);
  return [lerp(1, lin[0] / m, 0.5), lerp(1, lin[1] / m, 0.5), lerp(1, lin[2] / m, 0.5)];
}

/**
 * Physics-driven procedural appearance for an exoplanet record `o`.
 * Uses catalog radius, mass/density, orbital distance & period, and host star luminosity (hostModel)
 * to classify the planet into one of 5 archetypes (lava, rocky, temperate, subneptune, gasgiant) with
 * deterministic per-planet palettes, atmosphere, relief, spin axis, and optional rings.
 */
export function exoplanetVisual(o, { hostModel = null, sysAu = null } = {}) {
  const id = (o && (o.id || o.name)) || 'exo';
  const rE = radiusEarthOf(o) ?? 2.0;
  const mE = massEarthOf(o);
  const dens = mE != null && rE > 0 ? mE / (rE * rE * rE) : null;   // relative to Earth (~1 rocky, ~0.25-0.35 gaseous)
  const el = (o && o.position && o.position.elements) || {};
  const liveDist = Array.isArray(sysAu) && sysAu.length >= 3 ? Math.hypot(sysAu[0], sysAu[1], sysAu[2]) : null;
  const aAu = el.a_au && Number.isFinite(el.a_au.v) && el.a_au.v > 0 ? el.a_au.v : null;
  const distAu = liveDist && liveDist > 0 ? liveDist : (aAu ?? 1.0);
  const periodD = el.period_d && Number.isFinite(el.period_d.v) && el.period_d.v > 0 ? el.period_d.v : 365.25 * Math.pow(distAu, 1.5);
  const lum = hostModel && hostModel.lumLsun && Number.isFinite(hostModel.lumLsun.v) ? hostModel.lumLsun.v : 1.0;
  const teqK = exoEqTempK(lum, distAu);

  const h0 = hashExo(id, 'a'), h1 = hashExo(id, 'b'), h2 = hashExo(id, 'c'), h3 = hashExo(id, 'd'), h4 = hashExo(id, 'e');
  const seed = hashExo(id, 'seed') * 97.0;
  const puffy = dens != null && dens < 0.45 && rE > 1.5;
  const denseRocky = dens != null && dens >= 0.55 && rE < 2.4;
  const isRocky = (rE < 2.0 && !puffy) || denseRocky;

  let type, archetype, heat, param, colA, colB, colC, atmCol, atmAmp, bump, rough, surf, ring = null;

  if (isRocky && teqK >= 900) {
    // 1. Lava / Ultra-hot terrestrial world (e.g., 55 Cnc e, Kepler-10 b)
    type = EXO_TYPE.lava; archetype = 'lava';
    heat = clamp((teqK - 850) / 1350, 0.15, 1.0);
    param = 0.25 + 0.65 * h1;
    colA = lin3(lerp3([0.10, 0.09, 0.10], [0.18, 0.13, 0.12], h0));
    colB = lin3(lerp3([0.28, 0.22, 0.20], [0.42, 0.28, 0.22], h2));
    colC = lerp3([1.4, 0.32, 0.04], [2.0, 0.72, 0.12], clamp(heat * 0.8 + 0.2 * h3, 0, 1));
    atmCol = [1.0, 0.38, 0.12];
    atmAmp = 0.22 + 0.35 * heat;
    bump = 1.25; rough = 0.85; surf = 1.1;
  } else if (isRocky && teqK >= 175 && teqK <= 355 && h0 > 0.22) {
    // 3. Temperate / Ocean / Super-Earth world (e.g., TRAPPIST-1 e, Proxima Cen b)
    type = EXO_TYPE.temperate; archetype = 'temperate';
    heat = clamp((teqK - 175) / 180, 0, 1);
    param = 0.3 + 0.5 * h1;                                          // ocean coverage & cloudiness
    colA = lin3(lerp3([0.05, 0.16, 0.42], [0.06, 0.26, 0.38], h2));  // deep ocean
    colB = lin3(lerp3([0.16, 0.34, 0.18], [0.48, 0.38, 0.24], clamp(heat * 0.7 + 0.3 * h3, 0, 1)));  // biome/lowland
    colC = lin3(lerp3([0.52, 0.44, 0.36], [0.68, 0.58, 0.46], h4));  // highlands/arid peaks
    atmCol = lerp3([0.16, 0.48, 1.0], [0.24, 0.62, 0.96], h2);
    atmAmp = 0.75 + 0.22 * h1;
    bump = 0.65; rough = 0.3; surf = 1.25;
  } else if (isRocky) {
    // 2. Rocky / Cratered / Desert / Ice-crust terrestrial
    type = EXO_TYPE.rocky; archetype = 'rocky';
    heat = clamp((teqK - 60) / 750, 0, 1);
    param = 0.2 + 0.7 * h1;                                          // crater density
    if (teqK < 175) {
      // Cold icy-rocky world
      colA = lin3(lerp3([0.32, 0.36, 0.44], [0.46, 0.48, 0.54], h2));
      colB = lin3(lerp3([0.62, 0.66, 0.74], [0.76, 0.78, 0.84], h3));
      colC = lin3([0.88, 0.92, 0.97]);
      atmCol = [0.45, 0.65, 0.92];
      atmAmp = rE > 1.1 ? 0.22 * h4 : 0.0;
    } else if (teqK < 450) {
      // Mars / desert / ochre rocky world
      colA = lin3(lerp3([0.36, 0.22, 0.16], [0.42, 0.34, 0.26], h2));
      colB = lin3(lerp3([0.74, 0.42, 0.26], [0.76, 0.62, 0.44], h3));
      colC = lin3(lerp3([0.88, 0.68, 0.50], [0.82, 0.78, 0.72], h4));
      atmCol = lerp3([0.92, 0.46, 0.24], [0.95, 0.76, 0.44], h2);
      atmAmp = rE > 0.85 ? 0.18 + 0.32 * h4 : 0.0;
    } else {
      // Warm/hot airless basalt / Venusian haze world
      colA = lin3(lerp3([0.22, 0.20, 0.21], [0.36, 0.28, 0.22], h2));
      colB = lin3(lerp3([0.48, 0.42, 0.38], [0.74, 0.56, 0.36], h3));
      colC = lin3(lerp3([0.72, 0.64, 0.56], [0.92, 0.80, 0.58], h4));
      atmCol = [0.95, 0.68, 0.38];
      atmAmp = rE > 1.0 ? 0.15 + 0.42 * h4 : 0.0;
    }
    bump = 1.45; rough = 0.88; surf = 1.16;
  } else if (rE < 6.0) {
    // 4. Sub-Neptune / Mini-Neptune / Ice Giant
    type = EXO_TYPE.subneptune; archetype = 'subneptune';
    heat = clamp((teqK - 80) / 950, 0, 1);
    param = 0.25 + 0.65 * h1;                                        // band contrast / storminess
    if (teqK < 260) {
      colA = lin3(lerp3([0.14, 0.34, 0.72], [0.24, 0.56, 0.68], h2));
      colB = lin3(lerp3([0.32, 0.58, 0.88], [0.54, 0.82, 0.88], h3));
      colC = lin3([0.78, 0.90, 0.98]);
      atmCol = lerp3([0.18, 0.48, 1.0], [0.34, 0.82, 0.94], h2);
      atmAmp = 0.58;
    } else if (teqK < 650) {
      colA = lin3(lerp3([0.20, 0.36, 0.54], [0.34, 0.46, 0.52], h2));
      colB = lin3(lerp3([0.46, 0.64, 0.74], [0.68, 0.74, 0.76], h3));
      colC = lin3(lerp3([0.82, 0.88, 0.92], [0.88, 0.84, 0.76], h4));
      atmCol = lerp3([0.36, 0.68, 0.92], [0.76, 0.74, 0.68], h2);
      atmAmp = 0.62;
    } else {
      colA = lin3(lerp3([0.22, 0.20, 0.32], [0.34, 0.24, 0.22], h2));
      colB = lin3(lerp3([0.46, 0.42, 0.54], [0.64, 0.48, 0.38], h3));
      colC = lin3(lerp3([0.74, 0.66, 0.72], [0.88, 0.68, 0.50], h4));
      atmCol = lerp3([0.55, 0.52, 0.88], [0.94, 0.58, 0.34], h2);
      atmAmp = 0.54;
    }
    bump = 0; rough = 0.28; surf = 1.22;
  } else {
    // 5. Gas Giant / Hot Jupiter (Sudarsky Classes I–V)
    type = EXO_TYPE.gasgiant; archetype = 'gasgiant';
    heat = clamp((teqK - 100) / 1600, 0, 1);
    param = 0.25 + 0.7 * h1;                                         // zonal turbulence & oval storms
    if (teqK < 180) {
      // Class I: ammonia clouds (Jupiter / Saturn hues)
      colA = lin3(lerp3([0.54, 0.34, 0.22], [0.60, 0.48, 0.32], h2));
      colB = lin3(lerp3([0.86, 0.76, 0.62], [0.92, 0.86, 0.70], h3));
      colC = lin3(lerp3([0.78, 0.32, 0.20], [0.70, 0.56, 0.42], h4));
      atmCol = [0.78, 0.78, 0.84]; atmAmp = 0.24;
    } else if (teqK < 380) {
      // Class II: water clouds (bright ivory / pale gold / steel-blue)
      colA = lin3(lerp3([0.54, 0.58, 0.66], [0.68, 0.62, 0.50], h2));
      colB = lin3(lerp3([0.88, 0.90, 0.94], [0.94, 0.90, 0.80], h3));
      colC = lin3(lerp3([0.74, 0.78, 0.86], [0.86, 0.74, 0.56], h4));
      atmCol = [0.58, 0.76, 0.96]; atmAmp = 0.38;
    } else if (teqK < 850) {
      // Class III: clear Rayleigh-scattering azure / deep cobalt giant
      colA = lin3(lerp3([0.08, 0.16, 0.42], [0.14, 0.26, 0.48], h2));
      colB = lin3(lerp3([0.18, 0.38, 0.74], [0.28, 0.52, 0.78], h3));
      colC = lin3(lerp3([0.46, 0.68, 0.92], [0.62, 0.76, 0.88], h4));
      atmCol = [0.20, 0.52, 1.0]; atmAmp = 0.55;
    } else {
      // Class IV/V: Hot & Ultra-Hot Jupiter (dark alkali clouds + glowing thermal rifts)
      colA = lin3(lerp3([0.10, 0.08, 0.14], [0.16, 0.09, 0.10], h2));
      colB = lin3(lerp3([0.36, 0.18, 0.18], [0.48, 0.24, 0.16], h3));
      colC = lerp3([1.3, 0.36, 0.08], [1.9, 0.68, 0.18], clamp((teqK - 850) / 1400, 0, 1));
      atmCol = lerp3([0.88, 0.36, 0.18], [1.0, 0.56, 0.24], h2);
      atmAmp = 0.48;
    }
    bump = 0; rough = 0.3; surf = 1.22;
    if (teqK < 340 && distAu > 0.35 && h2 < 0.22) {
      ring = { inner: 1.26 + 0.14 * h3, outer: 2.02 + 0.30 * h4 };
    }
  }

  // Deterministic spin axis & sidereal rotation rate (tidally locked when close-in).
  const locked = periodD < 18 || distAu < 0.12;
  const tiltRa = h3 * 360;
  const tiltDec = locked ? 78 + 11 * h4 : 52 + 36 * h4;
  const Wdot = locked ? (360 / Math.max(periodD, 0.25)) : (type >= 4 ? (600 + 380 * h1) : (180 + 260 * h1)) * (h4 < 0.12 ? -1 : 1);

  return {
    type, archetype, seed, heat, param, teqK, rEarth: rE, densityRel: dens, locked,
    colA, colB, colC, atmCol, atmAmp, bump, rough, surf, ring,
    pole: [tiltRa, tiltDec], W0: h0 * 360, Wdot,
  };
}
