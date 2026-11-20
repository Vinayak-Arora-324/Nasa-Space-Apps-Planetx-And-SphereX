#!/usr/bin/env node
// Parity harness for "Turn back the sky" (js/blink/rewind.js), docs/object-framework.md section 21.9.
//
//   node frontend/dev/rewind-parity.mjs --record <out.json.gz>
//   node frontend/dev/rewind-parity.mjs --compare <baseline.json.gz> [--intended <intended.json>]
//
// It drives the REAL Rewind class in node with deterministic stubs (frontend/dev/stubs/): a recording 2D context
// (overlay and trail canvas), a zenithal-equidistant sphere stub, a fixed Date (2026-11-20T12:00Z), reduce-motion
// matchMedia, and a fetch that reads frontend/data/. Cases: 8 dates x 4 places at 22:00 local solar time, plus Giza
// at 05:30 and 17:30 for every date (reduce motion on: the landed sky), plus three whirls with motion on.
//
// What is recorded is read ONLY through the observable outputs below, so refactors of rewind.js keep working as
// long as they keep them. Rewind members the harness reads (later slices must keep them, or update this list):
//   constructor({ sphere, input, hud, onChange }); start(place, when); frame(dt, ctx, W, H, dpr); mode;
//   stars[] (each with .hip) and _at(star)       -> star ICRS unit vectors at the shown epoch;
//   dso.objs[] (each with .id; R1: the rewind's deep-sky objects, which moved out of sky.dsos when rewind-dso.json became its own file;
//   the baseline run, at e4b6943, read sky.dsos) and _drift(o) -> deep-sky label/marker directions;
//   b1 { sun{v,alt,az,lon,radius,eclipse}, moon{v,alt,az,k,radius,waxing,sig,arc}, planets[{name,v,alt,mag}], light }
//                                                 and the exported skyLines(b1);
//   washL (landed: the skyLight result: wash, zen, hor, mlim, lineA, dsoA, glow);
//   epj, jd (landed) / jdShown (every frame), M (ICRS -> horizon matrix, 3x3 rows), speed, overlayA, trailA,
//   groundA, bodyA, washA; tctx (the trail canvas context, to count trail segments);
//   hud.year / .sub / .legend / .sky / .live (textContent, hidden).
// Everything drawn comes from the recording context: labels (fillText after the Labeler), arcs / ellipses / paths
// with styles ("draw"), and gradient colour stops ("skycolour"). Dso screen points are projected here with the
// sphere stub from the drift vector (so they do not depend on rewind internals).
//
// Tolerances (section 21.9.3, "Refactor commits"): star / body / dso directions 1e-12 rad; alt / az / Moon phase
// 1e-9; labels the same set, positions 0.5 px, colours exact; sky colour 1e-9; HUD identical; whirls: first and last
// recorded frame exact, mid-whirl epoch 0.03 yr, drawn points 0.5 px.
import { gzipSync, gunzipSync } from 'node:zlib';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { installEnv, env, fakeEl } from './stubs/env.mjs';
import { RecordingContext } from './stubs/recording-ctx.mjs';
import { SphereStub } from './stubs/sphere-stub.mjs';

const W = 1280, H = 800, D2R = Math.PI / 180;
const SCALE = 1e13;   // unit vectors are stored as integers in units of 1e-13

export const DATES = [
  ['b15000', -14999], ['b10000', -9999], ['b3000', -2999], ['ce1', 1], ['ce1900', 1900], ['now2026', 2026], ['ce2100', 2100], ['ce15000', 15000],
];
const PLACE_IDS = ['giza', 'sydney', 'alaska', 'mcmurdo'];
const WHIRLS = [['now>b3000', -2999], ['now>b15000', -14999], ['now>ce15000', 15000]];

