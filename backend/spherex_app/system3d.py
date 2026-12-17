"""Physical parameters of one star for the 3D fly-through (`/api/system/{source_id}`)."""
from __future__ import annotations

import logging

from . import cache, catalogs, config
from .archive import UpstreamError
from .geometry import finite_float as _f

log = logging.getLogger(__name__)
CACHE_KIND, HOT_TEFF_K = "system3d", 25000.0
SRC_PHOT, SRC_DIST, SRC_PLX = "Gaia DR3 photometry", "Bailer-Jones 2021 (geometric)", "Gaia DR3 parallax"
SRC_GSP, SRC_FLAME, SRC_ESPHS, SRC_DSC = "Gaia DR3 GSP-Phot", "Gaia DR3 FLAME", "Gaia DR3 ESP-HS", "Gaia DR3 DSC"
_SELECT = (
    "g.source_id, g.ra, g.dec, g.parallax, g.parallax_error, g.phot_g_mean_mag, g.bp_rp, d.r_med_geo, d.r_lo_geo, d.r_hi_geo, "
    "a.teff_gspphot, a.teff_gspphot_lower, a.teff_gspphot_upper, a.logg_gspphot, a.logg_gspphot_lower, a.logg_gspphot_upper, "
    "a.radius_gspphot, a.radius_gspphot_lower, a.radius_gspphot_upper, a.radius_flame, a.radius_flame_lower, a.radius_flame_upper, "
    "a.lum_flame, a.lum_flame_lower, a.lum_flame_upper, a.mass_flame, a.mass_flame_lower, a.mass_flame_upper, "
    "a.age_flame, a.age_flame_lower, a.age_flame_upper, a.flags_flame, a.teff_esphs, a.teff_esphs_uncertainty, "
    "a.logg_esphs, a.logg_esphs_uncertainty, a.spectraltype_esphs, a.classprob_dsc_combmod_whitedwarf")
_FROM = (" FROM gaiadr3.gaia_source AS g LEFT JOIN gaiadr3.astrophysical_parameters AS a ON g.source_id = a.source_id "
         "LEFT JOIN {dist} AS d ON g.source_id = d.source_id WHERE g.source_id IN ({{sid}})")
ARI_ADQL = "SELECT " + _SELECT + _FROM.format(dist="gaiaedr3_complements.distances")
ESA_ADQL = "SELECT " + _SELECT + _FROM.format(dist="external.gaiaedr3_distance")
_VALUE_KEYS = ("dist_pc", "g_mag", "bp_rp", "teff_k", "radius_rsun", "lum_lsun", "mass_msun", "age_gyr", "logg", "spectral_type", "wd_prob")

def _v(v, src: str, tier: str, lo=None, hi=None, nd: int = 5) -> dict | None:
    if (x := _f(v)) is None: return None
    lo, hi = _f(lo), _f(hi)
    return {"v": round(x, nd), "lo": None if lo is None else round(lo, nd), "hi": None if hi is None else round(hi, nd), "src": src, "tier": tier}

def _cat(row: dict, col: str, src: str, nd: int = 5) -> dict | None:
    return _v(row.get(col), src, "catalogue", row.get(col + "_lower"), row.get(col + "_upper"), nd)

def _sym(row: dict, col: str, src: str, nd: int) -> dict | None:
    if (x := _f(row.get(col))) is None: return None
    u = _f(row.get(col + "_uncertainty"))
    return _v(x, src, "catalogue", None if u is None else x - u, None if u is None else x + u, nd)

def sun_payload() -> dict:
    iau = "IAU 2015 nominal"
    vals = {k: None for k in _VALUE_KEYS}
    for k, x in (("teff_k", 5772.0), ("radius_rsun", 1.0), ("lum_lsun", 1.0), ("mass_msun", 1.0), ("age_gyr", 4.57), ("logg", 4.438)):
        vals[k] = {"v": x, "lo": None, "hi": None, "src": iau, "tier": "measured"}
    vals["spectral_type"] = {"v": "G2V", "src": iau, "tier": "measured"}
    return {"id": "sun", "name": "Sun", "ra": None, "dec": None, "values": vals, "planets": [], "companions": [], "notes": []}

