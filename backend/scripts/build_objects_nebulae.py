"""Build the `nebulae` object dataset: OpenNGC nebulae merged with Sharpless HII regions, with Gaia/stellar distances."""
from __future__ import annotations

import json, math, re, sys
from collections import Counter, defaultdict
from decimal import Decimal
from pathlib import Path

_S = Path(__file__).resolve()
sys.path[:0] = [str(p) for p in (_S.parent, _S.parents[1]) if str(p) not in sys.path]
import _build_common as bc  # noqa: E402
from spherex_app import objects, objects_static  # noqa: E402

ROOT, DATASET, SCRIPT, SCRIPT_VERSION = bc.ROOT, "nebulae", "backend/scripts/build_objects_nebulae.py", 2
OUT, SOURCES = ROOT / "frontend/data/objects" / DATASET, ROOT / "backend/data/sources" / DATASET
OVERRIDES_FILE, SHEN_OVERRIDES_FILE = "sh2_ongc_overrides.json", "shen_overrides.json"
OPENNGC_SHA, OPENNGC_TAG, OPENNGC_RAW, OPENNGC_URL = bc.OPENNGC_SHA, bc.OPENNGC_TAG, bc.OPENNGC_RAW, bc.OPENNGC_URL
VIZIER_MIRRORS, ONGC_ROLES, ONGC_COLUMNS, OPENNGC_ACKNOWLEDGEMENTS = bc.VIZIER_MIRRORS, bc.ONGC_ROLES, bc.ONGC_COLUMNS, bc.OPENNGC_ACKNOWLEDGEMENTS
VERSION, SRC_ONGC, CATALOGUE = f"OpenNGC {OPENNGC_TAG} ({OPENNGC_SHA[:8]})", f"OpenNGC {OPENNGC_TAG}", "OpenNGC + Sharpless (VII/20)"
INPUTS = {
    **{k: dict(v) for k, v in bc.ONGC_INPUTS.items()},
    "sharpless": {"file": "sharpless-vii20.tsv.gz", "vizier": "VII/20", "table": "VII/20/catalog", "local": "sharpless-vii20.tsv", "sha256": "f6a46cb21faf89b5cac39bc09be0f8f29f1ae8846465d9c7d422ea1128b835b1", "rows": 313},
    "chornay": {"file": "chornay2021-tablea1.tsv.gz", "vizier": "J/A+A/656/A110", "table": "J/A+A/656/A110/tablea1", "local": "chornay2021-tablea1.tsv", "sha256": "4a8178c533016280f2f4138fe9a4251f29cacb5256ff121aad4338a72a5b5923", "rows": 2117},
    "russeil-table1": {"file": "russeil2003-table1.tsv.gz", "vizier": "J/A+A/397/133", "table": "J/A+A/397/133/table1", "local": "russeil2003-table1.tsv", "sha256": "07ca46e4775e910bda5aa104910ce106111f334ba36726e2e633cd5659eba16a", "rows": 1449},
    "russeil-table3": {"file": "russeil2003-table3.tsv.gz", "vizier": "J/A+A/397/133", "table": "J/A+A/397/133/table3", "local": "russeil2003-table3.tsv", "sha256": "e8d0d96c2c992f1658cffd232fb293dfcf1f7d951e7009ebbea60af67bfd9fd6", "rows": 481},
    "shen-table2": {"file": "shen2025-table2.tsv.gz", "vizier": "J/A+A/696/A67", "table": "J/A+A/696/A67/table2", "local": "shen2025-table2.tsv", "sha256": "8389057ce590409b391bb43a0de73fdfac489eec711e953c06a98b4af5bce5fc", "rows": 459},
    "shen-tablea1": {"file": "shen2025-tablea1.tsv.gz", "vizier": "J/A+A/696/A67", "table": "J/A+A/696/A67/tablea1", "local": "shen2025-tablea1.tsv", "sha256": "dbf4febbfaf0685be31d3f639ec47bb24261acfa0cd8c7fd0cc615487441382b", "rows": 1382},
}
VIZIER_ROLES = ("sharpless", "chornay", "russeil-table1", "russeil-table3", "shen-table2", "shen-tablea1")
CITATIONS = {
    "sharpless": "Sharpless S., 1959, ApJS 4, 257: A Catalogue of H II Regions (1959ApJS....4..257S), VizieR VII/20",
    "chornay": "Chornay N. & Walton N. A., 2021, A&A 656, A110: One star, two star, red star, blue star: an updated planetary nebula central star distance catalogue from Gaia EDR3 (2021A&A...656A.110C), doi:10.26093/cds/vizier.36560110, VizieR J/A+A/656/A110",
    "shen": "Shen X.-J., Hou L.-G., Liu Z. & Gao Z.-M., 2025, A&A 696, A67: Parallax-based distances to Galactic HII regions: nearby spiral structure (arXiv:2503.01551, 2025A&A...696A..67S), doi:10.1051/0004-6361/202452712, VizieR J/A+A/696/A67",
    "russeil": "Russeil D., 2003, A&A 397, 133: Star-forming complexes and the spiral structure of our Galaxy (2003A&A...397..133R), doi:10.26093/cds/vizier.33970133, VizieR J/A+A/397/133",
}
NEBULA_TYPES = ("PN", "HII", "EmN", "RfN", "Neb", "SNR", "Cl+N", "DrkN")
TYPE_LABEL = {"PN": "Planetary nebula", "HII": "HII region", "EmN": "Emission nebula", "RfN": "Reflection nebula",
              "Neb": "Nebula", "SNR": "Supernova remnant", "Cl+N": "Cluster with nebula", "DrkN": "Dark nebula"}
MERGE_TYPES, RUSSEIL_TYPES = ("HII", "EmN", "Neb", "Cl+N", "RfN", "SNR", "DrkN"), ("HII", "EmN", "Neb", "Cl+N")
SH2_WORDS = (("sh2_form", "form", {1: "circular", 2: "elliptical", 3: "irregular"}),
             ("sh2_struct", "struct", {1: "amorphous", 2: "intermediate", 3: "filamentary"}),
             ("sh2_bright", "bright", {1: "faint", 2: "moderate", 3: "bright"}))
