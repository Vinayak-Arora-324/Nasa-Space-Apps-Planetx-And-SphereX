"""Catalogue queries run in the background: shared, cached, failure-limited, never cancelled by waiters."""
import asyncio

import httpx
import pytest

from spherex_app import archive, catalogs, config
from spherex_app.archive import UpstreamError

ROW = {"source_id": "1", "ra": "10.0", "dec": "20.0", "pmra": "", "pmdec": "",
       "parallax": "", "phot_g_mean_mag": "12.0"}
FIELD = (10.0, 20.0, 0.1)


@pytest.fixture(autouse=True)
def _isolate(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "CACHE_DIR", tmp_path / "cache")
    catalogs._inflight.clear()
    catalogs._failed.clear()
    yield
    catalogs._inflight.clear()
    catalogs._failed.clear()


def _fake_tap(monkeypatch, delay=0.0, exc=None):
    calls = []

    async def fake(url, adql, *, irsa, what, **kw):
        calls.append(kw)
        await asyncio.sleep(delay)
        if exc is not None:
            raise exc
        return [dict(ROW)]

    async def fake_vizier(url, params=None, **kw):
        if exc is not None:
            raise exc
        return ""

    monkeypatch.setattr(catalogs, "tap_csv", fake)
    monkeypatch.setattr(catalogs, "get_text", fake_vizier)
    return calls


def test_cold_cache_starts_one_query_then_serves_from_disk(monkeypatch):
    calls = _fake_tap(monkeypatch, delay=0.05)

    async def run():
        assert await catalogs.prior_catalog("gaia", *FIELD, wait=0) is None
        task = catalogs._inflight[catalogs._catalog_key("gaia", *FIELD)]
        await task
        assert catalogs.cached_catalog("gaia", *FIELD)[0]["id"] == "1"
        rows = await catalogs.prior_catalog("gaia", *FIELD, wait=0)
        assert rows[0]["mag"] == 12.0
    asyncio.run(run())
    assert len(calls) == 1


def test_concurrent_callers_share_one_query(monkeypatch):
    calls = _fake_tap(monkeypatch, delay=0.1)

    async def run():
        return await asyncio.gather(
            catalogs.prior_catalog("gaia", *FIELD, wait=None),
            catalogs.prior_catalog("gaia", *FIELD, wait=None))
    a, b = asyncio.run(run())
    assert len(calls) == 1
    assert a == b and a[0]["id"] == "1"


def test_timeout_does_not_cancel_the_query(monkeypatch):
    calls = _fake_tap(monkeypatch, delay=0.2)

    async def run():
        assert await catalogs.prior_catalog("gaia", *FIELD, wait=0.01) is None
        await catalogs._inflight[catalogs._catalog_key("gaia", *FIELD)]
        return catalogs.cached_catalog("gaia", *FIELD)
    cached = asyncio.run(run())
    assert len(calls) == 1
    assert cached is not None and cached[0]["id"] == "1"


def test_failure_is_remembered_then_retried_after_ttl(monkeypatch):
    calls = _fake_tap(monkeypatch, exc=UpstreamError("boom"))

    async def run():
        assert await catalogs.prior_catalog("catwise", *FIELD, wait=None) is None
        assert catalogs.recently_failed("catwise", *FIELD)
        # within the failure TTL: no new query
        assert await catalogs.prior_catalog("catwise", *FIELD, wait=None) is None
        assert len(calls) == 1
        # ignore_failures: queries again and surfaces the error
        with pytest.raises(UpstreamError):
            await catalogs.prior_catalog("catwise", *FIELD, wait=None, ignore_failures=True)
        assert len(calls) == 2
        # TTL of zero: the failure has expired, so it is retried
        monkeypatch.setattr(config, "CATALOG_FAIL_TTL_S", 0)
        assert not catalogs.recently_failed("catwise", *FIELD)
        assert await catalogs.prior_catalog("catwise", *FIELD, wait=None) is None
        assert len(calls) == 3
    asyncio.run(run())


