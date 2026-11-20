"""Measure frontend/js/blink/ephem.js against JPL DE441 over its whole valid range and write its error envelope
(frontend/js/blink/ephem-envelope.js, docs/object-framework.md sections 21.7.3 and 21.18 item 1).

What is compared, per sampled date (one every 7303 days, about 5 per 100 years, from DE441's start to the end of
15,000 CE; 7303 / 29.5306 is not an integer, so the dates walk through the lunar phases):
  - geocentric: ephem.js solarSystem(jd) directions of the Sun, Moon, Mercury ... Uranus (what the rewind draws)
    against the geocentric astrometric ICRF direction with Newtonian light time (Horizons CENTER 500@399,
    VEC_CORR LT; planet barycentres 1,2,4,5,6,7, Sun 10, Moon 301). Value: the angle between the unit vectors, degrees.
  - heliocentric: ephem.js heliocentric(jd) Earth, Moon, Mercury ... Neptune (what the 3D view draws) against the
    geometric position relative to the Sun (CENTER 500@10, VEC_CORR NONE; targets 399, 301, 1,2,4,5,6,7,8).
    Value: |delta r|, km.
Sources of DE441 vectors:
  - Horizons serves DE441 only from B.C. 9999-MAR-21 to A.D. 9999-DEC-30, so it supplies the dates inside that span.
  - The tails (DE441's start, 13,201 BCE, to 9999 BCE, and 9999 CE to the end of 15,000 CE) are computed from the
    kernel de441.bsp with jplephem (barycentric segment chains; light time iterated here, c = 299792.458 km/s).
    The kernel (3.3 GB) is never committed: pass --kernel PATH to --refresh.
  - A cross-check recomputes ~5 dates inside the Horizons span from the kernel and compares them with Horizons.

Inputs are committed, gzipped snapshots in backend/data/sources/ephem-de441/ (see SOURCE.json). The envelope is the
largest error per body in each 500-year bin (bins aligned to multiples of 500 Julian years from J2000, astronomical
numbering), rounded up to 0.001 deg (geocentric) and 1000 km (heliocentric).

    uv run python scripts/measure_ephem_de441.py            # rebuild the envelope from the snapshots + current ephem.js (needs node)
    uv run python scripts/measure_ephem_de441.py --check    # same, in memory; exit 1 when the committed envelope differs
    uv run --with jplephem python scripts/measure_ephem_de441.py --refresh --kernel /path/to/de441.bsp
                                                            # re-query Horizons, recompute the tails from the kernel
    uv run python scripts/measure_ephem_de441.py --refresh --horizons-only
                                                            # re-query Horizons only; keep the committed kernel tails
(run in backend/; the kernel is https://ssd.jpl.nasa.gov/ftp/eph/planets/bsp/de441.bsp, 3.3 GB.)
"""

from __future__ import annotations

import argparse
import datetime
import gzip
import hashlib
import io
import json
import math
import subprocess
import sys
import time
from pathlib import Path

import httpx
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
SOURCES = ROOT / "backend" / "data" / "sources" / "ephem-de441"
OUT = ROOT / "frontend" / "js" / "blink" / "ephem-envelope.js"
EPHEM = ROOT / "frontend" / "js" / "blink" / "ephem.js"

HORIZONS_API = "https://ssd.jpl.nasa.gov/api/horizons.api"
KERNEL_URL = "https://ssd.jpl.nasa.gov/ftp/eph/planets/bsp/de441.bsp"
KERNEL_BYTES = 3307878400
C_KM_S = 299792.458
AU_KM = 149597870.7
CHECKED = "2026-11-20"

STEP = 7303                       # days between sampled dates
DE441_START_JD = -3100015.5       # JED -3100015.5 (-13200-08-15), header.441
JD0 = DE441_START_JD + 1.0        # first sampled date: one day inside the kernel
BIN_YEARS = 500
# Geocentric (id, Horizons target); heliocentric (id, Horizons target).
GEO = [("sun", "10"), ("moon", "301"), ("mercury", "1"), ("venus", "2"), ("mars", "4"), ("jupiter", "5"),
       ("saturn", "6"), ("uranus", "7")]