export function buildCases(PLACES) {
  const place = (id) => PLACES.find((p) => p.id === id);
  const cases = [];
  for (const [d, year] of DATES) {
    cases.push({ key: `${d}|giza|22:00`, date: d, place: place('giza'), when: { year, month: 11, day: 20, hour: 22, minute: 0 }, first: true });
    for (const id of PLACE_IDS.slice(1)) cases.push({ key: `${d}|${id}|22:00`, date: d, place: place(id), when: { year, month: 11, day: 20, hour: 22, minute: 0 } });
    for (const [h, m] of [[5, 30], [17, 30]]) cases.push({ key: `${d}|giza|${String(h).padStart(2, '0')}:${m}`, date: d, place: place('giza'), when: { year, month: 11, day: 20, hour: h, minute: m } });
  }
  return cases;
}

// ------------------------------------------------------------------ rounding
const qd = (x, d) => { const k = 10 ** d; return Math.round(x * k) / k; };
const qv = (v) => v.map((x) => Math.round(x * SCALE));
const qa = (a, d) => a.map((x) => (typeof x === 'number' ? qd(x, d) : x));

// ------------------------------------------------------------------ one rewind
async function makeRewind(mod) {
  const sphere = new SphereStub(W, H), input = fakeEl();
  const hud = { box: fakeEl(), year: fakeEl(), sub: fakeEl(), legend: fakeEl(), sky: fakeEl(), live: fakeEl() };
  const rw = new mod.Rewind({ sphere, input, hud, onChange() {} });
  return { rw, sphere, hud, ctx: new RecordingContext('overlay') };
}

function summariseOps(ops) {
  const draws = [], labels = [], grads = [];
  for (const o of ops) {
    if (o.k === 'text') {
      labels.push({ text: o.text, x: qd(o.x, 3), y: qd(o.y, 3), font: o.font, color: typeof o.style === 'string' ? o.style : 'grad', align: o.align });
      continue;
    }
    const isG = o.style && typeof o.style === 'object';
    if (isG) grads.push({ k: o.k, g: o.style.grad, args: qa(o.style.args, 3), stops: o.style.stops.map(([t, c]) => [qd(t, 9), c]) });
    const n = { M: 0, L: 0, A: 0, E: 0, R: 0, Z: 0 }, arcs = [], pts = [];
    for (const p of o.path) {
      n[p[0]]++;
      if (p[0] === 'A' || p[0] === 'E' || p[0] === 'R') arcs.push([p[0], ...qa(p.slice(1), 3)]);
      else if (p[0] === 'M' || p[0] === 'L') pts.push(p[1], p[2]);
    }
    const np = pts.length / 2, step = Math.max(1, Math.ceil(np / 48)), sampled = [];
    for (let i = 0; i < np; i += step) sampled.push(qd(pts[2 * i], 3), qd(pts[2 * i + 1], 3));
    if (np > 1) sampled.push(qd(pts[2 * np - 2], 3), qd(pts[2 * np - 1], 3));
    const d = { k: o.k, st: isG ? 'grad' : o.style, lw: qd(o.lw, 6), dash: o.dash, a: qd(o.alpha, 9), comp: o.comp, n, arcs, pts: sampled };
    if (o.k === 'drawImage') d.img = o.img;
    draws.push(d);
  }
  return { draws, labels, grads };
}

function hudOf(h) {
  return { year: h.year.textContent, sub: h.sub.textContent, legend: h.legend.textContent, legendHidden: !!h.legend.hidden, sky: h.sky.textContent, skyHidden: !!h.sky.hidden, live: h.live.textContent };
}
const proj = (sphere, v) => {
  const p = sphere.world2screen(((Math.atan2(v[1], v[0]) / D2R) % 360 + 360) % 360, Math.asin(Math.max(-1, Math.min(1, v[2]))) / D2R);
  return p ? [qd(p.x, 3), qd(p.y, 3)] : null;
};
const light = (L) => ({ h: qd(L.h, 10), wash: qd(L.wash, 10), zen: qa(L.zen, 10), hor: qa(L.hor, 10), mlim: qd(L.mlim, 10), lineA: qd(L.lineA, 10), dsoA: qd(L.dsoA, 10), glow: qd(L.glow, 10) });

