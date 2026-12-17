// Client-side orbit evaluation for exoplanets (no DOM, no WebGL, no imports).
const D2R = Math.PI / 180, TWO_PI = 2 * Math.PI, ENC = new TextEncoder();
export const J2000_MJD = 51544.5;
const finite = (q) => (q && Number.isFinite(q.v) ? q.v : null);

export function hashUnit(id, salt) {
  let h = 0x811c9dc5;
  for (const b of ENC.encode(`${id}#${salt}`)) { h ^= b; h = Math.imul(h, 0x01000193) >>> 0; }
  return h / 4294967296;
}
export function solveKepler(M, e) {
  e = Math.min(Math.max(e, 0), 0.99);
  M = ((M % TWO_PI) + TWO_PI) % TWO_PI;
  let E = e > 0.8 ? Math.PI : M + e * Math.sin(M);
  for (let i = 0; i < 50; i++) { const dE = (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E)); E -= dE; if (Math.abs(dE) < 1e-12) break; }
  return E;
}
export function skyBasis(raDeg, decDeg) {
  const a = raDeg * D2R, d = decDeg * D2R, sa = Math.sin(a), ca = Math.cos(a), sd = Math.sin(d), cd = Math.cos(d);
  const u = [cd * ca, cd * sa, sd];
  return { N: [-sd * ca, -sd * sa, cd], E: [-sa, ca, 0], Z: [-u[0], -u[1], -u[2]], u };
}
export const trueAnomaly = (E, e) => 2 * Math.atan2(Math.sqrt(1 + e) * Math.sin(E / 2), Math.sqrt(1 - e) * Math.cos(E / 2));

