"""Build the `galaxies` object dataset: OpenNGC galaxies merged with UNGC, CF4, McConnachie, clusters and Milky Way."""
from __future__ import annotations

import json, math, re, sys
from collections import Counter
from decimal import Decimal, ROUND_HALF_EVEN
from pathlib import Path
import numpy as np

_S = Path(__file__).resolve()
sys.path[:0] = [str(p) for p in (_S.parent, _S.parents[1]) if str(p) not in sys.path]
import _build_common as bc  # noqa: E402
import build_objects_bh as bhb  # noqa: E402
import build_objects_nebulae as neb  # noqa: E402
from spherex_app import objects, objects_static  # noqa: E402

ROOT, DATASET, SCRIPT, SCRIPT_VERSION = bc.ROOT, "galaxies", "backend/scripts/build_objects_galaxies.py", 2
OUT, SOURCES = ROOT / "frontend/data/objects" / DATASET, ROOT / "backend/data/sources" / DATASET
BH_FILE, SMBH_FILE = ROOT / "backend/data/sources/bh-curated/black_holes.json", ROOT / "backend/data/sources/smbh-curated/smbh.json"
OPENNGC_SHA, OPENNGC_TAG, OPENNGC_URL, VIZIER_MIRRORS, ONGC_ROLES = bc.OPENNGC_SHA, bc.OPENNGC_TAG, bc.OPENNGC_URL, bc.VIZIER_MIRRORS, bc.ONGC_ROLES
VERSION, SRC_ONGC = f"OpenNGC {OPENNGC_TAG} ({OPENNGC_SHA[:8]})", f"OpenNGC {OPENNGC_TAG}"
CATALOGUE = "OpenNGC + UNGC (J/AJ/145/101) + Cosmicflows-4 (J/ApJ/944/94) + McConnachie 2012 (J/AJ/144/4)"
SRC_UNGC, BUDGET_BYTES, MAX_DESIGNATIONS = "UNGC (Karachentsev et al. 2013, J/AJ/145/101)", 8_000_000, 8
OVERRIDES_FILE, NAMES_FILE, MW_FILE, LG_FILE, CLUSTERS_FILE = "ungc_ongc_overrides.json", "galaxy_names.json", "milky_way.json", "local_group_curated.json", "clusters.json"
CURATED_FILES = (OVERRIDES_FILE, NAMES_FILE, MW_FILE, LG_FILE, CLUSTERS_FILE)
INPUTS = {
    **{k: dict(v) for k, v in bc.ONGC_INPUTS.items()},
    "ungc": {"file": "ungc-catalog.tsv.gz", "vizier": "J/AJ/145/101", "table": "J/AJ/145/101/catalog", "local": "ungc-catalog.tsv", "columns": None, "sha256": "877b0d658b6e4c49bc53fdf650be668011010d6fa87dc490ec00aee7946eda9d", "rows": 869},
    "cf4-table2": {"file": "cf4-table2.tsv.gz", "vizier": "J/ApJ/944/94", "table": "J/ApJ/944/94/table2", "local": "cf4-table2.tsv", "sha256": "85e4fe3a2f5ea9045d0be32c4c6a2c0d1506b1dba191fc2ecf7cf596ff420149", "rows": 55877,
                   "columns": ("PGC", "Vcmb", "DM", "e_DM", "DMsnIa", "e_DMsnIa", "DMtf", "e_DMtf", "DMfp", "e_DMfp", "DMsbf", "e_DMsbf", "DMsnII", "e_DMsnII", "DMtrgb", "e_DMtrgb", "DMceph", "e_DMceph", "DMmas", "e_DMmas", "RAJ2000", "DEJ2000", "1PGC")},
    "cf4-groups": {"file": "cf4-groups.tsv.gz", "vizier": "J/ApJ/944/94", "table": "J/ApJ/944/94/groups", "local": "cf4-groups.tsv", "sha256": "424303e6f87d770886c73c80079e03b89dc0d0a0665eae083a51ce69fc21c0bc", "rows": 38053,
                   "columns": ("1PGC", "Ngal", "DMzp", "e_DMzp", "Vh", "V3k", "RAJ2000", "DEJ2000")},
    "mcconnachie": {"file": "mcconnachie2012.tsv.gz", "vizier": "J/AJ/144/4", "table": "J/AJ/144/4/catalog", "local": "mcconnachie2012.tsv", "columns": None, "sha256": "730b90243de3389b49c1f6742db692150952bb8914267603ed71db081033a4ed", "rows": 102},
}
VIZIER_ROLES = ("ungc", "cf4-table2", "cf4-groups", "mcconnachie")
CITATIONS = {
    "ungc": "Karachentsev I. D., Makarov D. I., Kaisina E. I., 2013, AJ 145, 101: Updated Nearby Galaxy Catalog (arXiv:1303.5328), doi:10.26093/cds/vizier.51450101, VizieR J/AJ/145/101",
    "cf4": "Tully R. B., Courtois H. M., Sorce J. G., 2023, ApJ 944, 94: Cosmicflows-4 (arXiv:2209.11238), VizieR J/ApJ/944/94; Extragalactic Distance Database: Tully R. B. et al., 2009, AJ 138, 323",
    "mcconnachie": "McConnachie A. W., 2012, AJ 144, 4: The Observed Properties of Dwarf Galaxies in and around the Local Group (arXiv:1204.1562), VizieR J/AJ/144/4",
}
C_KMS, H0, Q0, SIGMA_V, V_MIN = 299792.458, 74.6, -0.595, 300.0, 1000.0
DIPOLE, DIPOLE_L, DIPOLE_B, NGP_RA, NGP_DEC, L_NCP = 369.82, 264.021, 48.253, 192.85948, 27.12825, 122.93192
GAL_TYPES = ("G", "GPair", "GTrpl", "GGroup")
TYPE_LABEL = {"G": "Galaxy", "GPair": "Galaxy pair", "GTrpl": "Galaxy triplet", "GGroup": "Group of galaxies"}
MEASURED = ("maser", "cepheid", "trgb", "sbf", "horizontal-branch", "rr-lyrae", "cmd", "eclipsing-binary", "resolved-stars")
METHOD_ORDER = ("maser", "cepheid", "trgb", "sbf", "horizontal-branch", "rr-lyrae", "cmd", "resolved-stars", "eclipsing-binary",
                "sn-ia", "tully-fisher", "fundamental-plane", "sn-ii", "supernova", "brightest-stars", "pnlf", "group-member", "redshift")
_METHOD_RANK = {m: i for i, m in enumerate(METHOD_ORDER)}
CF4_COLUMNS = (("DMmas", "maser"), ("DMceph", "cepheid"), ("DMtrgb", "trgb"), ("DMsbf", "sbf"), ("DMsnIa", "sn-ia"), ("DMtf", "tully-fisher"), ("DMfp", "fundamental-plane"), ("DMsnII", "sn-ii"))
UNGC_METHODS = {"TRGB": "trgb", "Cep": "cepheid", "SBF": "sbf", "HB": "horizontal-branch", "RR": "rr-lyrae", "CMD": "cmd", "SN": "supernova", "TF": "tully-fisher", "FP": "fundamental-plane", "BS": "brightest-stars", "PNLF": "pnlf", "mem": "group-member"}
UNGC_UNUSED, CAT_ORDER = ("h", "h'", "txt", "geom"), {"cf4": 0, "cf4group": 0, "mcc": 1, "ungc": 2, "curated": -1}
HF_SRC = "Hubble flow from the heliocentric velocity v_helio ({vsrc}, in props) moved to the CMB frame (v_cmb, in props) with the Planck 2018 solar dipole (369.82 km/s toward l 264.021, b 48.253); H0 = 74.6 km/s/Mpc (Cosmicflows-4 scale; Planck's 67.4 would place it about 11 % farther), q0 = -0.595, peculiar velocity 300 km/s (Cosmicflows-4 Sec. 13); the interval is the velocity uncertainty only (no H0 term)"
OWN_LABEL, SIZE_BUCKETS = {"tully-fisher": "Tully–Fisher", "fundamental-plane": "fundamental-plane"}, ("pairs (2)", "3-4", "5-9", "10+", "rich clusters")
_PGC_RE = re.compile(r"(?:^|,)\s*PGC\s*0*(\d+)\s*(?:,|$)")
_ID_MATCHES = ((re.compile(r"UGC \d+"), lambda s: "UGC " + str(int(s.split()[1]))), (re.compile(r"PGC \d+"), lambda s: "PGC " + str(int(s.split()[1]))), (re.compile(r"ESO \d+-\d+"), lambda s: s))
CuratedError, D, num, vizier_url = bc.CuratedError, bc.D, bc.num, bc.vizier_url