SRC_SH2, SHEN_SRC = "Sharpless 1959 (VII/20)", "Shen et al. 2025, A&A 696, A67, table2"
COMMON_NAMES = {
    "ongc:NGC1976": "Orion Nebula", "ongc:NGC6720": "Ring Nebula", "ongc:NGC1952": "Crab Nebula", "ongc:NGC6523": "Lagoon Nebula",
    "ongc:NGC7000": "North America Nebula", "ongc:NGC2237": "Rosette Nebula", "ongc:NGC2238": "Rosette Nebula (NGC 2238)",
    "ongc:B033": "Horsehead Nebula", "ongc:NGC7293": "Helix Nebula", "ongc:NGC6853": "Dumbbell Nebula", "ongc:NGC3372": "Carina Nebula",
    "ongc:NGC6514": "Trifid Nebula", "ongc:NGC6618": "Omega Nebula", "ongc:IC4703": "Eagle Nebula",
    "ongc:NGC6611": "Eagle Nebula Cluster (NGC 6611)", "ongc:C099": "Coalsack Nebula", "sh2:276": "Barnard's Loop",
}
SH2_REF, COMPLEX_NAME = re.compile(r"S\s?(\d{1,3})(?!\d)"), re.compile(r"^([+-]?\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)$")
PN_G, SH2_IDENT = re.compile(r"PN G(\d{3}\.\d[+-]\d+\.\d)"), re.compile(r"\bSH\s?2-(\d+)\b", re.IGNORECASE)
CAT_ORDER, CAT_NAME = {"pn": 0, "shen": 1, "russeil": 2}, {"pn": "Chornay & Walton 2021", "shen": "Shen et al. 2025", "russeil": "Russeil 2003"}
_d, _num, _f, sexagesimal, fmt_designation = bc.dec_or_none, bc.num, bc.fnum, bc.sexagesimal, bc.fmt_designation
parse_ongc, strip_comments, parse_vizier, sha256, write_gz, vizier_url = bc.parse_ongc, bc.strip_comments, bc.parse_vizier, bc.sha256, bc.write_gz, bc.vizier_url

def b1900_to_icrs(rows: list[tuple[str, str]]) -> list[tuple[float, float, float, float]]:
    import astropy.units as u
    from astropy.coordinates import FK4, SkyCoord
    def parse(s: str, mult: float) -> float:
        sign = -1.0 if s.strip().startswith("-") else 1.0
        a, b, c = s.strip().lstrip("+-").split()
        return sign * (float(a) + float(b) / 60 + float(c) / 3600) * mult
    c = SkyCoord(ra=[parse(r, 15.0) for r, _ in rows] * u.deg, dec=[parse(d, 1.0) for _, d in rows] * u.deg, frame=FK4(equinox="B1900", obstime="B1900")).icrs
    g = c.galactic
    return [(float(a), float(b), float(l), float(bb)) for a, b, l, bb in zip(c.ra.deg, c.dec.deg, g.l.deg, g.b.deg)]

read_nebulae = lambda rows: bc.read_ongc_subset(rows, NEBULA_TYPES, count_key="nebula_rows", no_pos_key="nebulae_without_position")  # noqa: E731
png_ids = lambda row: sorted(set(PN_G.findall(row.get("Identifiers", ""))))  # noqa: E731

def read_sharpless(rows: list[dict]) -> list[dict]:
    pos = b1900_to_icrs([(r["RA1900"], r["DE1900"]) for r in rows])
    code = lambda r, k: int(r[k]) if r[k].strip().isdigit() else None  # noqa: E731
    return [{"n": int(r["Sh2"]), "ra": round(ra % 360.0, 6), "dec": round(dec, 6), "_ra": ra, "_dec": dec, "l": l, "b": b,
             "diam": _d(r["Diam"]), "form": code(r, "Form"), "struct": code(r, "Struct"), "bright": code(r, "Bright")} for r, (ra, dec, l, b) in zip(rows, pos)]

def read_overrides(data: list) -> tuple[dict[int, dict], dict[int, str]]:
    merge, links = {}, {}
    for e in data:
        if not isinstance(e, dict) or not isinstance(e.get("sh2"), int) or not str(e.get("reason", "")).strip():
            raise SystemExit(f"bad override entry (needs integer sh2 and a reason): {e!r}")
        if "ongc" in e:
            if e["ongc"] is not None and not isinstance(e["ongc"], str):
                raise SystemExit(f"bad override ongc: {e!r}")
            merge[e["sh2"]] = e
        if "russeil_complex" in e:
            links[e["sh2"]] = e["russeil_complex"]
    return merge, links

