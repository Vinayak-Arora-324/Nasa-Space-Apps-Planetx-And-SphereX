"""Build `frontend/data/rewind-dso.json`: the whole-sky deep-sky subset for "Turn back the sky"."""
from __future__ import annotations

import argparse, csv, gzip, hashlib, json, sys
from pathlib import Path

_S = Path(__file__).resolve()
sys.path[:0] = [str(p) for p in (_S.parent, _S.parents[1]) if str(p) not in sys.path]
import _build_common as bc  # noqa: E402
from spherex_app import objects, objects_static  # noqa: E402

ROOT, SCRIPT, SCRIPT_VERSION, FORMAT, IDS_FORMAT, SIZE_LIMIT = bc.ROOT, "build_rewind_dso.py", 1, "space-maps.rewind-dso/1", "space-maps.rewind-dso-ids/1", 150_000
OBJECTS, SRC_DIR = ROOT / "frontend/data/objects", ROOT / "backend/data/sources/rewind-dso"
IDS, SOURCE, OUT = SRC_DIR / "ids.json", SRC_DIR / "SOURCE.json", ROOT / "frontend/data/rewind-dso.json"
OPENNGC, OPENNGC_LABEL = ROOT / "backend/data/sources/nebulae/openngc-36cb178a-NGC.csv.gz", "OpenNGC v20260501"
DATASETS = ("galaxies", "nebulae", "hr23-clusters", "bh-curated")

class BuildError(ValueError):
    pass

sha256 = lambda p: bc.sha256(Path(p).read_bytes())  # noqa: E731
dumps = lambda obj: bc.dumps_compact(obj, newline=True).decode("utf-8")  # noqa: E731
_input_hashes = lambda: {**{d: sha256(OBJECTS / d / "manifest.json") for d in DATASETS}, "openngc": sha256(OPENNGC)}  # noqa: E731
_source_doc = lambda: {"format": "space-maps.rewind-dso-source/1", "ids_sha256": sha256(IDS), "inputs": _input_hashes(),
                       "openngc_snapshot": {"file": str(OPENNGC.relative_to(ROOT)), "version": OPENNGC_LABEL, "sha256": sha256(OPENNGC)},
                       "note": "Re-read from the repository by --refresh; nothing is downloaded."}  # noqa: E731

def openngc_row(name: str) -> dict:
    with gzip.open(OPENNGC, "rt", encoding="utf-8") as f:
        for row in csv.DictReader(f, delimiter=";"):
            if row["Name"] == name:
                return row
    raise BuildError(f"{OPENNGC.name}: no row {name}")

