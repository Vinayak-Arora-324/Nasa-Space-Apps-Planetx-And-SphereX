// HiPS tile maths for the 3D fly-through's real images. Pure: no DOM, WebGL, or network.
import { D2R, R2D, clamp, smoothstep } from './util.js';
import { dot, cross, unit, vecFromRaDec } from './skytime.js';

export const TILE_PX = 512, MASK_K = 4, MASK_M0 = 8, MASK_R_MIN = 2, MASK_R_MAX = 24, MASK_NUCLEUS = 0.05;
export const ALPHA_PSI0_DEG = 10, ALPHA_PSI1_DEG = 30, ALPHA_MIN_CAM_AXES = 3, ALPHA_HIDE_CAM_AXES = 2, ALPHA_MIN_PX = 24, ALPHA_EVIDENCE_PX0 = 1, ALPHA_EVIDENCE_PX1 = 2;
const JRLL = [2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4], JPLL = [1, 3, 5, 7, 0, 2, 4, 6, 1, 3, 5, 7], ARCMIN_PER = { arcmin: 1, arcsec: 1 / 60, deg: 60 };

function deinterleave(v) { let a = 0, b = 0, w = 1; while (v > 0) { a += (v % 2) * w; v = Math.floor(v / 2); b += (v % 2) * w; v = Math.floor(v / 2); w *= 2; } return [a, b]; }
function interleave(a, b) { let v = 0, w = 1; while (a > 0 || b > 0) { v += (a % 2) * w + (b % 2) * 2 * w; a = Math.floor(a / 2); b = Math.floor(b / 2); w *= 4; } return v; }
function faceDir(f, X, Y) {
  const jr = JRLL[f] - X - Y, nr = jr < 1 ? jr : jr > 3 ? 4 - jr : 1;
  const z = jr < 1 ? 1 - nr * nr / 3 : jr > 3 ? -1 + nr * nr / 3 : (2 - jr) * 2 / 3;
  const phi = nr > 0 ? (Math.PI / 4) * (JPLL[f] * nr + X - Y) / nr : 0, s = Math.sqrt(Math.max(0, 1 - z * z));
  return [s * Math.cos(phi), s * Math.sin(phi), z];
}
export function tileDir(k, n, x, y) { const per = 4 ** k, f = Math.floor(n / per), [tx, ty] = deinterleave(n - f * per), side = 2 ** k; return faceDir(f, (tx + y) / side, (ty + x) / side); }
export function ang2pixNest(nside, raDeg, decDeg) {
  const z = Math.sin(decDeg * D2R), za = Math.abs(z); let phi = (raDeg * D2R) % (2 * Math.PI); if (phi < 0) phi += 2 * Math.PI;
  const tt = phi * 2 / Math.PI; let face, ix, iy;
  if (za <= 2 / 3) {
    const t1 = nside * (0.5 + tt), t2 = nside * z * 0.75, jp = Math.floor(t1 - t2), jm = Math.floor(t1 + t2), ifp = Math.floor(jp / nside), ifm = Math.floor(jm / nside);
    face = ifp === ifm ? (ifp % 4) + 4 : ifp < ifm ? ifp % 4 : (ifm % 4) + 8; ix = ((jm % nside) + nside) % nside; iy = nside - (((jp % nside) + nside) % nside) - 1;
  } else {
    const ntt = Math.min(3, Math.floor(tt)), tp = tt - ntt, tmp = nside * Math.sqrt(3 * (1 - za)), jp = Math.min(Math.floor(tp * tmp), nside - 1), jm = Math.min(Math.floor((1 - tp) * tmp), nside - 1);
    if (z >= 0) { face = ntt; ix = nside - jm - 1; iy = nside - jp - 1; } else { face = ntt + 8; ix = jp; iy = jm; }
  }
  return face * nside * nside + interleave(ix, iy);
}
export const pixCornerDirs = (k, n) => [tileDir(k, n, 0, 0), tileDir(k, n, 1, 0), tileDir(k, n, 1, 1), tileDir(k, n, 0, 1)];
export const tilePxRad = (k) => Math.sqrt(4 * Math.PI / (12 * 4 ** (k + 9)));
const S0_ARCSEC = tilePxRad(0) * R2D * 3600;
export const imageOrder = (majorArcmin, { T = TILE_PX, kmax = 9 } = {}) => clamp(Math.round(Math.log2(T * S0_ARCSEC / (majorArcmin * 60))), 0, kmax);

