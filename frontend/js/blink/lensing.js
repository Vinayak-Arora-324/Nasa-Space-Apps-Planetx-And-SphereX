// Gravitational lensing by black holes: the JS reference of the shader maths (docs/object-framework.md section 22.4 to 22.6, Phase 7).
// Pure functions on plain arrays and numbers, written the way the GLSL will be (small functions, vec3 as [x, y, z], no classes or closures
// in the maths), so that slice L2 can port each function line for line. The test file (tests/lensing.test.mjs) is the reference the browser
// check (dev/lens-check.html) is compared with. Nothing here touches the DOM or WebGL.
//
// Sources: Nemiroff & Bonnell, "Gravitational lensing by a point mass" (N&B, eq. numbers below); Keeton & Petters 2005 (the weak-field series).
// Units: angles in radians; lengths in whatever the frame uses (AU in a system frame, pc in the galaxy and cosmos frames) as long as Dd and rs share them.
//
// A "lens" record is what lensParams(item, pxPerRad) returns:
//   { dir: [x, y, z] unit vector from the eye to the lens, Dd: distance in frame units, rsDrawn: drawn Schwarzschild radius in frame units,
//     thetaEInf: drawn Einstein radius for sources at infinity (rad), thetaC: 2 b_crit / Dd (rad), taperIn, taperOut: rad (0, 0 = none), mode: 0 real | 1 enlarged | 2 capped }
//
// Which shader uses which function (the next slice ports these):
//   inverseDirSum, deflectVec   SKY_FS (the Milky Way glow, rho = 1) and the billboard fragment shaders BB_FS, NEBULA_FS, GALAXY_FS (rho per item, a vertex attribute)
//   forwardImages               STAR_VS (both images of each star; the second draw places the theta- images)
//   rhoOf                       STAR_VS (per star), the billboard vertex shaders (per item, on the CPU, as the attribute)
//   alphaHat, alphaHatPrime, deflection, deflectionPrime, taperWeight   all of the above
//
// EXPORTS
//   constants  SHADOW_PER_RS, MU_MAX, MAX_LENSES, ACTIVE_MIN_PX, RS_SUN_KM, LENS_FLOATS, LENS_REAL / LENS_ENLARGED / LENS_CAPPED
//   einsteinAngle(rs, Dd, rho = 1) -> rad            N&B eq. 21
//   pointLensMu(u) -> { plus, minus, total }         N&B eqs. 27 and 29 (the closed form the series version is tested against)
//   alphaHat(b, m) -> rad                            deflection of a ray at impact parameter b by mass m (m = G M / c^2, same units as b)
//   alphaHatPrime(b, m) -> rad per unit of b
//   taperWeight(theta, lens) -> 0..1
//   deflection(theta, lens, rho) -> rad              reduced deflection rho * w * alphaHat(Dd sin theta), theta >= 0
//   deflectionPrime(theta, lens, rho)                its derivative with respect to theta
//   rhoOf(srcRel, lensRel, lensDir) -> 0..1          D_ds / D_s, 0 for a source in front of the lens
//   deflectVec(n, lens, rho) -> [x, y, z]            the tangent vector (at n) of length alpha that points toward the lens axis
//   inverseDir(n, lens, rho = 1) -> [x, y, z]        the source direction seen along the unit vector n, one lens
//   inverseDirSum(n, lenses, rhos) -> [x, y, z]      several lenses: the deflection vectors are added (see there)
//   forwardImages(beta, lens, rho, steps = 2) -> [{ theta, mu, dropped }, { theta, mu, dropped }]   the + and - images of a point source at offset beta
//   lensParams(item, pxPerRad) -> lens record        from a lensingItems item (scene3d-objects.js)
//   packLenses(items, pxPerRad) -> { data: Float32Array(48), count, items }   the uniform block, see PACKED LAYOUT
//
// PACKED LAYOUT (what slice L2 binds; three vec4 per lens, MAX_LENSES = 4 lenses, 12 floats each, 48 floats, zero-filled after `count`):
//   vec4 A = ( dir.x, dir.y, dir.z, Dd )                       unit direction from the eye to the lens, and its distance in frame units
//   vec4 B = ( thetaEInf, thetaC, taperIn, taperOut )          radians; taperIn = taperOut = 0 means no taper
//   vec4 C = ( mode, rsDrawn, 0, 0 )                           mode 0 real, 1 enlarged, 2 capped; rsDrawn in frame units (m = rsDrawn / 2)
//   Lens i is floats [12 i, 12 i + 12). Lenses are sorted by drawn Einstein radius in px, largest first; only those with at least ACTIVE_MIN_PX are sent.
//   The shader takes the count as a separate int uniform (`count`).

