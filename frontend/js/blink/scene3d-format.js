// Card & HUD number, distance, speed, date, and span formatting. Pure, DOM-free.
import { fmtTimesC, C_PC_PER_S } from './scene3d-nav.js';
import { clockText } from './skyclock.js';

export const SCI_HI = 1e5, SCI_LO = 1e-3;
const AU_PER_PC = 206264.80624709636, LY_PER_PC = 3.2615638, MJD0 = 2400000.5;
const fin = (x) => typeof x === 'number' && Number.isFinite(x);

export const fmtNum = (v, sig = 3) => (fin(v) ? v.toLocaleString('en-US', { maximumSignificantDigits: sig }) : 'n/a');
const SUP = { '-': '⁻', 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹' };
export const superscript = (n) => String(n).split('').map((c) => SUP[c] || c).join('');

const roundTo = (x, p) => (p >= 0 ? Math.round(x / 10 ** p) * 10 ** p : Math.round(x * 10 ** -p) / 10 ** -p);
const fixed = (x, p) => { const d = Math.max(0, -p), r = roundTo(x, p); return (Object.is(r, -0) ? 0 : r).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }); };
const withUnit = (s, u) => (!u ? s : u === '°' ? `${s}°` : `${s} ${u}`);
const errAt = (e, p) => (e > 0 ? Math.max(roundTo(e, p), 10 ** p) : 0);

export function roundUncertainty(e) {
  let n = Math.floor(Math.log10(e)), lead = Math.round(e / 10 ** (n - 2));
  if (lead >= 1000) { n += 1; lead = 100; }
  if (lead > 949) return { place: n, e: 10 ** (n + 1) };
  const place = lead <= 354 ? n - 1 : n;
  return { place, e: roundTo(e, place) };
}

function oldInterval(v, lo, hi, unit, sig) {
  for (let d = sig; d <= 5; d++) if (fmtNum(lo, d) !== fmtNum(hi, d)) return `${withUnit(fmtNum(v, d), unit)} (${fmtNum(lo, d)}–${fmtNum(hi, d)})`;
  return withUnit(fmtNum(v, sig), unit);
}

export function fmtQuantity(q, unit = '', { sig = 3, scale = 1 } = {}) {
  const isObj = q && typeof q === 'object', raw = isObj ? q.v : q;
  if (typeof raw === 'string') return withUnit(raw.trim(), unit);
  if (!fin(raw)) return withUnit('n/a', unit);
  const v = raw * scale, lo = isObj && fin(q.lo) ? q.lo * scale : null, hi = isObj && fin(q.hi) ? q.hi * scale : null;
  if (lo === null || hi === null) return withUnit(fmtNum(v, sig), unit);
  const [a, b] = lo <= hi ? [lo, hi] : [hi, lo], eLo = v - a, eHi = b - v;
  if (eLo < 0 || eHi < 0) return oldInterval(v, a, b, unit, sig);
  if (eLo === 0 && eHi === 0) return withUnit(fmtNum(v, sig), unit);
  const av = Math.abs(v), sci = av >= SCI_HI || (av > 0 && av < SCI_LO);
  const k = sci ? Math.floor(Math.log10(av)) : 0, s = 10 ** k;
  const { place } = roundUncertainty(Math.max(eLo, eHi) / s);
  const fLo = fixed(errAt(eLo / s, place), place), fHi = fixed(errAt(eHi / s, place), place);
  const body = `${fixed(v / s, place)} ${fLo === fHi ? `± ${fHi}` : `+${fHi}/−${fLo}`}`;
  return withUnit(sci ? `${body} × 10${superscript(k)}` : body, unit);
}

const lyText = (pc) => {
  const ly = pc * LY_PER_PC;
  if (ly < 9.995e5) return `${fmtNum(ly)} ly`;
  return ly < 9.995e8 ? `${Number(ly / 1e6).toPrecision(3)} million ly` : `${Number(ly / 1e9).toPrecision(3)} billion ly`;
};
const pcScaled = (v, suffix = '') => (v < 0.02 ? `${fmtNum(v * AU_PER_PC)} AU${suffix}` : v < 999.5 ? `${fmtNum(v)} pc${suffix}` : v < 999.5e3 ? `${fmtNum(v / 1e3)} kpc${suffix}` : `${fmtNum(v / 1e6)} Mpc${suffix}`);

export function fmtDistPc(pc) {
  if (!fin(pc) || pc < 0) return 'n/a';
  return pc < 0.02 ? pcScaled(pc) : `${pcScaled(pc)} · ${lyText(pc)}`;
}

export function fmtSpeedPc(pcPerS) {
  if (!fin(pcPerS) || pcPerS < 0) return 'n/a';
  if (pcPerS === 0) return '0';
  const c = fmtTimesC(pcPerS / C_PC_PER_S);
  return `${pcScaled(pcPerS, '/s')}${c ? ` · ≈ ${c}` : ''}`;
}

export function fmtDrawnDate(mjd) {
  if (!fin(mjd)) return 'n/a';
  const t = clockText({ jd: mjd + MJD0, rate: 0, playing: false });
  return `${t.date} ${t.time}`;
}

export function fmtSpan(days) {
  if (!fin(days)) return 'n/a';
  const d = Math.abs(days), two = (v) => fmtNum(v, 2), unit = (txt, one, many) => `${txt} ${txt === '1' ? one : many}`;
  if (d < 1 / 24) return `${two(d * 1440)} min`;
  if (d < 1) return unit(two(d * 24), 'hour', 'hours');
  if (d < 365.25) return unit(d < 10 ? two(d) : String(Math.round(d)), 'day', 'days');
  return `${two(d / 365.25)} yr`;
}
