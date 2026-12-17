// Page controller for scene3d.html: reads the patch from the URL, loads the bright context stars (a static file) and
// the Gaia stars for the patch (/api/scene3d) and its objects (/api/objects: planets, the Moon, small bodies), which load
// side by side and fail separately, and wires the HUD and the layers panel to the Scene3D renderer.
// This is the first view of a spot picked on the sphere; its SPHEREx frames load only from "Watch this patch change".
import { getScene3D, getObjects, getCoverage } from '../api.js';
import { clockText } from './skyclock.js';
import { TimeBar, statusSegments } from './timebar.js';
import { Requerier, requeryStatus } from './scene3d-requery.js';
import { Scene3D, fmtNum } from './scene3d.js';
import { contextStars } from './scene3d-math.js';
import { layers as layerList, kinds as kindList, kindSpec, beyondKinds, imageCreditItem } from './scene3d-registry.js';
import { kindsPhrase, countPhrase, capNotes, creditItems, datasetCounts, starCreditItem } from './scene3d-objects.js';
import { fmtDistPc, fmtSpeedPc } from './scene3d-format.js';
import { fmtRA, fmtDec, fmtDeg, separation } from './util.js';

const $ = (id) => document.getElementById(id);
const DEFAULT = { ra: 83.82, dec: -5.39, radius: 3 };
const HELP_KEY = 'scene3d-help-seen';

// ---------------------------------------------------------------- URL
const q = new URLSearchParams(location.search);
const num = (k) => { const v = q.get(k); return v === null || v.trim() === '' ? NaN : Number(v); };
const ra = Number.isFinite(num('ra')) ? ((num('ra') % 360) + 360) % 360 : DEFAULT.ra;
const dec = Number.isFinite(num('dec')) && Math.abs(num('dec')) <= 90 ? num('dec') : DEFAULT.dec;
const radius = Number.isFinite(num('radius')) && num('radius') > 0 ? Math.min(5, Math.max(0.1, num('radius'))) : DEFAULT.radius;
const mjd = Number.isFinite(num('mjd')) ? num('mjd') : undefined;
// carried through from the main page, for the frames it opens: patch width, band, and a target found by name
const width = Number.isFinite(num('width')) && num('width') > 0 && num('width') <= 3.5 ? num('width') : null;
const band = Number.isInteger(num('band')) && num('band') >= 1 && num('band') <= 6 ? num('band') : null;
const name = (q.get('name') || '').trim().slice(0, 80);
const plx = name && num('plx') > 0 ? num('plx') : null;
// a searched object (section 23.5): the ids to select, in order of preference; the objects request keeps them past its per-kind limit
const selIds = q.getAll('sel').map((s) => s.trim()).filter((s) => s && s.length <= 120).slice(0, 8);
const keep = selIds.length ? selIds.join(',') : undefined;
// the field (degrees across the longer side) of the flat picture this page was opened from: the sphere or the frames
const enter = num('enter') > 0 && num('enter') <= 60 ? num('enter') : null;
const reduceMotion = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
// a reload or a shared link opens the page as usual, without the hand-off
if (q.has('enter')) { q.delete('enter'); try { history.replaceState(null, '', `${location.pathname}?${q}`); } catch (_) { /* sandboxed */ } }
// LEAVE_FOV: the field the camera narrows to before handing over, the sphere's closest zoom (MIN_FOV in app.js), where
// the sky and the frames open. INTRO_WAIT_MS: how long the opening picture waits for the Gaia stars before widening to
// the normal view (a cold cache takes much longer; the camera then glides into the patch when they come).
const LEAVE_FOV = 4, INTRO_WAIT_MS = 1500;
// The sky page's picture of the view it handed over from (app.js enter3D), read once: the page opens on it.
const SNAP_KEY = 'scene3d-enter-snap', SNAP_MAX_AGE_MS = 30000;
let snap = null;
if (enter) {
  try { snap = JSON.parse(sessionStorage.getItem(SNAP_KEY) || 'null'); sessionStorage.removeItem(SNAP_KEY); } catch (_) { snap = null; }
  if (!snap || typeof snap.img !== 'string' || !snap.img.startsWith('data:image/') || Math.abs(snap.fov - enter) > 1e-3
    || !(Date.now() - snap.t < SNAP_MAX_AGE_MS)) snap = null;
}

