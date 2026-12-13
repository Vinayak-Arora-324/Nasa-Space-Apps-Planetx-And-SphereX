// Frame store, epoch clustering, per-frame background subtraction and co-adds.
export const EPOCH_GAP = 20;
export const BANDS = [null, { lo: 0.75, hi: 1.09 }, { lo: 1.1, hi: 1.62 }, { lo: 1.63, hi: 2.41 }, { lo: 2.42, hi: 3.82 }, { lo: 3.83, hi: 4.41 }, { lo: 4.42, hi: 5 }];

export function clusterEpochs(spans) {
  const out = [];
  for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0])) {
    const last = out.at(-1);
    if (last && a - last.hi <= EPOCH_GAP) last.hi = Math.max(last.hi, b); else out.push({ n: out.length + 1, lo: a, hi: b });
  }
  return out;
}
export function sampleFinite(a, max = 4096) {
  const step = Math.max(1, Math.floor(a.length / max)), t = [];
  for (let i = 0; i < a.length; i += step) if (a[i] === a[i]) t.push(a[i]);
  return t;
}
export const pctOf = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.round((p / 100) * (sorted.length - 1))))] : NaN);
export const medianOf = (a) => { const t = sampleFinite(a, 6000).sort((x, y) => x - y); return t.length ? pctOf(t, 50) : NaN; };

export class Store {
  constructor() { this.reset(); }
  reset() { Object.assign(this, { frames: [], failed: [], byId: new Map(), start: null, metaEpochs: null, version: 0 }); }
  setMeta(frames) { this.metaEpochs = frames.length ? clusterEpochs(frames.map((f) => [f.mjd, f.mjd_end || f.mjd])) : []; }
  epochRanges() { return this.metaEpochs?.length ? this.metaEpochs : clusterEpochs(this.frames.map((f) => [f.mjd, f.mjd])); }
  epochOf(mjd) { const r = this.epochRanges(); for (const e of r) if (mjd >= e.lo - 1e-6 && mjd <= e.hi + EPOCH_GAP) return e.n; return r.length || 1; }
  add(meta, img, flags) {
    if (!meta.ok) { this.failed.push(meta); this.version++; return null; }
    const f = { ...meta, img, flags, med: medianOf(img), _sub: null, epoch: this.epochOf(meta.mjd) };
    let lo = 0, hi = this.frames.length; while (lo < hi) { const m = (lo + hi) >> 1; if (this.frames[m].mjd <= f.mjd) lo = m + 1; else hi = m; }
    this.frames.splice(lo, 0, f); this.byId.set(f.id, f); this.version++; return f;
  }
  relabelEpochs() { for (const f of this.frames) f.epoch = this.epochOf(f.mjd); }
  count(det) { return this.frames.filter((f) => f.detector === det).length; }
}

export function subOf(f) {
  if (f._sub) return f._sub;
  const out = new Float32Array(f.img.length), m = f.med;
  for (let i = 0; i < out.length; i++) out[i] = f.img[i] - m;
  return (f._sub = out);
}
export function coadd(frames, npix, opts) {
  const N = npix * npix, n = frames.length, out = new Float32Array(N), fl = new Uint32Array(N), srcs = frames.map((f) => (opts.bg ? subOf(f) : f.img)), tmp = new Float32Array(n), mask = opts.flagMask >>> 0, sh = opts.shifts;
  for (let y = 0; y < npix; y++) for (let x = 0; x < npix; x++) {
    const p = y * npix + x; let m = 0, sum = 0;
    for (let k = 0; k < n; k++) {
      let q = p; if (sh) { const sx = x + sh[k][0], sy = y + sh[k][1]; if (sx < 0 || sy < 0 || sx >= npix || sy >= npix) continue; q = sy * npix + sx; }
      const fq = frames[k].flags[q]; fl[p] |= fq;
      const v = srcs[k][q]; if (v === v && !(mask && (fq & mask))) { tmp[m++] = v; sum += v; }
    }
    if (!m) out[p] = NaN; else if (opts.method === 'mean') out[p] = sum / m; else if (m === 1) out[p] = tmp[0];
    else { const s = tmp.subarray(0, m); s.sort(); out[p] = m & 1 ? s[m >> 1] : 0.5 * (s[(m >> 1) - 1] + s[m >> 1]); }
  }
  return { img: out, flags: fl };
}