_sex = lambda s, hours: bc.sexagesimal(s.strip().replace(" ", ":"), hours=hours)  # noqa: E731
provenance = lambda: bc.make_provenance(DATASET, CATALOGUE, VERSION)  # noqa: E731
canonical = lambda role, raw: raw if role in ONGC_ROLES else bc.strip_comments(raw)  # noqa: E731
parse_role = lambda role, data: bc.parse_ongc(data) if role in ONGC_ROLES else bc.parse_vizier(data)  # noqa: E731
verify_download = lambda role, raw: bc.verify_pinned(role, raw, INPUTS, ONGC_ROLES)[0]  # noqa: E731
frac_of_sigma_mu = lambda s: 0.4605 * s  # noqa: E731
norm_key = lambda s: re.sub(r"(?<!\d)0+(?=\d)", "", re.sub(r"[\s\-\(\)\.,_']", "", s.upper().replace("ANDROMEDA", "AND").replace("SAGITTARIUS", "SAG").replace("MESSIER", "M")))  # noqa: E731

def angsep_arcmin(ra0: float, dec0: float, ras: np.ndarray, decs: np.ndarray) -> np.ndarray:
    r0, d0, r1, d1 = map(np.radians, (ra0, dec0, ras, decs))
    return np.degrees(2 * np.arcsin(np.minimum(1.0, np.sqrt(np.sin((d1 - d0) / 2) ** 2 + np.cos(d0) * np.cos(d1) * np.sin((r1 - r0) / 2) ** 2)))) * 60.0

def read_galaxies(ongc_rows: list[dict]) -> tuple[list[dict], dict]:
    kept, report = bc.read_ongc_subset(ongc_rows, GAL_TYPES, extra_fn=lambda it, r: it.__setitem__("pgc", int(m.group(1)) if (m := _PGC_RE.search(r["Identifiers"])) else None),
                                       count_key="galaxy_rows", no_pos_key="galaxies_without_position")
    report["galaxies_with_pgc"] = sum(1 for k in kept if k["pgc"] is not None)
    return kept, report

def read_ungc(rows: list[dict]) -> list[dict]:
    out, seen = [], set()
    for r in rows:
        if (name := r["Name"].strip()) in seen:
            raise SystemExit(f"UNGC: duplicate name {name!r}")
        seen.add(name)
        a26, ba = bc.dec_or_none(r["a26"]), bc.dec_or_none(r["b/a"])
        out.append({"name": name, "ra": _sex(r["RAJ2000"], True), "dec": _sex(r["DEJ2000"], False), "maj": a26,
                    "min": None if a26 is None or ba is None else (a26 * ba).quantize(D("0.01"), rounding=ROUND_HALF_EVEN),
                    "bmag": bc.dec_or_none(r["Bmag"]), "tt": r["TT"].strip(), "hrv": bc.dec_or_none(r["HRV"]),
                    "dist": bc.dec_or_none(r["Dist"]), "fdist": r["f_Dist"].strip(), "row": r})
    return out

def read_overrides(data: list) -> dict[str, dict]:
    out = {}
    for e in data:
        if not isinstance(e, dict) or not isinstance(e.get("ungc"), str) or "ongc" not in e or not str(e.get("reason", "")).strip():
            raise CuratedError(f"bad override entry (needs ungc, ongc and a reason): {e!r}")
        out[e["ungc"]] = e
    return out

def merge_ungc(gals: list[dict], ungc: list[dict], overrides: dict[str, dict]) -> tuple[dict[str, dict], dict]:
    by_name = {g["name"]: g for g in gals}
    by_m = {"MESSIER" + m.split()[1].zfill(3): g for g in gals if (m := bc.messier(g["row"]))}
    by_dup = {d: g for g in gals for d in g["dups"]}
    pairs, claimed = {}, {}
    def claim(u: dict, name: str | None, rule: str, **extra) -> None:
        sep = None
        if name in by_name:
            sep, claimed[name] = round(objects.angsep_deg(u["ra"], u["dec"], by_name[name]["ra"], by_name[name]["dec"]) * 60.0, 2), u["name"]
        pairs[u["name"]] = {"ungc": u["name"], "ongc": name, "rule": rule, "sep_arcmin": sep, **extra}
    ungc_names = {u["name"] for u in ungc}
    for k, e in overrides.items():
        if k not in ungc_names:
            raise CuratedError(f"override for {k!r}: no such UNGC row")
        if e["ongc"] is not None and e["ongc"] != objects.MILKY_WAY_ID and e["ongc"] not in by_name:
            raise CuratedError(f"override {e['ungc']}: {e['ongc']} is not a kept OpenNGC galaxy")
    for u in ungc:
        if (e := overrides.get(u["name"])) is None:
            g, rule = (by_name.get(u["name"]) or by_m.get(u["name"]), "identifier") if (by_name.get(u["name"]) or by_m.get(u["name"])) else (by_dup.get(u["name"]), "identifier (Dup)")
            if g is not None and g["name"] not in claimed:
                claim(u, g["name"], rule)
    for u in ungc:
        if (e := overrides.get(u["name"])) is not None:
            if e["ongc"] in claimed:
                raise CuratedError(f"override {u['name']}: {e['ongc']} is already claimed by {claimed[e['ongc']]}")
            claim(u, e["ongc"], "override", reason=e["reason"])
    if free := [g for g in gals if g["name"] not in claimed]:
        fra, fdec, cands = np.array([g["ra"] for g in free]), np.array([g["dec"] for g in free]), []
        for u in ungc:
            if u["name"] in pairs or not len(ci := np.nonzero(np.abs(fdec - u["dec"]) <= 1.0)[0]):
                continue
            seps = angsep_arcmin(u["ra"], u["dec"], fra[ci], fdec[ci])
            for k in np.nonzero(seps <= 60.0)[0]:
                g, s = free[int(ci[k])], float(seps[k])
                maj = float(g["maj"]) if g["maj"] is not None else 0.0
                if s <= max(1.0, 0.25 * maj) and not (u["hrv"] is not None and (vn := bc.dec_or_none(g["row"]["RadVel"])) is not None and abs(u["hrv"] - vn) > 150):
                    cands.append((s / max(maj, 1.0), u["name"], g["name"], s))
        for score, un, gn, s in sorted(cands):
            if un not in pairs and gn not in claimed:
                pairs[un], claimed[gn] = {"ungc": un, "ongc": gn, "rule": "positional", "sep_arcmin": round(s, 2), "score": round(score, 4)}, un
    by_rule = Counter(p["rule"] for p in pairs.values())
    return pairs, {"by_rule": {k: by_rule.get(k, 0) for k in ("identifier", "identifier (Dup)", "override", "positional")}, "pairs": [pairs[k] for k in sorted(pairs)]}

def dist_from_modulus(mu: float, sigma: float | None, vcmb: float | None) -> tuple[float, float | None, float | None]:
    k = 1.0 / (1.0 + vcmb / C_KMS) if vcmb is not None else 1.0
    f = lambda m: 10.0 ** ((m + 5.0) / 5.0) * k  # noqa: E731
    return (f(mu), None, None) if sigma is None else (f(mu), f(mu - sigma), f(mu + sigma))

