// Scene3D: WebGL2 renderer and fly controls for scene3d.html.
//
// One camera model (yaw and pitch, world +z is celestial north) and three levels of frame (scene3d-frames.js):
//   galaxy - parsecs, origin at the Sun: Gaia stars at their parallax distances plus the bright XHIP stars
//   system - AU, origin at a host star (the Sun included): the host is a sphere, and the Sun's planets are spheres too
//   cosmos - megaparsecs, origin at the Sun, entered beyond 60 kpc: galaxies, the Milky Way and supermassive black holes only (section 18.5). What has no
//            cosmos renderer (stars, clusters, nebulae, ...) fades out with galaxyFade between 20 and 40 kpc, so it is gone before the frame switches.
// Everything is drawn camera-relative. Stars are additive points; stars near the camera and the planets are drawn from
// positions computed in doubles; bodies big enough to see as discs are ray-traced spheres (impostors) on screen quads.
// Scene brightness goes into an RGBA16F target (when the browser can) and is bloomed and tonemapped at the end.
import * as M from './scene3d-math.js';
import * as F from './scene3d-frames.js';
import { starModel, granulation } from './scene3d-physics.js';
import { Autopilot, arrivalDistance, suggestSpeed, TURN_SECONDS, autoThrottleSpeed, keepOutside, headingWeight, corridorDistance, THROTTLE, carrySpeed, SpeedTracker, hudSpeed } from './scene3d-nav.js';
import { renderStarCard, renderBodyCard } from './scene3d-card.js';
import { SkyClock, jdNow } from './skyclock.js';
import { VIEW_JD_RANGE, oscPath, motionSummary, evalMover } from './scene3d-motion.js';
import { planetOrbitPath, PLANET_IDS, EARTH_ORBIT_NP, ephemValidity, MOON_MEAN_DIAMETER_DEG } from './ephem.js';
import { loadLayers, saveLayers, layerOf, kindSpec, layers as layerDefs, fmtNum as regFmtNum, childGroups, isSupermassive, preferredStarDistance, preferredDistanceRows, gaiaDataRow, isMilkyWay, starEpochRow, starMotionRow, ephemerisRows } from './scene3d-registry.js';
import { ObjectStore, visibleObjects, framePos, groupState, groupTarget, pickObjects, choosePick, labelCandidates, planGo, hostCountText, kindsPhrase,
  objectStarParams, starValuesFromRecord, resolveStarAliases, preferredStarPlacement, starSignature, billboardItems, lensingItems, lensVisible, homeMarkers, markerPoints, mergeStarSystem,
  INF_PC, MW_FADE_PC, skyFadeOf, fromYouFor, visibleCounts, galaxyFade, withSmbh, presenceOf, GALAXY_PICK_MIN, GREY_ALPHA, greyRgb } from './scene3d-objects.js';
import { galaxyQuad, galaxyCoords, galaxyShaderParams, galaxySurfacePc, GALAXY_VERTEX_FLOATS } from './scene3d-galaxy.js';
import { fmtDistPc } from './scene3d-format.js';
import { packLenses, lensParams, deflection, rhoOf, MAX_LENSES } from './lensing.js';
import { orbitPath } from './scene3d-orbits.js';
import { createImageManager, imagesOffFromSearch } from './scene3d-images.js';
import { imageEligible, imagePlaneVertex, planeCoords, psiAt, imageAlpha, tileMesh, starMaskDiscs, tilePxRad } from './hips-tiles.js';
import { makeProgram, supportsHdr, HdrChain } from './scene3d-gl.js';
import * as S from './scene3d-shaders.js';
import { planetVisual, exoplanetVisual, hostLightColor, planetBasis, viewToBody3 } from './scene3d-planets.js';
import { smallBodyRadiusAu, smallBodyVisual, cometQuad, COMET_VERTEX_FLOATS } from './scene3d-smallbodies.js';
import { REF_EPOCH, STAR_FLOATS as SF, STAR_STRIDE, HOST_REFRESH_YEARS, dtYearsOf, julianYearOfJd, gaiaMotion, contextMotion, livePositions, starPosNow, putStarMotion, systemStarData, motionCounts } from './scene3d-stars.js';
import { getSystem } from '../api.js';

const { D2R, LY_PER_PC: LY, V_EXPO } = M;
const { AU_PER_PC } = F;
const XHAIR_DEG = 2, XHAIR_MS = 100;            // crosshair target readout: pick radius and refresh interval
const CONE_DIST = 3000;          // pc, the distance at which the cone-edge ring is drawn
const CORE_SIGMA_PX = 0.42;      // CSS px: gaussian sigma of a faint star's core (it is integrated over each pixel)
const LIMIT_DEFAULT = 12, LIMIT_MIN = 0, LIMIT_MAX = 25;
const MAX_LABELS = 40;
const MAX_TICK_MS = 100;         // the clock never sees more wall time than this per frame (a hidden tab does not make the sky jump)
const LINE_REBUILD_DAYS = 30;    // the Sun's planet orbits are rebuilt when the date has moved this far (section 20.4.1)
const MPERF_N = 240;             // frames in the rolling window of scene.perf
const MEMBER_RING_PX = 12, MEMBER_FAINT = 0.3;   // cluster member rings (section 20.9): size, and the alpha of a member below probability 0.5
const PICK_PX = 10, GO_DEG = 2;
const NEAR_PC = 0.05;            // stars this close to the camera are drawn exactly and may become spheres
// Milky Way glow (frontend/data/milkyway.webp, see backend/scripts/build_milkyway.py). MW_K sets its brightness against
// the stars at the default limit and exposure; it brightens with the limit by the same sqrt-of-flux law as the stars.
// The map is the sky seen from the Sun, so it fades out once the camera is a few hundred parsecs away.
const MW_URL = './data/milkyway.webp', MW_K = 0.11;
// Arriving from and leaving for a flat picture (the sphere or the frames), see intro() and flatten().
const INTRO_S = 3.2, FLATTEN_S = 1.3;
const REVEAL_REF = 0.3;          // the dolly zoom keeps stars at this fraction of the median Gaia distance in place
// the sky page's picture over the canvas fades over SNAP_FADE_S once the camera moves, SNAP_DROP_S when the controls are taken
const SNAP_FADE_S = 1.2, SNAP_DROP_S = 0.25;
const SUN_ABS_G = 4.67, SUN_BP_RP = 0.82;
const Z_UP = [0, 0, 1];
const ID3 = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
const SUN_HOST = { idx: 0, key: 'ss:sun', name: 'Sun', pc: [0, 0, 0] };
const GROUP_RGB = [1.0, 0.92, 0.75], GROUP_PX_SIZE = 8, HOME_PX = 12;   // HOME_PX: the home markers' ring
// Cluster glow brightness: BB_K x the exposure (capped), so a glow stays a faint wash even in a dark, high-exposure view. The Evidence
// ring is a thin line, drawn at a fixed linear level (not scaled by the exposure: a bright star nearby drives the exposure down and a
// scaled ring vanished with it).
const BB_GLOW_K = 0.08, BB_GLOW_MAX = 0.16, BB_RING = 0.4;
// Nebula glows (illustrative look): NEB_K x the exposure, capped, like the cluster glows; the Evidence outline is at a fixed level (BB_RING).
// The dark pass multiplies its alpha by NEB_DARK (it only darkens the Milky Way glow behind it).
// Real images (section 22.9, slice I3). Illustrative display scaling, not data: IMG_BLACK is the plate's sky pedestal (sRGB value 0..1) taken to black, IMG_GAIN the
// display level the brightest value maps to (below 1: the DSS saturates star cores, and a full-white core would bloom), IMG_DARKEN the share of the procedural look taken
// away by a fully drawn image (the look is multiplied by 1 - IMG_DARKEN x the image's alpha, so it comes back as the image fades).
const IMG_BLACK = 0.03, IMG_GAIN = 0.9, IMG_DARKEN = 0.95, IMG_VERTEX_FLOATS = 11, IMG_MASK_MAX = 64;
// each tile's mesh runs this many of its 8 cells past every edge (half a tile), so a lens can pull a neighbouring tile's light across the edge (IMAGE_FS draws a pixel
// from the tile holding its source). M31*'s shift at M110 is about a quarter of a tile: a 2-cell margin left an uncovered line along the edge. Only an image with a lens
// in reach draws the margin (4x the area, the lens loop on each fragment); otherwise the inner 8 x 8 cells of the same vertices are drawn.
const IMG_MESH_GRID = 8, IMG_MESH_MARGIN = 4, IMG_MESH_INDICES = (IMG_MESH_GRID + 2 * IMG_MESH_MARGIN) ** 2 * 6, IMG_MESH_INNER = IMG_MESH_GRID ** 2 * 6;
function innerIndices(full) {   // the triangles of the tile's own cells, in the margin mesh's vertex numbering
  const cells = IMG_MESH_GRID + 2 * IMG_MESH_MARGIN, out = new Uint16Array(IMG_MESH_INNER);
  let q = 0;
  for (let j = IMG_MESH_MARGIN; j < IMG_MESH_MARGIN + IMG_MESH_GRID; j++) for (let i = IMG_MESH_MARGIN; i < IMG_MESH_MARGIN + IMG_MESH_GRID; i++) out.set(full.subarray((j * cells + i) * 6, (j * cells + i) * 6 + 6), (q++) * 6);
  return out;
}
// starMaskDiscs gives each disc radius in texture pixels; a star's blob is a fixed ANGLE on the plate, not a fixed number of pixels, so the pixels are those of this reference order (12.9 arcsec),
// whatever order the image is at (at order 2 a pixel is 103 arcsec: radii in its own pixels were degrees wide and lifted the sky in a grey wedge).
const IMG_MASK_REF_ORDER = 5;
const NEB_K = 0.45, NEB_MAX = 0.9, NEB_DARK = 1.6, NEB_QUAD = 1.3, NEB_PX_MAX = 2e5, LOOK_TURN_S = 0.8;
// galaxy glows: the nebulae's alpha law (section 18.6, from the surface brightness), drawn 3x brighter than a nebula glow: at the nebulae's factor a
// 22-23 mag/arcsec^2 galaxy (M31, M87) peaked near 5 % and could not be seen against the black (illustrative either way; browser check 2026-11-19)
const GAL_K = 3 * NEB_K, GAL_MAX = 3 * NEB_MAX;
const WORLD_TRIPS = new Set(['star', 'galaxy', 'point']);   // autopilot trips in world parsecs: they cross frame switches
const FLY_POINT_STOP_PC = 1;   // a flight to a point (the Milky Way's face-on view) ends this far from it
const LENS_PX_MAX = 2e4;   // a drawn shadow is never wider than this (CSS px) however close the camera is
const NEB_MODE = { emission: 0, reflection: 1, planetary: 2, snr: 3, dark: 4 };   // the nebula shader's a_mode (10 and 11: Evidence outline, solid and dashed)
// No Ctrl here: holding Ctrl while pressing W would close the tab.
const MOVE_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyR', 'KeyF', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight']);

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const lerpLog = (a, b, t) => Math.exp(Math.log(a) + (Math.log(b) - Math.log(a)) * t);
/** Unit vectors a to b along the great circle, t in 0..1. */
function slerp(a, b, t) {
  const w = Math.acos(clamp(a[0] * b[0] + a[1] * b[1] + a[2] * b[2], -1, 1));
  if (w < 1e-6) return b.slice();
  const s = Math.sin(w), ka = Math.sin((1 - t) * w) / s, kb = Math.sin(t * w) / s;
  return [a[0] * ka + b[0] * kb, a[1] * ka + b[1] * kb, a[2] * ka + b[2] * kb];
}
/** Number for the readout: 3 significant figures, with thousands separators. */
export const fmtNum = regFmtNum;
const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

// Vertex layouts (floats): stars 10 = x y z abs r g b vx vy vz (position at 2016.0 and velocity, scene3d-stars.js; the shader draws pos + vel * u_dtYears); points 8 = x y z size alpha r g b; lines 9 = x y z r g b a t mode.
// A line's t is the fraction of its path length (0..1) and mode its style (section 20.4.4, the Evidence ring's dash idea of section 16.10: a fixed
// number of dashes around the path, so a pattern scales with the orbit): 0 solid (measured), 1 dashed (derived), 2 dotted (illustrative).
const STRIDE = { stars: STAR_STRIDE, points: 32, lines: 36 };
export const LINE_MODE = { solid: 0, dashed: 1, dotted: 2 };
/** The line style of a record's evidence: measured solid, derived dashed, everything else (illustrative, invalid) dotted. */
export const lineModeOf = (evidence) => (evidence === 'measured' ? LINE_MODE.solid : evidence === 'derived' ? LINE_MODE.dashed : LINE_MODE.dotted);
/** The colour of a line, desaturated and faded when it is beyond its valid range (greyed means nothing else, section 20.17 item 2). */
export const lineRgba = ([r, g, b, a], greyed) => { if (!greyed) return [r, g, b, a]; const c = greyRgb([r, g, b]); return [c[0], c[1], c[2], a * GREY_ALPHA]; };

/**
 * GL_LINES data for paths: items { p: flat xyz (Float64Array or number[]), rgba: [r, g, b, a], mode } -> { data, n }. t runs along each path by chord length.
 */
export function pathsToBuf(items) {
  let n = 0;
  for (const it of items) n += Math.max(0, Math.floor(it.p.length / 3) - 1) * 2;
  const data = new Float32Array(n * 9);
  let k = 0;
  for (const it of items) {
    const p = it.p, m = Math.floor(p.length / 3), [r, g, b, a] = it.rgba;
    if (m < 2) continue;
    let total = 0;
    for (let i = 1; i < m; i++) total += Math.hypot(p[3 * i] - p[3 * i - 3], p[3 * i + 1] - p[3 * i - 2], p[3 * i + 2] - p[3 * i - 1]);
    let acc = 0;
    for (let i = 0; i < m - 1; i++) {
      const seg = Math.hypot(p[3 * i + 3] - p[3 * i], p[3 * i + 4] - p[3 * i + 1], p[3 * i + 5] - p[3 * i + 2]);
      data[k++] = p[3 * i]; data[k++] = p[3 * i + 1]; data[k++] = p[3 * i + 2]; data[k++] = r; data[k++] = g; data[k++] = b; data[k++] = a; data[k++] = total > 0 ? acc / total : 0; data[k++] = it.mode;
      acc += seg;
      data[k++] = p[3 * i + 3]; data[k++] = p[3 * i + 4]; data[k++] = p[3 * i + 5]; data[k++] = r; data[k++] = g; data[k++] = b; data[k++] = a; data[k++] = total > 0 ? acc / total : 1; data[k++] = it.mode;
    }
  }
  return { data, n };
}
/** Expand polylines ([x, y, z] points) into GL_LINES segments with one colour and style. Returns { data, n }. */
export function linesToBuf(polys, rgba, mode = 0) {
  return pathsToBuf(polys.map((poly) => ({ p: poly.flat(), rgba, mode })));
}

// ------------------------------------------------------------------ lensing (docs/object-framework.md section 22; the maths is lensing.js, the shaders port it)
/** The weak-GPU fallback's numbers (section 22.6): the mean frame time with a lens active over `windowMs` must be above `slowMs` and above `ratio` x the mean just before the lens became active. */
export const LENS_FALLBACK = { windowMs: 3000, slowMs: 20, ratio: 1.5, gapMs: 250, baseFrames: 60, baseMin: 10 };
/** `?lens=0` forces the simplified look from the start (for the checks and for users); `search` is location.search. */
export const lensOffFromSearch = (search) => { try { return new URLSearchParams(search || '').get('lens') === '0'; } catch { return false; } };
/** Which black holes bend the Milky Way glow: the ones inside the Milky Way (stellar-mass ones, and Sgr A*); an extragalactic supermassive black hole leaves it alone (section 22.4.2). */
export const lensBendsGlow = (entry) => !!entry && entry.kind === 'black_hole' && (!isSupermassive(entry.o) || entry.o.parent === 'gal:milky_way');
/** The state of the frame-time monitor: the recent frame times without a lens (for the baseline), and the running window with one. */
export const newLensMonitor = () => ({ base: [], baseline: null, wasActive: false, active: 0, sum: 0, n: 0, mean: 0, simplified: false });
/**
 * One frame of the monitor (mutates and returns `m`). dtMs: the frame time; lensActive: a lens was drawn (bending) this frame. A gap over cfg.gapMs (a hidden tab) is ignored.
 * When a lens becomes active the baseline is the mean of the last frames without one (null while there are fewer than cfg.baseMin: then only the absolute 20 ms counts). After
 * cfg.windowMs of continuous lens frames: if their mean is above cfg.slowMs and above cfg.ratio x the baseline, `m.simplified` becomes true for good; else a new window starts.
 */
export function lensMonitorStep(m, dtMs, lensActive, cfg = LENS_FALLBACK) {
  if (m.simplified || !(dtMs > 0)) return m;
  if (dtMs > cfg.gapMs) { m.active = 0; m.sum = 0; m.n = 0; return m; }
  if (!lensActive) {
    m.base.push(dtMs); if (m.base.length > cfg.baseFrames) m.base.shift();
    m.wasActive = false; m.active = 0; m.sum = 0; m.n = 0;
    return m;
  }
  if (!m.wasActive) { m.wasActive = true; m.baseline = m.base.length >= cfg.baseMin ? m.base.reduce((a, b) => a + b, 0) / m.base.length : null; m.active = 0; m.sum = 0; m.n = 0; }
  m.active += dtMs; m.sum += dtMs; m.n++;
  if (m.active >= cfg.windowMs) {
    m.mean = m.sum / m.n;
    if (m.mean > cfg.slowMs && (m.baseline == null || m.mean > cfg.ratio * m.baseline)) m.simplified = true;
    else { m.active = 0; m.sum = 0; m.n = 0; }
  }
  return m;
}
/**
 * A screen rectangle [x0, y0, x1, y1] (CSS px) grown for the lenses that reach it (section 22.4.2). lenses: [{ screen, rho, thetaEPx, rec }] with thetaEPx the lens's drawn Einstein
 * radius for infinity and rec its lensParams record. For each lens with a source in reach (rho > 0) the nearest distance d of its screen position to the rectangle gives the growth:
 * theta_E(rho) when the lens is within theta_E of the rectangle (images move at most theta_E), else the deflection at d (the images of the nearest edge move that far), nothing
 * under 0.05 px. The rectangle grows by the largest on every side, and covers the inner-image disc (radius theta_E(rho)) of each lens within theta_E of it: one quad in place of the
 * second "disc" quad of section 22.4.2, so no pixel is drawn twice under additive blending.
 */
export function lensGrowRect(rect, lenses, pxPerRad) {
  let G = 0; const discs = [];
  for (const l of lenses) {
    if (!(l.rho > 0) || !l.screen) continue;
    const [sx, sy] = l.screen, dmin = Math.hypot(Math.max(rect[0] - sx, 0, sx - rect[2]), Math.max(rect[1] - sy, 0, sy - rect[3])), tE = l.thetaEPx * Math.sqrt(l.rho);
    if (!(tE > 0)) continue;
    if (dmin <= tE) { G = Math.max(G, tE); discs.push([sx - tE, sy - tE, sx + tE, sy + tE]); }
    else { const a = deflection(Math.atan(dmin / pxPerRad), l.rec, l.rho) * pxPerRad; if (a >= 0.05) G = Math.max(G, Math.min(tE, a)); }
  }
  if (!(G > 0)) return rect;
  const r = [rect[0] - G, rect[1] - G, rect[2] + G, rect[3] + G];
  for (const d of discs) { r[0] = Math.min(r[0], d[0]); r[1] = Math.min(r[1], d[1]); r[2] = Math.max(r[2], d[2]); r[3] = Math.max(r[3], d[3]); }
  return r;
}
export class Scene3D {
  /**
   * canvas: WebGL canvas. labels: 2D canvas laid over it. card: element for the picked-object card.
   * ra, dec, radius: the patch (degrees). Throws if WebGL2 is unavailable or a shader fails to build.
   */
  constructor({ canvas, labels, card, ra, dec, radius = 3, onHud = () => {}, onScene = () => {}, onLost = () => {}, onEvidence = () => {}, onLayers = () => {}, onLensSimplified = () => {}, lensOff, imagesOff }) {
    this.canvas = canvas; this.labelsEl = labels; this.lab = labels.getContext('2d'); this.card = card;
    this.target = { ra, dec, radius };
    this.fovStars = clamp(radius * 2.5, 20, 70);
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('WebGL2 is not available in this browser.');
    this.gl = gl;
    this.hooks = { onHud, onScene, onLost, onEvidence, onLayers, onLensSimplified };
    // lensing (section 22.6): `?lens=0` (or lensOff) starts in the simplified look; the frame-time monitor may switch to it later and never switches back
    this.lensSimplified = lensOff != null ? !!lensOff : lensOffFromSearch(typeof location !== 'undefined' ? location.search : '');
    this.imagesOff = imagesOff != null ? !!imagesOff : imagesOffFromSearch(typeof location !== 'undefined' ? location.search : '');   // `?images=0` (section 22.10): no image is requested or drawn
    this.images = createImageManager({
      fetch: this.imagesOff ? null : (u) => fetch(u), now: () => performance.now(),
      decode: (b) => createImageBitmap(b, { imageOrientation: 'none', premultiplyAlpha: 'none', colorSpaceConversion: 'none' }),   // off the main thread; the JPEG's sRGB bytes, untouched
      upload: (bm) => this._uploadTile(bm), release: (tex) => { if (!this.lost) this.gl.deleteTexture(tex); },
      env: { innerWidth: typeof window !== 'undefined' ? window.innerWidth : undefined, deviceMemory: typeof navigator !== 'undefined' ? navigator.deviceMemory : undefined },
      search: this.imagesOff ? '?images=0' : '',
    });
    this._imgGeo = new Map(); this._imgDraw = []; this._imgA = new Map(); this._visBySrc = null; this._visById = new Map();   // per-image mesh cache, this frame's drawn images, id -> drawn alpha
    this._lensMon = newLensMonitor(); this._lensMon.simplified = this.lensSimplified; this._lensFrame = this._noLenses();
    this.cpu = {}; this.gpu = {};
    this.limit = LIMIT_DEFAULT; this.evidence = false; this.bloomK = 1; this.bloomT = 0.45;
    this.ctx = []; this.gaia = null; this.namedIdx = [];
    this.layers = loadLayers();                                  // {layerId: bool}, saved in localStorage
    this.store = new ObjectStore();                              // planets, the Moon, small bodies (later catalogues): /api/objects
    this._ver = 0;                                               // bumps when layers, evidence or objects change (the pick cache key)
    // The sky clock (section 20.3, 20.10): one per page, paused until someone presses play. setObjects puts it at the payload's epoch. The frame loop feeds it a
    // virtual wall clock that advances by at most MAX_TICK_MS a frame, so a backgrounded tab does not jump; the store follows it (_stepTime).
    this.clock = new SkyClock({ jd: jdNow(Date.now()), minJd: VIEW_JD_RANGE.min, maxJd: VIEW_JD_RANGE.max, rate: 1 });
    this.payloadMjd = null; this.gaiaEpoch = REF_EPOCH;
    this._dtYears = dtYearsOf(this.clock.jd); this._hostDt = this._dtYears; this._posStale = false; this.starMotion = { rv: 0, moving: 0 };
    this._spos = new Float64Array(MPERF_N); this._sposN = 0; this._sposK = 0;   // the cost of the CPU positions (scene.perf.starPosMs)
    this._vNow = 0; this._vLast = null; this._motionNo = 0; this._timeDirty = false; this._hostSet = new Set(); this._movRecs = []; this._greySnap = new Uint8Array(0);
    this._ptEntries = []; this._ptData = null; this._lineJd = null; this._lineSel = ''; this._earthLive = null; this._objectsLoaded = false;
    this._mperf = new Float64Array(MPERF_N); this._mperfN = 0; this._mperfK = 0; this._cardMotion = 0;
    this._mem = { id: null, state: 'none', file: null, list: null, solid: null, highlighted: 0, starVer: -1 }; this._memFiles = new Map(); this._starVer = 0;
    this._vis = []; this._groups = {}; this._warned = new Set(); this.pxPerRad = 1;
    this._visAll = []; this._bb = []; this._gf = 1;            // _visAll: every visible entry; _vis: the same minus the supermassive black holes not resolved (smbhVisible); _bb: this frame's billboard items; _gf: galaxyFade
    this.st = { n: 0, pos: new Float64Array(0), pos0: new Float64Array(0), vel: new Float64Array(0), posDt: 0, data: new Float32Array(0), gal: new Float32Array(0), meta: [] };
    this.counts = { gaia: 0, ctx: 0, obj: 0 };
    this.keys = new Set(); this.touch = new Map(); this.pinch = null;
    this.hover = null; this.sel = null; this.locked = false;
    this.sys = new Map(); this.models = new Map();
    this._keyIdx = new Map(); this._alias = new Map(); this._starSig = null;   // star key -> idx, record id or alias -> key, star records seen (see _rebuildStars)
    this._visSig = ''; this._bufHost = null;                   // what _vis and the per-host buffers (points, lineSys) were built for
    this.ap = null; this.dyn = new Map(); this.cands = [];
    this.dpr = 1; this.cssW = 1; this.cssH = 1; this.vp = new Float32Array(16); this.R = M.lookRotation([1, 0, 0]);
    this.expo = 1; this.expoTarget = 1; this.vScan = 0; this.scanN = 0; this.hdrBad = false;
    this.lost = false; this.running = false; this._last = 0; this._hudT = 0; this._cardT = 0; this._cardSig = ''; this._raf = 0;
    this._pickSig = ''; this._pickSel = null; this._frameNo = 0; this._t = 0;
    this.autoSpeed = true; this.throttle = THROTTLE.def;       // auto-throttle: speed = throttle x distance to the nearest surface
    this._near = null; this._nearNo = -1; this._xh = null; this._xhT = -1e9; this.speedPc = 0; this._spd = new SpeedTracker(); this._home = []; this._mwFade = 0;   // _home: this frame's homeMarkers; _mwFade: the Milky Way glow's fade (credits line)
    this._intro = null; this._outro = null; this._arrival = null;   // camera animations to and from a flat picture
    this._snap = null;                                               // the flat picture laid over the canvas (showSnap)
    this._frame = this._frame.bind(this);
    this.clock.on('settle', () => { this._setStarDate(); if (this._dtYears !== this._hostDt) this._refreshHosts(true); });   // hosted records catch up with their moving host (section 21.6.2)
    this._pj = (rel) => this._proj(rel); this._pjAll = (rel) => this._projAll(rel); this._fp = (e) => framePos(e, this.cam);   // closures for the object helpers
    this.cam = this._startCam('stars');
    this.fov = this.fovStars;
    this._initGL();
    this.mwImg = null;                                           // the glow is optional: without it the sky is black
    const loadSky = (tries) => fetch(MW_URL).then((r) => { if (!r.ok) throw new Error(`${r.status}`); return r.blob(); })
      .then((bl) => createImageBitmap(bl))
      .then((bm) => { this.mwImg = bm; if (!this.lost) this._uploadSky(); })
      .catch(() => { if (tries > 0) setTimeout(() => loadSky(tries - 1), 3000); });
    loadSky(2);
    const cone = linesToBuf(M.coneLines(ra, dec, radius, CONE_DIST), [1, 0.82, 0.55, 0.4]);
    this._put('lineStars', cone.data, cone.n);
    this._refreshVisible();
    this._rebuildStars();
    this._bind();
  }

