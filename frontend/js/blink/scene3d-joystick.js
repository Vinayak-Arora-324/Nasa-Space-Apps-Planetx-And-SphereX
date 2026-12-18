// Virtual touch joystick & companion flight controls for phones and tablets in scene3d.html.
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export const JOYSTICK_DEADZONE = 0.08;

/**
 * Map a pointer offset (dx, dy) from the joystick pad centre to clamped knob coordinates (kx, ky)
 * and analog flight axes (x = right/left strafe, y = forward/back) in [-1, 1] with deadzone and smooth curve.
 */
export function joystickVector(dx, dy, maxR, deadzone = JOYSTICK_DEADZONE) {
  if (!(maxR > 0) || !Number.isFinite(dx) || !Number.isFinite(dy)) return { x: 0, y: 0, kx: 0, ky: 0 };
  const dist = Math.hypot(dx, dy);
  if (!(dist > 0)) return { x: 0, y: 0, kx: 0, ky: 0 };
  const clamped = Math.min(dist, maxR), ux = dx / dist, uy = dy / dist;
  const kx = ux * clamped, ky = uy * clamped, norm = clamped / maxR;
  if (norm <= deadzone) return { x: 0, y: 0, kx, ky };
  const u = (norm - deadzone) / (1 - deadzone);
  // Blended linear/quadratic curve: fine slow control near centre, full cruise speed at the rim.
  const mag = u * (0.4 + 0.6 * u);
  return { x: ux * mag, y: -uy * mag, kx, ky };
}

/**
 * Combine keyboard keys and optional analog joystick state into movement axes, boost multiplier, and speed scale (0..1).
 * Keyboard-only inputs keep scale = 1 (identical to digital WASD); analog stick alone scales smoothly from 0 to 1.
 */
export function combineMoveInput(keys, joy = null) {
  const k = keys || new Set();
  const kFb = +(k.has('KeyW') || k.has('ArrowUp')) - +(k.has('KeyS') || k.has('ArrowDown'));
  const kLr = +(k.has('KeyD') || k.has('ArrowRight')) - +(k.has('KeyA') || k.has('ArrowLeft'));
  const kUd = +(k.has('KeyR') || k.has('Space')) - +k.has('KeyF');
  const jx = joy && Number.isFinite(joy.x) ? clamp(joy.x, -1, 1) : 0;
  const jy = joy && Number.isFinite(joy.y) ? clamp(joy.y, -1, 1) : 0;
  const jud = joy && Number.isFinite(joy.ud) ? clamp(joy.ud, -1, 1) : 0;
  const fb = clamp(kFb + jy, -1, 1), lr = clamp(kLr + jx, -1, 1), ud = clamp(kUd + jud, -1, 1);
  const boost = k.has('ShiftLeft') || k.has('ShiftRight') || !!joy?.boost ? 10 : 1;
  const scale = Math.min(1, Math.hypot(fb, lr, ud));
  return { fb, lr, ud, boost, scale };
}

/** Decide whether the touch flight joystick should be shown. */
export function shouldShowJoystick({ coarse = false, noHover = false, touchSeen = false, locked = false, force = false } = {}) {
  if (locked) return false;
  if (force) return true;
  return !!(coarse || noHover || touchSeen);
}

/**
 * On-screen touch joystick + vertical thrust (up/down) + 10x boost toggle.
 * Captures its own pointer IDs so left-thumb flying works simultaneously with right-thumb sky look.
 */
export class TouchJoystick {
  constructor({ root, onChange = () => {} }) {
    this.root = root;
    this.onChange = onChange;
    this.state = { x: 0, y: 0, ud: 0, boost: false };
    this._stickId = null;
    this._udIds = new Map();
    this._ev = [];
    this._build();
    this._bind();
  }

  _build() {
    this.root.textContent = '';
    this.root.setAttribute('role', 'region');
    this.root.setAttribute('aria-label', 'Touch flight controls');

    const pad = document.createElement('div');
    pad.className = 'joy-pad';
    pad.setAttribute('role', 'application');
    pad.setAttribute('aria-label', 'Flight joystick: drag to fly forward, back, or sideways');

    const ticks = document.createElement('span');
    ticks.className = 'joy-ticks';
    ticks.setAttribute('aria-hidden', 'true');

    const knob = document.createElement('span');
    knob.className = 'joy-knob';
    knob.setAttribute('aria-hidden', 'true');

    pad.append(ticks, knob);

    const rail = document.createElement('div');
    rail.className = 'joy-rail';

    const mkBtn = (cls, text, label) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `joy-btn ${cls}`;
      b.textContent = text;
      b.setAttribute('aria-label', label);
      return b;
    };

