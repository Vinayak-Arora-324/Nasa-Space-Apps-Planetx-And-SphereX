"""HTTP routes for the movers workstream (`app.include_router(movers_api.router)`)."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query

from . import archive, config, movers

router = APIRouter(prefix="/api/movers", tags=["movers"])

def params_dep(ra: float, dec: float, fov: float = 0.1, scale: float = config.NATIVE_SCALE_ARCSEC,
               detectors: str = "1,2,3,4,5,6", mjd_min: float | None = None, mjd_max: float | None = None,
               max_frames: int = config.MAX_FRAMES_DEFAULT, per_visit: int | None = Query(None)) -> movers.Params:
    from .main import _bad, _check_common, _check_pos, _parse_detectors
    ra, dec = _check_pos(ra, dec)
    _check_common(fov, scale, max_frames)
    if per_visit is not None and per_visit < 1: _bad("per_visit must be >= 1")
    return movers.Params(ra, dec, fov, scale, tuple(_parse_detectors(detectors)), mjd_min, mjd_max, max_frames, per_visit)

def _job(job: str) -> movers.Job:
    if (j := movers.JOBS.get(job)) is None: raise HTTPException(status_code=404, detail="unknown job")
    return j

@router.get("/known")
async def known(p: movers.Params = Depends(params_dep)):
    return await movers.known_objects(p, await movers.select_frames_for(p))

@router.get("/linked")
async def linked(p: movers.Params = Depends(params_dep)):
    try: return await movers.linked_movers(p, await movers.select_frames_for(p))
    except archive.UpstreamError: raise
    except RuntimeError as e: return {"movers": [], "error": str(e)}

@router.get("/search/start")
async def search_start(p: movers.Params = Depends(params_dep)):
    job, cached = await movers.start_search(p)
    return {"job": job.id, "cached": cached}

@router.get("/search/status")
async def search_status(job: str): return _job(job).status()

@router.get("/search/cancel")
async def search_cancel(job: str):
    j = _job(job); movers.cancel_job(j)
    return {"job": j.id, "state": j.state}
