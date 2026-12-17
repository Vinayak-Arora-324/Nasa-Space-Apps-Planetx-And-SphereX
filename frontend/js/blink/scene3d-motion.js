// 3D motion layer: universal-variable Kepler propagator, osculating elements, anchored movers & validity. Pure.
import { jdFromCalendar } from './skytime.js';
import { GK, bodyHeliocentric, eclipticBasis } from './ephem.js';
import { compileOrbit, evalOrbit, phaseSigmaAt } from './scene3d-orbits.js';

const D2R = Math.PI / 180, TAU = 2 * Math.PI, MJD0 = 2400000.5, ANCHOR_EPS_D = 1e-9;
export const VIEW_JD_RANGE = { min: jdFromCalendar(1900, 1, 1), max: jdFromCalendar(2100, 1, 1) };
export const WINDOW_DAYS = 365.25, PHASE_SIGMA_MAX_DEG = 90, MU_SUN = GK * GK;

const INV_FACT = [1];
for (let k = 1; k <= 30; k++) INV_FACT.push(INV_FACT[k - 1] / k);
const KS = { c: 0, s: 0, r: 0 };

function stumpff(z) {
  if (Math.abs(z) < 1) {
    let c = 0, s = 0, p = 1;
    for (let k = 0; k < 12; k++) { c += p * INV_FACT[2 * k + 2]; s += p * INV_FACT[2 * k + 3]; p *= -z; }
    KS.c = c; KS.s = s;
  } else if (z > 0) {
    const q = Math.sqrt(z); KS.c = (1 - Math.cos(q)) / z; KS.s = (q - Math.sin(q)) / (z * q);
  } else {
    const q = Math.sqrt(-z); KS.c = (Math.cosh(q) - 1) / -z; KS.s = (Math.sinh(q) - q) / (-z * q);
  }
}

function kep(chi, alpha, r0, sigma0) {
  const x2 = chi * chi, z = alpha * x2;
  stumpff(z);
  KS.r = x2 * KS.c + sigma0 * chi * (1 - z * KS.s) + r0 * (1 - z * KS.c);
  return r0 * chi + sigma0 * x2 * KS.c + (1 - alpha * r0) * x2 * chi * KS.s;
}

export function propagate(r0, v0, mu, dt, out, warm) {
  const [x0, y0, z0] = r0, [u0, w0, q0] = v0;
  const rm = Math.hypot(x0, y0, z0), v2 = u0 * u0 + w0 * w0 + q0 * q0, sm = Math.sqrt(mu);
  const alpha = 2 / rm - v2 / mu, sigma0 = (x0 * u0 + y0 * w0 + z0 * q0) / sm, target = sm * dt;
  let f = 1, g = 0, fd = 0, gd = 1;
  if (dt !== 0) {
    let chi = warm && Number.isFinite(warm.chi) ? warm.chi : alpha > 1e-9 ? target * alpha : target / rm, lo = -Infinity, hi = Infinity;
    for (let it = 0; it < 120; it++) {
      const F = kep(chi, alpha, rm, sigma0) - target;
      if (F === 0) break;
      if (F > 0) hi = chi; else lo = chi;
      let next = chi - F / KS.r;
      if (!(KS.r > 0) || !(next > lo && next < hi) || (it > 60 && lo > -Infinity && hi < Infinity)) {
        next = lo > -Infinity && hi < Infinity ? 0.5 * (lo + hi) : chi + (F > 0 ? -1 : 1) * Math.max(1, 2 * Math.abs(chi));
      }
      const done = Math.abs(next - chi) <= 1e-15 * Math.max(1, Math.abs(chi));
      chi = next;
      if (done) break;
    }
    kep(chi, alpha, rm, sigma0);
    const x2 = chi * chi, z = alpha * x2, r = KS.r;
    f = 1 - x2 * KS.c / rm; g = dt - x2 * chi * KS.s / sm;
    fd = sm / (r * rm) * chi * (z * KS.s - 1); gd = 1 - x2 * KS.c / r;
    if (warm) warm.chi = chi;
  }
  out[0] = f * x0 + g * u0; out[1] = f * y0 + g * w0; out[2] = f * z0 + g * q0;
  if (out.length >= 6) { out[3] = fd * x0 + gd * u0; out[4] = fd * y0 + gd * w0; out[5] = fd * z0 + gd * q0; }
  return out;
}

