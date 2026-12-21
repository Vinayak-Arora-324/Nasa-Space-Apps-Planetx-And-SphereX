"""FastAPI app: JSON/binary API under /api, static frontend at /."""
from __future__ import annotations

import asyncio, dataclasses, itertools, json, logging, math, struct, time
from contextlib import asynccontextmanager

import numpy as np
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse

from . import archive, cache, catalogs, config, hips, objects, processing, scene3d, search, system3d, verify, weather
from .archive import Frame, UpstreamError
from .geometry import Grid, mjd_to_jyear, npix_for, propagate, std_to_sky

log = logging.getLogger("spherex_app")
if not log.handlers:
    _h = logging.StreamHandler(); _h.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
    log.addHandler(_h); log.setLevel(getattr(logging, config.LOG_LEVEL, logging.INFO))

@asynccontextmanager
async def lifespan(_app: FastAPI):
    # the search index (about 1.5 s to build) is built in the background, so the first keystroke does not wait for it
    warm = asyncio.get_running_loop().run_in_executor(None, search.get_index)
    yield
    warm.cancel()
    for mod in (catalogs, archive, hips, weather): await mod.close()

app = FastAPI(title="SPHEREx sky viewer backend", version="0.1.0", lifespan=lifespan)
app.add_middleware(GZipMiddleware, minimum_size=1000)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["GET", "OPTIONS"], allow_headers=["*"])
PROGRESS_INTERVAL_S, _sems = 2.0, {}

@app.exception_handler(UpstreamError)
async def _upstream(_req: Request, exc: UpstreamError): return JSONResponse({"detail": f"upstream archive error: {exc}"}, status_code=502)

@app.exception_handler(catalogs.NotFound)
async def _notfound(_req: Request, exc: catalogs.NotFound): return JSONResponse({"detail": str(exc)}, status_code=404)

def _bad(msg: str): raise HTTPException(status_code=400, detail=msg)
def _mid_mjd(f: Frame): return 0.5 * (f.mjd + f.mjd_end)
def _motion(pmra, pmdec, epoch): return None if (pmra is None and pmdec is None) else (pmra or 0.0, pmdec or 0.0, 2000.0 if epoch is None else epoch)
def _pos_at(ra, dec, motion, mjd): return (ra, dec) if (motion is None or mjd is None) else propagate(ra, dec, *motion, mjd)
def _record(obj: dict, payload: bytes = b"") -> bytes:
    j = json.dumps(obj, separators=(",", ":"), allow_nan=False).encode()
    return struct.pack("<I", len(j)) + j + payload

def _check_pos(ra: float, dec: float, what="ra/dec"):
    if not (math.isfinite(ra) and math.isfinite(dec) and 0 <= ra <= 360 and -90 <= dec <= 90):
        _bad(f"{what} out of range (0<=ra<=360, -90<=dec<=90)")
    return ra % 360.0, dec

def _check_cone(ra: float, dec: float, radius: float, limit: int, lim_lo: int, lim_hi: int):
    for ok, msg in ((math.isfinite(ra) and 0 <= ra < 360, "ra must be in [0, 360)"),
                    (math.isfinite(dec) and -90 <= dec <= 90, "dec must be in [-90, 90]"),
                    (math.isfinite(radius) and 0.1 <= radius <= 5.0, "radius must be between 0.1 and 5.0 deg"),
                    (lim_lo <= limit <= lim_hi, f"limit must be between {lim_lo} and {lim_hi}")):
        if not ok: _bad(msg)

def _parse_detectors(s: str) -> list[int]:
    try: dets = sorted({int(x) for x in s.replace(" ", "").split(",") if x})
    except ValueError: dets = []
    if not dets or any(d not in config.DETECTORS for d in dets): _bad("detectors must be a comma-separated list of integers 1-6")
    return dets

def _check_common(fov, scale, max_frames, per_visit=None):
    npix = npix_for(fov, scale)
    for ok, msg in ((config.FOV_MIN_DEG <= fov <= config.FOV_MAX_DEG, f"fov must be between {config.FOV_MIN_DEG} and {config.FOV_MAX_DEG} deg"),
                    (config.SCALE_MIN_ARCSEC <= scale <= config.SCALE_MAX_ARCSEC, f"scale must be between {config.SCALE_MIN_ARCSEC} and {config.SCALE_MAX_ARCSEC} arcsec"),
                    (npix <= config.NPIX_MAX, f"fov/scale gives {npix} px > {config.NPIX_MAX}; increase scale"),
                    (1 <= max_frames <= config.MAX_FRAMES_CAP, f"max_frames must be between 1 and {config.MAX_FRAMES_CAP}"),
                    (per_visit is None or 1 <= per_visit <= config.MAX_FRAMES_CAP, f"per_visit must be between 1 and {config.MAX_FRAMES_CAP}")):
        if not ok: _bad(msg)
    return npix

