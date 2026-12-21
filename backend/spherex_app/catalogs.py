"""Name/coordinate resolution (CDS Sesame) and reference catalogues (Gaia DR3, CatWISE2020)."""
from __future__ import annotations

import asyncio, logging, math, re, time, xml.etree.ElementTree as ET
from urllib.parse import quote, urlsplit

from astropy import units as u
from astropy.coordinates import Angle

from . import cache, config
from .archive import UpstreamError, get_text, plain_snippet, tap_csv
from .geometry import finite_float as _num, mjd_to_jyear

log = logging.getLogger(__name__)
_COORD_CHARS, _NUM = re.compile(r"^[\d\s:.,+\-hmsd°'\"′″]+$"), r"[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?"
_resolve_mem = cache.TTLCache(config.RESOLVE_TTL_S, maxsize=1024)
_inflight: dict[str, asyncio.Task] = {}
_failed: dict[str, float] = {}
_VIZIER_SPEC = {
    "gaia": ("I/355/gaiadr3", "Source,RA_ICRS,DE_ICRS,pmRA,pmDE,Plx,Gmag", "Gmag"),
    "catwise": ("II/365/catwise", "Name,RA_ICRS,DE_ICRS,pmRA,pmDE,W1mproPM,W2mproPM,MJD", "W2mproPM"),
    "2mass": ("II/246/out", "2MASS,RAJ2000,DEJ2000,Jmag,Hmag,Kmag,JD", "Kmag"),
}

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

def parse_vizier_tsv(text: str, what: str = "VizieR") -> list[dict]:
    if text.lstrip().startswith("<"):
        page = plain_snippet(text)
        raise UpstreamError(f"{what}: the service returned an error page" + (f" ({page})" if page else ""))
    lines = [ln for ln in text.splitlines() if ln.strip() and not ln.startswith("#")]
    if not lines:
        return []
    dash = next((i for i in (1, 2) if i < len(lines) and set(lines[i].replace("\t", "").strip()) == {"-"}), None)
    if dash is None:
        raise UpstreamError(f"{what}: unexpected response ({plain_snippet(lines[0])})")
    cols = [c.strip() for c in lines[0].split("\t")]
    return [dict(zip(cols, (v.strip() for v in ln.split("\t")))) for ln in lines[dash + 1:]]

async def vizier_query(table: str, cols: str, *, ra: float | None = None, dec: float | None = None,
                       radius_deg: float | None = None, sort: str = "", max_rows: int = 50,
                       extra_params: dict | None = None, timeout: float | None = None,
                       attempts: int = 1, what: str | None = None) -> tuple[list[dict], str]:
    """Query a VizieR table via ASU-TSV across config.VIZIER_HOSTS with automatic mirror failover."""
    params: dict[str, str] = {"-source": table, "-out": cols, "-out.max": str(max_rows)}
    if ra is not None and dec is not None and radius_deg is not None:
        params["-c"] = f"{ra:.7f} {dec:+.7f}"
        params["-c.rd"] = f"{radius_deg:.6f}"
    if sort:
        params["-sort"] = sort
    if extra_params:
        params.update({str(k): str(v) for k, v in extra_params.items()})
    hosts = getattr(config, "VIZIER_HOSTS", ()) or ("vizier.cfa.harvard.edu",)
    last: UpstreamError | None = None
    for i, host in enumerate(hosts):
        label = f"{what or table} ({host})"
        try:
            text = await get_text(f"https://{host}/viz-bin/asu-tsv", params, irsa=False, what=label,
                                  timeout=timeout or config.CATALOG_READ_TIMEOUT_S, attempts=attempts)
            return parse_vizier_tsv(text, what=label), host
        except UpstreamError as e:
            last = e
            log.warning("%s failed (%s)%s", label, e, "; trying the next mirror" if i + 1 < len(hosts) else "")
    raise last if last is not None else UpstreamError(f"{what or table}: no VizieR mirrors configured")

def _catalog_mirrors(cat: str) -> list[tuple]:
    if cat == "gaia":
        mirrors: list[tuple] = [
            ("tap", config.GAIA_TAP_SYNC, config.GAIA_ADQL, False, None, "Gaia TAP"),
            ("tap", config.ARI_TAP_SYNC, config.GAIA_ADQL, False, {"MAXREC": "2000"}, "Gaia TAP (ARI)"),
            ("tap", config.GAVO_TAP_SYNC, config.GAIA_GAVO_ADQL, False, {"MAXREC": "2000"}, "Gaia TAP (GAVO)"),
        ]
    elif cat == "catwise":
        mirrors = [("tap", config.IRSA_TAP_SYNC, config.CATWISE_ADQL, True, None, "CatWISE TAP")]
    elif cat == "2mass":
        mirrors = [("tap", config.IRSA_TAP_SYNC, config.TWOMASS_ADQL, True, None, "2MASS TAP")]
    else:
        raise ValueError("cat must be 'gaia', 'catwise', or '2mass'")
    table, cols, sort = _VIZIER_SPEC[cat]
    label = {"gaia": "Gaia", "catwise": "CatWISE", "2mass": "2MASS"}[cat]
    for host in getattr(config, "VIZIER_HOSTS", ()):
        mirrors.append(("vizier", host, table, cols, sort, f"{label} VizieR ({host})"))
    return mirrors

