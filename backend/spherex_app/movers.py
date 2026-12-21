"""Moving-object detection on resampled SPHEREx frames: SkyBoT known objects, track linking, blind search."""
from __future__ import annotations

import asyncio, collections, datetime as dt, json, logging, math, re, threading, time, uuid
from dataclasses import dataclass, field

import numpy as np
from scipy import ndimage
from scipy.spatial import cKDTree

from . import archive, cache, config, processing
from .archive import VISIT_GAP_DAYS
from .geometry import Grid, finite_float, mad_sigma, npix_for

log = logging.getLogger("spherex_app.movers")
SKYBOT_URL = "https://ssp.imcce.fr/webservices/skybot/api/conesearch.php"
SKYBOT_TTL_S, SEARCH_VERSION, LINK_VERSION, SKY_MAX_RATE_ARCSEC_H = 7 * 86400, "blind-1", "link-2", 150.0
_FRAME_CACHE, _FRAME_CACHE_MAX_BYTES = cache.TTLCache(300.0, maxsize=3), 800 * 1024 * 1024
_REFINE_OFFS = np.array([(a, b, c, d) for a in (-1, 0, 1) for b in (-1, 0, 1)
                         for c in (-1, 0, 1) for d in (-1, 0, 1)], float)
JOBS: dict[str, Job] = {}
_JOB_LIMIT = 40

@dataclass(frozen=True)
class Params:
    ra: float; dec: float; fov: float = 0.1; scale: float = config.NATIVE_SCALE_ARCSEC
    detectors: tuple[int, ...] = (1, 2, 3, 4, 5, 6)
    mjd_min: float | None = None; mjd_max: float | None = None
    max_frames: int = config.MAX_FRAMES_DEFAULT; per_visit: int | None = None
    @property
    def npix(self) -> int: return npix_for(self.fov, self.scale)
    def grid(self) -> Grid: return Grid(self.ra, self.dec, self.scale, self.npix)
    def key(self, *extra) -> str:
        return cache.key_hash(f"{self.ra:.6f}", f"{self.dec:.6f}", f"{self.fov:g}", f"{self.scale:g}",
                              ",".join(map(str, self.detectors)), self.mjd_min, self.mjd_max, self.max_frames, self.per_visit, *extra)

@dataclass
class LoadedFrame:
    id: str; detector: int; mjd: float; img: np.ndarray; psf_px: float

def _mid_mjd(f) -> float:
    return float(f.mjd) if not (end := getattr(f, "mjd_end", None)) else 0.5 * (float(f.mjd) + float(end))

def visit_groups(mjds, gap: float = VISIT_GAP_DAYS) -> list[list[int]]:
    groups: list[list[int]] = []
    for i in sorted(range(len(mjds)), key=lambda i: mjds[i]):
        if groups and mjds[i] - mjds[groups[-1][-1]] <= gap: groups[-1].append(i)
        else: groups.append([i])
    return groups

def px_rate_to_sky(vx: float, vy: float, scale: float) -> tuple[float, float]:
    return math.hypot(-vx, -vy) * scale, math.degrees(math.atan2(-vx, -vy)) % 360.0

async def select_frames_for(p: Params) -> list:
    return list(archive.select_frames(await archive.find_frames(p.ra, p.dec), set(p.detectors),
                                      p.mjd_min, p.mjd_max, p.max_frames, p.per_visit)[0])

def _resample_frame(f, data: bytes, grid: Grid) -> LoadedFrame:
    cut = processing.parse_cutout(data)
    img, fl = processing.resample(cut, grid)[:2]
    img = np.array(img, dtype=np.float32)
    img[(np.asarray(fl, dtype=np.uint32) & np.uint32(processing.bad_mask(cut.flag_bits))) != 0] = np.nan
    mjd = cut.header.get("MJD-AVG")
    psf = max(processing.effective_psf_px(cut.header.get("PSF_FWHM"), f.detector, grid.scale), 1.0)
    return LoadedFrame(f.id, f.detector, float(mjd) if mjd is not None else _mid_mjd(f), img, psf)

async def load_frames(p: Params, sel: list, progress=None, concurrency: int | None = None) -> list[LoadedFrame]:
    if (hit := _FRAME_CACHE.get(ck := (p.key(), tuple(f.id for f in sel)))) is not None: return hit
    grid, size = p.grid(), archive.cutout_size_deg(p.fov)
    sem, done = asyncio.Semaphore(concurrency or max(2, config.CPU_CONCURRENCY)), 0
    async def one(f):
        nonlocal done
        try:
            async with sem:
                data, _ = await archive.fetch_cutout(f.uri, p.ra, p.dec, size)
                return await asyncio.to_thread(_resample_frame, f, data, grid)
        except asyncio.CancelledError: raise
        except Exception as e: log.warning("movers: frame %s failed: %s", f.id, e); return None  # noqa: BLE001
        finally:
            done += 1
            if progress: progress(done, len(sel))
    out = sorted((r for r in await asyncio.gather(*(one(f) for f in sel)) if r is not None), key=lambda r: (r.mjd, r.detector))
    if sum(r.img.nbytes for r in out) <= _FRAME_CACHE_MAX_BYTES: _FRAME_CACHE.put(ck, out)
    return out

def _get_sources():
    try:
        from . import sources
        return sources
    except Exception as e: log.info("movers: sources module unavailable (%s)", e); return None  # noqa: BLE001

def _sexa(s: str, hours: bool) -> float:
    cleaned = s.replace(":", " ").replace("'", " ").replace('"', " ")
    vals = [abs(float(x)) for x in cleaned.split()] + [0.0, 0.0]
    v = (vals[0] + vals[1] / 60.0 + vals[2] / 3600.0) * (15.0 if hours else 1.0)
    return -v if s.strip().startswith("-") else v

def _num(d: dict, *keys):
    return next((x for k in keys if (x := finite_float(d.get(k))) is not None), None)

def _vec3(v) -> list[float] | None:
    if not isinstance(v, dict): return None
    vals = [finite_float(v.get(k)) for k in ("x", "y", "z")]
    return vals if all(x is not None for x in vals) else None  # type: ignore[return-value]