  // ------------------------------------------------------------------ GL setup
  _initGL() {
    const gl = this.gl;
    this.useHdr = !this.hdrBad && supportsHdr(gl);
    this.hdr = this.useHdr ? new HdrChain(gl) : null;
    const d = this.useHdr ? '' : '#define LDR\n';
    this.prog = {
      star: makeProgram(gl, S.STAR_VS, S.STAR_FS, S.SPRITE_UNIFORMS_STAR, d),
      point: makeProgram(gl, S.POINT_VS, S.SPRITE_FS, ['u_vp', 'u_eye', 'u_dpr'], d),
      line: makeProgram(gl, S.LINE_VS, S.LINE_FS, ['u_vp', 'u_eye', 'u_a'], d),
      body: makeProgram(gl, S.BODY_VS, S.BODY_FS, S.BODY_UNIFORMS, d),
      sky: makeProgram(gl, S.SKY_VS, S.SKY_FS, ['u_tan', 'u_sky', 'u_v2w', 'u_k', 'u_skyRho', ...S.LENS_UNIFORMS], d),
      bb: makeProgram(gl, S.BB_VS, S.BB_FS, ['u_vp', 'u_k', 'u_dpr', ...S.LENS_FRAG_UNIFORMS], d),
      nebula: makeProgram(gl, S.NEBULA_VS, S.NEBULA_FS, ['u_k', 'u_dpr', ...S.LENS_FRAG_UNIFORMS], d),
      galaxy: makeProgram(gl, S.GALAXY_VS, S.GALAXY_FS, ['u_k', ...S.LENS_FRAG_UNIFORMS], d),
      lens: makeProgram(gl, S.LENS_VS, S.LENS_FS, ['u_halo'], d),
      image: makeProgram(gl, S.IMAGE_VS, S.IMAGE_FS, S.IMAGE_UNIFORMS, d),
      comet: makeProgram(gl, S.COMET_VS, S.COMET_FS, S.COMET_UNIFORMS, d),
    };
    this._anisoExt = gl.getExtension('EXT_texture_filter_anisotropic') || gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic') || null;
    this._anisoMax = this._anisoExt ? Math.min(8, gl.getParameter(this._anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 1) : 1;
    this.skyTex = null;
    if (this.mwImg) this._uploadSky();
    this.blankTex = this._makeBlankTex();
    this._planetTex = this._planetTex || new Map();
    for (const ent of this._planetTex.values()) {
      ent.tex = ent.img ? this._uploadPlanetTex(ent.img, ent.clamp) : null;
      if (ent.tex) ent.state = 'ready';
    }
    this.vaoEmpty = this.hdr ? this.hdr.vao : gl.createVertexArray();
    this.dynBuf = { stars: gl.createBuffer(), points: gl.createBuffer(), bb: gl.createBuffer(), nebula: gl.createBuffer(), galaxy: gl.createBuffer(), lens: gl.createBuffer(), image: gl.createBuffer(), comet: gl.createBuffer() };
    const imgIdx = tileMesh(0, 0, IMG_MESH_GRID, IMG_MESH_MARGIN).indices;
    this.imgIbo = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.imgIbo); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, imgIdx, gl.STATIC_DRAW);
    this.imgIboInner = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.imgIboInner); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, innerIndices(imgIdx), gl.STATIC_DRAW);
    this._imgGeo = new Map(); if (this.images) this.images.reset();   // the textures belonged to the old context
    this.maxPt = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE)[1];
    this.gpu = {};
  }
  _uploadSky() {
    const gl = this.gl, tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, this.mwImg);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (this._anisoExt && this._anisoMax > 1) gl.texParameterf(gl.TEXTURE_2D, this._anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, this._anisoMax);
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.skyTex = tex;
  }
  _makeBlankTex() {
    const gl = this.gl, tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return tex;
  }
  _uploadPlanetTex(bm, clamp) {
    const gl = this.gl;
    if (this.lost) return null;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, bm);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, clamp ? gl.CLAMP_TO_EDGE : gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (this._anisoExt && this._anisoMax > 1) gl.texParameterf(gl.TEXTURE_2D, this._anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, this._anisoMax);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return tex;
  }
  /** Lazy-loads a planet WebP texture and returns its WebGLTexture once ready, else null (fallback shading). */
  _planetTexOf(url, clamp = false) {
    if (!url || this.lost || !this._planetTex) return null;
    let ent = this._planetTex.get(url);
    if (ent) return ent.state === 'ready' ? ent.tex : null;
    ent = { state: 'loading', img: null, tex: null, clamp };
    this._planetTex.set(url, ent);
    if (typeof fetch !== 'function' || typeof createImageBitmap !== 'function') { ent.state = 'error'; return null; }
    fetch(url).then((r) => { if (!r.ok) throw new Error(`${r.status}`); return r.blob(); })
      .then((bl) => createImageBitmap(bl, { imageOrientation: 'none', premultiplyAlpha: 'none', colorSpaceConversion: 'none' }))
      .then((bm) => {
        ent.img = bm;
        if (!this.lost) { ent.tex = this._uploadPlanetTex(bm, clamp); ent.state = ent.tex ? 'ready' : 'error'; }
      })
      .catch(() => { ent.state = 'error'; });
    return null;
  }
  /** Store CPU data under key and upload it (skipped while the context is lost; restore uploads it again). */
  _put(key, data, n) { this.cpu[key] = { data, n }; this._upload(key); }
  _upload(key) {
    const gl = this.gl, src = this.cpu[key];
    if (!src || this.lost) return;
    const old = this.gpu[key];
    if (old) gl.deleteBuffer(old.b);
    const b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, src.data, gl.STATIC_DRAW);
    this.gpu[key] = { b, n: src.n };
  }
  _bind() {
    const c = this.canvas;
    this._h = {
      kd: (e) => this._key(e, true), ku: (e) => this._key(e, false), blur: () => this.keys.clear(),
      pd: (e) => this._pdown(e), pm: (e) => this._pmove(e), pu: (e) => this._pup(e),
      pl: (e) => { if (e.pointerType !== 'touch') this.hover = null; },
      wheel: (e) => this._wheel(e), mm: (e) => { if (this.locked) this._look(e.movementX, e.movementY); },
      plc: () => this._lockChange(), lost: (e) => this._onLost(e), restored: () => this._onRestored(),
    };
    window.addEventListener('keydown', this._h.kd); window.addEventListener('keyup', this._h.ku); window.addEventListener('blur', this._h.blur);
    document.addEventListener('mousemove', this._h.mm); document.addEventListener('pointerlockchange', this._h.plc);
    c.addEventListener('pointerdown', this._h.pd); c.addEventListener('pointermove', this._h.pm);
    c.addEventListener('pointerup', this._h.pu); c.addEventListener('pointercancel', this._h.pu);
    c.addEventListener('pointerleave', this._h.pl);
    c.addEventListener('wheel', this._h.wheel, { passive: false });
    c.addEventListener('webglcontextlost', this._h.lost); c.addEventListener('webglcontextrestored', this._h.restored);
  }
  dispose() {
    const c = this.canvas, h = this._h;
    window.removeEventListener('keydown', h.kd); window.removeEventListener('keyup', h.ku); window.removeEventListener('blur', h.blur);
    document.removeEventListener('mousemove', h.mm); document.removeEventListener('pointerlockchange', h.plc);
    c.removeEventListener('pointerdown', h.pd); c.removeEventListener('pointermove', h.pm);
    c.removeEventListener('pointerup', h.pu); c.removeEventListener('pointercancel', h.pu); c.removeEventListener('pointerleave', h.pl);
    c.removeEventListener('wheel', h.wheel); c.removeEventListener('webglcontextlost', h.lost); c.removeEventListener('webglcontextrestored', h.restored);
    this.running = false; cancelAnimationFrame(this._raf);
    if (this._planetTex) {
      for (const ent of this._planetTex.values()) {
        if (ent.tex && !this.lost) this.gl.deleteTexture(ent.tex);
        if (ent.img && ent.img.close) ent.img.close();
      }
      this._planetTex.clear();
    }
  }

  // ------------------------------------------------------------------ data
  /** Context stars (from M.contextStars). Inside the Gaia cone, those Gaia also has are dropped once its data arrives. */
  setContext(list) { this.ctx = list || []; this._rebuildStars(); }
  /** Gaia payload: the `stars` object of /api/scene3d. */
  setGaia(payload) {
    if (!payload || !Array.isArray(payload.rows)) return;
    const f = payload.fields || [];
    const I = {};
    for (const k of ['id', 'x', 'y', 'z', 'abs_g', 'bp_rp', 'd_lo', 'd_hi', 'pmra', 'pmdec', 'rv']) I[k] = f.indexOf(k);   // pmra, pmdec, rv: -1 in a payload without the motion columns (stars stay fixed)
    const near = (r, c) => {
      const d = Math.hypot(r[I.x], r[I.y], r[I.z]) || 1, cu = M.radecToXyz(c.ra, c.dec, 1);
      const cosSep = (r[I.x] * cu[0] + r[I.y] * cu[1] + r[I.z] * cu[2]) / d;
      if (cosSep < Math.cos(2 / 60 * D2R)) return false;
      return Math.abs(M.apparentMag(r[I.abs_g], d) - c.vmag) < 1.5;
    };
    if (Number.isFinite(payload.epoch)) this.gaiaEpoch = payload.epoch;   // the stars' catalogue epoch (2016.0); the clock moves them by their measured motions (section 21.6.2)
    this.gaia = { rows: payload.rows, I, match: (c) => payload.rows.some((r) => near(r, c)) };
    this._rebuildStars();
  }
  /**
   * Objects payload: the response of /api/objects (schema space-maps.objects/1). Replaces what was there. Returns the
   * store's ingest result ({ ok, unknownKinds } or { ok: false, error }) so the page can say when the schema is too new.
   * The first payload puts the clock at its epoch (the clock starts paused there, section 20.3). A re-query payload ({ requery: true }, section 20.6) leaves the
   * clock and the camera alone: the store is moved to the clock's date at once, and a selection survives by id.
   */
  setObjects(payload, { requery = false } = {}) {
    const r = this.store.ingest(payload);
    this._ver++; this._pickSig = ''; this._near = null;
    if (r.ok) {
      const m = this.store.query && Number.isFinite(this.store.query.mjd) ? this.store.query.mjd : null;
      this.payloadMjd = m;
      this._movRecs = this.store.recs.filter((x) => x.mover);
      this._greySnap = Uint8Array.from(this._movRecs, (x) => (x.greyed ? 1 : 0));
      const pl = this.store.placement('ss:earth'); this._earthLive = pl && pl.sysAu ? pl.sysAu : null;   // moves in place with setTime
      if (!requery && !this._objectsLoaded && m !== null) this.clock.setJd(m + 2400000.5, { source: 'query' });
      this._objectsLoaded = true;
      this._applyTime(true);                                     // the store at the clock's date, before any buffer is built from it
    }
    const e = this._earthLive;
    let cb = { data: new Float32Array(0), n: 0 };
    if (e) {
      const { ra, dec, radius } = this.target;
      cb = linesToBuf(M.coneLines(ra, dec, radius, 8), [1, 0.82, 0.55, 0.4]);   // about the origin: drawn with Earth as the eye offset, so it follows Earth
    }
    this._put('coneSolar', cb.data, cb.n);
    if (this.scene === 'solar' && !requery) this.cam = this._startCam('solar');
    // Objects usually land before Gaia. The host stars they bring (and the host resolver that needs them) change only with
    // the set of star records, so an unchanged set skips the rebuild; the resolver closes over this._alias and this._keyIdx.
    if (starSignature(this.store.stars) !== this._starSig) this._rebuildStars();
    else this._refreshObjectBuffers();
    this._cardSig = '';
    return r;
  }
  /** Visible entries and the per-host buffers (points, orbit lines) after the objects, layers, evidence, frame or host changed. */
  _refreshObjectBuffers() { this._refreshVisible(); this._refreshGroups(); this._rebuildPoints(); this._rebuildLines(); }
  /** Earth's heliocentric position in AU from its record (the patch's cone is drawn around it), or null. */
  _earthAu() {
    const p = this._earthLive || (this.store.earth && this.store.earth.position.xyz_au);   // the drawn Earth (it moves with the clock), else the payload's
    return Array.isArray(p) && p.length >= 3 && p.every(Number.isFinite) ? [p[0], p[1], p[2]] : null;
  }
  /** The star key of the camera's system frame, or null in the galaxy frame. */
  _hostKey() { return this.cam.frame === 'system' ? this.cam.host.key : null; }
  /**
   * The static point buffer for the camera's current host: its visible 'point' entries in AU (small bodies of the Sun, exoplanets
   * without a radius). Empty in the galaxy frame. Rebuilt when layers, evidence, data, the frame or the host change.
   */
  _rebuildPoints() {
    this._refreshVisible();
    const key = this._hostKey(), pts = [], ents = [];
    if (key) {
      for (const e of this._vis) {
        if (e.renderer !== 'point') continue;
        const c = e.spec.color(e.o), g = !!e.greyed;                 // greyed: beyond its valid range (section 20.17 item 2), and nothing else
        const rgb = g ? greyRgb(c) : c;
        pts.push(e.sysAu[0], e.sysAu[1], e.sysAu[2], e.spec.pointSize(e.o), g ? 0.9 * GREY_ALPHA : 0.9, rgb[0], rgb[1], rgb[2]);
        ents.push(e);
      }
    }
    this._bufHost = key;
    this._ptEntries = ents; this._ptData = new Float32Array(pts);
    this._put('points', this._ptData, pts.length / 8);
  }
  /** The moving points' positions, written into the same Float32Array and sent with bufferSubData: no allocation, no new buffer (section 20.10). */
  _refillPoints() {
    const ents = this._ptEntries, d = this._ptData;
    if (!d || !ents.length || this._bufHost === null) return;
    for (let i = 0; i < ents.length; i++) { const a = ents[i].sysAu, o = 8 * i; d[o] = a[0]; d[o + 1] = a[1]; d[o + 2] = a[2]; }
    const g = this.gpu.points;
    if (g && !this.lost) { const gl = this.gl; gl.bindBuffer(gl.ARRAY_BUFFER, g.b); gl.bufferSubData(gl.ARRAY_BUFFER, 0, d); }
  }
  /**
   * The orbit lines for the camera's current host (buffer lineSys, AU relative to the host), styled by evidence (section 20.4.4): solid measured, dashed
   * derived, dotted illustrative; a line beyond its valid range is dotted and greyed. The Sun: plan94's ellipse of each planet at the clock's date (rebuilt when
   * it has moved LINE_REBUILD_DAYS), and the osculating orbit of the selected small body. Another star: the ellipse of each of its hosted records (exoplanets,
   * black holes); the Evidence view keeps the measured and derived ones and hides the illustrative ones (a change to section 16.8). The orbits layer is checked
   * when drawing.
   */
  _rebuildLines() {
    const key = this._hostKey(), items = [], ev = this.evidence;
    this._lineJd = this.clock.jd; this._lineSel = this._selOrbitKey();
    if (key === SUN_HOST.key) {
      const jd = this.clock.jd;
      for (const o of this.store.byKind.get('planet') || []) {      // the Moon travels with Earth: it has no orbit of its own
        const p = o.host === SUN_HOST.key && this.store.placement(o.id);
        if (!p || !p.sysAu) continue;
        const np = o.id === 'ss:earth' ? EARTH_ORBIT_NP : PLANET_IDS[o.id];
        const path = np ? planetOrbitPath(jd, np, 160) : M.orbitCircle(Math.hypot(p.sysAu[0], p.sysAu[1], p.sysAu[2])).flat();
        items.push({ p: path, rgba: [0.6, 0.7, 0.95, 0.18], mode: lineModeOf(o.evidence || 'measured') });
      }
      const sel = this._selOrbitKey() && this.store.get(this._selOrbitKey()), m = sel && this.store.mover(sel.id);
      if (m && m.model === 'kepler') {
        const ok = this.store.validity(sel.id).ok;
        if (ok || !ev) items.push({ p: oscPath(m, 256, 50), rgba: lineRgba([0.96, 0.78, 0.45, 0.5], !ok), mode: ok ? lineModeOf(sel.evidence || 'measured') : LINE_MODE.dotted });   // beyond its range: illustrative, so not in the Evidence view
      }
    } else if (key) {
      for (const o of this.store.childrenOf(key)) {
        const spec = kindSpec(o.kind), l = spec && spec.layer;
        if (!spec || !spec.hosted || (l && this.layers[l] === false)) continue;
        const pl = this.store.placement(o.id), greyed = !!(pl && pl.greyed);
        const illustrative = greyed || (o.evidence !== 'measured' && o.evidence !== 'derived');
        if (ev && illustrative) continue;
        const path = orbitPath(o);
        if (path.length) items.push({ p: path.flat(), rgba: lineRgba([0.55, 0.75, 0.9, 0.3], greyed), mode: greyed ? LINE_MODE.dotted : lineModeOf(o.evidence) });
      }
    }
    const lines = pathsToBuf(items);
    this._put('lineSys', lines.data, lines.n);
  }
  /** The id of the selected small body whose osculating orbit is drawn (asteroid, comet, dwarf planet with a kepler mover), else ''. */
  _selOrbitKey() {
    const s = this.sel;
    if (!s || s.kind === 'star' || s.kind === 'group' || s.kind === 'sun') return '';
    const m = (s.kind === 'asteroid' || s.kind === 'comet' || s.kind === 'dwarf_planet') && this.store.mover(s.id);
    return m && m.model === 'kepler' ? s.id : '';
  }
  get hasSolar() { return this.store.hasSolar; }
  /** The kinds' layers are toggles: turning one off hides its objects, labels and picks, and clears a selection in it. */
  setLayer(id, on) {
    if (!(id in this.layers)) return;
    this.layers[id] = !!on;
    saveLayers(this.layers);
    this._ver++; this._pickSig = ''; this._near = null;
    this._refreshObjectBuffers();
    if (this.sel && this.sel.kind !== 'star' && (layerOf(this.sel.kind) === id && !on || !this._valid(this.sel))) { this.sel = null; this._cardSig = ''; }
    this.hooks.onLayers(this.layers);
  }
  /** 'solar' while the camera is in the Sun's system frame, otherwise 'stars'. */
  get scene() { return this._inSun() ? 'solar' : 'stars'; }
  get fovDeg() { return this.fov; }

  _rebuildStars() {
    const g = this.gaia, { ra, dec, radius } = this.target;
    // Gaia misses the brightest stars (saturation) and the parallax cut drops others, so a context star inside the cone
    // is dropped only when a Gaia star of similar brightness sits within 2' of it (2' covers decades of proper motion).
    const ctx = g ? this.ctx.filter((c) => M.separationDeg(c.ra, c.dec, ra, dec) >= radius || !g.match(c)) : this.ctx;
    const rows = g ? g.rows : [];
    const cap = 1 + rows.length + ctx.length + this.store.stars.size;   // the Sun is star 0; archive host stars (kind 'obj') come last
    const pos = new Float64Array(3 * cap), vel = new Float64Array(3 * cap), gal = new Float32Array(SF * cap), meta = [], named = [0], keyIdx = new Map();
    meta.push({ kind: 'sun', key: 'ss:sun', name: 'Sun', id: 'sun', abs: SUN_ABS_G, bp: SUN_BP_RP, d: 0 }); keyIdx.set('ss:sun', 0);
    gal[3] = SUN_ABS_G; gal.set(M.bpRpToRgb(SUN_BP_RP), 4);
    let k = 1;
    if (g) {
      const I = g.I;
      for (const r of rows) {
        const o = SF * k, abs = Number.isFinite(r[I.abs_g]) ? r[I.abs_g] : 5, id = String(r[I.id]);
        pos[3 * k] = r[I.x]; pos[3 * k + 1] = r[I.y]; pos[3 * k + 2] = r[I.z];
        // the star's own motion (section 21.6.2): at 2016.0 here, drawn at the clock's date by the shader; a row without pm stays fixed (pm: null)
        const mo = gaiaMotion([r[I.x], r[I.y], r[I.z]], r[I.pmra], r[I.pmdec], r[I.rv], this.gaiaEpoch);
        if (mo) { pos.set(mo.pos, 3 * k); vel.set(mo.vel, 3 * k); }
        gal[o + 3] = abs; gal.set(M.bpRpToRgb(r[I.bp_rp]), o + 4);
        meta.push({ kind: 'gaia', key: 'gdr3:' + id, id, dlo: r[I.d_lo], dhi: r[I.d_hi], bp: r[I.bp_rp], abs, name: null,
          pm: mo ? { pmra: r[I.pmra], pmdec: r[I.pmdec], rv: Number.isFinite(r[I.rv]) ? r[I.rv] : null } : null });
        keyIdx.set('gdr3:' + id, k);
        k++;
      }
    }
    for (const c of ctx) {
      const o = SF * k, mo = contextMotion(c);                  // XHIP at 1991.25, carried once to 2016.0 (the same epoch as Gaia's buffer positions)
      pos.set(mo.pos, 3 * k); vel.set(mo.vel, 3 * k); gal[o + 3] = c.absMag; gal.set(M.bpRpToRgb(c.bpRp), o + 4);
      meta.push({ kind: 'ctx', key: 'hip:' + c.hip, hip: c.hip, name: c.name, d: c.d, vmag: c.vmag, bp: c.bpRp, abs: c.absMag, epoch: c.epoch,
        pm: mo.pm ? { pmra: c.pmra, pmdec: c.pmdec, rv: Number.isFinite(c.rv) ? c.rv : null } : null });
      keyIdx.set('hip:' + c.hip, k);
      if (c.name) named.push(k);
      k++;
    }
    // Host stars from the objects payload that Gaia and the context stars lack. Their colour is an illustrative estimate from Teff.
    const { append, alias, prefer } = resolveStarAliases(this.store.stars, (key) => keyIdx.has(key));
    for (const rec of append) {
      const sp = objectStarParams(rec), o = SF * k, pm = rec.position && rec.position.pm, p0 = M.radecToXyz(sp.ra, sp.dec, sp.d);
      // no record carries position.pm today (section 2.2 reserves it): an archive host stays fixed; a record that gains pm moves
      const mo = pm && Number.isFinite(pm.pmra) && Number.isFinite(pm.pmdec) ? gaiaMotion(p0, pm.pmra, pm.pmdec, pm.rv, Number.isFinite(rec.position.epoch) ? rec.position.epoch : REF_EPOCH) : null;
      pos.set(mo ? mo.pos : p0, 3 * k); if (mo) vel.set(mo.vel, 3 * k);
      gal[o + 3] = sp.abs; gal.set(M.bpRpToRgb(sp.bp), o + 4);
      meta.push({ kind: 'obj', key: rec.id, id: rec.id, rec, name: rec.name || null, d: sp.d, abs: sp.abs, bp: sp.bp,
        pm: mo ? { pmra: pm.pmra, pmdec: pm.pmdec, rv: Number.isFinite(pm.rv) ? pm.rv : null } : null });
      keyIdx.set(rec.id, k);
      k++;
    }
    // prefer_record (section 17.8): a loaded star whose record carries a curated distance keeps its Gaia sky position and apparent G and takes the
    // curated distance (and the absolute magnitude that goes with it). The Bailer-Jones distance stays as meta.gaiaPc for the card.
    for (const [key, rec] of prefer) {
      const i = keyIdx.get(key), pl = i === undefined ? null : preferredStarPlacement(rec, { xyz: [pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]], abs: gal[SF * i + 3] });
      if (!pl) continue;
      pos.set(pl.pos, 3 * i); gal[SF * i + 3] = pl.abs;
      const pm = meta[i].pm, mo = pm ? gaiaMotion(pl.pos, pm.pmra, pm.pmdec, pm.rv, REF_EPOCH) : null;   // the same sky motion at the curated distance
      if (mo) vel.set(mo.vel, 3 * i);
      Object.assign(meta[i], { abs: pl.abs, d: pl.d, gaiaPc: pl.gaiaPc, preferred: true });
    }
    const n = k;
    for (let i = 0; i < n; i++) putStarMotion(gal, i, [pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]], [vel[3 * i], vel[3 * i + 1], vel[3 * i + 2]]);
    // pos0/vel: positions at REF_EPOCH (pc) and velocities (pc/yr); pos: the same at the clock's date, refreshed on demand by _pos() (CPU users: picking, labels, near stars, host resolver)
    const pos0 = pos.subarray(0, 3 * n), v0 = vel.subarray(0, 3 * n);
    this.st = { n, pos0, vel: v0, pos: Float64Array.from(pos0), posDt: 0, gal: gal.subarray(0, SF * n), data: gal.subarray(0, SF * n), meta };
    this.starMotion = motionCounts(meta); this._hostDt = this._dtYears; this._pos();
    this._keyIdx = keyIdx; this._alias = alias; this._starSig = starSignature(this.store.stars);
    // The store resolves archive host ids (gdr3, hip, neahost, same_as) to the keys above and places their planets there.
    this.store.setHostResolver({ key: (id) => this._alias.get(id) || (this._keyIdx.has(id) ? id : null),
      pc: (key) => { const i = this._keyIdx.get(key); return i === undefined ? null : this._starPc(i); } });
    for (const [key, i] of keyIdx) {                              // a Gaia star that hosts planets takes the archive's name for it
      const m = meta[i], rec = m.kind === 'gaia' && !m.name ? this.store.starRecord(key) : null;
      if (rec && rec.name) m.name = rec.name;
    }
    this.namedIdx = named; this._pickSig = ''; this.models.clear(); this.dyn.clear();
    if (this.sel && this.sel.kind === 'star') {                     // star indices changed: a star selection follows its key (an object selection keeps its id)
      const i = keyIdx.get(this.sel.id);
      this.sel = i === undefined ? null : this._starSel(i); this._cardSig = '';
    }
    if (this.ap && this.ap.type === 'star') this.ap = null;
    this.counts.gaia = rows.length; this.counts.ctx = ctx.length; this.counts.obj = append.length;
    if (this.cam.frame === 'system') {                           // the host's index may have moved
      const i = keyIdx.get(this.cam.host.key);
      this.cam.host = i === undefined ? { ...this.cam.host } : { ...this.cam.host, idx: i, pc: this._starPc(i) };
    }
    this._disarmIdx = null; this._near = null; this._ver++; this._starVer++;
    this._syncStarFrame();
    this._refreshObjectBuffers();                                 // the resolver re-placed the hosted records
  }
  /**
   * Fill the star buffer for the camera's frame: parsecs in an unhosted frame (the galaxy frame draws them; the cosmos frame keeps the same buffer and
   * draws none, so a switch between those two uploads nothing), AU relative to the host in a system frame.
   */
  _syncStarFrame() {
    const st = this.st;
    if (!F.isHosted(this.cam.frame)) {
      st.data = st.gal;
      if (this.cpu.stars && this.cpu.stars.data === st.gal) return;
    } else {
      // AU from the host at the reference epoch, AU/yr relative to the host: pos + vel * dt is then the star seen from the host at any date
      const hi = this.cam.host.idx, ok = hi >= 0 && hi < st.n;
      const host = ok ? { pos: [st.pos0[3 * hi], st.pos0[3 * hi + 1], st.pos0[3 * hi + 2]], vel: [st.vel[3 * hi], st.vel[3 * hi + 1], st.vel[3 * hi + 2]] } : { pos: this.cam.host.pc, vel: [0, 0, 0] };
      st.data = systemStarData(st.gal, st.pos0, st.vel, st.n, host, AU_PER_PC);
    }
    this._put('stars', st.data, st.n);
  }
  /**
   * The stars' date: u_dtYears from the clock, the camera host's position at that date (a system frame sits on its host star), and the hosted records
   * following a host that moved more than a sky-year since the last refresh.
   */
  _setStarDate() {
    const dt = dtYearsOf(this.clock.jd);
    if (dt === this._dtYears) return;
    this._dtYears = dt; this._motionNo++; this._pickSig = ''; this._near = null;
    if (this.cam && this.cam.frame === 'system' && this.st.n && this.cam.host.idx < this.st.n && this.st.meta[this.cam.host.idx] && this.st.meta[this.cam.host.idx].key === this.cam.host.key) {
      this.cam.host = { ...this.cam.host, pc: this._starPc(this.cam.host.idx) };
    }
    this._refreshHosts(false);
  }
  /** Star i's position in pc at the clock's date (pos0 + vel * dt, in doubles). */
  _starPc(i) { return starPosNow(this.st.pos0, this.st.vel, i, this._dtYears); }
  /** The live position array (3 doubles a star) at the clock's date: recomputed on demand, only when the date moved since the last call. */
  _pos() {
    const st = this.st;
    if (st.posDt !== this._dtYears || this._posStale) {
      const t0 = performance.now();
      livePositions(st.pos0, st.vel, st.n, this._dtYears, st.pos); st.posDt = this._dtYears; this._posStale = false;
      this._spos[this._sposK] = performance.now() - t0; this._sposK = (this._sposK + 1) % MPERF_N; if (this._sposN < MPERF_N) this._sposN++;
    }
    return st.pos;
  }
  /**
   * Hosted records (exoplanet systems, black-hole companions) follow their moving host: the store re-places them from the resolver's current positions
   * when the clock has moved more than HOST_REFRESH_YEARS since the last refresh, and on settle (force). Returns true when it ran.
   */
  _refreshHosts(force = false) {
    if (!this.st.n) return false;
    const dt = this._dtYears;
    if (!force && Math.abs(dt - this._hostDt) <= HOST_REFRESH_YEARS) return false;
    this._hostDt = dt; this._pos();
    if (this.cam.frame === 'system') { const i = this._starIdx(this.cam.host.key); if (i >= 0) this.cam.host = { ...this.cam.host, idx: i, pc: this._starPc(i) }; }
    this.store.refreshHosts();
    this._ver++; this._pickSig = ''; this._near = null;
    this._refreshObjectBuffers();
    return true;
  }
  _starKey(i) { return this.st.meta[i].key; }
  /** Index of the star with this schema id ('ss:sun', 'gdr3:…', 'hip:…', or an archive host's id), or -1 when it is not loaded. */
  _starIdx(key) { const i = this._keyIdx.get(key); return i === undefined ? -1 : i; }
  _starSel(i) { return { kind: 'star', id: this._starKey(i), idx: i }; }
  _starName(i) {
    const m = this.st.meta[i], s = this.sys.get(m.key);
    if (s && s.payload && s.payload.name) return s.payload.name;
    return m.name || (m.kind === 'gaia' ? (/^Gaia/i.test(m.id) ? m.id : `Gaia DR3 ${m.id}`) : m.kind === 'obj' ? m.id : `HIP ${m.hip}`);
  }
  _modelFor(i) {
    let md = this.models.get(i);
    if (md) return md;
    const m = this.st.meta[i], s = this.sys.get(m.key), system = s && s.payload ? s.payload : undefined;
    const distPc = m.kind === 'sun' ? 0 : Math.hypot(...this._starPc(i));
    if (m.kind === 'sun') md = starModel({ kind: 'sun', system });
    // A star that hosts planets has an archive star record too. Per row (Teff, radius, luminosity, mass, age) the stronger tier wins,
    // so TRAPPIST-1 shows the archive's Teff and radius (catalogue) instead of this page's colour-based guesses (inferred).
    else if (m.kind === 'gaia') md = starModel({ system: mergeStarSystem(system, this.store.starRecord(m.key)), absG: m.abs, bpRp: m.bp, distPc, kind: 'gaia' });
    // An archive host: its physical rows are the record's props (tier and src kept); a Gaia payload, once fetched, is merged row by row. The BP-RP estimate only colours the point, so it is not passed here: it would read as measured.
    else if (m.kind === 'obj') md = starModel({ system: system ? mergeStarSystem(system, m.rec) : { values: starValuesFromRecord(m.rec), notes: [] }, absG: m.abs, distPc: m.d, kind: 'obj' });
    else md = starModel({ absG: m.abs, bpRp: m.bp, distPc: m.d, name: m.name, kind: 'ctx' });
    this.models.set(i, md);
    return md;
  }
  /** The system payload for a star (fetched once, cached): { state: 'loading' | 'ok' | 'error', payload, error }. Null for stars with none. */
  _system(i) {
    const m = this.st.meta[i];
    // Gaia sources (loaded, or archive hosts with a gdr3 id) have an /api/system payload; the context stars and other archive hosts do not
    const sid = m.kind === 'sun' ? 'sun' : m.kind === 'gaia' ? m.id : m.kind === 'obj' && m.id.startsWith('gdr3:') ? m.id.slice(5) : null;
    if (sid === null) return null;
    const key = m.key;
    let s = this.sys.get(key);
    if (s) return s;
    s = { state: 'loading', payload: null, error: null };
    this.sys.set(key, s);
    getSystem(sid).then((p) => { s.state = 'ok'; s.payload = p; }, (e) => { s.state = 'error'; s.error = e.message || String(e); })
      .finally(() => { const j = this._starIdx(key); if (j >= 0) this.models.delete(j); this._cardSig = ''; });
    return s;
  }

  // ------------------------------------------------------------------ scenes and camera
  _startCam(scene) {
    const { ra, dec } = this.target;
    const { yaw, pitch: p0 } = M.yawPitchFromDir(M.radecToXyz(ra, dec, 1));
    const pitch = clamp(p0, -1.5, 1.5);                         // same limit as mouse look: up = +z must not be parallel to the view
    if (scene === 'solar' && this.store.hasSolar) {
      // Near Earth, a little sunward and above the ecliptic, looking at it: the Moon, the Sun's glare and the orbits in view.
      const e = this._earthAu() || [1, 0, 0], eps = M.OBLIQUITY_DEG * D2R;
      const nep = [0, -Math.sin(eps), Math.cos(eps)];
      const toSun = M.norm(e.map((v) => -v)), side = M.norm(M.cross(nep, toSun));
      const off = M.norm([0, 1, 2].map((k) => 0.5 * toSun[k] + 0.8 * side[k] + 0.3 * nep[k]));
      const pos = [0, 1, 2].map((k) => e[k] + 0.004 * off[k]);
      const v = M.yawPitchFromDir(sub3(e, pos));
      return F.makeCam({ frame: 'system', host: SUN_HOST, pos, yaw: v.yaw, pitch: clamp(v.pitch, -1.5, 1.5), speed: 0.002 });
    }
    return F.makeCam({ pos: [0, 0, 0], yaw, pitch, speed: F.rangeOf('galaxy').speed, disarm: SUN_HOST.key });
  }
  setScene(name) {
    if (name === 'solar' && !this.store.hasSolar) return;
    if (this._outro) return;                                    // leaving the page: the camera is on its way out
    this._takeOver();
    this.ap = null; this.sel = null; this.hover = null; this.card.hidden = true; this._cardT = 0;
    this.cam = this._startCam(name);
    this._applyTime(true);                                      // the new frame's host is evaluated at the clock's date
    this._syncStarFrame(); this._ver++; this._pickSig = ''; this._near = null;
    this._refreshObjectBuffers();
    this.hooks.onScene(this.scene);
  }
  toggleScene() { this.setScene(this.scene === 'stars' ? 'solar' : 'stars'); }
  resetView() { this.setScene(this.scene); }
  setEvidence(on) {
    this.evidence = !!on; this._cardSig = ''; this._ver++; this._pickSig = ''; this._near = null; this._xhT = -1e9;
    // the group-member line-of-sight spread (section 19.3.4) follows the flag: the store re-points its placements here, before anything reads them (visibleObjects would do it
    // too); the entries, points, lines, groups and the pick cache are rebuilt from them, and the picks, labels, card, crosshair, Go there and trips read the same placements
    this.store.setEvidence(this.evidence);
    this._refreshObjectBuffers();
    this.hooks.onEvidence(this.evidence);
  }
  toggleEvidence() { this.setEvidence(!this.evidence); }
  /** T: auto-throttle (speed follows the distance to the nearest surface) or the old fixed speed. */
  toggleAutoSpeed() {
    if (this.autoSpeed) { const r = F.rangeOf(this.cam.frame); this.cam.speed = clamp(this._cruise(), r.min, r.max); }   // carry the current speed over
    this.autoSpeed = !this.autoSpeed;
    this._hudT = 0;
  }

  // ------------------------------------------------------------------ controls
  _key(e, down) {
    const code = e.code;
    if (!down) { this.keys.delete(code); return; }
    if (e.metaKey) return;
    if (e.ctrlKey || e.altKey) return;                          // leave Ctrl+F, Ctrl+R and friends alone
    if (this._outro) return;                                    // leaving the page: no more steering
    this._takeOver();
    // Space and Enter press the focused button of a panel that owns its keys (the layers panel); flying keys still work there.
    const t = e.target;
    if ((code === 'Space' || code === 'Enter') && t && t.closest && t.closest('[data-own-keys]')) return;
    if (MOVE_KEYS.has(code)) { this.keys.add(code); this.ap = null; e.preventDefault(); return; }
    if (e.repeat) { if (code === 'Tab') e.preventDefault(); return; }
    if (code === 'Tab') { e.preventDefault(); this.toggleScene(); return; }
    if (code === 'KeyH') { this.resetView(); return; }
    if (code === 'KeyE') { this.toggleEvidence(); return; }
    if (code === 'KeyG') { this._goFromCrosshair(); return; }
    if (code === 'KeyT') { this.toggleAutoSpeed(); return; }
    if (code === 'Escape') {
      if (this.ap) this.ap = null;
      else if (!this.locked && this.sel) { this.sel = null; this._cardSig = ''; }
      return;
    }
    if (code === 'BracketLeft' || code === 'BracketRight') {
      this.limit = clamp(this.limit + (code === 'BracketRight' ? 0.5 : -0.5), LIMIT_MIN, LIMIT_MAX);
    }
  }
  _rel(e) { const r = this.canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
  _lock() {
    const c = this.canvas;
    if (!c.requestPointerLock) return;
    try { const p = c.requestPointerLock(); if (p && p.catch) p.catch(() => {}); } catch (_) { /* not allowed here */ }
  }
  _lockChange() {
    this.locked = document.pointerLockElement === this.canvas;
    this.canvas.classList.toggle('locked', this.locked);
    this.hover = null;
  }
  _pdown(e) {
    if (this._outro) return;
    this._takeOver();
    if (e.pointerType === 'touch') {
      const p = this._rel(e);
      this.touch.set(e.pointerId, { x: p.x, y: p.y, moved: 0 });
      this.pinch = null;
      try { this.canvas.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
      return;
    }
    if (e.button !== 0 || this.locked) return;
    const p = this._rel(e), hit = this._pickAt(p.x, p.y, PICK_PX);
    if (hit) this._select(hit);        // a click on an object selects it; the pointer stays free
    else this._lock();                 // a click on empty sky starts flying
  }
  _pmove(e) {
    if (e.pointerType === 'touch') {
      const t = this.touch.get(e.pointerId); if (!t) return;
      const p = this._rel(e), dx = p.x - t.x, dy = p.y - t.y;
      t.x = p.x; t.y = p.y; t.moved += Math.hypot(dx, dy);
      if (this.touch.size === 1) this._look(dx, dy);
      else if (this.touch.size === 2) {
        const [a, b] = [...this.touch.values()], d = Math.hypot(a.x - b.x, a.y - b.y);
        if (this.pinch !== null) this._dolly((d - this.pinch) * 0.02);   // spread fingers = forward
        this.pinch = d;
      }
      return;
    }
    if (!this.locked) this.hover = this._rel(e);
  }
  _pup(e) {
    if (e.pointerType !== 'touch') return;
    const t = this.touch.get(e.pointerId);
    this.touch.delete(e.pointerId); this.pinch = null;
    if (t && t.moved < 8 && this.touch.size === 0) { const hit = this._pickAt(t.x, t.y, PICK_PX); if (hit) this._select(hit); else { this.sel = null; this._cardSig = ''; } }
  }
  _look(dx, dy) {
    const cam = this.cam; if (!cam || this.ap) return;
    const s = this.fov * D2R * 0.008;                        // radians per pixel, scaled to the field of view
    cam.yaw -= dx * s;
    cam.pitch = clamp(cam.pitch - dy * s, -1.5, 1.5);
  }
  _dolly(amount) {
    const cam = this.cam, f = M.dirFromYawPitch(cam.yaw, cam.pitch);
    for (let i = 0; i < 3; i++) cam.pos[i] += f[i] * amount * this._cruise();
  }
  _wheel(e) {
    e.preventDefault();
    const cam = this.cam, r = F.rangeOf(cam.frame);
    const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
    const k = Math.exp(-dy * 0.0015);                         // logarithmic: equal steps, equal ratios
    if (this.autoSpeed) this.throttle = clamp(this.throttle * k, THROTTLE.min, THROTTLE.max);
    else cam.speed = clamp(cam.speed * k, r.min, r.max);
    this._hudT = 0;
  }
  _step(dt) {
    const cam = this.cam; if (!cam || dt <= 0 || this.ap) return;
    const k = this.keys, boost = k.has('ShiftLeft') || k.has('ShiftRight') ? 10 : 1;
    const f = M.dirFromYawPitch(cam.yaw, cam.pitch), r = M.norm(M.cross(f, Z_UP));
    const w = [0, 0, 0];
    const add = (v, s) => { for (let i = 0; i < 3; i++) w[i] += v[i] * s; };
    if (k.has('KeyW') || k.has('ArrowUp')) add(f, 1);
    if (k.has('KeyS') || k.has('ArrowDown')) add(f, -1);
    if (k.has('KeyD') || k.has('ArrowRight')) add(r, 1);
    if (k.has('KeyA') || k.has('ArrowLeft')) add(r, -1);
    if (k.has('KeyR') || k.has('Space')) add(Z_UP, 1);
    if (k.has('KeyF')) add(Z_UP, -1);
    const len = Math.hypot(w[0], w[1], w[2]);
    const target = len > 1e-9 ? w.map((v) => (v / len) * this._cruise() * boost) : [0, 0, 0];
    const a = 1 - Math.exp(-dt * 8);                       // velocity eases toward the target: no hard starts or stops
    for (let i = 0; i < 3; i++) { cam.vel[i] += (target[i] - cam.vel[i]) * a; cam.pos[i] += cam.vel[i] * dt; }
    if (cam.frame === 'system') {                           // never inside a body: stop at its shell, keep the sliding part
      const sp = this._nearBody().spheres;
      if (sp.length) cam.pos = keepOutside(cam.pos, sp);
    }
  }
  /** Free-flight cruise speed in frame units per second (before Shift): fixed, or throttle x distance to the nearest surface. */
  _cruise() {
    const cam = this.cam;
    if (!this.autoSpeed) return cam.speed;
    const u = F.unitsPerPc(cam), a = F.levelOf(cam.frame).autoPc;
    return autoThrottleSpeed(this._nearBody().dAhead, this.throttle, { min: a.min * u, max: a.max * u });
  }
  /**
   * The nearest surface to the camera, in frame units, cached per frame: { name, d, dAhead, spheres, starPc }. Unhosted frames: stars (while they are drawn,
   * galaxyFade > 0) and galaxies (galaxySurfacePc), in this frame's units, so the speed is one function of the scene on both sides of the 40 / 60 kpc switch;
   * starPc is the nearest star's surface in pc. System frame: the host, the Sun's planets and any other star. d is the plain nearest surface (the HUD shows it).
   * dAhead is what the auto-throttle uses: each surface's distance divided by headingWeight(angle from where you look),
   * so a star beside or behind you counts as farther, and you do not crawl past every star on the way to a faraway one
   * (stars farther than NEAR_PC count only when your path runs close to them, see corridorDistance).
   * Both frames use the same measure, so the speed is continuous across a frame switch. spheres (system frame only):
   * bodies to keep out of, { c, r } in frame units. The star the camera started in (disarmed) counts as at least
   * LEAVE_PC away for dAhead, so starting at the Sun is not a standstill.
   */
  _nearBody() {
    if (this._near && this._nearNo === this._frameNo) return this._near;
    const cam = this.cam, st = this.st, sys = cam.frame === 'system', u = F.unitsPerPc(cam), p = this._pos(), spheres = [];
    const w = F.worldPc(cam), host = sys ? cam.host.idx : -1, r2 = NEAR_PC * NEAR_PC, f = M.dirFromYawPitch(cam.yaw, cam.pitch);
    if (cam.disarm && (!this._disarmIdx || this._disarmIdx.key !== cam.disarm)) {
      this._disarmIdx = { key: cam.disarm, idx: this._starIdx(cam.disarm) };
    }
    const dis = cam.disarm && this._disarmIdx ? this._disarmIdx.idx : -1;
    let raw = { name: null, d: Infinity }, ahead = Infinity;
    const eat = (name, d, dx, dy, dz, dist, floorD) => {       // d: surface distance, (dx,dy,dz): vector to the centre, dist: its length
      if (name !== undefined && d < raw.d) raw = { name, d };   // name undefined: counts for dAhead only
      const c = dist > 0 ? (dx * f[0] + dy * f[1] + dz * f[2]) / dist : 1;
      const e = Math.max(d, floorD || 0) / headingWeight(c);
      if (e < ahead) ahead = e;
    };
    let bi = -1, b2 = Infinity, ei = -1, e2 = Infinity, starPc = Infinity;
    const starsOn = sys || galaxyFade(cam) > 0;                // beyond 40 kpc the stars are not drawn, so they are not surfaces either (section 18.5.1)
    for (let i = 0; starsOn && i < st.n; i++) {
      if (i === host) continue;
      const dx = p[3 * i] - w[0], dy = p[3 * i + 1] - w[1], dz = p[3 * i + 2] - w[2], d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < b2) { b2 = d2; bi = i; }
      if (i === dis && !sys) continue;                         // handled below, with its floor
      // Stars beyond NEAR_PC brake you only if your path runs close to them (corridorDistance: interstellar cruising);
      // nearer ones use the gentle heading weight, the same one the host and planets use in the system frame, so the
      // speed stays continuous across the frame switch. (All in pc here: these are galaxy-frame star positions.)
      const dd = Math.sqrt(d2), along = dx * f[0] + dy * f[1] + dz * f[2];
      const e = d2 >= r2 ? corridorDistance(along, dd) : dd / headingWeight(dd > 0 ? along / dd : 1);
      if (e < e2) { e2 = e; ei = i; }
      if (sys && d2 < r2) {                                   // other stars close by, to keep out of
        const rAu = this._modelFor(i).radiusAu;
        spheres.push({ c: F.toSystemPos(this._starPc(i), cam.host.pc), r: rAu, idx: i });
      }
    }
    const rPcOf = (i, d2) => (d2 < r2 ? this._modelFor(i).radiusAu / AU_PER_PC : 0);
    if (sys) {
      for (const sp of spheres) {                             // the nearby stars, in AU
        const dx = sp.c[0] - cam.pos[0], dy = sp.c[1] - cam.pos[1], dz = sp.c[2] - cam.pos[2], dist = Math.hypot(dx, dy, dz);
        eat(this._starName(sp.idx), Math.max(0, dist - sp.r), dx, dy, dz, dist);
      }
      const rAu = this._modelFor(host).radiusAu, dist = Math.hypot(...cam.pos);
      spheres.push({ c: [0, 0, 0], r: rAu });
      eat(this._starName(host), Math.max(0, dist - rAu), -cam.pos[0], -cam.pos[1], -cam.pos[2], dist);
      for (const e of this._vis) {                            // the kinds that collide (planets, the Moon) in this system
        if (!e.spec.collide || !e.sysAu) continue;
        const rObj = e.spec.arriveAu(e.o), c = e.sysAu;
        spheres.push({ c, r: rObj });
        const dx = c[0] - cam.pos[0], dy = c[1] - cam.pos[1], dz = c[2] - cam.pos[2], dist2 = Math.hypot(dx, dy, dz);
        eat(e.o.name, Math.max(0, dist2 - rObj), dx, dy, dz, dist2);
      }
    } else {
      if (bi >= 0) {
        // Fetch the nearest star's Gaia parameters well before you arrive (within 0.5 pc), so a star you fly to yourself
        // gets its catalogue radius and Teff, not the colour-based guess. Cached; a no-op after the first call.
        if (b2 < 0.25) this._system(bi);
        const dx = p[3 * bi] - w[0], dy = p[3 * bi + 1] - w[1], dz = p[3 * bi + 2] - w[2], dist = Math.sqrt(b2);
        raw = { name: this._starName(bi), d: Math.max(0, dist - rPcOf(bi, b2)) };
        starPc = raw.d;
      }
      if (ei >= 0) {
        const dx = p[3 * ei] - w[0], dy = p[3 * ei + 1] - w[1], dz = p[3 * ei + 2] - w[2], dist = Math.hypot(dx, dy, dz);
        eat(undefined, Math.max(0, dist - rPcOf(ei, dist * dist)), dx, dy, dz, dist);
      }
      if (dis >= 0 && starsOn) {
        const dx = p[3 * dis] - w[0], dy = p[3 * dis + 1] - w[1], dz = p[3 * dis + 2] - w[2], dist = Math.hypot(dx, dy, dz);
        eat(undefined, Math.max(0, dist - rPcOf(dis, dist * dist)), dx, dy, dz, dist, F.LEAVE_PC);
      }
      // Galaxies and the Milky Way are surfaces in both unhosted frames (galaxySurfacePc; direction-only ones have no distance and are not surfaces).
      for (const e of this._visAll) {
        if (e.kind !== 'galaxy' || !e.galPc) continue;
        const dx = e.galPc[0] - w[0], dy = e.galPc[1] - w[1], dz = e.galPc[2] - w[2], dist = Math.hypot(dx, dy, dz), d = galaxySurfacePc(e.o, dist);
        if (Number.isFinite(d)) eat(e.o.name, d, dx, dy, dz, dist);
      }
      // everything above is in parsecs: this frame's units are 1 / unitsPerPc of that (Mpc in the cosmos frame), the HUD and the throttle read them
      raw = { name: raw.name, d: raw.d * u }; ahead *= u;       // (starPc stays in pc)
    }
    this._near = { name: raw.name, d: raw.d, dAhead: ahead, u, spheres, starPc }; this._nearNo = this._frameNo;
    return this._near;
  }

  // ------------------------------------------------------------------ autopilot
  /**
   * A selection -> what the autopilot needs. Stars: { type 'star', idx, pc, rAu, name }. Objects (from the store, so it also works
   * from another frame): { type 'object', host, pos (AU in the host's frame), rAu, name }. Groups: { type 'group', host, pc, name }.
   */
  _resolve(sel) {
    if (!sel) return null;
    if (sel.kind === 'star') {
      if (!this.st.meta[sel.idx]) return null;
      const md = this._modelFor(sel.idx);
      return { type: 'star', idx: sel.idx, pc: this._starPc(sel.idx), rAu: md.radiusAu, name: this._starName(sel.idx) };
    }
    if (sel.kind === 'group') {
      const host = String(sel.id).replace(/^group:/, ''), g = this._groups[host];
      return g ? { type: 'group', host, pc: g.pcPos, name: g.name } : null;
    }
    const o = this.store.get(sel.id), pl = o && this.store.placement(sel.id), spec = o && kindSpec(o.kind);
    // a cluster (go 'fly-galaxy'): { type: 'galaxy', pc, stopPc (spec.arrivePc, 2 x r50), name }, a trip in galaxy parsecs
    if (o && spec && spec.go === 'fly-galaxy' && !o.host && pl && pl.galPc) return { type: 'galaxy', pc: pl.galPc, stopPc: spec.arrivePc(o), name: o.name, o };
    if (!o || !spec || !pl || !pl.sysAu) return null;
    return { type: 'object', host: this.store.resolveHost(o.host), pos: pl.sysAu, rAu: spec.arriveAu(o), name: o.name, o };   // host: the key the camera's frame carries
  }
  _inSun() { return this.cam.frame === 'system' && this.cam.host.key === SUN_HOST.key; }
  _inHost(hostId) { return this.cam.frame === 'system' && this.cam.host.key === hostId; }
  _goFromCrosshair() {
    const px = (GO_DEG * D2R) * this.pxPerRad;
    this._go(this._pickAt(this.cssW / 2, this.cssH / 2, px) || this.sel);
  }
  /** What "Go there" does for this selection (see planGo): { type: 'star' | 'fly' | 'solar-scene' | 'via-host' | 'fly-galaxy' | 'look', hostId?, dir? }. */
  _planFor(sel) {
    const cam = this.cam;
    const target = sel.kind === 'star' ? { kind: 'star' } : sel.kind === 'group' ? { kind: 'group', id: sel.id } : { kind: sel.kind, id: sel.id, host: (this.store.get(sel.id) || {}).host };
    return planGo(target, { camFrame: cam.frame, camHostKey: cam.host ? cam.host.key : null, resolveHost: (h) => this.store.resolveHost(h),
      placement: (id) => this.store.placement(id), get: (id) => this.store.get(id) });   // get: a galaxy's own record (the Milky Way's face-on flight, a direction-only galaxy's turn)
  }
  /** A via-host trip whose host star is not in the star list cannot start (the card's button says so). */
  _hostMissing(plan) { return plan.type === 'via-host' && this._starIdx(plan.hostId) < 0; }
  _go(sel) {
    if (!sel) return;
    const plan = this._planFor(sel);
    if (plan.type === 'star') this._goStar(sel, null);
    else if (plan.type === 'look') this._lookAt(plan.dir, sel);
    else if (plan.type === 'fly') this._flyTo(sel);
    else if (plan.type === 'solar-scene') {
      this.setScene('solar');
      if (this.scene !== 'solar' || sel.kind === 'group') return;
      if (sel.kind === 'sun') { this.sel = this._starSel(0); this._cardSig = ''; this._goStar(this.sel, null); return; }   // in its own frame the Sun is star 0
      this.sel = sel; this._cardSig = ''; this._cardT = 0;      // setScene cleared it: keep the target's card pinned
      this._refreshVisible(); this._refreshGroups();
      this._flyTo(sel);
    } else if (plan.type === 'via-host') {
      const idx = this._starIdx(plan.hostId);                   // the resolved host; not loaded: nothing to fly to (the card disables the button)
      if (idx >= 0) this._goStar(this._starSel(idx), sel);       // the host star first; on arrival the trip to the object starts
    }
    else if (plan.type === 'fly-galaxy') this._goGalaxy(sel);
    else if (plan.type === 'fly-point') this._goPoint(sel, plan);
  }
  /**
   * A trip to a point in world parsecs that ends looking at another (the Milky Way: MW_GO_PC above its centre along the north Galactic pole, looking down at
   * it, so it ends in the cosmos frame). The position runs on the same Autopilot as the other trips and crosses the frame switch the same way; the view turns
   * from the direction of travel to the direction of plan.lookAtPc as the trip progresses, so it arrives face-on. It stops FLY_POINT_STOP_PC short of the point.
   */
  _goPoint(sel, plan) {
    const cam = this.cam, obj = new Autopilot();
    obj.start({ from: F.worldPc(cam), fromDir: M.dirFromYawPitch(cam.yaw, cam.pitch), to: plan.pc, stopAt: FLY_POINT_STOP_PC });
    this.ap = { obj, sel, type: 'point', plan, then: null, unitsPerPc: 1 };
    cam.vel = [0, 0, 0];
  }
  /**
   * A trip to a cluster's centre in galaxy parsecs, stopping at spec.arrivePc (2 x r50) from it, retargeted each frame like the star
   * trip. It runs in world parsecs, so it carries on across a star's system frame if the path enters one.
   */
  _goGalaxy(sel) {
    const t = this._resolve(sel), cam = this.cam;
    if (!t || t.type !== 'galaxy') return;
    const obj = new Autopilot();
    obj.start({ from: F.worldPc(cam), fromDir: M.dirFromYawPitch(cam.yaw, cam.pitch), to: t.pc, stopAt: Math.max(t.stopPc, 1e-6) });
    this.ap = { obj, sel, type: 'galaxy', then: null, unitsPerPc: 1 };
    cam.vel = [0, 0, 0];
  }
  /** The star trip, run in galaxy parsecs (doubles keep the last few AU exact), so crossing into the star's system frame needs no restart. */
  _goStar(sel, then) {
    const t = this._resolve(sel), cam = this.cam;
    if (!t || t.type !== 'star') return;
    const obj = new Autopilot();
    obj.start({ from: F.worldPc(cam), fromDir: M.dirFromYawPitch(cam.yaw, cam.pitch), to: t.pc, stopAt: arrivalDistance(t.rAu) / AU_PER_PC });
    this.ap = { obj, sel, type: 'star', then, unitsPerPc: 1 };
    cam.vel = [0, 0, 0];
  }
  /** An in-frame trip to an object of the camera's system, in AU, retargeted each frame. */
  _flyTo(sel) {
    const t = this._resolve(sel), cam = this.cam;
    if (!t || t.type !== 'object' || !this._inHost(t.host)) return;
    const obj = new Autopilot();
    obj.start({ from: cam.pos.slice(), fromDir: M.dirFromYawPitch(cam.yaw, cam.pitch), to: t.pos, stopAt: arrivalDistance(t.rAu) });
    this.ap = { obj, sel, type: 'object', host: t.host, then: null, unitsPerPc: AU_PER_PC };
    cam.vel = [0, 0, 0];
  }
  /**
   * "Turn to it" (a direction-only target, plan type 'look'): the camera turns to face dir over LOOK_TURN_S (at once with reduced motion).
   * Position, velocity and speed are untouched. Yaw and pitch are eased separately (the camera has no roll), yaw the short way round.
   */
  _lookAt(dir, sel) {
    const cam = this.cam, to = M.yawPitchFromDir(dir), instant = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    let dy = to.yaw - cam.yaw;
    dy -= Math.round(dy / (2 * Math.PI)) * 2 * Math.PI;
    this.ap = { type: 'look', sel, yaw0: cam.yaw, dYaw: dy, pitch0: cam.pitch, pitch1: clamp(to.pitch, -1.5, 1.5), s: instant ? 1 : 0, dur: LOOK_TURN_S };
    if (instant) this._stepLook(0);
  }
  _stepLook(dt) {
    const ap = this.ap, cam = this.cam;
    ap.s = Math.min(1, ap.s + dt / ap.dur);
    const e = ease(ap.s);
    cam.yaw = ap.yaw0 + ap.dYaw * e; cam.pitch = ap.pitch0 + (ap.pitch1 - ap.pitch0) * e;
    if (ap.s >= 1) this.ap = null;
  }
  _stepAutopilot(dt) {
    const ap = this.ap, cam = this.cam; if (!ap) return;
    if (ap.type === 'look') { this._stepLook(dt); return; }
    const world = WORLD_TRIPS.has(ap.type);                            // trips in world parsecs: they cross frame switches
    if (!world && !this._inHost(ap.host)) { this.ap = null; return; }   // left the object's system
    // a point flight has a fixed target: its arrival speed is that of a galaxy trip stopping that far out
    const t = ap.type === 'point' ? { type: 'galaxy', stopPc: Math.hypot(...ap.plan.pc.map((v, i) => v - ap.plan.lookAtPc[i])) } : this._resolve(ap.sel);
    if (!t) { this.ap = null; return; }
    if (ap.type === 'galaxy') ap.obj.retarget(t.pc);
    else if (ap.type !== 'star' && ap.type !== 'point') ap.obj.retarget(t.pos);
    const r = ap.obj.step(dt);
    if (ap.type === 'point') {                                         // turn from the direction of travel to the centre as the trip progresses
      const to = ap.plan.lookAtPc.map((v, i) => v - r.pos[i]), L = Math.hypot(...to);
      if (L > 0) r.dir = slerp(r.dir, to.map((v) => v / L), ease(ap.obj.s));
    }
    // world pc -> the camera's frame units: AU from the host in a system frame, otherwise parsecs times the level's units per parsec (Mpc in the cosmos frame)
    cam.pos = world ? (cam.frame === 'system' ? F.toSystemPos(r.pos, cam.host.pc) : r.pos.map((v) => v * F.unitsPerPc(cam))) : r.pos.slice();
    const v = M.yawPitchFromDir(r.dir);
    cam.yaw = v.yaw; cam.pitch = clamp(v.pitch, -1.5, 1.5); cam.vel = [0, 0, 0];
    if (r.done) { this.ap = null; this._arrived(t, ap.then); }
  }
  _arrived(t, then) {
    const cam = this.cam, upc = F.unitsPerPc(cam);
    const surfAu = this._surfaceAu(), r = F.rangeOf(cam.frame);
    // At a cluster (stopped 2 x r50 out) the nearest "surface" is a star, so a third of the stop distance is the comfortable pace.
    const hiPc = F.levelOf(cam.frame).autoPc.max;                     // the level's cap (1e8 pc/s out here), so a galaxy trip gets a speed that suits its size
    cam.speed = clamp(t.type === 'galaxy' ? suggestSpeed(t.stopPc * upc, upc, hiPc) : suggestSpeed(surfAu * (upc / AU_PER_PC), upc, hiPc), r.min, r.max);
    if (t.type === 'star' && cam.frame === 'system') this.hooks.onHud(this._hudData());
    // a chained trip (to an object of the star just reached): only once we are in that star's frame, and never to a group
    if (then && then.kind !== 'group' && t.type === 'star' && cam.frame === 'system' && cam.host.key === this._starKey(t.idx)) {
      this._refreshVisible(); this._refreshGroups();
      this.sel = then; this._cardSig = ''; this._cardT = 0;
      this._go(then);
    }
  }
  /** The sphere whose surface is nearest the camera: { name, au } (au = Infinity when in the galaxy frame). */
  _nearest() {
    const cam = this.cam;
    if (cam.frame !== 'system') return { name: null, au: Infinity };
    let best = { name: this._starName(cam.host.idx), au: Math.max(0, Math.hypot(...cam.pos) - this._modelFor(cam.host.idx).radiusAu) };
    for (const e of this._vis) {
      if (!e.spec.collide || !e.sysAu) continue;
      const au = Math.max(0, Math.hypot(...sub3(e.sysAu, cam.pos)) - e.spec.arriveAu(e.o));
      if (au < best.au) best = { name: e.o.name, au };
    }
    return best;
  }
  /** Distance from the camera to the nearest sphere surface, in AU (Infinity when there is none). */
  _surfaceAu() { return this._nearest().au; }
  /**
   * After a frame switch (prev: the frame the camera came from): the free-flight speed that suits the new surroundings, and the star buffer. Entering a
   * hosted level (a star's system) picks a speed from the nearest surface and fetches the star's system; every other switch carries the manual speed across
   * through the ratio of the levels' units per parsec (carrySpeed), clamped to the new range, so no switch jumps in speed.
   */
  _onFrameChange(kind, prev) {
    const cam = this.cam, to = F.levelOf(cam.frame), from = F.levelOf(prev);
    this._syncStarFrame(); this._ver++; this._pickSig = ''; this._near = null; this.hooks.onScene(this.scene);
    this._applyTime(true);                                        // a system frame's host is evaluated at the clock's date from now on (section 20.4)
    this._refreshObjectBuffers();                                 // the visible set and the per-host buffers depend on the frame and the host
    if (to.hosted) {
      this._system(cam.host.idx);
      cam.speed = clamp(suggestSpeed(this._surfaceAu(), to.perPc), to.range.min, to.range.max);
    } else cam.speed = carrySpeed(cam.speed, from.perPc, to.perPc, { ...to.range, floorPc: from.hosted ? 0.05 : 0 });   // 0.05 pc/s: leaving a system is not a crawl
    if (this.ap && !WORLD_TRIPS.has(this.ap.type)) this.ap = null;     // a trip inside a system ends when the camera leaves it
  }

  // ------------------------------------------------------------------ arriving from and leaving for a flat picture
  // The sphere and the frames view are flat pictures of the sky. Seen from the Sun, the 3D scene looks the same, so the
  // page opens on that picture (intro) and pulls into the patch (reveal), and before it goes it glides back to it (flatten).
  /** Vertical field of view (degrees) that shows longDeg across the canvas's longer side, the way the sphere measures it. */
  _flatFov(longDeg) {
    const a = (this.canvas.clientWidth || 1) / (this.canvas.clientHeight || 1);
    return a >= 1 ? 2 * Math.atan(Math.tan(longDeg * D2R / 2) / a) / D2R : longDeg;
  }
  /**
   * Opened from a flat picture that showed longDeg across its longer side: the camera holds at the Sun with that field,
   * so every star sits where the picture had it, until reveal() or endIntro(). Taking the controls ends it where it is.
   */
  intro(longDeg) {
    const c = this.cam;
    if (!(longDeg > 0) || c.frame !== 'galaxy') return;
    this._arrival = { long: longDeg, dir: M.dirFromYawPitch(c.yaw, c.pitch) };
    this._intro = { ...this._arrival, s: 0, end: 0, zref: 0, dur: INTRO_S, playing: false, glide: false };
    this.fov = this._flatFov(longDeg);
  }
  /** Taking the controls ends the arrival where it is, and a late reveal() no longer moves the camera. */
  _takeOver() { this._intro = null; this._arrival = null; if (this._snap) this._snap.fade = SNAP_DROP_S; }
  /** The camera is still holding on the flat picture, waiting for reveal(). */
  get introWaiting() { return !!this._intro && !this._intro.playing; }
  /**
   * The depth reveal, a dolly zoom: the field widens to the normal one while the camera moves along the view axis, so
   * stars at the reference distance keep their place on screen; nearer ones spread outward and farther ones draw in.
   * Needs the Gaia stars (their distances set the reference); without them the arrival just ends. When they come after
   * the opening picture has already widened (endIntro) and the controls are untouched, the camera glides from the Sun
   * to the same place instead.
   */
  reveal() {
    const a = this._arrival, c = this.cam;
    if (!a || c.frame !== 'galaxy' || (this._intro && this._intro.playing)) return;
    const st = this.st, d = [], f0 = this._flatFov(a.long);
    for (let i = 0; i < st.n; i++) if (st.meta[i].kind === 'gaia') d.push(Math.hypot(...this._starPc(i)));
    if (!d.length || f0 >= this.fovStars) { this._intro = null; this._arrival = null; return; }
    d.sort((x, y) => x - y);
    const zref = REVEAL_REF * d[d.length >> 1], end = zref * (1 - Math.tan(f0 * D2R / 2) / Math.tan(this.fovStars * D2R / 2));
    if (this._intro) Object.assign(this._intro, { zref, end, playing: true });
    else if (Math.hypot(...c.pos) < 1e-9) this._intro = { ...a, s: 0, zref, end, dur: INTRO_S, playing: true, glide: true, f0: this.fov };
    this._arrival = null;
  }
  /**
   * The picture the page was opened from (an <img> over the canvas, showing longDeg across its longer side), so the page
   * opens on what the sky showed rather than on the stars alone. It holds while the camera waits on the opening picture,
   * then follows the camera's field (the dolly zoom keeps it in place, widening at the Sun shrinks it) as it fades.
   */
  showSnap(el, longDeg) {
    if (!this._intro) { el.remove(); return; }
    this._snap = { el, long: longDeg, dir: this._intro.dir, a: 1, fade: SNAP_FADE_S };
  }
  /** The opening picture (or its overlay) is still on screen. */
  get introActive() { return !!(this._intro || this._snap); }
  _stepSnap(dt) {
    const sn = this._snap; if (!sn) return;
    const it = this._intro;
    if (!it || it.playing) sn.a -= dt / sn.fade;
    if (sn.a <= 0 || this.cam.frame !== 'galaxy') { sn.el.remove(); this._snap = null; return; }
    // the picture is the plane at the reference distance (at infinity before the Gaia stars set one)
    const p = this.cam.pos, cz = p[0] * sn.dir[0] + p[1] * sn.dir[1] + p[2] * sn.dir[2];
    const zref = sn.zref = (it && it.zref) || sn.zref || 0;
    const k = Math.tan(this._flatFov(sn.long) * D2R / 2) / Math.tan(this.fov * D2R / 2) * (zref > cz ? zref / (zref - cz) : 1);
    sn.el.style.transform = `scale(${k.toFixed(5)})`;
    sn.el.style.opacity = (sn.a * sn.a * (3 - 2 * sn.a)).toFixed(3);
  }
  /** Ends the opening picture without the reveal: the field eases out to the normal one from where the camera is. */
  endIntro() { this._intro = null; }
  _stepIntro(dt) {
    const it = this._intro; if (!it) return;
    if (this.cam.frame !== 'galaxy') { this._intro = null; return; }
    const f0 = this._flatFov(it.long);
    if (!it.playing) { this.fov = f0; return; }
    it.s = Math.min(1, it.s + dt / it.dur);
    const e = ease(it.s);
    // a glide starts from the widened view: straight along the axis to where the dolly zoom would have ended
    const fov = it.glide ? lerpLog(it.f0, this.fovStars, e) : lerpLog(f0, this.fovStars, e);
    const cz = it.glide ? it.end * e : it.zref * (1 - Math.tan(f0 * D2R / 2) / Math.tan(fov * D2R / 2));
    this.cam.pos = it.dir.map((v) => v * cz); this.cam.vel = [0, 0, 0];
    this.fov = fov;
    if (it.s >= 1) this._intro = null;
  }
  /**
   * Leaving for a flat picture: back to the Sun, looking at the patch, while the field narrows to show longDeg across the
   * longer side, so the next page opens on the same picture. Resolves once there, and the camera holds until endFlatten().
   * Resolves at once in a star system, where there is no such picture to match.
   */
  flatten(longDeg, dur = FLATTEN_S) {
    this._intro = null; this._arrival = null; this._outro = null; this.ap = null; this.keys.clear(); this.hover = null;
    if (this._snap) { this._snap.el.remove(); this._snap = null; }
    if (this.locked && document.exitPointerLock) document.exitPointerLock();
    const c = this.cam;
    if (c.frame !== 'galaxy' || !this.running || !(longDeg > 0)) return Promise.resolve();
    const { ra, dec } = this.target, v = M.yawPitchFromDir(M.radecToXyz(ra, dec, 1));
    const d1 = M.dirFromYawPitch(v.yaw, clamp(v.pitch, -1.5, 1.5));
    return new Promise((done) => {
      this._outro = { p0: c.pos.slice(), d0: M.dirFromYawPitch(c.yaw, c.pitch), d1, f0: this.fov, long: longDeg, s: 0, dur, done };
    });
  }
  /** Back from the page this one handed over to (the browser kept it): the controls are free again. */
  endFlatten() { this._outro = null; }
  _stepOutro(dt) {
    const o = this._outro; if (!o) return;
    const c = this.cam, f1 = this._flatFov(o.long);
    o.s = Math.min(1, o.s + dt / o.dur);
    const e = ease(o.s), fov = lerpLog(o.f0, f1, e);
    // the reverse dolly: the distance follows the field so stars at the reference distance stay put (a plain glide when
    // the field is not narrowing)
    const t0 = Math.tan(o.f0 * D2R / 2), t1 = Math.tan(f1 * D2R / 2), tf = Math.tan(fov * D2R / 2);
    const g = o.f0 > f1 * 1.01 ? clamp((1 - t1 / tf) / (1 - t1 / t0), 0, 1) : 1 - e;
    c.pos = o.p0.map((v) => v * g); c.vel = [0, 0, 0];
    const v = M.yawPitchFromDir(slerp(o.d0, o.d1, e));
    c.yaw = v.yaw; c.pitch = clamp(v.pitch, -1.5, 1.5);
    this.fov = fov;
    if (o.s >= 1 && o.done) { const done = o.done; o.done = null; done(); }
  }

  // ------------------------------------------------------------------ time (sections 20.3, 20.10)
  /** Wall time to the clock, then the store to the clock's date when it changed. vNow is a virtual wall clock: no frame adds more than MAX_TICK_MS. */
  _stepTime(t) {
    this._vNow += this._vLast === null ? 0 : Math.min(t - this._vLast, MAX_TICK_MS);
    this._vLast = t;
    const r = this.clock.tick(this._vNow);
    this._setStarDate();
    if (r.changed || this._timeDirty || this.store.mjd !== this.clock.mjd) this._applyTime(false);
  }
  /**
   * Moves the store to the clock's date: the Sun's records always, plus the camera's system host. A moved store refills the point buffer in place, sends the
   * moving markers, labels and picks to the next frame (they read the live positions), and rebuilds what the date or a greyed flip changes (_onMoved).
   * force: evaluate even when the date is unchanged (a payload just ingested, or the camera entered another host's frame).
   */
  _applyTime(force) {
    this._setStarDate();
    const t0 = performance.now(), mjd = this.clock.mjd, hs = this._hostSet;
    this._timeDirty = false;
    if (!force && this.store.mjd === mjd) return;
    hs.clear(); hs.add(SUN_HOST.key);
    if (this.cam && this.cam.frame === 'system') hs.add(this.cam.host.key);
    const moved = this.store.setTime(mjd, { hosts: hs });
    if (moved) this._onMoved();
    const dt = performance.now() - t0;
    this._mperf[this._mperfK] = dt; this._mperfK = (this._mperfK + 1) % MPERF_N; if (this._mperfN < MPERF_N) this._mperfN++;
  }
  _onMoved() {
    this._motionNo++; this._pickSig = ''; this._near = null;
    // a record that crossed the edge of its valid range changes style everywhere (points, lines, markers, labels, the Evidence view): rebuild from the store
    const recs = this._movRecs, snap = this._greySnap;
    let flipped = false;
    for (let i = 0; i < recs.length; i++) { const g = recs[i].greyed ? 1 : 0; if (g !== snap[i]) { snap[i] = g; flipped = true; } }
    if (flipped) { this._ver++; this._refreshObjectBuffers(); return; }
    this._refillPoints();
    if (this._lineJd === null || Math.abs(this.clock.jd - this._lineJd) > LINE_REBUILD_DAYS) this._rebuildLines();
  }
  /** scene.perf: the cost of the motion path (setTime and the buffer refill) over the last MPERF_N moved frames, in ms (section 20.10 budget: 2 ms). */
  get perf() {
    const n = this._mperfN;
    const stat = (buf, k) => {
      if (!k) return { mean: 0, p95: 0, max: 0, n: 0 };
      const a = Array.from(buf.subarray(0, k)).sort((x, y) => x - y);
      return { mean: a.reduce((x, y) => x + y, 0) / k, p95: a[Math.min(k - 1, Math.floor(0.95 * k))], max: a[k - 1], n: k };
    };
    // motionMs: the store's setTime and buffer refill. starPosMs: the CPU star positions at a new date (picking, labels, near stars); the GPU side of star motion is one uniform.
    return { motionMs: stat(this._mperf, n), starPosMs: stat(this._spos, this._sposN) };
  }
  /** The status line's "Moving: ..." text: what moves in the current view, and on what evidence (motionSummary), counting what is beyond its range. */
  motionText() { return motionSummary(this.store.motionItems(this._visAll)).text; }

  // ------------------------------------------------------------------ cluster member stars (section 20.9, 20.17 item 4)
  /**
   * While a cluster with assets.members is selected: its member file is fetched once (cached per id; never on page load) and matched to the loaded star keys
   * (`gdr3:<id>`). Rings are drawn on the matches by _memberRings, and the card reads the counts (_membersCtx). Deselecting clears them.
   */
  _updateMembers() {
    const s = this.sel, o = s && s.kind === 'cluster' ? this.store.get(s.id) : null, id = o && o.assets && o.assets.members ? o.id : null, m = this._mem;
    if (id !== m.id) {
      Object.assign(m, { id, state: id ? 'loading' : 'none', file: null, list: null, solid: null, highlighted: 0, starVer: -1 });
      this._cardSig = '';
      if (id) this._loadMembers(o);
    }
    if (m.file && m.starVer !== this._starVer) this._matchMembers();
  }
  _loadMembers(o) {
    const id = o.id, ds = o.provenance && o.provenance.dataset;
    let p = this._memFiles.get(id);
    if (!p) {
      p = ds ? fetch(`./data/objects/${ds}/${o.assets.members}`).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
        .then((f) => { if (!f || !Array.isArray(f.members) || !/^space-maps\.cluster-members\//.test(f.format || '')) throw new Error('not a member file'); return f; })
        : Promise.reject(new Error('no dataset'));
      this._memFiles.set(id, p);
      p.catch(() => { if (this._memFiles.get(id) === p) this._memFiles.delete(id); });   // a failure is retried at the next selection
    }
    p.then((f) => { if (this._mem.id === id) { this._mem.file = f; this._mem.state = 'ok'; this._mem.starVer = -1; this._cardSig = ''; } },
      () => { if (this._mem.id === id) { this._mem.state = 'error'; this._cardSig = ''; } });
  }
  /** The member ids that are loaded stars: this._mem.list (star indices) and .solid (1 when the stored probability is 500 thousandths or more, i.e. Prob >= 0.5). */
  _matchMembers() {
    const m = this._mem, idx = [], solid = [];
    for (const row of m.file.members) {
      const i = this._keyIdx.get('gdr3:' + row[0]);
      if (i === undefined) continue;
      idx.push(i); solid.push(row[1] >= 500 ? 1 : 0);
    }
    m.list = Int32Array.from(idx); m.solid = Uint8Array.from(solid); m.highlighted = idx.length; m.starVer = this._starVer; this._cardSig = '';
  }
  /** The card's ctx.members for a cluster: { n, nP50, highlighted, src } | { loading: true } | { error }, or undefined without a member file. */
  _membersCtx(o) {
    if (!o.assets || !o.assets.members) return undefined;
    const m = this._mem;
    if (m.id !== o.id || m.state === 'loading') return { loading: true };
    if (m.state === 'error' || !m.file) return { error: 'could not be loaded' };
    return { n: m.file.n, nP50: m.file.n_p50, highlighted: m.highlighted, src: m.file.src };
  }
  /** marks (8 floats a point) plus a ring on each member star of the selected cluster: solid at probability >= 0.5, faint below. Catalogue data, so the Evidence view keeps them. */
  _memberRings(marks) {
    const m = this._mem, cam = this.cam;
    if (!m.list || !m.list.length || !(F.isHosted(cam.frame) || this._gf > 1e-3)) return marks;
    const o = this.store.get(m.id), c = o ? kindSpec(o.kind).color(o) : [1, 0.9, 0.7], host = cam.frame === 'system' ? cam.host.idx : -1, p = this._pos(), gf = this._gf;
    const out = new Float32Array(marks.length + 8 * m.list.length); out.set(marks);
    let k = marks.length;
    for (let j = 0; j < m.list.length; j++) {
      const i = m.list[j];
      if (i === host) continue;                                   // the host star is a sphere at the origin of its own frame
      const rel = F.relFromCam(cam, [p[3 * i], p[3 * i + 1], p[3 * i + 2]]);
      out[k] = rel[0]; out[k + 1] = rel[1]; out[k + 2] = rel[2]; out[k + 3] = -MEMBER_RING_PX; out[k + 4] = (m.solid[j] ? 0.9 : MEMBER_FAINT) * gf;
      out[k + 5] = c[0]; out[k + 6] = c[1]; out[k + 7] = c[2];
      k += 8;
    }
    return out.subarray(0, k);
  }

  // ------------------------------------------------------------------ frame loop
  start() {
    if (this.running || this.lost) return;
    this.running = true; this._last = 0;
    this._raf = requestAnimationFrame(this._frame);
  }
  _onLost(e) {
    e.preventDefault();
    this.lost = true; this.running = false; cancelAnimationFrame(this._raf);
    this.hooks.onLost(true);
  }
  _onRestored() {
    this.lost = false;
    this._initGL();
    for (const k of Object.keys(this.cpu)) this._upload(k);
    this.start();
    this.hooks.onLost(false);
  }
  _resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = this.canvas.clientWidth || 1, ch = this.canvas.clientHeight || 1;
    this.cssW = cw; this.cssH = ch; this.dpr = dpr;
    const w = Math.max(1, Math.round(cw * dpr)), h = Math.max(1, Math.round(ch * dpr));
    if (w !== this.canvas.width || h !== this.canvas.height) {
      this.canvas.width = w; this.canvas.height = h;
      this.labelsEl.width = w; this.labelsEl.height = h;
    }
    if (this.hdr && !this.hdr.resize(w, h)) { this.hdrBad = true; this._initGL(); for (const k of Object.keys(this.cpu)) this._upload(k); }
  }
  _matrices(dt) {
    const cam = this.cam;
    const L = F.levelOf(cam.frame), want = L.fov || this.fovStars;
    if (!this._intro && !this._outro) this.fov += (want - this.fov) * (dt > 0 ? 1 - Math.exp(-dt * 3) : 0);
    const dir = M.dirFromYawPitch(cam.yaw, cam.pitch);
    const aspect = this.canvas.width / this.canvas.height;
    this.R = M.lookRotation(dir, Z_UP);                          // rotation only: translation is subtracted before this
    this.vp = M.mul4(M.perspective(this.fov * D2R, aspect, L.near, L.far), this.R);
    this.tanY = Math.tan(this.fov * D2R / 2); this.tanX = this.tanY * aspect;
    this.pxPerRad = (this.cssH / 2) / this.tanY;
  }
  /**
   * Measured world-space speed (pc/s, smoothed) from the camera's movement; frame switches do not disturb it. SpeedTracker (scene3d-nav.js) keeps a speed below 1e-6 of the
   * recent peak (or of the flying autopilot's own peak) at 0, so the HUD says "turning" or "0 · cruise" instead of a speed in the last frames of a trip (section 19.3.6).
   */
  _trackSpeed(dt) {
    const o = this.ap && this.ap.type !== 'look' && this.ap.obj;           // the Autopilot of a trip (a look has none); its unitsPerPc turns its frame units into pc
    this.speedPc = this._spd.update(F.worldPc(this.cam), dt, o && o.active ? o.peakSpeed() / (this.ap.unitsPerPc || 1) : 0);
  }
  /** Stars within NEAR_PC of the camera: nearest first handled by stepFrame, all of them drawn exactly. */
  _scan() {
    const st = this.st, w = F.worldPc(this.cam), out = [], r2 = NEAR_PC * NEAR_PC, p = this._pos();
    if (this.cam.frame === 'cosmos') return out;                  // 60 kpc from the Sun: no star is near
    for (let i = 0; i < st.n; i++) {
      const dx = p[3 * i] - w[0], dy = p[3 * i + 1] - w[1], dz = p[3 * i + 2] - w[2], d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < r2) out.push({ idx: i, key: this._starKey(i), name: this._starName(i), pc: [p[3 * i], p[3 * i + 1], p[3 * i + 2]], distPc: Math.sqrt(d2) });
    }
    return out;
  }
  /** Brightest sprite intensity (v) in view: the host in a system frame, otherwise the brightest of the stars ahead. */
  _brightest(cands) {
    const cam = this.cam, st = this.st;
    let v = 0;
    const vOf = (i, distPc, rAu) => {
      if (distPc * AU_PER_PC < rAu * 1.05) return 0;              // inside the star: nothing to adapt to
      return M.spriteV(M.apparentMag(st.gal[SF * i + 3], distPc), this.limit);
    };
    if (cam.frame === 'system') {
      const i = cam.host.idx, d = Math.hypot(...cam.pos) || 1;
      const v = vOf(i, d / AU_PER_PC, this._modelFor(i).radiusAu);
      // Looking away from the host, its glare does not set the exposure (the eye adapts to what is in view).
      const dir = M.dirFromYawPitch(cam.yaw, cam.pitch), ang = Math.acos(clamp(-(cam.pos[0] * dir[0] + cam.pos[1] * dir[1] + cam.pos[2] * dir[2]) / d, -1, 1));
      const edge = Math.atan(Math.hypot(this.tanX, this.tanY)), out = (ang - edge) / 0.5;
      return out <= 0 ? v : Math.min(v, V_EXPO) * Math.max(0, 1 - out);
    }
    // The stars fade out with galaxyFade (20 to 40 kpc), so the exposure target scales their intensities by it and reaches the cosmos frame's value
    // (nothing bright in view: exposureFor(0) = 1) before the switch. From 40 kpc out there is nothing to scan.
    const gf = this._gf;
    if (!(gf > 0)) return 0;
    for (const c of cands) v = Math.max(v, vOf(c.idx, c.distPc, this._modelFor(c.idx).radiusAu));
    if (this._frameNo % 3 === 0 || !this.vScan) {                 // the full scan is the costly part: every third frame
      const dir = M.dirFromYawPitch(cam.yaw, cam.pitch), p = this._pos(), g = st.gal;
      let best = 0;
      for (let i = 0; i < st.n; i++) {
        const dx = p[3 * i] - cam.pos[0], dy = p[3 * i + 1] - cam.pos[1], dz = p[3 * i + 2] - cam.pos[2];
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < 1e-10 || d2 < NEAR_PC * NEAR_PC) continue;       // the near ones are handled above
        const dd = Math.sqrt(d2);
        if ((dx * dir[0] + dy * dir[1] + dz * dir[2]) / dd < 0.35) continue;
        const vv = M.spriteV(M.apparentMag(g[SF * i + 3], dd), this.limit);
        if (vv > best) best = vv;
      }
      this.vScan = Math.max(best, 1e-9);
    }
    return Math.max(v, this.vScan) * gf;
  }
  _frame(t) {
    if (!this.running) return;
    this._raf = requestAnimationFrame(this._frame);
    const rawMs = this._last ? t - this._last : 0;                // the real frame time, for the lensing fallback monitor
    const dt = this._last ? Math.min(0.05, (t - this._last) / 1000) : 0;
    this._last = t; this._t = t / 1000; this._frameNo++;
    this._resize();
    this._stepTime(t);                                           // the clock, and the store at its date (before the visible list: a greyed flip rebuilds it)
    this._refreshVisible();                                      // once per frame: reused by drawing, labels, picking and validity
    if (this._selOrbitKey() !== this._lineSel) this._rebuildLines();   // the selected small body's orbit appears and goes with the selection
    this._updateMembers();
    this._step(dt);
    this._stepAutopilot(dt);
    this._stepIntro(dt); this._stepSnap(dt);
    this._stepOutro(dt);
    this._trackSpeed(dt);
    let cands = this._scan();
    const prevFrame = this.cam.frame, sw = F.stepFrame(this.cam, cands);
    if (sw) { this._onFrameChange(sw, prevFrame); cands = this._scan(); }
    this._matrices(dt);
    this._gf = F.isHosted(this.cam.frame) ? 1 : galaxyFade(this.cam);   // 1 near the Sun, 0 from 40 kpc out (section 18.5.4)
    for (const e of this._visAll) { if (e.galaxyFade != null) e.galaxyFade = this._gf; else if (e.mwFade != null) e.mwFade = 1 - this._gf; }
    this._bb = this._billboards();                                // cluster, nebula and galaxy items; they also feed markers and picking; sets this._vis
    this._refreshGroups();
    // exposure: eased toward what the brightest thing in view needs
    this.expoTarget = M.exposureFor(this._brightest(cands));
    this.expo = dt > 0 ? M.easeExposure(this.expo, this.expoTarget, dt) : this.expoTarget;
    this._draw(cands, t);
    this._lensMonitor(rawMs);
    this._overlay(t);
  }
  /** Feeds the frame time to the weak-GPU monitor (section 22.6); on the switch the simplified look stays for the session, the card follows and the HUD says so once. */
  _lensMonitor(ms) {
    if (this._lensMon.simplified) return;
    lensMonitorStep(this._lensMon, ms, this._lensFrame.count > 0);
    if (!this._lensMon.simplified) return;
    this.lensSimplified = true; this._cardSig = ''; this._lensFrame = this._noLenses();
    this.hooks.onLensSimplified('lensing simplified for this device');
  }

  /**
   * The visible object entries for the camera's frame and host. They depend only on the layers, the evidence flag, the store and
   * the frame and host, all of which bump this._ver, so the list is rebuilt only then (a Kepler-field cone holds thousands).
   */
  _refreshVisible() {
    const cam = this.cam, sig = `${this._ver}|${cam.frame}|${cam.frame === 'system' ? cam.host.key : ''}`;
    if (sig === this._visSig) return;
    this._visSig = sig;
    // cam: in the galaxy frame the entries of kinds without a cosmos renderer carry galaxyFade (the Milky Way billboard 1 - galaxyFade); _frame refreshes them
    // every frame. _vis is _visAll until _billboards removes the supermassive black holes that are not resolved yet (smbhVisible).
    this._visAll = this._vis = visibleObjects(this.store, { layers: this.layers, evidence: this.evidence, frame: cam.frame, cam, inHost: (h) => cam.frame === 'system' && cam.host.key === h, pxPerRad: this.pxPerRad });
  }
  _refreshGroups() { this._groups = groupState(this.store, this._vis, this.cam, this.pxPerRad); }

  // ------------------------------------------------------------------ drawing
  _draw(cands, t) {
    const gl = this.gl, cam = this.cam, W = this.canvas.width, H = this.canvas.height;
    const hdr = this.hdr && this.hdr.ok ? this.hdr : null;
    if (hdr) hdr.begin(); else { gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, W, H); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); }
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
    const lens = lensingItems(this._vis, cam, { evidence: this.evidence, pxPerRad: this.pxPerRad, project: this._pjAll, items: this._bb });   // black holes: the look and, in every layer, the bending (section 22); capped on a galaxy seen from outside (section 19.3.3)
    this._lensFrame = this._lensFrameOf(lens);                    // the packed lens block every layer below reads (uniforms), up to MAX_LENSES lenses
    this._drawSky();
    const bb = this._bb;                                          // cluster, nebula and galaxy items (_billboards, once a frame); they also feed markers and picking
    this._imgA = this._imageFrame(bb);                            // real images (section 22.9): the wanted set, the loads, each drawn image's alpha; the procedural look gives way by it
    this._drawNebulae(bb, true);                                  // dark nebulae: right after the Milky Way glow, before every other glow and star
    this._drawBillboards(bb);                                     // cluster glows and rings
    this._drawNebulae(bb, false);                                 // emission, reflection, planetary and SNR glows, and the Evidence outlines (galaxy outlines too)
    this._drawGalaxies(bb);                                       // galaxy and Milky Way glows (the Evidence view draws their outlines above)
    this._drawImages();                                           // DSS2 images on their planes, in the same slot as the procedural billboard they replace
    const sun = this._inSun(), inSys = cam.frame === 'system', vis = this._vis, groups = this._groups, gf = this._gf, starsOn = inSys || gf > 1e-3;   // starsOn: not in the cosmos frame, and not once galaxyFade has taken them out
    const bufOk = inSys && this._bufHost === cam.host.key;       // points and lineSys belong to the camera's host (rebuilt on every frame change)
    const bodies = [];                                            // spheres to draw, with their crossfade weight
    const dynStars = [], dynPts = [], skip = new Int32Array(16).fill(-1);
    this.dyn.clear();
    // near stars: exact camera-relative positions; the host and any star big enough on screen are spheres too
    cands.slice(0, 16).forEach((c, k) => {
      skip[k] = c.idx;
      const md = this._modelFor(c.idx), rel = F.relFromCam(cam, c.pc), dist = Math.hypot(...rel);
      const toAu = AU_PER_PC / F.unitsPerPc(cam);
      const distAu = dist * toAu, rAu = md.radiusAu;
      const angPx = M.angRadius(rAu, distAu) * this.pxPerRad, s = M.sphereWeight(angPx);
      const inside = distAu < rAu * 1.001;
      this.dyn.set(c.idx, angPx);
      const wPoint = inside ? 0 : 1 - s;
      const col = this.st.gal.subarray(SF * c.idx + 4, SF * c.idx + 7);
      dynStars.push(rel[0], rel[1], rel[2], this.st.gal[SF * c.idx + 3], col[0] * wPoint, col[1] * wPoint, col[2] * wPoint, 0, 0, 0);   // exact position at the clock's date: no velocity
      if (s > 0 && !inside) bodies.push({ kind: 0, rel, dist: distAu, rAu, s, md, idx: c.idx, units: toAu });
    });
    this._lens = new Map([...lens, ...lens.markerOnly].map((it) => [it.id, it]));   // the card reads enlarged / factor / truePx / markerOnly / parentName
    for (const it of lens) if (!it.bendOnly) this.dyn.set(it.id, it.px);   // the pick reach and the selection ring follow the drawn size (a bend-only lens of the Evidence view keeps its marker's reach)
    const comets = [];
    for (const e of vis) {
      if (e.renderer === 'sphere') {                              // a point that cross-fades into a ray-traced sphere
        const rAu = e.spec.arriveAu(e.o), relv = framePos(e, cam), dist = Math.hypot(relv[0], relv[1], relv[2]);
        const angPx = M.angRadius(rAu, dist) * this.pxPerRad, s = M.sphereWeight(angPx), c = e.spec.color(e.o);
        this.dyn.set(e.id, angPx);
        if (dist > rAu) dynPts.push(relv[0], relv[1], relv[2], e.spec.pointSize(e.o), 1 - s, c[0], c[1], c[2]);
        if (s > 0 && dist > rAu) bodies.push({ kind: 1, rel: relv, dist, rAu, s, e });
      } else if (sun && !this.evidence && e.sysAu) {
        if (e.kind === 'comet') {
          comets.push(e);
        } else if (e.kind === 'dwarf_planet' || e.kind === 'asteroid') {
          const relv = framePos(e, cam), dist = Math.hypot(relv[0], relv[1], relv[2]);
          const rAu = smallBodyRadiusAu(e.o);
          const angPx = M.angRadius(rAu, dist) * this.pxPerRad;
          if (angPx > 0.8 && dist > rAu * 1.05) {
            const s = M.sphereWeight(angPx);
            this.dyn.set(e.id, angPx);
            if (s > 0) bodies.push({ kind: 2, rel: relv, dist, rAu, s, e });
          }
        }
      }
    }
    // lines
    if (!inSys) { if (this.layers.cone && starsOn) this._drawLines('lineStars', gf); }   // the cone outline fades with the stars
    else {                                                        // orbits of the current host; the cone outline is the Sun's only (it is Earth's patch)
      if (bufOk && this.layers.orbits) this._drawLines('lineSys');
      if (sun && this.layers.cone) this._drawLines('coneSolar', 1, this._earthLive);   // the cone is built about the origin: Earth as the eye offset moves it with Earth
    }
    if (starsOn) {
      this._drawStars('stars', skip);
      if (dynStars.length) this._drawDynStars(new Float32Array(dynStars));
    }
    if (bufOk) this._drawPoints(this.gpu.points, cam.pos);
    if (dynPts.length) this._drawDynPoints(new Float32Array(dynPts));
    if (comets.length) this._drawComets(comets);
    this._drawLensing(lens);                                      // after the stars, "over" blending: the black disc hides what is behind it (not for the Evidence view's bend-only lenses)
    // a lensing entry keeps its marker in the Evidence view and when its look is too small to draw (lensVisible); otherwise its look is the marker
    let marks = markerPoints(lensVisible(vis, lens, this.evidence), groups, cam, bb, { groupPx: GROUP_PX_SIZE, groupRgb: GROUP_RGB });   // galaxy-frame markers, cluster centres, group markers
    this._home = homeMarkers(cam, { project: this._pjAll, galaxyFade: this._gf, store: this.store, evidence: this.evidence });   // "you came from here" (section 19.3.9): hollow rings
    marks = this._memberRings(marks);                             // the selected cluster's member stars (section 20.9)
    if (this._home.length) {
      const h = new Float32Array(marks.length + 8 * this._home.length); h.set(marks);
      this._home.forEach((m, i) => h.set([m.rel[0], m.rel[1], m.rel[2], -HOME_PX, m.alpha, m.rgb[0], m.rgb[1], m.rgb[2]], marks.length + 8 * i));
      marks = h;
    }
    if (marks.length) this._drawDynPoints(marks);
    // spheres, far to near, premultiplied "over"
    bodies.sort((a, b) => b.dist - a.dist);
    if (bodies.length) {
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      for (const b of bodies) this._drawBody(b, t);
    }
    if (hdr) hdr.finish({ strength: this.bloomK * (0.14 + 0.22 * clamp(-Math.log10(this.expo) / 4, 0, 1)), exposure: 1, threshold: this.bloomT });
    else gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
  // ------------------------------------------------------------------ lensing: the per-frame lens block
  _noLenses() { return { data: new Float32Array(48), count: 0, items: [], recs: [], skyRho: new Float32Array(4) }; }
  /**
   * The lenses of this frame for every layer's shader: packLenses(items, pxPerRad) (the uniform block of lensing.js, lens i at floats [12 i, 12 i + 12)), the lens records of the
   * same items (for the CPU reach tests), and skyRho, 1 for each packed lens inside the Milky Way (it bends the glow) else 0. Empty in the simplified look: no layer bends then.
   * Units: items' rel and dist are the frame's units (pc in the galaxy frame, AU in a system frame, Mpc in cosmos), the same as the eye-relative vectors STAR_VS builds from
   * a_pos - u_eye, and as the billboards' rel; the shaders use only the direction, Dd and the ratios, so nothing is converted.
   */
  _lensFrameOf(lens) {
    if (this.lensSimplified || !lens.length) return this._noLenses();
    const pk = packLenses(lens, this.pxPerRad), byId = new Map(this._visAll.map((e) => [e.id, e])), skyRho = new Float32Array(4);
    pk.items.forEach((it, i) => { if (lensBendsGlow(byId.get(it.id))) skyRho[i] = 1; });
    return { data: pk.data, count: pk.count, items: pk.items, recs: pk.items.map((it) => lensParams(it, this.pxPerRad)), skyRho };
  }
  _lensUniforms(u) {
    const gl = this.gl, L = this._lensFrame;
    gl.uniform4fv(u.u_lens, L.data); gl.uniform1i(u.u_lensCount, L.count);
  }
  /** The lens block and the view (the pixel direction of a fragment) for a billboard fragment shader. */
  _lensFragUniforms(u) {
    const gl = this.gl;
    this._lensUniforms(u);
    gl.uniform2f(u.u_res, this.canvas.width, this.canvas.height); gl.uniform2f(u.u_tan, this.tanX, this.tanY); gl.uniformMatrix3fv(u.u_v2w, false, M.viewToWorld3(this.R));
  }
  /** D_ds / D_s of a billboard item for each packed lens (the a_rho attribute): 0 for a lens the item is in front of. */
  _lensRhos(it, out = [0, 0, 0, 0]) {
    const L = this._lensFrame;
    for (let i = 0; i < 4; i++) out[i] = i < L.count && it.rel ? rhoOf(it.rel, L.items[i].rel, L.recs[i].dir) : 0;
    return out;
  }
  /** The item's screen rectangle grown for the lenses in reach (lensGrowRect); returns the rectangle unchanged when no lens reaches it. */
  _lensRect(rect, rhos) {
    const L = this._lensFrame;
    if (!L.count) return rect;
    const lenses = [];
    for (let i = 0; i < L.count; i++) if (rhos[i] > 0) lenses.push({ screen: L.items[i].screen, rho: rhos[i], thetaEPx: L.items[i].thetaEPx, rec: L.recs[i] });
    return lensGrowRect(rect, lenses, this.pxPerRad);
  }
  /**
   * The billboard items for this frame (billboardItems: clusters, nebulae, galaxies and the Milky Way), in the galaxy and cosmos frames. The nearest star's
   * distance feeds the fade that hides a cluster before the camera enters a star's system frame (clusters are not drawn there). It also tells each entry
   * whether it has collapsed to a marker (< 2 px), which picking reads (pickPriority). Then this._vis becomes this._visAll without the supermassive black holes
   * that are not resolved yet (smbhVisible: in the cone, selected, or their galaxy's item is inside the view or 40 px across; section 18.8.3).
   */
  _billboards() {
    const cam = this.cam;
    if (F.isHosted(cam.frame)) { this._vis = this._visAll; return []; }
    let items = [];
    if (this._visAll.some((e) => e.renderer === 'billboard')) {
      const near = cam.disarm ? Infinity : this._nearBody().starPc;    // while leaving the start star (the Sun) it is not "about to enter" anything
      // project: null only for points behind the camera (a nebula needs the ends of its axes even where they fall off screen)
      items = billboardItems(this._visAll, cam, { evidence: this.evidence, pxPerRad: this.pxPerRad, nearPc: near, project: this._pjAll });
      const by = new Map(items.map((i) => [i.id, i]));
      for (const e of this._visAll) if (e.renderer === 'billboard') { const it = by.get(e.id); e.markerOnly = !!(it && it.markerOnly); }
    }
    this._vis = withSmbh(this._visAll, items, { selectedId: this.sel && this.sel.kind !== 'star' ? this.sel.id : null, forward: M.dirFromYawPitch(cam.yaw, cam.pitch) });   // forward: a parent behind the camera does not count (section 19.3.8)
    return items;
  }
  // ------------------------------------------------------------------ real images (docs/object-framework.md sections 22.9 and 22.10)
  /** What of the procedural look is left under an image drawn at this alpha: 1 - IMG_DARKEN x alpha (1 without an image). */
  _procK(id) { const a = this._imgA.get(id); return a > 0 ? 1 - IMG_DARKEN * a : 1; }
  /** Uploads a decoded tile as an RGBA8 texture with a mip chain (the JPEG's sRGB bytes as they are, row 0 on top: UNPACK_FLIP_Y false). null when the context is gone. */
  _uploadTile(bm) {
    const gl = this.gl;
    if (this.lost) return null;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bm);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (this._anisoExt && this._anisoMax > 1) gl.texParameterf(gl.TEXTURE_2D, this._anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, this._anisoMax);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return tex;
  }
  /** The visible entry of an id (rebuilt only when the visible list is). */
  _entryOf(id) {
    if (this._visBySrc !== this._visAll) { this._visBySrc = this._visAll; this._visById = new Map(this._visAll.map((e) => [e.id, e])); }
    return this._visById.get(id);
  }
  /**
   * The image step of a frame: from this frame's billboard items it picks the wanted images (eligible, on screen, >= 24 px semi-major, with a geometric alpha above 0:
   * imageAlpha, section 22.9.3, from the camera's angle psi at the object, its distance in semi-major axes, the side of the plane, and in the Evidence view the 1 to 2 px
   * rule), hands them to the manager (loads, uploads, eviction) and returns the drawn alpha of each image whose tiles are all uploaded (geometric alpha x the 400 ms
   * fade-in) as a Map id -> alpha. this._imgDraw holds what _drawImages draws. Frames with no image to show cost one pass over the (few) billboard items.
   */
  _imageFrame(items) {
    const out = new Map(), draw = [], cam = this.cam, W = this.cssW, H = this.cssH, wanted = [];
    this._imgDraw = draw;
    if (!this.images.enabled) return out;
    if (!F.isHosted(cam.frame)) {
      const upc = F.unitsPerPc(cam);
      for (const it of items) {
        if ((it.billboard !== 'nebula' && it.billboard !== 'galaxy') || it.markerOnly || it.inside || !it.screen || !(it.semiMajorPx >= 24)) continue;
        const ex = it.semiMajorPx, [sx, sy] = it.screen;
        if (sx + ex < 0 || sx - ex > W || sy + ex < 0 || sy - ex > H) continue;          // off screen
        const e = this._entryOf(it.id);
        if (!e || !imageEligible(e.o)) continue;
        const Cpc = e.atInfinity ? e.dir.map((x) => x * INF_PC) : e.galPc;
        if (!Cpc) continue;
        const C = [Cpc[0] * upc, Cpc[1] * upc, Cpc[2] * upc], Cl = Math.hypot(C[0], C[1], C[2]);
        const camToC = [cam.pos[0] - C[0], cam.pos[1] - C[1], cam.pos[2] - C[2]];
        const behind = (camToC[0] * C[0] + camToC[1] * C[1] + camToC[2] * C[2]) / Cl > 0;   // the camera is on the far side of the plane (the Sun's side is the front)
        const semiLin = it.radiusUnits, dist = Math.hypot(camToC[0], camToC[1], camToC[2]);
        const geo = imageAlpha({ psiDeg: psiAt(C, cam.pos), camDist: dist, semiMajorLin: semiLin, behind, semiMajorPx: it.semiMajorPx, evidence: this.evidence,
          thetaA: Math.atan2(semiLin, dist), P: this.pxPerRad });
        if (geo > 0) wanted.push({ id: it.id, rec: e.o, px: it.semiMajorPx, geo, it, e, Cpc, upc });
      }
    }
    this.images.frame(wanted);
    for (const w of wanted) {
      const a = this.images.draw(w.id, w.geo);
      if (a > 0) { out.set(w.id, a); draw.push({ ...w, alpha: a }); }
    }
    return out;
  }
  /**
   * The static part of an image's geometry, cached per image: the vertices of every tile on the image plane (P = imagePlaneVertex(dir, C), in pc, doubles), their
   * plane coordinates (s, t), and the foreground-star mask. Rebuilt when the centre, the ellipse or the tile set changes, and the mask also when the star layer does.
   */
  _imageGeo(w) {
    const info = this.images.entry(w.id), plan = info.plan, a0 = Math.tan(plan.majorArcmin * D2R / 120), key = `${plan.k}|${plan.tiles.length}|${w.Cpc.join(',')}`;
    let g = this._imgGeo.get(w.id);
    if (!g || g.key !== key) {
      const Cl = Math.hypot(...w.Cpc), a = Cl * a0, b = plan.paDeg == null || !(plan.minorArcmin > 0) ? a : Cl * Math.tan(plan.minorArcmin * D2R / 120), pa = plan.paDeg == null ? 0 : plan.paDeg;
      const tiles = new Map();
      for (const n of plan.tiles) {
        const m = tileMesh(plan.k, n, IMG_MESH_GRID, IMG_MESH_MARGIN), cnt = m.dirs.length / 3, P = new Float64Array(m.dirs.length), st = new Float32Array(cnt * 2);
        for (let v = 0; v < cnt; v++) {
          const p = imagePlaneVertex([m.dirs[3 * v], m.dirs[3 * v + 1], m.dirs[3 * v + 2]], w.Cpc), s = planeCoords(p, w.Cpc, pa, a, b);
          P[3 * v] = p[0]; P[3 * v + 1] = p[1]; P[3 * v + 2] = p[2]; st[2 * v] = s[0]; st[2 * v + 1] = s[1];
        }
        tiles.set(n, { P, st, uv: m.uvs, cnt });
      }
      g = { key, tiles, a, b, pa, ba: b / a, mask: null, maskSrc: null, maskN: 0, rPerPx: tilePxRad(IMG_MASK_REF_ORDER) / a0 };
      this._imgGeo.set(w.id, g);
    }
    if (g.maskSrc !== this.st) { this._imageMask(g, w); g.maskSrc = this.st; }
    for (const id of this._imgGeo.keys()) if (!this.images.has(id)) this._imgGeo.delete(id);
    return g;
  }
  /**
   * The foreground-star mask of an image (section 22.9.4): the brightest <= 64 stars of the drawn layer whose Sun-view direction falls inside the ellipse and that are nearer
   * than the object, as (s, t, r) with r in units of the semi-major axis (starMaskDiscs gives r in texture pixels; a pixel is taken at order IMG_MASK_REF_ORDER: tilePxRad(5) / tan(major / 2) of a).
   */
  _imageMask(g, w) {
    const st = this.st, pos = this._pos(), C = w.Cpc, Cl = Math.hypot(...C), cu = [C[0] / Cl, C[1] / Cl, C[2] / Cl], cosMax = Math.cos(Math.min(Math.PI / 2, Math.atan(g.a / Cl * 1.6)));
    const stars = [];
    for (let i = 0; i < st.n; i++) {
      const x = pos[3 * i], y = pos[3 * i + 1], z = pos[3 * i + 2], d = Math.hypot(x, y, z);
      if (!(d > 0) || d >= Cl || (x * cu[0] + y * cu[1] + z * cu[2]) / d < cosMax) continue;
      stars.push({ id: i, mag: M.apparentMag(st.gal[SF * i + 3], d), dir: [x / d, y / d, z / d] });
    }
    const discs = starMaskDiscs(stars, C, g.pa, g.a, g.b, { max: IMG_MASK_MAX }), m = new Float32Array(3 * IMG_MASK_MAX);
    discs.forEach((d, i) => { m[3 * i] = d.s; m[3 * i + 1] = d.t; m[3 * i + 2] = d.r * g.rPerPx; });
    g.mask = m; g.maskN = discs.length;
  }
  /**
   * Draws this frame's images (section 22.9): per ready tile an 8 x 8 mesh on the image plane, additive, in the slot of the billboards. Vertex (11 floats): the camera-relative
   * position in frame units (doubles on the CPU, then float32), the tile uv, the plane coordinates (s, t) and the item's per-lens rho. Nothing is drawn in a system frame.
   */
  _drawImages() {
    if (!this._imgDraw.length) return;
    const gl = this.gl, pr = this.prog.image, cam = this.cam, F32 = Float32Array, IV = IMG_VERTEX_FLOATS, rhos = [0, 0, 0, 0];
    gl.useProgram(pr.p);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.dynBuf.image);
    const st = 4 * IV;
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, st, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, st, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 2, gl.FLOAT, false, st, 20);
    gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 4, gl.FLOAT, false, st, 28);
    gl.uniformMatrix4fv(pr.u.u_vp, false, this.vp);
    gl.uniform1i(pr.u.u_tex, 0); gl.uniform1f(pr.u.u_black, IMG_BLACK); gl.uniform1f(pr.u.u_gain, IMG_GAIN);
    this._lensFragUniforms(pr.u);
    gl.activeTexture(gl.TEXTURE0);
    for (const w of this._imgDraw) {
      const tiles = this.images.tilesReady(w.id);
      if (!tiles) continue;
      const g = this._imageGeo(w), upc = w.upc;
      this._lensRhos(w.it, rhos);
      const lensed = rhos.some((r) => r > 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, lensed ? this.imgIbo : this.imgIboInner);
      gl.uniform1f(pr.u.u_alpha, w.alpha); gl.uniform1f(pr.u.u_ba, g.ba);
      gl.uniform1i(pr.u.u_maskN, g.maskN); gl.uniform3fv(pr.u.u_mask, g.mask);
      for (const t of tiles) {
        const m = g.tiles.get(t.n);
        if (!m) continue;
        const data = new F32(m.cnt * IV);
        for (let v = 0; v < m.cnt; v++) {
          const o = v * IV;
          data[o] = m.P[3 * v] * upc - cam.pos[0]; data[o + 1] = m.P[3 * v + 1] * upc - cam.pos[1]; data[o + 2] = m.P[3 * v + 2] * upc - cam.pos[2];
          data[o + 3] = m.uv[2 * v]; data[o + 4] = m.uv[2 * v + 1]; data[o + 5] = m.st[2 * v]; data[o + 6] = m.st[2 * v + 1];
          data[o + 7] = rhos[0]; data[o + 8] = rhos[1]; data[o + 9] = rhos[2]; data[o + 10] = rhos[3];
        }
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.STREAM_DRAW);
        gl.bindTexture(gl.TEXTURE_2D, t.tex);
        gl.drawElements(gl.TRIANGLES, lensed ? IMG_MESH_INDICES : IMG_MESH_INNER, gl.UNSIGNED_SHORT, 0);
      }
    }
    gl.disableVertexAttribArray(3);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }
  /**
   * Draws the cluster glows (or, in the Evidence view, the r50 rings): a camera-facing quad of half-size 4 x r50 per item, built here
   * from the camera-relative doubles (cast to float32 only at the end, as the markers are). Additive, no depth, after the Milky Way
   * and before the stars. An item whose r50 is under 2 px (markerOnly) or that has faded out draws no quad: its marker is enough.
   */
  _drawBillboards(items) {
    const quads = items.filter((it) => !it.billboard && (it.markerOnly ? false : (it.mode === 'outline' ? it.lineAlpha : it.alpha) > 1e-3));   // clusters only: nebulae and galaxies carry `billboard`
    if (!quads.length) return;
    const cam = this.cam, f = M.dirFromYawPitch(cam.yaw, cam.pitch), r = M.norm(M.cross(f, Z_UP)), u = M.cross(r, f);
    const BBF = 14;                                               // floats a vertex: x y z, u v, r g b a, mode, rho x4 (lensing: D_ds / D_s per packed lens)
    const data = new Float32Array(quads.length * 6 * BBF);
    let k = 0;
    const CORNERS = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]], rhos = [0, 0, 0, 0];
    for (const it of quads) {
      const h = 4 * it.radiusUnits, outline = it.mode === 'outline';
      const a = outline ? it.lineAlpha : it.alpha, mode = outline ? (it.dashed ? 2 : 1) : 0;
      // The quad is the square [-h, h]^2 in the camera-facing plane, in units of r50 for the shader (u v = 4 at the edges). A lens in reach grows it to the rectangle
      // lensGrowRect gives (screen px about the item's centre, y up here), converted to world units by the item's depth: world per px = z / pxPerRad (first order).
      let xa = -h, xb = h, ya = -h, yb = h;
      this._lensRhos(it, rhos);
      const z = M.dot(it.rel, f);
      if (this._lensFrame.count && it.screen && z > 0 && (rhos[0] > 0 || rhos[1] > 0 || rhos[2] > 0 || rhos[3] > 0)) {
        const hp = h * this.pxPerRad / z, [cxp, cyp] = it.screen;
        const g = this._lensRect([cxp - hp, cyp - hp, cxp + hp, cyp + hp], rhos), sc = z / this.pxPerRad;   // CSS px, y down
        xa = (g[0] - cxp) * sc; xb = (g[2] - cxp) * sc; ya = -(g[3] - cyp) * sc; yb = -(g[1] - cyp) * sc;
      }
      const r50 = it.radiusUnits;
      for (const [cx, cy] of CORNERS) {
        const x = cx < 0 ? xa : xb, y = cy < 0 ? ya : yb;
        for (let j = 0; j < 3; j++) data[k++] = it.rel[j] + x * r[j] + y * u[j];
        data[k++] = x / r50; data[k++] = y / r50;
        data[k++] = it.rgb[0]; data[k++] = it.rgb[1]; data[k++] = it.rgb[2]; data[k++] = a; data[k++] = mode;
        data[k++] = rhos[0]; data[k++] = rhos[1]; data[k++] = rhos[2]; data[k++] = rhos[3];
      }
    }
    const gl = this.gl, pr = this.prog.bb, st = 4 * BBF;
    const kk = this.evidence ? BB_RING : Math.min(BB_GLOW_K * this.expo, BB_GLOW_MAX);
    gl.useProgram(pr.p);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.dynBuf.bb);
    gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, k), gl.STREAM_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, st, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, st, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 4, gl.FLOAT, false, st, 20);
    gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 1, gl.FLOAT, false, st, 36);
    gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 4, gl.FLOAT, false, st, 40);
    gl.uniformMatrix4fv(pr.u.u_vp, false, this.vp);
    gl.uniform1f(pr.u.u_k, kk);
    gl.uniform1f(pr.u.u_dpr, this.dpr);
    this._lensFragUniforms(pr.u);
    gl.drawArrays(gl.TRIANGLES, 0, k / BBF);
    gl.disableVertexAttribArray(3); gl.disableVertexAttribArray(4);
  }
  /**
   * The nebula billboards (docs/object-framework.md section 17.6.2): per item a screen-aligned quad (a rotated rectangle covering NEB_QUAD x its
   * ellipse) built here from the item's screen centre, semi-axes and angle, in clip space. dark: true draws only the dark nebulae, with
   * blendFunc(ZERO, ONE_MINUS_SRC_ALPHA) (they darken what is behind them: the Milky Way glow); false draws the rest, additive, no depth.
   * In the Evidence view the pass draws the catalogue ellipse (dashed for derived records and an unknown PA) in the marker colour, and the
   * dark pass draws nothing. Items that are markers only, inside, or faded out draw no quad (markerPoints gives the marker).
   */
  _drawNebulae(items, dark) {
    const ev = this.evidence, quads = [];
    for (const it of items) {
      if (!(it.billboard === 'nebula' || (ev && it.billboard === 'galaxy')) || it.markerOnly || it.inside || !it.screen || it.semiMajorPx == null) continue;   // galaxies: only their Evidence outline is drawn here
      if ((!ev && it.look === 'dark') !== dark) continue;   // the Evidence view draws every outline in the additive pass
      if ((ev ? it.lineAlpha : it.alpha) > 1e-3) quads.push(it);
    }
    if (!quads.length) return;
    const gl = this.gl, pr = this.prog.nebula, W = this.cssW, H = this.cssH, st = 56;   // 14 floats a vertex (NBF)
    const NBF = 14;                                               // floats a vertex: clip xy, ellipse uv, rgba, mode, seed, rho x4 (lensing)
    const data = new Float32Array(quads.length * 6 * NBF);
    const CORNERS = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]], rhos = [0, 0, 0, 0];
    let k = 0;
    for (const it of quads) {
      const a = Math.min(it.semiMajorPx, NEB_PX_MAX), b = Math.min(Math.max(it.semiMinorPx, 0.5), NEB_PX_MAX), th = it.angle || 0;
      const ct = Math.cos(th), sn = Math.sin(th);
      const ext = ev ? 1 + Math.min(Math.max(0.3, 4 / b), 6) : NEB_QUAD;          // the outline's line is a few px wide: leave room around a thin ellipse
      const alpha = ev ? it.lineAlpha : (dark ? it.alpha * NEB_DARK : it.alpha) * this._procK(it.id);
      const mode = ev ? (it.dashed ? 11 : 10) : NEB_MODE[it.look] ?? 0;
      // The quad is drawn as its screen bounding box cut to the viewport, each corner given the ellipse coordinates of that pixel (the map is
      // affine, so the interpolation is exact). No vertex leaves the screen: clipped triangles showed a seam along the quad's diagonal.
      const ex = ext * (Math.abs(a * ct) + Math.abs(b * sn)), ey = ext * (Math.abs(a * sn) + Math.abs(b * ct));
      // lensing: the rectangle grows by what the lenses in reach move its images, and covers each lens's inner-image disc (lensGrowRect); the shader's inverse map does the rest
      const g = this._lensRect([it.screen[0] - ex, it.screen[1] - ey, it.screen[0] + ex, it.screen[1] + ey], this._lensRhos(it, rhos));
      const x0 = Math.max(0, g[0]), x1 = Math.min(W, g[2]), y0 = Math.max(0, g[1]), y1 = Math.min(H, g[3]);
      if (!(x1 > x0 && y1 > y0)) continue;
      for (const [cx, cy] of CORNERS) {
        const px = cx < 0 ? x0 : x1, py = cy < 0 ? y0 : y1;
        const dx = px - it.screen[0], dy = py - it.screen[1];
        const u = (dx * ct + dy * sn) / a, v = (-dx * sn + dy * ct) / b;   // inverse of px = c + u a (cos, sin) + v b (-sin, cos), y down
        data[k++] = px / W * 2 - 1; data[k++] = 1 - py / H * 2;
        data[k++] = u; data[k++] = v;
        data[k++] = it.rgb[0]; data[k++] = it.rgb[1]; data[k++] = it.rgb[2]; data[k++] = alpha;
        data[k++] = mode; data[k++] = it.seed * 97.0;
        data[k++] = rhos[0]; data[k++] = rhos[1]; data[k++] = rhos[2]; data[k++] = rhos[3];
      }
    }
    gl.blendFunc(dark ? gl.ZERO : gl.ONE, dark ? gl.ONE_MINUS_SRC_ALPHA : gl.ONE);
    gl.useProgram(pr.p);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.dynBuf.nebula);
    gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, k), gl.STREAM_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, st, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, st, 8);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 4, gl.FLOAT, false, st, 16);
    gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 2, gl.FLOAT, false, st, 32);
    gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 4, gl.FLOAT, false, st, 40);
    gl.uniform1f(pr.u.u_k, ev ? BB_RING : Math.min(NEB_K * this.expo, NEB_MAX));
    gl.uniform1f(pr.u.u_dpr, this.dpr);
    this._lensFragUniforms(pr.u);
    gl.drawArrays(gl.TRIANGLES, 0, k / NBF);
    gl.disableVertexAttribArray(3); gl.disableVertexAttribArray(4);
    gl.blendFunc(gl.ONE, gl.ONE);
  }
  /**
   * The galaxy and Milky Way glows (sections 18.6.1 and 18.7, illustrative looks): one clip-space quad per item from galaxyQuad (the item's screen ellipse, its
   * disc coordinates and the look's numbers), drawn by the galaxy shader, additive, after the nebulae and before the stars. Items that are markers only
   * (under 3 px), inside, or faded out draw no quad (the marker is enough). Nothing is drawn in the Evidence view: _drawNebulae draws the measured outline.
   * The Milky Way's alpha already carries (1 - galaxyFade) and every size goes through unitsPerPc, so the same galaxy is drawn identically in the galaxy and
   * the cosmos frame.
   */
  _drawGalaxies(items) {
    if (this.evidence) return;
    const parts = [], GVF = GALAXY_VERTEX_FLOATS + 4;               // the galaxy vertex and the 4 lensing rhos (D_ds / D_s per packed lens)
    for (const it of items) {
      if ((it.billboard !== 'galaxy' && it.billboard !== 'milky_way') || it.markerOnly || it.inside || it.alpha <= 1e-3) continue;
      const pk = this._procK(it.id), q = this._galaxyQuad(pk < 1 ? { ...it, alpha: it.alpha * pk } : it);
      if (q) parts.push(q);
    }
    if (!parts.length) return;
    const data = new Float32Array(parts.length * 6 * GVF);
    parts.forEach((q, i) => data.set(q, i * q.length));
    const gl = this.gl, pr = this.prog.galaxy, st = 4 * GVF;
    gl.useProgram(pr.p);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.dynBuf.galaxy);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STREAM_DRAW);
    const attrs = [[2, 0], [2, 8], [2, 16], [4, 24], [4, 40], [4, 56], [4, 72]];   // clip xy, ellipse uv, disc uv, rgba, (mode seed bulge face), (pitch bar bar-angle scale), rho x4
    attrs.forEach(([n, off], i) => { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, gl.FLOAT, false, st, off); });
    gl.uniform1f(pr.u.u_k, Math.min(GAL_K * this.expo, GAL_MAX));
    this._lensFragUniforms(pr.u);
    gl.drawArrays(gl.TRIANGLES, 0, data.length / GVF);
    for (let i = 3; i < 7; i++) gl.disableVertexAttribArray(i);   // attributes 3 to 6 are not used by the other programs' layouts
  }
  /**
   * One galaxy's quad (6 vertices of GALAXY_VERTEX_FLOATS + 4 floats, the last four its lensing rhos) or null. Without a lens in reach it is galaxyQuad unchanged; with one
   * it is the same rectangle grown by lensGrowRect (the images move out, and the lens's inner-image disc is covered), with the coordinates of each corner from galaxyCoords.
   */
  _galaxyQuad(it) {
    const W = this.cssW, H = this.cssH, rhos = this._lensRhos(it), N = GALAXY_VERTEX_FLOATS;
    let q;
    if (this._lensFrame.count && it.screen && it.semiMajorPx > 0 && rhos.some((r) => r > 0)) {
      const a = it.semiMajorPx, b = Math.max(it.semiMinorPx, 0.5), th = it.angle || 0, ct = Math.cos(th), sn = Math.sin(th), [sx, sy] = it.screen;
      const ex = NEB_QUAD * (Math.abs(a * ct) + Math.abs(b * sn)), ey = NEB_QUAD * (Math.abs(a * sn) + Math.abs(b * ct));
      const g = this._lensRect([sx - ex, sy - ey, sx + ex, sy + ey], rhos);
      const x0 = Math.max(0, g[0]), x1 = Math.min(W, g[2]), y0 = Math.max(0, g[1]), y1 = Math.min(H, g[3]);
      if (!(x1 > x0 && y1 > y0)) return null;
      const P = galaxyShaderParams(it); q = new Float32Array(6 * N);
      let k = 0;
      for (const [cx, cy] of [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]]) {
        const px = cx < 0 ? x0 : x1, py = cy < 0 ? y0 : y1, c = galaxyCoords(it, px - sx, py - sy);
        q.set([px / W * 2 - 1, 1 - py / H * 2, c.u, c.v, c.du, c.dv, it.rgb[0], it.rgb[1], it.rgb[2], it.alpha, P.mode, it.seed * 97.0, P.bulge, P.face,
          P.mode === 3 ? P.blobs : P.pitch, P.barHalf, P.barAz, P.scale], k);
        k += N;
      }
    } else q = galaxyQuad(it, W, H, { quad: NEB_QUAD });
    if (!q) return null;
    const out = new Float32Array(6 * (N + 4));
    for (let v = 0; v < 6; v++) { out.set(q.subarray(v * N, v * N + N), v * (N + 4)); out.set(rhos, v * (N + 4) + N); }
    return out;
  }
  /**
   * Black-hole lensing looks (section 17.9, illustrative): per item a screen-aligned quad of half-size 4 x its drawn shadow radius, built here from the
   * item's screen centre (the shader draws the disc, ring, halo and accretion disc). Premultiplied "over", so the black disc hides the stars behind it.
   * The disc's position angle is arbitrary but stable (seeded from the id); its inclination is the record's i (60 degrees when unknown).
   */
  _drawLensing(items) {
    const quads = items.filter((it) => !it.bendOnly && it.screen && Math.abs(it.screen[0]) < 1e7 && Math.abs(it.screen[1]) < 1e7);   // the Evidence view's bend-only lenses draw no look
    if (!quads.length) return;
    const W = this.cssW, H = this.cssH, data = new Float32Array(quads.length * 6 * 8);
    const CORNERS = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]];
    let k = 0, n = 0;
    for (const it of quads) {
      const R = 4 * Math.min(it.px, LENS_PX_MAX / 4), [sx, sy] = it.screen;
      if (sx + R < 0 || sx - R > W || sy + R < 0 || sy - R > H) continue;
      let h = 2166136261; for (const ch of String(it.id)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
      const ang = ((h >>> 0) % 6283) / 1000;
      for (const [cx, cy] of CORNERS) {
        data[k++] = (sx + cx * R) / W * 2 - 1; data[k++] = 1 - (sy + cy * R) / H * 2;
        data[k++] = 4 * cx; data[k++] = 4 * cy;
        data[k++] = it.disc ? 1 : 0; data[k++] = Math.cos(it.incl * D2R); data[k++] = ang; data[k++] = 0;
      }
      n++;
    }
    if (!n) return;
    const gl = this.gl, pr = this.prog.lens, st = 32;
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(pr.p);
    gl.uniform1f(pr.u.u_halo, this.lensSimplified ? 1 : 0);        // the halo returns only in the simplified look (section 22.6)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.dynBuf.lens);
    gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, k), gl.STREAM_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, st, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, st, 8);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 4, gl.FLOAT, false, st, 16);
    gl.drawArrays(gl.TRIANGLES, 0, k / 8);
    gl.blendFunc(gl.ONE, gl.ONE);
  }
  _drawSky() {
    this._mwFade = 0;
    if (!this.skyTex || !this.layers.mw) return;
    const gl = this.gl, pr = this.prog.sky, u = pr.u, R = this.R;
    const dSun = Math.hypot(...F.worldPc(this.cam));
    const fade = this._gf / (1 + (dSun / MW_FADE_PC) ** 2);
    this._mwFade = fade;
    const k = MW_K * this.expo * Math.pow(10, 0.2 * (this.limit - LIMIT_DEFAULT)) * fade;   // x galaxyFade: gone before the cosmos frame
    if (k < 1e-5) return;
    gl.useProgram(pr.p);
    gl.bindVertexArray(this.vaoEmpty);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.skyTex);
    gl.uniform1i(u.u_sky, 0);
    gl.uniform2f(u.u_tan, this.tanX, this.tanY);
    gl.uniformMatrix3fv(u.u_v2w, false, M.viewToWorld3(R));
    gl.uniform1f(u.u_k, k);
    this._lensUniforms(u); gl.uniform4fv(u.u_skyRho, this._lensFrame.skyRho);   // only the lenses inside the Milky Way bend the glow
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }
  _drawLines(key, alpha = 1, origin = null) {
    const g = this.gpu[key]; if (!g || !g.n) return;
    const gl = this.gl, pr = this.prog.line, cam = this.cam, o = origin || [0, 0, 0];
    gl.useProgram(pr.p);
    gl.uniform1f(pr.u.u_a, alpha);
    gl.bindBuffer(gl.ARRAY_BUFFER, g.b);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, STRIDE.lines, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, STRIDE.lines, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 2, gl.FLOAT, false, STRIDE.lines, 28);
    gl.uniformMatrix4fv(pr.u.u_vp, false, this.vp);
    gl.uniform3f(pr.u.u_eye, cam.pos[0] - o[0], cam.pos[1] - o[1], cam.pos[2] - o[2]);
    gl.drawArrays(gl.LINES, 0, g.n);
  }
  _starUniforms(eye, skip) {
    const gl = this.gl, u = this.prog.star.u, cam = this.cam;
    gl.useProgram(this.prog.star.p);
    gl.uniformMatrix4fv(u.u_vp, false, this.vp);
    gl.uniform3f(u.u_eye, eye[0], eye[1], eye[2]);
    gl.uniform1f(u.u_toPc, cam.frame === 'system' ? 1 / AU_PER_PC : 1);
    gl.uniform1f(u.u_expo, this.expo * this._gf);               // the peak intensity is linear in it: the stars fade out with galaxyFade (20 to 40 kpc)
    gl.uniform1f(u.u_limit, this.limit);
    gl.uniform1f(u.u_dpr, this.dpr);
    gl.uniform1f(u.u_maxPt, this.maxPt);
    gl.uniform1f(u.u_sig, Math.max(CORE_SIGMA_PX * this.dpr, 0.5));
    gl.uniform1iv(u.u_skip, skip);
    gl.uniform1f(u.u_dtYears, this._dtYears);                 // the stars' whole motion: one uniform a frame (section 21.6.2)
    this._lensUniforms(u); gl.uniform1i(u.u_img, 0);          // lensing: the + image (or the star itself) first
  }
  /** The second draw of the same buffer, made only while a lens is active (some packed lens has theta_E >= 0.5 px): each star's - image (section 22.4.2). */
  _drawSecondImages(n) {
    if (!this._lensFrame.count) return;
    this.gl.uniform1i(this.prog.star.u.u_img, 1);
    this.gl.drawArrays(this.gl.POINTS, 0, n);
  }
  _starAttribs() {
    const gl = this.gl;
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, STRIDE.stars, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 1, gl.FLOAT, false, STRIDE.stars, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 3, gl.FLOAT, false, STRIDE.stars, 16);
    gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 3, gl.FLOAT, false, STRIDE.stars, 28);   // velocity
  }
  _drawStars(key, skip) {
    const g = this.gpu[key]; if (!g || !g.n) return;
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, g.b);
    this._starAttribs();
    this._starUniforms(this.cam.pos, skip);
    gl.drawArrays(gl.POINTS, 0, g.n);
    this._drawSecondImages(g.n);
    gl.disableVertexAttribArray(3);
  }
  _drawDynStars(data) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.dynBuf.stars);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STREAM_DRAW);
    this._starAttribs();
    this._starUniforms([0, 0, 0], new Int32Array(16).fill(-1));
    gl.drawArrays(gl.POINTS, 0, data.length / SF);
    this._drawSecondImages(data.length / SF);
    gl.disableVertexAttribArray(3);
  }
  _pointAttribs() {
    const gl = this.gl;
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, STRIDE.points, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, STRIDE.points, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 3, gl.FLOAT, false, STRIDE.points, 20);
  }
  _drawPoints(g, eye) {
    if (!g || !g.n) return;
    const gl = this.gl, pr = this.prog.point;
    gl.useProgram(pr.p);
    gl.bindBuffer(gl.ARRAY_BUFFER, g.b);
    this._pointAttribs();
    gl.uniformMatrix4fv(pr.u.u_vp, false, this.vp);
    gl.uniform3f(pr.u.u_eye, eye[0], eye[1], eye[2]);
    gl.uniform1f(pr.u.u_dpr, this.dpr);
    gl.drawArrays(gl.POINTS, 0, g.n);
  }
  _drawDynPoints(data) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.dynBuf.points);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STREAM_DRAW);
    this._drawPoints({ b: this.dynBuf.points, n: data.length / 8 }, [0, 0, 0]);
  }
  /** Draws active comet comas + anti-solar ion & curved dust tails in the Sun's system frame (additive HDR, skipped in Evidence view). */
  _drawComets(comets) {
    if (this.evidence || !comets.length) return;
    const cam = this.cam, parts = [], mjd = this.store.mjd, scr = [0, 0, 0];
    for (const e of comets) {
      const rel = framePos(e, cam);
      if (!rel || !e.sysAu) continue;
      let velAu = null;
      const m = this.store.mover(e.id);
      if (m && Number.isFinite(mjd)) {
        const next = evalMover(m, mjd + 0.5, scr);
        if (next) velAu = [(next[0] - e.sysAu[0]) * 2, (next[1] - e.sysAu[1]) * 2, (next[2] - e.sysAu[2]) * 2];
      }
      const q = cometQuad({ id: e.id, rel, sysAu: e.sysAu, velAu, pxPerRad: this.pxPerRad, alpha: e.greyed ? GREY_ALPHA : 1 });
      if (q) parts.push(q);
    }
    if (!parts.length) return;
    const CVF = COMET_VERTEX_FLOATS, data = new Float32Array(parts.length * 6 * CVF);
    parts.forEach((q, i) => data.set(q, i * q.length));
    const gl = this.gl, pr = this.prog.comet, st = 4 * CVF;
    gl.useProgram(pr.p);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.dynBuf.comet);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STREAM_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, st, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, st, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 4, gl.FLOAT, false, st, 20);
    gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 2, gl.FLOAT, false, st, 36);
    gl.uniformMatrix4fv(pr.u.u_vp, false, this.vp);
    gl.uniform1f(pr.u.u_time, this._t);
    gl.drawArrays(gl.TRIANGLES, 0, data.length / CVF);
    gl.disableVertexAttribArray(3);
  }
  _drawBody(b, t) {
    const gl = this.gl, pr = this.prog.body, u = pr.u;
    const scale = (b.units || 1) / b.rAu;
    const cv = M.rotateView(this.R, b.rel).map((v) => v * scale);
    const ev = this.evidence;
    const sp = b.kind === 1 ? b.e.spec.sphere(b.e.o, { evidence: ev }) : null;   // rgb, pole, features, ext of a sphere kind
    const vis = b.kind === 1 ? planetVisual(b.e.o.name) : null;
    const hostModel = b.kind === 1 && !vis && this.cam.frame === 'system' && this.cam.host && Number.isInteger(this.cam.host.idx) ? this._modelFor(this.cam.host.idx) : null;
    const exo = b.kind === 1 && !vis && b.e.o.kind === 'exoplanet' ? exoplanetVisual(b.e.o, { hostModel, sysAu: b.e.sysAu }) : null;
    const ext = b.kind === 0 ? (ev ? 1.1 : 3) : b.kind === 2 ? 1.1 : (!ev && exo && exo.ring ? Math.max(sp.ext, exo.ring.outer + 0.1) : sp.ext);
    const rect = M.quadRect(cv, ext, this.tanX, this.tanY);
    if (!rect) return;
    gl.useProgram(pr.p);
    gl.bindVertexArray(this.vaoEmpty);
    gl.uniform4f(u.u_rect, ...(rect === 'full' ? [-1, -1, 1, 1] : rect));
    gl.uniform2f(u.u_tan, this.tanX, this.tanY);
    gl.uniform3f(u.u_c, cv[0], cv[1], cv[2]);
    gl.uniform1f(u.u_pix, (2 * this.tanY) / this.canvas.height);
    gl.uniform1f(u.u_time, this._t);
    gl.uniform1f(u.u_evid, ev ? 1 : 0);
    gl.uniform1f(u.u_w, b.s);
    gl.uniform1f(u.u_ext, ext);
    const R = this.R;
    gl.uniformMatrix3fv(u.u_v2w, false, M.viewToWorld3(R));
    gl.uniform1i(u.u_tex, 0); gl.uniform1i(u.u_clouds, 1); gl.uniform1i(u.u_night, 2); gl.uniform1i(u.u_ringTex, 3);
    const units = [gl.TEXTURE0, gl.TEXTURE1, gl.TEXTURE2, gl.TEXTURE3];
    if (b.kind === 0) {
      const md = b.md, x = M.spriteV(M.apparentMag(this.st.gal[SF * b.idx + 3], b.dist / AU_PER_PC), this.limit) * this.expo;
      const surf = (0.55 + 0.45 * M.discRadiance(md.teff.v)) * clamp(x, 0.08, 1.35);  // gently enters HDR so bright stars feed bloom while limb stays rich
      const gr = granulation(md);
      gl.uniform1f(u.u_gran, gr.size); gl.uniform1f(u.u_gamp, gr.contrast); gl.uniform1f(u.u_spots, gr.spots ? 1 : 0);
      gl.uniform1f(u.u_seed, (b.idx * 2654435761) % 65536);
      gl.uniform1i(u.u_kind, 0);
      // md.rgb is a display (sRGB) colour; the sphere shader works in linear light, so linearise it first. Used as is,
      // the tonemapper's sRGB encoding desaturated it a second time and an orange M star came out beige.
      gl.uniform3f(u.u_col, ...md.rgb.map((c) => Math.pow(c, 2.2)));
      gl.uniform1f(u.u_u, md.limbU);
      gl.uniform1f(u.u_surf, surf);
      gl.uniform1f(u.u_glow, ev ? 0 : 0.42 * surf);
      gl.uniform1f(u.u_ring, 0); gl.uniform1f(u.u_band, 0); gl.uniform1f(u.u_atm, 0);
      gl.uniformMatrix3fv(u.u_body, false, ID3);
      gl.uniform4f(u.u_texFlags, 0, 0, 0, 0);
      gl.uniform4f(u.u_pMat, 0, 0, 0, 0);
      gl.uniform4f(u.u_exo, 0, 0, 0, 0);
      gl.uniform3f(u.u_atmCol, 0, 0, 0);
      gl.uniform3f(u.u_lightCol, 1, 1, 1);
      gl.uniform3f(u.u_exoA, 0, 0, 0); gl.uniform3f(u.u_exoB, 0, 0, 0); gl.uniform3f(u.u_exoC, 0, 0, 0);
      gl.uniform2f(u.u_ringR, 1.11, 2.33);
      for (let i = 0; i < 4; i++) { gl.activeTexture(units[i]); gl.bindTexture(gl.TEXTURE_2D, this.blankTex); }
    } else if (b.kind === 2) {
      const sb = smallBodyVisual(b.e.o);
      const basis = planetBasis(sb, this.clock.jd);
      const L = M.norm(b.e.sysAu.map((v) => -v));
      const Lv = M.rotateView(R, L), Pv = M.rotateView(R, basis.z);
      gl.uniform1i(u.u_kind, 2);
      gl.uniform3f(u.u_col, ...sb.colB);
      gl.uniform3f(u.u_light, Lv[0], Lv[1], Lv[2]); gl.uniform3f(u.u_pole, Pv[0], Pv[1], Pv[2]);
      gl.uniformMatrix3fv(u.u_body, false, viewToBody3(R, basis));
      gl.uniform1f(u.u_u, 0); gl.uniform1f(u.u_surf, sb.surf); gl.uniform1f(u.u_glow, 0);
      gl.uniform1f(u.u_gran, 1); gl.uniform1f(u.u_gamp, 0); gl.uniform1f(u.u_spots, 0); gl.uniform1f(u.u_seed, sb.seed);
      gl.uniform1f(u.u_ring, 0); gl.uniform1f(u.u_band, 0); gl.uniform1f(u.u_atm, 0);
      gl.uniform4f(u.u_texFlags, 0, 0, 0, 0);
      gl.uniform4f(u.u_pMat, 0, 0, sb.rough, 0);
      gl.uniform4f(u.u_exo, sb.isDwarf, sb.axis[0], sb.axis[1], sb.axis[2]);
      gl.uniform3f(u.u_atmCol, 0, 0, 0);
      gl.uniform3f(u.u_lightCol, 1, 1, 1);
      gl.uniform3f(u.u_exoA, ...sb.colA); gl.uniform3f(u.u_exoB, ...sb.colB); gl.uniform3f(u.u_exoC, ...sb.colC);
      gl.uniform2f(u.u_ringR, 1.24, 2.33);
      for (let i = 0; i < 4; i++) { gl.activeTexture(units[i]); gl.bindTexture(gl.TEXTURE_2D, this.blankTex); }
    } else {
      const mat = vis || exo;
      const basis = mat ? planetBasis(mat, this.clock.jd) : null;
      const L = M.norm(b.e.sysAu.map((v) => -v));
      const pole = basis ? basis.z : (sp.pole ? M.radecToXyz(sp.pole[0], sp.pole[1], 1) : Z_UP);
      const Lv = M.rotateView(R, L), Pv = M.rotateView(R, pole);
      const tex = !ev && vis && vis.tex ? this._planetTexOf(vis.tex, false) : null;
      const clouds = !ev && vis && vis.clouds ? this._planetTexOf(vis.clouds, false) : null;
      const night = !ev && vis && vis.night ? this._planetTexOf(vis.night, false) : null;
      const ringTex = !ev && vis && vis.ringTex ? this._planetTexOf(vis.ringTex, true) : null;
      const hasRing = sp.features.ring || (!ev && exo && exo.ring ? 1 : 0);
      const lCol = !ev && exo && hostModel && this.cam.host && this.cam.host.key !== SUN_HOST.key ? hostLightColor(hostModel) : [1, 1, 1];
      gl.uniform1i(u.u_kind, 1);
      // Linearise fallback sRGB display colour into linear light (matches stars above; avoids double gamma wash-out).
      gl.uniform3f(u.u_col, ...sp.rgb.map((c) => Math.pow(c, 2.2)));
      gl.uniform3f(u.u_light, Lv[0], Lv[1], Lv[2]); gl.uniform3f(u.u_pole, Pv[0], Pv[1], Pv[2]);
      gl.uniformMatrix3fv(u.u_body, false, basis ? viewToBody3(R, basis) : ID3);
      gl.uniform1f(u.u_u, 0); gl.uniform1f(u.u_surf, ev ? 0.5 : (mat ? mat.surf : 0.85)); gl.uniform1f(u.u_glow, 0);
      gl.uniform1f(u.u_gran, 1); gl.uniform1f(u.u_gamp, 0); gl.uniform1f(u.u_spots, 0); gl.uniform1f(u.u_seed, 0);
      gl.uniform1f(u.u_ring, hasRing); gl.uniform1f(u.u_band, sp.features.band); gl.uniform1f(u.u_atm, sp.features.atm);
      gl.uniform4f(u.u_texFlags, tex ? 1 : 0, clouds ? 1 : 0, night ? 1 : 0, ringTex ? 1 : 0);
      gl.uniform4f(u.u_pMat, !ev && mat ? mat.bump : 0, !ev && vis ? vis.ocean : 0, ev ? 0 : (mat ? mat.rough : 0.25), !ev && mat ? mat.atmAmp : (sp.features.atm ? 0.55 : 0));
      gl.uniform4f(u.u_exo, !ev && exo ? exo.type : 0, exo ? exo.seed : 0, exo ? exo.heat : 0, exo ? exo.param : 0);
      gl.uniform3f(u.u_atmCol, ...(mat ? mat.atmCol : [0.18, 0.48, 1.0]));
      gl.uniform3f(u.u_lightCol, lCol[0], lCol[1], lCol[2]);
      gl.uniform3f(u.u_exoA, ...(exo ? exo.colA : [0, 0, 0]));
      gl.uniform3f(u.u_exoB, ...(exo ? exo.colB : [0, 0, 0]));
      gl.uniform3f(u.u_exoC, ...(exo ? exo.colC : [0, 0, 0]));
      gl.uniform2f(u.u_ringR, ...(mat && mat.ring ? [mat.ring.inner, mat.ring.outer] : [1.24, 2.33]));
      const slots = [tex, clouds, night, ringTex];
      for (let i = 0; i < 4; i++) { gl.activeTexture(units[i]); gl.bindTexture(gl.TEXTURE_2D, slots[i] || this.blankTex); }
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindVertexArray(null);
  }

  // ------------------------------------------------------------------ picking, labels, card
  /** Screen position in CSS px of a camera-relative vector, or null when behind the camera or well off screen. */
  _proj(rel) {
    const v = this.vp, x = rel[0], y = rel[1], z = rel[2];
    const w = v[3] * x + v[7] * y + v[11] * z + v[15];
    if (w <= 1e-30) return null;
    const nx = (v[0] * x + v[4] * y + v[8] * z + v[12]) / w, ny = (v[1] * x + v[5] * y + v[9] * z + v[13]) / w;
    if (nx < -1.1 || nx > 1.1 || ny < -1.1 || ny > 1.1) return null;
    return [(nx * 0.5 + 0.5) * this.cssW, (0.5 - ny * 0.5) * this.cssH];
  }
  /** Like _proj, but null only for points behind the camera: off-screen points still give a (possibly far) screen position. */
  _projAll(rel) {
    const v = this.vp, x = rel[0], y = rel[1], z = rel[2];
    const w = v[3] * x + v[7] * y + v[11] * z + v[15];
    if (w <= 1e-30) return null;
    return [((v[0] * x + v[4] * y + v[8] * z + v[12]) / w * 0.5 + 0.5) * this.cssW, (0.5 - (v[1] * x + v[5] * y + v[9] * z + v[13]) / w * 0.5) * this.cssH];
  }
  /**
   * What is under (px, py) in CSS px within maxPx, or null: { kind: 'star', id, idx } | { kind, id } | { kind: 'group', id }.
   * One star candidate (the brightest in reach, priority 20) and one object candidate (pickObjects) go through choosePick:
   * planets and the group marker (10) beat stars (20), which beat small bodies (30).
   */
  _pickAt(px, py, maxPx) {
    const cam = this.cam, st = this.st;
    let bi = -1, bm = Infinity, bd = 0;
    const starsPick = cam.frame === 'system' || this._gf >= GALAXY_PICK_MIN;   // faded-out stars (and every star in the cosmos frame) are not picked
    const sp = starsPick ? this._pos() : null;
    for (let i = 0; starsPick && i < st.n; i++) {
      const rel = F.relFromCam(cam, [sp[3 * i], sp[3 * i + 1], sp[3 * i + 2]]);
      const q = this._proj(rel); if (!q) continue;
      const reach = Math.max(maxPx, this.dyn.get(i) || 0), d = Math.hypot(q[0] - px, q[1] - py);
      if (d > reach) continue;
      const distPc = Math.hypot(...rel) / F.unitsPerPc(cam), m = M.apparentMag(st.gal[SF * i + 3], distPc);
      if (m < bm) { bm = m; bi = i; bd = d; }
    }
    const cands = [];
    if (bi >= 0) cands.push({ sel: this._starSel(bi), priority: kindSpec('star').pick.priority, d: bd });
    cands.push(pickObjects(this._vis, this._groups, px, py, maxPx, { project: this._pj, framePos: this._fp, reach: (e) => this.dyn.get(e.id) || 0, skyFade: skyFadeOf(cam), galaxyFade: this._gf }));
    for (const h of this._home) {                                // the home markers (section 19.3.9): picking opens the Sun's or the Milky Way's card
      const d = h.screen ? Math.hypot(h.screen[0] - px, h.screen[1] - py) : Infinity;
      if (h.alpha >= GALAXY_PICK_MIN && d <= Math.max(maxPx, 8)) cands.push({ sel: { ...h.sel }, priority: 5, d });
    }
    const win = choosePick(cands);
    return win ? this._pickTarget(win.sel) : null;   // the Sun's marker stays kind 'sun' (drawn where Earth sees it); its card is star 0's
  }
  /** A group marker of another star stands for that star: picking it selects the host star (whose card lists the planets). */
  _pickTarget(sel) {
    const t = groupTarget(sel);
    if (t === sel || t.kind !== 'star') return sel;
    const idx = this._starIdx(t.id);
    return idx >= 0 ? this._starSel(idx) : sel;                  // the host is not in the star list: keep the group
  }
  /**
   * The target of a search (section 23.5), by its ids in order of preference: a star key or alias ('gdr3:…', 'hip:…', an archive host's id)
   * or a record id. The first id this view has is selected with its card pinned; the camera does not move (Go there is one click away).
   * A solar-system body first switches to the Solar system scene, where it is drawn. A record not drawn in this frame (an exoplanet, a black
   * hole in a binary) selects its host star, whose card lists it. Returns what was selected ('star' | 'object' | 'solar' | 'host'), or null
   * when none of the ids is loaded yet.
   */
  selectTarget(ids) {
    for (const id of ids || []) {
      const key = this._alias.get(id) || (this._keyIdx.has(id) ? id : null);
      if (key) { const i = this._starIdx(key); if (i >= 0) { this._select(this._starSel(i)); return 'star'; } }
      const o = this.store.get(id);
      if (!o) continue;
      const sel = { kind: o.kind, id };
      if (o.kind === 'sun') { this._select(this._starSel(0)); return 'star'; }
      if (this._planFor(sel).type === 'solar-scene') {
        this.setScene('solar');
        if (this.scene !== 'solar') continue;
        this._refreshVisible();
        if (this._valid(sel)) { this._select(sel); return 'solar'; }
        continue;
      }
      this._visSig = ''; this._refreshVisible();
      if (this._valid(sel)) { this._select(sel); return 'object'; }
      const hk = o.host ? this.store.resolveHost(o.host) : null, hi = hk ? this._starIdx(hk) : -1;
      if (hi >= 0) { this._select(this._starSel(hi)); return 'host'; }
    }
    return null;
  }
  _select(sel) {
    this.sel = sel; this._cardSig = ''; this._cardT = 0;
    if (sel.kind === 'star') this._system(sel.idx);
    else if (sel.kind === 'sun') this._system(0);
  }
  _selKey(sel) { return sel ? (sel.kind === 'star' ? 's' + sel.idx : sel.kind + ':' + sel.id) : ''; }
  _entry(id) { for (const e of this._vis) if (e.id === id) return e; return null; }
  /** Camera-relative position of a selection in the camera's frame, or null when it is not drawn. */
  _selPos(sel) {
    const cam = this.cam;
    if (sel.kind === 'star') return F.relFromCam(cam, this._starPc(sel.idx));
    if (sel.kind === 'group') { const host = String(sel.id).replace(/^group:/, ''), g = this._groups[host]; return g ? framePos({ galPc: g.pcPos, host, group: true }, cam) : null; }
    const e = this._entry(sel.id);
    if (e) return framePos(e, cam);
    const h = this._homeOf(sel); return h ? h.rel : null;           // the Sun in the cosmos frame: only its home marker
  }
  /** This frame's home marker for a selection (the Sun's or the Milky Way centre's), or null. */
  _homeOf(sel) { return this._home.find((h) => h.sel.kind === sel.kind && h.id === sel.id) || null; }
  _valid(sel) {
    if (!sel) return false;
    if (sel.kind === 'star') return !!this.st.meta[sel.idx];
    if (sel.kind === 'group') { const g = this._groups[String(sel.id).replace(/^group:/, '')]; return !!(g && g.grouped); }
    return !!this._entry(sel.id) || !!this._homeOf(sel);
  }
  _hoverPick() {
    const c = this.cam, h = this.hover;
    const sig = `${this._ver}|${this._motionNo}|${h.x.toFixed(1)},${h.y.toFixed(1)}|${c.pos.join(',')}|${c.yaw}|${c.pitch}|${c.frame}|${this.cssW}x${this.cssH}`;
    if (sig !== this._pickSig) { this._pickSig = sig; this._pickSel = this._pickAt(h.x, h.y, PICK_PX); }
    return this._pickSel;
  }
  _fromYou(rel) {
    return fmtDistPc(Math.hypot(...rel) / F.unitsPerPc(this.cam));   // by value, not by frame: AU, pc, kpc or Mpc (section 18.5.2); solar-system objects read in AU too
  }
  /**
   * The planet list of a host star's card (renderStarCard's `children`), or null for a star without any. It lists every child of
   * the star whatever the evidence view or layers say, because the planets exist whether or not their positions are drawn. A
   * child has a Go button only while it is drawn (not in the Evidence view, its layer on) and the card is pinned.
   */
  _childrenFor(key, pinned) {
    const kids = this.store.childrenOf(key);
    if (!kids.length) return null;
    const off = [...new Set(kids.map((o) => layerOf(o.kind)).filter((l) => l && this.layers[l] === false))];
    const ofGalaxy = kids.every((o) => o.parent && !o.host);      // a galaxy's black holes sit at its centre, a measured position: the Evidence view keeps their Go there
    // section 20.8: in the Evidence view a hosted record is hidden when its own placement is illustrative (its evidence, or greyed beyond its valid range)
    const hiddenHere = (o) => this.evidence && !ofGalaxy && (o.evidence === 'illustrative' || !!(this.store.placement(o.id) || {}).greyed);
    const nHidden = kids.filter(hiddenHere).length;
    const groups = childGroups(kids, fmtNum).map((g) => ({ title: g.title, items: g.items.map((it) => ({ name: it.name, line: it.line, tier: it.tier,
      // a galaxy's black hole is drawn only once resolved (smbhVisible), so going to it selects it first: a selected one is always drawn
      onGo: pinned && !off.length && !hiddenHere(it.o) ? () => { const s = { kind: it.o.kind, id: it.o.id }; if (it.o.parent && !it.o.host) this._select(s); this._go(s); } : null })) }));
    const items = groups.flatMap((g) => g.items);
    const label = (id) => (layerDefs().find((l) => l.id === id) || { label: id }).label;
    const note = nHidden === kids.length ? 'Their positions on their orbits are illustrative, so the Evidence view hides them.'
      : nHidden ? `${nHidden} of them ${nHidden === 1 ? 'is' : 'are'} drawn at an illustrative position, so the Evidence view hides ${nHidden === 1 ? 'it' : 'them'}.`
      : off.length ? `The ${off.map(label).join(' and ')} layer is off, so they are not drawn.` : null;
    return { groups, items, total: kids.length, note };   // one heading per kind: 'Exoplanets · 7', 'Black holes · 1'
  }
  _renderCard(sel, pinned) {
    const rel = this._selPos(sel);
    if (sel.kind === 'star') {
      const onGo = pinned ? () => this._go(sel) : undefined;
      const m = this.st.meta[sel.idx], md = this._modelFor(sel.idx), s = this._system(sel.idx), dSun = m.kind === 'sun' ? 0 : Math.hypot(...this._starPc(sel.idx));
      const sub = m.kind === 'sun' ? 'The Sun' : m.kind === 'ctx' ? 'Bright star (XHIP parallax)' : `${fmtNum(dSun)} pc · ${fmtNum(dSun * LY)} ly from the Sun`;
      // prefer_record (section 17.8): the curated distance (with its paper) replaces the Distance row, and the Gaia single-star value is listed as not used
      const rec = m.kind === 'sun' ? null : this.store.starRecord(m.key), pv = s && s.payload && s.payload.values && s.payload.values.dist_pc;
      const pref = rec ? preferredDistanceRows(rec, { bjPc: Number.isFinite(m.gaiaPc) ? m.gaiaPc : m.kind === 'obj' && pv && Number.isFinite(pv.v) ? pv.v : null }) : null;
      const model = pref ? { ...md, notes: [...(md.notes || []), ...pref.notes] } : md;
      renderStarCard(this.card, model, { title: this._starName(sel.idx), subtitle: sub, distFromCameraText: this.evidence ? null : this._fromYou(rel), onGo, distRows: pref ? pref.rows : null,
        // the Gaia credit row (section 18.12): every Gaia star, and the archive stars that carry Gaia DR3 ids (NEA hosts) or Gaia values (the bh-curated companions)
        dataRow: m.kind === 'gaia' || (m.kind === 'obj' && m.id.startsWith('gdr3:')) || (rec && rec.provenance && rec.provenance.dataset === 'bh-curated') ? gaiaDataRow() : null,
        children: this._childrenFor(m.key, pinned),
        // the catalogue epoch of the position and what the clock's motion does to it (section 21.6.3); the Sun and archive hosts without pm have no motion row to show beyond 'not applied'
        epochRow: m.kind === 'gaia' ? starEpochRow(this.gaiaEpoch, 'Gaia DR3') : m.kind === 'ctx' ? starEpochRow(Number.isFinite(m.epoch) ? m.epoch : 1991.25, 'Hipparcos, XHIP') : null,
        motionRow: m.kind === 'sun' ? null : starMotionRow({ kind: m.pm && m.kind === 'obj' ? 'ctx' : m.kind, pm: m.pm }, { clockYear: julianYearOfJd(this.clock.jd), epoch: m.kind === 'ctx' ? (Number.isFinite(m.epoch) ? m.epoch : 1991.25) : this.gaiaEpoch }),
        loading: !!s && s.state === 'loading' && pinned, error: s && s.state === 'error' ? `Could not load system details: ${s.error}` : null });
      return;
    }
    const plan = this._planFor(sel), goLabel = plan.type === 'solar-scene' ? 'Show in the Solar system' : plan.type === 'look' ? 'Turn to it' : 'Go there';
    const onGo = pinned ? () => this._go(sel) : undefined;     // clusters too: their plan is fly-galaxy
    const goDisabled = this._hostMissing(plan) ? 'host star not in this view' : null;
    if (sel.kind === 'group') {
      const host = String(sel.id).replace(/^group:/, ''), g = this._groups[host];
      const names = this._vis.filter((e) => e.host === host).sort((a, b) => a.spec.pick.priority - b.spec.pick.priority).map((e) => e.o.name);
      const sub = names.length ? `In this view: ${names.slice(0, 6).join(', ')}${names.length > 6 ? ` and ${names.length - 6} more` : ''}` : null;
      const rows = Object.entries(g.byKind).map(([k, n]) => { const sp = kindSpec(k); const noun = sp ? sp.noun[n === 1 ? 0 : 1] : k; return [noun.charAt(0).toUpperCase() + noun.slice(1), String(n), 'measured', 'objects in this view']; });
      renderBodyCard(this.card, { title: g.name, subtitle: sub, rows, onGo, goLabel, goDisabled });
      return;
    }
    if (sel.kind === 'sun') {                                     // the Sun's marker: star 0's card, placed where the marker is
      const s = this._system(0);
      renderStarCard(this.card, this._modelFor(0), { title: this._starName(0), subtitle: 'The Sun', distFromCameraText: this.evidence || !rel ? null : this._fromYou(rel), onGo, goLabel,
        loading: !!s && s.state === 'loading' && pinned, error: s && s.state === 'error' ? `Could not load system details: ${s.error}` : null });
      return;
    }
    const e = this._entry(sel.id);
    const c = e.spec.card(e.o, { fromYou: this.evidence ? null : fromYouFor(e, rel, (r) => this._fromYou(r)), evidence: this.evidence, fmtNum,
      place: this.store.placement(e.id), lensing: this._lens && this._lens.get(e.id) || null, lensSimplified: this.lensSimplified, hostName: e.host ? this.store.hostName(e.host) : null,
      hostRecord: e.host ? this.store.starRecord(e.host) : null, parentName: e.o.parent ? this.store.hostName(e.o.parent) : null, children: e.kind === 'galaxy' ? this.store.childrenOf(e.id) : undefined,
      // Phase 5 (section 20): the drawn date and what the card says about it, the validity of the placement, a small body's elements, Earth, the cluster's members
      mjd: this.store.mjd, payloadMjd: this.payloadMjd, validity: this.store.validity(e.id), mover: this.store.mover(e.id), earthAu: this._earthLive || undefined, members: this._membersCtx(e.o),
      image: this.images && this.images.enabled ? this.images.imageInfo(e.id) : null });   // Phase 7 (section 22.11): the image rows, only while its image is drawn
    // a galaxy lists its black holes with a Go there each (they are drawn only when resolved, see _childrenFor)
    const children = e.kind === 'galaxy' ? this._childrenFor(e.id, pinned) : null;
    const ex = this._ephemRows(e);
    let rows = c.rows;
    if (ex) { const at = c.rows.findIndex((r) => r[0] === 'From you' || r[0] === 'Colour and lighting'); rows = c.rows.slice(); rows.splice(at < 0 ? rows.length : at, 0, ...ex.rows); }
    renderBodyCard(this.card, { title: c.title, subtitle: c.subtitle, rows, notes: ex && ex.notes.length ? [...(c.notes || []), ...ex.notes] : c.notes, onGo, goLabel, goDisabled, children });
  }
  /** The shared ephemeris rows (section 21.7.4) of an Earth, Moon or planet card, at the clock's date: DE441 envelope, geometric convention. Null for other records. */
  _ephemRows(e) {
    if (!e || !e.id.startsWith('ss:') || (e.kind !== 'planet' && e.kind !== 'moon')) return null;
    const body = e.o.name, jd = this.clock.jd;
    return ephemerisRows({ body, jd, validity: ephemValidity(jd, body.toLowerCase()), convention: 'geometric', moonDiameterDeg: MOON_MEAN_DIAMETER_DEG });
  }
  _updateCard(t) {
    let sel = null, pinned = false;
    if (!this.locked) {
      if (this.sel && this._valid(this.sel)) { sel = this.sel; pinned = true; }
      else if (this.hover) sel = this._hoverPick();
    }
    const hide = () => { this.card.hidden = true; this._cardT = 0; };
    if (!sel || !this._valid(sel)) return hide();
    const key = this._selKey(sel) + (pinned ? 'P' : 'h'), stale = key !== this._cardSig;
    const busy = pinned && this.card.matches(':hover');           // do not rebuild the card under the pointer (it would eat a click)
    const dated = !busy && this._motionNo !== this._cardMotion && t - this._cardT > 250;   // the date moved: refresh the card at most 4 times a second
    if (stale || dated || (!busy && t - this._cardT > (pinned ? 1000 : 250)) || this.card.hidden) {
      this._renderCard(sel, pinned);
      this._cardSig = key; this._cardT = t; this._cardMotion = this._motionNo;
    }
    this.card.hidden = false;
    this.card.classList.toggle('pinned', pinned);
    if (pinned) { this.card.style.transform = ''; return; }
    const rel = this._selPos(sel), p = rel && this._proj(rel);
    if (!p) return hide();
    const cw = this.card.offsetWidth || 240, ch = this.card.offsetHeight || 120;
    let x = p[0] + 16, y = p[1] + 16;
    if (x + cw > this.cssW - 8) x = p[0] - cw - 16;
    if (y + ch > this.cssH - 8) y = p[1] - ch - 16;
    this.card.style.transform = `translate(${Math.max(8, x)}px, ${Math.max(8, y)}px)`;
  }
  _labelCandidates() {
    const out = [], cam = this.cam, st = this.st;
    const hostPx = cam.frame === 'system' && !this._inSun() ? this.dyn.get(cam.host.idx) || 0 : 0;   // no labels on top of a star's disc
    const hostP = hostPx > 20 ? this._proj(F.relFromCam(cam, cam.host.pc)) : null;
    const sunMarker = !F.isHosted(cam.frame) && this._vis.some((e) => e.id === SUN_HOST.key);        // the marker is labelled "Sun": not twice
    if (this.layers.starNames && (cam.frame === 'system' || this._gf >= GALAXY_PICK_MIN)) {          // not labelled once galaxyFade has taken the stars below 0.25
      for (const i of this.namedIdx) {
        if (i === 0 && sunMarker) continue;
        const rel = F.relFromCam(cam, this._starPc(i)), p = this._proj(rel); if (!p) continue;
        if (hostP && Math.hypot(p[0] - hostP[0], p[1] - hostP[1]) < hostPx * 1.5) continue;
        const mag = M.apparentMag(st.gal[SF * i + 3], Math.hypot(...rel) / F.unitsPerPc(cam));
        if (mag > 6) continue;
        out.push({ x: p[0], y: p[1], key: mag, text: st.meta[i].name });
      }
    }
    const L = labelCandidates(this._vis, this._groups, { project: this._pj, framePos: this._fp, discPx: (e) => this.dyn.get(e.id) || 0, skyFade: skyFadeOf(cam), galaxyFade: this._gf });
    for (const l of L) out.push(l);
    for (const h of this._home) if (h.screen && h.screen[0] > 0 && h.screen[0] < this.cssW && h.screen[1] > 0 && h.screen[1] < this.cssH) out.push({ x: h.screen[0], y: h.screen[1], key: -1e9, text: h.text, alpha: h.alpha, rgb: h.rgb });   // ahead of every other label
    return out;
  }
  _overlay(t) {
    const lab = this.lab, W = this.cssW, H = this.cssH, dpr = this.dpr;
    lab.setTransform(dpr, 0, 0, dpr, 0, 0);
    lab.clearRect(0, 0, W, H);
    lab.font = '12px "IBM Plex Mono", ui-monospace, Menlo, Consolas, monospace';
    lab.textBaseline = 'middle';
    lab.shadowColor = 'rgba(5, 7, 11, 0.9)'; lab.shadowBlur = 4;
    const cands = this._labelCandidates().sort((a, b) => a.key - b.key);
    const placed = [];
    for (const L of cands) {
      if (placed.length >= MAX_LABELS) break;
      const w = lab.measureText(L.text).width;
      const box = { x0: L.x + 6, y0: L.y - 7, x1: L.x + 10 + w, y1: L.y + 7 };
      if (placed.some((b) => box.x0 < b.x1 && box.x1 > b.x0 && box.y0 < b.y1 && box.y1 > b.y0)) continue;
      placed.push(box);
      const la = (L.alpha != null ? L.alpha : 1) * (L.greyed ? GREY_ALPHA + 0.25 : 1);   // a direction-only label fades with the sky (skyFade); a greyed one (beyond its valid range) is fainter and grey
      const rgb = L.greyed ? '170, 172, 178' : L.rgb ? L.rgb.map((v) => Math.round(255 * v)).join(', ') : '233, 230, 223';   // a home label has its marker's colour
      lab.fillStyle = `rgba(${rgb}, ${(0.9 * la).toFixed(3)})`;
      lab.beginPath(); lab.arc(L.x, L.y, 1.6, 0, Math.PI * 2); lab.fill();
      lab.fillStyle = `rgba(${rgb}, ${(0.8 * la).toFixed(3)})`;
      lab.fillText(L.text, L.x + 8, L.y);
    }
    lab.shadowBlur = 0;
    if (this.sel && this._valid(this.sel)) {                      // ring around the selected object while it is still a speck
      const rel = this._selPos(this.sel), p = rel && this._proj(rel), px = this.dyn.get(this.sel.kind === 'star' ? this.sel.idx : this.sel.id) || 0;
      if (p && px < 14) { lab.strokeStyle = 'rgba(242, 184, 75, 0.85)'; lab.lineWidth = 1.5; lab.beginPath(); lab.arc(p[0], p[1], 11, 0, Math.PI * 2); lab.stroke(); }
    }
    if (this.locked) {                                            // crosshair
      const cx = W / 2, cy = H / 2;
      lab.strokeStyle = 'rgba(233, 230, 223, 0.7)'; lab.lineWidth = 1;
      lab.beginPath(); lab.moveTo(cx - 8, cy); lab.lineTo(cx - 3, cy); lab.moveTo(cx + 3, cy); lab.lineTo(cx + 8, cy);
      lab.moveTo(cx, cy - 8); lab.lineTo(cx, cy - 3); lab.moveTo(cx, cy + 3); lab.lineTo(cx, cy + 8); lab.stroke();
      const xh = this._crosshairTarget(t);
      if (xh) {
        lab.textAlign = 'center'; lab.lineJoin = 'round'; lab.lineWidth = 3.5; lab.strokeStyle = 'rgba(5, 7, 11, 0.9)';   // outlined: stays readable on a bright disc
        const line = (text, y, fill) => { lab.strokeText(text, cx, y); lab.fillStyle = fill; lab.fillText(text, cx, y); };
        line(xh.name, cy + 24, 'rgb(240, 237, 230)');
        let y = cy + 40;
        if (xh.dist) { line(xh.dist, y, 'rgb(225, 222, 214)'); y += 16; }          // a direction-only target has no distance
        line(xh.turn ? 'G to turn to it' : 'G to autopilot', y, 'rgb(250, 200, 100)');
        lab.textAlign = 'start'; lab.lineWidth = 1;
      }
    }
    this._updateCard(t);
    this._hud(t);
  }
  /** The object nearest the screen centre within XHAIR_DEG, refreshed at ~10 Hz: { name, dist } or null. */
  _crosshairTarget(t) {
    if (t - this._xhT < XHAIR_MS) return this._xh;
    this._xhT = t;
    const sel = this._pickAt(this.cssW / 2, this.cssH / 2, XHAIR_DEG * D2R * this.pxPerRad);
    if (!sel || !this._valid(sel)) return (this._xh = null);
    if (sel.kind === 'star') this._system(sel.idx);             // prefetch: you may be about to fly there
    const rel = this._selPos(sel); if (!rel) return (this._xh = null);
    const d = Math.hypot(...rel), u = F.unitsPerPc(this.cam), e = sel.kind === 'star' || sel.kind === 'group' ? null : this._entry(sel.id);
    // Distance to the surface, like the HUD's Nearest row (radius in frame units).
    const rad = sel.kind === 'star' ? this._modelFor(sel.idx).radiusAu * u / AU_PER_PC : e && !e.atInfinity ? e.spec.arriveAu(e.o) * u / AU_PER_PC : 0;
    const surf = d > 0 ? rel.map((v) => v * Math.max(0, d - rad) / d) : rel;
    const name = sel.kind === 'star' ? this._starName(sel.idx) : sel.kind === 'group' ? this._groups[String(sel.id).replace(/^group:/, '')].name : e ? e.o.name : sel.kind === 'sun' ? 'Sun' : sel.id;   // no entry: a home marker
    const short = name.length > 28 && /^Gaia/i.test(name) ? 'Gaia …' + name.slice(-8) : name;
    const inf = !!(e && e.atInfinity);
    return (this._xh = { name: short, dist: inf ? null : this._fromYou(surf), turn: inf, sel });
  }
  /** "7 exoplanets (positions illustrative)" in a system frame of a star with planets, else ''. */
  _hostCountText() {
    const key = this._hostKey();
    return key && key !== SUN_HOST.key ? hostCountText(this.store, key, { evidence: this.evidence, layers: this.layers }) : '';
  }
  /** Visible object counts by kind in the unhosted frames ({} in a system), for the HUD's exoplanet, cluster and galaxy phrases; faded-out entries are not counted. */
  // section 20.8: in the galaxy frame the groups add the hosted records the Evidence view does not draw one by one (they exist, on their stars)
  _visCounts() { return F.isHosted(this.cam.frame) ? { counts: {}, direct: {} } : visibleCounts(this._vis.filter((e) => presenceOf(e) >= GALAXY_PICK_MIN), this.cam.frame === 'galaxy' ? this._groups : null); }
  _hudData() {
    const cam = this.cam, inSys = cam.frame === 'system', near = this._nearest(), near2 = this._nearBody(), vc = this._visCounts();
    return {
      scene: this.scene, frame: cam.frame, unit: F.levelOf(cam.frame).unit,
      hostName: inSys ? near.name : null,
      surfaceAu: inSys ? near.au : null,
      sunPc: F.worldPc(cam), speed: this.speedPc * F.unitsPerPc(cam), speedPc: this.speedPc, cruise: this._cruise(), cruisePc: this._cruise() / F.unitsPerPc(cam), auto: this.autoSpeed, throttle: this.throttle,
      starsOn: inSys || this._gf > 0,
      nearName: near2.name, nearText: Number.isFinite(near2.d) ? this._fromYou([near2.d]) : null, xhair: this.locked ? this._xh : null, ev: Math.log2(this.expo),
      limit: this.limit, locked: this.locked, counts: { ...this.counts }, objCounts: this.store.counts(), evidence: this.evidence,
      hostCount: this._hostCountText(), visCounts: vc.counts, visDirect: vc.direct,
      speedMode: hudSpeed(this.speedPc, this.ap && this.ap.obj, this._cruise() / F.unitsPerPc(cam)).mode, mwGlow: this._mwFade > 0.01,   // mwGlow: the credits line names the Milky Way glow while it shows (section 19.8)
      flying: !!this.ap, selected: this.sel && this._valid(this.sel) ? this._selKey(this.sel) : null,
    };
  }
  _hud(t) {
    if (t - this._hudT < 250) return;
    this._hudT = t;
    const h = this._hudData();
    h.dist = Math.hypot(...h.sunPc);
    this.hooks.onHud(h);
  }
}