HELIO = [("earth", "399"), ("moon", "301"), ("mercury", "1"), ("venus", "2"), ("mars", "4"), ("jupiter", "5"),
         ("saturn", "6"), ("uranus", "7"), ("neptune", "8")]
BODIES = ["sun", "moon", "mercury", "venus", "mars", "jupiter", "saturn", "uranus", "neptune", "earth"]
GEO_ROUND, HELIO_ROUND = 0.001, 1000.0
CROSS_YEARS = [-9000, -4500, 0, 4500, 9000]   # cross-check dates: grid dates nearest these years, inside Horizons' span
FILES = {"horizons": "horizons-vectors.json.gz", "kernel": "kernel-tails.json.gz"}


def jd_gregorian(y: int, m: int, d: float) -> float:
    """Julian Day of a proleptic Gregorian calendar date (Meeus ch. 7)."""
    if m <= 2:
        y, m = y - 1, m + 12
    a = y // 100
    b = 2 - a + a // 4
    return math.floor(365.25 * (y + 4716)) + math.floor(30.6001 * (m + 1)) + d + b - 1524.5


def jd_julian(y: int, m: int, d: float) -> float:
    if m <= 2:
        y, m = y - 1, m + 12
    return math.floor(365.25 * (y + 4716)) + math.floor(30.6001 * (m + 1)) + d - 1524.5


HZ_LO = jd_julian(-9998, 3, 21) + 1.0           # B.C. 9999-MAR-21 (Julian calendar), one day inside
HZ_HI = jd_gregorian(9999, 12, 30) - 1.0        # A.D. 9999-DEC-30, one day inside
SPAN_HI = jd_gregorian(15001, 1, 1)             # the end of 15,000 CE
YEAR_OF = lambda jd: 2000.0 + (jd - 2451545.0) / 365.25   # ephem.js / skytime.js jyear