def parse_skybot(text: str) -> list[dict]:
    if not (text := (text or "").strip()): return []
    try: data = json.loads(text)
    except ValueError as e: raise ValueError(f"SkyBoT returned non-JSON: {text[:160]!r}") from e
    if isinstance(data, dict):
        if (err := data.get("error") or data.get("Error")): raise ValueError(f"SkyBoT error: {err}")
        flag = data.get("flag")
        if isinstance(flag, (int, float)) and not isinstance(flag, bool) and flag < 0:
            raise ValueError(f"SkyBoT error: {str(data.get('message') or f'flag {flag}').strip()[:200]}")
        data = data.get("data") or data.get("results") or []
    out = []
    for r in data:
        try: ra, dec = _sexa(str(r["RA (hms)"]), True), _sexa(str(r["DEC (dms)"]), False)
        except (KeyError, ValueError, IndexError): continue
        try: num = int(r["Num"]) if r.get("Num") not in (None, "") else None
        except (TypeError, ValueError): num = None
        out.append({"number": num, "name": str(r.get("Name", "")).strip(), "class": r.get("Class"),
                    "vmag": _num(r, "VMag (mag)", "V"), "ra": ra, "dec": dec,
                    "dra": _num(r, "dRA (arcsec/h)") or 0.0, "ddec": _num(r, "dDEC (arcsec/h)") or 0.0,
                    "err_arcsec": _num(r, "Err (arcsec)"), "dg_au": _num(r, "dg (ua)"), "dh_au": _num(r, "dh (ua)"),
                    "pos_au": _vec3(r.get("position (au)")), "vel_au_d": _vec3(r.get("velocity (au/d)")),
                    "ref_epoch_jd": _num(r, "ref_epoch")})
    return out

async def _skybot_fetch(ra: float, dec: float, radius: float, jd: float) -> str:
    return await archive.get_text(SKYBOT_URL, {"-ra": f"{ra:.5f}", "-dec": f"{dec:.5f}", "-rd": f"{radius:.4f}",
                                               "-ep": f"{jd:.4f}", "-mime": "json", "-output": "all", "-observer": "500"}, what="SkyBoT")

_SBIDENT_NUM_RE = re.compile(r"^(\d+)\s+(.+)$")
_COMET_PREFIX_RE = re.compile(r"^\d+[PDI](/|$)|^[CPDXI]/")

def _jd_to_iso_utc(jd: float) -> str:
    unix = (jd - 2440587.5) * 86400.0
    return dt.datetime.fromtimestamp(unix, tz=dt.timezone.utc).strftime("%Y-%m-%d_%H:%M:%S")

def _deg_to_hms_hyphen(ra_deg: float) -> str:
    h_tot = (ra_deg % 360.0) / 15.0
    h = int(h_tot); m_tot = (h_tot - h) * 60.0; m = int(m_tot); s = (m_tot - m) * 60.0
    return f"{h:02d}-{m:02d}-{s:04.1f}"

def _deg_to_dms_hyphen(dec_deg: float) -> str:
    sign = "-" if dec_deg < 0 else "+"
    a = abs(dec_deg); d = int(a); m_tot = (a - d) * 60.0; m = int(m_tot); s = (m_tot - m) * 60.0
    return f"{sign}{d:02d}-{m:02d}-{s:04.1f}"

def parse_sbident(text: str) -> list[dict]:
    if not (text := (text or "").strip()): return []
    try: data = json.loads(text)
    except ValueError as e: raise ValueError(f"JPL SBIdent returned non-JSON: {text[:160]!r}") from e
    if not isinstance(data, dict): raise ValueError("JPL SBIdent returned unexpected JSON")
    if (msg := data.get("message")) and str(data.get("code", "")).startswith(("4", "5")):
        raise ValueError(f"JPL SBIdent error: {msg}")
    fields = data.get("fields_second") or data.get("fields_first") or []
    rows = data.get("data_second_pass") if "data_second_pass" in data else (data.get("data_first_pass") or [])
    if not fields or not rows: return []
    idx = {f: i for i, f in enumerate(fields)}
    def col(row, *names):
        for n in names:
            if (j := idx.get(n)) is not None and j < len(row): return row[j]
        return None
    out = []
    for row in rows:
        raw_name = str(col(row, "Object name") or "").strip()
        ra_s, dec_s = col(row, "Astrometric RA (hh:mm:ss)"), col(row, "Astrometric Dec (dd mm'ss\")")
        if not raw_name or not ra_s or not dec_s: continue
        try: ra, dec = _sexa(str(ra_s), True), _sexa(str(dec_s), False)
        except (ValueError, IndexError): continue
        num, name = None, raw_name
        if not _COMET_PREFIX_RE.match(raw_name) and (m := _SBIDENT_NUM_RE.match(raw_name)):
            num, name = int(m.group(1)), m.group(2).strip()
        dra_deg_s = finite_float(col(row, "RA rate (deg/s)"))
        ddec_deg_s = finite_float(col(row, "Dec rate (deg/s)"))
        # deg/s -> arcsec/h (3600 arcsec/deg * 3600 s/h)
        dra = 0.0 if dra_deg_s is None else dra_deg_s * 12_960_000.0
        ddec = 0.0 if ddec_deg_s is None else ddec_deg_s * 12_960_000.0
        out.append({"number": num, "name": name, "class": "Comet" if _COMET_PREFIX_RE.match(raw_name) else None,
                    "vmag": finite_float(col(row, "Visual magnitude (V)")), "ra": ra % 360.0, "dec": dec,
                    "dra": dra, "ddec": ddec, "err_arcsec": None, "dg_au": None, "dh_au": None,
                    "pos_au": None, "vel_au_d": None, "ref_epoch_jd": None})
    return out

async def _sbident_fetch(ra: float, dec: float, radius: float, jd: float) -> str:
    hw = f"{min(max(radius, 0.01), 5.0):.4f}"
    return await archive.get_text(
        config.JPL_SBIDENT_URL,
        {"mpc-code": "500", "obs-time": _jd_to_iso_utc(jd),
         "fov-ra-center": _deg_to_hms_hyphen(ra), "fov-dec-center": _deg_to_dms_hyphen(dec),
         "fov-ra-hwidth": hw, "fov-dec-hwidth": hw, "vmag-lim": "23",
         "two-pass": "true", "suppress-first-pass": "true", "req-elem": "false"},
        what="JPL SBIdent", timeout=config.JPL_SBIDENT_TIMEOUT_S, attempts=1)

