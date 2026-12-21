"""Object search for the sky page's search box (docs/object-framework.md section 24).

Two halves, so the box can answer at once and then add what only the network knows:

* `suggest` (local, instant): every name and designation of the bundled datasets (galaxies, nebulae,
  clusters, exoplanets and their host stars, black holes), the named bright stars of the sky page, and
  the Sun, Moon and planets, whose positions are computed for the requested date.
* `lookup` (remote): CDS Sesame for the exact name typed (any object SIMBAD knows), and IMCCE SsODNet
  for asteroids, comets and dwarf planets by name. A Sesame answer that is one of the bundled records
  comes back as that record, so the 3D view can select it.
* `place` (remote): where a small body found by `lookup` is at a date, from the SkyBoT resolver. Its
  id is made the same way as the /api/objects SkyBoT records' ids (objects_live.skybot_record).

Every result carries `select`: the ids the 3D view tries in order to select the object (a record id,
a star key such as `gdr3:…` or `hip:…`). An empty list means the object is not one the 3D view draws.
"""

from __future__ import annotations

import asyncio
import bisect
import json
import logging
import math
import re
import threading
import unicodedata
from dataclasses import dataclass, field
from pathlib import Path

from . import cache, catalogs, config, objects_live, objects_static
from .archive import UpstreamError, get_text

log = logging.getLogger(__name__)

MPC_TO_PC = 1e6
AU_TO_PC = 1.0 / 206264.806

# Kinds the search groups and ranks; the order breaks ties between equally good matches.
KIND_ORDER = ("sun", "planet", "moon", "dwarf_planet", "star", "nebula", "cluster", "galaxy",
              "black_hole", "exoplanet", "asteroid", "comet", "object")
_KIND_RANK = {k: i for i, k in enumerate(KIND_ORDER)}

# Greek letters as people type them ("eps Indi", "epsilon Indi") and as SIMBAD writes them ("eps Ind").
_GREEK = {"α": "alpha", "β": "beta", "γ": "gamma", "δ": "delta", "ε": "epsilon", "ζ": "zeta", "η": "eta",
          "θ": "theta", "ι": "iota", "κ": "kappa", "λ": "lambda", "μ": "mu", "ν": "nu", "ξ": "xi",
          "ο": "omicron", "π": "pi", "ρ": "rho", "σ": "sigma", "τ": "tau", "υ": "upsilon", "φ": "phi",
          "χ": "chi", "ψ": "psi", "ω": "omega"}
_GREEK_ABBR = {"alf": "alpha", "bet": "beta", "gam": "gamma", "del": "delta", "eps": "epsilon",
               "zet": "zeta", "the": "theta", "iot": "iota", "kap": "kappa", "lam": "lambda",
               "omi": "omicron", "sig": "sigma", "ups": "upsilon", "ome": "omega"}
_WORD = re.compile(r"[^\W_]+", re.UNICODE)


def norm(s: str) -> str:
    """The form names are compared in: lower case, accents and punctuation gone, spaces gone, Greek
    letters and SIMBAD's Greek abbreviations spelled out. "M 42", "m42" and "M42" are the same key."""
    s = unicodedata.normalize("NFKD", str(s or "")).lower()
    s = "".join(_GREEK.get(c, c) for c in s if not unicodedata.combining(c))
    return "".join(_GREEK_ABBR.get(w, w) for w in _WORD.findall(s))


def _word_keys(s: str) -> list[str]:
    """Keys for each word after the first: "Orion Nebula" -> ["nebula"], so "nebula" finds it."""
    s = unicodedata.normalize("NFKD", str(s or "")).lower()
    s = "".join(_GREEK.get(c, c) for c in s if not unicodedata.combining(c))
    words = [_GREEK_ABBR.get(w, w) for w in _WORD.findall(s)]
    return ["".join(words[i:]) for i in range(1, len(words))]


@dataclass(slots=True)
class Entry:
    id: str
    kind: str
    name: str
    names: tuple[str, ...]          # designations other than the name
    ra: float | None                # degrees, ICRS; None for the solar-system bodies (computed per date)
    dec: float | None
    dist_pc: float | None
    mag: float | None
    source: str                     # "catalogue" | "ephemeris" | "bright-stars"
    host: str | None = None
    select: tuple[str, ...] = field(default_factory=tuple)
    famous: bool = False            # ranked first among equally good matches (see `_mark_famous`)


# --- the local index -------------------------------------------------------------------------

