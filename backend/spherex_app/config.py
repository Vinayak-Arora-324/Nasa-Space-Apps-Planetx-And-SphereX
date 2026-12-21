"""All endpoints and tunables in one place (environment-variable overridable)."""
from __future__ import annotations

import os
from pathlib import Path

REPO_ROOT, _env = Path(__file__).resolve().parents[2], os.environ.get
_int = lambda k, d: int(_env(k, str(d)))
_flt = lambda k, d: float(_env(k, str(d)))

CACHE_DIR = Path(_env("SPHEREX_CACHE_DIR", str(REPO_ROOT / ".cache")))
FRONTEND_DIR = Path(_env("SPHEREX_FRONTEND_DIR", str(REPO_ROOT / "frontend")))
OBJECTS_DIR = Path(_env("SPHEREX_OBJECTS_DIR", str(FRONTEND_DIR / "data" / "objects")))

IRSA_BASE = _env("SPHEREX_IRSA_BASE", "https://irsa.ipac.caltech.edu")
IRSA_TAP_SYNC = IRSA_BASE + "/TAP/sync"
S3_BASE = _env("SPHEREX_S3_BASE", "https://nasa-irsa-spherex.s3.amazonaws.com/")
URI_S3_STRIP_PREFIX = "ibe/data/spherex/"
SESAME_URL = _env("SPHEREX_SESAME_URL", "https://cds.unistra.fr/cgi-bin/nph-sesame/-oxp/SNV")
SESAME_MIRRORS = tuple(u.strip() for u in _env(
    "SPHEREX_SESAME_MIRRORS",
    "https://vizier.cfa.harvard.edu/viz-bin/nph-sesame/-oxp/SNV,"
    "https://vizier.idia.ac.za/viz-bin/nph-sesame/-oxp/SNV").split(",") if u.strip())
SESAME_URLS = (SESAME_URL, *SESAME_MIRRORS)

VIZIER_HOSTS = tuple(h.strip() for h in _env(
    "SPHEREX_VIZIER_HOSTS",
    "vizier.cfa.harvard.edu,vizier.idia.ac.za,vizier.cds.unistra.fr").split(",") if h.strip())

HIPS_SURVEYS = {
    "dss2-color": dict(
        max_order=9, fmt="jpg", content_type="image/jpeg", release="2019-05-07", whole_sky=True,
        hosts=("https://irsa.ipac.caltech.edu/data/hips/CDS/DSS2/color", "https://skies.esac.esa.int/DSSColor",
               "https://stpubdata.s3.us-east-1.amazonaws.com/mast/skybackgrounds/DSSColor",
               "https://casda.csiro.au/hips/DSS2/color", "https://alasky.cds.unistra.fr/DSS/DSSColor",
               "https://alaskybis.cds.unistra.fr/DSS/DSSColor")),
    "2mass-color": dict(
        max_order=9, fmt="jpg", content_type="image/jpeg", release="2024-10-09", whole_sky=True,
        hosts=("https://alasky.cds.unistra.fr/2MASS/Color", "https://skies.esac.esa.int/2MASSColor",
               "https://casda.csiro.au/hips/2MASS/Color",
               "https://irsa.ipac.caltech.edu/data/hips/CDS/2MASS/Color",
               "https://alaskybis.cds.unistra.fr/2MASS/Color")),
    "allwise": dict(
        max_order=8, fmt="jpg", content_type="image/jpeg", release="2019-05-20", whole_sky=True,
        hosts=("https://irsa.ipac.caltech.edu/data/hips/CDS/AllWISE/RGB-W4-W2-W1",
               "https://alasky.cds.unistra.fr/AllWISE/RGB-W4-W2-W1",
               "https://skies.esac.esa.int/AllWISEColor",
               "https://healpix.ias.u-psud.fr/CDS_P_allWISE_color",
               "https://alaskybis.cds.unistra.fr/AllWISE/RGB-W4-W2-W1")),
    "panstarrs-dr1": dict(
        max_order=11, fmt="jpg", content_type="image/jpeg", release="2019-05-20", whole_sky=False,
        hosts=("https://alasky.cds.unistra.fr/Pan-STARRS/DR1/color-z-zg-g",
               "https://alaskybis.cds.unistra.fr/Pan-STARRS/DR1/color-z-zg-g")),
    "unwise": dict(
        max_order=8, fmt="jpg", content_type="image/jpeg", release="2022-12-12", whole_sky=True,
        hosts=("https://alasky.cds.unistra.fr/unWISE/color-W2-W1W2-W1",
               "https://alaskybis.cds.unistra.fr/unWISE/color-W2-W1W2-W1")),
    "decals-dr10": dict(
        max_order=11, fmt="png", content_type="image/png", release="2026-07-19", whole_sky=False,
        hosts=("https://alasky.cds.unistra.fr/DESI-legacy-surveys/DR10/CDS_P_DESI-Legacy-Surveys_DR10_color",
               "https://alaskybis.cds.unistra.fr/DESI-legacy-surveys/DR10/CDS_P_DESI-Legacy-Surveys_DR10_color")),
}
HIPS_TIMEOUT_S, HIPS_HOST_SKIP_S, HIPS_PER_HOST_CONCURRENCY, HIPS_PRUNE_INTERVAL_S = 8.0, 300.0, 6, 60.0
HIPS_CACHE_MB = _flt("SPHEREX_HIPS_CACHE_MB", 256)

