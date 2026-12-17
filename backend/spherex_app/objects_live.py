"""Live object sources: built-in solar-system ephemeris ("ephem") and IMCCE SkyBoT ("skybot")."""
from __future__ import annotations

import asyncio, functools, math, re

import astropy
from astropy import units as u
from astropy.coordinates import get_body_barycentric
from astropy.time import Time

from . import movers
from .geometry import finite_float as _f
from .objects import Query, Source, quantity, record

SKYBOT_JD_OFFSET, OSC_VEL_DP, XYZ_DP = 2400000.5, 12, 9
PLANETS = (("Mercury", "mercury"), ("Venus", "venus"), ("Mars", "mars"), ("Jupiter", "jupiter"),
           ("Saturn", "saturn"), ("Uranus", "uranus"), ("Neptune", "neptune"), ("Moon", "moon"))
RADII_KM = {"Mercury": 2440, "Venus": 6052, "Earth": 6378, "Moon": 1737, "Mars": 3396,
            "Jupiter": 71492, "Saturn": 60268, "Uranus": 25559, "Neptune": 24764}
SUN_RADIUS_KM = 695700
NAIF = {"Sun": 10, "Mercury": 199, "Venus": 299, "Earth": 399, "Moon": 301, "Mars": 499,
        "Jupiter": 599, "Saturn": 699, "Uranus": 799, "Neptune": 899}
DWARF_PLANET_NUMBERS = frozenset({1, 134340, 136199, 136108, 136472})
_COMET_NAME, _PERIODIC = re.compile(r"^\d+[PDI](/|$)|^[CPDXI]/"), re.compile(r"^(\d+[PDI])/")
EPHEM_SRC = "astropy built-in ephemeris"
EPHEM_POSITION_SRC = "astropy built-in ephemeris (ERFA plan94/epv00)"
RADIUS_SRC, SUN_RADIUS_SRC = "IAU WGCCRE 2015 equatorial radius", "IAU 2015 nominal solar radius"
SKYBOT_SRC, SKYBOT_OSC_SRC = "IMCCE SkyBoT", "IMCCE SkyBoT state vector at its reference epoch"
SKYBOT_POSITION_SRC = "IMCCE SkyBoT, geocentric RA/Dec and distance; heliocentric xyz = Earth + dg·û (light-time ignored)"
EPHEM_PROVENANCE = {"source": "ephem", "catalogue": "astropy built-in solar-system ephemeris",
                    "version": f"astropy {astropy.__version__}", "citation": "Astropy Collaboration 2022; ERFA",
                    "url": "https://docs.astropy.org/en/stable/coordinates/solarsystem.html"}
SKYBOT_PROVENANCE = {"source": "skybot", "catalogue": "IMCCE SkyBoT", "version": None,
                     "citation": "Berthier et al. 2006, ASP Conf. Ser. 351, 367",
                     "url": "https://ssp.imcce.fr/webservices/skybot/"}

def radec_to_xyz(ra: float, dec: float, d: float = 1.0) -> tuple[float, float, float]:
    r, dd = math.radians(ra), math.radians(dec)
    cd = math.cos(dd)
    return (d * cd * math.cos(r), d * cd * math.sin(r), d * math.sin(dd))

def xyz_to_radec(x: float, y: float, z: float) -> tuple[float, float, float]:
    if (d := math.sqrt(x * x + y * y + z * z)) == 0.0: return 0.0, 0.0, 0.0
    return math.degrees(math.atan2(y, x)) % 360.0, math.degrees(math.asin(max(-1.0, min(1.0, z / d)))), d

def solar_positions(mjd: float) -> dict:
    t = Time(mjd, format="mjd", scale="tdb")
    sun = get_body_barycentric("sun", t)
    rel = lambda body: [round(float(v), XYZ_DP) for v in (get_body_barycentric(body, t) - sun).xyz.to_value(u.au)]
    return {"earth": rel("earth"), "planets": [{"name": name, **dict(zip(("x", "y", "z"), rel(body)))} for name, body in PLANETS]}

@functools.lru_cache(maxsize=64)
def earth_xyz(mjd: float) -> tuple[float, float, float]:
    t = Time(mjd, format="mjd", scale="tdb")
    return tuple(round(float(v), XYZ_DP) for v in (get_body_barycentric("earth", t) - get_body_barycentric("sun", t)).xyz.to_value(u.au))  # type: ignore[return-value]

def bodies_xyz(earth: list[float], objs: list[dict]) -> list[dict]:
    ex, ey, ez = earth
    out = []
    for o in objs:
        if (dg := _f(o.get("dg_au"))) is None or dg <= 0: continue
        ux, uy, uz = radec_to_xyz(o["ra"], o["dec"], 1.0)
        dh = _f(o.get("dh_au"))
        out.append({"name": o.get("name") or "", "number": o.get("number"), "class": o.get("class"), "vmag": _f(o.get("vmag")),
                    "x": round(ex + dg * ux, XYZ_DP), "y": round(ey + dg * uy, XYZ_DP), "z": round(ez + dg * uz, XYZ_DP),
                    "dg_au": round(dg, 6), "dh_au": None if dh is None else round(dh, 6)})
    return out

def _geo(xyz: list[float], earth: list[float]) -> dict:
    ra, dec, d = xyz_to_radec(xyz[0] - earth[0], xyz[1] - earth[1], xyz[2] - earth[2])
    return {"ra": round(ra, 5), "dec": round(dec, 5), "dist_au": round(d, 6)}

