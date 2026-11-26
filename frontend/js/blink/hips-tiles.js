// HiPS tile maths for the 3D fly-through's real images (docs/object-framework.md sections 22.9 to 22.11).
// Pure: no DOM, no WebGL, no network. Directions are ICRS unit vectors [x, y, z] (x to RA 0 Dec 0, z to the north pole),
// as in scene3d-math.js. Angles in the API are degrees unless the name says rad.
//
// THE HiPS TILE CONVENTION (verified; see tests/fixtures/hips/SOURCE.json)
//   HiPS order k, tile n (HEALPix NESTED, nside = 2^k) holds 512 x 512 pixels, which are the HEALPix pixels of order k + 9 inside the tile.
//   A pixel's NESTED index is  n * 4^9 + s,  where s is a 18-bit Z-order interleave of two 9-bit numbers: the EVEN bits of s give i (HEALPix
//   "ix", increasing towards the north-east on the face) and the ODD bits give j ("iy", towards the north-west), as in every HEALPix nested
//   implementation. The JPEG / PNG image stores them as
//        image ROW (0 at the TOP of the file, as a browser decodes it)    = i
//        image COLUMN (0 at the LEFT)                                      = j
//   with no flip. So the tile is the face-plane square seen with the face's ix axis pointing DOWN the picture and iy to the RIGHT.
//   Checked on real DSS2 colour tiles: the saturated cores of 11 isolated bright stars (k = 3 to 5) sit at the predicted (row, col) to
//   <= 0.81 tile px (Sirius 1.8 px at k = 3, its proper motion since the plates).
//
//   Tile coordinates used throughout this file:  x = column / 512 (0 at the left edge of the image, 1 at the right),
//                                                y = row / 512    (0 at the TOP edge, 1 at the bottom).
//   Pixel (col, row) spans [col/512, (col+1)/512] x [row/512, (row+1)/512]; its centre is at ((col+0.5)/512, (row+0.5)/512).
//   TEXTURE: upload the decoded bitmap (createImageBitmap, row 0 at the top) with UNPACK_FLIP_Y_WEBGL false; then texture v = y (v = 0 is
//   the top row, v = 1 the bottom row) and u = x. tileMesh's uvs are exactly (x, y).
//
// API
//   tileDir(k, n, x, y) -> [x, y, z]         the sky direction of tile point (x, y) in [0,1]^2. Exact HEALPix projection (pix2loc, continuous).
//   ang2pixNest(nside, raDeg, decDeg) -> int  the NESTED pixel containing a position (nside a power of two, up to 2^26)
//   pixCornerDirs(k, n) -> [d00, d10, d11, d01]   the four corners (x, y) = (0,0), (1,0), (1,1), (0,1)
//   tilePxRad(k) -> rad                       the angular size of one tile pixel: sqrt(4 pi / (12 * 4^(k+9)))
//   tileMesh(k, n, grid = 8, margin = 0) -> { grid, margin, cells: grid + 2 margin, dirs: Float64Array((cells+1)^2 * 3), uvs: Float32Array((cells+1)^2 * 2), indices: Uint16Array(cells^2 * 6) }
//        vertex (i, j) (i along x = columns, j along y = rows) is at index j * (grid + 1) + i, uv = (i / grid, j / grid), dir = tileDir(k, n, i/grid, j/grid).
//   imageOrder(majorArcmin, { T = 512, kmax = 9 }) -> k      min(kmax, round(log2(T * s0 / A))), s0 = tilePxRad(0) in arcsec (412.3 "), A = major axis in arcsec; >= 0
//   ellipseTiles(raDeg, decDeg, majorArcmin, minorArcmin, paDeg, k) -> int[]   sorted unique nested indices of the order-k tiles whose quad meets the
//        catalogue ellipse (major / minor are FULL axes; minor null -> a circle; PA east of north, null -> 0)
//   imageTiles(rec, { T = 512, kmax = 9, maxTiles = 12 }) -> { k, tiles, majorArcmin, minorArcmin, paDeg } | null     the order from imageOrder, one lower
//        while the tile count exceeds maxTiles (never below 0)
//   imagePlaneVertex(dir, C) -> P             P = dir * |C| / (dir . C^) : the point where the ray from the Sun along dir meets the plane through C facing the Sun
//   skyBasis(C) -> { u, east, north }         u = C^, east = normalize(z^ x u), north = u x east   (at the poles east = +y)
//   planeCoords(P, C, paDeg, a, b) -> [s, t]  the in-plane offset P - C along the major axis (direction at PA from north towards east) / a, and along the minor / b
//        (a, b: the linear semi-axes in the unit of P, a = |C| tan(major / 2)); the ellipse is s^2 + t^2 <= 1
//   psiAt(C, cam) -> degrees                  the angle at C between the directions to the Sun (the origin) and to the camera
//   imageAlpha({ psiDeg, camDist, semiMajorLin, behind, semiMajorPx, evidence, thetaA, P }) -> alpha in [0, 1]     section 22.9.3
//        hidden (0): camDist <= 2 semiMajorLin, behind, or semiMajorPx < 24; between 2 and 3 semi-major axes the alpha is multiplied by smoothstep(2, 3, camDist / semiMajorLin),
//        so an object the autopilot stops at 3 axes (arrivePc) keeps its image and nothing pops. Normal view: 1 - smoothstep(10, 30, psi).
//        Evidence view: shift = thetaA sin(psi) P px (thetaA: the angular semi-major axis in rad, P: px per rad); 1 - smoothstep(1, 2, shift)
//   imageEligible(rec) -> bool                section 22.10: nebula with major >= 10'; galaxy with major >= 5' and mean surface brightness
//        m + 2.5 log10(pi a b) <= 24 (a, b the semi-axes in arcsec, b = a without a minor axis; no magnitude -> not eligible); other kinds never
//   starMaskDiscs(stars, C, paDeg, a, b, { max = 64 }) -> [{ id, s, t, r, mag }]     the foreground stars to blank (section 22.9.4)
//        stars: [{ id?, mag, dir | pos }] (dir: unit vector of the star as seen from the Sun, pos: any vector from the Sun). Keeps those whose Sun-view
//        direction lands inside the ellipse (s^2 + t^2 < 1 on the image plane) and outside the nucleus (s^2 + t^2 >= MASK_NUCLEUS^2: a Gaia source on a
//        galaxy's or a nebula's core is far more often the core itself than a foreground star), the `max` brightest (smallest mag), brightest first.
//        s, t: the plane coordinates of planeCoords; r: the disc radius in TEXTURE pixels of the image's order,
//        r = clamp(MASK_K * 10^(-0.2 (mag - MASK_M0)), MASK_R_MIN, MASK_R_MAX). Illustrative constants, tunable.
//   MASK_K, MASK_M0, MASK_R_MIN, MASK_R_MAX, ALPHA_*   constants
//
// QUANTITIES: a record's size.angular.{major, minor, pa} is either [value, sourceIndex] (the committed tiles, arcmin and degrees), a plain number,
// or { v, unit } (the runtime payload; unit arcmin | arcsec | deg). valueOf reads all three.

