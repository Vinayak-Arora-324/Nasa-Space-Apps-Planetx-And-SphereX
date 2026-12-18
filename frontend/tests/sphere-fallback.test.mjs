import test from 'node:test';
import assert from 'node:assert/strict';

import { SURVEYS, hipsUrl } from '../js/context.js';
import { Sphere, SPHEREX_HIPS, FALLBACK_HIPS, SECONDARY_FALLBACK_HIPS } from '../js/blink/sphere.js';

test('context SURVEYS use proxied multi-mirror HiPS paths and include Pan-STARRS', () => {
  const ids = SURVEYS.map(([id]) => id);
  assert.deepEqual(ids, [
    '/api/hips/dss2-color',
    '/api/hips/2mass-color',
    '/api/hips/allwise',
    '/api/hips/panstarrs-dr1',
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
