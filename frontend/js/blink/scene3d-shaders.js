// GLSL ES 3.00 sources for scene3d.js. Compiled by makeProgram(); `#define LDR` is added when there is no HDR target.
import { TONE_GLSL } from './scene3d-gl.js';

// Display-referred intensity (what tier 1 wrote straight to the canvas) -> linear HDR value that tonemaps (ACES + sRGB)
// back to about the same pixel. Above 1 it keeps going, so bright stars reach well past white and feed the bloom.
const INVT = `
float invT(float a){
#ifdef LDR
  return clamp(a, 0.0, 1.0);
#else
  a = clamp(a, 0.0, 1.0);
  if (a < 0.3) return 0.069*pow(a/0.3, 2.2);
  if (a < 0.6) return mix(0.069, 0.216, (a-0.3)/0.3);
  if (a < 0.8) return mix(0.216, 0.49, (a-0.6)/0.2);
  if (a < 0.95) return mix(0.49, 1.6, (a-0.8)/0.15);
  return mix(1.6, 3.0, (a-0.95)/0.05);
#endif
}
vec3 invT3(vec3 c){ return vec3(invT(c.r), invT(c.g), invT(c.b)); }
float starY(float x){
#ifdef LDR
  return min(x, 1.0);
#else
  return invT(min(x, 1.0)) + 0.5*log2(max(x, 1.0));
#endif
}
`;

// Interleaved gradient noise (Jimenez 2014): the galaxy and nebula glows add (h - 0.5) / 255 to what they write, before the additive blend into an 8-bit target (section 19.3.5).
// +-1/2 of an 8-bit step of interleaved-gradient noise, faded in over the glow's own first step (c: the colour about to be written), so the
// empty corners of a glow's quad get none and its edge does not show (section 19.3.5)
const DITHER_GLSL = `vec3 dither(vec2 p, vec3 c){ float d = (fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))) - 0.5) / 255.0; return c + d * clamp(max(c.r, max(c.g, c.b)) * 255.0, 0.0, 1.0); }`;

// Gravitational lensing (docs/object-framework.md sections 22.4 to 22.6): the GLSL port of lensing.js, function for function (alphaHat, alphaHatPrime, taperWeight,
// deflection, deflectionPrime, deflectVec, rotateBy, inverseDirSum, forwardImage). The lens block is what packLenses(items, pxPerRad).data holds:
//   u_lens[3 i] = (dir.xyz, Dd), u_lens[3 i + 1] = (thetaEInf, thetaC, taperIn, taperOut), u_lens[3 i + 2] = (mode, rsDrawn, 0, 0), i < u_lensCount <= MAX_LENSES (4).
// Lengths (Dd, rsDrawn, the star's rel) are in the frame's units, whatever they are (pc, AU, Mpc): only ratios matter. Angles are radians.
// highp throughout: the ratios (rsDrawn / Dd is 1e-13 at 0.01 pc against Mpc distances) stay far inside the float range, and every angle is taken as atan(|n x l|, n . l).
export const LENS_GLSL = `
const int MAX_LENSES = 4;
uniform vec4 u_lens[12];
uniform int u_lensCount;
const float LENS_MU_MAX = 1e4, LENS_HALF_PI = 1.5707963, LENS_TINY = 1e-30;
struct Lens { vec3 dir; float Dd, thetaE, thetaC, taperIn, taperOut, rs; };
Lens lensAt(int i){
  vec4 A = u_lens[3*i], B = u_lens[3*i + 1], C = u_lens[3*i + 2];
  return Lens(A.xyz, A.w, B.x, B.y, B.z, B.w, C.y);
}
float alphaHat(float b, float m){                                  // 4 x + 15 pi / 4 x^2 + 128 / 3 x^3, x = m / b, held inside 2 b_crit (= 10.392 m) as K / b
  float bc2 = 10.392*m, bb = max(b, bc2), x = m/bb;
  float a = x*(4.0 + x*(11.780972 + 42.666668*x));
  return b >= bc2 ? a : a*bc2/max(b, LENS_TINY);
}
float alphaHatPrime(float b, float m){
  float bc2 = 10.392*m;
  if (b < bc2) return -alphaHat(b, m)/max(b, LENS_TINY);
  float x = m/b;
  return -x*(4.0 + x*(23.561945 + 128.0*x))/b;
}
float taperWeight(float t, Lens L){
  if (!(L.taperOut > 0.0)) return 1.0;
  float s = clamp((t - L.taperIn)/(L.taperOut - L.taperIn), 0.0, 1.0);
  return 1.0 - s*s*(3.0 - 2.0*s);
}
float taperWeightPrime(float t, Lens L){
  if (!(L.taperOut > L.taperIn) || t <= L.taperIn || t >= L.taperOut) return 0.0;
  float w = L.taperOut - L.taperIn, s = (t - L.taperIn)/w;
  return -6.0*s*(1.0 - s)/w;
}
float deflection(float t, Lens L, float rho){                      // rho w(theta) alphaHat(Dd sin theta), theta >= 0
  if (!(t > 0.0) || t >= LENS_HALF_PI || !(rho > 0.0)) return 0.0;
  return rho*taperWeight(t, L)*alphaHat(L.Dd*sin(t), 0.5*L.rs);
}
float deflectionPrime(float t, Lens L, float rho){
  if (!(t > 0.0) || t >= LENS_HALF_PI || !(rho > 0.0)) return 0.0;
  float b = L.Dd*sin(t), m = 0.5*L.rs;
  return rho*(taperWeightPrime(t, L)*alphaHat(b, m) + taperWeight(t, L)*alphaHatPrime(b, m)*L.Dd*cos(t));
}
vec3 deflectVec(vec3 n, Lens L, float rho){                        // the tangent vector at n of length alpha that points toward the lens axis
  float c = dot(n, L.dir), s = length(cross(n, L.dir));
  if (s < 1e-12 || !(rho > 0.0)) return vec3(0.0);
  float a = deflection(atan(s, c), L, rho)/s;
  return a*(L.dir - c*n);
}
vec3 rotateBy(vec3 n, vec3 v){                                     // Rodrigues: n moved along the great circle toward v by the angle |v|
  float phi = length(v);
  if (phi < 1e-20) return n;
  return n*cos(phi) + v*(sin(phi)/phi);
}
vec3 deflectSum(vec3 n, vec4 rhos){                                // the lenses' deflection vectors added (single plane, N&B eq. 10); rhos[i] belongs to lens i
  vec3 v = vec3(0.0);
  for (int i = 0; i < MAX_LENSES; i++) { if (i >= u_lensCount) break; v += deflectVec(n, lensAt(i), rhos[i]); }
  return v;
}
vec3 inverseDirSum(vec3 n, vec4 rhos){ return rotateBy(n, deflectSum(n, rhos)); }
// Image k (0 the + image, 1 the - image) of a point source at the angle bAbs >= 0 from the lens axis: two Newton steps from the point-lens seed.
// Returns (theta, |mu|, dropped): theta is signed (the - image is negative, on the other side of the axis), mu is 0 when |theta| < thetaC.
vec3 forwardImage(float bAbs, Lens L, float rho, int k){
  float tE = L.thetaE*sqrt(rho), root = sqrt(bAbs*bAbs + 4.0*tE*tE);
  float th = k == 0 ? 0.5*(bAbs + root) : -2.0*tE*tE/(bAbs + root);   // the - seed is (bAbs - root) / 2 written without the cancellation
  for (int i = 0; i < 2; i++) {
    float a = abs(th), d = deflection(a, L, rho), al = th < 0.0 ? -d : d, fp = 1.0 - deflectionPrime(a, L, rho);
    if (abs(fp) > 1e-12) th -= (th - al - bAbs)/fp;
  }
  float a = abs(th), fp = 1.0 - deflectionPrime(a, L, rho), mu = LENS_MU_MAX;
  if (bAbs > 0.0 && fp > 1e-12) mu = min(LENS_MU_MAX, abs(th/bAbs/fp));
  bool dropped = a < L.thetaC;
  return vec3(th, dropped ? 0.0 : mu, dropped ? 1.0 : 0.0);
}
`;
// The inverse map for a fragment (billboards): the screen shift in device px (y up) from this pixel to where the source of this pixel's light is seen. The caller adds
// J . shift to its pattern coordinates, J = (dFdx(uv), dFdy(uv)). Needs the view: u_res (canvas px), u_tan (tan of the half fields) and u_v2w (view to world, as SKY_FS).
// Nothing happens (0) when no lens is active, no lens has a source in reach (rhos all 0) or the shift is under 0.05 px (section 22.6: the early-out).
export const LENS_FRAG_GLSL = `
uniform vec2 u_res, u_tan;
uniform mat3 u_v2w;
vec2 lensShift(vec4 rhos){
  if (u_lensCount == 0 || max(max(rhos.x, rhos.y), max(rhos.z, rhos.w)) <= 0.0) return vec2(0.0);
  vec2 nd = gl_FragCoord.xy/u_res*2.0 - 1.0;
  vec3 d = vec3(nd*u_tan, -1.0), n = normalize(u_v2w*d);
  vec3 v = deflectSum(n, rhos);
  float S = 0.5*u_res.y/u_tan.y;                                   // device px per radian at the screen centre
  if (length(v)*S < 0.05) return vec2(0.0);
  vec3 db = rotateBy(n, v)*u_v2w;                                  // back to view space: the transpose
  if (db.z > -1e-4) return vec2(0.0);                              // the source direction is not in front of the camera
  return (db.xy/(-db.z) - d.xy)*S;
}
`;

