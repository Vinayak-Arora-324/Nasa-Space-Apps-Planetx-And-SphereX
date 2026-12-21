// Thin client for the backend API contract.
export const qs = (o) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o || {})) if (v != null && v !== '' && !(typeof v === 'number' && !isFinite(v))) p.set(k, String(v));
  return p.toString();
};
async function httpError(res) {
  let msg = `${res.status} ${res.statusText}`;
  try { const j = await res.json(); if (j?.detail) msg = typeof j.detail === 'string' ? j.detail : JSON.stringify(j.detail); } catch (_) { /* ignore */ }
  return Object.assign(new Error(msg), { status: res.status });
}
export async function getJSON(path, params, signal) { const res = await fetch(`${path}?${qs(params)}`, { signal }); if (!res.ok) throw await httpError(res); return res.json(); }
// object search (object framework section 24): the local index at once, Sesame and SsODNet after a pause, a small body's place when picked
export const searchLocal = (q, s) => getJSON('/api/search', { q, limit: 8 }, s), searchRemote = (q, s) => getJSON('/api/search/remote', { q }, s);
export const searchPlace = (name, s) => getJSON('/api/search/place', { name }, s);
export const resolve = (q, s) => getJSON('/api/resolve', { q }, s), getFrames = (ra, dec, s) => getJSON('/api/frames', { ra, dec }, s);
export const getCatalog = (cat, ra, dec, radius, s) => getJSON('/api/catalog', { cat, ra, dec, radius }, s), getSpectrum = (p, s) => getJSON('/api/spectrum', p, s);
export const getSed = (ra, dec, radius_arcsec, s) => getJSON('/api/sed', { ra, dec, radius_arcsec }, s);
export const verifyPosition = (ra, dec, mjd, radius_arcsec, s) => getJSON('/api/verify', { ra, dec, mjd, radius_arcsec }, s);
export const health = () => getJSON('/api/health'), getScene3D = (p, s) => getJSON('/api/scene3d', p, s), getCoverage = (s) => getJSON('/api/coverage', {}, s);
export const getSystem = (id, s) => getJSON(`/api/system/${encodeURIComponent(id)}`, {}, s), getObjects = (p, s) => getJSON('/api/objects', p, s);
export const getWeather = (lat, lon, s) => getJSON('/api/weather', { lat, lon }, s), getLocation = (s) => getJSON('/api/location', {}, s);

const copyPlane = (Ctor, buf, off, n) => { const a = new Ctor(n); new Uint8Array(a.buffer).set(buf.subarray(off, off + n * 4)); return a; };
export async function streamFrames(params, { signal, onStart, onFrame, onEnd, onProgress, onModel }) {
  const res = await fetch(`/api/stream?${qs(params)}`, { signal });
  if (!res.ok) throw await httpError(res);
  if (!res.body) throw new Error('Streaming is not supported by this browser');
  const reader = res.body.getReader(), td = new TextDecoder();
  let buf = new Uint8Array(1 << 16), len = 0, pos = 0, npix = 0, ended = false, planes = 2;
  for (;;) {
    const { done, value } = await reader.read(); if (done) break;
    if (len + value.length > buf.length) {
      if (pos > 0) { buf.copyWithin(0, pos, len); len -= pos; pos = 0; }
      if (len + value.length > buf.length) { const nb = new Uint8Array(Math.max(buf.length * 2, len + value.length)); nb.set(buf.subarray(0, len)); buf = nb; }
    }
    buf.set(value, len); len += value.length;
    for (;;) {
      if (len - pos < 4) break;
      const n = new DataView(buf.buffer, buf.byteOffset + pos, 4).getUint32(0, true);
      if (len - pos < 4 + n) break;
      const meta = JSON.parse(td.decode(buf.subarray(pos + 4, pos + 4 + n))), np = npix * npix;
      const payload = meta.type === 'frame' && meta.ok ? np * 4 * planes : meta.type === 'model' ? np * 8 : 0;
      if (len - pos < 4 + n + payload) break;
      const a = pos + 4 + n; pos += 4 + n + payload;
      if (meta.type === 'start') { npix = meta.npix; planes = meta.model === true ? 4 : 2; onStart?.(meta); }
      else if (meta.type === 'frame') {
        const img = meta.ok ? copyPlane(Float32Array, buf, a, np) : null, flags = meta.ok ? copyPlane(Uint32Array, buf, a + np * 4, np) : null;
        if (planes === 4) onFrame?.(meta, img, flags, meta.ok ? copyPlane(Float32Array, buf, a + np * 8, np) : undefined, meta.ok ? copyPlane(Float32Array, buf, a + np * 12, np) : undefined);
        else onFrame?.(meta, img, flags);
      } else if (meta.type === 'model') onModel?.(meta, copyPlane(Float32Array, buf, a, np), copyPlane(Float32Array, buf, a + np * 4, np));
      else if (meta.type === 'end') { ended = true; onEnd?.(meta); } else if (meta.type === 'progress') onProgress?.(meta);
    }
  }
  if (!ended || pos !== len) throw new Error('The frame stream ended before it was complete. Retry to load the remaining frames.');
}
