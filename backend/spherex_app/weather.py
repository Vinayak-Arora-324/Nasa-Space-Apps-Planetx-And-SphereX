"""Localized weather (Open-Meteo) and IP geolocation fallback with in-memory TTL caching."""
from __future__ import annotations

import ipaddress
import logging
import math
from typing import Any

import httpx

from . import cache, config

log = logging.getLogger("spherex_app.weather")

_client: httpx.AsyncClient | None = None
_weather_cache = cache.TTLCache(config.WEATHER_TTL_S)
_weather_flight = cache.SingleFlight()
_ipgeo_cache = cache.TTLCache(config.IPGEO_TTL_S)
_ipgeo_flight = cache.SingleFlight()

WEATHER_KINDS = ("clear", "partly_cloudy", "overcast", "fog", "rain", "storm", "snow")

_STORM_CODES = {95, 96, 99}
_SNOW_CODES = {71, 73, 75, 77, 85, 86}
_RAIN_CODES = {51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82}
_FOG_CODES = {45, 48}
_HEAVY_CODES = {55, 57, 65, 67, 75, 82, 86, 96, 99}
_LIGHT_CODES = {51, 56, 61, 71, 77, 80, 85}


def _http() -> httpx.AsyncClient:
    global _client
    if _client is None:
        _client = httpx.AsyncClient(
            timeout=httpx.Timeout(max(config.WEATHER_TIMEOUT_S, config.IPGEO_TIMEOUT_S), connect=2.0),
            headers={"User-Agent": config.USER_AGENT},
            follow_redirects=True,
            limits=httpx.Limits(max_connections=16, max_keepalive_connections=8),
        )
    return _client


async def close() -> None:
    global _client
    if _client is not None:
        await _client.aclose()
        _client = None


def clear_caches() -> None:
    """Reset in-memory caches (used by tests)."""
    global _weather_cache, _ipgeo_cache
    _weather_cache = cache.TTLCache(config.WEATHER_TTL_S)
    _ipgeo_cache = cache.TTLCache(config.IPGEO_TTL_S)


def _num(val: Any, default: float = 0.0) -> float:
    try:
        v = float(val)
        return v if math.isfinite(v) else default
    except (TypeError, ValueError):
        return default


def classify_wmo(wmo: int | None, cloud_cover: float = 0.0, precip: float = 0.0, snowfall: float = 0.0) -> tuple[str, float]:
    """Map WMO weather code + cloud/precipitation readings to (kind, intensity in [0, 1])."""
    code = int(wmo) if wmo is not None and math.isfinite(float(wmo)) else -1
    cloud = max(0.0, min(100.0, _num(cloud_cover)))
    pr = max(0.0, _num(precip))
    sn = max(0.0, _num(snowfall))

    if code in _STORM_CODES:
        base = 0.95 if code in _HEAVY_CODES else 0.78
        return "storm", min(1.0, max(base, min(1.0, pr / 8.0)))
    if code in _SNOW_CODES or sn > 0.05:
        base = 0.9 if code in _HEAVY_CODES else 0.42 if code in _LIGHT_CODES else 0.65
        return "snow", min(1.0, max(base, min(1.0, sn / 3.0)))
    if code in _RAIN_CODES or pr > 0.15:
        base = 0.92 if code in _HEAVY_CODES else 0.38 if code in _LIGHT_CODES else 0.65
        return "rain", min(1.0, max(base, min(1.0, pr / 6.0)))
    if code in _FOG_CODES:
        return "fog", 0.85 if code == 48 else 0.65
    if code == 3 or cloud >= 80.0:
        return "overcast", max(0.75, cloud / 100.0)
    if code in (1, 2) or cloud >= 25.0:
        return "partly_cloudy", max(0.25, min(0.79, cloud / 100.0))
    return "clear", max(0.0, min(0.24, cloud / 100.0))


