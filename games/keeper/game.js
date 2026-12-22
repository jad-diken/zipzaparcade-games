// Penalty Keeper: the game layer (docs/CONTRACTS.md section 4 and ruling 15.4).
// The game never sees a camera or a keyboard. Its only input is the universal controller it is given:
// on('buttondown' | 'buttonup') and isDown. Whatever feeds that controller plays the game.
// Buttons read: LEFT and RIGHT (held = the keeper's column), UP (press = jump), DOWN (held = squat), START.
//
//   sim.js     rules and state machine (pure, steppable)     view.js    2D canvas picture and HUD
//   audio.js   synthesized sound                              assets.js  images by id, all optional
import { BUTTONS } from '../../controller/controller.js';
import { createSim, STATES, PHASES, RULES } from './sim.js';
import { createView } from './view.js';
import { createAudio } from './audio.js';
import { createAssets } from './assets.js';

export const meta = {
  id: 'keeper',
  title: 'Penalty Keeper',
  players: 1,
  buttons: ['LEFT', 'RIGHT', 'UP', 'DOWN', 'START'],
  motion: { detectors: ['sideStep', 'jump', 'squat', 'handsUp'], settings: {} },
  how: [
    { button: 'LEFT', text: 'STEP LEFT to cover the left of the goal' },
    { button: 'RIGHT', text: 'STEP RIGHT to cover the right' },
    { button: 'UP', text: 'JUMP for high shots' },
    { button: 'DOWN', text: 'SQUAT for low shots' },
    { button: 'START', text: 'BOTH HANDS UP to start and to pause' },
  ],
};

const BEST_KEY = 'keeper.best';
const MAX_FRAME_S = 0.1;          // a stalled tab resumes with at most this much simulated time
const SUB_STEP_S = 1 / 60;
const PUBLIC_EVENTS = ['state', 'phase', 'score', 'save', 'goal', 'hit', 'gameover'];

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
 * Events: state {state, prev, t, pausedBy, phase} with state one of title | ready | playing | paused |
 * gameover (the penalty itself is `phase`: intro | runup | flight | result) | phase {phase, prev, t, round, shot} |
 * score {score, saves, goals, lives, streak, multiplier, round} (on change) |
 * save {col, row, points, corner, streak, multiplier, score, t} | goal {col, row, goals, lives, t} |
 * hit {lives, obstacle:'goal', col, row, t} (the same moment as goal, in the first game's shape) |
 * gameover {score, best, isBest, durationMs, saves, goals, round, faced}.
 * col 0 | 1 | 2 = screen left, middle, right; row 0 | 1 | 2 = high, middle, low.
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
      try { fn(payload); } catch (err) { console.error(`[keeper] ${type} listener failed`, err); }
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
      options: { seed: options.seed, reactionScale: options.reactionScale, inputDelayMs: options.inputDelayMs },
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

  /** How loud the crowd is right now, 0..1: a murmur that rises through the run-up. */
  function crowdLevel(sim) {
    if (sim.state === STATES.PAUSED) return 0;
    if (sim.state !== STATES.PLAYING) return 0.07;
    if (sim.phase === PHASES.RUNUP) return 0.14 + 0.5 * Math.min(1, sim.phaseTime / RULES.runupS) ** 2;
    if (sim.phase === PHASES.FLIGHT) return 0.62;
    if (sim.phase === PHASES.RESULT) return (sim.result && sim.result.kind === 'save' ? 0.6 : 0.2) * (1 - 0.6 * sim.phaseTime / RULES.resultS);
    return 0.12;
  }

  function draw(seconds) {
    const { sim, view, audio } = live;
    view.draw(seconds);
    audio.crowd(crowdLevel(sim));
  }

  function frame(now) {
    if (!live) return;
    live.raf = requestAnimationFrame(frame);
    let dt = live.last ? (now - live.last) / 1000 : 0;
    live.last = now;
    if (dt > 0) { frameMs[frameCount % frameMs.length] = dt * 1000; frameCount += 1; }
    if (dt > MAX_FRAME_S) dt = MAX_FRAME_S;
    if (dt < 0) dt = 0;
    // sim.timeScale drops below 1 for the last moment of a save: slow motion costs the player nothing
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
