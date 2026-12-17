"""Build the `hr23-clusters` object dataset: the Hunt & Reffert open and globular cluster census."""
from __future__ import annotations

import gzip, json, re, sys
from collections import Counter
from decimal import Decimal, ROUND_FLOOR
from pathlib import Path

_S = Path(__file__).resolve()
sys.path[:0] = [str(p) for p in (_S.parent, _S.parents[1]) if str(p) not in sys.path]
import _build_common as bc  # noqa: E402
from spherex_app import objects, objects_static  # noqa: E402

ROOT, DATASET, SCRIPT, SCRIPT_VERSION = bc.ROOT, "hr23-clusters", "backend/scripts/build_objects_hr23.py", 2
OUT, SOURCES = ROOT / "frontend/data/objects" / DATASET, ROOT / "backend/data/sources" / DATASET
VIZIER_ID, TABLE = "J/A+A/686/A42", "J/A+A/686/A42/clusters"
QUERY = "?-source=J/A%2BA/686/A42/clusters&-out.max=unlimited&-out.all"
MIRRORS = ("https://vizier.cds.unistra.fr/viz-bin/asu-tsv", "https://vizier.cfa.harvard.edu/viz-bin/asu-tsv")
EXPECTED_ROWS, EXPECTED_SHA256 = 7167, "0469c5baec7ccf0431aeb129fb0b06507eee55d499453717a759c8e0ab55d579"
MEMBERS_TABLE, MEMBERS_COLUMNS = "J/A+A/686/A42/members", ("ID", "GaiaDR3", "Prob", "inrt")
MEMBERS_MIRRORS = (*MIRRORS, "https://vizier.idia.ac.za/viz-bin/asu-tsv")
MEMBERS_QUERY = "?-source=J/A%2BA/686/A42/members&-out=ID,GaiaDR3,Prob,inrt&-out.max=unlimited&ID="
MEMBERS_MAX_DIST_PC, MEMBERS_MAX_BYTES, MEMBERS_BATCH_IDS, MEMBERS_BATCH_ROWS = 500, 4_000_000, 60, 15000
MEMBERS_FORMAT, SRC_MEMBERS = "space-maps.cluster-members/1", "Hunt & Reffert 2024, table 2 (J/A+A/686/A42/members); probabilities truncated to thousandths"
CATALOGUE, LICENCE, URL = "Hunt & Reffert 2024 (open and globular clusters in Gaia DR3)", bc.VIZIER_TERMS, "https://cdsarc.cds.unistra.fr/viz-bin/cat/J/A+A/686/A42"
CITATION = "Hunt & Reffert 2024, A&A 686, A42 (2024A&A...686A..42H), doi:10.26093/cds/vizier.36860042; Hunt & Reffert 2023, A&A 673, A114 (2023A&A...673A.114H) for the cluster census and the quality cut"
COLUMNS = ("Name", "ID", "AllNames", "Type", "CST", "N", "RA_ICRS", "DE_ICRS", "r50", "r50pc", "Plx", "e_Plx",
           "dist16", "dist50", "dist84", "globalPlx", "CMDCl50", "logAge16", "logAge50", "logAge84",
           "AV16", "AV50", "AV84", "rJpc", "probJ", "MassJ", "e_MassJ", "MassTot", "e_MassTot", "Note")
SRC_DIST = "Hunt & Reffert 2024 (maximum-likelihood distance from member parallaxes)"
SRC_DIST_GLOBAL = SRC_DIST + "; no star-by-star parallax offset correction was possible (global offset used)"
TYPE_LABEL = {"o": "open cluster", "m": "moving group", "g": "globular cluster", "d": "too distant (d >= 15 kpc)", "r": "rejected"}
CLASS_LABEL = {"o": "bound cluster", "m": "moving group"}
COMMON_NAMES = {"Melotte_22": "Pleiades", "Melotte_25": "Hyades", "NGC_2632": "Praesepe", "Melotte_111": "Coma Star Cluster",
                "Melotte_20": "Alpha Persei Cluster", "NGC_6475": "Ptolemy Cluster", "NGC_6405": "Butterfly Cluster",
                "NGC_6705": "Wild Duck Cluster", "NGC_4755": "Jewel Box"}
