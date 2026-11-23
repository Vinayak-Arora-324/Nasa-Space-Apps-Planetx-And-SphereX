// The showcase objects' image tiles as the browser asks for them (hips-tiles.js imageTiles), for the backend's
// prewarm test (backend/tests/test_prewarm.py: the prewarm list must contain these). Run from the repo root:
//   node frontend/dev/make_showcase_tiles.mjs > frontend/tests/fixtures/hips/showcase-tiles.json
// frontend/tests/hips-tiles.test.mjs checks the file is current.
import { showcaseTiles } from '../tests/fixtures/hips/showcase.mjs';
process.stdout.write(JSON.stringify(showcaseTiles(), null, 1) + '\n');
