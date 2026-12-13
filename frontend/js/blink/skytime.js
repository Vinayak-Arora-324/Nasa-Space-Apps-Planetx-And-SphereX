// Astronomy for the whole-sky rewind: calendar, Delta T, Vondrak (2011) precession + frame bias (ERFA eraLtpb), ERA, CIO s, horizon frame.
import { D2R, R2D, wrap360 } from './util.js';

export { D2R, R2D };
const AS2R = D2R / 3600, TAU = 2 * Math.PI, EPS0 = 84381.406 * AS2R, S_EPS0 = Math.sin(EPS0), C_EPS0 = Math.cos(EPS0);
const FB_DX = -0.016617 * AS2R, FB_DE = -0.0068192 * AS2R, FB_DR = -0.0146 * AS2R;
export const JD2000 = 2451545.0, JD_GREGORIAN = 2299160.5;
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function jdFromCalendar(year, month, day) {
  const greg = year > 1582 || (year === 1582 && (month > 10 || (month === 10 && day >= 15)));
  let y = year, m = month, b = 0; if (m <= 2) { y -= 1; m += 12; }
  if (greg) { const a = Math.floor(y / 100); b = 2 - a + Math.floor(a / 4); }
  return Math.floor(365.25 * (y + 4716)) + Math.floor(30.6001 * (m + 1)) + day + b - 1524.5;
}
export function calendarFromJd(jd) {
  const z = Math.floor(jd + 0.5), f = jd + 0.5 - z;
  const a = z >= 2299161 ? (() => { const al = Math.floor((z - 1867216.25) / 36524.25); return z + 1 + al - Math.floor(al / 4); })() : z;
  const b = a + 1524, c = Math.floor((b - 122.1) / 365.25), d = Math.floor(365.25 * c), e = Math.floor((b - d) / 30.6001);
  const dayF = b - d - Math.floor(30.6001 * e) + f, month = e < 14 ? e - 1 : e - 13, year = month > 2 ? c - 4716 : c - 4715;
  const day = Math.floor(dayF), mins = Math.round((dayF - day) * 1440);
  return { year, month, day, hour: Math.floor(mins / 60) % 24, minute: mins % 60, dayFrac: dayF - day, julian: z < 2299161 };
}
export const fmtYear = (y) => { const n = y > 0 ? y : 1 - y; return `${n >= 10000 ? n.toLocaleString('en-US') : n} ${y > 0 ? 'CE' : 'BCE'}`; };
export const daysInMonth = (year, month) => Math.round((month === 12 ? jdFromCalendar(year + 1, 1, 1) : jdFromCalendar(year, month + 1, 1)) - jdFromCalendar(year, month, 1));
export const jyear = (jd) => 2000 + (jd - JD2000) / 365.25;

const DT_POLY = [
  [500, 0, 100, [10583.6, -1014.41, 33.78311, -5.952053, -0.1798452, 0.022174192, 0.0090316521]],
  [1600, 1000, 100, [1574.2, -556.01, 71.23472, 0.319781, -0.8503463, -0.005050998, 0.0083572073]],
  [1700, 1600, 1, [120, -0.9808, -0.01532, 1 / 7129]], [1800, 1700, 1, [8.83, 0.1603, -0.0059285, 0.00013336, -1 / 1174000]],
  [1860, 1800, 1, [13.72, -0.332447, 0.0068612, 0.0041116, -0.00037436, 0.0000121272, -0.0000001699, 0.000000000875]],
  [1900, 1860, 1, [7.62, 0.5737, -0.251754, 0.01680668, -0.0004473624, 1 / 233174]], [1920, 1900, 1, [-2.79, 1.494119, -0.0598939, 0.0061966, -0.000197]],
  [1941, 1920, 1, [21.2, 0.84493, -0.0761, 0.0020936]], [1961, 1950, 1, [29.07, 0.407, -1 / 233, 1 / 2547]],
  [1986, 1975, 1, [45.45, 1.067, -1 / 260, -1 / 718]], [2005, 2000, 1, [63.86, 0.3345, -0.060374, 0.0017275, 0.000651814, 0.00002373599]],
  [2050, 2000, 1, [62.92, 0.32217, 0.005589]],
];
export function deltaT(y) {
  const u = (y - 1820) / 100;
  if (y < -500 || y >= 2150) return -20 + 32 * u * u;
  for (const [hi, y0, sc, c] of DT_POLY) if (y < hi) { const t = (y - y0) / sc; let s = 0; for (let i = c.length - 1; i >= 0; i--) s = s * t + c[i]; return s; }
  return -20 + 32 * u * u - 0.5628 * (2150 - y);
}
export const deltaTSigma = (y) => (y > 1600 && y < 2030 ? 1 : Math.max(1, 0.8 * ((y - 1820) / 100) ** 2));
const decYear = (jd) => { const c = calendarFromJd(jd); return c.year + (c.month - 0.5) / 12; };
export const ttFromUt = (jdUt) => jdUt + deltaT(decYear(jdUt)) / 86400;
export const utFromTt = (jdTt) => { const u0 = jdTt - deltaT(decYear(jdTt)) / 86400; return jdTt - deltaT(decYear(u0)) / 86400; };

