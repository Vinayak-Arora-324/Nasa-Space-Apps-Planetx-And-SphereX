// 3D fly-through math: ICRS coords, photometry, geometry, column-major matrices, LOD & exposure. Pure.
export const D2R = Math.PI / 180, R2D = 180 / Math.PI, LY_PER_PC = 3.2615638, OBLIQUITY_DEG = 23.4392911;
export const KM_PER_AU = 149597870.7, LOD_POINT_PX = 0.5, LOD_SPHERE_PX = 3, V_EXPO = 1000;
export const PLANET_KM = { Mercury: 2440, Venus: 6052, Earth: 6378, Moon: 1737, Mars: 3396, Jupiter: 71492, Saturn: 60268, Uranus: 25559, Neptune: 24764 };

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const norm = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
export const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

export function radecToXyz(raDeg, decDeg, d = 1) {
  const ra = raDeg * D2R, dec = decDeg * D2R, c = d * Math.cos(dec);
  return [c * Math.cos(ra), c * Math.sin(ra), d * Math.sin(dec)];
}
export function xyzToRadec(x, y, z) {
  let ra = Math.atan2(y, x) * R2D;
  if (ra < 0) ra += 360;
  if (ra >= 360) ra -= 360;
  return [ra, Math.asin(clamp(z / (Math.hypot(x, y, z) || 1), -1, 1)) * R2D];
}
export function separationDeg(ra1, dec1, ra2, dec2) {
  const a = radecToXyz(ra1, dec1), b = radecToXyz(ra2, dec2);
  return Math.atan2(Math.hypot(...cross(a, b)), dot(a, b)) * R2D;
}
export const dirFromYawPitch = (yaw, pitch) => { const c = Math.cos(pitch); return [c * Math.cos(yaw), c * Math.sin(yaw), Math.sin(pitch)]; };
export const yawPitchFromDir = (d) => { const n = norm(d); return { yaw: Math.atan2(n[1], n[0]), pitch: Math.asin(clamp(n[2], -1, 1)) }; };

export const apparentMag = (absMag, distPc) => absMag + 5 * Math.log10(Math.max(distPc, 1e-6)) - 5;
const BP_STOPS = [[-0.5, [0.61, 0.69, 1]], [0, [0.79, 0.84, 1]], [0.5, [0.98, 0.98, 1]], [0.9, [1, 0.95, 0.85]], [1.3, [1, 0.85, 0.6]], [2, [1, 0.7, 0.45]], [3, [1, 0.45, 0.35]]];
export function bpRpToRgb(bpRp) {
  if (bpRp == null || !Number.isFinite(bpRp)) return [1, 0.97, 0.94];
  const x = clamp(bpRp, BP_STOPS[0][0], BP_STOPS[BP_STOPS.length - 1][0]);
  for (let i = 1; i < BP_STOPS.length; i++) {
    const [x1, c1] = BP_STOPS[i], [x0, c0] = BP_STOPS[i - 1];
    if (x <= x1) { const t = (x - x0) / (x1 - x0); return c0.map((v, k) => v + (c1[k] - v) * t); }
  }
  return BP_STOPS[BP_STOPS.length - 1][1].slice();
}
export const bvToBpRp = (bv) => (bv == null || !Number.isFinite(bv) ? null : 1.2 * bv + 0.02);

export function contextStars(data, minPlx = 0.5) {
  const f = data.fields || [], names = data.names || {}, out = [];
  const I = Object.fromEntries(['hip', 'ra_deg', 'dec_deg', 'plx_mas', 'vmag', 'bv', 'pmra_masyr', 'pmdec_masyr', 'rv_kms'].map((k) => [k, f.indexOf(k)]));
  for (const row of data.stars || []) {
    const plx = row[I.plx_mas], vmag = row[I.vmag];
    if (!(plx > minPlx) || !Number.isFinite(vmag)) continue;
    const d = 1000 / plx, hip = row[I.hip];
    out.push({ hip, name: names[hip] || null, ra: row[I.ra_deg], dec: row[I.dec_deg], d, vmag, absMag: vmag + 5 - 5 * Math.log10(d),
      bpRp: bvToBpRp(row[I.bv]), pmra: row[I.pmra_masyr], pmdec: row[I.pmdec_masyr], plx, rv: row[I.rv_kms], epoch: data.epoch });
  }
  return out;
}

