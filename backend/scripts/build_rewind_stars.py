"""Build the star list that the whole-sky rewind draws (frontend/data/rewind-stars.json).

The rewind needs, for every star it moves, a position, proper motion, parallax and radial velocity,
so that it can be carried through space to any epoch. The source is XHIP, the Extended Hipparcos
Compilation (Anderson & Francis 2012, VizieR V/137D): Hipparcos 2007 astrometry (ICRS, epoch
J1991.25) with radial velocities from the literature. Gaia DR3 is not used here because it
saturates on the bright naked-eye stars, which are the ones whose motion people notice.

Kept: every star brighter than V = 5.0 (trails, asterisms, labels) and every star moving at least
400 mas/yr (those shift by more than 0.2 degrees in 2,000 years).

Input: a committed, gzipped, filtered snapshot of XHIP in `backend/data/sources/rewind-sky/` (see SOURCE.json),
shared with build_rewind_sky.py. A default run builds offline from it.

    uv run python scripts/build_rewind_stars.py              # build offline from the snapshot (run in backend/)
    uv run python scripts/build_rewind_stars.py --check      # rebuild in memory, compare byte for byte, exit 1 if different
    uv run python scripts/build_rewind_stars.py --refresh    # re-download XHIP and d3-celestial, rewrite the snapshots
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import io
import json
import math
import re
import sys
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "frontend" / "data" / "rewind-stars.json"
SOURCES = ROOT / "backend" / "data" / "sources" / "rewind-sky"
XHIP_FILE = "xhip-v137d-filtered.tsv.gz"
# sha256 of the uncompressed snapshot (VizieR `#` lines removed, rows in HIP order); set by --refresh.
XHIP_SHA256 = "5a7826b24f13987129cf993fbb3f780a1be178d5641aededacd8672f69e9516d"
XHIP_ROWS = 26740
COLUMNS = "HIP,RAJ2000,DEJ2000,Plx,pmRA,pmDE,RV,Vmag,B-V,Name"
# The mirrors first (the CDS host is sometimes down for maintenance), then CDS.
MIRRORS = (
    "https://vizier.cfa.harvard.edu/viz-bin/asu-tsv",
    "https://vizier.idia.ac.za/viz-bin/asu-tsv",
    "https://vizier.cds.unistra.fr/viz-bin/asu-tsv",
)
V_MAX = 5.0
PM_MIN = 400.0  # mas/yr
# Proper names are shown only for these stars (bright, or part of the story of the pole).
LABEL_V_MAX = 1.6
LABEL_ALWAYS = {11767, 68756, 72607, 87937}  # Polaris, Thuban, Kochab, Barnard's Star
# XHIP's name column has transliterations and one mix-up (HIP 71681 is alpha Cen B, not Proxima).
NAME_FIX = {72607: "Kochab", 71683: "Alpha Centauri", 68702: "Hadar", 71681: None}


def download() -> tuple[str, str]:
    """The full XHIP table as VizieR TSV text, and the URL that served it."""
    params = {"-source": "V/137D/XHIP", "-out.max": "unlimited", "-out": COLUMNS}
    last = None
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


def num(s: str) -> float | None:
    s = s.strip()
    if not s:
        return None
    try:
        v = float(s)
    except ValueError:
        return None
    return v if math.isfinite(v) else None


def proper_name(raw: str) -> str | None:
    m = re.search(r"\(([^)]+)\)", raw)
    return m.group(1).strip() if m else None


def parse(text: str) -> tuple[list[list], dict[str, str]]:
    lines = [ln for ln in text.splitlines() if ln and not ln.startswith("#")]
    head = lines[0].split("\t")
    idx = {c: head.index(c) for c in COLUMNS.split(",")}
    rows, names = [], {}
    for ln in lines[3:]:  # header, units, dashes
        f = ln.split("\t")
        if len(f) < len(head):
            continue
        hip = num(f[idx["HIP"]])
        ra, dec, v = num(f[idx["RAJ2000"]]), num(f[idx["DEJ2000"]]), num(f[idx["Vmag"]])
        pmra, pmde = num(f[idx["pmRA"]]), num(f[idx["pmDE"]])
        if hip is None or ra is None or dec is None or v is None:
            continue
        pm = math.hypot(pmra or 0.0, pmde or 0.0)
        hip = int(hip)
        if v >= V_MAX and pm < PM_MIN and hip not in LABEL_ALWAYS:
            continue
        plx, rv, bv = num(f[idx["Plx"]]), num(f[idx["RV"]]), num(f[idx["B-V"]])
        rows.append([hip, round(ra, 6), round(dec, 6), round(pmra or 0.0, 2), round(pmde or 0.0, 2),
                     round(plx, 2) if plx is not None else 0, round(rv, 2) if rv is not None else None,
                     round(v, 2), round(bv, 2) if bv is not None else None])
        name = NAME_FIX[hip] if hip in NAME_FIX else proper_name(f[idx["Name"]])
        if name and (v < LABEL_V_MAX or hip in LABEL_ALWAYS):
            names[str(hip)] = name
    rows.sort(key=lambda r: r[7])  # brightest first
    return rows, names


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def write_gz(path: Path, data: bytes) -> None:
    """Deterministic gzip: no file name, mtime 0."""
    buf = io.BytesIO()
    with gzip.GzipFile(filename="", mode="wb", fileobj=buf, compresslevel=9, mtime=0) as g:
        g.write(data)
    path.write_bytes(buf.getvalue())


def read_snapshot(sources: Path, name: str, pin: str | None = None) -> bytes:
    """The uncompressed bytes of one committed snapshot, after checking its sha256 against SOURCE.json and the pin
    in the script. SystemExit naming the file when either differs."""
    meta = {f["file"]: f for f in json.loads((sources / "SOURCE.json").read_text(encoding="utf-8"))["files"]}
    if name not in meta:
        raise SystemExit(f"{name} is not listed in {sources / 'SOURCE.json'}")
    data = gzip.decompress((sources / name).read_bytes())
    got = sha256(data)
    if got != meta[name]["sha256"]:
        raise SystemExit(f"{name}: sha256 {got} differs from SOURCE.json ({meta[name]['sha256']}); the snapshot was "
                         "edited or damaged (restore it, or run --refresh)")
    if pin and got != pin:
        raise SystemExit(f"{name}: sha256 {got} differs from the pin in the build script ({pin})")
    return data


def build_doc(text: str) -> tuple[bytes, int, int]:
    """The bytes of rewind-stars.json, with its star and name counts."""
    rows, names = parse(text)
    doc = {
        "source": "XHIP, Extended Hipparcos Compilation (Anderson & Francis 2012), VizieR V/137D",
        "frame": "ICRS",
        "epoch": 1991.25,
        "selection": f"V < {V_MAX} or total proper motion >= {PM_MIN:g} mas/yr",
        "fields": ["hip", "ra_deg", "dec_deg", "pmra_masyr", "pmdec_masyr", "plx_mas", "rv_kms", "vmag", "bv"],
        "stars": rows,
        "names": names,
    }
    return json.dumps(doc, separators=(",", ":")).encode("utf-8"), len(rows), len(names)


def load_xhip(sources: Path = SOURCES) -> tuple[str, bytes]:
    data = read_snapshot(sources, XHIP_FILE, XHIP_SHA256)
    return data.decode("utf-8"), data


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--out", type=Path, default=OUT)
    ap.add_argument("--sources", type=Path, default=SOURCES, help="directory of the committed snapshots")
    ap.add_argument("--refresh", action="store_true",
                    help="download XHIP and d3-celestial (network), rewrite the snapshots and SOURCE.json, then build")
    ap.add_argument("--check", action="store_true", help="rebuild in memory and compare with --out; exit 1 if it differs")
    a = ap.parse_args()
    if a.refresh:
        import build_rewind_sky
        build_rewind_sky.refresh(a.sources)
        print(f"snapshots written to {a.sources}; pins in the scripts must match the sha256 values in SOURCE.json")
        return 0
    text, raw = load_xhip(a.sources)
    out, n_stars, n_names = build_doc(text)
    print(f"rewind-stars: {n_stars} stars, {n_names} names; {len(out)} bytes; input {XHIP_FILE} sha256 {sha256(raw)}")
    if a.check:
        have = a.out.read_bytes() if a.out.is_file() else None
        if have != out:
            print(f"{a.out} differs from a fresh build ({len(out)} bytes built, "
                  f"{'missing' if have is None else f'{len(have)} bytes committed'})", file=sys.stderr)
            return 1
        print(f"{a.out} is up to date")
        return 0
    a.out.parent.mkdir(parents=True, exist_ok=True)
    a.out.write_bytes(out)
    print(f"wrote {a.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
