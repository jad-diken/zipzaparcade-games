// Beat Boxing: everything on screen, on one 2D canvas. The layout is 1920 x 1080 and is scaled to the
// container. Built for a TV seen from 3 m: one colour per move (left blue, right red, duck yellow, guard
// green), very large type, a dark outline round everything.
//
// The renderer reads the simulation every frame and never writes to it. All motion is a function of
// sim time (sim.clock, sim.songT), not of the frame timer, so a picture taken after debug.step() is
// exactly the picture of that moment. Art comes from `assets` by id; whatever is missing is drawn here
// as flat blocks, so the game looks complete with no images at all. Pictures are enlarged by a whole
// number of their own pixels and never smoothed.
//
// All wording that names an input comes from `labels`; this file never says how the player is playing.
import { READY_STEPS, RULES } from './sim.js';

export const W = 1920;
export const H = 1080;

export const DEFAULT_LABELS = Object.freeze({
  title: 'BEAT BOXING', start: 'START', resume: 'START', paused: 'PAUSED', pausedByPlayer: 'PAUSED',
  left: 'LEFT', right: 'RIGHT', duck: 'DUCK', guard: 'GUARD',
  punchLeft: 'PUNCH LEFT', punchRight: 'PUNCH RIGHT', doDuck: 'DUCK', doGuard: 'GUARD',
  skip: 'START = SKIP', getReady: 'GET READY', go: 'GO!', round: 'ROUND',
  perfect: 'PERFECT', good: 'GOOD', miss: 'MISS', wrongHand: 'WRONG HAND', combo: 'COMBO', energy: 'ENERGY',
  win: 'YOU WIN!', lose: 'OUT OF ENERGY', best: 'BEST', newBest: 'NEW BEST!', again: 'START',
  late: 'LATE', early: 'EARLY', onBeat: 'ON THE BEAT', punches: 'PUNCHES',
});

const COL = Object.freeze({
  left: '#35b6ff', right: '#ff4b3a', duck: '#ffd23f', guard: '#3ddc84',
  ink: '#14101c', white: '#fff8e1', gold: '#ffd23f', bad: '#ff5a4d', skin: '#c98a5e', glove: '#d7263d',
});

const L = Object.freeze({
  coach: { x: 960, base: 930, h: 720 },                 // standing point; height from there to the top of the frame
  ring: { left: { x: 430, y: 632 }, right: { x: 1490, y: 632 }, r: 118 },
  padFrom: { left: { x: 616, y: 322 }, right: { x: 1304, y: 322 } },     // the placeholder coach's pad
  duck: { y: 480, x0: 230, x1: 1690, fromY: 320, h: 66 },
  guard: { x: 960, y: 610, r: 215, from: { x: 1128, y: 250 } },
  glove: { left: { x: 430, base: 1150 }, right: { x: 1490, base: 1150 }, h: 430 },
});

const TAU = Math.PI * 2;
const FONT = 'ui-rounded, "SF Pro Rounded", "Arial Rounded MT Bold", "Nunito", "Trebuchet MS", system-ui, sans-serif';
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a, b, t) => a + (b - a) * t;
const frac = (v) => v - Math.floor(v);

/**
 * @param {{container:HTMLElement, assets:object, sim:object, labels?:object}} cfg   assets: see assets.js
 * @returns {{resize:(w:number, h:number)=>void, draw:()=>void, dispose:()=>void, info:()=>object, canvas:HTMLCanvasElement}}
 */
