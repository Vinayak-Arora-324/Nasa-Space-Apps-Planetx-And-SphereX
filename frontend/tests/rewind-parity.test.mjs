// "Turn back the sky" parity (docs/object-framework.md section 21.9): the real Rewind, driven in node with
// deterministic stubs, against the baseline recorded at e4b6943, with the intended differences in intended.json.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { record, compare, report, readSnapshot } from '../dev/rewind-parity.mjs';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'rewind-parity');
const base = readSnapshot(path.join(dir, 'baseline-e4b6943.json.gz'));
const intended = JSON.parse(readFileSync(path.join(dir, 'intended.json'), 'utf8'));
const cur = JSON.parse(JSON.stringify(await record()));   // plain data, so the perturbations below cannot touch it
const clone = (o) => JSON.parse(JSON.stringify(o));

test('the rewind matches the baseline except for the intended differences', () => {
  const res = compare(base, cur, intended);
  const lines = []; report(res, (l) => lines.push(l));
  assert.equal(res.uncovered.length, 0, lines.join('\n'));
});

test('the baseline has the 8 dates x (4 places + 2 Giza times) and 3 whirls', () => {
  assert.equal(Object.keys(base.cases).length, 48);
  assert.equal(Object.keys(base.stars).length, 8);
  assert.deepEqual(Object.keys(base.whirls), ['now>b3000', 'now>b15000', 'now>ce15000']);
});

test('self-test: a star moved 1e-9 rad is detected, and an intended entry cannot hide a larger one', () => {
  const p = clone(cur), s = p.stars.ce1900;
  s.v[10][0] += 1e4;   // 1e4 x 1e-13 = 1e-9
  const res = compare(base, p, intended);   // the intended differences (one Earth, ...) are present in every run
  const d = res.uncovered.filter((x) => x.item === 'stars');
  assert.equal(d.length, 1); assert.ok(d[0].size > 0.9e-9 && d[0].size < 1.1e-9);
  const ok = compare(base, p, [...intended, { item: 'stars', key: 'ce1900', max: 2e-9, unit: 'rad', reason: 'test' }]);
  assert.equal(ok.uncovered.length, 0); assert.equal([...ok.used.values()].at(-1), 1);
  const small = compare(base, p, [...intended, { item: 'stars', key: 'ce1900', max: 5e-10, unit: 'rad', reason: 'test' }]);
  assert.equal(small.uncovered.length, 1);
});

test('self-test: a removed, moved or recoloured label is detected; intended entries cover exactly their change', () => {
  const key = 'ce1900|giza|22:00', p = clone(cur), L = p.cases[key].labels;
  const gone = L.shift(), mv = L[0], col = L[1];
  mv.x += 2; col.color = 'rgba(1,2,3,0.5)';
  const res = compare(base, p, intended);
  const lab = res.uncovered.filter((d) => d.item === 'labels');
  assert.deepEqual(lab.map((d) => d.change).sort(), ['moved', 'removed', 'style']);
  assert.ok(lab.some((d) => d.change === 'removed' && d.text === gone.text));
  const cover = [
    { item: 'labels', key, text: `^${gone.text}$`, change: 'removed', reason: 't' },
    { item: 'labels', key, text: `^${mv.text}$`, change: 'moved', max: 2.5, reason: 't' },
    { item: 'labels', key, text: `^${col.text}$`, change: 'style', reason: 't' },
  ];
  assert.equal(compare(base, p, [...intended, ...cover]).uncovered.filter((d) => d.item === 'labels').length, 0);
  cover[1].max = 1.5;
  assert.equal(compare(base, p, [...intended, ...cover]).uncovered.filter((d) => d.item === 'labels').length, 1);
});

test('self-test: body, sky colour, HUD and whirl changes are detected', () => {
  const key = 'now2026|giza|22:00', p = clone(cur);
  p.cases[key].bodies.moon.v[1] += 1e3;                 // 1e-10 rad: inside 1e-12? no, over it
  p.cases[key].bodies.altaz.sun[0] += 1e-6;
  p.cases[key].sky.light.wash += 1e-6;
  p.cases[key].hud.sub += '!';
  const w = p.whirls['now>b3000']; w[3].epj += 0.5; w[w.length - 2].epj += 1e-6;
  const items = new Set(compare(base, p, []).uncovered.map((d) => d.item));
  for (const i of ['bodies', 'altaz', 'skycolour', 'hud', 'whirl']) assert.ok(items.has(i), `${i} not detected`);
  const wh = compare(base, p, []).uncovered.filter((d) => d.item === 'whirl').map((d) => d.key);
  assert.ok(wh.some((k) => /\|f30\|epj$/.test(k)) && wh.some((k) => /\|epj$/.test(k) && !/\|f30\|/.test(k)), 'mid-whirl 0.5 yr and end 1e-6 yr both flagged');
});

test('self-test: a mid-whirl epoch within 0.03 yr passes, the end frame must be exact', () => {
  const p = clone(cur), w = p.whirls['now>b15000'];
  w[3].epj += 0.02;
  assert.equal(compare(base, p, []).uncovered.filter((d) => d.item === 'whirl' && /epj/.test(d.key)).length, 0);
});
