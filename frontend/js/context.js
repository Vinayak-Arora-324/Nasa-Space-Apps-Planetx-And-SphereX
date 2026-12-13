// Shared Aladin Lite v3 loader and analysis context panel.
const SRC = 'https://cdn.jsdelivr.net/npm/aladin-lite@3.8.2/dist/aladin.js';
export const SURVEYS = [
  ['https://irsa.ipac.caltech.edu/data/hips/CDS/DSS2/color', 'DSS2 colour (optical)'],
  ['https://irsa.ipac.caltech.edu/data/hips/CDS/2MASS/Color', '2MASS (near-IR)'],
  ['https://irsa.ipac.caltech.edu/data/hips/CDS/AllWISE/RGB-W4-W2-W1', 'AllWISE (mid-IR)'],
];
let aladin = null, overlay = null, loading = null;

export const loadAladin = () => loading || (loading = Promise.race([
  import(SRC).then(async (m) => { const A = m.default || window.A; await A.init; return A; }),
  new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 15000)),
]).catch((e) => { loading = null; throw new Error(typeof e === 'string' ? e : (e?.message || 'blocked or offline')); }));

export async function showContext(el, ra, dec, fov, corners, survey) {
  try {
    const A = await loadAladin();
    if (!aladin) {
      el.innerHTML = '';
      aladin = A.aladin(el, { survey, log: false, target: `${ra} ${dec}`, fov: Math.max(fov * 4, 0.3), showReticle: false, showZoomControl: true, showFullscreenControl: false, showLayersControl: false, showGotoControl: false, showFrame: false, showCooGridControl: false, showProjectionControl: false, showSettingsControl: false, showShareControl: false, showStatusBar: false });
      aladin.addOverlay(overlay = A.graphicOverlay({ color: '#ffb454', lineWidth: 2 }));
    } else { aladin.gotoRaDec(ra, dec); aladin.setFoV(Math.max(fov * 4, 0.3)); aladin.setImageSurvey(survey); }
    overlay.removeAll(); overlay.add(A.polygon(corners));
    return true;
  } catch (e) {
    el.innerHTML = `<p class="muted pad">Context sky view unavailable (${e.message}). The viewer works without it.</p>`;
    aladin = null; return false;
  }
}
export const setSurvey = (id) => { if (aladin) aladin.setImageSurvey(id); };
