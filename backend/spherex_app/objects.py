"""Object framework for the 3D view: record schema, validator, and /api/objects merge."""
from __future__ import annotations

import asyncio, logging, math, re, time
from dataclasses import dataclass
from typing import Any, Awaitable, Callable

from astropy.time import Time

from . import config
from .geometry import angsep_deg

log = logging.getLogger(__name__)
SCHEMA = "space-maps.objects/1"
TILE_FORMAT, TILE_FORMAT_2 = "space-maps.object-tiles/1", "space-maps.object-tiles/2"
TILE_FORMATS = (TILE_FORMAT, TILE_FORMAT_2)
KINDS = ("sun", "planet", "moon", "dwarf_planet", "asteroid", "comet", "star", "exoplanet", "cluster", "nebula", "black_hole", "galaxy")
TIERS, EVIDENCE = ("measured", "catalogue", "inferred", "illustrative"), ("measured", "derived", "illustrative")
UNITS = ("km", "au", "pc", "Mpc", "deg", "arcmin", "arcsec", "mag", "K", "d", "yr", "Gyr", "Msun",
         "Mjup", "Mearth", "Rsun", "Rjup", "Rearth", "arcsec/h", "mas", "km/s", "mag/arcsec2")
METHODS = ("parallax", "bailer-jones", "cluster-parallax", "photometric", "kinematic", "cepheid",
           "trgb", "sbf", "tully-fisher", "redshift", "orbit-fit", "lens-model", "assumed", "maser",
           "sn-ia", "sn-ii", "supernova", "fundamental-plane", "horizontal-branch", "rr-lyrae", "cmd",
           "brightest-stars", "pnlf", "group-member", "eclipsing-binary", "resolved-stars")
DERIVED_METHODS = ("redshift", "tully-fisher", "fundamental-plane", "sn-ia", "sn-ii", "supernova",
                   "brightest-stars", "pnlf", "group-member")
MAX_ALT_DISTANCES, STATE_METHODS = 4, ("ephemeris", "orbit-propagation")
NAMESPACES = ("ss", "mp", "comet", "gdr3", "hip", "nea", "neahost", "hr23", "ongc", "sh2", "ungc", "bh", "gal", "test")
HOSTED_KINDS, RENDER_STYLES, MILKY_WAY_ID = ("exoplanet", "black_hole"), ("lensing", "milky_way"), "gal:milky_way"
PREFER_RECORD_IDS = ("gdr3:4373465352415301632", "gdr3:5870569352746779008", "gdr3:4318465066420528000",
                     "gdr3:2059383668236814720", "gdr3:2056188624872569088", "gdr3:3118721026600835328", "gdr3:4477902563164690816")
PREFER_RECORD_FIELDS = ("dist", "mass", "radius", "teff")
OSC_FRAMES, OSC_MAX_SPEED_AU_D, OSC_MAX_EPOCH_GAP_D = ("icrf-heliocentric",), 0.2, 60.0
ASSET_KEYS, POSITION_MODELS, DIST_UNITS, MJD_MIN, MJD_MAX = ("members",), ("fixed", "state", "orbit"), ("pc", "Mpc"), 15020.0, 88069.0

_ASSET_PATH_RE, _ID_RE = re.compile(r"^[A-Za-z0-9_+\-]+(/[A-Za-z0-9_+.\-]+)*$"), re.compile(r"^([a-z][a-z0-9]*):(\S.*)$")
_EVIDENCE_RANK = {"illustrative": 0, "derived": 1, "measured": 2}
_TIER_RANK = {"illustrative": 0, "inferred": 1, "catalogue": 2, "measured": 2}
_TIER_CAP = {"measured": "measured", "catalogue": "measured", "inferred": "derived", "illustrative": "illustrative"}
_ANGLE_TO_DEG, _CONE_SLACK_DEG = {"deg": 1.0, "arcmin": 1.0 / 60.0, "arcsec": 1.0 / 3600.0}, 1e-3