async def _run_limited(kind: str, limit: int, fn, *args):
    async with _sems.setdefault(kind, asyncio.Semaphore(limit)): return await asyncio.to_thread(fn, *args)

async def _select(ra, dec, detectors, mjd_min, mjd_max, max_frames, per_visit=None):
    return archive.select_frames(await archive.find_frames(ra, dec), set(detectors), mjd_min, mjd_max, max_frames, per_visit)

@dataclasses.dataclass
class _LocalPrior:
    x: float; y: float; cat: dict

def _clean(o):
    if isinstance(o, dict): return {str(k): _clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)): return [_clean(v) for v in o]
    if isinstance(o, np.ndarray): return _clean(o.tolist())
    if isinstance(o, np.generic): o = o.item()
    return None if isinstance(o, float) and not math.isfinite(o) else o

def prior_radius(fov: float) -> float: return fov * 0.7072 + 0.02
def _prior_tag(names) -> str: return "+".join(c for c in config.PRIOR_CATALOGS if c in names) or "none"
def _superset_tags(names) -> list[str]:
    names, cats = set(names), config.PRIOR_CATALOGS
    return ["+".join(c) or "none" for k in range(len(cats), -1, -1) for c in itertools.combinations(cats, k) if names <= set(c)]

def _model_key(uri, ra, dec, size, grid: Grid, tag: str) -> str:
    return cache.key_hash("model", config.MODEL_VERSION, uri, f"{ra:.7f}", f"{dec:.7f}", f"{size:g}",
                          f"{grid.ra:.7f}", f"{grid.dec:.7f}", grid.scale, grid.npix, tag)

def _cached_model(ckey: str, npix: int):
    if (hit := cache.get_bytes("model", ckey)) is None: return None
    try:
        n = struct.unpack_from("<I", hit)[0]; model, body, plane = json.loads(hit[4:4 + n]), hit[4 + n:], npix * npix * 4
        return (model, body[:plane], body[plane:]) if len(body) == 2 * plane else None
    except (ValueError, struct.error): return None

class _StreamPriors:
    def __init__(self, ra, dec, fov): self.ra, self.dec, self.radius, self._fut = ra, dec, prior_radius(fov), None
    async def get(self) -> tuple[list[dict], frozenset]:
        if self._fut is None: self._fut = asyncio.ensure_future(self._load())
        return await asyncio.shield(self._fut)
    async def _load(self):
        got = await asyncio.gather(*(catalogs.prior_catalog(c, self.ra, self.dec, self.radius, wait=config.PRIOR_WAIT_S) for c in config.PRIOR_CATALOGS))
        cats = {c: rows for c, rows in zip(config.PRIOR_CATALOGS, got) if rows is not None}; rows = []
        for name, limit, label in (("gaia", config.PRIOR_GAIA_G_MAX, "Gaia DR3 "), ("catwise", config.PRIOR_CATWISE_W2_MAX, "")):
            for r in cats.get(name) or []:
                mag = r.get("mag"); fast = math.hypot(r.get("pmra") or 0.0, r.get("pmdec") or 0.0) >= config.PRIOR_FAST_PM_MASYR
                if not fast and (mag is None or mag > limit): continue
                rows.append({"ra": r["ra"], "dec": r["dec"], "pmra": r.get("pmra") or 0.0, "pmdec": r.get("pmdec") or 0.0,
                             "epoch": r.get("epoch"), "fast": fast, "mag": 99.0 if mag is None else mag,
                             "cat": {"catalog": name, "id": f"{label}{r.get('id')}", "mag": mag,
                                     "parallax_mas": r.get("plx"), "pmra": r.get("pmra"), "pmdec": r.get("pmdec")}})
        rows.sort(key=lambda r: (not r["fast"], r["mag"]))
        return rows, frozenset(cats)

