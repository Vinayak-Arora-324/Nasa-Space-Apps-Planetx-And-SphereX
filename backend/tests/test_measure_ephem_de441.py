"""Offline tests for backend/scripts/measure_ephem_de441.py: --check reproduces frontend/js/blink/ephem-envelope.js from the
committed DE441 snapshots and the current ephem.js (through node), and a tampered snapshot or envelope fails."""

from __future__ import annotations

import gzip
import importlib.util
import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "backend" / "scripts" / "measure_ephem_de441.py"

spec = importlib.util.spec_from_file_location("measure_ephem_de441", SCRIPT)
m = importlib.util.module_from_spec(spec)
sys.modules["measure_ephem_de441"] = m
spec.loader.exec_module(m)

needs_node = pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")


@needs_node
def test_envelope_reproduces_from_snapshots():
    text, res, cc, src = m.build()
    assert text == m.OUT.read_text(encoding="utf-8")
    assert len(res["dates"]) == sum(f["rows"] for f in src["files"])
    assert min(res["counts"]) >= 3   # the last, partial bin (15,000 CE)


@needs_node
def test_check_cli_passes_and_needs_no_kernel():
    r = subprocess.run([sys.executable, str(SCRIPT), "--check"], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    assert "matches" in r.stdout


def test_cross_check_is_within_the_envelope_rounding():
    hz, ker, _ = m.load_snapshots(m.SOURCES)
    cc = m.cross_check(hz, ker)
    assert len(cc["jd"]) == 5
    m.check_cross(cc)   # does not raise
    assert max(cc["geo_arcsec"].values()) / 3600 < m.GEO_ROUND


def test_tampered_snapshot_fails(tmp_path):
    shutil.copytree(m.SOURCES, tmp_path / "s")
    p = tmp_path / "s" / m.FILES["horizons"]
    doc = json.loads(gzip.decompress(p.read_bytes()))
    doc["geo"]["moon"][0][0] += 1000.0
    m.write_gz(p, m.dumps(doc))
    with pytest.raises(SystemExit, match="sha256"):
        m.load_snapshots(tmp_path / "s")


def test_refresh_tails_need_the_kernel(tmp_path):
    r = subprocess.run([sys.executable, str(SCRIPT), "--refresh", "--kernel", str(tmp_path / "missing.bsp")], capture_output=True, text=True)
    assert r.returncode != 0
    assert "the DE441 tails need the kernel" in r.stderr
    r = subprocess.run([sys.executable, str(SCRIPT), "--refresh"], capture_output=True, text=True)
    assert "the DE441 tails need the kernel" in r.stderr


def test_source_json_records_the_kernel():
    src = json.loads((m.SOURCES / "SOURCE.json").read_text(encoding="utf-8"))
    k = src["kernel"]
    assert k["url"].endswith("/de441.bsp") and k["bytes"] == m.KERNEL_BYTES and len(k["sha256"]) == 64
    assert "not committed" in k["note"] and k["jplephem"]