function bodiesOf(b, mod) {
  const m = b.moon, s = b.sun, sl = mod.skyLines(b);
  return {
    sun: { v: qv(s.v), lon: qd(s.lon, 10), radius: qd(s.radius, 12), eclipse: s.eclipse || null },
    moon: { v: qv(m.v), k: qd(m.k, 10), radius: qd(m.radius, 12), waxing: !!m.waxing, sig: qd(m.sig, 10), arc: m.arc ? m.arc.map(qv) : null },
    planets: b.planets.map((p) => ({ name: p.name, v: qv(p.v), mag: qd(p.mag, 9) })),
    skyLines: { text: sl.text, spoken: sl.spoken, caveat: sl.caveat },
    altaz: { sun: [qd(s.alt, 11), qd(s.az, 11)], moon: [qd(m.alt, 11), qd(m.az, 11)], planets: Object.fromEntries(b.planets.map((p) => [p.name, qd(p.alt, 11)])) },
  };
}

// the rewind's deep-sky objects: dso.objs since R1 (section 21.5), sky.dsos before; same ids and the same _drift(o) semantics
const dsoList = (rw) => (rw.dso ? rw.dso.objs : rw.sky.dsos);

async function runCase(mod, c, wantStars) {
  env.reduce = true;
  const { rw, sphere, hud, ctx } = await makeRewind(mod);
  await rw.start(c.place, c.when);
  rw.frame(1 / 60, ctx, W, H, 1); ctx.take(); rw.tctx.take();
  rw.frame(1 / 60, ctx, W, H, 1);
  const sum = summariseOps(ctx.take());
  const out = {
    mode: rw.mode, epj: qd(rw.epj, 9), jd: qd(rw.jd, 7),
    bodies: bodiesOf(rw.b1, mod),
    dso: Object.fromEntries(dsoList(rw).map((o) => [o.id, proj(sphere, rw._drift(o))])),
    labels: sum.labels, draw: sum.draws,
    sky: { light: light(rw.washL), washA: qd(rw.washA, 9), gradients: sum.grads },
    hud: hudOf(hud),
  };
  const extra = wantStars ? {
    stars: { epj: out.epj, hip: rw.stars.map((s) => s.hip), v: rw.stars.map((s) => qv(rw._at(s))) },
    dsoV: Object.fromEntries(dsoList(rw).map((o) => [o.id, qv(rw._drift(o))])),
  } : null;
  return { out, extra };
}

async function runWhirl(mod, [key, year], PLACES) {
  env.reduce = false;
  const { rw, hud, ctx } = await makeRewind(mod);
  const place = PLACES.find((p) => p.id === 'giza');
  await rw.start(place, { year, month: 11, day: 20, hour: 22, minute: 0 });
  const frames = [];
  const snap = (i) => {
    const sum = summariseOps(ctx.take()), trail = rw.tctx.take();
    frames.push({
      i, mode: rw.mode, jd: qd(rw.jdShown, 7), epj: qd(rw.epj, 9), M: rw.M.flat ? rw.M.flat().map((x) => qd(x, 12)) : rw.M.map((x) => qd(x, 12)),
      speed: qd(rw.speed, 9), overlayA: qd(rw.overlayA, 9), trailA: qd(rw.trailA, 9), groundA: qd(rw.groundA, 9), bodyA: qd(rw.bodyA ?? 0, 9), washA: qd(rw.washA ?? 0, 9),
      year: hud.year.textContent, sub: hud.sub.textContent, trailSegs: trail.filter((o) => o.k === 'stroke').length, nDraw: sum.draws.length, labels: sum.labels,
    });
  };
  let i = 0;
  for (; i < 4000; i++) {
    const sample = i % 10 === 0;
    ctx.enabled = rw.tctx.enabled = sample; ctx.ops = []; rw.tctx.ops = [];
    rw.frame(1 / 60, ctx, W, H, 1);
    if (sample) snap(i);
    if (rw.mode === 'landed') break;
  }
  if (frames[frames.length - 1].i !== i) { ctx.enabled = rw.tctx.enabled = true; ctx.ops = []; rw.tctx.ops = []; rw.frame(1 / 60, ctx, W, H, 1); snap(i + 1); }
  frames.push({ live: hud.live.textContent, total: i + 1 });
  ctx.enabled = true;
  return { key, frames };
}

