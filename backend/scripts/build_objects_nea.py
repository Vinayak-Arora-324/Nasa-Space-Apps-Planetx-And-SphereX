"""Build the `nea-exoplanets` object dataset: NASA Exoplanet Archive planets and their host stars."""
from __future__ import annotations

import html, json, math, re, sys
from collections import Counter
from decimal import Decimal
from pathlib import Path
from urllib.parse import quote

_S = Path(__file__).resolve()
sys.path[:0] = [str(p) for p in (_S.parent, _S.parents[1]) if str(p) not in sys.path]
import _build_common as bc  # noqa: E402
from spherex_app import objects, objects_static  # noqa: E402

ROOT, DATASET, SCRIPT, SCRIPT_VERSION = bc.ROOT, "nea-exoplanets", "backend/scripts/build_objects_nea.py", 1
OUT, SOURCES = ROOT / "frontend/data/objects" / DATASET, ROOT / "backend/data/sources" / DATASET
NEA_TAP = "https://exoplanetarchive.ipac.caltech.edu/TAP/sync"
GAIA_TAPS = ("https://gea.esac.esa.int/tap-server/tap/sync", "https://gaia.ari.uni-heidelberg.de/tap/sync")
CATALOGUE, CITATION, SRC = "NASA Exoplanet Archive pscomppars", "Christiansen et al. 2025 (NASA Exoplanet Archive)", "NEA pscomppars"
ACKNOWLEDGEMENT = "This research has made use of the NASA Exoplanet Archive, which is operated by the California Institute of Technology, under contract with the National Aeronautics and Space Administration under the Exoplanet Exploration Program."
GAIA_CITATION = "Gaia Collaboration, Vallenari et al. 2023 (Gaia DR3), A&A 674, A1"
DR2_NEIGHBOUR_CITATION = GAIA_CITATION + "; Torra et al. 2021 (dr2_neighbourhood), A&A 649, A10"
GAIA_LICENCE = "Gaia data are public: https://www.cosmos.esa.int/web/gaia-users/license. This work has made use of data from the European Space Agency (ESA) mission Gaia (https://www.cosmos.esa.int/gaia), processed by the Gaia Data Processing and Analysis Consortium (DPAC)."
COLUMNS = (
    "pl_name pl_letter hostname hd_name hip_name tic_id gaia_dr2_id gaia_dr3_id sy_pnum tran_flag pl_controv_flag discoverymethod disc_year disc_facility ra dec "
    "sy_dist sy_disterr1 sy_disterr2 sy_dist_reflink sy_plx sy_vmag sy_vmag_reflink sy_gaiamag sy_gaiamag_reflink "
    "pl_orbper pl_orbpererr1 pl_orbpererr2 pl_orbper_reflink pl_orbsmax pl_orbsmaxerr1 pl_orbsmaxerr2 pl_orbsmax_reflink "
    "pl_orbeccen pl_orbeccenerr1 pl_orbeccenerr2 pl_orbeccen_reflink pl_orbincl pl_orbinclerr1 pl_orbinclerr2 pl_orbincl_reflink "
    "pl_orblper pl_orblpererr1 pl_orblpererr2 pl_orblper_reflink pl_orbtper pl_orbtpererr1 pl_orbtpererr2 pl_orbtper_reflink "
    "pl_tranmid pl_tranmiderr1 pl_tranmiderr2 pl_tranmid_reflink pl_bmassj pl_bmassjerr1 pl_bmassjerr2 pl_bmassj_reflink pl_bmassprov "
    "pl_rade pl_radeerr1 pl_radeerr2 pl_rade_reflink pl_radelim st_spectype st_spectype_reflink st_teff st_tefferr1 st_tefferr2 st_teff_reflink "
    "st_rad st_raderr1 st_raderr2 st_rad_reflink st_mass st_masserr1 st_masserr2 st_mass_reflink "
    "pl_orbperlim pl_orbsmaxlim pl_orbeccenlim pl_orbincllim pl_orblperlim pl_orbtperlim pl_tranmidlim "
    "pl_bmassjlim st_tefflim st_radlim st_masslim sy_distlim sy_plxlim sy_vmaglim sy_gaiamaglim"
).split()
LIMIT_COLUMNS = [c for c in COLUMNS if c.endswith("lim")]
ADQL = f"select {','.join(COLUMNS)} from pscomppars order by pl_name"
DR2_MATCH_MAS, DR2_MATCH_DMAG, POS_QUERY_ARCSEC, POS_MATCH_ARCSEC, POS_MATCH_DMAG = 100.0, 1.0, 5.0, 1.5, 0.5
MJD_OFFSET, YEAR_D = Decimal("2400000.5"), 365.25
POSITION_SRC, KEPLER_SRC = "NASA Exoplanet Archive pscomppars; orientation on the sky (node) unknown", "derived from a and M* (Kepler III)"
DR2_COLS = ["dr2_source_id", "dr3_source_id", "angular_distance", "magnitude_difference"]
POS_COLS = ["source_id", "ra", "dec", "pmra", "pmdec", "phot_g_mean_mag"]
_A_RE, CLAMPED = re.compile(r"<a\b[^>]*>(.*?)</a>", re.I | re.S), Counter()
_MASS_TIERS = {"Mass": "measured", "Msin(i)/sin(i)": "catalogue", "Msini": "measured", "M-R relationship": "inferred"}
_d, _num, _fnum, read_csv_bytes, write_gz, sha256 = bc.dec_or_none, bc.num, bc.fnum, bc.read_csv_bytes, bc.write_gz, bc.sha256

