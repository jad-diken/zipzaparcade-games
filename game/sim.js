// Sidestep Ruins: game rules. Pure logic: no Three.js, no DOM, no timers. It reads the universal
// controller (on / isDown) and is advanced only by step(dt), so it can be driven by a render loop,
// by the debug hook, or by a Node test. Views read its public fields every frame.
import { BUTTONS } from '../controller/controller.js';
import { createSpawner, rampSpeed, SPAWN_AHEAD } from './spawner.js';

export const STATES = Object.freeze({
  TITLE: 'title', READY: 'ready', COUNTDOWN: 'countdown', PLAYING: 'playing',
  HIT: 'hit', GAMEOVER: 'gameover', PAUSED: 'paused',
});

export const RULES = Object.freeze({
  lives: 3,
  idleSpeed: 4,             // m/s on title and warm-up
  dwellS: 1.0,              // LEFT or RIGHT held this long = START
  readyCentreS: 1.5,
  readyBackS: 0.5,
  readyIdleS: 20,
  beatS: 0.7,               // countdown beat
  countdownS: 2.1,
  hitS: 0.8,
  hitFreezeS: 0.08,
  hitSlow: 0.4,             // world speed factor during the hit state
  afterHitSlow: 0.6,        // then this, recovering to 1 over recoverS
  recoverS: 2.0,
  invulnS: 1.5,
  hitWindow: 0.5,           // metres either side of the runner
  gemWindow: 0.6,
  gemScore: 50,
  removeZ: 6,
  knockS: 0.6,
  gameoverLockS: 1.5,
  gameoverIdleS: 30,
  speedUpEveryS: 15,
  scoreEventS: 0.1,
  jumpS: 0.9,               // seconds in the air: a fixed arc, however long UP is held
  jumpPeak: 1.6,            // metres at the top
  jumpBufferS: 0.15,        // UP pressed this close to landing jumps again on landing
  bumpClear: 0.3,           // a bump hits a runner whose feet are below this height
  jumpCueLeadS: 1.3,        // the jump prompt comes up this long before a bump: advice, not the press window
  jumpEarlyS: 0.6,          // UP pressed up to this long before the press window opens is held until it opens
});

// The part of the arc that is above bumpClear, in seconds after take-off.
const CLEAR_U = (1 - Math.sqrt(1 - RULES.bumpClear / RULES.jumpPeak)) / 2;
export const JUMP_CLEAR_FROM = CLEAR_U * RULES.jumpS;
export const JUMP_CLEAR_TO = (1 - CLEAR_U) * RULES.jumpS;

/** Height of the runner, metres above the floor, `s` seconds after take-off. */
export function jumpHeight(s) {
  if (!(s > 0) || s >= RULES.jumpS) return 0;
  const u = s / RULES.jumpS;
  return 4 * RULES.jumpPeak * u * (1 - u);
}

/**
 * When UP can be pressed and still clear a bump at world speed `speed` (m/s): seconds before the bump
 * is level with the runner. The runner has to be above bumpClear for the whole hit window.
 * @returns {{earliest:number, latest:number, width:number}}
 */
export function jumpWindow(speed) {
  const half = RULES.hitWindow / speed;
  const earliest = JUMP_CLEAR_TO - half;
  const latest = JUMP_CLEAR_FROM + half;
  return { earliest, latest, width: earliest - latest };
}

const LEFT = BUTTONS.LEFT;
const RIGHT = BUTTONS.RIGHT;
const START = BUTTONS.START;
const UP = BUTTONS.UP;
const CUE_MARGIN_S = 0.03;  // the jump prompt keeps this far inside the real press window

/**
 * @param {Object} deps
 * @param {{on:Function, isDown:Function}} deps.controller
 * @param {{seed?:number, reactionScale?:number}} [deps.options]
 * @param {{get:()=>number, set:(n:number)=>void}} [deps.storage]   best score store
 * @param {()=>number} [deps.now]                                   event time stamps, ms
 * @param {{rowAdded?:Function, rowRemoved?:Function, gemAdded?:Function, gemRemoved?:Function}} [deps.hooks]
 */
