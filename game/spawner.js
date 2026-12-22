// Sidestep Ruins: row generator. Pure and seedable: no Three.js, no DOM, runs in Node.
// Implements every fairness rule of docs/GAME_DESIGN.md section 6.
//
// Lanes are indices 0 (left), 1 (centre), 2 (right). A row sits at one track distance `dist`
// (metres from the start line; it reaches the runner when distance run === dist) and blocks 1 or 2 lanes.
// The one exception is the speed bump (`bump`, CONTRACTS ruling 13): it lies across all three lanes and
// must be jumped. It needs no lane change, so it has `jump: true`, an empty `lanes` / `mask` 0, and
// passes the safe lane and the open lanes of the row before it straight through.

export const LANE_X = Object.freeze([-1.6, 0, 1.6]);
export const LANE_WIDTH = 1.6;
export const SPAWN_AHEAD = 60;            // obstacles appear this many metres ahead of the runner

export const SPEED_START = 9;
export const SPEED_CAP = 16;
export const SPEED_RAMP = 0.1;            // m/s per second
export const GAP_START = 2.8;
export const GAP_FLOOR = 1.8;
export const GAP_RAMP = 0.0125;           // s per second
export const SPACING_MARGIN = 0.6;        // m/s added to the ramp speed when turning a gap into metres

export const T_BUMPS = 0;                 // bumps (jump rows) may be planned from here; row 1 is never one,
                                          // so the first bump is row 2 and reaches the runner about 9 s in
export const BUMP_CHANCE = 1 / 3;         // per row that does not follow a bump: about one row in four overall
export const T_VINES = 15;                // vines allowed from here
export const T_GATES = 40;                // gates and full crosses allowed from here
export const BREATHER_EVERY = 6;          // one breather after every 6 rows
export const BREATHER_GAP = 1.5;          // x g
export const CROSS_GAP = 1.6;             // x g
export const MOVE_CHANCE = 0.7;
export const GEM_CHANCE = 0.5;
export const GEM_FIRST_OFFSET = 4;        // last gem sits this far before its row
export const GEM_STEP = 2;

export const TYPES = Object.freeze({ PILLAR: 'pillar', BOULDER: 'boulder', VINES: 'vines', GATE: 'gate', BUMP: 'bump' });

/** Ramp speed in m/s at play time t (seconds since GO). Never includes the slow-down after a hit. */
export function rampSpeed(t) {
  return Math.min(SPEED_CAP, SPEED_START + SPEED_RAMP * Math.max(0, t));
}

/** Minimum real-time gap between rows, in seconds, at play time t. */
export function rowGap(t) {
  return Math.max(GAP_FLOOR, GAP_START - GAP_RAMP * Math.max(0, t));
}

/** Base spacing in metres between rows spawned at play time t (before reactionScale and multipliers). */
export function rowSpacing(t) {
  return rowGap(t) * Math.min(SPEED_CAP, rampSpeed(t) + SPACING_MARGIN);
}