reflink_text = lambda link: re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]*>", "", m.group(1)))).strip() if (m := _A_RE.search(link or "")) else ""  # noqa: E731
is_calculated = lambda link: "refstr=CALCULATED_VALUE" in (link or "")  # noqa: E731
_src_of = lambda row, col: f"{SRC}: archive-calculated value" if is_calculated(row.get(f"{col}_reflink")) else (f"{SRC}: {t}" if (t := reflink_text(row.get(f"{col}_reflink"))) else SRC)  # noqa: E731
_lim = lambda row, col: 0 if not (d := _d(row.get(f"{col}lim"))) else (1 if d > 0 else -1)  # noqa: E731
_val = lambda row, col: None if _lim(row, col) else _d(row.get(col))  # noqa: E731
provenance = lambda snapshot_date: bc.make_provenance(DATASET, CATALOGUE, f"snapshot {snapshot_date}")  # noqa: E731

def quantity(row: dict, col: str, *, tier: str, unit: str | None = None, src: str | None = None,
             offset: Decimal | None = None, intervals: bool = True, nonneg: bool = False, limit: str = "missing") -> dict | None:
    if (v := _d(row.get(col))) is None:
        return None
    if flag := _lim(row, col):
        return None if limit != "string" else objects.quantity(f"{'<' if flag > 0 else '>'} {_num(v)}", src or _src_of(row, col), tier, unit)
    v = v - offset if offset is not None else v
    e1, e2, lo, hi = _d(row.get(f"{col}err1")), _d(row.get(f"{col}err2")), None, None
    if intervals and (e1 is not None or e2 is not None) and (e1 or e2):
        hi, lo = v + abs(e1 if e1 is not None else e2), v - abs(e2 if e2 is not None else e1)
        if nonneg and lo < 0:
            lo = Decimal(0)
            CLAMPED[col] += 1
    return objects.quantity(_num(v), src or _src_of(row, col), tier, unit, None if lo is None else _num(lo), None if hi is None else _num(hi))

_strip_id = lambda s, prefix: (t if (t := (s or "").strip().removeprefix(prefix).strip()).isdigit() else None)  # noqa: E731
_hip = lambda s: str(int(m.group(1))) if (m := re.fullmatch(r"HIP\s+(\d+)", (s or "").strip())) else None  # noqa: E731
_first = lambda rows, col: next((r[col].strip() for r in rows if (r.get(col) or "").strip()), "")  # noqa: E731
_is_micro = lambda rows: any(r.get("discoverymethod") == "Microlensing" for r in rows)  # noqa: E731

