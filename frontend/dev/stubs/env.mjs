// Node globals for driving rewind.js: a fixed Date (2026-11-20T12:00:00Z), matchMedia (reduce motion), minimal
// document / window / localStorage, and a fetch that reads files under frontend/data/ (relative URLs such as
// 'data/rewind-stars.json'; a missing file gives { ok: false, status: 404 }).
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { RecordingContext } from './recording-ctx.mjs';

export const FRONTEND = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const FIXED_MS = Date.UTC(2026, 10, 20, 12, 0, 0);

export const env = { reduce: true, canvases: [] };

export function installEnv() {
  const RealDate = globalThis.__RealDate || Date;
  globalThis.__RealDate = RealDate;
  class FixedDate extends RealDate {
    constructor(...a) { if (a.length) super(...a); else super(FIXED_MS); }
    static now() { return FIXED_MS; }
  }
  globalThis.Date = FixedDate;
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  globalThis.window = { innerWidth: 1280, innerHeight: 800, matchMedia: (q) => ({ matches: env.reduce && /reduce/.test(q), media: q }) };
  Object.defineProperty(globalThis, 'navigator', { value: { language: 'en' }, configurable: true });
  globalThis.document = {
    createElement(tag) {
      if (tag === 'canvas') {
        const c = { name: 'trail', width: 0, height: 0 };
        const ctx = new RecordingContext('trail'); ctx.canvas = c; c.getContext = () => ctx; c.ctx = ctx; env.canvases.push(c);
        return c;
      }
      return fakeEl();
    },
    getElementById: () => fakeEl(),
  };
  globalThis.fetch = async (url) => {
    const rel = String(url).replace(/^\.?\//, '').split(/[?#]/)[0];
    try {
      const txt = await readFile(path.join(FRONTEND, rel), 'utf8');
      return { ok: true, status: 200, json: async () => JSON.parse(txt), text: async () => txt };
    } catch (_) { return { ok: false, status: 404, json: async () => { throw new Error('404'); }, text: async () => '' }; }
  };
  globalThis.requestAnimationFrame = () => 0; globalThis.cancelAnimationFrame = () => {};
}

export function fakeEl() {
  const cl = new Set();
  return {
    textContent: '', hidden: false, tabIndex: -1, clientWidth: 1280, clientHeight: 800, style: {}, value: '', children: [],
    classList: { add: (...c) => c.forEach((x) => cl.add(x)), remove: (...c) => c.forEach((x) => cl.delete(x)), contains: (c) => cl.has(c), toggle: (c, on) => { if (on === undefined ? !cl.has(c) : on) cl.add(c); else cl.delete(c); return cl.has(c); } },
    addEventListener() {}, removeEventListener() {}, setAttribute() {}, append() {}, focus() {}, setPointerCapture() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 800, right: 1280, bottom: 800 }),
  };
}
