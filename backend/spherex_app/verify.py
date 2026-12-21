"""Broadband SED reference photometry (2MASS, AllWISE) and multi-source cross-verification (/api/sed, /api/verify)."""
from __future__ import annotations

import asyncio, logging, math, time

from astropy.time import Time

from . import cache, catalogs, config, movers
from .geometry import angsep_deg, finite_float as _f

log = logging.getLogger(__name__)
LN10_OVER_2_5 = math.log(10.0) / 2.5
SPHEREX_MIN_UM, SPHEREX_MAX_UM = 0.75, 5.0
SATURATION_K_MAG = 8.0
BLEND_RADIUS_ARCSEC = 12.0

# Published Vega zero points (Jy) and effective wavelengths/bandwidths (um):
# 2MASS: Cohen et al. 2003, AJ 126, 1090; AllWISE: Jarrett et al. 2011, ApJ 735, 112.
TWOMASS_BANDS = (
    ("J", "Jmag", "e_Jmag", 1.235, 0.162, 1594.0),
    ("H", "Hmag", "e_Hmag", 1.662, 0.251, 1024.0),
    ("Ks", "Kmag", "e_Kmag", 2.159, 0.262, 666.7),
)
ALLWISE_BANDS = (
    ("W1", "W1mag", "e_W1mag", 3.353, 0.663, 309.540),
    ("W2", "W2mag", "e_W2mag", 4.603, 1.042, 171.787),
    ("W3", "W3mag", "e_W3mag", 11.561, 5.506, 31.674),
    ("W4", "W4mag", "e_W4mag", 22.088, 4.102, 8.363),
)


def vega_mag_to_mjy(mag: float, f0_jy: float, mag_err: float | None = None) -> tuple[float, float | None]:
    flux = f0_jy * 1000.0 * (10.0 ** (-0.4 * mag))
    err = None if (mag_err is None or mag_err < 0) else flux * LN10_OVER_2_5 * mag_err
    return flux, err


def _closest(rows: list[dict], ra: float, dec: float, ra_col: str, dec_col: str, max_arcsec: float) -> list[tuple[float, dict]]:
    out = []
    for r in rows:
        rra, rdec = _f(r.get(ra_col)), _f(r.get(dec_col))
        if rra is None or rdec is None:
            continue
        sep = angsep_deg(ra, dec, rra, rdec) * 3600.0
        if sep <= max_arcsec:
            out.append((sep, r))
    out.sort(key=lambda x: x[0])
    return out


def sed_points_from_rows(ra: float, dec: float, tm_rows: list[dict], wise_rows: list[dict],
                         max_arcsec: float = 6.0) -> list[dict]:
    """Convert closest 2MASS + AllWISE counterparts within `max_arcsec` into broadband mJy SED points."""
    pts: list[dict] = []
    specs = (
        (tm_rows, "2MASS", "2MASS PSC (II/246)", "Cohen et al. 2003", "RAJ2000", "DEJ2000", "2MASS", TWOMASS_BANDS),
        (wise_rows, "AllWISE", "AllWISE (II/328)", "Jarrett et al. 2011", "RAJ2000", "DEJ2000", "AllWISE", ALLWISE_BANDS),
    )
    for rows, cat, src, citation, ra_col, dec_col, id_col, bands in specs:
        matched = _closest(rows, ra, dec, ra_col, dec_col, max_arcsec)
        if not matched:
            continue
        sep, best = matched[0]
        oid = (best.get(id_col) or "").strip()
        for band, mcol, ecol, wl, bw, f0 in bands:
            if (mag := _f(best.get(mcol))) is None:
                continue
            emag = _f(best.get(ecol))
            flux, ferr = vega_mag_to_mjy(mag, f0, emag)
            pts.append({
                "catalog": cat, "id": oid, "band": band, "wavelength_um": wl, "bandwidth_um": bw,
                "mag": round(mag, 3), "mag_err": None if emag is None else round(emag, 3),
                "flux_mjy": round(flux, 5), "err_mjy": None if ferr is None else round(ferr, 5),
                "sep_arcsec": round(sep, 2), "in_spherex": SPHEREX_MIN_UM <= wl <= SPHEREX_MAX_UM,
                "src": src, "citation": citation,
            })
    pts.sort(key=lambda p: p["wavelength_um"])
    return pts