function orient(rec) {
  const el = rec && rec.position && rec.position.elements; if (!el) return null;
  const P = finite(el.period_d), a = finite(el.a_au); if (!(P > 0) || !(a > 0)) return null;
  const id = rec.id || '', sys = rec.host || id, method = rec.props && rec.props.disc_method && rec.props.disc_method.v;
  const eq = el.e, eVal = finite(eq), e = Math.min(Math.max(eVal == null ? 0 : eVal, 0), 0.99);
  const assumed = { node: false, incl: false, omega: false, phase: false, ecc: eVal == null || (eq && eq.tier === 'illustrative') };
  let node = finite(el.node_deg), incl = finite(el.i_deg), omega = finite(el.omega_deg);
  const tConj = finite(el.t_conj_mjd), tPeri = finite(el.t_peri_mjd);
  if (node == null) { node = 360 * hashUnit(sys, 'node'); assumed.node = true; }
  if (incl == null) { incl = method === 'Transit' || tConj != null ? 90 : Math.acos(hashUnit(sys, 'incl')) / D2R; assumed.incl = true; }
  if (omega == null) { omega = e > 0 ? 360 * hashUnit(id, 'omega') : 0; assumed.omega = true; }
  return { P, a, e, node, incl, omega, tConj, tPeri, assumed, el, id };
}
function toIcrs(B, r, u, node, incl) {
  const cO = Math.cos(node), sO = Math.sin(node), ci = Math.cos(incl), si = Math.sin(incl), cu = Math.cos(u), su = Math.sin(u);
  const xn = r * (cO * cu - sO * su * ci), ye = r * (sO * cu + cO * su * ci), z = r * su * si;
  return [xn * B.N[0] + ye * B.E[0] + z * B.Z[0], xn * B.N[1] + ye * B.E[1] + z * B.Z[1], xn * B.N[2] + ye * B.E[2] + z * B.Z[2]];
}
function keplerFrom(M, e, E0) {
  let E = E0;
  for (let i = 0; i < 50; i++) { const dE = (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E)); E -= dE; if (Math.abs(dE) < 1e-12) return E; }
  return solveKepler(M, e);
}
export function compileOrbit(rec) {
  const o = orient(rec), hr = rec && rec.position && rec.position.host_radec;
  if (!o || !Array.isArray(hr) || !hr.every(Number.isFinite)) return null;
  const e = o.e, w = o.omega * D2R, assumed = o.assumed;
  let source, tRef, Mref, phaseEpoch = null;
  if (o.tConj != null) {
    const nuC = Math.PI / 2 - w, Ec = 2 * Math.atan2(Math.sqrt(1 - e) * Math.sin(nuC / 2), Math.sqrt(1 + e) * Math.cos(nuC / 2));
    Mref = Ec - e * Math.sin(Ec); source = 'conjunction'; tRef = phaseEpoch = o.tConj;
  } else if (o.tPeri != null) { Mref = 0; source = 'periastron'; tRef = phaseEpoch = o.tPeri; }
  else { Mref = 360 * hashUnit(o.id, 'phase') * D2R; source = 'assumed'; tRef = J2000_MJD; assumed.phase = true; }
  const B = skyBasis(hr[0], hr[1]), node = o.node * D2R, incl = o.incl * D2R;
  const pq = o.el.period_d, sigP = pq && Number.isFinite(pq.lo) && Number.isFinite(pq.hi) ? (pq.hi - pq.lo) / 2 : null;
  return { id: o.id, P: o.P, a: o.a, e, w, node, incl, n: TWO_PI / o.P, source, tRef, Mref, phaseEpoch, sigP, assumed, B,
    P3: toIcrs(B, 1, w, node, incl), Q3: toIcrs(B, 1, w + Math.PI / 2, node, incl), bq: o.a * Math.sqrt(1 - e * e),
    E: NaN, Mw: NaN, used: { node: o.node, incl: o.incl, omega: o.omega, ecc: e, a: o.a, period: o.P } };
}
export function evalOrbit(plan, mjd, out) {
  const M = (((plan.Mref + plan.n * (mjd - plan.tRef)) % TWO_PI) + TWO_PI) % TWO_PI;
  const E0 = plan.E === plan.E ? plan.E + (M - plan.Mw) : (plan.e > 0.8 ? Math.PI : M + plan.e * Math.sin(M));
  const E = plan.E = keplerFrom(M, plan.e, E0); plan.Mw = M;
  const x = plan.a * (Math.cos(E) - plan.e), y = plan.bq * Math.sin(E), P = plan.P3, Q = plan.Q3;
  out[0] = x * P[0] + y * Q[0]; out[1] = x * P[1] + y * Q[1]; out[2] = x * P[2] + y * Q[2];
  return out;
}
export const phaseSigmaAt = (plan, mjd) => (plan.phaseEpoch != null && plan.sigP != null ? 360 * Math.abs(mjd - plan.phaseEpoch) * plan.sigP / (plan.P * plan.P) : null);
export function orbitPlacement(rec, mjd) {
  const plan = compileOrbit(rec); if (!plan) return null;
  const xyzAu = evalOrbit(plan, mjd, [0, 0, 0]), E = plan.E, e = plan.e;
  return { xyzAu, assumed: { ...plan.assumed }, phaseSource: plan.source, phaseSigmaDeg: phaseSigmaAt(plan, mjd),
    used: { ...plan.used, trueAnomaly: trueAnomaly(E, e) / D2R, r: plan.a * (1 - e * Math.cos(E)) } };
}
export function orbitPathInto(plan, n, out) {
  for (let i = 0; i <= n; i++) {
    const E = (i === n ? 0 : i) / n * TWO_PI, x = plan.a * (Math.cos(E) - plan.e), y = plan.bq * Math.sin(E), P = plan.P3, Q = plan.Q3;
    out[3 * i] = x * P[0] + y * Q[0]; out[3 * i + 1] = x * P[1] + y * Q[1]; out[3 * i + 2] = x * P[2] + y * Q[2];
  }
  return out;
}
export function orbitPathCompiled(plan, n = 180) {
  const flat = orbitPathInto(plan, n, new Float64Array(3 * (n + 1))), out = [];
  for (let i = 0; i <= n; i++) out.push([flat[3 * i], flat[3 * i + 1], flat[3 * i + 2]]);
  return out;
}
export const orbitPath = (rec, n = 180) => { const plan = compileOrbit(rec); return plan ? orbitPathCompiled(plan, n) : []; };