def _priors_at(rows: list[dict], grid: Grid, mjd: float, prior_cls) -> list:
    if not rows: return []
    ra, dec = np.array([r["ra"] for r in rows], float), np.array([r["dec"] for r in rows], float)
    ep = np.array([np.nan if r["epoch"] is None else r["epoch"] for r in rows], float)
    dt = np.where(np.isfinite(ep), mjd_to_jyear(mjd) - ep, 0.0)
    xi, eta = np.array([r["pmra"] for r in rows]) * dt / 1000.0, np.array([r["pmdec"] for r in rows]) * dt / 1000.0
    if (moved := (xi != 0) | (eta != 0)).any(): ra[moved], dec[moved] = std_to_sky(xi[moved], eta[moved], ra[moved], dec[moved])
    x, y = grid.sky_to_pix(ra, dec); lo, hi = -config.PRIOR_PAD_PX, grid.npix - 1 + config.PRIOR_PAD_PX
    keep = np.isfinite(x) & np.isfinite(y) & (x >= lo) & (x <= hi) & (y >= lo) & (y <= hi)
    return [prior_cls(x=float(x[i]), y=float(y[i]), cat=dict(rows[i]["cat"])) for i in np.flatnonzero(keep)[:config.PRIOR_MAX]]

def fit_model(img: np.ndarray, flags: np.ndarray, bits: dict, meta: dict, detector: int, grid: Grid, rows: list[dict], mjd: float, ckey: str):
    psf = processing.effective_psf_px(meta.get("psf_fwhm_arcsec"), detector, grid.scale)
    try:
        from . import sources
        priors = _priors_at(rows, grid, mjd, getattr(sources, "Prior", None) or _LocalPrior) if rows else []
        fm = sources.fit_frame(img, ((flags & processing.bad_mask(bits)) != 0) | ~np.isfinite(img), psf, priors or None)
        for src in fm.sources:
            if isinstance(cat := src.get("cat"), dict) and "sep_px" in cat and "sep_arcsec" not in cat:
                cat["sep_arcsec"] = round(float(cat["sep_px"]) * grid.scale, 3)
        bg_b, left_b = np.asarray(fm.background, np.float32).astype("<f4").tobytes(), np.asarray(fm.leftover, np.float32).astype("<f4").tobytes()
        model = _clean({"psf_fwhm_px": fm.psf_fwhm_px, "noise": fm.noise, "quality": fm.quality, "sources": fm.sources})
    except Exception as e:  # noqa: BLE001
        log.warning("source fit failed (%s: %s); sending flat background", type(e).__name__, e)
        bg = np.full(img.shape, float(np.nanmedian(img)) if np.isfinite(img).any() else 0.0, np.float32)
        return ({"psf_fwhm_px": psf, "noise": meta.get("noise"), "quality": None, "sources": [], "error": str(e)[:200]},
                bg.astype("<f4").tobytes(), (img - bg).astype("<f4").tobytes())
    j = json.dumps(model, separators=(",", ":")).encode()
    cache.put_bytes("model", ckey, struct.pack("<I", len(j)) + j + bg_b + left_b)
    return model, bg_b, left_b

@app.get("/api/health")
async def health(): return {"ok": True}

@app.get("/api/resolve")
async def resolve(q: str = Query(..., min_length=1, max_length=200)): return await catalogs.resolve(q)

def _search_mjd(mjd: float | None) -> float:
    if mjd is None: return objects._now_mjd()
    if not (math.isfinite(mjd) and objects.MJD_MIN <= mjd <= objects.MJD_MAX): _bad("mjd must be between 15020 (1900) and 88069 (2100)")
    return mjd

@app.get("/api/search")
async def search_local(q: str = Query(..., min_length=1, max_length=200), mjd: float | None = None, limit: int = 8):
    """Names the bundled datasets, the named bright stars and the solar-system ephemeris know, best first
    (object framework section 24). Local only: answers at once, never fails upstream."""
    if not 1 <= limit <= 25: _bad("limit must be between 1 and 25")
    t = _search_mjd(mjd)
    return {"q": q, "mjd": t, "results": await asyncio.to_thread(search.suggest, q, t, limit)}

@app.get("/api/search/remote")
async def search_remote(q: str = Query(..., min_length=2, max_length=200), mjd: float | None = None):
    """Sesame (any object SIMBAD knows) and SsODNet (asteroids and comets by name). Always 200: a failing
    service is named in `errors` and the other's rows still come back."""
    return await search.lookup(q, _search_mjd(mjd))

