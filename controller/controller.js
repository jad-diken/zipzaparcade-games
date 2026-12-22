// Universal controller: the only thing a game ever talks to.
// No imports, no DOM. Input sources (keyboard, camera, anything later) call press/release/setAxis;
// games use on/isDown/axis. See docs/CONTRACTS.md section 1.

export const BUTTONS = Object.freeze({
  LEFT: 'LEFT', RIGHT: 'RIGHT', UP: 'UP', DOWN: 'DOWN',
  A: 'A', B: 'B', X: 'X', Y: 'Y', START: 'START',
  // The console's own button, like the home button on a console's controller: the shell uses it to go back
  // to the game list and games never get it (a sealed game is not even sent it).
  HOME: 'HOME',
});

const AXES = ['x', 'y'];
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** @returns {{on:Function, isDown:Function, axis:Function, press:Function, release:Function, setAxis:Function, releaseAll:Function}} */
export function createController() {
  /** button -> Set of sources holding it */
  const holders = new Map(Object.keys(BUTTONS).map((b) => [b, new Set()]));
  /** axis name -> Map of source -> value */
  const axisSources = new Map(AXES.map((a) => [a, new Map()]));
  const lastAxis = { x: 0, y: 0 };
  const listeners = { buttondown: new Set(), buttonup: new Set(), axis: new Set() };

  function emit(type, payload) {
    for (const fn of [...listeners[type]]) {
      try { fn(payload); } catch (err) { console.error(`[controller] ${type} listener failed`, err); }
    }
  }

  function holdersOf(button) {
    const set = holders.get(button);
    if (!set) throw new Error(`Unknown button: ${button}`);
    return set;
  }

  function sourcesOf(name) {
    const map = axisSources.get(name);
    if (!map) throw new Error(`Unknown axis: ${name}`);
    return map;
  }

  function isDown(button) {
    return holdersOf(button).size > 0;
  }

  function axis(name) {
    const map = sourcesOf(name);
    if (map.size > 0) {
      let best = 0;
      for (const v of map.values()) if (Math.abs(v) > Math.abs(best)) best = v;
      return best;
    }
    return name === 'x'
      ? (isDown('RIGHT') ? 1 : 0) - (isDown('LEFT') ? 1 : 0)
      : (isDown('DOWN') ? 1 : 0) - (isDown('UP') ? 1 : 0);
  }

  function checkAxes(t, source) {
    for (const name of AXES) {
      const value = axis(name);
      if (value !== lastAxis[name]) {
        lastAxis[name] = value;
        emit('axis', { name, value, t, source });
      }
    }
  }

  function press(button, source) {
    const set = holdersOf(button);
    if (set.has(source)) return;
    const wasEmpty = set.size === 0;
    set.add(source);
    const t = now();
    if (wasEmpty) emit('buttondown', { button, t, source });
    checkAxes(t, source);
  }

  function release(button, source) {
    const set = holdersOf(button);
    if (!set.delete(source)) return;
    const t = now();
    if (set.size === 0) emit('buttonup', { button, t, source });
    checkAxes(t, source);
  }

  function setAxis(name, value, source) {
    const map = sourcesOf(name);
    if (value === null || value === undefined) {
      if (!map.delete(source)) return;
    } else {
      const v = Math.max(-1, Math.min(1, Number(value) || 0));
      if (map.get(source) === v) return;
      map.set(source, v);
    }
    checkAxes(now(), source);
  }

  function releaseAll(source) {
    for (const button of holders.keys()) release(button, source);
    for (const name of AXES) setAxis(name, null, source);
  }

  function on(type, fn) {
    const set = listeners[type];
    if (!set) throw new Error(`Unknown event: ${type}`);
    set.add(fn);
    return () => set.delete(fn);
  }

  return { on, isDown, axis, press, release, setAxis, releaseAll };
}