def _fallback_weather() -> dict[str, Any]:
    return {
        "ok": False,
        "kind": "clear",
        "wmo": 0,
        "intensity": 0.0,
        "cloudCover": 0.0,
        "windSpeed": 0.0,
        "precip": 0.0,
        "tempC": None,
        "isDay": None,
        "timezone": None,
        "utcOffsetSeconds": None,
        "sunrise": None,
        "sunset": None,
    }


def normalize_open_meteo(data: dict[str, Any]) -> dict[str, Any]:
    """Normalize an Open-Meteo /v1/forecast response into our compact weather payload."""
    cur = data.get("current") if isinstance(data, dict) else None
    if not isinstance(cur, dict):
        return _fallback_weather()
    wmo_raw = cur.get("weather_code")
    wmo = int(wmo_raw) if isinstance(wmo_raw, (int, float)) and math.isfinite(wmo_raw) else 0
    cloud = max(0.0, min(100.0, _num(cur.get("cloud_cover"), 0.0)))
    precip = max(0.0, _num(cur.get("precipitation"), 0.0), _num(cur.get("rain"), 0.0) + _num(cur.get("showers"), 0.0))
    snowfall = max(0.0, _num(cur.get("snowfall"), 0.0))
    wind = max(0.0, _num(cur.get("wind_speed_10m"), 0.0))
    temp = cur.get("temperature_2m")
    temp_c = round(float(temp), 1) if isinstance(temp, (int, float)) and math.isfinite(temp) else None
    is_day_raw = cur.get("is_day")
    is_day = bool(is_day_raw) if is_day_raw in (0, 1, True, False) else None

    daily = data.get("daily") if isinstance(data.get("daily"), dict) else {}
    sr_list = daily.get("sunrise") if isinstance(daily.get("sunrise"), list) else []
    ss_list = daily.get("sunset") if isinstance(daily.get("sunset"), list) else []
    sunrise = str(sr_list[0]) if sr_list and sr_list[0] else None
    sunset = str(ss_list[0]) if ss_list and ss_list[0] else None

    kind, intensity = classify_wmo(wmo, cloud, precip, snowfall)
    tz = data.get("timezone")
    off = data.get("utc_offset_seconds")
    return {
        "ok": True,
        "kind": kind,
        "wmo": wmo,
        "intensity": round(intensity, 3),
        "cloudCover": round(cloud, 1),
        "windSpeed": round(wind, 1),
        "precip": round(precip, 2),
        "tempC": temp_c,
        "isDay": is_day,
        "timezone": str(tz) if isinstance(tz, str) and tz else None,
        "utcOffsetSeconds": int(off) if isinstance(off, (int, float)) and math.isfinite(off) else None,
        "sunrise": sunrise,
        "sunset": sunset,
    }


async def _fetch_json(url: str, params: dict[str, Any] | None = None, timeout: float = 2.5) -> dict[str, Any]:
    r = await _http().get(url, params=params, timeout=timeout)
    r.raise_for_status()
    data = r.json()
    if not isinstance(data, dict):
        raise ValueError("expected JSON object")
    return data


async def get_weather(lat: float, lon: float) -> dict[str, Any]:
    """Return localized current weather + today's sunrise/sunset, cached at 0.1 deg resolution."""
    qlat = round(lat, 1)
    qlon = round(lon, 1)
    key = (qlat, qlon)
    if (hit := _weather_cache.get(key)) is not None:
        return hit

    async def load() -> dict[str, Any]:
        params = {
            "latitude": f"{qlat:.1f}",
            "longitude": f"{qlon:.1f}",
            "current": "weather_code,cloud_cover,precipitation,rain,showers,snowfall,wind_speed_10m,is_day,temperature_2m",
            "daily": "sunrise,sunset",
            "forecast_days": 1,
            "timezone": "auto",
        }
        try:
            raw = await _fetch_json(config.WEATHER_URL, params=params, timeout=config.WEATHER_TIMEOUT_S)
            out = normalize_open_meteo(raw)
        except Exception as e:  # noqa: BLE001
            log.debug("weather fetch failed for (%s, %s): %s", qlat, qlon, e)
            return _fallback_weather()
        if out.get("ok"):
            _weather_cache.put(key, out)
        return out

    return await _weather_flight.run(key, load)