export function createRenderer(cfg) {
  const { container, assets, sim } = cfg;
  const labels = { ...DEFAULT_LABELS, ...(cfg.labels || {}) };
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;display:block;background:#0d0a14;image-rendering:pixelated';
  container.appendChild(canvas);
  const g = canvas.getContext('2d', { alpha: false });
  const view = { scale: 1, ox: 0, oy: 0, bw: 1, bh: 1 };
  const coachGlove = assets.colors.coachGlove || COL.glove;

  // ---------------------------------------------------------------- things that happened (from the sim)
  const bursts = [];           // { x, y, color, at, big, r }
  const words = [];            // { text, x, y, color, at }
  let shake = { at: -10, amp: 0, dx: 0, dy: 0, dur: 0.16 };
  let flash = { at: -10, color: '255,60,40' };
  let banner = { at: -10, top: '', text: '' };
  let coachHit = { at: -10, kind: 'hit', move: 'left' };
  let countAt = -10;
  let duckAmt = 0;
  let guardAmt = 0;
  let lastClock = sim.clock;
  let drawn = 0;

  const spot = (move) => (move === 'left' ? { x: L.ring.left.x, y: L.ring.left.y - 190 }
    : move === 'right' ? { x: L.ring.right.x, y: L.ring.right.y - 190 }
      : move === 'duck' ? { x: 960, y: L.duck.y + 150 } : { x: 960, y: L.guard.y - 285 });
  const centre = (move) => (move === 'left' ? L.ring.left : move === 'right' ? L.ring.right
    : move === 'duck' ? { x: 960, y: L.duck.y } : L.guard);

  const offFx = sim.on('fx', (name, data) => {
    const now = sim.clock;
    if (name === 'judge') {
      const move = data.cue.type;
      const at = spot(move);
      const kind = data.kind;
      const text = kind === 'perfect' ? labels.perfect : kind === 'good' ? labels.good : data.wrongHand ? labels.wrongHand : labels.miss;
      words.push({ text, x: at.x, y: at.y, color: kind === 'perfect' ? COL.gold : kind === 'good' ? COL.white : COL.bad, at: now });
      if (words.length > 6) words.shift();
      if (kind !== 'miss') {
        const c = centre(move);
        bursts.push({ x: c.x, y: c.y, color: COL[move], at: now, big: kind === 'perfect', r: move === 'guard' ? L.guard.r : L.ring.r, line: move === 'duck' });
        if (bursts.length > 8) bursts.shift();
        const side = move === 'left' ? 1 : move === 'right' ? -1 : 0;
        shake = { at: now, amp: kind === 'perfect' ? 11 : 7, dx: side, dy: side ? -0.5 : 1, dur: 0.16 };
        coachHit = { at: now, kind: 'hit', move };
      } else if (data.cue.held) {
        shake = { at: now, amp: 24, dx: data.cue.i % 2 ? 1 : -1, dy: 0.6, dur: 0.32 };
        flash = { at: now, color: '255,60,40' };
        coachHit = { at: now, kind: 'lunge', move };
      }
    } else if (name === 'section') {
      banner = { at: now, top: `${labels.round} ${data.index + 1}`, text: data.name };
    } else if (name === 'go') {
      if (data && data.first) banner = { at: now, top: `${labels.round} 1`, text: sim.song.sections[0].name };
    } else if (name === 'count') {
      countAt = now;
    } else if (name === 'step_ok') {
      const c = centre(data);
      bursts.push({ x: c.x, y: c.y, color: COL[data], at: now, big: true, r: data === 'guard' ? L.guard.r : L.ring.r, line: data === 'duck' });
    }
  });

  // ---------------------------------------------------------------- primitives
  function rect(x, y, w, h, fill) { g.fillStyle = fill; g.fillRect(x, y, w, h); }
  function box(x, y, w, h, fill, o = 6) { rect(x - o, y - o, w + 2 * o, h + 2 * o, COL.ink); rect(x, y, w, h, fill); }
  function disc(x, y, r, fill) { g.beginPath(); g.arc(x, y, Math.max(0, r), 0, TAU); g.fillStyle = fill; g.fill(); }
  function circle(x, y, r, color, lw) {
    g.beginPath(); g.arc(x, y, Math.max(0, r), 0, TAU); g.lineWidth = lw; g.strokeStyle = color; g.stroke();
  }
  function rounded(x, y, w, h, r, fill) {
    g.beginPath();
    if (g.roundRect) g.roundRect(x, y, w, h, r); else g.rect(x, y, w, h);
    g.fillStyle = fill;
    g.fill();
  }
  function text(str, x, y, size, fill, opt = {}) {
    g.font = `900 ${size}px ${FONT}`;
    g.textAlign = opt.align || 'center';
    g.textBaseline = opt.baseline || 'middle';
    g.lineJoin = 'round';
    g.lineWidth = opt.stroke === undefined ? Math.max(8, size * 0.17) : opt.stroke;
    if (g.lineWidth > 0 && opt.stroke !== 0) { g.strokeStyle = COL.ink; g.strokeText(str, x, y); }
    g.fillStyle = fill;
    g.fillText(str, x, y);
  }
  function textWidth(str, size) { g.font = `900 ${size}px ${FONT}`; return g.measureText(str).width; }
  function check(x, y, size, color) {
    g.lineCap = 'round'; g.lineJoin = 'round';
    for (const [lw, c] of [[size * 0.34, COL.ink], [size * 0.2, color]]) {
      g.beginPath();
      g.moveTo(x - size * 0.45, y);
      g.lineTo(x - size * 0.12, y + size * 0.34);
      g.lineTo(x + size * 0.5, y - size * 0.38);
      g.lineWidth = lw; g.strokeStyle = c; g.stroke();
    }
    g.lineCap = 'butt';
  }

  /**
   * How much to enlarge a picture so that the stretch from its pivot up to its top edge is about
   * `want` layout pixels, rounded to a whole number of the picture's own (pixel-art) pixels.
   */
  function scaleFor(img, meta, want) {
    let k = want / (Math.max(0.1, meta.pivot[1]) * img.naturalHeight);
    if (meta.native) {
      const px = Math.max(1, Math.round(k * img.naturalWidth / meta.native[0]));
      k = px * meta.native[0] / img.naturalWidth;
    }
    return k;
  }
  /** Draw a picture with its pivot at the origin of the current transform. */
  function stamp(img, meta, k, source = img) {
    const w = img.naturalWidth * k;
    const h = img.naturalHeight * k;
    g.drawImage(source, -meta.pivot[0] * w, -meta.pivot[1] * h, w, h);
  }
  /** Layout position of the middle of a box given in fractions of a coach picture (mirrored for the right). */
  function coachPoint(id, boxName, mirrored) {
    const img = assets.get(id);
    const meta = assets.meta(id);
    const b = meta[boxName];
    if (!img || !b) return null;
    const k = scaleFor(img, meta, L.coach.h);
    const dx = ((b[0] + b[2]) / 2 - meta.pivot[0]) * img.naturalWidth * k;
    const dy = ((b[1] + b[3]) / 2 - meta.pivot[1]) * img.naturalHeight * k;
    return { x: L.coach.x + (mirrored ? -dx : dx), y: L.coach.base + dy, r: (b[2] - b[0]) * img.naturalWidth * k / 2 };
  }
  const padFrom = (hand) => coachPoint('coach_pad', 'pad', hand === 'right') || L.padFrom[hand];
  const heavyFrom = () => coachPoint('coach_heavy', 'gloves', false) || L.guard.from;

  /** An opaque picture covering the whole layout (and a margin, so a shaking view shows no edge). */
  function cover(img, margin = 0.03) {
    const k = Math.max(W / img.naturalWidth, H / img.naturalHeight) * (1 + margin * 2);
    const w = img.naturalWidth * k;
    const h = img.naturalHeight * k;
    g.drawImage(img, (W - w) / 2, (H - h) / 2, w, h);
  }
  function pill(str, x, y, size, fill, pulse = 0) {
    const w = textWidth(str, size) + size * 1.3;
    const h = size * 1.5;
    const s = 1 + 0.04 * pulse;
    g.save();
    g.translate(x, y);
    g.scale(s, s);
    rounded(-w / 2 - 8, -h / 2 - 8, w + 16, h + 16, h / 2 + 8, COL.ink);
    rounded(-w / 2, -h / 2, w, h, h / 2, fill);
    text(str, 0, 4, size, COL.ink, { stroke: 0 });
    g.restore();
    return w;
  }

  // ---------------------------------------------------------------- the gym
  function gymPlaceholder(pulse) {
    rect(-100, -100, W + 200, 780, '#2a2342');                       // back wall
    rect(-100, 120, W + 200, 16, '#3a3160');
    for (let x = -60; x < W + 100; x += 240) rect(x, 136, 10, 420, '#241d3a');
    box(170, 190, 250, 170, '#7b2d43');                               // posters
    rect(190, 210, 210, 70, '#ffd23f');
    box(1500, 180, 250, 190, '#2d5f7b');
    rect(1520, 200, 210, 60, '#fff8e1');
    for (const x of [420, 960, 1500]) {                               // lamps
      rect(x - 5, -100, 10, 150, COL.ink);
      box(x - 70, 44, 140, 34, '#4a4270');
      rect(x - 54, 78, 108, 12, '#fff3b0');
      g.fillStyle = `rgba(255,240,170,${0.05 + 0.05 * pulse})`;
      g.beginPath(); g.moveTo(x - 54, 90); g.lineTo(x + 54, 90); g.lineTo(x + 330, 700); g.lineTo(x - 330, 700); g.fill();
    }
    rect(-100, 660, W + 200, 520, '#1c5fa8');                         // the ring floor
    rect(-100, 660, W + 200, 22, '#2f7fd0');
    g.fillStyle = '#17508f';
    g.beginPath(); g.moveTo(560, 700); g.lineTo(1360, 700); g.lineTo(1700, 1180); g.lineTo(220, 1180); g.fill();
    for (const [x, c] of [[110, '#d7263d'], [1810, '#2f9bff']]) {     // corner posts
      box(x - 26, 330, 52, 360, '#e8e2d5');
      rect(x - 26, 330, 52, 60, c);
    }
    for (const [y, c] of [[410, '#d7263d'], [490, '#fff8e1'], [570, '#2f9bff']]) {   // ropes
      rect(110, y - 9, 1700, 18, COL.ink);
      rect(110, y - 5, 1700, 10, c);
    }
  }

  function drawGym(pulse) {
    const img = assets.get('background');
    if (img) {
      cover(img);
      g.fillStyle = `rgba(255,236,180,${0.08 * pulse})`;           // the room brightens a touch on the beat
      g.fillRect(-100, -100, W + 200, H + 200);
    } else {
      gymPlaceholder(pulse);
    }
  }

  // ---------------------------------------------------------------- the coach
  function coachPlaceholder(pose, white) {
    const u = L.coach.h / 90;
    const B = (x, y, w, h, c) => box(x * u, y * u, w * u, h * u, c, 5);
    const R = (x, y, w, h, c) => rect(x * u, y * u, w * u, h * u, c);
    const glove = (x, y, s = 12, c = coachGlove) => { B(x, y, s, s, c); R(x, y + s - 3, s, 3, '#f4efe6'); R(x + 2, y + 2, 3, 3, 'rgba(255,255,255,.45)'); };
    g.fillStyle = 'rgba(0,0,0,.35)';
    g.beginPath(); g.ellipse(0, 0, 30 * u, 5 * u, 0, 0, TAU); g.fill();
    B(-15, -30, 11, 26, COL.skin); B(4, -30, 11, 26, COL.skin);
    B(-17, -6, 14, 6, '#efe9dc'); B(3, -6, 14, 6, '#efe9dc');
    B(-17, -46, 34, 18, '#27348b'); R(-17, -46, 34, 4, '#f2c200');
    B(-15, -70, 30, 24, '#e8e2d5'); R(-15, -70, 30, 3, '#bdb6a6');

    if (pose === 'left' || pose === 'right') {
      const sd = pose === 'left' ? -1 : 1;
      const c = white ? '#ffffff' : COL[pose];
      B(sd < 0 ? -34 : 15, -72, 19, 7, COL.skin);
      B(sd < 0 ? -54 : 32, -90, 22, 28, c);
      R(sd < 0 ? -48 : 38, -82, 10, 12, '#fff8e1');
      glove(sd < 0 ? 5 : -17, -72);
    } else if (pose === 'duck') {
      B(15, -71, 28, 7, COL.skin);
      glove(41, -78, 16);
      glove(-17, -72);
      g.lineCap = 'round';
      for (const [lw, c] of [[3.4 * u, COL.ink], [2 * u, COL.duck]]) {
        g.beginPath(); g.moveTo(50 * u, -86 * u); g.quadraticCurveTo(0, -112 * u, -52 * u, -84 * u);
        g.lineWidth = lw; g.strokeStyle = c; g.stroke();
      }
      g.lineCap = 'butt';
    } else if (pose === 'guard') {
      B(14, -76, 8, 12, COL.skin);
      glove(11, -96, 20);
      glove(-17, -68, 11);
    } else {
      B(-22, -68, 7, 16, COL.skin); B(15, -68, 7, 16, COL.skin);
      glove(-20, -74); glove(8, -74);
    }
    B(-9, -89, 18, 18, COL.skin);
    R(-9, -89, 18, 5, '#2b1b12');
    R(-5, -80, 3, 3, COL.ink); R(2, -80, 3, 3, COL.ink);
    R(-3, -75, 6, 2, '#7a3b2a');
  }

  function drawCoach(pose, pulse) {
    const since = sim.clock - coachHit.at;
    let scale = 1;
    let dy = -8 * pulse;
    let hit = false;
    if (since >= 0 && since < 0.2) {
      const e = 1 - since / 0.2;
      if (coachHit.kind === 'hit') { scale = 1 - 0.035 * e; dy -= 10 * e; hit = since < 0.09; }
      else scale = 1 + 0.08 * e;
    }
    const id = pose === 'left' || pose === 'right' ? 'coach_pad' : pose === 'duck' ? 'coach_swing' : pose === 'guard' ? 'coach_heavy' : 'coach_idle';
    const img = assets.get(id);
    g.save();
    g.translate(L.coach.x, L.coach.base + dy);
    g.scale(scale, scale);
    if (img) {
      const meta = assets.meta(id);
      g.fillStyle = 'rgba(0,0,0,.3)';
      g.beginPath(); g.ellipse(0, -6, 190, 26, 0, 0, TAU); g.fill();
      if (pose === 'right') g.scale(-1, 1);
      stamp(img, meta, scaleFor(img, meta, L.coach.h));
    } else {
      coachPlaceholder(pose, hit);
    }
    g.restore();
    // the pad lights up where the glove landed
    if (hit && img && (coachHit.move === 'left' || coachHit.move === 'right') && pose === coachHit.move) {
      const p = padFrom(pose);
      disc(p.x, p.y + dy, (p.r || 70) * 1.05, 'rgba(255,255,255,.85)');
    }
  }

  // ---------------------------------------------------------------- targets and markers
  function targetRing(at, r, color, alpha, label) {
    g.globalAlpha = alpha;
    disc(at.x, at.y, r, 'rgba(20,16,28,.42)');
    circle(at.x, at.y, r, COL.ink, 28);
    circle(at.x, at.y, r, color, 15);
    if (label) text(label, at.x, at.y + 4, 56, color, { stroke: 12 });
    g.globalAlpha = 1;
  }

  function pad(x, y, r, color, alpha = 1) {
    g.globalAlpha = alpha;
    disc(x, y, r + 10, COL.ink);
    disc(x, y, r, color);
    circle(x, y, r * 0.58, COL.white, Math.max(3, r * 0.14));
    disc(x, y, r * 0.22, COL.ink);
    g.globalAlpha = 1;
  }

  function bar(y, w, h, alpha = 1) {
    const x = 960 - w / 2;
    g.globalAlpha = alpha;
    rect(x - 8, y - h / 2 - 8, w + 16, h + 16, COL.ink);
    rect(x, y - h / 2, w, h, COL.duck);
    g.save();
    g.beginPath(); g.rect(x, y - h / 2, w, h); g.clip();
    g.fillStyle = COL.ink;
    const stepX = h * 1.6;
    for (let sx = 960 - Math.ceil(w / 2 / stepX + 1) * stepX; sx < x + w + h; sx += stepX) {
      g.beginPath();
      g.moveTo(sx, y + h / 2); g.lineTo(sx + h * 0.55, y + h / 2); g.lineTo(sx + h * 1.15, y - h / 2); g.lineTo(sx + h * 0.6, y - h / 2);
      g.fill();
    }
    g.restore();
    g.globalAlpha = 1;
  }

  function bigGlove(x, y, r, alpha = 1) {
    g.globalAlpha = alpha;
    disc(x, y, r + 14, COL.ink);
    disc(x, y, r + 6, COL.guard);                                  // a green rim: this one is to be blocked
    disc(x, y, r - 6, COL.ink);
    disc(x, y, r - 12, coachGlove);
    // a fist seen from the front: knuckle crease, thumb, a shine
    g.beginPath(); g.arc(x, y + r * 0.95, r * 1.05, 1.28 * Math.PI, 1.72 * Math.PI);
    g.lineWidth = Math.max(3, r * 0.08); g.strokeStyle = 'rgba(0,0,0,.4)'; g.stroke();
    disc(x - r * 0.38, y + r * 0.34, r * 0.36, COL.ink);
    disc(x - r * 0.38, y + r * 0.34, r * 0.36 - Math.max(3, r * 0.06), coachGlove);
    disc(x - r * 0.3, y - r * 0.42, r * 0.2, 'rgba(255,255,255,.42)');
    g.globalAlpha = 1;
  }

  function approach(at, r, color, rem) {
    if (rem > 0.6 || rem < 0) return;
    const k = rem / 0.6;
    g.globalAlpha = 1 - k * 0.6;
    circle(at.x, at.y, r * (1 + 1.3 * k), COL.ink, 18);
    circle(at.x, at.y, r * (1 + 1.3 * k), color, 9);
    g.globalAlpha = 1;
  }

  /** One move on its way. p runs 0 (announced) to 1 (lands); it carries on a little past 1 and fades. */
  function marker(type, p, rem) {
    const a = p > 1 ? clamp(1 - (p - 1) * 5, 0, 1) : clamp(p * 6, 0, 1);
    if (type === 'left' || type === 'right') {
      const from = padFrom(type);
      const to = L.ring[type];
      pad(lerp(from.x, to.x, p), lerp(from.y, to.y, p), L.ring.r * lerp(0.3, 0.9, Math.min(p, 1.15)), COL[type], a);
      approach(to, L.ring.r, COL[type], rem);
    } else if (type === 'duck') {
      bar(lerp(L.duck.fromY, L.duck.y, p), lerp(220, L.duck.x1 - L.duck.x0, Math.min(p, 1.1)), lerp(20, L.duck.h, Math.min(p, 1.1)), a);
    } else {
      const from = heavyFrom();
      bigGlove(lerp(from.x, L.guard.x, Math.min(p, 1)), lerp(from.y, L.guard.y, p), L.guard.r * lerp(0.2, 0.86, Math.min(p, 1.15)), a);
      approach(L.guard, L.guard.r, COL.guard, rem);
    }
  }

  function duckLine(alpha) {
    const d = L.duck;
    g.globalAlpha = alpha;
    rect(d.x0, d.y - d.h / 2 - 10, d.x1 - d.x0, d.h + 20, 'rgba(20,16,28,.38)');
    for (const y of [d.y - d.h / 2 - 10, d.y + d.h / 2 + 2]) {
      rect(d.x0 - 4, y - 4, d.x1 - d.x0 + 8, 16, COL.ink);
      rect(d.x0, y, d.x1 - d.x0, 8, COL.duck);
    }
    for (const x of [d.x0 - 70, d.x1 + 70]) {                      // arrows pointing down at both ends
      for (const [o, c] of [[12, COL.ink], [0, COL.duck]]) {
        g.beginPath(); g.moveTo(x - 50 - o, d.y - 34 - o * 0.7); g.lineTo(x + 50 + o, d.y - 34 - o * 0.7); g.lineTo(x, d.y + 44 + o * 1.3);
        g.fillStyle = c; g.fill();
      }
    }
    g.globalAlpha = 1;
  }

  function drawTargetsAndMarkers() {
    drawn = 0;
    const inRun = (sim.state === 'playing' || sim.state === 'countdown' || sim.state === 'paused') && sim.runActive;
    let duckSoon = 0;
    let guardSoon = 0;
    let call = null;
    if (inRun) {
      for (let i = sim.head; i < sim.announced; i++) {
        const c = sim.cues[i];
        if (c.status !== 'pending') continue;
        const p = 1 - (c.t - sim.songT) / c.lead;
        if (c.type === 'duck') duckSoon = Math.max(duckSoon, clamp(p * 5, 0, 1));
        if (c.type === 'guard') guardSoon = Math.max(guardSoon, clamp(p * 5, 0, 1));
        if (c.held && !call) call = c;
      }
    }
    const ready = sim.state === 'ready' ? READY_STEPS[sim.readyStep] : null;
    if (ready === 'duck') duckSoon = 1;
    if (ready === 'guard') guardSoon = 1;

    targetRing(L.ring.left, L.ring.r, COL.left, 1, labels.left);
    targetRing(L.ring.right, L.ring.r, COL.right, 1, labels.right);
    if (duckSoon > 0) duckLine(duckSoon);
    if (guardSoon > 0) targetRing(L.guard, L.guard.r, COL.guard, guardSoon, null);

    if (inRun) {
      for (let i = sim.announced - 1; i >= sim.head; i--) {          // the nearest one is drawn last, on top
        const c = sim.cues[i];
        if (c.status !== 'pending') continue;
        marker(c.type, 1 - (c.t - sim.songT) / c.lead, c.t - sim.songT);
        drawn += 1;
      }
      if (call && sim.state === 'playing') {
        const beat = 1 + 0.06 * Math.exp(-frac(sim.beat) * 5);
        g.save();
        g.translate(960, 268);
        g.scale(beat, beat);
        text(`${labels[call.type]}!`, 0, 0, 132, COL[call.type]);
        g.restore();
      }
    } else if (ready) {
      // the warm-up: the move sits on its target and waits
      const wob = 1 + 0.05 * Math.sin(sim.clock * 6);
      if (!sim.readyOk) {
        if (ready === 'left' || ready === 'right') pad(L.ring[ready].x, L.ring[ready].y, L.ring.r * 0.9 * wob, COL[ready]);
        else if (ready === 'duck') bar(L.duck.y, (L.duck.x1 - L.duck.x0) * 0.98, L.duck.h * wob);
        else bigGlove(L.guard.x, L.guard.y, L.guard.r * 0.86 * wob);
      }
      if ((ready === 'duck' || ready === 'guard') && sim.readyProgress > 0 && !sim.readyOk) {
        const c = centre(ready);
        for (const [lw, col] of [[36, COL.ink], [20, COL.white]]) {
          g.beginPath(); g.arc(c.x, c.y, 120, -Math.PI / 2, -Math.PI / 2 + TAU * sim.readyProgress);
          g.lineWidth = lw; g.strokeStyle = col; g.stroke();
        }
      }
    }
  }

  // ---------------------------------------------------------------- the player's gloves
  function glovePlaceholder(color) {
    const h = L.glove.h;
    const w = h * 0.62;
    box(-w * 0.2, -h * 0.4, w * 0.4, h * 0.4, COL.skin, 7);
    box(-w * 0.31, -h * 0.5, w * 0.62, h * 0.13, '#f4efe6', 7);
    rounded(-w / 2 - 8, -h - 8, w + 16, h * 0.56 + 16, 52, COL.ink);
    rounded(w * 0.3 - 8, -h * 0.8 - 8, w * 0.3 + 16, h * 0.3 + 16, 34, COL.ink);
    rounded(w * 0.3, -h * 0.8, w * 0.3, h * 0.3, 28, color);
    rounded(-w / 2, -h, w, h * 0.56, 46, color);
    rounded(-w * 0.38, -h * 0.94, w * 0.3, h * 0.1, 20, 'rgba(255,255,255,.28)');
    rect(-w * 0.34, -h * 0.52, w * 0.68, 8, 'rgba(0,0,0,.25)');
  }

  // The glove picture is one colour for both hands, so each hand wears an outline of its own colour:
  // the picture's shape filled flat, drawn a few pixels off in every direction behind the picture.
  const shapes = {};
  function shapeOf(img, hand) {
    const hit = shapes[hand];
    if (hit && hit.img === img) return hit.canvas;
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const x = c.getContext('2d');
    x.drawImage(img, 0, 0);
    x.globalCompositeOperation = 'source-in';
    x.fillStyle = COL[hand];
    x.fillRect(0, 0, c.width, c.height);
    shapes[hand] = { img, canvas: c };
    return c;
  }

  function drawGlove(hand, pulse) {
    const rest = L.glove[hand];
    const ring = L.ring[hand];
    const inner = hand === 'left' ? 1 : -1;
    let x = rest.x;
    let base = rest.base + 70 * duckAmt + 6 * pulse;
    let s = 1;
    // guard: both gloves come up in front of the face
    x = lerp(x, 960 - inner * 235, guardAmt);
    base = lerp(base, 1020, guardAmt);
    s = lerp(s, 1.1, guardAmt);
    // a punch: out to the ring and back
    const since = sim.clock - sim.punch[hand].at;
    if (since >= 0 && since < 0.3) {
      const k = since < 0.07 ? since / 0.07 : 1 - (since - 0.07) / 0.23;
      const e = k * (2 - k);
      x = lerp(x, ring.x + inner * 20, e);
      base = lerp(base, ring.y + 250, e);
      s = lerp(s, 0.74, e);
    }
    g.save();
    g.translate(x, base);
    g.scale(s * (hand === 'left' ? 1 : -1), s);
    const img = assets.get('glove');
    if (img) {
      const meta = assets.meta('glove');
      const k = scaleFor(img, meta, L.glove.h);
      const shape = shapeOf(img, hand);
      const o = 12;
      for (const [dx, dy] of [[o, 0], [-o, 0], [0, -o], [0, o], [o * 0.7, -o * 0.7], [-o * 0.7, -o * 0.7], [o * 0.7, o * 0.7], [-o * 0.7, o * 0.7]]) {
        g.save(); g.translate(dx, dy); stamp(img, meta, k, shape); g.restore();
      }
      stamp(img, meta, k);
    } else {
      glovePlaceholder(COL[hand]);
    }
    g.restore();
  }

  // ---------------------------------------------------------------- effects
  function drawBursts() {
    for (let i = bursts.length - 1; i >= 0; i--) {
      const b = bursts[i];
      const t = (sim.clock - b.at) / 0.35;
      if (t < 0 || t >= 1) { bursts.splice(i, 1); continue; }
      const e = 1 - (1 - t) * (1 - t);
      g.globalAlpha = 1 - t;
      if (b.line) {
        // the swing went over: the whole duck line flashes and its sparks fly up
        const d = L.duck;
        const grow = 1 + 1.2 * e;
        rect(d.x0 - 8, d.y - d.h * grow / 2 - 8, d.x1 - d.x0 + 16, d.h * grow + 16, COL.ink);
        rect(d.x0, d.y - d.h * grow / 2, d.x1 - d.x0, d.h * grow, t < 0.25 ? '#ffffff' : b.big ? COL.gold : b.color);
        for (let k = 0; k < 9; k++) {
          const size = 28 * (1 - t * 0.6);
          box(d.x0 + (k + 0.5) * (d.x1 - d.x0) / 9 - size / 2, d.y - d.h - 150 * e - (k % 2) * 40 - size / 2, size, size, k % 2 ? COL.white : COL.gold, 5);
        }
        g.globalAlpha = 1;
        continue;
      }
      circle(b.x, b.y, b.r * (1 + 0.7 * e), COL.ink, 30 * (1 - t) + 6);
      circle(b.x, b.y, b.r * (1 + 0.7 * e), b.big ? COL.gold : b.color, 20 * (1 - t) + 2);
      if (t < 0.25) disc(b.x, b.y, b.r * 0.95, 'rgba(255,255,255,.85)');
      const n = b.big ? 10 : 6;
      for (let k = 0; k < n; k++) {
        const ang = (k / n) * TAU + 0.4;
        const d = b.r * (0.9 + 1.5 * e);
        const size = (b.big ? 30 : 22) * (1 - t * 0.6);
        box(b.x + Math.cos(ang) * d - size / 2, b.y + Math.sin(ang) * d - size / 2, size, size, k % 2 ? COL.white : b.big ? COL.gold : b.color, 5);
      }
      g.globalAlpha = 1;
    }
  }

  function drawWords() {
    for (let i = words.length - 1; i >= 0; i--) {
      const w = words[i];
      const t = (sim.clock - w.at) / 0.7;
      if (t < 0 || t >= 1) { words.splice(i, 1); continue; }
      const pop = t < 0.12 ? 0.7 + 2.5 * t : 1;
      g.globalAlpha = t > 0.7 ? (1 - t) / 0.3 : 1;
      g.save();
      g.translate(w.x, w.y - 50 * t);
      g.scale(pop, pop);
      text(w.text, 0, 0, 104, w.color);
      g.restore();
      g.globalAlpha = 1;
    }
  }

  // ---------------------------------------------------------------- HUD
  function drawHud() {
    // energy
    const e = clamp(sim.energy / RULES.energyMax, 0, 1);
    const low = e < 0.3;
    const blink = low && frac(sim.clock * 3) < 0.5;
    rounded(52, 34, 616, 68, 20, COL.ink);
    rounded(60, 42, 600, 52, 14, '#2a2342');
    if (e > 0) rounded(60, 42, Math.max(28, 600 * e), 52, 14, low ? (blink ? '#ffb3a8' : COL.bad) : e < 0.6 ? COL.gold : COL.guard);
    text(labels.energy, 80, 70, 34, COL.white, { align: 'left', stroke: 7 });

    // score, multiplier, combo
    text(String(sim.score), 960, 78, 96, COL.white);
    if (sim.combo >= 2) {
      const hot = sim.multiplier > 1;
      text(`${sim.combo} ${labels.combo}${hot ? `  x${sim.multiplier}` : ''}`, 960, 158, 50, hot ? COL.gold : COL.white, { stroke: 9 });
    }

    // round and tempo
    text(`${labels.round} ${sim.section.index + 1}/${sim.song.sections.length}`, W - 60, 66, 50, COL.white, { align: 'right', stroke: 9 });
    text(`${sim.bpm} BPM`, W - 60, 120, 38, COL.gold, { align: 'right', stroke: 8 });

    // how far through the song
    rect(0, 0, W, 12, COL.ink);
    rect(0, 0, W * clamp(sim.songT / sim.song.length, 0, 1), 8, COL.gold);
    for (const s of sim.song.sections) if (s.index) rect(W * s.t0 / sim.song.length - 3, 0, 6, 12, COL.white);

  }

  // A new round: named low on the screen, and gone before its first move lands.
  function drawBanner() {
    const since = sim.clock - banner.at;
    if (!(since >= 0 && since < 1.0) || sim.state !== 'playing') return;
    g.globalAlpha = since > 0.8 ? (1.0 - since) / 0.2 : 1;
    const s = since < 0.12 ? 0.6 + since / 0.12 * 0.4 : 1;
    g.save();
    g.translate(960, 850);
    g.scale(s, s);
    text(banner.top, 0, -70, 60, COL.white);
    text(banner.text, 0, 20, 110, COL.gold);
    g.restore();
    g.globalAlpha = 1;
  }

  function dim(a) { rect(-100, -100, W + 200, H + 200, `rgba(13,10,20,${a})`); }

  function moveIcon(move, x, y, r) {
    if (move === 'left' || move === 'right') pad(x, y, r, COL[move]);
    else if (move === 'duck') { g.save(); g.translate(x - 960, 0); bar(y, r * 2.2, r * 0.6); g.restore(); }
    else bigGlove(x, y, r);
  }

  function drawTitle(art) {
    if (art) {
      // the key art keeps its top band dark and empty for exactly this
      text(labels.title, 960, 135, 190, COL.gold, { stroke: 34 });
      const w = pill(labels.start, 960, 292, 78, COL.gold, Math.sin(sim.clock * 5));
      if (sim.best > 0) text(`${labels.best} ${sim.best}`, 960 + w / 2 + 70, 296, 52, COL.white, { align: 'left', stroke: 10 });
      return;
    }
    dim(0.45);
    text(labels.title, 960, 235, 200, COL.gold, { stroke: 36 });
    READY_STEPS.forEach((move, i) => {
      const x = 960 + (i - 1.5) * 330;
      rounded(x - 140, 420, 280, 250, 30, 'rgba(20,16,28,.72)');
      moveIcon(move, x, 510, 62);
      text(labels[move], x, 620, 54, COL[move], { stroke: 10 });
    });
    pill(labels.start, 960, 800, 96, COL.gold, Math.sin(sim.clock * 5));
    if (sim.best > 0) text(`${labels.best} ${sim.best}`, 960, 925, 56, COL.white, { stroke: 10 });
  }

  function drawReady() {
    const move = READY_STEPS[sim.readyStep];
    const say = { left: labels.punchLeft, right: labels.punchRight, duck: labels.doDuck, guard: labels.doGuard };
    rect(0, 24, W, 236, 'rgba(13,10,20,.66)');
    text(say[move], 960, 112, 130, COL[move], { stroke: 26 });
    READY_STEPS.forEach((m, i) => {
      const x = 960 + (i - 1.5) * 110;
      const done = i < sim.readyStep || (i === sim.readyStep && sim.readyOk);
      disc(x, 218, 28, COL.ink);
      disc(x, 218, 20, done ? COL[m] : i === sim.readyStep ? COL.white : '#4a4270');
      if (done) check(x, 218, 24, COL.white);
    });
    if (sim.readyOk) { const c = centre(move); check(c.x, c.y, 190, COL.white); }
    text(labels.skip, 960, 1035, 44, COL.white, { stroke: 9 });
  }

  function drawCountdown() {
    const n = sim.countNumber;
    if (!n) { text(labels.getReady, 960, sim.resuming ? 270 : 420, sim.resuming ? 120 : 150, COL.white, { stroke: 24 }); return; }
    const since = sim.clock - countAt;
    const s = since < 0.12 ? 1.35 - since / 0.12 * 0.35 : 1;
    // counting back in after a pause, the number sits higher and smaller: the moves that were on their
    // way are standing still on the screen and the player needs to see them
    const small = sim.resuming;
    g.save();
    g.translate(960, small ? 270 : 420);
    g.scale(s, s);
    text(String(n), 0, 0, small ? 250 : 380, COL.gold, { stroke: small ? 40 : 50 });
    g.restore();
  }

  function drawPaused() {
    dim(0.66);
    const byPlayer = sim.pausedBy === 'player';
    text(byPlayer ? labels.pausedByPlayer : labels.paused, 960, 430, 190, COL.white, { stroke: 34 });
    if (byPlayer) pill(labels.resume, 960, 660, 90, COL.gold, Math.sin(sim.clock * 5));
  }

  function drawGameover() {
    dim(0.72);
    const r = sim.result || {};
    text(sim.won ? labels.win : labels.lose, 960, 150, 130, sim.won ? COL.gold : COL.bad, { stroke: 24 });
    text(String(sim.score), 960, 370, 250, COL.white, { stroke: 40 });
    const row = [[labels.perfect, sim.perfect, COL.gold], [labels.good, sim.good, COL.white], [labels.miss, sim.miss, COL.bad]];
    row.forEach(([name, n, color], i) => {
      const x = 960 + (i - 1) * 470;
      text(String(n), x, 570, 110, color, { stroke: 20 });
      text(name, x, 660, 50, color, { stroke: 9 });
    });
    text(sim.isBest ? labels.newBest : `${labels.best} ${sim.best}`, 960, 770, 70, sim.isBest ? COL.gold : COL.white, { stroke: 12 });
    if (r.timedPunches >= 5 && Number.isFinite(r.meanErrorMs)) {
      const ms = r.meanErrorMs;
      const line = Math.abs(ms) < 25 ? `${labels.punches}: ${labels.onBeat}` : `${labels.punches}: ${Math.abs(ms)} ms ${ms > 0 ? labels.late : labels.early}`;
      text(line, 960, 852, 44, 'rgba(255,248,225,.85)', { stroke: 8 });
    }
    if (sim.lock <= 0) pill(labels.again, 960, 968, 84, COL.gold, Math.sin(sim.clock * 5));
  }

  // ---------------------------------------------------------------- frame
  function resize(w, h) {
    const cssW = Math.max(1, Math.floor(w));
    const cssH = Math.max(1, Math.floor(h));
    let ratio = Math.min(2, globalThis.devicePixelRatio || 1);
    if (cssW * ratio > W) ratio = W / cssW;                         // never more pixels than the layout has
    view.bw = Math.max(1, Math.round(cssW * ratio));
    view.bh = Math.max(1, Math.round(cssH * ratio));
    if (canvas.width !== view.bw) canvas.width = view.bw;
    if (canvas.height !== view.bh) canvas.height = view.bh;
    view.scale = Math.min(view.bw / W, view.bh / H);
    view.ox = (view.bw - W * view.scale) / 2;
    view.oy = (view.bh - H * view.scale) / 2;
  }

  function beatPulse() {
    let phase;
    if (sim.state === 'playing') phase = frac(sim.beat);
    else if (sim.state === 'countdown' && sim.countClicks.length >= 2) {
      const beatS = sim.countClicks[1] - sim.countClicks[0];
      phase = frac((sim.v - sim.countClicks[sim.countClicks.length - 1]) / beatS + 8);
    } else if (sim.state === 'paused') return 0;
    else phase = frac(sim.clock * 1.5);
    return Math.exp(-phase * 5);
  }

  function draw() {
    const dt = clamp(sim.clock - lastClock, 0, 0.1);
    lastClock = sim.clock;
    duckAmt += ((sim.ducking ? 1 : 0) - duckAmt) * Math.min(1, dt * 16);
    guardAmt += ((sim.guarding ? 1 : 0) - guardAmt) * Math.min(1, dt * 16);
    const pulse = beatPulse();
    const state = sim.state;
    const titleArt = state === 'title' ? assets.get('title') : null;

    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = '#0d0a14';
    g.fillRect(0, 0, view.bw, view.bh);
    g.setTransform(view.scale, 0, 0, view.scale, view.ox, view.oy);
    g.imageSmoothingEnabled = false;
    g.save();
    g.beginPath(); g.rect(0, 0, W, H); g.clip();

    if (titleArt) {
      g.drawImage(titleArt, 0, 0, W, H);
      drawTitle(true);
      g.restore();
      return;
    }

    // the world: gym, coach, targets, moves. It kicks on a hit, dips when the player ducks, and
    // breathes a little on every beat.
    let sx = 0;
    let sy = 0;
    let zoom = 1 + 0.006 * pulse;
    const since = sim.clock - shake.at;
    if (since >= 0 && since < shake.dur) {
      const e = 1 - since / shake.dur;
      const wave = Math.cos(since * 70);
      sx = shake.dx * shake.amp * e * wave;
      sy = shake.dy * shake.amp * e * wave;
      zoom += 0.012 * e;
    }
    g.save();
    g.translate(960 + sx, 600 + sy - 22 * duckAmt);
    g.scale(zoom, zoom);
    g.translate(-960, -600);
    drawGym(pulse);
    drawCoach(state === 'title' || state === 'gameover' ? 'idle' : sim.pose, pulse);
    if (state !== 'title' && state !== 'gameover') drawTargetsAndMarkers();
    drawBursts();
    g.restore();

    if (state === 'title') drawTitle(false);
    drawBanner();
    drawGlove('left', pulse);
    drawGlove('right', pulse);
    if (state === 'gameover') words.length = 0;                     // the result screen is not shouted over
    else drawWords();

    const flashT = sim.clock - flash.at;
    if (flashT >= 0 && flashT < 0.35) rect(-100, -100, W + 200, H + 200, `rgba(${flash.color},${0.4 * (1 - flashT / 0.35)})`);

    if (state === 'playing' || state === 'countdown' || state === 'paused') drawHud();
    if (state === 'ready') drawReady();
    else if (state === 'countdown') drawCountdown();
    else if (state === 'paused') drawPaused();
    else if (state === 'gameover') drawGameover();
    if (state === 'playing' && sim.goTime > 0) {
      g.globalAlpha = clamp(sim.goTime / 0.25, 0, 1);
      text(labels.go, 960, 420, 300, COL.gold, { stroke: 44 });
      g.globalAlpha = 1;
    }
    g.restore();
  }

  function dispose() {
    offFx();
    canvas.remove();
  }

  return {
    resize, draw, dispose, canvas,
    info: () => ({ width: view.bw, height: view.bh, scale: view.scale, markers: drawn, bursts: bursts.length, words: words.length }),
  };
}