def _now_mjd() -> float: return round(float(Time.now().tdb.mjd) * 24.0) / 24.0
def _is_num(v: Any) -> bool: return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)
def _is_str(v: Any) -> bool: return isinstance(v, str) and bool(v)
def _is_vec3(v: Any) -> bool: return isinstance(v, list) and len(v) == 3 and all(_is_num(c) for c in v)

def quantity(v: float | str, src: str, tier: str, unit: str | None = None, lo: float | None = None, hi: float | None = None) -> dict:
    return {"v": v, **{k: val for k, val in (("lo", lo), ("hi", hi), ("unit", unit)) if val is not None}, "src": src, "tier": tier}

def record(*, id: str, kind: str, name: str, position: dict, provenance: dict, evidence: str,
           designations: list[str] | None = None, host: str | None = None, parent: str | None = None,
           size: dict | None = None, props: dict | None = None, render: dict | None = None) -> dict:
    return {"id": id, "kind": kind, "name": name, "designations": list(designations or []), "host": host, "parent": parent,
            "position": position, "size": size, "props": dict(props or {}), "provenance": provenance, "evidence": evidence, "render": dict(render or {})}

def _prefer_value(rec: dict, field: str) -> Any:
    if field == "dist":
        pos = rec.get("position")
        return pos.get("dist") if isinstance(pos, dict) and pos.get("model") == "fixed" else None
    box = rec.get("size" if field == "radius" else "props")
    return box.get(field) if isinstance(box, dict) else None

class _V:
    def __init__(self) -> None: self.out: list[str] = []
    def chk(self, cond: bool, msg: str) -> bool:
        if not cond: self.out.append(msg)
        return cond
    def enum(self, v: Any, allowed: tuple[str, ...], where: str) -> bool:
        return self.chk(v in allowed, f"{where}: must be one of {', '.join(allowed)}")
    def req_str(self, v: Any, where: str) -> bool:
        return self.chk(_is_str(v), f"{where}: required, non-empty string")
    def rec_id(self, v: Any, where: str) -> None:
        m = _ID_RE.match(v) if isinstance(v, str) else None
        if self.chk(bool(m), f"{where}: must look like '<namespace>:<local>'"):
            self.chk(m.group(1) in NAMESPACES, f"{where}: unknown namespace {m.group(1)!r}")  # type: ignore[union-attr]
    def qty(self, q: Any, where: str, units: tuple[str, ...] = UNITS, num_v: bool = False) -> None:
        if not self.chk(isinstance(q, dict), f"{where}: must be a Quantity object"): return
        v = q.get("v")
        self.chk(_is_num(v) if num_v else (_is_num(v) or isinstance(v, str)),
                 f"{where}.v: must be a finite number" + ("" if num_v else " or a string"))
        for k in ("lo", "hi"): self.chk(q.get(k) is None or _is_num(q[k]), f"{where}.{k}: must be a finite number")
        self.enum(q.get("tier"), TIERS, f"{where}.tier"); self.req_str(q.get("src"), f"{where}.src")
        self.chk(q.get("unit") is None or q["unit"] in units, f"{where}.unit: unknown unit {q.get('unit')!r}")
    def derived(self, method: Any, dist: Any, where: str) -> None:
        if method in DERIVED_METHODS and isinstance(dist, dict) and dist.get("tier") in ("measured", "catalogue"):
            self.out.append(f"{where}.tier: a distance by method {method!r} is derived and may not be {dist['tier']!r}")

