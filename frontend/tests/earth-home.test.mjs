// Tests for the Earth-first home screen ("Standing on Earth, Tonight") in rewind.js, rewind-card.js and index.html.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { installEnv, env, fakeEl } from '../dev/stubs/env.mjs';
import { RecordingContext } from '../dev/stubs/recording-ctx.mjs';
import { SphereStub } from '../dev/stubs/sphere-stub.mjs';
import { renderCard } from '../js/blink/rewind-card.js';

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeDoc() {
  const mk = (tag) => {
    const node = {
      tagName: tag.toUpperCase(), attributes: {}, children: [], childNodes: [], textContent: '',
      listeners: {}, scrollTop: 0,
      setAttribute(k, v) { this.attributes[k] = String(v); },
      addEventListener(k, fn) { (this.listeners[k] ||= []).push(fn); },
      append(...kids) { for (const c of kids) { this.children.push(c); this.childNodes.push(c); } },
      removeChild(c) { this.children = this.children.filter((x) => x !== c); this.childNodes = this.childNodes.filter((x) => x !== c); },
      get firstChild() { return this.childNodes[0] || null; },
    };
    return node;
  };
  return { createElement: mk, createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }) };
}

test('defaultEarthWhen picks right now at dark night and tonight 22:00 during daytime', async () => {
  installEnv();
  const mod = await import('../js/blink/rewind.js');
  const delhi = mod.PLACES.find((p) => p.id === 'delhi');
  // Midday in Delhi (~12:00 local solar time = 06:51 UTC)
  const midday = mod.defaultEarthWhen(delhi, new Date('2026-12-18T06:51:00Z'));
  assert.equal(midday.liveNow, false);
  assert.equal(midday.hour, 22);
  assert.equal(midday.minute, 0);
  // Late evening in Delhi (~21:09 local solar time = 16:00 UTC)
  const night = mod.defaultEarthWhen(delhi, new Date('2026-12-18T16:00:00Z'));
  assert.equal(night.liveNow, true);
  assert.equal(night.hour, 21);
});

test('enterHome(instant: true) lands on Earth immediately without precession or era HUD, and leave() lifts off cleanly', async () => {
  installEnv();
  env.reduce = false;
  const mod = await import('../js/blink/rewind.js');
  const sphere = new SphereStub(1280, 800);
  const hud = Object.fromEntries(['box', 'year', 'sub', 'legend', 'sky', 'live'].map((k) => [k, fakeEl()]));
  const rw = new mod.Rewind({ sphere, input: fakeEl(), hud, onChange() {} });
  const ctx = new RecordingContext('overlay');
  const delhi = mod.PLACES.find((p) => p.id === 'delhi');
  const when = { year: 2026, month: 12, day: 18, hour: 22, minute: 0, liveNow: false };

  await rw.enterHome(delhi, when, { instant: true });
  assert.equal(rw.active, true);
  assert.equal(rw.landed, true);
  assert.equal(rw.isHome, true);
  assert.equal(rw.groundA, 1);
  assert.equal(rw.overlayA, 1);
  assert.equal(hud.box.hidden, true);

  rw.frame(1 / 60, ctx, 1280, 800, 1);
  const ops = ctx.take();
  const labels = ops.filter((o) => o.k === 'text').map((o) => o.text);
  assert.ok(!labels.some((t) => /celestial pole/i.test(t)), 'home sky omits precession pole crosshair label');
  assert.ok(labels.some((t) => /^(N|NE|E|SE|S|SW|W|NW)$/.test(t)), 'home sky draws horizon cardinal labels');

  // Smooth lift-off to Whole sky
  rw.leave();
  assert.equal(rw.mode, 'leave');
  for (let i = 0; i < 120 && rw.active; i++) rw.frame(1 / 60, ctx, 1280, 800, 1);
  assert.equal(rw.active, false);
  assert.equal(rw.isHome, false);
});

test('enterHome(instant: false) glides gently from Whole sky to Earth without spinning', async () => {
  installEnv();
  env.reduce = false;
  const mod = await import('../js/blink/rewind.js');
  const sphere = new SphereStub(1280, 800);
  const hud = Object.fromEntries(['box', 'year', 'sub', 'legend', 'sky', 'live'].map((k) => [k, fakeEl()]));
  const rw = new mod.Rewind({ sphere, input: fakeEl(), hud, onChange() {} });
  const ctx = new RecordingContext('overlay');
  const giza = mod.PLACES.find((p) => p.id === 'giza');

  await rw.enterHome(giza, { year: 2026, month: 12, day: 18, hour: 22, minute: 0 }, { instant: false });
  assert.equal(rw.mode, 'enter');
  assert.equal(rw.skipSpin, true);
  let sawSpin = false;
  for (let i = 0; i < 150 && rw.mode !== 'landed'; i++) {
    rw.frame(1 / 60, ctx, 1280, 800, 1);
    if (rw.mode === 'spin') sawSpin = true;
  }
  assert.equal(sawSpin, false, 'gentle landing skips multi-turn cosmic spin');
  assert.equal(rw.mode, 'landed');
  assert.equal(rw.isHome, true);
});

test('renderCard adds Fly in 3D button only when onFly3D is supplied', () => {
  const doc = makeDoc();
  const host = doc.createElement('aside'); host.ownerDocument = doc;
  const model = { title: 'Orion Nebula', subtitle: ['Nebula'], evidence: null, rows: [['Seen from', 'Delhi', 'inferred', null]], notes: [] };

  renderCard(host, model, { onClose() {} });
  assert.ok(!host.children.some((c) => c.className === 'rwc-actions'));

  let flew = false;
  renderCard(host, model, { onClose() {}, onFly3D: () => { flew = true; } });
  const actions = host.children.find((c) => c.className === 'rwc-actions');
  assert.ok(actions, 'renders action bar when onFly3D is passed');
  assert.equal(actions.children[0].textContent, 'Fly to Orion Nebula in 3D →');
  actions.children[0].listeners.click[0]();
  assert.equal(flew, true);
});

test('every DOM id referenced in index.html controls exists', () => {
  const html = readFileSync(path.join(rootDir, 'index.html'), 'utf8');
  for (const id of [
    'earth-vantage', 'earth-place-btn', 'earth-place-label', 'earth-time-label', 'earth-sky-label',
    'btn-from-earth', 'btn-whole-sky', 'q-form', 'q', 'q-list', 'rw-open', 'rw-today',
    'btn-zoom-in', 'btn-zoom-out', 'btn-open-centre', 'btn-find', 'panel-rewind', 'panel-find',
  ]) {
    assert.ok(html.includes(`id="${id}"`), `index.html contains id="${id}"`);
  }
});
