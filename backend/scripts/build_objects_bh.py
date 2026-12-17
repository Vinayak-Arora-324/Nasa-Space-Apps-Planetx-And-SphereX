"""Build the `bh-curated` object dataset: nine curated black holes and the seven stars that host them."""
from __future__ import annotations

import html, json, math, re, sys
from decimal import Decimal
from pathlib import Path

_S = Path(__file__).resolve()
sys.path[:0] = [str(p) for p in (_S.parent, _S.parents[1]) if str(p) not in sys.path]
import _build_common as bc  # noqa: E402
from spherex_app import objects, objects_static  # noqa: E402

ROOT, DATASET, SCRIPT, SCRIPT_VERSION = bc.ROOT, "bh-curated", "backend/scripts/build_objects_bh.py", 1
OUT, SOURCES = ROOT / "frontend/data/objects" / DATASET, ROOT / "backend/data/sources" / DATASET
CURATED, CURATED_FORMAT, SNAPSHOT = "black_holes.json", "space-maps.bh-curated/1", "gaia-dr3-companions.csv"
CATALOGUE, VERSION, SKY_IDS = "Space Maps curated black holes", "1", {"bh:Sgr A*"}
GAIA_COLUMNS = ("source_id", "ra", "dec", "ref_epoch", "parallax", "parallax_error", "pmra", "pmdec", "phot_g_mean_mag", "bp_rp", "ruwe")
TAP_SERVICES = (("ESA Gaia archive", "https://gea.esac.esa.int/tap-server/tap/sync"),
                ("ARI Heidelberg", "https://gaia.ari.uni-heidelberg.de/tap/sync"),
                ("GAVO Heidelberg", "https://dc.zah.uni-heidelberg.de/tap/sync"))
GAIA_LICENCE_PAGE, GAIA_TERMS_PAGE = "https://www.cosmos.esa.int/web/gaia-users/license", "https://www.cosmos.esa.int/web/esdc/terms-and-conditions"
GAIA_CREDIT, GAIA_LICENCE_NAME = bc.GAIA_CREDIT, bc.GAIA_LICENCE_NAME
GAIA_CITE = "Gaia Collaboration 2023, A&A 674, A1 (Gaia DR3)"
RS_KM_PER_MSUN, GM_SUN, AU_M = bc.RS_KM_PER_MSUN, 1.32712440018e20, 1.495978707e11
SRC_CURATED, SRC_SIMBAD = "curated", "SIMBAD (simbad.cfa.harvard.edu mirror), queried 2026-11-18"
D, rnd, sha256, CuratedError, paper_src, paper_cite, _walk = bc.D, bc.rnd, bc.sha256, bc.CuratedError, bc.paper_src, bc.paper_cite, bc.walk_v

LICENSE_MD = """# Licence and credits: bh-curated data

Applies to every file in this folder.

- **Gaia DR3 values** (the companion stars' positions, parallaxes, G magnitudes and RUWE, from
  `backend/data/sources/bh-curated/gaia-dr3-companions.csv`) are ESA Gaia data, distributed under the
  **CC BY-NC 3.0 IGO** licence (https://creativecommons.org/licenses/by-nc/3.0/igo/). Credit: ESA/Gaia/DPAC.
  The ESA terms ask for authorisation (data.licences@esa.int) before commercial use.
- **Everything else** (masses, distances, orbits and names) is curated by hand from the published papers
  cited in `manifest.json` (`provenance.papers`) and in each value's `src`, as facts with their citations.

The build code is under the MIT licence (see the repository `LICENSE`).
"""

def check_curated(cur: dict) -> None:
    if cur.get("format") != CURATED_FORMAT:
        raise CuratedError(f"format must be {CURATED_FORMAT!r}")
    papers = cur.get("papers") or {}
    problems = bc.check_paper_refs(cur.get("systems"), papers, allow_assumed=True)
    for sysd in cur.get("systems", []):
        bid, c = sysd["bh"]["id"], sysd.get("companion")
        if sysd["bh"].get("state_src") is not None and sysd["bh"]["state_src"] not in papers:
            problems.append(f"{bid}.state_src: unknown paper key")
        if c and c.get("name_src") not in papers:
            problems.append(f"{bid}: companion name_src is not a key of papers")
        if c and isinstance(c.get("identity_src"), dict) and c["identity_src"].get("src") not in papers:
            problems.append(f"{bid}: identity_src is not a key of papers")
    if problems:
        raise CuratedError("curated file refused:\n  " + "\n  ".join(problems))