def positional_match(ra: float, dec: float, gaiamag: float | None, sources: list[dict]) -> str | None:
    parsed = [(s["source_id"].strip(), sra, sdec, _fnum(s.get("pmra")), _fnum(s.get("pmdec")), _fnum(s.get("phot_g_mean_mag")))
              for s in sources if (sra := _fnum(s.get("ra"))) is not None and (sdec := _fnum(s.get("dec"))) is not None and (s.get("source_id") or "").strip()]
    for prop in (True, False):
        near = []
        for sid, sra, sdec, pmra, pmdec, g in parsed:
            pra, pdec = ((sra - 16.0 * pmra / (3.6e6 * max(math.cos(math.radians(sdec)), 1e-9)), sdec - 16.0 * pmdec / 3.6e6)
                         if prop and pmra is not None and pmdec is not None else (sra, sdec))
            if objects.angsep_deg(ra, dec, pra % 360.0, pdec) * 3600.0 <= POS_MATCH_ARCSEC:
                near.append((sid, g))
        if len(near) == 1 and (gaiamag is None or (near[0][1] is not None and abs(near[0][1] - gaiamag) <= POS_MATCH_DMAG)):
            return near[0][0]
    return None

def dr2_to_dr3(dr2_id: str, neighbours: list[dict]) -> str | None:
    cands = [((dist, int(dr3)), _fnum(n.get("magnitude_difference")), dr3) for n in neighbours
             if (dist := _fnum(n.get("angular_distance"))) is not None and (dr3 := (n.get("dr3_source_id") or "").strip()).isdigit()]
    if not cands:
        return None
    (dist, _), dmag, dr3 = min(cands, key=lambda x: x[0])
    return dr3 if dist <= DR2_MATCH_MAS and dmag is not None and abs(dmag) <= DR2_MATCH_DMAG else None

def group_hosts(rows: list[dict]) -> dict[str, list[dict]]:
    out: dict[str, list[dict]] = {}
    for r in sorted(rows, key=lambda r: r["pl_name"]):
        out.setdefault(r["hostname"], []).append(r)
    return dict(sorted(out.items()))

def resolve_hosts(groups: dict[str, list[dict]], dr2_rows: list[dict], pos_rows: list[dict]) -> dict[str, dict]:
    dr2_by: dict[str, list[dict]] = {}
    for n in dr2_rows:
        dr2_by.setdefault((n.get("dr2_source_id") or "").strip(), []).append(n)
    parsed_pos = [(s, sra, sdec) for s in pos_rows if (sra := _fnum(s.get("ra"))) is not None and (sdec := _fnum(s.get("dec"))) is not None]
    tol, out = POS_QUERY_ARCSEC / 3600.0, {}
    for host, rows in groups.items():
        dr3, dr2, hip, step = _strip_id(_first(rows, "gaia_dr3_id"), "Gaia DR3"), _strip_id(_first(rows, "gaia_dr2_id"), "Gaia DR2"), _hip(_first(rows, "hip_name")), None
        if dr3:
            step = "dr3"
        elif dr2 and (dr3 := dr2_to_dr3(dr2, dr2_by.get(dr2, []))):
            step = "dr2-crossmatch"
        elif hip:
            step = "hip"
        elif not _is_micro(rows) and (ra := _fnum(rows[0].get("ra"))) is not None and (dec := _fnum(rows[0].get("dec"))) is not None:
            near = [s for s, sra, sdec in parsed_pos if abs(sdec - dec) <= tol and objects.angsep_deg(ra, dec, sra, sdec) * 3600.0 <= POS_QUERY_ARCSEC]
            if dr3 := positional_match(ra, dec, _fnum(_first(rows, "sy_gaiamag")), near):
                step = "positional"
        hid, same, step, dr3 = ((f"gdr3:{dr3}", [f"hip:{hip}"] if hip else [], step, dr3) if step in ("dr3", "dr2-crossmatch", "positional")
                                else (f"hip:{hip}", [], step, dr3) if step == "hip" else (f"neahost:{host}", [], "neahost", None))
        out[host] = {"id": hid, "step": step, "dr3": dr3, "hip": hip, "same_as": same}
    return out