def candidate(cat: str, method: str, unit: str, d_pc: float, lo_pc: float | None, hi_pc: float | None, frac: float | None, src: str) -> dict:
    sc = 1e-6 if unit == "Mpc" else 1.0
    q = objects.quantity(num(d_pc * sc, 5), src, "measured" if method in MEASURED else "inferred", unit,
                         None if lo_pc is None else num(lo_pc * sc, 5), None if hi_pc is None else num(hi_pc * sc, 5))
    if q["tier"] == "measured" and method in objects.DERIVED_METHODS:
        raise AssertionError(method)
    return {"cat": cat, "method": method, "cls": 0 if method in MEASURED else 1, "frac": frac, "q": q, "pc": d_pc}

def cf4_candidates(row: dict) -> list[dict]:
    vcmb, out = bc.fnum(row["Vcmb"]), []
    for col, method in CF4_COLUMNS:
        if (mu := bc.fnum(row[col])) is not None:
            sigma = sg if (sg := bc.fnum(row["e_" + col])) is not None and sg > 0 else None
            d, lo, hi = dist_from_modulus(mu, sigma, vcmb)
            shown = f"{row[col]} ± {row['e_' + col]}" if sigma is not None else row[col]
            src = f"Cosmicflows-4 (Tully et al. 2023, ApJ 944, 94), table2 PGC {int(row['PGC'])}: {col} {shown}, converted from the Cosmicflows-4 modulus by Space Maps (comoving, divided by 1 + Vcmb/c)"
            out.append(candidate("cf4", method, "Mpc", d, lo, hi, None if sigma is None else frac_of_sigma_mu(sigma), src))
    return out

def ungc_candidate(u: dict) -> dict | None:
    if (method := UNGC_METHODS.get(u["fdist"])) is None or u["dist"] is None:
        return None
    src = f"{SRC_UNGC}: Dist {u['row']['Dist']} Mpc, {u['fdist']}; UNGC gives no per-galaxy error and rounds to 0.01 Mpc (its Sec. 2 quotes 5-10 % for the TRGB, Cepheid and SN distances)"
    return candidate("ungc", method, "Mpc", float(u["dist"]) * 1e6, None, None, None, src)

def mcc_candidate(r: dict) -> dict:
    mu, up, dn = float(r["(m-M)"]), float(r["E_(m-M)"]) if r["E_(m-M)"] else 0.0, float(r["e_(m-M)"]) if r["e_(m-M)"] else 0.0
    d, lo, hi = dist_from_modulus(mu, None, None)[0], (dist_from_modulus(mu - dn, None, None)[0] if dn else None), (dist_from_modulus(mu + up, None, None)[0] if up else None)
    err = f" +{r['E_(m-M)']} -{r['e_(m-M)']}" if (up or dn) else ""
    src = f"McConnachie 2012 (AJ 144, 4; J/AJ/144/4), {r['Name'].strip()}: (m-M) {r['(m-M)']}{err}, from resolved stellar populations (generally Cepheid, RR Lyrae or TRGB; also horizontal-branch level and main-sequence fitting); converted to a distance by Space Maps"
    return candidate("mcc", "resolved-stars", "pc", d, lo, hi, frac_of_sigma_mu((up + dn) / 2) if (up or dn) else None, src)

_rank_key = lambda c: (c["cls"], 0 if c["frac"] is not None else 1, c["frac"] or 0.0, CAT_ORDER[c["cat"]], _METHOD_RANK[c["method"]])  # noqa: E731

def _why_not(c: dict, chosen: dict) -> str:
    cm = chosen["method"]
    if c["cls"] > chosen["cls"]:
        return f"not used: a derived method; a measured {cm} distance exists"
    if c["frac"] is None and chosen["frac"] is not None:
        return f"not used: no published uncertainty, the {cm} distance has one"
    if c["frac"] is not None and chosen["frac"] is not None and c["frac"] > chosen["frac"]:
        return f"not used: larger uncertainty than the {cm} distance"
    return f"not used: ranked below the {cm} distance (catalogue order, then method order)"

choose = lambda cands: bc.choose_distance(cands, _rank_key, _why_not)  # noqa: E731

def mcc_rows(rows: list[dict]) -> tuple[list[dict], dict]:
    usable, skipped = [], Counter()
    for r in rows:
        why = ("neighbour (N) or other" if not ({t.strip() for t in r["n_Name"].split(",")} & {"G", "A", "L"})
               else "Milky Way row / no modulus" if r["Name"].strip() == "The Galaxy" or not r["(m-M)"]
               else "flagged modulus" if r["u_(m-M)"].strip() else None)
        (usable.append(r) if why is None else skipped.update([why]))
    return usable, dict(skipped)

def _match_mcc(rows: list[dict], recs: list[dict]) -> tuple[dict[str, dict], list[dict], list[str]]:
    keys: dict[str, list[dict]] = {}
    for rec in recs:
        for n in rec["_names"]:
            keys.setdefault(norm_key(n), []).append(rec)
    ra, dec, taken, pairs, todo = np.array([r["_ra"] for r in recs]), np.array([r["_dec"] for r in recs]), {}, [], []
    mk = lambda r, rec, rule, sep=None: {"mcconnachie": r["Name"].strip(), "record": rec["id"], "rule": rule, "sep_arcmin": round(objects.angsep_deg(_sex(r["RAJ2000"], True), _sex(r["DEJ2000"], False), rec["_ra"], rec["_dec"]) * 60.0 if sep is None else sep, 2)}  # noqa: E731
    for r in rows:
        if hit := next((rec for n in [r["Name"], *(x for x in r["OName"].split(",") if x.strip())] for rec in keys.get(norm_key(n), ()) if rec["id"] not in taken), None):
            taken[hit["id"]] = r
            pairs.append(mk(r, hit, "name"))
        else:
            todo.append(r)
    cands = [(float(seps[k]), r["Name"].strip(), int(sub[k]), r) for r in todo
             for rr, dd in ((_sex(r["RAJ2000"], True), _sex(r["DEJ2000"], False)),)
             if len(sub := np.nonzero(np.abs(dec - dd) <= 3.0 / 60.0)[0])
             for seps in (angsep_arcmin(rr, dd, ra[sub], dec[sub]),) for k in np.nonzero(seps <= 3.0)[0]]
    done = set()
    for s, name, i, r in sorted(cands, key=lambda x: x[:3]):
        if name not in done and recs[i]["id"] not in taken:
            done.add(name)
            taken[recs[i]["id"]] = r
            pairs.append(mk(r, recs[i], "position", s))
    return taken, sorted(pairs, key=lambda p: p["mcconnachie"]), sorted(r["Name"].strip() for r in todo if r["Name"].strip() not in done)

def _galactic_to_icrs(l: float, b: float) -> tuple[float, float]:
    lr, br, dg = map(math.radians, (l, b, NGP_DEC))
    dl = math.radians(L_NCP) - lr
    return ((NGP_RA + math.degrees(math.atan2(math.cos(br) * math.sin(dl), math.cos(dg) * math.sin(br) - math.sin(dg) * math.cos(br) * math.cos(dl)))) % 360.0,
            math.degrees(math.asin(math.sin(dg) * math.sin(br) + math.cos(dg) * math.cos(br) * math.cos(dl))))

APEX = _galactic_to_icrs(DIPOLE_L, DIPOLE_B)
_APEX_VEC = bc.unit_vec(*APEX)
v_cmb = lambda v_helio, ra, dec: v_helio + DIPOLE * sum(a * b for a, b in zip(bc.unit_vec(ra, dec), _APEX_VEC))  # noqa: E731
hubble_distance_mpc = lambda v: (v / H0) * (1.0 - (1.0 + Q0) * (v / C_KMS) / 2.0)  # noqa: E731

def hubble_quantity(v_helio: float, vc: float, vsrc: str) -> dict:
    d, f = hubble_distance_mpc(vc), SIGMA_V / vc
    return objects.quantity(num(d, 4), HF_SRC.format(vsrc=vsrc), "inferred", "Mpc", num(d * (1 - f), 4), num(d * (1 + f), 4))

def rms_radius_mpc(members: list[tuple[float, float]], centre: tuple[float, float], d_pc: float) -> float:
    pts = np.asarray(members, dtype=float)
    return math.sqrt(float(np.mean(np.radians(angsep_arcmin(centre[0], centre[1], pts[:, 0], pts[:, 1]) / 60.0) ** 2))) * d_pc * 1e-6

