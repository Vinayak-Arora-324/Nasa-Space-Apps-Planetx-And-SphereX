"""Shared utilities for `backend/scripts/` dataset and snapshot builders."""
from __future__ import annotations

import argparse, csv, datetime, gzip, hashlib, io, json, math, re, sys, tempfile, time
from collections import Counter
from decimal import Decimal, InvalidOperation, ROUND_HALF_EVEN
from pathlib import Path
from urllib.parse import quote

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT / "backend") not in sys.path:
    sys.path.insert(0, str(ROOT / "backend"))
from spherex_app import objects, objects_static  # noqa: E402

OPENNGC_SHA, OPENNGC_TAG = "36cb178a0f69dba8bfc03a99c10512831edf1c6b", "v20260501"
OPENNGC_RAW = f"https://raw.githubusercontent.com/mattiaverga/OpenNGC/{OPENNGC_SHA}/database_files/"
OPENNGC_URL, OPENNGC_CREDIT = "https://github.com/mattiaverga/OpenNGC", "Credits: Mattia Verga https://github.com/mattiaverga/OpenNGC"
LICENCE_NAME, LICENCE_URL = "CC BY-SA 4.0", "https://creativecommons.org/licenses/by-sa/4.0/"
GAIA_CREDIT, GAIA_LICENCE_NAME, GAIA_LICENCE_URL = "Credit: ESA/Gaia/DPAC", "CC BY-NC 3.0 IGO", "https://creativecommons.org/licenses/by-nc/3.0/igo/"
VIZIER_TERMS, EDD_TERMS = "https://cds.unistra.fr/vizier-org/licences_vizier.html", "https://edd.ifa.hawaii.edu/"
VIZIER_MIRRORS, ONGC_ROLES = ("vizier.cfa.harvard.edu", "vizier.idia.ac.za", "vizier.cds.unistra.fr"), ("openngc", "openngc-addendum")
ONGC_COLUMNS = (
    "Name", "Type", "RA", "Dec", "Const", "MajAx", "MinAx", "PosAng", "B-Mag", "V-Mag", "J-Mag", "H-Mag",
    "K-Mag", "SurfBr", "Hubble", "Pax", "Pm-RA", "Pm-Dec", "RadVel", "Redshift", "Cstar U-Mag", "Cstar B-Mag",
    "Cstar V-Mag", "M", "NGC", "IC", "Cstar Names", "Identifiers", "Common names", "NED notes", "OpenNGC notes", "Sources",
)
ONGC_INPUTS = {
    "openngc": {"file": f"openngc-{OPENNGC_SHA[:8]}-NGC.csv.gz", "remote": "NGC.csv", "local": "NGC.csv",
                "sha256": "840fe0c9ee1332e551b2e722a0e92726cd7b157914a3d2177602832aadd3aa9e", "rows": 13969},
    "openngc-addendum": {"file": f"openngc-{OPENNGC_SHA[:8]}-addendum.csv.gz", "remote": "addendum.csv", "local": "addendum.csv",
                         "sha256": "1d8f0914e643ada325a5a94d88d8fefad6a4937a2f77cc34f21483af22b11983", "rows": 64},
}
OPENNGC_ACKNOWLEDGEMENTS = """\
OpenNGC has been built by merging data from:

- NASA/IPAC Extragalactic Database, http://ned.ipac.caltech.edu/
  This research has made use of the NASA/IPAC Extragalactic Database (NED) which is operated by the Jet Propulsion
  Laboratory, California Institute of Technology, under contract with the National Aeronautics and Space
  Administration.
- HyperLEDA database, http://leda.univ-lyon1.fr
  We acknowledge the usage of the HyperLeda database (http://leda.univ-lyon1.fr)
- SIMBAD Astronomical Database, http://simbad.u-strasbg.fr/simbad/
  This research has made use of the SIMBAD database, operated at CDS, Strasbourg, France
- HEASARC High Energy Astrophysics Science Archive Research Center, http://heasarc.gsfc.nasa.gov/
  We used several databases from HEASARC such as messier, mwsc, lbn, plnebulae, lmcextobj and smcclustrs.
- Harold Corwin's NGC/IC Positions and Notes, http://haroldcorwin.net/ngcic/index.html

Some common names are taken from internet sources like Wikipedia."""
RS_KM_PER_MSUN, SRC_RS = Decimal("2.953250"), "Schwarzschild radius from the mass (non-rotating)"

