"""Offline tests for broadband SED reference photometry (/api/sed) and multi-source cross-verification (/api/verify)."""
from __future__ import annotations

import asyncio

import pytest
from fastapi.testclient import TestClient

from spherex_app import config, movers, verify
from spherex_app.archive import UpstreamError
from spherex_app.main import app

client = TestClient(app)


@pytest.fixture(autouse=True)
def _isolated(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "CACHE_DIR", tmp_path / "cache")


def test_vega_mag_to_mjy_zero_points():
    flux, err = verify.vega_mag_to_mjy(0.0, 1594.0, 0.0)
    assert flux == pytest.approx(1594000.0) and err == pytest.approx(0.0)
    # 10 mag = 1e-4 factor -> 159.4 mJy; 0.1 mag error -> ~9.21% flux error
    f10, e10 = verify.vega_mag_to_mjy(10.0, 1594.0, 0.1)
    assert f10 == pytest.approx(159.4, rel=1e-6)
    assert e10 == pytest.approx(159.4 * 0.1 * verify.LN10_OVER_2_5, rel=1e-6)


def test_sed_points_from_rows_selects_closest_and_flags_spherex_overlap():
    tm = [
        {"2MASS": "far", "RAJ2000": "10.01", "DEJ2000": "20.0", "Jmag": "10.0", "e_Jmag": "0.02",
         "Hmag": "9.8", "e_Hmag": "0.02", "Kmag": "9.7", "e_Kmag": "0.02"},
        {"2MASS": "near", "RAJ2000": "10.0001", "DEJ2000": "20.0", "Jmag": "12.0", "e_Jmag": "0.03",
         "Hmag": "11.5", "e_Hmag": "0.03", "Kmag": "11.2", "e_Kmag": "0.02"},
    ]
    wise = [
        {"AllWISE": "J0040", "RAJ2000": "10.0002", "DEJ2000": "20.0",
         "W1mag": "11.1", "e_W1mag": "0.02", "W2mag": "11.0", "e_W2mag": "0.02",
         "W3mag": "10.5", "e_W3mag": "0.1", "W4mag": "8.5", "e_W4mag": ""},
    ]
    pts = verify.sed_points_from_rows(10.0, 20.0, tm, wise, max_arcsec=6.0)
    bands = [p["band"] for p in pts]
    assert bands == ["J", "H", "Ks", "W1", "W2", "W3", "W4"]
    assert all(p["id"] == "near" for p in pts if p["catalog"] == "2MASS")
    assert [p["band"] for p in pts if p["in_spherex"]] == ["J", "H", "Ks", "W1", "W2"]
    assert [p["band"] for p in pts if not p["in_spherex"]] == ["W3", "W4"]


def test_fetch_sed_partial_failure_and_endpoint(monkeypatch):
    async def tm_ok(ra, dec, r_deg):
        return [{"2MASS": "A", "RAJ2000": str(ra), "DEJ2000": str(dec),
                 "Jmag": "12.0", "e_Jmag": "0.02", "Hmag": "11.5", "e_Hmag": "0.02", "Kmag": "11.0", "e_Kmag": "0.02"}]

    async def wise_down(ra, dec, r_deg):
        raise UpstreamError("AllWISE down")

    monkeypatch.setattr(verify, "_fetch_2mass_sed", tm_ok)
    monkeypatch.setattr(verify, "_fetch_allwise_sed", wise_down)
    r = client.get("/api/sed", params={"ra": 133.795, "dec": -7.245})
    assert r.status_code == 200
    j = r.json()
    assert [p["band"] for p in j["points"]] == ["J", "H", "Ks"]
    assert j["sources"]["2mass"]["status"] == "ok" and j["sources"]["allwise"]["status"] == "error"
    assert client.get("/api/sed", params={"ra": 10, "dec": 10, "radius_arcsec": 200}).status_code == 400