async def _run(name: str, coro, timeout: float):
    t0 = time.monotonic()
    try:
        val = await asyncio.wait_for(coro, timeout)
        return name, val, None, round((time.monotonic() - t0) * 1000)
    except asyncio.TimeoutError:
        return name, None, f"timed out after {timeout:g} s", round((time.monotonic() - t0) * 1000)
    except Exception as e:  # noqa: BLE001
        log.info("verify: %s failed: %s: %s", name, type(e).__name__, e)
        return name, None, str(e) or type(e).__name__, round((time.monotonic() - t0) * 1000)


async def _fetch_2mass_sed(ra: float, dec: float, r_deg: float) -> list[dict]:
    rows, _ = await catalogs.vizier_query(
        "II/246/out", "2MASS,RAJ2000,DEJ2000,Jmag,e_Jmag,Hmag,e_Hmag,Kmag,e_Kmag,JD",
        ra=ra, dec=dec, radius_deg=r_deg, sort="Kmag", max_rows=10,
        timeout=config.VERIFY_SOURCE_TIMEOUT_S, what="2MASS VizieR")
    return rows


async def _fetch_allwise_sed(ra: float, dec: float, r_deg: float) -> list[dict]:
    rows, _ = await catalogs.vizier_query(
        "II/328/allwise", "AllWISE,RAJ2000,DEJ2000,W1mag,e_W1mag,W2mag,e_W2mag,W3mag,e_W3mag,W4mag,e_W4mag",
        ra=ra, dec=dec, radius_deg=r_deg, sort="W2mag", max_rows=10,
        timeout=config.VERIFY_SOURCE_TIMEOUT_S, what="AllWISE VizieR")
    return rows


async def _fetch_vsx(ra: float, dec: float, r_deg: float) -> list[dict]:
    rows, _ = await catalogs.vizier_query(
        "B/vsx/vsx", "Name,RAJ2000,DEJ2000,Type,max,min,Period",
        ra=ra, dec=dec, radius_deg=r_deg, max_rows=10,
        timeout=config.VERIFY_SOURCE_TIMEOUT_S, what="AAVSO VSX")
    return rows


async def _fetch_gaia_var(ra: float, dec: float, r_deg: float) -> list[dict]:
    rows, _ = await catalogs.vizier_query(
        "I/358/vclassre", "Source,RA_ICRS,DE_ICRS,Class,ClassSc",
        ra=ra, dec=dec, radius_deg=r_deg, max_rows=10,
        timeout=config.VERIFY_SOURCE_TIMEOUT_S, what="Gaia DR3 Variability")
    return rows


async def _fetch_ps1(ra: float, dec: float, r_deg: float) -> list[dict]:
    rows, _ = await catalogs.vizier_query(
        "II/349/ps1", "objID,RAJ2000,DEJ2000,gmag,rmag,imag,zmag,ymag",
        ra=ra, dec=dec, radius_deg=r_deg, sort="imag", max_rows=15,
        timeout=config.VERIFY_SOURCE_TIMEOUT_S, what="Pan-STARRS DR1")
    return rows


async def fetch_sed(ra: float, dec: float, radius_arcsec: float = 6.0) -> dict:
    """Broadband reference SED points (2MASS J/H/Ks + AllWISE W1-W4) for flux cross-checking."""
    key = cache.key_hash("verify-sed-1", f"{ra:.5f}", f"{dec:.5f}", f"{radius_arcsec:.1f}")
    if (hit := cache.get_json("verify", key, ttl=config.CATALOG_TTL_S)) is not None:
        return hit
    r_deg = max(radius_arcsec / 3600.0, 0.002)
    res = await asyncio.gather(
        _run("2mass", _fetch_2mass_sed(ra, dec, r_deg), config.VERIFY_SOURCE_TIMEOUT_S),
        _run("allwise", _fetch_allwise_sed(ra, dec, r_deg), config.VERIFY_SOURCE_TIMEOUT_S),
    )
    by_name = {n: (v, e, ms) for n, v, e, ms in res}
    tm_rows = by_name["2mass"][0] or []
    wise_rows = by_name["allwise"][0] or []
    pts = sed_points_from_rows(ra, dec, tm_rows, wise_rows, max_arcsec=radius_arcsec)
    sources = {n: {"status": "ok" if e is None else "error", "ms": ms, **({"error": e} if e else {})}
               for n, (_, e, ms) in by_name.items()}
    out = {"ra": ra, "dec": dec, "radius_arcsec": radius_arcsec, "points": pts, "sources": sources}
    if all(e is None for _, e, _ in by_name.values()):
        cache.put_json("verify", key, out)
    return out


