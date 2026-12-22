// Hurdle Duel: game rules. Pure logic: no DOM, no canvas, no timers. It reads one universal controller
// per player (on) and is advanced only by step(dt), so a render loop, the debug hook or a Node test can
// drive it. Views read its public fields every frame and never write them.
//
// Buttons read, per player: A (one footfall, a pulse), UP (jump, the press edge), START.
import { BUTTONS } from '../../controller/controller.js';

export const STATES = Object.freeze({
  TITLE: 'title', READY: 'ready', COUNTDOWN: 'countdown', PLAYING: 'playing',
  FINISH: 'finish', GAMEOVER: 'gameover', PAUSED: 'paused',
});

/** The series: best of three, each race longer than the one before. */
export const TRACKS = Object.freeze([
  Object.freeze({ length: 110, hurdles: 8 }),
  Object.freeze({ length: 150, hurdles: 11 }),
  Object.freeze({ length: 200, hurdles: 14 }),
]);

/** The rival's time (seconds) on a track nobody has finished yet. */
export const DEFAULT_RIVAL_S = Object.freeze({ 110: 20, 150: 27.5, 200: 37 });

export const RULES = Object.freeze({
  // ---- running: cadence (steps per second) -> speed (m/s)
  jogCadence: 1.5, jogSpeed: 4.4,     // about 1.5 steps a second is a jog
  topCadence: 4.0, topSpeed: 8.0,     // 4 steps a second is flat out; more adds nothing
  firstStepCadence: 1.5,              // one step after standing still: nothing to measure yet, so a jog
  cadenceIntervals: 3,                // the estimate is the mean of this many step intervals
  stepGapS: 0.9,                      // a gap longer than this ends the run; the next step starts over
  minStepS: 0.08,                     // two presses closer than this are one step
  lateStep: 1.25,                     // a step may be this much later than expected before the estimate falls
  accelK: 1.8, accelMax: 6.0, accelMin: 0.6,   // m/s2 = clamp((target - v) * accelK, accelMin, accelMax)
  dragK: 1.6, dragMin: 2.0,                    // m/s2 = max(dragMin, (v - target) * dragK)
  // ---- jumping
  airS: 0.7,                          // seconds in the air: a fixed arc, however long UP is held
  jumpPeak: 1.15,                     // metres at the top
  jumpBufferS: 0.15,                  // UP this close to landing jumps again on landing
  jumpOpenS: 0.45,                    // a held early press takes off when the hurdle is this far away
  jumpEarlyS: 0.8,                    // UP up to this long before that is held, not wasted
  clearEarlyS: 0.08,                  // landed this recently: still a clear
  clearLateS: 0.08,                   // took off this soon after the hurdle: still a clear (plus inputDelayMs)
  landGraceS: 0.2,                    // after landing the next step is not overdue until this much later than usual
  cueLeadS: 1.0,                      // the JUMP cue comes up about this long before the hurdle...
  cueMinS: 0.8,                       // ...and never less than this, whatever the runner does next
  // ---- hitting a hurdle
  stumbleFactor: 0.4,                 // speed is cut to this share
  stumbleS: 0.6,                      // and for this long the legs recover slowly
  stumbleAccel: 0.3,
  // ---- the track
  firstHurdle: 16, runIn: 10, jitter: 1.0,     // metres; hurdles are evenly spread, then nudged by the seed
  coastM: 9,                          // a finished runner slows down within this many metres
  // ---- before the race
  warmSteps: 4,                       // steps that show "this lane is you"
  readyLockS: 1.5,                    // START cannot skip the warm-up this soon after it began
  warmWaitAbsentS: 3, warmWaitTryingS: 8, warmJumpWaitS: 5, warmDoneS: 0.9,
  // The warm-up teaches; it never locks anybody out (ruling 18). On the first real phone the step detector
  // saw one step in ten seconds and the race could not be reached.
  warmRunMaxS: 10,                    // after this long the jump practice comes, however few steps were seen
  warmJumpMaxS: 6,                    // and after this long of that the race starts, jump seen or not
  readyIdleS: 30,
  introS: 2.0, marksS: 1.6,           // "race 2, 150 m", then "on your marks"
  setMinS: 1.0, setMaxS: 2.0,         // "set" ... GO, a random gap
  setGraceS: 0.25,                    // a step this soon after "set" is still settling, not a false start
  falseStartS: 0.5,                   // moving before GO: held on the line this long
  // ---- after the race
  finishS: 4.0,                       // the result stays up this long
  waitLoserS: 20, stoppedS: 6, raceMaxS: 120,
  gameoverLockS: 1.5, gameoverIdleS: 45, playIdleS: 30,
  pauseLockS: 0.8,                    // a second START this soon after a pause is the other player's same gesture
  beatS: 0.7, resumeS: 2.1,           // 3, 2, 1 back into a paused race
  goFlashS: 0.9,
  scoreEventS: 0.1,
});

/** Hurdle states per runner. */
export const HURDLE = Object.freeze({ AHEAD: 0, CLEARED: 1, HIT: 2, PENDING: 3 });

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/** Speed (m/s) the legs are asking for at `c` steps per second. */
export function speedForCadence(c) {
  if (!(c > 0)) return 0;
  if (c <= RULES.jogCadence) return RULES.jogSpeed * c / RULES.jogCadence;
  if (c >= RULES.topCadence) return RULES.topSpeed;
  return RULES.jogSpeed + (RULES.topSpeed - RULES.jogSpeed) * (c - RULES.jogCadence) / (RULES.topCadence - RULES.jogCadence);
}

