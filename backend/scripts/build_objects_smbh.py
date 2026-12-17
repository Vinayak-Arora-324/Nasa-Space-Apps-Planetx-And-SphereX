"""Build the `smbh-curated` object dataset: eight supermassive black holes, each placed at its host galaxy."""
from __future__ import annotations

import json, sys
from decimal import Decimal
from pathlib import Path

_S = Path(__file__).resolve()
sys.path[:0] = [str(p) for p in (_S.parent, _S.parents[1]) if str(p) not in sys.path]
import _build_common as bc  # noqa: E402
import build_objects_bh as bhb  # noqa: E402
from spherex_app import objects, objects_static  # noqa: E402

ROOT, DATASET, SCRIPT, SCRIPT_VERSION = bc.ROOT, "smbh-curated", "backend/scripts/build_objects_smbh.py", 2
OUT, SOURCES, GALAXIES = ROOT / "frontend/data/objects" / DATASET, ROOT / "backend/data/sources" / DATASET, ROOT / "frontend/data/objects/galaxies"
CURATED, CURATED_FORMAT = "smbh.json", "space-maps.smbh-curated/1"
CATALOGUE, VERSION, SRC_CURATED = "Space Maps curated supermassive black holes", "1", "curated"
_TO_PC = {"pc": Decimal(1), "kpc": Decimal(1000), "Mpc": Decimal(1000000)}
D, CuratedError, load_hosts = bc.D, bc.CuratedError, bc.load_records_by_id

LICENSE_MD = """# Licence and credits: smbh-curated data

Applies to every file in this folder (`manifest.json`, `tiles/*.json` and this file).

These eight supermassive black holes are placed at the centres of their host galaxies, so each record **copies its
host galaxy's position and distance** from the `galaxies` dataset. Those values keep the terms of their sources:

- **Positions** are OpenNGC's, licensed under **CC BY-SA 4.0** (https://creativecommons.org/licenses/by-sa/4.0/).
  Credits: Mattia Verga https://github.com/mattiaverga/OpenNGC (release v20260501, commit
  `36cb178a0f69dba8bfc03a99c10512831edf1c6b`). The records here are derived from those positions and are shared under
  the same licence.
- **Distances** are the host galaxies' adopted distances. Where a `src` says "Cosmicflows-4", the value comes from
  Tully et al. 2023, which the Extragalactic Distance Database (https://edd.ifa.hawaii.edu/) distributes under its
  terms: use, analysis and sharing for research and education, provided EDD is cited; the values are converted by
  Space Maps (the `src` says so) and are not EDD data. They are **not** under CC BY-SA 4.0. Cite Tully et al. 2009,
  AJ 138, 323 alongside the paper. M81's distance is UNGC's (Karachentsev et al. 2013, VizieR J/AJ/145/101), which keeps
  VizieR's terms (https://cds.unistra.fr/vizier-org/licences_vizier.html).
- **Masses, the paper distances, the M87* ring diameter and the names** are curated by hand from the published papers
  cited in `manifest.json` (`provenance.papers`) and in each value's `src`, as facts with their citations. The
  rescaled masses are computed by Space Maps from them (the `src` says so).

Nothing here is relicensed: each value keeps the terms of its source. There are no Gaia values in these files.

The code that builds them (`backend/scripts/build_objects_smbh.py`) and the rest of the repository are under the MIT
licence (see the repository `LICENSE`). Only the data files listed above carry the terms named here.
"""

def check_curated(cur: dict) -> None:
    if cur.get("format") != CURATED_FORMAT:
        raise CuratedError(f"format must be {CURATED_FORMAT!r}")
    papers, ids = cur.get("papers") or {}, set()
    problems = bc.check_paper_refs(cur.get("black_holes"), papers)
    for i, bh in enumerate(cur.get("black_holes") or []):
        w = bh.get("id", f"black_holes[{i}]")
        if w in ids:
            problems.append(f"{w}: duplicate id")
        ids.add(w)
        problems += [f"{w}: {k} is missing" for k in ("id", "name", "designations", "host_galaxy", "mass", "rescale") if k not in bh]
        if bh.get("rescale"):
            if not bh.get("assumed_dist"):
                problems.append(f"{w}: rescale needs assumed_dist")
            if (s := bh.get("scaling") or {}).get("src") not in papers or not s.get("where"):
                problems.append(f"{w}: scaling needs a known src and a where")
        elif not (isinstance(bh.get("no_rescale_reason"), str) and bh["no_rescale_reason"].strip()):
            problems.append(f"{w}: rescale false needs no_rescale_reason")
    if problems:
        raise CuratedError("curated file refused:\n  " + "\n  ".join(problems))

def quantity(papers: dict, q: dict, *, unit=None, tier="measured", factor: Decimal | None = None, src_extra=None) -> dict:
    v, (lo, hi) = D(q["v"]), bc.interval(q)
    if factor is not None:
        v, lo, hi = v * factor, None if lo is None else lo * factor, None if hi is None else hi * factor
    src = bc.paper_src(papers, q["src"], q["where"]) + (f"; {src_extra}" if src_extra else "")
    return objects.quantity(bc.num(v, 8), src, tier, unit or q.get("unit"), None if lo is None else bc.num(lo, 8), None if hi is None else bc.num(hi, 8))

