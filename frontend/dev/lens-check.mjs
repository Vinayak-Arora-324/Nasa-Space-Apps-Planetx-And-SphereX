// Browser check of the lensing shaders (docs/object-framework.md section 22.12): lens-check.html renders, with the real shader code (scene3d-shaders.js), a synthetic star grid,
// a checker billboard and a nebula outline behind one lens of known theta_E, reads the pixels back with readPixels and compares them with lensing.js (the JS reference the shaders
// port), on the HDR path (RGBA16F target) and on the LDR path (default framebuffer, `#define LDR`). Each case prints PASS or FAIL with its maximum error in px (limit 1 px; the
// outline limit is its line width). The result is also in window.__lensCheck for a runner. No Scene3D, no network: only the shaders, the GL helpers and the maths.
import * as S from '../js/blink/scene3d-shaders.js';
import { makeProgram, supportsHdr, HdrChain } from '../js/blink/scene3d-gl.js';
import * as L from '../js/blink/lensing.js';
import * as M from '../js/blink/scene3d-math.js';

const W = 800, H = 800, FOV = 40 * Math.PI / 180, TAN = Math.tan(FOV / 2), P = (H / 2) / TAN;   // device px = CSS px here (dpr 1); P: px per radian at the centre
const DD = 1000, DS = 1e5, LIMIT_PX = 1.0;                  // the lens is 1000 units away, the sources 1e5 (rho about 0.99); any unit: only ratios matter
const out = document.getElementById('out'), lines = [], results = [];
const log = (t, cls = '') => { lines.push(cls ? `<span class="${cls}">${t}</span>` : t); out.innerHTML = lines.join('\n'); console.log(t.replace(/<[^>]+>/g, '')); };

// ------------------------------------------------------------------ the lens and the JS reference
const thetaOfPx = (px) => px / P;
function lensItem(mode, thetaEPx) {                         // a lensingItems-like item at the screen centre: theta_E = sqrt(2 rs / Dd) = thetaEPx / P
  const th = thetaOfPx(thetaEPx), rs = DD * th * th / 2;
  return { id: 'check', rel: [0, 0, -DD], dist: DD, rs, rsDrawn: rs, factor: 1, mode, thetaEPx, taper: mode === 'enlarged' ? { inPx: 3 * thetaEPx, outPx: 6 * thetaEPx } : null };
}
const norm3 = (a) => { const l = Math.hypot(...a); return [a[0] / l, a[1] / l, a[2] / l]; };
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const toScreen = (d) => (d[2] < -1e-6 ? [W / 2 + d[0] / -d[2] * P, H / 2 - d[1] / -d[2] * P] : null);   // x right, y down, px
const pixelDir = (x, yTop) => norm3([((x + 0.5) / W * 2 - 1) * TAN, (1 - (yTop + 0.5) / H * 2) * TAN, -1]);