def _chk_position(v: _V, pos: Any, host: Any) -> str | None:
    if not v.chk(isinstance(pos, dict), "position: must be an object"): return None
    if not v.enum(model := pos.get("model"), POSITION_MODELS, "position.model"): return None
    if model in ("state", "orbit"):
        v.chk(_is_str(host), f"position.model {model!r} requires a host")
        v.enum(pos.get("tier"), TIERS, "position.tier"); v.req_str(pos.get("src"), "position.src")
    if model == "fixed":
        ra, dec, dist, method = pos.get("ra"), pos.get("dec"), pos.get("dist"), pos.get("method")
        v.chk(_is_num(ra) and 0 <= ra < 360, "position.ra: must be a number in [0, 360)")
        v.chk(_is_num(dec) and -90 <= dec <= 90, "position.dec: must be a number in [-90, 90]")
        v.chk(pos.get("epoch") is None or _is_num(pos["epoch"]), "position.epoch: must be a number")
        if method is not None: v.enum(method, METHODS, "position.method")
        if dist is None:
            v.chk(method is None, "position.method: must be null when position.dist is null (direction only)")
            return pos["tier"] if v.chk(pos.get("tier") in TIERS, "position.tier: required when position.dist is null") else None
        v.qty(dist, "position.dist", DIST_UNITS, num_v=True); v.derived(method, dist, "position.dist")
        v.chk(not (method == "assumed" and isinstance(dist, dict) and dist.get("tier") != "illustrative"),
              "position.dist.tier: a distance with method 'assumed' must be 'illustrative'")
        v.chk(method is not None, "position.method: required when position.dist is given")
        return dist["tier"] if isinstance(dist, dict) and dist.get("tier") in TIERS else None
    if model == "state":
        v.chk(_is_num(pos.get("mjd")), "position.mjd: must be a number")
        v.chk(_is_vec3(pos.get("xyz_au")), "position.xyz_au: must be a list of three numbers")
        geo = pos.get("geo")
        v.chk(geo is None or (isinstance(geo, dict) and all(_is_num(geo.get(k)) for k in ("ra", "dec", "dist_au"))),
              "position.geo: must have numeric ra, dec and dist_au")
        v.enum(pos.get("method"), STATE_METHODS, "position.method")
        if (osc := pos.get("osc")) is not None:
            v.chk(pos.get("method") == "orbit-propagation", "position.osc: allowed only with method 'orbit-propagation'")
            if v.chk(isinstance(osc, dict), "position.osc: must be an object"):
                if v.chk(_is_num(ep := osc.get("epoch_jd")), "position.osc.epoch_jd: must be a finite number") and _is_num(pos.get("mjd")):
                    v.chk(abs(ep - (pos["mjd"] + 2400000.5)) <= OSC_MAX_EPOCH_GAP_D,
                          f"position.osc.epoch_jd: must be within {OSC_MAX_EPOCH_GAP_D:g} days of the position's mjd")
                if all(v.chk(_is_vec3(osc.get(k)), f"position.osc.{k}: must be a list of three finite numbers") for k in ("xyz_au", "vxyz_au_d")):
                    v.chk(math.sqrt(sum(c * c for c in osc["vxyz_au_d"])) < OSC_MAX_SPEED_AU_D,
                          f"position.osc.vxyz_au_d: speed must be below {OSC_MAX_SPEED_AU_D:g} AU/d")
                v.enum(osc.get("frame"), OSC_FRAMES, "position.osc.frame"); v.req_str(osc.get("src"), "position.osc.src")
                if v.enum(osc.get("tier"), TIERS, "position.osc.tier") and pos.get("tier") in TIERS:
                    v.chk(_TIER_RANK[osc["tier"]] <= _TIER_RANK[pos["tier"]],
                          f"position.osc.tier: {osc['tier']!r} is stronger than the position's tier {pos['tier']!r}")
        return pos["tier"] if pos.get("tier") in TIERS else None
    hr = pos.get("host_radec")
    v.chk(hr is None or (isinstance(hr, list) and len(hr) == 2 and _is_num(hr[0]) and _is_num(hr[1]) and 0 <= hr[0] < 360 and -90 <= hr[1] <= 90),
          "position.host_radec: must be [ra in [0, 360), dec in [-90, 90]]")
    must_ill: list[str] = []
    if v.chk(isinstance(el := pos.get("elements"), dict), "position.elements: must be an object"):
        for k in ("a_au", "e", "period_d"): v.qty(el.get(k), f"position.elements.{k}")
        for k in ("i_deg", "t_peri_mjd", "t_conj_mjd", "omega_deg", "node_deg"):
            if el.get(k) is not None: v.qty(el[k], f"position.elements.{k}")
        must_ill += [f"{k} is unknown" for k in ("i_deg", "node_deg") if el.get(k) is None]
        must_ill += [f"element {k} is illustrative" for k, q in el.items() if isinstance(q, dict) and q.get("tier") == "illustrative"]
    if v.chk(isinstance(pos.get("phase_known"), bool), "position.phase_known: must be a boolean") and not pos["phase_known"]:
        must_ill.append("the phase is unknown")
    v.chk(not must_ill or pos.get("tier") == "illustrative", "position.tier: an orbit must be 'illustrative' when " + "; ".join(must_ill))
    if isinstance(el, dict) and pos.get("tier") in TIERS:
        weakest = min((q["tier"] for q in el.values() if isinstance(q, dict) and q.get("tier") in TIERS), key=_TIER_RANK.__getitem__, default=None)
        if weakest is not None:
            v.chk(_TIER_RANK[pos["tier"]] <= _TIER_RANK[weakest], f"position.tier: {pos['tier']!r} is stronger than the weakest orbital element ({weakest!r})")
    return pos["tier"] if pos.get("tier") in TIERS else None