/** Runs every case against the current frontend/js and returns the snapshot object. */
export async function record() {
  installEnv();
  const mod = await import('../js/blink/rewind.js');
  const snap = { version: 1, cases: {}, stars: {}, dsoV: {}, whirls: {} };
  for (const c of buildCases(mod.PLACES)) {
    const { out, extra } = await runCase(mod, c, c.first);
    snap.cases[c.key] = out;
    if (extra) { snap.stars[c.date] = extra.stars; snap.dsoV[c.date] = extra.dsoV; }
  }
  for (const w of WHIRLS) { const r = await runWhirl(mod, w, mod.PLACES); snap.whirls[r.key] = r.frames; }
  return snap;
}

// ------------------------------------------------------------------ comparison
const TOL = { dir: 1e-12, deg: 1e-9, val: 1e-9, px: 0.5, sky: 1e-9, epj: 0.03 };
const ang = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) / SCALE;   // chord, equal to the angle to 1e-24
const wrapd = (d) => { const x = ((d % 360) + 540) % 360 - 180; return x; };

class Diffs {
  constructor() { this.list = []; }
  add(item, key, size, unit, detail, extra = {}) { this.list.push({ item, key, size, unit, detail, ...extra }); }
  num(item, key, a, b, tol, unit, detail = '') {
    if (a === b) return;
    if (a == null || b == null || typeof a !== typeof b) { this.add(item, key, null, unit, `${detail}${JSON.stringify(a)} -> ${JSON.stringify(b)}`); return; }
    const d = Math.abs(a - b);
    if (d > tol) this.add(item, key, d, unit, `${detail}${a} -> ${b}`);
  }
  vec(item, key, a, b, tol = TOL.dir) {
    if (!a || !b) { if (a !== b) this.add(item, key, null, 'rad', 'present in only one'); return; }
    const d = ang(a, b); if (d > tol) this.add(item, key, d, 'rad', '');
  }
  eq(item, key, a, b, detail = '') {
    if (JSON.stringify(a) !== JSON.stringify(b)) this.add(item, key, null, 'text', `${detail}${JSON.stringify(a)} -> ${JSON.stringify(b)}`);
  }
}

const numsOf = (s) => (typeof s === 'string' ? (s.match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g) || []).map(Number) : []);
const skel = (s) => (typeof s === 'string' ? s.replace(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g, '#') : s);
function styleEq(a, b, tol) {
  if (a === b) return true;
  if (typeof a !== 'string' || typeof b !== 'string' || skel(a) !== skel(b)) return false;
  const x = numsOf(a), y = numsOf(b);
  return x.every((v, i) => Math.abs(v - y[i]) <= tol);
}

function cmpLabels(D, key, A, B, pxTol, tag = 'labels') {
  // match by text: greedy nearest within the same text
  const pool = new Map();
  for (const l of B) { if (!pool.has(l.text)) pool.set(l.text, []); pool.get(l.text).push(l); }
  const gone = [];
  for (const a of A) {
    const c = pool.get(a.text);
    if (!c || !c.length) { gone.push(a); continue; }
    let bi = 0, bd = Infinity;
    c.forEach((b, i) => { const d = Math.hypot(a.x - b.x, a.y - b.y); if (d < bd) { bd = d; bi = i; } });
    const [b] = c.splice(bi, 1);
    if (bd > pxTol) D.add(tag, key, bd, 'px', `"${a.text}" (${a.x},${a.y}) -> (${b.x},${b.y})`, { text: a.text, change: 'moved' });
    if (a.color !== b.color || a.font !== b.font || a.align !== b.align)
      D.add(tag, key, null, 'style', `"${a.text}" ${a.color} ${a.font} -> ${b.color} ${b.font}`, { text: a.text, change: 'style' });
  }
  for (const a of gone) D.add(tag, key, null, 'label', `"${a.text}" at (${a.x},${a.y}) removed`, { text: a.text, change: 'removed' });
  for (const c of pool.values()) for (const b of c) D.add(tag, key, null, 'label', `"${b.text}" at (${b.x},${b.y}) added`, { text: b.text, change: 'added' });
}

