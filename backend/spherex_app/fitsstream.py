"""Minimal incremental FITS splitter for streaming multi-extension cutouts."""
from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np
from astropy.io import fits

BLOCK, CARD = 2880, 80
_BITPIX_DTYPE = {8: ">u1", 16: ">i2", 32: ">i4", 64: ">i8", -32: ">f4", -64: ">f8"}
_TFORM_DTYPE = {"J": ">i4", "E": ">f4", "D": ">f8", "I": ">i2", "K": ">i8", "B": ">u1"}
_STRUCT_KEYS = frozenset((b"SIMPLE", b"XTENSION", b"BITPIX", b"NAXIS", b"PCOUNT", b"GCOUNT", b"EXTNAME", b"EXTEND"))

class FitsFormatError(ValueError): pass

@dataclass
class RawHDU:
    header_bytes: bytes; data_bytes: bytes; cards: dict
    def header(self) -> fits.Header: return fits.Header.fromstring(self.header_bytes.decode("ascii", errors="replace"))
    @property
    def name(self) -> str: return str(self.cards.get("EXTNAME", "")).strip("' ").upper()

def _parse_value(raw: str):
    if (raw := raw.strip()).startswith("'"):
        end = raw.find("'", 1)
        return raw[1:end].rstrip() if end > 0 else raw[1:]
    raw = raw.split("/", 1)[0].strip()
    for conv in (int, float):
        try: return conv(raw)
        except ValueError: pass
    return raw

def scan_header(buf: bytes | bytearray, start: int):
    cards, pos, n = {}, start, len(buf)
    while pos + BLOCK <= n:
        for i in range(pos, pos + BLOCK, CARD):
            if (key := bytes(buf[i:i + 8]).strip()) == b"END": return pos + BLOCK, cards
            if buf[i + 8:i + 10] == b"= " and (key in _STRUCT_KEYS or (key.startswith(b"NAXIS") and key[5:].isdigit())):
                cards[key.decode("ascii")] = _parse_value(bytes(buf[i + 10:i + CARD]).decode("ascii", errors="replace"))
        pos += BLOCK
    return None

def data_size(cards: dict) -> int:
    naxis, pcount = int(cards.get("NAXIS", 0)), int(cards.get("PCOUNT", 0))
    if naxis == 0 and pcount == 0: return 0
    prod = 0 if naxis == 0 else math.prod(int(cards[f"NAXIS{i}"]) for i in range(1, naxis + 1))
    return abs(int(cards.get("BITPIX", 8))) // 8 * int(cards.get("GCOUNT", 1)) * (pcount + prod)

def padded(n: int) -> int: return (n + BLOCK - 1) // BLOCK * BLOCK

class FitsSplitter:
    def __init__(self) -> None: self.buf, self.pos, self.hdus = bytearray(), 0, []

    def feed(self, chunk: bytes) -> int:
        if chunk: self.buf.extend(chunk)
        while True:
            if not self.hdus and len(self.buf) >= 6 and self.pos == 0 and self.buf[:6] != b"SIMPLE":
                raise FitsFormatError(f"stream does not start with a FITS primary header: {bytes(self.buf[:60])!r}")
            if (scanned := scan_header(self.buf, self.pos)) is None: break
            hdr_end, cards = scanned
            nbytes = data_size(cards)
            if len(self.buf) < hdr_end + nbytes: break
            self.hdus.append(RawHDU(bytes(self.buf[self.pos:hdr_end]), bytes(self.buf[hdr_end:hdr_end + nbytes]), cards))
            self.pos = hdr_end + padded(nbytes)
            if len(self.buf) < self.pos: break
        return len(self.hdus)

    def consumed_bytes(self) -> bytes:
        return bytes(self.buf[:min(self.pos, len(self.buf))]) if self.hdus else b""

def split_bytes(data: bytes) -> list[RawHDU]:
    s = FitsSplitter(); s.feed(data); return s.hdus

def image_array(hdu: RawHDU) -> np.ndarray:
    c = hdu.cards
    shape = tuple(int(c[f"NAXIS{i}"]) for i in range(int(c["NAXIS"]), 0, -1))
    arr = np.frombuffer(hdu.data_bytes, dtype=_BITPIX_DTYPE[int(c["BITPIX"])], count=int(np.prod(shape)))
    return arr.reshape(shape).astype(arr.dtype.newbyteorder("="))

def bintable_row0(header: fits.Header, data_bytes: bytes) -> dict[str, np.ndarray]:
    out, offset = {}, 0
    for i in range(1, int(header["TFIELDS"]) + 1):
        tform = str(header[f"TFORM{i}"]).strip()
        j = next((k for k, ch in enumerate(tform) if not ch.isdigit()), len(tform))
        rep, code = (int(tform[:j]) if j else 1), tform[j]
        if code not in _TFORM_DTYPE: raise FitsFormatError(f"unsupported TFORM {tform}")
        dt = np.dtype(_TFORM_DTYPE[code])
        vals = np.frombuffer(data_bytes, dtype=dt, count=rep, offset=offset).astype(dt.newbyteorder("="))
        offset += rep * dt.itemsize
        if (tdim := header.get(f"TDIM{i}")):
            vals = vals.reshape(tuple(int(x) for x in reversed(str(tdim).strip("() ").split(","))))
        out[str(header[f"TTYPE{i}"]).strip()] = vals
    return out
