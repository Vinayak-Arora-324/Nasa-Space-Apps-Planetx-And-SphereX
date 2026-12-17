"""Cutouts assembled from the public S3 mirror of SPHEREx Level-2 files via HTTP Range."""
from __future__ import annotations

import asyncio, io, math, re, warnings
from dataclasses import dataclass

import httpx, numpy as np
from astropy.io import fits
from astropy.wcs import WCS, FITSFixedWarning
from astropy.wcs.utils import proj_plane_pixel_scales

from . import config
from .fitsstream import BLOCK, data_size, padded, scan_header

warnings.simplefilter("ignore", FITSFixedWarning)

class S3LayoutError(ValueError): pass
class NoOverlap(ValueError): pass
class S3Transient(RuntimeError): pass
class S3Missing(RuntimeError): pass

_IMG_HDR_MAX, _FLAGS_HDR_GUESS, _PLANE_HDR_GUESS, _FULL_PLANE_BYTES = 10 * BLOCK, 17280, 11520, 2040 * 2040 * 4
_CRPIX_RE, _RANGE_RE = re.compile(r"^CRPIX([12])([A-Z]?)$"), re.compile(r"bytes (\d+)-(\d+)/(\d+)")
_PRIMARY_HDR = fits.PrimaryHDU().header.tostring().encode("ascii")

def s3_url(uri: str) -> str: return config.S3_BASE + uri.removeprefix(config.URI_S3_STRIP_PREFIX)

def cutout_box(header: fits.Header, ra: float, dec: float, size_deg: float):
    w = WCS(header)
    px, py = w.all_world2pix([[ra, dec]], 0, tolerance=1e-8, maxiter=50, quiet=True)[0]
    if not (np.isfinite(px) and np.isfinite(py)):
        raise NoOverlap("position does not project onto the detector")
    sx, sy = proj_plane_pixel_scales(w)
    nx, ny = int(np.round(size_deg / sx)), int(np.round(size_deg / sy))
    x0, x1 = max(int(math.ceil(px - nx / 2.0)), 0), min(int(math.ceil(px + nx / 2.0)), int(header["NAXIS1"]))
    y0, y1 = max(int(math.ceil(py - ny / 2.0)), 0), min(int(math.ceil(py + ny / 2.0)), int(header["NAXIS2"]))
    if x1 <= x0 or y1 <= y0:
        raise NoOverlap(f"cutout box empty (centre pixel {px:.1f}, {py:.1f})")
    return x0, x1, y0, y1

def shift_header(h: fits.Header, x0: int, y0: int, nx: int, ny: int) -> fits.Header:
    h = h.copy(); h["NAXIS1"], h["NAXIS2"] = nx, ny
    for key in list(h.keys()):
        if (m := _CRPIX_RE.match(key)): h[key] = float(h[key]) - (x0 if m.group(1) == "1" else y0)
    return h

def _hdu_bytes(h: fits.Header, data: np.ndarray | None) -> bytes:
    out = h.tostring().encode("ascii")
    if data is not None:
        raw = np.ascontiguousarray(data).tobytes()
        out += raw + b"\0" * (padded(len(raw)) - len(raw))
    return out

@dataclass
class FlagsLayout:
    header: fits.Header; desc: np.ndarray; heap_off: int; next_hdu: int

def parse_flags_layout(buf: bytes, start: int) -> FlagsLayout | int:
    if (sc := scan_header(buf, 0)) is None: return len(buf) + 4 * BLOCK
    hlen, cards = sc
    h = fits.Header.fromstring(buf[:hlen].decode("ascii", "replace"))
    tform = str(h.get("TFORM1", "")).strip().upper()
    for bad, msg in (
        (h.get("XTENSION") != "BINTABLE" or not h.get("ZIMAGE") or h.get("EXTNAME") != "FLAGS",
         f"HDU2 is not a compressed FLAGS image ({h.get('XTENSION')}, {h.get('EXTNAME')})"),
        (str(h.get("ZCMPTYPE", "")).strip() != "RICE_1" or int(h.get("TFIELDS", 0)) != 1,
         f"unsupported FLAGS compression {h.get('ZCMPTYPE')}"),
        (int(h.get("ZTILE2", 0)) != 1 or int(h.get("ZTILE1", 0)) != int(h.get("ZNAXIS1", -1)) or int(h.get("NAXIS2", -1)) != int(h.get("ZNAXIS2", -2)),
         "FLAGS tiles are not one image row each"),
        (not re.fullmatch(r"1[PQ]B(?:\(\d*\))?", tform), f"unexpected FLAGS TFORM1 {tform}"),
        (int(h.get("ZBITPIX", 0)) != 32 or int(h.get("ZNAXIS", 0)) != 2, "FLAGS is not a two-dimensional int32 image"),
    ):
        if bad: raise S3LayoutError(msg)
    ddt, nrow, rowlen = (">i4" if tform.startswith("1P") else ">i8"), int(h["NAXIS2"]), int(h["NAXIS1"])
    if rowlen != 2 * np.dtype(ddt).itemsize: raise S3LayoutError("FLAGS table has extra columns")
    theap = int(h.get("THEAP", nrow * rowlen))
    heap_size = nrow * rowlen + int(h["PCOUNT"]) - theap
    if theap < nrow * rowlen or heap_size < 0: raise S3LayoutError("invalid FLAGS heap offset/size")
    if len(buf) < hlen + nrow * rowlen: return hlen + nrow * rowlen
    desc = np.frombuffer(buf, dtype=ddt, count=2 * nrow, offset=hlen).reshape(nrow, 2).astype(np.int64)
    if (desc < 0).any() or (desc[:, 0] > heap_size - desc[:, 1]).any():
        raise S3LayoutError("FLAGS descriptor points outside its heap")
    return FlagsLayout(h, desc, start + hlen + theap, start + hlen + padded(data_size(cards)))