def _is_public_ip(ip_str: str) -> bool:
    try:
        addr = ipaddress.ip_address(ip_str)
    except ValueError:
        return False
    return bool(addr.is_global)


def extract_client_ip(headers: dict[str, str] | Any, client_host: str | None) -> str | None:
    """Return a public client IP string from proxy headers/client_host, or None for local/private hosts."""
    candidates: list[str] = []
    xff = headers.get("x-forwarded-for") or headers.get("X-Forwarded-For") or ""
    if xff:
        candidates.extend(part.strip() for part in str(xff).split(",") if part.strip())
    xri = headers.get("x-real-ip") or headers.get("X-Real-IP") or ""
    if xri:
        candidates.append(str(xri).strip())
    if client_host:
        candidates.append(str(client_host).strip())

    for cand in candidates:
        # Strip optional port on IPv4 or brackets on IPv6
        cleaned = cand.strip()
        if cleaned.startswith("[") and "]" in cleaned:
            cleaned = cleaned[1 : cleaned.index("]")]
        elif cleaned.count(":") == 1 and "." in cleaned:
            cleaned = cleaned.split(":", 1)[0]
        if _is_public_ip(cleaned):
            return cleaned
    return None


def _normalize_ipgeo(data: dict[str, Any]) -> dict[str, Any] | None:
    if not isinstance(data, dict):
        return None
    if data.get("success") is False:
        return None
    lat = _num(data.get("latitude"), math.nan)
    lon = _num(data.get("longitude"), math.nan)
    if not (math.isfinite(lat) and math.isfinite(lon) and -90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0):
        return None
    city = str(data.get("city") or "").strip()
    region = str(data.get("region") or "").strip()
    country = str(data.get("country") or data.get("country_name") or "").strip()
    parts = [p for p in (city, country if country and country != city else region) if p]
    label = ", ".join(parts) if parts else f"{abs(lat):.2f}° {'N' if lat >= 0 else 'S'}, {abs(lon):.2f}° {'E' if lon >= 0 else 'W'}"
    tz_raw = data.get("timezone")
    tz = tz_raw.get("id") if isinstance(tz_raw, dict) else tz_raw
    return {
        "ok": True,
        "lat": round(lat, 4),
        "lon": round(lon, 4),
        "label": label,
        "city": city or None,
        "country": country or None,
        "timezone": str(tz) if isinstance(tz, str) and tz else None,
    }


def _ipgeo_urls(ip: str | None) -> list[str]:
    base = config.IPGEO_URL.rstrip("/")
    urls = [f"{base}/{ip}.json" if ip else f"{base}.json"] if base.endswith("/geo") else [f"{base}/{ip}" if ip else base]
    fallback = config.IPGEO_FALLBACK_URL.rstrip("/")
    if fallback:
        urls.append(f"{fallback}/{ip}" if ip else f"{fallback}/")
    return urls


async def get_ip_location(ip: str | None) -> dict[str, Any]:
    """Resolve approximate city/lat/lon for a public IP (or local outbound IP if ip is None)."""
    key = ip or "self"
    if (hit := _ipgeo_cache.get(key)) is not None:
        return hit

    async def load() -> dict[str, Any]:
        for url in _ipgeo_urls(ip):
            try:
                raw = await _fetch_json(url, timeout=config.IPGEO_TIMEOUT_S)
                norm = _normalize_ipgeo(raw)
                if norm:
                    _ipgeo_cache.put(key, norm)
                    return norm
            except Exception as e:  # noqa: BLE001
                log.debug("ipgeo fetch failed (%s): %s", url, e)
        return {"ok": False}

    return await _ipgeo_flight.run(key, load)