dr2_candidates = lambda groups: sorted({d for rows in groups.values() if not _strip_id(_first(rows, "gaia_dr3_id"), "Gaia DR3") and (d := _strip_id(_first(rows, "gaia_dr2_id"), "Gaia DR2"))}, key=int)  # noqa: E731

def positional_candidates(groups: dict[str, list[dict]], dr2_rows: list[dict]) -> list[tuple[str, float, float]]:
    ladder = resolve_hosts(groups, dr2_rows, [])
    return [(h, float(_d(r[0]["ra"])), float(_d(r[0]["dec"]))) for h, r in groups.items()
            if ladder[h]["step"] == "neahost" and not _is_micro(r) and _d(r[0].get("ra")) is not None and _d(r[0].get("dec")) is not None]

def exclusion_reason(row: dict) -> str | None:
    per, a = _val(row, "pl_orbper"), _val(row, "pl_orbsmax")
    if (per is None or per <= 0) and (a is None or a <= 0):
        return "no orbital period and no semi-major axis"
    return "no host position" if _d(row.get("ra")) is None or _d(row.get("dec")) is None else None

def planet_record(row: dict, host_id: str, mstar: float | None, prov: dict) -> dict:
    per_q, a_q = quantity(row, "pl_orbper", tier="measured", unit="d", nonneg=True), quantity(row, "pl_orbsmax", tier="catalogue", unit="au", nonneg=True)
    m, ktier = (mstar, "inferred") if mstar else (1.0, "illustrative")
    if not (per_q and per_q["v"] > 0):
        per_q = objects.quantity(_num(YEAR_D * math.sqrt(a_q["v"] ** 3 / m), 10), KEPLER_SRC if mstar else "derived from a assuming M* = 1 Msun (Kepler III)", ktier, "d")
    if not (a_q and a_q["v"] > 0):
        a_q = objects.quantity(_num((m * (per_q["v"] / YEAR_D) ** 2) ** (1.0 / 3.0), 10),
                               "derived from P and M* (Kepler III)" if mstar else "derived from P assuming M* = 1 Msun (Kepler III)", ktier, "au")
    e_q, e_flag = quantity(row, "pl_orbeccen", tier="measured", nonneg=True), _lim(row, "pl_orbeccen")
    if e_flag and _d(row.get("pl_orbeccen")) is not None:
        bound, ref = _num(_d(row["pl_orbeccen"])), _src_of(row, "pl_orbeccen").partition(": ")[2]
        e_q = objects.quantity(0, f"{SRC}: {'upper' if e_flag > 0 else 'lower'} limit e {'<' if e_flag > 0 else '>'} {bound}{f' ({ref})' if ref else ''}; drawn circular",
                               "illustrative", hi=bound if e_flag > 0 else None)
    elif e_q is None:
        e_q = objects.quantity(0, "assumed circular (no eccentricity in the archive)", "illustrative")
    tp_q, tc_q = quantity(row, "pl_orbtper", tier="measured", offset=MJD_OFFSET), quantity(row, "pl_tranmid", tier="measured", offset=MJD_OFFSET)
    position = {"model": "orbit", "host_radec": [_num(_d(row["ra"]) % 360), _num(_d(row["dec"]))], "phase_known": bool(tp_q or tc_q), "tier": "illustrative",
                "src": POSITION_SRC, "elements": {"period_d": per_q, "a_au": a_q, "e": e_q, "i_deg": quantity(row, "pl_orbincl", tier="measured", unit="deg"),
                                                  "omega_deg": quantity(row, "pl_orblper", tier="measured", unit="deg"), "t_peri_mjd": tp_q, "t_conj_mjd": tc_q, "node_deg": None}}
    calc = is_calculated(row.get("pl_rade_reflink"))
    r_q = quantity(row, "pl_rade", unit="Rearth", tier="inferred" if calc else "measured", nonneg=True, limit="string",
                   src=f"{SRC}: archive-calculated from mass (Chen & Kipping 2017)" if calc else None)
    props: dict[str, dict] = {}
    if (pk := (row.get("pl_bmassprov") or "").strip()) in _MASS_TIERS:
        msrc = (f"{SRC}: archive-calculated from radius (Chen & Kipping 2017)" if is_calculated(row.get("pl_bmassj_reflink"))
                else f"{_src_of(row, 'pl_bmassj')} (mass-radius relation)") if pk == "M-R relationship" else None
        if (q := quantity(row, "pl_bmassj", tier=_MASS_TIERS[pk], unit="Mjup", nonneg=True, limit="string", src=msrc)) is not None:
            props["msini" if pk == "Msini" else "mass"] = q
    for k, v in (("disc_method", (row.get("discoverymethod") or "").strip()), ("disc_facility", (row.get("disc_facility") or "").strip()),
                 ("disc_year", int(dy) if (dy := _d(row.get("disc_year"))) is not None else None), ("controversial", "yes" if _d(row.get("pl_controv_flag")) == 1 else None)):
        if v:
            props[k] = objects.quantity(v, SRC, "catalogue")
    name, letter = row["pl_name"].strip(), (row.get("pl_letter") or "").strip()
    desigs = list(dict.fromkeys(d for col in ("hd_name", "hip_name") if (base := (row.get(col) or "").strip()) and (d := f"{base} {letter}".strip()) != name))
    vmag = _val(row, "sy_vmag")
    return objects.record(id=f"nea:{name}", kind="exoplanet", name=name, designations=desigs, host=host_id, parent=host_id, position=position,
                          size={"radius": r_q, "angular": None} if r_q else None, props=props, provenance=prov, evidence="illustrative",
                          render={"mag": _num(vmag)} if vmag is not None else {})

