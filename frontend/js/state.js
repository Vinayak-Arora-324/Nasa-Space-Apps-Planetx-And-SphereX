// URL-backed view state for the analysis page.
const NUM = new Set(['ra', 'dec', 'fov', 'pmra', 'pmdec', 'epoch', 'sdet', 'cap', 'hi', 'speed', 'mjd_min', 'mjd_max', 'frame']);
const BOOL = new Set(['embed', 'lock', 'bg', 'marker', 'flags', 'gaia', 'catwise', 'twomass', 'smooth', 'ignoreflag', 'median', 'play']);
const LIST = new Set(['det', 'flagbits']);

export const DEFAULTS = {
  ra: null, dec: null, fov: 0.1, q: '', pmra: null, pmdec: null, epoch: null,
  det: [1, 2, 3, 4, 5, 6], sdet: null, mode: 'frames', stretch: 'asinh', cmap: 'gray',
  embed: false, lock: true, bg: true, marker: true, flags: false, gaia: false, catwise: false, twomass: false,
  smooth: false, hi: 99.5, speed: 6, cap: 400, mjd_min: null, mjd_max: null,
  median: true, ignoreflag: false, ea: null, eb: null, frame: null, play: true, flagbits: null, loop: 'loop',
  rgb: '5,3,1', estack: 'all', catdepth: 'mid',
};
export const S = { ...DEFAULTS, det: [...DEFAULTS.det] };

export function readURL() {
  const p = new URLSearchParams(location.search);
  for (const [k, def] of Object.entries(DEFAULTS)) {
    if (!p.has(k)) continue;
    const v = p.get(k);
    S[k] = NUM.has(k) ? (isFinite(+v) ? +v : def)
      : BOOL.has(k) ? (v === '1' || v === 'true')
      : LIST.has(k) ? ((l) => l.length ? l : def)(v.split(',').map(Number).filter(isFinite))
      : v;
  }
  if (p.has('name') && !p.has('q')) S.q = p.get('name');
}
export function writeURL() {
  const p = new URLSearchParams();
  for (const [k, def] of Object.entries(DEFAULTS)) {
    const v = S[k];
    if (v == null || v === '' || JSON.stringify(v) === JSON.stringify(def)) continue;
    p.set(k, BOOL.has(k) ? (v ? '1' : '0') : Array.isArray(v) ? v.join(',') : typeof v === 'number' ? String(+v.toFixed(7)) : v);
  }
  history.replaceState(null, '', p.toString() ? `?${p}` : location.pathname);
}
export const set = (patch) => { Object.assign(S, patch); writeURL(); };
export const linkURL = (embed) => { const u = new URL(location.href); u.searchParams.delete('embed'); if (embed) u.searchParams.set('embed', '1'); return u.toString(); };
