// Whole-sky rewind ("turn back the sky"): animates the SPHEREx all-sky map to any place & era (15,000 BCE–15,000 CE).
// "Find in the sky" (rewind-find.js): a chosen constellation, star, body or deep-sky object is outlined in gold, and the view turns to it (lookAt),
// or, when the panel asks for a new date or place, the rewind lands facing it (setTarget with aim, then start).
import * as T from './skytime.js';
import { makeStar, starAt } from './starmotion.js';
import * as E from './ephem.js';
import * as S from './rewind-sky.js';
import { clamp, smooth, lerp, lerpLog, wrap360, dirName, pad2, el, D2R, R2D } from './util.js';
import { reduceMotion } from './fly.js';
import { SkyClock } from './skyclock.js';
import * as F from './rewind-find.js';

const TAU = 2 * Math.PI, ENTER_S = 2, HOME_ENTER_S = 1.45, LAND_S = 1.6, LEAVE_S = 1.4, AIM_S = 1.2, SIDEREAL = 1.00273781191135448;
const TRAIL_V = 3.6, LABEL_V = 1.6, MOVER_MIN_DEG = 0.25, MOVER_MAX = 140, ALWAYS_LABEL = new Set([11767, 68756, 72607, 87937]);
const HOME_PLACE_KEY = 'spacemaps.home.place';
const TZ_PLACES = {
  'Asia/Kolkata': 'delhi', 'Asia/Calcutta': 'delhi', 'Asia/Karachi': 'lahore', 'Asia/Dhaka': 'dhaka',
  'Asia/Colombo': 'chennai', 'Asia/Kathmandu': 'varanasi', 'Asia/Dubai': 'dubai', 'Asia/Muscat': 'dubai',
  'Asia/Shanghai': 'shanghai', 'Asia/Chongqing': 'xian', 'Asia/Hong_Kong': 'hongkong', 'Asia/Taipei': 'taipei',
  'Asia/Tokyo': 'tokyo', 'Asia/Seoul': 'seoul', 'Asia/Singapore': 'singapore', 'Asia/Bangkok': 'bangkok',
  'Asia/Jakarta': 'jakarta', 'Asia/Manila': 'manila', 'Asia/Ho_Chi_Minh': 'bangkok', 'Asia/Ulaanbaatar': 'ulaanbaatar',
  'Asia/Jerusalem': 'jerusalem', 'Asia/Tel_Aviv': 'jerusalem', 'Asia/Gaza': 'gaza', 'Asia/Beirut': 'beirut',
  'Asia/Damascus': 'damascus', 'Asia/Amman': 'petra', 'Asia/Riyadh': 'mecca', 'Asia/Baghdad': 'baghdad',
  'Asia/Tehran': 'tehran', 'Asia/Tashkent': 'samarkand', 'Asia/Samarkand': 'samarkand',
  'Europe/Istanbul': 'istanbul', 'Europe/Athens': 'athens', 'Europe/Rome': 'rome', 'Europe/Madrid': 'barcelona',
  'Europe/Paris': 'paris', 'Europe/Berlin': 'berlin', 'Europe/Amsterdam': 'amsterdam', 'Europe/Brussels': 'amsterdam',
  'Europe/Zurich': 'berlin', 'Europe/Vienna': 'berlin', 'Europe/Prague': 'berlin', 'Europe/Warsaw': 'berlin',
  'Europe/Stockholm': 'stockholm', 'Europe/Oslo': 'stockholm', 'Europe/Copenhagen': 'stockholm', 'Europe/Helsinki': 'stpetersburg',
  'Europe/Lisbon': 'lisbon', 'Europe/Dublin': 'london', 'Europe/London': 'london',
  'Europe/Kyiv': 'kyiv', 'Europe/Kiev': 'kyiv', 'Europe/Moscow': 'moscow', 'Europe/Tirane': 'tirana',
  'Africa/Cairo': 'giza', 'Africa/Tunis': 'carthage', 'Africa/Addis_Ababa': 'aksum',
  'Africa/Johannesburg': 'johannesburg', 'Africa/Nairobi': 'nairobi', 'Africa/Lagos': 'lagos', 'Africa/Casablanca': 'casablanca',
  'America/New_York': 'newyork', 'America/Toronto': 'toronto', 'America/Detroit': 'newyork',
  'America/Chicago': 'chicago', 'America/Winnipeg': 'chicago', 'America/Denver': 'denver', 'America/Phoenix': 'denver',
  'America/Los_Angeles': 'losangeles', 'America/Vancouver': 'vancouver', 'America/Anchorage': 'alaska',
  'America/Havana': 'havana', 'America/Cancun': 'cancun', 'America/Mexico_City': 'teotihuacan',
  'America/Bogota': 'bogota', 'America/Lima': 'cusco', 'America/Santiago': 'santiago',
  'America/Argentina/Buenos_Aires': 'buenosaires', 'America/Sao_Paulo': 'rio',
  'Pacific/Honolulu': 'maunakea', 'Pacific/Easter': 'easterisland', 'Pacific/Auckland': 'auckland',
  'Australia/Sydney': 'sydney', 'Australia/Melbourne': 'melbourne', 'Australia/Brisbane': 'sydney', 'Australia/Perth': 'perth',
  'Antarctica/McMurdo': 'mcmurdo',
};
export const MAP_EPOCH = 2025.5, YEAR_MIN = -14999, YEAR_MAX = 15000;

const RAW_PLACES = [
  ['Africa', [['giza', 'Giza, Egypt', 29.9792, 31.1342], ['karnak', 'Karnak, Luxor', 25.7188, 32.6573], ['alexandria', 'Alexandria, Egypt', 31.2001, 29.9187], ['carthage', 'Carthage, Tunisia', 36.8528, 10.3233], ['casablanca', 'Casablanca', 33.5731, -7.5898], ['aksum', 'Aksum, Ethiopia', 14.1306, 38.7189], ['nairobi', 'Nairobi', -1.2921, 36.8219], ['lagos', 'Lagos', 6.5244, 3.3792], ['johannesburg', 'Johannesburg', -26.2041, 28.0473]]],
  ['Levant', [['gaza', 'Gaza City', 31.5017, 34.4668], ['jerusalem', 'Jerusalem', 31.778, 35.2354], ['bethlehem', 'Bethlehem', 31.7043, 35.2077], ['nazareth', 'Nazareth', 32.7022, 35.2978], ['jericho', 'Jericho', 31.871, 35.444], ['ramla', 'Ramla', 31.9275, 34.8625], ['ramallah', 'Ramallah', 31.9038, 35.2034], ['beirut', 'Beirut', 33.8938, 35.5018], ['tyre', 'Tyre', 33.2705, 35.2038], ['damascus', 'Damascus', 33.5116, 36.3066], ['aleppo', 'Aleppo', 36.1993, 37.1625], ['palmyra', 'Palmyra', 34.551, 38.269], ['antioch', 'Antioch (Antakya)', 36.2025, 36.1606], ['petra', 'Petra, Jordan', 30.3285, 35.4444]]],
  ['Anatolia', [['istanbul', 'Istanbul (Constantinople)', 41.0086, 28.9802], ['nicaea', 'Nicaea (İznik)', 40.4292, 29.7211], ['troy', 'Troy', 39.9575, 26.2389], ['ephesus', 'Ephesus', 37.9411, 27.3419], ['tarsus', 'Tarsus', 36.9177, 34.8928], ['gobeklitepe', 'Göbekli Tepe', 37.2231, 38.9225]]],
  ['Middle East', [['mecca', 'Mecca', 21.4225, 39.8262], ['dubai', 'Dubai', 25.2048, 55.2708], ['babylon', 'Babylon', 32.5422, 44.4209], ['ur', 'Ur', 30.9626, 46.1031], ['nineveh', 'Nineveh (Mosul)', 36.3594, 43.1528], ['baghdad', 'Baghdad', 33.3152, 44.3661], ['persepolis', 'Persepolis', 29.9355, 52.8916], ['tehran', 'Tehran', 35.6892, 51.389], ['samarkand', 'Samarkand (Ulugh Beg Observatory)', 39.6747, 67.0057]]],
  ['South Asia', [['delhi', 'Delhi', 28.6139, 77.209], ['ujjain', 'Ujjain', 23.1765, 75.7885], ['varanasi', 'Varanasi', 25.3176, 82.9739], ['lahore', 'Lahore', 31.5204, 74.3587], ['amritsar', 'Amritsar', 31.62, 74.8765], ['hyderabad', 'Hyderabad, India', 17.385, 78.4867], ['chennai', 'Chennai', 13.0827, 80.2707], ['dhaka', 'Dhaka', 23.8103, 90.4125]]],
  ['East Asia', [['beijing', 'Beijing', 39.9163, 116.3972], ['xian', "Xi'an (Chang'an)", 34.3416, 108.9398], ['shanghai', 'Shanghai', 31.2304, 121.4737], ['hongkong', 'Hong Kong', 22.3193, 114.1694], ['taipei', 'Taipei', 25.033, 121.5654], ['tokyo', 'Tokyo', 35.6762, 139.6503], ['seoul', 'Seoul', 37.5665, 126.978], ['singapore', 'Singapore', 1.3521, 103.8198], ['bangkok', 'Bangkok', 13.7563, 100.5018], ['jakarta', 'Jakarta', -6.2088, 106.8456], ['manila', 'Manila', 14.5995, 120.9842], ['ulaanbaatar', 'Ulaanbaatar', 47.8864, 106.9057]]],
  ['Europe', [['athens', 'Athens', 37.9715, 23.7257], ['sparta', 'Sparta', 37.0755, 22.4303], ['corinth', 'Corinth', 37.9058, 22.8786], ['delphi', 'Delphi', 38.4824, 22.501], ['knossos', 'Knossos, Crete', 35.2981, 25.1631], ['rome', 'Rome', 41.8902, 12.4922], ['pompeii', 'Pompeii', 40.7489, 14.4848], ['sicily', 'Syracuse, Sicily', 37.0755, 15.2866], ['tirana', 'Tirana', 41.3275, 19.8187], ['barcelona', 'Barcelona', 41.3874, 2.1686], ['lisbon', 'Lisbon', 38.7223, -9.1393], ['paris', 'Paris', 48.8566, 2.3522], ['amsterdam', 'Amsterdam', 52.3676, 4.9041], ['berlin', 'Berlin', 52.52, 13.405], ['stockholm', 'Stockholm', 59.3293, 18.0686], ['london', 'London (Greenwich)', 51.4779, -0.0015], ['stonehenge', 'Stonehenge', 51.1789, -1.8262], ['kyiv', 'Kyiv', 50.4501, 30.5234], ['moscow', 'Moscow', 55.7539, 37.6208], ['stpetersburg', 'St Petersburg', 59.9343, 30.3351]]],
  ['Americas', [['newyork', 'New York', 40.7128, -74.006], ['toronto', 'Toronto', 43.6532, -79.3832], ['chicago', 'Chicago', 41.8781, -87.6298], ['denver', 'Denver', 39.7392, -104.9903], ['losangeles', 'Los Angeles', 34.0522, -118.2437], ['vancouver', 'Vancouver', 49.2827, -123.1207], ['alaska', 'Fairbanks, Alaska', 64.8378, -147.7164], ['havana', 'Havana, Cuba', 23.1136, -82.3666], ['cancun', 'Cancún', 21.1619, -86.8515], ['chichen', 'Chichén Itzá', 20.6843, -88.5678], ['teotihuacan', 'Teotihuacan', 19.6925, -98.8438], ['bogota', 'Bogotá', 4.711, -74.0721], ['cusco', 'Cusco', -13.532, -71.9675], ['santiago', 'Santiago', -33.4489, -70.6693], ['buenosaires', 'Buenos Aires', -34.6037, -58.3816], ['rio', 'Rio de Janeiro', -22.9068, -43.1729]]],
  ['Pacific', [['maunakea', 'Maunakea, Hawaiʻi', 19.8207, -155.4681], ['honolulu', 'Honolulu, Hawaiʻi', 21.3069, -157.8583], ['easterisland', 'Easter Island (Rapa Nui)', -27.1127, -109.3497], ['sydney', 'Sydney', -33.8568, 151.2153], ['melbourne', 'Melbourne', -37.8136, 144.9631], ['perth', 'Perth', -31.9505, 115.8605], ['auckland', 'Auckland', -36.8485, 174.7633]]],
  ['Antarctica', [['mcmurdo', 'McMurdo Station, Antarctica', -77.8463, 166.6682]]],
];
export const PLACES = [...RAW_PLACES.flatMap(([region, list]) => list.map(([id, label, lat, lon]) => ({ id, region, label, lat, lon }))), { id: 'custom', label: 'Somewhere else…' }];
export function hasSavedHomePlace() {
  try {
    const saved = JSON.parse(localStorage.getItem(HOME_PLACE_KEY) || 'null');
    return !!(saved && Number.isFinite(saved.lat) && Number.isFinite(saved.lon) && saved.label);
  } catch (_) { return false; }
}
export function saveHomePlace(place) {
  if (!place || !Number.isFinite(place.lat) || !Number.isFinite(place.lon)) return;
  try { localStorage.setItem(HOME_PLACE_KEY, JSON.stringify({ id: place.id, label: place.label, lat: place.lat, lon: place.lon })); } catch (_) { /* blocked */ }
}
export function defaultEarthPlace() {
  try {
    const saved = JSON.parse(localStorage.getItem(HOME_PLACE_KEY) || 'null');
    if (saved && Number.isFinite(saved.lat) && Number.isFinite(saved.lon) && saved.label) return saved;
  } catch (_) { /* ignore */ }
  const tz = typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : '';
  if (tz && TZ_PLACES[tz]) { const hit = PLACES.find((p) => p.id === TZ_PLACES[tz]); if (hit) return hit; }
  const approxLon = -new Date().getTimezoneOffset() / 4;
  let best = null, bd = Infinity;
  for (const p of PLACES) {
    if (p.id === 'custom' || p.region === 'Antarctica') continue;
    const dl = Math.abs((((p.lon - approxLon) % 360) + 540) % 360 - 180);
    if (dl < bd) { bd = dl; best = p; }
  }
  return best || PLACES.find((p) => p.id === 'maunakea') || PLACES[0];
}
export function nowWhen(place, date = new Date()) {
  const ms = date.getTime() + (place?.lon || 0) / 15 * 3600000, d = new Date(ms);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: d.getUTCHours(), minute: d.getUTCMinutes(), liveNow: true };
}
export function tonightWhen(place, date = new Date()) {
  const n = nowWhen(place, date);
  return n.hour < 4 ? { ...n, hour: n.hour, minute: n.minute, liveNow: false } : { year: n.year, month: n.month, day: n.day, hour: 22, minute: 0, liveNow: false };
}
export function solarPositionAt(place, whenOrDate = new Date()) {
  const w = whenOrDate instanceof Date ? nowWhen(place, whenOrDate) : whenOrDate;
  const jd = jdFromLocal(w, place.lon), s = T.skyState(jd, place.lon);
  const M = T.horizonMatrix(s.prec, s.theta, place.lat), ss = E.solarSystem(s.jdTt);
  const sun = T.altAzFromVec(T.mxv(M, ss.sun.v));
  const moon = E.moonTopocentric(ss.moon.p, ss.sun.p, T.mtxv(M, [0, 0, 1]));
  const moonH = T.altAzFromVec(T.mxv(M, moon.v));
  return { alt: sun.alt, az: sun.az, lon: ss.sun.lon, moonAlt: moonH.alt, moonAz: moonH.az, moonK: moon.k };
}
export function overheadSkyAt(place, whenOrDate = new Date(), { alt = 68, az = null, fov = 85 } = {}) {
  const w = whenOrDate instanceof Date ? nowWhen(place, whenOrDate) : whenOrDate;
  const jd = jdFromLocal(w, place.lon), s = T.skyState(jd, place.lon);
  const M = T.horizonMatrix(s.prec, s.theta, place.lat);
  const lookAz = Number.isFinite(az) ? az : (place.lat >= 0 ? 180 : 0);
  const v = T.mtxv(M, T.vecFromAltAz(lookAz, clamp(alt, 0, 89.5)));
  const { ra, dec } = T.raDecFromVec(v);
  return { ra, dec, fov };
}
export function defaultEarthWhen(place, date = new Date()) {
  const n = nowWhen(place, date);
  return solarPositionAt(place, n).alt < -10 ? n : tonightWhen(place, date);
}
const ASTERISMS = [[[67301, 65378, 62956, 59774, 58001, 53910, 54061, 59774]], [[11767, 85822, 82080, 77055, 72607, 75097, 79822, 77055]], [[27989, 25336, 25930, 26311, 26727, 27989], [26727, 27366], [25930, 24436]], [[746, 3179, 4427, 6686, 8886]], [[60718, 61084], [62434, 59747]]];
const CARDINALS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'], SEASONS = ['March equinox', 'June solstice', 'September equinox', 'December solstice'];
const BV_STOPS = [[-0.4, [155, 176, 255]], [0, [202, 215, 255]], [0.4, [248, 247, 255]], [0.8, [255, 244, 234]], [1.2, [255, 214, 166]], [2.0, [255, 176, 118]]];
const FONT_SANS = 'Inter, system-ui, sans-serif', FONT_MONO = '400 11px "IBM Plex Mono", ui-monospace, monospace';
const wrap180 = (a) => { const x = wrap360(a); return x > 180 ? x - 360 : x; };
const ease3 = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2), ease3D = (t) => (t < 0.5 ? 12 * t * t : 3 * (-2 * t + 2) ** 2);
const slerp = (a, b, t) => { const w = T.angleBetween(a, b) * D2R; if (w < 1e-9) return b; const s = Math.sin(w), ka = Math.sin((1 - t) * w) / s, kb = Math.sin(t * w) / s; return [a[0] * ka + b[0] * kb, a[1] * ka + b[1] * kb, a[2] * ka + b[2] * kb]; };
const bvColor = (bv) => { const x = clamp(bv ?? 0.6, -0.4, 2); for (let i = 1; i < BV_STOPS.length; i++) if (x <= BV_STOPS[i][0]) { const [a, p] = BV_STOPS[i - 1], [b, c] = BV_STOPS[i], t = (x - a) / (b - a); return p.map((v, k) => Math.round(v + (c[k] - v) * t)); } return BV_STOPS.at(-1)[1]; };