def ephem_records(mjd: float) -> list[dict]:
    sol = solar_positions(mjd)
    earth = list(sol["earth"])
    dist_q = lambda v: quantity(round(v, 6), EPHEM_SRC, "measured", "au")
    bodies = [("Sun", "sun", [0.0, 0.0, 0.0]),
              *((p["name"], "moon" if p["name"] == "Moon" else "planet", [p["x"], p["y"], p["z"]]) for p in sol["planets"]),
              ("Earth", "planet", earth)]
    out = []
    for name, kind, xyz in bodies:
        geo = None if name == "Earth" else _geo(xyz, earth)
        pos = {"model": "state", "mjd": mjd, "xyz_au": list(xyz), "method": "ephemeris", "src": EPHEM_POSITION_SRC, "tier": "measured",
               **({} if geo is None else {"geo": geo})}
        props = {**({} if name == "Sun" else {"dist_sun": dist_q(math.sqrt(sum(c * c for c in xyz)))}),
                 **({} if geo is None else {"dist_earth": dist_q(geo["dist_au"])})}
        rad = quantity(SUN_RADIUS_KM, SUN_RADIUS_SRC, "measured", "km") if name == "Sun" else quantity(RADII_KM[name], RADIUS_SRC, "measured", "km")
        parent = None if name == "Sun" else ("ss:earth" if name == "Moon" else "ss:sun")
        out.append(record(id=f"ss:{name.lower()}", kind=kind, name=name, designations=[f"NAIF {NAIF[name]}"],
                          host="ss:sun", parent=parent, position=pos, size={"radius": rad, "angular": None},
                          props=props, provenance=EPHEM_PROVENANCE, evidence="measured"))
    return out

def classify(obj: dict) -> str:
    if obj.get("number") in DWARF_PLANET_NUMBERS: return "dwarf_planet"
    if str(obj.get("class") or "").lower().startswith("comet") or _COMET_NAME.match(str(obj.get("name") or "")): return "comet"
    return "asteroid"

def comet_designation(name: str) -> str:
    return m.group(1) if (m := _PERIODIC.match(name)) else name.split(" (")[0].strip()

def _skybot_osc(obj: dict) -> dict | None:
    pos, vel, ep = obj.get("pos_au"), obj.get("vel_au_d"), _f(obj.get("ref_epoch_jd"))
    if ep is None or any(not (isinstance(v, (list, tuple)) and len(v) == 3 and all(_f(c) is not None for c in v)) for v in (pos, vel)):
        return None
    return {"epoch_jd": ep, "xyz_au": [round(float(c), XYZ_DP) for c in pos], "vxyz_au_d": [round(float(c), OSC_VEL_DP) for c in vel],
            "frame": "icrf-heliocentric", "src": SKYBOT_OSC_SRC, "tier": "catalogue"}

def skybot_record(obj: dict, body: dict, mjd: float, jd: float) -> dict | None:
    kind, number, raw_name = classify(obj), obj.get("number"), (obj.get("name") or "").strip()
    if kind == "comet" and raw_name:
        desig = comet_designation(raw_name); rid, name, designations = f"comet:{desig}", raw_name, [desig]
    elif number is not None:
        rid, name = f"mp:{number}", raw_name or str(number)
        designations = [str(number)] if str(number) != name else []
    elif raw_name:
        rid, name, designations = f"mp:{raw_name}", raw_name, []
    else: return None
    vmag = None if (kind == "comet" and body["vmag"] == 0.0) else body["vmag"]
    props = {"dist_earth": quantity(body["dg_au"], SKYBOT_SRC, "catalogue", "au")}
    if obj.get("class"): props["class"] = quantity(str(obj["class"]), SKYBOT_SRC, "catalogue")
    if vmag is not None: props["vmag"] = quantity(vmag, f"{SKYBOT_SRC} (total magnitude)" if kind == "comet" else SKYBOT_SRC, "catalogue", "mag")
    if body["dh_au"] is not None: props["dist_sun"] = quantity(body["dh_au"], SKYBOT_SRC, "catalogue", "au")
    if (err := _f(obj.get("err_arcsec"))) is not None: props["pos_err"] = quantity(err, SKYBOT_SRC, "catalogue", "arcsec")
    position = {"model": "state", "mjd": mjd, "xyz_au": [body["x"], body["y"], body["z"]],
                "geo": {"ra": round(float(obj["ra"]), 5), "dec": round(float(obj["dec"]), 5), "dist_au": body["dg_au"]},
                "method": "orbit-propagation", "src": SKYBOT_POSITION_SRC, "tier": "catalogue",
                **({"osc": osc} if (osc := _skybot_osc(obj)) is not None else {})}
    return record(id=rid, kind=kind, name=name, designations=designations, host="ss:sun", parent="ss:sun",
                  position=position, size=None, props=props,
                  provenance=dict(SKYBOT_PROVENANCE, query={"epoch_jd": jd, "observer": "500"}),
                  evidence="measured", render={} if vmag is None else {"mag": vmag})

async def _fetch_ephem(q: Query) -> list[dict]: return await asyncio.to_thread(ephem_records, q.mjd)

async def _fetch_skybot(q: Query) -> list[dict]:
    jd = q.mjd + SKYBOT_JD_OFFSET
    objs = await movers.skybot_cone(q.ra, q.dec, q.radius, jd)
    earth = list(await asyncio.to_thread(earth_xyz, q.mjd))
    valid = [o for o in objs if (dg := _f(o.get("dg_au"))) is not None and dg > 0]
    return [rec for o, body in zip(valid, bodies_xyz(earth, valid)) if (rec := skybot_record(o, body, q.mjd, jd)) is not None]

def sources() -> list[Source]:
    return [Source("ephem", ("sun", "planet", "moon"), 10, _fetch_ephem, EPHEM_PROVENANCE, cone=False),
            Source("skybot", ("dwarf_planet", "asteroid", "comet"), 20, _fetch_skybot, SKYBOT_PROVENANCE, cone=True)]