async def verify_position(ra: float, dec: float, mjd: float | None = None, radius_arcsec: float = 15.0) -> dict:
    """Cross-verify a sky position against independent catalogs (movers, variables, deep optical/IR, SED)
    and return explicit SPHEREx limitation notes."""
    mjd = float(Time.now().tdb.mjd) if mjd is None else float(mjd)
    r_deg = max(radius_arcsec / 3600.0, 0.003)
    mover_r_deg = max(r_deg, 30.0 / 3600.0)
    tasks = [
        _run("movers", movers.known_cone_with_fallback(ra, dec, mover_r_deg, mjd + 2400000.5), config.VERIFY_SOURCE_TIMEOUT_S),
        _run("vsx", _fetch_vsx(ra, dec, r_deg), config.VERIFY_SOURCE_TIMEOUT_S),
        _run("gaia_var", _fetch_gaia_var(ra, dec, r_deg), config.VERIFY_SOURCE_TIMEOUT_S),
        _run("2mass", _fetch_2mass_sed(ra, dec, r_deg), config.VERIFY_SOURCE_TIMEOUT_S),
        _run("allwise", _fetch_allwise_sed(ra, dec, r_deg), config.VERIFY_SOURCE_TIMEOUT_S),
    ]
    ps1_covered = dec > -30.0
    if ps1_covered:
        tasks.append(_run("ps1", _fetch_ps1(ra, dec, r_deg), config.VERIFY_SOURCE_TIMEOUT_S))
    results = await asyncio.gather(*tasks)
    by_name = {n: (v, e, ms) for n, v, e, ms in results}

    # Known movers
    mover_val = by_name["movers"][0]
    mover_rows, mover_src = mover_val if mover_val is not None else ([], "skybot")
    known_movers = []
    for o in mover_rows:
        sep = angsep_deg(ra, dec, o["ra"], o["dec"]) * 3600.0
        if sep <= max(radius_arcsec, 30.0):
            known_movers.append({
                "name": o.get("name") or "", "number": o.get("number"), "class": o.get("class"),
                "vmag": o.get("vmag"), "sep_arcsec": round(sep, 2),
                "rate_arcsec_h": round(math.hypot(o.get("dra") or 0.0, o.get("ddec") or 0.0), 2),
                "source": mover_src,
            })
    known_movers.sort(key=lambda m: m["sep_arcsec"])

    # Variable stars (AAVSO VSX + Gaia DR3 Variability)
    variables = []
    for sep, r in _closest(by_name["vsx"][0] or [], ra, dec, "RAJ2000", "DEJ2000", radius_arcsec):
        variables.append({
            "source": "AAVSO VSX", "name": (r.get("Name") or "").strip(), "type": (r.get("Type") or "").strip() or None,
            "mag_min": _f(r.get("min")), "mag_max": _f(r.get("max")), "period_d": _f(r.get("Period")),
            "sep_arcsec": round(sep, 2),
        })
    for sep, r in _closest(by_name["gaia_var"][0] or [], ra, dec, "RA_ICRS", "DE_ICRS", radius_arcsec):
        variables.append({
            "source": "Gaia DR3 Variability", "name": f"Gaia DR3 {(r.get('Source') or '').strip()}",
            "type": (r.get("Class") or "").strip() or None, "score": _f(r.get("ClassSc")),
            "sep_arcsec": round(sep, 2),
        })
    variables.sort(key=lambda v: v["sep_arcsec"])

    # Deep archival static counterparts (2MASS, AllWISE, Pan-STARRS DR1)
    tm_matches = _closest(by_name["2mass"][0] or [], ra, dec, "RAJ2000", "DEJ2000", radius_arcsec)
    wise_matches = _closest(by_name["allwise"][0] or [], ra, dec, "RAJ2000", "DEJ2000", radius_arcsec)
    ps1_matches = _closest((by_name["ps1"][0] if "ps1" in by_name else None) or [], ra, dec, "RAJ2000", "DEJ2000", radius_arcsec)

    deep_sources = []
    for sep, r in tm_matches[:5]:
        deep_sources.append({"catalog": "2MASS", "id": (r.get("2MASS") or "").strip(), "sep_arcsec": round(sep, 2),
                             "j_mag": _f(r.get("Jmag")), "h_mag": _f(r.get("Hmag")), "k_mag": _f(r.get("Kmag"))})
    for sep, r in wise_matches[:5]:
        w1, w2 = _f(r.get("W1mag")), _f(r.get("W2mag"))
        deep_sources.append({"catalog": "AllWISE", "id": (r.get("AllWISE") or "").strip(), "sep_arcsec": round(sep, 2),
                             "w1_mag": w1, "w2_mag": w2, "w3_mag": _f(r.get("W3mag")), "w4_mag": _f(r.get("W4mag")),
                             "w1_w2": None if (w1 is None or w2 is None) else round(w1 - w2, 3)})
    for sep, r in ps1_matches[:5]:
        deep_sources.append({"catalog": "Pan-STARRS DR1", "id": (r.get("objID") or "").strip(), "sep_arcsec": round(sep, 2),
                             "g_mag": _f(r.get("gmag")), "r_mag": _f(r.get("rmag")), "i_mag": _f(r.get("imag")),
                             "z_mag": _f(r.get("zmag")), "y_mag": _f(r.get("ymag"))})

    sed_points = sed_points_from_rows(ra, dec, by_name["2mass"][0] or [], by_name["allwise"][0] or [],
                                      max_arcsec=min(radius_arcsec, 8.0))

    # Explicit SPHEREx & survey limitation notes grounded in the cross-matched data
    limitations: list[str] = []
    if tm_matches and (kmag := _f(tm_matches[0][1].get("Kmag"))) is not None and kmag < SATURATION_K_MAG:
        limitations.append(f"Bright near-IR source (2MASS Ks = {kmag:.2f} < {SATURATION_K_MAG:g}): SPHEREx detectors likely saturate here; fluxes will be flagged or underestimated.")
    blend_counts = [sum(1 for sep, _ in lst if sep <= BLEND_RADIUS_ARCSEC) for lst in (tm_matches, wise_matches, ps1_matches)]
    if (max_blend := max(blend_counts, default=0)) >= 2:
        limitations.append(f"Crowded/blended field ({max_blend} archival sources within {BLEND_RADIUS_ARCSEC:g}″): SPHEREx's 6.15″ pixels will blend adjacent objects.")
    if variables:
        v0 = variables[0]
        vtype = f" ({v0['type']})" if v0.get("type") else ""
        limitations.append(f"Known variable source nearby: {v0['name']}{vtype} at {v0['sep_arcsec']}″ ({v0['source']}); epoch-to-epoch brightness changes may be intrinsic variability.")
    if known_movers:
        m0 = known_movers[0]
        limitations.append(f"Known solar-system body nearby: {m0['name']} at {m0['sep_arcsec']}″ ({m0['source']}); verify against its ephemeris before flagging as a new mover.")
    if wise_matches:
        w1, w2 = _f(wise_matches[0][1].get("W1mag")), _f(wise_matches[0][1].get("W2mag"))
        if w1 is not None and w2 is not None and (w1 - w2) >= 0.8:
            limitations.append(f"Very red mid-IR colour (AllWISE W1−W2 = {w1 - w2:.2f}): consistent with a cool brown dwarf, dusty star, or AGN.")
    if not ps1_covered:
        limitations.append("Declination ≤ −30°: outside Pan-STARRS DR1 optical coverage; deep optical check omitted.")

    sources = {n: {"status": "ok" if e is None else "error", "ms": ms, **({"error": e} if e else {})}
               for n, (_, e, ms) in by_name.items()}
    if not ps1_covered:
        sources["ps1"] = {"status": "out_of_footprint", "ms": 0}
    else:
        sources["movers"]["provider"] = mover_src
    if "movers" in sources:
        sources["movers"]["provider"] = mover_src

    return {
        "ra": ra, "dec": dec, "mjd": mjd, "radius_arcsec": radius_arcsec,
        "known_movers": known_movers, "variables": variables, "deep_sources": deep_sources,
        "sed_points": sed_points, "limitations": limitations, "sources": sources,
    }
