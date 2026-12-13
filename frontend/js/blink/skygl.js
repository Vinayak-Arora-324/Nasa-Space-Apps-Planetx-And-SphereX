// SkyRenderer: WebGL2 bicubic float + vector glow sky renderer with Canvas2D fallback.
import { makeProgram } from './scene3d-gl.js';

const GROUND = [5, 7, 11], MID = [23, 26, 32], WHITE = [233, 230, 223], SQRT_2LN2x2 = 2.3548200450309493, STR_ID = { linear: 0, asinh: 1, log: 2 };
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v), mix3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const pair = (x, y) => { const r = [x, y]; r.x = x; r.y = y; return r; };
const glowKey = (g) => (g.vs != null ? `${g.id}~${g.vs}~${g.minSnr || 0}~${g.match || 0}` : String(g.id));

export const mitchell = (x, B = 1 / 3, C = 1 / 3) => ((x = Math.abs(x)) < 1 ? ((12 - 9 * B - 6 * C) * x ** 3 + (-18 + 12 * B + 6 * C) * x * x + 6 - 2 * B) / 6 : x < 2 ? ((-B - 6 * C) * x ** 3 + (6 * B + 30 * C) * x * x + (-12 * B - 48 * C) * x + 8 * B + 24 * C) / 6 : 0);
export const STRETCH_FN = { linear: (t) => t, asinh: (t) => Math.asinh(t * 10) / Math.asinh(10), log: (t) => Math.log10(1 + 999 * t) / 3 };
export const mapValue = (x, lo, hi, sym, stretch = 'linear') => { const f = STRETCH_FN[stretch] || STRETCH_FN.linear; return sym ? 0.5 + 0.5 * Math.sign(x) * f(clamp01(Math.abs(x) / (hi || 1e-9))) : f(clamp01((x - lo) / ((hi - lo) || 1e-9))); };
export const colorOf = (s, sym) => (!sym ? mix3(GROUND, WHITE, s) : s < 0.5 ? mix3(GROUND, MID, s * 2) : mix3(MID, WHITE, (s - 0.5) * 2));
export const symLimit = (lim) => (lim && Number.isFinite(lim.sym) ? lim.sym : !lim ? 1 : lim.lo < 0 && lim.hi > 0 ? Math.max(-lim.lo, lim.hi) : Math.max(Math.abs(lim.hi - lim.lo) * 0.5, 1e-9));
export const GLOW_DEFAULTS = { min: 1.0, k: 1.0, floorLog: -0.5, maxDecades: 4.5, cut: 8, psf: 1.0, halo: 0.9, rangeMul: 3, beta: 2.5 };
export const glowIntensity = (amp, range, stretch = 'asinh', halo = 0) => { const f = STRETCH_FN[stretch] || STRETCH_FN.linear, r = Math.abs(amp) / (range || 1e-9); return Math.sign(amp) * (f(clamp01(r)) + (r > 1 ? halo * Math.log10(r) : 0)); };
export const glowSigmaCss = (flux, p = GLOW_DEFAULTS) => Math.hypot(p.min, p.k * Math.min(p.maxDecades, Math.max(0, Math.log10(Math.max(flux, 1e-3)) - p.floorLog)));
export const glowSigmas = (src, ppd, p = GLOW_DEFAULTS) => { const ext = src.kind === 'extended', core = ext ? p.min : glowSigmaCss(src.flux, p), e = ((ext ? (src.fwhm || 2) : (src.fwhm || 0) * p.psf) * ppd) / SQRT_2LN2x2; return [Math.hypot(core, (src.sx || 0) * ppd, e), Math.hypot(core, (src.sy || 0) * ppd, e)]; };
export const viewToScreen = (v, w, h, x, y) => [w / 2 + (x - v.cx) * v.pxPerData, h / 2 + (y - v.cy) * v.pxPerData];
export const viewToData = (v, w, h, sx, sy) => [v.cx + (sx - w / 2) / v.pxPerData, v.cy + (sy - h / 2) / v.pxPerData];
export const fitView = (npix, w, h, cover = true) => ({ cx: (npix - 1) / 2, cy: (npix - 1) / 2, pxPerData: (cover ? Math.max : Math.min)(w / npix, h / npix) });
export const trailWeight = (age) => (age <= 0 ? 1 : Math.max(0.3, 0.75 * 0.94 ** (age - 1)));