async def sbident_cone(ra: float, dec: float, radius: float, jd: float) -> list[dict]:
    key = cache.key_hash("sbident-1", f"{ra:.4f}", f"{dec:.4f}", f"{radius:.3f}", f"{jd:.3f}")
    if (hit := cache.get_json("sbident", key, ttl=SKYBOT_TTL_S)) is not None: return hit
    objs = parse_sbident(await _sbident_fetch(ra, dec, radius, jd))
    cache.put_json("sbident", key, objs)
    return objs

async def skybot_cone(ra: float, dec: float, radius: float, jd: float) -> list[dict]:
    key = cache.key_hash("skybot-4", f"{ra:.4f}", f"{dec:.4f}", f"{radius:.3f}", f"{jd:.3f}")
    if (hit := cache.get_json("skybot", key, ttl=SKYBOT_TTL_S)) is not None: return hit
    objs = parse_skybot(await _skybot_fetch(ra, dec, radius, jd))
    cache.put_json("skybot", key, objs)
    return objs

async def known_cone_with_fallback(ra: float, dec: float, radius: float, jd: float) -> tuple[list[dict], str]:
    try:
        return await skybot_cone(ra, dec, radius, jd), "skybot"
    except Exception as e:  # noqa: BLE001
        log.warning("movers: SkyBoT failed (%s); falling back to JPL SBIdent", e)
        try:
            return await sbident_cone(ra, dec, radius, jd), "jpl-sbident"
        except Exception as e2:  # noqa: BLE001
            raise archive.UpstreamError(f"{e}; fallback {e2}") from e2

def epoch_chunks(mjds: list[float], max_span: float = 2.0) -> list[list[int]]:
    chunks: list[list[int]] = []
    for g in visit_groups(mjds):
        cur: list[int] = []
        for i in g:
            if cur and mjds[i] - mjds[cur[0]] > max_span: chunks.append(cur); cur = []
            cur.append(i)
        if cur: chunks.append(cur)
    return chunks

def predict_radec(obj: dict, epoch_mjd: float, mjd: float) -> tuple[float, float]:
    dt_h, cosd = (mjd - epoch_mjd) * 24.0, max(math.cos(math.radians(obj["dec"])), 1e-6)
    return (obj["ra"] + obj["dra"] * dt_h / 3600.0 / cosd) % 360.0, obj["dec"] + obj["ddec"] * dt_h / 3600.0

def predict_positions(obj: dict, epoch_mjd: float, frames: list[tuple[str, float]], grid: Grid, margin: float = 2.0) -> list[dict]:
    lo, hi, out = -margin, grid.npix - 1 + margin, []
    for fid, mjd in frames:
        x, y = (float(v) for v in grid.sky_to_pix(*predict_radec(obj, epoch_mjd, mjd)))
        if lo <= x <= hi and lo <= y <= hi:
            out.append({"frame_id": fid, "mjd": round(mjd, 7), "x": round(x, 3), "y": round(y, 3)})
    return out

def _stamp(img: np.ndarray, x: float, y: float, half: int) -> np.ndarray:
    h, w = img.shape
    x0, x1 = max(int(math.floor(x - half)) - 1, 0), min(int(math.ceil(x + half)) + 2, w)
    y0, y1 = max(int(math.floor(y - half)) - 1, 0), min(int(math.ceil(y + half)) + 2, h)
    ax = np.arange(-half, half + 1, dtype=float)
    if x0 >= x1 or y0 >= y1: return np.full((ax.size, ax.size), np.nan)
    sub = img[y0:y1, x0:x1]; valid = np.isfinite(sub)
    coords = np.array(np.meshgrid(y - y0 + ax, x - x0 + ax, indexing="ij"))
    num = ndimage.map_coordinates(np.where(valid, sub, 0.0).astype(np.float64), coords, order=1, mode="constant", cval=0.0)
    den = ndimage.map_coordinates(valid.astype(np.float64), coords, order=1, mode="constant", cval=0.0)
    return np.where(den > 0.6, num / np.where(den > 0.6, den, 1.0), np.nan)

def measure_stack(stack: np.ndarray, r_ap: float) -> tuple[float | None, int]:
    n, c = stack.shape[0], (stack.shape[0] - 1) / 2.0
    yy, xx = np.mgrid[:n, :n]; rr = np.hypot(xx - c, yy - c)
    ap, ring = rr <= r_ap, (rr > 2 * r_ap + 1) & np.isfinite(stack)
    if ring.sum() < 10 or np.isfinite(stack[ap]).sum() < 0.7 * ap.sum(): return None, 0
    resid, area = np.where(np.isfinite(stack), stack - float(np.median(stack[ring])), np.nan), int(ap.sum())
    sig = float(np.nansum(resid[ap])) * area / max(int(np.isfinite(resid[ap]).sum()), 1)
    sums, step, lo = [], max(int(round(2 * r_ap)), 2), int(math.ceil(r_ap))
    for cy in range(lo, n - lo, step):
        for cx in range(lo, n - lo, step):
            if math.hypot(cx - c, cy - c) >= 2 * r_ap + 1:
                vals = resid[np.hypot(xx - cx, yy - cy) <= r_ap]
                if (nf := int(np.isfinite(vals).sum())) >= 0.7 * area:
                    sums.append(float(np.nansum(vals)) * area / nf)
    sd = (max(mad_sigma(s := np.asarray(sums)), float(np.std(s)) * 0.5) if len(sums) >= 6
          else mad_sigma(stack[ring]) * math.sqrt(area))
    return (None, len(sums)) if not sd or not math.isfinite(sd) else (sig / sd, len(sums))

