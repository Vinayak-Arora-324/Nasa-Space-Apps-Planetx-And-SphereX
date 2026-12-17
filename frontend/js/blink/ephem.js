// Sun, Moon and planets from 13,201 BCE to 15,000 CE: Simon et al. (1994) / ERFA eraPlan94 planets and
// Meeus (1998 ch. 47) / ERFA eraMoon98 Moon carried to ICRS via Vondrak (2011) poles. DE441 envelopes in ephem-envelope.js.
//
// Tables and algorithms transcribed from ERFA 2.0 (src/plan94.c, src/moon98.c):
//   Copyright (C) 2013-2023, NumFOCUS Foundation. Derived, with permission, from the SOFA library.
//   Redistribution and use in source and binary forms, with or without modification, are permitted provided
//   that the following conditions are met: (1) redistributions of source code must retain the above copyright
//   notice, this list of conditions and the following disclaimer; (2) redistributions in binary form must
//   reproduce the above copyright notice, this list of conditions and the following disclaimer in the
//   documentation and/or other materials provided with the distribution; (3) neither the name of the Standards
//   Of Fundamental Astronomy Board, the International Astronomical Union nor the names of its contributors may
//   be used to endorse or promote products derived from this software without specific prior written
//   permission. THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR
//   IMPLIED WARRANTIES ARE DISCLAIMED (full text: https://github.com/liberfa/erfa/blob/master/LICENSE).
import { D2R, R2D, JD2000, jyear, dot, cross, unit, eclipticPole, equatorPole } from './skytime.js';
import { ENVELOPE } from './ephem-envelope.js';

const AS2R = D2R / 3600, TAU = 2 * Math.PI, AU_KM = 149597870.7, AU_M = AU_KM * 1000;
const MOON_MEAN_DIST_M = 385000560, MOON_RADIUS_KM = 1737.4, LIGHT_DAY_PER_AU = 0.0057755183, EARTH_R_AU = 6378.137 / AU_KM;
const SINEPS = 0.3977771559319137, COSEPS = 0.9174820620691818;
export const GK = 0.01720209895, EMRAT = 81.30056822149722, EARTH_ORBIT_NP = 3;
export const MOON_MEAN_DIAMETER_DEG = 2 * Math.asin(MOON_RADIUS_KM / (MOON_MEAN_DIST_M / 1000)) * R2D;
export const PLANET_IDS = { 'ss:mercury': 1, 'ss:venus': 2, 'ss:mars': 4, 'ss:jupiter': 5, 'ss:saturn': 6, 'ss:uranus': 7, 'ss:neptune': 8 };
export const PLANETS = [
  { id: 'mercury', name: 'Mercury', np: 1, rgb: [222, 214, 200] }, { id: 'venus', name: 'Venus', np: 2, rgb: [255, 246, 222] },
  { id: 'mars', name: 'Mars', np: 4, rgb: [255, 150, 105] }, { id: 'jupiter', name: 'Jupiter', np: 5, rgb: [255, 232, 196] },
  { id: 'saturn', name: 'Saturn', np: 6, rgb: [240, 216, 160] }, { id: 'uranus', name: 'Uranus', np: 7, rgb: [190, 232, 236] },
];
const BODY_NP = { mercury: 1, venus: 2, mars: 4, jupiter: 5, saturn: 6, uranus: 7, neptune: 8 };
const norm = (a) => Math.hypot(a[0], a[1], a[2]), sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const anpm = (a) => { let w = a % TAU; return Math.abs(w) >= Math.PI ? w - Math.sign(a) * TAU : w; };
const angle = (a, b) => Math.atan2(norm(cross(a, b)), dot(a, b)) * R2D;

