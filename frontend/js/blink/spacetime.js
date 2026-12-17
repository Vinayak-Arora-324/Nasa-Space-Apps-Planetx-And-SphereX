// Spacetime curvature around one body: the "rubber sheet" grid of the 3D view's card checkbox. Pure functions, no DOM or WebGL.
//
// What is drawn is an embedding diagram: the equatorial slice of the curved space around a spherical mass, lifted into a
// third dimension so that distances measured along the sheet are the real radial distances (Flamm's paraboloid outside the
// body, the interior Schwarzschild solution of a uniform sphere inside it). Its shape is exact; only its depth is exaggerated,
// by a stated factor, because around anything short of a black hole the true depth is far too small to see.
//
// Formulas (G = c = 1 written out where it matters; r_s = 2 G M / c^2):
//   outside (r >= R):  z(r) = z(R) + 2 sqrt(r_s) (sqrt(r - r_s) - sqrt(R - r_s))
//   inside  (r <  R):  z(r) = sqrt(R^3 / r_s) (1 - sqrt(1 - r_s r^2 / R^3))      (uniform density; z(0) = 0)
//   light grazing the surface is bent by 2 r_s / R radians (weak field, twice the Newtonian value)
//   a clock at rest on the surface runs slow by 1 - sqrt(1 - r_s / R)
// A black hole (R = r_s) has no inside: the sheet starts at the horizon, z(r_s) = 0.
//
// EXPORTS
//   constants  GM_SUN_KM3, RS_SUN_KM, M_SUN_KG, ARCSEC_PER_RAD, GRID_R_OUT, GRID_VIEW_FRAC, LINE_FLOATS
//   SOLAR_SYSTEM_GM  { name: GM in km^3/s^2 }   the planets, the Moon and the dwarf planets with a measured mass
//   massOf(kind, o, { starModel }) -> { msun, tier, src, minimum? } | null   the mass the grid uses, with its evidence
//   curvatureOf(msun, radiusKm) -> { rsKm, eps, bendArcsec, clockSlow, horizon }
//   embedZ(r, R, rs) -> height of the sheet at radius r (same units as R and rs)
//   depthTarget(eps) -> drawn depth of the well as a fraction of the grid's radius (log scale: deeper wells look deeper)
//   wellShape({ R, rs, rOut }) -> { exaggeration, depth, zOf(r) }   the drawn heights, the bottom of the well at 0
//   gridRadius(R, dist) -> the grid's outer radius: 20 body radii, or wide enough to see from where the camera is
//   wellGrid({ center, R, rs, dist, up, rgb, alpha }) -> { data: Float32Array, n, rOut, exaggeration }   GL_LINES data,
//       9 floats a vertex (x y z, r g b a, t, mode) like pathsToBuf in scene3d.js, positions camera-relative (center + local)
//   cardRows(c, mass, { exaggeration }) -> [label, text, tier, src][]   the card's rows (with the drawn depth's row when exaggeration is given)
//   sci(x, digits) -> '4.2 × 10⁻⁶'   plain for 0.01 <= |x| < 10^4

export const GM_SUN_KM3 = 1.32712440018e11;                 // IAU 2015 nominal solar mass parameter, km^3 / s^2
const C_KM = 299792.458;
export const RS_SUN_KM = 2 * GM_SUN_KM3 / (C_KM * C_KM);   // 2.953 km
export const M_SUN_KG = 1.98840987e30;                     // GM_sun / G (CODATA 2018 G)
const G_SI = 6.6743e-11;
export const ARCSEC_PER_RAD = 180 / Math.PI * 3600;
const M_JUP_MSUN = 1.26686534e8 / GM_SUN_KM3;              // JPL GM of Jupiter (system) over GM_sun: 9.546e-4
const M_EARTH_MSUN = 3.986004418e5 / GM_SUN_KM3;           // 3.003e-6
const WD_MASS_MSUN = 0.6;                                   // a typical white dwarf (the peak of the white-dwarf mass distribution)

// JPL planetary and lunar ephemerides (DE440, Park et al. 2021, AJ 161, 105) and the JPL SSD physical parameters, km^3 / s^2
export const SOLAR_SYSTEM_GM = {
  mercury: 22031.868551, venus: 324858.592, earth: 398600.435507, moon: 4902.800118, mars: 42828.375816,
  jupiter: 126686531.9, saturn: 37931206.23, uranus: 5793951.3, neptune: 6835099.97,
  pluto: 869.326, ceres: 62.6284, eris: 1108, haumea: 267.4,
};
const GM_SRC = 'JPL ephemerides (DE440) and JPL SSD physical parameters';

