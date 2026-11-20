// Cards and credits of "Turn back the sky" (docs/object-framework.md sections 21.5.4, 21.5.5, 21.18 item 4).
//
// The rows are the registry's, so a deep-sky object shows the values, tiers and Data row of its 3D card (kindSpec(kind).card, rewindCardRows, dataRow)
// and a body shows ephemerisRows (the 3D planet card's ephemeris, accuracy and convention rows). Only the markup is local: the 3D page's card CSS is
// not loaded on the 2D page. Text goes in with textContent, never innerHTML.
//
// EXPORTS (the model builders are pure; renderCard and renderCredits touch the DOM they are given)
//   dsoCardModel(o, { where, anchorName }) -> model       o: a drawn object of rewind-sky.js buildDso; where: { place, alt, dir } (dir: 'NE' ...); anchorName: the member star's name or null
//   bodyCardModel({ kind: 'sun' | 'moon' | 'planet', name, b, jdTt, validity, where: { place, alt, az, dir }, caveat, moonDiameterDeg }) -> model
//   model = { title, subtitle: string[], evidence: { word, tier, glyph } | null, rows: [[label, text, tier, src]], notes: string[] }
//   rewindCreditItems({ records, noRecord }, manifests) -> credit items (creditsText(items) is the footer's text)
//   renderCard(host, model, { onClose }) / renderCredits(box, items) -> shown
//   dirWord('NE') -> 'north-east'; offsetText(a, b) -> "25.1′ east"; evidenceOf(word) -> { word, tier, glyph }
import { TIER_INFO, TIERS } from './scene3d-physics.js';
import { kindSpec, rewindCardRows, dataRow, ephemerisRows, fmtNum, creditsFor, XHIP_RECORD, NEBULA_CREDIT } from './scene3d-registry.js';

const D2R = Math.PI / 180;
const DIRS = { N: 'north', NE: 'north-east', E: 'east', SE: 'south-east', S: 'south', SW: 'south-west', W: 'west', NW: 'north-west' };
export const dirWord = (d) => DIRS[d] || String(d || '').toLowerCase();
const tierOf = (t) => (TIER_INFO[t] ? t : 'illustrative');
const num1 = (x) => (Math.round(x * 10) / 10).toFixed(1);

/** The record's evidence as a word with its glyph: measured (●), derived (shown as the inferred ○), illustrative (◌). */
export function evidenceOf(word) {
  const w = typeof word === 'string' && word ? word : null;
  if (!w) return null;
  const tier = w === 'measured' ? 'measured' : w === 'derived' ? 'inferred' : w === 'illustrative' ? 'illustrative' : 'catalogue';
  return { word: w, tier, glyph: TIER_INFO[tier].glyph };
}

/** Angular offset of b from a on the sky, "25.1′ east": arcminutes, and the compass side the tangent-plane offset points to. */
export function offsetText(a, b) {
  const dec1 = a.dec * D2R, dec2 = b.dec * D2R, dra = (((b.ra - a.ra) % 360) + 540) % 360 - 180;
  const dx = dra * Math.cos((dec1 + dec2) / 2), dy = b.dec - a.dec;
  const cos = Math.sin(dec1) * Math.sin(dec2) + Math.cos(dec1) * Math.cos(dec2) * Math.cos(dra * D2R);
  const sep = Math.acos(Math.min(1, Math.max(-1, cos))) / D2R * 60;
  const ew = dx >= 0 ? 'east' : 'west', ns = dy >= 0 ? 'north' : 'south';
  const side = Math.abs(dx) >= 2 * Math.abs(dy) ? ew : Math.abs(dy) >= 2 * Math.abs(dx) ? ns : `${ns}-${ew}`;
  return `${num1(sep)}′ ${side}`;
}
const posText = (p) => `${p.ra.toFixed(4)}°, ${p.dec < 0 ? '−' : '+'}${Math.abs(p.dec).toFixed(4)}°${Number.isFinite(p.epoch) ? ` (epoch ${p.epoch.toFixed(1)})` : ''}`;
const seenFrom = (where) => ['Seen from', `${where.place} at ${Math.round(where.alt)}° in the ${dirWord(where.dir)}`, 'inferred', 'computed here for this place and date from the position below and Earth’s rotation (Vondrák 2011 precession)'];

/**
 * The card of a deep-sky object (section 21.5.4): the title is the rewind's label, the subtitle the record's name when it differs, its designation and kind or
 * type, then the evidence word; the first row says where it is seen. A record's rows are its 3D card's, without From you and Look, with the Data row.
 */
