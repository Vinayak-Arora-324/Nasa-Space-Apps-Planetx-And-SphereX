"""Regenerate healpix_nest_fixture.json: nested ang2pix reference values.

Generated 2026-11-23 with astropy-healpix 2.0.1 (one-off, not a project dependency):
    cd backend && uv run --with astropy-healpix python tests/fixtures/make_healpix_fixture.py
"""
import json
import random
from pathlib import Path

import astropy_healpix
import astropy.units as u
from astropy_healpix import HEALPix

rng = random.Random(20261123)
rows = []
pts = [(rng.uniform(0, 360), rng.uniform(-90, 90)) for _ in range(40)]
pts += [(0.01, 0.01), (90.01, -0.01), (180.0, 45.3), (359.999, -60.0), (10.6847917, 41.2690556),
        (83.82, -5.39), (80.894, -69.756), (13.19, -72.83), (45.0, 41.8), (0.0, 89.9), (200.0, -89.9)]
for k in (0, 1, 2, 3, 5, 6, 8, 9):
    hp = HEALPix(nside=2 ** k, order="nested")
    for lon, lat in pts:
        n = int(hp.lonlat_to_healpix(lon * u.deg, lat * u.deg))
        rows.append([k, round(lon, 7), round(lat, 7), n])
out = {"astropy_healpix": astropy_healpix.__version__, "generated": "2026-11-23",
       "columns": ["order", "lon_deg", "lat_deg", "nested_index"], "rows": rows}
Path(__file__).with_name("healpix_nest_fixture.json").write_text(json.dumps(out) + "\n")
print(len(rows), astropy_healpix.__version__)
