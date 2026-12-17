"""Nested-scheme HEALPix ang2pix in pure Python (Gorski et al. 2005)."""
from __future__ import annotations

import math

def _spread(v: int) -> int:
    out = i = 0
    while v:
        out |= (v & 1) << (2 * i); v >>= 1; i += 1
    return out

def ang2pix_nest(nside: int, lon_deg: float, lat_deg: float) -> int:
    z = math.sin(math.radians(lat_deg)); za = abs(z)
    tt = (math.radians(lon_deg) % (2 * math.pi)) / (math.pi / 2)
    tt = 0.0 if tt >= 4.0 else tt
    if za <= 2.0 / 3.0:
        t1, t2 = nside * (0.5 + tt), nside * z * 0.75
        jp, jm = int(t1 - t2), int(t1 + t2)
        ifp, ifm = jp // nside, jm // nside
        face = (ifp | 4) if ifp == ifm else (ifp if ifp < ifm else ifm + 8)
        ix, iy = jm & (nside - 1), nside - (jp & (nside - 1)) - 1
    else:
        ntt = min(int(tt), 3)
        tp, tmp = tt - ntt, nside * math.sqrt(3.0 * (1.0 - za))
        jp, jm = min(int(tp * tmp), nside - 1), min(int((1.0 - tp) * tmp), nside - 1)
        face, ix, iy = (ntt, nside - jm - 1, nside - jp - 1) if z >= 0 else (ntt + 8, jp, jm)
    return face * nside * nside + _spread(ix) + (_spread(iy) << 1)
