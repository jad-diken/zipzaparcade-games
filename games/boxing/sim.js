// Beat Boxing: the rules. Pure logic: no DOM, no audio, no timers. It reads the universal controller
// (on / isDown) and is advanced only by step(dt), so the render loop, the debug hook and a Node test
// all drive it the same way. Time is an input: whoever calls step decides what a second is (the game
// hands it the audio clock; a test hands it numbers).
//
// Two clocks live here:
//   songT    seconds into the song. It moves only while playing. Every cue is judged against it.
//   preroll  seconds of count-in left before songT moves (the countdown state). songT - preroll is one
//            unbroken timeline from the first count-in click into the music, which is what the audio
//            layer schedules against.
//
// Judging. A press that arrives at song time p is judged as if made at p - inputDelay (`jt` below).
//   punch (X left, B right): |jt - cue| <= perfectS perfect, <= goodS good. The wrong hand inside the
//     good window of a cue is a miss for that cue. A punch near no cue costs nothing.
//   held (DOWN duck, Y guard): down at the moment the cue lands = perfect; down at some moment within
//     goodS of it = good; otherwise a miss. The press may come any time after the cue was announced
//     (at least 0.9 s before), and the button may be let go as soon as the cue has landed. A button
//     that was already down before the cue was announced does not count: come up and go down again.
import { BUTTONS } from '../../controller/controller.js';
import { SONG, generateChart } from './chart.js';

export const STATES = Object.freeze({
  TITLE: 'title', READY: 'ready', COUNTDOWN: 'countdown', PLAYING: 'playing', PAUSED: 'paused', GAMEOVER: 'gameover',
});

export const RULES = Object.freeze({
  perfectS: 0.09,
  goodS: 0.18,
  holdReleaseS: 0.1,        // promise to the player: a held move may be let go this long after it lands (in fact at once)
  measureS: 0.4,            // a punch this close to a cue of its own hand is measured for the latency hint
  maxInputDelayMs: 600,
  energyMax: 100,
  energyStart: 80,
  energyMiss: 4,            // was 7: a first-timer's round ended after 18 seconds (ruling 21)
  energyGood: 2,
  energyPerfect: 4,
  scorePerfect: 100,
  scoreGood: 50,
  comboStep: 10,            // every 10 hits in a row the multiplier goes up by one
  multMax: 4,
  countInBeats: 3,          // clicks on the song's own beat grid before the song moves
  countInLeadS: 0.8,        // quiet time before the first click
  goS: 0.6,
  endTailS: 0.25,           // the song is over this long (plus the input delay) after its last beat
  readyHoldS: 0.35,         // warm-up: duck and guard are held this long to be confirmed
  readyNextS: 0.7,          // warm-up: pause on the tick before the next move
  readyIdleS: 45,
  gameoverLockS: 1.5,
  gameoverIdleS: 45,
  scoreEventS: 0.1,
});

/** The four warm-up steps, in order. */
export const READY_STEPS = Object.freeze(['left', 'right', 'duck', 'guard']);

const { X, B, Y, DOWN, START } = BUTTONS;
const EPS = 1e-9;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/**
 * What the console should use as inputDelayMs for this player next time, from a gameover payload (or
 * anything with the same three numbers). Positive meanErrorMs = punches landed late.
 * @param {{inputDelayMs?:number, medianErrorMs?:number|null, meanErrorMs?:number|null, timedPunches?:number}} result
 * @returns {{inputDelayMs:number, changeMs:number, samples:number, confident:boolean}}
 */
export function calibrationHint(result) {
  const current = Number(result && result.inputDelayMs) || 0;
  const samples = Number(result && result.timedPunches) || 0;
  const error = result && Number.isFinite(result.medianErrorMs) ? result.medianErrorMs
    : result && Number.isFinite(result.meanErrorMs) ? result.meanErrorMs : 0;
  const next = clamp(Math.round(current + (samples ? error : 0)), 0, RULES.maxInputDelayMs);
  return { inputDelayMs: next, changeMs: next - current, samples, confident: samples >= 8 };
}

/**
 * @param {Object} deps
 * @param {{on:Function, isDown:Function}} deps.controller
 * @param {{seed?:number, inputDelayMs?:number, reactionScale?:number}} [deps.options]
 * @param {{get:()=>number, set:(n:number)=>void}} [deps.storage]   best score store
 * @param {()=>number} [deps.now]                                   event time stamps, ms
 * @param {(event:object)=>number|null} [deps.pressOffset]          seconds between the last step and this
 *        button event (the game gives the part of a frame that has passed); absent = 0
 */
