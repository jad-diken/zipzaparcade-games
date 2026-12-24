// Dust Road: the game layer (docs/CONTRACTS.md section 4 and ruling 15.4). Stage one of a fighting game:
// a walk along a three-lane road seen from the side, then a boss. The game never sees a camera or a keyboard; its only input
// is the universal controller it is given.
// Buttons read: LEFT and RIGHT (held = the far or the near lane), X or B (a punch, either hand), START.
//
//   sim.js     rules and state machine (pure, steppable)     view.js    2D canvas picture and HUD
//   audio.js   synthesized sound                              assets.js  images by id, all optional
import { BUTTONS } from '../../controller/controller.js';
import { createSim, STATES } from './sim.js';
import { createView } from './view.js';
import { createAudio } from './audio.js';
import { createAssets } from './assets.js';

export const meta = {
  id: 'dustroad',
  title: 'Dust Road',
  players: 1,
  buttons: ['LEFT', 'RIGHT', 'X', 'B', 'START'],
  // homeGesture off: fists held up in front of the chest are this game's stance, and the console would read
  // them as "hands together = back to the menu". The squat-hold still leaves the game.
  motion: { detectors: ['sideStep', 'punch', 'handsUp'], settings: { homeGesture: false } },
  how: [
    { button: 'LEFT', text: 'STEP LEFT to go up a lane, STEP RIGHT to go down' },
    { button: 'X', text: 'PUNCH the bandit in your lane' },
    { button: 'START', text: 'BOTH HANDS UP to start and to pause' },
  ],
};

const BEST_KEY = 'dustroad.best';
const MAX_FRAME_S = 0.1;          // a stalled tab resumes with at most this much simulated time
const SUB_STEP_S = 1 / 60;
const PUBLIC_EVENTS = ['state', 'phase', 'score', 'hit', 'gameover'];

const storage = {
  get() {
    try { return Number(globalThis.localStorage.getItem(BEST_KEY)) || 0; } catch { return 0; }
  },
  set(n) {
    try { globalThis.localStorage.setItem(BEST_KEY, String(n)); } catch { /* private mode, quota */ }
  },
};

/**
 * @param {Object} cfg
 * @param {HTMLElement} cfg.container   the game appends one canvas and one HUD element, fills it, follows its size
 * @param {{on:Function, isDown:Function}} cfg.controller   read side only (player 1)
 * @param {Array} [cfg.controllers]     the list; this game uses only the first
 * @param {{baseUrl:string, manifest:object|null}} [cfg.assets]   manifest null = all placeholders
 * @param {{seed?:number, reactionScale?:number, inputDelayMs?:number, muted?:boolean, debug?:boolean,
 *          labels?:Record<string,string>}} [cfg.options]   labels: see DEFAULT_LABELS in view.js
 * @returns {{start:()=>void, stop:()=>void, pause:()=>void, resume:()=>void, unlockAudio:()=>void,
 *            on:(type:string, fn:Function)=>(()=>void), state:string}}
 *
 * Events: state {state, prev, t, pausedBy, phase} with state one of title | playing | paused | gameover (what
 * is happening inside play is `phase`: intro | trail | bossIntro | boss | clear) | phase {phase, prev, t, stage} |
 * score {score, lives, combo, multiplier, kos, stage, phase, bossHp} (on change) | hit {lives, obstacle, col, t}
 * with obstacle bandit | rock | boss | gameover {score, best, isBest, durationMs, won, kos, lives, stage}.
 */