class CuratedError(ValueError):
    pass

sha256 = lambda data: hashlib.sha256(data).hexdigest()  # noqa: E731
read_gz = lambda path: gzip.decompress(path.read_bytes())  # noqa: E731
write_gz = lambda path, data: path.write_bytes(gzip.compress(data, compresslevel=9, mtime=0))  # noqa: E731
today_utc = lambda: datetime.datetime.now(datetime.timezone.utc).date().isoformat()  # noqa: E731
by_counter = lambda items, fn: dict(sorted(Counter(fn(x) for x in items).items()))  # noqa: E731
D = lambda x: Decimal(str(x))  # noqa: E731
dir_files = lambda d: {str(p.relative_to(d)): p.read_bytes() for p in sorted(d.rglob("*")) if p.is_file()}  # noqa: E731
make_provenance = lambda dataset, catalogue, version: {"source": f"static:{dataset}", "dataset": dataset, "catalogue": catalogue, "version": version}  # noqa: E731
dumps_compact = lambda obj, *, sort_keys=True, ensure_ascii=False, newline=False: (json.dumps(obj, sort_keys=sort_keys, separators=(",", ":"), ensure_ascii=ensure_ascii) + ("\n" if newline else "")).encode("utf-8")  # noqa: E731
read_csv_bytes = lambda data: list(csv.DictReader(io.StringIO(data.decode("utf-8"), newline="")))  # noqa: E731
write_source_json = lambda directory, meta: (directory / "SOURCE.json").write_text(json.dumps(meta, indent=2, sort_keys=True) + "\n", encoding="utf-8")  # noqa: E731
rnd = lambda x, places: num(x.quantize(Decimal(1).scaleb(-places), rounding=ROUND_HALF_EVEN))  # noqa: E731
strip_comments = lambda raw, *, drop_blank=True: b"".join(ln for ln in raw.splitlines(keepends=True) if not ln.startswith(b"#") and (not drop_blank or ln.strip(b"\r\n") != b""))  # noqa: E731
unit_vec = lambda ra, dec: (math.cos(math.radians(dec)) * math.cos(math.radians(ra)), math.cos(math.radians(dec)) * math.sin(math.radians(ra)), math.sin(math.radians(dec)))  # noqa: E731
vec_to_radec = lambda v: (math.degrees(math.atan2(v[1], v[0])) % 360.0, math.degrees(math.asin(max(-1.0, min(1.0, float(v[2]))))))  # noqa: E731
vizier_url = lambda mirror, table, columns=None: f"https://{mirror}/viz-bin/asu-tsv?-source={quote(table, safe='')}{'&-out.all' if not columns else '&-out=' + ','.join(columns)}&-out.max=unlimited"  # noqa: E731
messier = lambda row: f"M {int(m.group())}" if (m := re.match(r"\d+", row["M"].strip())) else None  # noqa: E731
fmt_designation = lambda name: f"{m.group(1)} {m.group(2)}{m.group(3)}" if (m := re.fullmatch(r"([A-Za-z]+)0*(\d+)(.*)", name.strip())) else name.strip()  # noqa: E731
pad_number = lambda s: f"{int(m.group(1)):04d}{m.group(2)}" if (m := re.fullmatch(r"(\d+)(.*)", s.strip())) else None  # noqa: E731
ongc_display_name = lambda row, name_key: next((c.strip() for c in row["Common names"].split(",") if c.strip()), "") or messier(row) or fmt_designation(name_key)  # noqa: E731
paper_cite = lambda papers, key: paper_src(papers, key, None)  # noqa: E731
papers_citation = lambda papers, *, skip=(): "; ".join(p["cite"] + (f", arXiv:{p['arxiv']}" if p.get("arxiv") else "") + (f", doi:{p['doi']}" if p.get("doi") else "") for k, p in papers.items() if k not in set(skip))  # noqa: E731
check_source_license = lambda sources, expected: [] if (p := sources / "LICENSE.md").is_file() and p.read_text(encoding="utf-8") == expected else [f"{sources}/LICENSE.md"]  # noqa: E731

def canonical_csv(rows: list[dict], columns, key=None) -> bytes:
    buf = io.StringIO(newline="")
    w = csv.DictWriter(buf, fieldnames=list(columns), lineterminator="\n", extrasaction="ignore")
    w.writeheader()
    w.writerows(sorted(rows, key=key) if key is not None else rows)
    return buf.getvalue().encode("utf-8")

