// Page controller for scene3d.html: URL parsing, parallel Gaia/objects loading, HUD, layers, time bar & hand-off.
import { getScene3D, getObjects, getCoverage, searchLocal, searchRemote, searchPlace, resolve } from '../api.js';
import { propagate } from '../wcs.js';
import { SearchController, resultSub, selectParams } from './search-box.js';
import { clockText } from './skyclock.js';
import { TimeBar, statusSegments } from './timebar.js';
import { Requerier, requeryStatus } from './scene3d-requery.js';
import { Scene3D, fmtNum } from './scene3d.js';
import { TouchJoystick, shouldShowJoystick } from './scene3d-joystick.js';
import { contextStars } from './scene3d-math.js';
import { layers as layerList, kinds as kindList, kindSpec, beyondKinds, imageCreditItem } from './scene3d-registry.js';
import { kindsPhrase, countPhrase, capNotes, creditItems, datasetCounts, starCreditItem } from './scene3d-objects.js';
import { fmtDistPc, fmtSpeedPc } from './scene3d-format.js';
import { fmtRA, fmtDec, fmtDeg, separation } from './util.js';
import { MSG_READY, MSG_BACK, MSG_PATCH, isEmbeddedWindow, postToParent } from './scene3d-bridge.js';

const $ = (id) => document.getElementById(id), HELP_KEY = 'scene3d-help-seen', HUD_KEY = 'scene3d-hud-open', SNAP_KEY = 'scene3d-enter-snap';
const LEAVE_FOV = 4, INTRO_WAIT_MS = 1500, SNAP_MAX_AGE_MS = 30000, HINT_IDLE_MS = 6000, MJD0 = 2400000.5, REF_EPOCH = 2026.0;
const SMALL_KINDS = ['dwarf_planet', 'asteroid', 'comet'], LOCAL_KINDS = ['sun', 'planet', 'moon', 'star', 'exoplanet', 'cluster', 'nebula', 'black_hole', 'galaxy'];
const SMALL_KINDS_PARAM = SMALL_KINDS.join(','), LOCAL_KINDS_PARAM = LOCAL_KINDS.join(',');
const QUICK_DESTS = ['Sun', 'Mars', 'Jupiter', 'Saturn', 'Neptune', 'Sirius', 'Orion Nebula', 'Andromeda Galaxy', 'Sagittarius A*', 'TRAPPIST-1 e'];
const LAYER_GROUPS = [['sky', 'Sky'], ['solar', 'Solar system'], ['beyond', 'Beyond the Solar system']];
const MW_CREDIT = { dataset: 'milkyway', text: 'Milky Way glow: NASA/GSFC SVS, from Gaia DR2', shared: ['gaia'], credit: 'NASA/GSFC Scientific Visualization Studio', licenceName: null, licence: null, href: 'https://svs.gsfc.nasa.gov/4851' };
const atRefEpoch = (r, d, pmra, pmdec, epoch = 2000) => (!pmra && !pmdec ? { ra: r, dec: d } : ((p) => ({ ra: +p.ra.toFixed(7), dec: +p.dec.toFixed(7) }))(propagate(r, d, pmra, pmdec, epoch, REF_EPOCH)));
const isEditable = (el) => !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));

const q = new URLSearchParams(location.search), num = (k) => { const v = q.get(k); return v === null || v.trim() === '' ? NaN : Number(v); };
let ra = Number.isFinite(num('ra')) ? ((num('ra') % 360) + 360) % 360 : 83.82, dec = Number.isFinite(num('dec')) && Math.abs(num('dec')) <= 90 ? num('dec') : -5.39;
const radius = Number.isFinite(num('radius')) && num('radius') > 0 ? Math.min(5, Math.max(0.1, num('radius'))) : 3, mjd = Number.isFinite(num('mjd')) ? num('mjd') : undefined;
const width = Number.isFinite(num('width')) && num('width') > 0 && num('width') <= 3.5 ? num('width') : null, band = Number.isInteger(num('band')) && num('band') >= 1 && num('band') <= 6 ? num('band') : null;
// a searched object (section 24.5): the ids to select, in order of preference; the objects request keeps them past its per-kind limit
let selIds = q.getAll('sel').map((s) => s.trim()).filter((s) => s && s.length <= 120).slice(0, 8), keep = selIds.length ? selIds.join(',') : undefined;
let name = (q.get('name') || '').trim().slice(0, 80), plx = name && num('plx') > 0 ? num('plx') : null;
const enter = num('enter') > 0 && num('enter') <= 60 ? num('enter') : null;
const embedded = isEmbeddedWindow(window, location.search);
const reduceMotion = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
if (q.has('enter')) { q.delete('enter'); try { history.replaceState(null, '', `${location.pathname}?${q}`); } catch (_) {} }
let parentNotified = false;
function notifyParentReady(hasGaia = false, error = false) {
  if (!embedded || parentNotified) return;
  parentNotified = true;
  postToParent({ type: MSG_READY, hasGaia: !!hasGaia, error: !!error });
}

let snap = null;
if (enter) {
  try { snap = JSON.parse(sessionStorage.getItem(SNAP_KEY) || 'null'); sessionStorage.removeItem(SNAP_KEY); } catch (_) { snap = null; }
  if (!snap || typeof snap.img !== 'string' || !snap.img.startsWith('data:image/') || Math.abs(snap.fov - enter) > 1e-3 || !(Date.now() - snap.t < SNAP_MAX_AGE_MS)) snap = null;
}

