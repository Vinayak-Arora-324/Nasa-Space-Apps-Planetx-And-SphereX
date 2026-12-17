// Browser check of the lensing shaders (docs/object-framework.md section 22.12): HDR & LDR readback vs lensing.js.
import * as S from '../js/blink/scene3d-shaders.js';
import { makeProgram, supportsHdr, HdrChain } from '../js/blink/scene3d-gl.js';
import * as L from '../js/blink/lensing.js';
import * as M from '../js/blink/scene3d-math.js';

const W = 800, H = 800, FOV = 40 * Math.PI / 180, TAN = Math.tan(FOV / 2), P = (H / 2) / TAN, DD = 1000, DS = 1e5, LIMIT_PX = 1.0, CHECK_K = 2;
const out = document.getElementById('out'), lines = [], results = [];
const log = (t, cls = '') => { lines.push(cls ? `<span class="${cls}">${t}</span>` : t); out.innerHTML = lines.join('\n'); console.log(t.replace(/<[^>]+>/g, '')); };
const norm3 = (a) => { const l = Math.hypot(...a); return [a[0] / l, a[1] / l, a[2] / l]; }, dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const toScreen = (d) => (d[2] < -1e-6 ? [W / 2 + d[0] / -d[2] * P, H / 2 - d[1] / -d[2] * P] : null);
const pixelDir = (x, y) => norm3([((x + 0.5) / W * 2 - 1) * TAN, (1 - (y + 0.5) / H * 2) * TAN, -1]);
const lensItem = (mode, thetaEPx) => { const th = thetaEPx / P, rs = DD * th * th / 2; return { id: 'check', rel: [0, 0, -DD], dist: DD, rs, rsDrawn: rs, factor: 1, mode, thetaEPx, taper: mode === 'enlarged' ? { inPx: 3 * thetaEPx, outPx: 6 * thetaEPx } : null }; };

function makeEnv(ldr) {
  const cv = Object.assign(document.createElement('canvas'), { width: W, height: H }); document.body.appendChild(cv);
  const gl = cv.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: true });
  if (!gl) throw new Error('WebGL2 unavailable');
  const env = { gl, ldr, d: ldr ? '#define LDR\n' : '', vp: M.perspective(FOV, 1, 1, 1e7), vao: gl.createVertexArray() };
  if (!ldr) {
    if (!supportsHdr(gl)) return { ...env, skip: 'EXT_color_buffer_float is not available: the HDR path cannot be tested here' };
    env.hdr = new HdrChain(gl); if (!env.hdr.resize(W, H)) return { ...env, skip: 'the RGBA16F target is incomplete' };
  }
  return env;
}
function runDraw(env, pr, data, layout, stride, setup) {
  const gl = env.gl, buf = gl.createBuffer();
  if (env.hdr) env.hdr.begin(); else { gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, W, H); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); }
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.useProgram(pr.p); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  layout.forEach(([n, off], i) => { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, gl.FLOAT, false, stride, off); });
  setup(gl, pr.u); layout.forEach((_, i) => gl.disableVertexAttribArray(i));
  const v = new Float32Array(W * H), raw = env.hdr ? new Float32Array(W * H * 4) : new Uint8Array(W * H * 4), div = env.hdr ? 1 : 255;
  gl.bindFramebuffer(gl.FRAMEBUFFER, env.hdr ? env.hdr.scene.fb : null); gl.readPixels(0, 0, W, H, gl.RGBA, env.hdr ? gl.FLOAT : gl.UNSIGNED_BYTE, raw);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = ((H - 1 - y) * W + x) * 4; v[y * W + x] = Math.max(raw[i], raw[i + 1], raw[i + 2]) / div; }
  return v;
}
const lensU = (gl, u, pk) => { gl.uniform4fv(u.u_lens, pk.data); gl.uniform1i(u.u_lensCount, pk.count); };
const viewU = (gl, u) => { gl.uniform2f(u.u_res, W, H); gl.uniform2f(u.u_tan, TAN, TAN); gl.uniformMatrix3fv(u.u_v2w, false, [1, 0, 0, 0, 1, 0, 0, 0, 1]); };
const prog = (env, vs, fs, names) => makeProgram(env.gl, vs, fs, names, env.d);

