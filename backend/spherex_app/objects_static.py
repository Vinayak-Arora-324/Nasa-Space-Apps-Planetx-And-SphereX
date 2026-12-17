"""Static object datasets: RA/Dec band tiling, manifest/tile I/O, and cone queries."""
from __future__ import annotations

import asyncio, copy, hashlib, json, logging, math, threading
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path

from .objects import (HOSTED_KINDS, KINDS, SCHEMA, TILE_FORMAT, TILE_FORMAT_2, TILE_FORMATS, Query,
                      SkyRecord, Source, angsep_deg, angular_radius_deg, cone_contains, sky_position, validate_record)

log = logging.getLogger(__name__)
SCHEME, FREE_HOSTED_KINDS, MANIFEST, SKY_TILE, _EPS = "radec-bands", ("black_hole",), "manifest.json", "sky", 1e-9
_QUANTITY_KEYS = frozenset(("v", "lo", "hi", "unit", "src", "tier"))

class DatasetError(ValueError): pass

def _n_bands(band_deg: float) -> int: return max(1, math.ceil(180.0 / band_deg - _EPS))
def _band_edges(band: int, band_deg: float) -> tuple[float, float]:
    lo = -90.0 + band * band_deg; return lo, min(90.0, lo + band_deg)
def _n_bins(band: int, band_deg: float) -> int:
    lo, hi = _band_edges(band, band_deg); return max(1, round(360.0 * math.cos(math.radians((lo + hi) / 2.0)) / band_deg))

def tile_of(ra: float, dec: float, band_deg: float = 10.0) -> str:
    band = min(max(int(math.floor((dec + 90.0) / band_deg)), 0), _n_bands(band_deg) - 1)
    nb = _n_bins(band, band_deg)
    return f"{band}-{min(int((ra % 360.0) / (360.0 / nb)), nb - 1)}"

def tile_bounds(tile: str, band_deg: float = 10.0) -> tuple[float, float, float, float]:
    band, b = (int(x) for x in tile.split("-")); lo, hi = _band_edges(band, band_deg); w = 360.0 / _n_bins(band, band_deg)
    return b * w, (b + 1) * w, lo, hi

def _box_distance(ra0: float, dec0: float, box: tuple[float, float, float, float]) -> float:
    ra_lo, ra_hi, dec_lo, dec_hi = box
    if ra_lo <= ra0 <= ra_hi: return max(0.0, dec_lo - dec0, dec0 - dec_hi)
    best, d0r = 180.0, math.radians(dec0); sd0, cd0 = math.sin(d0r), math.cos(d0r)
    for ra_e in (ra_lo, ra_hi):
        dra = abs(ra0 - ra_e) % 360.0
        dec_p = math.degrees(math.atan2(sd0, cd0 * math.cos(math.radians(min(dra, 360.0 - dra)))))
        for d in (dec_lo, dec_hi, min(max(dec_p, dec_lo), dec_hi)): best = min(best, angsep_deg(ra0, dec0, ra_e, d))
    return best

def tiles_for_cone(ra: float, dec: float, radius: float, band_deg: float = 10.0, margin_deg: float = 0.0) -> list[str]:
    ra0, reach, out = ra % 360.0, radius + margin_deg + _EPS, []
    for band in range(_n_bands(band_deg)):
        lo, hi = _band_edges(band, band_deg)
        if dec + reach < lo or dec - reach > hi: continue
        for b in range(_n_bins(band, band_deg)):
            tile = f"{band}-{b}"
            if reach >= 180.0 or _box_distance(ra0, dec, tile_bounds(tile, band_deg)) <= reach: out.append(tile)
    return out

@dataclass(frozen=True)
class Dataset:
    root: Path; manifest: dict
    @property
    def name(self) -> str: return self.manifest["dataset"]
    @property
    def band_deg(self) -> float: return float(self.manifest["tiling"]["band_deg"])

_lock, _manifests, _tiles = threading.Lock(), {}, {}
def _is_index(v: object) -> bool: return isinstance(v, int) and not isinstance(v, bool)
def _is_real(v: object) -> bool: return isinstance(v, (int, float)) and not isinstance(v, bool)