// ------------------------------------------------------------------ GL environments: the HDR path and the LDR path
function makeEnv(ldr) {
  const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H; document.body.appendChild(canvas);
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: true });
  if (!gl) throw new Error('WebGL2 unavailable');
  const env = { gl, ldr, d: ldr ? '#define LDR\n' : '' };
  if (!ldr) {
    if (!supportsHdr(gl)) return { ...env, skip: 'EXT_color_buffer_float is not available: the HDR path cannot be tested here' };
    env.hdr = new HdrChain(gl);
    if (!env.hdr.resize(W, H)) return { ...env, skip: 'the RGBA16F target is incomplete' };
  }
  env.vp = M.perspective(FOV, 1, 1, 1e7);
  env.vao = gl.createVertexArray();
  return env;
}
const begin = (env) => {
  const gl = env.gl;
  if (env.hdr) env.hdr.begin(); else { gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, W, H); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); }
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
};
/** The brightest channel of every pixel, top row first: floats (HDR) or 0..1 (LDR). */
function readBack(env) {
  const gl = env.gl, v = new Float32Array(W * H);
  if (env.hdr) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, env.hdr.scene.fb);
    const f = new Float32Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.FLOAT, f);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = ((H - 1 - y) * W + x) * 4; v[y * W + x] = Math.max(f[i], f[i + 1], f[i + 2]); }
  } else {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const b = new Uint8Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, b);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = ((H - 1 - y) * W + x) * 4; v[y * W + x] = Math.max(b[i], b[i + 1], b[i + 2]) / 255; }
  }
  return v;
}
const lensUniforms = (gl, u, pack) => { gl.uniform4fv(u.u_lens, pack.data); gl.uniform1i(u.u_lensCount, pack.count); };
const viewUniforms = (gl, u) => {
  gl.uniform2f(u.u_res, W, H); gl.uniform2f(u.u_tan, TAN, TAN);
  gl.uniformMatrix3fv(u.u_v2w, false, [1, 0, 0, 0, 1, 0, 0, 0, 1]);   // the camera looks down -z with +x right and +y up: the view axes are the world axes
};
const prog = (env, vs, fs, names) => makeProgram(env.gl, vs, fs, names, env.d);

