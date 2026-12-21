"""Tests for localized weather (/api/weather) and IP geolocation (/api/location)."""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from spherex_app import main, weather


@pytest.fixture(autouse=True)
def _reset_weather_caches():
    weather.clear_caches()
    yield
    weather.clear_caches()


def test_classify_wmo_covers_all_seven_weather_kinds_and_precip_edges():
    assert weather.classify_wmo(0, cloud_cover=5)[0] == "clear"
    assert weather.classify_wmo(2, cloud_cover=45)[0] == "partly_cloudy"
    assert weather.classify_wmo(3, cloud_cover=92)[0] == "overcast"
    assert weather.classify_wmo(45, cloud_cover=80)[0] == "fog"
    assert weather.classify_wmo(61, cloud_cover=90, precip=1.2)[0] == "rain"
    assert weather.classify_wmo(95, cloud_cover=100, precip=5.0)[0] == "storm"
    assert weather.classify_wmo(73, cloud_cover=90, snowfall=1.2)[0] == "snow"

    # Light vs heavy intensity ordering
    _, light_rain = weather.classify_wmo(51, precip=0.2)
    _, heavy_rain = weather.classify_wmo(65, precip=7.0)
    assert light_rain < heavy_rain <= 1.0

    # Fallback on precipitation/snowfall even when WMO code is clear/missing
    assert weather.classify_wmo(0, snowfall=0.4)[0] == "snow"
    assert weather.classify_wmo(0, precip=0.8)[0] == "rain"
    assert weather.classify_wmo(None, cloud_cover=88)[0] == "overcast"


def test_extract_client_ip_handles_proxies_ports_ipv6_and_private_hosts():
    # Private/loopback hosts resolve to None so local dev queries outbound self IP
    assert weather.extract_client_ip({}, "127.0.0.1") is None
    assert weather.extract_client_ip({}, "::1") is None
    assert weather.extract_client_ip({"x-forwarded-for": "10.0.0.5, 192.168.1.10"}, "127.0.0.1") is None

    # Public IP picked from multi-hop X-Forwarded-For, stripping port / IPv6 brackets
    assert weather.extract_client_ip({"x-forwarded-for": "10.0.0.1, 8.8.8.8:443, 1.1.1.1"}, "127.0.0.1") == "8.8.8.8"
    assert weather.extract_client_ip({"x-real-ip": "[2001:4860:4860::8888]"}, "127.0.0.1") == "2001:4860:4860::8888"


def test_api_weather_validates_coords_quantizes_cache_and_normalizes(monkeypatch):
    calls = []

    async def fake_fetch(url, params=None, timeout=2.5):
        calls.append((url, params))
        return {
            "timezone": "Asia/Kolkata",
            "utc_offset_seconds": 19800,
            "current": {
                "weather_code": 61,
                "cloud_cover": 86,
                "precipitation": 1.8,
                "rain": 1.8,
                "showers": 0.0,
                "snowfall": 0.0,
                "wind_speed_10m": 16.5,
                "is_day": 1,
                "temperature_2m": 21.4,
            },
            "daily": {
                "sunrise": ["2026-12-21T07:09"],
                "sunset": ["2026-12-21T17:29"],
            },
        }

    monkeypatch.setattr(weather, "_fetch_json", fake_fetch)
    client = TestClient(main.app)

    # Validation edge cases
    assert client.get("/api/weather", params={"lat": 95, "lon": 10}).status_code == 400
    assert client.get("/api/weather", params={"lat": 10, "lon": -200}).status_code == 400

    # Nearby coordinates quantize to the same 0.1 deg cache bucket -> single upstream call
    r1 = client.get("/api/weather", params={"lat": 28.6139, "lon": 77.209})
    assert r1.status_code == 200
    body = r1.json()
    assert body["ok"] is True
    assert body["kind"] == "rain"
    assert body["isDay"] is True
    assert body["sunrise"] == "2026-12-21T07:09"
    assert body["sunset"] == "2026-12-21T17:29"

    r2 = client.get("/api/weather", params={"lat": 28.64, "lon": 77.21})
    assert r2.status_code == 200
    assert r2.json() == body
    assert len(calls) == 1


def test_api_weather_falls_back_gracefully_when_upstream_fails(monkeypatch):
    async def broken_fetch(url, params=None, timeout=2.5):
        raise RuntimeError("network unreachable")

    monkeypatch.setattr(weather, "_fetch_json", broken_fetch)
    client = TestClient(main.app)
    r = client.get("/api/weather", params={"lat": 51.5, "lon": -0.1})
    assert r.status_code == 200
    assert r.json()["ok"] is False
    assert r.json()["kind"] == "clear"


def test_api_location_failover_and_caching(monkeypatch):
    seen_urls = []

    async def failover_fetch(url, params=None, timeout=2.0):
        seen_urls.append(url)
        if "geojs.io" in url:
            raise RuntimeError("primary down")
        return {
            "success": True,
            "latitude": 35.6762,
            "longitude": 139.6503,
            "city": "Tokyo",
            "country": "Japan",
            "timezone": {"id": "Asia/Tokyo"},
        }

    monkeypatch.setattr(weather, "_fetch_json", failover_fetch)
    client = TestClient(main.app)
    r1 = client.get("/api/location", headers={"X-Forwarded-For": "8.8.4.4"})
    assert r1.status_code == 200
    data = r1.json()
    assert data["ok"] is True
    assert data["label"] == "Tokyo, Japan"
    assert data["timezone"] == "Asia/Tokyo"
    assert len(seen_urls) == 2

    # Second call for same IP hits cache
    r2 = client.get("/api/location", headers={"X-Forwarded-For": "8.8.4.4"})
    assert r2.json() == data
    assert len(seen_urls) == 2