@app.get("/api/search/place")
async def search_place(name: str = Query(..., min_length=1, max_length=120), mjd: float | None = None):
    """Where a small body is at `mjd` (default now), from the SkyBoT resolver; 404 when it knows no such body."""
    return await search.place(name, _search_mjd(mjd))

@app.get("/api/frames")
async def frames(ra: float, dec: float):
    ra, dec = _check_pos(ra, dec); fr = await archive.find_frames(ra, dec)
    by_det = {str(d): 0 for d in config.DETECTORS}
    for f in fr: by_det[str(f.detector)] = by_det.get(str(f.detector), 0) + 1
    return {"ra": ra, "dec": dec, "count": len(fr), "frames": [f.public() for f in fr], "by_detector": by_det}

@app.get("/api/stream")
async def stream(ra: float, dec: float, fov: float = 0.1, scale: float = config.NATIVE_SCALE_ARCSEC,
                 detectors: str = "1,2,3,4,5,6", mjd_min: float | None = None, mjd_max: float | None = None,
                 max_frames: int = config.MAX_FRAMES_DEFAULT, pmra: float | None = None, pmdec: float | None = None,
                 epoch: float | None = None, per_visit: int | None = None, model: str = "0"):
    v = (model or "").strip().lower()
    mode = ("off" if v in ("0", "", "false", "no") else "inline" if v in ("1", "true", "yes")
            else "progressive" if v == "progressive" else _bad("model must be 0, 1 or progressive"))
    ra, dec = _check_pos(ra, dec); npix = _check_common(fov, scale, max_frames, per_visit)
    dets, motion = _parse_detectors(detectors), _motion(pmra, pmdec, epoch)
    sel, n_avail = await _select(ra, dec, dets, mjd_min, mjd_max, max_frames, per_visit)
    grid, size, want_model, progressive = Grid(ra, dec, scale, npix), archive.cutout_size_deg(fov), mode != "off", mode == "progressive"
    priors, counts, used, q, _DONE = (_StreamPriors(ra, dec, fov) if want_model else None), {"cached": 0, "fitted": 0}, set(), asyncio.Queue(), object()

    def work(f: Frame, data: bytes, table):
        cut = processing.parse_cutout(data); mjd = cut.header.get("MJD-AVG", _mid_mjd(f)); arrs = {} if want_model else None
        meta, payload = processing.frame_product(cut, table, grid, *_pos_at(ra, dec, motion, mjd), arrays=arrs)
        return meta, payload, ({"img": arrs["img"], "flags": arrs["flags"], "bits": cut.flag_bits, "mjd": mjd, "meta": meta} if want_model else None)

    async def model_for(f: Frame, fit_in: dict):
        full_tag = _prior_tag(config.PRIOR_CATALOGS)
        hit, rows, names = _cached_model(_model_key(f.uri, ra, dec, size, grid, full_tag), npix), [], None
        if hit is None:
            rows, names = await priors.get()
            for tag in _superset_tags(names):
                if tag != full_tag and (hit := _cached_model(_model_key(f.uri, ra, dec, size, grid, tag), npix)) is not None: break
        if hit is not None: counts["cached"] += 1; return hit
        res = await _run_limited("fit", config.FIT_CONCURRENCY, fit_model, fit_in["img"], fit_in["flags"], fit_in["bits"],
                                 fit_in["meta"], f.detector, grid, rows, fit_in["mjd"], _model_key(f.uri, ra, dec, size, grid, _prior_tag(names)))
        counts["fitted"] += 1; used.update(names); return res

    async def one(f: Frame):
        try:
            data, _ = await archive.fetch_cutout(f.uri, ra, dec, size)
            meta, payload, fit_in = await _run_limited("cpu", config.CPU_CONCURRENCY, work, f, data, await archive.wave_table(f.uri, f.detector, ra, dec))
            if fit_in is not None and not progressive:
                meta["model"], bg, left = await model_for(f, fit_in); payload += bg + left
            rec = {"type": "frame", "ok": True, "id": f.id, "obsid": f.obsid, "detector": f.detector, **meta,
                   "release": f.release, "version": f.version, "cutout_url": archive.cutout_url(f.uri, ra, dec, size), "file_url": archive.file_url(f.uri)}
            if rec.get("mjd") is None: rec["mjd"] = _mid_mjd(f)
            q.put_nowait((True, _record(rec, payload)))
            if fit_in is not None and progressive:
                try:
                    mdl, bg, left = await model_for(f, fit_in)
                    q.put_nowait((None, _record({"type": "model", "id": f.id, "model": mdl}, bg + left)))
                except asyncio.CancelledError: raise
                except Exception as e: log.warning("model for frame %s failed: %s", f.id, e)  # noqa: BLE001
        except asyncio.CancelledError: raise
        except Exception as e:  # noqa: BLE001
            log.warning("frame %s failed: %s", f.id, e)
            q.put_nowait((False, _record({"type": "frame", "ok": False, "id": f.id, "detector": f.detector, "mjd": f.mjd, "error": str(e)[:300]})))
        finally: q.put_nowait(_DONE)

    async def gen():
        t0 = last_beat = time.monotonic()
        st0 = {k: getattr(archive, "STATS", {}).get(k, 0) for k in ("cutouts", "retries")}
        model_hdr = {"model": True} if mode == "inline" else {"model": "progressive"} if progressive else {}
        yield _record({"type": "start", "ra": ra, "dec": dec, "fov": fov, "scale_arcsec": scale, "npix": npix,
                       "total_available": n_avail, "selected": len(sel), "flag_bits": dict(processing.FLAG_BITS), "detectors": dets, **model_hdr})
        tasks, sent, failed, models, finished = [asyncio.ensure_future(one(f)) for f in sel], 0, 0, 0, 0
        try:
            while finished < len(tasks):
                try: item = await asyncio.wait_for(q.get(), timeout=PROGRESS_INTERVAL_S)
                except TimeoutError: item = None
                if item is _DONE: finished += 1
                elif item is not None:
                    ok, rec = item
                    if ok is None: models += 1
                    elif ok: sent += 1
                    else: failed += 1
                    yield rec
                if finished < len(tasks) and (now := time.monotonic()) - last_beat >= PROGRESS_INTERVAL_S:
                    last_beat, st = now, getattr(archive, "STATS", {})
                    yield _record({"type": "progress", "done": sent + failed, "total": len(sel), "elapsed_s": round(now - t0, 1),
                                   "upstream_retries": int(st.get("retries", 0) - st0["retries"]),
                                   "downloaded": int(st.get("cutouts", 0) - st0["cutouts"]), **({"models": models} if progressive else {})})
        finally:
            for t in tasks: t.cancel()
        st = getattr(archive, "STATS", {})
        log.info("stream %.5f %+.5f fov=%g: %d sent, %d failed in %.1f s (%d cutouts downloaded, %d upstream retries)",
                 ra, dec, fov, sent, failed, time.monotonic() - t0, st.get("cutouts", 0) - st0["cutouts"], st.get("retries", 0) - st0["retries"])
        yield _record({"type": "end", "sent": sent, "failed": failed, **({"models": models} if progressive else {}),
                       **({"model_stats": {"cached": counts["cached"], "fitted": counts["fitted"], "priors": sorted(used)}} if want_model else {})})

    return StreamingResponse(gen(), media_type="application/octet-stream", headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})

