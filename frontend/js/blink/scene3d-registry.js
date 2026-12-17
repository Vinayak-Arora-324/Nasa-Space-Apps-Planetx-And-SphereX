// Kinds and layers registry for the 3D fly-through and rewind cards. Pure: no DOM, no WebGL.
import { KM_PER_AU } from './scene3d-math.js';
import { AU_PER_PC } from './scene3d-frames.js';
import { fmtNum, fmtQuantity as fq, fmtDrawnDate } from './scene3d-format.js';
import { calendarFromJd } from './skytime.js';

export const SCHEMA_MAJOR = 1, MAX_BODY_LABELS = 12, FEATURE_TIER = 'illustrative', EVIDENCE_HIDES_FEATURES = true;
const PC_KM = AU_PER_PC * KM_PER_AU;
export const UNIT_KM = { km: 1, au: KM_PER_AU, pc: PC_KM, Mpc: PC_KM * 1e6, Rearth: 6371, Rjup: 71492, Rsun: 695700 };
export const M_EARTH_PER_MJUP = 317.828, R_EARTH_PER_RJUP = 11.209;
const conv = (q, per) => (q && Number.isFinite(q.v) && UNIT_KM[q.unit] ? (q.v * UNIT_KM[q.unit]) / per : null);
export const toAu = (q) => conv(q, KM_PER_AU), toPc = (q) => conv(q, PC_KM), toKm = (q) => conv(q, 1);
export const unitScaled = (q, u) => {
  if (!q || !Number.isFinite(q.v) || !UNIT_KM[q.unit] || !UNIT_KM[u]) return null;
  const k = UNIT_KM[q.unit] / UNIT_KM[u];
  return { ...q, unit: u, v: q.v * k, lo: Number.isFinite(q.lo) ? q.lo * k : undefined, hi: Number.isFinite(q.hi) ? q.hi * k : undefined };
};
export const pcExact = (q) => (q?.unit === 'pc' ? (Number.isFinite(q.v) ? q.v : null) : toPc(q));
export { fmtNum };
const kmText = (q) => (Number.isFinite(toKm(q)) ? fq(q, 'km', { scale: UNIT_KM[q.unit] }) : 'n/a');
export const evidenceRows = (rows, ev) => (ev ? rows.filter((r) => r[2] !== 'illustrative') : rows);
export const valueWithRange = (q, unit = '', sig = 3) => fq(q, unit, { sig });

const LAYER_LIST = [], LAYER_KEY = 'blink.scene3d.layers', KIND_MAP = new Map(), noop = () => 0;
export function registerLayer({ id, label, group, on = true, parent = null }) {
  const l = { id, label, group, on: !!on, parent }, i = LAYER_LIST.findIndex((x) => x.id === id);
  if (i >= 0) LAYER_LIST[i] = l; else LAYER_LIST.push(l);
  return l;
}
export const layers = () => LAYER_LIST.map((l) => ({ ...l }));
export const defaultLayers = () => Object.fromEntries(LAYER_LIST.map((l) => [l.id, l.on]));
export const layerOf = (kind) => KIND_MAP.get(kind)?.layer ?? null;
const storageOf = (s) => { try { return s === undefined ? globalThis.localStorage : s; } catch { return null; } };
export function loadLayers(storage) {
  const out = defaultLayers();
  try { const s = JSON.parse(storageOf(storage)?.getItem(LAYER_KEY) || '{}'); if (s && typeof s === 'object') for (const l of LAYER_LIST) if (typeof s[l.id] === 'boolean') out[l.id] = s[l.id]; } catch {}
  return out;
}
export const saveLayers = (map, storage) => { try { storageOf(storage)?.setItem(LAYER_KEY, JSON.stringify(map)); } catch {} };

const DEFAULTS = {
  layer: null, builtin: false, hosted: false, frames: {}, galaxyScope: 'sky', pick: { priority: 30 }, label: null, card: null, go: 'host-frame',
  arriveAu: noop, collide: false, color: () => [0.8, 0.8, 0.8], sphere: null,
  visible: (o, { evidence } = {}) => !(evidence && o.evidence === 'illustrative'),
  markerStyle: (o) => (o.evidence === 'derived' ? 'hollow' : 'solid'), pointSize: () => 3, markerPx: () => 3, arrivePc: noop,
};
export function registerKind(spec) {
  if (!spec || typeof spec.kind !== 'string') throw new Error('registerKind: a kind name is required');
  const s = { ...DEFAULTS, ...spec, noun: spec.noun || [spec.kind.replace(/_/g, ' '), spec.kind.replace(/_/g, ' ') + 's'] };
  KIND_MAP.set(s.kind, s); return s;
}
export const kindSpec = (k) => KIND_MAP.get(k) || null, kinds = () => [...KIND_MAP.values()];
export const rendererOf = (spec, frame, o) => { const f = spec?.frames?.[frame]; return (typeof f === 'function' ? f(o) : f) || null; };

const PLANET_RGB = { Mercury: [0.75, 0.72, 0.68], Venus: [0.95, 0.85, 0.6], Earth: [0.35, 0.62, 1], Moon: [0.8, 0.8, 0.8],
  Mars: [1, 0.5, 0.35], Jupiter: [0.92, 0.8, 0.66], Saturn: [0.95, 0.87, 0.6], Uranus: [0.6, 0.9, 0.95], Neptune: [0.42, 0.6, 1] };
const POLE = { Jupiter: [268.06, 64.5], Saturn: [40.59, 83.54], Mars: [317.68, 52.89] };
const NEO_RE = /NEO|PHA|Apollo|Aten|Amor/i, TIER_RANK = { measured: 0, catalogue: 1, derived: 2, inferred: 2, illustrative: 3 };
const LIMIT_UNIT = { Mjup: 'Mj', Mearth: 'M⊕', Rjup: 'Rj', Rearth: 'R⊕', Msun: 'M☉', Rsun: 'R☉', au: 'AU', pc: 'pc', d: 'd', K: 'K', mag: 'mag', deg: '°' };
const GAIA_URL = 'https://www.cosmos.esa.int/web/gaia/dr3', NEA_URL = 'https://exoplanetarchive.ipac.caltech.edu/';
const CC_BY_SA = 'https://creativecommons.org/licenses/by-sa/4.0/', CC_BY_NC_IGO = 'https://creativecommons.org/licenses/by-nc/3.0/igo/';
const CC_BY_NC_SA = 'https://creativecommons.org/licenses/by-nc-sa/4.0/', ODBL = 'https://opendatacommons.org/licenses/odbl/1-0/';
const DIR_ONLY_ROW = ['Distance', 'unknown · drawn on the sky as seen from the Sun', 'catalogue', 'no distance in the adopted catalogues'];
const DIR_ONLY_NOTE = 'No distance is known, so it is drawn at infinity in its catalogue direction. It fades when you fly far from the Sun.';
const NO_PA_NOTE = 'The catalogue gives no orientation, so the glow is drawn at an arbitrary angle and the Evidence outline is a dashed circle.';

const prop = (o, k) => o.props?.[k] || null, srcOf = (q) => q?.src || null, hasV = (q) => !!q && Number.isFinite(q.v);
const hypot3 = (a) => Math.hypot(a[0], a[1], a[2]), num = (ctx) => ctx.fmtNum || fmtNum;
const finish = (ctx, title, subtitle, rows, notes = null) => ({ title, subtitle, rows: evidenceRows(rows, ctx.evidence), notes: notes?.length ? notes : null });
const limitText = (q) => (typeof q?.v === 'string' && /^[<>]/.test(q.v.trim()) ? `${q.v.trim()}${LIMIT_UNIT[q.unit] ? ' ' + LIMIT_UNIT[q.unit] : ''}` : null);
const qtyRow = (l, q, fmt, fb) => [l, hasV(q) ? fmt(q) : limitText(q) || 'n/a', q?.tier || fb, srcOf(q)];
const pRow = (l, q, text = q?.v, fb = 'catalogue') => [l, text, q?.tier || fb, srcOf(q)];
const fromYouRow = (ctx) => (ctx.fromYou != null ? [['From you', ctx.fromYou, 'illustrative', 'distance from the camera right now']] : []);
const worstTier = (ts) => ts.filter(Boolean).reduce((w, t) => ((TIER_RANK[t] ?? 2) > (TIER_RANK[w] ?? 2) ? t : w), 'measured');
const hasDate = (ctx) => Number.isFinite(ctx.mjd);
const payloadMjdOf = (o, ctx) => (Number.isFinite(ctx.payloadMjd) ? ctx.payloadMjd : Number.isFinite(o.position?.mjd) ? o.position.mjd : null);
const offPayload = (o, ctx) => { const p = payloadMjdOf(o, ctx); return hasDate(ctx) && p !== null && Math.abs(ctx.mjd - p) > 1e-6; };
const EPHEM_SRC = (p) => `ERFA plan94/moon98 in the browser (ephem.js), anchored to the server ephemeris at ${fmtDrawnDate(p)}`;
const placeDistAu = (ctx) => (ctx.place?.sysAu?.every(Number.isFinite) ? hypot3(ctx.place.sysAu) : null);
const rangeRow = (t, s) => ['Position', `extrapolated beyond its valid range (${t}), illustrative`, 'illustrative', s || null];
const yearOfMjd = (m) => Math.round(2000 + (m - 51544.5) / 365.25), sigText = (sg) => fmtNum(sg, 2);
const sunDistAu = (o) => { const q = prop(o, 'dist_sun'); return Number.isFinite(toAu(q)) ? unitScaled(q, 'au') : o.position?.xyz_au && o.host === 'ss:sun' ? { v: hypot3(o.position.xyz_au), unit: 'au', tier: o.position.tier || 'measured', src: o.position.src } : null; };
const earthDistAu = (o) => { const q = prop(o, 'dist_earth'); return Number.isFinite(toAu(q)) ? unitScaled(q, 'au') : Number.isFinite(o.position?.geo?.dist_au) ? { v: o.position.geo.dist_au, unit: 'au', tier: o.position.tier || 'measured', src: o.position.src } : null; };
const eccIncRows = (el, f, orb, eccSrc, incSrc) => [
  (orb ? orb.assumed.ecc : !hasV(el.e) || el.e.tier === 'illustrative') ? ['Eccentricity', `${hasV(el.e) ? f(el.e.v) : '0'} (assumed)`, 'illustrative', el.e?.src || eccSrc] : qtyRow('Eccentricity', el.e, (q) => fq(q), 'measured'),
  hasV(el.i_deg) ? qtyRow('Inclination', el.i_deg, (q) => fq(q, '°'), 'measured') : ['Inclination', orb ? `unknown · drawn at ${Math.round(orb.used.incl)}°` : 'unknown', 'illustrative', incSrc],
];
const ARCMIN_PER = { arcmin: 1, arcsec: 1 / 60, deg: 60 };
const arcminOf = (q) => (hasV(q) && ARCMIN_PER[q.unit || 'arcmin'] ? q.v * ARCMIN_PER[q.unit || 'arcmin'] : null);
const angSizeRow = (ang, f) => (hasV(ang.major) ? pRow('Angular size', ang.major, `${hasV(ang.minor) ? `${f(arcminOf(ang.major))}′ × ${f(arcminOf(ang.minor))}′` : `${f(arcminOf(ang.major))}′ across`}, ${hasV(ang.pa) ? `PA ${f(ang.pa.v)}°` : 'PA unknown'}`) : ['Angular size', 'n/a', 'catalogue', null]);

