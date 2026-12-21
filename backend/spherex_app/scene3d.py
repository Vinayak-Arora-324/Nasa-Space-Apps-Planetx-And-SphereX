"""3D scene for the fly-through view: Gaia (E)DR3 stars with Bailer-Jones distances."""
from __future__ import annotations

import asyncio, logging, math, time

from . import cache, catalogs, config
from .archive import UpstreamError
from .geometry import ARCSEC, angsep_deg, finite_float as _f, std_to_sky
from .objects_live import radec_to_xyz

log = logging.getLogger(__name__)
STAR_CACHE_KIND, STAR_EPOCH, TILE_R_DEG, TILE_CAP_FACTOR = "scene3d-tiles", 2016.0, 1.0, 2.5
_HEX_SPACING_FACTOR = math.sqrt(3.0) * 0.97
SOURCE_LABELS = {
    "gavo": "Gaia EDR3 (GAVO Data Center) + Bailer-Jones (2021) geometric distances",
    "ari": "Gaia EDR3 (ARI Heidelberg) + Bailer-Jones (2021) geometric distances",
    "esa": "Gaia DR3 (ESA archive) + Bailer-Jones (2021) geometric distances",
}
STAR_FIELDS = ["id", "x", "y", "z", "abs_g", "bp_rp", "d_lo", "d_hi", "pmra", "pmdec", "rv"]
_failed_tiles: dict[str, float] = {}

class TileSkipped(UpstreamError): pass

def _gnomonic_inv(a0: float, d0: float, xi: float, eta: float) -> tuple[float, float]:
    ra_deg, dec_deg = std_to_sky(xi / ARCSEC, eta / ARCSEC, math.degrees(a0), math.degrees(d0))
    return math.radians(float(ra_deg)), math.radians(float(dec_deg))

def tile_centres(ra: float, dec: float, radius: float, tile_r: float = TILE_R_DEG) -> list[tuple[float, float, float]]:
    if radius <= tile_r: return [(ra % 360.0, dec, radius)]
    a0, d0 = math.radians(ra), math.radians(dec)
    s, lim = _HEX_SPACING_FACTOR * math.radians(tile_r), math.radians(radius + tile_r)
    n, out = int(lim / s) + 3, []
    for j in range(-n, n + 1):
        for i in range(-n, n + 1):
            xi, eta = s * (i + j / 2.0), s * j * math.sqrt(3.0) / 2.0
            if math.atan(math.hypot(xi, eta)) <= lim:
                r, d = _gnomonic_inv(a0, d0, xi, eta)
                out.append((math.degrees(r) % 360.0, math.degrees(d), tile_r))
    return out

def tile_cap(limit: int, radius: float, tile_r: float = TILE_R_DEG) -> int:
    return limit if radius <= tile_r else min(limit, math.ceil(TILE_CAP_FACTOR * limit * (tile_r / radius) ** 2))

def _record(r: dict) -> list | None:
    sid = (r.get("source_id") or "").strip()
    ra, dec, d, g = _f(r.get("ra")), _f(r.get("dec")), _f(r.get("r_med_geo")), _f(r.get("phot_g_mean_mag"))
    if not sid or ra is None or dec is None or g is None or d is None or d <= 0: return None
    return [sid, ra, dec, g, _f(r.get("bp_rp")), d, _f(r.get("r_lo_geo")), _f(r.get("r_hi_geo")),
            _f(r.get("pmra")), _f(r.get("pmdec")), _f(r.get("radial_velocity"))]

def _output_row(rec: list) -> list:
    sid, ra, dec, g, bp, d, lo, hi, pmra, pmdec, rv = rec
    x, y, z = radec_to_xyz(ra, dec, d)
    rd = lambda v, nd=4: None if v is None else round(v, nd)
    return [sid, rd(x), rd(y), rd(z), rd(g + 5.0 - 5.0 * math.log10(d)), rd(bp), rd(lo), rd(hi), rd(pmra, 3), rd(pmdec, 3), rd(rv, 2)]

def star_rows_from_csv(rows: list[dict]) -> list[list]:
    return [_output_row(rec) for r in rows if (rec := _record(r)) is not None]

async def _tap3d(url: str, adql: str, ra: float, dec: float, radius: float, limit: int, what: str, attempts: int, extra: dict | None = None) -> list[dict]:
    return await catalogs.tap_csv(url, adql.format(n=limit, ra=ra, dec=dec, r=radius), irsa=False, what=what,
                                  timeout=config.GAIA3D_READ_TIMEOUT_S, attempts=attempts, extra=extra)

async def _gaia_csv(ra: float, dec: float, radius: float, limit: int) -> list[dict]:
    return await _tap3d(config.GAIA_TAP_SYNC, config.GAIA3D_ADQL, ra, dec, radius, limit, "Gaia TAP (ESA)", 1)