    const up = mkBtn('joy-up', '▲', 'Move up');
    const down = mkBtn('joy-down', '▼', 'Move down');
    const boost = mkBtn('joy-boost mono', '10×', 'Toggle 10× boost speed');
    boost.setAttribute('aria-pressed', 'false');

    rail.append(up, down, boost);
    this.root.append(pad, rail);

    this.pad = pad;
    this.knob = knob;
    this.upBtn = up;
    this.downBtn = down;
    this.boostBtn = boost;
  }

  _on(target, type, fn, opts) {
    target.addEventListener(type, fn, opts);
    this._ev.push([target, type, fn, opts]);
  }

  _emit() {
    this.onChange({ ...this.state });
  }

  _setKnob(kx, ky, dragging) {
    this.knob.style.transform = `translate3d(${kx.toFixed(1)}px, ${ky.toFixed(1)}px, 0)`;
    this.pad.classList.toggle('dragging', dragging);
  }

  _updateStick(e) {
    const r = this.pad.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const knobR = (this.knob.offsetWidth || r.width * 0.4) / 2;
    const maxR = Math.max(12, Math.min(r.width, r.height) / 2 - knobR - 3);
    const v = joystickVector(e.clientX - cx, e.clientY - cy, maxR);
    this.state.x = v.x;
    this.state.y = v.y;
    this._setKnob(v.kx, v.ky, true);
    this._emit();
  }

  _releaseStick() {
    if (this._stickId === null && this.state.x === 0 && this.state.y === 0) return;
    this._stickId = null;
    this.state.x = 0;
    this.state.y = 0;
    this._setKnob(0, 0, false);
    this._emit();
  }

  _syncUd() {
    let ud = 0;
    for (const dir of this._udIds.values()) ud += dir;
    ud = clamp(ud, -1, 1);
    this.upBtn.classList.toggle('active', ud > 0);
    this.downBtn.classList.toggle('active', ud < 0);
    if (ud !== this.state.ud) {
      this.state.ud = ud;
      this._emit();
    }
  }

  _bind() {
    this._on(this.pad, 'pointerdown', (e) => {
      if (this._stickId !== null) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      this._stickId = e.pointerId;
      try { this.pad.setPointerCapture(e.pointerId); } catch {}
      this._updateStick(e);
    });

    this._on(this.pad, 'pointermove', (e) => {
      if (e.pointerId !== this._stickId) return;
      e.preventDefault();
      this._updateStick(e);
    });

    const endStick = (e) => {
      if (e.pointerId !== this._stickId) return;
      this._releaseStick();
    };
    this._on(this.pad, 'pointerup', endStick);
    this._on(this.pad, 'pointercancel', endStick);
    this._on(this.pad, 'lostpointercapture', endStick);

    const bindHold = (btn, dir) => {
      this._on(btn, 'pointerdown', (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        this._udIds.set(e.pointerId, dir);
        try { btn.setPointerCapture(e.pointerId); } catch {}
        this._syncUd();
      });
      const endHold = (e) => {
        if (!this._udIds.has(e.pointerId)) return;
        this._udIds.delete(e.pointerId);
        this._syncUd();
      };
      this._on(btn, 'pointerup', endHold);
      this._on(btn, 'pointercancel', endHold);
      this._on(btn, 'lostpointercapture', endHold);
    };
    bindHold(this.upBtn, 1);
    bindHold(this.downBtn, -1);

    this._on(this.boostBtn, 'click', (e) => {
      e.stopPropagation();
      this.state.boost = !this.state.boost;
      this.boostBtn.setAttribute('aria-pressed', String(this.state.boost));
      this._emit();
    });

    this._on(this.root, 'contextmenu', (e) => e.preventDefault());
    this._on(window, 'blur', () => this.resetMotion());
    this._on(document, 'visibilitychange', () => { if (document.hidden) this.resetMotion(); });
  }

  /** Clear active stick and vertical-hold motion (e.g. on blur, hide, or scene reset). */
  resetMotion() {
    this._udIds.clear();
    this.upBtn.classList.remove('active');
    this.downBtn.classList.remove('active');
    this._stickId = null;
    this.state.x = 0;
    this.state.y = 0;
    this.state.ud = 0;
    this._setKnob(0, 0, false);
    this._emit();
  }

  setVisible(on) {
    const show = !!on;
    this.root.hidden = !show;
    if (!show) this.resetMotion();
  }

  dispose() {
    this.resetMotion();
    for (const [t, ev, fn, opts] of this._ev) t.removeEventListener(ev, fn, opts);
    this._ev = [];
  }
}