@app.get("/api/spectrum")
async def spectrum(ra: float, dec: float, fov: float = 0.1, pos_ra: float | None = None, pos_dec: float | None = None,
                   detectors: str = "1,2,3,4,5,6", mjd_min: float | None = None, mjd_max: float | None = None,
                   max_frames: int = config.MAX_FRAMES_DEFAULT, pmra: float | None = None, pmdec: float | None = None,
                   epoch: float | None = None, aper: float = 2.0, per_visit: int | None = None):
    ra, dec = _check_pos(ra, dec); _check_common(fov, config.NATIVE_SCALE_ARCSEC, max_frames, per_visit); dets = _parse_detectors(detectors)
    if not config.APER_MIN_PX <= aper <= config.APER_MAX_PX: _bad(f"aper must be between {config.APER_MIN_PX} and {config.APER_MAX_PX} px")
    if (pos_ra is None) != (pos_dec is None): _bad("give both pos_ra and pos_dec, or neither")
    pra, pdec = (ra, dec) if pos_ra is None else _check_pos(pos_ra, pos_dec, "pos_ra/pos_dec")
    motion, size = _motion(pmra, pmdec, epoch), archive.cutout_size_deg(fov)
    sel, _ = await _select(ra, dec, dets, mjd_min, mjd_max, max_frames, per_visit)
    def work(f: Frame, data: bytes, table):
        cut = processing.parse_cutout(data)
        p = processing.spectrum_point(cut, table, *_pos_at(pra, pdec, motion, cut.header.get("MJD-AVG", _mid_mjd(f))), aper)
        return {"id": f.id, "detector": f.detector, **p, "mjd": _mid_mjd(f) if p["mjd"] is None else p["mjd"]}
    async def one(f: Frame):
        try:
            data, _ = await archive.fetch_cutout(f.uri, ra, dec, size)
            return await _run_limited("cpu", config.CPU_CONCURRENCY, work, f, data, await archive.wave_table(f.uri, f.detector, ra, dec))
        except Exception as e: log.warning("spectrum frame %s failed: %s", f.id, e); return None  # noqa: BLE001
    res = await asyncio.gather(*(one(f) for f in sel))
    return {"pos_ra": pra, "pos_dec": pdec, "aperture_px": aper,
            "points": sorted((r for r in res if r is not None), key=lambda p: p["mjd"]), "failed": sum(r is None for r in res)}