def _star_record(rows: list[dict], host: dict, prov: dict) -> dict:
    row = rows[0]
    dist_q = quantity(row, "sy_dist", tier="measured", unit="pc", src=_src_of(row, "sy_dist"), nonneg=True)
    pos: dict = {"model": "fixed", "ra": _num(_d(row["ra"]) % 360), "dec": _num(_d(row["dec"])), "epoch": None, "dist": dist_q}
    if dist_q is None:
        pos["tier"], evidence = "catalogue", "measured"
    elif _val(row, "sy_plx") is not None:
        pos["method"], evidence = "parallax", "measured"
    elif _is_micro(rows):
        pos["method"], evidence, dist_q["tier"] = "lens-model", "derived", "inferred"
    else:
        pos["method"], evidence, dist_q["tier"] = "assumed", "illustrative", "illustrative"
    rad_q = quantity(row, "st_rad", tier="catalogue", unit="Rsun", nonneg=True, limit="string")
    props: dict[str, dict] = {k: q for k, col, u, t, iv, nn in (
        ("teff", "st_teff", "K", "catalogue", True, True), ("mass", "st_mass", "Msun", "catalogue", True, True),
        ("vmag", "sy_vmag", "mag", "measured", False, False), ("gmag", "sy_gaiamag", "mag", "measured", False, False))
        if (q := quantity(row, col, tier=t, unit=u, intervals=iv, nonneg=nn, limit="string")) is not None}
    for k, v in (("spectral_type", (row.get("st_spectype") or "").strip()), ("n_planets", int(np_) if (np_ := _d(row.get("sy_pnum"))) is not None else None)):
        if v is not None and v != "":
            props[k] = objects.quantity(v, _src_of(row, "st_spectype") if k == "spectral_type" else SRC, "catalogue")
    desigs = list(dict.fromkeys(d for d in ((row.get("hd_name") or "").strip(), _first(rows, "hip_name"), _first(rows, "tic_id"), f"Gaia DR3 {host['dr3']}" if host["dr3"] else "") if d))
    vmag = _val(row, "sy_vmag")
    return objects.record(id=host["id"], kind="star", name=row["hostname"].strip(), designations=desigs, position=pos,
                          size={"radius": rad_q, "angular": None} if rad_q else None, props=props, provenance=prov,
                          evidence=evidence, render={"mag": _num(vmag)} if vmag is not None else {}) | {"same_as": list(host["same_as"])}