// ---- eraPlan94 tables ----
const P_A = [[0.3870983098, 0, 0], [0.72332982, 0, 0], [1.0000010178, 0, 0], [1.5236793419, 3e-10, 0], [5.2026032092, 1.9132e-6, -3.9e-9], [9.5549091915, -2.13896e-5, 4.44e-8], [19.2184460618, -3.716e-7, 9.79e-8], [30.1103868694, -1.6635e-6, 6.86e-8]];
const P_DLM = [[252.25090552, 5381016286.88982, -1.92789], [181.97980085, 2106641364.33548, 0.59381], [100.46645683, 1295977422.83429, -2.04411], [355.43299958, 689050774.93988, 0.94264], [34.35151874, 109256603.77991, -30.60378], [50.0774443, 43996098.55732, 75.61614], [314.05500511, 15424811.93933, -1.75083], [304.34866548, 7865503.20744, 0.21103]];
const P_E = [[0.2056317526, 0.0002040653, -2.8349e-6], [0.0067719164, -0.0004776521, 9.8127e-6], [0.0167086342, -0.0004203654, -1.26734e-5], [0.0934006477, 0.0009048438, -8.0641e-6], [0.0484979255, 0.0016322542, -4.71366e-5], [0.0555481426, -0.0034664062, -6.43639e-5], [0.0463812221, -0.0002729293, 7.8913e-6], [0.009455747, 6.03263e-5, 0]];
const P_PI = [[77.45611904, 5719.1159, -4.83016], [131.563703, 175.4864, -498.48184], [102.93734808, 11612.3529, 53.27577], [336.06023395, 15980.45908, -62.328], [14.33120687, 7758.75163, 259.95938], [93.05723748, 20395.49439, 190.25952], [173.00529106, 3215.56238, -34.09288], [48.12027554, 1050.71912, 27.39717]];
const P_DINC = [[7.00498625, -214.25629, 0.28977], [3.39466189, -30.84437, -11.67836], [0, 469.97289, -3.35053], [1.84972648, -293.31722, -8.1183], [1.30326698, -71.5589, 11.95297], [2.48887878, 91.85195, -17.66225], [0.77319689, -60.72723, 1.25759], [1.76995259, 8.12333, 0.08135]];
const P_OMEGA = [[48.33089304, -4515.21727, -31.79892], [76.67992019, -10008.48154, -51.32614], [174.87317577, -8679.27034, 15.34191], [49.55809321, -10620.90088, -230.57416], [100.46440702, 6362.03561, 326.52178], [113.66550252, -9240.19942, -66.23743], [74.00595701, 2669.15033, 145.93964], [131.78405702, -221.94322, -0.78728]];
const P_KP = [[69613, 75645, 88306, 59899, 15746, 71087, 142173, 3086, 0], [21863, 32794, 26934, 10931, 26250, 43725, 53867, 28939, 0], [16002, 21863, 32004, 10931, 14529, 16368, 15318, 32794, 0], [6345, 7818, 15636, 7077, 8184, 14163, 1107, 4872, 0], [1760, 1454, 1167, 880, 287, 2640, 19, 2047, 1454], [574, 0, 880, 287, 19, 1760, 1167, 306, 574], [204, 0, 177, 1265, 4, 385, 200, 208, 204], [0, 102, 106, 4, 98, 1367, 487, 204, 0]];
const P_CA = [[4, -13, 11, -9, -9, -3, -1, 4, 0], [-156, 59, -42, 6, 19, -20, -10, -12, 0], [64, -152, 62, -8, 32, -41, 19, -11, 0], [124, 621, -145, 208, 54, -57, 30, 15, 0], [-23437, -2634, 6601, 6259, -1507, -1821, 2620, -2115, -1489], [62911, -119919, 79336, 17814, -24241, 12068, 8306, -4893, 8902], [389061, -262125, -44088, 8387, -22976, -2093, -615, -9720, 6633], [-412235, -157046, -31430, 37817, -9740, -13, -7449, 9644, 0]];
const P_SA = [[-29, -1, 9, 6, -6, 5, 4, 0, 0], [-48, -125, -26, -37, 18, -13, -20, -2, 0], [-150, -46, 68, 54, 14, 24, -28, 22, 0], [-621, 532, -694, -20, 192, -94, 71, -73, 0], [-14614, -19828, -5869, 1881, -4372, -2255, 782, 930, 913], [139737, 0, 24667, 51123, -5102, 7429, -4095, -1976, -9566], [-138081, 0, 37205, -49039, -41901, -33872, -27037, -12474, 18797], [0, 28492, 133236, 69654, 52322, -49577, -26430, -3593, 0]];
const P_KQ = [[3086, 15746, 69613, 59899, 75645, 88306, 12661, 2658, 0, 0], [21863, 32794, 10931, 73, 4387, 26934, 1473, 2157, 0, 0], [10, 16002, 21863, 10931, 1473, 32004, 4387, 73, 0, 0], [10, 6345, 7818, 1107, 15636, 7077, 8184, 532, 10, 0], [19, 1760, 1454, 287, 1167, 880, 574, 2640, 19, 1454], [19, 574, 287, 306, 1760, 12, 31, 38, 19, 574], [4, 204, 177, 8, 31, 200, 1265, 102, 4, 204], [4, 102, 106, 8, 98, 1367, 487, 204, 4, 102]];
const P_CL = [[21, -95, -157, 41, -5, 42, 23, 30, 0, 0], [-160, -313, -235, 60, -74, -76, -27, 34, 0, 0], [-325, -322, -79, 232, -52, 97, 55, -41, 0, 0], [2268, -979, 802, 602, -668, -33, 345, 201, -55, 0], [7610, -4997, -7689, -5841, -2617, 1115, -748, -607, 6074, 354], [-18549, 30125, 20012, -730, 824, 23, 1289, -352, -14767, -2062], [-135245, -14594, 4197, -4030, -5630, -2898, 2540, -306, 2939, 1986], [89948, 2103, 8963, 2695, 3682, 1648, 866, -154, -1963, -283]];
const P_SL = [[-342, 136, -23, 62, 66, -52, -33, 17, 0, 0], [524, -149, -35, 117, 151, 122, -71, -62, 0, 0], [-105, -137, 258, 35, -116, -88, -112, -80, 0, 0], [854, -205, -936, -240, 140, -341, -97, -232, 536, 0], [-56980, 8016, 1012, 1448, -3024, -3710, 318, 503, 3767, 577], [138606, -13478, -4964, 1441, -1319, -1482, 427, 1236, -9167, -1918], [71234, -41116, 5334, -4935, -1848, 66, 434, -1748, 3780, -701], [-47645, 11647, 2166, 3194, 679, 0, -244, -419, -2531, 48]];