def members_mean(members: list[tuple[float, float]]) -> tuple[float, float]:
    pts = np.asarray(members, dtype=float)
    r, d = np.radians(pts[:, 0]), np.radians(pts[:, 1])
    cd = np.cos(d)
    v = np.array([np.mean(cd * np.cos(r)), np.mean(cd * np.sin(r)), np.mean(np.sin(d))])
    return bc.vec_to_radec(v / np.linalg.norm(v))

def _cluster_radius_q(c: dict, papers: dict) -> dict:
    r = c["radius_mpc"]
    tier, cite, head = r.get("tier", "catalogue"), papers[r["src"]]["cite"], r["where"].split(":")[0]
    src = f"{c['name']} radius {r['v']} Mpc as printed: {cite}, {head}" if tier == "catalogue" else f"{c['name']} r200 from {cite}, {head}, moved from h50 units to the Cosmicflows-4 scale (H0 = 74.6) by Space Maps"
    return objects.quantity(r["v"], src, tier, "Mpc")

cluster_member = lambda ci, ra, dec, vh: objects.angsep_deg(ra, dec, ci["centre"]["ra"], ci["centre"]["dec"]) <= ci["c"]["radius_deg"]["v"] and abs(vh - ci["vh"]) <= 3 * ci["c"]["sigma"]["v"]  # noqa: E731

def group_distance(grp: dict, radius_mpc: float | None = None) -> tuple[float, float, float]:
    d, lo, hi = dist_from_modulus(float(grp["DMzp"]), float(grp["e_DMzp"]), float(grp["V3k"]))
    if radius_mpc is None:
        return d, lo, hi
    err = math.hypot(max(d - lo, hi - d), radius_mpc * 1e6)
    return d, d - err, d + err

def group_candidate(grp: dict, members: list[dict], own_method: str, cluster: dict | None = None, cluster_papers: dict | None = None) -> dict:
    d0 = group_distance(grp)[0]
    if cluster is not None:
        radius, r_mpc = _cluster_radius_q(cluster, cluster_papers), cluster["radius_mpc"]["v"]
        src = f"Placed at the distance of the {cluster['name'].replace(' cluster', '')} cluster (Cosmicflows-4 group {int(grp['1PGC'])}: DMzp {grp['DMzp']} ± {grp['e_DMzp']}, converted by Space Maps), whose average is more precise than its own {OWN_LABEL[own_method]} distance; the interval adds the cluster radius {r_mpc} Mpc along the line of sight in quadrature"
    else:
        pts = [(float(m["RAJ2000"]), float(m["DEJ2000"])) for m in members]
        r_mpc = rms_radius_mpc(pts, members_mean(pts), d0)
        t = f"{r_mpc:.2g}"
        radius = objects.quantity(num(r_mpc, 4), f"rms projected distance of the {len(members)} Cosmicflows-4 members from their mean position, at the group distance (Space Maps)", "inferred", "Mpc")
        src = f"Placed at the distance of its group (Cosmicflows-4 group 1PGC {int(grp['1PGC'])}, {grp['Ngal']} galaxies: DMzp {grp['DMzp']} ± {grp['e_DMzp']}, converted by Space Maps), whose average is more precise than its own {OWN_LABEL[own_method]} distance; the interval adds the group radius {f'{float(t):.0f}' if 'e' in t else t} Mpc (rms projected distance of its Cosmicflows-4 members) along the line of sight in quadrature"
    d, lo, hi = group_distance(grp, r_mpc)
    q = objects.quantity(num(d * 1e-6, 5), src, "inferred", "Mpc", num(lo * 1e-6, 5), num(hi * 1e-6, 5))
    return {"cat": "cf4group", "method": "group-member", "cls": 1, "frac": math.hypot(frac_of_sigma_mu(float(grp["e_DMzp"])), r_mpc * 1e6 / d), "q": q, "pc": d, "radius": radius, "radius_mpc": r_mpc}

group_eligible = lambda cands: None if not cands or any(c["cat"] != "cf4" or c["method"] not in OWN_LABEL for c in cands) else choose(cands)[0]["method"]  # noqa: E731

def choose_with_group(cands: list[dict], gc: dict | None) -> tuple[dict | None, list[dict]]:
    if gc is None:
        return choose(cands)
    best, alts = choose(cands + [gc])
    return (gc, [dict(a, reason="not used: larger uncertainty than its group's distance") for a in alts]) if best is gc else choose(cands)

def check_curated(cur: dict, what: str) -> None:
    papers = cur.get("papers") or {}
    problems = [p for key in ("props", "no_edge", "type", "distances", "clusters") if key in cur for p in bc.check_paper_refs(cur[key], papers, key, skip_keys=("papers",))]
    if what == "clusters":
        problems += [f"{c.get('name')}: {k} is missing" for c in cur["clusters"] for k in ("sigma", "radius_deg", "radius_mpc") if k not in c]
    if problems:
        raise CuratedError(f"{what}: curated file refused:\n  " + "\n  ".join(problems))

def milky_way_record(mw: dict, bh: dict, prov: dict) -> dict:
    check_curated(mw, "milky_way.json")
    system = next((s for s in bh["systems"] if s["bh"]["id"] == mw.get("centre_from")), None)
    if system is None or system["bh"]["position"]["model"] != "fixed":
        raise CuratedError(f"milky_way.json: centre_from {mw.get('centre_from')!r} is not a fixed record in black_holes.json")
    pos, papers = system["bh"]["position"], mw["papers"]
    position = {"model": "fixed", "ra": bhb.rnd(bhb.sexagesimal_deg(pos["ra_hms"]["v"], True) % 360, 7), "dec": bhb.rnd(bhb.sexagesimal_deg(pos["dec_dms"]["v"], False), 7),
                "epoch": pos["epoch"], "method": pos["method"], "dist": bhb.quantity_from(bh["papers"], pos["dist"], unit="pc", scale=Decimal(1000) if pos["dist"]["unit"] == "kpc" else None)}
    props = {k: bhb.quantity_from(papers, q, tier=q["tier"]) for k, q in mw["props"].items()} | {"type": bhb.text_quantity(papers, mw["type"])}
    return objects.record(id=mw["id"], kind="galaxy", name=mw["name"], designations=mw["designations"], position=position,
                          size={"radius": None, "angular": None}, props=props, provenance=bc.make_provenance(DATASET, "Space Maps curated (Milky Way)", "1"),
                          evidence="measured", render={"style": "milky_way"})

def designations_for(g: dict | None, u: dict | None, name: str) -> list[str]:
    raw, seen, out = [], {name}, []
    if g is not None:
        row = g["row"]
        ids = [i.strip() for i in row["Identifiers"].split(",") if i.strip()]
        raw = [*([m] if (m := bc.messier(row)) else ()), bc.fmt_designation(g["name"]),
               *(bc.fmt_designation(col + (bc.pad_number(row[col]) or row[col])) for col in ("NGC", "IC") if row[col].strip()),
               *(bc.fmt_designation(d) for d in g["dups"]), *(fmt(i) for pat, fmt in _ID_MATCHES for i in ids if pat.fullmatch(i))]
    for x in raw:
        if (s := x.strip()) and s not in seen:
            seen.add(s)
            out.append(s)
    if u is not None and g is not None and bc.fmt_designation(u["name"]) not in seen and u["name"] != g["name"] and (s := u["name"].strip()) not in seen:
        seen.add(s)
        out.append(s)
    if g is not None:
        out += [s for c in g["row"]["Common names"].split(",") if (s := c.strip()) and s not in seen and not seen.add(s)]
    return out[:MAX_DESIGNATIONS]