export const SHADOW_PER_RS = 2.598;   // the shadow's radius b_crit = 3 sqrt(3) G M / c^2 = 2.598 r_s
export const MU_MAX = 1e4;            // the magnification is clamped here for numerical safety only: the tone map saturates long before
export const MAX_LENSES = 4;
export const ACTIVE_MIN_PX = 0.5;     // a lens with a smaller drawn Einstein radius is not sent
export const LENS_REAL = 0, LENS_ENLARGED = 1, LENS_CAPPED = 2;
export const LENS_FLOATS = 12;

// r_s of one solar mass in km, from the IAU 2015 nominal GM_sun and the exact speed of light: 2 GM / c^2
export const GM_SUN = 1.3271244e20, C_LIGHT = 299792458;       // m^3 / s^2, m / s
export const RS_SUN_KM = 2 * GM_SUN / (C_LIGHT * C_LIGHT) / 1000;

const HALF_PI = Math.PI / 2;
const TINY = 1e-300;

// ------------------------------------------------------------------ vec3 helpers (plain arithmetic, one line each in GLSL: dot, cross, normalize)
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len3 = (a) => Math.sqrt(dot3(a, a));
const smoothstep = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };

// ------------------------------------------------------------------ the point-lens formulas
/** Einstein angle (rad) of a lens of Schwarzschild radius rs at distance Dd, for a source at D_ds / D_s = rho: sqrt(2 rs rho / Dd) (N&B eq. 21). */
export function einsteinAngle(rs, Dd, rho = 1) { return Math.sqrt(2 * rs * rho / Dd); }

/** The point-lens magnifications of the two images at u = beta / theta_E (N&B eq. 27): mu+- = (u^2 + 2) / (2 u sqrt(u^2 + 4)) +- 1/2; total = their absolute sum (eq. 29). */
export function pointLensMu(u) {
  const base = (u * u + 2) / (2 * u * Math.sqrt(u * u + 4));
  return { plus: base + 0.5, minus: base - 0.5, total: Math.abs(base + 0.5) + Math.abs(base - 0.5) };
}

/**
 * Bending angle (rad) of a light ray passing a Schwarzschild black hole of mass parameter m = G M / c^2 at impact parameter b (b and m in the same unit):
 * the weak-field series 4 (m/b) + (15 pi / 4) (m/b)^2 + (128 / 3) (m/b)^3 (Keeton & Petters 2005, eqs. 24-25), valid for b >= 2 b_crit, b_crit = 3 sqrt(3) m.
 * Inside 2 b_crit the value at 2 b_crit is scaled by 2 b_crit / b (section 22.5.2): the illustrative shadow and photon ring cover that region.
 */
export function alphaHat(b, m) {
  const bc2 = 2 * SHADOW_PER_RS * 2 * m;                    // 2 b_crit, b_crit = 2.598 r_s = 5.196 m
  const bb = Math.max(b, bc2);
  const x = m / bb;
  const a = 4 * x + 3.75 * Math.PI * x * x + (128 / 3) * x * x * x;
  return b >= bc2 ? a : a * bc2 / Math.max(b, TINY);
}

/** d alphaHat / d b (rad per unit of b). */
export function alphaHatPrime(b, m) {
  const bc2 = 2 * SHADOW_PER_RS * 2 * m;
  if (b < bc2) return -alphaHat(b, m) / Math.max(b, TINY);   // alpha = K / b inside
  const x = m / b;
  return -(4 * x + 7.5 * Math.PI * x * x + 128 * x * x * x) / b;
}

/** The taper weight at angle theta from the lens: 1 in real mode (taperOut = 0), else 1 - smoothstep(taperIn, taperOut, theta). */
export function taperWeight(theta, lens) {
  if (!(lens.taperOut > 0)) return 1;
  return 1 - smoothstep(lens.taperIn, lens.taperOut, theta);
}
function taperWeightPrime(theta, lens) {
  if (!(lens.taperOut > lens.taperIn) || theta <= lens.taperIn || theta >= lens.taperOut) return 0;
  const w = lens.taperOut - lens.taperIn, t = (theta - lens.taperIn) / w;
  return -6 * t * (1 - t) / w;
}

/**
 * The reduced deflection rho * w(theta) * alphaHat(Dd sin theta) in rad, for theta >= 0 (the angle between the line of sight and the lens axis).
 * It is 0 at and beyond 90 degrees: such a ray never passes the lens, and Dd sin theta would be the impact parameter of the ray behind the eye.
 */