def build_payload(row: dict) -> dict:
    notes, vals = [], {k: None for k in _VALUE_KEYS}
    dist = _v(row.get("r_med_geo"), SRC_DIST, "measured", row.get("r_lo_geo"), row.get("r_hi_geo"), 4)
    vals["dist_pc"] = dist if dist and dist["v"] > 0 else None
    if vals["dist_pc"] is None:
        plx, err = _f(row.get("parallax")), _f(row.get("parallax_error"))
        if plx and plx > 0 and err is not None and err / plx < 0.2:
            vals["dist_pc"] = _v(1000.0 / plx, SRC_PLX, "measured", 1000.0 / (plx + err), 1000.0 / (plx - err), 4)
        else: notes.append("No reliable distance available for this star")
    vals["g_mag"] = _v(row.get("phot_g_mean_mag"), SRC_PHOT, "measured", nd=4)
    vals["bp_rp"] = _v(row.get("bp_rp"), SRC_PHOT, "measured", nd=4)
    t_gsp, teff = _f(row.get("teff_gspphot")), _sym(row, "teff_esphs", SRC_ESPHS, 1)
    if teff is not None:
        if t_gsp is not None and t_gsp <= HOT_TEFF_K: notes.append("Teff from ESP-HS; GSP-Phot also has a value")
    elif (teff := _cat(row, "teff_gspphot", SRC_GSP, 1)) is None:
        notes.append("No effective temperature available for this star")
    vals["teff_k"] = teff
    vals["radius_rsun"] = _cat(row, "radius_flame", SRC_FLAME) or _cat(row, "radius_gspphot", SRC_GSP)
    for key, col in (("lum_lsun", "lum_flame"), ("mass_msun", "mass_flame"), ("age_gyr", "age_flame")):
        vals[key] = _cat(row, col, SRC_FLAME)
    vals["logg"] = _cat(row, "logg_gspphot", SRC_GSP, 4) or _sym(row, "logg_esphs", SRC_ESPHS, 4)
    if (st := (row.get("spectraltype_esphs") or "").strip()):
        vals["spectral_type"] = {"v": st, "src": SRC_ESPHS, "tier": "catalogue"}
    vals["wd_prob"] = _v(row.get("classprob_dsc_combmod_whitedwarf"), SRC_DSC, "catalogue", nd=6)
    notes.extend(f"FLAME {lbl} not available for this star" for key, lbl in (("mass_msun", "mass"), ("age_gyr", "age"), ("lum_lsun", "luminosity")) if vals[key] is None)
    if (flags := (row.get("flags_flame") or "").strip().strip('"')) and set(flags) - {"0"}:
        notes.append(f"FLAME quality flags set ({flags}): treat radius, luminosity, mass and age with caution")
    return {"id": str(row.get("source_id") or "").strip(), "name": None, "ra": _f(row.get("ra")), "dec": _f(row.get("dec")),
            "values": vals, "planets": [], "companions": [], "notes": notes}

async def _tap_row(url: str, adql: str, sid: str, what: str) -> list[dict]:
    return await catalogs.tap_csv(url, adql.format(sid=sid), irsa=False, what=what,
                                  timeout=config.GAIA3D_READ_TIMEOUT_S, attempts=config.CATALOG_RETRY_ATTEMPTS, extra={"MAXREC": "2"})

async def _ari_row(sid: str) -> list[dict]: return await _tap_row(config.ARI_TAP_SYNC, ARI_ADQL, sid, "Gaia TAP (ARI)")
async def _esa_row(sid: str) -> list[dict]: return await _tap_row(config.GAIA_TAP_SYNC, ESA_ADQL, sid, "Gaia TAP (ESA)")

async def get_system(sid: str) -> dict:
    if sid == "sun": return sun_payload()
    if (hit := cache.get_json(CACHE_KIND, sid, ttl=config.CATALOG_TTL_S)) is not None: return hit
    try: rows = await _ari_row(sid)
    except Exception as e:  # noqa: BLE001
        log.warning("system3d: ARI lookup failed (%s: %s); using ESA", type(e).__name__, e)
        try: rows = await _esa_row(sid)
        except UpstreamError: raise
        except Exception as e2: raise UpstreamError(f"Gaia TAP lookup failed: {e2}") from e2  # noqa: BLE001
    if not rows: raise catalogs.NotFound(f"Gaia source {sid} not found")
    out = build_payload(rows[0]); out["id"] = sid
    cache.put_json(CACHE_KIND, sid, out)
    return out