def read_verified_gz(path: Path, expected_sha: str, *, pin: str | None = None, msg: str = "") -> bytes:
    data = read_gz(path)
    if (got := sha256(data)) != expected_sha or (pin and got != pin):
        raise SystemExit(msg or f"{path.name}: sha256 differs from SOURCE.json or from the pin in the script")
    return data

def dec_or_none(s: str | None) -> Decimal | None:
    try:
        return d if (s := (s or "").strip()) and (d := Decimal(s)).is_finite() else None
    except InvalidOperation:
        return None

def num(x: Decimal | float | int, sig: int = 12) -> float | int:
    if isinstance(x, int):
        return x
    f = float(format(x, f".{sig}g")) if isinstance(x, Decimal) else float(f"{x:.{sig}g}")
    return int(f) if f.is_integer() and abs(f) < 1e15 else f

def fnum(s: str | None) -> float | None:
    try:
        return v if (s := (s or "").strip()) and math.isfinite(v := float(s)) else None
    except ValueError:
        return None

def sexagesimal(s: str, *, hours: bool) -> float | None:
    if not (m := re.fullmatch(r"\s*([+-]?)(\d+):(\d+):(\d+(?:\.\d+)?)\s*", s or "")):
        return None
    sign, a, b, c = m.groups()
    v = ((Decimal(a) + Decimal(b) / 60 + Decimal(c) / 3600) * (15 if hours else 1)).quantize(Decimal("1e-7"), rounding=ROUND_HALF_EVEN)
    return float(-v if sign == "-" else v)

def parse_vizier(data: bytes) -> list[dict]:
    lines = strip_comments(data).decode("utf-8").splitlines()
    if len(lines) < 3 or not lines[2].lstrip().startswith("-"):
        raise SystemExit("the table does not have header, units and dashes lines")
    header = [h.strip() for h in lines[0].split("\t")]
    return [{k: v.strip() for k, v in zip(header, c)} if len(c := ln.split("\t")) == len(header) else (_ for _ in ()).throw(SystemExit(f"truncated or malformed row: {ln[:80]!r}")) for ln in lines[3:]]

def parse_ongc(data: bytes) -> list[dict]:
    reader = csv.reader(io.StringIO(data.decode("utf-8"), newline=""), delimiter=";")
    if (header := next(reader, None)) is None or tuple(header) != ONGC_COLUMNS:
        raise SystemExit(f"unexpected OpenNGC header: {header!r}")
    return [dict(zip(header, c)) if len(c) == len(header) else (_ for _ in ()).throw(SystemExit(f"OpenNGC row with {len(c)} fields, expected {len(header)}: {c[:3]!r}")) for c in reader if c]

def http_get(url: str, timeout=300.0, *, attempts: int = 3, exit_on_fail: bool = False) -> bytes:
    import httpx
    last: Exception | None = None
    for attempt in range(attempts):
        try:
            r = httpx.get(url, timeout=timeout, follow_redirects=True)
            r.raise_for_status()
            return r.content
        except httpx.HTTPError as e:
            last = e
            time.sleep(2 * (attempt + 1))
    raise (SystemExit if exit_on_fail else RuntimeError)(f"{'download failed: ' if exit_on_fail else ''}{url[:120 if exit_on_fail else 100]}: {last}")

def gaia_tap_post(adql: str, services, *, first_column: str | None = None, timeout: float = 120.0, retries: int = 1) -> tuple[bytes, str, str]:
    import httpx
    errors = []
    for item in services:
        label, url = item if isinstance(item, tuple) else (item, item)
        last: Exception | None = None
        for attempt in range(retries):
            try:
                r = httpx.post(url, data={"REQUEST": "doQuery", "LANG": "ADQL", "FORMAT": "csv", "QUERY": adql}, timeout=timeout, follow_redirects=True)
                r.raise_for_status()
                if first_column and not r.content.lstrip().startswith(first_column.encode()):
                    errors.append(f"{label}: answered with something other than CSV")
                    break
                return r.content, label, url
            except httpx.HTTPError as e:
                last = e
                if attempt + 1 < retries:
                    time.sleep(2 * (attempt + 1))
        else:
            errors.append(f"{label}: {last}")
    raise SystemExit("no Gaia TAP service answered:\n  " + "\n  ".join(errors))

