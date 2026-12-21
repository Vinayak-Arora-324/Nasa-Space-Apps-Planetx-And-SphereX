// Seamless 60 fps Canvas2D sky transitions between Whole Sky and 3D views.
// Implements two switchable modes ('warp' and 'aperture') with adaptive load-hold pacing
// so variable 3D / Gaia boot times are absorbed without black screens or grey HiPS tiles.
import { clamp, lerp } from './util.js';

export const TRANSITION_MODES = ['warp', 'aperture'];
export const DEFAULT_MODE = 'warp';
export const STORAGE_KEY = 'spacemaps.transition.mode';

export const TIMING = {
  enter: { inDur: 0.56, minHoldMs: 260, maxHoldMs: 9000, outDur: 0.64 },
  leave: { inDur: 0.36, minHoldMs: 120, maxHoldMs: 2500, outDur: 0.54 },
  reduced: { inDur: 0.14, minHoldMs: 0, maxHoldMs: 4000, outDur: 0.16 },
};

const TAU = Math.PI * 2;
const LABEL_DELAY_S = 0.45;
const GROUND_RGB = [5, 7, 11];

export function normalizeMode(mode) {
  return TRANSITION_MODES.includes(mode) ? mode : DEFAULT_MODE;
}

export function readStoredMode(search = '', storage = null) {
  try {
    const q = new URLSearchParams(search);
    const param = q.get('transition');
    if (TRANSITION_MODES.includes(param)) return param;
  } catch (_) { /* ignore */ }
  try {
    const saved = storage?.getItem?.(STORAGE_KEY);
    if (TRANSITION_MODES.includes(saved)) return saved;
  } catch (_) { /* ignore */ }
  return DEFAULT_MODE;
}

export function easeInOutCubic(x) {
  const t = clamp(x, 0, 1);
  return t < 0.5 ? 4 * t * t * t : 1 - ((-2 * t + 2) ** 3) / 2;
}

export function easeOutCubic(x) {
  const t = clamp(x, 0, 1);
  return 1 - (1 - t) ** 3;
}

export function easeInCubic(x) {
  const t = clamp(x, 0, 1);
  return t * t * t;
}