// an assumed bulk density for a body without a measured mass, kg / m^3
const DENSITY = { asteroid: 2000, dwarf_planet: 2000, comet: 600 };

const fin = Number.isFinite;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const keyName = (name) => String(name || '').toLowerCase().replace(/^\(?\d+\)?\s*/, '').replace(/\s*\(.*\)$/, '').trim();
const prop = (o, k) => (o && o.props && o.props[k]) || null;

/**
 * The mass of a body for the grid, or null when there is none to use (clusters, nebulae, galaxies: they are not compact masses).
 * kind: the record's kind, 'star' or 'sun'; o: the record (null for a star); starModel: the star's model (scene3d-physics.js starModel).
 * A star without a catalogue mass gets the main-sequence mass-luminosity guess (M ~ L^(1/3.5), halved for a giant, 0.6 Msun for a white dwarf).
 */
export function massOf(kind, o, { starModel } = {}) {
  if (kind === 'sun') return { msun: 1, tier: 'measured', src: 'IAU 2015 nominal solar mass parameter' };
  if (kind === 'star') {
    const md = starModel || {};
    const m = md.massMsun;
    if (m && fin(m.v) && m.v > 0) return { msun: m.v, tier: m.tier || 'catalogue', src: m.src || 'catalogue mass' };
    if (md.isWhiteDwarf) return { msun: WD_MASS_MSUN, tier: 'inferred', src: 'typical white-dwarf mass' };
    const L = md.lumLsun && fin(md.lumLsun.v) ? md.lumLsun.v : 1;
    const msun = clamp(Math.pow(Math.max(L, 1e-4), 1 / 3.5) * (md.isGiant ? 0.5 : 1), 0.08, 60);
    return { msun, tier: 'inferred', src: md.isGiant ? 'mass-luminosity relation, halved for a giant' : 'main-sequence mass-luminosity relation (M ~ L^(1/3.5))' };
  }
  if (!o) return null;
  if (kind === 'black_hole') {
    const m = prop(o, 'mass');
    return m && fin(m.v) && m.v > 0 && (!m.unit || m.unit === 'Msun') ? { msun: m.v, tier: m.tier || 'catalogue', src: m.src || 'catalogue mass' } : null;
  }
  if (kind === 'exoplanet') {
    const m = prop(o, 'mass'), ms = prop(o, 'msini'), q = m && fin(m.v) && m.v > 0 ? m : ms && fin(ms.v) && ms.v > 0 ? ms : null;
    if (!q) return null;
    const per = q.unit === 'Mearth' ? M_EARTH_MSUN : M_JUP_MSUN;
    return { msun: q.v * per, tier: q.tier || 'catalogue', src: q.src || 'NASA Exoplanet Archive', minimum: q === ms };
  }
  if (kind === 'planet' || kind === 'moon' || kind === 'dwarf_planet' || kind === 'asteroid' || kind === 'comet') {
    const gm = SOLAR_SYSTEM_GM[keyName(o.name)];
    if (fin(gm)) return { msun: gm / GM_SUN_KM3, tier: 'measured', src: GM_SRC };
    const rho = DENSITY[kind], rKm = radiusKmOf(kind, o);
    if (!rho || !(rKm > 0)) return null;
    const kg = (4 / 3) * Math.PI * Math.pow(rKm * 1000, 3) * rho;
    return { msun: kg / M_SUN_KG, tier: 'illustrative', src: `from its radius and an assumed density of ${rho} kg/m³` };
  }
  return null;
}

const UNIT_KM = { km: 1, m: 1e-3, au: 1.495978707e8, Rearth: 6371, Rjup: 71492, Rsun: 695700 };
/** A record's radius in km (size.radius), or null. For a black hole the radius is r_s. */
export function radiusKmOf(kind, o) {
  const q = o && o.size && o.size.radius;
  return q && fin(q.v) && q.v > 0 && UNIT_KM[q.unit] ? q.v * UNIT_KM[q.unit] : null;
}

/**
 * The true curvature at the surface of a body of `msun` solar masses and radius `radiusKm` (r_s for a black hole).
 * eps = r_s / R (0 < eps <= 1); bendArcsec: grazing light deflection 2 eps (null at a horizon, where light is captured);
 * clockSlow: the fraction a surface clock loses, 1 - sqrt(1 - eps) (1 at a horizon).
 */
