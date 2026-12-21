// Hand-drawn canvas scatter chart with error bars, hover and click.
let themeCache = null;
const theme = () => {
  if (themeCache) return themeCache;
  const st = getComputedStyle(document.documentElement), g = (n) => st.getPropertyValue(n).trim();
  return (themeCache = { ink: g('--ink'), mute: g('--mute'), grid: g('--grid'), bg: g('--panel') });
};

export class ScatterChart {
  constructor(canvas, tipEl, opts) {
    Object.assign(this, { cv: canvas, tip: tipEl, o: opts, pts: [], hl: null, cur: null, hover: null, layout: null, message: '' });
    canvas.addEventListener('pointermove', (e) => this.onMove(e));
    canvas.addEventListener('pointerleave', () => this.setHover(null));
    canvas.addEventListener('click', () => { if (this.hover && opts.onClick) opts.onClick(this.hover); });
    new ResizeObserver(() => this.draw()).observe(canvas);
  }
  setData(pts, bands) { this.pts = pts; if (bands) this.o.bands = bands; this.message = ''; this.draw(); }
  setMessage(m) { this.pts = []; this.message = m; this.draw(); }
  highlight(id) { this.hl = id; this.draw(); }
  current(id) { this.cur = id; this.draw(); }
  setHover(p) {
    if (p === this.hover) return;
    this.hover = p; this.cv.style.cursor = p ? 'pointer' : 'default'; this.o.onHover?.(p);
    if (!p) this.tip.hidden = true; this.draw();
  }
  onMove(e) {
    const r = this.cv.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top; let best = null, bd = 196;
    for (const p of this.pts) if (p._sx !== undefined) { const d = (p._sx - mx) ** 2 + (p._sy - my) ** 2; if (d < bd) { bd = d; best = p; } }
    this.setHover(best);
    if (best) {
      this.tip.hidden = false; this.tip.innerHTML = this.o.tooltip(best);
      this.tip.style.left = Math.min(r.width - this.tip.offsetWidth - 4, Math.max(4, mx + 12)) + 'px';
      this.tip.style.top = Math.max(4, my - 8 - this.tip.offsetHeight) + 'px';
    }
  }
  draw() {
    const cv = this.cv, dpr = window.devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight; if (!W || !H) return;
    const rw = Math.round(W * dpr), rh = Math.round(H * dpr); if (cv.width !== rw || cv.height !== rh) { cv.width = rw; cv.height = rh; }
    const g = cv.getContext('2d'), { ink, mute, grid, bg } = theme(), L = 58, R = 12, T = 22, B = 40, pw = W - L - R, ph = H - T - B;
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H); g.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
    if (!this.pts.length) { g.fillStyle = mute; g.textAlign = 'center'; g.font = '13px system-ui, sans-serif'; g.fillText(this.message || 'No data', W / 2, H / 2); this.layout = null; return; }
    let x0 = Infinity, x1 = -Infinity, ys = [], nVis = 0, nGood = 0;
    for (const p of this.pts) if (!p.hidden) { nVis++; x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); if (!p.bad) { nGood++; ys.push(p.y - (p.err || 0), p.y + (p.err || 0)); } }
    if (nGood < nVis * 0.5) ys = this.pts.filter((p) => !p.hidden).map((p) => p.y);
    if (!isFinite(x0)) { g.fillStyle = mute; g.textAlign = 'center'; g.fillText('All points hidden', W / 2, H / 2); return; }
    ys.sort((a, b) => a - b);
    let y0 = ys[Math.floor(ys.length * 0.01)], y1 = ys[Math.ceil(ys.length * 0.99) - 1]; if (!(y1 > y0)) { y0 -= 1; y1 += 1; }
    const padY = (y1 - y0) * 0.08; y0 -= padY; y1 += padY;
    if (this.o.xDomain) [x0, x1] = this.o.xDomain; else { const px = (x1 - x0) * 0.04 || 1; x0 -= px; x1 += px; }
    const X = (v) => L + ((v - x0) / (x1 - x0)) * pw, Y = (v) => T + (1 - (v - y0) / (y1 - y0)) * ph; this.layout = { X, Y };
    (this.o.bands || []).forEach((b, i) => {
      const a = Math.max(L, X(b.x0)), c = Math.min(L + pw, X(b.x1)); if (c <= a) return;
      if (i % 2) { g.fillStyle = 'rgba(255,255,255,0.035)'; g.fillRect(a, T, c - a, ph); }
      g.fillStyle = mute; g.textAlign = 'center'; g.fillText(b.label, (a + c) / 2, T - 8);
      g.strokeStyle = grid; g.beginPath(); g.moveTo(a, T); g.lineTo(a, T + ph); g.stroke();
    });
    g.strokeStyle = grid; g.fillStyle = mute; g.lineWidth = 1; g.textAlign = 'right';
    for (const t of niceTicks(y0, y1, 5)) { const y = Math.round(Y(t)) + 0.5; g.beginPath(); g.moveTo(L, y); g.lineTo(L + pw, y); g.stroke(); g.fillText(fmtNum(t), L - 6, y + 4); }
    g.textAlign = 'center';
    for (const t of niceTicks(x0, x1, Math.max(3, Math.floor(pw / 90)))) { const x = Math.round(X(t)) + 0.5; g.fillText(this.o.xFmt ? this.o.xFmt(t) : fmtNum(t), x, T + ph + 15); g.beginPath(); g.moveTo(x, T + ph); g.lineTo(x, T + ph + 4); g.stroke(); }
    if (y0 < 0 && y1 > 0) { g.strokeStyle = 'rgba(255,255,255,.35)'; g.setLineDash([4, 4]); const y = Y(0); g.beginPath(); g.moveTo(L, y); g.lineTo(L + pw, y); g.stroke(); g.setLineDash([]); }
    g.fillStyle = ink; g.font = '12px system-ui, sans-serif'; g.fillText(this.o.xLabel, L + pw / 2, H - 6);
    g.save(); g.translate(13, T + ph / 2); g.rotate(-Math.PI / 2); g.fillText(this.o.yLabel, 0, 0); g.restore();
    g.save(); g.beginPath(); g.rect(L, T - 2, pw, ph + 4); g.clip();
    let off = 0;
    for (const p of this.pts) {
      if (p.hidden) { p._sx = undefined; continue; }
      if (p.y < y0 || p.y > y1) off++;
      const sx = X(p.x), sy = Y(p.y), dim = p.bad ? 0.5 : 1; p._sx = sx; p._sy = sy;
      if (p.err) { g.strokeStyle = p.color; g.lineWidth = 1; g.globalAlpha = dim * 0.55; g.beginPath(); g.moveTo(sx, Y(p.y - p.err)); g.lineTo(sx, Y(p.y + p.err)); g.stroke(); }
      if (p.xerr) { g.beginPath(); g.moveTo(X(p.x - p.xerr), sy); g.lineTo(X(p.x + p.xerr), sy); g.stroke(); }
      g.globalAlpha = dim; g.beginPath();
      if (p.shape === 'diamond') { const r = 5.2; g.moveTo(sx, sy - r); g.lineTo(sx + r, sy); g.lineTo(sx, sy + r); g.lineTo(sx - r, sy); g.closePath(); }
      else g.arc(sx, sy, 3.6, 0, 6.2832);
      if (p.bad) { g.strokeStyle = p.color; g.lineWidth = 1.5; g.stroke(); } else { g.fillStyle = p.color; g.fill(); g.strokeStyle = bg; g.lineWidth = 1.5; g.stroke(); }
    }
    g.globalAlpha = 1;
    if (off) { g.fillStyle = mute; g.textAlign = 'right'; g.font = '11px system-ui, sans-serif'; g.fillText(`${off} point${off > 1 ? 's' : ''} off scale`, L + pw - 4, T + 12); }
    for (const p of this.pts) if (p._sx !== undefined && !p.hidden) {
      const on = p === this.hover || p.id === this.hl, cur = p.id === this.cur;
      if (on || cur) { g.beginPath(); g.arc(p._sx, p._sy, on ? 8 : 7, 0, 6.2832); g.strokeStyle = on ? '#fff' : ink; g.lineWidth = on ? 2 : 1.5; if (cur && !on) g.setLineDash([3, 3]); g.stroke(); g.setLineDash([]); }
    }
    g.restore();
  }
}
export function fmtNum(v) { if (v == null || !isFinite(v)) return '—'; const a = Math.abs(v); return a !== 0 && (a >= 1e5 || a < 1e-3) ? v.toExponential(1) : a >= 100 ? v.toFixed(0) : a >= 10 ? v.toFixed(1) : (+v.toPrecision(3)).toString(); }
function niceTicks(a, b, n) { const raw = (b - a) / n, mag = 10 ** Math.floor(Math.log10(raw)), r = raw / mag, step = (r < 1.5 ? 1 : r < 3.5 ? 2 : r < 7.5 ? 5 : 10) * mag, out = []; for (let t = Math.ceil(a / step) * step; t <= b + 1e-9; t += step) out.push(+t.toFixed(10)); return out; }