export const jdFromLocal = ({ year, month, day, hour, minute }, lon) => T.jdFromCalendar(year, month, day + (hour + minute / 60 - lon / 15) / 24) + (SIDEREAL - 1) * T.deltaT(year + (month - 0.5) / 12) / 86400;
export function seasonText(lon) {
  const L = wrap360(lon), k = Math.floor(L / 90), after = (L - 90 * k) / 0.9856, before = (90 * (k + 1) - L) / 0.9856, n = (d) => `${Math.round(d)} day${Math.round(d) === 1 ? '' : 's'}`;
  return after < 0.5 ? `the day of the ${SEASONS[k]}` : before < 0.5 ? `the day of the ${SEASONS[(k + 1) % 4]}` : after <= before ? `${n(after)} after the ${SEASONS[k]}` : `${n(before)} before the ${SEASONS[(k + 1) % 4]}`;
}
export function skyLines(b) {
  const h = b.sun.alt, tw = S.twilight(h), m = b.moon, pct = Math.round(m.k * 100);
  const light = tw === 'day' ? `Daytime, the Sun ${Math.max(0, Math.round(h))}° up in the ${dirName(b.sun.az)}` : tw === 'night' ? 'Night' : `${b.sun.az < 180 ? 'Morning' : 'Evening'} ${tw}`;
  const moon = pct < 2 ? (m.alt > 0 ? 'New Moon up' : 'New Moon') : m.alt > 0 ? `Moon ${pct}% lit, ${m.waxing ? 'waxing' : 'waning'}, ${Math.round(m.alt)}° up in the ${dirName(m.az)}` : `Moon ${pct}% lit, below the horizon`;
  const up = b.planets.filter((p) => p.alt > 2 && p.mag < b.light.mlim + 0.5 && p.mag < 6).map((p) => p.name);
  const parts = [light, moon, `Sun ${seasonText(b.sun.lon)}`];
  if (b.sun.eclipse && h > -0.83) { const what = `${{ total: 'A total', annular: 'An annular', partial: 'A partial' }[b.sun.eclipse]} eclipse of the Sun`; parts.splice(1, 0, m.sig > 0.25 ? `${what}, if the Moon is where it is drawn` : what); }
  if (up.length) parts.push(`${up.join(', ')} up`);
  const caveat = m.sig > 1 ? `The Moon could be about ${m.sig < 10 ? m.sig.toFixed(0) : Math.round(m.sig)}° either side of where it is drawn (dotted): how fast Earth spun that long ago is not known precisely.` : '';
  return { text: parts.join(' · '), spoken: `${parts.join('. ')}.`, caveat };
}
export function checkWhen(w) {
  if (!Number.isInteger(w.year) || w.year < YEAR_MIN || w.year > YEAR_MAX) return `Pick a year between ${T.fmtYear(YEAR_MIN)} and ${T.fmtYear(YEAR_MAX)}.`;
  if (!Number.isInteger(w.day) || w.day < 1 || w.day > T.daysInMonth(w.year, w.month)) return `${T.MONTHS[w.month - 1]} ${T.fmtYear(w.year)} has ${T.daysInMonth(w.year, w.month)} days.`;
  if (w.year === 1582 && w.month === 10 && w.day > 4 && w.day < 15) return '5–14 October 1582 never happened: those days were skipped when the Gregorian calendar began.';
  return !(w.hour >= 0 && w.hour < 24) || !(w.minute >= 0 && w.minute < 60) ? 'Type the time as HH:MM, for example 22:00.' : '';
}

export class Rewind {
  constructor({ sphere, input, hud, onChange, card = null, credit = null, onFly3D = null, onSkyDblClick = null }) {
    Object.assign(this, {
      sphere, input, hud, onChange: onChange || (() => {}), cardEl: card, creditEl: credit, cardMod: null, cardOpen: null,
      onFly3D, onSkyDblClick,
      clock: new SkyClock({ jd: S.CLOCK_MIN_JD, minJd: S.CLOCK_MIN_JD, maxJd: S.CLOCK_MAX_JD, rate: 0 }), _wall: 0,
      dso: null, dsoErr: null, _hits: [], _drawn: new Set(), _creditSig: null, _creditT: -1e9, _creditSaved: null,
      mode: 'off', t: 0, conv: null, stars: null, loading: null, movers: [], _moverSet: new Set(), cam: { az: 0, alt: 20, fov: 110 },
      place: null, when: null, jd: null, M: null, epj: MAP_EPOCH, groundA: 0, overlayA: 0, trailA: 0, speed: 0, cursor: null,
      trail: document.createElement('canvas'), circle: null, _todayPole: null, _precArcEpj: NaN, _precArc: null,
      _hudText: '', _labelWidths: new Map(), layers: S.loadLayers(), sky: null, b0: null, b1: null, _pos: { epj: NaN, map: new Map() },
      target: null, targetT: 0, aimPending: false, aim: null, _index: null,   // "Find in the sky"
      home: false, skipSpin: false, liveNow: false, fromGroundA: 0, _ascent: null, _lastApplied: null,
    });
    this.tctx = this.trail.getContext('2d'); this._bindInput();
  }
  setLayer(id, on) { this.layers[id] = !!on; S.saveLayers(this.layers); }
  get active() { return this.mode !== 'off'; }
  get landed() { return this.mode === 'landed'; }
  get busy() { return this.mode === 'enter' || this.mode === 'spin' || this.mode === 'leave'; }
  get isHome() { return this.active && this.home; }

  loadStars() {
    if (!this.loading) {
      const get = (u, w) => fetch(u).then((r) => { if (!r.ok) throw new Error(`${w}: HTTP ${r.status}`); return r.json(); });
      this.loading = Promise.all([
        get('data/rewind-stars.json', 'star list'),
        get('data/rewind-sky.json', 'constellations').catch((e) => ((this.skyErr = e), null)),
        get('data/rewind-dso.json', 'galaxies and nebulae').catch((e) => ((this.dsoErr = e), null)),
      ]).then(([d, k, o]) => this._ingest(d, k, o)).catch((e) => { this.loading = null; throw e; });
    }
    return this.loading;
  }
  _ingest(d, sky, dsoData = null) {
    const list = [], byHip = new Map();
    const add = (rows, epoch, names) => { for (const [hip, ra, dec, pmra, pmdec, plx, rv, v, bv] of rows) if (!byHip.has(hip)) { const s = { hip, v, bv, rgb: bvColor(bv), name: names[hip] || null, st: makeStar(ra, dec, pmra, pmdec, plx, rv, epoch) }; list.push(s); byHip.set(hip, s); } };
    add(d.stars, d.epoch, d.names);
    if (sky) { add(sky.extraStars, sky.starEpoch, sky.starNames); for (const [hip, name] of Object.entries(sky.starNames)) { const s = byHip.get(+hip); if (s && !s.name) s.name = name; } }
    this.stars = list; this.trailStars = list.filter((s) => s.v < TRAIL_V); this.named = list.filter((s) => s.name).sort((a, b) => a.v - b.v);
    this.asterisms = ASTERISMS.map((g) => g.map((l) => l.map((h) => byHip.get(h)).filter(Boolean))); this.asterismLines = this.asterisms.flat();
    if (sky) {
      const figures = new Map(Object.entries(sky.figures).map(([id, ls]) => [id, ls.map((l) => l.map((h) => byHip.get(h)).filter(Boolean))])), figs = [...figures.values()];
      this.sky = { figures: figs, figById: figures, figLines: figs.flat(), cons: sky.constellations.map((c) => ({ ...c, v: T.vecFromRaDec(c.ra, c.dec), stars: [...new Set((figures.get(c.abbr) || []).flat())], ref: null })), borders: sky.boundaries.map((b) => Array.from({ length: b.length >> 1 }, (_, i) => T.vecFromRaDec(b[2 * i], b[2 * i + 1]))) };
    }
    if (dsoData) {
      const { objs, skipped } = S.buildDso(dsoData, byHip); this.dso = { objs, credit: dsoData.credit || {}, skipped };
      if (skipped.length) console.warn(`rewind: ${skipped.length} deep-sky entr${skipped.length === 1 ? 'y' : 'ies'} skipped, record missing: ${skipped.join(', ')}`);
    }
    T.cioLocator(2000);
  }
  _at(s) {
    const c = this._pos; if (c.epj !== this.epj) { c.epj = this.epj; c.map.clear(); }
    let v = c.map.get(s); if (!v) c.map.set(s, (v = starAt(s.st, this.epj).v));
    return v;
  }
  _driftCon(o) {
    if (!o.stars.length) return o.v;
    const inv = 1 / o.stars.length, avg = (fn) => { let x = 0, y = 0, z = 0; for (const s of o.stars) { const v = fn(s); x += v[0] * inv; y += v[1] * inv; z += v[2] * inv; } return [x, y, z]; };
    if (!o.ref) o.ref = avg((s) => starAt(s.st, 2000).v);
    if (o.at !== this.epj) { const m = avg((s) => this._at(s)), ux = o.v[0] + m[0] - o.ref[0], uy = o.v[1] + m[1] - o.ref[1], uz = o.v[2] + m[2] - o.ref[2], n = Math.hypot(ux, uy, uz); o.cur = [ux / n, uy / n, uz / n]; o.at = this.epj; }
    return o.cur;
  }
  _drift(o) { return o.entry ? S.driftOf(o, this.epj, (s) => this._at(s)) : this._driftCon(o); }