def test_tap_receives_catalog_timeout_and_attempts(monkeypatch):
    calls = _fake_tap(monkeypatch)

    async def run():
        await catalogs.catalog("gaia", *FIELD)
    asyncio.run(run())
    assert calls == [{"timeout": config.CATALOG_READ_TIMEOUT_S,
                      "attempts": config.CATALOG_RETRY_ATTEMPTS}]


class _FakeResponse:
    content = b"ok"
    text = "ok"
    status_code = 200


class _FakeClient:
    def __init__(self):
        self.kw = None

    async def get(self, url, params=None, **kw):
        self.kw = kw
        return _FakeResponse()


def test_get_text_passes_per_request_timeout(monkeypatch):
    fake = _FakeClient()
    monkeypatch.setattr(archive, "client", lambda: fake)

    assert asyncio.run(archive.get_text("http://x", timeout=5.0)) == "ok"
    t = fake.kw["timeout"]
    assert isinstance(t, httpx.Timeout) and t.read == 5.0
    assert t.connect == config.HTTP_CONNECT_TIMEOUT_S

    asyncio.run(archive.get_text("http://x"))
    assert "timeout" not in fake.kw


_VIZIER_GAIA = """# VizieR
Source\tRA_ICRS\tDE_ICRS\tpmRA\tpmDE\tPlx\tGmag
\tdeg\tdeg\tmas/yr\tmas/yr\tmas\tmag
----\t----\t----\t----\t----\t----\t----
3017364063330718080\t083.81861966630\t-05.38969608473\t2.262\t0.994\t2.5014\t4.960960
"""

_VIZIER_CATWISE = """# VizieR
Name\tRA_ICRS\tDE_ICRS\tpmRA\tpmDE\tW1mproPM\tW2mproPM\tMJD
\tdeg\tdeg\tarcsec/yr\tarcsec/yr\tmag\tmag\td
----\t----\t----\t----\t----\t----\t----\t----
J085508.34-071439.2\t133.7847629\t-07.2442457\t-7.95043\t0.81221\t17.966\t13.820\t57104.762546
"""


def test_parse_vizier_tsv_handles_rows_empty_and_errors():
    rows = catalogs.parse_vizier_tsv(_VIZIER_CATWISE)
    assert len(rows) == 1 and rows[0]["Name"] == "J085508.34-071439.2" and rows[0]["pmRA"] == "-7.95043"
    assert catalogs.parse_vizier_tsv("# empty cone\n\n") == []
    with pytest.raises(UpstreamError, match="error page"):
        catalogs.parse_vizier_tsv("<html><title>503 Down</title></html>")
    with pytest.raises(UpstreamError, match="unexpected response"):
        catalogs.parse_vizier_tsv("not a tsv table\nno dashes here\n")


def test_gaia_fails_over_esa_ari_gavo_to_vizier(monkeypatch):
    seen = []

    async def tap_down(url, adql, *, irsa, what, **kw):
        seen.append(("tap", url, adql, kw.get("extra")))
        raise UpstreamError(f"{what} down")

    async def vizier(url, params=None, **kw):
        seen.append(("vizier", url, params))
        if "cfa" in url:
            raise UpstreamError("CfA down")
        return _VIZIER_GAIA

    monkeypatch.setattr(catalogs, "tap_csv", tap_down)
    monkeypatch.setattr(catalogs, "get_text", vizier)
    rows = asyncio.run(catalogs.catalog("gaia", *FIELD))
    assert len(rows) == 1
    assert rows[0]["id"] == "3017364063330718080"
    assert rows[0]["ra"] == pytest.approx(83.8186196663)
    assert rows[0]["pmra"] == pytest.approx(2.262) and rows[0]["plx"] == pytest.approx(2.5014)
    assert rows[0]["mag"] == pytest.approx(4.96096) and rows[0]["epoch"] == 2016.0
    assert [s[1] for s in seen[:3]] == [config.GAIA_TAP_SYNC, config.ARI_TAP_SYNC, config.GAVO_TAP_SYNC]
    assert "gaia.dr3lite" in seen[2][2]
    assert "vizier.cfa.harvard.edu" in seen[3][1] and "vizier.idia.ac.za" in seen[4][1]