// ---------------------------------------------------------------- static text
$('coords').textContent = `${name ? name + ' · ' : ''}RA ${fmtRA(ra)} · Dec ${fmtDec(dec)}`;
$('cone-r').textContent = fmtNum(radius, 3);
function mainUrl(extra) {
  const p = new URLSearchParams(extra);
  p.set('from', '3d');
  if (width !== null) p.set('width', String(width));
  if (band !== null) p.set('band', String(band));
  return `./?${p}`;
}
// ?ra&dec opens the patch and starts loading its frames; ?look only turns the sphere to the spot
$('btn-frames').href = mainUrl({ ra: fmtDeg(ra), dec: fmtDeg(dec), ...(name ? { name } : {}), ...(plx ? { plx: String(plx) } : {}) });
$('btn-back').href = mainUrl({ look: `${fmtDeg(ra)},${fmtDeg(dec)}` });

// Whether the frame list for this spot is already cached, so the frames button can say how long it will take.
// Matches the main page's frame query, which is made at the patch centre.
getCoverage().then((j) => {
  const f = (j.fields || []).find((c) => Number.isFinite(c.ra) && Number.isFinite(c.dec) && separation(c.ra, c.dec, ra, dec) < 0.01);
  $('frames-note').textContent = f ? `${f.n_frames.toLocaleString('en-US')} frames · opened before` : 'Not opened before · the first load can take minutes';
}).catch(() => { /* no note: the button still works */ });
document.title = 'Inside the patch · 3D fly-through';

// ---------------------------------------------------------------- status banner
let pageScene = 'stars';        // the scene the HUD last reported: the Gaia sentences of #warn belong to the Stars scene
let gaiaState = 'loading';      // loading | ok | error
let objectsState = 'loading';   // loading | ok | error
function showStatus(text, { error = false, retry = false } = {}) {
  const box = $('status');
  box.hidden = false;
  box.classList.toggle('error', error);
  $('status-text').textContent = text;
  $('status-retry').hidden = !retry;
}
const hideStatus = () => { $('status').hidden = true; };