export function tileMesh(k, n, grid = 8, margin = 0) {
  const cells = grid + 2 * margin, m = cells + 1, dirs = new Float64Array(m * m * 3), uvs = new Float32Array(m * m * 2), indices = new Uint16Array(cells * cells * 6);
  for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) {
    const v = j * m + i, x = (i - margin) / grid, y = (j - margin) / grid, d = tileDir(k, n, x, y);
    dirs[v * 3] = d[0]; dirs[v * 3 + 1] = d[1]; dirs[v * 3 + 2] = d[2]; uvs[v * 2] = x; uvs[v * 2 + 1] = y;
  }
  for (let j = 0, q = 0; j < cells; j++) for (let i = 0; i < cells; i++) {
    const a = j * m + i, b = a + 1, c = a + m; indices.set([a, b, c, b, c + 1, c], q); q += 6;
  }
  return { grid, margin, cells, dirs, uvs, indices };
}
function valueOf(q, to = 'arcmin') {
  if (q == null) return null;
  if (typeof q === 'number') return Number.isFinite(q) ? q : null;
  if (Array.isArray(q)) return Number.isFinite(q[0]) ? q[0] : null;
  return Number.isFinite(q.v) ? (to === 'arcmin' ? q.v * (ARCMIN_PER[q.unit || 'arcmin'] || 1) : q.unit === 'rad' ? q.v * R2D : q.v) : null;
}
function ellipseOf(rec) { const a = rec?.size?.angular || {}, major = valueOf(a.major), minor = valueOf(a.minor); return { major: major > 0 ? major : null, minor: minor > 0 ? minor : null, pa: valueOf(a.pa, 'deg') }; }

export function skyBasis(C) { const u = unit(C), raw = cross([0, 0, 1], u), e = Math.hypot(...raw) < 1e-12 ? [0, 1, 0] : unit(raw); return { u, east: e, north: cross(u, e) }; }
function axesAt(C, paDeg) {
  const { u, east: e, north: n } = skyBasis(C), cp = Math.cos((paDeg || 0) * D2R), sp = Math.sin((paDeg || 0) * D2R);
  return { u, major: [cp * n[0] + sp * e[0], cp * n[1] + sp * e[1], cp * n[2] + sp * e[2]], minor: [-sp * n[0] + cp * e[0], -sp * n[1] + cp * e[1], -sp * n[2] + cp * e[2]] };
}

