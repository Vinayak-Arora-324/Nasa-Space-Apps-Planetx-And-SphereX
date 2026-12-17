"""Synchronous CPU-side cutout work: parsing, resampling onto the output grid, photometry."""
from __future__ import annotations

import math, warnings
from dataclasses import dataclass

import numpy as np
from astropy.io import fits
from astropy.wcs import WCS, FITSFixedWarning
from scipy import ndimage

from . import config
from .fitsstream import FitsFormatError, bintable_row0, image_array, split_bytes
from .geometry import Grid, WaveTable, cutout_to_detector, finite_float, mad_sigma, wave_lookup

warnings.simplefilter("ignore", FITSFixedWarning)
FLAG_BITS: dict[str, int] = dict(config.DEFAULT_FLAG_BITS)
ALIAS_RATIO_MIN = 1.05

@dataclass
class Cutout:
    header: fits.Header; image: np.ndarray; flags: np.ndarray; variance: np.ndarray
    zodi: np.ndarray; flag_bits: dict[str, int]; wcs: WCS

def parse_flag_bits(h: fits.Header) -> dict[str, int]:
    bits = {}
    for key in h.keys():
        if key.startswith("MSKN") and key[4:].isdigit(): bits[str(h[key]).strip()] = int(key[4:])
        elif key.startswith("MP") and isinstance(h[key], int) and 0 <= h[key] < 32: bits[key[2:].lstrip("_")] = int(h[key])
    return bits

def parse_cutout(data: bytes) -> Cutout:
    hdus = split_bytes(data)
    byname = {h.name: h for h in hdus}
    for need in ("IMAGE", "FLAGS", "VARIANCE", "ZODI"):
        if need not in byname: raise FitsFormatError(f"cutout lacks {need} HDU (got {[h.name for h in hdus]})")
    header = byname["IMAGE"].header()
    bits = parse_flag_bits(byname["FLAGS"].header()) or dict(config.DEFAULT_FLAG_BITS)
    FLAG_BITS.update(bits)
    return Cutout(header, image_array(byname["IMAGE"]).astype(np.float32),
                  image_array(byname["FLAGS"]).astype(np.int64).astype(np.uint32),
                  image_array(byname["VARIANCE"]).astype(np.float32),
                  image_array(byname["ZODI"]).astype(np.float32), bits, WCS(header))

def wave_table_from_full_file(data: bytes, *, split=split_bytes, row0=bintable_row0) -> WaveTable | None:
    return next((WaveTable.from_row(row0(h.header(), h.data_bytes)) for h in split(data) if h.name == "WCS-WAVE"), None)

def flag_names(value: int, bits: dict[str, int]) -> list[str]:
    return [n for n, b in sorted(bits.items(), key=lambda kv: kv[1]) if value & (1 << b)]

def bad_mask(bits: dict[str, int]) -> int:
    m = 0
    for n in config.BAD_FLAG_NAMES:
        if n in bits: m |= 1 << bits[n]
    return m

def effective_psf_px(header_fwhm_arcsec, detector: int, scale: float) -> float:
    fw = finite_float(header_fwhm_arcsec)
    if fw is None or fw <= 0: fw = config.DEFAULT_PSF_FWHM_ARCSEC.get(detector, 8.0)
    fw = math.hypot(fw, 2.3548 * config.PSF_PIXEL_SIGMA * config.NATIVE_SCALE_ARCSEC)
    if scale / config.NATIVE_SCALE_ARCSEC > ALIAS_RATIO_MIN: fw = math.hypot(fw, 2.3548 * 0.42 * scale)
    return fw / scale

def _flags_footprint_or(flags: np.ndarray, size: int) -> np.ndarray:
    present, out = (int(np.bitwise_or.reduce(flags, axis=None)) if flags.size else 0), np.zeros(flags.shape, dtype=np.uint32)
    for b in range(32):
        if present >> b & 1:
            out |= ndimage.maximum_filter(((flags >> b) & 1).astype(np.uint8), size=size, mode="constant", cval=0).astype(np.uint32) << b
    return out

