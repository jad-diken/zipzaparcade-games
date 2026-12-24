// Beat Boxing: a rhythm sparring session (docs/CONTRACTS.md section 4 and ruling 15.4).
// The game never sees a camera or a keyboard. Its only input is the universal controller it is given.
// Buttons read: X (punch left), B (punch right), DOWN (duck, held), Y (guard, held), START.
//
//   chart.js    the song and the seedable move generator (pure)   sim.js      rules and states (pure, steppable)
//   render.js   one 2D canvas, 1920 x 1080 layout                 audio.js    synthesized music and effects
//   assets.js   images by id, placeholders when missing
//
// Time. The sim is advanced by the frame timer, and while the music runs it is steered onto the audio
// clock: audio.update() reports how far the two have drifted and the next frame takes that into
// account (a few milliseconds at most; a bigger gap, after a stall, re-pins the music instead). So what
// is seen and judged follows what is heard. Without sound (not unlocked, or no WebAudio) the frame
// timer alone runs the same song.
import { BUTTONS } from '../../controller/controller.js';
import { createSim, calibrationHint, RULES } from './sim.js';
import { createRenderer } from './render.js';
import { createAudio } from './audio.js';
import { createAssets } from './assets.js';

export { calibrationHint };

export const meta = Object.freeze({
  id: 'boxing',
  title: 'Beat Boxing',
  players: 1,
  buttons: ['X', 'B', 'DOWN', 'Y', 'START'],
  motion: { detectors: ['punch', 'squat', 'guard', 'handsUp'], settings: { startHoldMs: 900, squatThreshold: 0.38, squatHysteresis: 0.12 } },
  how: [
    { button: 'X', text: 'PUNCH LEFT when the blue pad lands' },
    { button: 'B', text: 'PUNCH RIGHT when the red pad lands' },
    { button: 'DOWN', text: 'DUCK under the yellow swing' },
    { button: 'Y', text: 'GUARD against the big punch' },
    { button: 'START', text: 'START to pause' },
  ],
});

const BEST_KEY = 'boxing.best';
const MAX_FRAME_S = 0.1;          // a stalled tab resumes with at most this much simulated time
const SUB_STEP_S = 1 / 60;
const LOCK_GAIN = 0.15;           // share of the drift from the audio clock taken up each frame
const LOCK_MAX_S = 0.003;
const PUBLIC_EVENTS = ['state', 'score', 'judge', 'gameover'];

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
 * @param {HTMLElement} cfg.container   the game appends one canvas, fills it, follows its size
 * @param {{on:Function, isDown:Function}} cfg.controller   read side only (player 1)
 * @param {object[]} [cfg.controllers]  the list of controllers; this game uses the first
 * @param {{baseUrl:string, manifest:object|null}} [cfg.assets]   manifest null = all placeholders
 * @param {{seed?:number, inputDelayMs?:number, reactionScale?:number, muted?:boolean, debug?:boolean, labels?:object}} [cfg.options]
 *        inputDelayMs: how late presses arrive from this input source (about 200 with a camera, 0 with keys).
 *        labels: see DEFAULT_LABELS in render.js (title, start, resume, paused, pausedByPlayer, left, right, duck, guard, ...).
 * @returns {{start:()=>void, stop:()=>void, pause:()=>void, resume:()=>void, unlockAudio:()=>void,
 *            on:(type:'state'|'score'|'judge'|'gameover', fn:Function)=>(()=>void), state:string}}
 *
 * Events: state {state, prev, t, pausedBy} | score {score, combo, multiplier, energy, perfect, good, miss,
 * section, bpm, progress} (at most 10 a second) | judge {kind:'perfect'|'good'|'miss', move:'left'|'right'|
 * 'duck'|'guard', errorMs, wrongHand, combo, multiplier, energy, t} | gameover {score, best, isBest,
 * durationMs, won, perfect, good, miss, maxCombo, accuracy, inputDelayMs, meanErrorMs, medianErrorMs,
 * timedPunches, suggestedInputDelayMs} (meanErrorMs: signed, positive = punches late, after inputDelayMs).
 */
