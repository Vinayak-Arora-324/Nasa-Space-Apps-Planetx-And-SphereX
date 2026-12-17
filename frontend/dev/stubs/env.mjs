// Node globals for driving rewind.js: fixed Date (2026-11-20T12:00Z), matchMedia, DOM/storage stubs, and local fetch.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { RecordingContext } from './recording-ctx.mjs';

export const FRONTEND = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const FIXED_MS = Date.UTC(2026, 10, 20, 12, 0, 0);
export const env = { reduce: true, canvases: [] };

export function installEnv() {
  const RealDate = (globalThis.__RealDate ||= Date);
  globalThis.Date = class extends RealDate {
    constructor(...a) { super(...(a.length ? a : [FIXED_MS])); }
    static now() { return FIXED_MS; }
  };
  const store = new Map();
  Object.assign(globalThis, {
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
    window: { innerWidth: 1280, innerHeight: 800, matchMedia: (q) => ({ matches: env.reduce && /reduce/.test(q), media: q }) },
    document: {
      createElement(tag) {
        if (tag !== 'canvas') return fakeEl();
        const c = { name: 'trail', width: 0, height: 0 }, ctx = new RecordingContext('trail');
        ctx.canvas = c; c.getContext = () => ctx; c.ctx = ctx; env.canvases.push(c); return c;
      },
      getElementById: () => fakeEl(),
    },
    fetch: async (url) => {
      try { const txt = await readFile(path.join(FRONTEND, String(url).replace(/^\.?\//, '').split(/[?#]/)[0]), 'utf8'); return { ok: true, status: 200, json: async () => JSON.parse(txt), text: async () => txt }; }
      catch { return { ok: false, status: 404, json: async () => { throw new Error('404'); }, text: async () => '' }; }
    },
    requestAnimationFrame: () => 0, cancelAnimationFrame: () => {},
  });
  Object.defineProperty(globalThis, 'navigator', { value: { language: 'en' }, configurable: true });
}

export function fakeEl() {
  const cl = new Set(), noop = () => {};
  return {
    textContent: '', hidden: false, tabIndex: -1, clientWidth: 1280, clientHeight: 800, style: {}, value: '', children: [],
    classList: { add: (...c) => c.forEach((x) => cl.add(x)), remove: (...c) => c.forEach((x) => cl.delete(x)), contains: (c) => cl.has(c), toggle: (c, on) => ((on === undefined ? !cl.has(c) : on) ? cl.add(c) : cl.delete(c), cl.has(c)) },
    addEventListener: noop, removeEventListener: noop, setAttribute: noop, append: noop, focus: noop, setPointerCapture: noop,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 800, right: 1280, bottom: 800 }),
  };
}
