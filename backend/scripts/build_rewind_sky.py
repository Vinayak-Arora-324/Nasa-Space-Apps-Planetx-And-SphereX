"""Build the constellations, figures and boundaries that the whole-sky rewind draws (frontend/data/rewind-sky.json)."""
from __future__ import annotations

import json, math, sys
from pathlib import Path
import erfa, httpx, numpy as np

_S = Path(__file__).resolve()
sys.path[:0] = [str(p) for p in (_S.parent, _S.parents[1]) if str(p) not in sys.path]
import _build_common as bc  # noqa: E402
import build_rewind_stars as stars_build  # noqa: E402
from build_rewind_stars import (COLUMNS, LABEL_ALWAYS, SOURCES, XHIP_FILE, load_xhip, num, read_snapshot, sha256, write_gz)  # noqa: E402

ROOT, OUT = bc.ROOT, bc.ROOT / "frontend/data/rewind-sky.json"
D3_SHA = "7e720a3de062059d4c5400a379146a601d9010e0"
D3 = f"https://raw.githubusercontent.com/ofrohn/d3-celestial/{D3_SHA}/data/"
D3_FILES = {
    "constellations.lines.json": "294f66bef5d5cf50b1e17f16d2efa1d97a15131612c68dd935adef6e7373e13c",
    "constellations.json": "ab4ae692027cbc042c0d6791a84456a65eb7c55656107fd00c58ff6e55d4d8b2",
    "constellations.borders.json": "d118ffadfe6cc4a76435c969d09f8e6889c54b72c215dd416fb55e4507a39d30",
}
V_KEEP, PM_KEEP, SNAP_DEG, STEP_DEG = 7.5, 400.0, 0.05, 1.0
_COS_SNAP = math.cos(math.radians(SNAP_DEG))
MISSING = {55203: (169.5455, 31.5292, -339.4, -607.8, 113.2, -16.9, 3.79, 0.59)}
STAR_NAMES = {
    25428: "Elnath", 45238: "Miaplacidus", 26311: "Alnilam", 109268: "Alnair", 26727: "Alnitak", 62956: "Alioth",
    15863: "Mirfak", 90185: "Kaus Australis", 54061: "Dubhe", 34444: "Wezen", 67301: "Alkaid", 41037: "Avior",
    86228: "Sargas", 28360: "Menkalinan", 82273: "Atria", 31681: "Alhena", 100751: "Peacock", 30324: "Mirzam",
    46390: "Alphard", 50583: "Algieba", 9884: "Hamal", 3419: "Diphda", 92855: "Nunki", 68933: "Menkent",
    27366: "Saiph", 5447: "Mirach", 677: "Alpheratz", 86032: "Rasalhague", 14576: "Algol", 9640: "Almach",
    57632: "Denebola", 39429: "Naos", 45556: "Aspidiske", 76267: "Alphecca", 100453: "Sadr", 44816: "Suhail",
    65378: "Mizar", 3179: "Schedar", 87833: "Eltanin", 25930: "Mintaka", 746: "Caph", 78401: "Dschubba",
    72105: "Izar", 107315: "Enif", 2081: "Ankaa", 58001: "Phecda", 84012: "Sabik", 113881: "Scheat",
    105199: "Alderamin", 35904: "Aludra", 102488: "Aljanah", 113963: "Markab", 14135: "Menkar", 54872: "Zosma",
    78820: "Acrab", 25985: "Arneb", 59803: "Gienah", 53910: "Merak", 85927: "Shaula", 25336: "Bellatrix",
    65477: "Alcor", 10826: "Mira", 17702: "Alcyone", 95947: "Albireo", 8903: "Sheratan", 36188: "Gomeisa",
}

fetch = lambda name: httpx.get(D3 + name, timeout=60, follow_redirects=True).raise_for_status().content  # noqa: E731

def _unit(ra: np.ndarray, dec: np.ndarray) -> np.ndarray:
    a, d = np.radians(ra), np.radians(dec)
    cd = np.cos(d)
    return np.stack([cd * np.cos(a), cd * np.sin(a), np.sin(d)], axis=-1)

def _snap_figures(lines: dict, xhip: dict[int, list]) -> tuple[dict[str, list], set[int]]:
    hips = np.fromiter(xhip, dtype=np.int64, count=len(xhip))
    rows, dt = np.array([xhip[h][1:5] for h in hips], dtype=float), 2000.0 - 1991.25
    sv = _unit(rows[:, 0] + rows[:, 2] / 3.6e6 * dt / np.cos(np.radians(rows[:, 1])), rows[:, 1] + rows[:, 3] / 3.6e6 * dt)
    figures, used, misses = {}, set(), []
    for feat in lines["features"]:
        cid = feat["id"]
        for poly in feat["geometry"]["coordinates"]:
            line = []
            for lon, lat in poly:
                dots = sv @ np.array(bc.unit_vec(lon % 360.0, lat))
                if not len(near := np.flatnonzero(dots > _COS_SNAP)):
                    misses.append((cid, lon, lat, math.degrees(math.acos(max(-1.0, min(1.0, float(dots.max())))))))
                    continue
                h = int(hips[near[int(np.argmax(dots[near]))]])
                line.append(h)
                used.add(h)
            if len(line) > 1:
                figures.setdefault(cid, []).append(line)
    if misses:
        for cid, lon, lat, ang in misses:
            print(f"no star within {SNAP_DEG} deg of {cid} vertex ({lon}, {lat}): nearest {ang:.3f} deg", file=sys.stderr)
        raise SystemExit("figure vertices without a star")
    return figures, used

