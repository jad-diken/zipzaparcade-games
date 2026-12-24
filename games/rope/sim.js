// Jump Rope Duel: the rules (pure, steppable, no browser). Built on the minigame kit's core.
//
// A rope turns across both players. Each time it sweeps the floor (a "pass") every player in the game must
// be in the air. The only button is UP (a jump); START starts, skips the warm-up and pauses. The rope turns
// faster with every pass. Three hearts each; a trip costs one. Two players: the last one standing wins.
// One player: how many jumps before the hearts run out.
//
// A jump is judged where the body was, not where the press arrived: the press time has the input delay taken
// off (ruling 15), and the feet count as off the floor from a little before that moment to `airS` after it.
import { BUTTONS } from '../../controller/controller.js';
import { createCore, STATES } from '../mini/kit.js';

export { STATES };

export const RULES = Object.freeze({
  hearts: 3,
  periodStartS: 1.5,       // seconds per turn of the rope at the start...
  periodMinS: 0.75,        // ...and at its fastest (a body needs about this long per jump)
  periodStep: 0.97,        // each pass the turn gets this much shorter
  airS: 0.5,               // the feet are off the floor this long after the jump is seen
  earlyS: 0.08,            // ...and the press may come this long after the pass (the detector's own lag varies)
  warmPeriodS: 1.6,        // the warm-up rope: slow, and it cannot trip anybody
  warmPasses: 4,           // after this many warm-up passes the count starts, if anybody has jumped
  warmIdleS: 40,           // nobody jumped in this long: back to the title
});

/**
 * @param {{controllers:object[], options?:{inputDelayMs?:number, reactionScale?:number, seed?:number}, storage?:{get:Function,set:Function}}} deps
 */
