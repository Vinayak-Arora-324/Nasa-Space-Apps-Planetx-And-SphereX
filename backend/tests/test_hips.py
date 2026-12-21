"""HiPS tile proxy (§22.8): offline, upstream stubbed."""

import asyncio
import json
import os
import time
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from spherex_app import cache, config, hips
from spherex_app.healpix_nest import ang2pix_nest
from spherex_app.main import app

JPEG = b"\xff\xd8\xff\xe0" + b"x" * 200
PNG = b"\x89PNG\r\n\x1a\n" + b"y" * 50
HOSTS = list(config.HIPS_SURVEYS["dss2-color"]["hosts"])
URL = "/api/hips/dss2-color/Norder6/Dir0/Npix1000.jpg"


@pytest.fixture(autouse=True)
def isolated(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "CACHE_DIR", tmp_path)
    for survey in config.HIPS_SURVEYS:
        monkeypatch.delenv("SPHEREX_HIPS_HOSTS_" + survey.upper().replace("-", "_"), raising=False)
    hips.reset()
    hips._flights = cache.SingleFlight()
    yield
    hips.reset()


class Upstream:
    """Stub for hips._upstream_get: per-host behaviour by URL prefix, a log of requested URLs."""

    def __init__(self, behaviour=None):
        self.behaviour = behaviour or {}
        self.calls = []

    async def __call__(self, url):
        self.calls.append(url)
        for i, h in enumerate(HOSTS):
            if url.startswith(h + "/"):
                b = self.behaviour.get(i, (200, JPEG))
                if isinstance(b, Exception):
                    raise b
                return b
        b = self.behaviour.get("other", (200, JPEG))
        if isinstance(b, Exception):
            raise b
        return b


@pytest.fixture
def up(monkeypatch):
    u = Upstream()
    monkeypatch.setattr(hips, "_upstream_get", u)
    return u


@pytest.fixture
def http():
    return TestClient(app)


# --- validation ---------------------------------------------------------------------------------

@pytest.mark.parametrize("path,status", [
    ("/api/hips/dss2-color/Norder10/Dir0/Npix1.jpg", 400),          # above the maximum order
    ("/api/hips/dss2-color/Norder0/Dir0/Npix12.jpg", 400),          # n >= 12
    ("/api/hips/dss2-color/Norder1/Dir0/Npix48.jpg", 400),
    ("/api/hips/dss2-color/Norder6/Dir10000/Npix1000.jpg", 400),    # wrong Dir
    ("/api/hips/dss2-color/Norder6/Dir0/Npix10000.jpg", 400),       # Dir must be 10000
    ("/api/hips/dss2-color/Norder6/Dir0/Npix1000.png", 404),        # wrong format
    ("/api/hips/dss2-color/Norder-1/Dir0/Npix1.jpg", 400),
    ("/api/hips/dss2-color/Norder06/Dir0/Npix1.jpg", 400),
    ("/api/hips/dss2-color/Norderx/Dir0/Npix1.jpg", 400),
    ("/api/hips/nope/Norder1/Dir0/Npix1.jpg", 404),                 # not on the allowlist
])
def test_bad_requests_are_4xx_and_never_reach_upstream(http, up, path, status):
    assert http.get(path).status_code == status
    assert up.calls == []


