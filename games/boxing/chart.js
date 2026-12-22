// Beat Boxing: the song and its moves. Pure: no DOM, no audio, no clock. Everything is a function of
// the seed. A song is a list of sections, each with its own tempo; a chart is the list of cues (the
// moves the coach calls), each with the beat it lands on, the second it lands on, and how long before
// that it is announced.
//
// Fairness rules (CHART_RULES, checked when a cue is placed and again by validateChart):
//   - cues sit on a half-beat grid and no two are closer than half a beat;
//   - punches are never closer than 0.25 s and never more than 4 in any second; the same hand never
//     twice within a beat; after two punches half a beat apart (a one-two) the next is a beat away;
//   - after a duck the next punch is at least two beats away (so more than one beat at any tempo);
//   - after a guard the next punch is at least a beat away; a held move is at least a beat after a punch;
//   - held moves (duck, guard) are at least four beats apart, so the next one is announced only after
//     the last one has passed;
//   - a punch is announced 2 beats ahead, a held move 3 beats ahead, never less than 0.9 s.

export const MOVES = Object.freeze({
  left:  Object.freeze({ type: 'left',  button: 'X',    held: false }),
  right: Object.freeze({ type: 'right', button: 'B',    held: false }),
  duck:  Object.freeze({ type: 'duck',  button: 'DOWN', held: true }),
  guard: Object.freeze({ type: 'guard', button: 'Y',    held: true }),
});

export const SECTIONS = Object.freeze([
  Object.freeze({ id: 'warmup', name: 'WARM-UP', bpm: 90,  bars: 8 }),
  Object.freeze({ id: 'combos', name: 'COMBOS',  bpm: 100, bars: 8 }),
  Object.freeze({ id: 'ducks',  name: 'DUCK',    bpm: 110, bars: 8 }),
  Object.freeze({ id: 'guards', name: 'GUARD',   bpm: 120, bars: 8 }),
  Object.freeze({ id: 'finale', name: 'FINALE',  bpm: 130, bars: 10 }),
]);

export const CHART_RULES = Object.freeze({
  gridBeats: 0.5,           // cues sit on half beats
  minGapBeats: 0.5,         // any two cues
  minPunchGapS: 0.25,       // any two punches: at most 4 a second
  maxPunchesPerS: 4,
  sameHandBeats: 1,         // the same hand again
  afterDoubleBeats: 1,      // after two punches closer than a beat, the next punch waits this long
  duckToPunchBeats: 2,
  guardToPunchBeats: 1,
  punchToHeldBeats: 1,
  heldToHeldBeats: 4,
  firstCueBeat: 4,          // the first bar is always empty
  punchLeadBeats: 2,
  heldLeadBeats: 3,
  minLeadS: 0.9,
});

const EPS = 1e-6;

