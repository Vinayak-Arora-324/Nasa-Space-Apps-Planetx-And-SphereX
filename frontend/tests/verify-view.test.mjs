import test from 'node:test';
import assert from 'node:assert/strict';

import { makeWcs } from '../js/wcs.js';
import { moverSkyAt, verifyGroups } from '../js/blink/verify-view.js';

test('moverSkyAt converts mover pixel position at frame MJD and clamps out-of-range MJD to observed span', () => {
  const wcs = makeWcs(150.0, 2.0, 6.15, 59);
  const mover = {
    label: 'M1',
    kind: 'linked',
    pts: [
      { mjd: 60800.0, x: 29, y: 29 },
      { mjd: 60801.0, x: 29, y: 29 },
    ],
  };
  const atMid = moverSkyAt(mover, 60800.5, wcs);
  assert.equal(atMid.label, 'M1');
  assert.ok(Math.abs(atMid.ra - 150.0) < 1e-4);
  assert.ok(Math.abs(atMid.dec - 2.0) < 1e-4);
  assert.equal(atMid.mjd, 60800.5);

  // MJD beyond the mover's observed span clamps to the last observed frame
  const clamped = moverSkyAt(mover, 60900.0, wcs);
  assert.equal(clamped.mjd, 60801.0);
  // Missing MJD picks the midpoint frame
  const noMjd = moverSkyAt(mover, null, wcs);
  assert.equal(noMjd.mjd, 60801.0);
  assert.equal(moverSkyAt(null, 60800.5, wcs), null);
});

test('verifyGroups formats caveats, movers, variables, counterparts, in-SPHEREx SED and archive status', () => {
  const payload = {
    radius_arcsec: 15,
    limitations: ['Bright near-IR source (Ks < 8)', 'Crowded field (3 sources within 12″)'],
    known_movers: [{ name: 'Ceres', class: 'MB', sep_arcsec: 1.2, rate_arcsec_h: 25.4, vmag: 8.1, source: 'jpl-sbident' }],
    variables: [{ name: 'R Dra', type: 'M', sep_arcsec: 0.4, period_d: 246.1, source: 'AAVSO VSX' }],
    deep_sources: [
      { catalog: '2MASS', id: '0855', sep_arcsec: 0.3, j_mag: 12.1, h_mag: 11.8, k_mag: 11.5 },
      { catalog: 'AllWISE', id: 'J0855', sep_arcsec: 0.5, w1_mag: 15.0, w2_mag: 13.7, w1_w2: 1.3 },
      { catalog: 'Pan-STARRS DR1', id: '101', sep_arcsec: 1.1, g_mag: 19.2, r_mag: 18.4 },
    ],
    sed_points: [
      { catalog: '2MASS', band: 'Ks', wavelength_um: 2.159, flux_mjy: 16.7, mag: 11.5, in_spherex: true },
      { catalog: 'AllWISE', band: 'W4', wavelength_um: 22.088, flux_mjy: 3.3, mag: 8.5, in_spherex: false },
    ],
    sources: {
      movers: { status: 'ok', provider: 'jpl-sbident' },
      ps1: { status: 'out_of_footprint' },
      vsx: { status: 'error', error: 'timeout' },
    },
  };
  const g = verifyGroups(payload);
  assert.equal(g.limitations.length, 2);
  assert.match(g.movers[0], /Ceres \(MB\).*jpl-sbident/);
  assert.match(g.variables[0], /R Dra \[M\].*246\.1 d.*AAVSO VSX/);
  assert.equal(g.counterparts.length, 3);
  assert.match(g.counterparts[1], /W1−W2=1\.30/);
  assert.equal(g.sed.length, 1); // W4 excluded as outside SPHEREx 0.75-5 um
  assert.match(g.sed[0], /2MASS Ks \(2\.16 µm\): 16\.70 mJy/);
  assert.deepEqual(g.sourceStatus, [
    { name: 'movers', ok: true, text: 'jpl-sbident' },
    { name: 'ps1', ok: false, text: 'out_of_footprint' },
    { name: 'vsx', ok: false, text: 'error' },
  ]);
});
