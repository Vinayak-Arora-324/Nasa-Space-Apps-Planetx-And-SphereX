"""Pure numpy/scipy per-frame Gaussian source fitting and smooth background estimation."""
from __future__ import annotations

import collections, math
from dataclasses import dataclass, field

import numpy as np
from scipy import ndimage as ndi
from scipy.interpolate import RectBivariateSpline
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree

from .geometry import mad_sigma

MODEL_VERSION, FWHM_PER_SIGMA = 1, 2.0 * math.sqrt(2.0 * math.log(2.0))
STAMP_FWHM, LINK_FWHM, EXT_RATIO = 2.2, 1.5, 1.5
WIDTH_FIT_SNR, PRIOR_MIN_SNR, HALO_FRAC = 10.0, 3.0, 0.35
SAT_MIN_SNR, SPIKE_REL, LM_ITERS, LM_TOL = 300.0, 0.6, 16, 0.004
HALO_MIN_SNR, QUALITY_CLIP, KMAX, CHUNK_ELEMS = 500.0, 5.0, 16, 1_200_000
_FLOAT = ("x", "y", "A", "s", "cx", "cy", "rb", "sx", "sy", "sA", "snr", "xm", "ym", "sm", "Am")
_BOOL = ("sat", "ext", "alive")

@dataclass
class Prior:
    x: float; y: float; cat: dict = field(default_factory=dict)

@dataclass
class FrameModel:
    sources: list; background: np.ndarray; leftover: np.ndarray; psf_fwhm_px: float; noise: float; quality: float

def _mad_sigma(v: np.ndarray) -> float: return mad_sigma(v, max_n=400_000)