  // ------------------------------------------------------------------ find in the sky (rewind-find.js)
  /** The searchable names, once the stars, constellations and deep-sky objects have loaded (whichever of them did). */
  findIndex() {
    if (!this._index && this.stars) this._index = F.buildIndex({ cons: this.sky ? this.sky.cons : [], stars: this.named || [], dso: this.dso ? this.dso.objs : [] });
    return this._index || [];
  }
  /** A constellation's label point at any epoch: the shown one from the cache, another computed without touching it. */
  _conAt(c, epj) {
    if (epj === this.epj || !c.stars.length) return this._driftCon(c);
    this._driftCon(c);   // makes c.ref
    const m = [0, 0, 0];
    for (const s of c.stars) { const v = starAt(s.st, epj).v; for (let i = 0; i < 3; i++) m[i] += v[i] / c.stars.length; }
    const u = [c.v[0] + m[0] - c.ref[0], c.v[1] + m[1] - c.ref[1], c.v[2] + m[2] - c.ref[2]], n = Math.hypot(...u);
    return [u[0] / n, u[1] / n, u[2] / n];
  }
  /** ICRS unit vector of a find entry for sky state s (skyState), horizon matrix M; ss: solarSystem(s.jdTt) when already computed. */
  _vecAt(e, s, M, ss = null) {
    const epj = s.epj;
    if (e.kind === 'con') return this._conAt(e.ref, epj);
    if (e.kind === 'star') return epj === this.epj ? this._at(e.ref) : starAt(e.ref.st, epj).v;
    if (e.kind === 'dso') return epj === this.epj ? this._drift(e.ref) : S.driftOf({ ...e.ref, at: undefined }, epj, (st) => starAt(st.st, epj).v);
    ss = ss || E.solarSystem(s.jdTt);
    if (e.ref === 'sun') return ss.sun.v;
    if (e.ref === 'moon') return E.moonTopocentric(ss.moon.p, ss.sun.p, T.mtxv(M, [0, 0, 1])).v;
    const p = ss.planets.find((x) => x.id === e.ref);
    return p ? p.v : null;
  }
  /** The sky a find entry needs to be seen in (rewind-find.js plan). */
  static needOf(e) {
    if (e.kind === 'body') return e.ref === 'sun' || e.ref === 'moon' ? 'day' : 'twilight';
    if (e.kind === 'star') return e.ref.v < 1.5 ? 'twilight' : 'dark';
    return 'dark';
  }
  /** Where a find entry is from a place at a local solar time: { alt, az, sunAlt } (the sample function of rewind-find.js plan). */
  sampleFind(e) {
    return (when, place) => {
      const s = T.skyState(jdFromLocal(when, place.lon), place.lon), M = T.horizonMatrix(s.prec, s.theta, place.lat), ss = E.solarSystem(s.jdTt);
      const v = this._vecAt(e, s, M, ss), h = v ? T.altAzFromVec(T.mxv(M, v)) : { alt: -90, az: 0 };
      return { alt: h.alt, az: h.az, sunAlt: T.altAzFromVec(T.mxv(M, ss.sun.v)).alt };
    };
  }
  /** Is the entry up at the form's place and time, and if not, when that night, from where, or in which month it is (rewind-find.js plan). */
  planFind(e, place, when) {
    return F.plan({ when, place, places: PLACES.filter((p) => p.id !== 'custom'), sample: this.sampleFind(e), need: Rewind.needOf(e), sun: e.kind === 'body' && e.ref === 'sun' });
  }
  /**
   * The look direction that shows a find entry for sky state s at a place (lat): centred on it, zoomed to fit a constellation's figure,
   * the horizon kept in the lower part of the screen; facing its direction with the horizon low when it is down.
   */
  _camFor(e, s, lat, W, H) {
    const M = T.horizonMatrix(s.prec, s.theta, lat), v = this._vecAt(e, s, M);
    const def = this._defaultCam(lat, W, H);
    if (!v) return { ...this.cam };
    const h = T.altAzFromVec(T.mxv(M, v)), aspect = Math.max(1, W / Math.max(1, H));
    let fov = clamp(this.cam.fov, 45, 100);
    if (e.kind === 'con' && this.sky) {
      let r = 6;
      for (const line of this.sky.figById.get(e.ref.abbr) || []) for (const st of line) {
        const d = T.angleBetween(v, starAt(st.st, s.epj).v);
        if (d < 45) r = Math.max(r, d);   // Serpens' two halves share one figure: the other half does not widen the view
      }
      fov = clamp(2.8 * r * aspect, 30, 130);
    }
    if (h.alt <= 0) return { az: h.az, alt: def.alt, fov: Math.max(fov, def.fov * 0.8) };
    const low = 0.4 * (fov / 2) * Math.min(1, H / Math.max(1, W));   // keeps the horizon in the lower part of the screen
    return { az: h.az, alt: clamp(Math.max(h.alt, low), 0, 80), fov };
  }
  /** Chooses what is outlined (null for nothing). aim: the next start() lands facing it. */
  setTarget(e, { aim = false } = {}) {
    if (!e || !this.target || e.key !== this.target.key) this.targetT = 0;
    this.target = e || null; this.aimPending = !!e && aim;
    if (!e) this.aim = null;
  }
  /** Outlines a find entry and turns the landed view to it (at once when motion is reduced). */
  lookAt(e) {
    this.setTarget(e);
    if (!this.landed || !this.s1) return;
    const W = this.input.clientWidth || window.innerWidth, H = this.input.clientHeight || window.innerHeight;
    const to = this._camFor(e, this.s1, this.place.lat, W, H);
    if (reduceMotion()) { this.cam = to; this.aim = null; } else this.aim = { from: { ...this.cam }, to, t: 0 };
  }
  /** Says something to screen readers through the rewind's live region. */
  announce(text) { if (this.hud && this.hud.live) this.hud.live.textContent = text; }

  _bodies(s) {
    const M = T.horizonMatrix(s.prec, s.theta, this.place.lat), zen = T.mtxv(M, [0, 0, 1]), ss = E.solarSystem(s.jdTt), altAz = (v) => T.altAzFromVec(T.mxv(M, v));
    const moon = E.moonTopocentric(ss.moon.p, ss.sun.p, zen), basis = E.eclipticBasis(s.epj);
    const elong = wrap360(E.eclipticLongitude(moon.v, basis) - ss.sun.lon), sig = Math.hypot(0.55 * T.deltaTSigma(s.epj) / 3600, 2 * (Math.abs(s.epj - 2000) / 12000) ** 3);
    let arc = null;
    if (sig > 1) {
      const span = sig / 0.55 / 24, ox = moon.v[0] - ss.moon.v[0], oy = moon.v[1] - ss.moon.v[1], oz = moon.v[2] - ss.moon.v[2];
      arc = Array.from({ length: 13 }, (_, i) => { const g = E.moonGeocentric(s.jdTt + span * (i - 6) / 6, basis), n = Math.hypot(g[0], g[1], g[2]); return [g[0] / n + ox, g[1] / n + oy, g[2] / n + oz]; });
    }
    const sunH = altAz(ss.sun.v), moonH = altAz(moon.v), sunR = 959.63 / 3600 / Math.hypot(...ss.sun.p), sep = T.angleBetween(moon.v, ss.sun.v), valid = E.ephemValidity(s.jdTt, 'sun');
    const eclipse = sep < sunR + moon.radius && sunH.alt > -1 ? (sep < moon.radius - sunR ? 'total' : sep < sunR - moon.radius ? 'annular' : 'partial') : null;
    return { jdTt: s.jdTt, greyed: S.isGreyed(valid), valid, sun: { v: ss.sun.v, alt: sunH.alt, az: sunH.az, lon: ss.sun.lon, radius: sunR, eclipse }, moon: { ...moon, alt: moonH.alt, az: moonH.az, waxing: elong < 180, sig, arc }, planets: ss.planets.map((p) => ({ ...p, ...altAz(p.v) })), light: S.skyLight(sunH.alt, moonH.alt, moon.k) };
  }
  _calibrate() {
    const sp = this.sphere, cam = sp.readCamera(), keepRot = sp.rot || 0, ra = cam.ra, dec = clamp(cam.dec, -60, 60);
    sp.setCamera(ra, dec, Math.min(cam.fov, 60));
    const ang = (r2, d2) => { const a = sp.world2screen(ra, dec), b = sp.world2screen(r2, d2); return a && b ? Math.atan2(b.x - a.x, -(b.y - a.y)) * R2D : null; };
    sp.setRotation(0); const n0 = ang(ra, dec + 1), e0 = ang(ra + 1 / Math.cos(dec * D2R), dec);
    sp.setRotation(40); const n1 = ang(ra, dec + 1);
    sp.setRotation(keepRot); sp.setCamera(cam.ra, cam.dec, cam.fov);
    return n0 !== null && e0 !== null && n1 !== null && Math.abs(Math.abs(wrap180(n1 - n0)) - 40) <= 5 && !!(this.conv = { s: Math.sign(wrap180(n1 - n0)), h: Math.sign(wrap180(n0 - e0)), n0 });
  }
  _horizonView(M, cam) { const c = T.mtxv(M, T.vecFromAltAz(cam.az, cam.alt)), { s, h, n0 } = this.conv || { s: 1, h: 1, n0: 0 }; return { c, rot: wrap180(s * (h * T.positionAngle(c, T.mtxv(M, [0, 0, 1])) - n0)), fov: cam.fov }; }
  _apply(view) {
    const { ra, dec } = T.raDecFromVec(view.c), prev = this._lastApplied;
    if (prev && Math.abs(prev.ra - ra) < 1e-6 && Math.abs(prev.dec - dec) < 1e-6 && Math.abs(prev.fov - view.fov) < 1e-6 && Math.abs(prev.rot - view.rot) < 1e-6) return;
    this._lastApplied = { ra, dec, fov: view.fov, rot: view.rot };
    this.sphere.setCamera(ra, dec, view.fov); this.sphere.setRotation(view.rot);
  }
  _defaultCam(lat, W, H) { const fov = W > H * 1.2 ? 112 : 100; return { az: lat >= 0 ? 0 : 180, alt: clamp(Math.asin(clamp(0.72 * Math.sin(fov / 2 * D2R) * H / Math.max(1, W), 0, 0.99)) * R2D, 6, 40), fov }; }
  _homeCam(s, lat, b, W, H) {
    const fov = W > H * 1.2 ? 104 : 94, M = T.horizonMatrix(s.prec, s.theta, lat);
    const alt = clamp(Math.asin(clamp(0.42 * Math.sin(fov / 2 * D2R) * H / Math.max(1, W), 0, 0.99)) * R2D, 12, 18);
    // During sunrise, daytime, or sunset, face the real Sun's direction (with a slight golden framing offset)
    if (b && b.sun.alt > -8) {
      const sunAz = wrap360(b.sun.az);
      const lift = b.sun.alt > 22 ? clamp(alt + (b.sun.alt - 22) * 0.25, 14, 26) : alt;
      return { az: sunAz, alt: lift, fov };
    }
    // At night, pick a sweeping azimuth where the Milky Way, Orion, or bright planets/Moon rise well above the horizon
    const anchors = [
      [266.4, -29.0, 2.4], [290, -10, 1.4], [306, 40, 1.8], [83.8, -5.4, 2.1], [65, 22, 1.2],
      [165, -58, 1.6], [190, -61, 1.5], [10, 41.3, 1.1], [350, 58, 1.1], [105, -22, 1.1],
    ].map(([ra, dec, w]) => ({ v: T.vecFromRaDec(ra, dec), w }));
    if (b) {
      if (b.moon.alt > 10 && b.moon.k > 0.12) anchors.push({ v: b.moon.v, w: 1.6 });
      for (const p of b.planets) if (p.alt > 10 && p.mag < 1.5) anchors.push({ v: p.v, w: 1.3 });
    }
    const pts = anchors.map((a) => ({ ...T.altAzFromVec(T.mxv(M, a.v)), w: a.w })).filter((p) => p.alt > 10 && p.alt < 68);
    let bestAz = lat >= 0 ? 180 : 0, bestScore = -1;
    for (let az = 0; az < 360; az += 15) {
      let sc = 0;
      for (const p of pts) {
        const d = Math.abs(wrap180(p.az - az));
        if (d < 46) sc += p.w * Math.cos(d * D2R * 1.6) * (1 - Math.abs(p.alt - 32) / 52);
      }
      if (sc > bestScore) { bestScore = sc; bestAz = az; }
    }
    return { az: bestAz, alt, fov };
  }
  async enterHome(place, when, { instant = false, keepCam = false } = {}) {
    if (!this.sphere.ok) throw new Error('The sky map has not loaded yet. Try again in a moment.');
    let starsErr = null; this._loadCardMod(); await this.loadStars().catch((e) => { starsErr = e; });
    const wasActive = this.active && this.mode !== 'leave';
    if (!this.conv && !this._calibrate()) this.conv = null;
    const spCam = this.sphere.readCamera();
    const fromView = wasActive && this.lastView ? this.lastView : { c: T.vecFromRaDec(spCam.ra, spCam.dec), rot: this.sphere.rot || 0, fov: spCam.fov };
    const cleanWhen = { year: when.year, month: when.month, day: when.day, hour: when.hour, minute: when.minute };
    const jd1 = jdFromLocal(cleanWhen, place.lon), s1 = T.skyState(jd1, place.lon);
    const W = this.input.clientWidth || window.innerWidth, H = this.input.clientHeight || window.innerHeight;
    Object.assign(this, {
      home: true, liveNow: !!when.liveNow, skipSpin: false, place: { ...place }, when: cleanWhen, opts: { home: true },
      jd0: jd1, jd1, s0: s1, s1, fromView, starsErr, aim: null, _ascent: null, _lastApplied: null,
    });
    this.b0 = this.b1 = this._bodies(s1);
    if (!keepCam) this.cam = this._homeCam(s1, place.lat, this.b1, W, H);
    if (this.target && this.aimPending && this.stars) { this.cam = this._camFor(this.target, s1, place.lat, W, H); this.aimPending = false; }
    this.closeCard(); this.jd0Tt = this.jd1Tt = s1.jdTt; this.clock.setJd(this.jd1Tt);
    this.movers = []; this._moverSet = new Set(); this._clearTrails();
    this.input.hidden = false; this.hud.box.hidden = true; this.hud.box.classList.remove('on', 'landed');
    if (instant || reduceMotion()) {
      this.groundA = this.overlayA = this.bodyA = this.washA = 1; this.trailA = this.speed = 0;
      this.epj = s1.epj; this.jd = this.jdShown = jd1; this.bodies = this.b1; this.washL = this.b1.light;
      this.M = T.horizonMatrix(s1.prec, s1.theta, place.lat);
      const view = this._horizonView(this.M, this.cam);
      this._apply(view); this.lastView = view; this.viewC = view.c;
      this.skyLine = skyLines(this.b1); this.mode = 'landed'; this.t = 0;
      this.onChange();
    } else {
      this.skipSpin = true; this.fromGroundA = wasActive ? this.groundA : 0;
      this.overlayA = wasActive ? this.overlayA : 0; this.bodyA = wasActive ? this.bodyA : 0; this.washA = wasActive ? this.washA : 0;
      this.mode = 'enter'; this.t = 0; this.onChange();
    }
  }
  zoomBy(factor) {
    if (this.mode !== 'landed') return;
    const toFov = clamp(this.cam.fov * factor, 25, 140);
    if (reduceMotion()) { this.cam.fov = toFov; this.aim = null; }
    else this.aim = { from: { ...this.cam }, to: { az: this.cam.az, alt: this.cam.alt, fov: toFov }, t: 0 };
  }
  /** Drive the smooth camera ascent above the atmosphere (p in [0, 1]) from the landed Earth horizon into the local overhead sky. */
  setAscent(p, { toAlt = 68, toFov = 85 } = {}) {
    if (!this.active || this.mode !== 'landed') return;
    const clamped = clamp(p, 0, 1);
    if (clamped <= 0) { this._ascent = null; return; }
    if (!this._ascent) this._ascent = { from: { ...this.cam }, toAlt, toFov, p: clamped };
    else { this._ascent.p = clamped; this._ascent.toAlt = toAlt; this._ascent.toFov = toFov; }
  }
  centreRaDec() {
    if (!this.active || !this.lastView) return null;
    const { ra, dec } = T.raDecFromVec(this.lastView.c);
    return { ra, dec, fov: this.lastView.fov, rot: this.lastView.rot || 0 };
  }

