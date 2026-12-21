// Same-origin parent <-> iframe bridge for embedded 3D views (Option 1).
// Pure helpers keep URL generation, safe return FoV, and message validation unit-testable.
import { clamp, fmtDeg, wrap360 } from './util.js';

export const MSG_READY = 'spacemaps:scene3d:ready';
export const MSG_BACK = 'spacemaps:scene3d:back';
export const MSG_PATCH = 'spacemaps:scene3d:patch';
export const VALID_TYPES = new Set([MSG_READY, MSG_BACK, MSG_PATCH]);

export const MIN_RETURN_FOV = 35;
export const DEFAULT_RETURN_FOV = 85;
export const MAX_RETURN_FOV = 95;

export function safeReturnFov(prevFov, fallbackFov = DEFAULT_RETURN_FOV) {
  const fb = clamp(Number.isFinite(fallbackFov) ? fallbackFov : DEFAULT_RETURN_FOV, MIN_RETURN_FOV, MAX_RETURN_FOV);
  if (Number.isFinite(prevFov) && prevFov >= MIN_RETURN_FOV) {
    return clamp(prevFov, MIN_RETURN_FOV, MAX_RETURN_FOV);
  }
  return fb;
}

export function buildScene3dUrl(
  { ra, dec, width = null, band = null, defaultWidth = 0.5, defaultBand = 2, named = null, sel = [] } = {},
  { embedded = false } = {},
) {
  const p = new URLSearchParams({
    ra: fmtDeg(wrap360(Number.isFinite(ra) ? ra : 0)),
    dec: fmtDeg(clamp(Number.isFinite(dec) ? dec : 0, -89.99, 89.99)),
  });
  if (Number.isFinite(width) && width !== defaultWidth) p.set('width', String(width));
  if (Number.isInteger(band) && band !== defaultBand) p.set('band', String(band));
  if (named?.name) {
    p.set('name', String(named.name).slice(0, 80));
    if (Number.isFinite(named.plx) && named.plx > 0) p.set('plx', String(named.plx));
  }
  if (Array.isArray(sel)) {
    for (const id of sel) if (typeof id === 'string' && id.trim()) p.append('sel', id.trim());
  }
  if (embedded) p.set('embedded', '1');
  return `scene3d.html?${p}`;
}

export function isEmbeddedWindow(win = typeof window !== 'undefined' ? window : null, search = typeof location !== 'undefined' ? location.search : '') {
  if (!win || !win.parent || win.parent === win) return false;
  try {
    return new URLSearchParams(search).get('embedded') === '1';
  } catch (_) {
    return false;
  }
}

export function postToParent(payload, { win = typeof window !== 'undefined' ? window : null, origin = typeof location !== 'undefined' ? location.origin : '' } = {}) {
  if (!win?.parent || win.parent === win) return false;
  const targetOrigin = origin && origin !== 'null' ? origin : '*';
  try {
    win.parent.postMessage(payload, targetOrigin);
    return true;
  } catch (_) {
    return false;
  }
}

const finiteCoord = (v, lo, hi) => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : null);

export function parseBridgeMessage(event, expectedOrigin = '', expectedSource = null) {
  if (!event || typeof event.data !== 'object' || !event.data) return null;
  if (expectedOrigin && expectedOrigin !== 'null' && event.origin !== expectedOrigin) return null;
  if (expectedSource && event.source && event.source !== expectedSource) return null;
  const d = event.data;
  if (!VALID_TYPES.has(d.type)) return null;

  if (d.type === MSG_READY) {
    return { type: MSG_READY, hasGaia: !!d.hasGaia, error: !!d.error };
  }

  const ra = finiteCoord(d.ra, 0, 360);
  const dec = finiteCoord(d.dec, -90, 90);
  if (d.type === MSG_BACK) {
    return { type: MSG_BACK, ra: ra !== null ? wrap360(ra) : null, dec };
  }

  if (d.type === MSG_PATCH) {
    if (ra === null || dec === null) return null;
    const width = finiteCoord(d.width, 0.05, 3.5);
    const band = Number.isInteger(d.band) && d.band >= 1 && d.band <= 6 ? d.band : null;
    const plx = typeof d.plx === 'number' && Number.isFinite(d.plx) && d.plx > 0 ? d.plx : null;
    const name = typeof d.name === 'string' ? d.name.trim().slice(0, 80) : '';
    return { type: MSG_PATCH, ra: wrap360(ra), dec, width, band, name, plx };
  }

  return null;
}