export function createGame(cfg) {
  if (!cfg || !cfg.container || !(cfg.controller || (cfg.controllers && cfg.controllers[0]))) {
    throw new Error('createGame needs { container, controller }');
  }
  const container = cfg.container;
  const controller = cfg.controller || cfg.controllers[0];
  const assetCfg = cfg.assets || { baseUrl: '', manifest: null };
  const options = cfg.options || {};

  const listeners = { state: new Set(), score: new Set(), judge: new Set(), gameover: new Set() };
  function on(type, fn) {
    const set = listeners[type];
    if (!set) throw new Error(`Unknown event: ${type}`);
    set.add(fn);
    return () => set.delete(fn);
  }
  function emit(type, payload) {
    for (const fn of [...listeners[type]]) {
      try { fn(payload); } catch (err) { console.error(`[boxing] ${type} listener failed`, err); }
    }
  }

  /** Everything that exists only between start() and stop(). */
  let live = null;
  let lastState = 'title';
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
      options: { seed: options.seed, inputDelayMs: options.inputDelayMs, reactionScale: options.reactionScale },
      storage,
      // how far into the current frame a press came: the song has moved on that much since the last step
      pressOffset: (e) => (manualStepping || !live || !live.simAt ? 0 : (e.t - live.simAt) / 1000),
    });
    const renderer = createRenderer({ container, assets, sim, labels: options.labels });

    const unsubscribe = [];
    for (const type of PUBLIC_EVENTS) {
      unsubscribe.push(sim.on(type, (payload) => {
        if (type === 'state') lastState = payload.state;
        emit(type, payload);
      }));
    }
    unsubscribe.push(sim.on('fx', (name, data) => {
      if (name === 'punch') audio.play(data.kind === 'perfect' ? 'punch_perfect' : data.kind === 'good' ? 'punch_good' : data.kind === 'miss' ? 'punch_miss' : 'punch_free');
      else if (name === 'judge') {
        if (data.cue.held) audio.play(data.kind === 'miss' ? 'held_miss' : data.cue.type === 'duck' ? 'duck_ok' : 'guard_ok');
        else if (data.kind === 'miss' && !data.wrongHand) audio.play('cue_miss');
      } else if (name === 'count' && !audio.locked) audio.play('count');       // normally the music brings its own clicks
      else if (name === 'ui_start' || name === 'pause' || name === 'step_ok' || name === 'win' || name === 'new_best' || name === 'lose') audio.play(name);
    }));
    // Browsers only let sound start inside a real input event. With a keyboard the first button is one;
    // with a camera it is not, and the shell calls unlockAudio() from its own click instead.
    unsubscribe.push(controller.on('buttondown', () => {
      const act = globalThis.navigator && globalThis.navigator.userActivation;
      if (!act || act.hasBeenActive) audio.unlock();
    }));

    function resize() {
      renderer.resize(container.clientWidth || 1, container.clientHeight || 1);
    }
    let observer = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(resize);
      observer.observe(container);
    } else {
      globalThis.addEventListener('resize', resize);
    }
    resize();

    live = { sim, renderer, audio, assets, unsubscribe, observer, resize, restore, raf: 0, last: 0, simAt: 0, lock: 0, drift: 0 };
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

  function draw() {
    live.renderer.draw();
    // in manual stepping the sim's time has nothing to do with real time: leave the music out of it
    live.drift = manualStepping ? 0 : live.audio.update(live.sim);
    live.lock = Math.max(-LOCK_MAX_S, Math.min(LOCK_MAX_S, live.drift * LOCK_GAIN));
  }

  function frame(now) {
    if (!live) return;
    live.raf = requestAnimationFrame(frame);
    let dt = live.last ? (now - live.last) / 1000 : 0;
    live.last = now;
    if (dt > 0) { frameMs[frameCount % frameMs.length] = dt * 1000; frameCount += 1; }
    if (dt > MAX_FRAME_S) dt = MAX_FRAME_S;
    if (dt < 0) dt = 0;
    if (!manualStepping) {
      if (dt > 0) simulate(Math.max(0, dt + live.lock));
      live.simAt = now;
    }
    draw();
  }

  function stop() {
    if (!live) return;
    const { sim, renderer, audio, assets, unsubscribe, observer, resize, restore, raf } = live;
    live = null;
    lastState = 'title';
    cancelAnimationFrame(raf);
    for (const off of unsubscribe) off();
    if (observer) observer.disconnect(); else globalThis.removeEventListener('resize', resize);
    sim.destroy();
    audio.close();
    renderer.dispose();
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
      BUTTONS,
      RULES,
      /** true = the render loop stops advancing the simulation; only step() does. step() switches it on. */
      get manual() { return manualStepping; },
      set manual(v) { manualStepping = !!v; if (live) live.last = 0; },
      step(dtSeconds, redraw = true) {
        if (!live) return null;
        manualStepping = true;
        simulate(Math.max(0, Number(dtSeconds) || 0));
        if (redraw) draw();                      // pass false when stepping many times in a row
        return game.debug.snapshot();
      },
      snapshot() {
        if (!live) return { running: false, state: lastState };
        const snap = live.sim.snapshot();
        snap.running = true;
        snap.manual = manualStepping;
        snap.audio = live.audio.state;
        snap.clock = live.audio.locked ? 'audio' : 'frames';
        snap.driftMs = Math.round(live.drift * 1000);
        snap.audioLatencyMs = Math.round(live.audio.latency * 1000);
        snap.assets = live.assets.status();
        snap.render = live.renderer.info();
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