// ---------------------------------------------------------------- HUD
function onHud(h) {
  const stars = h.scene === 'stars';
  if (h.scene !== pageScene) { pageScene = h.scene; refreshWarn(); }
  document.querySelectorAll('[data-only]').forEach((el) => { el.hidden = el.dataset.only !== h.scene; });
  // distances and speeds by value, not by frame (fmtDistPc / fmtSpeedPc: AU, pc, kpc or Mpc), so nothing jumps when the camera switches level (section 18.5.2)
  $('hud-where').textContent = h.frame === 'system'
    ? `Near ${h.hostName} · ${fmtNum(h.surfaceAu)} AU from its surface`
    : `${h.frame === 'cosmos' ? 'Intergalactic' : 'Interstellar'} · ${fmtDistPc(h.dist).split(' · ')[0]} from the Sun`;
  $('hud-dist').textContent = fmtDistPc(h.dist);
  if (scene) { const ct = clockText(scene.clock); $('hud-date').textContent = `${ct.date} ${ct.time}${scene.clock.playing ? ' · ' + ct.rate : ''}`; }   // the sky clock (section 20.3), not the payload's date
  // speedMode (hudSpeed, section 19.3.6): 'turning' while an autopilot trip turns (the camera is not moving yet), 'rest' below the noise floor, else the speed
  const speedText = h.speedMode === 'turning' ? 'turning' : h.speedMode === 'rest' ? `0 · cruise ${fmtSpeedPc(h.cruisePc).split(' · ')[0]}` : fmtSpeedPc(h.speedPc);
  $('hud-speed').textContent = `${speedText}${h.flying ? ' · autopilot' : ''}`;
  watchImages();
  if (!!h.mwGlow !== mwGlowShown) { mwGlowShown = !!h.mwGlow; refreshCredits(); }   // the Milky Way glow's credit follows its visibility
  $('hud-mode').textContent = h.auto ? `Auto · ${fmtNum(h.throttle, 2)}/s of the way · T` : 'Manual · T';
  $('hud-near').textContent = h.nearName && h.nearText ? `${h.nearName} · ${h.nearText}` : 'n/a';
  $('hud-ev').textContent = `${h.ev >= 0 ? '+' : '−'}${Math.abs(h.ev).toFixed(1)} EV`;
  const c = h.counts;
  $('hud-count').textContent = h.frame === 'system' && h.hostCount ? h.hostCount : stars ? starsCountText(h, c) : solarCountText(h.objCounts || {});
  $('hud-limit').textContent = `${h.limit.toFixed(1)} mag · [ ]`;
  $('hint').textContent = h.flying ? 'Autopilot · Esc cancels' : h.locked ? 'WASD move · mouse look · wheel throttle · T auto/manual speed · Shift boost · G autopilot to the target · Esc release' : 'Click a star to select it · click empty sky to fly · WASD move · wheel throttle · T auto/manual speed · Shift boost · G autopilot';
  document.querySelectorAll('.scene-btn').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.scene === h.scene)));
  setEvidenceUi(h.evidence);
}
const plural = (n, kind) => { const s = kindSpec(kind); return s ? s.noun[n === 1 ? 0 : 1] : kind; };
const SMALL_KINDS = ['dwarf_planet', 'asteroid', 'comet'];
/** "8 planets and the Moon · 23 small bodies" (or "2,000 brightest small bodies (more in this cone)"), from the store's counts and the registry nouns. */
function solarCountText(c) {
  if (objectsState === 'loading') return 'Solar system loading…';
  const planets = c.planet || 0, moons = c.moon || 0, status = scene ? scene.store.kindStatus : {};
  const small = countPhrase(SMALL_KINDS, c, status) || '0 small bodies';
  const first = [planets ? `${planets} ${plural(planets, 'planet')}` : '', moons === 1 ? 'the Moon' : moons > 1 ? `${moons} ${plural(moons, 'moon')}` : ''].filter(Boolean).join(' and ');
  return [first, small].filter(Boolean).join(' · ');
}
/** The Stars scene's count line: the Gaia counts, and in the galaxy frame the exoplanets and clusters in view. */
function starsCountText(h, c) {
  const gaia = c.gaia ? `${c.gaia.toLocaleString('en-US')} Gaia stars · ${c.ctx.toLocaleString('en-US')} bright stars around`
    : gaiaState === 'error' ? `No Gaia stars · ${c.ctx.toLocaleString('en-US')} bright stars around` : 'Gaia stars loading…';
  const status = scene ? scene.store.kindStatus : {}, vis = h.visCounts || {}, direct = h.visDirect || {};
  const beyond = h.frame !== 'system' ? beyondKinds().filter((k) => vis[k] > 0).map((k) => countPhrase([k], vis, status, direct)) : [];
  return [h.starsOn === false ? '' : gaia, ...beyond].filter(Boolean).join(' · ');   // 40 kpc out the stars are not drawn: only what is (galaxies there)
}
function setEvidenceUi(on) {
  $('btn-evidence').setAttribute('aria-pressed', String(!!on));
  $('ev-chip').hidden = !on;
}
/**
 * The credits line (section 17.2): `credit · licence` for every dataset that has records in the cone and a credit (OpenNGC's CC BY-SA 4.0 for the
 * nebulae). Shown in both scenes, small; the licence name links to its page in a new tab.
 */