const D2R = Math.PI / 180, R2D = 180 / Math.PI;
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const radec = (ra, dec) => { const r = ra * D2R, d = dec * D2R, c = Math.cos(d); return [c * Math.cos(r), c * Math.sin(r), Math.sin(d)]; };

export const TILE_PX = 512;
export const MASK_K = 4, MASK_M0 = 8, MASK_R_MIN = 2, MASK_R_MAX = 24, MASK_NUCLEUS = 0.05;
export const ALPHA_PSI0_DEG = 10, ALPHA_PSI1_DEG = 30, ALPHA_MIN_CAM_AXES = 3, ALPHA_HIDE_CAM_AXES = 2, ALPHA_MIN_PX = 24, ALPHA_EVIDENCE_PX0 = 1, ALPHA_EVIDENCE_PX1 = 2;

// ---------------------------------------------------------------- HEALPix
const JRLL = [2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4], JPLL = [1, 3, 5, 7, 0, 2, 4, 6, 1, 3, 5, 7];

/** The two halves of a Z-order number: [even bits, odd bits]. Arithmetic, so it holds beyond 32 bits. */
function deinterleave(v) {
  let a = 0, b = 0, w = 1;
  while (v > 0) {
    a += (v % 2) * w; v = Math.floor(v / 2);
    b += (v % 2) * w; v = Math.floor(v / 2);
    w *= 2;
  }
  return [a, b];
}
function interleave(a, b) {
  let v = 0, w = 1;
  while (a > 0 || b > 0) {
    v += (a % 2) * w + (b % 2) * 2 * w; a = Math.floor(a / 2); b = Math.floor(b / 2);
    w *= 4;
  }
  return v;
}