// Stars: 10 floats per vertex (x y z abs r g b vx vy vz): the position at 2016.0 and the velocity (pc/yr in the galaxy buffer, AU/yr relative to the host in a system
// frame's buffer), drawn at pos + vel * u_dtYears (section 21.6.2). The shader subtracts the eye in the current frame's units and gets the
// distance in pc from u_toPc. u_skip lists star indices drawn elsewhere (the near-camera stars, drawn from exact doubles).
export const STAR_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 a_pos;
layout(location=1) in float a_abs;
layout(location=2) in vec3 a_col;
layout(location=3) in vec3 a_vel;
uniform mat4 u_vp;
uniform vec3 u_eye;
uniform float u_toPc, u_expo, u_limit, u_dpr, u_maxPt, u_sig, u_dtYears;
uniform int u_skip[16];
uniform int u_img;                                           // lensing: 0 the first draw (the + image, or the star itself), 1 the second draw (the - image)
${LENS_GLSL}
out vec3 v_col;
out float v_amp;
out vec4 v_psf;                                              // core sigma, wing radius, sprite radius, sprite size (device px)
// One point-spread function for every star, as in a real eye or camera: a tight core plus faint power-law wings
// (Moffat, beta 1.5, so ~r^-3). Brightness only scales it. A faint star is a dim point; a bright one saturates its core
// and lights up more of its wings, so it looks bigger exactly the way a bright star does in a photograph.
const float WING = 0.075, WING_R = 2.1, VISIBLE = 0.01;      // wing peak (of the core's), wing scale (CSS px), cut-off
void main(){
  for (int i = 0; i < 16; i++) if (gl_VertexID == u_skip[i]) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; v_col = vec3(0.0); v_amp = 0.0; v_psf = vec4(1.0); return; }
  vec3 rel = a_pos + a_vel*u_dtYears - u_eye;
  float dist = max(length(rel)*u_toPc, 1e-9);
  float m = a_abs + 2.1714724*log(dist) - 5.0;               // apparent magnitude: 5 log10(d) - 5 + M
  float flux = exp(-0.9210340*(m - u_limit));                // 10^(-0.4 (m - limit)): 1 at the limit
  // Lensing, the forward map (section 22.4.2): the star's offset beta from the lens with the largest theta_E / beta is replaced by one of its two images, theta+ in
  // the first draw and theta- in the second, with the flux times |mu|. A star in front of the lens (rho = 0) stays as it is, in the first draw only.
  if (u_lensCount > 0) {
    float dRel = max(length(rel), LENS_TINY), bestScore = 0.0, bestRho = 0.0, bestBeta = 0.0;
    int best = -1;
    vec3 nS = rel/dRel;
    for (int i = 0; i < MAX_LENSES; i++) {
      if (i >= u_lensCount) break;
      Lens L = lensAt(i);
      vec3 dd = rel - L.dir*L.Dd;
      float rho = dot(dd, L.dir) > 0.0 ? min(1.0, length(dd)/dRel) : 0.0;
      if (!(rho > 0.0)) continue;
      float beta = atan(length(cross(nS, L.dir)), dot(nS, L.dir));
      float score = L.thetaE*sqrt(rho)/max(beta, 1e-9);
      if (score > bestScore) { bestScore = score; best = i; bestRho = rho; bestBeta = beta; }
    }
    bool hide = false;
    if (best < 0) hide = u_img == 1;
    else {
      Lens L = lensAt(best);
      vec3 im = forwardImage(bestBeta, L, bestRho, u_img);
      if (im.z > 0.5) hide = true;
      else {
        float c = dot(nS, L.dir), s = length(cross(nS, L.dir));
        vec3 t = s > 1e-9 ? (nS - c*L.dir)/s : normalize(cross(L.dir, abs(L.dir.z) < 0.9 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0)));
        rel = (L.dir*cos(im.x) + t*sin(im.x))*dRel;
        flux *= im.y;
      }
    }
    if (hide) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; v_col = vec3(0.0); v_amp = 0.0; v_psf = vec4(1.0); return; }
  }
  gl_Position = u_vp * vec4(rel, 1.0);
  // Peak display intensity: the intensity law of tier 1 (0.3 sqrt(flux)), times the exposure. Above 1 the core saturates.
  float x = 0.3*sqrt(flux)*u_expo*max(max(a_col.r, a_col.g), a_col.b);
  float rw = WING_R*u_dpr;
  float rWing = rw*pow(max(x*WING/VISIBLE, 1.0), 1.0/3.0);   // where x * wing(r) falls to the visible cut-off
  float rad = clamp(max(rWing, 3.0*u_sig + 1.0), 1.0, 0.5*min(40.0*u_dpr, u_maxPt));
  gl_PointSize = 2.0*ceil(rad);
  v_psf = vec4(u_sig, rw, rad, gl_PointSize);
  v_col = a_col; v_amp = x;
}`;
// Planets and small bodies: x y z, CSS px size, alpha, r g b. Positions are relative to u_eye. A NEGATIVE size marks a hollow
// marker (a derived record, section 7.1): the sprite is |size| px wide and the fragment shader draws a ring instead of a dot.
export const POINT_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 a_pos;
layout(location=1) in vec2 a_style;
layout(location=2) in vec3 a_col;
uniform mat4 u_vp;
uniform vec3 u_eye;
uniform float u_dpr;
out vec3 v_col;
out float v_head;
out float v_ring;
void main(){
  gl_Position = u_vp * vec4(a_pos - u_eye, 1.0);
  gl_PointSize = abs(a_style.x) * u_dpr;
  v_col = a_col * a_style.y; v_head = 0.0; v_ring = a_style.x < 0.0 ? 1.0 : 0.0;
}`;
// A gaussian core with a faint halo that reaches zero at the sprite edge.
export const SPRITE_FS = `#version 300 es
precision highp float;
in vec3 v_col;
in float v_head;
in float v_ring;
out vec4 o;
${INVT}
void main(){
  vec2 p = gl_PointCoord*2.0 - 1.0;
  float r2 = dot(p, p);
  if (r2 >= 1.0) discard;
  float k = (exp(-4.0*r2) + 0.12*exp(-1.2*r2)) * (1.0 - r2*r2);
  // Hollow marker: a ring (peak at 0.72 of the radius, about 0.4 wide) instead of the filled core; solid markers are unchanged.
  if (v_ring > 0.5) k = clamp(1.0 - abs(sqrt(r2) - 0.72)/0.2, 0.0, 1.0);
  // The profile is applied in display space, as tier 1 did, then mapped to linear: gaussian tails stay as thin as before.
  o = vec4(invT3(v_col * k) + (v_col / max(max(v_col.r, max(v_col.g, v_col.b)), 1e-4)) * (v_head * k * k * 0.5), 1.0);
}`;
// Stars: the point-spread function of STAR_VS. The core's value at each pixel is the gaussian's average over that
// pixel's square (a product of erf differences), normalised so a star centred on a pixel peaks at v_amp. It is exact for
// sub-pixel cores, so faint stars keep their brightness and shape as they move instead of snapping between a 1-pixel and
// a 2x2 dot. The display -> linear map works on the brightest channel and keeps the hue (per channel, a bright blue
// star got a dark, saturated blue centre). What is above white goes on as HDR headroom, which feeds the bloom.
export const STAR_FS = `#version 300 es
precision highp float;
in vec3 v_col;
in float v_amp;
in vec4 v_psf;
out vec4 o;
${INVT}
float erfA(float x){                                         // Winitzki: erf to about 1e-4
  float x2 = x*x, ax2 = 0.147*x2;
  return sign(x)*sqrt(1.0 - exp(-x2*(1.2732395 + ax2)/(1.0 + ax2)));
}
float boxG(float x, float k){ return erfA((x + 0.5)*k) - erfA((x - 0.5)*k); }
const float WING = 0.075;                                    // must match STAR_VS
void main(){
  vec2 d = (gl_PointCoord - 0.5)*v_psf.w;                   // offset from the star in device px (sub-pixel exact)
  float k = 0.70710678/v_psf.x, c0 = boxG(0.0, k);
  float core = boxG(d.x, k)*boxG(d.y, k)/(c0*c0);
  float r2 = dot(d, d), e2 = r2/(v_psf.z*v_psf.z);
  float q = 1.0 + r2/(v_psf.y*v_psf.y);
  float wing = e2 < 1.0 ? WING/(q*sqrt(q))*(1.0 - e2)*(1.0 - e2) : 0.0;
  float I = v_amp*(core + wing);
  if (I < 1e-4) discard;
  vec3 hue = v_col/max(max(v_col.r, v_col.g), max(v_col.b, 1e-4));
  o = vec4(hue*(invT(min(I, 1.0)) + 0.5*log2(max(I, 1.0))), 1.0);
}`;
// Lines: x y z, rgba, and a_line = (t, mode). t is the fraction of the path (0..1), mode the style of section 20.4.4: 0 solid (measured), 1 dashed
// (derived), 2 dotted (illustrative). The pattern is keyed by the path fraction, like the Evidence ring's dashes (BB_FS, section 16.10): a fixed number
// of dashes around an orbit, half on (dashed) or 30 % on (dotted), so the same orbit looks the same at any zoom.
export const LINE_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 a_pos;
layout(location=1) in vec4 a_col;
layout(location=2) in vec2 a_line;
uniform mat4 u_vp;
uniform vec3 u_eye;
out vec4 v_col;
out vec2 v_line;
void main(){ gl_Position = u_vp * vec4(a_pos - u_eye, 1.0); v_col = a_col; v_line = a_line; }`;
export const LINE_FS = `#version 300 es
precision highp float;
in vec4 v_col;
in vec2 v_line;
out vec4 o;
uniform float u_a;                                         // an overall alpha (the cone outline fades with galaxyFade)
${INVT}
void main(){
  if (v_line.y > 0.5) {
    float ph = fract(v_line.x * (v_line.y > 1.5 ? 120.0 : 56.0));
    if (ph > (v_line.y > 1.5 ? 0.3 : 0.55)) discard;
  }
  o = vec4(invT3(v_col.rgb * v_col.a * u_a), 1.0);
}`;

// Impostor spheres: a screen rectangle per body (u_rect, NDC), a ray-sphere intersection per pixel. u_c is the sphere
// centre in view space in units of the sphere's radius, computed on the CPU in doubles, so it is exact from 1 R to kpc.
export const BODY_VS = `#version 300 es
precision highp float;
uniform vec4 u_rect;
out vec2 v_ndc;
void main(){
  vec2 c = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1));
  v_ndc = mix(u_rect.xy, u_rect.zw, c);
  gl_Position = vec4(v_ndc, 0.0, 1.0);
}`;
export const BODY_FS = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec2 v_ndc;
out vec4 o;
uniform vec2 u_tan, u_ringR;
uniform vec3 u_c, u_col, u_light, u_pole, u_atmCol, u_lightCol, u_exoA, u_exoB, u_exoC;
uniform mat3 u_v2w, u_body;
uniform int u_kind;                       // 0 star, 1 planet
uniform float u_u, u_surf, u_glow, u_time, u_evid, u_w, u_ext, u_pix, u_ring, u_band, u_atm;
uniform float u_gran, u_gamp, u_spots, u_seed;   // granule size (stellar radii), granulation contrast, starspots on/off, per-star seed
uniform vec4 u_texFlags;                  // x hasTex, y hasClouds, z hasNight, w hasRingTex
uniform vec4 u_pMat;                      // x bump, y ocean, z rough, w atmAmp
uniform vec4 u_exo;                       // x archetype (0 off, 1 lava, 2 rocky, 3 temperate, 4 subneptune, 5 gasgiant), y seed, z heat, w param
uniform sampler2D u_tex, u_clouds, u_night, u_ringTex;
${TONE_GLSL}
float hash(vec3 p){ p = fract(p*0.3183099 + 0.1); p *= 17.0; return fract(p.x*p.y*p.z*(p.x + p.y + p.z)); }
float vnoise(vec3 x){
  vec3 i = floor(x), f = fract(x); f = f*f*(3.0 - 2.0*f);
  return mix(mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
}
uvec3 pcg3d(uvec3 v){
  v = v*1664525u + 1013904223u;
  v.x += v.y*v.z; v.y += v.z*v.x; v.z += v.x*v.y;
  v ^= v >> 16u;
  v.x += v.y*v.z; v.y += v.z*v.x; v.z += v.x*v.y;
  return v;
}
vec3 hash3i(vec3 c){ return vec3(pcg3d(uvec3(ivec3(floor(c)) + 1048576)))*(1.0/4294967295.0); }
// Cellular (Worley) noise: distance to the nearest and second-nearest feature point, and a random value for the nearest
// cell. Feature points wander slowly, so the cells evolve the way granules do.
vec3 worley(vec3 x, float tm){
  vec3 i = floor(x), f = x - i;
  float F1 = 9.0, F2 = 9.0, id = 0.0;
  for (int k = -1; k <= 1; k++) for (int j = -1; j <= 1; j++) for (int l = -1; l <= 1; l++) {
    vec3 g = vec3(float(l), float(j), float(k));
    vec3 hh = hash3i(i + g);
    vec3 r = g + 0.5 + 0.38*sin(tm + 6.2831853*hh) - f;
    float dd = dot(r, r);
    if (dd < F1) { F2 = F1; F1 = dd; id = hh.x; } else if (dd < F2) F2 = dd;
  }
  return vec3(sqrt(F1), sqrt(F2), id);
}
// Granules: bright cell interiors, narrow dark lanes between them, cell-to-cell variation. Roughly zero mean.
// The cell field is domain-warped, so cells are irregular rather than a tiling, and each granule is a soft dome.
float granules(vec3 p, float tm){
  p += 1.4*(vec3(vnoise(p*0.4), vnoise(p*0.4 + 7.1), vnoise(p*0.4 + 13.7)) - 0.5);
  vec3 w = worley(p, tm);
  float lane = 1.0 - smoothstep(0.0, 0.3, w.y - w.x);
  float dome = 1.0 - smoothstep(0.0, 0.9, w.x);
  float fine = vnoise(p*3.1 + 5.0) - 0.5;                    // texture inside the cells
  return 0.9*dome*(0.6 + 0.8*w.z) + 0.25*fine - 0.3*lane - 0.5;
}
// Starspots: up to six, in the active latitudes (8 to 35 degrees), umbra and penumbra, edges anti-aliased by fp.
float starspots(vec3 s, float fp){
  float I = 1.0;
  for (int i = 0; i < 6; i++) {
    vec3 hh = hash3i(vec3(float(i), u_seed, 7.0));
    if (hh.x < 0.4) continue;
    float lat = (0.14 + 0.47*hh.y)*(hh.z < 0.5 ? -1.0 : 1.0), lon = 6.2831853*fract(hh.x*7.13 + hh.y*3.7);
    vec3 c = vec3(cos(lat)*cos(lon), cos(lat)*sin(lon), sin(lat));
    float r = 0.012 + 0.032*fract(hh.z*13.1), dd = length(s - c), e = max(fp, 1e-4);
    float pen = 1.0 - smoothstep(r - e, r + e, dd), umb = 1.0 - smoothstep(0.42*r - e, 0.42*r + e, dd);
    I *= 1.0 - 0.32*pen - 0.5*umb;
  }
  return I;
}
// Orthonormal octave rotation matrix so 3D fBM has no grid-aligned artefacts.
const mat3 FBM_ROT = mat3(0.00, 0.80, 0.60, -0.80, 0.36, -0.48, -0.60, -0.48, 0.64);
float fbm3(vec3 p){
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 3; i++) { v += a*vnoise(p); p = FBM_ROT*p*2.03 + vec3(11.3, 7.1, 5.7); a *= 0.5; }
  return v/0.875;
}
float fbm5(vec3 p){
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) { v += a*vnoise(p); p = FBM_ROT*p*2.04 + vec3(13.1, 7.7, 5.3); a *= 0.5; }
  return v/0.96875;
}
// Procedural impact crater field in 3D: bowl depression + raised rim around Worley cell centres.
float craterLayer(vec3 p){
  vec3 w = worley(p, 0.0);
  float r = w.x;
  float mask = step(0.42, w.z);
  float bowl = -0.34*(1.0 - smoothstep(0.0, 0.27, r));
  float rim = 0.16*exp(-pow((r - 0.31)/0.075, 2.0));
  return mask*(bowl + rim);
}
// Procedural exoplanet terrain elevation (used for both shading and 3D finite-difference bump normals).
float exoElevation(vec3 sb, vec3 off, float et, float param){
  vec3 q = sb*2.7 + off;
  vec3 warp = vec3(fbm3(q + vec3(1.7, 9.2, 4.1)), fbm3(q + vec3(8.3, 2.8, 6.4)), fbm3(q + vec3(3.5, 6.9, 1.9))) - 0.5;
  float h = fbm5(q + 0.65*warp);
  if (et > 1.5 && et < 2.5) {
    h += (0.55 + 0.55*param)*(craterLayer(sb*3.6 + off*0.7) + 0.5*craterLayer(sb*8.4 + off*1.3 + 5.0));
  }
  return h;
}
// Signed distance field for an irregular 3D asteroid inside the unit bounding sphere.
float asteroidSdf(vec3 p, vec3 ax, vec3 off){
  vec3 pa = p/max(ax, vec3(0.3));
  float base = (length(pa) - 0.72)*min(ax.x, min(ax.y, ax.z));
  float disp = (fbm3(p*1.9 + off) - 0.5)*0.22 + 0.075*craterLayer(p*3.6 + off*0.7);
  return base - disp;
}
// Ring sample at radius rr in planetary radii: returns (linear RGB, optical depth alpha).
vec4 sampleRing(float rr){
  float u = clamp((rr - u_ringR.x)/max(u_ringR.y - u_ringR.x, 1e-4), 0.0, 1.0);
  if (u_texFlags.w > 0.5) {
    vec4 rt = texture(u_ringTex, vec2(u, 0.5));
    float fine = 0.92 + 0.08*sin(rr*190.0 + 2.0*sin(rr*47.0));
    return vec4(mix(rt.rgb*2.1, vec3(0.76, 0.66, 0.50), 0.28)*fine, rt.a);
  }
  float band = 0.55 + 0.45*sin(rr*70.0 + 3.0*sin(rr*23.0));
  float ra = rr < 1.24 ? 0.0 : rr < 1.53 ? 0.35 : rr < 1.95 ? 0.9 : rr < 2.03 ? 0.04 : 0.7;
  ra *= 0.75 + 0.25*band;
  return vec4(vec3(0.72, 0.58, 0.38)*(0.55 + 0.45*band), ra);
}
void main(){
  vec3 d = normalize(vec3(v_ndc*u_tan, -1.0));
  float t = dot(d, u_c);
  vec3 q = u_c - t*d;                                          // stable at distance: no (b^2 - c^2) cancellation
  float h = length(q);
  float cov = t > 0.0 ? clamp((1.0 - h)/(u_pix*length(u_c)) + 0.5, 0.0, 1.0) : 0.0;   // anti-aliased edge
  float h2 = min(h*h, 0.9999);
  float t0 = t - sqrt(1.0 - h2);
  vec3 n = normalize(t0*d - u_c);
  // Continuous spherical UVs and seam-free derivatives computed outside divergent branches (zero 180-deg seam).
  vec3 sBody = normalize(u_body * n);
  vec2 eqUv = vec2(0.5 + atan(sBody.y, sBody.x)*0.1591549431, 0.5 - asin(clamp(sBody.z, -1.0, 1.0))*0.3183098862);
  float uAlt = fract(eqUv.x + 0.5);
  float dux = abs(dFdx(eqUv.x)) < abs(dFdx(uAlt)) ? dFdx(eqUv.x) : dFdx(uAlt);
  float duy = abs(dFdy(eqUv.x)) < abs(dFdy(uAlt)) ? dFdy(eqUv.x) : dFdy(uAlt);
  vec2 duvDx = vec2(dux, dFdx(eqUv.y)), duvDy = vec2(duy, dFdy(eqUv.y));
  vec3 rgb = vec3(0.0); float a = 0.0;
  if (u_kind == 0) {
    if (cov > 0.0) {
      float mu = clamp(dot(n, -d), 0.0, 1.0);
      // Limb darkening per channel: blue darkens more than red, so the limb is darker and redder, as in white-light
      // photographs of the Sun.
      // Quadratic law, I = 1 - a(1 - mu) - b(1 - mu)^2, with a + b ~ 1.15 u (the Sun in V: a 0.47, b 0.23).
      vec3 uc = u_u*vec3(0.82, 1.0, 1.18), om = vec3(1.0 - mu);
      vec3 I = pow(max(1.0 - 0.8*uc*om - 0.35*uc*om*om, 0.04), vec3(1.4));   // with a photographic contrast curve
      float g = 1.0;
      vec3 plageTint = vec3(1.0);
      if (u_evid < 0.5) {                                      // illustrative surface: macro plasma turbulence, granulation, network, spots
        vec3 s = u_v2w*n;                                      // surface point on the unit sphere, world-fixed
        float fp = u_pix*t0/max(mu, 0.08);                     // one pixel's size on the surface, in stellar radii
        float tm = u_time*0.08, ctr = 0.35 + 0.65*mu;          // granulation contrast fades towards the limb
        // Intermediate-scale convective plasma & magnetic active regions visible on any resolved star disc (> ~12 px).
        float wm = smoothstep(0.10, 0.018, fp);
        if (wm > 0.0) {
          vec3 sp0 = s*4.2 + vec3(u_seed*0.13, u_seed*0.29, u_seed*0.41);
          vec3 sw = vec3(fbm3(sp0 + vec3(tm*0.18, 0.0, 0.0)), fbm3(sp0 + vec3(4.3, -tm*0.15, 2.1)), fbm3(sp0 + vec3(8.7, 3.1, tm*0.14))) - 0.5;
          float plasma = fbm5(sp0*2.1 + 1.35*sw) - 0.5;
          float magNet = pow(1.0 - abs(2.0*fbm3(sp0*1.4 + 0.9*sw + 7.0) - 1.0), 3.0);
          float activeLat = exp(-pow((abs(s.z) - 0.34)/0.26, 2.0));
          float faculae = magNet*(0.28 + 0.72*(1.0 - mu)*(1.0 - mu))*(0.45 + 0.95*activeLat);
          float ampM = max(u_gamp, 0.055);
          g *= 1.0 + wm*(ampM*1.65*ctr*plasma + ampM*1.35*faculae);
          plageTint = mix(vec3(1.0), vec3(1.18, 1.08, 0.92), clamp(wm*faculae*0.7, 0.0, 0.45));
        }
        // Fine photospheric granulation once cells resolve across several pixels.
        float wg = smoothstep(1.5, 4.0, u_gran/fp);
        if (wg > 0.0) g += u_gamp*wg*ctr*(granules(s/u_gran, tm) + 0.5*wg*granules(s*(2.03/u_gran) + 17.0, tm*1.7));
        float sg = 18.0*u_gran, wsg = smoothstep(1.5, 4.0, sg/fp);
        if (wsg > 0.0) {                                       // supergranulation network: bright faculae towards the limb
          vec3 w = worley(s/sg + 31.0, tm*0.2);
          float net = 1.0 - smoothstep(0.0, 0.12, w.y - w.x);
          g *= 1.0 + wsg*(0.25*u_gamp*(1.0 - mu)*(1.0 - mu)*net*5.0 - 0.02*u_gamp*net);
        }
        if (u_spots > 0.5) g *= starspots(s, fp);
      }
      rgb = u_col*plageTint*I*(g*u_surf)*cov; a = cov;
    }
    if (cov < 1.0 && t > 0.0 && u_glow > 0.0) {                // glare + animated coronal streamers & chromospheric limb
      float x = max(h - 1.0, 0.0);
      float fall = 0.55*exp(-x*6.5) + 0.45/(1.0 + 22.0*x*x);
      float rayMod = 1.0;
      vec3 chromo = vec3(0.0);
      if (u_evid < 0.5) {
        vec3 nLimb = u_v2w*(-q/max(h, 1e-5));
        float ang = atan(nLimb.y, nLimb.x) + nLimb.z*1.7;
        float str1 = fbm3(nLimb*3.2 + vec3(u_time*0.035, -u_time*0.025, u_seed*0.1));
        float str2 = 0.5 + 0.5*sin(ang*7.0 + 3.5*str1 + u_seed);
        rayMod = 0.72 + 0.58*str1*(0.55 + 0.45*str2)*smoothstep(0.0, 0.25, x);
        // Thin fiery chromosphere & tiny prominence wisps hugging the limb (h = 1.0 .. 1.18).
        float prom = smoothstep(0.56, 0.86, fbm3(nLimb*9.0 + vec3(u_time*0.08, u_seed*0.2, 0.0)));
        float limb = exp(-x*26.0)*(0.45 + 1.15*prom*exp(-x*9.0));
        vec3 cHue = mix(vec3(1.0, 0.42, 0.18), vec3(0.75, 0.88, 1.0), clamp((u_col.b - u_col.r)*1.4 + 0.25, 0.0, 1.0));
        chromo = cHue*(u_glow*0.95*limb);
      }
      rgb += (u_col*u_glow*fall*rayMod + chromo)*smoothstep(u_ext, u_ext*0.52, h)*(1.0 - cov);
    }
  } else if (u_kind == 2) {                                    // close-up small body: dwarf planet or 3D ray-marched irregular asteroid
    vec3 L = normalize(u_light);
    float isDwarf = u_exo.x;
    float eseed = u_seed;
    vec3 off = vec3(eseed*0.37, eseed*0.71 + 3.3, eseed*0.53 + 7.9);
    if (isDwarf > 0.5) {
      if (cov > 0.0) {
        float mu = clamp(dot(n, -d), 0.0, 1.0), ndl = dot(n, L);
        float xyLen = length(sBody.xy);
        vec3 tEb = xyLen > 1e-4 ? vec3(-sBody.y/xyLen, sBody.x/xyLen, 0.0) : vec3(1.0, 0.0, 0.0);
        vec3 tNb = cross(sBody, tEb);
        vec3 tE = tEb*u_body, tN = tNb*u_body;
        float h0 = exoElevation(sBody, off, 2.0, 0.72);
        vec3 alb = mix(u_exoA, u_exoB, smoothstep(0.24, 0.62, h0));
        alb = mix(alb, u_exoC, smoothstep(0.64, 0.90, h0));
        float eps = clamp(u_pix*t0*1.4, 0.002, 0.025);
        float hE = exoElevation(normalize(sBody + eps*tEb), off, 2.0, 0.72);
        float hN = exoElevation(normalize(sBody + eps*tNb), off, 2.0, 0.72);
        vec3 nLit = normalize(n - 1.35*(clamp((hE - h0)/(eps*4.5), -0.65, 0.65)*tE + clamp((hN - h0)/(eps*4.5), -0.65, 0.65)*tN));
        float term = smoothstep(-0.08, 0.07, ndl);
        float mu0 = max(dot(nLit, L), 0.0);
        float ls = 1.65*mu0/(mu0 + max(mu, 0.08) + 0.12);
        float diff = mix(mu0, ls, u_pMat.z)*term;
        rgb = alb*(0.006 + diff)*u_surf*cov; a = cov;
      }
    } else if (t > 0.0 && h < 1.0) {
      // Sphere-trace irregular triaxial rocky asteroid inside the unit bounding sphere.
      vec3 ax = max(u_exo.yzw, vec3(0.4));
      float halfCh = sqrt(max(1.0 - h*h, 0.0));
      float tMin = max(0.0, t - halfCh), tMax = t + halfCh;
      vec3 roB = u_body*(-u_c), rdB = u_body*d;
      float tt = tMin, sd = 1.0;
      bool hit = false;
      for (int i = 0; i < 18; i++) {
        vec3 p = roB + rdB*tt;
        sd = asteroidSdf(p, ax, off);
        if (sd < 0.003) { hit = true; break; }
        tt += sd*0.85;
        if (tt > tMax) break;
      }
      if (hit) {
        vec3 p = roB + rdB*tt;
        float e = 0.006;
        vec3 gB = vec3(
          asteroidSdf(p + vec3(e,0,0), ax, off) - asteroidSdf(p - vec3(e,0,0), ax, off),
          asteroidSdf(p + vec3(0,e,0), ax, off) - asteroidSdf(p - vec3(0,e,0), ax, off),
          asteroidSdf(p + vec3(0,0,e), ax, off) - asteroidSdf(p - vec3(0,0,e), ax, off)
        );
        vec3 nA = normalize(gB*u_body);
        float mu = clamp(dot(nA, -d), 0.0, 1.0), ndl = dot(nA, L);
        float cr = craterLayer(p*5.5 + off*1.1);
        float det = fbm5(p*6.2 + off);
        vec3 alb = mix(u_exoA, u_exoB, smoothstep(0.22, 0.72, det + 0.45*cr));
        alb = mix(alb, u_exoC, smoothstep(0.68, 0.92, det + 0.6*cr)*0.75);
        float mu0 = max(ndl, 0.0);
        float ls = 1.65*mu0/(mu0 + max(mu, 0.08) + 0.12);
        float edgeA = clamp(smoothstep(0.0, 0.14, mu), 0.35, 1.0);
        rgb = alb*(0.006 + mix(mu0, ls, u_pMat.z)*smoothstep(-0.08, 0.07, ndl))*u_surf*edgeA;
        a = edgeA;
      }
    }
  } else {
    vec3 L = normalize(u_light);
    vec3 sph = vec3(0.0); float sa = 0.0;
    if (cov > 0.0) {
      float mu = clamp(dot(n, -d), 0.0, 1.0);
      float ndl = dot(n, L);
      bool hasTex = u_texFlags.x > 0.5 && u_evid < 0.5;
      bool isExo = !hasTex && u_exo.x > 0.5 && u_evid < 0.5;
      vec3 alb = mix(u_col, vec3(0.22), u_evid);
      if (hasTex) {
        alb = textureGrad(u_tex, eqUv, duvDx, duvDy).rgb;
      } else if (!isExo && u_band > 0.5 && u_evid < 0.5) {     // fallback illustrative cloud bands before texture loads
        float lat = asin(clamp(dot(n, u_pole), -1.0, 1.0));
        alb *= 0.84 + 0.3*(0.5 + 0.5*sin(lat*20.0 + 2.2*sin(lat*6.0)));
      }
      // Body-fixed tangent frame in view space (for micro-relief bump and cloud drop shadow).
      float xyLen = length(sBody.xy);
      vec3 tEb = xyLen > 1e-4 ? vec3(-sBody.y/xyLen, sBody.x/xyLen, 0.0) : vec3(1.0, 0.0, 0.0);
      vec3 tNb = cross(sBody, tEb);
      vec3 tE = tEb * u_body, tN = tNb * u_body;
      float ocean = 0.0, exoCloud = 0.0, exoCloudSh = 0.0;
      vec3 exoEmit = vec3(0.0);
      vec3 nLit = n;
      if (isExo) {
        float et = u_exo.x, eseed = u_exo.y, eheat = u_exo.z, epar = u_exo.w;
        vec3 off = vec3(eseed*0.37, eseed*0.71 + 4.1, eseed*0.53 + 9.3);
        if (et < 3.5) {
          // Rocky archetypes (1 lava, 2 rocky/cratered, 3 temperate/ocean): 3D elevation + finite-difference bump.
          float h0 = exoElevation(sBody, off, et, epar);
          float absLat = abs(sBody.z);
          if (et < 1.5) {                                      // 1. Lava / ultra-hot rocky world
            vec3 wv = vec3(fbm3(sBody*3.4 + off), fbm3(sBody*3.4 + off + 5.7), fbm3(sBody*3.4 + off + 11.3)) - 0.5;
            float crk = pow(1.0 - abs(2.0*fbm5(sBody*5.4 + 1.05*wv + off*0.6) - 1.0), 4.5);
            float sea = smoothstep(0.38 + 0.14*eheat, 0.23 + 0.10*eheat, h0);
            float dayMelt = smoothstep(-0.18, 0.72, ndl);
            alb = mix(u_exoA, u_exoB, smoothstep(0.24, 0.80, h0));
            exoEmit = u_exoC*(crk*(0.45 + 0.85*dayMelt) + sea*(0.22 + 1.15*dayMelt))*(0.45 + 0.85*eheat);
          } else if (et < 2.5) {                               // 2. Cratered / desert / icy rocky world
            alb = mix(u_exoA, u_exoB, smoothstep(0.24, 0.62, h0));
            alb = mix(alb, u_exoC, smoothstep(0.58, 0.88, h0));
            float frost = smoothstep(0.42, 0.05, eheat)*smoothstep(0.58, 0.92, absLat + 0.2*(h0 - 0.5));
            alb = mix(alb, vec3(0.76, 0.82, 0.88), frost*0.7);
          } else {                                             // 3. Temperate / ocean / super-Earth
            float seaLvl = 0.44 + 0.14*(epar - 0.5);
            float iceLat = mix(0.22, 0.88, eheat);
            float ice = smoothstep(iceLat - 0.08, iceLat + 0.08, absLat + 0.14*(h0 - 0.5));
            ocean = smoothstep(seaLvl + 0.018, seaLvl - 0.022, h0)*(1.0 - ice);
            float landT = clamp((h0 - seaLvl)/max(1.0 - seaLvl, 0.1), 0.0, 1.0);
            vec3 landCol = mix(u_exoB, u_exoC, smoothstep(0.18, 0.76, landT));
            landCol = mix(landCol, vec3(0.78, 0.82, 0.88), smoothstep(0.76, 0.94, landT)*0.75);
            vec3 waterCol = mix(u_exoA*0.65, u_exoA*1.35, smoothstep(seaLvl - 0.22, seaLvl, h0));
            alb = mix(landCol, waterCol, ocean);
            alb = mix(alb, vec3(0.84, 0.88, 0.94), ice);
            // Procedural animated cloud layer with subtle shadow offset.
            vec3 cp = vec3(sBody.x, sBody.y, sBody.z)*3.5 + off*0.4 + vec3(u_time*0.008, 0.0, 0.0);
            vec3 cw = vec3(fbm3(cp + 2.1), fbm3(cp + 7.4), fbm3(cp + 12.6)) - 0.5;
            exoCloud = smoothstep(0.49 - 0.12*epar, 0.82, fbm5(cp + 1.15*cw));
            vec3 cpSh = cp + (u_body * L)*0.035;
            exoCloudSh = smoothstep(0.51 - 0.12*epar, 0.84, fbm3(cpSh + 1.15*cw));
          }
          float ebump = u_pMat.x*(1.0 - ocean)*smoothstep(0.02, 0.18, xyLen);
          if (ebump > 0.01) {
            float eps = clamp(u_pix*t0*1.4, 0.002, 0.025);
            float hE = exoElevation(normalize(sBody + eps*tEb), off, et, epar);
            float hN = exoElevation(normalize(sBody + eps*tNb), off, et, epar);
            float gx = clamp((hE - h0)/(eps*4.5), -0.65, 0.65);
            float gy = clamp((hN - h0)/(eps*4.5), -0.65, 0.65);
            nLit = normalize(n - ebump*(gx*tE + gy*tN));
          }
        } else if (et < 4.5) {                                 // 4. Sub-Neptune / mini-Neptune / ice giant
          vec3 wv = vec3(fbm3(sBody*2.2 + off), fbm3(sBody*2.2 + off + 6.1), fbm3(sBody*2.2 + off + 11.7)) - 0.5;
          float bLat = sBody.z*(6.5 + 5.5*epar) + 0.55*wv.x + 0.25*fbm3(sBody*4.2 + off);
          float band = 0.5 + 0.5*sin(bLat*3.14159 + eseed);
          float wisp = fbm5(vec3(sBody.x*2.2, sBody.y*2.2, sBody.z*7.5) + 0.85*wv + off*0.5);
          alb = mix(u_exoA, u_exoB, smoothstep(0.15, 0.85, band*0.75 + wisp*0.25));
          alb = mix(alb, u_exoC, smoothstep(0.56, 0.86, wisp)*0.72);
        } else {                                               // 5. Gas giant / Hot Jupiter
          vec3 wv = vec3(fbm3(sBody*2.5 + off), fbm3(sBody*2.5 + off + 5.3), fbm3(sBody*2.5 + off + 10.9)) - 0.5;
          vec3 bp = vec3(sBody.x*2.6, sBody.y*2.6, sBody.z*9.2) + 0.95*wv + off*0.5;
          float turb = fbm5(bp);
          float bLat = sBody.z*(10.5 + 8.5*epar) + 0.85*(turb - 0.5) + 0.35*wv.y;
          float zone = 0.5 + 0.5*sin(bLat*3.14159 + eseed*0.7);
          float fine = 0.5 + 0.5*sin(bLat*7.2 + 2.4*turb);
          alb = mix(u_exoA, u_exoB, smoothstep(0.18, 0.84, zone*0.75 + fine*0.25));
          // Anticyclonic oval storm at mid-latitude.
          float sLon = fract(eseed*0.13)*6.2831853 - 3.1415926;
          float sLat = (fract(eseed*0.29) < 0.5 ? -1.0 : 1.0)*(0.22 + 0.22*fract(eseed*0.41));
          vec3 sc = vec3(cos(sLat)*cos(sLon), cos(sLat)*sin(sLon), sin(sLat));
          vec3 sd = sBody - sc;
          float dLon = dot(sd, vec3(-sin(sLon), cos(sLon), 0.0)), dLat = sd.z;
          float stormR = length(vec2(dLon/0.24, dLat/0.12));
          float storm = exp(-stormR*stormR*2.2)*smoothstep(1.3, 0.1, stormR);
          alb = mix(alb, u_exoC*0.55, storm*(eheat < 0.45 ? 0.85 : 0.25));
          if (eheat > 0.45) {                                  // Hot Jupiter glowing thermal rifts & dayside hotspot
            float hj = smoothstep(0.45, 0.95, eheat);
            float rift = smoothstep(0.54, 0.84, turb)*(1.0 - 0.5*zone);
            float hot = smoothstep(-0.35, 0.85, ndl + 0.18*dot(tE, L));
            exoEmit = u_exoC*hj*(rift*(0.35 + 0.95*hot) + 0.16*hot*hot);
          }
        }
      }
      if (hasTex && u_pMat.y > 0.5) {
        ocean = smoothstep(0.012, 0.055, alb.b - max(alb.r, alb.g)*0.82) * smoothstep(0.18, 0.02, alb.r);
      }
      // Micro-relief normal perturbation from albedo luminance gradients (Moon, Mercury, Mars, Earth continents).
      float bump = hasTex ? u_pMat.x * (1.0 - ocean) * smoothstep(0.03, 0.25, xyLen) : 0.0;
      if (bump > 0.01) {
        float su = max(1.0/2048.0, length(vec2(duvDx.x, duvDy.x)));
        float sv = max(1.0/1024.0, length(vec2(duvDx.y, duvDy.y)));
        vec3 lw = vec3(0.299, 0.587, 0.114);
        float h0 = dot(alb, lw);
        float hU = dot(textureGrad(u_tex, vec2(eqUv.x + su, eqUv.y), duvDx, duvDy).rgb, lw);
        float hV = dot(textureGrad(u_tex, vec2(eqUv.x, clamp(eqUv.y + sv, 0.001, 0.999)), duvDx, duvDy).rgb, lw);
        nLit = normalize(n + bump*(-(hU - h0)*tE + (hV - h0)*tN));
      }
      // Ring shadow cast onto Saturn's (or a ringed exoplanet's) cloud tops.
      float ringSh = 1.0;
      if (u_ring > 0.5 && u_evid < 0.5) {
        float lp = dot(L, u_pole);
        if (abs(lp) > 1e-4) {
          float k = -dot(n, u_pole)/lp;
          if (k > 0.0) {
            float hr = length(n + k*L);
            if (hr > u_ringR.x && hr < u_ringR.y) ringSh = 1.0 - 0.78*sampleRing(hr).a;
          }
        }
      }
      // Photometric diffuse term: blends Lambert with Lommel-Seeliger-like regolith response for airless bodies.
      vec3 lCol = u_evid < 0.5 ? u_lightCol : vec3(1.0);
      float term = smoothstep(-0.08, 0.07, ndl);
      float mu0 = max(dot(nLit, L), 0.0), mu0G = max(ndl, 0.0);
      float ls = 1.65*mu0/(mu0 + max(mu, 0.08) + 0.12);
      float diff = mix(mu0, ls, u_evid < 0.5 ? u_pMat.z : 0.0) * term * ringSh;
      vec3 surfCol = alb*(vec3(0.006) + lCol*diff);
      // Earth / temperate exoplanet dynamic clouds (with drop shadow) and ocean sun glint.
      float cloud = exoCloud;
      if (hasTex && u_texFlags.y > 0.5) {
        vec2 cUv = vec2(eqUv.x - u_time*0.00018, eqUv.y);
        cloud = smoothstep(0.06, 0.85, textureGrad(u_clouds, cUv, duvDx, duvDy).r);
        vec2 shOff = vec2(dot(L, tE), -dot(L, tN))*0.0018;
        float cSh = smoothstep(0.10, 0.85, textureGrad(u_clouds, cUv + shOff, duvDx, duvDy).r);
        surfCol *= 1.0 - 0.45*cSh*term;
      } else if (exoCloudSh > 0.005) {
        surfCol *= 1.0 - 0.38*exoCloudSh*term;
      }
      if (ocean > 0.01) {
        vec3 H = normalize(L - d);
        float spec = pow(max(dot(n, H), 0.0), 56.0)*(0.35 + 0.65*pow(1.0 - mu, 3.0))*ocean*(1.0 - cloud)*term*smoothstep(0.0, 0.22, ndl);
        surfCol += lCol*vec3(1.0, 0.96, 0.88)*spec*0.85;
      }
      if (cloud > 0.005) {
        float cDiff = (0.008 + 0.95*pow(mu0G, 0.85)*term)*ringSh;
        surfCol = mix(surfCol, lCol*vec3(0.95, 0.97, 1.0)*cDiff, cloud*0.90);
      }
      sph = surfCol*u_surf + exoEmit;
      // Earth night-side city lights.
      if (hasTex && u_texFlags.z > 0.5) {
        vec3 city = textureGrad(u_night, eqUv, duvDx, duvDy).rgb;
        float nightM = smoothstep(0.10, -0.18, ndl)*(1.0 - 0.55*cloud);
        sph += city*vec3(1.25, 0.92, 0.55)*(nightM*0.95);
      }
      // On-disc atmospheric Fresnel / Rayleigh limb scatter (and warm twilight band on Earth-like atmospheres).
      float atmAmp = u_evid < 0.5 ? (u_pMat.w > 0.0 ? u_pMat.w : (u_atm > 0.5 ? 0.55 : 0.0)) : 0.0;
      if (atmAmp > 0.0) {
        vec3 ac = (u_pMat.w > 0.0 ? u_atmCol : vec3(0.18, 0.48, 1.0))*mix(vec3(1.0), lCol, 0.5);
        float rim = pow(1.0 - mu, 3.2);
        float dayAtm = smoothstep(-0.22, 0.38, ndl);
        float twi = exp(-pow((ndl + 0.03)/0.14, 2.0))*clamp((ac.b - ac.r)*1.5, 0.0, 1.0);
        sph += mix(ac, vec3(1.0, 0.42, 0.14), 0.45*twi)*(rim*dayAtm*atmAmp*0.72);
      }
      sph *= cov; sa = cov;
    }
    // Thin outer atmospheric halo outside the geometric limb (fits within ext = 1.1).
    float haloAmp = u_evid < 0.5 ? (u_pMat.w > 0.0 ? u_pMat.w : (u_atm > 0.5 ? 0.55 : 0.0)) : 0.0;
    vec3 haloRgb = vec3(0.0);
    if (cov < 1.0 && t > 0.0 && haloAmp > 0.0) {
      vec3 ac = (u_pMat.w > 0.0 ? u_atmCol : vec3(0.18, 0.48, 1.0))*mix(vec3(1.0), u_lightCol, 0.5);
      vec3 nLimb = -q/max(h, 1e-5);
      float x = max(h - 1.0, 0.0);
      float glow = exp(-x*36.0)*smoothstep(1.09, 1.015, h)*smoothstep(-0.25, 0.45, dot(nLimb, L))*haloAmp*0.62*(1.0 - cov);
      haloRgb = ac*glow;
    }
    rgb = sph + haloRgb; a = sa;
    if (u_ring > 0.5 && u_evid < 0.5) {                        // Saturn's or ringed exoplanet's equatorial annulus with mutual shadows
      float dn = dot(d, u_pole);
      if (abs(dn) > 1e-4) {
        float tr = dot(u_c, u_pole)/dn;
        vec3 rp = tr*d - u_c; float rr = length(rp);
        if (tr > 0.0 && rr > u_ringR.x && rr < u_ringR.y) {
          vec4 rs = sampleRing(rr);
          float rw = max(fwidth(rr), 0.002);
          float edgeFade = smoothstep(u_ringR.x, u_ringR.x + rw, rr)*smoothstep(u_ringR.y, u_ringR.y - rw, rr);
          float ra = rs.a*edgeFade;
          if (ra > 0.002) {
            float pl = dot(rp, L);
            float shadow = pl < 0.0 ? mix(0.06, 1.0, smoothstep(0.97, 1.02, length(rp - pl*L))) : 1.0;
            float phase = 0.85 + 0.25*pow(0.5 + 0.5*dot(-d, L), 2.0);
            vec3 rc = rs.rgb*u_lightCol*shadow*phase*u_surf;
            if (cov > 0.0 && tr > t0) {
              rgb = sph + haloRgb + rc*ra*(1.0 - sa); a = sa + ra*(1.0 - sa);
            } else {
              rgb = rc*ra + rgb*(1.0 - ra); a = ra + a*(1.0 - ra);
            }
          }
        }
      }
    }
  }
  rgb *= u_w; a *= u_w;
#ifdef LDR
  rgb = srgb(tonemap(rgb));
#endif
  o = vec4(rgb, a);
}`;