// The Milky Way glow (frontend/data/milkyway.webp, built from NASA SVS 4851, itself from Gaia DR2): its credit shows while the glow does (section 19.8). href is milkyway.json's `source`.
const MW_CREDIT = { dataset: 'milkyway', text: 'Milky Way glow: NASA/GSFC SVS, from Gaia DR2', shared: ['gaia'], credit: 'NASA/GSFC Scientific Visualization Studio', licenceName: null, licence: null, href: 'https://svs.gsfc.nasa.gov/4851' };
let creditSources = [], mwGlowShown = false, imagesKey = '';   // the last objects payload's sources: the Gaia star credit is added when the stars arrive, which can be after them
// The image credit (section 22.11.2): present while at least one image is drawn, with the host that answered most often. null with ?images=0 or no image.
function drawnImagesCredit() {
  const im = scene && scene.images;
  if (!im || !im.enabled) return null;
  return imageCreditItem(im.imagesDrawn().map((id) => im.imageInfo(id)).filter(Boolean));
}
// The manager has no change callback, so onHud (every frame it runs) compares the drawn ids and refreshes the credits when they change.
function watchImages() {
  const im = scene && scene.images;
  if (!im || !im.enabled) return;
  const key = im.imagesDrawn().join('|');
  if (key !== imagesKey) { imagesKey = key; refreshCredits(); }
}
function refreshCredits(sources = creditSources) {
  creditSources = sources;
  const box = $('credits');
  box.textContent = '';
  // skyScope: the galaxies and supermassive black holes of the context set count even outside the cone; the Gaia star item (section 18.12) is client-side
  const items = scene ? creditItems(sources, datasetCounts(scene.store, { skyScope: true }), [starCreditItem(scene.counts.gaia > 0), mwGlowShown ? MW_CREDIT : null, drawnImagesCredit()]) : [];
  items.forEach((it, i) => {
    if (i) box.append(' | ');
    if (Array.isArray(it.links) && it.links.length) {   // the image credit: each licence name in its text links to its terms
      let rest = it.text;
      for (const l of it.links) {
        const at = rest.indexOf(l.text);
        if (at < 0 || !/^https?:\/\//i.test(l.href)) continue;
        box.append(rest.slice(0, at));
        const a = document.createElement('a');
        a.href = l.href; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = l.text;
        box.append(a);
        rest = rest.slice(at + l.text.length);
      }
      box.append(rest); return;
    }
    if (it.href && /^https?:\/\//i.test(it.href)) {   // a client-side item whose whole text links to its source (the Milky Way glow)
      const a = document.createElement('a');
      a.href = it.href; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = it.text;
      box.append(a); return;
    }
    if (!it.licenceName || !it.licence || !/^https?:\/\//i.test(it.licence)) { box.append(it.text); return; }
    box.append(it.text.endsWith(it.licenceName) ? it.text.slice(0, -it.licenceName.length) : `${it.credit} · `);   // "Stars: Gaia DR3 · Credit: ESA/Gaia/DPAC · " keeps its lead-in
    const a = document.createElement('a');
    a.href = it.licence; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = it.licenceName;
    box.append(a);
  });
  box.hidden = !items.length;
  putDockHeight();
}
/**
 * The bottom dock (hint, credits, nav) is laid out in flow; its height goes to --dock-h so the panels that open above it (layers, the pinned
 * card and the status on a phone) clear it however many rows the nav wraps to.
 */
function putDockHeight() {
  const dock = $('bottom-dock');
  if (dock) document.documentElement.style.setProperty('--dock-h', `${Math.ceil(dock.getBoundingClientRect().height)}px`);
}
putDockHeight();
window.addEventListener('resize', putDockHeight);
if (typeof ResizeObserver === 'function' && $('bottom-dock')) new ResizeObserver(putDockHeight).observe($('bottom-dock'));   // the hint's text changes too
// ---------------------------------------------------------------- keyboard hint: keyboard devices only, and only once the user has gone idle
// A fine pointer (mouse, trackpad) stands in for a keyboard until a key is actually pressed: laptops and an iPad with a trackpad keyboard
// show it from the start, an iPad with a plain keyboard after its first key press, a touch-only phone or tablet never. It stays out of the
// way while the user is moving and fades in after HINT_IDLE_MS without input; it keeps its space in the dock so the panels above don't jump.
const HINT_IDLE_MS = 6000;
const finePointer = window.matchMedia ? window.matchMedia('(any-pointer: fine)') : null;
let keyboardSeen = false, hintTimer = 0;
const hasKeyboard = () => keyboardSeen || !!(finePointer && finePointer.matches);
function putHintKeyboard() { $('hint').classList.toggle('no-kbd', !hasKeyboard()); putDockHeight(); }
function hintActivity() {
  $('hint').classList.add('idle-off');
  clearTimeout(hintTimer);
  hintTimer = setTimeout(() => $('hint').classList.remove('idle-off'), HINT_IDLE_MS);
}
const ACTIVITY = ['pointerdown', 'pointermove', 'wheel', 'touchstart'];
ACTIVITY.forEach((t) => window.addEventListener(t, hintActivity, { capture: true, passive: true }));
window.addEventListener('keydown', () => { if (!keyboardSeen) { keyboardSeen = true; putHintKeyboard(); } hintActivity(); }, { capture: true });
if (finePointer && finePointer.addEventListener) finePointer.addEventListener('change', putHintKeyboard);
putHintKeyboard();
hintActivity();

// Notes from independent loads (the bright stars, the objects) share one line, each under its own key.
const notes = {};
function setNote(text, key = 'ctx') {
  notes[key] = text || '';
  const all = Object.values(notes).filter(Boolean).join(' ');
  const n = $('note'); n.textContent = all; n.hidden = !all;
}

// ---------------------------------------------------------------- renderer
let scene;
try {
  scene = new Scene3D({
    canvas: $('gl'), labels: $('labels'), card: $('card'), ra, dec, radius,
    onHud,
    onEvidence: setEvidenceUi,
    onLayers: syncLayers,
    onLensSimplified: (text) => setNote(text, 'lens'),   // the weak-GPU fallback of section 22.6, said once (the note key 'lens' keeps it apart from the loads' notes)
    onScene: (name) => {
      if (name !== pageScene) { pageScene = name; refreshWarn(); }
      $('btn-stars').setAttribute('aria-pressed', String(name === 'stars'));
      $('btn-solar').setAttribute('aria-pressed', String(name === 'solar'));
    },
    onLost: (lost) => {
      if (lost) showStatus('The graphics context was lost. The browser should restore it on its own.');
      else hideStatus();
    },
  });
} catch (e) {
  showStatus(`The 3D view needs WebGL2. This browser could not start it: ${e.message} Try a current Chrome, Edge, Firefox or Safari.`, { error: true });
  $('gl').hidden = true;
  $('btn-stars').disabled = true; $('btn-solar').disabled = true; $('btn-reset').disabled = true; $('btn-evidence').disabled = true; $('btn-layers').disabled = true;
}

// ---------------------------------------------------------------- time: the time bar and the re-query (sections 20.3, 20.6)
const MJD0 = 2400000.5;
/** A re-queried payload replaces the objects (selection survives by id, the store moves to the clock's date at once); a failed SkyBoT never gets here. */
const requerier = new Requerier({
  cone: { ra, dec, radius },
  now: () => performance.now(),
  fetchObjects: (params, signal) => getObjects({ ...params, keep }, signal),
  onIngest: (payload) => {
    const r = scene.setObjects(payload, { requery: true });
    refreshCredits(payload.sources);
    if (r.ok) setNote(scene.store.errorNotes().map((n) => `${kindsPhrase(n.kinds)} are missing: ${n.error}`).join(' '), 'objects');
    refreshWarn();
  },
});
let timeBar = null;
if (scene) {
  timeBar = new TimeBar({ root: $('timebar'), clock: scene.clock });
  scene.clock.on('settle', ({ jd }) => requerier.onSettle(jd - MJD0));   // paused, unchanged for 1.5 s, not held: never while playing, editing or tweening
  // the status line and the deferred re-query's timer, four times a second
  setInterval(() => {
    requerier.tick();
    const c = scene.clock;
    timeBar.setStatus(statusSegments({ summary: scene.motionText(), clock: c, epoch: scene.gaiaEpoch, motion: scene.starMotion,
      requery: requeryStatus({ state: requerier.state, mjd: c.mjd, playing: c.playing, rate: c.rate, now: performance.now() }) }));
  }, 250);
}

// ---------------------------------------------------------------- loading
async function loadContext() {
  try {
    const r = await fetch('data/rewind-stars.json');
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    scene.setContext(contextStars(await r.json()));
  } catch (e) {
    setNote(`The bright stars around the patch did not load (${e.message}).`);
  }
}
let t0 = 0, timer = 0;
function loadingText() {
  const what = [gaiaState === 'loading' ? 'the Gaia stars' : '', objectsState === 'loading' ? 'the solar system' : ''].filter(Boolean).join(' and ');
  return what ? `Loading ${what} for this patch · ${Math.round((performance.now() - t0) / 1000)} s.${gaiaState === 'loading' ? ' A cold cache can take 30 to 90 s.' : ''}` : '';
}
/** Banner: what is still loading, else the stars error (with a retry), else nothing. */
function refreshStatus() {
  const text = loadingText();
  if (text) showStatus(text);
  else if (gaiaState === 'error') showStatus(`Could not load the Gaia stars for this patch: ${gaiaError}`, { error: true, retry: true });
  else hideStatus();
  if (!text && timer) { clearInterval(timer); timer = 0; }
}
let gaiaError = '';
let gaiaWarn = [];   // the Gaia truncation sentences
/** #warn: the Gaia sentences (Stars scene only) and the cap sentences of the objects payload (both scenes). */
function refreshWarn() {
  const parts = [...(pageScene === 'stars' ? gaiaWarn : []), ...(scene ? capNotes(scene.store.kindStatus) : [])];
  const w = $('warn');
  w.textContent = parts.join(' '); w.hidden = !parts.length;
}
async function loadStars() {
  gaiaState = 'loading';
  try {
    const p = await getScene3D({ ra, dec, radius });
    if (p.stars) {
      scene.setGaia(p.stars);
      refreshCredits();   // the Gaia star credit
      scene.reveal();   // only moves the camera on an untouched arrival from the sphere or the frames
      const shown = Array.isArray(p.stars.rows) ? p.stars.rows.length : 0;
      gaiaWarn = [
        p.stars.truncated ? `Showing the ${shown.toLocaleString('en-US')} brightest Gaia stars in the cone; fainter ones are left out.` : '',
        p.stars.incomplete ? 'Part of the cone failed to load, so some areas have no Gaia stars.' : '',
      ].filter(Boolean);
      refreshWarn();
    }
    gaiaState = 'ok';
  } catch (e) {
    // never show markup from an upstream error page: keep the plain text, short
    gaiaState = 'error'; gaiaError = String(e.message || e).replace(/<[^>]*>?/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240);
    scene.endIntro();
  } finally {
    if (scene.introWaiting) scene.endIntro();   // no Gaia stars in the payload: nothing to reveal
    refreshStatus();
    trySelect();
  }
}
async function loadObjects() {
  objectsState = 'loading';
  try {
    const p = await getObjects({ ra, dec, radius, mjd, keep });
    const r = scene.setObjects(p);
    refreshCredits(p.sources);
    if (!r.ok) { objectsState = 'error'; setNote(r.error, 'objects'); }
    else {
      objectsState = 'ok';
      requerier.seed(p);                                           // the payload drawn now: its day and small bodies (section 20.6)
      setNote(scene.store.errorNotes().map((n) => `${kindsPhrase(n.kinds)} are missing: ${n.error}`).join(' '), 'objects');
    }
  } catch (e) {
    objectsState = 'error';
    setNote(`The solar system did not load (${e.message || e}).`, 'objects');
  } finally {
    $('btn-solar').disabled = !scene.hasSolar;
    buildLayers();
    refreshWarn();
    refreshStatus();
    trySelect();
  }
}
/**
 * The searched object (section 23.5): selected as soon as a load brings it (the objects for a record id, the Gaia stars for a gdr3 key). When
 * both loads are over and it never came, a note says so: the view is still centred on it.
 */
let selState = selIds.length ? 'pending' : 'none';
function trySelect() {
  if (selState !== 'pending' || !scene) return;
  if (scene.selectTarget(selIds)) { selState = 'done'; return; }
  if (gaiaState === 'loading' || objectsState === 'loading') return;
  selState = 'missed';
  setNote(`${name || 'The object you searched for'} is at the centre of the view, but it is not one of the objects drawn here.`, 'target');
}
/** Both requests run side by side and each is handled alone. A retry asks again only for what failed. */
function loadScene() {
  const wantStars = gaiaState !== 'ok', wantObjects = objectsState !== 'ok';
  t0 = performance.now();
  if (wantStars) gaiaState = 'loading';
  if (wantObjects) objectsState = 'loading';
  refreshStatus();
  if (!timer) timer = setInterval(refreshStatus, 1000);
  if (wantStars) loadStars();
  if (wantObjects) loadObjects();
}

// ---------------------------------------------------------------- layers panel
const panel = $('layers'), layersBtn = $('btn-layers');
const LAYER_GROUPS = [['sky', 'Sky'], ['solar', 'Solar system'], ['beyond', 'Beyond the Solar system']];
/** A layer whose kinds all failed to load is disabled, with the error as its title. */
function layerError(l) {
  const ks = kindList().filter((k) => k.layer === l.id);
  if (!ks.length) return null;
  const st = scene.store.kindStatus || {};
  return ks.every((k) => st[k.kind] && st[k.kind].status === 'error') ? ks.map((k) => st[k.kind].error).find(Boolean) || 'did not load' : null;
}
/** Pressed and enabled state of a layer's pill: a sub-switch (a layer with a parent) is disabled while its parent is off. */
function applyLayerState(b, l, map) {
  b.setAttribute('aria-pressed', String(!!map[l.id]));
  const par = l.parent ? layerList().find((x) => x.id === l.parent) : null;
  const err = layerError(l), parentOff = !!par && (!map[par.id] || !!layerError(par));
  b.disabled = !!err || parentOff;
  b.title = err || (parentOff ? `Turn on ${(layerList().find((x) => x.id === l.parent) || { label: l.parent }).label} first` : '');
}
function buildLayers() {
  if (!scene) return;
  const host = $('layers-body');
  host.textContent = '';
  for (const [gid, label] of LAYER_GROUPS) {
    const list = layerList().filter((l) => l.group === gid);
    if (!list.length) continue;
    const h = document.createElement('h3'); h.className = 'layers-label'; h.textContent = label; h.id = `layers-${gid}`;
    const chips = document.createElement('div'); chips.className = 'chips layers'; chips.setAttribute('role', 'group'); chips.setAttribute('aria-labelledby', h.id);
    const pill = (l) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = l.parent ? 'pill sub' : 'pill'; b.textContent = l.label; b.dataset.layer = l.id;
      applyLayerState(b, l, scene.layers);
      b.addEventListener('click', () => scene.setLayer(l.id, !scene.layers[l.id]));
      return b;
    };
    const brk = () => { const d = document.createElement('div'); d.className = 'layer-break'; return d; };
    for (const l of list.filter((x) => !x.parent)) {
      chips.append(pill(l));
      const subs = list.filter((x) => x.parent === l.id);   // sub-switches follow their parent, on a row of their own, indented
      if (subs.length) { chips.append(brk()); for (const sub of subs) chips.append(pill(sub)); chips.append(brk()); }
    }
    host.append(h, chips);
  }
}
function syncLayers(map) {
  const defs = new Map(layerList().map((l) => [l.id, l]));
  panel.querySelectorAll('[data-layer]').forEach((b) => applyLayerState(b, defs.get(b.dataset.layer), map));
}
function setLayersOpen(open) {
  panel.hidden = !open;
  layersBtn.setAttribute('aria-expanded', String(open));
}
layersBtn.addEventListener('click', () => setLayersOpen(panel.hidden));
$('layers-close').addEventListener('click', () => { setLayersOpen(false); layersBtn.focus({ preventScroll: true }); });
window.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.altKey || e.metaKey || !scene) return;
  if (e.code === 'KeyL' && !e.repeat) setLayersOpen(panel.hidden);
  else if (e.code === 'Escape' && !panel.hidden) { setLayersOpen(false); if (panel.contains(document.activeElement)) layersBtn.focus({ preventScroll: true }); }
});