function elements94(jd, np, el) {
  const i = np - 1, t = (jd - JD2000) / 365250, dmu = 0.35953620 * t;
  const q2 = (T) => T[i][0] + (T[i][1] + T[i][2] * t) * t, qa = (T) => (3600 * T[i][0] + (T[i][1] + T[i][2] * t) * t) * AS2R;
  let da = q2(P_A), dl = qa(P_DLM);
  for (let k = 0; k < 10; k++) {
    const sc = k < 8 ? 1e-7 : t * 1e-7;
    if (k < 9 && (P_CA[i][k] || P_SA[i][k])) { const a = P_KP[i][k] * dmu; da += (P_CA[i][k] * Math.cos(a) + P_SA[i][k] * Math.sin(a)) * sc; }
    if (P_CL[i][k] || P_SL[i][k]) { const a = P_KQ[i][k] * dmu; dl += (P_CL[i][k] * Math.cos(a) + P_SL[i][k] * Math.sin(a)) * sc; }
  }
  el.a = da; el.e = q2(P_E); el.i = qa(P_DINC); el.node = anpm(qa(P_OMEGA)); el.peri = anpm(qa(P_PI)); el.L = dl % TAU; return el;
}
function kepler94(am, de) {
  let ae = am + de * Math.sin(am), dae = 1;
  for (let k = 0; k < 10 && Math.abs(dae) > 1e-12; k++) ae += (dae = (am - ae + de * Math.sin(ae)) / (1 - de * Math.cos(ae)));
  return ae;
}
function placeWith(a, de, dp, kE, ci2, xp, xq, ae, out, off = 0) {
  const ae2 = ae / 2, at = 2 * Math.atan2(kE * Math.sin(ae2), Math.cos(ae2)), r = a * (1 - de * Math.cos(ae)), tl = at + dp;
  const xsw = Math.sin(tl), xcw = Math.cos(tl), xm2 = 2 * (xp * xcw - xq * xsw), x = r * (xcw - xm2 * xp), y = r * (xsw + xm2 * xq), z = r * (-xm2 * ci2);
  out[off] = x; out[off + 1] = y * COSEPS - z * SINEPS; out[off + 2] = y * SINEPS + z * COSEPS; return out;
}
const EL94 = { a: 0, e: 0, i: 0, node: 0, peri: 0, L: 0 };
function plan94Into(jd, np, out) {
  const el = elements94(jd, np, EL94), si2 = Math.sin(el.i / 2);
  return placeWith(el.a, el.e, el.peri, Math.sqrt((1 + el.e) / (1 - el.e)), Math.cos(el.i / 2), si2 * Math.sin(el.node), si2 * Math.cos(el.node), kepler94(el.L - el.peri, el.e), out);
}
export const plan94 = (jd, np) => plan94Into(jd, np, [0, 0, 0]);
export const planetElements = (jd, np) => elements94(jd, np, { a: 0, e: 0, i: 0, node: 0, peri: 0, L: 0 });
export function planetOrbitPath(jd, np, n = 128, out = new Float64Array(3 * (n + 1))) {
  const el = elements94(jd, np, EL94), si2 = Math.sin(el.i / 2), ci2 = Math.cos(el.i / 2), xp = si2 * Math.sin(el.node), xq = si2 * Math.cos(el.node), kE = Math.sqrt((1 + el.e) / (1 - el.e));
  for (let k = 0; k <= n; k++) placeWith(el.a, el.e, el.peri, kE, ci2, xp, xq, (k === n ? 0 : k) / n * TAU, out, 3 * k);
  return out;
}

