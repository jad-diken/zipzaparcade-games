// Hurdle Duel: the console's first two-player game (docs/CONTRACTS.md ruling 15.4).
// Two people side by side, each with their own universal controller. The game never sees a camera or
// a keyboard: its only input is `controllers` (on 'buttondown'). Whatever feeds them plays the game.
// Buttons read, per player: A (one footfall; cadence is speed), UP (jump), START (start, pause, resume).
//
//   sim.js     rules and state machine (pure, steppable)     view.js    2D canvas, 1920 x 1080 logical
//   audio.js   synthesized cues and the crowd                assets.js  images by id, placeholders in view.js
import { BUTTONS } from '../../controller/controller.js';
import { createSim, STATES, RULES } from './sim.js';
import { createView } from './view.js';
import { createAudio } from './audio.js';
import { createAssets } from './assets.js';

export const meta = {
  id: 'hurdles',
  title: 'Hurdle Duel',
  players: 2,
  buttons: ['A', 'UP', 'START'],
  motion: { detectors: ['run', 'jump', 'handsUp'], settings: { runJumpExtra: 0.05 } },
  how: [
    { button: 'A', text: 'RUN ON THE SPOT: faster steps, faster runner' },
    { button: 'UP', text: 'JUMP when a hurdle is close' },
    { button: 'START', text: 'START begins the race and pauses it' },
  ],
};

const BEST_KEY = 'hurdles.best';      // { "110": ms, "150": ms, "200": ms }
const MAX_FRAME_S = 0.1;              // a stalled tab resumes with at most this much simulated time
const SUB_STEP_S = 1 / 120;
const PUBLIC_EVENTS = ['state', 'score', 'hit', 'gameover'];

const storage = {
  get() {
    try { return JSON.parse(globalThis.localStorage.getItem(BEST_KEY)) || {}; } catch { return {}; }
  },
  set(bests) {
    try { globalThis.localStorage.setItem(BEST_KEY, JSON.stringify(bests)); } catch { /* private mode, quota */ }
  },
};

/**
 * @param {Object} cfg
 * @param {HTMLElement} cfg.container     the game appends one canvas, fills it, follows its size
 * @param {{on:Function}} [cfg.controller]              player 1's controller (read side only)
 * @param {Array<{on:Function}>} [cfg.controllers]      one per player; a single entry = one-player mode
 * @param {{baseUrl:string, manifest:object|null}} [cfg.assets]   manifest null = all placeholders
 * @param {{seed?:number, reactionScale?:number, inputDelayMs?:number, muted?:boolean, debug?:boolean,
 *          players?:number, labels?:object}} [cfg.options]   labels: see DEFAULT_LABELS in view.js
 * @returns {{start:()=>void, stop:()=>void, pause:()=>void, resume:()=>void, unlockAudio:()=>void,
 *            on:(type:'state'|'score'|'hit'|'gameover', fn:Function)=>(()=>void), state:string}}
 *
 * Events:
 *   state    {state, prev, t, pausedBy}
 *   score    {score, race, length, timeMs, wins, players:[{player, rival, distance, speed, cadence, finished, timeMs}]}
 *            at most 10 a second; score = metres covered by the leader
 *   hit      {player, hurdle, hits, t}      a hurdle knocked over
 *   gameover {score, best, isBest, lowerIsBetter, durationMs, winner, wins, players:[{player, rival, wins, timesMs}],
 *             races:[{length, hurdles, timesMs, winner}], bests, newBests}
 *            after the best-of-three; score and best are 110 m times in ms; winner is 1, 2 or 0 (a draw)
 */
export function createGame(cfg) {
  if (!cfg || !cfg.container) throw new Error('createGame needs { container, controllers }');
  const container = cfg.container;
  const controllers = (Array.isArray(cfg.controllers) && cfg.controllers.length ? cfg.controllers : [cfg.controller])
    .filter(Boolean).slice(0, 2);
  if (!controllers.length) throw new Error('createGame needs at least one controller');
  const assetCfg = cfg.assets || { baseUrl: '', manifest: null };
  const options = cfg.options || {};

  const listeners = { state: new Set(), score: new Set(), hit: new Set(), gameover: new Set() };
  function on(type, fn) {
    const set = listeners[type];
    if (!set) throw new Error(`Unknown event: ${type}`);
    set.add(fn);
    return () => set.delete(fn);
  }
  function emit(type, payload) {
    for (const fn of [...listeners[type]]) {
      try { fn(payload); } catch (err) { console.error(`[hurdles] ${type} listener failed`, err); }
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
      controllers,
      options: {
        seed: options.seed, reactionScale: options.reactionScale, inputDelayMs: options.inputDelayMs,
        players: options.players,
      },
      storage,
    });
    const labels = { ...(options.labels || {}) };
    if (!labels.title) labels.title = meta.title;
    const view = createView({ container, sim, assets, labels, how: meta.how });

    const unsubscribe = [];
    for (const type of PUBLIC_EVENTS) {
      unsubscribe.push(sim.on(type, (payload) => {
        if (type === 'state') lastState = payload.state;
        emit(type, payload);
      }));
    }
    unsubscribe.push(sim.on('fx', (name, data) => audio.play(name, data)));
    // Browsers only let sound start inside a real input event; with a keyboard the first button is one.
    for (const c of controllers) unsubscribe.push(c.on('buttondown', () => audio.unlock()));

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
    emit('state', { state: sim.state, prev: null, t: performance.now(), pausedBy: null });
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

  // The stand gets louder as the race gets closer and nearer the line.
  function crowdLevel(sim) {
    const [a, b] = sim.players;
    switch (sim.state) {
      case STATES.PLAYING: {
        const gap = Math.abs(a.distance - b.distance);
        const close = Math.max(0, 1 - gap / 15);
        const lead = Math.min(1, Math.max(a.distance, b.distance) / sim.track.length);
        return 0.22 + 0.5 * close * (0.5 + 0.5 * lead) + 0.28 * lead * lead * close;
      }
      case STATES.FINISH: return Math.max(0.3, 0.95 - sim.stateTime * 0.16);
      case STATES.COUNTDOWN: return sim.phase === 'set' ? 0.03 : 0.14;      // the hush before the gun
      case STATES.READY: return 0.08;
      case STATES.GAMEOVER: return Math.max(0.1, 0.6 - sim.stateTime * 0.1);
      default: return 0;
    }
  }

  function draw(seconds) {
    const { sim, view, audio } = live;
    view.render(seconds);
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
    if (!manualStepping) simulate(dt);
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
    /** Test hook. step(dtSeconds) advances the simulation by a fixed amount without requestAnimationFrame. */
    game.debug = {
      BUTTONS, RULES,
      /** true = the render loop stops advancing the simulation; only step() does. */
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
        snap.crowd = live.audio.crowdLevel;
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
