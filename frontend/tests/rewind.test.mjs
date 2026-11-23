// The pure parts of "Turn back the sky" on the shared catalogues (docs/object-framework.md section 21.4, 21.5, 21.7.3, 21.18):
// the clock's range and tween, UT <-> TT, the deep-sky objects from rewind-dso.json, the hit test, the credits' input, the greyed decision
// and the card models. The drawing and the whole Rewind class are covered by the parity harness (rewind-parity.test.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { SkyClock } from '../js/blink/skyclock.js';
import * as T from '../js/blink/skytime.js';
import { makeStar, starAt } from '../js/blink/starmotion.js';
import { ephemValidity, solarSystem, MOON_MEAN_DIAMETER_DEG } from '../js/blink/ephem.js';
import * as S from '../js/blink/rewind-sky.js';
import * as C from '../js/blink/rewind-card.js';
import { GREY_ALPHA as GREY_3D, greyRgb as grey3d } from '../js/blink/scene3d-objects.js';
import { SHARED_CREDITS, XHIP_CREDIT } from '../js/blink/scene3d-registry.js';

const data = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
const dsoData = JSON.parse(readFileSync(path.join(data, 'rewind-dso.json'), 'utf8'));
const stars = JSON.parse(readFileSync(path.join(data, 'rewind-stars.json'), 'utf8'));
const sky = JSON.parse(readFileSync(path.join(data, 'rewind-sky.json'), 'utf8'));
// the hand-made deep-sky list the rewind drew before rewind-dso.json (rewind-sky.json's old `dsos`): the order of its 32 ids, and the rows the tests below compare with
const HAND_ORDER = ['lmc', 'M45', 'smc', 'M31', 'M42', 'gc', 'hyades', 'carina', 'M44', 'M7', 'omegacen', '47tuc', 'doublecl', 'M33', 'M8', 'M13', 'coalsack', 'M6', 'M11', 'M16', 'M81', 'M17', 'M83', 'M101', 'M27', 'M51', 'M104', 'M1', 'M82', 'M20', 'M87', 'M57'];
const HAND = [
  { id: 'M31', type: 's', ra: 10.6751, dec: 41.2667, prio: 1 }, { id: 'coalsack', type: 'dn', ra: 189.5, dec: -62.9, prio: 2 },
  { id: 'M44', type: 'oc', ra: 130.025, dec: 19.9833, prio: 2 }, { id: 'hyades', type: 'oc', ra: 66.75, dec: 15.87, prio: 2, hip: 20894 },
  { id: 'omegacen', type: 'gc', ra: 201.697, dec: -47.4795, prio: 2 }, { id: 'M42', type: 'sfr', ra: 83.85, dec: -5.45, prio: 1 },
  { id: 'doublecl', type: 'oc', ra: 34.75, dec: 57.13, prio: 2 }, { id: 'M45', type: 'oc', ra: 56.75, dec: 24.1167, prio: 1, hip: 17702 },
];
const clone = (o) => JSON.parse(JSON.stringify(o));
const easeInOutCubic = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const ang = (a, b) => Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));

// the XHIP stars as rewind.js _ingest builds them (the anchors need only .st and .name)
const byHip = new Map();
for (const [hip, ra, dec, pmra, pmdec, plx, rv] of stars.stars) byHip.set(hip, { hip, name: stars.names[hip] || null, st: makeStar(ra, dec, pmra, pmdec, plx, rv, stars.epoch) });
for (const [hip, ra, dec, pmra, pmdec, plx, rv] of sky.extraStars) if (!byHip.has(hip)) byHip.set(hip, { hip, name: sky.starNames[hip] || null, st: makeStar(ra, dec, pmra, pmdec, plx, rv, sky.starEpoch) });