def _mesh_median(a: np.ndarray, min_n: int):
    s = np.sort(a, axis=-1); n = np.count_nonzero(~np.isnan(s), axis=-1)
    m = 0.5 * (np.take_along_axis(s, np.maximum((n - 1) // 2, 0)[..., None], -1)
               + np.take_along_axis(s, np.maximum(n // 2, 0)[..., None], -1))[..., 0]
    ok = n >= min_n
    return np.where(ok, m, np.nan), ok

def _background(data: np.ndarray, valid: np.ndarray, box: int, sigma: float) -> np.ndarray:
    ny, nx = data.shape; gy, gx = -(-ny // box), -(-nx // box)
    a = np.full((gy * box, gx * box), np.nan, np.float32); a[:ny, :nx] = np.where(valid, data, np.nan)
    a = a.reshape(gy, box, gx, box).transpose(0, 2, 1, 3).reshape(gy, gx, box * box)
    min_n = max(8, int(0.2 * box * box)); m, ok = _mesh_median(a, min_n)
    if not ok.any(): return np.zeros((ny, nx), np.float64)
    sg = max(sigma, 1e-30)
    for _ in range(2):
        a = np.where((a > m[..., None] + 3 * sg) | (a < m[..., None] - 3 * sg), np.nan, a)
        m, ok2 = _mesh_median(a, min_n); ok &= ok2; m = np.where(ok, m, np.nan)
    if not ok.all(): m = m[tuple(ndi.distance_transform_edt(~ok, return_distances=False, return_indices=True))]
    if gy < 2 or gx < 2: return np.full((ny, nx), float(np.mean(m)), np.float64)
    return RectBivariateSpline((np.arange(gy) + 0.5) * box - 0.5, (np.arange(gx) + 0.5) * box - 0.5,
                               m.astype(np.float64), kx=min(3, gy - 1), ky=min(3, gx - 1), s=0)(np.arange(ny), np.arange(nx))

def _detect(resid, valid, noise, sig, nsigma, sup_r, max_n):
    r0, w = np.where(valid, resid, 0.0), valid.astype(np.float64)
    t = np.arange(-int(math.ceil(4 * sig)), int(math.ceil(4 * sig)) + 1, dtype=np.float64)
    s1, s2 = np.exp(-0.5 * t * t / sig ** 2).sum(), np.exp(-t * t / sig ** 2).sum()
    num = ndi.gaussian_filter(r0, sig, mode="constant", truncate=4.0) * s1 * s1
    den = ndi.gaussian_filter(w, sig / math.sqrt(2.0), mode="constant", truncate=4.0 * math.sqrt(2.0)) * s2 * s2
    snr = np.where(den > 0.25 * s2 * s2, num / (noise * np.sqrt(np.maximum(den, 1e-30))), -np.inf)
    yy, xx = np.nonzero((snr > nsigma) & (ndi.maximum_filter(snr, size=3, mode="constant", cval=-np.inf) == snr))
    if yy.size == 0: return yy, xx, np.zeros(0), np.zeros(0)
    sn, amp = snr[yy, xx], num[yy, xx] / den[yy, xx]; o = np.argsort(-sn, kind="stable")
    yy, xx, sn, amp = yy[o], xx[o], sn[o], amp[o]
    if yy.size > 1 and len(pr := cKDTree(np.c_[xx, yy].astype(float)).query_pairs(sup_r, output_type="ndarray")):
        drop = np.zeros(yy.size, bool); drop[np.maximum(pr[:, 0], pr[:, 1])] = True
        yy, xx, sn, amp = yy[~drop], xx[~drop], sn[~drop], amp[~drop]
    return yy[:max_n], xx[:max_n], amp[:max_n], sn[:max_n]

class _Src:
    def __init__(self):
        self.n, self.prior = 0, np.zeros(0, int)
        for k in _FLOAT: setattr(self, k, np.zeros(0))
        for k in _BOOL: setattr(self, k, np.zeros(0, bool))

    def add(self, x, y, A, s, rb, prior):
        m, z, ss = len(x), np.zeros(len(x)), np.full(len(x), float(s))
        cols = dict(x=x, y=y, A=A, s=ss, cx=x, cy=y, rb=np.full(m, float(rb)),
                    sx=z + np.inf, sy=z + np.inf, sA=z + np.inf, snr=z, xm=x, ym=y, sm=ss, Am=z)
        for k in _FLOAT: setattr(self, k, np.concatenate([getattr(self, k), np.asarray(cols[k], float)]))
        for k, v in (("sat", False), ("ext", False), ("alive", True)):
            setattr(self, k, np.concatenate([getattr(self, k), np.full(m, v)]))
        self.prior = np.concatenate([self.prior, np.asarray(prior, int)]); self.n += m
        return np.arange(self.n - m, self.n)

    @property
    def fwhm(self): return self.s * FWHM_PER_SIGMA
    def snapshot(self):
        self.xm, self.ym, self.sm, self.Am = self.x.copy(), self.y.copy(), self.s.copy(), np.where(self.alive, self.A, 0.0)

    def render(self, shape):
        ny, nx = shape; out = np.zeros(ny * nx); sel = (self.A * self.alive) != 0
        x, y, A, s = self.x[sel], self.y[sel], (self.A * self.alive)[sel], self.s[sel]
        if x.size == 0: return out.reshape(ny, nx)
        h = np.ceil(STAMP_FWHM * s * FWHM_PER_SIGMA).astype(int)
        for hv in np.unique(h):
            m, off = h == hv, np.arange(-hv, hv + 1)
            px, py = np.rint(x[m]).astype(int)[:, None] + off, np.rint(y[m]).astype(int)[:, None] + off
            gx = np.exp(-0.5 * (px - x[m, None]) ** 2 / s[m, None] ** 2)
            gy = np.exp(-0.5 * (py - y[m, None]) ** 2 / s[m, None] ** 2) * A[m, None]
            ok = ((py >= 0) & (py < ny))[:, :, None] & ((px >= 0) & (px < nx))[:, None, :]
            flat = np.clip(py, 0, ny - 1)[:, :, None] * nx + np.clip(px, 0, nx - 1)[:, None, :]
            out += np.bincount(flat[ok], weights=(gy[:, :, None] * gx[:, None, :])[ok], minlength=ny * nx)
        return out.reshape(ny, nx)

def _make_groups(st: _Src, idx: np.ndarray):
    if idx.size == 0: return []
    pts, fw, labels = np.c_[st.x[idx], st.y[idx]], st.fwhm[idx], np.arange(idx.size)
    if idx.size > 1 and len(pr := cKDTree(pts).query_pairs(LINK_FWHM * fw.max(), output_type="ndarray")):
        pr = pr[np.hypot(*(pts[pr[:, 0]] - pts[pr[:, 1]]).T) < 0.5 * LINK_FWHM * (fw[pr[:, 0]] + fw[pr[:, 1]])]
        if len(pr): _, labels = connected_components(coo_matrix((np.ones(len(pr)), (pr[:, 0], pr[:, 1])), shape=(idx.size,) * 2), directed=False)
    order, groups = np.argsort(labels, kind="stable"), []
    for part in np.split(order, np.flatnonzero(np.diff(labels[order])) + 1):
        mem = idx[part]
        if mem.size > KMAX: mem = mem[np.argsort(st.y[mem])]; groups.extend(mem[i:i + KMAX] for i in range(0, mem.size, KMAX))
        else: groups.append(mem)
    return groups

def _solve(Hm, g=None):
    try: return np.linalg.inv(Hm) if g is None else np.linalg.solve(Hm, g[..., None])[..., 0]
    except np.linalg.LinAlgError:
        inv = np.linalg.pinv(Hm)
        return inv if g is None else (inv @ g[..., None])[..., 0]

def _fit_chunk(ctx, ids, width_free):
    st, resid, valid, noise, psf_sig = ctx; ny, nx, (N, K) = *resid.shape, ids.shape
    x, y, s, A = st.x[ids].copy(), st.y[ids].copy(), st.s[ids].copy(), st.A[ids].copy()
    cx, cy, rb, prior = st.cx[ids], st.cy[ids], st.rb[ids], st.prior[ids] >= 0
    hk = np.ceil(STAMP_FWHM * np.where(width_free, np.maximum(s, 3 * psf_sig), s) * FWHM_PER_SIGMA)
    x0, x1 = np.clip(np.floor((x - hk).min(1)), 0, nx - 1).astype(int), np.clip(np.ceil((x + hk).max(1)), 0, nx - 1).astype(int)
    y0, y1 = np.clip(np.floor((y - hk).min(1)), 0, ny - 1).astype(int), np.clip(np.ceil((y + hk).max(1)), 0, ny - 1).astype(int)
    rows, cols = y0[:, None] + np.arange(int((y1 - y0).max()) + 1), x0[:, None] + np.arange(int((x1 - x0).max()) + 1)
    inb = (rows <= y1[:, None])[:, :, None] & (cols <= x1[:, None])[:, None, :]
    rc, cc = np.minimum(rows, ny - 1), np.minimum(cols, nx - 1)
    V = valid[rc[:, :, None], cc[:, None, :]] & inb
    masked, rf, cf, Vf = inb & ~V, rows.astype(float), cols.astype(float), V.astype(float)
    Rz = np.where(V, resid[rc[:, :, None], cc[:, None, :]], 0.0)
    def gauss(P):
        dy, dx = rf[:, None, :, None] - P[:, :, 2, None, None], cf[:, None, None, :] - P[:, :, 1, None, None]
        r2 = dx * dx + dy * dy
        return np.exp(-0.5 * r2 / P[:, :, 3, None, None] ** 2), dx, dy, r2
    P, Po = np.stack([A, x, y, s], axis=2), np.stack([st.Am[ids], st.xm[ids], st.ym[ids], st.sm[ids]], axis=2)
    D = Rz + (Po[:, :, 0, None, None] * gauss(Po)[0]).sum(1) * Vf
    free = np.ones((N, K, 4), bool); free[:, :, 3] = width_free; s_lo, s_hi = 0.7 * psf_sig, 8.0 * psf_sig
    Gm = (gauss(P)[0] * Vf[:, None]).reshape(N, K, -1)
    Hl = np.einsum("nkp,njp->nkj", Gm, Gm)
    Hl += np.eye(K) * (1e-9 * np.trace(Hl, axis1=1, axis2=2)[:, None, None] + 1e-12)
    P[:, :, 0] = np.maximum(_solve(Hl, np.einsum("nkp,np->nk", Gm, D.reshape(N, -1))), 0.0)
    cost = lambda Q: (((D - (Q[:, :, 0, None, None] * gauss(Q)[0]).sum(1)) ** 2) * Vf).sum((1, 2))
    def jac(Q, fr):
        g, dx, dy, r2 = gauss(Q); sg, ag = Q[:, :, 3, None, None], Q[:, :, 0, None, None] * g
        J = np.stack([g, ag * dx / sg ** 2, ag * dy / sg ** 2, ag * r2 / sg ** 3], axis=2)
        return (J * Vf[:, None, None] * fr[..., None, None]).reshape(N, 4 * K, -1), ag.sum(1)
    frf, eye = free.astype(float), np.eye(4 * K)
    frozen = (~free).reshape(N, 4 * K).astype(float)[:, :, None] * eye
    lam, c0 = np.full(N, 1e-2), cost(P)
    for _ in range(LM_ITERS):
        J, m = jac(P, frf)
        Hm, gr = np.einsum("nip,njp->nij", J, J), np.einsum("nip,np->ni", J, ((D - m) * Vf).reshape(N, -1))
        dg = np.einsum("nii->ni", Hm)
        step = _solve(Hm + lam[:, None, None] * (dg[:, :, None] * eye) + frozen + eye * (1e-12 + 1e-9 * dg.max(1)[:, None, None]), gr).reshape(N, K, 4)
        step[:, :, 1:3] = np.clip(step[:, :, 1:3], -1.0, 1.0); step[:, :, 3] = np.clip(step[:, :, 3], -0.25 * P[:, :, 3], 0.25 * P[:, :, 3])
        Pn = P + step
        Pn[:, :, 0], Pn[:, :, 3] = np.maximum(Pn[:, :, 0], 0.0), np.clip(Pn[:, :, 3], s_lo, s_hi)
        Pn[:, :, 1], Pn[:, :, 2] = np.clip(Pn[:, :, 1], cx - rb, cx + rb), np.clip(Pn[:, :, 2], cy - rb, cy + rb)
        c1 = cost(Pn); acc = c1 < c0
        P, c0 = np.where(acc[:, None, None], Pn, P), np.where(acc, c1, c0)
        lam = np.clip(np.where(acc, lam * 0.25, lam * 8.0), 1e-7, 1e9)
        mv = np.maximum(np.abs(step[:, :, 1:3]).max((1, 2)), np.abs(step[:, :, 3] / P[:, :, 3]).max(1))
        if ((acc & (mv < LM_TOL)) | (lam > 1e5)).all(): break
    def variances(fr):
        J, _ = jac(P, fr); Hm = np.einsum("nip,njp->nij", J, J); dg = np.einsum("nii->ni", Hm)
        Hm = Hm + (fr.reshape(N, 4 * K) == 0).astype(float)[:, :, None] * eye + eye * (1e-9 * dg.max(1)[:, None, None] + 1e-12)
        return np.maximum(np.einsum("nii->ni", _solve(Hm)), 0.0).reshape(N, K, 4) * noise ** 2
    var_full, fr2 = variances(frf), frf.copy()
    fr2[prior[..., None] & np.array([False, True, True, False])] = 0.0
    var_a = variances(fr2)
    sat = ((gauss(P)[3] <= (0.5 * P[:, :, 3, None, None] * FWHM_PER_SIGMA) ** 2) & masked[:, None]).any((2, 3))
    sA = np.where((V.sum((1, 2)) < 4 * K + 2)[:, None], np.inf, np.sqrt(var_a[:, :, 0]))
    return dict(x=P[:, :, 1], y=P[:, :, 2], A=P[:, :, 0], s=P[:, :, 3],
                sx=np.sqrt(var_full[:, :, 1]), sy=np.sqrt(var_full[:, :, 2]), sA=sA, sat=sat)

def _fit_groups(ctx, st: _Src, dirty: np.ndarray, width_free: np.ndarray):
    psf_sig, n = ctx[4], st.n
    groups = [g for g in _make_groups(st, np.flatnonzero(st.alive)) if dirty[g].any()]
    res = {**{k: np.full(n, np.nan) for k in ("x", "y", "A", "s", "sx", "sy", "sA")}, "sat": np.zeros(n, bool)}
    gid, by_k = np.full(n, -1), {}
    for gi, g in enumerate(groups): gid[g] = gi; by_k.setdefault(len(g), []).append(g)
    for K, gl in by_k.items():
        ids = np.array(gl)
        hk = np.ceil(STAMP_FWHM * np.where(width_free[ids], np.maximum(st.s[ids], 3 * psf_sig), st.s[ids]) * FWHM_PER_SIGMA)
        ext = ((st.x[ids] + hk).max(1) - (st.x[ids] - hk).min(1) + 2) * ((st.y[ids] + hk).max(1) - (st.y[ids] - hk).min(1) + 2)
        o = np.argsort(ext); ids, ext, i = ids[o], ext[o], 0
        while i < len(ids):
            j = i + 1
            while j < len(ids) and (j + 1 - i) * K * ext[j] * 1.1 <= CHUNK_ELEMS: j += 1
            flat = ids[i:j].ravel()
            for k, v in _fit_chunk(ctx, ids[i:j], width_free[ids[i:j]]).items(): res[k][flat] = v.ravel()
            i = j
    return res, gid

def _apply(st: _Src, res, mask):
    for k in ("x", "y", "A", "s", "sx", "sy", "sA", "sat"): getattr(st, k)[mask] = res[k][mask]
    sa = st.sA[mask]
    st.snr[mask] = np.where(np.isfinite(sa) & (sa > 0), st.A[mask] / np.where(sa > 0, sa, 1.0), 0.0)

def _prune(st: _Src, nsigma):
    thr = np.where(st.prior >= 0, PRIOR_MIN_SNR, max(0.7 * nsigma, 3.0))
    st.alive[st.alive & ~((st.A > 0) & (st.snr >= thr) & np.isfinite(st.x))] = False; st.A[~st.alive] = 0.0

def _disc_pixels(st: _Src, ci: np.ndarray, rad: float, ny: int, nx: int):
    r = int(math.ceil(rad)); off = np.arange(-r, r + 1)
    oy, ox = np.nonzero(off[:, None] ** 2 + off[None, :] ** 2 <= rad * rad)
    return (np.clip(np.rint(st.y[ci])[:, None].astype(int) + oy - r, 0, ny - 1),
            np.clip(np.rint(st.x[ci])[:, None].astype(int) + ox - r, 0, nx - 1))

def _kill_spikes(st: _Src, new: np.ndarray, left, valid) -> bool:
    if (ci := new[st.alive[new] & (st.snr[new] > 10.0)]).size == 0: return False
    py, px = _disc_pixels(st, ci, 1.5, *left.shape); ok = valid[py, px]
    res = (np.abs(left[py, px]) * ok).sum(1)
    own = np.maximum((st.A[ci][:, None] * np.exp(-0.5 * ((px - st.x[ci][:, None]) ** 2 + (py - st.y[ci][:, None]) ** 2)
                                                 / st.s[ci][:, None] ** 2) * ok).sum(1), 1e-30)
    if (bad := ci[res > SPIKE_REL * own]).size == 0: return False
    st.alive[bad], st.A[bad] = False, 0.0; return True

def match_catalog(sources: list, priors: list, max_sep_px: float) -> None:
    if not sources or not priors: return
    sp, pp, k = np.array([[s["x"], s["y"]] for s in sources], float), np.array([[p.x, p.y] for p in priors], float), min(4, len(priors))
    d, j = (a.reshape(len(sources), k) for a in cKDTree(pp).query(sp, k=k, distance_upper_bound=max_sep_px))
    si, ki = np.nonzero(np.isfinite(d)); used_s, used_p = set(), set()
    for o in np.argsort(d[si, ki], kind="stable"):
        a, b = int(si[o]), int(j[si[o], ki[o]])
        if a not in used_s and b not in used_p:
            used_s.add(a); used_p.add(b); sources[a]["cat"] = {**priors[b].cat, "sep_px": float(d[si[o], ki[o]])}

def _absorb_into_saturated(out: list[dict], psf: float) -> list[dict]:
    if not (sats := [s for s in out if s["saturated"]]): return out
    gone = set()
    for s in sorted(sats, key=lambda q: -q["amp"]):
        if id(s) in gone: continue
        for q in out:
            if q is not s and id(q) not in gone and q["cat"] is None and q["amp"] < s["amp"] and math.hypot(q["x"] - s["x"], q["y"] - s["y"]) < psf:
                s["flux"] += q["flux"]; s["flux_err"] = math.hypot(s["flux_err"], q["flux_err"]); gone.add(id(q))
    kept = [q for q in out if id(q) not in gone]
    counts = collections.Counter(q["blend"] for q in kept if q["blend"] is not None)
    for k, q in enumerate(kept):
        q["id"] = k
        if q["blend"] is not None and counts[q["blend"]] < 2: q["blend"] = None
    return kept

def fit_frame(img, bad=None, psf_fwhm_px: float = 2.0, priors=None, *, nsigma: float = 5.0, max_sources: int = 2000) -> FrameModel:
    img = np.array(img, dtype=np.float64); ny, nx = img.shape
    finite = np.isfinite(img); valid = finite if bad is None else (finite & ~np.asarray(bad, bool))
    psf, sig = float(psf_fwhm_px), float(psf_fwhm_px) / FWHM_PER_SIGMA
    nan_bg = lambda b: np.where(finite, b, np.nan).astype(np.float32)
    trivial = lambda b, n=0.0: FrameModel([], nan_bg(b), np.where(finite, img - b, np.nan).astype(np.float32), psf, float(n), 1.0)
    if valid.sum() < 64: return trivial(np.zeros((ny, nx)))
    box = int(min(max(int(np.clip(round(min(ny, nx) / 64), 8, 16)), math.ceil(4 * psf)), 32, max(min(ny, nx) // 2, 4)))
    diff_d = (img[:, 1:] - img[:, :-1])[valid[:, 1:] & valid[:, :-1]]
    bg = _background(img, valid, box, _mad_sigma(diff_d) / math.sqrt(2.0) if diff_d.size else 0.0)
    if not (noise := _mad_sigma((img - bg)[valid])) > 0: return trivial(bg)
    noise_fit, st, M, sat_done = noise, _Src(), np.zeros((ny, nx)), [np.zeros(0, bool)]
    ctx_for = lambda r: (st, r, valid, noise, sig)
    mask_of = lambda idx: np.isin(np.arange(st.n), idx)
    def width_stage(new_mask, resid) -> bool:
        if not (cand := new_mask & st.alive & (st.prior < 0) & (st.snr >= WIDTH_FIT_SNR)).any(): return False
        ci = np.flatnonzero(cand); py, px = _disc_pixels(st, ci, 1.3 * psf, ny, nx); rr, vv = resid[py, px], valid[py, px]
        cand[ci[((rr ** 2) * vv).sum(1) / np.maximum(vv.sum(1), 1) / noise ** 2 < 2.5]] = False
        if not cand.any(): return False
        s_old = st.s.copy(); st.s[cand] *= 1.2
        res, gid = _fit_groups(ctx_for(resid), st, cand, cand)
        ext = cand & (res["s"] * FWHM_PER_SIGMA > EXT_RATIO * psf)
        acc = np.isin(gid, np.unique(gid[ext])) & (gid >= 0)
        _apply(st, res, acc); st.s[cand & ~acc] = s_old[cand & ~acc]; st.ext |= ext & acc
        return bool(acc.any())
    def sat_stage(resid) -> bool:
        cand, done = st.alive & st.sat & ~st.ext & (st.A > SAT_MIN_SNR * noise), sat_done[0]
        cand[:done.size] &= ~done
        if not cand.any(): return False
        sat_done[0] = np.concatenate([done | cand[:done.size], cand[done.size:]])
        s_old = st.s.copy(); st.s[cand] = np.maximum(st.s[cand] * 1.6, 1.6 * sig)
        res, gid = _fit_groups(ctx_for(resid), st, cand, cand); acc = (gid >= 0) & np.isfinite(res["A"])
        _apply(st, res, acc); st.s[cand & ~acc] = s_old[cand & ~acc]
        return bool(acc.any())
    if (pri := [(i, p) for i, p in enumerate(priors or [])
                if np.isfinite(p.x) and np.isfinite(p.y) and -1.5 <= p.x <= nx - 0.5 and -1.5 <= p.y <= ny - 0.5]):
        if len(pri) > max_sources:
            pri = sorted(pri, key=lambda ip: float(m) if isinstance(m := (ip[1].cat or {}).get("mag"), (int, float)) and np.isfinite(m) else 99.0)[:max_sources]
        px, py = np.array([p.x for _, p in pri], float), np.array([p.y for _, p in pri], float)
        ix, iy = np.clip(np.rint(px).astype(int), 0, nx - 1), np.clip(np.rint(py).astype(int), 0, ny - 1)
        dirty = mask_of(st.add(px, py, np.maximum(np.where(valid[iy, ix], (img - bg)[iy, ix], 0.0), 0.0), sig, 0.5, [i for i, _ in pri]))
        _apply(st, _fit_groups(ctx_for(img - bg), st, dirty, np.zeros(st.n, bool))[0], dirty)
        _prune(st, nsigma); M = st.render((ny, nx)); st.snapshot()
        if sat_stage(img - bg - M): M = st.render((ny, nx)); st.snapshot()
    for _ in range(3):
        resid = img - bg - M; noise, room = _mad_sigma(resid[valid]), max_sources - int(st.alive.sum())
        if not noise > 0 or room <= 0: break
        noise_fit = noise; yy, xx, amp, _ = _detect(resid, valid, noise, sig, nsigma, 0.8 * psf, room)
        if yy.size and M.any(): keep = amp >= HALO_FRAC * M[yy, xx]; yy, xx, amp = yy[keep], xx[keep], amp[keep]
        if yy.size and (br := np.flatnonzero(st.alive & (st.A > HALO_MIN_SNR * noise))).size:
            tr, pts, keep = cKDTree(np.c_[st.x[br], st.y[br]]), np.c_[xx, yy].astype(float), np.ones(yy.size, bool)
            for rad, frac in ((6.0, 0.01), (14.0, 0.004)):
                for k, nb in enumerate(tr.query_ball_point(pts, rad)):
                    if nb and amp[k] < frac * st.A[br[nb]].max(): keep[k] = False
            yy, xx, amp = yy[keep], xx[keep], amp[keep]
        if yy.size and (al := np.flatnonzero(st.alive)).size:
            d, j = cKDTree(np.c_[st.x[al], st.y[al]]).query(np.c_[xx, yy].astype(float), k=min(4, al.size), distance_upper_bound=2 * psf)
            d, j = d.reshape(len(xx), -1), np.minimum(j.reshape(len(xx), -1), al.size - 1)
            keep = ~((d < 0.4 * psf) | (amp[:, None] < 0.1 * np.where(np.isfinite(d), st.A[al][j], 0.0))).any(1)
            yy, xx, amp = yy[keep], xx[keep], amp[keep]
        if yy.size == 0: break
        new = st.add(xx.astype(float), yy.astype(float), np.maximum(amp, 0.0), sig, max(2.0, 1.5 * psf), -np.ones(len(xx), int))
        dirty = mask_of(new); res, _ = _fit_groups(ctx_for(resid), st, dirty, np.zeros(st.n, bool))
        _apply(st, res, np.isfinite(res["A"])); _prune(st, nsigma); M = st.render((ny, nx)); resid = img - bg - M
        if _kill_spikes(st, new, resid, valid): M = st.render((ny, nx)); resid = img - bg - M
        st.snapshot()
        if width_stage(dirty, resid): M = st.render((ny, nx)); resid = img - bg - M; st.snapshot()
        if sat_stage(resid): M = st.render((ny, nx)); st.snapshot()
        bg = _background(img - M, valid, box, noise)
        if not st.alive[new].any(): break
    flux_all = st.A * 2 * math.pi * st.s ** 2
    if st.alive.sum() > max_sources:
        keep = np.flatnonzero(st.alive); st.alive[:] = False
        st.alive[keep[np.argsort(-flux_all[keep])[:max_sources]]] = True; st.A[~st.alive] = 0.0; M = st.render((ny, nx))
    bg = _background(img - M, valid, box, noise); left = img - bg - M
    if (noise_f := _mad_sigma(left[valid])) > 0: noise = noise_f
    quality = float(np.sqrt(np.mean(np.minimum(left[valid] ** 2, (QUALITY_CLIP * noise) ** 2))) / noise)
    scale = noise / noise_fit if noise_fit > 0 else 1.0
    idx = np.flatnonzero(st.alive); idx = idx[np.argsort(-flux_all[idx], kind="stable")]
    blend, bid = np.full(st.n, -1), 0
    for g in _make_groups(st, idx):
        if len(g) > 1: blend[g] = bid; bid += 1
    plist, out = list(priors or []), []
    for k, i in enumerate(idx):
        sat = bool(st.sat[i] and st.A[i] > SAT_MIN_SNR * noise_fit); ext = bool(st.ext[i]) and not sat; f2 = 2 * math.pi * st.s[i] ** 2
        cat = ({**plist[st.prior[i]].cat, "sep_px": float(math.hypot(st.x[i] - plist[st.prior[i]].x, st.y[i] - plist[st.prior[i]].y))} if st.prior[i] >= 0 else None)
        out.append({"id": k, "x": float(st.x[i]), "y": float(st.y[i]), "sx": float(st.sx[i] * scale), "sy": float(st.sy[i] * scale),
                    "amp": float(st.A[i]), "flux": float(st.A[i] * f2), "flux_err": float(st.sA[i] * scale * f2),
                    "snr": float(st.snr[i] / scale), "kind": "extended" if ext else "point",
                    "fwhm": float(st.s[i] * FWHM_PER_SIGMA) if ext else psf, "blend": int(blend[i]) if blend[i] >= 0 else None, "saturated": sat, "cat": cat})
    out = _absorb_into_saturated(out, psf)
    if plist:
        used = {int(st.prior[i]) for i in idx if st.prior[i] >= 0}
        match_catalog([s for s in out if s["cat"] is None], [p for j, p in enumerate(plist) if j not in used], 0.5 * psf)
    return FrameModel(out, nan_bg(bg), np.where(finite, left, np.nan).astype(np.float32), psf, float(noise), quality)