def _check_manifest(m: object, where: str) -> dict:
    if not isinstance(m, dict): raise DatasetError(f"{where}: manifest must be a JSON object")
    tiling, tiles, sky, tab, qt, ext = (m.get(k) for k in ("tiling", "tiles", "sky_tiles", "src_table", "quantity_table", "max_extent_deg"))
    band = tiling.get("band_deg") if isinstance(tiling, dict) else None
    problems = [msg for ok, msg in (
        (m.get("format") in TILE_FORMATS, f"format must be one of {', '.join(map(repr, TILE_FORMATS))}"),
        (m.get("schema") == SCHEMA, f"schema must be {SCHEMA!r} (this server reads schema 1 only)"),
        (isinstance(m.get("dataset"), str) and bool(m["dataset"]), "dataset must be a non-empty string"),
        (isinstance(m.get("kinds"), list) and bool(m["kinds"]) and all(k in KINDS for k in m["kinds"]), "kinds must be a non-empty list of known kinds"),
        (_is_index(m.get("precedence")), "precedence must be an integer"),
        (isinstance(tiling, dict) and tiling.get("scheme") == SCHEME and _is_real(band) and 0 < band <= 90,
         f"tiling must be {{scheme: {SCHEME!r}, band_deg: 0 < number <= 90}}"),
        (_is_real(ext) and 0 <= ext <= 180, "max_extent_deg must be a number in [0, 180]"),
        (_is_index(m.get("count")), "count must be an integer"),
        (isinstance(m.get("provenance"), dict), "provenance must be an object"),
        (isinstance(m.get("build"), dict), "build must be an object"),
        (m.get("record_defaults") is None or isinstance(m["record_defaults"], dict), "record_defaults must be an object"),
        (tab is None or (isinstance(tab, list) and all(isinstance(x, str) for x in tab)), "src_table must be a list of strings"),
        ((m.get("format") != TILE_FORMAT_2 and qt is None) or (
            isinstance(qt, list) and all(isinstance(e, list) and len(e) == 3 and (_is_index(e[0]) or isinstance(e[0], str))
                                         and isinstance(e[1], str) and (e[2] is None or isinstance(e[2], str)) for e in qt)),
         "quantity_table must be a list of [src, tier, unit]"),
        (sky is None or (isinstance(sky, list) and bool(sky) and all(isinstance(x, str) for x in sky) and isinstance(tiles, dict) and all(x in tiles for x in sky)),
         "sky_tiles must be a non-empty list of tile names listed in tiles"),
        (isinstance(tiles, dict) and all(isinstance(v, dict) and isinstance(v.get("count"), int) and isinstance(v.get("sha256"), str) for v in tiles.values()),
         "tiles must map tile names to {count, sha256}"),
    ) if not ok]
    if problems: raise DatasetError(f"{where}: invalid manifest: " + "; ".join(problems))
    return m

def _cached_file(store: dict, path: Path, load, stat_err: str):
    try: mtime = path.stat().st_mtime_ns
    except OSError as e: raise DatasetError(f"{path}: {stat_err} ({e.strerror or e})") from e
    with _lock: hit = store.get(str(path))
    if hit is not None and hit[0] == mtime: return hit[1]
    val = load(path)
    with _lock: store[str(path)] = (mtime, val)
    return val

def load_dataset(path: str | Path) -> Dataset:
    root = Path(path)
    def load(mp: Path) -> Dataset:
        try: raw = json.loads(mp.read_text(encoding="utf-8"))
        except (OSError, ValueError) as e: raise DatasetError(f"{mp}: manifest is not valid JSON ({e})") from e
        return Dataset(root, _check_manifest(raw, str(mp)))
    return _cached_file(_manifests, root / MANIFEST, load, "cannot read manifest")

def _quantity_slots(rec: dict, *, include_alts: bool = True):
    pos, size, props = rec.get("position"), rec.get("size"), rec.get("props")
    if isinstance(pos, dict):
        if "dist" in pos: yield pos, "dist"
        if isinstance(pos.get("elements"), dict): yield from ((pos["elements"], k) for k in pos["elements"])
    if include_alts and isinstance(rec.get("alt_distances"), list):
        for a in rec["alt_distances"]:
            if isinstance(a, dict) and "dist" in a: yield a, "dist"
    if isinstance(size, dict):
        if "radius" in size: yield size, "radius"
        if isinstance(size.get("angular"), dict): yield from ((size["angular"], k) for k in size["angular"])
    if isinstance(props, dict): yield from ((props, k) for k in props)

