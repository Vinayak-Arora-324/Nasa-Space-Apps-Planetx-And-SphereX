// Credits shown once (docs/object-framework.md section 22.3): every credit name in a manifest is still covered by the dataset's own part or its shared parts,
// and each shared part (Gaia, OpenNGC, Cosmicflows-4) appears once however many datasets contain it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as R from '../js/blink/scene3d-registry.js';
import * as C from '../js/blink/rewind-card.js';

const dataDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const manifests = {};   // dataset -> { credit, licence_name, licence } from the object manifests
for (const d of fs.readdirSync(path.join(dataDir, 'objects'))) {
  const f = path.join(dataDir, 'objects', d, 'manifest.json');
  if (!fs.existsSync(f)) continue;
  const m = readJson(f), pv = m.provenance || m;
  if (typeof pv.credit === 'string') manifests[m.dataset || d] = { credit: pv.credit, licence_name: pv.licence_name, licence: pv.licence };
}
const dso = readJson(path.join(dataDir, 'rewind-dso.json')).credit || {};

/** What a credit text names: 'Name et al. YYYY', 'Name & Name YYYY', slash organisations, Gaia releases and the named surveys/archives. */
function names(raw) {
  const out = new Set(), text = raw.replace(/https?:\/\/\S+/g, '');   // a URL's path is a link, not an organisation
  for (const re of [/[A-Z][\w-]+ et al\. \d{4}/g, /[A-Z][\w-]+ & [A-Z][\w-]+ \d{4}/g, /\b[A-Za-z]+(?:\/[A-Za-z]+)+/g, /Gaia E?DR\d/g,
    /OpenNGC|Cosmicflows-4|Extragalactic Distance Database|NASA Exoplanet Archive|Mattia Verga|VizieR/g]) for (const m of text.matchAll(re)) out.add(m[0]);
  return [...out];
}
const partsText = (ds) => [R.CREDIT_PARTS[ds].own, ...R.CREDIT_PARTS[ds].shared.map((k) => R.SHARED_CREDITS[k].text)].join(' | ');
const sourcesOf = (m) => Object.entries(m).map(([ds, v]) => ({ id: `static:${ds}`, status: 'ok', count: 1, provenance: { dataset: ds, ...v } }));

for (const [label, source] of [['object manifest', manifests], ['rewind-dso.json credit', dso]]) {
  test(`every credit name in the ${label} is covered by its dataset's own part or its shared parts`, () => {
    assert.ok(Object.keys(source).length >= 4, 'read the credits');
    for (const [ds, v] of Object.entries(source)) {
      if (!R.CREDIT_PARTS[ds]) continue;
      const have = partsText(ds);
      for (const k of R.CREDIT_PARTS[ds].shared) assert.ok(R.SHARED_CREDITS[k], `${ds}: unknown shared part ${k}`);
      for (const n of names(v.credit)) {
        if (n === 'VizieR') continue;   // a service, not a credit line of its own (the licence terms page is VizieR's)
        assert.ok(have.includes(n), `dataset ${ds}: "${n}" from its manifest credit is not in its own part or its shared parts (${have})`);
      }
    }
  });
}

test('every dataset with a manifest credit is in CREDIT_PARTS (a new one would fall back, which is allowed, so this lists them)', () => {
  assert.deepEqual(Object.keys(R.CREDIT_PARTS).sort(), Object.keys(manifests).sort());
});

test('with every dataset on, each shared part appears once, in a fixed order, and Gaia\'s credit is ESA\'s form', () => {
  const items = R.creditItems(sourcesOf(manifests), null, [R.starCreditItem(true), { dataset: 'milkyway', text: 'Milky Way glow: NASA/GSFC SVS, from Gaia DR2', shared: ['gaia'], href: 'https://svs.gsfc.nasa.gov/4851' }]);
  const text = items.map((i) => i.text).join(' | ');
  for (const k of Object.keys(R.SHARED_CREDITS)) assert.equal(items.filter((i) => i.text === R.SHARED_CREDITS[k].text).length, 1, k);
  assert.equal(text.split('ESA/Gaia/DPAC').length - 1, 1, 'ESA/Gaia/DPAC once');
  assert.equal(text.split('OpenNGC').length - 1, 1, 'OpenNGC once');
  assert.equal(text.split('Cosmicflows-4').length - 1, 1, 'Cosmicflows-4 once');
  assert.ok(R.SHARED_CREDITS.gaia.text.includes('Credit: ESA/Gaia/DPAC') && R.SHARED_CREDITS.gaia.licenceName === 'CC BY-NC 3.0 IGO');
  assert.ok(R.SHARED_CREDITS.cf4.text.includes('Extragalactic Distance Database'));
  assert.deepEqual(items.slice(-3).map((i) => i.dataset), ['openngc', 'cf4', 'gaia-dr3'], 'shared parts last, in a fixed order');
  assert.ok(items.some((i) => i.text === 'Stars: Gaia DR3') && items.some((i) => i.href), 'the star layer and the Milky Way glow keep their own part');
  console.log(`every dataset on (${text.length} chars): ${text}`);
  const orion = R.creditsLine(sourcesOf({ 'hr23-clusters': manifests['hr23-clusters'], nebulae: manifests.nebulae }), null, [R.starCreditItem(true)]);
  console.log(`Orion's set (${orion.length} chars): ${orion}`);
});

test('a dataset missing from CREDIT_PARTS falls back to its manifest text unchanged; an extra item is appended last, once', () => {
  const src = [{ id: 'static:new-set', status: 'ok', count: 2, provenance: { dataset: 'new-set', credit: 'New Survey 2030', licence_name: 'CC0' } }, ...sourcesOf({ galaxies: manifests.galaxies })];
  assert.equal(R.creditsLine(src), `New Survey 2030 · CC0 | ${R.SHARED_CREDITS.openngc.text} | ${R.SHARED_CREDITS.cf4.text}`);
  const img = { dataset: 'image', text: 'Image: Someone' };
  assert.deepEqual(R.creditItems(src, null, [img, img]).map((i) => i.text).slice(-1), ['Image: Someone']);
  assert.equal(R.creditItems(src, null, [img, img]).length, 4);
  assert.equal(R.creditItems(src, { galaxies: 0, 'new-set': 0 }, [img]).length, 1, 'nothing in the cone: only the extra');
});

test('the rewind shows the Gaia credit once for the Pleiades (hr23) with M31 (galaxies), and OpenNGC once with 47 Tucanae', () => {
  const rec = (dataset) => ({ kind: dataset === 'galaxies' ? 'galaxy' : 'cluster', id: `${dataset}:1`, provenance: { dataset }, position: { dist: { v: 1, unit: 'pc', src: 'x' } } });
  const items = C.rewindCreditItems({ records: [rec('hr23-clusters'), rec('galaxies')], noRecord: false }, dso);
  const text = R.creditsText(items);
  assert.equal(text.split('ESA/Gaia/DPAC').length - 1, 1, text);
  assert.equal(items.filter((i) => i.text === R.SHARED_CREDITS.gaia.text).length, 1);
  assert.ok(text.includes('Hunt & Reffert 2024') && text.includes(R.SHARED_CREDITS.openngc.text) && text.includes(R.SHARED_CREDITS.cf4.text));
  const tuc = C.rewindCreditItems({ records: [rec('galaxies')], noRecord: true }, dso);
  assert.equal(R.creditsText(tuc).split('OpenNGC').length - 1, 1, 'OpenNGC once, though 47 Tucanae asks for it too');
});
