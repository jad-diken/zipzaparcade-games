// Hurdle Duel: the picture. One 2D canvas, a 1920 x 1080 logical layout scaled to the container,
// nearest-neighbour scaling (pixel art). Built for a TV seen from 3 m by two people at once:
//   - a strip along the top with both runners on the whole track,
//   - player 1's lane above, player 2's below, each with its own camera,
//   - each player has one colour everywhere: runner, track, badge, strip marker, result line.
// Every picture comes from the assets by id; anything missing is drawn here as a flat placeholder.
// All wording that names an input comes from `labels`: this file never says how the game is controlled.
import { STATES, HURDLE, RULES, TRACKS } from './sim.js';

export const VIEW_W = 1920;
export const VIEW_H = 1080;

export const DEFAULT_LABELS = Object.freeze({
  title: 'Hurdle Duel',
  start: 'START', resume: 'START', paused: 'PAUSED', pausedByPlayer: 'PAUSED',
  p1: 'PLAYER 1', p2: 'PLAYER 2', rival: 'RIVAL',
  run: 'RUN ON THE SPOT', jump: 'JUMP', ready: 'READY', join: 'RUN TO JOIN', skip: 'SKIP',
  warmup: 'WARM-UP', thisIsYou: 'THIS IS YOU',
  race: 'RACE', hurdles: 'HURDLES', marks: 'ON YOUR MARKS', set: 'SET', go: 'GO!',
  falseStart: 'FALSE START', hit: 'HIT!', finish: 'FINISH', photoFinish: 'PHOTO FINISH',
  wins: 'WINS', deadHeat: 'DEAD HEAT', noTime: 'NO TIME', next: 'NEXT', best: 'BEST', newBest: 'NEW BEST',
  duel: 'THE DUEL', draw: 'A DRAW', rematch: 'REMATCH', first: '1ST', second: '2ND',
});

const STRIP_H = 132;
const LANE_H = (VIEW_H - STRIP_H) / 2;      // 474
const TRACK_H = 150;                        // the track band at the bottom of a lane
const FOOT = 64;                            // feet stand this far above the lane's bottom edge
const PPM = 80;                             // pixels per metre along the track
const RUNNER_X = 500;                       // where the camera keeps the runner (clear of the lane's badge)
const RUNNER_H = 220;
const HURDLE_H = 150;
const JUMP_PX = 80;                         // pixels per metre of jump height when the jump picture is already drawn off the ground
const JUMP_PX_FLAT = 156;                   // ...and when it is not (the placeholders)
const GANTRY_H = 330;
const INK = '#170f08';
const FONT = 'ui-rounded, "SF Pro Rounded", "Arial Rounded MT Bold", "Nunito", "Trebuchet MS", system-ui, sans-serif';

/** One colour per player, used for everything that is theirs. */
export const PLAYER_COLORS = Object.freeze([
  Object.freeze({ main: '#eb332e', dark: '#8a1c14', light: '#ffb3a6', track: '#d9502c', trackDark: '#b53d20', name: 'red' }),
  Object.freeze({ main: '#2e78eb', dark: '#143f8a', light: '#a9c9ff', track: '#2f6fc4', trackDark: '#22559c', name: 'blue' }),
]);
const GHOST = Object.freeze({ main: '#cfd6e6', dark: '#7d869c', light: '#f1f4fa' });

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

export function formatTime(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '--.--';
  const total = Math.max(0, ms) / 1000;
  if (total < 60) return total.toFixed(2);
  const m = Math.floor(total / 60);
  const s = total - m * 60;
  return `${m}:${s < 10 ? '0' : ''}${s.toFixed(2)}`;
}

// ------------------------------------------------------------------ placeholders (chunky pixels)
function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

/** Rectangles on a small grid with a one-pixel dark outline round the whole shape. */
function pixelSprite(w, h, rects) {
  const c = makeCanvas(w + 2, h + 2);
  const g = c.getContext('2d');
  g.fillStyle = '#16121c';
  for (const [x, y, rw, rh] of rects) g.fillRect(x, y, rw + 2, rh + 2);
  for (const [x, y, rw, rh, color] of rects) { g.fillStyle = color; g.fillRect(x + 1, y + 1, rw, rh); }
  return c;
}

/** A sprinter running to the right: frames a, b (stride) and jump, on a 32 x 34 grid, feet on the bottom row. */
function runnerPlaceholders(col) {
  const SKIN = '#f3c9a2';
  const HAIR = '#3a2418';
  const SHOE = '#fdfdfd';
  const body = (dx, dy) => [
    [15 + dx, 0 + dy, 6, 2, HAIR],
    [15 + dx, 2 + dy, 6, 5, SKIN],
    [20 + dx, 4 + dy, 1, 1, '#16121c'],
    [13 + dx, 7 + dy, 7, 5, col.main],
    [12 + dx, 12 + dy, 7, 5, col.main],
    [13 + dx, 10 + dy, 5, 2, col.light],
    [11 + dx, 17 + dy, 8, 4, col.dark],
  ];
  const a = [
    [8, 9, 5, 2, SKIN], [7, 10, 2, 4, SKIN],             // back arm
    [8, 20, 5, 3, SKIN], [3, 21, 6, 3, SKIN], [1, 19, 3, 4, SHOE],          // back leg kicked up
    ...body(0, 0),
    [16, 20, 7, 3, SKIN], [21, 23, 3, 8, SKIN], [21, 31, 6, 3, SHOE],       // front leg reaching
    [18, 9, 5, 2, SKIN], [22, 6, 2, 4, SKIN],            // front arm
  ];
  const b = [
    [18, 10, 4, 2, SKIN], [21, 11, 2, 4, SKIN],
    [16, 20, 6, 3, SKIN], [20, 22, 3, 6, SKIN], [20, 28, 5, 2, SHOE],       // knee up
    ...body(0, 0),
    [13, 20, 4, 11, SKIN], [13, 31, 6, 3, SHOE],         // standing leg
    [9, 10, 4, 2, SKIN], [8, 12, 2, 4, SKIN],
  ];
  const jump = [
    [6, 20, 7, 2, SKIN],
    [5, 28, 8, 3, SKIN], [3, 23, 3, 6, SKIN], [1, 21, 4, 3, SHOE],          // trail leg tucked
    ...body(2, 10),
    [19, 28, 10, 3, SKIN], [28, 25, 3, 6, SHOE],         // lead leg straight out
    [21, 19, 7, 2, SKIN],
  ];
  return { a: pixelSprite(32, 34, a), b: pixelSprite(32, 34, b), jump: pixelSprite(32, 34, jump) };
}