def stack_along_path(frames: dict[str, LoadedFrame], positions: list[dict], detect_snr: float = 3.5) -> dict:
    half = 14; yy, xx = np.mgrid[:2 * half + 1, :2 * half + 1]; rr = np.hypot(xx - half, yy - half)
    stamps, psfs = [], []
    for pos in positions:
        f = frames.get(pos["frame_id"])
        if f is None or not (0 <= pos["x"] <= f.img.shape[0] - 1 and 0 <= pos["y"] <= f.img.shape[0] - 1): continue
        s = _stamp(f.img, pos["x"], pos["y"], half)
        ring = (rr > 6) & np.isfinite(s)
        if ring.sum() >= 20 and np.isfinite(s).mean() >= 0.7:
            stamps.append(s - np.median(s[ring])); psfs.append(f.psf_px)
    if not stamps: return {"snr": None, "detected": False, "n_frames": 0}
    stack = np.nanmedian(np.array(stamps), axis=0) if len(stamps) > 1 else stamps[0]
    snr, _ = measure_stack(stack, max(0.75 * float(np.median(psfs)), 1.5))
    return {"snr": None if snr is None else round(float(snr), 2), "detected": bool(snr is not None and snr >= detect_snr), "n_frames": len(stamps)}

def build_known(chunk_results: list[tuple[float, list[dict]]], chunk_frames: list[list[tuple[str, float]]], grid: Grid) -> list[dict]:
    objs: dict[tuple, dict] = {}
    for (epoch, rows), frames in zip(chunk_results, chunk_frames):
        for r in rows:
            if (positions := predict_positions(r, epoch, frames, grid)):
                objs.setdefault((r["number"], r["name"]),
                                {**{k: r[k] for k in ("name", "number", "class", "vmag", "dra", "ddec", "err_arcsec")}, "positions": []}
                                )["positions"].extend(positions)
    for o in objs.values():
        o["positions"].sort(key=lambda q: q["mjd"])
        o["rate_arcsec_h"] = round(math.hypot(o["dra"], o["ddec"]), 4)
        o["pa_deg"] = round(math.degrees(math.atan2(o["dra"], o["ddec"])) % 360.0, 3)
    return sorted(objs.values(), key=lambda o: (o["vmag"] is None, o["vmag"] or 0.0))

async def known_objects(p: Params, sel: list, loader=None, max_objects: int = 150) -> dict:
    base = {"source": "skybot", "observer": "geocentre (500)"}
    if not sel: return {"objects": [], **base}
    fr = [(f.id, _mid_mjd(f)) for f in sel]
    chunks, half_diag, sem, errors, used_sources = epoch_chunks([m for _, m in fr]), p.fov * math.sqrt(2.0) / 2.0, asyncio.Semaphore(3), [], set()
    async def query(idx: list[int]):
        mjds = [fr[i][1] for i in idx]; epoch = 0.5 * (min(mjds) + max(mjds))
        margin = min(max(80.0 * 0.5 * (max(mjds) - min(mjds)) * 24.0 / 3600.0, 0.02), 0.6)
        try:
            async with sem:
                rows, src = await known_cone_with_fallback(p.ra, p.dec, half_diag + margin, epoch + 2400000.5)
                used_sources.add(src)
                return epoch, rows
        except Exception as e: errors.append(str(e)[:200]); return None  # noqa: BLE001
    ok = [(c, r) for c, r in zip(chunks, await asyncio.gather(*(query(c) for c in chunks))) if r is not None]
    if not ok: return {"objects": [], **base, "error": errors[0] if errors else "no response"}
    if used_sources == {"jpl-sbident"}: base["source"] = "jpl-sbident"
    elif len(used_sources) > 1: base["source"] = "+".join(sorted(used_sources))
    objects = build_known([r for _, r in ok], [[fr[i] for i in c] for c, _ in ok], p.grid())
    truncated, objects, frames, stack_error = len(objects) > max_objects, objects[:max_objects], {}, None
    if objects:
        try:
            frames = {f.id: f for f in await (loader or load_frames)(p, sel)}
            for o in objects:
                for q in o["positions"]:
                    if q["frame_id"] in frames: q["mjd"] = round(frames[q["frame_id"]].mjd, 7)
        except Exception as e: stack_error = str(e)[:200]; log.warning("movers: frames unavailable for stacking: %s", e)  # noqa: BLE001
    empty = {"snr": None, "detected": False, "n_frames": 0}
    await asyncio.to_thread(lambda: [o.__setitem__("stack", stack_along_path(frames, o["positions"]) if frames else dict(empty)) for o in objects])
    keys = ("name", "number", "class", "vmag", "rate_arcsec_h", "pa_deg", "err_arcsec", "positions", "stack")
    res = {"objects": [{k: o[k] for k in keys} for o in objects], **base}
    if truncated: res["note"] = f"showing the {max_objects} brightest objects"
    if errors: res["warning"] = f"{len(errors)} known-object epoch(s) failed: {errors[0]}"
    if stack_error: res["stack_error"] = stack_error
    return res

@dataclass
class Det:
    frame: int; fid: str; t: float; x: float; y: float; flux: float; snr: float; cat: bool = False

def fit_frames_sources(p: Params, frames: list[LoadedFrame]) -> list[list[dict]]:
    if (mod := _get_sources()) is None: raise RuntimeError("source fitting (sources.py) is not available")
    out = []
    for lf in frames:
        key = cache.key_hash(LINK_VERSION, lf.id, f"{p.ra:.6f}", f"{p.dec:.6f}", f"{p.scale:g}", p.npix, f"{lf.psf_px:.3f}")
        if (hit := cache.get_json("movers_fit", key)) is None:
            fm = mod.fit_frame(lf.img, ~np.isfinite(lf.img), lf.psf_px, None)
            hit = [{"x": float(s["x"]), "y": float(s["y"]), "flux": float(s.get("flux") or 0.0), "snr": float(s.get("snr") or 0.0),
                    "cat": bool(s.get("cat")), "saturated": bool(s.get("saturated")), "kind": s.get("kind", "point")} for s in fm.sources]
            cache.put_json("movers_fit", key, hit)
        out.append(hit)
    return out

def detections_from_fits(frames: list[LoadedFrame], fits: list[list[dict]], min_snr: float = 4.0) -> list[Det]:
    return [Det(i, lf.id, lf.mjd, s["x"], s["y"], s["flux"], s["snr"], bool(s["cat"]))
            for i, (lf, srcs) in enumerate(zip(frames, fits)) for s in srcs
            if s["snr"] >= min_snr and not s.get("saturated") and math.isfinite(s["x"]) and math.isfinite(s["y"])]

