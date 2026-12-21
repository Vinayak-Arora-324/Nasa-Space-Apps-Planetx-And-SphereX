// Space Maps shell: owns view state, UI visibility, flights, and wires sphere, patch, rewind and DOM controls.
import { Sphere, SPHEREX_HIPS, SPHERE_SURVEYS } from './sphere.js';
import { PatchView, MODES } from './patch.js';
import { FlyController, reduceMotion } from './fly.js';
import { SearchJob, loadCoverage } from './movers.js';
import { Rewind, RewindPanel, defaultEarthPlace, defaultEarthWhen, hasSavedHomePlace, nowWhen, solarPositionAt, overheadSkyAt } from './rewind.js';
import { MONTHS } from './skytime.js';
import { WindowIntro, shouldRunIntro, parseIntroOverrides } from './window-intro.js';
import { SkyTransition, readStoredMode, normalizeMode, STORAGE_KEY as TRANSITION_KEY } from './sky-transition.js';
import { MSG_READY, MSG_BACK, MSG_PATCH, buildScene3dUrl, parseBridgeMessage, safeReturnFov } from './scene3d-bridge.js';
import { TimeSlider, fmtTaken, fmtAgo, fmtSpan, fmtVisit } from './timeslider.js';
import { resolve, searchLocal, searchRemote, searchPlace, verifyPosition, getWeather, getLocation } from '../api.js';
import { SearchController, resultSub, selectParams } from './search-box.js';
import { moverSkyAt, verifyGroups } from './verify-view.js';
import { BANDS } from '../data.js';
import { propagate } from '../wcs.js';
import { clamp, smooth, wrap360, separation, parseRA, parseDec, fmtRA, fmtDec, fmtDeg, RA_ERROR, DEC_ERROR, readUrlState, writeUrlState, el, dirName, pad2 } from './util.js';

const $ = (id) => document.getElementById(id), DEFAULTS = { width: 0.5, band: 2, layer: 'model', mode: 'video' };
const START = { ra: 285, dec: -8, fov: window.innerHeight > window.innerWidth * 1.2 ? 55 : 85 };
const IGNORE_MS = 1500, DRIFT_DEG_S = 1.1, MIN_FOV = 4, LOOK_FOV = 45, DRAG_PX = 6, WIDE_NOTE = 1, REF_EPOCH = 2026.0;
const HINT = 'Drag to look around · scroll to zoom · click a spot to fly into it in 3D', HINT_MIN = 'As close as the all-sky map goes · click a spot to fly into it in 3D';
const HINT_EARTH = 'Drag to look around · click a planet or nebula · double-click the sky for 3D', HINT_ERA = 'Drag to look around · click an object for its card · scroll to zoom';
const PRESETS = [
  { label: 'North Ecliptic Pole', ra: 270.0, dec: 66.56, pole: true }, { label: 'South Ecliptic Pole', ra: 90.0, dec: -66.56, pole: true },
  { label: 'Orion Nebula', ra: 83.82, dec: -5.39 }, { label: 'Galactic Centre', ra: 266.417, dec: -29.008 },
  { label: 'Barnard’s Star', ra: 269.4520770, dec: 4.6933650, pm: [-801.551, 10362.394], plx: 546.98, extra: true },
  { label: 'ε Indi B', ra: 331.0437, dec: -56.7828, pm: [3966, -2536], plx: 274.8, extra: true },
  { label: 'WISE 0855', ra: 133.795129, dec: -7.245147, plx: 439, extra: true }, { label: 'R Draconis', ra: 248.175, dec: 66.7544, extra: true },
];
const atRefEpoch = (ra, dec, pmra, pmdec, epoch = 2000) => (!pmra && !pmdec ? { ra, dec } : ((p) => ({ ra: +p.ra.toFixed(7), dec: +p.dec.toFixed(7) }))(propagate(ra, dec, pmra, pmdec, epoch, REF_EPOCH)));
for (const p of PRESETS) if (p.pm) Object.assign(p, atRefEpoch(p.ra, p.dec, p.pm[0], p.pm[1]));

