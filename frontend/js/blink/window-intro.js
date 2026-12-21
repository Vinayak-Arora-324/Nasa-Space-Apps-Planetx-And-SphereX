// Cutout Diorama window-to-sky intro ("Push Thru + Ascent"): zero-latency Canvas2D entrance with 6 parallax depth planes,
// localized solar-phase lighting (night / twilight / sunrise / sunny day / golden sunset), live local weather animations
// (sunbeams, clouds, overcast, fog, rain & glass droplets, thunderstorm, snow), and an upward ascent above Earth's atmosphere
// that reveals the real sky directly overhead at the user's location.
import { clamp, lerp } from './util.js';
import {
  WEATHER_KINDS,
  computeSolarProfile,
  drawAscentAtmosphere,
  drawExteriorWeather,
  drawFogLayer,
  drawGlassWeather,
  drawSolarBackplate,
  drawSunbeamsAndMotes,
  mixRgb,
  parseIntroOverrides,
  rgbCss,
  stormFlashAmount,
} from './window-weather.js';

export { WEATHER_KINDS, computeSolarProfile, parseIntroOverrides };

export const MIN_HOLD_MS = 950;
export const MAX_WAIT_MS = 3800;
export const PAN_DURATION_S = 6.2;
const SLOW_PACE = 0.52;
const FAST_PACE = 2.6;
const PUSH_END_T = 0.74;
const ASCENT_START_T = 0.44;
const PUSH_MAP = [0, 0.35, 2.55, 2.95, 3.85, 4.45];