// ------------------------------------------------------------------ the star grid (STAR_VS forward map: both draws)
const STARS = [   // [beta in theta_E, azimuth in degrees]: spaced so that no two images fall within 14 px
  [0.35, 10], [0.6, 55], [0.9, 100], [1.2, 145], [1.7, 190], [2.4, 235], [3.2, 280], [0.5, 325], [1.0, 20], [1.5, 75], [2.0, 120], [4.0, 165], [0.8, 215], [2.8, 260], [1.3, 305], [5.0, 340],
];
function starCase(env, item) {
  const gl = env.gl, pk = L.packLenses([item], P), rec = L.lensParams(item, P), thE = rec.thetaEInf;
  const data = new Float32Array(STARS.length * 10), pos = [];
  STARS.forEach(([b, az], i) => {
    const beta = b * thE, a = az * Math.PI / 180, n = [Math.sin(beta) * Math.cos(a), Math.sin(beta) * Math.sin(a), -Math.cos(beta)];
    data.set([n[0] * DS, n[1] * DS, n[2] * DS, -8, 1, 1, 1, 0, 0, 0], i * 10);
    pos.push([data[i * 10], data[i * 10 + 1], data[i * 10 + 2]]);   // the float32 values the shader sees
  });
  // expected images from lensing.js, with the same float32 positions
  const want = [];
  pos.forEach((p, i) => {
    const Ds = Math.hypot(...p), n = [p[0] / Ds, p[1] / Ds, p[2] / Ds], l = rec.dir, c = dot3(n, l), s = Math.hypot(...cross3(n, l)), beta = Math.atan2(s, c);
    const rho = L.rhoOf(p, item.rel, l), ims = L.forwardImages(beta, rec, rho), t = [(n[0] - c * l[0]) / s, (n[1] - c * l[1]) / s, (n[2] - c * l[2]) / s];
    ims.forEach((im, k) => {
      if (im.dropped || im.mu < 0.3) return;
      const d = [l[0] * Math.cos(im.theta) + t[0] * Math.sin(im.theta), l[1] * Math.cos(im.theta) + t[1] * Math.sin(im.theta), l[2] * Math.cos(im.theta) + t[2] * Math.sin(im.theta)];
      const sc = toScreen(d); if (sc) want.push({ star: i, k, mu: im.mu, x: sc[0], y: sc[1], beta: beta / thE });
    });
  });
  const pr = prog(env, S.STAR_VS, S.STAR_FS, S.SPRITE_UNIFORMS_STAR), u = pr.u, buf = gl.createBuffer();
  begin(env);
  gl.useProgram(pr.p); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  [[3, 0], [1, 12], [3, 16], [3, 28]].forEach(([n, off], i) => { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, gl.FLOAT, false, 40, off); });
  gl.uniformMatrix4fv(u.u_vp, false, env.vp); gl.uniform3f(u.u_eye, 0, 0, 0); gl.uniform1f(u.u_toPc, 1); gl.uniform1f(u.u_expo, 1.2); gl.uniform1f(u.u_limit, 12);
  gl.uniform1f(u.u_dpr, 1); gl.uniform1f(u.u_maxPt, gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE)[1]); gl.uniform1f(u.u_sig, 0.5); gl.uniform1iv(u.u_skip, new Int32Array(16).fill(-1)); gl.uniform1f(u.u_dtYears, 0);
  lensUniforms(gl, u, pk);
  gl.uniform1i(u.u_img, 0); gl.drawArrays(gl.POINTS, 0, STARS.length);
  if (pk.count > 0) { gl.uniform1i(u.u_img, 1); gl.drawArrays(gl.POINTS, 0, STARS.length); }
  const px = readBack(env);
  for (let i = 0; i < 4; i++) gl.disableVertexAttribArray(i);
  // measure: the intensity centroid in a window round each expected image; skip an image whose window holds another expected image
  let maxErr = 0, found = 0, skipped = 0, missing = 0;
  const detail = [];
  for (const w of want) {
    if (want.some((o) => o !== w && Math.hypot(o.x - w.x, o.y - w.y) < 16) || w.x < 12 || w.y < 12 || w.x > W - 12 || w.y > H - 12) { skipped++; continue; }
    const R = 9, x0 = Math.round(w.x) - R, y0 = Math.round(w.y) - R;
    let mx = 0; for (let y = y0; y <= y0 + 2 * R; y++) for (let x = x0; x <= x0 + 2 * R; x++) mx = Math.max(mx, px[y * W + x]);
    if (mx < (env.ldr ? 0.05 : 0.02)) { missing++; detail.push(`star ${w.star} image ${w.k ? '-' : '+'} (mu ${w.mu.toFixed(2)}) not found near (${w.x.toFixed(1)}, ${w.y.toFixed(1)})`); continue; }
    let sw = 0, sx = 0, sy = 0;
    for (let y = y0; y <= y0 + 2 * R; y++) for (let x = x0; x <= x0 + 2 * R; x++) { const wt = Math.max(0, px[y * W + x] - 0.5 * mx); sw += wt; sx += wt * (x + 0.5); sy += wt * (y + 0.5); }
    const e = Math.hypot(sx / sw - w.x, sy / sw - w.y); found++; maxErr = Math.max(maxErr, e);
    if (e > LIMIT_PX) detail.push(`star ${w.star} image ${w.k ? '-' : '+'} (beta ${w.beta.toFixed(2)} thetaE, mu ${w.mu.toFixed(2)}): at (${(sx / sw).toFixed(2)}, ${(sy / sw).toFixed(2)}), expected (${w.x.toFixed(2)}, ${w.y.toFixed(2)}), ${e.toFixed(2)} px`);
  }
  const plus = want.filter((w) => w.k === 0).length, minus = want.filter((w) => w.k === 1).length;
  return { maxErr, pass: maxErr <= LIMIT_PX && missing === 0 && found > 10, note: `${found} images measured (${plus} + and ${minus} - expected, ${skipped} skipped as crowded or at the edge), ${missing} missing`, detail };
}