SOURCE_NOTE = ("Pinned inputs of backend/scripts/build_objects_hr23.py. Regenerate with --refresh (both) or --refresh-members. `sha256` is of the uncompressed committed bytes "
               "(the columns used, rows sorted by ID, and for the members by GaiaDR3); `source_sha256` is of the full original download with its # comment lines stripped "
               "(for the members: of the batches' downloads, each stripped, concatenated in request order).")
_d, _num, sha256, write_gz = bc.dec_or_none, bc.num, bc.sha256, bc.write_gz

strip_comments = lambda raw: bc.strip_comments(raw, drop_blank=False)  # noqa: E731
provenance = lambda snapshot_date: bc.make_provenance(DATASET, CATALOGUE, f"{VIZIER_ID}, retrieved {snapshot_date}")  # noqa: E731
members_url = lambda base, ids: base + MEMBERS_QUERY + "=" + ",=".join(ids)  # noqa: E731
display_name = lambda row: (COMMON_NAMES[k], True) if (k := row["Name"].strip()) in COMMON_NAMES else (k.replace("_", " "), False)  # noqa: E731

def is_reliable(row: dict) -> bool:
    return (row.get("Type") or "").strip() != "r" and (cst := _d(row.get("CST"))) is not None and (cmd := _d(row.get("CMDCl50"))) is not None and cst >= Decimal("5.0") and cmd >= Decimal("0.5")

def _err_q(row: dict, col: str, err_col: str, src: str, unit: str) -> dict | None:
    if (v := _d(row.get(col))) is None:
        return None
    e = _d(row.get(err_col))
    lo, hi = (max(v - e, Decimal(0)), v + e) if e is not None and e > 0 else (None, None)
    return objects.quantity(_num(v, 8), src, "inferred", unit, None if lo is None else _num(lo, 8), None if hi is None else _num(hi, 8))

def cluster_record(row: dict, prov: dict) -> dict | None:
    ra, dec, d50 = _d(row.get("RA_ICRS")), _d(row.get("DE_ICRS")), _d(row.get("dist50"))
    if ra is None or dec is None or d50 is None:
        return None
    name_key, typ = row["Name"].strip(), (row.get("Type") or "").strip()
    plx, eplx = _d(row.get("Plx")), _d(row.get("e_Plx"))
    snr = None if plx is None or eplx is None or eplx <= 0 else float(plx / eplx)
    measured = snr is not None and snr >= 5.0
    def _q(val, src, unit=None, tier="inferred", lo=None, hi=None, sig=8):
        return objects.quantity(_num(val, sig), src, tier, unit, None if lo is None else _num(lo, sig), None if hi is None else _num(hi, sig))
    pos = {"model": "fixed", "ra": _num(ra % 360), "dec": _num(dec), "epoch": 2016.0, "method": "cluster-parallax",
           "dist": _q(d50, SRC_DIST_GLOBAL if (row.get("globalPlx") or "").strip() == "1" else SRC_DIST, "pc", "measured" if measured else "inferred", _d(row.get("dist16")), _d(row.get("dist84")), 10)}
    r50pc, r50 = _d(row.get("r50pc")), _d(row.get("r50"))
    size = None if r50pc is None and r50 is None else {
        "radius": None if r50pc is None else _q(r50pc, "Hunt & Reffert 2024 (radius containing 50% of members)", "pc", "catalogue"),
        "angular": None if r50 is None else {"major": _q(2 * r50, "twice the radius containing 50% of members (Hunt & Reffert 2024)", "deg", "catalogue"), "minor": None, "pa": None}}
    props: dict[str, dict] = {"quality": objects.quantity("reliable" if is_reliable(row) else "candidate", "Hunt & Reffert 2023 quality cut: CST >= 5 and CMD class >= 0.5", "catalogue")}
    if (n := _d(row.get("N"))) is not None:
        props["n_members"] = objects.quantity(int(n), "Hunt & Reffert 2024 (number of member stars)", "catalogue")
    if (mid := _d(row.get("logAge50"))) is not None:
        gyr = lambda x: _num(10 ** float(x) / 1e9, 6)  # noqa: E731
        lo, hi = _d(row.get("logAge16")), _d(row.get("logAge84"))
        props["age"] = objects.quantity(gyr(mid), "CMD fit (neural network), Hunt & Reffert 2023/2024", "inferred", "Gyr", None if lo is None else gyr(lo), None if hi is None else gyr(hi))
    if (av := _d(row.get("AV50"))) is not None:
        props["extinction"] = _q(av, "CMD fit (neural network), Hunt & Reffert 2023/2024 (A_V)", "mag", "inferred", _d(row.get("AV16")), _d(row.get("AV84")), 12)
    if typ:
        props["type"] = objects.quantity(TYPE_LABEL.get(typ, f"type {typ}, see Hunt & Reffert 2024"), "Hunt & Reffert 2024 (object type)", "catalogue")
        if typ in CLASS_LABEL:
            props["class"] = objects.quantity(CLASS_LABEL[typ], "Hunt & Reffert 2024 (bound open cluster: Jacobi radius probability >= 0.5 and M_J >= 40 Msun)", "catalogue")
    for k, q in (("mass", _err_q(row, "MassTot", "e_MassTot", "total observed mass, Hunt & Reffert 2024", "Msun")),
                 ("mass_jacobi", _err_q(row, "MassJ", "e_MassJ", "mass within the Jacobi radius, Hunt & Reffert 2024", "Msun")),
                 ("jacobi_radius", _q(rj, "best-fitting Jacobi radius, Hunt & Reffert 2024", "pc") if (rj := _d(row.get("rJpc"))) is not None else None),
                 ("parallax_snr", _q(snr, "mean parallax / its standard error, Hunt & Reffert 2024", None, "catalogue", sig=6) if snr is not None else None),
                 ("note", objects.quantity(note, "Hunt & Reffert 2024 (reason the cluster was rejected)", "catalogue") if (note := (row.get("Note") or "").strip()) else None)):
        if q is not None:
            props[k] = q
    name, curated = display_name(row)
    if curated:
        props["common_name"] = objects.quantity(name, "curated common name", "catalogue")
    desigs = list(dict.fromkeys([name_key.replace("_", " "), *(p.strip().replace("_", " ") for p in (row.get("AllNames") or "").split(",") if p.strip())]))
    return objects.record(id=f"hr23:{name_key}", kind="cluster", name=name, designations=desigs, position=pos, size=size, props=props, provenance=prov,
                          evidence="measured" if measured else "derived", render={})