function planetCard(o, ctx) {
  const r = o.size?.radius, off = offPayload(o, ctx), live = off ? placeDistAu(ctx) : null, src = off ? EPHEM_SRC(payloadMjdOf(o, ctx)) : o.position?.src || null;
  return finish(ctx, o.name, null, [
    ...(hasDate(ctx) ? [['Drawn at', fmtDrawnDate(ctx.mjd), 'measured', src]] : []), pRow('Radius', r, kmText(r), 'measured'),
    qtyRow('Distance from Sun', live !== null ? { v: live, unit: 'au', tier: 'measured', src } : sunDistAu(o), (q) => fq(q, 'AU'), 'measured'), ...fromYouRow(ctx), ['Colour and lighting', 'illustrative', FEATURE_TIER, null]]);
}
const sunCard = (o, ctx) => finish(ctx, o.name || 'Sun', 'The Sun', [qtyRow('Distance from Earth', earthDistAu(o), (q) => fq(q, 'AU'), 'measured'), ...fromYouRow(ctx)]);

function elementRows(o, ctx) {
  const m = ctx.mover, el = m?.model === 'kepler' ? m.elements : null; if (!el) return [];
  const osc = o.position?.osc || {}, f = num(ctx), src = osc.src || "SkyBoT's state vector, two-body elements derived on the page";
  return [
    ['Osculating elements', `from SkyBoT's state at JD ${(Number.isFinite(osc.epoch_jd) ? osc.epoch_jd : m.epochJd).toFixed(1)}`, 'catalogue', src],
    ...(el.e < 1 && Number.isFinite(el.a) ? [['a', `${f(el.a)} AU`, 'catalogue', src]] : []),
    ['e', f(el.e), 'catalogue', src], ['i', `${f(el.i)}°`, 'catalogue', src], ['Ω', `${f(el.node)}°`, 'catalogue', src], ['ω', `${f(el.omega)}°`, 'catalogue', src], ['q', `${f(el.q)} AU`, 'catalogue', src],
    ...(Number.isFinite(el.period) ? [['Period', `${f(el.period)} d (${f(el.period / 365.25)} yr)`, 'catalogue', src]] : []),
  ];
}
function smallBodyCard(o, ctx) {
  const m = /^mp:(\d+)$/.exec(o.id || ''), name = o.name || 'Small body', title = m && name !== m[1] ? `${m[1]} ${name}` : name;
  const vmag = prop(o, 'vmag'), cls = prop(o, 'class'), off = offPayload(o, ctx), bad = !!(ctx.validity && !ctx.validity.ok);
  const osc = o.position?.osc || {}, stateDate = Number.isFinite(osc.epoch_jd) ? fmtDrawnDate(osc.epoch_jd - 2400000.5) : null;
  const pDate = off ? fmtDrawnDate(payloadMjdOf(o, ctx)) : null, rows = [], live = off ? placeDistAu(ctx) : null, liveTier = bad ? 'illustrative' : 'catalogue', liveSrc = "two-body propagation of SkyBoT's state vector";
  if (bad) rows.push(rangeRow(`more than 1 year from its SkyBoT state of ${stateDate || 'its reference epoch'}`, `${liveSrc}, past its one-year window`));
  if (hasDate(ctx)) rows.push(['Drawn at', fmtDrawnDate(ctx.mjd), bad ? 'illustrative' : off ? 'catalogue' : o.position?.tier || 'measured', off ? `${liveSrc}, anchored to its position at ${pDate}` : o.position?.src || null]);
  rows.push(live !== null ? ['Distance from Sun', fq({ v: live }, 'AU'), liveTier, liveSrc] : qtyRow('Distance from Sun', sunDistAu(o), (q) => fq(q, 'AU'), 'catalogue'));
  const ea = ctx.earthAu && ctx.place?.sysAu ? Math.hypot(ctx.place.sysAu[0] - ctx.earthAu[0], ctx.place.sysAu[1] - ctx.earthAu[1], ctx.place.sysAu[2] - ctx.earthAu[2]) : null;
  rows.push(!off ? qtyRow('Distance from Earth', earthDistAu(o), (q) => fq(q, 'AU'), 'catalogue') : Number.isFinite(ea) ? ['Distance from Earth', fq({ v: ea }, 'AU'), liveTier, liveSrc] : qtyRow(`Distance from Earth (at ${pDate})`, earthDistAu(o), (x) => fq(x, 'AU'), 'catalogue'),
    ...fromYouRow(ctx), pRow(off ? `Visual mag (at ${pDate})` : 'Visual mag', vmag, hasV(vmag) ? vmag.v.toFixed(1) : 'n/a'), pRow('Class', cls, cls?.v || 'n/a'), ...elementRows(o, ctx));
  return finish(ctx, title, null, rows);
}
const smallMag = (o) => (Number.isFinite(o.render?.mag) ? o.render.mag : hasV(prop(o, 'vmag')) ? prop(o, 'vmag').v : 30);
const radiusAu = (o) => { const a = toAu(o.size?.radius); return Number.isFinite(a) ? a : 4e-5; };
const sphereOf = (o, { evidence } = {}) => {
  const n = o.name, hide = EVIDENCE_HIDES_FEATURES && evidence;
  return { rgb: PLANET_RGB[n] || [0.8, 0.8, 0.8], pole: POLE[n] || null, ext: n === 'Saturn' && !evidence && !hide ? 2.4 : 1.1,
    features: hide ? { ring: 0, band: 0, atm: 0 } : { ring: +(n === 'Saturn'), band: +(n === 'Jupiter' || n === 'Saturn'), atm: +(n === 'Earth' || n === 'Venus') } };
};
const smallColor = (o) => (NEO_RE.test(prop(o, 'class')?.v || '') ? [1, 0.7, 0.5] : [0.82, 0.78, 0.7]);
const SMALL = { frames: { system: 'point', galaxy: 'marker' }, galaxyScope: 'cone', pick: { priority: 30, marker: 15 }, card: smallBodyCard, pointSize: () => 3, markerPx: () => 3, label: { key: (o) => 100 + smallMag(o), max: MAX_BODY_LABELS, group: 'small', hideOverDiscPx: null } };