export function ellipseTiles(raDeg, decDeg, majorArcmin, minorArcmin, paDeg, k) {
  const A = Math.tan(majorArcmin * D2R / 120), B = Math.tan((minorArcmin > 0 ? minorArcmin : majorArcmin) * D2R / 120);
  const ax = axesAt(vecFromRaDec(raDeg, decDeg), paDeg), nside = 2 ** k, w = tilePxRad(k) * TILE_PX;
  const [ux, uy, uz] = ax.u, [mx, my, mz] = ax.major, [nx, ny, nz] = ax.minor;
  const pixST = (s, t) => { const dx = ux + s * A * mx + t * B * nx, dy = uy + s * A * my + t * B * ny, dz = uz + s * A * mz + t * B * nz, inv = 1 / (Math.hypot(dx, dy, dz) || 1); return ang2pixNest(nside, Math.atan2(dy * inv, dx * inv) * R2D, Math.asin(clamp(dz * inv, -1, 1)) * R2D); };
  const inside = (d) => { const c = dot(d, ax.u); if (c <= 0) return false; const s = dot(d, ax.major) / c / A, t = dot(d, ax.minor) / c / B; return s * s + t * t <= 1; };
  const cand = new Set(), out = new Set(), step = w / 4, ps = 1 + w / (2 * A), pt = 1 + w / (2 * B), ns = Math.min(400, Math.ceil(2 * ps * A / step)), nt = Math.min(400, Math.ceil(2 * pt * B / step));
  for (let i = 0; i <= ns; i++) for (let j = 0; j <= nt; j++) cand.add(pixST(-ps + 2 * ps * i / ns, -pt + 2 * pt * j / nt));
  const nb = Math.min(4000, Math.max(64, Math.ceil(4 * Math.PI * Math.max(A, B) / step)));
  for (let i = 0; i < nb; i++) { const a = 2 * Math.PI * i / nb, p = pixST(Math.cos(a), Math.sin(a)); cand.add(p); out.add(p); }
  for (const n of cand) if (!out.has(n)) for (let i = 0; i <= 8 && !out.has(n); i++) for (let j = 0; j <= 8; j++) if (inside(tileDir(k, n, i / 8, j / 8))) { out.add(n); break; }
  return [...out].sort((a, b) => a - b);
}
export function imageTiles(rec, { T = TILE_PX, kmax = 9, maxTiles = 12 } = {}) {
  const e = ellipseOf(rec), p = rec?.position; if (!e.major || !p || !Number.isFinite(p.ra) || !Number.isFinite(p.dec)) return null;
  let k = imageOrder(e.major, { T, kmax }), tiles = ellipseTiles(p.ra, p.dec, e.major, e.minor || e.major, e.pa ?? 0, k);
  while (tiles.length > maxTiles && k > 0) tiles = ellipseTiles(p.ra, p.dec, e.major, e.minor || e.major, e.pa ?? 0, --k);
  return { k, tiles, majorArcmin: e.major, minorArcmin: e.minor, paDeg: e.pa };
}
export const imagePlaneVertex = (dir, C) => { const k = dot(C, C) / dot(dir, C); return [dir[0] * k, dir[1] * k, dir[2] * k]; };
export const planeCoords = (P, C, paDeg, a, b) => { const ax = axesAt(C, paDeg), d = [P[0] - C[0], P[1] - C[1], P[2] - C[2]]; return [dot(d, ax.major) / a, dot(d, ax.minor) / b]; };
export const psiAt = (C, cam) => { const s = [-C[0], -C[1], -C[2]], c = [cam[0] - C[0], cam[1] - C[1], cam[2] - C[2]]; return Math.atan2(Math.hypot(...cross(s, c)), dot(s, c)) * R2D; };
export function imageAlpha({ psiDeg, camDist, semiMajorLin, behind, semiMajorPx, evidence, thetaA, P }) {
  const near = smoothstep(ALPHA_HIDE_CAM_AXES, ALPHA_MIN_CAM_AXES, camDist / semiMajorLin);
  if (behind || !(near > 0) || !(semiMajorPx >= ALPHA_MIN_PX)) return 0;
  return near * (1 - (evidence ? smoothstep(ALPHA_EVIDENCE_PX0, ALPHA_EVIDENCE_PX1, Math.abs(thetaA * Math.sin(psiDeg * D2R) * P)) : smoothstep(ALPHA_PSI0_DEG, ALPHA_PSI1_DEG, psiDeg)));
}
export function imageEligible(rec) {
  const e = rec && ellipseOf(rec); if (!e?.major) return false;
  if (rec.kind === 'nebula') return e.major >= 10;
  if (rec.kind !== 'galaxy' || e.major < 5 || !Number.isFinite(rec.render?.mag)) return false;
  return rec.render.mag + 2.5 * Math.log10(Math.PI * (e.major * 30) * ((e.minor || e.major) * 30)) <= 24;
}
export function starMaskDiscs(stars, C, paDeg, a, b, { max = 64 } = {}) {
  const out = [], ax = axesAt(C, paDeg), L2 = dot(C, C), nuc2 = MASK_NUCLEUS ** 2, [mx, my, mz] = ax.major, [nx, ny, nz] = ax.minor, [cx, cy, cz] = C;
  for (const st of stars || []) {
    if (!st || !Number.isFinite(st.mag)) continue;
    const d = unit(st.dir || st.pos), dc = dot(d, C); if (dc <= 0) continue;
    const k = L2 / dc, px = d[0] * k - cx, py = d[1] * k - cy, pz = d[2] * k - cz, s = (px * mx + py * my + pz * mz) / a, t = (px * nx + py * ny + pz * nz) / b, r2 = s * s + t * t;
    if (r2 < 1 && r2 >= nuc2) out.push({ id: st.id, s, t, mag: st.mag, r: clamp(MASK_K * 10 ** (-0.2 * (st.mag - MASK_M0)), MASK_R_MIN, MASK_R_MAX) });
  }
  return out.sort((p, q) => p.mag - q.mag).slice(0, max);
}
