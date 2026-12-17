// Drawing helpers for the rewind's sky layers: sky brightness, Sun/Moon discs, DSOs, hit-picking, Labeler.
import { clamp, lerp, smooth, D2R } from './util.js';
import { calendarFromJd, deltaT, jdFromCalendar, vecFromRaDec, ttFromUt, utFromTt } from './skytime.js';
import { starAt } from './starmotion.js';

export { ttFromUt, utFromTt };
const TAU = 2 * Math.PI, KEY = 'blink.rewind.layers';
export const LAYERS = [
  ['lines', 'Constellations', true], ['cnames', 'Constellation names', true], ['borders', 'Boundaries', false],
  ['snames', 'Star names', true], ['bodies', 'Sun, Moon and planets', true], ['daylight', 'Daylight', true], ['deepsky', 'Galaxies and nebulae', true],
].map(([id, label, on]) => ({ id, label, on }));
export function loadLayers() {
  const out = Object.fromEntries(LAYERS.map((l) => [l.id, l.on]));
  try { const s = JSON.parse(localStorage.getItem(KEY) || '{}'); for (const l of LAYERS) if (typeof s[l.id] === 'boolean') out[l.id] = s[l.id]; } catch (_) { /* defaults */ }
  return out;
}
export const saveLayers = (layers) => { try { localStorage.setItem(KEY, JSON.stringify(layers)); } catch (_) { /* blocked */ } };

function table(stops, x) {
  if (x <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) if (x <= stops[i][0]) {
    const [a, va] = stops[i - 1], [b, vb] = stops[i], t = (x - a) / (b - a);
    return Array.isArray(va) ? va.map((v, k) => lerp(v, vb[k], t)) : lerp(va, vb, t);
  }
  return stops.at(-1)[1];
}
const WASH = [[-18, 0], [-12, 0.35], [-6, 0.6], [-0.83, 0.92], [10, 0.97]];
const ZENITH = [[-18, [5, 7, 11]], [-12, [11, 27, 58]], [-6, [24, 46, 96]], [-0.83, [39, 74, 133]], [10, [93, 159, 224]]];
const HORIZON = [[-18, [9, 12, 20]], [-12, [26, 38, 70]], [-6, [72, 80, 116]], [-0.83, [150, 156, 178]], [10, [176, 208, 238]]];
const MLIM = [[-18, 6], [-12, 4], [-6, 1], [0, -4], [10, -4.5]];

