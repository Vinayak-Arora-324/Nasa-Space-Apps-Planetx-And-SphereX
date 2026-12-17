// GLSL ES 3.00 sources for scene3d.js. Compiled by makeProgram(); `#define LDR` is added without HDR.
import { TONE_GLSL } from './scene3d-gl.js';

const INVT = `
float invT(float a){
#ifdef LDR
  return clamp(a, 0.0, 1.0);
#else
  a = clamp(a, 0.0, 1.0);
  if (a < 0.3) return 0.069*pow(a/0.3, 2.2);
  if (a < 0.6) return mix(0.069, 0.216, (a - 0.3)/0.3);
  if (a < 0.8) return mix(0.216, 0.49, (a - 0.6)/0.2);
  if (a < 0.95) return mix(0.49, 1.6, (a - 0.8)/0.15);
  return mix(1.6, 3.0, (a - 0.95)/0.05);
#endif
}
vec3 invT3(vec3 c){ return vec3(invT(c.r), invT(c.g), invT(c.b)); }`;
const DITHER_GLSL = `vec3 dither(vec2 p, vec3 c){ float d = (fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))) - 0.5) / 255.0; return c + d * clamp(max(c.r, max(c.g, c.b)) * 255.0, 0.0, 1.0); }`;
const NOISE2D_GLSL = `
float hash21(vec2 p, float s){ p = fract(p*vec2(123.34, 456.21) + s*17.13); p += dot(p, p + 45.32 + s); return fract(p.x*p.y); }
float vnoise(vec2 p, float s){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0 - 2.0*f); return mix(mix(hash21(i, s), hash21(i + vec2(1,0), s), f.x), mix(hash21(i + vec2(0,1), s), hash21(i + vec2(1,1), s), f.x), f.y); }
float fbm(vec2 p, float s){ const mat2 rot = mat2(0.8, 0.6, -0.6, 0.8); float a = 0.5, t = 0.0, n = 0.0; for (int i = 0; i < 6; i++) { t += a*vnoise(p, s); n += a; p = rot*p*2.03 + vec2(7.1, 4.3); a *= 0.5; } return t/n; }`;
const RING_GLSL = `float evidRing(vec2 uv, float rho, float w0, float dpr, bool dashed){ float w = min(fwidth(rho), 4.0*w0), hw = 0.75*dpr*w, r = 1.0 - smoothstep(hw - w, hw + w, abs(rho - 1.0)); return dashed ? r*step(0.5, fract(atan(uv.y, uv.x)*3.8197186)) : r; }`;

export const LENS_GLSL = `
const int MAX_LENSES = 4; uniform vec4 u_lens[12]; uniform int u_lensCount;
const float LENS_MU_MAX = 1e4, LENS_HALF_PI = 1.5707963, LENS_TINY = 1e-30;
struct Lens { vec3 dir; float Dd, thetaE, thetaC, taperIn, taperOut, rs; };
Lens lensAt(int i){ vec4 A = u_lens[3*i], B = u_lens[3*i + 1], C = u_lens[3*i + 2]; return Lens(A.xyz, A.w, B.x, B.y, B.z, B.w, C.y); }
float alphaHat(float b, float m){ float bc2 = 10.392*m, bb = max(b, bc2), x = m/bb, a = x*(4.0 + x*(11.780972 + 42.666668*x)); return b >= bc2 ? a : a*bc2/max(b, LENS_TINY); }
float alphaHatPrime(float b, float m){ float bc2 = 10.392*m; if (b < bc2) return -alphaHat(b, m)/max(b, LENS_TINY); float x = m/b; return -x*(4.0 + x*(23.561945 + 128.0*x))/b; }
float taperWeight(float t, Lens L){ if (!(L.taperOut > 0.0)) return 1.0; float s = clamp((t - L.taperIn)/(L.taperOut - L.taperIn), 0.0, 1.0); return 1.0 - s*s*(3.0 - 2.0*s); }
float taperWeightPrime(float t, Lens L){ if (!(L.taperOut > L.taperIn) || t <= L.taperIn || t >= L.taperOut) return 0.0; float w = L.taperOut - L.taperIn, s = (t - L.taperIn)/w; return -6.0*s*(1.0 - s)/w; }
float deflection(float t, Lens L, float rho){ return !(t > 0.0) || t >= LENS_HALF_PI || !(rho > 0.0) ? 0.0 : rho*taperWeight(t, L)*alphaHat(L.Dd*sin(t), 0.5*L.rs); }
float deflectionPrime(float t, Lens L, float rho){ if (!(t > 0.0) || t >= LENS_HALF_PI || !(rho > 0.0)) return 0.0; float b = L.Dd*sin(t), m = 0.5*L.rs; return rho*(taperWeightPrime(t, L)*alphaHat(b, m) + taperWeight(t, L)*alphaHatPrime(b, m)*L.Dd*cos(t)); }
vec3 deflectVec(vec3 n, Lens L, float rho){ float c = dot(n, L.dir), s = length(cross(n, L.dir)); return s < 1e-12 || !(rho > 0.0) ? vec3(0.0) : (deflection(atan(s, c), L, rho)/s)*(L.dir - c*n); }
vec3 rotateBy(vec3 n, vec3 v){ float phi = length(v); return phi < 1e-20 ? n : n*cos(phi) + v*(sin(phi)/phi); }
vec3 deflectSum(vec3 n, vec4 rhos){ vec3 v = vec3(0.0); for (int i = 0; i < MAX_LENSES; i++) { if (i >= u_lensCount) break; v += deflectVec(n, lensAt(i), rhos[i]); } return v; }
vec3 inverseDirSum(vec3 n, vec4 rhos){ return rotateBy(n, deflectSum(n, rhos)); }
vec3 forwardImage(float bAbs, Lens L, float rho, int k){
  float tE = L.thetaE*sqrt(rho), root = sqrt(bAbs*bAbs + 4.0*tE*tE), th = k == 0 ? 0.5*(bAbs + root) : -2.0*tE*tE/(bAbs + root);
  for (int i = 0; i < 2; i++) { float a = abs(th), d = deflection(a, L, rho), al = th < 0.0 ? -d : d, fp = 1.0 - deflectionPrime(a, L, rho); if (abs(fp) > 1e-12) th -= (th - al - bAbs)/fp; }
  float a = abs(th), fp = 1.0 - deflectionPrime(a, L, rho), mu = bAbs > 0.0 && fp > 1e-12 ? min(LENS_MU_MAX, abs(th/bAbs/fp)) : LENS_MU_MAX;
  bool dropped = a < L.thetaC; return vec3(th, dropped ? 0.0 : mu, dropped ? 1.0 : 0.0);
}`;
export const LENS_FRAG_GLSL = `
uniform vec2 u_res, u_tan; uniform mat3 u_v2w;
vec2 lensShift(vec4 rhos){
  if (u_lensCount == 0 || max(max(rhos.x, rhos.y), max(rhos.z, rhos.w)) <= 0.0) return vec2(0.0);
  vec2 nd = gl_FragCoord.xy/u_res*2.0 - 1.0; vec3 d = vec3(nd*u_tan, -1.0), n = normalize(u_v2w*d), v = deflectSum(n, rhos);
  float S = 0.5*u_res.y/u_tan.y; if (length(v)*S < 0.05) return vec2(0.0);
  vec3 db = rotateBy(n, v)*u_v2w; return db.z > -1e-4 ? vec2(0.0) : (db.xy/(-db.z) - d.xy)*S;
}`;

