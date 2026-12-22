// Penalty Keeper: the picture. One 2D canvas with a 1920 x 1080 logical layout scaled to the container,
// nearest-neighbour. Every image is optional: a missing id is drawn as a flat placeholder, so the game
// looks the same shape with no art at all. The view reads the simulation and never writes to it.
// All wording that depends on the input comes from `labels`; nothing here knows how the game is played.
import { RULES, STATES, PHASES } from './sim.js';

export const LAYOUT = Object.freeze({
  W: 1920, H: 1080,
  goalX0: 360, goalX1: 1560,      // inside of the posts (the background's calm area is x 403..1517)
  goalLine: 768,                  // y of the goal line, the keeper's feet (a background image may say `goalLine`)
  goalH: 438,                     // height of the mouth when there is no goal image to take it from
  spotX: 960, spotY: 1031,        // the penalty spot (a background image may say `penaltySpot`)
  ballR: 46, ballFarR: 24,
  keeperH: 318,                   // a standing keeper, feet to head, px
  jumpPx: 55,
});

export const DEFAULT_LABELS = Object.freeze({
  title: 'Penalty Keeper', start: 'START', resume: 'START', paused: 'PAUSED', pausedByPlayer: 'PAUSED',
  left: 'LEFT', right: 'RIGHT', centre: 'MIDDLE', jump: 'JUMP', squat: 'SQUAT',
  saved: 'SAVED!', goal: 'GOAL', round: 'ROUND', ready: 'GET READY', warmupDone: 'GOOD!',
  goals: 'GOALS', best: 'BEST', newBest: 'NEW BEST!', gameOver: 'FULL TIME', saves: 'SAVES',
  corner: 'CORNER', high: 'HIGH SHOTS', low: 'LOW SHOTS', feint: 'WATCH HIS LEAN. IT CAN LIE', faster: 'FASTER',
  skip: '',                       // warm-up hint; empty = show `start`
});

const L = LAYOUT;
const FONT = '"Arial Black", "Arial Rounded MT Bold", Impact, "Helvetica Neue", system-ui, sans-serif';
const INK = '#0b0e1f';
const YELLOW = '#ffd60a';
const CREAM = '#fff8e1';
const GREEN = '#4cf08a';
const RED = '#ff4d4d';
const CYAN = '#45d7ff';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (t) => { const u = clamp(t, 0, 1); return u * u * (3 - 2 * u); };
const hash = (n) => { let x = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b); x ^= x >>> 13; x = Math.imul(x, 0xc2b2ae35); return ((x ^ (x >>> 16)) >>> 0) / 4294967296; };

/**
 * @param {{container:HTMLElement, sim:object, assets:object, labels?:object}} deps
 */