const LAYERS = [['model', 'Measured sky'], ['raw', 'Raw pixels'], ['leftover', 'Leftover']];
const LAYER_NOTES = { model: 'The sky as measured: a smooth background plus every star that was fitted, drawn as a soft glow.', raw: 'The pixels exactly as SPHEREx recorded them, with nothing removed.', leftover: 'What remains after the measured sky is taken away. Anything bright here is not explained yet.' };
const LAYER_RO = { model: 'Rendered from measurements', raw: 'Raw pixels', leftover: 'Leftover (data minus model)' };
const ALIASES = { 'wise 0855': 'WISE 0855', 'wise j0855 0714': 'WISE 0855', 'wise j085510 83 071442 5': 'WISE 0855', 'wise 0855 0714': 'WISE 0855', 'eps indi b': 'ε Indi B', 'eps ind b': 'ε Indi B', 'barnards star': 'Barnard’s Star', 'gj 699': 'Barnard’s Star', 'r dra': 'R Draconis', 'r draconis': 'R Draconis' };
const norm = (t) => String(t).toLowerCase().replace(/[’']/g, '').replace(/ε|epsilon/g, 'eps').replace(/[^a-z0-9]+/g, ' ').trim();
const presetByName = (q) => { const n = norm(q), want = ALIASES[n]; return PRESETS.find((p) => (want && p.label === want) || norm(p.label) === n) || null; };
const namedOf = (p) => (p.plx ? { name: p.label, plx: p.plx } : null);
function rawNote(list, total) {
  if (total === 1 || list.length === total) return `${LAYER_RO.model} · ${total === 1 ? 'frame' : `all ${total} frames`} still raw`;
  const parts = []; for (let i = 0; i < list.length;) { let j = i; while (j + 1 < list.length && list[j + 1] === list[j] + 1) j++; parts.push(j > i ? `${list[i]}–${list[j]}` : `${list[i]}`); i = j + 1; }
  const t = parts.join(', '); return `${LAYER_RO.model} · ${t.length > 32 ? `${list.length} of ${total} frames` : `${list.length === 1 ? 'frame' : 'frames'} ${t} of ${total}`} still raw`;
}

const S = { view: 'sphere', ...DEFAULTS, target: null, pending: null, uiVisible: false, uiReady: false, full: false, panelAtDown: false, drifting: false, flyMix: 0, fading: false, readyFade: 0, readyTarget: 0, readyDur: 0.8, committed: true, cursor: null, hoverPos: null, dragging: false, hips: 'none', coverage: [], job: null, to3d: false, in3d: false, leaving3d: false, ready3d: false, pushed3d: false, suppressPop: false, last3d: null };
const root = $('root'), hintEl = $('hint'), ui = $('ui'), stage = $('stage'), overlay = $('overlay'), patchCanvas = $('patch'), aladinEl = $('aladin'), scene3dHost = $('scene3d-host'), octx = overlay.getContext('2d'), sphere = new Sphere(aladinEl);
let scene3dFrame = null;
const transition = new SkyTransition($('transition-canvas'), { reducedMotion: reduceMotion });
let transitionMode = readStoredMode(location.search, typeof localStorage !== 'undefined' ? localStorage : null);
const setTransition = (m) => { transitionMode = normalizeMode(m); try { localStorage.setItem(TRANSITION_KEY, transitionMode); } catch (_) { /* storage */ } return transitionMode; };
const patch = new PatchView(patchCanvas, $('hover'), { onUpdate: onSessionUpdate, onFrameIndex, onFramesChanged: () => scheduleStrip(), onCursor: (sky) => { S.cursor = sky; }, onRecentre: (ra, dec) => openFade(ra, dec), onLeave: () => leaveToSphere(), onPickMover: (k) => pickMover(k), uiVisible: () => S.uiVisible, clickAllowed: () => !S.panelAtDown, onMovers: () => renderMovers() });
const fly = new FlyController((st) => { sphere.setCamera(st.ra, st.dec, st.fov); if (st.rot !== undefined) sphere.setRotation(st.rot); if (!S.to3d) S.flyMix = st.kind === 'leave' ? st.oldMix : st.kind === 'fly' ? (S.committed ? st.newMix : st.oldMix) : S.flyMix; });
let rwPanel = null, loadStart = performance.now(), openPanel = null, nameDirty = false, tap = null, down = null, markersCache = null, lastAria = '', statusMode = '', localPlace = null;
const intro = new WindowIntro($('intro-canvas'), stage, {
  onDone: () => {
    root.classList.remove('intro-active');
    stage.classList.add('entered', 'arrived');
    loadStart = 0;
    syncVantage();
    syncUi();
    updateReadouts(true);
  },
});
const rewind = new Rewind({
  sphere, input: $('rewind-input'),
  hud: { box: $('rewind-hud'), year: $('rwh-year'), sub: $('rwh-sub'), legend: $('rwh-legend'), sky: $('rwh-sky'), live: $('rwh-live') },
  card: $('rewind-card'), credit: $('dock-credit'),
  onFly3D: (t) => flyTo3D(t.ra, t.dec, t.name, null, t.sel || []),
  onSkyDblClick: (ra, dec) => flyTo3D(ra, dec),
  onChange: () => {
    root.classList.toggle('rewinding', rewind.active);
    root.classList.toggle('earth-home', rewind.isHome);
    rwPanel?.sync(); syncVantage(); updateReadouts(true);
  },
});
rwPanel = new RewindPanel(rewind, { onBeforeStart: () => { S.drifting = false; setFull(false); const inp = $('rewind-input'); inp.hidden = false; inp.focus({ preventScroll: true }); }, onOpen: (open) => { rewind.closeCard(); setPanel(open ? 'rewind' : null); } });

function fmtEarthTime(w, liveNow) {
  if (!w) return '';
  const now = new Date(), sameDay = w.year === now.getFullYear() && w.month === now.getMonth() + 1 && w.day === now.getDate();
  const hhmm = `${pad2(w.hour)}:${pad2(w.minute)}`;
  if (liveNow) return `Right now · ${hhmm}`;
  if (sameDay) return `Tonight · ${hhmm}`;
  return `${w.day} ${MONTHS[w.month - 1]} · ${hhmm}`;
}
function syncVantage() {
  const onEarth = rewind.active && rewind.mode !== 'leave', isHome = rewind.isHome && S.view === 'sphere';
  const bEarth = $('btn-from-earth'), bWhole = $('btn-whole-sky');
  if (bEarth && bWhole) {
    bEarth.setAttribute('aria-pressed', String(onEarth));
    bWhole.setAttribute('aria-pressed', String(!onEarth));
    bEarth.disabled = bWhole.disabled = rewind.busy || fly.active || S.to3d;
  }
  const ev = $('earth-vantage');
  if (ev) {
    ev.hidden = !isHome;
    if (isHome && rewind.place && rewind.when) {
      setText('earth-place-label', rewind.place.label);
      setText('earth-time-label', fmtEarthTime(rewind.when, rewind.liveNow));
      const skyTxt = rewind.skyLine && rewind.layers.bodies ? rewind.skyLine.text : '';
      const skyEl = $('earth-sky-label');
      skyEl.hidden = !skyTxt; if (skyTxt) setText('earth-sky-label', skyTxt);
    }
  }
  if (S.view === 'sphere') {
    const h = onEarth ? (rewind.home ? HINT_EARTH : HINT_ERA) : (sphere.cam.fov <= MIN_FOV * 1.02 ? HINT_MIN : HINT);
    if (hintEl.textContent !== h) hintEl.textContent = h;
  }
}
async function landOnEarth() {
  if (rewind.active || rewind.busy || fly.active || S.to3d || !sphere.ok) return;
  setPanel(null); S.drifting = false;
  const place = rewind.place || localPlace || defaultEarthPlace(), when = defaultEarthWhen(place);
  rwPanel.syncFromSky(place, when);
  try { await rewind.enterHome(place, when, { instant: false }); } catch (_) { /* ignore */ }
}
$('btn-from-earth').addEventListener('click', () => {
  if (!rewind.active) landOnEarth();
  else if (!rewind.home && !rewind.busy) rwPanel.goTonight();
});
$('btn-whole-sky').addEventListener('click', () => {
  if (!rewind.active || rewind.busy) return;
  setPanel(null); rewind.leave();
});

const setText = (id, v) => { const n = $(id); if (n.textContent !== v) n.textContent = v; };
function syncUi() {
  const introBlock = intro.active && intro.uiReveal < 0.12;
  const ready = !introBlock && (reduceMotion() || intro.active || performance.now() - loadStart >= IGNORE_MS);
  const show = ready && (reduceMotion() || (!fly.active && !rewind.busy));
  if (ready !== S.uiReady) { S.uiReady = ready; ui.classList.toggle('ready', ready); }
  if (show !== S.uiVisible) { S.uiVisible = show; ui.classList.toggle('visible', show); root.classList.toggle('ui-on', show); }
}
function setFull(v, { focus = false } = {}) {
  if (!v) setPanel(null);
  S.full = v; ui.classList.toggle('full', v); root.classList.toggle('ui-full', v);
  const label = v ? 'Fewer controls' : 'All controls', btns = [...document.querySelectorAll('.more-btn')];
  for (const b of btns) { b.setAttribute('aria-expanded', String(v)); b.setAttribute('aria-label', `${label} (Esc)`); b.querySelector('.more-label').textContent = label; }
  if (focus || (!v && ui.contains(document.activeElement) && document.activeElement.offsetParent === null)) btns.find((n) => n.offsetParent !== null)?.focus({ preventScroll: true });
}
for (const b of document.querySelectorAll('.more-btn')) b.addEventListener('click', () => setFull(!S.full));
const onControls = (t) => !!t?.closest?.('.sheet, .bar, .hint, .readouts, .status, .earth-vantage, .rewind-card'), lookingAround = () => { S.drifting = false; if (S.full && !openPanel && !reduceMotion()) setFull(false); };
window.addEventListener('pointerdown', (e) => { S.drifting = false; S.panelAtDown = !!openPanel; tap = onControls(e.target) ? null : { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false }; }, true);
window.addEventListener('pointermove', (e) => { if (tap && e.pointerId === tap.id && !tap.moved && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) >= DRAG_PX) { tap.moved = true; lookingAround(); } }, { capture: true, passive: true });
const endTap = (e) => { const t = tap; tap = null; if (t && e.pointerId === t.id && e.type !== 'pointercancel' && !t.moved && S.panelAtDown) setPanel(null); };
window.addEventListener('pointerup', endTap, true); window.addEventListener('pointercancel', endTap, true);
window.addEventListener('wheel', (e) => { if (!onControls(e.target)) lookingAround(); }, { capture: true, passive: true });
window.addEventListener('keydown', (e) => {
  if (S.in3d || S.to3d || S.leaving3d) return;
  if (e.key !== 'Escape' || e.metaKey || e.ctrlKey || e.altKey) return;
  e.preventDefault(); e.stopPropagation();
  if (!qList.hidden) { closeSuggest(); qIn.focus(); return; }
  if (openPanel) { const by = panelOpener(); setPanel(null); by?.focus(); return; }
  if (S.uiVisible) setFull(!S.full, { focus: ui.contains(document.activeElement) });
}, true);

const PANELS = { find: $('panel-find'), rewind: $('panel-rewind'), verify: $('panel-verify') }, OPENERS = { find: ['btn-find', 'btn-find-2'], rewind: ['rw-open', 'earth-place-btn'], verify: ['btn-verify'] };
function setPanel(name) {
  openPanel = name && PANELS[name] ? name : null;
  for (const [k, n] of Object.entries(PANELS)) n.hidden = k !== openPanel;
  $('sheet').hidden = !openPanel; root.classList.toggle('sheet-open', !!openPanel);
  for (const [k, ids] of Object.entries(OPENERS)) for (const id of ids) if ($(id)) $(id).setAttribute('aria-expanded', String(k === openPanel));
  if (openPanel) { $('sheet').scrollTop = 0; if (!S.full) setFull(true); }
}
const panelOpener = () => (openPanel ? OPENERS[openPanel].map($).find((b) => b && b.offsetParent !== null) || null : null);
for (const [id, p, f] of [['btn-find', 'find', 'in-ra'], ['btn-find-2', 'find'], ['rw-open', 'rewind', 'rw-place'], ['earth-place-btn', 'rewind', 'rw-place']])
  if ($(id)) $(id).addEventListener('click', () => { if (openPanel === p) setPanel(null); else { setPanel(p); if (f && $(f)) $(f).focus({ preventScroll: true }); } });
if ($('btn-verify')) $('btn-verify').addEventListener('click', () => { if (openPanel === 'verify') setPanel(null); else openVerify(!!selectedMover()); });
for (const b of document.querySelectorAll('[data-close]')) b.addEventListener('click', () => { const by = panelOpener(); setPanel(null); by?.focus(); });
setFull(false);

function buildMarkers() {
  const m = PRESETS.filter((p) => !p.extra).map((p) => ({ ...p, kind: 'preset' }));
  for (const f of S.coverage) if (!m.some((q) => q.kind === 'ready' && separation(q.ra, q.dec, f.ra, f.dec) < 0.15)) m.push({ ra: f.ra, dec: f.dec, kind: 'ready', n: f.n_frames });
  return (markersCache = m);
}
const allMarkers = () => markersCache || buildMarkers();
aladinEl.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, hidden: S.panelAtDown }; S.dragging = true; }, true);
aladinEl.addEventListener('pointermove', (e) => { const r = aladinEl.getBoundingClientRect(); S.hoverPos = { x: e.clientX - r.left, y: e.clientY - r.top }; }, { passive: true });
aladinEl.addEventListener('pointerleave', () => { S.hoverPos = null; aladinEl.style.cursor = ''; });
window.addEventListener('pointerup', (e) => {
  S.dragging = false; const d = down; down = null;
  if (!d || d.hidden || S.view !== 'sphere' || fly.active || rewind.active || S.in3d || S.to3d || S.leaving3d || (e.target !== aladinEl && !aladinEl.contains(e.target)) || Math.hypot(e.clientX - d.x, e.clientY - d.y) >= 6) return;
  const r = aladinEl.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, w = sphere.screen2world(x, y);
  const origin = { x: r.width > 0 ? x / r.width : 0.5, y: r.height > 0 ? y / r.height : 0.5 };
  let hit = null, bd = 22; for (const m of allMarkers()) { const q = sphere.world2screen(m.ra, m.dec); if (q) { const dd = Math.hypot(q.x - x, q.y - y); if (dd < bd) { bd = dd; hit = m; } } }
  if (hit) flyTo3D(hit.ra, hit.dec, hit.label, namedOf(hit), [], origin); else if (w) flyTo3D(w.ra, w.dec, '', null, [], origin);
}, true);
window.addEventListener('pointercancel', () => { S.dragging = false; down = null; }, true);