$('cone-r').textContent = fmtNum(radius, 3); document.title = 'Inside the patch · 3D fly-through';
const mainUrl = (extra) => `./?${new URLSearchParams({ ...extra, from: '3d', ...(width !== null ? { width } : {}), ...(band !== null ? { band } : {}) })}`;
let coverageFields = null;
function applyCoverage() {
  if (!coverageFields) return;
  const f = coverageFields.find((c) => Number.isFinite(c.ra) && Number.isFinite(c.dec) && separation(c.ra, c.dec, ra, dec) < 0.01);
  $('frames-note').textContent = f ? `${f.n_frames.toLocaleString('en-US')} frames · opened before` : 'Not opened before · the first load can take minutes';
  $('watch-tip').textContent = f ? `Watch this patch change · ${f.n_frames.toLocaleString('en-US')} frames cached` : 'Watch this patch change · first load can take minutes';
  $('btn-frames').textContent = f ? 'Open patch time-lapse' : 'Load patch frames';
  const dot = $('watch-dot'); dot.hidden = false; dot.classList.toggle('warm', !!f);
}
function syncTargetUi({ pushUrl = false } = {}) {
  $('coords').textContent = `${name ? name + ' · ' : ''}RA ${fmtRA(ra)} · Dec ${fmtDec(dec)}`;
  $('btn-frames').href = mainUrl({ ra: fmtDeg(ra), dec: fmtDeg(dec), ...(name ? { name } : {}), ...(plx ? { plx } : {}) });
  $('btn-back').href = mainUrl({ look: `${fmtDeg(ra)},${fmtDeg(dec)}` });
  applyCoverage();
  if (pushUrl) {
    const p = new URLSearchParams({ ra: fmtDeg(ra), dec: fmtDeg(dec) });
    if (radius !== 3) p.set('radius', String(radius));
    if (width !== null) p.set('width', String(width));
    if (band !== null) p.set('band', String(band));
    if (name) { p.set('name', name); if (plx) p.set('plx', String(plx)); }
    for (const id of selIds) p.append('sel', id);
    try { history.replaceState(null, '', `${location.pathname}?${p}`); } catch (_) {}
  }
}
$('frames-note').textContent = 'Open the SPHEREx time-lapse viewer for this patch.';
syncTargetUi();
getCoverage().then((j) => { coverageFields = j.fields || []; applyCoverage(); }).catch(() => {});

let pageScene = 'stars', gaiaState = 'loading', localObjectsState = 'loading', smallObjectsState = 'loading', objectsIngested = false, gaiaError = '', gaiaWarn = [], creditSources = [], mwGlowShown = false, imagesKey = '', t0 = 0, timer = 0, leaving = false;
let selState = selIds.length ? 'pending' : 'none', inPlaceFly = false, loadGen = 0, loadAc = null;
const objectsBusy = () => localObjectsState === 'loading' || smallObjectsState === 'loading';
const mergeSources = (prev, next) => {
  const byId = new Map((prev || []).filter((s) => s?.id).map((s) => [s.id, s]));
  for (const s of next || []) if (s?.id) byId.set(s.id, s);
  return [...byId.values()];
};
const notes = {};
const showStatus = (text, { error = false, retry = false } = {}) => { const b = $('status'); b.hidden = false; b.classList.toggle('error', error); $('status-text').textContent = text; $('status-retry').hidden = !retry; };
const hideStatus = () => { $('status').hidden = true; };
const setEvidenceUi = (on) => { $('btn-evidence').setAttribute('aria-pressed', String(!!on)); $('ev-chip').hidden = !on; };
const setNote = (text, key = 'ctx') => { notes[key] = text || ''; const all = Object.values(notes).filter(Boolean).join(' '), n = $('note'); n.textContent = all; n.hidden = !all; };
const putDockHeight = () => {
  const vh = window.innerHeight || 0;
  let h = 48;
  for (const id of ['bottom-dock', 'corner-actions']) {
    const el = $(id); if (!el) continue;
    const r = el.getBoundingClientRect();
    if (r.height > 0) h = Math.max(h, Math.ceil(vh - r.top));
  }
  document.documentElement.style.setProperty('--dock-h', `${h}px`);
};
putDockHeight(); window.addEventListener('resize', putDockHeight);
if (typeof ResizeObserver === 'function') { const ro = new ResizeObserver(putDockHeight); for (const id of ['bottom-dock', 'corner-actions']) if ($(id)) ro.observe($(id)); }

const plural = (n, kind) => kindSpec(kind)?.noun[n === 1 ? 0 : 1] || kind;
const solarCountText = (c) => {
  if (localObjectsState === 'loading') return 'Solar system loading…';
  const planets = c.planet || 0, moons = c.moon || 0;
  const small = smallObjectsState === 'loading' ? 'small bodies loading…' : countPhrase(SMALL_KINDS, c, scene ? scene.store.kindStatus : {}) || '0 small bodies';
  return [[planets ? `${planets} ${plural(planets, 'planet')}` : '', moons === 1 ? 'the Moon' : moons > 1 ? `${moons} ${plural(moons, 'moon')}` : ''].filter(Boolean).join(' and '), small].filter(Boolean).join(' · ');
};
const starsCountText = (h, c) => {
  const gaia = c.gaia ? `${c.gaia.toLocaleString('en-US')} Gaia stars · ${c.ctx.toLocaleString('en-US')} bright stars around` : gaiaState === 'error' ? `No Gaia stars · ${c.ctx.toLocaleString('en-US')} bright stars around` : 'Gaia stars loading…';
  const status = scene ? scene.store.kindStatus : {}, vis = h.visCounts || {}, direct = h.visDirect || {};
  const beyond = h.frame !== 'system' ? beyondKinds().filter((k) => vis[k] > 0).map((k) => countPhrase([k], vis, status, direct)) : [];
  return [h.starsOn === false ? '' : gaia, ...beyond].filter(Boolean).join(' · ');
};