@app.get("/api/catalog")
async def catalog(cat: str, ra: float, dec: float, radius: float = 0.05):
    ra, dec = _check_pos(ra, dec)
    if cat not in ("gaia", "catwise", "2mass"): _bad("cat must be 'gaia', 'catwise' or '2mass'")
    if not (radius > 0): _bad("radius must be > 0")
    if (rows := await catalogs.prior_catalog(cat, ra, dec, min(radius, config.CATALOG_RADIUS_MAX_DEG), wait=None, ignore_failures=True)) is None:
        raise UpstreamError(f"{cat} catalogue query was cancelled")
    return {"cat": cat, "sources": rows}

@app.get("/api/sed")
async def sed(ra: float, dec: float, radius_arcsec: float = 6.0):
    ra, dec = _check_pos(ra, dec)
    if not (math.isfinite(radius_arcsec) and 1.0 <= radius_arcsec <= 60.0):
        _bad("radius_arcsec must be between 1 and 60")
    return _clean(await verify.fetch_sed(ra, dec, radius_arcsec))

@app.get("/api/verify")
async def verify_pos(ra: float, dec: float, mjd: float | None = None, radius_arcsec: float = 15.0):
    ra, dec = _check_pos(ra, dec)
    if not (math.isfinite(radius_arcsec) and 1.0 <= radius_arcsec <= 120.0):
        _bad("radius_arcsec must be between 1 and 120")
    if mjd is not None and not (math.isfinite(mjd) and objects.MJD_MIN <= mjd <= objects.MJD_MAX):
        _bad("mjd must be between 15020 (1900) and 88069 (2100)")
    return _clean(await verify.verify_position(ra, dec, mjd, radius_arcsec))

@app.get("/api/coverage")
async def coverage():
    fields = [{"ra": e["ra"], "dec": e["dec"], "n_frames": e["n_frames"]}
              for e in cache.list_json("frames_index") if isinstance(e, dict) and {"ra", "dec", "n_frames"} <= e.keys()]
    return {"fields": sorted(fields, key=lambda e: (e["ra"], e["dec"]))}

@app.get("/api/scene3d")
async def get_scene3d(ra: float, dec: float, radius: float = 3.0, limit: int = 20000):
    _check_cone(ra, dec, radius, limit, 100, 50000)
    return _clean(await scene3d.build_scene(ra, dec, radius, limit))

@app.get("/api/objects")
async def get_objects(ra: float, dec: float, radius: float = 3.0, mjd: float | None = None, kinds: str | None = None, limit: int = 2000,
                      keep: str | None = None):
    """`keep`: comma-separated record ids that survive the per-kind `limit` (a search's target, section 24)."""
    _check_cone(ra, dec, radius, limit, 1, 10000)
    if mjd is not None and not (math.isfinite(mjd) and objects.MJD_MIN <= mjd <= objects.MJD_MAX):
        _bad("mjd must be between 15020 (1900) and 88069 (2100)")
    wanted = [k.strip() for k in (kinds or "").split(",") if k.strip()] or None
    if (unknown := [k for k in wanted or () if k not in objects.KINDS]):
        _bad(f"unknown kind(s): {', '.join(unknown)}; valid kinds: {', '.join(objects.KINDS)}")
    kept = [k.strip() for k in (keep or "").split(",") if k.strip()]
    if len(kept) > 8 or any(len(k) > 120 for k in kept): _bad("keep takes at most 8 ids of at most 120 characters")
    return _clean(await objects.build_objects(ra, dec, radius, mjd, wanted, limit, keep=kept))

