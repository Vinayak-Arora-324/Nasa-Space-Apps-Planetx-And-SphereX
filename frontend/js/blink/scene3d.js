// Scene3D: WebGL2 renderer and fly controls for scene3d.html (galaxy / system / cosmos frames).
import * as M from './scene3d-math.js';
import * as F from './scene3d-frames.js';
import { starModel, granulation } from './scene3d-physics.js';
import { Autopilot, arrivalDistance, suggestSpeed, autoThrottleSpeed, keepOutside, headingWeight, corridorDistance, THROTTLE, carrySpeed, SpeedTracker, hudSpeed } from './scene3d-nav.js';
import { combineMoveInput } from './scene3d-joystick.js';
import { renderStarCard, renderBodyCard } from './scene3d-card.js';
import { SkyClock, jdNow } from './skyclock.js';
import { VIEW_JD_RANGE, oscPath, motionSummary, evalMover } from './scene3d-motion.js';
import { planetOrbitPath, PLANET_IDS, EARTH_ORBIT_NP, ephemValidity, MOON_MEAN_DIAMETER_DEG } from './ephem.js';
import { loadLayers, saveLayers, layerOf, kindSpec, layers as layerDefs, fmtNum as regFmtNum, childGroups, isSupermassive, preferredDistanceRows, gaiaDataRow, starEpochRow, starMotionRow, ephemerisRows } from './scene3d-registry.js';
import { ObjectStore, visibleObjects, framePos, groupState, groupTarget, pickObjects, choosePick, labelCandidates, planGo, hostCountText,
  objectStarParams, starValuesFromRecord, resolveStarAliases, preferredStarPlacement, starSignature, billboardItems, lensingItems, lensVisible, homeMarkers, markerPoints, mergeStarSystem,
  INF_PC, MW_FADE_PC, skyFadeOf, fromYouFor, visibleCounts, galaxyFade, withSmbh, presenceOf, GALAXY_PICK_MIN, GREY_ALPHA, greyRgb } from './scene3d-objects.js';
import { galaxyQuad, galaxySurfacePc, GALAXY_VERTEX_FLOATS } from './scene3d-galaxy.js';
import { fmtDistPc } from './scene3d-format.js';
import { packLenses, lensParams, deflection, rhoOf } from './lensing.js';
import { orbitPath } from './scene3d-orbits.js';
import { createImageManager, imagesOffFromSearch } from './scene3d-images.js';
import { imageEligible, imagePlaneVertex, planeCoords, psiAt, imageAlpha, tileMesh, starMaskDiscs, tilePxRad } from './hips-tiles.js';
import { makeProgram, supportsHdr, HdrChain } from './scene3d-gl.js';
import * as S from './scene3d-shaders.js';
import { planetVisual, exoplanetVisual, hostLightColor, planetBasis, viewToBody3 } from './scene3d-planets.js';
import { smallBodyRadiusAu, smallBodyVisual, cometQuad, COMET_VERTEX_FLOATS } from './scene3d-smallbodies.js';
import { REF_EPOCH, STAR_FLOATS as SF, STAR_STRIDE, HOST_REFRESH_YEARS, dtYearsOf, julianYearOfJd, gaiaMotion, contextMotion, livePositions, starPosNow, putStarMotion, systemStarData, motionCounts } from './scene3d-stars.js';
import { getSystem } from '../api.js';
import { massOf, curvatureOf, wellGrid, cardRows as curveRows, radiusKmOf } from './spacetime.js';

const { D2R, LY_PER_PC: LY, V_EXPO } = M, { AU_PER_PC } = F;
const XHAIR_DEG = 2, XHAIR_MS = 100, CONE_DIST = 3000, CORE_SIGMA_PX = 0.42, LIMIT_DEFAULT = 12, LIMIT_MIN = 0, LIMIT_MAX = 25;
const MAX_LABELS = 40, MAX_TICK_MS = 100, LINE_REBUILD_DAYS = 30, MPERF_N = 240, MEMBER_RING_PX = 12, MEMBER_FAINT = 0.3, PICK_PX = 10, GO_DEG = 2, NEAR_PC = 0.05;
const MW_URL = './data/milkyway.webp', MW_K = 0.11, INTRO_S = 3.2, FLATTEN_S = 1.3, REVEAL_REF = 0.3, SNAP_FADE_S = 1.2, SNAP_DROP_S = 0.25;
const SUN_ABS_G = 4.67, SUN_BP_RP = 0.82, Z_UP = [0, 0, 1], ID3 = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]), ZERO3 = [0, 0, 0], ONE3 = [1, 1, 1];
const SUN_HOST = { idx: 0, key: 'ss:sun', name: 'Sun', pc: [0, 0, 0] };
const GROUP_RGB = [1, 0.92, 0.75], GROUP_PX_SIZE = 8, HOME_PX = 12, BB_GLOW_K = 0.08, BB_GLOW_MAX = 0.16, BB_RING = 0.4;
const IMG_BLACK = 0.03, IMG_GAIN = 0.9, IMG_DARKEN = 0.95, IMG_VERTEX_FLOATS = 11, IMG_MASK_MAX = 64, IMG_MASK_REF_ORDER = 5;
const IMG_MESH_GRID = 8, IMG_MESH_MARGIN = 4, IMG_MESH_INDICES = (IMG_MESH_GRID + 2 * IMG_MESH_MARGIN) ** 2 * 6, IMG_MESH_INNER = IMG_MESH_GRID ** 2 * 6;
const NEB_K = 0.45, NEB_MAX = 0.9, NEB_DARK = 1.6, NEB_QUAD = 1.3, NEB_PX_MAX = 2e5, LOOK_TURN_S = 0.8, GAL_K = 3 * NEB_K, GAL_MAX = 3 * NEB_MAX, FLY_POINT_STOP_PC = 1, LENS_PX_MAX = 2e4;
const WORLD_TRIPS = new Set(['star', 'galaxy', 'point', 'world-object']), NEB_MODE = { emission: 0, reflection: 1, planetary: 2, snr: 3, dark: 4 };
// the spacetime-curvature grid (spacetime.js): its saved on/off, colour, and the compact kinds whose card offers it
const CURVE_KEY = 'blink.scene3d.curvature', CURVE_RGB = [0.45, 0.78, 1.0], CURVE_ALPHA = 0.5;
const CURVE_KINDS = new Set(['star', 'sun', 'planet', 'moon', 'dwarf_planet', 'asteroid', 'comet', 'exoplanet', 'black_hole']);
const loadCurve = () => { try { return globalThis.localStorage.getItem(CURVE_KEY) === '1'; } catch { return false; } };
const saveCurve = (on) => { try { globalThis.localStorage.setItem(CURVE_KEY, on ? '1' : '0'); } catch { /* storage blocked */ } };
const MOVE_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyR', 'KeyF', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight']);
const CORNERS = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]];
const LAYOUTS = {
  stars: [STAR_STRIDE, [[3, 0], [1, 12], [3, 16], [3, 28]]], points: [32, [[3, 0], [2, 12], [3, 20]]], lines: [36, [[3, 0], [4, 12], [2, 28]]],
  bb: [56, [[3, 0], [2, 12], [4, 20], [1, 36], [4, 40]]], nebula: [56, [[2, 0], [2, 8], [4, 16], [2, 32], [4, 40]]],
  galaxy: [88, [[2, 0], [2, 8], [2, 16], [4, 24], [4, 40], [4, 56], [4, 72]]], lens: [32, [[2, 0], [2, 8], [4, 16]]],
  image: [44, [[3, 0], [2, 12], [2, 20], [4, 28]]], comet: [44, [[3, 0], [2, 12], [4, 20], [2, 36]]],
};
const STATIC_LAYOUT = { stars: 'stars', points: 'points', lineStars: 'lines', lineSys: 'lines', coneSolar: 'lines' };
const PROG_SPECS = [
  ['star', S.STAR_VS, S.STAR_FS, S.SPRITE_UNIFORMS_STAR], ['point', S.POINT_VS, S.SPRITE_FS, ['u_vp', 'u_eye', 'u_dpr']],
  ['line', S.LINE_VS, S.LINE_FS, ['u_vp', 'u_eye', 'u_a']], ['body', S.BODY_VS, S.BODY_FS, S.BODY_UNIFORMS],
  ['sky', S.SKY_VS, S.SKY_FS, ['u_tan', 'u_sky', 'u_v2w', 'u_k', 'u_skyRho', ...S.LENS_UNIFORMS]],
  ['bb', S.BB_VS, S.BB_FS, ['u_vp', 'u_k', 'u_dpr', ...S.LENS_FRAG_UNIFORMS]], ['nebula', S.NEBULA_VS, S.NEBULA_FS, ['u_k', 'u_dpr', ...S.LENS_FRAG_UNIFORMS]],
  ['galaxy', S.GALAXY_VS, S.GALAXY_FS, ['u_k', ...S.LENS_FRAG_UNIFORMS]], ['lens', S.LENS_VS, S.LENS_FS, ['u_halo']],
  ['image', S.IMAGE_VS, S.IMAGE_FS, S.IMAGE_UNIFORMS], ['comet', S.COMET_VS, S.COMET_FS, S.COMET_UNIFORMS],
];

const clamp = (v, a, b) => Math.min(b, Math.max(a, v)), ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const lerpLog = (a, b, t) => Math.exp(Math.log(a) + (Math.log(b) - Math.log(a)) * t);
const len3 = (v) => Math.hypot(v[0], v[1], v[2]), sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const hasRho = (r) => r[0] > 0 || r[1] > 0 || r[2] > 0 || r[3] > 0;
const slerp = (a, b, t) => { const w = Math.acos(clamp(a[0] * b[0] + a[1] * b[1] + a[2] * b[2], -1, 1)); if (w < 1e-6) return b.slice(); const s = Math.sin(w), ka = Math.sin((1 - t) * w) / s, kb = Math.sin(t * w) / s; return [a[0] * ka + b[0] * kb, a[1] * ka + b[1] * kb, a[2] * ka + b[2] * kb]; };
function innerIndices(full) {
  const cells = IMG_MESH_GRID + 2 * IMG_MESH_MARGIN, out = new Uint16Array(IMG_MESH_INNER);
  for (let j = IMG_MESH_MARGIN, q = 0; j < IMG_MESH_MARGIN + IMG_MESH_GRID; j++)
    for (let i = IMG_MESH_MARGIN; i < IMG_MESH_MARGIN + IMG_MESH_GRID; i++) out.set(full.subarray((j * cells + i) * 6, (j * cells + i) * 6 + 6), (q++) * 6);
  return out;
}

export const fmtNum = regFmtNum, LINE_MODE = { solid: 0, dashed: 1, dotted: 2 };
export const lineModeOf = (ev) => (ev === 'measured' ? 0 : ev === 'derived' ? 1 : 2);
export const lineRgba = ([r, g, b, a], greyed) => (!greyed ? [r, g, b, a] : [...greyRgb([r, g, b]), a * GREY_ALPHA]);
export function pathsToBuf(items) {
  let n = 0, k = 0;
  for (const it of items) n += Math.max(0, Math.floor(it.p.length / 3) - 1) * 2;
  const data = new Float32Array(n * 9);
  for (const it of items) {
    const p = it.p, m = Math.floor(p.length / 3), [r, g, b, a] = it.rgba; if (m < 2) continue;
    let total = 0, acc = 0;
    for (let i = 1; i < m; i++) total += Math.hypot(p[3 * i] - p[3 * i - 3], p[3 * i + 1] - p[3 * i - 2], p[3 * i + 2] - p[3 * i - 1]);
    for (let i = 0; i < m - 1; i++) {
      const i0 = 3 * i, i1 = i0 + 3, seg = Math.hypot(p[i1] - p[i0], p[i1 + 1] - p[i0 + 1], p[i1 + 2] - p[i0 + 2]);
      data[k++] = p[i0]; data[k++] = p[i0 + 1]; data[k++] = p[i0 + 2]; data[k++] = r; data[k++] = g; data[k++] = b; data[k++] = a; data[k++] = total > 0 ? acc / total : 0; data[k++] = it.mode;
      acc += seg;
      data[k++] = p[i1]; data[k++] = p[i1 + 1]; data[k++] = p[i1 + 2]; data[k++] = r; data[k++] = g; data[k++] = b; data[k++] = a; data[k++] = total > 0 ? acc / total : 1; data[k++] = it.mode;
    }
  }
  return { data, n };
}
export const linesToBuf = (polys, rgba, mode = 0) => pathsToBuf(polys.map((poly) => ({ p: poly.flat(), rgba, mode })));

