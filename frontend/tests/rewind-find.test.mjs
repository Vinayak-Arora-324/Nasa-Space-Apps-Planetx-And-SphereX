// "Find in the sky" in the rewind (js/blink/rewind-find.js, and the Rewind methods that use it): the names, the matching, the dates,
// and whether a target is up, with the hour, the place or the month offered when it is not. The real Rewind runs with the parity
// harness's stubs (frontend/dev/stubs/), so the positions are the ones the sky draws.
import test from 'node:test';
import assert from 'node:assert/strict';
import { installEnv, fakeEl } from '../dev/stubs/env.mjs';
import { RecordingContext } from '../dev/stubs/recording-ctx.mjs';
import { SphereStub } from '../dev/stubs/sphere-stub.mjs';
import * as F from '../js/blink/rewind-find.js';
import * as T from '../js/blink/skytime.js';

installEnv();
const { Rewind, PLACES, jdFromLocal } = await import('../js/blink/rewind.js');
const W = 1280, H = 800;
const place = (id) => PLACES.find((p) => p.id === id);
const rw = new Rewind({ sphere: new SphereStub(W, H), input: fakeEl(), hud: { box: fakeEl(), year: fakeEl(), sub: fakeEl(), legend: fakeEl(), sky: fakeEl(), live: fakeEl() }, onChange() {} });
await rw.loadStars();
const index = rw.findIndex();
const entry = (key) => { const e = index.find((x) => x.key === key); assert.ok(e, key); return e; };
const first = (q) => F.search(index, q)[0];

// ------------------------------------------------------------------ names
test('every constellation, the Sun, Moon and planets, the named stars and the named deep-sky objects can be found', () => {
  assert.equal(index.filter((e) => e.kind === 'con').length, 89);   // 88, with Serpens in two halves
  for (const id of ['sun', 'moon', 'mercury', 'venus', 'mars', 'jupiter', 'saturn', 'uranus']) entry(`body:${id}`);
  assert.ok(index.filter((e) => e.kind === 'star').length >= 90);
  assert.ok(index.filter((e) => e.kind === 'dso').length >= 30);
  for (const c of rw.sky.cons) assert.ok(F.CON_ENGLISH[c.id], `English name for ${c.id}`);
  for (const k of F.SUGGESTED) entry(k);
});

test('matching: Latin and English names, asterisms, abbreviations, accents and the start of a word', () => {
  assert.equal(first('orion').key, 'con:Ori');
  assert.equal(first('Big Dipper').key, 'con:UMa');
  assert.equal(first('the plough').key, 'con:UMa');
  assert.equal(first('uma').key, 'con:UMa');
  assert.equal(first('southern cross').key, 'con:Cru');
  assert.equal(first('bootes').key, 'con:Boo');
  assert.equal(first('Boötes').key, 'con:Boo');
  assert.equal(first('hunter').key, 'con:Ori');
  assert.equal(first('sirius').key, 'star:Sirius');
  assert.equal(first('jup').key, 'body:jupiter');
  assert.equal(first('moon').key, 'body:moon');
  assert.equal(first('m42').kind, 'dso');
  assert.equal(first('ser').key.startsWith('con:Ser'), true);
  assert.deepEqual(F.search(index, 'zzzz'), []);
  assert.equal(F.search(index, '').length, F.SUGGESTED.length);
  // a constellation before a star or object of the same start: "Orion" before "Orion Nebula"
  const o = F.search(index, 'ori').map((e) => e.key);
  assert.equal(o[0], 'con:Ori');
  assert.equal(F.normName("Orion's Belt"), 'orions belt');
  assert.equal(entry('star:Betelgeuse').sub, 'Star in Orion');
});

// ------------------------------------------------------------------ dates
test('days are added across months, years, the 1582 calendar change and BCE years', () => {
  const d = (w) => [w.year, w.month, w.day];
  assert.deepEqual(d(F.addDays({ year: 2026, month: 12, day: 31 }, 1)), [2027, 1, 1]);
  assert.deepEqual(d(F.addDays({ year: 2026, month: 3, day: 1 }, -1)), [2026, 2, 28]);
  assert.deepEqual(d(F.addDays({ year: 1582, month: 10, day: 4 }, 1)), [1582, 10, 15]);
  assert.deepEqual(d(F.addDays({ year: -2559, month: 1, day: 1 }, -1)), [-2560, 12, 31]);
  assert.deepEqual(d(F.addDays({ year: 0, month: 2, day: 28 }, 1)), [0, 2, 29]);   // 1 BCE is a Julian leap year
});

// ------------------------------------------------------------------ is it up, and the offers
const when = (year, month, day, hour = 22, minute = 0) => ({ year, month, day, hour, minute });
// an independent altitude, straight from skytime.js, for a fixed direction
function altOf(v, w, p) {
  const s = T.skyState(jdFromLocal(w, p.lon), p.lon);
  return T.altAzFromVec(T.mxv(T.horizonMatrix(s.prec, s.theta, p.lat), v)).alt;
}

