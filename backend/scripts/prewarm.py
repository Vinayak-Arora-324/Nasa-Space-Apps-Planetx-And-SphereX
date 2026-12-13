"""Warm the backend's disk cache (frame lists, cutouts, wavelength tables, fitted models, HiPS tiles)."""
from __future__ import annotations

import argparse, asyncio, json, math, struct, sys, time
from pathlib import Path
from typing import NamedTuple
import httpx, numpy as np

_S = Path(__file__).resolve()
sys.path[:0] = [str(p) for p in (_S.parent, _S.parents[1]) if str(p) not in sys.path]
import _build_common as bc  # noqa: E402
from spherex_app import archive, catalogs, config, geometry  # noqa: E402

REF_EPOCH, BANDS = 2026.0, tuple("123456")
PRESETS = {
    "Barnard's Star": {},
    "Epsilon Indi B": {"fallback": dict(ra=331.0437, dec=-56.7828, pmra=3966, pmdec=-2536, epoch=2000.0)},
    "WISE J085510.83-071442.5": {"fallback": dict(ra=133.795129, dec=-7.245147), "pm_default": dict(pmra=-8118, pmdec=680, epoch=2010.4)},
    "RW Aur": {}, "R Dra": {},
}
BLINK_PRESETS = [
    {"label": "North Ecliptic Pole", "ra": 270.0, "dec": 66.56}, {"label": "South Ecliptic Pole", "ra": 90.0, "dec": -66.56},
    {"label": "Orion Nebula", "ra": 83.82, "dec": -5.39}, {"label": "Galactic Centre", "ra": 266.417, "dec": -29.008},
    {"label": "Barnard’s Star", "ra": 269.4520770, "dec": 4.6933650, "pm": (-801.551, 10362.394)},
    {"label": "ε Indi B", "ra": 331.0437, "dec": -56.7828, "pm": (3966, -2536)},
    {"label": "WISE 0855", "ra": 133.795129, "dec": -7.245147}, {"label": "R Draconis", "ra": 248.175, "dec": 66.7544},
]
BLINK_DEFAULTS, PLAIN_DEFAULTS = dict(fov=0.5, band="2", per_visit=6), dict(fov=0.1, band="1,2,3,4,5,6", per_visit=None)
HIPS_SURVEY, HIPS_TEXTURE_PX, HIPS_MAX_ORDER, HIPS_MAX_TILES, HIPS_ORDER0_ARCSEC = "dss2-color", {"desktop": 512, "phone": 256}, 9, 12, 412.2
HIPS_SHOWCASE = {"M42": "ongc:NGC1976", "M31": "ongc:NGC0224", "M51": "ongc:NGC5194", "Crab": "ongc:NGC1952", "LMC": "ongc:ESO056-115",
                 "SMC": "ongc:NGC0292", "M33": "ongc:NGC0598", "M8": "ongc:NGC6523", "Centaurus A": "ongc:NGC5128", "NGC 253": "ongc:NGC0253"}

hips_order = lambda major, texture_px, k_max=HIPS_MAX_ORDER: max(0, min(k_max, round(math.log2(texture_px * HIPS_ORDER0_ARCSEC / (major * 60)))))  # noqa: E731
hips_unique_tiles = lambda plan: sorted({(r["order"], n) for r in plan for n in r["tiles"]})  # noqa: E731

def hips_ellipse_tiles(ra: float, dec: float, major: float, minor: float, pa: float, k: int) -> list[int]:
    from spherex_app.healpix_nest import ang2pix_nest
    step = max(1e-6, 58.6 * 60 / 2 ** k / 4)
    a, b = major / 2 + step, minor / 2 + step
    nx, ny = math.ceil(a / step), math.ceil(b / step)
    m = max(16, math.ceil(2 * math.pi * math.sqrt((a * a + b * b) / 2) / step) * 2)
    uv = np.asarray([(a * i / nx, b * j / ny) for i in range(-nx, nx + 1) for j in range(-ny, ny + 1) if (i / nx) ** 2 + (j / ny) ** 2 <= 1.0 + 1e-12]
                    + [(a * math.cos(2 * math.pi * t / m), b * math.sin(2 * math.pi * t / m)) for t in range(m)], dtype=float)
    st, ct = math.sin(math.radians(pa)), math.cos(math.radians(pa))
    lons, lats = geometry.std_to_sky((uv[:, 0] * st + uv[:, 1] * ct) * 60.0, (uv[:, 0] * ct - uv[:, 1] * st) * 60.0, ra, dec)
    return sorted({ang2pix_nest(2 ** k, lon, lat) for lon, lat in zip(lons.tolist(), lats.tolist())})