def _upstream_group_positions(cf4_rows: list[dict], cf4_ra: np.ndarray, cf4_dec: np.ndarray, groups: dict[int, dict]) -> dict:
    uniq, inv = np.unique(np.fromiter((int(r["1PGC"]) for r in cf4_rows), np.int64, len(cf4_rows)), return_inverse=True)
    r, d = np.radians(cf4_ra), np.radians(cf4_dec)
    cd = np.cos(d)
    sx, sy, sz = np.bincount(inv, weights=cd * np.cos(r)), np.bincount(inv, weights=cd * np.sin(r)), np.bincount(inv, weights=np.sin(d))
    mra, mdec = np.degrees(np.arctan2(sy, sx)) % 360.0, np.degrees(np.arcsin(np.clip(sz / np.sqrt(sx * sx + sy * sy + sz * sz), -1.0, 1.0)))
    present = [(i, int(gid), groups[int(gid)]) for i, gid in enumerate(uniq) if int(gid) in groups]
    idx = np.fromiter((p[0] for p in present), np.int64, len(present))
    seps = angsep_arcmin(mra[idx], mdec[idx], np.fromiter((float(p[2]["RAJ2000"]) for p in present), float, len(present)), np.fromiter((float(p[2]["DEJ2000"]) for p in present), float, len(present))) / 60.0
    far = sorted(((float(seps[k]), present[k][1]) for k in np.nonzero(seps > 1.0)[0]), reverse=True)
    return {"note": "the VizieR groups table's RAJ2000/DEJ2000 is not used (the group centre is the mean of its CF4 table2 members); it lies more than 1 degree from that mean for the groups counted here",
            "groups_compared": len(present), "more_than_1_deg_from_members_mean": len(far), "more_than_10_deg": sum(1 for x, _ in far if x > 10.0),
            "examples": [{"group": g, "separation_deg": round(x, 1)} for x, g in far[:5]]}

def _galaxy_record(it: dict, names: dict) -> dict:
    g, u, rid, ch = it["g"], it["u"], it["id"], it["chosen"]
    name = names.get(rid) or (bc.ongc_display_name(g["row"], g["name"]) if g is not None else (bc.fmt_designation(u["name"]) if re.fullmatch(r"(NGC|IC)\d+.*", u["name"]) else u["name"]))
    maj, mino, pa, ang_src = (g["maj"], g["min"], g["pa"], SRC_ONGC) if g is not None and (g["maj"] is not None or u is None or u["maj"] is None) else (u["maj"], u["min"], None, SRC_UNGC)
    mk = lambda x, unit: None if x is None else objects.quantity(num(x, 8), ang_src, "catalogue", unit)  # noqa: E731
    ang = None if maj is None else {"major": mk(maj, "arcmin"), "minor": mk(mino, "arcmin"), "pa": mk(pa, "deg")}
    dist, method = (ch["q"], ch["method"]) if ch is not None else (None, None)
    pos = {"model": "fixed", "ra": num(it["ra"], 12), "dec": num(it["dec"], 12), "epoch": 2000.0, "tier": "catalogue", "dist": dist} | ({"method": method} if method else {})
    radius = objects.quantity(num(dist["v"] * (1e6 if dist["unit"] == "Mpc" else 1.0) * math.tan(math.radians(float(maj) / 120.0)), 5), "half the catalogue major axis at the adopted distance", "inferred", "pc") if dist and ang else None
    props: dict[str, dict] = {}
    if g is not None:
        row = g["row"]
        props["type"] = objects.quantity(TYPE_LABEL[g["type"]], f"{SRC_ONGC} ({g['type']})", "catalogue")
        if row["Hubble"].strip():
            props["hubble"] = objects.quantity(row["Hubble"].strip(), SRC_ONGC, "catalogue")
        for key, col, unit in (("mag_b", "B-Mag", "mag"), ("mag_v", "V-Mag", "mag"), ("surface_brightness", "SurfBr", "mag/arcsec2"), ("v_helio", "RadVel", "km/s"), ("redshift", "Redshift", None)):
            if (v := bc.dec_or_none(row[col])) is not None:
                props[key] = objects.quantity(num(v, 8), SRC_ONGC, "catalogue", unit)
    else:
        props["type"] = objects.quantity("Galaxy", SRC_UNGC, "catalogue")
    if u is not None:
        for k, v, unit in (("hubble", f"T = {u['tt']}" if u["tt"] else None, None), ("mag_b", None if u["bmag"] is None else num(u["bmag"], 8), "mag"), ("v_helio", None if u["hrv"] is None else num(u["hrv"], 8), "km/s")):
            if k not in props and v is not None:
                props[k] = objects.quantity(v, SRC_UNGC, "catalogue", unit)
    if ch is not None and ch["method"] == "redshift":
        props["v_cmb"] = objects.quantity(num(it["vcmb"], 5), "v_helio + Planck 2018 solar dipole (369.82 km/s toward l 264.021, b 48.253)", "inferred", "km/s")
    if it.get("group_radius") is not None:
        props["group_radius"] = it["group_radius"]
    render = {"mag": props[k]["v"]} if (k := next((k for k in ("mag_b", "mag_v") if k in props), None)) else {}
    return objects.record(id=rid, kind="galaxy", name=name, designations=designations_for(g, u, name), position=pos,
                          size=None if radius is None and ang is None else {"radius": radius, "angular": ang}, props=props, provenance=provenance(),
                          evidence="measured" if dist is None or dist["tier"] == "measured" else "derived", render=render) | ({"alt_distances": it["alts"]} if it.get("alts") else {})

