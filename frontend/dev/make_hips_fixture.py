#!/usr/bin/env python3
"""Generator for frontend/tests/fixtures/hips/hips-fixture.json.
Usage: uv run --with astropy-healpix --with numpy [--with pillow --with scipy] python frontend/dev/make_hips_fixture.py [--measure-stars [TILE_DIR]]
"""
import datetime, json, math, os, sys, tempfile
import numpy as np
import astropy.units as u
import astropy_healpix as ah
from astropy_healpix import HEALPix, healpix_to_lonlat, lonlat_to_healpix

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'tests', 'fixtures', 'hips', 'hips-fixture.json')
BASE, T = 'https://irsa.ipac.caltech.edu/data/hips/CDS/DSS2/color', 512
ELLIPSES = [
    ('Crab', 83.6332083, 22.0144722, 8, 4, 0, [9, 8]), ('M51', 202.469625, 47.1951667, 13.71, 11.67, 163, [8, 7]),
    ('M42', 83.8186667, -5.3896667, 90, 60, 0, [6, 5]), ('M31', 10.6847917, 41.2690556, 177.83, 69.66, 35, [5, 4]),
    ('SMC', 13.1865833, -72.8286111, 299.92, 179.89, 45, [4, 3]), ('LMC', 80.89375, -69.7561111, 646, 550, 170, [2, 3]),
    ('north pole', 0.0, 89.5, 120, 80, 30, [5, 4]), ('south pole', 45.0, -89.2, 200, 100, 10, [4, 3]),
    ('RA seam', 359.97, 0.1, 60, 30, 100, [6, 5]), ('base-face corner', 45.0, 41.8, 90, 90, 0, [6, 4]),
    ('equatorial corner', 90.0, 0.0, 120, 50, 60, [5, 4]), ('big', 150.0, 20.0, 800, 300, 120, [2, 3]),
]
STARS = {'Betelgeuse': (88.7929, 7.4071), 'Rigel': (78.6345, -8.2016), 'Sirius': (101.2872, -16.7161), 'Vega': (279.2347, 38.7837),
         'Aldebaran': (68.9802, 16.5093), 'Regulus': (152.0929, 11.9672), 'Bellatrix': (81.2828, 6.3497), 'Saiph': (86.9391, -9.6697),
         'Mintaka': (83.0017, -0.2991), 'Alnilam': (84.0534, -1.2019)}
STAR_CASES = [('Betelgeuse', 3), ('Rigel', 3), ('Sirius', 3), ('Vega', 3), ('Vega', 4), ('Aldebaran', 4), ('Regulus', 4),
              ('Bellatrix', 5), ('Saiph', 5), ('Mintaka', 5), ('Alnilam', 5)]

interleave = lambda a, b: sum((((a >> i) & 1) << (2 * i)) | (((b >> i) & 1) << (2 * i + 1)) for i in range(10))
deint = lambda v: (sum(((v >> (2 * i)) & 1) << i for i in range(10)), sum(((v >> (2 * i + 1)) & 1) << i for i in range(10)))
vec = lambda ra, dec: np.array([np.cos(np.radians(dec)) * np.cos(np.radians(ra)), np.cos(np.radians(dec)) * np.sin(np.radians(ra)), np.sin(np.radians(dec))])

def pixel_radec(k, n, col, row):
    lon, lat = healpix_to_lonlat(n * 4 ** 9 + interleave(row, col), 2 ** (k + 9), order='nested')
    return lon.to_value(u.deg), lat.to_value(u.deg)

def samples(rng, count=200):
    out = []
    for i in range(count):
        k = i % 10; n = int(rng.integers(0, 12 * 4 ** k))
        if i < 12: k = 3 + i % 4; n = int(i * 4 ** k + rng.integers(0, 4 ** k))
        col, row = int(rng.integers(0, T)), int(rng.integers(0, T))
        if i % 17 in (0, 5, 9): col, row = {0: (0, 0), 5: (T - 1, T - 1), 9: (T - 1, 0)}[i % 17]
        ra, dec = pixel_radec(k, n, col, row)
        out.append({'k': k, 'n': n, 'x': (col + 0.5) / T, 'y': (row + 0.5) / T, 'col': col, 'row': row, 'ra': ra, 'dec': dec})
    return out

def ang2pix_cases(rng, count=120):
    out = []
    for _ in range(count):
        k, ra, dec = int(rng.integers(0, 19)), float(rng.uniform(0, 360)), float(math.degrees(math.asin(rng.uniform(-1, 1))))
        out.append({'nside': 2 ** k, 'ra': ra, 'dec': dec, 'ipix': int(lonlat_to_healpix(ra * u.deg, dec * u.deg, 2 ** k, order='nested'))})
    return out