export const STAR_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 a_pos; layout(location=1) in float a_abs; layout(location=2) in vec3 a_col; layout(location=3) in vec3 a_vel;
uniform mat4 u_vp; uniform vec3 u_eye; uniform float u_toPc, u_expo, u_limit, u_dpr, u_maxPt, u_sig, u_dtYears; uniform int u_skip[16]; uniform int u_img;
${LENS_GLSL}
out vec3 v_col; out float v_amp; out vec4 v_psf;
const float WING = 0.075, WING_R = 2.1, VISIBLE = 0.01;
void hideV(){ gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; v_col = vec3(0.0); v_amp = 0.0; v_psf = vec4(1.0); }
void main(){
  for (int i = 0; i < 16; i++) if (gl_VertexID == u_skip[i]) { hideV(); return; }
  vec3 rel = a_pos + a_vel*u_dtYears - u_eye;
  float dist = max(length(rel)*u_toPc, 1e-9), m = a_abs + 2.1714724*log(dist) - 5.0, flux = exp(-0.9210340*(m - u_limit));
  if (u_lensCount > 0) {
    float dRel = max(length(rel), LENS_TINY), bestScore = 0.0, bestRho = 0.0, bestBeta = 0.0; int best = -1; vec3 nS = rel/dRel;
    for (int i = 0; i < MAX_LENSES; i++) {
      if (i >= u_lensCount) break;
      Lens L = lensAt(i); vec3 dd = rel - L.dir*L.Dd; float rho = dot(dd, L.dir) > 0.0 ? min(1.0, length(dd)/dRel) : 0.0; if (!(rho > 0.0)) continue;
      float beta = atan(length(cross(nS, L.dir)), dot(nS, L.dir)), score = L.thetaE*sqrt(rho)/max(beta, 1e-9);
      if (score > bestScore) { bestScore = score; best = i; bestRho = rho; bestBeta = beta; }
    }
    if (best < 0) { if (u_img == 1) { hideV(); return; } }
    else {
      Lens L = lensAt(best); vec3 im = forwardImage(bestBeta, L, bestRho, u_img); if (im.z > 0.5) { hideV(); return; }
      float c = dot(nS, L.dir), s = length(cross(nS, L.dir));
      vec3 t = s > 1e-9 ? (nS - c*L.dir)/s : normalize(cross(L.dir, abs(L.dir.z) < 0.9 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0)));
      rel = (L.dir*cos(im.x) + t*sin(im.x))*dRel; flux *= im.y;
    }
  }
  gl_Position = u_vp * vec4(rel, 1.0);
  float x = 0.3*sqrt(flux)*u_expo*max(max(a_col.r, a_col.g), a_col.b), rw = WING_R*u_dpr, rad = clamp(max(rw*pow(max(x*WING/VISIBLE, 1.0), 1.0/3.0), 3.0*u_sig + 1.0), 1.0, 0.5*min(40.0*u_dpr, u_maxPt));
  gl_PointSize = 2.0*ceil(rad); v_psf = vec4(u_sig, rw, rad, gl_PointSize); v_col = a_col; v_amp = x;
}`;
export const POINT_VS = `#version 300 es
precision highp float; layout(location=0) in vec3 a_pos; layout(location=1) in vec2 a_style; layout(location=2) in vec3 a_col;
uniform mat4 u_vp; uniform vec3 u_eye; uniform float u_dpr; out vec3 v_col; out float v_head; out float v_ring;
void main(){ gl_Position = u_vp * vec4(a_pos - u_eye, 1.0); gl_PointSize = abs(a_style.x)*u_dpr; v_col = a_col*a_style.y; v_head = 0.0; v_ring = a_style.x < 0.0 ? 1.0 : 0.0; }`;
export const SPRITE_FS = `#version 300 es
precision highp float; in vec3 v_col; in float v_head; in float v_ring; out vec4 o; ${INVT}
void main(){
  vec2 p = gl_PointCoord*2.0 - 1.0; float r2 = dot(p, p); if (r2 >= 1.0) discard;
  float k = v_ring > 0.5 ? clamp(1.0 - abs(sqrt(r2) - 0.72)/0.2, 0.0, 1.0) : (exp(-4.0*r2) + 0.12*exp(-1.2*r2))*(1.0 - r2*r2);
  o = vec4(invT3(v_col*k) + (v_col/max(max(v_col.r, max(v_col.g, v_col.b)), 1e-4))*(v_head*k*k*0.5), 1.0);
}`;
export const STAR_FS = `#version 300 es
precision highp float; in vec3 v_col; in float v_amp; in vec4 v_psf; out vec4 o; ${INVT}
float erfA(float x){ float x2 = x*x, ax2 = 0.147*x2; return sign(x)*sqrt(1.0 - exp(-x2*(1.2732395 + ax2)/(1.0 + ax2))); }
float boxG(float x, float k){ return erfA((x + 0.5)*k) - erfA((x - 0.5)*k); }
const float WING = 0.075;
void main(){
  vec2 d = (gl_PointCoord - 0.5)*v_psf.w; float k = 0.70710678/v_psf.x, c0 = boxG(0.0, k), core = boxG(d.x, k)*boxG(d.y, k)/(c0*c0);
  float r2 = dot(d, d), e2 = r2/(v_psf.z*v_psf.z), q = 1.0 + r2/(v_psf.y*v_psf.y), I = v_amp*(core + (e2 < 1.0 ? WING/(q*sqrt(q))*(1.0 - e2)*(1.0 - e2) : 0.0));
  if (I < 1e-4) discard;
  o = vec4((v_col/max(max(v_col.r, v_col.g), max(v_col.b, 1e-4)))*(invT(min(I, 1.0)) + 0.5*log2(max(I, 1.0))), 1.0);
}`;
export const LINE_VS = `#version 300 es
precision highp float; layout(location=0) in vec3 a_pos; layout(location=1) in vec4 a_col; layout(location=2) in vec2 a_line;
uniform mat4 u_vp; uniform vec3 u_eye; out vec4 v_col; out vec2 v_line;
void main(){ gl_Position = u_vp * vec4(a_pos - u_eye, 1.0); v_col = a_col; v_line = a_line; }`;
export const LINE_FS = `#version 300 es
precision highp float; in vec4 v_col; in vec2 v_line; out vec4 o; uniform float u_a; ${INVT}
void main(){ if (v_line.y > 0.5 && fract(v_line.x*(v_line.y > 1.5 ? 120.0 : 56.0)) > (v_line.y > 1.5 ? 0.3 : 0.55)) discard; o = vec4(invT3(v_col.rgb*v_col.a*u_a), 1.0); }`;
export const BODY_VS = `#version 300 es
precision highp float; uniform vec4 u_rect; out vec2 v_ndc;
void main(){ vec2 c = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1)); v_ndc = mix(u_rect.xy, u_rect.zw, c); gl_Position = vec4(v_ndc, 0.0, 1.0); }`;

export const BODY_FS = `#version 300 es
precision highp float; precision highp sampler2D; in vec2 v_ndc; out vec4 o;
uniform vec2 u_tan, u_ringR; uniform vec3 u_c, u_col, u_light, u_pole, u_atmCol, u_lightCol, u_exoA, u_exoB, u_exoC;
uniform mat3 u_v2w, u_body; uniform int u_kind;
uniform float u_u, u_surf, u_glow, u_time, u_evid, u_w, u_ext, u_pix, u_ring, u_band, u_atm, u_gran, u_gamp, u_spots, u_seed;
uniform vec4 u_texFlags, u_pMat, u_exo; uniform sampler2D u_tex, u_clouds, u_night, u_ringTex;
${TONE_GLSL}
float hash(vec3 p){ p = fract(p*0.3183099 + 0.1); p *= 17.0; return fract(p.x*p.y*p.z*(p.x + p.y + p.z)); }
float vnoise(vec3 x){ vec3 i = floor(x), f = fract(x); f = f*f*(3.0 - 2.0*f); return mix(mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y), mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z); }
uvec3 pcg3d(uvec3 v){ v = v*1664525u + 1013904223u; v.x += v.y*v.z; v.y += v.z*v.x; v.z += v.x*v.y; v ^= v >> 16u; v.x += v.y*v.z; v.y += v.z*v.x; v.z += v.x*v.y; return v; }
vec3 hash3i(vec3 c){ return vec3(pcg3d(uvec3(ivec3(floor(c)) + 1048576)))*(1.0/4294967295.0); }
vec3 worley(vec3 x, float tm){
  vec3 i = floor(x), f = x - i; float F1 = 9.0, F2 = 9.0, id = 0.0;
  for (int k = -1; k <= 1; k++) for (int j = -1; j <= 1; j++) for (int l = -1; l <= 1; l++) {
    vec3 g = vec3(float(l), float(j), float(k)), hh = hash3i(i + g), r = g + 0.5 + 0.38*sin(tm + 6.2831853*hh) - f;
    float dd = dot(r, r); if (dd < F1) { F2 = F1; F1 = dd; id = hh.x; } else if (dd < F2) F2 = dd;
  }
  return vec3(sqrt(F1), sqrt(F2), id);
}
float granules(vec3 p, float tm){ p += 1.4*(vec3(vnoise(p*0.4), vnoise(p*0.4 + 7.1), vnoise(p*0.4 + 13.7)) - 0.5); vec3 w = worley(p, tm); return 0.9*(1.0 - smoothstep(0.0, 0.9, w.x))*(0.6 + 0.8*w.z) + 0.25*(vnoise(p*3.1 + 5.0) - 0.5) - 0.3*(1.0 - smoothstep(0.0, 0.3, w.y - w.x)) - 0.5; }
float starspots(vec3 s, float fp){
  float I = 1.0, e = max(fp, 1e-4);
  for (int i = 0; i < 6; i++) {
    vec3 hh = hash3i(vec3(float(i), u_seed, 7.0)); if (hh.x < 0.4) continue;
    float lat = (0.14 + 0.47*hh.y)*(hh.z < 0.5 ? -1.0 : 1.0), lon = 6.2831853*fract(hh.x*7.13 + hh.y*3.7), r = 0.012 + 0.032*fract(hh.z*13.1), dd = length(s - vec3(cos(lat)*cos(lon), cos(lat)*sin(lon), sin(lat)));
    I *= 1.0 - 0.32*(1.0 - smoothstep(r - e, r + e, dd)) - 0.5*(1.0 - smoothstep(0.42*r - e, 0.42*r + e, dd));
  }
  return I;
}
const mat3 FBM_ROT = mat3(0.00, 0.80, 0.60, -0.80, 0.36, -0.48, -0.60, -0.48, 0.64);
float fbm(vec3 p, int n){ float v = 0.0, a = 0.5, s = 0.0; for (int i = 0; i < n; i++) { v += a*vnoise(p); s += a; p = FBM_ROT*p*2.03 + vec3(11.3, 7.1, 5.7); a *= 0.5; } return v/s; }
vec3 warp3(vec3 p, vec3 o){ return vec3(fbm(p, 3), fbm(p + o.x, 3), fbm(p + o.y, 3)) - 0.5; }
float craterLayer(vec3 p){ vec3 w = worley(p, 0.0); float r = w.x; return step(0.42, w.z)*(-0.34*(1.0 - smoothstep(0.0, 0.27, r)) + 0.16*exp(-pow((r - 0.31)/0.075, 2.0))); }
float exoElevation(vec3 sb, vec3 off, float et, float param){
  vec3 q = sb*2.7 + off, w = vec3(fbm(q + vec3(1.7, 9.2, 4.1), 3), fbm(q + vec3(8.3, 2.8, 6.4), 3), fbm(q + vec3(3.5, 6.9, 1.9), 3)) - 0.5;
  float h = fbm(q + 0.65*w, 5); if (et > 1.5 && et < 2.5) h += (0.55 + 0.55*param)*(craterLayer(sb*3.6 + off*0.7) + 0.5*craterLayer(sb*8.4 + off*1.3 + 5.0)); return h;
}
float asteroidSdf(vec3 p, vec3 ax, vec3 off){ return (length(p/max(ax, vec3(0.3))) - 0.72)*min(ax.x, min(ax.y, ax.z)) - ((fbm(p*1.9 + off, 3) - 0.5)*0.22 + 0.075*craterLayer(p*3.6 + off*0.7)); }
void tangentFrame(vec3 sb, out vec3 tEb, out vec3 tNb, out vec3 tE, out vec3 tN, out float xyLen){ xyLen = length(sb.xy); tEb = xyLen > 1e-4 ? vec3(-sb.y/xyLen, sb.x/xyLen, 0.0) : vec3(1.0, 0.0, 0.0); tNb = cross(sb, tEb); tE = tEb*u_body; tN = tNb*u_body; }
vec3 exoBump(vec3 n, vec3 sb, vec3 tEb, vec3 tNb, vec3 tE, vec3 tN, float h0, vec3 off, float et, float epar, float amp, float eps){
  float hE = exoElevation(normalize(sb + eps*tEb), off, et, epar), hN = exoElevation(normalize(sb + eps*tNb), off, et, epar);
  return normalize(n - amp*(clamp((hE - h0)/(eps*4.5), -0.65, 0.65)*tE + clamp((hN - h0)/(eps*4.5), -0.65, 0.65)*tN));
}
float photomDiff(float mu, float ndl, float mu0, float rough){ return mix(mu0, 1.65*mu0/(mu0 + max(mu, 0.08) + 0.12), rough)*smoothstep(-0.08, 0.07, ndl); }
vec4 sampleRing(float rr){
  float u = clamp((rr - u_ringR.x)/max(u_ringR.y - u_ringR.x, 1e-4), 0.0, 1.0);
  if (u_texFlags.w > 0.5) { vec4 rt = texture(u_ringTex, vec2(u, 0.5)); return vec4(mix(rt.rgb*2.1, vec3(0.76, 0.66, 0.50), 0.28)*(0.92 + 0.08*sin(rr*190.0 + 2.0*sin(rr*47.0))), rt.a); }
  float band = 0.55 + 0.45*sin(rr*70.0 + 3.0*sin(rr*23.0)), ra = (rr < 1.24 ? 0.0 : rr < 1.53 ? 0.35 : rr < 1.95 ? 0.9 : rr < 2.03 ? 0.04 : 0.7)*(0.75 + 0.25*band);
  return vec4(vec3(0.72, 0.58, 0.38)*(0.55 + 0.45*band), ra);
}
void main(){
  vec3 d = normalize(vec3(v_ndc*u_tan, -1.0)); float t = dot(d, u_c); vec3 q = u_c - t*d;
  float h = length(q), cov = t > 0.0 ? clamp((1.0 - h)/(u_pix*length(u_c)) + 0.5, 0.0, 1.0) : 0.0, t0 = t - sqrt(1.0 - min(h*h, 0.9999));
  vec3 n = normalize(t0*d - u_c), rgb = vec3(0.0); float a = 0.0;
  if (u_kind == 0) {
    if (cov > 0.0) {
      float mu = clamp(dot(n, -d), 0.0, 1.0), g = 1.0; vec3 uc = u_u*vec3(0.82, 1.0, 1.18), om = vec3(1.0 - mu), plageTint = vec3(1.0), I = pow(max(1.0 - 0.8*uc*om - 0.35*uc*om*om, 0.04), vec3(1.4));
      if (u_evid < 0.5) {
        vec3 s = u_v2w*n; float fp = u_pix*t0/max(mu, 0.08), tm = u_time*0.08, ctr = 0.35 + 0.65*mu, wm = smoothstep(0.10, 0.018, fp);
        if (wm > 0.0) {
          vec3 sp0 = s*4.2 + vec3(u_seed*0.13, u_seed*0.29, u_seed*0.41), sw = vec3(fbm(sp0 + vec3(tm*0.18, 0.0, 0.0), 3), fbm(sp0 + vec3(4.3, -tm*0.15, 2.1), 3), fbm(sp0 + vec3(8.7, 3.1, tm*0.14), 3)) - 0.5;
          float plasma = fbm(sp0*2.1 + 1.35*sw, 5) - 0.5, magNet = pow(1.0 - abs(2.0*fbm(sp0*1.4 + 0.9*sw + 7.0, 3) - 1.0), 3.0);
          float faculae = magNet*(0.28 + 0.72*(1.0 - mu)*(1.0 - mu))*(0.45 + 0.95*exp(-pow((abs(s.z) - 0.34)/0.26, 2.0))), ampM = max(u_gamp, 0.055);
          g *= 1.0 + wm*(ampM*1.65*ctr*plasma + ampM*1.35*faculae); plageTint = mix(vec3(1.0), vec3(1.18, 1.08, 0.92), clamp(wm*faculae*0.7, 0.0, 0.45));
        }
        float wg = smoothstep(1.5, 4.0, u_gran/fp); if (wg > 0.0) g += u_gamp*wg*ctr*(granules(s/u_gran, tm) + 0.5*wg*granules(s*(2.03/u_gran) + 17.0, tm*1.7));
        float sg = 18.0*u_gran, wsg = smoothstep(1.5, 4.0, sg/fp);
        if (wsg > 0.0) { vec3 w = worley(s/sg + 31.0, tm*0.2); float net = 1.0 - smoothstep(0.0, 0.12, w.y - w.x); g *= 1.0 + wsg*(0.25*u_gamp*(1.0 - mu)*(1.0 - mu)*net*5.0 - 0.02*u_gamp*net); }
        if (u_spots > 0.5) g *= starspots(s, fp);
      }
      rgb = u_col*plageTint*I*(g*u_surf)*cov; a = cov;
    }
    if (cov < 1.0 && t > 0.0 && u_glow > 0.0) {
      float x = max(h - 1.0, 0.0), fall = 0.55*exp(-x*6.5) + 0.45/(1.0 + 22.0*x*x), rayMod = 1.0; vec3 chromo = vec3(0.0);
      if (u_evid < 0.5) {
        vec3 nLimb = u_v2w*(-q/max(h, 1e-5)), cHue = mix(vec3(1.0, 0.42, 0.18), vec3(0.75, 0.88, 1.0), clamp((u_col.b - u_col.r)*1.4 + 0.25, 0.0, 1.0));
        float str1 = fbm(nLimb*3.2 + vec3(u_time*0.035, -u_time*0.025, u_seed*0.1), 3), str2 = 0.5 + 0.5*sin((atan(nLimb.y, nLimb.x) + nLimb.z*1.7)*7.0 + 3.5*str1 + u_seed);
        rayMod = 0.72 + 0.58*str1*(0.55 + 0.45*str2)*smoothstep(0.0, 0.25, x);
        chromo = cHue*(u_glow*0.95*exp(-x*26.0)*(0.45 + 1.15*smoothstep(0.56, 0.86, fbm(nLimb*9.0 + vec3(u_time*0.08, u_seed*0.2, 0.0), 3))*exp(-x*9.0)));
      }
      rgb += (u_col*u_glow*fall*rayMod + chromo)*smoothstep(u_ext, u_ext*0.52, h)*(1.0 - cov);
    }
  } else if (u_kind == 2) {
    vec3 L = normalize(u_light), off = vec3(u_seed*0.37, u_seed*0.71 + 3.3, u_seed*0.53 + 7.9);
    if (u_exo.x > 0.5) {
      if (cov > 0.0) {
        vec3 sBody = normalize(u_body*n), tEb, tNb, tE, tN; float xyLen; tangentFrame(sBody, tEb, tNb, tE, tN, xyLen);
        float h0 = exoElevation(sBody, off, 2.0, 0.72); vec3 alb = mix(mix(u_exoA, u_exoB, smoothstep(0.24, 0.62, h0)), u_exoC, smoothstep(0.64, 0.90, h0));
        vec3 nLit = exoBump(n, sBody, tEb, tNb, tE, tN, h0, off, 2.0, 0.72, 1.35, clamp(u_pix*t0*1.4, 0.002, 0.025));
        rgb = alb*(0.006 + photomDiff(clamp(dot(n, -d), 0.0, 1.0), dot(n, L), max(dot(nLit, L), 0.0), u_pMat.z))*u_surf*cov; a = cov;
      }
    } else if (t > 0.0 && h < 1.0) {
      vec3 ax = max(u_exo.yzw, vec3(0.4)), roB = u_body*(-u_c), rdB = u_body*d;
      float halfCh = sqrt(max(1.0 - h*h, 0.0)), tt = max(0.0, t - halfCh), tMax = t + halfCh; bool hit = false;
      for (int i = 0; i < 18; i++) { float sd = asteroidSdf(roB + rdB*tt, ax, off); if (sd < 0.003) { hit = true; break; } tt += sd*0.85; if (tt > tMax) break; }
      if (hit) {
        vec3 p = roB + rdB*tt; float e = 0.006;
        vec3 nA = normalize(vec3(asteroidSdf(p + vec3(e,0,0), ax, off) - asteroidSdf(p - vec3(e,0,0), ax, off), asteroidSdf(p + vec3(0,e,0), ax, off) - asteroidSdf(p - vec3(0,e,0), ax, off), asteroidSdf(p + vec3(0,0,e), ax, off) - asteroidSdf(p - vec3(0,0,e), ax, off))*u_body);
        float mu = clamp(dot(nA, -d), 0.0, 1.0), ndl = dot(nA, L), cr = craterLayer(p*5.5 + off*1.1), det = fbm(p*6.2 + off, 5), edgeA = clamp(smoothstep(0.0, 0.14, mu), 0.35, 1.0);
        vec3 alb = mix(mix(u_exoA, u_exoB, smoothstep(0.22, 0.72, det + 0.45*cr)), u_exoC, smoothstep(0.68, 0.92, det + 0.6*cr)*0.75);
        rgb = alb*(0.006 + photomDiff(mu, ndl, max(ndl, 0.0), u_pMat.z))*u_surf*edgeA; a = edgeA;
      }
    }
  } else {
    vec3 sBody = normalize(u_body*n), L = normalize(u_light), lCol = u_evid < 0.5 ? u_lightCol : vec3(1.0), sph = vec3(0.0), haloRgb = vec3(0.0);
    vec2 eqUv = vec2(0.5 + atan(sBody.y, sBody.x)*0.1591549431, 0.5 - asin(clamp(sBody.z, -1.0, 1.0))*0.3183098862); float uAlt = fract(eqUv.x + 0.5);
    vec2 duvDx = vec2(abs(dFdx(eqUv.x)) < abs(dFdx(uAlt)) ? dFdx(eqUv.x) : dFdx(uAlt), dFdx(eqUv.y)), duvDy = vec2(abs(dFdy(eqUv.x)) < abs(dFdy(uAlt)) ? dFdy(eqUv.x) : dFdy(uAlt), dFdy(eqUv.y));
    float sa = 0.0, atmAmp = u_evid < 0.5 ? (u_pMat.w > 0.0 ? u_pMat.w : (u_atm > 0.5 ? 0.55 : 0.0)) : 0.0;
    vec3 ac = (u_pMat.w > 0.0 ? u_atmCol : vec3(0.18, 0.48, 1.0))*mix(vec3(1.0), lCol, 0.5);
    if (cov > 0.0) {
      float mu = clamp(dot(n, -d), 0.0, 1.0), ndl = dot(n, L), xyLen, ocean = 0.0, exoCloud = 0.0, exoCloudSh = 0.0;
      bool hasTex = u_texFlags.x > 0.5 && u_evid < 0.5, isExo = !hasTex && u_exo.x > 0.5 && u_evid < 0.5;
      vec3 alb = mix(u_col, vec3(0.22), u_evid), exoEmit = vec3(0.0), nLit = n, tEb, tNb, tE, tN; tangentFrame(sBody, tEb, tNb, tE, tN, xyLen);
      if (hasTex) alb = textureGrad(u_tex, eqUv, duvDx, duvDy).rgb;
      else if (!isExo && u_band > 0.5 && u_evid < 0.5) { float lat = asin(clamp(dot(n, u_pole), -1.0, 1.0)); alb *= 0.84 + 0.3*(0.5 + 0.5*sin(lat*20.0 + 2.2*sin(lat*6.0))); }
      if (isExo) {
        float et = u_exo.x, eseed = u_exo.y, eheat = u_exo.z, epar = u_exo.w; vec3 off = vec3(eseed*0.37, eseed*0.71 + 4.1, eseed*0.53 + 9.3);
        if (et < 3.5) {
          float h0 = exoElevation(sBody, off, et, epar), absLat = abs(sBody.z);
          if (et < 1.5) {
            vec3 wv = warp3(sBody*3.4 + off, vec3(5.7, 11.3, 0.0));
            float crk = pow(1.0 - abs(2.0*fbm(sBody*5.4 + 1.05*wv + off*0.6, 5) - 1.0), 4.5), sea = smoothstep(0.38 + 0.14*eheat, 0.23 + 0.10*eheat, h0), dayMelt = smoothstep(-0.18, 0.72, ndl);
            alb = mix(u_exoA, u_exoB, smoothstep(0.24, 0.80, h0)); exoEmit = u_exoC*(crk*(0.45 + 0.85*dayMelt) + sea*(0.22 + 1.15*dayMelt))*(0.45 + 0.85*eheat);
          } else if (et < 2.5) {
            alb = mix(mix(mix(u_exoA, u_exoB, smoothstep(0.24, 0.62, h0)), u_exoC, smoothstep(0.58, 0.88, h0)), vec3(0.76, 0.82, 0.88), smoothstep(0.42, 0.05, eheat)*smoothstep(0.58, 0.92, absLat + 0.2*(h0 - 0.5))*0.7);
          } else {
            float seaLvl = 0.44 + 0.14*(epar - 0.5), iceLat = mix(0.22, 0.88, eheat), ice = smoothstep(iceLat - 0.08, iceLat + 0.08, absLat + 0.14*(h0 - 0.5));
            ocean = smoothstep(seaLvl + 0.018, seaLvl - 0.022, h0)*(1.0 - ice); float landT = clamp((h0 - seaLvl)/max(1.0 - seaLvl, 0.1), 0.0, 1.0);
            vec3 landCol = mix(mix(u_exoB, u_exoC, smoothstep(0.18, 0.76, landT)), vec3(0.78, 0.82, 0.88), smoothstep(0.76, 0.94, landT)*0.75);
            alb = mix(mix(landCol, mix(u_exoA*0.65, u_exoA*1.35, smoothstep(seaLvl - 0.22, seaLvl, h0)), ocean), vec3(0.84, 0.88, 0.94), ice);
            vec3 cp = sBody*3.5 + off*0.4 + vec3(u_time*0.008, 0.0, 0.0), cw = warp3(cp + 2.1, vec3(5.3, 10.5, 0.0));
            exoCloud = smoothstep(0.49 - 0.12*epar, 0.82, fbm(cp + 1.15*cw, 5)); exoCloudSh = smoothstep(0.51 - 0.12*epar, 0.84, fbm(cp + (u_body*L)*0.035 + 1.15*cw, 3));
          }
          float ebump = u_pMat.x*(1.0 - ocean)*smoothstep(0.02, 0.18, xyLen);
          if (ebump > 0.01) nLit = exoBump(n, sBody, tEb, tNb, tE, tN, h0, off, et, epar, ebump, clamp(u_pix*t0*1.4, 0.002, 0.025));
        } else if (et < 4.5) {
          vec3 wv = warp3(sBody*2.2 + off, vec3(6.1, 11.7, 0.0));
          float band = 0.5 + 0.5*sin((sBody.z*(6.5 + 5.5*epar) + 0.55*wv.x + 0.25*fbm(sBody*4.2 + off, 3))*3.14159 + eseed), wisp = fbm(vec3(sBody.x*2.2, sBody.y*2.2, sBody.z*7.5) + 0.85*wv + off*0.5, 5);
          alb = mix(mix(u_exoA, u_exoB, smoothstep(0.15, 0.85, band*0.75 + wisp*0.25)), u_exoC, smoothstep(0.56, 0.86, wisp)*0.72);
        } else {
          vec3 wv = warp3(sBody*2.5 + off, vec3(5.3, 10.9, 0.0));
          float turb = fbm(vec3(sBody.x*2.6, sBody.y*2.6, sBody.z*9.2) + 0.95*wv + off*0.5, 5), bLat = sBody.z*(10.5 + 8.5*epar) + 0.85*(turb - 0.5) + 0.35*wv.y;
          float zone = 0.5 + 0.5*sin(bLat*3.14159 + eseed*0.7), fine = 0.5 + 0.5*sin(bLat*7.2 + 2.4*turb);
          float sLon = fract(eseed*0.13)*6.2831853 - 3.1415926, sLat = (fract(eseed*0.29) < 0.5 ? -1.0 : 1.0)*(0.22 + 0.22*fract(eseed*0.41));
          vec3 sd = sBody - vec3(cos(sLat)*cos(sLon), cos(sLat)*sin(sLon), sin(sLat)); float stormR = length(vec2(dot(sd, vec3(-sin(sLon), cos(sLon), 0.0))/0.24, sd.z/0.12));
          alb = mix(mix(u_exoA, u_exoB, smoothstep(0.18, 0.84, zone*0.75 + fine*0.25)), u_exoC*0.55, exp(-stormR*stormR*2.2)*smoothstep(1.3, 0.1, stormR)*(eheat < 0.45 ? 0.85 : 0.25));
          if (eheat > 0.45) { float rift = smoothstep(0.54, 0.84, turb)*(1.0 - 0.5*zone), hot = smoothstep(-0.35, 0.85, ndl + 0.18*dot(tE, L)); exoEmit = u_exoC*smoothstep(0.45, 0.95, eheat)*(rift*(0.35 + 0.95*hot) + 0.16*hot*hot); }
        }
      }
      if (hasTex && u_pMat.y > 0.5) ocean = smoothstep(0.012, 0.055, alb.b - max(alb.r, alb.g)*0.82)*smoothstep(0.18, 0.02, alb.r);
      float bump = hasTex ? u_pMat.x*(1.0 - ocean)*smoothstep(0.03, 0.25, xyLen) : 0.0;
      if (bump > 0.01) {
        float su = max(1.0/2048.0, length(vec2(duvDx.x, duvDy.x))), sv = max(1.0/1024.0, length(vec2(duvDx.y, duvDy.y))); vec3 lw = vec3(0.299, 0.587, 0.114);
        nLit = normalize(n + bump*(-(dot(textureGrad(u_tex, vec2(eqUv.x + su, eqUv.y), duvDx, duvDy).rgb, lw) - dot(alb, lw))*tE + (dot(textureGrad(u_tex, vec2(eqUv.x, clamp(eqUv.y + sv, 0.001, 0.999)), duvDx, duvDy).rgb, lw) - dot(alb, lw))*tN));
      }
      float ringSh = 1.0;
      if (u_ring > 0.5 && u_evid < 0.5) { float lp = dot(L, u_pole); if (abs(lp) > 1e-4) { float k = -dot(n, u_pole)/lp; if (k > 0.0) { float hr = length(n + k*L); if (hr > u_ringR.x && hr < u_ringR.y) ringSh = 1.0 - 0.78*sampleRing(hr).a; } } }
      float term = smoothstep(-0.08, 0.07, ndl), diff = photomDiff(mu, ndl, max(dot(nLit, L), 0.0), u_evid < 0.5 ? u_pMat.z : 0.0)*ringSh, cloud = exoCloud;
      vec3 surfCol = alb*(vec3(0.006) + lCol*diff);
      if (hasTex && u_texFlags.y > 0.5) {
        vec2 cUv = vec2(eqUv.x - u_time*0.00018, eqUv.y), shOff = vec2(dot(L, tE), -dot(L, tN))*0.0018;
        cloud = smoothstep(0.06, 0.85, textureGrad(u_clouds, cUv, duvDx, duvDy).r);
        surfCol *= 1.0 - 0.45*smoothstep(0.10, 0.85, textureGrad(u_clouds, cUv + shOff, duvDx, duvDy).r)*term;
      } else if (exoCloudSh > 0.005) surfCol *= 1.0 - 0.38*exoCloudSh*term;
      if (ocean > 0.01) surfCol += lCol*vec3(1.0, 0.96, 0.88)*(pow(max(dot(n, normalize(L - d)), 0.0), 56.0)*(0.35 + 0.65*pow(1.0 - mu, 3.0))*ocean*(1.0 - cloud)*term*smoothstep(0.0, 0.22, ndl)*0.85);
      if (cloud > 0.005) surfCol = mix(surfCol, lCol*vec3(0.95, 0.97, 1.0)*(0.008 + 0.95*pow(max(ndl, 0.0), 0.85)*term)*ringSh, cloud*0.90);
      sph = surfCol*u_surf + exoEmit;
      if (hasTex && u_texFlags.z > 0.5) sph += textureGrad(u_night, eqUv, duvDx, duvDy).rgb*vec3(1.25, 0.92, 0.55)*(smoothstep(0.10, -0.18, ndl)*(1.0 - 0.55*cloud)*0.95);
      if (atmAmp > 0.0) { float twi = exp(-pow((ndl + 0.03)/0.14, 2.0))*clamp((ac.b - ac.r)*1.5, 0.0, 1.0); sph += mix(ac, vec3(1.0, 0.42, 0.14), 0.45*twi)*(pow(1.0 - mu, 3.2)*smoothstep(-0.22, 0.38, ndl)*atmAmp*0.72); }
      sph *= cov; sa = cov;
    }
    if (cov < 1.0 && t > 0.0 && atmAmp > 0.0) { float x = max(h - 1.0, 0.0); haloRgb = ac*(exp(-x*36.0)*smoothstep(1.09, 1.015, h)*smoothstep(-0.25, 0.45, dot(-q/max(h, 1e-5), L))*atmAmp*0.62*(1.0 - cov)); }
    rgb = sph + haloRgb; a = sa;
    if (u_ring > 0.5 && u_evid < 0.5) {
      float dn = dot(d, u_pole);
      if (abs(dn) > 1e-4) {
        float tr = dot(u_c, u_pole)/dn; vec3 rp = tr*d - u_c; float rr = length(rp);
        if (tr > 0.0 && rr > u_ringR.x && rr < u_ringR.y) {
          vec4 rs = sampleRing(rr); float rw = max(fwidth(rr), 0.002), ra = rs.a*smoothstep(u_ringR.x, u_ringR.x + rw, rr)*smoothstep(u_ringR.y, u_ringR.y - rw, rr);
          if (ra > 0.002) {
            float pl = dot(rp, L), shadow = pl < 0.0 ? mix(0.06, 1.0, smoothstep(0.97, 1.02, length(rp - pl*L))) : 1.0;
            vec3 rc = rs.rgb*u_lightCol*shadow*(0.85 + 0.25*pow(0.5 + 0.5*dot(-d, L), 2.0))*u_surf;
            if (cov > 0.0 && tr > t0) { rgb = sph + haloRgb + rc*ra*(1.0 - sa); a = sa + ra*(1.0 - sa); } else { rgb = rc*ra + rgb*(1.0 - ra); a = ra + a*(1.0 - ra); }
          }
        }
      }
    }
  }
  o = vec4(outLdr(rgb*u_w), a*u_w);
}`;

export const SKY_VS = `#version 300 es
precision highp float; uniform vec2 u_tan; out vec3 v_dir;
void main(){ vec2 ndc = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2))*2.0 - 1.0; v_dir = vec3(ndc*u_tan, -1.0); gl_Position = vec4(ndc, 0.0, 1.0); }`;
export const SKY_FS = `#version 300 es
precision highp float; in vec3 v_dir; out vec4 o; uniform sampler2D u_sky; uniform mat3 u_v2w; uniform float u_k; uniform vec4 u_skyRho; ${TONE_GLSL} ${LENS_GLSL}
void main(){
  vec3 w = normalize(u_v2w*v_dir); if (u_lensCount > 0) w = inverseDirSum(w, u_skyRho);
  vec2 uv = vec2(fract(0.5 - atan(w.y, w.x)*0.15915494), 0.5 - asin(clamp(w.z, -1.0, 1.0))*0.31830989); float uAlt = fract(uv.x + 0.5);
  vec2 dux = vec2(abs(dFdx(uv.x)) < abs(dFdx(uAlt)) ? dFdx(uv.x) : dFdx(uAlt), dFdx(uv.y)), duy = vec2(abs(dFdy(uv.x)) < abs(dFdy(uAlt)) ? dFdy(uv.x) : dFdy(uAlt), dFdy(uv.y));
  o = vec4(outLdr(textureGrad(u_sky, uv, dux, duy).rgb*u_k), 1.0);
}`;
export const BB_VS = `#version 300 es
precision highp float; layout(location=0) in vec3 a_pos; layout(location=1) in vec2 a_uv; layout(location=2) in vec4 a_col; layout(location=3) in float a_mode; layout(location=4) in vec4 a_rho;
uniform mat4 u_vp; out vec2 v_uv; out vec4 v_col; out float v_mode; out vec4 v_rho;
void main(){ gl_Position = u_vp * vec4(a_pos, 1.0); v_uv = a_uv; v_col = a_col; v_mode = a_mode; v_rho = a_rho; }`;
export const BB_FS = `#version 300 es
precision highp float; in vec2 v_uv; in vec4 v_col; in float v_mode; in vec4 v_rho; out vec4 o; uniform float u_k, u_dpr; ${TONE_GLSL} ${RING_GLSL} ${LENS_GLSL} ${LENS_FRAG_GLSL}
void main(){
  vec2 ux = dFdx(v_uv), uy = dFdy(v_uv), sh = lensShift(v_rho), uv = v_uv + ux*sh.x + uy*sh.y;
  float w0 = fwidth(length(v_uv)), rho = length(uv), q = 1.0 + rho*rho, f = v_mode < 0.5 ? max((1.0/(q*q) - 0.00346)/(1.0 - 0.00346), 0.0)*(1.0 - smoothstep(3.0, 4.0, rho)) : evidRing(uv, rho, w0, u_dpr, v_mode > 1.5);
  vec3 c = v_col.rgb*(v_col.a*u_k*f); if (max(c.r, max(c.g, c.b)) < 1e-5) discard; o = vec4(outLdr(c), 1.0);
}`;
export const NEBULA_VS = `#version 300 es
precision highp float; layout(location=0) in vec2 a_pos; layout(location=1) in vec2 a_uv; layout(location=2) in vec4 a_col; layout(location=3) in vec2 a_p; layout(location=4) in vec4 a_rho;
out vec2 v_uv; out vec4 v_col; out vec2 v_p; out vec4 v_rho;
void main(){ gl_Position = vec4(a_pos, 0.0, 1.0); v_uv = a_uv; v_col = a_col; v_p = a_p; v_rho = a_rho; }`;
export const NEBULA_FS = `#version 300 es
precision highp float; in vec2 v_uv; in vec4 v_col; in vec2 v_p; in vec4 v_rho; out vec4 o; uniform float u_k, u_dpr; ${TONE_GLSL} ${DITHER_GLSL} ${NOISE2D_GLSL} ${RING_GLSL} ${LENS_GLSL} ${LENS_FRAG_GLSL}
float ridge(vec2 p, float s){ const mat2 rot = mat2(0.8, 0.6, -0.6, 0.8); float a = 0.5, t = 0.0, n = 0.0; for (int i = 0; i < 4; i++) { float r = 1.0 - abs(2.0*vnoise(p, s) - 1.0); t += a*r*r; n += a; p = rot*p*2.08 + vec2(5.7, 9.1); a *= 0.5; } return t/n; }
void main(){
  vec2 ux = dFdx(v_uv), uy = dFdy(v_uv), sh = lensShift(v_rho), uv = v_uv + ux*sh.x + uy*sh.y;
  float w0 = fwidth(length(v_uv)), rho = length(uv), mode = v_p.x, seed = v_p.y, alpha = v_col.a; vec3 c;
  if (mode > 9.5) c = v_col.rgb*(alpha*u_k*evidRing(uv, rho, w0, u_dpr, mode > 10.5));
  else {
    vec2 q = uv*2.3, w1 = vec2(fbm(q + vec2(1.7, 9.2), seed), fbm(q + vec2(8.3, 2.8), seed + 1.3)) - 0.5, qw = q + 1.15*w1;
    float edge = 1.0 - smoothstep(0.95, 1.3, rho), n = fbm(qw, seed), fil = ridge(qw*1.35 + 2.5, seed + 2.7), prof; vec3 col = v_col.rgb;
    if (mode < 0.5) {
      float dust = 1.0 - 0.62*smoothstep(0.52, 0.84, fbm(qw*1.65 + vec2(4.1, -3.2), seed + 5.1)), core = exp(-rho*rho*3.2);
      prof = smoothstep(1.05, 0.25, rho)*(0.38 + 0.62*n + 0.45*fil*n)*dust + 0.32*core*n;
      col = mix(mix(v_col.rgb, vec3(0.32, 0.86, 0.88), clamp(core*0.75 + 0.35*(fil - 0.45), 0.0, 0.68)), vec3(1.0, 0.62, 0.52), clamp(fil*n*0.45, 0.0, 0.35));
    } else if (mode < 1.5) {
      float wisp = ridge(vec2(qw.x*1.1, qw.y*2.4) + 0.6*w1, seed + 1.9);
      prof = smoothstep(1.05, 0.18, rho)*(0.42 + 0.58*n)*(0.62 + 0.68*wisp); col = mix(v_col.rgb, vec3(0.82, 0.92, 1.0), clamp(wisp*0.45 + exp(-rho*rho*4.5)*0.4, 0.0, 0.65));
    } else if (mode < 2.5) {
      float rWarp = rho + 0.07*(n - 0.5), wd = 0.35*exp(-rho*rho*36.0);
      prof = exp(-pow((rWarp - 0.74)/0.14, 2.0))*(0.72 + 0.48*fil) + 0.62*exp(-pow((rWarp - 0.46)/0.13, 2.0))*(0.75 + 0.35*n) + 0.22*smoothstep(0.72, 0.0, rWarp)*(0.7 + 0.3*n) + wd;
      col = mix(mix(vec3(0.28, 0.92, 0.84), vec3(1.0, 0.32, 0.26), smoothstep(0.42, 0.86, rWarp)), vec3(0.88, 0.95, 1.0), clamp(wd*2.2, 0.0, 0.85));
    } else if (mode < 3.5) {
      float rWarp = rho + 0.09*(n - 0.5);
      prof = exp(-pow((rWarp - 0.86)/0.11, 2.0))*(0.16 + pow(ridge(qw*2.0 + 3.0, seed + 1.0), 1.6)*2.4) + 0.14*smoothstep(1.0, 0.0, rho)*n*fil;
      col = mix(v_col.rgb, vec3(0.26, 0.84, 0.92), smoothstep(0.32, 0.72, fbm(qw*1.1 + 9.0, seed)));
    } else prof = smoothstep(1.02, 0.35, rho)*(0.35 + 0.85*smoothstep(0.28, 0.78, n));
    prof *= edge; if (mode > 3.5) { o = vec4(0.0, 0.0, 0.0, clamp(alpha*prof, 0.0, 0.92)); if (o.a < 0.002) discard; return; }
    c = col*(alpha*u_k*prof);
  }
  if (max(c.r, max(c.g, c.b)) < 1e-5) discard; c = outLdr(c); if (mode < 9.5) c = dither(gl_FragCoord.xy, c); o = vec4(c, 1.0);
}`;
export const LENS_VS = `#version 300 es
precision highp float; layout(location=0) in vec2 a_pos; layout(location=1) in vec2 a_uv; layout(location=2) in vec4 a_p; out vec2 v_uv; out vec4 v_p;
void main(){ gl_Position = vec4(a_pos, 0.0, 1.0); v_uv = a_uv; v_p = a_p; }`;
export const LENS_FS = `#version 300 es
precision highp float; in vec2 v_uv; in vec4 v_p; out vec4 o; uniform float u_halo; ${TONE_GLSL}
void main(){
  float rho = length(v_uv); if (rho > 4.0) discard;
  float w = max(fwidth(rho), 1e-4), shadow = 1.0 - smoothstep(1.0 - w, 1.0 + w, rho), ring = exp(-pow((rho - 1.035)/0.05, 2.0));
  float halo = u_halo*0.30*exp(-(rho - 1.0)*2.4)*(1.0 - smoothstep(1.6, 2.5, rho))*step(1.0, rho + w);
  vec3 c = ring*vec3(1.45, 1.15, 0.80) + halo*vec3(0.95, 0.62, 0.36);
  if (v_p.x > 0.5) {
    float ca = cos(v_p.z), sa = sin(v_p.z), cosI = max(v_p.y, 0.07); vec2 q = vec2(ca*v_uv.x + sa*v_uv.y, -sa*v_uv.x + ca*v_uv.y);
    float r = length(vec2(q.x, q.y/cosI)), band = smoothstep(1.5, 1.75, r)*(1.0 - smoothstep(3.0, 4.0, r)), beam = pow(clamp(0.5 + 0.5*sin(atan(q.y/cosI, q.x) + 1.2), 0.0, 1.0), 1.6);
    c += mix(vec3(1.5, 1.1, 0.75), vec3(0.85, 0.34, 0.12), clamp((r - 1.5)/2.5, 0.0, 1.0))*(band*(0.12 + 1.05*beam)*(1.7/r))*max(step(0.0, -q.y), step(1.0, rho));
  }
  if (shadow < 0.002 && max(c.r, max(c.g, c.b)) < 1e-4) discard; o = vec4(outLdr(c), shadow);
}`;
export const GALAXY_VS = `#version 300 es
precision highp float; layout(location=0) in vec2 a_pos; layout(location=1) in vec2 a_uv; layout(location=2) in vec2 a_d; layout(location=3) in vec4 a_col; layout(location=4) in vec4 a_p; layout(location=5) in vec4 a_q; layout(location=6) in vec4 a_rho;
out vec2 v_uv; out vec2 v_d; out vec4 v_col; out vec4 v_p; out vec4 v_q; out vec4 v_rho;
void main(){ gl_Position = vec4(a_pos, 0.0, 1.0); v_uv = a_uv; v_d = a_d; v_col = a_col; v_p = a_p; v_q = a_q; v_rho = a_rho; }`;
export const GALAXY_FS = `#version 300 es
precision highp float; in vec2 v_uv; in vec2 v_d; in vec4 v_col; in vec4 v_p; in vec4 v_q; in vec4 v_rho; out vec4 o; uniform float u_k; ${TONE_GLSL} ${DITHER_GLSL} ${NOISE2D_GLSL} ${LENS_GLSL} ${LENS_FRAG_GLSL}
void main(){
  vec2 ux = dFdx(v_uv), uy = dFdy(v_uv), dx = dFdx(v_d), dy = dFdy(v_d), sh = lensShift(v_rho), uvL = v_uv + ux*sh.x + uy*sh.y, dL = v_d + dx*sh.x + dy*sh.y;
  float rho = length(uvL), mode = v_p.x, seed = v_p.y, bulgeShare = v_p.z, face = v_p.w, scl = max(v_q.w, 0.05), I = 0.0;
  vec3 base = v_col.rgb, warm = mix(base, vec3(1.0, 0.84, 0.58), 0.72), col = base;
  if (mode < 0.5) {
    float bulge = exp(-pow(rho/0.15, 0.68)), disc = exp(-rho/scl), r = length(dL), bar = 0.0; vec3 discCol = base;
    if (v_q.x > 0.0) {
      float th = atan(dL.y, dL.x), logR = log(max(r, 0.10)/0.10)/v_q.x, warp = (fbm(dL*4.2, seed + 3.1) - 0.5)*1.1;
      float ph2 = 2.0*(th - logR) + seed*6.2832 + warp, ph4 = 4.0*(th - logR*1.04) + seed*3.7 + warp*1.3, armMain = pow(0.5 + 0.5*cos(ph2), 2.2), arm = clamp(armMain + 0.42*pow(0.5 + 0.5*cos(ph4), 3.0), 0.0, 1.35);
      float dustEdge = pow(0.5 + 0.5*cos(ph2 + 0.68), 4.0)*smoothstep(0.32, 0.78, fbm(dL*11.0 + warp, seed + 7.4)), clump = 0.55 + 0.95*fbm(dL*8.5 + 0.6*warp, seed);
      float ob = smoothstep(0.60, 0.86, fbm(dL*18.5 + 0.4*warp, seed + 13.7))*armMain, hii = smoothstep(0.68, 0.90, fbm(dL*24.0, seed + 21.3))*armMain, amt = face*smoothstep(0.05, 0.18, r)*(1.0 - smoothstep(0.88, 1.2, r));
      disc *= mix(1.0, (0.24 + 1.55*arm)*clump*(1.0 - 0.58*dustEdge*amt) + 0.65*ob + 0.55*hii, amt);
      discCol = mix(mix(base, vec3(0.68, 0.84, 1.0), clamp(ob*amt*0.75 + 0.25*armMain*amt, 0.0, 0.72)), vec3(1.0, 0.36, 0.56), clamp(hii*amt*0.85, 0.0, 0.65));
    } else disc *= 0.80 + 0.42*fbm(uvL*6.0, seed);
    if (v_q.y > 0.0) { float cb = cos(v_q.z), sb = sin(v_q.z); vec2 b = vec2(dL.x*cb + dL.y*sb, -dL.x*sb + dL.y*cb); bar = exp(-pow(abs(b.x)/v_q.y, 4.0) - pow(b.y/(v_q.y*0.28), 2.0))*face; }
    float lane = 1.0 - (1.0 - face)*0.78*clamp(0.65 + 0.65*fbm(vec2(uvL.x*8.0, uvL.y*24.0), seed + 9.2), 0.0, 1.0)*exp(-pow(uvL.y/0.095, 2.0))*smoothstep(0.06, 0.32, abs(uvL.x));
    float wb = bulgeShare*1.65*bulge + bar*0.95, wd = (1.0 - bulgeShare)*disc*lane; I = wb + wd; col = (warm*wb + discCol*wd)/max(I, 1e-4);
  } else if (mode < 1.5) { I = 1.15*exp(-4.1*pow(rho + 0.003, 0.3)); col = mix(base, warm, exp(-rho*2.8)*0.55); }
  else if (mode < 2.5) {
    vec2 wv = vec2(fbm(uvL*3.5, seed), fbm(uvL*3.5 + 5.2, seed + 1.7)) - 0.5; float n = fbm(uvL*6.0 + 0.85*wv, seed), hii = smoothstep(0.66, 0.88, fbm(uvL*16.0, seed + 8.3));
    I = exp(-rho/scl)*(0.30 + 2.0*n*n + 0.6*hii); col = mix(mix(base, vec3(0.72, 0.88, 1.0), clamp(n*0.45, 0.0, 0.45)), vec3(1.0, 0.38, 0.56), clamp(hii*0.75, 0.0, 0.6));
  } else {
    int nb = int(v_q.x + 0.5);
    for (int i = 0; i < 3; i++) { if (i >= nb) break; float a = seed*1.7 + float(i)*2.4 + 1.0; vec2 q = uvL - vec2(cos(a), sin(a))*(0.42 + 0.1*float(i)); I += exp(-dot(q, q)/(0.042 + 0.02*float(i - 2*(i/2))))*(0.75 + 0.5*fbm(q*12.0, seed + float(i)*3.1)); }
    col = mix(base, warm, 0.35);
  }
  vec3 c = col*(v_col.a*u_k*I*(1.0 - smoothstep(0.85, 1.25, rho))); if (max(c.r, max(c.g, c.b)) < 1e-5) discard; o = vec4(dither(gl_FragCoord.xy, outLdr(c)), 1.0);
}`;
export const COMET_VS = `#version 300 es
precision highp float; layout(location=0) in vec3 a_pos; layout(location=1) in vec2 a_uv; layout(location=2) in vec4 a_p; layout(location=3) in vec2 a_g;
uniform mat4 u_vp; out vec2 v_uv; out vec4 v_p; out vec2 v_g;
void main(){ gl_Position = u_vp * vec4(a_pos, 1.0); v_uv = a_uv; v_p = a_p; v_g = a_g; }`;
export const COMET_FS = `#version 300 es
precision highp float; in vec2 v_uv; in vec4 v_p; in vec2 v_g; out vec4 o; uniform float u_time; ${TONE_GLSL} ${NOISE2D_GLSL}
void main(){
  float u = v_uv.x, v = v_uv.y, act = v_p.x, seed = v_p.y, bend = v_p.z, foreshort = v_p.w, headR = max(v_g.x, 1e-4), aspW = max(v_g.y, 1e-4), cr = length(vec2(u/headR, v*(aspW/headR)));
  vec3 comaCol = vec3(1.15, 1.22, 1.28)*exp(-cr*cr*9.5) + vec3(0.32, 0.88, 0.86)*(0.42/(1.0 + 4.5*cr*cr)*smoothstep(2.4, 0.4, cr)), tailCol = vec3(0.0);
  if (u > -headR*0.6) {
    float tu = clamp(u, 0.0, 1.0), fadeU = smoothstep(-headR*0.5, headR*0.35, u)*pow(max(1.0 - tu, 0.0), 1.65)*smoothstep(1.0, 0.72, abs(v)), dv = v - bend*tu*tu;
    float ion = exp(-pow(v/mix(0.045, 0.16, tu), 2.0))*fadeU*(0.65 + 0.55*vnoise(vec2(tu*7.5 - u_time*0.45, v*14.0), seed))*0.65*foreshort;
    float dust = exp(-pow(dv/mix(0.09, 0.42, pow(tu, 0.8)), 2.0))*fadeU*(0.75 + 0.40*vnoise(vec2(tu*4.0, dv*8.5), seed + 5.1))*0.52*(0.35 + 0.65*foreshort);
    tailCol = vec3(0.28, 0.62, 1.25)*ion + vec3(1.05, 0.86, 0.62)*dust;
  }
  vec3 c = (comaCol + tailCol)*clamp(0.45 + 0.55*act, 0.25, 1.85); if (max(c.r, max(c.g, c.b)) < 1e-4) discard; o = vec4(outLdr(c), 1.0);
}`;
export const IMAGE_VS = `#version 300 es
precision highp float; layout(location=0) in vec3 a_pos; layout(location=1) in vec2 a_uv; layout(location=2) in vec2 a_st; layout(location=3) in vec4 a_rho;
uniform mat4 u_vp; out vec2 v_uv; out vec2 v_st; out vec4 v_rho;
void main(){ gl_Position = u_vp * vec4(a_pos, 1.0); v_uv = a_uv; v_st = a_st; v_rho = a_rho; }`;
export const IMAGE_FS = `#version 300 es
precision highp float; precision highp sampler2D; in vec2 v_uv; in vec2 v_st; in vec4 v_rho; out vec4 o;
uniform sampler2D u_tex; uniform float u_alpha, u_black, u_gain, u_ba; uniform int u_maskN; uniform vec3 u_mask[64]; ${INVT} ${LENS_GLSL} ${LENS_FRAG_GLSL}
void main(){
  vec2 ux = dFdx(v_uv), uy = dFdy(v_uv), sx = dFdx(v_st), sy = dFdy(v_st), sh = lensShift(v_rho), uv = v_uv + ux*sh.x + uy*sh.y, st = v_st + sx*sh.x + sy*sh.y;
  float e = max(2.0/float(textureSize(u_tex, 0).x), 1.5*max(fwidth(uv.x), fwidth(uv.y)));
  vec2 own = clamp((uv + e)/(2.0*e), 0.0, 1.0)*clamp((1.0 + e - uv)/(2.0*e), 0.0, 1.0); if (own.x*own.y <= 0.0) discard;
  float rho = length(st), clip = 1.0 - smoothstep(0.9, 1.0, rho); if (clip <= 0.0) discard;
  vec3 t = textureGrad(u_tex, uv, ux, uy).rgb; float m = 0.0;
  for (int i = 0; i < 64; i++) { if (i >= u_maskN) break; vec3 d = u_mask[i]; m = max(m, 1.0 - smoothstep(0.8*d.z, d.z, length(vec2(st.x - d.x, (st.y - d.y)*u_ba)))); }
  if (m > 0.0) t = mix(t, min(t, textureLod(u_tex, uv, 4.0).rgb + 0.06), m);
  vec3 a = clamp((t - u_black)/(1.0 - u_black), 0.0, 1.0)*u_gain; float k = clip*u_alpha*own.x*own.y;
#ifdef LDR
  vec3 c = a*k;
#else
  vec3 lin = pow(a, vec3(2.2)); float Y = dot(lin, vec3(0.2126, 0.7152, 0.0722)); vec3 c = Y > 1e-6 ? lin*(invT(pow(Y, 1.0/2.2))/Y)*k : vec3(0.0);
#endif
  if (max(c.r, max(c.g, c.b)) < 1e-5) discard; o = vec4(c, 1.0);
}`;

export const LENS_UNIFORMS = ['u_lens', 'u_lensCount'], LENS_FRAG_UNIFORMS = [...LENS_UNIFORMS, 'u_res', 'u_tan', 'u_v2w'];
export const IMAGE_UNIFORMS = ['u_vp', 'u_tex', 'u_alpha', 'u_black', 'u_gain', 'u_ba', 'u_maskN', 'u_mask', ...LENS_FRAG_UNIFORMS];
export const SPRITE_UNIFORMS_STAR = ['u_vp', 'u_eye', 'u_toPc', 'u_expo', 'u_limit', 'u_dpr', 'u_maxPt', 'u_sig', 'u_skip', 'u_dtYears', 'u_img', ...LENS_UNIFORMS];
export const COMET_UNIFORMS = ['u_vp', 'u_time'];
export const BODY_UNIFORMS = ['u_rect', 'u_tan', 'u_ringR', 'u_c', 'u_col', 'u_light', 'u_pole', 'u_atmCol', 'u_lightCol', 'u_exoA', 'u_exoB', 'u_exoC', 'u_v2w', 'u_body', 'u_kind', 'u_u', 'u_surf', 'u_glow', 'u_time',
  'u_evid', 'u_w', 'u_ext', 'u_pix', 'u_ring', 'u_band', 'u_atm', 'u_gran', 'u_gamp', 'u_spots', 'u_seed', 'u_texFlags', 'u_pMat', 'u_exo', 'u_tex', 'u_clouds', 'u_night', 'u_ringTex'];
