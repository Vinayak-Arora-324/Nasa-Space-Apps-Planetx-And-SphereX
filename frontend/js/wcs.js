// Gnomonic (TAN) projection helpers: north-up, east-left, centre pixel c = (npix-1)/2.
import { D2R, R2D, wrap360, pad2 } from './blink/util.js';

function tanToSky(ra0, sd0, cd0, xi, eta) {
  const rho = Math.hypot(xi, eta);
  if (!rho) return { ra: ra0, dec: Math.asin(sd0) * R2D };
  const cc = Math.atan(rho), sc = Math.sin(cc), cosc = Math.cos(cc);
  return {
    ra: wrap360((ra0 * D2R + Math.atan2(xi * sc, rho * cd0 * cosc - eta * sd0 * sc)) * R2D),
    dec: Math.asin(cosc * sd0 + eta * sc * cd0 / rho) * R2D,
  };
}

export function makeWcs(ra0, dec0, scale, npix) {
  const c = (npix - 1) / 2, sd0 = Math.sin(dec0 * D2R), cd0 = Math.cos(dec0 * D2R);
  return {
    ra0, dec0, scale, npix, c,
    toPix(ra, dec) {
      const da = (ra - ra0) * D2R, d = dec * D2R, sd = Math.sin(d), cd = Math.cos(d), cda = Math.cos(da), cosc = sd0 * sd + cd0 * cd * cda;
      if (cosc <= 1e-6) return null;
      const xi = (cd * Math.sin(da) / cosc) * R2D * 3600, eta = ((cd0 * sd - sd0 * cd * cda) / cosc) * R2D * 3600;
      return { x: c - xi / scale, y: c - eta / scale, xi, eta };
    },
    toSky: (x, y) => tanToSky(ra0, sd0, cd0, (c - x) * scale / 3600 * D2R, (c - y) * scale / 3600 * D2R),
  };
}

export const mjdToYear = (mjd) => 2000 + (mjd - 51544.5) / 365.25;
export const mjdToDate = (mjd) => new Date((mjd - 40587) * 86400000);
export const fmtDate = (mjd, iso) => (iso || mjdToDate(mjd).toISOString()).replace('T', ' ').slice(0, 16) + ' UTC';
export const propagate = (ra, dec, pmra, pmdec, fromYear, toYear) => {
  const dt = toYear - fromYear, s = D2R / 3600000;
  return !dt || (!pmra && !pmdec) ? { ra, dec } : tanToSky(ra, Math.sin(dec * D2R), Math.cos(dec * D2R), (pmra || 0) * dt * s, (pmdec || 0) * dt * s);
};
export const fmtRA = (deg) => { const h = wrap360(deg) / 15, hh = Math.floor(h), m = (h - hh) * 60, mm = Math.floor(m); return `${pad2(hh)}h${pad2(mm)}m${((m - mm) * 60).toFixed(2).padStart(5, '0')}s`; };
export const fmtDec = (deg) => { const a = Math.abs(deg), d = Math.floor(a), m = (a - d) * 60, mm = Math.floor(m); return `${deg < 0 ? '−' : '+'}${pad2(d)}°${pad2(mm)}′${((m - mm) * 60).toFixed(1).padStart(4, '0')}″`; };
