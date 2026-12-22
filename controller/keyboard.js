// Keyboard input source for the universal controller. See docs/CONTRACTS.md section 1 and ruling 15.3.
import { BUTTONS } from './controller.js';

const SOURCE = 'keyboard';
const { LEFT, RIGHT, UP, DOWN, A, B, X, Y, START } = BUTTONS;

/**
 * Key sets, by `event.code` (the physical key, so they work on any layout).
 *   all: one player with the whole keyboard. Arrows or W A S D, Enter or Space = START, and the four action
 *        buttons on J = X (left punch), L = B (right punch), I = Y (guard), K = A (a running step).
 *   p1:  the left half, for two people at one keyboard. W A S D, F = A, Q = X, E = B, R = Y, Space = START.
 *   p2:  the right half. Arrows, Slash = A, Comma = X, Period = B, M = Y, Enter = START.
 * p1 and p2 share no key, so two sources on two controllers never see each other's keys.
 */
export const KEYSETS = Object.freeze({
  all: Object.freeze({
    ArrowLeft: LEFT, KeyA: LEFT,
    ArrowRight: RIGHT, KeyD: RIGHT,
    ArrowUp: UP, KeyW: UP,
    ArrowDown: DOWN, KeyS: DOWN,
    Enter: START, Space: START,
    KeyJ: X, KeyL: B, KeyI: Y, KeyK: A,
  }),
  p1: Object.freeze({
    KeyA: LEFT, KeyD: RIGHT, KeyW: UP, KeyS: DOWN,
    KeyF: A, KeyQ: X, KeyE: B, KeyR: Y, Space: START,
  }),
  p2: Object.freeze({
    ArrowLeft: LEFT, ArrowRight: RIGHT, ArrowUp: UP, ArrowDown: DOWN,
    Slash: A, Comma: X, Period: B, KeyM: Y, Enter: START,
  }),
});

/**
 * @param {{press:Function, release:Function, releaseAll:Function}} controller
 * @param {EventTarget} [target]
 * @param {{keys?: 'all'|'p1'|'p2'}} [options]   which key set this source listens to (default 'all')
 * @returns {() => void} detach
 */
export function attachKeyboard(controller, target = window, { keys = 'all' } = {}) {
  const keymap = KEYSETS[keys];
  if (!keymap) throw new Error(`Unknown key set: ${keys} (known: ${Object.keys(KEYSETS).join(', ')})`);
  /** button -> Set of key codes currently down */
  const keysDown = new Map();

  function onKeyDown(event) {
    const button = keymap[event.code];
    if (!button) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    event.preventDefault();
    if (event.repeat) return;
    let held = keysDown.get(button);
    if (!held) keysDown.set(button, (held = new Set()));
    held.add(event.code);
    controller.press(button, SOURCE);
  }

  function onKeyUp(event) {
    const button = keymap[event.code];
    if (!button) return;
    event.preventDefault();
    const held = keysDown.get(button);
    if (!held) return;
    held.delete(event.code);
    if (held.size === 0) controller.release(button, SOURCE);
  }

  function onBlur() {
    keysDown.clear();
    controller.releaseAll(SOURCE);
  }

  target.addEventListener('keydown', onKeyDown);
  target.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);

  return function detach() {
    target.removeEventListener('keydown', onKeyDown);
    target.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', onBlur);
    onBlur();
  };
}
