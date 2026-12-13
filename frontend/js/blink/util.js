// Shared helpers: maths, coordinate parsing/formatting, URL state, DOM builder.
export const D2R = Math.PI / 180, R2D = 180 / Math.PI;
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const smooth = (x) => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };
export const smoothstep = (a, b, x) => smooth((x - a) / (b - a));
export const lerp = (a, b, t) => a + (b - a) * t;
export const lerpLog = (a, b, t) => Math.exp(lerp(Math.log(a), Math.log(b), t));
export const wrap360 = (a) => ((a % 360) + 360) % 360;
export const dRA = (a, b) => { const d = wrap360(b - a); return d > 180 ? d - 360 : d; };
export const pad2 = (v, w = 2) => String(v).padStart(w, '0');
export const dirName = (deg) => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(wrap360(deg) / 45) % 8];
export const separation = (ra1, dec1, ra2, dec2) => 2 * Math.asin(Math.min(1, Math.sqrt(Math.sin((dec2 - dec1) * D2R / 2) ** 2 + Math.cos(dec1 * D2R) * Math.cos(dec2 * D2R) * Math.sin((ra2 - ra1) * D2R / 2) ** 2))) * R2D;

export const RA_ERROR = 'Right ascension should be 0–360° or 00:00:00–23:59:59.';
export const DEC_ERROR = 'Declination should be between −90° and +90°.';
function parseCoord(str, isRA) {
  const s = String(str).trim().replace(/[−–—]/g, '-'); if (!s) return null;
  let v;
  if (/^[+-]?\d+(\.\d+)?$/.test(s)) v = parseFloat(s);
  else {
    const t = s.replace(/[hdms°′″'":]/gi, ' ').trim().split(/\s+/);
    if (t.length < 2 || t.length > 3 || !t.every((x) => /^\d+(\.\d+)?$/.test(x.replace(/^[+-]/, '')))) return null;
    const [a, b = 0, c = 0] = t.map(parseFloat), neg = t[0].startsWith('-');
    if (b >= 60 || c >= 60 || (isRA && neg)) return null;
    v = (Math.abs(a) + b / 60 + c / 3600) * (isRA ? 15 : neg ? -1 : 1);
  }
  return isRA ? (v >= 0 && v < 360 ? v : null) : (v >= -90 && v <= 90 ? v : null);
}
export const parseRA = (s) => parseCoord(s, true), parseDec = (s) => parseCoord(s, false);
export function fmtRA(deg) {
  let s = Math.round(wrap360(deg) / 15 * 36000) / 10; if (s >= 86400) s -= 86400;
  const h = Math.floor(s / 3600), m = Math.floor((s - h * 3600) / 60);
  return `${pad2(h)}h ${pad2(m)}m ${(s - h * 3600 - m * 60).toFixed(1).padStart(4, '0')}s`;
}
export function fmtDec(deg) {
  const s = Math.round(Math.abs(deg) * 3600), d = Math.floor(s / 3600), m = Math.floor((s - d * 3600) / 60);
  return `${deg < 0 ? '−' : '+'}${pad2(d)}° ${pad2(m)}′ ${pad2(s - d * 3600 - m * 60)}″`;
}
export const fmtDeg = (v) => String(Math.round(v * 1e6) / 1e6);

const URL_KEYS = ['ra', 'dec', 'width', 'band', 'layer', 'mode', 'name', 'plx'];
export function readUrlState() {
  const p = new URLSearchParams(location.search), out = {}, num = (k) => { const v = parseFloat(p.get(k)); return isFinite(v) ? v : null; };
  const ra = num('ra'), dec = num('dec'), w = num('width') ?? num('fov'), b = num('band'), name = (p.get('name') || '').trim().slice(0, 80), look = (p.get('look') || '').split(',').map(Number);
  if (ra !== null && dec !== null && ra >= 0 && ra < 360 && Math.abs(dec) <= 90) { out.ra = ra; out.dec = dec; }
  if (w !== null && w > 0 && w <= 3.5) out.width = w;
  if (b >= 1 && b <= 6) out.band = Math.round(b);
  if (['model', 'raw', 'leftover'].includes(p.get('layer'))) out.layer = p.get('layer');
  if (['video', 'blink', 'diff', 'trail'].includes(p.get('mode'))) out.mode = p.get('mode');
  if (name) { out.name = name; const plx = num('plx'); if (plx > 0) out.plx = plx; }
  if (look.length === 2 && look.every(isFinite) && look[0] >= 0 && look[0] < 360 && Math.abs(look[1]) <= 90) out.look = { ra: look[0], dec: look[1] };
  return out;
}
export function writeUrlState(st) {
  const p = new URLSearchParams();
  for (const k of URL_KEYS) { const v = st[k]; if (v != null && v !== '') p.set(k, typeof v === 'number' ? String(Math.round(v * 1e5) / 1e5) : v); }
  const s = p.toString(); try { history.replaceState(null, '', s ? `?${s}` : location.pathname); } catch (_) { /* sandboxed */ }
}
export const el = (tag, props = {}, ...kids) => {
  const n = (props._doc || document).createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === '_doc') continue;
    if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else if (v !== false && v != null) n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids) n.append(c);
  return n;
};