// ---- eraMoon98 tables ----
const M_TLR = [
  0, 0, 1, 0, 6.288774, -20905355, 2, 0, -1, 0, 1.274027, -3699111, 2, 0, 0, 0, 0.658314, -2955968, 0, 0, 2, 0, 0.213618, -569925, 0, 1, 0, 0, -0.185116, 48888, 0, 0, 0, 2, -0.114332, -3149,
  2, 0, -2, 0, 0.058793, 246158, 2, -1, -1, 0, 0.057066, -152138, 2, 0, 1, 0, 0.053322, -170733, 2, -1, 0, 0, 0.045758, -204586, 0, 1, -1, 0, -0.040923, -129620, 1, 0, 0, 0, -0.03472, 108743,
  0, 1, 1, 0, -0.030383, 104755, 2, 0, 0, -2, 0.015327, 10321, 0, 0, 1, 2, -0.012528, 0, 0, 0, 1, -2, 0.01098, 79661, 4, 0, -1, 0, 0.010675, -34782, 0, 0, 3, 0, 0.010034, -23210,
  4, 0, -2, 0, 0.008548, -21636, 2, 1, -1, 0, -0.007888, 24208, 2, 1, 0, 0, -0.006766, 30824, 1, 0, -1, 0, -0.005163, -8379, 1, 1, 0, 0, 0.004987, -16675, 2, -1, 1, 0, 0.004036, -12831,
  2, 0, 2, 0, 0.003994, -10445, 4, 0, 0, 0, 0.003861, -11650, 2, 0, -3, 0, 0.003665, 14403, 0, 1, -2, 0, -0.002689, -7003, 2, 0, -1, 2, -0.002602, 0, 2, -1, -2, 0, 0.00239, 10056,
  1, 0, 1, 0, -0.002348, 6322, 2, -2, 0, 0, 0.002236, -9884, 0, 1, 2, 0, -0.00212, 5751, 0, 2, 0, 0, -0.002069, 0, 2, -2, -1, 0, 0.002048, -4950, 2, 0, 1, -2, -0.001773, 4130,
  2, 0, 0, 2, -0.001595, 0, 4, -1, -1, 0, 0.001215, -3958, 0, 0, 2, 2, -0.00111, 0, 3, 0, -1, 0, -0.000892, 3258, 2, 1, 1, 0, -0.00081, 2616, 4, -1, -2, 0, 0.000759, -1897,
  0, 2, -1, 0, -0.000713, -2117, 2, 2, -1, 0, -0.0007, 2354, 2, 1, -2, 0, 0.000691, 0, 2, -1, 0, -2, 0.000596, 0, 4, 0, 1, 0, 0.000549, -1423, 0, 0, 4, 0, 0.000537, -1117,
  4, -1, 0, 0, 0.00052, -1571, 1, 0, -2, 0, -0.000487, -1739, 2, 1, 0, -2, -0.000399, 0, 0, 0, 2, -2, -0.000381, -4421, 1, 1, 1, 0, 0.000351, 0, 3, 0, -2, 0, -0.00034, 0,
  4, 0, -3, 0, 0.00033, 0, 2, -1, 2, 0, 0.000327, 0, 0, 2, 1, 0, -0.000323, 1165, 1, 1, -1, 0, 0.000299, 0, 2, 0, 3, 0, 0.000294, 0, 2, 0, -1, -2, 0, 8752,
];
const M_TB = [
  0, 0, 0, 1, 5.128122, 0, 0, 1, 1, 0.280602, 0, 0, 1, -1, 0.277693, 2, 0, 0, -1, 0.173237, 2, 0, -1, 1, 0.055413, 2, 0, -1, -1, 0.046271, 2, 0, 0, 1, 0.032573, 0, 0, 2, 1, 0.017198, 2, 0, 1, -1, 0.009266, 0, 0, 2, -1, 0.008822,
  2, -1, 0, -1, 0.008216, 2, 0, -2, -1, 0.004324, 2, 0, 1, 1, 0.0042, 2, 1, 0, -1, -0.003359, 2, -1, -1, 1, 0.002463, 2, -1, 0, 1, 0.002211, 2, -1, -1, -1, 0.002065, 0, 1, -1, -1, -0.00187, 4, 0, -1, -1, 0.001828, 0, 1, 0, 1, -0.001794,
  0, 0, 0, 3, -0.001749, 0, 1, -1, 1, -0.001565, 1, 0, 0, 1, -0.001491, 0, 1, 1, 1, -0.001475, 0, 1, 1, -1, -0.00141, 0, 1, 0, -1, -0.001344, 1, 0, 0, -1, -0.001335, 0, 0, 3, 1, 0.001107, 4, 0, 0, -1, 0.001021, 4, 0, -1, 1, 0.000833,
  0, 0, 1, -3, 0.000777, 4, 0, -2, 1, 0.000671, 2, 0, 0, -3, 0.000607, 2, 0, 2, -1, 0.000596, 2, -1, 1, -1, 0.000491, 2, 0, -2, 1, -0.000451, 0, 0, 3, -1, 0.000439, 2, 0, 2, 1, 0.000422, 2, 0, -3, -1, 0.000421, 2, 1, -1, 1, -0.000366,
  2, 1, 0, 1, -0.000351, 4, 0, 0, 1, 0.000331, 2, -1, 1, 1, 0.000315, 2, -2, 0, -1, 0.000302, 0, 0, 1, 3, -0.000283, 2, 1, 1, -1, -0.000229, 1, 1, 0, -1, 0.000223, 1, 1, 0, 1, 0.000223, 0, 1, -2, -1, -0.00022, 2, 1, -1, -1, -0.00022,
  1, 0, 1, 1, -0.000185, 2, -1, -2, -1, 0.000181, 0, 1, 2, 1, -0.000177, 4, 0, -2, -1, 0.000176, 4, -1, -1, -1, 0.000166, 1, 0, 1, -1, -0.000164, 4, 0, 1, -1, 0.000132, 1, 0, -1, -1, -0.000119, 4, -1, 0, -1, 0.000115, 2, -2, 0, 1, 0.000107,
];
const poly4 = (c, t) => c[0] + (c[1] + (c[2] + (c[3] + c[4] * t) * t) * t) * t;
const ELP = [218.31665436, 481267.88123421, -0.0015786, 1 / 538841, -1 / 65194000], DEL = [297.8501921, 445267.1114034, -0.0018819, 1 / 545868, 1 / 113065000];
const EM = [357.5291092, 35999.0502909, -0.0001536, 1 / 24490000, 0], EMP = [134.9633964, 477198.8675055, 0.0087414, 1 / 69699, -1 / 14712000], FF = [93.272095, 483202.0175233, -0.0036539, 1 / 3526000, 1 / 863310000];

