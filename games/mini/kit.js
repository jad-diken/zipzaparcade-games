// The minigame kit (ruling 22): what every small game needs and none should write again. A minigame is
//
//   sim.js    its rules, built on createCore() below (pure, steppable, testable in Node)
//   view.js   its drawing, built on createStage() below (one canvas, 1920 x 1080 logical)
//   game.js   a few lines: its `meta` and createMiniGame({ meta, createSim, createView, ... })
//
// The kit keeps the promises of docs/CONTRACTS.md ruling 15.4 for it: the game reads its controllers and
// nothing else, has start/stop/pause/resume/unlockAudio/on/state, sends 'state', 'score' and 'gameover', and
// is playable with no art at all (the view draws its own shapes until a picture has loaded).
import { BUTTONS } from '../../controller/controller.js';

export const STATES = Object.freeze({
  TITLE: 'title', READY: 'ready', COUNTDOWN: 'countdown', PLAYING: 'playing', PAUSED: 'paused', GAMEOVER: 'gameover',
});

export const CORE_RULES = Object.freeze({
  countdownS: 3,          // 3, 2, 1 before play
  resumeS: 2,             // the shorter count after a pause
  gameoverLockS: 1.5,     // START is not read this long after a game ends (hands still up from a cheer)
  idleS: 45,              // title comes back after this long on a finished game
});