def merge_regions(neb: list[dict], sh2: list[dict], overrides: dict[int, dict]) -> tuple[dict[int, dict], dict]:
    by_name, regions, forbidden = {n["name"]: n for n in neb}, {s["n"]: s for s in sh2}, {n for n, e in overrides.items() if e["ongc"] is None}
    pairs, claimed = {}, {}
    sep_m = lambda s, n: objects.angsep_deg(s["_ra"], s["_dec"], n["ra"], n["dec"]) * 60.0  # noqa: E731
    def claim(n: int, name: str, rule: str, **kw) -> None:
        pairs[n], claimed[name] = {"sh2": n, "ongc": name, "rule": rule, "sep_arcmin": round(sep_m(regions[n], by_name[name]), 2), **kw}, n
    by_ident: dict[int, list[str]] = defaultdict(list)
    for cand in neb:
        for m in SH2_IDENT.findall(cand["row"]["Identifiers"]):
            by_ident[int(m)].append(cand["name"])
    for n in sorted(regions):
        if n not in forbidden:
            for name in by_ident.get(n, ()):
                if name not in claimed:
                    claim(n, name, "identifier")
                    break
    for n in sorted(overrides):
        if (ongc := overrides[n]["ongc"]) is None:
            continue
        if n not in regions or ongc not in by_name:
            raise SystemExit(f"override for Sh2-{n}: {'no such Sharpless region' if n not in regions else f'{ongc} is not a kept OpenNGC nebula'}")
        if n in pairs:
            if pairs[n]["ongc"] != ongc:
                raise SystemExit(f"override for Sh2-{n} ({ongc}) disagrees with its identifier match ({pairs[n]['ongc']})")
            continue
        if ongc in claimed:
            raise SystemExit(f"override for Sh2-{n}: {ongc} is already claimed by Sh2-{claimed[ongc]}")
        claim(n, ongc, "override")
    free_neb = [(c, float(c["maj"]) if c["maj"] is not None else 0.0) for c in neb if c["type"] in MERGE_TYPES and c["name"] not in claimed]
    cands = []
    for n, s in regions.items():
        if n in pairs or n in forbidden:
            continue
        diam, sdec = float(s["diam"]) if s["diam"] is not None else 0.0, s["_dec"]
        for cand, maj in free_neb:
            lim = min(40.0, max(10.0, diam / 3.0, 0.6 * maj))
            if abs(sdec - cand["dec"]) * 60.0 <= lim and (sep := sep_m(s, cand)) <= lim and not (diam >= 10.0 * max(maj, 1.0) and sep > 10.0):
                cands.append((sep / max(maj, 1.0), n, cand["name"], sep))
    for score, n, name, sep in sorted(cands):
        if n not in pairs and name not in claimed:
            pairs[n], claimed[name] = {"sh2": n, "ongc": name, "rule": "positional", "sep_arcmin": round(sep, 2), "score": round(score, 4)}, n
    by_rule = Counter(p["rule"] for p in pairs.values())
    return pairs, {"by_rule": {k: by_rule.get(k, 0) for k in ("identifier", "override", "positional")},
                   "merged_pairs": [pairs[n] for n in sorted(pairs)], "forbidden_by_override": sorted(forbidden)}

def pn_distance(nrow: dict, chornay_by_png: dict[str, list[dict]]) -> tuple[dict | None, str]:
    if not (ids := png_ids(nrow)):
        return None, "no PN G id"
    if not (matches := [c for g in ids for c in chornay_by_png.get(g, [])]):
        return None, "not in Chornay"
    order, best_reason, passing = {"Rel": 0, "S/N": 1, "RUWE": 2}, "RUWE", []
    for c in matches:
        rel, plx, e, ruwe = _f(c["Rel"]), _f(c["plx"]), _f(c["e_plx"]), _f(c["RUWE"])
        why = "Rel" if rel is None or rel < 0.9 else "S/N" if plx is None or e is None or e <= 0 or plx / e < 5.0 else "RUWE" if ruwe is None or ruwe >= 1.4 else None
        if why is None:
            passing.append({"plx": plx, "e_plx": e, "rel": rel, "ruwe": ruwe, "gaia": c["GaiaEDR3"].strip(), "png": c["PNG"].strip(), "raw": c})
        elif order[why] < order[best_reason]:
            best_reason = why
    return (sorted(passing, key=lambda m: (-m["rel"], m["e_plx"]))[0], "ok") if passing else (None, best_reason)

def pn_dist_quantity(m: dict) -> dict:
    plx, e = m["plx"], m["e_plx"]
    src = f"Chornay & Walton 2021, A&A 656, A110, tablea1: central star Gaia EDR3 {m['gaia']}, plx {m['raw']['plx'].strip()} ± {e:.4g} mas (no zero-point correction)"
    return objects.quantity(round(1000.0 / plx, 2), src, "measured", "pc", round(1000.0 / (plx + e), 2), round(1000.0 / (plx - e), 2))

def russeil_links(table1: list[dict], table3: list[dict], regions: dict[int, dict], link_overrides: dict[int, str]) -> tuple[dict[int, dict], dict]:
    t3 = [(l, b, r) for r in table3 if (l := _f(r["GLON"])) is not None and (b := _f(r["GLAT"])) is not None]
    def join(name: str):
        if not (m := COMPLEX_NAME.match(name.strip())):
            return None
        l0, b0 = float(m.group(1)), float(m.group(2))
        hits = [(d, r) for l, b, r in t3 if (d := max(abs((l0 - l + 180.0) % 360.0 - 180.0), abs(b0 - b))) <= 0.05]
        return min(hits, key=lambda x: x[0])[1] if hits else None
    refs: dict[int, set[str]] = defaultdict(set)
    for r in table1:
        for n in {int(x) for x in SH2_REF.findall(r["HaName"])}:
            refs[n].add(r["Name"].strip())
    joined, candidates, dropped, accepted, total = {}, defaultdict(list), [], [], 0
    for n in sorted(refs):
        if n in regions:
            s = regions[n]
            for name in sorted(refs[n]):
                if (r3 := joined.setdefault(name, join(name))) is not None:
                    total += 1
                    sep = objects.angsep_deg(s["l"], s["b"], float(r3["GLON"]), float(r3["GLAT"]))
                    link = {"sh2": n, "complex": name, "seq": int(r3["Seq"]), "sep_deg": round(sep, 3), "row": r3}
                    if sep <= 1.0:
                        candidates[n].append(link)
                    elif link_overrides.get(n) == name:
                        candidates[n].append(link | {"override": True})
                        accepted.append({k: v for k, v in link.items() if k != "row"} | {"override": True})
                    else:
                        dropped.append({k: v for k, v in link.items() if k != "row"})
    best = {n: min(wd, key=lambda k: (k["sep_deg"], k["complex"])) for n, links in candidates.items() if (wd := [k for k in links if _d(k["row"]["DistSt"]) is not None])}
    if missing := sorted(n for n, name in link_overrides.items() if not any(k["complex"] == name for k in candidates.get(n, []))):
        raise SystemExit(f"Russeil link override(s) for Sh2-{missing} match no table1/table3 link")
    return best, {"table1_rows": len(table1), "table3_rows": len(table3), "sharpless_numbers_named": len(refs),
                  "sharpless_numbers_not_in_catalogue": sorted(n for n in refs if n not in regions), "links": total,
                  "links_dropped_by_1deg_filter": len(dropped), "dropped": dropped, "links_accepted_by_override": accepted,
                  "regions_linked": len(candidates), "regions_with_stellar_distance": len(best)}

