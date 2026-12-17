import test from 'node:test';
import assert from 'node:assert/strict';
import { JOYSTICK_DEADZONE, joystickVector, combineMoveInput, shouldShowJoystick, TouchJoystick } from '../js/blink/scene3d-joystick.js';

const close = (a, b, eps = 1e-9, msg = '') => assert.ok(Math.abs(a - b) <= eps, `${msg} expected ${b}, got ${a}`);

test('joystickVector: zero, deadzone, directions, smooth curve and rim clamping', () => {
  assert.deepEqual(joystickVector(0, 0, 40), { x: 0, y: 0, kx: 0, ky: 0 });
  assert.deepEqual(joystickVector(10, 10, 0), { x: 0, y: 0, kx: 0, ky: 0 });
  assert.deepEqual(joystickVector(NaN, 5, 40), { x: 0, y: 0, kx: 0, ky: 0 });

  // Inside deadzone: knob tracks slightly, movement remains zero
  const dead = joystickVector(0, -40 * (JOYSTICK_DEADZONE * 0.5), 40);
  assert.equal(dead.x, 0);
  assert.equal(dead.y, 0);
  assert.ok(dead.ky < 0);

  // Screen up (dy < 0) maps to forward (+y), screen right (dx > 0) maps to strafe right (+x)
  const fwd = joystickVector(0, -40, 40);
  close(fwd.x, 0); close(fwd.y, 1); close(fwd.kx, 0); close(fwd.ky, -40);
  const back = joystickVector(0, 40, 40);
  close(back.x, 0); close(back.y, -1);
  const right = joystickVector(40, 0, 40);
  close(right.x, 1); close(right.y, 0);

  // Far past the rim clamps knob to maxR and vector length to 1
  const far = joystickVector(300, -400, 50);
  close(Math.hypot(far.kx, far.ky), 50, 1e-9, 'clamped knob radius');
  close(Math.hypot(far.x, far.y), 1, 1e-9, 'clamped output length');
  close(far.x, 0.6, 1e-9);
  close(far.y, 0.8, 1e-9);

  // Half deflection gives gentle sub-linear precision, strictly monotonic toward the rim
  const q1 = joystickVector(0, -15, 40);
  const q2 = joystickVector(0, -25, 40);
  const q3 = joystickVector(0, -35, 40);
  assert.ok(q1.y > 0 && q1.y < q2.y && q2.y < q3.y && q3.y < 1);
  assert.ok(q1.y < 15 / 40, 'gentle near centre for fine positioning');
});

test('combineMoveInput: preserves digital WASD while supporting analog joystick, vertical thrust and boost', () => {
  // Idle
  assert.deepEqual(combineMoveInput(new Set(), null), { fb: 0, lr: 0, ud: 0, boost: 1, scale: 0 });

  // Keyboard-only W + D keeps unit scale and Shift boost
  const kbd = combineMoveInput(new Set(['KeyW', 'KeyD', 'ShiftLeft']));
  assert.deepEqual(kbd, { fb: 1, lr: 1, ud: 0, boost: 10, scale: 1 });

  // Joystick half push scales speed proportionally
  const gentle = combineMoveInput(new Set(), { x: 0, y: 0.3, ud: 0, boost: false });
  close(gentle.fb, 0.3); close(gentle.lr, 0); close(gentle.scale, 0.3); assert.equal(gentle.boost, 1);

  // Joystick vertical thrust + boost toggle
  const climb = combineMoveInput(new Set(), { x: 0, y: 0, ud: 1, boost: true });
  assert.deepEqual(climb, { fb: 0, lr: 0, ud: 1, boost: 10, scale: 1 });

  // Combined keyboard + stick stays clamped to [-1, 1] and scale <= 1
  const both = combineMoveInput(new Set(['KeyW']), { x: 0.5, y: 0.9, ud: -0.5, boost: false });
  assert.equal(both.fb, 1);
  assert.equal(both.lr, 0.5);
  assert.equal(both.ud, -0.5);
  assert.equal(both.scale, 1);
});