def persistent_static(dets: list[Det], det_of_frame: dict[int, int], tol: float = 0.8, min_frac: float = 0.2, min_frames: int = 3) -> np.ndarray:
    flag, nfr, by_det = np.zeros(len(dets), bool), collections.Counter(det_of_frame.values()), {}
    for i, d in enumerate(dets): by_det.setdefault(det_of_frame.get(d.frame, 0), []).append(i)
    for dv, idx in by_det.items():
        xy, need = np.array([[dets[i].x, dets[i].y] for i in idx]), max(min_frames, int(math.ceil(min_frac * nfr.get(dv, 1))))
        for k, nb in enumerate(cKDTree(xy).query_ball_point(xy, tol)):
            flag[idx[k]] = len({dets[idx[j]].frame for j in nb} - {dets[idx[k]].frame}) >= need
    return flag

def unmatched_detections(dets: list[Det], visit_of_frame: dict[int, int], static_tol: float = 1.0, det_of_frame: dict[int, int] | None = None) -> list[Det]:
    if not dets: return []
    static = persistent_static(dets, det_of_frame) if det_of_frame else np.zeros(len(dets), bool)
    xy, nfv, out = np.array([[d.x, d.y] for d in dets]), collections.Counter(visit_of_frame.values()), []
    for i, nb in enumerate(cKDTree(xy).query_ball_point(xy, static_tol)):
        d = dets[i]
        if d.cat or static[i]: continue
        v, others = visit_of_frame[d.frame], {dets[j].frame for j in nb if dets[j].frame != d.frame}
        if sum(visit_of_frame[f] == v for f in others) < (2 if nfv[v] > 3 else 1) and len(others) < 3: out.append(d)
    return out

def _lsq_track(t: np.ndarray, x: np.ndarray, y: np.ndarray):
    tm = t.mean(); A = np.stack([np.ones_like(t), t - tm], axis=1)
    cx, cy = np.linalg.lstsq(A, x, rcond=None)[0], np.linalg.lstsq(A, y, rcond=None)[0]
    return tm, cx, cy, float(np.sqrt(np.mean((x - A @ cx) ** 2 + (y - A @ cy) ** 2)))

def _best_per_frame(fr: np.ndarray, dist: np.ndarray, mask: np.ndarray) -> np.ndarray:
    members: dict[int, int] = {}
    for j in np.nonzero(mask)[0]:
        f = int(fr[j])
        if f not in members or dist[j] < dist[members[f]]: members[f] = int(j)
    return np.array(sorted(members.values()))

def link_visit(dets: list[Det], scale: float, tol: float = 1.0, min_n: int = 3, max_rate: float = SKY_MAX_RATE_ARCSEC_H,
               min_shift_px: float = 2.0, max_dets: int = 1200, max_false: float = 0.5) -> list[dict]:
    if len(dets) < min_n: return []
    if len(dets) > max_dets: dets = sorted(dets, key=lambda d: -d.snr)[:max_dets]
    dets = sorted(dets, key=lambda d: d.t)
    t, xy, fr = np.array([d.t for d in dets]) * 24.0, np.array([[d.x, d.y] for d in dets]), np.array([d.frame for d in dets])
    N, span = len(dets), float(t.max() - t.min())
    if span <= 0: return []
    vmax, vmin, min_dt, tracks = max_rate / scale, min_shift_px / span, 20.0 / 3600.0, {}
    for a in range(N):
        dt = t - t[a]
        if (b := np.nonzero((dt > min_dt) & (fr != fr[a]))[0]).size == 0: continue
        v = (xy[b] - xy[a]) / dt[b, None]; sp = np.hypot(v[:, 0], v[:, 1])
        if not (ok := (sp <= vmax) & (sp >= vmin)).any(): continue
        pred = xy[a][None, None, :] + v[ok, None, :] * dt[None, :, None]
        dist = np.hypot(pred[..., 0] - xy[None, :, 0], pred[..., 1] - xy[None, :, 1])
        close = dist <= tol; close[:, a] = True
        for k in np.nonzero(close.sum(axis=1) >= min_n)[0]:
            if len(set(fr[close[k]])) < min_n: continue
            idx = _best_per_frame(fr, dist[k], close[k])
            for _ in range(2):
                if len(idx) < min_n: break
                tm, cx, cy, _ = _lsq_track(t[idx], xy[idx, 0], xy[idx, 1])
                d2 = np.hypot(cx[0] + cx[1] * (t - tm) - xy[:, 0], cy[0] + cy[1] * (t - tm) - xy[:, 1])
                idx = _best_per_frame(fr, d2, d2 <= tol)
            if len(idx) >= min_n and (rms := _lsq_track(t[idx], xy[idx, 0], xy[idx, 1])[3]) <= tol:
                tracks.setdefault(tuple(idx.tolist()), {"idx": idx, "rms": rms})
    chosen, used, nfr_v = [], set(), len(set(fr.tolist()))
    p_hit = min(1.0, (N / max(nfr_v, 1)) / max(float(np.ptp(xy[:, 0]) * np.ptp(xy[:, 1])), 100.0) * math.pi * tol ** 2)
    m = max(nfr_v - 2, 0)
    false_expect = lambda n: 0.25 * N * N * sum(math.comb(m, k) * p_hit ** k * (1 - p_hit) ** (m - k) for k in range(max(n - 2, 0), m + 1))
    for tr in sorted(tracks.values(), key=lambda q: (-len(q["idx"]), q["rms"])):
        if len(idx := np.array([j for j in tr["idx"] if j not in used])) < min_n: continue
        _, cx, cy, rms = _lsq_track(t[idx], xy[idx, 0], xy[idx, 1])
        if rms > tol or math.hypot(cx[1], cy[1]) * span < min_shift_px * 0.5 or false_expect(len(idx)) > max_false: continue
        used.update(int(j) for j in idx)
        rate, pa = px_rate_to_sky(float(cx[1]), float(cy[1]), scale)
        msnr = float(np.mean([dets[j].snr for j in idx]))
        conf = (1 - math.exp(-(len(idx) - 2) / 2.0)) * (1 - 0.5 * min(rms / tol, 1.0)) * (msnr / (msnr + 3.0))
        chosen.append({"rate_arcsec_h": round(rate, 3), "pa_deg": round(pa, 2), "confidence": round(min(max(conf, 0.0), 1.0), 3),
                       "rms_px": round(rms, 3), "n": len(idx),
                       "positions": [{"frame_id": dets[j].fid, "mjd": round(dets[j].t, 7), "x": round(dets[j].x, 3),
                                      "y": round(dets[j].y, 3), "flux": round(dets[j].flux, 5)} for j in idx]})
    return chosen