export const moonEcliptic = (jd) => moonEclipticInto(jd, { lon: 0, lat: 0, r: 0 });
function moonEclipticInto(jd, o) {
  const t = (jd - JD2000) / 36525, elp = D2R * (poly4(ELP, t) % 360), d = D2R * (poly4(DEL, t) % 360), em = D2R * (poly4(EM, t) % 360), emp = D2R * (poly4(EMP, t) % 360), f = D2R * (poly4(FF, t) % 360);
  const a1 = D2R * (119.75 + 131.849 * t), a2 = D2R * (53.09 + 479264.29 * t), a3 = D2R * (313.45 + 481266.484 * t), e = 1 + (-0.002516 - 0.0000074 * t) * t, esq = e * e;
  let vel = 0.003958 * Math.sin(a1) + 0.001962 * Math.sin(elp - f) + 0.000318 * Math.sin(a2), vr = 0;
  let vb = -0.002235 * Math.sin(elp) + 0.000382 * Math.sin(a3) + 0.000175 * (Math.sin(a1 - f) + Math.sin(a1 + f)) + 0.000127 * Math.sin(elp - emp) - 0.000115 * Math.sin(elp + emp);
  const ef = (m) => (m === 1 || m === -1 ? e : m === 2 || m === -2 ? esq : 1);
  for (let k = M_TLR.length - 6; k >= 0; k -= 6) { const arg = M_TLR[k] * d + M_TLR[k + 1] * em + M_TLR[k + 2] * emp + M_TLR[k + 3] * f, en = ef(M_TLR[k + 1]); if (M_TLR[k + 4]) vel += M_TLR[k + 4] * Math.sin(arg) * en; if (M_TLR[k + 5]) vr += M_TLR[k + 5] * Math.cos(arg) * en; }
  for (let k = M_TB.length - 5; k >= 0; k -= 5) vb += M_TB[k + 4] * Math.sin(M_TB[k] * d + M_TB[k + 1] * em + M_TB[k + 2] * emp + M_TB[k + 3] * f) * ef(M_TB[k + 1]);
  o.lon = elp + D2R * vel; o.lat = vb * D2R; o.r = (vr + MOON_MEAN_DIST_M) / AU_M; return o;
}

