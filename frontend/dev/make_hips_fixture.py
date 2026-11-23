#!/usr/bin/env python3
"""One-off generator of frontend/tests/fixtures/hips/hips-fixture.json (+ SOURCE.json provenance numbers).

  uv run --with astropy-healpix --with numpy python frontend/dev/make_hips_fixture.py
  uv run --with astropy-healpix --with numpy --with pillow --with scipy python frontend/dev/make_hips_fixture.py --measure-stars [TILE_DIR]
      (--measure-stars downloads DSS2 colour tiles from IRSA into TILE_DIR (default: a temp dir outside the repo; nothing is committed),
       finds the saturated core of each star, and records the measured pixel and the offset from the catalogue position in the fixture.
       Without the flag the stars of an existing fixture are kept.)

Independent of the JS: pixel directions come from astropy-healpix (healpix_to_lonlat, NESTED, order k + 9) and the HiPS in-tile layout
(IVOA HiPS 1.0: a tile holds the order k+9 pixels n * 4^9 + s; the image is read with row = even bits of s (ix), column = odd bits (iy),
row 0 at the top; confirmed by --measure-stars). The `hips` python package does not install here (it needs the unavailable `imp`), so
the layout is implemented below and cross-checked against the real tiles. Cone searches come from astropy-healpix HEALPix.cone_search_lonlat.
"""
import json, math, os, sys, tempfile, datetime
import numpy as np
import astropy.units as u
import astropy_healpix as ah
from astropy_healpix import HEALPix, healpix_to_lonlat, lonlat_to_healpix

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', 'tests', 'fixtures', 'hips', 'hips-fixture.json')
BASE = 'https://irsa.ipac.caltech.edu/data/hips/CDS/DSS2/color'
T = 512


def interleave(a, b):  # a -> even bits, b -> odd bits
    v = 0
    for i in range(10):
        v |= ((a >> i) & 1) << (2 * i) | ((b >> i) & 1) << (2 * i + 1)
    return v


def deint(v):
    a = b = 0
    for i in range(10):
        a |= ((v >> (2 * i)) & 1) << i
        b |= ((v >> (2 * i + 1)) & 1) << i
    return a, b


def pixel_radec(k, n, col, row):
    """Centre of the tile pixel (col, row), row 0 at the top: row = ix (even bits), col = iy (odd bits)."""
    idx = n * 4 ** 9 + interleave(row, col)
    lon, lat = healpix_to_lonlat(idx, 2 ** (k + 9), order='nested')
    return lon.to_value(u.deg), lat.to_value(u.deg)


def vec(ra, dec):
    r, d = np.radians(ra), np.radians(dec)
    return np.array([np.cos(d) * np.cos(r), np.cos(d) * np.sin(r), np.sin(d)])


def sep_deg(ra1, dec1, ra2, dec2):
    a, b = vec(ra1, dec1), vec(ra2, dec2)
    return math.degrees(math.atan2(np.linalg.norm(np.cross(a, b)), a @ b))


def px_deg(k):
    return math.degrees(math.sqrt(4 * math.pi / (12 * 4 ** (k + 9))))


def samples(rng, count=200):
    out = []
    for i in range(count):
        k = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9][i % 10]
        n = int(rng.integers(0, 12 * 4 ** k))
        if i < 12:
            n = (i * 4 ** k) + (i % 4 ** k)       # one tile of each of the 12 base faces
            k = 3 + i % 4
            n = int(i * 4 ** k + rng.integers(0, 4 ** k))
        col, row = int(rng.integers(0, T)), int(rng.integers(0, T))
        if i % 17 == 0: col, row = 0, 0
        if i % 17 == 5: col, row = T - 1, T - 1
        if i % 17 == 9: col, row = T - 1, 0
        ra, dec = pixel_radec(k, n, col, row)
        out.append({'k': k, 'n': n, 'x': (col + 0.5) / T, 'y': (row + 0.5) / T, 'col': col, 'row': row, 'ra': ra, 'dec': dec})
    return out


def ang2pix_cases(rng, count=120):
    out = []
    for i in range(count):
        k = int(rng.integers(0, 19))
        ra, dec = float(rng.uniform(0, 360)), float(math.degrees(math.asin(rng.uniform(-1, 1))))
        out.append({'nside': 2 ** k, 'ra': ra, 'dec': dec, 'ipix': int(lonlat_to_healpix(ra * u.deg, dec * u.deg, 2 ** k, order='nested'))})
    return out


def ellipse_inside(ra0, dec0, major, minor, pa, ra, dec):
    """Gnomonic ellipse (semi-axes tan(axis/2)), PA east of north: same definition as ellipseTiles, written independently."""
    c = vec(ra0, dec0)
    east = np.cross([0, 0, 1], c); east /= np.linalg.norm(east)
    north = np.cross(c, east)
    cp, sp = math.cos(math.radians(pa)), math.sin(math.radians(pa))
    maj, mnr = cp * north + sp * east, -sp * north + cp * east
    d = vec(ra, dec)
    cc = d @ c
    if cc <= 0: return False
    A, B = math.tan(math.radians(major / 60) / 2), math.tan(math.radians(minor / 60) / 2)
    return ((d @ maj) / cc / A) ** 2 + ((d @ mnr) / cc / B) ** 2 <= 1