def quantity_from(papers: dict, q: dict, *, unit=None, tier="measured", scale: Decimal | None = None, places: int | None = None) -> dict:
    v, (lo, hi) = D(q["v"]), bc.interval(q)
    if scale is not None:
        v, lo, hi = v * scale, None if lo is None else lo * scale, None if hi is None else hi * scale
    f = (lambda x: rnd(x, places)) if places is not None else bc.num
    if q.get("assumed") is not None:
        src, tier = (q["assumed"] if q.get("src") is None else f"{q['assumed']} ({paper_src(papers, q['src'], q['where'])})"), "illustrative"
    else:
        src, tier = paper_src(papers, q["src"], q["where"]), q.get("tier", tier)
    return objects.quantity(f(v), src, tier, unit or q.get("unit"), None if lo is None else f(lo), None if hi is None else f(hi))

def text_quantity(papers: dict, q: dict, tier: str = "catalogue") -> dict:
    return objects.quantity(q["v"], paper_src(papers, q["src"], q["where"]), tier)

def sexagesimal_deg(s: str, hours: bool) -> Decimal:
    if not (m := re.fullmatch(r"\s*([+-]?)(\d+)\s+(\d+)\s+(\d+(?:\.\d+)?)\s*", s)):
        raise CuratedError(f"cannot read the sexagesimal coordinate {s!r}")
    return (-1 if m.group(1) == "-" else 1) * (D(m.group(2)) + D(m.group(3)) / 60 + D(m.group(4)) / 3600) * (15 if hours else 1)

_mass_bounds = lambda q: ((v := D(q["v"])), v if (lo := bc.interval(q)[0]) is None else lo, v if (hi := bc.interval(q)[1]) is None else hi)  # noqa: E731
_radec = lambda row: (rnd(D(row["ra"]) % 360, 7), rnd(D(row["dec"]), 7))  # noqa: E731
_kepler_a_au = lambda period_d, m_total: D((GM_SUN * float(m_total) * (float(period_d) * 86400.0) ** 2 / (4 * math.pi ** 2)) ** (1 / 3) / AU_M)  # noqa: E731

