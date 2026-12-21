// Object store and pure per-frame helpers for Scene3D (no DOM, no WebGL).
import { kindSpec, kinds, SCHEMA_MAJOR, toPc, toKm, pcExact, unitScaled, rendererOf, clusterRgb, layerOf, isAccreting, preferredStarDistance, preferredFields, isSupermassive, isMilkyWay } from './scene3d-registry.js';
import * as F from './scene3d-frames.js';
import { radecToXyz, smoothstep, KM_PER_AU } from './scene3d-math.js';
import { orbitPlacement, J2000_MJD, hashUnit, phaseSigmaAt, trueAnomaly } from './scene3d-orbits.js';
import { compileMover, evalMover, moverValidity, motionSummary, WINDOW_DAYS, PHASE_SIGMA_MAX_DEG } from './scene3d-motion.js';
import { INF_PC, MW_FADE_PC, SKY_FADE_PC, SKY_PICK_MIN, skyFade, infinityPickable, relOfEntry, nebulaItem, projectAxes } from './scene3d-nebula.js';
import { galaxyItem, milkyWayItem, galaxyFade, galacticAxes } from './scene3d-galaxy.js';
import { DWARF_TAB, interp } from './scene3d-physics.js';
export { motionSummary, INF_PC, MW_FADE_PC, SKY_FADE_PC, SKY_PICK_MIN, skyFade, infinityPickable, nebulaItem, projectAxes, galaxyItem, milkyWayItem, galaxyFade, preferredStarDistance };
export { STAR_CREDIT_TEXT, starCreditItem, creditItems, creditsLine } from './scene3d-registry.js';

const { AU_PER_PC } = F, SUN = 'ss:sun', EARTH = 'ss:earth', MJD0 = 2400000.5, D2R = Math.PI / 180;
export const GREY_ALPHA = 0.35, GALAXY_PICK_MIN = 0.25, MW_GO_PC = 60000, HOLLOW_MIN_PX = 8, GLOW_K = 0.002, GLOW_UNKNOWN = 0.1, GLOW_NEAR = [1.5, 4];
export const LENS_MIN_PX = 9, SHADOW_PER_RS = 2.598, LENS_FLOOR_PX = 1.5, LENS_CAP = 0.05, LENS_TAPER_IN = 3, LENS_TAPER_OUT = 6, LENS_TAPER_QUAD = 4;
export const HOME_MERGE_PX = 30, SUN_ID = 'ss:sun', MW_ID = 'gal:milky_way', HOME_SUN_TEXT = 'Sun · you started here', HOME_MW_TEXT = 'Milky Way centre · Sgr A*', HOME_MERGED_TEXT = 'Milky Way · the Sun is here';

export const greyRgb = (c) => { const l = 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]; return [c[0] * 0.2 + l * 0.8, c[1] * 0.2 + l * 0.8, c[2] * 0.2 + l * 0.8]; };
const moverOk = (m, mjd) => (m.model === 'kepler' ? Math.abs(mjd + MJD0 - m.epochJd) <= WINDOW_DAYS : m.model === 'orbit' ? (m.plan.source === 'assumed' || (phaseSigmaAt(m.plan, mjd) ?? 0) <= PHASE_SIGMA_MAX_DEG) : true);
const hasXyz = (p) => Array.isArray(p) && p.length >= 3 && p.every(Number.isFinite);

export function losOffsetPc(o) {
  const p = o?.position; if (!p || p.method !== 'group-member' || !p.dist) return 0;
  const R = toPc(o.props?.group_radius), D = toPc(p.dist); if (!(R > 0) || !(D > 0)) return 0;
  const k = toPc({ v: 1, unit: p.dist.unit });
  let b = R; if (Number.isFinite(p.dist.lo)) b = Math.min(b, D - p.dist.lo * k); if (Number.isFinite(p.dist.hi)) b = Math.min(b, p.dist.hi * k - D);
  return b > 0 ? b * (hashUnit(o.id, 'los') + hashUnit(o.id, 'los2') - 1) : 0;
}