const mkLink = (href, text) => Object.assign(document.createElement('a'), { href, target: '_blank', rel: 'noopener noreferrer', textContent: text });
const isHttp = (u) => typeof u === 'string' && /^https?:\/\//i.test(u);
function refreshCredits(sources = creditSources) {
  creditSources = sources; const box = $('credits'); box.textContent = '';
  const im = scene?.images, imgCr = im?.enabled ? imageCreditItem(im.imagesDrawn().map((id) => im.imageInfo(id)).filter(Boolean)) : null;
  const items = scene ? creditItems(sources, datasetCounts(scene.store, { skyScope: true }), [starCreditItem(scene.counts.gaia > 0), mwGlowShown ? MW_CREDIT : null, imgCr]) : [];
  items.forEach((it, i) => {
    if (i) box.append(' | ');
    if (Array.isArray(it.links) && it.links.length) {
      let rest = it.text;
      for (const l of it.links) { const at = rest.indexOf(l.text); if (at < 0 || !isHttp(l.href)) continue; box.append(rest.slice(0, at), mkLink(l.href, l.text)); rest = rest.slice(at + l.text.length); }
      box.append(rest); return;
    }
    if (isHttp(it.href)) { box.append(mkLink(it.href, it.text)); return; }
    if (!it.licenceName || !isHttp(it.licence)) { box.append(it.text); return; }
    box.append(it.text.endsWith(it.licenceName) ? it.text.slice(0, -it.licenceName.length) : `${it.credit} · `, mkLink(it.licence, it.licenceName));
  });
  box.hidden = !items.length;
  $('credits-data-block').hidden = !items.length;
  putDockHeight();
}

function onHud(h) {
  const stars = h.scene === 'stars'; if (h.scene !== pageScene) { pageScene = h.scene; refreshWarn(); }
  document.querySelectorAll('[data-only]').forEach((el) => { el.hidden = el.dataset.only !== h.scene; });
  $('hud-where').textContent = h.frame === 'system' ? `Near ${h.hostName} · ${fmtNum(h.surfaceAu)} AU from its surface` : `${h.frame === 'cosmos' ? 'Intergalactic' : 'Interstellar'} · ${fmtDistPc(h.dist).split(' · ')[0]} from the Sun`;
  $('hud-dist').textContent = fmtDistPc(h.dist);
  if (scene) { const ct = clockText(scene.clock); $('hud-date').textContent = `${ct.date} ${ct.time}${scene.clock.playing ? ' · ' + ct.rate : ''}`; }
  const speedText = h.speedMode === 'turning' ? 'turning' : h.speedMode === 'rest' ? `0 · cruise ${fmtSpeedPc(h.cruisePc).split(' · ')[0]}` : fmtSpeedPc(h.speedPc);
  $('hud-speed').textContent = `${speedText}${h.flying ? ' · autopilot' : ''}`;
  const im = scene?.images; if (im?.enabled) { const k = im.imagesDrawn().join('|'); if (k !== imagesKey) { imagesKey = k; refreshCredits(); } }
  if (!!h.mwGlow !== mwGlowShown) { mwGlowShown = !!h.mwGlow; refreshCredits(); }
  $('hud-mode').textContent = h.auto ? `Auto · ${fmtNum(h.throttle, 2)}/s of the way · T` : 'Manual · T';
  $('hud-near').textContent = h.nearName && h.nearText ? `${h.nearName} · ${h.nearText}` : 'n/a';
  $('hud-ev').textContent = `${h.ev >= 0 ? '+' : '−'}${Math.abs(h.ev).toFixed(1)} EV`;
  $('hud-count').textContent = h.frame === 'system' && h.hostCount ? h.hostCount : stars ? starsCountText(h, h.counts) : solarCountText(h.objCounts || {});
  $('hud-limit').textContent = `${h.limit.toFixed(1)} mag · [ ]`;
  $('hint').textContent = h.flying ? 'Autopilot · Esc cancels' : h.locked ? 'WASD move · mouse look · wheel throttle · T auto/manual speed · Shift boost · G autopilot to the target · Esc release' : 'Click a star to select it · click empty sky to fly · WASD move · wheel throttle · T auto/manual speed · Shift boost · G autopilot';
  document.querySelectorAll('.scene-btn').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.scene === h.scene)));
  setEvidenceUi(h.evidence);
}

const finePointer = window.matchMedia?.('(any-pointer: fine)') || null;
let keyboardSeen = false, hintTimer = 0;
const putHintKeyboard = () => { $('hint').classList.toggle('no-kbd', !(keyboardSeen || !!finePointer?.matches)); putDockHeight(); };
const hintActivity = () => { $('hint').classList.add('idle-off'); clearTimeout(hintTimer); hintTimer = setTimeout(() => $('hint').classList.remove('idle-off'), HINT_IDLE_MS); };
for (const t of ['pointerdown', 'pointermove', 'wheel', 'touchstart']) window.addEventListener(t, hintActivity, { capture: true, passive: true });
window.addEventListener('keydown', () => { if (!keyboardSeen) { keyboardSeen = true; putHintKeyboard(); } hintActivity(); }, { capture: true });
finePointer?.addEventListener?.('change', putHintKeyboard); putHintKeyboard(); hintActivity();

let scene;
try {
  scene = new Scene3D({
    canvas: $('gl'), labels: $('labels'), card: $('card'), ra, dec, radius, onHud, onEvidence: setEvidenceUi, onLayers: syncLayers, onLensSimplified: (text) => setNote(text, 'lens'),
    onScene: (nm) => { if (nm !== pageScene) { pageScene = nm; refreshWarn(); } $('btn-stars').setAttribute('aria-pressed', String(nm === 'stars')); $('btn-solar').setAttribute('aria-pressed', String(nm === 'solar')); },
    onLost: (lost) => (lost ? showStatus('The graphics context was lost. The browser should restore it on its own.') : hideStatus()),
  });
} catch (e) {
  showStatus(`The 3D view needs WebGL2. This browser could not start it: ${e.message} Try a current Chrome, Edge, Firefox or Safari.`, { error: true });
  $('gl').hidden = true; for (const id of ['btn-stars', 'btn-solar', 'btn-reset', 'btn-evidence', 'btn-layers']) $(id).disabled = true;
  notifyParentReady(false, true);
}