function cmpDraw(D, key, A, B, pxTol) {
  const by = (L) => { const m = new Map(); for (const o of L) { if (!m.has(o.k)) m.set(o.k, []); m.get(o.k).push(o); } return m; };
  const a = by(A), b = by(B);
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(k) || [], y = b.get(k) || [];
    if (x.length !== y.length) D.add('draw', `${key}|${k}`, Math.abs(x.length - y.length), 'ops', `${x.length} -> ${y.length} ${k} operations`);
    for (let i = 0; i < Math.min(x.length, y.length); i++) {
      const p = x[i], q = y[i], kk = `${key}|${k}#${i}`;
      if (!styleEq(p.st, q.st, 1e-9) || Math.abs(p.lw - q.lw) > 1e-9 || Math.abs(p.a - q.a) > 1e-9 || p.comp !== q.comp || JSON.stringify(p.dash) !== JSON.stringify(q.dash))
        { D.add('draw', kk, null, 'style', `${p.st} ${p.lw} ${p.a} -> ${q.st} ${q.lw} ${q.a}`); continue; }
      if (JSON.stringify(p.n) !== JSON.stringify(q.n)) { D.add('draw', kk, null, 'path', `segments ${JSON.stringify(p.n)} -> ${JSON.stringify(q.n)}`); continue; }
      let d = 0;
      for (let j = 0; j < p.pts.length; j++) d = Math.max(d, Math.abs(p.pts[j] - q.pts[j]));
      for (let j = 0; j < p.arcs.length; j++) for (let t = 1; t < 5; t++) if (typeof p.arcs[j][t] === 'number') d = Math.max(d, Math.abs(p.arcs[j][t] - q.arcs[j][t]));
      if (d > pxTol) D.add('draw', kk, d, 'px', `${p.st}`);
    }
  }
}

function cmpGrads(D, key, A, B) {
  if (A.length !== B.length) D.add('skycolour', `${key}|gradients`, Math.abs(A.length - B.length), 'ops', `${A.length} -> ${B.length} gradients`);
  for (let i = 0; i < Math.min(A.length, B.length); i++) {
    const a = A[i], b = B[i], k = `${key}|gradient#${i}`;
    if (a.g !== b.g || a.stops.length !== b.stops.length) { D.add('skycolour', k, null, 'stops', 'gradient kind or stop count differs'); continue; }
    a.args.forEach((v, j) => D.num('skycolour', k, v, b.args[j], TOL.px, 'px', 'geometry '));
    a.stops.forEach(([t, c], j) => {
      D.num('skycolour', k, t, b.stops[j][0], TOL.sky, 'offset');
      if (!styleEq(c, b.stops[j][1], TOL.sky)) D.add('skycolour', k, null, 'colour', `stop ${j}: ${c} -> ${b.stops[j][1]}`);
    });
  }
}

