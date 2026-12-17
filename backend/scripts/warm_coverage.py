"""Pre-warm IRSA frame lists (SPHEREx exposure lists) for sky fields."""
from __future__ import annotations

import argparse, asyncio, math, re, sys, time
from pathlib import Path

_S = Path(__file__).resolve()
if str(_S.parents[1]) not in sys.path:
    sys.path.insert(0, str(_S.parents[1]))
from spherex_app import archive, cache, config  # noqa: E402

_LINE_RE = re.compile(r"^(\S+?)[\s,]+(\S+?)(?:[\s,]+(.*))?$")

def _centre(ra: float, dec: float) -> tuple[float, float]:
    if not (math.isfinite(ra) and math.isfinite(dec)) or not -90.0 <= dec <= 90.0:
        raise ValueError(f"invalid centre {ra} {dec}")
    ra = round(ra % 360.0, 7)
    return (0.0 if ra >= 360.0 else ra), round(dec + 0.0, 7)

def parse_field(s: str) -> tuple[float, float]:
    if not (m := _LINE_RE.match(s.strip())) or m.group(3):
        raise ValueError(f"expected 'RA DEC' in degrees, got {s!r}")
    return _centre(float(m.group(1)), float(m.group(2)))

def read_fields_file(path) -> list[tuple[float, float, str]]:
    out = []
    for n, raw in enumerate(Path(path).read_text().splitlines(), 1):
        if not (line := raw.strip()) or line.startswith("#"):
            continue
        if not (m := _LINE_RE.match(line)):
            raise ValueError(f"{path}:{n}: expected 'ra dec [label]', got {line!r}")
        try:
            ra, dec = _centre(float(m.group(1)), float(m.group(2)))
        except ValueError as e:
            raise ValueError(f"{path}:{n}: {e}") from None
        out.append((ra, dec, (m.group(3) or "").strip()))
    return out

def grid_fields(ra_min: float, ra_max: float, dec_min: float, dec_max: float, step: float) -> list[tuple[float, float]]:
    if not step > 0 or not (-90.0 <= dec_min <= dec_max <= 90.0) or abs(ra_max - ra_min) >= 360.0:
        raise ValueError("invalid grid bounds or step")
    width, n_dec, out = (ra_max - ra_min) % 360.0, math.floor((dec_max - dec_min) / step + 1e-9), []
    for i in range(n_dec + 1):
        dec = min(90.0, dec_min + i * step)
        n_ra = max(1, round(width / (step / max(math.cos(math.radians(dec)), 0.05))))
        out.extend(_centre(ra_min + width * j / n_ra, dec) for j in range(n_ra + 1))
    return out

_keys = lambda ra, dec: ((k := (round(ra, 6), round(dec, 6))), cache.key_hash("frames-v1", *k))  # noqa: E731
_disk_fresh = lambda ra, dec: None if (d := cache.get_json_aged("frames", _keys(ra, dec)[1])) is None or d[1] >= config.FRAMES_DISK_TTL_S else (len(archive.parse_frame_rows(d[0])), d[1])  # noqa: E731

async def warm_field(ra: float, dec: float, force: bool, sem: asyncio.Semaphore) -> dict:
    if not force and (hit := _disk_fresh(ra, dec)) is not None:
        return {"ra": ra, "dec": dec, "status": "fresh", "n_frames": hit[0], "age_s": hit[1]}
    key, dkey, t0 = *_keys(ra, dec), time.monotonic()
    async with sem:
        try:
            frames = await archive._query_frames(ra, dec, key, dkey)
        except Exception as e:  # noqa: BLE001
            return {"ra": ra, "dec": dec, "status": "failed", "error": str(e) or type(e).__name__, "seconds": time.monotonic() - t0}
    return {"ra": ra, "dec": dec, "status": "queried", "n_frames": len(frames), "seconds": time.monotonic() - t0}

async def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("fields", nargs="*", metavar="FIELD")
    ap.add_argument("--file", type=Path)
    ap.add_argument("--grid", nargs=5, type=float, metavar=("RA_MIN", "RA_MAX", "DEC_MIN", "DEC_MAX", "STEP"))
    ap.add_argument("--concurrency", type=int, default=2)
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args(argv)
    try:
        if a.concurrency < 1:
            raise ValueError("--concurrency must be at least 1")
        fields = [(*parse_field(s), "") for s in a.fields] + (read_fields_file(a.file) if a.file else []) + ([(r, d, "") for r, d in grid_fields(*a.grid)] if a.grid else [])
        if not fields:
            raise ValueError("no fields given (positional, --file or --grid)")
    except (ValueError, OSError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 2
    unique = list({_keys(ra, dec)[0]: (ra, dec, label) for ra, dec, label in reversed(fields)}.values())[::-1]
    if a.dry_run:
        for ra, dec, label in unique:
            hit = None if a.force else _disk_fresh(ra, dec)
            st = "would query" if hit is None else f"would skip (fresh, cached {hit[1] / 3600:.1f} h ago, {hit[0]} frames)"
            print(f"{ra:11.7f} {dec:+11.7f}  {st}" + (f"  [{label}]" if label else ""), flush=True)
        print(f"{len(unique)} fields", flush=True)
        return 0
    sem, counts, labels, t0 = asyncio.Semaphore(a.concurrency), {"queried": 0, "fresh": 0, "failed": 0}, {(ra, dec): label for ra, dec, label in unique}, time.monotonic()
    tasks = [asyncio.ensure_future(warm_field(ra, dec, a.force, sem)) for ra, dec, _ in unique]
    try:
        for fut in asyncio.as_completed(tasks):
            r = await fut
            counts[r["status"]] += 1
            body = f"{r['n_frames']} frames  {r['seconds']:.1f} s" if r["status"] == "queried" else f"fresh (cached {r['age_s'] / 3600:.1f} h ago, {r['n_frames']} frames)" if r["status"] == "fresh" else f"FAILED {r['error']}"
            lbl = labels[(r["ra"], r["dec"])]
            print(f"{r['ra']:11.7f} {r['dec']:+11.7f}  {body}" + (f"  [{lbl}]" if lbl else ""), flush=True)
    finally:
        for t in tasks:
            t.cancel()
        await archive.close()
    print(f"queried {counts['queried']}, fresh {counts['fresh']}, failed {counts['failed']} in {time.monotonic() - t0:.1f} s", flush=True)
    return 1 if counts["failed"] else 0

if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