const requerier = new Requerier({
  cone: { ra, dec, radius }, now: () => performance.now(), fetchObjects: (params, signal) => getObjects({ ...params, kinds: SMALL_KINDS_PARAM, keep }, signal),
  onIngest: (payload) => { const r = scene.setObjects(payload, { requery: true, merge: true }); refreshCredits(mergeSources(creditSources, payload.sources)); if (r.ok) setNote(scene.store.errorNotes().map((n) => `${kindsPhrase(n.kinds)} are missing: ${n.error}`).join(' '), 'objects'); refreshWarn(); },
});
if (scene) {
  const timeBar = new TimeBar({
    root: $('timebar'), clock: scene.clock,
    statusHost: $('credits-status-host'),
    legendHost: $('credits-legend-host'),
    onStatusChange: (text) => { $('credits-motion-block').hidden = !text; },
  });
  scene.clock.on('settle', ({ jd }) => requerier.onSettle(jd - MJD0));
  setInterval(() => { requerier.tick(); const c = scene.clock; timeBar.setStatus(statusSegments({ summary: scene.motionText(), clock: c, epoch: scene.gaiaEpoch, motion: scene.starMotion, requery: requeryStatus({ state: requerier.state, mjd: c.mjd, playing: c.playing, rate: c.rate, now: performance.now() }) })); }, 250);

  const touchRoot = $('touch-nav');
  if (touchRoot) {
    const joystick = new TouchJoystick({ root: touchRoot, onChange: (v) => scene.setMoveInput(v) });
    const coarsePointer = window.matchMedia?.('(pointer: coarse)') || null;
    const noHover = window.matchMedia?.('(hover: none)') || null;
    const forceJoy = q.get('joystick') === '1';
    let touchSeen = false;
    const syncJoystick = () => joystick.setVisible(shouldShowJoystick({ coarse: !!coarsePointer?.matches, noHover: !!noHover?.matches, touchSeen, locked: document.pointerLockElement === $('gl') || !!scene.locked, force: forceJoy }));
    coarsePointer?.addEventListener?.('change', syncJoystick);
    noHover?.addEventListener?.('change', syncJoystick);
    document.addEventListener('pointerlockchange', syncJoystick);
    window.addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch' && !touchSeen) { touchSeen = true; syncJoystick(); } }, { capture: true, passive: true });
    syncJoystick();
  }
}

function refreshStatus() {
  const sec = Math.round((performance.now() - t0) / 1000);
  const what = [gaiaState === 'loading' ? 'the Gaia stars' : '', localObjectsState === 'loading' ? 'the solar system' : smallObjectsState === 'loading' ? 'small bodies' : ''].filter(Boolean).join(' and ');
  const text = what
    ? (selState === 'pending' && name
      ? `Finding ${name} · loading ${what} · ${sec} s.${gaiaState === 'loading' ? ' A cold cache can take 30 to 90 s.' : ''}`
      : `Loading ${what} for this patch · ${sec} s.${gaiaState === 'loading' ? ' A cold cache can take 30 to 90 s.' : ''}`)
    : '';
  if (text) showStatus(text); else if (gaiaState === 'error') showStatus(`Could not load the Gaia stars for this patch: ${gaiaError}`, { error: true, retry: true }); else hideStatus();
  if (!text && timer) { clearInterval(timer); timer = 0; }
}
const refreshWarn = () => { const parts = [...(pageScene === 'stars' ? gaiaWarn : []), ...(scene ? capNotes(scene.store.kindStatus) : [])], w = $('warn'); w.textContent = parts.join(' '); w.hidden = !parts.length; };
const showTargetPill = () => { const p = $('target-pill'); if (!p) return; $('target-go').textContent = `Go to ${name || 'searched object'}`; p.hidden = false; };
const hideTargetPill = () => { const p = $('target-pill'); if (p) p.hidden = true; };
async function loadContext() {
  try { const r = await fetch('data/rewind-stars.json'); if (!r.ok) throw new Error(`HTTP ${r.status}`); scene.setContext(contextStars(await r.json())); }
  catch (e) { setNote(`The bright stars around the patch did not load (${e.message}).`); }
  finally { trySelect(); }
}
async function loadStars(gen = loadGen, signal = loadAc?.signal) {
  gaiaState = 'loading';
  try {
    const p = await getScene3D({ ra, dec, radius }, signal);
    if (gen !== loadGen || signal?.aborted) return;
    if (p.stars) {
      scene.setGaia(p.stars); refreshCredits();
      const shown = Array.isArray(p.stars.rows) ? p.stars.rows.length : 0;
      gaiaWarn = [p.stars.truncated ? `Showing the ${shown.toLocaleString('en-US')} brightest Gaia stars in the cone; fainter ones are left out.` : '', p.stars.incomplete ? 'Part of the cone failed to load, so some areas have no Gaia stars.' : ''].filter(Boolean);
      refreshWarn();
    }
    gaiaState = 'ok';
  } catch (e) {
    if (gen !== loadGen || signal?.aborted || e?.name === 'AbortError') return;
    gaiaState = 'error'; gaiaError = String(e.message || e).replace(/<[^>]*>?/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240); scene.endIntro();
  }
  finally {
    if (gen !== loadGen || signal?.aborted) return;
    trySelect();
    if (selState === 'none') scene.reveal();
    if (scene.introWaiting) scene.endIntro();
    refreshStatus();
  }
}
function applyObjectWave(p, { isSmall, retarget = false }) {
  const merge = retarget || objectsIngested, r = scene.setObjects(p, { merge, retarget });
  if (r.ok) objectsIngested = true;
  refreshCredits(merge ? mergeSources(creditSources, p.sources) : p.sources);
  if (!r.ok) { setNote(r.error, isSmall ? 'small' : 'objects'); return false; }
  if (isSmall) requerier.seed(p);
  setNote(scene.store.errorNotes().map((n) => `${kindsPhrase(n.kinds)} are missing: ${n.error}`).join(' '), 'objects');
  return true;
}
async function loadLocalObjects(gen = loadGen, signal = loadAc?.signal, retarget = false) {
  localObjectsState = 'loading';
  try {
    const p = await getObjects({ ra, dec, radius, mjd, kinds: LOCAL_KINDS_PARAM, keep }, signal);
    if (gen !== loadGen || signal?.aborted) return;
    localObjectsState = applyObjectWave(p, { isSmall: false, retarget }) ? 'ok' : 'error';
  } catch (e) {
    if (gen !== loadGen || signal?.aborted || e?.name === 'AbortError') return;
    localObjectsState = 'error'; setNote(`The solar system did not load (${e.message || e}).`, 'objects');
  }
  finally {
    if (gen !== loadGen || signal?.aborted) return;
    $('btn-solar').disabled = !scene.hasSolar; buildLayers(); refreshWarn(); trySelect(); refreshStatus();
  }
}
async function loadSmallObjects(gen = loadGen, signal = loadAc?.signal, retarget = false) {
  smallObjectsState = 'loading';
  try {
    const p = await getObjects({ ra, dec, radius, mjd, kinds: SMALL_KINDS_PARAM, keep }, signal);
    if (gen !== loadGen || signal?.aborted) return;
    smallObjectsState = applyObjectWave(p, { isSmall: true, retarget }) ? 'ok' : 'error';
  } catch (e) {
    if (gen !== loadGen || signal?.aborted || e?.name === 'AbortError') return;
    smallObjectsState = 'error'; setNote(`Small bodies did not load (${e.message || e}).`, 'small');
  }
  finally {
    if (gen !== loadGen || signal?.aborted) return;
    buildLayers(); refreshWarn(); trySelect(); refreshStatus();
  }
}
/**
 * The searched object (section 24.5): selected and flown to as soon as a load brings it (bright stars, local objects, small bodies, or Gaia stars),
 * unless the user already took control (in which case a non-intrusive Go button appears once it loads). When every load is over and it never came,
 * a note says so: the view is still centred on it.
 */