def _boundaries(borders: dict) -> list[list[float]]:
    P, out, odd = erfa.pmat06(*erfa.epb2jd(1875.0)), [], 0
    PT = P.T
    for feat in borders["features"]:
        for poly in feat["geometry"]["coordinates"]:
            arr = np.asarray(poly, dtype=float)
            b = [bc.vec_to_radec(P @ v) for v in _unit(arr[:, 0] % 360.0, arr[:, 1])]
            dense = [b[0]]
            for (ra0, de0), (ra1, de1) in zip(b, b[1:]):
                dra, dde = (ra1 - ra0 + 180.0) % 360.0 - 180.0, de1 - de0
                n = max(1, math.ceil(max(abs(dra) * math.cos(math.radians(de0)), abs(dde)) / STEP_DEG))
                odd += int(abs(dra) > 0.02 and abs(dde) > 0.02)
                dense.extend(((ra0 + dra * i / n) % 360.0, de0 + dde * i / n) for i in range(1, n + 1))
            darr = np.asarray(dense, dtype=float)
            out.append([round(x, 3) for v in _unit(darr[:, 0], darr[:, 1]) for x in bc.vec_to_radec(PT @ v)])
    if odd:
        print(f"note: {odd} boundary segments are neither B1875 meridians nor parallels", file=sys.stderr)
    return out

def _with_missing(xhip: dict[int, list]) -> dict[int, list]:
    dt = 1991.25 - 2000.0
    for hip, (ra, dec, pmra, pmde, plx, rv, v, bv) in MISSING.items():
        if hip not in xhip:
            xhip[hip] = [hip, round(ra + pmra / 3.6e6 * dt / math.cos(math.radians(dec)), 6), round(dec + pmde / 3.6e6 * dt, 6), pmra, pmde, plx, rv, v, bv]
    return xhip

def build_doc(xhip_text: str, d3: dict[str, dict]) -> tuple[bytes, dict]:
    lines, names, borders = (d3[n] for n in ("constellations.lines.json", "constellations.json", "constellations.borders.json"))
    all_stars, star_rows, _ = stars_build.parse_all(xhip_text)
    xhip = _with_missing(all_stars)
    figures, used = _snap_figures(lines, xhip)
    extra = sorted((xhip[h] for h in (used | set(STAR_NAMES)) - {r[0] for r in star_rows}), key=lambda r: r[7])
    seen, cons = set(), []
    for feat in names["features"]:
        cid, p, (lon, lat) = feat["id"], feat["properties"], feat["geometry"]["coordinates"]
        cons.append({"id": f"{cid}2" if cid in seen else cid, "abbr": cid, "name": p["name"], "rank": int(p["rank"]), "ra": round(lon % 360.0, 3), "dec": round(lat, 3)})
        seen.add(cid)
    fig_out = dict(sorted(figures.items()))
    doc = {
        "source": {
            "constellations": f"d3-celestial by Olaf Frohn (BSD 3-clause), commit {D3_SHA}",
            "boundaries": "IAU constellation boundaries (Delporte 1930) via d3-celestial, filled in along B1875.0 meridians and parallels and transformed to ICRS with IAU 2006 precession",
            "stars": "XHIP, Extended Hipparcos Compilation (Anderson & Francis 2012), VizieR V/137D",
            "licence": "d3-celestial data: Copyright (c) 2015, Olaf Frohn. BSD 3-clause licence; see https://github.com/ofrohn/d3-celestial/blob/master/LICENSE",
        },
        "frame": "ICRS", "starEpoch": 1991.25,
        "starFields": ["hip", "ra_deg", "dec_deg", "pmra_masyr", "pmdec_masyr", "plx_mas", "rv_kms", "vmag", "bv"],
        "extraStars": extra, "starNames": {str(h): n for h, n in sorted(STAR_NAMES.items())},
        "constellations": cons, "figures": fig_out, "boundaries": _boundaries(borders),
    }
    out = bc.dumps_compact(doc, sort_keys=False)
    return out, {"extra_stars": len(extra), "star_names": len(doc["starNames"]), "constellations": len(cons),
                 "figures": len(fig_out), "figure_lines": sum(len(v) for v in fig_out.values()),
                 "figure_stars": len(used), "boundaries": len(doc["boundaries"]), "bytes": len(out)}

