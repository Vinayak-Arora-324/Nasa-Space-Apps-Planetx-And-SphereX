"""Build the Milky Way glow behind 3D stars (frontend/data/milkyway.webp + .json) from NASA SVS 4851."""
from __future__ import annotations

import argparse, json, subprocess, sys, tempfile
from pathlib import Path
import httpx, numpy as np

ROOT = Path(__file__).resolve().parents[2]
OUT_IMG, OUT_META = ROOT / "frontend/data/milkyway.webp", ROOT / "frontend/data/milkyway.json"
SRC_URL = "https://svs.gsfc.nasa.gov/vis/a000000/a004800/a004851/starmap_2020_4k.exr"
W, H, SMUDGE = 4096, 2048, 1.8
_F32_OUT = ("-depth", "32", "-define", "quantum:format=floating-point", "RGB:-")

magick = lambda *args, stdin=None: subprocess.run(["magick", *args], input=stdin, stdout=subprocess.PIPE, check=True).stdout  # noqa: E731
read_float = lambda *args, stdin=None: np.frombuffer(magick(*args, *_F32_OUT, stdin=stdin), dtype="<f4").reshape(H, W, 3).copy()  # noqa: E731
srgb_encode = lambda x: np.where(x <= 0.0031308, 12.92 * x, 1.055 * np.power(np.maximum(x, 0.0031308), 1 / 2.4) - 0.055)  # noqa: E731

def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--exr", type=Path, help="a saved starmap_2020_4k.exr (downloaded when omitted)")
    args = ap.parse_args()
    with tempfile.TemporaryDirectory() as tmp:
        src = args.exr or (Path(tmp) / "starmap_2020_4k.exr")
        if args.exr is None:
            print(f"downloading {SRC_URL}", file=sys.stderr)
            with httpx.stream("GET", SRC_URL, timeout=600, follow_redirects=True) as r, src.open("wb") as f:
                r.raise_for_status()
                for chunk in r.iter_bytes():
                    f.write(chunk)
        glow = read_float(str(src), "-statistic", "Median", "9x9", "-statistic", "Median", "5x5")
    wide = read_float("-size", f"{W}x{H}", *_F32_OUT, "-resize", "1024x512!", "-statistic", "Median", "9x9", "-resize", f"{W}x{H}!", stdin=glow.astype("<f4").tobytes())
    luma = np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
    glow = np.maximum(glow * np.minimum(1.0, SMUDGE * (wide @ luma) / np.maximum(glow @ luma, 1e-9))[..., None], 0.0)
    scale = float(np.percentile(glow.max(axis=2), 99.97))
    img = np.clip(np.rint(srgb_encode(np.clip(glow / scale, 0.0, 1.0)) * 255.0), 0, 255).astype(np.uint8)
    OUT_IMG.parent.mkdir(parents=True, exist_ok=True)
    magick("-size", f"{W}x{H}", "-depth", "8", "RGB:-", "-define", "webp:lossless=false", "-quality", "92", str(OUT_IMG), stdin=img.tobytes())
    OUT_META.write_text(json.dumps({
        "image": OUT_IMG.name, "width": W, "height": H,
        "projection": "plate carree, ICRS; u = 0.5 - RA/360 (mod 1), v = 0.5 - Dec/180",
        "encoding": "sRGB 8-bit; linear = srgb_decode(texel) * scale (in the source map's linear units)",
        "scale": scale, "median": float(np.median(glow.max(axis=2))),
        "credit": "NASA/Goddard Space Flight Center Scientific Visualization Studio, Deep Star Maps 2020 (Hipparcos-2, Tycho-2, Gaia DR2); resolved stars removed",
        "source": "https://svs.gsfc.nasa.gov/4851",
    }, indent=2) + "\n")
    print(f"wrote {OUT_IMG} ({OUT_IMG.stat().st_size / 1e6:.2f} MB) and {OUT_META}", file=sys.stderr)
    return 0

if __name__ == "__main__":
    sys.exit(main())