export function easeInOutCubic(x) {
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

export function shouldRunIntro(search = '', reduceMotion = false) {
  if (reduceMotion) return false;
  const q = new URLSearchParams(search);
  const flag = q.get('intro');
  if (flag === '1' || flag === 'true') return true;
  if (flag === '0' || flag === 'false') return false;
  if (q.has('ra') || q.has('look') || q.get('from') === '3d') return false;
  return true;
}

export function pushLayerTransform(depth, e) {
  const scale = 1 + PUSH_MAP[depth] * Math.pow(e, 1.45);
  const ty = depth === 4 ? 0.24 * e : depth === 3 ? 0.14 * e : 0;
  let alpha = 1;
  if (depth >= 4) alpha = Math.max(0, 1 - Math.max(0, (e - 0.40) / 0.34));
  else if (depth >= 2) alpha = Math.max(0, 1 - Math.max(0, (e - 0.58) / 0.36));
  else if (depth === 1) alpha = Math.max(0, 1 - Math.max(0, (e - 0.42) / 0.44));
  return { scale, ty, alpha };
}

export function createIntroState(startMs = 0) {
  return {
    phase: 'hold', // 'hold' | 'pan' | 'done'
    t: 0,
    clock: 0,
    startMs,
    fastForward: false,
    skyFade: 0,
    dayK: 0,
    // Localized solar + weather state (smoothly interpolated from targets so late network updates never pop)
    sunAlt: -20,
    sunAz: 0,
    targetSunAlt: -20,
    targetSunAz: 0,
    weatherKind: 'clear',
    cloudCover: 0,
    targetCloudCover: 0,
    weatherIntensity: 0,
    targetWeatherIntensity: 0,
    windSpeed: 8,
    targetWindSpeed: 8,
  };
}

export function stepIntroClock(st, dt, { ready = false, tilesReady = false, nowMs = 0 } = {}) {
  st.clock += dt;
  const targetFade = ready ? 1 : 0;
  st.skyFade = clamp(st.skyFade + (targetFade - st.skyFade) * Math.min(1, dt * 4.5), 0, 1);

  // Smoothly blend solar & weather values if async location/weather updates arrive during hold/pan
  const kEnv = Math.min(1, dt * 3.8);
  st.sunAlt = lerp(st.sunAlt, st.targetSunAlt, kEnv);
  st.sunAz = lerp(st.sunAz, st.targetSunAz, kEnv);
  st.cloudCover = lerp(st.cloudCover, st.targetCloudCover, kEnv);
  st.weatherIntensity = lerp(st.weatherIntensity, st.targetWeatherIntensity, kEnv);
  st.windSpeed = lerp(st.windSpeed, st.targetWindSpeed, kEnv);

  if (st.phase === 'hold') {
    const elapsed = nowMs - st.startMs;
    const readyToPan = (elapsed >= MIN_HOLD_MS && ready && tilesReady) || elapsed >= MAX_WAIT_MS;
    if (st.fastForward || readyToPan) st.phase = 'pan';
  }

  if (st.phase === 'pan') {
    let speed = 1;
    if (st.fastForward) speed = FAST_PACE;
    else if (!tilesReady && st.t < 0.34) speed = SLOW_PACE;
    st.t = Math.min(1, st.t + (dt / PAN_DURATION_S) * speed);
    if (st.t >= 1) st.phase = 'done';
  }

  const e = easeInOutCubic(st.t);
  const pushE = easeInOutCubic(clamp(st.t / PUSH_END_T, 0, 1));
  const ascentP = clamp((st.t - ASCENT_START_T) / (1 - ASCENT_START_T), 0, 1);
  return {
    e,
    pushE,
    ascentP,
    done: st.phase === 'done',
    stageScale: 1.07 - 0.07 * e,
    stageBlur: 0,
    uiReveal: st.phase === 'done' ? 1 : clamp((st.t - 0.78) / 0.20, 0, 1),
  };
}

function mulberry32(seed) {
  return function () {
    let t = (seed += 0x6D2B79F5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Precompute deterministic rooftop skyline & fallback window stars once at module load
const BUILDINGS = (() => {
  const rng = mulberry32(20261218), list = [];
  let bx = -0.1;
  while (bx < 1.15) {
    const bw = 0.032 + rng() * 0.055, bh = 0.045 + rng() * 0.105;
    const hasDome = rng() > 0.84, hasTower = rng() > 0.86, wins = [];
    const cols = Math.max(1, Math.floor(bw * 95)), rows = Math.max(1, Math.floor(bh * 75));
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (rng() > 0.68) wins.push({ rx: (c + 0.5) / cols, ry: (r + 0.5) / rows, warm: rng() > 0.25, phase: rng() * Math.PI * 2 });
      }
    }
    list.push({ x: bx, w: bw, h: bh, hasDome, hasTower, wins });
    bx += bw * (0.82 + rng() * 0.25);
  }
  return list;
})();

const FALLBACK_STARS = (() => {
  const rng = mulberry32(42);
  return Array.from({ length: 90 }, () => ({ x: rng(), y: rng(), r: 0.5 + rng() * 1.1, a: 0.25 + rng() * 0.65, ph: rng() * Math.PI * 2 }));
})();

function getWindowRect(w, h) {
  const winW = Math.min(w * 0.62, h * 0.96), winH = h * 0.62;
  const x = (w - winW) * 0.5, y = h * 0.14;
  return { x, y, w: winW, h: winH, cx: w * 0.5, cy: y + winH * 0.46 };
}

function applyLayerTransform(c, w, h, tr, pivotY = 0.43) {
  const px = w * 0.5, py = h * pivotY;
  c.translate(px, py + tr.ty * h);
  c.scale(tr.scale, tr.scale);
  c.translate(-px, -py);
}

function fillWallAroundWindow(c, w, h, win, fillStyle) {
  c.fillStyle = fillStyle;
  const pad = Math.max(w, h) * 0.8;
  c.fillRect(-pad, -pad, w + pad * 2, win.y + pad);
  c.fillRect(-pad, win.y + win.h, w + pad * 2, h - (win.y + win.h) + pad);
  c.fillRect(-pad, win.y - 1, win.x + pad, win.h + 2);
  c.fillRect(win.x + win.w, win.y - 1, w - (win.x + win.w) + pad, win.h + 2);
}

export class WindowIntro {
  constructor(canvas, stage, { onDone = () => {}, onAscend = () => {} } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.stage = stage;
    this.onDone = onDone;
    this.onAscend = onAscend;
    this.state = createIntroState(performance.now());
    this.active = false;
    this.ready = false;
    this.tilesReady = false;
    this._onSkip = () => this.accelerate();
    this._onKey = (e) => {
      if (e.key === ' ' || e.key === 'Escape' || e.key === 'Enter') {
        e.preventDefault();
        this.accelerate();
      }
    };
    this._onResize = () => this.resize();
  }

  start() {
    if (this.active) return;
    this.active = true;
    // Preserve any pre-configured solar/weather environment set before start()
    const prev = this.state;
    this.state = createIntroState(performance.now());
    Object.assign(this.state, {
      sunAlt: prev.sunAlt, sunAz: prev.sunAz,
      targetSunAlt: prev.targetSunAlt, targetSunAz: prev.targetSunAz,
      weatherKind: prev.weatherKind,
      cloudCover: prev.cloudCover, targetCloudCover: prev.targetCloudCover,
      weatherIntensity: prev.weatherIntensity, targetWeatherIntensity: prev.targetWeatherIntensity,
      windSpeed: prev.windSpeed, targetWindSpeed: prev.targetWindSpeed,
      dayK: prev.dayK,
    });
    this.canvas.hidden = false;
    this.canvas.style.pointerEvents = 'auto';
    this.canvas.style.cursor = 'pointer';
    this.resize();
    window.addEventListener('resize', this._onResize);
    window.addEventListener('pointerdown', this._onSkip, { capture: true, passive: true });
    window.addEventListener('wheel', this._onSkip, { capture: true, passive: true });
    window.addEventListener('keydown', this._onKey, true);
    this.stage.style.transformOrigin = '50% 42%';
    this.stage.style.willChange = 'transform';
    this.frame(0, performance.now());
  }

  /** Update localized solar geometry and/or weather state (smoothly blended unless immediate=true). */
  setEnvironment({ sunAlt, sunAz, weatherKind, cloudCover, intensity, windSpeed, immediate = false } = {}) {
    const st = this.state;
    if (Number.isFinite(sunAlt)) {
      st.targetSunAlt = clamp(sunAlt, -90, 90);
      if (immediate) st.sunAlt = st.targetSunAlt;
      st.dayK = clamp((st.targetSunAlt + 8) / 14, 0, 1);
    }
    if (Number.isFinite(sunAz)) {
      st.targetSunAz = ((sunAz % 360) + 360) % 360;
      if (immediate) st.sunAz = st.targetSunAz;
    }
    if (weatherKind && WEATHER_KINDS.includes(weatherKind)) {
      st.weatherKind = weatherKind;
    }
    if (Number.isFinite(cloudCover)) {
      st.targetCloudCover = clamp(cloudCover, 0, 100);
      if (immediate) st.cloudCover = st.targetCloudCover;
    }
    if (Number.isFinite(intensity)) {
      st.targetWeatherIntensity = clamp(intensity, 0, 1);
      if (immediate) st.weatherIntensity = st.targetWeatherIntensity;
    }
    if (Number.isFinite(windSpeed)) {
      st.targetWindSpeed = Math.max(0, windSpeed);
      if (immediate) st.windSpeed = st.targetWindSpeed;
    }
  }

  setReady({ ready, tilesReady, dayK, sunAlt, sunAz, weather } = {}) {
    if (ready !== undefined) this.ready = !!ready;
    if (tilesReady !== undefined) this.tilesReady = !!tilesReady;
    if (Number.isFinite(sunAlt) || Number.isFinite(sunAz) || weather) {
      this.setEnvironment({
        sunAlt,
        sunAz,
        weatherKind: weather?.kind,
        cloudCover: weather?.cloudCover,
        intensity: weather?.intensity,
        windSpeed: weather?.windSpeed,
      });
    } else if (Number.isFinite(dayK)) {
      const clamped = clamp(dayK, 0, 1);
      this.state.dayK = clamped;
      this.state.targetSunAlt = lerp(-18, 36, clamped);
      if (this.state.clock === 0) this.state.sunAlt = this.state.targetSunAlt;
    }
  }

  accelerate() {
    if (!this.active) return;
    this.state.fastForward = true;
  }

  resize() {
    if (!this.active) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.25);
    const w = Math.max(1, Math.round(window.innerWidth * dpr));
    const h = Math.max(1, Math.round(window.innerHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  get uiReveal() {
    if (!this.active) return 1;
    return clamp((this.state.t - 0.78) / 0.20, 0, 1);
  }

  finish() {
    if (!this.active) return;
    this.active = false;
    window.removeEventListener('resize', this._onResize);
    window.removeEventListener('pointerdown', this._onSkip, true);
    window.removeEventListener('wheel', this._onSkip, true);
    window.removeEventListener('keydown', this._onKey, true);
    this.stage.style.transform = '';
    this.stage.style.filter = '';
    this.stage.style.transformOrigin = '';
    this.stage.style.willChange = '';
    this.canvas.hidden = true;
    this.canvas.style.pointerEvents = 'none';
    this.canvas.style.cursor = '';
    this.canvas.width = 0;
    this.canvas.height = 0;
    this.onDone();
  }

  frame(dt, nowMs) {
    if (!this.active) return;
    const step = stepIntroClock(this.state, dt, { ready: this.ready, tilesReady: this.tilesReady, nowMs });
    if (step.ascentP > 0) this.onAscend(step.ascentP);
    if (step.done) {
      this.onAscend(1);
      this.finish();
      return;
    }
    if (this.state.t >= 0.62 && this.canvas.style.pointerEvents !== 'none') {
      this.canvas.style.pointerEvents = 'none';
      this.canvas.style.cursor = '';
    }
    this.stage.style.transform = `translateZ(0) scale(${step.stageScale.toFixed(4)})`;
    this._render(step.pushE, step.ascentP, this.state.clock, this.state.skyFade);
  }

  _render(pushE, ascentP, time, skyFade) {
    const c = this.ctx, w = this.canvas.width, h = this.canvas.height;
    if (!w || !h) return;
    const st = this.state;
    const win = getWindowRect(w, h), s = h * 0.0018;
    const weather = {
      kind: st.weatherKind,
      cloudCover: st.cloudCover,
      intensity: st.weatherIntensity,
      windSpeed: st.windSpeed,
    };
    const profile = computeSolarProfile({
      sunAlt: st.sunAlt,
      sunAz: st.sunAz,
      weatherKind: weather.kind,
      cloudCover: weather.cloudCover,
      intensity: weather.intensity,
      windSpeed: weather.windSpeed,
    });
    const warmth = profile.lampWarmth;
    const flash = stormFlashAmount(time, weather.kind);
    const haze = 1.0;

    c.clearRect(0, 0, w, h);

    // L0: Zero-latency localized sky backplate + solar corona bloom inside window
    const trBack = pushLayerTransform(2, pushE);
    if (trBack.alpha > 0.005) {
      c.save();
      c.globalAlpha = trBack.alpha;
      applyLayerTransform(c, w, h, trBack);
      drawSolarBackplate(c, win, s, time, profile, FALLBACK_STARS, skyFade, ascentP);
      c.restore();
    }

    // L1: Localized exterior weather (clouds, fog, rain streaks, snow, storm flashes) + distant rooftop skyline
    this._drawHorizonAndWeather(c, w, h, win, s, pushE, ascentP, time, haze, profile, weather, flash);

    // L2: Room wall cutout + sculpted window casement + angled French sashes + glass sheen & rain/frost
    const trWin = pushLayerTransform(2, pushE);
    if (trWin.alpha > 0.005) {
      c.save();
      c.globalAlpha = trWin.alpha;
      applyLayerTransform(c, w, h, trWin);

      const wallCol = flash > 0.05 ? mixRgb(profile.wall, [90, 108, 138], flash * 0.35) : profile.wall;
      fillWallAroundWindow(c, w, h, win, rgbCss(wallCol));

      // Soft angled window glass sheen (warmer in sunrise/sunset/daylight)
      const sheen = c.createLinearGradient(win.x, win.y, win.x + win.w, win.y + win.h);
      const sheenTop = profile.goldenK > 0.25 ? profile.sunColor : [140, 175, 225];
      sheen.addColorStop(0, rgbCss(sheenTop, (0.09 + 0.05 * profile.sunlightStrength) * haze));
      sheen.addColorStop(0.45, 'rgba(140, 175, 225, 0)');
      sheen.addColorStop(1, `rgba(242, 184, 75, ${(0.06 * haze * warmth).toFixed(3)})`);
      c.fillStyle = sheen;
      c.fillRect(win.x, win.y, win.w, win.h);

      // Weather directly on the window glass (raindrops & sliding streaks in rain/storm, corner frost in snow)
      drawGlassWeather(c, win, s, time, profile, weather, flash);

      // Subtle edge vignette around glass aperture (softer during bright daytime)
      const vig = c.createRadialGradient(win.cx, win.cy, win.w * 0.26, win.cx, win.cy, win.w * 0.72);
      vig.addColorStop(0, 'rgba(5, 7, 11, 0)');
      vig.addColorStop(1, `rgba(5, 7, 11, ${(lerp(0.34, 0.14, profile.roomLight) * haze).toFixed(3)})`);
      c.fillStyle = vig;
      c.fillRect(win.x, win.y, win.w, win.h);

      // Deep sculpted window casement bevels
      const bw = win.w * 0.028;
      const caseCol = flash > 0.05 ? mixRgb(profile.casement, [160, 180, 214], flash * 0.4) : profile.casement;
      const caseLit = flash > 0.05 ? mixRgb(profile.casementLit, [196, 214, 244], flash * 0.45) : profile.casementLit;
      c.fillStyle = rgbCss(caseCol);
      c.fillRect(win.x - bw, win.y - bw, win.w + bw * 2, bw);
      c.fillRect(win.x - bw, win.y, bw, win.h);
      c.fillStyle = rgbCss(caseLit);
      c.fillRect(win.x + win.w, win.y, bw, win.h);

      // Open French window sashes angled slightly inward
      c.fillStyle = rgbCss(profile.sash);
      c.beginPath();
      c.moveTo(win.x, win.y);
      c.lineTo(win.x + win.w * 0.075, win.y + win.h * 0.035);
      c.lineTo(win.x + win.w * 0.075, win.y + win.h * 0.965);
      c.lineTo(win.x, win.y + win.h);
      c.closePath();
      c.fill();

      c.beginPath();
      c.moveTo(win.x + win.w, win.y);
      c.lineTo(win.x + win.w * 0.925, win.y + win.h * 0.035);
      c.lineTo(win.x + win.w * 0.925, win.y + win.h * 0.965);
      c.lineTo(win.x + win.w, win.y + win.h);
      c.closePath();
      c.fill();

      const rimCol = profile.sunlightStrength > 0.35 ? profile.sunColor : [242, 184, 75];
      const rimA = Math.max(0.32 * warmth, 0.48 * profile.sunlightStrength);
      c.fillStyle = rgbCss(rimCol, rimA);
      c.fillRect(win.x + win.w * 0.925, win.y + win.h * 0.035, Math.max(2, bw * 0.2), win.h * 0.93);
      c.restore();
    }

    // L3: Volumetric lamp glow + sunbeams + cutout sill props (ivy, lantern, telescope, cat)
    const trSill = pushLayerTransform(3, pushE);
    if (trSill.alpha > 0.005) {
      c.save();
      c.globalAlpha = trSill.alpha;
      applyLayerTransform(c, w, h, trSill);

      // Angled sun shafts & floating dust motes streaming in during sunny/golden-hour weather
      drawSunbeamsAndMotes(c, w, h, win, s, time, profile);

      const sillY = win.y + win.h, sillX = win.x - win.w * 0.14, sillW = win.w * 1.28;

      if (warmth > 0.12) {
        const cone = c.createRadialGradient(
          win.x + win.w * 0.04, sillY - 60 * s, 8 * s,
          win.x + win.w * 0.18, sillY - 10 * s, win.w * 0.52
        );
        cone.addColorStop(0, `rgba(242, 184, 75, ${(0.38 * warmth).toFixed(3)})`);
        cone.addColorStop(0.45, `rgba(242, 184, 75, ${(0.12 * warmth).toFixed(3)})`);
        cone.addColorStop(1, 'rgba(242, 184, 75, 0)');
        c.fillStyle = cone;
        c.fillRect(sillX, sillY - 220 * s, sillW, 280 * s);
      }

      // Trailing ivy plant swaying with local wind speed
      const vineX = win.x + win.w * 0.88;
      const sway = Math.sin(time * (1.15 + 0.55 * profile.windFactor)) * (6 + 5.5 * profile.windFactor) * s;
      const ivyFill = rgbCss(mixRgb([21, 37, 36], [42, 74, 58], profile.roomLight));
      const ivyStem = rgbCss(mixRgb([27, 49, 46], [52, 88, 66], profile.roomLight));
      c.fillStyle = ivyFill;
      for (let v = 0; v < 3; v++) {
        const vx0 = vineX + (v - 1) * 18 * s, len = (75 + v * 28) * s;
        c.strokeStyle = ivyStem;
        c.lineWidth = 2.2 * s;
        c.beginPath();
        c.moveTo(vx0, win.y);
        c.quadraticCurveTo(vx0 + sway * 0.6, win.y + len * 0.5, vx0 + sway, win.y + len);
        c.stroke();
        for (let lf = 1; lf <= 5; lf++) {
          const frac = lf / 5, lx = vx0 + sway * frac, ly = win.y + len * frac;
          c.beginPath();
          c.ellipse(lx + (lf % 2 ? 7 : -7) * s, ly, 7 * s, 4 * s, lf % 2 ? 0.5 : -0.5, 0, Math.PI * 2);
          c.fill();
        }
      }

      // Observatory lantern on left sill (glowing warmly at night/rain/twilight, soft sunlit glass in clear daytime)
      const lx = win.x + win.w * 0.09;
      c.fillStyle = rgbCss(mixRgb([28, 34, 50], [56, 62, 76], profile.roomLight));
      c.beginPath();
      c.roundRect(lx - 18 * s, sillY - 62 * s, 36 * s, 62 * s, 6 * s);
      c.fill();
      c.fillStyle = warmth > 0.22
        ? `rgba(242, 184, 75, ${(0.35 + 0.65 * warmth).toFixed(3)})`
        : rgbCss(mixRgb([165, 194, 224], profile.sunColor, 0.35), 0.55);
      c.beginPath();
      c.roundRect(lx - 11 * s, sillY - 50 * s, 22 * s, 36 * s, 4 * s);
      c.fill();
      c.fillStyle = rgbCss(mixRgb([20, 25, 38], [46, 52, 66], profile.roomLight));
      c.beginPath();
      c.moveTo(lx - 22 * s, sillY - 60 * s);
      c.lineTo(lx, sillY - 78 * s);
      c.lineTo(lx + 22 * s, sillY - 60 * s);
      c.closePath();
      c.fill();

      // Silhouette telescope on right-center sill
      const tx = win.x + win.w * 0.70;
      const rimLight = profile.sunlightStrength > 0.35 ? profile.sunColor : [242, 184, 75];
      const rimStrength = Math.max(warmth, profile.sunlightStrength * 0.9);
      c.save();
      c.translate(tx, sillY);
      c.fillStyle = rgbCss(mixRgb([11, 15, 26], [30, 36, 50], profile.roomLight));
      c.beginPath();
      c.moveTo(-26 * s, 0); c.lineTo(-4 * s, -54 * s); c.lineTo(4 * s, -54 * s); c.lineTo(-18 * s, 0);
      c.moveTo(26 * s, 0); c.lineTo(4 * s, -54 * s); c.lineTo(-4 * s, -54 * s); c.lineTo(18 * s, 0);
      c.fill();
      c.translate(0, -60 * s);
      c.rotate(-2.55);
      c.fillStyle = rgbCss(mixRgb([19, 26, 44], [44, 52, 68], profile.roomLight));
      c.beginPath();
      c.roundRect(-34 * s, -10 * s, 128 * s, 20 * s, 6 * s);
      c.fill();
      c.fillStyle = rgbCss(rimLight, 0.65 * rimStrength);
      c.fillRect(-20 * s, 7 * s, 108 * s, 3 * s);
      c.restore();

      // Perched cat silhouette on right sill facing the sky
      const cx = win.x + win.w * 0.83;
      c.fillStyle = rgbCss(mixRgb([9, 12, 20], [26, 30, 42], profile.roomLight));
      c.beginPath();
      c.ellipse(cx, sillY - 24 * s, 20 * s, 28 * s, 0.1, 0, Math.PI * 2);
      c.fill();
      c.beginPath();
      c.arc(cx - 4 * s, sillY - 56 * s, 14 * s, 0, Math.PI * 2);
      c.fill();
      c.beginPath();
      c.moveTo(cx - 16 * s, sillY - 63 * s); c.lineTo(cx - 17 * s, sillY - 80 * s); c.lineTo(cx - 5 * s, sillY - 68 * s);
      c.moveTo(cx + 8 * s, sillY - 63 * s); c.lineTo(cx + 11 * s, sillY - 79 * s); c.lineTo(cx, sillY - 68 * s);
      c.fill();
      c.strokeStyle = rgbCss(rimLight, 0.7 * rimStrength);
      c.lineWidth = 2.2 * s;
      c.beginPath();
      c.arc(cx - 4 * s, sillY - 56 * s, 14 * s, Math.PI * 0.7, Math.PI * 1.35);
      c.stroke();

      // Solid wooden sill plane with warm/sunlit top reflection gradient (plus snow dust or wet sheen)
      const sillGrad = c.createLinearGradient(sillX, sillY, sillX + sillW, sillY);
      sillGrad.addColorStop(0, rgbCss(mixRgb([43, 34, 29], [96, 78, 66], profile.roomLight)));
      sillGrad.addColorStop(0.35, rgbCss(mixRgb([29, 27, 36], [76, 68, 66], profile.roomLight)));
      sillGrad.addColorStop(1, rgbCss(mixRgb([15, 19, 30], [52, 54, 64], profile.roomLight)));
      c.fillStyle = sillGrad;
      c.fillRect(sillX, sillY, sillW, h * 0.055);
      c.fillStyle = rgbCss(rimLight, 0.48 * rimStrength);
      c.fillRect(sillX, sillY, sillW * (0.55 + 0.35 * profile.sunlightStrength), 2.5 * s);

      if (weather.kind === 'snow') {
        c.fillStyle = `rgba(232, 240, 250, ${(0.35 + 0.25 * profile.dayK).toFixed(3)})`;
        c.beginPath();
        c.ellipse(win.x + win.w * 0.38, sillY + 1 * s, win.w * 0.26, 4.5 * s, 0, 0, Math.PI * 2);
        c.fill();
      } else if (weather.kind === 'rain' || weather.kind === 'storm') {
        c.fillStyle = `rgba(176, 206, 238, ${(0.22 + 0.14 * profile.dayK + 0.2 * flash).toFixed(3)})`;
        c.fillRect(win.x, sillY, win.w, 3.2 * s);
      }
      c.restore();
    }

    // L4: Foreground Study Desk + Seated Person + Laptop + Steaming Coffee + Notebook
    this._drawDeskAndPerson(c, w, h, win, pushE, time, profile);

    // L5: Deepest Foreground Curtain Drapes (swaying with local wind)
    const trRoom = pushLayerTransform(5, pushE);
    if (trRoom.alpha > 0.005) {
      c.save();
      c.globalAlpha = trRoom.alpha;
      applyLayerTransform(c, w, h, trRoom);
      const sway = Math.sin(time * (0.85 + 0.35 * profile.windFactor)) * w * (0.004 + 0.003 * profile.windFactor);
      c.fillStyle = rgbCss(profile.curtain);
      c.beginPath();
      c.moveTo(-w * 0.2, -h * 0.2);
      c.lineTo(win.x + win.w * 0.04, -h * 0.2);
      c.quadraticCurveTo(win.x - win.w * 0.04 + sway, h * 0.5, win.x + win.w * 0.03, h * 1.2);
      c.lineTo(-w * 0.2, h * 1.2);
      c.closePath();
      c.fill();

      c.beginPath();
      c.moveTo(w * 1.2, -h * 0.2);
      c.lineTo(win.x + win.w * 0.96, -h * 0.2);
      c.quadraticCurveTo(win.x + win.w * 1.04 - sway, h * 0.5, win.x + win.w * 0.97, h * 1.2);
      c.lineTo(w * 1.2, h * 1.2);
      c.closePath();
      c.fill();
      c.restore();
    }

    // Ascent above the atmosphere: high-altitude limb & parting clouds sweeping downward into space
    drawAscentAtmosphere(c, w, h, time, profile, weather, ascentP);
  }

  _drawHorizonAndWeather(c, w, h, win, s, pushE, ascentP, time, haze, profile, weather, flash) {
    const tr = pushLayerTransform(1, pushE);
    if (tr.alpha <= 0.005) return;
    c.save();
    c.globalAlpha = tr.alpha;
    applyLayerTransform(c, w, h, tr);

    // Exterior weather (clouds, fog, rain streaks, snow, storm flash)
    drawExteriorWeather(c, w, h, win, s, time, profile, weather, { ascentP, flash });

    const dropY = ascentP * h * 0.45;
    const baseY = win.y + win.h + h * 0.03 + dropY;
    const mistGrad = c.createLinearGradient(0, baseY - h * 0.22, 0, baseY);
    mistGrad.addColorStop(0, rgbCss(profile.skyHor, 0));
    const mistAlpha = clamp((0.40 * haze + 0.14 + (weather.kind === 'fog' ? 0.28 : 0)) * (1 - ascentP * 0.9), 0, 0.85);
    mistGrad.addColorStop(1, rgbCss(mixRgb([28, 38, 60], profile.skyHor, Math.max(profile.dayK, profile.goldenK * 0.8)), mistAlpha));
    c.fillStyle = mistGrad;
    c.fillRect(win.x - w * 0.2, baseY - h * 0.22, win.w + w * 0.4, h * 0.25);

    const bldgCol = rgbCss(flash > 0.05 ? mixRgb(profile.building, [120, 138, 168], flash * 0.35) : profile.building);
    const winLights = clamp(1 - profile.dayK * (1 - profile.gloom * 0.45) * 0.88, 0, 1) * (weather.kind === 'fog' ? 0.55 : 1);
    const warmWins = [], coolWins = [];
    for (const b of BUILDINGS) {
      const bx = win.x - win.w * 0.12 + b.x * (win.w * 1.24);
      const bw = b.w * win.w * 1.15;
      const bh = b.h * h * 1.15;
      const by = baseY - bh;

      c.fillStyle = bldgCol;
      c.fillRect(bx, by, bw, bh + h * 0.1);

      if (weather.kind === 'snow') {
        c.fillStyle = `rgba(226, 236, 248, ${(0.42 + 0.32 * profile.dayK).toFixed(3)})`;
        c.fillRect(bx, by - 1.2 * s, bw, Math.max(2, 2.8 * s));
      }
      if (b.hasDome) {
        c.beginPath();
        c.arc(bx + bw * 0.5, by, bw * 0.34, Math.PI, 0);
        c.fill();
      }
      if (b.hasTower) {
        const tx = Math.round(bx + bw * 0.5), th = h * 0.045;
        c.strokeStyle = 'rgba(110, 133, 178, 0.45)';
        c.lineWidth = Math.max(1, w / 1000);
        c.beginPath();
        c.moveTo(tx, by);
        c.lineTo(tx, by - th);
        c.stroke();
        if (Math.sin(time * 2.4 + b.x * 10) > 0.25) {
          c.fillStyle = '#FF7A6B';
          const dot = Math.max(2, w * 0.0022);
          c.fillRect(tx - dot * 0.5, by - th - dot * 0.5, dot, dot);
        }
      }
      if (winLights > 0.06) {
        for (const wn of b.wins) {
          (wn.warm ? warmWins : coolWins).push(bx + wn.rx * bw, by + wn.ry * bh * 0.85);
        }
      }
    }
    // Batched city window fills (2 passes instead of ~150 fillStyle switches per frame)
    if (winLights > 0.06) {
      const sz = Math.max(1.6, w * 0.002);
      const flick = 0.84 + 0.16 * Math.sin(time * 1.1);
      if (warmWins.length) {
        c.fillStyle = `rgba(242, 184, 75, ${(0.52 * flick * winLights).toFixed(3)})`;
        for (let i = 0; i < warmWins.length; i += 2) c.fillRect(warmWins[i], warmWins[i + 1], sz, sz);
      }
      if (coolWins.length) {
        c.fillStyle = `rgba(175, 198, 232, ${(0.34 * flick * winLights).toFixed(3)})`;
        for (let i = 0; i < coolWins.length; i += 2) c.fillRect(coolWins[i], coolWins[i + 1], sz, sz);
      }
    }
    // Foreground fog plumes rolling directly in front of the rooftops & window ledge
    if (weather.kind === 'fog') {
      drawFogLayer(c, w, h, win, time, profile, weather, { front: true, ascentP });
    }
    c.restore();
  }

  _drawDeskAndPerson(c, w, h, win, pushE, time, profile) {
    const tr = pushLayerTransform(4, pushE);
    if (tr.alpha <= 0.005) return;
    c.save();
    c.globalAlpha = tr.alpha;
    applyLayerTransform(c, w, h, tr);

    const warmth = profile.lampWarmth;
    const rl = profile.roomLight;
    const sunRim = profile.sunlightStrength;
    const keyRimCol = sunRim > 0.35 ? profile.sunColor : [242, 184, 75];
    const keyRimStrength = Math.max(warmth, sunRim * 0.9);
    const lapVis = lerp(1.0, 0.48, rl);

    const deskY = win.y + win.h + h * 0.07, s = h * 0.0018;
    const deskLeft = -w * 0.2, deskW = w * 1.4;
    const breathe = Math.sin(time * 1.45) * 1.7 * s;
    const lapFlicker = (0.93 + 0.07 * Math.sin(time * 2.3) * Math.cos(time * 0.85)) * lapVis;
    const px = win.x + win.w * 0.24, lapX = win.x + win.w * 0.455, mugX = win.x + win.w * 0.605;

    // 1. Foreground Study Desk Surface
    const deskGrad = c.createLinearGradient(win.x - w * 0.1, deskY, win.x + win.w * 1.1, deskY + h * 0.2);
    deskGrad.addColorStop(0, rgbCss(mixRgb([34, 26, 23], [82, 68, 58], rl)));
    deskGrad.addColorStop(0.32, rgbCss(mixRgb([20, 23, 36], [58, 56, 62], rl)));
    deskGrad.addColorStop(0.62, rgbCss(mixRgb([16, 21, 34], [48, 50, 60], rl)));
    deskGrad.addColorStop(1, rgbCss(mixRgb([9, 12, 20], [34, 38, 48], rl)));
    c.fillStyle = deskGrad;
    c.fillRect(deskLeft, deskY, deskW, h * 0.45);

    c.fillStyle = rgbCss(keyRimCol, 0.42 * keyRimStrength);
    c.fillRect(deskLeft, deskY, win.x + win.w * (0.36 + 0.36 * sunRim) - deskLeft, 2.2 * s);
    const deskBlue = c.createLinearGradient(lapX - 90 * s, deskY, lapX + 85 * s, deskY);
    deskBlue.addColorStop(0, 'rgba(138, 184, 245, 0)');
    deskBlue.addColorStop(0.5, `rgba(155, 200, 255, ${(0.38 * lapFlicker).toFixed(3)})`);
    deskBlue.addColorStop(1, 'rgba(138, 184, 245, 0)');
    c.fillStyle = deskBlue;
    c.fillRect(lapX - 90 * s, deskY, 175 * s, 12 * s);

    // 2. Soft Volumetric Laptop Glow radiating toward the person
    const glow = c.createRadialGradient(lapX - 6 * s, deskY - 36 * s, 4 * s, lapX - 38 * s, deskY - 56 * s, 145 * s);
    glow.addColorStop(0, `rgba(165, 208, 255, ${(0.32 * lapFlicker).toFixed(3)})`);
    glow.addColorStop(0.42, `rgba(115, 162, 232, ${(0.13 * lapFlicker).toFixed(3)})`);
    glow.addColorStop(1, 'rgba(90, 130, 200, 0)');
    c.fillStyle = glow;
    c.fillRect(px - 80 * s, deskY - 190 * s, 320 * s, 210 * s);

    // 3. Cozy Study Chair Back
    c.fillStyle = rgbCss(mixRgb([7, 10, 18], [26, 30, 42], rl));
    c.beginPath();
    c.moveTo(px - 66 * s, deskY + 95 * s);
    c.quadraticCurveTo(px - 74 * s, deskY + 8 * s, px - 56 * s, deskY - 34 * s);
    c.quadraticCurveTo(px - 44 * s, deskY - 40 * s, px - 36 * s, deskY - 24 * s);
    c.lineTo(px - 26 * s, deskY + 95 * s);
    c.closePath();
    c.fill();
    c.strokeStyle = rgbCss(keyRimCol, 0.42 * keyRimStrength);
    c.lineWidth = 2.0 * s;
    c.beginPath();
    c.moveTo(px - 66 * s, deskY + 38 * s);
    c.quadraticCurveTo(px - 72 * s, deskY + 4 * s, px - 56 * s, deskY - 34 * s);
    c.stroke();

    // 4. Seated Person (3/4 back-side view looking up & out at the sky)
    c.save();
    c.translate(px, deskY);

    c.fillStyle = rgbCss(mixRgb([14, 20, 34], [38, 46, 62], rl));
    c.beginPath();
    c.moveTo(14 * s, -20 * s + breathe * 0.5);
    c.quadraticCurveTo(48 * s, -16 * s, 72 * s, -4 * s);
    c.quadraticCurveTo(78 * s, 2 * s, 70 * s, 6 * s);
    c.lineTo(14 * s, 4 * s);
    c.closePath();
    c.fill();
    c.strokeStyle = `rgba(165, 208, 255, ${(0.52 * lapFlicker).toFixed(3)})`;
    c.lineWidth = 1.8 * s;
    c.beginPath();
    c.moveTo(28 * s, -15 * s);
    c.quadraticCurveTo(52 * s, -12 * s, 72 * s, -4 * s);
    c.stroke();

    // Torso / Cozy Oversized Hoodie
    c.fillStyle = rgbCss(mixRgb([11, 16, 28], [34, 42, 58], rl));
    c.beginPath();
    c.moveTo(-46 * s, 95 * s);
    c.quadraticCurveTo(-50 * s, 10 * s, -36 * s, -42 * s + breathe);
    c.quadraticCurveTo(-24 * s, -68 * s + breathe, 4 * s, -68 * s + breathe);
    c.quadraticCurveTo(28 * s, -65 * s + breathe, 36 * s, -36 * s + breathe);
    c.quadraticCurveTo(44 * s, 6 * s, 32 * s, 95 * s);
    c.closePath();
    c.fill();

    // Draped hoodie collar
    c.fillStyle = rgbCss(mixRgb([18, 25, 43], [46, 56, 74], rl));
    c.beginPath();
    c.moveTo(-30 * s, -54 * s + breathe);
    c.quadraticCurveTo(-16 * s, -74 * s + breathe, 6 * s, -69 * s + breathe);
    c.quadraticCurveTo(18 * s, -64 * s + breathe, 14 * s, -52 * s + breathe);
    c.quadraticCurveTo(-6 * s, -44 * s + breathe, -30 * s, -54 * s + breathe);
    c.closePath();
    c.fill();

    // Warm amber / sunlight rim-light along left back & shoulder
    c.strokeStyle = rgbCss(keyRimCol, 0.72 * keyRimStrength);
    c.lineWidth = 2.6 * s;
    c.lineCap = 'round';
    c.beginPath();
    c.moveTo(-44 * s, 24 * s);
    c.quadraticCurveTo(-45 * s, -18 * s, -34 * s, -46 * s + breathe);
    c.quadraticCurveTo(-26 * s, -62 * s + breathe, -12 * s, -68 * s + breathe);
    c.stroke();

    // Cool blue laptop / daylight rim-light along front chest
    c.strokeStyle = sunRim > 0.4 ? rgbCss(profile.sunColor, 0.55 * sunRim) : `rgba(155, 200, 255, ${(0.58 * lapFlicker).toFixed(3)})`;
    c.lineWidth = 2.2 * s;
    c.beginPath();
    c.moveTo(16 * s, -62 * s + breathe);
    c.quadraticCurveTo(32 * s, -48 * s + breathe, 36 * s, -22 * s + breathe * 0.6);
    c.stroke();

    // Near arm resting casually along desk edge
    c.fillStyle = rgbCss(mixRgb([9, 13, 23], [28, 34, 48], rl));
    c.beginPath();
    c.moveTo(-26 * s, -34 * s + breathe * 0.7);
    c.quadraticCurveTo(-34 * s, 2 * s, -6 * s, 14 * s);
    c.quadraticCurveTo(22 * s, 20 * s, 46 * s, 12 * s);
    c.quadraticCurveTo(54 * s, 7 * s, 46 * s, 2 * s);
    c.quadraticCurveTo(22 * s, 4 * s, 2 * s, -4 * s);
    c.quadraticCurveTo(-8 * s, -16 * s, -6 * s, -34 * s + breathe * 0.7);
    c.closePath();
    c.fill();

    // Neck & upturned head gazing out the window
    c.save();
    c.translate(4 * s, -68 * s + breathe);
    c.fillStyle = rgbCss(mixRgb([21, 26, 40], [52, 54, 66], rl));
    c.beginPath();
    c.moveTo(-8 * s, 4 * s); c.lineTo(-4 * s, -16 * s); c.lineTo(10 * s, -14 * s); c.lineTo(9 * s, 5 * s);
    c.closePath();
    c.fill();

    c.translate(4 * s, -28 * s);
    c.rotate(-0.24);
    c.fillStyle = rgbCss(mixRgb([24, 30, 46], [58, 60, 72], rl));
    c.beginPath();
    c.arc(0, 0, 17 * s, 0, Math.PI * 2);
    c.fill();
    c.beginPath();
    c.moveTo(14 * s, -7 * s); c.lineTo(20.5 * s, -1 * s); c.lineTo(16.5 * s, 3 * s);
    c.quadraticCurveTo(17 * s, 9 * s, 11 * s, 13 * s); c.lineTo(4 * s, 14 * s);
    c.closePath();
    c.fill();

    c.strokeStyle = sunRim > 0.35 ? rgbCss(profile.sunColor, 0.72 * sunRim) : `rgba(186, 218, 255, ${(0.72 * lapFlicker).toFixed(3)})`;
    c.lineWidth = 2.1 * s;
    c.lineJoin = 'round';
    c.beginPath();
    c.moveTo(11 * s, -12 * s); c.lineTo(14.5 * s, -7 * s); c.lineTo(20.2 * s, -1 * s); c.lineTo(16.5 * s, 3.2 * s);
    c.quadraticCurveTo(16.5 * s, 8.5 * s, 11 * s, 12.5 * s);
    c.stroke();

    c.fillStyle = rgbCss(mixRgb([9, 12, 22], [24, 28, 38], rl));
    c.beginPath();
    c.arc(-3 * s, -2 * s, 18.5 * s, Math.PI * 0.45, Math.PI * 1.88);
    c.quadraticCurveTo(15 * s, -17 * s, 17 * s, -10 * s);
    c.quadraticCurveTo(9 * s, -10 * s, 3 * s, -4 * s);
    c.quadraticCurveTo(1 * s, 6 * s, -5 * s, 14 * s);
    c.quadraticCurveTo(-14 * s, 17 * s, -18 * s, 8 * s);
    c.closePath();
    c.fill();

    c.strokeStyle = rgbCss(keyRimCol, 0.8 * keyRimStrength);
    c.lineWidth = 2.4 * s;
    c.beginPath();
    c.arc(-3 * s, -2 * s, 18.5 * s, Math.PI * 0.72, Math.PI * 1.48);
    c.stroke();
    c.restore();
    c.restore();

    // 5. Open Laptop on the Desk
    c.save();
    c.translate(lapX, deskY + 4 * s);
    c.fillStyle = 'rgba(4, 6, 10, 0.72)';
    c.beginPath();
    c.ellipse(2 * s, 2 * s, 46 * s, 6 * s, 0, 0, Math.PI * 2);
    c.fill();

    c.fillStyle = rgbCss(mixRgb([27, 34, 52], [58, 66, 82], rl));
    c.beginPath();
    c.moveTo(-40 * s, 2 * s); c.lineTo(36 * s, 2 * s); c.lineTo(42 * s, -4 * s); c.lineTo(-32 * s, -4 * s);
    c.closePath();
    c.fill();
    c.fillStyle = `rgba(170, 210, 255, ${(0.48 * lapFlicker).toFixed(3)})`;
    c.fillRect(-26 * s, -4.5 * s, 54 * s, 1.8 * s);

    c.beginPath();
    c.moveTo(30 * s, -4 * s); c.lineTo(46 * s, -56 * s); c.lineTo(54 * s, -54 * s); c.lineTo(38 * s, -2 * s);
    c.closePath();
    c.fillStyle = rgbCss(mixRgb([17, 23, 38], [44, 52, 68], rl));
    c.fill();

    c.strokeStyle = `rgba(205, 232, 255, ${(0.9 * lapFlicker).toFixed(3)})`;
    c.lineWidth = 3.0 * s;
    c.lineCap = 'round';
    c.beginPath();
    c.moveTo(30 * s, -5 * s);
    c.lineTo(46 * s, -55 * s);
    c.stroke();

    c.strokeStyle = rgbCss(keyRimCol, 0.38 * keyRimStrength);
    c.lineWidth = 1.4 * s;
    c.beginPath();
    c.moveTo(46 * s, -56 * s);
    c.lineTo(54 * s, -54 * s);
    c.stroke();
    c.restore();

    // 6. Steaming Coffee Mug on Coaster
    c.save();
    c.translate(mugX, deskY + 4 * s);
    c.fillStyle = 'rgba(4, 6, 10, 0.65)';
    c.beginPath();
    c.ellipse(0, 3 * s, 21 * s, 4.5 * s, 0, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = rgbCss(mixRgb([42, 34, 32], [74, 60, 54], rl));
    c.beginPath();
    c.ellipse(0, 1 * s, 18 * s, 3.8 * s, 0, 0, Math.PI * 2);
    c.fill();

    c.strokeStyle = rgbCss(mixRgb([41, 48, 68], [72, 78, 94], rl));
    c.lineWidth = 4.2 * s;
    c.beginPath();
    c.arc(13 * s, -15 * s, 8 * s, -Math.PI * 0.45, Math.PI * 0.45);
    c.stroke();

    const mugGrad = c.createLinearGradient(-13 * s, 0, 13 * s, 0);
    mugGrad.addColorStop(0, rgbCss(mixRgb([54, 45, 42], [96, 82, 74], rl)));
    mugGrad.addColorStop(0.4, rgbCss(mixRgb([36, 41, 56], [68, 72, 86], rl)));
    mugGrad.addColorStop(1, rgbCss(mixRgb([20, 25, 38], [46, 52, 66], rl)));
    c.fillStyle = mugGrad;
    c.beginPath();
    c.roundRect(-13 * s, -29 * s, 26 * s, 30 * s, [3 * s, 3 * s, 7 * s, 7 * s]);
    c.fill();

    c.fillStyle = '#181417';
    c.beginPath();
    c.ellipse(0, -29 * s, 13 * s, 3.2 * s, 0, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = rgbCss(keyRimCol, 0.55 * keyRimStrength);
    c.fillRect(-12 * s, -25 * s, 2.6 * s, 22 * s);
    c.strokeStyle = 'rgba(233, 230, 223, 0.35)';
    c.lineWidth = 1.4 * s;
    c.beginPath();
    c.ellipse(0, -29 * s, 12.5 * s, 3.0 * s, 0, Math.PI * 0.85, Math.PI * 2.15);
    c.stroke();

    c.lineCap = 'round';
    for (let k = -1; k <= 1; k++) {
      const ph = time * 1.45 + k * 1.7, drift = Math.sin(ph) * 6 * s;
      const steamGrad = c.createLinearGradient(0, -34 * s, 0, -92 * s);
      steamGrad.addColorStop(0, 'rgba(233, 230, 223, 0.34)');
      steamGrad.addColorStop(0.55, 'rgba(195, 214, 240, 0.16)');
      steamGrad.addColorStop(1, 'rgba(195, 214, 240, 0)');
      c.strokeStyle = steamGrad;
      c.lineWidth = (2.6 - Math.abs(k) * 0.5) * s;
      c.beginPath();
      c.moveTo(k * 5 * s, -34 * s);
      c.bezierCurveTo(k * 5 * s + drift, -52 * s, k * 4 * s - drift * 0.9, -70 * s, k * 3 * s + Math.cos(ph) * 5 * s, -92 * s);
      c.stroke();
    }
    c.restore();

    // 7. Small Notebook & Brass Pen on right desk edge
    const nbX = win.x + win.w * 0.77;
    c.fillStyle = rgbCss(mixRgb([21, 27, 43], [52, 58, 74], rl));
    c.beginPath();
    c.moveTo(nbX - 28 * s, deskY + 12 * s);
    c.lineTo(nbX + 24 * s, deskY + 6 * s);
    c.lineTo(nbX + 36 * s, deskY + 24 * s);
    c.lineTo(nbX - 18 * s, deskY + 30 * s);
    c.closePath();
    c.fill();
    c.strokeStyle = rgbCss(keyRimCol, 0.55 * keyRimStrength);
    c.lineWidth = 2.0 * s;
    c.beginPath();
    c.moveTo(nbX - 10 * s, deskY + 18 * s);
    c.lineTo(nbX + 20 * s, deskY + 14 * s);
    c.stroke();
    c.restore();
  }
}