export class ObjectStore {
  constructor(opts = {}) { this.opts = opts; this._evidence = false; this._clear(); }
  _clear() {
    Object.assign(this, { byId: new Map(), byKind: new Map(), recs: [], _place: new Map(), stars: new Map(), earth: null, query: null, kindStatus: {},
      skipped: 0, _earthAu: [0, 0, 0], _idx: null, mjd: null, _movers: [], _sunRecs: [], _earthRec: null, _scr: [0, 0, 0], _layers: null });
  }
  get hasSolar() { return !!this.earth; }
  get evidence() { return this._evidence; }
  get(id) { return this.byId.get(id) || null; }
  mover(id) { return this._place.get(id)?.mover || null; }
  placement(id) { const r = this._place.get(id); return r ? { sysAu: r.sysAu, galPc: r.galPc, dir: r.dir, orbit: r.orbit, losPc: r.galPcSpread && !this._evidence ? r.losPc : 0, greyed: r.greyed } : null; }
  validity(id, mjd = this.mjd) { const r = this._place.get(id); return r?.mover && Number.isFinite(mjd) ? moverValidity(r.mover, mjd) : { ok: true, reason: null }; }
  motionItems(visible) {
    return visible.flatMap((e) => { const r = this._place.get(e.id); return r?.mover ? [{ kind: r.kind, model: r.mover.model, illustrative: r.o.evidence === 'illustrative' || r.o.evidence === 'invalid' || !!r.mover.assumed || r.greyed, valid: !r.greyed }] : []; });
  }
  setTime(mjd, { hosts = null } = {}) {
    if (!Number.isFinite(mjd)) return false;
    const want = hosts instanceof Set ? hosts : Array.isArray(hosts) ? new Set(hosts) : null, E = this._earthRec;
    let moved = false, earthMoved = false;
    if (E?.mover && E.evalMjd !== mjd) { this._evalRec(E, mjd); earthMoved = moved = true; }
    for (const r of this._movers) {
      if (r === E || r.evalMjd === mjd || (r.host !== SUN && !(want && (want.has(r.host) || want.has(r.rawHost))))) continue;
      this._evalRec(r, mjd); moved = true;
    }
    if (earthMoved) for (const r of this._sunRecs) this._galSun(r);
    this.mjd = mjd; return moved;
  }
  _galSun(r) { const e = this._earthAu, s = r.sysAu; if (!s) return; const g = r.galPc || (r.galPc = [0, 0, 0]); g[0] = (s[0] - e[0]) / AU_PER_PC; g[1] = (s[1] - e[1]) / AU_PER_PC; g[2] = (s[2] - e[2]) / AU_PER_PC; }
  _galHost(r) { const h = r.host ? this.hostPc(r.host) : null; if (!h) { r.galPc = null; return; } const g = r.galPc || (r.galPc = [0, 0, 0]); g[0] = h[0] + r.sysAu[0] / AU_PER_PC; g[1] = h[1] + r.sysAu[1] / AU_PER_PC; g[2] = h[2] + r.sysAu[2] / AU_PER_PC; }
  _evalRec(r, mjd) {
    const m = r.mover;
    if (m.model === 'orbit' && r.orbit) {
      const plan = m.plan, o = r.orbit, S = evalMover(m, mjd, o.xyzAu), E = plan.E, e = plan.e;
      r.sysAu[0] = S[0]; r.sysAu[1] = S[1]; r.sysAu[2] = S[2];
      o.phaseSigmaDeg = phaseSigmaAt(plan, mjd); o.used.trueAnomaly = trueAnomaly(E, e) / D2R; o.used.r = plan.a * (1 - e * Math.cos(E));
    } else if (r.sysAu) { const S = evalMover(m, mjd, this._scr); r.sysAu[0] = S[0]; r.sysAu[1] = S[1]; r.sysAu[2] = S[2]; }
    if (r.sysAu) { if (r.host === SUN) this._galSun(r); else this._galHost(r); }
    r.evalMjd = mjd; r.greyed = !moverOk(m, mjd);
  }
  setEvidence(on) {
    on = !!on; if (on === this._evidence) return false;
    this._evidence = on; let moved = false;
    for (const r of this.recs) if (r.galPcSpread) { r.galPc = on ? r.galPcExact : r.galPcSpread; moved = true; }
    return moved;
  }
  resolveHost(id) { return !id || id === SUN || !this._resolver ? id || null : this._resolver.key(id) || id; }
  hostPc(id) { if (id === SUN) return [0, 0, 0]; const pc = this._resolver?.pc(this._resolver.key(id) || id); return hasXyz(pc) ? pc : this.opts.hostPc?.(id) || null; }
  setHostResolver(resolver) {
    this._resolver = typeof resolver?.key === 'function' && typeof resolver?.pc === 'function' ? resolver : null; this._idx = null;
    for (const r of this.recs) if (r.rawHost && r.rawHost !== SUN) { r.host = this.resolveHost(r.rawHost); r.parent = this.resolveHost(r.o.parent || r.rawHost); this._placeRecord(r, this._earthAu); }
  }
  refreshHosts() { for (const r of this.recs) if (r.rawHost && r.rawHost !== SUN) this._placeRecord(r, this._earthAu); }
  _index() {
    if (this._idx) return this._idx;
    const kids = new Map(), stars = new Map(), put = (k, o) => { if (!kids.has(k)) kids.set(k, []); kids.get(k).push(o); };
    for (const r of this.recs) { if (r.parent && r.parent !== SUN) put(r.parent, r.o); if (r.o.parent && r.o.parent !== SUN && r.o.parent !== r.parent) put(r.o.parent, r.o); }
    for (const s of this.stars.values()) { const k = this.resolveHost(s.id); if (!stars.has(k)) stars.set(k, s); }
    for (const s of this.stars.values()) for (const a of Array.isArray(s.same_as) ? s.same_as : []) { const k = this.resolveHost(a); if (!stars.has(k)) stars.set(k, s); }
    return (this._idx = { kids, stars });
  }
  childrenOf(id) { return (this._index().kids.get(id) || []).slice(); }
  starRecord(k) { return this._index().stars.get(k) || this.stars.get(k) || null; }
  hostName(k) { return this.starRecord(k)?.name || this.get(k)?.name || k; }

