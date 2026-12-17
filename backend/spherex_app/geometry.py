"""Projection maths, output grid, proper-motion propagation, wavelength lookup and shared helpers."""
from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np

ARCSEC, MJD_J2000 = np.pi / (180.0 * 3600.0), 51544.5

def finite_float(v) -> float | None:
    if isinstance(v, bool) or v is None: return None
    try: x = float(v)
    except (TypeError, ValueError): return None
    return x if math.isfinite(x) else None

def angsep_deg(ra1: float, dec1: float, ra2: float, dec2: float) -> float:
    r1, d1, r2, d2 = math.radians(ra1), math.radians(dec1), math.radians(ra2), math.radians(dec2)
    h = math.sin((d2 - d1) / 2) ** 2 + math.cos(d1) * math.cos(d2) * math.sin((r2 - r1) / 2) ** 2
    return math.degrees(2 * math.asin(min(1.0, math.sqrt(h))))

def mad_sigma(v: np.ndarray, *, max_n: int = 0) -> float:
    v = np.asarray(v); v = v[np.isfinite(v)]
    if v.size == 0: return 0.0
    if max_n and v.size > max_n: v = v[:: int(v.size // (max_n * 3 // 4)) + 1]
    return float(1.4826 * np.median(np.abs(v - np.median(v))))

def sky_to_std(ra, dec, ra0, dec0):
    ra, dec, ra0, dec0 = np.radians(ra), np.radians(dec), np.radians(ra0), np.radians(dec0)
    dra, sd0, cd0, sd, cd = ra - ra0, np.sin(dec0), np.cos(dec0), np.sin(dec), np.cos(dec)
    cosc = sd0 * sd + cd0 * cd * np.cos(dra)
    return cd * np.sin(dra) / cosc / ARCSEC, (cd0 * sd - sd0 * cd * np.cos(dra)) / cosc / ARCSEC

def std_to_sky(xi, eta, ra0, dec0):
    xi, eta, ra0r, dec0r = np.asarray(xi, float) * ARCSEC, np.asarray(eta, float) * ARCSEC, np.radians(ra0), np.radians(dec0)
    denom = np.cos(dec0r) - eta * np.sin(dec0r)
    return (np.degrees(ra0r + np.arctan2(xi, denom)) % 360.0,
            np.degrees(np.arctan2(np.sin(dec0r) + eta * np.cos(dec0r), np.hypot(xi, denom))))

@dataclass(frozen=True)
class Grid:
    ra: float; dec: float; scale: float; npix: int
    @property
    def c(self) -> float: return (self.npix - 1) / 2.0
    def sky_to_pix(self, ra, dec):
        xi, eta = sky_to_std(ra, dec, self.ra, self.dec)
        return self.c - xi / self.scale, self.c - eta / self.scale
    def pix_to_sky(self, x, y):
        return std_to_sky((self.c - np.asarray(x)) * self.scale, (self.c - np.asarray(y)) * self.scale, self.ra, self.dec)
    def sky_mesh(self):
        idx = np.arange(self.npix, dtype=float)
        return self.pix_to_sky(*np.meshgrid(idx, idx))

def npix_for(fov_deg: float, scale_arcsec: float) -> int:
    n = int(round(fov_deg * 3600.0 / scale_arcsec))
    return max(n + (n % 2 == 0), 3)

def mjd_to_jyear(mjd: float) -> float: return 2000.0 + (mjd - MJD_J2000) / 365.25
def jyear_to_mjd(jy: float) -> float: return MJD_J2000 + (jy - 2000.0) * 365.25

def propagate(ra, dec, pmra, pmdec, epoch, mjd):
    if (pmra is None and pmdec is None) or epoch is None: return ra, dec
    dt = mjd_to_jyear(mjd) - epoch
    r, d = std_to_sky((pmra or 0.0) * dt / 1000.0, (pmdec or 0.0) * dt / 1000.0, ra, dec)
    return float(r), float(d)

@dataclass(frozen=True)
class WaveTable:
    x: np.ndarray; y: np.ndarray; values: np.ndarray
    def to_json(self) -> dict: return {"x": self.x.tolist(), "y": self.y.tolist(), "values": self.values.tolist()}
    @classmethod
    def from_json(cls, d: dict) -> "WaveTable":
        return cls(np.asarray(d["x"], float), np.asarray(d["y"], float), np.asarray(d["values"], float))
    @classmethod
    def from_row(cls, row: dict) -> "WaveTable":
        x, y = np.asarray(row["X"], float).ravel(), np.asarray(row["Y"], float).ravel()
        return cls(x, y, np.asarray(row["VALUES"], float).reshape(len(y), len(x), 2))

def wave_lookup(table: WaveTable, det_x, det_y):
    def frac(grid, p):
        p = np.asarray(p, float)
        i = np.clip(np.searchsorted(grid, p, side="right") - 1, 0, len(grid) - 2)
        return i, (p - grid[i]) / (grid[i + 1] - grid[i])
    (ix, tx), (iy, ty), v = frac(table.x, det_x), frac(table.y, det_y), table.values
    tx, ty = tx[..., None], ty[..., None]
    out = ((1 - tx) * (1 - ty) * v[iy, ix] + tx * (1 - ty) * v[iy, ix + 1]
           + (1 - tx) * ty * v[iy + 1, ix] + tx * ty * v[iy + 1, ix + 1])
    return out[..., 0], out[..., 1]

def cutout_to_detector(header, x0, y0):
    g = lambda k, d: float(header.get(k, d))
    return (g("CRVAL1W", 1.0) + g("CDELT1W", 1.0) * (np.asarray(x0) + 1.0 - g("CRPIX1W", 0.0)),
            g("CRVAL2W", 1.0) + g("CDELT2W", 1.0) * (np.asarray(y0) + 1.0 - g("CRPIX2W", 0.0)))