def verify_pinned(role: str, raw: bytes, inputs: dict, ongc_roles=ONGC_ROLES, *, hint: bool = False) -> tuple[bytes, list[dict]]:
    spec = inputs[role]
    data = raw if role in ongc_roles else strip_comments(raw)
    rows = parse_ongc(data) if role in ongc_roles else parse_vizier(data)
    if len(rows) != spec["rows"]:
        raise SystemExit(f"{spec['file']}: expected {spec['rows']} rows, got {len(rows)} (truncated download?)")
    if spec["sha256"] and (got := sha256(data)) != spec["sha256"]:
        raise SystemExit(f"{spec['file']}: sha256 {got} differs from the pin {spec['sha256']}; refusing it" + (" (update the pin deliberately if the catalogue was revised)" if hint else ""))
    return data, rows

def download_pinned(role: str, inputs: dict, *, getter=http_get, ongc_roles=ONGC_ROLES, mirrors=VIZIER_MIRRORS, hint: bool = False) -> tuple[bytes, str, str]:
    spec = inputs[role]
    if role in ongc_roles:
        url = OPENNGC_RAW + spec["remote"]
        return verify_pinned(role, getter(url), inputs, ongc_roles, hint=hint)[0], url, "raw.githubusercontent.com"
    errors = []
    for mirror in mirrors:
        url = vizier_url(mirror, spec["table"], spec.get("columns"))
        try:
            return verify_pinned(role, getter(url), inputs, ongc_roles, hint=hint)[0], url, mirror
        except (RuntimeError, SystemExit) as e:
            errors.append(f"{mirror}: {e}")
    raise SystemExit(f"no VizieR mirror returned {spec['table']} as pinned:\n  " + "\n  ".join(errors))

def load_pinned_inputs(sources: Path, local: Path | None, inputs: dict, ongc_roles=ONGC_ROLES) -> tuple[dict[str, list[dict]], dict[str, dict], dict]:
    meta = json.loads((sources / "SOURCE.json").read_text(encoding="utf-8"))
    files = {f["role"]: f for f in meta["files"] if "sha256" in f and f.get("kind") != "committed"}
    parsed, info = {}, {}
    for role, spec in inputs.items():
        f = files[role]
        raw = read_verified_gz(sources / f["file"], f["sha256"], pin=spec["sha256"]) if local is None else (local / spec["local"]).read_bytes()
        data = raw if local is None or role in ongc_roles else strip_comments(raw)
        info[role] = f if local is None else dict(f, retrieved=None, mirror=None, url=None, sha256=sha256(data), file=spec["local"])
        if len(rows := parse_ongc(data) if role in ongc_roles else parse_vizier(data)) != spec["rows"]:
            raise SystemExit(f"{spec['file']}: expected {spec['rows']} rows, got {len(rows)} (truncated download?)")
        parsed[role] = rows
    return parsed, info, meta

def refresh_pinned_inputs(directory: Path, inputs: dict, *, local: Path | None = None, only=None, downloader, ongc_roles=ONGC_ROLES,
                          extra_required=(), cite_for, source_json_fn, license_fn, hint: bool = False) -> dict[str, bytes]:
    today, roles = today_utc(), tuple(inputs) if only is None else only
    if bad := [r for r in roles if r not in inputs]:
        raise SystemExit(f"--only: unknown input {bad[0]!r}; choose from {', '.join(inputs)}")
    old = {f["role"]: f for f in json.loads((directory / "SOURCE.json").read_text(encoding="utf-8"))["files"] if "sha256" in f and f.get("kind") != "committed"} if only is not None else {}
    files, blobs = [], {}
    for role, spec in inputs.items():
        if role not in roles:
            read_verified_gz(directory / spec["file"], old[role]["sha256"], pin=spec["sha256"], msg=f"{spec['file']}: sha256 differs from its pin; --only will not touch it")
            files.append(old[role])
            continue
        data, url, mirror = (verify_pinned(role, (local / spec["local"]).read_bytes(), inputs, ongc_roles, hint=hint)[0], None, "(local file)") if local is not None else downloader(role)
        blobs[role] = data
        extra = ({"source": "OpenNGC", "commit": OPENNGC_SHA, "release": OPENNGC_TAG, "licence": f"{LICENCE_NAME}, {LICENCE_URL}", "citation": OPENNGC_CREDIT} if role in ongc_roles
                 else {"source": "VizieR", "vizier_id": spec["vizier"], "table": spec["table"], "licence": VIZIER_TERMS, "citation": cite_for(role), **({"columns": list(spec["columns"])} if spec.get("columns") else {})})
        files.append({"role": role, "file": spec["file"], "sha256": sha256(data), "rows": spec["rows"], "url": url, "mirror": mirror, "retrieved": today, "bytes": len(data), **extra})
    if missing := [directory / n for n in extra_required if not (directory / n).exists()]:
        raise SystemExit(f"{missing[0]} is missing (it is committed by hand)")
    directory.mkdir(parents=True, exist_ok=True)
    for old_gz in (list(directory.glob("*.gz")) if only is None else ()):
        old_gz.unlink()
    for role, data in blobs.items():
        write_gz(directory / inputs[role]["file"], data)
    write_source_json(directory, source_json_fn(files))
    (directory / "LICENSE.md").write_text(license_fn("sources"), encoding="utf-8")
    return blobs

