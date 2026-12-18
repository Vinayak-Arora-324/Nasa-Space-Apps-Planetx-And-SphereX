// Camera animations between the sphere and a patch.
import { smooth as S, lerp, lerpLog, dRA, wrap360, separation, clamp } from './util.js';
export const reduceMotion = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export class FlyController {
  constructor(apply) { this.apply = apply; this.raf = 0; this.active = false; this.token = 0; }
  cancel() { cancelAnimationFrame(this.raf); this.active = false; this.token++; }
  _run(dur, step) {
    this.cancel(); const token = this.token; this.active = true;
    return new Promise((resolve) => {
      if (reduceMotion()) { step(1); this.active = false; resolve(true); return; }
      const t0 = performance.now(), tick = (now) => {
        if (token !== this.token) return resolve(false);
        const p = clamp((now - t0) / (dur * 1000), 0, 1); step(p);
        if (p < 1) this.raf = requestAnimationFrame(tick); else { this.active = false; resolve(true); }
      };
      this.raf = requestAnimationFrame(tick);
    });
  }
  fly(from, to, onProgress) {
    const sep = separation(from.ra, from.dec, to.ra, to.dec), fromPatch = !!from.inPatch, dra = dRA(from.ra, to.ra), rot0 = from.rot || 0;
    const dur = 2.4 + Math.min(2.2, sep / 50) + (fromPatch ? 0.8 : 0), fovMid = Math.max(from.fov, Math.min(70, sep * 0.8), fromPatch ? 8 : 0);
    return this._run(dur, (p) => {
      const fov = p < 0.3 ? lerpLog(from.fov, fovMid, S(p / 0.3)) : p < 0.7 ? fovMid : lerpLog(fovMid, to.width, S((p - 0.7) / 0.3));
      const c = p < 0.3 ? 0 : p < 0.7 ? S((p - 0.3) / 0.4) : 1;
      const rot = rot0 ? (p < 0.45 ? rot0 * (1 - S(p / 0.45)) : 0) : 0;
      this.apply({ ra: wrap360(from.ra + dra * c), dec: lerp(from.dec, to.dec, c), fov, rot, oldMix: fromPatch ? 1 - S(p / 0.3) : 0, newMix: S((p - 0.82) / 0.18), p, kind: 'fly' });
      onProgress && onProgress(p);
    });
  }
  leave(from) { return this._run(2.2, (p) => this.apply({ ra: from.ra, dec: from.dec, fov: lerpLog(from.width, 55, S(p)), oldMix: 1 - S(p / 0.4), newMix: 0, p, kind: 'leave' })); }
  zoom(cam, fovTo, dur = 0.45) { return this._run(dur, (p) => this.apply({ ra: cam.ra, dec: cam.dec, fov: lerpLog(cam.fov, fovTo, S(p)), oldMix: 0, newMix: 0, p, kind: 'zoom' })); }
}