def build_records(rows: list[dict], snapshot_date: str) -> tuple[list[dict], dict]:
    prov, records, n_excl = provenance(snapshot_date), [], 0
    for row in rows:
        if (rec := cluster_record(row, prov)) is None:
            n_excl += 1
        else:
            records.append(rec)
    return records, {
        "rows_read": len(rows), "records_written": len(records), "excluded": {"missing position or distance": n_excl} if n_excl else {},
        "by_type": bc.by_counter(records, lambda r: r["props"]["type"]["v"] if "type" in r["props"] else "(none)"),
        "by_quality": bc.by_counter(records, lambda r: r["props"]["quality"]["v"]), "by_evidence": bc.by_counter(records, lambda r: r["evidence"]),
        "without_age": sum(1 for r in records if "age" not in r["props"]), "without_extinction": sum(1 for r in records if "extinction" not in r["props"]),
        "without_mass": sum(1 for r in records if "mass" not in r["props"]), "parallax_snr_below_5": sum(1 for r in records if r["evidence"] == "derived"),
        "global_parallax_offset": sum(1 for r in records if r["position"]["dist"]["src"] == SRC_DIST_GLOBAL), "common_names": sum(1 for r in records if "common_name" in r["props"]),
    }

def parse_raw(raw: bytes) -> list[dict]:
    rows = bc.parse_vizier(raw)
    if not rows:
        raise SystemExit("the download has no table")
    if missing := [c for c in COLUMNS if c not in rows[0]]:
        raise SystemExit(f"the download lacks columns: {', '.join(missing)}")
    return rows

def check_raw(raw: bytes, *, pinned: bool) -> list[dict]:
    rows = parse_raw(raw)
    if len(rows) != EXPECTED_ROWS:
        raise SystemExit(f"expected {EXPECTED_ROWS} rows, got {len(rows)} (truncated download?)")
    if pinned and sha256(strip_comments(raw)) != EXPECTED_SHA256:
        raise SystemExit("sha256 of the download differs from the pin; refusing it (update EXPECTED_SHA256 deliberately if the catalogue was revised)")
    return rows