let ECL = null;
const toEcl = (v) => [0, 1, 2].map((k) => v[0] * ECL[k][0] + v[1] * ECL[k][1] + v[2] * ECL[k][2]);
const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const clamp1 = (x) => Math.max(-1, Math.min(1, x));
const wrap360 = (d) => ((d % 360) + 360) % 360;

export function oscElements(r, v, mu, epochJd = 0) {
  if (!ECL) ECL = eclipticBasis(2000);
  const re = toEcl(r), ve = toEcl(v), rm = Math.hypot(...re), v2 = ve[0] ** 2 + ve[1] ** 2 + ve[2] ** 2;
  const h = cross3(re, ve), hm = Math.hypot(...h), vh = cross3(ve, h);
  const ev = [vh[0] / mu - re[0] / rm, vh[1] / mu - re[1] / rm, vh[2] / mu - re[2] / rm], e = Math.hypot(...ev);
  const p = hm * hm / mu, q = p / (1 + e), parabolic = Math.abs(e - 1) < 1e-9, a = parabolic ? Infinity : -mu / (v2 - 2 * mu / rm);
  const inc = Math.acos(clamp1(h[2] / hm)), nm = Math.hypot(h[1], h[0]), equatorial = nm < 1e-12 * hm;
  const node = equatorial ? 0 : Math.atan2(h[0], -h[1]);
  let omega = 0;
  if (e >= 1e-10) {
    if (!equatorial) { omega = Math.acos(clamp1((-h[1] * ev[0] + h[0] * ev[1]) / (nm * e))); if (ev[2] < 0) omega = TAU - omega; }
    else omega = h[2] > 0 ? Math.atan2(ev[1], ev[0]) : Math.atan2(-ev[1], ev[0]);
  }
  let tPeri = epochJd;
  if (e >= 1e-10) {
    let nu = Math.acos(clamp1((ev[0] * re[0] + ev[1] * re[1] + ev[2] * re[2]) / (e * rm)));
    if (re[0] * ve[0] + re[1] * ve[1] + re[2] * ve[2] < 0) nu = -nu;
    const t2 = Math.tan(nu / 2);
    if (parabolic) tPeri = epochJd - 0.5 * Math.sqrt(p * p * p / mu) * (t2 + t2 ** 3 / 3);
    else if (e < 1) { const E = 2 * Math.atan(Math.sqrt((1 - e) / (1 + e)) * t2); tPeri = epochJd - (E - e * Math.sin(E)) / Math.sqrt(mu / (a ** 3)); }
    else { const H = 2 * Math.atanh(Math.sqrt((e - 1) / (e + 1)) * t2); tPeri = epochJd - (e * Math.sinh(H) - H) / Math.sqrt(mu / (-(a ** 3))); }
  }
  return { a, e, i: inc / D2R, node: wrap360(node / D2R), omega: wrap360(omega / D2R), q, period: e < 1 && !parabolic ? TAU * Math.sqrt(a ** 3 / mu) : null, tPeri };
}

const EPHEM_BODY = Object.fromEntries(['mercury', 'venus', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'earth', 'moon'].map((b) => [`ss:${b}`, b]));
const vec3 = (a) => Array.isArray(a) && a.length === 3 && a.every(Number.isFinite);
const defaultClient = { bodyHeliocentric };

