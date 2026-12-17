"""Name/coordinate resolution (CDS Sesame) and reference catalogues (Gaia DR3, CatWISE2020)."""
from __future__ import annotations

import asyncio, logging, math, re, time, xml.etree.ElementTree as ET
from urllib.parse import quote, urlsplit

from astropy import units as u
from astropy.coordinates import Angle

from . import cache, config
from .archive import UpstreamError, get_text, tap_csv
from .geometry import finite_float as _num, mjd_to_jyear

log = logging.getLogger(__name__)
_COORD_CHARS, _NUM = re.compile(r"^[\d\s:.,+\-hmsd°'\"′″]+$"), r"[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?"
_resolve_mem = cache.TTLCache(config.RESOLVE_TTL_S, maxsize=1024)
_inflight: dict[str, asyncio.Task] = {}
_failed: dict[str, float] = {}
_CAT_SPEC = {"gaia": ("GAIA_TAP_SYNC", "GAIA_ADQL", False, "Gaia TAP"),
             "catwise": ("IRSA_TAP_SYNC", "CATWISE_ADQL", True, "CatWISE TAP")}

class NotFound(LookupError): pass

def _sexa(s: str) -> str:
    s = s.strip()
    return s if re.search(r"[hdms]", s) else ":".join(re.split(r"[\s:]+", s))

def parse_coordinates(q: str) -> tuple[float, float] | None:
    s = q.strip()
    if not s or not _COORD_CHARS.match(s) or len(re.findall(r"\d+", s)) < 2: return None
    for a, b in (("°", "d"), ("′", "m"), ("″", "s"), ("'", "m"), ('"', "s")): s = s.replace(a, b)
    toks = [t for t in re.split(r"[\s,]+", s) if t]
    if len(toks) == 2 and all(re.fullmatch(_NUM, t) for t in toks):
        ra, dec = float(toks[0]), float(toks[1])
    else:
        if (m := re.match(r"^\s*(.+?)[\s,]+([+-].*)$", s)): ra_s, dec_s = m.group(1), m.group(2)
        elif len(toks) == 2: ra_s, dec_s = toks
        elif len(toks) % 2 == 0: h = len(toks) // 2; ra_s, dec_s = " ".join(toks[:h]), " ".join(toks[h:])
        else: return None
        ra_s, dec_s = ra_s.replace(",", " ").strip(), dec_s.replace(",", " ").strip()
        try:
            if re.fullmatch(_NUM, ra_s) and re.fullmatch(_NUM, dec_s): ra, dec = float(ra_s), float(dec_s)
            else:
                ra = Angle(_sexa(ra_s), unit=u.deg if "d" in ra_s else u.hourangle).degree
                dec = Angle(_sexa(dec_s), unit=u.deg).degree
        except (ValueError, u.UnitsError): return None
    return (ra % 360.0, dec) if (0.0 <= ra < 360.0 or math.isclose(ra, 360.0)) and -90.0 <= dec <= 90.0 else None

def parse_sesame(xml_text: str, q: str) -> dict:
    fnum = lambda el, p: _num(el.findtext(p).strip()) if el is not None and el.findtext(p) else None
    for res in ET.fromstring(xml_text).iter("Resolver"):
        ra, dec = fnum(res, "jradeg"), fnum(res, "jdedeg")
        if ra is None or dec is None: continue
        pm = res.find("pm")
        pmra, pmdec = fnum(pm, "pmRA"), fnum(pm, "pmDE")
        out = {"name": (res.findtext("oname") or q).strip(), "ra": ra, "dec": dec, "pmra": pmra, "pmdec": pmdec,
               "plx": fnum(res.find("plx"), "v"), "epoch": 2000.0 if (pmra is not None or pmdec is not None) else None,
               "otype": res.findtext("otype") or None, "source": "sesame"}
        if aliases := [a.text.strip() for a in res.iter("alias") if a.text and a.text.strip()]:
            out["aliases"] = aliases  # only with Sesame's I option (lookup_name)
        return out
    raise NotFound(f"could not resolve '{q}'")

async def resolve(q: str) -> dict:
    q = q.strip()
    if (c := parse_coordinates(q)) is not None:
        return {"name": q, "ra": c[0], "dec": c[1], "pmra": None, "pmdec": None, "plx": None, "epoch": None, "otype": None, "source": "coordinates"}
    if (hit := _resolve_mem.get(key := q.lower())) is not None: return hit
    out = await _sesame(q); _resolve_mem.put(key, out)
    return out

_lookup_mem = cache.TTLCache(config.RESOLVE_TTL_S, maxsize=2048)
_lookup_miss = cache.TTLCache(getattr(config, "SEARCH_MISS_TTL_S", 3600.0), maxsize=4096)
_lookup_flight = cache.SingleFlight()

async def lookup_name(q: str) -> dict:
    """Like `resolve`, for the search box (object framework section 24): names only, with SIMBAD's aliases
    (Sesame's I option) so the answer can be matched to a bundled record or a star key, and a "not found"
    remembered for SEARCH_MISS_TTL_S, because the box asks while the name is still being typed."""
    q = q.strip(); key = q.lower()
    if (hit := _lookup_mem.get(key)) is not None: return hit
    if _lookup_miss.get(key): raise NotFound(f"could not resolve '{q}'")
    async def ask():
        try: out = await _sesame(q, aliases=True, timeout=getattr(config, "SEARCH_REMOTE_TIMEOUT_S", None), attempts=1)
        except NotFound:
            _lookup_miss.put(key, True); raise
        _lookup_mem.put(key, out)
        return out
    return await _lookup_flight.run(key, ask)

_SESAME_OPTS = re.compile(r"/-o([A-Za-z]*)/")