/** The inverse, for showing a paced runner's cadence. */
export function cadenceForSpeed(v) {
  if (!(v > 0)) return 0;
  if (v <= RULES.jogSpeed) return RULES.jogCadence * v / RULES.jogSpeed;
  if (v >= RULES.topSpeed) return RULES.topCadence;
  return RULES.jogCadence + (RULES.topCadence - RULES.jogCadence) * (v - RULES.jogSpeed) / (RULES.topSpeed - RULES.jogSpeed);
}

/** One step of speed toward `target`: quick push when far below it, drag when above. `factor` slows the push. */
export function accelerate(v, target, dt, factor = 1) {
  if (target > v) {
    const a = clamp((target - v) * RULES.accelK, RULES.accelMin, RULES.accelMax) * factor;
    return Math.min(target, v + a * dt);
  }
  const d = Math.max(RULES.dragMin, (v - target) * RULES.dragK);
  return Math.max(target, v - d * dt);
}

/** The most ground a runner at speed `v` can cover in `seconds`, sprinting flat out from now. */
export function leadDistance(v, seconds) {
  const h = 1 / 60;
  let d = 0;
  for (let t = 0; t < seconds - 1e-9; t += h) {
    v = accelerate(v, RULES.topSpeed, h);
    d += v * h;
  }
  return d;
}