def read_ongc_subset(ongc_rows: list[dict], types: tuple[str, ...], *, extra_fn=None, count_key: str, no_pos_key: str) -> tuple[list[dict], dict]:
    types_c, type_set, kept, no_pos = Counter(r["Type"] for r in ongc_rows), set(types), [], []
    for r in ongc_rows:
        if r["Type"] in type_set:
            ra, dec = sexagesimal(r["RA"], hours=True), sexagesimal(r["Dec"], hours=False)
            if ra is None or dec is None or not 0 <= ra < 360:
                no_pos.append(r["Name"])
            else:
                item = {"name": r["Name"], "type": r["Type"], "ra": ra, "dec": dec, "row": r, "dups": [],
                        "maj": dec_or_none(r["MajAx"]), "min": dec_or_none(r["MinAx"]), "pa": dec_or_none(r["PosAng"])}
                if extra_fn:
                    extra_fn(item, r)
                kept.append(item)
    index, folded, unresolved = {k["name"]: k for k in kept}, 0, []
    for r in ongc_rows:
        if r["Type"] == "Dup":
            if (master := next((col + n for col in ("NGC", "IC") if r[col].strip() and (n := pad_number(r[col]))), None)) is None:
                unresolved.append(r["Name"])
            elif master in index:
                index[master]["dups"].append(r["Name"])
                folded += 1
    return kept, {"rows_read": len(ongc_rows), "rows_by_type": dict(sorted(types_c.items())), "kept_by_type": by_counter(kept, lambda k: k["type"]),
                  count_key: len(kept), "excluded": {"Dup": types_c.get("Dup", 0), "NonEx": types_c.get("NonEx", 0)},
                  "dup_designations_folded": folded, "dups_without_master": sorted(unresolved), no_pos_key: sorted(no_pos)}

def walk_v(node, path: str = "", *, skip_keys=()):
    if isinstance(node, dict):
        if "v" in node:
            yield path, node
        else:
            for k, v in node.items():
                if k not in skip_keys:
                    yield from walk_v(v, f"{path}.{k}" if path else k, skip_keys=skip_keys)
    elif isinstance(node, list):
        for i, v in enumerate(node):
            yield from walk_v(v, f"{path}[{i}]", skip_keys=skip_keys)

def check_paper_refs(node, papers: dict, path: str = "", *, allow_assumed: bool = False, skip_keys=()) -> list[str]:
    problems = []
    for p, q in walk_v(node, path, skip_keys=skip_keys):
        if allow_assumed and (q.get("tier") == "illustrative" or q.get("assumed") is not None):
            if q.get("tier") != "illustrative" or not (isinstance(q.get("assumed"), str) and q["assumed"].strip()):
                problems.append(f"{p}: an assumed value needs tier 'illustrative' and an 'assumed' reason")
            if q.get("src") is not None and (q["src"] not in papers or not q.get("where")):
                problems.append(f"{p}: an assumed value that cites a paper needs a known src and a 'where'")
            continue
        if q.get("src") not in papers:
            problems.append(f"{p}: src {q.get('src')!r} is missing or not a key of papers")
        if not (isinstance(q.get("where"), str) and q["where"].strip()):
            problems.append(f"{p}: where is missing")
    return problems

