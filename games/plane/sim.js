// Storm Flyer: the rules (pure, steppable, no browser). Built on the minigame kit's core.
//
// A small plane flies to the right through five heights. Mountains rise from below, storm clouds hang from
// above, balloons drift in between. JUMP (UP) climbs one height, SQUAT (DOWN) drops one. Fly through the
// open height of every wall, pick up stars on the way. Three hearts; a crash costs one. It gets faster.
//
// Every wall leaves at least one height open, and that height is never further from the last open one than
// a body can move in the time between the two walls (`moveS` per height on top of `gapS`).
import { BUTTONS } from '../../controller/controller.js';
import { createCore, STATES } from '../mini/kit.js';

export { STATES };

export const RULES = Object.freeze({
  lanes: 5,                // heights, 0 = lowest
  startLane: 2,
  hearts: 3,
  gapStartS: 2.6,          // time between walls at the start...
  gapMinS: 1.5,            // ...and at full speed
  gapStep: 0.96,           // each wall passed the gap gets this much shorter
  moveS: 0.55,             // extra time per height the player has to change between two walls
  firstWallS: 3.0,         // the first wall arrives this long after GO
  leadStartS: 3.0,         // how long a wall is on screen before it arrives, at the start...
  leadMinS: 2.0,           // ...and at full speed (the picture gets faster)
  safeS: 1.2,              // no second crash this soon after one
  wallScore: 10,
  starScore: 25,
  aheadS: 8,               // walls are made this far ahead
});

/** What a wall is made of, per height: '' open, 'm' mountain, 's' storm cloud, 'b' balloon. */
function buildWall(random, open, level) {
  const cells = Array(RULES.lanes).fill('');
  const roll = random();
  const hard = Math.min(0.55, 0.12 + level * 0.07);            // share of walls with only one open height
  if (roll < hard) {
    for (let i = 0; i < RULES.lanes; i++) if (i !== open) cells[i] = i < open ? 'm' : 's';
    return { cells, kind: 'gate' };
  }
  if (roll < hard + (1 - hard) * 0.36 && open > 0) {
    for (let i = 0; i < open; i++) cells[i] = 'm';
    return { cells, kind: 'mountain' };
  }
  if (roll < hard + (1 - hard) * 0.72 && open < RULES.lanes - 1) {
    for (let i = open + 1; i < RULES.lanes; i++) cells[i] = 's';
    return { cells, kind: 'storm' };
  }
  const others = [];
  for (let i = 0; i < RULES.lanes; i++) if (i !== open) others.push(i);
  const n = 2 + (level >= 2 && random() < 0.5 ? 1 : 0);
  for (let k = 0; k < n && others.length; k++) cells[others.splice(Math.floor(random() * others.length), 1)[0]] = 'b';
  return { cells, kind: 'balloons' };
}

/**
 * @param {{controllers:object[], options?:{inputDelayMs?:number, reactionScale?:number, seed?:number}, storage?:{get:Function,set:Function}}} deps
 */
