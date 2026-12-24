// Storm Flyer: a one-player minigame (docs/CONTRACTS.md rulings 15.4 and 22).
// Buttons read: UP (climb one height), DOWN (drop one height), START (start, pause).
import { createMiniGame } from '../mini/kit.js';
import { createSim } from './sim.js';
import { createView, ASSET_IDS } from './view.js';

export const meta = {
  id: 'plane',
  title: 'Storm Flyer',
  players: 1,
  buttons: ['UP', 'DOWN', 'START'],
  motion: { detectors: ['jump', 'squat', 'handsUp'], settings: {} },
  how: [
    { button: 'UP', text: 'JUMP to climb' },
    { button: 'DOWN', text: 'SQUAT to dive' },
    { button: 'START', text: 'START begins and pauses' },
  ],
};

const CUES = {
  climb: [['triangle', 420, 700, 0, 0.12, 0.16]],
  dive: [['triangle', 520, 300, 0, 0.12, 0.16]],
  edge: [['square', 160, 160, 0, 0.05, 0.1]],
  pass: [['square', 700, 700, 0, 0.05, 0.1]],
  star: [['square', 880, 1320, 0, 0.14, 0.18]],
  crash: [['sawtooth', 260, 60, 0, 0.4, 0.28]],
};

export function createGame(cfg) {
  return createMiniGame({ meta, cfg, createSim, createView, assetIds: ASSET_IDS, cues: CUES, bestKey: 'plane.best' });
}