def _chk_extras(v: _V, rec: dict) -> None:
    pos = rec.get("position")
    if isinstance(pos, dict) and pos.get("model") == "fixed" and pos.get("dist") is None:
        v.chk(rec.get("host") is None, "host: a direction-only record (no distance) must have host null")
        rad = rec["size"].get("radius") if isinstance(rec.get("size"), dict) else None
        v.chk(rad is None or (isinstance(rad, dict) and rad.get("tier") in ("measured", "catalogue")),
              "size.radius: a direction-only record (no distance) may only have a measured or catalogue radius")
    if isinstance(render := rec.get("render"), dict) and (style := render.get("style")) is not None and v.enum(style, RENDER_STYLES, "render.style"):
        if style == "lensing": v.chk(rec.get("kind") == "black_hole", "render.style: 'lensing' is only for black_hole records")
        elif style == "milky_way":
            v.chk(rec.get("kind") == "galaxy" and rec.get("id") == MILKY_WAY_ID, f"render.style: 'milky_way' is only for the galaxy record {MILKY_WAY_ID}")
    if (assets := rec.get("assets")) is not None and v.chk(isinstance(assets, dict), "assets: must be an object"):
        for k, path in assets.items():
            if v.chk(k in ASSET_KEYS, f"assets.{k}: unknown key (known: {', '.join(ASSET_KEYS)})"):
                v.chk(isinstance(path, str) and bool(_ASSET_PATH_RE.match(path)) and ".." not in path.split("/"), f"assets.{k}: invalid relative path")
    if (alts := rec.get("alt_distances")) is not None:
        if v.chk(isinstance(pos, dict) and pos.get("model") == "fixed", "alt_distances: only allowed on records with a 'fixed' position") \
                and v.chk(isinstance(alts, list), "alt_distances: must be a list"):
            v.chk(len(alts) <= MAX_ALT_DISTANCES, f"alt_distances: at most {MAX_ALT_DISTANCES} entries")
            for i, a in enumerate(alts[:MAX_ALT_DISTANCES * 2]):
                w = f"alt_distances[{i}]"
                if v.chk(isinstance(a, dict), f"{w}: must be an object"):
                    v.chk(set(a) == {"method", "dist", "reason"}, f"{w}: keys must be exactly method, dist, reason")
                    v.enum(a.get("method"), METHODS, f"{w}.method"); v.qty(a.get("dist"), f"{w}.dist", DIST_UNITS, num_v=True)
                    v.derived(a.get("method"), a.get("dist"), f"{w}.dist"); v.req_str(a.get("reason"), f"{w}.reason")
    if "prefer_record" in rec:
        pr = rec["prefer_record"]; rep = pr.get("replace") if isinstance(pr, dict) else None
        v.chk(isinstance(pr, dict) and set(pr) == {"replace", "reason"} and isinstance(pr["reason"], str) and bool(pr["reason"].strip()),
              'prefer_record: must be exactly {"replace": [<field>, ...], "reason": <non-empty string>}')
        if not v.chk(isinstance(rep, list) and bool(rep) and all(isinstance(f, str) for f in rep), "prefer_record: replace must be a non-empty list of field names"):
            rep = []
        else:
            if v.chk(all(f in PREFER_RECORD_FIELDS for f in rep), f"prefer_record: replace may name only {', '.join(PREFER_RECORD_FIELDS)}"):
                v.chk(rep == [f for f in PREFER_RECORD_FIELDS if f in rep], f"prefer_record: replace must list distinct fields in order {', '.join(PREFER_RECORD_FIELDS)}")
            v.chk("dist" in rep, 'prefer_record: replace must include "dist"')
        v.chk(rec.get("kind") == "star", "prefer_record: only star records may carry it")
        v.chk(rec.get("id") in PREFER_RECORD_IDS, "prefer_record: this id is not in PREFER_RECORD_IDS")
        dist = _prefer_value(rec, "dist")
        v.chk(isinstance(dist, dict) and dist.get("tier") in ("measured", "catalogue"), "prefer_record: needs a distance of tier measured or catalogue")
        for f in rep:
            if f in PREFER_RECORD_FIELDS and f != "dist":
                q = _prefer_value(rec, f)
                v.chk(isinstance(q, dict) and _is_num(q.get("v")) and isinstance(q.get("src"), str) and bool(q["src"].strip()),
                      f"prefer_record: replaces {f}, but the record has no {f} with a src")