export function deflection(theta, lens, rho) {
  if (!(theta > 0) || theta >= HALF_PI || !(rho > 0)) return 0;
  return rho * taperWeight(theta, lens) * alphaHat(lens.Dd * Math.sin(theta), 0.5 * lens.rsDrawn);
}
/** d deflection / d theta. */
export function deflectionPrime(theta, lens, rho) {
  if (!(theta > 0) || theta >= HALF_PI || !(rho > 0)) return 0;
  const b = lens.Dd * Math.sin(theta), m = 0.5 * lens.rsDrawn;
  return rho * (taperWeightPrime(theta, lens) * alphaHat(b, m) + taperWeight(theta, lens) * alphaHatPrime(b, m) * lens.Dd * Math.cos(theta));
}

/**
 * rho = D_ds / D_s of a source (positions relative to the eye): |r_s - r_l| / |r_s| when the source is beyond the lens plane
 * (dot(r_s - r_l, lensDir) > 0), else 0. In the scene's flat space the angular-diameter distances of N&B eq. 13 are these Euclidean distances (section 22.4.2).
 */
export function rhoOf(srcRel, lensRel, lensDir) {
  const d = [srcRel[0] - lensRel[0], srcRel[1] - lensRel[1], srcRel[2] - lensRel[2]];
  if (!(dot3(d, lensDir) > 0)) return 0;
  const Ds = len3(srcRel);
  return Ds > 0 ? Math.min(1, len3(d) / Ds) : 0;
}

// ------------------------------------------------------------------ the inverse map on the unit sphere (glow, billboards)
/**
 * The tangent vector at the unit vector n of length alpha = deflection(theta) that points toward the lens axis, where theta = angle(n, lens.dir):
 * v = alpha (l - cos(theta) n) / sin(theta). [0, 0, 0] when n is on the axis (the lens is symmetric there), 90 degrees or more away, or rho = 0.
 */
export function deflectVec(n, lens, rho) {
  const l = lens.dir, c = dot3(n, l), s = len3(cross3(n, l));
  if (s < TINY) return [0, 0, 0];
  const theta = Math.atan2(s, c), a = deflection(theta, lens, rho) / s;
  return [a * (l[0] - c * n[0]), a * (l[1] - c * n[1]), a * (l[2] - c * n[2])];
}
// Moves the unit vector n along the great circle toward the tangent vector v by the angle |v| (Rodrigues' formula; v is perpendicular to n).
function rotateBy(n, v) {
  const phi = len3(v);
  if (phi < TINY) return [n[0], n[1], n[2]];
  const cs = Math.cos(phi), sn = Math.sin(phi) / phi;
  return [n[0] * cs + v[0] * sn, n[1] * cs + v[1] * sn, n[2] * cs + v[2] * sn];
}
/**
 * The source direction seen along the pixel direction n for one lens: beta = theta - alpha, on the same side of the axis as n (an image lies farther
 * from the lens than its source; a pixel inside the Einstein ring maps through the axis to the other side). Rotates n on the unit sphere about the
 * axis normalize(l x n) by -alpha: no flat-screen small-angle step, so it stays right at the tens of degrees Gaia BH1 reaches (section 22.4.2).
 */
export function inverseDir(n, lens, rho = 1) { return rotateBy(n, deflectVec(n, lens, rho)); }
/**
 * Several lenses (the single-plane approximation of N&B eq. 10): the lenses' tangent deflection vectors at n are added and n is moved by their sum once.
 * One lens gives exactly inverseDir. Two lenses far apart (each far outside the other's deflection) agree with applying the two rotations in turn to second
 * order in the small angles; the test checks both. rhos is an array parallel to lenses (or a single number for all).
 */
export function inverseDirSum(n, lenses, rhos) {
  let v = [0, 0, 0];
  for (let i = 0; i < lenses.length; i++) {
    const d = deflectVec(n, lenses[i], Array.isArray(rhos) ? rhos[i] : rhos);
    v = [v[0] + d[0], v[1] + d[1], v[2] + d[2]];
  }
  return rotateBy(n, v);
}