def russeil_quantity(link: dict) -> dict:
    r3 = link["row"]
    v, e = _d(r3["DistSt"]) * 1000, _d(r3["e_DistSt"])
    note = " (photometric data only)" if r3["n_DistSt"].strip() == ")" else ""
    src = f"Russeil 2003, A&A 397, 133, table3: stellar distance of complex {link['complex']} (Sh2-{link['sh2']}){note}"
    lo, hi = (max(v - e * 1000, Decimal(0)), v + e * 1000) if e is not None and e > 0 else (None, None)
    return objects.quantity(_num(v, 8), src, "inferred", "pc", None if lo is None else _num(lo, 8), None if hi is None else _num(hi, 8))

def read_shen(rows: list[dict], star_rows: list[dict]) -> tuple[list[dict], dict]:
    stars, out, skipped = Counter(r["WISE"] for r in star_rows), [], []
    for r in rows:
        dist, ra, dec, rad = _d(r["Dist"]), _d(r["_RA"]), _d(r["_DE"]), _d(r["R"])
        if dist is None or ra is None or dec is None:
            skipped.append(r["WISE"])
            continue
        e_lo, e_hi = _d(r["e_Dist"]), _d(r["E_Dist"])
        remarks = {x.strip() for x in r["Remarks"].split(",") if x.strip()}
        lo, hi = (None, None) if (e_lo is None and e_hi is None) or (e_lo == 0 and e_hi == 0) else (max(dist - (e_lo or 0), Decimal(0)) * 1000, (dist + (e_hi or 0)) * 1000)
        out.append({"wise": r["WISE"], "ra": float(ra), "dec": float(dec), "radius_arcsec": float(rad or 0), "dist": dist * 1000, "lo": lo, "hi": hi,
                    "group": r["Group"].strip(), "remarks": sorted(remarks), "maser": "maser" in remarks, "m22": "M22" in remarks, "stars": stars.get(r["WISE"], 0), "cl": r["Cl"]})
    return out, {"table2_rows": len(rows), "tablea1_rows": len(star_rows), "usable_rows": len(out), "skipped_rows": skipped}

def _shen_candidates(rec: dict, shen: list[dict]) -> list[dict]:
    r_n, rra, rdec, out = (rec["major"] / 2.0 if rec["major"] else 0.0), rec["ra"], rec["dec"], []
    for w in shen:
        scale = max(r_n, w["radius_arcsec"] / 60.0)
        if scale > 0 and abs(rdec - w["dec"]) * 60.0 <= scale and (s := objects.angsep_deg(rra, rdec, w["ra"], w["dec"]) * 60.0) <= scale:
            out.append({"shen": w, "sep": s, "score": s / scale})
    return sorted(out, key=lambda c: (c["score"], c["sep"], c["shen"]["wise"]))

def shen_quantity(w: dict) -> dict:
    body = ("VLBI maser parallax of the associated HMSFR, as adopted by Shen et al. 2025 (table2 gives no per-row reference; §3.2: primarily Reid et al. 2019)" if w["maser"]
            else "mean Gaia DR3 (Bailer-Jones et al. 2021) distance of its exciting stars" if w["group"] == "I"
            else "Gaia DR3 (Bailer-Jones et al. 2021) distance of its exciting star")
    src = f"{SHEN_SRC}: {w['wise']} (Group {w['group']}): {body}" + (" (value from Méndez-Delgado et al. 2022, Gaia DR3)" if w["m22"] and not w["maser"] else "") + ("; uncertainty below the table's 0.01 kpc precision" if w["lo"] is None else "")
    return objects.quantity(_num(w["dist"], 8), src, "measured" if w["maser"] or w["group"] == "I" else "inferred", "pc",
                            None if w["lo"] is None else _num(w["lo"], 8), None if w["hi"] is None else _num(w["hi"], 8))

def candidate(cat: str, method: str, q: dict) -> dict:
    v = q["v"]
    frac = max(v - q["lo"], q["hi"] - v) / v if q.get("lo") is not None and q.get("hi") is not None and v else None
    return {"cat": cat, "method": method, "q": q, "cls": 0 if q["tier"] == "measured" else 1, "frac": frac}

def _why_not(c: dict, chosen: dict) -> str:
    name = CAT_NAME[chosen["cat"]]
    if c["cls"] > chosen["cls"]:
        return "not used: a derived distance; a measured one exists"
    if c["frac"] is None and chosen["frac"] is not None:
        return f"not used: no published uncertainty, the {name} distance has one"
    if c["frac"] is not None and chosen["frac"] is not None and c["frac"] > chosen["frac"]:
        return f"not used: larger uncertainty than the {name} distance"
    return f"not used: ranked below the {name} distance (catalogue order)"

choose = lambda cands: bc.choose_distance(cands, lambda c: (c["cls"], 0 if c["frac"] is not None else 1, c["frac"] or 0.0, CAT_ORDER[c["cat"]]), _why_not)  # noqa: E731
sh2_props = lambda s: {k: objects.quantity(words[s[col]], f"{SRC_SH2} {col.capitalize()} {s[col]}", "catalogue") for k, col, words in SH2_WORDS if s[col] in words}  # noqa: E731