def hips_hosts(survey: str) -> tuple[str, ...]:
    raw = os.environ.get("SPHEREX_HIPS_HOSTS_" + survey.upper().replace("-", "_"))
    return tuple(h.strip().rstrip("/") for h in raw.split(",") if h.strip()) if raw is not None else HIPS_SURVEYS[survey]["hosts"]

GAIA_TAP_SYNC = _env("SPHEREX_GAIA_TAP", "https://gea.esac.esa.int/tap-server/tap/sync")
GAVO_TAP_SYNC = _env("SPHEREX_GAVO_TAP", "https://dc.zah.uni-heidelberg.de/tap/sync")
ARI_TAP_SYNC = _env("SPHEREX_ARI_TAP", "https://gaia.ari.uni-heidelberg.de/tap/sync")

FRAMES_ADQL = (
    "SELECT a.uri, p.obsid, p.energy_bandpassname, p.time_bounds_lower, p.time_bounds_upper, "
    "p.time_exposure, p.provenance_version, p.obs_publisher_did FROM spherex.artifact a "
    "JOIN spherex.plane p ON a.planeid = p.planeid "
    "WHERE 1 = CONTAINS(POINT('ICRS', {ra:.7f}, {dec:.7f}), p.poly) ORDER BY p.time_bounds_lower")
GAIA_ADQL = (
    "SELECT TOP 2000 source_id, ra, dec, pmra, pmdec, parallax, phot_g_mean_mag FROM gaiadr3.gaia_source "
    "WHERE 1=CONTAINS(POINT('ICRS',ra,dec),CIRCLE('ICRS',{ra:.7f},{dec:.7f},{r:.6f})) ORDER BY phot_g_mean_mag")
GAIA_GAVO_ADQL = (
    "SELECT TOP 2000 source_id, ra, dec, pmra, pmdec, parallax, phot_g_mean_mag FROM gaia.dr3lite "
    "WHERE 1=CONTAINS(POINT('ICRS',ra,dec),CIRCLE('ICRS',{ra:.7f},{dec:.7f},{r:.6f})) ORDER BY phot_g_mean_mag")
_GAIA3D_JOIN = (
    "SELECT TOP {{n}} g.source_id, g.ra, g.dec, g.phot_g_mean_mag, g.bp_rp, g.pmra, g.pmdec, "
    "g.radial_velocity, d.r_med_geo, d.r_lo_geo, d.r_hi_geo FROM gaiadr3.gaia_source AS g "
    "JOIN {dist} AS d ON g.source_id = d.source_id "
    "WHERE 1=CONTAINS(POINT('ICRS',g.ra,g.dec),CIRCLE('ICRS',{{ra:.7f}},{{dec:.7f}},{{r:.6f}})) "
    "AND g.parallax_over_error > 5 AND g.phot_g_mean_mag IS NOT NULL ORDER BY {order}")
GAIA3D_ADQL = _GAIA3D_JOIN.format(dist="external.gaiaedr3_distance", order="g.phot_g_mean_mag")
ARI3D_ADQL = _GAIA3D_JOIN.format(dist="gaiaedr3_complements.distances", order="phot_g_mean_mag")
GAVO3D_ADQL = (
    "SELECT TOP {n} source_id, ra, dec, phot_g_mean_mag, phot_bp_mean_mag, phot_rp_mean_mag, "
    "pmra, pmdec, radial_velocity, r_med_geo, r_lo_geo, r_hi_geo FROM gedr3dist.litewithdist "
    "WHERE 1=CONTAINS(POINT('ICRS',ra,dec),CIRCLE('ICRS',{ra:.7f},{dec:.7f},{r:.6f})) "
    "AND parallax/parallax_error > 5 AND phot_g_mean_mag IS NOT NULL ORDER BY phot_g_mean_mag")