def build_records(inputs: dict, cur: dict) -> tuple[list[dict], dict, list[str]]:
    gals, report = read_galaxies(inputs["ongc"])
    ungc = read_ungc(inputs["ungc"])
    pairs, mrep = merge_ungc(gals, ungc, read_overrides(cur["overrides"]))
    gal_names = {g["name"] for g in gals}
    by_ungc_of = {pairs[u["name"]]["ongc"]: u for u in ungc if u["name"] in pairs and pairs[u["name"]]["ongc"] in gal_names}
    ungc_only = [u for u in ungc if u["name"] not in pairs] + [u for u in ungc if u["name"] in pairs and pairs[u["name"]]["ongc"] is None]
    report.update(ungc_rows=len(ungc), ungc_merges=mrep["by_rule"], ungc_merged_pairs=mrep["pairs"], ungc_only=len(ungc_only),
                  ungc_milky_way_row_dropped=any(p["ongc"] == objects.MILKY_WAY_ID for p in pairs.values()))

    cf4_rows = inputs["cf4"]
    cf4, groups = {int(r["PGC"]): r for r in cf4_rows}, {int(r["1PGC"]): r for r in inputs["groups"]}
    cf4_ra, cf4_dec = np.fromiter((float(r["RAJ2000"]) for r in cf4_rows), float, len(cf4_rows)), np.fromiter((float(r["DEJ2000"]) for r in cf4_rows), float, len(cf4_rows))
    cf4_by_group: dict[int, list[dict]] = {}
    for r in cf4_rows:
        cf4_by_group.setdefault(int(r["1PGC"]), []).append(r)
    cf4_pgc_join, cf4_pos_pairs, cf4_pos_conflicts, items = Counter(), [], [], []
    for g in gals:
        c = cf4.get(g["pgc"]) if g["pgc"] else None
        items.append({"g": g, "u": by_ungc_of.get(g["name"]), "id": f"ongc:{g['name']}", "ra": g["ra"], "dec": g["dec"], "cf4": c})
        if c is not None or g["pgc"] is not None:
            cf4_pgc_join["joined" if c is not None else "pgc_not_in_cf4"] += 1
    for u in ungc_only:
        row = None
        if len(sub := np.nonzero(np.abs(cf4_dec - u["dec"]) <= 0.5 / 60.0)[0]):
            seps = angsep_arcmin(u["ra"], u["dec"], cf4_ra[sub], cf4_dec[sub])
            if len(hit := np.nonzero(seps <= 0.5)[0]) == 1:
                row = cf4_rows[int(sub[hit[0]])]
                cf4_pos_pairs.append({"ungc": u["name"], "pgc": int(row["PGC"]), "sep_arcmin": round(float(seps[hit[0]]), 3)})
            elif len(hit) > 1:
                cf4_pos_conflicts.append({"ungc": u["name"], "pgcs": [int(cf4_rows[int(sub[i])]["PGC"]) for i in hit]})
        items.append({"g": None, "u": u, "id": f"ungc:{u['name']}", "ra": u["ra"], "dec": u["dec"], "cf4": row})
    report["cf4"] = {"rows": len(cf4_rows), "groups_rows": len(groups), "openngc_with_pgc": report["galaxies_with_pgc"],
                     "joined_by_pgc": cf4_pgc_join["joined"], "pgc_not_in_cf4": cf4_pgc_join["pgc_not_in_cf4"],
                     "ungc_only_joined_by_position": len(cf4_pos_pairs), "positional_pairs": cf4_pos_pairs, "positional_conflicts_not_joined": cf4_pos_conflicts}

    mrows, mskipped = mcc_rows(inputs["mcconnachie"])
    id_prefix = ("UGC ", "PGC ", "ESO ", "MCG ", "DDO ")
    for it in items:
        g = it["g"]
        it["_names"] = ([g["name"], *g["dups"], *(c for c in g["row"]["Common names"].split(",") if c.strip()), *([m] if (m := bc.messier(g["row"])) else ()),
                         *(i for i in g["row"]["Identifiers"].split(",") if i.strip().startswith(id_prefix))] if g else []) + ([it["u"]["name"]] if it["u"] else [])
        it["_ra"], it["_dec"] = it["ra"], it["dec"]
    taken, mpairs, mleft = _match_mcc(mrows, items)
    report["mcconnachie"] = {"rows": len(inputs["mcconnachie"]), "usable": len(mrows), "skipped": mskipped, "matched": len(taken), "pairs": mpairs, "unmatched": mleft}

    by_id = {it["id"]: it for it in items}
    check_curated(cur["local_group"], "local_group_curated.json")
    curated = {}
    for e in cur["local_group"]["distances"]:
        if e["record"] not in by_id:
            raise CuratedError(f"local_group_curated.json: {e['record']} is not a record")
        d = e["dist"]
        sig = math.hypot(d["err_stat"], d["err_sys"])
        v, src = d["v"] * 1000.0, f"{bc.paper_src(cur['local_group']['papers'], d['src'], d['where'])}; statistical and systematic errors added in quadrature"
        curated[e["record"]] = {"cat": "curated", "method": e["method"], "cls": 0, "frac": sig / d["v"],
                                "q": objects.quantity(num(v, 6), src, "measured", "pc", num((d["v"] - sig) * 1000.0, 6), num((d["v"] + sig) * 1000.0, 6)), "pc": v}
    clusters = cur["clusters"]
    check_curated(clusters, "clusters.json")
    cl_info = []
    for c in clusters["clusters"]:
        if (centre := by_id.get(c["centre"])) is None or (grp := groups.get(c["cf4_group"])) is None:
            raise CuratedError(f"clusters.json: {c['name']}: centre or CF4 group missing")
        d_pc, lo_pc, hi_pc = group_distance(grp, c["radius_mpc"]["v"])
        src = f"Placed at the distance of the {c['name'].replace(' cluster', '')} cluster (Cosmicflows-4 group {c['cf4_group']}: DMzp {grp['DMzp']} ± {grp['e_DMzp']}, converted by Space Maps), because its velocity mostly reflects its motion inside the cluster: it lies within {c['radius_deg']['v']} deg of the cluster centre and within 3 sigma ({c['sigma']['v']} km/s) of the group's velocity {grp['Vh']} km/s; the interval adds the cluster radius {c['radius_mpc']['v']} Mpc along the line of sight in quadrature"
        cl_info.append({"c": c, "centre": centre, "vh": float(grp["Vh"]), "q": objects.quantity(num(d_pc * 1e-6, 5), src, "inferred", "Mpc", num(lo_pc * 1e-6, 5), num(hi_pc * 1e-6, 5)),
                        "members": [], "grp": grp, "radius": _cluster_radius_q(c, clusters["papers"])})
    cluster_of_group = {ci["c"]["cf4_group"]: ci for ci in cl_info}

    gstats = {"eligible": Counter(), "moved": Counter(), "kept_own": Counter(), "alone_or_no_group": 0, "moves": []}
    hf, dir_reasons, cl_dir_only = 0, Counter(), Counter()
    for it in items:
        cands = (cf4_candidates(it["cf4"]) if it["cf4"] is not None else []) + ([mcc_candidate(taken[it["id"]])] if it["id"] in taken else []) + ([c] if it["u"] is not None and (c := ungc_candidate(it["u"])) else [])
        if it["id"] in curated:
            it["chosen"], it["alts"] = curated[it["id"]], [{"method": c["method"], "dist": c["q"], "reason": "not used: the curated eclipsing-binary distance is used for the Magellanic Clouds"} for c in sorted(cands, key=_rank_key)[:objects.MAX_ALT_DISTANCES]]
        else:
            own_method, gc, bucket, grp = (group_eligible(cands) if it["cf4"] is not None else None), None, None, None
            if own_method is not None:
                if (grp := groups.get(int(it["cf4"]["1PGC"]))) is None or int(grp["Ngal"]) < 2:
                    gstats["alone_or_no_group"], grp = gstats["alone_or_no_group"] + 1, None
                else:
                    gid, ci, ng = int(grp["1PGC"]), cluster_of_group.get(int(grp["1PGC"])), int(grp["Ngal"])
                    gc = group_candidate(grp, cf4_by_group[gid], own_method, None if ci is None else ci["c"], clusters["papers"])
                    bucket = "rich clusters" if ci is not None else "pairs (2)" if ng == 2 else "3-4" if ng <= 4 else "5-9" if ng <= 9 else "10+"
                    gstats["eligible"][bucket] += 1
            it["chosen"], it["alts"] = choose_with_group(cands, gc)
            if gc is not None:
                if it["chosen"] is gc:
                    own = choose(cands)[0]
                    it["group_radius"] = gc["radius"]
                    gstats["moved"][bucket] += 1
                    gstats["moves"].append({"id": it["id"], "group": int(grp["1PGC"]), "ngal": int(grp["Ngal"]), "bucket": bucket, "own_method": own["method"],
                                            "own_mpc": round(own["pc"] * 1e-6, 4), "group_mpc": round(gc["pc"] * 1e-6, 4), "rel_change": round((gc["pc"] - own["pc"]) / own["pc"], 4)})
                else:
                    gstats["kept_own"][bucket] += 1
        g, u, it["vcmb"] = it["g"], it["u"], None
        v, vsrc = (rv, f"OpenNGC {OPENNGC_TAG} RadVel") if g is not None and (rv := bc.fnum(g["row"]["RadVel"])) is not None else ((float(u["hrv"]), "UNGC HRV") if u is not None and u["hrv"] is not None else (None, None))
        if it["chosen"] is None:
            if v is None:
                dir_reasons["no_velocity"] += 1
            else:
                it["vcmb"] = vc = v_cmb(v, it["ra"], it["dec"])
                member = next((ci for ci in cl_info if cluster_member(ci, it["ra"], it["dec"], v)), None)
                if vc < V_MIN:
                    dir_reasons["below_1000_km_s"] += 1
                    if member is not None:
                        cl_dir_only[member["c"]["name"]] += 1
                elif member is not None:
                    member["members"].append(it["id"])
                    it["group_radius"], it["chosen"] = member["radius"], {"cat": "cluster", "method": "group-member", "q": member["q"], "pc": member["q"]["v"] * 1e6}
                else:
                    it["chosen"], hf = {"cat": "hubble", "method": "redshift", "pc": 0.0, "q": hubble_quantity(v, vc, vsrc)}, hf + 1

    records = [_galaxy_record(it, cur["names"]["names"]) for it in items] + [milky_way_record(cur["mw"], cur["bh"], provenance())]
    if len(id_set := {r["id"] for r in records}) != len(records):
        raise CuratedError("duplicate record ids")
    hosts = sorted({b["host_galaxy"] for b in cur["smbh"]["black_holes"]})
    if missing_h := [h for h in hosts if h not in id_set]:
        raise CuratedError(f"smbh.json: host galaxy {missing_h[0]} is not a galaxy record")
    host_set, context, why = set(hosts), [], {}
    for r in records:
        if reasons := (["distance <= 3 Mpc"] if (d := r["position"].get("dist")) is not None and d["v"] * (1e6 if d["unit"] == "Mpc" else 1.0) <= 3.0e6 else []) + \
                      (["mag_b < 10"] if (mb := r["props"].get("mag_b")) is not None and mb["v"] < 10.0 else []) + \
                      (["SMBH host"] if r["id"] in host_set else []) + (["the Milky Way"] if r["id"] == objects.MILKY_WAY_ID else []):
            context.append(r["id"])
            why[r["id"]] = reasons
    moves = gstats["moves"]
    rel, kept = (np.array([m["rel_change"] for m in moves]) if moves else np.array([0.0])), sum(gstats["kept_own"].values()) + gstats["alone_or_no_group"]
    report.update({
        "direction_only": {"no_velocity": dir_reasons["no_velocity"], "below_1000_km_s": dir_reasons["below_1000_km_s"], "total": dir_reasons["no_velocity"] + dir_reasons["below_1000_km_s"]},
        "distances": {"by_method": bc.by_counter(records, lambda r: r["position"].get("method") or "direction-only"),
                      "by_evidence": bc.by_counter(records, lambda r: r["evidence"]), "by_source": bc.by_counter(items, lambda it: it["chosen"]["cat"] if it["chosen"] else "direction-only")},
        "hubble_flow": hf, "cluster_members_total": sum(len(ci["members"]) for ci in cl_info),
        "clusters": {ci["c"]["name"]: {"members": len(ci["members"]), "cf4_group": ci["c"]["cf4_group"], "distance_mpc": ci["q"]["v"], "ids": sorted(ci["members"]),
                                       "direction_only_in_window_below_1000_km_s": cl_dir_only.get(ci["c"]["name"], 0), "group_radius_mpc": ci["radius"]["v"], "group_radius_tier": ci["radius"]["tier"]} for ci in cl_info},
        "group_distances": {"tf_fp_only_galaxies": len(moves) + kept, "moved": len(moves), "kept_own_distance": kept,
                            "upstream_group_positions": _upstream_group_positions(cf4_rows, cf4_ra, cf4_dec, groups),
                            "kept_own_alone_or_no_group": gstats["alone_or_no_group"], "kept_own_group_lost": sum(gstats["kept_own"].values()),
                            "eligible_by_size": {k: gstats["eligible"].get(k, 0) for k in SIZE_BUCKETS}, "moved_by_size": {k: gstats["moved"].get(k, 0) for k in SIZE_BUCKETS},
                            "kept_own_by_size": {k: gstats["kept_own"].get(k, 0) for k in SIZE_BUCKETS}, "median_rel_change": round(float(np.median(rel)), 4),
                            "median_abs_change": round(float(np.median(np.abs(rel))), 4), "over_20_percent": int(np.sum(np.abs(rel) > 0.20)) if moves else 0,
                            "over_50_percent": int(np.sum(np.abs(rel) > 0.50)) if moves else 0, "moves_over_50_percent": sorted((m for m in moves if abs(m["rel_change"]) > 0.50), key=lambda m: m["id"])},
        "alt_distances_records": sum(1 for r in records if r.get("alt_distances")), "records_written": len(records),
        "by_type": bc.by_counter(records, lambda r: r["props"]["type"]["v"]), "milky_way": {"centre_from": cur["mw"]["centre_from"], "no_edge": cur["mw"]["no_edge"]},
        "context_set": {"count": len(context), "smbh_hosts": hosts, "members": {k: why[k] for k in sorted(why)}},
    })
    return records, report, context