function drawMarkers(ctx, W, H) {
  if (!sphere.ok) return;
  let hovered = null, bd = 20;
  if (S.hoverPos && !S.dragging) {
    for (const m of allMarkers()) {
      const q = sphere.world2screen(m.ra, m.dec);
      if (q) { const d = Math.hypot(q.x - S.hoverPos.x, q.y - S.hoverPos.y); if (d < bd) { bd = d; hovered = m; } }
    }
  }
  const wantCur = hovered ? 'pointer' : ''; if (aladinEl.style.cursor !== wantCur) aladinEl.style.cursor = wantCur;
  ctx.save(); ctx.font = '500 12px Inter, system-ui, sans-serif'; ctx.textBaseline = 'middle';
  for (const m of allMarkers()) {
    const q = sphere.world2screen(m.ra, m.dec); if (!q || q.x < -50 || q.y < -50 || q.x > W + 50 || q.y > H + 50) continue;
    const isHov = m === hovered;
    if (m.kind === 'ready') {
      if (isHov) {
        ctx.strokeStyle = 'rgba(242,184,75,.32)'; ctx.lineWidth = 4; ctx.beginPath(); ctx.arc(q.x, q.y, 10, 0, 7); ctx.stroke();
      }
      ctx.strokeStyle = isHov ? '#F2B84B' : 'rgba(242,184,75,.85)'; ctx.lineWidth = isHov ? 2 : 1.5; ctx.beginPath(); ctx.arc(q.x, q.y, isHov ? 7 : 6, 0, 7); ctx.stroke();
      ctx.fillStyle = 'rgba(242,184,75,.95)'; ctx.beginPath(); ctx.arc(q.x, q.y, 2, 0, 7); ctx.fill();
      if (isHov || sphere.cam.fov < 70) {
        ctx.shadowColor = 'rgba(5,7,11,.95)'; ctx.shadowBlur = 5;
        ctx.fillStyle = isHov ? '#F2B84B' : 'rgba(233,230,223,.8)';
        ctx.fillText(isHov ? `SPHEREx field · ${m.n} frames · click for 3D` : `ready · ${m.n} frames`, q.x + 12, q.y);
        ctx.shadowBlur = 0;
      }
      continue;
    }
    if (m.pole) {
      const e = sphere.world2screen(m.ra, m.dec + (m.dec > 0 ? -3.5 : 3.5)), rad = e ? Math.hypot(e.x - q.x, e.y - q.y) : 0;
      if (rad > 3) { ctx.strokeStyle = '#F2B84B'; ctx.lineWidth = 1.5; ctx.setLineDash([5, 5]); ctx.beginPath(); ctx.arc(q.x, q.y, rad, 0, 7); ctx.stroke(); ctx.setLineDash([]); ctx.fillStyle = '#F2B84B'; ctx.shadowColor = 'rgba(5,7,11,.9)'; ctx.shadowBlur = 5; ctx.fillText('deep field', q.x + rad * 0.72 + 6, q.y - rad * 0.72); ctx.shadowBlur = 0; }
    }
    ctx.fillStyle = isHov ? '#F2B84B' : '#E9E6DF'; ctx.beginPath(); ctx.arc(q.x, q.y, isHov ? 4 : 3, 0, 7); ctx.fill();
    ctx.shadowColor = 'rgba(5,7,11,.95)'; ctx.shadowBlur = 5; ctx.fillText(m.label, q.x + 9, q.y + 1); ctx.shadowBlur = 0;
  }
  ctx.restore();
}

const setView = (v) => { S.view = v; root.classList.toggle('in-patch', v === 'patch'); $('sphere-dock').hidden = v !== 'sphere'; $('play-dock').hidden = $('link-analysis').hidden = v !== 'patch'; updateReadouts(true); urlSync(); };
const fillCoords = (ra, dec, name) => { $('in-ra').value = fmtDeg(ra); $('in-dec').value = fmtDeg(dec); $('in-name').value = name || ''; nameDirty = false; $('in-ra').removeAttribute('aria-invalid'); $('in-dec').removeAttribute('aria-invalid'); $('coord-error').textContent = ''; };
function scene3dUrl(ra, dec, named, sel = [], { embedded = false } = {}) {
  return buildScene3dUrl(
    { ra, dec, width: S.width, band: S.band, defaultWidth: DEFAULTS.width, defaultBand: DEFAULTS.band, named, sel },
    { embedded },
  );
}
function originForSky(ra, dec, origin) {
  if (origin && Number.isFinite(origin.x) && Number.isFinite(origin.y)) return origin;
  const q = sphere.ok ? sphere.world2screen(ra, dec) : null;
  const cw = aladinEl.clientWidth || window.innerWidth || 1, ch = aladinEl.clientHeight || window.innerHeight || 1;
  if (q && q.x >= 0 && q.x <= cw && q.y >= 0 && q.y <= ch) return { x: q.x / cw, y: q.y / ch };
  return { x: 0.5, y: 0.5 };
}
async function flyTo3D(ra, dec, name, named = null, sel = [], origin = null) {
  if (S.to3d || S.in3d || S.leaving3d) return;
  if (intro.active) intro.finish();
  const to = { ra: wrap360(ra), dec: clamp(dec, -89.99, 89.99) };
  const fromCam = rewind.active && rewind.centreRaDec()
    ? { ...rewind.centreRaDec(), fov: sphere.readCamera().fov }
    : sphere.readCamera();
  const pt = originForSky(to.ra, to.dec, origin);
  setFull(false); closeSuggest(); S.drifting = false; S.to3d = true; S.ready3d = false;
  root.classList.add('flying'); syncVantage();

  const namedObj = named || (name ? { name } : null);
  const embedUrl = scene3dUrl(to.ra, to.dec, namedObj, sel, { embedded: true });
  const publicUrl = scene3dUrl(to.ra, to.dec, namedObj, sel, { embedded: false });
  S.last3d = { ra: to.ra, dec: to.dec, prevFov: fromCam.fov, prevHref: location.href };

  // Mount a fresh iframe (avoids session-history pollution from mutating .src)
  // in parallel with the Starlight Warp animation, keeping Aladin alive underneath.
  if (scene3dFrame) { scene3dFrame.remove(); scene3dFrame = null; }
  const frame = document.createElement('iframe');
  frame.id = 'scene3d-frame';
  frame.className = 'layer scene3d-frame';
  frame.title = '3D sky fly-through';
  frame.allow = 'fullscreen';
  frame.src = embedUrl;
  frame.addEventListener('error', () => { S.ready3d = true; if (S.in3d) transition.markReady(); });
  scene3dFrame = frame;
  scene3dHost.hidden = false;
  scene3dHost.replaceChildren(frame);

  await transition.start({
    mode: transitionMode,
    direction: 'enter',
    originX: pt.x,
    originY: pt.y,
    label: name || 'Entering 3D view',
    sublabel: `${fmtRA(to.ra)}  ${fmtDec(to.dec)}`,
    onCovered: () => {
      S.in3d = true;
      root.classList.add('in-3d');
      try { history.pushState({ spaceMaps3d: true, ra: to.ra, dec: to.dec }, '', publicUrl); S.pushed3d = true; } catch (_) { S.pushed3d = false; }
      if (S.ready3d) transition.markReady();
    },
    onDone: () => {
      S.to3d = false;
      root.classList.remove('flying');
      syncVantage();
      try { scene3dFrame?.contentWindow?.focus(); } catch (_) { /* ignore */ }
    },
  });
}
async function close3D({ ra = null, dec = null, openPatch = null, fromPopstate = false } = {}) {
  if (!S.in3d || S.leaving3d) return;
  S.leaving3d = true; S.to3d = false;
  root.classList.add('flying'); syncVantage();

  const targetRa = ra !== null ? wrap360(ra) : (S.last3d?.ra ?? sphere.cam.ra);
  const targetDec = dec !== null ? clamp(dec, -89.99, 89.99) : (S.last3d?.dec ?? sphere.cam.dec);
  const label = openPatch ? (openPatch.name || 'Opening patch') : 'Whole sky';
  const sublabel = `${fmtRA(targetRa)}  ${fmtDec(targetDec)}`;

  await transition.start({
    mode: transitionMode,
    direction: 'leave',
    originX: 0.5,
    originY: 0.5,
    label,
    sublabel,
    onCovered: () => {
      // Remove the 3D iframe node cleanly to free WebGL2 + Gaia memory with zero history side-effects.
      if (scene3dFrame) { scene3dFrame.remove(); scene3dFrame = null; }
      scene3dHost.hidden = true;
      S.in3d = false; S.ready3d = false;
      root.classList.remove('in-3d');

      if (!fromPopstate && S.pushed3d) {
        S.pushed3d = false;
        if (openPatch) {
          try { history.replaceState(null, '', S.last3d?.prevHref || './'); } catch (_) { /* ignore */ }
        } else {
          S.suppressPop = true;
          try { history.back(); } catch (_) { S.suppressPop = false; }
        }
      } else {
        S.pushed3d = false;
      }

      if (openPatch) {
        if (openPatch.width !== null) { S.width = openPatch.width; $('in-width').value = String(S.width); $('width-note').hidden = S.width < WIDE_NOTE; }
        if (openPatch.band !== null) { S.band = openPatch.band; sphere.setBand(S.band); }
        syncChips();
        if (rewind.active) rewind.exitNow();
        openFade(openPatch.ra, openPatch.dec, openPatch.name, { named: openPatch.plx ? { name: openPatch.name, plx: openPatch.plx } : null });
      } else {
        if (rewind.active) rewind.exitNow();
        if (S.view === 'patch') { S.pending?.abort(); S.pending = null; patch.deactivate(); S.flyMix = 0; S.target = null; setView('sphere'); }
        // Keep Aladin at a wide cached FoV so returning never stalls on high-order grey tiles.
        const retFov = safeReturnFov(S.last3d?.prevFov, START.fov);
        sphere.setRotation(0);
        sphere.setCamera(targetRa, targetDec, retFov);
        syncVantage(); updateReadouts(true);
      }

      // Aladin is already mounted & warm — release the transition immediately!
      transition.markReady();
    },
    onDone: () => {
      S.leaving3d = false;
      root.classList.remove('flying');
      syncVantage();
      try { window.focus(); } catch (_) { /* ignore */ }
    },
  });
}
window.addEventListener('message', (e) => {
  const msg = parseBridgeMessage(e, location.origin, scene3dFrame?.contentWindow);
  if (!msg) return;
  if (msg.type === MSG_READY) {
    S.ready3d = true;
    if (S.in3d) transition.markReady();
  } else if (msg.type === MSG_BACK) {
    close3D({ ra: msg.ra, dec: msg.dec, fromPopstate: false });
  } else if (msg.type === MSG_PATCH) {
    close3D({ ra: msg.ra, dec: msg.dec, openPatch: msg, fromPopstate: false });
  }
});
window.addEventListener('popstate', () => {
  if (S.suppressPop) { S.suppressPop = false; return; }
  if (S.in3d) close3D({ ra: S.last3d?.ra, dec: S.last3d?.dec, fromPopstate: true });
});
window.addEventListener('pageshow', (e) => { if (!e.persisted) return; if (S.to3d) { S.to3d = false; root.classList.remove('flying'); } const v = $('veil'); if (v.classList.contains('out')) { v.classList.remove('out'); v.classList.add('lift', 'quick'); } });