CATWISE_ADQL = (
    "SELECT TOP 2000 source_name, ra, dec, pmra, pmdec, w1mpro_pm, w2mpro_pm, meanobsmjd FROM catwise_2020 "
    "WHERE CONTAINS(POINT('ICRS',ra,dec),CIRCLE('ICRS',{ra:.7f},{dec:.7f},{r:.6f}))=1 ORDER BY w2mpro_pm")
TWOMASS_ADQL = (
    "SELECT TOP 2000 designation, ra, dec, j_m, h_m, k_m, jdate FROM fp_psc "
    "WHERE CONTAINS(POINT('ICRS',ra,dec),CIRCLE('ICRS',{ra:.7f},{dec:.7f},{r:.6f}))=1 ORDER BY k_m")

GAIA3D_SOURCES, GAIA3D_SOURCE = ("gavo", "ari", "esa"), _env("SPHEREX_GAIA3D_SOURCE", "gavo").strip().lower()
if GAIA3D_SOURCE not in GAIA3D_SOURCES: raise ValueError(f"SPHEREX_GAIA3D_SOURCE must be one of {GAIA3D_SOURCES}")

CUTOUT_SOURCE = _env("SPHEREX_CUTOUT_SOURCE", "s3").strip().lower()
S3_CONCURRENCY, S3_MAX_CONNECTIONS = _int("SPHEREX_S3_CONCURRENCY", 12), _int("SPHEREX_S3_MAX_CONNECTIONS", 48)
S3_RETRY_ATTEMPTS, S3_WAVE_CONCURRENCY = _int("SPHEREX_S3_RETRY_ATTEMPTS", 3), _int("SPHEREX_S3_WAVE_CONCURRENCY", 3)
IRSA_CONCURRENCY, CPU_CONCURRENCY = _int("SPHEREX_IRSA_CONCURRENCY", 6), _int("SPHEREX_CPU_CONCURRENCY", 3)
FIT_CONCURRENCY, RETRY_ATTEMPTS = _int("SPHEREX_FIT_CONCURRENCY", CPU_CONCURRENCY), _int("SPHEREX_RETRY_ATTEMPTS", 10)
RETRY_BACKOFF_S, RETRY_BACKOFF_FACTOR, RETRY_BACKOFF_MAX_S = _flt("SPHEREX_RETRY_BACKOFF", 0.5), 1.6, 5.0
HTTP_CONNECT_TIMEOUT_S, HTTP_READ_TIMEOUT_S = 20.0, _flt("SPHEREX_HTTP_READ_TIMEOUT", 300)
USER_AGENT, LOG_LEVEL = "spherex-sky-viewer/0.1", _env("SPHEREX_LOG_LEVEL", "INFO").upper()

TAP_TTL_S, FRAMES_DISK_TTL_S = _flt("SPHEREX_TAP_TTL", 600), _flt("SPHEREX_FRAMES_DISK_TTL", 6 * 3600)
FRAMES_STALE_MAX_S, CATALOG_TTL_S = _flt("SPHEREX_FRAMES_STALE_MAX", 7 * 86400), _flt("SPHEREX_CATALOG_TTL", 30 * 86400)
CATALOG_FAIL_TTL_S, CATALOG_READ_TIMEOUT_S = _flt("SPHEREX_CATALOG_FAIL_TTL", 600), _flt("SPHEREX_CATALOG_READ_TIMEOUT", 900)
CATALOG_RETRY_ATTEMPTS, GAIA3D_READ_TIMEOUT_S = _int("SPHEREX_CATALOG_RETRY_ATTEMPTS", 2), _flt("SPHEREX_GAIA3D_READ_TIMEOUT", 120)
GAIA3D_TILE_CONCURRENCY, GAIA3D_TILE_FAIL_TTL_S = _int("SPHEREX_GAIA3D_TILE_CONCURRENCY", 2), _flt("SPHEREX_GAIA3D_TILE_FAIL_TTL", 600)
RESOLVE_TTL_S, CUTOUT_SIZE_FACTOR, CUTOUT_SIZE_QUANTUM_DEG, CUTOUT_HDUS_NEEDED = _flt("SPHEREX_RESOLVE_TTL", 86400), 1.45, 0.01, 5
# Object search (object framework section 24): the box asks Sesame as you type, so a name it does not know is
# remembered for SEARCH_MISS_TTL_S. SsODNet finds asteroids and comets by name; the SkyBoT resolver places one at a date.
SEARCH_MISS_TTL_S, SEARCH_REMOTE_TIMEOUT_S = _flt("SPHEREX_SEARCH_MISS_TTL", 3600), _flt("SPHEREX_SEARCH_REMOTE_TIMEOUT", 12)
SSODNET_SEARCH_URL = _env("SPHEREX_SSODNET_SEARCH_URL", "https://api.ssodnet.imcce.fr/quaero/1/sso/search")
SKYBOT_RESOLVER_URL = _env("SPHEREX_SKYBOT_RESOLVER_URL", "https://ssp.imcce.fr/webservices/skybot/api/resolver.php")
JPL_SBDB_URL = _env("SPHEREX_JPL_SBDB_URL", "https://ssd-api.jpl.nasa.gov/sbdb.api")
JPL_HORIZONS_URL = _env("SPHEREX_JPL_HORIZONS_URL", "https://ssd.jpl.nasa.gov/api/horizons.api")
JPL_SBIDENT_URL = _env("SPHEREX_JPL_SBIDENT_URL", "https://ssd-api.jpl.nasa.gov/sb_ident.api")
JPL_SBIDENT_TIMEOUT_S = _flt("SPHEREX_JPL_SBIDENT_TIMEOUT", 45)