def _hosted_orbit(papers: dict, bh: dict, comp: dict, snap: dict) -> tuple[dict, str]:
    pos, el, host_radec = bh["position"], bh["position"]["elements"], list(_radec(snap[comp["gaia_dr3"]]))
    if pos["convention"] == "luminous-star":
        node, tp = el["node_deg"], el["t_peri_jd"]
        ev, err = D(node["v"]), D(node["err"])
        nq = objects.quantity(rnd((ev + 180) % 360, 4), paper_src(papers, node["src"], node["where"]) + f"; black hole relative to its star: node = Ω ({node['v']} ± {node['err']}) + 180°",
                              "measured", "deg", rnd((ev - err + 180) % 360, 4), rnd((ev + err + 180) % 360, 4))
        tpv, tpe = D(tp["v"]) - D("2400000.5"), D(tp["err"])
        tpq = objects.quantity(rnd(tpv, 4), paper_src(papers, tp["src"], tp["where"]) + "; MJD = JD - 2400000.5 (TCB)", "measured", None, rnd(tpv - tpe, 4), rnd(tpv + tpe, 4))
        if "a_au" in el:
            aq, a_note, tier, evidence = quantity_from(papers, el["a_au"], unit="au"), "", "measured", "measured"
        else:
            a1, (m_bh, mbl, mbh), (m_st, msl, msh) = el["a1_au"], _mass_bounds(bh["mass"]), _mass_bounds(comp["mass"])
            a1v, a1e = D(a1["v"]), D(a1["err"])
            asrc = (f"{paper_src(papers, a1['src'], a1['where'])}: a1 = {a1['v']} ± {a1['err']} au (the luminous star's orbit about the barycentre); "
                    f"relative orbit a = a1 (M_BH + M*) / M_BH with M_BH = {bh['mass']['v']} Msun and M* = {comp['mass']['v']} Msun, inferred; interval from the extremes of the inputs' intervals")
            aq = objects.quantity(rnd(a1v * (m_bh + m_st) / m_bh, 3), asrc, "inferred", "au", rnd((a1v - a1e) * (1 + msl / mbh), 3), rnd((a1v + a1e) * (1 + msh / mbl), 3))
            a_note, tier, evidence = "; a = a1 (M_BH + M*) / M_BH (inferred)", "inferred", "derived"
        elements = {"period_d": quantity_from(papers, el["period_d"], unit="d"), "a_au": aq, "e": quantity_from(papers, el["e"]),
                    "i_deg": quantity_from(papers, el["i_deg"], unit="deg"), "node_deg": nq, "omega_deg": quantity_from(papers, el["omega_deg"], unit="deg"), "t_peri_mjd": tpq, "t_conj_mjd": None}
        src = (paper_src(papers, el["period_d"]["src"], el["period_d"]["where"]) + "; black hole relative to its luminous star: node = Ω + 180°, same ω, i, e, P and T_p "
               "(the section 16.6 sky-plane formula, Z toward the observer, reproduces the star's Gaia Thiele-Innes offsets with the sign reversed)" + a_note
               + (f". {bh['solution_note']}" if bh.get("solution_note") else ""))
        return {"model": "orbit", "host_radec": host_radec, "phase_known": bool(pos["phase_known"]), "tier": tier, "src": src, "elements": elements}, evidence

    m_bh, mlo, mhi = _mass_bounds(bh["mass"])
    if "companion_mass" in bh:
        cm = bh["companion_mass"]
        c, clo, chi = _mass_bounds(cm)
        how = f"companion mass {cm['v']} Msun ({paper_src(papers, cm['src'], cm['where'])})"
    else:
        q = bh["mass_ratio"]
        qv = D(q["v"])
        c, clo, chi = qv * m_bh, qv * mlo, qv * mhi
        how = f"companion mass = q M_BH with q = {q['v']} ({paper_src(papers, q['src'], q['where'])}), inferred"
    pe, pv = el["period_d"], D(el["period_d"]["v"])
    asrc = (f"Kepler's third law from P = {pe['v']} d ({paper_src(papers, pe['src'], pe['where'])}) and the summed masses: "
            f"M_BH {bh['mass']['v']} Msun ({paper_src(papers, bh['mass']['src'], bh['mass']['where'])}) + {how}; inferred; interval from the mass intervals")
    elements = {"period_d": quantity_from(papers, pe, unit="d"),
                "a_au": objects.quantity(bc.num(_kepler_a_au(pv, m_bh + c), 5), asrc, "inferred", "au", bc.num(_kepler_a_au(pv, mlo + clo), 5), bc.num(_kepler_a_au(pv, mhi + chi), 5)),
                "e": quantity_from(papers, el["e"]), "i_deg": quantity_from(papers, el["i_deg"], unit="deg"), "node_deg": None, "omega_deg": None, "t_peri_mjd": None, "t_conj_mjd": None}
    return {"model": "orbit", "host_radec": host_radec, "phase_known": False, "tier": "illustrative",
            "src": f"Illustrative placement: {pos['node_note']} The period, inclination and eccentricity are as cited per element.", "elements": elements}, "illustrative"