def _dist_pc(pos: dict) -> float | None:
    d = pos.get("dist") if isinstance(pos, dict) else None
    if not isinstance(d, dict):
        return None
    v = d.get("v")
    if not isinstance(v, (int, float)) or not math.isfinite(v) or v <= 0:
        return None
    return float(v) * (MPC_TO_PC if d.get("unit") == "Mpc" else 1.0)


def _mag(rec: dict) -> float | None:
    m = (rec.get("render") or {}).get("mag")
    return float(m) if isinstance(m, (int, float)) and math.isfinite(m) else None


def _entries_from_dataset(ds: objects_static.Dataset) -> list[Entry]:
    return entries_from_records([r for t in ds.manifest["tiles"] for r in objects_static._read_tile(ds, t)])


def entries_from_records(recs: list[dict]) -> list[Entry]:
    """Index entries for schema records. A record without RA/Dec of its own (an exoplanet, a black hole in
    a binary) takes its host's, when the host is among `recs`; otherwise it is left out."""
    by_id = {r["id"]: r for r in recs}
    out = []
    for r in recs:
        pos = r.get("position") or {}
        ra, dec, dist = pos.get("ra"), pos.get("dec"), _dist_pc(pos)
        host = r.get("host") or r.get("parent")
        if not (isinstance(ra, (int, float)) and isinstance(dec, (int, float))):
            # an exoplanet, or a black hole in a binary: it sits at its host star
            h = by_id.get(host) if host else None
            hp = (h or {}).get("position") or {}
            ra, dec = hp.get("ra"), hp.get("dec")
            dist = dist or _dist_pc(hp)
            if not (isinstance(ra, (int, float)) and isinstance(dec, (int, float))):
                continue
        name = str(r.get("name") or r["id"])
        names = tuple(d for d in (r.get("designations") or []) if isinstance(d, str) and d and d != name)
        out.append(Entry(id=r["id"], kind=r["kind"], name=name, names=names, ra=float(ra), dec=float(dec),
                         dist_pc=dist, mag=_mag(r), source="catalogue", host=host, select=(r["id"],)))
    return out


def _entries_bright_stars(path: Path) -> list[Entry]:
    """The named bright stars of frontend/data/rewind-stars.json (XHIP): their 3D key is `hip:<n>`."""
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    f = data.get("fields") or []
    try:
        i_hip, i_ra, i_dec = f.index("hip"), f.index("ra_deg"), f.index("dec_deg")
    except ValueError:
        return []
    i_plx, i_v = (f.index(k) if k in f else None for k in ("plx_mas", "vmag"))
    names = data.get("names") or {}
    out = []
    for row in data.get("stars") or []:
        nm = names.get(str(row[i_hip]))
        if not nm:
            continue
        plx = row[i_plx] if i_plx is not None else None
        out.append(Entry(id=f"hip:{row[i_hip]}", kind="star", name=nm, names=(f"HIP {row[i_hip]}",),
                         ra=float(row[i_ra]), dec=float(row[i_dec]),
                         dist_pc=1000.0 / plx if isinstance(plx, (int, float)) and plx > 0 else None,
                         mag=row[i_v] if i_v is not None else None, source="bright-stars",
                         select=(f"hip:{row[i_hip]}",)))
    return out


def _entries_solar() -> list[Entry]:
    """The Sun, the Moon and the planets other than Earth (seen from Earth, Earth has no direction)."""
    bodies = [("ss:sun", "sun", "Sun")] + [(f"ss:{n.lower()}", "moon" if n == "Moon" else "planet", n)
                                          for n, _ in objects_live.PLANETS]
    return [Entry(id=i, kind=k, name=n, names=(f"NAIF {objects_live.NAIF[n]}",), ra=None, dec=None,
                  dist_pc=None, mag=None, source="ephemeris", select=(i,)) for i, k, n in bodies]


_MESSIER = re.compile(r"^M\s?\d{1,3}$")


def _mark_famous(entries: list[Entry], dso_path: Path) -> None:
    """Famous: the Sun, Moon and planets, the named bright stars, every Messier object, and the deep-sky
    objects the sky page labels (frontend/data/rewind-dso.json), whose label is also added as a name
    ("Galactic centre" finds Sgr A*). So "orion" puts the Orion Nebula before a dwarf galaxy named Orion."""
    by_id = {e.id: e for e in entries}
    try:
        dso = json.loads(dso_path.read_text(encoding="utf-8")).get("entries") or []
    except (OSError, ValueError, AttributeError):
        dso = []
    for d in dso:
        for rid in d.get("ids") or []:
            e = by_id.get(rid)
            if e is None:
                continue
            e.famous = True
            label = d.get("label")
            if isinstance(label, str) and label and norm(label) not in {norm(n) for n in (e.name, *e.names)}:
                e.names = (*e.names, label)
    for e in entries:
        if e.source in ("ephemeris", "bright-stars") or any(_MESSIER.match(n) for n in (e.name, *e.names)):
            e.famous = True