// ---------------------------------------------------------------- HUD fold: closed by default, I or a click on the title toggles it
const hud = $('hud'), HUD_KEY = 'scene3d-hud-open';
try { hud.open = localStorage.getItem(HUD_KEY) === '1'; } catch (_) { /* storage blocked: start folded */ }
hud.addEventListener('toggle', () => { try { localStorage.setItem(HUD_KEY, hud.open ? '1' : '0'); } catch (_) { /* ignore */ } });
window.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.altKey || e.metaKey || e.repeat || e.code !== 'KeyI') return;
  const t = e.target;
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
  hud.open = !hud.open;
});

// ---------------------------------------------------------------- hand-off to and from the flat views
const veil = $('veil');
let leaving = false;
/** Glide back to the flat picture, dip to black, then go. A plain page change without motion or WebGL. */
async function handOff(href) {
  if (leaving) return;
  leaving = true;
  if (!scene || reduceMotion()) { location.href = href; return; }
  await scene.flatten(LEAVE_FOV);
  veil.classList.remove('lift', 'quick'); veil.classList.add('out');
  setTimeout(() => { location.href = href; }, 350);
}
for (const a of [$('btn-frames'), $('btn-back')]) {
  a.addEventListener('click', (e) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;   // a new tab or window: no animation
    e.preventDefault();
    handOff(a.href);
  });
}
// The browser's Back button can bring this page back as it was left, under the veil with the camera held.
window.addEventListener('pageshow', (e) => {
  if (!e.persisted || !leaving) return;
  leaving = false;
  if (scene) scene.endFlatten();
  veil.classList.remove('out'); veil.classList.add('lift', 'quick');
});