def hips_object_tiles(ra, dec, major, minor, pa, texture_px: int) -> tuple[int, list[int]]:
    k = hips_order(major, texture_px)
    while len(tiles := hips_ellipse_tiles(ra, dec, major, minor, pa, k)) > HIPS_MAX_TILES and k > 0:
        k -= 1
    return k, tiles

def hips_plan(objects_dir: Path | None = None) -> list[dict]:
    root, remaining, recs, rows = Path(objects_dir or config.OBJECTS_DIR), set(HIPS_SHOWCASE.values()), {}, []
    for kind in ("nebulae", "galaxies"):
        got, _ = bc.load_records_by_id(root / kind, remaining, expand=False)
        recs.update(got)
        remaining -= got.keys()
    for label, oid in HIPS_SHOWCASE.items():
        if (o := recs.get(oid)) is None:
            rows.append(dict(label=label, id=oid, device=None, order=None, tiles=[], error="record not found"))
            continue
        ang = o["size"]["angular"]
        major = ang["major"][0]
        minor, pa = (ang["minor"][0] if ang.get("minor") else major), (ang["pa"][0] if ang.get("pa") else 0.0)
        for dev, T in HIPS_TEXTURE_PX.items():
            k, tiles = hips_object_tiles(o["position"]["ra"], o["position"]["dec"], major, minor, pa, T)
            rows.append(dict(label=label, id=oid, device=dev, order=k, tiles=tiles))
    return rows

async def warm_hips(c: httpx.AsyncClient, a: argparse.Namespace, plan: list[dict]) -> int:
    tiles, sem, t0, stats = hips_unique_tiles(plan), asyncio.Semaphore(8), time.monotonic(), dict(ok=0, unavailable=0, bytes=0)
    async def one(k: int, n: int):
        async with sem:
            try:
                if a.server:
                    r = await c.get(f"/api/hips/{HIPS_SURVEY}/Norder{k}/Dir{10000 * (n // 10000)}/Npix{n}.jpg")
                    body = r.content if r.status_code == 200 else None
                else:
                    from spherex_app import hips
                    body = tile.body if (tile := await hips.fetch_tile(HIPS_SURVEY, k, n)) else None
            except Exception as e:  # noqa: BLE001
                print(f"hips {k}/{n}: FAILED {e}", flush=True)
                body = None
            else:
                if body is None:
                    print(f"hips {k}/{n}: unavailable", flush=True)
            stats["unavailable" if body is None else "ok"] += 1
            stats["bytes"] += len(body) if body else 0
    await asyncio.gather(*(one(k, n) for k, n in tiles))
    print(f"hips {HIPS_SURVEY}: {len(tiles)} tiles, {stats['ok']} ok, {stats['unavailable']} unavailable, {stats['bytes'] / 1e6:.2f} MB, {time.monotonic() - t0:.1f} s", flush=True)
    return stats["unavailable"]

async def centre(c: httpx.AsyncClient, q: str) -> dict:
    preset, r = PRESETS.get(q, {}), await c.get("/api/resolve", params={"q": q})
    if r.status_code == 200:
        j = r.json()
        p = {k: j.get(k) for k in ("ra", "dec", "pmra", "pmdec", "epoch")}
        if (p["pmra"] is None or p["pmdec"] is None) and "pm_default" in preset:
            p.update(preset["pm_default"])
    elif "fallback" in preset:
        p = dict(pmra=None, pmdec=None, epoch=None) | preset.get("pm_default", {}) | preset["fallback"]
    else:
        raise RuntimeError(f"cannot resolve {q!r}: HTTP {r.status_code} {r.text[:200]}")
    pm_on = p["pmra"] is not None and p["pmdec"] is not None and (p["pmra"] or p["pmdec"])
    if pm_on:
        p["epoch"] = 2000.0 if p["epoch"] is None else p["epoch"]
        if abs(p["epoch"] - REF_EPOCH) > 1e-6:
            p["ra"], p["dec"] = geometry.propagate(p["ra"], p["dec"], p["pmra"], p["pmdec"], p["epoch"], geometry.jyear_to_mjd(REF_EPOCH))
            p["epoch"] = REF_EPOCH
    else:
        p.update(pmra=None, pmdec=None, epoch=None)
    p["ra"], p["dec"] = round(p["ra"], 7), round(p["dec"], 7)
    return p