def validate_record(rec: Any) -> list[str]:
    try: return _validate(rec)
    except Exception as e: return [f"validation failed unexpectedly: {type(e).__name__}: {e}"]  # noqa: BLE001

def _validate(rec: Any) -> list[str]:
    if not isinstance(rec, dict): return ["record: must be an object"]
    v = _V()
    v.rec_id(rec.get("id"), "id"); v.enum(rec.get("kind"), KINDS, "kind"); v.req_str(rec.get("name"), "name")
    v.chk(isinstance(des := rec.get("designations"), list) and all(isinstance(d, str) for d in des), "designations: must be a list of strings")
    for k in ("host", "parent"):
        if v.chk(k in rec, f"{k}: required (use null for none)") and rec[k] is not None: v.rec_id(rec[k], k)
    if (sa := rec.get("same_as")) is not None and v.chk(isinstance(sa, list), "same_as: must be a list of ids"):
        for i, sid in enumerate(sa): v.rec_id(sid, f"same_as[{i}]")
    v.chk("in_cone" not in rec or isinstance(rec["in_cone"], bool), "in_cone: must be a boolean")
    gov = _chk_position(v, rec.get("position"), rec.get("host")); _chk_extras(v, rec)
    if v.chk("size" in rec, "size: required (use null for none)") and (size := rec["size"]) is not None and v.chk(isinstance(size, dict), "size: must be an object or null"):
        if size.get("radius") is not None: v.qty(size["radius"], "size.radius")
        if (ang := size.get("angular")) is not None and v.chk(isinstance(ang, dict), "size.angular: must be an object or null"):
            v.qty(ang.get("major"), "size.angular.major")
            for k in ("minor", "pa"):
                if ang.get(k) is not None: v.qty(ang[k], f"size.angular.{k}")
    if v.chk(isinstance(props := rec.get("props"), dict), "props: must be an object"):
        for k, q in props.items(): v.qty(q, f"props.{k}")
    if v.chk(isinstance(prov := rec.get("provenance"), dict), "provenance: must be an object"):
        for k in ("source", "catalogue"): v.req_str(prov.get(k), f"provenance.{k}")
    if v.chk(isinstance(render := rec.get("render"), dict), "render: must be an object"):
        v.chk(render.get("mag") is None or _is_num(render["mag"]), "render.mag: must be a finite number")
    if v.enum(ev := rec.get("evidence"), EVIDENCE, "evidence"):
        pos = rec.get("position")
        if isinstance(pos, dict) and pos.get("model") == "orbit" and pos.get("phase_known") is False:
            v.chk(ev == "illustrative", "evidence: an orbit with an unknown phase must be 'illustrative'")
        elif gov is not None:
            v.chk(_EVIDENCE_RANK[ev] <= _EVIDENCE_RANK[_TIER_CAP[gov]],
                  f"evidence: {ev!r} is stronger than a {gov!r} position allows (at most {_TIER_CAP[gov]!r})")
    return v.out

