// Sphere view: full-window Aladin Lite with SPHEREx HiPS cube (falls back to proxied 2MASS, DSS2, or dark ground).
import { loadAladin, hipsUrl } from '../context.js';
import { wrap360 } from './util.js';

export const SPHEREX_HIPS = 'https://irsa.ipac.caltech.edu/data/hips/SPHEREx/spherex_allsky_cube';
export const FALLBACK_HIPS = '/api/hips/2mass-color';
export const SECONDARY_FALLBACK_HIPS = '/api/hips/dss2-color';
const CUBE = { depth: 102, emMin: 7.43e-7, emMax: 5.009e-6 }, C_LIGHT = 299792458, CUT_MIN = 30, SKY_PIXEL_DEG = 0.0035786, LOADED_VAR = 2;
const HIDE_UI = Object.fromEntries(['Reticle', 'ZoomControl', 'FullscreenControl', 'LayersControl', 'GotoControl', 'Frame', 'CooGridControl', 'ProjectionControl', 'SettingsControl', 'ShareControl', 'StatusBar', 'SimbadPointerControl', 'ContextMenu', 'CatalogControl', 'Fov', 'FullscreenControl2'].map((k) => ['show' + k, false]));

export class Sphere {
  constructor(host) { Object.assign(this, { host, al: null, A: null, cube: null, source: 'none', cam: { ra: 285, dec: -8, fov: 85 }, rot: 0, band: 2, onSource: () => {} }); }
  get ok() { return !!this.al; }
  async init(cam) {
    Object.assign(this.cam, cam);
    try {
      const A = (this.A = await loadAladin());
      this.al = A.aladin(this.host, { survey: [], log: false, target: `${this.cam.ra} ${this.cam.dec}`, fov: this.cam.fov, cooFrame: 'ICRSd', projection: 'SIN', backgroundColor: 'rgb(5,7,11)', ...HIDE_UI });
      try { this.al.setBackgroundColor?.('rgb(5,7,11)'); } catch (_) { /* optional */ }
      this._loadSurvey(); return true;
    } catch (e) { this.al = null; this.source = 'none'; this.error = e; this.onSource('none'); return false; }
  }
  _loadSurvey() {
    const { A, al } = this;
    const chain = [
      { url: SPHEREX_HIPS, name: 'spherex', timeout: 12000, isCube: true },
      { url: hipsUrl(FALLBACK_HIPS), name: '2mass', timeout: 8000, isCube: false },
      { url: hipsUrl(SECONDARY_FALLBACK_HIPS), name: 'dss2', timeout: 8000, isCube: false },
    ];
    const tryStep = (i) => {
      if (i >= chain.length) { this.source = 'none'; this.onSource('none'); return; }
      const { url, name, timeout, isCube } = chain[i];
      let settled = false, timer = null;
      const fail = () => { if (settled) return; settled = true; clearTimeout(timer); tryStep(i + 1); };
      try {
        al.setBaseImageLayer(A.imageHiPS(url, {
          successCallback: (hips) => {
            if (settled) return;
            settled = true; clearTimeout(timer);
            if (isCube) { this.cube = hips; try { hips.setCuts(CUT_MIN, 255); } catch (_) { /* default */ } this.setBand(this.band); }
            this.source = name; this.onSource(name);
          },
          errorCallback: fail,
        }));
        if (!settled) timer = setTimeout(fail, timeout);
      } catch (_) { fail(); }
    };
    tryStep(0);
  }
  setBand(d) {
    this.band = d; if (!this.cube) return;
    const fLo = C_LIGHT / CUBE.emMax, fHi = C_LIGHT / CUBE.emMin;
    try { this.cube.setFrequency({ value: fLo + (17 * (d - 1) + 8.5) / CUBE.depth * (fHi - fLo), unit: 'Hz' }); } catch (_) { /* not ready */ }
  }
  soften(fov) {
    if (!this.host || !(fov > 0)) return;
    const mag = (SKY_PIXEL_DEG * (this.host.clientWidth || 1440)) / fov, sd = mag > 1.6 ? Math.min(16, Math.round(0.4 * (mag - 1) * 2) / 2) : 0;
    if (sd !== this._sd) { this._sd = sd; this.host.style.filter = sd ? `blur(${sd}px)` : ''; }
  }
  setCamera(ra, dec, fov) { this.cam = { ra, dec, fov }; this.soften(fov); if (this.al) try { this.al.gotoRaDec(ra, dec); this.al.setFoV(fov); } catch (_) { /* mid-load */ } }
  setCenter(ra, dec) { this.setCamera(ra, dec, this.cam.fov); }
  async loaded() {
    if (!this.al) return 0;
    try {
      const W = 96, H = 54, CX = 8, CY = 6, img = new Image(); img.src = await this.al.getViewDataURL({ format: 'image/png', width: W, height: H, logo: false }); await img.decode();
      const c = Object.assign(document.createElement('canvas'), { width: W, height: H }), g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0, W, H);
      const d = g.getImageData(0, 0, W, H).data, s = new Float64Array(CX * CY), s2 = new Float64Array(CX * CY), n = new Float64Array(CX * CY);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = 4 * (y * W + x), v = 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2], k = Math.floor(y * CY / H) * CX + Math.floor(x * CX / W); s[k] += v; s2[k] += v * v; n[k]++; }
      let ok = 0; for (let k = 0; k < CX * CY; k++) if (s2[k] / n[k] - (s[k] / n[k]) ** 2 > LOADED_VAR) ok++;
      return ok / (CX * CY);
    } catch (_) { return 0; }
  }
  async snapshot() { if (!this.al) return null; try { return { img: await this.al.getViewDataURL({ format: 'image/jpeg', logo: false }), blur: this._sd || 0 }; } catch (_) { return null; } }
  setRotation(deg) { this.rot = deg; if (this.al) try { this.al.setRotation(deg || 1e-9); } catch (_) { /* mid-load */ } }
  readCamera() {
    if (this.al) try { const [ra, dec] = this.al.getRaDec(), f = this.al.getFoV(); if (isFinite(ra) && isFinite(dec) && f && isFinite(f[0])) this.cam = { ra: wrap360(ra), dec, fov: f[0] }; this.soften(this.cam.fov); } catch (_) { /* keep */ }
    return this.cam;
  }
  world2screen(ra, dec) { if (!this.al) return null; try { const p = this.al.world2pix(ra, dec); return p && isFinite(p[0]) ? { x: p[0], y: p[1] } : null; } catch (_) { return null; } }
  screen2world(x, y) { if (!this.al) return null; try { const w = this.al.pix2world(x, y); return w && isFinite(w[0]) ? { ra: wrap360(w[0]), dec: w[1] } : null; } catch (_) { return null; } }
}