const rEarth = (q) => (q.unit === 'Rjup' ? q.v * R_EARTH_PER_RJUP : q.v), mJup = (q) => (q.unit === 'Mearth' ? q.v / M_EARTH_PER_MJUP : q.v);
const radiusText = (q, f) => (rEarth(q) >= 6 ? `${f(rEarth(q) / R_EARTH_PER_RJUP)} Rj` : `${f(rEarth(q))} R⊕`);
const massText = (q, f) => (mJup(q) < 0.1 ? `${f(mJup(q) * M_EARTH_PER_MJUP)} M⊕` : `${f(mJup(q))} Mj`);
const radiusCard = (q) => { const s = q.unit === 'Rjup' ? R_EARTH_PER_RJUP : 1; return rEarth(q) >= 6 ? fq(q, 'Rj', { scale: s / R_EARTH_PER_RJUP }) : fq(q, 'R⊕', { scale: s }); };
const massCard = (q) => { const s = q.unit === 'Mearth' ? 1 / M_EARTH_PER_MJUP : 1; return mJup(q) < 0.1 ? fq(q, 'M⊕', { scale: s * M_EARTH_PER_MJUP }) : fq(q, 'Mj', { scale: s }); };
const relationOf = (q) => { const m = q && /archive-calculated from (mass|radius) \(([^)]+)\)/.exec(q.src || ''); return m ? { from: m[1], rel: m[2] } : null; };
const hasRadius = (o) => hasV(o.size?.radius);
const radiusClassRgb = (o) => { if (!hasRadius(o)) return [0.8, 0.8, 0.8]; const r = rEarth(o.size.radius); return r < 1.25 ? [0.72, 0.64, 0.58] : r < 2 ? [0.6, 0.68, 0.78] : r < 4 ? [0.55, 0.75, 0.85] : r < 6 ? [0.4, 0.6, 0.95] : [0.9, 0.78, 0.6]; };
export function planetLine(o, fmt = fmtNum) {
  const el = o.position?.elements || {}, parts = [], tiers = [], add = (txt, q) => { parts.push(txt); tiers.push(q.tier); };
  const P = el.period_d, a = el.a_au, r = o.size?.radius, m = prop(o, 'mass'), ms = prop(o, 'msini');
  if (hasV(P)) add(`${fmt(P.v)} d`, P); else if (hasV(a)) add(`${fmt(a.v)} AU`, a);
  if (hasV(r)) add(radiusText(r, fmt), r); else if (limitText(r)) add(limitText(r), r);
  if (hasV(m)) add(massText(m, fmt), m); else if (limitText(m)) add(limitText(m), m);
  else if (hasV(ms)) add(`${massText(ms, fmt)} min`, ms); else if (limitText(ms)) add(`${limitText(ms)} min`, ms);
  return { line: parts.join(' · '), tier: worstTier(tiers) };
}
function orbitMotion(o, ctx, el, f) {
  const orb = ctx.place?.orbit; if (!hasDate(ctx) || !orb) return null;
  const sg = orb.phaseSigmaDeg, bad = ctx.validity ? !ctx.validity.ok : sg != null && sg > 90, assumed = orb.phaseSource === 'assumed';
  const tj = hasV(el.t_conj_mjd) ? el.t_conj_mjd : null, tp = hasV(el.t_peri_mjd) ? el.t_peri_mjd : null, m = prop(o, 'disc_method');
  const rows = [], at = sg != null ? `, ±${sigText(sg)}° at this date` : '; the phase uncertainty at this date is not known (no period error published)';
  let text, tier, src;
  if (assumed) { const P = Number.isFinite(orb.used?.period) ? orb.used.period : null; text = `No published phase epoch: the motion runs at the measured ${P !== null ? `${f(P)}-day ` : ''}period from an assumed starting point; where it is on its orbit is illustrative`; tier = 'illustrative'; src = 'the starting phase is a hash of the record id at J2000'; }
  else if (orb.phaseSource === 'conjunction' && tj) { text = `Phase from the ${yearOfMjd(tj.v)} ${m?.v === 'Transit' ? 'transit' : 'conjunction'} time${at}`; tier = tj.tier || 'measured'; src = srcOf(tj); }
  else if (tp) { text = `Phase from the periastron time (${yearOfMjd(tp.v)})${at}`; tier = tp.tier || 'measured'; src = srcOf(tp); }
  else { text = `Phase from its published epoch${at}`; tier = 'measured'; src = null; }
  if (bad) rows.push(rangeRow(`phase uncertainty ${sg != null ? sigText(sg) : 'over 90'}° at this date`, 'phase uncertainty 360° |t − T₀| σ_P / P² past 90°'));
  rows.push(['Drawn at', fmtDrawnDate(ctx.mjd), bad || assumed || o.position?.tier === 'illustrative' ? 'illustrative' : o.position?.tier || 'measured', o.position?.src || null], ['Phase', text, bad ? 'illustrative' : tier, src]);
  return { rows, notes: ['Archive epochs are times seen from the Solar System, so the phase drawn at a date is the phase observed from here then: a transit drawn at a date is a transit seen on that date.'] };
}
function exoplanetCard(o, ctx) {
  const f = num(ctx), el = o.position?.elements || {}, place = ctx.place || null, orb = place?.orbit;
  const mass = prop(o, 'mass'), msini = prop(o, 'msini'), rad = o.size?.radius, m = prop(o, 'disc_method'), y = prop(o, 'disc_year'), fa = prop(o, 'disc_facility');
  const relLabel = (base, q) => { const r = relationOf(q); return r ? `${base} (from ${r.from}, ${r.rel})` : q?.tier === 'inferred' ? `${base} (inferred)` : base; };
  const rows = [
    ['Host star', ctx.hostName || o.host || 'n/a', 'catalogue', o.provenance?.catalogue || null],
    qtyRow('Orbital period', el.period_d, (q) => fq(q, 'd'), 'measured'), qtyRow('Semi-major axis', el.a_au, (q) => fq(q, 'AU'), 'catalogue'),
    ...eccIncRows(el, f, orb, 'assumed circular (no eccentricity in the archive)', 'assumed: 90° if it transits, else one random draw shared by the planets of this system'),
    hasV(msini) && !hasV(mass) ? qtyRow('Minimum mass (M sin i)', msini, massCard, 'measured') : qtyRow(relLabel('Mass', mass), mass, massCard, 'measured'),
    qtyRow(relLabel('Radius', rad), rad, radiusCard, 'measured'),
    pRow('Discovered', m, [m?.v, y?.v, fa?.v].filter((v) => v != null && v !== '').join(', ') || 'n/a'),
    ...(place?.sysAu ? [['From its star now', `${f(hypot3(place.sysAu))} AU`, 'illustrative', 'where it is drawn on its orbit is illustrative']] : []), ...fromYouRow(ctx),
  ];
  const mo = orbitMotion(o, ctx, el, f); if (mo) rows.unshift(...mo.rows);
  pushData(rows, o, ctx);
  const notes = [];
  if (!hasV(el.node_deg)) notes.push("Where it is drawn on its orbit is illustrative: the orbit's orientation on the sky is not known.");
  if (mo) notes.push(...mo.notes);
  else if (orb) {
    const sg = orb.phaseSigmaDeg, tj = hasV(el.t_conj_mjd) ? el.t_conj_mjd.v : null, tp = hasV(el.t_peri_mjd) ? el.t_peri_mjd.v : null;
    if (orb.phaseSource === 'assumed') notes.push('Its place along the orbit is unknown, so an assumed phase is drawn.');
    else { const what = orb.phaseSource === 'conjunction' ? `${yearOfMjd(tj)} ${m?.v === 'Transit' ? 'transit' : 'conjunction'} time` : `${yearOfMjd(tp)} periastron time`; notes.push(sg != null && sg > 90 ? `Phase from the ${what}, but it is effectively unknown at this date.` : `Phase from the ${what}${sg != null ? `, ±${f(sg)}° today` : ''}.`); }
  }
  if (prop(o, 'controversial')?.v) notes.push('The NASA Exoplanet Archive flags this planet as controversial.');
  return finish(ctx, o.name, 'Exoplanet', rows, notes);
}

const AGE_STOPS = [[0.01, [0.6, 0.75, 1]], [0.03, [0.72, 0.84, 1]], [0.3, [1, 1, 1]], [1, [1, 0.92, 0.78]], [3, [1, 0.8, 0.55]]];
export function clusterRgb(o) {
  const q = prop(o, 'age'), g = hasV(q) ? q.v : null; if (!(g > 0)) return [0.9, 0.9, 0.95];
  const x = Math.log10(g), lx = (i) => Math.log10(AGE_STOPS[i][0]);
  if (x <= lx(0)) return AGE_STOPS[0][1].slice(); if (x >= lx(AGE_STOPS.length - 1)) return AGE_STOPS[AGE_STOPS.length - 1][1].slice();
  let i = 0; while (x > lx(i + 1)) i++;
  const k = (x - lx(i)) / (lx(i + 1) - lx(i));
  return AGE_STOPS[i][1].map((v, c) => v + (AGE_STOPS[i + 1][1][c] - v) * k);
}