function trySelect() {
  if ((selState !== 'pending' && selState !== 'deferred') || !scene) return;
  const waitSolar = localObjectsState === 'loading';
  if (scene.userMoved) {
    selState = 'deferred';
    if (scene.hasTarget(selIds, { waitSolar })) { showTargetPill(); selState = 'offered'; return; }
    if (gaiaState === 'loading' || objectsBusy()) return;
    selState = 'missed';
    setNote(`${name || 'The object you searched for'} is at the centre of the view, but it is not one of the objects drawn here.`, 'target');
    return;
  }
  if (scene.selectTarget(selIds, { go: true, waitSolar, flyThrough: inPlaceFly })) { hideTargetPill(); selState = 'done'; return; }
  if (gaiaState === 'loading' || objectsBusy()) return;
  selState = 'missed';
  if (inPlaceFly) scene.lookAtRadec(ra, dec);
  setNote(`${name || 'The object you searched for'} is at the centre of the view, but it is not one of the objects drawn here.`, 'target');
}
function loadScene({ retarget = false } = {}) {
  if (retarget) {
    loadAc?.abort();
    loadAc = new AbortController();
    loadGen++;
    gaiaState = 'loading'; localObjectsState = 'loading'; smallObjectsState = 'loading';
    gaiaError = ''; gaiaWarn = [];
    setNote('', 'objects'); setNote('', 'small');
  } else if (!loadAc) {
    loadAc = new AbortController();
  }
  const gen = loadGen, signal = loadAc.signal;
  const ws = retarget || gaiaState !== 'ok', wl = retarget || localObjectsState !== 'ok', wm = retarget || smallObjectsState !== 'ok';
  t0 = performance.now();
  if (ws) gaiaState = 'loading'; if (wl) localObjectsState = 'loading'; if (wm) smallObjectsState = 'loading';
  refreshStatus();
  if (!timer) timer = setInterval(refreshStatus, 1000);
  const sp = ws ? loadStars(gen, signal) : Promise.resolve();
  const lp = wl ? loadLocalObjects(gen, signal, retarget) : Promise.resolve();
  const mp = wm ? loadSmallObjects(gen, signal, retarget) : Promise.resolve();
  return { stars: sp, local: lp, small: mp };
}