  ingest(payload, { merge = false } = {}) {
    const m = typeof payload?.schema === 'string' ? /^space-maps\.objects\/(\d+)/.exec(payload.schema) : null;
    if (!m || Number(m[1]) !== SCHEMA_MAJOR) { if (!merge) this._clear(); return { ok: false, error: 'Objects need a newer page; reload' }; }
    let replace = null;
    if (!merge) {
      this._clear();
      this.query = payload.query ? { ...payload.query, ...(Array.isArray(payload.query.kinds) ? { kinds: payload.query.kinds.slice() } : {}) } : null;
      this.kindStatus = { ...(payload.kinds || {}) };
    } else {
      const qk = Array.isArray(payload.query?.kinds) ? payload.query.kinds : [], kk = payload.kinds && typeof payload.kinds === 'object' ? Object.keys(payload.kinds) : [];
      const ok = Array.isArray(payload.objects) ? payload.objects.map((o) => o?.kind).filter((k) => typeof k === 'string') : [];
      replace = new Set(qk.length || kk.length ? [...qk, ...kk] : ok);
      if (replace.has('star')) this.stars.clear();
      for (const k of replace) this.byKind.delete(k);
      if (replace.size) {
        const keep = [];
        for (const r of this.recs) {
          if (replace.has(r.kind)) { this.byId.delete(r.id); this._place.delete(r.id); }
          else keep.push(r);
        }
        this.recs = keep;
        this._movers = this._movers.filter((r) => !replace.has(r.kind));
        this._sunRecs = this._sunRecs.filter((r) => !replace.has(r.kind));
      }
      this._idx = null;
      if (payload.query) {
        const prevKs = Array.isArray(this.query?.kinds) ? this.query.kinds : [], nextKs = Array.isArray(payload.query.kinds) ? payload.query.kinds : [];
        this.query = { ...(this.query || {}), ...payload.query, kinds: [...new Set([...prevKs, ...nextKs])] };
      }
      this.kindStatus = { ...this.kindStatus, ...(payload.kinds || {}) };
    }
    const payloadMjd = Number.isFinite(payload.query?.mjd) ? payload.query.mjd : (Number.isFinite(this.query?.mjd) ? this.query.mjd : null);
    if (!merge || this.mjd === null) this.mjd = payloadMjd ?? J2000_MJD;
    let unknownKinds = 0; const accepted = [];
    for (const o of Array.isArray(payload.objects) ? payload.objects : []) {
      if (!o || typeof o.id !== 'string' || typeof o.kind !== 'string' || !o.position || typeof o.position !== 'object') { this.skipped++; continue; }
      const spec = kindSpec(o.kind); if (!spec) { unknownKinds++; continue; }
      if (spec.builtin && o.kind === 'star' && !this.stars.has(o.id)) { this.stars.set(o.id, o); continue; }
      if (spec.builtin || this.byId.has(o.id)) { this.skipped++; continue; }
      this.byId.set(o.id, o); accepted.push(o);
      if (!this.byKind.has(o.kind)) this.byKind.set(o.kind, []); this.byKind.get(o.kind).push(o);
    }
    this.earth = this.byId.get(EARTH) || null;
    const keepEarth = merge && !replace?.has('planet') && hasXyz(this._earthRec?.sysAu);
    const e = this._earthAu = keepEarth ? this._earthRec.sysAu : hasXyz(this.earth?.position?.xyz_au) ? this.earth.position.xyz_au : [0, 0, 0];
    const added = [];
    for (const o of accepted) {
      const rec = { o, id: o.id, kind: o.kind, rawHost: o.host || null, host: this.resolveHost(o.host), parent: this.resolveHost(o.parent || o.host),
        spec: kindSpec(o.kind), sysAu: null, galPc: null, dir: null, orbit: null, mover: null, evalMjd: null, greyed: false, orbitAu: null };
      try { rec.mover = compileMover(o, { payloadMjd }); } catch {}
      this._placeRecord(rec, e);
      if (rec.mover) { rec.evalMjd = rec.mover.model === 'orbit' ? this.mjd : rec.mover.payloadMjd; rec.greyed = !moverOk(rec.mover, rec.evalMjd); if (rec.mover.model === 'orbit') rec.orbitAu = rec.mover.plan.a * (1 + rec.mover.plan.e); this._movers.push(rec); }
      if (rec.host === SUN) this._sunRecs.push(rec);
      this.recs.push(rec); this._place.set(o.id, rec); added.push(rec);
    }
    this._earthRec = this._place.get(EARTH) || null; if (this._earthRec?.sysAu) this._earthAu = this._earthRec.sysAu;
    if (merge && replace?.has('planet')) for (const r of this._sunRecs) this._galSun(r);
    this._spread(added); return { ok: true, unknownKinds };
  }
  _placeRecord(rec, earthAu) {
    const p = rec.o.position;
    if (p.model === 'state' && hasXyz(p.xyz_au)) {
      rec.sysAu = p.xyz_au.slice(0, 3);
      if (rec.host === SUN) rec.galPc = [(p.xyz_au[0] - earthAu[0]) / AU_PER_PC, (p.xyz_au[1] - earthAu[1]) / AU_PER_PC, (p.xyz_au[2] - earthAu[2]) / AU_PER_PC]; else this._galHost(rec);
    } else if (p.model === 'orbit') {
      if (rec.orbit === null) {
        if (rec.mover?.model === 'orbit') {
          const plan = rec.mover.plan, xyz = evalMover(rec.mover, this.mjd, [0, 0, 0]), E = plan.E, e = plan.e;
          rec.orbit = { xyzAu: xyz, assumed: { ...plan.assumed }, phaseSource: plan.source, phaseSigmaDeg: phaseSigmaAt(plan, this.mjd), used: { ...plan.used, trueAnomaly: trueAnomaly(E, e) / D2R, r: plan.a * (1 - e * Math.cos(E)) } };
        } else rec.orbit = orbitPlacement(rec.o, this.mjd);
      }
      if (!rec.orbit) return;
      rec.sysAu = rec.sysAu || [0, 0, 0]; rec.sysAu[0] = rec.orbit.xyzAu[0]; rec.sysAu[1] = rec.orbit.xyzAu[1]; rec.sysAu[2] = rec.orbit.xyzAu[2];
      this._galHost(rec);
    } else if (p.model === 'fixed' && Number.isFinite(p.ra) && Number.isFinite(p.dec)) {
      const d = p.dist ? toPc(p.dist) : null;
      if (Number.isFinite(d)) rec.galPc = radecToXyz(p.ra, p.dec, d); else if (!p.dist) rec.dir = radecToXyz(p.ra, p.dec, 1);
    }
  }
  _spread(list = this.recs) {
    for (const r of list) {
      r.galPcExact = r.galPc; r.galPcSpread = null; r.losPc = 0; const p = r.o.position; if (!r.galPc || p?.model !== 'fixed') continue;
      const host = r.kind === 'black_hole' && isSupermassive(r.o) && r.o.parent ? this.byId.get(r.o.parent) : r.o, off = host ? losOffsetPc(host) : 0, d = toPc(p.dist);
      if (!off || !(d > 0)) continue;
      r.losPc = off; r.galPcSpread = radecToXyz(p.ra, p.dec, d + off); if (!this._evidence) r.galPc = r.galPcSpread;
    }
  }
  counts() { return Object.fromEntries([...this.byKind].map(([k, l]) => [k, l.length])); }
  errorNotes() {
    const order = new Map(kinds().map((s, i) => [s.kind, i])), groups = new Map(), rank = (k) => order.get(k) ?? 1e6;
    for (const [kind, st] of Object.entries(this.kindStatus)) { if (st?.status !== 'error') continue; const msg = st.error || 'unknown error'; if (!groups.has(msg)) groups.set(msg, []); groups.get(msg).push(kind); }
    return [...groups].map(([error, ks]) => ({ kinds: ks.sort((a, b) => rank(a) - rank(b)), error })).sort((a, b) => rank(a.kinds[0]) - rank(b.kinds[0]));
  }
}

export const kindsPhrase = (ks) => { const w = ks.map((k) => kindSpec(k)?.noun[1] || `${k.replace(/_/g, ' ')}s`), t = w.length < 2 ? w.join('') : `${w.slice(0, -1).join(', ')} and ${w[w.length - 1]}`; return t ? t[0].toUpperCase() + t.slice(1) : ''; };
export const billboardKind = (spec, o) => (typeof spec.billboard === 'function' ? spec.billboard(o) : spec.billboard) || 'cluster';
export const presenceOf = (e) => e.galaxyFade ?? e.mwFade ?? 1;

