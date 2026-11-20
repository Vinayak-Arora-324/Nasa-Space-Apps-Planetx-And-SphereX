"""Fixture for the Phase 6 overlap test (docs/object-framework.md section 21.7.1): the server's ephemeris at 20 dates in 1900-2100.

    cd backend && uv run python ../frontend/tests/fixtures/make_phase6_overlap.py

Writes phase6-overlap.json next to this script: for each TT Julian Day, ERFA epv00 (heliocentric Earth), plan94 (planets,
heliocentric) and moon98 (geocentric Moon, GCRS), AU, ICRS axes. The server's geometric geocentric direction of a planet is
plan94 - epv00 Earth, of the Sun -epv00 Earth, of the Moon moon98.
"""
import json
from pathlib import Path

import erfa

PLAN94_NP = {"mercury": 1, "venus": 2, "mars": 4, "jupiter": 5, "saturn": 6, "uranus": 7}
N = 20
JD0, JD1 = 2415020.5, 2488069.5   # 1900-01-01 .. 2099-12-31
dates = []
for k in range(N):
    jd = round(JD0 + (k + 0.37) * (JD1 - JD0) / N, 4)   # offset so no date sits on a round epoch
    earth = erfa.epv00(jd, 0.0)[0]["p"]
    dates.append({"jd": jd, "earth": [float(c) for c in earth],
                  "plan94": {n: [float(c) for c in erfa.plan94(jd, 0.0, np_)[0]] for n, np_ in PLAN94_NP.items()},
                  "moon98": [float(c) for c in erfa.moon98(jd, 0.0)["p"]]})
out = Path(__file__).resolve().parent / "phase6-overlap.json"
out.write_text(json.dumps({"generator": "make_phase6_overlap.py", "pyerfa": erfa.__version__, "units": "AU, ICRS axes, TT jd", "dates": dates}, indent=1))
print(out, len(dates))