export function createSim(deps) {
  const controller = deps.controller;
  const options = deps.options || {};
  const storage = deps.storage || { get: () => 0, set() {} };
  const now = deps.now || (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  const hooks = deps.hooks || {};
  const baseSeed = Number.isFinite(options.seed) ? options.seed >>> 0 : (Math.random() * 0xffffffff) >>> 0;
  const spawner = createSpawner({ seed: baseSeed, reactionScale: options.reactionScale });

  const listeners = { state: new Set(), score: new Set(), hit: new Set(), gameover: new Set(), fx: new Set() };
  function on(type, fn) {
    const set = listeners[type];
    if (!set) throw new Error(`Unknown event: ${type}`);
    set.add(fn);
    return () => set.delete(fn);
  }
  function emit(type, a, b) {
    for (const fn of listeners[type]) {
      try { fn(a, b); } catch (err) { console.error(`[game] ${type} listener failed`, err); }
    }
  }
  const fx = (name, data) => emit('fx', name, data);

  /** Everything a view needs. Views read, never write. */
  const sim = {
    state: STATES.TITLE,
    stateTime: 0,            // seconds in the current state
    clock: 0,                // seconds simulated in total
    lane: 1,                 // logical lane, 0 | 1 | 2
    lives: RULES.lives,
    score: 0,
    distance: 0,             // metres run this run
    gems: 0,
    best: 0,
    isBest: false,
    t: 0,                    // seconds of play since GO (advances only while playing)
    playMs: 0,               // real duration of the run, hit time included
    speed: RULES.idleSpeed,  // world speed right now, m/s
    scroll: 0,               // metres the corridor has scrolled since start (for textures)
    slow: 1,                 // speed factor after a hit
    invuln: 0,               // seconds of invulnerability left
    streak: 0,               // gems collected in a row
    rows: [],                // active rows: { id, z, type, lanes, mask, knocked, knockT, knockDir, view, ... }
    gemList: [],             // active gems: { id, lane, z, dist, view }
    beat: -1,                // countdown beat 0, 1, 2
    goTime: 0,               // seconds left to show GO
    y: 0,                    // metres the runner's feet are above the floor
    airborne: false,         // a jump is in progress
    jumpCue: false,          // show the jump prompt: a bump is next and about 1.3 s away or closer
    jumpNow: false,          // a bump is next and a jump pressed right now would clear it
    readyStep: 0,            // 0 centre, 1 left, 2 right, 3 centre again, 4 jump
    readyProgress: 0,        // 0..1 of the current hold step
    dwell: 0,                // 0..1 of the start dwell
    lock: 0,                 // seconds of input lock left on game over
    runActive: false,        // a run is in progress (GO happened, hearts left)
    resuming: false,         // the current countdown resumes a paused run
    runIndex: 0,
    lastHitType: null,
    pausedBy: null,          // 'player' (START during a run), 'host' (pause() from outside) or null
    on, step, pause, resume, snapshot, destroy,
  };

  let nextId = 1;
  let dwellNeedsCentre = false;
  let idle = 0;
  let holdTimer = 0;
  let scoreTimer = 0;
  let speedUpMark = 0;
  let pausedFrom = null;
  let heldByHost = false;      // pause() was called from outside (for example the player left the picture)
  let heldByPlayer = false;    // the player pressed START during a run
  let destroyed = false;
  let jumpT = 0;               // seconds since take-off
  let jumpBuffered = false;
  let jumpHeld = false;           // an early press waiting for the press window (see pressIsEarly)

  try { sim.best = Math.max(0, Math.floor(Number(storage.get()) || 0)); } catch { sim.best = 0; }

  // ---------------------------------------------------------------- input
  function readLane() {
    const l = controller.isDown(LEFT);
    const r = controller.isDown(RIGHT);
    return l && !r ? 0 : r && !l ? 2 : 1;
  }

  function onLaneInput() {
    idle = 0;
    const lane = readLane();
    if (lane === sim.lane) return;
    sim.lane = lane;
    sim.dwell = 0;
    holdTimer = 0;
    if (sim.state !== STATES.PAUSED) fx('lane_swish', lane);
    // The logical lane changes on the event itself, so a step into a row that is already
    // level with the runner is a hit on the same frame.
    if (sim.state === STATES.PLAYING && sim.invuln <= 0) {
      for (let i = 0; i < sim.rows.length; i++) {
        const row = sim.rows[i];
        if (!row.done && Math.abs(row.z) <= RULES.hitWindow && (row.mask & (1 << lane))) { hit(row); break; }
      }
    }
  }

  // Jump: only the press matters. It works while playing and in the warm-up, and only from the ground;
  // a press just before landing is remembered and fires on landing.
  const canJump = () => sim.state === STATES.PLAYING || sim.state === STATES.READY;

  function startJump() {
    sim.airborne = true;
    sim.y = 0;
    jumpT = 0;
    jumpBuffered = false;
    fx('jump');
    if (sim.state === STATES.READY && sim.readyStep === 4) { fx('prompt_ok'); startRun(); }
  }

  function onJumpInput() {
    idle = 0;
    if (!canJump()) return;
    if (!sim.airborne && pressIsEarly()) { jumpHeld = true; return; }
    if (!sim.airborne) startJump();
    else if (jumpT >= RULES.jumpS - RULES.jumpBufferS) jumpBuffered = true;
  }

  /** Seconds until the next bump is level with the runner, or -1 when the next row is not a bump. */
  function nextBumpAway() {
    if (sim.state !== STATES.PLAYING || !(sim.speed > 0.5)) return -1;
    for (let i = 0; i < sim.rows.length; i++) {
      const row = sim.rows[i];
      if (row.done) continue;
      return row.jump ? -row.z / sim.speed : -1;
    }
    return -1;
  }

  // A jump made as soon as the prompt appears would land on the bump. The player did the right thing, a
  // little soon, so the press is kept and the jump starts when the press window opens (at most jumpEarlyS later).
  function pressIsEarly() {
    const away = nextBumpAway();
    if (away < 0) return false;
    const opens = JUMP_CLEAR_TO - RULES.hitWindow / sim.speed - 0.03;
    return away > opens && away <= opens + RULES.jumpEarlyS;
  }

  function stepHeldJump() {
    if (!jumpHeld) return;
    if (sim.state !== STATES.PLAYING) { jumpHeld = false; return; }
    if (sim.airborne || pressIsEarly()) return;
    jumpHeld = false;
    startJump();
  }

  function stepJump(dt) {
    stepHeldJump();
    if (!sim.airborne) return;
    jumpT += dt;
    if (jumpT < RULES.jumpS - 1e-9) { sim.y = jumpHeight(jumpT); return; }
    sim.airborne = false;
    sim.y = 0;
    jumpT = 0;
    fx('land');
    if (jumpBuffered) {
      jumpBuffered = false;
      if (canJump()) startJump();
    }
  }

  function onButtonDown(e) {
    if (e.button === LEFT || e.button === RIGHT) { onLaneInput(); return; }
    if (e.button === UP) { onJumpInput(); return; }
    if (e.button !== START) return;
    idle = 0;
    if (sim.state === STATES.TITLE) { fx('ui_start'); enter(STATES.READY); }
    else if (sim.state === STATES.READY) { fx('ui_start'); startRun(); }
    else if (sim.state === STATES.GAMEOVER && sim.lock <= 0) { fx('ui_start'); startRun(); }
    // START during a run is the pause button; START again carries on (through the countdown).
    else if (sim.state === STATES.PLAYING) { heldByPlayer = true; fx('prompt_ok'); applyPause(); }
    else if (sim.state === STATES.PAUSED && heldByPlayer) { heldByPlayer = false; fx('ui_start'); applyPause(); }
    // START is ignored while counting down, during a hit, and while the host holds the game.
  }

  function onButtonUp(e) {
    if (e.button === LEFT || e.button === RIGHT) onLaneInput();
  }

  const unsubscribe = [controller.on('buttondown', onButtonDown), controller.on('buttonup', onButtonUp)];
  sim.lane = readLane();

  // ---------------------------------------------------------------- state changes
  function enter(state) {
    const prev = sim.state;
    sim.state = state;
    sim.stateTime = 0;
    sim.dwell = 0;
    holdTimer = 0;
    idle = 0;
    if (state === STATES.TITLE) { clearWorld(); sim.runActive = false; }
    if (state === STATES.READY) { clearWorld(); sim.runActive = false; sim.readyStep = 0; sim.readyProgress = 0; }
    if (state === STATES.COUNTDOWN) { sim.beat = -1; }
    if (state === STATES.GAMEOVER) { sim.lock = RULES.gameoverLockS; dwellNeedsCentre = true; }
    emit('state', { state, prev, t: now(), pausedBy: state === STATES.PAUSED ? sim.pausedBy : null });
  }

  function clearWorld() {
    for (let i = 0; i < sim.rows.length; i++) if (hooks.rowRemoved) hooks.rowRemoved(sim.rows[i]);
    for (let i = 0; i < sim.gemList.length; i++) if (hooks.gemRemoved) hooks.gemRemoved(sim.gemList[i]);
    sim.rows.length = 0;
    sim.gemList.length = 0;
  }

  /** Fresh run: reset everything and count down. */
  function startRun() {
    clearWorld();
    sim.runIndex += 1;
    spawner.reset((baseSeed + Math.imul(sim.runIndex - 1, 0x9e3779b1)) >>> 0);
    sim.lives = RULES.lives;
    sim.score = 0;
    sim.distance = 0;
    sim.gems = 0;
    sim.t = 0;
    sim.playMs = 0;
    sim.slow = 1;
    sim.invuln = 0;
    sim.streak = 0;
    sim.isBest = false;
    sim.goTime = 0;
    sim.runActive = false;
    sim.resuming = false;
    sim.lastHitType = null;
    scoreTimer = 0;
    speedUpMark = 0;
    enter(STATES.COUNTDOWN);
    emitScore();
  }

  function emitScore() {
    emit('score', { score: sim.score, distance: sim.distance, gems: sim.gems, lives: sim.lives, speed: sim.speed });
  }

  function hit(row) {
    row.done = true;
    row.hit = true;
    row.knocked = true;
    row.knockT = 0;
    row.knockDir = sim.lane === 0 ? -1 : sim.lane === 2 ? 1 : (row.id % 2 ? 1 : -1);
    sim.lives -= 1;
    sim.invuln = RULES.invulnS;
    sim.streak = 0;
    sim.lastHitType = row.type;
    fx('hit_thud', row);
    fx('heart_lost', sim.lives);
    enter(STATES.HIT);
    emit('hit', { lives: sim.lives, obstacle: row.type, lanes: row.jump ? [0, 1, 2] : row.lanes.slice(), t: now() });
    emitScore();
  }

  function gameOver() {
    sim.runActive = false;
    sim.score = Math.floor(sim.distance) + RULES.gemScore * sim.gems;
    sim.isBest = sim.score > sim.best;
    if (sim.isBest) {
      sim.best = sim.score;
      try { storage.set(sim.best); } catch { /* storage may be unavailable */ }
    }
    enter(STATES.GAMEOVER);
    fx(sim.isBest ? 'new_best' : 'game_over');
    emitScore();
    emit('gameover', {
      score: sim.score, distance: sim.distance, gems: sim.gems,
      durationMs: Math.round(sim.playMs), best: sim.best, isBest: sim.isBest,
    });
  }

  // ---------------------------------------------------------------- world
  function addRow(spawned) {
    const row = spawned;
    row.id = nextId++;
    row.z = sim.distance - row.dist;
    row.done = false;         // collision or pass already resolved
    row.hit = false;
    row.knocked = false;
    row.knockT = 0;
    row.knockDir = 1;
    row.view = null;
    sim.rows.push(row);
    if (hooks.rowAdded) hooks.rowAdded(row);
    for (let i = 0; i < row.gems.length; i++) {
      const gem = row.gems[i];
      gem.id = nextId++;
      gem.z = sim.distance - gem.dist;
      gem.age = 0;
      gem.view = null;
      sim.gemList.push(gem);
      if (hooks.gemAdded) hooks.gemAdded(gem);
    }
  }

  function advance(dt, realDt) {
    const d0 = sim.distance;
    const d1 = d0 + sim.speed * dt;
    sim.distance = d1;
    if (sim.runActive) spawner.poll(sim.t, d1, addRow);

    const rows = sim.rows;
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i];
      const z0 = d0 - row.dist;
      const z1 = d1 - row.dist;
      row.z = z1;
      if (row.knocked) row.knockT += realDt;
      if (!row.done && z1 >= -RULES.hitWindow && z0 <= RULES.hitWindow) {
        // A bump is cleared by height, in any lane. Everything else is tall: only the lane counts.
        const touching = row.jump ? sim.y < RULES.bumpClear : (row.mask & (1 << sim.lane)) !== 0;
        if (sim.state === STATES.PLAYING && sim.invuln <= 0 && touching) hit(row);
      }
      if (!row.done && z1 > RULES.hitWindow) {
        row.done = true;
        const lane = sim.lane;
        if (row.jump) {
          if (sim.airborne) fx('bump_cleared', row);
        } else if ((lane > 0 && (row.mask & (1 << (lane - 1)))) || (lane < 2 && (row.mask & (1 << (lane + 1))))) {
          fx('near_miss_whoosh', row);
        }
      }
      if (z1 > RULES.removeZ || (row.knocked && row.knockT > RULES.knockS)) {
        rows.splice(i, 1);
        if (hooks.rowRemoved) hooks.rowRemoved(row);
      }
    }

    const gems = sim.gemList;
    for (let i = gems.length - 1; i >= 0; i--) {
      const gem = gems[i];
      const z0 = d0 - gem.dist;
      const z1 = d1 - gem.dist;
      gem.z = z1;
      gem.age += realDt;
      let remove = false;
      if (z1 >= -RULES.gemWindow && z0 <= RULES.gemWindow && gem.lane === sim.lane) {
        sim.gems += 1;
        sim.streak += 1;
        fx('gem_ping', gem);
        remove = true;
      } else if (z1 > RULES.gemWindow && !gem.missed) {
        gem.missed = true;
        sim.streak = 0;
      }
      if (remove || z1 > RULES.removeZ) {
        gems.splice(i, 1);
        if (hooks.gemRemoved) hooks.gemRemoved(gem);
      }
    }
    // The corridor coasts to a stop after the last heart; those metres do not count.
    if (sim.state !== STATES.GAMEOVER) sim.score = Math.floor(sim.distance) + RULES.gemScore * sim.gems;
  }

  // ---------------------------------------------------------------- step
  /** Advance the simulation by dt seconds. Keep dt at or below 1/30 s; the caller sub-steps. */
  function step(dt) {
    if (destroyed || !(dt > 0)) return;
    sim.clock += dt;
    sim.stateTime += dt;
    idle += dt;
    if (sim.goTime > 0) sim.goTime -= dt;
    // The arc is frozen with the world: while paused and while counting back in after a pause.
    if (sim.state !== STATES.PAUSED && !(sim.state === STATES.COUNTDOWN && sim.resuming)) stepJump(dt);

    switch (sim.state) {
      case STATES.TITLE:
        sim.speed = RULES.idleSpeed;
        if (stepDwell(dt)) { fx('ui_start'); enter(STATES.READY); }
        break;

      case STATES.READY:
        sim.speed = RULES.idleSpeed;
        stepReady(dt);
        break;

      case STATES.COUNTDOWN: {
        sim.speed = sim.resuming ? 0 : RULES.idleSpeed;
        const beat = Math.min(2, Math.floor(sim.stateTime / RULES.beatS));
        if (beat !== sim.beat) { sim.beat = beat; fx('count_beep', beat); }
        if (sim.stateTime >= RULES.countdownS) {
          if (sim.resuming) sim.invuln = Math.max(sim.invuln, 0.5);
          sim.resuming = false;
          sim.runActive = true;
          sim.goTime = RULES.beatS;
          fx('count_go');
          enter(STATES.PLAYING);
        }
        break;
      }

      case STATES.PLAYING:
        sim.t += dt;
        sim.playMs += dt * 1000;
        if (sim.invuln > 0) sim.invuln -= dt;
        if (sim.slow < 1) sim.slow = Math.min(1, sim.slow + ((1 - RULES.afterHitSlow) / RULES.recoverS) * dt);
        sim.speed = rampSpeed(sim.t) * sim.slow;
        if (sim.t < 76 && sim.t >= speedUpMark + RULES.speedUpEveryS) {
          speedUpMark += RULES.speedUpEveryS;
          fx('speed_up');
        }
        advance(dt, dt);
        stepScore(dt);
        break;

      case STATES.HIT:
        sim.playMs += dt * 1000;
        if (sim.invuln > 0) sim.invuln -= dt;
        sim.speed = sim.stateTime < RULES.hitFreezeS ? 0 : rampSpeed(sim.t) * RULES.hitSlow;
        advance(dt, dt);
        stepScore(dt);
        if (sim.state === STATES.HIT && sim.stateTime >= RULES.hitS) {
          if (sim.lives > 0) { sim.slow = RULES.afterHitSlow; enter(STATES.PLAYING); }
          else gameOver();
        }
        break;

      case STATES.GAMEOVER:
        sim.speed = Math.max(0, sim.speed - 6 * dt);
        advance(dt, dt);
        if (sim.lock > 0) {
          sim.lock -= dt;
        } else {
          // A side lane still held from the run does not count: the dwell needs a fresh step.
          if (dwellNeedsCentre && sim.lane === 1) dwellNeedsCentre = false;
          if (!dwellNeedsCentre && stepDwell(dt)) { fx('ui_start'); startRun(); break; }
        }
        if (idle >= RULES.gameoverIdleS) enter(STATES.TITLE);
        break;

      case STATES.PAUSED:
        sim.speed = 0;
        break;
    }
    sim.scroll += sim.speed * dt;
    updateJumpCue();
  }

  // The prompt (jumpCue) is advice and comes up early, so there is time to see it and get off the ground;
  // jumpNow is the strict answer, kept a little inside the real press window. Both end when it is too late.
  function updateJumpCue() {
    sim.jumpCue = false;
    sim.jumpNow = false;
    if (sim.state !== STATES.PLAYING || sim.airborne || !(sim.speed > 0.5)) return;
    const rows = sim.rows;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (row.done) continue;
      if (!row.jump) return;                             // rows are in order: the next one is tall
      const away = -row.z / sim.speed;                   // seconds until it is level with the runner
      const half = RULES.hitWindow / sim.speed;
      const notTooLate = away >= JUMP_CLEAR_FROM + half + CUE_MARGIN_S;
      sim.jumpNow = notTooLate && away <= JUMP_CLEAR_TO - half - CUE_MARGIN_S;
      sim.jumpCue = notTooLate && away <= RULES.jumpCueLeadS;
      return;
    }
  }

  function stepDwell(dt) {
    if (sim.lane === 1) { sim.dwell = 0; return false; }
    sim.dwell = Math.min(1, sim.dwell + dt / RULES.dwellS);
    return sim.dwell >= 1;
  }

  function stepReady(dt) {
    const lane = sim.lane;
    if (sim.readyStep === 4) {
      sim.readyProgress = 0;                             // waits for a jump: see startJump
    } else if (sim.readyStep === 0 || sim.readyStep === 3) {
      const need = sim.readyStep === 0 ? RULES.readyCentreS : RULES.readyBackS;
      holdTimer = lane === 1 ? holdTimer + dt : 0;
      sim.readyProgress = Math.min(1, holdTimer / need);
      if (holdTimer >= need) {
        holdTimer = 0;
        sim.readyProgress = 0;
        idle = 0;
        fx('prompt_ok');
        sim.readyStep = sim.readyStep === 3 ? 4 : 1;
      }
    } else {
      sim.readyProgress = 0;
      if (lane === (sim.readyStep === 1 ? 0 : 2)) {
        sim.readyStep += 1;
        holdTimer = 0;
        idle = 0;
        fx('prompt_ok');
      }
    }
    if (idle >= RULES.readyIdleS) enter(STATES.TITLE);
  }

  function stepScore(dt) {
    scoreTimer += dt;
    if (scoreTimer >= RULES.scoreEventS) { scoreTimer = 0; emitScore(); }
  }

  // ---------------------------------------------------------------- pause
  // Two independent holds: the host's (pause/resume from outside) and the player's (START during a run).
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
    if (from === STATES.TITLE) enter(STATES.TITLE);
    else if (from === STATES.READY) enter(STATES.READY);
    else if (from === STATES.GAMEOVER) { enter(STATES.GAMEOVER); sim.lock = 0.5; }
    else if (from === STATES.HIT && sim.lives <= 0) gameOver();
    else if (sim.runActive) { sim.resuming = true; enter(STATES.COUNTDOWN); }   // carry on with the same run
    else startRun();                                                             // paused during the first countdown
  }

  // ---------------------------------------------------------------- debug
  function snapshot() {
    return {
      state: sim.state, pausedBy: sim.pausedBy, lane: sim.lane, lives: sim.lives, score: sim.score, best: sim.best,
      distance: sim.distance, gems: sim.gems, t: sim.t, speed: sim.speed, slow: sim.slow,
      invuln: Math.max(0, sim.invuln), dwell: sim.dwell, readyStep: sim.readyStep, lock: Math.max(0, sim.lock),
      y: sim.y, airborne: sim.airborne, jumpCue: sim.jumpCue, jumpNow: sim.jumpNow,
      rows: sim.rows.map((r) => ({ index: r.index, z: r.z, type: r.type, lanes: r.lanes.slice(), jump: !!r.jump, knocked: r.knocked })),
      gemsAhead: sim.gemList.map((g) => ({ z: g.z, lane: g.lane })),
    };
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    for (const off of unsubscribe) off();
    clearWorld();
    for (const key of Object.keys(listeners)) listeners[key].clear();
  }

  return sim;
}

export { SPAWN_AHEAD };