export function visibleObjects(store, ctx) {
  store.setEvidence?.(!!ctx.evidence);
  const out = [], layers = ctx.layers || {}, ev = { evidence: !!ctx.evidence, layers }, hostedFrame = F.isHosted(ctx.frame);
  store._layers = layers; const gf = ctx.galaxyFade ?? (ctx.cam ? galaxyFade(ctx.cam) : null);
  for (const r of store.recs) {
    const spec = r.spec, renderer = rendererOf(spec, ctx.frame, r.o);
    if (!renderer || (spec.layer && layers[spec.layer] === false) || !spec.visible(r.o, ev) || (r.greyed && ev.evidence)) continue;
    const hasCosmos = !hostedFrame && !!rendererOf(spec, 'cosmos', r.o);
    if (hostedFrame) { if (!r.sysAu || !ctx.inHost(r.host)) continue; }
    else if (r.id === EARTH || (!r.galPc && !(r.dir && (renderer === 'billboard' || renderer === 'marker'))) || (spec.galaxyScope === 'cone' && r.o.in_cone !== true && !hasCosmos)) continue;
    const entry = { o: r.o, spec, renderer, id: r.id, kind: r.kind, host: r.host, sysAu: r.sysAu, galPc: r.galPc, dir: r.dir };
    if (r.greyed) entry.greyed = true;
    if (r.mover) { entry.motion = r.mover.model; if (r.o.evidence === 'illustrative' || r.mover.assumed) entry.illustrative = true; }
    if (!r.galPc && r.dir && !hostedFrame) entry.atInfinity = true;
    if (ctx.frame === 'galaxy' && gf != null) { if (!hasCosmos) entry.galaxyFade = gf; else if (renderer === 'billboard' && billboardKind(spec, r.o) === 'milky_way') entry.mwFade = 1 - gf; }
    out.push(entry);
  }
  return out;
}

export function smbhVisible(entry, items, { selectedId = null, inCone, forward = null } = {}) {
  if (!entry || entry.kind !== 'black_hole' || !isSupermassive(entry.o) || (selectedId != null && selectedId === entry.id) || (inCone ?? entry.o.in_cone === true)) return true;
  const it = items instanceof Map ? items.get(entry.o.parent) : (items || []).find((i) => i.id === entry.o.parent);
  if (!it || (it.billboard === 'milky_way' && it.galaxyFade !== 0)) return false;
  const behind = it.screen === null || (Array.isArray(forward) && Array.isArray(it.rel) && it.rel[0] * forward[0] + it.rel[1] * forward[1] + it.rel[2] * forward[2] <= 0);
  return behind ? !!(it.inside && Number.isFinite(it.dist) && Number.isFinite(it.radiusUnits) && it.dist <= it.radiusUnits) : !!(it.inside || (it.semiMajorPx != null && it.semiMajorPx >= 40));
}
export const withSmbh = (visible, items, opts) => { const byId = new Map((items || []).map((i) => [i.id, i])); return visible.filter((e) => smbhVisible(e, byId, opts)); };
export const framePos = (e, cam) => (!e.atInfinity && cam.frame === 'system' ? (e.sysAu ? [e.sysAu[0] - cam.pos[0], e.sysAu[1] - cam.pos[1], e.sysAu[2] - cam.pos[2]] : null) : relOfEntry(e, cam));
export const fromYouFor = (e, rel, fmt) => (!e || e.atInfinity || !rel ? null : fmt(rel));
export function visibleCounts(visible, groups = null) {
  const counts = {}, direct = {};
  for (const e of visible) { counts[e.kind] = (counts[e.kind] || 0) + 1; if (e.atInfinity) direct[e.kind] = (direct[e.kind] || 0) + 1; }
  if (groups) for (const g of Object.values(groups)) if (g.extra) for (const [k, n] of Object.entries(g.extra)) counts[k] = (counts[k] || 0) + n;
  return { counts, direct };
}

export function groupState(store, visible, cam, pxPerRad, GROUP_PX = 8, opts = {}) {
  if (cam.frame !== 'galaxy') return {};
  const layers = opts.layers || store._layers || {}, evidence = opts.evidence != null ? !!opts.evidence : !!store.evidence, seen = new Set(visible.map((e) => e.id)), by = new Map();
  for (const r of store.recs) {
    const spec = r.spec;
    if (!r.host || !r.sysAu || r.id === EARTH || !rendererOf(spec, 'galaxy', r.o) || (spec.layer && layers[spec.layer] === false)) continue;
    if (spec.galaxyScope === 'cone' && r.o.in_cone !== true && !rendererOf(spec, 'cosmos', r.o)) continue;
    if (!by.has(r.host)) by.set(r.host, []); by.get(r.host).push(r);
  }
  const out = {}, w = F.worldPc(cam);
  for (const [host, list] of by) {
    const pcPos = store.hostPc(host); if (!pcPos) continue;
    let maxR = 0; const byKind = {};
    for (const r of list) { maxR = Math.max(maxR, r.orbitAu ?? Math.hypot(r.sysAu[0], r.sysAu[1], r.sysAu[2])); byKind[r.kind] = (byKind[r.kind] || 0) + 1; }
    const dist = Math.hypot(pcPos[0] - w[0], pcPos[1] - w[1], pcPos[2] - w[2]) * AU_PER_PC, name = host === SUN ? 'Solar system' : store.hostName(host);
    const kk = Object.keys(byKind), kind = kk.length === 1 ? kk[0] : null, noun = kind ? kindSpec(kind)?.noun ?? null : null;
    const label = host !== SUN && noun ? `${name} · ${list.length} ${noun[list.length === 1 ? 0 : 1]}` : `${name} · ${list.length}`;
    const ev = (host === SUN ? null : store.starRecord(host))?.evidence || 'measured';
    const grouped = list.length >= (host === SUN ? 2 : 1) && dist > 0 && (maxR / dist) * pxPerRad < GROUP_PX, hidden = evidence && ev === 'illustrative';
    let extra = null; if (!hidden) for (const r of list) if (!seen.has(r.id) && (grouped || r.greyed)) { extra = extra || {}; extra[r.kind] = (extra[r.kind] || 0) + 1; }
    out[host] = { grouped, count: list.length, byKind, pcPos: pcPos.slice(), name, kind: host === SUN ? null : kind, noun: host === SUN ? null : noun, label, evidence: ev, hollow: ev === 'derived', hidden, extra };
  }
  return out;
}

export const pickPriority = (e) => ((e.renderer === 'marker' || (e.renderer === 'billboard' && e.markerOnly)) && e.spec.pick.marker != null ? e.spec.pick.marker : e.spec.pick.priority);
export const groupTarget = (sel, sunId = SUN) => (!sel || sel.kind !== 'group' ? sel : ((h) => (h === sunId ? sel : { kind: 'star', id: h }))(String(sel.id).replace(/^group:/, '')));
const isGrouped = (groups, e) => !!(e.host && groups[e.host]?.grouped), skyOf = (sky, e) => (typeof sky === 'function' ? sky(e) : sky);
export const choosePick = (cands) => { let b = null; for (const c of cands) if (c && (!b || c.priority < b.priority || (c.priority === b.priority && c.d < b.d))) b = c; return b; };
export const skyFadeOf = (cam) => (e) => skyFade(cam, e?.spec?.skyFadePc || SKY_FADE_PC);

