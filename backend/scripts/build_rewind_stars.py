"""Build the star list that the whole-sky rewind draws (frontend/data/rewind-stars.json)."""
from __future__ import annotations

import json, math, re, sys
from pathlib import Path
import httpx

_S = Path(__file__).resolve()
sys.path[:0] = [str(p) for p in (_S.parent, _S.parents[1]) if str(p) not in sys.path]
import _build_common as bc  # noqa: E402

ROOT, OUT, SOURCES = bc.ROOT, bc.ROOT / "frontend/data/rewind-stars.json", bc.ROOT / "backend/data/sources/rewind-sky"
XHIP_FILE, XHIP_ROWS, XHIP_SHA256 = "xhip-v137d-filtered.tsv.gz", 26740, "5a7826b24f13987129cf993fbb3f780a1be178d5641aededacd8672f69e9516d"
COLUMNS = "HIP,RAJ2000,DEJ2000,Plx,pmRA,pmDE,RV,Vmag,B-V,Name"
MIRRORS = tuple(f"https://{m}/viz-bin/asu-tsv" for m in bc.VIZIER_MIRRORS)
V_MAX, PM_MIN, LABEL_V_MAX = 5.0, 400.0, 1.6
LABEL_ALWAYS, NAME_FIX = {11767, 68756, 72607, 87937}, {72607: "Kochab", 71683: "Alpha Centauri", 68702: "Hadar", 71681: None}
num, sha256, write_gz = bc.fnum, bc.sha256, bc.write_gz

def download() -> tuple[str, str]:
    params, last = {"-source": "V/137D/XHIP", "-out.max": "unlimited", "-out": COLUMNS}, None
    for url in MIRRORS:
        try:
            r = httpx.get(url, params=params, timeout=300, follow_redirects=True)
            r.raise_for_status()
            if "\tRAJ2000\t" not in r.text:
                raise ValueError("not a VizieR TSV table")
            return r.text, str(r.url)
        except (httpx.HTTPError, ValueError) as e:
            print(f"{url}: {e}", file=sys.stderr)
            last = e
    raise SystemExit(f"could not download XHIP from any VizieR mirror ({last})")

def parse_all(text: str) -> tuple[dict[int, list], list[list], dict[str, str]]:
    lines = [ln for ln in text.splitlines() if ln and not ln.startswith("#")]
    head = lines[0].split("\t")
    idx, n_cols, all_stars, rows, names = [head.index(c) for c in COLUMNS.split(",")], len(head), {}, [], {}
    for ln in lines[3:]:
        if len(f := ln.split("\t")) < n_cols:
            continue
        hip_f, ra, dec, plx, pmra, pmde, rv, v, bv = (num(f[i]) for i in idx[:-1])
        if hip_f is None or ra is None or dec is None or v is None:
            continue
        hip = int(hip_f)
        rec = [hip, round(ra, 6), round(dec, 6), round(pmra or 0.0, 2), round(pmde or 0.0, 2),
               round(plx, 2) if plx is not None else 0, round(rv, 2) if rv is not None else None,
               round(v, 2), round(bv, 2) if bv is not None else None]
        all_stars[hip] = rec
        if v < V_MAX or math.hypot(pmra or 0.0, pmde or 0.0) >= PM_MIN or hip in LABEL_ALWAYS:
            rows.append(rec)
            name = NAME_FIX[hip] if hip in NAME_FIX else (m.group(1).strip() if (m := re.search(r"\(([^)]+)\)", f[idx[-1]])) else None)
            if name and (v < LABEL_V_MAX or hip in LABEL_ALWAYS):
                names[str(hip)] = name
    rows.sort(key=lambda r: r[7])
    return all_stars, rows, names

def read_snapshot(sources: Path, name: str, pin: str | None = None) -> bytes:
    meta = {f["file"]: f for f in json.loads((sources / "SOURCE.json").read_text(encoding="utf-8"))["files"]}
    if name not in meta:
        raise SystemExit(f"{name} is not listed in {sources / 'SOURCE.json'}")
    return bc.read_verified_gz(sources / name, meta[name]["sha256"], pin=pin, msg=f"{name}: sha256 differs from SOURCE.json or the pin in the build script")

def build_doc(text: str) -> tuple[bytes, int, int]:
    _, rows, names = parse_all(text)
    doc = {"source": "XHIP, Extended Hipparcos Compilation (Anderson & Francis 2012), VizieR V/137D", "frame": "ICRS", "epoch": 1991.25,
           "selection": f"V < {V_MAX} or total proper motion >= {PM_MIN:g} mas/yr",
           "fields": ["hip", "ra_deg", "dec_deg", "pmra_masyr", "pmdec_masyr", "plx_mas", "rv_kms", "vmag", "bv"], "stars": rows, "names": names}
    return bc.dumps_compact(doc, sort_keys=False, ensure_ascii=True), len(rows), len(names)

load_xhip = lambda sources=SOURCES: ((d := read_snapshot(sources, XHIP_FILE, XHIP_SHA256)).decode("utf-8"), d)  # noqa: E731

def main() -> int:
    a = bc.dataset_parser(__doc__, OUT, SOURCES, refresh=True).parse_args()
    if a.refresh:
        import build_rewind_sky
        build_rewind_sky.refresh(a.sources)
        print(f"snapshots written to {a.sources}; pins in the scripts must match the sha256 values in SOURCE.json")
        return 0
    text, raw = load_xhip(a.sources)
    out, n_stars, n_names = build_doc(text)
    print(f"rewind-stars: {n_stars} stars, {n_names} names; {len(out)} bytes; input {XHIP_FILE} sha256 {sha256(raw)}")
    if a.check:
        return bc.check_file_bytes(a.out, out)
    a.out.parent.mkdir(parents=True, exist_ok=True)
    a.out.write_bytes(out)
    print(f"wrote {a.out}")
    return 0

if __name__ == "__main__":
    sys.exit(main())