def load_snapshot(directory: Path) -> dict:
    meta = json.loads((directory / "SOURCE.json").read_text(encoding="utf-8"))
    by_role = {f.get("role"): f for f in meta["files"]}
    if "clusters" not in by_role:
        raise SystemExit("SOURCE.json has no clusters entry")
    read = lambda f: bc.read_csv_bytes(bc.read_verified_gz(directory / f["file"], f["sha256"], msg=f"{f['file']}: sha256 differs from SOURCE.json"))  # noqa: E731
    f, mf = by_role["clusters"], by_role.get("members")
    return {"meta": meta, "file": f, "rows": read(f), "members_file": mf, "member_rows": None if mf is None else read(mf)}

def license_text(which: str) -> str:
    folder, covered = (
        ("backend/data/sources/hr23-clusters/",
         f"- `clusters-hr24-*.csv.gz`: the Hunt & Reffert 2024 cluster table from VizieR ({VIZIER_ID}), columns selected;\n"
         f"- `members-hr24-*.csv.gz`: the Hunt & Reffert 2024 members table (table 2, `{MEMBERS_TABLE}`) from VizieR, for the clusters within {MEMBERS_MAX_DIST_PC} pc, columns ID, GaiaDR3, Prob, inrt;\n"
         "- `SOURCE.json`, the inputs' hashes, URLs and retrieval dates;\n- this file.")
        if which == "sources" else
        ("frontend/data/objects/hr23-clusters/",
         f"- `manifest.json`;\n- `tiles/*.json`, the cluster records;\n- `members/*.json`, the member stars of each cluster within {MEMBERS_MAX_DIST_PC} pc;\n- this file."))
    return f"""# Licence and credits: hr23-clusters data

Applies to **every file in `{folder}`**:

{covered}

## Terms

The values come from the Hunt & Reffert catalogue as served by VizieR (CDS Strasbourg), under VizieR's terms of use
({LICENCE}). Please cite:

- {CITATION}

Hunt & Reffert derived the cluster positions, distances, sizes and memberships from Gaia DR3 data
({bc.GAIA_CREDIT}). Nothing is relicensed here: the catalogue values keep VizieR's terms, and the underlying Gaia
data keep ESA's.

## The members folder

The `members/` folder of the dataset (`frontend/data/objects/hr23-clusters/members/`) and the members snapshot hold
Gaia-derived values: the Hunt & Reffert 2024 members table (table 2, `{MEMBERS_TABLE}`) lists, for each cluster
within {MEMBERS_MAX_DIST_PC} pc, its member stars by Gaia DR3 source id with a membership probability and a
tidal-radius flag. Credit: ESA/Gaia/DPAC. The Gaia data are available under CC BY-NC 3.0 IGO (non-commercial use),
and the table keeps VizieR's terms of use ({LICENCE}), as for the clusters table.

## Code

The code that builds these files (`backend/scripts/build_objects_hr23.py`) and the rest of the repository are
under the MIT licence (see the repository `LICENSE`).
"""

member_clusters = lambda rows: sorted((r for r in rows if _d(r.get("RA_ICRS")) is not None and _d(r.get("DE_ICRS")) is not None and (d50 := _d(r.get("dist50"))) is not None and d50 <= MEMBERS_MAX_DIST_PC), key=lambda r: int(r["ID"]))  # noqa: E731

def thousandths(prob: str) -> int:
    d = Decimal(prob)
    if not Decimal(0) <= d <= Decimal(1):
        raise SystemExit(f"membership probability {prob!r} is outside [0, 1]")
    return int((d * 1000).quantize(Decimal(1), rounding=ROUND_FLOOR))

def check_member_counts(clusters: list[dict], member_rows: list[dict]) -> None:
    have, want = Counter(r["ID"] for r in member_rows), {r["ID"]: int(_d(r["N"])) for r in clusters}
    bad = [f"{r['Name']} (ID {r['ID']}): {have.get(r['ID'], 0)} member rows, N = {want[r['ID']]}" for r in clusters if have.get(r["ID"], 0) != want[r["ID"]]]
    extra = sorted(set(have) - set(want), key=int)
    if bad or extra:
        raise SystemExit("the members table does not match the clusters table:\n  " + "\n  ".join(
            bad[:20] + ([f"{len(bad) - 20} more"] if len(bad) > 20 else []) + ([f"member rows of clusters not within {MEMBERS_MAX_DIST_PC} pc: {extra[:10]}"] if extra else [])))