def build_records(rows: list[dict], dr2_rows: list[dict], pos_rows: list[dict], snapshot_date: str) -> tuple[list[dict], dict]:
    prov = provenance(snapshot_date)
    CLAMPED.clear()
    groups = group_hosts(rows)
    hosts = resolve_hosts(groups, dr2_rows, pos_rows)
    excluded, planets, kept_hosts = Counter(), [], {}
    for host, hrows in groups.items():
        hid = hosts[host]["id"]
        for row in hrows:
            if why := exclusion_reason(row):
                excluded[why] += 1
                continue
            mstar = _val(row, "st_mass")
            planets.append(planet_record(row, hid, float(mstar) if mstar is not None and mstar > 0 else None, prov))
            kept_hosts.setdefault(hid, host)
    hid_counts = Counter(h["id"] for h in hosts.values())
    stars = [_star_record(groups[host], hosts[host], prov) for _, host in sorted(kept_hosts.items())]
    merged = sum(hid_counts[hid] - 1 for hid in kept_hosts)
    ladder, steps, n_hosts = Counter(h["step"] for h in hosts.values()), ("dr3", "dr2-crossmatch", "hip", "positional", "neahost"), len(hosts)
    n_gaia = sum(ladder.get(s, 0) for s in ("dr3", "dr2-crossmatch", "positional"))
    host_rows = [g[0] for g in groups.values()]
    lim_counts = {}
    for col in LIMIT_COLUMNS:
        fs = [_lim(r, col[:-3]) for r in (rows if col.startswith("pl_") else host_rows)]
        u, lo = sum(f > 0 for f in fs), sum(f < 0 for f in fs)
        if u or lo:
            lim_counts[col] = {"upper": u, "lower": lo}
    return planets + stars, {
        "rows_read": len(rows), "planets_written": len(planets), "stars_written": len(stars), "records_written": len(planets) + len(stars),
        "excluded": dict(sorted(excluded.items())), "hosts": n_hosts, "host_ladder": {s: ladder.get(s, 0) for s in steps},
        "host_ladder_rate": {s: round(ladder.get(s, 0) / n_hosts, 4) if n_hosts else 0.0 for s in steps},
        "hosts_with_gaia_dr3_id": n_gaia, "gaia_rate": round(n_gaia / n_hosts, 4) if n_hosts else 0.0,
        "dr2_only_hosts": sum(1 for r in groups.values() if not _strip_id(_first(r, "gaia_dr3_id"), "Gaia DR3") and _strip_id(_first(r, "gaia_dr2_id"), "Gaia DR2")),
        "positional_candidates": sum(1 for h, r in groups.items() if hosts[h]["step"] in ("positional", "neahost") and not _is_micro(r) and _d(r[0].get("ra")) is not None and _d(r[0].get("dec")) is not None),
        "microlensing_hosts_without_gaia_or_hip_id": sum(1 for h, r in groups.items() if hosts[h]["step"] == "neahost" and _is_micro(r)),
        "host_ids_shared_by_two_hostnames": merged, "limit_flags": lim_counts,
        "lower_bounds_clamped_to_zero": {"total": sum(CLAMPED.values()), "by_column": dict(sorted(CLAMPED.items()))},
        "mass_provenance": bc.by_counter(rows, lambda r: (r.get("pl_bmassprov") or "").strip() or "(none)"),
    }

def load_sources(directory: Path) -> dict:
    meta = json.loads((directory / "SOURCE.json").read_text(encoding="utf-8"))
    files = {f["role"]: f for f in meta["files"]}
    return {"meta": meta, "files": files, **{role: read_csv_bytes(bc.read_verified_gz(directory / f["file"], f["sha256"], msg=f"{f['file']}: sha256 differs from SOURCE.json")) for role, f in files.items()}}