export function dsoCardModel(o, { where, anchorName = null } = {}) {
  const rec = o.rec, label = o.name, rows = [], notes = [], subtitle = [];
  rows.push(seenFrom(where));
  if (!rec) {   // 47 Tucanae: no record in any dataset, an OpenNGC position
    const d = o.entry.direction || {};
    subtitle.push('Globular cluster', 'catalogue position, no record');
    rows.push(['Position', posText({ ra: o.ra, dec: o.dec }), tierOf(d.tier || 'catalogue'), d.src || null]);
    if (o.entry.note) notes.push(o.entry.note);
    return { title: label, subtitle, evidence: null, rows, notes };
  }
  const spec = kindSpec(rec.kind), card = spec ? rewindCardRows(spec.card(rec, { evidence: false, fmtNum, fromYou: null })) : { rows: [], notes: null, subtitle: null };
  if (rec.name && rec.name !== label) subtitle.push(rec.name);
  const des = (rec.designations || []).find((x) => x !== rec.name && x !== label);
  if (des) subtitle.push(des);
  if (card.subtitle) subtitle.push(card.subtitle);
  const pv = rec.provenance || {};
  rows.push(['Position', posText(rec.position), 'catalogue', pv.catalogue || pv.dataset || null]);
  if (o.anchor) rows.push(['Drift', `Drawn moved with its member star ${anchorName || `HIP ${o.entry.anchor_hip}`} (HIP ${o.entry.anchor_hip}, XHIP space motion)`, 'inferred', 'one member star’s space motion stands for the cluster’s; the record itself has no motion']);
  if (o.rec2) rows.push(['Companion', `With ${o.rec2.name}, ${offsetText(rec.position, o.rec2.position)}`, 'catalogue', (o.rec2.provenance && (o.rec2.provenance.catalogue || o.rec2.provenance.dataset)) || null]);
  // the registry's rows; "Members (HR24)" without a member file is only 'loading…' here, so it is left out
  for (const r of card.rows || []) if (!(typeof r[1] === 'string' && /^loading/i.test(r[1]))) rows.push(r);
  const data = dataRow(rec);
  if (data && !rows.some((r) => r[0] === 'Data')) rows.push(data);
  for (const n of card.notes || []) notes.push(n);
  return { title: label, subtitle, evidence: evidenceOf(rec.evidence), rows, notes };
}

const EPHEM_TIER_SRC = 'computed here from the body’s position, this place and Earth’s rotation';
/**
 * The card of the Sun, the Moon or a planet (sections 21.5.4, 21.7.4): ephemerisRows (the valid-range row when extrapolated, the ephemeris, the DE441
 * envelope for the date, the convention), then altitude and azimuth, the magnitude (planets), the Moon's phase, and the Delta T note when it is large.
 * b: one body of rewind.js _bodies (sun / moon / a planet); validity: ephem.js ephemValidity(jdTt, body); caveat: skyLines(...).caveat.
 */
export function bodyCardModel({ kind, name, b, jdTt, validity, where, caveat = '', moonDiameterDeg = null }) {
  const eph = ephemerisRows({ body: name, jd: jdTt, validity, convention: 'apparent', moonDiameterDeg });
  const rows = [...eph.rows], notes = [...eph.notes];
  rows.push(['Altitude', `${num1(b.alt)}°${b.alt < 0 ? ' (below the horizon)' : ''}`, 'inferred', EPHEM_TIER_SRC]);
  rows.push(['Azimuth', `${num1(b.az)}° (${dirWord(where.dir)})`, 'inferred', EPHEM_TIER_SRC]);
  rows.push(['Seen from', where.place, 'inferred', EPHEM_TIER_SRC]);
  if (kind === 'planet' && Number.isFinite(b.mag)) rows.push(['Magnitude', `${num1(b.mag)}`, 'catalogue', 'Astronomical Almanac 1984 formulas (Meeus 1998, ch. 41); Saturn’s rings are ignored (up to 0.5 mag)']);
  if (kind === 'moon') {
    const pct = Math.round(b.k * 100);
    rows.push(['Phase', pct < 2 ? 'new' : `${pct}% lit, ${b.waxing ? 'waxing' : 'waning'}`, 'catalogue', 'ephem.js: Sun–Moon–observer angle']);
    if (b.sig > 1) notes.push(caveat || `The Moon could be about ${b.sig < 10 ? b.sig.toFixed(0) : Math.round(b.sig)}° either side of where it is drawn: how fast Earth spun that long ago is not known precisely (ΔT).`);
  }
  if (kind === 'sun' && b.eclipse) rows.push(['Eclipse', `${b.eclipse}, if the Moon is where it is drawn`, 'inferred', EPHEM_TIER_SRC]);
  return { title: name, subtitle: [kind === 'sun' ? 'Star' : kind === 'moon' ? 'Moon' : 'Planet'], evidence: null, rows, notes };
}