const STARS = [[0.35, 10], [0.6, 55], [0.9, 100], [1.2, 145], [1.7, 190], [2.4, 235], [3.2, 280], [0.5, 325], [1.0, 20], [1.5, 75], [2.0, 120], [4.0, 165], [0.8, 215], [2.8, 260], [1.3, 305], [5.0, 340]];
function starCase(env, item) {
  const pk = L.packLenses([item], P), rec = L.lensParams(item, P), thE = rec.thetaEInf, data = new Float32Array(STARS.length * 10), want = [];
  STARS.forEach(([b, az], i) => {
    const beta = b * thE, a = az * Math.PI / 180; data.set([Math.sin(beta) * Math.cos(a) * DS, Math.sin(beta) * Math.sin(a) * DS, -Math.cos(beta) * DS, -8, 1, 1, 1, 0, 0, 0], i * 10);
    const p = [data[i * 10], data[i * 10 + 1], data[i * 10 + 2]], Ds = Math.hypot(...p), n = p.map((x) => x / Ds), l = rec.dir;
    const c = dot3(n, l), s = Math.hypot(...cross3(n, l)), rho = L.rhoOf(p, item.rel, l), t = n.map((x, j) => (x - c * l[j]) / s);
    L.forwardImages(Math.atan2(s, c), rec, rho).forEach((im, k) => {
      if (im.dropped || im.mu < 0.3) return;
      const sc = toScreen(l.map((x, j) => x * Math.cos(im.theta) + t[j] * Math.sin(im.theta)));
      if (sc) want.push({ star: i, k, mu: im.mu, x: sc[0], y: sc[1], beta: Math.atan2(s, c) / thE });
    });
  });
  const px = runDraw(env, prog(env, S.STAR_VS, S.STAR_FS, S.SPRITE_UNIFORMS_STAR), data, [[3, 0], [1, 12], [3, 16], [3, 28]], 40, (gl, u) => {
    gl.uniformMatrix4fv(u.u_vp, false, env.vp); gl.uniform3f(u.u_eye, 0, 0, 0); gl.uniform1f(u.u_toPc, 1); gl.uniform1f(u.u_expo, 1.2); gl.uniform1f(u.u_limit, 12);
    gl.uniform1f(u.u_dpr, 1); gl.uniform1f(u.u_maxPt, gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE)[1]); gl.uniform1f(u.u_sig, 0.5); gl.uniform1iv(u.u_skip, new Int32Array(16).fill(-1)); gl.uniform1f(u.u_dtYears, 0);
    lensU(gl, u, pk); gl.uniform1i(u.u_img, 0); gl.drawArrays(gl.POINTS, 0, STARS.length);
    if (pk.count > 0) { gl.uniform1i(u.u_img, 1); gl.drawArrays(gl.POINTS, 0, STARS.length); }
  });
  let maxErr = 0, found = 0, skipped = 0, missing = 0; const detail = [];
  for (const w of want) {
    if (want.some((o) => o !== w && Math.hypot(o.x - w.x, o.y - w.y) < 16) || w.x < 12 || w.y < 12 || w.x > W - 12 || w.y > H - 12) { skipped++; continue; }
    const R = 9, x0 = Math.round(w.x) - R, y0 = Math.round(w.y) - R; let mx = 0, sw = 0, sx = 0, sy = 0;
    for (let y = y0; y <= y0 + 2 * R; y++) for (let x = x0; x <= x0 + 2 * R; x++) mx = Math.max(mx, px[y * W + x]);
    if (mx < (env.ldr ? 0.05 : 0.02)) { missing++; detail.push(`star ${w.star} image ${w.k ? '-' : '+'} (mu ${w.mu.toFixed(2)}) not found near (${w.x.toFixed(1)}, ${w.y.toFixed(1)})`); continue; }
    for (let y = y0; y <= y0 + 2 * R; y++) for (let x = x0; x <= x0 + 2 * R; x++) { const wt = Math.max(0, px[y * W + x] - 0.5 * mx); sw += wt; sx += wt * (x + 0.5); sy += wt * (y + 0.5); }
    const e = Math.hypot(sx / sw - w.x, sy / sw - w.y); found++; maxErr = Math.max(maxErr, e);
    if (e > LIMIT_PX) detail.push(`star ${w.star} image ${w.k ? '-' : '+'} (beta ${w.beta.toFixed(2)} thetaE, mu ${w.mu.toFixed(2)}): at (${(sx / sw).toFixed(2)}, ${(sy / sw).toFixed(2)}), expected (${w.x.toFixed(2)}, ${w.y.toFixed(2)}), ${e.toFixed(2)} px`);
  }
  return { maxErr, pass: maxErr <= LIMIT_PX && !missing && found > 10, note: `${found} images measured (${want.filter((w) => !w.k).length} + and ${want.filter((w) => w.k).length} - expected, ${skipped} skipped as crowded or at the edge), ${missing} missing`, detail };
}
function checkerCase(env, item) {
  const a = 'float rho = length(uv);'; if (S.BB_FS.split(a).length !== 2) throw new Error('BB_FS changed: anchor missing');
  const fs = S.BB_FS.replace(a, `${a}\n  if (v_mode > 4.5) { vec2 cq = floor(uv*${CHECK_K}.0); vec3 cc = vec3(mod(cq.x + cq.y, 2.0));\n#ifdef LDR\n cc = srgb(tonemap(cc));\n#endif\n o = vec4(cc, 1.0); return; }`);
  const pk = L.packLenses([item], P), rec = L.lensParams(item, P), rho = L.rhoOf([0, 0, -DS], item.rel, rec.dir), scale = DS / P, r50 = 120 * scale, hs = 1.3 * (W / 2) * scale, d = new Float32Array(6 * 14);
  [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]].forEach(([cx, cy], i) => d.set([cx * hs, cy * hs, -DS, cx * hs / r50, cy * hs / r50, 1, 1, 1, 1, 5, rho, 0, 0, 0], i * 14));
  const px = runDraw(env, prog(env, S.BB_VS, fs, ['u_vp', 'u_k', 'u_dpr', ...S.LENS_FRAG_UNIFORMS]), d, [[3, 0], [2, 12], [4, 20], [1, 36], [4, 40]], 56, (gl, u) => { gl.uniformMatrix4fv(u.u_vp, false, env.vp); gl.uniform1f(u.u_k, 1); gl.uniform1f(u.u_dpr, 1); lensU(gl, u, pk); viewU(gl, u); gl.drawArrays(gl.TRIANGLES, 0, 6); });
  const thE = rec.thetaEInf * P, lo = Math.max(1.6 * rec.thetaC * P, 0.35 * thE);
  const uvOf = (x, y) => { const s = toScreen(L.inverseDirSum(pixelDir(x, y), [rec], [rho])); return s ? [((s[0] - W / 2) * scale) / r50, (-(s[1] - H / 2) * scale) / r50] : null; };
  let maxErr = 0, n = 0, bad = 0, worst = '';
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const th = Math.hypot(x + 0.5 - W / 2, y + 0.5 - H / 2); if (th < lo || th > 0.49 * W) continue;
    const c = uvOf(x, y), cx = uvOf(x + 0.5, y), cx2 = uvOf(x - 0.5, y), cy = uvOf(x, y + 0.5), cy2 = uvOf(x, y - 0.5); if (!c || !cx || !cx2 || !cy || !cy2) continue;
    n++; if (((Math.floor(c[0] * CHECK_K) + Math.floor(c[1] * CHECK_K)) & 1) === (px[y * W + x] > 0.5 ? 1 : 0)) continue;
    let e = Infinity; for (let k = 0; k < 2; k++) { const f = c[k] * CHECK_K; e = Math.min(e, Math.min(f - Math.floor(f), Math.floor(f) + 1 - f) / Math.max(Math.hypot((cx[k] - cx2[k]) * CHECK_K, (cy[k] - cy2[k]) * CHECK_K), 1e-9)); }
    bad++; if (e > maxErr) { maxErr = e; worst = `pixel (${x}, ${y}), theta ${(th / thE).toFixed(2)} theta_E`; }
  }
  return { maxErr, pass: maxErr <= LIMIT_PX, note: `${n} pixels compared, ${bad} differ (the worst is ${maxErr.toFixed(2)} px from a predicted edge: ${worst || 'none'})`, detail: [] };
}
function nebulaCase(env, item) {
  const pk = L.packLenses([item], P), rec = L.lensParams(item, P), rho = L.rhoOf([0, 0, -DS], item.rel, rec.dir), cx = W / 2 + 70, cy = H / 2 + 45, a = 190, d = new Float32Array(6 * 14);
  [[0, 0], [W, 0], [W, H], [0, 0], [W, H], [0, H]].forEach(([x, y], i) => d.set([x / W * 2 - 1, 1 - y / H * 2, (x - cx) / a, (y - cy) / a, 1, 1, 1, 1, 10, 0, rho, 0, 0, 0], i * 14));
  const px = runDraw(env, prog(env, S.NEBULA_VS, S.NEBULA_FS, ['u_k', 'u_dpr', ...S.LENS_FRAG_UNIFORMS]), d, [[2, 0], [2, 8], [4, 16], [2, 32], [4, 40]], 56, (gl, u) => { gl.uniform1f(u.u_k, 1); gl.uniform1f(u.u_dpr, 1); lensU(gl, u, pk); viewU(gl, u); gl.drawArrays(gl.TRIANGLES, 0, 6); });
  const lo = Math.max(1.6 * rec.thetaC * P, 0.35 * rec.thetaEInf * P), LINE = 2.5, rOf = (x, y) => { const s = toScreen(L.inverseDirSum(pixelDir(x, y), [rec], [rho])); return s ? Math.hypot((s[0] - cx) / a, (s[1] - cy) / a) : null; };
  let mx = 0, maxErr = 0, lit = 0, missed = 0, worst = '';
  for (let i = 0; i < px.length; i++) if (px[i] > mx) mx = px[i];
  for (let y = 2; y < H - 2; y++) for (let x = 2; x < W - 2; x++) {
    if (Math.hypot(x + 0.5 - W / 2, y + 0.5 - H / 2) < lo) continue;
    const r = rOf(x, y), rx = rOf(x + 0.5, y), rx2 = rOf(x - 0.5, y), ry = rOf(x, y + 0.5), ry2 = rOf(x, y - 0.5); if (r == null || rx == null || rx2 == null || ry == null || ry2 == null) continue;
    const g = Math.hypot(rx - rx2, ry - ry2), e = Math.abs(r - 1) / Math.max(g, 1e-9);
    if (px[y * W + x] > 0.4 * mx) { lit++; if (e > maxErr) { maxErr = e; worst = `pixel (${x}, ${y})`; } } else if (e < 0.35 && g < 0.05) missed++;
  }
  return { maxErr, pass: maxErr <= LINE && !missed && lit > 200, note: `${lit} lit pixels, farthest ${maxErr.toFixed(2)} px from the predicted ring (${worst || 'none'}; line allowance ${LINE} px), ${missed} predicted ring pixels not lit`, detail: [] };
}