def resample(cut: Cutout, grid: Grid):
    ra, dec = grid.sky_mesh()
    px, py = (a.reshape(ra.shape) for a in cut.wcs.all_world2pix(ra.ravel(), dec.ravel(), 0, tolerance=1e-6, maxiter=50, quiet=True))
    sub = (cut.image - cut.zodi).astype(np.float64)
    valid = np.isfinite(sub)
    vals, wts, ratio = np.where(valid, sub, 0.0), valid.astype(np.float64), grid.scale / config.NATIVE_SCALE_ARCSEC
    if (smooth := ratio > ALIAS_RATIO_MIN):
        sig = 0.42 * ratio
        vals = ndimage.gaussian_filter(vals, sig, mode="constant", cval=0.0, truncate=3.0)
        wts = ndimage.gaussian_filter(wts, sig, mode="constant", cval=0.0, truncate=3.0)
    coords = np.array([py, px])
    num = ndimage.map_coordinates(vals, coords, order=1, mode="constant", cval=0.0, prefilter=False)
    den = ndimage.map_coordinates(wts, coords, order=1, mode="constant", cval=0.0, prefilter=False)
    ny, nx = sub.shape
    good = (px >= -0.5) & (px <= nx - 0.5) & (py >= -0.5) & (py <= ny - 0.5) & (den > 0.5)
    out = np.full(ra.shape, np.nan, dtype=np.float32)
    out[good] = (num[good] / den[good]).astype(np.float32)
    flags = _flags_footprint_or(cut.flags, max(2, int(round(ratio)))) if smooth else cut.flags
    ix, iy = np.clip(np.rint(px).astype(int), 0, nx - 1), np.clip(np.rint(py).astype(int), 0, ny - 1)
    return out, np.where(good, flags[iy, ix], 0).astype(np.uint32), px, py

def robust_stats(img: np.ndarray):
    v = img[np.isfinite(img)]
    return (None, None, 0.0) if v.size == 0 else (float(np.median(v)), mad_sigma(v), v.size / img.size)

def _sigma_clipped(vals: np.ndarray, nsig=3.0, iters=5):
    v = vals[np.isfinite(vals)]
    for _ in range(iters):
        if v.size < 3 or (sd := mad_sigma(v)) <= 0: break
        keep = np.abs(v - np.median(v)) < nsig * sd
        if keep.all(): break
        v = v[keep]
    return (math.nan, math.nan, 0) if v.size == 0 else (float(np.median(v)), float(np.std(v)), int(v.size))

def _aperture_weights(shape, x0, y0, r, sub=config.APER_SUBSAMPLE):
    ny, nx = shape
    x_lo, x_hi = max(int(math.floor(x0 - r - 1)), 0), min(int(math.ceil(x0 + r + 1)), nx - 1)
    y_lo, y_hi = max(int(math.floor(y0 - r - 1)), 0), min(int(math.ceil(y0 + r + 1)), ny - 1)
    w = np.zeros(shape, dtype=np.float64)
    if x_lo > x_hi or y_lo > y_hi: return w
    offs = (np.arange(sub) + 0.5) / sub - 0.5
    ys, xs = np.mgrid[y_lo:y_hi + 1, x_lo:x_hi + 1]
    w[y_lo:y_hi + 1, x_lo:x_hi + 1] = ((xs[..., None, None] + offs[None, None, None, :] - x0) ** 2
                                       + (ys[..., None, None] + offs[None, None, :, None] - y0) ** 2 <= r * r).mean(axis=(2, 3))
    return w

def pixel_solid_angle_sr(wcs: WCS, x, y) -> float:
    w = wcs.all_pix2world(np.array([[x - 0.5, y], [x + 0.5, y], [x, y - 0.5], [x, y + 0.5]]), 0)
    ra, dec = np.radians(w[:, 0]), np.radians(w[:, 1])
    cosd = math.cos(dec.mean())
    dxa = ((ra[1] - ra[0] + math.pi) % (2 * math.pi) - math.pi) * cosd, dec[1] - dec[0]
    dya = ((ra[3] - ra[2] + math.pi) % (2 * math.pi) - math.pi) * cosd, dec[3] - dec[2]
    return abs(dxa[0] * dya[1] - dxa[1] * dya[0])

@dataclass
class PhotResult:
    x: float; y: float; flux_mjy: float | None; err_mjy: float | None; flags: int; bad: bool