// The Milky Way glow behind everything: the NASA SVS Deep Star Maps 2020 sky with its resolved stars taken out
// (backend/scripts/build_milkyway.py), plate carree in ICRS. One full-screen triangle; the texture is SRGB8, so it is
// sampled and filtered in linear light. No mipmaps, so the RA seam needs no special care.
export const SKY_VS = `#version 300 es
precision highp float;
uniform vec2 u_tan;
out vec3 v_dir;
void main(){
  vec2 ndc = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2))*2.0 - 1.0;
  v_dir = vec3(ndc*u_tan, -1.0);
  gl_Position = vec4(ndc, 0.0, 1.0);
}`;
export const SKY_FS = `#version 300 es
precision highp float;
in vec3 v_dir;
out vec4 o;
uniform sampler2D u_sky;
uniform mat3 u_v2w;
uniform float u_k;
uniform vec4 u_skyRho;                                        // lensing: 1 for each packed lens that sits inside the Milky Way, else 0 (an extragalactic lens leaves the glow alone)
${TONE_GLSL}
${LENS_GLSL}
void main(){
  vec3 w = normalize(u_v2w*v_dir);
  if (u_lensCount > 0) w = inverseDirSum(w, u_skyRho);          // the inverse map at infinity (section 22.4.2)
  float ra = atan(w.y, w.x), dec = asin(clamp(w.z, -1.0, 1.0));
  vec2 uv = vec2(fract(0.5 - ra*0.15915494), 0.5 - dec*0.31830989);
  float uAlt = fract(uv.x + 0.5);
  vec2 dux = vec2(abs(dFdx(uv.x)) < abs(dFdx(uAlt)) ? dFdx(uv.x) : dFdx(uAlt), dFdx(uv.y));
  vec2 duy = vec2(abs(dFdy(uv.x)) < abs(dFdy(uAlt)) ? dFdy(uv.x) : dFdy(uAlt), dFdy(uv.y));
  vec3 c = textureGrad(u_sky, uv, dux, duy).rgb*u_k;
#ifdef LDR
  c = srgb(tonemap(c));
#endif
  o = vec4(c, 1.0);
}`;