async def _gavo_csv(ra: float, dec: float, radius: float, limit: int) -> list[dict]:
    rows = await _tap3d(config.GAVO_TAP_SYNC, config.GAVO3D_ADQL, ra, dec, radius, limit, "GAVO TAP", config.CATALOG_RETRY_ATTEMPTS, {"MAXREC": str(limit)})
    for r in rows:
        bp, rp = _f(r.get("phot_bp_mean_mag")), _f(r.get("phot_rp_mean_mag"))
        r["bp_rp"] = None if bp is None or rp is None else bp - rp
    return rows

async def _ari_csv(ra: float, dec: float, radius: float, limit: int) -> list[dict]:
    return await _tap3d(config.ARI_TAP_SYNC, config.ARI3D_ADQL, ra, dec, radius, limit, "Gaia TAP (ARI)", config.CATALOG_RETRY_ATTEMPTS, {"MAXREC": str(limit)})

def _cone_key(source: str, ra: float, dec: float, radius: float, limit: int) -> str:
    return cache.key_hash("scene3d-cone-3", source, f"{ra:.7f}", f"{dec:.7f}", f"{radius:.6f}", limit)

async def cone_block(source: str, ra: float, dec: float, radius: float, limit: int) -> dict:
    if (hit := cache.get_json(STAR_CACHE_KIND, key := _cone_key(source, ra, dec, radius, limit), ttl=config.CATALOG_TTL_S)) is not None: return hit
    raw = await {"gavo": _gavo_csv, "ari": _ari_csv, "esa": _gaia_csv}[source](ra, dec, radius, limit)
    out = {"n_raw": len(raw), "recs": [rec for r in raw if (rec := _record(r))]}
    cache.put_json(STAR_CACHE_KIND, key, out)
    return out

def _merge(parts: list[tuple[dict, int]], ra: float, dec: float, radius: float, limit: int, failed: int, source: str) -> dict:
    seen: dict[str, list] = {}
    for cone, _cap in parts:
        for rec in cone["recs"]:
            if rec[0] not in seen and angsep_deg(ra, dec, rec[1], rec[2]) <= radius: seen[rec[0]] = rec
    merged = sorted(seen.values(), key=lambda rec: rec[3])
    return {"source": source, "rows": [_output_row(rec) for rec in merged[:limit]],
            "truncated": len(merged) > limit or any(cone["n_raw"] >= cap for cone, cap in parts),
            "incomplete": failed > 0, "failed_tiles": failed}

async def _esa_tiles(ra: float, dec: float, radius: float, limit: int) -> dict:
    tiles, cap, sem = tile_centres(ra, dec, radius), tile_cap(limit, radius), asyncio.Semaphore(config.GAIA3D_TILE_CONCURRENCY)
    async def one(t: tuple[float, float, float]) -> dict:
        tra, tdec, tr = t
        key = _cone_key("esa", tra, tdec, tr, cap)
        if cache.recently_failed(_failed_tiles, key, config.GAIA3D_TILE_FAIL_TTL_S):
            raise TileSkipped(f"Gaia TAP (ESA) tile at ra={tra:.3f} dec={tdec:.3f} failed recently")
        async with sem:
            try: return await cone_block("esa", tra, tdec, tr, cap)
            except Exception: _failed_tiles[key] = time.monotonic(); raise
    res = await asyncio.gather(*(one(t) for t in tiles), return_exceptions=True)
    if not (ok := [r for r in res if not isinstance(r, BaseException)]):
        err = res[0]
        raise err if isinstance(err, UpstreamError) else UpstreamError(f"Gaia TAP (ESA): {err}") from err
    return _merge([(c, cap) for c in ok], ra, dec, radius, limit, len(res) - len(ok), "esa")

async def stars_block(ra: float, dec: float, radius: float, limit: int) -> dict:
    if (primary := config.GAIA3D_SOURCE) != "esa":
        others = [s for s in config.GAIA3D_SOURCES if s not in (primary, "esa")]
        for src in (primary, *others):
            try: return _merge([(await cone_block(src, ra, dec, radius, limit), limit)], ra, dec, radius, limit, 0, src)
            except Exception as e: log.warning("scene3d: %s star query failed (%s: %s); trying next source", src, type(e).__name__, e)  # noqa: BLE001
    return await _esa_tiles(ra, dec, radius, limit)

async def build_scene(ra: float, dec: float, radius: float, limit: int) -> dict:
    s = await stars_block(ra, dec, radius, limit)
    return {"ra": ra, "dec": dec, "radius": radius,
            "stars": {"epoch": STAR_EPOCH, "source": SOURCE_LABELS[s["source"]], "fields": STAR_FIELDS,
                      "rows": s["rows"], "truncated": s["truncated"], "incomplete": s["incomplete"], "failed_tiles": s["failed_tiles"]}}