async function flyTo(ra, dec, name, named = null) {
  if (rewind.active) rewind.exitNow(); setFull(false); closeSuggest();
  const inPatch = S.view === 'patch' && patch.opacity > 0.5 && !!S.target;
  const from = inPatch ? { ra: S.target.ra, dec: S.target.dec, fov: S.target.width, inPatch: true } : { ...sphere.readCamera(), inPatch: false };
  S.pending?.abort(); fly.cancel(); stopSearch();
  const target = { ra: wrap360(ra), dec: clamp(dec, -89.99, 89.99), width: S.width, band: S.band, named };
  Object.assign(S, { pending: patch.begin(target), committed: false, fading: false, target, flyMix: inPatch ? 1 : 0, readyFade: inPatch ? S.readyFade : 0 });
  if (!inPatch) { if (patch.session) patch.deactivate(); stripKey = ''; slider.build(); $('play-dock').classList.add('empty'); }
  root.classList.add('flying'); fillCoords(target.ra, target.dec, name); setView('patch'); renderStatus(); renderMovers();
  if (await fly.fly(from, target, (p) => { if (!S.committed && p >= 0.3) commit(); })) { if (!S.committed) commit(); S.flyMix = 1; root.classList.remove('flying'); }
  S.readyDur = 0.8;
}
function commit() {
  if (!S.pending) { S.committed = true; return; }
  const s = S.pending; Object.assign(S, { pending: null, committed: true, fading: false, readyFade: 0, readyTarget: s.frames.length ? 1 : 0, target: s.target });
  patch.activate(s); $('link-analysis').href = `analysis.html?ra=${fmtDeg(s.target.ra)}&dec=${fmtDeg(s.target.dec)}&fov=${Math.min(0.5, s.target.width)}`;
  renderStatus(); renderMovers(); scheduleStrip(true); urlSync();
}
function openFade(ra, dec, name, opts = {}) {
  if (fly.active) return;
  const named = 'named' in opts ? opts.named : (S.target && separation(S.target.ra, S.target.dec, ra, dec) < 1e-6 ? S.target.named || null : null);
  const target = { ra: wrap360(ra), dec: clamp(dec, -89.99, 89.99), width: S.width, band: S.band, named };
  S.pending?.abort(); stopSearch(); verifyCtl?.abort();
  Object.assign(S, { pending: patch.begin(target), committed: false, fading: true, readyTarget: 0, readyDur: 0.45, target });
  fillCoords(target.ra, target.dec, name); sphere.setCamera(target.ra, target.dec, target.width);
  if (S.view !== 'patch') { setView('patch'); S.flyMix = 1; }
  renderStatus(); urlSync();
}
async function leaveToSphere() {
  if (S.view !== 'patch' || !S.target) return;
  S.pending?.abort(); S.pending = null; patch.session?.abort(); stopSearch(); verifyCtl?.abort();
  const t = S.target; setFull(false); S.committed = true; S.flyMix = 1; sphere.setCamera(t.ra, t.dec, t.width); setView('sphere'); S.cursor = null; root.classList.add('flying');
  if (await fly.leave({ ra: t.ra, dec: t.dec, width: t.width })) { root.classList.remove('flying'); S.flyMix = 0; patch.deactivate(); S.target = null; renderStatus(); renderMovers(); }
}
async function zoomButton(factor) {
  if (S.view !== 'sphere' || fly.active) return;
  if (rewind.active) { rewind.zoomBy(factor); return; }
  const cam = sphere.readCamera(); S.drifting = false; root.classList.add('flying'); await fly.zoom(cam, clamp(cam.fov * factor, MIN_FOV, 100)); root.classList.remove('flying');
}

$('in-name').addEventListener('input', () => { nameDirty = true; });
$('in-width').addEventListener('change', () => { S.width = parseFloat($('in-width').value); $('width-note').hidden = S.width < WIDE_NOTE; if (S.view === 'patch' && S.target && !fly.active) openFade(S.target.ra, S.target.dec); urlSync(); });
$('coord-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('coord-error'), nameV = $('in-name').value.trim(), raV = $('in-ra').value.trim(), decV = $('in-dec').value.trim(), textRa = /[a-z]{3,}/i.test(raV) && !decV;
  err.textContent = ''; $('in-ra').removeAttribute('aria-invalid'); $('in-dec').removeAttribute('aria-invalid');
  if ((nameDirty && nameV) || textRa || (!raV && !decV && nameV)) return goName(textRa ? raV : nameV);
  const ra = parseRA(raV), dec = parseDec(decV);
  if (ra === null) { err.textContent = RA_ERROR; $('in-ra').setAttribute('aria-invalid', 'true'); return $('in-ra').focus(); }
  if (dec === null) { err.textContent = DEC_ERROR; $('in-dec').setAttribute('aria-invalid', 'true'); return $('in-dec').focus(); }
  go(ra, dec);
});
async function goName(q, err = $('coord-error')) {
  const local = presetByName(q); if (local) { err.textContent = ''; return go(local.ra, local.dec, local.label, namedOf(local)); }
  err.textContent = `Looking up “${q}”…`;
  try { const r = await resolve(q), p = atRefEpoch(r.ra, r.dec, r.pmra, r.pmdec, r.epoch || 2000); err.textContent = ''; go(p.ra, p.dec, r.name || q, r.plx > 0 ? { name: r.name || q, plx: r.plx } : null); }
  catch (_) { err.textContent = `Couldn’t find “${q}”. Check the spelling, or type coordinates instead.`; }
}
const go = (ra, dec, name, named = null) => { S.drifting = false; if (S.view !== 'patch') return flyTo3D(ra, dec, name, named); if (S.target && !fly.active && separation(S.target.ra, S.target.dec, ra, dec) < 1e-6) openFade(ra, dec, name, { named }); else flyTo(ra, dec, name, named); };

