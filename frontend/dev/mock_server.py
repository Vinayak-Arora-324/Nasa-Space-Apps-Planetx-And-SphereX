#!/usr/bin/env python3
"""Development-only mock of the SPHEREx sky-viewer API (stdlib only): python3 frontend/dev/mock_server.py [port]."""
import json, math, mimetypes, os, random, re, struct, sys, time, uuid
from array import array
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
BANDS = {1: (0.75, 1.09), 2: (1.10, 1.62), 3: (1.63, 2.41), 4: (2.42, 3.82), 5: (3.83, 4.41), 6: (4.42, 5.00)}
EPOCH_START, BAD_MASK = [60800.0, 61000.0, 61200.0], (1 << 6) | (1 << 7) | (1 << 9) | (1 << 2)
FLAG_BITS = {"TRANSIENT": 0, "OVERFLOW": 1, "SUR_ERROR": 2, "NONFUNC": 6, "MISSING_DATA": 7, "HOT": 9, "COLD": 10, "SOURCE": 21}
NAMES = {
    "barnard's star": ("Barnard's Star", 269.4520, 4.6934, -798.58, 10328.12, 546.98, 2016.0, "M4V"),
    "epsilon indi b": ("eps Ind B", 331.0437, -56.7828, 3966.0, -2536.0, 274.8, 2000.0, "BD"),
    "eps ind b": ("eps Ind B", 331.0437, -56.7828, 3966.0, -2536.0, 274.8, 2000.0, "BD"),
    "wise j085510.83-071442.5": ("WISE J085510.83-071442.5", 133.795129, -7.245147, None, None, None, None, "BD"),
    "rw aur": ("RW Aur", 76.9567, 30.4015, 0.0, 0.0, 6.0, 2000.0, "TTau"),
    "rw aurigae": ("RW Aur", 76.9567, 30.4015, 0.0, 0.0, 6.0, 2000.0, "TTau"),
    "r dra": ("R Dra", 248.1750, 66.7544, -2.0, 11.0, 3.0, 2000.0, "Mira"),
    "r draconis": ("R Dra", 248.1750, 66.7544, -2.0, 11.0, 3.0, 2000.0, "Mira"),
}
STARS, VAR = [(80, 60, 40.0), (-60, -45, 25.0), (25, -70, 18.0), (-30, 20, 8.0), (95, -20, 15.0)], (-40, 45, 25.0)
MOVERS = [
    dict(id="K1", name="Ceres", number=1, cls="MB>Middle", vmag=16.9, xi0=-70, eta0=30, vx=0.35, vy=-0.18, amp=14.0, kind="known", modelled=True),
    dict(id="M1", name="M1", xi0=40, eta0=-55, vx=-0.25, vy=0.40, amp=9.0, kind="linked", modelled=True),
    dict(id="C1", name="C1", xi0=10, eta0=70, vx=0.30, vy=0.10, amp=2.4, kind="candidate", modelled=False),
]
JOBS, LAST, _STATIC = {}, {"pmra": None, "pmdec": None, "epoch": None}, {}
OBLIQ, GAUSS_K, SCENE_N = math.radians(23.4392911), 0.01720209895, 6000
PLANETS_AU = [("Mercury", 0.387), ("Venus", 0.723), ("Earth", 1.0), ("Mars", 1.524), ("Jupiter", 5.203), ("Saturn", 9.537), ("Uranus", 19.19), ("Neptune", 30.07)]
OBJ_SCHEMA, OBJ_KINDS = "space-maps.objects/1", ["sun", "planet", "moon", "dwarf_planet", "asteroid", "comet", "star", "exoplanet", "cluster", "nebula", "black_hole", "galaxy"]
OBJ_SERVED = ["sun", "planet", "moon", "dwarf_planet", "asteroid", "comet", "black_hole", "galaxy"]
OBJ_RADII_KM = dict(Sun=695700, Mercury=2440, Venus=6052, Earth=6378, Moon=1737, Mars=3396, Jupiter=71492, Saturn=60268, Uranus=25559, Neptune=24764)
OBJ_STATIC, MOCK_PROV = {"galaxies": "galaxy", "smbh-curated": "black_hole"}, {"catalogue": "Space Maps dev mock (synthetic, not a real ephemeris)", "version": None, "citation": "none", "url": None}

mjd_year = lambda m: 2000 + (m - 51544.5) / 365.25
rate_pa = lambda m: (math.hypot(m['vx'], m['vy']), math.degrees(math.atan2(m['vx'], m['vy'])) % 360)
_oq = lambda v, src, tier, unit=None: ({"v": v, "unit": unit, "src": src, "tier": tier} if unit else {"v": v, "src": src, "tier": tier})
_sv = lambda v, src, tier, lo=None, hi=None: dict(v=v, lo=lo, hi=hi, src=src, tier=tier)
_ecl_to_icrs = lambda X, Y, Z: (X, Y * math.cos(OBLIQ) - Z * math.sin(OBLIQ), Y * math.sin(OBLIQ) + Z * math.cos(OBLIQ))
_radec = lambda x, y, z: ((d := math.sqrt(x * x + y * y + z * z)), math.degrees(math.atan2(y, x)) % 360.0, math.degrees(math.asin(max(-1.0, min(1.0, z / d)))))[1:] + (d,)
_angsep = lambda ra1, dec1, ra2, dec2: ((r1, d1, r2, d2 := map(math.radians, (ra1, dec1, ra2, dec2))) if False else math.degrees(2 * math.asin(min(1.0, math.sqrt(math.sin(math.radians(dec2 - dec1) / 2) ** 2 + math.cos(math.radians(dec1)) * math.cos(math.radians(dec2)) * math.sin(math.radians(ra2 - ra1) / 2) ** 2)))))