// Cluster billboards (section 16.10): one camera-facing quad per cluster, built on the CPU each frame (camera-relative doubles cast
// to float32, like the markers). Vertex: x y z (camera-relative corner), u v (position in the quad in units of r50, so +-4 at the
// edges), r g b, a (alpha, fade included), mode (0 glow, 1 outline, 2 dashed outline). Drawn additively with no depth write.
//  glow     surface brightness a * rgb * (1 + (rho/r50)^2)^-2 (a Plummer profile), scaled by u_k (kept faint: it is an illustration)
//  outline  no glow, an antialiased ring at rho = r50 about 1.5 CSS px wide (fwidth), dashed when mode is 2
export const BB_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 a_pos;
layout(location=1) in vec2 a_uv;
layout(location=2) in vec4 a_col;
layout(location=3) in float a_mode;
layout(location=4) in vec4 a_rho;                             // lensing: D_ds / D_s of this item for each packed lens
uniform mat4 u_vp;
out vec2 v_uv;
out vec4 v_col;
out float v_mode;
out vec4 v_rho;
void main(){
  gl_Position = u_vp * vec4(a_pos, 1.0);
  v_uv = a_uv; v_col = a_col; v_mode = a_mode; v_rho = a_rho;
}`;
export const BB_FS = `#version 300 es
precision highp float;
in vec2 v_uv;
in vec4 v_col;
in float v_mode;
in vec4 v_rho;
out vec4 o;
uniform float u_k, u_dpr;
${TONE_GLSL}
${LENS_GLSL}
${LENS_FRAG_GLSL}
void main(){
  vec2 ux = dFdx(v_uv), uy = dFdy(v_uv);                                // d uv / d screen: first order for a camera-facing quad (section 22.4.2)
  float w0 = fwidth(length(v_uv));                                      // the unlensed line width: bounds the lensed one
  vec2 sh = lensShift(v_rho);
  vec2 uv = v_uv + ux*sh.x + uy*sh.y;                                   // the inverse map: the pattern is sampled where this pixel's light came from
  float rho = length(uv);
  vec3 c;
  if (v_mode < 0.5) {
    // Plummer profile with its value at the quad edge (rho = 4) subtracted and rescaled, so it is exactly 0 there, times a taper
    // over rho 3..4: no visible square, whatever the brightness
    float q = 1.0 + rho*rho;
    float f = max((1.0/(q*q) - 0.00346) / (1.0 - 0.00346), 0.0) * (1.0 - smoothstep(3.0, 4.0, rho));
    c = v_col.rgb * (v_col.a * u_k * f);
  } else {
    float w = min(fwidth(rho), 4.0*w0);                              // rho change per device px (of the lensed image: a line keeps its width on screen; bounded where the map compresses)
    float hw = 0.75*u_dpr*w;                                     // half of ~1.5 CSS px, in rho units
    float ring = 1.0 - smoothstep(hw - w, hw + w, abs(rho - 1.0));
    if (v_mode > 1.5) {                                              // dashed: 24 dashes around the ring, half on
      float ang = atan(uv.y, uv.x);
      ring *= step(0.5, fract(ang * 3.8197186));
    }
    c = v_col.rgb * (v_col.a * u_k * ring);
  }
  if (max(c.r, max(c.g, c.b)) < 1e-5) discard;
#ifdef LDR
  c = srgb(tonemap(c));
#endif
  o = vec4(c, 1.0);
}`;

// Nebula billboards (docs/object-framework.md section 17.6.2). A quad per item is built on the CPU in clip space (a_pos is NDC); a_uv is the
// position in the ellipse's own units, so the elliptical radius is simply rho = length(v_uv) (1 on the catalogue ellipse). Illustrative looks.
// a_mode: 0 emission, 1 reflection, 2 planetary, 3 supernova remnant, 4 dark (alpha-only output, drawn with blendFunc(ZERO, ONE_MINUS_SRC_ALPHA));
// 10 / 11: Evidence outline, solid / dashed (no noise, no colour beyond the marker colour).
export const NEBULA_VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 a_pos;
layout(location=1) in vec2 a_uv;
layout(location=2) in vec4 a_col;
layout(location=3) in vec2 a_p;
layout(location=4) in vec4 a_rho;                             // lensing: D_ds / D_s of this item for each packed lens
out vec2 v_uv;
out vec4 v_col;
out vec2 v_p;
out vec4 v_rho;
void main(){
  gl_Position = vec4(a_pos, 0.0, 1.0);
  v_uv = a_uv; v_col = a_col; v_p = a_p; v_rho = a_rho;
}`;
export const NEBULA_FS = `#version 300 es
precision highp float;
in vec2 v_uv;
in vec4 v_col;
in vec2 v_p;
in vec4 v_rho;
out vec4 o;
uniform float u_k, u_dpr;
${TONE_GLSL}
${DITHER_GLSL}
${LENS_GLSL}
${LENS_FRAG_GLSL}
float hash21(vec2 p, float s){
  p = fract(p*vec2(123.34, 456.21) + s*17.13);
  p += dot(p, p + 45.32 + s);
  return fract(p.x*p.y);
}
float vnoise(vec2 p, float s){
  vec2 i = floor(p), f = fract(p);
  f = f*f*(3.0 - 2.0*f);
  return mix(mix(hash21(i, s), hash21(i + vec2(1,0), s), f.x), mix(hash21(i + vec2(0,1), s), hash21(i + vec2(1,1), s), f.x), f.y);
}
float fbm(vec2 p, float s){   // 6 octaves of rotated value noise, 0..1
  const mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
  float a = 0.5, t = 0.0, n = 0.0;
  for (int i = 0; i < 6; i++) { t += a*vnoise(p, s); n += a; p = rot*p*2.03 + vec2(7.1, 4.3); a *= 0.5; }
  return t/n;
}
float ridge(vec2 p, float s){   // 4-octave ridged filaments for ionization fronts and SNR shock arcs
  const mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
  float a = 0.5, t = 0.0, n = 0.0;
  for (int i = 0; i < 4; i++) { float r = 1.0 - abs(2.0*vnoise(p, s) - 1.0); t += a*r*r; n += a; p = rot*p*2.08 + vec2(5.7, 9.1); a *= 0.5; }
  return t/n;
}
void main(){
  vec2 ux = dFdx(v_uv), uy = dFdy(v_uv);                                // the quad is affine in screen space: J is exact (section 22.4.2)
  float w0 = fwidth(length(v_uv));
  vec2 sh = lensShift(v_rho);
  vec2 uv = v_uv + ux*sh.x + uy*sh.y;                                   // the inverse map
  float rho = length(uv);
  float seed = v_p.y, mode = v_p.x;
  vec3 c = vec3(0.0);
  float alpha = v_col.a;
  if (mode > 9.5) {                                                   // Evidence view: the catalogue ellipse at rho = 1
    float w = min(fwidth(rho), 4.0*w0);                               // rho change per device px (of the lensed image: a line keeps its width on screen; bounded where the map compresses)
    float hw = 0.75*u_dpr*w;                                          // half of ~1.5 CSS px, in rho units
    float ring = 1.0 - smoothstep(hw - w, hw + w, abs(rho - 1.0));
    if (mode > 10.5) ring *= step(0.5, fract(atan(uv.y, uv.x) * 3.8197186));   // dashed: 24 dashes
    c = v_col.rgb * (alpha * u_k * ring);
  } else {
    float edge = 1.0 - smoothstep(0.95, 1.3, rho);                    // the quad reaches 1.3: nothing may be left at its edge
    vec2 q = uv*2.3;
    vec2 w1 = vec2(fbm(q + vec2(1.7, 9.2), seed), fbm(q + vec2(8.3, 2.8), seed + 1.3)) - 0.5;
    vec2 qw = q + 1.15*w1;
    float n = fbm(qw, seed);
    float fil = ridge(qw*1.35 + 2.5, seed + 2.7);
    float prof;
    vec3 col = v_col.rgb;
    if (mode < 0.5) {                                                                             // emission: H-alpha + O III core + ionized ridges + dark dust lanes
      float dust = 1.0 - 0.62*smoothstep(0.52, 0.84, fbm(qw*1.65 + vec2(4.1, -3.2), seed + 5.1));
      float core = exp(-rho*rho*3.2);
      prof = smoothstep(1.05, 0.25, rho)*(0.38 + 0.62*n + 0.45*fil*n)*dust + 0.32*core*n;
      col = mix(v_col.rgb, vec3(0.32, 0.86, 0.88), clamp(core*0.75 + 0.35*(fil - 0.45), 0.0, 0.68));
      col = mix(col, vec3(1.0, 0.62, 0.52), clamp(fil*n*0.45, 0.0, 0.35));
    } else if (mode < 1.5) {                                                                      // reflection: silky striated Merope-like wisps
      float wisp = ridge(vec2(qw.x*1.1, qw.y*2.4) + 0.6*w1, seed + 1.9);
      prof = smoothstep(1.05, 0.18, rho)*(0.42 + 0.58*n)*(0.62 + 0.68*wisp);
      col = mix(v_col.rgb, vec3(0.82, 0.92, 1.0), clamp(wisp*0.45 + exp(-rho*rho*4.5)*0.4, 0.0, 0.65));
    } else if (mode < 2.5) {                                                                      // planetary: crisp double-shell ionization + faint central glow
      float rWarp = rho + 0.07*(n - 0.5);
      float outerRing = exp(-pow((rWarp - 0.74)/0.14, 2.0));
      float innerRing = exp(-pow((rWarp - 0.46)/0.13, 2.0));
      float cav = 0.22*smoothstep(0.72, 0.0, rWarp)*(0.7 + 0.3*n);
      float wd = 0.35*exp(-rho*rho*36.0);
      prof = (outerRing*(0.72 + 0.48*fil) + 0.62*innerRing*(0.75 + 0.35*n) + cav + wd);
      col = mix(vec3(0.28, 0.92, 0.84), vec3(1.0, 0.32, 0.26), smoothstep(0.42, 0.86, rWarp));
      col = mix(col, vec3(0.88, 0.95, 1.0), clamp(wd*2.2, 0.0, 0.85));
    } else if (mode < 3.5) {                                                                      // supernova remnant: tangled filamentary shock arcs
      float rWarp = rho + 0.09*(n - 0.5);
      float shell = exp(-pow((rWarp - 0.86)/0.11, 2.0));
      float arc = pow(ridge(qw*2.0 + 3.0, seed + 1.0), 1.6)*2.4;
      prof = shell*(0.16 + arc) + 0.14*smoothstep(1.0, 0.0, rho)*n*fil;
      col = mix(v_col.rgb, vec3(0.26, 0.84, 0.92), smoothstep(0.32, 0.72, fbm(qw*1.1 + 9.0, seed)));
    } else {                                                                                      // dark: irregular domain-warped dust cloud
      float clump = smoothstep(0.28, 0.78, n);
      prof = smoothstep(1.02, 0.35, rho)*(0.35 + 0.85*clump);
    }
    prof *= edge;
    if (mode > 3.5) { o = vec4(0.0, 0.0, 0.0, clamp(alpha*prof, 0.0, 0.92)); if (o.a < 0.002) discard; return; }
    c = col * (alpha * u_k * prof);
  }
  if (max(c.r, max(c.g, c.b)) < 1e-5) discard;
#ifdef LDR
  c = srgb(tonemap(c));
#endif
  if (mode < 9.5) c = dither(gl_FragCoord.xy, c);                         // +-1/2 of an 8-bit step: no banding in a smooth glow (section 19.3.5); not in the outline
  o = vec4(c, 1.0);
}`;

