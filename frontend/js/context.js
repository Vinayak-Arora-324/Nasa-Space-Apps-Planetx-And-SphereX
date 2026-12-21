// Shared Aladin Lite v3 loader and analysis context panel.
const SRC = 'https://cdn.jsdelivr.net/npm/aladin-lite@3.8.2/dist/aladin.js';
export const hipsUrl = (path) => (typeof path === 'string' && path.startsWith('/') && typeof location !== 'undefined' && location?.origin && location.origin !== 'null'
  ? new URL(path, location.origin).href : path);
export const SURVEYS = [
  ['/api/hips/dss2-color', 'DSS2 colour (optical)'],
  ['/api/hips/2mass-color', '2MASS (near-IR)'],
  ['/api/hips/allwise', 'AllWISE (mid-IR)'],
  ['/api/hips/unwise', 'unWISE (deep mid-IR)'],
  ['/api/hips/panstarrs-dr1', 'Pan-STARRS DR1 (optical, Dec > −30°)'],
  ['/api/hips/decals-dr10', 'DESI Legacy DR10 (deep optical)'],
];
let aladin = null, overlay = null, loading = null;

export const loadAladin = () => loading || (loading = Promise.race([
  import(SRC).then(async (m) => { const A = m.default || window.A; await A.init; return A; }),
  new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 15000)),
]).catch((e) => { loading = null; throw new Error(typeof e === 'string' ? e : (e?.message || 'blocked or offline')); }));

export async function showContext(el, ra, dec, fov, corners, survey) {
  try {
    const A = await loadAladin(), url = hipsUrl(survey);
    if (!aladin) {
      el.innerHTML = '';
      aladin = A.aladin(el, { survey: url, log: false, target: `${ra} ${dec}`, fov: Math.max(fov * 4, 0.3), showReticle: false, showZoomControl: true, showFullscreenControl: false, showLayersControl: false, showGotoControl: false, showFrame: false, showCooGridControl: false, showProjectionControl: false, showSettingsControl: false, showShareControl: false, showStatusBar: false });
      aladin.addOverlay(overlay = A.graphicOverlay({ color: '#ffb454', lineWidth: 2 }));
    } else { aladin.gotoRaDec(ra, dec); aladin.setFoV(Math.max(fov * 4, 0.3)); aladin.setImageSurvey(url); }
    overlay.removeAll(); overlay.add(A.polygon(corners));
    return true;
  } catch (e) {
    el.innerHTML = `<p class="muted pad">Context sky view unavailable (${e.message}). The viewer works without it.</p>`;
    aladin = null; return false;
  }
}
export const setSurvey = (id) => { if (aladin) aladin.setImageSurvey(hipsUrl(id)); };