def parse_coords(q):
    s = q.strip().replace('−', '-')
    if m := re.match(r'^\s*([+-]?\d+(?:\.\d+)?)[\s,]+([+-]?\d+(?:\.\d+)?)\s*$', s): return float(m[1]), float(m[2])
    if m := re.match(r'^\s*(\d+)\s*[h: ]\s*(\d+)\s*[m: ]\s*([\d.]+)\s*s?[\s,]+([+-]?)\s*(\d+)\s*[d°: ]\s*(\d+)\s*[m\'′: ]\s*([\d.]+)', s):
        dec = int(m[5]) + int(m[6]) / 60 + float(m[7]) / 3600
        return 15 * (int(m[1]) + int(m[2]) / 60 + float(m[3]) / 3600), -dec if m[4] == '-' else dec

def frame_list():
    rnd, out = random.Random(1234), []
    for det, (lo, hi) in BANDS.items():
        for e, t0 in enumerate(EPOCH_START):
            for k in range(8):
                mjd = t0 + k * 0.9 + det * 0.05 + rnd.random() * 0.3
                out.append(dict(id=f"mock_{det}_{e+1}_{k}", obsid=f"2025W{e+1:02d}_{k:04d}_D{det}", detector=det, mjd=round(mjd, 5), mjd_end=round(mjd + 0.0012, 5), exptime=112.5, release="qr2", version="6.5.2", pipeline="mock", _wl=lo + (hi - lo) * ((k * 0.137 + e * 0.29 + det * 0.05 + rnd.random() * 0.05) % 1.0), _e=e, _k=k))
    return sorted(out, key=lambda f: f['mjd'])

def select(params):
    dets = [int(x) for x in params.get('detectors', '1,2,3,4,5,6').split(',') if x]
    fl = [f for f in frame_list() if f['detector'] in dets and (not params.get('mjd_min') or f['mjd'] >= float(params['mjd_min'])) and (not params.get('mjd_max') or f['mjd'] <= float(params['mjd_max']))]
    if pv := int(params.get('per_visit') or 0):
        out = []
        for d in dets:
            groups = []
            for f in (x for x in fl if x['detector'] == d):
                if groups and f['mjd'] - groups[-1][-1]['mjd'] <= 20: groups[-1].append(f)
                else: groups.append([f])
            for g in groups: out += g if len(g) <= pv else [g[int(i * len(g) / pv)] for i in range(pv)]
        fl = sorted(out, key=lambda f: f['mjd'])
    total, cap = len(fl), int(params.get('max_frames', 400))
    if total > cap:
        fl = [f for d in dets for sub in [[x for x in fl if x['detector'] == d]] for n in [max(1, round(cap * len(sub) / total))] for f in ([sub[int(i * len(sub) / n)] for i in range(n)] if n < len(sub) else sub)]
    return total, fl

def mover_offset(mjd, pm):
    return (-15 - 6.0 * (dt := mjd_year(mjd) - 2026.4), -10 + 4.0 * dt) if pm[0] is None else (pm[0] * (dt := mjd_year(mjd) - pm[2]) / 1000.0, pm[1] * dt / 1000.0)