class NameIndex:
    """Sorted keys (normalised names, designations and their later words) for prefix search, and an
    exact-key map for matching a Sesame answer's aliases to a bundled record."""

    def __init__(self, entries: list[Entry]):
        self.entries = entries
        keys: list[tuple[str, int, int, str]] = []   # (key, entry index, how: 0 name, 1 designation, 2 word, the text)
        exact: dict[str, int] = {}
        for i, e in enumerate(entries):
            for how, text in [(0, e.name)] + [(1, d) for d in e.names]:
                k = norm(text)
                if not k:
                    continue
                keys.append((k, i, how, text))
                # the first record to claim a key keeps it (datasets load in a fixed order)
                exact.setdefault(k, i)
                for w in _word_keys(text):
                    if len(w) >= 2:
                        keys.append((w, i, 2, text))
        keys.sort()
        self.keys = keys
        self._k = [k[0] for k in keys]
        self.exact = exact

    def by_key(self, text: str) -> Entry | None:
        i = self.exact.get(norm(text))
        return self.entries[i] if i is not None else None

    def search(self, q: str, limit: int = 8) -> list[tuple[Entry, str, int]]:
        """Best matches for `q`: (entry, the text that matched, tier). Tiers: 0 the whole name or a whole
        designation, 1 the start of the name, 2 the start of a designation, 3 the start of a later word,
        4 anywhere (only when the first four found too few). One result per object."""
        n = norm(q)
        if not n:
            return []
        best: dict[int, tuple[int, str]] = {}

        def offer(i: int, tier: int, text: str) -> None:
            if i not in best or tier < best[i][0]:
                best[i] = (tier, text)

        lo = bisect.bisect_left(self._k, n)
        hi = bisect.bisect_left(self._k, n + "￿")
        for k, i, how, text in self.keys[lo:hi]:
            if k == n and how < 2:
                offer(i, 0, text)
            else:
                offer(i, (1, 2, 3)[how], text)
        if len(best) < limit and len(n) >= 3:
            for k, i, how, text in self.keys:
                if how < 2 and n in k:
                    offer(i, 4, text)

        def rank(item):
            # a whole name and the start of a name count as one tier, inside which famous objects come first
            i, (tier, text) = item
            e = self.entries[i]
            return (max(tier, 1), not e.famous, tier, _KIND_RANK.get(e.kind, 99),
                    e.mag if e.mag is not None else 99.0, len(e.name), e.name)
        out = sorted(best.items(), key=rank)[:limit]
        return [(self.entries[i], text, tier) for i, (tier, text) in out]


_index: NameIndex | None = None
_index_lock = threading.Lock()


def get_index() -> NameIndex:
    """Built once on first use (about 30,000 records, well under a second)."""
    global _index
    if _index is None:
        with _index_lock:
            if _index is None:
                entries = _entries_solar() + _entries_bright_stars(config.FRONTEND_DIR / "data" / "rewind-stars.json")
                for src in objects_static.discover_sources(config.OBJECTS_DIR):
                    try:
                        entries += _entries_from_dataset(objects_static.load_dataset(config.OBJECTS_DIR / src.id.split(":", 1)[1]))
                    except (objects_static.DatasetError, OSError, KeyError) as e:
                        log.warning("search: dataset %s left out of the index: %s", src.id, e)
                _mark_famous(entries, config.FRONTEND_DIR / "data" / "rewind-dso.json")
                _index = NameIndex(entries)
                log.info("search: indexed %d objects, %d keys", len(entries), len(_index.keys))
    return _index


def reset_index() -> None:
    """For tests that point config at other datasets."""
    global _index
    _index = None


# --- results -----------------------------------------------------------------------------------

_solar_mem = cache.TTLCache(3600.0, maxsize=64)


def _solar_geo(mjd: float) -> dict[str, dict]:
    """Geocentric RA/Dec and distance of the Sun, Moon and planets at `mjd`, keyed by record id."""
    key = round(mjd * 24.0)          # one computation per hour of the clock
    hit = _solar_mem.get(key)
    if hit is None:
        hit = {r["id"]: r["position"]["geo"] for r in objects_live.ephem_records(mjd) if r["position"].get("geo")}
        _solar_mem.put(key, hit)
    return hit