export const CLUSTER_CREDIT = 'Hunt & Reffert 2024, from Gaia DR3 · Credit: ESA/Gaia/DPAC', NEA_CREDIT = 'NASA Exoplanet Archive';
export const NEBULA_GAIA_CREDIT = 'Gaia: Credit: ESA/Gaia/DPAC · CC BY-NC 3.0 IGO', SHEN_CREDIT = 'Shen et al. 2025 via VizieR', EDD_TERMS = 'EDD terms';
export const NEBULA_CREDIT = 'OpenNGC (Mattia Verga), CC BY-SA 4.0', SH2_CREDIT = 'Sharpless 1959 via VizieR';
export const CF4_CREDIT = 'Cosmicflows-4 (Tully et al. 2023)', UNGC_CREDIT = 'UNGC (Karachentsev et al. 2013)', MCCONNACHIE_CREDIT = 'McConnachie 2012';
export const GAIA_CREDIT = 'Gaia DR3 · Credit: ESA/Gaia/DPAC · CC BY-NC 3.0 IGO';
const DC_CREDITS = { 'Cosmicflows-4': CF4_CREDIT, UNGC: UNGC_CREDIT, 'McConnachie 2012': MCCONNACHIE_CREDIT, curated: 'curated (Pietrzyński et al. 2019; Graczyk et al. 2020)' };
const srcs = (...qs) => qs.map((q) => (typeof q?.src === 'string' ? q.src : '')).join(' | ');
const altQuantities = (o) => (Array.isArray(o.alt_distances) ? o.alt_distances : []).filter((a) => hasV(a?.dist)).map((a) => a.dist);
const distCatalogue = (s) => (/Cosmicflows-4|CF4/i.test(s || '') ? 'Cosmicflows-4' : /UNGC/.test(s || '') ? 'UNGC' : /McConnachie/i.test(s || '') ? 'McConnachie 2012' : /Pietrzy|Graczyk/.test(s || '') ? 'curated' : null);
const hasSh2 = (o) => /^sh2:/.test(o.id || '') || (Array.isArray(o.designations) && o.designations.some((d) => /^Sh2-/i.test(d)));
const paperOf = (o) => {
  const c = o.provenance?.citation; if (typeof c === 'string' && c && !/^Curated by hand/.test(c)) return c;
  const m = prop(o, 'mass'), head = typeof m?.src === 'string' ? m.src.split(/ \(|: |, (?:Table|Sec\.)/)[0].trim() : '';
  return head && !/^placeholder/i.test(head) ? head : o.provenance?.catalogue || null;
};
export function dataRow(o, ctx = {}) {
  if (!o) return null;
  const d = o.position?.dist;
  if (o.kind === 'cluster') return ['Data', CLUSTER_CREDIT, 'catalogue', GAIA_URL];
  if (o.kind === 'exoplanet') return ['Data', NEA_CREDIT, 'catalogue', NEA_URL];
  if (o.kind === 'nebula') {
    const t = srcs(d, ...altQuantities(o)), parts = [hasSh2(o) ? `${NEBULA_CREDIT}; ${SH2_CREDIT}` : NEBULA_CREDIT];
    if (/Shen et al/.test(t)) parts.push(SHEN_CREDIT); if (/Gaia/.test(t)) parts.push(NEBULA_GAIA_CREDIT);
    return ['Data', parts.join('; '), 'catalogue', CC_BY_SA];
  }
  if (o.kind === 'galaxy') {
    if (isMilkyWay(o)) return null;
    const ungcOnly = /^ungc:/.test(o.id || ''), credits = [ungcOnly ? UNGC_CREDIT : NEBULA_CREDIT];
    for (const q of [d, ...altQuantities(o)]) { const c = DC_CREDITS[distCatalogue(q?.src)]; if (c && !credits.includes(c)) credits.push(c); }
    return ['Data', credits.join('; '), 'catalogue', ungcOnly ? 'https://cdsarc.cds.unistra.fr/viz-bin/cat/J/AJ/145/101' : CC_BY_SA];
  }
  if (o.kind === 'black_hole') {
    if (isSupermassive(o)) {
      const parts = [], dc = distCatalogue(d?.src);
      if (/^ongc:/.test(o.parent || '')) parts.push(NEBULA_CREDIT);
      if (dc === 'Cosmicflows-4') parts.push(`${CF4_CREDIT}, ${EDD_TERMS}`); else if (DC_CREDITS[dc] && dc !== 'curated') parts.push(DC_CREDITS[dc]);
      return parts.length ? ['Data', `Placed at its galaxy: ${parts.join('; ')}`, 'catalogue', CC_BY_SA] : null;
    }
    const h = ctx.hostRecord, gaia = /Gaia/.test(srcs(d, h?.position?.dist, h && prop(h, 'gaia_parallax'), h && prop(h, 'gmag'))) || /^gdr3:/.test(`${o.host || ''}${h ? h.id : ''}`) || /^Gaia DR3/.test(h?.provenance?.catalogue || '');
    const paper = paperOf(o);
    return paper || gaia ? ['Data', [paper, gaia ? GAIA_CREDIT : null].filter(Boolean).join('; '), 'catalogue', gaia ? GAIA_URL : null] : null;
  }
  return null;
}
const altRows = (o, fmt, word) => (Array.isArray(o.alt_distances) ? o.alt_distances : []).filter((a) => hasV(a?.dist)).map((a) => pRow('Other distances · not used', a.dist, `${word(a.method, a.dist.src)}: ${fmt(a.dist)} · ${a.reason || 'not used'}`, 'measured'));
const pushData = (rows, o, ctx) => { if (!rows.some((r) => r[0] === 'Data')) { const dr = dataRow(o, ctx); if (dr) rows.push(dr); } };

export const MEMBERS_SRC = 'Hunt & Reffert 2024, table 2 (J/A+A/686/A42/members)', MEMBERS_MAX_PC = 500;
function memberRows(o, ctx, rows, notes) {
  if (!o.assets?.members) { if (toPc(o.position?.dist) > MEMBERS_MAX_PC) rows.push(['Member stars', 'shown for clusters within 500 pc', 'catalogue', MEMBERS_SRC]); return; }
  const m = ctx.members, src = `${m?.src || MEMBERS_SRC}; Credit: ESA/Gaia/DPAC`;
  if (!m || m.loading) { rows.push(['Members (HR24)', 'loading…', 'catalogue', src]); return; }
  if (m.error || !Number.isFinite(m.n)) { rows.push(['Members (HR24)', 'could not be loaded', 'catalogue', src]); return; }
  rows.push(['Members (HR24)', `${fmtNum(m.n, 7)} · ${fmtNum(m.nP50, 7)} with probability ≥ 0.5`, 'catalogue', src]);
  if (Number.isFinite(m.highlighted)) rows.push(['In this view', `${fmtNum(m.highlighted, 7)} highlighted`, 'catalogue', 'members matched to the stars drawn in this view']);
  notes.push('Members outside the star layer (beyond the cone, or fainter than its limit) are not drawn.');
}
function clusterCard(o, ctx) {
  const d = o.position?.dist, ty = prop(o, 'type'), qu = prop(o, 'quality'), cls = prop(o, 'class') || prop(o, 'bound'), mass = prop(o, 'mass'), notes = [];
  const rows = [
    qtyRow('Distance (cluster parallax)', d, (q) => fq(q, 'pc'), 'measured'), qtyRow('Members', prop(o, 'n_members'), (q) => (Number.isInteger(q?.v) ? q.v.toLocaleString('en-US') : fq(q)), 'catalogue'),
    qtyRow('Radius (r50)', o.size?.radius, (q) => fq(unitScaled(q, 'pc') || q, 'pc'), 'catalogue'), qtyRow('Age', prop(o, 'age'), (q) => (q.v < 0.1 ? fq(q, 'Myr', { scale: 1000 }) : fq(q, 'Gyr')), 'inferred'),
    qtyRow('Extinction (A_V)', prop(o, 'extinction'), (q) => fq(q, 'mag'), 'inferred'),
    ...(ty ? [pRow('Type', ty)] : []), ...(qu ? [pRow('Quality', qu)] : []), ...(cls ? [pRow('Class', cls, typeof cls.v === 'boolean' ? (cls.v ? 'bound cluster' : 'moving group') : String(cls.v))] : []),
    ...(hasV(mass) ? [pRow('Mass', mass, fq(mass, mass.unit === 'Msun' || !mass.unit ? 'M☉' : mass.unit), 'inferred')] : []), ...fromYouRow(ctx),
  ];
  memberRows(o, ctx, rows, notes); pushData(rows, o, ctx);
  if (d?.tier === 'inferred' || o.evidence === 'derived') notes.push('The distance is prior-dominated (parallax S/N < 5), so the cluster is drawn as a hollow marker.');
  if (qu?.v === 'candidate') notes.push("Candidate: it does not pass the catalogue's reliability cut and may not be a real cluster.");
  return finish(ctx, o.name, 'Star cluster', rows, notes);
}

export const nebulaLook = (o) => { const t = String(prop(o, 'type')?.v || '').toLowerCase(); return /planetary/.test(t) ? 'planetary' : /reflection/.test(t) ? 'reflection' : /supernova|remnant/.test(t) ? 'snr' : /dark/.test(t) ? 'dark' : 'emission'; };
const NEBULA_RGB = { emission: [1, 0.45, 0.55], reflection: [0.55, 0.7, 1], planetary: [0.4, 0.9, 0.85], snr: [1, 0.7, 0.35], dark: [0.6, 0.55, 0.5] };
export const nebulaSemiMajorPc = (o) => { const d = o.position?.dist ? pcExact(o.position.dist) : null, m = arcminOf(o.size?.angular?.major); return d > 0 && m > 0 ? d * Math.tan((m * Math.PI / 180 / 60) / 2) : null; };
const CATALOGUE_NAME = /^(M|NGC|IC|Sh2|PN G|LBN|LDN|C|Cr|Mel)\s*-?\s*\d/i;
const nebulaLabelKey = (o) => (CATALOGUE_NAME.test(o.name || '') ? 1000 : 0) - (arcminOf(o.size?.angular?.major) || 0);
const nebulaMethodWord = (m, src) => (m === 'bailer-jones' ? 'Gaia DR3 parallaxes of its exciting stars' : m === 'parallax' && /maser/i.test(src || '') ? 'VLBI maser parallax' : methodWord(m));

function nebulaCard(o, ctx) {
  const f = num(ctx), p = o.position || {}, d = p.dist, dirOnly = !d, ang = o.size?.angular || {}, ty = prop(o, 'type'), notes = [];
  const r = !dirOnly && unitScaled(o.size?.radius, 'pc'), vm = prop(o, 'vmag'), bm = prop(o, 'bmag'), sh = ['sh2_form', 'sh2_struct', 'sh2_bright'].map((k) => prop(o, k)).filter((q) => q?.v != null && q.v !== ''), cs = prop(o, 'central_star');
  const rows = [
    pRow('Type', ty, ty?.v || 'Nebula'), dirOnly ? DIR_ONLY_ROW : qtyRow(p.method ? `Distance (${nebulaMethodWord(p.method, d.src)})` : 'Distance', unitScaled(d, 'pc') || d, (q) => fq(q, 'pc'), 'measured'),
    ...altRows(o, (q) => fq(unitScaled(q, 'pc') || q, 'pc'), nebulaMethodWord), angSizeRow(ang, f),
    ...(r ? [pRow('Radius (from angular size and distance)', r, fq(r, 'pc'), 'inferred')] : []),
    ...(hasV(vm) || hasV(bm) ? [pRow('Magnitude', hasV(vm) ? vm : bm, [hasV(vm) ? `V ${fq(vm)}` : '', hasV(bm) ? `B ${fq(bm)}` : ''].filter(Boolean).join(' · '))] : []),
    ...(sh.length ? [pRow('Sharpless morphology', sh[0], sh.map((q) => q.v).join(', '))] : []), ...(cs?.v ? [pRow('Central star', cs, String(cs.v))] : []),
    ...(dirOnly ? [] : fromYouRow(ctx)), ['Look', 'illustrative, generated from its type and size', 'illustrative', 'colour, noise and the depth of the glow are drawn by the renderer, not catalogued'],
  ];
  pushData(rows, o, ctx);
  if (dirOnly) notes.push(DIR_ONLY_NOTE);
  else {
    const src = String(d.src || ''), derived = o.evidence === 'derived' || d.tier === 'inferred', shen = /Shen et al/.test(src);
    if (shen && /maser/i.test(src)) notes.push('Distance from the VLBI parallax of a maser in the region (Shen et al. 2025).');
    else if (shen && derived) notes.push('Distance of its one exciting star from its Gaia DR3 parallax (Shen et al. 2025): the parallax is measured, but tying the region to a single star is an inference, so the placement is derived.');
    else if (shen) notes.push('Distance of its exciting stars from their Gaia DR3 parallaxes (Shen et al. 2025).');
    else if (derived) notes.push('Distance from the stars of its star-forming complex (Russeil 2003): a photometric estimate, so the marker is hollow and the outline dashed.');
  }
  if (hasV(ang.major) && !hasV(ang.pa)) notes.push(NO_PA_NOTE);
  pushImage(rows, notes, o, ctx);
  return finish(ctx, o.name, ty?.v || 'Nebula', rows, notes);
}

const knownHost = (h) => (typeof h === 'string' && h && h !== 'cache' ? h : null);
export const HIPS_HOST_NAMES = { 'irsa.ipac.caltech.edu': 'IRSA', 'skies.esac.esa.int': 'ESA', 'stpubdata.s3.us-east-1.amazonaws.com': 'MAST', 'casda.csiro.au': 'CASDA', 'alasky.cds.unistra.fr': 'CDS', 'alaskybis.cds.unistra.fr': 'CDS' };
export const hipsHostName = (h) => { const k = knownHost(h); return k ? HIPS_HOST_NAMES[k.replace(/^https?:\/\//, '').split('/')[0].toLowerCase()] || k : null; };
const viaText = (h) => (knownHost(h) ? `via ${hipsHostName(h)}` : 'via the Space Maps tile cache');
const pxText = (a) => (a >= 100 ? String(Math.round(a)) : a < 10 ? a.toFixed(1) : String(Number(a.toPrecision(2))));
export const IMAGE_FOREGROUND_NOTE = 'Contains foreground Milky Way stars; the brightest are removed.', IMAGE_HIPS_DATE = '2019-05-07';
export function imageRows(info) {
  if (!Number.isFinite(info?.order)) return null;
  const px = Number.isFinite(info.pxArcsec) ? `, ${pxText(info.pxArcsec)}″/px` : '', fetched = typeof info.fetched === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(info.fetched) ? `tiles fetched ${info.fetched}` : 'tile fetch date not recorded';
  return { note: IMAGE_FOREGROUND_NOTE, rows: [
    ['Image', `DSS2 colour (B, R plates), order ${info.order}${px}, ${viaText(info.host)}`, 'measured', 'light recorded on the survey plates; HiPS colour by CDS'],
    ['Image placement', 'a flat picture on a plane through the object facing the Sun: exact from the Sun, depth not measured', 'illustrative', 'drawn by the renderer, not catalogued'],
    ['Image date', `DSS plates (copyright 1976–2004, MAST); HiPS ${IMAGE_HIPS_DATE}; ${fetched}`, 'catalogue', "archive.stsci.edu/dss/copyright.html; the HiPS properties file; the tile proxy's X-Hips-Fetched"],
  ] };
}
function pushImage(rows, notes, o, ctx) {
  const i = ctx?.image, r = i && Number.isFinite(i.order) && !(i.alpha <= 0) ? imageRows(i) : null; if (!r) return;
  const at = rows.findIndex((x) => x[0] === 'Data'); rows.splice(at < 0 ? rows.length : at, 0, ...r.rows); notes.push(r.note);
}
export function mostFrequentHost(infos) {
  const n = new Map(); let best = null, bn = 0;
  for (const i of Array.isArray(infos) ? infos : []) { const h = knownHost(i?.host); if (h) n.set(h, (n.get(h) || 0) + 1); }
  for (const [h, c] of n) if (c > bn) { best = h; bn = c; }
  return best;
}
export function imageCreditItem(infos) {
  const list = (Array.isArray(infos) ? infos : []).filter((i) => Number.isFinite(i?.order)); if (!list.length) return null;
  return { dataset: 'dss2-color', text: `Images: Digitized Sky Survey – STScI/NASA, colored & HEALPixed by CDS (HiPS ${IMAGE_HIPS_DATE}, ${viaText(mostFrequentHost(list))}) · CC BY-NC-SA 4.0 · HiPS ODbL`,
    credit: 'Digitized Sky Survey – STScI/NASA, colored & HEALPixed by CDS', licenceName: 'CC BY-NC-SA 4.0', licence: CC_BY_NC_SA, links: [{ text: 'CC BY-NC-SA 4.0', href: CC_BY_NC_SA }, { text: 'HiPS ODbL', href: ODBL }] };
}

export const isMilkyWay = (o) => o.render?.style === 'milky_way', isSupermassive = (o) => o.props?.type?.v === 'supermassive';
export const gaiaDataRow = () => ['Data', GAIA_CREDIT, 'catalogue', GAIA_URL];
export const starEpochRow = (epoch = 2016, catalogue = 'Gaia DR3') => ['Position epoch', `${Number.isInteger(Math.round(epoch * 1e6) / 1e5) ? Number(epoch).toFixed(1) : Number(epoch).toFixed(2)} (${catalogue})`, 'catalogue', /Hipparcos|XHIP/.test(catalogue) ? 'https://cdsarc.cds.unistra.fr/viz-bin/cat/V/137D' : GAIA_URL];

const dateOnly = (y) => (Number.isFinite(y) ? fmtDrawnDate(2451545 + (y - 2000) * 365.25 - 2400000.5).split(' ').slice(0, 3).join(' ') : null);
export function starMotionRow(meta, { clockYear = null, epoch = null } = {}) {
  if (!meta) return null;
  const pm = meta.pm, src = (e) => `catalogue proper motion${e == null ? '' : ` propagated in a straight line from epoch ${Number(e).toFixed(Number.isInteger(e * 10) ? 1 : 2)}`}`;
  if (meta.kind === 'obj') return ['Motion', 'not applied: the record has no proper motion', 'catalogue', 'the object record carries no pmra/pmdec'];
  if (!pm || !Number.isFinite(pm.pmra) || !Number.isFinite(pm.pmdec)) return ['Motion', 'motion not available', 'catalogue', 'the star payload has no motion columns'];
  const d = dateOnly(clockYear), at = d ? ` (drawn at ${d})` : '';
  return Number.isFinite(pm.rv) ? ['Motion', `proper motion and radial velocity applied${at}`, 'catalogue', src(epoch)]
    : ['Motion', `proper motion applied; no radial velocity measured (taken as 0)${at}`, 'inferred', `${src(epoch)}; radial velocity taken as 0 where none is measured`];
}

const fmtEra = (y) => (y <= 0 ? `${(1 - y).toLocaleString('en-US')} BCE` : `${y.toLocaleString('en-US')} CE`);
const fmtYearBce = (v) => fmtEra(Math.trunc(Math.abs(v) >= 1e5 ? 2000 + (v - 2451545) / 365.25 : v));
const fmtBoundaryYear = (v, end) => (Math.abs(v) < 1e5 ? fmtYearBce(v) : fmtEra(calendarFromJd(end ? v - 1 : v).year));
const fmtYearSpan = (a, b) => { const x = fmtYearBce(a), y = fmtYearBce(b), ex = x.split(' ').pop(); return ex === y.split(' ').pop() ? `${x.slice(0, -ex.length - 1)}–${y}` : `${x}–${y}`; };
const degText = (v) => (v >= 0.1 ? String(Number(v.toFixed(2))) : fmtNum(v, 2));
const widthsText = (n) => { const t = n < 5 ? String(Number(n.toFixed(1))) : String(Math.round(n)); return `${t} Moon ${t === '1' ? 'width' : 'widths'}`; };
const EPHEM_NAME = (b, c) => (b === 'Moon' ? 'ERFA moon98 in the browser (ephem.js)' : b === 'Earth' || (b === 'Sun' && c === 'apparent') ? 'ERFA plan94 (Earth–Moon barycentre) and moon98 in the browser (ephem.js)' : 'ERFA plan94 in the browser (ephem.js)');

export function ephemerisRows({ body, jd, validity, convention = 'geometric', moonDiameterDeg = null } = {}) {
  const v = validity || {}, rows = [], notes = [], apparent = convention === 'apparent', compared = v.source || 'JPL DE441';
  if (validity && !v.ok) {
    const side = Number.isFinite(jd) && Number.isFinite(v.hi) && jd > v.hi ? `after ${fmtBoundaryYear(v.hi, true)}` : Number.isFinite(v.lo) ? `before ${fmtBoundaryYear(v.lo, false)}` : null;
    rows.push(rangeRow(side ? `no comparison with JPL DE441 ${side}` : 'no comparison with JPL DE441', compared));
  }
  rows.push(['Ephemeris', EPHEM_NAME(body, convention), 'catalogue', 'ephem.js (ERFA plan94 and moon98)']);
  if (validity && v.ok) {
    const useDeg = apparent ? Number.isFinite(v.errDeg) : !Number.isFinite(v.errKm), err = useDeg ? v.errDeg : v.errKm;
    if (Number.isFinite(err)) {
      let amount = useDeg ? `${degText(err)}°` : `${fmtNum(err, 3)} km`;
      if (useDeg && body === 'Moon' && err > 0.5 && moonDiameterDeg > 0) amount += ` (about ${widthsText(err / moonDiameterDeg)})`;
      const span = Array.isArray(v.bin) && v.bin.every(Number.isFinite) ? ` for dates in ${fmtYearSpan(v.bin[0], v.bin[1])}` : '';
      rows.push(['Accuracy', `Within ${amount} of JPL DE441${span}${v.checked ? ` (measured ${v.checked})` : ''}`, 'measured', compared]);
      if (span) notes.push('The figure is the largest difference found at any date measured in that span; most dates are closer.');
    }
  }
  rows.push(['Convention', apparent ? 'Seen with light time (where it appears)' : 'Geometric position (where it is)', 'catalogue', apparent ? 'ephem.js: the light-time delay is applied' : 'ephem.js: the position at the drawn instant']);
  return { rows, notes };
}
export const REWIND_DROP_ROWS = ['From you', 'Look'];
export const rewindCardRows = (card) => (card ? { ...card, rows: (card.rows || []).filter((r) => !REWIND_DROP_ROWS.includes(r[0])) } : card);

export const SHARED_CREDITS = {
  openngc: { dataset: 'openngc', text: 'OpenNGC (Mattia Verga), CC BY-SA 4.0', credit: 'OpenNGC (Mattia Verga)', licenceName: 'CC BY-SA 4.0', licence: CC_BY_SA },
  cf4: { dataset: 'cf4', text: 'Cosmicflows-4 (Tully et al. 2023), Extragalactic Distance Database, EDD terms', credit: 'Cosmicflows-4 (Tully et al. 2023), Extragalactic Distance Database', licenceName: null, licence: null },
  gaia: { dataset: 'gaia-dr3', text: 'Gaia: Credit: ESA/Gaia/DPAC · CC BY-NC 3.0 IGO', credit: 'Credit: ESA/Gaia/DPAC', licenceName: 'CC BY-NC 3.0 IGO', licence: CC_BY_NC_IGO },
};
export const SHARED_CREDIT_ORDER = ['openngc', 'cf4', 'gaia'];
export const CREDIT_PARTS = {
  'bh-curated': { own: '', shared: ['gaia'] }, galaxies: { own: '', shared: ['openngc', 'cf4'] }, 'smbh-curated': { own: '', shared: ['openngc', 'cf4'] },
  'hr23-clusters': { own: 'Hunt & Reffert 2024, from Gaia DR3', licenceName: 'VizieR terms', licence: 'https://cds.unistra.fr/vizier-org/licences_vizier.html', shared: ['gaia'] },
  'nea-exoplanets': { own: 'NASA Exoplanet Archive, with Gaia DR3 values', shared: ['gaia'] },
  nebulae: { own: 'PN distances: Chornay & Walton 2021 (Gaia EDR3); HII-region distances: Shen et al. 2025 (Gaia DR3)', shared: ['openngc', 'gaia'] },
};
export const STAR_CREDIT_TEXT = `Stars: ${GAIA_CREDIT}`, XHIP_CREDIT = 'Stars: XHIP (Anderson & Francis 2012), VizieR V/137D', XHIP_RECORD = { provenance: { dataset: 'xhip' } };
export const starCreditItem = (hasGaia) => (hasGaia ? { dataset: 'gaia-dr3', text: STAR_CREDIT_TEXT, ownText: 'Stars: Gaia DR3', shared: ['gaia'], credit: 'Credit: ESA/Gaia/DPAC', licenceName: 'CC BY-NC 3.0 IGO', licence: CC_BY_NC_IGO } : null);

export function creditItems(sources, counts = null, extra = [], sharedExtra = []) {
  const out = [], seen = new Set(), shared = new Set(Array.isArray(sharedExtra) ? sharedExtra : []), tail = [];
  const add = (it) => { if (it?.text && !seen.has(it.text)) { seen.add(it.text); out.push(it); } };
  for (const row of Array.isArray(sources) ? sources : []) {
    const pv = row?.provenance;
    if (!pv || typeof pv.credit !== 'string' || !pv.credit.trim() || (row.status && row.status !== 'ok')) continue;
    const ds = pv.dataset || String(row.id || '').replace(/^static:/, ''); if (!((counts ? counts[ds] : row.count) > 0)) continue;
    const part = Object.hasOwn(CREDIT_PARTS, ds) ? CREDIT_PARTS[ds] : null;
    if (part) { part.shared.forEach((k) => shared.add(k)); if (part.own) add({ dataset: ds, text: part.licenceName ? `${part.own} · ${part.licenceName}` : part.own, credit: part.own, licenceName: part.licenceName || null, licence: part.licence || null }); continue; }
    const credit = pv.credit.trim(), name = typeof pv.licence_name === 'string' ? pv.licence_name.trim() : '';
    add({ dataset: ds, text: name ? `${credit} · ${name}` : credit, credit, licenceName: name || null, licence: pv.licence || null });
  }
  for (const it of Array.isArray(extra) ? extra : [extra]) {
    if (!it?.text) continue;
    if (Array.isArray(it.shared)) { it.shared.forEach((k) => shared.add(k)); add(it.ownText ? { ...it, text: it.ownText, credit: it.ownText, licenceName: null, licence: null } : it); } else tail.push(it);
  }
  for (const k of SHARED_CREDIT_ORDER) if (shared.has(k)) add({ ...SHARED_CREDITS[k] });
  tail.forEach(add); return out;
}
export const creditsLine = (s, c = null, e = []) => creditItems(s, c, e).map((i) => i.text).join(' | ');
export const creditsText = (items) => items.map((i) => i.text).join(' | ');
export function creditsFor(records, { manifests = null, counts = null, extra = [], gaiaFromData = false, shared = [] } = {}) {
  const recs = Array.isArray(records) ? records.filter(Boolean) : [];
  let n = counts; if (!n) { n = {}; for (const r of recs) { const ds = r.provenance?.dataset; if (ds) n[ds] = (n[ds] || 0) + 1; } }
  const own = Array.isArray(manifests) ? manifests : Object.entries(manifests || {}).map(([ds, m]) => ({ id: ds, status: 'ok', provenance: { dataset: ds, credit: m.credit, licence_name: m.licence_name, licence: m.licence } }));
  const sh = [...shared];
  if (gaiaFromData && recs.some((r) => { const d = dataRow(r); return d && /Credit: ESA\/Gaia\/DPAC/.test(d[1]); })) sh.push('gaia');
  return creditItems([...own, { id: 'xhip', status: 'ok', provenance: { dataset: 'xhip', credit: XHIP_CREDIT, licence_name: null } }], n, extra, sh);
}

export const METHOD_WORDS = {
  maser: 'water-maser disc', cepheid: 'Cepheid variables', trgb: 'tip of the red-giant branch', sbf: 'surface-brightness fluctuations',
  'horizontal-branch': 'horizontal-branch stars', 'rr-lyrae': 'RR Lyrae stars', cmd: 'colour–magnitude fitting', 'eclipsing-binary': 'eclipsing binaries',
  'resolved-stars': 'resolved stars', 'sn-ia': 'type Ia supernova', 'sn-ii': 'type II supernova', supernova: 'supernova (type not given)', 'tully-fisher': 'Tully–Fisher relation',
  'fundamental-plane': 'fundamental plane', 'brightest-stars': 'brightest stars', pnlf: 'planetary-nebula luminosity function', 'group-member': 'group membership', redshift: 'Hubble flow',
};
export const methodWord = (m) => METHOD_WORDS[m] || m;
const DERIVED_METHODS = ['redshift', 'tully-fisher', 'fundamental-plane', 'sn-ia', 'sn-ii', 'supernova', 'brightest-stars', 'pnlf', 'group-member'];

export function galaxyLook(o) {
  const ty = String(prop(o, 'type')?.v || ''), hub0 = String(prop(o, 'hubble')?.v || '').trim(), none = { hubble: hub0 || null, bulge: 0, disc: 'none', arms: 0, pitchDeg: 0, bar: false, blobs: 0 };
  if (isMilkyWay(o)) return { ...none, look: 'milky_way', hubble: null, bulge: 0.3, disc: 'exponential', arms: 2, pitchDeg: 15, bar: true, colour: 'warm_blue' };
  if (/pair/i.test(ty)) return { ...none, look: 'group', blobs: 2, colour: 'white' };
  if (/triplet|group/i.test(ty)) return { ...none, look: 'group', blobs: 3, colour: 'white' };
  let t = hub0; const tt = /^T\s*=\s*(-?\d+)/.exec(t);
  if (tt) { const n = Number(tt[1]); t = n <= -4 ? 'E' : n <= 0 ? 'S0' : n >= 9 ? 'Im' : ['', 'Sa', 'Sab', 'Sb', 'Sbc', 'Sc', 'Scd', 'Sd', 'Sd'][n]; }
  if (/^E/.test(t)) return { ...none, look: 'elliptical', bulge: 1, colour: 'warm' };
  if (/^(SA0|SB0|S0)/.test(t)) return { ...none, look: 'lenticular', bulge: 0.6, disc: 'smooth', colour: 'warm' };
  const irr = { ...none, look: 'irregular', disc: 'clumpy', colour: 'blue' }, m = t && !/^(I|Irr|Sm)/.test(t) ? /^S(AB|A|B)?([abcdm]{0,2})/.exec(t) : null;
  if (!m) return irr;
  const LET = { a: [0.45, 10], b: [0.3, 15], c: [0.15, 20], d: [0.05, 25], m: [0, 25] }, ls = m[2] ? m[2].split('') : ['b'];
  if (ls.length === 1 && ls[0] === 'm') return irr;
  const bulge = ls.reduce((s, c) => s + LET[c][0], 0) / ls.length, pitchDeg = ls.reduce((s, c) => s + LET[c][1], 0) / ls.length, bar = m[1] === 'B';
  return { ...none, look: bar ? 'barred_spiral' : 'spiral', bulge, disc: 'exponential', arms: 2, pitchDeg, bar, colour: 'warm_blue' };
}
const GALAXY_RGB = { elliptical: [1, 0.85, 0.65], lenticular: [1, 0.88, 0.7], spiral: [0.8, 0.86, 1], barred_spiral: [0.8, 0.86, 1], irregular: [0.7, 0.82, 1], group: [1, 1, 1], milky_way: [0.9, 0.92, 1] };
export const galaxySemiMajorPc = (o) => { const r = o.size?.radius ? pcExact(o.size.radius) : null; return r > 0 ? r : nebulaSemiMajorPc(o); };
const GALAXY_CATALOGUE_NAME = /^(M|NGC|IC|UGC|UGCA|PGC|ESO|MCG|CGCG|Mrk|IRAS|2MASX?|ungc)\s*-?\s*\d/i;
const galaxyLabelKey = (o) => (isMilkyWay(o) ? -1 : (GALAXY_CATALOGUE_NAME.test(o.name || '') ? 1000 : 0) + (Number.isFinite(o.render?.mag) ? o.render.mag : 30));
const rescaleFactor = (dist, mass, mpub, dpub) => { const d = pcExact(dist), dp = hasV(dpub) ? pcExact(unitScaled(dpub, 'pc') || dpub) : null; return d > 0 && dp > 0 ? d / dp : hasV(mass) && hasV(mpub) && mpub.v > 0 ? mass.v / mpub.v : null; };
const kpcOrMpc = (q) => { const pq = unitScaled(q, 'pc'); return !pq ? 'n/a' : pq.v < 1e6 ? fq(pq, 'kpc', { scale: 1e-3 }) : fq(pq, 'Mpc', { scale: 1e-6 }); };
export function groupNote(src) {
  const t = String(src || ''), gr = /group\s+(?:1PGC\s+)?(\d+)/i.exec(t), own = /whose average is more precise than its own ([^\s,;.]+) distance/.exec(t);
  const cl = /(?:^|\bof )the (.+?) cluster/.exec(t) || /([A-Z][a-z]+) cluster/.exec(t), n = /(\d[\d,]*) galaxies/.exec(t), group = `Cosmicflows-4 group ${gr ? gr[1] : ''}`.trim();
  if (!cl && /its group/.test(t) && own) return `Placed at the distance of its group (${group}${n ? `, ${n[1]} galaxies` : ''}), whose average is more precise than its own ${own[1]} distance.`;
  const where = `${cl ? `the ${cl[1]} cluster` : 'its galaxy cluster'}${gr ? ` (Cosmicflows-4 group ${gr[1]})` : ''}`;
  return own ? `Placed at the distance of ${where}, whose average is more precise than its own ${own[1]} distance.` : `Placed at the distance of ${where}, because its velocity mostly reflects its motion inside the cluster.`;
}
function childRows(ctx) {
  const kids = Array.isArray(ctx.children) ? ctx.children.filter((k) => k?.kind === 'black_hole') : []; if (!kids.length) return [];
  const tiers = [], lines = kids.map((k) => { const m = prop(k, 'mass'); if (m) tiers.push(m.tier); return [k.name, hasV(m) ? fq(m, 'M☉') : ''].filter(Boolean).join(' · '); });
  return [[`Black holes · ${kids.length}`, lines.join('; '), worstTier(tiers), null]];
}
function galaxyCard(o, ctx) {
  if (isMilkyWay(o)) return milkyWayCard(o, ctx);
  const f = num(ctx), p = o.position || {}, d = p.dist, dirOnly = !d, ang = o.size?.angular || {}, ty = prop(o, 'type'), hub = prop(o, 'hubble'), dc = d ? distCatalogue(d.src) : null, notes = [];
  const vh = prop(o, 'v_helio'), z = prop(o, 'redshift'), vc = prop(o, 'v_cmb'), rad = !dirOnly && unitScaled(o.size?.radius, 'pc'), grp = prop(o, 'group_radius'), mb = prop(o, 'mag_b'), sb = prop(o, 'surface_brightness');
  const rows = [
    pRow('Type', ty, ty?.v || 'Galaxy'), ...(hub?.v ? [pRow('Morphology', hub, String(hub.v))] : []),
    dirOnly ? DIR_ONLY_ROW : qtyRow(`Distance (${[p.method ? methodWord(p.method) : null, dc].filter(Boolean).join(', ') || 'catalogue'})`, d, kpcOrMpc, 'measured'), ...altRows(o, kpcOrMpc, methodWord),
    ...(hasV(vh) ? [pRow('Velocity', vh, `${fq(vh, 'km/s')} (heliocentric)${hasV(z) ? ` · z ${fmtNum(z.v, 3)}` : ''}`)] : []), ...(hasV(vc) ? [pRow('Velocity (CMB frame)', vc, fq(vc, 'km/s'), 'inferred')] : []),
    angSizeRow(ang, f), ...(rad ? [pRow('Diameter (from angular size and distance)', rad, fq(rad, 'kpc', { scale: 2e-3 }), 'inferred')] : []),
    ...(hasV(grp) ? [pRow('Group radius', grp, fq(grp, 'Mpc'), 'inferred')] : []), ...(hasV(mb) ? [pRow('B magnitude', mb, fq(mb, 'mag'))] : []), ...(hasV(sb) ? [pRow('Surface brightness', sb, fq(sb, 'mag/arcsec²'))] : []),
    ...childRows(ctx), ...(dirOnly ? [] : fromYouRow(ctx)), ['Look', 'illustrative, generated from its type and brightness', 'illustrative', 'colour, arms, bar and the tilt towards you are drawn by the renderer, not catalogued'],
  ];
  pushData(rows, o, ctx);
  const m = p.method;
  if (dirOnly) notes.push(DIR_ONLY_NOTE);
  else if (m === 'redshift') notes.push("From its velocity with H0 = 74.6 km/s/Mpc (Cosmicflows-4 scale) and a 300 km/s allowance for its own motion; Planck's 67.4 would place it about 11 % farther.");
  else if (m === 'group-member') notes.push(groupNote(d?.src));
  else if (DERIVED_METHODS.includes(m)) notes.push(`A derived distance (${methodWord(m)}), so its marker is hollow and its outline dashed.`);
  if (d && dc === 'UNGC' && !Number.isFinite(d.lo)) notes.push('UNGC gives no uncertainty for this distance and rounds it to 0.01 Mpc, so none is shown.');
  if (hasV(grp)) notes.push("Drawn depth within its group is illustrative; the distance above is its group's.");
  if (hasV(ang.major) && !hasV(ang.pa)) notes.push(NO_PA_NOTE);
  pushImage(rows, notes, o, ctx);
  return finish(ctx, o.name, ty?.v || 'Galaxy', rows, notes);
}
function milkyWayCard(o, ctx) {
  const d = o.position?.dist, P = (k) => prop(o, k), ra = P('ngp_ra'), dec = P('ngp_dec'), node = P('l_node'), kpc = (q) => fq(q, 'kpc', { scale: 1e-3 }), pcs = (q) => fq(q, 'pc');
  const rows = [
    qtyRow('Distance to the centre (R0)', d, kpcOrMpc, 'measured'),
    ...(hasV(ra) && hasV(dec) ? [pRow('Plane (IAU convention)', ra, `north pole at RA ${fmtNum(ra.v, 8)}°, Dec ${dec.v >= 0 ? '+' : '−'}${fmtNum(Math.abs(dec.v), 8)}°${hasV(node) ? `; node at l = ${fmtNum(node.v, 7)}°` : ''}`)] : []),
    ...[["Sun's height above the midplane", 'sun_height', pcs], ['Thin disc scale length', 'thin_disc_scale_length', kpc], ['Thin disc scale height', 'thin_disc_scale_height', pcs], ['Thick disc scale length', 'thick_disc_scale_length', kpc], ['Thick disc scale height', 'thick_disc_scale_height', pcs], ['Bar half-length', 'bar_half_length', kpc], ['Bar angle (from the Sun–centre line)', 'bar_angle', (q) => fq(q, '°')], ['Stellar mass', 'stellar_mass', (q) => fq(q, 'M☉')]].flatMap(([l, k, f]) => { const q = P(k); return hasV(q) ? [qtyRow(l, q, f, 'measured')] : []; }),
    ...childRows(ctx), ...fromYouRow(ctx), ['Look', 'illustrative: a generic barred spiral drawn to the measured sizes', 'illustrative', 'the arms, the colours and the brightness are drawn by the renderer, not catalogued'],
    ['Data', 'GRAVITY Collaboration 2022 (centre); Bland-Hawthorn & Gerhard 2016 (sizes); ESA 1997, Hipparcos (plane)', 'catalogue', srcOf(d)],
  ];
  return finish(ctx, o.name, 'our Galaxy', rows, ["The distance to the centre is the same value Sgr A*'s card shows.", 'The drawn plane is the IAU definition of Galactic coordinates; it passes about 7 pc below the Sun, beside the measured height above.', 'The disc is drawn out to 6 scale lengths; there is no evidence for an edge.']);
}

export const isAccreting = (o) => { const s = String(prop(o, 'state')?.v || ''); return /accret/i.test(s) && !/dormant|no accretion/i.test(s); };
const isHostedBh = (o) => !!o.host, sci = (x) => (!Number.isFinite(x) ? 'n/a' : Math.abs(x) >= 0.1 && Math.abs(x) < 1000 ? String(Number(x.toPrecision(2))) : x.toExponential(0).replace('e+', 'e'));
export const enlargementNote = ({ factor, truePx, thetaETruePx }) => (Number.isFinite(thetaETruePx)
  ? `Drawn enlarged ×${sci(factor)}: its shadow would be ${sci(truePx)} px and its Einstein ring ${sci(thetaETruePx)} px from here; the bending is drawn as seen from ${sci(factor)} times closer.`
  : `Drawn enlarged ×${sci(factor)}: its shadow would be ${sci(truePx)} px from here.`);
export function lensingRow(l) {
  if (!l || l.mode !== 'real' || !Number.isFinite(l.thetaEPx) || !Number.isFinite(l.thetaE)) return null;
  const f = (x) => (x >= 100 ? String(Math.round(x)) : String(Number(x.toPrecision(2))));
  return ['Lensing', `Einstein radius ${f(l.thetaEPx)} px (${f(l.thetaE * 180 / Math.PI)}°) for sources far behind; bending drawn from the mass (GR, weak field to third order)`, 'inferred', 'catalogue mass and general relativity; the bending is shown in the Evidence view'];
}
export const markerOnlyNote = ({ truePx, parentName }) => `Too small to draw against ${parentName || 'its galaxy'} from here: shown as a marker; its shadow would be ${sci(truePx)} px.`;

function blackHoleCard(o, ctx) {
  const f = num(ctx), place = ctx.place || null, p = o.position || {}, el = p.elements || {}, hosted = isHostedBh(o), smbh = isSupermassive(o);
  const ty = prop(o, 'type'), st = prop(o, 'state'), mass = prop(o, 'mass'), r = o.size?.radius, mpub = prop(o, 'mass_published'), dpub = prop(o, 'dist_published'), ring = prop(o, 'ring_diameter');
  const factor = smbh && hasV(mpub) && hasV(mass) ? rescaleFactor(p.dist, mass, mpub, dpub) : null, rescaled = factor != null && Math.abs(factor - 1) > 1e-9;
  const rows = [pRow('Type', ty, ty?.v || 'black hole'), ...(st ? [pRow('State', st, String(st.v))] : []), ...(smbh && o.parent && ctx.parentName ? [['Galaxy', String(ctx.parentName), 'catalogue', `its parent record, ${o.parent}`]] : []),
    qtyRow(rescaled ? `Mass (rescaled ×${Number(factor.toPrecision(5))})` : 'Mass', mass, (q) => fq(q, 'M☉'), 'measured'),
    ...(smbh && hasV(mpub) ? [qtyRow('Published mass · not used', mpub, (q) => fq(q, 'M☉'), 'measured')] : []), ...(smbh && hasV(dpub) ? [qtyRow('Published distance · not used', dpub, (q) => fq(q, dpub.unit || 'pc'), 'measured')] : [])];
  if (smbh && p.dist?.unit && p.dist.unit !== 'pc') rows.push(qtyRow(`Distance (its galaxy's${p.method ? ', ' + methodWord(p.method) : ''})`, p.dist, kpcOrMpc, 'measured'));
  else if (!hosted) rows.push(qtyRow(p.method ? `Distance (${p.method})` : 'Distance', unitScaled(p.dist, 'pc') || p.dist, (q) => fq(q, 'pc'), 'measured'));
  else { const hq = unitScaled(ctx.hostRecord?.position?.dist, 'pc'), pcs = place?.galPc ? hypot3(place.galPc) : null; rows.push(hq ? pRow("Distance (its companion's)", hq, fq(hq, 'pc'), 'measured') : ["Distance (its companion's)", Number.isFinite(pcs) ? `${f(pcs)} pc` : 'n/a', 'inferred', 'the distance of its companion star']); }
  rows.push(['Event horizon (r_s)', kmText(r), r?.tier || 'inferred', r?.src || 'Schwarzschild radius from the mass (non-rotating)']);
  if (smbh && hasV(ring)) rows.push(pRow('Ring diameter', ring, fq(ring, 'μas', { scale: 1e6 }), 'measured'));
  if (hosted) {
    const ot = p.tier || 'illustrative', comp = prop(o, 'companion_mass');
    rows.push(qtyRow('Orbital period', el.period_d, (q) => fq(q, 'd'), 'measured'), ...eccIncRows(el, f, null, 'assumed circular', 'assumed'),
      ['Orbit evidence', ot === 'measured' ? 'measured orbit' : ot === 'illustrative' ? 'illustrative placement' : 'derived orbit', ot, p.src || null],
      pRow('Companion', comp, [ctx.hostName || o.host, hasV(comp) ? fq(comp, 'M☉') : ''].filter(Boolean).join(' · ')),
      ...(place?.sysAu ? [['From its companion now', `${f(hypot3(place.sysAu))} AU`, p.phase_known === false ? 'illustrative' : ot, 'where it is drawn on its orbit']] : []));
  } else { const cp = prop(o, 'companion'); if (cp?.v) rows.push(pRow('Companion', cp, String(cp.v))); }
  const lr = ctx.lensSimplified ? null : lensingRow(ctx.lensing), mo = hosted ? orbitMotion(o, ctx, el, f) : null;
  rows.push(...fromYouRow(ctx), ...(lr ? [lr] : []), ['Look', `illustrative: a shadow${ctx.lensSimplified ? ', a photon ring and a halo' : ' and a photon ring'}${isAccreting(o) ? ', and an accretion disc' : ''}`, 'illustrative', 'drawn by the renderer, not catalogued']);
  if (mo) rows.unshift(...mo.rows);
  pushData(rows, o, ctx);
  const notes = [
    ...(ctx.lensing?.markerOnly ? [markerOnlyNote({ truePx: ctx.lensing.truePx, parentName: ctx.lensing.parentName || ctx.parentName })] : ctx.lensing?.enlarged ? [enlargementNote(ctx.lensing)] : []),
    'The disc and ring are illustrative.',
  ];
  if (smbh) {
    if (rescaled) notes.push(`The mass paper assumed ${hasV(dpub) ? fq(dpub, dpub.unit || 'Mpc') : 'another distance'}; the galaxy's catalogue distance is used so the black hole sits at its galaxy's centre, and a dynamical mass scales with the distance, so it is rescaled by ×${Number(factor.toPrecision(5))}.`);
    const mn = prop(o, 'mass_note'); if (typeof mn?.v === 'string' && mn.v) notes.push(mn.v);
  }
  if (mo) notes.push('Relative orbit; the star is held still.', ...mo.notes);
  if (hosted) { if ((p.tier || 'illustrative') === 'illustrative') notes.push("Where it is drawn on its orbit is illustrative: the orbit's orientation on the sky is not known."); else if (p.src) notes.push(`Orbit: ${p.src}.`); }
  return finish(ctx, o.name, 'Black hole', rows, notes);
}

export const childLine = (o, fmt = fmtNum) => {
  if (o.kind !== 'black_hole') return planetLine(o, fmt);
  const m = prop(o, 'mass'), P = o.position?.elements?.period_d, parts = [], tiers = [];
  if (hasV(m)) { parts.push(`${fmt(m.v)} M☉`); tiers.push(m.tier); } if (hasV(P)) { parts.push(`${fmt(P.v)} d`); tiers.push(P.tier); }
  return { line: parts.join(' · '), tier: worstTier(tiers) };
};
export function childGroups(kids, fmt = fmtNum) {
  return kinds().flatMap((spec) => {
    const list = kids.filter((o) => o.kind === spec.kind); if (!list.length) return [];
    const noun = spec.noun[1];
    return [{ kind: spec.kind, noun, title: `${noun[0].toUpperCase()}${noun.slice(1)} · ${list.length}`, items: list.map((o) => ({ o, name: o.name, ...childLine(o, fmt) })) }];
  });
}

export const PREFER_FIELDS = ['dist', 'mass', 'radius', 'teff'];
export const preferredFields = (rec) => { const r = rec?.prefer_record?.replace; return new Set((Array.isArray(r) ? r : typeof r === 'string' ? [r] : []).filter((f) => PREFER_FIELDS.includes(f))); };
export function preferredStarDistance(rec) {
  const pr = rec?.prefer_record, d = rec?.position?.dist; if (!pr || !preferredFields(rec).has('dist') || !d) return null;
  const pc = pcExact(d); if (!(pc > 0)) return null;
  const g = prop(rec, 'gaia_parallax'), plx = hasV(g) && g.v > 0 ? g.v : null, inv = (x) => (x > 0 ? 1000 / x : null);
  return { pc, lo: Number.isFinite(d.lo) ? pcExact({ v: d.lo, unit: d.unit }) : null, hi: Number.isFinite(d.hi) ? pcExact({ v: d.hi, unit: d.unit }) : null, src: d.src || null, tier: d.tier || 'measured',
    notUsed: { plxMas: plx, plxLo: Number.isFinite(g?.lo) ? g.lo : null, plxHi: Number.isFinite(g?.hi) ? g.hi : null, pc: inv(plx), pcLo: inv(g?.hi), pcHi: inv(g?.lo), reason: pr.reason || null } };
}
export function preferredDistanceRows(rec, { bjPc = null, fmt = fmtNum } = {}) {
  const pd = preferredStarDistance(rec); if (!pd) return null;
  const u = pd.notUsed, g = prop(rec, 'gaia_parallax'), bits = [...(u.plxMas != null ? [`parallax ${fmt(u.plxMas)} mas → ${fmt(u.pc)} pc`] : []), ...(Number.isFinite(bjPc) ? [`Bailer-Jones ${fmt(bjPc)} pc`] : [])];
  return { rows: [['Distance', fq({ v: pd.pc, lo: pd.lo, hi: pd.hi }, 'pc'), pd.tier, pd.src], pRow('Gaia single-star distance · not used', g, bits.join(' · ') || 'not used', 'measured')],
    notes: u.reason ? [`The Gaia single-star distance is not used: ${u.reason}`] : [] };
}
export const beyondKinds = () => { const b = new Set(LAYER_LIST.filter((l) => l.group === 'beyond').map((l) => l.id)); return kinds().filter((s) => s.layer && b.has(s.layer)).map((s) => s.kind); };

for (const [id, label, group, on = true, parent = null] of [
  ['mw', 'Milky Way glow', 'sky'], ['cone', 'Cone outline', 'sky'], ['starNames', 'Star names', 'sky'],
  ['planets', 'Planets and the Moon', 'solar'], ['orbits', 'Orbits', 'solar'], ['dwarfPlanets', 'Dwarf planets', 'solar'], ['asteroids', 'Asteroids', 'solar'], ['comets', 'Comets', 'solar'],
  ['exoplanets', 'Exoplanets', 'beyond'], ['clusters', 'Star clusters', 'beyond'], ['clusterCandidates', 'Include candidates', 'beyond', false, 'clusters'],
  ['nebulae', 'Nebulae', 'beyond'], ['blackHoles', 'Black holes', 'beyond'], ['galaxies', 'Galaxies', 'beyond'],
]) registerLayer({ id, label, group, on, parent });

for (const spec of [
  { kind: 'sun', layer: 'planets', noun: ['sun', 'suns'], frames: { galaxy: 'marker' }, galaxyScope: 'sky', pick: { priority: 10 }, label: { key: () => 0, max: null, hideOverDiscPx: null }, card: sunCard, arriveAu: radiusAu, color: () => [1, 0.95, 0.8], pointSize: () => 6.5, markerPx: () => 6 },
  { kind: 'planet', layer: 'planets', noun: ['planet', 'planets'], frames: { system: 'sphere', galaxy: 'marker' }, galaxyScope: 'sky', pick: { priority: 10 }, label: { key: () => 0, max: null, hideOverDiscPx: 30 }, card: planetCard, arriveAu: radiusAu, collide: true, color: (o) => PLANET_RGB[o.name] || [0.8, 0.8, 0.8], sphere: sphereOf, pointSize: (o) => (o.name === 'Earth' ? 9 : 6.5), markerPx: () => 5 },
  { kind: 'moon', layer: 'planets', noun: ['moon', 'moons'], frames: { system: 'sphere', galaxy: 'marker' }, galaxyScope: 'sky', pick: { priority: 10 }, label: { key: () => 50, max: null, hideOverDiscPx: 30 }, card: planetCard, arriveAu: radiusAu, collide: true, color: (o) => PLANET_RGB[o.name] || PLANET_RGB.Moon, sphere: sphereOf, pointSize: () => 4, markerPx: () => 4 },
  { ...SMALL, kind: 'dwarf_planet', layer: 'dwarfPlanets', noun: ['dwarf planet', 'dwarf planets'], color: () => [0.7, 0.72, 0.82] },
  { ...SMALL, kind: 'asteroid', layer: 'asteroids', noun: ['asteroid', 'asteroids'], color: smallColor },
  { ...SMALL, kind: 'comet', layer: 'comets', noun: ['comet', 'comets'], color: () => [0.6, 0.9, 1] },
  { kind: 'exoplanet', layer: 'exoplanets', noun: ['exoplanet', 'exoplanets'], hosted: true, frames: { system: (o) => (hasRadius(o) ? 'sphere' : 'point'), galaxy: 'marker' }, galaxyScope: 'cone', pick: { priority: 10, marker: 15 }, label: { key: () => 20, max: 12, hideOverDiscPx: 30 }, card: exoplanetCard, arriveAu: radiusAu, collide: true, color: radiusClassRgb, sphere: (o) => ({ rgb: radiusClassRgb(o), pole: null, features: { ring: 0, band: 0, atm: 0 }, ext: 1.1 }), pointSize: () => 4, markerPx: () => 4 },
  { kind: 'cluster', layer: 'clusters', noun: ['star cluster', 'star clusters'], frames: { galaxy: 'billboard' }, galaxyScope: 'cone', pick: { priority: 25, marker: 16 }, label: { key: (o) => -(hasV(prop(o, 'n_members')) ? prop(o, 'n_members').v : 0), max: 12, hideOverDiscPx: null }, card: clusterCard, go: 'fly-galaxy', arrivePc: (o) => 2 * (toPc(o.size?.radius) || 0), color: clusterRgb, markerPx: () => 4, visible: (o, { evidence, layers } = {}) => !(evidence && o.evidence === 'illustrative') && !(prop(o, 'quality')?.v === 'candidate' && layers?.clusterCandidates !== true) },
  { kind: 'nebula', layer: 'nebulae', noun: ['nebula', 'nebulae'], frames: { galaxy: 'billboard' }, billboard: 'nebula', galaxyScope: 'cone', skyFadePc: 800, pick: { priority: 26, marker: 17 }, label: { key: nebulaLabelKey, max: 12, hideOverDiscPx: null }, card: nebulaCard, go: 'fly-galaxy', arrivePc: (o) => 3 * (nebulaSemiMajorPc(o) || 0), color: (o) => NEBULA_RGB[nebulaLook(o)].slice(), markerPx: () => 4 },
  { kind: 'black_hole', layer: 'blackHoles', noun: ['black hole', 'black holes'], hosted: true, frames: { system: (o) => (isHostedBh(o) ? 'lensing' : null), galaxy: (o) => (isHostedBh(o) ? 'marker' : 'lensing'), cosmos: (o) => (isSupermassive(o) ? 'lensing' : null) }, galaxyScope: 'cone', pick: { priority: 12, marker: 15 }, label: { key: () => 15, max: 12, hideOverDiscPx: null }, card: blackHoleCard, arriveAu: () => 0, arrivePc: () => 2, go: 'fly-galaxy', color: () => [0.78, 0.72, 1], pointSize: () => 5, markerPx: () => 5 },
  { kind: 'galaxy', layer: 'galaxies', noun: ['galaxy', 'galaxies'], frames: { galaxy: 'billboard', cosmos: 'billboard' }, billboard: (o) => (isMilkyWay(o) ? 'milky_way' : 'galaxy'), galaxyScope: 'sky', skyFadePc: 1e5, pick: { priority: 27, marker: 18 }, label: { key: galaxyLabelKey, max: 12, hideOverDiscPx: null }, card: galaxyCard, go: 'fly-galaxy', arrivePc: (o) => (isMilkyWay(o) ? 0 : 3 * (galaxySemiMajorPc(o) || 0)), color: (o) => GALAXY_RGB[galaxyLook(o).look].slice(), markerPx: () => 4 },
  { kind: 'star', layer: null, builtin: true, noun: ['star', 'stars'], frames: { system: 'point', galaxy: 'point' }, pick: { priority: 20 } },
]) registerKind(spec);