export function easeOutQuint(x) {
  const t = clamp(x, 0, 1);
  return 1 - (1 - t) ** 5;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Spectral tints matching real star B-V colours plus Space Maps warm gold accent.
const STAR_PALETTE = [
  [202, 222, 255], // O/B blue-white
  [226, 234, 252], // A white-blue
  [233, 230, 223], // F/G ivory (--text)
  [255, 238, 212], // G/K warm cream
  [242, 184, 75],  // K/M warm gold (--accent)
  [255, 206, 168], // M soft amber
];

export function bvToRgb(bv = 0.35) {
  if (bv < -0.05) return STAR_PALETTE[0];
  if (bv < 0.25) return STAR_PALETTE[1];
  if (bv < 0.55) return STAR_PALETTE[2];
  if (bv < 0.95) return STAR_PALETTE[3];
  if (bv < 1.35) return STAR_PALETTE[4];
  return STAR_PALETTE[5];
}

// Build deterministic star layers used by Warp (3D radial depth tunnel) and Aperture (bokeh field).
function buildWarpStars(seed = 20261221, count = 240) {
  const rng = mulberry32(seed);
  const stars = [];
  for (let i = 0; i < count; i++) {
    const angle = rng() * TAU;
    // Avoid dead-center singularity so streaks bloom cleanly around the focal core
    const radius = 0.045 + Math.pow(rng(), 0.72) * 0.92;
    const z = 0.08 + rng() * 0.92;
    const bright = Math.pow(rng(), 2.4);
    const col = STAR_PALETTE[Math.min(STAR_PALETTE.length - 1, Math.floor(rng() * STAR_PALETTE.length))];
    stars.push({
      angle,
      cos: Math.cos(angle),
      sin: Math.sin(angle),
      radius,
      z,
      size: 0.7 + bright * 2.1,
      alpha: 0.28 + bright * 0.72,
      col,
      layer: i % 3,
      twinkle: rng() * TAU,
    });
  }
  return stars;
}

function buildBokehStars(seed = 90421, count = 170) {
  const rng = mulberry32(seed);
  const stars = [];
  for (let i = 0; i < count; i++) {
    const angle = rng() * TAU;
    const dist = 0.03 + Math.pow(rng(), 0.62) * 0.78;
    const bright = Math.pow(rng(), 2.1);
    const col = STAR_PALETTE[Math.min(STAR_PALETTE.length - 1, Math.floor(rng() * STAR_PALETTE.length))];
    stars.push({
      angle,
      dist,
      cos: Math.cos(angle),
      sin: Math.sin(angle),
      size: 0.75 + bright * 2.3,
      alpha: 0.24 + bright * 0.72,
      bokehMul: 2.2 + rng() * 4.2,
      depth: 0.35 + rng() * 0.95,
      col,
      phase: rng() * TAU,
    });
  }
  return stars;
}

export function createTransitionState({
  mode = DEFAULT_MODE,
  direction = 'enter',
  originX = 0.5,
  originY = 0.5,
  label = '',
  sublabel = '',
  reducedMotion = false,
  timing = null,
} = {}) {
  const base = reducedMotion ? TIMING.reduced : (TIMING[direction] || TIMING.enter);
  const cfg = timing ? { ...base, ...timing } : { ...base };
  return {
    mode: normalizeMode(mode),
    direction: direction === 'leave' ? 'leave' : 'enter',
    phase: 'in', // 'in' | 'hold' | 'out' | 'done'
    p: 0,
    clock: 0,
    holdMs: 0,
    ready: false,
    coveredFired: false,
    originX: clamp(Number.isFinite(originX) ? originX : 0.5, 0.05, 0.95),
    originY: clamp(Number.isFinite(originY) ? originY : 0.5, 0.05, 0.95),
    label: String(label || ''),
    sublabel: String(sublabel || ''),
    reducedMotion: !!reducedMotion,
    cfg,
    // Derived visual metrics updated each step
    cover: 0,
    velocity: 0,
    focusX: clamp(Number.isFinite(originX) ? originX : 0.5, 0.05, 0.95),
    focusY: clamp(Number.isFinite(originY) ? originY : 0.5, 0.05, 0.95),
    labelAlpha: 0,
  };
}

export function stepTransition(st, dtRaw) {
  if (!st || st.phase === 'done') {
    return { phase: 'done', cover: 0, velocity: 0, justCovered: false, done: true };
  }
  const dt = clamp(Number.isFinite(dtRaw) ? dtRaw : 0, 0, 0.1);
  st.clock += dt;
  let justCovered = false;

  if (st.phase === 'in') {
    const dur = Math.max(0.001, st.cfg.inDur);
    st.p = clamp(st.p + dt / dur, 0, 1);
    const e = easeInOutCubic(st.p);
    st.cover = e;
    st.velocity = st.reducedMotion ? 0 : lerp(0.18, 1.0, easeOutCubic(st.p));
    // Smoothly pull off-center click origin toward viewport center
    st.focusX = lerp(st.originX, 0.5, e);
    st.focusY = lerp(st.originY, 0.5, e);
    if (st.p >= 1) {
      st.phase = 'hold';
      st.p = 0;
      st.holdMs = 0;
      st.cover = 1;
      if (!st.coveredFired) {
        st.coveredFired = true;
        justCovered = true;
      }
    }
  } else if (st.phase === 'hold') {
    st.holdMs += dt * 1000;
    st.cover = 1;
    st.focusX = 0.5;
    st.focusY = 0.5;
    // Gentle organic cruise wave so long loads never look frozen
    st.velocity = st.reducedMotion ? 0 : 1.0 + 0.07 * Math.sin(st.clock * 2.1);
    const minOk = st.holdMs >= st.cfg.minHoldMs;
    const timedOut = st.holdMs >= st.cfg.maxHoldMs;
    if ((st.ready && minOk) || timedOut) {
      st.phase = 'out';
      st.p = 0;
    }
  } else if (st.phase === 'out') {
    const dur = Math.max(0.001, st.cfg.outDur);
    st.p = clamp(st.p + dt / dur, 0, 1);
    const e = easeOutCubic(st.p);
    st.cover = 1 - e;
    st.velocity = st.reducedMotion ? 0 : lerp(1.0, 0.04, easeOutQuint(st.p));
    st.focusX = 0.5;
    st.focusY = 0.5;
    if (st.p >= 1) {
      st.phase = 'done';
      st.cover = 0;
      st.velocity = 0;
    }
  }

  // Only show the subtle coordinate whisper if the hold lasts long enough to matter
  const wantLabel = st.phase === 'hold' && st.clock >= LABEL_DELAY_S && (st.label || st.sublabel) ? 1 : 0;
  const labelRate = wantLabel ? 2.4 : 5.0;
  st.labelAlpha = clamp(st.labelAlpha + (wantLabel - st.labelAlpha) * Math.min(1, dt * labelRate), 0, 1);

  return {
    phase: st.phase,
    cover: st.cover,
    velocity: st.velocity,
    justCovered,
    done: st.phase === 'done',
  };
}

function rgba(rgb, a) {
  return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${clamp(a, 0, 1).toFixed(3)})`;
}

function drawCaption(c, w, h, dpr, st) {
  if (st.labelAlpha < 0.01 || (!st.label && !st.sublabel)) return;
  const a = st.labelAlpha * st.cover;
  if (a < 0.01) return;
  c.save();
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  const yBase = st.mode === 'aperture'
    ? h * 0.5 + Math.min(w, h) * 0.30
    : h * 0.84;

  if (st.label) {
    c.font = `500 ${Math.round(18 * dpr)}px "Cormorant Garamond", Georgia, serif`;
    c.fillStyle = `rgba(233,230,223,${(0.92 * a).toFixed(3)})`;
    c.fillText(st.label, w * 0.5, yBase);
  }
  if (st.sublabel) {
    c.font = `400 ${Math.round(11.5 * dpr)}px "IBM Plex Mono", ui-monospace, monospace`;
    c.fillStyle = `rgba(233,230,223,${(0.58 * a).toFixed(3)})`;
    c.fillText(st.sublabel, w * 0.5, yBase + (st.label ? 20 * dpr : 0));
  }
  c.restore();
}

export class SkyTransition {
  constructor(canvas, { reducedMotion = null } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this._reducedFn = reducedMotion || (() => !!(typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches));
    this.state = null;
    this.active = false;
    this.token = 0;
    this._raf = 0;
    this._last = 0;
    this._dpr = 1;
    this._onCovered = null;
    this._onDone = null;
    this._resolveDone = null;
    this._warpStars = buildWarpStars();
    this._bokehStars = buildBokehStars();
    this._onResize = () => this.resize();
  }

  /**
   * Optional: seed realistic B-V tints and brighter stars from rewind-stars.json.
   */
  seedCatalog(stars) {
    if (!Array.isArray(stars) || !stars.length) return;
    const readStar = (row) => (Array.isArray(row) ? { v: row[7], bv: row[8] } : row && typeof row === 'object' ? { v: row.v, bv: row.bv } : null);
    const step = Math.max(1, Math.floor(stars.length / this._warpStars.length));
    for (let i = 0; i < this._warpStars.length; i++) {
      const s = readStar(stars[(i * step) % stars.length]);
      if (!s) continue;
      if (Number.isFinite(s.bv)) this._warpStars[i].col = bvToRgb(s.bv);
      if (Number.isFinite(s.v)) {
        const b = clamp((5.2 - s.v) / 6.2, 0.08, 1);
        this._warpStars[i].size = 0.7 + b * 2.1;
        this._warpStars[i].alpha = 0.3 + b * 0.7;
      }
    }
    const bStep = Math.max(1, Math.floor(stars.length / this._bokehStars.length));
    for (let i = 0; i < this._bokehStars.length; i++) {
      const s = readStar(stars[(i * bStep) % stars.length]);
      if (!s) continue;
      if (Number.isFinite(s.bv)) this._bokehStars[i].col = bvToRgb(s.bv);
      if (Number.isFinite(s.v)) {
        const b = clamp((5.2 - s.v) / 6.2, 0.08, 1);
        this._bokehStars[i].size = 0.75 + b * 2.2;
      }
    }
  }

  start({
    mode = DEFAULT_MODE,
    direction = 'enter',
    originX = 0.5,
    originY = 0.5,
    label = '',
    sublabel = '',
    timing = null,
    onCovered = null,
    onDone = null,
  } = {}) {
    this.cancel();
    const tok = ++this.token;
    const reducedMotion = !!this._reducedFn();
    this.state = createTransitionState({ mode, direction, originX, originY, label, sublabel, reducedMotion, timing });
    this._onCovered = onCovered;
    this._onDone = onDone;
    this.active = true;

    this.canvas.hidden = false;
    this.canvas.style.pointerEvents = 'auto';
    this.resize();
    if (typeof window !== 'undefined') window.addEventListener?.('resize', this._onResize);

    // Reset star z-depths deterministically on each run for crisp opening rhythm
    for (let i = 0; i < this._warpStars.length; i++) {
      this._warpStars[i].z = 0.1 + ((i * 0.61803398875) % 0.9);
    }

    this._last = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.render(0);

    return new Promise((resolve) => {
      this._resolveDone = resolve;
      const tick = (now) => {
        if (tok !== this.token || !this.active) return;
        const dt = clamp((now - this._last) / 1000, 0, 0.1);
        this._last = now;
        this.stepAndRender(dt);
        if (this.active && tok === this.token) {
          if (typeof requestAnimationFrame === 'function') this._raf = requestAnimationFrame(tick);
        }
      };
      if (typeof requestAnimationFrame === 'function') this._raf = requestAnimationFrame(tick);
    });
  }

  markReady() {
    if (this.state) this.state.ready = true;
  }

  setCaption(label, sublabel = '') {
    if (!this.state) return;
    if (label !== undefined) this.state.label = String(label || '');
    if (sublabel !== undefined) this.state.sublabel = String(sublabel || '');
  }

  resize() {
    const c = this.canvas;
    const dpr = Math.min((typeof window !== 'undefined' && window.devicePixelRatio) || 1, 2);
    this._dpr = dpr;
    const cw = c.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 1280) || 1;
    const ch = c.clientHeight || (typeof window !== 'undefined' ? window.innerHeight : 720) || 1;
    const w = Math.max(1, Math.round(cw * dpr));
    const h = Math.max(1, Math.round(ch * dpr));
    if (c.width !== w) c.width = w;
    if (c.height !== h) c.height = h;
  }

  stepAndRender(dt) {
    if (!this.state || !this.active) return null;
    const res = stepTransition(this.state, dt);
    if (res.justCovered && this._onCovered) {
      try { this._onCovered(); } catch (_) { /* keep animating */ }
    }
    if (res.done) {
      this._finish(true);
      return res;
    }
    // Release pointer capture midway through exit fade so destination feels responsive right away
    if (this.state.phase === 'out' && this.state.p > 0.35 && this.canvas.style.pointerEvents !== 'none') {
      this.canvas.style.pointerEvents = 'none';
    }
    this.render(dt);
    return res;
  }

  cancel() {
    if (this._raf && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this._raf);
      this._raf = 0;
    }
    this.token++;
    if (this.active) this._finish(false);
  }

  _finish(completed) {
    if (this._raf && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this._raf);
      this._raf = 0;
    }
    this.active = false;
    if (typeof window !== 'undefined') window.removeEventListener?.('resize', this._onResize);
    if (this.ctx && this.canvas.width && this.canvas.height) {
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }
    this.canvas.hidden = true;
    this.canvas.style.pointerEvents = 'none';
    const doneCb = this._onDone;
    const res = this._resolveDone;
    this._onCovered = null;
    this._onDone = null;
    this._resolveDone = null;
    if (completed && doneCb) try { doneCb(); } catch (_) { /* ignore */ }
    if (res) res(completed);
  }

  render(dt) {
    const st = this.state, c = this.ctx;
    if (!st || !c) return;
    const w = this.canvas.width, h = this.canvas.height;
    if (!w || !h) return;
    c.clearRect(0, 0, w, h);

    if (st.reducedMotion) {
      c.fillStyle = rgba(GROUND_RGB, st.cover);
      c.fillRect(0, 0, w, h);
      drawCaption(c, w, h, this._dpr, st);
      return;
    }

    if (st.mode === 'aperture') this._renderAperture(c, w, h, st);
    else this._renderWarp(c, w, h, dt, st);
  }

  // ---- Mode 1: Starlight Warp / Depth Dive ----
  _renderWarp(c, w, h, dt, st) {
    const dpr = this._dpr;
    const cx = st.focusX * w;
    const cy = st.focusY * h;
    const diag = Math.hypot(w, h);
    const entering = st.direction === 'enter';

    // 1. Deep observatory veil — smoothly rises over outgoing sky, holds opaque, dissolves on arrival
    const veilAlpha = st.phase === 'in'
      ? clamp(easeInOutCubic(st.p) * 1.06, 0, 1)
      : st.phase === 'hold'
        ? 1
        : clamp(1 - easeInOutCubic(st.p), 0, 1);

    if (veilAlpha > 0.004) {
      c.fillStyle = rgba(GROUND_RGB, veilAlpha);
      c.fillRect(0, 0, w, h);
    }

    // 2. Subtle deep-nebula depth glow anchored at the vanishing point
    const glowA = st.cover * (0.28 + 0.22 * st.velocity);
    if (glowA > 0.005) {
      const rg = c.createRadialGradient(cx, cy, 0, cx, cy, diag * 0.42);
      rg.addColorStop(0, `rgba(242, 184, 75, ${(0.075 * glowA).toFixed(3)})`);
      rg.addColorStop(0.24, `rgba(116, 154, 224, ${(0.085 * glowA).toFixed(3)})`);
      rg.addColorStop(0.65, `rgba(18, 28, 52, ${(0.07 * glowA).toFixed(3)})`);
      rg.addColorStop(1, 'rgba(5, 7, 11, 0)');
      c.fillStyle = rg;
      c.fillRect(0, 0, w, h);
    }

    // 3. Advance & draw radial parallax starlight streaks
    const baseSpeed = entering ? 0.82 : 0.72;
    const speed = baseSpeed * (0.14 + 0.86 * st.velocity);
    const streakFactor = (entering ? 0.145 : 0.11) * st.velocity;
    const fovScale = diag * 0.56;
    const starVis = st.phase === 'in'
      ? easeOutCubic(clamp(st.p * 1.35, 0, 1))
      : st.phase === 'out'
        ? 1 - easeInOutCubic(st.p)
        : 1;

    c.save();
    c.lineCap = 'round';
    for (let i = 0; i < this._warpStars.length; i++) {
      const s = this._warpStars[i];
      const layerMul = s.layer === 0 ? 1.25 : s.layer === 1 ? 0.92 : 0.66;
      const dz = dt * speed * layerMul;

      if (entering) {
        s.z -= dz;
        if (s.z <= 0.06) s.z += 0.94;
      } else {
        s.z += dz;
        if (s.z >= 1.0) s.z -= 0.94;
      }

      const zHead = s.z;
      const zTail = entering
        ? Math.min(1.04, zHead + streakFactor * layerMul * (0.55 + 0.45 * (1 - zHead)))
        : Math.max(0.05, zHead - streakFactor * layerMul * (0.55 + 0.45 * (1 - zHead)));

      const rHead = (s.radius * fovScale) / zHead;
      const rTail = (s.radius * fovScale) / zTail;

      const x1 = cx + s.cos * rHead;
      const y1 = cy + s.sin * rHead;
      const x0 = cx + s.cos * rTail;
      const y0 = cy + s.sin * rTail;

      if ((x1 < -60 && x0 < -60) || (x1 > w + 60 && x0 > w + 60) || (y1 < -60 && y0 < -60) || (y1 > h + 60 && y0 > h + 60)) {
        continue;
      }

      // Smoothly fade stars near far clipping plane (z -> 1) and very close to camera (z -> 0.06)
      const depthFade = clamp((1.0 - zHead) * 2.4, 0, 1) * clamp((zHead - 0.06) * 6.5, 0, 1);
      const a = s.alpha * depthFade * starVis;
      if (a < 0.015) continue;

      const lineLen = Math.hypot(x1 - x0, y1 - y0);
      const width = s.size * dpr * (0.55 + 0.7 * (1 - zHead));

      if (lineLen > 1.8 * dpr) {
        const grad = c.createLinearGradient(x0, y0, x1, y1);
        grad.addColorStop(0, rgba(s.col, 0));
        grad.addColorStop(0.55, rgba(s.col, a * 0.42));
        grad.addColorStop(1, rgba(s.col, a));
        c.strokeStyle = grad;
        c.lineWidth = Math.max(0.8 * dpr, width);
        c.beginPath();
        c.moveTo(x0, y0);
        c.lineTo(x1, y1);
        c.stroke();
      }

      // Crisp star core at leading edge
      c.fillStyle = rgba(s.col, Math.min(1, a * 1.15));
      c.beginPath();
      c.arc(x1, y1, Math.max(0.75 * dpr, width * 0.62), 0, TAU);
      c.fill();

      // Soft warm/spectral bloom on brighter foreground stars
      if (s.size > 1.9 && zHead < 0.55 && a > 0.35) {
        const hr = width * 3.4;
        const hg = c.createRadialGradient(x1, y1, 0, x1, y1, hr);
        hg.addColorStop(0, rgba(s.col, a * 0.32));
        hg.addColorStop(1, rgba(s.col, 0));
        c.fillStyle = hg;
        c.beginPath();
        c.arc(x1, y1, hr, 0, TAU);
        c.fill();
      }
    }
    c.restore();

    // 4. Subtle peripheral vignette to frame the depth dive
    if (st.cover > 0.02) {
      const vig = c.createRadialGradient(cx, cy, diag * 0.16, cx, cy, diag * 0.68);
      vig.addColorStop(0, 'rgba(5, 7, 11, 0)');
      vig.addColorStop(1, `rgba(5, 7, 11, ${(0.55 * st.cover).toFixed(3)})`);
      c.fillStyle = vig;
      c.fillRect(0, 0, w, h);
    }

    drawCaption(c, w, h, dpr, st);
  }

  // ---- Mode 2: Aperture / Optical Focus Pull ----
  _renderAperture(c, w, h, st) {
    const dpr = this._dpr;
    const cx = st.focusX * w;
    const cy = st.focusY * h;
    const minDim = Math.min(w, h);
    const maxR = Math.hypot(Math.max(cx, w - cx), Math.max(cy, h - cy)) * 1.12;
    const holdR = minDim * (st.direction === 'enter' ? 0.21 : 0.24);
    const breath = 1 + 0.022 * Math.sin(st.clock * 2.4);

    let apertureR;
    let backdropAlpha;
    let defocus; // 0 = razor sharp, 1 = soft optical bokeh
    let ringAlpha;
    let scaleK;

    if (st.phase === 'in') {
      const e = easeInOutCubic(st.p);
      apertureR = lerp(maxR * 0.92, holdR, e);
      backdropAlpha = easeInOutCubic(clamp(st.p * 1.15, 0, 1));
      defocus = easeInOutCubic(st.p);
      ringAlpha = easeOutCubic(clamp((st.p - 0.15) / 0.85, 0, 1));
      scaleK = st.direction === 'enter' ? lerp(0.92, 1.0, e) : lerp(1.08, 1.0, e);
    } else if (st.phase === 'hold') {
      apertureR = holdR * breath;
      backdropAlpha = 1;
      defocus = 0.88 + 0.12 * Math.sin(st.clock * 1.9);
      ringAlpha = 1;
      scaleK = 1.0 + 0.012 * Math.sin(st.clock * 1.4);
    } else {
      const e = easeOutQuint(st.p);
      apertureR = lerp(holdR, maxR * 1.18, e);
      backdropAlpha = 1 - easeInOutCubic(st.p);
      defocus = 1 - easeOutCubic(st.p);
      ringAlpha = 1 - easeOutCubic(clamp(st.p * 1.65, 0, 1));
      scaleK = st.direction === 'enter' ? lerp(1.0, 1.18, e) : lerp(1.0, 0.88, e);
    }

    // 1. Deep optical darkfield cover (full opaque during hold so underlying scene swap is invisible)
    if (backdropAlpha > 0.004) {
      c.fillStyle = rgba(GROUND_RGB, backdropAlpha);
      c.fillRect(0, 0, w, h);
    }

    // 2. Subtle optical glass illumination inside the aperture
    if (backdropAlpha > 0.01) {
      const innerG = c.createRadialGradient(cx, cy, 0, cx, cy, apertureR * 1.35);
      innerG.addColorStop(0, `rgba(22, 32, 54, ${(0.32 * backdropAlpha).toFixed(3)})`);
      innerG.addColorStop(0.55, `rgba(11, 16, 28, ${(0.18 * backdropAlpha).toFixed(3)})`);
      innerG.addColorStop(1, 'rgba(5, 7, 11, 0)');
      c.fillStyle = innerG;
      c.fillRect(0, 0, w, h);
    }

    // 3. Optical depth-of-field bokeh starfield (snaps from soft bokeh discs to pinpoint stars on exit)
    const starVis = st.phase === 'in'
      ? easeInOutCubic(clamp(st.p * 1.2, 0, 1))
      : st.phase === 'out'
        ? 1 - easeInOutCubic(st.p)
        : 1;

    if (starVis > 0.01) {
      const fieldR = minDim * 0.72 * scaleK;
      const rot = st.clock * (st.direction === 'enter' ? 0.035 : -0.035);
      const cosR = Math.cos(rot), sinR = Math.sin(rot);

      c.save();
      for (let i = 0; i < this._bokehStars.length; i++) {
        const s = this._bokehStars[i];
        const rx = s.cos * cosR - s.sin * sinR;
        const ry = s.cos * sinR + s.sin * cosR;
        const px = cx + rx * s.dist * fieldR;
        const py = cy + ry * s.dist * fieldR;
        if (px < -40 || px > w + 40 || py < -40 || py > h + 40) continue;

        const dFromCenter = Math.hypot(px - cx, py - cy);
        // Stars outside the active iris soften & dim gracefully
        const irisMask = clamp(1.25 - Math.max(0, dFromCenter - apertureR * 0.9) / Math.max(1, apertureR * 0.75), 0.14, 1);
        const tw = 0.85 + 0.15 * Math.sin(st.clock * 2.2 + s.phase);
        const a = s.alpha * starVis * irisMask * tw;
        if (a < 0.015) continue;

        const blurAmt = defocus * s.depth;
        const discR = (s.size + blurAmt * s.bokehMul) * dpr;

        if (blurAmt > 0.18) {
          // Soft circular optical bokeh disc with faint specular rim
          const bg = c.createRadialGradient(px, py, discR * 0.15, px, py, discR);
          bg.addColorStop(0, rgba(s.col, a * (0.28 / (0.6 + blurAmt))));
          bg.addColorStop(0.76, rgba(s.col, a * (0.36 / (0.7 + blurAmt))));
          bg.addColorStop(0.92, rgba(s.col, a * (0.24 / (0.7 + blurAmt))));
          bg.addColorStop(1, rgba(s.col, 0));
          c.fillStyle = bg;
          c.beginPath();
          c.arc(px, py, discR, 0, TAU);
          c.fill();
        } else {
          c.fillStyle = rgba(s.col, a);
          c.beginPath();
          c.arc(px, py, Math.max(0.8 * dpr, s.size * dpr * 0.8), 0, TAU);
          c.fill();
        }
      }
      c.restore();
    }

    // 4. Outer iris vignette curtain (darkens outside the active optical aperture)
    const curtainA = st.phase === 'out' ? (1 - easeInOutCubic(st.p)) * 0.95 : clamp(backdropAlpha * 0.94, 0, 0.94);
    if (curtainA > 0.01) {
      const innerEdge = Math.max(1, apertureR * 0.88);
      const outerEdge = Math.max(innerEdge + 2, apertureR * 1.38);
      const irisG = c.createRadialGradient(cx, cy, innerEdge, cx, cy, outerEdge);
      irisG.addColorStop(0, 'rgba(5, 7, 11, 0)');
      irisG.addColorStop(0.65, `rgba(5, 7, 11, ${(curtainA * 0.72).toFixed(3)})`);
      irisG.addColorStop(1, `rgba(5, 7, 11, ${curtainA.toFixed(3)})`);
      c.fillStyle = irisG;
      c.fillRect(0, 0, w, h);
    }

    // 5. Precision telescope optics: hairline iris ring, vernier ticks, cardinal reticle & subtle gold rim glow
    if (ringAlpha > 0.01) {
      c.save();
      c.translate(cx, cy);

      // Soft warm rim halo right along the aperture edge
      const rim = c.createRadialGradient(0, 0, Math.max(1, apertureR - 16 * dpr), 0, 0, apertureR + 22 * dpr);
      rim.addColorStop(0, 'rgba(242, 184, 75, 0)');
      rim.addColorStop(0.45, `rgba(242, 184, 75, ${(0.11 * ringAlpha).toFixed(3)})`);
      rim.addColorStop(1, 'rgba(242, 184, 75, 0)');
      c.fillStyle = rim;
      c.beginPath();
      c.arc(0, 0, apertureR + 22 * dpr, 0, TAU);
      c.fill();

      // Primary fine golden iris circle
      c.strokeStyle = `rgba(242, 184, 75, ${(0.52 * ringAlpha).toFixed(3)})`;
      c.lineWidth = 1.2 * dpr;
      c.beginPath();
      c.arc(0, 0, apertureR, 0, TAU);
      c.stroke();

      // Secondary delicate inner focus ring (counter-drifts slightly during focus lock)
      const innerRingR = apertureR * (0.86 + 0.015 * Math.cos(st.clock * 2.4));
      c.strokeStyle = `rgba(233, 230, 223, ${(0.16 * ringAlpha).toFixed(3)})`;
      c.lineWidth = 0.85 * dpr;
      c.beginPath();
      c.arc(0, 0, innerRingR, 0, TAU);
      c.stroke();

      // Slowly rotating vernier degree ticks around the perimeter
      const tickRot = st.clock * (st.direction === 'enter' ? 0.09 : -0.09);
      const tickCount = 72;
      c.lineWidth = 1 * dpr;
      for (let i = 0; i < tickCount; i++) {
        const ang = tickRot + (i / tickCount) * TAU;
        const major = i % 9 === 0;
        const r0 = apertureR + (major ? 2 : 3) * dpr;
        const r1 = apertureR + (major ? 10 : 6) * dpr;
        c.strokeStyle = major
          ? `rgba(242, 184, 75, ${(0.52 * ringAlpha).toFixed(3)})`
          : `rgba(233, 230, 223, ${(0.18 * ringAlpha).toFixed(3)})`;
        c.beginPath();
        c.moveTo(Math.cos(ang) * r0, Math.sin(ang) * r0);
        c.lineTo(Math.cos(ang) * r1, Math.sin(ang) * r1);
        c.stroke();
      }

      // Delicate cardinal optical focus brackets (gapped around center)
      const gap = Math.max(12 * dpr, apertureR * 0.11);
      const arm = Math.max(22 * dpr, apertureR * 0.2);
      c.strokeStyle = `rgba(242, 184, 75, ${(0.44 * ringAlpha).toFixed(3)})`;
      c.lineWidth = 1.1 * dpr;
      for (let k = 0; k < 4; k++) {
        const a = k * (Math.PI / 2);
        const ca = Math.cos(a), sa = Math.sin(a);
        c.beginPath();
        c.moveTo(ca * gap, sa * gap);
        c.lineTo(ca * arm, sa * arm);
        c.stroke();
      }

      // Tiny central lock dot
      c.fillStyle = `rgba(242, 184, 75, ${(0.65 * ringAlpha).toFixed(3)})`;
      c.beginPath();
      c.arc(0, 0, 1.8 * dpr, 0, TAU);
      c.fill();

      c.restore();
    }

    drawCaption(c, w, h, dpr, st);
  }
}