  async start(place, when, opts = {}) {
    if (!this.sphere.ok) throw new Error('The sky map has not loaded yet. Try again in a moment.');
    let starsErr = null; this._loadCardMod(); await this.loadStars().catch((e) => { starsErr = e; });
    this.home = false; this.skipSpin = false; this.liveNow = false;
    const chain = this.active && this.place && this.place.lat === place.lat && this.place.lon === place.lon && (this.mode === 'landed' || this.mode === 'land');
    const nowYear = new Date().getUTCFullYear(), jd1 = jdFromLocal(when, place.lon);
    const jd0 = chain ? this.jd1 : jdFromLocal({ ...when, year: nowYear, day: Math.min(when.day, T.daysInMonth(nowYear, when.month)) }, place.lon);
    if (!this.conv && !this._calibrate()) this.conv = null;
    const spCam = this.sphere.readCamera(), fromView = chain ? null : { c: T.vecFromRaDec(spCam.ra, spCam.dec), rot: this.sphere.rot || 0, fov: spCam.fov };
    if (!chain) { this.cam = this._defaultCam(place.lat, this.input.clientWidth || window.innerWidth, this.input.clientHeight || window.innerHeight); this._clearTrails(); }
    Object.assign(this, { place: { ...place }, when: { ...when }, opts, jd0, jd1, s0: T.skyState(jd0, place.lon), s1: T.skyState(jd1, place.lon), fromView, lastView: null, starsErr });
    if (this.target && this.aimPending && this.stars) { this.cam = this._camFor(this.target, this.s1, place.lat, this.input.clientWidth || window.innerWidth, this.input.clientHeight || window.innerHeight); this.aimPending = false; }
    this.aim = null; this.closeCard(); this.jd0Tt = this.s0.jdTt; this.jd1Tt = this.s1.jdTt; this.clock.setJd(this.jd0Tt);
    this.b0 = this._bodies(this.s0); this.b1 = this._bodies(this.s1);
    const days = jd1 - jd0, raw = this.s1.theta - this.s0.theta, K = Math.abs(days) < 3 ? 0 : clamp(Math.round(2 + Math.log10(Math.abs(days)) / 2), 2, 5);
    this.dTheta = raw + TAU * Math.round(((Math.abs(days) < 3 ? TAU * SIDEREAL * days : Math.sign(days) * TAU * K) - raw) / TAU);
    this.spinDur = Math.abs(days) < 3 ? 2.2 : clamp(5.2 + 1.6 * Math.log10(1 + Math.abs(this.s1.epj - this.s0.epj) / 100), 4, 9.5);
    this._pickMovers(); this.overlayA = chain ? this.overlayA : 0;
    this.input.hidden = this.hud.box.hidden = false; this.hud.box.classList.remove('landed'); this.hud.live.textContent = '';
    if (reduceMotion()) { this.clock.setJd(this.jd1Tt); this.groundA = 1; this._land(true); } else this._phase(chain ? 'spin' : 'enter');
    this.onChange();
  }
  returnToday() { if (!this.place || !this.when) return; const y = new Date().getUTCFullYear(); return this.start(this.place, { ...this.when, year: y, day: Math.min(this.when.day, T.daysInMonth(y, this.when.month)) }); }
  leave() { if (!this.active || this.mode === 'leave') return; if (reduceMotion() || !this.lastView) return this.exitNow(); this.leaveFrom = this.lastView; this._phase('leave'); this.onChange(); }
  exitNow() {
    if (!this.active) return;
    this.mode = 'off'; this.home = false; this.skipSpin = false; this._ascent = null; this._lastApplied = null; this.sphere.setRotation(0); this.closeCard(); this._restoreCredit();
    this.input.hidden = this.hud.box.hidden = true; this.hud.box.classList.remove('on', 'landed');
    this.groundA = this.overlayA = 0; this._clearTrails(); this.cursor = null; this.onChange();
  }
  _phase(m) { this.mode = m; this.t = 0; if (m === 'spin') { this.clock.setJd(this.jd0Tt); this.clock.tweenTo(this.jd1Tt, { durationMs: this.spinDur * 1000, ease: ease3 }); this.clock.tick(this._wall); } }
  _land(instant) {
    this.mode = instant ? 'landed' : 'land'; this.t = 0; this.jd = this.jd1; this.speed = 0;
    if (instant) { this.overlayA = 1; this.trailA = 0; this._clearTrails(); }
    const w = this.when, cal = T.calendarFromJd(this.jd1), sky = (this.skyLine = this.b1 ? skyLines(this.b1) : null);
    this.hud.live.textContent = `The sky over ${this.place.label} on ${w.day} ${T.MONTHS[w.month - 1]} ${T.fmtYear(w.year)} at ${pad2(w.hour)}:${pad2(w.minute)} local solar time${cal.julian ? ' (Julian calendar)' : ''}.${sky ? ` ${sky.spoken}` : ''}`;
    this.hud.box.classList.add('landed'); this.onChange();
  }
  _pickMovers() {
    this.movers = []; this._moverSet = new Set(); if (!this.stars) return;
    const out = []; for (const s of this.stars) { const v0 = starAt(s.st, MAP_EPOCH).v, d = T.angleBetween(v0, starAt(s.st, this.s1.epj).v); if (d >= MOVER_MIN_DEG) out.push({ s, v0, d }); }
    this.movers = out.sort((a, b) => a.s.v - b.s.v).slice(0, MOVER_MAX); this._moverSet = new Set(this.movers.map((m) => m.s));
  }

