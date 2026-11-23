"""Nested-scheme HEALPix ang2pix in pure Python (Gorski et al. 2005), for the HiPS tile lists (§22.10)."""

from __future__ import annotations

import math


def _spread(v: int) -> int:
    """Bits of v moved to the even positions (Morton interleave half)."""
    out = 0
    i = 0
    while v:
        out |= (v & 1) << (2 * i)
        v >>= 1
        i += 1
    return out


def ang2pix_nest(nside: int, lon_deg: float, lat_deg: float) -> int:
    """Nested pixel index containing (lon, lat) in degrees; nside must be a power of two."""
    z = math.sin(math.radians(lat_deg))
    za = abs(z)
    tt = (math.radians(lon_deg) % (2 * math.pi)) / (math.pi / 2)  # [0, 4)
    if tt >= 4.0:
        tt = 0.0
    if za <= 2.0 / 3.0:
        t1 = nside * (0.5 + tt)
        t2 = nside * z * 0.75
        jp = int(t1 - t2)
        jm = int(t1 + t2)
        ifp, ifm = jp // nside, jm // nside
        face = (ifp | 4) if ifp == ifm else (ifp if ifp < ifm else ifm + 8)
        ix = jm & (nside - 1)
        iy = nside - (jp & (nside - 1)) - 1
    else:
        ntt = min(int(tt), 3)
        tp = tt - ntt
        tmp = nside * math.sqrt(3.0 * (1.0 - za))
        jp = min(int(tp * tmp), nside - 1)
        jm = min(int((1.0 - tp) * tmp), nside - 1)
        if z >= 0:
            face, ix, iy = ntt, nside - jm - 1, nside - jp - 1
        else:
            face, ix, iy = ntt + 8, jp, jm
    return face * nside * nside + _spread(ix) + (_spread(iy) << 1)