// ------------------------------------------------------------------ the checker billboard (BB_FS inverse map)
const CHECK_K = 2;   // checker cells per unit of the billboard's uv (units of r50)
function checkerFs() {   // the real BB_FS with one extra mode: a hard-edged checker of the lensed uv, right after the inverse map
  const a = 'float rho = length(uv);';
  if (S.BB_FS.split(a).length !== 2) throw new Error('BB_FS changed: lens-check.mjs injects its checker after "' + a + '"');
  return S.BB_FS.replace(a, `${a}
  if (v_mode > 4.5) {
    vec2 cq = floor(uv*${CHECK_K}.0);
    vec3 cc = vec3(mod(cq.x + cq.y, 2.0));
#ifdef LDR
    cc = srgb(tonemap(cc));
#endif
    o = vec4(cc, 1.0);
    return;
  }`);
}
function checkerCase(env, item) {
  const gl = env.gl, pk = L.packLenses([item], P), rec = L.lensParams(item, P);
  const rho = L.rhoOf([0, 0, -DS], item.rel, rec.dir), scale = DS / P, r50 = 120 * scale, hs = 1.3 * (W / 2) * scale;   // world units per px at the sources; the quad covers the screen; one uv unit is 120 px there (a cell 60 px)
  const q = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]], d = new Float32Array(6 * 14);
  q.forEach(([cx, cy], i) => d.set([cx * hs, cy * hs, -DS, cx * hs / r50, cy * hs / r50, 1, 1, 1, 1, 5, rho, 0, 0, 0], i * 14));
  const pr = prog(env, S.BB_VS, checkerFs(), ['u_vp', 'u_k', 'u_dpr', ...S.LENS_FRAG_UNIFORMS]), u = pr.u, buf = gl.createBuffer();
  begin(env);
  gl.useProgram(pr.p); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, d, gl.STATIC_DRAW);
  [[3, 0], [2, 12], [4, 20], [1, 36], [4, 40]].forEach(([n, off], i) => { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, gl.FLOAT, false, 56, off); });
  gl.uniformMatrix4fv(u.u_vp, false, env.vp); gl.uniform1f(u.u_k, 1); gl.uniform1f(u.u_dpr, 1);
  lensUniforms(gl, u, pk); viewUniforms(gl, u);
  gl.drawArrays(gl.TRIANGLES, 0, 6);
  const px = readBack(env);
  for (let i = 0; i < 5; i++) gl.disableVertexAttribArray(i);
  const thC = rec.thetaC * P, thE = rec.thetaEInf * P;
  // the source-plane uv of a pixel, by lensing.js
  const uvOf = (x, y) => {
    const b = L.inverseDirSum(pixelDir(x, y), [rec], [rho]), s = toScreen(b);
    return s ? [((s[0] - W / 2) * scale) / r50, (-(s[1] - H / 2) * scale) / r50] : null;
  };
  let maxErr = 0, n = 0, bad = 0, worst = '';
  const lo = Math.max(1.6 * thC, 0.35 * thE);
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) {
    const th = Math.hypot(x + 0.5 - W / 2, y + 0.5 - H / 2);
    if (th < lo || th > 0.49 * W) continue;                         // near the axis the map is the illustrative shadow's business; the canvas corners are cut
    const c = uvOf(x, y), cx = uvOf(x + 0.5, y), cx2 = uvOf(x - 0.5, y), cy = uvOf(x, y + 0.5), cy2 = uvOf(x, y - 0.5);
    if (!c || !cx || !cx2 || !cy || !cy2) continue;
    n++;
    const par = (Math.floor(c[0] * CHECK_K) + Math.floor(c[1] * CHECK_K)) & 1, got = px[y * W + x] > 0.5 * (env.ldr ? 1 : 1) ? 1 : 0;
    if (par === got) continue;
    // a mismatch: how far (px) is this pixel from the nearest predicted edge? (edge of floor(K u) or floor(K v); distance = fractional distance / gradient)
    let e = Infinity;
    for (let a = 0; a < 2; a++) {
      const f = c[a] * CHECK_K, fd = Math.min(f - Math.floor(f), Math.floor(f) + 1 - f), gx = (cx[a] - cx2[a]) * CHECK_K, gy = (cy[a] - cy2[a]) * CHECK_K, g = Math.hypot(gx, gy);
      e = Math.min(e, fd / Math.max(g, 1e-9));
    }
    bad++; if (e > maxErr) { maxErr = e; worst = `pixel (${x}, ${y}), theta ${(th / thE).toFixed(2)} theta_E`; }
  }
  return { maxErr, pass: maxErr <= LIMIT_PX, note: `${n} pixels compared, ${bad} differ (the worst is ${maxErr.toFixed(2)} px from a predicted edge: ${worst || 'none'})`, detail: [] };
}