/** Direction of the point (X, Y) in [0,1]^2 of HEALPix base face f (X along ix, Y along iy). The continuous form of healpix pix2loc. */
function faceDir(f, X, Y) {
  const jr = JRLL[f] - X - Y;                       // ring coordinate in units of nside, 0 at the north pole, 4 at the south pole
  let z, nr;
  if (jr < 1) { nr = jr; z = 1 - nr * nr / 3; }
  else if (jr > 3) { nr = 4 - jr; z = -1 + nr * nr / 3; }
  else { nr = 1; z = (2 - jr) * 2 / 3; }
  const phi = nr > 0 ? (Math.PI / 4) * (JPLL[f] * nr + X - Y) / nr : 0;
  const s = Math.sqrt(Math.max(0, 1 - z * z));
  return [s * Math.cos(phi), s * Math.sin(phi), z];
}

/** Sky direction of the tile point (x, y) in [0,1]^2 (x = column / 512, y = row / 512, row 0 at the top) of tile n at order k. */
export function tileDir(k, n, x, y) {
  const per = Math.pow(4, k), f = Math.floor(n / per), [tx, ty] = deinterleave(n - f * per), side = Math.pow(2, k);
  // image row = i (ix), column = j (iy)
  return faceDir(f, (tx + y) / side, (ty + x) / side);
}

/** NESTED index of the pixel that holds (raDeg, decDeg), for nside a power of two. */
export function ang2pixNest(nside, raDeg, decDeg) {
  const z = Math.sin(decDeg * D2R), za = Math.abs(z);
  let phi = (raDeg * D2R) % (2 * Math.PI); if (phi < 0) phi += 2 * Math.PI;
  const tt = phi * 2 / Math.PI;
  let face, ix, iy;
  if (za <= 2 / 3) {
    const t1 = nside * (0.5 + tt), t2 = nside * z * 0.75;
    const jp = Math.floor(t1 - t2), jm = Math.floor(t1 + t2);
    const ifp = Math.floor(jp / nside), ifm = Math.floor(jm / nside);
    face = ifp === ifm ? (ifp % 4) + 4 : ifp < ifm ? ifp % 4 : (ifm % 4) + 8;
    ix = ((jm % nside) + nside) % nside;
    iy = nside - (((jp % nside) + nside) % nside) - 1;
  } else {
    let ntt = Math.floor(tt); if (ntt >= 4) ntt = 3;
    const tp = tt - ntt, tmp = nside * Math.sqrt(3 * (1 - za));
    const jp = Math.min(Math.floor(tp * tmp), nside - 1), jm = Math.min(Math.floor((1 - tp) * tmp), nside - 1);
    if (z >= 0) { face = ntt; ix = nside - jm - 1; iy = nside - jp - 1; }
    else { face = ntt + 8; ix = jp; iy = jm; }
  }
  return face * nside * nside + interleave(ix, iy);
}

