"""IRSA & S3 archive access: frame discovery (TAP), cutouts, spectral WCS tables."""
from __future__ import annotations

import asyncio, collections, csv, html, io, logging, random, re
from dataclasses import asdict, dataclass

import httpx, numpy as np

from . import cache, config, processing, s3cutout
from .fitsstream import FitsFormatError, FitsSplitter, bintable_row0, split_bytes
from .geometry import WaveTable, finite_float as _f

log = logging.getLogger("spherex_app.archive")
VISIT_GAP_DAYS, STATS = 20.0, collections.Counter()
_client: httpx.AsyncClient | None = None
_s3_client: httpx.AsyncClient | None = None
_irsa_sem: asyncio.Semaphore | None = None
_s3_sem: asyncio.Semaphore | None = None
_wave_sem: asyncio.Semaphore | None = None
_ID_RE = re.compile(r"level2_(.+?)_spx_")
_frames_cache, _frames_flight, _bg_tasks = cache.TTLCache(config.TAP_TTL_S), cache.SingleFlight(), set()
_cutout_flight, _wave_flight, _wave_mem = cache.SingleFlight(), cache.SingleFlight(), {}
_FRAME_COLS = ("uri", "energy_bandpassname", "time_bounds_lower", "time_bounds_upper", "time_exposure", "provenance_version")

class UpstreamError(RuntimeError): pass
class _Retryable(Exception): pass