// ------------------------------------------------------------------ the forward map for point sources (stars)
/**
 * The two images of a point source at the angular offset beta (rad, may be signed) from the lens axis, with D_ds / D_s = rho.
 * Seeds are the point-lens images theta+- = (beta +- sqrt(beta^2 + 4 theta_E^2)) / 2 with theta_E = thetaEInf sqrt(rho) (N&B eq. 23), refined by `steps`
 * Newton steps (default 2) on f(theta) = theta - deflection(theta) - beta with the signed angle (the deflection is odd in theta). Each image's
 * magnification is |mu| = |(theta / beta) / f'(theta)| (N&B eq. 26), clamped to MU_MAX. An image with |theta| < thetaC is `dropped` (mu 0): the
 * illustrative ring covers it. Returns [plus image (theta >= 0 for beta >= 0), minus image (on the other side of the axis)].
 */
export function forwardImages(beta, lens, rho, steps = 2) {
  const sgn = beta < 0 ? -1 : 1, bAbs = Math.abs(beta);
  if (!(rho > 0)) return [{ theta: beta, mu: 1, dropped: false }, { theta: 0, mu: 0, dropped: true }];
  const thetaE = lens.thetaEInf * Math.sqrt(rho), root = Math.sqrt(bAbs * bAbs + 4 * thetaE * thetaE);
  const out = [];
  for (let k = 0; k < 2; k++) {
    let th = 0.5 * (k === 0 ? bAbs + root : bAbs - root);   // signed, k = 1 is negative
    for (let i = 0; i < steps; i++) {
      const a = Math.abs(th), al = th < 0 ? -deflection(a, lens, rho) : deflection(a, lens, rho);
      const fp = 1 - deflectionPrime(a, lens, rho);
      if (Math.abs(fp) > 1e-12) th -= (th - al - bAbs) / fp;
    }
    const a = Math.abs(th), fp = 1 - deflectionPrime(a, lens, rho);
    let mu = MU_MAX;
    if (bAbs > 0 && fp > 1e-12) mu = Math.min(MU_MAX, Math.abs(th / bAbs / fp));
    const dropped = a < lens.thetaC;
    out.push({ theta: sgn * th, mu: dropped ? 0 : mu, dropped });
  }
  return out;
}

// ------------------------------------------------------------------ the per-lens uniform record
/**
 * The lens record for one lensingItems item (scene3d-objects.js): { dir, Dd, rsDrawn, thetaEInf, thetaC, taperIn, taperOut, mode }.
 * rsDrawn = the item's r_s times the factor drawn over the truth ("as seen from N times closer" is the same as N times the mass, section 22.5.3), in the
 * frame's units; thetaEInf = sqrt(2 rsDrawn / Dd); thetaC = 2 b_crit / Dd for the drawn mass; the taper radii come from the item's px values over pxPerRad.
 */
export function lensParams(item, pxPerRad) {
  const r = item.rel, d = len3(r), Dd = item.dist > 0 ? item.dist : d;
  const dir = d > 0 ? [r[0] / d, r[1] / d, r[2] / d] : [0, 0, 1];
  const rsDrawn = item.rsDrawn != null ? item.rsDrawn : item.rs * (item.factor > 0 ? item.factor : 1);
  const tp = item.taper;
  return {
    dir, Dd, rsDrawn,
    thetaEInf: einsteinAngle(rsDrawn, Dd, 1),
    thetaC: 2 * SHADOW_PER_RS * rsDrawn / Dd,
    taperIn: tp ? tp.inPx / pxPerRad : 0, taperOut: tp ? tp.outPx / pxPerRad : 0,
    mode: item.mode === 'enlarged' ? LENS_ENLARGED : item.mode === 'capped' ? LENS_CAPPED : LENS_REAL,
  };
}

/**
 * The uniform block of the active lenses: the (up to) MAX_LENSES items with the largest drawn Einstein radius in px, each at least ACTIVE_MIN_PX
 * (items without a mode of real, enlarged or capped, e.g. marker-only entries, are never sent). Returns { data: Float32Array(MAX_LENSES * 12) laid out as in
 * the header, count, items: the chosen items in the same order }.
 */
export function packLenses(items, pxPerRad) {
  const act = items.filter((it) => (it.mode === 'real' || it.mode === 'enlarged' || it.mode === 'capped') && it.thetaEPx >= ACTIVE_MIN_PX && it.dist > 0)
    .sort((a, b) => b.thetaEPx - a.thetaEPx).slice(0, MAX_LENSES);
  const data = new Float32Array(MAX_LENSES * LENS_FLOATS);
  act.forEach((it, i) => {
    const p = lensParams(it, pxPerRad), o = i * LENS_FLOATS;
    data.set([p.dir[0], p.dir[1], p.dir[2], p.Dd, p.thetaEInf, p.thetaC, p.taperIn, p.taperOut, p.mode, p.rsDrawn, 0, 0], o);
  });
  return { data, count: act.length, items: act };
}
