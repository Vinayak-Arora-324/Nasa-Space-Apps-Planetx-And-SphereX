// Cards and credits of "Turn back the sky". Pure model builders + DOM renderers (textContent only).
import { TIER_INFO, TIERS } from './scene3d-physics.js';
import { kindSpec, rewindCardRows, dataRow, ephemerisRows, fmtNum, creditsFor, XHIP_RECORD } from './scene3d-registry.js';
import { D2R, R2D, el } from './util.js';

const DIRS = { N: 'north', NE: 'north-east', E: 'east', SE: 'south-east', S: 'south', SW: 'south-west', W: 'west', NW: 'north-west' };
const EPHEM_TIER_SRC = 'computed here from the body’s position, this place and Earth’s rotation';
export const dirWord = (d) => DIRS[d] || String(d || '').toLowerCase();
const tierOf = (t) => (TIER_INFO[t] ? t : 'illustrative'), num1 = (x) => (Math.round(x * 10) / 10).toFixed(1);
export function evidenceOf(word) {
  if (typeof word !== 'string' || !word) return null;
  const tier = word === 'measured' ? 'measured' : word === 'derived' ? 'inferred' : word === 'illustrative' ? 'illustrative' : 'catalogue';
  return { word, tier, glyph: TIER_INFO[tier].glyph };
}
export function offsetText(a, b) {
  const dec1 = a.dec * D2R, dec2 = b.dec * D2R, dra = (((b.ra - a.ra) % 360) + 540) % 360 - 180, dx = dra * Math.cos((dec1 + dec2) / 2), dy = b.dec - a.dec;
  const sep = Math.acos(Math.min(1, Math.max(-1, Math.sin(dec1) * Math.sin(dec2) + Math.cos(dec1) * Math.cos(dec2) * Math.cos(dra * D2R)))) * R2D * 60;
  const ew = dx >= 0 ? 'east' : 'west', ns = dy >= 0 ? 'north' : 'south';
  return `${num1(sep)}′ ${Math.abs(dx) >= 2 * Math.abs(dy) ? ew : Math.abs(dy) >= 2 * Math.abs(dx) ? ns : `${ns}-${ew}`}`;
}
const posText = (p) => `${p.ra.toFixed(4)}°, ${p.dec < 0 ? '−' : '+'}${Math.abs(p.dec).toFixed(4)}°${Number.isFinite(p.epoch) ? ` (epoch ${p.epoch.toFixed(1)})` : ''}`;

export function dsoCardModel(o, { where, anchorName = null } = {}) {
  const rec = o.rec, label = o.name, notes = [], subtitle = [];
  const rows = [['Seen from', `${where.place} at ${Math.round(where.alt)}° in the ${dirWord(where.dir)}`, 'inferred', 'computed here for this place and date from the position below and Earth’s rotation (Vondrák 2011 precession)']];
  if (!rec) {
    const d = o.entry.direction || {}; subtitle.push('Globular cluster', 'catalogue position, no record');
    rows.push(['Position', posText({ ra: o.ra, dec: o.dec }), tierOf(d.tier || 'catalogue'), d.src || null]);
    if (o.entry.note) notes.push(o.entry.note);
    return { title: label, subtitle, evidence: null, rows, notes };
  }
  const spec = kindSpec(rec.kind), card = spec ? rewindCardRows(spec.card(rec, { evidence: false, fmtNum, fromYou: null })) : { rows: [] };
  if (rec.name && rec.name !== label) subtitle.push(rec.name);
  const des = (rec.designations || []).find((x) => x !== rec.name && x !== label); if (des) subtitle.push(des);
  if (card.subtitle) subtitle.push(card.subtitle);
  rows.push(['Position', posText(rec.position), 'catalogue', rec.provenance?.catalogue || rec.provenance?.dataset || null]);
  if (o.anchor) rows.push(['Drift', `Drawn moved with its member star ${anchorName || `HIP ${o.entry.anchor_hip}`} (HIP ${o.entry.anchor_hip}, XHIP space motion)`, 'inferred', 'one member star’s space motion stands for the cluster’s; the record itself has no motion']);
  if (o.rec2) rows.push(['Companion', `With ${o.rec2.name}, ${offsetText(rec.position, o.rec2.position)}`, 'catalogue', o.rec2.provenance?.catalogue || o.rec2.provenance?.dataset || null]);
  for (const r of card.rows || []) if (!(typeof r[1] === 'string' && /^loading/i.test(r[1]))) rows.push(r);
  const data = dataRow(rec); if (data && !rows.some((r) => r[0] === 'Data')) rows.push(data);
  if (card.notes) notes.push(...card.notes);
  return { title: label, subtitle, evidence: evidenceOf(rec.evidence), rows, notes };
}

