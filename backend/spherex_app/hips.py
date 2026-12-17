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

def validate(survey: str, norder: str, d: str, npix: str, ext: str) -> tuple[dict, int, int]:
    if (spec := config.HIPS_SURVEYS.get(survey)) is None:
        raise BadTile(404, f"unknown HiPS survey {survey!r}")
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

async def _fetch_and_store(survey: str, spec: dict, k: int, n: int, key: str) -> Tile | None:
    global _last_prune
    path, loop_id, got = f"/Norder{k}/Dir{10000 * (n // 10000)}/Npix{n}.{spec['fmt']}", id(asyncio.get_running_loop()), None
    for host in config.hips_hosts(survey):
        if _down.get(host, 0.0) > _now(): continue
        sem = _sems.setdefault((loop_id, host), asyncio.Semaphore(config.HIPS_PER_HOST_CONCURRENCY))
        try:
            async with sem: status, body = await _upstream_get(host + path)
        except (httpx.HTTPError, OSError, asyncio.TimeoutError) as e:
            log.warning("hips host %s failed: %s", host, e.__class__.__name__)
            _down[host] = _now() + config.HIPS_HOST_SKIP_S; continue
        if status == 200 and (body[:3] == b"\xff\xd8\xff" or body[:4] == b"\x89PNG"):
            got = (body, re.sub(r"^[a-z]+://", "", host).split("/")[0]); break
        if status == 404 and not spec.get("whole_sky"): return None
        log.warning("hips host %s failed: HTTP %s, %d bytes", host, status, len(body))
        _down[host] = _now() + config.HIPS_HOST_SKIP_S
    if got is None: return None
    body, host = got
    day = dt.date.today().isoformat()
    cache.put_bytes("hips", key, body)
    cache.put_json("hips", _meta_key(key), {"host": host, "fetched": day})
    if not _last_prune or (t := _now()) - _last_prune >= config.HIPS_PRUNE_INTERVAL_S:
        _last_prune = _now()
        await asyncio.to_thread(cache.prune, "hips", int(config.HIPS_CACHE_MB * 1024 * 1024))
    return Tile(body, spec["content_type"], host, day)

def cached(survey: str, spec: dict, k: int, n: int) -> Tile | None:
    key = cache.key_hash(survey, spec["release"], k, n)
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
    return Tile(body, spec["content_type"], meta.get("host") or "cache",
                meta.get("fetched") or dt.date.fromtimestamp(st.st_mtime).isoformat())

async def fetch_tile(survey: str, k: int, n: int) -> Tile | None:
    spec = config.HIPS_SURVEYS[survey]
    if (hit := cached(survey, spec, k, n)) is not None: return hit
    key = cache.key_hash(survey, spec["release"], k, n)
    return await _flights.run(key, lambda: _fetch_and_store(survey, spec, k, n, key))