// ---- vectors & matrices ----
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const unit = (a) => { const n = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / n, a[1] / n, a[2] / n]; };
export const mxv = (r, v) => [dot(r[0], v), dot(r[1], v), dot(r[2], v)];
export const mtxv = (r, v) => [r[0][0] * v[0] + r[1][0] * v[1] + r[2][0] * v[2], r[0][1] * v[0] + r[1][1] * v[1] + r[2][1] * v[2], r[0][2] * v[0] + r[1][2] * v[1] + r[2][2] * v[2]];
export function mxm(a, b) {
  const [b0, b1, b2] = b, row = (r) => [r[0] * b0[0] + r[1] * b1[0] + r[2] * b2[0], r[0] * b0[1] + r[1] * b1[1] + r[2] * b2[1], r[0] * b0[2] + r[1] * b1[2] + r[2] * b2[2]];
  return [row(a[0]), row(a[1]), row(a[2])];
}
export const vecFromRaDec = (ra, dec) => { const a = ra * D2R, d = dec * D2R, c = Math.cos(d); return [c * Math.cos(a), c * Math.sin(a), Math.sin(d)]; };
export const raDecFromVec = (v) => ({ ra: wrap360(Math.atan2(v[1], v[0]) * R2D), dec: Math.atan2(v[2], Math.hypot(v[0], v[1])) * R2D });

// ---- Vondrak, Capitaine & Wallace (2011) precession ----
const PQPER = [
  [708.15, -5486.751211, -684.66156, 667.66673, -5523.863691], [2309, -17.127623, 2446.28388, -2354.886252, -549.74745],
  [1620, -617.517403, 399.671049, -428.152441, -310.998056], [492.2, 413.44294, -356.652376, 376.202861, 421.535876],
  [1183, 78.614193, -186.387003, 184.778874, -36.776172], [622, -180.732815, -316.80007, 335.321713, -145.278396],
  [882, -87.676083, 198.296701, -185.138669, -34.74445], [547, 46.140315, 101.135679, -120.97283, 22.885731],
];
const PQPOL = [[5851.607687, -0.1189, -0.00028913, 1.01e-7], [-1600.8863, 1.1689818, -2e-7, -4.37e-7]];
const XYPER = [
  [256.75, -819.940624, 75004.344875, 81491.287984, 1558.515853], [708.15, -8444.676815, 624.033993, 787.163481, 7774.939698],
  [274.2, 2600.009459, 1251.136893, 1251.296102, -2219.534038], [241.45, 2755.17563, -1102.212834, -1257.950837, -2523.969396],
  [2309, -167.659835, -2660.66498, -2966.79973, 247.850422], [492.2, 871.855056, 699.291817, 639.744522, -846.485643],
  [396.1, 44.769698, 153.16722, 131.600209, -1393.124055], [288.9, -512.313065, -950.865637, -445.040117, 368.526116],
  [231.1, -819.415595, 499.754645, 584.522874, 749.045012], [1610, -538.071099, -145.18821, -89.756563, 444.704518],
  [620, -189.793622, 558.116553, 524.42963, 235.934465], [157.87, -402.922932, -23.923029, -13.549067, 374.049623],
  [220.3, 179.516345, -165.405086, -210.157124, -171.33018], [1200, -9.814756, 9.344131, -44.919798, -22.899655],
];
const XYPOL = [[5453.282155, 0.4252841, -0.00037173, -1.52e-7], [-73750.93035, -0.7675452, -0.00018725, 2.31e-7]];
function series(epj, per, pol) {
  const t = (epj - 2000) / 100, w = TAU * t; let a = 0, b = 0;
  for (const p of per) { const ang = w / p[0], s = Math.sin(ang), c = Math.cos(ang); a += c * p[1] + s * p[3]; b += c * p[2] + s * p[4]; }
  for (let i = 0, tt = 1; i < 4; i++, tt *= t) { a += pol[0][i] * tt; b += pol[1][i] * tt; }
  return [a * AS2R, b * AS2R];
}
export const eclipticPole = (epj) => { const [p, q] = series(epj, PQPER, PQPOL), w = Math.sqrt(Math.max(0, 1 - p * p - q * q)); return [p, -q * C_EPS0 - w * S_EPS0, -q * S_EPS0 + w * C_EPS0]; };
export const equatorPole = (epj) => { const [x, y] = series(epj, XYPER, XYPOL); return [x, y, Math.sqrt(Math.max(0, 1 - x * x - y * y))]; };
const biasRow = (r) => [r[0] - r[1] * FB_DR + r[2] * FB_DX, r[0] * FB_DR + r[1] + r[2] * FB_DE, -r[0] * FB_DX - r[1] * FB_DE + r[2]];
export const ltp = (epj) => { const peqr = equatorPole(epj), eqx = unit(cross(peqr, eclipticPole(epj))); return [eqx, cross(peqr, eqx), peqr]; };
export const ltpb = (epj) => ltp(epj).map(biasRow);
export const poleOfDate = (epj) => biasRow(equatorPole(epj));