def _with_aliases(base: str) -> str:
    """A Sesame URL ('…/nph-sesame/-oxp/S') with the I option, which lists every identifier."""
    if not (m := _SESAME_OPTS.search(base)): return base
    return base if "I" in m.group(1) else base[:m.start()] + f"/-o{m.group(1)}I/" + base[m.end():]

async def _sesame(q: str, *, aliases: bool = False, timeout: float | None = None, attempts: int | None = None) -> dict:
    """Ask Sesame at CDS, then each mirror in SESAME_URLS, moving on only after an upstream failure.
    "Not found" from a working Sesame is an answer and is raised at once. `mirror` names the host that answered."""
    urls, last = getattr(config, "SESAME_URLS", None) or (config.SESAME_URL,), None
    for base in urls:
        url = _with_aliases(base) if aliases else base
        try: out = parse_sesame(await get_text(f"{url}?{quote(q)}", what="Sesame", timeout=timeout, attempts=attempts), q)
        except NotFound: raise
        except (UpstreamError, ET.ParseError) as e:
            last = e
            log.warning("Sesame at %s failed (%s)%s", urlsplit(base).netloc, e, "; trying the next mirror" if base != urls[-1] else "")
            continue
        out["mirror"] = urlsplit(base).netloc
        return out
    raise last if isinstance(last, UpstreamError) else UpstreamError(f"Sesame: {last}")

def _catalog_key(cat: str, ra: float, dec: float, radius: float) -> str:
    return cache.key_hash(cat, f"{ra:.6f}", f"{dec:.6f}", f"{radius:.5f}")

async def catalog(cat: str, ra: float, dec: float, radius: float) -> list[dict]:
    if cat not in _CAT_SPEC: raise ValueError("cat must be 'gaia' or 'catwise'")
    if (hit := cache.get_json("catalog", key := _catalog_key(cat, ra, dec, radius), ttl=config.CATALOG_TTL_S)) is not None: return hit
    url_attr, adql_attr, irsa, what = _CAT_SPEC[cat]
    rows = await tap_csv(getattr(config, url_attr), getattr(config, adql_attr).format(ra=ra, dec=dec, r=radius),
                         irsa=irsa, what=what, timeout=config.CATALOG_READ_TIMEOUT_S, attempts=config.CATALOG_RETRY_ATTEMPTS)
    if cat == "gaia":
        out = [{"id": r.get("source_id"), "ra": _num(r.get("ra")), "dec": _num(r.get("dec")), "pmra": _num(r.get("pmra")),
                "pmdec": _num(r.get("pmdec")), "plx": _num(r.get("parallax")), "mag": _num(r.get("phot_g_mean_mag")), "epoch": 2016.0} for r in rows]
    else:
        out = [{"id": (r.get("source_name") or "").strip(), "ra": _num(r.get("ra")), "dec": _num(r.get("dec")),
                "pmra": None if (p := _num(r.get("pmra"))) is None else p * 1000.0,
                "pmdec": None if (p := _num(r.get("pmdec"))) is None else p * 1000.0, "plx": None,
                "mag": _num(r.get("w2mpro_pm")), "epoch": None if (m := _num(r.get("meanobsmjd"))) is None else round(mjd_to_jyear(m), 4)} for r in rows]
    out = [s for s in out if s["ra"] is not None and s["dec"] is not None]
    cache.put_json("catalog", key, out)
    return out

def cached_catalog(cat: str, ra: float, dec: float, radius: float) -> list[dict] | None:
    return cache.get_json("catalog", _catalog_key(cat, ra, dec, radius), ttl=config.CATALOG_TTL_S)

def recently_failed(cat: str, ra: float, dec: float, radius: float) -> bool:
    return cache.recently_failed(_failed, _catalog_key(cat, ra, dec, radius), config.CATALOG_FAIL_TTL_S)

def catalog_task(cat: str, ra: float, dec: float, radius: float) -> asyncio.Task:
    key = _catalog_key(cat, ra, dec, radius)
    if (task := _inflight.get(key)) is not None and not task.done(): return task
    task = _inflight[key] = asyncio.ensure_future(catalog(cat, ra, dec, radius))
    def _done(t: asyncio.Task, key=key, cat=cat) -> None:
        if _inflight.get(key) is t: _inflight.pop(key, None)
        if not t.cancelled():
            if (e := t.exception()) is not None:
                _failed[key] = time.monotonic()
                log.warning("%s catalogue query failed (%s: %s); not retried for %.0f s", cat, type(e).__name__, e, config.CATALOG_FAIL_TTL_S)
            else: _failed.pop(key, None)
    task.add_done_callback(_done)
    return task

async def prior_catalog(cat: str, ra: float, dec: float, radius: float, wait: float | None = 0.0, *, ignore_failures: bool = False) -> list[dict] | None:
    if (hit := cached_catalog(cat, ra, dec, radius)) is not None: return hit
    if not ignore_failures and recently_failed(cat, ra, dec, radius): return None
    task = catalog_task(cat, ra, dec, radius)
    if wait is not None and wait <= 0: return None
    try: return await asyncio.wait_for(asyncio.shield(task), wait)
    except asyncio.TimeoutError: return None
    except asyncio.CancelledError:
        if task.cancelled() and not asyncio.current_task().cancelling(): return None
        raise
    except Exception:
        if ignore_failures and wait is None: raise
        return None

async def close() -> None:
    tasks = list(_inflight.values())
    for t in tasks: t.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)
    _inflight.clear(); _failed.clear()

__all__ = ["resolve", "lookup_name", "catalog", "parse_coordinates", "parse_sesame", "NotFound", "UpstreamError",
           "cached_catalog", "recently_failed", "catalog_task", "prior_catalog", "close"]