def license_text(which: str) -> str:
    folder, covered = (
        ("backend/data/sources/nea-exoplanets/",
         "- `pscomppars-*.csv.gz`: the NASA Exoplanet Archive `pscomppars` table as downloaded;\n"
         "- `gaia-dr2-dr3.csv.gz` and `gaia-positional.csv.gz`: ESA Gaia DR3 values (and the DR2 to DR3 neighbourhood table) fetched from the Gaia TAP service;\n"
         "- `SOURCE.json`, the list of those inputs with their hashes, URLs and retrieval dates;\n- this file.")
        if which == "sources" else
        ("frontend/data/objects/nea-exoplanets/", "- `manifest.json`;\n- `tiles/*.json`, the exoplanet and host-star records;\n- this file."))
    return f"""# Licence and credits: nea-exoplanets data

Applies to **every file in `{folder}`**:

{covered}

## Which values are which

- The planet and star parameters from the NASA Exoplanet Archive come from the archive's `pscomppars` table. It
  asks that research using it carries this acknowledgement: {ACKNOWLEDGEMENT}
- The **Gaia DR3 values** (host-star positions, parallaxes and distances, G magnitudes and the identifiers matched
  to them) are ESA Gaia data, distributed under the **{bc.GAIA_LICENCE_NAME}** licence ({bc.GAIA_LICENCE_URL}).
  Credit: ESA/Gaia/DPAC. ESA's terms ask for authorisation (data.licences@esa.int) before commercial use.
  {GAIA_CITATION}. Each record's provenance says which of its values come from Gaia.

Each value keeps the terms of its source. Merging the two sources in one file does not relicense either of them.

## Code

The code that builds these files (`backend/scripts/build_objects_nea.py`) and the rest of the repository are
under the MIT licence (see the repository `LICENSE`).
"""

def build_from(rows: list[dict], dr2_rows: list[dict], pos_rows: list[dict], prov_full: dict, snapshot_date: str, out_dir: Path) -> dict:
    records, report = build_records(rows, dr2_rows, pos_rows, snapshot_date)
    m = objects_static.write_dataset(records, out_dir, dataset=DATASET, kinds=["exoplanet", "star"], provenance=prov_full,
                                     build={"script": SCRIPT, "script_version": SCRIPT_VERSION, "report": report}, band_deg=10, precedence=50,
                                     src_table=True, record_defaults={"provenance": provenance(snapshot_date)}, compact=True)
    (Path(out_dir) / "LICENSE.md").write_text(license_text("dataset"), encoding="utf-8")
    return m

def build(out_dir: Path, sources: Path = SOURCES, local: Path | None = None) -> dict:
    src = load_sources(sources)
    nea = src["files"]["pscomppars"]
    side = [{k: f[k] for k in ("file", "sha256", "retrieved", "query_url", "rows", "citation")} for role, f in sorted(src["files"].items()) if role != "pscomppars"]
    prov_full = {"catalogue": CATALOGUE, "version": f"snapshot {nea['retrieved']}", "citation": CITATION, "url": "https://exoplanetarchive.ipac.caltech.edu/",
                 "acknowledgement": ACKNOWLEDGEMENT, "query_url": nea["query_url"], "retrieved": nea["retrieved"], "source_sha256": nea["sha256"],
                 "side_inputs": side, "credit": f"NASA Exoplanet Archive; Gaia DR3 values: {bc.GAIA_CREDIT}",
                 "licence_name": f"{bc.GAIA_LICENCE_NAME} (Gaia DR3 values)", "licence": bc.GAIA_LICENCE_URL}
    if local is None:
        rows, date = src["pscomppars"], nea["retrieved"]
    else:
        data = local.read_bytes()
        rows, digest = read_csv_bytes(data), sha256(data)
        date = f"local {digest[:12]}"
        prov_full |= {"version": f"local file {local.name}", "retrieved": None, "query_url": None, "source_sha256": digest}
    return build_from(rows, src["dr2_dr3"], src["positional"], prov_full, date, out_dir)

def _gaia_tap(adql: str, first_column: str) -> tuple[bytes, str]:
    raw, _, base = bc.gaia_tap_post(adql, GAIA_TAPS, first_column=first_column, timeout=300.0)
    return raw, f"{base}?REQUEST=doQuery&LANG=ADQL&FORMAT=csv&QUERY={quote(adql)}"