export function pickObjects(visible, groups, px, py, maxPx, { project, framePos: pos, reach = () => 0, skyFade: sky = 1, galaxyFade: gfade = 1 }) {
  const cands = [];
  for (const e of visible) {
    if (isGrouped(groups, e) || (e.atInfinity && !infinityPickable(skyOf(sky, e))) || presenceOf(e) < GALAXY_PICK_MIN) continue;
    const rel = pos(e), q = rel && project(rel), d = q ? Math.hypot(q[0] - px, q[1] - py) : Infinity;
    if (d <= Math.max(maxPx, reach(e) || 0)) cands.push(e.greyed ? { sel: { kind: e.kind, id: e.id }, priority: pickPriority(e), d, greyed: true } : { sel: { kind: e.kind, id: e.id }, priority: pickPriority(e), d });
  }
  for (const [host, g] of Object.entries(groups)) {
    if (!g.grouped || g.hidden || gfade < GALAXY_PICK_MIN) continue;
    const rel = pos({ galPc: g.pcPos, host, group: true }), q = rel && project(rel), d = q ? Math.hypot(q[0] - px, q[1] - py) : Infinity;
    if (d <= maxPx) cands.push({ sel: { kind: 'group', id: 'group:' + host }, priority: 10, d });
  }
  return choosePick(cands);
}

export function labelCandidates(visible, groups, { project, framePos: pos, discPx = () => 0, skyFade: sky = 1, galaxyFade: gfade = 1 }) {
  const out = [], pools = new Map();
  for (const e of visible) {
    const L = e.spec.label; if (!L || isGrouped(groups, e) || (e.atInfinity && !infinityPickable(skyOf(sky, e))) || presenceOf(e) < GALAXY_PICK_MIN) continue;
    const rel = pos(e), q = rel && project(rel); if (!q || (L.hideOverDiscPx != null && discPx(e) > L.hideOverDiscPx)) continue;
    const alpha = (e.atInfinity ? skyOf(sky, e) : 1) * presenceOf(e);
    const item = { x: q[0], y: q[1], key: L.key(e.o), text: e.greyed ? `${e.o.name} (extrapolated)` : e.motion && e.illustrative ? `${e.o.name} ◌` : e.o.name, ...(e.greyed ? { greyed: true } : {}), ...(e.atInfinity || alpha < 1 ? { alpha } : {}) };
    if (L.max == null) { out.push(item); continue; }
    const pool = L.group || e.kind; if (!pools.has(pool)) pools.set(pool, { max: L.max, items: [] }); pools.get(pool).items.push(item);
  }
  for (const { max, items } of pools.values()) out.push(...items.sort((a, b) => a.key - b.key).slice(0, max));
  for (const [host, g] of Object.entries(groups)) {
    if (!g.grouped || g.hidden || gfade < GALAXY_PICK_MIN) continue;
    const rel = pos({ galPc: g.pcPos, host, group: true }), q = rel && project(rel);
    if (q) out.push({ x: q[0], y: q[1], key: 5, text: g.label || `${g.name} · ${g.count}`, ...(gfade < 1 ? { alpha: gfade } : {}) });
  }
  return out;
}

export function planGo(target, { camFrame, camHostKey, sunId = SUN, resolveHost, placement, get } = {}) {
  if (!target || target.kind === 'star') return { type: 'star' };
  const rec = target.o || (target.props || target.position ? target : get && target.id ? get(target.id) : null);
  if (target.kind !== 'group') {
    if (target.atInfinity && target.dir) return { type: 'look', dir: target.dir.slice() };
    const pl = placement && target.id ? placement(target.id) : null;
    if (pl && !pl.galPc && !pl.sysAu && pl.dir) return { type: 'look', dir: pl.dir.slice() };
    const rp = rec?.position;
    if (rec?.kind === 'galaxy') {
      if (rp?.model === 'fixed' && !rp.dist && Number.isFinite(rp.ra) && Number.isFinite(rp.dec)) return { type: 'look', dir: radecToXyz(rp.ra, rp.dec, 1) };
      if (isMilkyWay(rec)) {
        const ax = galacticAxes(rec.props?.ngp_ra?.v ?? 192.85948, rec.props?.ngp_dec?.v ?? 27.12825, rec.props?.l_node?.v ?? 32.93192), c = radecToXyz(rp.ra, rp.dec, toPc(rp.dist));
        return { type: 'fly-point', pc: c.map((v, i) => v + MW_GO_PC * ax.n[i]), lookAtPc: c, normal: ax.n, arrivePc: 0 };
      }
      return { type: 'fly-galaxy', arrivePc: kindSpec('galaxy').arrivePc(rec) };
    }
  }
  const isGroup = target.kind === 'group', raw = isGroup ? (target.host || String(target.id).replace(/^group:/, '')) : target.host, hostId = raw && resolveHost ? resolveHost(raw) || raw : raw;
  return !hostId ? { type: 'fly-galaxy' } : !isGroup && camFrame === 'system' && camHostKey === hostId ? { type: 'fly' } : hostId === sunId ? { type: 'solar-scene' } : { type: 'via-host', hostId };
}

