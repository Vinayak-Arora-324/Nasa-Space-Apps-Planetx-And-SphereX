// Stellar physics: blackbody RGB, Teff/L/R/limb darkening, granulation, and starModel. Pure.
import { fmtQuantity } from './scene3d-format.js';

export const AU_PER_PC = 206264.806, RSUN_AU = 0.00465047, REARTH_AU = 4.2635e-5, RJUP_AU = 4.7789e-4, TEFF_SUN = 5772, MBOL_SUN = 4.74;
export const TIERS = ['measured', 'catalogue', 'inferred', 'illustrative'];
export const TIER_INFO = {
  measured: { glyph: '●', label: 'Measured' },
  catalogue: { glyph: '◐', label: 'Catalogue model' },
  inferred: { glyph: '○', label: 'Inferred here' },
  illustrative: { glyph: '◌', label: 'Illustrative' },
};

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const lobe = (l, mu, s1, s2) => { const t = (l - mu) / (l < mu ? s1 : s2); return Math.exp(-0.5 * t * t); };
const cmfX = (l) => 1.056 * lobe(l, 599.8, 37.9, 31) + 0.362 * lobe(l, 442, 16, 26.7) - 0.065 * lobe(l, 501.1, 20.4, 26.2);
const cmfY = (l) => 0.821 * lobe(l, 568.8, 46.9, 40.5) + 0.286 * lobe(l, 530.9, 16.3, 31.1);
const cmfZ = (l) => 1.217 * lobe(l, 437, 11.8, 36) + 0.681 * lobe(l, 459, 26, 13.8);

function planckRgb(T) {
  let X = 0, Y = 0, Z = 0;
  for (let l = 360; l <= 830; l += 5) {
    const B = 1 / (Math.pow(l, 5) * (Math.expm1(1.4388e7 / (l * T)) || 1e-300));
    X += B * cmfX(l); Y += B * cmfY(l); Z += B * cmfZ(l);
  }
  const r = Math.max(3.2406 * X - 1.5372 * Y - 0.4986 * Z, 0);
  const g = Math.max(-0.9689 * X + 1.8758 * Y + 0.0415 * Z, 0);
  const b = Math.max(0.0557 * X - 0.2040 * Y + 1.0570 * Z, 0);
  const m = Math.max(r, g, b) || 1;
  return [r / m, g / m, b / m];
}

const TABLE_N = 64, T_LO = 1000, T_HI = 40000;
let rgbTable = null;
export function teffToRgb(teffK) {
  if (!rgbTable) rgbTable = Array.from({ length: TABLE_N }, (_, i) => planckRgb(T_LO * Math.pow(T_HI / T_LO, i / (TABLE_N - 1))));
  const T = clamp(fin(teffK) ? teffK : TEFF_SUN, T_LO, T_HI);
  const f = Math.log(T / T_LO) / Math.log(T_HI / T_LO) * (TABLE_N - 1), i = Math.min(TABLE_N - 2, Math.floor(f)), t = f - i;
  const a = rgbTable[i], b = rgbTable[i + 1], o = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const m = Math.max(o[0], o[1], o[2]) || 1;
  return [o[0] / m, o[1] / m, o[2] / m];
}

export const DWARF_TAB = [[-0.6, 40000], [-0.45, 30000], [-0.3, 16000], [-0.1, 11000], [0, 9700], [0.2, 8100], [0.38, 7220],
  [0.55, 6510], [0.74, 5920], [0.82, 5772], [0.98, 5280], [1.15, 4800], [1.4, 4400], [1.84, 3850], [2.2, 3550], [2.9, 3200], [3.8, 2850], [4.5, 2500]];
const GIANT_TAB = [[0.8, 5300], [1, 4900], [1.2, 4600], [1.6, 4100], [2, 3800], [3, 3400], [4.5, 3000]];