const pill = (text, props = {}) => el('button', { type: 'button', class: 'pill', ...props, text });
for (const p of PRESETS) $('presets').append(pill(p.label, { onclick: () => { S.drifting = false; go(p.ra, p.dec, p.label, namedOf(p)); } }));
const surveyBox = $('survey-chips'), surveySel = $('sphere-survey');
for (const sv of SPHERE_SURVEYS) {
  surveySel.append(el('option', { value: sv.id, text: sv.label }));
  surveyBox.append(pill(sv.label, { 'data-survey': sv.id, 'aria-pressed': 'false', onclick: () => chooseSurvey(sv.id) }));
}
function chooseSurvey(id) {
  if (id === sphere.wanted && id === S.hips) return;
  sphere.setSurvey(id); syncSurveyUi(id);
}
function syncSurveyUi(activeId) {
  const cur = activeId && SPHERE_SURVEYS.some((s) => s.id === activeId) ? activeId : sphere.wanted;
  if (surveySel.value !== cur) surveySel.value = cur;
  for (const b of surveyBox.children) b.setAttribute('aria-pressed', String(b.dataset.survey === cur));
}
surveySel.addEventListener('change', () => chooseSurvey(surveySel.value));
const bandBox = $('band-chips'), layerBox = $('layer-chips'), modeBox = $('mode-pills'), speedBox = $('speed-pills'); layerBox.classList.add('layers');
BANDS.forEach((b, i) => b && bandBox.append(pill(`D${i} · ${b.lo.toFixed(2)}–${b.hi.toFixed(2)} µm`, { 'data-band': i, 'aria-pressed': 'false', onclick: () => { if (i === S.band) return; S.band = i; syncChips(); sphere.setBand(i); if (S.view === 'patch' && S.target && !fly.active) openFade(S.target.ra, S.target.dec); updateReadouts(true); urlSync(); } })));
for (const [k, label] of LAYERS) layerBox.append(pill(label, { 'data-layer': k, 'aria-pressed': 'false', onclick: () => { S.layer = patch.layer = k; patch.dirty = true; for (const f of patch.frames) f.unexp = null; syncChips(); updateReadouts(true); urlSync(); } }));
for (const [k, label] of MODES) modeBox.append(pill(label, { 'data-mode': k, 'aria-pressed': 'false', onclick: () => { S.mode = patch.mode = k; patch.dirty = true; syncChips(); urlSync(); } }));
for (const v of [0.5, 1, 2]) speedBox.append(pill(`${v}×`, { class: 'pill tall', 'data-speed': v, 'aria-pressed': 'false', onclick: () => { patch.speed = v; syncChips(); } }));
function syncChips() {
  for (const [box, attr, cur] of [[bandBox, 'band', String(S.band)], [layerBox, 'layer', S.layer], [modeBox, 'mode', S.mode], [speedBox, 'speed', String(patch.speed)]])
    for (const b of box.children) b.setAttribute('aria-pressed', String(b.dataset[attr] === cur));
  $('mode-note').textContent = MODES.find((m) => m[0] === S.mode)[2]; $('layer-note').textContent = LAYER_NOTES[S.layer];
}
for (const [id, fn] of [
  ['btn-rings', () => { patch.rings = !patch.rings; patch.dirty = true; $('btn-rings').setAttribute('aria-pressed', String(patch.rings)); $('btn-rings').textContent = patch.rings ? 'Movers ringed' : 'Ring the movers'; }],
  ['btn-back', leaveToSphere], ['btn-3d', () => { const t = S.target; if (t && S.view === 'patch') flyTo3D(t.ra, t.dec, t.named?.name || '', t.named, [], { x: 0.5, y: 0.5 }); }],
  ['btn-zoom-in', () => zoomButton(0.55)], ['btn-zoom-out', () => zoomButton(1.8)], ['btn-open-centre', () => { if (!fly.active && !rewind.busy) { const c = rewind.active ? rewind.centreRaDec() : sphere.readCamera(); if (c) flyTo3D(c.ra, c.dec); } }],
  ['btn-play', () => { patch.setPlaying(!patch.playing); syncPlay(); }],
]) $(id).addEventListener('click', fn);
const syncPlay = () => { const b = $('btn-play'), n = patch.n; b.disabled = n < 2; b.style.opacity = n < 2 ? 0.45 : 1; b.setAttribute('aria-label', patch.playing ? 'Pause' : 'Play'); $('play-icon').setAttribute('d', patch.playing ? 'M7 5h4v14H7zM13 5h4v14h-4z' : 'M8 5v14l11-7z'); };

// ---- search box in the bar (object framework section 24): places to try while empty; while typing, the bundled
// catalogues and the planets at once, then SIMBAD (Sesame) and the minor-planet lists (SsODNet) after a pause.
// A picked object opens in 3D, selected.
const qIn = $('q'), qList = $('q-list'), closeSuggest = () => { qList.hidden = true; qIn.setAttribute('aria-expanded', 'false'); };
const search = new SearchController({ fetchLocal: searchLocal, fetchRemote: searchRemote, onChange: () => { if (document.activeElement === qIn || qList.contains(document.activeElement)) renderSuggest(); } });
const presetButton = (p) => el('li', {}, el('button', { type: 'button', text: p.label, onclick: () => goPreset(p) }));
const resultRow = (r, i) => el('li', {}, el('button', { type: 'button', class: `q-res${i === 0 ? ' q-first' : ''}`, onclick: () => pickResult(r) },
  el('span', { class: 'q-name', text: r.name }), el('span', { class: 'q-sub', text: resultSub(r) })));
function renderSuggest() {
  const raw = qIn.value.trim(), n = norm(raw), st = search.state, kids = [];
  if (!raw) { kids.push(el('li', { class: 'q-head', text: 'Places to try' })); for (const p of PRESETS) kids.push(presetButton(p)); }
  else {
    const rows = st.q === raw ? st.rows : [];
    // the preset places that are not objects in the index (the ecliptic poles, WISE 0855) still answer their names
    const taken = new Set(rows.map((r) => norm(r.name))), places = PRESETS.filter((p) => norm(p.label).includes(n) && !taken.has(norm(p.label)));
    if (rows.length) kids.push(el('li', { class: 'q-head', text: 'Objects' }));
    rows.forEach((r, i) => kids.push(resultRow(r, i)));
    if (places.length) kids.push(el('li', { class: 'q-head', text: 'Places' }));
    for (const p of places) kids.push(presetButton(p));
    const waiting = st.q !== raw || st.localBusy || st.remote === 'waiting' || st.remote === 'loading';
    const note = waiting ? (st.remote === 'loading' ? 'Searching SIMBAD and the minor-planet lists…' : 'Searching…')
      : st.remote === 'error' ? `Online search failed: ${st.error}.`
      : !rows.length && !places.length ? `Nothing found for “${raw}”. Try another spelling, or type coordinates.`
      : st.error ? `Some results may be missing: ${st.error}.` : '';
    if (note) kids.push(el('li', { class: 'q-note', text: note, 'aria-live': 'polite' }));
  }
  qList.replaceChildren(...kids); qList.hidden = !kids.length; qIn.setAttribute('aria-expanded', String(!qList.hidden));
}
function goPreset(p) { qIn.value = ''; search.clear(); closeSuggest(); $('bar-msg').textContent = ''; S.drifting = false; go(p.ra, p.dec, p.label, namedOf(p)); }
/** A picked row: a small body is placed first (SkyBoT, at the 3D view's date, now); then the 3D view opens on it, selected. */
let placing = null;
async function pickResult(r) {
  const msg = $('bar-msg');
  closeSuggest(); S.drifting = false; msg.textContent = '';
  let t = r;
  if (!(Number.isFinite(t.ra) && Number.isFinite(t.dec))) {
    if (!r.resolve) { msg.textContent = `Couldn’t tell where ${r.name} is.`; return; }
    if (placing) placing.abort();
    const ac = placing = new AbortController();
    msg.textContent = `Finding where ${r.name} is now…`;
    try { t = { ...r, ...(await searchPlace(r.resolve, ac.signal)), name: r.name }; }
    catch (e) { if (ac.signal.aborted) return; msg.textContent = `Couldn’t find where ${r.name} is now (${e.status === 404 ? 'not in the minor-planet lists' : e.message}).`; return; }
    finally { if (placing === ac) placing = null; }
    msg.textContent = '';
  }
  qIn.value = ''; search.clear();
  const p = atRefEpoch(t.ra, t.dec, t.pmra, t.pmdec, t.epoch || 2000);
  flyTo3D(p.ra, p.dec, t.name, t.plx > 0 ? { name: t.name, plx: t.plx } : null, selectParams(t));
}
function searchBar(q) {
  if (!q) return;
  // Enter takes the first row once this query's rows are in; before that, a preset by name or the plain resolver
  const st = search.state; if (st.q === q && st.rows.length) { pickResult(st.rows[0]); return; }
  closeSuggest(); S.drifting = false;
  goName(q, $('bar-msg')).then(() => { if (!$('bar-msg').textContent) { qIn.value = ''; search.clear(); } });
}
qIn.addEventListener('focus', renderSuggest); qIn.addEventListener('input', () => { $('bar-msg').textContent = ''; search.setQuery(qIn.value); renderSuggest(); });
$('q-form').addEventListener('submit', (e) => { e.preventDefault(); searchBar(qIn.value.trim()); });
$('q-form').addEventListener('focusout', (e) => { if (!$('q-form').contains(e.relatedTarget)) closeSuggest(); });
$('q-form').addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
  const i = [...qList.querySelectorAll('button')].indexOf(document.activeElement); if (qList.hidden) renderSuggest();
  const list = [...qList.querySelectorAll('button')]; if (!list.length) return;
  e.preventDefault(); e.stopPropagation();
  const next = i < 0 ? (e.key === 'ArrowUp' ? list.length - 1 : 0) : i + (e.key === 'ArrowUp' ? -1 : 1);
  if (next < 0 || next >= list.length) qIn.focus(); else list[next].focus();
});