export function billboardItems(visible, cam, { evidence = false, pxPerRad = 1000, project = null, nearPc = Infinity } = {}) {
  if (F.isHosted(cam.frame)) return [];
  const out = [], upc = F.unitsPerPc(cam), nearFade = smoothstep(F.ENTER_PC, 4 * F.ENTER_PC, nearPc), gf = galaxyFade(cam);
  const faded = (it, e) => (e.galaxyFade == null || !it ? it : { ...it, alpha: it.alpha * e.galaxyFade, lineAlpha: it.lineAlpha * e.galaxyFade, markerAlpha: (it.markerAlpha ?? (it.candidate ? 0.5 : 1) * (it.nearFade ?? 1)) * e.galaxyFade, galaxyFade: e.galaxyFade });
  for (const e of visible) {
    if (e.renderer !== 'billboard') continue;
    const bk = billboardKind(e.spec, e.o);
    if (bk === 'nebula' || bk === 'galaxy' || bk === 'milky_way') {
      const it = bk === 'nebula' ? nebulaItem(e, cam, { project, evidence, nearFade, pxPerRad, skyFade: skyFade(cam, e.spec.skyFadePc || SKY_FADE_PC) })
        : bk === 'galaxy' ? galaxyItem(e, cam, { project, evidence, skyFade: skyFade(cam, e.spec.skyFadePc || 1e5) }) : milkyWayItem(e, cam, { project, evidence, galaxyFade: gf });
      if (it) out.push(faded(it, e));
      continue;
    }
    const rel = framePos(e, cam), r50 = toPc(e.o.size?.radius); if (!rel || !(r50 > 0)) continue;
    const dist = Math.hypot(rel[0], rel[1], rel[2]), radiusUnits = r50 * upc, nq = e.o.props?.n_members, n = nq?.v > 0 ? nq.v : null, candidate = e.o.props?.quality?.v === 'candidate';
    const base = (n == null ? GLOW_UNKNOWN : Math.min(Math.max(GLOW_K * n / (r50 * r50), 0), 1)) * (candidate ? 0.5 : 1);
    const fade = dist > 0 ? smoothstep(GLOW_NEAR[0], GLOW_NEAR[1], dist / radiusUnits) : 0, pxRadius = dist > 0 ? Math.atan(radiusUnits / dist) * pxPerRad : Infinity;
    const mode = evidence ? 'outline' : 'glow', hollow = e.spec.markerStyle(e.o) === 'hollow';
    const item = { id: e.id, kind: e.kind, rel, dist, radiusUnits, rgb: clusterRgb(e.o), alpha: base * fade * nearFade, fade, nearFade, lineAlpha: (candidate ? 0.5 : 1) * nearFade, mode, pxRadius, markerOnly: pxRadius < 2, hollow, dashed: hollow && mode === 'outline', candidate, ...(project ? { screen: project(rel) } : {}) };
    out.push(faded(item, e));
  }
  return out;
}

export const markerSize = (px, hollow) => (hollow ? -px : px), isHollowSize = (s) => s < 0;
export function markerPoints(visible, groups, cam, items = [], { groupPx = 8, groupRgb = [1, 0.92, 0.75] } = {}) {
  const out = [], put = (rel, size, a, c) => out.push(rel[0], rel[1], rel[2], size, a, c[0], c[1], c[2]);
  for (const e of visible) {
    if ((e.renderer !== 'marker' && e.renderer !== 'lensing') || isGrouped(groups, e)) continue;
    const rel = framePos(e, cam), pres = presenceOf(e);
    if (rel && pres > 0) { const h = e.spec.markerStyle(e.o) === 'hollow', px = e.spec.markerPx(e.o), c = e.spec.color(e.o); put(rel, markerSize(h ? Math.max(px, HOLLOW_MIN_PX) : px, h), e.greyed ? pres * GREY_ALPHA : pres, e.greyed ? greyRgb(c) : c); }
  }
  if (items.length) {
    const by = new Map(visible.map((e) => [e.id, e]));
    for (const it of items) { const e = by.get(it.id), a = it.markerAlpha ?? (it.candidate ? 0.5 : 1) * it.nearFade; if (e && a > 0) put(it.rel, markerSize(it.hollow ? Math.max(e.spec.markerPx(e.o), HOLLOW_MIN_PX) : e.spec.markerPx(e.o), it.hollow), a, e.spec.color(e.o)); }
  }
  for (const [host, g] of Object.entries(groups)) {
    if (!g.grouped || g.hidden) continue;
    const rel = framePos({ galPc: g.pcPos, host, group: true }, cam), gfa = galaxyFade(cam);
    if (rel && gfa > 0) put(rel, g.hollow ? markerSize(Math.max(groupPx, HOLLOW_MIN_PX), true) : groupPx, gfa, groupRgb);
  }
  return new Float32Array(out);
}

const SMALL_KINDS = ['dwarf_planet', 'asteroid', 'comet'], fmtN = (n) => Number(n).toLocaleString('en-US');
const isSmallGroup = (ks) => ks.length > 0 && ks.every((k) => SMALL_KINDS.includes(k));
const nounOf = (ks, n) => (isSmallGroup(ks) && ks.length > 1 ? (n === 1 ? 'small body' : 'small bodies') : ks.length === 1 && kindSpec(ks[0]) ? kindSpec(ks[0]).noun[n === 1 ? 0 : 1] : ks.length === 1 ? ks[0].replace(/_/g, ' ') + (n === 1 ? '' : 's') : 'objects');
export function countPhrase(ks, counts = {}, kindStatus = {}, direct = {}) {
  const n = ks.reduce((s, k) => s + (counts[k] || 0), 0), trunc = ks.some((k) => kindStatus?.[k]?.truncated); if (!n && !trunc) return '';
  const noun = nounOf(ks, n), dn = ks.reduce((s, k) => s + (direct[k] || 0), 0);
  const text = !trunc ? `${fmtN(n)} ${noun}` : ks.length === 1 && ks[0] === 'exoplanet' ? `${fmtN(n)} ${noun} of the brightest hosts (more in this cone)` : `${fmtN(n)} ${isSmallGroup(ks) ? 'brightest ' : ''}${noun} (more in this cone)`;
  return dn > 0 ? (text.endsWith(')') ? `${text.slice(0, -1)}, ${fmtN(dn)} direction only)` : `${text} (${fmtN(dn)} direction only)`) : text;
}
export function capNotes(kindStatus = {}) {
  const order = kinds().map((s) => s.kind), notes = [], done = new Set();
  for (const ks of [SMALL_KINDS, ...order.filter((k) => !SMALL_KINDS.includes(k)).map((k) => [k])]) {
    const cut = ks.filter((k) => kindStatus[k]?.truncated); if (!cut.length || cut.some((k) => done.has(k))) continue;
    cut.forEach((k) => done.add(k));
    const n = cut.reduce((s, k) => s + (kindStatus[k].count || 0), 0), num = n ? `${fmtN(n)} ` : '', noun = nounOf(cut.length > 1 || isSmallGroup(ks) ? ks : cut, 2);
    notes.push(isSmallGroup(ks) ? `Showing the ${num}brightest ${noun} in the cone; fainter ones are left out.` : cut[0] === 'exoplanet' ? `Showing the ${num}exoplanets of the brightest hosts in the cone; the rest are left out.` : `Showing ${num}${noun} in the cone; more are left out.`);
  }
  return notes;
}
export function hostCountText(store, hostKey, { evidence = false, layers = {} } = {}) {
  const kids = store.childrenOf(hostKey); if (!kids.length) return '';
  const by = new Map(); for (const o of kids) by.set(o.kind, (by.get(o.kind) || 0) + 1);
  const parts = [...by].map(([k, n]) => `${fmtN(n)} ${nounOf([k], n)}`), text = parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  const illus = kids.some((o) => o.evidence === 'illustrative'), off = [...by.keys()].some((k) => { const l = layerOf(k); return l && layers[l] === false; });
  return !illus && !off ? text : `${text} (${[...(illus ? ['positions illustrative'] : []), ...(evidence && illus ? ['hidden in the Evidence view'] : off ? ['layer off'] : [])].join(', ')})`;
}