def _black_hole_record(papers: dict, system: dict, snap: dict, prov: dict) -> dict:
    bh, comp, pos, host, parent = system["bh"], system["companion"], system["bh"]["position"], None, None
    if pos["model"] == "fixed":
        position = {"model": "fixed", "ra": rnd(sexagesimal_deg(pos["ra_hms"]["v"], True) % 360, 7), "dec": rnd(sexagesimal_deg(pos["dec_dms"]["v"], False), 7),
                    "epoch": pos["epoch"], "method": pos["method"], "dist": quantity_from(papers, pos["dist"], unit="pc", scale=Decimal(1000) if pos["dist"]["unit"] == "kpc" else None)}
        evidence = "measured"
    else:
        if comp is None:
            raise CuratedError(f"{bh['id']}: a hosted black hole needs a companion")
        position, evidence = _hosted_orbit(papers, bh, comp, snap)
        host = parent = f"gdr3:{comp['gaia_dr3']}"
    parent = bh.get("parent") or parent
    props = {"mass": quantity_from(papers, bh["mass"], unit="Msun"),
             "type": objects.quantity(bh["type"], SRC_CURATED, "catalogue"),
             "state": objects.quantity(bh["state"], paper_cite(papers, bh["state_src"]) if bh.get("state_src") else SRC_CURATED, "catalogue")}
    if "companion_mass" in bh:
        props["companion_mass"] = quantity_from(papers, bh["companion_mass"], unit="Msun")
    elif comp and "mass" in comp:
        props["companion_mass"] = quantity_from(papers, comp["mass"], unit="Msun", tier="catalogue")
    if comp:
        props["companion"] = objects.quantity(comp["name"], SRC_CURATED, "catalogue")
    if pos["model"] == "fixed":
        rq, dq = pos["ra_hms"], pos["dec_dms"]
        props["coordinates"] = objects.quantity(f"{rq['v']} {dq['v']} (J2000)", paper_src(papers, rq["src"], rq["where"]), "measured")
    return objects.record(id=bh["id"], kind="black_hole", name=bh["name"], designations=bh["designations"], host=host, parent=parent,
                          position=position, size={"radius": bc.schwarzschild(bh["mass"]), "angular": None}, props=props, provenance=prov, evidence=evidence, render={"style": "lensing"})

def _companion_record(papers: dict, system: dict, snap: dict, prov: dict) -> dict:
    c = system["companion"]
    row, d = snap[c["gaia_dr3"]], c["dist"]
    ra, dec = _radec(row)
    if d.get("parallax_from_snapshot") or "parallax_mas" in d:
        plx, err, src = (D(row["parallax"]), D(row["parallax_error"]), f"Gaia DR3 parallax (single-star solution), inverted; {d['src_note']}") if d.get("parallax_from_snapshot") else \
                        (D(d["parallax_mas"]["v"]), D(d["parallax_mas"]["err"]), paper_src(papers, d["parallax_mas"]["src"], f"{d['parallax_mas']['where']}: {d['parallax_mas']['v']} ± {d['parallax_mas']['err']} mas, inverted"))
        dist = objects.quantity(rnd(1000 / plx, 2), src, "measured", "pc", rnd(1000 / (plx + err), 2), rnd(1000 / (plx - err), 2))
    elif "dist_kpc" in d:
        dist = quantity_from(papers, d["dist_kpc"], unit="pc", scale=Decimal(1000))
    elif "dist_pc" in d:
        dist = quantity_from(papers, d["dist_pc"], unit="pc")
    else:
        raise CuratedError("companion has no distance")
    desig = list(dict.fromkeys([f"Gaia DR3 {c['gaia_dr3']}", *c["designations"]]))
    plx, err, ruwe, gmag = D(row["parallax"]), D(row["parallax_error"]), D(row["ruwe"]), rnd(D(row["phot_g_mean_mag"]), 3)
    ident_src = (f"{paper_cite(papers, c['name_src'])}; SIMBAD main identifier of this Gaia DR3 source: {c['simbad_main_id']}"
                 + (f" ({SRC_SIMBAD})" if c["name_src"] != "simbad_cfa" else "")
                 + (f"; identity: {paper_src(papers, c['identity_src']['src'], c['identity_src']['where'])}" if isinstance(c.get("identity_src"), dict) else ""))
    props = {k: quantity_from(papers, c[k], tier="catalogue") for k in ("teff", "mass") if k in c} | {
        "gmag": objects.quantity(gmag, "Gaia DR3", "measured", "mag"),
        "gaia_parallax": objects.quantity(rnd(plx, 4), f"Gaia DR3 single-star solution (RUWE {rnd(ruwe, 2):.2f})", "measured", "mas", rnd(plx - err, 4), rnd(plx + err, 4)),
        "description": text_quantity(papers, c["description"]),
        "identity": objects.quantity(f"SIMBAD: {c['simbad_main_id']}", ident_src, "catalogue"),
    }
    return objects.record(
        id=f"gdr3:{c['gaia_dr3']}", kind="star", name=c["name"], designations=desig,
        position={"model": "fixed", "ra": ra, "dec": dec, "epoch": float(row["ref_epoch"]), "method": "parallax", "dist": dist},
        size={"radius": quantity_from(papers, c["radius"], tier="catalogue"), "angular": None} if "radius" in c else None,
        props=props, provenance=prov, evidence="measured", render={"mag": gmag},
    ) | {"same_as": [], "prefer_record": {"replace": [f for f in objects.PREFER_RECORD_FIELDS if f == "dist" or f in c], "reason": c["prefer_reason"]}}

