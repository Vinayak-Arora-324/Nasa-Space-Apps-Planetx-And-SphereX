// Autopilot, speed tracking, throttle, collision avoidance, and c-multiple formatting. Pure.
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const unit = (a, fb = [0, 0, -1]) => { const l = len(a); return l > 0 ? [a[0] / l, a[1] / l, a[2] / l] : fb; };

export const TURN_SECONDS = 0.8, SPEED_TAU_S = 0.1, SPEED_REL_FLOOR = 1e-6, SPEED_QUIET_S = 1;
export const C_PC_PER_S = 9.716e-9, C_AU_PER_S = 0.0020040, THROTTLE = { min: 0.02, max: 20, def: 1 };
export const CORRIDOR = { tube: 0.05, tanAngle: Math.tan(0.15 * Math.PI / 180), cruise: 50 };

export const easeInOut = (t) => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
export const arrivalDistance = (r) => Math.max(6 * (Number.isFinite(r) ? r : 0), 0.002);
export const smoothSpeed = (prev, v, dt) => prev + (v - prev) * (1 - Math.exp(-dt / SPEED_TAU_S));

export function slerpDir(a, b, t) {
  a = unit(a); b = unit(b);
  const d = clamp(a[0] * b[0] + a[1] * b[1] + a[2] * b[2], -1, 1);
  if (d > 1 - 1e-12) return unit([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
  if (d < -1 + 1e-12) {
    const ax = Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const p = unit([a[1] * ax[2] - a[2] * ax[1], a[2] * ax[0] - a[0] * ax[2], a[0] * ax[1] - a[1] * ax[0]]);
    const th = Math.PI * t, c = Math.cos(th), s = Math.sin(th);
    return [a[0] * c + p[0] * s, a[1] * c + p[1] * s, a[2] * c + p[2] * s];
  }
  const th = Math.acos(d), s = Math.sin(th), w0 = Math.sin((1 - t) * th) / s, w1 = Math.sin(t * th) / s;
  return unit([a[0] * w0 + b[0] * w1, a[1] * w0 + b[1] * w1, a[2] * w0 + b[2] * w1]);
}

export class Autopilot {
  constructor() { this.active = false; this.done = true; }
  start({ from, fromDir, to, stopAt }) {
    this.from = from.slice(); this.pos = from.slice(); this.to = to.slice();
    this.fromDir = unit(fromDir); this.dir = this.fromDir;
    this.stopAt = Math.max(stopAt, 1e-30);
    this.L = Math.log(Math.max(len(sub(to, from)) / this.stopAt, 1));
    this.dur = clamp(2.5 + 0.6 * this.L / Math.LN10, 2.5, 8);
    this.t = 0; this.s = 0; this.active = true; this.done = false;
    return this;
  }
  cancel() { this.active = false; this.done = true; }
  peakSpeed() {
    if (!this.active) return 0;
    const key = `${this.L}|${this.dur}|${this.stopAt}`;
    if (this._peakKey === key) return this._peak;
    let best = 0;
    for (let i = 1; i < 256; i++) {
      const s = i / 256, v = this.stopAt * Math.exp(this.L * (1 - easeInOut(s))) * this.L * 6 * s * (1 - s) / this.dur;
      if (v > best) best = v;
    }
    this._peakKey = key;
    return (this._peak = best);
  }
  retarget(to) {
    this.to = to.slice();
    const rest = 1 - easeInOut(this.s);
    if (this.active && this.t > TURN_SECONDS && rest > 1e-9) this.L = Math.log(Math.max(len(sub(this.to, this.pos)) / this.stopAt, 1)) / rest;
  }
  step(dt) {
    if (!this.active) return { pos: this.pos || [0, 0, 0], dir: this.dir || [0, 0, -1], done: true };
    this.t += Math.max(0, dt);
    const u = unit(sub(this.to, this.pos), this.fromDir);
    if (this.t < TURN_SECONDS) {
      this.dir = slerpDir(this.fromDir, u, easeInOut(this.t / TURN_SECONDS));
      return { pos: this.pos.slice(), dir: this.dir, done: false };
    }
    this.s = Math.min(1, (this.t - TURN_SECONDS) / this.dur);
    const dist = this.s >= 1 ? this.stopAt : this.stopAt * Math.exp(this.L * (1 - easeInOut(this.s)));
    this.pos = [this.to[0] - u[0] * dist, this.to[1] - u[1] * dist, this.to[2] - u[2] * dist];
    this.dir = u;
    if (this.s >= 1) { this.active = false; this.done = true; }
    return { pos: this.pos.slice(), dir: u, done: this.done };
  }
}

export class SpeedTracker {
  constructor() { this.reset(); }
  reset() { this.last = null; this.smoothed = 0; this.speedPc = 0; this.peak = 0; this.quiet = 0; }
  update(worldPc, dt, apPeakPc = 0) {
    if (this.last && dt > 0) {
      const v = Math.hypot(worldPc[0] - this.last[0], worldPc[1] - this.last[1], worldPc[2] - this.last[2]) / dt;
      this.smoothed = smoothSpeed(this.smoothed, v, dt);
      this.peak = Math.max(this.peak, this.smoothed, apPeakPc || 0);
      const floor = SPEED_REL_FLOOR * this.peak;
      if (v < floor && this.smoothed < floor) { this.smoothed = 0; this.quiet += dt; if (this.quiet > SPEED_QUIET_S) this.peak = 0; } else this.quiet = 0;
      this.speedPc = this.smoothed < floor ? 0 : this.smoothed;
    }
    this.last = worldPc.slice();
    return this.speedPc;
  }
}

export function hudSpeed(speedPc, ap = null, cruisePc = 0) {
  if (ap?.active && ap.t < TURN_SECONDS) return { mode: 'turning', speedPc: 0 };
  const floor = Math.max(1e-15, SPEED_REL_FLOOR * (cruisePc > 0 ? cruisePc : 0));
  return speedPc > floor ? { mode: 'moving', speedPc } : { mode: 'rest', speedPc: 0 };
}

export function suggestSpeed(d, unitsPerPc, hiPc = 100) {
  const lo = 1e-9 * unitsPerPc;
  return !Number.isFinite(d) || d <= 0 ? lo : clamp(d / 3, lo, hiPc * unitsPerPc);
}

export const carrySpeed = (speed, fromPerPc, toPerPc, { min = 0, max = Infinity, floorPc = 0 } = {}) =>
  clamp(Math.max((speed * toPerPc) / fromPerPc, floorPc * toPerPc), min, max);

export const autoThrottleSpeed = (dNear, throttle, { min = 0, max = Infinity } = {}) =>
  (!Number.isFinite(dNear) || dNear <= 0 || !Number.isFinite(throttle) ? min : clamp(dNear * throttle, min, max));

export function keepOutside(p, spheres, shell = 1.02) {
  let q = p.slice();
  for (let pass = 0; pass < 2; pass++) for (const s of spheres) {
    const R = s.r * shell, d = sub(q, s.c), l = len(d);
    if (!(R > 0) || l >= R) continue;
    const u = l > 0 ? [d[0] / l, d[1] / l, d[2] / l] : [0, 0, 1];
    q = [s.c[0] + u[0] * R, s.c[1] + u[1] * R, s.c[2] + u[2] * R];
  }
  return q;
}

const C_UNITS = [[1e15, 'quadrillion'], [1e12, 'trillion'], [1e9, 'billion'], [1e6, 'million'], [1e3, 'thousand']];
export function fmtTimesC(n) {
  if (!Number.isFinite(n) || n < 0) return '';
  if (n < 0.01) return '<0.01× c';
  if (n < 1000) return `${n < 10 ? n.toFixed(2).replace(/\.?0+$/, '') : Math.round(n)}× c`;
  for (const [v, name] of C_UNITS) if (n >= v) return `${Number((n / v).toPrecision(2)).toLocaleString('en-US')} ${name}× c`;
  return `${Math.round(n)}× c`;
}

export function corridorDistance(along, dist, tube = CORRIDOR.tube) {
  if (!(dist > 0)) return 0;
  if (along > 0) {
    const miss2 = Math.max(0, dist * dist - along * along), r = Math.max(tube, along * CORRIDOR.tanAngle);
    if (miss2 <= r * r) return along;
  }
  return dist * CORRIDOR.cruise;
}

export const headingWeight = (c, sharp = false) => (!Number.isFinite(c) ? 1 : sharp ? clamp(Math.pow(Math.max(c, 0), 16), 0.02, 1) : clamp(c, 0.2, 1));
