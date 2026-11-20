// Drawing helpers for the rewind's sky layers: how bright the sky is for a Sun and Moon altitude, label
// placement without overlaps, the Sun and Moon discs, and which layers the viewer has switched on.
import { clamp, lerp, smooth } from './util.js';
import { calendarFromJd, deltaT, jdFromCalendar, vecFromRaDec } from './skytime.js';
import { starAt } from './starmotion.js';

const TAU = 2 * Math.PI;

// ------------------------------------------------------------------ layers
export const LAYERS = [
  { id: 'lines', label: 'Constellations', on: true },
  { id: 'cnames', label: 'Constellation names', on: true },
  { id: 'borders', label: 'Boundaries', on: false },
  { id: 'snames', label: 'Star names', on: true },
  { id: 'bodies', label: 'Sun, Moon and planets', on: true },
  { id: 'daylight', label: 'Daylight', on: true },
  { id: 'deepsky', label: 'Galaxies and nebulae', on: true },
];
const KEY = 'blink.rewind.layers';
export function loadLayers() {
  const out = Object.fromEntries(LAYERS.map((l) => [l.id, l.on]));
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || '{}');
    for (const l of LAYERS) if (typeof saved[l.id] === 'boolean') out[l.id] = saved[l.id];
  } catch (_) { /* storage blocked or bad JSON: defaults */ }
  return out;
}
export function saveLayers(layers) {
  try { localStorage.setItem(KEY, JSON.stringify(layers)); } catch (_) { /* storage blocked */ }
}

// ------------------------------------------------------------------ sky brightness
/** Piecewise-linear lookup in [[x, y], ...] (y a number or an array). */
function table(stops, x) {
  if (x <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    const [b, vb] = stops[i];
    if (x <= b) {
      const [a, va] = stops[i - 1], t = (x - a) / (b - a);
      return Array.isArray(va) ? va.map((v, k) => lerp(v, vb[k], t)) : lerp(va, vb, t);
    }
  }
  return stops[stops.length - 1][1];
}
// By the Sun's geometric altitude (degrees). -0.83 deg is sunrise: refraction lifts the Sun by about that much.
const WASH = [[-18, 0], [-12, 0.35], [-6, 0.6], [-0.83, 0.92], [10, 0.97]];
const ZENITH = [[-18, [5, 7, 11]], [-12, [11, 27, 58]], [-6, [24, 46, 96]], [-0.83, [39, 74, 133]], [10, [93, 159, 224]]];
const HORIZON = [[-18, [9, 12, 20]], [-12, [26, 38, 70]], [-6, [72, 80, 116]], [-0.83, [150, 156, 178]], [10, [176, 208, 238]]];
const MLIM = [[-18, 6], [-12, 4], [-6, 1], [0, -4], [10, -4.5]];

/** Twilight name for a Sun altitude. */
export function twilight(h) {
  if (h > -0.83) return 'day';
  if (h > -6) return 'civil twilight';
  if (h > -12) return 'nautical twilight';
  if (h > -18) return 'astronomical twilight';
  return 'night';
}

/**
 * How the sky looks for a Sun altitude h and the Moon (altitude, lit fraction k), degrees.
 * wash: opacity of the sky colour over the map; mlim: faintest magnitude still seen; lineA, dsoA: how much of
 * the figure lines and deep-sky labels to keep; glow: warm twilight glow at the Sun's azimuth (0-1).
 */