def plain_snippet(body: str, limit: int = 160) -> str:
    text = body or ""
    if "<" in text:
        m = re.search(r"<title[^>]*>(.*?)</title>", text, re.S | re.I)
        text = (m.group(1) if m and m.group(1).strip()
                else re.sub(r"<[^>]*>?", " ", re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", text, flags=re.S | re.I)))
        text = html.unescape(text)
    text = re.sub(r"\s+", " ", text).strip()
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"

def _lazy(name: str, factory):
    if (val := globals()[name]) is None: val = globals()[name] = factory()
    return val

def client() -> httpx.AsyncClient:
    return _lazy("_client", lambda: httpx.AsyncClient(
        timeout=httpx.Timeout(config.HTTP_READ_TIMEOUT_S, connect=config.HTTP_CONNECT_TIMEOUT_S),
        headers={"User-Agent": config.USER_AGENT}, follow_redirects=True,
        limits=httpx.Limits(max_connections=32, max_keepalive_connections=16)))

def s3_client() -> httpx.AsyncClient:
    return _lazy("_s3_client", lambda: httpx.AsyncClient(
        timeout=httpx.Timeout(60.0, connect=config.HTTP_CONNECT_TIMEOUT_S), headers={"User-Agent": config.USER_AGENT},
        limits=httpx.Limits(max_connections=config.S3_MAX_CONNECTIONS, max_keepalive_connections=config.S3_MAX_CONNECTIONS, keepalive_expiry=30.0)))

def irsa_sem() -> asyncio.Semaphore: return _lazy("_irsa_sem", lambda: asyncio.Semaphore(config.IRSA_CONCURRENCY))
def s3_sem() -> asyncio.Semaphore: return _lazy("_s3_sem", lambda: asyncio.Semaphore(config.S3_CONCURRENCY))
def wave_sem() -> asyncio.Semaphore: return _lazy("_wave_sem", lambda: asyncio.Semaphore(config.S3_WAVE_CONCURRENCY))

async def close() -> None:
    global _client, _s3_client, _irsa_sem, _s3_sem, _wave_sem
    tasks = list(_bg_tasks)
    for t in tasks: t.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)
    for c in (_client, _s3_client):
        if c is not None: await c.aclose()
    _client = _s3_client = _irsa_sem = _s3_sem = _wave_sem = None

async def with_retries(what: str, fn, attempts: int | None = None, retry_on: tuple = ()):
    attempts, delay, last = attempts or config.RETRY_ATTEMPTS, config.RETRY_BACKOFF_S, None
    for attempt in range(attempts):
        try: return await fn()
        except (_Retryable, httpx.TransportError, FitsFormatError, *retry_on) as e:
            last = e; STATS["retries"] += 1
            if attempt + 1 < attempts:
                log.debug("%s failed (%s), retry %d", what, e, attempt + 1)
                await asyncio.sleep(delay * (0.75 + 0.5 * random.random()))
                delay = min(delay * config.RETRY_BACKOFF_FACTOR, config.RETRY_BACKOFF_MAX_S)
    raise UpstreamError(f"{what}: {last}")

def _check_status(r: httpx.Response, body: bytes | None = None) -> None:
    if r.status_code >= 500 or r.status_code == 429: raise _Retryable(f"HTTP {r.status_code}")
    if r.status_code >= 400:
        raise UpstreamError(f"HTTP {r.status_code} {plain_snippet((body or b'')[:4000].decode('utf-8', 'replace'))}".strip())

async def get_text(url: str, params: dict | None = None, *, irsa: bool = False, what: str = "request",
                   timeout: float | None = None, attempts: int | None = None) -> str:
    kw = {"timeout": httpx.Timeout(timeout, connect=config.HTTP_CONNECT_TIMEOUT_S)} if timeout is not None else {}
    async def once():
        if irsa:
            async with irsa_sem(): r = await client().get(url, params=params, **kw)
        else:
            r = await client().get(url, params=params, **kw)
        STATS["net_bytes"] += len(r.content); STATS["irsa_bytes" if irsa else "other_bytes"] += len(r.content)
        _check_status(r, r.content)
        return r.text
    return await with_retries(what, once, attempts=attempts)

async def tap_csv(url: str, adql: str, *, irsa: bool, what: str, timeout: float | None = None,
                  attempts: int | None = None, extra: dict | None = None) -> list[dict]:
    params = {"QUERY": adql, "FORMAT": "csv", **({} if irsa else {"REQUEST": "doQuery", "LANG": "ADQL"}), **(extra or {})}
    text = await get_text(url, params, irsa=irsa, what=what, timeout=timeout, attempts=attempts)
    if text.lstrip().startswith("<"):
        if (m := re.search(r'<INFO[^>]*name="QUERY_STATUS"[^>]*>(.*?)</INFO>', text, re.S)):
            raise UpstreamError(f"{what}: {plain_snippet(m.group(1))}")
        page = plain_snippet(text)
        raise UpstreamError(f"{what}: the service returned an error page" + (f" ({page})" if page else ""))
    return list(csv.DictReader(io.StringIO(text)))

@dataclass
class Frame:
    id: str; obsid: str; detector: int; mjd: float; mjd_end: float
    exptime: float | None; release: str; version: str; pipeline: str | None; uri: str
    def public(self) -> dict:
        d = asdict(self); d.pop("uri"); return d

def _rank(fr: Frame):
    m = re.match(r"([a-z]+)(\d*)", fr.release)
    kind, num = (m.group(1), int(m.group(2) or 0)) if m else (fr.release, 0)
    return ({"dr": 3, "qr": 2}.get(kind, 1), num, tuple(int(x) for x in re.findall(r"\d+", fr.version)))

def parse_frame_rows(rows: list[dict]) -> list[Frame]:
    best: dict[tuple[str, int], Frame] = {}
    for row in rows:
        if not (uri := (row.get("uri") or "").strip()): continue
        parts = uri.split("/")
        fid = m.group(1) if (m := _ID_RE.search(parts[-1])) else parts[-1].rsplit(".", 1)[0]
        dm = re.search(r"D(\d)\s*$", row.get("energy_bandpassname") or "") or re.search(r"D(\d)$", fid)
        if not dm or (mjd := _f(row.get("time_bounds_lower"))) is None: continue
        det, obsid = int(dm.group(1)), re.sub(r"D\d$", "", fid)
        release = parts[parts.index("spherex") + 1] if "spherex" in parts and parts.index("spherex") + 1 < len(parts) else ""
        fr = Frame(fid, obsid, det, mjd, _f(row.get("time_bounds_upper")) or mjd, _f(row.get("time_exposure")),
                   release, parts[-3] if len(parts) >= 3 else "", row.get("provenance_version") or None, uri)
        if (obsid, det) not in best or _rank(fr) > _rank(best[(obsid, det)]): best[(obsid, det)] = fr
    return sorted(best.values(), key=lambda f: (f.mjd, f.detector))

async def _query_frames(ra: float, dec: float, key, dkey: str) -> list[Frame]:
    rows = await tap_csv(config.IRSA_TAP_SYNC, config.FRAMES_ADQL.format(ra=ra, dec=dec), irsa=True, what="IRSA TAP frame query")
    frames = parse_frame_rows(rows)
    _frames_cache.put(key, frames)
    cache.put_json("frames", dkey, [{c: r.get(c) for c in _FRAME_COLS} for r in rows])
    cache.put_json("frames_index", dkey, {"ra": ra, "dec": dec, "n_frames": len(frames)})
    STATS["tap_queries"] += 1
    return frames

async def find_frames(ra: float, dec: float) -> list[Frame]:
    key = (round(ra, 6), round(dec, 6))
    if (hit := _frames_cache.get(key)) is not None: return hit
    dkey = cache.key_hash("frames-v1", *key)
    run = lambda: _query_frames(ra, dec, key, dkey)
    if (disk := cache.get_json_aged("frames", dkey)) is not None and disk[1] < config.FRAMES_STALE_MAX_S:
        frames = parse_frame_rows(disk[0])
        if cache.get_bytes("frames_index", dkey) is None:
            cache.put_json("frames_index", dkey, {"ra": ra, "dec": dec, "n_frames": len(frames)})
        _frames_cache.put(key, frames)
        if disk[1] >= config.FRAMES_DISK_TTL_S:
            async def refresh():
                try: await _frames_flight.run(key, run)
                except Exception as e: log.warning("background frame-list refresh failed: %s", e)  # noqa: BLE001
            t = asyncio.ensure_future(refresh()); _bg_tasks.add(t); t.add_done_callback(_bg_tasks.discard)
        return frames
    return await _frames_flight.run(key, run)

def _evenly(lst: list[Frame], k: int) -> list[Frame]:
    return lst if len(lst) <= k else [lst[i] for i in np.unique(np.round(np.linspace(0, len(lst) - 1, k)).astype(int))]

def _group_by_det(frames: list[Frame]) -> dict[int, list[Frame]]:
    by_det: dict[int, list[Frame]] = {}
    for f in frames: by_det.setdefault(f.detector, []).append(f)
    return by_det

def thin_per_visit(frames: list[Frame], per_visit: int) -> list[Frame]:
    out: list[Frame] = []
    for lst in _group_by_det(frames).values():
        visit: list[Frame] = []
        for f in [*sorted(lst, key=lambda f: f.mjd), None]:
            if f is not None and (not visit or f.mjd - visit[-1].mjd <= VISIT_GAP_DAYS): visit.append(f)
            else: out.extend(_evenly(visit, per_visit)); visit = [f] if f is not None else []
    return sorted(out, key=lambda f: (f.mjd, f.detector))

def select_frames(frames: list[Frame], detectors, mjd_min, mjd_max, max_frames: int, per_visit: int | None = None):
    pool = [f for f in frames if f.detector in detectors and (mjd_min is None or f.mjd >= mjd_min) and (mjd_max is None or f.mjd <= mjd_max)]
    if per_visit is not None and per_visit >= 1: pool = thin_per_visit(pool, per_visit)
    if (n := len(pool)) <= max_frames: return pool, n
    by_det = _group_by_det(pool)
    dets = sorted(by_det)
    exact = {d: max_frames * len(by_det[d]) / n for d in dets}
    quota = {d: int(exact[d]) for d in dets}
    for d in sorted(dets, key=lambda d: exact[d] - quota[d], reverse=True)[:max_frames - sum(quota.values())]:
        quota[d] += 1
    out = [f for d in dets if quota[d] > 0 for f in _evenly(sorted(by_det[d], key=lambda f: f.mjd), quota[d])]
    return sorted(out, key=lambda f: (f.mjd, f.detector)), n

def cutout_size_deg(fov: float) -> float:
    q = config.CUTOUT_SIZE_QUANTUM_DEG
    return round(float(np.ceil(fov * config.CUTOUT_SIZE_FACTOR / q - 1e-9) * q), 4)

def cutout_url(uri: str, ra: float, dec: float, size: float) -> str:
    return f"{config.IRSA_BASE}/{uri}?center={ra:.7f},{dec:.7f}d&size={size:g}"

def file_url(uri: str) -> str: return f"{config.IRSA_BASE}/{uri}"

async def _cutout_from_irsa(uri: str, ra: float, dec: float, size: float) -> bytes:
    url = cutout_url(uri, ra, dec, size)
    async def once():
        async with irsa_sem():
            splitter = FitsSplitter(); STATS["irsa_requests"] += 1
            async with client().stream("GET", url) as r:
                if r.status_code != 200:
                    body = await r.aread()
                    STATS["net_bytes"] += len(body); STATS["irsa_bytes"] += len(body)
                    _check_status(r, body); raise UpstreamError(f"HTTP {r.status_code}")
                async for chunk in r.aiter_bytes(65536):
                    STATS["net_bytes"] += len(chunk); STATS["irsa_bytes"] += len(chunk)
                    if splitter.feed(chunk) >= config.CUTOUT_HDUS_NEEDED: break
            if len(splitter.hdus) < config.CUTOUT_HDUS_NEEDED:
                raise _Retryable(f"cutout truncated after {len(splitter.hdus)} HDUs")
            return splitter.consumed_bytes()
    return await with_retries(f"IRSA cutout {uri.rsplit('/', 1)[-1]}", once)

async def _cutout_from_s3(uri: str, ra: float, dec: float, size: float) -> bytes:
    async def once():
        async with s3_sem(): return await s3cutout.fetch_cutout_bytes(s3_client(), uri, ra, dec, size, STATS)
    return await with_retries(f"S3 cutout {uri.rsplit('/', 1)[-1]}", once,
                              attempts=config.S3_RETRY_ATTEMPTS, retry_on=(s3cutout.S3Transient,))

_SOURCES = {"s3": _cutout_from_s3, "irsa": _cutout_from_irsa}
def cutout_sources() -> list[str]:
    first = config.CUTOUT_SOURCE if config.CUTOUT_SOURCE in _SOURCES else "s3"
    return [first, *(k for k in _SOURCES if k != first)]

def _validate_cutout(data: bytes) -> None:
    hdus = split_bytes(data)
    if [h.name for h in hdus[:5]] != ["", "IMAGE", "FLAGS", "VARIANCE", "ZODI"]:
        raise FitsFormatError("cutout does not contain the four expected image planes")
    shape = (hdus[1].cards.get("NAXIS1"), hdus[1].cards.get("NAXIS2"))
    if not all(isinstance(n, int) and n > 0 for n in shape): raise FitsFormatError("empty cutout")
    for h, bp in zip(hdus[1:5], (-32, 32, -32, -32)):
        if h.cards.get("BITPIX") != bp or h.cards.get("NAXIS") != 2 or (h.cards.get("NAXIS1"), h.cards.get("NAXIS2")) != shape:
            raise FitsFormatError(f"unexpected {h.name} type or shape")

async def fetch_cutout(uri: str, ra: float, dec: float, size: float) -> tuple[bytes, bool]:
    key = cache.key_hash(uri, f"{ra:.7f}", f"{dec:.7f}", f"{size:g}")
    if (hit := cache.get_bytes("cutouts", key)) is not None: return hit, True
    async def run():
        errors = []
        for i, src in enumerate(cutout_sources()):
            try:
                data = await _SOURCES[src](uri, ra, dec, size); _validate_cutout(data)
            except asyncio.CancelledError: raise
            except Exception as e:  # noqa: BLE001
                errors.append(f"{src}: {e}")
                if i == 0:
                    STATS["fallbacks"] += 1
                    log.info("cutout via %s failed for %s (%s); falling back", src, uri.rsplit("/", 1)[-1], e)
                continue
            STATS["cutouts"] += 1; STATS[f"cutouts_{src}"] += 1; STATS["cutout_bytes"] += len(data)
            cache.put_bytes("cutouts", key, data)
            return data
        raise UpstreamError("; ".join(errors))
    return await _cutout_flight.run(key, run), False

def _wave_key(uri: str, detector: int) -> str:
    parts = uri.split("/")
    return f"{'/'.join([*parts[:-4], parts[-3]]) if len(parts) >= 4 else uri}|D{detector}"

def parse_wave_tail(tail: bytes) -> WaveTable:
    best = next((off for off in range(len(tail) - 2880 - ((len(tail) - 2880) % 80), -1, -80)
                 if tail.startswith(b"XTENSION= 'BINTABLE'", off)), None)
    if best is None: raise FitsFormatError("no BINTABLE header in file tail")
    if (t := processing.wave_table_from_full_file(s3cutout._PRIMARY_HDR + tail[best:], split=split_bytes, row0=bintable_row0)) is None:
        raise FitsFormatError("WCS-WAVE table not found in file tail")
    return t

async def wave_table(uri: str, detector: int, ra: float, dec: float) -> WaveTable | None:
    key = _wave_key(uri, detector)
    if key in _wave_mem: return _wave_mem[key]
    hk = cache.key_hash(key)
    if (j := cache.get_json("wavetab", hk)) is not None:
        _wave_mem[key] = WaveTable.from_json(j); return _wave_mem[key]

    async def from_s3():
        async with wave_sem():
            async with s3_client().stream("GET", s3cutout.s3_url(uri), headers={"Range": "bytes=-8640"}) as r:
                STATS["s3_requests"] += 1; _check_status(r)
                if r.status_code != 206: raise UpstreamError(f"S3 WCS-WAVE Range returned HTTP {r.status_code}")
                tail = await s3cutout.read_range_response(
                    r, STATS, lambda lo, hi, tot: hi == tot - 1 and lo == max(0, tot - 8640),
                    8640, FitsFormatError, FitsFormatError)
        return parse_wave_tail(tail)

    async def from_full_cutout():
        async with irsa_sem(): r = await client().get(cutout_url(uri, ra, dec, 0.02))
        STATS["net_bytes"] += len(r.content); STATS["irsa_bytes"] += len(r.content); STATS["irsa_requests"] += 1
        _check_status(r, r.content)
        if (t := processing.wave_table_from_full_file(r.content, split=split_bytes, row0=bintable_row0)) is None:
            raise FitsFormatError("WCS-WAVE missing from full cutout")
        return t

    async def run():
        try: t = await with_retries("S3 WCS-WAVE", from_s3, attempts=config.S3_RETRY_ATTEMPTS)
        except Exception as e:  # noqa: BLE001
            log.warning("S3 WCS-WAVE failed for %s (%s); falling back to full cutout", key, e)
            t = await with_retries("WCS-WAVE via cutout", from_full_cutout)
        _wave_mem[key] = t; cache.put_json("wavetab", hk, t.to_json())
        return t

    try: return await _wave_flight.run(key, run)
    except Exception as e:  # noqa: BLE001
        log.warning("no wavelength table for %s: %s", key, e); return None