export function curvatureOf(msun, radiusKm) {
  const rsKm = msun * RS_SUN_KM, R = Math.max(radiusKm, rsKm), eps = Math.min(1, rsKm / R), horizon = eps >= 1 - 1e-9;
  // 1 - sqrt(1 - x) without cancellation for a tiny x
  const clockSlow = horizon ? 1 : eps / (1 + Math.sqrt(1 - eps));
  return { rsKm, eps, bendArcsec: horizon ? null : 2 * eps * ARCSEC_PER_RAD, clockSlow, horizon };
}

/** The height of the embedding surface at radius r around a uniform sphere of radius R >= rs (any length unit, the same for all three). */
export function embedZ(r, R, rs) {
  if (!(rs > 0)) return 0;
  const zR = R > rs ? Math.sqrt(R * R * R / rs) * oneMinusSqrt(rs / R) : 0;   // the inside at r = R: sqrt(R^3/rs) (1 - sqrt(1 - rs/R))
  if (r >= R) return zR + 2 * Math.sqrt(rs) * (Math.sqrt(r - rs) - Math.sqrt(R - rs));
  return Math.sqrt(R * R * R / rs) * oneMinusSqrt(rs * r * r / (R * R * R));
}
const oneMinusSqrt = (x) => x / (1 + Math.sqrt(Math.max(0, 1 - x)));   // 1 - sqrt(1 - x), exact for tiny x

/**
 * How deep the well is drawn, as a fraction of the grid's radius, from eps = r_s / R on a log scale: 1e-12 -> 0.08, the Sun (4e-6) -> about 0.24,
 * a neutron star or black hole -> 0.38. A well whose true depth is already larger is drawn at its true depth (factor 1).
 */
export function depthTarget(eps) {
  const x = Math.log10(clamp(eps, 1e-12, 1));
  return clamp(0.08 + 0.025 * (x + 12), 0.08, 0.38);
}

/** The drawn shape: heights zOf(r) (0 at the bottom of the well, rising outward), the exaggeration factor and the drawn depth at rOut. */
export function wellShape({ R, rs, rOut }) {
  const r0 = Math.max(R > rs ? 0 : rs, 0), z0 = embedZ(r0, R, rs);
  const trueDepth = embedZ(rOut, R, rs) - z0;
  const want = depthTarget(rs / R) * rOut;
  const exaggeration = trueDepth > 0 ? Math.max(1, want / trueDepth) : 1;
  return { exaggeration, depth: trueDepth * exaggeration, r0, zOf: (r) => (embedZ(Math.max(r, r0), R, rs) - z0) * exaggeration };
}

export const GRID_R_OUT = 20;          // body radii
export const GRID_VIEW_FRAC = 0.35;    // of the camera's distance: from far away the grid is still about 40 degrees wide
/** The grid's outer radius: GRID_R_OUT body radii, or GRID_VIEW_FRAC of the camera distance when that is larger. */
export const gridRadius = (R, dist) => Math.max(GRID_R_OUT * R, GRID_VIEW_FRAC * (fin(dist) ? dist : 0));

export const LINE_FLOATS = 9;
const RINGS = 16, SPOKES = 36, RING_SEG = 128, SPOKE_SEG = 64;

/**
 * The grid's line segments. center: the body's camera-relative position (frame units); R, rs: its radius and r_s (frame units); dist: the camera's distance;
 * up: the unit normal of the sheet (the frame's z axis); rgb, alpha: the colour, faded out toward the rim. The sheet's flat rim lies at the height where the
 * body rests in the bottom of the well: the bottom ring is R below the body's centre.
 */