def decode_flag_rows(layout: FlagsLayout, y0: int, y1: int, heap: bytes, heap_lo: int):
    n, d = y1 - y0, layout.desc[y0:y1].copy()
    d[:, 1] -= heap_lo
    if (d[:, 1] < 0).any() or (d[:, 1] + d[:, 0] > len(heap)).any():
        raise S3LayoutError("FLAGS heap range does not cover the requested tiles")
    h = layout.header.copy()
    h["NAXIS2"], h["ZNAXIS2"], h["PCOUNT"] = n, n, len(heap)
    h.remove("THEAP", ignore_missing=True)
    ddt = ">i4" if str(h["TFORM1"]).strip().upper().startswith("1P") else ">i8"
    table = d.astype(ddt).tobytes() + heap
    with fits.open(io.BytesIO(_PRIMARY_HDR + h.tostring().encode("ascii") + table + b"\0" * (padded(len(table)) - len(table))), memmap=False) as hd:
        data, hdr = np.array(hd[1].data, dtype=np.int32), hd[1].header.copy()
    if data.shape != (n, int(layout.header["ZNAXIS1"])): raise S3LayoutError(f"decoded FLAGS shape {data.shape}")
    return data, hdr

async def read_range_response(r: httpx.Response, stats, check_bounds, max_len: int | None, bad_exc, short_exc) -> bytes:
    if (m := _RANGE_RE.fullmatch(r.headers.get("content-range", ""))) is None:
        raise bad_exc("missing/invalid Content-Range")
    lo, hi, total = map(int, m.groups())
    if not check_bounds(lo, hi, total): raise bad_exc("Content-Range does not match request")
    expected, cap, data = hi - lo + 1, (hi - lo + 1 if max_len is None else min(hi - lo + 1, max_len)), bytearray()
    async for chunk in r.aiter_bytes():
        stats["net_bytes"] += len(chunk); stats["s3_bytes"] += len(chunk); data.extend(chunk)
        if len(data) > cap: raise bad_exc("Range response exceeds declared length")
    if len(data) != expected: raise short_exc("short Range response")
    return bytes(data)

class RangeReader:
    def __init__(self, client: httpx.AsyncClient, url: str, stats) -> None:
        self.client, self.url, self.stats = client, url, stats

    async def get(self, off: int, length: int) -> bytes:
        if length <= 0: return b""
        async with self.client.stream("GET", self.url, headers={"Range": f"bytes={off}-{off + length - 1}"}) as r:
            self.stats["s3_requests"] += 1
            if r.status_code == 416: return b""
            if r.status_code >= 500 or r.status_code == 429: raise S3Transient(f"S3 HTTP {r.status_code}")
            if r.status_code in (403, 404): raise S3Missing(f"S3 HTTP {r.status_code} for {self.url.rsplit('/', 1)[-1]}")
            if r.status_code != 206: raise S3LayoutError(f"S3 Range request returned HTTP {r.status_code}")
            return await read_range_response(r, self.stats, lambda lo, hi, tot: lo == off and hi == min(off + length, tot) - 1 and hi >= lo,
                                             None, S3LayoutError, S3Transient)

async def _gather_reads(*reads):
    tasks = [asyncio.ensure_future(read) for read in reads]
    try: return await asyncio.gather(*tasks)
    except BaseException:
        for t in tasks: t.cancel()
        await asyncio.gather(*tasks, return_exceptions=True); raise

async def _header_at(rd: RangeReader, off: int, pre: bytes = b"", want: int = 4 * BLOCK):
    buf = pre
    while (sc := scan_header(buf, 0)) is None:
        if len(buf) > 200 * BLOCK: raise S3LayoutError(f"no END card within {len(buf)} bytes at {off}")
        if not (more := await rd.get(off + len(buf), max(want, len(buf)))):
            raise S3LayoutError("unexpected EOF while reading a header")
        buf += more
    return buf[:sc[0]], sc[1]

