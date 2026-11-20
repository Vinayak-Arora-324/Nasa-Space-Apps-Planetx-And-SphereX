"""Offline tests for backend/scripts/build_rewind_dso.py: the 32 deep-sky entries of "Turn back the sky" as shared
records, the mapping offsets, 47 Tucanae's OpenNGC direction, byte-identical rebuilds and `--check`
(docs/object-framework.md 21.5)."""

from __future__ import annotations

import gzip
import importlib.util
import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "backend" / "scripts" / "build_rewind_dso.py"


def _script():
    spec = importlib.util.spec_from_file_location("build_rewind_dso", SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    sys.modules["build_rewind_dso"] = mod
    spec.loader.exec_module(mod)
    return mod


b = _script()

# key -> offset in arcmin from the design's table (docs/object-framework.md 21.5.2)
OFFSETS = {"lmc": 0.01, "smc": 0.02, "gc": 0.0, "M31": 0.46, "M33": 0.91, "M51": 0.36, "M81": 0.26, "M82": 0.48,
           "M83": 0.22, "M87": 0.64, "M101": 0.10, "M104": 0.41, "M42": 4.08, "carina": 0.62, "M8": 1.54,
           "M16": 4.23, "M17": 0.74, "M20": 3.95, "M27": 0.28, "M57": 0.35, "M1": 0.48, "coalsack": 67.7,
           "M45": 3.88, "hyades": 12.87, "M44": 19.38, "M7": 0.70, "M6": 2.26, "M11": 0.74, "omegacen": 10.49,
           "M13": 3.53, "doublecl": 0.79, "47tuc": 0.02}


@pytest.fixture(scope="module")
def built():
    return b.build()


def test_thirty_two_entries_and_records(built):
    text, rep = built
    doc = json.loads(text)
    assert doc["format"] == "space-maps.rewind-dso/1" and doc["schema"] == "space-maps.objects/1"
    assert len(doc["entries"]) == 32 == rep["entries"]
    ids = {i for e in doc["entries"] for i in e["ids"]}
    assert len(ids) == len(doc["records"]) == 32 - 1 + 1  # 31 entries with one id, the Double Cluster with two
    assert [r["id"] for r in doc["records"]] == sorted(ids)
    assert all("in_cone" not in r for r in doc["records"])
    assert ids == {r["id"] for r in doc["records"]}


def test_entries_follow_todays_list():
    sky = json.loads((ROOT / "frontend" / "data" / "rewind-sky.json").read_text(encoding="utf-8"))
    if "dsos" not in sky:
        pytest.skip("rewind-sky.json no longer holds the hand list")
    ids = b.load_ids()
    assert [(e["key"], e["label"], e["type"], e["prio"], e.get("anchor_hip")) for e in ids] == \
        [(d["id"], d["name"], d["type"], d["prio"], d.get("hip")) for d in sky["dsos"]]
    assert [e["hand"] for e in ids] == [[d["ra"], d["dec"]] for d in sky["dsos"]]


def test_special_entries(built):
    ents = {e["key"]: e for e in json.loads(built[0])["entries"]}
    assert ents["doublecl"]["ids"] == ["hr23:NGC_869", "hr23:NGC_884"]
    assert ents["M45"]["anchor_hip"] == 17702 and ents["hyades"]["anchor_hip"] == 20894
    assert "hand" not in ents["M45"]
    t = ents["47tuc"]
    assert t["ids"] == [] and t["note"]
    assert t["direction"] == {"ra": 6.022333, "dec": -72.081444, "src": "OpenNGC v20260501 (NGC 104)",
                              "tier": "catalogue"}


def test_47tuc_direction_equals_the_openngc_row(built):
    row = b.openngc_row("NGC0104")
    assert (row["RA"], row["Dec"]) == ("00:24:05.36", "-72:04:53.2")
    d = {e["key"]: e for e in json.loads(built[0])["entries"]}["47tuc"]["direction"]
    assert d["ra"] == pytest.approx((0 + 24 / 60 + 5.36 / 3600) * 15, abs=1e-6)
    assert d["dec"] == pytest.approx(-(72 + 4 / 60 + 53.2 / 3600), abs=1e-6)


def test_offsets_match_the_design(built):
    got = {k: off for k, _rid, off in built[1]["offsets"]}
    assert set(got) == set(OFFSETS)
    for k, want in OFFSETS.items():
        assert got[k] == pytest.approx(want, abs=0.05), k


def test_every_id_resolves_and_missing_is_named(tmp_path, monkeypatch):
    doc = json.loads(b.IDS.read_text(encoding="utf-8"))
    doc["entries"][0]["ids"] = ["ongc:NOT-THERE"]
    p = tmp_path / "ids.json"
    p.write_text(json.dumps(doc), encoding="utf-8")
    monkeypatch.setattr(b, "IDS", p)
    with pytest.raises(b.BuildError, match="ongc:NOT-THERE"):
        b.build()


def test_committed_file_is_a_byte_identical_rebuild(built):
    assert b.OUT.read_text(encoding="utf-8") == built[0]
    assert b.main(["--check"]) == 0


def test_size_cap(built, monkeypatch):
    rep = built[1]
    assert rep["raw"] < 150_000 and rep["gzip"] < 15_000
    assert rep["gzip"] == len(gzip.compress(built[0].encode(), 9, mtime=0))
    monkeypatch.setattr(b, "SIZE_LIMIT", 1000)
    with pytest.raises(b.BuildError, match="above"):
        b.build()


def test_credit_names_each_used_dataset(built):
    credit = json.loads(built[0])["credit"]
    assert set(credit) == {"galaxies", "nebulae", "hr23-clusters", "bh-curated"}
    assert "Gaia" in credit["hr23-clusters"]["credit"] and "OpenNGC" in credit["galaxies"]["credit"]


def test_check_fails_naming_a_changed_record(tmp_path, monkeypatch, capsys):
    doc = json.loads(b.OUT.read_text(encoding="utf-8"))
    doc["records"][0]["name"] = "Changed"
    changed = doc["records"][0]["id"]
    out = tmp_path / "rewind-dso.json"
    out.write_text(b.dumps(doc), encoding="utf-8")
    monkeypatch.setattr(b, "OUT", out)
    assert b.main(["--check"]) == 1
    assert f"record {changed}" in capsys.readouterr().err


def test_check_fails_when_the_input_record_changes(tmp_path, monkeypatch, capsys):
    """A rebuilt dataset that changes a record makes --check fail naming it (the dataset is a temp copy)."""
    import shutil
    objs = tmp_path / "objects"
    shutil.copytree(b.OBJECTS / "bh-curated", objs / "bh-curated")
    for d in ("galaxies", "nebulae", "hr23-clusters"):
        (objs / d).symlink_to(b.OBJECTS / d)
    tile = next((objs / "bh-curated" / "tiles").glob("*.json"))
    for t in sorted((objs / "bh-curated" / "tiles").glob("*.json")):
        if "Sgr A*" in t.read_text(encoding="utf-8"):
            tile = t
    tile.write_text(tile.read_text(encoding="utf-8").replace("Sagittarius A*", "Sagittarius B*"), encoding="utf-8")
    monkeypatch.setattr(b, "OBJECTS", objs)
    assert b.main(["--check"]) == 1
    assert "record bh:Sgr A*" in capsys.readouterr().err
