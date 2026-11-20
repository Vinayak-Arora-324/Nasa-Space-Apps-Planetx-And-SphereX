// A deterministic stand-in for the Sphere (Aladin) wrapper used by the rewind parity harness: a zenithal
// equidistant ("ARC") projection with a camera (ra, dec, fov across the width), a view rotation, and the same
// interface the rewind reads: ok, setCamera, readCamera, setRotation, rot, cam, world2screen, screen2world.
// It only has to be identical for the old and new builds. Returns null for points more than 120 degrees from the
// view centre ("behind the view"); handles fields up to 150 degrees and beyond.
const D2R = Math.PI / 180;
const norm = (v) => { const n = Math.hypot(...v); return [v[0] / n, v[1] / n, v[2] / n]; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const vec = (ra, dec) => [Math.cos(dec * D2R) * Math.cos(ra * D2R), Math.cos(dec * D2R) * Math.sin(ra * D2R), Math.sin(dec * D2R)];

export class SphereStub {
  constructor(W = 1280, H = 800) {
    this.ok = true; this.W = W; this.H = H; this.rot = 0;
    this.cam = { ra: 266.4, dec: -28.9, fov: 85 };
  }
  setCamera(ra, dec, fov) { this.cam = { ra, dec, fov }; }
  readCamera() { return { ...this.cam }; }
  setRotation(r) { this.rot = r; }
  _basis() {
    const c = vec(this.cam.ra, this.cam.dec);
    // east and north at the centre (the pole is used unless the centre sits on it)
    let e = cross([0, 0, 1], c); const n = Math.hypot(...e);
    e = n < 1e-12 ? [0, 1, 0] : [e[0] / n, e[1] / n, e[2] / n];
    return { c, e, n: cross(c, e) };
  }
  /** Screen pixel of a sky position (degrees), or null. Position angle runs east of north; east is to the left. */
  world2screen(ra, dec) {
    const { c, e, n } = this._basis(), v = vec(ra, dec);
    const th = Math.acos(Math.max(-1, Math.min(1, dot(v, c))));
    if (!(th < 120 * D2R)) return null;
    const pxPerRad = this.W / (this.cam.fov * D2R);
    const te = dot(v, e), tn = dot(v, n), pa = Math.atan2(te, tn), r = th * pxPerRad;
    const rr = this.rot * D2R;
    let x = -r * Math.sin(pa), y = -r * Math.cos(pa);
    const xr = x * Math.cos(rr) - y * Math.sin(rr), yr = x * Math.sin(rr) + y * Math.cos(rr);
    return { x: this.W / 2 + xr, y: this.H / 2 + yr };
  }
  screen2world(sx, sy) {
    const { c, e, n } = this._basis(), pxPerRad = this.W / (this.cam.fov * D2R);
    const rr = -this.rot * D2R, X = sx - this.W / 2, Y = sy - this.H / 2;
    const x = X * Math.cos(rr) - Y * Math.sin(rr), y = X * Math.sin(rr) + Y * Math.cos(rr);
    const r = Math.hypot(x, y) / pxPerRad; if (r >= Math.PI) return null;
    const pa = Math.atan2(-x, -y);
    const s = Math.sin(r), v = norm([0, 1, 2].map((i) => c[i] * Math.cos(r) + s * (e[i] * Math.sin(pa) + n[i] * Math.cos(pa))));
    return { ra: ((Math.atan2(v[1], v[0]) / D2R) % 360 + 360) % 360, dec: Math.asin(v[2]) / D2R };
  }
}