// ------------------------------------------------------------------ the nebula outline (NEBULA_FS inverse map, an Evidence ring at rho = 1)
function nebulaCase(env, item) {
  const gl = env.gl, pk = L.packLenses([item], P), rec = L.lensParams(item, P);
  const rho = L.rhoOf([0, 0, -DS], item.rel, rec.dir), cx = W / 2 + 70, cy = H / 2 + 45, a = 190;   // a circle of 190 px radius about a point off the lens
  const q = [[0, 0], [W, 0], [W, H], [0, 0], [W, H], [0, H]], d = new Float32Array(6 * 14);
  q.forEach(([px, py], i) => d.set([px / W * 2 - 1, 1 - py / H * 2, (px - cx) / a, (py - cy) / a, 1, 1, 1, 1, 10, 0, rho, 0, 0, 0], i * 14));
  const pr = prog(env, S.NEBULA_VS, S.NEBULA_FS, ['u_k', 'u_dpr', ...S.LENS_FRAG_UNIFORMS]), u = pr.u, buf = gl.createBuffer();
  begin(env);
  gl.useProgram(pr.p); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, d, gl.STATIC_DRAW);
  [[2, 0], [2, 8], [4, 16], [2, 32], [4, 40]].forEach(([n, off], i) => { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, gl.FLOAT, false, 56, off); });
  gl.uniform1f(u.u_k, 1); gl.uniform1f(u.u_dpr, 1);
  lensUniforms(gl, u, pk); viewUniforms(gl, u);
  gl.drawArrays(gl.TRIANGLES, 0, 6);
  const px = readBack(env);
  for (let i = 0; i < 5; i++) gl.disableVertexAttribArray(i);
  const thE = rec.thetaEInf * P, thC = rec.thetaC * P;
  const rOf = (x, y) => { const b = L.inverseDirSum(pixelDir(x, y), [rec], [rho]), s = toScreen(b); return s ? Math.hypot((s[0] - cx) / a, (s[1] - cy) / a) : null; };
  let mx = 0; for (let i = 0; i < px.length; i++) mx = Math.max(mx, px[i]);
  // every lit pixel must lie within the line's width of the predicted ring; every pixel on the predicted ring must be lit. e = |rho' - 1| / |grad rho'| in px.
  let maxErr = 0, lit = 0, missed = 0, worst = '';
  for (let y = 2; y < H - 2; y++) for (let x = 2; x < W - 2; x++) {
    const th = Math.hypot(x + 0.5 - W / 2, y + 0.5 - H / 2);
    if (th < Math.max(1.6 * thC, 0.35 * thE)) continue;
    const r = rOf(x, y), rx = rOf(x + 0.5, y), rx2 = rOf(x - 0.5, y), ry = rOf(x, y + 0.5), ry2 = rOf(x, y - 0.5);
    if (r == null || rx == null || rx2 == null || ry == null || ry2 == null) continue;
    const e = Math.abs(r - 1) / Math.max(Math.hypot(rx - rx2, ry - ry2), 1e-9), on = px[y * W + x] > 0.4 * mx;
    if (on) { lit++; if (e > maxErr) { maxErr = e; worst = `pixel (${x}, ${y})`; } }
    else if (e < 0.35 && Math.hypot(rx - rx2, ry - ry2) < 0.05) missed++;
  }
  const LINE = 2.5;    // half of the 1.5 px line, its antialiasing ramp and the difference between the shader's one-sided derivative and the central one used here
  return { maxErr, pass: maxErr <= LINE && missed === 0 && lit > 200, note: `${lit} lit pixels, farthest ${maxErr.toFixed(2)} px from the predicted ring (${worst || 'none'}; line allowance ${LINE} px), ${missed} predicted ring pixels not lit`, detail: [] };
}

