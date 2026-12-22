// The console's game list. The shell (app.js) reads this and nothing else to know what can be played.
//
// Each entry's `meta` is the game's permission slip: which buttons it gets, which movement detectors run for
// it and how many players. The console goes by this list and never asks the game's own code, because a game
// runs sealed in a frame (frame.js) and its code is not loaded into the console's page at all.
// games/test/registry.test.mjs checks that the slip and the game's own `meta` say the same.
// `labels` are words that differ from the shell's own for this game, per input mode (the shell's say
// "STEP LEFT" / "LEFT ARROW", which is wrong where left means a punch).
// `module` and `assets` are relative to the project root. A game's own `meta` export (ruling 15.4 in
// docs/CONTRACTS.md) overrides the `meta` given here; Diken Delivery predates that and has none.

export const GAMES = [
  {
    id: 'delivery', module: './game/game.js', assets: './assets/themes/diken/',
    blurb: 'Overtake the traffic, jump the speed bumps',
    meta: {
      id: 'delivery', title: 'Diken Delivery', players: 1,
      buttons: ['LEFT', 'RIGHT', 'UP', 'START'],
      motion: { detectors: ['sideStep', 'jump', 'handsUp'], settings: {} },
      how: [{ button: 'LEFT', text: 'STEP aside to change lane' }, { button: 'UP', text: 'JUMP the speed bumps' }],
    },
  },
  { id: 'keeper', module: './games/keeper/game.js', assets: './assets/games/keeper/', blurb: 'Read the striker, save the penalty',
    labels: { camera: { jump: 'JUMP', squat: 'SQUAT' }, keyboard: {} },
    meta: { id: 'keeper', title: 'Penalty Keeper', players: 1, buttons: ['LEFT', 'RIGHT', 'UP', 'DOWN', 'START'],
            motion: { detectors: ['sideStep', 'jump', 'squat', 'handsUp'], settings: {} } } },
  { id: 'boxing', module: './games/boxing/game.js', assets: './assets/games/boxing/', blurb: 'Punch, duck and guard on the beat',
    labels: { camera: { left: 'LEFT', right: 'RIGHT', again: 'HANDS UP', skip: 'HANDS UP = SKIP', doDuck: 'SQUAT', doGuard: 'FISTS UP' },
              keyboard: { left: 'J', right: 'L', punchLeft: 'J = LEFT PUNCH', punchRight: 'L = RIGHT PUNCH', doDuck: 'DOWN ARROW = DUCK',
                          doGuard: 'I = GUARD', again: 'PRESS ENTER', skip: 'ENTER = SKIP' } },
    meta: { id: 'boxing', title: 'Beat Boxing', players: 1, buttons: ['X', 'B', 'DOWN', 'Y', 'START'],
            motion: { detectors: ['punch', 'squat', 'guard', 'handsUp'], settings: { startHoldMs: 900 } } } },
  { id: 'hurdles', module: './games/hurdles/game.js', assets: './assets/games/hurdles/', blurb: 'Two players: run on the spot, jump the hurdles',
    labels: { camera: { jump: 'JUMP', start: 'HANDS UP', resume: 'HANDS UP', skip: 'SKIP' },
              keyboard: { jump: 'JUMP (W / UP)', run: 'TAP F / TAP SLASH', join: 'TAP TO JOIN', start: 'ENTER', resume: 'ENTER' } },
    meta: { id: 'hurdles', title: 'Hurdle Duel', players: 2, buttons: ['A', 'UP', 'START'],
            motion: { detectors: ['run', 'jump', 'handsUp'], settings: { runJumpExtra: 0.05 } } } },
];

const ROOT = new URL('../', import.meta.url);

/**
 * Everything the console needs to know about a game without running any of its code: the list entry, its
 * permission slip, where its art is and the art list (null when there is none: games draw placeholders).
 */
export async function describeGame(id, { theme = 'diken' } = {}) {
  const entry = GAMES.find((g) => g.id === id);
  if (!entry) return null;
  const ruins = id === 'delivery' && theme === 'ruins';
  const assetsUrl = new URL(ruins ? './assets/' : entry.assets, ROOT).href;
  let manifest = null;
  try {
    const response = await fetch(`${assetsUrl}manifest.json`);
    if (response.ok) manifest = await response.json();
  } catch { manifest = null; }
  const meta = { ...entry.meta, ...(ruins ? { title: 'Sidestep Ruins' } : {}) };
  return { entry, meta, manifest, assetsUrl };
}

/** Load a game's code and return its createGame. Call this only where a game is allowed to run. */
export async function importGame(id) {
  const entry = GAMES.find((g) => g.id === id);
  if (!entry) throw new Error(`Unknown game: ${id}`);
  const mod = await import(new URL(entry.module, ROOT).href);
  if (typeof mod.createGame !== 'function') throw new Error(`${id} has no createGame`);
  return mod.createGame;
}

// This public copy carries only some of the games.
GAMES.splice(0, GAMES.length, ...GAMES.filter((g) => ["delivery"].includes(g.id)));