def photometry(cut: Cutout, ra: float, dec: float, aper: float) -> PhotResult:
    x0, y0 = (float(v) for v in cut.wcs.all_world2pix([[ra, dec]], 0, quiet=True)[0])
    ny, nx = cut.image.shape
    if not (np.isfinite(x0) and np.isfinite(y0)) or x0 < -0.5 or y0 < -0.5 or x0 > nx - 0.5 or y0 > ny - 0.5:
        return PhotResult(x0, y0, None, None, 0, True)
    rad = int(math.ceil(max(aper, config.ANNULUS_OUT_PX))) + 2
    xl, xh = max(int(math.floor(x0)) - rad, 0), min(int(math.ceil(x0)) + rad + 1, nx)
    yl, yh = max(int(math.floor(y0)) - rad, 0), min(int(math.ceil(y0)) + rad + 1, ny)
    img, var, flg = cut.image[yl:yh, xl:xh].astype(np.float64), cut.variance[yl:yh, xl:xh].astype(np.float64), cut.flags[yl:yh, xl:xh]
    sx0, sy0 = x0 - xl, y0 - yl
    w = _aperture_weights(img.shape, sx0, sy0, aper)
    yy, xx = np.indices(img.shape)
    rr = np.hypot(xx - sx0, yy - sy0)
    bkg, bkg_sd, n_ann = _sigma_clipped(img[(rr >= config.ANNULUS_IN_PX) & (rr <= config.ANNULUS_OUT_PX)])
    in_ap = w > 0
    flags = int(np.bitwise_or.reduce(flg[in_ap])) if in_ap.any() else 0
    good = in_ap & np.isfinite(img) & np.isfinite(var)
    wtot, wgood = w[in_ap].sum(), w[good].sum()
    if wtot <= 0 or wgood < 0.7 * wtot or not math.isfinite(bkg) or n_ann < 5:
        return PhotResult(x0, y0, None, None, flags, True)
    sf = wtot / wgood
    s = float(np.sum(w[good] * (img[good] - bkg))) * sf
    e2 = float(np.sum(w[good] ** 2 * var[good])) * sf ** 2 + (wtot * bkg_sd) ** 2 * (math.pi / 2) / n_ann
    k = 1e9 * pixel_solid_angle_sr(cut.wcs, x0, y0)
    flux, err = s * k, math.sqrt(e2) * k
    return PhotResult(x0, y0, flux if math.isfinite(flux) else None, err if math.isfinite(err) else None,
                      flags, bool(flags & bad_mask(cut.flag_bits)) or not (math.isfinite(flux) and math.isfinite(err)))

def wavelength_at(cut: Cutout, table: WaveTable | None, x0, y0):
    return (None, None) if table is None else wave_lookup(table, *cutout_to_detector(cut.header, x0, y0))

def _f(v, nd=6):
    return None if (x := finite_float(v)) is None else round(x, nd)

def frame_product(cut: Cutout, table: WaveTable | None, grid: Grid, target_ra: float, target_dec: float,
                  aper: float = config.STREAM_TARGET_APER_PX, arrays: dict | None = None):
    img, fl, px, py = resample(cut, grid)
    if arrays is not None: arrays["img"], arrays["flags"] = img, fl
    med, sig, frac = robust_stats(img)
    c, h, d = int(grid.c), cut.header, min(5, int(grid.c))
    wl = bw = gx = gy = None
    if table is not None:
        wls, bws = wavelength_at(cut, table, px[[c, c, c, c - d, c + d], [c, c - d, c + d, c, c]],
                                 py[[c, c, c, c - d, c + d], [c, c - d, c + d, c, c]])
        wl, bw = wls[0], bws[0]
        if d > 0: gx, gy = (wls[2] - wls[1]) / (2 * d), (wls[4] - wls[3]) / (2 * d)
    phot, (tx, ty) = photometry(cut, target_ra, target_dec, aper), grid.sky_to_pix(target_ra, target_dec)
    meta = {
        "mjd": _f(h.get("MJD-AVG"), 7), "date_iso": h.get("DATE-AVG"),
        "exptime": _f(h.get("XPOSURE", h.get("TELAPSE")), 3),
        "wavelength_um": _f(wl), "bandwidth_um": _f(bw), "dwave_dx": _f(gx, 8), "dwave_dy": _f(gy, 8),
        "psf_fwhm_arcsec": _f(h.get("PSF_FWHM"), 3),
        "zodi_median": _f(float(np.nanmedian(cut.zodi)) if np.isfinite(cut.zodi).any() else None),
        "bkg_median": _f(med), "noise": _f(sig), "frac_valid": _f(frac, 4), "dqa": h.get("L2DQAFLG"),
        "target": {"x": _f(tx, 3), "y": _f(ty, 3), "ra": _f(target_ra, 7), "dec": _f(target_dec, 7),
                   "flux_mjy": _f(phot.flux_mjy), "flux_err_mjy": _f(phot.err_mjy), "flags": phot.flags},
    }
    return meta, img.astype("<f4").tobytes() + fl.astype("<u4").tobytes()

def spectrum_point(cut: Cutout, table: WaveTable | None, ra: float, dec: float, aper: float):
    phot = photometry(cut, ra, dec, aper)
    wl, bw = wavelength_at(cut, table, phot.x, phot.y)
    return {"mjd": _f(cut.header.get("MJD-AVG"), 7), "wavelength_um": _f(wl), "bandwidth_um": _f(bw),
            "flux_mjy": _f(phot.flux_mjy), "err_mjy": _f(phot.err_mjy),
            "snr": _f((phot.flux_mjy / phot.err_mjy) if (phot.flux_mjy is not None and phot.err_mjy) else None, 3),
            "flags": phot.flags, "flag_names": flag_names(phot.flags, cut.flag_bits), "bad": phot.bad}
