// Penalty Keeper: game rules. Pure logic: no DOM, no canvas, no timers. It reads the universal
// controller (on / isDown) and is advanced only by step(dt), so a render loop, the debug hook and a
// Node test all drive it the same way. Views read its public fields every frame and never write.
//
// The goal is nine zones: column 0 | 1 | 2 (screen left, middle, right) by row 0 | 1 | 2 (high, middle,
// low). The keeper's column is LEFT held / neither / RIGHT held; the row is high while a jump is in the
// air, low while DOWN is held, otherwise middle. A shot is saved when the keeper is in its zone as it
// arrives, judged over a tolerant span (see judgeShot).
import { BUTTONS } from '../../controller/controller.js';

export const STATES = Object.freeze({
  TITLE: 'title', READY: 'ready', PLAYING: 'playing', PAUSED: 'paused', GAMEOVER: 'gameover',
});

/** What is happening inside `playing`. The contract's state stays 'playing' through all of them. */
export const PHASES = Object.freeze({ INTRO: 'intro', RUNUP: 'runup', FLIGHT: 'flight', RESULT: 'result' });

export const RULES = Object.freeze({
  goalsToLose: 3,
  shotsPerRound: 5,
  introS: 1.6,              // round banner before the first penalty of a round
  resumeIntroS: 1.0,        // "get ready" before a penalty is retaken after a pause
  runupS: 1.5,              // striker walks back and runs up; the kick ends it
  walkBackS: 0.6,           // (view) the walking-back part of the run-up
  reactionStartS: 1.6,      // marker appears -> ball arrives, in round 1
  reactionStepS: 0.06,      // shorter by this much every round
  reactionFloorS: 0.9,      // and never shorter than this (before options.reactionScale)
  announceMinS: 0.8,        // hard floor after scaling: nothing is judged sooner after it was announced
  holdEarlyS: 0.15,         // a column or a squat counts if held at arrival or this long before
  jumpSpanS: 0.25,          // a jump counts if in the air at any moment within this much of arrival
  lateMaxS: 0.25,           // the most that input delay may extend the span for held buttons
  resultS: 1.2,
  jumpS: 0.8,               // seconds in the air, however long UP is held
  jumpBufferS: 0.15,        // UP this close to landing jumps again on landing
  hangAfterS: 0.1,          // a jump for a high shot stays up until this long after the ball arrives
  hangMaxS: 3.0,            // sanity bound on that
  feintFromRound: 4,
  feintHonest: 2 / 3,       // how often the striker's lean points at the real column
  saveScore: 100,
  cornerBonus: 50,
  maxMultiplier: 5,
  readyCentreS: 1.5,        // warm-up starts by standing in the middle (the shell calibrates here)
  readyDoneS: 0.7,
  readyIdleS: 30,
  gameoverLockS: 1.5,
  gameoverIdleS: 30,
  slowmoS: 0.15,            // the last moment of a save plays slower in the render loop
  slowmoScale: 0.35,
});

const { LEFT, RIGHT, UP, DOWN, START } = BUTTONS;

// ------------------------------------------------------------------ pure helpers

/** Seconds from the marker appearing to the ball arriving, for a round (1-based). Never under the floor. */
export function reactionWindow(round, scale = 1) {
  const s = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const level = Math.max(1, Math.floor(Number(round) || 1)) - 1;
  const base = Math.max(RULES.reactionFloorS, RULES.reactionStartS - RULES.reactionStepS * level);
  return Math.max(RULES.announceMinS, base * s);
}

/** Zone the keeper covers for a set of inputs. @returns {{col:0|1|2, row:0|1|2}} */
export function keeperZone(left, right, down, airborne) {
  const col = left && !right ? 0 : right && !left ? 2 : 1;
  const row = airborne ? 0 : down ? 2 : 1;
  return { col, row };
}

/** Rows a round may shoot at: round 1 middle only, round 2 adds high, round 3 on adds low. */
export function rowsForRound(round) {
  if (round <= 1) return [1];
  if (round === 2) return [0, 1];
  return [0, 1, 2];
}