def size_for(n: dict | None, s: dict | None) -> dict | None:
    if n is not None and n["maj"] is not None and (s is None or s["diam"] is None or n["maj"] >= s["diam"] / 3):
        maj, mino, pa, src = n["maj"], n["min"], n["pa"], SRC_ONGC
    elif s is not None and s["diam"] is not None:
        maj, mino, pa, src = s["diam"], None, None, f"{SRC_SH2}, maximum diameter (shown as a circle)"
    else:
        return None
    return {"major": objects.quantity(_num(maj, 8), src, "catalogue", "arcmin"),
            "minor": None if mino is None else objects.quantity(_num(mino, 8), src, "catalogue", "arcmin"),
            "pa": None if pa is None else objects.quantity(_num(pa, 8), src, "catalogue", "deg")}

def _designations(n: dict | None, s: dict | None, name: str) -> list[str]:
    raw = []
    if n is not None:
        row = n["row"]
        raw += [*([m] if (m := bc.messier(row)) else ()), fmt_designation(n["name"]),
                *(fmt_designation(col + (bc.pad_number(row[col]) or row[col])) for col in ("NGC", "IC") if row[col].strip() and n["type"] != "Dup")]
    if s is not None:
        raw.append(f"Sh2-{s['n']}")
    if n is not None:
        row = n["row"]
        idents = [f"Sh2-{m.group(1)}" if (m := SH2_IDENT.fullmatch(i)) else i for x in row["Identifiers"].split(",") if (i := x.strip())]
        raw += [*(fmt_designation(d) for d in n["dups"]), *sorted(idents, key=lambda i: 0 if i.startswith(("LBN", "PN G")) else 1 if i.startswith("MWSC") else 2), *row["Common names"].split(",")]
    return list(dict.fromkeys(x for r in raw if (x := r.strip()) and x != name))

def nebula_record(n: dict | None, s: dict | None, pn: dict | None, russeil: dict | None, shen: dict | None = None, chosen_out: dict | None = None) -> dict:
    rid = f"ongc:{n['name']}" if n else f"sh2:{s['n']}"
    ra, dec = (n["ra"], n["dec"]) if n else (s["ra"], s["dec"])
    name = COMMON_NAMES.get(rid) or (bc.ongc_display_name(n["row"], n["name"]) if n is not None else f"Sh2-{s['n']}")
    size_ang = size_for(n, s)
    dist, method, evidence, alts = None, None, "measured", []
    if pn is not None:
        dist, method = pn_dist_quantity(pn), "parallax"
    else:
        cands = ([candidate("shen", "parallax" if shen["maser"] else "bailer-jones", shen_quantity(shen))] if shen else []) + \
                ([candidate("russeil", "photometric", russeil_quantity(russeil))] if russeil else [])
        best, alts = choose(cands)
        if best is not None:
            dist, method, evidence = best["q"], best["method"], ("measured" if best["cls"] == 0 else "derived")
        if chosen_out is not None:
            chosen_out.update(best=best, alts=alts, cands=cands)
    pos = {"model": "fixed", "ra": _num(ra, 12), "dec": _num(dec, 12), "epoch": 2000.0, "tier": "catalogue", "dist": dist} | ({"method": method} if method else {})
    radius = objects.quantity(_num(dist["v"] * math.tan(math.radians(float(size_ang["major"]["v"]) / 120.0)), 4), "from angular size and distance", "inferred", "pc") if dist and size_ang else None
    props: dict[str, dict] = ({"type": objects.quantity(TYPE_LABEL[n["type"]], f"{SRC_ONGC} ({n['type']})", "catalogue"),
                               **{k: objects.quantity(_num(v, 8), SRC_ONGC, "catalogue", "mag") for k, col in (("vmag", "V-Mag"), ("bmag", "B-Mag")) if (v := _d(n["row"][col])) is not None}}
                              if n is not None else {"type": objects.quantity("HII region", SRC_SH2, "catalogue")})
    if s is not None:
        props.update(sh2_props(s))
    if pn is not None:
        props["central_star"] = objects.quantity(f"Gaia EDR3 {pn['gaia']}", f"Chornay & Walton 2021 (Rel {pn['rel']:.5g}, RUWE {pn['ruwe']:.3g})", "catalogue")
    render = {"mag": _num(mag, 8)} if n is not None and (mag := _d(n["row"]["V-Mag"]) or _d(n["row"]["B-Mag"])) is not None else {}
    return objects.record(id=rid, kind="nebula", name=name, designations=_designations(n, s, name), position=pos,
                          size=None if radius is None and size_ang is None else {"radius": radius, "angular": size_ang},
                          props=props, provenance=bc.make_provenance(DATASET, CATALOGUE, VERSION), evidence=evidence, render=render) | ({"alt_distances": alts} if alts else {})