def _result(e: Entry, matched: str | None, mjd: float) -> dict:
    ra, dec, dist = e.ra, e.dec, e.dist_pc
    if e.source == "ephemeris":
        g = _solar_geo(mjd).get(e.id) or {}
        ra, dec = g.get("ra"), g.get("dec")
        dist = g["dist_au"] * AU_TO_PC if isinstance(g.get("dist_au"), (int, float)) else None
    out = {"id": e.id, "kind": e.kind, "name": e.name, "ra": ra, "dec": dec, "dist_pc": dist, "mag": e.mag,
           "source": e.source, "select": list(e.select)}
    if matched and norm(matched) != norm(e.name):
        out["matched"] = matched
    if e.host:
        out["host"] = e.host
    return out


def suggest(q: str, mjd: float, limit: int = 8) -> list[dict]:
    """The local matches for what is typed so far, best first."""
    return [_result(e, text, mjd) for e, text, _tier in get_index().search(q, limit)]


# --- Sesame (any object SIMBAD knows) ----------------------------------------------------------

# otype (SIMBAD's short object types) -> the search's kind; anything else is "object"
_OTYPE_KIND = (
    (re.compile(r"^(\*|.*\*$|V\*|PM\*|HV\*|Em\*|Be\*|WD\*|BD\*|LM\*|RG\*|AB\*|C\*|S\*|Pe\*|HB\*|Y\*O|Or\*|TT\*|Ae\*|"
                r"\*\*|EB\*|SB\*|El\*|bC\*|cC\*|dS\*|RR\*|Mi\*|LP\*|Ce\*|WR\*|OH\*|pA\*|post-AGB\*|"
                r"BS\*|RS\*|BY\*|Ro\*|Er\*|gD\*|SX\*|Ir\*|No\*|Sy\*|XB\*|LXB|HXB|CV\*|Pu\*|PSR|N\*|"
                r"s\*r|s\*y|s\*b|SN\*|BH|low-mass\*)$"), "star"),
    (re.compile(r"^(G|GiG|GiC|GiP|BiC|IG|PaG|SBG|bCG|H2G|LSB|AGN|SyG|Sy1|Sy2|Sy[12]|LIN|QSO|Bla|BLL|rG|EmG|LeG|"
                r"Galaxy|AG\?|G\?)$"), "galaxy"),
    (re.compile(r"^(ClG|GrG|CGG|SCG|PCG|C\?G|Gr\?)$"), "galaxy"),
    (re.compile(r"^(Cl\*|GlC|OpC|As\*|St\*|MGr|Cl\*\?|GlC\?)$"), "cluster"),
    (re.compile(r"^(PN|PN\?|HII|RNe|ISM|EmO|Cld|GNe|DNe|MoC|SNR|SNR\?|SFR|HVC|bub|cor|glb|sh|of\?|Neb)$"), "nebula"),
    (re.compile(r"^(Pl|Pl\?)$"), "exoplanet"),
)


def _otype_kind(otype: str | None) -> str:
    t = (otype or "").strip()
    for rx, k in _OTYPE_KIND:
        if rx.match(t):
            return k
    return "object"


_SIMBAD_PREFIX = re.compile(r"^(\*\*|\*|V\*|NAME|EM\*|Cl|\[.*?\])\s+")


def _display_name(oname: str, aliases: list[str]) -> str:
    """SIMBAD's common name ("NAME Vega") when there is one, else its main id without the star prefix
    ("* alf Lyr" -> "alf Lyr")."""
    for a in aliases:
        if a.startswith("NAME "):
            return a[5:].strip()
    return _SIMBAD_PREFIX.sub("", oname).strip() or oname


def _star_keys(aliases: list[str]) -> list[str]:
    """The 3D view's star keys among SIMBAD aliases: Gaia DR3 first, then Hipparcos."""
    out = []
    for a in aliases:
        m = re.fullmatch(r"Gaia DR3 (\d+)", a.strip())
        if m:
            out.append(f"gdr3:{m.group(1)}")
    for a in aliases:
        m = re.fullmatch(r"HIP (\d+)", a.strip())
        if m:
            out.append(f"hip:{m.group(1)}")
    return out