def ellipse_inside(ra0, dec0, major, minor, pa, ra, dec):
    c = vec(ra0, dec0); east = np.cross([0, 0, 1], c); east /= np.linalg.norm(east); north = np.cross(c, east)
    cp, sp = math.cos(math.radians(pa)), math.sin(math.radians(pa))
    d = vec(ra, dec); cc = d @ c
    if cc <= 0: return False
    A, B = math.tan(math.radians(major / 60) / 2), math.tan(math.radians(minor / 60) / 2)
    return ((d @ (cp * north + sp * east)) / cc / A) ** 2 + ((d @ (-sp * north + cp * east)) / cc / B) ** 2 <= 1

def ellipse_cases():
    out = []
    for name, ra, dec, major, minor, pa, orders in ELLIPSES:
        for k in orders:
            nside = 2 ** k
            cone = sorted(int(c) for c in HEALPix(nside=nside, order='nested').cone_search_lonlat(ra * u.deg, dec * u.deg, (major / 120) * u.deg))
            lon, lat = healpix_to_lonlat(np.array(cone), nside, order='nested')
            inside = [int(n) for n, lo, la in zip(cone, lon.to_value(u.deg), lat.to_value(u.deg)) if ellipse_inside(ra, dec, major, minor, pa, lo, la)]
            out.append({'name': name, 'ra': ra, 'dec': dec, 'major': major, 'minor': minor, 'pa': pa, 'k': k, 'cone': cone, 'centreInside': inside})
    return out

def measure_stars(tile_dir):
    import urllib.request; from PIL import Image; from scipy.ndimage import gaussian_filter, label
    os.makedirs(tile_dir, exist_ok=True); out = []
    for name, k in STAR_CASES:
        ra, dec = STARS[name]; n = int(lonlat_to_healpix(ra * u.deg, dec * u.deg, 2 ** k, order='nested'))
        f = os.path.join(tile_dir, f'{name}_{k}_{n}.jpg')
        if not os.path.exists(f): urllib.request.urlretrieve(f'{BASE}/Norder{k}/Dir{n // 10000 * 10000}/Npix{n}.jpg', f)
        sm = gaussian_filter(np.asarray(Image.open(f).convert('L'), float), 1.0)
        lab, _ = label(sm > 0.9 * sm.max()); m = lab == lab[np.unravel_index(sm.argmax(), sm.shape)]
        ys, xs = np.nonzero(m); w = sm[m]; row, col = float((ys * w).sum() / w.sum() + .5), float((xs * w).sum() / w.sum() + .5)
        idx, dx, dy = lonlat_to_healpix(ra * u.deg, dec * u.deg, 2 ** (k + 9), order='nested', return_offsets=True)
        ix, iy = deint(int(idx) - n * 4 ** 9); prow, pcol = ix + float(dx), iy + float(dy)
        out.append({'star': name, 'ra': ra, 'dec': dec, 'k': k, 'n': n, 'row': round(row, 2), 'col': round(col, 2), 'blobPx': int(m.sum()), 'dRow': round(row - prow, 2), 'dCol': round(col - pcol, 2), 'offsetPx': round(math.hypot(row - prow, col - pcol), 2)})
    return out

def main():
    rng, stars = np.random.default_rng(20261123), None
    if '--measure-stars' in sys.argv:
        i = sys.argv.index('--measure-stars')
        stars = measure_stars(sys.argv[i + 1] if i + 1 < len(sys.argv) else tempfile.mkdtemp(prefix='hipstiles_'))
        for s in stars: print(s)
    elif os.path.exists(OUT): stars = json.load(open(OUT)).get('stars')
    fx = {'generated': datetime.date.today().isoformat(), 'convention': 'image row = even bits (ix) of the order k+9 sub-index, column = odd bits (iy), row 0 at the top; x = col/512, y = row/512',
          'samples': samples(rng), 'ang2pix': ang2pix_cases(rng), 'ellipses': ellipse_cases(), 'stars': stars or []}
    with open(OUT, 'w') as f: json.dump(fx, f, separators=(',', ':'))
    print('wrote', OUT, len(fx['samples']), 'samples', len(fx['ellipses']), 'ellipse cases', len(fx['stars']), 'stars', '| astropy_healpix', ah.__version__, 'numpy', np.__version__)

if __name__ == '__main__': main()