// Black-hole lensing look (section 17.9, illustrative): one screen-space quad per black hole, radius 4 x its drawn shadow radius, drawn after the stars
// with premultiplied "over" blending (blendFunc(ONE, ONE_MINUS_SRC_ALPHA)). v_uv is the position in units of the shadow radius, so rho = length(v_uv):
// a black disc at rho < 1 (alpha 1: it hides the stars behind it), a thin photon ring at rho ~ 1, a soft halo out to ~2.5 and, for an accreting black
// hole, an inclined annulus from rho 1.5 to 4, brighter on one side (Doppler beaming). The back half of the disc is hidden by the shadow, the front half is not.
// Phase 7 (section 22.5.2): the halo is drawn only when u_halo is 1 (the weak-GPU fallback); otherwise the real bending of the other layers takes its place.
// a_p: x = disc (0 or 1), y = cos(inclination), z = the disc's position angle on screen (arbitrary but stable, seeded from the id), w = unused.
export const LENS_VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 a_pos;
layout(location=1) in vec2 a_uv;
layout(location=2) in vec4 a_p;
out vec2 v_uv;
out vec4 v_p;
void main(){
  gl_Position = vec4(a_pos, 0.0, 1.0);
  v_uv = a_uv; v_p = a_p;
}`;
export const LENS_FS = `#version 300 es
precision highp float;
in vec2 v_uv;
in vec4 v_p;
out vec4 o;
uniform float u_halo;                                                // 1 in the simplified (no bending) look of section 17.9, else 0
${TONE_GLSL}
void main(){
  float rho = length(v_uv);
  if (rho > 4.0) discard;
  float w = max(fwidth(rho), 1e-4);
  float shadow = 1.0 - smoothstep(1.0 - w, 1.0 + w, rho);
  float ring = exp(-pow((rho - 1.035)/0.05, 2.0));
  float halo = u_halo*0.30*exp(-(rho - 1.0)*2.4) * (1.0 - smoothstep(1.6, 2.5, rho)) * step(1.0, rho + w);   // only in the weak-GPU fallback (section 22.6): the bending now shows what the halo stood for
  vec3 c = ring*vec3(1.45, 1.15, 0.80) + halo*vec3(0.95, 0.62, 0.36);
  if (v_p.x > 0.5) {
    float ca = cos(v_p.z), sa = sin(v_p.z);
    vec2 q = vec2(ca*v_uv.x + sa*v_uv.y, -sa*v_uv.x + ca*v_uv.y);     // the disc's frame: its line of nodes along x, the near side at y < 0
    float cosI = max(v_p.y, 0.07);
    float r = length(vec2(q.x, q.y/cosI));                            // radius in the disc's own plane
    float band = smoothstep(1.5, 1.75, r) * (1.0 - smoothstep(3.0, 4.0, r));
    float phi = atan(q.y/cosI, q.x);
    float beam = pow(clamp(0.5 + 0.5*sin(phi + 1.2), 0.0, 1.0), 1.6);  // brighter on one side, still visible on the other
    float temp = clamp((r - 1.5)/2.5, 0.0, 1.0);
    vec3 hot = vec3(1.5, 1.1, 0.75), cool = vec3(0.85, 0.34, 0.12);
    vec3 d = mix(hot, cool, temp) * (band * (0.12 + 1.05*beam) * (1.7/r));
    float front = step(0.0, -q.y);
    d *= max(front, step(1.0, rho));                                  // the shadow hides the back half
    c += d;
  }
  vec3 col = c;
  float a = shadow;
  if (a < 0.002 && max(col.r, max(col.g, col.b)) < 1e-4) discard;
#ifdef LDR
  col = srgb(tonemap(col));
#endif
  o = vec4(col, a);
}`;

// Galaxy and Milky Way billboards (docs/object-framework.md sections 18.6.1 and 18.7, illustrative looks). Like the nebula quads, a quad per item is built on
// the CPU in clip space (galaxyQuad in scene3d-galaxy.js): a_uv is the position in the projected ellipse's own units (rho = length 1 on its edge), a_d the
// position in disc coordinates (the inverse of the affine image of the disc's two axes: arms and the bar live there), a_col rgb and the alpha, a_p = (mode,
// seed, bulge share, face-on weight), a_q = (arm pitch tan, or a group's blob count; bar half-length; bar angle; disc scale length). mode 0 a disc (spirals,
// S0, the Milky Way): bulge, exponential disc, two log-spiral arms (pitch > 0), a bar, a dark lane when seen edge-on; 1 an elliptical; 2 an irregular
// (clumpy); 3 a group (soft blobs). Colours: a warm bulge and bar, the item's own colour for the disc. Additive, no depth.
export const GALAXY_VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 a_pos;
layout(location=1) in vec2 a_uv;
layout(location=2) in vec2 a_d;
layout(location=3) in vec4 a_col;
layout(location=4) in vec4 a_p;
layout(location=5) in vec4 a_q;
layout(location=6) in vec4 a_rho;                             // lensing: D_ds / D_s of this item for each packed lens
out vec2 v_uv;
out vec2 v_d;
out vec4 v_col;
out vec4 v_p;
out vec4 v_q;
out vec4 v_rho;
void main(){
  gl_Position = vec4(a_pos, 0.0, 1.0);
  v_uv = a_uv; v_d = a_d; v_col = a_col; v_p = a_p; v_q = a_q; v_rho = a_rho;
}`;
export const GALAXY_FS = `#version 300 es
precision highp float;
in vec2 v_uv;
in vec2 v_d;
in vec4 v_col;
in vec4 v_p;
in vec4 v_q;
in vec4 v_rho;
out vec4 o;
uniform float u_k;
${TONE_GLSL}
${DITHER_GLSL}
${LENS_GLSL}
${LENS_FRAG_GLSL}
float hash21(vec2 p, float s){
  p = fract(p*vec2(123.34, 456.21) + s*17.13);
  p += dot(p, p + 45.32 + s);
  return fract(p.x*p.y);
}
float vnoise(vec2 p, float s){
  vec2 i = floor(p), f = fract(p);
  f = f*f*(3.0 - 2.0*f);
  return mix(mix(hash21(i, s), hash21(i + vec2(1,0), s), f.x), mix(hash21(i + vec2(0,1), s), hash21(i + vec2(1,1), s), f.x), f.y);
}
float fbm(vec2 p, float s){   // 6 octaves of rotated value noise, 0..1
  const mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
  float a = 0.5, t = 0.0, n = 0.0;
  for (int i = 0; i < 6; i++) { t += a*vnoise(p, s); n += a; p = rot*p*2.03 + vec2(7.1, 4.3); a *= 0.5; }
  return t/n;
}
void main(){
  vec2 ux = dFdx(v_uv), uy = dFdy(v_uv), dx = dFdx(v_d), dy = dFdy(v_d);   // both coordinate sets are affine in screen space: J is exact (section 22.4.2)
  vec2 sh = lensShift(v_rho);
  vec2 uvL = v_uv + ux*sh.x + uy*sh.y, dL = v_d + dx*sh.x + dy*sh.y;       // the inverse map
  float rho = length(uvL);
  float mode = v_p.x, seed = v_p.y, bulgeShare = v_p.z, face = v_p.w;
  float scl = max(v_q.w, 0.05);
  float edge = 1.0 - smoothstep(0.85, 1.25, rho);                          // the quad reaches 1.3: nothing may be left at its edge
  vec3 base = v_col.rgb, warm = mix(base, vec3(1.0, 0.84, 0.58), 0.72);
  vec3 col = base;
  float I = 0.0;
  if (mode < 0.5) {
    float bulge = exp(-pow(rho/0.15, 0.68));
    float disc = exp(-rho/scl);
    vec2 d = dL;
    float r = length(d);
    vec3 discCol = base;
    if (v_q.x > 0.0) {                                                     // multi-arm spiral + dust lanes + OB/HII star-forming knots
      float th = atan(d.y, d.x);
      float logR = log(max(r, 0.10)/0.10)/v_q.x;
      float warp = (fbm(d*4.2, seed + 3.1) - 0.5)*1.1;
      float ph2 = 2.0*(th - logR) + seed*6.2832 + warp;
      float ph4 = 4.0*(th - logR*1.04) + seed*3.7 + warp*1.3;
      float armMain = pow(0.5 + 0.5*cos(ph2), 2.2);
      float armSpur = pow(0.5 + 0.5*cos(ph4), 3.0);
      float arm = clamp(armMain + 0.42*armSpur, 0.0, 1.35);
      // Dark concave dust lanes tucked along the inner edge of the main spiral arms.
      float dustEdge = pow(0.5 + 0.5*cos(ph2 + 0.68), 4.0)*smoothstep(0.32, 0.78, fbm(d*11.0 + warp, seed + 7.4));
      float clump = 0.55 + 0.95*fbm(d*8.5 + 0.6*warp, seed);
      // Bright blue OB associations & rose-pink H II knots along the spiral ridges.
      float knotN = fbm(d*18.5 + 0.4*warp, seed + 13.7);
      float ob = smoothstep(0.60, 0.86, knotN)*armMain;
      float hii = smoothstep(0.68, 0.90, fbm(d*24.0, seed + 21.3))*armMain;
      float amt = face*smoothstep(0.05, 0.18, r)*(1.0 - smoothstep(0.88, 1.2, r));
      float dust = 1.0 - 0.58*dustEdge*amt;
      disc *= mix(1.0, (0.24 + 1.55*arm)*clump*dust + 0.65*ob + 0.55*hii, amt);
      discCol = mix(base, vec3(0.68, 0.84, 1.0), clamp(ob*amt*0.75 + 0.25*armMain*amt, 0.0, 0.72));
      discCol = mix(discCol, vec3(1.0, 0.36, 0.56), clamp(hii*amt*0.85, 0.0, 0.65));
    } else {
      float n0 = fbm(uvL*6.0, seed);
      disc *= 0.80 + 0.42*n0;
    }
    float bar = 0.0;
    if (v_q.y > 0.0) {                                                     // a bar along the disc azimuth v_q.z
      float cb = cos(v_q.z), sb = sin(v_q.z);
      vec2 b = vec2(d.x*cb + d.y*sb, -d.x*sb + d.y*cb);
      bar = exp(-pow(abs(b.x)/v_q.y, 4.0) - pow(b.y/(v_q.y*0.28), 2.0))*face;
    }
    // Edge-on dark mid-plane dust lane with filamentary modulation.
    float laneN = 0.65 + 0.65*fbm(vec2(uvL.x*8.0, uvL.y*24.0), seed + 9.2);
    float lane = 1.0 - (1.0 - face)*0.78*clamp(laneN, 0.0, 1.0)*exp(-pow(uvL.y/0.095, 2.0))*smoothstep(0.06, 0.32, abs(uvL.x));
    float wb = bulgeShare*1.65*bulge + bar*0.95;
    float wd = (1.0 - bulgeShare)*disc*lane;
    I = wb + wd;
    col = (warm*wb + discCol*wd)/max(I, 1e-4);
  } else if (mode < 1.5) {
    I = 1.15*exp(-4.1*pow(rho + 0.003, 0.3));                              // an elliptical: de Vaucouleurs cusp and halo
    col = mix(base, warm, exp(-rho*2.8)*0.55);
  } else if (mode < 2.5) {
    vec2 wv = vec2(fbm(uvL*3.5, seed), fbm(uvL*3.5 + 5.2, seed + 1.7)) - 0.5;
    float n = fbm(uvL*6.0 + 0.85*wv, seed);
    float hii = smoothstep(0.66, 0.88, fbm(uvL*16.0, seed + 8.3));
    I = exp(-rho/scl)*(0.30 + 2.0*n*n + 0.6*hii);                          // an irregular: star-forming clumps + H II knots
    col = mix(base, vec3(0.72, 0.88, 1.0), clamp(n*0.45, 0.0, 0.45));
    col = mix(col, vec3(1.0, 0.38, 0.56), clamp(hii*0.75, 0.0, 0.6));
  } else {
    int nb = int(v_q.x + 0.5);                                             // a group: soft structured member halos
    for (int i = 0; i < 3; i++) {
      if (i >= nb) break;
      float a = seed*1.7 + float(i)*2.4 + 1.0;
      vec2 c = vec2(cos(a), sin(a))*(0.42 + 0.1*float(i));
      vec2 q = uvL - c;
      float m = exp(-dot(q, q)/(0.042 + 0.02*float(i - 2*(i/2))));
      I += m*(0.75 + 0.5*fbm(q*12.0, seed + float(i)*3.1));
    }
    col = mix(base, warm, 0.35);
  }
  I *= edge;
  vec3 c = col*(v_col.a*u_k*I);
  if (max(c.r, max(c.g, c.b)) < 1e-5) discard;
#ifdef LDR
  c = srgb(tonemap(c));
#endif
  c = dither(gl_FragCoord.xy, c);                                          // +-1/2 of an 8-bit step: no banding in a smooth glow (section 19.3.5)
  o = vec4(c, 1.0);
}`;