def black_hole_record(papers: dict, bh: dict, host: dict, prov: dict) -> tuple[dict, dict]:
    hp, hd = host["position"], host["position"]["dist"]
    derived = host.get("evidence") == "derived" or hd.get("tier") == "inferred"
    dist = objects.quantity(hd["v"], f"the distance of its host galaxy {host['id']} ({hd['src']})", hd["tier"], hd["unit"], hd.get("lo"), hd.get("hi"))
    position = {k: hp[k] for k in ("ra", "dec", "epoch", "method", "tier")} | {"model": "fixed", "dist": dist}
    mq, props, mass_tier = bh["mass"], {}, ("inferred" if derived else "measured")
    row = {"id": bh["id"], "host": host["id"], "method": hp["method"], "evidence": host["evidence"], "dist_adopted": {"v": hd["v"], "unit": hd["unit"]},
           "dist_published": None, "factor": None, "mass_published": bc.num(D(mq["v"])), "rescaled": bool(bh["rescale"])}
    if bh["rescale"]:
        ad = bh["assumed_dist"]
        if ad["unit"] not in _TO_PC or hd["unit"] not in _TO_PC:
            raise CuratedError(f"unknown distance unit {ad['unit']!r} or {hd['unit']!r}")
        factor = D(hd["v"]) / (D(ad["v"]) * _TO_PC[ad["unit"]] / _TO_PC[hd["unit"]])
        if not (factor > 0):
            raise CuratedError(f"{bh['id']}: non-positive rescale factor")
        why = (f"rescaled by ×{float(factor):.6g} (host distance {hd['v']} {hd['unit']} / the paper's {ad['v']} {ad['unit']}; "
               f"M ∝ D: {bc.paper_cite(papers, bh['scaling']['src'])}, {bh['scaling']['where']})"
               + ("; the host's distance is derived, so the rescaled mass is inferred" if derived else ""))
        props["mass"] = quantity(papers, mq, unit="Msun", tier=mass_tier, factor=factor, src_extra=why)
        props["mass_published"] = quantity(papers, mq, unit="Msun", tier="measured", src_extra=f"as published, at the paper's assumed distance {ad['v']} {ad['unit']}")
        is_meas = bh.get("assumed_dist_is_measurement")
        props["dist_published"] = quantity(papers, ad, tier="measured" if is_meas or "err_stat" in ad or "lo" in ad else "catalogue",
                                           src_extra=("a distance the paper measured itself; " if is_meas else "") + "not used: the host galaxy's adopted distance is used, so the black hole sits at its galaxy's centre")
        row.update(factor=float(f"{factor:.8g}"), dist_published={"v": ad["v"], "unit": ad["unit"]})
        notes = ([f"The galaxy and the black hole share the Cosmicflows-4 maser distance; {bc.paper_cite(papers, ad['src'])} give their own distance, listed here but not used."] if is_meas else []) + \
                ([f"The host galaxy's distance is derived ({hp['method']}), so this mass is an inference from it, not a measurement."] if derived else [])
        if notes:
            props["mass_note"] = objects.quantity(" ".join(notes), SRC_CURATED, "catalogue")
    else:
        props["mass"] = quantity(papers, mq, unit="Msun", tier=mass_tier, src_extra="as published, not rescaled")
        props["mass_note"] = objects.quantity(bh["no_rescale_reason"], bc.paper_cite(papers, mq["src"]), "catalogue")
    row["mass_adopted"], row["mass_tier"] = props["mass"]["v"], props["mass"]["tier"]
    props["type"] = objects.quantity("supermassive", SRC_CURATED, "catalogue")
    for k, src in (("state", SRC_CURATED), ("method_text", bc.paper_cite(papers, mq["src"]))):
        if bh.get(k):
            props["mass_method" if k == "method_text" else k] = objects.quantity(bh[k], src, "catalogue")
    if bh.get("ring_diameter"):
        props["ring_diameter"] = quantity(papers, bh["ring_diameter"])
    return objects.record(id=bh["id"], kind="black_hole", name=bh["name"], designations=bh["designations"], host=None, parent=host["id"],
                          position=position, size={"radius": bc.schwarzschild(props["mass"]), "angular": None}, props=props, provenance=prov,
                          evidence=host["evidence"], render={"style": "lensing"}), row

def build_records(cur: dict, hosts: dict[str, dict]) -> tuple[list[dict], dict]:
    check_curated(cur)
    papers, prov = cur["papers"], bc.make_provenance(DATASET, CATALOGUE, VERSION)
    records, rows = [], []
    for bh in cur["black_holes"]:
        h = hosts.get(bh["host_galaxy"])
        if h is None:
            raise CuratedError(f"{bh['id']}: host galaxy {bh['host_galaxy']} is not in the galaxies dataset")
        d = (h.get("position") or {}).get("dist")
        if not (isinstance(d, dict) and isinstance(d.get("v"), (int, float)) and d.get("unit") in _TO_PC):
            raise CuratedError(f"{bh['id']}: host galaxy {bh['host_galaxy']} has no distance")
        rec, row = black_hole_record(papers, bh, h, prov)
        records.append(rec)
        rows.append(row)
    return records, {"records_written": len(records), "by_kind_and_evidence": bc.by_counter(records, lambda r: f"{r['kind']}/{r['evidence']}"),
                     "curated_numbers": sum(1 for _ in bc.walk_v(cur["black_holes"])), "black_holes": rows}

