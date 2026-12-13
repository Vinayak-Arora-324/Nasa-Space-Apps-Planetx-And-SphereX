// Colour maps, stretches and pixel painting.
import { sampleFinite, pctOf } from './data.js';
import { STRETCH_FN } from './blink/skygl.js';

function ramp(stops) {
  const c = stops.map((h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]), out = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    const t = (i / 255) * (c.length - 1), k = Math.min(c.length - 2, Math.floor(t)), f = t - k;
    for (let j = 0; j < 3; j++) out[i * 3 + j] = Math.round(c[k][j] * (1 - f) + c[k + 1][j] * f);
  }
  return out;
}
export const CMAPS = {
  gray: ramp(['#000000', '#ffffff']), igray: ramp(['#ffffff', '#000000']),
  viridis: ramp(['#440154', '#482878', '#3e4989', '#31688e', '#26828e', '#1f9e89', '#35b779', '#6ece58', '#b5de2b', '#fde725']),
  magma: ramp(['#000004', '#140e36', '#3b0f70', '#641a80', '#8c2981', '#b73779', '#de4968', '#f7705c', '#fe9f6d', '#fecf92', '#fcfdbf']),
  div: ramp(['#b9d7ff', '#4a90e2', '#1d4a8a', '#0d1420', '#8a2a1d', '#e2553a', '#ffc4a8']),
};
const lutCache = {}, limCache = new WeakMap();
function stretchLut(name) {
  if (lutCache[name]) return lutCache[name];
  const f = STRETCH_FN[name] || STRETCH_FN.linear, a = new Uint8Array(1024);
  for (let i = 0; i < 1024; i++) a[i] = Math.round(255 * Math.min(1, Math.max(0, f(i / 1023))));
  return (lutCache[name] = a);
}
export const limitsFromSorted = (s, hiPct) => { const lo = pctOf(s, 2), hi = pctOf(s, hiPct); return { lo, hi: hi > lo ? hi : lo + 1e-6 }; };
export function autoLimits(img, hiPct) {
  let m = limCache.get(img); if (!m) limCache.set(img, (m = {}));
  if (m[hiPct]) return m[hiPct];
  const s = sampleFinite(img, 8192).sort((a, b) => a - b);
  return (m[hiPct] = s.length ? limitsFromSorted(s, hiPct) : { lo: 0, hi: 1 });
}
export function symLimits(img, hiPct) { const s = sampleFinite(img, 8192).map(Math.abs).sort((a, b) => a - b), m = (s.length ? pctOf(s, hiPct) : 1) || 1e-6; return { lo: -m, hi: m }; }

function makeImg(npix, into) { const cv = into || document.createElement('canvas'); cv.width = cv.height = npix; const ctx = cv.getContext('2d'); return { cv, ctx, id: ctx.createImageData(npix, npix) }; }
export function paint(img, npix, lim, stretch, cmapName, into) {
  const { cv, ctx, id } = makeImg(npix, into), d = id.data, cm = CMAPS[cmapName] || CMAPS.gray, sl = stretchLut(cmapName === 'div' ? 'linear' : stretch);
  const inv = 1 / (lim.hi - lim.lo), [n0, n1, n2] = cmapName === 'div' ? [58, 58, 64] : [18, 22, 34];
  for (let i = 0; i < img.length; i++) {
    const v = img[i], o = i * 4; d[o + 3] = 255;
    if (v !== v) { d[o] = n0; d[o + 1] = n1; d[o + 2] = n2; continue; }
    let t = (v - lim.lo) * inv; t = t < 0 ? 0 : t > 1 ? 1 : t; const ci = sl[(t * 1023) | 0] * 3;
    d[o] = cm[ci]; d[o + 1] = cm[ci + 1]; d[o + 2] = cm[ci + 2];
  }
  ctx.putImageData(id, 0, 0); return cv;
}
export function paintRGB(imgs, npix, hiPct, stretch, into) {
  const { cv, ctx, id } = makeImg(npix, into), d = id.data, sl = stretchLut(stretch);
  imgs.forEach((img, ch) => {
    const lim = img ? autoLimits(img, hiPct) : { lo: 0, hi: 1 }, inv = 1 / (lim.hi - lim.lo);
    for (let i = 0; i < npix * npix; i++) {
      const v = img ? img[i] : NaN, o = i * 4; d[o + 3] = 255;
      if (v !== v) { d[o + ch] = 14; continue; }
      let t = (v - lim.lo) * inv; t = t < 0 ? 0 : t > 1 ? 1 : t; d[o + ch] = sl[(t * 1023) | 0];
    }
  });
  ctx.putImageData(id, 0, 0); return cv;
}
export function paintFlags(flags, npix, mask, into) {
  const { cv, ctx, id } = makeImg(npix, into), d = id.data;
  for (let i = 0; i < flags.length; i++) if (flags[i] & mask) { const o = i * 4; d[o] = 255; d[o + 1] = 40; d[o + 2] = 200; d[o + 3] = 120; }
  ctx.putImageData(id, 0, 0); return cv;
}