  _bindInput() {
    const n = this.input, rel = (e) => { const r = n.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    let drag = null, down = null; n.tabIndex = 0; const end = () => { drag = null; n.classList.remove('dragging'); };
    n.addEventListener('pointerdown', (e) => { if (this.mode !== 'landed') { down = null; return; } down = rel(e); this.aim = null; drag = { x: e.clientX, y: e.clientY, az: this.cam.az, alt: this.cam.alt }; try { n.setPointerCapture(e.pointerId); } catch (_) { /* synthetic */ } n.classList.add('dragging'); });
    n.addEventListener('pointermove', (e) => { this.cursor = rel(e); if (!drag) return; const k = this.cam.fov / Math.max(1, n.clientWidth); this.cam.az = wrap360(drag.az - (e.clientX - drag.x) * k); this.cam.alt = clamp(drag.alt + (e.clientY - drag.y) * k, 0, 80); });
    n.addEventListener('pointerup', (e) => { const up = rel(e), d = down; down = null; end(); if (this.mode === 'landed' && S.isClick(d, up)) this._pick(up.x, up.y); });
    n.addEventListener('dblclick', (e) => {
      if (this.mode !== 'landed' || !this.onSkyDblClick || !this.M) return;
      const p = rel(e), w = this.sphere.screen2world(p.x, p.y);
      if (!w) return;
      if (T.mxv(this.M, T.vecFromRaDec(w.ra, w.dec))[2] <= 0.01) return;   // ignore clicks below the horizon
      this.onSkyDblClick(w.ra, w.dec);
    });
    n.addEventListener('pointercancel', () => { down = null; end(); }); n.addEventListener('pointerleave', () => { if (!drag) this.cursor = null; });
    n.addEventListener('wheel', (e) => { e.preventDefault(); if (this.mode === 'landed') { this.aim = null; this.cam.fov = clamp(this.cam.fov * Math.exp(e.deltaY * 0.0012), 25, 150); } }, { passive: false });
    n.addEventListener('keydown', (e) => {
      if (this.mode !== 'landed') return;
      const st = this.cam.fov / 20, act = { ArrowLeft: () => (this.cam.az = wrap360(this.cam.az - st)), ArrowRight: () => (this.cam.az = wrap360(this.cam.az + st)), ArrowUp: () => (this.cam.alt = clamp(this.cam.alt + st, 0, 80)), ArrowDown: () => (this.cam.alt = clamp(this.cam.alt - st, 0, 80)), '+': () => (this.cam.fov = clamp(this.cam.fov / 1.15, 25, 150)), '=': () => (this.cam.fov = clamp(this.cam.fov / 1.15, 25, 150)), '-': () => (this.cam.fov = clamp(this.cam.fov * 1.15, 25, 150)) }[e.key];
      if (act) { act(); this.aim = null; e.preventDefault(); }
    });
    if (this.cardEl) window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && this.cardOpen) { e.preventDefault(); e.stopImmediatePropagation(); this.closeCard(); } }, true);
  }

  _loadCardMod() {
    if (!this._cardLoading && (this.cardEl || this.creditEl)) this._cardLoading = import('./rewind-card.js').then((m) => { this.cardMod = m; this._creditSig = null; }).catch((e) => console.warn('rewind: the card module did not load', e));
    return this._cardLoading || Promise.resolve();
  }
  closeCard() { this.cardOpen = null; if (this.cardEl && !this.cardEl.hidden) { this.cardEl.hidden = true; this.cardEl.replaceChildren(); } }
  _pick(x, y) { const hit = S.pickHit(this._hits, x, y); if (!hit) this.closeCard(); else if (!this.cardOpen || this.cardOpen.kind !== hit.kind || this.cardOpen.id !== hit.id) this._openCard(hit); }
  _where(v) { const h = T.altAzFromVec(T.mxv(this.M, v)); return { place: this.place.label, alt: h.alt, az: h.az, dir: dirName(h.az) }; }
  cardModelFor(hit) {
    const m = this.cardMod, b = this.bodies; if (!m) return null;
    if (hit.kind === 'dso') { const o = this.dso?.objs.find((x) => x.id === hit.id); return o ? m.dsoCardModel(o, { where: this._where(this._drift(o)), anchorName: o.anchor?.name || null }) : null; }
    if (!b) return null;
    const base = { jdTt: b.jdTt, moonDiameterDeg: E.MOON_MEAN_DIAMETER_DEG };
    if (hit.kind === 'sun' || hit.kind === 'moon') { const bb = b[hit.kind]; return m.bodyCardModel({ ...base, kind: hit.kind, name: hit.kind === 'sun' ? 'Sun' : 'Moon', b: bb, validity: E.ephemValidity(b.jdTt, hit.kind), where: this._where(bb.v), ...(hit.kind === 'moon' ? { caveat: this.skyLine?.caveat || '' } : {}) }); }
    const p = b.planets.find((x) => x.name === hit.id);
    return p ? m.bodyCardModel({ ...base, kind: 'planet', name: p.name, b: p, validity: E.ephemValidity(b.jdTt, p.id), where: this._where(p.v) }) : null;
  }
  _flyTargetFor(hit) {
    if (hit.kind === 'dso') {
      const o = this.dso?.objs.find((x) => x.id === hit.id); if (!o) return null;
      const { ra, dec } = T.raDecFromVec(this._drift(o));
      return { ra, dec, name: o.name, sel: o.rec?.id ? [o.rec.id] : [] };
    }
    const b = this.bodies; if (!b) return null;
    if (hit.kind === 'sun' || hit.kind === 'moon') {
      const { ra, dec } = T.raDecFromVec(b[hit.kind].v);
      return { ra, dec, name: hit.kind === 'sun' ? 'Sun' : 'Moon', sel: [`ss:${hit.kind}`] };
    }
    const p = b.planets.find((x) => x.name === hit.id); if (!p) return null;
    const { ra, dec } = T.raDecFromVec(p.v);
    return { ra, dec, name: p.name, sel: [`ss:${p.name.toLowerCase()}`] };
  }
  async _openCard(hit) {
    if (!this.cardEl) return; if (!this.cardMod) await this._loadCardMod(); if (this.mode !== 'landed') return;
    const model = this.cardModelFor(hit); if (!model) return;
    const ft = this.onFly3D ? this._flyTargetFor(hit) : null;
    this.cardMod.renderCard(this.cardEl, model, { onClose: () => this.closeCard(), ...(ft ? { onFly3D: () => { this.closeCard(); this.onFly3D(ft); } } : {}) });
    this.cardEl.hidden = false; this.cardOpen = { kind: hit.kind, id: hit.id };
  }
  _credits() {
    const box = this.creditEl, m = this.cardMod; if (!box || !m) return;
    const sig = [...this._drawn].sort().join('|'); if (sig === this._creditSig || this._wall - this._creditT < 250) return;
    if (this._creditSig === null && !this._creditSaved) this._creditSaved = { html: box.innerHTML, hidden: box.hidden };
    this._creditSig = sig; this._creditT = this._wall;
    m.renderCredits(box, m.rewindCreditItems(S.drawnRecords(this.dso?.objs || [], this._drawn), this.dso?.credit || {}));
  }
  _restoreCredit() { const box = this.creditEl, saved = this._creditSaved; this._creditSig = null; this._creditT = -1e9; this._creditSaved = null; if (box && saved) { box.innerHTML = saved.html; box.hidden = saved.hidden; } }
  readouts() {
    const c = this.cam; let cursor = this.landed ? 'Drag to look around' : 'Turning the sky…';
    if (this.landed && this.cursor && this.M) { const w = this.sphere.screen2world(this.cursor.x, this.cursor.y); if (w) { const h = T.altAzFromVec(T.mxv(this.M, T.vecFromRaDec(w.ra, w.dec))); cursor = `Altitude ${h.alt.toFixed(1)}°  Azimuth ${h.az.toFixed(1)}° ${dirName(h.az)}`; } }
    return { centre: `Facing ${dirName(c.az)} · ${Math.round(c.alt)}° up · ${Math.round(c.fov)}°`, cursor, layer: `SPHEREx all-sky map, turned to ${T.fmtYear(this.landed ? this.when.year : T.calendarFromJd(this.jd || this.jd0 || T.JD2000).year)}` };
  }

  frame(dt, ctx, W, H, dpr) {
    if (!this.active) return;
    this.t += dt; this._wall += dt * 1000; this.targetT += dt;
    let st = this.s1, view = null, jd = this.jd1;
    if (this.mode === 'enter') {
      const dur = this.skipSpin ? HOME_ENTER_S : ENTER_S, p = clamp(this.t / dur, 0, 1), e = smooth(p); st = this.s0; jd = this.jd0;
      const to = this._horizonView(T.horizonMatrix(st.prec, st.theta, this.place.lat), this.cam), fr = this.fromView;
      view = { c: slerp(fr.c, to.c, e), rot: fr.rot + wrap180(to.rot - fr.rot) * e, fov: lerpLog(fr.fov, to.fov, e) };
      this.groundA = this.skipSpin ? lerp(this.fromGroundA, 1, e) : e;
      this.bodyA = this.washA = e; if (this.skipSpin) this.overlayA = e;
      this.speed = 0; this.bodies = this.b0; this.washL = this.b0.light;
      if (p >= 1) { if (this.skipSpin) { this.skipSpin = false; this._land(true); } else this._phase('spin'); }
    } else if (this.mode === 'spin') {
      const p = clamp(this.t / this.spinDur, 0, 1), e = ease3(p), jdTt = this.clock.tick(this._wall).jd, pe = S.tweenProgress(jdTt, this.jd0Tt, this.jd1Tt, e);
      jd = p >= 1 ? this.jd1 : S.utFromTt(jdTt); const s = T.skyState(jd, this.place.lon);
      st = { epj: s.epj, prec: s.prec, theta: this.s0.theta + this.dTheta * pe };
      this.speed = Math.abs(this.dTheta * ease3D(p) / this.spinDur) / TAU; this.trailA = this.groundA = 1; this.overlayA = Math.max(0, this.overlayA - dt * 3); this.bodyA = 0;
      this.washL = p < 0.5 ? this.b0.light : this.b1.light; this.washA = p < 0.5 ? 1 - smooth(p / 0.15) : smooth((p - 0.85) / 0.15);
      if (p >= 1) { st = this.s1; this._land(false); }
    } else if (this.mode === 'land') {
      const p = clamp(this.t / LAND_S, 0, 1), sp = smooth(p);
      this.overlayA = Math.max(this.overlayA, sp); this.trailA = 1 - sp; this.speed = 0; this.bodies = this.b1; this.bodyA = sp; this.washL = this.b1.light; this.washA = 1;
      if (p >= 1) { this.mode = 'landed'; this.trailA = 0; this._clearTrails(); }
    } else if (this.mode === 'landed') {
      if (this._ascent) {
        const a = this._ascent, p = clamp(a.p, 0, 1), e = smooth(p);
        this.cam = { az: a.from.az, alt: lerp(a.from.alt, a.toAlt, e), fov: lerpLog(a.from.fov, a.toFov, e) };
        this.groundA = 1 - smooth(clamp(p / 0.48, 0, 1));
        this.washA = 1 - smooth(clamp((p - 0.10) / 0.68, 0, 1));
        this.overlayA = 1 - smooth(clamp((p - 0.18) / 0.64, 0, 1));
        this.bodyA = 1 - smooth(clamp((p - 0.22) / 0.60, 0, 1));
        this.bodies = this.b1; this.washL = this.b1.light;
        const M0 = T.horizonMatrix(st.prec, st.theta, this.place.lat);
        const hv = this._horizonView(M0, this.cam);
        const rotUnwind = smooth(clamp((p - 0.40) / 0.60, 0, 1));
        view = { c: hv.c, rot: hv.rot * (1 - rotUnwind), fov: hv.fov };
      } else {
        if (this.aim) {   // turning to a found target: the shorter way round in azimuth, zoom on a log scale
          const a = this.aim, e = ease3(clamp((a.t += dt) / AIM_S, 0, 1));
          this.cam = { az: wrap360(a.from.az + wrap180(a.to.az - a.from.az) * e), alt: lerp(a.from.alt, a.to.alt, e), fov: lerpLog(a.from.fov, a.to.fov, e) };
          if (a.t >= AIM_S) this.aim = null;
        }
        this.bodies = this.b1; this.bodyA = this.washA = 1; this.washL = this.b1.light;
      }
    }
    else if (this.mode === 'leave') {
      const p = clamp(this.t / LEAVE_S, 0, 1), e = smooth(p), fr = this.leaveFrom;
      this.bodies = this.b1; this.bodyA = Math.min(this.bodyA, 1 - e); this.washL = this.b1.light; this.washA = this.groundA = 1 - e; this.overlayA = Math.min(this.overlayA, 1 - e);
      view = { c: fr.c, rot: fr.rot - fr.rot * e, fov: lerpLog(fr.fov, 85, e) };
      if (p >= 1) { this._apply(view); this.exitNow(); return; }
    }
    this.epj = st.epj; this.jdShown = jd; const M = this.M = T.horizonMatrix(st.prec, st.theta, this.place.lat);
    if (!view) view = this._horizonView(M, this.mode === 'spin' ? { ...this.cam, fov: this.cam.fov * (1 + 0.1 * Math.sin(Math.PI * clamp(this.t / this.spinDur, 0, 1))) } : this.cam);
    this._apply(view); this.lastView = view; this.viewC = view.c; this.cosView = Math.cos(Math.min(100, view.fov * 0.72 + 8) * D2R); this.pxDeg = W / Math.max(1, view.fov);
    this._draw(ctx, M, W, H, dpr); this._hud(jd); this._credits();
  }

  _proj(v) { const { ra, dec } = T.raDecFromVec(v); return this.sphere.world2screen(ra, dec); }
  _clearTrails() { this.tctx.setTransform(1, 0, 0, 1, 0, 0); this.tctx.clearRect(0, 0, this.trail.width, this.trail.height); this.prevTrail = null; }
  _pvSin(v, sLim) { return T.dot(this.M[2], v) < sLim || T.dot(v, this.viewC) < this.cosView ? null : this._proj(v); }
  _polylines(ctx, lines, toV, lim) {
    const sLim = Math.sin(lim * D2R), jump = 0.8 * (this._W + this._H); ctx.beginPath();
    for (const line of lines) {
      let pen = false, prev = null;
      for (const p of line) { const q = this._pvSin(toV(p), sLim); if (!q || (prev && Math.abs(q.x - prev.x) + Math.abs(q.y - prev.y) > jump)) { pen = false; prev = q; if (!q) continue; } pen ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y); pen = true; prev = q; }
    }
    ctx.stroke();
  }

  _draw(ctx, M, W, H, dpr) {
    const m2 = M[2], sinM2 = Math.sin(-2 * D2R), lay = this.layers, oa = this.overlayA;
    this._W = W; this._H = H; this._hits = []; this._drawn = new Set();
    const day = lay.daylight && this.washL, L = day ? this.washL : S.NIGHT, wa = day ? this.washA : 0;
    const night = 1 - wa * (1 - L.lineA), mlim = lerp(6, L.mlim, wa), dsoA = 1 - wa * (1 - L.dsoA), seen = (mag) => clamp(mlim - mag + 0.5, 0, 1);
    const fov = this.lastView ? this.lastView.fov : 100, lab = this.L = new S.Labeler(ctx, W, H, this._labelWidths);
    ctx.save();
    if (this.speed > 0.02) { ctx.fillStyle = `rgba(5,7,11,${0.55 * clamp(this.speed / 0.7, 0, 1)})`; ctx.fillRect(0, 0, W, H); }
    if (day && wa > 0.003) {
      const hz = this._proj(T.mtxv(M, T.vecFromAltAz(this.cam.az, 0))), top = this._proj(T.mtxv(M, T.vecFromAltAz(this.cam.az, Math.min(85, this.cam.alt + fov * 0.3))));
      S.drawWash(ctx, W, H, L, wa, hz ? hz.y : H, top ? top.y : 0, this.bodies && this.bodies.sun.alt < 6 ? this._proj(T.mtxv(M, T.vecFromAltAz(this.bodies.sun.az, 0))) : null, this.pxDeg);
    }
    if (this.trailA > 0.003 && this.trailStars) this._trails(ctx, m2, W, H, dpr);
    if (this.sky && lay.borders) { ctx.lineWidth = 1; ctx.setLineDash([3, 4]); ctx.strokeStyle = `rgba(150,176,230,${(0.1 + 0.16 * oa) * night})`; this._polylines(ctx, this.sky.borders, (v) => v, -2); ctx.setLineDash([]); }
    if (lay.lines && (this.sky || this.asterismLines)) { ctx.lineWidth = 1; ctx.strokeStyle = `rgba(150,184,240,${(0.13 + 0.27 * oa) * night})`; this._polylines(ctx, this.sky ? this.sky.figLines : this.asterismLines, (s) => this._at(s), -3); }
    if (this.target && oa > 0.02) this._targetDraw(ctx, M, oa, lab);   // what "Find in the sky" chose, outlined in gold
    if (!this.home) this._precession(ctx, m2, this.epj, oa, night);
    if (this.dso && lay.deepsky && oa > 0.02) this._deepSky(ctx, fov, oa * dsoA);
    const ma = this.mode === 'spin' ? 0.9 : Math.max(oa, this.mode === 'enter' ? 0 : 0.9);
    for (const m of this.movers) {
      const v = this._at(m.s), vis = seen(m.s.v), altV = T.dot(m2, v); if ((altV <= sinM2 && T.dot(m2, m.v0) <= sinM2) || vis < 0.02) continue;
      const a = this._proj(m.v0), b = this._proj(v); if (!a || !b) continue;
      const bright = clamp((6.5 - m.s.v) / 6, 0.25, 1), k = ma * vis;
      if (Math.hypot(b.x - a.x, b.y - a.y) > 3) {
        ctx.strokeStyle = `rgba(242,184,75,${0.45 * k * bright})`; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
        ctx.strokeStyle = `rgba(233,230,223,${0.5 * k * bright})`; ctx.beginPath(); ctx.arc(a.x, a.y, 3.5 + 2 * bright, 0, TAU); ctx.stroke();
      }
      ctx.fillStyle = `rgba(242,184,75,${k * (0.55 + 0.45 * bright)})`; ctx.beginPath(); ctx.arc(b.x, b.y, 1.6 + 2.2 * bright, 0, TAU); ctx.fill();
      if (m.s.name && altV > 0) lab.add({ text: m.s.name, x: b.x, y: b.y - 1, prio: 2 + m.s.v / 10, font: `500 12px ${FONT_SANS}`, size: 12, color: 'rgba(242,184,75,$a)', alpha: oa * vis });
    }
    if (lay.bodies && this.bodies && this.bodyA > 0.003) this._bodiesDraw(ctx, this.bodies, this.bodyA, mlim, lab);
    if (lay.snames && this.named && oa > 0.02) {
      const vmax = fov > 95 ? LABEL_V : fov > 60 ? 2.6 : 3.6, s1 = Math.sin(D2R), ts = this.target?.kind === 'star' ? this.target.ref : null;
      for (const s of this.named) if (!this._moverSet.has(s) && s !== ts && (s.v < vmax || ALWAYS_LABEL.has(s.hip))) {
        const vis = seen(s.v), q = vis >= 0.02 ? this._pvSin(this._at(s), s1) : null;
        if (q) lab.add({ text: s.name, x: q.x, y: q.y - 1, prio: 3 + s.v / 10, font: `500 12px ${FONT_SANS}`, size: 12, color: 'rgba(233,230,223,$a)', alpha: 0.82 * oa * vis });
      }
    }
    if (this.sky && lay.cnames && oa > 0.02) {
      const rmax = fov > 120 ? 1 : fov > 85 ? 2 : 3, s4 = Math.sin(4 * D2R), tc = this.target?.kind === 'con' ? this.target.ref : null;
      for (const c of this.sky.cons) if (c.rank <= rmax && c !== tc) { const q = this._pvSin(this._driftCon(c), s4); if (q) lab.add({ text: c.name.toUpperCase(), x: q.x, y: q.y, prio: 5 + c.rank, mode: 'centre', font: `600 10px ${FONT_SANS}`, size: 10, spacing: 1.6, color: 'rgba(150,184,240,$a)', alpha: 0.75 * oa * night }); }
    }
    lab.flush(); if (this.groundA > 0.003) this._ground(ctx, M, W, H, wa * clamp((L.h + 8) / 14, 0, 1));
    ctx.restore();
  }

  /** The found target in gold: a constellation's figure and name, a ring round a star, object or body, or, below the horizon, a mark on it. */
  _targetDraw(ctx, M, oa, lab) {
    const e = this.target, gold = (a) => `rgba(242,184,75,${a.toFixed(3)})`;
    const a = oa * (0.55 + 0.45 * smooth(this.targetT / 0.6)) * (1 + 0.35 * Math.exp(-this.targetT / 1.2) * Math.sin(this.targetT * 6));
    let v = null, ring = 9, label = e.name;
    if (e.kind === 'con') {
      if (!this.sky) return;
      v = this._driftCon(e.ref);
      ctx.save(); ctx.lineWidth = 1.8; ctx.strokeStyle = gold(0.85 * a);
      this._polylines(ctx, this.sky.figById.get(e.ref.abbr) || [], (s) => this._at(s), -3);
      ctx.restore();
      label = e.name.toUpperCase(); ring = 0;
    } else if (e.kind === 'star') {
      v = this._at(e.ref);
      if (this._moverSet.has(e.ref)) label = '';   // already named in gold beside its mark
    } else if (e.kind === 'dso') {
      v = this._drift(e.ref); ring = 12;
    } else if (this.bodies && this.layers.bodies) {
      const b = this.bodies, p = e.ref === 'sun' ? b.sun : e.ref === 'moon' ? b.moon : b.planets.find((x) => x.id === e.ref);
      if (!p) return;
      v = p.v; label = '';   // the bodies carry their own names
      ring = e.ref === 'sun' ? Math.max(9, b.sun.radius * this.pxDeg) + 7 : e.ref === 'moon' ? Math.max(7, b.moon.radius * this.pxDeg) + 7 : 10;
    } else return;
    if (T.mxv(M, v)[2] < 0) {   // below the horizon: a mark on the horizon under it, pointing down
      const q = this._pvSin(T.mtxv(M, T.vecFromAltAz(T.altAzFromVec(T.mxv(M, v)).az, 0)), Math.sin(-D2R));
      if (!q) return;
      ctx.save(); ctx.strokeStyle = gold(0.9 * a); ctx.lineWidth = 1.6; ctx.beginPath();
      ctx.moveTo(q.x - 6, q.y - 12); ctx.lineTo(q.x, q.y - 5); ctx.lineTo(q.x + 6, q.y - 12); ctx.stroke(); ctx.restore();
      lab.block(q.x, q.y - 8, 14, 12);
      lab.add({ text: `${e.name} · below the horizon`, x: q.x, y: q.y - 22, prio: 0.2, mode: 'centre', font: `600 12px ${FONT_SANS}`, size: 12, color: 'rgba(242,184,75,$a)', alpha: a });
      return;
    }
    const q = this._pvSin(v, Math.sin((e.kind === 'con' ? 4 : -1) * D2R));
    if (!q) return;
    if (ring) {
      ctx.save(); ctx.strokeStyle = gold(0.9 * a); ctx.lineWidth = 1.6; ctx.beginPath(); ctx.arc(q.x, q.y, ring, 0, TAU); ctx.stroke(); ctx.restore();
      lab.block(q.x, q.y, 2 * ring + 4, 2 * ring + 4);
    }
    if (label) {
      lab.add(e.kind === 'con'
        ? { text: label, x: q.x, y: q.y, prio: 0.2, mode: 'centre', font: `700 11px ${FONT_SANS}`, size: 11, spacing: 1.6, color: 'rgba(242,184,75,$a)', alpha: a }
        : { text: label, x: q.x, y: q.y, gap: ring + 5, prio: 0.2, font: `600 12px ${FONT_SANS}`, size: 12, color: 'rgba(242,184,75,$a)', alpha: a });
    }
  }

  _deepSky(ctx, fov, a) {
    const pmax = fov > 110 ? 1 : fov > 70 ? 2 : 3, lab = this.L, s2 = Math.sin(2 * D2R); ctx.lineWidth = 1;
    for (const o of this.dso.objs) {
      if (o.prio > pmax) continue;
      const q = this._pvSin(this._drift(o), s2); if (!q) continue;
      const big = o.id === 'lmc' || o.id === 'smc' ? Math.max(6, 4 * this.pxDeg) : 4.5;
      ctx.strokeStyle = `rgba(${o.col},${0.55 * a})`; ctx.beginPath();
      if (o.type === 'gc0') { ctx.moveTo(q.x - 6, q.y); ctx.lineTo(q.x + 6, q.y); ctx.moveTo(q.x, q.y - 6); ctx.lineTo(q.x, q.y + 6); }
      else if (o.isGal) ctx.ellipse(q.x, q.y, big * 1.5, big * 0.75, -0.5, 0, TAU); else ctx.arc(q.x, q.y, big, 0, TAU);
      ctx.stroke(); lab.block(q.x, q.y, 2 * big + 2, 2 * big + 2);
      this._hits.push({ kind: 'dso', id: o.id, x: q.x, y: q.y, r: big * (o.isGal ? 1.5 : 1) }); this._drawn.add(o.id);
      lab.add({ text: o.name, x: q.x, y: q.y, gap: big + 5, prio: 6 + o.prio, font: `italic 400 11.5px ${FONT_SANS}`, size: 11.5, color: `rgba(${o.col},$a)`, alpha: 0.85 * a });
    }
  }

  _bodiesDraw(ctx, b, a, mlim, lab) {
    const fontB = `600 12px ${FONT_SANS}`, grey = !!b.greyed, ga = grey ? S.GREY_ALPHA : 1, s1 = Math.sin(-D2R), s15 = Math.sin(-1.5 * D2R);
    for (const p of b.planets) {
      const vis = p.alt >= -1 ? clamp(mlim - p.mag + 1, 0, 1) : 0, q = vis >= 0.02 ? this._pvSin(p.v, s1) : null; if (!q) continue;
      const r = clamp(2.6 - 0.45 * p.mag, 1.6, 4.6), [cr, cg, cb] = grey ? S.greyRgb(p.rgb).map(Math.round) : p.rgb, av = a * vis * ga;
      const g = ctx.createRadialGradient(q.x, q.y, 0, q.x, q.y, r * 3.2);
      g.addColorStop(0, `rgba(${cr},${cg},${cb},${0.5 * av})`); g.addColorStop(1, `rgba(${cr},${cg},${cb},0)`);
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(q.x, q.y, r * 3.2, 0, TAU); ctx.fill();
      ctx.fillStyle = `rgba(${cr},${cg},${cb},${av})`; ctx.beginPath(); ctx.arc(q.x, q.y, r, 0, TAU); ctx.fill();
      lab.block(q.x, q.y, 2 * r + 4, 2 * r + 4); this._hits.push({ kind: 'planet', id: p.name, x: q.x, y: q.y, r: r * 1.5 });
      lab.add({ text: S.bodyLabel(p.name, grey), x: q.x, y: q.y, gap: r + 6, prio: 1 + p.mag / 100, font: fontB, size: 12, color: `rgba(${cr},${cg},${cb},$a)`, alpha: av });
    }
    const m = b.moon, am = a * ga, mq = m.alt > -1.5 ? this._pvSin(m.v, s15) : null;
    if (mq) {
      if (m.arc) { ctx.save(); ctx.setLineDash([2, 5]); ctx.lineWidth = 2; ctx.lineCap = 'round'; ctx.strokeStyle = `rgba(240,236,222,${0.45 * am})`; this._polylines(ctx, [m.arc], (v) => v, -6); ctx.restore(); }
      const r = Math.max(7, m.radius * this.pxDeg), toward = this._towards(m.v, b.sun.v);
      S.drawMoon(ctx, mq, r, m.k, toward ? Math.atan2(toward.y - mq.y, toward.x - mq.x) : 0, am);
      lab.block(mq.x, mq.y, 2 * r + 6, 2 * r + 6); this._hits.push({ kind: 'moon', id: 'Moon', x: mq.x, y: mq.y, r });
      lab.add({ text: S.bodyLabel('Moon', grey), x: mq.x, y: mq.y, gap: r + 6, prio: 0.5, font: fontB, size: 12, color: 'rgba(240,236,222,$a)', alpha: am });
    }
    const sq = b.sun.alt > -1.5 ? this._pvSin(b.sun.v, s15) : null;
    if (sq) {
      const r = Math.max(9, b.sun.radius * this.pxDeg), as = a * ga; S.drawSun(ctx, sq, r, b.sun.alt, as, grey);
      const em = b.sun.eclipse ? this._pvSin(m.v, s15) : null;
      if (em) { const k = r / (b.sun.radius * this.pxDeg); ctx.fillStyle = `rgba(8,9,12,${as})`; ctx.beginPath(); ctx.arc(sq.x + (em.x - sq.x) * k, sq.y + (em.y - sq.y) * k, m.radius * this.pxDeg * k, 0, TAU); ctx.fill(); }
      lab.block(sq.x, sq.y, 2 * r + 8, 2 * r + 8); this._hits.push({ kind: 'sun', id: 'Sun', x: sq.x, y: sq.y, r });
      lab.add({ text: S.bodyLabel('Sun', grey), x: sq.x, y: sq.y, gap: r + 8, prio: 0, font: fontB, size: 12, color: 'rgba(255,226,170,$a)', alpha: as });
    }
  }
  _towards(a, b) {
    const d = T.dot(a, b), px = b[0] - d * a[0], py = b[1] - d * a[1], pz = b[2] - d * a[2], n = Math.hypot(px, py, pz); if (n < 1e-9) return null;
    const k = Math.tan(D2R) / n, ux = a[0] + k * px, uy = a[1] + k * py, uz = a[2] + k * pz, un = Math.hypot(ux, uy, uz);
    return this._proj([ux / un, uy / un, uz / un]);
  }
  _trails(ctx, m2, W, H, dpr) {
    const tw = Math.round(W * dpr), th = Math.round(H * dpr), tc = this.tctx;
    if (this.trail.width !== tw || this.trail.height !== th) { this.trail.width = tw; this.trail.height = th; this.prevTrail = null; }
    tc.setTransform(dpr, 0, 0, dpr, 0, 0); tc.globalCompositeOperation = 'destination-out'; tc.fillStyle = `rgba(0,0,0,${this.mode === 'spin' ? 0.075 : 0.16})`; tc.fillRect(0, 0, W, H);
    tc.globalCompositeOperation = 'lighter'; const prev = this.prevTrail || new Map(), next = new Map(), lim = W * 0.35;
    if (this.mode === 'spin') {
      tc.lineCap = 'round';
      for (const s of this.trailStars) {
        const v = starAt(s.st, this.epj).v, q = T.dot(m2, v) >= -0.05 ? this._proj(v) : null; if (!q) continue;
        next.set(s, q); const p = prev.get(s); if (!p || Math.hypot(q.x - p.x, q.y - p.y) > lim) continue;
        const k = clamp((TRAIL_V - s.v) / 5, 0, 1); tc.strokeStyle = `rgba(${s.rgb[0]},${s.rgb[1]},${s.rgb[2]},${0.22 + 0.7 * k})`; tc.lineWidth = 0.7 + 2.1 * k;
        tc.beginPath(); tc.moveTo(p.x, p.y); tc.lineTo(q.x, q.y); tc.stroke();
      }
    }
    this.prevTrail = next; tc.globalCompositeOperation = 'source-over'; ctx.globalAlpha = this.trailA; ctx.drawImage(this.trail, 0, 0, W, H); ctx.globalAlpha = 1;
  }
  _precession(ctx, m2, epj, oa, night) {
    if (!this.circle) {
      this.circle = Array.from({ length: 131 }, (_, i) => T.poleOfDate(-13000 + i * 200)); this._todayPole = T.poleOfDate(MAP_EPOCH);
      this.ticks = []; for (let n = -12000; n <= 12000; n += 2000) if (n) { const y = n > 0 ? n : n + 1; this.ticks.push({ y, label: T.fmtYear(y), v: T.poleOfDate(y) }); }
    }
    if (this._precArcEpj !== epj) { this._precArcEpj = epj; this._precArc = Array.from({ length: 91 }, (_, i) => T.poleOfDate(lerp(MAP_EPOCH, epj, i / 90))); }
    const draw = (pts, style, w, dash) => {
      ctx.strokeStyle = style; ctx.lineWidth = w; ctx.setLineDash(dash); ctx.beginPath(); let pen = false;
      for (const v of pts) { const q = T.dot(m2, v) > -0.02 ? this._proj(v) : null; if (!q) { pen = false; continue; } pen ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y); pen = true; }
      ctx.stroke(); ctx.setLineDash([]);
    };
    const lab = this.L;
    draw(this.circle, `rgba(233,230,223,${(0.1 + 0.12 * oa) * Math.max(night, 0.25)})`, 1, [2, 5]);
    draw(this._precArc, `rgba(242,184,75,${0.85 * Math.max(night, 0.35)})`, 1.6, []);
    if (oa > 0.02) {
      ctx.fillStyle = `rgba(233,230,223,${0.6 * oa})`;
      for (const c of this.ticks) if (Math.abs(c.y - epj) >= 700 && Math.abs(c.y - MAP_EPOCH) >= 700 && T.dot(m2, c.v) >= 0) {
        const q = this._proj(c.v); if (!q) continue;
        ctx.beginPath(); ctx.arc(q.x, q.y, 1.6, 0, TAU); ctx.fill();
        lab.add({ text: c.label, x: q.x, y: q.y, gap: 6, prio: 4, font: FONT_MONO, size: 11, color: 'rgba(233,230,223,$a)', alpha: 0.6 * oa * night });
      }
    }
    const qt = Math.abs(epj - MAP_EPOCH) > 30 && T.dot(m2, this._todayPole) > 0 ? this._proj(this._todayPole) : null;
    if (qt) {
      ctx.strokeStyle = `rgba(233,230,223,${0.7 * Math.max(night, 0.35)})`; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(qt.x, qt.y, 4, 0, TAU); ctx.stroke();
      lab.block(qt.x, qt.y, 10, 10); lab.add({ text: 'pole today', x: qt.x, y: qt.y + 1, gap: 9, prio: 3.5, font: FONT_MONO, size: 11, color: 'rgba(233,230,223,$a)', alpha: 0.75 * oa * night });
    }
    const nPole = this._precArc[90], pole = this.place.lat >= 0 ? nPole : [-nPole[0], -nPole[1], -nPole[2]], qp = T.dot(m2, pole) > 0 ? this._proj(pole) : null;
    if (qp) {
      ctx.strokeStyle = `rgba(242,184,75,${0.95 * Math.max(night, 0.4)})`; ctx.lineWidth = 1.4; ctx.beginPath(); ctx.arc(qp.x, qp.y, 7, 0, TAU);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { ctx.moveTo(qp.x + dx * 10, qp.y + dy * 10); ctx.lineTo(qp.x + dx * 16, qp.y + dy * 16); }
      ctx.stroke(); lab.block(qp.x, qp.y, 34, 34);
      lab.add({ text: `${this.place.lat >= 0 ? 'north' : 'south'} celestial pole, ${T.fmtYear(this.when.year)}`, x: qp.x, y: qp.y - 12, gap: 20, prio: 1.5, font: `500 12px ${FONT_SANS}`, size: 12, color: 'rgba(242,184,75,$a)', alpha: oa * Math.max(night, 0.4) });
    }
  }
  _ground(ctx, M, W, H, dayK = 0) {
    const pts = []; for (let k = -89; k <= 89; k += 1.5) { const q = this._proj(T.mtxv(M, T.vecFromAltAz(this.cam.az + k, 0))); if (q) pts.push(q); }
    if (pts.length < 2) return;
    const big = 4 * (W + H), f = pts[0], l = pts.at(-1), topY = pts.reduce((m, p) => Math.min(m, p.y), Infinity);
    ctx.save(); ctx.globalAlpha = this.groundA;
    if (this.home) {
      // Subtle night-sky atmospheric airglow feather just above the curved Earth horizon
      ctx.save(); ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.strokeStyle = dayK > 0.2 ? 'rgba(170,198,232,0.16)' : 'rgba(92,126,184,0.11)'; ctx.lineWidth = 44; ctx.stroke();
      ctx.strokeStyle = dayK > 0.2 ? 'rgba(210,224,242,0.22)' : 'rgba(148,176,220,0.14)'; ctx.lineWidth = 16; ctx.stroke();
      ctx.restore();
    }
    ctx.beginPath(); ctx.moveTo(f.x - big, f.y); for (const p of pts) ctx.lineTo(p.x, p.y);
    ctx.lineTo(l.x + big, l.y); ctx.lineTo(l.x + big, H + big); ctx.lineTo(f.x - big, H + big); ctx.closePath();
    const g = ctx.createLinearGradient(0, Math.max(0, topY), 0, H);
    g.addColorStop(0, `rgba(${[lerp(this.home ? 16 : 22, 74, dayK), lerp(this.home ? 17 : 17, 70, dayK), lerp(this.home ? 24 : 12, 56, dayK)].map(Math.round)},0.97)`);
    g.addColorStop(1, `rgba(${[lerp(5, 34, dayK), lerp(7, 32, dayK), lerp(11, 26, dayK)].map(Math.round)},1)`);
    ctx.fillStyle = g; ctx.fill(); ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.strokeStyle = 'rgba(242,184,75,0.10)'; ctx.lineWidth = 7; ctx.stroke(); ctx.strokeStyle = 'rgba(233,230,223,0.34)'; ctx.lineWidth = 1; ctx.stroke();
    if (this.home) {
      ctx.fillStyle = 'rgba(233,230,223,0.22)';
      for (let deg = 0; deg < 360; deg += 15) {
        if (deg % 45 === 0) continue;
        const q = this._proj(T.mtxv(M, T.vecFromAltAz(deg, 0)));
        if (q && q.x > -10 && q.x < W + 10 && q.y <= H) ctx.fillRect(q.x - 0.5, q.y - 2, 1, 5);
      }
    }
    ctx.font = `600 11px ${FONT_SANS}`; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    for (let i = 0; i < 8; i++) {
      const q = this._proj(T.mtxv(M, T.vecFromAltAz(i * 45, 0))); if (!q || q.x < -20 || q.x > W + 20 || q.y > H) continue;
      ctx.fillStyle = i % 2 ? 'rgba(233,230,223,0.5)' : 'rgba(233,230,223,0.85)'; ctx.fillText(CARDINALS[i], q.x, q.y + 10); ctx.fillRect(q.x - 0.5, q.y - 4, 1, 8);
    }
    ctx.restore();
  }
  _hud(jd) {
    const h = this.hud;
    if (this.home) { h.box.hidden = true; h.box.classList.remove('on'); return; }
    const cal = T.calendarFromJd(jd), landed = this.mode === 'landed' || this.mode === 'land' || this.mode === 'leave';
    let year, sub, legend = '', skyText = '';
    if (landed) {
      const w = this.when, notes = []; year = T.fmtYear(w.year);
      sub = `${w.day} ${T.MONTHS[w.month - 1]} · ${pad2(w.hour)}:${pad2(w.minute)} local solar time · ${this.place.label}${cal.julian ? ' · Julian calendar' : ''}`;
      if (this.starsErr) notes.push('The star list could not be loaded, so star motions, names and trails are not shown.');
      else {
        if (this.movers.length) notes.push('Gold: where fast-moving stars really were. Ring: where the SPHEREx map (2025) shows them.');
        if (this.skyLine?.caveat && this.layers.bodies) notes.push(this.skyLine.caveat);
        if (this.b1?.greyed && this.layers.bodies) notes.push(S.extrapolationNote(this.b1.valid, this.b1.jdTt, T.fmtYear));
        if (this.skyErr) notes.push('The constellations could not be loaded, so only a few star patterns are drawn.');
        if (this.dsoErr) notes.push('The galaxies and nebulae could not be loaded.');
      }
      legend = notes.join(' '); skyText = this.skyLine && this.layers.bodies ? this.skyLine.text : '';
    } else {
      year = T.fmtYear(cal.year);
      sub = this.mode === 'enter' ? `The sky over ${this.place.label}, ${T.MONTHS[this.when.month - 1]} ${this.when.day}` : this.jd1 < this.jd0 ? 'Turning back the sky…' : 'Turning the sky forward…';
    }
    const text = `${year}|${sub}|${legend}|${skyText}`;
    if (text !== this._hudText) { this._hudText = text; h.year.textContent = year; h.sub.textContent = sub; h.legend.textContent = legend; h.legend.hidden = !legend; if (h.sky) { h.sky.textContent = skyText; h.sky.hidden = !skyText; } }
    h.box.classList.toggle('on', this.mode !== 'leave' || this.t < LEAVE_S * 0.4);
  }
}