def license_text(which: str) -> str:
    if which == "sources":
        folder = "backend/data/sources/galaxies/"
        covered = (
            f"- the gzipped input snapshots (`*.gz`): OpenNGC `NGC.csv` and `addendum.csv` exactly as published at commit `{OPENNGC_SHA}`, and the four VizieR tables (UNGC, Cosmicflows-4 `table2` and `groups`, McConnachie 2012) without their `#` header lines;\n"
            "- `SOURCE.json`, the list of those inputs with their hashes, URLs and retrieval dates;\n"
            f"- `{OVERRIDES_FILE}`, `{NAMES_FILE}`, `{MW_FILE}`, `{LG_FILE}` and `{CLUSTERS_FILE}`, hand-written curated files;\n- this file.")
        derived = f"The OpenNGC files are unmodified copies. The VizieR tables are unmodified copies too (the CF4 table keeps only the columns the build uses, including `1PGC`; the groups table's RAJ2000/DEJ2000 are kept only for the report's upstream note, never used for a value), redistributed with the citations below under VizieR's terms of use ({bc.VIZIER_TERMS}); CC BY-SA 4.0 does not relicense them."
    else:
        folder, covered = "frontend/data/objects/galaxies/", "- `manifest.json`;\n- `tiles/*.json`, the galaxy records;\n- this file."
        derived = "These files are derived from OpenNGC: its galaxies, coordinates, sizes, magnitudes, velocities, names and identifiers were merged with UNGC (by identifier, a committed override table and position), given distances, and converted to Space Maps' record format. The OpenNGC-derived values are licensed under the same CC BY-SA 4.0 licence; the exceptions are below."
    return f"""# Licence and credits: galaxies data

Applies to **every file in `{folder}`**:

{covered}

## Licence

{derived}

The OpenNGC data, and the data derived from it, are licensed under **{bc.LICENCE_NAME}**
({bc.LICENCE_URL}).

{bc.OPENNGC_CREDIT}

OpenNGC is at {OPENNGC_URL}, release {OPENNGC_TAG}, commit `{OPENNGC_SHA}`. Changes made here: the rows of the types
G, GPair, GTrpl and GGroup were selected, merged with UNGC, given distances and re-encoded as JSON records (see
`docs/object-framework.md`, section 18).

## Values with other terms

Nothing here is relicensed: each value keeps the terms of its source, named in its `src`.

- **Cosmicflows-4 / EDD-terms values.** Every distance whose `src` says "Cosmicflows-4" (the per-method moduli
  converted to comoving distances, and the CF4 group distances of the Virgo, Fornax, Coma and Perseus clusters) comes
  from Tully et al. 2023, which the Extragalactic Distance Database ({bc.EDD_TERMS}) distributes under its terms: use,
  analysis and sharing for research and education, provided EDD is cited; changed, converted or combined data must
  say so and must not be presented as EDD data. These values are converted by Space Maps (the `src` says so) and are
  not EDD data. They are **not** under CC BY-SA 4.0. Cite Tully et al. 2009, AJ 138, 323 alongside the paper.
- **UNGC and McConnachie values**, served by VizieR (CDS), keep VizieR's terms of use ({bc.VIZIER_TERMS}) with the
  citations below.
- **Hubble-flow distances and the cluster rule** are computed by Space Maps from OpenNGC (or UNGC) velocities and
  the Planck 2018 dipole; the cluster distances use the CF4 groups table, and the group radii (props.group_radius) are cited cluster radii or the
  rms projected distance of a CF4 group's members.
- **The Milky Way record** copies Sgr A*'s position and distance from the black-hole source file (GRAVITY
  Collaboration 2022; Reid & Brunthaler) and holds Bland-Hawthorn & Gerhard 2016 and Hipparcos values, each cited in
  its `src`.

There are no Gaia values in these files.

## OpenNGC acknowledgements

{bc.OPENNGC_ACKNOWLEDGEMENTS}

## Other catalogues

- {CITATIONS['ungc']}
- {CITATIONS['cf4']}
- {CITATIONS['mcconnachie']}

VizieR terms of use: {bc.VIZIER_TERMS}

## Code

The code that builds these files (`backend/scripts/build_objects_galaxies.py`) and the rest of the repository are
under the MIT licence (see the repository `LICENSE`). Only the data files listed above carry the terms named here.
"""

