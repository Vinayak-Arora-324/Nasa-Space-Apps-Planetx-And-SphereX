// Recording CanvasRenderingContext2D stand-in for rewind-parity.mjs.
const I = [1, 0, 0, 1, 0, 0];
const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const PROPS = ['fillStyle', 'strokeStyle', 'lineWidth', 'font', 'globalAlpha', 'globalCompositeOperation', 'textAlign', 'textBaseline', 'lineCap', 'shadowColor', 'shadowBlur', 'letterSpacing'];
class Gradient { constructor(kind, args) { this.kind = kind; this.args = args; this.stops = []; } addColorStop(o, c) { this.stops.push([o, c]); } }
export const fontPx = (font) => { const m = /(\d+(?:\.\d+)?)px/.exec(font || ''); return m ? parseFloat(m[1]) : 10; };

export class RecordingContext {
  constructor(name) {
    Object.assign(this, { name, ops: [], enabled: true, canvas: { width: 0, height: 0 }, fillStyle: '#000', strokeStyle: '#000', lineWidth: 1, font: '10px sans-serif', globalAlpha: 1, globalCompositeOperation: 'source-over', textAlign: 'start', textBaseline: 'alphabetic', lineCap: 'butt', shadowColor: 'rgba(0,0,0,0)', shadowBlur: 0, letterSpacing: '0px', _dash: [], _m: I.slice(), _stack: [], _path: [] });
  }
  save() { const s = {}; for (const k of PROPS) s[k] = this[k]; this._stack.push({ m: this._m.slice(), d: this._dash, s }); }
  restore() { const t = this._stack.pop(); if (t) { this._m = t.m; this._dash = t.d; Object.assign(this, t.s); } }
  setLineDash(d) { this._dash = d.slice(); }
  getLineDash() { return this._dash.slice(); }
  setTransform(a, b, c, d, e, f) { this._m = [a, b, c, d, e, f]; }
  resetTransform() { this._m = I.slice(); }
  translate(x, y) { this._m = mul(this._m, [1, 0, 0, 1, x, y]); }
  rotate(r) { const c = Math.cos(r), s = Math.sin(r); this._m = mul(this._m, [c, s, -s, c, 0, 0]); }
  scale(x, y) { this._m = mul(this._m, [x, 0, 0, y, 0, 0]); }
  createLinearGradient(...a) { return new Gradient('linear', a); }
  createRadialGradient(...a) { return new Gradient('radial', a); }
  measureText(t) { return { width: 0.55 * fontPx(this.font) * String(t).length }; }
  beginPath() { this._path = []; }
  closePath() { this._path.push(['Z']); }
  moveTo(x, y) { this._path.push(['M', ...apply(this._m, x, y)]); }
  lineTo(x, y) { this._path.push(['L', ...apply(this._m, x, y)]); }
  arc(x, y, r, a0, a1, ccw = false) { this._path.push(['A', ...apply(this._m, x, y), r * Math.hypot(this._m[0], this._m[1]), a0, a1, ccw ? 1 : 0]); }
  ellipse(x, y, rx, ry, rot, a0, a1, ccw = false) { this._path.push(['E', ...apply(this._m, x, y), rx, ry, rot, a0, a1, ccw ? 1 : 0]); }
  rect(x, y, w, h) { this._path.push(['R', ...apply(this._m, x, y), w, h]); }
  _style(s) { return s instanceof Gradient ? { grad: s.kind, args: s.args, stops: s.stops } : String(s); }
  _op(k, style, extra = {}) {
    if (this.enabled) this.ops.push({ k, style: this._style(style), lw: this.lineWidth, dash: this._dash.slice(), alpha: this.globalAlpha, comp: this.globalCompositeOperation, path: this._path.map((p) => p.slice()), ...extra });
  }
  fill() { this._op('fill', this.fillStyle); }
  stroke() { this._op('stroke', this.strokeStyle); }
  _rect(k, st, x, y, w, h) { const p = this._path; this._path = [['R', ...apply(this._m, x, y), w, h]]; this._op(k, st); this._path = p; }
  fillRect(x, y, w, h) { this._rect('fillRect', this.fillStyle, x, y, w, h); }
  clearRect(x, y, w, h) { this._rect('clearRect', 'clear', x, y, w, h); }
  drawImage(img, x = 0, y = 0, w, h) { this._op('drawImage', '', { img: img?.name || 'image', at: [x, y, w, h] }); }
  fillText(text, x, y) { if (this.enabled) { const [px, py] = apply(this._m, x, y); this.ops.push({ k: 'text', text: String(text), x: px, y: py, font: this.font, style: this._style(this.fillStyle), align: this.textAlign, base: this.textBaseline, alpha: this.globalAlpha }); } }
  clip() {}
  take() { const o = this.ops; this.ops = []; return o; }
}