function cmpCase(D, key, a, b) {
  const bo = (n) => `${key}|${n}`;
  D.eq('hud', key, a.mode, b.mode, 'mode ');
  D.num('hud', `${key}|epj`, a.epj, b.epj, 1e-7, 'yr'); D.num('hud', `${key}|jd`, a.jd, b.jd, 1e-5, 'day');
  for (const k of Object.keys(a.hud)) D.eq('hud', `${key}|${k}`, a.hud[k], b.hud[k]);
  // bodies
  const A = a.bodies, B = b.bodies;
  D.vec('bodies', bo('sun.v'), A.sun.v, B.sun.v);
  D.num('bodies', bo('sun.lon'), A.sun.lon, B.sun.lon, TOL.val, 'deg'); D.num('bodies', bo('sun.radius'), A.sun.radius, B.sun.radius, 1e-11, 'deg');
  D.eq('bodies', bo('sun.eclipse'), A.sun.eclipse, B.sun.eclipse);
  D.vec('bodies', bo('moon.v'), A.moon.v, B.moon.v);
  D.num('bodies', bo('moon.k'), A.moon.k, B.moon.k, TOL.val, 'frac'); D.num('bodies', bo('moon.sig'), A.moon.sig, B.moon.sig, TOL.val, 'deg');
  D.num('bodies', bo('moon.radius'), A.moon.radius, B.moon.radius, 1e-11, 'deg'); D.eq('bodies', bo('moon.waxing'), A.moon.waxing, B.moon.waxing);
  if ((A.moon.arc === null) !== (B.moon.arc === null)) D.add('bodies', bo('moon.arc'), null, 'rad', 'arc present in only one');
  else if (A.moon.arc) A.moon.arc.forEach((v, i) => D.vec('bodies', bo(`moon.arc[${i}]`), v, B.moon.arc[i]));
  const pb = new Map(B.planets.map((p) => [p.name, p]));
  for (const p of A.planets) { const q = pb.get(p.name); if (!q) { D.add('bodies', bo(`planet.${p.name}`), null, 'object', 'removed'); continue; } D.vec('bodies', bo(`planet.${p.name}.v`), p.v, q.v); D.num('bodies', bo(`planet.${p.name}.mag`), p.mag, q.mag, TOL.val, 'mag'); }
  for (const p of B.planets) if (!A.planets.some((x) => x.name === p.name)) D.add('bodies', bo(`planet.${p.name}`), null, 'object', 'added');
  for (const k of ['text', 'spoken', 'caveat']) D.eq('bodies', bo(`skyLines.${k}`), A.skyLines[k], B.skyLines[k]);
  // alt / az
  for (const w of ['sun', 'moon']) {
    D.num('altaz', bo(`${w}.alt`), A.altaz[w][0], B.altaz[w][0], TOL.deg, 'deg');
    const d = Math.abs(wrapd(A.altaz[w][1] - B.altaz[w][1])); if (d > TOL.deg) D.add('altaz', bo(`${w}.az`), d, 'deg', `${A.altaz[w][1]} -> ${B.altaz[w][1]}`);
  }
  for (const [n, v] of Object.entries(A.altaz.planets)) D.num('altaz', bo(`planet.${n}.alt`), v, B.altaz.planets[n], TOL.deg, 'deg');
  // dso screen points
  for (const id of new Set([...Object.keys(a.dso), ...Object.keys(b.dso)])) {
    const p = a.dso[id], q = b.dso[id];
    if (!p || !q) { if (p !== q) D.add('dso', bo(id), null, 'px', `screen point ${JSON.stringify(p)} -> ${JSON.stringify(q)}`); continue; }
    D.num('dso', bo(`${id}.x`), p[0], q[0], TOL.px, 'px'); D.num('dso', bo(`${id}.y`), p[1], q[1], TOL.px, 'px');
  }
  cmpLabels(D, key, a.labels, b.labels, TOL.px);
  cmpDraw(D, key, a.draw, b.draw, TOL.px);
  // sky colour
  for (const k of ['h', 'wash', 'mlim', 'lineA', 'dsoA', 'glow']) D.num('skycolour', bo(k), a.sky.light[k], b.sky.light[k], TOL.sky, 'val');
  for (const k of ['zen', 'hor']) a.sky.light[k].forEach((v, i) => D.num('skycolour', bo(`${k}[${i}]`), v, b.sky.light[k][i], TOL.sky, 'val'));
  D.num('skycolour', bo('washA'), a.sky.washA, b.sky.washA, TOL.sky, 'val');
  cmpGrads(D, key, a.sky.gradients, b.sky.gradients);
}