/** Height of the runner's feet, metres, `s` seconds after take-off. */
export function jumpHeight(s) {
  if (!(s > 0) || s >= RULES.airS) return 0;
  const u = s / RULES.airS;
  return 4 * RULES.jumpPeak * u * (1 - u);
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The hurdles of one race. Both lanes use the same object, so they are always identical.
 * @returns {{index:number, length:number, hurdles:number[]}}
 */
export function buildTrack(index, seed) {
  const spec = TRACKS[clamp(index | 0, 0, TRACKS.length - 1)];
  const rand = mulberry32((seed >>> 0) ^ Math.imul(index + 1, 0x9e3779b1));
  const n = spec.hurdles;
  const spacing = (spec.length - RULES.firstHurdle - RULES.runIn) / (n - 1);
  const hurdles = [];
  for (let k = 0; k < n; k++) {
    const nudge = k === 0 || k === n - 1 ? 0 : (rand() * 2 - 1) * RULES.jitter;
    hurdles.push(Math.round((RULES.firstHurdle + k * spacing + nudge) * 100) / 100);
  }
  return { index, length: spec.length, hurdles };
}

/**
 * A paced runner that covers `length` metres in exactly `seconds`: it gets up to speed like a runner
 * and then holds it. v(t) = V (1 - e^-kt).
 */
export function rivalProfile(length, seconds) {
  const k = 1.2;
  const V = length / (seconds - (1 - Math.exp(-k * seconds)) / k);
  return {
    seconds,
    distanceAt: (t) => (t <= 0 ? 0 : V * (t - (1 - Math.exp(-k * t)) / k)),
    speedAt: (t) => (t <= 0 ? 0 : V * (1 - Math.exp(-k * t))),
  };
}

/**
 * Steps per second from the times of the last few steps. `t` is any clock in seconds that only runs
 * while the runner's feet are on the ground.
 */
export function createCadenceMeter() {
  let times = [];
  let est = 0;
  const meter = {
    /** A footfall at time t. @returns {boolean} false when it came too soon after the last one to count. */
    step(t) {
      const gap = times.length ? t - times[times.length - 1] : Infinity;
      if (gap < RULES.minStepS) return false;
      if (gap > RULES.stepGapS) { times = [t]; est = RULES.firstStepCadence; return true; }
      times.push(t);
      if (times.length > RULES.cadenceIntervals + 1) times.shift();
      est = (times.length - 1) / (t - times[0]);
      return true;
    },
    /** A footfall that counts as exactly on the beat (the first one after a landing): the estimate stands. */
    onBeat(t) {
      if (!times.length || !(est > 0)) return meter.step(t);
      meter.hold(t);
      return true;
    },
    /** Steps per second at time t: the estimate, falling quickly once the next step is overdue. */
    value(t) {
      if (!times.length) return 0;
      const since = t - times[times.length - 1];
      if (since >= RULES.stepGapS) return 0;
      if (since <= 0) return est;
      return Math.min(est, RULES.lateStep / since);
    },
    /** Slide the whole history so the latest step is at t (time that should not count against the runner). */
    hold(t) {
      if (!times.length) return;
      const d = t - times[times.length - 1];
      for (let i = 0; i < times.length; i++) times[i] += d;
    },
    reset() { times = []; est = 0; },
    get estimate() { return est; },
  };
  return meter;
}

const A = BUTTONS.A;
const UP = BUTTONS.UP;
const START = BUTTONS.START;

/**
 * @param {Object} deps
 * @param {Array<{on:Function}>} deps.controllers   one per player; one controller = one-player mode
 * @param {{seed?:number, reactionScale?:number, inputDelayMs?:number, players?:number}} [deps.options]
 * @param {{get:()=>object, set:(bests:object)=>void}} [deps.storage]   best time per track, ms, keyed by length
 * @param {()=>number} [deps.now]   event time stamps, ms
 */
export function createSim(deps) {
  const controllers = (deps.controllers || []).filter(Boolean).slice(0, 2);
  if (!controllers.length) throw new Error('createSim needs at least one controller');
  const options = deps.options || {};
  const storage = deps.storage || { get: () => ({}), set() {} };
  const now = deps.now || (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  const baseSeed = Number.isFinite(options.seed) ? options.seed >>> 0 : (Math.random() * 0xffffffff) >>> 0;
  const inputDelay = clamp((Number(options.inputDelayMs) || 0) / 1000, 0, 0.4);
  const reaction = clamp(Number(options.reactionScale) || 1, 1, 2);     // only ever more time, never less
  const forceOne = options.players === 1 || controllers.length < 2;

  const listeners = { state: new Set(), score: new Set(), hit: new Set(), gameover: new Set(), fx: new Set() };
  function on(type, fn) {
    const set = listeners[type];
    if (!set) throw new Error(`Unknown event: ${type}`);
    set.add(fn);
    return () => set.delete(fn);
  }
  function emit(type, a, b) {
    for (const fn of [...listeners[type]]) {
      try { fn(a, b); } catch (err) { console.error(`[hurdles] ${type} listener failed`, err); }
    }
  }
  const fx = (name, data) => emit('fx', name, data);

  function makePlayer(index) {
    return {
      index,
      hasController: !!controllers[index] && !(forceOne && index === 1),
      present: false,          // has pressed something since the title
      rival: false,            // this lane is the paced rival in the current series
      rivalMs: 0,              // the rival's target time for this race
      distance: 0, speed: 0, cadence: 0,
      y: 0, airborne: false, jumpT: 0,
      armed: false,            // an early jump press is being held until it will clear
      cue: 0,                  // 0 nothing, 1 JUMP now, 2 jump seen (held, or already on its way over)
      stumble: 0,              // seconds of slow recovery left
      penalty: 0,              // seconds still held on the line after a false start
      falseStart: false,
      finished: false, dnf: false, timeMs: null,
      next: 0,                 // index of the next hurdle
      hs: [],                  // HURDLE state per hurdle
      hitAt: [],               // sim.clock when each hurdle was touched (for the fall)
      hits: 0,
      stride: 0,               // flips on every footfall
      stepCount: 0, lastStepClock: -10,
      warmSteps: 0, warmJumped: false,
      wins: 0, times: [],
      // private
      meter: createCadenceMeter(), ground: 0, rejoin: false,
      landClock: -10, jumpBuffered: false, pending: -1, pendingUntil: 0, stopped: 0, profile: null,
    };
  }

  /** Everything a view needs. */
  const sim = {
    state: STATES.TITLE,
    stateTime: 0,
    clock: 0,
    phase: '',               // countdown: 'intro' | 'marks' | 'set' | 'resume'
    phaseTime: 0,
    beat: -1,                // resume countdown beat 0, 1, 2
    resuming: false,
    readyStage: 'run',       // warm-up: 'run' | 'jump' | 'done'
    raceClock: 0,            // seconds since GO; stands still while paused
    goFlash: 0,
    lock: 0,                 // seconds until START works on game over
    startLock: 0,            // seconds until START works at all (two players raising hands together)
    pausedBy: null,
    pausedState: null,       // the state underneath a pause
    track: buildTrack(0, baseSeed),
    players: [makePlayer(0), makePlayer(1)],
    series: { index: 0, race: 0, wins: [0, 0], results: [], winner: 0, over: false, durationMs: 0 },
    result: null,            // the race that just ended
    bests: {},               // length -> ms
    newBests: [],            // lengths whose best fell in this series
    humans: 0,
    inputDelay, reaction,
    on, step, pause, resume, snapshot, destroy,
  };

  let destroyed = false;
  let idle = 0;
  let scoreTimer = 0;
  let setGap = 1.5;
  let firstDoneAt = -1;
  let doneAt = -1;
  let stageAt = 0;                 // when the present warm-up stage began (sim.stateTime)
  let firstFinishClock = -1;
  let pausedFrom = null;
  let heldByHost = false;
  let heldByPlayer = false;
  let rand = mulberry32(baseSeed);

  try {
    const stored = storage.get();
    if (stored && typeof stored === 'object') {
      for (const t of TRACKS) {
        const ms = Number(stored[t.length]);
        if (ms > 0 && Number.isFinite(ms)) sim.bests[t.length] = Math.round(ms);
      }
    }
  } catch { /* storage may be unavailable */ }

  // ---------------------------------------------------------------- state changes
  function setState(state) {
    const prev = sim.state;
    sim.state = state;
    sim.stateTime = 0;
    emit('state', { state, prev, t: now(), pausedBy: state === STATES.PAUSED ? sim.pausedBy : null });
  }

  function resetBody(p) {
    p.distance = 0; p.speed = 0; p.cadence = 0;
    p.y = 0; p.airborne = false; p.jumpT = 0; p.armed = false; p.cue = 0;
    p.stumble = 0; p.penalty = 0; p.falseStart = false;
    p.finished = false; p.dnf = false; p.timeMs = null;
    p.next = 0; p.hits = 0; p.stride = 0;
    p.meter.reset(); p.ground = 0; p.rejoin = false;
    p.landClock = -10; p.jumpBuffered = false; p.pending = -1; p.stopped = 0;
  }

  function toTitle() {
    for (const p of sim.players) { resetBody(p); p.present = false; p.rival = false; p.wins = 0; p.times = []; }
    sim.track = buildTrack(0, baseSeed);
    for (const p of sim.players) { p.hs = sim.track.hurdles.map(() => HURDLE.AHEAD); p.hitAt = sim.track.hurdles.map(() => -10); }
    sim.result = null;
    sim.resuming = false;
    setState(STATES.TITLE);
  }

  function toReady() {
    for (const p of sim.players) { resetBody(p); p.warmSteps = 0; p.warmJumped = false; p.rival = false; }
    sim.readyStage = 'run';
    sim.startLock = RULES.readyLockS;
    firstDoneAt = -1;
    doneAt = -1;
    stageAt = 0;
    setState(STATES.READY);
  }

  /** A new best-of-three. Whoever has not pressed anything by now is the rival. */
  function startSeries() {
    const [a, b] = sim.players;
    a.rival = !a.hasController || !a.present;
    b.rival = !b.hasController || !b.present;
    if (a.rival && b.rival) (a.hasController ? a : b).rival = false;   // someone pressed START: never two ghosts
    sim.humans = (a.rival ? 0 : 1) + (b.rival ? 0 : 1);
    sim.series = { index: sim.series.index + 1, race: 0, wins: [0, 0], results: [], winner: 0, over: false, durationMs: 0 };
    sim.newBests = [];
    for (const p of sim.players) { p.wins = 0; p.times = []; }
    startRace(0);
  }

  function startRace(index) {
    const seed = (baseSeed + Math.imul(sim.series.index, 0x85ebca6b) + Math.imul(index + 1, 0xc2b2ae35)) >>> 0;
    rand = mulberry32(seed ^ 0x5bd1e995);
    sim.series.race = index;
    sim.track = buildTrack(index, seed);
    sim.result = null;
    sim.raceClock = 0;
    sim.resuming = false;
    firstFinishClock = -1;
    scoreTimer = 0;
    for (const p of sim.players) {
      resetBody(p);
      p.hs = sim.track.hurdles.map(() => HURDLE.AHEAD);
      p.hitAt = sim.track.hurdles.map(() => -10);
      p.profile = null;
      p.rivalMs = 0;
      if (p.rival) {
        const best = sim.bests[sim.track.length];
        const seconds = best > 0 ? (best / 1000) * 0.97 : DEFAULT_RIVAL_S[sim.track.length];
        p.rivalMs = Math.round(seconds * 1000);
        p.profile = rivalProfile(sim.track.length, p.rivalMs / 1000);
      }
    }
    beginCountdown('intro');
    emitScore();
  }

  function beginCountdown(phase) {
    sim.phase = phase;
    sim.phaseTime = 0;
    sim.beat = -1;
    sim.resuming = phase === 'resume';
    if (phase !== 'resume') {
      setGap = RULES.setMinS + rand() * (RULES.setMaxS - RULES.setMinS);
      for (const p of sim.players) p.falseStart = false;
    }
    setState(STATES.COUNTDOWN);
    if (phase === 'intro') fx('race_intro', sim.series.race);
  }

  function go() {
    for (const p of sim.players) {
      p.penalty = p.falseStart ? RULES.falseStartS : 0;
      p.meter.reset();                  // no flying starts: steps before GO do not count as speed
      p.ground = 0;
      p.rejoin = false;
    }
    sim.goFlash = RULES.goFlashS;
    fx('go');
    setState(STATES.PLAYING);
  }

  function endRace() {
    const [a, b] = sim.players;
    const ta = a.finished ? a.timeMs : null;
    const tb = b.finished ? b.timeMs : null;
    let winner = 0;
    if (ta !== null && (tb === null || ta < tb)) winner = 1;
    else if (tb !== null && (ta === null || tb < ta)) winner = 2;
    if (winner) { sim.series.wins[winner - 1] += 1; sim.players[winner - 1].wins += 1; }
    const length = sim.track.length;
    const newBest = [false, false];
    for (const p of sim.players) {
      p.times.push(p.finished ? p.timeMs : null);
      if (p.rival || !p.finished) continue;
      if (!(sim.bests[length] > 0) || p.timeMs < sim.bests[length]) {
        sim.bests[length] = p.timeMs;
        newBest[p.index] = true;
        if (!sim.newBests.includes(length)) sim.newBests.push(length);
      }
    }
    if (newBest[0] && newBest[1]) newBest[a.timeMs <= b.timeMs ? 1 : 0] = false;
    if (newBest[0] || newBest[1]) { try { storage.set({ ...sim.bests }); } catch { /* storage may be unavailable */ } }
    sim.series.durationMs += Math.round(sim.raceClock * 1000);
    sim.result = {
      race: sim.series.race, length, hurdles: sim.track.hurdles.length,
      timesMs: [ta, tb], winner,
      marginMs: ta !== null && tb !== null ? Math.abs(ta - tb) : null,
      newBest,
    };
    sim.series.results.push(sim.result);
    for (const p of sim.players) { p.armed = false; p.jumpBuffered = false; p.cue = 0; }
    setState(STATES.FINISH);
    fx(winner ? 'win' : 'finish_draw', { player: winner - 1 });
    emitScore();
  }

  function afterFinish() {
    const wins = sim.series.wins;
    const done = wins[0] >= 2 || wins[1] >= 2 || sim.series.race >= TRACKS.length - 1;
    if (!done) { startRace(sim.series.race + 1); return; }
    gameOver();
  }

  function gameOver() {
    const wins = sim.series.wins;
    const total = (i) => sim.series.results.reduce((s, r) => s + (r.timesMs[i] === null ? 1e9 : r.timesMs[i]), 0);
    let winner = wins[0] > wins[1] ? 1 : wins[1] > wins[0] ? 2 : 0;
    if (!winner) winner = total(0) < total(1) ? 1 : total(1) < total(0) ? 2 : 0;
    sim.series.winner = winner;
    sim.series.over = true;
    sim.lock = RULES.gameoverLockS;
    setState(STATES.GAMEOVER);
    fx('series_over', { player: winner - 1 });
    // score: the fastest 110 m by a person in this series, in ms (lower is better); best: the stored one
    const first = sim.series.results[0];
    let score = 0;
    sim.players.forEach((p, i) => {
      const ms = first ? first.timesMs[i] : null;
      if (!p.rival && ms !== null && (!score || ms < score)) score = ms;
    });
    const firstLength = TRACKS[0].length;
    emit('gameover', {
      score, best: sim.bests[firstLength] || 0, isBest: sim.newBests.includes(firstLength), lowerIsBetter: true,
      durationMs: sim.series.durationMs,
      winner, wins: wins.slice(),
      players: sim.players.map((p) => ({ player: p.index + 1, rival: p.rival, wins: p.wins, timesMs: p.times.slice() })),
      races: sim.series.results.map((r) => ({ length: r.length, hurdles: r.hurdles, timesMs: r.timesMs.slice(), winner: r.winner })),
      bests: { ...sim.bests }, newBests: sim.newBests.slice(),
    });
  }

  function emitScore() {
    const [a, b] = sim.players;
    emit('score', {
      score: Math.floor(Math.min(sim.track.length, Math.max(a.distance, b.distance))),
      race: sim.series.race + 1, length: sim.track.length, timeMs: Math.round(sim.raceClock * 1000),
      wins: sim.series.wins.slice(),
      players: sim.players.map((p) => ({
        player: p.index + 1, rival: p.rival, distance: Math.min(p.distance, sim.track.length), speed: p.speed,
        cadence: p.cadence, finished: p.finished, timeMs: p.timeMs,
      })),
    });
  }

  // ---------------------------------------------------------------- input
  function recordStep(p) {
    if (p.airborne || p.armed) return;                   // feet off the ground (or about to be): not a stride
    // the first step after a landing counts as on the beat, whenever it comes: the jump broke the rhythm
    const ok = p.rejoin && p.meter.value(p.ground) > 0 ? p.meter.onBeat(p.ground) : p.meter.step(p.ground);
    p.rejoin = false;
    if (!ok) return;
    p.stride ^= 1;
    p.stepCount += 1;
    p.lastStepClock = sim.clock;
    fx('step', { player: p.index });
  }

  function falseStart(p) {
    if (sim.state !== STATES.COUNTDOWN || sim.phase !== 'set' || p.falseStart) return;
    if (sim.phaseTime <= RULES.setGraceS + inputDelay) return;
    p.falseStart = true;
    fx('false_start', { player: p.index });
  }

  function onStep(p) {
    switch (sim.state) {
      case STATES.READY:
        recordStep(p);
        if (sim.readyStage === 'run' && p.warmSteps < RULES.warmSteps) {
          p.warmSteps += 1;
          if (p.warmSteps === RULES.warmSteps) fx('prompt_ok', { player: p.index });
        }
        break;
      case STATES.COUNTDOWN:
        falseStart(p);
        recordStep(p);
        break;
      case STATES.PLAYING:
        if (!p.finished) recordStep(p);
        break;
      default:
    }
  }

  /** Seconds until the next hurdle is level with the runner at this speed, or -1. */
  function hurdleAway(p) {
    if (p.next >= sim.track.hurdles.length || !(p.speed > 0.5)) return -1;
    return (sim.track.hurdles[p.next] - p.distance) / p.speed;
  }

  // A jump made the moment the cue appears would come down on the hurdle. The player did the right
  // thing, a little soon, so the press is kept and the jump starts when it will clear.
  function pressIsEarly(p) {
    if (sim.state !== STATES.PLAYING) return false;
    const away = hurdleAway(p);
    return away > RULES.jumpOpenS && away <= RULES.jumpOpenS + RULES.jumpEarlyS * reaction;
  }

  function startJump(p) {
    p.airborne = true;
    p.jumpT = 0;
    p.y = 0;
    p.armed = false;
    p.jumpBuffered = false;
    if (p.pending >= 0) { clearHurdle(p, p.pending); p.pending = -1; }
    fx('jump', { player: p.index });
  }

  function pressJump(p) {
    if (p.airborne) {
      // close to landing, or this arc comes down in front of the next hurdle: jump again on landing
      const away = hurdleAway(p);
      const short = away >= 0 && away > RULES.airS - p.jumpT && away <= RULES.airS - p.jumpT + RULES.jumpOpenS + RULES.jumpEarlyS;
      if (p.jumpT >= RULES.airS - RULES.jumpBufferS || (sim.state === STATES.PLAYING && short)) p.jumpBuffered = true;
      return;
    }
    if (p.pending >= 0) { startJump(p); return; }        // a touch late: still saves the hurdle just passed
    if (pressIsEarly(p)) { p.armed = true; return; }
    startJump(p);
  }

  function onJump(p) {
    switch (sim.state) {
      case STATES.READY:
        pressJump(p);
        if (sim.readyStage === 'jump' && !p.warmJumped) { p.warmJumped = true; fx('prompt_ok', { player: p.index }); }
        break;
      case STATES.COUNTDOWN:
        falseStart(p);
        break;
      case STATES.PLAYING:
        if (!p.finished && !(p.penalty > 0)) pressJump(p);
        break;
      default:
    }
  }

  function onStart(p) {
    if (sim.startLock > 0) return;
    switch (sim.state) {
      case STATES.TITLE:
        fx('ui_start');
        toReady();
        break;
      case STATES.READY:
        fx('ui_start');
        startSeries();                                    // START skips the warm-up
        break;
      case STATES.GAMEOVER:
        if (sim.lock > 0) break;
        fx('ui_start');
        startSeries();                                    // rematch: same people, plus anyone who has pressed since
        break;
      case STATES.PLAYING:                                // START during a race is the pause button
        heldByPlayer = true;
        sim.startLock = RULES.pauseLockS;
        fx('pause');
        applyPause();
        break;
      case STATES.PAUSED:
        if (!heldByPlayer) break;                         // the host holds the game: START cannot override it
        heldByPlayer = false;
        fx('ui_start');
        applyPause();
        break;
      default:                                            // counting down, result on screen: ignored
    }
    void p;
  }

  function onButtonDown(index, e) {
    if (destroyed) return;
    const p = sim.players[index];
    idle = 0;
    if (p.hasController) p.present = true;
    if (e.button === START) { onStart(p); return; }
    if (!p.hasController || p.rival) return;              // this lane is the rival for the current series
    if (e.button === A) onStep(p);
    else if (e.button === UP) onJump(p);
  }

  const unsubscribe = controllers.map((c, i) => c.on('buttondown', (e) => onButtonDown(i, e)));

  // ---------------------------------------------------------------- bodies
  function clearHurdle(p, k) {
    p.hs[k] = HURDLE.CLEARED;
    fx('cleared', { player: p.index, hurdle: k });
  }

  function hitHurdle(p, k) {
    p.hs[k] = HURDLE.HIT;
    p.hitAt[k] = sim.clock;
    p.hits += 1;
    p.speed *= RULES.stumbleFactor;                       // a stumble, never a stop
    p.stumble = RULES.stumbleS;
    fx('clatter', { player: p.index, hurdle: k });
    emit('hit', { player: p.index + 1, hurdle: k, hits: p.hits, t: now() });
  }

  function stepArc(p, dt) {
    if (p.armed) {
      if (sim.state !== STATES.PLAYING) p.armed = false;
      else if (!p.airborne && !pressIsEarly(p)) startJump(p);
    }
    if (!p.airborne) return;
    p.jumpT += dt;
    if (p.jumpT < RULES.airS - 1e-9) { p.y = jumpHeight(p.jumpT); return; }
    p.airborne = false;
    p.y = 0;
    p.jumpT = 0;
    p.landClock = sim.clock;
    if (!p.rival) { p.rejoin = true; p.meter.hold(p.ground + RULES.landGraceS); }
    fx('land', { player: p.index });
    if (p.jumpBuffered) {
      p.jumpBuffered = false;
      if (sim.state === STATES.PLAYING || sim.state === STATES.READY) pressJump(p);
    }
  }

  // The stride clock stands still while the feet are off the ground and while a jump press is being
  // held (the player's own body is in the air then): a jump interrupts the steps, it must not cost speed.
  function stepStride(p, dt) {
    if (!p.airborne && !p.armed) p.ground += dt;
    p.cadence = p.meter.value(p.ground);
  }

  /** Standing on the spot: warm-up, countdown. */
  function stepIdleBody(p, dt, arc) {
    if (arc) stepArc(p, dt);
    if (p.rival) { p.cadence = 0; p.speed = 0; return; }
    stepStride(p, dt);
    p.speed = 0;
  }

  function finish(p, seconds) {
    p.finished = true;
    p.timeMs = Math.round(seconds * 1000);
    p.cue = 0;
    p.armed = false;
    if (firstFinishClock < 0) firstFinishClock = sim.raceClock;
    fx('finish', { player: p.index, timeMs: p.timeMs });
  }

  function coast(p, dt) {
    const limit = sim.track.length + RULES.coastM;
    p.speed = p.distance >= limit ? 0 : Math.max(0, p.speed - Math.max(1.2, p.speed * 0.9) * dt);
    p.distance = Math.min(limit, p.distance + p.speed * dt);
    p.cadence = cadenceForSpeed(p.speed);
    if (p.speed > 0.5) p.stride = Math.floor(p.distance / 1.1) & 1;
  }

  function updateCue(p) {
    p.cue = 0;
    const hurdles = sim.track.hurdles;
    if (p.finished || p.next >= hurdles.length) return;
    const gap = hurdles[p.next] - p.distance;
    const lead = Math.max(p.speed * RULES.cueLeadS * reaction, leadDistance(p.speed, RULES.cueMinS));
    if (gap > lead) return;
    const flying = p.airborne && p.speed > 0.5 && gap / p.speed <= RULES.airS - p.jumpT;
    p.cue = p.armed || flying || p.jumpBuffered ? 2 : 1;
  }

  function stepHuman(p, t0, dt) {
    stepArc(p, dt);
    stepStride(p, dt);
    if (p.finished) { coast(p, dt); return; }
    if (p.penalty > 0) { p.penalty -= dt; p.speed = 0; updateCue(p); return; }
    if (p.stumble > 0) p.stumble -= dt;
    if (!p.airborne) p.speed = accelerate(p.speed, speedForCadence(p.cadence), dt, p.stumble > 0 ? RULES.stumbleAccel : 1);
    const d0 = p.distance;
    const d1 = d0 + p.speed * dt;
    p.distance = d1;
    const hurdles = sim.track.hurdles;
    while (p.next < hurdles.length && d1 >= hurdles[p.next]) {
      const k = p.next;
      p.next += 1;
      if (p.armed) startJump(p);
      if (p.airborne || sim.clock - p.landClock <= RULES.clearEarlyS) { clearHurdle(p, k); continue; }
      if (p.pending >= 0) hitHurdle(p, p.pending);
      p.hs[k] = HURDLE.PENDING;                           // touched: a jump that is only late can still save it
      p.hitAt[k] = sim.clock;
      p.pending = k;
      p.pendingUntil = sim.clock + RULES.clearLateS + inputDelay;
    }
    if (p.pending >= 0 && sim.clock >= p.pendingUntil) { hitHurdle(p, p.pending); p.pending = -1; }
    if (d1 >= sim.track.length) {
      if (p.pending >= 0) { hitHurdle(p, p.pending); p.pending = -1; }
      finish(p, t0 + (d1 > d0 ? (sim.track.length - d0) / (d1 - d0) : 0) * dt);
      return;
    }
    p.stopped = p.speed < 0.3 ? p.stopped + dt : 0;
    updateCue(p);
  }

  function stepRival(p, t0, dt) {
    stepArc(p, dt);
    if (p.finished) { coast(p, dt); return; }
    const t1 = t0 + dt;
    const hurdles = sim.track.hurdles;
    p.distance = Math.min(sim.track.length, p.profile.distanceAt(t1));
    p.speed = p.profile.speedAt(t1);
    p.cadence = cadenceForSpeed(p.speed);
    p.stride = Math.floor(p.distance / 1.1) & 1;
    if (!p.airborne && p.next < hurdles.length && p.speed > 0.5 && (hurdles[p.next] - p.distance) / p.speed <= RULES.airS / 2) startJump(p);
    while (p.next < hurdles.length && p.distance >= hurdles[p.next]) { p.hs[p.next] = HURDLE.CLEARED; p.next += 1; }
    if (t1 >= p.profile.seconds - 1e-9) { p.distance = sim.track.length; finish(p, p.profile.seconds); }
  }

  // ---------------------------------------------------------------- step
  function stepReady(dt) {
    for (const p of sim.players) stepIdleBody(p, dt, true);
    const cands = sim.players.filter((p) => p.hasController);
    if (sim.readyStage === 'run') {
      const done = cands.filter((p) => p.warmSteps >= RULES.warmSteps);
      const waiting = cands.filter((p) => p.warmSteps < RULES.warmSteps);
      if (done.length && firstDoneAt < 0) firstDoneAt = sim.stateTime;
      let advance = done.length > 0 && waiting.length === 0;
      if (!advance && done.length) {
        const trying = waiting.some((p) => p.present);
        advance = sim.stateTime - firstDoneAt >= (trying ? RULES.warmWaitTryingS : RULES.warmWaitAbsentS);
      }
      if (!advance && sim.stateTime - stageAt >= RULES.warmRunMaxS && cands.some((p) => p.present)) advance = true;
      if (advance) { sim.readyStage = 'jump'; firstDoneAt = -1; stageAt = sim.stateTime; fx('warm_jump'); }
    } else if (sim.readyStage === 'jump') {
      const inPlay = cands.filter((p) => p.present);
      const done = inPlay.filter((p) => p.warmJumped);
      if (done.length && firstDoneAt < 0) firstDoneAt = sim.stateTime;
      if ((done.length && (done.length === inPlay.length || sim.stateTime - firstDoneAt >= RULES.warmJumpWaitS))
          || sim.stateTime - stageAt >= RULES.warmJumpMaxS) {
        sim.readyStage = 'done';
        doneAt = sim.stateTime;
      }
    } else if (sim.stateTime - doneAt >= RULES.warmDoneS) {
      startSeries();
      return;
    }
    if (idle >= RULES.readyIdleS) toTitle();
  }

  function stepCountdown(dt) {
    sim.phaseTime += dt;
    if (sim.resuming) {
      // the world stands still; the legs can already find their rhythm again
      for (const p of sim.players) if (!p.rival && !p.finished) stepStride(p, dt);
      const beat = Math.min(2, Math.floor(sim.phaseTime / RULES.beatS));
      if (beat !== sim.beat) { sim.beat = beat; fx('count_beep', beat); }
      if (sim.phaseTime >= RULES.resumeS) {
        sim.resuming = false;
        sim.goFlash = RULES.goFlashS;
        fx('go');
        setState(STATES.PLAYING);
      }
      return;
    }
    for (const p of sim.players) stepIdleBody(p, dt, true);
    if (sim.phase === 'intro' && sim.phaseTime >= RULES.introS) { sim.phase = 'marks'; sim.phaseTime = 0; fx('marks'); }
    else if (sim.phase === 'marks' && sim.phaseTime >= RULES.marksS) { sim.phase = 'set'; sim.phaseTime = 0; fx('set'); }
    else if (sim.phase === 'set' && sim.phaseTime >= setGap) go();
  }

  function stepRace(dt) {
    const t0 = sim.raceClock;
    sim.raceClock = t0 + dt;
    for (const p of sim.players) { if (p.rival) stepRival(p, t0, dt); else stepHuman(p, t0, dt); }
    const [a, b] = sim.players;
    let over = a.finished && b.finished;
    if (!over && (a.finished || b.finished)) {
      const late = a.finished ? b : a;
      if (sim.raceClock - firstFinishClock >= RULES.waitLoserS || late.stopped >= RULES.stoppedS) { late.dnf = true; over = true; }
    }
    if (!over && sim.raceClock >= RULES.raceMaxS) { a.dnf = !a.finished; b.dnf = !b.finished; over = true; }
    scoreTimer += dt;
    if (scoreTimer >= RULES.scoreEventS) { scoreTimer = 0; emitScore(); }
    if (over) { endRace(); return; }
    if (idle >= RULES.playIdleS) toTitle();               // everybody walked away
  }

  /** Advance the simulation by dt seconds. Keep dt at or below 1/30 s; the caller sub-steps. */
  function step(dt) {
    if (destroyed || !(dt > 0)) return;
    sim.clock += dt;
    sim.stateTime += dt;
    idle += dt;
    if (sim.goFlash > 0 && sim.state !== STATES.PAUSED) sim.goFlash -= dt;
    if (sim.startLock > 0) sim.startLock -= dt;
    switch (sim.state) {
      case STATES.TITLE:
        break;
      case STATES.READY:
        stepReady(dt);
        break;
      case STATES.COUNTDOWN:
        stepCountdown(dt);
        break;
      case STATES.PLAYING:
        stepRace(dt);
        break;
      case STATES.FINISH:
        for (const p of sim.players) { stepArc(p, dt); coast(p, dt); }
        if (sim.stateTime >= RULES.finishS) afterFinish();
        break;
      case STATES.GAMEOVER:
        for (const p of sim.players) { stepArc(p, dt); coast(p, dt); }
        if (sim.lock > 0) sim.lock -= dt;
        if (idle >= RULES.gameoverIdleS) toTitle();
        break;
      default:                                            // paused: nothing moves
    }
  }

  // ---------------------------------------------------------------- pause
  // Two independent holds: the host's (pause/resume from outside) and the players' (START during a race).
  // The game is paused while either is set and carries on only when both are clear.
  function pause() {
    if (destroyed) return;
    heldByHost = true;
    applyPause();
  }

  function resume() {
    if (destroyed) return;
    heldByHost = false;
    applyPause();
  }

  function applyPause() {
    const want = heldByHost || heldByPlayer;
    const by = heldByPlayer ? 'player' : heldByHost ? 'host' : null;
    if (want && sim.state !== STATES.PAUSED) {
      pausedFrom = { state: sim.state, stateTime: sim.stateTime, resuming: sim.resuming };
      sim.pausedBy = by;
      sim.pausedState = sim.state;
      for (const p of sim.players) { p.armed = false; p.jumpBuffered = false; }
      setState(STATES.PAUSED);
      return;
    }
    sim.pausedBy = by;
    if (want || sim.state !== STATES.PAUSED) return;
    const from = pausedFrom || { state: STATES.TITLE, stateTime: 0, resuming: false };
    pausedFrom = null;
    sim.pausedState = null;
    idle = 0;
    if (from.state === STATES.PLAYING || (from.state === STATES.COUNTDOWN && from.resuming)) {
      beginCountdown('resume');                           // carry on with the same race: 3, 2, 1
    } else if (from.state === STATES.COUNTDOWN) {
      beginCountdown('marks');                            // paused before GO: back to the marks
      fx('marks');
    } else {
      setState(from.state);
      sim.stateTime = from.stateTime;
      if (from.state === STATES.GAMEOVER) sim.lock = Math.max(sim.lock, 0.5);
    }
  }

  // ---------------------------------------------------------------- debug
  function snapshot() {
    return {
      state: sim.state, pausedBy: sim.pausedBy, phase: sim.state === STATES.COUNTDOWN ? sim.phase : '',
      readyStage: sim.readyStage, raceClock: sim.raceClock, humans: sim.humans,
      race: sim.series.race, wins: sim.series.wins.slice(), seriesWinner: sim.series.winner,
      track: { length: sim.track.length, hurdles: sim.track.hurdles.slice() },
      goIn: sim.state === STATES.COUNTDOWN && sim.phase === 'set' ? setGap - sim.phaseTime : null,
      lock: Math.max(0, sim.lock), result: sim.result, bests: { ...sim.bests },
      players: sim.players.map((p) => ({
        player: p.index + 1, present: p.present, rival: p.rival, rivalMs: p.rivalMs,
        distance: p.distance, speed: p.speed, cadence: p.cadence, y: p.y, airborne: p.airborne, armed: p.armed,
        cue: p.cue, stumble: Math.max(0, p.stumble), penalty: Math.max(0, p.penalty), falseStart: p.falseStart,
        finished: p.finished, dnf: p.dnf, timeMs: p.timeMs, next: p.next, hits: p.hits, hurdles: p.hs.slice(),
        warmSteps: p.warmSteps, warmJumped: p.warmJumped, wins: p.wins, stepCount: p.stepCount,
      })),
    };
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    for (const off of unsubscribe) off();
    for (const key of Object.keys(listeners)) listeners[key].clear();
  }

  for (const p of sim.players) { p.hs = sim.track.hurdles.map(() => HURDLE.AHEAD); p.hitAt = sim.track.hurdles.map(() => -10); }
  return sim;
}