async def _plane(rd: RangeReader, off: int, name: str, ref_naxis, y0: int, y1: int, hdr_guess: int = _PLANE_HDR_GUESS):
    rowb = ref_naxis[0] * 4
    pre, rows = await _gather_reads(rd.get(off, hdr_guess), rd.get(off + hdr_guess + y0 * rowb, (y1 - y0) * rowb))
    hb, cards = await _header_at(rd, off, pre)
    ext = str(cards.get("EXTNAME", "")).strip()
    if ext != name or int(cards.get("BITPIX", 0)) != -32 or int(cards.get("NAXIS", 0)) != 2 or (int(cards["NAXIS1"]), int(cards["NAXIS2"])) != ref_naxis:
        raise S3LayoutError(f"unexpected {name} HDU ({ext}, BITPIX={cards.get('BITPIX')})")
    if len(hb) != hdr_guess: rows = await rd.get(off + len(hb) + y0 * rowb, (y1 - y0) * rowb)
    if len(rows) != (y1 - y0) * rowb: raise S3LayoutError(f"short read of {name} rows")
    return hb, rows, off + len(hb) + padded(data_size(cards))

async def _speculative(coro):
    try: return await coro
    except S3LayoutError as e: return e

async def fetch_cutout_bytes(client: httpx.AsyncClient, uri: str, ra: float, dec: float, size: float, stats) -> bytes:
    rd, flags_guess = RangeReader(client, s3_url(uri), stats), BLOCK + 23040 + _FULL_PLANE_BYTES
    head, fpre = await _gather_reads(rd.get(0, BLOCK + _IMG_HDR_MAX), rd.get(flags_guess, _FLAGS_HDR_GUESS + 2040 * 8 + 2 * BLOCK))
    if not head.startswith(b"SIMPLE") or (sc := scan_header(head, 0)) is None or data_size(sc[1]):
        raise S3LayoutError("invalid primary HDU")
    p_len = sc[0]
    img_hb, img_cards = await _header_at(rd, p_len, head[p_len:])
    if str(img_cards.get("EXTNAME", "")).strip() != "IMAGE" or int(img_cards.get("BITPIX", 0)) != -32:
        raise S3LayoutError("HDU1 is not a float32 IMAGE")
    ref_naxis, img_data = (int(img_cards["NAXIS1"]), int(img_cards["NAXIS2"])), p_len + len(img_hb)
    flags_off, rowb = img_data + padded(data_size(img_cards)), ref_naxis[0] * 4
    img_hdr, box = await asyncio.to_thread(lambda: (h := fits.Header.fromstring(img_hb.decode("ascii", "replace")), cutout_box(h, ra, dec, size)))
    x0, x1, y0, y1 = box
    fbuf = fpre[flags_off - flags_guess:] if 0 <= flags_off - flags_guess < len(fpre) else b""
    while not isinstance(lay := parse_flags_layout(fbuf, flags_off), FlagsLayout):
        fbuf += await rd.get(flags_off + len(fbuf), lay - len(fbuf))
        if len(fbuf) < lay: raise S3LayoutError("EOF in FLAGS table")
    heap_lo, heap_hi = int(lay.desc[y0:y1, 1].min()), int((lay.desc[y0:y1, 1] + lay.desc[y0:y1, 0]).max())
    var_off = lay.next_hdu
    zodi_guess = var_off + _PLANE_HDR_GUESS + padded(ref_naxis[0] * ref_naxis[1] * 4)
    img_rows, heap, var, zodi = await _gather_reads(
        rd.get(img_data + y0 * rowb, (y1 - y0) * rowb), rd.get(lay.heap_off + heap_lo, heap_hi - heap_lo),
        _plane(rd, var_off, "VARIANCE", ref_naxis, y0, y1), _speculative(_plane(rd, zodi_guess, "ZODI", ref_naxis, y0, y1)))
    var_hb, var_rows, zodi_off = var
    if zodi_off != zodi_guess: zodi = await _plane(rd, zodi_off, "ZODI", ref_naxis, y0, y1)
    elif isinstance(zodi, BaseException): raise zodi
    zodi_hb, zodi_rows, _ = zodi
    if len(img_rows) != (y1 - y0) * rowb or len(heap) != heap_hi - heap_lo:
        raise S3LayoutError("short read of IMAGE rows / FLAGS heap")
    return await asyncio.to_thread(_assemble, head[:p_len], img_hdr, img_rows, lay, heap, heap_lo, var_hb, var_rows, zodi_hb, zodi_rows, box, ref_naxis[0])

def _assemble(primary_hb, img_hdr, img_rows, lay, heap, heap_lo, var_hb, var_rows, zodi_hb, zodi_rows, box, width) -> bytes:
    x0, x1, y0, y1 = box
    nx, ny = x1 - x0, y1 - y0
    plane = lambda rows: np.frombuffer(rows, dtype=">f4").reshape(-1, width)[:, x0:x1]
    flags, fl_hdr = decode_flag_rows(lay, y0, y1, heap, heap_lo)
    return b"".join([
        primary_hb, _hdu_bytes(shift_header(img_hdr, x0, y0, nx, ny), plane(img_rows)),
        _hdu_bytes(shift_header(fl_hdr, x0, y0, nx, ny), flags[:, x0:x1].astype(">i4")),
        *(_hdu_bytes(shift_header(fits.Header.fromstring(hb.decode("ascii", "replace")), x0, y0, nx, ny), plane(rows))
          for hb, rows in ((var_hb, var_rows), (zodi_hb, zodi_rows))),
    ])