export function createSim({ controllers, options = {}, storage = { get: () => 0, set() {} } }) {
  const plane = { lane: RULES.startLane, movedAt: -1, from: RULES.startLane, hearts: RULES.hearts, safeUntil: -1, crashAt: -1 };
  const run = { t: 0, passed: 0, stars: 0, score: 0, best: storage.get(), isBest: false, gap: RULES.gapStartS, lastOpen: RULES.startLane, nextAt: 0, made: 0 };
  const walls = [];          // { at, cells, kind, open, judged, hit }
  const stars = [];          // { at, lane, taken, judged }

  const core = createCore({
    controllers: controllers.slice(0, 1), options,
    hooks: {
      begin() {
        Object.assign(plane, { lane: RULES.startLane, movedAt: -1, from: RULES.startLane, hearts: RULES.hearts, safeUntil: -1, crashAt: -1 });
        Object.assign(run, { t: 0, passed: 0, stars: 0, score: 0, best: storage.get(), isBest: false,
                             gap: RULES.gapStartS, lastOpen: RULES.startLane, nextAt: RULES.firstWallS, made: 0 });
        walls.length = 0; stars.length = 0;
        fill();
      },
      press(player, button) {
        if (core.core.state !== STATES.PLAYING) return;
        const dir = button === BUTTONS.UP ? 1 : button === BUTTONS.DOWN ? -1 : 0;
        if (!dir) return;
        const to = Math.max(0, Math.min(RULES.lanes - 1, plane.lane + dir));
        if (to === plane.lane) { core.fx('edge'); return; }
        plane.from = plane.lane; plane.lane = to; plane.movedAt = run.t;
        core.fx(dir > 0 ? 'climb' : 'dive');
      },
      play(dt) {
        run.t += dt;
        fill();
        const late = core.core.inputDelayS;       // a press on its way from the camera still counts
        for (const star of stars) {
          if (star.judged || run.t < star.at + late) continue;
          star.judged = true;
          if (plane.lane === star.lane) { star.taken = true; run.stars += 1; run.score += RULES.starScore; core.fx('star'); score(); }
        }
        for (const wall of walls) {
          if (wall.judged || run.t < wall.at + late) continue;
          wall.judged = true;
          if (wall.cells[plane.lane] && run.t >= plane.safeUntil) {
            wall.hit = true;
            plane.hearts -= 1; plane.crashAt = run.t; plane.safeUntil = run.t + RULES.safeS;
            core.fx('crash');
            if (plane.hearts <= 0) { end(); return; }
          } else if (!wall.cells[plane.lane]) {
            run.passed += 1; run.score += RULES.wallScore; core.fx('pass');
          }
          score();
        }
        while (walls.length && walls[0].at < run.t - 2) walls.shift();
        while (stars.length && stars[0].at < run.t - 2) stars.shift();
      },
      snapshot() {
        return { t: run.t, lane: plane.lane, hearts: plane.hearts, passed: run.passed, stars: run.stars, score: run.score,
                 walls: walls.filter((w) => !w.judged).map((w) => ({ in: w.at - run.t, cells: w.cells.join(','), open: w.open })) };
      },
    },
  });

  function fill() {
    const random = core.core.random;
    while (run.nextAt < run.t + RULES.aheadS) {
      const level = Math.floor(run.made / 8);
      const reach = level >= 3 ? 3 : 2;
      let open;
      do { open = run.lastOpen + Math.round((random() * 2 - 1) * reach); } while (open < 0 || open >= RULES.lanes);
      if (run.made === 0) open = Math.max(1, Math.min(RULES.lanes - 2, open));
      const moves = Math.abs(open - run.lastOpen);
      const at = run.made === 0 ? run.nextAt : run.nextAt + moves * RULES.moveS * core.core.reactionScale;
      const wall = { at, ...buildWall(random, open, level), open, judged: false, hit: false };
      // a star half-way to this wall, on the way from the last open height to this one
      if (run.made > 0 && random() < 0.7) {
        const lane = moves ? run.lastOpen + Math.sign(open - run.lastOpen) * Math.ceil(moves / 2) : open;
        stars.push({ at: (walls.length ? walls[walls.length - 1].at : 0) * 0.5 + at * 0.5, lane, taken: false, judged: false });
      }
      walls.push(wall);
      run.made += 1;
      run.lastOpen = open;
      run.gap = Math.max(RULES.gapMinS, run.gap * RULES.gapStep);
      run.nextAt = at + run.gap * core.core.reactionScale;
    }
  }

  function score() { core.emit('score', { score: run.score, passed: run.passed, stars: run.stars, hearts: plane.hearts }); }

  function end() {
    run.isBest = run.score > run.best;
    if (run.isBest) { run.best = run.score; storage.set(run.score); }
    core.fx(run.isBest ? 'best' : 'over');
    core.finish({ score: run.score, best: run.best, isBest: run.isBest, passed: run.passed, stars: run.stars,
                  durationMs: Math.round(run.t * 1000) });
  }

  return {
    plane, run, walls, stars, RULES,
    core: core.core,
    /** How long a wall is on screen before it arrives, now. */
    get leadS() {
      const k = (RULES.gapStartS - run.gap) / (RULES.gapStartS - RULES.gapMinS);
      return RULES.leadStartS + (RULES.leadMinS - RULES.leadStartS) * Math.max(0, Math.min(1, k));
    },
    on: core.on, step: core.step, pause: core.pause, resume: core.resume, destroy: core.destroy, snapshot: core.snapshot,
    get state() { return core.state; },
  };
}