const TEFF_BPRP = DWARF_TAB.map(([b, t]) => [t, b]).reverse(), qv = (q) => (Number.isFinite(q?.v) ? q.v : null);
export const bpRpFromTeff = (t) => (Number.isFinite(t) ? interp(TEFF_BPRP, t) : 0.82);
export function objectStarParams(o) {
  const p = o?.position, d = p?.dist ? pcExact(p.dist) : null; if (!Number.isFinite(p?.ra) || !Number.isFinite(p?.dec) || !(d > 0)) return null;
  const pr = o.props || {}, mag = qv(pr.gmag) ?? qv(pr.vmag) ?? (Number.isFinite(o.render?.mag) ? o.render.mag : null);
  return { ra: p.ra, dec: p.dec, d, abs: mag === null ? 10 : mag - 5 * Math.log10(d) + 5, bp: bpRpFromTeff(qv(pr.teff)) };
}
export function starValuesFromRecord(o) {
  const pr = o?.props || {}, out = {}, keep = (q, v = q.v) => ({ v, lo: q.lo, hi: q.hi, src: q.src, tier: q.tier, unit: q.unit });
  if (qv(pr.teff) !== null) out.teff_k = keep(pr.teff);
  const r = unitScaled(o?.size?.radius, 'Rsun'); if (r) out.radius_rsun = keep(r);
  if (qv(pr.mass) !== null && (!pr.mass.unit || pr.mass.unit === 'Msun')) out.mass_msun = keep(pr.mass);
  if (qv(pr.age) !== null && (!pr.age.unit || pr.age.unit === 'Gyr')) out.age_gyr = keep(pr.age);
  if (typeof pr.spectral_type?.v === 'string' && pr.spectral_type.v) out.spectral_type = { v: pr.spectral_type.v, src: pr.spectral_type.src, tier: pr.spectral_type.tier };
  const d = o?.position?.dist, pc = d ? pcExact(d) : null;
  if (pc > 0) out.dist_pc = { ...keep(d, pc), lo: Number.isFinite(d.lo) ? pcExact({ v: d.lo, unit: d.unit }) : undefined, hi: Number.isFinite(d.hi) ? pcExact({ v: d.hi, unit: d.unit }) : undefined, unit: 'pc' };
  if (qv(pr.gmag) !== null) out.g_mag = keep(pr.gmag);
  return out;
}
const TIER_STRENGTH = { measured: 0, catalogue: 1, derived: 2, inferred: 2, illustrative: 3 }, MERGED_ROWS = ['teff_k', 'radius_rsun', 'lum_lsun', 'mass_msun', 'age_gyr', 'spectral_type'];
const NOTE_FOR_ROW = { teff_k: /^No effective temperature available/, mass_msun: /^FLAME mass not available/, age_gyr: /^FLAME age not available/ };
const PREFER_ROW = { teff: 'teff_k', radius: 'radius_rsun', mass: 'mass_msun' }, ROW_WORD = { teff_k: 'temperature', radius_rsun: 'radius', lum_lsun: 'luminosity', mass_msun: 'mass', age_gyr: 'age', spectral_type: 'spectral type' };
const strength = (q) => TIER_STRENGTH[q?.tier] ?? 2, hasVal = (q) => !!q && (typeof q.v === 'string' ? q.v !== '' : Number.isFinite(q.v)), wordList = (w) => (w.length < 2 ? w.join('') : `${w.slice(0, -1).join(', ')} and ${w[w.length - 1]}`);
export function mergeStarSystem(system, rec) {
  if (!rec) return system;
  const recVals = starValuesFromRecord(rec), vals = { ...(system?.values || {}) }, pref = preferredFields(rec), forced = new Set([...pref].map((f) => PREFER_ROW[f]).filter(Boolean)), notUsed = {};
  let notes = Array.isArray(system?.notes) ? system.notes.slice() : [];
  for (const row of MERGED_ROWS) {
    const a = vals[row], b = recVals[row]; if (!hasVal(b)) continue;
    if (forced.has(row)) { if (hasVal(a)) notUsed[row] = a; } else if (hasVal(a) && strength(a) <= strength(b)) continue;
    vals[row] = b; if (NOTE_FOR_ROW[row]) notes = notes.filter((n) => !NOTE_FOR_ROW[row].test(n));
  }
  if (!pref.size) return { ...(system || {}), values: vals, notes };
  const gaiaRows = MERGED_ROWS.filter((r) => hasVal(vals[r]) && vals[r] !== recVals[r]), nu = MERGED_ROWS.filter((r) => notUsed[r]);
  if (gaiaRows.length) { const w = wordList(gaiaRows.map((r) => ROW_WORD[r])); notes.push(`${w[0].toUpperCase()}${w.slice(1)}: Gaia single-star model; may be biased for this binary.`); }
  if (nu.length) notes.push(`The Gaia single-star ${wordList(nu.map((r) => ROW_WORD[r]))} ${nu.length > 1 ? 'are' : 'is'} not used: Gaia's GSP-Phot and FLAME model the light as one single star, while the values shown come from the paper's fit of the binary.`);
  return { ...(system || {}), values: vals, notes, notUsed };
}
export function resolveStarAliases(stars, has) {
  const append = [], alias = new Map(), prefer = new Map();
  for (const rec of stars.values()) {
    const ids = [rec.id, ...(Array.isArray(rec.same_as) ? rec.same_as.filter((a) => typeof a === 'string') : [])];
    let key = ids.find(has) || null;
    if (!key && objectStarParams(rec)) { key = rec.id; append.push(rec); } else if (key && preferredStarDistance(rec) && !prefer.has(key)) prefer.set(key, rec);
    if (key) for (const id of ids) if (!alias.has(id)) alias.set(id, key);
  }
  return { append, alias, prefer };
}
export function preferredStarPlacement(rec, row) {
  const pd = preferredStarDistance(rec), xyz = row && (row.xyz || (row.dir && row.d > 0 ? row.dir.map((v) => v * row.d) : null));
  if (!pd || !xyz?.every(Number.isFinite)) return null;
  const gaiaPc = Math.hypot(xyz[0], xyz[1], xyz[2]); if (!(gaiaPc > 0)) return null;
  const k = pd.pc / gaiaPc, g = Number.isFinite(row.abs) ? row.abs + 5 * Math.log10(gaiaPc) - 5 : null;
  return { pos: [xyz[0] * k, xyz[1] * k, xyz[2] * k], d: pd.pc, abs: g === null ? row.abs : g - 5 * Math.log10(pd.pc) + 5, gaiaPc };
}
export const starSignature = (stars) => { let s = ''; for (const r of stars.values()) s += `${r.id}=${Array.isArray(r.same_as) ? r.same_as.join(',') : ''};`; return s; };

