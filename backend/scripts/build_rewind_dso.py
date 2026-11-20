"""Build `frontend/data/rewind-dso.json`: the whole-sky subset of shared records that "Turn back the sky" draws as its
deep-sky objects (docs/object-framework.md section 21.5).

Inputs (all in the repository; nothing is fetched):
- `backend/data/sources/rewind-dso/ids.json`: one entry per drawn object, in the rewind's order: display fields
  (`label`, `type`, `prio`), the shared record ids, an optional `anchor_hip`, and `hand`, the hand-list position the
  entry replaced (used only to report the offsets, never written to the output).
- the BUILT datasets `galaxies`, `nebulae`, `hr23-clusters` and `bh-curated` (`frontend/data/objects/`), read with
  `objects_static`, so a compact `space-maps.object-tiles/2` tile expands to exactly the record the server sends
  (`objects_static._expand`: Quantity table, record defaults and source string table restored).
- the pinned OpenNGC snapshot `backend/data/sources/nebulae/openngc-36cb178a-NGC.csv.gz`, for 47 Tucanae, which is in
  none of the datasets (an entry with `direction_from`: its direction is read from that row).

    uv run python backend/scripts/build_rewind_dso.py             # build frontend/data/rewind-dso.json
    uv run python backend/scripts/build_rewind_dso.py --check     # rebuild in memory, compare byte for byte
    uv run python backend/scripts/build_rewind_dso.py --refresh   # re-read the in-repo inputs, rewrite SOURCE.json
                                                                  # (fetches nothing)

`--check` exits 1 when the committed file differs from a fresh build, naming the record or entry that changed, or when
SOURCE.json no longer matches the inputs. The build fails naming any id that is missing, and above 150 KB raw.
"""

from __future__ import annotations

import argparse
import csv
import gzip
import hashlib
import json
import math
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "backend"))

from spherex_app import objects_static  # noqa: E402

SCRIPT = "build_rewind_dso.py"
SCRIPT_VERSION = 1
FORMAT = "space-maps.rewind-dso/1"
IDS_FORMAT = "space-maps.rewind-dso-ids/1"
SIZE_LIMIT = 150_000

OBJECTS = ROOT / "frontend" / "data" / "objects"
SRC_DIR = ROOT / "backend" / "data" / "sources" / "rewind-dso"
IDS = SRC_DIR / "ids.json"
SOURCE = SRC_DIR / "SOURCE.json"
OUT = ROOT / "frontend" / "data" / "rewind-dso.json"
OPENNGC = ROOT / "backend" / "data" / "sources" / "nebulae" / "openngc-36cb178a-NGC.csv.gz"
OPENNGC_LABEL = "OpenNGC v20260501"
PREFIX = {"ongc": "galaxies-or-nebulae", "hr23": "hr23-clusters", "bh": "bh-curated"}
DATASETS = ("galaxies", "nebulae", "hr23-clusters", "bh-curated")


class BuildError(ValueError):
    pass


def sha256(path: Path) -> str:
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def dumps(obj: object) -> str:
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False) + "\n"


def sexa(s: str, hours: bool) -> float:
    sign = -1 if s.startswith("-") else 1
    d, m, sec = (float(x) for x in s.lstrip("+-").split(":"))
    return sign * (d + m / 60 + sec / 3600) * (15 if hours else 1)


def openngc_row(name: str) -> dict:
    with gzip.open(OPENNGC, "rt", encoding="utf-8") as f:
        for row in csv.DictReader(f, delimiter=";"):
            if row["Name"] == name:
                return row
    raise BuildError(f"{OPENNGC.name}: no row {name}")


def offset_arcmin(ra1: float, dec1: float, ra2: float, dec2: float) -> float:
    r1, d1, r2, d2 = map(math.radians, (ra1, dec1, ra2, dec2))
    h = math.sin((d2 - d1) / 2) ** 2 + math.cos(d1) * math.cos(d2) * math.sin((r2 - r1) / 2) ** 2
    return math.degrees(2 * math.asin(min(1.0, math.sqrt(h)))) * 60


def load_ids() -> list[dict]:
    doc = json.loads(IDS.read_text(encoding="utf-8"))
    if doc.get("format") != IDS_FORMAT:
        raise BuildError(f"{IDS}: format must be {IDS_FORMAT!r}")
    return doc["entries"]


def read_dataset_records(name: str) -> tuple[dict, dict]:
    """({id: record as the server serves it}, manifest) for every tile (and sky tile) of a built dataset."""
    ds = objects_static.load_dataset(OBJECTS / name)
    recs: dict[str, dict] = {}
    for tile in list(ds.manifest["tiles"]) + list(ds.manifest.get("sky_tiles") or ()):
        for r in objects_static._read_tile(ds, tile):
            recs.setdefault(r["id"], dict(r))
    return recs, ds.manifest


def input_hashes() -> dict:
    h = {d: sha256(OBJECTS / d / "manifest.json") for d in DATASETS}
    h["openngc"] = sha256(OPENNGC)
    return h