test('Orion over Giza on a December evening is up, with nothing to offer', () => {
  const p = rw.planFind(entry('con:Ori'), place('giza'), when(2026, 12, 13));
  assert.ok(p.now.alt > 30 && p.now.alt < 70, `alt ${p.now.alt}`);
  assert.equal(p.now.sky, 'dark');
  assert.equal(p.now.good, true);
  assert.ok(Math.abs(p.now.alt - altOf(rw._conAt(entry('con:Ori').ref, 2026.95), when(2026, 12, 13), place('giza'))) < 0.05);
  assert.match(F.nowText(entry('con:Ori'), p, 'Giza, Egypt', when(2026, 12, 13)), /^Orion is \d+° up in the (east|south-east|south)\.$/);
  assert.deepEqual([p.time, p.place, p.month], [null, null, null]);   // well placed: no offers, even where it would be higher
});

test('Orion in June: down at 22:00, and the month it is high at that hour is offered (winter)', () => {
  const w = when(2026, 6, 13), p = rw.planFind(entry('con:Ori'), place('giza'), w);
  assert.ok(p.now.alt < 0);
  assert.equal(p.never, false);   // it is up that day, in daylight
  assert.equal(p.time, null);   // its highest that day is at noon, in daylight: not offered
  assert.ok(p.month, 'a month is offered');
  assert.ok([11, 12, 1, 2, 3].includes(p.month.when.month), `month ${p.month.when.month}`);
  assert.equal(p.month.sky, 'dark');
  assert.match(F.nowText(entry('con:Ori'), p, 'Giza, Egypt', w), /below the horizon from Giza, Egypt at 22:00/);
});

test('the Southern Cross never rises from London: a southern place is offered, and no hour', () => {
  const w = when(2026, 4, 15), p = rw.planFind(entry('con:Cru'), place('london'), w);
  assert.equal(p.never, true);
  assert.equal(p.time, null);
  assert.ok(p.place && p.place.place.lat < 0, 'a southern place');
  assert.ok(p.place.alt > 30);
  assert.match(F.nowText(entry('con:Cru'), p, 'London (Greenwich)', w), /does not rise/);
  assert.match(F.offerText('place', p.place, w), /^From .+, at the same time: \d+° up/);
});

test('a constellation that rises later that night: the hour it is highest, to the minute, in a dark sky', () => {
  // Leo from Giza in mid-January at 19:00: low in the east, highest around 02:00-03:00 the next morning
  const w = when(2026, 1, 15, 19, 0), p = rw.planFind(entry('con:Leo'), place('giza'), w);
  assert.ok(p.now.alt < 15);
  assert.ok(p.time, 'an hour is offered');
  assert.equal(p.place, null);   // at 19:00 it is low or down from every listed place
  assert.equal(p.time.sky, 'dark');
  assert.ok(p.time.alt > 60, `alt ${p.time.alt}`);
  assert.equal(p.time.when.day, 16);   // after midnight: the next date
  assert.ok(p.time.when.hour >= 1 && p.time.when.hour <= 4, `hour ${p.time.when.hour}`);
  assert.match(F.offerText('time', p.time, w), /^At \d\d:\d\d on 16 January: \d+° up, its highest after dark$/);
  // and it is the highest minute of that dark stretch
  const v = rw._conAt(entry('con:Leo').ref, T.jyear(jdFromLocal(p.time.when, place('giza').lon)));
  const a0 = altOf(v, p.time.when, place('giza'));
  for (const dm of [-3, 3]) {
    const m = p.time.when.hour * 60 + p.time.when.minute + dm;
    assert.ok(altOf(v, { ...p.time.when, hour: Math.floor(m / 60), minute: m % 60 }, place('giza')) <= a0 + 1e-6);
  }
});

test('the Sun at night: its noon that day is offered', () => {
  const w = when(2026, 12, 13), p = rw.planFind(entry('body:sun'), place('giza'), w);
  assert.ok(p.now.alt < 0);
  assert.ok(p.time, 'noon is offered');
  assert.equal(p.time.when.day, 13);
  const m = p.time.when.hour * 60 + p.time.when.minute;
  assert.ok(Math.abs(m - 720) <= 17, `local solar noon within the equation of time: ${p.time.when.hour}:${p.time.when.minute}`);
});

test('Polaris from Sydney: never up, a northern place is offered', () => {
  const p = rw.planFind(entry('star:Polaris'), place('sydney'), when(2026, 12, 13));
  assert.equal(p.never, true);
  assert.ok(p.place && p.place.place.lat > 20);
});

