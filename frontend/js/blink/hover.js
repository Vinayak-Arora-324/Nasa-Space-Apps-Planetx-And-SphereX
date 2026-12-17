// Hover card contents for the patch view.
import { el, dirName } from './util.js';

export const fluxMJy = (flux, scale) => flux * 1e9 * (scale / 206264.806) ** 2;
const fmtFlux = (m) => { const a = Math.abs(m); return a >= 1000 ? `${(m / 1000).toFixed(2)} Jy` : a >= 1 ? `${m.toFixed(2)} mJy` : a >= 0.001 ? `${(m * 1000).toFixed(1)} µJy` : `${m.toExponential(1)} mJy`; };
const fmtDist = (plx) => { const pc = 1000 / plx, f = (v) => (v >= 100 ? Math.round(v).toLocaleString('en-US') : v.toFixed(1)); return `about ${f(pc * 3.26156)} light-years (${f(pc)} pc)`; };
const row = (label, value) => el('div', { class: 'hc-row' }, `${label} `, el('b', { text: value }));
export const sourceType = (s) => (s.mover ? 'Moving object' : s.saturated ? 'Very bright star' : s.kind === 'extended' ? 'Extended source (galaxy or nebula)' : !s.cat ? 'Unmatched source' : 'Star');
export const sourceName = (s) => (s.cat?.id || (s.saturated ? 'Bright source' : s.kind === 'extended' ? 'Extended source' : 'Source with no catalogue match'));

function describeSource(s, scale) {
  const kids = [el('div', { class: 'hc-type', text: sourceType(s) }), el('div', { class: 'hc-name', text: sourceName(s) })];
  if (s.cat?.catalog) kids.push(row('Catalogue', String(s.cat.catalog).replace(/^gaia$/i, 'Gaia DR3').replace(/^catwise$/i, 'CatWISE')));
  if (isFinite(s.flux)) {
    const er = isFinite(s.flux_err) ? fluxMJy(s.flux_err, scale) : null;
    kids.push(row('Brightness', `${fmtFlux(fluxMJy(s.flux, scale))}${er !== null ? ` ± ${fmtFlux(er)}` : ''}${isFinite(s.snr) ? ` · S/N ${s.snr < 10 ? s.snr.toFixed(1) : Math.round(s.snr)}` : ''}`));
  }
  if (s.cat && isFinite(s.cat.mag)) kids.push(row('Catalogue magnitude', s.cat.mag.toFixed(1)));
  if (s.cat?.parallax_mas > 0) kids.push(row('Distance', fmtDist(s.cat.parallax_mas)));
  if (s.saturated) kids.push(el('div', { class: 'hc-row', text: 'Very bright — brightness is a lower limit.' }));
  return kids;
}
function describeMover(m) {
  const kids = [el('div', { class: 'hc-type', text: m.kind === 'known' ? 'Known asteroid' : m.kind === 'candidate' ? 'Unknown mover candidate' : 'Mover candidate' }), el('div', { class: 'hc-name', text: m.label })];
  if (isFinite(m.rate)) kids.push(row('Motion', `${m.rate.toFixed(2)}″ per hour${isFinite(m.pa) ? ` toward ${dirName(m.pa)} (PA ${Math.round(m.pa)}°)` : ''}`));
  if (m.vmag) kids.push(row('Predicted magnitude', m.vmag.toFixed(1)));
  if (isFinite(m.confidence)) kids.push(row('Confidence', `${Math.round(m.confidence * 100)}%`));
  return kids;
}
export function buildCard(srcs, movers, scale) {
  const box = el('div');
  if (movers.length) box.append(...describeMover(movers[0])); else if (srcs.length) box.append(...describeSource(srcs[0], scale));
  const names = [...(movers.length > 1 ? movers.slice(1).map((m) => `${m.label} (moving object)`) : []), ...(movers.length ? srcs : srcs.slice(1)).map((s) => (sourceName(s) === sourceType(s) ? sourceType(s) : `${sourceName(s)} · ${sourceType(s).toLowerCase()}`))];
  if (names.length) box.append(el('div', { class: 'hc-blend' }, el('div', { text: `Blend: ${names.length + 1} sources here` }), ...names.slice(0, 5).map((n) => el('div', { text: `· ${n}` }))));
  return box;
}
