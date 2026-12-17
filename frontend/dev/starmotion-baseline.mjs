// Records star-motion baseline for every rewind star at the 8 parity epochs.
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const EPOCHS = [-14999, -9999, -2999, 1, 1900, 2026, 2100, 15000].map((y) => y + 0.88);
export const SCALE = { v: 1e14, dmag: 1e13, pos: 1e11, vel: 1e17 };
const R = (x, s) => Math.round(x * s);

export function loadRows() {
  const rd = (f) => JSON.parse(fs.readFileSync(path.join(here, '../data', f), 'utf8'));
  const d = rd('rewind-stars.json'), sky = rd('rewind-sky.json'), seen = new Set(), rows = [];
  for (const [rs, epoch] of [[d.stars, d.epoch], [sky.extraStars, sky.starEpoch]])
    for (const row of rs) if (!seen.has(row[0])) { seen.add(row[0]); rows.push({ row, epoch }); }
  return rows;
}
export async function record(out, modPath = path.join(here, '../js/blink/starmotion.js')) {
  const M = await import(pathToFileURL(modPath).href);
  const stars = loadRows().map(({ row: [hip, ra, dec, pmra, pmdec, plx, rv], epoch }) => {
    const st = M.makeStar(ra, dec, pmra, pmdec, plx, rv, epoch), at = EPOCHS.map((e) => M.starAt(st, e));
    return { hip, args: [ra, dec, pmra, pmdec, plx, rv, epoch], r: st.r, pos: st.pos.map((x) => R(x, SCALE.pos)), vel: st.vel.map((x) => R(x, SCALE.vel)), v: at.map((a) => a.v.map((x) => R(x, SCALE.v))), dmag: at.map((a) => R(a.dmag, SCALE.dmag)) };
  });
  fs.writeFileSync(out, zlib.gzipSync(JSON.stringify({ note: 'skytime.makeStar/starAt at e4b6943', epochs: EPOCHS, scale: SCALE, stars }), { level: 9 }));
  return stars.length;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(await record(process.argv[2]), 'stars');