def link_movers(frames: list[LoadedFrame], fits: list[list[dict]], scale: float, tol: float = 1.0) -> list[dict]:
    groups = visit_groups([f.mjd for f in frames])
    visit_of = {i: v for v, g in enumerate(groups) for i in g}
    dets = unmatched_detections(detections_from_fits(frames, fits), visit_of, det_of_frame={i: f.detector for i, f in enumerate(frames)})
    out = sorted((m for v, g in enumerate(groups)
                  for m in link_visit([d for d in dets if visit_of[d.frame] == v], scale, tol, min_n=4 if len(g) >= 6 else 3)),
                 key=lambda m: -m["confidence"])
    for i, m in enumerate(out, 1): m["id"] = f"M{i}"
    return out

async def linked_movers(p: Params, sel: list, loader=None) -> dict:
    if not (frames := await (loader or load_frames)(p, sel)): return {"movers": [], "n_frames": 0}
    return {"movers": await asyncio.to_thread(lambda: link_movers(frames, fit_frames_sources(p, frames), p.scale)), "n_frames": len(frames)}

@dataclass
class SearchCfg:
    max_rate_arcsec_h: float = SKY_MAX_RATE_ARCSEC_H; min_snr: float = 5.5; max_trials: int = 25000
    vel_step_frac: float = 0.7; min_frames: int = 3; min_shift_px: float = 1.5
    time_limit_s: float = 240.0; use_fit: bool = True
    def tag(self) -> str:
        return cache.key_hash(SEARCH_VERSION, self.max_rate_arcsec_h, self.min_snr, self.max_trials,
                              self.vel_step_frac, self.min_shift_px, self.use_fit)

def _smooth_background(img: np.ndarray, valid: np.ndarray, sigma: float = 10.0) -> np.ndarray:
    med = float(np.median(img[valid])) if valid.any() else 0.0
    r = np.where(valid, img - med, 0.0)
    sd, w = (mad_sigma(r[valid]) if valid.any() else 1.0) or 1.0, valid.astype(np.float32)
    return (med + ndimage.gaussian_filter(np.clip(r, -3 * sd, 3 * sd) * w, sigma, mode="nearest")
            / np.maximum(ndimage.gaussian_filter(w, sigma, mode="nearest"), 1e-3)).astype(np.float32)

def prepare_snr_image(img: np.ndarray, psf_px: float, leftover: np.ndarray | None = None) -> np.ndarray:
    valid = np.isfinite(img)
    if not valid.any(): return np.zeros(img.shape, np.float32)
    d = (np.where(np.isfinite(leftover), leftover, 0.0).astype(np.float32) if leftover is not None
         else np.where(valid, img - _smooth_background(img, valid), 0.0).astype(np.float32))
    if leftover is not None: d -= float(np.median(d[valid]))
    d[~valid] = 0.0; sp = max(psf_px / 2.3548, 0.5)
    m, w = ndimage.gaussian_filter(d, sp, mode="constant"), ndimage.gaussian_filter(valid.astype(np.float32), sp, mode="constant")
    ok = valid & (w > 0.5); m = np.where(w > 0.5, m / np.maximum(w, 1e-3), 0.0); vals = m[ok]
    if not (sd := mad_sigma(vals)) or not math.isfinite(sd): return np.zeros(img.shape, np.float32)
    s = ((m - float(np.median(vals))) / sd).astype(np.float32); s[~ok] = 0.0
    mask = ndimage.binary_dilation(s > 4.5, iterations=2)
    if (bright := s > 15.0).any(): mask |= ndimage.binary_dilation(bright, iterations=5)
    s[mask] = 0.0
    return s

def plan_velocities(ts_h: np.ndarray, scale: float, cfg: SearchCfg):
    if (span := float(ts_h.max() - ts_h.min())) <= 0:
        return np.zeros(0), np.zeros(0), {"limited": False, "step": 0.0, "vmax": 0.0}
    step, vmax, limited = cfg.vel_step_frac / (span / 2.0), cfg.max_rate_arcsec_h / scale, False
    if math.pi * (vmax / step) ** 2 > cfg.max_trials: vmax, limited = step * math.sqrt(cfg.max_trials / math.pi), True
    k = int(math.ceil(vmax / step))
    vx, vy = (a.ravel() for a in np.meshgrid(step * np.arange(-k, k + 1), step * np.arange(-k, k + 1)))
    r = np.hypot(vx, vy); keep = (r <= vmax) & (r >= cfg.min_shift_px / span)
    vx, vy, r = vx[keep], vy[keep], r[keep]; o = np.argsort(r, kind="stable")
    return vx[o], vy[o], {"limited": limited, "step": step, "vmax": vmax}

def _slices(s: int, n: int):
    return None if abs(s) >= n else ((slice(0, n - s), slice(s, n)) if s >= 0 else (slice(-s, n), slice(0, n + s)))

def _stack_trial(S: np.ndarray, sx: np.ndarray, sy: np.ndarray, acc: np.ndarray) -> np.ndarray:
    acc.fill(0.0); h, w = acc.shape
    for i in range(S.shape[0]):
        if (ys := _slices(int(sy[i]), h)) is not None and (xs := _slices(int(sx[i]), w)) is not None:
            acc[ys[0], xs[0]] += S[i][ys[1], xs[1]]
    return acc

