"""Build the synthetic cluster dataset used to test the static object loader."""
from __future__ import annotations

import sys
from pathlib import Path

_S = Path(__file__).resolve()
sys.path[:0] = [str(p) for p in (_S.parent, _S.parents[1]) if str(p) not in sys.path]
import _build_common as bc  # noqa: E402
from spherex_app import objects, objects_static  # noqa: E402

ROOT, SCRIPT_VERSION, CATALOGUE, SRC = bc.ROOT, 1, "Space Maps test fixture (synthetic)", "synthetic test value"
OUT, _files = ROOT / "backend/tests/fixtures/objects/fixture-clusters", bc.dir_files
CLUSTERS = [
    ("north-pole", "Fixture North Pole", 120.0, 89.5, 500.0, None, 8.0),
    ("south-pole", "Fixture South Pole", 300.0, -89.2, 800.0, None, 9.5),
    ("wrap-west", "Fixture Wrap West", 359.9, 10.0, 300.0, None, 7.0),
    ("wrap-east", "Fixture Wrap East", 0.1, 10.2, 350.0, 4.0, 6.5),
    ("band-edge", "Fixture Band Edge", 45.0, 20.0, 1200.0, None, 10.0),
    ("mid-sky", "Fixture Mid Sky", 180.0, 0.0, 150.0, 1.0, 5.5),
]

def build(out_dir: Path) -> dict:
    prov = bc.make_provenance("fixture-clusters", CATALOGUE, f"fixture {SCRIPT_VERSION}") | {"citation": "none (synthetic)", "url": None}
    q = lambda v, u=None: objects.quantity(v, SRC, "illustrative", u)  # noqa: E731
    recs = [objects.record(
        id=f"test:{key}", kind="cluster", name=name, designations=[],
        position={"model": "fixed", "ra": ra, "dec": dec, "epoch": 2016.0, "method": "assumed", "dist": q(d, "pc")},
        size={"radius": q(3.0, "pc"), "angular": None if diam is None else {"major": q(diam, "deg"), "minor": None, "pa": None}},
        props={"n_members": q(100)}, provenance=prov, evidence="illustrative", render={"mag": mag},
    ) for key, name, ra, dec, d, diam, mag in CLUSTERS]
    return objects_static.write_dataset(
        recs, out_dir, dataset="fixture-clusters", kinds=["cluster"],
        provenance={"catalogue": CATALOGUE, "version": f"fixture {SCRIPT_VERSION}", "citation": "none (synthetic)", "url": None, "source_sha256": None},
        build={"script": "backend/scripts/build_objects_fixture.py", "script_version": SCRIPT_VERSION}, band_deg=10, precedence=50)

def main() -> int:
    a = bc.dataset_parser(__doc__, OUT).parse_args()
    if a.check:
        return bc.check_dataset_dir(a.out, build, verify=False)
    m = build(a.out)
    print(f"wrote {m['count']} records in {len(m['tiles'])} tiles to {a.out}")
    return 0

if __name__ == "__main__":
    sys.exit(main())