export function lensingItems(visible, cam, { evidence = false, pxPerRad = 1000, project = null, items = [] } = {}) {
  const out = [], marks = [], upc = F.unitsPerPc(cam); out.markerOnly = marks;
  let itemById = null, visById = null;
  for (const e of visible) {
    if (e.renderer !== 'lensing') continue;
    const rel = framePos(e, cam), rsKm = toKm(e.o.size?.radius); if (!rel || !(rsKm > 0)) continue;
    const rs = (rsKm / (AU_PER_PC * KM_PER_AU)) * upc, rShadow = SHADOW_PER_RS * rs, dist = Math.hypot(rel[0], rel[1], rel[2]);
    const truePx = dist > 0 ? Math.atan(rShadow / dist) * pxPerRad : Infinity, thetaETruePx = dist > 0 ? Math.sqrt(2 * rs / dist) * pxPerRad : Infinity;
    let px = Math.max(truePx, LENS_MIN_PX), capPx = null;
    if (!evidence && isSupermassive(e.o) && e.o.parent && Number.isFinite(truePx)) {
      if (!itemById) itemById = new Map(items.map((i) => [i.id, i]));
      const parent = itemById.get(e.o.parent);
      if (parent && !parent.inside && Number.isFinite(parent.semiMajorPx)) { capPx = LENS_CAP * parent.semiMajorPx; px = Math.min(px, capPx); }
    }
    if (capPx != null && px < LENS_FLOOR_PX) {
      if (evidence) continue;
      if (!visById) visById = new Map(visible.map((v) => [v.id, v]));
      marks.push({ id: e.id, kind: e.kind, markerOnly: true, mode: 'marker-only', truePx, px: 0, factor: null, enlarged: false, capPx, parentId: e.o.parent, parentName: visById.get(e.o.parent)?.o.name ?? null, rel, dist, rs, thetaETruePx, thetaEPx: null, alpha: presenceOf(e), ...(project ? { screen: project(rel) } : {}) });
      continue;
    }
    const iq = e.o.position?.elements?.i_deg, known = Number.isFinite(iq?.v), enlarged = px > truePx, capped = capPx != null && px === capPx, real = !capped && !enlarged;
    if (evidence && !real) continue;
    const rsDrawn = truePx > 0 && Number.isFinite(truePx) ? rs * (px / truePx) : rs, thetaEPx = dist > 0 ? Math.sqrt(2 * rsDrawn / dist) * pxPerRad : Infinity;
    const outer = capped ? Math.min(LENS_TAPER_OUT * thetaEPx, LENS_TAPER_QUAD * px) : LENS_TAPER_OUT * thetaEPx;
    out.push({ id: e.id, kind: e.kind, rel, dist, rShadow, truePx, px, enlarged, factor: enlarged ? px / truePx : 1, capPx, disc: isAccreting(e.o), incl: known ? iq.v : 60, inclAssumed: !known, alpha: presenceOf(e),
      mode: real ? 'real' : capped ? 'capped' : 'enlarged', rs, rsDrawn, thetaE: dist > 0 ? Math.sqrt(2 * rsDrawn / dist) : 0, thetaEPx, thetaETruePx, thetaC: dist > 0 ? 2 * SHADOW_PER_RS * rsDrawn / dist : 0,
      taper: real ? null : { inPx: capped ? Math.min(LENS_TAPER_IN * thetaEPx, outer / 2) : LENS_TAPER_IN * thetaEPx, outPx: outer }, ...(evidence ? { bendOnly: true } : {}), ...(project ? { screen: project(rel) } : {}) });
  }
  return out;
}
export const lensVisible = (visible, lens, ev = false) => { const only = new Set((lens?.markerOnly || []).map((m) => m.id)); return visible.filter((e) => e.renderer !== 'lensing' || ev || only.has(e.id)); };

export function homeMarkers(cam, { project = null, galaxyFade: gf = 0, store = null } = {}) {
  if (!cam || F.isHosted(cam.frame)) return [];
  const alpha = cam.frame === 'cosmos' ? 1 : 1 - gf; if (!(alpha > 0)) return [];
  const mk = (id, kind, text, pc, rgb) => { const rel = F.relFromCam(cam, pc), screen = project ? project(rel) : null; return project && !screen ? null : { id, sel: { kind, id }, text, rel, screen, alpha, merged: false, rgb }; };
  const sun = mk(SUN_ID, 'sun', HOME_SUN_TEXT, [0, 0, 0], [1, 0.95, 0.8]), pl = store?.placement?.(MW_ID), mw = pl?.galPc ? mk(MW_ID, 'galaxy', HOME_MW_TEXT, pl.galPc, [0.9, 0.92, 1]) : null;
  if (sun && mw && sun.screen && mw.screen && Math.hypot(sun.screen[0] - mw.screen[0], sun.screen[1] - mw.screen[1]) < HOME_MERGE_PX) return [{ ...mw, text: HOME_MERGED_TEXT, merged: true }];
  return [sun, mw].filter(Boolean);
}
export function datasetCounts(store, { skyScope = false } = {}) {
  const out = {};
  for (const r of store.recs) { const ds = r.o.provenance?.dataset; if (ds && (r.o.in_cone === true || (skyScope && (r.spec.galaxyScope === 'sky' || (isSupermassive(r.o) && r.o.parent !== 'gal:milky_way'))))) out[ds] = (out[ds] || 0) + 1; }
  for (const s of store.stars.values()) { const ds = s.provenance?.dataset; if (ds && s.in_cone === true) out[ds] = (out[ds] || 0) + 1; }
  return out;
}