/** Small fast seedable PRNG, returns floats in [0, 1). */
export function mulberry32(seed) {
  let a = (seed >>> 0) || 0x9e3779b9;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = a;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

/** Lane indices set in a 3-bit mask (bit 0 = left). */
export function lanesOf(mask) {
  const out = [];
  for (let i = 0; i < 3; i++) if (mask & (1 << i)) out.push(i);
  return out;
}

/**
 * True when a runner standing in some open lane of the previous row has no open lane of the next row
 * within one lane: a forced full cross (left edge to right edge or back).
 */
export function forcesFullCross(prevOpenMask, nextOpenMask) {
  for (let p = 0; p < 3; p++) {
    if (!(prevOpenMask & (1 << p))) continue;
    let nearest = 9;
    for (let q = 0; q < 3; q++) {
      if (nextOpenMask & (1 << q)) nearest = Math.min(nearest, Math.abs(p - q));
    }
    if (nearest >= 2) return true;
  }
  return false;
}

/**
 * @param {{seed?:number, reactionScale?:number}} [opts]
 * @returns {{reset:(seed?:number)=>void, poll:(t:number, distance:number, emit:(row:object)=>void)=>void}}
 *
 * poll(t, distance, emit): call every simulation step with the play time and the distance run.
 * It calls emit(row) for every row that has come within SPAWN_AHEAD metres. A row is
 * { index, dist, type, lanes, mask, openMask, safe, prevSafe, jump, gapMult, breather, cross,
 *   planT, spawnT, gapSeconds, spacing, gems:[{lane, dist}] }.
 * `jump` is true for a row that must be jumped (a bump): lanes [], mask 0, never a cross, safe === prevSafe,
 * and openMask is the open lanes of the row before it (where a runner may still be standing).
 */
export function createSpawner(opts = {}) {
  const scale = Math.max(1, Number(opts.reactionScale) || 1);   // gaps may only get longer
  let rng = mulberry32(opts.seed ?? 1);
  // Bumps draw from their own stream, so the lane course of a seed is the same with or without them.
  let bumpRng = mulberry32(((opts.seed ?? 1) ^ 0x5bd1e995) >>> 0);
  let hadBump = false;
  let lastWasBump = false;
  let safe = 1;
  let prevOpenMask = 7;
  let count = 0;
  let lastDist = 0;
  let planned = null;
  let hadVines = false;
  let hadGate = false;

  function reset(seed) {
    if (seed !== undefined) {
      rng = mulberry32(seed);
      bumpRng = mulberry32((seed ^ 0x5bd1e995) >>> 0);
    }
    hadBump = false;
    lastWasBump = false;
    safe = 1;
    prevOpenMask = 7;
    count = 0;
    lastDist = 0;
    planned = null;
    hadVines = false;
    hadGate = false;
  }

  // Decide the content of the next row at play time t. The gap in front of it is fixed here as a
  // multiplier; the metres are worked out when it spawns.
  function plan(t) {
    const index = count + 1;
    const vinesOk = t >= T_VINES;
    const gatesOk = t >= T_GATES;
    const crossOk = t >= T_GATES;
    const breather = index > 1 && (index - 1) % BREATHER_EVERY === 0;

    // 0. speed bump: the second row of a run is one (the first planned from T_BUMPS on, and row 1 is
    //    always a lane row), so the jump is met early; then about one row in four, never two in a
    //    row, and never while a vine or gate introduction is waiting. It changes nothing about the lanes.
    if (t >= T_BUMPS && index > 1 && !lastWasBump) {
      const introWaiting = (vinesOk && !hadVines) || (gatesOk && !hadGate);
      if (!hadBump || (!introWaiting && bumpRng() < BUMP_CHANCE)) {
        const gemCount = breather ? 5 : bumpRng() < GEM_CHANCE ? 3 : 0;   // gems lead up to it, none on it
        hadBump = true;
        lastWasBump = true;
        count = index;
        return {
          index, dist: 0, type: TYPES.BUMP, lanes: [], mask: 0, openMask: prevOpenMask, safe, prevSafe: safe,
          jump: true, gapMult: breather ? BREATHER_GAP : 1, breather, cross: false,
          planT: t, spawnT: 0, gapSeconds: 0, spacing: 0, gemCount, gems: [],
        };
      }
    }
    lastWasBump = false;

    // 1. next safe lane
    let next = safe;
    if (rng() < MOVE_CHANCE) {
      if (safe === 1) next = rng() < 0.5 ? 0 : 2;
      else next = crossOk && rng() < 0.3 ? 2 - safe : 1;
    }

    // 2. single or double block that leaves the safe lane open
    const pDouble = !vinesOk ? 0 : gatesOk ? 0.5 : 0.35;
    let mask = 0;
    if (rng() < pDouble) {
      mask = 7 & ~(1 << next);
      if (next === 1 && !gatesOk) mask = 0;                     // left+right needs a gate
    }
    const pick = rng();                                          // drawn always: keeps the stream stable
    if (mask === 0) {
      if (next !== safe) mask = 1 << safe;                      // block the lane the runner comes from
      else {
        const others = [0, 1, 2].filter((l) => l !== next);
        mask = 1 << others[pick < 0.5 ? 0 : 1];
      }
    }

    // 3. no forced full cross unless it is allowed; a single block never forces one
    let openMask = 7 & ~mask;
    if (forcesFullCross(prevOpenMask, openMask) && !crossOk) {
      mask = next !== safe ? 1 << safe : 1 << (next === 1 ? (pick < 0.5 ? 0 : 2) : 1);
      openMask = 7 & ~mask;
    }

    // 4. each new obstacle is introduced on schedule instead of by luck: the first row planned after
    //    15 s is a vine curtain, the first after 40 s is a gate with the centre open (never a cross)
    let forcedType = null;
    if (gatesOk && !hadGate) {
      next = 1;
      mask = 5;
      forcedType = TYPES.GATE;
    } else if (vinesOk && !hadVines) {
      const edges = safe === 1 ? (pick < 0.5 ? [0, 2] : [2, 0]) : [safe];
      for (const edge of edges) {
        if (forcesFullCross(prevOpenMask, 1 << edge)) continue;
        next = edge;
        mask = 7 & ~(1 << edge);
        forcedType = TYPES.VINES;
        break;
      }
    }
    openMask = 7 & ~mask;
    const cross = forcesFullCross(prevOpenMask, openMask) || Math.abs(next - safe) === 2;

    // 5. type
    const lanes = lanesOf(mask);
    const typePick = rng();
    let type;
    if (forcedType) type = forcedType;
    else if (lanes.length === 1) type = typePick < 0.5 ? TYPES.PILLAR : TYPES.BOULDER;
    else if (mask === 5) type = TYPES.GATE;
    else type = gatesOk && typePick < 0.5 ? TYPES.GATE : TYPES.VINES;
    if (type === TYPES.VINES) hadVines = true;
    if (type === TYPES.GATE) hadGate = true;

    // 6. gems lead the eye to the open lane
    const gemPick = rng();
    const gemCount = breather ? 5 : index === 1 || gemPick < GEM_CHANCE ? 3 : 0;

    const row = {
      index, dist: 0, type, lanes, mask, openMask, safe: next, prevSafe: safe, jump: false,
      gapMult: Math.max(breather ? BREATHER_GAP : 1, cross ? CROSS_GAP : 1),
      breather, cross, planT: t, spawnT: 0, gapSeconds: 0, spacing: 0, gemCount, gems: [],
    };
    safe = next;
    prevOpenMask = openMask;
    count = index;
    return row;
  }

  function poll(t, distance, emit) {
    for (let guard = 0; guard < 8; guard++) {
      if (!planned) planned = plan(t);
      const spacing = planned.gapMult * rowSpacing(t) * scale;
      const dist = planned.index === 1 ? distance + SPAWN_AHEAD : lastDist + spacing;
      if (dist - distance > SPAWN_AHEAD) return;
      const row = planned;
      planned = null;
      row.dist = dist;
      row.spawnT = t;
      row.gapSeconds = rowGap(t) * scale;
      row.spacing = row.index === 1 ? 0 : spacing;
      for (let i = 0; i < row.gemCount; i++) {
        row.gems.push({ lane: row.safe, dist: dist - GEM_FIRST_OFFSET - GEM_STEP * (row.gemCount - 1 - i) });
      }
      lastDist = dist;
      emit(row);
    }
  }

  return { reset, poll };
}