FOV_MIN_DEG, FOV_MAX_DEG, SCALE_MIN_ARCSEC, SCALE_MAX_ARCSEC, NPIX_MAX = 0.01, 3.5, 1.0, 60.0, 1001
MAX_FRAMES_DEFAULT, MAX_FRAMES_CAP, CATALOG_RADIUS_MAX_DEG = 400, 1500, 0.5
APER_MIN_PX, APER_MAX_PX, NATIVE_SCALE_ARCSEC, DETECTORS = 0.5, 10.0, 6.15, (1, 2, 3, 4, 5, 6)
DEFAULT_FLAG_BITS = {
    "TRANSIENT": 0, "OVERFLOW": 1, "SUR_ERROR": 2, "NONFUNC": 6, "DICHROIC": 7, "MISSING_DATA": 9, "HOT": 10, "COLD": 11,
    "FULLSAMPLE": 12, "PHANMISS": 14, "NONLINEAR": 15, "PERSIST": 17, "OUTLIER": 19, "CROSSTALK": 20, "SOURCE": 21,
    "GHOST": 22, "GHOST_FPA": 23, "GHOST_EXT": 24, "STREAK": 25, "BLOOM": 26, "SNOWBALL": 27, "HALO": 28}
BAD_FLAG_NAMES = ("TRANSIENT", "OVERFLOW", "SUR_ERROR", "PHANTOM", "REFERENCE", "NONFUNC", "DICHROIC",
                  "MISSING_DATA", "HOT", "COLD", "FULLSAMPLE", "PHANMISS", "NONLINEAR", "PERSIST", "OUTLIER")
ANNULUS_IN_PX, ANNULUS_OUT_PX, APER_SUBSAMPLE, STREAM_TARGET_APER_PX = 4.0, 7.0, 5, 2.0

MODEL_VERSION, PSF_PIXEL_SIGMA = "m4", 0.29
DEFAULT_PSF_FWHM_ARCSEC = {1: 7.5, 2: 7.46, 3: 7.45, 4: 8.67, 5: 8.63, 6: 9.04}
PRIOR_GAIA_G_MAX, PRIOR_CATWISE_W2_MAX, PRIOR_FAST_PM_MASYR = 19.0, 15.5, 500.0
PRIOR_WAIT_S, PRIOR_CATALOGS, PRIOR_MAX, PRIOR_PAD_PX = _flt("SPHEREX_PRIOR_WAIT", 0), ("gaia", "catwise"), 3000, 2.0
OBJECTS_SOURCE_TIMEOUT_S = _flt("SPHEREX_OBJECTS_SOURCE_TIMEOUT", 25)
VERIFY_SOURCE_TIMEOUT_S = _flt("SPHEREX_VERIFY_SOURCE_TIMEOUT", 18)

WEATHER_URL = _env("SPHEREX_WEATHER_URL", "https://api.open-meteo.com/v1/forecast")
WEATHER_TTL_S, WEATHER_TIMEOUT_S = _flt("SPHEREX_WEATHER_TTL", 600), _flt("SPHEREX_WEATHER_TIMEOUT", 2.5)
IPGEO_URL = _env("SPHEREX_IPGEO_URL", "https://get.geojs.io/v1/ip/geo")
IPGEO_FALLBACK_URL = _env("SPHEREX_IPGEO_FALLBACK_URL", "https://ipwho.is")
IPGEO_TTL_S, IPGEO_TIMEOUT_S = _flt("SPHEREX_IPGEO_TTL", 3600), _flt("SPHEREX_IPGEO_TIMEOUT", 2.0)