// ------------------------------------------------------------------ the clock
test('the clock range covers every request a place and a date can name, in TT', () => {
  assert.ok(S.CLOCK_MIN_JD < T.jdFromCalendar(-14999, 1, 1) + 12, 'starts at 1 January 15,000 BCE');
  assert.ok(S.CLOCK_MAX_JD > T.jdFromCalendar(15000, 12, 31) + 1, 'ends after 31 December 15,000 CE');
  for (const [year, month, day, lon] of [[-14999, 1, 1, 180], [-14999, 1, 1, -180], [15000, 12, 31, -180], [15000, 12, 31, 180]]) {
    const jdUt = T.jdFromCalendar(year, month, day + (23.99 - lon / 15) / 24), tt = S.ttFromUt(jdUt);
    assert.ok(tt >= S.CLOCK_MIN_JD && tt <= S.CLOCK_MAX_JD, `${year} at ${lon} degrees is inside the range`);
  }
});

test('UT to TT is the skyState rule, and TT back to UT inverts it', () => {
  for (const y of [-14999, -9999, -2999, 1, 1900, 2026, 2100, 15000]) {
    const jdUt = T.jdFromCalendar(y, 6, 15.4);
    assert.equal(S.ttFromUt(jdUt), T.skyState(jdUt, 0).jdTt);
    assert.ok(Math.abs(S.utFromTt(S.ttFromUt(jdUt)) - jdUt) < 1e-6, `round trip at ${y}`);   // under 0.1 s
  }
  assert.ok(Math.abs((S.ttFromUt(T.jdFromCalendar(-14999, 6, 15)) - T.jdFromCalendar(-14999, 6, 15)) * 86400 - 905300) < 20000, 'Delta T at 15,000 BCE is about 10.5 days');
});

test('the whirl is a tween of the clock: progress follows the ease, the ends are exact and a trip of no length stays put', () => {
  const jd0 = S.ttFromUt(T.jdFromCalendar(2026, 11, 20)), jd1 = S.ttFromUt(T.jdFromCalendar(-2559, 6, 21)), dur = 6.4;
  const c = new SkyClock({ jd: S.CLOCK_MIN_JD, minJd: S.CLOCK_MIN_JD, maxJd: S.CLOCK_MAX_JD, rate: 0 });
  c.setJd(jd0); c.tweenTo(jd1, { durationMs: dur * 1000, ease: easeInOutCubic }); c.tick(1000);   // t0 = 1000 ms
  for (const f of [0, 0.1, 0.25, 0.5, 0.8]) {
    const e = S.tweenProgress(c.tick(1000 + f * dur * 1000).jd, jd0, jd1);
    assert.ok(Math.abs(e - easeInOutCubic(f)) < 1e-12, `progress at ${f}`);
  }
  assert.equal(c.tick(1000 + dur * 1000 + 1).jd, jd1);
  assert.equal(S.tweenProgress(jd1, jd0, jd1), 1);
  assert.equal(S.tweenProgress(jd0, jd0, jd0, 0.3), 0.3);
});

test('mid-whirl, the TT tween differs from the old UT lerp by at most 0.03 yr of epoch', () => {
  let worst = 0;
  for (const [y0, y1] of [[2026, -14999], [2026, 15000], [2026, -2999], [2026, -9999]]) {
    const u0 = T.jdFromCalendar(y0, 11, 20), u1 = T.jdFromCalendar(y1, 11, 20), t0 = S.ttFromUt(u0), t1 = S.ttFromUt(u1);
    for (let k = 1; k < 40; k++) {
      const e = k / 40, oldEpj = T.skyState(u0 + (u1 - u0) * e, 0).epj, newEpj = T.skyState(S.utFromTt(t0 + (t1 - t0) * e), 0).epj;
      worst = Math.max(worst, Math.abs(oldEpj - newEpj));
    }
  }
  assert.ok(worst <= 0.03, `worst mid-whirl epoch difference ${worst} yr`);
  assert.ok(worst > 0.001, 'and it is not nothing');
});