const PROGS = [['star', S.STAR_VS, S.STAR_FS], ['sky', S.SKY_VS, S.SKY_FS], ['bb', S.BB_VS, S.BB_FS], ['nebula', S.NEBULA_VS, S.NEBULA_FS], ['galaxy', S.GALAXY_VS, S.GALAXY_FS], ['lens', S.LENS_VS, S.LENS_FS], ['point', S.POINT_VS, S.SPRITE_FS], ['line', S.LINE_VS, S.LINE_FS], ['body', S.BODY_VS, S.BODY_FS]];
const CASES = [['real, theta_E 80 px, no taper', () => lensItem('real', 80)], ['enlarged, theta_E 80 px, taper 3 to 6 theta_E', () => lensItem('enlarged', 80)], ['real, theta_E 150 px, no taper', () => lensItem('real', 150)]];
async function main() {
  const g0 = document.createElement('canvas').getContext('webgl2'), dbg = g0?.getExtension('WEBGL_debug_renderer_info');
  log(`WebGL: ${g0 ? g0.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : g0.RENDERER) : 'none'}\ncanvas ${W}x${H}, field ${(FOV * 180 / Math.PI).toFixed(0)} deg, ${P.toFixed(1)} px per radian, lens at ${DD}, sources at ${DS}\n`);
  for (const ldr of [false, true]) {
    const path = ldr ? 'LDR' : 'HDR', env = makeEnv(ldr);
    if (env.skip) { log(`[${path}] SKIP: ${env.skip}`, 'FAIL'); results.push({ path, name: 'setup', pass: false, note: env.skip }); continue; }
    const bad = []; for (const [n, vs, fs] of PROGS) try { makeProgram(env.gl, vs, fs, [], env.d); } catch (e) { bad.push(`${n}: ${e.message}`); }
    log(`[${path}] shaders compile: ${bad.length ? 'FAIL ' + bad.join(' | ') : 'PASS (9 programs)'}`, bad.length ? 'FAIL' : 'PASS'); results.push({ path, name: 'compile', pass: !bad.length, note: bad.join(' | ') });
    for (const [name, mk] of CASES) {
      const item = mk(), rec = L.lensParams(item, P); log(`[${path}] ${name}  (theta_E ${(rec.thetaEInf * P).toFixed(1)} px, theta_c ${(rec.thetaC * P).toFixed(1)} px)`);
      for (const [what, fn] of [['stars   ', starCase], ['checker ', checkerCase], ['outline ', nebulaCase]]) {
        if (what[0] === 'o' && name.startsWith('real, theta_E 150')) continue;
        let r; try { r = fn(env, item); } catch (e) { r = { pass: false, maxErr: NaN, note: 'error: ' + e.message, detail: [] }; }
        log(`  ${what} ${r.pass ? 'PASS' : 'FAIL'}  max error ${Number.isFinite(r.maxErr) ? r.maxErr.toFixed(3) : 'n/a'} px  ${r.note}`, r.pass ? 'PASS' : 'FAIL');
        for (const t of r.detail.slice(0, 6)) log('      ' + t);
        results.push({ path, name: `${name} / ${what.trim()}`, pass: r.pass, maxErr: r.maxErr, note: r.note });
      }
    }
    log('');
  }
  const failed = results.filter((r) => !r.pass).length;
  log(`${failed ? 'FAIL' : 'PASS'}: ${results.length - failed} of ${results.length} checks`, failed ? 'FAIL' : 'PASS');
  window.__lensCheck = { done: true, pass: !failed, results };
}
main().catch((e) => { log('FAIL: ' + e.message, 'FAIL'); console.error(e); window.__lensCheck = { done: true, pass: false, error: String(e?.message || e), results }; });