/** The four corner directions of a tile: (x, y) = (0,0), (1,0), (1,1), (0,1). */
export function pixCornerDirs(k, n) {
  return [tileDir(k, n, 0, 0), tileDir(k, n, 1, 0), tileDir(k, n, 1, 1), tileDir(k, n, 0, 1)];
}

/** One tile pixel at order k (HEALPix order k + 9), in rad. */
export const tilePxRad = (k) => Math.sqrt(4 * Math.PI / (12 * Math.pow(4, k + 9)));
/** The tile's own angular width (rad), a nominal sqrt of its area. */
const tileWidthRad = (k) => tilePxRad(k) * TILE_PX;

/**
 * The mesh of a tile: (grid + 1 + 2 margin)^2 vertices with exact directions and uv = (x, y), 2 (grid + 2 margin)^2 triangles. With margin > 0 the mesh runs
 * `margin` cells past each edge of the tile (uv from -margin / grid to 1 + margin / grid, the HEALPix face formulas continued): the image shader draws only the
 * pixels whose (lensed) source uv is inside [0, 1]^2, so a lens can pull light across a tile edge from the neighbouring tile's margin, with no seam.
 */
export function tileMesh(k, n, grid = 8, margin = 0) {
  const cells = grid + 2 * margin, m = cells + 1, dirs = new Float64Array(m * m * 3), uvs = new Float32Array(m * m * 2), indices = new Uint16Array(cells * cells * 6);
  for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) {
    const v = j * m + i, x = (i - margin) / grid, y = (j - margin) / grid, d = tileDir(k, n, x, y);
    dirs[v * 3] = d[0]; dirs[v * 3 + 1] = d[1]; dirs[v * 3 + 2] = d[2];
    uvs[v * 2] = x; uvs[v * 2 + 1] = y;
  }
  let q = 0;
  for (let j = 0; j < cells; j++) for (let i = 0; i < cells; i++) {
    const a = j * m + i, b = a + 1, c = a + m, d = c + 1;
    indices[q++] = a; indices[q++] = b; indices[q++] = c; indices[q++] = b; indices[q++] = d; indices[q++] = c;
  }
  return { grid, margin, cells, dirs, uvs, indices };
}

// ---------------------------------------------------------------- choosing tiles
const S0_ARCSEC = tilePxRad(0) * R2D * 3600;

/** The HiPS order for an object of full major axis A (arcmin): the major axis spans T/sqrt(2) to T sqrt(2) texture pixels. */
export function imageOrder(majorArcmin, { T = TILE_PX, kmax = 9 } = {}) {
  const A = majorArcmin * 60;
  return Math.max(0, Math.min(kmax, Math.round(Math.log2(T * S0_ARCSEC / A))));
}

const ARCMIN_PER = { arcmin: 1, arcsec: 1 / 60, deg: 60 };
/** A quantity's number: [v, src] | number | { v, unit } -> v converted to `to` ('arcmin' or 'deg'; the committed tiles are arcmin and deg). null when missing. */
function valueOf(q, to = 'arcmin') {
  if (q == null) return null;
  if (typeof q === 'number') return Number.isFinite(q) ? q : null;
  if (Array.isArray(q)) return Number.isFinite(q[0]) ? q[0] : null;
  if (!Number.isFinite(q.v)) return null;
  if (to === 'arcmin') return q.v * (ARCMIN_PER[q.unit || 'arcmin'] || 1);
  return q.unit === 'rad' ? q.v * R2D : q.v;
}
function ellipseOf(rec) {
  const ang = (rec && rec.size && rec.size.angular) || {};
  const major = valueOf(ang.major), minor = valueOf(ang.minor), pa = valueOf(ang.pa, 'deg');
  return { major: major > 0 ? major : null, minor: minor > 0 ? minor : null, pa: pa == null ? null : pa };
}