export function coneLines(raDeg, decDeg, radiusDeg, dist, n = 96) {
  const c = radecToXyz(raDeg, decDeg, 1), e1 = norm(cross(c, Math.abs(c[2]) > 0.99 ? [1, 0, 0] : [0, 0, 1])), e2 = cross(c, e1);
  const ct = Math.cos(radiusDeg * D2R), st = Math.sin(radiusDeg * D2R);
  const at = (phi) => { const cp = Math.cos(phi), sp = Math.sin(phi); return [0, 1, 2].map((k) => (c[k] * ct + (e1[k] * cp + e2[k] * sp) * st) * dist); };
  const ring = Array.from({ length: n + 1 }, (_, i) => at((2 * Math.PI * i) / n));
  return [ring, ...[0, 1, 2, 3].map((k) => [[0, 0, 0], at((k * Math.PI) / 2)])];
}

export function orbitCircle(radius, n = 180) {
  const eps = OBLIQUITY_DEG * D2R, ce = Math.cos(eps), se = Math.sin(eps);
  return Array.from({ length: n + 1 }, (_, i) => { const a = (2 * Math.PI * i) / n, ca = Math.cos(a), sa = Math.sin(a); return [radius * ca, radius * sa * ce, radius * sa * se]; });
}

export function mul4(a, b) {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
    o[c * 4 + r] = s;
  }
  return o;
}
export function perspective(fovy, aspect, near, far) {
  const f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
  return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
}
export function lookRotation(dir, up = [0, 0, 1]) {
  const f = norm(dir), r = norm(cross(f, up)), u = cross(r, f);
  return new Float32Array([r[0], u[0], -f[0], 0, r[1], u[1], -f[1], 0, r[2], u[2], -f[2], 0, 0, 0, 0, 1]);
}
export function viewMatrix(eye, dir, up = [0, 0, 1]) {
  const m = lookRotation(dir, up);
  m[12] = -(m[0] * eye[0] + m[4] * eye[1] + m[8] * eye[2]);
  m[13] = -(m[1] * eye[0] + m[5] * eye[1] + m[9] * eye[2]);
  m[14] = -(m[2] * eye[0] + m[6] * eye[1] + m[10] * eye[2]);
  return m;
}
export const transformPoint = (m, [x, y, z]) => [
  m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13],
  m[2] * x + m[6] * y + m[10] * z + m[14], m[3] * x + m[7] * y + m[11] * z + m[15],
];

export const sphereWeight = (angPx) => smoothstep(LOD_POINT_PX, LOD_SPHERE_PX, angPx);
export const angRadius = (r, d) => (d <= r ? Math.PI / 2 : Math.asin(r / d));
export const spriteV = (m, limit) => 0.3 * Math.pow(10, -0.2 * (m - limit));
export const exposureFor = (v) => (v > V_EXPO ? V_EXPO / v : 1);
export const easeExposure = (cur, target, dt, tau = 0.25) => cur * Math.pow(target / cur, 1 - Math.exp(-dt / tau));
export const discRadiance = (teff) => clamp(Math.pow(teff / 5800, 2), 0.35, 2.2);

export function quadRect(cv, ext, tanX, tanY) {
  const dist = Math.hypot(cv[0], cv[1], cv[2]);
  if (dist <= ext * 1.02) return 'full';
  const theta = Math.acos(clamp(-cv[2] / dist, -1, 1)), alpha = Math.asin(ext / dist);
  if (theta - alpha > Math.atan(Math.hypot(tanX, tanY)) + 0.02) return null;
  if (theta + alpha > 1.45) return 'full';
  const rho = ((Math.tan(theta + alpha) - Math.tan(Math.max(theta - alpha, -1.4))) / 2) * 1.12 + 0.002;
  const ux = cv[0] / -cv[2], uy = cv[1] / -cv[2];
  const r = [(ux - rho) / tanX, (uy - rho) / tanY, (ux + rho) / tanX, (uy + rho) / tanY];
  return r[2] < -1 || r[0] > 1 || r[3] < -1 || r[1] > 1 ? null : r.map((v) => clamp(v, -1, 1));
}
export const rotateView = (m, v) => [m[0] * v[0] + m[4] * v[1] + m[8] * v[2], m[1] * v[0] + m[5] * v[1] + m[9] * v[2], m[2] * v[0] + m[6] * v[1] + m[10] * v[2]];
export const viewToWorld3 = (R) => [R[0], R[4], R[8], R[1], R[5], R[9], R[2], R[6], R[10]];