export const LENS_FALLBACK = { windowMs: 3000, slowMs: 20, ratio: 1.5, gapMs: 250, baseFrames: 60, baseMin: 10 };
export const lensOffFromSearch = (s) => { try { return new URLSearchParams(s || '').get('lens') === '0'; } catch { return false; } };
export const lensBendsGlow = (e) => !!e && e.kind === 'black_hole' && (!isSupermassive(e.o) || e.o.parent === 'gal:milky_way');
export const newLensMonitor = () => ({ base: [], baseline: null, wasActive: false, active: 0, sum: 0, n: 0, mean: 0, simplified: false });
export function lensMonitorStep(m, dtMs, lensActive, cfg = LENS_FALLBACK) {
  if (m.simplified || !(dtMs > 0)) return m;
  if (dtMs > cfg.gapMs) { m.active = m.sum = m.n = 0; return m; }
  if (!lensActive) { m.base.push(dtMs); if (m.base.length > cfg.baseFrames) m.base.shift(); m.wasActive = false; m.active = m.sum = m.n = 0; return m; }
  if (!m.wasActive) { m.wasActive = true; m.baseline = m.base.length >= cfg.baseMin ? m.base.reduce((a, b) => a + b, 0) / m.base.length : null; m.active = m.sum = m.n = 0; }
  m.active += dtMs; m.sum += dtMs; m.n++;
  if (m.active >= cfg.windowMs) { m.mean = m.sum / m.n; if (m.mean > cfg.slowMs && (m.baseline == null || m.mean > cfg.ratio * m.baseline)) m.simplified = true; else m.active = m.sum = m.n = 0; }
  return m;
}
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
  constructor({ canvas, labels, card, ra, dec, radius = 3, onHud = () => {}, onScene = () => {}, onLost = () => {}, onEvidence = () => {}, onLayers = () => {}, onLensSimplified = () => {}, lensOff, imagesOff }) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('WebGL2 is not available in this browser.');
    const search = typeof location !== 'undefined' ? location.search : '', clock = new SkyClock({ jd: jdNow(Date.now()), minJd: VIEW_JD_RANGE.min, maxJd: VIEW_JD_RANGE.max, rate: 1 });
    const dtY = dtYearsOf(clock.jd), lensSimplified = lensOff != null ? !!lensOff : lensOffFromSearch(search);
    Object.assign(this, {
      canvas, labelsEl: labels, lab: labels.getContext('2d'), card, gl, target: { ra, dec, radius }, fovStars: clamp(radius * 2.5, 20, 70),
      hooks: { onHud, onScene, onLost, onEvidence, onLayers, onLensSimplified }, lensSimplified, imagesOff: imagesOff != null ? !!imagesOff : imagesOffFromSearch(search),
      _imgGeo: new Map(), _imgDraw: [], _imgA: new Map(), _visBySrc: null, _visById: new Map(), _visMapSrc: null, _visMap: new Map(),
      _lensMon: Object.assign(newLensMonitor(), { simplified: lensSimplified }), _lensFrame: this._noLenses(),
      _bufs: {}, _skip: new Int32Array(16), _noSkip: new Int32Array(16).fill(-1), _rhos: [0, 0, 0, 0], _scr3: [0, 0, 0], _v2wR: null, _v2wM: null, _tw: new Map(),
      cpu: {}, gpu: {}, limit: LIMIT_DEFAULT, evidence: false, bloomK: 1, bloomT: 0.45, ctx: [], gaia: null, namedIdx: [],
      layers: loadLayers(), curveOn: loadCurve(), _curve: null, store: new ObjectStore(), _ver: 0, clock, payloadMjd: null, gaiaEpoch: REF_EPOCH, _dtYears: dtY, _hostDt: dtY, _posStale: false, starMotion: { rv: 0, moving: 0 },
      _spos: new Float64Array(MPERF_N), _sposN: 0, _sposK: 0, _vNow: 0, _vLast: null, _motionNo: 0, _timeDirty: false, _hostSet: new Set(), _movRecs: [], _greySnap: new Uint8Array(0),
      _ptEntries: [], _ptData: null, _lineJd: null, _lineSel: '', _earthLive: null, _objectsLoaded: false, _mperf: new Float64Array(MPERF_N), _mperfN: 0, _mperfK: 0, _cardMotion: 0,
      _mem: { id: null, state: 'none', file: null, list: null, solid: null, highlighted: 0, starVer: -1 }, _memFiles: new Map(), _starVer: 0,
      _vis: [], _visAll: [], _bb: [], _gf: 1, _groups: {}, pxPerRad: 1,
      st: { n: 0, pos: new Float64Array(0), pos0: new Float64Array(0), vel: new Float64Array(0), posDt: 0, data: new Float32Array(0), gal: new Float32Array(0), meta: [] },
      counts: { gaia: 0, ctx: 0, obj: 0 }, keys: new Set(), joy: { x: 0, y: 0, ud: 0, boost: false }, touch: new Map(), pinch: null, hover: null, sel: null, locked: false, sys: new Map(), models: new Map(),
      _keyIdx: new Map(), _alias: new Map(), _starSig: null, _visSig: '', _bufHost: null, ap: null, dyn: new Map(), dpr: 1, cssW: 1, cssH: 1, vp: new Float32Array(16), R: M.lookRotation([1, 0, 0]),
      expo: 1, expoTarget: 1, vScan: 0, hdrBad: false, lost: false, running: false, _last: 0, _hudT: 0, _cardT: 0, _cardSig: '', _raf: 0, _pickSig: '', _pickSel: null, _frameNo: 0, _t: 0,
      autoSpeed: true, throttle: THROTTLE.def, _near: null, _nearNo: -1, _xh: null, _xhT: -1e9, speedPc: 0, _spd: new SpeedTracker(), _home: [], _mwFade: 0, _intro: null, _outro: null, _arrival: null, _snap: null, _userMoved: false, mwImg: null,
    });
    this.images = createImageManager({
      fetch: this.imagesOff ? null : (u) => fetch(u), now: () => performance.now(),
      decode: (b) => createImageBitmap(b, { imageOrientation: 'none', premultiplyAlpha: 'none', colorSpaceConversion: 'none' }),
      upload: (bm) => this._uploadTex(bm, { srgb: false, wrapS: gl.CLAMP_TO_EDGE }), release: (tex) => { if (!this.lost) this.gl.deleteTexture(tex); },
      env: { innerWidth: typeof window !== 'undefined' ? window.innerWidth : undefined, deviceMemory: typeof navigator !== 'undefined' ? navigator.deviceMemory : undefined }, search: this.imagesOff ? '?images=0' : '',
    });
    this._frame = this._frame.bind(this);
    this.clock.on('settle', () => { this._setStarDate(); if (this._dtYears !== this._hostDt) this._refreshHosts(true); });
    this._pj = (rel) => this._proj(rel); this._pjAll = (rel) => this._proj(rel, true); this._fp = (e) => framePos(e, this.cam);
    this.cam = this._startCam('stars'); this.fov = this.fovStars; this._initGL();
    const loadSky = (tries) => fetch(MW_URL).then((r) => { if (!r.ok) throw new Error(`${r.status}`); return r.blob(); }).then((bl) => createImageBitmap(bl))
      .then((bm) => { this.mwImg = bm; if (!this.lost) this.skyTex = this._uploadTex(bm, { srgb: true, wrapS: gl.REPEAT }); }).catch(() => { if (tries > 0) setTimeout(() => loadSky(tries - 1), 3000); });
    loadSky(2);
    const cone = linesToBuf(M.coneLines(ra, dec, radius, CONE_DIST), [1, 0.82, 0.55, 0.4]); this._put('lineStars', cone.data, cone.n);
    this._refreshVisible(); this._rebuildStars(); this._bind();
  }

  _dirty(objs = false) { this._ver++; this._pickSig = ''; this._near = null; if (objs) this._refreshObjectBuffers(); }
  _scratch(key, n) { let b = this._bufs[key]; if (!b || b.length < n) { let cap = b ? b.length : 256; while (cap < n) cap *= 2; b = this._bufs[key] = new Float32Array(cap); } return b.subarray(0, n); }
  _v2w() { if (this._v2wR !== this.R) { this._v2wR = this.R; this._v2wM = M.viewToWorld3(this.R); } return this._v2wM; }
  _bindLayout(buf, name) { const gl = this.gl, [st, attrs] = LAYOUTS[name]; gl.bindBuffer(gl.ARRAY_BUFFER, buf); for (let i = 0; i < attrs.length; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, attrs[i][0], gl.FLOAT, false, st, attrs[i][1]); } }
  _makeVao(buf, name) { const gl = this.gl; if (typeof gl.createVertexArray !== 'function') return null; const v = gl.createVertexArray(); gl.bindVertexArray(v); this._bindLayout(buf, name); gl.bindVertexArray(null); return v; }
  _initGL() {
    const gl = this.gl, d = (this.useHdr = !this.hdrBad && supportsHdr(gl)) ? '' : '#define LDR\n';
    this.hdr = this.useHdr ? new HdrChain(gl) : null;
    this.prog = Object.fromEntries(PROG_SPECS.map(([k, vs, fs, u]) => [k, makeProgram(gl, vs, fs, u, d)]));
    this._anisoExt = gl.getExtension('EXT_texture_filter_anisotropic') || gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic') || null;
    this._anisoMax = this._anisoExt ? Math.min(8, gl.getParameter(this._anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 1) : 1;
    this.skyTex = this.mwImg ? this._uploadTex(this.mwImg, { srgb: true, wrapS: gl.REPEAT }) : null;
    this.blankTex = this._makeBlankTex(); this._planetTex = this._planetTex || new Map();
    for (const ent of this._planetTex.values()) { ent.tex = ent.img ? this._uploadTex(ent.img, { srgb: true, wrapS: ent.clamp ? gl.CLAMP_TO_EDGE : gl.REPEAT }) : null; if (ent.tex) ent.state = 'ready'; }
    this.vaoEmpty = this.hdr ? this.hdr.vao : gl.createVertexArray(); this.dynBuf = {}; this.dynVao = {};
    for (const k of ['stars', 'points', 'bb', 'nebula', 'galaxy', 'lens', 'image', 'comet']) { this.dynBuf[k] = gl.createBuffer(); this.dynVao[k] = this._makeVao(this.dynBuf[k], k); }
    this.dynBuf.curve = gl.createBuffer(); this.dynVao.curve = this._makeVao(this.dynBuf.curve, 'lines');   // the spacetime-curvature grid
    const imgIdx = tileMesh(0, 0, IMG_MESH_GRID, IMG_MESH_MARGIN).indices;
    const mkIbo = (arr) => { const b = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, b); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, arr, gl.STATIC_DRAW); return b; };
    this.imgIbo = mkIbo(imgIdx); this.imgIboInner = mkIbo(innerIndices(imgIdx)); this._imgGeo = new Map(); this.images?.reset();
    this.maxPt = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE)[1]; this.gpu = {};
  }
  _uploadTex(bm, { srgb = true, wrapS = this.gl.CLAMP_TO_EDGE } = {}) {
    const gl = this.gl; if (this.lost) return null;
    const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, srgb ? gl.SRGB8_ALPHA8 : gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bm); gl.generateMipmap(gl.TEXTURE_2D);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, wrapS], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    if (this._anisoExt && this._anisoMax > 1) gl.texParameterf(gl.TEXTURE_2D, this._anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, this._anisoMax);
    gl.bindTexture(gl.TEXTURE_2D, null); return tex;
  }
  _makeBlankTex() {
    const gl = this.gl, tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.bindTexture(gl.TEXTURE_2D, null); return tex;
  }
  _planetTexOf(url, clamp = false) {
    if (!url || this.lost || !this._planetTex) return null;
    let ent = this._planetTex.get(url); if (ent) return ent.state === 'ready' ? ent.tex : null;
    ent = { state: 'loading', img: null, tex: null, clamp }; this._planetTex.set(url, ent);
    if (typeof fetch !== 'function' || typeof createImageBitmap !== 'function') { ent.state = 'error'; return null; }
    fetch(url).then((r) => { if (!r.ok) throw new Error(`${r.status}`); return r.blob(); })
      .then((bl) => createImageBitmap(bl, { imageOrientation: 'none', premultiplyAlpha: 'none', colorSpaceConversion: 'none' }))
      .then((bm) => { ent.img = bm; if (!this.lost) { ent.tex = this._uploadTex(bm, { srgb: true, wrapS: clamp ? this.gl.CLAMP_TO_EDGE : this.gl.REPEAT }); ent.state = ent.tex ? 'ready' : 'error'; } })
      .catch(() => { ent.state = 'error'; });
    return null;
  }
  _put(key, data, n) { this.cpu[key] = { data, n }; this._upload(key); }
  _upload(key) {
    const gl = this.gl, src = this.cpu[key]; if (!src || this.lost) return;
    const old = this.gpu[key]; if (old) { gl.deleteBuffer(old.b); if (old.vao && gl.deleteVertexArray) gl.deleteVertexArray(old.vao); }
    const b = gl.createBuffer(), lay = STATIC_LAYOUT[key]; gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, src.data, gl.STATIC_DRAW);
    this.gpu[key] = { b, n: src.n, vao: lay ? this._makeVao(b, lay) : null };
  }
  _bind() {
    const c = this.canvas;
    this._ev = [[window, 'keydown', (e) => this._key(e, true)], [window, 'keyup', (e) => this._key(e, false)], [window, 'blur', () => { this.keys.clear(); this.joy.x = 0; this.joy.y = 0; this.joy.ud = 0; }],
      [document, 'mousemove', (e) => { if (this.locked) this._look(e.movementX, e.movementY); }], [document, 'pointerlockchange', () => this._lockChange()],
      [c, 'pointerdown', (e) => this._pdown(e)], [c, 'pointermove', (e) => this._pmove(e)], [c, 'pointerup', (e) => this._pup(e)], [c, 'pointercancel', (e) => this._pup(e)],
      [c, 'pointerleave', (e) => { if (e.pointerType !== 'touch') this.hover = null; }], [c, 'wheel', (e) => this._wheel(e), { passive: false }], [c, 'webglcontextlost', (e) => this._onLost(e)], [c, 'webglcontextrestored', () => this._onRestored()]];
    for (const [t, ev, fn, opt] of this._ev) t.addEventListener(ev, fn, opt);
  }
  dispose() {
    for (const [t, ev, fn] of this._ev || []) t.removeEventListener(ev, fn);
    this.running = false; cancelAnimationFrame(this._raf);
    if (this._planetTex) { for (const ent of this._planetTex.values()) { if (ent.tex && !this.lost) this.gl.deleteTexture(ent.tex); ent.img?.close?.(); } this._planetTex.clear(); }
  }

  retargetCone(ra, dec, radius = this.target.radius) {
    this.target = { ra, dec, radius };
    const cone = linesToBuf(M.coneLines(ra, dec, radius, CONE_DIST), [1, 0.82, 0.55, 0.4]);
    this._put('lineStars', cone.data, cone.n);
    const cb = this._earthLive ? linesToBuf(M.coneLines(ra, dec, radius, 8), [1, 0.82, 0.55, 0.4]) : { data: new Float32Array(0), n: 0 };
    this._put('coneSolar', cb.data, cb.n);
    this._dirty();
  }
  lookAtRadec(ra, dec) { this._lookAt(M.radecToXyz(ra, dec, 1), null); }
  setContext(list) { this.ctx = list || []; this._rebuildStars(); }
  setGaia(payload) {
    if (!Array.isArray(payload?.rows)) return;
    const f = payload.fields || [], I = Object.fromEntries(['id', 'x', 'y', 'z', 'abs_g', 'bp_rp', 'd_lo', 'd_hi', 'pmra', 'pmdec', 'rv'].map((k) => [k, f.indexOf(k)])), cos2 = Math.cos(2 / 60 * D2R);
    if (Number.isFinite(payload.epoch)) this.gaiaEpoch = payload.epoch;
    this.gaia = { rows: payload.rows, I, match: (c) => { const cu = M.radecToXyz(c.ra, c.dec, 1), r = payload.rows.find((row) => { const d = Math.hypot(row[I.x], row[I.y], row[I.z]) || 1; return (row[I.x] * cu[0] + row[I.y] * cu[1] + row[I.z] * cu[2]) / d >= cos2 && Math.abs(M.apparentMag(row[I.abs_g], d) - c.vmag) < 1.5; }); return r ? 'gdr3:' + r[I.id] : null; } };
    this._rebuildStars();
  }
  setObjects(payload, { requery = false, merge = false, retarget = false } = {}) {
    const r = this.store.ingest(payload, { merge }); this._dirty();
    if (r.ok) {
      const m = Number.isFinite(payload?.query?.mjd) ? payload.query.mjd : (Number.isFinite(this.store.query?.mjd) ? this.store.query.mjd : null);
      const hasSmall = !!(payload?.kinds && ('asteroid' in payload.kinds || 'comet' in payload.kinds || 'dwarf_planet' in payload.kinds));
      if (!merge || hasSmall || this.payloadMjd === null) this.payloadMjd = m;
      this._movRecs = this.store.recs.filter((x) => x.mover); this._greySnap = Uint8Array.from(this._movRecs, (x) => +x.greyed);
      this._earthLive = this.store.placement('ss:earth')?.sysAu || null;
      if (!requery && !retarget && !this._objectsLoaded && m !== null) this.clock.setJd(m + 2400000.5, { source: 'query' });
      this._objectsLoaded = true; this._applyTime(true);
    }
    const { ra, dec, radius } = this.target, cb = this._earthLive ? linesToBuf(M.coneLines(ra, dec, radius, 8), [1, 0.82, 0.55, 0.4]) : { data: new Float32Array(0), n: 0 };
    this._put('coneSolar', cb.data, cb.n);
    if (this.scene === 'solar' && !requery && !merge && !retarget) this.cam = this._startCam('solar');
    if (starSignature(this.store.stars) !== this._starSig) this._rebuildStars(); else this._refreshObjectBuffers();
    this._cardSig = ''; return r;
  }
  _refreshObjectBuffers() { this._refreshVisible(); this._refreshGroups(); this._rebuildPoints(); this._rebuildLines(); }
  _earthAu() { const p = this._earthLive || this.store.earth?.position?.xyz_au; return Array.isArray(p) && p.length >= 3 && p.every(Number.isFinite) ? [p[0], p[1], p[2]] : null; }
  _hostKey() { return this.cam.frame === 'system' ? this.cam.host.key : null; }
  _rebuildPoints() {
    this._refreshVisible();
    const key = this._hostKey(), pts = [], ents = [];
    if (key) for (const e of this._vis) if (e.renderer === 'point') {
      const c = e.spec.color(e.o), g = !!e.greyed, rgb = g ? greyRgb(c) : c;
      pts.push(e.sysAu[0], e.sysAu[1], e.sysAu[2], e.spec.pointSize(e.o), g ? 0.9 * GREY_ALPHA : 0.9, rgb[0], rgb[1], rgb[2]); ents.push(e);
    }
    this._bufHost = key; this._ptEntries = ents; this._ptData = new Float32Array(pts); this._put('points', this._ptData, pts.length / 8);
  }
  _refillPoints() {
    const ents = this._ptEntries, d = this._ptData; if (!d || !ents.length || this._bufHost === null) return;
    for (let i = 0; i < ents.length; i++) { const a = ents[i].sysAu, o = 8 * i; d[o] = a[0]; d[o + 1] = a[1]; d[o + 2] = a[2]; }
    const g = this.gpu.points; if (g && !this.lost) { this.gl.bindBuffer(this.gl.ARRAY_BUFFER, g.b); this.gl.bufferSubData(this.gl.ARRAY_BUFFER, 0, d); }
  }
  _rebuildLines() {
    const key = this._hostKey(), items = [], ev = this.evidence; this._lineJd = this.clock.jd; this._lineSel = this._selOrbitKey();
    if (key === SUN_HOST.key) {
      for (const o of this.store.byKind.get('planet') || []) {
        const p = o.host === SUN_HOST.key && this.store.placement(o.id); if (!p?.sysAu) continue;
        const np = o.id === 'ss:earth' ? EARTH_ORBIT_NP : PLANET_IDS[o.id];
        items.push({ p: np ? planetOrbitPath(this.clock.jd, np, 160) : M.orbitCircle(len3(p.sysAu)).flat(), rgba: [0.6, 0.7, 0.95, 0.18], mode: lineModeOf(o.evidence || 'measured') });
      }
      const sel = this._lineSel && this.store.get(this._lineSel), m = sel && this.store.mover(sel.id);
      if (m?.model === 'kepler') { const ok = this.store.validity(sel.id).ok; if (ok || !ev) items.push({ p: oscPath(m, 256, 50), rgba: lineRgba([0.96, 0.78, 0.45, 0.5], !ok), mode: ok ? lineModeOf(sel.evidence || 'measured') : 2 }); }
    } else if (key) {
      for (const o of this.store.childrenOf(key)) {
        const spec = kindSpec(o.kind), greyed = !!this.store.placement(o.id)?.greyed;
        if (!spec?.hosted || (spec.layer && this.layers[spec.layer] === false) || (ev && (greyed || (o.evidence !== 'measured' && o.evidence !== 'derived')))) continue;
        const path = orbitPath(o); if (path.length) items.push({ p: path.flat(), rgba: lineRgba([0.55, 0.75, 0.9, 0.3], greyed), mode: greyed ? 2 : lineModeOf(o.evidence) });
      }
    }
    const lines = pathsToBuf(items); this._put('lineSys', lines.data, lines.n);
  }
  _selOrbitKey() { const s = this.sel; return s && (s.kind === 'asteroid' || s.kind === 'comet' || s.kind === 'dwarf_planet') && this.store.mover(s.id)?.model === 'kepler' ? s.id : ''; }
  get hasSolar() { return this.store.hasSolar; }
  get scene() { return this._inSun() ? 'solar' : 'stars'; }
  get fovDeg() { return this.fov; }
  get userMoved() { return this._userMoved; }
  resetUserMoved() { this._userMoved = false; }
  setLayer(id, on) {
    if (!(id in this.layers)) return;
    this.layers[id] = !!on; saveLayers(this.layers); this._dirty(true);
    if (this.sel && this.sel.kind !== 'star' && ((layerOf(this.sel.kind) === id && !on) || !this._valid(this.sel))) { this.sel = null; this._cardSig = ''; }
    this.hooks.onLayers(this.layers);
  }

  _rebuildStars() {
    const g = this.gaia, { ra, dec, radius } = this.target, ctxAlias = new Map();
    const ctx = g ? this.ctx.filter((c) => { if (M.separationDeg(c.ra, c.dec, ra, dec) >= radius) return true; const mk = g.match(c); if (mk) { ctxAlias.set('hip:' + c.hip, mk); return false; } return true; }) : this.ctx;
    const rows = g ? g.rows : [], cap = 1 + rows.length + ctx.length + this.store.stars.size;
    const pos = new Float64Array(3 * cap), vel = new Float64Array(3 * cap), gal = new Float32Array(SF * cap), meta = [], named = [0], keyIdx = new Map();
    const put = (key, m, p0, v0, abs, bp) => { pos.set(p0, 3 * k); if (v0) vel.set(v0, 3 * k); gal[SF * k + 3] = abs; gal.set(M.bpRpToRgb(bp), SF * k + 4); meta.push(m); keyIdx.set(key, k++); };
    let k = 0; put('ss:sun', { kind: 'sun', key: 'ss:sun', name: 'Sun', id: 'sun', abs: SUN_ABS_G, bp: SUN_BP_RP, d: 0 }, ZERO3, null, SUN_ABS_G, SUN_BP_RP);
    if (g) {
      const I = g.I;
      for (const r of rows) {
        const abs = Number.isFinite(r[I.abs_g]) ? r[I.abs_g] : 5, id = String(r[I.id]), xyz = [r[I.x], r[I.y], r[I.z]], mo = gaiaMotion(xyz, r[I.pmra], r[I.pmdec], r[I.rv], this.gaiaEpoch);
        put('gdr3:' + id, { kind: 'gaia', key: 'gdr3:' + id, id, dlo: r[I.d_lo], dhi: r[I.d_hi], bp: r[I.bp_rp], abs, name: null, pm: mo ? { pmra: r[I.pmra], pmdec: r[I.pmdec], rv: Number.isFinite(r[I.rv]) ? r[I.rv] : null } : null }, mo ? mo.pos : xyz, mo?.vel, abs, r[I.bp_rp]);
      }
    }
    for (const c of ctx) {
      const mo = contextMotion(c); if (c.name) named.push(k);
      put('hip:' + c.hip, { kind: 'ctx', key: 'hip:' + c.hip, hip: c.hip, name: c.name, d: c.d, vmag: c.vmag, bp: c.bpRp, abs: c.absMag, epoch: c.epoch, pm: mo.pm ? { pmra: c.pmra, pmdec: c.pmdec, rv: Number.isFinite(c.rv) ? c.rv : null } : null }, mo.pos, mo.vel, c.absMag, c.bpRp);
    }
    const { append, alias, prefer } = resolveStarAliases(this.store.stars, (key) => keyIdx.has(key));
    for (const [k0, v0] of ctxAlias) if (!alias.has(k0)) alias.set(k0, v0);
    for (const rec of append) {
      const sp = objectStarParams(rec), pm = rec.position?.pm, p0 = M.radecToXyz(sp.ra, sp.dec, sp.d);
      const mo = pm && Number.isFinite(pm.pmra) && Number.isFinite(pm.pmdec) ? gaiaMotion(p0, pm.pmra, pm.pmdec, pm.rv, Number.isFinite(rec.position.epoch) ? rec.position.epoch : REF_EPOCH) : null;
      put(rec.id, { kind: 'obj', key: rec.id, id: rec.id, rec, name: rec.name || null, d: sp.d, abs: sp.abs, bp: sp.bp, pm: mo ? { pmra: pm.pmra, pmdec: pm.pmdec, rv: Number.isFinite(pm.rv) ? pm.rv : null } : null }, mo ? mo.pos : p0, mo?.vel, sp.abs, sp.bp);
    }
    for (const [key, rec] of prefer) {
      const i = keyIdx.get(key), pl = i === undefined ? null : preferredStarPlacement(rec, { xyz: [pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]], abs: gal[SF * i + 3] }); if (!pl) continue;
      pos.set(pl.pos, 3 * i); gal[SF * i + 3] = pl.abs;
      const pm = meta[i].pm, mo = pm ? gaiaMotion(pl.pos, pm.pmra, pm.pmdec, pm.rv, REF_EPOCH) : null; if (mo) vel.set(mo.vel, 3 * i);
      Object.assign(meta[i], { abs: pl.abs, d: pl.d, gaiaPc: pl.gaiaPc, preferred: true });
    }
    const n = k; for (let i = 0; i < n; i++) putStarMotion(gal, i, [pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]], [vel[3 * i], vel[3 * i + 1], vel[3 * i + 2]]);
    const pos0 = pos.subarray(0, 3 * n), v0 = vel.subarray(0, 3 * n);
    this.st = { n, pos0, vel: v0, pos: Float64Array.from(pos0), posDt: 0, gal: gal.subarray(0, SF * n), data: gal.subarray(0, SF * n), meta };
    this.starMotion = motionCounts(meta); this._hostDt = this._dtYears; this._pos();
    this._keyIdx = keyIdx; this._alias = alias; this._starSig = starSignature(this.store.stars);
    this.store.setHostResolver({ key: (id) => this._alias.get(id) || (this._keyIdx.has(id) ? id : null), pc: (key) => { const i = this._keyIdx.get(key); return i === undefined ? null : this._starPc(i); } });
    for (const [key, i] of keyIdx) { const m = meta[i], rec = m.kind === 'gaia' && !m.name ? this.store.starRecord(key) : null; if (rec?.name) m.name = rec.name; }
    this.namedIdx = named; this.models.clear(); this.dyn.clear();
    // star indices changed: a star selection and star autopilot follow their key (an object selection keeps its id)
    if (this.sel?.kind === 'star') { const sk = alias.get(this.sel.id) || this.sel.id, i = keyIdx.get(sk); this.sel = i === undefined ? null : this._starSel(i); this._cardSig = ''; }
    if (this.ap?.type === 'star') {
      const ak = alias.get(this.ap.sel.id) || this.ap.sel.id, ai = keyIdx.get(ak);
      if (ai === undefined) this.ap = null;
      else { this.ap.sel = this._starSel(ai); this.ap.obj.retarget(this._starPc(ai)); }
    }
    this.counts = { gaia: rows.length, ctx: ctx.length, obj: append.length };
    if (this.cam.frame === 'system') { const hk = alias.get(this.cam.host.key) || this.cam.host.key, i = keyIdx.get(hk); this.cam.host = i === undefined ? { ...this.cam.host } : { ...this.cam.host, key: hk, idx: i, pc: this._starPc(i) }; }
    this._disarmIdx = null; this._starVer++; this._syncStarFrame(); this._dirty(true);
  }
  _syncStarFrame() {
    const st = this.st;
    if (!F.isHosted(this.cam.frame)) { st.data = st.gal; if (this.cpu.stars?.data === st.gal) return; }
    else { const hi = this.cam.host.idx, ok = hi >= 0 && hi < st.n; st.data = systemStarData(st.gal, st.pos0, st.vel, st.n, ok ? { pos: [st.pos0[3 * hi], st.pos0[3 * hi + 1], st.pos0[3 * hi + 2]], vel: [st.vel[3 * hi], st.vel[3 * hi + 1], st.vel[3 * hi + 2]] } : { pos: this.cam.host.pc, vel: ZERO3 }, AU_PER_PC); }
    this._put('stars', st.data, st.n);
  }
  _setStarDate() {
    const dt = dtYearsOf(this.clock.jd); if (dt === this._dtYears) return;
    this._dtYears = dt; this._motionNo++; this._pickSig = ''; this._near = null;
    if (this.cam?.frame === 'system' && this.st.n && this.cam.host.idx < this.st.n && this.st.meta[this.cam.host.idx]?.key === this.cam.host.key) this.cam.host = { ...this.cam.host, pc: this._starPc(this.cam.host.idx) };
    this._refreshHosts(false);
  }
  _starPc(i) { return starPosNow(this.st.pos0, this.st.vel, i, this._dtYears); }
  _pos() {
    const st = this.st;
    if (st.posDt !== this._dtYears || this._posStale) {
      const t0 = performance.now(); livePositions(st.pos0, st.vel, st.n, this._dtYears, st.pos); st.posDt = this._dtYears; this._posStale = false;
      this._spos[this._sposK] = performance.now() - t0; this._sposK = (this._sposK + 1) % MPERF_N; if (this._sposN < MPERF_N) this._sposN++;
    }
    return st.pos;
  }
  _refreshHosts(force = false) {
    if (!this.st.n || (!force && Math.abs(this._dtYears - this._hostDt) <= HOST_REFRESH_YEARS)) return false;
    this._hostDt = this._dtYears; this._pos();
    if (this.cam.frame === 'system') { const i = this._starIdx(this.cam.host.key); if (i >= 0) this.cam.host = { ...this.cam.host, idx: i, pc: this._starPc(i) }; }
    this.store.refreshHosts(); this._dirty(true); return true;
  }
  _starKey(i) { return this.st.meta[i].key; }
  _starIdx(key) { return this._keyIdx.get(key) ?? -1; }
  _starSel(i) { return { kind: 'star', id: this._starKey(i), idx: i }; }
  _starName(i) { const m = this.st.meta[i]; return this.sys.get(m.key)?.payload?.name || m.name || (m.kind === 'gaia' ? (/^Gaia/i.test(m.id) ? m.id : `Gaia DR3 ${m.id}`) : m.kind === 'obj' ? m.id : `HIP ${m.hip}`); }
  _modelFor(i) {
    let md = this.models.get(i); if (md) return md;
    const m = this.st.meta[i], system = this.sys.get(m.key)?.payload || undefined;
    md = m.kind === 'sun' ? starModel({ kind: 'sun', system }) : m.kind === 'gaia' ? starModel({ system: mergeStarSystem(system, this.store.starRecord(m.key)), absG: m.abs, bpRp: m.bp, distPc: len3(this._starPc(i)), kind: 'gaia' })
      : m.kind === 'obj' ? starModel({ system: system ? mergeStarSystem(system, m.rec) : { values: starValuesFromRecord(m.rec), notes: [] }, absG: m.abs, distPc: m.d, kind: 'obj' }) : starModel({ absG: m.abs, bpRp: m.bp, distPc: m.d, name: m.name, kind: 'ctx' });
    this.models.set(i, md); return md;
  }
  _system(i) {
    const m = this.st.meta[i], sid = m.kind === 'sun' ? 'sun' : m.kind === 'gaia' ? m.id : m.kind === 'obj' && m.id.startsWith('gdr3:') ? m.id.slice(5) : null;
    if (sid === null) return null;
    let s = this.sys.get(m.key); if (s) return s;
    s = { state: 'loading', payload: null, error: null }; this.sys.set(m.key, s);
    getSystem(sid).then((p) => { s.state = 'ok'; s.payload = p; }, (e) => { s.state = 'error'; s.error = e.message || String(e); }).finally(() => { const j = this._starIdx(m.key); if (j >= 0) this.models.delete(j); this._cardSig = ''; });
    return s;
  }

  _startCam(scene) {
    const { ra, dec } = this.target, { yaw, pitch: p0 } = M.yawPitchFromDir(M.radecToXyz(ra, dec, 1));
    if (scene === 'solar' && this.store.hasSolar) {
      const e = this._earthAu() || [1, 0, 0], eps = M.OBLIQUITY_DEG * D2R, nep = [0, -Math.sin(eps), Math.cos(eps)], toSun = M.norm([-e[0], -e[1], -e[2]]), side = M.norm(M.cross(nep, toSun));
      const off = M.norm([0, 1, 2].map((k) => 0.5 * toSun[k] + 0.8 * side[k] + 0.3 * nep[k])), pos = [e[0] + 0.004 * off[0], e[1] + 0.004 * off[1], e[2] + 0.004 * off[2]], v = M.yawPitchFromDir(sub3(e, pos));
      return F.makeCam({ frame: 'system', host: SUN_HOST, pos, yaw: v.yaw, pitch: clamp(v.pitch, -1.5, 1.5), speed: 0.002 });
    }
    return F.makeCam({ pos: [0, 0, 0], yaw, pitch: clamp(p0, -1.5, 1.5), speed: F.rangeOf('galaxy').speed, disarm: SUN_HOST.key });
  }
  _setScene(name) {
    if ((name === 'solar' && !this.store.hasSolar) || this._outro) return;
    this._takeOver(); this.ap = this.sel = this.hover = null; this.card.hidden = true; this._cardT = 0;
    this.cam = this._startCam(name); this._applyTime(true); this._syncStarFrame(); this._dirty(true); this.hooks.onScene(this.scene);
  }
  setScene(name) { this._userMoved = true; this._setScene(name); }
  toggleScene() { this.setScene(this.scene === 'stars' ? 'solar' : 'stars'); }
  resetView() { this.setScene(this.scene); }
  setEvidence(on) { this.evidence = !!on; this._cardSig = ''; this._xhT = -1e9; this.store.setEvidence(this.evidence); this._dirty(true); this.hooks.onEvidence(this.evidence); }
  toggleEvidence() { this.setEvidence(!this.evidence); }
  /** The card's spacetime-curvature checkbox: while on, the selected body gets its embedding-diagram grid (spacetime.js). Saved in localStorage. */
  setCurvature(on) { this.curveOn = !!on; saveCurve(this.curveOn); this._cardSig = ''; }
  toggleAutoSpeed() { if (this.autoSpeed) { const r = F.rangeOf(this.cam.frame); this.cam.speed = clamp(this._cruise(), r.min, r.max); } this.autoSpeed = !this.autoSpeed; this._hudT = 0; }
  _key(e, down) {
    const code = e.code; if (!down) { this.keys.delete(code); return; }
    if (e.metaKey || e.ctrlKey || e.altKey || this._outro) return;
    if (e.target?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName || '')) return;
    this._takeOver();
    if ((code === 'Space' || code === 'Enter') && e.target?.closest?.('[data-own-keys]')) return;
    if (MOVE_KEYS.has(code)) { this._userMoved = true; this.keys.add(code); this.ap = null; e.preventDefault(); return; }
    if (e.repeat) { if (code === 'Tab') e.preventDefault(); return; }
    if (code === 'Tab') { e.preventDefault(); this.toggleScene(); } else if (code === 'KeyH') this.resetView(); else if (code === 'KeyE') this.toggleEvidence();
    else if (code === 'KeyG') { this._userMoved = true; this._goFromCrosshair(); } else if (code === 'KeyT') this.toggleAutoSpeed();
    else if (code === 'Escape') { this._userMoved = true; if (this.ap) this.ap = null; else if (!this.locked && this.sel) { this.sel = null; this._cardSig = ''; } }
    else if (code === 'BracketLeft' || code === 'BracketRight') this.limit = clamp(this.limit + (code === 'BracketRight' ? 0.5 : -0.5), LIMIT_MIN, LIMIT_MAX);
  }
  _rel(e) { const r = this.canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
  _lock() { try { this.canvas.requestPointerLock?.()?.catch?.(() => {}); } catch {} }
  _lockChange() { this.locked = document.pointerLockElement === this.canvas; this.canvas.classList.toggle('locked', this.locked); this.hover = null; }
  _pdown(e) {
    if (this._outro) return;
    if (e.pointerType === 'touch') { const p = this._rel(e); this.touch.set(e.pointerId, { x: p.x, y: p.y, moved: 0 }); this.pinch = null; try { this.canvas.setPointerCapture(e.pointerId); } catch {} return; }
    if (e.button !== 0 || this.locked) return;
    this._takeOver(); this._userMoved = true;
    const p = this._rel(e), hit = this._pickAt(p.x, p.y, PICK_PX); if (hit) this._select(hit); else this._lock();
  }
  _pmove(e) {
    if (e.pointerType !== 'touch') { if (!this.locked) this.hover = this._rel(e); return; }
    const t = this.touch.get(e.pointerId); if (!t) return;
    const p = this._rel(e), dx = p.x - t.x, dy = p.y - t.y; t.x = p.x; t.y = p.y; t.moved += Math.hypot(dx, dy);
    if (t.moved >= 8 || this.touch.size >= 2) { this._takeOver(); this._userMoved = true; }
    if (this.touch.size === 1) this._look(dx, dy);
    else if (this.touch.size === 2) { const [a, b] = [...this.touch.values()], d = Math.hypot(a.x - b.x, a.y - b.y); if (this.pinch !== null) this._dolly((d - this.pinch) * 0.02); this.pinch = d; }
  }
  _pup(e) {
    if (e.pointerType !== 'touch') return;
    const t = this.touch.get(e.pointerId); this.touch.delete(e.pointerId); this.pinch = null;
    if (t && t.moved < 8 && this.touch.size === 0) { const hit = this._pickAt(t.x, t.y, PICK_PX); if (hit) { this._takeOver(); this._userMoved = true; this._select(hit); } else { this.sel = null; this._cardSig = ''; } }
  }
  _look(dx, dy) { const c = this.cam; if (!c || this.ap) return; const s = this.fov * D2R * 0.008; c.yaw -= dx * s; c.pitch = clamp(c.pitch - dy * s, -1.5, 1.5); }
  _dolly(a) { const c = this.cam, f = M.dirFromYawPitch(c.yaw, c.pitch), s = a * this._cruise(); for (let i = 0; i < 3; i++) c.pos[i] += f[i] * s; }
  _wheel(e) {
    e.preventDefault(); const cam = this.cam, r = F.rangeOf(cam.frame), dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY, k = Math.exp(-dy * 0.0015);
    if (this.autoSpeed) this.throttle = clamp(this.throttle * k, THROTTLE.min, THROTTLE.max); else cam.speed = clamp(cam.speed * k, r.min, r.max);
    this._hudT = 0;
  }
  setMoveInput({ x = 0, y = 0, ud = 0, boost = false } = {}) {
    if (this._outro) return;
    const nx = Number.isFinite(x) ? clamp(x, -1, 1) : 0, ny = Number.isFinite(y) ? clamp(y, -1, 1) : 0, nud = Number.isFinite(ud) ? clamp(ud, -1, 1) : 0;
    this.joy = { x: nx, y: ny, ud: nud, boost: !!boost };
    if (nx !== 0 || ny !== 0 || nud !== 0) { this._takeOver(); this._userMoved = true; this.ap = null; }
  }
  _step(dt) {
    const cam = this.cam; if (!cam || dt <= 0 || this.ap) return;
    const { fb, lr, ud, boost, scale } = combineMoveInput(this.keys, this.joy);
    const f = M.dirFromYawPitch(cam.yaw, cam.pitch), r = M.norm(M.cross(f, Z_UP));
    const wx = f[0] * fb + r[0] * lr, wy = f[1] * fb + r[1] * lr, wz = f[2] * fb + r[2] * lr + ud, len = Math.hypot(wx, wy, wz), s = len > 1e-9 ? this._cruise() * boost * scale / len : 0, a = 1 - Math.exp(-dt * 8);
    cam.vel[0] += (wx * s - cam.vel[0]) * a; cam.vel[1] += (wy * s - cam.vel[1]) * a; cam.vel[2] += (wz * s - cam.vel[2]) * a;
    for (let i = 0; i < 3; i++) cam.pos[i] += cam.vel[i] * dt;
    if (cam.frame === 'system') { const sp = this._nearBody().spheres; if (sp.length) cam.pos = keepOutside(cam.pos, sp); }
  }
  _cruise() { const c = this.cam; if (!this.autoSpeed) return c.speed; const u = F.unitsPerPc(c), a = F.levelOf(c.frame).autoPc; return autoThrottleSpeed(this._nearBody().dAhead, this.throttle, { min: a.min * u, max: a.max * u }); }
  _nearBody() {
    if (this._near && this._nearNo === this._frameNo) return this._near;
    const cam = this.cam, st = this.st, sys = cam.frame === 'system', u = F.unitsPerPc(cam), p = this._pos(), spheres = [], w = F.worldPc(cam), host = sys ? cam.host.idx : -1, r2 = NEAR_PC * NEAR_PC, f = M.dirFromYawPitch(cam.yaw, cam.pitch);
    if (cam.disarm && this._disarmIdx?.key !== cam.disarm) this._disarmIdx = { key: cam.disarm, idx: this._starIdx(cam.disarm) };
    const dis = cam.disarm ? (this._disarmIdx?.idx ?? -1) : -1, starsOn = sys || galaxyFade(cam) > 0;
    let raw = { name: null, d: Infinity }, ahead = Infinity, bi = -1, b2 = Infinity, ei = -1, e2 = Infinity, starPc = Infinity, nearestSys = { name: null, au: Infinity };
    const eat = (name, d, dx, dy, dz, dist, floorD) => { if (name !== undefined && d < raw.d) raw = { name, d }; const e = Math.max(d, floorD || 0) / headingWeight(dist > 0 ? (dx * f[0] + dy * f[1] + dz * f[2]) / dist : 1); if (e < ahead) ahead = e; };
    for (let i = 0; starsOn && i < st.n; i++) {
      if (i === host) continue;
      const dx = p[3 * i] - w[0], dy = p[3 * i + 1] - w[1], dz = p[3 * i + 2] - w[2], d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < b2) { b2 = d2; bi = i; } if (i === dis && !sys) continue;
      const dd = Math.sqrt(d2), along = dx * f[0] + dy * f[1] + dz * f[2], e = d2 >= r2 ? corridorDistance(along, dd) : dd / headingWeight(dd > 0 ? along / dd : 1);
      if (e < e2) { e2 = e; ei = i; }
      if (sys && d2 < r2) spheres.push({ c: F.toSystemPos(this._starPc(i), cam.host.pc), r: this._modelFor(i).radiusAu, idx: i });
    }
    const rPcOf = (i, d2) => (d2 < r2 ? this._modelFor(i).radiusAu / AU_PER_PC : 0);
    if (sys) {
      for (const sp of spheres) { const dx = sp.c[0] - cam.pos[0], dy = sp.c[1] - cam.pos[1], dz = sp.c[2] - cam.pos[2], d = Math.hypot(dx, dy, dz); eat(this._starName(sp.idx), Math.max(0, d - sp.r), dx, dy, dz, d); }
      const rAu = this._modelFor(host).radiusAu, dist = len3(cam.pos), hAu = Math.max(0, dist - rAu), hName = this._starName(host);
      spheres.push({ c: ZERO3, r: rAu }); nearestSys = { name: hName, au: hAu }; eat(hName, hAu, -cam.pos[0], -cam.pos[1], -cam.pos[2], dist);
      for (const e of this._vis) if (e.spec.collide && e.sysAu) {
        const rObj = e.spec.arriveAu(e.o), c = e.sysAu; spheres.push({ c, r: rObj });
        const dx = c[0] - cam.pos[0], dy = c[1] - cam.pos[1], dz = c[2] - cam.pos[2], d = Math.hypot(dx, dy, dz), au = Math.max(0, d - rObj);
        if (au < nearestSys.au) nearestSys = { name: e.o.name, au }; eat(e.o.name, au, dx, dy, dz, d);
      }
    } else {
      if (bi >= 0) { if (b2 < 0.25) this._system(bi); raw = { name: this._starName(bi), d: Math.max(0, Math.sqrt(b2) - rPcOf(bi, b2)) }; starPc = raw.d; }
      if (ei >= 0) { const dx = p[3 * ei] - w[0], dy = p[3 * ei + 1] - w[1], dz = p[3 * ei + 2] - w[2], d = Math.hypot(dx, dy, dz); eat(undefined, Math.max(0, d - rPcOf(ei, d * d)), dx, dy, dz, d); }
      if (dis >= 0 && starsOn) { const dx = p[3 * dis] - w[0], dy = p[3 * dis + 1] - w[1], dz = p[3 * dis + 2] - w[2], d = Math.hypot(dx, dy, dz); eat(undefined, Math.max(0, d - rPcOf(dis, d * d)), dx, dy, dz, d, F.LEAVE_PC); }
      for (const e of this._visAll) if (e.kind === 'galaxy' && e.galPc) { const dx = e.galPc[0] - w[0], dy = e.galPc[1] - w[1], dz = e.galPc[2] - w[2], dist = Math.hypot(dx, dy, dz), d = galaxySurfacePc(e.o, dist); if (Number.isFinite(d)) eat(e.o.name, d, dx, dy, dz, dist); }
      raw = { name: raw.name, d: raw.d * u }; ahead *= u;
    }
    this._nearNo = this._frameNo; return (this._near = { name: raw.name, d: raw.d, dAhead: ahead, u, spheres, starPc, nearestSys });
  }

  _resolve(sel) {
    if (!sel) return null;
    if (sel.kind === 'star') return this.st.meta[sel.idx] ? { type: 'star', idx: sel.idx, pc: this._starPc(sel.idx), rAu: this._modelFor(sel.idx).radiusAu, name: this._starName(sel.idx) } : null;
    if (sel.kind === 'group') { const host = String(sel.id).replace(/^group:/, ''), g = this._groups[host]; return g ? { type: 'group', host, pc: g.pcPos, name: g.name } : null; }
    const o = this.store.get(sel.id), pl = o && this.store.placement(sel.id), spec = o && kindSpec(o.kind);
    if (o && spec?.go === 'fly-galaxy' && !o.host && pl?.galPc) return { type: 'galaxy', pc: pl.galPc, stopPc: spec.arrivePc(o), name: o.name, o };
    return o && spec && pl?.sysAu ? { type: 'object', host: this.store.resolveHost(o.host), pos: pl.sysAu, rAu: spec.arriveAu(o), name: o.name, o } : null;
  }
  _inSun() { return this.cam.frame === 'system' && this.cam.host.key === SUN_HOST.key; }
  _inHost(id) { return this.cam.frame === 'system' && this.cam.host.key === id; }
  _goFromCrosshair() { this._go(this._pickAt(this.cssW / 2, this.cssH / 2, GO_DEG * D2R * this.pxPerRad) || this.sel); }
  _planFor(sel) {
    const cam = this.cam, target = sel.kind === 'star' ? { kind: 'star' } : sel.kind === 'group' ? { kind: 'group', id: sel.id } : { kind: sel.kind, id: sel.id, host: this.store.get(sel.id)?.host };
    return planGo(target, { camFrame: cam.frame, camHostKey: cam.host?.key ?? null, resolveHost: (h) => this.store.resolveHost(h), placement: (id) => this.store.placement(id), get: (id) => this.store.get(id) });
  }
  _hostMissing(plan) { return plan.type === 'via-host' && this._starIdx(plan.hostId) < 0; }
  _startAp(type, from, to, stopAt, extra) { this._takeOver(); const cam = this.cam, obj = new Autopilot().start({ from, fromDir: M.dirFromYawPitch(cam.yaw, cam.pitch), to, stopAt }); this.ap = { obj, type, then: null, unitsPerPc: 1, ...extra }; cam.vel = [0, 0, 0]; }
  _go(sel) {
    if (!sel) return; const plan = this._planFor(sel);
    if (plan.type === 'star') this._goStar(sel, null); else if (plan.type === 'look') this._lookAt(plan.dir, sel); else if (plan.type === 'fly') this._flyTo(sel);
    else if (plan.type === 'solar-scene') {
      this._setScene('solar'); if (this.scene !== 'solar' || sel.kind === 'group') return;
      if (sel.kind === 'sun') { this.sel = this._starSel(0); this._cardSig = ''; this._goStar(this.sel, null); return; }
      this.sel = sel; this._cardSig = ''; this._cardT = 0; this._refreshVisible(); this._refreshGroups(); this._flyTo(sel);
    } else if (plan.type === 'via-host') { const idx = this._starIdx(plan.hostId); if (idx >= 0) this._goStar(this._starSel(idx), sel); }
    else if (plan.type === 'fly-galaxy') { const t = this._resolve(sel); if (t?.type === 'galaxy') this._startAp('galaxy', F.worldPc(this.cam), t.pc, Math.max(t.stopPc, 1e-6), { sel }); }
    else if (plan.type === 'fly-point') this._startAp('point', F.worldPc(this.cam), plan.pc, FLY_POINT_STOP_PC, { sel, plan });
  }
  _goStar(sel, then) { const t = this._resolve(sel); if (t?.type === 'star') this._startAp('star', F.worldPc(this.cam), t.pc, arrivalDistance(t.rAu) / AU_PER_PC, { sel, then }); }
  _flyTo(sel) { const t = this._resolve(sel); if (t?.type === 'object' && this._inHost(t.host)) this._startAp('object', this.cam.pos.slice(), t.pos, arrivalDistance(t.rAu), { sel, host: t.host, unitsPerPc: AU_PER_PC }); }
  _flyWorldSolar(sel) {
    const t = this._resolve(sel);
    if (t?.type !== 'object' || t.host !== SUN_HOST.key) return false;
    this.cam.disarm = null;
    this._startAp('world-object', F.worldPc(this.cam), [t.pos[0] / AU_PER_PC, t.pos[1] / AU_PER_PC, t.pos[2] / AU_PER_PC], arrivalDistance(t.rAu) / AU_PER_PC, { sel, host: SUN_HOST.key });
    return true;
  }
  _lookAt(dir, sel) {
    this._takeOver();
    const cam = this.cam, to = M.yawPitchFromDir(dir), instant = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    let dy = to.yaw - cam.yaw; dy -= Math.round(dy / (2 * Math.PI)) * 2 * Math.PI;
    this.ap = { type: 'look', sel, yaw0: cam.yaw, dYaw: dy, pitch0: cam.pitch, pitch1: clamp(to.pitch, -1.5, 1.5), s: instant ? 1 : 0, dur: LOOK_TURN_S };
    if (instant) this._stepLook(0);
  }
  _stepLook(dt) { const ap = this.ap, c = this.cam; ap.s = Math.min(1, ap.s + dt / ap.dur); const e = ease(ap.s); c.yaw = ap.yaw0 + ap.dYaw * e; c.pitch = ap.pitch0 + (ap.pitch1 - ap.pitch0) * e; if (ap.s >= 1) this.ap = null; }
  _stepAutopilot(dt) {
    const ap = this.ap, cam = this.cam; if (!ap) return; if (ap.type === 'look') { this._stepLook(dt); return; }
    const world = WORLD_TRIPS.has(ap.type); if (!world && !this._inHost(ap.host)) { this.ap = null; return; }
    const t = ap.type === 'point' ? { type: 'galaxy', stopPc: len3(sub3(ap.plan.pc, ap.plan.lookAtPc)) } : this._resolve(ap.sel); if (!t) { this.ap = null; return; }
    if (ap.type === 'galaxy') ap.obj.retarget(t.pc);
    else if (ap.type === 'world-object') { if (t.type !== 'object' || t.host !== SUN_HOST.key) { this.ap = null; return; } ap.obj.retarget([t.pos[0] / AU_PER_PC, t.pos[1] / AU_PER_PC, t.pos[2] / AU_PER_PC]); }
    else if (ap.type !== 'star' && ap.type !== 'point') ap.obj.retarget(t.pos);
    const r = ap.obj.step(dt);
    if (ap.type === 'point') { const to = sub3(ap.plan.lookAtPc, r.pos), L = len3(to); if (L > 0) r.dir = slerp(r.dir, [to[0] / L, to[1] / L, to[2] / L], ease(ap.obj.s)); }
    cam.pos = world ? (cam.frame === 'system' ? F.toSystemPos(r.pos, cam.host.pc) : r.pos.map((v) => v * F.unitsPerPc(cam))) : r.pos.slice();
    const v = M.yawPitchFromDir(r.dir); cam.yaw = v.yaw; cam.pitch = clamp(v.pitch, -1.5, 1.5); cam.vel = [0, 0, 0];
    if (r.done) { this.ap = null; this._arrived(t, ap.then); }
  }
  _arrived(t, then) {
    const cam = this.cam, upc = F.unitsPerPc(cam), r = F.rangeOf(cam.frame);
    cam.speed = clamp(suggestSpeed(t.type === 'galaxy' ? t.stopPc * upc : this._surfaceAu() * (upc / AU_PER_PC), upc, F.levelOf(cam.frame).autoPc.max), r.min, r.max);
    if (t.type === 'star' && cam.frame === 'system') this.hooks.onHud(this._hudData());
    if (then && then.kind !== 'group' && t.type === 'star' && cam.frame === 'system' && cam.host.key === this._starKey(t.idx)) { this._refreshVisible(); this._refreshGroups(); this.sel = then; this._cardSig = ''; this._cardT = 0; this._go(then); }
  }
  _nearest() {
    if (this.cam.frame !== 'system') return { name: null, au: Infinity };
    if (this._near && this._nearNo === this._frameNo) return this._near.nearestSys;
    const cam = this.cam; let best = { name: this._starName(cam.host.idx), au: Math.max(0, len3(cam.pos) - this._modelFor(cam.host.idx).radiusAu) };
    for (const e of this._vis) if (e.spec.collide && e.sysAu) { const au = Math.max(0, Math.hypot(e.sysAu[0] - cam.pos[0], e.sysAu[1] - cam.pos[1], e.sysAu[2] - cam.pos[2]) - e.spec.arriveAu(e.o)); if (au < best.au) best = { name: e.o.name, au }; }
    return best;
  }
  _surfaceAu() { return this._nearest().au; }
  _onFrameChange(kind, prev) {
    const cam = this.cam, to = F.levelOf(cam.frame), from = F.levelOf(prev);
    this._syncStarFrame(); this.hooks.onScene(this.scene); this._applyTime(true); this._dirty(true);
    if (to.hosted) { this._system(cam.host.idx); cam.speed = clamp(suggestSpeed(this._surfaceAu(), to.perPc), to.range.min, to.range.max); }
    else cam.speed = carrySpeed(cam.speed, from.perPc, to.perPc, { ...to.range, floorPc: from.hosted ? 0.05 : 0 });
    if (this.ap && !WORLD_TRIPS.has(this.ap.type)) this.ap = null;
  }

  _flatFov(longDeg) { const a = (this.canvas.clientWidth || 1) / (this.canvas.clientHeight || 1); return a >= 1 ? 2 * Math.atan(Math.tan(longDeg * D2R / 2) / a) / D2R : longDeg; }
  intro(longDeg) { const c = this.cam; if (!(longDeg > 0) || c.frame !== 'galaxy') return; this._arrival = { long: longDeg, dir: M.dirFromYawPitch(c.yaw, c.pitch) }; this._intro = { ...this._arrival, s: 0, end: 0, zref: 0, dur: INTRO_S, playing: false, glide: false }; this.fov = this._flatFov(longDeg); }
  _takeOver() { this._intro = this._arrival = null; if (this._snap) this._snap.fade = SNAP_DROP_S; }
  get introWaiting() { return !!this._intro && !this._intro.playing; }
  get introActive() { return !!(this._intro || this._snap); }
  endIntro() { this._intro = null; }
  endFlatten() { this._outro = null; }
  reveal() {
    const a = this._arrival, c = this.cam; if (!a || c.frame !== 'galaxy' || this._intro?.playing) return;
    const d = [], f0 = this._flatFov(a.long); for (let i = 0; i < this.st.n; i++) if (this.st.meta[i].kind === 'gaia') d.push(len3(this._starPc(i)));
    if (!d.length || f0 >= this.fovStars) { this._intro = this._arrival = null; return; }
    d.sort((x, y) => x - y); const zref = REVEAL_REF * d[d.length >> 1], end = zref * (1 - Math.tan(f0 * D2R / 2) / Math.tan(this.fovStars * D2R / 2));
    if (this._intro) Object.assign(this._intro, { zref, end, playing: true }); else if (len3(c.pos) < 1e-9) this._intro = { ...a, s: 0, zref, end, dur: INTRO_S, playing: true, glide: true, f0: this.fov };
    this._arrival = null;
  }
  showSnap(el, longDeg) { if (!this._intro) { el.remove(); return; } this._snap = { el, long: longDeg, dir: this._intro.dir, a: 1, fade: SNAP_FADE_S }; }
  _stepSnap(dt) {
    const sn = this._snap; if (!sn) return; const it = this._intro; if (!it || it.playing) sn.a -= dt / sn.fade;
    if (sn.a <= 0 || this.cam.frame !== 'galaxy') { sn.el.remove(); this._snap = null; return; }
    const p = this.cam.pos, cz = p[0] * sn.dir[0] + p[1] * sn.dir[1] + p[2] * sn.dir[2], zref = sn.zref = it?.zref || sn.zref || 0;
    sn.el.style.transform = `scale(${(Math.tan(this._flatFov(sn.long) * D2R / 2) / Math.tan(this.fov * D2R / 2) * (zref > cz ? zref / (zref - cz) : 1)).toFixed(5)})`; sn.el.style.opacity = (sn.a * sn.a * (3 - 2 * sn.a)).toFixed(3);
  }
  _stepIntro(dt) {
    const it = this._intro; if (!it) return; if (this.cam.frame !== 'galaxy') { this._intro = null; return; }
    const f0 = this._flatFov(it.long); if (!it.playing) { this.fov = f0; return; }
    it.s = Math.min(1, it.s + dt / it.dur); const e = ease(it.s), fov = lerpLog(it.glide ? it.f0 : f0, this.fovStars, e);
    const cz = it.glide ? it.end * e : it.zref * (1 - Math.tan(f0 * D2R / 2) / Math.tan(fov * D2R / 2));
    this.cam.pos = [it.dir[0] * cz, it.dir[1] * cz, it.dir[2] * cz]; this.cam.vel = [0, 0, 0]; this.fov = fov; if (it.s >= 1) this._intro = null;
  }
  flatten(longDeg, dur = FLATTEN_S) {
    this._intro = this._arrival = this._outro = this.ap = this.hover = null; this.keys.clear();
    if (this._snap) { this._snap.el.remove(); this._snap = null; } if (this.locked) document.exitPointerLock?.();
    const c = this.cam; if (c.frame !== 'galaxy' || !this.running || !(longDeg > 0)) return Promise.resolve();
    const v = M.yawPitchFromDir(M.radecToXyz(this.target.ra, this.target.dec, 1)), d1 = M.dirFromYawPitch(v.yaw, clamp(v.pitch, -1.5, 1.5));
    return new Promise((done) => { this._outro = { p0: c.pos.slice(), d0: M.dirFromYawPitch(c.yaw, c.pitch), d1, f0: this.fov, long: longDeg, s: 0, dur, done }; });
  }
  _stepOutro(dt) {
    const o = this._outro; if (!o) return;
    const c = this.cam, f1 = this._flatFov(o.long); o.s = Math.min(1, o.s + dt / o.dur);
    const e = ease(o.s), fov = lerpLog(o.f0, f1, e), t0 = Math.tan(o.f0 * D2R / 2), t1 = Math.tan(f1 * D2R / 2), tf = Math.tan(fov * D2R / 2), g = o.f0 > f1 * 1.01 ? clamp((1 - t1 / tf) / (1 - t1 / t0), 0, 1) : 1 - e;
    c.pos = [o.p0[0] * g, o.p0[1] * g, o.p0[2] * g]; c.vel = [0, 0, 0]; const v = M.yawPitchFromDir(slerp(o.d0, o.d1, e)); c.yaw = v.yaw; c.pitch = clamp(v.pitch, -1.5, 1.5); this.fov = fov;
    if (o.s >= 1 && o.done) { const done = o.done; o.done = null; done(); }
  }

  _stepTime(t) { this._vNow += this._vLast === null ? 0 : Math.min(t - this._vLast, MAX_TICK_MS); this._vLast = t; const r = this.clock.tick(this._vNow); this._setStarDate(); if (r.changed || this._timeDirty || this.store.mjd !== this.clock.mjd) this._applyTime(false); }
  _applyTime(force) {
    this._setStarDate(); const t0 = performance.now(), mjd = this.clock.mjd, hs = this._hostSet; this._timeDirty = false; if (!force && this.store.mjd === mjd) return;
    hs.clear(); hs.add(SUN_HOST.key); if (this.cam?.frame === 'system') hs.add(this.cam.host.key);
    if (this.store.setTime(mjd, { hosts: hs })) this._onMoved();
    this._mperf[this._mperfK] = performance.now() - t0; this._mperfK = (this._mperfK + 1) % MPERF_N; if (this._mperfN < MPERF_N) this._mperfN++;
  }
  _onMoved() {
    this._motionNo++; this._pickSig = ''; this._near = null; let flipped = false;
    for (let i = 0; i < this._movRecs.length; i++) { const g = +this._movRecs[i].greyed; if (g !== this._greySnap[i]) { this._greySnap[i] = g; flipped = true; } }
    if (flipped) { this._dirty(true); return; }
    this._refillPoints(); if (this._lineJd === null || Math.abs(this.clock.jd - this._lineJd) > LINE_REBUILD_DAYS) this._rebuildLines();
  }
  get perf() {
    const stat = (b, k) => { if (!k) return { mean: 0, p95: 0, max: 0, n: 0 }; const a = Array.from(b.subarray(0, k)).sort((x, y) => x - y); return { mean: a.reduce((x, y) => x + y, 0) / k, p95: a[Math.min(k - 1, Math.floor(0.95 * k))], max: a[k - 1], n: k }; };
    return { motionMs: stat(this._mperf, this._mperfN), starPosMs: stat(this._spos, this._sposN) };
  }
  motionText() { return motionSummary(this.store.motionItems(this._visAll)).text; }
  _updateMembers() {
    const s = this.sel, o = s?.kind === 'cluster' ? this.store.get(s.id) : null, id = o?.assets?.members ? o.id : null, m = this._mem;
    if (id !== m.id) { Object.assign(m, { id, state: id ? 'loading' : 'none', file: null, list: null, solid: null, highlighted: 0, starVer: -1 }); this._cardSig = ''; if (id) this._loadMembers(o); }
    if (m.file && m.starVer !== this._starVer) this._matchMembers();
  }
  _loadMembers(o) {
    const id = o.id, ds = o.provenance?.dataset; let p = this._memFiles.get(id);
    if (!p) {
      p = ds ? fetch(`./data/objects/${ds}/${o.assets.members}`).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); }).then((f) => { if (!Array.isArray(f?.members) || !/^space-maps\.cluster-members\//.test(f.format || '')) throw new Error('not a member file'); return f; }) : Promise.reject(new Error('no dataset'));
      this._memFiles.set(id, p); p.catch(() => { if (this._memFiles.get(id) === p) this._memFiles.delete(id); });
    }
    p.then((f) => { if (this._mem.id === id) { Object.assign(this._mem, { file: f, state: 'ok', starVer: -1 }); this._cardSig = ''; } }, () => { if (this._mem.id === id) { this._mem.state = 'error'; this._cardSig = ''; } });
  }
  _matchMembers() {
    const m = this._mem, idx = [], solid = [];
    for (const row of m.file.members) { const i = this._keyIdx.get('gdr3:' + row[0]); if (i !== undefined) { idx.push(i); solid.push(+(row[1] >= 500)); } }
    Object.assign(m, { list: Int32Array.from(idx), solid: Uint8Array.from(solid), highlighted: idx.length, starVer: this._starVer }); this._cardSig = '';
  }
  _membersCtx(o) { if (!o.assets?.members) return undefined; const m = this._mem; return m.id !== o.id || m.state === 'loading' ? { loading: true } : m.state === 'error' || !m.file ? { error: 'could not be loaded' } : { n: m.file.n, nP50: m.file.n_p50, highlighted: m.highlighted, src: m.file.src }; }
  _memberRings(marks) {
    const m = this._mem, cam = this.cam; if (!m.list?.length || !(F.isHosted(cam.frame) || this._gf > 1e-3)) return marks;
    const o = this.store.get(m.id), c = o ? kindSpec(o.kind).color(o) : [1, 0.9, 0.7], host = cam.frame === 'system' ? cam.host.idx : -1, p = this._pos(), gf = this._gf;
    const out = this._scratch('mem', marks.length + 8 * m.list.length); out.set(marks); let k = marks.length;
    for (let j = 0; j < m.list.length; j++) { const i = m.list[j]; if (i === host) continue; const rel = F.relFromCam(cam, [p[3 * i], p[3 * i + 1], p[3 * i + 2]]); out[k++] = rel[0]; out[k++] = rel[1]; out[k++] = rel[2]; out[k++] = -MEMBER_RING_PX; out[k++] = (m.solid[j] ? 0.9 : MEMBER_FAINT) * gf; out[k++] = c[0]; out[k++] = c[1]; out[k++] = c[2]; }
    return out.subarray(0, k);
  }

  start() { if (this.running || this.lost) return; this.running = true; this._last = 0; this._raf = requestAnimationFrame(this._frame); }
  _onLost(e) { e.preventDefault(); this.lost = true; this.running = false; cancelAnimationFrame(this._raf); this.hooks.onLost(true); }
  _onRestored() { this.lost = false; this._initGL(); for (const k of Object.keys(this.cpu)) this._upload(k); this.start(); this.hooks.onLost(false); }
  _resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2), cw = this.canvas.clientWidth || 1, ch = this.canvas.clientHeight || 1; this.cssW = cw; this.cssH = ch; this.dpr = dpr;
    const w = Math.max(1, Math.round(cw * dpr)), h = Math.max(1, Math.round(ch * dpr));
    if (w !== this.canvas.width || h !== this.canvas.height) { this.canvas.width = this.labelsEl.width = w; this.canvas.height = this.labelsEl.height = h; }
    if (this.hdr && !this.hdr.resize(w, h)) { this.hdrBad = true; this._initGL(); for (const k of Object.keys(this.cpu)) this._upload(k); }
  }
  _matrices(dt) {
    const cam = this.cam, L = F.levelOf(cam.frame), want = L.fov || this.fovStars;
    if (!this._intro && !this._outro) this.fov += (want - this.fov) * (dt > 0 ? 1 - Math.exp(-dt * 3) : 0);
    const aspect = this.canvas.width / this.canvas.height;
    this.R = M.lookRotation(M.dirFromYawPitch(cam.yaw, cam.pitch), Z_UP); this.vp = M.mul4(M.perspective(this.fov * D2R, aspect, L.near, L.far), this.R);
    this.tanY = Math.tan(this.fov * D2R / 2); this.tanX = this.tanY * aspect; this.pxPerRad = (this.cssH / 2) / this.tanY;
  }
  _trackSpeed(dt) { const o = this.ap && this.ap.type !== 'look' && this.ap.obj; this.speedPc = this._spd.update(F.worldPc(this.cam), dt, o?.active ? o.peakSpeed() / (this.ap.unitsPerPc || 1) : 0); }
  _scan() {
    const st = this.st, w = F.worldPc(this.cam), out = [], r2 = NEAR_PC * NEAR_PC, p = this._pos(); if (this.cam.frame === 'cosmos') return out;
    for (let i = 0; i < st.n; i++) { const dx = p[3 * i] - w[0], dy = p[3 * i + 1] - w[1], dz = p[3 * i + 2] - w[2], d2 = dx * dx + dy * dy + dz * dz; if (d2 < r2) out.push({ idx: i, key: this._starKey(i), name: this._starName(i), pc: [p[3 * i], p[3 * i + 1], p[3 * i + 2]], distPc: Math.sqrt(d2) }); }
    return out;
  }
  _brightest(cands) {
    const cam = this.cam, st = this.st, vOf = (i, distPc, rAu) => (distPc * AU_PER_PC < rAu * 1.05 ? 0 : M.spriteV(M.apparentMag(st.gal[SF * i + 3], distPc), this.limit));
    if (cam.frame === 'system') {
      const i = cam.host.idx, d = len3(cam.pos) || 1, v = vOf(i, d / AU_PER_PC, this._modelFor(i).radiusAu), dir = M.dirFromYawPitch(cam.yaw, cam.pitch);
      const out = (Math.acos(clamp(-(cam.pos[0] * dir[0] + cam.pos[1] * dir[1] + cam.pos[2] * dir[2]) / d, -1, 1)) - Math.atan(Math.hypot(this.tanX, this.tanY))) / 0.5;
      return out <= 0 ? v : Math.min(v, V_EXPO) * Math.max(0, 1 - out);
    }
    const gf = this._gf; if (!(gf > 0)) return 0;
    let v = 0; for (const c of cands) v = Math.max(v, vOf(c.idx, c.distPc, this._modelFor(c.idx).radiusAu));
    if (this._frameNo % 3 === 0 || !this.vScan) {
      const dir = M.dirFromYawPitch(cam.yaw, cam.pitch), p = this._pos(), g = st.gal, r2 = NEAR_PC * NEAR_PC; let best = 0;
      for (let i = 0; i < st.n; i++) {
        const dx = p[3 * i] - cam.pos[0], dy = p[3 * i + 1] - cam.pos[1], dz = p[3 * i + 2] - cam.pos[2], d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < 1e-10 || d2 < r2) continue; const dd = Math.sqrt(d2); if ((dx * dir[0] + dy * dir[1] + dz * dir[2]) / dd < 0.35) continue;
        const vv = M.spriteV(M.apparentMag(g[SF * i + 3], dd), this.limit); if (vv > best) best = vv;
      }
      this.vScan = Math.max(best, 1e-9);
    }
    return Math.max(v, this.vScan) * gf;
  }
  _frame(t) {
    if (!this.running) return;
    this._raf = requestAnimationFrame(this._frame);
    const rawMs = this._last ? t - this._last : 0, dt = this._last ? Math.min(0.05, (t - this._last) / 1000) : 0;
    this._last = t; this._t = t / 1000; this._frameNo++;
    this._resize(); this._stepTime(t); this._refreshVisible(); if (this._selOrbitKey() !== this._lineSel) this._rebuildLines();
    this._updateMembers(); this._step(dt); this._stepAutopilot(dt); this._stepIntro(dt); this._stepSnap(dt); this._stepOutro(dt); this._trackSpeed(dt);
    let cands = this._scan(); const prev = this.cam.frame, sw = F.stepFrame(this.cam, cands);
    if (sw) { this._onFrameChange(sw, prev); cands = this._scan(); }
    this._matrices(dt); this._gf = F.isHosted(this.cam.frame) ? 1 : galaxyFade(this.cam);
    for (const e of this._visAll) { if (e.galaxyFade != null) e.galaxyFade = this._gf; else if (e.mwFade != null) e.mwFade = 1 - this._gf; }
    this._bb = this._billboards(); this._refreshGroups();
    this.expoTarget = M.exposureFor(this._brightest(cands)); this.expo = dt > 0 ? M.easeExposure(this.expo, this.expoTarget, dt) : this.expoTarget;
    this._draw(cands, t); this._lensMonitor(rawMs); this._overlay(t);
  }
  _lensMonitor(ms) {
    if (this._lensMon.simplified) return;
    lensMonitorStep(this._lensMon, ms, this._lensFrame.count > 0);
    if (this._lensMon.simplified) { this.lensSimplified = true; this._cardSig = ''; this._lensFrame = this._noLenses(); this.hooks.onLensSimplified('lensing simplified for this device'); }
  }
  _refreshVisible() {
    const cam = this.cam, sig = `${this._ver}|${cam.frame}|${cam.frame === 'system' ? cam.host.key : ''}`; if (sig === this._visSig) return;
    this._visSig = sig;
    this._visAll = this._vis = visibleObjects(this.store, { layers: this.layers, evidence: this.evidence, frame: cam.frame, cam, inHost: (h) => cam.frame === 'system' && cam.host.key === h, pxPerRad: this.pxPerRad });
  }
  _refreshGroups() { this._groups = groupState(this.store, this._vis, this.cam, this.pxPerRad); }

  _draw(cands, t) {
    const gl = this.gl, cam = this.cam, W = this.canvas.width, H = this.canvas.height, hdr = this.hdr?.ok ? this.hdr : null;
    if (hdr) hdr.begin(); else { gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, W, H); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); }
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
    const lens = lensingItems(this._vis, cam, { evidence: this.evidence, pxPerRad: this.pxPerRad, project: this._pjAll, items: this._bb }), bb = this._bb;
    this._lensFrame = this._lensFrameOf(lens); this._drawSky(); this._imgA = this._imageFrame(bb);
    this._drawNebulae(bb, true); this._drawBillboards(bb); this._drawNebulae(bb, false); this._drawGalaxies(bb); this._drawImages();
    const sun = this._inSun(), inSys = cam.frame === 'system', vis = this._vis, gf = this._gf, starsOn = inSys || gf > 1e-3, bufOk = inSys && this._bufHost === cam.host.key;
    const bodies = [], comets = [], dynStars = [], dynPts = [], skip = this._skip.fill(-1), toAu = AU_PER_PC / F.unitsPerPc(cam); this.dyn.clear();
    for (let k = 0, lim = Math.min(cands.length, 16); k < lim; k++) {
      const c = cands[k]; skip[k] = c.idx;
      const md = this._modelFor(c.idx), rel = F.relFromCam(cam, c.pc), distAu = len3(rel) * toAu, rAu = md.radiusAu, angPx = M.angRadius(rAu, distAu) * this.pxPerRad, s = M.sphereWeight(angPx), inside = distAu < rAu * 1.001, wPt = inside ? 0 : 1 - s, o = SF * c.idx, g = this.st.gal;
      this.dyn.set(c.idx, angPx); dynStars.push(rel[0], rel[1], rel[2], g[o + 3], g[o + 4] * wPt, g[o + 5] * wPt, g[o + 6] * wPt, 0, 0, 0);
      if (s > 0 && !inside) bodies.push({ kind: 0, rel, dist: distAu, rAu, s, md, idx: c.idx, units: toAu });
    }
    this._lens = new Map(); for (const it of lens) { this._lens.set(it.id, it); if (!it.bendOnly) this.dyn.set(it.id, it.px); }
    for (const it of lens.markerOnly) this._lens.set(it.id, it);
    for (const e of vis) {
      if (e.renderer === 'sphere') {
        const rAu = e.spec.arriveAu(e.o), relv = framePos(e, cam), dist = len3(relv), angPx = M.angRadius(rAu, dist) * this.pxPerRad, s = M.sphereWeight(angPx), c = e.spec.color(e.o);
        this.dyn.set(e.id, angPx); if (dist > rAu) dynPts.push(relv[0], relv[1], relv[2], e.spec.pointSize(e.o), 1 - s, c[0], c[1], c[2]);
        if (s > 0 && dist > rAu) bodies.push({ kind: 1, rel: relv, dist, rAu, s, e });
      } else if (sun && !this.evidence && e.sysAu) {
        if (e.kind === 'comet') comets.push(e);
        else if (e.kind === 'dwarf_planet' || e.kind === 'asteroid') {
          const relv = framePos(e, cam), dist = len3(relv), rAu = smallBodyRadiusAu(e.o), angPx = M.angRadius(rAu, dist) * this.pxPerRad;
          if (angPx > 0.8 && dist > rAu * 1.05) { const s = M.sphereWeight(angPx); this.dyn.set(e.id, angPx); if (s > 0) bodies.push({ kind: 2, rel: relv, dist, rAu, s, e }); }
        }
      }
    }
    if (!inSys) { if (this.layers.cone && starsOn) this._drawLines('lineStars', gf); }
    else { if (bufOk && this.layers.orbits) this._drawLines('lineSys'); if (sun && this.layers.cone) this._drawLines('coneSolar', 1, this._earthLive); }
    this._drawCurve();                                            // the selected body's spacetime-curvature grid, when the card's checkbox is on
    if (starsOn) { this._drawStars('stars', skip); if (dynStars.length) { const b = this._scratch('dst', dynStars.length); b.set(dynStars); this._drawDynStars(b); } }
    if (bufOk) this._drawPoints(this.gpu.points, cam.pos);
    if (dynPts.length) { const b = this._scratch('dpt', dynPts.length); b.set(dynPts); this._drawDynPoints(b); }
    if (comets.length) this._drawComets(comets);
    this._drawLensing(lens);
    let marks = this._memberRings(markerPoints(lensVisible(vis, lens, this.evidence), this._groups, cam, bb, { groupPx: GROUP_PX_SIZE, groupRgb: GROUP_RGB }));
    this._home = homeMarkers(cam, { project: this._pjAll, galaxyFade: this._gf, store: this.store, evidence: this.evidence });
    if (this._home.length) {
      const h = this._scratch('hm', marks.length + 8 * this._home.length); h.set(marks);
      for (let i = 0; i < this._home.length; i++) { const m = this._home[i], o = marks.length + 8 * i; h[o] = m.rel[0]; h[o + 1] = m.rel[1]; h[o + 2] = m.rel[2]; h[o + 3] = -HOME_PX; h[o + 4] = m.alpha; h[o + 5] = m.rgb[0]; h[o + 6] = m.rgb[1]; h[o + 7] = m.rgb[2]; }
      marks = h;
    }
    if (marks.length) this._drawDynPoints(marks);
    bodies.sort((a, b) => b.dist - a.dist); if (bodies.length) { gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); for (const b of bodies) this._drawBody(b, t); }
    if (hdr) hdr.finish({ strength: this.bloomK * (0.14 + 0.22 * clamp(-Math.log10(this.expo) / 4, 0, 1)), exposure: 1, threshold: this.bloomT }); else gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  _noLenses() { return { data: new Float32Array(48), count: 0, items: [], recs: [], skyRho: new Float32Array(4) }; }
  _lensFrameOf(lens) {
    if (this.lensSimplified || !lens.length) return this._noLenses();
    const pk = packLenses(lens, this.pxPerRad), skyRho = new Float32Array(4);
    pk.items.forEach((it, i) => { if (lensBendsGlow(this._entryOf(it.id))) skyRho[i] = 1; });
    return { data: pk.data, count: pk.count, items: pk.items, recs: pk.items.map((it) => lensParams(it, this.pxPerRad)), skyRho };
  }
  _lensUniforms(u) { this.gl.uniform4fv(u.u_lens, this._lensFrame.data); this.gl.uniform1i(u.u_lensCount, this._lensFrame.count); }
  _lensFragUniforms(u) { this._lensUniforms(u); this.gl.uniform2f(u.u_res, this.canvas.width, this.canvas.height); this.gl.uniform2f(u.u_tan, this.tanX, this.tanY); this.gl.uniformMatrix3fv(u.u_v2w, false, this._v2w()); }
  _lensRhos(it, out = this._rhos) { const L = this._lensFrame; for (let i = 0; i < 4; i++) out[i] = i < L.count && it.rel ? rhoOf(it.rel, L.items[i].rel, L.recs[i].dir) : 0; return out; }
  _lensRect(rect, rhos) {
    const L = this._lensFrame; if (!L.count) return rect;
    const ls = []; for (let i = 0; i < L.count; i++) if (rhos[i] > 0) ls.push({ screen: L.items[i].screen, rho: rhos[i], thetaEPx: L.items[i].thetaEPx, rec: L.recs[i] });
    return lensGrowRect(rect, ls, this.pxPerRad);
  }
  _billboards() {
    const cam = this.cam; if (F.isHosted(cam.frame)) { this._vis = this._visAll; return []; }
    let items = [];
    if (this._visAll.some((e) => e.renderer === 'billboard')) {
      items = billboardItems(this._visAll, cam, { evidence: this.evidence, pxPerRad: this.pxPerRad, nearPc: cam.disarm ? Infinity : this._nearBody().starPc, project: this._pjAll });
      const by = new Map(items.map((i) => [i.id, i])); for (const e of this._visAll) if (e.renderer === 'billboard') e.markerOnly = !!by.get(e.id)?.markerOnly;
    }
    this._vis = withSmbh(this._visAll, items, { selectedId: this.sel && this.sel.kind !== 'star' ? this.sel.id : null, forward: M.dirFromYawPitch(cam.yaw, cam.pitch) });
    return items;
  }

  _procK(id) { const a = this._imgA.get(id); return a > 0 ? 1 - IMG_DARKEN * a : 1; }
  _entryOf(id) { if (this._visBySrc !== this._visAll) { this._visBySrc = this._visAll; this._visById = new Map(this._visAll.map((e) => [e.id, e])); } return this._visById.get(id); }
  _imageFrame(items) {
    const out = new Map(), draw = [], cam = this.cam, W = this.cssW, H = this.cssH, wanted = []; this._imgDraw = draw; if (!this.images.enabled) return out;
    if (!F.isHosted(cam.frame)) {
      const upc = F.unitsPerPc(cam);
      for (const it of items) {
        if ((it.billboard !== 'nebula' && it.billboard !== 'galaxy') || it.markerOnly || it.inside || !it.screen || !(it.semiMajorPx >= 24)) continue;
        const ex = it.semiMajorPx, [sx, sy] = it.screen; if (sx + ex < 0 || sx - ex > W || sy + ex < 0 || sy - ex > H) continue;
        const e = this._entryOf(it.id); if (!e || !imageEligible(e.o)) continue;
        const Cpc = e.atInfinity ? [e.dir[0] * INF_PC, e.dir[1] * INF_PC, e.dir[2] * INF_PC] : e.galPc; if (!Cpc) continue;
        const C = [Cpc[0] * upc, Cpc[1] * upc, Cpc[2] * upc], Cl = len3(C), cx = cam.pos[0] - C[0], cy = cam.pos[1] - C[1], cz = cam.pos[2] - C[2], dist = Math.hypot(cx, cy, cz);
        const geo = imageAlpha({ psiDeg: psiAt(C, cam.pos), camDist: dist, semiMajorLin: it.radiusUnits, behind: (cx * C[0] + cy * C[1] + cz * C[2]) / Cl > 0, semiMajorPx: it.semiMajorPx, evidence: this.evidence, thetaA: Math.atan2(it.radiusUnits, dist), P: this.pxPerRad });
        if (geo > 0) wanted.push({ id: it.id, rec: e.o, px: it.semiMajorPx, geo, it, e, Cpc, upc });
      }
    }
    this.images.frame(wanted);
    for (const w of wanted) { const a = this.images.draw(w.id, w.geo); if (a > 0) { out.set(w.id, a); draw.push({ ...w, alpha: a }); } }
    return out;
  }
  _imageGeo(w) {
    const plan = this.images.entry(w.id).plan, a0 = Math.tan(plan.majorArcmin * D2R / 120), key = `${plan.k}|${plan.tiles.length}|${w.Cpc.join(',')}`;
    let g = this._imgGeo.get(w.id);
    if (!g || g.key !== key) {
      const Cl = len3(w.Cpc), a = Cl * a0, b = plan.paDeg == null || !(plan.minorArcmin > 0) ? a : Cl * Math.tan(plan.minorArcmin * D2R / 120), pa = plan.paDeg ?? 0, tiles = new Map();
      for (const n of plan.tiles) {
        const m = tileMesh(plan.k, n, IMG_MESH_GRID, IMG_MESH_MARGIN), cnt = m.dirs.length / 3, P = new Float64Array(m.dirs.length), st = new Float32Array(cnt * 2);
        for (let v = 0; v < cnt; v++) { const p = imagePlaneVertex([m.dirs[3 * v], m.dirs[3 * v + 1], m.dirs[3 * v + 2]], w.Cpc), s = planeCoords(p, w.Cpc, pa, a, b); P[3 * v] = p[0]; P[3 * v + 1] = p[1]; P[3 * v + 2] = p[2]; st[2 * v] = s[0]; st[2 * v + 1] = s[1]; }
        tiles.set(n, { P, st, uv: m.uvs, cnt });
      }
      g = { key, tiles, a, b, pa, ba: b / a, mask: null, maskSrc: null, maskN: 0, rPerPx: tilePxRad(IMG_MASK_REF_ORDER) / a0 }; this._imgGeo.set(w.id, g);
    }
    if (g.maskSrc !== this.st) { this._imageMask(g, w); g.maskSrc = this.st; }
    for (const id of this._imgGeo.keys()) if (!this.images.has(id)) this._imgGeo.delete(id);
    return g;
  }
  _imageMask(g, w) {
    const st = this.st, pos = this._pos(), C = w.Cpc, Cl = len3(C), cu = [C[0] / Cl, C[1] / Cl, C[2] / Cl], cosMax = Math.cos(Math.min(Math.PI / 2, Math.atan(g.a / Cl * 1.6))), stars = [];
    for (let i = 0; i < st.n; i++) { const x = pos[3 * i], y = pos[3 * i + 1], z = pos[3 * i + 2], d = Math.hypot(x, y, z); if (d > 0 && d < Cl && (x * cu[0] + y * cu[1] + z * cu[2]) / d >= cosMax) stars.push({ id: i, mag: M.apparentMag(st.gal[SF * i + 3], d), dir: [x / d, y / d, z / d] }); }
    const discs = starMaskDiscs(stars, C, g.pa, g.a, g.b, { max: IMG_MASK_MAX }), m = new Float32Array(3 * IMG_MASK_MAX);
    for (let i = 0; i < discs.length; i++) { m[3 * i] = discs[i].s; m[3 * i + 1] = discs[i].t; m[3 * i + 2] = discs[i].r * g.rPerPx; }
    g.mask = m; g.maskN = discs.length;
  }
  _drawImages() {
    if (!this._imgDraw.length) return;
    const gl = this.gl, pr = this.prog.image, cam = this.cam, IV = IMG_VERTEX_FLOATS, rhos = this._rhos;
    gl.useProgram(pr.p); if (this.dynVao.image) gl.bindVertexArray(this.dynVao.image); else this._bindLayout(this.dynBuf.image, 'image');
    gl.bindBuffer(gl.ARRAY_BUFFER, this.dynBuf.image); gl.uniformMatrix4fv(pr.u.u_vp, false, this.vp); gl.uniform1i(pr.u.u_tex, 0); gl.uniform1f(pr.u.u_black, IMG_BLACK); gl.uniform1f(pr.u.u_gain, IMG_GAIN);
    this._lensFragUniforms(pr.u); gl.activeTexture(gl.TEXTURE0);
    for (const w of this._imgDraw) {
      const tiles = this.images.tilesReady(w.id); if (!tiles) continue;
      const g = this._imageGeo(w), upc = w.upc, lensed = hasRho(this._lensRhos(w.it, rhos));
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, lensed ? this.imgIbo : this.imgIboInner);
      gl.uniform1f(pr.u.u_alpha, w.alpha); gl.uniform1f(pr.u.u_ba, g.ba); gl.uniform1i(pr.u.u_maskN, g.maskN); gl.uniform3fv(pr.u.u_mask, g.mask);
      for (const t of tiles) {
        const m = g.tiles.get(t.n); if (!m) continue; const data = this._scratch('img', m.cnt * IV);
        for (let v = 0; v < m.cnt; v++) {
          const o = v * IV; data[o] = m.P[3 * v] * upc - cam.pos[0]; data[o + 1] = m.P[3 * v + 1] * upc - cam.pos[1]; data[o + 2] = m.P[3 * v + 2] * upc - cam.pos[2];
          data[o + 3] = m.uv[2 * v]; data[o + 4] = m.uv[2 * v + 1]; data[o + 5] = m.st[2 * v]; data[o + 6] = m.st[2 * v + 1]; data[o + 7] = rhos[0]; data[o + 8] = rhos[1]; data[o + 9] = rhos[2]; data[o + 10] = rhos[3];
        }
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.STREAM_DRAW); gl.bindTexture(gl.TEXTURE_2D, t.tex); gl.drawElements(gl.TRIANGLES, lensed ? IMG_MESH_INDICES : IMG_MESH_INNER, gl.UNSIGNED_SHORT, 0);
      }
    }
    if (this.dynVao.image) gl.bindVertexArray(null); else gl.disableVertexAttribArray(3); gl.bindTexture(gl.TEXTURE_2D, null);
  }
  _drawDyn(key, data, count, mode = this.gl.TRIANGLES) {
    const gl = this.gl, vao = this.dynVao[key];
    if (vao) gl.bindVertexArray(vao); else this._bindLayout(this.dynBuf[key], key);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.dynBuf[key]); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STREAM_DRAW); gl.drawArrays(mode, 0, count);
    if (vao) gl.bindVertexArray(null); else for (let i = 3; i < LAYOUTS[key][1].length; i++) gl.disableVertexAttribArray(i);
  }
  _drawBillboards(items) {
    const quads = items.filter((it) => !it.billboard && !it.markerOnly && (it.mode === 'outline' ? it.lineAlpha : it.alpha) > 1e-3); if (!quads.length) return;
    const cam = this.cam, f = M.dirFromYawPitch(cam.yaw, cam.pitch), r = M.norm(M.cross(f, Z_UP)), u = M.cross(r, f), BBF = 14, rhos = this._rhos, data = this._scratch('bb', quads.length * 6 * BBF); let k = 0;
    for (const it of quads) {
      const h = 4 * it.radiusUnits, outline = it.mode === 'outline', a = outline ? it.lineAlpha : it.alpha, mode = outline ? (it.dashed ? 2 : 1) : 0, z = M.dot(it.rel, f);
      let xa = -h, xb = h, ya = -h, yb = h;
      if (this._lensFrame.count && it.screen && z > 0 && hasRho(this._lensRhos(it, rhos))) {
        const hp = h * this.pxPerRad / z, [cxp, cyp] = it.screen, g = this._lensRect([cxp - hp, cyp - hp, cxp + hp, cyp + hp], rhos), sc = z / this.pxPerRad;
        xa = (g[0] - cxp) * sc; xb = (g[2] - cxp) * sc; ya = -(g[3] - cyp) * sc; yb = -(g[1] - cyp) * sc;
      } else this._lensRhos(it, rhos);
      for (const [cx, cy] of CORNERS) {
        const x = cx < 0 ? xa : xb, y = cy < 0 ? ya : yb;
        for (let j = 0; j < 3; j++) data[k++] = it.rel[j] + x * r[j] + y * u[j];
        data[k++] = x / it.radiusUnits; data[k++] = y / it.radiusUnits; data[k++] = it.rgb[0]; data[k++] = it.rgb[1]; data[k++] = it.rgb[2]; data[k++] = a; data[k++] = mode; data[k++] = rhos[0]; data[k++] = rhos[1]; data[k++] = rhos[2]; data[k++] = rhos[3];
      }
    }
    const pr = this.prog.bb; this.gl.useProgram(pr.p); this.gl.uniformMatrix4fv(pr.u.u_vp, false, this.vp); this.gl.uniform1f(pr.u.u_k, this.evidence ? BB_RING : Math.min(BB_GLOW_K * this.expo, BB_GLOW_MAX)); this.gl.uniform1f(pr.u.u_dpr, this.dpr);
    this._lensFragUniforms(pr.u); this._drawDyn('bb', data.subarray(0, k), k / BBF);
  }
  _drawNebulae(items, dark) {
    const ev = this.evidence, quads = items.filter((it) => (it.billboard === 'nebula' || (ev && it.billboard === 'galaxy')) && !it.markerOnly && !it.inside && it.screen && it.semiMajorPx != null && ((!ev && it.look === 'dark') === dark) && (ev ? it.lineAlpha : it.alpha) > 1e-3);
    if (!quads.length) return;
    const gl = this.gl, pr = this.prog.nebula, W = this.cssW, H = this.cssH, NBF = 14, rhos = this._rhos, data = this._scratch('neb', quads.length * 6 * NBF); let k = 0;
    for (const it of quads) {
      const a = Math.min(it.semiMajorPx, NEB_PX_MAX), b = Math.min(Math.max(it.semiMinorPx, 0.5), NEB_PX_MAX), th = it.angle || 0, ct = Math.cos(th), sn = Math.sin(th);
      const ext = ev ? 1 + Math.min(Math.max(0.3, 4 / b), 6) : NEB_QUAD, alpha = ev ? it.lineAlpha : (dark ? it.alpha * NEB_DARK : it.alpha) * this._procK(it.id), mode = ev ? (it.dashed ? 11 : 10) : NEB_MODE[it.look] ?? 0;
      const ex = ext * (Math.abs(a * ct) + Math.abs(b * sn)), ey = ext * (Math.abs(a * sn) + Math.abs(b * ct)), g = this._lensRect([it.screen[0] - ex, it.screen[1] - ey, it.screen[0] + ex, it.screen[1] + ey], this._lensRhos(it, rhos));
      const x0 = Math.max(0, g[0]), x1 = Math.min(W, g[2]), y0 = Math.max(0, g[1]), y1 = Math.min(H, g[3]); if (!(x1 > x0 && y1 > y0)) continue;
      for (const [cx, cy] of CORNERS) {
        const px = cx < 0 ? x0 : x1, py = cy < 0 ? y0 : y1, dx = px - it.screen[0], dy = py - it.screen[1];
        data[k++] = px / W * 2 - 1; data[k++] = 1 - py / H * 2; data[k++] = (dx * ct + dy * sn) / a; data[k++] = (-dx * sn + dy * ct) / b;
        data[k++] = it.rgb[0]; data[k++] = it.rgb[1]; data[k++] = it.rgb[2]; data[k++] = alpha; data[k++] = mode; data[k++] = it.seed * 97; data[k++] = rhos[0]; data[k++] = rhos[1]; data[k++] = rhos[2]; data[k++] = rhos[3];
      }
    }
    gl.blendFunc(dark ? gl.ZERO : gl.ONE, dark ? gl.ONE_MINUS_SRC_ALPHA : gl.ONE); gl.useProgram(pr.p);
    gl.uniform1f(pr.u.u_k, ev ? BB_RING : Math.min(NEB_K * this.expo, NEB_MAX)); gl.uniform1f(pr.u.u_dpr, this.dpr); this._lensFragUniforms(pr.u);
    this._drawDyn('nebula', data.subarray(0, k), k / NBF); gl.blendFunc(gl.ONE, gl.ONE);
  }
  _drawGalaxies(items) {
    if (this.evidence) return;
    const parts = [], GVF = GALAXY_VERTEX_FLOATS + 4;
    for (const it of items) { if ((it.billboard !== 'galaxy' && it.billboard !== 'milky_way') || it.markerOnly || it.inside || it.alpha <= 1e-3) continue; const pk = this._procK(it.id), q = this._galaxyQuad(pk < 1 ? { ...it, alpha: it.alpha * pk } : it); if (q) parts.push(q); }
    if (!parts.length) return;
    const data = this._scratch('gal', parts.length * 6 * GVF); for (let i = 0; i < parts.length; i++) data.set(parts[i], i * 6 * GVF);
    const pr = this.prog.galaxy; this.gl.useProgram(pr.p); this.gl.uniform1f(pr.u.u_k, Math.min(GAL_K * this.expo, GAL_MAX)); this._lensFragUniforms(pr.u); this._drawDyn('galaxy', data, data.length / GVF);
  }
  _galaxyQuad(it) {
    const W = this.cssW, H = this.cssH, rhos = this._lensRhos(it, [0, 0, 0, 0]), N = GALAXY_VERTEX_FLOATS; let rect = null;
    if (this._lensFrame.count && it.screen && it.semiMajorPx > 0 && hasRho(rhos)) {
      const a = it.semiMajorPx, b = Math.max(it.semiMinorPx, 0.5), th = it.angle || 0, ct = Math.cos(th), sn = Math.sin(th), [sx, sy] = it.screen;
      rect = this._lensRect([sx - NEB_QUAD * (Math.abs(a * ct) + Math.abs(b * sn)), sy - NEB_QUAD * (Math.abs(a * sn) + Math.abs(b * ct)), sx + NEB_QUAD * (Math.abs(a * ct) + Math.abs(b * sn)), sy + NEB_QUAD * (Math.abs(a * sn) + Math.abs(b * ct))], rhos);
    }
    const q = galaxyQuad(it, W, H, { quad: NEB_QUAD, rect }); if (!q) return null;
    const out = new Float32Array(6 * (N + 4)); for (let v = 0; v < 6; v++) { out.set(q.subarray(v * N, v * N + N), v * (N + 4)); out.set(rhos, v * (N + 4) + N); }
    return out;
  }
  _drawLensing(items) {
    const quads = items.filter((it) => !it.bendOnly && it.screen && Math.abs(it.screen[0]) < 1e7 && Math.abs(it.screen[1]) < 1e7); if (!quads.length) return;
    const W = this.cssW, H = this.cssH, data = this._scratch('lens', quads.length * 48); let k = 0;
    for (const it of quads) {
      const R = 4 * Math.min(it.px, LENS_PX_MAX / 4), [sx, sy] = it.screen; if (sx + R < 0 || sx - R > W || sy + R < 0 || sy - R > H) continue;
      let h = 2166136261; for (const ch of String(it.id)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
      const ang = ((h >>> 0) % 6283) / 1000, disc = +!!it.disc, ci = Math.cos(it.incl * D2R);
      for (const [cx, cy] of CORNERS) { data[k++] = (sx + cx * R) / W * 2 - 1; data[k++] = 1 - (sy + cy * R) / H * 2; data[k++] = 4 * cx; data[k++] = 4 * cy; data[k++] = disc; data[k++] = ci; data[k++] = ang; data[k++] = 0; }
    }
    if (!k) return;
    const gl = this.gl, pr = this.prog.lens; gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.useProgram(pr.p); gl.uniform1f(pr.u.u_halo, +this.lensSimplified);
    this._drawDyn('lens', data.subarray(0, k), k / 8); gl.blendFunc(gl.ONE, gl.ONE);
  }
  _drawSky() {
    this._mwFade = 0; if (!this.skyTex || !this.layers.mw) return;
    const gl = this.gl, pr = this.prog.sky, u = pr.u, fade = this._mwFade = this._gf / (1 + (len3(F.worldPc(this.cam)) / MW_FADE_PC) ** 2), k = MW_K * this.expo * Math.pow(10, 0.2 * (this.limit - LIMIT_DEFAULT)) * fade;
    if (k < 1e-5) return;
    gl.useProgram(pr.p); gl.bindVertexArray(this.vaoEmpty); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.skyTex);
    gl.uniform1i(u.u_sky, 0); gl.uniform2f(u.u_tan, this.tanX, this.tanY); gl.uniformMatrix3fv(u.u_v2w, false, this._v2w()); gl.uniform1f(u.u_k, k);
    this._lensUniforms(u); gl.uniform4fv(u.u_skyRho, this._lensFrame.skyRho); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.bindVertexArray(null);
  }
  // ------------------------------------------------------------------ spacetime curvature (spacetime.js)
  /**
   * What the curvature grid needs about a selection: { kind, mass, radiusKm } (mass from massOf, null when none is known), or null for a selection that is not a compact body
   * (groups, clusters, nebulae, galaxies). A black hole's radius is its r_s; a small body without a catalogue radius uses the drawn one.
   */
  _curveBody(sel) {
    if (!sel || sel.kind === 'group') return null;
    if (sel.kind === 'star' || sel.kind === 'sun') {
      const idx = sel.kind === 'sun' ? 0 : sel.idx, md = this._modelFor(idx), kind = this.st.meta[idx].kind === 'sun' ? 'sun' : 'star';
      return { kind, mass: massOf(kind, null, { starModel: md }), radiusKm: md.radiusAu * M.KM_PER_AU };
    }
    const e = this._entry(sel.id);
    if (!e || !CURVE_KINDS.has(e.kind)) return null;
    const mass = massOf(e.kind, e.o);
    let radiusKm = radiusKmOf(e.kind, e.o);
    if (!(radiusKm > 0) && (e.kind === 'asteroid' || e.kind === 'comet' || e.kind === 'dwarf_planet')) radiusKm = smallBodyRadiusAu(e.o) * M.KM_PER_AU;
    if (e.kind === 'black_hole' && mass) radiusKm = curvatureOf(mass.msun, 0).rsKm;
    return { kind: e.kind, mass, radiusKm: radiusKm > 0 ? radiusKm : null };
  }
  /** The grid of the selected body, drawn as additive lines like the orbits; sets this._curve ({ key, exaggeration }) for the card. Not in the Evidence view: it is illustrative. */
  _drawCurve() {
    this._curve = null;
    const sel = this.sel;
    if (!this.curveOn || this.evidence || !sel || !this._valid(sel)) return;
    const b = this._curveBody(sel), rel = b?.mass && b.radiusKm ? this._selPos(sel) : null;
    if (!rel) return;
    const c = curvatureOf(b.mass.msun, b.radiusKm), perKm = F.unitsPerPc(this.cam) / (AU_PER_PC * M.KM_PER_AU);
    const g = wellGrid({ center: rel, R: Math.max(b.radiusKm, c.rsKm) * perKm, rs: c.rsKm * perKm, dist: len3(rel), up: Z_UP, rgb: CURVE_RGB, alpha: CURVE_ALPHA });
    this._curve = { key: this._selKey(sel), exaggeration: g.exaggeration };
    const gl = this.gl, pr = this.prog.line, vao = this.dynVao.curve;
    gl.useProgram(pr.p);
    if (vao) gl.bindVertexArray(vao); else this._bindLayout(this.dynBuf.curve, 'lines');
    gl.bindBuffer(gl.ARRAY_BUFFER, this.dynBuf.curve); gl.bufferData(gl.ARRAY_BUFFER, g.data, gl.DYNAMIC_DRAW);
    gl.uniform1f(pr.u.u_a, 1); gl.uniformMatrix4fv(pr.u.u_vp, false, this.vp); gl.uniform3f(pr.u.u_eye, 0, 0, 0);   // the grid is built camera-relative
    gl.drawArrays(gl.LINES, 0, g.n); if (vao) gl.bindVertexArray(null);
  }
  /** The card's curvature block (scene3d-card.js curvatureBlock) for a pinned selection, or null when it has none (not a compact body, or a hover card). */
  _curveCard(sel, pinned) {
    if (!pinned) return null;
    const b = this._curveBody(sel);
    if (!b) return null;
    const onToggle = (on) => this.setCurvature(on);
    const disabled = this.evidence ? 'An illustration: hidden in the Evidence view'
      : !b.mass ? 'No mass is known for it' : !b.radiusKm ? 'No radius is known for it' : null;
    if (disabled) return { on: this.curveOn, onToggle, disabled };
    const c = curvatureOf(b.mass.msun, b.radiusKm), cur = this._curve?.key === this._selKey(sel) ? this._curve : null;
    const notes = ['The grid is an embedding diagram: the space around it in its equatorial plane, curved so that distances along the sheet are the true ones. Its shape is exact; its depth is exaggerated as stated.'];
    if (b.mass.minimum) notes.push('Only a minimum mass (M sin i) is known, so the real curvature may be larger.');
    if (b.mass.tier === 'illustrative') notes.push('Its mass is not measured: it is estimated from its size and an assumed density.');
    return { on: this.curveOn, onToggle, rows: curveRows(c, b.mass, { exaggeration: cur ? cur.exaggeration : null }), notes };
  }
  _drawLines(key, alpha = 1, origin = null) {
    const g = this.gpu[key]; if (!g?.n) return;
    const gl = this.gl, pr = this.prog.line, c = this.cam.pos, o = origin || ZERO3; gl.useProgram(pr.p);
    if (g.vao) gl.bindVertexArray(g.vao); else this._bindLayout(g.b, 'lines');
    gl.uniform1f(pr.u.u_a, alpha); gl.uniformMatrix4fv(pr.u.u_vp, false, this.vp); gl.uniform3f(pr.u.u_eye, c[0] - o[0], c[1] - o[1], c[2] - o[2]);
    gl.drawArrays(gl.LINES, 0, g.n); if (g.vao) gl.bindVertexArray(null);
  }
  _drawStarBuf(vao, buf, n, eye, skip, data = null) {
    const gl = this.gl, u = this.prog.star.u;
    if (vao) gl.bindVertexArray(vao); else this._bindLayout(buf, 'stars');
    if (data) { gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STREAM_DRAW); }
    gl.useProgram(this.prog.star.p); gl.uniformMatrix4fv(u.u_vp, false, this.vp); gl.uniform3f(u.u_eye, eye[0], eye[1], eye[2]);
    gl.uniform1f(u.u_toPc, this.cam.frame === 'system' ? 1 / AU_PER_PC : 1); gl.uniform1f(u.u_expo, this.expo * this._gf);
    gl.uniform1f(u.u_limit, this.limit); gl.uniform1f(u.u_dpr, this.dpr); gl.uniform1f(u.u_maxPt, this.maxPt);
    gl.uniform1f(u.u_sig, Math.max(CORE_SIGMA_PX * this.dpr, 0.5)); gl.uniform1iv(u.u_skip, skip); gl.uniform1f(u.u_dtYears, this._dtYears);
    this._lensUniforms(u); gl.uniform1i(u.u_img, 0); gl.drawArrays(gl.POINTS, 0, n);
    if (this._lensFrame.count) { gl.uniform1i(u.u_img, 1); gl.drawArrays(gl.POINTS, 0, n); }
    if (vao) gl.bindVertexArray(null); else gl.disableVertexAttribArray(3);
  }
  _drawStars(key, skip) { const g = this.gpu[key]; if (g?.n) this._drawStarBuf(g.vao, g.b, g.n, this.cam.pos, skip); }
  _drawDynStars(data) { this._drawStarBuf(this.dynVao.stars, this.dynBuf.stars, data.length / SF, ZERO3, this._noSkip, data); }
  _drawPoints(g, eye) {
    if (!g?.n) return; const gl = this.gl, pr = this.prog.point; gl.useProgram(pr.p);
    if (g.vao) gl.bindVertexArray(g.vao); else this._bindLayout(g.b, 'points');
    gl.uniformMatrix4fv(pr.u.u_vp, false, this.vp); gl.uniform3f(pr.u.u_eye, eye[0], eye[1], eye[2]); gl.uniform1f(pr.u.u_dpr, this.dpr);
    gl.drawArrays(gl.POINTS, 0, g.n); if (g.vao) gl.bindVertexArray(null);
  }
  _drawDynPoints(data) { this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.dynBuf.points); this.gl.bufferData(this.gl.ARRAY_BUFFER, data, this.gl.STREAM_DRAW); this._drawPoints({ b: this.dynBuf.points, n: data.length / 8, vao: this.dynVao.points }, ZERO3); }
  _drawComets(comets) {
    if (this.evidence || !comets.length) return;
    const cam = this.cam, parts = [], mjd = this.store.mjd, scr = this._scr3;
    for (const e of comets) {
      const rel = framePos(e, cam); if (!rel || !e.sysAu) continue;
      let velAu = null; const m = this.store.mover(e.id); if (m && Number.isFinite(mjd)) { const nx = evalMover(m, mjd + 0.5, scr); if (nx) velAu = [(nx[0] - e.sysAu[0]) * 2, (nx[1] - e.sysAu[1]) * 2, (nx[2] - e.sysAu[2]) * 2]; }
      const q = cometQuad({ id: e.id, rel, sysAu: e.sysAu, velAu, pxPerRad: this.pxPerRad, alpha: e.greyed ? GREY_ALPHA : 1 }); if (q) parts.push(q);
    }
    if (!parts.length) return;
    const CVF = COMET_VERTEX_FLOATS, data = this._scratch('com', parts.length * 6 * CVF); for (let i = 0; i < parts.length; i++) data.set(parts[i], i * 6 * CVF);
    const pr = this.prog.comet; this.gl.useProgram(pr.p); this.gl.uniformMatrix4fv(pr.u.u_vp, false, this.vp); this.gl.uniform1f(pr.u.u_time, this._t); this._drawDyn('comet', data, data.length / CVF);
  }
  _drawBody(b) {
    const gl = this.gl, pr = this.prog.body, u = pr.u, R = this.R, ev = this.evidence, cv = M.rotateView(R, b.rel).map((v) => v * ((b.units || 1) / b.rAu));
    const sp = b.kind === 1 ? b.e.spec.sphere(b.e.o, { evidence: ev }) : null, vis = b.kind === 1 ? planetVisual(b.e.o.name) : null;
    const hostModel = b.kind === 1 && !vis && this.cam.frame === 'system' && Number.isInteger(this.cam.host?.idx) ? this._modelFor(this.cam.host.idx) : null;
    const exo = b.kind === 1 && !vis && b.e.o.kind === 'exoplanet' ? exoplanetVisual(b.e.o, { hostModel, sysAu: b.e.sysAu }) : null;
    const ext = b.kind === 0 ? (ev ? 1.1 : 3) : b.kind === 2 ? 1.1 : (!ev && exo?.ring ? Math.max(sp.ext, exo.ring.outer + 0.1) : sp.ext);
    const rect = M.quadRect(cv, ext, this.tanX, this.tanY); if (!rect) return;
    gl.useProgram(pr.p); gl.bindVertexArray(this.vaoEmpty);
    const u3 = (loc, v) => gl.uniform3f(loc, v[0], v[1], v[2]), u4 = (loc, v) => gl.uniform4f(loc, v[0], v[1], v[2], v[3]);
    u4(u.u_rect, rect === 'full' ? [-1, -1, 1, 1] : rect); gl.uniform2f(u.u_tan, this.tanX, this.tanY); u3(u.u_c, cv);
    gl.uniform1f(u.u_pix, (2 * this.tanY) / this.canvas.height); gl.uniform1f(u.u_time, this._t); gl.uniform1f(u.u_evid, +ev);
    gl.uniform1f(u.u_w, b.s); gl.uniform1f(u.u_ext, ext); gl.uniformMatrix3fv(u.u_v2w, false, this._v2w()); gl.uniform1i(u.u_kind, b.kind);
    for (const [n, i] of [['u_tex', 0], ['u_clouds', 1], ['u_night', 2], ['u_ringTex', 3]]) gl.uniform1i(u[n], i);
    let col, bodyM = ID3, uVal = 0, surf, glow = 0, gran = 1, gamp = 0, spots = 0, seed = 0, ring = 0, band = 0, atm = 0;
    let texF = [0, 0, 0, 0], pMat = [0, 0, 0, 0], exoV = [0, 0, 0, 0], atmCol = ZERO3, lightCol = ONE3, exoA = ZERO3, exoB = ZERO3, exoC = ZERO3, ringR = [1.24, 2.33], slots = [null, null, null, null];
    if (b.kind === 0) {
      const md = b.md, x = M.spriteV(M.apparentMag(this.st.gal[SF * b.idx + 3], b.dist / AU_PER_PC), this.limit) * this.expo, gr = granulation(md);
      surf = (0.55 + 0.45 * M.discRadiance(md.teff.v)) * clamp(x, 0.08, 1.35); gran = gr.size; gamp = gr.contrast; spots = +gr.spots;
      seed = (b.idx * 2654435761) % 65536; col = md.rgb.map((c) => c ** 2.2); uVal = md.limbU; glow = ev ? 0 : 0.42 * surf; ringR = [1.11, 2.33];
    } else if (b.kind === 2) {
      const sb = smallBodyVisual(b.e.o), basis = planetBasis(sb, this.clock.jd);
      u3(u.u_light, M.rotateView(R, M.norm([-b.e.sysAu[0], -b.e.sysAu[1], -b.e.sysAu[2]]))); u3(u.u_pole, M.rotateView(R, basis.z));
      col = sb.colB; bodyM = viewToBody3(R, basis); surf = sb.surf; seed = sb.seed; pMat = [0, 0, sb.rough, 0]; exoV = [sb.isDwarf, sb.axis[0], sb.axis[1], sb.axis[2]]; exoA = sb.colA; exoB = sb.colB; exoC = sb.colC;
    } else {
      const mat = vis || exo, basis = mat ? planetBasis(mat, this.clock.jd) : null, pole = basis ? basis.z : (sp.pole ? M.radecToXyz(sp.pole[0], sp.pole[1], 1) : Z_UP);
      u3(u.u_light, M.rotateView(R, M.norm([-b.e.sysAu[0], -b.e.sysAu[1], -b.e.sysAu[2]]))); u3(u.u_pole, M.rotateView(R, pole));
      slots = [vis?.tex, vis?.clouds, vis?.night, vis?.ringTex].map((url, i) => (!ev && url ? this._planetTexOf(url, i === 3) : null));
      col = sp.rgb.map((c) => c ** 2.2); bodyM = basis ? viewToBody3(R, basis) : ID3; surf = ev ? 0.5 : (mat ? mat.surf : 0.85);
      ring = sp.features.ring || +(!ev && !!exo?.ring); band = sp.features.band; atm = sp.features.atm; texF = slots.map((t) => +!!t);
      pMat = [!ev && mat ? mat.bump : 0, !ev && vis ? vis.ocean : 0, ev ? 0 : (mat ? mat.rough : 0.25), !ev && mat ? mat.atmAmp : (sp.features.atm ? 0.55 : 0)];
      exoV = [!ev && exo ? exo.type : 0, exo?.seed ?? 0, exo?.heat ?? 0, exo?.param ?? 0]; atmCol = mat ? mat.atmCol : [0.18, 0.48, 1];
      lightCol = !ev && exo && hostModel && this.cam.host && this.cam.host.key !== SUN_HOST.key ? hostLightColor(hostModel) : ONE3;
      if (exo) { exoA = exo.colA; exoB = exo.colB; exoC = exo.colC; } if (mat?.ring) ringR = [mat.ring.inner, mat.ring.outer];
    }
    u3(u.u_col, col); gl.uniformMatrix3fv(u.u_body, false, bodyM);
    for (const [k, v] of [['u_u', uVal], ['u_surf', surf], ['u_glow', glow], ['u_gran', gran], ['u_gamp', gamp], ['u_spots', spots], ['u_seed', seed], ['u_ring', ring], ['u_band', band], ['u_atm', atm]]) gl.uniform1f(u[k], v);
    u4(u.u_texFlags, texF); u4(u.u_pMat, pMat); u4(u.u_exo, exoV); u3(u.u_atmCol, atmCol); u3(u.u_lightCol, lightCol); u3(u.u_exoA, exoA); u3(u.u_exoB, exoB); u3(u.u_exoC, exoC); gl.uniform2f(u.u_ringR, ringR[0], ringR[1]);
    for (let i = 0; i < 4; i++) { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, slots[i] || this.blankTex); }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); gl.activeTexture(gl.TEXTURE0); gl.bindVertexArray(null);
  }

  _proj(rel, all = false) {
    const v = this.vp, [x, y, z] = rel, w = v[3] * x + v[7] * y + v[11] * z + v[15]; if (w <= 1e-30) return null;
    const nx = (v[0] * x + v[4] * y + v[8] * z + v[12]) / w, ny = (v[1] * x + v[5] * y + v[9] * z + v[13]) / w;
    return !all && (nx < -1.1 || nx > 1.1 || ny < -1.1 || ny > 1.1) ? null : [(nx * 0.5 + 0.5) * this.cssW, (0.5 - ny * 0.5) * this.cssH];
  }
  _projAll(rel) { return this._proj(rel, true); }
  _pickAt(px, py, maxPx) {
    const cam = this.cam, st = this.st, starsPick = cam.frame === 'system' || this._gf >= GALAXY_PICK_MIN, sp = starsPick ? this._pos() : null;
    let bi = -1, bm = Infinity, bd = 0;
    for (let i = 0; starsPick && i < st.n; i++) {
      const rel = F.relFromCam(cam, [sp[3 * i], sp[3 * i + 1], sp[3 * i + 2]]), q = this._proj(rel); if (!q) continue;
      const d = Math.hypot(q[0] - px, q[1] - py); if (d > Math.max(maxPx, this.dyn.get(i) || 0)) continue;
      const m = M.apparentMag(st.gal[SF * i + 3], len3(rel) / F.unitsPerPc(cam)); if (m < bm) { bm = m; bi = i; bd = d; }
    }
    const cands = [pickObjects(this._vis, this._groups, px, py, maxPx, { project: this._pj, framePos: this._fp, reach: (e) => this.dyn.get(e.id) || 0, skyFade: skyFadeOf(cam), galaxyFade: this._gf })];
    if (bi >= 0) cands.push({ sel: this._starSel(bi), priority: kindSpec('star').pick.priority, d: bd });
    for (const h of this._home) { const d = h.screen ? Math.hypot(h.screen[0] - px, h.screen[1] - py) : Infinity; if (h.alpha >= GALAXY_PICK_MIN && d <= Math.max(maxPx, 8)) cands.push({ sel: { ...h.sel }, priority: 5, d }); }
    const win = choosePick(cands); return win ? this._pickTarget(win.sel) : null;
  }
  _pickTarget(sel) { const t = groupTarget(sel); if (t === sel || t.kind !== 'star') return sel; const idx = this._starIdx(t.id); return idx >= 0 ? this._starSel(idx) : sel; }
  /**
   * The target of a search (section 24.5), by its ids in order of preference: a star key or alias ('gdr3:…', 'hip:…', an archive host's id)
   * or a record id. The first id this view has is selected with its card pinned, and autopilot flies straight to it (unless go is false or the
   * user already took control). A solar-system body (including the Sun when the Solar system is loaded) first switches to the Solar system scene,
   * where it is drawn. A record not drawn in this frame (an exoplanet, a black hole in a binary) selects its host star, whose card lists it.
   * Returns what was selected ('star' | 'object' | 'solar' | 'host'), or null when none of the ids is loaded yet.
   */
  /** Non-mutating check: whether one of `ids` is loaded and selectable (used to offer a Go button after user takeover). */
  hasTarget(ids, { waitSolar = false } = {}) {
    for (const id of ids || []) {
      const key = this._alias.get(id) || (this._keyIdx.has(id) ? id : null);
      if (key === SUN_HOST.key || this.store.get(id)?.kind === 'sun') return this.hasSolar || !waitSolar;
      if (key && this._starIdx(key) >= 0) return true;
      const o = this.store.get(id);
      if (!o) continue;
      const spec = kindSpec(o.kind), layerOff = !!(spec?.layer && this.layers[spec.layer] === false);
      if (o.host === SUN_HOST.key) { if (this.hasSolar && !layerOff) return true; continue; }
      if (!layerOff) return true;
      const hk = o.host ? this.store.resolveHost(o.host) : null;
      if (hk && this._starIdx(hk) >= 0) return true;
    }
    return false;
  }
  selectTarget(ids, { go = true, waitSolar = false, force = false, flyThrough = false } = {}) {
    const canGo = go && (force || !this._userMoved);
    const fly = (sel) => { if (canGo) this._go(sel); };
    const farFromSun = () => !this._inSun() && len3(F.worldPc(this.cam)) > F.ENTER_PC;
    for (const id of ids || []) {
      const key = this._alias.get(id) || (this._keyIdx.has(id) ? id : null);
      if (key === SUN_HOST.key || this.store.get(id)?.kind === 'sun') {
        if (this.hasSolar) {
          if (this._inSun() || (flyThrough && canGo && farFromSun())) {
            this.cam.disarm = null; this._select(this._starSel(0)); fly(this.sel); return 'solar';
          }
          this._setScene('solar');
          if (this.scene === 'solar') { this._select(this._starSel(0)); fly(this.sel); return 'solar'; }
        }
        if (waitSolar) return null;
        this._select(this._starSel(0)); if (flyThrough) fly(this.sel); return 'star';
      }
      if (key) { const i = this._starIdx(key); if (i >= 0) { this._select(this._starSel(i)); fly(this.sel); return 'star'; } }
      const o = this.store.get(id);
      if (!o) continue;
      const sel = { kind: o.kind, id }, spec = kindSpec(o.kind), layerOff = !!(spec?.layer && this.layers[spec.layer] === false);
      const plan = this._planFor(sel);
      if (plan.type === 'solar-scene') {
        if (!this.hasSolar || layerOff) continue;
        if (flyThrough && canGo && farFromSun()) {
          if (this._flyWorldSolar(sel)) { this._select(sel); return 'solar'; }
        }
        this._setScene('solar');
        if (this.scene !== 'solar') continue;
        this._refreshVisible();
        if (this._valid(sel)) { this._select(sel); fly(sel); return 'solar'; }
        continue;
      }
      if (flyThrough && canGo && !layerOff && (plan.type === 'fly-galaxy' || plan.type === 'fly-point' || plan.type === 'look' || (plan.type === 'via-host' && this._starIdx(plan.hostId) >= 0))) {
        this._select(sel); this._go(sel); return 'object';
      }
      if (force && !flyThrough && this.scene === 'solar' && o.host !== SUN_HOST.key) this._setScene('stars');
      this._visSig = ''; this._refreshVisible();
      if (this._valid(sel)) { this._select(sel); fly(sel); return 'object'; }
      const hk = o.host ? this.store.resolveHost(o.host) : null, hi = hk ? this._starIdx(hk) : -1;
      if (hi >= 0) { this._select(this._starSel(hi)); fly(this.sel); return 'host'; }
    }
    return null;
  }
  _select(sel) { this.sel = sel; this._cardSig = ''; this._cardT = 0; if (sel.kind === 'star') this._system(sel.idx); else if (sel.kind === 'sun') this._system(0); }
  _selKey(sel) { return sel ? (sel.kind === 'star' ? 's' + sel.idx : sel.kind + ':' + sel.id) : ''; }
  _entry(id) { if (this._visMapSrc !== this._vis) { this._visMapSrc = this._vis; this._visMap = new Map(this._vis.map((e) => [e.id, e])); } return this._visMap.get(id) || null; }
  _homeOf(sel) { return this._home.find((h) => h.sel.kind === sel.kind && h.id === sel.id) || null; }
  _selPos(sel) {
    const cam = this.cam;
    if (sel.kind === 'star') return F.relFromCam(cam, this._starPc(sel.idx));
    if (sel.kind === 'group') { const host = String(sel.id).replace(/^group:/, ''), g = this._groups[host]; return g ? framePos({ galPc: g.pcPos, host, group: true }, cam) : null; }
    const e = this._entry(sel.id); return e ? framePos(e, cam) : this._homeOf(sel)?.rel ?? null;
  }
  _valid(sel) { return !!sel && (sel.kind === 'star' ? !!this.st.meta[sel.idx] : sel.kind === 'group' ? !!this._groups[String(sel.id).replace(/^group:/, '')]?.grouped : !!(this._entry(sel.id) || this._homeOf(sel))); }
  _hoverPick() {
    const c = this.cam, h = this.hover, sig = `${this._ver}|${this._motionNo}|${h.x.toFixed(1)},${h.y.toFixed(1)}|${c.pos.join(',')}|${c.yaw}|${c.pitch}|${c.frame}|${this.cssW}x${this.cssH}`;
    if (sig !== this._pickSig) { this._pickSig = sig; this._pickSel = this._pickAt(h.x, h.y, PICK_PX); }
    return this._pickSel;
  }
  _fromYou(rel) { return fmtDistPc((rel.length === 1 ? Math.abs(rel[0]) : len3(rel)) / F.unitsPerPc(this.cam)); }
  _childrenFor(key, pinned) {
    const kids = this.store.childrenOf(key); if (!kids.length) return null;
    const off = [...new Set(kids.map((o) => layerOf(o.kind)).filter((l) => l && this.layers[l] === false))], ofGalaxy = kids.every((o) => o.parent && !o.host);
    const hiddenHere = (o) => this.evidence && !ofGalaxy && (o.evidence === 'illustrative' || !!this.store.placement(o.id)?.greyed), nHidden = kids.filter(hiddenHere).length;
    const groups = childGroups(kids, fmtNum).map((g) => ({ title: g.title, items: g.items.map((it) => ({ name: it.name, line: it.line, tier: it.tier, onGo: pinned && !off.length && !hiddenHere(it.o) ? () => { const s = { kind: it.o.kind, id: it.o.id }; if (it.o.parent && !it.o.host) this._select(s); this._go(s); } : null })) }));
    const label = (id) => (layerDefs().find((l) => l.id === id) || { label: id }).label;
    const note = nHidden === kids.length ? 'Their positions on their orbits are illustrative, so the Evidence view hides them.' : nHidden ? `${nHidden} of them ${nHidden === 1 ? 'is' : 'are'} drawn at an illustrative position, so the Evidence view hides ${nHidden === 1 ? 'it' : 'them'}.` : off.length ? `The ${off.map(label).join(' and ')} layer is off, so they are not drawn.` : null;
    return { groups, items: groups.flatMap((g) => g.items), total: kids.length, note };
  }
  _renderCard(sel, pinned) {
    const rel = this._selPos(sel);
    if (sel.kind === 'star') {
      const m = this.st.meta[sel.idx], md = this._modelFor(sel.idx), s = this._system(sel.idx), dSun = m.kind === 'sun' ? 0 : len3(this._starPc(sel.idx));
      const sub = m.kind === 'sun' ? 'The Sun' : m.kind === 'ctx' ? 'Bright star (XHIP parallax)' : `${fmtNum(dSun)} pc · ${fmtNum(dSun * LY)} ly from the Sun`;
      const rec = m.kind === 'sun' ? null : this.store.starRecord(m.key), pv = s?.payload?.values?.dist_pc;
      const pref = rec ? preferredDistanceRows(rec, { bjPc: Number.isFinite(m.gaiaPc) ? m.gaiaPc : m.kind === 'obj' && Number.isFinite(pv?.v) ? pv.v : null }) : null;
      return renderStarCard(this.card, pref ? { ...md, notes: [...(md.notes || []), ...pref.notes] } : md, {
        title: this._starName(sel.idx), subtitle: sub, distFromCameraText: this.evidence ? null : this._fromYou(rel), onGo: pinned ? () => this._go(sel) : undefined, distRows: pref?.rows ?? null,
        dataRow: m.kind === 'gaia' || (m.kind === 'obj' && m.id.startsWith('gdr3:')) || rec?.provenance?.dataset === 'bh-curated' ? gaiaDataRow() : null, children: this._childrenFor(m.key, pinned),
        epochRow: m.kind === 'gaia' ? starEpochRow(this.gaiaEpoch, 'Gaia DR3') : m.kind === 'ctx' ? starEpochRow(Number.isFinite(m.epoch) ? m.epoch : 1991.25, 'Hipparcos, XHIP') : null,
        motionRow: m.kind === 'sun' ? null : starMotionRow({ kind: m.pm && m.kind === 'obj' ? 'ctx' : m.kind, pm: m.pm }, { clockYear: julianYearOfJd(this.clock.jd), epoch: m.kind === 'ctx' ? (Number.isFinite(m.epoch) ? m.epoch : 1991.25) : this.gaiaEpoch }),
        curvature: this._curveCard(sel, pinned), loading: s?.state === 'loading' && pinned, error: s?.state === 'error' ? `Could not load system details: ${s.error}` : null });
    }
    const plan = this._planFor(sel), goLabel = plan.type === 'solar-scene' ? 'Show in the Solar system' : plan.type === 'look' ? 'Turn to it' : 'Go there';
    const onGo = pinned ? () => this._go(sel) : undefined, goDisabled = this._hostMissing(plan) ? 'host star not in this view' : null;
    if (sel.kind === 'group') {
      const host = String(sel.id).replace(/^group:/, ''), g = this._groups[host], names = this._vis.filter((e) => e.host === host).sort((a, b) => a.spec.pick.priority - b.spec.pick.priority).map((e) => e.o.name);
      const sub = names.length ? `In this view: ${names.slice(0, 6).join(', ')}${names.length > 6 ? ` and ${names.length - 6} more` : ''}` : null;
      const rows = Object.entries(g.byKind).map(([k, n]) => { const noun = kindSpec(k)?.noun[n === 1 ? 0 : 1] || k; return [noun[0].toUpperCase() + noun.slice(1), String(n), 'measured', 'objects in this view']; });
      return renderBodyCard(this.card, { title: g.name, subtitle: sub, rows, onGo, goLabel, goDisabled });
    }
    if (sel.kind === 'sun') { const s = this._system(0); return renderStarCard(this.card, this._modelFor(0), { title: this._starName(0), subtitle: 'The Sun', distFromCameraText: this.evidence || !rel ? null : this._fromYou(rel), onGo, goLabel, curvature: this._curveCard(sel, pinned), loading: s?.state === 'loading' && pinned, error: s?.state === 'error' ? `Could not load system details: ${s.error}` : null }); }
    const e = this._entry(sel.id), c = e.spec.card(e.o, { fromYou: this.evidence ? null : fromYouFor(e, rel, (r) => this._fromYou(r)), evidence: this.evidence, fmtNum, place: this.store.placement(e.id), lensing: this._lens?.get(e.id) || null, lensSimplified: this.lensSimplified,
      hostName: e.host ? this.store.hostName(e.host) : null, hostRecord: e.host ? this.store.starRecord(e.host) : null, parentName: e.o.parent ? this.store.hostName(e.o.parent) : null, children: e.kind === 'galaxy' ? this.store.childrenOf(e.id) : undefined,
      mjd: this.store.mjd, payloadMjd: this.payloadMjd, validity: this.store.validity(e.id), mover: this.store.mover(e.id), earthAu: this._earthLive || undefined, members: this._membersCtx(e.o), image: this.images?.enabled ? this.images.imageInfo(e.id) : null });
    const ex = this._ephemRows(e); let rows = c.rows;
    if (ex) { const at = c.rows.findIndex((r) => r[0] === 'From you' || r[0] === 'Colour and lighting'); rows = c.rows.slice(); rows.splice(at < 0 ? rows.length : at, 0, ...ex.rows); }
    renderBodyCard(this.card, { title: c.title, subtitle: c.subtitle, rows, notes: ex?.notes.length ? [...(c.notes || []), ...ex.notes] : c.notes, onGo, goLabel, goDisabled, children: e.kind === 'galaxy' ? this._childrenFor(e.id, pinned) : null, curvature: this._curveCard(sel, pinned) });
  }
  _ephemRows(e) { return !e?.id.startsWith('ss:') || (e.kind !== 'planet' && e.kind !== 'moon') ? null : ephemerisRows({ body: e.o.name, jd: this.clock.jd, validity: ephemValidity(this.clock.jd, e.o.name.toLowerCase()), convention: 'geometric', moonDiameterDeg: MOON_MEAN_DIAMETER_DEG }); }
  _updateCard(t) {
    let sel = null, pinned = false;
    if (!this.locked) { if (this.sel && this._valid(this.sel)) { sel = this.sel; pinned = true; } else if (this.hover) sel = this._hoverPick(); }
    const hide = () => { this.card.hidden = true; this._cardT = 0; }; if (!sel || !this._valid(sel)) return hide();
    const key = this._selKey(sel) + (pinned ? 'P' : 'h'), busy = pinned && this.card.matches(':hover');
    if (key !== this._cardSig || (!busy && this._motionNo !== this._cardMotion && t - this._cardT > 250) || (!busy && t - this._cardT > (pinned ? 1000 : 250)) || this.card.hidden) { this._renderCard(sel, pinned); this._cardSig = key; this._cardT = t; this._cardMotion = this._motionNo; }
    this.card.hidden = false; this.card.classList.toggle('pinned', pinned); if (pinned) { this.card.style.transform = ''; return; }
    const rel = this._selPos(sel), p = rel && this._proj(rel); if (!p) return hide();
    const cw = this.card.offsetWidth || 240, ch = this.card.offsetHeight || 120;
    let x = p[0] + 16, y = p[1] + 16; if (x + cw > this.cssW - 8) x = p[0] - cw - 16; if (y + ch > this.cssH - 8) y = p[1] - ch - 16;
    this.card.style.transform = `translate(${Math.max(8, x)}px, ${Math.max(8, y)}px)`;
  }
  _labelCandidates() {
    const out = [], cam = this.cam, st = this.st, hostPx = cam.frame === 'system' && !this._inSun() ? this.dyn.get(cam.host.idx) || 0 : 0;
    const hostP = hostPx > 20 ? this._proj(F.relFromCam(cam, cam.host.pc)) : null, sunMarker = !F.isHosted(cam.frame) && this._vis.some((e) => e.id === SUN_HOST.key);
    if (this.layers.starNames && (cam.frame === 'system' || this._gf >= GALAXY_PICK_MIN)) {
      for (const i of this.namedIdx) {
        if (i === 0 && sunMarker) continue;
        const rel = F.relFromCam(cam, this._starPc(i)), p = this._proj(rel);
        if (!p || (hostP && Math.hypot(p[0] - hostP[0], p[1] - hostP[1]) < hostPx * 1.5)) continue;
        const mag = M.apparentMag(st.gal[SF * i + 3], len3(rel) / F.unitsPerPc(cam)); if (mag <= 6) out.push({ x: p[0], y: p[1], key: mag, text: st.meta[i].name });
      }
    }
    out.push(...labelCandidates(this._vis, this._groups, { project: this._pj, framePos: this._fp, discPx: (e) => this.dyn.get(e.id) || 0, skyFade: skyFadeOf(cam), galaxyFade: this._gf }));
    for (const h of this._home) if (h.screen && h.screen[0] > 0 && h.screen[0] < this.cssW && h.screen[1] > 0 && h.screen[1] < this.cssH) out.push({ x: h.screen[0], y: h.screen[1], key: -1e9, text: h.text, alpha: h.alpha, rgb: h.rgb });
    return out;
  }
  _overlay(t) {
    const lab = this.lab, W = this.cssW, H = this.cssH, dpr = this.dpr;
    lab.setTransform(dpr, 0, 0, dpr, 0, 0); lab.clearRect(0, 0, W, H);
    lab.font = '12px "IBM Plex Mono", ui-monospace, Menlo, Consolas, monospace'; lab.textBaseline = 'middle'; lab.shadowColor = 'rgba(5, 7, 11, 0.9)'; lab.shadowBlur = 4;
    if (this._tw.size > 1000) this._tw.clear();
    const placed = [];
    for (const L of this._labelCandidates().sort((a, b) => a.key - b.key)) {
      if (placed.length >= MAX_LABELS) break;
      let w = this._tw.get(L.text); if (w === undefined) { w = lab.measureText(L.text).width; this._tw.set(L.text, w); }
      const box = { x0: L.x + 6, y0: L.y - 7, x1: L.x + 10 + w, y1: L.y + 7 }; if (placed.some((b) => box.x0 < b.x1 && box.x1 > b.x0 && box.y0 < b.y1 && box.y1 > b.y0)) continue;
      placed.push(box);
      const la = (L.alpha ?? 1) * (L.greyed ? GREY_ALPHA + 0.25 : 1), rgb = L.greyed ? '170, 172, 178' : L.rgb ? L.rgb.map((v) => Math.round(255 * v)).join(', ') : '233, 230, 223';
      lab.fillStyle = `rgba(${rgb}, ${(0.9 * la).toFixed(3)})`; lab.beginPath(); lab.arc(L.x, L.y, 1.6, 0, Math.PI * 2); lab.fill();
      lab.fillStyle = `rgba(${rgb}, ${(0.8 * la).toFixed(3)})`; lab.fillText(L.text, L.x + 8, L.y);
    }
    lab.shadowBlur = 0;
    if (this.sel && this._valid(this.sel)) {
      const rel = this._selPos(this.sel), p = rel && this._proj(rel), px = this.dyn.get(this.sel.kind === 'star' ? this.sel.idx : this.sel.id) || 0;
      if (p && px < 14) { lab.strokeStyle = 'rgba(242, 184, 75, 0.85)'; lab.lineWidth = 1.5; lab.beginPath(); lab.arc(p[0], p[1], 11, 0, Math.PI * 2); lab.stroke(); }
    }
    if (this.locked) {
      const cx = W / 2, cy = H / 2; lab.strokeStyle = 'rgba(233, 230, 223, 0.7)'; lab.lineWidth = 1;
      lab.beginPath(); lab.moveTo(cx - 8, cy); lab.lineTo(cx - 3, cy); lab.moveTo(cx + 3, cy); lab.lineTo(cx + 8, cy); lab.moveTo(cx, cy - 8); lab.lineTo(cx, cy - 3); lab.moveTo(cx, cy + 3); lab.lineTo(cx, cy + 8); lab.stroke();
      const xh = this._crosshairTarget(t);
      if (xh) {
        lab.textAlign = 'center'; lab.lineJoin = 'round'; lab.lineWidth = 3.5; lab.strokeStyle = 'rgba(5, 7, 11, 0.9)';
        const line = (txt, y, fill) => { lab.strokeText(txt, cx, y); lab.fillStyle = fill; lab.fillText(txt, cx, y); };
        line(xh.name, cy + 24, 'rgb(240, 237, 230)'); let y = cy + 40; if (xh.dist) { line(xh.dist, y, 'rgb(225, 222, 214)'); y += 16; }
        line(xh.turn ? 'G to turn to it' : 'G to autopilot', y, 'rgb(250, 200, 100)'); lab.textAlign = 'start'; lab.lineWidth = 1;
      }
    }
    this._updateCard(t); this._hud(t);
  }
  _crosshairTarget(t) {
    if (t - this._xhT < XHAIR_MS) return this._xh; this._xhT = t;
    const sel = this._pickAt(this.cssW / 2, this.cssH / 2, XHAIR_DEG * D2R * this.pxPerRad); if (!sel || !this._valid(sel)) return (this._xh = null);
    if (sel.kind === 'star') this._system(sel.idx);
    const rel = this._selPos(sel); if (!rel) return (this._xh = null);
    const d = len3(rel), u = F.unitsPerPc(this.cam), e = sel.kind === 'star' || sel.kind === 'group' ? null : this._entry(sel.id);
    const rad = sel.kind === 'star' ? this._modelFor(sel.idx).radiusAu * u / AU_PER_PC : e && !e.atInfinity ? e.spec.arriveAu(e.o) * u / AU_PER_PC : 0;
    const s = d > 0 ? Math.max(0, d - rad) / d : 1, name = sel.kind === 'star' ? this._starName(sel.idx) : sel.kind === 'group' ? this._groups[String(sel.id).replace(/^group:/, '')].name : e ? e.o.name : sel.kind === 'sun' ? 'Sun' : sel.id;
    const short = name.length > 28 && /^Gaia/i.test(name) ? 'Gaia …' + name.slice(-8) : name, inf = !!e?.atInfinity;
    return (this._xh = { name: short, dist: inf ? null : this._fromYou([rel[0] * s, rel[1] * s, rel[2] * s]), turn: inf, sel });
  }
  _hostCountText() { const k = this._hostKey(); return k && k !== SUN_HOST.key ? hostCountText(this.store, k, { evidence: this.evidence, layers: this.layers }) : ''; }
  _visCounts() { return F.isHosted(this.cam.frame) ? { counts: {}, direct: {} } : visibleCounts(this._vis.filter((e) => presenceOf(e) >= GALAXY_PICK_MIN), this.cam.frame === 'galaxy' ? this._groups : null); }
  _hudData() {
    const cam = this.cam, inSys = cam.frame === 'system', near2 = this._nearBody(), near = this._nearest(), vc = this._visCounts(), upc = F.unitsPerPc(cam), cruise = this._cruise();
    return { scene: this.scene, frame: cam.frame, unit: F.levelOf(cam.frame).unit, hostName: inSys ? near.name : null, surfaceAu: inSys ? near.au : null, sunPc: F.worldPc(cam),
      speed: this.speedPc * upc, speedPc: this.speedPc, cruise, cruisePc: cruise / upc, auto: this.autoSpeed, throttle: this.throttle, starsOn: inSys || this._gf > 0,
      nearName: near2.name, nearText: Number.isFinite(near2.d) ? this._fromYou([near2.d]) : null, xhair: this.locked ? this._xh : null, ev: Math.log2(this.expo), limit: this.limit,
      locked: this.locked, counts: { ...this.counts }, objCounts: this.store.counts(), evidence: this.evidence, hostCount: this._hostCountText(), visCounts: vc.counts, visDirect: vc.direct,
      speedMode: hudSpeed(this.speedPc, this.ap?.obj, cruise / upc).mode, mwGlow: this._mwFade > 0.01, flying: !!this.ap, selected: this.sel && this._valid(this.sel) ? this._selKey(this.sel) : null };
  }
  _hud(t) { if (t - this._hudT < 250) return; this._hudT = t; const h = this._hudData(); h.dist = len3(h.sunPc); this.hooks.onHud(h); }
}
