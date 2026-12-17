import test from 'node:test';
import assert from 'node:assert/strict';
import { SearchController, mergeResults, fmtDistance, resultSub, selectParams, kindLabel } from '../js/blink/search-box.js';

// fake timers: run() fires every pending timer whose time has come
function clock() {
  let now = 0, id = 0; const timers = new Map();
  return {
    setTimer: (f, ms) => { timers.set(++id, { at: now + ms, f }); return id; },
    clearTimer: (i) => timers.delete(i),
    async advance(ms) {
      now += ms;
      for (const [i, t] of [...timers].sort((a, b) => a[1].at - b[1].at)) if (t.at <= now) { timers.delete(i); t.f(); }
      await new Promise((r) => setTimeout(r, 0));
    },
    get pending() { return timers.size; },
  };
}
const row = (id, name, extra = {}) => ({ id, name, kind: 'nebula', select: [id], ...extra });

test('distances read the way a person says them', () => {
  assert.equal(fmtDistance(1.07 / 206264.806), '1.07 AU');
  assert.equal(fmtDistance(2.64), '8.6 ly');
  assert.equal(fmtDistance(390), '1,270 ly');
  assert.equal(fmtDistance(759010), '2.48 million ly');
  assert.equal(fmtDistance(4e8), '1.3 billion ly');
  assert.equal(fmtDistance(null), '');
  assert.equal(fmtDistance(0), '');
});

test('a row says what it is, how far, and the designation that matched', () => {
  assert.equal(resultSub({ kind: 'nebula', dist_pc: 390, name: 'Orion Nebula', matched: 'M 42' }), 'Nebula · 1,270 ly · M 42');
  assert.equal(resultSub({ kind: 'sun', name: 'Sun' }), 'Our star');
  assert.equal(resultSub({ kind: 'comet', name: '1P/Halley' }), 'Comet');
  assert.equal(kindLabel('cluster'), 'Star cluster');
  assert.equal(kindLabel('nonsense'), 'Object');
});

test('remote rows join the local ones without repeating an object', () => {
  const local = [row('a', 'Orion Nebula'), row('b', 'Orion')];
  const remote = [row('b', 'Orion', { source: 'catalogue+sesame' }), row('mp:1', '(1) Ceres', { source: 'ssodnet' })];
  assert.deepEqual(mergeResults(local, remote, 'orion').map((r) => r.id), ['b', 'a', 'mp:1']);
  // a Sesame hit that is the exact name typed leads; a partial one does not
  const s = row('sesame:NGC 104', '47 Tuc Cluster', { source: 'sesame', matched: '47 Tuc' });
  assert.equal(mergeResults(local, [s], '47 tuc')[0].id, 'sesame:NGC 104');
  assert.equal(mergeResults(local, [s], 'orion')[2].id, 'sesame:NGC 104');
  assert.equal(mergeResults(Array.from({ length: 12 }, (_, i) => row(`x${i}`, `X${i}`)), []).length, 10);
});

test('the local index answers after a short pause, the online lookup after a longer one', async () => {
  const c = clock(), asked = [];
  const sc = new SearchController({
    setTimer: c.setTimer, clearTimer: c.clearTimer,
    fetchLocal: async (q) => { asked.push(`L:${q}`); return { results: [row('a', `local ${q}`)] }; },
    fetchRemote: async (q) => { asked.push(`R:${q}`); return { results: [row('mp:1', 'remote', { source: 'ssodnet' })], errors: {} }; },
  });
  sc.setQuery('o'); sc.setQuery('or'); sc.setQuery('ori');
  assert.equal(sc.state.remote, 'waiting');
  await c.advance(120);
  assert.deepEqual(asked, ['L:ori']);            // the earlier keystrokes were cancelled before they asked
  assert.deepEqual(sc.state.rows.map((r) => r.id), ['a']);
  assert.ok(!sc.settled);
  await c.advance(330);
  assert.deepEqual(asked, ['L:ori', 'R:ori']);
  assert.equal(sc.state.remote, 'done');
  assert.deepEqual(sc.state.rows.map((r) => r.id), ['a', 'mp:1']);
  assert.ok(sc.settled);
});

test('short queries never go online, and clearing the box forgets everything', async () => {
  const c = clock(), asked = [];
  const sc = new SearchController({ setTimer: c.setTimer, clearTimer: c.clearTimer,
    fetchLocal: async (q) => { asked.push(`L:${q}`); return { results: [] }; },
    fetchRemote: async (q) => { asked.push(`R:${q}`); return { results: [] }; } });
  sc.setQuery('m4');
  await c.advance(1000);
  assert.deepEqual(asked, ['L:m4']);
  assert.equal(sc.state.remote, 'idle');
  sc.setQuery('');
  assert.deepEqual(sc.state.rows, []);
  assert.equal(c.pending, 0);
});

test('an answer for an older query is never shown', async () => {
  const c = clock(); let release;
  const slow = new Promise((r) => { release = r; });
  const sc = new SearchController({ setTimer: c.setTimer, clearTimer: c.clearTimer,
    fetchLocal: async (q) => (q === 'vega' ? slow : { results: [row('b', 'Vesta')] }),
    fetchRemote: async () => ({ results: [] }) });
  sc.setQuery('vega');
  await c.advance(120);                     // asked, still waiting
  sc.setQuery('vesta');
  await c.advance(120);
  release({ results: [row('a', 'Vega')] });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(sc.state.rows.map((r) => r.name), ['Vesta']);
});

test('a failing online lookup is said, and the local rows stay', async () => {
  const c = clock();
  const sc = new SearchController({ setTimer: c.setTimer, clearTimer: c.clearTimer,
    fetchLocal: async () => ({ results: [row('a', 'Crab Nebula')] }),
    fetchRemote: async () => ({ results: [], errors: { sesame: 'timed out', ssodnet: 'HTTP 503' } }) });
  sc.setQuery('crab');
  await c.advance(500);
  assert.equal(sc.state.remote, 'error');
  assert.match(sc.state.error, /SIMBAD and the minor-planet list did not answer/);
  assert.deepEqual(sc.state.rows.map((r) => r.id), ['a']);
  const sc2 = new SearchController({ setTimer: c.setTimer, clearTimer: c.clearTimer,
    fetchLocal: async () => ({ results: [] }), fetchRemote: async () => { throw new Error('offline'); } });
  sc2.setQuery('crab');
  await c.advance(500);
  assert.equal(sc2.state.remote, 'error');
});

test('the 3D page gets the ids to select, at most eight', () => {
  assert.deepEqual(selectParams({ select: ['gdr3:1', 'hip:2', '', null] }), ['gdr3:1', 'hip:2']);
  assert.deepEqual(selectParams({ select: Array.from({ length: 10 }, (_, i) => `x${i}`) }).length, 8);
  assert.deepEqual(selectParams({}), []);
  assert.deepEqual(selectParams(null), []);
});