export function interp(tab, x) {
  if (x <= tab[0][0]) return tab[0][1];
  for (let i = 1; i < tab.length; i++) if (x <= tab[i][0]) { const [x0, y0] = tab[i - 1], [x1, y1] = tab[i]; return y0 + (y1 - y0) * (x - x0) / (x1 - x0); }
  return tab[tab.length - 1][1];
}
export const teffFromBpRp = (bpRp, { giant = false } = {}) => (!fin(bpRp) ? TEFF_SUN : clamp(interp(giant ? GIANT_TAB : DWARF_TAB, bpRp), 2500, 40000));

const BC_COOL = [1.749, 1.977e-3, 3.737e-7, -8.966e-11, -4.183e-14];
const BC_WARM = [6.0e-2, 6.731e-5, -6.647e-8, 2.859e-11, -7.197e-15];
export function bcG(teffK) {
  const T = clamp(fin(teffK) ? teffK : TEFF_SUN, 4000, 8000), c = T < 5500 ? BC_COOL : BC_WARM, d = T - TEFF_SUN;
  return c[0] + d * (c[1] + d * (c[2] + d * (c[3] + d * c[4])));
}
export const lumFromAbsG = (absG, teffK) => Math.pow(10, -0.4 * (absG + bcG(teffK) - MBOL_SUN));
export const radiusFromLumTeff = (L, teffK) => Math.sqrt(L) * Math.pow(TEFF_SUN / teffK, 2);

const LIMB_PTS = [[Math.log(3500), 0.75], [Math.log(5772), 0.6], [Math.log(12000), 0.3]];
export function limbDarkeningU(teffK) {
  const x = Math.log(clamp(fin(teffK) ? teffK : TEFF_SUN, 3500, 12000));
  const [a, b] = x <= LIMB_PTS[1][0] ? [LIMB_PTS[0], LIMB_PTS[1]] : [LIMB_PTS[1], LIMB_PTS[2]];
  const t = (x - a[0]) / (b[0] - a[0]);
  return a[1] + (b[1] - a[1]) * t * t * (3 - 2 * t);
}

export function granulation(md) {
  const T = fin(md?.teff?.v) ? md.teff.v : TEFF_SUN, R = fin(md?.radiusRsun?.v) ? md.radiusRsun.v : 1, L = fin(md?.lumLsun?.v) ? md.lumLsun.v : 1;
  const M = clamp(fin(md?.massMsun?.v) ? md.massMsun.v : Math.pow(Math.max(L, 1e-4), 1 / 3.5) * (md?.isGiant ? 0.5 : 1), 0.08, 60);
  const t = clamp((7400 - T) / 1400, 0, 1);
  return { size: clamp(1.7e-3 * Math.pow((T / TEFF_SUN) * R / M, 1.5), 2e-4, 0.3), contrast: 0.02 + 0.14 * t * t * (3 - 2 * t), spots: !md?.isWhiteDwarf && T < 6600 };
}

const pick = (V) => (V && fin(V.v) ? { v: V.v, lo: V.lo, hi: V.hi, src: V.src, tier: V.tier || 'catalogue' } : null);
const inferred = (v, src) => ({ v, src, tier: 'inferred' });