def build_records(inputs: dict, overrides: list, shen_overrides: list | None = None) -> tuple[list[dict], dict]:
    neb, report = read_nebulae(inputs["ongc"])
    sh2 = read_sharpless(inputs["sharpless"])
    regions = {s["n"]: s for s in sh2}
    merge_ov, link_ov = read_overrides(overrides)
    pairs, merge_report = merge_regions(neb, sh2, merge_ov)
    merged_of = {p["ongc"]: p["sh2"] for p in pairs.values()}
    links, russeil_report = russeil_links(inputs["russeil1"], inputs["russeil3"], regions, link_ov)
    chornay_by_png: dict[str, list[dict]] = defaultdict(list)
    for c in inputs["chornay"]:
        chornay_by_png[c["PNG"].strip()].append(c)
    shen, shen_read = read_shen(inputs.get("shen2", []), inputs.get("shen_a1", []))
    shen_by_wise = {w["wise"]: w for w in shen}
    items, pn_report = [], Counter()
    why_map = {"ok": "pass", "no PN G id": "no_png_id", "not in Chornay": "not_in_chornay", "Rel": "fail_rel", "S/N": "fail_snr", "RUWE": "fail_ruwe"}
    for n in neb:
        s, pn = regions.get(merged_of.get(n["name"])), None
        if n["type"] == "PN":
            pn_report["rows"] += 1
            pn, why = pn_distance(n["row"], chornay_by_png)
            pn_report[why_map[why]] += 1
        items.append({"n": n, "s": s, "pn": pn, "ru": links.get(s["n"]) if pn is None and s and n["type"] in RUSSEIL_TYPES else None, "eligible": n["type"] in RUSSEIL_TYPES})
    sharpless_only = [s for s in sh2 if s["n"] not in pairs]
    items += [{"n": None, "s": s, "pn": None, "ru": links.get(s["n"]), "eligible": True} for s in sharpless_only]
    for it in items:
        ang = size_for(it["n"], it["s"])
        it.update(id=f"ongc:{it['n']['name']}" if it["n"] else f"sh2:{it['s']['n']}", major=float(ang["major"]["v"]) if ang else None,
                  ra=it["n"]["ra"] if it["n"] else it["s"]["ra"], dec=it["n"]["dec"] if it["n"] else it["s"]["dec"])
    it_ids, shen_ov = {it["id"] for it in items}, {}
    for e in shen_overrides or []:
        if set(e) != {"nebula", "wise", "reason"} or not e["reason"] or e["nebula"] not in it_ids or (e["wise"] is not None and e["wise"] not in shen_by_wise) or e["nebula"] in shen_ov:
            raise SystemExit(f"{SHEN_OVERRIDES_FILE}: bad or duplicate override {e!r}")
        shen_ov[e["nebula"]] = e["wise"]

    records, link_rows, outcomes, excluded_big = [], [], [], set()
    for it in items:
        sh_link, rule, cand_list = None, None, []
        if it["id"] in shen_ov:
            if (wise := shen_ov[it["id"]]) is not None:
                w, cand_list = shen_by_wise[wise], _shen_candidates(it, shen)
                sh_link, rule = next((c for c in cand_list if c["shen"]["wise"] == wise), None) or {"shen": w, "sep": objects.angsep_deg(it["ra"], it["dec"], w["ra"], w["dec"]) * 60.0, "score": None}, "override"
        elif it["eligible"] and it["pn"] is None:
            if it["major"] is not None and it["major"] >= 120.0:
                excluded_big.add(it["id"])
            elif cand_list := _shen_candidates(it, shen):
                sh_link, rule = cand_list[0], "rule"
        out: dict = {}
        records.append(rec := nebula_record(it["n"], it["s"], it["pn"], it["ru"], sh_link["shen"] if sh_link else None, out))
        best = out.get("best")
        if sh_link is not None:
            w, ru_q = sh_link["shen"], next((c["q"] for c in out["cands"] if c["cat"] == "russeil"), None)
            link_rows.append({"id": it["id"], "name": rec["name"], "wise": w["wise"], "group": w["group"], "remarks": w["remarks"], "rule": rule,
                              "score": None if sh_link["score"] is None else round(sh_link["score"], 4), "sep_arcmin": round(sh_link["sep"], 3), "shen_pc": _num(w["dist"], 8),
                              "other_candidates": [{"wise": c["shen"]["wise"], "group": c["shen"]["group"], "dist_pc": _num(c["shen"]["dist"], 8),
                                                    "sep_arcmin": round(c["sep"], 3), "score": round(c["score"], 4)} for c in cand_list if c["shen"]["wise"] != w["wise"]],
                              "old_pc": None if ru_q is None else ru_q["v"], "new_pc": best["q"]["v"] if best else None, "winner": best["cat"] if best else None})
        outcomes.append((it, sh_link, best, out))

    adopted = [l for l in link_rows if l["winner"] == "shen"]
    replaced, placed = [l for l in adopted if l["old_pc"] is not None], [l for l in adopted if l["old_pc"] is None]
    kept_reasons = Counter(
        ("Shen row linked, lost on the ladder: " + out["alts"][0]["reason"].removeprefix("not used: ")) if sh_link is not None
        else "record major axis >= 120 arcmin (not linked)" if it["id"] in excluded_big else "no Shen region within the link rule"
        for it, sh_link, best, out in outcomes if best is not None and best["cat"] == "russeil")
    changes = [{**{k: l[k] for k in ("id", "name", "wise", "group", "remarks", "old_pc", "new_pc")}, "change": round(l["new_pc"] / l["old_pc"] - 1.0, 4)} for l in replaced]
    rel = sorted(c["change"] for c in changes)
    med = lambda xs: 0.0 if not xs else (xs[len(xs) // 2] if len(xs) % 2 else (xs[len(xs) // 2 - 1] + xs[len(xs) // 2]) / 2)  # noqa: E731
    by_group = Counter(l["group"] for l in adopted)
    method = Counter("pn_parallax_measured" if it["pn"] is not None else {"shen": "shen", "russeil": "russeil_derived"}.get(out["best"]["cat"] if out.get("best") else "", "direction_only") for it, _, _, out in outcomes)
    report.update({
        "sharpless_rows": len(sh2), "merges": merge_report["by_rule"], "merged_pairs": merge_report["merged_pairs"],
        "forbidden_by_override": merge_report["forbidden_by_override"], "sharpless_only": len(sharpless_only),
        "distances": {k: method.get(k, 0) for k in ("pn_parallax_measured", "shen", "russeil_derived", "direction_only")},
        "shen": {**shen_read, "eligible_records": sum(1 for it in items if it["eligible"] and it["pn"] is None), "links": len(link_rows), "link_rows": link_rows,
                 "adopted": len(adopted), "adopted_by_group": {k: by_group.get(k, 0) for k in ("I", "II", "III")},
                 "adopted_by_remark": bc.by_counter(adopted, lambda l: ",".join(l["remarks"]) or "(blank)"),
                 "russeil_replaced": len(replaced), "direction_only_placed": len(placed), "russeil_kept": sum(kept_reasons.values()),
                 "russeil_kept_by_reason": dict(sorted(kept_reasons.items())), "excluded_major_ge_120_arcmin": sorted(excluded_big),
                 "replaced_change": {"median": round(med(rel), 4), "median_abs": round(med(sorted(abs(x) for x in rel)), 4),
                                     "over_20pct": sum(1 for x in rel if abs(x) > 0.2), "over_50pct": sum(1 for x in rel if abs(x) > 0.5)},
                 "changes_over_50pct": sorted((c for c in changes if abs(c["change"]) > 0.5), key=lambda c: c["id"]), "overrides": len(shen_ov)},
        "planetary_nebula_cuts": {k: pn_report.get(k, 0) for k in ("rows", "no_png_id", "not_in_chornay", "fail_rel", "fail_snr", "fail_ruwe", "pass")},
        "russeil": russeil_report, "records_written": len(records),
        "by_evidence": bc.by_counter(records, lambda r: r["evidence"]), "by_type": bc.by_counter(records, lambda r: r["props"]["type"]["v"]),
    })
    return records, report

def license_text(which: str) -> str:
    if which == "sources":
        folder = "backend/data/sources/nebulae/"
        covered = (
            f"- the gzipped input snapshots (`*.gz`): OpenNGC `NGC.csv` and `addendum.csv` exactly as published at commit `{OPENNGC_SHA}`, and the six VizieR tables (Sharpless, Chornay & Walton, Russeil, Shen et al. `table2` and `tablea1`) without their `#` header lines;\n"
            f"- `SOURCE.json`, the list of those inputs with their hashes, URLs and retrieval dates;\n"
            f"- `{OVERRIDES_FILE}` and `{SHEN_OVERRIDES_FILE}`, the hand-written merge and Shen link override tables;\n- this file.")
        derived = f"The OpenNGC files are unmodified copies. The six VizieR tables are unmodified copies too, redistributed with the credit below under VizieR's terms of use ({bc.VIZIER_TERMS}); CC BY-SA 4.0 does not relicense them."
    else:
        folder, covered = "frontend/data/objects/nebulae/", "- `manifest.json`;\n- `tiles/*.json`, the nebula records;\n- this file."
        derived = "These files are derived from OpenNGC: its objects, coordinates, sizes, magnitudes, names and identifiers were merged with the Sharpless catalogue (matched by identifier, a committed override table and position), given distances from Chornay & Walton 2021, Shen et al. 2025 and Russeil 2003, and converted to Space Maps' record format. The OpenNGC-derived values are licensed under the same CC BY-SA 4.0 licence; the exception is below."
    return f"""# Licence and credits: nebulae data

Applies to **every file in `{folder}`**:

{covered}

## Licence

{derived}

The OpenNGC data, and the data derived from it, are licensed under **{bc.LICENCE_NAME}**
({bc.LICENCE_URL}).

{bc.OPENNGC_CREDIT}

## Values with other terms

Two sets of values are Gaia-derived. (1) The distances of the 59 planetary nebulae and their central-star
identifiers come from Chornay & Walton 2021, who derived them from Gaia EDR3 parallaxes. (2) The HII-region distances
taken from Shen et al. 2025 whose `src` says "Gaia DR3" (their Group I, II and III rows without a maser remark, some
of them values from Mendez-Delgado et al. 2022 based on Gaia DR3) are Bailer-Jones et al. 2021 distances of exciting
stars, from Gaia DR3. Both are under **{bc.GAIA_LICENCE_NAME}** ({bc.GAIA_LICENCE_URL}), with the credit "PN distances
(Chornay & Walton 2021, Gaia EDR3) and HII-region distances (Shen et al. 2025, Gaia DR3): {bc.GAIA_CREDIT}". ESA's terms
ask for authorisation (data.licences@esa.int) before commercial use. They are **not** relicensed by {bc.LICENCE_NAME}:
each value keeps the terms of its source.

The rows of Shen et al. 2025 that adopt a VLBI maser parallax (their `src` says "VLBI maser parallax", never
"Gaia") are **not** Gaia values: they come from the literature through VizieR (terms: {bc.VIZIER_TERMS}), and so do
the Russeil 2003 distances.

OpenNGC is at {OPENNGC_URL}, release {OPENNGC_TAG}, commit `{OPENNGC_SHA}`. Changes made here: the rows of the
types PN, HII, EmN, RfN, Neb, SNR, Cl+N and DrkN were selected, merged with the Sharpless catalogue, given
distances and re-encoded as JSON records (see `docs/object-framework.md`, section 17).

## OpenNGC acknowledgements

{OPENNGC_ACKNOWLEDGEMENTS}

## Other catalogues (via VizieR, CDS Strasbourg)

- {CITATIONS['sharpless']}
- {CITATIONS['chornay']}
- {CITATIONS['shen']}
- {CITATIONS['russeil']}

VizieR terms of use: {bc.VIZIER_TERMS}

## Code

The code that builds these files (`backend/scripts/build_objects_nebulae.py`) and the rest of the repository are
under the MIT licence (see the repository `LICENSE`). Only the data files listed above carry the data terms described here.
"""

def load_inputs(sources: Path, local: Path | None) -> dict:
    parsed, info, meta = bc.load_pinned_inputs(sources, local, INPUTS, ONGC_ROLES)
    ov_b, sov_b = (sources / OVERRIDES_FILE).read_bytes(), (sources / SHEN_OVERRIDES_FILE).read_bytes()
    return {"inputs": {"ongc": parsed["openngc"] + parsed["openngc-addendum"], "sharpless": parsed["sharpless"], "chornay": parsed["chornay"],
                       "russeil1": parsed["russeil-table1"], "russeil3": parsed["russeil-table3"], "shen2": parsed["shen-table2"], "shen_a1": parsed["shen-tablea1"]},
            "overrides": json.loads(ov_b), "overrides_sha256": sha256(ov_b), "shen_overrides": json.loads(sov_b), "shen_overrides_sha256": sha256(sov_b), "files": info, "meta": meta}

def build(out_dir: Path, sources: Path = SOURCES, local: Path | None = None) -> dict:
    loaded = load_inputs(sources, local)
    records, report = build_records(loaded["inputs"], loaded["overrides"], loaded["shen_overrides"])
    report["overrides_sha256"], report["shen"]["overrides_sha256"] = loaded["overrides_sha256"], loaded["shen_overrides_sha256"]
    prov_full = {
        "catalogue": CATALOGUE, "version": VERSION, "openngc_commit": OPENNGC_SHA, "url": OPENNGC_URL,
        "credit": f"{bc.OPENNGC_CREDIT}; PN distances (Chornay & Walton 2021, Gaia EDR3) and HII-region distances (Shen et al. 2025, Gaia DR3): {bc.GAIA_CREDIT}",
        "licence_name": f"{bc.LICENCE_NAME} (OpenNGC data); Gaia-based PN and HII-region distances {bc.GAIA_LICENCE_NAME}", "licence": bc.LICENCE_URL,
        "citation": " | ".join(["OpenNGC (Mattia Verga), " + OPENNGC_URL, *CITATIONS.values()]),
        "data_licence_note": f"OpenNGC-derived data: CC BY-SA 4.0. PN distances and central-star ids (Chornay & Walton 2021) and the HII-region distances of Shen et al. 2025 whose src says Gaia DR3: Gaia-derived, {bc.GAIA_LICENCE_NAME} ({bc.GAIA_LICENCE_URL}); Shen's maser-parallax rows are not Gaia values. Sharpless, Chornay & Walton, Russeil and Shen tables via VizieR: {bc.VIZIER_TERMS}",
        "vizier_terms": bc.VIZIER_TERMS,
        "inputs": [{k: f.get(k) for k in ("role", "file", "sha256", "rows", "url", "mirror", "retrieved")} for f in sorted(loaded["files"].values(), key=lambda f: f["role"])],
    }
    m = objects_static.write_dataset(records, out_dir, dataset=DATASET, kinds=["nebula"], provenance=prov_full,
                                     build={"script": SCRIPT, "script_version": SCRIPT_VERSION, "report": report}, band_deg=10, precedence=50,
                                     src_table=True, record_defaults={"provenance": bc.make_provenance(DATASET, CATALOGUE, VERSION)}, compact=True)
    (out_dir / "LICENSE.md").write_text(license_text("dataset"), encoding="utf-8")
    return m

def _http_get(url: str, timeout: float = 300.0) -> bytes:
    return bc.http_get(url, timeout=timeout)

def download(role: str) -> tuple[bytes, str, str]:
    return bc.download_pinned(role, INPUTS, getter=_http_get, ongc_roles=ONGC_ROLES, mirrors=VIZIER_MIRRORS, hint=True)

def refresh(directory: Path, local: Path | None = None) -> None:
    src_fn = lambda files: {"dataset": DATASET, "note": "Pinned inputs of backend/scripts/build_objects_nebulae.py. Regenerate with --refresh. `sha256` is of the uncompressed committed bytes: OpenNGC exactly as published at the pinned commit; VizieR tables without their # comment lines and empty lines (the lines carry the request date).", "files": files + [
        {"role": "overrides", "file": OVERRIDES_FILE, "kind": "committed", "note": "hand-edited merge override table, committed, not downloaded and not pinned here; its sha256 is in manifest.build.report.overrides_sha256", "licence": f"{bc.LICENCE_NAME}, {bc.LICENCE_URL}"},
        {"role": "shen-overrides", "file": SHEN_OVERRIDES_FILE, "kind": "committed", "note": "hand-edited table of Shen link overrides [{nebula, wise|null, reason}], committed, not downloaded and not pinned here; its sha256 is in manifest.build.report.shen.overrides_sha256", "licence": "MIT (the repository licence)"}]}  # noqa: E731
    bc.refresh_pinned_inputs(directory, INPUTS, local=local, downloader=download, ongc_roles=ONGC_ROLES, extra_required=(OVERRIDES_FILE, SHEN_OVERRIDES_FILE),
                             cite_for=lambda r: CITATIONS["sharpless" if r == "sharpless" else "chornay" if r == "chornay" else "shen" if r.startswith("shen") else "russeil"],
                             source_json_fn=src_fn, license_fn=license_text, hint=True)

def main() -> int:
    a = bc.dataset_parser(__doc__, OUT, SOURCES, local=True, refresh=True).parse_args()
    if a.refresh:
        refresh(a.sources, a.local)
        print(f"snapshots written to {a.sources}")
        a.local = None
    if a.check:
        return bc.check_dataset_dir(a.out, lambda tmp: build(tmp, a.sources, a.local), extra_diff=lambda: bc.check_source_license(a.sources, license_text("sources")))
    m = build(a.out, a.sources, a.local)
    r, ru, sh = m["build"]["report"], m["build"]["report"]["russeil"], m["build"]["report"]["shen"]
    print(f"rows read {r['rows_read']}; kept {r['kept_by_type']}; excluded {r['excluded']}; Dup designations folded {r['dup_designations_folded']}\n"
          f"merges {r['merges']} ({len(r['merged_pairs'])} pairs); Sharpless-only {r['sharpless_only']}; distances {r['distances']}\n"
          f"PN cuts {r['planetary_nebula_cuts']}\nRusseil: {ru['links']} links, {ru['links_dropped_by_1deg_filter']} dropped by the 1 deg filter, {ru['regions_with_stellar_distance']} regions with a stellar distance\n"
          f"Shen: {sh['usable_rows']} rows, {sh['links']} links, adopted {sh['adopted']} (groups {sh['adopted_by_group']}, remarks {sh['adopted_by_remark']}); Russeil replaced {sh['russeil_replaced']}, direction-only placed {sh['direction_only_placed']}, Russeil kept {sh['russeil_kept']}; >50% changes {len(sh['changes_over_50pct'])}\n"
          f"wrote {r['records_written']} records in {len(m['tiles'])} tiles; evidence {r['by_evidence']}\nwrote {m['count']} records to {a.out}")
    return 0

if __name__ == "__main__":
    sys.exit(main())