// ------------------------------------------------------------------ deep-sky objects from the records
test('rewind-dso.json builds the 32 objects, in the entries\' order, with the rewind\'s labels, types and priorities', () => {
  const { objs, skipped } = S.buildDso(dsoData, byHip);
  assert.equal(skipped.length, 0); assert.equal(objs.length, 32);
  assert.deepEqual(objs.map((o) => o.id), dsoData.entries.map((e) => e.key));
  assert.deepEqual(objs.map((o) => o.id), HAND_ORDER, 'the same objects as the hand list');
  const m31 = objs.find((o) => o.id === 'M31'), hand = HAND.find((o) => o.id === 'M31');
  assert.equal(m31.name, 'Andromeda Galaxy'); assert.equal(m31.type, hand.type); assert.equal(m31.prio, hand.prio);
  assert.ok(ang(m31.v, T.vecFromRaDec(hand.ra, hand.dec)) * 180 / Math.PI * 60 < 0.5, 'M31 moves 0.46 arcmin to its record');
});

test('every direction is the primary record\'s position; the table\'s offsets hold', () => {
  const { objs } = S.buildDso(dsoData, byHip), by = Object.fromEntries(objs.map((o) => [o.id, o]));
  for (const o of objs) if (o.rec) assert.deepEqual(o.v, T.vecFromRaDec(o.rec.position.ra, o.rec.position.dec));
  const off = (id) => { const h = HAND.find((x) => x.id === id); return ang(by[id].v, T.vecFromRaDec(h.ra, h.dec)) * 180 / Math.PI * 60; };
  for (const [id, arcmin] of [['coalsack', 67.7], ['M44', 19.38], ['hyades', 12.87], ['omegacen', 10.49], ['M42', 4.08], ['doublecl', 0.79]]) assert.ok(Math.abs(off(id) - arcmin) < 0.02, `${id} ${off(id)}`);
});

test('an anchored cluster moves like the old hip-anchored label, apart from a constant: the record offset and its star\'s motion since J2000', () => {
  const { objs } = S.buildDso(dsoData, byHip);
  for (const id of ['M45', 'hyades']) {
    const o = objs.find((x) => x.id === id), h = HAND.find((x) => x.id === id);
    assert.ok(o.anchor && o.anchor.hip === h.hip, `${id} is anchored to HIP ${h.hip}`);
    const star = byHip.get(h.hip), hv = T.vecFromRaDec(h.ra, h.dec), ref0 = starAt(star.st, 2000).v;
    const oldAt = (epj) => { const v = starAt(star.st, epj).v, u = [0, 1, 2].map((i) => hv[i] + v[i] - ref0[i]), n = Math.hypot(...u); return u.map((x) => x / n); };
    const at = (s) => starAt(s.st, 0).v;   // replaced per epoch below
    const offset = (epj) => { const d = S.driftOf(o, epj, (s) => starAt(s.st, epj).v); return ang(d, oldAt(epj)); };
    const recOffset = ang(o.v, hv), starSince = ang(starAt(star.st, 2016).v, ref0);
    const eps = [-12000, -3000, 0, 1900, 2016, 2100, 9000];
    for (const e of eps) {
      assert.ok(offset(e) <= recOffset + starSince + 1e-9, `${id} at ${e}: ${offset(e)} within ${recOffset + starSince}`);   // triangle bound
      assert.ok(Math.abs(offset(e) - offset(2016)) < 2e-6, `${id}: the difference hardly depends on the epoch`);                 // constant before normalising; under 0.5 arcsec after, over 12,000 yr
    }
    assert.ok(ang(S.driftOf(o, 2016, (s) => starAt(s.st, 2016).v), o.v) < 1e-12, `${id} sits on its record at the record's epoch`);
    assert.equal(typeof at, 'function');
  }
  // a record that is not anchored does not move
  const m31 = objs.find((o) => o.id === 'M31');
  assert.equal(S.driftOf(m31, -9000, () => { throw new Error('no anchor'); }), m31.v);
});