export const isCorner = (col, row) => col !== 1 && row !== 1;
export const multiplierFor = (streak) => Math.max(1, Math.min(RULES.maxMultiplier, streak));
export const saveScore = (col, row, streak) =>
  (RULES.saveScore + (isCorner(col, row) ? RULES.cornerBonus : 0)) * multiplierFor(streak);

/**
 * The verdict on a shot at flight time `t` (seconds since the marker appeared; it arrives at `window`).
 * `colAt` / `rowAt` are the last flight times the keeper was seen in the shot's column / at its height
 * (-Infinity = never). Spans: a column, a squat or standing height counts from holdEarlyS before
 * arrival until `holdLate` after it; a jump counts from jumpSpanS before until jumpSpanS after.
 * @returns {'wait'|'save'|'goal'}   'wait' = not arrived, or a late answer is still allowed
 */
export function judgeShot(row, colAt, rowAt, window, t, holdLate = 0) {
  if (t < window) return 'wait';
  const colOk = colAt >= window - RULES.holdEarlyS;
  const rowOk = rowAt >= window - (row === 0 ? RULES.jumpSpanS : RULES.holdEarlyS);
  if (colOk && rowOk) return 'save';
  const colUntil = window + holdLate;
  const rowUntil = window + (row === 0 ? Math.max(RULES.jumpSpanS, holdLate) : holdLate);
  if ((!colOk && t >= colUntil) || (!rowOk && t >= rowUntil)) return 'goal';
  return 'wait';
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The striker: decides where each penalty goes. Deterministic for a seed.
 * A shot is { col, row, lean, honest }: lean -1 = his body leans to screen left, +1 right, 0 upright.
 */
export function createShooter(seed = 1) {
  let rand = mulberry32(seed);
  let recent = [];                                   // keys of the last two zones
  const pick = (n) => Math.floor(rand() * n);
  const side = () => (pick(2) ? 2 : 0);
  function shuffle(list) {
    for (let i = list.length - 1; i > 0; i--) {
      const j = pick(i + 1);
      const tmp = list[i]; list[i] = list[j]; list[j] = tmp;
    }
    return list;
  }
  /** Put a value matching `want` first, so a round opens with the move it introduces. */
  function lead(list, want) {
    const i = list.findIndex(want);
    if (i > 0) { const tmp = list[0]; list[0] = list[i]; list[i] = tmp; }
    return list;
  }
  function feint() {
    const lean = pick(2) ? 1 : -1;
    const toward = lean < 0 ? 0 : 2;
    const honest = rand() < RULES.feintHonest;
    const col = honest ? toward : (pick(2) ? 1 : 2 - toward);
    return { col, lean };
  }
  /** Never the same zone three times running. */
  function finish(col, row, lean) {
    const key = col * 3 + row;
    if (recent.length === 2 && recent[0] === key && recent[1] === key) col = (col + 1 + pick(2)) % 3;
    recent.push(col * 3 + row);
    if (recent.length > 2) recent.shift();
    return { col, row, lean, honest: lean === 0 ? true : col === (lean < 0 ? 0 : 2) };
  }

  /** The penalties of a round, in order. */
  function round(n) {
    const count = RULES.shotsPerRound;
    const shots = [];
    if (n >= RULES.feintFromRound) {
      for (let i = 0; i < count; i++) { const f = feint(); shots.push(finish(f.col, pick(3), f.lean)); }
      return shots;
    }
    let cols;
    let rows;
    if (n <= 1) {
      cols = lead(shuffle([0, 2, 1, side(), side()]), (c) => c !== 1);     // the opener asks for a step
      rows = [1, 1, 1, 1, 1];
    } else if (n === 2) {
      cols = [pick(3), pick(3), pick(3), pick(3), pick(3)];
      rows = lead(shuffle([0, 0, 1, 1, pick(2)]), (r) => r === 0);          // opens with a jump
    } else {
      cols = [pick(3), pick(3), pick(3), pick(3), pick(3)];
      rows = lead(shuffle([2, 2, 0, 1, pick(3)]), (r) => r === 2);          // opens with a squat
    }
    for (let i = 0; i < count; i++) shots.push(finish(cols[i], rows[i], 0));
    return shots;
  }

  /** One replacement penalty for a round (a retake after a pause). */
  function one(n) {
    if (n >= RULES.feintFromRound) { const f = feint(); return finish(f.col, pick(3), f.lean); }
    const rows = rowsForRound(n);
    return finish(pick(3), rows[pick(rows.length)], 0);
  }

  return {
    reset(s) { rand = mulberry32(s); recent = []; },
    round,
    one,
  };
}

// ------------------------------------------------------------------ the simulation

/**
 * @param {Object} deps
 * @param {{on:Function, isDown:Function}} deps.controller
 * @param {{seed?:number, reactionScale?:number, inputDelayMs?:number}} [deps.options]
 * @param {{get:()=>number, set:(n:number)=>void}} [deps.storage]   best score store
 * @param {()=>number} [deps.now]                                   event time stamps, ms
 */
export function createSim(deps) {
  const controller = deps.controller;
  const options = deps.options || {};
  const storage = deps.storage || { get: () => 0, set() {} };
  const now = deps.now || (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  const baseSeed = Number.isFinite(options.seed) ? options.seed >>> 0 : (Math.random() * 0xffffffff) >>> 0;
  const scale = Number.isFinite(options.reactionScale) && options.reactionScale > 0 ? options.reactionScale : 1;
  // Presses from a camera arrive late: a body in place as the ball arrives shows up this much after it.
  const holdLate = Math.max(0, Math.min(RULES.lateMaxS, (Number(options.inputDelayMs) || 0) / 1000));
  const shooter = createShooter(baseSeed);

  const TYPES = ['state', 'phase', 'score', 'save', 'goal', 'hit', 'gameover', 'fx'];
  const listeners = {};
  for (const type of TYPES) listeners[type] = new Set();
  function on(type, fn) {
    const set = listeners[type];
    if (!set) throw new Error(`Unknown event: ${type}`);
    set.add(fn);
    return () => set.delete(fn);
  }
  function emit(type, a, b) {
    for (const fn of [...listeners[type]]) {
      try { fn(a, b); } catch (err) { console.error(`[keeper] ${type} listener failed`, err); }
    }
  }
  const fx = (name, data) => emit('fx', name, data);

  const keeper = { col: 1, row: 1, squat: false, airborne: false, y: 0 };   // y: 0 on the line .. 1 at the top

  /** Everything a view needs. */
  const sim = {
    state: STATES.TITLE,
    phase: null,             // one of PHASES while playing (and remembered while paused), else null
    stateTime: 0,
    phaseTime: 0,
    clock: 0,
    keeper,
    round: 1,
    shotInRound: 0,          // 0..4
    faced: 0,                // penalties decided this run
    saves: 0,
    goals: 0,
    lives: RULES.goalsToLose,
    streak: 0,
    multiplier: 1,
    score: 0,
    best: 0,
    isBest: false,
    playMs: 0,
    history: [],             // this round so far: 'save' | 'goal'
    shot: null,              // { id, col, row, lean, honest, window, round, index }
    flightT: 0,              // seconds since the marker appeared
    arrived: false,          // the ball has reached the goal and a late answer is still being waited for
    result: null,            // { kind, col, row, points, corner, streak, multiplier }
    intro: null,             // { kind:'round'|'resume', round, adds:'steps'|'jump'|'squat'|'feint'|null }
    readyStep: 0,            // 0 middle, 1 left, 2 right, 3 jump, 4 squat, 5 done
    readyProgress: 0,
    lock: 0,
    pausedBy: null,
    timeScale: 1,            // the render loop multiplies its time step by this (slow motion)
    holdLate,
    on, step, pause, resume, snapshot, destroy,
  };

  let plan = [];
  let nextShotId = 1;
  let runIndex = 0;
  let colAt = -Infinity;
  let rowAt = -Infinity;
  let jumpT = 0;
  let jumpDur = RULES.jumpS;
  let jumpBuffered = false;
  let holdTimer = 0;
  let idle = 0;
  let pausedFrom = null;
  let heldByHost = false;
  let heldByPlayer = false;
  let destroyed = false;

  try { sim.best = Math.max(0, Math.floor(Number(storage.get()) || 0)); } catch { sim.best = 0; }

  // ---------------------------------------------------------------- keeper
  function readKeeper() {
    const zone = keeperZone(controller.isDown(LEFT), controller.isDown(RIGHT), controller.isDown(DOWN), keeper.airborne);
    keeper.col = zone.col;
    keeper.row = zone.row;
    keeper.squat = !keeper.airborne && zone.row === 2;
  }

  const active = () => sim.state === STATES.READY || sim.state === STATES.PLAYING;

  function jumpHeight() {
    if (!keeper.airborne) return 0;
    const edge = 0.28;
    const a = Math.min(jumpT / edge, (jumpDur - jumpT) / edge, 1);
    return a <= 0 ? 0 : Math.sin(a * Math.PI / 2);
  }

  // A jump is 0.8 s. With a camera the UP press comes a beat after the marker, and on the long early
  // windows that jump would be over before the ball arrived. So a jump that is up while a high shot is
  // on its way stays up until the ball is there: jumping at the marker is never "too early".
  function extendHang() {
    if (sim.phase !== PHASES.FLIGHT || sim.state !== STATES.PLAYING || !sim.shot || sim.shot.row !== 0 || !keeper.airborne) return;
    const want = jumpT + (sim.shot.window - sim.flightT) + RULES.hangAfterS;
    if (want > jumpDur) jumpDur = Math.min(want, RULES.hangMaxS);
  }

  function startJump() {
    keeper.airborne = true;
    jumpT = 0;
    jumpDur = RULES.jumpS;
    jumpBuffered = false;
    readKeeper();
    extendHang();
    keeper.y = jumpHeight();
    fx('jump');
    if (sim.state === STATES.READY && sim.readyStep === 3) confirmReady();
    observe();
  }

  function stepJump(dt) {
    if (!keeper.airborne) return;
    jumpT += dt;
    if (jumpT < jumpDur - 1e-9) { keeper.y = jumpHeight(); return; }
    keeper.airborne = false;
    keeper.y = 0;
    jumpT = 0;
    readKeeper();
    fx('land');
    if (jumpBuffered) {
      jumpBuffered = false;
      if (active()) startJump();
    }
  }

  /** Note where the keeper is right now, for the judging spans. */
  function observe() {
    if (sim.state !== STATES.PLAYING || sim.phase !== PHASES.FLIGHT || !sim.shot) return;
    if (keeper.col === sim.shot.col) colAt = sim.flightT;
    if (keeper.row === sim.shot.row) rowAt = sim.flightT;
  }

  // ---------------------------------------------------------------- input
  function onButtonDown(e) {
    idle = 0;
    const b = e.button;
    if (b === LEFT || b === RIGHT || b === DOWN) {
      const before = keeper.col;
      const squatBefore = keeper.squat;
      readKeeper();
      if (active()) {
        if (keeper.col !== before) fx('move', keeper.col);
        if (keeper.squat && !squatBefore) fx('squat');
      }
      observe();
      return;
    }
    if (b === UP) {
      if (!active()) return;
      if (!keeper.airborne) startJump();
      else if (jumpT >= jumpDur - RULES.jumpBufferS) jumpBuffered = true;
      return;
    }
    if (b !== START) return;
    if (sim.state === STATES.TITLE) { fx('ui_start'); enter(STATES.READY); }
    else if (sim.state === STATES.READY) { fx('ui_start'); startRun(); }                   // skips the warm-up
    else if (sim.state === STATES.GAMEOVER && sim.lock <= 0) { fx('ui_start'); startRun(); }
    // START during play is the pause button; START again carries on (ruling 12).
    else if (sim.state === STATES.PLAYING) { heldByPlayer = true; fx('pause'); applyPause(); }
    else if (sim.state === STATES.PAUSED && heldByPlayer) { heldByPlayer = false; fx('ui_start'); applyPause(); }
  }

  function onButtonUp(e) {
    const b = e.button;
    if (b !== LEFT && b !== RIGHT && b !== DOWN) return;
    const before = keeper.col;
    readKeeper();
    if (active() && keeper.col !== before) fx('move', keeper.col);
    observe();
  }

  const unsubscribe = [controller.on('buttondown', onButtonDown), controller.on('buttonup', onButtonUp)];
  readKeeper();

  // ---------------------------------------------------------------- states and phases
  function enter(state) {
    const prev = sim.state;
    sim.state = state;
    sim.stateTime = 0;
    idle = 0;
    holdTimer = 0;
    if (state === STATES.TITLE) { sim.phase = null; sim.shot = null; sim.result = null; sim.intro = null; }
    if (state === STATES.READY) { sim.phase = null; sim.shot = null; sim.result = null; sim.intro = null; sim.readyStep = 0; sim.readyProgress = 0; }
    if (state === STATES.GAMEOVER) { sim.phase = null; sim.lock = RULES.gameoverLockS; }
    emit('state', { state, prev, t: now(), pausedBy: state === STATES.PAUSED ? sim.pausedBy : null, phase: sim.phase });
  }

  function setPhase(phase) {
    const prev = sim.phase;
    sim.phase = phase;
    sim.phaseTime = 0;
    emit('phase', { phase, prev, t: now(), round: sim.round, shot: sim.shotInRound });
  }

  function emitScore() {
    emit('score', {
      score: sim.score, saves: sim.saves, goals: sim.goals, lives: sim.lives,
      streak: sim.streak, multiplier: sim.multiplier, round: sim.round,
    });
  }

  function addsOf(round) {
    return round === 1 ? 'steps' : round === 2 ? 'jump' : round === 3 ? 'squat' : round === RULES.feintFromRound ? 'feint' : null;
  }

  function startRun() {
    runIndex += 1;
    shooter.reset((baseSeed + Math.imul(runIndex - 1, 0x9e3779b1)) >>> 0);
    sim.round = 1;
    sim.shotInRound = 0;
    sim.faced = 0;
    sim.saves = 0;
    sim.goals = 0;
    sim.lives = RULES.goalsToLose;
    sim.streak = 0;
    sim.multiplier = 1;
    sim.score = 0;
    sim.isBest = false;
    sim.playMs = 0;
    sim.history = [];
    sim.shot = null;
    sim.result = null;
    sim.arrived = false;
    heldByPlayer = false;
    plan = shooter.round(1);
    sim.phase = null;
    sim.intro = { kind: 'round', round: 1, adds: addsOf(1) };
    enter(STATES.PLAYING);
    setPhase(PHASES.INTRO);
    fx('round_intro', sim.round);
    emitScore();
  }

  function beginIntro(kind) {
    sim.intro = { kind, round: sim.round, adds: kind === 'round' ? addsOf(sim.round) : null };
    sim.result = null;
    sim.arrived = false;
    setPhase(PHASES.INTRO);
    if (kind === 'round') fx('round_intro', sim.round);
  }

  function beginRunup() {
    const base = plan[sim.shotInRound];
    sim.shot = {
      id: nextShotId++, col: base.col, row: base.row, lean: base.lean, honest: base.honest,
      window: reactionWindow(sim.round, scale), round: sim.round, index: sim.shotInRound,
    };
    sim.result = null;
    sim.intro = null;
    sim.flightT = 0;
    sim.arrived = false;
    setPhase(PHASES.RUNUP);
    fx('whistle', sim.shot);
  }

  /** The kick: the marker appears, the ball is on its way. */
  function kick() {
    sim.flightT = 0;
    sim.arrived = false;
    colAt = -Infinity;
    rowAt = -Infinity;
    setPhase(PHASES.FLIGHT);
    fx('kick', sim.shot);
    extendHang();
    observe();
  }

  function decide(kind) {
    const shot = sim.shot;
    sim.faced += 1;
    sim.arrived = true;
    sim.history.push(kind);
    if (kind === 'save') {
      sim.saves += 1;
      sim.streak += 1;
      sim.multiplier = multiplierFor(sim.streak);
      const points = saveScore(shot.col, shot.row, sim.streak);
      sim.score += points;
      sim.result = { kind, col: shot.col, row: shot.row, points, corner: isCorner(shot.col, shot.row), streak: sim.streak, multiplier: sim.multiplier };
      setPhase(PHASES.RESULT);
      fx('save', sim.result);
      emit('save', { col: shot.col, row: shot.row, points, corner: sim.result.corner, streak: sim.streak, multiplier: sim.multiplier, score: sim.score, t: now() });
    } else {
      sim.goals += 1;
      sim.lives = Math.max(0, RULES.goalsToLose - sim.goals);
      sim.streak = 0;
      sim.multiplier = 1;
      sim.result = { kind, col: shot.col, row: shot.row, points: 0, corner: isCorner(shot.col, shot.row), streak: 0, multiplier: 1 };
      setPhase(PHASES.RESULT);
      fx('goal', sim.result);
      emit('goal', { col: shot.col, row: shot.row, goals: sim.goals, lives: sim.lives, t: now() });
      emit('hit', { lives: sim.lives, obstacle: 'goal', col: shot.col, row: shot.row, t: now() });
    }
    emitScore();
  }

  /** After the result: the next penalty, the next round, or the end. */
  function afterResult(resumed) {
    if (sim.goals >= RULES.goalsToLose) { gameOver(); return; }
    sim.shotInRound += 1;
    if (sim.shotInRound >= RULES.shotsPerRound) {
      sim.round += 1;
      sim.shotInRound = 0;
      sim.history = [];
      plan = shooter.round(sim.round);
      fx('round_up', sim.round);
      emitScore();
      beginIntro('round');
    } else if (resumed) {
      beginIntro('resume');
    } else {
      beginRunup();
    }
  }

  function gameOver() {
    sim.isBest = sim.score > sim.best;
    if (sim.isBest) {
      sim.best = sim.score;
      try { storage.set(sim.best); } catch { /* storage may be unavailable */ }
    }
    enter(STATES.GAMEOVER);
    fx(sim.isBest ? 'new_best' : 'game_over');
    emitScore();
    emit('gameover', {
      score: sim.score, best: sim.best, isBest: sim.isBest, durationMs: Math.round(sim.playMs),
      saves: sim.saves, goals: sim.goals, round: sim.round, faced: sim.faced,
    });
  }

  // ---------------------------------------------------------------- warm-up
  function confirmReady() {
    sim.readyStep += 1;
    sim.readyProgress = 0;
    holdTimer = 0;
    idle = 0;
    fx(sim.readyStep >= 5 ? 'warmup_done' : 'prompt_ok');
  }

  function stepReady(dt) {
    switch (sim.readyStep) {
      case 0: {
        const still = keeper.col === 1 && keeper.row === 1;
        holdTimer = still ? holdTimer + dt : 0;
        sim.readyProgress = Math.min(1, holdTimer / RULES.readyCentreS);
        if (holdTimer >= RULES.readyCentreS) confirmReady();
        break;
      }
      case 1: if (keeper.col === 0) confirmReady(); break;
      case 2: if (keeper.col === 2) confirmReady(); break;
      case 3: break;                                              // waits for a jump: see startJump
      case 4: if (keeper.squat) confirmReady(); break;
      default:
        holdTimer += dt;
        sim.readyProgress = Math.min(1, holdTimer / RULES.readyDoneS);
        if (holdTimer >= RULES.readyDoneS) startRun();
    }
    if (sim.state === STATES.READY && idle >= RULES.readyIdleS) enter(STATES.TITLE);
  }

  // ---------------------------------------------------------------- step
  /** Advance by dt seconds. Keep dt at or below 1/30 s; the caller sub-steps. */
  function step(dt) {
    if (destroyed || !(dt > 0)) return;
    sim.clock += dt;
    sim.stateTime += dt;
    idle += dt;
    sim.timeScale = 1;
    if (sim.state === STATES.PAUSED) return;                       // everything is frozen, the jump too

    stepJump(dt);
    readKeeper();

    switch (sim.state) {
      case STATES.READY:
        stepReady(dt);
        break;

      case STATES.PLAYING:
        sim.playMs += dt * 1000;
        sim.phaseTime += dt;
        stepPhase(dt);
        break;

      case STATES.GAMEOVER:
        if (sim.lock > 0) sim.lock -= dt;
        if (idle >= RULES.gameoverIdleS) enter(STATES.TITLE);
        break;
    }
  }

  function stepPhase(dt) {
    switch (sim.phase) {
      case PHASES.INTRO: {
        const need = sim.intro && sim.intro.kind === 'resume' ? RULES.resumeIntroS : RULES.introS;
        if (sim.phaseTime >= need) beginRunup();
        break;
      }
      case PHASES.RUNUP:
        if (sim.phaseTime >= RULES.runupS) kick();
        break;

      case PHASES.FLIGHT: {
        const shot = sim.shot;
        sim.flightT += dt;
        extendHang();
        observe();
        const verdict = judgeShot(shot.row, colAt, rowAt, shot.window, sim.flightT, holdLate);
        if (verdict !== 'wait') { decide(verdict); break; }
        sim.arrived = sim.flightT >= shot.window;
        // Slow motion for the last moment before a save that is about to happen.
        const left = shot.window - sim.flightT;
        if (left > 0 && left <= RULES.slowmoS && keeper.col === shot.col && keeper.row === shot.row) sim.timeScale = RULES.slowmoScale;
        break;
      }
      case PHASES.RESULT:
        if (sim.phaseTime >= RULES.resultS) afterResult(false);
        break;
    }
  }

  // ---------------------------------------------------------------- pause
  // Two independent holds: the host's (pause/resume from outside) and the player's (START during play).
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
      pausedFrom = sim.state;
      sim.pausedBy = by;
      enter(STATES.PAUSED);
      return;
    }
    sim.pausedBy = by;
    if (want || sim.state !== STATES.PAUSED) return;
    const from = pausedFrom;
    pausedFrom = null;
    readKeeper();
    if (from !== STATES.PLAYING) {
      // title, warm-up and game over carry on where they were
      const prev = sim.state;
      sim.state = from;
      sim.stateTime = 0;
      idle = 0;
      if (from === STATES.GAMEOVER) sim.lock = Math.max(sim.lock, 0.5);
      emit('state', { state: from, prev, t: now(), pausedBy: null, phase: sim.phase });
      return;
    }
    // Play carries on with a short "get ready", and an interrupted penalty is taken again from the
    // run-up. One whose marker was already showing gets a new target, so a pause is never a peek.
    const phase = sim.phase;
    enter(STATES.PLAYING);
    if (phase === PHASES.RESULT) { afterResult(true); return; }
    if (phase === PHASES.FLIGHT) plan[sim.shotInRound] = shooter.one(sim.round);
    if (phase === PHASES.INTRO && sim.intro && sim.intro.kind === 'round') beginIntro('round');
    else beginIntro('resume');
  }

  // ---------------------------------------------------------------- debug
  function snapshot() {
    const s = sim.shot;
    return {
      state: sim.state, phase: sim.phase, pausedBy: sim.pausedBy,
      round: sim.round, shotInRound: sim.shotInRound, faced: sim.faced,
      saves: sim.saves, goals: sim.goals, lives: sim.lives, streak: sim.streak, multiplier: sim.multiplier,
      score: sim.score, best: sim.best, isBest: sim.isBest,
      keeper: { col: keeper.col, row: keeper.row, squat: keeper.squat, airborne: keeper.airborne, y: keeper.y },
      shot: s ? { id: s.id, col: s.col, row: s.row, lean: s.lean, honest: s.honest, window: s.window } : null,
      flightT: sim.flightT, toArrival: s && sim.phase === PHASES.FLIGHT ? s.window - sim.flightT : null,
      arrived: sim.arrived, result: sim.result ? { ...sim.result } : null, history: sim.history.slice(),
      intro: sim.intro ? { ...sim.intro } : null, phaseTime: sim.phaseTime, stateTime: sim.stateTime,
      readyStep: sim.readyStep, lock: Math.max(0, sim.lock), clock: sim.clock, holdLate,
    };
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    for (const off of unsubscribe) off();
    for (const key of Object.keys(listeners)) listeners[key].clear();
  }

  return sim;
}