export function createView({ container, sim, assets, labels: custom }) {
  const labels = { ...DEFAULT_LABELS };
  if (custom) for (const key of Object.keys(custom)) if (typeof custom[key] === 'string' && custom[key]) labels[key] = custom[key];
  const up = (s) => String(s).toUpperCase();

  const canvas = document.createElement('canvas');
  canvas.className = 'pk-canvas';
  canvas.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;display:block;image-rendering:pixelated;background:#05081c';
  container.appendChild(canvas);
  // The HUD is drawn on the canvas; this element carries the same facts as text for assistive tech.
  const hud = document.createElement('div');
  hud.className = 'pk-hud';
  hud.setAttribute('role', 'status');
  hud.setAttribute('aria-live', 'polite');
  hud.style.cssText = 'position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;pointer-events:none';
  container.appendChild(hud);
  let hudText = '';

  const ctx = canvas.getContext('2d');
  let cw = 1;
  let ch = 1;
  let scale = 1;
  let ox = 0;
  let oy = 0;
  let vt = 0;                 // view clock, real seconds
  let draws = 0;
  let kx = L.W / 2;           // where the keeper is drawn (chases the column, fast)
  let lastShotId = 0;
  let spin = 0;
  let shake = 0;
  let flash = null;           // { color, t }
  let bulge = null;           // { x, y, t }
  let pop = 0;                // seconds since the result text appeared
  let tick = 0;               // seconds since a warm-up step was confirmed
  const bits = [];            // confetti
  let bgCache = null;

  function resize(w, h) {
    const dpr = Math.min(globalThis.devicePixelRatio || 1, 2);
    cw = Math.max(1, Math.round(w * dpr));
    ch = Math.max(1, Math.round(h * dpr));
    if (canvas.width !== cw) canvas.width = cw;
    if (canvas.height !== ch) canvas.height = ch;
    scale = Math.min(cw / L.W, ch / L.H);
    ox = (cw - L.W * scale) / 2;
    oy = (ch - L.H * scale) / 2;
  }

  // ---------------------------------------------------------------- small drawing tools
  function logical(sx = 0, sy = 0) {
    ctx.setTransform(scale, 0, 0, scale, ox + sx * scale, oy + sy * scale);
    ctx.imageSmoothingEnabled = false;
  }

  /** A full-frame picture: it fills the 16:9 logical frame, so its goal line stays under the goal. */
  function full(img) {
    logical();
    ctx.drawImage(img, 0, 0, L.W, L.H);
  }

  function font(size) { ctx.font = `900 ${Math.round(size)}px ${FONT}`; }

  /** Outlined text. Shrinks to fit `maxW`. Returns the size used. */
  function text(str, x, y, size, fill, opt = {}) {
    let s = size;
    font(s);
    if (opt.maxW) {
      const w = ctx.measureText(str).width;
      if (w > opt.maxW) { s = Math.max(12, s * opt.maxW / w); font(s); }
    }
    ctx.textAlign = opt.align || 'center';
    ctx.textBaseline = opt.baseline || 'middle';
    ctx.lineJoin = 'round';
    ctx.miterLimit = 2;
    const lw = opt.lw === undefined ? Math.max(6, s * 0.16) : opt.lw;
    if (lw > 0) {
      ctx.lineWidth = lw;
      ctx.strokeStyle = opt.stroke || INK;
      ctx.strokeText(str, x, y);
    }
    ctx.fillStyle = fill;
    ctx.fillText(str, x, y);
    return s;
  }

  /** Flat blocks with one dark outline around the lot: the placeholder style. Each is [x, y, w, h, colour]. */
  function blocks(list, u = 1, out = 4) {
    ctx.fillStyle = INK;
    for (const b of list) ctx.fillRect(b[0] * u - out, b[1] * u - out, b[2] * u + out * 2, b[3] * u + out * 2);
    for (const b of list) { ctx.fillStyle = b[4]; ctx.fillRect(b[0] * u, b[1] * u, b[2] * u, b[3] * u); }
  }

  function pill(x, y, w, h, fill, stroke, lw = 8) {
    const r = Math.min(h / 2, 28);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y); ctx.arcTo(x + w, y, x + w, y + r, r);
    ctx.lineTo(x + w, y + h - r); ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
    ctx.lineTo(x + r, y + h); ctx.arcTo(x, y + h, x, y + h - r, r);
    ctx.lineTo(x, y + r); ctx.arcTo(x, y, x + r, y, r);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    if (stroke) { ctx.lineWidth = lw; ctx.strokeStyle = stroke; ctx.stroke(); }
  }

  /** A solid arrow head in a box of `size`, centred on (x, y). dir: 'left' | 'right' | 'up' | 'down' | 'dot'. */
  function arrow(dir, x, y, size, fill) {
    const h = size / 2;
    ctx.beginPath();
    if (dir === 'left') { ctx.moveTo(x - h, y); ctx.lineTo(x + h, y - h); ctx.lineTo(x + h, y + h); }
    else if (dir === 'right') { ctx.moveTo(x + h, y); ctx.lineTo(x - h, y - h); ctx.lineTo(x - h, y + h); }
    else if (dir === 'up') { ctx.moveTo(x, y - h); ctx.lineTo(x + h, y + h); ctx.lineTo(x - h, y + h); }
    else if (dir === 'down') { ctx.moveTo(x, y + h); ctx.lineTo(x + h, y - h); ctx.lineTo(x - h, y - h); }
    else { ctx.arc(x, y, h * 0.7, 0, Math.PI * 2); }
    ctx.closePath();
    ctx.lineJoin = 'round';
    ctx.lineWidth = 8;
    ctx.strokeStyle = INK;
    ctx.stroke();
    ctx.fillStyle = fill;
    ctx.fill();
  }

  const frac4 = (v) => Array.isArray(v) && v.length === 4 && v.every((n) => Number.isFinite(n) && n >= 0 && n <= 1) && v[2] > v[0] && v[3] > v[1];

  /** Where an image stands, as fractions of it: `pivot` from the manifest, else bottom-centre above `baseMargin`. */
  function pivotOf(id) {
    const e = assets.entry(id);
    const p = e.pivot;
    if (Array.isArray(p) && p.length === 2 && p.every((n) => Number.isFinite(n) && n >= 0 && n <= 1)) return p;
    return [0.5, 1 - clamp(Number(e.baseMargin) || 0, 0, 0.5)];
  }

  /** Height of the subject above its standing point, in image pixels (`content` from the manifest, else the lot). */
  function subjectPx(id) {
    const img = assets.get(id);
    const c = assets.entry(id).content;
    const py = pivotOf(id)[1];
    const top = frac4(c) && c[1] < py ? c[1] : 0;
    return Math.max(1, (py - top) * img.naturalHeight);
  }

  /**
   * An image standing at (x, y) with its subject `h` tall; the aspect is the image's own. With
   * `opt.like` (another id of the same pose set, same file size) the scale is that image's at `opt.likeH`,
   * so poses swap in place without the character changing size. False when the image is missing.
   */
  function sprite(id, x, y, h, opt = {}) {
    const img = assets.get(id);
    if (!img) return false;
    const ref = opt.like ? assets.get(opt.like) : null;
    const shared = ref && ref.naturalWidth === img.naturalWidth && ref.naturalHeight === img.naturalHeight;
    const k = shared ? opt.likeH / subjectPx(opt.like) : h / subjectPx(id);
    const pv = pivotOf(id);
    const w = img.naturalWidth * k;
    const t = img.naturalHeight * k;
    ctx.save();
    ctx.translate(x, y);
    if (opt.rot) ctx.rotate(opt.rot);
    if (opt.flip) ctx.scale(-1, 1);
    ctx.drawImage(img, -pv[0] * w, -pv[1] * t, w, t);
    ctx.restore();
    return true;
  }

  /** How far to the side of its standing point a keeper image's gloves are, px on screen (0 when it does not say). */
  function gloveReach(id, like, likeH) {
    const img = assets.get(id);
    const ref = assets.get(like);
    const gl = assets.entry(id).gloves;
    if (!img || !ref || !frac4(gl)) return 0;
    const k = likeH / subjectPx(like);
    return (pivotOf(id)[0] - (gl[0] + gl[2]) / 2) * img.naturalWidth * k;
  }

  // ---------------------------------------------------------------- geometry
  /** Goal line and penalty spot: the background image's own, when it is there and says so. */
  function ground() {
    const lay = { line: L.goalLine, spotX: L.spotX, spotY: L.spotY };
    if (!assets.get('background')) return lay;
    const e = assets.entry('background');
    if (Number.isFinite(e.goalLine) && e.goalLine > 0.4 && e.goalLine < 0.9) lay.line = Math.round(e.goalLine * L.H);
    const p = e.penaltySpot;
    if (Array.isArray(p) && p.length === 2 && p[0] > 0.2 && p[0] < 0.8 && p[1] > e.goalLine && p[1] <= 1) {
      lay.spotX = Math.round(p[0] * L.W);
      lay.spotY = Math.round(p[1] * L.H);
    }
    return lay;
  }

  /** The goal mouth on screen, and where its image goes. Follows the image's own shape when there is one. */
  function goalRect() {
    const lay = ground();
    const g = { x0: L.goalX0, x1: L.goalX1, top: lay.line - L.goalH, line: lay.line, spotX: lay.spotX, spotY: lay.spotY, img: null };
    const img = assets.get('goal');
    if (img) {
      const e = assets.entry('goal');
      const mouth = frac4(e.opening) ? e.opening : frac4(e.mouth) ? e.mouth : [0, 0, 1, 1];
      const k = (g.x1 - g.x0) / ((mouth[2] - mouth[0]) * img.naturalWidth);
      g.top = clamp(g.line - (mouth[3] - mouth[1]) * img.naturalHeight * k, 210, g.line - 240);
      g.img = {
        img, x: g.x0 - mouth[0] * img.naturalWidth * k, y: g.line - mouth[3] * img.naturalHeight * k,
        w: img.naturalWidth * k, h: img.naturalHeight * k,
      };
    }
    g.w = g.x1 - g.x0;
    g.h = g.line - g.top;
    return g;
  }

  const zoneRect = (g, col, row) => ({ x: g.x0 + col * g.w / 3, y: g.top + row * g.h / 3, w: g.w / 3, h: g.h / 3 });
  const zoneCentre = (g, col, row) => ({ x: g.x0 + (col + 0.5) * g.w / 3, y: g.top + (row + 0.5) * g.h / 3 });

  const inPlay = () => (sim.state === STATES.PLAYING || sim.state === STATES.PAUSED) && sim.phase;

  // ---------------------------------------------------------------- background
  function buildBackground() {
    const c = document.createElement('canvas');
    c.width = 960;
    c.height = 540;
    const b = c.getContext('2d');
    for (let y = 0; y < 70; y += 2) {                                   // night sky
      const t = y / 70;
      b.fillStyle = `rgb(${Math.round(6 + 14 * t)},${Math.round(9 + 22 * t)},${Math.round(34 + 52 * t)})`;
      b.fillRect(0, y, 960, 2);
    }
    b.fillStyle = '#141938';                                            // the stand
    b.fillRect(0, 62, 960, 272);
    const shirts = ['#e8475b', '#f2c14e', '#4aa3df', '#f4f4f4', '#7bd389', '#c77dff', '#ff9f43'];
    for (let row = 0; row < 44; row++) {                                // the crowd, one blob a head
      for (let col = 0; col < 160; col++) {
        const r = hash(row * 1000 + col);
        const middle = col > 28 && col < 132;                           // the goal goes here: keep it quiet
        if (r < (middle ? 0.82 : 0.3)) continue;
        b.fillStyle = r > 0.95 ? '#0d1128' : shirts[Math.floor(hash(row * 77 + col * 13) * shirts.length)];
        b.globalAlpha = (middle ? 0.5 : 1) * (0.35 + 0.5 * (row / 44));
        b.fillRect(col * 6 + (row % 2) * 3, 66 + row * 6, 4, 4);
      }
    }
    b.globalAlpha = 1;
    for (let i = 0; i < 4; i++) {                                       // floodlights
      const x = 96 + i * 256;
      b.fillStyle = 'rgba(255,255,220,.10)';
      b.fillRect(x - 60, 6, 120, 58);
      b.fillStyle = 'rgba(255,255,220,.18)';
      b.fillRect(x - 36, 12, 72, 30);
      b.fillStyle = '#fffbe0';
      for (let k = 0; k < 4; k++) b.fillRect(x - 26 + k * 14, 18, 10, 10);
      b.fillStyle = '#2a2f55';
      b.fillRect(x - 2, 30, 4, 34);
    }
    const boards = ['#c2d536', '#214fa3', '#ec2028', '#f26e23', '#dbd2bf', '#214fa3'];
    for (let i = 0; i < 12; i++) {                                      // advertising boards
      b.fillStyle = boards[i % boards.length];
      b.fillRect(i * 80, 334, 78, 23);
      b.fillStyle = 'rgba(0,0,0,.25)';
      b.fillRect(i * 80 + 10, 342, 58, 7);
    }
    b.fillStyle = INK;
    b.fillRect(0, 356, 960, 3);
    let y0 = 359;                                                       // pitch, mown in bands
    for (let k = 0; k < 7; k++) {
      const y1 = Math.round(359 + 181 * Math.pow((k + 1) / 7, 1.4));
      b.fillStyle = k % 2 ? '#1d8a3c' : '#23a046';
      b.fillRect(0, y0, 960, y1 - y0);
      y0 = y1;
    }
    b.fillStyle = 'rgba(255,255,255,.85)';
    b.fillRect(0, 382, 960, 4);                                         // goal line, y 768 on screen
    const line = (xa, ya, xb, yb) => {
      const n = Math.max(Math.abs(xb - xa), Math.abs(yb - ya));
      for (let i = 0; i <= n; i++) b.fillRect(Math.round(lerp(xa, xb, i / n)), Math.round(lerp(ya, yb, i / n)), 3, 3);
    };
    line(116, 385, 60, 432); line(844, 385, 900, 432);                  // six-yard box
    b.fillRect(60, 430, 843, 4);
    b.beginPath();                                                      // the spot, (960, 1031) on screen
    b.ellipse(480, 515, 14, 6, 0, 0, Math.PI * 2);
    b.fill();
    return c;
  }

  function drawBackground() {
    const img = assets.get('background');
    if (img) { full(img); return false; }
    if (!bgCache) bgCache = buildBackground();
    full(bgCache);
    return true;
  }

  /** Camera flashes in the stand after a save (placeholder stadium only: the art has its own crowd). */
  function drawFlashes(amount) {
    if (amount <= 0) return;
    const frame = Math.floor(vt * 18);
    ctx.fillStyle = '#ffffff';
    for (let i = 0; i < 26; i++) {
      const r = hash(frame * 131 + i);
      if (r > amount) continue;
      const x = hash(frame * 17 + i * 7) * L.W;
      const y = 140 + hash(frame * 29 + i * 3) * 500;
      ctx.fillRect(x, y, 12, 12);
      ctx.fillRect(x - 8, y + 4, 28, 4);
      ctx.fillRect(x + 4, y - 8, 4, 28);
    }
  }

  // ---------------------------------------------------------------- goal and net
  function bulgeAt(x, y) {
    if (!bulge) return null;
    const a = Math.exp(-3.2 * bulge.t) * (0.65 + 0.35 * Math.cos(bulge.t * 13));
    const dx = bulge.x - x;
    const dy = bulge.y - y;
    const f = Math.exp(-(dx * dx + dy * dy) / (2 * 150 * 150)) * a;
    return { x: x + dx * 0.42 * f, y: y + dy * 0.42 * f - 26 * f };
  }

  function drawGoal(g) {
    if (g.img) {
      const k = bulge ? Math.exp(-5 * bulge.t) * Math.sin(bulge.t * 40) * 5 : 0;      // the frame shudders
      ctx.drawImage(g.img.img, g.img.x, g.img.y + k, g.img.w, g.img.h);
      if (bulge && bulge.t < 0.9) {                                                    // and the net gives
        const a = 1 - bulge.t / 0.9;
        ctx.strokeStyle = `rgba(255,255,255,${0.55 * a})`;
        ctx.lineWidth = 5;
        for (let i = 1; i <= 3; i++) {
          ctx.beginPath();
          ctx.ellipse(bulge.x, bulge.y - 10, i * 36 * (0.5 + bulge.t), i * 26 * (0.5 + bulge.t), 0, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
      return;
    }
    ctx.fillStyle = 'rgba(6,10,28,.42)';
    ctx.fillRect(g.x0, g.top, g.w, g.h);
    ctx.strokeStyle = 'rgba(255,255,255,.30)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    const stepX = g.w / 24;
    const stepY = g.h / 9;
    const point = (x, y, first) => {
      const p = bulgeAt(x, y) || { x, y };
      if (first) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
    };
    for (let i = 1; i < 24; i++) for (let j = 0; j <= 9; j++) point(g.x0 + i * stepX, g.top + j * stepY, j === 0);
    for (let j = 1; j < 9; j++) for (let i = 0; i <= 24; i++) point(g.x0 + i * stepX, g.top + j * stepY, i === 0);
    ctx.stroke();
    const post = 20;
    blocks([
      [g.x0 - post, g.top - post, post, g.h + post, '#f4f4f4'],
      [g.x1, g.top - post, post, g.h + post, '#f4f4f4'],
      [g.x0 - post, g.top - post, g.w + post * 2, post, '#f4f4f4'],
    ]);
    ctx.fillStyle = '#c9cede';
    ctx.fillRect(g.x0 - 7, g.top, 7, g.h);
    ctx.fillRect(g.x1 + post - 7, g.top, 7, g.h);
    ctx.fillRect(g.x0 - post, g.top - 7, g.w + post * 2, 7);
  }

  // ---------------------------------------------------------------- zones: what the keeper covers, where the ball goes
  function drawCovered(g) {
    const k = sim.keeper;
    const z = zoneRect(g, k.col, k.row);
    ctx.fillStyle = 'rgba(20,120,220,.30)';
    ctx.fillRect(z.x + 6, z.y + 6, z.w - 12, z.h - 12);
    ctx.setLineDash([30, 18]);
    ctx.lineWidth = 14;
    ctx.strokeStyle = 'rgba(11,14,31,.8)';
    ctx.strokeRect(z.x + 10, z.y + 10, z.w - 20, z.h - 20);
    ctx.lineWidth = 7;
    ctx.strokeStyle = CYAN;
    ctx.strokeRect(z.x + 10, z.y + 10, z.w - 20, z.h - 20);
    ctx.setLineDash([]);
  }

  function drawMarker(g) {
    const shot = sim.shot;
    if (!shot || !inPlay()) return;
    const flying = sim.phase === PHASES.FLIGHT;
    const after = sim.phase === PHASES.RESULT ? sim.phaseTime : 0;
    if (!flying && !(sim.phase === PHASES.RESULT && after < 0.5)) return;
    const z = zoneRect(g, shot.col, shot.row);
    const covered = sim.keeper.col === shot.col && sim.keeper.row === shot.row;
    const beat = 0.5 + 0.5 * Math.sin(vt * 16);
    const alpha = flying ? 1 : 1 - after / 0.5;
    const main = sim.phase === PHASES.RESULT ? (sim.result.kind === 'save' ? GREEN : RED) : covered ? GREEN : YELLOW;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = covered || sim.phase === PHASES.RESULT ? main : '#ff5a36';
    ctx.globalAlpha = alpha * (0.5 + 0.22 * beat);
    ctx.fillRect(z.x, z.y, z.w, z.h);
    ctx.globalAlpha = alpha;
    ctx.lineWidth = 22;
    ctx.strokeStyle = INK;
    ctx.strokeRect(z.x + 6, z.y + 6, z.w - 12, z.h - 12);
    ctx.lineWidth = 12;
    ctx.strokeStyle = main;
    ctx.strokeRect(z.x + 6, z.y + 6, z.w - 12, z.h - 12);
    if (flying) {
      // a ring that closes on the spot the ball will hit: when it is small, the ball is there
      const u = clamp(sim.flightT / shot.window, 0, 1);
      const c = zoneCentre(g, shot.col, shot.row);
      const r = lerp(190, 30, u);
      ctx.beginPath();
      ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
      ctx.lineWidth = 16;
      ctx.strokeStyle = INK;
      ctx.stroke();
      ctx.lineWidth = 8;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
      ctx.fillStyle = main;
      ctx.fillRect(c.x - 5, c.y - 26, 10, 52);
      ctx.fillRect(c.x - 26, c.y - 5, 52, 10);
    }
    ctx.restore();
  }

  // ---------------------------------------------------------------- keeper
  const JERSEY = '#ff8a1f';
  const JERSEY_D = '#d96a0a';
  const SHORTS = '#1c2140';
  const SKIN = '#f2b98a';
  const HAIR = '#3a2416';
  const GLOVE = '#f7f052';
  const SOCK = '#f4f4f4';
  const BOOT = '#14162a';

  const KEEPER_SHAPES = {
    keeper_idle: [
      [-15, -5, 13, 5, BOOT], [2, -5, 13, 5, BOOT], [-13, -36, 10, 31, SOCK], [3, -36, 10, 31, SOCK],
      [-15, -50, 30, 16, SHORTS], [-16, -82, 32, 33, JERSEY], [-16, -56, 32, 6, JERSEY_D],
      [-30, -80, 14, 10, JERSEY], [16, -80, 14, 10, JERSEY], [-34, -74, 10, 18, JERSEY], [24, -74, 10, 18, JERSEY],
      [-37, -60, 15, 15, GLOVE], [22, -60, 15, 15, GLOVE],
      [-9, -98, 18, 16, SKIN], [-9, -101, 18, 6, HAIR],
    ],
    // stretching to screen left (the caller mirrors it for the right, and tilts it)
    keeper_side: [
      [-15, -5, 13, 5, BOOT], [2, -5, 13, 5, BOOT], [-13, -36, 10, 31, SOCK], [3, -36, 10, 31, SOCK],
      [-15, -50, 30, 16, SHORTS], [-16, -82, 32, 33, JERSEY], [-16, -56, 32, 6, JERSEY_D],
      [-48, -96, 34, 10, JERSEY], [-48, -80, 34, 10, JERSEY],
      [-64, -100, 17, 17, GLOVE], [-64, -82, 17, 17, GLOVE],
      [-9, -100, 18, 16, SKIN], [-9, -103, 18, 6, HAIR],
    ],
    keeper_up: [
      [-15, -5, 13, 5, BOOT], [2, -5, 13, 5, BOOT], [-13, -34, 10, 29, SOCK], [3, -34, 10, 29, SOCK],
      [-15, -48, 30, 16, SHORTS], [-16, -80, 32, 33, JERSEY], [-16, -54, 32, 6, JERSEY_D],
      [-19, -114, 10, 36, JERSEY], [9, -114, 10, 36, JERSEY],
      [-23, -130, 17, 17, GLOVE], [6, -130, 17, 17, GLOVE],
      [-9, -96, 18, 16, SKIN], [-9, -99, 18, 6, HAIR],
    ],
    keeper_low: [
      [-22, -5, 14, 5, BOOT], [8, -5, 14, 5, BOOT], [-20, -18, 11, 13, SOCK], [9, -18, 11, 13, SOCK],
      [-20, -30, 40, 14, SHORTS], [-17, -56, 34, 28, JERSEY], [-17, -34, 34, 6, JERSEY_D],
      [-30, -52, 14, 10, JERSEY], [16, -52, 14, 10, JERSEY], [-36, -46, 10, 30, JERSEY], [26, -46, 10, 30, JERSEY],
      [-42, -18, 17, 17, GLOVE], [25, -18, 17, 17, GLOVE],
      [-9, -72, 18, 16, SKIN], [-9, -75, 18, 6, HAIR],
    ],
  };

  /** Which picture, and how far from the middle the keeper stands so that the gloves are in the zone. */
  function keeperPose(g) {
    const k = sim.keeper;
    const side = k.col - 1;
    const zone = g.w / 3;
    if (k.airborne) return { id: 'keeper_up', h: L.keeperH * 1.28, offset: zone * 0.72, rot: side * 0.3, flip: false };
    if (k.squat) return { id: 'keeper_low', h: L.keeperH * 0.7, offset: zone * 0.8, rot: 0, flip: false };
    if (side !== 0) {
      const reach = gloveReach('keeper_side', 'keeper_idle', L.keeperH) || L.keeperH * 0.8;
      return { id: 'keeper_side', h: L.keeperH * 0.98, offset: Math.max(zone * 0.3, zone - reach), rot: 0, flip: side > 0 };
    }
    return { id: 'keeper_idle', h: L.keeperH, offset: 0, rot: 0, flip: false };
  }

  function drawKeeper(g, dt) {
    const k = sim.keeper;
    const pose = keeperPose(g);
    const target = L.W / 2 + (k.col - 1) * pose.offset;
    kx += (target - kx) * (1 - Math.exp(-dt / 0.03));              // as good as instant, without a hard cut
    if (Math.abs(target - kx) < 1) kx = target;
    const feet = g.line + 14 - k.y * L.jumpPx;
    ctx.fillStyle = 'rgba(0,0,0,.35)';                             // shadow on the line
    ctx.beginPath();
    ctx.ellipse(kx, g.line + 18, 84 - k.y * 26, 15 - k.y * 5, 0, 0, Math.PI * 2);
    ctx.fill();
    if (sprite(pose.id, kx, feet, pose.h, { rot: pose.rot, flip: pose.flip, like: 'keeper_idle', likeH: L.keeperH })) return;
    ctx.save();
    ctx.translate(kx, feet);
    ctx.rotate(pose.rot + (pose.id === 'keeper_side' ? (pose.flip ? 0.3 : -0.3) : 0));
    if (pose.flip) ctx.scale(-1, 1);
    blocks(KEEPER_SHAPES[pose.id], L.keeperH / 100);
    ctx.restore();
  }

  // ---------------------------------------------------------------- striker
  const KIT = '#2f6fe0';
  const KIT_D = '#1f4da8';
  const STRIKER_READY = [
    [-15, -5, 13, 5, BOOT], [2, -5, 13, 5, BOOT], [-13, -22, 9, 17, KIT_D], [4, -22, 9, 17, KIT_D],
    [-13, -40, 9, 18, SKIN], [4, -40, 9, 18, SKIN], [-15, -55, 30, 17, '#f4f4f4'],
    [-17, -86, 34, 33, KIT], [-26, -84, 9, 26, KIT], [17, -84, 9, 26, KIT], [-26, -58, 9, 7, SKIN], [17, -58, 9, 7, SKIN],
    [-4, -90, 8, 5, SKIN], [-9, -104, 18, 15, HAIR],
  ];
  const STRIKER_KICK = [
    [-15, -5, 13, 5, BOOT], [-13, -22, 9, 17, KIT_D], [-13, -40, 9, 18, SKIN],
    [4, -44, 22, 9, SKIN], [24, -45, 15, 10, KIT_D], [37, -49, 8, 15, BOOT],
    [-15, -55, 30, 17, '#f4f4f4'], [-17, -86, 34, 33, KIT],
    [-38, -86, 22, 8, KIT], [17, -80, 20, 8, KIT], [-44, -87, 7, 9, SKIN], [36, -81, 7, 9, SKIN],
    [-4, -90, 8, 5, SKIN], [-9, -104, 18, 15, HAIR],
  ];
  // He is big and close: his feet are below the bottom edge and his head stays just under the goal line.
  const REST = { x: 770, y: 1196, h: 450 };
  const BACK = { x: 680, y: 1300, h: 500 };
  const KICK = { x: 832, y: 1156, h: 430 };

  function strikerPose() {
    const p = { x: REST.x, y: REST.y, h: REST.h, lean: 0, id: 'striker_ready' };
    if (!inPlay()) return p;
    const mix = (a, b, t) => { p.x = lerp(a.x, b.x, t); p.y = lerp(a.y, b.y, t); p.h = lerp(a.h, b.h, t); };
    if (sim.phase === PHASES.RUNUP) {
      const t = sim.phaseTime;
      const back = RULES.walkBackS;
      const hold = 0.15;
      if (t < back) { mix(REST, BACK, smooth(t / back)); p.y += Math.sin(t * 22) * 5; }
      else if (t < back + hold) { mix(REST, BACK, 1); }
      else {
        const q = clamp((t - back - hold) / (RULES.runupS - back - hold), 0, 1);
        mix(BACK, KICK, q * q);
        p.y -= Math.abs(Math.sin(q * Math.PI * 3)) * 16;
      }
      // the feint: his body leans one way through the run-up (right about two times in three)
      if (sim.shot) p.lean = sim.shot.lean * smooth((t - 0.3) / 0.35);
    } else if (sim.phase === PHASES.FLIGHT || sim.phase === PHASES.RESULT) {
      p.x = KICK.x; p.y = KICK.y; p.h = KICK.h;
      p.id = sim.phase === PHASES.FLIGHT && sim.flightT < 0.5 ? 'striker_kick' : 'striker_ready';
    }
    return p;
  }

  function drawStriker() {
    const p = strikerPose();
    const rot = p.lean * 0.27;                                   // about his feet, which are below the screen
    const x = p.x - p.lean * 20;
    if (sprite(p.id, x, p.y, p.h, { rot, like: 'striker_ready', likeH: p.h })) return;
    ctx.save();
    ctx.translate(x, p.y);
    ctx.rotate(rot);
    const u = p.h / 104;
    blocks(p.id === 'striker_kick' ? STRIKER_KICK : STRIKER_READY, u);
    text('9', 0, -68 * u, 22 * u, YELLOW, { lw: 0 });
    ctx.restore();
  }

  // ---------------------------------------------------------------- ball
  function ballState(g) {
    const b = { x: g.spotX, y: g.spotY - L.ballR, r: L.ballR, gx: g.spotX, gy: g.spotY + 4, shadow: 1, behind: false };
    const shot = sim.shot;
    if (!inPlay() || !shot || sim.phase === PHASES.INTRO || sim.phase === PHASES.RUNUP) return b;
    const z = zoneCentre(g, shot.col, shot.row);
    if (sim.phase === PHASES.FLIGHT) {
      const u = clamp(sim.flightT / shot.window, 0, 1);
      const e = 1 - Math.pow(1 - u, 1.35);                       // quick off the boot, slower as it gets far
      const lift = (shot.row === 1 ? 70 : shot.row === 0 ? 34 : 44) * Math.sin(Math.PI * u);
      b.x = lerp(g.spotX, z.x, e);
      b.y = lerp(g.spotY - L.ballR, z.y, e) - lift;
      b.r = lerp(L.ballR, L.ballFarR, e);
      b.gx = b.x;
      b.gy = lerp(g.spotY + 4, g.line + 8, e);
      b.shadow = lerp(1, 0.55, e);
      if (sim.flightT > shot.window) {                           // over the line, a late answer still open
        const extra = sim.flightT - shot.window;
        b.r -= extra * 10;
        b.y -= extra * 24;
      }
      return b;
    }
    const t = sim.phaseTime;
    if (sim.result && sim.result.kind === 'save') {              // in the gloves, then held at the chest
      const hold = smooth((t - 0.1) / 0.2);
      const chestY = g.line + 14 - sim.keeper.y * L.jumpPx - L.keeperH * (sim.keeper.squat ? 0.3 : 0.62);
      b.x = lerp(z.x, kx, hold);
      b.y = lerp(z.y, chestY, hold);
      b.r = L.ballFarR + 3;
      b.gx = b.x; b.gy = g.line + 8; b.shadow = 0.5;
      return b;
    }
    // a goal: into the net, then it drops
    const inX = z.x + (z.x - L.W / 2) * 0.07;
    const inY = z.y - 12;
    const floor = g.line - 18;
    const fall = Math.max(0, t - 0.1);
    let y = inY + 1100 * fall * fall;
    if (y > floor) { const over = fall - Math.sqrt(Math.max(0, floor - inY) / 1100); y = floor - Math.abs(Math.sin(over * 9)) * 26 * Math.exp(-over * 4); }
    b.x = lerp(z.x, inX, clamp(t / 0.1, 0, 1));
    b.y = Math.min(floor, t < 0.1 ? lerp(z.y, inY, t / 0.1) : y);
    b.r = L.ballFarR - 3;
    b.gx = b.x; b.gy = g.line - 2; b.shadow = 0.4;
    b.behind = true;
    return b;
  }

  function drawBall(b) {
    ctx.fillStyle = 'rgba(0,0,0,.4)';
    ctx.beginPath();
    ctx.ellipse(b.gx, b.gy, b.r * 1.15 * b.shadow + 6, b.r * 0.3 * b.shadow + 2, 0, 0, Math.PI * 2);
    ctx.fill();
    const img = assets.get('ball');
    if (img) {                                                   // centred on its drawn part, `r` in radius
      const c = assets.entry('ball').content;
      const box = frac4(c) ? c : [0, 0, 1, 1];
      const k = (b.r * 2) / ((box[3] - box[1]) * img.naturalHeight);
      ctx.drawImage(img, b.x - (box[0] + box[2]) / 2 * img.naturalWidth * k, b.y - (box[1] + box[3]) / 2 * img.naturalHeight * k,
        img.naturalWidth * k, img.naturalHeight * k);
      return;
    }
    ctx.save();
    ctx.translate(b.x, b.y);
    ctx.beginPath();
    ctx.arc(0, 0, b.r, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.lineWidth = Math.max(3, b.r * 0.16);
    ctx.strokeStyle = INK;
    ctx.stroke();
    ctx.rotate(spin);
    ctx.fillStyle = INK;
    const q = b.r * 0.3;
    ctx.fillRect(-q / 2, -q / 2, q, q);
    for (let i = 0; i < 5; i++) {
      const a = i * Math.PI * 2 / 5;
      ctx.fillRect(Math.cos(a) * b.r * 0.62 - q / 2, Math.sin(a) * b.r * 0.62 - q / 2, q, q);
    }
    ctx.restore();
  }

  // ---------------------------------------------------------------- heads-up display
  function drawHud() {
    // score, top left
    const s = text(String(sim.score), 44, 62, 84, CREAM, { align: 'left' });
    if (sim.streak >= 2) {
      font(s);
      const w = ctx.measureText(String(sim.score)).width;
      text(`x${sim.multiplier}`, 44 + w + 26, 66, 60, YELLOW, { align: 'left' });
    }
    // round and its five penalties, top centre
    text(`${up(labels.round)} ${sim.round}`, L.W / 2, 38, 44, CREAM);
    for (let i = 0; i < RULES.shotsPerRound; i++) {
      const x = L.W / 2 + (i - 2) * 46;
      const kind = sim.history[i];
      const current = i === sim.history.length && sim.phase !== PHASES.RESULT;
      ctx.beginPath();
      ctx.arc(x, 86, current ? 15 + Math.sin(vt * 8) * 2 : 14, 0, Math.PI * 2);
      ctx.fillStyle = kind === 'save' ? GREEN : kind === 'goal' ? RED : current ? '#ffffff' : 'rgba(255,255,255,.18)';
      ctx.fill();
      ctx.lineWidth = 5;
      ctx.strokeStyle = INK;
      ctx.stroke();
    }
    // goals let in, top right: three and it is over
    const total = RULES.goalsToLose;
    for (let i = 0; i < total; i++) {
      const x = L.W - 64 - (total - 1 - i) * 76;
      const gone = i < sim.goals;
      ctx.beginPath();
      ctx.arc(x, 62, 30, 0, Math.PI * 2);
      ctx.fillStyle = gone ? RED : 'rgba(10,14,34,.6)';
      ctx.fill();
      ctx.lineWidth = 6;
      ctx.strokeStyle = gone ? INK : 'rgba(255,255,255,.55)';
      ctx.stroke();
      if (gone) {
        ctx.lineWidth = 9;
        ctx.strokeStyle = '#ffffff';
        ctx.beginPath();
        ctx.moveTo(x - 13, 49); ctx.lineTo(x + 13, 75); ctx.moveTo(x + 13, 49); ctx.lineTo(x - 13, 75);
        ctx.stroke();
      }
    }
    text(up(labels.goals), L.W - 64 - total * 76 + 20, 62, 36, CREAM, { align: 'right' });
  }

  /** The instruction strip under the HUD: icons and words for what to do right now. parts: [icon, words][]. */
  function drawCue(parts, colour, progress) {
    const size = 76;
    const icon = 60;
    const gap = 22;
    font(size);
    let width = 0;
    const widths = parts.map(([, words]) => ctx.measureText(words).width);
    for (let i = 0; i < parts.length; i++) width += icon + gap + widths[i] + (i ? gap * 2 + ctx.measureText('+').width : 0);
    const k = Math.min(1, 1560 / width);
    const total = width * k;
    const x0 = L.W / 2 - total / 2;
    const y = 151;
    pill(x0 - 40, y - 47, total + 80, 94, 'rgba(8,12,30,.9)', colour, 8);
    if (progress > 0) {
      ctx.fillStyle = colour;
      ctx.fillRect(x0 - 12, y + 36, (total + 24) * clamp(progress, 0, 1), 7);
    }
    let x = x0;
    for (let i = 0; i < parts.length; i++) {
      if (i) {
        x += gap * k;
        text('+', x, y, size * k, CREAM, { align: 'left', lw: 0 });
        font(size * k);
        x += ctx.measureText('+').width + gap * k;
      }
      arrow(parts[i][0], x + icon * k / 2, y, icon * k * 0.9, colour);
      x += (icon + gap) * k;
      text(parts[i][1], x, y + 2, size * k, CREAM, { align: 'left', lw: 0 });
      x += widths[i] * k;
    }
  }

  function cueForShot(shot) {
    const parts = [];
    if (shot.col === 0) parts.push(['left', up(labels.left)]);
    if (shot.col === 2) parts.push(['right', up(labels.right)]);
    if (shot.row === 0) parts.push(['up', up(labels.jump)]);
    if (shot.row === 2) parts.push(['down', up(labels.squat)]);
    if (!parts.length) parts.push(['dot', up(labels.centre)]);
    return parts;
  }

  function drawPrompt(str, y, size = 84) {
    const beat = 0.5 + 0.5 * Math.sin(vt * 5);
    font(size);
    const w = Math.min(1600, ctx.measureText(str).width);
    pill(L.W / 2 - w / 2 - 56, y - size * 0.72, w + 112, size * 1.44, 'rgba(8,12,30,.9)', YELLOW, 8 + beat * 4);
    text(str, L.W / 2, y + 3, size, CREAM, { lw: 0, maxW: 1600 });
  }

  function drawWarmup() {
    const step = sim.readyStep;
    const cues = [
      [['dot', up(labels.centre)]], [['left', up(labels.left)]], [['right', up(labels.right)]],
      [['up', up(labels.jump)]], [['down', up(labels.squat)]], [['dot', up(labels.warmupDone)]],
    ];
    drawCue(cues[Math.min(step, 5)], step >= 5 ? GREEN : YELLOW, step === 0 ? sim.readyProgress : 0);
    for (let i = 0; i < 5; i++) {                                   // five steps, ticked as they are done
      const x = L.W / 2 + (i - 2) * 64;
      const done = i < step;
      const grow = done && i === step - 1 ? Math.max(0, 1 - tick / 0.25) * 8 : 0;
      ctx.beginPath();
      ctx.arc(x, 56, 22 + grow, 0, Math.PI * 2);
      ctx.fillStyle = done ? GREEN : i === step ? '#ffffff' : 'rgba(255,255,255,.18)';
      ctx.fill();
      ctx.lineWidth = 6;
      ctx.strokeStyle = INK;
      ctx.stroke();
      if (done) {
        ctx.lineWidth = 7;
        ctx.strokeStyle = INK;
        ctx.beginPath();
        ctx.moveTo(x - 10, 56); ctx.lineTo(x - 2, 65); ctx.lineTo(x + 11, 47);
        ctx.stroke();
      }
    }
    text(up(labels.skip || labels.start), L.W / 2, 227, 38, 'rgba(255,248,225,.85)', { lw: 8 });
  }

  function dim(alpha) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = `rgba(4,7,22,${alpha})`;
    ctx.fillRect(0, 0, cw, ch);
    logical();
  }

  function drawIntro() {
    const intro = sim.intro;
    if (!intro) return;
    const a = smooth(sim.phaseTime / 0.15);
    ctx.save();
    ctx.globalAlpha = a;
    ctx.fillStyle = 'rgba(4,7,22,.72)';
    ctx.fillRect(-4000, 330, 9920, intro.kind === 'round' ? 330 : 220);
    if (intro.kind === 'resume') {
      text(up(labels.ready), L.W / 2, 440, 150, CREAM, { maxW: 1700 });
    } else {
      text(`${up(labels.round)} ${intro.round}`, L.W / 2, 440, 170, CREAM, { maxW: 1700 });
      const sub = intro.adds === 'steps' ? `${up(labels.left)}   /   ${up(labels.right)}`
        : intro.adds === 'jump' ? `${up(labels.high)}: ${up(labels.jump)}`
          : intro.adds === 'squat' ? `${up(labels.low)}: ${up(labels.squat)}`
            : intro.adds === 'feint' ? up(labels.feint) : up(labels.faster);
      text(sub, L.W / 2, 580, 76, YELLOW, { maxW: 1700 });
    }
    ctx.restore();
  }

  function drawResult() {
    const r = sim.result;
    if (!r) return;
    const grow = 1 + Math.max(0, 1 - pop / 0.16) * 0.45;
    const saved = r.kind === 'save';
    ctx.save();
    ctx.translate(L.W / 2, 400);
    ctx.scale(grow, grow);
    text(up(saved ? labels.saved : labels.goal), 0, 0, saved ? 250 : 270, saved ? YELLOW : RED, { stroke: saved ? INK : '#ffffff', lw: 26, maxW: 1500 });
    if (!saved) text(up(labels.goal), 0, 0, 270, RED, { lw: 10, maxW: 1500 });
    ctx.restore();
    if (saved && pop > 0.12) {
      const bonus = (r.corner ? `${up(labels.corner)}  ` : '') + `+${r.points}` + (r.multiplier > 1 ? `   x${r.multiplier}` : '');
      text(bonus, L.W / 2, 560, 96, CREAM, { maxW: 1500 });
    }
  }

  function drawBits(dt) {
    for (let i = bits.length - 1; i >= 0; i--) {
      const p = bits[i];
      p.life -= dt;
      if (p.life <= 0) { bits.splice(i, 1); continue; }
      p.vy += 900 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      ctx.fillStyle = p.color;
      ctx.globalAlpha = Math.min(1, p.life * 2.5);
      ctx.fillRect(p.x, p.y, p.size, p.size);
    }
    ctx.globalAlpha = 1;
  }

  // ---------------------------------------------------------------- whole frames
  function drawPitch(dt, quiet) {
    const placeholder = drawBackground();
    const g = goalRect();
    const sx = shake > 0 ? (hash(draws) - 0.5) * 22 * shake : 0;
    const sy = shake > 0 ? (hash(draws + 99) - 0.5) * 16 * shake : 0;
    logical(sx, sy);
    if (placeholder && sim.result && sim.result.kind === 'save' && sim.phase === PHASES.RESULT) drawFlashes(0.5 * (1 - sim.phaseTime / RULES.resultS));
    drawGoal(g);
    if (!quiet) { drawCovered(g); drawMarker(g); }
    const ball = ballState(g);
    if (ball.behind) drawBall(ball);
    drawKeeper(g, dt);
    drawStriker();
    if (!ball.behind) drawBall(ball);
    drawBits(dt);
    logical();
    return g;
  }

  function drawTitle(dt) {
    const img = assets.get('title');
    if (img) full(img);
    else {
      drawPitch(dt, true);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      const shade = ctx.createLinearGradient(0, 0, 0, ch);
      shade.addColorStop(0, 'rgba(4,7,22,.92)');
      shade.addColorStop(0.42, 'rgba(4,7,22,.35)');
      shade.addColorStop(1, 'rgba(4,7,22,.55)');
      ctx.fillStyle = shade;
      ctx.fillRect(0, 0, cw, ch);
    }
    logical();
    text(up(labels.title), L.W / 2, 200, 190, YELLOW, { maxW: 1760, lw: 30 });
    if (sim.best > 0) text(`${up(labels.best)} ${sim.best}`, L.W / 2, 345, 60, CREAM);
    drawPrompt(up(labels.start), 940, 92);
  }

  function drawGameOver() {
    dim(0.78);
    text(up(labels.gameOver), L.W / 2, 170, 110, RED, { stroke: '#ffffff', lw: 16, maxW: 1700 });
    text(String(sim.score), L.W / 2, 400, 280, CREAM, { lw: 30 });
    text(`${sim.saves} ${up(labels.saves)}   ·   ${up(labels.round)} ${sim.round}`, L.W / 2, 590, 64, CREAM, { maxW: 1700 });
    if (sim.isBest) text(up(labels.newBest), L.W / 2, 700, 84 + Math.sin(vt * 8) * 6, GREEN);
    else text(`${up(labels.best)} ${sim.best}`, L.W / 2, 700, 68, YELLOW);
    if (sim.lock <= 0) drawPrompt(up(labels.start), 900, 92);
  }

  function drawPaused() {
    dim(0.74);
    const byPlayer = sim.pausedBy === 'player';
    const main = up(byPlayer ? labels.pausedByPlayer : labels.paused).trim();
    if (main) text(main, L.W / 2, 460, 190, CREAM, { maxW: 1700, lw: 28 });
    if (byPlayer) drawPrompt(up(labels.resume), 700, 84);
  }

  function draw(dt) {
    const step = clamp(dt || 0, 0, 0.1);
    vt += step;
    draws += 1;
    spin += step * (sim.phase === PHASES.FLIGHT && sim.state === STATES.PLAYING ? 14 : 0);
    pop += step;
    tick += step;
    if (shake > 0) shake = Math.max(0, shake - step * 3.5);
    if (bulge) { bulge.t += step; if (bulge.t > 2) bulge = null; }
    if (flash) { flash.t += step; if (flash.t > 0.35) flash = null; }
    if (sim.shot && sim.shot.id !== lastShotId) { lastShotId = sim.shot.id; bulge = null; }

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#05081c';
    ctx.fillRect(0, 0, cw, ch);

    const state = sim.state;
    if (state === STATES.TITLE) {
      drawTitle(step);
    } else {
      drawPitch(step, state === STATES.GAMEOVER);
      if (state === STATES.READY) drawWarmup();
      else if (state === STATES.GAMEOVER) drawGameOver();
      else {
        if (sim.phase) drawHud();
        if (sim.phase === PHASES.INTRO) drawIntro();
        else if (sim.phase === PHASES.FLIGHT && sim.shot) {
          const covered = sim.keeper.col === sim.shot.col && sim.keeper.row === sim.shot.row;
          drawCue(cueForShot(sim.shot), covered ? GREEN : YELLOW, 0);
        } else if (sim.phase === PHASES.RESULT) drawResult();
        if (state === STATES.PAUSED) drawPaused();                    // also when held on the title or warm-up
      }
    }
    if (flash) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = (1 - flash.t / 0.35) * flash.a;
      ctx.fillStyle = flash.color;
      ctx.fillRect(0, 0, cw, ch);
      ctx.globalAlpha = 1;
    }
    syncHud();
  }

  function syncHud() {
    let s = `${labels.title}: ${sim.state}`;
    if (sim.state !== STATES.TITLE) s += `. Score ${sim.score}. Goals ${sim.goals} of ${RULES.goalsToLose}.`;
    if (sim.state === STATES.PLAYING && sim.phase === PHASES.RESULT && sim.result) s += ` ${sim.result.kind === 'save' ? labels.saved : labels.goal}`;
    if (s !== hudText) { hudText = s; hud.textContent = s; }
  }

  /** Effects named by the simulation. */
  function fx(name, data) {
    if (name === 'save') {
      const g = goalRect();
      const c = zoneCentre(g, data.col, data.row);
      const colours = [YELLOW, CYAN, GREEN, '#ffffff', '#ff8a1f'];
      for (let i = 0; i < 46; i++) {
        const a = hash(i * 7 + draws) * Math.PI * 2;
        const v = 260 + hash(i * 13 + draws) * 560;
        bits.push({ x: c.x, y: c.y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 260, life: 0.6 + hash(i + draws) * 0.6, size: 10 + Math.floor(hash(i * 3) * 3) * 4, color: colours[i % colours.length] });
      }
      pop = 0;
      flash = { color: '#ffffff', t: 0, a: 0.35 };
    } else if (name === 'goal') {
      const g = goalRect();
      const c = zoneCentre(g, data.col, data.row);
      bulge = { x: c.x, y: c.y, t: 0 };
      shake = 1;
      pop = 0;
      flash = { color: '#ff2b2b', t: 0, a: 0.3 };
    } else if (name === 'prompt_ok' || name === 'warmup_done') {
      tick = 0;
    }
  }

  function dispose() {
    canvas.remove();
    hud.remove();
    bits.length = 0;
    bgCache = null;
  }

  return {
    canvas, hud, labels, resize, draw, fx, dispose,
    info: () => ({ width: cw, height: ch, scale, draws }),
  };
}