// ------------------------------------------------------------------ run
function compileAll(env) {
  const list = [['star', S.STAR_VS, S.STAR_FS], ['sky', S.SKY_VS, S.SKY_FS], ['bb', S.BB_VS, S.BB_FS], ['nebula', S.NEBULA_VS, S.NEBULA_FS], ['galaxy', S.GALAXY_VS, S.GALAXY_FS], ['lens', S.LENS_VS, S.LENS_FS], ['point', S.POINT_VS, S.SPRITE_FS], ['line', S.LINE_VS, S.LINE_FS], ['body', S.BODY_VS, S.BODY_FS]];
  const bad = [];
  for (const [name, vs, fs] of list) { try { makeProgram(env.gl, vs, fs, [], env.d); } catch (e) { bad.push(`${name}: ${e.message}`); } }
  return bad;
}
const CASES = [
  ['real, theta_E 80 px, no taper', () => lensItem('real', 80)],
  ['enlarged, theta_E 80 px, taper 3 to 6 theta_E', () => lensItem('enlarged', 80)],
  ['real, theta_E 150 px, no taper', () => lensItem('real', 150)],
];
async function main() {
  log(`WebGL: ${(() => { const g = document.createElement('canvas').getContext('webgl2'); if (!g) return 'none'; const e = g.getExtension('WEBGL_debug_renderer_info'); return e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : g.getParameter(g.RENDERER); })()}`);
  log(`canvas ${W}x${H}, field ${(FOV * 180 / Math.PI).toFixed(0)} deg, ${P.toFixed(1)} px per radian, lens at ${DD}, sources at ${DS}\n`);
  for (const ldr of [false, true]) {
    const path = ldr ? 'LDR' : 'HDR', env = makeEnv(ldr);
    if (env.skip) { log(`[${path}] SKIP: ${env.skip}`, 'FAIL'); results.push({ path, name: 'setup', pass: false, note: env.skip }); continue; }
    const bad = compileAll(env);
    log(`[${path}] shaders compile: ${bad.length ? 'FAIL ' + bad.join(' | ') : 'PASS (9 programs)'}`, bad.length ? 'FAIL' : 'PASS'); results.push({ path, name: 'compile', pass: !bad.length, note: bad.join(' | ') });
    for (const [name, mk] of CASES) {
      const item = mk(), rec = L.lensParams(item, P);
      log(`[${path}] ${name}  (theta_E ${(rec.thetaEInf * P).toFixed(1)} px, theta_c ${(rec.thetaC * P).toFixed(1)} px)`);
      for (const [what, fn] of [['stars   ', starCase], ['checker ', checkerCase], ['outline ', nebulaCase]]) {
        if (what.startsWith('outline') && name.startsWith('real, theta_E 150')) continue;
        let r;
        try { r = fn(env, item); } catch (e) { r = { pass: false, maxErr: NaN, note: 'error: ' + e.message, detail: [] }; }
        log(`  ${what} ${r.pass ? 'PASS' : 'FAIL'}  max error ${Number.isFinite(r.maxErr) ? r.maxErr.toFixed(3) : 'n/a'} px  ${r.note}`, r.pass ? 'PASS' : 'FAIL');
        for (const t of r.detail.slice(0, 6)) log('      ' + t);
        results.push({ path, name: `${name} / ${what.trim()}`, pass: r.pass, maxErr: r.maxErr, note: r.note });
      }
    }
    log('');
  }
  const failed = results.filter((r) => !r.pass).length;
  log(`${failed ? 'FAIL' : 'PASS'}: ${results.length - failed} of ${results.length} checks`, failed ? 'FAIL' : 'PASS');
  window.__lensCheck = { done: true, pass: failed === 0, results };
}
main().catch((e) => { log('FAIL: ' + e.message, 'FAIL'); console.error(e); window.__lensCheck = { done: true, pass: false, error: String(e && e.message || e), results }; });
