"""HiPS tile proxy: disk-cached passthrough with ordered host failover."""
from __future__ import annotations

import asyncio, datetime as dt, json, logging, os, re, time
from dataclasses import dataclass

import httpx

from . import cache, config

log = logging.getLogger(__name__)
HEADERS = {"Cache-Control": "public, max-age=31536000, immutable", "Content-Encoding": "identity"}
_NUM_RE = re.compile(r"(0|[1-9][0-9]*)\Z")
_client: httpx.AsyncClient | None = None
_down: dict[str, float] = {}
_sems: dict[tuple[int, str], asyncio.Semaphore] = {}
_flights, _last_prune, _now = cache.SingleFlight(), 0.0, time.monotonic

class BadTile(Exception):
    def __init__(self, status: int, detail: str):
        super().__init__(detail); self.status, self.detail = status, detail

@dataclass
class Tile:
    body: bytes; content_type: str; host: str; fetched: str

META_HEADERS = {"Cache-Control": "public, max-age=86400"}
_ALLSKY_MAX_ORDER = 3

def validate_survey(survey: str) -> dict:
    if (spec := config.HIPS_SURVEYS.get(survey)) is None:
        raise BadTile(404, f"unknown HiPS survey {survey!r}")
    return spec

def validate_allsky(survey: str, norder: str, ext: str) -> tuple[dict, int]:
    spec = validate_survey(survey)
    if not _NUM_RE.match(norder):
        raise BadTile(400, "Norder must be a non-negative integer")
    k = int(norder)
    if k > min(_ALLSKY_MAX_ORDER, spec["max_order"]):
        raise BadTile(400, f"Allsky Norder {k} is out of range")
    if ext != spec["fmt"]:
        raise BadTile(404, f"this survey's tiles are .{spec['fmt']}")
    return spec, k