function cmpWhirl(D, key, A, B) {
  const fa = A.filter((f) => f.mode), fb = B.filter((f) => f.mode), n = fa.length;
  if (fa.length !== fb.length) D.add('whirl', `${key}|frames`, Math.abs(fa.length - fb.length), 'frames', `${fa.length} -> ${fb.length} recorded frames`);
  D.eq('hud', `${key}|live`, A[A.length - 1].live, B[B.length - 1].live);
  for (let i = 0; i < Math.min(fa.length, fb.length); i++) {
    const a = fa[i], b = fb[i], k = `${key}|f${a.i}`, edge = i === 0 || i === n - 1;
    const ep = edge ? 1e-9 : TOL.epj, px = edge ? 1e-3 : TOL.px, mt = edge ? 1e-9 : 1e-4, nt = edge ? 1e-9 : 1e-6;
    D.eq('whirl', `${k}|mode`, a.mode, b.mode); D.eq('whirl', `${k}|frame`, a.i, b.i);
    D.num('whirl', `${k}|epj`, a.epj, b.epj, ep, 'yr'); D.num('whirl', `${k}|jd`, a.jd, b.jd, edge ? 1e-6 : ep * 365.25, 'day');
    a.M.forEach((v, j) => D.num('whirl', `${k}|M${j}`, v, b.M[j], mt, 'val'));
    for (const f of ['speed', 'overlayA', 'trailA', 'groundA', 'bodyA', 'washA']) D.num('whirl', `${k}|${f}`, a[f], b[f], nt, 'val');
    D.eq('whirl', `${k}|year`, a.year, b.year); D.eq('whirl', `${k}|sub`, a.sub, b.sub);
    D.num('whirl', `${k}|trailSegs`, a.trailSegs, b.trailSegs, edge ? 0 : Math.max(2, 0.02 * a.trailSegs), 'segments');
    D.num('whirl', `${k}|nDraw`, a.nDraw, b.nDraw, edge ? 0 : Math.max(2, 0.02 * a.nDraw), 'ops');
    cmpLabels(D, k, a.labels, b.labels, px, 'whirl');
  }
}

/** Compares two snapshots. intended: list of entries (see header of intended.json handling). */
export function compare(base, cur, intended = []) {
  const D = new Diffs();
  for (const d of new Set([...Object.keys(base.stars), ...Object.keys(cur.stars)])) {
    const a = base.stars[d], b = cur.stars[d];
    if (!a || !b) { D.add('stars', d, null, 'set', 'date present in only one'); continue; }
    D.num('stars', `${d}|epj`, a.epj, b.epj, 1e-7, 'yr');
    const bm = new Map(b.hip.map((h, i) => [h, i]));
    for (let i = 0; i < a.hip.length; i++) {
      const j = bm.get(a.hip[i]);
      if (j === undefined) { D.add('stars', `${d}|HIP ${a.hip[i]}`, null, 'star', 'removed'); continue; }
      D.vec('stars', `${d}|HIP ${a.hip[i]}`, a.v[i], b.v[j]);
    }
    const am = new Set(a.hip); for (const h of b.hip) if (!am.has(h)) D.add('stars', `${d}|HIP ${h}`, null, 'star', 'added');
  }
  for (const d of new Set([...Object.keys(base.dsoV), ...Object.keys(cur.dsoV)])) {
    const a = base.dsoV[d] || {}, b = cur.dsoV[d] || {};
    for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (!a[id] || !b[id]) D.add('dso', `${d}|${id}`, null, 'object', a[id] ? 'removed' : 'added'); else D.vec('dso', `${d}|${id}`, a[id], b[id]);
    }
  }
  for (const k of new Set([...Object.keys(base.cases), ...Object.keys(cur.cases)])) {
    if (!base.cases[k] || !cur.cases[k]) { D.add('hud', k, null, 'case', base.cases[k] ? 'case missing from the new run' : 'case not in the baseline'); continue; }
    cmpCase(D, k, base.cases[k], cur.cases[k]);
  }
  for (const k of new Set([...Object.keys(base.whirls), ...Object.keys(cur.whirls)])) {
    if (!base.whirls[k] || !cur.whirls[k]) { D.add('whirl', k, null, 'case', 'whirl missing'); continue; }
    cmpWhirl(D, k, base.whirls[k], cur.whirls[k]);
  }
  // intended differences
  const used = new Map(intended.map((e) => [e, 0]));
  for (const d of D.list) {
    for (const e of intended) {
      if (e.item !== d.item || !new RegExp(e.key).test(d.key)) continue;
      if (e.text !== undefined && !(d.text !== undefined && new RegExp(e.text).test(d.text))) continue;
      if (e.change && e.change !== 'any' && e.change !== d.change) continue;
      if (e.unit && d.unit && e.unit !== d.unit && d.size !== null) continue;
      if (d.size !== null && e.max !== undefined && d.size > e.max) continue;
      d.covered = e; used.set(e, used.get(e) + 1); break;
    }
  }
  return { diffs: D.list, uncovered: D.list.filter((d) => !d.covered), used };
}