def paper_src(papers: dict, key: str | None, where: str | None) -> str:
    if key not in papers:
        raise CuratedError(f"unknown paper key {key!r}")
    s = papers[key]["cite"] + (f" (arXiv:{papers[key]['arxiv']})" if papers[key].get("arxiv") else "")
    return f"{s}, {where}" if where else s

def interval(q: dict) -> tuple[Decimal | None, Decimal | None]:
    v = D(q["v"])
    if "lo" in q:
        return D(q["lo"]), D(q["hi"])
    if not (errs := [D(q[k]) for k in ("err_stat", "err_sys", "err") if k in q]):
        return None, None
    e = errs[0] if len(errs) == 1 else sum((x * x for x in errs), Decimal(0)).sqrt()
    return v - e, v + e

def schwarzschild(mass_q: dict) -> dict:
    lo, hi, f = *interval(mass_q), lambda x: num(x * RS_KM_PER_MSUN, 4)
    return objects.quantity(f(D(mass_q["v"])), SRC_RS, "inferred", "km", f(lo), f(hi))

def choose_distance(cands: list[dict], rank_key, why_not, max_alt: int = objects.MAX_ALT_DISTANCES) -> tuple[dict | None, list[dict]]:
    return (None, []) if not cands else ((cs := sorted(cands, key=rank_key))[0], [{"method": c["method"], "dist": c["q"], "reason": why_not(c, cs[0])} for c in cs[1:1 + max_alt]])

def load_records_by_id(dataset_dir: Path, ids: set[str], *, expand: bool = True) -> tuple[dict[str, dict], dict]:
    gdir, manifest = Path(dataset_dir), json.loads((Path(dataset_dir) / "manifest.json").read_text(encoding="utf-8"))
    found, remaining, sky = {}, set(ids), list(manifest.get("sky_tiles") or ())
    for tile in (sky + [t for t in sorted(manifest["tiles"]) if t not in sky] if remaining else ()):
        raw = (gdir / "tiles" / f"{tile}.json").read_text(encoding="utf-8")
        if all(i.isascii() for i in remaining) and not any(i in raw for i in remaining):
            continue
        for r in json.loads(raw)["objects"]:
            if (rid := r.get("id")) in remaining:
                found[rid] = objects_static._expand(r, manifest) if expand else r
                remaining.discard(rid)
        if not remaining:
            break
    return found, manifest

def dataset_parser(doc: str, out: Path, sources: Path | None = None, *, local: bool = False, refresh: bool = False, only: bool = False) -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(description=doc.split("\n\n")[0])
    ap.add_argument("--out", type=Path, default=out)
    for flag, kw in (("--sources", {"type": Path, "default": sources}) if sources is not None else (None, None),
                     ("--local", {"type": Path}) if local else (None, None), ("--refresh", {"action": "store_true"}) if refresh else (None, None),
                     ("--only", {}) if only else (None, None), ("--check", {"action": "store_true"})):
        if flag:
            ap.add_argument(flag, **kw)
    return ap

def check_dataset_dir(out: Path, build_fn, *, verify: bool = True, extra_diff=None, extra_verify=None, before_diff=None) -> int:
    with tempfile.TemporaryDirectory() as tmp:
        res, fresh, have = build_fn(Path(tmp)), dir_files(Path(tmp)), (dir_files(out) if out.is_dir() else {})
    diff = sorted(k for k in fresh | have if fresh.get(k) != have.get(k)) + (extra_diff() if extra_diff else [])
    problems = (objects_static.verify_dataset(out) + (extra_verify(out) if extra_verify else []) if out.is_dir() else ["output directory missing"]) if verify else []
    for msg in (*(before_diff(res) if before_diff else ()),
                *([f"{out} differs from a fresh build: " + ", ".join(diff[:10]) + (" ..." if len(diff) > 10 else "")] if diff else ()),
                *(f"verify: {p}" for p in problems[:20])):
        print(msg, file=sys.stderr)
    if diff or problems:
        return 1
    print(f"{out} is up to date ({len(fresh)} files{', verified' if verify else ''})")
    return 0

def check_file_bytes(out: Path, built: bytes) -> int:
    if (have := out.read_bytes() if out.is_file() else None) != built:
        print(f"{out} differs from a fresh build ({len(built)} bytes built, {'missing' if have is None else f'{len(have)} bytes committed'})", file=sys.stderr)
        return 1
    print(f"{out} is up to date")
    return 0
