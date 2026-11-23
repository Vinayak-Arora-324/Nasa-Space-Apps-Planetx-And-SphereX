// Shared by frontend/dev/make_showcase_tiles.mjs and hips-tiles.test.mjs: the showcase list of backend/scripts/prewarm.py HIPS_SHOWCASE.
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { imageTiles } from '../../../js/blink/hips-tiles.js';
export const SHOWCASE = { M42: 'ongc:NGC1976', M31: 'ongc:NGC0224', M51: 'ongc:NGC5194', Crab: 'ongc:NGC1952', LMC: 'ongc:ESO056-115', SMC: 'ongc:NGC0292', M33: 'ongc:NGC0598', M8: 'ongc:NGC6523', 'Centaurus A': 'ongc:NGC5128', 'NGC 253': 'ongc:NGC0253' };
export function showcaseTiles() {
  const root = fileURLToPath(new URL('../../../data/objects/', import.meta.url)), recs = {};
  for (const kind of ['nebulae', 'galaxies']) for (const f of readdirSync(root + kind + '/tiles').filter((x) => x.endsWith('.json')).sort()) {
    for (const o of JSON.parse(readFileSync(root + kind + '/tiles/' + f, 'utf8')).objects || []) recs[o.id] = o;
  }
  const out = [];
  for (const [label, id] of Object.entries(SHOWCASE)) for (const [device, T] of [['desktop', 512], ['phone', 256]]) {
    const r = imageTiles(recs[id], { T });
    out.push({ label, id, device, order: r.k, tiles: r.tiles });
  }
  return out;
}