export function createGame(cfg) {
  if (!cfg || !cfg.container) throw new Error('createGame needs { container, controller }');
  const container = cfg.container;
  const controller = cfg.controller || (Array.isArray(cfg.controllers) ? cfg.controllers[0] : null);
  if (!controller) throw new Error('createGame needs { container, controller }');
  const assetCfg = cfg.assets || { baseUrl: '', manifest: null };
  const options = cfg.options || {};

  const listeners = new Map();
  for (const type of PUBLIC_EVENTS) listeners.set(type, new Set());
  /** Unknown event types are accepted and simply never fire, so one shell can listen to every game the same way. */
  function on(type, fn) {
    let set = listeners.get(type);
    if (!set) listeners.set(type, (set = new Set()));
    set.add(fn);
    return () => set.delete(fn);
  }
  function emit(type, payload) {
    for (const fn of [...listeners.get(type)]) {
      try { fn(payload); } catch (err) { console.error(`[dustroad] ${type} listener failed`, err); }
    }
  }

  /** Everything that exists only between start() and stop(). */
  let live = null;
  let lastState = STATES.TITLE;
  let manualStepping = false;
  const frameMs = new Float32Array(120);
  let frameCount = 0;

  function start() {
    if (live) return;
    const restore = { position: null };
    if (globalThis.getComputedStyle && getComputedStyle(container).position === 'static') {
      restore.position = container.style.position;
      container.style.position = 'relative';
    }

    const assets = createAssets(assetCfg);
    const audio = createAudio({ muted: !!options.muted });
    const sim = createSim({
      controller,
      options: { seed: options.seed },
      storage,
    });
    const view = createView({ container, sim, assets, labels: options.labels });

    const unsubscribe = [];
    for (const type of PUBLIC_EVENTS) {
      unsubscribe.push(sim.on(type, (payload) => {
        if (type === 'state') lastState = payload.state;
        emit(type, payload);
      }));
    }
    unsubscribe.push(sim.on('fx', (name, data) => {
      audio.play(name, data);
      view.fx(name, data);
    }));
    // Browsers only let sound start inside a real input event; with a keyboard the first button is one.
    unsubscribe.push(controller.on('buttondown', () => audio.unlock()));

    function resize() {
      view.resize(container.clientWidth || 1, container.clientHeight || 1);
    }
    let observer = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(resize);
      observer.observe(container);
    } else {
      globalThis.addEventListener('resize', resize);
    }
    resize();

    live = { sim, view, audio, assets, unsubscribe, observer, resize, restore, raf: 0, last: 0 };
    lastState = sim.state;
    emit('state', { state: sim.state, prev: null, t: performance.now(), pausedBy: null, phase: null });
    assets.load();
    frameCount = 0;
    live.raf = requestAnimationFrame(frame);
  }

  function simulate(seconds) {
    const sim = live.sim;
    let left = seconds;
    while (left > 1e-7) {
      const h = left > SUB_STEP_S ? SUB_STEP_S : left;
      sim.step(h);
      left -= h;
    }
  }

  function draw(seconds) {
    live.view.draw(seconds);
  }

  function frame(now) {
    if (!live) return;
    live.raf = requestAnimationFrame(frame);
    let dt = live.last ? (now - live.last) / 1000 : 0;
    live.last = now;
    if (dt > 0) { frameMs[frameCount % frameMs.length] = dt * 1000; frameCount += 1; }
    if (dt > MAX_FRAME_S) dt = MAX_FRAME_S;
    if (dt < 0) dt = 0;
    if (!manualStepping) simulate(dt * live.sim.timeScale);
    draw(dt);
  }

  function stop() {
    if (!live) return;
    const { sim, view, audio, assets, unsubscribe, observer, resize, restore, raf } = live;
    live = null;
    lastState = STATES.TITLE;
    cancelAnimationFrame(raf);
    for (const off of unsubscribe) off();
    if (observer) observer.disconnect(); else globalThis.removeEventListener('resize', resize);
    sim.destroy();
    audio.close();
    view.dispose();
    assets.dispose();
    if (restore.position !== null) container.style.position = restore.position;
  }

  const game = {
    start,
    stop,
    pause() { if (live) live.sim.pause(); },
    resume() { if (live) { live.last = 0; live.sim.resume(); } },
    unlockAudio() { if (live) live.audio.unlock(); },
    on,
    get state() { return live ? live.sim.state : lastState; },
  };

  if (options.debug) {
    /** Test hook (ruling 15.4): step(dtSeconds) advances the rules by a fixed amount and draws one frame. */
    game.debug = {
      BUTTONS,
      /** true = the render loop stops advancing the rules; only step() does. */
      get manual() { return manualStepping; },
      set manual(v) { manualStepping = !!v; },
      step(dtSeconds) {
        if (!live) return null;
        const seconds = Math.max(0, Number(dtSeconds) || 0);
        simulate(seconds);
        draw(Math.min(seconds, MAX_FRAME_S));
        return game.debug.snapshot();
      },
      snapshot() {
        if (!live) return { running: false, state: lastState };
        const snap = live.sim.snapshot();
        snap.running = true;
        snap.manual = manualStepping;
        snap.audio = live.audio.state;
        snap.assets = live.assets.status();
        snap.render = live.view.info();
        snap.fps = game.debug.fps();
        return snap;
      },
      /** Frame timing over the last 120 drawn frames. */
      fps() {
        const n = Math.min(frameCount, frameMs.length);
        if (!n) return { frames: 0, mean: 0, worstMs: 0 };
        let sum = 0;
        let worst = 0;
        for (let i = 0; i < n; i++) { sum += frameMs[i]; if (frameMs[i] > worst) worst = frameMs[i]; }
        return { frames: frameCount, mean: Math.round((1000 * n / sum) * 10) / 10, worstMs: Math.round(worst * 10) / 10 };
      },
    };
  }

  return game;
}