def mover_xy(m, mjd): h = (mjd - max(t for t in EPOCH_START if t <= mjd + 1e-6)) * 24; return m['xi0'] + m['vx'] * h, m['eta0'] + m['vy'] * h
def field_stars(ra, dec, npix, scale):
    rnd = random.Random(int(round(ra * 100)) * 1000 + int(round(dec * 100)) + 7)
    return [dict(xi=(rnd.random() - 0.5) * (npix - 8) * scale, eta=(rnd.random() - 0.5) * (npix - 8) * scale, amp=min(1.5 * (1 - rnd.random()) ** -0.9, 25.0), gaia=rnd.random() < 0.7, plx=rnd.choice([None, 0.8, 3.1, 12.5, 54.0]), i=i) for i in range(min(180, 30 + (npix * npix) // 500))]

def render(f, npix, scale, pm, model=None):
    det, mjd, wl, c, sig = f['detector'], f['mjd'], f['_wl'], (npix - 1) / 2, (5.5 + 0.7 * f['detector']) / 2.355 / scale
    rnd, sp, noise, gscale = random.Random(int(mjd * 1000) + det), (wl / 1.0) ** -1.5 * (1.0 if det < 4 else 1.4) * (0.25 if model else 1.0), 0.04 + 0.01 * det, 60.0 / max(npix, 60)
    b0, gx, gy = (rnd.random() - 0.5) * (0.12 if model else 3.0), (rnd.random() - 0.5) * (0.004 if model else 0.02) * gscale, (rnd.random() - 0.5) * (0.004 if model else 0.02) * gscale
    img, flags = array('f', [b0 + gx * (x - c) + gy * (y - c) + rnd.gauss(0, noise) for y in range(npix) for x in range(npix)]), array('I', [0]) * (npix * npix)
    srcs = list(STARS) + [(VAR[0], VAR[1], VAR[2] * (1.0 + 0.5 * math.sin(2 * math.pi * (mjd - 60800) / 280.0))), (*mover_offset(mjd, pm), 30.0)]
    msrc = modimg = bgp = modset = None
    if model is not None:
        bgp, modimg, msrc, extra = array('f', [b0 + gx * (x - c) + gy * (y - c) for y in range(npix) for x in range(npix)]), array('f', [0.0]) * (npix * npix), [], []
        for st in field_stars(model['ra'], model['dec'], npix, scale):
            extra.append((st['xi'], st['eta'], st['amp'] / sp if sp > 0 else st['amp']))
            cat = dict(catalog="gaia", id=f"Gaia DR3 {4000000000 + st['i'] * 7919}", mag=round(19 - 2.5 * math.log10(max(st['amp'], 0.1)), 2), sep_arcsec=0.4, parallax_mas=st['plx'], pmra=-12.0 + st['i'], pmdec=4.0) if st['gaia'] else None
            msrc.append(dict(xi=st['xi'], eta=st['eta'], a=st['amp'] / sp, cat=cat, kind="extended" if st['i'] % 17 == 3 else "point", blend=None))
        for xi, eta, a in srcs[:len(STARS) + 1]: msrc.append(dict(xi=xi, eta=eta, a=a, cat=dict(catalog="gaia", id=f"Gaia DR3 {5000 + int(abs(xi))}", mag=12.5, sep_arcsec=0.3, parallax_mas=3.1, pmra=0.0, pmdec=0.0), kind="point", blend=None))
        px, py = srcs[0][0] + 9, srcs[0][1] - 7; extra.append((px, py, 12.0 / sp)); msrc.append(dict(xi=px, eta=py, a=12.0 / sp, cat=None, kind="point", blend=1)); msrc[-len(STARS) - 2]['blend'] = 1
        for m in MOVERS:
            xi, eta = mover_xy(m, mjd); extra.append((xi, eta, m['amp'] / sp))
            if m['modelled']: msrc.append(dict(xi=xi, eta=eta, a=m['amp'] / sp, cat=None, kind="point", blend=None, mover=m['id']))
        srcs = srcs[:len(STARS) + 1] + extra
        cand = {(round(mover_xy(m, mjd)[0], 6), round(mover_xy(m, mjd)[1], 6)) for m in MOVERS if not m['modelled']}
        modset = {t for t in srcs if (round(t[0], 6), round(t[1], 6)) not in cand}
    for xi, eta, a in srcs:
        cx, cy, r = c - xi / scale, c - eta / scale, int(4 * sig) + 1
        for y in range(max(0, int(cy) - r), min(npix, int(cy) + r + 1)):
            for x in range(max(0, int(cx) - r), min(npix, int(cx) + r + 1)):
                v, idx = a * sp * math.exp(-((x - cx) ** 2 + (y - cy) ** 2) / (2 * sig * sig)), y * npix + x
                img[idx] += v
                if modimg is not None and (xi, eta, a) in modset: modimg[idx] += v
                if v > 0.5 * a * sp and a * sp > 8: flags[idx] |= 1 << 21
    hr, nan = random.Random(det * 77), float('nan')
    for _ in range(6): idx = hr.randrange(npix) + hr.randrange(npix) * npix; img[idx] += 3.0; flags[idx] |= 1 << 9
    if f['_k'] % 3 == 0: flags[rnd.randrange(npix) + rnd.randrange(npix) * npix] |= 1 << 0
    for y in range(npix - 8, npix):
        for x in range(npix - 12, npix): img[y * npix + x] = nan
    if f['_k'] % 5 == 4:
        for y in range(npix):
            for x in range(10, 13): img[y * npix + x] = nan
    info = dict(noise=noise, wl=wl, sig=sig)
    if model is not None:
        info.update(bg=bgp, left=array('f', [img[i] - bgp[i] - modimg[i] if img[i] == img[i] else nan for i in range(npix * npix)]),
                    sources=[dict(id=i, x=round(c - m['xi'] / scale, 3), y=round(c - m['eta'] / scale, 3), sx=0.04 + 0.12 / max(m['a'] * sp, 1.0), sy=0.04 + 0.12 / max(m['a'] * sp, 1.0), amp=round(m['a'] * sp, 3), flux=round(m['a'] * sp * 2 * math.pi * (s2 := sig * (2.2 if m['kind'] == 'extended' else 1.0)) ** 2, 3), flux_err=round(noise * 2 * math.pi * s2 * 1.5, 4), snr=round(m['a'] * sp / noise, 1), kind=m['kind'], fwhm=round(s2 * 2.355, 2), blend=m['blend'], saturated=m['a'] * sp > 400, cat=m['cat']) for i, m in enumerate(msrc)])
    return img, flags, info

def aperture(img, flags, npix, x0, y0, r):
    vals = sorted(v for v in img if v == v); med = vals[len(vals) // 2] if vals else 0.0; s = n = fl = nn = 0
    for y in range(max(0, int(y0 - r - 1)), min(npix, int(y0 + r + 2))):
        for x in range(max(0, int(x0 - r - 1)), min(npix, int(x0 + r + 2))):
            if (x - x0) ** 2 + (y - y0) ** 2 <= r * r:
                v = img[y * npix + x]; fl |= flags[y * npix + x]; n += 1
                if v == v: s += v - med; nn += 1
    return s * 0.89, fl, nn, n

def frame_meta(f, npix, scale, pm, ra, dec, img, flags, info):
    c, (xi, eta) = (npix - 1) / 2, ((0.0, 0.0) if pm[0] is None else (pm[0] * (mjd_year(f['mjd']) - pm[2]) / 1000, pm[1] * (mjd_year(f['mjd']) - pm[2]) / 1000))
    tx, ty = c - xi / scale, c - eta / scale; flux, fl, nn, _ = aperture(img, flags, npix, tx, ty, 2.0)
    lo, hi = BANDS[f['detector']]; sv = sorted(v for v in img if v == v)
    return {"type": "frame", "ok": True, "id": f['id'], "obsid": f['obsid'], "detector": f['detector'], "mjd": f['mjd'], "date_iso": time.strftime('%Y-%m-%dT%H:%M:%S', time.gmtime((f['mjd'] - 40587) * 86400)), "exptime": f['exptime'], "wavelength_um": info['wl'], "bandwidth_um": (hi - lo) / 17.0, "dwave_dx": 0.0, "dwave_dy": (hi - lo) / 17.0 / 120.0, "psf_fwhm_arcsec": info['sig'] * 2.355 * scale, "zodi_median": 0.0, "bkg_median": sv[len(sv) // 2], "noise": info['noise'], "frac_valid": len(sv) / len(img), "dqa": "Pass", "release": f['release'], "version": f['version'], "cutout_url": f"https://example.invalid/mock/cutout/{f['id']}.fits", "file_url": f"https://example.invalid/mock/full/{f['id']}.fits", "target": {"x": tx, "y": ty, "ra": ra, "dec": dec, "flux_mjy": flux, "flux_err_mjy": info['noise'] * math.sqrt(max(nn, 1)) * 0.89, "flags": fl}}

def mock_solar(ra, dec, radius, mjd):
    rng, a0, d0, t = random.Random(f"solar/{ra:.4f}/{dec:.4f}/{radius:.3f}"), math.radians(ra), math.radians(dec), 2 * math.pi * (mjd - 51544.5) / 365.25
    planets, earth = [], None
    for k, (name, au) in enumerate(PLANETS_AU):
        th = t / (au ** 1.5) + 2 * math.pi * k / 9.0; x, y, z = _ecl_to_icrs(au * math.cos(th), au * math.sin(th), 0.0)
        planets.append(dict(name=name, x=round(x, 6), y=round(y, 6), z=round(z, 6)))
        if name == "Earth": earth = (x, y, z)
    mx, my, mz = _ecl_to_icrs(0.00257 * math.cos(t * 13.37), 0.00257 * math.sin(t * 13.37), 0.0)
    planets.append(dict(name="Moon", x=round(earth[0] + mx, 6), y=round(earth[1] + my, 6), z=round(earth[2] + mz, 6)))
    u = (math.cos(d0) * math.cos(a0), math.cos(d0) * math.sin(a0), math.sin(d0))
    bodies = [dict(name=n, number=990001 + j if j < 2 else None, **{"class": cls}, vmag=vm, x=round(p[0], 6), y=round(p[1], 6), z=round(p[2], 6), dg_au=round(math.dist(p, earth), 6), dh_au=round(math.hypot(*p), 6))
              for j, (n, cls, vm, dl) in enumerate([("Mock Asteroid A", "MBA", 14.1, 2.6), ("Mock Asteroid B", "NEO", 16.3, 3.3), ("C/2099 A1 (Mock)", "Comet", 12.2, 3.9)])
              for wob in [0.5 * math.radians(radius) * dl] for p in [[earth[k] + u[k] * dl + rng.uniform(-wob, wob) for k in range(3)]]]
    return earth, planets, bodies

def scene3d_payload(ra, dec, radius, limit):
    rng, a0, d0, cosR = random.Random(f"scene3d/{ra:.4f}/{dec:.4f}/{radius:.3f}"), math.radians(ra), math.radians(dec), math.cos(math.radians(radius))
    c, e1 = (math.cos(d0) * math.cos(a0), math.cos(d0) * math.sin(a0), math.sin(d0)), (-math.sin(a0), math.cos(a0), 0.0)
    e2 = (c[1] * e1[2] - c[2] * e1[1], c[2] * e1[0] - c[0] * e1[2], c[0] * e1[1] - c[1] * e1[0])
    rows = []
    for i in range(SCENE_N):
        ct = 1 - rng.random() * (1 - cosR); st, phi = math.sqrt(max(0.0, 1 - ct * ct)), rng.random() * 2 * math.pi
        v = [c[k] * ct + st * (math.cos(phi) * e1[k] + math.sin(phi) * e2[k]) for k in range(3)]
        d, f = 2.0 * math.exp(rng.random() * math.log(2000.0)), rng.uniform(0.10, 0.30)
        rows.append([str(4472832130942575872 + i * 7919), round(v[0] * d, 4), round(v[1] * d, 4), round(v[2] * d, 4), round(-2.0 + 14.0 * math.sqrt(rng.random()), 3), None if rng.random() < 0.03 else round(rng.uniform(0.0, 3.0), 3), round(d * (1 - f), 3), round(d * (1 + f), 3), round(rng.gauss(0, 20), 3), round(rng.gauss(0, 20), 3), None if rng.random() < 0.7 else round(rng.gauss(0, 30), 2)])
    return dict(ra=ra, dec=dec, radius=radius, stars=dict(epoch=2016.0, source="mock (synthetic)", fields=["id", "x", "y", "z", "abs_g", "bp_rp", "d_lo", "d_hi", "pmra", "pmdec", "rv"], rows=rows[:limit], truncated=len(rows) > limit, incomplete=False, failed_tiles=0))

def _static_dataset(name):
    if name in _STATIC: return _STATIC[name]
    root = os.path.join(ROOT, "data", "objects", name)
    try:
        man = json.load(open(os.path.join(root, "manifest.json"), encoding="utf-8"))
        qt, table, defaults, sky, recs = man.get("quantity_table") or [], man.get("src_table") or [], man.get("record_defaults") or {}, set(man.get("sky_tiles") or ()), []
        def arr(box, key):
            a = box.get(key)
            if not isinstance(a, list): return
            src, tier, unit = qt[a[1]]
            q = {"src": table[src] if isinstance(src, int) else src, "tier": tier, "v": a[0], **({"unit": unit} if unit is not None else {}), **({"lo": a[2], "hi": a[3]} if len(a) == 4 else {})}
            box[key] = q
        for tile in list(man["tiles"]) + sorted(sky - set(man["tiles"])):
            for r in json.load(open(os.path.join(root, "tiles", tile + ".json"), encoding="utf-8"))["objects"]:
                if man.get("format") == "space-maps.object-tiles/2":
                    pos, size = r.get("position"), r.get("size")
                    if isinstance(pos, dict):
                        arr(pos, "dist")
                        if isinstance(pos.get("elements"), dict):
                            for k in list(pos["elements"]): arr(pos["elements"], k)
                    for a in r.get("alt_distances") or []: arr(a, "dist")
                    if isinstance(size, dict):
                        arr(size, "radius")
                        if isinstance(size.get("angular"), dict):
                            for k in list(size["angular"]): arr(size["angular"], k)
                    if isinstance(r.get("props"), dict):
                        for k in list(r["props"]): arr(r["props"], k)
                for k, v in defaults.items(): r.setdefault(k, json.loads(json.dumps(v)))
                pos, size, props = r.get("position"), r.get("size"), r.get("props")
                for h in ([pos, pos.get("dist")] if isinstance(pos, dict) else []) + ([size.get("radius"), *(size["angular"].values() if isinstance(size.get("angular"), dict) else ())] if isinstance(size, dict) else []) + (list(props.values()) if isinstance(props, dict) else []):
                    if isinstance(h, dict) and isinstance(h.get("src"), int) and not isinstance(h.get("src"), bool): h["src"] = table[h["src"]]
                recs.append((r, tile in sky))
        _STATIC[name] = (dict(man["provenance"], source="static:" + name, dataset=name, build=man.get("build"), count=man.get("count")), recs)
    except (OSError, ValueError, KeyError, IndexError) as e:
        print(f"mock: static dataset {name} not loaded ({e})", file=sys.stderr); _STATIC[name] = None
    return _STATIC[name]

def objects_payload(ra, dec, radius, mjd, kinds, limit):
    earth, planets, bodies = mock_solar(ra, dec, radius, mjd)
    ephem_prov, sky_prov, out = dict(MOCK_PROV, source="ephem"), dict(MOCK_PROV, source="skybot"), []
    def state(xyz, with_geo, method, src, tier):
        pos = {"model": "state", "mjd": mjd, "xyz_au": list(xyz), "method": method, "src": src, "tier": tier}
        if with_geo: g = _radec(xyz[0] - earth[0], xyz[1] - earth[1], xyz[2] - earth[2]); pos["geo"] = {"ra": round(g[0], 5), "dec": round(g[1], 5), "dist_au": round(g[2], 6)}
        return pos
    rec = lambda id, kind, name, desig, parent, pos, size, props, prov, mag=None: {"id": id, "kind": kind, "name": name, "designations": desig, "host": "ss:sun", "parent": parent, "position": pos, "size": size, "props": props, "provenance": prov, "evidence": "measured", "render": {} if mag is None else {"mag": mag}, "in_cone": bool(pos.get("geo")) and _angsep(ra, dec, pos["geo"]["ra"], pos["geo"]["dec"]) <= radius}
    sun_pos = state([0.0, 0.0, 0.0], True, "ephemeris", "mock ephemeris", "measured")
    out.append(rec("ss:sun", "sun", "Sun", [], None, sun_pos, {"radius": _oq(OBJ_RADII_KM["Sun"], "IAU 2015 nominal solar radius", "measured", "km"), "angular": None}, {"dist_earth": _oq(sun_pos["geo"]["dist_au"], "mock ephemeris", "measured", "au")}, ephem_prov))
    for p in planets:
        xyz, is_e, is_m = [p["x"], p["y"], p["z"]], p["name"] == "Earth", p["name"] == "Moon"
        pos = state(xyz, not is_e, "ephemeris", "mock ephemeris", "measured")
        props = {"dist_sun": _oq(round(math.hypot(*xyz), 6), "mock ephemeris", "measured", "au"), **({} if is_e else {"dist_earth": _oq(pos["geo"]["dist_au"], "mock ephemeris", "measured", "au")})}
        out.append(rec("ss:" + p["name"].lower(), "moon" if is_m else "planet", p["name"], [], "ss:earth" if is_m else "ss:sun", pos, {"radius": _oq(OBJ_RADII_KM[p["name"]], "IAU WGCCRE 2015 equatorial radius", "measured", "km"), "angular": None}, props, ephem_prov))
    for b in bodies:
        comet, xyz = b["class"] == "Comet", [b["x"], b["y"], b["z"]]
        pos = state(xyz, True, "orbit-propagation", "mock SkyBoT", "catalogue")
        r, n = math.hypot(*xyz) or 1.0, math.hypot(xyz[0], xyz[1]) or 1.0; sp = GAUSS_K / math.sqrt(r)
        pos["osc"] = {"epoch_jd": float(math.floor((mjd + 2400000.5) / 10.0) * 10), "xyz_au": list(xyz), "vxyz_au_d": [round(-xyz[1] / n * sp, 12), round(xyz[0] / n * sp, 12), 0.0], "frame": "icrf-heliocentric", "src": "mock SkyBoT state vector", "tier": "catalogue"}
        rid = "comet:" + b["name"].split(" (")[0] if comet else f"mp:{b['number']}"
        props = {"class": _oq(b["class"], "mock SkyBoT", "catalogue"), "vmag": _oq(b["vmag"], "mock SkyBoT", "catalogue", "mag"), "dist_sun": _oq(b["dh_au"], "mock SkyBoT", "catalogue", "au"), "dist_earth": _oq(b["dg_au"], "mock SkyBoT", "catalogue", "au")}
        out.append(rec(rid, "comet" if comet else "asteroid", b["name"], [rid.split(":", 1)[1]] if comet else [str(b["number"])], "ss:sun", pos, None, props, sky_prov, b["vmag"]))
    st_objs, st_rows = [], []
    for name, kind in OBJ_STATIC.items():
        if kind not in kinds: continue
        if (ds := _static_dataset(name)) is None: st_rows.append({"id": "static:" + name, "status": "error", "ms": 0, "count": 0, "dropped": 0, "provenance": {"source": "static:" + name, "dataset": name, "error": "not built"}}); continue
        prov, recs = ds; n0 = len(st_objs)
        for r, is_sky in recs:
            p = r.get("position") or {}; inside = isinstance(p.get("ra"), (int, float)) and _angsep(ra, dec, p["ra"], p["dec"]) <= radius
            if inside or is_sky: st_objs.append(dict(r, in_cone=bool(inside)))
        st_rows.append({"id": "static:" + name, "status": "ok", "ms": 1, "count": len(st_objs) - n0, "dropped": 0, "provenance": prov})
    st_ok, by_kind, info = {OBJ_STATIC[r["id"][7:]]: r["id"] for r in st_rows if r["status"] == "ok"}, {}, {}
    for k in kinds:
        if k in st_ok: items = [r for r in st_objs if r["kind"] == k]; by_kind[k] = items[:limit]; info[k] = {"status": "ok", "source": st_ok[k], "count": len(by_kind[k]), "truncated": len(items) > limit}; continue
        items = sorted((r for r in out if r["kind"] == k and (k in ("sun", "planet", "moon") or r["in_cone"])), key=lambda r: (r["render"].get("mag") is None, r["render"].get("mag") or 0.0, r["id"]))
        by_kind[k] = items[:limit]
        info[k] = {"status": "ok", "source": "ephem" if k in ("sun", "planet", "moon") else "skybot", "count": len(by_kind[k]), "truncated": len(items) > limit} if k in OBJ_SERVED and k not in OBJ_STATIC.values() else {"status": "unavailable", "source": None, "count": 0, "truncated": False}
    objs = [r for k in kinds for r in by_kind[k]]; cnt = lambda s: sum(1 for r in objs if r["provenance"]["source"] == s)
    return {"schema": OBJ_SCHEMA, "query": {"ra": ra, "dec": dec, "radius": radius, "mjd": mjd, "kinds": kinds}, "objects": objs, "kinds": info, "sources": [{"id": "ephem", "status": "ok", "ms": 1, "count": cnt("ephem"), "dropped": 0, "provenance": ephem_prov}, {"id": "skybot", "status": "ok", "ms": 1, "count": cnt("skybot"), "dropped": 0, "provenance": sky_prov}] + st_rows}

def system_payload(sid):
    if sid == "sun":
        vals = {k: None for k in ("dist_pc", "g_mag", "bp_rp", "teff_k", "radius_rsun", "lum_lsun", "mass_msun", "age_gyr", "logg", "spectral_type", "wd_prob")}
        vals.update({k: _sv(v, "IAU 2015 nominal", "measured") for k, v in (("teff_k", 5772.0), ("radius_rsun", 1.0), ("lum_lsun", 1.0), ("mass_msun", 1.0), ("age_gyr", 4.57), ("logg", 4.438))})
        vals["spectral_type"] = dict(v="G2V", src="IAU 2015 nominal", tier="measured")
        return dict(id="sun", name="Sun", ra=None, dec=None, values=vals, planets=[], companions=[], notes=[])
    rng = random.Random(f"system/{sid}"); teff = round(math.exp(rng.uniform(math.log(2800), math.log(30000)))); giant = rng.random() < 0.12
    radius = round(math.exp(rng.uniform(math.log(8), math.log(200))) if giant else max(0.1, (teff / 5772.0) ** 1.6 * rng.uniform(0.8, 1.2)), 3)
    lum = round(radius ** 2 * (teff / 5772.0) ** 4, 5); mass = round(max(0.08, min(40.0, lum ** 0.25 * rng.uniform(0.9, 1.1) if not giant else rng.uniform(0.8, 5))), 3)
    logg, have_flame = round(4.438 + math.log10(mass) - 2 * math.log10(radius), 3), rng.random() >= 0.30
    spec = "OBAFGKM"[min(6, max(0, int(8000 / max(teff, 2000) * 1.2)))] if teff > 25000 or rng.random() < 0.3 else None
    d, f, cat = round(math.exp(rng.uniform(math.log(2), math.log(4000))), 3), rng.uniform(0.05, 0.2), "catalogue"
    vals = dict(dist_pc=_sv(d, "Bailer-Jones 2021 (geometric)", "measured", round(d * (1 - f), 3), round(d * (1 + f), 3)), g_mag=_sv(round(rng.uniform(6, 19), 4), "Gaia DR3 photometry", "measured"), bp_rp=_sv(round(rng.uniform(-0.4, 3.5), 4), "Gaia DR3 photometry", "measured"), teff_k=_sv(float(teff), "Gaia DR3 ESP-HS" if teff > 25000 else "Gaia DR3 GSP-Phot", cat, round(teff * 0.97, 1), round(teff * 1.03, 1)), radius_rsun=_sv(radius, "Gaia DR3 FLAME" if have_flame else "Gaia DR3 GSP-Phot", cat, round(radius * 0.93, 4), round(radius * 1.07, 4)), lum_lsun=_sv(lum, "Gaia DR3 FLAME", cat, round(lum * 0.85, 5), round(lum * 1.15, 5)) if have_flame else None, mass_msun=_sv(mass, "Gaia DR3 FLAME", cat, round(mass * 0.95, 4), round(mass * 1.05, 4)) if have_flame else None, age_gyr=_sv(round(rng.uniform(0.1, 12), 3), "Gaia DR3 FLAME", cat) if have_flame else None, logg=_sv(logg, "Gaia DR3 GSP-Phot", cat, round(logg - 0.1, 3), round(logg + 0.1, 3)), spectral_type=dict(v=spec, src="Gaia DR3 ESP-HS", tier=cat) if spec else None, wd_prob=_sv(round(rng.random() ** 8, 6), "Gaia DR3 DSC", cat))
    return dict(id=sid, name=None, ra=round(rng.uniform(0, 360), 5), dec=round(rng.uniform(-90, 90), 5), values=vals, planets=[], companions=[], notes=[] if have_flame else ["FLAME mass not available for this star", "FLAME age not available for this star", "FLAME luminosity not available for this star"])

class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def send_raw(self, code, ctype, data, headers=()):
        self.send_response(code); self.send_header('Content-Type', ctype); self.send_header('Content-Length', str(len(data)))
        for k, v in headers: self.send_header(k, v)
        self.end_headers(); self.wfile.write(data)
    def send_json(self, obj, code=200): self.send_raw(code, 'application/json', json.dumps(obj).encode())
    def do_GET(self):
        u = urlparse(self.path); p = {k: v[0] for k, v in parse_qs(u.query).items()}
        try: return self.api(u.path[5:], p) if u.path.startswith('/api/') else self.static(u.path)
        except (BrokenPipeError, ConnectionResetError): pass
        except Exception as e:
            try: self.send_json({"detail": f"mock error: {e}"}, 500)
            except Exception: pass
    def static(self, path):
        fp = os.path.normpath(os.path.join(ROOT, ('/index.html' if path == '/' else path.split('?')[0]).lstrip('/')))
        if not fp.startswith(ROOT) or not os.path.isfile(fp): return self.send_json({"detail": "not found"}, 404)
        self.send_raw(200, mimetypes.guess_type(fp)[0] or 'application/octet-stream', open(fp, 'rb').read(), [('Cache-Control', 'no-store')])
    def mover_positions(self, m, p):
        fov, scale = float(p.get('fov', 0.1)), float(p.get('scale', 6.15)); npix = int(round(fov * 3600 / scale)); npix += (npix % 2 == 0); c = (npix - 1) / 2
        return [dict(frame_id=f['id'], mjd=f['mjd'], x=round(c - mover_xy(m, f['mjd'])[0] / scale, 3), y=round(c - mover_xy(m, f['mjd'])[1] / scale, 3)) for f in select(p)[1]]
    def movers(self, ep, p):
        if ep == 'known': return self.send_json({"objects": [dict(name=m['name'], number=m['number'], **{"class": m['cls']}, vmag=m['vmag'], rate_arcsec_h=round(rate_pa(m)[0], 3), pa_deg=round(rate_pa(m)[1], 1), positions=self.mover_positions(m, p), stack=dict(snr=24.0, detected=True)) for m in MOVERS if m['kind'] == 'known'], "source": "skybot"})
        if ep == 'linked': return self.send_json({"movers": [dict(id=m['id'], rate_arcsec_h=round(rate_pa(m)[0], 3), pa_deg=round(rate_pa(m)[1], 1), confidence=0.82, positions=[dict(q, flux=m['amp']) for q in self.mover_positions(m, p)]) for m in MOVERS if m['kind'] == 'linked']})
        if ep == 'search/start': job = uuid.uuid4().hex[:8]; JOBS[job] = dict(state='running', t0=time.time(), cancelled=False, params=dict(p)); return self.send_json({"job": job, "cached": False})
        if ep == 'search/cancel':
            if j := JOBS.get(p.get('job', '')): j.update(cancelled=True, state='cancelled')
            return self.send_json({"ok": True})
        if ep == 'search/status':
            if not (j := JOBS.get(p.get('job', ''))): return self.send_json({"detail": "unknown job"}, 404)
            prog = min(1.0, (time.time() - j['t0']) / 8.0) if j['state'] == 'running' else (1.0 if j['state'] == 'done' else 0.3)
            if j['state'] == 'running' and prog >= 1: j['state'] = 'done'
            cands = []
            if prog >= 0.5 and j['state'] != 'cancelled': m = next(x for x in MOVERS if x['kind'] == 'candidate'); r, pa = rate_pa(m); cands.append(dict(id="C1", rate_arcsec_h=round(r, 3), pa_deg=round(pa, 1), confidence=0.46, snr=5.8, positions=self.mover_positions(m, j['params'])))
            return self.send_json({"state": j['state'], "progress": round(prog, 3), "tried": int(prog * 400), "total": 400, "candidates": cands})
        return self.send_json({"detail": "unknown endpoint"}, 404)

    def api(self, ep, p):
        if ep.startswith('hips/'):
            root, m = os.environ.get('MOCK_HIPS_DIR'), re.fullmatch(r'hips/([a-z0-9-]+)/(Norder\d+/Dir\d+/Npix\d+\.(?:jpg|png))', ep)
            fp = os.path.join(root, m[1], m[2]) if root and m else None
            if fp and os.path.isfile(fp): return self.send_raw(200, 'image/png' if fp.endswith('.png') else 'image/jpeg', open(fp, 'rb').read(), [('Cache-Control', 'public, max-age=31536000, immutable'), ('X-Hips-Host', 'mock'), ('X-Hips-Fetched', time.strftime('%Y-%m-%d'))])
            self.send_response(204); self.send_header('X-Upstream', 'unavailable'); self.send_header('Cache-Control', 'no-store'); self.send_header('Content-Length', '0'); return self.end_headers()
        if ep == 'health': return self.send_json({"ok": True})
        if ep == 'resolve':
            q = p.get('q', '').strip()
            if q.lower() in NAMES: n, ra, dec, pa, pd, plx, epo, ot = NAMES[q.lower()]; return self.send_json(dict(name=n, ra=ra, dec=dec, pmra=pa, pmdec=pd, plx=plx, epoch=epo, otype=ot, source="sesame"))
            if c := parse_coords(q): return self.send_json(dict(name=q, ra=c[0], dec=c[1], pmra=None, pmdec=None, plx=None, epoch=None, otype=None, source="coordinates"))
            return self.send_json({"detail": f"Could not resolve '{q}'"}, 404)
        if ep == 'coverage': return self.send_json({"fields": [dict(ra=133.795129, dec=-7.245147, n_frames=18), dict(ra=270.0, dec=66.56, n_frames=18), dict(ra=269.452, dec=4.6934, n_frames=18)]})
        if ep in ('scene3d', 'objects'):
            try: ra, dec, radius, limit, mjd = float(p['ra']), float(p['dec']), float(p.get('radius', 3)), int(p.get('limit', 20000 if ep == 'scene3d' else 2000)), float(p.get('mjd', 61000.0))
            except (KeyError, ValueError): return self.send_json({"detail": "ra and dec are required numbers; radius, limit and mjd must be numbers"}, 400)
            if not (0 <= ra < 360 and -90 <= dec <= 90): return self.send_json({"detail": "ra must be in [0, 360) and dec in [-90, 90]"}, 400)
            if ep == 'scene3d': return self.send_json(scene3d_payload(ra, dec, radius, limit)) if 0 < radius <= 30 and limit >= 1 else self.send_json({"detail": "invalid radius or limit"}, 400)
            if not (0.1 <= radius <= 5.0 and 1 <= limit <= 10000 and 15020.0 <= mjd <= 88069.0): return self.send_json({"detail": "invalid radius, limit or mjd"}, 400)
            want = [k.strip() for k in p.get('kinds', '').split(',') if k.strip()]
            if bad := [k for k in want if k not in OBJ_KINDS]: return self.send_json({"detail": f"unknown kind(s): {', '.join(bad)}; valid kinds: {', '.join(OBJ_KINDS)}"}, 400)
            return self.send_json(objects_payload(ra, dec, radius, mjd, [k for k in OBJ_KINDS if k in want] if want else list(OBJ_SERVED), limit))
        if ep.startswith('system/'): sid = ep[7:].strip('/'); return self.send_json(system_payload(sid)) if sid == 'sun' or sid.isdigit() else self.send_json({"detail": "source_id must be a Gaia source id (digits) or 'sun'"}, 400)
        if ep.startswith('movers/'): return self.movers(ep[7:], p)
        ra, dec = float(p.get('ra', 0)), float(p.get('dec', 0))
        if ep == 'frames':
            fl = [] if abs(dec) > 85 or ra < 0 else frame_list(); by = {}
            for f in fl: by[str(f['detector'])] = by.get(str(f['detector']), 0) + 1
            return self.send_json(dict(ra=ra, dec=dec, count=len(fl), frames=[{k: v for k, v in f.items() if not k.startswith('_')} for f in fl], by_detector=by))
        if ep == 'catalog':
            pa, pd, epo, cat, cosd = LAST['pmra'], LAST['pmdec'], LAST['epoch'], p.get('cat', 'gaia'), math.cos(math.radians(dec))
            sky, ye = (lambda xi, eta: (ra + xi / 3600 / cosd, dec + eta / 3600)), (2016.0 if cat == 'gaia' else 2010.5)
            src = [dict(id=f"{'Gaia DR3 ' if cat == 'gaia' else 'J'}{1000 + i}", ra=sky(xi, eta)[0], dec=sky(xi, eta)[1], pmra=0.0, pmdec=0.0, plx=1.0, mag=14 - a, epoch=ye) for i, (xi, eta, a) in enumerate(STARS + [VAR])]
            m0, mp = mover_offset(51544.5 + (ye - 2000) * 365.25, (pa, pd, epo) if pa is not None else (None, None, None)), (pa, pd) if pa is not None else (-6000.0, 4000.0)
            src.append(dict(id="mover", ra=sky(*m0)[0], dec=sky(*m0)[1], pmra=mp[0], pmdec=mp[1], plx=50.0, mag=12.0, epoch=ye))
            return self.send_json(dict(cat=cat, sources=src))
        pm = (float(p['pmra']), float(p['pmdec']), float(p.get('epoch') or 2000.0)) if p.get('pmra') not in (None, '') and p.get('pmdec') not in (None, '') else (None, None, None)
        LAST.update(pmra=pm[0], pmdec=pm[1], epoch=pm[2]); fov, scale = float(p.get('fov', 0.1)), float(p.get('scale', 6.15))
        npix = int(round(fov * 3600 / scale)); npix += (npix % 2 == 0); total, sel = (0, []) if abs(dec) > 85 else select(p)
        if ep == 'stream':
            self.send_response(200); self.send_header('Content-Type', 'application/octet-stream'); self.send_header('Cache-Control', 'no-store'); self.end_headers()
            rec = lambda obj, payload=b'': (self.wfile.write(struct.pack('<I', len(b := json.dumps(obj).encode())) + b + payload), self.wfile.flush())
            use_model, progressive = p.get('model') in ('1', 'true', 'progressive'), p.get('model') == 'progressive'
            if abs(ra - 10.0) < 1e-6 and abs(dec - 20.0) < 1e-6:
                for i in range(8): time.sleep(1.0); rec(dict(type='progress', done=i, total=18))
            rec(dict(type="start", ra=ra, dec=dec, fov=fov, scale_arcsec=scale, npix=npix, total_available=total, selected=len(sel), flag_bits=FLAG_BITS, detectors=sorted({f['detector'] for f in sel}), **({'model': 'progressive' if progressive else True} if use_model else {})))
            order = sel[:]; random.Random(5).shuffle(order); sent = failed = 0; held = []
            for f in order:
                time.sleep(0.02 + random.random() * 0.04)
                if f['_k'] == 7 and f['_e'] == 1 and f['detector'] == 2: failed += 1; rec(dict(type="frame", ok=False, id=f['id'], detector=f['detector'], mjd=f['mjd'], error="mock: cutout download failed (HTTP 503)")); continue
                img, flags, info = render(f, npix, scale, pm, dict(ra=ra, dec=dec) if use_model else None); meta = frame_meta(f, npix, scale, pm, ra, dec, img, flags, info)
                if progressive: rec(meta, img.tobytes() + flags.tobytes()); held.append((f['id'], dict(psf_fwhm_px=info['sig'] * 2.355, noise=info['noise'], quality=1.04, sources=info['sources']), info['bg'].tobytes() + info['left'].tobytes()))
                elif use_model: meta['model'] = dict(psf_fwhm_px=info['sig'] * 2.355, noise=info['noise'], quality=1.04, sources=info['sources']); rec(meta, img.tobytes() + flags.tobytes() + info['bg'].tobytes() + info['left'].tobytes())
                else: rec(meta, img.tobytes() + flags.tobytes())
                sent += 1
                if use_model and sent % 4 == 0: rec(dict(type="progress", done=sent + failed, total=len(sel)))
            for fid, mdict, planes in held: time.sleep(0.15); rec(dict(type="model", id=fid, model=mdict), planes)
            return rec(dict(type="end", sent=sent, failed=failed, **({'models': len(held)} if progressive else {})))
        if ep == 'spectrum':
            pra, pdec, aper, c = float(p.get('pos_ra', ra)), float(p.get('pos_dec', dec)), float(p.get('aper', 2.0)), (npix - 1) / 2
            xi, eta, pts = (pra - ra) * math.cos(math.radians(dec)) * 3600, (pdec - dec) * 3600, []
            for f in sel:
                if f['_k'] == 7 and f['_e'] == 1 and f['detector'] == 2: continue
                img, flags, info = render(f, npix, scale, pm)
                x_, e_ = (xi + pm[0] * (mjd_year(f['mjd']) - pm[2]) / 1000, eta + pm[1] * (mjd_year(f['mjd']) - pm[2]) / 1000) if pm[0] is not None else (xi, eta)
                flux, fl, nn, n = aperture(img, flags, npix, c - x_ / scale, c - e_ / scale, aper); lo, hi = BANDS[f['detector']]; err = info['noise'] * math.sqrt(max(nn, 1)) * 0.89
                pts.append(dict(id=f['id'], detector=f['detector'], mjd=f['mjd'], wavelength_um=info['wl'], bandwidth_um=(hi - lo) / 17, flux_mjy=flux, err_mjy=err, snr=flux / err if err else None, flags=fl, flag_names=[k for k, b in FLAG_BITS.items() if fl >> b & 1], bad=bool(fl & BAD_MASK) or nn < 0.7 * n))
            return self.send_json(dict(pos_ra=pra, pos_dec=pdec, aperture_px=aper, points=pts))
        self.send_json({"detail": "unknown endpoint"}, 404)

if __name__ == '__main__':
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8799
    print(f"mock SPHEREx API + static frontend on http://127.0.0.1:{port}/")
    ThreadingHTTPServer(('127.0.0.1', port), H).serve_forever()