def _bilinear(S: np.ndarray, x: np.ndarray, y: np.ndarray) -> np.ndarray:
    n, h, w = S.shape; x0, y0 = np.floor(x).astype(int), np.floor(y).astype(int)
    fx, fy, idx, out = x - x0, y - y0, np.broadcast_to(np.arange(n), x.shape), np.zeros(x.shape, np.float64)
    for dy, wy in ((0, 1 - fy), (1, fy)):
        for dx, wx in ((0, 1 - fx), (1, fx)):
            xi, yi = x0 + dx, y0 + dy
            ok = (xi >= 0) & (xi < w) & (yi >= 0) & (yi < h)
            out += np.where(ok, S[idx, np.clip(yi, 0, h - 1), np.clip(xi, 0, w - 1)], 0.0) * wy * wx
    return out

def _refine(S: np.ndarray, tt: np.ndarray, x0, y0, vx, vy, vstep):
    best, bs, scale = np.array([x0, y0, vx, vy], float), -np.inf, 0.5
    for _ in range(5):
        for _ in range(8):
            P = best[None, :] + _REFINE_OFFS * np.array([scale, scale, scale * vstep, scale * vstep])
            tot = _bilinear(S, P[:, 0:1] + P[:, 2:3] * tt[None, :], P[:, 1:2] + P[:, 3:4] * tt[None, :]).sum(axis=1)
            k = int(np.argmax(tot))
            if tot[k] <= bs + 1e-9 or np.all(_REFINE_OFFS[k] == 0): bs = max(bs, tot[k]); break
            bs, best = float(tot[k]), P[k]
        scale *= 0.5
    return (*best, bs)

def _merge(cands: list[dict], raw: list[dict], t_lo: float, t_hi: float, tol: float = 2.0, cap: int = 300) -> None:
    tdist = lambda a, b: max(math.hypot((a["x0"] + a["vx"] * t) - (b["x0"] + b["vx"] * t),
                                        (a["y0"] + a["vy"] * t) - (b["y0"] + b["vy"] * t)) for t in (t_lo, t_hi))
    for r in sorted(raw, key=lambda c: -c["snr"]):
        for c in cands:
            if tdist(r, c) <= tol:
                if r["snr"] > c["snr"]: c.update({k: r[k] for k in ("x0", "y0", "vx", "vy", "snr")})
                break
        else: cands.append(dict(r))
    if len(cands) > cap: cands.sort(key=lambda c: -c["snr"]); del cands[cap:]

def _cand_out(c: dict, fids, mjds, tt, h: int, w: int, scale: float, thr: float) -> dict:
    xs, ys = c["x0"] + c["vx"] * tt, c["y0"] + c["vy"] * tt
    rate, pa = px_rate_to_sky(c["vx"], c["vy"], scale)
    return {"rate_arcsec_h": round(rate, 2), "pa_deg": round(pa, 2), "snr": round(float(c["snr"]), 2),
            "confidence": round(1.0 / (1.0 + math.exp(-(c["snr"] - (thr + 1.0)) / 1.2)), 3),
            "positions": [{"frame_id": fids[i], "mjd": round(mjds[i], 7), "x": round(float(xs[i]), 3), "y": round(float(ys[i]), 3)}
                          for i in range(len(fids)) if 0 <= xs[i] <= w - 1 and 0 <= ys[i] <= h - 1]}

def search_visit(S: np.ndarray, ts_h: np.ndarray, fids: list[str], mjds: list[float], scale: float, cfg: SearchCfg,
                 plan, psf_px: float, emit=None, cancel=None, deadline: float | None = None, progress=None) -> tuple[list[dict], dict]:
    from scipy.stats import norm
    _n, h, w = S.shape; vx, vy, pinfo = plan; tt = ts_h - 0.5 * (ts_h.min() + ts_h.max())
    t_lo, t_hi, acc = float(tt.min()), float(tt.max()), np.empty((h, w), np.float32)
    nz = math.sqrt(max(sum((mad_sigma(nzp) ** 2 if (nzp := img[img != 0]).size > 20 else 1.0) for img in S), 1e-6))
    n_ind = max(h * w / (2 * math.pi * max(psf_px / 2.3548, 0.5) ** 2), 1.0)
    thr = max(cfg.min_snr, float(norm.isf(min(1.0 / (n_ind * max(len(vx), 1)), 0.5))) + 0.3)
    cut, cands, raw, pend = thr * nz, [], [], 0
    info = {"threshold": round(thr, 2), "noise": nz, "trials": len(vx), "limited": pinfo["limited"],
            "vmax_arcsec_h": round(pinfo["vmax"] * scale, 1), "completed": True}
    def flush():
        if raw:
            _merge(cands, raw, t_lo, t_hi); raw.clear()
            if emit: emit([_cand_out(c, fids, mjds, tt, h, w, scale, thr) for c in cands])
    for k in range(len(vx)):
        if (cancel is not None and cancel.is_set()) or (deadline is not None and (k & 15) == 0 and time.monotonic() > deadline):
            info["completed"] = False; break
        _stack_trial(S, np.rint(vx[k] * tt), np.rint(vy[k] * tt), acc)
        if float(acc.max()) > cut:
            ys, xs = np.nonzero(acc > cut)
            if len(ys) > 8: top = np.argpartition(acc[ys, xs], -8)[-8:]; ys, xs = ys[top], xs[top]
            raw.extend({"x0": float(x), "y0": float(y), "vx": float(vx[k]), "vy": float(vy[k]), "snr": float(acc[y, x] / nz)} for y, x in zip(ys, xs))
            if len(raw) >= 64: flush()
        pend += 1
        if progress is not None and pend >= 64: progress(pend); pend = 0
    flush()
    if progress is not None and pend: progress(pend)
    refined = []
    for c in sorted(cands, key=lambda c: -c["snr"])[:40]:
        if cancel is not None and cancel.is_set(): break
        x0, y0, rvx, rvy, tot = _refine(S, tt, c["x0"], c["y0"], c["vx"], c["vy"], pinfo["step"])
        xs_, ys_ = x0 + rvx * tt, y0 + rvy * tt
        inside = (xs_ >= 0) & (xs_ <= w - 1) & (ys_ >= 0) & (ys_ <= h - 1)
        if tot / nz >= thr and inside.mean() >= 0.6 and inside.sum() >= cfg.min_frames:
            refined.append({"x0": x0, "y0": y0, "vx": rvx, "vy": rvy, "snr": tot / nz})
    final: list[dict] = []
    _merge(final, refined, t_lo, t_hi, tol=1.5)
    return [_cand_out(c, fids, mjds, tt, h, w, scale, thr) for c in sorted(final, key=lambda c: -c["snr"])], info