function hurdlePlaceholder() {
  const WHITE = '#f6f3ea';
  const BAR = '#ff9a2b';
  const STEEL = '#aeb4c2';
  return pixelSprite(16, 18, [
    [2, 4, 2, 13, STEEL], [12, 4, 2, 13, STEEL],
    [0, 16, 6, 2, STEEL], [10, 16, 6, 2, STEEL],
    [0, 0, 16, 5, WHITE],
    [2, 0, 3, 5, BAR], [7, 0, 3, 5, BAR], [12, 0, 3, 5, BAR],
  ]);
}

/** A stadium stand, drawn small and scaled up: sky, roof, a crowd of dots, a wall of boards, grass. */
function backgroundPlaceholder(w, h) {
  const c = makeCanvas(w, h);
  const g = c.getContext('2d');
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const sky = Math.round(h * 0.16);
  const roof = Math.round(h * 0.07);
  const wall = Math.round(h * 0.13);
  const grass = Math.round(h * 0.06);
  g.fillStyle = '#7ec8ff'; g.fillRect(0, 0, w, sky);
  g.fillStyle = '#a9dcff'; g.fillRect(0, sky - 3, w, 3);
  g.fillStyle = '#1b1d33'; g.fillRect(0, sky, w, roof);
  g.fillStyle = '#34385a'; g.fillRect(0, sky + roof - 2, w, 2);
  for (let x = 14; x < w; x += 48) { g.fillStyle = '#12142a'; g.fillRect(x, sky, 3, h - sky - wall - grass); }
  const top = sky + roof;
  const bottom = h - wall - grass;
  g.fillStyle = '#262a47'; g.fillRect(0, top, w, bottom - top);
  const shirts = ['#ff5a36', '#2ea6ff', '#ffd23f', '#f6f3ea', '#57d977', '#ff8fc7', '#c7a5ff'];
  for (let y = top + 2, row = 0; y + 4 <= bottom; y += 5, row++) {
    g.fillStyle = row % 2 ? '#2b3052' : '#232742';
    g.fillRect(0, y + 3, w, 2);
    for (let x = (row % 2) * 2; x + 3 <= w; x += 4) {
      const r = rnd();
      if (r < 0.14) continue;                              // an empty seat
      g.fillStyle = shirts[Math.floor(rnd() * shirts.length)];
      g.fillRect(x, y + 1, 3, 3);
      g.fillStyle = r < 0.55 ? '#f3c9a2' : '#a9744f';
      g.fillRect(x + 1, y, 1, 1);
    }
  }
  g.fillStyle = '#e9e6dc'; g.fillRect(0, bottom, w, wall);
  g.fillStyle = '#8b8f9e'; g.fillRect(0, bottom, w, 1);
  const boards = ['#ffd23f', '#2ea6ff', '#ff5a36', '#57d977', '#f6f3ea', '#c7a5ff'];
  for (let x = 2, k = 0; x < w; x += 30, k++) {
    g.fillStyle = boards[k % boards.length];
    g.fillRect(x, bottom + 2, 26, wall - 4);
    g.fillStyle = 'rgba(0,0,0,.22)';
    g.fillRect(x + 4, bottom + 4, 18, 2);
    g.fillRect(x + 4, bottom + wall - 7, 12, 2);
  }
  g.fillStyle = '#3f9a45'; g.fillRect(0, h - grass, w, grass);
  g.fillStyle = '#35863c';
  for (let x = 0; x < w; x += 6) g.fillRect(x, h - grass + ((x / 6) % 2), 3, 1);
  return c;
}

// ------------------------------------------------------------------ the view
/**
 * @param {{container:HTMLElement, sim:object, assets:object, labels?:object, how?:Array<{button:string,text:string}>}} deps
 */