test('shouldShowJoystick: shows on phones/tablets/touch, hides on desktop and pointer lock', () => {
  assert.equal(shouldShowJoystick({ coarse: true, noHover: true }), true);
  assert.equal(shouldShowJoystick({ coarse: true, noHover: false }), true);
  assert.equal(shouldShowJoystick({ coarse: false, noHover: true }), true);
  assert.equal(shouldShowJoystick({ coarse: false, noHover: false, touchSeen: false }), false);
  assert.equal(shouldShowJoystick({ coarse: false, noHover: false, touchSeen: true }), true);
  assert.equal(shouldShowJoystick({ coarse: false, noHover: false, force: true }), true);
  assert.equal(shouldShowJoystick({ coarse: true, noHover: true, locked: true, force: true }), false);
});

function makeEl(tag = 'div') {
  const listeners = new Map(), attrs = new Map(), classes = new Set();
  const el = {
    tagName: tag.toUpperCase(),
    children: [],
    style: {},
    hidden: false,
    offsetWidth: 44,
    set className(v) { classes.clear(); for (const c of String(v).split(/\s+/).filter(Boolean)) classes.add(c); },
    get className() { return [...classes].join(' '); },
    classList: {
      toggle(c, on) { if (on === undefined) { if (classes.has(c)) classes.delete(c); else classes.add(c); } else if (on) classes.add(c); else classes.delete(c); },
      remove(c) { classes.delete(c); },
      contains(c) { return classes.has(c); },
    },
    set textContent(v) { if (v === '') el.children.length = 0; el._text = v; },
    get textContent() { return el._text || ''; },
    append(...nodes) { el.children.push(...nodes); },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k) ?? null; },
    setPointerCapture() {},
    getBoundingClientRect() { return { left: 100, top: 200, width: 112, height: 112 }; },
    addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); },
    removeEventListener(type, fn) { const arr = listeners.get(type); if (arr) listeners.set(type, arr.filter((f) => f !== fn)); },
    dispatch(type, evt = {}) {
      const e = { preventDefault() {}, stopPropagation() {}, ...evt };
      for (const fn of [...(listeners.get(type) || [])]) fn(e);
    },
  };
  return el;
}

test('TouchJoystick: drag, release, up/down hold, boost toggle, and hiding resets motion', () => {
  const prevDoc = globalThis.document, prevWin = globalThis.window;
  const win = makeEl('window');
  const doc = makeEl('document');
  doc.hidden = false;
  doc.createElement = (tag) => makeEl(tag);
  globalThis.document = doc;
  globalThis.window = win;

  try {
    const root = makeEl('div');
    let latest = null;
    const joy = new TouchJoystick({ root, onChange: (v) => { latest = v; } });

    // Drag up-right on pad (centre is 156, 256)
    joy.pad.dispatch('pointerdown', { pointerId: 1, pointerType: 'touch', clientX: 156, clientY: 200 });
    assert.ok(latest.y > 0.99 && Math.abs(latest.x) < 1e-9);
    assert.ok(joy.pad.classList.contains('dragging'));

    // Secondary finger on pad is ignored while primary is active
    joy.pad.dispatch('pointerdown', { pointerId: 2, pointerType: 'touch', clientX: 156, clientY: 320 });
    assert.ok(latest.y > 0.99);

    // Move to the right
    joy.pad.dispatch('pointermove', { pointerId: 1, pointerType: 'touch', clientX: 210, clientY: 256 });
    assert.ok(latest.x > 0.99 && Math.abs(latest.y) < 1e-9);

    // Release snaps back to rest
    joy.pad.dispatch('pointerup', { pointerId: 1, pointerType: 'touch' });
    assert.deepEqual(latest, { x: 0, y: 0, ud: 0, boost: false });
    assert.ok(!joy.pad.classList.contains('dragging'));

    // Up / down hold buttons
    joy.upBtn.dispatch('pointerdown', { pointerId: 3, pointerType: 'touch' });
    assert.equal(latest.ud, 1);
    joy.upBtn.dispatch('pointerup', { pointerId: 3, pointerType: 'touch' });
    assert.equal(latest.ud, 0);

    joy.downBtn.dispatch('pointerdown', { pointerId: 4, pointerType: 'touch' });
    assert.equal(latest.ud, -1);

    // Toggle 10x boost
    joy.boostBtn.dispatch('click');
    assert.equal(latest.boost, true);
    assert.equal(joy.boostBtn.getAttribute('aria-pressed'), 'true');

    // Hiding resets active stick & vertical motion
    joy.setVisible(false);
    assert.equal(root.hidden, true);
    assert.equal(latest.ud, 0);
    assert.equal(latest.x, 0);
    assert.equal(latest.y, 0);

    joy.dispose();
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});