@dataclass
class Job:
    id: str; key: str; state: str = "running"; progress: float = 0.0; tried: int = 0; total: int = 0
    candidates: list = field(default_factory=list); error: str | None = None
    warnings: list = field(default_factory=list); cached: bool = False; phase: str = "loading"
    cancel: threading.Event = field(default_factory=threading.Event); task: asyncio.Task | None = None
    created: float = field(default_factory=time.time)
    def status(self) -> dict:
        return {"state": self.state, "progress": round(self.progress, 4), "tried": self.tried, "total": self.total,
                "candidates": list(self.candidates), "phase": self.phase,
                **({"error": self.error} if self.error else {}), **({"warnings": list(self.warnings)} if self.warnings else {})}

def _renumber(cands: list[dict]) -> list[dict]:
    return [{"id": f"C{i}", **{k: v for k, v in c.items() if k != "id"}} for i, c in enumerate(sorted(cands, key=lambda c: -c["snr"]), 1)]

def run_search(frames: list[LoadedFrame], p: Params, cfg: SearchCfg, job: Job) -> None:
    all_groups = visit_groups([f.mjd for f in frames])
    groups = [g for g in all_groups if len(g) >= cfg.min_frames]
    plans = [plan_velocities(np.array([frames[i].mjd for i in g]) * 24.0, p.scale, cfg) for g in groups]
    job.total = int(sum(len(pl[0]) for pl in plans))
    if len(groups) < len(all_groups): job.warnings.append(f"visits with fewer than {cfg.min_frames} frames were skipped")
    job.warnings.extend(f"max rate limited to {pl[2]['vmax'] * p.scale:.0f} arcsec/h (trial cap {cfg.max_trials})" for pl in plans if pl[2]["limited"])
    job.phase, deadline = "searching", time.monotonic() + cfg.time_limit_s
    sources_mod, finished, lock = (_get_sources() if cfg.use_fit else None), [], threading.Lock()
    def bump(k: int):
        with lock: job.tried += k; job.progress = 0.1 + 0.9 * job.tried / max(job.total, 1)
    for g, plan in zip(groups, plans):
        if job.cancel.is_set(): break
        fr = [frames[i] for i in g]; S = np.empty((len(fr), *fr[0].img.shape), np.float32)
        for i, lf in enumerate(fr):
            left = None
            if sources_mod is not None:
                try: left = np.asarray(sources_mod.fit_frame(lf.img, ~np.isfinite(lf.img), lf.psf_px, None).leftover, np.float32)
                except Exception as e: log.info("movers: fit_frame failed (%s); using a smooth background", e); sources_mod = None  # noqa: BLE001
            S[i] = prepare_snr_image(lf.img, lf.psf_px, left)
        base = list(finished)
        cands, info = search_visit(
            S, np.array([f.mjd for f in fr]) * 24.0, [f.id for f in fr], [f.mjd for f in fr],
            p.scale, cfg, plan, float(np.median([f.psf_px for f in fr])),
            emit=lambda prov, base=base: setattr(job, "candidates", _renumber(base + [c for c in prov if c["snr"] >= cfg.min_snr])),
            cancel=job.cancel, deadline=deadline, progress=bump)
        finished.extend(cands); job.candidates = _renumber(finished)
        if not info["completed"]:
            if not job.cancel.is_set(): job.warnings.append("time limit reached; search incomplete")
            break
    job.candidates = _renumber(finished)

def _prune_jobs() -> None:
    if len(JOBS) > _JOB_LIMIT:
        for jid in sorted((j for j in JOBS if JOBS[j].state != "running"), key=lambda j: JOBS[j].created)[:len(JOBS) - _JOB_LIMIT]:
            JOBS.pop(jid, None)

async def start_search(p: Params, cfg: SearchCfg | None = None, loader=None, selector=None) -> tuple[Job, bool]:
    cfg = cfg or SearchCfg(); key = p.key("movers-search", cfg.tag())
    if (hit := cache.get_json("movers_search", key)) is not None:
        job = Job(uuid.uuid4().hex[:12], key, "done", 1.0, hit.get("tried", 0), hit.get("total", 0),
                  hit.get("candidates", []), None, hit.get("warnings", []), True, "done")
        JOBS[job.id] = job; _prune_jobs(); return job, True
    if (cur := next((j for j in JOBS.values() if j.key == key and j.state == "running"), None)) is not None:
        return cur, False
    job = Job(uuid.uuid4().hex[:12], key); JOBS[job.id] = job; _prune_jobs()
    job.task = asyncio.create_task(_run_job(job, p, cfg, loader or load_frames, selector or select_frames_for))
    return job, False

async def _run_job(job: Job, p: Params, cfg: SearchCfg, loader, selector) -> None:
    try:
        if not (sel := await selector(p)): raise RuntimeError("no SPHEREx frames for this field")
        if not (frames := await loader(p, sel, lambda done, total: setattr(job, "progress", 0.1 * done / max(total, 1)))):
            raise RuntimeError("no frame could be loaded")
        await asyncio.to_thread(run_search, frames, p, cfg, job)
        if job.cancel.is_set(): job.state = "cancelled"; return
        job.state, job.progress, job.phase = "done", 1.0, "done"
        if not any("incomplete" in w for w in job.warnings):
            cache.put_json("movers_search", job.key, {"candidates": job.candidates, "tried": job.tried, "total": job.total, "warnings": job.warnings})
    except asyncio.CancelledError: job.state = "cancelled"; raise
    except Exception as e: log.exception("movers search failed"); job.state, job.error = "error", str(e)[:300]  # noqa: BLE001

def cancel_job(job: Job) -> None:
    if job.state == "running":
        job.cancel.set()
        if job.phase == "loading" and job.task is not None: job.task.cancel()
        job.state = "cancelled"