def _build_member_files(clusters: list[dict], member_rows: list[dict]) -> tuple[dict[str, bytes], dict[str, tuple[int, int]]]:
    check_member_counts(clusters, member_rows)
    by_id: dict[str, list[tuple[int, int, int]]] = {}
    for r in member_rows:
        by_id.setdefault(r["ID"], []).append((int(r["GaiaDR3"]), thousandths(r["Prob"]), int(r["inrt"])))
    out, counts = {}, {}
    for c in clusters:
        ms = sorted(by_id[c["ID"]])
        n, n_p50, fname = len(ms), sum(1 for _, p, _ in ms if p >= 500), f"{c['ID']}.json"
        out[fname] = bc.dumps_compact({"format": MEMBERS_FORMAT, "cluster": f"hr23:{c['Name'].strip()}", "src": SRC_MEMBERS,
                                       "n": n, "n_p50": n_p50, "members": [[str(g), p, i] for g, p, i in ms]}, sort_keys=False, newline=True)
        counts[fname] = (n, n_p50)
    return out, counts

def build_from(rows: list[dict], prov_full: dict, snapshot_date: str, out_dir: Path, member_rows: list[dict] | None, members_prov: dict | None) -> dict:
    if member_rows is None or members_prov is None:
        raise SystemExit("no members snapshot: run --refresh-members")
    records, report = build_records(rows, snapshot_date)
    clusters = member_clusters(rows)
    files, counts = _build_member_files(clusters, member_rows)
    total = sum(len(v) for v in files.values())
    gz = sum(len(gzip.compress(v, compresslevel=9, mtime=0)) for v in files.values())
    big = max(files, key=lambda k: (len(files[k]), k)) if files else None
    mrep = {"clusters": len(files), "members": len(member_rows), "members_p50": sum(c[1] for c in counts.values()), "bytes": total,
            "gzip_bytes": gz, "largest": None if big is None else {"id": big.removesuffix(".json"), "bytes": len(files[big])}}
    if mrep["bytes"] > MEMBERS_MAX_BYTES:
        raise SystemExit(f"the member files total {mrep['bytes']:,} bytes on disk ({mrep['gzip_bytes']:,} gzipped), above the {MEMBERS_MAX_BYTES:,} byte cap: stop and ask before shipping them (docs/object-framework.md 20.17 item 4)")
    report["members"] = mrep
    by_name = {f"hr23:{c['Name'].strip()}": c["ID"] for c in clusters}
    for rec in records:
        if rec["id"] in by_name:
            rec["assets"] = {"members": f"members/{by_name[rec['id']]}.json"}
    out = Path(out_dir)
    m = objects_static.write_dataset(records, out, dataset=DATASET, kinds=["cluster"], provenance=dict(prov_full, members=members_prov),
                                     build={"script": SCRIPT, "script_version": SCRIPT_VERSION, "report": report}, band_deg=10, precedence=50,
                                     src_table=True, record_defaults={"provenance": provenance(snapshot_date)}, compact=True)
    mdir = out / "members"
    mdir.mkdir(parents=True, exist_ok=True)
    for old in list(mdir.iterdir()):
        old.unlink() if old.is_file() else None
    for name, data in files.items():
        (mdir / name).write_bytes(data)
    m["members"] = {"prob": "truncated to thousandths", "max_dist_pc": MEMBERS_MAX_DIST_PC, "count": len(files), "members": len(member_rows),
                    "files": {name.removesuffix(".json"): {"n": counts[name][0], "sha256": sha256(data)} for name, data in files.items()}}
    (out / objects_static.MANIFEST).write_bytes(objects_static._dumps(m).encode("utf-8"))
    (out / "LICENSE.md").write_text(license_text("dataset"), encoding="utf-8")
    return m