def sky_position(rec: dict) -> tuple[float, float] | None:
    pos = rec.get("position") or {}; m = pos.get("model")
    if m == "fixed": return float(pos["ra"]), float(pos["dec"])
    if m == "orbit" and isinstance(pos.get("host_radec"), list) and len(pos["host_radec"]) == 2:
        return float(pos["host_radec"][0]), float(pos["host_radec"][1])
    if m == "state" and isinstance(pos.get("geo"), dict): return float(pos["geo"]["ra"]), float(pos["geo"]["dec"])
    return None

def angular_radius_deg(rec: dict) -> float:
    maj = (((rec.get("size") or {}).get("angular") or {}).get("major") or {})
    v, unit = maj.get("v"), maj.get("unit", "deg")
    return max(0.0, float(v)) * _ANGLE_TO_DEG[unit] / 2.0 if _is_num(v) and unit in _ANGLE_TO_DEG else 0.0

def cone_contains(rec: dict, ra: float, dec: float, radius: float) -> bool:
    return (sp := sky_position(rec)) is not None and angsep_deg(ra, dec, sp[0], sp[1]) <= radius + angular_radius_deg(rec)

@dataclass(frozen=True)
class Query:
    ra: float; dec: float; radius: float; mjd: float; kinds: tuple[str, ...]; limit: int

class SkyRecord(dict): pass

@dataclass(frozen=True)
class Source:
    id: str; kinds: tuple[str, ...]; precedence: int
    fetch: Callable[[Query], Awaitable[list[dict]]]; provenance: dict; cone: bool = True

_SOURCES: list[Source] | None = None

def sources() -> list[Source]:
    global _SOURCES
    if _SOURCES is None:
        from . import objects_live, objects_static
        _SOURCES = [*objects_live.sources(), *objects_static.discover_sources(config.OBJECTS_DIR)]
    return list(_SOURCES)

def register(source: Source) -> None:
    sources(); assert _SOURCES is not None; _SOURCES.append(source)
def set_sources(new: list[Source]) -> None: global _SOURCES; _SOURCES = list(new)
def reset_sources() -> None: global _SOURCES; _SOURCES = None
def served_kinds() -> tuple[str, ...]:
    have = {k for s in sources() for k in s.kinds}
    return tuple(k for k in KINDS if k in have)

def _mag_key(rec: dict) -> tuple[int, float]:
    return (0, float(m)) if _is_num(m := (rec.get("render") or {}).get("mag")) else (1, 0.0)

async def _run_source(src: Source, q: Query, timeout: float) -> dict:
    t0, task = time.monotonic(), asyncio.ensure_future(src.fetch(q))
    task.add_done_callback(lambda t: t.cancelled() or t.exception())
    try: recs, err = await asyncio.wait_for(asyncio.shield(task), timeout), None
    except asyncio.TimeoutError: recs, err = [], f"timed out after {timeout:g} s"
    except Exception as e:  # noqa: BLE001
        log.warning("objects: source %s failed: %s: %s", src.id, type(e).__name__, e)
        recs, err = [], str(e) or type(e).__name__
    return {"src": src, "recs": recs, "error": err, "ms": round((time.monotonic() - t0) * 1000)}