/** Basis at the direction C: u = C^, east = normalize(z^ x u), north = u x east. */
export function skyBasis(C) {
  const u = unit(C);
  let e = cross([0, 0, 1], u);
  e = Math.hypot(e[0], e[1], e[2]) < 1e-12 ? [0, 1, 0] : unit(e);
  return { u, east: e, north: cross(u, e) };
}
function axesAt(C, paDeg) {
  const B = skyBasis(C), cp = Math.cos((paDeg || 0) * D2R), sp = Math.sin((paDeg || 0) * D2R);
  return { u: B.u, major: [0, 1, 2].map((i) => cp * B.north[i] + sp * B.east[i]), minor: [0, 1, 2].map((i) => -sp * B.north[i] + cp * B.east[i]) };
}

/** Tiles of order k whose quad meets the ellipse (full axes in arcmin; the gnomonic ellipse of scene3d-nebula.js, semi-axes tan(axis / 2)). */
export function ellipseTiles(raDeg, decDeg, majorArcmin, minorArcmin, paDeg, k) {
  const A = Math.tan(majorArcmin * D2R / 120), B = Math.tan((minorArcmin > 0 ? minorArcmin : majorArcmin) * D2R / 120);
  const ax = axesAt(radec(raDeg, decDeg), paDeg), nside = Math.pow(2, k), w = tileWidthRad(k);
  const at = (s, t) => unit([0, 1, 2].map((i) => ax.u[i] + s * A * ax.major[i] + t * B * ax.minor[i]));
  const pix = (d) => { const ll = Math.atan2(d[1], d[0]) * R2D, de = Math.asin(clamp(d[2], -1, 1)) * R2D; return ang2pixNest(nside, ll, de); };
  const inside = (d) => { const c = dot(d, ax.u); if (c <= 0) return false; const s = dot(d, ax.major) / c / A, t = dot(d, ax.minor) / c / B; return s * s + t * t <= 1; };
  const cand = new Set(), step = w / 4;
  // the candidate tiles: a grid over the bounding box of the ellipse, padded by half a tile, and the boundary
  const ps = 1 + w / (2 * A), pt = 1 + w / (2 * B);
  const ns = Math.min(400, Math.ceil(2 * ps * A / step)), nt = Math.min(400, Math.ceil(2 * pt * B / step));
  for (let i = 0; i <= ns; i++) for (let j = 0; j <= nt; j++) cand.add(pix(at(-ps + 2 * ps * i / ns, -pt + 2 * pt * j / nt)));
  const nb = Math.min(4000, Math.max(64, Math.ceil(2 * Math.PI * Math.max(A, B) / step * 2)));
  const bnd = [];
  for (let i = 0; i < nb; i++) { const a = 2 * Math.PI * i / nb, d = at(Math.cos(a), Math.sin(a)); bnd.push(d); cand.add(pix(d)); }
  const out = new Set();
  for (const d of bnd) out.add(pix(d));    // a tile holding a boundary point meets the ellipse
  const m = 8;
  for (const n of cand) {                  // a candidate meets the ellipse when any point of its quad (a 9 x 9 sample) is inside
    if (out.has(n)) continue;
    for (let i = 0; i <= m && !out.has(n); i++) for (let j = 0; j <= m; j++) if (inside(tileDir(k, n, i / m, j / m))) { out.add(n); break; }
  }
  return [...out].sort((a, b) => a - b);
}

/** The order and tiles of a record's image. null without a major axis. */
export function imageTiles(rec, { T = TILE_PX, kmax = 9, maxTiles = 12 } = {}) {
  const e = ellipseOf(rec), p = rec && rec.position;
  if (!e.major || !p || !Number.isFinite(p.ra) || !Number.isFinite(p.dec)) return null;
  const minor = e.minor || e.major, pa = e.pa == null ? 0 : e.pa;
  let k = imageOrder(e.major, { T, kmax }), tiles = ellipseTiles(p.ra, p.dec, e.major, minor, pa, k);
  while (tiles.length > maxTiles && k > 0) { k--; tiles = ellipseTiles(p.ra, p.dec, e.major, minor, pa, k); }
  return { k, tiles, majorArcmin: e.major, minorArcmin: e.minor, paDeg: e.pa };
}