// ---- shaders ----
const STRETCH_GLSL = `float asinh10(float t){ float x=10.0*t; return log(x+sqrt(x*x+1.0))*${(1 / Math.asinh(10)).toFixed(10)}; }
float stretchF(float t){ return u_str<0.5?t:u_str<1.5?asinh10(t):log(1.0+999.0*t)*0.14476482730108395; }`;
const FS_QUAD_VS = '#version 300 es\nvoid main(){ vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2)); gl_Position=vec4(p*2.0-1.0,0.0,1.0); }';
const NANF = 'bool isnanf(float v){ return (floatBitsToUint(v)&0x7fffffffu)>0x7f800000u; }';
const BG_FS = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D;
uniform sampler2D u_a,u_b,u_c,u_d; uniform float u_wa,u_wb,u_n,u_base,u_diff,u_trail,u_fadeOn; uniform vec3 u_view; uniform vec2 u_dev,u_fade; out vec4 o;
${NANF}
float mitch(float x){ x=abs(x); return x<1.0?(7.0*x*x*x-12.0*x*x+16.0/3.0)/6.0:x<2.0?(-7.0/3.0*x*x*x+12.0*x*x-20.0*x+32.0/3.0)/6.0:0.0; }
float bicubic(sampler2D s,vec2 p,out bool valid){
  vec2 i0=floor(p),f=p-i0; float wx[4],wy[4],sum=0.0,wf=0.0;
  for(int k=0;k<4;k++){ wx[k]=mitch(float(k-1)-f.x); wy[k]=mitch(float(k-1)-f.y); }
  for(int j=0;j<4;j++){ int iy=int(i0.y)+j-1; for(int i=0;i<4;i++){ int ix=int(i0.x)+i-1;
    if(ix<0||iy<0||ix>=int(u_n)||iy>=int(u_n)) continue;
    float v=texelFetch(s,ivec2(ix,iy),0).r; if(isnanf(v)) continue; float w=wx[i]*wy[j]; sum+=w*v; wf+=w; } }
  valid=wf>0.5&&p.x>-0.5&&p.y>-0.5&&p.x<u_n-0.5&&p.y<u_n-0.5; return valid?sum/wf:0.0;
}
float sampleAA(sampler2D s,vec2 p,out bool valid){
  float pps=u_view.z; int N=pps<0.5?3:(pps<0.8?2:1); if(N==1) return bicubic(s,p,valid);
  float acc=0.0,cnt=0.0,tot=0.0;
  for(int j=0;j<3;j++) for(int i=0;i<3;i++){ if(i>=N||j>=N) continue; bool v; float x=bicubic(s,p+((vec2(float(i),float(j))+0.5)/float(N)-0.5)/pps,v); tot+=1.0; if(v){ acc+=x; cnt+=1.0; } }
  valid=cnt*2.0>tot; return valid?acc/cnt:0.0;
}
void main(){
  vec2 p=vec2(u_view.x+(gl_FragCoord.x-0.5*u_dev.x)/u_view.z,u_view.y+(0.5*u_dev.y-gl_FragCoord.y)/u_view.z);
  bool va=false,vb=false; float a=0.0,b=0.0;
  if(u_fadeOn>0.5){
    bool vm=false,vr=false; float am=0.0,ar=0.0;
    if(u_wa!=0.0){ am=sampleAA(u_a,p,vm); ar=sampleAA(u_c,p,vr); va=vm||vr; a=(vm&&vr)?mix(am,ar,u_fade.x):(vm?am:ar); }
    if(u_wb!=0.0){ am=sampleAA(u_b,p,vm); ar=sampleAA(u_d,p,vr); vb=vm||vr; b=(vm&&vr)?mix(am,ar,u_fade.y):(vm?am:ar); }
  } else { if(u_wa!=0.0) a=sampleAA(u_a,p,va); if(u_wb!=0.0) b=sampleAA(u_b,p,vb); }
  float r=0.0,g=0.0,tb=0.0;
  if(u_diff>0.5){ if(va&&vb){ r=u_wa*a+u_wb*b; g=1.0; } }
  else { float ws=(va?u_wa:0.0)+(vb?u_wb:0.0); if(ws>1e-4){ r=((va?u_wa*a:0.0)+(vb?u_wb*b:0.0))/ws-u_base; g=1.0; } }
  if(u_trail>0.5){ bool vc,vd; float c=sampleAA(u_c,p,vc),dd=sampleAA(u_d,p,vd); tb=max((vc?c:0.0)-(vd?dd:0.0),0.0); }
  o=vec4(r,g,0.0,tb);
}`;
const GLOW_VS = `#version 300 es
precision highp float; layout(location=0) in vec4 i_a; layout(location=1) in vec4 i_b;
uniform vec3 u_view; uniform vec2 u_dev; uniform float u_dpr,u_w,u_str; uniform vec4 u_gp,u_gd; out vec2 v_off,v_sig; out float v_amp;
${STRETCH_GLSL}
void main(){
  float pps=u_view.z/u_dpr,d=clamp(log(max(i_a.w,1e-3))*0.4342944819-u_gp.z,0.0,u_gp.w); bool ext=i_b.w>0.5;
  float core=ext?u_gp.x:length(vec2(u_gp.x,u_gp.y*d)),e=i_b.z*pps/2.35482*(ext?1.0:u_gd.z);
  vec2 sg=sqrt(vec2(core*core+e*e)+(i_b.xy*pps)*(i_b.xy*pps)),off=(vec2(float(gl_VertexID&1),float((gl_VertexID>>1)&1))*2.0-1.0)*sg*u_gd.w;
  vec2 dev=vec2(0.5*u_dev.x+(i_a.x-u_view.x)*u_view.z,0.5*u_dev.y+(i_a.y-u_view.y)*u_view.z)+off*u_dpr;
  gl_Position=vec4(dev.x/u_dev.x*2.0-1.0,1.0-dev.y/u_dev.y*2.0,0.0,1.0);
  float r=abs(i_a.z)/u_gd.x; v_off=off; v_sig=sg; v_amp=sign(i_a.z)*(stretchF(clamp(r,0.0,1.0))+u_gd.y*log(max(r,1.0))*0.4342944819)*u_w;
}`;
const GLOW_FS = `#version 300 es
precision highp float; in vec2 v_off,v_sig; in float v_amp; uniform float u_cut,u_beta; out vec4 o;
void main(){ vec2 q=v_off/v_sig; float edge=pow(1.0+u_cut*u_cut/(2.0*u_beta),-u_beta); o=vec4(0.0,0.0,v_amp*max(pow(1.0+dot(q,q)/(2.0*u_beta),-u_beta)-edge,0.0)/(1.0-edge),0.0); }`;
const ACC_FS = `#version 300 es
precision highp float; precision highp sampler2D; uniform sampler2D u_acc,u_frame; uniform float u_first; out vec4 o; ${NANF}
void main(){ ivec2 c=ivec2(gl_FragCoord.xy); float b=texelFetch(u_frame,c,0).r,a=u_first>0.5?b:texelFetch(u_acc,c,0).r; o=vec4(isnanf(a)?b:(isnanf(b)?a:max(a,b)),0.0,0.0,1.0); }`;
const FINAL_FS = `#version 300 es
precision highp float; precision highp sampler2D; uniform sampler2D u_data; uniform float u_lo,u_hi,u_base,u_sym,u_str; uniform vec3 u_tint; out vec4 o;
const vec3 GROUND=vec3(${GROUND.map((v) => (v / 255).toFixed(6))}),MID=vec3(${MID.map((v) => (v / 255).toFixed(6))}),WHITE=vec3(${WHITE.map((v) => (v / 255).toFixed(6))});
${STRETCH_GLSL}
float map(float x){ return u_sym>0.5?0.5+0.5*sign(x)*stretchF(clamp(abs(x)/u_hi,0.0,1.0)):stretchF(clamp((x-u_lo)/(u_hi-u_lo),0.0,1.0)); }
vec3 cmap(float s){ return u_sym<0.5?mix(GROUND,WHITE,s):(s<0.5?mix(GROUND,MID,s*2.0):mix(MID,WHITE,(s-0.5)*2.0)); }
void main(){
  vec4 d=texelFetch(u_data,ivec2(gl_FragCoord.xy),0); bool valid=d.g>0.5; float xb=valid?d.r+u_base:(u_sym>0.5?0.0:u_lo),sB=map(xb);
  vec3 col=(valid?cmap(sB):GROUND)+(WHITE-GROUND)*u_tint*d.b*(u_sym>0.5?0.5:1.0);
  if(d.a>0.0) col+=(WHITE-GROUND)*u_tint*(map(xb+d.a)-sB);
  o=vec4(clamp(col+(fract(sin(dot(gl_FragCoord.xy,vec2(12.9898,78.233)))*43758.5453)-0.5)/255.0,0.0,1.0),1.0);
}`;

// ---- GL backend ----
class GLBackend {
  constructor(canvas, owner) {
    this.owner = owner; this.canvas = canvas; this.name = 'webgl2';
    const gl = this.gl = canvas.getContext('webgl2', { alpha: false, antialias: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    if (!gl) throw new Error('no webgl2');
    if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('no EXT_color_buffer_float');
    this.bg = makeProgram(gl, FS_QUAD_VS, BG_FS, ['u_a', 'u_b', 'u_c', 'u_d', 'u_wa', 'u_wb', 'u_n', 'u_base', 'u_diff', 'u_trail', 'u_fadeOn', 'u_fade', 'u_view', 'u_dev']);
    this.glw = makeProgram(gl, GLOW_VS, GLOW_FS, ['u_view', 'u_dev', 'u_dpr', 'u_w', 'u_gp', 'u_gd', 'u_cut', 'u_beta', 'u_str']);
    this.accP = makeProgram(gl, FS_QUAD_VS, ACC_FS, ['u_acc', 'u_frame', 'u_first']);
    this.fin = makeProgram(gl, FS_QUAD_VS, FINAL_FS, ['u_data', 'u_lo', 'u_hi', 'u_base', 'u_sym', 'u_str', 'u_tint']);
    gl.useProgram(this.bg.p); ['u_a', 'u_b', 'u_c', 'u_d'].forEach((k, i) => gl.uniform1i(this.bg.u[k], i));
    gl.useProgram(this.accP.p); gl.uniform1i(this.accP.u.u_acc, 0); gl.uniform1i(this.accP.u.u_frame, 1);
    gl.useProgram(this.fin.p); gl.uniform1i(this.fin.u.u_data, 0);
    this.emptyVao = gl.createVertexArray(); this.tex = new Map(); this.glow = new Map(); this.acc = new Map(); this.data = null; this.dw = this.dh = 0;
  }
  _tex2d(fmt, w, h, arr) {
    const gl = this.gl, t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texStorage2D(gl.TEXTURE_2D, 1, fmt, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (arr) { gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RED, gl.FLOAT, arr); }
    return t;
  }
  _fbo(t) { const gl = this.gl, f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0); return f; }
  resize(w, h) {
    if (this.data && this.dw === w && this.dh === h) return;
    if (this.data) { this.gl.deleteTexture(this.data.t); this.gl.deleteFramebuffer(this.data.f); }
    const t = this._tex2d(this.gl.RGBA16F, w, h); this.data = { t, f: this._fbo(t) }; this.dw = w; this.dh = h;
  }
  _evict(map, cap, protect, free) { if (map.size >= cap) for (const k of map.keys()) if (!protect?.has(k)) { free(k); if (map.size < cap) break; } }
  getTex(id, plane, protect) {
    const key = id + '\u0000' + plane, hit = this.tex.get(key);
    if (hit) { this.tex.delete(key); this.tex.set(key, hit); return hit; }
    const fr = this.owner.frames.get(id), arr = fr && (fr[plane] || this.owner.derived(id, plane)), n = this.owner.npix;
    if (!arr || arr.length < n * n) return null;
    this._evict(this.tex, this.owner.cacheFrames * 3, protect, (k) => { this.gl.deleteTexture(this.tex.get(k)); this.tex.delete(k); });
    const t = this._tex2d(this.gl.R32F, n, n, arr); this.tex.set(key, t); return t;
  }
  getGlow(spec, protectIds) {
    const id = glowKey(spec), hit = this.glow.get(id); if (!this.owner.frames.get(spec.id)) return null;
    if (hit) { this.glow.delete(id); this.glow.set(id, hit); return hit; }
    const inst = this.owner.instances(spec.id, spec.vs, spec.minSnr, spec.match); if (!inst?.count) return null;
    this._evict(this.glow, this.owner.cacheFrames, protectIds, (k) => this.freeGlow(k));
    const gl = this.gl, buf = gl.createBuffer(), vao = gl.createVertexArray();
    gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, inst.data, gl.STATIC_DRAW);
    for (let k = 0; k < 2; k++) { gl.enableVertexAttribArray(k); gl.vertexAttribPointer(k, 4, gl.FLOAT, false, 32, k * 16); gl.vertexAttribDivisor(k, 1); }
    gl.bindVertexArray(null);
    const g = { vao, buf, count: inst.count }; this.glow.set(id, g); return g;
  }
  freeGlow(id) { const g = this.glow.get(id); if (g) { this.gl.deleteBuffer(g.buf); this.gl.deleteVertexArray(g.vao); this.glow.delete(id); } }
  dropFrame(id) {
    for (const k of [...this.tex.keys()]) if (k.startsWith(id + '\u0000')) { this.gl.deleteTexture(this.tex.get(k)); this.tex.delete(k); }
    for (const k of [...this.glow.keys()]) if (k === id || k.startsWith(id + '~') || k.endsWith('~' + id) || k.includes('~' + id + '~')) this.freeGlow(k);
    this.invalidateTrail(id);
  }
  invalidateTrail(id) { for (const c of this.acc.values()) if (id == null || c.ids.includes(id)) { c.ids = []; c.has = false; } }
  resetGrid() {
    for (const t of this.tex.values()) this.gl.deleteTexture(t); this.tex.clear();
    for (const id of [...this.glow.keys()]) this.freeGlow(id);
    for (const c of this.acc.values()) { c.tex.forEach((t) => this.gl.deleteTexture(t)); c.fbo.forEach((f) => this.gl.deleteFramebuffer(f)); }
    this.acc.clear();
  }
  accumulate(plane, ids, protect) {
    const gl = this.gl, n = this.owner.npix;
    let c = this.acc.get(plane);
    if (!c) { const t0 = this._tex2d(gl.R32F, n, n), t1 = this._tex2d(gl.R32F, n, n); c = { tex: [t0, t1], fbo: [this._fbo(t0), this._fbo(t1)], cur: 0, ids: [], has: false }; this.acc.set(plane, c); }
    let start = c.ids.length;
    if (!(ids.length >= start && c.ids.every((v, i) => v === ids[i]))) { c.ids = []; c.has = false; start = 0; }
    if (start < ids.length) {
      gl.useProgram(this.accP.p); gl.bindVertexArray(this.emptyVao); gl.disable(gl.BLEND); gl.viewport(0, 0, n, n); gl.colorMask(true, true, true, true);
      for (let i = start; i < ids.length; i++) {
        const ft = this.getTex(ids[i], plane, protect); c.ids.push(ids[i]); if (!ft) continue;
        const dst = 1 - c.cur; gl.bindFramebuffer(gl.FRAMEBUFFER, c.fbo[dst]);
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, c.tex[c.cur]); gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, ft);
        gl.uniform1f(this.accP.u.u_first, c.has ? 0 : 1); gl.drawArrays(gl.TRIANGLES, 0, 3); c.cur = dst; c.has = true;
      }
    }
    return c.has ? c.tex[c.cur] : null;
  }
  render(plan) {
    const gl = this.gl, { w, h } = plan.css, W = this.canvas.width, H = this.canvas.height, bg = plan.bg, view = plan.view, ppsDev = view.pxPerData * (W / w);
    this.resize(W, H);
    const protect = new Set([bg.a, bg.b].filter((id) => id != null).map((id) => id + '\u0000' + plan.plane)), protectIds = new Set(plan.glows.map(glowKey));
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.data.f); gl.viewport(0, 0, W, H); gl.disable(gl.BLEND); gl.colorMask(true, true, true, true); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    let tA = bg.a != null ? this.getTex(bg.a, plan.plane, protect) : null, tB = null, tC = null, tD = null, wa = bg.wa, wb = bg.wb, fa = 0, fb = 0;
    const fade = (bg.type === 'single' || bg.type === 'blend') && (bg.fa > 0 || bg.fb > 0);
    if (fade) { protect.add(bg.a + '\u0000img'); if (bg.b != null) protect.add(bg.b + '\u0000img'); tC = this.getTex(bg.a, 'img', protect); tD = bg.b != null ? this.getTex(bg.b, 'img', protect) : null; fa = bg.fa; fb = bg.fb; }
    if (bg.type === 'trail') { protect.add(bg.a + '\u0000' + bg.resid); tC = this.accumulate(bg.resid, bg.trail, protect); tD = this.getTex(bg.a, bg.resid, protect); wa = 1; wb = 0; }
    else tB = bg.b != null ? this.getTex(bg.b, plan.plane, protect) : null;
    if (!tA && tB) { tA = tB; wa = wb; wb = 0; [tC, tD] = [tD, tC]; [fa, fb] = [fb, fa]; if (bg.type === 'diff') tA = null; }
    if (fade && !tA && tC) tA = tC;
    if (tA) {
      const { p, u } = this.bg; gl.useProgram(p); gl.bindVertexArray(this.emptyVao);
      [tA, tB || tA, tC || tA, tD || tA].forEach((t, i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t); });
      gl.uniform1f(u.u_trail, !fade && tC && tD ? 1 : 0); gl.uniform1f(u.u_fadeOn, fade ? 1 : 0); gl.uniform2f(u.u_fade, fa, fb);
      gl.uniform1f(u.u_wa, wa); gl.uniform1f(u.u_wb, tB ? wb : 0); gl.uniform1f(u.u_n, this.owner.npix);
      gl.uniform1f(u.u_base, plan.base); gl.uniform1f(u.u_diff, bg.type === 'diff' ? 1 : 0); gl.uniform3f(u.u_view, view.cx, view.cy, ppsDev); gl.uniform2f(u.u_dev, W, H);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    const strId = STR_ID[plan.stretch] ?? 0;
    if (plan.glows.length) {
      const { p, u } = this.glw, gp = this.owner.glowParams;
      gl.useProgram(p); gl.colorMask(false, false, true, false); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.blendEquation(plan.glowMax ? gl.MAX : gl.FUNC_ADD);
      gl.uniform3f(u.u_view, view.cx, view.cy, ppsDev); gl.uniform2f(u.u_dev, W, H); gl.uniform1f(u.u_dpr, W / w);
      gl.uniform4f(u.u_gp, gp.min, gp.k, gp.floorLog, gp.maxDecades); gl.uniform1f(u.u_cut, gp.cut); gl.uniform4f(u.u_gd, plan.glowRange, gp.halo, gp.psf, gp.cut); gl.uniform1f(u.u_beta, gp.beta); gl.uniform1f(u.u_str, strId);
      for (const g of plan.glows) { const buf = this.getGlow(g, protectIds); if (buf) { gl.uniform1f(u.u_w, g.w); gl.bindVertexArray(buf.vao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, buf.count); } }
      gl.bindVertexArray(null); gl.blendEquation(gl.FUNC_ADD); gl.disable(gl.BLEND); gl.colorMask(true, true, true, true);
    }
    const { p, u } = this.fin; gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, W, H); gl.useProgram(p); gl.bindVertexArray(this.emptyVao);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.data.t);
    gl.uniform1f(u.u_lo, plan.lim.lo); gl.uniform1f(u.u_hi, plan.lim.hi); gl.uniform1f(u.u_base, plan.base); gl.uniform1f(u.u_sym, plan.sym ? 1 : 0); gl.uniform1f(u.u_str, strId); gl.uniform3f(u.u_tint, ...plan.tint);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}

// ---- Canvas2D backend ----
class C2DBackend {
  constructor(canvas, owner) {
    this.owner = owner; this.canvas = canvas; this.name = 'canvas2d'; this.ctx = canvas.getContext('2d', { alpha: false });
    if (!this.ctx) throw new Error('no 2d context');
    this.off = document.createElement('canvas'); this.octx = null; this._id = null; this.trail = { plane: '', ids: [], acc: null };
  }
  resize() {}
  dropFrame(id) { this.invalidateTrail(id); }
  invalidateTrail(id) { if (id == null || this.trail.ids.includes(id)) { this.trail.ids = []; this.trail.acc = null; } }
  resetGrid() { this.trail.ids = []; this.trail.acc = null; this._id = null; }
  combine(plan) {
    const N = this.owner.npix ** 2, own = this.owner, bg = plan.bg, get = (id, pl = plan.plane) => { const a = own.frames.get(id)?.[pl]; return a && a.length >= N ? a : null; };
    if (bg.type === 'trail') {
      const t = this.trail, rp = bg.resid, dget = (id) => own.derived(id, rp);
      if (t.plane !== rp || !(bg.trail.length >= t.ids.length && t.ids.every((v, i) => v === bg.trail[i]))) { t.plane = rp; t.ids = []; t.acc = null; }
      for (let i = t.ids.length; i < bg.trail.length; i++) {
        t.ids.push(bg.trail[i]); const a = dget(bg.trail[i]); if (!a) continue;
        if (!t.acc) t.acc = Float32Array.from(a); else { const o = t.acc; for (let k = 0; k < N; k++) if (a[k] > o[k]) o[k] = a[k]; }
      }
      const cur = get(bg.a), cr = dget(bg.a); if (!cur || !t.acc || !cr) return cur;
      const out = Float32Array.from(cur); for (let k = 0; k < N; k++) { const d = t.acc[k] - cr[k]; if (d > 0 && out[k] === out[k]) out[k] += d; }
      return out;
    }
    const fadeOn = bg.type === 'single' || bg.type === 'blend';
    const slot = (id, f) => {
      const M = id != null ? get(id) : null; if (!(fadeOn && f > 0)) return M;
      const R = get(id, 'img'); if (!R || !M) return M || R;
      const out = new Float32Array(N); for (let k = 0; k < N; k++) { const m = M[k], r = R[k]; out[k] = m !== m ? r : (r !== r ? m : (1 - f) * m + f * r); } return out;
    };
    const A = slot(bg.a, bg.fa), B = slot(bg.b, bg.fb);
    if (!A && !B) return null;
    if (bg.type === 'single' || !B || !A) return A || (bg.type === 'diff' ? null : B);
    const out = new Float32Array(N), { wa, wb } = bg;
    if (bg.type === 'diff') { for (let k = 0; k < N; k++) out[k] = wa * A[k] + wb * B[k]; return out; }
    for (let k = 0; k < N; k++) { const a = A[k], b = B[k]; out[k] = a !== a ? (b !== b ? NaN : b) : (b !== b ? a : wa * a + wb * b); }
    return out;
  }
  colourise(vals, plan) {
    const n = this.owner.npix, off = this.off; if (off.width !== n || off.height !== n) { off.width = off.height = n; this._id = null; }
    const c = this.octx || (this.octx = off.getContext('2d')), id = this._id || (this._id = c.createImageData(n, n)), d = id.data;
    const { lo, hi } = plan.lim, sym = plan.sym, fn = STRETCH_FN[plan.stretch] || STRETCH_FN.linear, inv = 1 / ((sym ? hi : hi - lo) || 1e-9);
    const [g0, g1, g2] = GROUND, [m0, m1, m2] = MID, [w0, w1, w2] = WHITE;
    for (let k = 0, N = n * n; k < N; k++) {
      const v = vals ? vals[k] : NaN, o = k * 4; d[o + 3] = 255;
      if (v !== v) { d[o] = g0; d[o + 1] = g1; d[o + 2] = g2; continue; }
      if (!sym) { const s = fn(clamp01((v - lo) * inv)); d[o] = g0 + (w0 - g0) * s; d[o + 1] = g1 + (w1 - g1) * s; d[o + 2] = g2 + (w2 - g2) * s; }
      else { const u = fn(clamp01(Math.abs(v) * inv)); if (v < 0) { const t = 1 - u; d[o] = g0 + (m0 - g0) * t; d[o + 1] = g1 + (m1 - g1) * t; d[o + 2] = g2 + (m2 - g2) * t; } else { d[o] = m0 + (w0 - m0) * u; d[o + 1] = m1 + (w1 - m1) * u; d[o + 2] = m2 + (w2 - m2) * u; } }
    }
    c.putImageData(id, 0, 0);
  }
  render(plan) {
    const ctx = this.ctx, { w, h } = plan.css, view = plan.view, n = this.owner.npix;
    ctx.setTransform(this.canvas.width / w, 0, 0, this.canvas.height / h, 0, 0);
    ctx.globalCompositeOperation = 'source-over'; ctx.fillStyle = `rgb(${GROUND})`; ctx.fillRect(0, 0, w, h);
    const vals = this.combine(plan);
    if (vals) { this.colourise(vals, plan); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high'; const [x0, y0] = viewToScreen(view, w, h, -0.5, -0.5); ctx.drawImage(this.off, x0, y0, view.pxPerData * n, view.pxPerData * n); }
    const range = plan.glowRange, gp = this.owner.glowParams, posCol = [0, 1, 2].map((k) => Math.round(GROUND[k] + (WHITE[k] - GROUND[k]) * plan.tint[k]));
    for (const g of plan.glows) {
      const inst = this.owner.frames.get(g.id); if (!inst) continue;
      for (const s of this.owner.filtered(g.id, g.vs, g.minSnr, g.match)) {
        if (!Number.isFinite(s.x) || !Number.isFinite(s.y)) continue;
        const amp = this.owner.ampOf(s, inst.psfFwhmPx) * g.w, u = Math.min(1, Math.abs(glowIntensity(amp, range, plan.stretch, gp.halo))); if (u < 0.004) continue;
        const [sx, sy] = viewToScreen(view, w, h, s.x, s.y), [gx, gy] = glowSigmas({ ...s, fwhm: s.fwhm || inst.psfFwhmPx }, view.pxPerData, gp), M = gp.cut * Math.max(gx, gy);
        if (sx < -M || sy < -M || sx > w + M || sy > h + M) continue;
        const neg = amp < 0, col = neg ? GROUND : posCol;
        ctx.save(); ctx.translate(sx, sy); ctx.scale(gx / Math.max(gx, gy), gy / Math.max(gx, gy));
        const gr = ctx.createRadialGradient(0, 0, 0, 0, 0, M);
        for (let q = 0; q <= 8; q++) { const f = q / 8; gr.addColorStop(f, `rgba(${col[0]},${col[1]},${col[2]},${(u * Math.exp(-0.5 * (f * gp.cut) ** 2)).toFixed(4)})`); }
        ctx.globalCompositeOperation = neg ? 'source-over' : 'lighter'; ctx.fillStyle = gr; ctx.beginPath(); ctx.arc(0, 0, M, 0, Math.PI * 2); ctx.fill(); ctx.restore();
      }
    }
    ctx.globalCompositeOperation = 'source-over';
  }
}

// ---- SkyRenderer ----
export class SkyRenderer {
  constructor(canvas, opts = {}) {
    Object.assign(this, { canvas, npix: 0, frames: new Map(), view: { cx: 0, cy: 0, pxPerData: 1 }, cacheFrames: opts.cacheFrames || 64, glowParams: { ...GLOW_DEFAULTS, ...(opts.glow || {}) }, fadeMs: opts.fadeMs ?? 600, now: opts.now || (() => (typeof performance !== 'undefined' ? performance.now() : Date.now())), _inst: new Map(), cssW: 1, cssH: 1, dpr: 1, backend: null });
    if (!opts.fallback) try { this.backend = new GLBackend(canvas, this); } catch (e) { if (!/^no /.test(e.message)) console.warn('skygl: WebGL2 failed, using Canvas2D', e); }
    if (!this.backend) this.backend = new C2DBackend(canvas, this);
    this.resize();
  }
  static webglSupported() { try { const gl = document.createElement('canvas').getContext('webgl2'); return !!(gl && gl.getExtension('EXT_color_buffer_float')); } catch { return false; } }
  get backendName() { return this.backend.name; }
  resize() {
    const c = this.canvas, dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    this.cssW = c.clientWidth || c.width || 1; this.cssH = c.clientHeight || c.height || 1; this.dpr = dpr;
    const W = Math.max(1, Math.round(this.cssW * dpr)), H = Math.max(1, Math.round(this.cssH * dpr));
    if (c.width !== W) c.width = W; if (c.height !== H) c.height = H;
  }
  setGrid(npix) { if (npix !== this.npix) { this.npix = npix; this._inst.clear(); this.backend.resetGrid(); } }
  setFrame(id, d) {
    if (this.frames.has(id)) this.backend.dropFrame(id); this._dropInst(id);
    this.frames.set(id, { img: d.img || null, background: d.background || null, leftover: d.leftover || null, sources: d.sources || [], psfFwhmPx: d.psfFwhmPx || 1.9, noise: d.noise || 0 });
    if (!this.npix) { const a = d.img || d.background || d.leftover; if (a) this.setGrid(Math.round(Math.sqrt(a.length))); }
  }
  setModel(id, { background, leftover, sources, psfFwhmPx, noise } = {}, { fade = true } = {}) {
    const f = this.frames.get(id); if (!f) return false;
    f.background = background || null; if (leftover) f.leftover = leftover; f.sources = sources || []; f.psfFwhmPx = psfFwhmPx || f.psfFwhmPx || 1.9; f.noise = noise ?? f.noise ?? 0;
    delete f.residRaw; delete f.residLeft; this.backend.dropFrame(id); this._dropInst(id);
    if (fade) f.fadeStart = this.now(); else delete f.fadeStart; return true;
  }
  modelMix(id) { const f = this.frames.get(id); if (!f || f.fadeStart == null) return 1; const m = this.fadeMs > 0 ? clamp01((this.now() - f.fadeStart) / this.fadeMs) : 1; if (m >= 1) delete f.fadeStart; return m; }
  get fading() { const t = this.now(); for (const f of this.frames.values()) if (f.fadeStart != null && this.fadeMs > 0 && t - f.fadeStart < this.fadeMs) return true; return false; }
  dropFrame(id) { this.backend.dropFrame(id); this.frames.delete(id); this._dropInst(id); }
  _dropInst(id) { for (const k of [...this._inst.keys()]) if (k === id || String(k).startsWith(id + '~') || String(k).includes('~' + id + '~')) this._inst.delete(k); }
  derived(id, plane) {
    const f = this.frames.get(id); if (!f) return null; if (f[plane]) return f[plane];
    const src = plane === 'residRaw' ? f.img : plane === 'residLeft' ? f.leftover : null; if (!src) return null;
    const sub = plane === 'residRaw' ? f.background : null, thr = 2.5 * (f.noise || 0), n = this.npix, out = new Float32Array(src.length), r = new Float32Array(src.length), w = new Float32Array(9);
    for (let k = 0; k < src.length; k++) { const v = src[k] - (sub ? sub[k] : 0); r[k] = v === v ? v : 0; }
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      let c = 0;
      for (let dy = -1; dy <= 1; dy++) { const yy = y + dy; if (yy < 0 || yy >= n) continue; for (let dx = -1; dx <= 1; dx++) { const xx = x + dx; if (xx < 0 || xx >= n) continue; const v = r[yy * n + xx]; let j = c++; while (j > 0 && w[j - 1] > v) { w[j] = w[j - 1]; j--; } w[j] = v; } }
      const v = w[c >> 1] - thr; out[y * n + x] = v > 0 ? v : 0;
    }
    return (f[plane] = out);
  }
  hasFrame(id) { return this.frames.has(id); }
  setView(v) { Object.assign(this.view, v); }
  getView() { return { ...this.view }; }
  fit(cover = true) { Object.assign(this.view, fitView(this.npix || 1, this.cssW, this.cssH, cover)); }
  toScreen(x, y) { const r = viewToScreen(this.view, this.cssW, this.cssH, x, y); return pair(r[0], r[1]); }
  toData(sx, sy) { const r = viewToData(this.view, this.cssW, this.cssH, sx, sy); return pair(r[0], r[1]); }
  ampOf(s, psf = 1.9) { if (Number.isFinite(s.amp)) return s.amp; const sg = psf / SQRT_2LN2x2; return (s.flux || 0) / (2 * Math.PI * sg * sg); }
  filtered(id, vs, minSnr = 0, match = 1.6) {
    match ||= 1.6; const f = this.frames.get(id); if (!f) return [];
    const all = (f.sources || []).filter((s) => Number.isFinite(s.x) && Number.isFinite(s.y)); if (vs == null) return all;
    const o = this.frames.get(vs); if (!o) return all.filter((s) => (s.snr || 0) >= minSnr);
    const cell = Math.max(2, match), grid = new Map(), key = (i, j) => i * 100003 + j;
    for (const q of o.sources || []) if (Number.isFinite(q.x)) { const k = key(Math.floor(q.x / cell), Math.floor(q.y / cell)); (grid.get(k) || grid.set(k, []).get(k)).push(q); }
    return all.filter((s) => {
      if ((s.snr || 0) < minSnr) return false;
      const ci = Math.floor(s.x / cell), cj = Math.floor(s.y / cell);
      for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) for (const q of grid.get(key(ci + di, cj + dj)) || []) if (Math.hypot(q.x - s.x, q.y - s.y) <= match) return false;
      return true;
    });
  }
  instances(id, vs, minSnr, match) {
    const ck = vs == null ? id : `${id}~${vs}~${minSnr || 0}~${match || 0}`; let r = this._inst.get(ck); if (r) return r;
    const f = this.frames.get(id); if (!f) return null;
    const src = this.filtered(id, vs, minSnr, match), data = new Float32Array(src.length * 8);
    src.forEach((s, i) => data.set([s.x, s.y, this.ampOf(s, f.psfFwhmPx), Math.max(Number.isFinite(s.flux) ? s.flux : 0, 1e-3), s.sx || 0, s.sy || 0, s.fwhm || f.psfFwhmPx, s.kind === 'extended' ? 1 : 0], i * 8));
    if (this._inst.size > 160) this._inst.delete(this._inst.keys().next().value);
    return (this._inst.set(ck, (r = { data, count: src.length })), r);
  }
  sourceAt(sx, sy, frameId, radiusCss = 10) {
    const f = this.frames.get(frameId); if (!f) return [];
    const [dx, dy] = this.toData(sx, sy), pps = this.view.pxPerData, r = radiusCss / pps, out = [];
    for (const s of f.sources) { const ax = s.x - dx, ay = s.y - dy; if (Math.abs(ax) <= r && Math.abs(ay) <= r) { const d = Math.hypot(ax, ay) * pps; if (d <= radiusCss) out.push([d, s]); } }
    return out.sort((p, q) => p[0] - q[0]).map((p) => p[1]);
  }
  buildPlan(o) {
    const layer = o.layer || 'model', mode = o.mode || 'video', a = o.a, t = clamp01(o.t || 0), has = (id) => id != null && this.frames.has(id);
    const plane = layer === 'raw' ? 'img' : layer === 'leftover' ? 'leftover' : 'background', sym = layer === 'leftover' || mode === 'diff', rawLim = o.lim || { lo: 0, hi: 1 };
    const lim = sym ? { lo: -symLimit(rawLim), hi: symLimit(rawLim) } : { lo: rawLim.lo, hi: rawLim.hi };
    let bg, glows = [], glowMax = false;
    if (mode === 'diff') { const prev = has(o.prev) ? o.prev : a; bg = { type: 'diff', a, b: prev, wa: 1, wb: -1 }; glows = prev === a ? [] : [{ id: a, w: 1, vs: prev, minSnr: 0 }, { id: prev, w: -1, vs: a, minSnr: 0 }]; }
    else if (mode === 'trail') { const ids = (o.trail?.length ? o.trail : [a]).filter((id) => this.frames.has(id)), recent = ids.slice(-60); bg = { type: 'trail', a, trail: ids, resid: layer === 'raw' ? 'residRaw' : 'residLeft', wa: 1, wb: 0 }; glows = recent.map((id, i) => (id === a ? { id, w: 1 } : { id, w: trailWeight(recent.length - 1 - i), vs: a, minSnr: 8, match: 2.5 })); glowMax = true; }
    else if (mode === 'video' && has(o.b) && t > 0) { bg = { type: 'blend', a, b: o.b, wa: 1 - t, wb: t }; glows = [{ id: a, w: 1 - t }, { id: o.b, w: t }].filter((g) => g.w > 0); }
    else { bg = { type: 'single', a, b: null, wa: 1, wb: 0 }; glows = [{ id: a, w: 1 }]; }
    if (layer !== 'model') glows = [];
    if (layer === 'model' && (bg.type === 'single' || bg.type === 'blend')) { bg.fa = 1 - this.modelMix(a); bg.fb = bg.b != null ? 1 - this.modelMix(bg.b) : 0; glows = glows.map((g) => ({ ...g, w: g.w * this.modelMix(g.id) })).filter((g) => g.w !== 0); }
    else { bg.fa = bg.fb = 0; }
    const tint0 = o.tint || [1, 1, 1], mx = Math.max(...tint0, 1e-6);
    return { css: { w: this.cssW, h: this.cssH, dpr: this.dpr }, view: this.view, layer, mode, plane, sym, lim, base: sym || bg.type === 'diff' ? 0 : lim.lo, stretch: o.stretch || 'asinh', tint: tint0.map((c) => 1 - 0.75 * (1 - c / mx)), glowRange: sym ? lim.hi : (Number.isFinite(rawLim.star) ? rawLim.star : lim.hi - lim.lo) * this.glowParams.rangeMul, bg, glows, glowMax };
  }
  render(o = {}) {
    if (!this.npix) return;
    if ((this.canvas.clientWidth && this.canvas.clientWidth !== this.cssW) || (this.canvas.clientHeight && this.canvas.clientHeight !== this.cssH) || this.canvas.width !== Math.round(this.cssW * this.dpr)) this.resize();
    this.backend.render(this.buildPlan(o));
  }
  get residentTextures() { return this.backend.tex ? this.backend.tex.size : 0; }
}

export const _internal = { mitchell, STRETCH_FN, mapValue, glowIntensity, colorOf, symLimit, glowSigmaCss, glowSigmas, viewToScreen, viewToData, fitView, trailWeight, GROUND, MID, WHITE, GLOW_DEFAULTS };