def build_records(cur: dict, snap: dict) -> tuple[list[dict], dict]:
    check_curated(cur)
    papers, prov, records = cur["papers"], bc.make_provenance(DATASET, CATALOGUE, VERSION), []
    for system in cur["systems"]:
        c = system["companion"]
        if c and c["gaia_dr3"] not in snap:
            raise CuratedError(f"{c['gaia_dr3']} is not in the Gaia snapshot")
        records.append(_black_hole_record(papers, system, snap, prov))
        if c:
            records.append(_companion_record(papers, system, snap, prov))
    walked = list(_walk(cur["systems"]))
    pairs = sorted({(q["src"], q.get("where")) for _, q in walked if q.get("src") in papers})
    return records, {"records_written": len(records), "by_kind": bc.by_counter(records, lambda r: r["kind"]),
                     "by_kind_and_evidence": bc.by_counter(records, lambda r: f"{r['kind']}/{r['evidence']}"),
                     "by_position_model": bc.by_counter(records, lambda r: r["position"]["model"]),
                     "curated_numbers": len(walked), "gaia_snapshot_rows": len(snap), "src_where_pairs": [{"paper": k, "where": w} for k, w in pairs]}

def load_inputs(directory: Path) -> dict:
    cur_bytes, csv_bytes = (directory / CURATED).read_bytes(), (directory / SNAPSHOT).read_bytes()
    rows = bc.read_csv_bytes(csv_bytes)
    if not rows or list(rows[0].keys()) != list(GAIA_COLUMNS):
        raise SystemExit("the Gaia snapshot does not have the expected columns")
    return {"cur_bytes": cur_bytes, "csv_bytes": csv_bytes, "cur": json.loads(cur_bytes), "snap": {r["source_id"]: r for r in rows}}

def build(out_dir: Path, sources: Path = SOURCES, local: Path | None = None) -> dict:
    meta, inp = json.loads((sources / "SOURCE.json").read_text(encoding="utf-8")), load_inputs(local or sources)
    if local is None and sha256(inp["csv_bytes"]) != meta["files"][0]["sha256"]:
        raise SystemExit(f"{SNAPSHOT}: sha256 differs from SOURCE.json")
    records, report = build_records(inp["cur"], inp["snap"])
    cur, f, is_loc = inp["cur"], meta["files"][0], local is not None
    prov_full = {
        "catalogue": CATALOGUE, "version": f"{VERSION}, local files" if is_loc else VERSION, "papers": dict(cur["papers"]),
        "citation": f"Curated by hand from: {bc.papers_citation(cur['papers'], skip=('simbad_cfa',))}. Names cross-checked in {cur['papers']['simbad_cfa']['cite']}. Gaia DR3 companion positions, parallaxes and photometry: {GAIA_CITE}, {GAIA_CREDIT}.",
        "curated_file": CURATED, "curated_sha256": sha256(inp["cur_bytes"]), "curated_date": cur.get("curated"),
        "gaia_snapshot_file": SNAPSHOT, "gaia_snapshot_sha256": sha256(inp["csv_bytes"]),
        "gaia_service": None if is_loc else f.get("service"), "gaia_retrieved": None if is_loc else f.get("retrieved"),
        "gaia_licence": f.get("licence_name"), "gaia_licence_url": f.get("licence_url"), "gaia_terms_url": f.get("terms_url"),
        "gaia_credit_line": f.get("credit_line"), "licence": f.get("licence_url"), "credit": GAIA_CREDIT, "licence_name": f"{GAIA_LICENCE_NAME} (Gaia DR3 values)",
    }
    m = objects_static.write_dataset(records, out_dir, dataset=DATASET, kinds=["black_hole", "star"], provenance=prov_full,
                                     build={"script": SCRIPT, "script_version": SCRIPT_VERSION, "report": report}, band_deg=10, precedence=50,
                                     src_table=True, record_defaults={"provenance": bc.make_provenance(DATASET, CATALOGUE, VERSION)}, sky_ids=SKY_IDS, compact=True)
    (Path(out_dir) / "LICENSE.md").write_text(LICENSE_MD, encoding="utf-8")
    return m

