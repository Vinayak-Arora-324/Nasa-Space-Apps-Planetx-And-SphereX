"""Measure frontend/js/blink/ephem.js against JPL DE441 and write frontend/js/blink/ephem-envelope.js."""
from __future__ import annotations

import argparse, datetime, hashlib, json, math, subprocess, sys, time
from pathlib import Path
import httpx, numpy as np

_S = Path(__file__).resolve()
sys.path[:0] = [str(p) for p in (_S.parent, _S.parents[1]) if str(p) not in sys.path]
import _build_common as bc  # noqa: E402

ROOT = bc.ROOT
SOURCES, OUT, EPHEM = ROOT / "backend/data/sources/ephem-de441", ROOT / "frontend/js/blink/ephem-envelope.js", ROOT / "frontend/js/blink/ephem.js"
HORIZONS_API, KERNEL_URL = "https://ssd.jpl.nasa.gov/api/horizons.api", "https://ssd.jpl.nasa.gov/ftp/eph/planets/bsp/de441.bsp"
KERNEL_BYTES, C_KM_S, CHECKED, STEP, DE441_START_JD, BIN_YEARS = 3307878400, 299792.458, "2026-11-20", 7303, -3100015.5, 500
JD0, GEO_ROUND, HELIO_ROUND, CROSS_YEARS = DE441_START_JD + 1.0, 0.001, 1000.0, [-9000, -4500, 0, 4500, 9000]
GEO = [("sun", "10"), ("moon", "301"), ("mercury", "1"), ("venus", "2"), ("mars", "4"), ("jupiter", "5"), ("saturn", "6"), ("uranus", "7")]
HELIO = [("earth", "399"), ("moon", "301"), ("mercury", "1"), ("venus", "2"), ("mars", "4"), ("jupiter", "5"), ("saturn", "6"), ("uranus", "7"), ("neptune", "8")]
FILES = {"horizons": "horizons-vectors.json.gz", "kernel": "kernel-tails.json.gz"}
sha256, write_gz = bc.sha256, bc.write_gz
dumps = lambda doc: bc.dumps_compact(doc, ensure_ascii=True)  # noqa: E731
YEAR_OF = lambda jd: 2000.0 + (jd - 2451545.0) / 365.25  # noqa: E731