test('the Double Cluster has two records and names NGC 884; 47 Tucanae has none; a missing record is skipped, not drawn from stale data', () => {
  const { objs } = S.buildDso(dsoData, byHip), dc = objs.find((o) => o.id === 'doublecl'), tuc = objs.find((o) => o.id === '47tuc');
  assert.equal(dc.rec.id, 'hr23:NGC_869'); assert.equal(dc.rec2.id, 'hr23:NGC_884');
  assert.equal(C.offsetText(dc.rec.position, dc.rec2.position), '24.5′ east');
  assert.equal(tuc.rec, null); assert.equal(tuc.noRecord, true); assert.deepEqual(tuc.v, T.vecFromRaDec(6.022333, -72.081444));
  const cut = clone(dsoData); cut.records = cut.records.filter((r) => r.id !== 'ongc:NGC0224' && r.id !== 'hr23:NGC_884');
  const r = S.buildDso(cut, byHip);
  assert.deepEqual(r.skipped, ['M31']); assert.equal(r.objs.length, 31); assert.equal(r.objs.find((o) => o.id === 'doublecl').rec2, null);
  assert.deepEqual(S.buildDso({ entries: [], records: [] }, byHip), { objs: [], skipped: [] });
  assert.deepEqual(S.buildDso(null, byHip).objs, []);
});

// ------------------------------------------------------------------ hit test
test('pickHit finds the nearest drawn item within its radius (at least 14 px), the Sun, Moon and planets before deep-sky objects at a tie', () => {
  const hits = [{ kind: 'dso', id: 'M31', x: 100, y: 100, r: 4.5 }, { kind: 'planet', id: 'Venus', x: 130, y: 100, r: 3 }, { kind: 'sun', id: 'Sun', x: 300, y: 300, r: 20 }, { kind: 'dso', id: 'M42', x: 100, y: 100, r: 4.5 }];
  assert.equal(S.pickHit(hits, 105, 100).id, 'M31');
  assert.equal(S.pickHit(hits, 114, 100).id, 'M31', 'a touch within 14 px of a 4.5 px marker finds it');
  assert.equal(S.pickHit(hits, 160, 100), null, 'beyond the radius it does not');
  assert.equal(S.pickHit(hits, 128, 100).id, 'Venus');
  assert.equal(S.pickHit(hits, 318, 300).id, 'Sun', 'a big disc: its radius plus 4');
  assert.equal(S.pickHit(hits, 330, 300), null);
  assert.equal(S.pickHit([{ kind: 'dso', id: 'a', x: 5, y: 5, r: 4 }, { kind: 'planet', id: 'b', x: 5, y: 5, r: 2 }], 5, 5).id, 'b');
  assert.equal(S.pickHit([], 1, 1), null); assert.equal(S.pickHit(null, 1, 1), null);
});

test('a click moves under 4 px; more is a drag', () => {
  assert.equal(S.isClick({ x: 10, y: 10 }, { x: 12, y: 12 }), true);
  assert.equal(S.isClick({ x: 10, y: 10 }, { x: 14, y: 10 }), false);
  assert.equal(S.isClick({ x: 10, y: 10 }, { x: 10, y: 13.9 }), true);
  assert.equal(S.isClick(null, { x: 0, y: 0 }), false);
});

// ------------------------------------------------------------------ credits
test('the footer\'s credits: the Gaia credit while a Gaia-derived record is drawn, XHIP always, OpenNGC for 47 Tucanae, nothing extra for galaxies', () => {
  const { objs } = S.buildDso(dsoData, byHip), items = (...keys) => C.rewindCreditItems(S.drawnRecords(objs, new Set(keys)), dsoData.credit);
  const pleiades = items('M45'), texts = (xs) => xs.map((i) => i.text);
  const GAIA_CREDIT = SHARED_CREDITS.gaia.text;
  assert.ok(texts(pleiades).includes(GAIA_CREDIT), 'the Pleiades are HR24, from Gaia DR3');
  assert.ok(texts(pleiades).includes(XHIP_CREDIT));
  assert.ok(pleiades.find((i) => i.text === GAIA_CREDIT).licence.startsWith('https://'), 'the CC BY-NC link is kept');
  const galaxies = items('M31', 'lmc');
  assert.ok(texts(galaxies).includes(XHIP_CREDIT)); assert.ok(!texts(galaxies).includes(GAIA_CREDIT), 'galaxies alone do not call for the Gaia line');
  assert.ok(texts(galaxies).some((t) => /OpenNGC|Mattia Verga/.test(t)));
  const none = items(); assert.deepEqual(texts(none), [XHIP_CREDIT], 'with nothing drawn, only the XHIP stars');
  const tuc = items('47tuc'); assert.ok(texts(tuc).some((t) => /OpenNGC/.test(t) && /CC BY-SA 4\.0/.test(t)), '47 Tucanae has no record, so OpenNGC is named for its position');
  assert.equal(texts(items('M31', '47tuc')).filter((t) => t === 'OpenNGC (Mattia Verga), CC BY-SA 4.0').length, 1, 'not twice when a drawn record already credits OpenNGC');
  const d = S.drawnRecords(objs, ['M45', '47tuc', 'nonsense']);
  assert.equal(d.records.length, 1); assert.equal(d.noRecord, true);
});