export function bodyCardModel({ kind, name, b, jdTt, validity, where, caveat = '', moonDiameterDeg = null }) {
  const eph = ephemerisRows({ body: name, jd: jdTt, validity, convention: 'apparent', moonDiameterDeg }), notes = [...eph.notes];
  const rows = [...eph.rows, ['Altitude', `${num1(b.alt)}°${b.alt < 0 ? ' (below the horizon)' : ''}`, 'inferred', EPHEM_TIER_SRC], ['Azimuth', `${num1(b.az)}° (${dirWord(where.dir)})`, 'inferred', EPHEM_TIER_SRC], ['Seen from', where.place, 'inferred', EPHEM_TIER_SRC]];
  if (kind === 'planet' && Number.isFinite(b.mag)) rows.push(['Magnitude', num1(b.mag), 'catalogue', 'Astronomical Almanac 1984 formulas (Meeus 1998, ch. 41); Saturn’s rings are ignored (up to 0.5 mag)']);
  if (kind === 'moon') {
    const pct = Math.round(b.k * 100);
    rows.push(['Phase', pct < 2 ? 'new' : `${pct}% lit, ${b.waxing ? 'waxing' : 'waning'}`, 'catalogue', 'ephem.js: Sun–Moon–observer angle']);
    if (b.sig > 1) notes.push(caveat || `The Moon could be about ${b.sig < 10 ? b.sig.toFixed(0) : Math.round(b.sig)}° either side of where it is drawn: how fast Earth spun that long ago is not known precisely (ΔT).`);
  }
  if (kind === 'sun' && b.eclipse) rows.push(['Eclipse', `${b.eclipse}, if the Moon is where it is drawn`, 'inferred', EPHEM_TIER_SRC]);
  return { title: name, subtitle: [kind === 'sun' ? 'Star' : kind === 'moon' ? 'Moon' : 'Planet'], evidence: null, rows, notes };
}

export function renderCard(host, model, { onClose, onFly3D } = {}) {
  const doc = host.ownerDocument, mk = (tag, props = {}, ...kids) => el(tag, { _doc: doc, ...props }, ...kids);
  while (host.firstChild) host.removeChild(host.firstChild);
  host.append(mk('div', { class: 'rwc-head' }, mk('h3', { class: 'rwc-title', text: model.title }), mk('button', { type: 'button', class: 'rwc-close', 'aria-label': 'Close the card', text: '×', ...(onClose ? { onclick: onClose } : {}) })));
  const sub = mk('div', { class: 'rwc-sub', text: (model.subtitle || []).join(' · ') });
  if (model.evidence) { if (sub.textContent) sub.append(doc.createTextNode(' · ')); sub.append(mk('span', { class: `tier tier-${model.evidence.tier}`, text: model.evidence.glyph }), doc.createTextNode(` ${model.evidence.word}`)); }
  if (sub.childNodes.length) host.append(sub);
  const dl = mk('dl', { class: 'rwc-rows' }), used = new Set();
  for (const [label, text, tier, src] of model.rows) {
    const t = tierOf(tier); used.add(t);
    dl.append(mk('dt', { text: label }), mk('dd', {}, mk('span', { class: `tier tier-${t}`, text: TIER_INFO[t].glyph, title: TIER_INFO[t].label + (src ? ` · ${src}` : '') }), mk('span', { class: 'num', text: ` ${text}` })));
  }
  host.append(dl);
  if (used.size) {
    const leg = mk('div', { class: 'rwc-legend' });
    TIERS.filter((t) => used.has(t)).forEach((t, i) => { if (i) leg.append(doc.createTextNode('  ')); leg.append(mk('span', { class: `tier tier-${t}`, text: TIER_INFO[t].glyph }), doc.createTextNode(` ${TIER_INFO[t].label}`)); });
    host.append(leg);
  }
  for (const n of model.notes || []) host.append(mk('p', { class: 'rwc-note', text: n }));
  if (onFly3D) host.append(mk('div', { class: 'rwc-actions' }, mk('button', { type: 'button', class: 'btn accent rwc-fly', text: `Fly to ${model.title} in 3D →`, onclick: onFly3D })));
  host.scrollTop = 0; return host;
}

export const rewindCreditItems = ({ records, noRecord }, manifests) =>
  creditsFor([...records, XHIP_RECORD], { manifests, gaiaFromData: true, shared: noRecord && !records.some((r) => r.provenance?.dataset === 'galaxies' || r.provenance?.dataset === 'nebulae') ? ['openngc'] : [] });
export function renderCredits(box, items) {
  const doc = box.ownerDocument, link = (href, text) => el('a', { _doc: doc, href, target: '_blank', rel: 'noopener noreferrer', text });
  while (box.firstChild) box.removeChild(box.firstChild);
  items.forEach((it, i) => {
    if (i) box.append(' | ');
    if (it.href && /^https?:\/\//i.test(it.href)) return box.append(link(it.href, it.text));
    if (!it.licenceName || !it.licence || !/^https?:\/\//i.test(it.licence)) return box.append(it.text);
    box.append(it.text.endsWith(it.licenceName) ? it.text.slice(0, -it.licenceName.length) : `${it.credit} · `, link(it.licence, it.licenceName));
  });
  box.hidden = !items.length; return !!items.length;
}