export function createSim(deps) {
  const controller = deps.controller;
  const options = deps.options || {};
  const storage = deps.storage || { get: () => 0, set() {} };
  const now = deps.now || (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  const pressOffset = typeof deps.pressOffset === 'function' ? deps.pressOffset : null;
  const baseSeed = Number.isFinite(options.seed) ? options.seed >>> 0 : (Math.random() * 0xffffffff) >>> 0;
  const delayMs = clamp(Number(options.inputDelayMs) || 0, 0, RULES.maxInputDelayMs);
  const delay = delayMs / 1000;
  const song = SONG;

  const listeners = { state: new Set(), score: new Set(), judge: new Set(), gameover: new Set(), fx: new Set() };
  function on(type, fn) {
    const set = listeners[type];
    if (!set) throw new Error(`Unknown event: ${type}`);
    set.add(fn);
    return () => set.delete(fn);
  }
  function emit(type, a, b) {
    for (const fn of [...listeners[type]]) {
      try { fn(a, b); } catch (err) { console.error(`[boxing] ${type} listener failed`, err); }
    }
  }
  const fx = (name, data) => emit('fx', name, data);

  /** Everything a view needs. Views read, never write. */
  const sim = {
    state: STATES.TITLE,
    stateTime: 0,            // seconds in the current state
    clock: 0,                // seconds simulated in total (keeps running in every state)
    song,
    inputDelayMs: delayMs,
    songT: 0,                // seconds into the song
    preroll: 0,              // seconds of count-in left
    resumeAt: 0,             // songT at which the current (or last) count-in hands over to the song
    countClicks: [],         // count-in clicks, on the songT - preroll timeline
    countNumber: 0,          // 3, 2, 1 after each click; 0 before the first
    goTime: 0,               // seconds left to show GO
    cues: [],                // this run's chart; each cue gains status 'pending'|'perfect'|'good'|'miss', err, judgedAt
    head: 0,                 // first cue that is still pending
    announced: 0,            // cues before this index have been announced
    section: song.sections[0],
    bpm: song.sections[0].bpm,
    beat: 0,                 // beats into the song (fractional)
    energy: RULES.energyStart,
    score: 0,
    combo: 0,
    maxCombo: 0,
    multiplier: 1,
    perfect: 0,
    good: 0,
    miss: 0,
    best: 0,
    isBest: false,
    won: false,
    runActive: false,        // the song has started and is not over
    resuming: false,         // the current count-in carries on a paused song
    runIndex: 0,
    pausedBy: null,          // 'player' (START during a run), 'host' (pause() from outside) or null
    readyStep: 0,            // 0 punch left, 1 punch right, 2 duck, 3 guard
    readyOk: false,          // the current warm-up move has just been done
    readyProgress: 0,        // 0..1 of a held warm-up move
    lock: 0,                 // seconds of input lock left on game over
    pose: 'idle',            // what the coach shows: 'idle'|'left'|'right'|'duck'|'guard'
    punch: { left: { at: -10, kind: 'free' }, right: { at: -10, kind: 'free' } },   // last punch per hand, on `clock`
    lastJudge: null,         // { kind, move, at (clock), errorMs, wrongHand }
    result: null,            // the last gameover payload
    get v() { return sim.songT - sim.preroll; },
    get ducking() { return controller.isDown(DOWN); },
    get guarding() { return controller.isDown(Y); },
    on, step, pause, resume, snapshot, destroy, calibration,
  };

  let idle = 0;
  let holdTimer = 0;
  let readyWait = 0;
  let scoreTimer = 0;
  let scoreDirty = false;
  let clickIndex = 0;
  let pausedFrom = null;
  let heldByHost = false;      // pause() was called from outside (for example the player left the picture)
  let heldByPlayer = false;    // the player pressed START during a run
  let destroyed = false;
  /** button -> the last few stretches it was down: { from, to } in judged song time (to = Infinity while down) */
  const holds = { [DOWN]: [], [Y]: [] };

  try { sim.best = Math.max(0, Math.floor(Number(storage.get()) || 0)); } catch { sim.best = 0; }

  // ---------------------------------------------------------------- input
  /** Song time of a button event, as judged: the moment it arrived, less the input delay. */
  function judgedTime(e) {
    let t = sim.songT;
    if (sim.state === STATES.PLAYING && pressOffset) t += clamp(Number(pressOffset(e)) || 0, 0, 0.1);
    return t - delay;
  }

  function seedHolds() {
    for (const b of [DOWN, Y]) {
      holds[b].length = 0;
      if (controller.isDown(b)) holds[b].push({ from: -Infinity, to: Infinity });   // down since before: does not count
    }
  }

  function onButtonDown(e) {
    idle = 0;
    const b = e.button;
    if (b === X || b === B) { onPunch(b === X ? 'left' : 'right', e); return; }
    if (b === DOWN || b === Y) {
      const list = holds[b];
      list.push({ from: judgedTime(e), to: Infinity });
      if (list.length > 4) list.shift();
      if (sim.state !== STATES.PAUSED) fx('hold', b === DOWN ? 'duck' : 'guard');
      return;
    }
    if (b !== START) return;
    if (sim.state === STATES.TITLE) { fx('ui_start'); enterReady(); enter(STATES.READY); }
    else if (sim.state === STATES.READY) { fx('ui_start'); startRun(); }                       // skip the warm-up
    else if (sim.state === STATES.GAMEOVER && sim.lock <= 0) { fx('ui_start'); startRun(); }
    // START during a run is the pause button; START again carries on through a count-in.
    else if (sim.state === STATES.PLAYING) { heldByPlayer = true; fx('pause'); applyPause(); }
    else if (sim.state === STATES.PAUSED && heldByPlayer) { heldByPlayer = false; fx('ui_start'); applyPause(); }
    // START is ignored during a count-in and while the host holds the game.
  }

  function onButtonUp(e) {
    const list = holds[e.button];
    if (!list || !list.length) return;
    const last = list[list.length - 1];
    if (last.to === Infinity) last.to = Math.max(last.from, judgedTime(e));
  }

  function onPunch(hand, e) {
    let kind = 'free';
    if (sim.state === STATES.PLAYING) kind = judgePunch(hand, judgedTime(e));
    else if (sim.state === STATES.READY && !sim.readyOk && READY_STEPS[sim.readyStep] === hand) { kind = 'good'; confirmReady(); }
    if (sim.state === STATES.PAUSED) return;
    sim.punch[hand].at = sim.clock;
    sim.punch[hand].kind = kind;
    fx('punch', { hand, kind });
  }

  /** @returns {'perfect'|'good'|'miss'|'free'} what this punch did */
  function judgePunch(hand, jt) {
    const cues = sim.cues;
    let own = null;
    let ownErr = Infinity;
    let other = null;
    let otherErr = Infinity;
    let from = sim.head;                                    // a cue just missed can still be measured
    while (from > 0 && cues[from - 1].t >= jt - RULES.measureS) from -= 1;
    for (let i = from; i < cues.length; i++) {
      const c = cues[i];
      if (c.t - jt > RULES.measureS) break;
      if (c.held) continue;
      const err = jt - c.t;
      const abs = Math.abs(err);
      // the latency hint measures every punch against the nearest cue of its own hand, judged or not
      if (c.type === hand && abs <= RULES.measureS && (c.err === null || abs < Math.abs(c.err))) c.err = err;
      if (c.status !== 'pending' || abs > RULES.goodS) continue;
      if (c.type === hand) { if (abs < Math.abs(ownErr)) { own = c; ownErr = err; } }
      else if (abs < Math.abs(otherErr)) { other = c; otherErr = err; }
    }
    if (own) {
      const kind = Math.abs(ownErr) <= RULES.perfectS ? 'perfect' : 'good';
      resolve(own, kind, { errorMs: Math.round(ownErr * 1000) + 0 });      // + 0: never -0
      return kind;
    }
    if (other) {
      resolve(other, 'miss', { wrongHand: true });
      return 'miss';
    }
    return 'free';
  }

  /** @returns {'perfect'|'good'|'miss'|null} null = not decided yet */
  function judgeHeld(cue, jt) {
    const list = holds[cue.button];
    // Pressed before the cue was announced: does not count for a duck (nobody may stand in a squat). A guard
    // does count: a boxing stance holds the fists at the chin, and the camera reads that as the guard (ruling 21).
    const earliest = cue.button === Y ? -Infinity : cue.t - cue.lead - delay - 1e-6;
    let good = false;
    for (let i = list.length - 1; i >= 0; i--) {
      const iv = list[i];
      if (iv.from < earliest) continue;
      if (iv.from <= cue.t && iv.to > cue.t) return 'perfect';
      if (iv.from <= Math.min(jt, cue.t + RULES.goodS) && iv.to >= cue.t - RULES.goodS) good = true;
    }
    if (good) return 'good';
    return jt > cue.t + RULES.goodS ? 'miss' : null;
  }

  function resolve(cue, kind, info = {}) {
    cue.status = kind;
    cue.judgedAt = sim.clock;
    sim[kind] += 1;
    if (kind === 'miss') {
      sim.combo = 0;
      sim.multiplier = 1;
      sim.energy = Math.max(0, sim.energy - RULES.energyMiss);
    } else {
      sim.combo += 1;
      if (sim.combo > sim.maxCombo) sim.maxCombo = sim.combo;
      sim.multiplier = Math.min(RULES.multMax, 1 + Math.floor(sim.combo / RULES.comboStep));
      sim.score += (kind === 'perfect' ? RULES.scorePerfect : RULES.scoreGood) * sim.multiplier;
      sim.energy = Math.min(RULES.energyMax, sim.energy + (kind === 'perfect' ? RULES.energyPerfect : RULES.energyGood));
    }
    const judged = {
      kind, move: cue.type, errorMs: Number.isFinite(info.errorMs) ? info.errorMs : null, wrongHand: !!info.wrongHand,
      combo: sim.combo, multiplier: sim.multiplier, energy: sim.energy, t: now(),
    };
    sim.lastJudge = { kind, move: cue.type, at: sim.clock, errorMs: judged.errorMs, wrongHand: judged.wrongHand };
    scoreDirty = true;
    fx('judge', { cue, kind, wrongHand: judged.wrongHand });
    emit('judge', judged);
    if (sim.energy <= 0 && sim.state === STATES.PLAYING) finish(false);
  }

  const unsubscribe = [controller.on('buttondown', onButtonDown), controller.on('buttonup', onButtonUp)];
  seedHolds();

  // ---------------------------------------------------------------- state changes
  function enter(state) {
    const prev = sim.state;
    sim.state = state;
    sim.stateTime = 0;
    idle = 0;
    if (state === STATES.TITLE) { sim.runActive = false; sim.pose = 'idle'; }
    if (state === STATES.GAMEOVER) sim.lock = RULES.gameoverLockS;
    emit('state', { state, prev, t: now(), pausedBy: state === STATES.PAUSED ? sim.pausedBy : null });
  }

  function enterReady() {
    sim.readyStep = 0;
    sim.readyOk = false;
    sim.readyProgress = 0;
    sim.runActive = false;
    sim.pose = READY_STEPS[0];
    holdTimer = 0;
    readyWait = 0;
  }

  function confirmReady() {
    sim.readyOk = true;
    sim.readyProgress = 1;
    readyWait = RULES.readyNextS;
    idle = 0;
    fx('step_ok', READY_STEPS[sim.readyStep]);
  }

  /** Fresh run: a new chart, everything reset, then the count-in. */
  function startRun() {
    sim.runIndex += 1;
    const chart = generateChart((baseSeed + Math.imul(sim.runIndex - 1, 0x9e3779b1)) >>> 0, { song, reactionScale: options.reactionScale });
    sim.cues = chart.cues;
    for (const cue of sim.cues) { cue.status = 'pending'; cue.err = null; cue.judgedAt = -1; }
    sim.head = 0;
    sim.announced = 0;
    sim.songT = 0;
    sim.section = song.sections[0];
    sim.bpm = sim.section.bpm;
    sim.beat = 0;
    sim.energy = RULES.energyStart;
    sim.score = 0;
    sim.combo = 0;
    sim.maxCombo = 0;
    sim.multiplier = 1;
    sim.perfect = 0;
    sim.good = 0;
    sim.miss = 0;
    sim.isBest = false;
    sim.won = false;
    sim.runActive = false;
    sim.lastJudge = null;
    sim.result = null;
    sim.pose = 'idle';
    sim.goTime = 0;
    scoreTimer = 0;
    seedHolds();
    beginCountIn();
    emitScore();
  }

  /**
   * Count in to the song from where it stands. The clicks are the last beats of the song's own grid
   * before that point, so the music comes back exactly in time.
   */
  function beginCountIn() {
    const at = sim.songT;
    const g = Math.ceil(song.beatAt(at) - 1e-6) - 1;            // last whole beat before `at`
    const beatS = song.sectionOfBeat(Math.max(0, g)).beatS;
    const tg = song.beatTime(g);
    sim.countClicks = [];
    for (let k = RULES.countInBeats - 1; k >= 0; k--) sim.countClicks.push(tg - k * beatS);
    sim.preroll = at - sim.countClicks[0] + RULES.countInLeadS;
    sim.resumeAt = at;
    sim.resuming = sim.runActive;
    sim.countNumber = 0;
    clickIndex = 0;
    enter(STATES.COUNTDOWN);
  }

  function emitScore() {
    scoreDirty = false;
    emit('score', {
      score: sim.score, combo: sim.combo, multiplier: sim.multiplier, energy: sim.energy,
      perfect: sim.perfect, good: sim.good, miss: sim.miss, section: sim.section.id, bpm: sim.bpm,
      progress: clamp(sim.songT / song.length, 0, 1),
    });
  }

  /** Signed timing error of this run's punches, after the input delay: positive = late. */
  function calibration() {
    const errs = [];
    for (const cue of sim.cues) if (!cue.held && cue.err !== null) errs.push(cue.err * 1000);
    if (!errs.length) return { meanErrorMs: null, medianErrorMs: null, timedPunches: 0 };
    errs.sort((a, b) => a - b);
    const mid = errs.length >> 1;
    const median = errs.length % 2 ? errs[mid] : (errs[mid - 1] + errs[mid]) / 2;
    const mean = errs.reduce((a, b) => a + b, 0) / errs.length;
    return { meanErrorMs: Math.round(mean) + 0, medianErrorMs: Math.round(median) + 0, timedPunches: errs.length };
  }

  function finish(won) {
    sim.runActive = false;
    sim.won = won;
    sim.isBest = sim.score > sim.best;
    if (sim.isBest) {
      sim.best = sim.score;
      try { storage.set(sim.best); } catch { /* storage may be unavailable */ }
    }
    const judged = sim.perfect + sim.good + sim.miss;
    const cal = calibration();
    sim.result = {
      score: sim.score, best: sim.best, isBest: sim.isBest, durationMs: Math.round(Math.min(sim.songT, song.length) * 1000),
      won, perfect: sim.perfect, good: sim.good, miss: sim.miss, maxCombo: sim.maxCombo,
      accuracy: judged ? (sim.perfect + sim.good) / judged : 0,
      inputDelayMs: delayMs, ...cal,
    };
    sim.result.suggestedInputDelayMs = calibrationHint(sim.result).inputDelayMs;
    sim.pose = 'idle';
    enter(STATES.GAMEOVER);
    fx(won ? (sim.isBest ? 'new_best' : 'win') : 'lose');
    emitScore();
    emit('gameover', { ...sim.result });
  }

  // ---------------------------------------------------------------- step
  /** Advance by dt seconds. Any dt is safe: everything is decided by time, not by how often this is called. */
  function step(dt) {
    if (destroyed || !(dt > 0)) return;
    sim.clock += dt;
    sim.stateTime += dt;
    idle += dt;
    if (sim.goTime > 0) sim.goTime -= dt;

    switch (sim.state) {
      case STATES.TITLE:
        break;

      case STATES.READY:
        stepReady(dt);
        break;

      case STATES.COUNTDOWN: {
        sim.preroll -= dt;
        const v = sim.songT - sim.preroll;
        while (clickIndex < sim.countClicks.length && v >= sim.countClicks[clickIndex] - EPS) {
          sim.countNumber = sim.countClicks.length - clickIndex;
          clickIndex += 1;
          fx('count', sim.countNumber);
        }
        if (sim.preroll <= EPS) {
          const rest = Math.max(0, -sim.preroll);          // the part of this step that belongs to the song
          sim.preroll = 0;
          const first = !sim.runActive;
          sim.runActive = true;
          sim.resuming = false;
          sim.goTime = RULES.goS;
          fx('go', { first });
          enter(STATES.PLAYING);
          stepSong(rest);
        }
        break;
      }

      case STATES.PLAYING:
        stepSong(dt);
        break;

      case STATES.GAMEOVER:
        if (sim.lock > 0) sim.lock -= dt;
        if (idle >= RULES.gameoverIdleS) enter(STATES.TITLE);
        break;

      case STATES.PAUSED:
        break;
    }

    if (sim.runActive || sim.state === STATES.GAMEOVER) {
      scoreTimer += dt;
      if (scoreDirty && scoreTimer >= RULES.scoreEventS) { scoreTimer = 0; emitScore(); }
    }
  }

  function stepSong(dt) {
    sim.songT += dt;
    const T = sim.songT;
    const jt = T - delay;
    const cues = sim.cues;

    while (sim.announced < cues.length && cues[sim.announced].t - cues[sim.announced].lead <= T) {
      fx('announce', cues[sim.announced]);
      sim.announced += 1;
    }

    for (let i = sim.head; i < sim.announced; i++) {
      const c = cues[i];
      if (c.t > jt) break;                                   // cues are in time order: nothing later is due
      if (c.status !== 'pending') continue;
      if (c.held) {
        const kind = judgeHeld(c, jt);
        if (kind) resolve(c, kind);
      } else if (jt > c.t + RULES.goodS) {
        resolve(c, 'miss');
      }
      if (sim.state !== STATES.PLAYING) return;              // out of energy
    }
    while (sim.head < cues.length && cues[sim.head].status !== 'pending') sim.head += 1;

    const section = song.sectionAt(Math.min(T, song.length - 1e-6));
    if (section !== sim.section) {
      sim.section = section;
      sim.bpm = section.bpm;
      scoreDirty = true;
      fx('section', section);
    }
    sim.beat = song.beatAt(T);
    updatePose();
    if (T >= song.length + delay + RULES.endTailS) finish(true);
  }

  // The coach shows the next move that is on its way.
  function updatePose() {
    sim.pose = 'idle';
    for (let i = sim.head; i < sim.announced; i++) {
      if (sim.cues[i].status === 'pending') { sim.pose = sim.cues[i].type; return; }
    }
  }

  function stepReady(dt) {
    if (sim.readyOk) {
      readyWait -= dt;
      if (readyWait > 0) return;
      sim.readyOk = false;
      sim.readyProgress = 0;
      holdTimer = 0;
      if (sim.readyStep >= READY_STEPS.length - 1) { startRun(); return; }
      sim.readyStep += 1;
      sim.pose = READY_STEPS[sim.readyStep];
      return;
    }
    const move = READY_STEPS[sim.readyStep];
    sim.pose = move;
    if (move === 'duck' || move === 'guard') {
      holdTimer = controller.isDown(move === 'duck' ? DOWN : Y) ? holdTimer + dt : 0;
      sim.readyProgress = Math.min(1, holdTimer / RULES.readyHoldS);
      if (holdTimer >= RULES.readyHoldS) confirmReady();
    }
    if (idle >= RULES.readyIdleS) enter(STATES.TITLE);
  }

  // ---------------------------------------------------------------- pause
  // Two independent holds: the host's (pause/resume from outside) and the player's (START during a run).
  // The game is paused while either is set and carries on only when both are clear. The song clock
  // stands still while paused and through the count-in that follows.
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
    else if (from === STATES.READY) enter(STATES.READY);                         // the warm-up carries on where it was
    else if (from === STATES.GAMEOVER) { enter(STATES.GAMEOVER); sim.lock = 0.5; }
    else beginCountIn();                                                         // same song, same place
  }

  // ---------------------------------------------------------------- debug
  function snapshot() {
    const coming = [];
    for (let i = sim.head; i < sim.announced && coming.length < 12; i++) {
      const c = sim.cues[i];
      if (c.status === 'pending') coming.push({ i: c.i, type: c.type, button: c.button, held: c.held, t: c.t, in: c.t - sim.songT });
    }
    const next = sim.cues[sim.announced] || null;
    return {
      state: sim.state, pausedBy: sim.pausedBy, songT: sim.songT, preroll: Math.max(0, sim.preroll), length: song.length,
      beat: sim.beat, bpm: sim.bpm, section: sim.section.id, countNumber: sim.countNumber,
      energy: sim.energy, score: sim.score, combo: sim.combo, multiplier: sim.multiplier, best: sim.best,
      perfect: sim.perfect, good: sim.good, miss: sim.miss, won: sim.won,
      readyStep: sim.readyStep, readyOk: sim.readyOk, lock: Math.max(0, sim.lock), pose: sim.pose,
      inputDelayMs: delayMs, cues: coming, nextCue: next && { i: next.i, type: next.type, t: next.t },
      totalCues: sim.cues.length, lastJudge: sim.lastJudge && { ...sim.lastJudge }, ...calibration(),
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