def _src_holders(rec: dict):
    if isinstance(pos := rec.get("position"), dict): yield pos
    yield from (box[k] for box, k in _quantity_slots(rec, include_alts=False) if isinstance(box[k], dict))

def _compactable(q: object) -> bool:
    return (isinstance(q, dict) and "v" in q and isinstance(q.get("src"), str) and isinstance(q.get("tier"), str)
            and set(q) <= _QUANTITY_KEYS and ("lo" in q) == ("hi" in q) and ("unit" not in q or isinstance(q["unit"], str)))

def _qkey(q: dict, index: dict[str, int]) -> tuple: return (index.get(q["src"], q["src"]), q["tier"], q.get("unit"))
def _qsort(k: tuple) -> tuple:
    src, tier, unit = k
    return (isinstance(src, str), src if isinstance(src, str) else "", src if isinstance(src, int) else 0, tier, unit is not None, unit or "")

def _expand_src(rec: dict, table: list[str]) -> dict:
    for h in _src_holders(rec):
        if _is_index(v := h.get("src")):
            if not 0 <= v < len(table): raise DatasetError(f"{rec.get('id')}: src index {v} is outside the string table ({len(table)} entries)")
            h["src"] = table[v]
    return rec

def _expand(rec: dict, manifest: dict) -> dict:
    if not isinstance(rec, dict): raise DatasetError("a tile record is not an object")
    table = manifest.get("src_table") or []
    if manifest.get("format") == TILE_FORMAT_2:
        qt = manifest.get("quantity_table") or []
        for box, key in _quantity_slots(rec):
            if not isinstance(a := box[key], list): continue
            if len(a) not in (2, 4) or not _is_index(a[1]): raise DatasetError(f"{rec.get('id')}: {key}: not a compact Quantity")
            if not 0 <= a[1] < len(qt): raise DatasetError(f"{rec.get('id')}: {key}: quantity index {a[1]} is outside the quantity table ({len(qt)} entries)")
            src, tier, unit = qt[a[1]]
            if _is_index(src):
                if not 0 <= src < len(table): raise DatasetError(f"{rec.get('id')}: {key}: src index {src} is outside the string table ({len(table)} entries)")
                src = table[src]
            q: dict = {"hi": a[3], "lo": a[2]} if len(a) == 4 else {}
            q["src"], q["tier"] = src, tier
            if unit is not None: q["unit"] = unit
            q["v"] = a[0]; box[key] = q
    for k, v in (manifest.get("record_defaults") or {}).items():
        if k not in rec: rec[k] = copy.deepcopy(v)
    return _expand_src(rec, table)

def _read_tile(ds: Dataset, tile: str) -> list[dict]:
    def load(tp: Path) -> list[dict]:
        try:
            doc = json.loads(tp.read_text(encoding="utf-8"))
            if doc.get("format") != ds.manifest["format"] or not isinstance(recs := doc["objects"], list): raise ValueError("not a tile file")
            recs = [_expand(r, ds.manifest) for r in recs]
            return [SkyRecord(r) for r in recs] if tile in (ds.manifest.get("sky_tiles") or ()) else recs
        except DatasetError as e: raise DatasetError(f"{tp}: {e}") from e
        except (OSError, ValueError, KeyError, TypeError) as e: raise DatasetError(f"{tp}: invalid tile ({e})") from e
    return _cached_file(_tiles, ds.root / "tiles" / f"{tile}.json", load, "tile listed in the manifest cannot be read")

def cone_query(ds: Dataset, ra: float, dec: float, radius: float) -> list[dict]:
    m = ds.manifest
    out = [r for tile in tiles_for_cone(ra, dec, radius, ds.band_deg, float(m["max_extent_deg"]))
           if tile in m["tiles"] for r in _read_tile(ds, tile) if cone_contains(r, ra, dec, radius)]
    for tile in m.get("sky_tiles") or (): out.extend(_read_tile(ds, tile))
    return out

