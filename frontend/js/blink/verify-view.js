// Pure helpers for Space Maps' cross-check & limitations panel (no DOM).
import { positionAt } from './movers.js';

const fmtMag = (v) => (Number.isFinite(v) ? v.toFixed(2) : null);
const fmtFlux = (m) => {
  if (!Number.isFinite(m)) return '—';
  const a = Math.abs(m);
  return a >= 1000 ? `${(m / 1000).toFixed(2)} Jy` : a >= 1 ? `${m.toFixed(2)} mJy` : a >= 0.001 ? `${(m * 1000).toFixed(1)} µJy` : `${m.toExponential(1)} mJy`;
};

/** Sky coordinates + epoch for a mover (selected candidate or known body) at the current frame MJD. */
export function moverSkyAt(mover, mjd, wcs) {
  const pts = mover?.pts;
  if (!mover || !wcs || !Array.isArray(pts) || !pts.length) return null;
  const lo = pts[0].mjd, hi = pts.at(-1).mjd;
  const useMjd = Number.isFinite(mjd) ? Math.min(Math.max(mjd, lo), hi) : pts[Math.floor(pts.length / 2)].mjd;
  const pt = positionAt(mover, useMjd);
  if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return null;
  const sky = wcs.toSky(pt.x, pt.y);
  if (!sky || !Number.isFinite(sky.ra) || !Number.isFinite(sky.dec)) return null;
  return { ra: sky.ra, dec: sky.dec, mjd: Number.isFinite(useMjd) ? useMjd : null, label: mover.label || mover.short || 'Selected mover', kind: mover.kind || 'mover' };
}

function formatCounterpart(d) {
  if (d.catalog === '2MASS') {
    const parts = [['J', d.j_mag], ['H', d.h_mag], ['Ks', d.k_mag]].map(([k, v]) => (fmtMag(v) ? `${k}=${fmtMag(v)}` : null)).filter(Boolean);
    return `${d.catalog} ${d.id} · ${d.sep_arcsec}″${parts.length ? ` · ${parts.join(' ')}` : ''}`;
  }
  if (d.catalog === 'AllWISE') {
    const parts = [['W1', d.w1_mag], ['W2', d.w2_mag]].map(([k, v]) => (fmtMag(v) ? `${k}=${fmtMag(v)}` : null)).filter(Boolean);
    if (Number.isFinite(d.w1_w2)) parts.push(`W1−W2=${d.w1_w2.toFixed(2)}`);
    return `${d.catalog} ${d.id} · ${d.sep_arcsec}″${parts.length ? ` · ${parts.join(' ')}` : ''}`;
  }
  const parts = [['g', d.g_mag], ['r', d.r_mag], ['i', d.i_mag], ['z', d.z_mag]].map(([k, v]) => (fmtMag(v) ? `${k}=${fmtMag(v)}` : null)).filter(Boolean);
  return `${d.catalog} ${d.id} · ${d.sep_arcsec}″${parts.length ? ` · ${parts.join(' ')}` : ''}`;
}

/** Structure a `/api/verify` JSON payload into clean UI sections for Space Maps. */
export function verifyGroups(data) {
  const limitations = Array.isArray(data?.limitations) ? data.limitations.filter(Boolean) : [];
  const movers = (data?.known_movers || []).slice(0, 6).map((m) =>
    `${m.name || 'Unnamed'}${m.class ? ` (${m.class})` : ''} · ${m.sep_arcsec}″ · ${m.rate_arcsec_h}″/h${Number.isFinite(m.vmag) ? ` · V=${m.vmag.toFixed(1)}` : ''} · ${m.source}`);
  const variables = (data?.variables || []).slice(0, 6).map((v) =>
    `${v.name}${v.type ? ` [${v.type}]` : ''} · ${v.sep_arcsec}″${Number.isFinite(v.period_d) ? ` · P=${v.period_d.toFixed(1)} d` : ''} · ${v.source}`);
  const counterparts = (data?.deep_sources || []).slice(0, 8).map(formatCounterpart);
  const sed = (data?.sed_points || []).filter((p) => p.in_spherex).map((p) =>
    `${p.catalog} ${p.band} (${p.wavelength_um.toFixed(2)} µm): ${fmtFlux(p.flux_mjy)} (${p.mag.toFixed(2)} mag)`);
  const sourceStatus = Object.entries(data?.sources || {}).map(([name, st]) => ({
    name,
    ok: st?.status === 'ok',
    text: st?.status === 'ok' ? (st.provider || 'ok') : (st?.status || 'error'),
  }));
  return { limitations, movers, variables, counterparts, sed, sourceStatus };
}