def build(out_dir: Path, sources: Path = SOURCES, local: Path | None = None, bh_file: Path = BH_FILE, smbh_file: Path = SMBH_FILE) -> dict:
    parsed, files, _ = bc.load_pinned_inputs(sources, local, INPUTS, ONGC_ROLES)
    cur, shas = {}, {}
    for key, path, label in (("overrides", sources / OVERRIDES_FILE, OVERRIDES_FILE), ("names", sources / NAMES_FILE, NAMES_FILE),
                             ("mw", sources / MW_FILE, MW_FILE), ("local_group", sources / LG_FILE, LG_FILE), ("clusters", sources / CLUSTERS_FILE, CLUSTERS_FILE),
                             ("bh", bh_file, f"{bh_file.parent.name}/{bh_file.name}"), ("smbh", smbh_file, f"{smbh_file.parent.name}/{smbh_file.name}")):
        b = path.read_bytes()
        cur[key], shas[label] = json.loads(b.decode("utf-8")), bc.sha256(b)
    records, report, context = build_records({"ongc": parsed["openngc"] + parsed["openngc-addendum"], "ungc": parsed["ungc"], "cf4": parsed["cf4-table2"], "groups": parsed["cf4-groups"], "mcconnachie": parsed["mcconnachie"]}, cur)
    snap_bytes = {f["file"]: (sources / f["file"]).stat().st_size for f in files.values() if local is None and (sources / f["file"]).is_file()}
    report.update(curated_sha256=shas, snapshot_bytes=dict(sorted(snap_bytes.items())), snapshot_bytes_total=sum(snap_bytes.values()))
    prov_full = {
        "catalogue": CATALOGUE, "version": VERSION, "openngc_commit": OPENNGC_SHA, "url": OPENNGC_URL,
        "credit": bc.OPENNGC_CREDIT + "; distances: Cosmicflows-4 (Tully et al. 2023), Extragalactic Distance Database",
        "licence_name": bc.LICENCE_NAME + " (OpenNGC data); Cosmicflows-4 distances under EDD terms", "licence": bc.LICENCE_URL,
        "citation": " | ".join(["OpenNGC (Mattia Verga), " + OPENNGC_URL, *CITATIONS.values(), "Tully R. B. et al., 2009, AJ 138, 323 (Extragalactic Distance Database)"]),
        "data_licence_note": f"OpenNGC-derived data: CC BY-SA 4.0. Cosmicflows-4 distances: EDD terms ({bc.EDD_TERMS}), research and education, cite EDD; values converted by Space Maps, not relicensed. UNGC and McConnachie tables via VizieR: {bc.VIZIER_TERMS}. No Gaia values.",
        "vizier_terms": bc.VIZIER_TERMS, "edd_terms": bc.EDD_TERMS,
        "inputs": [{k: f.get(k) for k in ("role", "file", "sha256", "rows", "url", "mirror", "retrieved")} for f in sorted(files.values(), key=lambda f: f["role"])],
    }
    manifest = objects_static.write_dataset(
        records, out_dir, dataset=DATASET, kinds=["galaxy"], provenance=prov_full, build={"script": SCRIPT, "script_version": SCRIPT_VERSION, "report": report},
        band_deg=10, precedence=50, src_table=True, record_defaults={"provenance": provenance(), "kind": "galaxy", "host": None, "parent": None}, sky_ids=context, compact=True)
    tile_bytes = {f"{t}.json": (out_dir / "tiles" / f"{t}.json").stat().st_size for t in sorted(manifest["tiles"])}
    report.update(tile_bytes=tile_bytes, tiles_bytes_total=sum(tile_bytes.values()), largest_tile=max(tile_bytes.items(), key=lambda kv: kv[1]))
    (out_dir / objects_static.MANIFEST).write_bytes(objects_static._dumps(manifest).encode("utf-8"))
    (out_dir / "LICENSE.md").write_text(license_text("dataset"), encoding="utf-8")
    if (size := report["tiles_bytes_total"] + (out_dir / objects_static.MANIFEST).stat().st_size) > BUDGET_BYTES:
        print(f"WARNING: dataset is {size} bytes, over the {BUDGET_BYTES} budget", file=sys.stderr)
    return manifest

def refresh(directory: Path, local: Path | None = None, only: tuple[str, ...] | None = None) -> None:
    import httpx
    get = lambda url: bc.http_get(url, timeout=httpx.Timeout(60.0, connect=15.0))  # noqa: E731
    src_fn = lambda files: {"dataset": DATASET, "note": "Pinned inputs of backend/scripts/build_objects_galaxies.py. Regenerate with --refresh. `sha256` is of the uncompressed committed bytes: OpenNGC exactly as published at the pinned commit; VizieR tables without their # comment lines and empty lines (the lines carry the request date). The hand-written files are committed, not downloaded; their sha256 is in manifest.build.report.",
                            "files": files + [{"role": f"curated:{f}", "file": f, "kind": "committed", "licence": "Space Maps curated; each number cites its paper"} for f in CURATED_FILES]}  # noqa: E731
    blobs = bc.refresh_pinned_inputs(directory, INPUTS, local=local, only=only, downloader=lambda r: bc.download_pinned(r, INPUTS, getter=get, ongc_roles=ONGC_ROLES, mirrors=VIZIER_MIRRORS),
                                     ongc_roles=ONGC_ROLES, extra_required=CURATED_FILES, cite_for=lambda r: CITATIONS["cf4" if r.startswith("cf4") else r], source_json_fn=src_fn, license_fn=license_text)
    print("pins:", {r: bc.sha256(d) for r, d in blobs.items() if r in VIZIER_ROLES})

def main() -> int:
    a = bc.dataset_parser(__doc__, OUT, SOURCES, local=True, refresh=True, only=True).parse_args()
    if a.refresh:
        refresh(a.sources, a.local, tuple(x.strip() for x in a.only.split(",")) if a.only else None)
        print(f"snapshots written to {a.sources}")
        a.local = None
    if a.check:
        return bc.check_dataset_dir(a.out, lambda tmp: build(tmp, a.sources, a.local), extra_diff=lambda: bc.check_source_license(a.sources, license_text("sources")))
    m = build(a.out, a.sources, a.local)
    r, c, mc, g = m["build"]["report"], m["build"]["report"]["cf4"], m["build"]["report"]["mcconnachie"], m["build"]["report"]["group_distances"]
    print(f"rows read {r['rows_read']}; kept {r['kept_by_type']}; excluded {r['excluded']}; Dup designations folded {r['dup_designations_folded']}\n"
          f"UNGC {r['ungc_rows']} rows: merges {r['ungc_merges']}, UNGC-only {r['ungc_only']}\n"
          + "".join(f"  {p['ungc']} -> {p['ongc']} ({p['rule']}, {p['sep_arcmin']}')\n" for p in r["ungc_merged_pairs"])
          + f"CF4: {c['joined_by_pgc']} by PGC ({c['pgc_not_in_cf4']} PGC not in CF4), {c['ungc_only_joined_by_position']} UNGC-only by position, {len(c['positional_conflicts_not_joined'])} conflicts\n"
          f"McConnachie: {mc['usable']} usable of {mc['rows']}, {mc['matched']} matched, unmatched {mc['unmatched']}\n"
          f"distances {r['distances']}; Hubble flow {r['hubble_flow']}; direction-only {r['direction_only']}\n"
          f"group distances (TF/FP-only {g['tf_fp_only_galaxies']}): moved {g['moved']} {g['moved_by_size']}; kept own {g['kept_own_distance']} (alone {g['kept_own_alone_or_no_group']}, own won {g['kept_own_group_lost']}); median change {g['median_rel_change']}, median |change| {g['median_abs_change']}, >20 % {g['over_20_percent']}, >50 % {g['over_50_percent']}\n"
          f"clusters {{{', '.join(f'{k}: {v['members']}' for k, v in r['clusters'].items())}}}\n"
          f"context set {r['context_set']['count']}; tiles {r['tiles_bytes_total']} bytes (largest {r['largest_tile']}); snapshots {r['snapshot_bytes_total']} bytes\nwrote {r['records_written']} records")
    return 0

if __name__ == "__main__":
    sys.exit(main())