def load_d3(sources: Path) -> tuple[dict[str, dict], dict[str, str]]:
    raws = {n: read_snapshot(sources, n + ".gz", pin) for n, pin in D3_FILES.items()}
    return {n: json.loads(r) for n, r in raws.items()}, {n: sha256(r) for n, r in raws.items()}

def refresh(sources: Path = SOURCES) -> None:
    today = bc.today_utc()
    full, url = stars_build.download()
    lines = [ln for ln in full.splitlines() if ln and not ln.startswith("#")]
    head = lines[0].split("\t")
    idx = {c: head.index(c) for c in COLUMNS.split(",")}
    _, used = _snap_figures(json.loads(fetch("constellations.lines.json")), _with_missing(stars_build.parse_all(full)[0]))
    keep_hips = set(LABEL_ALWAYS) | set(STAR_NAMES) | set(MISSING) | used
    kept_rows, total = [], 0
    for ln in lines[3:]:
        if len(f := ln.split("\t")) < len(head):
            continue
        total += 1
        hip, v = num(f[idx["HIP"]]), num(f[idx["Vmag"]])
        if hip is not None and v is not None and (v < V_KEEP or math.hypot(num(f[idx["pmRA"]]) or 0.0, num(f[idx["pmDE"]]) or 0.0) >= PM_KEEP or int(hip) in keep_hips):
            kept_rows.append(ln)
    kept_rows.sort(key=lambda ln: int(num(ln.split("\t")[idx["HIP"]])))
    kept_bytes = ("\n".join(lines[:3] + kept_rows) + "\n").encode("utf-8")
    files = [{"role": "xhip", "file": XHIP_FILE, "sha256": sha256(kept_bytes), "bytes": len(kept_bytes), "rows": len(kept_rows), "rows_downloaded": total,
              "url": url, "mirror": url.split("/")[2], "retrieved": today, "source": "VizieR V/137D/XHIP", "columns": COLUMNS,
              "filter": f"V < {V_KEEP:g} or total pm >= {PM_KEEP:g} mas/yr or a HIP the builds need (labels, anchors, deep-sky hosts, star names, MISSING, every star a figure vertex snaps to)",
              "citation": "Anderson E., Francis Ch., 2012, Astronomy Letters 38, 331 (2012AstL...38..331A)", "licence": f"VizieR terms of use, {bc.VIZIER_TERMS}"}]
    blobs = {XHIP_FILE: kept_bytes}
    for name in D3_FILES:
        blobs[name + ".gz"] = raw = fetch(name)
        files.append({"role": "d3-celestial", "file": name + ".gz", "sha256": sha256(raw), "bytes": len(raw), "rows": len(json.loads(raw)["features"]),
                      "url": D3 + name, "mirror": "raw.githubusercontent.com", "commit": D3_SHA, "retrieved": today, "source": "d3-celestial by Olaf Frohn", "licence": "BSD 3-clause, Copyright (c) 2015, Olaf Frohn"})
    sources.mkdir(parents=True, exist_ok=True)
    for old in list(sources.glob("*.gz")):
        old.unlink()
    for name, data in blobs.items():
        write_gz(sources / name, data)
    bc.write_source_json(sources, {"dataset": "rewind-sky", "files": files, "note": "Pinned inputs of backend/scripts/build_rewind_stars.py and build_rewind_sky.py. Regenerate with --refresh. `sha256` is of the uncompressed bytes: d3-celestial exactly as published at the pinned commit; XHIP without VizieR's # comment lines (they carry the request date), filtered as `filter` says."})
    print(f'pins to paste into the scripts:\n  build_rewind_stars.XHIP_SHA256 = "{sha256(kept_bytes)}"  XHIP_ROWS = {len(kept_rows)}')
    for f in files[1:]:
        print(f'  D3_FILES["{f["file"][:-3]}"] = "{f["sha256"]}"')

def main() -> int:
    a = bc.dataset_parser(__doc__, OUT, SOURCES, refresh=True).parse_args()
    if a.refresh:
        refresh(a.sources)
        return 0
    text, raw = load_xhip(a.sources)
    d3, hashes = load_d3(a.sources)
    out, rep = build_doc(text, d3)
    print(f"rewind-sky: {rep['extra_stars']} extra stars, {rep['star_names']} extra names, {rep['constellations']} constellation labels, "
          f"{rep['figures']} figures ({rep['figure_lines']} lines, {rep['figure_stars']} stars), {rep['boundaries']} boundary polylines; {rep['bytes']} bytes\n"
          f"inputs: {XHIP_FILE} {sha256(raw)}; " + "; ".join(f"{n} {h}" for n, h in hashes.items()))
    if a.check:
        return bc.check_file_bytes(a.out, out)
    a.out.parent.mkdir(parents=True, exist_ok=True)
    a.out.write_bytes(out)
    print(f"wrote {a.out}")
    return 0

if __name__ == "__main__":
    sys.exit(main())
