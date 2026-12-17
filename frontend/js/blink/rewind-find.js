// "Find in the sky" for the rewind: the names it knows (the 88 constellations with their English names and best-known
// asterisms, the named stars, the Sun, Moon and planets, the named galaxies, clusters and nebulae), matching what is
// typed, and, for the place and date in the form, whether the chosen thing is up and, if not, when that night it is
// highest, from which listed place it is highest at the same hour, or failing both, in which month it is.
// Pure: positions come from the caller's vecAt (rewind.js), dates from its jdFromLocal, so this file imports no DOM.
import * as T from './skytime.js';
import * as E from './ephem.js';

// English names and asterisms by constellation id (rewind-sky.json); the first is shown under the Latin name.
export const CON_ENGLISH = {
  And: ['Chained Princess'], Ant: ['Air Pump'], Aps: ['Bird of Paradise'], Aqr: ['Water Bearer'], Aql: ['Eagle'], Ara: ['Altar'],
  Ari: ['Ram'], Aur: ['Charioteer'], Boo: ['Herdsman'], Cae: ['Chisel'], Cam: ['Giraffe'], Cnc: ['Crab'], CVn: ['Hunting Dogs'],
  CMa: ['Great Dog', 'Big Dog'], CMi: ['Little Dog', 'Lesser Dog'], Cap: ['Sea Goat'], Car: ['Keel'], Cas: ['Queen', 'Seated Queen'],
  Cen: ['Centaur'], Cep: ['King'], Cet: ['Whale', 'Sea Monster'], Cha: ['Chameleon'], Cir: ['Compasses'], Col: ['Dove'],
  Com: ["Berenice's Hair"], CrA: ['Southern Crown'], CrB: ['Northern Crown'], Crv: ['Crow'], Crt: ['Cup'], Cru: ['Southern Cross'],
  Cyg: ['Swan', 'Northern Cross'], Del: ['Dolphin'], Dor: ['Swordfish', 'Dolphinfish'], Dra: ['Dragon'], Equ: ['Little Horse', 'Foal'],
  Eri: ['River'], For: ['Furnace'], Gem: ['Twins'], Gru: ['Crane'], Her: ['Strongman'], Hor: ['Pendulum Clock', 'Clock'],
  Hya: ['Water Snake', 'Sea Serpent'], Hyi: ['Little Water Snake', 'Lesser Water Snake'], Ind: ['Indian'], Lac: ['Lizard'], Leo: ['Lion'],
  LMi: ['Little Lion', 'Lesser Lion'], Lep: ['Hare'], Lib: ['Scales'], Lup: ['Wolf'], Lyn: ['Lynx'], Lyr: ['Lyre', 'Harp'],
  Men: ['Table Mountain'], Mic: ['Microscope'], Mon: ['Unicorn'], Mus: ['Fly'], Nor: ["Carpenter's Square", 'Level'], Oct: ['Octant'],
  Oph: ['Serpent Bearer'], Ori: ['Hunter', "Orion's Belt"], Pav: ['Peacock'], Peg: ['Winged Horse', 'Great Square'], Per: ['Hero'],
  Phe: ['Phoenix'], Pic: ["Painter's Easel"], Psc: ['Fishes'], PsA: ['Southern Fish'], Pup: ['Stern', 'Poop Deck'],
  Pyx: ["Mariner's Compass"], Ret: ['Reticle', 'Net'], Sge: ['Arrow'], Sgr: ['Archer', 'Teapot'], Sco: ['Scorpion'], Scl: ['Sculptor'],
  Sct: ['Shield'], Ser: ["Serpent's Head", 'Serpens', 'Serpent'], Ser2: ["Serpent's Tail", 'Serpens', 'Serpent'], Sex: ['Sextant'],
  Tau: ['Bull'], Tel: ['Telescope'], Tri: ['Triangle'], TrA: ['Southern Triangle'], Tuc: ['Toucan'],
  UMa: ['Great Bear', 'Big Dipper', 'Plough', 'Plow'], UMi: ['Little Bear', 'Little Dipper'], Vel: ['Sails'], Vir: ['Maiden', 'Virgin'],
  Vol: ['Flying Fish'], Vul: ['Fox', 'Little Fox'],
};
// what the box suggests before anything is typed, by entry key
export const SUGGESTED = ['con:Ori', 'con:UMa', 'con:Cru', 'con:Sco', 'star:Sirius', 'body:moon', 'body:jupiter', 'dso:M45'];