_blink_key = lambda name: " ".join(name.replace("’", "'").replace("ε", "eps").lower().replace("epsilon", "eps").split())  # noqa: E731
_blink_preset = lambda name: next((p for p in BLINK_PRESETS if _blink_key(p["label"]) == _blink_key(name)), None)  # noqa: E731

def blink_centre(label: str) -> dict:
    if (p := _blink_preset(label)) is None:
        raise KeyError(f"not a Blink preset: {label!r}")
    ra, dec = p["ra"], p["dec"]
    if "pm" in p:
        ra, dec = (round(float(v), 7) for v in geometry.propagate(ra, dec, *p["pm"], 2000.0, geometry.jyear_to_mjd(REF_EPOCH)))
    return dict(ra=ra, dec=dec)

class Target(NamedTuple):
    name: str
    blink: bool

def plan_targets(names, blink_only: bool = False) -> list[Target]:
    if not names:
        return ([] if blink_only else [Target(q, False) for q in PRESETS]) + [Target(p["label"], True) for p in BLINK_PRESETS]
    return [Target(q, _blink_preset(q) is not None) for q in names]

def stream_params(p: dict, a: argparse.Namespace) -> dict:
    return {"ra": p["ra"], "dec": p["dec"], "fov": a.fov, "scale": max(6.15, a.fov * 3600 / 1000), "detectors": a.band, "max_frames": a.max_frames} | \
           ({"per_visit": a.per_visit} if a.per_visit is not None else {}) | ({"model": 1} if a.model else {}) | \
           ({"pmra": p["pmra"], "pmdec": p["pmdec"], "epoch": p["epoch"]} if p.get("pmra") is not None else {})

class StreamRecords:
    def __init__(self):
        self.buf, self.npix, self.frame_planes, self.ended = bytearray(), None, 2, False

    def feed(self, chunk: bytes):
        self.buf.extend(chunk)
        records = []
        while len(self.buf) >= 4 and len(self.buf) >= 4 + (n := struct.unpack_from("<I", self.buf)[0]):
            rec = json.loads(self.buf[4:4 + n])
            kind = rec["type"]
            if kind == "start":
                self.npix, self.frame_planes = rec["npix"], 4 if rec.get("model") is True else 2
            payload = 0
            if (kind == "frame" and rec.get("ok")) or kind == "model":
                if self.npix is None:
                    raise ValueError(f"{kind} before stream start")
                payload = (self.frame_planes if kind == "frame" else 2) * 4 * self.npix * self.npix
            if len(self.buf) < 4 + n + payload:
                break
            del self.buf[:4 + n + payload]
            self.ended |= kind == "end"
            records.append(rec)
        return records

    def finish(self):
        if self.buf or not self.ended:
            raise ValueError("stream ended without a complete end record")

async def _fetch_one(c: httpx.AsyncClient, cat: str, p: dict, radius: float, server: bool) -> int:
    if server:
        r = await c.get("/api/catalog", params=dict(cat=cat, ra=p["ra"], dec=p["dec"], radius=radius))
        r.raise_for_status()
        return len(r.json()["sources"])
    if (rows := await catalogs.prior_catalog(cat, p["ra"], p["dec"], radius, wait=None, ignore_failures=True)) is None:
        raise RuntimeError("no catalogue rows returned")
    return len(rows)

async def _fetch_priors(c: httpx.AsyncClient, p: dict, a: argparse.Namespace, sem: asyncio.Semaphore, label: str) -> tuple[float, dict]:
    from spherex_app.main import prior_radius
    async with sem:
        t0, radius, names = time.monotonic(), prior_radius(a.fov), list(config.PRIOR_CATALOGS)
        if a.server and radius > config.CATALOG_RADIUS_MAX_DEG:
            print(f"warning: {label}: radius {radius:.3f} deg is above the server cap ({config.CATALOG_RADIUS_MAX_DEG} deg); its prior cache will not match", flush=True)
        return time.monotonic() - t0, dict(zip(names, await asyncio.gather(*(_fetch_one(c, cat, p, radius, a.server) for cat in names), return_exceptions=True)))