def _parse_catalog_rows(cat: str, rows: list[dict]) -> list[dict]:
    if cat == "gaia":
        out = [{"id": (r.get("source_id") or r.get("Source") or "").strip() or None,
                "ra": _num(r.get("ra") if "ra" in r else r.get("RA_ICRS")),
                "dec": _num(r.get("dec") if "dec" in r else r.get("DE_ICRS")),
                "pmra": _num(r.get("pmra") if "pmra" in r else r.get("pmRA")),
                "pmdec": _num(r.get("pmdec") if "pmdec" in r else r.get("pmDE")),
                "plx": _num(r.get("parallax") if "parallax" in r else r.get("Plx")),
                "mag": _num(r.get("phot_g_mean_mag") if "phot_g_mean_mag" in r else r.get("Gmag")),
                "epoch": 2016.0} for r in rows]
    elif cat == "catwise":
        out = [{"id": (r.get("source_name") or r.get("Name") or "").strip(),
                "ra": _num(r.get("ra") if "ra" in r else r.get("RA_ICRS")),
                "dec": _num(r.get("dec") if "dec" in r else r.get("DE_ICRS")),
                "pmra": None if (p := _num(r.get("pmra") if "pmra" in r else r.get("pmRA"))) is None else p * 1000.0,
                "pmdec": None if (p := _num(r.get("pmdec") if "pmdec" in r else r.get("pmDE"))) is None else p * 1000.0,
                "plx": None,
                "mag": _num(r.get("w2mpro_pm") if "w2mpro_pm" in r else r.get("W2mproPM")),
                "epoch": None if (m := _num(r.get("meanobsmjd") if "meanobsmjd" in r else r.get("MJD"))) is None else round(mjd_to_jyear(m), 4)} for r in rows]
    else:
        out = [{"id": (r.get("designation") or r.get("2MASS") or "").strip(),
                "ra": _num(r.get("ra") if "ra" in r else r.get("RAJ2000")),
                "dec": _num(r.get("dec") if "dec" in r else r.get("DEJ2000")),
                "pmra": None, "pmdec": None, "plx": None,
                "mag": _num(r.get("k_m") if "k_m" in r else r.get("Kmag")),
                "j_mag": _num(r.get("j_m") if "j_m" in r else r.get("Jmag")),
                "h_mag": _num(r.get("h_m") if "h_m" in r else r.get("Hmag")),
                "k_mag": _num(r.get("k_m") if "k_m" in r else r.get("Kmag")),
                "epoch": None if (jd := _num(r.get("jdate") if "jdate" in r else r.get("JD"))) is None else round(mjd_to_jyear(jd - 2400000.5), 4)} for r in rows]
    return [s for s in out if s["ra"] is not None and s["dec"] is not None]

async def _fetch_mirror(mirror: tuple, ra: float, dec: float, radius: float) -> list[dict]:
    kind = mirror[0]
    if kind == "tap":
        _, url, adql, irsa, extra, what = mirror
        kw = {"timeout": config.CATALOG_READ_TIMEOUT_S, "attempts": config.CATALOG_RETRY_ATTEMPTS}
        if extra is not None:
            kw["extra"] = extra
        return await tap_csv(url, adql.format(ra=ra, dec=dec, r=radius), irsa=irsa, what=what, **kw)
    _, host, table, cols, sort, what = mirror
    text = await get_text(f"https://{host}/viz-bin/asu-tsv",
                          {"-source": table, "-c": f"{ra:.7f} {dec:+.7f}", "-c.rd": f"{radius:.6f}",
                           "-out": cols, "-out.max": "2000", "-sort": sort},
                          irsa=False, what=what, timeout=config.CATALOG_READ_TIMEOUT_S, attempts=config.CATALOG_RETRY_ATTEMPTS)
    return parse_vizier_tsv(text, what=what)

async def catalog(cat: str, ra: float, dec: float, radius: float) -> list[dict]:
    mirrors = _catalog_mirrors(cat)
    if (hit := cache.get_json("catalog", key := _catalog_key(cat, ra, dec, radius), ttl=config.CATALOG_TTL_S)) is not None: return hit
    last: UpstreamError | None = None
    for i, mirror in enumerate(mirrors):
        try:
            rows = await _fetch_mirror(mirror, ra, dec, radius)
        except UpstreamError as e:
            last = e
            log.warning("%s failed (%s)%s", mirror[-1], e, "; trying the next mirror" if i + 1 < len(mirrors) else "")
            continue
        out = _parse_catalog_rows(cat, rows)
        cache.put_json("catalog", key, out)
        return out
    raise last if last is not None else UpstreamError(f"{cat}: no mirrors configured")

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

__all__ = ["resolve", "lookup_name", "catalog", "parse_coordinates", "parse_sesame", "parse_vizier_tsv",
           "vizier_query", "NotFound", "UpstreamError",
           "cached_catalog", "recently_failed", "catalog_task", "prior_catalog", "close"]
