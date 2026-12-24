// Jump Rope Duel: a minigame for one or two players (docs/CONTRACTS.md rulings 15.4 and 22).
// Buttons read, per player: UP (a jump), START (start, skip the warm-up, pause).
import { createMiniGame } from '../mini/kit.js';
import { createSim } from './sim.js';
import { createView, ASSET_IDS } from './view.js';

export const meta = {
  id: 'rope',
  title: 'Jump Rope Duel',
  players: 2,
  buttons: ['UP', 'START'],
  motion: { detectors: ['jump', 'handsUp'], settings: {} },
  how: [
    { button: 'UP', text: 'JUMP every time the rope comes round' },
    { button: 'START', text: 'START begins and pauses' },
  ],
};

const CUES = {
  tick: (n) => [['square', 300 + Math.min(n, 40) * 8, 300 + Math.min(n, 40) * 8, 0, 0.06, 0.16]],
  hop: [['triangle', 420, 640, 0, 0.1, 0.12]],
  join: [['square', 660, 990, 0, 0.18, 0.2]],
  trip: [['sawtooth', 220, 90, 0, 0.3, 0.25]],
};

export function createGame(cfg) {
  return createMiniGame({ meta, cfg, createSim, createView, assetIds: ASSET_IDS, cues: CUES, bestKey: 'rope.best' });
}