export function createView(deps) {
  const { container, sim, assets } = deps;
  const L = { ...DEFAULT_LABELS, ...(deps.labels || {}) };
  const how = Array.isArray(deps.how) ? deps.how : [];
  const names = [L.p1, L.p2];

  const canvas = document.createElement('canvas');
  canvas.className = 'hurdles-canvas';
  canvas.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;display:block;image-rendering:pixelated;background:#0c0b14';
  container.appendChild(canvas);
  const ctx = canvas.getContext('2d');

  let scale = 1;
  let offX = 0;
  let offY = 0;
  let dpr = 1;
  let draws = 0;
  let anim = 0;                    // seconds of drawing, for pulses that should not depend on the rules
  let shown = STATES.TITLE;        // the state being drawn: under a pause, the one that was paused
  let paused = false;

  const placeholder = {
    runners: [runnerPlaceholders(PLAYER_COLORS[0]), runnerPlaceholders(PLAYER_COLORS[1])],
    ghost: runnerPlaceholders(GHOST),
    hurdle: hurdlePlaceholder(),
    background: backgroundPlaceholder(240, 81),
  };
  let tintCache = new Map();
  let tintVersion = -1;

  function resize(w, h) {
    dpr = Math.min(2, globalThis.devicePixelRatio || 1);
    canvas.width = Math.max(1, Math.round(w * dpr));
    canvas.height = Math.max(1, Math.round(h * dpr));
    scale = Math.min(canvas.width / VIEW_W, canvas.height / VIEW_H);
    offX = (canvas.width - VIEW_W * scale) / 2;
    offY = (canvas.height - VIEW_H * scale) / 2;
  }

  // -------------------------------------------------------------- drawing helpers
  function text(str, x, y, size, fill, o = {}) {
    ctx.font = `900 ${size}px ${FONT}`;
    ctx.textAlign = o.align || 'center';
    ctx.textBaseline = o.baseline || 'alphabetic';
    ctx.lineJoin = 'round';
    if (o.stroke !== null) {
      ctx.lineWidth = o.lw || Math.max(6, size * 0.2);
      ctx.strokeStyle = o.stroke || INK;
      ctx.strokeText(str, x, y);
    }
    ctx.fillStyle = fill;
    ctx.fillText(str, x, y);
  }

  function textWidth(str, size) {
    ctx.font = `900 ${size}px ${FONT}`;
    return ctx.measureText(str).width;
  }

  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.arcTo(x + w, y, x + w, y + r, r);
    ctx.lineTo(x + w, y + h - r);
    ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
    ctx.lineTo(x + r, y + h);
    ctx.arcTo(x, y + h, x, y + h - r, r);
    ctx.lineTo(x, y + r);
    ctx.arcTo(x, y, x + r, y, r);
    ctx.closePath();
  }

  function tick(x, y, size, color) {
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const [lw, c] of [[size * 0.34, INK], [size * 0.2, color]]) {
      ctx.lineWidth = lw;
      ctx.strokeStyle = c;
      ctx.beginPath();
      ctx.moveTo(x - size * 0.42, y);
      ctx.lineTo(x - size * 0.1, y + size * 0.32);
      ctx.lineTo(x + size * 0.46, y - size * 0.36);
      ctx.stroke();
    }
  }

  function chequer(x, y, w, h, cell) {
    for (let cy = 0, r = 0; cy < h; cy += cell, r++) {
      for (let cx = 0, k = 0; cx < w; cx += cell, k++) {
        ctx.fillStyle = (r + k) % 2 ? '#16121c' : '#fdfdfd';
        ctx.fillRect(x + cx, y + cy, Math.min(cell, w - cx), Math.min(cell, h - cy));
      }
    }
  }

  const pair = (v, d) => (Array.isArray(v) && v.length === 2 && v.every(Number.isFinite) ? v : d);
  const BOTTOM_CENTRE = [0.5, 1];

  /**
   * A picture standing on (x, footY), keeping its own aspect ratio. `h` is how tall the drawn subject
   * should be: when the manifest says which part of the image the subject fills (`content`), the image is
   * scaled so that part is `h` tall (`sizeId` names the entry to measure, so a set of frames that share
   * one canvas all get the same scale). `pivot` is the point of the image that stands on the ground:
   * bottom-centre unless the manifest names one.
   */
  function sprite(img, x, footY, h, id, sizeId) {
    const iw = img.naturalWidth || img.width;
    const ih = img.naturalHeight || img.height;
    const pivot = id ? pair(assets.entry(id).pivot, BOTTOM_CENTRE) : BOTTOM_CENTRE;
    const box = id ? assets.entry(sizeId || id).content : null;
    const share = Array.isArray(box) && box.length === 4 && box[3] - box[1] > 0.2 ? Math.min(1, box[3] - box[1]) : 1;
    const dh = h / share;
    const dw = dh * iw / ih;
    ctx.drawImage(img, Math.round(x - dw * pivot[0]), Math.round(footY - dh * pivot[1]), Math.round(dw), Math.round(dh));
    return { w: dw, h: dh, left: x - dw * pivot[0], top: footY - dh * pivot[1] };
  }

  function tinted(id, img, color) {
    if (tintVersion !== assets.version()) { tintCache = new Map(); tintVersion = assets.version(); }
    let c = tintCache.get(id);
    if (!c) {
      c = makeCanvas(img.naturalWidth, img.naturalHeight);
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0);
      g.globalCompositeOperation = 'source-atop';
      g.globalAlpha = 0.55;
      g.fillStyle = color;
      g.fillRect(0, 0, c.width, c.height);
      tintCache.set(id, c);
    }
    return c;
  }

  /** @returns {{img:CanvasImageSource, id:string|null, sizeId:string|null}} id = the manifest entry to place it by */
  function runnerImage(p, frame) {
    const sets = p.index === 0 ? ['runner'] : ['runner2', 'runner'];
    for (const set of sets) {
      const id = assets.get(`${set}_${frame}`) ? `${set}_${frame}` : assets.get(`${set}_a`) ? `${set}_a` : null;
      if (!id) continue;
      const img = assets.get(id);
      // player 2 from player 1's art, when only one set was drawn: the same picture, washed in blue
      const own = set === sets[0];
      return { img: own ? img : tinted(id, img, PLAYER_COLORS[1].main), id, sizeId: `${set}_a` };
    }
    return { img: (p.rival ? placeholder.ghost : placeholder.runners[p.index])[frame], id: null, sizeId: null };
  }

  function drawRunnerSprite(p, frame, x, footY, h) {
    const r = runnerImage(p, frame);
    sprite(r.img, x, footY, h, r.id, r.sizeId);
  }

  // -------------------------------------------------------------- lanes
  const laneY = (i) => STRIP_H + i * LANE_H;

  function cameraX(p) {
    const stop = sim.track.length + RULES.coastM + 3 - VIEW_W / PPM;
    return Math.min(p.distance - RUNNER_X / PPM, stop);
  }

  // The stand behind the track. The art may include its own track at the bottom (`trackTop`, a fraction
  // of the height): only the part above it is used, standing on our track, at a whole number of screen
  // pixels per art pixel when the manifest says how big an art pixel is. What does not fit is cut off
  // at the top (sky first).
  function drawBackground(y, h, camX, parallax = 0.3) {
    const img = assets.get('background');
    const src = img || placeholder.background;
    const iw = img ? img.naturalWidth : src.width;
    const ih = img ? img.naturalHeight : src.height;
    const e = img ? assets.entry('background') : {};
    const usedH = ih * (e.trackTop > 0.2 && e.trackTop <= 1 ? e.trackTop : 1);
    let k = h / usedH;                                     // screen pixels per file pixel
    if (e.pixel >= 1) k = Math.max(1, Math.round(k * e.pixel)) / e.pixel;
    const dh = Math.min(h, Math.round(usedH * k));
    const sh = dh / k;
    const w = Math.max(64, Math.round(iw * k));
    if (dh < h) { ctx.fillStyle = '#6aa5db'; ctx.fillRect(0, y, VIEW_W, h - dh); }
    let x = -(((camX * PPM * parallax) % w) + w) % w;
    for (; x < VIEW_W; x += w) ctx.drawImage(src, 0, usedH - sh, iw, sh, Math.round(x), y + h - dh, w + 1, dh);
  }

  function drawTrack(i, y, camX) {
    const col = PLAYER_COLORS[i];
    const top = y + LANE_H - TRACK_H;
    ctx.fillStyle = col.track;
    ctx.fillRect(0, top, VIEW_W, TRACK_H);
    ctx.fillStyle = col.trackDark;
    ctx.fillRect(0, top + TRACK_H - 26, VIEW_W, 26);
    // one mark a metre, so speed can be seen in the ground
    const first = Math.floor(camX);
    for (let m = first; m <= first + VIEW_W / PPM + 1; m++) {
      const x = Math.round((m - camX) * PPM);
      const ten = m % 10 === 0;
      ctx.fillStyle = ten ? 'rgba(255,255,255,.5)' : 'rgba(0,0,0,.16)';
      ctx.fillRect(x, top + 10, ten ? 6 : 4, ten ? TRACK_H - 36 : 16);
      ctx.fillStyle = 'rgba(0,0,0,.14)';
      ctx.fillRect(x + 36, top + TRACK_H - 50, 22, 6);
    }
    ctx.fillStyle = '#fdfdfd';
    ctx.fillRect(0, top, VIEW_W, 8);
    ctx.fillRect(0, top + TRACK_H - 30, VIEW_W, 6);
    // distance painted on the track every 10 m
    for (let m = Math.max(10, Math.ceil(camX / 10) * 10); m < sim.track.length && m <= camX + VIEW_W / PPM; m += 10) {
      text(String(m), (m - camX) * PPM + 14, top + TRACK_H - 44, 40, 'rgba(255,255,255,.55)', { align: 'left', stroke: null });
    }
    // start and finish lines
    const sx = (0 - camX) * PPM;
    if (sx > -20 && sx < VIEW_W) { ctx.fillStyle = '#fdfdfd'; ctx.fillRect(Math.round(sx) - 6, top + 8, 12, TRACK_H - 38); }
    const fx = (sim.track.length - camX) * PPM;
    if (fx > -40 && fx < VIEW_W + 40) chequer(Math.round(fx) - 14, top + 8, 28, TRACK_H - 38, 14);
  }

  function drawGantry(y, camX) {
    const x = (sim.track.length - camX) * PPM;
    if (x < -260 || x > VIEW_W + 260) return;
    const footY = y + LANE_H - FOOT + 30;
    const img = assets.get('finish');
    if (img) {
      const box = sprite(img, x, footY, GANTRY_H, 'finish');
      const b = assets.entry('finish').banner;             // a plain panel left empty for the word
      if (Array.isArray(b) && b.length === 4) {
        const bh = (b[3] - b[1]) * box.h;
        text(L.finish, box.left + ((b[0] + b[2]) / 2) * box.w, box.top + b[1] * box.h + bh * 0.8, bh * 0.82, INK, { stroke: null });
      }
      return;
    }
    const w = 230;
    const top = footY - GANTRY_H;
    ctx.fillStyle = INK;
    ctx.fillRect(x - w / 2 - 4, top + 26, 26, GANTRY_H - 26);
    ctx.fillRect(x + w / 2 - 22, top + 26, 26, GANTRY_H - 26);
    ctx.fillStyle = '#d9dce6';
    ctx.fillRect(x - w / 2, top + 30, 18, GANTRY_H - 30);
    ctx.fillRect(x + w / 2 - 18, top + 30, 18, GANTRY_H - 30);
    ctx.fillStyle = INK;
    ctx.fillRect(x - w / 2 - 14, top - 4, w + 28, 84);
    chequer(x - w / 2 - 8, top + 2, w + 16, 16, 16);
    ctx.fillStyle = '#ffd23f';
    ctx.fillRect(x - w / 2 - 8, top + 18, w + 16, 56);
    text(L.finish, x, top + 64, 50, INK, { stroke: null });
  }

  function drawHurdles(p, y, camX) {
    const hurdles = sim.track.hurdles;
    const footY = y + LANE_H - FOOT + 22;
    const art = assets.get('hurdle');
    const img = art || placeholder.hurdle;
    for (let k = 0; k < hurdles.length; k++) {
      const x = (hurdles[k] - camX) * PPM;
      if (x < -200 || x > VIEW_W + 200) continue;
      const state = p.hs[k];
      let tilt = 0;
      if (state === HURDLE.HIT) tilt = clamp((sim.clock - p.hitAt[k]) / 0.22, 0, 1) * 1.45;
      else if (state === HURDLE.PENDING) tilt = clamp((sim.clock - p.hitAt[k]) / 0.12, 0, 1) * 0.3;
      const isNext = k === p.next && p.cue > 0 && shown === STATES.PLAYING;
      ctx.save();
      ctx.translate(Math.round(x), footY);                 // knocked over: it turns about its foot
      if (tilt) ctx.rotate(tilt);
      if (state === HURDLE.CLEARED) ctx.globalAlpha = 0.8;
      sprite(img, 0, 0, HURDLE_H, art ? 'hurdle' : null);
      ctx.restore();
      if (isNext) {
        // an arrow over the hurdle that is being announced
        const color = p.cue === 2 ? '#62f58a' : '#ffe53a';
        const bob = Math.sin(anim * 14) * 8;
        const ay = footY - HURDLE_H - 96 + bob;
        ctx.fillStyle = INK;
        ctx.beginPath(); ctx.moveTo(x - 38, ay - 6); ctx.lineTo(x + 38, ay - 6); ctx.lineTo(x, ay + 58); ctx.closePath(); ctx.fill();
        ctx.fillStyle = color;
        ctx.beginPath(); ctx.moveTo(x - 26, ay); ctx.lineTo(x + 26, ay); ctx.lineTo(x, ay + 44); ctx.closePath(); ctx.fill();
      }
    }
  }

  function drawRunner(p, y, camX) {
    const col = PLAYER_COLORS[p.index];
    const x = (p.distance - camX) * PPM;
    const footY = y + LANE_H - FOOT;
    const lift = p.y * (assets.get(p.index === 0 ? 'runner_jump' : 'runner2_jump') || assets.get('runner_jump') ? JUMP_PX : JUMP_PX_FLAT);
    // shadow on the track
    ctx.fillStyle = 'rgba(0,0,0,.3)';
    const sw = 70 - Math.min(30, lift * 0.2);
    ctx.beginPath(); ctx.ellipse(x, footY + 4, sw, 12, 0, 0, Math.PI * 2); ctx.fill();
    // speed lines behind a runner near flat out
    const fast = clamp((p.speed - 5.5) / 2.5, 0, 1);
    if (fast > 0 && !p.finished) {
      ctx.fillStyle = `rgba(255,255,255,${0.4 * fast})`;
      for (let n = 0; n < 3; n++) {
        const len = 60 + 50 * fast + n * 18;
        const ly = footY - lift - 50 - n * 52 + (((p.stepCount + n) % 2) * 8);
        ctx.fillRect(x - 90 - len, ly, len, 6);
      }
    }
    // standing still is the upright frame; a stride shows for a moment after each footfall
    const striding = p.speed > 0.6 || sim.clock - p.lastStepClock < 0.22;
    const frame = p.airborne ? 'jump' : striding && !p.stride ? 'a' : 'b';
    const stumble = p.stumble > 0 ? p.stumble / RULES.stumbleS : 0;
    ctx.save();
    ctx.translate(Math.round(x), Math.round(footY - lift));
    if (stumble > 0) ctx.rotate(0.5 * stumble);
    if (p.rival) ctx.globalAlpha = 0.6;
    if (stumble > 0 && Math.floor(sim.clock * 18) % 2) ctx.globalAlpha *= 0.55;
    drawRunnerSprite(p, frame, 0, 0, RUNNER_H);
    ctx.restore();
    // a marker over the head in the player's colour: "this one"
    const my = Math.max(y + 46, footY - lift - RUNNER_H - 24);
    ctx.fillStyle = INK;
    ctx.beginPath(); ctx.moveTo(x - 30, my - 34); ctx.lineTo(x + 30, my - 34); ctx.lineTo(x, my + 8); ctx.closePath(); ctx.fill();
    ctx.fillStyle = p.rival ? GHOST.main : col.main;
    ctx.beginPath(); ctx.moveTo(x - 19, my - 28); ctx.lineTo(x + 19, my - 28); ctx.lineTo(x, my - 3); ctx.closePath(); ctx.fill();
  }

  function badge(p, x, y) {
    const col = PLAYER_COLORS[p.index];
    const ghost = p.rival || !p.hasController;
    const name = ghost ? L.rival : names[p.index];
    const size = 50;
    const w = textWidth(name, size) + 56;
    ctx.fillStyle = INK;
    roundRect(x - 5, y - 5, w + 10, 84, 22); ctx.fill();
    ctx.fillStyle = ghost ? GHOST.dark : col.main;
    roundRect(x, y, w, 74, 18); ctx.fill();
    text(name, x + 28, y + 55, size, '#fffdf5', { align: 'left', lw: 9 });
    return w;
  }

  function drawLaneHud(p, y) {
    const col = PLAYER_COLORS[p.index];
    const racing = shown === STATES.PLAYING || shown === STATES.FINISH ||
      shown === STATES.COUNTDOWN || shown === STATES.GAMEOVER;
    // the lane's colour down its left edge, the full height
    ctx.fillStyle = INK; ctx.fillRect(0, y, 30, LANE_H);
    ctx.fillStyle = p.rival || !p.hasController ? GHOST.dark : col.main; ctx.fillRect(0, y, 22, LANE_H);
    const bw = badge(p, 48, y + 22);
    if (p.rival && p.rivalMs && racing) text(formatTime(p.rivalMs), 48 + bw + 24, y + 78, 50, '#fffdf5', { align: 'left', lw: 9 });
    if (!racing) return;
    // speed bar
    const bx = 48;
    const by = y + 114;
    ctx.fillStyle = INK; roundRect(bx - 5, by - 5, 350, 38, 14); ctx.fill();
    ctx.fillStyle = '#2a2738'; roundRect(bx, by, 340, 28, 10); ctx.fill();
    const fill = clamp(p.speed / RULES.topSpeed, 0, 1);
    if (fill > 0.01) { ctx.fillStyle = fill > 0.97 ? '#fff27a' : p.rival ? GHOST.main : col.light; roundRect(bx, by, Math.max(20, 340 * fill), 28, 10); ctx.fill(); }
    // metres to go, or the time once over the line
    if (p.finished) {
      // over the line: the time, and the place, where the metres to go were
      const other = sim.players[1 - p.index];
      const second = other.finished && other.timeMs < p.timeMs;
      const tw = textWidth(formatTime(p.timeMs), 104);
      text(formatTime(p.timeMs), VIEW_W - 40, y + 104, 104, '#fff27a', { align: 'right' });
      text(second ? L.second : L.first, VIEW_W - 40 - tw - 36, y + 100, 80, second ? '#e8e6f2' : '#62f58a', { align: 'right' });
    } else {
      const left = Math.max(0, Math.ceil(sim.track.length - p.distance));
      text(`${left} m`, VIEW_W - 40, y + 84, 70, '#fffdf5', { align: 'right' });
    }
  }

  function drawLaneMessages(p, y) {
    const cx = 1080;
    const playing = shown === STATES.PLAYING;
    if (playing && p.stumble > 0) {
      ctx.fillStyle = `rgba(255,40,30,${0.3 * p.stumble / RULES.stumbleS})`;
      ctx.fillRect(0, y, VIEW_W, LANE_H);
      text(L.hit, RUNNER_X + 330, y + 250, 120, '#ff4a3a');
    }
    if (playing && !p.finished && p.cue > 0 && !p.airborne && !p.rival && !(p.stumble > 0)) {
      const seen = p.cue === 2;
      const pulse = seen ? 1 : 1 + 0.08 * Math.sin(anim * 16);
      text(`${L.jump}!`, cx, y + 210, 170 * pulse, seen ? '#62f58a' : '#ffe53a');
    }
    if (p.falseStart && (shown === STATES.COUNTDOWN || (playing && sim.raceClock < 1.6))) {
      // clear of the big word in the middle of the screen: high in the top lane, low in the bottom one
      text(`${L.falseStart}  +${RULES.falseStartS.toFixed(1)} s`, cx, y + (p.index === 0 ? 190 : 320), 96, '#ff4a3a');
    }
  }

  function drawWarmUp(p, y) {
    const col = PLAYER_COLORS[p.index];
    const cx = 1100;
    const glow = clamp(1 - (sim.clock - p.lastStepClock) / 0.28, 0, 1);
    if (!p.hasController) {
      ctx.fillStyle = 'rgba(8,8,16,.55)'; ctx.fillRect(0, y, VIEW_W, LANE_H);
      text(L.rival, cx, y + 250, 130, GHOST.main);
      return;
    }
    if (glow > 0) { ctx.fillStyle = col.main; ctx.globalAlpha = 0.42 * glow; ctx.fillRect(0, y, VIEW_W, LANE_H); ctx.globalAlpha = 1; }
    if (!p.present) {
      ctx.fillStyle = 'rgba(8,8,16,.45)'; ctx.fillRect(0, y, VIEW_W, LANE_H);
      text(names[p.index], cx, y + 190, 100, col.main);
      text(L.join, cx, y + 310, 90, '#fffdf5');
      return;
    }
    if (sim.readyStage === 'run') {
      const done = p.warmSteps >= RULES.warmSteps;
      text(done ? L.thisIsYou : L.run, cx, y + 170, done ? 120 : 104, done ? '#62f58a' : '#fffdf5');
      const n = RULES.warmSteps;
      const gap = 92;
      const x0 = cx - ((n - 1) * gap) / 2;
      for (let k = 0; k < n; k++) {
        const lit = k < p.warmSteps;
        ctx.fillStyle = INK; ctx.beginPath(); ctx.arc(x0 + k * gap, y + 262, 36, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = lit ? col.main : '#3a3748'; ctx.beginPath(); ctx.arc(x0 + k * gap, y + 262, 28, 0, Math.PI * 2); ctx.fill();
      }
    } else if (sim.readyStage === 'jump' && !p.warmJumped) {
      text(`${L.jump}!`, cx, y + 240, 190 * (1 + 0.06 * Math.sin(anim * 12)), '#ffe53a');
    } else {
      text(L.ready, cx - 70, y + 240, 170, '#62f58a');
      tick(cx - 70 + textWidth(L.ready, 170) / 2 + 100, y + 180, 130, '#62f58a');
    }
  }

  function drawLane(i) {
    const p = sim.players[i];
    const y = laneY(i);
    const camX = cameraX(p);
    ctx.save();
    ctx.beginPath(); ctx.rect(0, y, VIEW_W, LANE_H); ctx.clip();
    drawBackground(y, LANE_H - TRACK_H, camX);
    drawTrack(i, y, camX);
    drawGantry(y, camX);
    drawHurdles(p, y, camX);
    drawRunner(p, y, camX);
    if (shown === STATES.READY) drawWarmUp(p, y);
    else drawLaneMessages(p, y);
    drawLaneHud(p, y);
    ctx.restore();
    // a dark rule between the lanes
    ctx.fillStyle = INK;
    ctx.fillRect(0, y - 4, VIEW_W, 8);
  }

  // -------------------------------------------------------------- the strip along the top
  function drawStrip() {
    ctx.fillStyle = '#14121f'; ctx.fillRect(0, 0, VIEW_W, STRIP_H);
    const racing = shown !== STATES.READY;
    const length = sim.track.length;
    if (racing) {
      text(`${L.race} ${sim.series.race + 1}`, 34, 58, 46, '#b9b6cc', { align: 'left', lw: 8 });
      text(`${length} m`, 34, 114, 54, '#fffdf5', { align: 'left', lw: 9 });
    } else {
      text(L.warmup, 34, 86, 54, '#fffdf5', { align: 'left', lw: 9 });
    }
    const x0 = 370;
    const x1 = 1400;
    const y = 66;
    const at = (m) => x0 + (x1 - x0) * clamp(m / length, 0, 1);
    ctx.fillStyle = '#3a3748'; roundRect(x0 - 10, y - 9, x1 - x0 + 20, 18, 9); ctx.fill();
    ctx.fillStyle = '#fdfdfd';
    for (const h of sim.track.hurdles) ctx.fillRect(Math.round(at(h)) - 3, y - 16, 6, 32);
    chequer(x1 + 10, y - 28, 28, 56, 14);
    for (let i = 0; i < 2; i++) {
      const p = sim.players[i];
      const col = p.rival ? GHOST : PLAYER_COLORS[i];
      const x = at(p.distance);
      const dir = i === 0 ? -1 : 1;                        // player 1 rides above the line, player 2 below
      const tip = y + dir * 12;
      const base = y + dir * 52;
      ctx.fillStyle = INK;
      ctx.beginPath(); ctx.moveTo(x, tip - dir * 6); ctx.lineTo(x - 30, base + dir * 4); ctx.lineTo(x + 30, base + dir * 4); ctx.closePath(); ctx.fill();
      ctx.fillStyle = col.main;
      ctx.beginPath(); ctx.moveTo(x, tip + dir * 3); ctx.lineTo(x - 21, base); ctx.lineTo(x + 21, base); ctx.closePath(); ctx.fill();
    }
    // races won, and the clock
    const wins = sim.series.wins;
    text(String(wins[0]), 1500, 90, 80, PLAYER_COLORS[0].main, { lw: 12 });
    text('-', 1548, 84, 60, '#b9b6cc', { lw: 8 });
    text(String(wins[1]), 1596, 90, 80, sim.players[1].rival ? GHOST.main : PLAYER_COLORS[1].main, { lw: 12 });
    if (shown === STATES.READY) {
      if (sim.startLock <= 0) {
        text(L.start, VIEW_W - 36, 58, 44, '#ffd23f', { align: 'right', lw: 8 });
        text(`= ${L.skip}`, VIEW_W - 36, 110, 44, '#b9b6cc', { align: 'right', lw: 8 });
      }
    } else {
      const clock = shown === STATES.COUNTDOWN && !sim.resuming ? 0 : sim.raceClock;
      text(formatTime(clock * 1000), VIEW_W - 36, 94, 84, '#fffdf5', { align: 'right', lw: 12 });
    }
  }

  // -------------------------------------------------------------- overlays over both lanes
  const MID = STRIP_H + LANE_H;                           // the line between the lanes

  function band(h, alpha = 0.78) {
    ctx.fillStyle = `rgba(10,9,18,${alpha})`;
    ctx.fillRect(0, MID - h / 2, VIEW_W, h);
    ctx.fillStyle = INK;
    ctx.fillRect(0, MID - h / 2 - 6, VIEW_W, 6);
    ctx.fillRect(0, MID + h / 2, VIEW_W, 6);
  }

  function drawCountdown() {
    if (sim.resuming) {
      text(String(3 - Math.max(0, sim.beat)), VIEW_W / 2, MID + 110, 310, '#fffdf5', { lw: 50 });
      return;
    }
    if (sim.phase === 'intro') {
      band(330);
      text(`${L.race} ${sim.series.race + 1}`, VIEW_W / 2, MID - 30, 120, '#ffd23f');
      text(`${sim.track.length} m  ·  ${sim.track.hurdles.length} ${L.hurdles}`, VIEW_W / 2, MID + 110, 110, '#fffdf5');
    } else if (sim.phase === 'marks') {
      text(L.marks, VIEW_W / 2, MID + 62, 170, '#fffdf5', { lw: 34 });
    } else {
      text(L.set, VIEW_W / 2, MID + 96, 270, '#ffd23f', { lw: 46 });
    }
  }

  function drawGo() {
    const k = clamp(sim.goFlash / RULES.goFlashS, 0, 1);
    ctx.globalAlpha = Math.min(1, k * 2.5);
    text(L.go, VIEW_W / 2, MID + 120, 340 + 60 * (1 - k), '#62f58a');
    ctx.globalAlpha = 1;
  }

  function resultRow(i, r, y, big) {
    const p = sim.players[i];
    const col = p.rival ? GHOST : PLAYER_COLORS[i];
    const won = r.winner === i + 1;
    const name = p.rival ? L.rival : names[i];
    const ms = r.timesMs[i];
    const size = big ? 96 : 60;
    ctx.fillStyle = col.main;
    ctx.fillRect(330, y - size * 0.86, 22, size);
    text(name, 380, y, size, col.main, { align: 'left' });
    text(ms === null ? L.noTime : formatTime(ms), 1330, y, big ? 130 : 70, won ? '#fff27a' : '#e8e6f2', { align: 'right' });
    if (won && big) text(L.wins, 1380, y, 80, '#fff27a', { align: 'left' });
    if (big && r.newBest && r.newBest[i]) text(L.newBest, 1380, y - (won ? 86 : 10), 44, '#62f58a', { align: 'left', lw: 8 });
  }

  function drawFinish() {
    const r = sim.result;
    if (!r) return;
    band(600, 0.86);
    const flash = paused ? 0 : clamp(1 - sim.stateTime / 0.3, 0, 1);
    const photo = r.marginMs !== null && r.marginMs < 150;
    const head = r.winner === 0 ? L.deadHeat : photo ? `${L.photoFinish}!` : L.finish;
    text(head, VIEW_W / 2, MID - 170, 110, '#fffdf5');
    resultRow(0, r, MID - 20, true);
    resultRow(1, r, MID + 120, true);
    const wins = sim.series.wins;
    const over = wins[0] >= 2 || wins[1] >= 2 || sim.series.race >= TRACKS.length - 1;
    const tail = over ? '' : `${L.next}: ${TRACKS[sim.series.race + 1].length} m`;
    const margin = r.marginMs !== null && r.winner ? `+${(r.marginMs / 1000).toFixed(2)} s` : '';
    text([margin, tail].filter(Boolean).join('   ·   '), VIEW_W / 2, MID + 250, 60, '#b9b6cc', { lw: 10 });
    if (flash > 0) { ctx.fillStyle = `rgba(255,255,255,${flash})`; ctx.fillRect(0, 0, VIEW_W, VIEW_H); }
  }

  function bestsLine() {
    const parts = [];
    for (const t of TRACKS) if (sim.bests[t.length] > 0) parts.push(`${t.length} m  ${formatTime(sim.bests[t.length])}`);
    return parts.length ? `${L.best}   ${parts.join('   ·   ')}` : '';
  }

  function drawGameOver() {
    const fade = paused ? 1 : clamp(sim.stateTime / 0.6, 0, 1);
    ctx.fillStyle = `rgba(10,9,18,${0.9 * fade})`;
    ctx.fillRect(0, 0, VIEW_W, VIEW_H);
    if (fade < 1) return;
    const s = sim.series;
    const w = s.winner;
    const wp = w ? sim.players[w - 1] : null;
    const col = !wp ? '#fffdf5' : wp.rival ? GHOST.main : PLAYER_COLORS[w - 1].main;
    const head = !wp ? L.draw : `${wp.rival ? L.rival : names[w - 1]} ${L.wins}`;
    text(head, VIEW_W / 2, 200, 150, col, { lw: 26 });
    text(L.duel, VIEW_W / 2, 290, 60, '#b9b6cc', { lw: 10 });
    text(String(s.wins[0]), VIEW_W / 2 - 130, 450, 170, PLAYER_COLORS[0].main, { lw: 24 });
    text('-', VIEW_W / 2, 436, 120, '#b9b6cc', { lw: 16 });
    text(String(s.wins[1]), VIEW_W / 2 + 130, 450, 170, sim.players[1].rival ? GHOST.main : PLAYER_COLORS[1].main, { lw: 24 });
    let y = 560;
    for (const r of s.results) {
      text(`${r.length} m`, 470, y, 64, '#fffdf5', { align: 'right' });
      for (let i = 0; i < 2; i++) {
        const p = sim.players[i];
        const c = p.rival ? GHOST.main : PLAYER_COLORS[i].main;
        const ms = r.timesMs[i];
        const x = i === 0 ? 800 : 1240;
        text(ms === null ? L.noTime : formatTime(ms), x, y, 76, r.winner === i + 1 ? '#fff27a' : c, { align: 'center' });
        if (r.winner === i + 1) tick(x + 190, y - 24, 60, '#62f58a');
      }
      y += 92;
    }
    const bests = bestsLine();
    if (bests) text(bests, VIEW_W / 2, 900, 46, sim.newBests.length ? '#62f58a' : '#b9b6cc', { lw: 8 });
    if (sim.lock <= 0) {
      ctx.globalAlpha = 0.7 + 0.3 * Math.sin(anim * 5);
      text(`${L.start} = ${L.rematch}`, VIEW_W / 2, 1010, 84, '#ffd23f');
      ctx.globalAlpha = 1;
    }
  }

  function drawPaused() {
    ctx.fillStyle = 'rgba(10,9,18,.74)';
    ctx.fillRect(0, 0, VIEW_W, VIEW_H);
    const byPlayer = sim.pausedBy === 'player';
    text(byPlayer ? L.pausedByPlayer : L.paused, VIEW_W / 2, 520, 230, '#fffdf5', { lw: 36 });
    if (byPlayer) {
      ctx.globalAlpha = 0.7 + 0.3 * Math.sin(anim * 5);
      text(L.resume, VIEW_W / 2, 700, 110, '#ffd23f');
      ctx.globalAlpha = 1;
    }
  }

  function drawTitle() {
    const art = assets.get('title');
    if (art) {
      const k = Math.max(VIEW_W / art.naturalWidth, VIEW_H / art.naturalHeight);
      const w = art.naturalWidth * k;
      const h = art.naturalHeight * k;
      ctx.drawImage(art, Math.round((VIEW_W - w) / 2), Math.round((VIEW_H - h) / 2), Math.round(w), Math.round(h));
    } else {
      // the stand, the two tracks and both runners, large
      ctx.fillStyle = '#6aa5db'; ctx.fillRect(0, 0, VIEW_W, VIEW_H);
      drawBackground(140, 440, anim * 0.6, 1);
      ctx.fillStyle = PLAYER_COLORS[0].track; ctx.fillRect(0, 580, VIEW_W, VIEW_H - 580);
      ctx.fillStyle = '#fdfdfd'; ctx.fillRect(0, 580, VIEW_W, 10); ctx.fillRect(0, 690, VIEW_W, 8);
      for (let i = 0; i < 2; i++) {
        const x = 1000 + i * 380;
        const footY = 700 + i * 70;
        ctx.fillStyle = 'rgba(0,0,0,.3)';
        ctx.beginPath(); ctx.ellipse(x, footY + 6, 100, 16, 0, 0, Math.PI * 2); ctx.fill();
        drawRunnerSprite({ index: i, rival: false, lastStepClock: -10 }, Math.floor(anim * 5 + i) % 2 ? 'b' : 'a', x, footY, 300);
      }
      const hurdle = assets.get('hurdle');
      sprite(hurdle || placeholder.hurdle, 1740, 780, 190, hurdle ? 'hurdle' : null);
    }
    // the calm top of the picture carries the name; a dark foot carries the how-to lines
    const shade = ctx.createLinearGradient(0, 0, 0, 470);
    shade.addColorStop(0, 'rgba(10,9,18,.6)');
    shade.addColorStop(1, 'rgba(10,9,18,0)');
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, VIEW_W, 470);
    text(L.title.toUpperCase(), VIEW_W / 2, 230, 220, '#ffd23f', { lw: 40 });
    ctx.globalAlpha = 0.86 + 0.14 * Math.sin(anim * 5);
    text(L.start, VIEW_W / 2, 390, 120, '#62f58a', { lw: 22 });
    ctx.globalAlpha = 1;
    const lines = how.slice(0, 3);
    const footH = 56 + lines.length * 70;
    ctx.fillStyle = 'rgba(10,9,18,.8)';
    ctx.fillRect(0, VIEW_H - footH, VIEW_W, footH);
    ctx.fillStyle = INK;
    ctx.fillRect(0, VIEW_H - footH - 6, VIEW_W, 6);
    let y = VIEW_H - footH + 78;
    for (const line of lines) {
      text(line.text, 70, y, 52, '#fffdf5', { align: 'left', lw: 9 });
      y += 70;
    }
    // best times, one under the other on the right of the foot
    y = VIEW_H - footH + 78;
    for (const t of TRACKS) {
      if (!(sim.bests[t.length] > 0)) continue;
      text(`${L.best} ${t.length} m   ${formatTime(sim.bests[t.length])}`, VIEW_W - 70, y, 46, '#fff27a', { align: 'right', lw: 8 });
      y += 70;
    }
  }

  // -------------------------------------------------------------- frame
  function render(dt) {
    if (dt > 0) anim += dt;
    draws += 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#0c0b14';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(scale, 0, 0, scale, offX, offY);
    ctx.imageSmoothingEnabled = false;
    ctx.save();
    ctx.beginPath(); ctx.rect(0, 0, VIEW_W, VIEW_H); ctx.clip();
    paused = sim.state === STATES.PAUSED;
    shown = paused ? sim.pausedState || STATES.TITLE : sim.state;      // a pause dims whatever was on screen
    if (shown === STATES.TITLE) {
      drawTitle();
    } else {
      drawLane(0);
      drawLane(1);
      drawStrip();
      if (shown === STATES.COUNTDOWN && !paused) drawCountdown();
      if (shown === STATES.PLAYING && sim.goFlash > 0 && !paused) drawGo();
      if (shown === STATES.FINISH) drawFinish();
      if (shown === STATES.GAMEOVER) drawGameOver();
    }
    if (paused) drawPaused();
    ctx.restore();
  }

  function dispose() {
    if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
    tintCache.clear();
  }

  return {
    canvas, resize, render, dispose,
    info: () => ({ width: canvas.width, height: canvas.height, scale: Math.round(scale * 1000) / 1000, draws }),
  };
}