async def build_objects(ra: float, dec: float, radius: float, mjd: float | None = None,
                        kinds: list[str] | tuple[str, ...] | None = None, limit: int = 2000,
                        keep: list[str] | tuple[str, ...] = ()) -> dict:
    mjd = _now_mjd() if mjd is None else float(mjd)
    if kinds is None: want = served_kinds()
    else:
        if (bad := [k for k in kinds if k not in KINDS]): raise ValueError(f"unknown kind(s): {', '.join(bad)}")
        want = tuple(k for k in KINDS if k in set(kinds))
    want_set = set(want); q = Query(ra, dec, radius, mjd, want, limit)
    active = [s for s in sorted(sources(), key=lambda s: (s.precedence, s.id)) if not s.kinds or set(s.kinds) & want_set]
    results = await asyncio.gather(*(_run_source(s, q, config.OBJECTS_SOURCE_TIMEOUT_S) for s in active))
    seen: dict[str, tuple[dict, str, bool]] = {}; dropped_by: dict[str, int] = {}
    for res in results:
        src, dropped = res["src"], 0
        for rec in res["recs"]:
            if (problems := validate_record(rec)):
                dropped += 1
                log.warning("objects: %s dropped %r: %s", src.id, rec.get("id") if isinstance(rec, dict) else None, "; ".join(problems))
                continue
            if rec["kind"] not in want_set: continue
            if (sp := sky_position(rec)) is None: in_cone = in_slack = False
            else:
                sep, ang_r = angsep_deg(ra, dec, sp[0], sp[1]), angular_radius_deg(rec)
                in_cone, in_slack = sep <= radius + ang_r, sep <= radius + _CONE_SLACK_DEG + ang_r
            if src.cone and not isinstance(rec, SkyRecord) and not in_slack: continue
            seen.setdefault(rec["id"], (rec, src.id, in_cone))
        dropped_by[src.id] = dropped
    by_kind: dict[str, list[tuple[dict, str, bool]]] = {k: [] for k in want}
    for item in seen.values(): by_kind[item[0]["kind"]].append(item)
    objects, kept_by, kind_info = [], {s.id: 0 for s in active}, {}
    for k in want:
        items = sorted(by_kind[k], key=lambda it: (_mag_key(it[0]), it[0]["id"]))
        truncated = len(items) > limit
        if truncated and keep:  # a search's target (section 24) is never what the limit cuts
            kept = [it for it in items if it[0]["id"] in keep]
            rest = [it for it in items if it[0]["id"] not in keep][:max(0, limit - len(kept))]
            items = sorted(kept + rest, key=lambda it: (_mag_key(it[0]), it[0]["id"]))
        else: items = items[:limit]
        for rec, sid, in_cone in items: kept_by[sid] += 1; objects.append({**rec, "in_cone": in_cone})
        serving = [r for r in results if k in r["src"].kinds]
        ok, failed = [r for r in serving if r["error"] is None], [r for r in serving if r["error"] is not None]
        info: dict[str, Any] = {"status": "unavailable", "source": None, "count": len(items), "truncated": truncated}
        if ok:
            info["status"], info["source"] = "ok", ok[0]["src"].id
            if failed: info["error"] = "; ".join(f"{r['src'].id}: {r['error']}" for r in failed)
        elif failed: info["status"], info["source"], info["error"] = "error", failed[0]["src"].id, failed[0]["error"]
        kind_info[k] = info
    return {"schema": SCHEMA, "query": {"ra": ra, "dec": dec, "radius": radius, "mjd": mjd, "kinds": list(want)},
            "objects": objects, "kinds": kind_info,
            "sources": [{"id": r["src"].id, "status": "ok" if r["error"] is None else "error", "ms": r["ms"],
                         "count": kept_by[r["src"].id], "dropped": dropped_by[r["src"].id],
                         **({"provenance": r["src"].provenance} if r["error"] is None else {"error": r["error"]})} for r in results]}
