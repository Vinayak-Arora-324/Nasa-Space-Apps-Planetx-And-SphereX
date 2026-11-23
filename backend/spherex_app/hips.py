"""HiPS tile proxy (object framework §22.8): bytes in, bytes out, never decoded.

A tile is looked up in the disk cache (kind "hips", immutable per survey release, no TTL), else fetched
from the survey's hosts in order, moving to the next only after an upstream failure of the one before
(§17.17). A failed host is skipped for HIPS_HOST_SKIP_S. If every host fails the caller gets None and
answers 204: a source outage is never a 5xx (§4.2).
"""

from __future__ import annotations

import asyncio
import datetime as dt
import logging
import re
import time
from dataclasses import dataclass

import httpx

from . import cache, config

log = logging.getLogger(__name__)

HEADERS = {"Cache-Control": "public, max-age=31536000, immutable", "Content-Encoding": "identity"}
# `Content-Encoding: identity` only keeps the gzip middleware's hands off already-compressed images.
_JPEG, _PNG = b"\xff\xd8\xff", b"\x89PNG"


class BadTile(Exception):
    """A request the route answers with a 4xx (the only 4xx of the proxy)."""

    def __init__(self, status: int, detail: str):
        super().__init__(detail)
        self.status, self.detail = status, detail


@dataclass
class Tile:
    body: bytes
    content_type: str
    host: str          # hostname that served it (kept beside a cached tile; "cache" if that note is lost)
    fetched: str       # YYYY-MM-DD


_num = re.compile(r"(0|[1-9][0-9]*)\Z")


def validate(survey: str, norder: str, d: str, npix: str, ext: str) -> tuple[dict, int, int]:
    """(survey record, k, n) of a request, or BadTile."""
    spec = config.HIPS_SURVEYS.get(survey)
    if spec is None:
        raise BadTile(404, f"unknown HiPS survey {survey!r}")
    if not (_num.match(norder) and _num.match(d) and _num.match(npix)):
        raise BadTile(400, "Norder, Dir and Npix must be non-negative integers")
    k, dd, n = int(norder), int(d), int(npix)
    if k > spec["max_order"]:
        raise BadTile(400, f"Norder {k} is above this survey's maximum {spec['max_order']}")
    if n >= 12 * 4 ** k:
        raise BadTile(400, f"Npix {n} is out of range for order {k}")
    if dd != 10000 * (n // 10000):
        raise BadTile(400, "Dir does not match Npix")
    if ext != spec["fmt"]:
        raise BadTile(404, f"this survey's tiles are .{spec['fmt']}")
    return spec, k, n


# --- upstream ---------------------------------------------------------------------------------------

_client: httpx.AsyncClient | None = None
_down: dict[str, float] = {}                       # host -> monotonic time its skip ends
_sems: dict[tuple[int, str], asyncio.Semaphore] = {}
_flights = cache.SingleFlight()
_last_prune = 0.0
_now = time.monotonic


def client() -> httpx.AsyncClient:
    global _client
    if _client is None:
        _client = httpx.AsyncClient(timeout=config.HIPS_TIMEOUT_S, follow_redirects=True,
                                    headers={"User-Agent": "spherex-sky-viewer (HiPS tile proxy)"})
    return _client


async def close() -> None:
    global _client
    c, _client = _client, None
    if c is not None:
        await c.aclose()


def reset() -> None:
    """Forget host failures, semaphores and the prune clock (tests)."""
    global _last_prune
    _down.clear()
    _sems.clear()
    _last_prune = 0.0


async def _upstream_get(url: str) -> tuple[int, bytes]:
    """(status, body) of a GET; raises httpx.HTTPError on timeout or connection failure."""
    r = await client().get(url, timeout=config.HIPS_TIMEOUT_S)
    return r.status_code, r.content


def _sem(host: str) -> asyncio.Semaphore:
    key = (id(asyncio.get_running_loop()), host)
    s = _sems.get(key)
    if s is None:
        s = _sems[key] = asyncio.Semaphore(config.HIPS_PER_HOST_CONCURRENCY)
    return s


def _is_image(body: bytes) -> bool:
    return body[:3] == _JPEG or body[:4] == _PNG


def _hostname(host: str) -> str:
    return re.sub(r"^[a-z]+://", "", host).split("/")[0]


async def _from_hosts(survey: str, spec: dict, k: int, n: int) -> tuple[bytes, str] | None:
    path = f"/Norder{k}/Dir{10000 * (n // 10000)}/Npix{n}.{spec['fmt']}"
    for host in config.hips_hosts(survey):
        if _down.get(host, 0.0) > _now():
            continue
        try:
            async with _sem(host):
                status, body = await _upstream_get(host + path)
        except (httpx.HTTPError, OSError, asyncio.TimeoutError) as e:
            log.warning("hips host %s failed: %s", host, e.__class__.__name__)
            _down[host] = _now() + config.HIPS_HOST_SKIP_S
            continue
        if status == 200 and _is_image(body):
            return body, _hostname(host)
        if status == 404 and not spec.get("whole_sky"):
            return None  # a partial-coverage survey has no tile here; the host is fine
        log.warning("hips host %s failed: HTTP %s, %d bytes", host, status, len(body))
        _down[host] = _now() + config.HIPS_HOST_SKIP_S
    return None


def _prune_due() -> bool:
    global _last_prune
    t = _now()
    if _last_prune and t - _last_prune < config.HIPS_PRUNE_INTERVAL_S:
        return False
    _last_prune = t
    return True


async def _fetch_and_store(survey: str, spec: dict, k: int, n: int, key: str) -> Tile | None:
    got = await _from_hosts(survey, spec, k, n)
    if got is None:
        return None
    body, host = got
    day = dt.date.today().isoformat()
    cache.put_bytes("hips", key, body)
    cache.put_json("hips", _meta_key(key), {"host": host, "fetched": day})
    if _prune_due():
        await asyncio.to_thread(cache.prune, "hips", int(config.HIPS_CACHE_MB * 1024 * 1024))
    return Tile(body, spec["content_type"], host, day)


def _meta_key(key: str) -> str:
    return cache.key_hash(key, "meta")


def cached(survey: str, spec: dict, k: int, n: int) -> Tile | None:
    key = cache.key_hash(survey, spec["release"], k, n)
    body = cache.get_bytes("hips", key)
    if body is None:
        return None
    meta = cache.get_json("hips", _meta_key(key)) or {}
    mt = cache.mtime("hips", key)
    cache.touch("hips", key)
    cache.touch("hips", _meta_key(key))
    day = meta.get("fetched") or (dt.date.fromtimestamp(mt).isoformat() if mt else dt.date.today().isoformat())
    return Tile(body, spec["content_type"], meta.get("host") or "cache", day)


async def fetch_tile(survey: str, k: int, n: int) -> Tile | None:
    """The tile from disk or the hosts; None when every host failed (answer 204)."""
    spec = config.HIPS_SURVEYS[survey]
    hit = cached(survey, spec, k, n)
    if hit is not None:
        return hit
    key = cache.key_hash(survey, spec["release"], k, n)
    return await _flights.run(key, lambda: _fetch_and_store(survey, spec, k, n, key))