export function starModel(input = {}) {
  const sys = input.system, vals = sys?.values || {}, notes = Array.isArray(sys?.notes) ? sys.notes.slice() : [], out = { notes };
  const bpRpV = pick(vals.bp_rp), bpRp = fin(input.bpRp) ? input.bpRp : bpRpV ? bpRpV.v : null;
  const gV = pick(vals.g_mag), distV = pick(vals.dist_pc);
  const distPc = distV ? distV.v : fin(input.distPc) ? input.distPc : null;
  let absG = fin(input.absG) ? input.absG : null;
  if (absG === null && gV && distPc > 0) absG = gV.v - 5 * Math.log10(distPc) + 5;

  if (input.kind === 'sun') {
    const T = { v: TEFF_SUN, src: 'IAU 2015 nominal solar values', tier: 'measured' };
    return { teff: T, radiusRsun: { ...T, v: 1 }, lumLsun: { ...T, v: 1 }, massMsun: { ...T, v: 1 },
      ageGyr: { v: 4.57, src: 'meteoritic dating', tier: 'measured' }, spectralType: { v: 'G2V', src: 'standard', tier: 'measured' },
      distPc: 0, rgb: teffToRgb(TEFF_SUN), limbU: limbDarkeningU(TEFF_SUN), radiusAu: RSUN_AU, isWhiteDwarf: false, isGiant: false, notes };
  }

  const wdProb = fin(vals.wd_prob?.v) ? vals.wd_prob.v : null;
  const isWhiteDwarf = (wdProb !== null && wdProb > 0.5) || (absG !== null && bpRp !== null && absG > 10 && bpRp < 0.6);
  const colourGiant = absG !== null && bpRp !== null && absG < 2 && bpRp > 0.8;

  let teff = pick(vals.teff_k);
  if (!teff) {
    if (bpRp !== null) teff = inferred(teffFromBpRp(bpRp, { giant: colourGiant }), 'from BP−RP colour');
    else { teff = inferred(TEFF_SUN, 'assumed Sun-like (no colour available)'); notes.push('No colour or temperature available: showing a Sun-like star.'); }
  }
  const T = teff.v;

  let radius = pick(vals.radius_rsun), lum = pick(vals.lum_lsun);
  const sb = () => inferred(radius.v * radius.v * Math.pow(T / TEFF_SUN, 4), 'from R and Teff (Stefan–Boltzmann)');
  if (!lum) {
    if (radius && teff.tier !== 'inferred') lum = sb();
    else if (absG !== null) lum = inferred(lumFromAbsG(absG, T), 'from absolute G + bolometric correction');
    else if (radius) lum = sb();
  }
  if (!radius) {
    radius = isWhiteDwarf ? inferred(0.012, 'typical white-dwarf radius')
      : lum ? inferred(radiusFromLumTeff(lum.v, T), 'from L and Teff (Stefan–Boltzmann)')
      : inferred(1, 'assumed Sun-like');
  }
  if (!lum) lum = sb();
  if (isWhiteDwarf && radius.tier === 'inferred') notes.push('Flagged as a white dwarf; radius is a typical value.');
  if (absG !== null && (T < 4000 || T > 8000) && lum.tier === 'inferred' && /bolometric/.test(lum.src)) {
    notes.push('Luminosity uses a bolometric correction outside its calibrated 4000–8000 K range; treat as rough.');
  }

  out.teff = teff; out.radiusRsun = radius; out.lumLsun = lum;
  const mass = pick(vals.mass_msun), age = pick(vals.age_gyr), st = vals.spectral_type;
  if (mass) out.massMsun = mass;
  if (age) out.ageGyr = age;
  if (st && typeof st.v === 'string') out.spectralType = { v: st.v, src: st.src, tier: st.tier || 'catalogue' };
  if (distPc !== null) {
    out.distPc = distV || (input.kind === 'ctx' ? { v: distPc, src: 'Hipparcos parallax (XHIP)', tier: 'measured' }
      : input.kind === 'gaia' ? { v: distPc, src: 'Bailer-Jones 2021 (geometric)', tier: 'measured' } : inferred(distPc, 'as given'));
  }
  if (gV) out.gMag = gV;
  if (bpRp !== null) {
    out.bpRp = bpRpV && bpRp === bpRpV.v ? bpRpV
      : input.kind === 'ctx' ? inferred(bpRp, 'from Johnson B−V (XHIP)') : { v: bpRp, src: 'Gaia DR3 photometry', tier: 'measured' };
  }
  if (sys?.notUsed && typeof sys.notUsed === 'object') out.notUsed = sys.notUsed;
  out.rgb = teffToRgb(T); out.limbU = limbDarkeningU(T); out.radiusAu = radius.v * RSUN_AU;
  out.isWhiteDwarf = isWhiteDwarf; out.isGiant = colourGiant || (!isWhiteDwarf && radius.v > 5);
  return out;
}

export function fmtValue(V, unit = '', digits = 0) {
  const isObj = V && typeof V === 'object', v = isObj ? V.v : V;
  if (!fin(v)) return '—';
  if (isObj && fin(V.lo) && fin(V.hi) && !(V.lo === v && V.hi === v)) return fmtQuantity(V, unit);
  return v.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits }) + (unit ? ' ' + unit : '');
}