// ---- Earth rotation & CIO locator s ----
export const earthRotationAngle = (jdUt1) => ((TAU * ((((jdUt1 % 1) + 1) % 1) + 0.779057273264 + 0.00273781191135448 * (jdUt1 - JD2000)) % TAU) + TAU) % TAU;
const S_T0 = -20500, S_T1 = 20500, S_H = 5, S_J2000 = 94e-6 * AS2R;
let sTab = null;
const sRate = (t) => { const h = 1e-3, a = poleOfDate(t), b = poleOfDate(t + h), c = poleOfDate(t - h); return -(a[0] * (b[1] - c[1]) - a[1] * (b[0] - c[0])) / (2 * h * (1 + a[2])); };
function buildSTable() {
  const n = Math.round((S_T1 - S_T0) / S_H), k0 = Math.round((2000 - S_T0) / S_H), tab = new Float64Array(n + 1), r0 = sRate(2000);
  tab[k0] = S_J2000;
  for (let k = k0, prev = r0; k < n; k++) { const t0 = S_T0 + k * S_H, r1 = sRate(t0 + S_H); tab[k + 1] = tab[k] + S_H / 6 * (prev + 4 * sRate(t0 + S_H / 2) + r1); prev = r1; }
  for (let k = k0, prev = r0; k > 0; k--) { const t0 = S_T0 + (k - 1) * S_H, r1 = sRate(t0); tab[k - 1] = tab[k] - S_H / 6 * (r1 + 4 * sRate(t0 + S_H / 2) + prev); prev = r1; }
  return tab;
}
export function cioLocator(epj) {
  if (!sTab) sTab = buildSTable();
  const x = (Math.min(S_T1, Math.max(S_T0, epj)) - S_T0) / S_H, k = Math.min(sTab.length - 2, Math.floor(x));
  return sTab[k] + (sTab[k + 1] - sTab[k]) * (x - k);
}
export function equationOfOrigins(r, s) {
  const x = r[2][0], ax = x / (1 + r[2][2]), xs = 1 - ax * x, ys = -ax * r[2][1], zs = -x;
  const p = r[0][0] * xs + r[0][1] * ys + r[0][2] * zs, q = r[1][0] * xs + r[1][1] * ys + r[1][2] * zs;
  return p || q ? s - Math.atan2(q, p) : s;
}
export function skyState(jdUt, lon) { const jdTt = ttFromUt(jdUt), epj = jyear(jdTt), prec = ltpb(epj); return { epj, jdTt, prec, theta: earthRotationAngle(jdUt) - equationOfOrigins(prec, cioLocator(epj)) + lon * D2R }; }
export function horizonMatrix(prec, theta, lat) { const c = Math.cos(theta), s = Math.sin(theta), p = lat * D2R, sp = Math.sin(p), cp = Math.cos(p); return mxm([[-sp, 0, cp], [0, 1, 0], [cp, 0, sp]], mxm([[c, s, 0], [-s, c, 0], [0, 0, 1]], prec)); }
export const vecFromAltAz = vecFromRaDec;
export const altAzFromVec = (v) => ({ az: wrap360(Math.atan2(v[1], v[0]) * R2D), alt: Math.asin(Math.max(-1, Math.min(1, v[2]))) * R2D });
export function positionAngle(c, z) { const { ra, dec } = raDecFromVec(c), a = ra * D2R, d = dec * D2R; return Math.atan2(dot(z, [-Math.sin(a), Math.cos(a), 0]), dot(z, [-Math.sin(d) * Math.cos(a), -Math.sin(d) * Math.sin(a), Math.cos(d)])) * R2D; }
export const angleBetween = (a, b) => { const c = cross(a, b); return Math.atan2(Math.hypot(c[0], c[1], c[2]), dot(a, b)) * R2D; };