// ---------------------------------------------------------------- controls
$('btn-stars').addEventListener('click', () => scene && scene.setScene('stars'));
$('btn-solar').addEventListener('click', () => scene && scene.setScene('solar'));
$('btn-evidence').addEventListener('click', () => scene && scene.toggleEvidence());
$('btn-reset').addEventListener('click', () => scene && scene.resetView());
$('status-retry').addEventListener('click', () => loadScene());

// Help: once, then only on '?'.
const help = $('help');
let seen = false;
try { seen = localStorage.getItem(HELP_KEY) === '1'; } catch (_) { /* storage blocked: show it every time */ }
// opened from a flat picture: the card waits until the camera has finished arriving
const entering = document.documentElement.classList.contains('entering');
help.hidden = seen || !!(entering && enter && scene);
$('help-start').addEventListener('click', () => {
  help.hidden = true; seen = true;
  try { localStorage.setItem(HELP_KEY, '1'); } catch (_) { /* ignore */ }
});
window.addEventListener('keydown', (e) => { if (e.key === '?') help.hidden = !help.hidden; });

// The veil lifts once the opening picture is ready and the first frames are drawn.
const snapEl = $('enter-snap');
if (entering && scene && snap) {
  snapEl.src = snap.img;
  if (snap.blur > 0) snapEl.style.filter = `blur(${+snap.blur}px)`;
  snapEl.hidden = false;
} else snapEl.remove();
if (entering) {
  const ready = snapEl.isConnected && snapEl.decode ? snapEl.decode().catch(() => {}) : Promise.resolve();
  Promise.race([ready, new Promise((r) => setTimeout(r, 600))]).then(() =>
    requestAnimationFrame(() => requestAnimationFrame(() => veil.classList.add('lift', 'quick'))));
}

if (scene) {
  window.__scene3d = scene;
  if (enter && document.documentElement.classList.contains('entering')) {
    scene.intro(enter);
    if (snapEl.isConnected) scene.showSnap(snapEl, enter);
    setTimeout(() => { if (scene.introWaiting) scene.endIntro(); }, INTRO_WAIT_MS);
    const helpLater = () => {
      if (scene.introActive) { setTimeout(helpLater, 250); return; }
      if (!seen) help.hidden = false;
    };
    setTimeout(helpLater, INTRO_WAIT_MS);
  }
  scene.start();
  buildLayers();
  loadContext();
  loadScene();
}