def _dumps(obj: object) -> str: return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False) + "\n"

def write_dataset(records: list[dict], out_dir: str | Path, *, dataset: str, kinds: list[str], provenance: dict, build: dict,
                  band_deg: float = 10, precedence: int = 50, src_table: bool = False, record_defaults: dict | None = None,
                  sky_ids: Iterable[str] | None = None, compact: bool = False) -> dict:
    sky, seen, problems = set(sky_ids or ()), set(), []
    if (unknown := sky - {r.get("id") for r in records if isinstance(r, dict)}): problems.append(f"sky_ids not among the records: {sorted(unknown)}")
    for r in records:
        rid, probs = (r.get("id") if isinstance(r, dict) else None), validate_record(r)
        if not probs:
            pos = r["position"]
            if r["kind"] in HOSTED_KINDS and not (r["kind"] in FREE_HOSTED_KINDS and pos["model"] == "fixed"):
                if pos["model"] != "orbit": probs.append(f"{r['kind']} tile records must have an 'orbit' position")
                elif r["host"] is None: probs.append(f"{r['kind']} tile records must have a host")
                elif sky_position(r) is None: probs.append(f"{r['kind']} tile records must have position.host_radec")
            else:
                if pos["model"] != "fixed": probs.append("tile records must have a 'fixed' position")
                if r["host"] is not None: probs.append("tile records must have host null")
            if r["kind"] not in kinds: probs.append(f"kind {r['kind']!r} is not in the dataset kinds {kinds}")
            if "in_cone" in r: probs.append("in_cone is set by the endpoint and must not be stored")
            if rid in seen: probs.append("duplicate id")
            seen.add(rid)
        problems.extend(f"{rid}: {p}" for p in probs)
    if problems: raise ValueError("invalid records:\n  " + "\n  ".join(problems))
    table = sorted({h["src"] for r in records for h in _src_holders(r) if isinstance(h.get("src"), str)}) if src_table else []
    index = {t: i for i, t in enumerate(table)}
    qtable = [list(k) for k in sorted({_qkey(box[k], index) for r in records for box, k in _quantity_slots(r) if _compactable(box[k])}, key=_qsort)] if compact else []
    qindex, fmt, by_tile = {tuple(k): i for i, k in enumerate(qtable)}, (TILE_FORMAT_2 if compact else TILE_FORMAT), {}
    for r in sorted(records, key=lambda r: r["id"]):
        name = SKY_TILE if r["id"] in sky else tile_of(*sky_position(r), band_deg)  # type: ignore[misc]
        out_rec = copy.deepcopy(r) if (compact or src_table) else r
        if compact:
            for box, key in _quantity_slots(out_rec):
                if isinstance(q := box[key], list): raise ValueError(f"{out_rec.get('id')}: a list where a Quantity belongs cannot be stored compactly")
                if _compactable(q):
                    qi = qindex[_qkey(q, index)]; box[key] = [q["v"], qi] if "lo" not in q else [q["v"], qi, q["lo"], q["hi"]]
        if src_table:
            for h in _src_holders(out_rec):
                if isinstance(h.get("src"), str): h["src"] = index[h["src"]]
        if record_defaults: out_rec = {k: v for k, v in out_rec.items() if not (k in record_defaults and v == record_defaults[k])}
        by_tile.setdefault(name, []).append(out_rec)
    out, tdir = Path(out_dir), Path(out_dir) / "tiles"; tdir.mkdir(parents=True, exist_ok=True)
    for old in tdir.glob("*.json"): old.unlink()
    tiles = {}
    for name in sorted(by_tile):
        data = _dumps({"format": fmt, "objects": by_tile[name], "tile": name}).encode("utf-8")
        (tdir / f"{name}.json").write_bytes(data); tiles[name] = {"count": len(by_tile[name]), "sha256": hashlib.sha256(data).hexdigest()}
    manifest: dict = {"format": fmt, "schema": SCHEMA, "dataset": dataset, "kinds": list(kinds), "precedence": precedence,
                      "tiling": {"scheme": SCHEME, "band_deg": band_deg},
                      "max_extent_deg": max((angular_radius_deg(r) for r in records if r["id"] not in sky), default=0.0),
                      "count": len(records), "provenance": provenance, "build": build, "tiles": tiles,
                      **{k: val for cond, k, val in ((sky, "sky_tiles", [SKY_TILE]), (src_table, "src_table", table),
                                                     (record_defaults, "record_defaults", record_defaults), (compact, "quantity_table", qtable)) if cond}}
    (out / MANIFEST).write_bytes(_dumps(manifest).encode("utf-8"))
    return manifest

