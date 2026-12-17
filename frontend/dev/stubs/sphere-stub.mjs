// Deterministic zenithal-equidistant ("ARC") stand-in for Sphere used by rewind-parity.mjs.
const D2R = Math.PI / 180;
const norm = (v) => { const n = Math.hypot(...v); return [v[0] / n, v[1] / n, v[2] / n]; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const vec = (ra, dec) => [Math.cos(dec * D2R) * Math.cos(ra * D2R), Math.cos(dec * D2R) * Math.sin(ra * D2R), Math.sin(dec * D2R)];

export class SphereStub {
  constructor(W = 1280, H = 800) { Object.assign(this, { ok: true, W, H, rot: 0, cam: { ra: 266.4, dec: -28.9, fov: 85 } }); }
  setCamera(ra, dec, fov) { this.cam = { ra, dec, fov }; }
  readCamera() { return { ...this.cam }; }
  setRotation(r) { this.rot = r; }
  _basis() {
    const c = vec(this.cam.ra, this.cam.dec), e0 = cross([0, 0, 1], c), n = Math.hypot(...e0);
    const e = n < 1e-12 ? [0, 1, 0] : [e0[0] / n, e0[1] / n, e0[2] / n];
    return { c, e, n: cross(c, e) };
  }
  world2screen(ra, dec) {
    const { c, e, n } = this._basis(), v = vec(ra, dec), th = Math.acos(Math.max(-1, Math.min(1, dot(v, c))));
    if (!(th < 120 * D2R)) return null;
    const pa = Math.atan2(dot(v, e), dot(v, n)), r = th * (this.W / (this.cam.fov * D2R)), rr = this.rot * D2R;
    const x = -r * Math.sin(pa), y = -r * Math.cos(pa);
    return { x: this.W / 2 + x * Math.cos(rr) - y * Math.sin(rr), y: this.H / 2 + x * Math.sin(rr) + y * Math.cos(rr) };
  }
  screen2world(sx, sy) {
    const { c, e, n } = this._basis(), rr = -this.rot * D2R, X = sx - this.W / 2, Y = sy - this.H / 2;
    const x = X * Math.cos(rr) - Y * Math.sin(rr), y = X * Math.sin(rr) + Y * Math.cos(rr);
    const r = Math.hypot(x, y) / (this.W / (this.cam.fov * D2R));
    if (r >= Math.PI) return null;
    const pa = Math.atan2(-x, -y), s = Math.sin(r), cr = Math.cos(r);
    const v = norm([0, 1, 2].map((i) => c[i] * cr + s * (e[i] * Math.sin(pa) + n[i] * Math.cos(pa))));
    return { ra: ((Math.atan2(v[1], v[0]) / D2R) % 360 + 360) % 360, dec: Math.asin(v[2]) / D2R };
  }
}