def _jd(y: int, m: int, d: float, gregorian: bool) -> float:
    if m <= 2:
        y, m = y - 1, m + 12
    return math.floor(365.25 * (y + 4716)) + math.floor(30.6001 * (m + 1)) + d + ((2 - y // 100 + y // 400) if gregorian else 0) - 1524.5

HZ_LO, HZ_HI, SPAN_HI = _jd(-9998, 3, 21, False) + 1.0, _jd(9999, 12, 30, True) - 1.0, _jd(15001, 1, 1, True)

def load_snapshots(sources: Path) -> tuple[dict, dict, dict]:
    meta_path = sources / "SOURCE.json"
    if not meta_path.exists():
        raise SystemExit(f"{meta_path} is missing; run with --refresh --kernel PATH first")
    src = json.loads(meta_path.read_text(encoding="utf-8"))
    meta, docs = {f["file"]: f for f in src["files"]}, {}
    for role, name in FILES.items():
        if name not in meta:
            raise SystemExit(f"{name} is not listed in {meta_path}")
        docs[role] = json.loads(bc.read_verified_gz(sources / name, meta[name]["sha256"], msg=f"{sources / name} does not match its sha256 in SOURCE.json"))
    return docs["horizons"], docs["kernel"], src

def _horizons_vectors(command: str, center: str, corr: str, start: float, stop: float) -> tuple[list[float], list[list[float]]]:
    params = {"format": "json", "COMMAND": f"'{command}'", "OBJ_DATA": "'NO'", "MAKE_EPHEM": "'YES'", "EPHEM_TYPE": "'VECTORS'",
              "CENTER": f"'{center}'", "START_TIME": f"'JD {start!r}'", "STOP_TIME": f"'JD {stop!r}'", "STEP_SIZE": f"'{STEP}d'",
              "VEC_TABLE": "'1'", "VEC_CORR": f"'{corr}'", "REF_SYSTEM": "'ICRF'", "REF_PLANE": "'FRAME'", "OUT_UNITS": "'KM-S'",
              "CSV_FORMAT": "'YES'", "VEC_LABELS": "'NO'", "TIME_TYPE": "'TDB'"}
    last = None
    for attempt in range(6):
        try:
            r = httpx.get(HORIZONS_API, params=params, timeout=180)
            r.raise_for_status()
            text = r.json()["result"]
            if "$$SOE" not in text:
                raise RuntimeError(text[-600:])
            break
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(5 * 2 ** attempt)
    else:
        raise SystemExit(f"Horizons failed for {command} centre {center}: {last}")
    rows = [[s.strip() for s in ln.split(",")] for ln in text.split("$$SOE")[1].split("$$EOE")[0].strip().splitlines()]
    return [float(f[0]) for f in rows], [[float(f[2]), float(f[3]), float(f[4])] for f in rows]

def _fetch_horizons(dates: list[float]) -> dict:
    doc = {"jd": dates, "geo": {}, "helio": {}}
    for kind, table, center, corr in (("geo", GEO, "500@399", "LT"), ("helio", HELIO, "500@10", "NONE")):
        for name, target in table:
            jds, xyz = _horizons_vectors(target, center, corr, dates[0], dates[-1])
            if len(jds) != len(dates) or any(abs(a - b) > 1e-6 for a, b in zip(jds, dates)):
                raise SystemExit(f"Horizons returned {len(jds)} rows for {name} ({kind}), expected {len(dates)} on the grid")
            doc[kind][name] = xyz
            print(f"  horizons {kind} {name}: {len(jds)} rows", flush=True)
            time.sleep(1.0)
    return doc

class Kernel:
    def __init__(self, path: Path):
        from jplephem.spk import SPK
        self.spk, self.segs = SPK.open(str(path)), {}
        for s in self.spk.segments:
            self.segs.setdefault((s.center, s.target), []).append(s)

    def pair(self, center: int, target: int, jd: np.ndarray) -> np.ndarray:
        out = np.full((len(jd), 3), np.nan)
        for s in self.segs[(center, target)]:
            if (m := (jd >= s.start_jd) & (jd <= s.end_jd)).any():
                out[m] = np.asarray(s.compute(jd[m])).T
        if np.isnan(out).any():
            raise SystemExit(f"kernel has no segment for {center}->{target} on some dates")
        return out

    def bary(self, target: int, jd: np.ndarray) -> np.ndarray:
        return self.pair(0, target, jd) if target == 10 or 1 <= target <= 9 else self.pair(0, 3, jd) + self.pair(3, target, jd)

    def geocentric(self, target: int, jd: np.ndarray) -> np.ndarray:
        earth, tau = self.bary(399, jd), np.zeros(len(jd))
        for _ in range(8):
            new = np.linalg.norm(self.bary(target, jd - tau / 86400.0) - earth, axis=1) / C_KM_S
            tau, done = new, np.max(np.abs(new - tau)) < 1e-9
            if done:
                break
        return self.bary(target, jd - tau / 86400.0) - earth

    def vectors(self, dates: list[float]) -> dict:
        jd = np.array(dates)
        return {"jd": dates, "geo": {n: self.geocentric(int(t), jd).tolist() for n, t in GEO},
                "helio": {n: (self.bary(int(t), jd) - self.bary(10, jd)).tolist() for n, t in HELIO}}

NODE_HELPER = """import { readFileSync } from 'node:fs';
const E = await import(process.argv[1]), jds = JSON.parse(readFileSync(0, 'utf8')), AU_KM = 149597870.7, geo = {}, helio = {};
const put = (t, k, v) => { (t[k] ||= []).push(v); };
for (const jd of jds) {
  const s = E.solarSystem(jd), h = E.heliocentric(jd);
  put(geo, 'sun', s.sun.v); put(geo, 'moon', s.moon.v); for (const p of s.planets) put(geo, p.id, p.v);
  put(helio, 'earth', h.earth.map((x) => x * AU_KM)); put(helio, 'moon', h.moon.map((x) => x * AU_KM));
  for (const [b, p] of Object.entries(h.planets)) put(helio, b, p.map((x) => x * AU_KM));
}
process.stdout.write(JSON.stringify({ geo, helio }));"""

def _angle_deg(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    a, b = a / np.linalg.norm(a, axis=1, keepdims=True), b / np.linalg.norm(b, axis=1, keepdims=True)
    return np.degrees(np.arctan2(np.linalg.norm(np.cross(a, b), axis=1), np.einsum("ij,ij->i", a, b)))

def _compute(hz: dict, ker: dict) -> dict:
    dates, src = hz["jd"] + ker["jd"], ["horizons"] * len(hz["jd"]) + ["kernel"] * len(ker["jd"])
    r = subprocess.run(["node", "--input-type=module", "-e", NODE_HELPER, EPHEM.as_uri()], input=json.dumps(dates), capture_output=True, text=True, check=False)
    if r.returncode != 0:
        raise SystemExit(f"node failed running ephem.js:\n{r.stderr}")
    eph = json.loads(r.stdout)
    geo_err = {n: _angle_deg(np.array(eph["geo"][n]), np.array(hz["geo"][n] + ker["geo"][n])) for n, _ in GEO}
    helio_err = {n: np.linalg.norm(np.array(eph["helio"][n]) - np.array(hz["helio"][n] + ker["helio"][n]), axis=1) for n, _ in HELIO}
    years = np.array([YEAR_OF(d) for d in dates])
    first, last = math.floor(years.min() / BIN_YEARS) * BIN_YEARS, math.floor(years.max() / BIN_YEARS) * BIN_YEARS
    bins, idx = [[a, a + BIN_YEARS] for a in range(int(first), int(last) + 1, BIN_YEARS)], np.floor((years - first) / BIN_YEARS).astype(int)
    counts, sources = [], []
    geo_max, helio_max = {n: [] for n, _ in GEO}, {n: [] for n, _ in HELIO}
    ceil_to = lambda x, q: math.ceil(x / q - 1e-9) * q  # noqa: E731
    for i in range(len(bins)):
        if not (m := idx == i).any():
            raise SystemExit(f"bin {bins[i]} has no sampled date")
        counts.append(int(m.sum()))
        sources.append("both" if len(s := {src[j] for j in np.flatnonzero(m)}) == 2 else s.pop())
        for d_out, d_err, q in ((geo_max, geo_err, GEO_ROUND), (helio_max, helio_err, HELIO_ROUND)):
            for n in d_out:
                d_out[n].append(ceil_to(float(d_err[n][m].max()), q))
    return {"dates": dates, "src": src, "bins": bins, "counts": counts, "sources": sources, "geo": geo_max, "helio": helio_max}

def cross_check(hz: dict, ker: dict) -> dict:
    cc, where = ker["crosscheck"], {d: i for i, d in enumerate(hz["jd"])}
    rows = [where[d] for d in cc["jd"]]
    return {"jd": cc["jd"],
            "geo_arcsec": {n: float(np.max(_angle_deg(np.array(cc["geo"][n]), np.array(hz["geo"][n])[rows])) * 3600.0) for n, _ in GEO},
            "helio_km": {n: float(np.max(np.linalg.norm(np.array(cc["helio"][n]) - np.array(hz["helio"][n])[rows], axis=1))) for n, _ in HELIO}}

def check_cross(cc: dict) -> None:
    g, h = max(cc["geo_arcsec"].values()) / 3600.0, max(cc["helio_km"].values())
    if g > GEO_ROUND or h > HELIO_ROUND:
        raise SystemExit(f"kernel and Horizons disagree by {g:.5f} deg / {h:.1f} km, more than the envelope rounding ({GEO_ROUND} deg / {HELIO_ROUND:.0f} km): stop and investigate")

def _render(res: dict, lo: float, hi: float) -> str:
    fmt = lambda x, nd: (s.rstrip("0").rstrip(".") if "." in (s := f"{x:.{nd}f}") else s)  # noqa: E731
    arr = lambda v, nd: "[" + ", ".join(fmt(x, nd) for x in v) + "]"  # noqa: E731
    return "\n".join([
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
        "export const ENVELOPE = {", f"  checked: '{CHECKED}',", f"  span: {{ lo: {fmt(lo, 1)}, hi: {fmt(hi, 1)} }},",
        f"  binYears: {BIN_YEARS},", "  bins: [" + ", ".join(f"[{a}, {b}]" for a, b in res["bins"]) + "],",
        "  counts: [" + ", ".join(str(c) for c in res["counts"]) + "],", "  sources: [" + ", ".join(f"'{s}'" for s in res["sources"]) + "],",
        "  geoDeg: {", *(f"    {n}: {arr(res['geo'][n], 3)}," for n, _ in GEO), "  },",
        "  helioKm: {", *(f"    {n}: {arr(res['helio'][n], 0)}," for n, _ in HELIO), "  },", "};", "",
    ])

def build(sources: Path = SOURCES) -> tuple[str, dict, dict, dict]:
    hz, ker, src = load_snapshots(sources)
    res, cc = _compute(hz, ker), cross_check(hz, ker)
    check_cross(cc)
    return _render(res, DE441_START_JD, SPAN_HI), res, cc, src

def _report(res: dict, cc: dict, src: dict) -> None:
    n_hz = sum(1 for s in res["src"] if s == "horizons")
    print(f"dates: {len(res['dates'])} (Horizons {n_hz}, kernel {len(res['src']) - n_hz}); {len(res['bins'])} bins of {BIN_YEARS} years, {min(res['counts'])}..{max(res['counts'])} dates per bin")
    print("kernel vs Horizons at", ", ".join(f"{YEAR_OF(d):.0f}" for d in cc["jd"]))
    print("  max geocentric disagreement: %.4f arcsec (%s)" % (max(cc["geo_arcsec"].values()), max(cc["geo_arcsec"], key=cc["geo_arcsec"].get)))
    print("  max heliocentric disagreement: %.5f km (%s)" % (max(cc["helio_km"].values()), max(cc["helio_km"], key=cc["helio_km"].get)))
    bin_of = lambda year: int(math.floor((year - res["bins"][0][0]) / BIN_YEARS))  # noqa: E731
    eras = [("oldest bin", 0), ("12,000 BCE", bin_of(-11999)), ("9999 BCE", bin_of(-9998)), ("1000-3000 CE", bin_of(2000)), ("15,000 CE", len(res["bins"]) - 1)]
    print("envelope by era:\n" + "\n".join(
        [f"  geo {n:8s} deg  " + "  ".join(f"{lab}: {res['geo'][n][i]:.3f}" for lab, i in eras) for n, _ in GEO]
        + [f"  helio {n:8s} km " + "  ".join(f"{lab}: {res['helio'][n][i]:,.0f}" for lab, i in eras) for n, _ in HELIO]))
    for f in src["files"]:
        print(f"  {f['file']}: {f['bytes']:,} bytes, {f['rows']} dates, sha256 {f['sha256'][:12]}")
    print(f"  {OUT.name}: {len(OUT.read_text(encoding='utf-8')):,} bytes")

def refresh(args) -> None:
    n = int((SPAN_HI - 1.0 - JD0) // STEP)
    dates = [JD0 + k * STEP for k in range(n + 1)] + [SPAN_HI - 61.0, SPAN_HI - 31.0, SPAN_HI - 1.0]
    hz_dates = [d for d in dates if (d - JD0) % STEP == 0 and HZ_LO <= d <= HZ_HI]
    ker_dates = [d for d in dates if d not in set(hz_dates)]
    SOURCES.mkdir(parents=True, exist_ok=True)
    today = datetime.date.today().isoformat()
    if not args.horizons_only and not (args.kernel and Path(args.kernel).is_file()):
        raise SystemExit(f"the DE441 tails need the kernel: pass --kernel /path/to/de441.bsp ({KERNEL_URL}, 3.3 GB)")
    print(f"Horizons: {len(hz_dates)} dates, {len(GEO) + len(HELIO)} requests")
    hz = _fetch_horizons(hz_dates)
    old = json.loads((SOURCES / "SOURCE.json").read_text(encoding="utf-8")) if (SOURCES / "SOURCE.json").exists() else {}
    if args.horizons_only:
        if not (SOURCES / FILES["kernel"]).exists():
            raise SystemExit("--horizons-only keeps the committed kernel tails, but there are none yet; pass --kernel PATH")
        ker_data, kernel_info = bc.read_gz(SOURCES / FILES["kernel"]), old["kernel"]
    else:
        try:
            import jplephem
        except ImportError:
            raise SystemExit("jplephem is needed for the kernel: run with `uv run --with jplephem python scripts/measure_ephem_de441.py ...`")
        kpath = Path(args.kernel)
        size, sha_file = kpath.stat().st_size, kpath.with_suffix(".sha256")
        print(f"kernel: {kpath} ({size:,} bytes); hashing ...", flush=True)
        h = hashlib.sha256()
        with kpath.open("rb") as f:
            for chunk in iter(lambda: f.read(1 << 24), b""):
                h.update(chunk)
        digest = h.hexdigest()
        if sha_file.exists() and sha_file.read_text().split()[0] != digest:
            raise SystemExit(f"kernel sha256 {digest} differs from {sha_file}")
        k = Kernel(kpath)
        doc = k.vectors(ker_dates) | {"crosscheck": k.vectors([min(hz_dates, key=lambda d: abs(YEAR_OF(d) - y)) for y in CROSS_YEARS])}
        ker_data = dumps(doc)
        kernel_info = {"url": KERNEL_URL, "bytes": size, "expected_bytes": KERNEL_BYTES, "sha256": digest, "downloaded": today,
                       "note": "downloaded to a scratch directory outside the repository and deleted after the measurement; not committed",
                       "jplephem": jplephem.__version__, "segments": sorted({f"{s.center}->{s.target}" for s in k.spk.segments}),
                       "method": "barycentric segment chains 0->3, 3->399, 3->301, 0->10, 0->n; light time iterated here (tau = |x_target(t - tau) - x_earth(t)| / c, c = 299792.458 km/s), TDB"}
    hz_data = dumps(hz)
    for role, data in (("horizons", hz_data), ("kernel", ker_data)):
        write_gz(SOURCES / FILES[role], data)
    kdoc = json.loads(ker_data)
    bc.write_source_json(SOURCES, {
        "dataset": "ephem-de441", "step_days": STEP, "first_jd": JD0, "span_hi_jd": SPAN_HI, "kernel": kernel_info,
        "licence": "JPL ephemerides are public domain (NASA/JPL); Horizons terms: https://ssd.jpl.nasa.gov/horizons/",
        "files": [
            {"file": FILES["horizons"], "role": "horizons", "rows": len(hz["jd"]), "bytes": (SOURCES / FILES["horizons"]).stat().st_size,
             "sha256": sha256(hz_data), "retrieved": today, "source": "JPL Horizons API (DE441)", "url": HORIZONS_API,
             "parameters": {"COMMAND": "'<target>'", "EPHEM_TYPE": "VECTORS", "CENTER": "500@399 (geocentric) or 500@10 (heliocentric)",
                            "VEC_CORR": "LT (geocentric) or NONE (heliocentric)", "REF_SYSTEM": "ICRF", "REF_PLANE": "FRAME", "VEC_TABLE": "1",
                            "OUT_UNITS": "KM-S", "TIME_TYPE": "TDB", "START_TIME": f"JD {hz['jd'][0]}", "STOP_TIME": f"JD {hz['jd'][-1]}",
                            "STEP_SIZE": f"{STEP}d", "geocentric_targets": dict(GEO), "heliocentric_targets": dict(HELIO)},
             "span": "B.C. 9999-MAR-21 to A.D. 9999-DEC-30 (TDB), the span Horizons serves for DE441",
             "format": "gzip JSON {jd:[...], geo:{body:[[x,y,z] km]}, helio:{body:[[x,y,z] km]}}"},
            {"file": FILES["kernel"], "role": "kernel", "rows": len(kdoc["jd"]), "bytes": (SOURCES / FILES["kernel"]).stat().st_size,
             "sha256": sha256(ker_data), "retrieved": today, "source": "JPL DE441 kernel de441.bsp via jplephem",
             "crosscheck_rows": len(kdoc["crosscheck"]["jd"]),
             "span": "DE441's start (JED -3100015.5) to 9999 BCE, 9999 CE to the end of 15,000 CE; plus the cross-check dates inside Horizons' span",
             "format": "gzip JSON {jd, geo, helio, crosscheck:{jd, geo, helio}} (same layout as horizons)"},
        ],
    })
    text, res, cc, src = build()
    OUT.write_text(text, encoding="utf-8")
    _report(res, cc, src)

def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    for fl in ("--check", "--refresh", "--horizons-only"):
        ap.add_argument(fl, action="store_true")
    ap.add_argument("--kernel")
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
    _report(res, cc, src)
    return 0

if __name__ == "__main__":
    sys.exit(main())