def build() -> tuple[str, dict]:
    doc_in = json.loads(IDS.read_text(encoding="utf-8"))
    if doc_in.get("format") != IDS_FORMAT:
        raise BuildError(f"{IDS}: format must be {IDS_FORMAT!r}")
    entries_in = doc_in["entries"]
    need = [i for e in entries_in for i in e["ids"]]
    remaining, found, where, manifests = set(need), {}, {}, {}
    for d in DATASETS:
        recs, manifests[d] = bc.load_records_by_id(OBJECTS / d, remaining)
        for i, rec in recs.items():
            found[i], where[i] = rec, d
            remaining.discard(i)
    if missing := [i for i in need if i not in where]:
        raise BuildError("ids missing from the built datasets: " + ", ".join(missing))
    entries, offsets = [], []
    for e in entries_in:
        out, hand = {k: v for k, v in e.items() if k not in ("hand", "direction_from")}, e.get("hand")
        if df := e.get("direction_from"):
            row = openngc_row(df)
            ra, dec = round(bc.sexagesimal(row["RA"], hours=True), 6), round(bc.sexagesimal(row["Dec"], hours=False), 6)
            out["direction"] = {"ra": ra, "dec": dec, "src": f"{OPENNGC_LABEL} (NGC {df[3:].lstrip('0')})", "tier": "catalogue"}
            if hand:
                offsets.append((e["key"], None, objects.angsep_deg(*hand, ra, dec) * 60.0))
        elif hand:
            p = found[e["ids"][0]]["position"]
            offsets.append((e["key"], e["ids"][0], objects.angsep_deg(*hand, p["ra"], p["dec"]) * 60.0))
        entries.append(out)
    used = sorted(set(need))
    records, per_ds, inputs = [found[i] for i in used], bc.by_counter(used, lambda i: where[i]), _input_hashes()
    stamp = hashlib.sha256(json.dumps([inputs, sha256(IDS), SCRIPT_VERSION], sort_keys=True).encode()).hexdigest()[:16]
    credit = {d: {"credit": manifests[d]["provenance"].get("credit"), "licence_name": manifests[d]["provenance"].get("licence_name") or manifests[d]["provenance"].get("licence")} for d in sorted(per_ds)}
    text = dumps({"format": FORMAT, "schema": objects_static.SCHEMA, "build": {"script": SCRIPT, "script_version": SCRIPT_VERSION, "stamp": stamp},
                  "inputs": inputs, "credit": credit, "entries": entries, "records": records})
    raw_bytes = text.encode()
    rep = {"entries": len(entries), "records": len(records), "per_dataset": per_ds, "offsets": offsets, "raw": len(raw_bytes),
           "gzip": len(gzip.compress(raw_bytes, 9, mtime=0)), "records_raw": len(dumps(records).encode())}
    if rep["raw"] > SIZE_LIMIT:
        raise BuildError(f"{rep['raw']} bytes raw is above the {SIZE_LIMIT} byte limit")
    return text, rep

def _diff_names(old: str, new: str) -> list[str]:
    try:
        a, b = json.loads(old), json.loads(new)
    except ValueError:
        return ["(the committed file is not valid JSON)"]
    out = [k for k in ("format", "schema", "build", "inputs", "credit") if a.get(k) != b.get(k)]
    for label, field, key in (("entry", "entries", "key"), ("record", "records", "id")):
        ma, mb = {x[key]: x for x in a.get(field, [])}, {x[key]: x for x in b.get(field, [])}
        out += [f"{label} {k}" for k in sorted(ma | mb) if ma.get(k) != mb.get(k)]
        if field == "entries" and [x[key] for x in a.get(field, [])] != [x[key] for x in b.get(field, [])]:
            out.append("entries order")
    return out or ["(bytes differ, no part differs)"]

def _print_report(rep: dict) -> None:
    print(f"entries {rep['entries']}, records {rep['records']} " + ", ".join(f"{d} {n}" for d, n in sorted(rep["per_dataset"].items())))
    print(f"size: records {rep['records_raw']} B; file {rep['raw']} B raw, {rep['gzip']} B gzip -9")
    print("offsets (hand position -> record position, arcmin):\n" + "\n".join(f"  {k:10s} {r or 'OpenNGC NGC0104':18s} {o:6.2f}" for k, r, o in rep["offsets"]))

def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--refresh", action="store_true")
    args = ap.parse_args(argv)
    try:
        if args.refresh:
            SOURCE.write_text(dumps(_source_doc()), encoding="utf-8")
            print(f"wrote {SOURCE.relative_to(ROOT)}")
        text, rep = build()
        if args.check:
            if not OUT.exists():
                print(f"{OUT} is missing", file=sys.stderr)
                return 1
            old, ok = OUT.read_text(encoding="utf-8"), True
            if old != text:
                ok = False
                print(f"{OUT.name} differs from a fresh build: " + "; ".join(_diff_names(old, text)), file=sys.stderr)
            if not SOURCE.exists() or json.loads(SOURCE.read_text(encoding="utf-8")) != _source_doc():
                ok = False
                print(f"{SOURCE.name} does not match the inputs (run --refresh)", file=sys.stderr)
            _print_report(rep)
            print("OK" if ok else "FAILED")
            return 0 if ok else 1
        OUT.write_text(text, encoding="utf-8")
        print(f"wrote {OUT.relative_to(ROOT)}")
        _print_report(rep)
    except BuildError as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    return 0

if __name__ == "__main__":
    sys.exit(main())