const searchPanel = $('search-panel'), searchBtn = $('btn-search'), searchIn = $('s3-q'), searchList = $('s3-q-list'), searchMsg = $('s3-q-msg'), searchClear = $('s3-q-clear');
const panel = $('layers'), layersBtn = $('btn-layers');
const watchPanel = $('watch-panel'), watchBtn = $('btn-watch');
const creditsPanel = $('credits-panel'), creditsBtn = $('btn-credits'), creditsLabel = $('btn-credits-label');
const cinemaBtn = $('btn-cinema'), cinemaLabel = $('btn-cinema-label'), sceneRoot = $('scene3d'), helpBtn = $('btn-help');
const PANELS = {
  search: { panel: searchPanel, btn: searchBtn },
  layers: { panel, btn: layersBtn },
  watch: { panel: watchPanel, btn: watchBtn },
  credits: { panel: creditsPanel, btn: creditsBtn },
};
let openPanel = null;
function setOpenPanel(panelName) {
  const next = panelName && PANELS[panelName] ? panelName : null;
  openPanel = next;
  for (const [k, { panel: p, btn: b }] of Object.entries(PANELS)) {
    const isOpen = k === next;
    p.hidden = !isOpen;
    b.setAttribute('aria-expanded', String(isOpen));
  }
  creditsLabel.textContent = next === 'credits' ? 'Hide credits' : 'Show credits';
  if (next === 'search') {
    if (document.pointerLockElement) document.exitPointerLock?.();
    renderSearchList(); requestAnimationFrame(() => { searchIn.focus(); searchIn.select(); });
  }
}
const togglePanel = (panelName) => setOpenPanel(openPanel === panelName ? null : panelName);
const closePanel = (panelName, restoreFocus = false) => {
  if (openPanel !== panelName) return;
  const { panel: p, btn: b } = PANELS[panelName];
  const hadFocus = p.contains(document.activeElement);
  setOpenPanel(null);
  if (restoreFocus && hadFocus) b.focus({ preventScroll: true });
};