test('precession: Crux was up over Giza in 3000 BCE', () => {
  // the Southern Cross was seen from the Mediterranean in antiquity; it has since sunk below the horizon there
  const best = (y) => { const p = rw.planFind(entry('con:Cru'), place('giza'), when(y, 4, 15)); return p.never ? -1 : (p.time || p.now).alt; };
  assert.ok(best(-2999) > 5, `alt ${best(-2999)}`);
  assert.ok(best(2026) < 0);
});

// ------------------------------------------------------------------ in the sky
test('the rewind lands facing a chosen target, and outlines it in gold', async () => {
  const e = entry('con:Ori');
  rw.setTarget(e, { aim: true });
  await rw.start(place('giza'), when(2026, 12, 13));
  assert.equal(rw.landed, true);   // reduce motion: lands at once
  assert.equal(rw.aimPending, false);
  const M = rw.M || T.horizonMatrix(rw.s1.prec, rw.s1.theta, place('giza').lat);
  const h = T.altAzFromVec(T.mxv(M, rw._conAt(e.ref, rw.s1.epj)));
  assert.ok(Math.abs(((rw.cam.az - h.az + 540) % 360) - 180) < 0.01, `az ${rw.cam.az} vs ${h.az}`);
  assert.ok(Math.abs(rw.cam.alt - Math.max(h.alt, 0)) < 15);
  assert.ok(rw.cam.fov >= 30 && rw.cam.fov <= 130);
  const ctx = new RecordingContext('overlay');
  rw.frame(1 / 60, ctx, W, H, 1); rw.frame(1, ctx, W, H, 1);
  const texts = ctx.ops.filter((o) => o.k === 'text').map((o) => o.text);
  assert.ok(texts.includes('ORION'), 'the name is drawn');
  assert.ok(ctx.ops.some((o) => typeof o.style === 'string' && o.style.startsWith('rgba(242,184,75')), 'something gold is drawn');
  // looking at something else turns the view (at once, motion reduced) and moves the outline
  rw.lookAt(entry('star:Sirius'));
  const hs = T.altAzFromVec(T.mxv(rw.M, rw._at(entry('star:Sirius').ref)));
  assert.ok(Math.abs(((rw.cam.az - hs.az + 540) % 360) - 180) < 0.01);
  rw.setTarget(null);
  assert.equal(rw.target, null);
});

test('a target below the horizon: the view faces its direction and a mark is drawn on the horizon', async () => {
  const e = entry('con:Cru');
  rw.setTarget(e, { aim: true });
  await rw.start(place('london'), when(2026, 4, 15));
  const h = T.altAzFromVec(T.mxv(T.horizonMatrix(rw.s1.prec, rw.s1.theta, place('london').lat), rw._conAt(e.ref, rw.s1.epj)));
  assert.ok(h.alt < 0);
  assert.ok(Math.abs(((rw.cam.az - h.az + 540) % 360) - 180) < 0.01);
  const ctx = new RecordingContext('overlay');
  rw.frame(1 / 60, ctx, W, H, 1);
  assert.ok(ctx.ops.some((o) => o.k === 'text' && o.text === 'Crux · below the horizon'));
  rw.setTarget(null);
});

test('offers are only ones that show it: Sagittarius on a December night, not low at dusk nor from the Antarctic daylight', () => {
  const w = when(2026, 12, 13), p = rw.planFind(entry('con:Sgr'), place('giza'), w);
  assert.ok(p.now.alt < 0);
  for (const k of ['time', 'place', 'month']) if (p[k]) { assert.ok(p[k].alt >= F.OFFER_ALT, k); assert.equal(p[k].sky, 'dark', k); }
  assert.ok(p.month && [6, 7, 8, 9].includes(p.month.when.month), `month ${p.month && p.month.when.month}`);
  assert.match(F.offerText('month', p.month, w), /^In (June|July|August|September), at 22:00: \d+° up$/);
});

test('names in sentences: the Sun, the Moon and most deep-sky objects take "the"', () => {
  assert.equal(F.subject(entry('body:sun')), 'The Sun');
  assert.equal(F.subject(entry('body:moon')), 'The Moon');
  assert.equal(F.subject(entry('body:jupiter')), 'Jupiter');
  assert.equal(F.subject(entry('con:Ori')), 'Orion');
  assert.equal(F.subject(entry('star:Sirius')), 'Sirius');
  assert.equal(F.subject(first('pleiades')), 'The Pleiades');
  assert.equal(F.subject(first('omega centauri')), 'Omega Centauri');
  assert.equal(F.subject(first('ptolemy')), "Ptolemy's Cluster");
  assert.equal(first('andromeda galaxy').sub, 'Galaxy');
  assert.equal(first('ring nebula').sub, 'Planetary nebula');
  const p = rw.planFind(entry('body:sun'), place('giza'), when(2026, 12, 13));
  assert.match(F.nowText(entry('body:sun'), p, 'Giza, Egypt', when(2026, 12, 13)), /^The Sun is below the horizon/);
});