def test_gaia_stops_at_ari_when_esa_fails_and_ari_answers(monkeypatch):
    seen = []

    async def fake_tap(url, adql, *, irsa, what, **kw):
        seen.append(url)
        if url == config.GAIA_TAP_SYNC:
            raise UpstreamError("ESA down")
        return [dict(ROW)]

    monkeypatch.setattr(catalogs, "tap_csv", fake_tap)
    rows = asyncio.run(catalogs.catalog("gaia", *FIELD))
    assert seen == [config.GAIA_TAP_SYNC, config.ARI_TAP_SYNC]
    assert rows[0]["id"] == "1"


def test_catwise_fails_over_irsa_to_vizier_and_scales_pm(monkeypatch):
    seen = []

    async def irsa_down(url, adql, *, irsa, what, **kw):
        seen.append(("tap", url, irsa))
        raise UpstreamError("IRSA TAP down")

    async def vizier(url, params=None, **kw):
        seen.append(("vizier", url, params))
        return _VIZIER_CATWISE

    monkeypatch.setattr(catalogs, "tap_csv", irsa_down)
    monkeypatch.setattr(catalogs, "get_text", vizier)
    rows = asyncio.run(catalogs.catalog("catwise", *FIELD))
    assert seen[0] == ("tap", config.IRSA_TAP_SYNC, True)
    assert "vizier.cfa.harvard.edu" in seen[1][1] and seen[1][2]["-source"] == "II/365/catwise"
    assert seen[1][2]["-c"] == "10.0000000 +20.0000000"
    assert len(rows) == 1
    assert rows[0]["id"] == "J085508.34-071439.2"
    assert rows[0]["pmra"] == pytest.approx(-7950.43) and rows[0]["pmdec"] == pytest.approx(812.21)
    assert rows[0]["mag"] == pytest.approx(13.820) and rows[0]["epoch"] == pytest.approx(2015.2232, abs=1e-4)


_VIZIER_2MASS = """# VizieR
2MASS\tRAJ2000\tDEJ2000\tJmag\tHmag\tKmag\tJD
\tdeg\tdeg\tmag\tmag\tmag\td
----\t----\t----\t----\t----\t----\t----
08551128-0715279\t133.797019\t-07.257765\t12.360\t12.077\t12.035\t2451175.8330
"""


def test_2mass_fails_over_irsa_to_vizier(monkeypatch):
    seen = []

    async def irsa_down(url, adql, *, irsa, what, **kw):
        seen.append(("tap", url, adql))
        raise UpstreamError("IRSA down")

    async def vizier(url, params=None, **kw):
        seen.append(("vizier", url, params))
        return _VIZIER_2MASS

    monkeypatch.setattr(catalogs, "tap_csv", irsa_down)
    monkeypatch.setattr(catalogs, "get_text", vizier)
    rows = asyncio.run(catalogs.catalog("2mass", *FIELD))
    assert seen[0][1] == config.IRSA_TAP_SYNC and "fp_psc" in seen[0][2]
    assert seen[1][2]["-source"] == "II/246/out"
    assert len(rows) == 1
    assert rows[0]["id"] == "08551128-0715279"
    assert (rows[0]["j_mag"], rows[0]["h_mag"], rows[0]["k_mag"], rows[0]["mag"]) == (12.36, 12.077, 12.035, 12.035)
    assert rows[0]["epoch"] == pytest.approx(1998.9893, abs=1e-3)
