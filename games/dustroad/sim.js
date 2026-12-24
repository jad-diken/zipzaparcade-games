// Dust Road: game rules. Pure logic: no DOM, no canvas, no timers. It reads the universal controller
// (on / isDown) and is advanced only by step(dt), so the render loop, the debug hook and a Node test all
// drive it the same way. Views read its public fields every frame and never write.
//
// One stage, two parts, seen from the side: the hero is on the left and walks to the right. THE TRAIL:
// things come at him along three lanes of the road: bandits (stand in their lane and punch them, or stay
// out of it) and rolling tyres (be in another lane). THE BOSS: he shows which lanes his blow will cover, the
// player gets out of them, and that leaves him worn out for a moment, the only time punches hurt him.
//
// Only two kinds of move: change lane and punch. The lane is LEFT held (the far lane, up the screen) /
// neither (the middle) / RIGHT held (the near lane, down the screen), the same reading as Penalty Keeper.
// A punch is X or B: which hand does not matter, because the camera tells hands apart less well than it
// sees a punch at all. There is no jump: on a real body the jump was the move that failed (22 Dec 2026).
import { BUTTONS } from '../../controller/controller.js';

export const STATES = Object.freeze({ TITLE: 'title', PLAYING: 'playing', PAUSED: 'paused', GAMEOVER: 'gameover' });
export const PHASES = Object.freeze({ INTRO: 'intro', TRAIL: 'trail', BOSS_INTRO: 'bossIntro', BOSS: 'boss', CLEAR: 'clear' });

export const RULES = Object.freeze({
  lives: 5,
  introS: 2.6,
  trailEvents: 22,
  gapStartS: 2.7, gapEndS: 1.8,   // time between two things on the trail, start and end of it
  approachS: 2.6,                 // from the horizon to the hero
  punchFromZ: 0.78,               // a bandit this close can be hit
  reachStartS: 1.2, reachEndS: 0.9, // a bandit stands in front this long before he strikes
  lateS: 0.12,                    // a dodge this late still counts (the camera is a little behind the body)
  hurtS: 1.0,                     // nothing else can hurt the hero for this long after a hit
  punchS: 0.22,                   // how long the punch pose shows
  afterTrailS: 1.4,
  bossIntroS: 3.2,
  bossHp: 12,
  bossIdleS: 1.2, bossChainIdleS: 0.45,
  bossTeleS: 1.5, bossTeleFastS: 1.15,  // warning before a blow, first and second half of the fight
  bossOpenS: 2.8, bossOpenHits: 4,      // the opening: how long, and how many punches it takes at most
  bossLaughS: 1.0,
  clearS: 3.4,
  resumeS: 1.0,                   // "get ready" after a pause
  gameoverLockS: 1.5,
  koScore: 100, rockScore: 30, bossHitScore: 50, winScore: 1000, lifeScore: 200, maxCombo: 5,
});

const { LEFT, RIGHT, X, B, START } = BUTTONS;

/** The boss's blows: which lanes each one covers (0 far, 1 middle, 2 near). The rest are safe. */
export const ATTACKS = Object.freeze({
  high: Object.freeze([0, 1]), low: Object.freeze([1, 2]), middle: Object.freeze([1]), sides: Object.freeze([0, 2]),
});

function rng(seed) {
  let s = (Number(seed) || 1) >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}

/** The whole trail, decided before it starts: [{kind, col, at}] with `at` the moment it reaches the hero. */
export function buildTrail(seed) {
  const rand = rng(seed);
  const list = [];
  let at = RULES.approachS + 0.6;
  const opening = [['bandit', 1], ['rock', 1], ['bandit', 0], ['bandit', 2], ['rock', 0]];   // one of each first
  for (let i = 0; i < RULES.trailEvents; i++) {
    let kind, col;
    if (i < opening.length) [kind, col] = opening[i];
    else {
      const r = rand();
      kind = r < 0.65 ? 'bandit' : 'rock';
      col = Math.floor(rand() * 3);
    }
    list.push({ kind, col, at });
    const k = i / (RULES.trailEvents - 1);
    at += RULES.gapStartS + (RULES.gapEndS - RULES.gapStartS) * k + (kind === 'bandit' ? 0.5 : 0);
  }
  return list;
}