// Comets: camera-facing 3D ribbon per active comet in the Sun's system frame (scene3d-smallbodies.js).
// Draws an icy white-cyan coma (C2/CN Swan fluorescence), a straight electric-blue CO+ ion tail pointing
// strictly anti-solar with animated solar-wind streamers, and a wider curved pale-gold dust tail.
export const COMET_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 a_pos;
layout(location=1) in vec2 a_uv;                                           // u along anti-solar tail (-head..1), v cross-tail (-1..1)
layout(location=2) in vec4 a_p;                                            // act, seed, dustBend, foreshort
layout(location=3) in vec2 a_g;                                            // headRatio (coma/tail), aspectW (halfW/tail)
uniform mat4 u_vp;
out vec2 v_uv;
out vec4 v_p;
out vec2 v_g;
void main(){
  gl_Position = u_vp * vec4(a_pos, 1.0);
  v_uv = a_uv; v_p = a_p; v_g = a_g;
}`;
export const COMET_FS = `#version 300 es
precision highp float;
in vec2 v_uv;
in vec4 v_p;
in vec2 v_g;
out vec4 o;
uniform float u_time;
${TONE_GLSL}
float chash(vec2 p, float s){
  p = fract(p*vec2(127.1, 311.7) + s*13.37);
  p += dot(p, p + 34.1 + s);
  return fract(p.x*p.y);
}
float cnoise(vec2 p, float s){
  vec2 i = floor(p), f = fract(p); f = f*f*(3.0 - 2.0*f);
  return mix(mix(chash(i, s), chash(i + vec2(1,0), s), f.x), mix(chash(i + vec2(0,1), s), chash(i + vec2(1,1), s), f.x), f.y);
}
void main(){
  float u = v_uv.x, v = v_uv.y;
  float act = v_p.x, seed = v_p.y, bend = v_p.z, foreshort = v_p.w;
  float headR = max(v_g.x, 1e-4), aspW = max(v_g.y, 1e-4);
  // Radial distance from nucleus in units of coma radius (isotropic on screen).
  vec2 cPos = vec2(u/headR, v*(aspW/headR));
  float cr = length(cPos);
  float comaCore = exp(-cr*cr*9.5);
  float comaHalo = 0.42/(1.0 + 4.5*cr*cr)*smoothstep(2.4, 0.4, cr);
  vec3 comaCol = vec3(1.15, 1.22, 1.28)*comaCore + vec3(0.32, 0.88, 0.86)*comaHalo;
  // Tails extend anti-solar (u > 0), fading cleanly before u = 1 and |v| = 1.
  vec3 tailCol = vec3(0.0);
  if (u > -headR*0.6) {
    float tu = clamp(u, 0.0, 1.0);
    float fadeU = smoothstep(-headR*0.5, headR*0.35, u)*pow(max(1.0 - tu, 0.0), 1.65)*smoothstep(1.0, 0.72, abs(v));
    // 1. Straight electric-blue CO+ plasma ion tail with animated solar-wind filamentary rays.
    float ionW = mix(0.045, 0.16, tu);
    float ionCross = exp(-pow(v/ionW, 2.0));
    float ray = 0.65 + 0.55*cnoise(vec2(tu*7.5 - u_time*0.45, v*14.0), seed);
    float ion = ionCross*fadeU*ray*0.65*foreshort;
    // 2. Broader curved creamy-gold dust tail following syndyne curve v = bend * tu^2.
    float dustW = mix(0.09, 0.42, pow(tu, 0.8));
    float dv = v - bend*tu*tu;
    float dustCross = exp(-pow(dv/dustW, 2.0));
    float striae = 0.75 + 0.40*cnoise(vec2(tu*4.0, dv*8.5), seed + 5.1);
    float dust = dustCross*fadeU*striae*0.52*(0.35 + 0.65*foreshort);
    tailCol = vec3(0.28, 0.62, 1.25)*ion + vec3(1.05, 0.86, 0.62)*dust;
  }
  vec3 c = (comaCol + tailCol)*clamp(0.45 + 0.55*act, 0.25, 1.85);
  if (max(c.r, max(c.g, c.b)) < 1e-4) discard;
#ifdef LDR
  c = srgb(tonemap(c));
#endif
  o = vec4(c, 1.0);
}`;

// Real images (docs/object-framework.md sections 22.9 and 22.10, slice I3): one DSS2 HiPS tile is an 8 x 8 mesh whose vertices scene3d.js places, in doubles on the CPU, on the
// object's image plane (imagePlaneVertex) and hands over camera-relative (a_pos, frame units). a_uv is the tile texture coordinate (x, y of hips-tiles.js; v = 0 is the
// JPEG's top row, uploaded with UNPACK_FLIP_Y false). a_st is the vertex's plane coordinate (planeCoords): along the catalogue major axis and along the minor axis, in
// semi-axis units, so the catalogue ellipse is length(st) = 1. a_rho is the item's D_ds / D_s per packed lens, as for every billboard.
//   Lensing: exactly like NEBULA_FS, the pixel's source is found with lensShift and BOTH the texture and the ellipse coordinates are sampled there (the Jacobian of the
//   mesh is dFdx / dFdy of the interpolated a_uv and a_st; the mip level keeps the unlensed gradients through textureGrad). Each tile's mesh runs IMG_MESH_MARGIN cells
//   past its edges (tileMesh's margin) and a pixel is drawn by the tile whose texture holds its SOURCE (uv inside [0, 1]^2), so a lens pulls light across tile
//   edges with no seam; unlensed, the test is the tile's own footprint. The hand-over is soft, over a band of max(2 texels, 1.5 screen pixels) either side of the
//   edge, with weights that sum to 1 between the two tiles (each tile maps the shift with its own mesh Jacobian, so a hard test missed pixels on the edge). (Sampling past the edge instead clamps to the edge texel: the diamond-shaped tiles of M110
//   bent by M31*, Phase 7 tour.)
//   Clip: the ellipse, with a soft outer 10 %: alpha 1 for length(st) <= 0.9 falling to 0 at 1. A record without a position angle has a = b (a circle of the major axis).
//   Foreground-star mask: u_mask[i] = (s, t, r) for i < u_maskN <= 64: the plane coordinates of a drawn foreground star and its radius in units of the SEMI-MAJOR AXIS
//   (converted by scene3d.js from hips-tiles.js's texture-pixel radius with the tile pixel angle and tan(major / 2)). The distance is measured in the plane's metric:
//   length(vec2(ds, dt * u_ba)) with u_ba = b / a. Inside a disc (soft over its outer 20 %) the texture is min(level 0, mip level 4 (a 16-pixel blur) + 0.06): the blur
//   removes a star's excess light and can never brighten the sky around it; the 0.06 allowance (above the plate's grain) keeps the sky's noise, where a plain min
//   clipped every grain above the local mean and left each disc darker than the sky around it (the dark holes over M31).
//   Colour (illustrative scaling: it is display, not data): the JPEG's sRGB values are used as display-referred intensities a. a = (texel - u_black) / (1 - u_black),
//   so the plate's sky pedestal is black. HDR: the scene target is linear and the final tonemap is a LUMINANCE curve (tonemap() keeps hue below Lt = 0.8), so the
//   colour is inverted the same way: the linear colour of a, scaled so its luminance Y becomes invT(sRGB(Y)) (the display-to-linear map the star glow uses, for a grey
//   of that luminance). The tonemap + sRGB then brings back about the JPEG's own pixel value, hue included. (invT per channel stretched bright colours: the DSS2's
//   saturated peach cores of M42 and M31 came out salmon.) The 3.0 cap of invT is kept well below by u_gain <= 0.9. LDR: the canvas is the final image, so
//   a itself is written (sRGB values, no tonemap). Both times times the image alpha u_alpha (the geometric alpha x the fade-in), additively.
export const IMAGE_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 a_pos;
layout(location=1) in vec2 a_uv;
layout(location=2) in vec2 a_st;
layout(location=3) in vec4 a_rho;
uniform mat4 u_vp;
out vec2 v_uv;
out vec2 v_st;
out vec4 v_rho;
void main(){
  gl_Position = u_vp * vec4(a_pos, 1.0);
  v_uv = a_uv; v_st = a_st; v_rho = a_rho;
}`;
export const IMAGE_FS = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec2 v_uv;
in vec2 v_st;
in vec4 v_rho;
out vec4 o;
uniform sampler2D u_tex;
uniform float u_alpha, u_black, u_gain, u_ba;
uniform int u_maskN;
uniform vec3 u_mask[64];
${INVT}
${TONE_GLSL}
${LENS_GLSL}
${LENS_FRAG_GLSL}
void main(){
  vec2 ux = dFdx(v_uv), uy = dFdy(v_uv), sx = dFdx(v_st), sy = dFdy(v_st);   // the mesh's local Jacobian (section 22.4.2)
  vec2 sh = lensShift(v_rho);
  vec2 uv = v_uv + ux*sh.x + uy*sh.y, st = v_st + sx*sh.x + sy*sh.y;         // the inverse map: where this pixel's light came from
  // the source is another tile's (that tile's margin draws this pixel), handed over across a band 2e wide: each tile's per-pixel Jacobian is its own, so a hard
  // edge test left pixels that BOTH tiles rejected (a dotted seam across M110). In the band the two weights sum to 1 under the additive blend.
  float e = max(2.0/float(textureSize(u_tex, 0).x), 1.5*max(fwidth(uv.x), fwidth(uv.y)));
  vec2 own = clamp((uv + e)/(2.0*e), 0.0, 1.0)*clamp((1.0 + e - uv)/(2.0*e), 0.0, 1.0);
  if (own.x*own.y <= 0.0) discard;
  float rho = length(st);
  float clip = 1.0 - smoothstep(0.9, 1.0, rho);
  if (clip <= 0.0) discard;
  vec3 t = textureGrad(u_tex, uv, ux, uy).rgb;
  float m = 0.0;
  for (int i = 0; i < 64; i++) {
    if (i >= u_maskN) break;
    vec3 d = u_mask[i];
    m = max(m, 1.0 - smoothstep(0.8*d.z, d.z, length(vec2(st.x - d.x, (st.y - d.y)*u_ba))));
  }
  if (m > 0.0) t = mix(t, min(t, textureLod(u_tex, uv, 4.0).rgb + 0.06), m);   // min: the blur only takes light OUT (a star), it never lifts the sky, so tiles of different mean level show no step at a disc
  vec3 a = clamp((t - u_black)/(1.0 - u_black), 0.0, 1.0)*u_gain;
  float k = clip*u_alpha*own.x*own.y;
#ifdef LDR
  vec3 c = a*k;
#else
  vec3 lin = pow(a, vec3(2.2));                                                  // display value -> display-linear colour
  float Y = dot(lin, vec3(0.2126, 0.7152, 0.0722));
  vec3 c = Y > 1e-6 ? lin*(invT(pow(Y, 1.0/2.2))/Y)*k : vec3(0.0);              // luminance through invT, hue kept
#endif
  if (max(c.r, max(c.g, c.b)) < 1e-5) discard;
  o = vec4(c, 1.0);
}`;

// Uniform names per program (the lens block of LENS_GLSL, and the view for LENS_FRAG_GLSL)
export const LENS_UNIFORMS = ['u_lens', 'u_lensCount'];
export const LENS_FRAG_UNIFORMS = [...LENS_UNIFORMS, 'u_res', 'u_tan', 'u_v2w'];
export const IMAGE_UNIFORMS = ['u_vp', 'u_tex', 'u_alpha', 'u_black', 'u_gain', 'u_ba', 'u_maskN', 'u_mask', ...LENS_FRAG_UNIFORMS];
export const SPRITE_UNIFORMS_STAR =['u_vp', 'u_eye', 'u_toPc', 'u_expo', 'u_limit', 'u_dpr', 'u_maxPt', 'u_sig', 'u_skip', 'u_dtYears', 'u_img', ...LENS_UNIFORMS];
export const COMET_UNIFORMS = ['u_vp', 'u_time'];
export const BODY_UNIFORMS = ['u_rect', 'u_tan', 'u_ringR', 'u_c', 'u_col', 'u_light', 'u_pole', 'u_atmCol', 'u_lightCol', 'u_exoA', 'u_exoB', 'u_exoC', 'u_v2w', 'u_body', 'u_kind', 'u_u', 'u_surf', 'u_glow', 'u_time',
  'u_evid', 'u_w', 'u_ext', 'u_pix', 'u_ring', 'u_band', 'u_atm', 'u_gran', 'u_gamp', 'u_spots', 'u_seed',
  'u_texFlags', 'u_pMat', 'u_exo', 'u_tex', 'u_clouds', 'u_night', 'u_ringTex'];