def verify_dataset(path: str | Path) -> list[str]:
    try: ds = load_dataset(path)
    except DatasetError as e: return [str(e)]
    out, total, sky_tiles, owner = [], 0, set(ds.manifest.get("sky_tiles") or ()), {}
    for name, info in sorted(ds.manifest["tiles"].items()):
        try: data = (ds.root / "tiles" / f"{name}.json").read_bytes()
        except OSError as e: out.append(f"{name}: cannot read tile ({e.strerror or e})"); continue
        if hashlib.sha256(data).hexdigest() != info["sha256"]: out.append(f"{name}: sha256 does not match the manifest")
        try: recs = [_expand(r, ds.manifest) for r in json.loads(data)["objects"]]
        except DatasetError as e: out.append(f"{name}: {e}"); continue
        except (ValueError, KeyError, TypeError, AttributeError): out.append(f"{name}: not a tile file"); continue
        total += len(recs)
        if len(recs) != info["count"]: out.append(f"{name}: {len(recs)} records, manifest says {info['count']}")
        for r in recs:
            out += [f"{name}: {r.get('id')}: {p}" for p in validate_record(r)]; rid = r.get("id")
            if rid in owner: out.append(f"{name}: {rid}: id is also in tile {owner[rid]}")
            owner.setdefault(rid, name)
            if name not in sky_tiles and (sp := sky_position(r)) is not None and tile_of(sp[0], sp[1], ds.band_deg) != name:
                out.append(f"{name}: {rid}: record is in the wrong tile")
    if total != ds.manifest["count"]: out.append(f"manifest count {ds.manifest['count']} but tiles hold {total}")
    return out

def _raw_kinds(manifest_path: Path) -> tuple[str, ...]:
    try:
        ks = json.loads(manifest_path.read_text(encoding="utf-8")).get("kinds")
        return tuple(k for k in KINDS if isinstance(ks, list) and k in ks)
    except (OSError, ValueError, AttributeError): return ()

def _static_source(root: Path) -> Source:
    sid = f"static:{root.name}"
    try: ds = load_dataset(root)
    except DatasetError as e:
        log.warning("objects: dataset %s is unusable: %s", root, e)
        async def broken(_q: Query, err=e) -> list[dict]: raise err
        return Source(sid, _raw_kinds(root / MANIFEST), 1000, broken, {"source": sid, "dataset": root.name, "error": str(e)})
    prov_of = lambda d: dict(d.manifest["provenance"], source=sid, dataset=d.name, build=d.manifest["build"], count=d.manifest["count"])
    prov, current = prov_of(ds), [ds]
    def run(q: Query) -> list[dict]:
        if (d := load_dataset(root)) is not current[0]: current[0] = d; prov.clear(); prov.update(prov_of(d))
        return cone_query(d, q.ra, q.dec, q.radius)
    async def fetch(q: Query) -> list[dict]: return await asyncio.to_thread(run, q)
    return Source(f"static:{ds.name}", tuple(ds.manifest["kinds"]), ds.manifest["precedence"], fetch, prov)

def discover_sources(objects_dir: str | Path) -> list[Source]:
    try: dirs = sorted(p for p in Path(objects_dir).iterdir() if p.is_dir() and (p / MANIFEST).exists())
    except OSError: return []
    return [_static_source(p) for p in dirs]

__all__ = ["Dataset", "DatasetError", "cone_query", "discover_sources", "load_dataset", "tile_bounds",
           "tile_of", "tiles_for_cone", "verify_dataset", "write_dataset"]
