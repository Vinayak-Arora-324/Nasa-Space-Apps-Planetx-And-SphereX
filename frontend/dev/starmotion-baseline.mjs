// Records the star-motion baseline: today's skytime.makeStar/starAt for every rewind star at the 8 parity epochs.
// Usage: node frontend/dev/starmotion-baseline.mjs <out.json.gz> [module]   (module defaults to ../js/blink/starmotion.js; the baseline itself was recorded from skytime.js at e4b6943)
// Epochs are the integer years -14999, -9999, -2999, 1, 1900, 2026, 2100, 15000 plus 0.88 (20 November, ~22:00).
// Stars: rewind-stars.json then extraStars of rewind-sky.json, deduplicated by HIP as rewind.js _ingest does.
// Values are integers: v * 1e14, dmag * 1e13, pos * 1e11 (pc), vel * 1e17 (pc/yr), epoch kept as is.
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const EPOCHS = [-14999, -9999, -2999, 1, 1900, 2026, 2100, 15000].map((y) => y + 0.88);
export const SCALE = { v: 1e14, dmag: 1e13, pos: 1e11, vel: 1e17 };

export function loadRows() {
  const d = JSON.parse(fs.readFileSync(path.join(here, '../data/rewind-stars.json'), 'utf8'));
  const sky = JSON.parse(fs.readFileSync(path.join(here, '../data/rewind-sky.json'), 'utf8'));
  const seen = new Set(), rows = [];
  for (const [rs, ep] of [[d.stars, d.epoch], [sky.extraStars, sky.starEpoch]]) {
    for (const r of rs) { if (seen.has(r[0])) continue; seen.add(r[0]); rows.push({ row: r, epoch: ep }); }
  }
  return rows;
}
const R = (x, s) => Math.round(x * s);

export async function record(out, modPath = path.join(here, '../js/blink/starmotion.js')) {
  const M = await import(pathToFileURL(modPath).href);
  const stars = loadRows().map(({ row: [hip, ra, dec, pmra, pmdec, plx, rv], epoch }) => {
    const st = M.makeStar(ra, dec, pmra, pmdec, plx, rv, epoch);
    const at = EPOCHS.map((e) => M.starAt(st, e));
    return {
      hip, args: [ra, dec, pmra, pmdec, plx, rv, epoch], r: st.r,
      pos: st.pos.map((x) => R(x, SCALE.pos)), vel: st.vel.map((x) => R(x, SCALE.vel)),
      v: at.map((a) => a.v.map((x) => R(x, SCALE.v))), dmag: at.map((a) => R(a.dmag, SCALE.dmag)),
    };
  });
  const doc = { note: 'skytime.makeStar/starAt at e4b6943', epochs: EPOCHS, scale: SCALE, stars };
  fs.writeFileSync(out, zlib.gzipSync(JSON.stringify(doc), { level: 9 }));
  return stars.length;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(await record(process.argv[2]), 'stars');