export function report(res, log = console.log) {
  const groups = new Map();
  for (const d of res.diffs) { if (!groups.has(d.item)) groups.set(d.item, []); groups.get(d.item).push(d); }
  for (const item of ['stars', 'bodies', 'altaz', 'dso', 'labels', 'draw', 'skycolour', 'hud', 'whirl']) {
    const g = groups.get(item); if (!g) continue;
    const bad = g.filter((d) => !d.covered);
    log(`== ${item}: ${g.length} difference(s), ${bad.length} not covered by intended.json`);
    for (const d of bad.slice(0, 40)) log(`  ${d.key}  ${d.size === null ? 'n/a' : d.size.toPrecision(3)} ${d.unit}  ${d.detail}`);
    if (bad.length > 40) log(`  ... and ${bad.length - 40} more`);
  }
  const used = [...res.used].filter(([, n]) => n);
  log(`intended entries used: ${used.length} of ${res.used.size}`);
  for (const [e, n] of used) log(`  ${n} x ${e.item} /${e.key}/${e.text ? ` text /${e.text}/` : ''} max ${e.max}${e.unit ? ' ' + e.unit : ''}: ${e.reason}`);
  log(res.uncovered.length ? `FAIL: ${res.uncovered.length} difference(s) not in the intended list` : `OK: no differences outside the intended list (${res.diffs.length} covered)`);
}

export const readSnapshot = (file) => JSON.parse(gunzipSync(readFileSync(file)).toString('utf8'));

async function main() {
  const a = process.argv.slice(2), arg = (f) => { const i = a.indexOf(f); return i >= 0 ? a[i + 1] : null; };
  if (arg('--record')) {
    const t0 = Date.now(), snap = await record();
    const json = JSON.stringify(snap), gz = gzipSync(json, { level: 9 });
    writeFileSync(arg('--record'), gz);
    console.log(`recorded ${Object.keys(snap.cases).length} cases and ${Object.keys(snap.whirls).length} whirls: ${(json.length / 1024).toFixed(0)} KiB raw, ${(gz.length / 1024).toFixed(0)} KiB gzipped`);
    return;
  }
  if (arg('--compare')) {
    const base = readSnapshot(arg('--compare')), intended = arg('--intended') ? JSON.parse(readFileSync(arg('--intended'), 'utf8')) : [];
    const res = compare(base, JSON.parse(JSON.stringify(await record())), intended);
    report(res);
    process.exit(res.uncovered.length ? 1 : 0);
  }
  console.log('usage: rewind-parity.mjs --record <out.json.gz> | --compare <baseline.json.gz> [--intended <intended.json>]');
  process.exit(2);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((e) => { console.error(e); process.exit(2); });