async def warm(c: httpx.AsyncClient, q: str, p: dict, a: argparse.Namespace, note: str = "") -> int:
    t0, ok, failed, end, decoder = time.monotonic(), 0, 0, None, StreamRecords()
    async with c.stream("GET", "/api/stream", params=stream_params(p, a)) as r:
        r.raise_for_status()
        async for chunk in r.aiter_bytes():
            for rec in decoder.feed(chunk):
                if rec.get("type") == "frame":
                    ok, failed = (ok + 1, failed) if rec.get("ok") else (ok, failed + 1)
                elif rec.get("type") == "end":
                    end = rec
                    if (ok, failed) != (rec["sent"], rec["failed"]):
                        raise ValueError("stream end counts disagree with decoded frames")
    decoder.finish()
    line = f"{q:28s} ra={p['ra']:.7f} dec={p['dec']:+.7f} fov={a.fov:g}: {ok} frames, {failed} failed, {time.monotonic() - t0:.1f} s"
    if a.model and end is not None:
        st = end.get("model_stats", {})
        priors = [cat for cat in config.PRIOR_CATALOGS if cat in st.get("priors", [])]
        line += f", models: {st.get('cached', 0)} cached, {st.get('fitted', 0)} fitted, priors {'+'.join(priors) or 'none'}"
    print(line + note, flush=True)
    return failed

async def run(a: argparse.Namespace, c: httpx.AsyncClient) -> int:
    targets, centres = plan_targets(a.targets, blink_only=a.blink), []
    for t in targets:
        try:
            centres.append(blink_centre(t.name) if t.blink else await centre(c, t.name))
        except Exception as e:  # noqa: BLE001
            centres.append(e)
    sem = asyncio.Semaphore(a.catalog_concurrency)
    groups = [asyncio.create_task(_fetch_priors(c, p, a, sem, t.name)) if a.model and not isinstance(p, Exception) else None for t, p in zip(targets, centres)]
    bad = 0
    try:
        for t, p, grp in zip(targets, centres, groups):
            try:
                if isinstance(p, Exception):
                    raise p
                note = ""
                if grp is not None:
                    secs, res = await grp
                    note = f", catalogues {secs:.1f} s" + "".join(f", {cat} FAILED: {r}" for cat, r in res.items() if isinstance(r, BaseException))
                    bad += sum(1 for r in res.values() if isinstance(r, BaseException))
                bad += bool(await warm(c, t.name, p, a, note))
            except Exception as e:  # noqa: BLE001
                bad += 1
                print(f"{t.name}: FAILED {e}", flush=True)
    finally:
        for g in (g for g in groups if g is not None):
            g.cancel()
        await asyncio.gather(*(g for g in groups if g is not None), return_exceptions=True)
    return 1 if bad else 0

def _band_arg(s: str) -> str:
    parts = [p.strip() for p in s.split(",")]
    if not all(p in BANDS for p in parts):
        raise argparse.ArgumentTypeError(f"detectors are digits 1-6, comma separated: {s!r}")
    return ",".join(parts)

def _pos_int(s: str) -> int:
    try:
        if (v := int(s)) < 1:
            raise argparse.ArgumentTypeError(f"must be at least 1: {s!r}")
        return v
    except ValueError:
        raise argparse.ArgumentTypeError(f"not an integer: {s!r}") from None

def parse_args(argv=None) -> argparse.Namespace:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("targets", nargs="*")
    ap.add_argument("--fov", "--width", dest="fov", type=float, default=None)
    ap.add_argument("--band", type=_band_arg, default=None)
    ap.add_argument("--per-visit", type=_pos_int, default=None)
    ap.add_argument("--max-frames", type=int, default=400)
    ap.add_argument("--catalog-concurrency", type=_pos_int, default=3)
    ap.add_argument("--server")
    for fl in ("--model", "--blink", "--hips", "--hips-list"):
        ap.add_argument(fl, action="store_true")
    a = ap.parse_args(argv)
    for k, v in (BLINK_DEFAULTS if a.blink else PLAIN_DEFAULTS).items():
        if getattr(a, k) is None:
            setattr(a, k, v)
    a.model = a.model or a.blink
    return a

async def main(argv=None) -> int:
    a = parse_args(argv)
    if a.hips_list:
        plan = hips_plan()
        for r in plan:
            print(f"{r['label']:12s} {r['device'] or '-':8s} order {r['order']}  {len(r['tiles']):2d} tiles  {r['tiles']}" if r["device"] else f"{r['label']:12s} {r.get('error')}")
        print(f"{len(hips_unique_tiles(plan))} distinct tiles")
        return 0
    if a.server:
        c = httpx.AsyncClient(base_url=a.server, timeout=None)
    else:
        from spherex_app.main import app
        c = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://app", timeout=None)
    try:
        return (1 if await warm_hips(c, a, hips_plan()) else 0) if a.hips else await run(a, c)
    finally:
        if not a.server:
            await catalogs.close()
        await c.aclose()
        await archive.close()
        from spherex_app import hips
        await hips.close()

if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
