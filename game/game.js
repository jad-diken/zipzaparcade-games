// Sidestep Ruins: the game layer (docs/CONTRACTS.md section 4).
// The game never sees a camera or a keyboard. Its only input is the universal controller it is
// given: on('buttondown' | 'buttonup'), isDown, axis. Whatever feeds that controller plays the game.
// Buttons read: LEFT and RIGHT (held = lane), UP (press = jump), START.
//
//   sim.js      rules and state machine (pure, steppable)      spawner.js   fair row generator (pure)
//   scene.js    Three.js corridor                              hud.js       DOM overlay
//   audio.js    synthesized cues                               assets.js    images with placeholders
import { BUTTONS } from '../controller/controller.js';
import { createSim } from './sim.js';
import { createScene } from './scene.js';
import { createHud } from './hud.js';
import { createAudio } from './audio.js';
import { createAssets } from './assets.js';
import { LANE_X } from './spawner.js';

const BEST_KEY = 'sidestep.best';
const MAX_FRAME_S = 0.1;          // a stalled tab resumes with at most this much simulated time
const SUB_STEP_S = 1 / 60;
const PUBLIC_EVENTS = ['state', 'score', 'hit', 'gameover'];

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
 * @param {HTMLElement} cfg.container   the game appends one canvas and one HUD div, fills it, follows its size
 * @param {{on:Function, isDown:Function, axis:Function}} cfg.controller   read side only
 * @param {{baseUrl:string, manifest:object|null}} [cfg.assets]   manifest null = all placeholders
 * @param {{seed?:number, reactionScale?:number, muted?:boolean, debug?:boolean,
 *          theme?:string, labels?:{start?:string, left?:string, right?:string, centre?:string, jump?:string,
 *          title?:string}}} [cfg.options]   theme is informative: the look comes from the manifest alone
 * @returns {{start:()=>void, stop:()=>void, pause:()=>void, resume:()=>void, unlockAudio:()=>void,
 *            on:(type:'state'|'score'|'hit'|'gameover', fn:Function)=>(()=>void), state:string}}
 *
 * Events: state {state, prev, t} | score {score, distance, gems, lives, speed} (at most 10 a second) |
 * hit {lives, obstacle, lanes, t} (lanes: blocked lane indices, 0 left, 1 centre, 2 right) |
 * gameover {score, distance, gems, durationMs, best, isBest}.
 * A hit by a row that must be jumped has obstacle 'bump' and lanes [0, 1, 2].
 */
export function createGame(cfg) {
  if (!cfg || !cfg.container || !cfg.controller) throw new Error('createGame needs { container, controller }');
  const container = cfg.container;
  const controller = cfg.controller;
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
      try { fn(payload); } catch (err) { console.error(`[game] ${type} listener failed`, err); }
    }
  }

  /** Everything that exists only between start() and stop(). */
  let live = null;
  let lastState = 'title';
  let manualStepping = false;
  const frameMs = new Float32Array(120);
  let frameCount = 0;
  const point = { x: 0, y: 0 };

  function start() {
    if (live) return;
    const restore = { position: null };
    if (globalThis.getComputedStyle && getComputedStyle(container).position === 'static') {
      restore.position = container.style.position;
      container.style.position = 'relative';
    }

    const assets = createAssets(assetCfg);
    const audio = createAudio({ muted: !!options.muted, sounds: assets.theme.sounds, music: assets.theme.music });
    let scene = null;
    const sim = createSim({
      controller,
      options: { seed: options.seed, reactionScale: options.reactionScale },
      storage,
      hooks: {
        rowAdded: (row) => scene && scene.addRow(row),
        rowRemoved: (row) => scene && scene.removeRow(row),
        gemAdded: (gem) => scene && scene.addGem(gem),
        gemRemoved: (gem) => scene && scene.removeGem(gem),
      },
    });
    scene = createScene({ container, assets, sim });
    const hud = createHud({ container, sim, labels: options.labels, assets });

    const unsubscribe = [];
    for (const type of PUBLIC_EVENTS) {
      unsubscribe.push(sim.on(type, (payload) => {
        if (type === 'state') lastState = payload.state;
        emit(type, payload);
      }));
    }
    unsubscribe.push(sim.on('fx', (name, data) => {
      if (name === 'gem_ping') {
        audio.play(name, sim.streak);
        scene.project(LANE_X[data.lane], 0.9, data.z, point);
        hud.flyGem(point.x, point.y);
      } else if (name === 'hit_thud') {
        audio.play(name);
        scene.fx(name);
        hud.flash();
      } else if (name === 'jump' || name === 'land') {
        audio.play(name);
        scene.fx(name);
      } else {
        audio.play(name);
      }
    }));
    // Browsers only let sound start inside a real input event; with a keyboard the first button is one.
    unsubscribe.push(controller.on('buttondown', () => audio.unlock()));

    function resize() {
      const w = container.clientWidth || 1;
      const h = container.clientHeight || 1;
      scene.resize(w, h);
      hud.resize(w, h);
    }
    let observer = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(resize);
      observer.observe(container);
    } else {
      globalThis.addEventListener('resize', resize);
    }
    resize();

    live = { sim, scene, hud, audio, assets, unsubscribe, observer, resize, restore, raf: 0, last: 0 };
    lastState = sim.state;
    emit('state', { state: sim.state, prev: null, t: performance.now() });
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
    const { sim, scene, hud, audio } = live;
    scene.update(seconds);
    hud.update();
    if (!hud.coversScene()) scene.render();
    audio.drums(sim.speed, sim.state === 'playing');
    audio.music(sim.state === 'playing' || sim.state === 'hit' || sim.state === 'countdown');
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
    const { sim, scene, hud, audio, assets, unsubscribe, observer, resize, restore, raf } = live;
    live = null;
    lastState = 'title';
    cancelAnimationFrame(raf);
    for (const off of unsubscribe) off();
    if (observer) observer.disconnect(); else globalThis.removeEventListener('resize', resize);
    sim.destroy();
    audio.close();
    hud.dispose();
    scene.dispose();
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
    /** Test hook. step(dtMs) advances the simulation by a fixed amount without requestAnimationFrame. */
    game.debug = {
      BUTTONS,
      /** true = the render loop stops advancing the simulation; only step() does. */
      get manual() { return manualStepping; },
      set manual(v) { manualStepping = !!v; },
      step(dtMs) {
        if (!live) return null;
        const seconds = Math.max(0, Number(dtMs) || 0) / 1000;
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
        snap.render = live.scene.info();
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