// ---------------------------------------------------------------- the image plane
/** The point where the ray from the Sun along dir meets the plane through C with normal C^: P = dir * |C| / (dir . C^). */
export function imagePlaneVertex(dir, C) {
  const L = Math.hypot(C[0], C[1], C[2]), c = dot(dir, C) / L, k = L / c;
  return [dir[0] * k, dir[1] * k, dir[2] * k];
}

/** Plane coordinates [s, t] of P about C: along the major axis (PA east of north) over a, along the minor over b. */
export function planeCoords(P, C, paDeg, a, b) {
  const ax = axesAt(C, paDeg), d = [P[0] - C[0], P[1] - C[1], P[2] - C[2]];
  return [dot(d, ax.major) / a, dot(d, ax.minor) / b];
}

/** The angle at C between the directions to the Sun (the origin) and to the camera, degrees. */
export function psiAt(C, cam) {
  const s = [-C[0], -C[1], -C[2]], c = [cam[0] - C[0], cam[1] - C[1], cam[2] - C[2]];
  return Math.atan2(Math.hypot(...cross(s, c)), dot(s, c)) * R2D;
}

/** Alpha of an image: section 22.9.3. */
export function imageAlpha({ psiDeg, camDist, semiMajorLin, behind, semiMajorPx, evidence, thetaA, P }) {
  const near = smoothstep(ALPHA_HIDE_CAM_AXES, ALPHA_MIN_CAM_AXES, camDist / semiMajorLin);
  if (behind || !(near > 0) || !(semiMajorPx >= ALPHA_MIN_PX)) return 0;
  if (evidence) return near * (1 - smoothstep(ALPHA_EVIDENCE_PX0, ALPHA_EVIDENCE_PX1, Math.abs(thetaA * Math.sin(psiDeg * D2R) * P)));
  return near * (1 - smoothstep(ALPHA_PSI0_DEG, ALPHA_PSI1_DEG, psiDeg));
}

// ---------------------------------------------------------------- scope
/** Whether a record gets a real image (section 22.10). rec.kind is the registry kind ('nebula', 'galaxy', ...). */
export function imageEligible(rec) {
  if (!rec) return false;
  const e = ellipseOf(rec);
  if (!e.major) return false;
  if (rec.kind === 'nebula') return e.major >= 10;
  if (rec.kind !== 'galaxy' || e.major < 5) return false;
  const mag = rec.render && Number.isFinite(rec.render.mag) ? rec.render.mag : null;
  if (mag == null) return false;
  const a = e.major * 30, b = (e.minor || e.major) * 30;      // semi-axes in arcsec
  return mag + 2.5 * Math.log10(Math.PI * a * b) <= 24;
}

/** The <= max brightest foreground stars inside the ellipse, as discs on the image plane (section 22.9.4). */
export function starMaskDiscs(stars, C, paDeg, a, b, { max = 64 } = {}) {
  const out = [];
  for (const st of stars || []) {
    if (!st || !Number.isFinite(st.mag)) continue;
    const d = unit(st.dir || st.pos);
    if (dot(d, C) <= 0) continue;
    const [s, t] = planeCoords(imagePlaneVertex(d, C), C, paDeg, a, b);
    if (s * s + t * t >= 1 || s * s + t * t < MASK_NUCLEUS * MASK_NUCLEUS) continue;
    out.push({ id: st.id, s, t, mag: st.mag, r: clamp(MASK_K * Math.pow(10, -0.2 * (st.mag - MASK_M0)), MASK_R_MIN, MASK_R_MAX) });
  }
  out.sort((p, q) => p.mag - q.mag);
  return out.slice(0, max);
}
