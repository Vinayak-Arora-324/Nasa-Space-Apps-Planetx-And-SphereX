import test from 'node:test';
import assert from 'node:assert/strict';

import { SURVEYS, hipsUrl } from '../js/context.js';
import { Sphere, SPHEREX_HIPS, FALLBACK_HIPS, SECONDARY_FALLBACK_HIPS, SPHERE_SURVEYS } from '../js/blink/sphere.js';

test('context SURVEYS use proxied multi-mirror HiPS paths and include Pan-STARRS, unWISE and DECaLS DR10', () => {
  const ids = SURVEYS.map(([id]) => id);
  assert.deepEqual(ids, [
    '/api/hips/dss2-color',
    '/api/hips/2mass-color',
    '/api/hips/allwise',
    '/api/hips/unwise',
    '/api/hips/panstarrs-dr1',
    '/api/hips/decals-dr10',
  ]);
  assert.equal(hipsUrl('https://example.org/hips'), 'https://example.org/hips');
  assert.equal(hipsUrl('/api/hips/2mass-color'), '/api/hips/2mass-color');
});

test('Sphere falls back SPHEREx -> 2mass -> dss2 -> none', () => {
  const seen = [], sources = [];
  const makeSphere = (succeedIndex) => {
    const s = new Sphere({});
    s.onSource = (src) => sources.push(src);
    let step = 0;
    s.A = {
      imageHiPS(url, opts) {
        seen.push(url);
        const cur = step++;
        return { url, cur, opts };
      },
    };
    s.al = {
      setBaseImageLayer(layer) {
        if (layer.cur === succeedIndex) {
          layer.opts.successCallback({ setCuts() {}, setFrequency() {} });
        } else {
          layer.opts.errorCallback();
        }
      },
    };
    return s;
  };

  // Fallback to 2MASS when SPHEREx fails
  const s1 = makeSphere(1);
  s1._loadSurvey();
  assert.equal(s1.source, '2mass');
  assert.deepEqual(seen, [SPHEREX_HIPS, FALLBACK_HIPS]);
  assert.deepEqual(sources, ['2mass']);

  // Fallback to DSS2 when SPHEREx and 2MASS fail
  seen.length = 0; sources.length = 0;
  const s2 = makeSphere(2);
  s2._loadSurvey();
  assert.equal(s2.source, 'dss2');
  assert.deepEqual(seen, [SPHEREX_HIPS, FALLBACK_HIPS, SECONDARY_FALLBACK_HIPS]);
  assert.deepEqual(sources, ['dss2']);

  // Fallback to none when all three fail
  seen.length = 0; sources.length = 0;
  const s3 = makeSphere(-1);
  s3._loadSurvey();
  assert.equal(s3.source, 'none');
  assert.deepEqual(seen, [SPHEREX_HIPS, FALLBACK_HIPS, SECONDARY_FALLBACK_HIPS]);
  assert.deepEqual(sources, ['none']);
});

test('Sphere.setSurvey switches manually, cancels stale loads, and falls back on error', () => {
  assert.deepEqual(SPHERE_SURVEYS.map((s) => s.id), ['spherex', '2mass', 'allwise', 'unwise', 'dss2', 'panstarrs', 'decals']);
  const pending = [], sources = [];
  const s = new Sphere({});
  s.onSource = (src) => sources.push(src);
  s.A = { imageHiPS: (url, opts) => ({ url, opts }) };
  s.al = { setBaseImageLayer: (layer) => pending.push(layer) };

  // Start SPHEREx, then immediately switch to unWISE before SPHEREx settles
  s.setSurvey('spherex');
  s.setSurvey('unwise');
  assert.equal(pending.length, 2);
  assert.equal(pending[1].url, '/api/hips/unwise');
  // Late callback from stale SPHEREx load must be ignored
  pending[0].opts.successCallback({ setCuts() {}, setFrequency() {} });
  assert.equal(s.source, 'none');
  assert.equal(s.cube, null);
  // Active unWISE load succeeds
  pending[1].opts.successCallback({});
  assert.equal(s.source, 'unwise');
  assert.deepEqual(sources, ['unwise']);

  // Switching to panstarrs when panstarrs fails falls back to 2mass
  pending.length = 0; sources.length = 0;
  s.setSurvey('panstarrs');
  assert.equal(pending[0].url, '/api/hips/panstarrs-dr1');
  pending[0].opts.errorCallback();
  assert.equal(pending[1].url, '/api/hips/2mass-color');
  pending[1].opts.successCallback({});
  assert.equal(s.source, '2mass');
  assert.deepEqual(sources, ['2mass']);
});

test('Sphere.soften only blurs SPHEREx and clears blur immediately on survey switch', () => {
  const host = { clientWidth: 1440, style: { filter: '' } };
  const s = new Sphere(host);
  const pending = [];
  s.A = { imageHiPS: (url, opts) => ({ url, opts }) };
  s.al = { setBaseImageLayer: (layer) => pending.push(layer), gotoRaDec() {}, setFoV() {} };

  // Zoomed in closely on SPHEREx -> blur applied
  s.setCamera(266.4, -29.0, 1.0);
  s.setSurvey('spherex');
  pending.pop().opts.successCallback({ setCuts() {}, setFrequency() {} });
  assert.match(host.style.filter, /^blur\(\d+(?:\.5)?px\)$/);
  assert.ok(s._sd > 0);

  // Switch to sharp optical DSS2 at the same tight FOV -> blur clears immediately
  s.setSurvey('dss2');
  pending.pop().opts.successCallback({});
  assert.equal(host.style.filter, '');
  assert.equal(s._sd, 0);

  // Zooming further on DSS2 keeps it crisp
  s.setCamera(266.4, -29.0, 0.5);
  assert.equal(host.style.filter, '');
  assert.equal(s._sd, 0);

  // Switching back to SPHEREx at tight FOV re-applies SPHEREx softening
  s.setSurvey('spherex');
  pending.pop().opts.successCallback({ setCuts() {}, setFrequency() {} });
  assert.match(host.style.filter, /^blur\(\d+(?:\.5)?px\)$/);
  assert.ok(s._sd > 0);

  // If all surveys fail to load (source -> none), stale blur is cleared
  s.setSurvey('panstarrs');
  while (pending.length) pending.shift().opts.errorCallback();
  assert.equal(s.source, 'none');
  assert.equal(host.style.filter, '');
  assert.equal(s._sd, 0);
});