const slider = new TimeSlider($('timeline'), {
  frames: () => patch.frames, pos: () => patch.pos, focused: () => patch.loopVisit, pause: () => { patch.setPlaying(false); syncPlay(); },
  seek: (pos, { snap }) => { const had = patch.loopVisit; patch.seek(patch.mode === 'video' && !snap ? pos : Math.round(pos)); if (had !== patch.loopVisit) slider.build(true); syncPlay(); updateTimeLabels(); },
  focusVisit: (v) => { patch.setLoopVisit(v); slider.build(true); const [lo, hi] = patch.bounds(); patch.setPlaying(hi > lo && !reduceMotion()); syncPlay(); updateTimeLabels(); },
});
let stripQueued = false, stripKey = '';
const scheduleStrip = (force) => { if (force) stripKey = ''; if (!stripQueued) { stripQueued = true; requestAnimationFrame(() => { stripQueued = false; buildStrip(); }); } };
function buildStrip() {
  const F = patch.frames, key = F.map((f) => f.id).join('|'); $('play-dock').classList.toggle('empty', !F.length); if (key === stripKey) return;
  if (patch.loopVisit !== null && patch.session && patch.loopVisit >= patch.session.visits) patch.setLoopVisit(null);
  stripKey = key; slider.build(); patch.lastIdx = -1; syncPlay();
  const nv = patch.session?.visits || 0, span = F.length > 1 ? ` · ${fmtVisit(F[0].mjd, F.at(-1).mjd)}` : '';
  $('load-line').textContent = F.length ? `${F.length} exposure${F.length === 1 ? '' : 's'}${nv > 1 ? ` in ${nv} visits` : ''}${span}${patch.session?.failed ? ` · ${patch.session.failed} failed to load` : ''}` : '';
}
function onFrameIndex() { if (slider.n !== patch.n) buildStrip(); updateTimeLabels(); }
function updateTimeLabels() {
  const F = patch.frames; if (!F.length) { for (const id of ['elapsed-label', 'visit-label', 'taken-label', 'ago-label']) setText(id, ''); return; }
  const st = patch._state(); if (!st) return;
  const i = st.nearest, f = F[i], nv = patch.session.visits, [lo, hi] = patch.bounds(), between = patch.mode === 'video' && st.b !== null && st.t > 0.08 && st.t < 0.92 && F[st.b].visit !== F[st.a].visit;
  setText('frame-label', patch.loopVisit !== null ? `Frame ${pad2(i - lo + 1)} / ${pad2(hi - lo + 1)}` : `Frame ${pad2(i + 1)} / ${pad2(patch.n)}`);
  setText('taken-label', between ? `between visits ${F[st.a].visit + 1} and ${F[st.b].visit + 1}` : fmtTaken(f.mjd)); setText('ago-label', between ? '' : fmtAgo(f.mjd));
  const dt = f.mjd - F[lo].mjd, elTitle = patch.loopVisit !== null ? 'Time since the first exposure of this visit' : 'Time since the first exposure';
  setText('elapsed-label', patch.n < 2 || dt <= 0 ? 'T + 0' : `T + ${fmtSpan(dt)}`); if ($('elapsed-label').title !== elTitle) $('elapsed-label').title = elTitle;
  setText('visit-label', nv > 1 ? `Visit ${f.visit + 1} / ${nv}${patch.loopVisit !== null ? ' · looping' : ''}` : '');
  slider.set(patch.pos, i, `Frame ${i + 1} of ${patch.n}, taken ${fmtTaken(f.mjd)}${nv > 1 ? `, visit ${f.visit + 1} of ${nv}` : ''}${f.meta && isFinite(f.meta.exptime) ? `, ${Math.round(f.meta.exptime)} s exposure` : ''}`);
}

function selectedMover() {
  const s = patch.session;
  return s?.active && patch.selectedKey ? s.movers.find((m) => m.key === patch.selectedKey) || null : null;
}
function renderMovers() {
  const s = patch.session, ul = $('mover-list'), list = s?.active ? s.movers : []; ul.replaceChildren(); $('mover-count').textContent = list.length ? String(list.length) : '';
  const sel = selectedMover();
  const vmBtn = $('btn-verify-mover'); vmBtn.hidden = !sel;
  if (sel) vmBtn.textContent = `Cross-check ${sel.label}`;
  if (!list.length) return ul.append(el('li', { class: 'empty', text: !s?.active ? 'Open a patch to see its moving objects.' : s.moverNote || (s.moversLoaded ? 'No moving objects found in this patch.' : s.status === 'loading' ? 'Looking for moving objects once the frames are in…' : 'Looking for moving objects…') }));
  for (const m of list) ul.append(el('li', {}, el('button', { type: 'button', class: `mover-row${m.kind === 'candidate' ? ' cand' : ''}`, 'aria-pressed': String(m.key === patch.selectedKey), title: `${m.sub}${isFinite(m.confidence) ? ` · confidence ${Math.round(m.confidence * 100)}%` : ''}${isFinite(m.pa) ? ` · moving ${dirName(m.pa)}` : ''}`, onclick: () => pickMover(m.key) }, el('span', { class: 'nm', text: m.label }), el('span', { class: 'rate', text: (isFinite(m.rate) ? `${m.rate.toFixed(2)}″/h${isFinite(m.pa) ? ` · PA ${Math.round(m.pa)}°` : ''}` : '') + (m.detected ? ' · seen' : '') }))));
}
const pickMover = (key) => { patch.selectedKey = patch.selectedKey === key ? null : key; patch.dirty = true; renderMovers(); };
$('btn-verify-mover').addEventListener('click', () => openVerify(true));

let verifyCtl = null, verifyUseMover = false;
function renderVerifyBody(data) {
  const box = $('vf-body'), g = verifyGroups(data), kids = [];
  if (g.limitations.length) {
    kids.push(el('div', { class: 'vf-sec' }, el('h3', { text: 'Caveats & limitations' }), el('ul', { class: 'vf-list vf-caveats' }, ...g.limitations.map((t) => el('li', { text: t })))));
  }
  if (g.movers.length) kids.push(el('div', { class: 'vf-sec' }, el('h3', { text: `Known solar-system movers (${g.movers.length})` }), el('ul', { class: 'vf-list' }, ...g.movers.map((t) => el('li', { text: t })))));
  if (g.variables.length) kids.push(el('div', { class: 'vf-sec' }, el('h3', { text: `Known variable stars (${g.variables.length})` }), el('ul', { class: 'vf-list' }, ...g.variables.map((t) => el('li', { text: t })))));
  if (g.counterparts.length) kids.push(el('div', { class: 'vf-sec' }, el('h3', { text: `Archival optical / IR counterparts (≤ ${data.radius_arcsec}″)` }), el('ul', { class: 'vf-list' }, ...g.counterparts.map((t) => el('li', { text: t })))));
  if (g.sed.length) kids.push(el('div', { class: 'vf-sec' }, el('h3', { text: 'Broadband SED reference (0.75–5 µm)' }), el('ul', { class: 'vf-list' }, ...g.sed.map((t) => el('li', { text: t })))));
  if (!kids.length) kids.push(el('p', { class: 'note', text: 'No known movers, known variables, or archival counterparts within 15″.' }));
  if (g.sourceStatus.length) {
    kids.push(el('div', { class: 'vf-status' }, ...g.sourceStatus.map((s) => el('span', { class: s.ok ? '' : 'bad', text: `${s.name}: ${s.text}` }))));
  }
  box.replaceChildren(...kids);
}
async function openVerify(preferMover = false) {
  setPanel('verify');
  const sel = selectedMover(), st = patch._state(), mSky = preferMover && sel ? moverSkyAt(sel, st?.mjd, patch.wcs) : null;
  verifyUseMover = !!mSky;
  const sw = $('vf-switch'); sw.hidden = !sel; sw.textContent = verifyUseMover ? 'Check patch centre' : `Check ${sel?.label || 'mover'}`;
  const ra = mSky ? mSky.ra : S.target?.ra, dec = mSky ? mSky.dec : S.target?.dec, mjd = mSky ? mSky.mjd : st?.mjd ?? null;
  if (!(Number.isFinite(ra) && Number.isFinite(dec))) {
    $('vf-target').textContent = 'Open a patch first to cross-check a spot or mover.';
    $('vf-body').replaceChildren();
    return;
  }
  const label = mSky ? `${mSky.label} · ${fmtRA(ra)} ${fmtDec(dec)}${mjd != null ? ` · MJD ${mjd.toFixed(2)}` : ''}` : `Patch centre · ${fmtRA(ra)} ${fmtDec(dec)}${mjd != null ? ` · MJD ${mjd.toFixed(2)}` : ''}`;
  $('vf-target').textContent = label;
  $('vf-body').replaceChildren(el('p', { class: 'note', text: 'Querying SkyBoT / JPL SBIdent, AAVSO VSX, Gaia Variability, 2MASS, AllWISE & Pan-STARRS…' }));
  verifyCtl?.abort(); const ac = verifyCtl = new AbortController();
  try {
    const data = await verifyPosition(ra, dec, mjd, 15.0, ac.signal);
    if (!ac.signal.aborted) renderVerifyBody(data);
  } catch (e) {
    if (e.name !== 'AbortError') $('vf-body').replaceChildren(el('p', { class: 'error', text: `Cross-check failed: ${e.message}` }));
  }
}
$('vf-switch').addEventListener('click', () => openVerify(!verifyUseMover));
$('vf-rerun').addEventListener('click', () => openVerify(verifyUseMover));
const chk = $('chk-search'); chk.addEventListener('change', () => (chk.checked ? startSearch() : stopSearch()));
function startSearch() {
  const s = patch.session; if (!s?.active) { chk.checked = false; $('search-note').textContent = 'Open a patch first, then turn this on.'; return; }
  const { ra, dec, fov, scale, detectors } = s.params; $('search-note').textContent = 'Starting the search…';
  S.job = new SearchJob({ ra, dec, fov, scale, detectors, per_visit: 6, max_frames: 400 }, (u) => {
    if (S.job === null || patch.session !== s) return;
    s.cands = u.candidates || []; patch.dirty = true; renderMovers();
    const n = u.found ?? s.cands.length, c = `${n} candidate${n === 1 ? '' : 's'}${n > s.cands.length ? ` (the ${s.cands.length} most confident shown)` : ''}`;
    $('search-note').textContent = u.state === 'running' ? `Searching… ${Math.round(u.progress * 100)}% (${u.tried ?? '?'} of ${u.total ?? '?'} trial motions) · ${c} so far. Candidates are only possible movers; confidence is shown on each row.` : u.state === 'done' ? `Search finished: ${c}. Candidates are only possible movers, not confirmed objects.` : u.state === 'error' ? `The search could not run: ${u.error || 'unknown error'}.` : 'Search cancelled.';
    if (u.state === 'error') { chk.checked = false; S.job = null; }
  }); S.job.start();
}
function stopSearch() { S.job?.cancel(); S.job = null; chk.checked = false; if (patch.session) { patch.session.cands = []; patch.dirty = true; } $('search-note').textContent = 'Looks for faint things sliding across the patch that no catalogue lists. Slow; the answer is saved for next time.'; renderMovers(); }