export const twilight = (h) => (h > -0.83 ? 'day' : h > -6 ? 'civil twilight' : h > -12 ? 'nautical twilight' : h > -18 ? 'astronomical twilight' : 'night');
export function skyLight(h, moonAlt = -90, moonK = 0) {
  const moon = (moonAlt > 0 ? Math.sin(moonAlt * D2R) : 0) * moonK;
  let wash = table(WASH, h), zen = table(ZENITH, h), hor = table(HORIZON, h);
  if (moon > 0 && h < -6) {
    const m = 0.12 * moon * (1 - smooth((h + 12) / 6)); wash += m * (1 - wash);
    zen = zen.map((v, i) => lerp(v, [26, 42, 78][i], m * 2)); hor = hor.map((v, i) => lerp(v, [40, 52, 82][i], m * 2));
  }
  return { h, wash, zen, hor, mlim: table(MLIM, h) - 1.5 * moon, lineA: 1 - 0.85 * smooth((h + 12) / 8) - 0.2 * moon, dsoA: (1 - smooth((h + 15) / 6)) * (1 - 0.6 * moon), glow: h > -10 && h < 5 ? 0.6 * (1 - Math.abs(h + 2.5) / 7.5) : 0 };
}
export const NIGHT = skyLight(-90);
const css = (c, a) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a.toFixed(3)})`;

export function drawWash(ctx, W, H, L, a, yHor, yTop, glowAt, pxPerDeg) {
  if (a * L.wash < 0.003) return;
  ctx.save();
  const y0 = Number.isFinite(yHor) ? yHor : H, y1 = Number.isFinite(yTop) && yTop < y0 - 10 ? yTop : Math.min(y0 - 10, 0);
  const g = ctx.createLinearGradient(0, y0, 0, y1);
  g.addColorStop(0, css(L.hor, a * L.wash)); g.addColorStop(1, css(L.zen, a * L.wash));
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  if (glowAt && L.glow > 0.01) {
    const r = Math.max(80, 40 * pxPerDeg), rg = ctx.createRadialGradient(glowAt.x, glowAt.y, 0, glowAt.x, glowAt.y, r), k = a * L.glow;
    rg.addColorStop(0, `rgba(255,160,90,${(0.55 * k).toFixed(3)})`); rg.addColorStop(0.45, `rgba(240,120,90,${(0.22 * k).toFixed(3)})`); rg.addColorStop(1, 'rgba(240,120,90,0)');
    ctx.fillStyle = rg; ctx.fillRect(0, 0, W, H);
  }
  ctx.restore();
}

export const GREY_ALPHA = 0.35;
export const greyRgb = (c) => { const l = 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]; return [c[0] * 0.2 + l * 0.8, c[1] * 0.2 + l * 0.8, c[2] * 0.2 + l * 0.8]; };
export const isGreyed = (v) => !!v && v.ok === false;
export const bodyLabel = (name, greyed) => (greyed ? `${name} (extrapolated)` : name);
export const validityYearText = (jd, fmtYear) => fmtYear(calendarFromJd(jd).year);
export const extrapolationNote = (v, jdTt, fmtYear) => { const after = Number.isFinite(v.hi) && jdTt > v.hi; return `${after ? 'After' : 'Before'} ${validityYearText(after ? v.hi : v.lo, fmtYear)} the Sun, Moon and planets are extrapolated beyond any comparison with JPL DE441 (greyed).`; };

export const CLOCK_MIN_JD = jdFromCalendar(-14999, 1, 1) - 0.5 + deltaT(-14999 + 0.5 / 12) / 86400;
export const CLOCK_MAX_JD = jdFromCalendar(15001, 1, 1) + 0.5 + deltaT(15000 + 11.5 / 12) / 86400;
export const tweenProgress = (jd, jd0Tt, jd1Tt, fallback = 1) => (jd1Tt === jd0Tt ? fallback : (jd - jd0Tt) / (jd1Tt - jd0Tt));

export function buildDso(data, byHip = new Map()) {
  const recs = new Map((data?.records || []).map((r) => [r.id, r])), objs = [], skipped = [];
  for (const e of data?.entries || []) {
    const ids = e.ids || [], rec = ids.length ? recs.get(ids[0]) || null : null, rec2 = ids[1] ? recs.get(ids[1]) || null : null;
    const p = ids.length ? rec?.position : e.direction;
    if (!p || !Number.isFinite(p.ra) || !Number.isFinite(p.dec)) { skipped.push(e.key); continue; }
    const isGal = /^(g|s|e|i)$/.test(e.type), col = e.type === 'gc0' ? '255,200,140' : isGal ? '246,196,160' : /^(oc|gc)$/.test(e.type) ? '200,214,255' : '160,236,210';
    objs.push({ id: e.key, name: e.label, type: e.type, prio: e.prio, isGal, col, entry: e, rec, rec2, noRecord: !ids.length, ra: p.ra, dec: p.dec, v: vecFromRaDec(p.ra, p.dec), epoch: ids.length ? (Number.isFinite(p.epoch) ? p.epoch : 2000) : null, anchor: (e.anchor_hip && byHip.get(e.anchor_hip)) || null, ref: null, at: undefined, cur: null });
  }
  return { objs, skipped };
}
export function driftOf(o, epj, at) {
  if (!o.anchor) return o.v;
  if (!o.ref) o.ref = starAt(o.anchor.st, o.epoch).v;
  if (o.at !== epj) {
    const m = at(o.anchor), ux = o.v[0] + m[0] - o.ref[0], uy = o.v[1] + m[1] - o.ref[1], uz = o.v[2] + m[2] - o.ref[2], n = Math.hypot(ux, uy, uz);
    o.cur = [ux / n, uy / n, uz / n]; o.at = epj;
  }
  return o.cur;
}

export const CLICK_PX = 4, HIT_MIN_PX = 14, isClick = (down, up) => !!down && Math.hypot(up.x - down.x, up.y - down.y) < CLICK_PX;
const HIT_RANK = { sun: 0, moon: 0, planet: 1, dso: 2 };
export function pickHit(hits, x, y) {
  let best = null, bd = Infinity;
  for (const h of hits || []) {
    const d = Math.hypot(h.x - x, h.y - y); if (d > Math.max((h.r || 0) + 4, HIT_MIN_PX)) continue;
    if (d < bd - 1e-9 || (Math.abs(d - bd) <= 1e-9 && best && HIT_RANK[h.kind] < HIT_RANK[best.kind])) { best = h; bd = d; }
  }
  return best;
}
export function drawnRecords(objs, keys) {
  const set = keys instanceof Set ? keys : new Set(keys), records = []; let noRecord = false;
  for (const o of objs || []) if (set.has(o.id)) { if (o.rec) records.push(o.rec); else noRecord = true; }
  return { records, noRecord };
}

export function drawSun(ctx, q, r, h, a, grey = false) {
  const warm = clamp((8 - h) / 10, 0, 1), core0 = [255, lerp(250, 205, warm), lerp(235, 150, warm)], core = grey ? greyRgb(core0) : core0;
  const g = ctx.createRadialGradient(q.x, q.y, r * 0.6, q.x, q.y, r * 7);
  g.addColorStop(0, css(core, 0.55 * a)); g.addColorStop(0.3, css(core, 0.14 * a)); g.addColorStop(1, css(core, 0));
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(q.x, q.y, r * 7, 0, TAU); ctx.fill();
  ctx.fillStyle = css(core, a); ctx.beginPath(); ctx.arc(q.x, q.y, r, 0, TAU); ctx.fill();
}
export function drawMoon(ctx, q, r, k, phi, a) {
  ctx.save(); ctx.translate(q.x, q.y); ctx.rotate(phi);
  if (k > 0.25) { const g = ctx.createRadialGradient(0, 0, r, 0, 0, r * 4); g.addColorStop(0, `rgba(230,232,240,${(0.22 * a * k).toFixed(3)})`); g.addColorStop(1, 'rgba(230,232,240,0)'); ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, r * 4, 0, TAU); ctx.fill(); }
  ctx.fillStyle = `rgba(48,52,62,${(0.75 * a).toFixed(3)})`; ctx.beginPath(); ctx.arc(0, 0, r, 0, TAU); ctx.fill();
  ctx.fillStyle = `rgba(240,236,222,${a.toFixed(3)})`; ctx.beginPath(); ctx.arc(0, 0, r, -Math.PI / 2, Math.PI / 2, false);
  ctx.ellipse(0, 0, r * Math.abs(2 * k - 1), r, 0, Math.PI / 2, k >= 0.5 ? 3 * Math.PI / 2 : -Math.PI / 2, k < 0.5);
  ctx.closePath(); ctx.fill(); ctx.restore();
}

export class Labeler {
  constructor(ctx, W, H, widths = new Map()) { Object.assign(this, { ctx, W, H, items: [], boxes: [], widths }); }
  block(x, y, w, h) { this.boxes.push([x - w / 2, y - h / 2, x + w / 2, y + h / 2]); }
  add(item) { if (item.alpha > 0.02 && item.text) this.items.push(item); }
  _width(it) {
    const key = `${it.font}|${it.spacing || 0}|${it.text}`; let w = this.widths.get(key);
    if (w === undefined) { this.ctx.font = it.font; w = this.ctx.measureText(it.text).width + (it.spacing || 0) * it.text.length; this.widths.set(key, w); }
    return w;
  }
  _free(b) { return b[0] >= 4 && b[2] <= this.W - 4 && b[1] >= 2 && b[3] <= this.H - 2 && !this.boxes.some((o) => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]); }
  flush() {
    const c = this.ctx; this.items.sort((a, b) => a.prio - b.prio);
    c.save(); c.textBaseline = 'middle'; c.textAlign = 'left'; c.shadowColor = 'rgba(5,7,11,.95)'; c.shadowBlur = 5;
    for (const it of this.items) {
      const w = this._width(it), h = (it.size || 12) + 2, g = it.gap ?? 8;
      const cands = it.mode === 'centre' ? [[it.x - w / 2, it.y], [it.x - w / 2, it.y - h], [it.x - w / 2, it.y + h]] : [[it.x + g, it.y], [it.x - g - w, it.y], [it.x - w / 2, it.y - h + 1 - g / 2], [it.x - w / 2, it.y + h - 1 + g / 2]];
      for (const [x, y] of cands) {
        const box = [x - 2, y - h / 2, x + w + 2, y + h / 2]; if (!this._free(box)) continue;
        this.boxes.push(box); c.font = it.font; c.fillStyle = it.color.replace('$a', clamp(it.alpha, 0, 1).toFixed(3));
        if ('letterSpacing' in c) c.letterSpacing = `${it.spacing || 0}px`;
        c.fillText(it.text, x, y); break;
      }
    }
    if ('letterSpacing' in c) c.letterSpacing = '0px';
    c.restore();
  }
}