def grid() -> list[float]:
    """Every sampled date: the 7303-day grid, plus three dates in the last 61 days so the last (partial) bin has data."""
    n = int((SPAN_HI - 1.0 - JD0) // STEP)
    dates = [JD0 + k * STEP for k in range(n + 1)]
    dates += [SPAN_HI - 61.0, SPAN_HI - 31.0, SPAN_HI - 1.0]
    return dates


def split(dates: list[float]) -> tuple[list[float], list[float]]:
    """(dates Horizons serves, kernel-only dates). The Horizons ones are the regular grid inside its span."""
    regular = [d for d in dates if (d - JD0) % STEP == 0]
    hz = [d for d in regular if HZ_LO <= d <= HZ_HI]
    ker = [d for d in dates if d not in set(hz)]
    return hz, ker


# ------------------------------------------------------------------------------------------------- snapshots
def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def write_gz(path: Path, data: bytes) -> None:
    buf = io.BytesIO()
    with gzip.GzipFile(filename="", mode="wb", fileobj=buf, compresslevel=9, mtime=0) as g:
        g.write(data)
    path.write_bytes(buf.getvalue())


def dumps(doc: dict) -> bytes:
    return json.dumps(doc, separators=(",", ":"), sort_keys=True).encode()


def load_snapshots(sources: Path) -> tuple[dict, dict, dict]:
    """(horizons doc, kernel doc, SOURCE.json), after checking every snapshot's sha256 against SOURCE.json."""
    meta_path = sources / "SOURCE.json"
    if not meta_path.exists():
        raise SystemExit(f"{meta_path} is missing; run with --refresh --kernel PATH first")
    src = json.loads(meta_path.read_text(encoding="utf-8"))
    meta = {f["file"]: f for f in src["files"]}
    docs = {}
    for role, name in FILES.items():
        if name not in meta:
            raise SystemExit(f"{name} is not listed in {meta_path}")
        data = gzip.decompress((sources / name).read_bytes())
        if sha256(data) != meta[name]["sha256"]:
            raise SystemExit(f"{sources / name} does not match its sha256 in SOURCE.json ({sha256(data)} vs {meta[name]['sha256']})")
        docs[role] = json.loads(data)
    return docs["horizons"], docs["kernel"], src


# ------------------------------------------------------------------------------------------------- Horizons
def horizons_vectors(command: str, center: str, corr: str, start: float, stop: float) -> tuple[list[float], list[list[float]]]:
    params = {
        "format": "json", "COMMAND": f"'{command}'", "OBJ_DATA": "'NO'", "MAKE_EPHEM": "'YES'", "EPHEM_TYPE": "'VECTORS'",
        "CENTER": f"'{center}'", "START_TIME": f"'JD {start!r}'", "STOP_TIME": f"'JD {stop!r}'", "STEP_SIZE": f"'{STEP}d'",
        "VEC_TABLE": "'1'", "VEC_CORR": f"'{corr}'", "REF_SYSTEM": "'ICRF'", "REF_PLANE": "'FRAME'", "OUT_UNITS": "'KM-S'",
        "CSV_FORMAT": "'YES'", "VEC_LABELS": "'NO'", "TIME_TYPE": "'TDB'",
    }
    last = None
    for attempt in range(6):
        try:
            r = httpx.get(HORIZONS_API, params=params, timeout=180)
            r.raise_for_status()
            text = r.json()["result"]
            if "$$SOE" not in text:
                raise RuntimeError(text[-600:])
            break
        except Exception as e:   # noqa: BLE001 - retry with backoff, then fail loudly
            last = e
            time.sleep(5 * 2 ** attempt)
    else:
        raise SystemExit(f"Horizons failed for {command} centre {center}: {last}")
    jds, xyz = [], []
    for ln in text.split("$$SOE")[1].split("$$EOE")[0].strip().splitlines():
        f = [s.strip() for s in ln.split(",")]
        jds.append(float(f[0]))
        xyz.append([float(f[2]), float(f[3]), float(f[4])])
    return jds, xyz


def fetch_horizons(dates: list[float]) -> dict:
    doc = {"jd": dates, "geo": {}, "helio": {}}
    for kind, table, center, corr in (("geo", GEO, "500@399", "LT"), ("helio", HELIO, "500@10", "NONE")):
        for name, target in table:
            jds, xyz = horizons_vectors(target, center, corr, dates[0], dates[-1])
            if len(jds) != len(dates) or any(abs(a - b) > 1e-6 for a, b in zip(jds, dates)):
                raise SystemExit(f"Horizons returned {len(jds)} rows for {name} ({kind}), expected {len(dates)} on the grid")
            doc[kind][name] = xyz
            print(f"  horizons {kind} {name}: {len(jds)} rows", flush=True)
            time.sleep(1.0)
    return doc


# ------------------------------------------------------------------------------------------------- the kernel
class Kernel:
    """Barycentric positions (km, ICRF) from de441.bsp: every segment of a (centre, target) pair, picked by date."""

    def __init__(self, path: Path):
        from jplephem.spk import SPK   # only needed for --refresh with a kernel (uv run --with jplephem)

        self.spk = SPK.open(str(path))
        self.segs: dict[tuple[int, int], list] = {}
        for s in self.spk.segments:
            self.segs.setdefault((s.center, s.target), []).append(s)

    def pair(self, center: int, target: int, jd: np.ndarray) -> np.ndarray:
        out = np.full((len(jd), 3), np.nan)
        for s in self.segs[(center, target)]:
            m = (jd >= s.start_jd) & (jd <= s.end_jd)
            if m.any():
                out[m] = np.asarray(s.compute(jd[m])).T
        if np.isnan(out).any():
            raise SystemExit(f"kernel has no segment for {center}->{target} on some dates")
        return out

    def bary(self, target: int, jd: np.ndarray) -> np.ndarray:
        """SSB-relative position (km) of Sun 10, EMB 3, Earth 399, Moon 301 or a planet barycentre 1..8."""
        if target == 10 or 1 <= target <= 9:
            return self.pair(0, target, jd)
        if target in (399, 301):
            return self.pair(0, 3, jd) + self.pair(3, target, jd)
        raise ValueError(target)

    def geocentric(self, target: int, jd: np.ndarray) -> np.ndarray:
        """Astrometric geocentric vector with Newtonian light time on the down leg (TDB)."""
        earth = self.bary(399, jd)
        tau = np.zeros(len(jd))
        for _ in range(8):
            tgt = self.bary(target, jd - tau / 86400.0)
            new = np.linalg.norm(tgt - earth, axis=1) / C_KM_S
            if np.max(np.abs(new - tau)) < 1e-9:
                tau = new
                break
            tau = new
        return self.bary(target, jd - tau / 86400.0) - earth

    def heliocentric(self, target: int, jd: np.ndarray) -> np.ndarray:
        return self.bary(target, jd) - self.bary(10, jd)


def kernel_vectors(k: Kernel, dates: list[float]) -> dict:
    jd = np.array(dates)
    doc = {"jd": dates, "geo": {}, "helio": {}}
    for name, target in GEO:
        doc["geo"][name] = k.geocentric(int(target), jd).tolist()
    for name, target in HELIO:
        doc["helio"][name] = k.heliocentric(int(target), jd).tolist()
    return doc


def cross_dates(hz_dates: list[float]) -> list[float]:
    out = []
    for y in CROSS_YEARS:
        out.append(min(hz_dates, key=lambda d: abs(YEAR_OF(d) - y)))
    return out


# ------------------------------------------------------------------------------------------------- ephem.js
NODE_HELPER = """
import { readFileSync } from 'node:fs';
const E = await import(process.argv[1]);
const jds = JSON.parse(readFileSync(0, 'utf8'));
const AU_KM = 149597870.7;
const geo = {}, helio = {};
for (const jd of jds) {
  const s = E.solarSystem(jd);
  const put = (t, k, v) => { (t[k] ||= []).push(v); };
  put(geo, 'sun', s.sun.v); put(geo, 'moon', s.moon.v);
  for (const p of s.planets) put(geo, p.id, p.v);
  const h = E.heliocentric(jd);
  put(helio, 'earth', h.earth.map((x) => x * AU_KM)); put(helio, 'moon', h.moon.map((x) => x * AU_KM));
  for (const [b, p] of Object.entries(h.planets)) put(helio, b, p.map((x) => x * AU_KM));
}
process.stdout.write(JSON.stringify({ geo, helio }));
"""


def ephem_vectors(dates: list[float]) -> dict:
    """ephem.js's geocentric unit vectors and heliocentric km vectors at dates, from the CURRENT ephem.js, through node."""
    r = subprocess.run(["node", "--input-type=module", "-e", NODE_HELPER, EPHEM.as_uri()], input=json.dumps(dates),
                       capture_output=True, text=True, check=False)
    if r.returncode != 0:
        raise SystemExit(f"node failed running ephem.js:\n{r.stderr}")
    return json.loads(r.stdout)


# ------------------------------------------------------------------------------------------------- the envelope
def angle_deg(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    a = a / np.linalg.norm(a, axis=1, keepdims=True)
    b = b / np.linalg.norm(b, axis=1, keepdims=True)
    return np.degrees(np.arctan2(np.linalg.norm(np.cross(a, b), axis=1), np.einsum("ij,ij->i", a, b)))


def ceil_to(x: float, q: float) -> float:
    return math.ceil(x / q - 1e-9) * q


def compute(hz: dict, ker: dict, extra: dict | None = None) -> dict:
    """The envelope and the numbers behind it, from the two snapshots and the current ephem.js."""
    dates = hz["jd"] + ker["jd"]
    src = ["horizons"] * len(hz["jd"]) + ["kernel"] * len(ker["jd"])
    eph = ephem_vectors(dates)
    geo_err, helio_err = {}, {}
    for name, _ in GEO:
        ref = np.array(hz["geo"][name] + ker["geo"][name])
        geo_err[name] = angle_deg(np.array(eph["geo"][name]), ref)
    for name, _ in HELIO:
        ref = np.array(hz["helio"][name] + ker["helio"][name])
        helio_err[name] = np.linalg.norm(np.array(eph["helio"][name]) - ref, axis=1)
    years = np.array([YEAR_OF(d) for d in dates])
    first = math.floor(years.min() / BIN_YEARS) * BIN_YEARS
    last = math.floor(years.max() / BIN_YEARS) * BIN_YEARS
    edges = list(range(int(first), int(last) + 1, BIN_YEARS))
    bins = [[a, a + BIN_YEARS] for a in edges]
    idx = np.floor((years - first) / BIN_YEARS).astype(int)
    counts, sources = [], []
    geo_max = {n: [] for n, _ in GEO}
    helio_max = {n: [] for n, _ in HELIO}
    raw_geo = {n: [] for n, _ in GEO}
    raw_helio = {n: [] for n, _ in HELIO}
    for i in range(len(bins)):
        m = idx == i
        if not m.any():
            raise SystemExit(f"bin {bins[i]} has no sampled date")
        counts.append(int(m.sum()))
        s = {src[j] for j in np.flatnonzero(m)}
        sources.append("both" if len(s) == 2 else s.pop())
        for n in geo_max:
            raw_geo[n].append(float(geo_err[n][m].max()))
            geo_max[n].append(ceil_to(raw_geo[n][-1], GEO_ROUND))
        for n in helio_max:
            raw_helio[n].append(float(helio_err[n][m].max()))
            helio_max[n].append(ceil_to(raw_helio[n][-1], HELIO_ROUND))
    return {"dates": dates, "src": src, "bins": bins, "counts": counts, "sources": sources, "geo": geo_max, "helio": helio_max,
            "raw_geo": raw_geo, "raw_helio": raw_helio, "geo_err": geo_err, "helio_err": helio_err, "years": years}


def cross_check(hz: dict, ker: dict) -> dict:
    """Kernel against Horizons at the cross-check dates (both from the committed snapshots)."""
    cc = ker["crosscheck"]
    where = {d: i for i, d in enumerate(hz["jd"])}
    rows = [where[d] for d in cc["jd"]]
    geo = {n: float(np.max(angle_deg(np.array(cc["geo"][n]), np.array(hz["geo"][n])[rows])) * 3600.0) for n, _ in GEO}
    helio = {n: float(np.max(np.linalg.norm(np.array(cc["helio"][n]) - np.array(hz["helio"][n])[rows], axis=1))) for n, _ in HELIO}
    return {"jd": cc["jd"], "geo_arcsec": geo, "helio_km": helio}


def fmt_num(x: float, nd: int) -> str:
    s = f"{x:.{nd}f}"
    return s.rstrip("0").rstrip(".") if "." in s else s


def render(res: dict, lo: float, hi: float) -> str:
    def arr(v, nd):
        return "[" + ", ".join(fmt_num(x, nd) for x in v) + "]"

    lines = [
        "// GENERATED by backend/scripts/measure_ephem_de441.py from the committed DE441 samples in",
        "// backend/data/sources/ephem-de441/ and the current ephem.js. Do not edit by hand: change ephem.js, then run",
        "//   cd backend && uv run python scripts/measure_ephem_de441.py        (--check verifies this file byte for byte)",
        "// The error envelope of ephem.js against JPL DE441 (docs/object-framework.md sections 21.7.3, 21.18):",
        "//   geoDeg[body][i]  largest angle between ephem.js's geocentric direction and DE441's (astrometric, light time), degrees,",
        "//                    in bin i, rounded up to 0.001 (sun, moon, mercury ... uranus: what the rewind draws);",
        "//   helioKm[body][i] largest |delta r| of ephem.js's heliocentric position (geometric), km, rounded up to 1000",
        "//                    (earth, moon, mercury ... neptune: what the 3D view draws);",
        "//   bins             [y0, y1) in Julian years from J2000 (astronomical numbering), 500-year steps; counts: dates per bin;",
        "//   sources          'horizons' | 'kernel' | 'both': where each bin's DE441 vectors came from.",
        "// span is the measured range in TT Julian Days: DE441's start (13,201 BCE) to the end of 15,000 CE.",
        "export const ENVELOPE = {",
        f"  checked: '{CHECKED}',",
        f"  span: {{ lo: {fmt_num(lo, 1)}, hi: {fmt_num(hi, 1)} }},",
        f"  binYears: {BIN_YEARS},",
        "  bins: [" + ", ".join(f"[{a}, {b}]" for a, b in res["bins"]) + "],",
        "  counts: [" + ", ".join(str(c) for c in res["counts"]) + "],",
        "  sources: [" + ", ".join(f"'{s}'" for s in res["sources"]) + "],",
        "  geoDeg: {",
    ]
    lines += [f"    {n}: {arr(res['geo'][n], 3)}," for n, _ in GEO]
    lines += ["  },", "  helioKm: {"]
    lines += [f"    {n}: {arr(res['helio'][n], 0)}," for n, _ in HELIO]
    lines += ["  },", "};", ""]
    return "\n".join(lines)


# ------------------------------------------------------------------------------------------------- report
def era_rows(res: dict) -> list[str]:
    """Per-body maxima of the raw errors in a few eras (the first bin, 9999 BCE, 1000-3000 CE, the last bin)."""
    def bin_of(year):
        return int(math.floor((year - res["bins"][0][0]) / BIN_YEARS))

    eras = [("oldest bin", 0), ("12,000 BCE", bin_of(-11999)), ("9999 BCE", bin_of(-9998)), ("1000-3000 CE", bin_of(2000)), ("15,000 CE", len(res["bins"]) - 1)]
    rows = []
    for n, _ in GEO:
        rows.append(f"  geo {n:8s} deg  " + "  ".join(f"{lab}: {res['geo'][n][i]:.3f}" for lab, i in eras))
    for n, _ in HELIO:
        rows.append(f"  helio {n:8s} km " + "  ".join(f"{lab}: {res['helio'][n][i]:,.0f}" for lab, i in eras))
    return rows


def report(res: dict, cc: dict, src: dict) -> None:
    n_hz = sum(1 for s in res["src"] if s == "horizons")
    n_k = len(res["src"]) - n_hz
    print(f"dates: {len(res['dates'])} (Horizons {n_hz}, kernel {n_k}); {len(res['bins'])} bins of {BIN_YEARS} years, "
          f"{min(res['counts'])}..{max(res['counts'])} dates per bin")
    print("kernel vs Horizons at", ", ".join(f"{YEAR_OF(d):.0f}" for d in cc["jd"]))
    print("  max geocentric disagreement: %.4f arcsec (%s)" % (max(cc["geo_arcsec"].values()), max(cc["geo_arcsec"], key=cc["geo_arcsec"].get)))
    print("  max heliocentric disagreement: %.5f km (%s)" % (max(cc["helio_km"].values()), max(cc["helio_km"], key=cc["helio_km"].get)))
    print("envelope by era:")
    print("\n".join(era_rows(res)))
    for f in src["files"]:
        print(f"  {f['file']}: {f['bytes']:,} bytes, {f['rows']} dates, sha256 {f['sha256'][:12]}")
    print(f"  {OUT.name}: {len(OUT.read_text(encoding='utf-8')):,} bytes")


def check_cross(cc: dict) -> None:
    """Stop when kernel and Horizons disagree by more than the envelope's rounding."""
    g = max(cc["geo_arcsec"].values()) / 3600.0
    h = max(cc["helio_km"].values())
    if g > GEO_ROUND or h > HELIO_ROUND:
        raise SystemExit(f"kernel and Horizons disagree by {g:.5f} deg / {h:.1f} km, more than the envelope rounding "
                         f"({GEO_ROUND} deg / {HELIO_ROUND:.0f} km): stop and investigate")


# ------------------------------------------------------------------------------------------------- main
def build(sources: Path = SOURCES) -> tuple[str, dict, dict, dict]:
    hz, ker, src = load_snapshots(sources)
    res = compute(hz, ker)
    cc = cross_check(hz, ker)
    check_cross(cc)
    lo, hi = DE441_START_JD, SPAN_HI
    return render(res, lo, hi), res, cc, src


def refresh(args) -> None:
    dates = grid()
    hz_dates, ker_dates = split(dates)
    SOURCES.mkdir(parents=True, exist_ok=True)
    today = datetime.date.today().isoformat()
    files = []

    if not args.horizons_only and not (args.kernel and Path(args.kernel).is_file()):
        raise SystemExit("the DE441 tails need the kernel: pass --kernel /path/to/de441.bsp "
                         f"({KERNEL_URL}, 3.3 GB)")
    print(f"Horizons: {len(hz_dates)} dates, {len(GEO) + len(HELIO)} requests")
    hz = fetch_horizons(hz_dates)
    old = json.loads((SOURCES / "SOURCE.json").read_text(encoding="utf-8")) if (SOURCES / "SOURCE.json").exists() else {}
    if args.horizons_only:
        if not (SOURCES / FILES["kernel"]).exists():
            raise SystemExit("--horizons-only keeps the committed kernel tails, but there are none yet; pass --kernel PATH")
        ker_data = gzip.decompress((SOURCES / FILES["kernel"]).read_bytes())
        ker_meta = next(f for f in old["files"] if f["file"] == FILES["kernel"])
        kernel_info = old["kernel"]
    else:
        try:
            import jplephem
        except ImportError:
            raise SystemExit("jplephem is needed for the kernel: run with `uv run --with jplephem python scripts/measure_ephem_de441.py ...`")
        kpath = Path(args.kernel)
        size = kpath.stat().st_size
        sha_file = kpath.with_suffix(".sha256")
        sha_line = sha_file.read_text().split()[0] if sha_file.exists() else None
        print(f"kernel: {kpath} ({size:,} bytes); hashing ...", flush=True)
        h = hashlib.sha256()
        with kpath.open("rb") as f:
            for chunk in iter(lambda: f.read(1 << 24), b""):
                h.update(chunk)
        digest = h.hexdigest()
        if sha_line and sha_line != digest:
            raise SystemExit(f"kernel sha256 {digest} differs from {sha_file} ({sha_line})")
        k = Kernel(kpath)
        doc = kernel_vectors(k, ker_dates)
        cdates = cross_dates(hz_dates)
        doc["crosscheck"] = kernel_vectors(k, cdates)
        ker_data = dumps(doc)
        kernel_info = {
            "url": KERNEL_URL, "bytes": size, "expected_bytes": KERNEL_BYTES, "sha256": digest, "downloaded": today,
            "note": "downloaded to a scratch directory outside the repository and deleted after the measurement; not committed",
            "jplephem": jplephem.__version__, "segments": sorted({f"{s.center}->{s.target}" for s in k.spk.segments}),
            "method": "barycentric segment chains 0->3, 3->399, 3->301, 0->10, 0->n; light time iterated here (tau = |x_target(t - tau) - x_earth(t)| / c, c = 299792.458 km/s), TDB",
        }
    hz_data = dumps(hz)
    write_gz(SOURCES / FILES["horizons"], hz_data)
    write_gz(SOURCES / FILES["kernel"], ker_data)
    kdoc = json.loads(ker_data)
    files.append({
        "file": FILES["horizons"], "role": "horizons", "rows": len(hz["jd"]), "bytes": (SOURCES / FILES["horizons"]).stat().st_size,
        "sha256": sha256(hz_data), "retrieved": today, "source": "JPL Horizons API (DE441)", "url": HORIZONS_API,
        "parameters": {"COMMAND": "'<target>'", "EPHEM_TYPE": "VECTORS", "CENTER": "500@399 (geocentric) or 500@10 (heliocentric)",
                       "VEC_CORR": "LT (geocentric) or NONE (heliocentric)", "REF_SYSTEM": "ICRF", "REF_PLANE": "FRAME", "VEC_TABLE": "1",
                       "OUT_UNITS": "KM-S", "TIME_TYPE": "TDB", "START_TIME": f"JD {hz['jd'][0]}", "STOP_TIME": f"JD {hz['jd'][-1]}",
                       "STEP_SIZE": f"{STEP}d", "geocentric_targets": dict(GEO), "heliocentric_targets": dict(HELIO)},
        "span": "B.C. 9999-MAR-21 to A.D. 9999-DEC-30 (TDB), the span Horizons serves for DE441",
        "format": "gzip JSON {jd:[...], geo:{body:[[x,y,z] km]}, helio:{body:[[x,y,z] km]}}",
    })
    files.append({
        "file": FILES["kernel"], "role": "kernel", "rows": len(kdoc["jd"]), "bytes": (SOURCES / FILES["kernel"]).stat().st_size,
        "sha256": sha256(ker_data), "retrieved": today, "source": "JPL DE441 kernel de441.bsp via jplephem",
        "crosscheck_rows": len(kdoc["crosscheck"]["jd"]),
        "span": "DE441's start (JED -3100015.5) to 9999 BCE, 9999 CE to the end of 15,000 CE; plus the cross-check dates inside Horizons' span",
        "format": "gzip JSON {jd, geo, helio, crosscheck:{jd, geo, helio}} (same layout as horizons)",
    })
    src = {"dataset": "ephem-de441", "step_days": STEP, "first_jd": JD0, "span_hi_jd": SPAN_HI, "files": files, "kernel": kernel_info,
           "licence": "JPL ephemerides are public domain (NASA/JPL); Horizons terms: https://ssd.jpl.nasa.gov/horizons/"}
    (SOURCES / "SOURCE.json").write_text(json.dumps(src, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    text, res, cc, src = build()
    OUT.write_text(text, encoding="utf-8")
    report(res, cc, src)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--check", action="store_true", help="rebuild the envelope in memory from the snapshots and the current ephem.js; exit 1 if the committed file differs")
    ap.add_argument("--refresh", action="store_true", help="re-query Horizons and recompute the kernel tails (needs --kernel unless --horizons-only), rewrite snapshots, SOURCE.json and the envelope")
    ap.add_argument("--kernel", help="path to de441.bsp (3.3 GB, https://ssd.jpl.nasa.gov/ftp/eph/planets/bsp/de441.bsp); only for --refresh")
    ap.add_argument("--horizons-only", action="store_true", help="with --refresh: re-query Horizons only and keep the committed kernel tails")
    args = ap.parse_args()
    if args.refresh:
        refresh(args)
        return 0
    text, res, cc, src = build()
    if args.check:
        if not OUT.exists() or OUT.read_text(encoding="utf-8") != text:
            print(f"{OUT} differs from the envelope measured from the snapshots and the current ephem.js: re-run without --check", file=sys.stderr)
            return 1
        print(f"{OUT.name} matches ({len(res['dates'])} dates)")
        return 0
    OUT.write_text(text, encoding="utf-8")
    report(res, cc, src)
    return 0


if __name__ == "__main__":
    sys.exit(main())