@app.get("/api/hips/{survey}/properties")
async def hips_properties(survey: str):
    try: hips.validate_survey(survey)
    except hips.BadTile as e: raise HTTPException(status_code=e.status, detail=e.detail)
    if (tile := await hips.fetch_properties(survey)) is None:
        return Response(status_code=503, headers={"X-Upstream": "unavailable", "Cache-Control": "no-store"})
    return Response(tile.body, media_type=tile.content_type, headers={**hips.META_HEADERS, "X-Hips-Host": tile.host, "X-Hips-Fetched": tile.fetched})

@app.get("/api/hips/{survey}/Moc.fits")
async def hips_moc(survey: str):
    try: hips.validate_survey(survey)
    except hips.BadTile as e: raise HTTPException(status_code=e.status, detail=e.detail)
    if (tile := await hips.fetch_moc(survey)) is None:
        return Response(status_code=404, headers={"X-Upstream": "unavailable", "Cache-Control": "no-store"})
    return Response(tile.body, media_type=tile.content_type, headers={**hips.META_HEADERS, "X-Hips-Host": tile.host, "X-Hips-Fetched": tile.fetched})

@app.get("/api/hips/{survey}/Norder{norder}/Allsky.{ext}")
async def hips_allsky(survey: str, norder: str, ext: str):
    try: _spec, k = hips.validate_allsky(survey, norder, ext)
    except hips.BadTile as e: raise HTTPException(status_code=e.status, detail=e.detail)
    if (tile := await hips.fetch_allsky(survey, k)) is None:
        return Response(status_code=204, headers={"X-Upstream": "unavailable", "Cache-Control": "no-store"})
    return Response(tile.body, media_type=tile.content_type, headers={**hips.HEADERS, "X-Hips-Host": tile.host, "X-Hips-Fetched": tile.fetched})

@app.get("/api/hips/{survey}/Norder{norder}/Dir{d}/Npix{npix}.{ext}")
async def hips_tile(survey: str, norder: str, d: str, npix: str, ext: str):
    try: _spec, k, n = hips.validate(survey, norder, d, npix, ext)
    except hips.BadTile as e: raise HTTPException(status_code=e.status, detail=e.detail)
    if (tile := await hips.fetch_tile(survey, k, n)) is None:
        return Response(status_code=204, headers={"X-Upstream": "unavailable", "Cache-Control": "no-store"})
    return Response(tile.body, media_type=tile.content_type, headers={**hips.HEADERS, "X-Hips-Host": tile.host, "X-Hips-Fetched": tile.fetched})

@app.get("/api/weather")
async def get_weather(lat: float, lon: float):
    if not (math.isfinite(lat) and math.isfinite(lon) and -90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0):
        _bad("lat must be in [-90, 90] and lon must be in [-180, 180]")
    return await weather.get_weather(lat, lon)

@app.get("/api/location")
async def get_location(request: Request):
    ip = weather.extract_client_ip(request.headers, request.client.host if request.client else None)
    return await weather.get_ip_location(ip)

@app.get("/api/system/{source_id}")
async def get_system(source_id: str):
    sid = "sun" if (s := source_id.strip()).lower() == "sun" else s
    if sid != "sun" and not (sid.isascii() and sid.isdigit() and len(sid) <= 19):
        _bad("source_id must be a Gaia source id (digits) or 'sun'")
    return _clean(await system3d.get_system(sid))

from . import movers_api  # noqa: E402
app.include_router(movers_api.router)

@app.api_route("/api/{rest:path}", methods=["GET"], include_in_schema=False)
async def api_404(rest: str): raise HTTPException(status_code=404, detail=f"unknown API endpoint /api/{rest}")

@app.get("/{path:path}", include_in_schema=False)
async def static(path: str):
    root = config.FRONTEND_DIR.resolve()
    try: target = (root / path).resolve(); target.relative_to(root)
    except (ValueError, OSError): raise HTTPException(status_code=404, detail="not found")
    if target.is_dir(): target = target / "index.html"
    if target.is_file(): return FileResponse(target, headers={"Cache-Control": "no-cache"})
    if path in ("", "index.html"):
        return JSONResponse({"detail": f"frontend not built yet ({root} has no index.html); the API is under /api/"}, status_code=404)
    raise HTTPException(status_code=404, detail="not found")