/** Lower case, no accents, no apostrophes, single spaces, no leading "the": "Boötes" -> "bootes", "Orion's Belt" -> "orions belt". */
export function normName(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/['’ʻ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim().replace(/^the /, '');
}

/**
 * The searchable entries. cons: [{ id, abbr, name, rank, stars }]; stars: [{ hip, name, v }] (named); dso: [{ id, name, prio }].
 * Each entry: { key, kind: 'con' | 'star' | 'body' | 'dso', id, name, sub, terms (normalised, name first), order (lower sorts first), ref }.
 * A star's sub names the constellation whose figure it is in, when it is in one.
 */
export function buildIndex({ cons = [], stars = [], dso = [] } = {}) {
  const out = [], conOf = new Map();
  for (const c of cons) for (const s of c.stars || []) if (!conOf.has(s.hip)) conOf.set(s.hip, c.name);
  for (const c of cons) {
    const en = CON_ENGLISH[c.id] || [];
    out.push({ key: `con:${c.id}`, kind: 'con', id: c.id, name: c.name, sub: en.length ? `Constellation · the ${en[0]}` : 'Constellation',
      terms: [c.name, c.abbr, ...en].map(normName), order: 0 + c.rank / 10, ref: c });
  }
  out.push({ key: 'body:sun', kind: 'body', id: 'sun', name: 'Sun', sub: 'The Sun', terms: ['sun'], order: 1, ref: 'sun' });
  out.push({ key: 'body:moon', kind: 'body', id: 'moon', name: 'Moon', sub: 'The Moon', terms: ['moon'], order: 1, ref: 'moon' });
  for (const p of E.PLANETS) out.push({ key: `body:${p.id}`, kind: 'body', id: p.id, name: p.name, sub: 'Planet', terms: [normName(p.name)], order: 1.1, ref: p.id });
  const seen = new Set();
  for (const s of stars) {
    if (!s.name || seen.has(s.name)) continue;
    seen.add(s.name);
    const con = conOf.get(s.hip);
    out.push({ key: `star:${s.name}`, kind: 'star', id: String(s.hip), name: s.name, sub: con ? `Star in ${con}` : 'Star',
      terms: [normName(s.name)], order: 2 + (Number.isFinite(s.v) ? s.v : 6) / 100, ref: s });
  }
  for (const o of dso) {
    if (!o.name) continue;
    const terms = [normName(o.name)];
    if (/^M\d+$/i.test(o.id)) terms.push(normName(o.id), normName(`Messier ${o.id.slice(1)}`));
    out.push({ key: `dso:${o.id}`, kind: 'dso', id: o.id, name: o.name, sub: dsoKind(o.type), terms, order: 3 + (o.prio || 3) / 10, ref: o });
  }
  return out;
}

/** The kind of a deep-sky object, from its type code in rewind-dso.json. */
export function dsoKind(type) {
  if (type === 'gc0') return 'Centre of the Milky Way';
  if (/^(g|s|e|i)$/.test(type)) return 'Galaxy';
  if (type === 'gc') return 'Globular cluster';
  if (type === 'oc') return 'Star cluster';
  if (type === 'dn') return 'Dark nebula';
  if (type === 'pn') return 'Planetary nebula';
  if (type === 'snr') return 'Supernova remnant';
  return 'Nebula';
}
/** How well a query matches an entry: 0 the name exactly, 1 another name or abbreviation, 2 the name's start, 3 another name's start, 4 a word's start, 5 inside; null for none. */
export function matchScore(entry, q) {
  if (!q) return null;
  let best = null;
  entry.terms.forEach((t, i) => {
    let s = null;
    if (t === q) s = i ? 1 : 0;
    else if (t.startsWith(q)) s = i ? 3 : 2;
    else if (t.split(' ').some((w) => w.startsWith(q))) s = 4;
    else if (q.length >= 3 && t.includes(q)) s = 5;
    if (s !== null && (best === null || s < best)) best = s;
  });
  return best;
}
/** The best matches for a typed query, at most `limit`; with nothing typed, the suggested ones. */
export function search(index, query, limit = 8) {
  const q = normName(query);
  if (!q) return SUGGESTED.map((k) => index.find((e) => e.key === k)).filter(Boolean).slice(0, limit);
  return index.map((e) => ({ e, s: matchScore(e, q) })).filter((x) => x.s !== null)
    .sort((a, b) => a.s - b.s || a.e.order - b.e.order || a.e.name.length - b.e.name.length || a.e.name.localeCompare(b.e.name))
    .slice(0, limit).map((x) => x.e);
}

// ------------------------------------------------------------------ is it up, and when or where is it best
export const DARK_SUN = -12;      // below this Sun altitude the sky is dark enough for the stars of the figures (the end of nautical twilight)
export const DAY_SUN = -0.83;     // sunrise and sunset
export const GOOD_ALT = 15;       // lower than this a thing is "low", in the haze
export const OFFER_ALT = 10;      // an offer shows the target at least this high
const STEP_MIN = 10;              // the night is searched in 10-minute steps, then the best one to the minute

/** Calendar date n days after { year, month, day } (Julian calendar before 1582 October 15, as everywhere in the rewind). */
export function addDays(w, n) {
  const c = T.calendarFromJd(T.jdFromCalendar(w.year, w.month, w.day) + n);
  return { ...w, year: c.year, month: c.month, day: c.day };
}
/** 'dark' | 'twilight' | 'day' for a Sun altitude. */
export const skyOf = (sunAlt) => (sunAlt < DARK_SUN ? 'dark' : sunAlt < DAY_SUN ? 'twilight' : 'day');

/**
 * Picks the best of samples [{ alt, sunAlt, ... }]: the highest one in a dark sky, else in twilight, else in daylight; only ones above the
 * horizon. For the Sun itself (anyTime) simply the highest. Returns the sample with its `sky`, or null when none is above the horizon.
 */
export function bestSample(samples, anyTime = false) {
  const up = samples.filter((s) => s.alt > 0);
  if (!up.length) return null;
  const tiers = anyTime ? [up] : [up.filter((s) => s.sunAlt < DARK_SUN), up.filter((s) => s.sunAlt < DAY_SUN), up];
  for (const tier of tiers) {
    if (!tier.length) continue;
    const b = tier.reduce((a, s) => (s.alt > a.alt ? s : a));
    return { ...b, sky: skyOf(b.sunAlt) };
  }
  return null;
}

/**
 * Where a target is from a place at a local solar time. sample(when, place) must return { alt, az, sunAlt } (rewind.js builds it from
 * vecAt). Returns the plan for the panel:
 *   now:   the target at the form's place and time, with `sky` and `good` (high enough, and the sky dark enough to see it there)
 *   time:  the best moment of that night (noon to noon; for the Sun, that day) at the same place, { when, alt, az, sky }, or null
 *   place: the listed place where it is highest at the same date and local time, { place, alt, az, sky }, or null
 *   month: only when neither of those shows it GOOD_ALT up: the month where it is highest at the same place and hour, { when, alt, sky }, or null
 *   never: true when it does not rise at all that night from the place
 * Offers are made only when it is not well placed now, and only ones that show it at least OFFER_ALT up in a sky it can be seen in, and higher
 * by 10 degrees or in a darker sky than now.
 * need: the sky the target needs to be seen, 'dark' (constellations, faint things), 'twilight' (planets, bright stars) or 'day' (the Sun, the Moon); sun: the target is the Sun.
 */
export function plan({ when, place, places = [], sample, need = 'dark', sun = false }) {
  const isSun = sun;   // the Sun: its best moment is that day's noon, not a night's
  const at = (w, p) => ({ ...sample(w, p), when: w });
  const rank = { day: 0, twilight: 1, dark: 2 };
  const now = at(when, place);
  now.sky = skyOf(now.sunAlt);
  now.good = now.alt >= GOOD_ALT && rank[now.sky] >= rank[need];
  const better = (b) => !!b && !now.good && b.alt >= OFFER_ALT && rank[b.sky] >= rank[need]
    && (now.alt <= 0 || b.alt >= now.alt + 10 || rank[now.sky] < rank[need]);

  // that night: from 12:00 on the evening's date to 12:00 the next day (for the Sun: 00:00 to 24:00 of the date)
  const start = isSun ? { ...when, hour: 0, minute: 0 } : { ...(when.hour >= 12 ? when : addDays(when, -1)), hour: 12, minute: 0 };
  const moment = (mins) => {
    const d = addDays(start, Math.floor((start.hour * 60 + mins) / 1440)), m = (start.hour * 60 + mins) % 1440;
    return { ...d, hour: Math.floor(m / 60), minute: m % 60 };
  };
  const night = [];
  for (let m = 0; m < 1440; m += STEP_MIN) night.push({ ...at(moment(m), place), mins: m });
  let time = bestSample(night, isSun);
  if (time) {   // to the minute around the best step, keeping the same kind of sky
    const fine = [];
    for (let m = Math.max(0, time.mins - STEP_MIN); m <= Math.min(1439, time.mins + STEP_MIN); m++) fine.push({ ...at(moment(m), place), mins: m });
    const f = bestSample(fine.filter((s) => isSun || skyOf(s.sunAlt) === time.sky), isSun);
    if (f && f.alt >= time.alt) time = f;
  }
  const never = !time;
  const sameMinute = time && time.when.hour === when.hour && Math.abs(time.when.minute - when.minute) < 15 && time.when.day === when.day;
  if (!better(time) || sameMinute) time = null;

  // the same date and local solar time from every listed place
  let placeOffer = null;
  const others = places.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon) && !(p.lat === place.lat && p.lon === place.lon));
  const fromPlaces = bestSample(others.map((p) => ({ ...at(when, p), place: p })), isSun);
  if (better(fromPlaces)) placeOffer = fromPlaces;

  // neither shows it in a dark sky: the month it is highest at this hour here
  let month = null;
  const strong = (o) => !!o && o.alt >= GOOD_ALT;
  if (need !== 'day' && !now.good && !strong(time) && !strong(placeOffer)) {
    const ms = [];
    for (let k = 1; k <= 12; k++) {
      if (k === when.month) continue;
      const d = Math.min(when.day, T.daysInMonth(when.year, k));
      if (when.year === 1582 && k === 10 && d > 4 && d < 15) continue;
      ms.push(at({ ...when, month: k, day: d }, place));
    }
    const b = bestSample(ms);
    if (better(b)) month = b;
  }
  return { now, time, place: placeOffer, month, never };
}