export function compileMover(o, { payloadMjd, client = defaultClient } = {}) {
  const pos = o?.position;
  if (!pos) return null;
  if (pos.model === 'orbit') {
    const plan = compileOrbit(o);
    return plan ? { id: o.id, model: 'orbit', plan, assumed: plan.source === 'assumed', payloadMjd: payloadMjd ?? null } : null;
  }
  const mjd0 = payloadMjd ?? pos.mjd;
  if (pos.model !== 'state' || !vec3(pos.xyz_au) || !Number.isFinite(mjd0)) return null;
  const server = pos.xyz_au.slice(), osc = pos.osc;
  if (osc && vec3(osc.xyz_au) && vec3(osc.vxyz_au_d) && Number.isFinite(osc.epoch_jd) && osc.frame === 'icrf-heliocentric' && Math.hypot(...osc.xyz_au) > 0) {
    const r0 = osc.xyz_au.slice(), v0 = osc.vxyz_au_d.slice(), tmp = propagate(r0, v0, MU_SUN, mjd0 + MJD0 - osc.epoch_jd, [0, 0, 0]);
    return { id: o.id, model: 'kepler', r0, v0, epochJd: osc.epoch_jd, warm: { chi: NaN }, server, payloadMjd: mjd0,
      anchor: [server[0] - tmp[0], server[1] - tmp[1], server[2] - tmp[2]], elements: oscElements(r0, v0, MU_SUN, osc.epoch_jd) };
  }
  const body = EPHEM_BODY[o.id], source = o.provenance?.source;
  if (body && o.host === 'ss:sun' && (source === undefined || source === 'ephem')) {
    const tmp = client.bodyHeliocentric(mjd0 + MJD0, body, [0, 0, 0]);
    return { id: o.id, model: 'ephem', body, client, server, payloadMjd: mjd0, anchor: [server[0] - tmp[0], server[1] - tmp[1], server[2] - tmp[2]] };
  }
  return null;
}

export function evalMover(m, mjd, out) {
  if (m.model === 'orbit') return evalOrbit(m.plan, mjd, out);
  if (Math.abs(mjd - m.payloadMjd) < ANCHOR_EPS_D) { out[0] = m.server[0]; out[1] = m.server[1]; out[2] = m.server[2]; return out; }
  if (m.model === 'ephem') m.client.bodyHeliocentric(mjd + MJD0, m.body, out);
  else propagate(m.r0, m.v0, MU_SUN, mjd + MJD0 - m.epochJd, out, m.warm);
  out[0] += m.anchor[0]; out[1] += m.anchor[1]; out[2] += m.anchor[2];
  return out;
}

export function moverValidity(m, mjd) {
  const jd = mjd + MJD0;
  if (m.model === 'kepler') {
    const ok = Math.abs(jd - m.epochJd) <= WINDOW_DAYS;
    return { ok, reason: ok ? null : 'osc-epoch', lo: m.epochJd - WINDOW_DAYS, hi: m.epochJd + WINDOW_DAYS, sigmaDeg: null };
  }
  if (m.model === 'orbit') {
    const plan = m.plan;
    if (plan.source === 'assumed') return { ok: true, reason: 'assumed-phase', lo: VIEW_JD_RANGE.min, hi: VIEW_JD_RANGE.max, sigmaDeg: null };
    const sigmaDeg = phaseSigmaAt(plan, mjd), ok = sigmaDeg === null || sigmaDeg <= PHASE_SIGMA_MAX_DEG;
    let lo = VIEW_JD_RANGE.min, hi = VIEW_JD_RANGE.max;
    if (plan.sigP > 0) { const half = PHASE_SIGMA_MAX_DEG * plan.P * plan.P / (360 * plan.sigP), t0 = plan.phaseEpoch + MJD0; lo = t0 - half; hi = t0 + half; }
    return { ok, reason: ok ? null : 'phase-sigma', lo, hi, sigmaDeg };
  }
  return { ok: true, reason: null, lo: VIEW_JD_RANGE.min, hi: VIEW_JD_RANGE.max, sigmaDeg: null };
}