def _sep_deg(ra1: float, dec1: float, ra2: float, dec2: float) -> float:
    r = math.radians
    c = (math.sin(r(dec1)) * math.sin(r(dec2)) + math.cos(r(dec1)) * math.cos(r(dec2)) * math.cos(r(ra1 - ra2)))
    return math.degrees(math.acos(max(-1.0, min(1.0, c))))


# How far a bundled record may sit from Sesame's position and still be taken for the same object: stars
# move (epsilon Indi, 4.7"/yr, is 75" from its J2000 place at Gaia's 2016), extended objects have centres
# that catalogues put in different places.
_SAME_STAR_DEG, _SAME_EXTENDED_DEG = 3.0 / 60.0, 0.5


def sesame_result(s: dict, mjd: float) -> dict:
    """One /api/search/remote row from a Sesame answer (catalogs.lookup_name). A bundled record named by
    any of SIMBAD's aliases, at about the same place, comes back as that record, with Sesame as an extra
    source; `matched` then gives the name SIMBAD knows it by when the record's differs ("M 4" for Collinder 302)."""
    idx = get_index()
    aliases = [a for a in (s.get("aliases") or []) if isinstance(a, str)]
    display = _display_name(s.get("name") or "", aliases)
    stripped = [_SIMBAD_PREFIX.sub("", a).strip() for a in [s.get("name") or ""] + aliases]
    for text in stripped:
        e = idx.by_key(text)
        if e is None or e.source == "ephemeris":
            continue
        tol = _SAME_STAR_DEG if e.kind in ("star", "exoplanet") else _SAME_EXTENDED_DEG
        if _sep_deg(e.ra, e.dec, s["ra"], s["dec"]) > tol:
            continue                                  # the same name for another object (a catalogue's generic id)
        out = _result(e, display, mjd)
        out["source"] = f"{e.source}+sesame"
        return out
    kind = _otype_kind(s.get("otype"))
    plx = s.get("plx")
    stars = _star_keys(aliases) if kind == "star" else []
    return {"id": f"sesame:{s.get('name')}", "kind": kind, "name": display,
            "ra": s["ra"], "dec": s["dec"], "pmra": s.get("pmra"), "pmdec": s.get("pmdec"), "epoch": s.get("epoch"),
            "plx": plx, "dist_pc": 1000.0 / plx if isinstance(plx, (int, float)) and plx > 0 else None,
            "mag": None, "otype": s.get("otype"), "source": "sesame", "select": stars}


# --- SsODNet (asteroids, comets, dwarf planets by name) ----------------------------------------

_SSO_TYPES = {"Asteroid": "asteroid", "Comet": "comet", "Dwarf Planet": "dwarf_planet"}
_sso_mem = cache.TTLCache(config.RESOLVE_TTL_S, maxsize=512)


_SSO_OFFSET = 20_000_000          # SsODNet also lists a numbered asteroid as 2e7 + its number ("20082332")


def _mp_number(aliases: list[str]) -> int | None:
    """The minor-planet number among SsODNet aliases: the smallest all-digit one ("00004", "4",
    "20000004" -> 4)."""
    nums = [int(a) for a in aliases if re.fullmatch(r"\d+", a or "")]
    if not nums:
        return None
    n = min(nums)
    return n - _SSO_OFFSET if n > _SSO_OFFSET else n


def _sso_matches(q: str, d: dict) -> bool:
    """Whether a SsODNet hit starts with what was typed (its name, title or an alias, or a later word of
    them). The service also returns loose matches ("NGC 6543" -> 2002 TK180), which are dropped."""
    n = norm(q)
    texts = [d.get("name"), d.get("title"), *(d.get("aliases") or [])]
    return any(isinstance(t, str) and (norm(t).startswith(n) or any(w.startswith(n) for w in _word_keys(t)))
               for t in texts)


def sso_result(d: dict) -> dict | None:
    """One row from a SsODNet quaero hit, or None for what the 3D view does not draw (spacecraft,
    satellites, exoplanets). Ids follow objects_live.skybot_record: comet:<designation>, mp:<number>,
    or mp:<name> for an unnumbered asteroid. The name is SsODNet's title ("1P/Halley", "(1) Ceres").
    The position comes later, from `place`."""
    kind = _SSO_TYPES.get(d.get("type"))
    if kind is None or d.get("system") not in (None, "Sun"):
        return None
    name, aliases = str(d.get("name") or "").strip(), [str(a) for a in d.get("aliases") or []]
    if not name:
        return None
    label = str(d.get("title") or "").strip() or name
    number = _mp_number(aliases) if kind != "comet" else None
    if number in objects_live.DWARF_PLANET_NUMBERS:
        kind = "dwarf_planet"
    if kind == "comet":
        rid, resolve_as = f"comet:{objects_live.comet_designation(name)}", name
    elif number is not None:
        rid, resolve_as = f"mp:{number}", str(number)
    else:
        rid, resolve_as = f"mp:{name}", name
    return {"id": rid, "kind": kind, "name": label, "ra": None, "dec": None, "dist_pc": None, "mag": None,
            "source": "ssodnet", "select": [rid], "resolve": resolve_as}