export function wellGrid({ center, R, rs, dist, up = [0, 0, 1], rgb = [0.45, 0.78, 1.0], alpha = 0.5 }) {
  const rOut = gridRadius(R, dist), shape = wellShape({ R, rs, rOut });
  const n = normalize(up), e1 = normalize(cross(n, Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0])), e2 = cross(n, e1);
  const base = R > rs ? -R : 0;                                    // the bottom of the well under the body (a black hole's throat is at its centre)
  const rIn = shape.r0;
  const radius = (u) => rIn + (rOut - rIn) * u * u;              // u in [0, 1]: denser toward the centre, where the sheet bends most
  const nVerts = 2 * (RINGS * RING_SEG + SPOKES * SPOKE_SEG), data = new Float32Array(nVerts * LINE_FLOATS);
  let k = 0;
  const put = (r, phi) => {
    const c = Math.cos(phi), s = Math.sin(phi), h = base + shape.zOf(r), f = (r - rIn) / (rOut - rIn);
    const a = alpha * (1 - smooth(0.6, 1, f)) * (0.35 + 0.65 * (1 - f));
    for (let i = 0; i < 3; i++) data[k + i] = center[i] + r * (c * e1[i] + s * e2[i]) + h * n[i];
    data[k + 3] = rgb[0]; data[k + 4] = rgb[1]; data[k + 5] = rgb[2]; data[k + 6] = a; data[k + 7] = f; data[k + 8] = 0;
    k += LINE_FLOATS;
  };
  for (let j = 1; j <= RINGS; j++) {
    const r = radius(j / RINGS);
    for (let i = 0; i < RING_SEG; i++) { put(r, (2 * Math.PI * i) / RING_SEG); put(r, (2 * Math.PI * (i + 1)) / RING_SEG); }
  }
  for (let i = 0; i < SPOKES; i++) {
    const phi = (2 * Math.PI * i) / SPOKES;
    for (let j = 0; j < SPOKE_SEG; j++) { put(radius(j / SPOKE_SEG), phi); put(radius((j + 1) / SPOKE_SEG), phi); }
  }
  return { data, n: nVerts, rOut, exaggeration: shape.exaggeration };
}
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const normalize = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };

/** A number in scientific form for tiny values: 4.2 × 10⁻⁶. */
export function sci(x, digits = 2) {
  if (!fin(x)) return 'n/a';
  if (x === 0) return '0';
  const e = Math.floor(Math.log10(Math.abs(x)));
  if (e >= -2 && e < 4) return String(Number(x.toPrecision(digits)));
  const sup = { '-': '⁻', 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹' };
  let m = Number((x / Math.pow(10, e)).toFixed(digits - 1)), ex = e;
  if (Math.abs(m) >= 10) { m /= 10; ex++; }                        // 9.99 rounded up to 10.0
  return `${m.toFixed(digits - 1)} × 10${String(ex).split('').map((ch) => sup[ch]).join('')}`;
}

/** The card's rows for a body's curvature: [label, text, tier, src]. The tier is the mass's (r_s, bending and clock rate follow from it); the drawn depth is illustrative. */
export function cardRows(c, mass, { exaggeration = null } = {}) {
  const t = mass.tier, src = mass.src;
  const rows = [];
  rows.push([mass.minimum ? 'Mass used (minimum)' : 'Mass used', massText(mass.msun), t, src]);
  rows.push(['Schwarzschild radius', c.rsKm >= 1 ? `${sci(c.rsKm, 3)} km` : c.rsKm >= 1e-3 ? `${sci(c.rsKm * 1e3, 3)} m` : `${sci(c.rsKm * 1e6, 3)} mm`, t, '2 G M / c², from the mass']);
  rows.push(['Curvature at surface', c.horizon ? 'r_s / R = 1 (horizon)' : `r_s / R = ${sci(c.eps)}`, t, 'the dimensionless strength of gravity at the surface']);
  if (c.bendArcsec !== null) rows.push(['Light bent at the edge', bendText(c.bendArcsec), t, 'a ray grazing the surface: 2 r_s / R (weak field)']);
  rows.push(['Surface clocks run slow by', c.horizon ? 'stopped (seen from far away)' : clockText(c.clockSlow), t, '1 − √(1 − r_s / R), against a clock far away']);
  if (exaggeration !== null) rows.push(['Grid depth', exaggeration > 1.05 ? `drawn ×${sci(exaggeration)} deeper` : 'true depth', 'illustrative', 'the depth of the embedding diagram as drawn']);
  return rows;
}
function massText(msun) {
  if (msun >= 0.01) return `${sci(msun, 3)} M☉`;
  if (msun >= 0.1 * M_JUP_MSUN) return `${sci(msun / M_JUP_MSUN, 3)} M♃`;
  if (msun >= 1e-4 * M_EARTH_MSUN) return `${sci(msun / M_EARTH_MSUN, 3)} M⊕`;
  return `${sci(msun * M_SUN_KG, 2)} kg`;
}
function bendText(as) {
  if (as >= 3600) return `${sci(as / 3600, 3)}°`;
  if (as >= 0.01) return `${sci(as, 3)}″`;
  return `${sci(as * 1000, 2)} mas`;
}
function clockText(f) {
  const perYear = f * 365.25 * 86400;
  const yr = perYear >= 1 ? `${sci(perYear, 3)} s` : perYear >= 1e-3 ? `${sci(perYear * 1e3, 3)} ms` : `${sci(perYear * 1e6, 3)} µs`;
  return `${sci(f)} (${yr} a year)`;
}