// ------------------------------------------------------------------ the valid range
test('greyed: before 13,201 BCE only (15,000 BCE greys, 10,000 BCE does not), with the validity\'s real lo date in the note', () => {
  const at = (y) => ephemValidity(S.ttFromUt(T.jdFromCalendar(y, 11, 20)), 'sun');
  assert.equal(S.isGreyed(at(-14999)), true);
  assert.equal(S.isGreyed(at(-12999)), false, '13,000 BCE is inside DE441');
  assert.equal(S.isGreyed(at(-9999)), false, '10,000 BCE does not grey (section 21.18 item 1)');
  assert.equal(S.isGreyed(at(1)), false); assert.equal(S.isGreyed(at(15000)), false, 'the whole future is inside');
  assert.equal(S.isGreyed(null), false);
  const v = at(-14999), jd = S.ttFromUt(T.jdFromCalendar(-14999, 11, 20));
  assert.equal(S.extrapolationNote(v, jd, T.fmtYear), 'Before 13,201 BCE the Sun, Moon and planets are extrapolated beyond any comparison with JPL DE441 (greyed).');
  assert.equal(S.bodyLabel('Mars', true), 'Mars (extrapolated)'); assert.equal(S.bodyLabel('Sun', false), 'Sun');
});

test('the grey look is the 3D view\'s: 35 % alpha and 80 % of the way to the luma', () => {
  assert.equal(S.GREY_ALPHA, GREY_3D);
  const c = [255, 150, 105];
  S.greyRgb(c).forEach((v, i) => assert.ok(Math.abs(v - grey3d(c.map((x) => x / 255))[i] * 255) < 1e-9));
});