async def _ssodnet(q: str) -> list[dict]:
    key = norm(q)
    hit = _sso_mem.get(key)
    if hit is not None:
        return hit
    text = await get_text(config.SSODNET_SEARCH_URL, {"q": f"{q.strip()}*", "limit": "12"},
                          what="SsODNet", timeout=config.SEARCH_REMOTE_TIMEOUT_S, attempts=1)
    try:
        data = json.loads(text)
    except ValueError as e:
        raise UpstreamError(f"SsODNet returned non-JSON: {text[:120]!r}") from e
    hits = [d for d in data.get("data") or [] if isinstance(d, dict) and _sso_matches(q, d)]
    out = [r for r in (sso_result(d) for d in hits) if r][:6]
    _sso_mem.put(key, out)
    return out


# --- JPL SBDB (fallback for SsODNet) ------------------------------------------------------------

_sbdb_mem = cache.TTLCache(config.RESOLVE_TTL_S, maxsize=512)


def _sbdb_row(des: str, fullname: str, is_comet: bool) -> dict | None:
    des, label = str(des or "").strip(), str(fullname or "").strip() or str(des or "").strip()
    if not des:
        return None
    if is_comet or objects_live._COMET_NAME.match(des) or objects_live._COMET_NAME.match(label):
        cd = objects_live.comet_designation(des if objects_live._COMET_NAME.match(des) else label)
        rid, kind, resolve_as = f"comet:{cd}", "comet", cd
    elif re.fullmatch(r"\d+", des):
        num = int(des)
        kind = "dwarf_planet" if num in objects_live.DWARF_PLANET_NUMBERS else "asteroid"
        rid, resolve_as = f"mp:{num}", str(num)
    else:
        rid, kind, resolve_as = f"mp:{des}", "asteroid", des
    return {"id": rid, "kind": kind, "name": label, "ra": None, "dec": None, "dist_pc": None, "mag": None,
            "source": "jpl-sbdb", "select": [rid], "resolve": resolve_as}


def parse_sbdb(text: str) -> list[dict]:
    """Parse JPL SBDB JSON (HTTP 200 single `object`, HTTP 300 multiple `list`, or not-found message)."""
    data = json.loads(text)
    if not isinstance(data, dict):
        raise ValueError("JPL SBDB returned unexpected JSON")
    if isinstance(obj := data.get("object"), dict):
        kind_code = str(obj.get("kind") or "").lower()
        row = _sbdb_row(obj.get("des") or "", obj.get("fullname") or "", kind_code.startswith("c"))
        return [row] if row else []
    if isinstance(lst := data.get("list"), list):
        out = []
        for item in lst[:6]:
            if isinstance(item, dict) and (row := _sbdb_row(item.get("pdes") or "", item.get("name") or "", False)):
                out.append(row)
        return out
    return []


async def _jpl_sbdb(q: str) -> list[dict]:
    key = norm(q)
    if (hit := _sbdb_mem.get(key)) is not None:
        return hit
    text = await get_text(config.JPL_SBDB_URL, {"sstr": q.strip()},
                          what="JPL SBDB", timeout=config.SEARCH_REMOTE_TIMEOUT_S, attempts=1)
    try:
        out = parse_sbdb(text)
    except ValueError as e:
        raise UpstreamError(f"JPL SBDB returned non-JSON: {text[:120]!r}") from e
    _sbdb_mem.put(key, out)
    return out


# --- lookup and place ---------------------------------------------------------------------------