/**
 * @param {{controller:{on:Function,isDown:Function}, options?:{seed?:number}, storage?:{get:()=>number,set:(n:number)=>void}}} cfg
 */
export function createSim(cfg) {
  const controller = cfg.controller;
  const options = cfg.options || {};
  const storage = cfg.storage || { get: () => 0, set() {} };
  const listeners = new Map();
  let destroyed = false;
  let clock = 0;                      // seconds of step() since creation: the `t` of events is this, in ms
  let runSeed = (Number(options.seed) || 20261222) >>> 0;
  let rand = rng(runSeed);
  let heldByHost = false, heldByPlayer = false, pausedFrom = null;
  let script = [], next = 0, nextId = 1, runClock = 0, lastScoreKey = '';

  const sim = {
    state: STATES.TITLE, phase: null, stateTime: 0, phaseTime: 0, pausedBy: null, timeScale: 1,
    score: 0, best: storage.get(), lives: RULES.lives, combo: 0, kos: 0, won: false, lock: 0, grace: 0,
    hero: { col: 1, hurt: 0, punch: 0, hand: 'L' },
    things: [],                       // what is on the road: {id, kind, col, z, state, t, at}
    trail: { t: 0, length: 1, done: 0, total: RULES.trailEvents },
    boss: null,                       // {hp, max, mode, t, attack, danger:[lanes], chain, hitsTaken, dodged}
    on, step, pause, resume, snapshot, destroy,
  };

  function on(type, fn) {
    let set = listeners.get(type);
    if (!set) listeners.set(type, (set = new Set()));
    set.add(fn);
    return () => set.delete(fn);
  }
  function emit(type, ...args) {
    const set = listeners.get(type);
    if (set) for (const fn of [...set]) fn(...args);
  }
  const fx = (name, data) => emit('fx', name, data);
  const now = () => Math.round(clock * 1000);

  function emitScore(force) {
    const b = sim.boss;
    const key = `${sim.score}|${sim.lives}|${sim.combo}|${b ? b.hp : ''}|${sim.phase}`;
    if (!force && key === lastScoreKey) return;
    lastScoreKey = key;
    emit('score', { score: sim.score, lives: sim.lives, combo: sim.combo, multiplier: multiplier(), kos: sim.kos,
                    stage: 1, phase: sim.phase, bossHp: b ? b.hp : null });
  }
  const multiplier = () => Math.min(RULES.maxCombo, 1 + Math.floor(sim.combo / 3));

  // ---------------------------------------------------------------- input
  function readCol() {
    const l = controller.isDown(LEFT), r = controller.isDown(RIGHT);
    sim.hero.col = l && !r ? 0 : r && !l ? 2 : 1;
  }
  const active = () => sim.state === STATES.PLAYING && sim.grace <= 0 && (sim.phase === PHASES.TRAIL || sim.phase === PHASES.BOSS);

  function onButtonDown(e) {
    const b = e.button;
    if (b === LEFT || b === RIGHT) { const before = sim.hero.col; readCol(); if (active() && sim.hero.col !== before) fx('move'); return; }
    if (b === X || b === B) { if (active()) punch(b === X ? 'L' : 'R'); return; }
    if (b !== START) return;
    if (sim.state === STATES.TITLE) { fx('ui_start'); startRun(); }
    else if (sim.state === STATES.GAMEOVER && sim.lock <= 0) { fx('ui_start'); startRun(); }
    else if (sim.state === STATES.PLAYING) { heldByPlayer = true; fx('pause'); applyPause(); }
    else if (sim.state === STATES.PAUSED && heldByPlayer) { heldByPlayer = false; fx('ui_start'); applyPause(); }
  }
  function onButtonUp(e) { if (e.button === LEFT || e.button === RIGHT) readCol(); }
  const unsubscribe = [controller.on('buttondown', onButtonDown), controller.on('buttonup', onButtonUp)];
  readCol();

  function punch(hand) {
    const hero = sim.hero;
    if (hero.hurt > RULES.hurtS - 0.35) return;                 // still reeling
    hero.punch = RULES.punchS;
    hero.hand = hand;
    if (sim.phase === PHASES.BOSS) {
      const boss = sim.boss;
      if (boss.mode !== 'dazed') { fx('block'); return; }
      boss.hp -= 1; boss.hitsTaken += 1; boss.flash = 0.18;
      sim.score += RULES.bossHitScore;
      fx('boss_hit', { hp: boss.hp });
      if (boss.hp <= 0) { boss.hp = 0; boss.mode = 'down'; boss.t = 0; fx('boss_down'); setPhase(PHASES.CLEAR); }
      else if (boss.hitsTaken >= RULES.bossOpenHits) { boss.mode = 'idle'; boss.t = 0; boss.chain = 0; fx('boss_up'); }
      emitScore();
      return;
    }
    let target = null;
    for (const th of sim.things) {
      if (th.kind !== 'bandit' || th.col !== hero.col || (th.state !== 'coming' && th.state !== 'reach')) continue;
      if (th.z < RULES.punchFromZ) continue;
      if (!target || th.at < target.at) target = th;
    }
    if (!target) { fx('whiff'); return; }
    target.state = 'out'; target.t = 0;
    sim.combo += 1; sim.kos += 1;
    sim.trail.done += 1;
    const points = RULES.koScore * multiplier();
    sim.score += points;
    fx('ko', { col: target.col, points, combo: sim.combo });
    emitScore();
  }

  // ---------------------------------------------------------------- states
  function enter(state) {
    const prev = sim.state;
    sim.state = state;
    sim.stateTime = 0;
    if (state === STATES.GAMEOVER) sim.lock = RULES.gameoverLockS;
    emit('state', { state, prev, t: now(), pausedBy: state === STATES.PAUSED ? sim.pausedBy : null, phase: sim.phase });
  }
  function setPhase(phase) {
    const prev = sim.phase;
    sim.phase = phase;
    sim.phaseTime = 0;
    emit('phase', { phase, prev, t: now(), stage: 1 });
    emitScore(true);
  }

  function startRun() {
    rand = rng(runSeed);
    script = buildTrail(runSeed);
    runSeed = (runSeed + 0x9e3779b9) >>> 0;
    next = 0; runClock = 0;
    Object.assign(sim, { score: 0, lives: RULES.lives, combo: 0, kos: 0, won: false, grace: 0, things: [], boss: null });
    Object.assign(sim.hero, { hurt: 0, punch: 0 });
    sim.trail = { t: 0, length: script[script.length - 1].at + RULES.afterTrailS, done: 0, total: script.length };
    readCol();
    sim.phase = null;
    enter(STATES.PLAYING);
    setPhase(PHASES.INTRO);
  }

  function hurt(what, col) {
    const hero = sim.hero;
    if (hero.hurt > 0) return false;
    sim.lives -= 1;
    sim.combo = 0;
    hero.hurt = RULES.hurtS;
    fx('hurt', { what });
    emit('hit', { lives: sim.lives, obstacle: what, col, t: now() });
    emitScore();
    if (sim.lives <= 0) finish(false);
    return true;
  }

  function finish(won) {
    sim.won = won;
    if (won) sim.score += RULES.winScore + sim.lives * RULES.lifeScore;
    const isBest = sim.score > sim.best;
    if (isBest) { sim.best = sim.score; storage.set(sim.best); }
    fx(won ? 'win' : 'lose');
    emitScore(true);
    enter(STATES.GAMEOVER);
    emit('gameover', { score: sim.score, best: sim.best, isBest, durationMs: Math.round(runClock * 1000), won, kos: sim.kos,
                       lives: sim.lives, stage: 1 });
  }

  // ---------------------------------------------------------------- the trail
  function stepTrail(dt) {
    const tr = sim.trail, hero = sim.hero;
    tr.t += dt;
    while (next < script.length && script[next].at - RULES.approachS <= tr.t) {
      const ev = script[next++];
      sim.things.push({ id: nextId++, kind: ev.kind, col: ev.col, at: ev.at, z: 0, state: 'coming', t: 0, safe: false,
                        reach: RULES.reachStartS + (RULES.reachEndS - RULES.reachStartS) * (next / script.length) });
    }
    for (const th of sim.things) {
      th.t += dt;
      if (th.state === 'coming' || th.state === 'reach') {
        th.z = Math.min(1, 1 - (th.at - tr.t) / RULES.approachS);
        const due = th.kind === 'bandit' ? th.at + th.reach : th.at;      // the moment it can hurt
        if (th.kind === 'bandit' && th.state === 'coming' && tr.t >= th.at) { th.state = 'reach'; th.t = 0; fx('bandit_ready', { col: th.col }); }
        if (tr.t >= due && hero.col !== th.col) th.safe = true;
        if (tr.t >= due + RULES.lateS) {
          tr.done += 1;
          if (th.safe) {
            th.state = 'passed'; th.t = 0;
            if (th.kind !== 'bandit') { sim.score += RULES.rockScore; fx('dodge', { kind: th.kind }); emitScore(); }
            else fx('miss', { col: th.col });
          } else {
            th.state = th.kind === 'bandit' ? 'struck' : 'passed'; th.t = 0;
            hurt(th.kind, th.col);
            if (sim.state !== STATES.PLAYING) return;
          }
        }
      }
    }
    sim.things = sim.things.filter((th) => !((th.state === 'out' || th.state === 'passed' || th.state === 'struck') && th.t > 0.7));
    if (next >= script.length && tr.t >= tr.length && !sim.things.length) {
      sim.boss = { hp: RULES.bossHp, max: RULES.bossHp, mode: 'enter', t: 0, attack: null, danger: [],
                   chain: 0, hitsTaken: 0, dodged: false, flash: 0 };
      fx('boss_intro');
      setPhase(PHASES.BOSS_INTRO);
    }
  }

  // ---------------------------------------------------------------- the boss
  function bossAttack() {
    const boss = sim.boss;
    // The first half of the fight uses the two plain blows; the second half adds the two that need more thought.
    const pool = boss.hp <= boss.max / 2 ? ['high', 'low', 'middle', 'sides'] : ['high', 'low'];
    let attack = pool[Math.floor(rand() * pool.length)];
    if (attack === boss.attack) attack = pool[(pool.indexOf(attack) + 1) % pool.length];      // never the same twice running
    boss.attack = attack;
    boss.danger = [...ATTACKS[attack]];
    boss.mode = 'tele'; boss.t = 0; boss.dodged = false;
    boss.tele = boss.hp <= boss.max / 2 ? RULES.bossTeleFastS : RULES.bossTeleS;
    fx('tele', { attack });
  }

  function stepBoss(dt) {
    const boss = sim.boss, hero = sim.hero;
    boss.t += dt;
    if (boss.flash > 0) boss.flash -= dt;
    const second = boss.hp <= boss.max / 2;
    if (boss.mode === 'idle') {
      if (boss.t >= (boss.chain > 0 ? RULES.bossChainIdleS : RULES.bossIdleS)) bossAttack();
    } else if (boss.mode === 'tele') {
      const due = boss.tele;
      if (boss.t >= due && !boss.danger.includes(hero.col)) boss.dodged = true;
      if (boss.t >= due && !boss.struck) { boss.struck = true; fx(boss.attack === 'middle' || boss.attack === 'sides' ? 'slam' : 'swing'); }
      if (boss.t >= due + RULES.lateS) {
        boss.struck = false;
        if (boss.dodged) {
          boss.chain += 1;
          fx('dodge', { kind: boss.attack });
          if (boss.chain >= (second ? 2 : 1)) { boss.mode = 'dazed'; boss.t = 0; boss.hitsTaken = 0; boss.chain = 0; fx('boss_dazed'); }
          else { boss.mode = 'idle'; boss.t = 0; }
        } else {
          boss.chain = 0; boss.mode = 'laugh'; boss.t = 0;
          hurt('boss', hero.col);
        }
      }
    } else if (boss.mode === 'dazed') {
      if (boss.t >= RULES.bossOpenS) { boss.mode = 'idle'; boss.t = 0; fx('boss_up'); }
    } else if (boss.mode === 'laugh') {
      if (boss.t >= RULES.bossLaughS) { boss.mode = 'idle'; boss.t = 0; }
    }
  }

  // ---------------------------------------------------------------- time
  function step(dt) {
    if (destroyed || !(dt > 0)) return;
    clock += dt;
    sim.stateTime += dt;
    if (sim.state === STATES.GAMEOVER) { if (sim.lock > 0) sim.lock -= dt; return; }
    if (sim.state !== STATES.PLAYING) return;
    if (sim.grace > 0) { sim.grace -= dt; return; }
    runClock += dt;
    sim.phaseTime += dt;
    const hero = sim.hero;
    if (hero.hurt > 0) hero.hurt -= dt;
    if (hero.punch > 0) hero.punch -= dt;
    if (sim.phase === PHASES.INTRO) { if (sim.phaseTime >= RULES.introS) setPhase(PHASES.TRAIL); }
    else if (sim.phase === PHASES.TRAIL) stepTrail(dt);
    else if (sim.phase === PHASES.BOSS_INTRO) {
      sim.boss.t += dt;
      if (sim.phaseTime >= RULES.bossIntroS) { sim.boss.mode = 'idle'; sim.boss.t = 0; setPhase(PHASES.BOSS); }
    } else if (sim.phase === PHASES.BOSS) stepBoss(dt);
    else if (sim.phase === PHASES.CLEAR) { sim.boss.t += dt; if (sim.phaseTime >= RULES.clearS) finish(true); }
  }

  // ---------------------------------------------------------------- pause (the host's hold and the player's)
  function pause() { if (!destroyed) { heldByHost = true; applyPause(); } }
  function resume() { if (!destroyed) { heldByHost = false; applyPause(); } }
  function applyPause() {
    const want = heldByHost || heldByPlayer;
    const by = heldByPlayer ? 'player' : heldByHost ? 'host' : null;
    if (want && sim.state !== STATES.PAUSED) { pausedFrom = sim.state; sim.pausedBy = by; enter(STATES.PAUSED); return; }
    sim.pausedBy = by;
    if (want || sim.state !== STATES.PAUSED) return;
    const from = pausedFrom;
    pausedFrom = null;
    readCol();
    if (from === STATES.PLAYING) sim.grace = RULES.resumeS;         // play carries on after a short "get ready"
    if (from === STATES.GAMEOVER) sim.lock = Math.max(sim.lock, 0.5);
    enter(from);
  }

  function snapshot() {
    const b = sim.boss;
    return { state: sim.state, phase: sim.phase, pausedBy: sim.pausedBy, score: sim.score, best: sim.best, lives: sim.lives,
             combo: sim.combo, kos: sim.kos, won: sim.won, grace: sim.grace, hero: { ...sim.hero },
             trail: { ...sim.trail }, things: sim.things.map((t) => ({ ...t })),
             boss: b ? { hp: b.hp, mode: b.mode, attack: b.attack, danger: [...b.danger], t: b.t, tele: b.tele } : null };
  }
  function destroy() { destroyed = true; for (const off of unsubscribe) off(); listeners.clear(); }

  return sim;
}