// ------------------------------------------------------------------ words
const CARD = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
export const dirWords = (az) => CARD[Math.round((((az % 360) + 360) % 360) / 45) % 8];
const pad2 = (n) => String(n).padStart(2, '0');
export const hhmm = (w) => `${pad2(w.hour)}:${pad2(w.minute)}`;
const skyWords = { dark: '', twilight: ' in twilight', day: ' in daylight' };
const NO_THE = new Set(['Omega Centauri', '47 Tucanae', 'Virgo A']);
/** A find entry's name as the subject of a sentence: "The Sun", "The Pleiades", "Orion", "Ptolemy's Cluster". */
export function subject(e) {
  if (e.kind === 'body' && (e.ref === 'sun' || e.ref === 'moon')) return `The ${e.name}`;
  if (e.kind === 'dso' && !NO_THE.has(e.name) && !/'s\b/.test(e.name)) return `The ${e.name}`;
  return e.name;
}

/** The sentence for where find entry e is now, e.g. "Orion is 34° up in the south-east." */
export function nowText(e, p, placeLabel, w) {
  const name = subject(e), many = /ades$/.test(e.name), is = many ? 'are' : 'is';   // the Pleiades, the Hyades
  const n = p.now, a = Math.round(n.alt);
  if (n.alt <= 0) {
    if (p.never) return `${name} ${many ? 'do' : 'does'} not rise above the horizon from ${placeLabel} that ${e.ref === 'sun' ? 'day' : 'night'}.`;
    return `${name} ${is} below the horizon from ${placeLabel} at ${hhmm(w)}, ${Math.round(-n.alt)}° under it in the ${dirWords(n.az)}.`;
  }
  const where = `${a}° up in the ${dirWords(n.az)}`;
  if (n.alt < GOOD_ALT) return `${name} ${is} low, ${where}${skyWords[n.sky]}.`;
  return `${name} ${is} ${where}${skyWords[n.sky]}.`;
}
/** The words on the offer buttons. */
export function offerText(kind, o, w) {
  const up = `${Math.round(o.alt)}° up${skyWords[o.sky]}`;
  if (kind === 'time') {
    const nextDay = o.when.day !== w.day || o.when.month !== w.month || o.when.year !== w.year;
    const highest = { dark: 'its highest after dark', twilight: 'its highest in twilight', day: 'its highest that day' }[o.sky];
    return `At ${hhmm(o.when)}${nextDay ? ` on ${o.when.day} ${T.MONTHS[o.when.month - 1]}` : ''}: ${Math.round(o.alt)}° up, ${highest}`;
  }
  if (kind === 'place') return `From ${o.place.label}, at the same time: ${up}`;
  return `In ${T.MONTHS[o.when.month - 1]}, at ${hhmm(o.when)}: ${up}`;
}