@pytest.mark.parametrize("k,n", [(0, 0), (0, 11), (9, 12 * 4 ** 9 - 1), (6, 49151)])
def test_edges_are_valid(k, n):
    spec, kk, nn = hips.validate("dss2-color", str(k), str(10000 * (n // 10000)), str(n), "jpg")
    assert (kk, nn) == (k, n)


# --- hosts ------------------------------------------------------------------------------------------

def test_first_host_serves_and_headers(http, up):
    r = http.get(URL)
    assert r.status_code == 200 and r.content == JPEG
    assert r.headers["content-type"] == "image/jpeg"
    assert r.headers["cache-control"] == "public, max-age=31536000, immutable"
    assert r.headers["x-hips-host"] == "irsa.ipac.caltech.edu"
    assert len(r.headers["x-hips-fetched"]) == 10
    assert r.headers.get("content-encoding") in (None, "identity")  # never gzipped
    assert up.calls == [HOSTS[0] + "/Norder6/Dir0/Npix1000.jpg"]


def test_path_for_a_high_dir(http, up):
    http.get("/api/hips/dss2-color/Norder9/Dir1740000/Npix1747626.jpg")
    assert up.calls[0].endswith("/Norder9/Dir1740000/Npix1747626.jpg")


def test_host_order_and_failure_kinds(http, up):
    up.behaviour = {0: httpx.ReadTimeout("t"), 1: httpx.ConnectError("c"), 2: (503, b"busy"),
                    3: (404, b"<html>Page unavailable</html>")}
    r = http.get(URL)
    assert r.status_code == 200 and r.headers["x-hips-host"] == "alasky.cds.unistra.fr"
    assert [c.split("/Norder")[0] for c in up.calls] == HOSTS[:5]


def test_cds_404_html_counts_as_failure_and_next_host_is_tried(http, up):
    up.behaviour = {0: (404, b"<html>Page unavailable</html>")}
    r = http.get(URL)
    assert r.status_code == 200 and r.headers["x-hips-host"] == "skies.esac.esa.int"


def test_200_with_non_image_body_is_rejected(http, up):
    up.behaviour = {0: (200, b"<html>Maintenance</html>"), 1: (200, b"")}
    r = http.get(URL)
    assert r.headers["x-hips-host"] == "stpubdata.s3.us-east-1.amazonaws.com"
    assert r.content == JPEG


def test_png_body_is_accepted(http, up):
    up.behaviour = {0: (200, PNG)}
    assert http.get(URL).content == PNG


def test_failed_host_is_skipped_for_five_minutes(http, up, monkeypatch):
    clock = [1000.0]
    monkeypatch.setattr(hips, "_now", lambda: clock[0])
    up.behaviour = {0: (503, b"")}
    http.get(URL)
    assert len(up.calls) == 2
    up.calls.clear()
    http.get("/api/hips/dss2-color/Norder6/Dir0/Npix1001.jpg")
    assert [c.split("/Norder")[0] for c in up.calls] == [HOSTS[1]]       # host 0 not asked
    clock[0] += 301
    up.calls.clear()
    http.get("/api/hips/dss2-color/Norder6/Dir0/Npix1002.jpg")
    assert up.calls[0].startswith(HOSTS[0])                               # asked again


def test_all_hosts_down_is_204_never_5xx(http, up):
    up.behaviour = {i: [httpx.ReadTimeout("t"), (500, b""), (404, b"<html>"), httpx.ConnectError("c"),
                        (502, b""), (200, b"not an image")][i] for i in range(6)}
    r = http.get(URL)
    assert r.status_code == 204 and r.content == b""
    assert r.headers["x-upstream"] == "unavailable" and r.headers["cache-control"] == "no-store"
    # and it stays 204 (hosts skipped) rather than becoming an error
    assert http.get(URL).status_code == 204


def test_unexpected_status_is_a_failure_not_an_error(http, up):
    up.behaviour = {i: (403, b"") for i in range(6)}
    assert http.get(URL).status_code == 204


def test_env_override_replaces_the_host_list(http, up, monkeypatch):
    monkeypatch.setenv("SPHEREX_HIPS_HOSTS_DSS2_COLOR", "https://mirror.example/a/, https://m2.example/b")
    assert config.hips_hosts("dss2-color") == ("https://mirror.example/a", "https://m2.example/b")
    up.behaviour = {"other": (503, b"")}
    http.get(URL)
    assert up.calls == ["https://mirror.example/a/Norder6/Dir0/Npix1000.jpg",
                        "https://m2.example/b/Norder6/Dir0/Npix1000.jpg"]


def test_per_host_concurrency_cap(monkeypatch):
    live = peak = 0

    async def slow(url):
        nonlocal live, peak
        live += 1
        peak = max(peak, live)
        await asyncio.sleep(0.01)
        live -= 1
        return 200, JPEG

    monkeypatch.setattr(hips, "_upstream_get", slow)

    async def go():
        await asyncio.gather(*(hips.fetch_tile("dss2-color", 6, n) for n in range(30)))

    asyncio.run(go())
    assert peak == config.HIPS_PER_HOST_CONCURRENCY


# --- cache ----------------------------------------------------------------------------------------

def test_cache_hit_makes_no_upstream_request(http, up):
    assert http.get(URL).status_code == 200
    up.calls.clear()
    r = http.get(URL)
    assert r.status_code == 200 and r.content == JPEG and up.calls == []
    assert r.headers["cache-control"].endswith("immutable")
    key = cache.key_hash("dss2-color", "2019-05-07", 6, 1000)
    assert cache.get_bytes("hips", key) == JPEG


def test_hit_touches_atime_and_keeps_fetch_date_and_host(http, up):
    first = http.get(URL)
    key = cache.key_hash("dss2-color", "2019-05-07", 6, 1000)
    p = cache._path("hips", key, ".bin")
    os.utime(p, (1, 86400 * 365))  # fetched 1971-01-01, last used long ago
    hips.reset()
    r = http.get(URL)
    st = p.stat()
    assert st.st_atime > time.time() - 60 and st.st_mtime == 86400 * 365  # LRU clock moves, the fetch date does not
    assert r.headers["x-hips-host"] == first.headers["x-hips-host"] != "cache"
    assert r.headers["x-hips-fetched"] == first.headers["x-hips-fetched"]


def test_hit_without_meta_falls_back_to_mtime(http, up):
    http.get(URL)
    key = cache.key_hash("dss2-color", "2019-05-07", 6, 1000)
    cache._path("hips", hips._meta_key(key), ".bin").unlink()
    os.utime(cache._path("hips", key, ".bin"), (1, 86400 * 365))
    r = http.get(URL)
    assert r.headers["x-hips-host"] == "cache" and r.headers["x-hips-fetched"] == "1971-01-01"


def test_prune_keeps_under_cap_removing_oldest(tmp_path):
    for i in range(5):
        cache.put_bytes("hips", f"{i:02d}" + "a" * 38, bytes(100))
        os.utime(cache._path("hips", f"{i:02d}" + "a" * 38, ".bin"), (1000 + i, 1000 + i))
    cache.put_bytes("other", "zz" + "a" * 38, bytes(1000))
    freed = cache.prune("hips", 250)
    left = sorted(p.name[:2] for p in (tmp_path / "hips").glob("*/*.bin"))
    assert left == ["03", "04"] and freed == 300
    assert cache.get_bytes("other", "zz" + "a" * 38) is not None


def test_prune_after_write_at_most_once_a_minute(http, up, monkeypatch):
    clock = [5000.0]
    monkeypatch.setattr(hips, "_now", lambda: clock[0])
    calls = []
    monkeypatch.setattr(cache, "prune", lambda kind, mx: calls.append((kind, mx)) or 0)
    http.get(URL)
    http.get("/api/hips/dss2-color/Norder6/Dir0/Npix1001.jpg")
    assert calls == [("hips", 256 * 1024 * 1024)]
    clock[0] += 61
    http.get("/api/hips/dss2-color/Norder6/Dir0/Npix1002.jpg")
    assert len(calls) == 2


def test_single_flight_one_upstream_call_for_a_burst(monkeypatch):
    calls = []

    async def slow(url):
        calls.append(url)
        await asyncio.sleep(0.05)
        return 200, JPEG

    monkeypatch.setattr(hips, "_upstream_get", slow)

    async def go():
        return await asyncio.gather(*(hips.fetch_tile("dss2-color", 6, 1000) for _ in range(8)))

    tiles = asyncio.run(go())
    assert len(calls) == 1 and all(t.body == JPEG for t in tiles)


# --- HEALPix ---------------------------------------------------------------------------------------

def test_ang2pix_nest_matches_astropy_healpix_fixture():
    d = json.loads((Path(__file__).parent / "fixtures" / "healpix_nest_fixture.json").read_text())
    assert len(d["rows"]) > 300
    for k, lon, lat, n in d["rows"]:
        assert ang2pix_nest(2 ** k, lon, lat) == n, (k, lon, lat)


# --- multi-survey, properties, Allsky, Moc.fits ---------------------------------------------------

PROPS = b"obs_title = Test\nhips_order = 9\nhips_tile_format = jpeg\n"
FITS_MOC = b"SIMPLE  =                    T" + b" " * 50


def test_configured_surveys_and_non_irsa_first_for_2mass():
    assert {"dss2-color", "2mass-color", "allwise", "panstarrs-dr1", "unwise", "decals-dr10"} <= set(config.HIPS_SURVEYS)
    assert "irsa.ipac.caltech.edu" not in config.HIPS_SURVEYS["2mass-color"]["hosts"][0]
    assert config.HIPS_SURVEYS["panstarrs-dr1"]["whole_sky"] is False
    assert config.HIPS_SURVEYS["decals-dr10"]["fmt"] == "png" and config.HIPS_SURVEYS["decals-dr10"]["whole_sky"] is False


def test_properties_failover_cache_and_503_when_all_down(http, monkeypatch):
    calls = []

    async def fake(url):
        calls.append(url)
        if "alasky.cds.unistra.fr" in url:
            return 200, b"<html>maintenance</html>"
        return 200, PROPS

    monkeypatch.setattr(hips, "_upstream_get", fake)
    r = http.get("/api/hips/2mass-color/properties")
    assert r.status_code == 200 and r.content == PROPS
    assert r.headers["content-type"].startswith("text/plain")
    assert r.headers["x-hips-host"] == "skies.esac.esa.int"
    assert len(calls) == 2

    calls.clear()
    assert http.get("/api/hips/2mass-color/properties").content == PROPS
    assert calls == []  # served from cache

    assert http.get("/api/hips/nope/properties").status_code == 404

    async def all_down(url):
        return 503, b""

    monkeypatch.setattr(hips, "_upstream_get", all_down)
    r_down = http.get("/api/hips/allwise/properties")
    assert r_down.status_code == 503 and r_down.headers["x-upstream"] == "unavailable"


def test_allsky_validation_and_fetch(http, monkeypatch):
    calls = []

    async def fake(url):
        calls.append(url)
        return 200, JPEG

    monkeypatch.setattr(hips, "_upstream_get", fake)
    assert http.get("/api/hips/2mass-color/Norder4/Allsky.jpg").status_code == 400
    assert http.get("/api/hips/2mass-color/Norder3/Allsky.png").status_code == 404
    assert http.get("/api/hips/nope/Norder3/Allsky.jpg").status_code == 404
    assert calls == []

    r = http.get("/api/hips/2mass-color/Norder3/Allsky.jpg")
    assert r.status_code == 200 and r.content == JPEG and r.headers["content-type"] == "image/jpeg"
    assert calls[0].endswith("/Norder3/Allsky.jpg")


def test_moc_404_tries_next_mirror_without_marking_host_down(http, monkeypatch):
    calls = []

    async def fake(url):
        calls.append(url)
        if url.endswith("/Moc.fits"):
            if "alasky.cds.unistra.fr" in url:
                return 404, b"not found"
            return 200, FITS_MOC
        return 200, JPEG

    monkeypatch.setattr(hips, "_upstream_get", fake)
    r = http.get("/api/hips/panstarrs-dr1/Moc.fits")
    assert r.status_code == 200 and r.content == FITS_MOC and r.headers["x-hips-host"] == "alaskybis.cds.unistra.fr"
    assert len(calls) == 2

    # First host was NOT marked down by Moc.fits 404, so it still serves tiles
    calls.clear()
    rt = http.get("/api/hips/panstarrs-dr1/Norder3/Dir0/Npix10.jpg")
    assert rt.status_code == 200 and rt.headers["x-hips-host"] == "alasky.cds.unistra.fr"


def test_partial_sky_survey_404_does_not_poison_host(http, monkeypatch):
    calls = []

    async def fake(url):
        calls.append(url)
        return (404, b"") if "Npix0.jpg" in url else (200, JPEG)

    monkeypatch.setattr(hips, "_upstream_get", fake)
    r1 = http.get("/api/hips/panstarrs-dr1/Norder3/Dir0/Npix0.jpg")
    assert r1.status_code == 204 and len(calls) == 1  # stopped on 404 without trying fallback or marking down
    r2 = http.get("/api/hips/panstarrs-dr1/Norder3/Dir0/Npix1.jpg")
    assert r2.status_code == 200 and r2.headers["x-hips-host"] == "alasky.cds.unistra.fr"