export class RewindPanel {
  constructor(rewind, { onBeforeStart, onOpen } = {}) {
    this.r = rewind; this.onBeforeStart = onBeforeStart || (() => {}); this.onOpen = onOpen || (() => {});
    const $ = (id) => document.getElementById(id), f = this.f = Object.fromEntries(['place', 'lat', 'lon', 'custom', 'locate', 'year', 'era', 'month', 'day', 'time', 'go', 'today', 'exit', 'error', 'presets', 'layers', 'find', 'find-wrap', 'find-list', 'find-clear', 'find-out', 'find-text', 'find-offers'].map((k) => [k.replace(/-(\w)/g, (_, c) => c.toUpperCase()), $(`rw-${k}`)]));
    this.chosen = null;   // the entry chosen in "Find in the sky"
    const now = new Date(), y = now.getUTCFullYear(), groups = new Map();
    for (const p of PLACES) {
      const opt = el('option', { value: p.id, text: p.label });
      if (!p.region) f.place.append(opt); else { if (!groups.has(p.region)) { const g = el('optgroup', { label: p.region }); groups.set(p.region, g); f.place.append(g); } groups.get(p.region).append(opt); }
    }
    T.MONTHS.forEach((m, i) => f.month.append(el('option', { value: String(i + 1), text: m }))); f.place.value = 'giza';
    this.setWhen({ year: y, month: now.getMonth() + 1, day: now.getDate(), hour: 22, minute: 0 });
    f.presets.append(
      el('button', { type: 'button', class: 'pill', text: 'Right now', onclick: () => { const pl = this.readPlace() || defaultEarthPlace(); this.setWhen(nowWhen(pl)); this.go({ liveNow: true }); } }),
      el('button', { type: 'button', class: 'pill', text: 'Tonight · 22:00', onclick: () => { const pl = this.readPlace() || defaultEarthPlace(); this.setWhen(tonightWhen(pl)); this.go({ liveNow: false }); } }),
    );
    for (const [label, p] of [['2,000 years ago', { year: y - 2000 }], ['Great Pyramid · 2560 BCE', { year: -2559, place: 'giza' }], ['Vega near the pole · 13,600 CE', { year: 13600 }]])
      f.presets.append(el('button', { type: 'button', class: 'pill', text: label, onclick: () => { if (p.place) { f.place.value = p.place; this._syncPlace(); } this.setWhen({ ...this.readWhen(true), year: p.year }); this.go(); } }));
    if (f.layers) for (const l of S.LAYERS) f.layers.append(el('button', { type: 'button', class: 'pill', text: l.label, 'aria-pressed': String(!!this.r.layers[l.id]), onclick: (e) => { const on = !this.r.layers[l.id]; this.r.setLayer(l.id, on); e.currentTarget.setAttribute('aria-pressed', String(on)); } }));
    f.place.addEventListener('change', () => this._syncPlace());
    for (const n of [f.year, f.era]) n.addEventListener('input', () => this._syncLabel());
    if (f.today) f.today.addEventListener('click', () => { f.error.textContent = ''; this.goTonight(); });
    if (f.exit) f.exit.addEventListener('click', () => this.r.leave());
    f.locate.addEventListener('click', () => this._locate());
    (this.form = $('rw-form')).addEventListener('submit', (e) => { e.preventDefault(); this.go(); });
    if (f.find) this._initFind();
    this._syncPlace(); this._syncLabel();
  }

