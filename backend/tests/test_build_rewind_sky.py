"""Offline tests for backend/scripts/build_rewind_stars.py and build_rewind_sky.py: both committed rewind files are
reproduced byte for byte from the committed snapshots, --check passes, and a tampered snapshot fails clearly."""

from __future__ import annotations

import gzip
import importlib.util
import json
import shutil
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = ROOT / "backend" / "scripts"


def _load(name: str):
    sys.path.insert(0, str(SCRIPTS))   # build_rewind_sky imports build_rewind_stars
    try:
        spec = importlib.util.spec_from_file_location(name, SCRIPTS / f"{name}.py")
        mod = importlib.util.module_from_spec(spec)
        sys.modules[name] = mod
        spec.loader.exec_module(mod)
        return mod
    finally:
        sys.path.remove(str(SCRIPTS))


stars = _load("build_rewind_stars")
sky = _load("build_rewind_sky")


def test_stars_reproduce_committed_file():
    text, _ = stars.load_xhip(stars.SOURCES)
    out, n_stars, n_names = stars.build_doc(text)
    assert out == stars.OUT.read_bytes()
    assert (n_stars, n_names) == (3114, 28)


def test_sky_reproduces_committed_file():
    text, _ = stars.load_xhip(sky.SOURCES)
    d3, _ = sky.load_d3(sky.SOURCES)
    out, rep = sky.build_doc(text, d3)
    assert out == sky.OUT.read_bytes()
    assert (rep["extra_stars"], rep["star_names"], rep["constellations"], rep["figures"], rep["boundaries"],
            rep["dsos"]) == (31, 66, 89, 88, 257, 32)


def test_check_passes(capsys):
    for mod in (stars, sky):
        sys.argv = [mod.__name__, "--check"]
        assert mod.main() == 0
    assert "is up to date" in capsys.readouterr().out


def test_check_names_the_file_that_differs(tmp_path, capsys):
    bad = tmp_path / "rewind-stars.json"
    bad.write_bytes(stars.OUT.read_bytes()[:-1] + b" ")
    sys.argv = ["build_rewind_stars", "--check", "--out", str(bad)]
    assert stars.main() == 1
    assert str(bad) in capsys.readouterr().err


def test_snapshots_match_source_json():
    meta = json.loads((sky.SOURCES / "SOURCE.json").read_text())
    assert {f["file"] for f in meta["files"]} == {p.name for p in sky.SOURCES.glob("*.gz")}
    for f in meta["files"]:
        data = gzip.decompress((sky.SOURCES / f["file"]).read_bytes())
        assert stars.sha256(data) == f["sha256"] and len(data) == f["bytes"]
    assert [f for f in meta["files"] if f["file"] == stars.XHIP_FILE][0]["sha256"] == stars.XHIP_SHA256


@pytest.mark.parametrize("name", ["xhip-v137d-filtered.tsv.gz", "messier.json.gz"])
def test_tampered_snapshot_fails_clearly(tmp_path, name):
    shutil.copytree(sky.SOURCES, tmp_path / "src")
    src = tmp_path / "src"
    (src / name).write_bytes(gzip.compress(gzip.decompress((src / name).read_bytes()) + b"\n "))
    with pytest.raises(SystemExit, match=rf"{name}.*sha256"):
        if name.startswith("xhip"):
            stars.load_xhip(src)
        else:
            sky.load_d3(src)