def validate(survey: str, norder: str, d: str, npix: str, ext: str) -> tuple[dict, int, int]:
    spec = validate_survey(survey)
    if not (_NUM_RE.match(norder) and _NUM_RE.match(d) and _NUM_RE.match(npix)):
        raise BadTile(400, "Norder, Dir and Npix must be non-negative integers")
    k, dd, n = int(norder), int(d), int(npix)
    for bad, st, msg in (
        (k > spec["max_order"], 400, f"Norder {k} is above this survey's maximum {spec['max_order']}"),
        (n >= 12 * 4 ** k, 400, f"Npix {n} is out of range for order {k}"),
        (dd != 10000 * (n // 10000), 400, "Dir does not match Npix"),
        (ext != spec["fmt"], 404, f"this survey's tiles are .{spec['fmt']}"),
    ):
        if bad: raise BadTile(st, msg)
    return spec, k, n

def client() -> httpx.AsyncClient:
    global _client
    if _client is None:
        _client = httpx.AsyncClient(timeout=config.HIPS_TIMEOUT_S, follow_redirects=True,
                                    headers={"User-Agent": "spherex-sky-viewer (HiPS tile proxy)"})
    return _client

async def close() -> None:
    global _client
    c, _client = _client, None
    if c is not None: await c.aclose()

def reset() -> None:
    global _last_prune
    _down.clear(); _sems.clear(); _last_prune = 0.0

async def _upstream_get(url: str) -> tuple[int, bytes]:
    r = await client().get(url, timeout=config.HIPS_TIMEOUT_S)
    return r.status_code, r.content

def _meta_key(key: str) -> str: return cache.key_hash(key, "meta")

def _is_image(body: bytes) -> bool: return body[:3] == b"\xff\xd8\xff" or body[:4] == b"\x89PNG"
def _is_properties(body: bytes) -> bool: return b"hips_order" in body and b"<html" not in body[:256].lower()
def _is_fits(body: bytes) -> bool: return body.startswith(b"SIMPLE  =")

def _cached_by_key(key: str, content_type: str) -> Tile | None:
    p = cache._path("hips", key, ".bin")
    try: st, body = p.stat(), p.read_bytes()
    except OSError: return None
    now, meta = time.time(), {}
    try: os.utime(p, (now, st.st_mtime))
    except OSError: pass
    mp = cache._path("hips", _meta_key(key), ".bin")
    try:
        mst = mp.stat(); meta = json.loads(mp.read_bytes()); os.utime(mp, (now, mst.st_mtime))
    except (OSError, ValueError): pass
    return Tile(body, content_type, meta.get("host") or "cache",
                meta.get("fetched") or dt.date.fromtimestamp(st.st_mtime).isoformat())

async def _fetch_asset(survey: str, path: str, key: str, content_type: str, check,
                       *, skip_404: bool = False, mark_down_on_404: bool = True) -> Tile | None:
    global _last_prune
    loop_id, got = id(asyncio.get_running_loop()), None
    for host in config.hips_hosts(survey):
        if _down.get(host, 0.0) > _now(): continue
        sem = _sems.setdefault((loop_id, host), asyncio.Semaphore(config.HIPS_PER_HOST_CONCURRENCY))
        try:
            async with sem: status, body = await _upstream_get(host + path)
        except (httpx.HTTPError, OSError, asyncio.TimeoutError) as e:
            log.warning("hips host %s failed: %s", host, e.__class__.__name__)
            _down[host] = _now() + config.HIPS_HOST_SKIP_S; continue
        if status == 200 and check(body):
            got = (body, re.sub(r"^[a-z]+://", "", host).split("/")[0]); break
        if status == 404 and skip_404: return None
        if status == 404 and not mark_down_on_404: continue
        log.warning("hips host %s failed: HTTP %s, %d bytes", host, status, len(body))
        _down[host] = _now() + config.HIPS_HOST_SKIP_S
    if got is None: return None
    body, host = got
    day = dt.date.today().isoformat()
    cache.put_bytes("hips", key, body)
    cache.put_json("hips", _meta_key(key), {"host": host, "fetched": day})
    if not _last_prune or _now() - _last_prune >= config.HIPS_PRUNE_INTERVAL_S:
        _last_prune = _now()
        await asyncio.to_thread(cache.prune, "hips", int(config.HIPS_CACHE_MB * 1024 * 1024))
    return Tile(body, content_type, host, day)

def cached(survey: str, spec: dict, k: int, n: int) -> Tile | None:
    return _cached_by_key(cache.key_hash(survey, spec["release"], k, n), spec["content_type"])

async def fetch_tile(survey: str, k: int, n: int) -> Tile | None:
    spec = config.HIPS_SURVEYS[survey]
    if (hit := cached(survey, spec, k, n)) is not None: return hit
    key = cache.key_hash(survey, spec["release"], k, n)
    path = f"/Norder{k}/Dir{10000 * (n // 10000)}/Npix{n}.{spec['fmt']}"
    return await _flights.run(key, lambda: _fetch_asset(survey, path, key, spec["content_type"], _is_image,
                                                        skip_404=not spec.get("whole_sky")))

async def fetch_allsky(survey: str, k: int) -> Tile | None:
    spec = config.HIPS_SURVEYS[survey]
    key = cache.key_hash(survey, spec["release"], "allsky", k)
    if (hit := _cached_by_key(key, spec["content_type"])) is not None: return hit
    return await _flights.run(key, lambda: _fetch_asset(survey, f"/Norder{k}/Allsky.{spec['fmt']}", key, spec["content_type"], _is_image))

async def fetch_properties(survey: str) -> Tile | None:
    spec = config.HIPS_SURVEYS[survey]
    key = cache.key_hash(survey, spec["release"], "properties")
    if (hit := _cached_by_key(key, "text/plain; charset=utf-8")) is not None: return hit
    return await _flights.run(key, lambda: _fetch_asset(survey, "/properties", key, "text/plain; charset=utf-8", _is_properties))

async def fetch_moc(survey: str) -> Tile | None:
    spec = config.HIPS_SURVEYS[survey]
    key = cache.key_hash(survey, spec["release"], "moc")
    if (hit := _cached_by_key(key, "application/fits")) is not None: return hit
    return await _flights.run(key, lambda: _fetch_asset(survey, "/Moc.fits", key, "application/fits", _is_fits, mark_down_on_404=False))