export function skyLight(h, moonAlt = -90, moonK = 0) {
  const mUp = moonAlt > 0 ? Math.sin(moonAlt * Math.PI / 180) : 0, moon = mUp * moonK;
  let wash = table(WASH, h), zen = table(ZENITH, h), hor = table(HORIZON, h);
  if (moon > 0 && h < -6) {   // moonlight: a faint blue sky and fewer stars
    const m = 0.12 * moon * (1 - smooth((h + 12) / 6));
    wash = wash + m * (1 - wash);
    zen = zen.map((v, i) => lerp(v, [26, 42, 78][i], m * 2)); hor = hor.map((v, i) => lerp(v, [40, 52, 82][i], m * 2));
  }
  const mlim = table(MLIM, h) - 1.5 * moon;
  return {
    h, wash, zen, hor, mlim,
    lineA: 1 - 0.85 * smooth((h + 12) / 8) - 0.2 * moon,
    dsoA: (1 - smooth((h + 15) / 6)) * (1 - 0.6 * moon),
    glow: h > -10 && h < 5 ? 0.6 * (1 - Math.abs(h + 2.5) / 7.5) : 0,
  };
}
/** Night light: what the overlay uses when daylight is switched off. */
export const NIGHT = skyLight(-90);

const css = (c, a) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a.toFixed(3)})`;
/**
 * Paints the sky colour over the map: a vertical gradient from the horizon (yHor) to high up (yTop), and the
 * warm glow where the Sun is near the horizon (glowAt: screen point on the horizon below the Sun, or null).
 */
export function drawWash(ctx, W, H, L, a, yHor, yTop, glowAt, pxPerDeg) {
  if (a * L.wash < 0.003) return;
  ctx.save();
  const y0 = Number.isFinite(yHor) ? yHor : H, y1 = Number.isFinite(yTop) && yTop < y0 - 10 ? yTop : Math.min(y0 - 10, 0);
  const g = ctx.createLinearGradient(0, y0, 0, y1);
  g.addColorStop(0, css(L.hor, a * L.wash)); g.addColorStop(1, css(L.zen, a * L.wash));
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  if (glowAt && L.glow > 0.01) {
    const r = Math.max(80, 40 * pxPerDeg), rg = ctx.createRadialGradient(glowAt.x, glowAt.y, 0, glowAt.x, glowAt.y, r);
    const k = a * L.glow;
    rg.addColorStop(0, `rgba(255,160,90,${(0.55 * k).toFixed(3)})`); rg.addColorStop(0.45, `rgba(240,120,90,${(0.22 * k).toFixed(3)})`); rg.addColorStop(1, 'rgba(240,120,90,0)');
    ctx.fillStyle = rg; ctx.fillRect(0, 0, W, H);
  }
  ctx.restore();
}

// ------------------------------------------------------------------ the valid range of the ephemeris (docs section 21.7.3, 21.18 item 1)
/** A body beyond its valid range is drawn at this share of its alpha, desaturated: the same look as the 3D view's greyed (scene3d-objects.js GREY_ALPHA, greyRgb). */
export const GREY_ALPHA = 0.35;
/** 80 % of the way to its own luma, as scene3d-objects.js greyRgb (that one takes 0..1, this one 0..255; the arithmetic is the same). */
export const greyRgb = (c) => { const l = 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]; return [c[0] * 0.2 + l * 0.8, c[1] * 0.2 + l * 0.8, c[2] * 0.2 + l * 0.8]; };
/** True when a body is beyond the span where ephem.js was measured against JPL DE441: ephem.js ephemValidity(jd, body) = { ok, lo, hi, ... }. A missing validity is not greyed. */
export const isGreyed = (validity) => !!validity && validity.ok === false;
/** The label of a body, with " (extrapolated)" when it is greyed. */
export const bodyLabel = (name, greyed) => (greyed ? `${name} (extrapolated)` : name);
/** "13,201 BCE" for a validity's `lo` (a TT Julian Day) or `hi`. */
export function validityYearText(jd, fmtYear) { return fmtYear(calendarFromJd(jd).year); }
/** The HUD note when the bodies are greyed: the validity's real lo (or hi, when the date is after the span) as a year, 13,201 BCE today. */
export function extrapolationNote(validity, jdTt, fmtYear) {
  const after = Number.isFinite(validity.hi) && jdTt > validity.hi;
  return `${after ? 'After' : 'Before'} ${validityYearText(after ? validity.hi : validity.lo, fmtYear)} the Sun, Moon and planets are extrapolated beyond any comparison with JPL DE441 (greyed).`;
}

// ------------------------------------------------------------------ the rewind's clock range and time scales (section 21.4)
/**
 * The SkyClock's range, in TT: from 1 January 15,000 BCE (astronomical year -14999) to 31 December 15,000 CE. Local solar time at
 * 180 degrees shifts the UT instant by half a day and Delta T moves it to TT, so the ends are the TT of the earliest and the
 * latest local moment a request can name; nothing a request can name is clamped.
 */
export const CLOCK_MIN_JD = jdFromCalendar(-14999, 1, 1) - 0.5 + deltaT(-14999 + 0.5 / 12) / 86400;
export const CLOCK_MAX_JD = jdFromCalendar(15001, 1, 1) + 0.5 + deltaT(15000 + 11.5 / 12) / 86400;
const dtYear = (jd) => { const c = calendarFromJd(jd); return c.year + (c.month - 0.5) / 12; };   // as skytime.skyState does for deltaT
/** TT Julian Day of a UT one (the same rule as skytime.skyState). */
export const ttFromUt = (jdUt) => jdUt + deltaT(dtYear(jdUt)) / 86400;
/** UT Julian Day of a TT one: Delta T taken at the TT date, then once more at the UT it gives. */
export function utFromTt(jdTt) {
  const u0 = jdTt - deltaT(dtYear(jdTt)) / 86400;
  return jdTt - deltaT(dtYear(u0)) / 86400;
}
/** The whirl's progress 0..1 from the clock's TT: (jd - jd0) / (jd1 - jd0); `fallback` when the trip has no length. */
export function tweenProgress(jd, jd0Tt, jd1Tt, fallback = 1) {
  const span = jd1Tt - jd0Tt;
  return span === 0 ? fallback : (jd - jd0Tt) / span;
}

// ------------------------------------------------------------------ deep-sky objects from shared records (section 21.5)
/**
 * Builds the drawn objects of rewind-dso.json: { objs, skipped }. byHip: Map hip -> { st } (the XHIP stars, for the two anchored clusters).
 * Each object: { id: entry key, name: label, type, prio, entry, rec, rec2, v (unit vector of the record direction), epoch (the record's position epoch),
 * anchor (the member star or null), noRecord }. An entry whose first id is missing from the records is skipped (its key goes in `skipped`).
 * An entry with no ids carries its own `direction` and is drawn without a record (47 Tucanae).
 */
export function buildDso(data, byHip = new Map()) {
  const recs = new Map(((data && data.records) || []).map((r) => [r.id, r]));
  const objs = [], skipped = [];
  for (const e of (data && data.entries) || []) {
    const ids = e.ids || [];
    let rec = null, rec2 = null, ra, dec, epoch = null;
    if (ids.length) {
      rec = recs.get(ids[0]); rec2 = ids[1] ? recs.get(ids[1]) || null : null;
      if (!rec || !rec.position || !Number.isFinite(rec.position.ra) || !Number.isFinite(rec.position.dec)) { skipped.push(e.key); continue; }
      ra = rec.position.ra; dec = rec.position.dec; epoch = Number.isFinite(rec.position.epoch) ? rec.position.epoch : 2000;
    } else {
      const d = e.direction;
      if (!d || !Number.isFinite(d.ra) || !Number.isFinite(d.dec)) { skipped.push(e.key); continue; }
      ra = d.ra; dec = d.dec;
    }
    const anchor = e.anchor_hip && byHip.get(e.anchor_hip) ? byHip.get(e.anchor_hip) : null;
    objs.push({ id: e.key, name: e.label, type: e.type, prio: e.prio, entry: e, rec, rec2, noRecord: !ids.length, ra, dec, v: vecFromRaDec(ra, dec), epoch, anchor, ref: null, at: undefined, cur: null });
  }
  return { objs, skipped };
}
/**
 * Where a deep-sky object is drawn at epoch epj: its record direction, and for an anchored one moved by its member star's space motion since the record's
 * epoch: normalize(recordDir + starAt(anchor, epj).v - starAt(anchor, recordEpoch).v). `at(star)` is the caller's cached starAt(star.st, epj).v.
 */
export function driftOf(o, epj, at) {
  if (!o.anchor) return o.v;
  if (!o.ref) o.ref = starAt(o.anchor.st, o.epoch).v;
  if (o.at !== epj) {
    const m = at(o.anchor), u = [o.v[0] + m[0] - o.ref[0], o.v[1] + m[1] - o.ref[1], o.v[2] + m[2] - o.ref[2]], n = Math.hypot(u[0], u[1], u[2]);
    o.cur = [u[0] / n, u[1] / n, u[2] / n]; o.at = epj;
  }
  return o.cur;
}

// ------------------------------------------------------------------ click or tap on a drawn object (section 21.5.4)
export const CLICK_PX = 4;      // pointer movement under this is a click, not a drag
export const HIT_MIN_PX = 14;   // the smallest pick radius, so a touch finds a 4 px marker
/**
 * hits: what the last frame drew, [{ kind: 'dso' | 'sun' | 'moon' | 'planet', id, x, y, r }] (screen px, r the drawn radius). Returns the hit nearest to (x, y)
 * within max(r + 4, HIT_MIN_PX), the Sun, Moon and planets before deep-sky objects at a tie, or null.
 */
export function pickHit(hits, x, y) {
  const rank = { sun: 0, moon: 0, planet: 1, dso: 2 };
  let best = null, bd = Infinity;
  for (const h of hits || []) {
    const d = Math.hypot(h.x - x, h.y - y), lim = Math.max((h.r || 0) + 4, HIT_MIN_PX);
    if (d > lim) continue;
    if (d < bd - 1e-9 || (Math.abs(d - bd) <= 1e-9 && best && rank[h.kind] < rank[best.kind])) { best = h; bd = d; }
  }
  return best;
}
/** A click, not a drag: the pointer moved less than CLICK_PX between press and release. */
export const isClick = (down, up) => !!down && Math.hypot(up.x - down.x, up.y - down.y) < CLICK_PX;

// ------------------------------------------------------------------ credits of what is drawn (section 21.5.5, 21.18 item 4)
/** The records of the drawn deep-sky objects (keys), plus whether a record-less one (47 Tucanae, OpenNGC's position) is among them. */
export function drawnRecords(objs, keys) {
  const set = keys instanceof Set ? keys : new Set(keys), records = [];
  let noRecord = false;
  for (const o of objs || []) {
    if (!set.has(o.id)) continue;
    if (o.rec) records.push(o.rec); else noRecord = true;
  }
  return { records, noRecord };
}

// ------------------------------------------------------------------ Sun and Moon
export function drawSun(ctx, q, r, h, a, grey = false) {
  const warm = clamp((8 - h) / 10, 0, 1), core0 = [255, lerp(250, 205, warm), lerp(235, 150, warm)], core = grey ? greyRgb(core0) : core0;
  const g = ctx.createRadialGradient(q.x, q.y, r * 0.6, q.x, q.y, r * 7);
  g.addColorStop(0, css(core, 0.55 * a)); g.addColorStop(0.3, css(core, 0.14 * a)); g.addColorStop(1, css(core, 0));
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(q.x, q.y, r * 7, 0, TAU); ctx.fill();
  ctx.fillStyle = css(core, a); ctx.beginPath(); ctx.arc(q.x, q.y, r, 0, TAU); ctx.fill();
}
/**
 * The Moon's disc at q, radius r (px), lit fraction k, with the bright limb towards screen angle phi (radians,
 * the direction of the Sun on screen). The dark part is drawn faintly (earthshine).
 */
export function drawMoon(ctx, q, r, k, phi, a) {
  ctx.save();
  ctx.translate(q.x, q.y); ctx.rotate(phi);
  if (k > 0.25) {
    const g = ctx.createRadialGradient(0, 0, r, 0, 0, r * 4);
    g.addColorStop(0, `rgba(230,232,240,${(0.22 * a * k).toFixed(3)})`); g.addColorStop(1, 'rgba(230,232,240,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, r * 4, 0, TAU); ctx.fill();
  }
  ctx.fillStyle = `rgba(48,52,62,${(0.75 * a).toFixed(3)})`; ctx.beginPath(); ctx.arc(0, 0, r, 0, TAU); ctx.fill();
  const rx = r * Math.abs(2 * k - 1);
  ctx.fillStyle = `rgba(240,236,222,${a.toFixed(3)})`;
  ctx.beginPath();
  ctx.arc(0, 0, r, -Math.PI / 2, Math.PI / 2, false);                         // the sunward half
  if (k >= 0.5) ctx.ellipse(0, 0, rx, r, 0, Math.PI / 2, 3 * Math.PI / 2, false);   // gibbous: bulge away from the Sun
  else ctx.ellipse(0, 0, rx, r, 0, Math.PI / 2, -Math.PI / 2, true);              // crescent: cut back towards it
  ctx.closePath(); ctx.fill();
  ctx.restore();
}

// ------------------------------------------------------------------ labels
/**
 * Greedy label placement: labels are added with a priority (lower first), then placed in that order at the
 * first candidate position that overlaps nothing placed so far; labels that cannot be placed are dropped.
 */
export class Labeler {
  constructor(ctx, W, H) { this.ctx = ctx; this.W = W; this.H = H; this.items = []; this.boxes = []; this.widths = new Map(); }
  /** Keeps an area clear (a disc or a marker). */
  block(x, y, w, h) { this.boxes.push([x - w / 2, y - h / 2, x + w / 2, y + h / 2]); }
  /**
   * item: { text, x, y, prio, font, size, color, mode ('point' beside a mark, 'centre' on the spot),
   *         gap (px from the mark), spacing (letter spacing, px), alpha }
   */
  add(item) { if (item.alpha > 0.02 && item.text) this.items.push(item); }
  _width(it) {
    const key = `${it.font}|${it.spacing || 0}|${it.text}`;
    let w = this.widths.get(key);
    if (w === undefined) {
      const c = this.ctx; c.font = it.font;
      w = c.measureText(it.text).width + (it.spacing || 0) * it.text.length;
      this.widths.set(key, w);
    }
    return w;
  }
  _free(b) {
    if (b[0] < 4 || b[2] > this.W - 4 || b[1] < 2 || b[3] > this.H - 2) return false;
    for (const o of this.boxes) if (b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]) return false;
    return true;
  }
  flush() {
    const c = this.ctx;
    this.items.sort((a, b) => a.prio - b.prio);
    c.save();
    c.textBaseline = 'middle'; c.textAlign = 'left'; c.shadowColor = 'rgba(5,7,11,.95)'; c.shadowBlur = 5;
    for (const it of this.items) {
      const w = this._width(it), h = (it.size || 12) + 2, g = it.gap ?? 8, pad = 2;
      const cands = it.mode === 'centre'
        ? [[it.x - w / 2, it.y], [it.x - w / 2, it.y - h], [it.x - w / 2, it.y + h]]
        : [[it.x + g, it.y], [it.x - g - w, it.y], [it.x - w / 2, it.y - h + 1 - g / 2], [it.x - w / 2, it.y + h - 1 + g / 2]];
      for (const [x, y] of cands) {
        const box = [x - pad, y - h / 2, x + w + pad, y + h / 2];
        if (!this._free(box)) continue;
        this.boxes.push(box);
        c.font = it.font; c.fillStyle = it.color.replace('$a', clamp(it.alpha, 0, 1).toFixed(3));
        if ('letterSpacing' in c) c.letterSpacing = `${it.spacing || 0}px`;
        c.fillText(it.text, x, y);
        break;
      }
    }
    if ('letterSpacing' in c) c.letterSpacing = '0px';
    c.restore();
  }
}
