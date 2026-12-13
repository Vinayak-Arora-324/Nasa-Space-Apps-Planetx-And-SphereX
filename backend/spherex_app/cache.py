"""Disk cache (atomic writes, optional TTL via mtime), in-memory TTL cache, single-flight."""
from __future__ import annotations

import asyncio, hashlib, json, logging, os, time
from pathlib import Path
from typing import Any, Awaitable, Callable

from . import config

log = logging.getLogger(__name__)

def key_hash(*parts: Any) -> str:
    return hashlib.sha1("|".join(str(p) for p in parts).encode()).hexdigest()

def _path(kind: str, key: str, ext: str) -> Path:
    return config.CACHE_DIR / kind / key[:2] / f"{key}{ext}"

def get_bytes(kind: str, key: str, ttl: float | None = None) -> bytes | None:
    p = _path(kind, key, ".bin")
    try:
        if ttl is not None and time.time() - p.stat().st_mtime > ttl: return None
        return p.read_bytes()
    except OSError: return None

def put_bytes(kind: str, key: str, data: bytes) -> None:
    p, tmp = _path(kind, key, ".bin"), None
    try:
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp = p.with_suffix(f".tmp{os.getpid()}_{id(data)}")
        tmp.write_bytes(data); os.replace(tmp, p)
    except OSError as e:
        if tmp is not None:
            try: tmp.unlink(missing_ok=True)
            except OSError: pass
        log.warning("disk cache write failed for %s: %s", kind, e)

def touch(kind: str, key: str) -> None:
    p = _path(kind, key, ".bin")
    try: os.utime(p, (time.time(), p.stat().st_mtime))
    except OSError: pass

def mtime(kind: str, key: str) -> float | None:
    try: return _path(kind, key, ".bin").stat().st_mtime
    except OSError: return None

def prune(kind: str, max_bytes: int) -> int:
    entries = []
    try:
        for p in (config.CACHE_DIR / kind).glob("*/*.bin"):
            try: st = p.stat(); entries.append((max(st.st_atime, st.st_mtime), st.st_size, p))
            except OSError: pass
    except OSError: return 0
    total, freed = sum(e[1] for e in entries), 0
    for _mt, size, p in sorted(entries, key=lambda e: e[0]):
        if total <= max_bytes: break
        try: p.unlink(); total -= size; freed += size
        except OSError: pass
    return freed

def get_json(kind: str, key: str, ttl: float | None = None) -> Any | None:
    try: return None if (raw := get_bytes(kind, key, ttl)) is None else json.loads(raw)
    except ValueError: return None

def get_json_aged(kind: str, key: str) -> tuple[Any, float] | None:
    p = _path(kind, key, ".bin")
    try: return json.loads(p.read_bytes()), time.time() - p.stat().st_mtime
    except (OSError, ValueError): return None

def put_json(kind: str, key: str, obj: Any) -> None:
    put_bytes(kind, key, json.dumps(obj, separators=(",", ":")).encode())

def list_json(kind: str) -> list[Any]:
    out = []
    try: files = sorted((config.CACHE_DIR / kind).glob("*/*.bin"))
    except OSError: return out
    for p in files:
        try: out.append(json.loads(p.read_bytes()))
        except (OSError, ValueError): pass
    return out

def recently_failed(store: dict[str, float], key: str, ttl: float) -> bool:
    if (t := store.get(key)) is None: return False
    if time.monotonic() - t < ttl: return True
    store.pop(key, None)
    return False

class TTLCache:
    def __init__(self, ttl: float, maxsize: int = 256) -> None:
        self.ttl, self.maxsize, self._d = ttl, maxsize, {}

    def get(self, key):
        if (hit := self._d.get(key)) and time.monotonic() - hit[0] < self.ttl: return hit[1]
        self._d.pop(key, None)
        return None

    def put(self, key, value) -> None:
        self._d.pop(key, None)
        if len(self._d) >= self.maxsize and self._d: self._d.pop(next(iter(self._d)), None)
        self._d[key] = (time.monotonic(), value)

class SingleFlight:
    def __init__(self) -> None: self._inflight: dict[Any, list] = {}

    async def run(self, key, fn: Callable[[], Awaitable[Any]]):
        if (entry := self._inflight.get(key)) is None:
            fut = asyncio.ensure_future(fn())
            entry = self._inflight[key] = [fut, 0]
            fut.add_done_callback(lambda _f, k=key, e=entry: self._inflight.get(k) is e and self._inflight.pop(k, None))
        fut, entry[1] = entry[0], entry[1] + 1
        try: return await asyncio.shield(fut)
        finally:
            entry[1] -= 1
            if entry[1] == 0 and not fut.done():
                if self._inflight.get(key) is entry: self._inflight.pop(key, None)
                fut.cancel()
