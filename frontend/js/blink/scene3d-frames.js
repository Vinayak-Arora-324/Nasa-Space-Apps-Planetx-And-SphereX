// Reference frames (system AU, galaxy pc, cosmos Mpc) with hysteresis switching. Pure, DOM-free.
export const AU_PER_PC = 206264.80624709636;

export const LEVELS = [
  { name: 'system', unit: 'AU', perPc: AU_PER_PC, enterPc: 0.02, leavePc: 0.03, hosted: true,
    range: { min: 1e-6, max: 1e3, speed: 0.2 }, autoPc: { min: 1e-12, max: 100 }, fov: 60, near: 1e-9, far: 1e12 },
  { name: 'galaxy', unit: 'pc', perPc: 1, enterPc: 0, leavePc: 0, hosted: false,
    range: { min: 0.01, max: 1e8, speed: 2 }, autoPc: { min: 1e-12, max: 1e8 }, fov: null, near: 1e-9, far: 1e9 },
  { name: 'cosmos', unit: 'Mpc', perPc: 1e-6, enterPc: 6e4, leavePc: 4e4, hosted: false,
    range: { min: 1e-6, max: 100, speed: 0.01 }, autoPc: { min: 1e-12, max: 1e8 }, fov: null, near: 1e-9, far: 1e5 },
];

export const toSystemPos = (pc, h) => [(pc[0] - h[0]) * AU_PER_PC, (pc[1] - h[1]) * AU_PER_PC, (pc[2] - h[2]) * AU_PER_PC];
export const toGalaxyPos = (au, h) => [au[0] / AU_PER_PC + h[0], au[1] / AU_PER_PC + h[1], au[2] / AU_PER_PC + h[2]];

export function makeCam({ pos = [0, 0, 0], yaw = 0, pitch = 0, speed = 2, frame = 'galaxy', host = null, disarm = null } = {}) {
  return { frame, host, pos: pos.slice(), vel: [0, 0, 0], yaw, pitch, speed, disarm };
}

export function makeFrames(levels) {
  const idx = new Map(levels.map((l, i) => [l.name, i]));
  const at = (n) => { const i = idx.get(n); if (i === undefined) throw new Error(`unknown frame level: ${n}`); return i; };
  const level = (n) => levels[at(n)], lv = (cam) => levels[at(cam.frame)];
  const unitsPerPc = (cam) => lv(cam).perPc;
  const isHosted = (n) => level(n).hosted;

  const toPc = (cam, pos) => {
    const L = lv(cam), k = L.perPc, h = L.hosted ? cam.host.pc : null;
    return h ? [pos[0] / k + h[0], pos[1] / k + h[1], pos[2] / k + h[2]] : [pos[0] / k, pos[1] / k, pos[2] / k];
  };
  const worldPc = (cam) => toPc(cam, cam.pos);
  const toFrame = (pc, name, host = null) => {
    const L = level(name), k = L.perPc, h = L.hosted ? host.pc : null;
    return h ? [(pc[0] - h[0]) * k, (pc[1] - h[1]) * k, (pc[2] - h[2]) * k] : [pc[0] * k, pc[1] * k, pc[2] * k];
  };
  const relFromCam = (cam, bodyPc) => {
    const L = lv(cam), k = L.perPc, h = L.hosted ? cam.host.pc : [0, 0, 0];
    return [(bodyPc[0] - h[0]) * k - cam.pos[0], (bodyPc[1] - h[1]) * k - cam.pos[1], (bodyPc[2] - h[2]) * k - cam.pos[2]];
  };
  const hostDistPc = (cam) => (lv(cam).hosted ? Math.hypot(cam.pos[0], cam.pos[1], cam.pos[2]) / lv(cam).perPc : Infinity);

  function enterLevel(cam, name, host = null) {
    const to = level(name), from = lv(cam), pc = worldPc(cam);
    cam.vel = cam.vel.map((v) => (v * to.perPc) / from.perPc);
    cam.pos = toFrame(pc, name, host); cam.frame = name; cam.host = to.hosted ? host : null;
    if (to.hosted) cam.disarm = null;
  }
  function leaveLevel(cam) {
    const i = at(cam.frame);
    if (!levels[i].hosted) return;
    const key = cam.host.key;
    enterLevel(cam, levels[i + 1].name);
    cam.disarm = key;
  }
  function stepFrame(cam, cands) {
    const i = at(cam.frame), L = levels[i];
    if (L.hosted) { if (hostDistPc(cam) > L.leavePc) { leaveLevel(cam); return 'leave'; } return null; }
    const sunPc = () => Math.hypot(...worldPc(cam));
    const outer = levels[i + 1], inner = levels[i - 1];
    if (outer && !outer.hosted && sunPc() > outer.enterPc) { enterLevel(cam, outer.name); return 'leave'; }
    if (inner && !inner.hosted && sunPc() < L.leavePc) { enterLevel(cam, inner.name); return 'enter'; }
    if (!inner || !inner.hosted) return null;
    if (cam.disarm) {
      const d = cands.find((c) => c.key === cam.disarm);
      if (!d || d.distPc > inner.leavePc) cam.disarm = null;
    }
    let best = null;
    for (const c of cands) if (c.distPc < inner.enterPc && c.key !== cam.disarm && (!best || c.distPc < best.distPc)) best = c;
    if (!best) return null;
    enterLevel(cam, inner.name, { idx: best.idx, key: best.key, name: best.name, pc: best.pc });
    return 'enter';
  }
  return { levels, level, isHosted, unitsPerPc, worldPc, toPc, toFrame, relFromCam, hostDistPc, enterLevel, leaveLevel, stepFrame, rangeOf: (n) => level(n).range };
}

const DEFAULT = makeFrames(LEVELS);
export const ENTER_PC = LEVELS[0].enterPc, LEAVE_PC = LEVELS[0].leavePc;
export const { unitsPerPc, worldPc, relFromCam, hostDistPc, stepFrame } = DEFAULT;
export const enterSystem = (cam, host) => DEFAULT.enterLevel(cam, 'system', host);
export const leaveSystem = (cam) => DEFAULT.leaveLevel(cam);
export const isHosted = (name) => DEFAULT.isHosted(name);
export const levelOf = (name) => DEFAULT.level(name);
export const rangeOf = (name) => DEFAULT.rangeOf(name);