def verify_members(out: Path) -> list[str]:
    try:
        m = json.loads((out / objects_static.MANIFEST).read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        return [f"manifest unreadable: {e}"]
    if not isinstance(mm := m.get("members"), dict) or not isinstance(mm.get("files"), dict):
        return ["manifest has no members map"]
    mdir = out / "members"
    on_disk, want = ({p.name for p in mdir.iterdir()} if mdir.is_dir() else set()), {f"{k}.json" for k in mm["files"]}
    problems = [f"members/{n}: not in the manifest" for n in sorted(on_disk - want)] + [f"members/{n}: listed in the manifest, missing on disk" for n in sorted(want - on_disk)]
    rows = 0
    for k, info in sorted(mm["files"].items(), key=lambda kv: int(kv[0]) if kv[0].isdigit() else -1):
        if (p := mdir / f"{k}.json").is_file():
            if sha256(data := p.read_bytes()) != info.get("sha256"):
                problems.append(f"members/{k}.json: sha256 does not match the manifest")
            try:
                doc = json.loads(data)
            except ValueError:
                problems.append(f"members/{k}.json: not JSON")
                continue
            if doc.get("format") != MEMBERS_FORMAT or doc.get("n") != info.get("n") or len(doc.get("members", ())) != info.get("n"):
                problems.append(f"members/{k}.json: format or count differs from the manifest")
            rows += len(doc.get("members", ()))
    if rows != mm.get("members") or len(mm["files"]) != mm.get("count"):
        problems.append("manifest members count or rows differ from the files")
    try:
        ds = objects_static.load_dataset(out)
        assets = {r["id"]: r["assets"].get("members") for t in ds.manifest["tiles"] for r in objects_static._read_tile(ds, t) if "assets" in r}
    except objects_static.DatasetError as e:
        return problems + [str(e)]
    problems += [f"{rid}: assets.members {path!r} has no member file" for rid, path in assets.items()
                 if path is None or path.removeprefix("members/").removesuffix(".json") not in mm["files"]]
    if len(assets) != len(mm["files"]):
        problems.append(f"{len(assets)} records carry assets.members, the manifest lists {len(mm['files'])} files")
    return problems

def build(out_dir: Path, sources: Path = SOURCES, local: Path | None = None) -> dict:
    snap = load_snapshot(sources)
    f, mf = snap["file"], snap["members_file"]
    prov = lambda v=None: {"catalogue": CATALOGUE, "version": v or f"{VIZIER_ID}, retrieved {f['retrieved']}", "vizier_id": VIZIER_ID, "table": TABLE, "citation": CITATION, "licence": LICENCE, "url": URL, "query_url": f["query_url"], "mirror": f.get("mirror"), "retrieved": f["retrieved"], "source_sha256": f["source_sha256"], "source_rows": f["rows"], "snapshot_file": f["file"], "snapshot_sha256": f["sha256"], "credit": f"Hunt & Reffert 2024, from Gaia DR3 ({bc.GAIA_CREDIT})"}  # noqa: E731
    mprov = None if mf is None else {"table": MEMBERS_TABLE, "src": SRC_MEMBERS, "licence": LICENCE, "query_url": mf["query_url"], "mirror": mf.get("mirror"), "retrieved": mf["retrieved"], "source_sha256": mf["source_sha256"], "source_rows": mf["rows"], "snapshot_file": mf["file"], "snapshot_sha256": mf["sha256"], "max_dist_pc": MEMBERS_MAX_DIST_PC, "credit": f"Hunt & Reffert 2024, from Gaia DR3 ({bc.GAIA_CREDIT}); Gaia data CC BY-NC 3.0 IGO"}
    if local is None:
        return build_from(snap["rows"], prov(), f["retrieved"], out_dir, snap["member_rows"], mprov)
    raw = local.read_bytes()
    rows = check_raw(raw, pinned=False)
    stripped, extracted = sha256(strip_comments(raw)), bc.canonical_csv(rows, COLUMNS, key=lambda r: (int(r["ID"]), r["Name"]))
    full = prov(f"{VIZIER_ID}, local file {local.name}") | {"retrieved": None, "query_url": None, "mirror": None, "source_sha256": stripped, "source_rows": len(rows), "snapshot_file": None, "snapshot_sha256": sha256(extracted)}
    return build_from(bc.read_csv_bytes(extracted), full, f"local {stripped[:12]}", out_dir, snap["member_rows"], mprov)

def _write_source(directory: Path, role: str, entry: dict) -> None:
    path = directory / "SOURCE.json"
    old = json.loads(path.read_text(encoding="utf-8"))["files"] if path.is_file() else []
    bc.write_source_json(directory, {"dataset": DATASET, "note": SOURCE_NOTE, "files": sorted([f for f in old if f.get("role") != role] + [entry], key=lambda f: f["role"])})

def _replace_gz(directory: Path, pattern: str, name: str, data: bytes) -> None:
    directory.mkdir(parents=True, exist_ok=True)
    for old in directory.glob(pattern):
        old.unlink()
    write_gz(directory / name, data)

def refresh(directory: Path, local: Path | None = None) -> None:
    today = bc.today_utc()
    if local is None:
        errors = []
        for base in MIRRORS:
            try:
                raw = bc.http_get(url := base + QUERY)
                check_raw(raw, pinned=True)
                mirror, retrieved = base.split("/viz-bin")[0].removeprefix("https://"), today
                break
            except (RuntimeError, SystemExit) as e:
                errors.append(f"{base}: {e}")
        else:
            raise SystemExit("no VizieR server returned the complete table:\n  " + "\n  ".join(errors))
    else:
        raw = local.read_bytes()
        check_raw(raw, pinned=True)
        text = raw[:4000].decode("utf-8", "replace")
        m, u = re.search(r"request_date=(\d{4}-\d\d-\d\d)", text), re.search(r"request=(\S+)", text)
        retrieved, url = (m.group(1) if m else today), (u.group(1) if u else MIRRORS[-1] + QUERY)
        mirror = url.split("/viz-bin")[0].removeprefix("https://") if "request=" in text else "(local file)"
    rows = parse_raw(raw)
    data, name = bc.canonical_csv(rows, COLUMNS, key=lambda r: (int(r["ID"]), r["Name"])), f"clusters-hr24-{retrieved}.csv.gz"
    _replace_gz(directory, "clusters-hr24-*.csv.gz", name, data)
    _write_source(directory, "clusters", {"file": name, "role": "clusters", "sha256": sha256(data), "source_sha256": sha256(strip_comments(raw)),
                                          "source_bytes": len(raw), "retrieved": retrieved, "query_url": url, "mirror": mirror,
                                          "vizier_id": VIZIER_ID, "table": TABLE, "rows": len(rows), "columns": list(COLUMNS), "citation": CITATION, "licence": LICENCE})

def member_batches(clusters: list[dict]) -> list[list[dict]]:
    batches, cur, rows = [], [], 0
    for c in clusters:
        n = int(_d(c["N"]))
        if cur and (len(cur) >= MEMBERS_BATCH_IDS or rows + n > MEMBERS_BATCH_ROWS):
            batches.append(cur)
            cur, rows = [], 0
        cur.append(c)
        rows += n
    return batches + ([cur] if cur else [])

def parse_members_raw(raw: bytes) -> list[dict]:
    lines = [ln for ln in strip_comments(raw).decode("utf-8", "replace").splitlines() if ln != ""]
    if len(lines) < 3 or lines[0].split("\t") != list(MEMBERS_COLUMNS) or not lines[2].lstrip().startswith("-"):
        raise SystemExit("not a members table download")
    rows = []
    for line in lines[3:]:
        cells = [c.strip() for c in line.split("\t")]
        if len(cells) != len(MEMBERS_COLUMNS) or not all(cells) or not cells[0].isdigit() or not cells[1].isdigit() or cells[3] not in ("0", "1"):
            raise SystemExit(f"truncated or malformed row: {line[:80]!r}")
        thousandths(cells[2])
        rows.append(dict(zip(MEMBERS_COLUMNS, cells)))
    return rows

def refresh_members(directory: Path) -> None:
    snap = load_snapshot(directory)
    clusters = member_clusters(snap["rows"])
    mirrors, used, rows, raws, batches = list(MEMBERS_MIRRORS), [], [], [], member_batches(clusters)
    for k, batch in enumerate(batches, 1):
        ids, want, errors = [c["ID"] for c in batch], {c["ID"]: int(_d(c["N"])) for c in batch}, []
        for base in list(mirrors):
            try:
                raw = bc.http_get(members_url(base, ids), timeout=120.0)
                got = parse_members_raw(raw)
                if dict(have := Counter(r["ID"] for r in got)) != want:
                    wrong = [f"ID {i}: {have.get(i, 0)} rows, N = {n}" for i, n in want.items() if have.get(i, 0) != n]
                    raise SystemExit("member counts differ from the clusters table: " + "; ".join(wrong[:5]) + ("" if set(have) <= set(want) else f"; unexpected IDs {sorted(set(have) - set(want))[:5]}"))
            except (RuntimeError, SystemExit) as e:
                errors.append(f"{base}: {e}")
                mirrors.append(mirrors.pop(mirrors.index(base)))
                continue
            if (host := base.split("/viz-bin")[0].removeprefix("https://")) not in used:
                used.append(host)
            rows += got
            raws.append(strip_comments(raw))
            break
        else:
            raise SystemExit(f"refusing the members refresh; batch {k}/{len(batches)} (IDs {ids[0]}..{ids[-1]}) failed on every server:\n  " + "\n  ".join(errors))
        if k % 5 == 0 or k == len(batches):
            print(f"  members: batch {k}/{len(batches)}, {len(rows):,} rows so far ({', '.join(used)})")
    check_member_counts(clusters, rows)
    if len({(r["ID"], r["GaiaDR3"]) for r in rows}) != len(rows):
        raise SystemExit("refusing the members refresh: a (cluster, source) pair appears twice")
    data, raw_all, mirror, retrieved = bc.canonical_csv(rows, MEMBERS_COLUMNS, key=lambda r: (int(r["ID"]), int(r["GaiaDR3"]))), b"".join(raws), ", ".join(used), bc.today_utc()
    name = f"members-hr24-{retrieved}.csv.gz"
    _replace_gz(directory, "members-hr24-*.csv.gz", name, data)
    _write_source(directory, "members", {
        "file": name, "role": "members", "sha256": sha256(data), "source_sha256": sha256(raw_all), "source_bytes": len(raw_all), "retrieved": retrieved, "mirror": mirror,
        "query_url": "https://" + mirror.split(", ")[0] + "/viz-bin/asu-tsv" + MEMBERS_QUERY + "=<id>,=<id>,...",
        "query": f"ASU list constraint on ID, in batches of up to {MEMBERS_BATCH_IDS} clusters or {MEMBERS_BATCH_ROWS} members, for the {len(clusters)} clusters with dist50 <= {MEMBERS_MAX_DIST_PC} pc in {snap['file']['file']}; every cluster's row count equals its N",
        "vizier_id": VIZIER_ID, "table": MEMBERS_TABLE, "rows": len(rows), "clusters": len(clusters), "columns": list(MEMBERS_COLUMNS), "citation": CITATION, "licence": LICENCE})

def main() -> int:
    ap = bc.dataset_parser(__doc__, OUT, SOURCES, local=True, refresh=True)
    ap.add_argument("--refresh-members", action="store_true")
    a = ap.parse_args()
    if a.refresh:
        refresh(a.sources, a.local)
        print(f"snapshot written to {a.sources}")
        a.local = None
    if a.refresh or a.refresh_members:
        refresh_members(a.sources)
        print(f"members snapshot written to {a.sources}")
    if a.check:
        return bc.check_dataset_dir(a.out, lambda tmp: build(tmp, a.sources, a.local),
                                    extra_diff=lambda: bc.check_source_license(a.sources, license_text("sources")), extra_verify=verify_members)
    m = build(a.out, a.sources, a.local)
    (a.sources / "LICENSE.md").write_text(license_text("sources"), encoding="utf-8")
    r, mr = m["build"]["report"], m["build"]["report"]["members"]
    print(f"rows read {r['rows_read']}; wrote {r['records_written']} clusters in {len(m['tiles'])} tiles; excluded {r['excluded'] or 'none'}\n"
          f"types {r['by_type']}; quality {r['by_quality']}; evidence {r['by_evidence']}\n"
          f"without age {r['without_age']}, extinction {r['without_extinction']}, mass {r['without_mass']}\n"
          f"members: {mr['clusters']} clusters within {MEMBERS_MAX_DIST_PC} pc, {mr['members']:,} members, {mr['members_p50']:,} with Prob >= 0.5; "
          f"{mr['bytes']:,} bytes on disk (cap {MEMBERS_MAX_BYTES:,}), {mr['gzip_bytes']:,} gzipped (gzip -9 of each file, summed); "
          f"largest members/{mr['largest']['id']}.json, {mr['largest']['bytes']:,} bytes\nwrote {m['count']} records to {a.out}")
    return 0

if __name__ == "__main__":
    sys.exit(main())