async def lookup(q: str, mjd: float) -> dict:
    """Sesame and SsODNet (with JPL SBDB fallback) side by side; each failure is reported and the other's rows still come back."""
    q = q.strip()

    async def sesame():
        try:
            s = await catalogs.lookup_name(q)
        except catalogs.NotFound:
            return []
        return [sesame_result(s, mjd)]

    async def sso_with_fallback():
        try:
            return await _ssodnet(q)
        except (UpstreamError, OSError, ValueError, asyncio.TimeoutError) as e:
            log.info("search: ssodnet failed for %r (%s); trying JPL SBDB", q, e)
            try:
                return await _jpl_sbdb(q)
            except Exception:  # noqa: BLE001
                raise e

    jobs = {"sesame": sesame(), "ssodnet": sso_with_fallback()}
    res = await asyncio.gather(*jobs.values(), return_exceptions=True)
    results, errors = [], {}
    for name, r in zip(jobs, res):
        if isinstance(r, BaseException):
            if not isinstance(r, (UpstreamError, OSError, ValueError, asyncio.TimeoutError)):
                raise r
            errors[name] = str(r) or type(r).__name__
            log.info("search: %s failed for %r: %s", name, q, r)
        else:
            results += r
    seen, uniq = set(), []
    for r in results:
        if r["id"] not in seen:
            seen.add(r["id"])
            uniq.append(r)
    return {"q": q, "results": uniq, "errors": errors}


_place_mem = cache.TTLCache(3600.0, maxsize=256)


def parse_resolver(text: str) -> list[dict]:
    """The SkyBoT resolver's JSON (`-mime=json`): [{"Num", "Name", "RA (deg)", "DEC (deg)", "Class",
    "VMag (mag)", "Err (arcsec)"}]. "Num" is "-" for an unnumbered asteroid and the periodic number
    ("1P") for a comet. An empty body means no object of that name. Raises ValueError otherwise."""
    text = (text or "").strip()
    if not text:
        return []
    data = json.loads(text)
    if isinstance(data, dict):
        flag = data.get("flag")
        if isinstance(flag, (int, float)) and not isinstance(flag, bool) and flag < 0:
            raise ValueError(f"SkyBoT error: {str(data.get('message') or 'flag ' + str(flag)).strip()[:200]}")
        data = data.get("data") or []
    out = []
    for r in data if isinstance(data, list) else []:
        try:
            ra, dec = float(r["RA (deg)"]), float(r["DEC (deg)"])
        except (KeyError, TypeError, ValueError):
            continue
        if not (math.isfinite(ra) and math.isfinite(dec)):
            continue
        num = r.get("Num")
        try:
            num = int(num) if num not in (None, "", "-") else None
        except (TypeError, ValueError):
            num = None                                   # "1P": the comet's number is in its name
        try:
            vmag = float(r.get("VMag (mag)"))
            vmag = vmag if math.isfinite(vmag) else None
        except (TypeError, ValueError):
            vmag = None
        out.append({"number": num, "name": str(r.get("Name") or "").strip(), "class": r.get("Class"),
                    "ra": ra % 360.0, "dec": dec, "vmag": vmag})
    return out


def _horizons_command(name: str) -> str:
    s = name.strip()
    if re.fullmatch(r"\d+", s):
        return f"'{s};'"
    if objects_live._COMET_NAME.match(s) or re.fullmatch(r"\d+[PDI]", s):
        desig = objects_live.comet_designation(s) if "/" in s else s
        return f"'DES={desig};CAP;'"
    return f"'DES={s};'"


def parse_horizons_ephem(text: str) -> dict | None:
    """Parse JPL Horizons observer CSV JSON for one epoch (QUANTITIES='1,9,20', ANG_FORMAT='DEG')."""
    text = (text or "").strip()
    if not text:
        return None
    data = json.loads(text)
    if not isinstance(data, dict):
        raise ValueError("JPL Horizons returned unexpected JSON")
    res = str(data.get("result") or "")
    if not res or "No matches found" in res or "Multiple major-bodies" in res or "Matching small-bodies" in res:
        return None
    label = ""
    if (m := re.search(r"Target body name:\s*(.+?)(?:\s+\{source:|\r?\n)", res)):
        label = m.group(1).strip()
    header, row_line, in_soe = None, None, False
    for ln in res.splitlines():
        if "$$SOE" in ln:
            in_soe = True; continue
        if "$$EOE" in ln:
            break
        if in_soe and ln.strip():
            row_line = ln; break
        if "Date__(UT)" in ln and "R.A._(ICRF)" in ln:
            header = [c.strip() for c in ln.split(",")]
    if not header or not row_line:
        return None
    vals = [c.strip() for c in row_line.split(",")]
    cols = dict(zip(header, vals))
    try:
        ra, dec = float(cols["R.A._(ICRF)"]), float(cols["DEC_(ICRF)"])
    except (KeyError, ValueError):
        return None
    if not (math.isfinite(ra) and math.isfinite(dec)):
        return None
    vmag = None
    for k in ("APmag", "T-mag"):
        if k in cols:
            try:
                v = float(cols[k])
                if math.isfinite(v):
                    vmag = v; break
            except ValueError:
                pass
    dg = None
    if "delta" in cols:
        try:
            d = float(cols["delta"])
            if math.isfinite(d) and d > 0:
                dg = d
        except ValueError:
            pass
    num, body_name = None, label
    if not objects_live._COMET_NAME.match(label) and (m := re.match(r"^(\d+)\s+(.+?)(?:\s+\([^)]*\))?$", label)):
        num, body_name = int(m.group(1)), m.group(2).strip()
    return {"number": num, "name": body_name, "class": "Comet" if objects_live._COMET_NAME.match(label) else None,
            "ra": ra % 360.0, "dec": dec, "vmag": vmag, "dg_au": dg}


