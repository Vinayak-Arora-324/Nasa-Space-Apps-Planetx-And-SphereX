// Info card DOM builder for stars and bodies in the 3D fly-through (textContent only).
import { TIER_INFO, TIERS, fmtValue } from './scene3d-physics.js';

const tierOf = (t) => (TIER_INFO[t] ? t : 'illustrative');
function el(doc, tag, cls, text) {
  const e = doc.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function addRow(doc, dl, label, text, tier, src, used) {
  const t = tierOf(tier);
  used.add(t);
  const dd = el(doc, 'dd'), g = el(doc, 'span', `tier tier-${t}`, TIER_INFO[t].glyph);
  g.title = TIER_INFO[t].label + (src ? ' · ' + src : '');
  dd.appendChild(g); dd.appendChild(el(doc, 'span', 'num', ' ' + text));
  dl.appendChild(el(doc, 'dt', null, label)); dl.appendChild(dd);
}

function addChildren(doc, root, children) {
  const box = el(doc, 'div', 'card-kids');
  const groups = children.groups?.length ? children.groups : [{ title: children.title, items: children.items }];
  for (const grp of groups) {
    box.appendChild(el(doc, 'div', 'card-kids-title', grp.title || ''));
    const ul = el(doc, 'ul', 'card-kid-list');
    for (const it of grp.items || []) {
      const t = tierOf(it.tier), li = el(doc, 'li', 'card-kid');
      const g = el(doc, 'span', `tier tier-${t}`, TIER_INFO[t].glyph);
      g.title = TIER_INFO[t].label;
      const text = el(doc, 'span', 'card-kid-text');
      text.appendChild(el(doc, 'span', 'card-kid-name', it.name));
      if (it.line) text.appendChild(el(doc, 'span', 'card-kid-line num', it.line));
      li.appendChild(g); li.appendChild(text);
      if (typeof it.onGo === 'function') {
        const b = el(doc, 'button', 'btn card-kid-go', 'Go there');
        b.type = 'button'; b.title = `Go to ${it.name}`; b.addEventListener('click', it.onGo);
        li.appendChild(b);
      }
      ul.appendChild(li);
    }
    box.appendChild(ul);
  }
  if (children.note) box.appendChild(el(doc, 'p', 'card-note', children.note));
  root.appendChild(box);
}

function startCard(host, title, subtitle) {
  const doc = host.ownerDocument;
  while (host.firstChild) host.removeChild(host.firstChild);
  host.appendChild(el(doc, 'h3', 'card-title', title));
  if (subtitle) host.appendChild(el(doc, 'div', 'card-sub', subtitle));
  return { doc, dl: el(doc, 'dl', 'card-rows'), used: new Set() };
}

/**
 * The spacetime-curvature checkbox and, while it is ticked, its rows: curvature = { on, onToggle(on), rows: [label, text, tier, src][], notes: string[], disabled: reason | null }.
 * Built before the legend is, so the legend explains the rows' glyphs too; placed after the planet list.
 */
function curvatureBlock(doc, curvature, used) {
  const box = el(doc, 'div', 'card-curve');
  const lab = el(doc, 'label', 'card-curve-check'), cb = el(doc, 'input');
  cb.type = 'checkbox'; cb.checked = !!curvature.on;
  if (curvature.disabled) { cb.disabled = true; lab.title = curvature.disabled; }
  if (typeof curvature.onToggle === 'function') cb.addEventListener('change', () => curvature.onToggle(cb.checked));
  lab.appendChild(cb); lab.appendChild(el(doc, 'span', null, 'Show spacetime curvature'));
  box.appendChild(lab);
  if (curvature.on && !curvature.disabled) {
    const dl = el(doc, 'dl', 'card-rows');
    for (const [label, text, tier, src] of curvature.rows || []) addRow(doc, dl, label, text, tier, src || '', used);
    box.appendChild(dl);
    for (const n of curvature.notes || []) box.appendChild(el(doc, 'p', 'card-note', n));
  }
  return box;
}

function finish(doc, root, dl, used, notes, onGo, loading, error, goLabel, children, goDisabled, curvature) {
  const kids = children?.items?.length ? children : null;
  if (kids) for (const it of kids.items) used.add(tierOf(it.tier));
  const curve = curvature ? curvatureBlock(doc, curvature, used) : null;
  root.appendChild(dl);
  if (used.size) {
    const leg = el(doc, 'div', 'card-legend');
    TIERS.filter((t) => used.has(t)).forEach((t, i) => {
      if (i) leg.appendChild(doc.createTextNode('  '));
      leg.appendChild(el(doc, 'span', `tier tier-${t}`, TIER_INFO[t].glyph));
      leg.appendChild(doc.createTextNode(' ' + TIER_INFO[t].label));
    });
    root.appendChild(leg);
  }
  if (kids) addChildren(doc, root, kids);
  if (curve) root.appendChild(curve);
  for (const n of notes || []) root.appendChild(el(doc, 'p', 'card-note', n));
  if (loading) root.appendChild(el(doc, 'p', 'card-loading', 'Loading details…'));
  if (error) root.appendChild(el(doc, 'p', 'card-error', String(error)));
  if (onGo) {
    const b = el(doc, 'button', 'btn accent', goLabel || 'Go there');
    b.type = 'button';
    if (goDisabled) { b.disabled = true; b.title = goDisabled; } else b.addEventListener('click', onGo);
    root.appendChild(b);
  }
}

export function renderStarCard(host, model, { title, subtitle, distFromCameraText, onGo, loading, error, goLabel, goDisabled, children, distRows, dataRow, epochRow, motionRow, curvature } = {}) {
  const { doc, dl, used } = startCard(host, title || 'Star', subtitle);
  const m = model || {}, nu = m.notUsed || {};
  const row = (l, V, u, d) => { if (V && Number.isFinite(V.v)) addRow(doc, dl, l, fmtValue(V, u, d), V.tier, V.src, used); };
  const notUsed = (k, w, u, d) => row(`Gaia single-star ${w} · not used`, nu[k], u, d);
  row('Temperature', m.teff, 'K', 0); notUsed('teff_k', 'temperature', 'K', 0);
  row('Radius', m.radiusRsun, 'R☉', m.radiusRsun?.v < 0.1 ? 3 : 2); notUsed('radius_rsun', 'radius', 'R☉', 2);
  row('Luminosity', m.lumLsun, 'L☉', m.lumLsun?.v < 0.1 ? 4 : 2);
  row('Mass', m.massMsun, 'M☉', 2); notUsed('mass_msun', 'mass', 'M☉', 2);
  row('Age', m.ageGyr, 'Gyr', 1);
  if (m.spectralType?.v) addRow(doc, dl, 'Spectral type', String(m.spectralType.v), m.spectralType.tier, m.spectralType.src, used);
  if (distRows?.length) distRows.forEach(([l, t, tr, s]) => addRow(doc, dl, l, t, tr, s || '', used));
  else row('Distance from Sun', m.distPc, 'pc', 2);
  row('G', m.gMag, 'mag', 2); row('BP−RP', m.bpRp, 'mag', 2);
  for (const r of [epochRow, motionRow]) if (r) addRow(doc, dl, r[0], r[1], r[2], r[3] || '', used);
  if (distFromCameraText) addRow(doc, dl, 'From you', distFromCameraText, 'illustrative', 'distance from the camera right now', used);
  if (dataRow) addRow(doc, dl, dataRow[0], dataRow[1], dataRow[2], dataRow[3] || '', used);
  finish(doc, host, dl, used, m.notes, onGo, loading, error, goLabel, children, goDisabled, curvature);
}

export function renderBodyCard(host, { title, subtitle, rows = [], onGo, notes, goLabel, goDisabled, children, curvature } = {}) {
  const { doc, dl, used } = startCard(host, title || '', subtitle);
  for (const [l, t, tr, s] of rows) addRow(doc, dl, l, t, tr, s || '', used);
  finish(doc, host, dl, used, notes, onGo, false, null, goLabel, children, goDisabled, curvature);
}
