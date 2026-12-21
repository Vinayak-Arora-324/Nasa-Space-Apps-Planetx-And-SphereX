// Solar-phase color profiles & localized weather animations for the Cutout Diorama window-to-sky intro.
import { clamp, lerp, smooth, wrap360 } from './util.js';

export const WEATHER_KINDS = ['clear', 'partly_cloudy', 'overcast', 'fog', 'rain', 'storm', 'snow'];

const SUN_PRESETS = {
  night: { sunAlt: -24, sunAz: 10 },
  twilight: { sunAlt: -7.5, sunAz: 278 },
  sunrise: { sunAlt: 3.5, sunAz: 95 },
  day: { sunAlt: 42, sunAz: 155 },
  sunset: { sunAlt: 3.0, sunAz: 265 },
};

function mulberry32(seed) {
  return function () {
    let t = (seed += 0x6D2B79F5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function mixRgb(a, b, k) {
  const t = clamp(k, 0, 1);
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

export function rgbCss(c, a = 1) {
  const r = Math.round(clamp(c[0], 0, 255));
  const g = Math.round(clamp(c[1], 0, 255));
  const b = Math.round(clamp(c[2], 0, 255));
  return a >= 0.999 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${clamp(a, 0, 1).toFixed(3)})`;
}

/** Parse optional URL overrides for deterministic testing/preview: ?weather=rain&sun=sunset&hour=14&cloud=70 */
export function parseIntroOverrides(search = '') {
  const q = new URLSearchParams(search);
  const out = {};
  const w = (q.get('weather') || '').trim().toLowerCase();
  if (WEATHER_KINDS.includes(w)) out.weatherKind = w;
  const sun = (q.get('sun') || '').trim().toLowerCase();
  if (SUN_PRESETS[sun]) Object.assign(out, SUN_PRESETS[sun]);
  if (q.has('sunAlt')) {
    const v = parseFloat(q.get('sunAlt'));
    if (Number.isFinite(v)) out.sunAlt = clamp(v, -90, 90);
  }
  if (q.has('sunAz')) {
    const v = parseFloat(q.get('sunAz'));
    if (Number.isFinite(v)) out.sunAz = wrap360(v);
  }
  if (q.has('hour')) {
    const v = parseFloat(q.get('hour'));
    if (Number.isFinite(v)) out.hour = ((v % 24) + 24) % 24;
  }
  if (q.has('cloud')) {
    const v = parseFloat(q.get('cloud'));
    if (Number.isFinite(v)) out.cloudCover = clamp(v, 0, 100);
  }
  return out;
}

/** Smooth continuous solar-phase + weather lighting profile for any sun altitude/azimuth and weather condition. */
export function computeSolarProfile({
  sunAlt = -20,
  sunAz = 0,
  weatherKind = 'clear',
  cloudCover = 0,
  intensity = 0,
  windSpeed = 8,
} = {}) {
  const kind = WEATHER_KINDS.includes(weatherKind) ? weatherKind : 'clear';
  const alt = Number.isFinite(sunAlt) ? clamp(sunAlt, -90, 90) : -20;
  const az = Number.isFinite(sunAz) ? wrap360(sunAz) : 0;
  const isMorning = az < 180;

  const dayK = smooth(clamp((alt + 7.5) / 17.5, 0, 1));
  const brightDayK = smooth(clamp((alt - 4) / 20, 0, 1));
  const goldenK = alt > -7 && alt < 15 ? Math.exp(-Math.pow((alt - 2.0) / 6.2, 2)) : 0;
  const twilightK = alt > -16 && alt < 2 ? Math.exp(-Math.pow((alt + 7.0) / 4.8, 2)) : 0;

  const phase = alt <= -12
    ? 'night'
    : alt <= -3.5
      ? 'twilight'
      : alt <= 10.5
        ? (isMorning ? 'sunrise' : 'sunset')
        : 'day';

  const baseCloud = kind === 'storm' ? 0.96
    : kind === 'rain' ? Math.max(0.84, cloudCover / 100)
      : kind === 'overcast' ? Math.max(0.85, cloudCover / 100)
        : kind === 'snow' ? Math.max(0.75, cloudCover / 100)
          : kind === 'fog' ? Math.max(0.78, cloudCover / 100)
            : kind === 'partly_cloudy' ? clamp(Math.max(0.35, cloudCover / 100), 0.3, 0.78)
              : clamp(cloudCover / 100, 0, 0.22);

  const gloom = kind === 'storm' ? 0.62
    : kind === 'rain' ? 0.44 + 0.14 * clamp(intensity, 0, 1)
      : kind === 'overcast' ? 0.34
        : kind === 'fog' ? 0.40
          : kind === 'snow' ? 0.22
            : kind === 'partly_cloudy' ? 0.08 * baseCloud
              : 0;

  const sunlightStrength = clamp((dayK * 0.92 + goldenK * 0.45) * (1 - 0.84 * baseCloud) * (1 - 0.65 * gloom), 0, 1);

  const sunnyOff = clamp(brightDayK * (1 - baseCloud * 0.85) * (1 - gloom), 0, 1);
  const lampWarmth = clamp(1.0 - 0.9 * sunnyOff - 0.28 * goldenK * (1 - gloom), 0.08, 1.0);

  const baseWind = clamp((Number.isFinite(windSpeed) ? windSpeed : 8) / 16, 0.35, 2.8);
  const windFactor = kind === 'storm' ? Math.max(2.0, baseWind * 1.4)
    : kind === 'rain' ? Math.max(1.25, baseWind * 1.15)
      : kind === 'fog' ? Math.min(0.65, baseWind)
        : baseWind;

  let skyTop = mixRgb([5, 8, 16], [36, 102, 188], dayK);
  let skyMid = mixRgb([10, 15, 30], [92, 156, 222], dayK);
  let skyHor = mixRgb([14, 21, 38], [182, 218, 244], dayK);

  if (twilightK > 0.01) {
    skyTop = mixRgb(skyTop, [16, 25, 62], twilightK * 0.72);
    skyMid = mixRgb(skyMid, [54, 56, 102], twilightK * 0.68);
    skyHor = mixRgb(skyHor, isMorning ? [138, 92, 118] : [132, 82, 112], twilightK * 0.75);
  }
  if (goldenK > 0.01) {
    skyTop = mixRgb(skyTop, isMorning ? [46, 82, 146] : [36, 52, 114], goldenK * 0.65);
    skyMid = mixRgb(skyMid, isMorning ? [204, 132, 134] : [192, 96, 94], goldenK * 0.72);
    skyHor = mixRgb(skyHor, isMorning ? [252, 198, 128] : [250, 154, 74], goldenK * 0.88);
  }

  if (gloom > 0.01) {
    const overcastTop = mixRgb([12, 16, 26], [88, 102, 120], dayK);
    const overcastMid = mixRgb([18, 23, 36], [122, 136, 152], dayK);
    const overcastHor = mixRgb([26, 32, 46], [156, 168, 182], dayK);
    const brightMist = kind === 'fog' ? 0.78 : kind === 'snow' ? 0.35 * dayK : 0;
    const fogTintTop = mixRgb([44, 52, 64], [184, 194, 204], dayK);
    const fogTintMid = mixRgb([58, 66, 78], [208, 216, 224], dayK);
    const fogTintHor = mixRgb([76, 84, 96], [226, 232, 238], dayK);
    const fTop = mixRgb(overcastTop, fogTintTop, brightMist);
    const fMid = mixRgb(overcastMid, fogTintMid, brightMist);
    const fHor = mixRgb(overcastHor, fogTintHor, brightMist);
    const blend = kind === 'fog' ? 0.88 : clamp(gloom * 1.25, 0, 0.88);
    skyTop = mixRgb(skyTop, fTop, blend);
    skyMid = mixRgb(skyMid, fMid, blend);
    skyHor = mixRgb(skyHor, fHor, blend);
  }

  const roomLight = clamp(dayK * (1 - 0.55 * gloom) + goldenK * 0.25 * (1 - gloom), 0, 1);
  let wall = mixRgb([5, 7, 12], [44, 52, 66], roomLight);
  let casement = mixRgb([18, 24, 39], [86, 96, 112], roomLight);
  let casementLit = mixRgb([24, 32, 51], [112, 122, 138], roomLight);
  let sash = mixRgb([15, 21, 36], [70, 80, 96], roomLight);
  let curtain = mixRgb([7, 9, 16], [42, 48, 62], roomLight);
  let building = mixRgb([10, 14, 24], [62, 76, 98], dayK * (1 - 0.38 * gloom));

  // In fog, distant buildings lose contrast and fade deeply into the milky horizon mist
  if (kind === 'fog') {
    building = mixRgb(building, skyHor, 0.62);
  } else if (goldenK > 0.05 && gloom < 0.5) {
    const gk = goldenK * (1 - gloom * 1.4) * 0.42;
    wall = mixRgb(wall, [56, 40, 38], gk);
    casement = mixRgb(casement, [118, 84, 68], gk);
    casementLit = mixRgb(casementLit, [156, 108, 76], gk);
    curtain = mixRgb(curtain, [52, 36, 36], gk);
    building = mixRgb(building, [66, 52, 66], gk);
  }

  const sunColor = goldenK > 0.25
    ? mixRgb([255, 238, 196], isMorning ? [255, 198, 122] : [255, 164, 86], clamp(goldenK, 0, 1))
    : [255, 246, 216];

  const cloudLit = goldenK > 0.2
    ? mixRgb(mixRgb([38, 48, 72], [238, 242, 248], dayK), isMorning ? [255, 206, 162] : [252, 166, 112], goldenK * (1 - gloom * 0.5))
    : mixRgb([34, 44, 68], kind === 'storm' ? [126, 136, 152] : [236, 242, 248], dayK * (1 - gloom * 0.35));
  const cloudShade = mixRgb([14, 19, 32], kind === 'storm' ? [62, 70, 84] : [132, 148, 168], dayK * (1 - gloom * 0.25));

  const sunXNorm = isMorning ? lerp(0.24, 0.46, brightDayK) : lerp(0.76, 0.54, brightDayK);
  const sunYNorm = clamp(0.78 - clamp(alt, -4, 58) / 72, 0.14, 0.80);

  return {
    phase,
    sunAlt: alt,
    sunAz: az,
    isMorning,
    dayK,
    brightDayK,
    goldenK,
    twilightK,
    weatherKind: kind,
    cloudK: baseCloud,
    gloom,
    sunlightStrength,
    lampWarmth,
    windFactor,
    roomLight,
    skyTop,
    skyMid,
    skyHor,
    wall,
    casement,
    casementLit,
    sash,
    curtain,
    building,
    sunColor,
    cloudLit,
    cloudShade,
    sunXNorm,
    sunYNorm,
  };
}

// Deterministic particle tables computed once at module load
const CLOUDS = (() => {
  const rng = mulberry32(88421);
  return Array.from({ length: 12 }, (_, i) => ({
    x0: rng(),
    y: 0.08 + rng() * 0.56,
    w: 0.24 + rng() * 0.30,
    h: 0.075 + rng() * 0.09,
    speed: (0.008 + rng() * 0.015) * (i % 2 ? 1 : 0.65),
    layer: i < 6 ? 0 : 1,
    puffs: Array.from({ length: 4 + Math.floor(rng() * 2) }, () => ({
      ox: (rng() - 0.5) * 0.85,
      oy: (rng() - 0.5) * 0.40,
      rx: 0.24 + rng() * 0.24,
      ry: 0.32 + rng() * 0.26,
    })),
  }));
})();

// Volumetric billowing fog puffs (back layer behind skyline + front layer creeping over rooftops & ledge)
const FOG_PLUMES = (() => {
  const rng = mulberry32(55109);
  return Array.from({ length: 22 }, (_, i) => ({
    x0: rng(),
    y: i < 11 ? 0.18 + rng() * 0.62 : 0.56 + rng() * 0.46,
    rx: 0.22 + rng() * 0.26,
    ry: 0.12 + rng() * 0.16,
    speed: (i < 11 ? 0.010 : 0.022) + rng() * 0.014,
    bobPh: rng() * Math.PI * 2,
    alpha: (i < 11 ? 0.22 : 0.30) + rng() * 0.16,
    front: i >= 11,
  }));
})();

const RAIN_STREAKS = (() => {
  const rng = mulberry32(99103);
  return Array.from({ length: 96 }, (_, i) => ({
    x: rng(),
    y: rng(),
    len: 0.032 + rng() * 0.052,
    speed: 1.15 + rng() * 0.9,
    bucket: i % 3, // 3 batched alpha/width buckets for 60fps
  }));
})();

const GLASS_DROPS = (() => {
  const rng = mulberry32(44219);
  return Array.from({ length: 46 }, (_, i) => ({
    x: 0.06 + rng() * 0.88,
    y: 0.05 + rng() * 0.90,
    r: 1.6 + rng() * 3.2,
    slide: i < 12 ? 0.018 + rng() * 0.032 : 0,
    phase: rng() * 10,
    wobble: rng() * Math.PI * 2,
  }));
})();

const SNOW_FLAKES = (() => {
  const rng = mulberry32(71773);
  return Array.from({ length: 88 }, (_, i) => ({
    x: rng(),
    y: rng(),
    r: i < 44 ? 1.1 + rng() * 1.3 : 2.1 + rng() * 2.1,
    speed: i < 44 ? 0.065 + rng() * 0.05 : 0.11 + rng() * 0.075,
    drift: 0.012 + rng() * 0.024,
    phase: rng() * Math.PI * 2,
    near: i >= 44,
  }));
})();

const DUST_MOTES = (() => {
  const rng = mulberry32(314159);
  return Array.from({ length: 28 }, () => ({
    x: rng(),
    y: rng(),
    r: 0.9 + rng() * 1.6,
    vx: (rng() - 0.5) * 0.016,
    vy: -0.008 - rng() * 0.014,
    phase: rng() * Math.PI * 2,
  }));
})();

// Pre-rendered soft fog puff sprite (zero per-frame radial gradients -> silky 60fps in browser!)
let _fogSprite = null;
let _fogSpriteKey = '';
function getFogSprite(col) {
  if (typeof document === 'undefined') return null;
  const r = Math.round(col[0] / 8) * 8;
  const g = Math.round(col[1] / 8) * 8;
  const b = Math.round(col[2] / 8) * 8;
  const key = `${r},${g},${b}`;
  if (_fogSprite && _fogSpriteKey === key) return _fogSprite;
  const cv = _fogSprite || document.createElement('canvas');
  cv.width = cv.height = 128;
  const gctx = cv.getContext('2d');
  if (!gctx) return null;
  gctx.clearRect(0, 0, 128, 128);
  const grad = gctx.createRadialGradient(64, 64, 4, 64, 64, 62);
  grad.addColorStop(0, `rgba(${r},${g},${b},0.92)`);
  grad.addColorStop(0.38, `rgba(${r},${g},${b},0.56)`);
  grad.addColorStop(0.72, `rgba(${r},${g},${b},0.18)`);
  grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
  gctx.fillStyle = grad;
  gctx.fillRect(0, 0, 128, 128);
  _fogSprite = cv;
  _fogSpriteKey = key;
  return cv;
}

/** Gentle deterministic sheet-lightning pulse in [0, 1] for thunderstorms (smooth ~6s cadence). */
export function stormFlashAmount(time, weatherKind) {
  if (weatherKind !== 'storm') return 0;
  const cyc = (time + 1.9) % 6.2;
  if (cyc < 0.11) return Math.sin((cyc / 0.11) * Math.PI) * 0.72;
  if (cyc > 0.20 && cyc < 0.38) return Math.sin(((cyc - 0.20) / 0.18) * Math.PI) * 0.48;
  return 0;
}

/** Draw the zero-latency solar-phase sky backplate & subtle solar corona inside the window aperture. */
export function drawSolarBackplate(c, win, s, time, profile, fallbackStars, skyFade, ascentP = 0) {
  // During daytime/twilight/fog, keep the real local sky visible through the window until ascent climbs above the atmosphere
  const dayCover = clamp(Math.max(profile.dayK, profile.goldenK * 0.85, profile.twilightK * 0.65, profile.weatherKind === 'fog' ? 0.82 : 0), 0, 1)
    * (1 - smooth(clamp(ascentP / 0.82, 0, 1)));
  const plateAlpha = Math.max(1 - skyFade, dayCover);

  if (plateAlpha > 0.005) {
    c.save();
    c.globalAlpha *= plateAlpha;
    const bg = c.createLinearGradient(0, win.y, 0, win.y + win.h);
    bg.addColorStop(0, rgbCss(profile.skyTop));
    bg.addColorStop(0.55, rgbCss(profile.skyMid));
    bg.addColorStop(1, rgbCss(profile.skyHor));
    c.fillStyle = bg;
    c.fillRect(win.x - 4, win.y - 4, win.w + 8, win.h + 8);

    // Subtle stars visible at night / deep twilight when not overcast/foggy (batched into 2 passes)
    const starVis = clamp((1 - profile.dayK * 2.1) * (1 - profile.cloudK * 0.85), 0, 1);
    if (starVis > 0.03 && skyFade < 0.98) {
      const sa = starVis * (1 - skyFade);
      const twA = 0.76 + 0.24 * Math.sin(time * 1.4);
      const twB = 0.76 + 0.24 * Math.cos(time * 1.15);
      for (let pass = 0; pass < 2; pass++) {
        c.fillStyle = `rgba(233,230,223,${((pass ? 0.72 * twB : 0.42 * twA) * sa).toFixed(3)})`;
        c.beginPath();
        for (let i = pass; i < fallbackStars.length; i += 2) {
          const st = fallbackStars[i];
          const sx = win.x + st.x * win.w, sy = win.y + st.y * win.h * 0.85, rr = st.r * s * 1.15;
          c.moveTo(sx + rr, sy);
          c.arc(sx, sy, rr, 0, Math.PI * 2);
        }
        c.fill();
      }
    }
    c.restore();
  }

  // Warm solar glow / diffuse hazy sun disc inside the window during sunrise, daytime, and sunset
  const fogSun = profile.weatherKind === 'fog' && (profile.dayK > 0.2 || profile.goldenK > 0.2);
  if (profile.sunlightStrength > 0.06 || profile.goldenK > 0.15 || fogSun) {
    const sx = win.x + win.w * profile.sunXNorm;
    const sy = win.y + win.h * profile.sunYNorm;
    const bloomA = (fogSun
      ? clamp(0.32 * (profile.dayK + profile.goldenK * 0.5), 0, 0.36)
      : clamp((profile.sunlightStrength * 0.54 + profile.goldenK * 0.44) * (1 - profile.gloom * 0.7), 0, 0.78))
      * (1 - smooth(clamp(ascentP / 0.72, 0, 1)));
    if (bloomA > 0.02) {
      c.save();
      const rad = win.w * (fogSun ? 0.44 : 0.36 + 0.16 * profile.goldenK);
      const rg = c.createRadialGradient(sx, sy, 4 * s, sx, sy, rad);
      rg.addColorStop(0, rgbCss(profile.sunColor, bloomA));
      rg.addColorStop(0.28, rgbCss(profile.sunColor, bloomA * 0.34));
      rg.addColorStop(1, rgbCss(profile.sunColor, 0));
      c.fillStyle = rg;
      c.fillRect(win.x - 4, win.y - 4, win.w + 8, win.h + 8);
      c.restore();
    }
  }
}

/** Draw volumetric drifting fog plumes (front=false behind skyline, front=true creeping over rooftops). */
export function drawFogLayer(c, w, h, win, time, profile, weather, { front = false, ascentP = 0 } = {}) {
  const kind = weather?.kind || profile.weatherKind || 'clear';
  if (kind !== 'fog') return;
  const fade = 1 - smooth(clamp(ascentP / 0.72, 0, 1));
  if (fade <= 0.005) return;

  const intensity = clamp(weather?.intensity ?? 0.75, 0.4, 1);
  const driftDown = ascentP * h * 0.42;
  const padX = win.w * 0.30;
  const bx = win.x - padX;
  const bw = win.w + padX * 2;
  const baseFog = mixRgb([126, 138, 154], [228, 234, 240], profile.dayK);
  const fogCol = profile.goldenK > 0.15 ? mixRgb(baseFog, [242, 214, 194], profile.goldenK * 0.42) : baseFog;
  const sprite = getFogSprite(fogCol);

  c.save();
  if (!front) {
    // Broad milky low-visibility veil softening upper sky & distant depth
    const veil = c.createLinearGradient(0, win.y, 0, win.y + win.h);
    veil.addColorStop(0, rgbCss(fogCol, (0.28 + 0.18 * intensity) * fade));
    veil.addColorStop(0.65, rgbCss(fogCol, (0.46 + 0.22 * intensity) * fade));
    veil.addColorStop(1, rgbCss(fogCol, (0.62 + 0.20 * intensity) * fade));
    c.fillStyle = veil;
    c.fillRect(bx, win.y - h * 0.08 + driftDown * 0.5, bw, win.h + h * 0.18);
  }

  for (const p of FOG_PLUMES) {
    if (p.front !== front) continue;
    const travel = (p.x0 + time * p.speed) % 1.55;
    const cx = bx + (travel - 0.27) * bw;
    const cy = win.y + p.y * win.h + Math.sin(time * 0.45 + p.bobPh) * win.h * 0.018 + driftDown * (front ? 1.05 : 0.75);
    const rw = p.rx * win.w * 1.45;
    const rh = p.ry * win.h * 1.45;
    const a = p.alpha * (0.72 + 0.38 * intensity) * fade;
    if (sprite) {
      c.globalAlpha = clamp(a, 0, 0.92);
      c.drawImage(sprite, cx - rw, cy - rh, rw * 2, rh * 2);
    } else {
      c.globalAlpha = 1;
      c.fillStyle = rgbCss(fogCol, a * 0.75);
      c.beginPath();
      c.ellipse(cx, cy, rw, rh, 0, 0, Math.PI * 2);
      c.fill();
    }
  }
  c.restore();
}

/** Draw exterior weather layers (clouds, fog, batched rain streaks, batched snow, storm flash) on exterior plane. */
export function drawExteriorWeather(c, w, h, win, s, time, profile, weather, { ascentP = 0, flash = 0 } = {}) {
  const kind = weather?.kind || profile.weatherKind || 'clear';
  const intensity = clamp(weather?.intensity ?? profile.cloudK, 0, 1);
  const fade = 1 - smooth(clamp(ascentP / 0.72, 0, 1));
  if (fade <= 0.005) return;

  const driftDown = ascentP * h * 0.42;
  const padX = win.w * 0.25;
  const bx = win.x - padX;
  const bw = win.w + padX * 2;
  const by = win.y - h * 0.12 + driftDown;
  const bh = win.h + h * 0.24;

  c.save();
  c.globalAlpha *= fade;

  // 1. Storm lightning sheet flash illuminating the sky behind clouds
  if (flash > 0.01) {
    const lg = c.createRadialGradient(win.cx, win.y + win.h * 0.22 + driftDown, 10 * s, win.cx, win.y + win.h * 0.35 + driftDown, win.w * 0.9);
    lg.addColorStop(0, `rgba(218, 232, 255, ${(0.55 * flash).toFixed(3)})`);
    lg.addColorStop(0.5, `rgba(166, 192, 238, ${(0.22 * flash).toFixed(3)})`);
    lg.addColorStop(1, 'rgba(140, 170, 225, 0)');
    c.fillStyle = lg;
    c.fillRect(bx, by, bw, bh);
  }

  // 2. Layered drifting clouds (partly_cloudy, overcast, rain, storm, snow)
  const wantClouds = kind === 'partly_cloudy' || kind === 'overcast' || kind === 'rain' || kind === 'storm' || kind === 'snow';
  if (wantClouds) {
    const count = kind === 'partly_cloudy' ? Math.max(4, Math.round(5 + intensity * 4)) : CLOUDS.length;
    const baseA = kind === 'partly_cloudy' ? 0.56 : kind === 'snow' ? 0.62 : kind === 'overcast' ? 0.78 : 0.86;
    const litCol = flash > 0.05 ? mixRgb(profile.cloudLit, [235, 244, 255], flash * 0.7) : profile.cloudLit;

    // Two shared vertical gradients (one per cloud depth layer) instead of per-cloud gradient allocations
    for (let layer = 0; layer < 2; layer++) {
      const cg = c.createLinearGradient(0, win.y + win.h * 0.05 + driftDown, 0, win.y + win.h * 0.72 + driftDown);
      cg.addColorStop(0, rgbCss(litCol, baseA * (layer ? 0.94 : 0.70)));
      cg.addColorStop(1, rgbCss(profile.cloudShade, baseA * (layer ? 0.86 : 0.58)));
      c.fillStyle = cg;
      c.beginPath();
      for (let i = 0; i < count; i++) {
        const cl = CLOUDS[i];
        if (cl.layer !== layer) continue;
        const travel = (cl.x0 + time * cl.speed * profile.windFactor) % 1.45;
        const cx = bx + (travel - 0.22) * bw;
        const cy = win.y + cl.y * win.h * 0.78 + driftDown * (0.85 + layer * 0.35);
        const cw = cl.w * win.w * (kind === 'partly_cloudy' ? 0.85 : 1.18);
        const ch = cl.h * win.h * (kind === 'partly_cloudy' ? 0.9 : 1.15);
        for (const pf of cl.puffs) {
          const px = cx + pf.ox * cw * 0.55;
          const py = cy + pf.oy * ch * 0.45;
          c.moveTo(px + pf.rx * cw * 0.55, py);
          c.ellipse(px, py, pf.rx * cw * 0.55, pf.ry * ch * 0.62, 0, 0, Math.PI * 2);
        }
      }
      c.fill();
    }
  }

  // 3. Background fog layer behind skyline
  if (kind === 'fog') {
    drawFogLayer(c, w, h, win, time, profile, weather, { front: false, ascentP });
  }

  // 4. Exterior wind-slanted rain streaks (batched into 3 stroke passes for silky 60fps)
  if (kind === 'rain' || kind === 'storm') {
    const nRain = Math.round(lerp(42, RAIN_STREAKS.length, clamp(kind === 'storm' ? 0.85 + intensity * 0.15 : intensity, 0.2, 1)));
    const slant = (0.14 + 0.08 * profile.windFactor) * (kind === 'storm' ? 1.3 : 1);
    const rainCol = mixRgb([164, 192, 228], [220, 232, 246], profile.dayK * 0.75 + flash * 0.4);
    const alphas = [0.22, 0.36, 0.52];
    const widths = [0.75, 1.05, 1.45];
    const speedScale = kind === 'storm' ? 1.35 : 1;
    c.lineCap = 'round';
    for (let b = 0; b < 3; b++) {
      c.strokeStyle = rgbCss(rainCol, alphas[b] * (0.65 + 0.35 * intensity));
      c.lineWidth = widths[b] * s * 0.85;
      c.beginPath();
      for (let i = 0; i < nRain; i++) {
        const r = RAIN_STREAKS[i];
        if (r.bucket !== b) continue;
        const pyFrac = (r.y + time * r.speed * speedScale) % 1.12;
        const pxFrac = (r.x + pyFrac * slant * 0.45) % 1.15;
        const x1 = bx + pxFrac * bw;
        const y1 = win.y - win.h * 0.08 + pyFrac * (win.h * 1.12) + driftDown * 0.5;
        const dy = r.len * win.h;
        c.moveTo(x1, y1);
        c.lineTo(x1 - dy * slant, y1 + dy);
      }
      c.stroke();
    }
  }

  // 5. Gently drifting snow flurries (batched into 2 fill passes: far & near)
  if (kind === 'snow') {
    const nSnow = Math.round(lerp(44, SNOW_FLAKES.length, clamp(intensity, 0.3, 1)));
    const snowCol = mixRgb([204, 218, 240], [248, 251, 255], profile.dayK * 0.85);
    for (let near = 0; near < 2; near++) {
      c.fillStyle = rgbCss(snowCol, near ? 0.78 : 0.46);
      c.beginPath();
      for (let i = 0; i < nSnow; i++) {
        const f = SNOW_FLAKES[i];
        if ((f.near ? 1 : 0) !== near) continue;
        const pyFrac = (f.y + time * f.speed) % 1.08;
        const sway = Math.sin(time * 1.35 + f.phase) * f.drift * win.w;
        const px = bx + ((f.x + time * 0.015 * profile.windFactor) % 1.05) * bw + sway;
        const py = win.y - win.h * 0.04 + pyFrac * (win.h * 1.08) + driftDown * 0.55;
        const rr = f.r * s * 0.9;
        c.moveTo(px + rr, py);
        c.arc(px, py, rr, 0, Math.PI * 2);
      }
      c.fill();
    }
  }

  c.restore();
}

/** Draw raindrops on window glass (rain/storm), corner frost (snow), or misty condensation haze (fog). */
export function drawGlassWeather(c, win, s, time, profile, weather, flash = 0) {
  const kind = weather?.kind || profile.weatherKind || 'clear';
  const intensity = clamp(weather?.intensity ?? 0.5, 0.2, 1);

  if (kind === 'rain' || kind === 'storm') {
    const count = Math.round(lerp(24, GLASS_DROPS.length, kind === 'storm' ? 0.95 : intensity));
    const hiCol = mixRgb([214, 232, 252], [255, 224, 170], profile.lampWarmth * 0.45);
    c.save();

    // Batched slide trails
    c.strokeStyle = rgbCss(hiCol, 0.14 + flash * 0.12);
    c.lineWidth = 1.6 * s;
    c.lineCap = 'round';
    c.beginPath();
    for (let i = 0; i < count; i++) {
      const d = GLASS_DROPS[i];
      if (!d.slide) continue;
      const slideOff = (time * d.slide + d.phase) % 0.95;
      if (slideOff <= 0.02) continue;
      const gx = win.x + d.x * win.w + Math.sin(time * 1.8 + d.wobble) * 1.4 * s;
      const gy = win.y + ((d.y + slideOff) % 0.96) * win.h;
      c.moveTo(gx, gy - Math.min(26 * s, slideOff * win.h * 0.35));
      c.lineTo(gx, gy);
    }
    c.stroke();

    // Batched drop bodies
    c.fillStyle = `rgba(12, 20, 34, ${(0.22 + 0.1 * (1 - profile.dayK)).toFixed(3)})`;
    c.beginPath();
    for (let i = 0; i < count; i++) {
      const d = GLASS_DROPS[i];
      const slideOff = d.slide ? ((time * d.slide + d.phase) % 0.95) : 0;
      const gx = win.x + d.x * win.w + (d.slide ? Math.sin(time * 1.8 + d.wobble) * 1.4 * s : 0);
      const gy = win.y + ((d.y + slideOff) % 0.96) * win.h;
      const rr = d.r * s * (0.8 + 0.25 * intensity);
      c.moveTo(gx + rr * 0.88, gy);
      c.ellipse(gx, gy, rr * 0.88, rr * 1.18, 0, 0, Math.PI * 2);
    }
    c.fill();

    // Batched specular beads
    c.fillStyle = rgbCss(hiCol, 0.44 + flash * 0.25);
    c.beginPath();
    for (let i = 0; i < count; i++) {
      const d = GLASS_DROPS[i];
      const slideOff = d.slide ? ((time * d.slide + d.phase) % 0.95) : 0;
      const gx = win.x + d.x * win.w + (d.slide ? Math.sin(time * 1.8 + d.wobble) * 1.4 * s : 0);
      const gy = win.y + ((d.y + slideOff) % 0.96) * win.h;
      const rr = d.r * s * (0.8 + 0.25 * intensity);
      const hx = gx - rr * 0.22, hy = gy - rr * 0.28, hr = rr * 0.36;
      c.moveTo(hx + hr, hy);
      c.arc(hx, hy, hr, 0, Math.PI * 2);
    }
    c.fill();
    c.restore();
  } else if (kind === 'snow') {
    c.save();
    const frost = c.createRadialGradient(win.cx, win.cy, win.w * 0.32, win.cx, win.cy, win.w * 0.72);
    frost.addColorStop(0, 'rgba(225, 238, 252, 0)');
    frost.addColorStop(1, `rgba(225, 238, 252, ${(0.14 + 0.10 * profile.dayK).toFixed(3)})`);
    c.fillStyle = frost;
    c.fillRect(win.x, win.y, win.w, win.h);
    c.restore();
  } else if (kind === 'fog') {
    // Cool misty condensation around window pane edges
    c.save();
    const mistCol = mixRgb([160, 174, 190], [232, 238, 244], profile.dayK);
    const cond = c.createRadialGradient(win.cx, win.cy, win.w * 0.24, win.cx, win.cy, win.w * 0.70);
    cond.addColorStop(0, rgbCss(mistCol, 0.04));
    cond.addColorStop(0.68, rgbCss(mistCol, 0.12));
    cond.addColorStop(1, rgbCss(mistCol, 0.28));
    c.fillStyle = cond;
    c.fillRect(win.x, win.y, win.w, win.h);
    c.restore();
  }
}

/** Draw angled sunlight shafts & floating golden dust motes entering the room on sunny/golden-hour days. */
export function drawSunbeamsAndMotes(c, w, h, win, s, time, profile) {
  const strength = profile.sunlightStrength;
  if (strength <= 0.10) return;

  c.save();
  const dir = profile.isMorning ? 1 : -1;
  const beamCol = profile.sunColor;
  const baseA = clamp(strength * (0.20 + 0.12 * profile.goldenK), 0, 0.30);

  const shafts = [
    { x0: 0.16, w0: 0.34, skew: 0.26 * dir, alpha: baseA },
    { x0: 0.56, w0: 0.28, skew: 0.32 * dir, alpha: baseA * 0.78 },
  ];
  for (const sh of shafts) {
    const xTopL = win.x + win.w * sh.x0;
    const xTopR = xTopL + win.w * sh.w0;
    const yTop = win.y + win.h * 0.06;
    const yBot = h * 1.08;
    const xBotL = xTopL + win.w * sh.skew - win.w * 0.08;
    const xBotR = xTopR + win.w * sh.skew + win.w * 0.10;

    const grad = c.createLinearGradient(xTopL, yTop, (xBotL + xBotR) * 0.5, yBot);
    grad.addColorStop(0, rgbCss(beamCol, sh.alpha * 0.85));
    grad.addColorStop(0.55, rgbCss(beamCol, sh.alpha * 0.48));
    grad.addColorStop(1, rgbCss(beamCol, 0));

    c.fillStyle = grad;
    c.beginPath();
    c.moveTo(xTopL, yTop);
    c.lineTo(xTopR, yTop);
    c.lineTo(xBotR, yBot);
    c.lineTo(xBotL, yBot);
    c.closePath();
    c.fill();
  }

  // Batched dust motes (2 shimmer groups)
  for (let pass = 0; pass < 2; pass++) {
    const sh = 0.55 + 0.45 * Math.sin(time * 1.9 + pass * 2.1);
    c.fillStyle = rgbCss(beamCol, strength * sh * 0.44);
    c.beginPath();
    for (let i = pass; i < DUST_MOTES.length; i += 2) {
      const m = DUST_MOTES[i];
      const mx = win.x + (((m.x + time * m.vx) % 1) + 1) % 1 * win.w * 1.05 - win.w * 0.025;
      const my = win.y + win.h * 0.2 + (((m.y + time * m.vy) % 1) + 1) % 1 * (h * 0.78);
      const rr = m.r * s;
      c.moveTo(mx + rr, my);
      c.arc(mx, my, rr, 0, Math.PI * 2);
    }
    c.fill();
  }
  c.restore();
}

/** High-altitude atmospheric transition: clears the daytime sky & parting clouds as you rise above the atmosphere. */
export function drawAscentAtmosphere(c, w, h, time, profile, weather, ascentP) {
  if (ascentP <= 0.005 || ascentP >= 0.995) return;

  c.save();
  // Smooth full-viewport daytime/fog sky veil that clears away cleanly as we climb above the atmosphere into the starry sky
  const dayVeil = clamp(Math.max(profile.dayK, profile.goldenK * 0.75, weather?.kind === 'fog' ? 0.78 : 0), 0, 1);
  const veilA = dayVeil * (1 - smooth(clamp(ascentP / 0.85, 0, 1))) * smooth(clamp(ascentP / 0.18, 0, 1));
  if (veilA > 0.008) {
    const vg = c.createLinearGradient(0, 0, 0, h);
    vg.addColorStop(0, rgbCss(profile.skyTop, veilA * 0.85));
    vg.addColorStop(0.55, rgbCss(profile.skyMid, veilA * 0.92));
    vg.addColorStop(1, rgbCss(profile.skyHor, veilA));
    c.fillStyle = vg;
    c.fillRect(0, 0, w, h);
  }

  const bell = Math.sin(clamp(ascentP, 0, 1) * Math.PI);
  if (bell > 0.01) {
    const limbY = lerp(h * 0.56, h * 1.16, smooth(ascentP));
    const bandH = h * 0.52;
    const limbCol = mixRgb([68, 126, 214], profile.skyHor, 0.55 * profile.dayK);
    const limbA = clamp((0.16 + 0.34 * profile.dayK + 0.16 * profile.goldenK) * bell, 0, 0.52);

    const grad = c.createLinearGradient(0, limbY - bandH, 0, limbY + bandH * 0.45);
    grad.addColorStop(0, rgbCss(profile.skyTop, 0));
    grad.addColorStop(0.55, rgbCss(limbCol, limbA));
    grad.addColorStop(1, rgbCss(profile.skyTop, 0));
    c.fillStyle = grad;
    c.fillRect(0, limbY - bandH, w, bandH * 1.45);

    const cloudVeil = clamp((weather?.kind && weather.kind !== 'clear' ? 0.36 : 0.10 * profile.cloudK) * (1 - smooth(clamp((ascentP - 0.1) / 0.65, 0, 1))), 0, 0.40);
    if (cloudVeil > 0.01) {
      const sprite = getFogSprite(profile.cloudLit);
      for (let i = 0; i < 4; i++) {
        const cy = lerp(h * (0.28 + i * 0.16), h * 1.25, smooth(ascentP));
        const cx = w * (0.15 + i * 0.24) + Math.sin(time * 0.6 + i * 2) * w * 0.04;
        const rx = w * (0.30 + (i % 2) * 0.12) * (1 + ascentP * 0.55);
        const ry = h * 0.09 * (1 + ascentP * 0.35);
        if (sprite) {
          c.globalAlpha = cloudVeil;
          c.drawImage(sprite, cx - rx, cy - ry, rx * 2, ry * 2);
        } else {
          c.fillStyle = rgbCss(profile.cloudLit, cloudVeil);
          c.beginPath();
          c.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
          c.fill();
        }
      }
    }
  }
  c.restore();
}