// ------------------------------------------------------------------ cards
test('a deep-sky card: the label, the record name, the evidence word, the seen-from row first, the registry\'s rows and the Data row', () => {
  const { objs } = S.buildDso(dsoData, byHip), where = { place: 'Giza, Egypt', alt: 34.4, dir: 'SE' };
  const bee = C.dsoCardModel(objs.find((o) => o.id === 'M44'), { where });
  assert.equal(bee.title, 'Beehive Cluster'); assert.ok(bee.subtitle.includes('Praesepe'), bee.subtitle.join('|'));
  assert.deepEqual(bee.rows[0].slice(0, 2), ['Seen from', 'Giza, Egypt at 34° in the south-east']);
  assert.ok(bee.evidence && bee.evidence.glyph && bee.evidence.word);
  assert.ok(bee.rows.some((r) => r[0] === 'Data' && /Gaia DR3/.test(r[1])), 'the Data row');
  assert.equal(bee.rows.filter((r) => r[0] === 'Data').length, 1);
  assert.ok(!bee.rows.some((r) => r[0] === 'From you' || r[0] === 'Look'), 'the 3D-only rows are dropped');
  assert.ok(!bee.rows.some((r) => /^loading/.test(r[1])), 'no placeholder rows');
  assert.ok(bee.rows.every((r) => ['measured', 'catalogue', 'inferred', 'illustrative'].includes(r[2])), 'every row has a tier');
  const pl = C.dsoCardModel(objs.find((o) => o.id === 'M45'), { where, anchorName: 'Alcyone' });
  const drift = pl.rows.find((r) => r[0] === 'Drift');
  assert.equal(drift[1], 'Drawn moved with its member star Alcyone (HIP 17702, XHIP space motion)'); assert.equal(drift[2], 'inferred');
  const dc = C.dsoCardModel(objs.find((o) => o.id === 'doublecl'), { where });
  assert.deepEqual(dc.rows.find((r) => r[0] === 'Companion').slice(0, 2), ['Companion', 'With NGC 884, 24.5′ east']);
  const tuc = C.dsoCardModel(objs.find((o) => o.id === '47tuc'), { where });
  assert.equal(tuc.evidence, null); assert.ok(!tuc.rows.some((r) => r[0] === 'Data'));
  const pos = tuc.rows.find((r) => r[0] === 'Position'); assert.equal(pos[2], 'catalogue'); assert.match(pos[3], /OpenNGC v20260501 \(NGC 104\)/);
  assert.match(tuc.notes.join(' '), /In none of Space Maps' catalogues/);
});

test('a body card: ephemerisRows first (the extrapolated row leads when greyed), then altitude, azimuth, magnitude, phase and the Delta T note', () => {
  const jd = S.ttFromUt(T.jdFromCalendar(-2559, 6, 21)), ss = solarSystem(jd), v = ephemValidity(jd, 'moon');
  const moon = { alt: 20, az: 135, k: 0.61, waxing: true, sig: 4.2, radius: 0.25 };
  const m = C.bodyCardModel({ kind: 'moon', name: 'Moon', b: moon, jdTt: jd, validity: v, where: { place: 'Giza, Egypt', alt: 20, az: 135, dir: 'SE' }, caveat: 'The Moon could be about 4° either side.', moonDiameterDeg: MOON_MEAN_DIAMETER_DEG });
  assert.equal(m.rows[0][0], 'Ephemeris'); assert.ok(m.rows.some((r) => r[0] === 'Accuracy' && /JPL DE441/.test(r[1])));
  assert.ok(m.rows.some((r) => r[0] === 'Convention' && /light time/.test(r[1])));
  assert.deepEqual(m.rows.find((r) => r[0] === 'Phase').slice(0, 2), ['Phase', '61% lit, waxing']);
  assert.ok(m.notes.some((n) => /4° either side/.test(n)), 'the Delta T note when sigma passes 1 degree');
  assert.ok(m.rows.every((r) => r[2]), 'every row has a tier');
  const jd2 = S.ttFromUt(T.jdFromCalendar(-14999, 11, 20)), jup = ss.planets.find((p) => p.name === 'Jupiter');
  const j = C.bodyCardModel({ kind: 'planet', name: 'Jupiter', b: { ...jup, alt: 40, az: 200 }, jdTt: jd2, validity: ephemValidity(jd2, 'jupiter'), where: { place: 'Giza, Egypt', alt: 40, az: 200, dir: 'S' } });
  assert.equal(j.rows[0][0], 'Position'); assert.match(j.rows[0][1], /extrapolated beyond its valid range/); assert.match(j.rows[0][1], /before 13,201 BCE/);   // DE441's start, JD -3100015.5, is astronomical year -13200 assert.equal(j.rows[0][2], 'illustrative');
  assert.ok(!j.rows.some((r) => r[0] === 'Accuracy'), 'no envelope outside the measured range');
  assert.ok(j.rows.some((r) => r[0] === 'Magnitude'));
});

test('the card helpers: direction words, evidence glyphs, offsets', () => {
  assert.equal(C.dirWord('NE'), 'north-east'); assert.equal(C.dirWord('S'), 'south');
  assert.deepEqual(C.evidenceOf('measured'), { word: 'measured', tier: 'measured', glyph: '●' });
  assert.equal(C.evidenceOf('derived').glyph, '○'); assert.equal(C.evidenceOf('illustrative').glyph, '◌'); assert.equal(C.evidenceOf(null), null);
  assert.equal(C.offsetText({ ra: 10, dec: 0 }, { ra: 10, dec: 1 }), '60.0′ north');
  assert.equal(C.offsetText({ ra: 10, dec: 0 }, { ra: 9, dec: 0 }), '60.0′ west');
});