def build() -> tuple[str, dict]:
    """(the file's text, the report). Raises BuildError naming any missing id."""
    entries_in = load_ids()
    pools = {d: read_dataset_records(d) for d in DATASETS}
    where: dict[str, str] = {}
    for d, (recs, _m) in pools.items():
        for i in recs:
            where.setdefault(i, d)
    need = [i for e in entries_in for i in e["ids"]]
    missing = [i for i in need if i not in where]
    if missing:
        raise BuildError("ids missing from the built datasets: " + ", ".join(missing))
    entries, offsets = [], []
    for e in entries_in:
        out = {k: v for k, v in e.items() if k not in ("hand", "direction_from")}
        hand = e.get("hand")
        if e.get("direction_from"):
            row = openngc_row(e["direction_from"])
            ng = "NGC " + e["direction_from"][3:].lstrip("0")
            out["direction"] = {"ra": round(sexa(row["RA"], True), 6), "dec": round(sexa(row["Dec"], False), 6),
                                "src": f"{OPENNGC_LABEL} ({ng})", "tier": "catalogue"}
            if hand:
                offsets.append((e["key"], None, offset_arcmin(*hand, out["direction"]["ra"], out["direction"]["dec"])))
        elif hand:
            p = pools[where[e["ids"][0]]][0][e["ids"][0]]["position"]
            offsets.append((e["key"], e["ids"][0], offset_arcmin(*hand, p["ra"], p["dec"])))
        entries.append(out)
    used = sorted(set(need))
    records = [pools[where[i]][0][i] for i in used]
    per_ds: dict[str, int] = {}
    for i in used:
        per_ds[where[i]] = per_ds.get(where[i], 0) + 1
    inputs = input_hashes()
    stamp = hashlib.sha256(json.dumps([inputs, sha256(IDS), SCRIPT_VERSION], sort_keys=True).encode()).hexdigest()[:16]
    credit = {}
    for d in sorted(per_ds):
        p = pools[d][1]["provenance"]
        credit[d] = {"credit": p.get("credit"), "licence_name": p.get("licence_name") or p.get("licence")}
    doc = {"format": FORMAT, "schema": objects_static.SCHEMA,
           "build": {"script": SCRIPT, "script_version": SCRIPT_VERSION, "stamp": stamp},
           "inputs": inputs, "credit": credit, "entries": entries, "records": records}
    text = dumps(doc)
    report = {"entries": len(entries), "records": len(records), "per_dataset": per_ds, "offsets": offsets,
              "raw": len(text.encode()), "gzip": len(gzip.compress(text.encode(), 9, mtime=0)),
              "records_raw": len(dumps(records).encode())}
    if report["raw"] > SIZE_LIMIT:
        raise BuildError(f"{report['raw']} bytes raw is above the {SIZE_LIMIT} byte limit")
    return text, report


def source_doc() -> dict:
    return {"format": "space-maps.rewind-dso-source/1", "ids_sha256": sha256(IDS), "inputs": input_hashes(),
            "openngc_snapshot": {"file": str(OPENNGC.relative_to(ROOT)), "version": OPENNGC_LABEL,
                                 "sha256": sha256(OPENNGC)},
            "note": "Re-read from the repository by --refresh; nothing is downloaded."}


def diff_names(old: str, new: str) -> list[str]:
    """Which top-level parts, entries and records differ between two texts of the file."""
    try:
        a, b = json.loads(old), json.loads(new)
    except ValueError:
        return ["(the committed file is not valid JSON)"]
    out = [f"{k}" for k in ("format", "schema", "build", "inputs", "credit") if a.get(k) != b.get(k)]
    ea, eb = {e["key"]: e for e in a.get("entries", [])}, {e["key"]: e for e in b.get("entries", [])}
    out += [f"entry {k}" for k in sorted(set(ea) | set(eb)) if ea.get(k) != eb.get(k)]
    if [e["key"] for e in a.get("entries", [])] != [e["key"] for e in b.get("entries", [])]:
        out.append("entries order")
    ra, rb = {r["id"]: r for r in a.get("records", [])}, {r["id"]: r for r in b.get("records", [])}
    out += [f"record {k}" for k in sorted(set(ra) | set(rb)) if ra.get(k) != rb.get(k)]
    return out or ["(bytes differ, no part differs)"]


def print_report(rep: dict) -> None:
    print(f"entries {rep['entries']}, records {rep['records']} "
          + ", ".join(f"{d} {n}" for d, n in sorted(rep["per_dataset"].items())))
    print(f"size: records {rep['records_raw']} B; file {rep['raw']} B raw, {rep['gzip']} B gzip -9")
    print("offsets (hand position -> record position, arcmin):")
    for key, rid, off in rep["offsets"]:
        print(f"  {key:10s} {rid or 'OpenNGC NGC0104':18s} {off:6.2f}")


def check() -> int:
    text, rep = build()
    ok = True
    if not OUT.exists():
        print(f"{OUT} is missing", file=sys.stderr)
        return 1
    old = OUT.read_text(encoding="utf-8")
    if old != text:
        ok = False
        print(f"{OUT.name} differs from a fresh build: " + "; ".join(diff_names(old, text)),
              file=sys.stderr)
    if not SOURCE.exists() or json.loads(SOURCE.read_text(encoding="utf-8")) != source_doc():
        ok = False
        print(f"{SOURCE.name} does not match the inputs (run --refresh)", file=sys.stderr)
    print_report(rep)
    print("OK" if ok else "FAILED")
    return 0 if ok else 1


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--check", action="store_true", help="rebuild in memory and compare byte for byte; exit 1 on a difference")
    ap.add_argument("--refresh", action="store_true",
                    help="re-read the in-repo inputs and rewrite SOURCE.json; fetches nothing")
    args = ap.parse_args(argv)
    try:
        if args.refresh:
            SOURCE.write_text(dumps(source_doc()), encoding="utf-8")
            print(f"wrote {SOURCE.relative_to(ROOT)}")
        if args.check:
            return check()
        text, rep = build()
        OUT.write_text(text, encoding="utf-8")
        print(f"wrote {OUT.relative_to(ROOT)}")
        print_report(rep)
    except BuildError as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