export function createSim({ controllers, options = {}, storage = { get: () => 0, set() {} } }) {
  const count = Math.min(2, controllers.length);
  const players = Array.from({ length: count }, (_, i) => ({
    player: i + 1, joined: false, hearts: RULES.hearts, jumps: 0, out: false,
    presses: [],             // judged times of recent jumps (clock seconds, input delay taken off)
    airUntil: -1,            // for the picture: in the air until this clock time
    tripAt: -1, clearAt: -1, // for the picture: when the last trip / clean jump happened
  }));
  const rope = { period: RULES.warmPeriodS, sincePass: 0, passes: 0, turning: false };
  const pending = [];        // passes waiting for late presses: { at, n }
  const run = { passes: 0, startedAt: 0, winner: 0, best: storage.get(), isBest: false };
  let warmPasses = 0;

  const core = createCore({
    controllers, options, warmup: true,
    hooks: {
      begin() {
        for (const p of players) Object.assign(p, { joined: false, hearts: RULES.hearts, jumps: 0, out: false, presses: [], airUntil: -1, tripAt: -1, clearAt: -1 });
        Object.assign(rope, { period: RULES.warmPeriodS, sincePass: 0, passes: 0, turning: true });
        pending.length = 0;
        Object.assign(run, { passes: 0, startedAt: 0, winner: 0, best: storage.get(), isBest: false });
        warmPasses = 0;
      },
      press(player, button) {
        if (button !== BUTTONS.UP) return;
        const p = players[player];
        if (!p || p.out) return;
        const c = core.core;
        if (c.state === STATES.READY && !p.joined) { p.joined = true; core.fx('join', p.player); }
        if (!p.joined) return;
        p.presses.push(c.clock - c.inputDelayS);
        if (p.presses.length > 6) p.presses.shift();
        p.airUntil = c.clock + RULES.airS - c.inputDelayS;
        core.fx('hop', p.player);
      },
      ready(dt) {
        // The warm-up: the rope turns slowly and trips nobody. Whoever jumps is in.
        rope.sincePass += dt;
        if (rope.sincePass >= rope.period) {
          rope.sincePass -= rope.period;
          warmPasses += 1;
          core.fx('tick', 0);
          if (warmPasses >= RULES.warmPasses && players.some((p) => p.joined)) { toCount(); return; }
        }
        if (core.core.stateTime >= RULES.warmIdleS && !players.some((p) => p.joined)) core.enter(STATES.TITLE);
      },
      play(dt) {
        const c = core.core;
        rope.sincePass += dt;
        if (rope.sincePass >= rope.period) {
          rope.sincePass -= rope.period;
          rope.passes += 1;
          pending.push({ at: c.clock - rope.sincePass, n: rope.passes });
          core.fx('tick', rope.passes);
          rope.period = Math.max(RULES.periodMinS, rope.period * RULES.periodStep);
        }
        while (pending.length && c.clock >= pending[0].at + RULES.earlyS + c.inputDelayS) judge(pending.shift());
      },
      snapshot() {
        return { rope: { ...rope }, passes: run.passes, winner: run.winner,
                 players: players.map((p) => ({ player: p.player, joined: p.joined, hearts: p.hearts, jumps: p.jumps, out: p.out })) };
      },
    },
  });

  // START in the warm-up skips it: whoever is there plays. With nobody joined yet, everybody is taken as in.
  core.on('state', (e) => {
    if (e.state === STATES.COUNTDOWN && e.prev === STATES.READY) {
      if (!players.some((p) => p.joined)) for (const p of players) p.joined = true;
      rope.turning = false;
      rope.sincePass = 0;
      rope.period = RULES.periodStartS;
    }
    if (e.state === STATES.PLAYING && e.prev === STATES.COUNTDOWN) {
      rope.turning = true;
      if (!run.startedAt) run.startedAt = core.core.clock;
      rope.sincePass = 0;                                 // the rope starts a fresh turn (also after a pause)
      pending.length = 0;
    }
  });

  function toCount() { core.startCount(3); }

  function judge(pass) {
    const scale = core.core.reactionScale;
    let tripped = 0;
    for (const p of players) {
      if (!p.joined || p.out) continue;
      const ok = p.presses.some((t) => t >= pass.at - RULES.airS * scale && t <= pass.at + RULES.earlyS * scale);
      if (ok) { p.jumps += 1; p.clearAt = core.core.clock; }
      else {
        p.hearts -= 1; p.tripAt = core.core.clock; tripped += 1;
        if (p.hearts <= 0) p.out = true;
      }
    }
    run.passes = pass.n;
    if (tripped) core.fx('trip', tripped);
    const playing = players.filter((p) => p.joined);
    const standing = playing.filter((p) => !p.out);
    core.emit('score', { score: Math.max(0, ...playing.map((p) => p.jumps)), passes: run.passes,
                         players: playing.map((p) => ({ player: p.player, jumps: p.jumps, hearts: p.hearts, out: p.out })) });
    const over = playing.length > 1 ? standing.length <= 1 : standing.length === 0;
    if (!over) return;
    rope.turning = false;
    run.winner = playing.length > 1 ? (standing.length === 1 ? standing[0].player : 0) : 0;
    const score = Math.max(0, ...playing.map((p) => p.jumps));
    run.isBest = score > run.best;
    if (run.isBest) { run.best = score; storage.set(score); }
    core.fx(run.isBest ? 'best' : 'over');
    core.finish({ score, best: run.best, isBest: run.isBest, winner: run.winner, duel: playing.length > 1,
                  durationMs: Math.round((core.core.clock - run.startedAt) * 1000),
                  players: playing.map((p) => ({ player: p.player, jumps: p.jumps, hearts: p.hearts })) });
  }

  return {
    players, rope, run, RULES,
    core: core.core,
    on: core.on, step: core.step, pause: core.pause, resume: core.resume, destroy: core.destroy, snapshot: core.snapshot,
    get state() { return core.state; },
    get warmLeft() { return Math.max(0, RULES.warmPasses - warmPasses); },
  };
}