def refresh(directory: Path) -> None:
    import httpx
    cur = json.loads((directory / CURATED).read_text(encoding="utf-8"))
    ids = sorted(s["companion"]["gaia_dr3"] for s in cur["systems"] if s["companion"])
    query = f"SELECT {', '.join(GAIA_COLUMNS)} FROM gaiadr3.gaia_source WHERE source_id IN ({','.join(ids)}) ORDER BY source_id"
    raw, service, url = bc.gaia_tap_post(query, TAP_SERVICES, timeout=120.0, retries=3)
    rows = bc.read_csv_bytes(raw)
    if sorted(r["source_id"] for r in rows) != ids or list(rows[0].keys()) != list(GAIA_COLUMNS):
        raise SystemExit(f"{service}: expected the {len(ids)} sources and columns, got {len(rows)} rows")
    def page_text(u: str) -> str:
        t = re.sub(r"<script.*?</script>|<style.*?</style>", "", httpx.get(u, timeout=60.0, follow_redirects=True).raise_for_status().text, flags=re.S)
        return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", t)))
    if not (lic := re.search(r"Gaia data are distributed under the .{0,60}?license\.", page_text(GAIA_LICENCE_PAGE))):
        raise SystemExit("could not read the Gaia licence statement; check it by hand before refreshing")
    if not re.search(r"Gaia All (Credit: ESA, Gaia DPAC)", page_text(GAIA_TERMS_PAGE)):
        raise SystemExit("could not read the Gaia credit line; check it by hand before refreshing")
    data, today = bc.canonical_csv(rows, GAIA_COLUMNS, key=lambda r: int(r["source_id"])), bc.today_utc()
    (directory / SNAPSHOT).write_bytes(data)
    bc.write_source_json(directory, {
        "dataset": DATASET,
        "note": "Pinned Gaia input of backend/scripts/build_objects_bh.py. Regenerate with --refresh (it never touches black_holes.json, which is hand-curated). `sha256` is of the committed CSV bytes (columns as queried, rows sorted by source_id, Unix line endings).",
        "files": [{"file": SNAPSHOT, "role": "gaia-dr3-companions", "sha256": sha256(data), "rows": len(rows), "columns": list(GAIA_COLUMNS),
                   "service": service, "tap_url": url, "adql": query, "retrieved": today, "table": "gaiadr3.gaia_source", "citation": GAIA_CITE,
                   "licence_name": GAIA_LICENCE_NAME, "licence_statement": lic.group(0), "licence_url": GAIA_LICENCE_PAGE,
                   "terms_url": GAIA_TERMS_PAGE, "credit_line": GAIA_CREDIT, "licence_checked": today}],
    })

def main() -> int:
    a = bc.dataset_parser(__doc__, OUT, SOURCES, local=True, refresh=True).parse_args()
    if a.refresh:
        refresh(a.sources)
        print(f"Gaia snapshot written to {a.sources}")
    if a.check:
        return bc.check_dataset_dir(a.out, lambda tmp: build(tmp, a.sources, a.local))
    m = build(a.out, a.sources, a.local)
    print(f"wrote {m['count']} records ({m['build']['report']['by_kind_and_evidence']}) to {a.out}")
    return 0

if __name__ == "__main__":
    sys.exit(main())