async def _horizons_place(name: str, jd: float) -> dict | None:
    text = await get_text(
        config.JPL_HORIZONS_URL,
        {"format": "json", "COMMAND": _horizons_command(name), "OBJ_DATA": "NO", "MAKE_EPHEM": "YES",
         "EPHEM_TYPE": "OBSERVER", "CENTER": "'500@399'", "TLIST": f"'{jd:.6f}'",
         "QUANTITIES": "'1,9,20'", "ANG_FORMAT": "'DEG'", "CSV_FORMAT": "YES"},
        what="JPL Horizons", timeout=config.SEARCH_REMOTE_TIMEOUT_S, attempts=1)
    try:
        return parse_horizons_ephem(text)
    except ValueError as e:
        raise UpstreamError(str(e)) from e


def _placed_result(o: dict, mjd: float, source: str) -> dict:
    kind = objects_live.classify(o)
    number, raw = o.get("number"), (o.get("name") or "").strip()
    if kind == "comet" and raw:
        rid, label = f"comet:{objects_live.comet_designation(raw)}", raw
    elif number is not None:
        rid, label = f"mp:{number}", f"({number}) {raw}" if raw and raw != str(number) else str(number)
    else:
        rid, label = f"mp:{raw}", raw
    vmag = o.get("vmag")
    return {"id": rid, "kind": kind, "name": label, "ra": o["ra"], "dec": o["dec"], "dist_pc": None,
            "mag": None if (kind == "comet" and vmag == 0.0) else vmag, "source": source, "select": [rid], "mjd": mjd}


async def place(name: str, mjd: float) -> dict:
    """Where a small body is at `mjd`, seen from the geocentre (SkyBoT resolver, falling back to JPL Horizons).
    The id matches the one /api/objects gives the same object's SkyBoT record. Raises NotFound or UpstreamError."""
    jd = mjd + objects_live.SKYBOT_JD_OFFSET
    key = (name.strip().lower(), round(jd, 3))
    hit = _place_mem.get(key)
    if hit is not None:
        return hit
    skybot_err: Exception | None = None
    objs: list[dict] = []
    try:
        text = await get_text(config.SKYBOT_RESOLVER_URL,
                              {"-ep": f"{jd:.5f}", "-name": name.strip(), "-mime": "json", "-observer": "500"},
                              what="SkyBoT resolver", timeout=config.SEARCH_REMOTE_TIMEOUT_S, attempts=2)
        objs = parse_resolver(text)
    except (UpstreamError, ValueError, OSError, asyncio.TimeoutError) as e:
        skybot_err = e if isinstance(e, UpstreamError) else UpstreamError(str(e))
        log.info("search: SkyBoT resolver failed for %r (%s); trying JPL Horizons", name, e)
    if objs:
        out = _placed_result(objs[0], mjd, "skybot")
        _place_mem.put(key, out)
        return out
    try:
        hor = await _horizons_place(name, jd)
    except (UpstreamError, OSError, asyncio.TimeoutError) as e:
        if skybot_err is not None:
            raise skybot_err from e
        raise
    if hor is not None:
        out = _placed_result(hor, mjd, "jpl-horizons")
        _place_mem.put(key, out)
        return out
    if skybot_err is not None:
        raise skybot_err
    raise catalogs.NotFound(f"could not place '{name}'")


__all__ = ["Entry", "NameIndex", "entries_from_records", "get_index", "lookup", "norm", "parse_resolver", "place",
           "reset_index", "sesame_result",
           "sso_result", "suggest"]