// ---- In-3D object search (reuses SearchController; flies continuously through 3D space without page reload) ----
const s3Search = new SearchController({
  fetchLocal: searchLocal, fetchRemote: searchRemote,
  onChange: () => { if (openPanel === 'search') renderSearchList(); },
});
let placingAc = null;
const mkRow = (title, sub, { first = false, onClick }) => {
  const li = document.createElement('li'), b = Object.assign(document.createElement('button'), { type: 'button', className: first ? 'q-first' : '' });
  b.append(Object.assign(document.createElement('span'), { className: 'q-name', textContent: title }));
  if (sub) b.append(Object.assign(document.createElement('span'), { className: 'q-sub', textContent: sub }));
  b.addEventListener('click', onClick); li.append(b); return li;
};
function renderSearchList() {
  const raw = searchIn.value.trim(), st = s3Search.state, kids = [];
  searchClear.hidden = !searchIn.value;
  if (!raw) {
    kids.push(Object.assign(document.createElement('li'), { className: 'q-head', textContent: 'Quick destinations' }));
    for (const label of QUICK_DESTS) kids.push(mkRow(label, '', { onClick: () => pickQuickDest(label) }));
  } else {
    const rows = st.q === raw ? st.rows : [];
    if (rows.length) kids.push(Object.assign(document.createElement('li'), { className: 'q-head', textContent: 'Objects' }));
    rows.forEach((r, i) => kids.push(mkRow(r.name, resultSub(r), { first: i === 0, onClick: () => pickSearchResult(r) })));
    const waiting = st.q !== raw || st.localBusy || st.remote === 'waiting' || st.remote === 'loading';
    const note = waiting ? (st.remote === 'loading' ? 'Searching SIMBAD and the minor-planet lists…' : 'Searching…')
      : st.remote === 'error' ? `Online search failed: ${st.error}.`
      : !rows.length ? `Nothing found for “${raw}”. Try another spelling.`
      : st.error ? `Some results may be missing: ${st.error}.` : '';
    if (note) kids.push(Object.assign(document.createElement('li'), { className: 'q-note', textContent: note }));
  }
  searchList.replaceChildren(...kids);
  searchList.hidden = !kids.length;
  searchIn.setAttribute('aria-expanded', String(!searchList.hidden));
}
async function pickQuickDest(label) {
  searchMsg.textContent = `Finding ${label}…`;
  try {
    const j = await searchLocal(label);
    const hit = (j?.results || [])[0];
    if (hit) { searchMsg.textContent = ''; return pickSearchResult(hit); }
    searchMsg.textContent = `Couldn’t find ${label}.`;
  } catch (e) { searchMsg.textContent = `Couldn’t look up ${label} (${e.message || e}).`; }
}
async function pickSearchResult(r) {
  if (!scene) return;
  searchMsg.textContent = '';
  let t = r;
  if (!(Number.isFinite(t.ra) && Number.isFinite(t.dec))) {
    if (!r.resolve) { searchMsg.textContent = `Couldn’t tell where ${r.name} is.`; return; }
    if (placingAc) placingAc.abort();
    const ac = placingAc = new AbortController();
    searchMsg.textContent = `Finding where ${r.name} is now…`;
    try { t = { ...r, ...(await searchPlace(r.resolve, ac.signal)), name: r.name }; }
    catch (e) { if (ac.signal.aborted) return; searchMsg.textContent = `Couldn’t find where ${r.name} is now (${e.status === 404 ? 'not in the minor-planet lists' : e.message}).`; return; }
    finally { if (placingAc === ac) placingAc = null; }
    searchMsg.textContent = '';
  }
  setOpenPanel(null);
  searchIn.value = ''; s3Search.clear(); searchClear.hidden = true;
  const p = atRefEpoch(t.ra, t.dec, t.pmra, t.pmdec, t.epoch || 2000);
  const nextRa = ((p.ra % 360) + 360) % 360, nextDec = Math.max(-90, Math.min(90, p.dec));
  const nextSel = selectParams(t);
  const isSolarBody = nextSel.some((id) => id.startsWith('ss:'));
  const sepDeg = separation(ra, dec, nextRa, nextDec);
  const alreadyLoaded = nextSel.length > 0 && scene.hasTarget(nextSel, { waitSolar: localObjectsState === 'loading' });

  hideTargetPill(); setNote('', 'target');
  name = (t.name || '').trim().slice(0, 80);
  plx = name && t.plx > 0 ? t.plx : null;
  selIds = nextSel; keep = selIds.length ? selIds.join(',') : undefined;
  inPlaceFly = true;
  scene.resetUserMoved();

  if (alreadyLoaded) {
    // Target is already in memory: fly straight through 3D space immediately with zero wait!
    scene.selectTarget(selIds, { go: true, waitSolar: localObjectsState === 'loading', force: true, flyThrough: true });
    selState = 'done';
    if (!isSolarBody && sepDeg > radius * 0.6) {
      ra = nextRa; dec = nextDec;
      scene.retargetCone(ra, dec, radius);
      requerier.cone = { ra, dec, radius }; requerier.abort(); requerier.state.payloadMjd = requerier.state.payloadDay = null;
      syncTargetUi({ pushUrl: true });
      loadScene({ retarget: true });
    } else {
      syncTargetUi({ pushUrl: true });
    }
    return;
  }

  // Target is outside the current cone (or not yet loaded): retarget cone in-place, turn toward it, and load without reloading the page.
  ra = nextRa; dec = nextDec;
  scene.retargetCone(ra, dec, radius);
  requerier.cone = { ra, dec, radius }; requerier.abort(); requerier.state.payloadMjd = requerier.state.payloadDay = null;
  syncTargetUi({ pushUrl: true });
  scene.lookAtRadec(ra, dec);
  if (selIds.length) {
    selState = 'pending';
    loadScene({ retarget: true });
  } else {
    selState = 'missed';
    setNote(`${name || 'The object you searched for'} is at the centre of the view, but it is not one of the objects drawn here.`, 'target');
    loadScene({ retarget: true });
  }
}
async function submitSearch() {
  const raw = searchIn.value.trim();
  if (!raw) return;
  const st = s3Search.state;
  if (st.q === raw && st.rows.length) { pickSearchResult(st.rows[0]); return; }
  searchMsg.textContent = `Searching for “${raw}”…`;
  try {
    const loc = await searchLocal(raw);
    if (loc?.results?.length) { searchMsg.textContent = ''; return pickSearchResult(loc.results[0]); }
    const r = await resolve(raw);
    searchMsg.textContent = '';
    return pickSearchResult({ name: r.name || raw, ra: r.ra, dec: r.dec, pmra: r.pmra, pmdec: r.pmdec, epoch: r.epoch, plx: r.plx, select: [] });
  } catch (_) {
    searchMsg.textContent = `Couldn’t find “${raw}”. Check the spelling or pick from the list.`;
  }
}
searchIn.addEventListener('input', () => { searchMsg.textContent = ''; s3Search.setQuery(searchIn.value); renderSearchList(); });
searchClear.addEventListener('click', () => { searchIn.value = ''; searchMsg.textContent = ''; s3Search.clear(); renderSearchList(); searchIn.focus(); });
$('s3-search-form').addEventListener('submit', (e) => { e.preventDefault(); submitSearch(); });
searchPanel.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
  const list = [...searchList.querySelectorAll('button')]; if (!list.length) return;
  const i = list.indexOf(document.activeElement);
  e.preventDefault(); e.stopPropagation();
  const next = i < 0 ? (e.key === 'ArrowUp' ? list.length - 1 : 0) : i + (e.key === 'ArrowUp' ? -1 : 1);
  if (next < 0 || next >= list.length) searchIn.focus(); else list[next].focus();
});
const setCinema = (on) => {
  const active = !!on;
  sceneRoot.classList.toggle('cinema-on', active);
  cinemaBtn.setAttribute('aria-pressed', String(active));
  cinemaLabel.textContent = active ? 'Exit cinema' : 'Cinema';
};
const layerError = (l) => { const ks = kindList().filter((k) => k.layer === l.id), st = scene.store.kindStatus || {}; return ks.length && ks.every((k) => st[k.kind]?.status === 'error') ? ks.map((k) => st[k.kind].error).find(Boolean) || 'did not load' : null; };
function applyLayerState(b, l, map) {
  b.setAttribute('aria-pressed', String(!!map[l.id]));
  const par = l.parent ? layerList().find((x) => x.id === l.parent) : null, err = layerError(l), parentOff = !!par && (!map[par.id] || !!layerError(par));
  b.disabled = !!err || parentOff; b.title = err || (parentOff ? `Turn on ${par.label} first` : '');
}
function buildLayers() {
  if (!scene) return;
  const host = $('layers-body'); host.textContent = '';
  for (const [gid, label] of LAYER_GROUPS) {
    const list = layerList().filter((l) => l.group === gid); if (!list.length) continue;
    const h = Object.assign(document.createElement('h3'), { className: 'layers-label', textContent: label, id: `layers-${gid}` });
    const chips = Object.assign(document.createElement('div'), { className: 'chips layers' }); chips.setAttribute('role', 'group'); chips.setAttribute('aria-labelledby', h.id);
    const pill = (l) => { const b = Object.assign(document.createElement('button'), { type: 'button', className: l.parent ? 'pill sub' : 'pill', textContent: l.label }); b.dataset.layer = l.id; applyLayerState(b, l, scene.layers); b.addEventListener('click', () => scene.setLayer(l.id, !scene.layers[l.id])); return b; };
    const brk = () => Object.assign(document.createElement('div'), { className: 'layer-break' });
    for (const l of list.filter((x) => !x.parent)) { chips.append(pill(l)); const subs = list.filter((x) => x.parent === l.id); if (subs.length) chips.append(brk(), ...subs.map(pill), brk()); }
    host.append(h, chips);
  }
}
function syncLayers(map) { const defs = new Map(layerList().map((l) => [l.id, l])); panel.querySelectorAll('[data-layer]').forEach((b) => applyLayerState(b, defs.get(b.dataset.layer), map)); }