// ---- frames & wanderers ----
export const eclipticBasis = (epj) => { const k = eclipticPole(epj), x = unit(cross(equatorPole(epj), k)); return [x, cross(k, x), k]; };
export const eclipticLongitude = (v, b) => (((Math.atan2(dot(v, b[1]), dot(v, b[0])) * R2D) % 360) + 360) % 360;
export function planetMag(np, r, d, i) {
  const k = 5 * Math.log10(r * d);
  return np === 1 ? -0.42 + k + 0.038 * i - 0.000273 * i * i + 2e-6 * i ** 3 : np === 2 ? -4.4 + k + 0.0009 * i + 0.000239 * i * i - 6.5e-7 * i ** 3 : np === 4 ? -1.52 + k + 0.016 * i : np === 5 ? -9.4 + k + 0.005 * i : (np === 6 ? -8.88 : np === 7 ? -7.19 : -6.87) + k;
}

const MOON_SCR = { lon: 0, lat: 0, r: 0 }, EMB_SCR = [0, 0, 0], MOON_VEC = [0, 0, 0];
let basisJd = NaN, basisCache = null;
function moonGeocentricInto(jd, out, basis) {
  const B = basis || (jd === basisJd ? basisCache : (basisJd = jd, basisCache = eclipticBasis(jyear(jd))));
  const m = moonEclipticInto(jd, MOON_SCR), cb = Math.cos(m.lat), lx = cb * Math.cos(m.lon), ly = cb * Math.sin(m.lon), lz = Math.sin(m.lat);
  for (let j = 0; j < 3; j++) out[j] = m.r * (lx * B[0][j] + ly * B[1][j] + lz * B[2][j]);
  return out;
}
export const moonGeocentric = (jd, basis) => moonGeocentricInto(jd, [0, 0, 0], basis);
export function moonTopocentric(moonP, sunP, zenith) {
  const p = [moonP[0] - zenith[0] * EARTH_R_AU, moonP[1] - zenith[1] * EARTH_R_AU, moonP[2] - zenith[2] * EARTH_R_AU], r = norm(p), i = angle(sub(sunP, p), [-p[0], -p[1], -p[2]]);
  return { v: unit(p), r, phase: i, k: (1 + Math.cos(i * D2R)) / 2, radius: Math.asin(MOON_RADIUS_KM / (r * AU_KM)) * R2D };
}
export function bodyHeliocentric(jd, body, out) {
  if (body === 'earth' || body === 'moon') {
    plan94Into(jd, 3, EMB_SCR); moonGeocentricInto(jd, MOON_VEC);
    for (let j = 0; j < 3; j++) { const e = EMB_SCR[j] - MOON_VEC[j] / (1 + EMRAT); out[j] = body === 'earth' ? e : e + MOON_VEC[j]; }
    return out;
  }
  const np = BODY_NP[body]; if (!np) throw new Error(`unknown body ${body}`);
  return plan94Into(jd, np, out);
}
export function solarSystem(jd) {
  const epj = jyear(jd), earth = bodyHeliocentric(jd, 'earth', [0, 0, 0]), sunP = [-earth[0], -earth[1], -earth[2]], moonP = MOON_VEC.slice();
  const planets = PLANETS.map((pl) => {
    let h = plan94(jd, pl.np), g = sub(h, earth); h = plan94(jd - norm(g) * LIGHT_DAY_PER_AU, pl.np); g = sub(h, earth);
    return { ...pl, p: g, v: unit(g), mag: planetMag(pl.np, norm(h), norm(g), angle([-h[0], -h[1], -h[2]], [-g[0], -g[1], -g[2]])) };
  });
  return { epj, sun: { p: sunP, v: unit(sunP), lon: eclipticLongitude(sunP, basisCache) }, moon: { p: moonP, v: unit(moonP), r: norm(moonP) }, planets };
}
export function heliocentric(jd) {
  const planets = {}, earth = bodyHeliocentric(jd, 'earth', [0, 0, 0]);
  for (const b of Object.keys(BODY_NP)) planets[b] = bodyHeliocentric(jd, b, [0, 0, 0]);
  return { earth, moon: [earth[0] + MOON_VEC[0], earth[1] + MOON_VEC[1], earth[2] + MOON_VEC[2]], planets };
}

const ENVELOPE_SOURCE = { horizons: 'JPL DE441 (Horizons)', kernel: 'JPL DE441 (kernel)', both: 'JPL DE441 (Horizons and kernel)' };
export function ephemValidity(jd, body) {
  const { span, bins, binYears, geoDeg, helioKm, sources, checked } = ENVELOPE, ok = jd >= span.lo && jd <= span.hi;
  const out = { ok, lo: span.lo, hi: span.hi, bin: null, errDeg: null, errKm: null, checked, source: null };
  if (!ok) return out;
  const i = Math.min(bins.length - 1, Math.max(0, Math.floor((jyear(jd) - bins[0][0]) / binYears)));
  return Object.assign(out, { bin: bins[i].slice(), errDeg: geoDeg[body]?.[i] ?? null, errKm: helioKm[body]?.[i] ?? null, source: ENVELOPE_SOURCE[sources[i]] });
}