export function oscPath(m, n, maxAu = 50, out = new Float64Array(3 * (n + 1))) {
  if (!m || m.model !== 'kepler') throw new Error('oscPath needs a kepler mover');
  const r = m.r0, v = m.v0, rm = Math.hypot(...r), h = cross3(r, v), hm = Math.hypot(...h), hh = [h[0] / hm, h[1] / hm, h[2] / hm];
  const vh = cross3(v, h), ev = [vh[0] / MU_SUN - r[0] / rm, vh[1] / MU_SUN - r[1] / rm, vh[2] / MU_SUN - r[2] / rm], e = Math.hypot(...ev);
  const P = e > 1e-10 ? [ev[0] / e, ev[1] / e, ev[2] / e] : [r[0] / rm, r[1] / rm, r[2] / rm], Q = cross3(hh, P);
  const p = hm * hm / MU_SUN, q = p / (1 + e), A = m.anchor;
  const put = (k, x, y) => { out[3 * k] = x * P[0] + y * Q[0] + A[0]; out[3 * k + 1] = x * P[1] + y * Q[1] + A[1]; out[3 * k + 2] = x * P[2] + y * Q[2] + A[2]; };
  if ((e < 1 ? p / (1 - e) : Infinity) <= maxAu) {
    const a = p / (1 - e * e), b = a * Math.sqrt(1 - e * e);
    for (let k = 0; k <= n; k++) { const E = (k === n ? 0 : k) / n * TAU; put(k, a * (Math.cos(E) - e), b * Math.sin(E)); }
  } else {
    const R = Math.max(maxAu, 2 * q), tmax = Math.tan(Math.acos(clamp1((p / R - 1) / e)) / 2);
    for (let k = 0; k <= n; k++) { const nu = 2 * Math.atan((2 * k / n - 1) * tmax), rr = p / (1 + e * Math.cos(nu)); put(k, rr * Math.cos(nu), rr * Math.sin(nu)); }
  }
  return out;
}

const SMALL_KINDS = new Set(['asteroid', 'comet', 'dwarf_planet']);
const plural = (n, one, many) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

export function motionSummary(items) {
  const fam = { planets: 0, moon: 0, small: 0, exo: 0, bh: 0, other: new Map() }, bad = { small: 0, exo: 0, bh: 0, other: 0 }, ill = { exo: 0, bh: 0, other: 0 };
  let beyond = 0, illustrative = 0;
  for (const it of items) {
    if (!it || (it.model !== 'ephem' && it.model !== 'kepler' && it.model !== 'orbit')) continue;
    const off = it.valid === false ? 1 : 0, il = it.illustrative ? 1 : 0;
    beyond += off; illustrative += il;
    if (it.model === 'ephem') { if (it.kind === 'moon') fam.moon++; else fam.planets++; }
    else if (it.model === 'kepler' || SMALL_KINDS.has(it.kind)) { fam.small++; bad.small += off; }
    else if (it.kind === 'exoplanet') { fam.exo++; bad.exo += off; ill.exo += il; }
    else if (it.kind === 'black_hole') { fam.bh++; bad.bh += off; ill.bh += il; }
    else { fam.other.set(it.kind, (fam.other.get(it.kind) || 0) + 1); bad.other += off; ill.other += il; }
  }
  const counts = { planets: fam.planets, moon: fam.moon, smallBodies: fam.small, exoplanets: fam.exo, blackHoles: fam.bh, other: Object.fromEntries(fam.other), beyond, illustrative };
  const parts = [], range = (k) => (bad[k] ? `${bad[k].toLocaleString('en-US')} beyond their range` : '');
  const paren = (...xs) => { const s = xs.filter(Boolean).join('; '); return s ? ` (${s})` : ''; };
  if (fam.planets || fam.moon) {
    const who = fam.planets && fam.moon ? `${plural(fam.planets, 'planet', 'planets')} and the Moon` : fam.planets ? plural(fam.planets, 'planet', 'planets') : 'the Moon';
    parts.push(`${who} (ephemeris)`);
  }
  if (fam.small) parts.push(`${plural(fam.small, 'small body', 'small bodies')}${paren('SkyBoT orbits, ±1 yr', range('small'))}`);
  const orbitFam = (n, noun, k, noteIll) => {
    if (!n) return;
    const all = ill[k] === n, none = ill[k] === 0;
    parts.push(`${plural(n, noun[0], noun[1])}${all ? ' ◌' : ''}${paren(all ? noteIll : none ? 'measured orbits' : `${ill[k].toLocaleString('en-US')} ◌ ${noteIll}`, range(k))}`);
  };
  orbitFam(fam.exo, ['exoplanet', 'exoplanets'], 'exo', 'orbit orientation unknown');
  orbitFam(fam.bh, ['black hole', 'black holes'], 'bh', 'no phase epoch published');
  for (const [kind, n] of fam.other) { const noun = kind.replace(/_/g, ' '); parts.push(`${plural(n, noun, noun + 's')}${paren(range('other'))}`); }
  return { text: parts.length ? `Moving: ${parts.join(' · ')}` : '', counts };
}