ELLIPSES = [  # name, ra, dec, major', minor', pa, orders
    ('Crab', 83.6332083, 22.0144722, 8, 4, 0, [9, 8]),
    ('M51', 202.469625, 47.1951667, 13.71, 11.67, 163, [8, 7]),
    ('M42', 83.8186667, -5.3896667, 90, 60, 0, [6, 5]),
    ('M31', 10.6847917, 41.2690556, 177.83, 69.66, 35, [5, 4]),
    ('SMC', 13.1865833, -72.8286111, 299.92, 179.89, 45, [4, 3]),
    ('LMC', 80.89375, -69.7561111, 646, 550, 170, [2, 3]),
    ('north pole', 0.0, 89.5, 120, 80, 30, [5, 4]),
    ('south pole', 45.0, -89.2, 200, 100, 10, [4, 3]),
    ('RA seam', 359.97, 0.1, 60, 30, 100, [6, 5]),
    ('base-face corner', 45.0, 41.8, 90, 90, 0, [6, 4]),
    ('equatorial corner', 90.0, 0.0, 120, 50, 60, [5, 4]),
    ('big', 150.0, 20.0, 800, 300, 120, [2, 3]),
]


def ellipse_cases():
    out = []
    for name, ra, dec, major, minor, pa, orders in ELLIPSES:
        for k in orders:
            nside = 2 ** k
            cone = HEALPix(nside=nside, order='nested').cone_search_lonlat(ra * u.deg, dec * u.deg, (major / 60 / 2) * u.deg)
            cone = sorted(int(c) for c in cone)
            lon, lat = healpix_to_lonlat(np.array(cone), nside, order='nested')
            inside = [int(n) for n, lo, la in zip(cone, lon.to_value(u.deg), lat.to_value(u.deg)) if ellipse_inside(ra, dec, major, minor, pa, lo, la)]
            out.append({'name': name, 'ra': ra, 'dec': dec, 'major': major, 'minor': minor, 'pa': pa, 'k': k, 'cone': cone, 'centreInside': inside})
    return out


STARS = {  # name: (ra, dec) ICRS, deg
    'Betelgeuse': (88.7929, 7.4071), 'Rigel': (78.6345, -8.2016), 'Sirius': (101.2872, -16.7161), 'Vega': (279.2347, 38.7837),
    'Aldebaran': (68.9802, 16.5093), 'Regulus': (152.0929, 11.9672), 'Bellatrix': (81.2828, 6.3497), 'Saiph': (86.9391, -9.6697),
    'Mintaka': (83.0017, -0.2991), 'Alnilam': (84.0534, -1.2019),
}
# the (star, order) pairs kept: the others fail for a stated reason (see SOURCE.json "excluded")
STAR_CASES = [('Betelgeuse', 3), ('Rigel', 3), ('Sirius', 3), ('Vega', 3), ('Vega', 4), ('Aldebaran', 4), ('Regulus', 4),
              ('Bellatrix', 5), ('Saiph', 5), ('Mintaka', 5), ('Alnilam', 5)]


def measure_stars(tile_dir):
    import urllib.request
    from PIL import Image
    from scipy.ndimage import gaussian_filter, label
    os.makedirs(tile_dir, exist_ok=True)
    out = []
    for name, k in STAR_CASES:
        ra, dec = STARS[name]
        n = int(lonlat_to_healpix(ra * u.deg, dec * u.deg, 2 ** k, order='nested'))
        f = os.path.join(tile_dir, f'{name}_{k}_{n}.jpg')
        if not os.path.exists(f):
            urllib.request.urlretrieve(f'{BASE}/Norder{k}/Dir{n // 10000 * 10000}/Npix{n}.jpg', f)
        im = np.asarray(Image.open(f).convert('L'), float)
        sm = gaussian_filter(im, 1.0)
        r, c = np.unravel_index(sm.argmax(), sm.shape)
        lab, _ = label(sm > 0.9 * sm.max())
        m = lab == lab[r, c]
        ys, xs = np.nonzero(m)
        w = sm[m]
        row, col = float((ys * w).sum() / w.sum() + .5), float((xs * w).sum() / w.sum() + .5)
        # offset: the catalogue position's pixel (python layout) against the measured centroid, in tile pixels
        # the catalogue position's continuous (row, col) in the tile: pixel from astropy-healpix, fraction from its offsets (dx along ix = rows, dy along iy)
        idx, dx, dy = lonlat_to_healpix(ra * u.deg, dec * u.deg, 2 ** (k + 9), order='nested', return_offsets=True)
        ix, iy = deint(int(idx) - n * 4 ** 9)
        prow, pcol = ix + float(dx), iy + float(dy)
        out.append({'star': name, 'ra': ra, 'dec': dec, 'k': k, 'n': n, 'row': round(row, 2), 'col': round(col, 2),
                    'blobPx': int(m.sum()), 'dRow': round(row - prow, 2), 'dCol': round(col - pcol, 2),
                    'offsetPx': round(math.hypot(row - prow, col - pcol), 2)})
    return out


def main():
    rng = np.random.default_rng(20261123)
    stars = None
    if '--measure-stars' in sys.argv:
        i = sys.argv.index('--measure-stars')
        d = sys.argv[i + 1] if i + 1 < len(sys.argv) else tempfile.mkdtemp(prefix='hipstiles_')
        stars = measure_stars(d)
        for s in stars: print(s)
    elif os.path.exists(OUT):
        stars = json.load(open(OUT)).get('stars')
    fx = {
        'generated': datetime.date.today().isoformat(),
        'convention': 'image row = even bits (ix) of the order k+9 sub-index, column = odd bits (iy), row 0 at the top; x = col/512, y = row/512',
        'samples': samples(rng), 'ang2pix': ang2pix_cases(rng), 'ellipses': ellipse_cases(), 'stars': stars or [],
    }
    with open(OUT, 'w') as f:
        json.dump(fx, f, separators=(',', ':'))
    print('wrote', OUT, len(fx['samples']), 'samples', len(fx['ellipses']), 'ellipse cases', len(fx['stars']), 'stars')
    print('astropy_healpix', ah.__version__, 'numpy', np.__version__)


if __name__ == '__main__':
    main()