  // ------------------------------------------------------------------ find in the sky
  _initFind() {
    const f = this.f;
    // the list opens when focus comes from outside (not when Esc or a choice hands focus back from the list)
    f.find.addEventListener('focus', (e) => { if (!f.findWrap.contains(e.relatedTarget)) this._suggest(); });
    f.find.addEventListener('input', () => { f.findClear.hidden = !f.find.value; this._suggest(); });
    f.findClear.addEventListener('click', () => { this.clearFind(); f.find.focus(); });
    f.findWrap.addEventListener('focusout', (e) => { if (!f.findWrap.contains(e.relatedTarget)) this._closeList(); });
    f.findWrap.addEventListener('keydown', (e) => {
      const items = [...f.findList.querySelectorAll('button')], i = items.indexOf(document.activeElement);
      if (e.key === 'Enter' && e.target === f.find) {   // not the form's submit: the first match
        e.preventDefault();
        if (items.length && !f.findList.hidden) items[0].click(); else this._suggest();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (f.findList.hidden) { e.preventDefault(); this._suggest(); return; }
        if (!items.length) return;
        e.preventDefault();
        const next = i < 0 ? (e.key === 'ArrowDown' ? 0 : items.length - 1) : i + (e.key === 'ArrowDown' ? 1 : -1);
        if (next < 0 || next >= items.length) f.find.focus(); else items[next].focus();
      }
    });
    // Esc closes the list before it closes the panel (the page's handler, registered after this one, closes the panel)
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || f.findList.hidden || !f.findWrap.contains(document.activeElement)) return;
      e.preventDefault(); e.stopImmediatePropagation(); this._closeList(); f.find.focus();
    }, true);
  }
  _closeList() { this.f.findList.hidden = true; this.f.find.setAttribute('aria-expanded', 'false'); }
  _showList(kids) {
    const f = this.f;
    f.findList.replaceChildren(...kids); f.findList.hidden = !kids.length; f.find.setAttribute('aria-expanded', String(!!kids.length));
  }
  /** The matches for what is typed (the names load with the stars, on first use). */
  async _suggest() {
    const f = this.f, q = f.find.value;
    if (this.chosen && q === this.chosen.name) { this._closeList(); return; }
    if (!this.r.stars) {
      this._showList([el('li', { class: 'rw-find-none', text: 'Loading the names…' })]);
      try { await this.r.loadStars(); } catch (_) {
        this._showList([el('li', { class: 'rw-find-none', text: 'The star list could not be loaded, so the sky cannot be searched.' })]);
        return;
      }
      if (f.find.value !== q || !f.findWrap.contains(document.activeElement)) { this._closeList(); return; }
    }
    const hits = F.search(this.r.findIndex(), q);
    const kids = hits.map((e) => el('li', {}, el('button', { type: 'button', onclick: () => this.pick(e) },
      el('span', { text: e.name }), el('span', { class: 'rw-find-sub', text: e.sub }))));
    if (!kids.length) kids.push(el('li', { class: 'rw-find-none', text: `Nothing called “${q.trim()}” is drawn in this sky. Try a constellation, a bright star or a planet.` }));
    this._showList(kids);
  }
  /** Chooses a find entry: outlines it and turns to it in the shown sky, or says when and where it can be seen. */
  pick(e) {
    const f = this.f;
    this.chosen = e; f.find.value = e.name; f.findClear.hidden = false; this._closeList();
    f.find.focus({ preventScroll: true });
    this.findOut(true);
  }
  clearFind() {
    const f = this.f;
    this.chosen = null; f.find.value = ''; f.findClear.hidden = true; this._closeList();
    f.findOut.hidden = true; f.findOffers.replaceChildren(); this.r.setTarget(null);
  }
  /** True when the sky on screen is (or is turning to) the form's place, date and time. */
  _formIsShown() {
    const r = this.r, p = this.readPlace(), w = this.readWhen();
    return !!(r.active && r.mode !== 'leave' && r.place && r.when && p && p.lat === r.place.lat && p.lon === r.place.lon
      && ['year', 'month', 'day', 'hour', 'minute'].every((k) => w[k] === r.when[k]));
  }
  /**
   * Where the chosen entry is for the form's place and time, and the offers when it is down, low or in too bright a sky: the hour that night
   * it is highest, the listed place it is highest from at the same hour, or the month. turn: also turn the shown sky to it.
   */
  findOut(turn = false) {
    const f = this.f, e = this.chosen;
    if (!e) return;
    const place = this.readPlace(), w = this.readWhen(), bad = place ? checkWhen(w) : 'Latitude should be −89.9 to 89.9 and longitude −180 to 180 (east positive).';
    f.findOut.hidden = false; f.findOffers.replaceChildren();
    if (bad) { f.findText.textContent = `${bad} Then ${e.name} can be found.`; return; }
    const p = this.r.planFind(e, place, w), shown = this._formIsShown();
    if (turn) { if (shown && this.r.landed) this.r.lookAt(e); else this.r.setTarget(e, { aim: !shown }); }
    const offers = [['time', p.time], ['place', p.place], ['month', p.month]].filter(([, o]) => o);
    let text = F.nowText(e, p, place.label, w);
    if (!shown && p.now.alt > 0) text += ' Turn back the sky to land facing it.';
    if (!p.now.good && offers.length) text += ' To see it better:';
    else if (p.now.alt <= 0 && !offers.length) text += ' No hour of this night and none of the listed places shows it.';
    f.findText.textContent = text;
    for (const [kind, o] of offers) {
      f.findOffers.append(el('button', { type: 'button', class: 'pill', text: F.offerText(kind, o, w), onclick: () => this._takeOffer(kind, o) }));
    }
    if (turn && shown && this.r.landed) {
      this.r.announce(text);
      if (p.now.good) this.onBeforeStart();   // up and well placed: the panel steps aside so it can be seen
    }
  }
  _takeOffer(kind, o) {
    if (kind === 'place') { this.f.place.value = o.place.id; this._syncPlace(); } else this.setWhen(o.when);
    this.go();
  }
  setOpen(open, focus = false) { this.onOpen(open); if (open && focus) this.f.year.focus({ preventScroll: true }); }
  setWhen(w) { const f = this.f; f.year.value = String(w.year > 0 ? w.year : 1 - w.year); f.era.value = w.year > 0 ? 'CE' : 'BCE'; f.month.value = String(w.month); f.day.value = String(w.day); if (w.hour !== undefined) f.time.value = `${pad2(w.hour)}:${pad2(w.minute)}`; this._syncLabel(); }
  readWhen(lenient = false) {
    const f = this.f, n = parseInt(f.year.value.replace(/[,\s]/g, ''), 10), m = /^(\d{1,2}):(\d{2})$/.exec(f.time.value.trim());
    const w = { year: Number.isFinite(n) ? (f.era.value === 'BCE' ? 1 - n : n) : NaN, month: +f.month.value, day: parseInt(f.day.value, 10), hour: m ? +m[1] : NaN, minute: m ? +m[2] : NaN };
    if (lenient) { if (!Number.isFinite(w.hour)) { w.hour = 22; w.minute = 0; } if (!Number.isFinite(w.day)) w.day = 1; }
    return w;
  }
  readPlace() {
    const f = this.f, id = f.place.value; if (id !== 'custom') return PLACES.find((p) => p.id === id);
    const lat = parseFloat(f.lat.value.replace('−', '-')), lon = parseFloat(f.lon.value.replace('−', '-'));
    return lat >= -89.9 && lat <= 89.9 && lon >= -180 && lon <= 180 ? { id: 'custom', label: `${Math.abs(lat).toFixed(2)}° ${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lon).toFixed(2)}° ${lon >= 0 ? 'E' : 'W'}`, lat, lon } : null;
  }
  setPlace(place) {
    if (!place) return;
    const f = this.f;
    if (place.id && place.id !== 'custom' && PLACES.some((p) => p.id === place.id)) { f.place.value = place.id; }
    else { f.place.value = 'custom'; f.lat.value = Number(place.lat).toFixed(4); f.lon.value = Number(place.lon).toFixed(4); }
    this._syncPlace();
  }
  syncFromSky(place, when) { if (place) this.setPlace(place); if (when) this.setWhen(when); }
  _syncPlace() { this.f.custom.hidden = this.f.place.value !== 'custom'; }
  _syncLabel() {
    const w = this.readWhen(true), nowY = new Date().getUTCFullYear(), ref = this.r.landed ? this.r.when.year : nowY;
    this.f.go.textContent = !Number.isFinite(w.year) || Math.abs(w.year - nowY) <= 1 ? 'Show this sky' : w.year > ref ? 'Turn the sky forward' : 'Turn back the sky';
  }
  sync() {
    const r = this.r, isEra = r.active && !r.home && r.when && r.when.year !== new Date().getUTCFullYear();
    if (this.f.today) { this.f.today.hidden = !isEra; this.f.today.disabled = r.busy; }
    if (this.f.exit) this.f.exit.hidden = !r.active;
    this.f.go.disabled = r.busy; this._syncLabel();
  }
  _locate() {
    const f = this.f; if (!navigator.geolocation) { f.error.textContent = 'This browser cannot share its location. Type a latitude and longitude instead.'; return; }
    f.error.textContent = 'Finding your location…';
    navigator.geolocation.getCurrentPosition((p) => { f.place.value = 'custom'; this._syncPlace(); f.lat.value = p.coords.latitude.toFixed(4); f.lon.value = p.coords.longitude.toFixed(4); f.error.textContent = ''; }, () => { f.error.textContent = 'Your location is not available. Type a latitude and longitude instead.'; }, { timeout: 10000 });
  }
  async goTonight() {
    const place = this.r.place || this.readPlace() || defaultEarthPlace(), w = defaultEarthWhen(place);
    this.syncFromSky(place, w);
    this.onBeforeStart();
    try { await this.r.enterHome(place, w, { instant: false }); } catch (e) { this.f.error.textContent = e.message || String(e); }
  }
  async go({ liveNow = false } = {}) {
    const f = this.f; f.error.textContent = '';
    const place = this.readPlace(); if (!place) { f.error.textContent = 'Latitude should be −89.9 to 89.9 and longitude −180 to 180 (east positive).'; f.lat.focus(); return; }
    const w = this.readWhen(), bad = checkWhen(w); if (bad) { f.error.textContent = bad; return; }
    if (!this.r.sphere.ok) { f.error.textContent = 'The sky map has not loaded yet. Try again in a moment.'; return; }
    if (this.chosen) this.r.setTarget(this.chosen, { aim: true });
    const nowY = new Date().getUTCFullYear(), isCurrentEra = Math.abs(w.year - nowY) <= 1;
    if (isCurrentEra) saveHomePlace(place);
    this.onBeforeStart();
    try {
      if (isCurrentEra && !this.r.active || (isCurrentEra && this.r.home)) {
        await this.r.enterHome(place, { ...w, liveNow }, { instant: false });
      } else {
        await this.r.start(place, w);
      }
      if (this.chosen) this.findOut(false);
    } catch (e) { f.error.textContent = e.message || String(e); if (!this.r.active) this.r.input.hidden = true; }
  }
}