/** Small seedable generator (mulberry32): numbers in [0, 1). */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The part of a minigame's rules that is the same in all of them: listeners, the state machine around the
 * play, START, the host's and the player's pause, the counts. The game supplies `hooks`:
 *
 *   begin()            a new run starts (reset the run's own state)
 *   play(dt)           one step of play
 *   press(player, button)   a button went down during READY or PLAYING (START never arrives here)
 *   ready(dt)          optional: one step of the warm-up. Without it START goes straight to the count
 *   snapshot()         optional: the run's own fields for tests
 *
 * @param {{controllers:Array<{on:Function,isDown:Function}>, options?:object, hooks:object, warmup?:boolean}} deps
 */
export function createCore({ controllers, options = {}, hooks, warmup = false }) {
  const listeners = { state: new Set(), score: new Set(), gameover: new Set(), fx: new Set() };
  const core = {
    state: STATES.TITLE,
    pausedBy: null,
    stateTime: 0,             // seconds in the present state
    clock: 0,                 // seconds since the sim was made, pauses included
    count: 0,                 // seconds left in a countdown
    result: null,             // the last gameover payload
    inputDelayS: Math.max(0, Math.min(0.6, (Number(options.inputDelayMs) || 0) / 1000)),
    reactionScale: Math.max(0.5, Math.min(3, Number(options.reactionScale) || 1)),
    random: mulberry32(Number.isFinite(options.seed) ? options.seed : (Date.now() ^ 0x5bd1e995) >>> 0),
  };
  let heldByHost = false, heldByPlayer = false;
  let before = STATES.TITLE;      // the state a pause interrupted
  let lock = 0;
  let destroyed = false;

  function emit(type, payload, extra) {
    for (const fn of [...listeners[type]]) {
      try { fn(payload, extra); } catch (err) { console.error('[minigame] listener failed', err); }
    }
  }
  const fx = (name, data) => emit('fx', name, data);

  function enter(state) {
    const prev = core.state;
    core.state = state;
    core.stateTime = 0;
    if (state !== STATES.PAUSED) core.pausedBy = null;
    emit('state', { state, prev, t: core.clock, pausedBy: state === STATES.PAUSED ? core.pausedBy : null });
  }

  function startCount(seconds) {
    core.count = seconds;
    enter(STATES.COUNTDOWN);
    fx('count', Math.ceil(seconds));
  }

  function startRun() {
    hooks.begin();
    if (warmup && hooks.ready) enter(STATES.READY); else startCount(CORE_RULES.countdownS);
  }

  function applyPause() {
    const want = heldByHost || heldByPlayer;
    const by = heldByPlayer ? 'player' : heldByHost ? 'host' : null;
    const pausable = core.state === STATES.PLAYING || core.state === STATES.COUNTDOWN || core.state === STATES.READY;
    if (want && pausable) {
      before = core.state === STATES.COUNTDOWN ? STATES.PLAYING : core.state;
      core.pausedBy = by;
      enter(STATES.PAUSED);
      fx('pause');
    } else if (want && core.state === STATES.PAUSED) {
      core.pausedBy = by;
    } else if (!want && core.state === STATES.PAUSED) {
      if (before === STATES.READY) enter(STATES.READY); else startCount(CORE_RULES.resumeS);
    }
  }

  function onStart() {
    switch (core.state) {
      case STATES.TITLE: fx('start'); startRun(); break;
      case STATES.READY: fx('start'); startCount(CORE_RULES.countdownS); break;      // START skips a warm-up
      case STATES.PLAYING: heldByPlayer = true; applyPause(); break;
      case STATES.PAUSED:
        if (heldByPlayer) { heldByPlayer = false; applyPause(); }                    // the host's hold stays
        break;
      case STATES.GAMEOVER: if (lock <= 0) { fx('start'); startRun(); } break;
      default: break;
    }
  }

  const offs = controllers.map((c, player) => c.on('buttondown', (e) => {
    if (destroyed) return;
    if (e.button === BUTTONS.START) { onStart(); return; }
    if (core.state === STATES.READY || core.state === STATES.PLAYING) hooks.press(player, e.button, e);
  }));

  /** The game calls this when a run is over. `result` must carry at least { score }. */
  function finish(result) {
    core.result = { ...result };
    lock = CORE_RULES.gameoverLockS;
    enter(STATES.GAMEOVER);
    emit('gameover', { ...core.result });
  }

  function step(dt) {
    if (destroyed || !(dt > 0)) return;
    core.clock += dt;
    core.stateTime += dt;
    switch (core.state) {
      case STATES.READY: hooks.ready(dt); break;
      case STATES.COUNTDOWN: {
        const was = Math.ceil(core.count);
        core.count -= dt;
        if (core.count <= 0) { core.count = 0; enter(STATES.PLAYING); fx('go'); } else if (Math.ceil(core.count) !== was) fx('count', Math.ceil(core.count));
        break;
      }
      case STATES.PLAYING: hooks.play(dt); break;
      case STATES.GAMEOVER:
        lock = Math.max(0, lock - dt);
        if (core.stateTime >= CORE_RULES.idleS) enter(STATES.TITLE);
        break;
      default: break;
    }
  }

  const api = {
    core, fx, emit, finish, startCount, enter,
    on(type, fn) {
      const set = listeners[type];
      if (!set) throw new Error(`Unknown event: ${type}`);
      set.add(fn);
      return () => set.delete(fn);
    },
    step,
    pause() { if (!destroyed) { heldByHost = true; applyPause(); } },
    resume() { if (!destroyed) { heldByHost = false; applyPause(); } },
    destroy() { destroyed = true; for (const off of offs) off(); for (const set of Object.values(listeners)) set.clear(); },
    get state() { return core.state; },
    snapshot() {
      return { state: core.state, pausedBy: core.pausedBy, count: core.count, stateTime: core.stateTime,
               ...(hooks.snapshot ? hooks.snapshot() : {}) };
    },
  };
  return api;
}

// ---------------------------------------------------------------- pictures
const SAFE_FILE = /^[A-Za-z0-9_][A-Za-z0-9_.-]*\.(png|jpe?g|webp)$/;

/**
 * Images by id from the game's manifest. Anything missing or broken stays null and the view draws its own
 * shape instead. `ids` is the list of picture ids this game knows; nothing else is loaded.
 */
export function createAssets(cfg = {}, ids = []) {
  let base = typeof cfg.baseUrl === 'string' ? cfg.baseUrl : '';
  if (base && !base.endsWith('/')) base += '/';
  const manifest = cfg.manifest && typeof cfg.manifest === 'object' ? cfg.manifest : null;
  const entries = new Map();
  for (const entry of (manifest && Array.isArray(manifest.images) ? manifest.images : [])) {
    if (entry && typeof entry.id === 'string' && ids.includes(entry.id) && !entries.has(entry.id)) entries.set(entry.id, entry);
  }
  const loaded = new Map(), pending = new Map(), state = {};
  let disposed = false;
  for (const id of ids) state[id] = entries.has(id) ? 'idle' : 'fallback';
  return {
    load() {
      if (disposed || typeof Image === 'undefined') return;
      for (const [id, entry] of entries) {
        if (state[id] !== 'idle') continue;
        const file = typeof entry.file === 'string' && SAFE_FILE.test(entry.file) ? entry.file : `${id}.png`;
        const img = new Image();
        img.decoding = 'async';
        state[id] = 'loading';
        pending.set(id, img);
        img.onload = () => {
          pending.delete(id);
          if (disposed) return;
          if (!img.naturalWidth || !img.naturalHeight) { state[id] = 'fallback'; return; }
          state[id] = 'loaded';
          loaded.set(id, img);
        };
        img.onerror = () => { pending.delete(id); state[id] = 'fallback'; };
        img.src = base + file;
      }
    },
    get: (id) => loaded.get(id) || null,
    entry: (id) => entries.get(id) || {},
    status: () => ({ ...state }),
    dispose() {
      disposed = true;
      for (const img of pending.values()) { img.onload = null; img.onerror = null; img.src = ''; }
      pending.clear(); loaded.clear();
    },
  };
}

// ---------------------------------------------------------------- sound
/**
 * Synthesized cues, no audio files. `cues` maps an fx name to a list of notes
 * [type, fromHz, toHz, startS, lengthS, gain]; a function there gets the fx value and returns such a list.
 */
export function createBeeper(cues, opts = {}) {
  let muted = !!opts.muted, ctx = null, master = null, closed = false;
  function unlock() {
    if (closed) return;
    try {
      if (!ctx) {
        const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext;
        if (!Ctor) return;
        ctx = new Ctor({ latencyHint: 'interactive' });
        master = ctx.createGain();
        master.gain.value = muted ? 0 : 0.7;
        master.connect(ctx.destination);
      }
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    } catch { ctx = null; }
  }
  function play(name, value) {
    if (!ctx || closed || muted || ctx.state !== 'running') return;
    let notes = cues[name];
    if (typeof notes === 'function') notes = notes(value);
    if (!notes) return;
    const now = ctx.currentTime;
    for (const [type, f0, f1, at, dur, gain] of notes) {
      const osc = ctx.createOscillator(), amp = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(f0, now + at);
      if (f1 !== f0) osc.frequency.exponentialRampToValueAtTime(Math.max(1, f1), now + at + dur);
      amp.gain.setValueAtTime(0, now + at);
      amp.gain.linearRampToValueAtTime(gain, now + at + 0.006);
      amp.gain.exponentialRampToValueAtTime(0.0001, now + at + dur);
      osc.connect(amp); amp.connect(master);
      osc.start(now + at); osc.stop(now + at + dur + 0.02);
    }
  }
  return {
    unlock, play,
    close() { closed = true; if (ctx) ctx.close().catch(() => {}); ctx = null; },
    get state() { return ctx ? ctx.state : 'none'; },
  };
}

/** The cues every minigame shares; a game adds its own on top. */
export const COMMON_CUES = Object.freeze({
  start: [['square', 440, 660, 0, 0.12, 0.2]],
  count: [['square', 520, 520, 0, 0.1, 0.22]],
  go: [['square', 780, 1040, 0, 0.28, 0.25]],
  pause: [['triangle', 400, 260, 0, 0.18, 0.2]],
  over: [['sawtooth', 330, 110, 0, 0.6, 0.22]],
  best: [['square', 660, 660, 0, 0.1, 0.2], ['square', 880, 880, 0.12, 0.1, 0.2], ['square', 1320, 1320, 0.24, 0.3, 0.2]],
});

// ---------------------------------------------------------------- canvas
export const W = 1920, H = 1080;
const FONT = '"Arial Black", "Arial Bold", Impact, system-ui, sans-serif';

/** One canvas filling the container, drawn in 1920 x 1080 logical units, letterboxed. */
export function createStage(container, { background = '#12141c', pixelArt = true } = {}) {
  const canvas = document.createElement('canvas');
  canvas.style.cssText = `position:absolute;inset:0;width:100%;height:100%;display:block;background:${background}`;
  container.appendChild(canvas);
  const ctx = canvas.getContext('2d');
  let scale = 1, ox = 0, oy = 0;
  const stage = {
    canvas, ctx, W, H,
    resize(w, h) {
      const dpr = Math.min(globalThis.devicePixelRatio || 1, 2);
      const cw = Math.max(1, Math.round(w * dpr)), ch = Math.max(1, Math.round(h * dpr));
      if (canvas.width !== cw) canvas.width = cw;
      if (canvas.height !== ch) canvas.height = ch;
      scale = Math.min(cw / W, ch / H);
      ox = (cw - W * scale) / 2;
      oy = (ch - H * scale) / 2;
    },
    /** Clear, then set up logical drawing clipped to the 16:9 picture. Call restore() when done. */
    begin() {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = background;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.save();
      ctx.setTransform(scale, 0, 0, scale, ox, oy);
      ctx.beginPath(); ctx.rect(0, 0, W, H); ctx.clip();
      ctx.imageSmoothingEnabled = !pixelArt;
    },
    end() { ctx.restore(); },
    /** Big outlined words. */
    text(words, x, y, size, { fill = '#ffffff', stroke = '#10131f', align = 'center', width = 0.16, alpha = 1 } = {}) {
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.font = `900 ${size}px ${FONT}`;
      ctx.textAlign = align;
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      ctx.lineWidth = size * width;
      ctx.strokeStyle = stroke;
      ctx.strokeText(words, x, y);
      ctx.fillStyle = fill;
      ctx.fillText(words, x, y);
      ctx.restore();
    },
    /** A picture with its bottom centre at (x, y), `height` logical units tall. Returns false if not loaded. */
    sprite(img, x, y, height, { flip = false, alpha = 1, rotate = 0 } = {}) {
      if (!img) return false;
      const w = height * img.naturalWidth / img.naturalHeight;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(x, y);
      if (rotate) { ctx.translate(0, -height / 2); ctx.rotate(rotate); ctx.translate(0, height / 2); }
      if (flip) ctx.scale(-1, 1);
      ctx.drawImage(img, -w / 2, -height, w, height);
      ctx.restore();
      return true;
    },
    /** A picture covering the whole stage (cropped to fit). Returns false if not loaded. */
    cover(img, shiftX = 0) {
      if (!img) return false;
      const s = Math.max(W / img.naturalWidth, H / img.naturalHeight);
      const w = img.naturalWidth * s, h = img.naturalHeight * s;
      ctx.drawImage(img, (W - w) / 2 + shiftX, (H - h) / 2, w, h);
      return true;
    },
    /** A dark see-through sheet over everything, for title, pause and game-over screens. */
    veil(alpha = 0.55) { ctx.fillStyle = `rgba(10,12,24,${alpha})`; ctx.fillRect(0, 0, W, H); },
    hearts(n, max, x, y, size = 34, color = '#ff4d5e') {
      for (let i = 0; i < max; i++) {
        const cx = x + i * size * 2.5;
        ctx.fillStyle = i < n ? color : 'rgba(255,255,255,0.22)';
        ctx.beginPath();
        ctx.moveTo(cx, y + size * 0.9);
        ctx.bezierCurveTo(cx - size * 1.6, y - size * 0.2, cx - size * 0.6, y - size * 1.2, cx, y - size * 0.35);
        ctx.bezierCurveTo(cx + size * 0.6, y - size * 1.2, cx + size * 1.6, y - size * 0.2, cx, y + size * 0.9);
        ctx.fill();
        ctx.lineWidth = size * 0.16; ctx.strokeStyle = '#10131f'; ctx.stroke();
      }
    },
    dispose() { canvas.remove(); },
  };
  return stage;
}

// ---------------------------------------------------------------- the game object
const MAX_FRAME_S = 0.1;
const SUB_STEP_S = 1 / 120;

/**
 * The ruling 15.4 game object for a minigame.
 * @param {Object} def
 * @param {object} def.meta
 * @param {object} def.cfg                 what createGame was called with
 * @param {(deps:{controllers:object[], options:object, storage:object})=>object} def.createSim
 * @param {(deps:{container:HTMLElement, sim:object, assets:object, labels:object, meta:object})=>{render:Function, resize:Function, dispose:Function}} def.createView
 * @param {string[]} def.assetIds
 * @param {object} [def.cues]              extra sounds on top of COMMON_CUES
 * @param {string} def.bestKey             localStorage key of the best score
 */
export function createMiniGame({ meta, cfg, createSim, createView, assetIds, cues = {}, bestKey }) {
  if (!cfg || !cfg.container) throw new Error('createGame needs { container, controllers }');
  const container = cfg.container;
  const controllers = (Array.isArray(cfg.controllers) && cfg.controllers.length ? cfg.controllers : [cfg.controller])
    .filter(Boolean).slice(0, meta.players || 1);
  if (!controllers.length) throw new Error('createGame needs at least one controller');
  const options = cfg.options || {};
  const storage = {
    get() { try { return Number(globalThis.localStorage.getItem(bestKey)) || 0; } catch { return 0; } },
    set(n) { try { globalThis.localStorage.setItem(bestKey, String(n)); } catch { /* private mode */ } },
  };
  const listeners = { state: new Set(), score: new Set(), gameover: new Set() };
  const emit = (type, payload) => { for (const fn of [...listeners[type]]) { try { fn(payload); } catch (err) { console.error(`[${meta.id}]`, err); } } };
  let live = null, lastState = STATES.TITLE, manual = false;

  function simulate(seconds) {
    let left = seconds;
    while (left > 1e-7) { const h = left > SUB_STEP_S ? SUB_STEP_S : left; live.sim.step(h); left -= h; }
  }
  function frame(now) {
    if (!live) return;
    live.raf = requestAnimationFrame(frame);
    let dt = live.last ? (now - live.last) / 1000 : 0;
    live.last = now;
    dt = Math.max(0, Math.min(MAX_FRAME_S, dt));
    if (!manual) simulate(dt);
    live.view.render(dt);
  }

  const game = {
    start() {
      if (live) return;
      const restore = { position: null };
      if (globalThis.getComputedStyle && getComputedStyle(container).position === 'static') {
        restore.position = container.style.position;
        container.style.position = 'relative';
      }
      const assets = createAssets(cfg.assets || {}, assetIds);
      const audio = createBeeper({ ...COMMON_CUES, ...cues }, { muted: !!options.muted });
      const sim = createSim({ controllers, options, storage });
      const labels = { title: meta.title, ...(options.labels || {}) };
      const view = createView({ container, sim, assets, labels, meta });
      const offs = [];
      for (const type of Object.keys(listeners)) {
        offs.push(sim.on(type, (payload) => { if (type === 'state') lastState = payload.state; emit(type, payload); }));
      }
      offs.push(sim.on('fx', (name, data) => audio.play(name, data)));
      for (const c of controllers) offs.push(c.on('buttondown', () => audio.unlock()));
      const resize = () => view.resize(container.clientWidth || 1, container.clientHeight || 1);
      let observer = null;
      if (typeof ResizeObserver !== 'undefined') { observer = new ResizeObserver(resize); observer.observe(container); }
      else globalThis.addEventListener('resize', resize);
      resize();
      live = { sim, view, audio, assets, offs, observer, resize, restore, raf: 0, last: 0 };
      lastState = sim.state;
      emit('state', { state: sim.state, prev: null, t: 0, pausedBy: null });
      assets.load();
      live.raf = requestAnimationFrame(frame);
    },
    stop() {
      if (!live) return;
      const { sim, view, audio, assets, offs, observer, resize, restore, raf } = live;
      live = null;
      lastState = STATES.TITLE;
      cancelAnimationFrame(raf);
      for (const off of offs) off();
      if (observer) observer.disconnect(); else globalThis.removeEventListener('resize', resize);
      sim.destroy(); audio.close(); view.dispose(); assets.dispose();
      if (restore.position !== null) container.style.position = restore.position;
    },
    pause() { if (live) live.sim.pause(); },
    resume() { if (live) { live.last = 0; live.sim.resume(); } },
    unlockAudio() { if (live) live.audio.unlock(); },
    on(type, fn) {
      const set = listeners[type];
      if (!set) throw new Error(`Unknown event: ${type}`);
      set.add(fn);
      return () => set.delete(fn);
    },
    get state() { return live ? live.sim.state : lastState; },
  };
  if (options.debug) {
    game.debug = {
      BUTTONS,
      get manual() { return manual; },
      set manual(v) { manual = !!v; },
      step(dtSeconds) {
        if (!live) return null;
        simulate(Math.max(0, Number(dtSeconds) || 0));
        live.view.render(Math.min(Number(dtSeconds) || 0, MAX_FRAME_S));
        return game.debug.snapshot();
      },
      snapshot() {
        if (!live) return { running: false, state: lastState };
        return { ...live.sim.snapshot(), running: true, manual, assets: live.assets.status() };
      },
    };
  }
  return game;
}