def test_verify_position_reports_movers_variables_blends_saturation_and_red_colour(monkeypatch):
    async def fake_movers(ra, dec, r_deg, jd):
        return ([{"name": "Ceres", "number": 1, "class": "MB", "vmag": 8.2, "ra": ra, "dec": dec,
                  "dra": 30.0, "ddec": -10.0}], "jpl-sbident")

    async def fake_vsx(ra, dec, r_deg):
        return [{"Name": "R Dra", "RAJ2000": str(ra), "DEJ2000": str(dec), "Type": "M", "max": "6.7", "min": "13.2", "Period": "246.1"}]

    async def fake_gvar(ra, dec, r_deg):
        return [{"Source": "1648328016354496384", "RA_ICRS": str(ra), "DE_ICRS": str(dec), "Class": "LPV", "ClassSc": "0.96"}]

    async def fake_2mass(ra, dec, r_deg):
        return [
            {"2MASS": "S1", "RAJ2000": str(ra), "DEJ2000": str(dec), "Jmag": "7.5", "Hmag": "7.1", "Kmag": "6.9"},
            {"2MASS": "S2", "RAJ2000": str(ra + 0.001), "DEJ2000": str(dec), "Jmag": "14.0", "Hmag": "13.5", "Kmag": "13.2"},
        ]

    async def fake_wise(ra, dec, r_deg):
        return [{"AllWISE": "W1", "RAJ2000": str(ra), "DEJ2000": str(dec), "W1mag": "15.0", "W2mag": "13.6", "W3mag": "11.0", "W4mag": "8.5"}]

    async def fake_ps1(ra, dec, r_deg):
        return [{"objID": "101", "RAJ2000": str(ra), "DEJ2000": str(dec), "gmag": "18.1", "rmag": "17.2", "imag": "16.5"}]

    monkeypatch.setattr(movers, "known_cone_with_fallback", fake_movers)
    monkeypatch.setattr(verify, "_fetch_vsx", fake_vsx)
    monkeypatch.setattr(verify, "_fetch_gaia_var", fake_gvar)
    monkeypatch.setattr(verify, "_fetch_2mass_sed", fake_2mass)
    monkeypatch.setattr(verify, "_fetch_allwise_sed", fake_wise)
    monkeypatch.setattr(verify, "_fetch_ps1", fake_ps1)

    r = client.get("/api/verify", params={"ra": 248.175, "dec": 66.7544, "mjd": 60800.0})
    assert r.status_code == 200
    j = r.json()
    assert j["known_movers"][0]["name"] == "Ceres" and j["sources"]["movers"]["provider"] == "jpl-sbident"
    assert len(j["variables"]) == 2
    assert {s["catalog"] for s in j["deep_sources"]} == {"2MASS", "AllWISE", "Pan-STARRS DR1"}
    assert len(j["sed_points"]) == 7
    lim = " ".join(j["limitations"])
    assert "saturate" in lim and "blend" in lim and "Known variable" in lim and "solar-system" in lim and "W1−W2" in lim


def test_verify_position_south_of_ps1_footprint_skips_ps1(monkeypatch):
    async def empty(*a):
        return []

    async def empty_movers(*a):
        return [], "skybot"

    async def ps1_never(*a):
        raise AssertionError("PS1 must not be queried at dec <= -30")

    monkeypatch.setattr(movers, "known_cone_with_fallback", empty_movers)
    monkeypatch.setattr(verify, "_fetch_vsx", empty)
    monkeypatch.setattr(verify, "_fetch_gaia_var", empty)
    monkeypatch.setattr(verify, "_fetch_2mass_sed", empty)
    monkeypatch.setattr(verify, "_fetch_allwise_sed", empty)
    monkeypatch.setattr(verify, "_fetch_ps1", ps1_never)

    out = asyncio.run(verify.verify_position(90.0, -66.56, mjd=60800.0))
    assert out["sources"]["ps1"]["status"] == "out_of_footprint"
    assert any("Pan-STARRS DR1" in note for note in out["limitations"])