def refresh(directory: Path) -> None:
    today = bc.today_utc()
    directory.mkdir(parents=True, exist_ok=True)
    for old in directory.glob("*"):
        old.unlink()
    nea_url = f"{NEA_TAP}?query={quote(ADQL, safe=',')}&format=csv"
    raw = bc.http_get(nea_url, timeout=300.0, exit_on_fail=True).replace(b"\r\n", b"\n")
    rows = read_csv_bytes(raw)
    if not rows or set(COLUMNS) - set(rows[0]):
        raise SystemExit("the archive answered without the expected columns")
    files = []
    def add(role: str, name: str, data: bytes, query_url: str, citation: str, licence: str, n_rows: int) -> None:
        write_gz(directory / name, data)
        files.append({"role": role, "file": name, "sha256": sha256(data), "retrieved": today, "query_url": query_url, "rows": n_rows, "citation": citation, "licence": licence})
    add("pscomppars", f"pscomppars-{today}.csv.gz", raw, nea_url, CITATION, ACKNOWLEDGEMENT, len(rows))
    groups = group_hosts(rows)
    raw_dr2, url = _gaia_tap("SELECT dr2_source_id, dr3_source_id, angular_distance, magnitude_difference FROM gaiadr3.dr2_neighbourhood WHERE dr2_source_id IN (" + ", ".join(dr2_candidates(groups)) + ")", "dr2_source_id")
    dr2_rows = read_csv_bytes(raw_dr2)
    add("dr2_dr3", "gaia-dr2-dr3.csv.gz", bc.canonical_csv(dr2_rows, DR2_COLS, lambda r: (int(r["dr2_source_id"]), float(r["angular_distance"]), int(r["dr3_source_id"]))), url, DR2_NEIGHBOUR_CITATION, GAIA_LICENCE, len(dr2_rows))
    cands, radius = positional_candidates(groups, dr2_rows), POS_QUERY_ARCSEC / 3600.0
    if cands:
        where = " OR ".join(f"1=CONTAINS(POINT('ICRS', ra, dec), CIRCLE('ICRS', {ra:.7f}, {dec:.7f}, {radius:.7f}))" for _, ra, dec in cands)
        raw_pos, url = _gaia_tap(f"SELECT source_id, ra, dec, pmra, pmdec, phot_g_mean_mag FROM gaiadr3.gaia_source WHERE {where}", "source_id")
        pos_rows = read_csv_bytes(raw_pos)
        data, n_pos = bc.canonical_csv(pos_rows, POS_COLS, lambda r: int(r["source_id"])), len(pos_rows)
    else:
        data, url, n_pos = (",".join(POS_COLS) + "\n").encode(), "(no candidates)", 0
    add("positional", "gaia-positional.csv.gz", data, url, GAIA_CITATION, GAIA_LICENCE, n_pos)
    bc.write_source_json(directory, {"dataset": DATASET, "note": "Pinned inputs of backend/scripts/build_objects_nea.py. Regenerate with --refresh. `sha256` is of the uncompressed bytes.", "files": files})

def main() -> int:
    a = bc.dataset_parser(__doc__, OUT, SOURCES, local=True, refresh=True).parse_args()
    if a.refresh:
        refresh(a.sources)
        print(f"snapshot written to {a.sources}")
    if a.check:
        return bc.check_dataset_dir(a.out, lambda tmp: build(tmp, a.sources, a.local), extra_diff=lambda: bc.check_source_license(a.sources, license_text("sources")))
    m = build(a.out, a.sources, a.local)
    (a.sources / "LICENSE.md").write_text(license_text("sources"), encoding="utf-8")
    r = m["build"]["report"]
    print(f"rows read {r['rows_read']}; wrote {r['planets_written']} planets + {r['stars_written']} stars in {len(m['tiles'])} tiles; excluded {r['excluded'] or 'none'}")
    print("host ladder: " + ", ".join(f"{k} {v} ({r['host_ladder_rate'][k]:.1%})" for k, v in r["host_ladder"].items()) + f"; Gaia DR3 id for {r['gaia_rate']:.1%} of {r['hosts']} hosts")
    print(f"wrote {m['count']} records to {a.out}")
    return 0

if __name__ == "__main__":
    sys.exit(main())