// ------------------------------------------------------------------ DOM
const mk = (doc, tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = text; return e; };
/** Fills host with the card: close button, title, subtitle with the evidence word, rows with their tier glyphs, the legend of the glyphs used, notes. */
export function renderCard(host, model, { onClose } = {}) {
  const doc = host.ownerDocument;
  while (host.firstChild) host.removeChild(host.firstChild);
  const head = mk(doc, 'div', 'rwc-head');
  head.appendChild(mk(doc, 'h3', 'rwc-title', model.title));
  const close = mk(doc, 'button', 'rwc-close', '×');
  close.type = 'button'; close.setAttribute('aria-label', 'Close the card');
  if (onClose) close.addEventListener('click', onClose);
  head.appendChild(close);
  host.appendChild(head);
  const sub = mk(doc, 'div', 'rwc-sub', (model.subtitle || []).join(' · '));
  if (model.evidence) {
    if (sub.textContent) sub.appendChild(doc.createTextNode(' · '));
    sub.appendChild(mk(doc, 'span', `tier tier-${model.evidence.tier}`, model.evidence.glyph));
    sub.appendChild(doc.createTextNode(` ${model.evidence.word}`));
  }
  if (sub.childNodes.length) host.appendChild(sub);
  const dl = mk(doc, 'dl', 'rwc-rows'), used = new Set();
  for (const [label, text, tier, src] of model.rows) {
    const t = tierOf(tier); used.add(t);
    const dt = mk(doc, 'dt', null, label), dd = mk(doc, 'dd');
    const g = mk(doc, 'span', `tier tier-${t}`, TIER_INFO[t].glyph);
    g.title = TIER_INFO[t].label + (src ? ` · ${src}` : '');
    dd.appendChild(g); dd.appendChild(mk(doc, 'span', 'num', ` ${text}`));
    dl.appendChild(dt); dl.appendChild(dd);
  }
  host.appendChild(dl);
  if (used.size) {
    const leg = mk(doc, 'div', 'rwc-legend');
    TIERS.filter((t) => used.has(t)).forEach((t, i) => {
      if (i) leg.appendChild(doc.createTextNode('  '));
      leg.appendChild(mk(doc, 'span', `tier tier-${t}`, TIER_INFO[t].glyph));
      leg.appendChild(doc.createTextNode(` ${TIER_INFO[t].label}`));
    });
    host.appendChild(leg);
  }
  for (const n of model.notes || []) host.appendChild(mk(doc, 'p', 'rwc-note', n));
  host.scrollTop = 0;
  return host;
}

/**
 * The footer's credit items in rewind mode: the 3D view's creditsFor over what is drawn (rewind-sky.js drawnRecords) and the XHIP stars, with the Gaia
 * credit while a Gaia-derived record is drawn. 47 Tucanae has no record, only an OpenNGC position, so it adds OpenNGC's credit unless a drawn record's dataset does.
 * manifests: rewind-dso.json's `credit` ({ dataset: { credit, licence_name } }).
 */
export function rewindCreditItems({ records, noRecord }, manifests) {
  const items = creditsFor([...records, XHIP_RECORD], { manifests, gaiaFromData: true });
  if (noRecord && !records.some((r) => r.provenance && (r.provenance.dataset === 'galaxies' || r.provenance.dataset === 'nebulae'))) {
    items.push({ dataset: 'openngc', text: NEBULA_CREDIT, credit: 'OpenNGC (Mattia Verga)', licenceName: 'CC BY-SA 4.0', licence: 'https://creativecommons.org/licenses/by-sa/4.0/' });
  }
  return items;
}

/** The footer's credits (the same markup rules as scene3d-main.js refreshCredits): the licence name links to its page. Returns whether anything is shown. */
export function renderCredits(box, items) {
  const doc = box.ownerDocument;
  while (box.firstChild) box.removeChild(box.firstChild);
  items.forEach((it, i) => {
    if (i) box.append(' | ');
    if (it.href && /^https?:\/\//i.test(it.href)) {
      const a = doc.createElement('a'); a.href = it.href; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = it.text; box.append(a); return;
    }
    if (!it.licenceName || !it.licence || !/^https?:\/\//i.test(it.licence)) { box.append(it.text); return; }
    box.append(it.text.endsWith(it.licenceName) ? it.text.slice(0, -it.licenceName.length) : `${it.credit} · `);
    const a = doc.createElement('a'); a.href = it.licence; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = it.licenceName; box.append(a);
  });
  box.hidden = !items.length;
  return !!items.length;
}