const st = { box: $('status'), title: $('status-title'), text: $('status-text'), bar: $('status-bar'), fill: $('status-fill'), btn: $('status-cancel') };
const mmss = (ms) => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${pad2(s % 60)}`; };
function renderStatus() {
  const s = S.pending || patch.session; if (!s || S.view !== 'patch') { st.box.hidden = true; return; }
  const el_ = performance.now() - s.t0; st.box.classList.remove('corner', 'error');
  if (s.status === 'loading') {
    const n = s.frames.length, tot = s.progress ? s.progress.total : s.total, done = s.progress ? s.progress.done : n;
    st.box.hidden = false; statusMode = 'cancel'; st.btn.textContent = 'Cancel';
    if (!n) { st.title.textContent = 'Finding every SPHEREx exposure of this spot…'; st.text.textContent = `${mmss(el_)}${tot ? ` · ${Math.min(done, tot)} of ${tot} exposures` : ''} · This can take a few minutes the first time.`; st.bar.hidden = !tot; st.fill.style.width = tot ? `${Math.round(100 * Math.min(done, tot) / tot)}%` : '0'; }
    else { st.box.classList.add('corner'); st.text.textContent = `Loading exposures… ${n}${tot ? ` of ${tot}` : ''} · ${mmss(el_)}`; }
  } else if (s.status === 'empty' || s.status === 'error') {
    const b = BANDS[s.target.band], err = s.status === 'error'; st.box.hidden = false; st.box.classList.toggle('error', err); statusMode = 'back'; st.btn.textContent = 'Back to the whole sky'; st.bar.hidden = true;
    st.title.textContent = err ? 'Couldn’t load this patch' : 'No SPHEREx data here';
    st.text.textContent = err ? `${s.error || 'Something went wrong.'} Check your connection and try again.` : `SPHEREx has no exposures of this spot in band D${s.target.band} (${b.lo.toFixed(2)}–${b.hi.toFixed(2)} µm). Try another band under Advanced options, or pick a different place.`;
  } else if (s.status === 'cancelled' || !s.error) st.box.hidden = true;
  else { st.box.hidden = false; statusMode = 'dismiss'; st.box.classList.add('corner'); st.btn.textContent = 'Dismiss'; st.bar.hidden = true; st.text.textContent = `Some frames could not be loaded: ${s.error}`; }
}
st.btn.addEventListener('click', () => {
  if (statusMode === 'cancel') { const s = S.pending || patch.session; if (!s) return; s.abort(); if (!s.frames.length) leaveToSphere(); else { s.status = 'ready'; renderStatus(); } }
  else if (statusMode === 'back') leaveToSphere(); else { if (patch.session) patch.session.error = null; renderStatus(); }
});
function onSessionUpdate(s) { if (s === S.pending || s === patch.session) { renderStatus(); if (s.status === 'ready' || s.status === 'empty') { renderMovers(); scheduleStrip(); } } }

function updateReadouts(force) {
  const b = BANDS[S.band]; setText('ro-mission', `SPHEREx · D${S.band} ${b.lo.toFixed(2)}–${b.hi.toFixed(2)} µm`);
  if (rewind.active) { const r = rewind.readouts(); setText('ro-centre', r.centre); setText('ro-cursor', r.cursor); setText('ro-layer', r.layer); if (rewind.isHome) { const skyTxt = rewind.skyLine && rewind.layers.bodies ? rewind.skyLine.text : ''; const skyEl = $('earth-sky-label'); if (skyEl) { skyEl.hidden = !skyTxt; if (skyTxt) setText('earth-sky-label', skyTxt); } } if (force) updateTimeLabels(); return; }
  const cam = S.view === 'sphere' ? sphere.readCamera() : null, t = S.target;
  setText('ro-centre', cam ? `${fmtRA(cam.ra)}  ${fmtDec(cam.dec)}  ·  ${cam.fov >= 10 ? cam.fov.toFixed(0) : cam.fov.toFixed(1)}°` : t ? `${fmtRA(t.ra)}  ${fmtDec(t.dec)}  ·  ${t.width}°` : '');
  setText('ro-cursor', S.view === 'patch' && S.cursor ? `${fmtRA(S.cursor.ra)}  ${fmtDec(S.cursor.dec)}` : S.view === 'patch' ? 'Click the sky to re-centre' : 'Drag to look around');
  const raw = S.view === 'patch' && S.layer === 'model' && patch.session ? patch.rawFrames() : [];
  const svReadout = SPHERE_SURVEYS.find((s) => s.id === S.hips)?.readout || '';
  setText('ro-layer', raw.length ? rawNote(raw, patch.session.frames.length) : S.view === 'patch' ? LAYER_RO[S.layer] : svReadout);
  const label = S.view === 'patch' && t ? `Patch of the sky centred on right ascension ${fmtRA(t.ra)}, declination ${fmtDec(t.dec)}, ${t.width} degrees wide, SPHEREx band D${S.band}` : cam ? `The whole sky, centred on right ascension ${fmtRA(cam.ra)}, declination ${fmtDec(cam.dec)}, ${cam.fov.toFixed(0)} degrees across` : 'Sky view';
  if (label !== lastAria) { lastAria = label; patchCanvas.setAttribute('aria-label', label); aladinEl.setAttribute('aria-label', label); }
  if (force) updateTimeLabels();
}
function urlSync() {
  if (S.in3d) return;
  const o = {}; if (S.view === 'patch' && S.target) { o.ra = S.target.ra; o.dec = S.target.dec; if (S.target.named) { o.name = S.target.named.name; o.plx = S.target.named.plx; } }
  for (const k of ['width', 'band', 'layer', 'mode']) if (S[k] !== DEFAULTS[k]) o[k] = S[k];
  writeUrlState(o);
}

let last = performance.now(), W = 1, H = 1, dpr = 1, tick5 = 0, tickStatus = 0;
const sizeOverlay = () => { dpr = window.devicePixelRatio || 1; W = overlay.clientWidth; H = overlay.clientHeight; overlay.width = Math.round(W * dpr); overlay.height = Math.round(H * dpr); patch.resize(); };
window.addEventListener('resize', sizeOverlay);
function loop(now) {
  const dt = Math.min(0.1, (now - last) / 1000); last = now;
  if (S.in3d) { requestAnimationFrame(loop); return; }
  syncUi();
  if (S.view === 'sphere' && !fly.active && !rewind.active && !S.to3d) {
    if (S.drifting) { const c = sphere.cam; sphere.setCamera(wrap360(c.ra + DRIFT_DEG_S * dt), c.dec, c.fov); }
    else { const c = sphere.readCamera(), hint = c.fov <= MIN_FOV * 1.02 ? HINT_MIN : HINT; if (c.fov < MIN_FOV) { S.drifting = false; sphere.setCamera(c.ra, c.dec, MIN_FOV); } else if (c.fov > 100) sphere.setCamera(c.ra, c.dec, 100); if (hintEl.textContent !== hint) hintEl.textContent = hint; }
  }
  const s = patch.session;
  if (S.fading && !S.committed) { S.readyFade = clamp(S.readyFade - dt / 0.45, 0, 1); if (!fly.active && S.readyFade <= 0.001 && S.pending) { S.flyMix = 1; commit(); S.readyDur = 1.1; } }
  else if (S.committed && s?.active) { S.readyTarget = s.frames.length && s.npix ? 1 : 0; const rate = S.readyTarget ? 1 / Math.max(S.readyDur, 0.3) : 1 / 0.45; S.readyFade = clamp(S.readyFade + clamp(S.readyTarget - S.readyFade, -rate * dt, rate * dt), 0, 1); }
  const op = S.view === 'sphere' && !fly.active ? 0 : S.flyMix * smooth(S.readyFade); if (Math.abs(op - patch.opacity) > 1e-3) patch.setOpacity(op);
  const hide = patch.opacity >= 0.995 ? 'hidden' : ''; if (aladinEl.style.visibility !== hide) aladinEl.style.visibility = hide;
  octx.setTransform(dpr, 0, 0, dpr, 0, 0); octx.clearRect(0, 0, W, H);
  if (S.uiVisible && patch.opacity < 0.5 && S.view !== 'patch' && !rewind.active) drawMarkers(octx, W, H);
  patch.frame(dt, octx, dpr, S.uiVisible);
  if (S.view === 'patch' && patch.n) { const ps = patch._state(); if (ps) slider.set(patch.pos, ps.nearest); }
  rewind.frame(dt, octx, W, H, dpr);
  intro.frame(dt, now);
  if (now - tick5 > 200) { tick5 = now; updateReadouts(false); updateTimeLabels(); }
  if (now - tickStatus > 500) { tickStatus = now; renderStatus(); }
  requestAnimationFrame(loop);
}
async function zoomOutFromSpot(sphereReady, reveal) {
  await Promise.race([sphereReady, new Promise((r) => setTimeout(r, 2500))]);
  // Give Aladin a brief beat to paint low-order wide-field tiles behind the veil (no getViewDataURL stalls).
  await new Promise((r) => setTimeout(r, 450));
  reveal();
  await new Promise((r) => setTimeout(r, 500));
  if (S.view !== 'sphere' || fly.active || rewind.active || S.to3d || S.in3d) return;
  const cur = sphere.readCamera();
  if (cur.fov < START.fov - 1) {
    root.classList.add('flying'); await fly.zoom(cur, START.fov, 1.8); root.classList.remove('flying');
  }
}
function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((r) => setTimeout(() => r(null), ms))]);
}
async function silentBrowserLocation(timeoutMs = 1400) {
  if (typeof navigator === 'undefined' || !navigator.geolocation || !navigator.permissions?.query) return null;
  try {
    const perm = await navigator.permissions.query({ name: 'geolocation' });
    if (perm.state !== 'granted') return null;
    return await new Promise((resolvePos) => {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const lat = pos.coords.latitude, lon = pos.coords.longitude;
          resolvePos({
            id: 'custom',
            label: `${Math.abs(lat).toFixed(2)}° ${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lon).toFixed(2)}° ${lon >= 0 ? 'E' : 'W'}`,
            lat, lon,
          });
        },
        () => resolvePos(null),
        { maximumAge: 600000, timeout: timeoutMs },
      );
    });
  } catch (_) { return null; }
}
async function resolveAutoLocation(basePlace) {
  if (hasSavedHomePlace()) return basePlace;
  const ac = new AbortController();
  const [geo, ip] = await Promise.all([
    withTimeout(silentBrowserLocation(1300), 1400),
    withTimeout(getLocation(ac.signal).catch(() => null), 1400).then((r) => { ac.abort(); return r; }),
  ]);
  if (geo && Number.isFinite(geo.lat) && Number.isFinite(geo.lon)) {
    return ip?.ok && ip.label ? { ...geo, label: ip.label } : geo;
  }
  if (ip?.ok && Number.isFinite(ip.lat) && Number.isFinite(ip.lon)) {
    return { id: 'custom', label: ip.label || basePlace.label, lat: ip.lat, lon: ip.lon };
  }
  return basePlace;
}
function whenWithOverrides(place, overrides) {
  const w = nowWhen(place);
  if (Number.isFinite(overrides.hour)) {
    const h = Math.floor(overrides.hour);
    const m = Math.round((overrides.hour - h) * 60) % 60;
    return { ...w, hour: h, minute: m, liveNow: false };
  }
  return w;
}
async function start() {
  const url = readUrlState();
  if (url.width) S.width = url.width; if (url.band) S.band = url.band; if (url.layer) S.layer = patch.layer = url.layer; if (url.mode) S.mode = patch.mode = url.mode;
  $('in-width').value = String(S.width); $('width-note').hidden = S.width < WIDE_NOTE; syncChips(); syncPlay(); sizeOverlay();
  if (patch.rendererError) $('sphere-note').textContent = 'This browser could not start the image renderer.';
  const from3d = new URLSearchParams(location.search).get('from') === '3d' && !reduceMotion();
  const earthDefault = url.ra === undefined && !url.look;
  const useIntro = earthDefault && shouldRunIntro(location.search, reduceMotion());
  const overrides = parseIntroOverrides(location.search);
  localPlace = defaultEarthPlace();
  let initLiveWhen = whenWithOverrides(localPlace, overrides);
  let initHomeWhen = defaultEarthWhen(localPlace);
  const localCam0 = earthDefault ? overheadSkyAt(localPlace, initHomeWhen, { fov: START.fov }) : START;
  const cam0 = url.ra !== undefined ? { ra: url.ra, dec: url.dec, fov: Math.max(S.width, MIN_FOV) } : url.look ? { ...url.look, fov: from3d ? LOOK_FOV : safeReturnFov(LOOK_FOV, START.fov) } : localCam0;
  sphere.onSource = (src) => {
    S.hips = src;
    syncSurveyUi(src);
    const note = $('sphere-note');
    note.hidden = src !== 'none';
    if (src === 'none') {
      note.textContent = 'The all-sky map could not be loaded (are you offline?). You can still type coordinates or pick a place to open a patch.';
      if (intro.active) intro.setReady({ tilesReady: true });
    } else if (intro.active) {
      setTimeout(() => { if (intro.active) intro.setReady({ tilesReady: true }); }, 600);
    }
    updateReadouts(true);
  };
  syncSurveyUi('spherex');
  sphere.band = S.band;
  const starsPreload = rewind.loadStars().then(() => { if (rewind.stars) transition.seedCatalog(rewind.stars); }).catch(() => {});
  const coveragePreload = loadCoverage().then((f) => { S.coverage = f; buildMarkers(); });
  const sphereReady = sphere.init(cam0);
  let revealed = false;
  const reveal = () => {
    if (revealed) return;
    revealed = true;
    if (reduceMotion()) { $('veil').style.display = 'none'; stage.classList.add('entered'); }
    else requestAnimationFrame(() => requestAnimationFrame(() => { $('veil').classList.add('lift', ...(from3d && !url.look ? ['quick'] : [])); stage.classList.add('entered', ...(from3d && !url.look ? ['arrived'] : [])); }));
    loadStart = performance.now();
  };
  if (url.ra !== undefined) {
    reveal(); S.drifting = false; sphere.setCamera(url.ra, url.dec, Math.max(S.width * 6, 4)); S.flyMix = 1; S.readyDur = 1.1; openFade(url.ra, url.dec, url.name, { named: url.plx ? { name: url.name, plx: url.plx } : null }); S.readyFade = 0;
  } else if (url.look) {
    S.drifting = false; setView('sphere'); syncVantage();
    if (from3d) zoomOutFromSpot(sphereReady, reveal);
    else Promise.race([sphereReady, new Promise((r) => setTimeout(r, 2000))]).then(reveal);
  } else {
    S.drifting = false; setView('sphere'); syncVantage();
    rwPanel.syncFromSky(localPlace, initHomeWhen);
    const applySolar = (place, when, immediate = false) => {
      const sol = solarPositionAt(place, when);
      intro.setEnvironment({
        sunAlt: Number.isFinite(overrides.sunAlt) ? overrides.sunAlt : sol.alt,
        sunAz: Number.isFinite(overrides.sunAz) ? overrides.sunAz : sol.az,
        ...(overrides.weatherKind ? { weatherKind: overrides.weatherKind } : {}),
        ...(Number.isFinite(overrides.cloudCover) ? { cloudCover: overrides.cloudCover } : {}),
        immediate,
      });
    };
    const fetchLiveWeather = async (place) => {
      if (overrides.weatherKind) return;
      const ac = new AbortController();
      const w = await withTimeout(getWeather(place.lat, place.lon, ac.signal).catch(() => null), 1600);
      ac.abort();
      if (w?.ok && intro.active) {
        intro.setEnvironment({
          weatherKind: w.kind,
          cloudCover: w.cloudCover,
          intensity: w.intensity,
          windSpeed: w.windSpeed,
        });
      }
    };
    if (useIntro) {
      $('veil').style.display = 'none';
      root.classList.add('intro-active');
      applySolar(localPlace, initLiveWhen, true);
      intro.start();
      // Progressive location + weather localization (never blocks initial frame)
      const locPromise = resolveAutoLocation(localPlace).then((resolved) => {
        const moved = Math.hypot(resolved.lat - localPlace.lat, resolved.lon - localPlace.lon) > 0.25;
        localPlace = resolved;
        initLiveWhen = whenWithOverrides(localPlace, overrides);
        initHomeWhen = defaultEarthWhen(localPlace);
        rwPanel.syncFromSky(localPlace, initHomeWhen);
        if (moved && intro.active) {
          applySolar(localPlace, initLiveWhen, false);
          if (rewind.active && rewind.mode === 'landed' && intro.state.t < 0.25) {
            void rewind.enterHome(localPlace, initHomeWhen, { instant: true }).catch(() => {});
          }
        }
        void fetchLiveWeather(localPlace);
        return { place: localPlace, liveWhen: initLiveWhen, homeWhen: initHomeWhen, moved };
      });
      Promise.all([sphereReady, starsPreload]).then(async () => {
        const loc = await withTimeout(locPromise, 650);
        const activePlace = loc ? loc.place : localPlace;
        const activeLiveWhen = loc ? loc.liveWhen : initLiveWhen;
        const activeHomeWhen = loc ? loc.homeWhen : initHomeWhen;
        if (sphere.ok && S.view === 'sphere' && !S.to3d && !S.in3d && !fly.active && !rewind.active) {
          try { await rewind.enterHome(activePlace, activeHomeWhen, { instant: true }); } catch (_) { /* fallback to sphere */ }
        }
        if (intro.active) {
          applySolar(activePlace, activeLiveWhen, false);
          intro.setReady({ ready: true, ...(sphere.ok && S.hips === 'none' ? {} : { tilesReady: true }) });
          if (!intro.tilesReady) setTimeout(() => { if (intro.active) intro.setReady({ tilesReady: true }); }, 900);
        }
      });
    } else {
      const fallbackTimer = setTimeout(reveal, 2500);
      const locPromise = resolveAutoLocation(localPlace).then((resolved) => {
        localPlace = resolved;
        initHomeWhen = defaultEarthWhen(localPlace);
        rwPanel.syncFromSky(localPlace, initHomeWhen);
        return { place: localPlace, homeWhen: initHomeWhen };
      });
      Promise.all([sphereReady, starsPreload]).then(async () => {
        clearTimeout(fallbackTimer);
        const loc = await withTimeout(locPromise, 750);
        const activePlace = loc ? loc.place : localPlace;
        const activeHomeWhen = loc ? loc.homeWhen : initHomeWhen;
        if (sphere.ok && S.view === 'sphere' && !S.to3d && !fly.active && !rewind.active) {
          try { await rewind.enterHome(activePlace, activeHomeWhen, { instant: true }); } catch (_) { /* fallback to sphere */ }
        }
        reveal();
      });
    }
  }
  syncChips(); requestAnimationFrame((t) => { last = t; loop(t); });
  void coveragePreload;
}
start();
window.__blink = { S, sphere, patch, fly, flyTo, flyTo3D, close3D, leaveToSphere, rewind, rwPanel, intro, transition, setTransition, SPHEREX_HIPS };