/** Small seedable generator (mulberry32). Returns a function giving numbers in [0, 1). */
export function mulberry32(seed) {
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
 * Lay the sections end to end.
 * @returns {{sections:object[], beats:number, length:number, beatTime:(b:number)=>number,
 *            beatAt:(t:number)=>number, sectionOfBeat:(b:number)=>object, sectionAt:(t:number)=>object}}
 * beatTime and beatAt carry on in a straight line before the first beat and after the last one.
 */
export function buildSong(sections = SECTIONS) {
  const list = [];
  let beat0 = 0;
  let t0 = 0;
  sections.forEach((s, index) => {
    const beats = s.bars * 4;
    const beatS = 60 / s.bpm;
    const t1 = t0 + beats * beatS;
    list.push(Object.freeze({ ...s, index, beat0, beats, beatS, t0, t1 }));
    beat0 += beats;
    t0 = t1;
  });
  const total = beat0;
  const length = t0;
  const first = list[0];
  const last = list[list.length - 1];

  function sectionOfBeat(b) {
    for (let i = list.length - 1; i > 0; i--) if (b >= list[i].beat0 - EPS) return list[i];
    return first;
  }
  function sectionAt(t) {
    for (let i = list.length - 1; i > 0; i--) if (t >= list[i].t0 - EPS) return list[i];
    return first;
  }
  function beatTime(b) {
    if (b <= 0) return b * first.beatS;
    if (b >= total) return length + (b - total) * last.beatS;
    const s = sectionOfBeat(b);
    return s.t0 + (b - s.beat0) * s.beatS;
  }
  function beatAt(t) {
    if (t <= 0) return t / first.beatS;
    if (t >= length) return total + (t - length) / last.beatS;
    const s = sectionAt(t);
    return s.beat0 + (t - s.t0) / s.beatS;
  }
  return Object.freeze({ sections: Object.freeze(list), beats: total, length, beatTime, beatAt, sectionOfBeat, sectionAt });
}

export const SONG = buildSong();

// Patterns for one bar. Each entry is [half-beat 0..7, symbol]; A is the bar's first hand, B the other
// hand, D a duck, G a guard.
const PATTERNS = Object.freeze({
  combos: [
    [[0, 'A'], [1, 'B'], [4, 'A'], [5, 'B']],     // one-two, one-two
    [[0, 'A'], [2, 'B'], [4, 'A'], [6, 'B']],     // left, right, left, right
    [[0, 'A'], [1, 'B'], [4, 'A']],
    [[0, 'A'], [2, 'B'], [4, 'A'], [5, 'B']],
    [[0, 'A'], [2, 'B'], [4, 'B'], [6, 'A']],
  ],
  ducks: [
    [[0, 'A'], [2, 'B'], [4, 'D']],
    [[0, 'D'], [4, 'A'], [5, 'B']],
    [[0, 'A'], [1, 'B'], [4, 'D']],
    [[0, 'A'], [2, 'B'], [4, 'A'], [6, 'B']],
    [[0, 'A'], [1, 'B'], [4, 'A'], [5, 'B']],
  ],
  guards: [
    [[0, 'A'], [2, 'B'], [4, 'G']],
    [[0, 'G'], [2, 'A'], [3, 'B']],               // block, then answer with a one-two
    [[0, 'A'], [1, 'B'], [4, 'G'], [6, 'A']],
    [[0, 'D'], [4, 'A'], [6, 'B']],
    [[0, 'A'], [2, 'B'], [4, 'A'], [6, 'B']],
  ],
  finale: [
    [[0, 'A'], [2, 'B'], [4, 'A'], [6, 'B']],
    [[0, 'A'], [2, 'B'], [4, 'D']],
    [[0, 'G'], [2, 'A'], [4, 'B'], [6, 'A']],
    [[0, 'D'], [4, 'A'], [6, 'B']],
    [[0, 'A'], [2, 'A'], [4, 'B'], [6, 'B']],
    [[0, 'A'], [2, 'B'], [4, 'G'], [6, 'B']],
  ],
});

// The first bar of a section shows its new move alone, after two quiet beats at the new tempo.
const OPENERS = Object.freeze({
  combos: [[4, 'A'], [5, 'B']],
  ducks: [[4, 'D']],
  guards: [[4, 'G']],
  finale: [[4, 'A'], [6, 'B']],
});
const LAST_BAR = [[0, 'A'], [2, 'B'], [4, 'A']];

const has = (pattern, symbol) => pattern.some((p) => p[1] === symbol);
const isPunch = (type) => type === 'left' || type === 'right';

/**
 * Why `cand` may not follow the cues already placed (all earlier in time), or null when it may.
 * @param {object[]} cues  placed so far, in time order
 * @param {{type:string, beat:number, t:number}} cand
 */
export function placementError(cues, cand) {
  const R = CHART_RULES;
  if (cand.beat < R.firstCueBeat - EPS) return 'before the first cue beat';
  const punch = isPunch(cand.type);
  let punchesBack = 0;
  for (let i = cues.length - 1; i >= 0; i--) {
    const p = cues[i];
    const beats = cand.beat - p.beat;
    const seconds = cand.t - p.t;
    if (beats > R.heldToHeldBeats + EPS && seconds > 1 + EPS) break;
    if (beats < R.minGapBeats - EPS) return 'closer than half a beat';
    const pPunch = isPunch(p.type);
    if (punch && pPunch) {
      if (seconds < R.minPunchGapS - EPS) return 'punches closer than 0.25 s';
      if (p.type === cand.type && beats < R.sameHandBeats - EPS) return 'same hand within a beat';
      punchesBack += 1;
      if (punchesBack >= R.maxPunchesPerS && seconds < 1 - EPS) return 'more than 4 punches in a second';
    }
    if (punch && p.type === 'duck' && beats < R.duckToPunchBeats - EPS) return 'punch too soon after a duck';
    if (punch && p.type === 'guard' && beats < R.guardToPunchBeats - EPS) return 'punch too soon after a guard';
    if (!punch && pPunch && beats < R.punchToHeldBeats - EPS) return 'held move too soon after a punch';
    if (!punch && !pPunch && beats < R.heldToHeldBeats - EPS) return 'held moves closer than four beats';
  }
  if (punch && cues.length >= 2) {
    const a = cues[cues.length - 1];
    const b = cues[cues.length - 2];
    if (isPunch(a.type) && isPunch(b.type) && a.beat - b.beat < 1 - EPS && cand.beat - a.beat < R.afterDoubleBeats - EPS) {
      return 'three quick punches in a row';
    }
  }
  return null;
}

/**
 * @param {number} seed
 * @param {{song?:object, reactionScale?:number}} [opts]   reactionScale 1..2 lengthens every announcement
 * @returns {{seed:number, song:object, cues:object[]}}
 * A cue: { i, type:'left'|'right'|'duck'|'guard', button, held, beat, t, lead, section } with t and lead
 * in seconds: it is announced at t - lead and lands at t.
 */
export function generateChart(seed, opts = {}) {
  const song = opts.song || SONG;
  const scale = Math.max(1, Math.min(2, Number(opts.reactionScale) || 1));
  const rnd = mulberry32(seed);
  const cues = [];
  const pick = (list) => list[Math.floor(rnd() * list.length)];

  function make(section, bar, half, symbol, lead) {
    const type = symbol === 'D' ? 'duck' : symbol === 'G' ? 'guard' : (symbol === 'A') === (lead === 'left') ? 'left' : 'right';
    const beat = section.beat0 + bar * 4 + half / 2;
    const move = MOVES[type];
    const leadBeats = move.held ? CHART_RULES.heldLeadBeats : CHART_RULES.punchLeadBeats;
    return {
      i: 0, type, button: move.button, held: move.held, beat, t: song.beatTime(beat),
      lead: Math.max(leadBeats * section.beatS, CHART_RULES.minLeadS) * scale, section: section.index,
    };
  }

  /** The cues of `pattern` that may be placed, in order; `whole` says whether all of them fit. */
  function tryBar(section, bar, pattern, lead) {
    const trial = cues.slice(-8);
    const base = trial.length;
    let whole = true;
    for (const [half, symbol] of pattern) {
      const cue = make(section, bar, half, symbol, lead);
      if (placementError(trial, cue)) whole = false; else trial.push(cue);
    }
    return { placed: trial.slice(base), whole };
  }

  function addBar(section, bar, candidates) {
    const lead = rnd() < 0.5 ? 'left' : 'right';
    let best = null;
    for (let attempt = 0; attempt < 12; attempt++) {
      const got = tryBar(section, bar, pick(candidates), lead);
      if (!best || got.placed.length > best.placed.length) best = got;
      if (got.whole) { best = got; break; }
    }
    for (const cue of best.placed) cues.push(cue);
  }

  for (const section of song.sections) {
    const isLast = section.index === song.sections.length - 1;
    if (section.id === 'warmup' || !PATTERNS[section.id]) {
      // single punches on every second beat; mostly left, right, left, right
      let hand = rnd() < 0.5 ? 'left' : 'right';
      for (let bar = 1; bar < section.bars; bar++) {
        for (const half of [0, 4]) {
          const cue = make(section, bar, half, 'A', hand);
          if (!placementError(cues, cue)) cues.push(cue);
          if (rnd() < 0.7) hand = hand === 'left' ? 'right' : 'left';
        }
      }
      continue;
    }
    const all = PATTERNS[section.id];
    const plain = all.filter((p) => !has(p, 'D') && !has(p, 'G'));
    const withDuck = all.filter((p) => has(p, 'D'));
    const withGuard = all.filter((p) => has(p, 'G'));
    const noGuard = all.filter((p) => !has(p, 'G'));
    let heldTurn = 0;
    for (let bar = 0; bar < section.bars; bar++) {
      if (bar === 0) { addBar(section, bar, [OPENERS[section.id]]); continue; }
      if (isLast && bar === section.bars - 1) { addBar(section, bar, [LAST_BAR]); continue; }
      // every second bar carries a held move (the section's own); the bars between are punches, so
      // nobody squats more than once every two bars
      let candidates = all;
      if (bar % 2 === 0) {
        if (section.id === 'ducks') candidates = withDuck;
        else if (section.id === 'guards') candidates = withGuard;
        else if (section.id === 'finale') candidates = heldTurn++ % 2 === 0 ? withDuck : withGuard;
      } else if (section.id === 'guards') {
        candidates = noGuard;
      } else if (section.id !== 'combos') {
        candidates = plain;
      }
      addBar(section, bar, candidates);
    }
  }

  cues.forEach((cue, i) => { cue.i = i; });
  return { seed: seed >>> 0, song, cues };
}

/** Every rule a chart breaks, as text; an empty list means the chart is fair. */
export function validateChart(chart) {
  const problems = [];
  const { cues, song } = chart;
  const placed = [];
  for (const cue of cues) {
    if (placed.length && cue.t <= placed[placed.length - 1].t) problems.push(`cue ${cue.i}: not in time order`);
    const grid = cue.beat / CHART_RULES.gridBeats;
    if (Math.abs(grid - Math.round(grid)) > EPS) problems.push(`cue ${cue.i}: off the half-beat grid`);
    if (Math.abs(song.beatTime(cue.beat) - cue.t) > EPS) problems.push(`cue ${cue.i}: time does not match its beat`);
    if (cue.lead < CHART_RULES.minLeadS - EPS) problems.push(`cue ${cue.i}: announced less than 0.9 s ahead`);
    if (cue.lead < 2 * song.sectionOfBeat(cue.beat).beatS - EPS) problems.push(`cue ${cue.i}: announced less than 2 beats ahead`);
    if (cue.t >= song.length) problems.push(`cue ${cue.i}: after the end of the song`);
    const why = placementError(placed.slice(-12), cue);
    if (why) problems.push(`cue ${cue.i} (${cue.type} at beat ${cue.beat}): ${why}`);
    placed.push(cue);
  }
  return problems;
}