const hud = $('hud'), help = $('help'), veil = $('veil');
const setHelpOpen = (open) => { help.hidden = !open; helpBtn.setAttribute('aria-expanded', String(!!open)); };
try { hud.open = localStorage.getItem(HUD_KEY) === '1'; } catch (_) {}
hud.addEventListener('toggle', () => { try { localStorage.setItem(HUD_KEY, hud.open ? '1' : '0'); } catch (_) {} });
let seen = false; try { seen = localStorage.getItem(HELP_KEY) === '1'; } catch (_) {}
const entering = !embedded && document.documentElement.classList.contains('entering'); setHelpOpen(!(seen || embedded || !!(entering && enter && scene)));

for (const [id, fn] of [
  ['btn-stars', () => scene?.setScene('stars')], ['btn-solar', () => scene?.setScene('solar')], ['btn-evidence', () => scene?.toggleEvidence()], ['btn-reset', () => scene?.resetView()],
  ['status-retry', () => loadScene()], ['btn-search', () => togglePanel('search')], ['search-close', () => closePanel('search', true)],
  ['btn-layers', () => togglePanel('layers')], ['layers-close', () => closePanel('layers', true)],
  ['btn-watch', () => togglePanel('watch')], ['watch-close', () => closePanel('watch', true)], ['watch-cancel', () => closePanel('watch', true)],
  ['btn-credits', () => togglePanel('credits')], ['credits-close', () => closePanel('credits', true)],
  ['btn-cinema', () => setCinema(!sceneRoot.classList.contains('cinema-on'))],
  ['btn-help', () => { const open = help.hidden; if (open) setOpenPanel(null); setHelpOpen(open); }],
  ['help-start', () => { setHelpOpen(false); seen = true; try { localStorage.setItem(HELP_KEY, '1'); } catch (_) {} }],
  ['target-go', () => { hideTargetPill(); selState = 'done'; scene?.selectTarget(selIds, { go: true, waitSolar: localObjectsState === 'loading', force: true, flyThrough: inPlaceFly }); }],
  ['target-dismiss', () => { hideTargetPill(); selState = 'done'; }],
]) $(id).addEventListener('click', fn);

document.addEventListener('pointerlockchange', () => { if (document.pointerLockElement === $('gl')) setOpenPanel(null); });
document.addEventListener('pointerdown', (e) => {
  if (!openPanel) return;
  const { panel: p, btn: b } = PANELS[openPanel];
  if (!p.contains(e.target) && !b.contains(e.target)) setOpenPanel(null);
});

window.addEventListener('keydown', (e) => {
  if (e.code === 'Escape') {
    if (openPanel) { closePanel(openPanel, true); return; }
    if (!help.hidden) { setHelpOpen(false); return; }
  }
  if (e.ctrlKey || e.altKey || e.metaKey || isEditable(e.target)) return;
  if (e.key === '?') { const open = help.hidden; if (open) setOpenPanel(null); setHelpOpen(open); return; }
  if (e.code === 'KeyI' && !e.repeat) { hud.open = !hud.open; return; }
  if (!scene) return;
  if (e.key === '/' && !e.repeat) { e.preventDefault(); setOpenPanel('search'); return; }
  if (e.code === 'KeyL' && !e.repeat) togglePanel('layers');
});

async function handOff(href, kind = 'back') {
  if (leaving) return; leaving = true;
  if (embedded) {
    if (document.pointerLockElement) try { document.exitPointerLock?.(); } catch (_) {}
    if (kind === 'patch') {
      postToParent({ type: MSG_PATCH, ra, dec, name, plx, width, band });
    } else {
      postToParent({ type: MSG_BACK, ra, dec });
    }
    return;
  }
  if (!scene || reduceMotion()) { location.href = href; return; }
  await scene.flatten(LEAVE_FOV); veil.classList.remove('lift', 'quick'); veil.classList.add('out'); setTimeout(() => { location.href = href; }, 350);
}
$('btn-back').addEventListener('click', (e) => { if (e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) { e.preventDefault(); handOff(e.currentTarget.href, 'back'); } });
$('btn-frames').addEventListener('click', (e) => { if (e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) { e.preventDefault(); handOff(e.currentTarget.href, 'patch'); } });
window.addEventListener('pageshow', (e) => { if (!e.persisted || !leaving) return; leaving = false; scene?.endFlatten(); veil.classList.remove('out'); veil.classList.add('lift', 'quick'); });

const snapEl = $('enter-snap');
if (entering && scene && snap) { snapEl.src = snap.img; if (snap.blur > 0) snapEl.style.filter = `blur(${+snap.blur}px)`; snapEl.hidden = false; } else snapEl.remove();
if (entering) Promise.race([snapEl.isConnected && snapEl.decode ? snapEl.decode().catch(() => {}) : Promise.resolve(), new Promise((r) => setTimeout(r, 600))]).then(() => requestAnimationFrame(() => requestAnimationFrame(() => veil.classList.add('lift', 'quick'))));

if (scene) {
  window.__scene3d = scene;
  if (enter && entering) {
    scene.intro(enter); if (snapEl.isConnected) scene.showSnap(snapEl, enter);
    setTimeout(() => { if (scene.introWaiting) scene.endIntro(); }, INTRO_WAIT_MS);
    const helpLater = () => { if (scene.introActive || scene.ap || selState === 'pending') setTimeout(helpLater, 250); else if (!seen) setHelpOpen(true); };
    setTimeout(helpLater, INTRO_WAIT_MS);
  }
  scene.start(); buildLayers();
  const ctxP = loadContext();
  const { stars: starsP } = loadScene();
  if (embedded) {
    const delay = (ms) => new Promise((r) => setTimeout(r, ms));
    Promise.all([
      Promise.race([ctxP, delay(600)]),
      Promise.race([starsP, delay(350)]),
    ]).then(() => requestAnimationFrame(() => requestAnimationFrame(() => {
      notifyParentReady(gaiaState === 'ok', false);
      if (!seen) setTimeout(() => { if (!seen && !scene.userMoved && !scene.ap) setHelpOpen(true); }, 700);
    })));
  }
}
