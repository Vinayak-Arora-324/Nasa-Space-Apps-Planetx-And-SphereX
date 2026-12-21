"""Object search (docs/object-framework.md section 24): the name index, the Sesame and SsODNet rows, the
SkyBoT resolver, the /api/search endpoints and /api/objects?keep=. Offline: every upstream is stubbed."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from spherex_app import catalogs, objects, search
from spherex_app.archive import UpstreamError
from spherex_app.main import app

client = TestClient(app)
EXAMPLES = Path(__file__).parent / "fixtures" / "objects" / "examples"
MJD = 61387.0


def _examples() -> list[dict]:
    return [json.loads(p.read_text()) for p in sorted(EXAMPLES.glob("*.json"))]


@pytest.fixture
def index(monkeypatch):
    """The index of the example records, the solar-system bodies and two named bright stars."""
    entries = search._entries_solar() + search.entries_from_records(_examples()) + [
        search.Entry(id="hip:91262", kind="star", name="Vega", names=("HIP 91262",), ra=279.2341, dec=38.7837,
                     dist_pc=7.68, mag=0.03, source="bright-stars", select=("hip:91262",)),
        search.Entry(id="ungc:Orion", kind="galaxy", name="Orion", names=(), ra=86.26, dec=5.07,
                     dist_pc=6.7e6, mag=15.4, source="catalogue", select=("ungc:Orion",)),
    ]
    search._mark_famous(entries, Path("/nonexistent"))
    idx = search.NameIndex(entries)
    monkeypatch.setattr(search, "_index", idx)
    yield idx
    search.reset_index()


# --- names --------------------------------------------------------------------------------------

def test_norm_ignores_spacing_case_accents_and_spells_greek():
    assert search.norm("M 42") == search.norm("m42") == "m42"
    assert search.norm("ε Indi") == search.norm("eps Indi") == search.norm("Epsilon  Indi") == "epsilonindi"
    assert search.norm("Barnard’s Star") == "barnardsstar"
    assert search.norm("Méssier") == "messier"


def _names(rows):
    return [r["name"] for r in rows]


def test_a_designation_finds_its_object_and_says_which_name_matched(index):
    (r,) = search.suggest("m42", MJD)
    assert r["id"] == "ongc:NGC1976" and r["name"] == "Orion Nebula" and r["matched"] == "M 42"
    assert r["select"] == ["ongc:NGC1976"] and r["kind"] == "nebula" and r["source"] == "catalogue"
    assert abs(r["ra"] - 83.8187) < 1e-3 and r["dist_pc"] > 0


def test_a_famous_object_comes_before_an_exact_name_of_an_obscure_one(index):
    # "Orion" is the whole name of a dwarf galaxy, but the Orion Nebula (M 42) is the one people mean
    assert _names(search.suggest("orion", MJD))[:2] == ["Orion Nebula", "Orion"]


def test_a_later_word_finds_the_name(index):
    assert "Andromeda Galaxy" in _names(search.suggest("galaxy", MJD))
    assert _names(search.suggest("nebula", MJD))[0] in ("Orion Nebula", "Crab Nebula", "Ring Nebula")


def test_an_exoplanet_sits_at_its_host_star(index):
    rows = search.suggest("trappist", MJD)
    host, planet = rows[0], next(r for r in rows if r["kind"] == "exoplanet")
    assert host["kind"] == "star" and host["select"] == ["gdr3:2635476908753563008"]
    assert planet["select"] == ["nea:TRAPPIST-1 b"] and planet["host"] == "gdr3:2635476908753563008"
    assert (planet["ra"], planet["dec"]) == (host["ra"], host["dec"])


def test_planets_are_placed_for_the_date_and_earth_is_not_offered(index, monkeypatch):
    calls = []

    def fake_ephem(mjd):
        calls.append(mjd)
        return [{"id": "ss:mars", "position": {"geo": {"ra": 158.3, "dec": 11.9, "dist_au": 1.07}}},
                {"id": "ss:earth", "position": {}}]
    monkeypatch.setattr(search.objects_live, "ephem_records", fake_ephem)
    monkeypatch.setattr(search, "_solar_mem", search.cache.TTLCache(60, maxsize=4))
    (r,) = search.suggest("mars", MJD)
    assert (r["ra"], r["dec"], r["kind"], r["select"]) == (158.3, 11.9, "planet", ["ss:mars"])
    assert abs(r["dist_pc"] - 1.07 / 206264.806) < 1e-12 and calls == [MJD]
    assert search.suggest("earth", MJD) == []
    search.suggest("mars", MJD + 0.01)          # the same hour: computed once
    assert calls == [MJD]


def test_a_substring_is_found_only_when_starts_find_too_few(index):
    assert "Crab Nebula" in _names(search.suggest("rab neb", MJD))
    assert search.suggest("", MJD) == [] and search.suggest("  ", MJD) == []


# --- Sesame ---------------------------------------------------------------------------------------

def test_a_sesame_answer_that_is_a_bundled_record_comes_back_as_that_record(index):
    s = {"name": "M 42", "ra": 83.8221, "dec": -5.3911, "otype": "HII", "aliases": ["M 42", "NGC 1976", "NAME Ori Nebula"]}
    r = search.sesame_result(s, MJD)
    assert r["id"] == "ongc:NGC1976" and r["source"] == "catalogue+sesame" and r["select"] == ["ongc:NGC1976"]
    assert r["matched"] == "Ori Nebula"   # the name SIMBAD gives it


def test_a_bundled_name_far_from_sesame_s_position_is_not_taken_for_it(index):
    s = {"name": "M 42", "ra": 200.0, "dec": 40.0, "otype": "HII", "aliases": ["NGC 1976"]}
    r = search.sesame_result(s, MJD)
    assert r["id"] == "sesame:M 42" and r["select"] == []


def test_a_sesame_star_carries_its_gaia_and_hipparcos_keys(index):
    s = {"name": "* alf Cen C", "ra": 217.43, "dec": -62.68, "plx": 768.07, "pmra": -3781.3, "pmdec": 769.8,
         "epoch": 2000.0, "otype": "BY*", "aliases": ["NAME Proxima Centauri", "HIP 70890", "Gaia DR3 5853498713190525696"]}
    r = search.sesame_result(s, MJD)
    assert r["name"] == "Proxima Centauri" and r["kind"] == "star" and r["source"] == "sesame"
    assert r["select"] == ["gdr3:5853498713190525696", "hip:70890"]
    assert abs(r["dist_pc"] - 1000 / 768.07) < 1e-9 and r["pmra"] == -3781.3


def test_otype_kinds():
    assert search._otype_kind("GlC") == "cluster" and search._otype_kind("PN") == "nebula"
    assert search._otype_kind("Sy2") == "galaxy" and search._otype_kind("EB*") == "star"
    assert search._otype_kind("**") == "star" and search._otype_kind("X") == "object" and search._otype_kind(None) == "object"


_SESAME_I = """<?xml version="1.0"?><Sesame><Target><name>vega</name><Resolver name="S=Simbad">
<otype>dS*</otype><jradeg>279.23473479</jradeg><jdedeg>38.78368896</jdedeg><plx><v>130.23</v></plx>
<oname>* alf Lyr</oname><alias>* alf Lyr</alias><alias>HIP 91262</alias><alias>NAME Vega</alias></Resolver></Target></Sesame>"""


def _stub_sesame(monkeypatch, body):
    asked = []

    async def fake_get_text(url, params=None, **kw):
        asked.append(url)
        if isinstance(body, Exception):
            raise body
        return body
    monkeypatch.setattr(catalogs, "get_text", fake_get_text)
    monkeypatch.setattr(catalogs.config, "SESAME_URLS", ("https://cds.example/cgi-bin/nph-sesame/-oxp/S",))
    monkeypatch.setattr(catalogs, "_lookup_mem", catalogs.cache.TTLCache(60, maxsize=8))
    monkeypatch.setattr(catalogs, "_lookup_miss", catalogs.cache.TTLCache(60, maxsize=8))
    return asked


def test_lookup_name_asks_for_aliases_and_remembers_a_miss(monkeypatch):
    asked = _stub_sesame(monkeypatch, _SESAME_I)
    r = asyncio.run(catalogs.lookup_name("Vega"))
    assert asked[0].startswith("https://cds.example/cgi-bin/nph-sesame/-oxpI/S?")
    assert "NAME Vega" in r["aliases"] and r["plx"] == 130.23
    asked = _stub_sesame(monkeypatch, "<Sesame><Target><name>x</name><Resolver/></Target></Sesame>")
    for _ in range(2):
        with pytest.raises(catalogs.NotFound):
            asyncio.run(catalogs.lookup_name("Orion Neb"))
    assert len(asked) == 1          # the second miss came from memory


def test_the_plain_resolver_still_asks_without_aliases(monkeypatch):
    asked = _stub_sesame(monkeypatch, _SESAME_I)
    monkeypatch.setattr(catalogs, "_resolve_mem", catalogs.cache.TTLCache(60, maxsize=8))
    r = asyncio.run(catalogs.resolve("Vega"))
    assert "/-oxp/S?" in asked[0] and "aliases" in r     # parse_sesame keeps what the answer has


def test_with_aliases_adds_the_option_once():
    assert catalogs._with_aliases("https://h/nph-sesame/-oxp/S") == "https://h/nph-sesame/-oxpI/S"
    assert catalogs._with_aliases("https://h/nph-sesame/-oxpI/SNV") == "https://h/nph-sesame/-oxpI/SNV"
    assert catalogs._with_aliases("https://h/other") == "https://h/other"


# --- SsODNet ---------------------------------------------------------------------------------------

CERES = {"id": "Ceres", "name": "Ceres", "type": "Dwarf Planet", "system": "Sun", "title": "(1) Ceres",
         "aliases": ["00001", "1", "1801 AA", "20000001"]}
LAS_VEGAS = {"id": "Las_Vegas", "name": "Las Vegas", "type": "Asteroid", "system": "Sun", "title": "(82332) Las Vegas",
             "aliases": ["1993 PF3", "20082332", "82332", "J93P03F"]}
HALLEY = {"id": "1P", "name": "1P", "type": "Comet", "system": "Sun", "title": "1P/Halley", "aliases": ["P/-11", "P/-11 Q1"]}
YR4 = {"id": "2024_YR4", "name": "2024 YR4", "type": "Asteroid", "system": "Sun", "title": "2024 YR4", "aliases": ["K24Y04R"]}
SAT = {"id": "CERES_1", "name": "CERES 1", "type": "Spacecraft", "system": "Neptune", "aliases": ["49464"]}


def test_sso_rows_use_the_skybot_ids_and_the_titles():
    assert search.sso_result(CERES) == {"id": "mp:1", "kind": "dwarf_planet", "name": "(1) Ceres", "ra": None, "dec": None,
                                        "dist_pc": None, "mag": None, "source": "ssodnet", "select": ["mp:1"], "resolve": "1"}
    assert search.sso_result(LAS_VEGAS)["id"] == "mp:82332"          # not SsODNet's 2e7 + number
    h = search.sso_result(HALLEY)
    assert (h["id"], h["kind"], h["name"], h["resolve"]) == ("comet:1P", "comet", "1P/Halley", "1P")
    assert search.sso_result(YR4)["id"] == "mp:2024 YR4"
    assert search.sso_result(SAT) is None


def test_sso_hits_that_do_not_start_with_the_query_are_dropped(monkeypatch):
    junk = {"name": "2002 TK180", "type": "Asteroid", "system": "Sun", "title": "(20065430) 2002 TK180", "aliases": ["65430"]}

    async def fake_get_text(url, params=None, **kw):
        assert params["q"] == "halley*"
        return json.dumps({"total": 3, "data": [HALLEY, junk, SAT]})
    monkeypatch.setattr(search, "get_text", fake_get_text)
    monkeypatch.setattr(search, "_sso_mem", search.cache.TTLCache(60, maxsize=4))
    rows = asyncio.run(search._ssodnet("halley"))
    assert [r["id"] for r in rows] == ["comet:1P"]


# --- lookup and place -------------------------------------------------------------------------------

def test_lookup_reports_a_failing_service_and_keeps_the_other(index, monkeypatch):
    async def sesame_down(q):
        raise UpstreamError("Sesame: timed out")

    async def sso(q):
        return [search.sso_result(CERES)]
    monkeypatch.setattr(search.catalogs, "lookup_name", sesame_down)
    monkeypatch.setattr(search, "_ssodnet", sso)
    r = asyncio.run(search.lookup("ceres", MJD))
    assert [x["id"] for x in r["results"]] == ["mp:1"] and "timed out" in r["errors"]["sesame"]


def test_lookup_not_found_is_no_row_not_an_error(index, monkeypatch):
    async def none(q):
        raise catalogs.NotFound("no")

    async def empty(q):
        return []
    monkeypatch.setattr(search.catalogs, "lookup_name", none)
    monkeypatch.setattr(search, "_ssodnet", empty)
    assert asyncio.run(search.lookup("zzz", MJD)) == {"q": "zzz", "results": [], "errors": {}}


def test_parse_resolver():
    text = json.dumps([{"Num": 1, "Name": "Ceres", "RA (deg)": 114.85, "DEC (deg)": 27.22, "Class": "MB>Middle", "VMag (mag)": 7.3},
                       {"Num": "1P", "Name": "1P/Halley", "RA (deg)": 124.6, "DEC (deg)": 2.5, "VMag (mag)": 28.1},
                       {"Num": "-", "Name": "2024 YR4", "RA (deg)": -10.0, "DEC (deg)": -20.5, "VMag (mag)": 31}])
    a, b, c = search.parse_resolver(text)
    assert (a["number"], a["name"], a["vmag"]) == (1, "Ceres", 7.3)
    assert b["number"] is None and b["name"] == "1P/Halley"
    assert c["number"] is None and c["ra"] == 350.0
    assert search.parse_resolver("") == []
    with pytest.raises(ValueError):
        search.parse_resolver('{"flag": -1, "message": "cannot open INPOP"}')


def _stub_resolver(monkeypatch, body):
    async def fake_get_text(url, params=None, **kw):
        assert params["-name"] and params["-mime"] == "json"
        return body
    monkeypatch.setattr(search, "get_text", fake_get_text)
    monkeypatch.setattr(search, "_place_mem", search.cache.TTLCache(60, maxsize=4))


def test_place_gives_the_objects_payload_id(monkeypatch):
    _stub_resolver(monkeypatch, json.dumps([{"Num": "1P", "Name": "1P/Halley", "RA (deg)": 124.6, "DEC (deg)": 2.5,
                                             "Class": "Short-period>Halley-type", "VMag (mag)": 28.1}]))
    r = asyncio.run(search.place("1P", MJD))
    assert (r["id"], r["kind"], r["select"], r["ra"]) == ("comet:1P", "comet", ["comet:1P"], 124.6)
    _stub_resolver(monkeypatch, json.dumps([{"Num": 136199, "Name": "Eris", "RA (deg)": 25.0, "DEC (deg)": -2.0, "VMag (mag)": 18.7}]))
    r = asyncio.run(search.place("Eris", MJD))
    assert (r["id"], r["kind"], r["name"]) == ("mp:136199", "dwarf_planet", "(136199) Eris")


def test_place_of_an_unknown_body_is_not_found(monkeypatch):
    _stub_resolver(monkeypatch, "")

    async def no_horizons(name, jd):
        return None
    monkeypatch.setattr(search, "_horizons_place", no_horizons)
    with pytest.raises(catalogs.NotFound):
        asyncio.run(search.place("Nonexistentium", MJD))


def test_sbdb_parsing_and_ssodnet_fallback(index, monkeypatch):
    single = json.dumps({"object": {"des": "1", "fullname": "1 Ceres (A801 AA)", "kind": "an"}})
    (r,) = search.parse_sbdb(single)
    assert (r["id"], r["kind"], r["source"], r["resolve"]) == ("mp:1", "dwarf_planet", "jpl-sbdb", "1")
    multi = json.dumps({"code": "300", "list": [{"pdes": "2688", "name": "2688 Halley"}, {"pdes": "1P", "name": "1P/Halley"}]})
    rows = search.parse_sbdb(multi)
    assert [x["id"] for x in rows] == ["mp:2688", "comet:1P"]
    assert search.parse_sbdb(json.dumps({"code": "200", "message": "specified object was not found"})) == []

    async def none(q):
        raise catalogs.NotFound("no")

    async def sso_down(q):
        raise UpstreamError("SsODNet down")

    async def sbdb_ok(q):
        return [r]

    monkeypatch.setattr(search.catalogs, "lookup_name", none)
    monkeypatch.setattr(search, "_ssodnet", sso_down)
    monkeypatch.setattr(search, "_jpl_sbdb", sbdb_ok)
    out = asyncio.run(search.lookup("ceres", MJD))
    assert out["errors"] == {} and [x["id"] for x in out["results"]] == ["mp:1"] and out["results"][0]["source"] == "jpl-sbdb"


def test_horizons_parsing_and_place_fallback(monkeypatch):
    hor_body = json.dumps({"result": (
        "Target body name: 1P/Halley {source: JPL#75}\n"
        " Date__(UT)__HR:MN:SC.fff, , , R.A._(ICRF), DEC_(ICRF), T-mag, N-mag, delta, deldot,\n"
        "$$SOE\n"
        " 2025-Nov-21 00:00:00.000, , , 125.27966, 2.47005, 25.564, 29.074, 34.723, -27.07,\n"
        "$$EOE\n"
    )})
    parsed = search.parse_horizons_ephem(hor_body)
    assert parsed["name"] == "1P/Halley" and parsed["ra"] == pytest.approx(125.27966) and parsed["vmag"] == pytest.approx(25.564)
    assert search.parse_horizons_ephem(json.dumps({"result": "No matches found."})) is None

    async def fake_get_text(url, params=None, **kw):
        if "skybot" in url:
            raise UpstreamError("SkyBoT down")
        return hor_body

    monkeypatch.setattr(search, "get_text", fake_get_text)
    monkeypatch.setattr(search, "_place_mem", search.cache.TTLCache(60, maxsize=4))
    placed = asyncio.run(search.place("1P", MJD))
    assert (placed["id"], placed["kind"], placed["source"]) == ("comet:1P", "comet", "jpl-horizons")
    assert placed["ra"] == pytest.approx(125.27966) and placed["mag"] == pytest.approx(25.564)


# --- endpoints ---------------------------------------------------------------------------------------

def test_search_endpoint(index):
    j = client.get("/api/search", params={"q": "andromeda", "mjd": MJD}).json()
    assert j["q"] == "andromeda" and j["mjd"] == MJD and j["results"][0]["id"] == "ongc:NGC0224"
    assert client.get("/api/search", params={"q": "x", "limit": 0}).status_code == 400
    assert client.get("/api/search", params={"q": "x", "mjd": 1}).status_code == 400
    assert client.get("/api/search").status_code == 422


def test_search_remote_and_place_endpoints(index, monkeypatch):
    async def fake_lookup(q, mjd):
        return {"q": q, "results": [], "errors": {"ssodnet": "HTTP 503"}}

    async def fake_place(name, mjd):
        if name == "nope":
            raise catalogs.NotFound("could not place 'nope'")
        return {"id": "mp:1", "ra": 1.0, "dec": 2.0}
    monkeypatch.setattr(search, "lookup", fake_lookup)
    monkeypatch.setattr(search, "place", fake_place)
    r = client.get("/api/search/remote", params={"q": "ceres"})
    assert r.status_code == 200 and r.json()["errors"] == {"ssodnet": "HTTP 503"}
    assert client.get("/api/search/remote", params={"q": "c"}).status_code == 422
    assert client.get("/api/search/place", params={"name": "Ceres"}).json()["id"] == "mp:1"
    assert client.get("/api/search/place", params={"name": "nope"}).status_code == 404


# --- /api/objects?keep= ------------------------------------------------------------------------------

def test_keep_survives_the_per_kind_limit(monkeypatch, tmp_path):
    import copy
    from spherex_app import config
    from spherex_app.objects import Source
    monkeypatch.setattr(config, "CACHE_DIR", tmp_path / "cache")
    base = json.loads((EXAMPLES / "cluster.json").read_text())

    def rec(i):
        r = copy.deepcopy(base)
        r["id"] = f"hr23:T{i}"
        r["position"]["ra"], r["position"]["dec"] = 10.0 + i * 0.01, 0.0
        r["render"] = {"mag": float(i)}
        return r

    async def fetch(q):
        return [rec(i) for i in range(5)]
    monkeypatch.setattr(objects, "sources", lambda: [Source("t", ("cluster",), 1, fetch, {"source": "t"})])
    p = asyncio.run(objects.build_objects(10.0, 0.0, 1.0, 60000.0, ["cluster"], limit=2))
    assert [o["id"] for o in p["objects"]] == ["hr23:T0", "hr23:T1"]
    p = asyncio.run(objects.build_objects(10.0, 0.0, 1.0, 60000.0, ["cluster"], limit=2, keep=["hr23:T4"]))
    assert [o["id"] for o in p["objects"]] == ["hr23:T0", "hr23:T4"] and p["kinds"]["cluster"]["truncated"]


def test_objects_endpoint_checks_keep():
    assert client.get("/api/objects", params={"ra": 1, "dec": 1, "keep": ",".join(f"a{i}" for i in range(9))}).status_code == 400