def report_table(report: dict) -> str:
    hdr = f"{'black hole':<14} {'host':<14} {'method':<18} {'evidence':<9} {'D adopted':>12} {'D paper':>10} {'factor':>9} {'M published':>12} {'M adopted':>12} tier"
    return "\n".join([hdr] + [
        f"{r['id']:<14} {r['host']:<14} {r['method']:<18} {r['evidence']:<9} {r['dist_adopted']['v']:>8g} {r['dist_adopted']['unit']:<3} "
        f"{('%g %s' % (r['dist_published']['v'], r['dist_published']['unit'])) if r['dist_published'] else 'n/a':>10} "
        f"{('%.6f' % r['factor']) if r['factor'] else 'none':>9} {r['mass_published']:>12.4g} {r['mass_adopted']:>12.4g} {r['mass_tier']}"
        for r in report["black_holes"]])

def build(out_dir: Path, sources: Path = SOURCES, galaxies: Path = GALAXIES) -> dict:
    cur_bytes = (Path(sources) / CURATED).read_bytes()
    cur = json.loads(cur_bytes)
    check_curated(cur)
    hosts, gm = load_hosts(galaxies, {b["host_galaxy"] for b in cur["black_holes"]})
    records, report = build_records(cur, hosts)
    gp = gm["provenance"]
    prov_full = {
        "catalogue": CATALOGUE, "version": VERSION, "papers": dict(cur["papers"]), "curated_file": CURATED,
        "curated_sha256": bc.sha256(cur_bytes), "curated_date": cur.get("curated"), "credit": gp.get("credit") or bc.OPENNGC_CREDIT,
        "licence": gp.get("licence"), "licence_name": gp.get("licence_name"), "edd_terms": bc.EDD_TERMS, "vizier_terms": bc.VIZIER_TERMS,
        "citation": f"Curated by hand from: {bc.papers_citation(cur['papers'])}. Host positions and distances copied from the Space Maps galaxies dataset ({gp.get('version')}): {gp.get('citation')}",
        "data_licence_note": f"OpenNGC-derived positions: CC BY-SA 4.0. Cosmicflows-4 distances: EDD terms ({bc.EDD_TERMS}), research and education, cite EDD; values converted by Space Maps, not relicensed. M81's UNGC distance via VizieR: {bc.VIZIER_TERMS}. Masses and ring diameter: the cited papers. No Gaia values.",
        "galaxies_dataset": {"dataset": "galaxies", "version": gp.get("version"), "openngc_commit": gp.get("openngc_commit"), "hosts": sorted(hosts)},
    }
    m = objects_static.write_dataset(records, out_dir, dataset=DATASET, kinds=["black_hole"], provenance=prov_full,
                                     build={"script": SCRIPT, "script_version": SCRIPT_VERSION, "report": report}, band_deg=10, precedence=50,
                                     src_table=True, record_defaults={"provenance": bc.make_provenance(DATASET, CATALOGUE, VERSION)},
                                     sky_ids={r["id"] for r in records}, compact=True)
    (Path(out_dir) / "LICENSE.md").write_text(LICENSE_MD, encoding="utf-8")
    return m

def _host_drift(committed: Path, fresh: dict) -> list[str]:
    try:
        old = {r["id"]: r for r in json.loads((Path(committed) / "manifest.json").read_text())["build"]["report"]["black_holes"]}
    except (OSError, KeyError, ValueError):
        return []
    return [f"host galaxy {r['host']} ({r['id']}): its distance is now {r['dist_adopted']['v']} {r['dist_adopted']['unit']}, the committed dataset used {o['dist_adopted']['v']} {o['dist_adopted']['unit']}"
            for r in fresh["black_holes"] if (o := old.get(r["id"])) and o["dist_adopted"] != r["dist_adopted"]]

def main() -> int:
    ap = bc.dataset_parser(__doc__, OUT, SOURCES, refresh=True)
    ap.add_argument("--galaxies", type=Path, default=GALAXIES)
    a = ap.parse_args()
    if a.refresh:
        print("--refresh: nothing to download (smbh.json is curated by hand); building from the committed inputs")
    if a.check:
        return bc.check_dataset_dir(a.out, lambda tmp: build(tmp, a.sources, a.galaxies), before_diff=lambda m: _host_drift(a.out, m["build"]["report"]))
    m = build(a.out, a.sources, a.galaxies)
    r = m["build"]["report"]
    print(f"wrote {m['count']} records ({r['by_kind_and_evidence']}) to {a.out}\n{report_table(r)}")
    return 0

if __name__ == "__main__":
    sys.exit(main())
