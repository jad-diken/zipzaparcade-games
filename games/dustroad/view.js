// Dust Road: the picture, seen from the side. One 2D canvas laid out from the container's own width and height (no fixed
// 16:9 box, so a phone on its side is filled edge to edge). Every image is optional: a missing id is drawn
// as a flat placeholder. The view reads the simulation and never writes to it.
// All wording that depends on the input comes from `labels`; nothing here knows how the game is played.
import { RULES, STATES, PHASES } from './sim.js';

export const DEFAULT_LABELS = Object.freeze({
  title: 'Dust Road', start: 'START', resume: 'START', paused: 'PAUSED', pausedByPlayer: 'PAUSED',
  left: 'LEFT', right: 'RIGHT', centre: 'MIDDLE', punch: 'PUNCH', ready: 'GET READY', stay: 'STAY THERE!', safe: 'SAFE',
  stage: 'STAGE 1', stageName: 'THE DUST ROAD', boss: 'THE SCRAP KING', hitHim: 'HIT HIM NOW!',
  howUp: 'UP A LANE', howDown: 'DOWN A LANE', howPunch: 'A BANDIT IN YOUR LANE',
  clear: 'STAGE CLEAR!', lost: 'KNOCKED OUT', best: 'BEST', newBest: 'NEW BEST!', score: 'SCORE', again: '',
});

const FONT = '"Arial Black", "Arial Rounded MT Bold", Impact, "Helvetica Neue", system-ui, sans-serif';
const INK = '#12141c', CREAM = '#fff8e1', YELLOW = '#ffd23f', RED = '#ff4d6d', BLUE = '#3da5ff', GREEN = '#4cf08a';
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;

export function createView({ container, sim, assets, labels: custom }) {
  const labels = { ...DEFAULT_LABELS };
  if (custom) for (const key of Object.keys(custom)) if (typeof custom[key] === 'string' && custom[key]) labels[key] = custom[key];
  const up = (s) => String(s).toUpperCase();

  const canvas = document.createElement('canvas');
  canvas.className = 'dr-canvas';
  canvas.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;display:block;image-rendering:pixelated;background:#1a1226';
  container.appendChild(canvas);
  const hud = document.createElement('div');           // the same facts as text, for assistive tech
  hud.className = 'dr-hud';
  hud.setAttribute('role', 'status');
  hud.setAttribute('aria-live', 'polite');
  hud.style.cssText = 'position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;pointer-events:none';
  container.appendChild(hud);
  const ctx = canvas.getContext('2d');

  let W = 1, H = 1, time = 0, shake = 0, flash = 0, heroY = null, heroK = 1, scroll = 0, hudText = '';
  const floats = [];                                   // rising words: {text, x, y, t, color, size}

  function resize(w, h) {
    const ratio = Math.min(2, globalThis.devicePixelRatio || 1);
    W = Math.max(1, Math.round(w * ratio));
    H = Math.max(1, Math.round(h * ratio));
    canvas.width = W; canvas.height = H;
  }

  // ---------------------------------------------------------------- geometry
  // Seen from the side. The road is the bottom 38 percent of the picture and has three lanes, far to near.
  // The hero stands on the left; everything else comes at him from the right along its lane.
  const LANE_FEET = [0.71, 0.85, 0.985], LANE_EDGE = [0.62, 0.775, 0.915, 1], LANE_SCALE = [0.88, 1, 1.12];
  const laneY = (col) => H * LANE_FEET[col];
  const heroX = () => Math.max(W * 0.2, H * 0.22);
  const reach = (col) => H * 0.25 * LANE_SCALE[col];                    // how far in front of the hero a bandit stops
  const thingX = (th, stop) => lerp(W + H * 0.25, heroX() + stop, clamp(th.z, 0, 1));

  // ---------------------------------------------------------------- drawing helpers
  function text(str, x, y, size, fill = CREAM, align = 'center', stroke = INK) {
    ctx.font = `${Math.round(size)}px ${FONT}`;
    ctx.textAlign = align; ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    if (stroke) { ctx.lineWidth = Math.max(3, size * 0.18); ctx.strokeStyle = stroke; ctx.strokeText(str, x, y); }
    ctx.fillStyle = fill; ctx.fillText(str, x, y);
  }
  /** Text that never runs off the screen: shrunk to fit `maxW`. */
  function fitText(str, x, y, size, maxW, fill, align) {
    ctx.font = `${Math.round(size)}px ${FONT}`;
    const w = ctx.measureText(str).width;
    text(str, x, y, w > maxW ? size * maxW / w : size, fill, align);
  }
  function pill(x, y, w, h, fill, edge = INK) {
    const r = h / 2;
    ctx.beginPath(); ctx.roundRect(x - w / 2, y - h / 2, w, h, r);
    ctx.fillStyle = fill; ctx.fill();
    ctx.lineWidth = Math.max(3, h * 0.08); ctx.strokeStyle = edge; ctx.stroke();
  }
  /** A sprite standing on (x, feetY), `height` tall, optionally mirrored. Falls back to a block. */
  function sprite(id, x, feetY, height, { flip = false, alpha = 1, tilt = 0, white = 0 } = {}) {
    const img = assets.get(id);
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(Math.round(x), Math.round(feetY));
    if (tilt) ctx.rotate(tilt);
    if (flip) ctx.scale(-1, 1);
    if (img) {
      const w = height * img.naturalWidth / img.naturalHeight;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, -w / 2, -height, w, height);
      if (white > 0) { ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = alpha * white; ctx.drawImage(img, -w / 2, -height, w, height); }
    } else {
      const w = height * 0.5;
      ctx.fillStyle = (assets.entry(id).fallback) || '#8a8a8a';
      ctx.fillStyle = id.startsWith('hero') ? '#2f6fe0' : id.startsWith('boss') ? '#a03a3a' : '#5a8a3a';
      ctx.strokeStyle = INK; ctx.lineWidth = Math.max(2, height * 0.02);
      ctx.beginPath(); ctx.roundRect(-w / 2, -height * 0.78, w, height * 0.78, w * 0.2); ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.arc(0, -height * 0.88, height * 0.12, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    ctx.restore();
  }
  function shadow(x, y, w, alpha = 0.35) {
    ctx.fillStyle = `rgba(10,8,20,${alpha})`;
    ctx.beginPath(); ctx.ellipse(x, y, w, w * 0.22, 0, 0, Math.PI * 2); ctx.fill();
  }
  /** One lane of the road as a band across the whole width. */
  function laneShape(col, fill) {
    ctx.fillStyle = fill;
    ctx.fillRect(0, H * LANE_EDGE[col], W, H * (LANE_EDGE[col + 1] - LANE_EDGE[col]));
  }

  function drawBackground() {
    const img = assets.get('background');
    if (img) {
      // full height, repeated sideways; every second copy is mirrored so the joins never show
      const scale = H / img.naturalHeight, w = Math.ceil(img.naturalWidth * scale);
      const first = Math.floor(scroll / w);
      ctx.imageSmoothingEnabled = false;
      for (let i = first; (i * w - scroll) < W; i++) {
        const x = Math.round(i * w - scroll);
        ctx.save();
        if (i % 2) { ctx.translate(x + w, 0); ctx.scale(-1, 1); } else ctx.translate(x, 0);
        ctx.drawImage(img, 0, 0, w + 1, H);
        ctx.restore();
      }
    } else {
      const sky = ctx.createLinearGradient(0, 0, 0, H * 0.62);
      sky.addColorStop(0, '#5a3a6a'); sky.addColorStop(1, '#ff9a5a');
      ctx.fillStyle = sky; ctx.fillRect(0, 0, W, H * 0.62);
      ctx.fillStyle = '#5a5a60'; ctx.fillRect(0, H * 0.62, W, H * 0.38);
      ctx.fillStyle = '#d8d0b0';
      for (const edge of [0.775, 0.915]) for (let x = -(scroll % (H * 0.3)); x < W; x += H * 0.3) ctx.fillRect(x, H * edge - 2, H * 0.16, 4);
    }
  }

  // ---------------------------------------------------------------- the trail
  function drawThing(th) {
    const k = LANE_SCALE[th.col], y = laneY(th.col);
    if (th.kind === 'rock') {                                         // a rolling tyre
      if (th.state !== 'coming') return;
      const r = H * 0.075 * k, x = thingX(th, 0);
      shadow(x, y, r * 1.1);
      ctx.save(); ctx.translate(x, y - r); ctx.rotate(-th.t * 9);
      ctx.fillStyle = '#1c1a22'; ctx.strokeStyle = INK; ctx.lineWidth = Math.max(2, r * 0.1);
      ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#8a8f9c'; ctx.beginPath(); ctx.arc(0, 0, r * 0.48, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#1c1a22';
      for (let i = 0; i < 5; i++) { const a = (i / 5) * Math.PI * 2; ctx.beginPath(); ctx.arc(Math.cos(a) * r * 0.26, Math.sin(a) * r * 0.26, r * 0.09, 0, Math.PI * 2); ctx.fill(); }
      ctx.strokeStyle = '#3a3844';
      for (let i = 0; i < 10; i++) { const a = (i / 10) * Math.PI * 2; ctx.beginPath(); ctx.moveTo(Math.cos(a) * r * 0.78, Math.sin(a) * r * 0.78); ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r); ctx.stroke(); }
      ctx.restore();
      return;
    }
    // a bandit
    const h = H * 0.33 * k, x = thingX(th, reach(th.col));
    if (th.state === 'out') {
      const q = clamp(th.t / 0.7, 0, 1);
      sprite('bandit_out', x + W * 0.3 * q, y - H * 0.22 * Math.sin(q * Math.PI), h, { tilt: q * 1.2, alpha: 1 - q * q });
      return;
    }
    if (th.state === 'passed' || th.state === 'struck') {
      const q = clamp(th.t / 0.7, 0, 1);
      sprite('bandit_attack', x - (heroX() + H * 0.4) * q, y, h, { alpha: 1 - q });
      return;
    }
    shadow(x, y, h * 0.34);
    const ready = th.state === 'reach';
    const bob = ready ? 0 : Math.abs(Math.sin(th.t * 9)) * h * 0.04;
    const wind = ready ? clamp(th.t / th.reach, 0, 1) : 0;
    sprite(ready ? 'bandit_attack' : 'bandit_ready', x + wind * h * 0.08, y - bob, h, { white: ready && wind > 0.6 ? 0.25 * Math.sin(time * 30) ** 2 : 0 });
    if (th.z >= RULES.punchFromZ) {
      const mine = th.col === sim.hero.col;
      const yy = y - h * 1.12;
      pill(x, yy, H * (mine ? 0.3 : 0.08), H * 0.075, mine ? YELLOW : RED);
      fitText(mine ? up(labels.punch) : '!', x, yy + H * 0.004, H * 0.045, H * 0.27, INK, 'center');
    }
  }

  // ---------------------------------------------------------------- the boss
  const bossX = () => Math.min(W * 0.72, W - H * 0.3);
  function drawBoss() {
    const boss = sim.boss;
    if (!boss) return;
    const tall = H * 0.66;
    let id = 'boss_ready', x = bossX(), y = laneY(1) + H * 0.02, tilt = 0, alpha = 1;
    if (boss.mode === 'enter') { const q = clamp(sim.phaseTime / (RULES.bossIntroS * 0.7), 0, 1); x = lerp(W + tall * 0.4, x, q); y -= Math.abs(Math.sin(sim.phaseTime * 6)) * H * 0.012 * (q < 1); }
    else if (boss.mode === 'tele') {
      const q = clamp(boss.t / boss.tele, 0, 1.2);
      id = boss.attack === 'high' || boss.attack === 'low' ? 'boss_swing' : 'boss_slam';
      if (q >= 1) { x -= W * 0.07; y += H * 0.015; } else x += Math.sin(time * 40) * W * 0.003 * q + W * 0.02 * q;
    } else if (boss.mode === 'dazed') { id = 'boss_dazed'; x += Math.sin(time * 6) * W * 0.005; }
    else if (boss.mode === 'laugh') y -= Math.abs(Math.sin(boss.t * 14)) * H * 0.015;
    else if (boss.mode === 'down') { id = 'boss_dazed'; const q = clamp(boss.t / 1.2, 0, 1); tilt = q * 1.4; x += W * 0.04 * q; alpha = 1 - clamp((boss.t - 2.2) / 0.8, 0, 1); }
    else y += Math.sin(time * 2.4) * H * 0.005;
    shadow(x, laneY(1) + H * 0.02, tall * 0.3, 0.4 * alpha);
    sprite(id, x, y, tall, { tilt, alpha, white: boss.flash > 0 ? 0.8 : 0 });
  }

  /** Where the boss's blow will land: those lanes turn red, the others green. Drawn on the road, under everyone. */
  function drawDanger() {
    const boss = sim.boss;
    if (sim.phase !== PHASES.BOSS || !boss || boss.mode !== 'tele') return;
    const q = clamp(boss.t / boss.tele, 0, 1);
    const blink = 0.32 + 0.3 * Math.abs(Math.sin(time * (6 + 14 * q)));
    for (let col = 0; col < 3; col++) laneShape(col, boss.danger.includes(col) ? `rgba(255,60,80,${blink})` : `rgba(76,240,138,${0.3 + 0.12 * Math.sin(time * 8)})`);
  }
  /** The same warning in words, on top of everyone, and the fuse that shows how long is left. */
  function drawDangerWords() {
    const boss = sim.boss;
    if (sim.phase !== PHASES.BOSS || !boss || boss.mode !== 'tele') return;
    const q = clamp(boss.t / boss.tele, 0, 1);
    const safe = [0, 1, 2].filter((col) => !boss.danger.includes(col));
    const here = safe.includes(sim.hero.col);
    const word = here ? up(labels.stay) : safe.length > 1 ? `▲ ${up(labels.left)}   ${up(labels.right)} ▼`
      : safe[0] === 0 ? `▲ ${up(labels.left)}` : safe[0] === 2 ? `${up(labels.right)} ▼` : up(labels.centre);
    fitText(word, W / 2, H * 0.34, H * 0.1 * (1 + (here ? 0 : 0.08 * Math.sin(time * 12))), W * 0.9, here ? GREEN : YELLOW, 'center');
    for (const col of safe) fitText(up(labels.safe), heroX() + H * 0.34, H * (LANE_EDGE[col] + LANE_EDGE[col + 1]) / 2, H * 0.05, W * 0.3, GREEN, 'center');
    const bw = W * 0.3;
    ctx.fillStyle = INK; ctx.fillRect(W / 2 - bw / 2 - 3, H * 0.17 - 3, bw + 6, H * 0.02 + 6);
    ctx.fillStyle = q > 0.7 ? RED : YELLOW; ctx.fillRect(W / 2 - bw / 2, H * 0.17, bw * (1 - q), H * 0.02);
  }

  // ---------------------------------------------------------------- the hero
  function drawHero(dt) {
    const hero = sim.hero;
    heroY = heroY === null ? LANE_FEET[hero.col] : lerp(heroY, LANE_FEET[hero.col], 1 - Math.exp(-dt * 16));
    heroK = lerp(heroK, LANE_SCALE[hero.col], 1 - Math.exp(-dt * 16));
    const tall = H * 0.44 * heroK, x = heroX(), y = H * heroY;
    shadow(x, y, tall * 0.2, 0.45);
    const hurting = hero.hurt > RULES.hurtS - 0.45;
    const walking = sim.state === STATES.PLAYING && sim.grace <= 0 && sim.phase === PHASES.TRAIL;
    const id = hurting ? 'hero_hurt' : hero.punch > 0 ? 'hero_punch' : walking && Math.floor(time * 5) % 2 ? 'hero_walk' : 'hero_ready';
    const blink = hero.hurt > 0 && !hurting && Math.floor(time * 14) % 2 ? 0.45 : 1;
    const lunge = hero.punch > 0 ? H * 0.04 * Math.sin(Math.PI * (1 - hero.punch / RULES.punchS)) : 0;
    sprite(id, x + lunge - (hurting ? H * 0.03 : 0), y, tall, { alpha: blink });
  }

  // ---------------------------------------------------------------- HUD
  function heart(x, y, r, full) {
    ctx.beginPath();
    ctx.moveTo(x, y + r * 0.9);
    ctx.bezierCurveTo(x - r * 1.5, y - r * 0.2, x - r * 0.7, y - r * 1.2, x, y - r * 0.35);
    ctx.bezierCurveTo(x + r * 0.7, y - r * 1.2, x + r * 1.5, y - r * 0.2, x, y + r * 0.9);
    ctx.fillStyle = full ? RED : 'rgba(18,20,28,0.55)'; ctx.fill();
    ctx.lineWidth = Math.max(2, r * 0.22); ctx.strokeStyle = INK; ctx.stroke();
  }
  function drawHud() {
    const pad = H * 0.035, r = H * 0.03;
    for (let i = 0; i < RULES.lives; i++) heart(pad + r * 1.2 + i * r * 2.7, pad + r, r, i < sim.lives);
    text(String(sim.score), W - pad, pad + r, H * 0.065, CREAM, 'right');
    if (sim.combo >= 3) text(`x${Math.min(RULES.maxCombo, 1 + Math.floor(sim.combo / 3))}`, W - pad, pad + r + H * 0.07, H * 0.05, YELLOW, 'right');
    const bw = Math.min(W * 0.36, H * 0.9), bh = H * 0.028, bx = W / 2 - bw / 2, by = pad + r - bh / 2;
    if (sim.phase === PHASES.TRAIL || sim.phase === PHASES.INTRO) {
      const k = clamp(sim.trail.t / sim.trail.length, 0, 1);
      ctx.fillStyle = INK; ctx.fillRect(bx - 4, by - 4, bw + 8, bh + 8);
      ctx.fillStyle = 'rgba(255,248,225,0.25)'; ctx.fillRect(bx, by, bw, bh);
      ctx.fillStyle = BLUE; ctx.fillRect(bx, by, bw * k, bh);
      ctx.fillStyle = RED; ctx.beginPath(); ctx.arc(bx + bw, by + bh / 2, bh * 0.95, 0, Math.PI * 2); ctx.fill();
      ctx.lineWidth = 3; ctx.strokeStyle = INK; ctx.stroke();
    } else if (sim.boss) {
      const k = clamp(sim.boss.hp / sim.boss.max, 0, 1);
      ctx.fillStyle = INK; ctx.fillRect(bx - 4, by - 4, bw + 8, bh + 8);
      ctx.fillStyle = 'rgba(255,248,225,0.25)'; ctx.fillRect(bx, by, bw, bh);
      ctx.fillStyle = sim.boss.flash > 0 ? CREAM : RED; ctx.fillRect(bx, by, bw * k, bh);
      fitText(up(labels.boss), W / 2, by + bh + H * 0.035, H * 0.036, bw, CREAM, 'center');
    }
  }

  function banner(top, bottom, color = YELLOW) {
    ctx.fillStyle = 'rgba(18,20,28,0.72)'; ctx.fillRect(0, H * 0.3, W, H * 0.3);
    ctx.fillStyle = color; ctx.fillRect(0, H * 0.3, W, H * 0.012); ctx.fillRect(0, H * 0.588, W, H * 0.012);
    fitText(top, W / 2, H * 0.4, H * 0.07, W * 0.9, CREAM, 'center');
    fitText(bottom, W / 2, H * 0.5, H * 0.12, W * 0.92, color, 'center');
  }
  function overlay(alpha) { ctx.fillStyle = `rgba(18,20,28,${alpha})`; ctx.fillRect(0, 0, W, H); }

  function howRow(y, key, what, color) {
    const kw = Math.min(W * 0.36, H * 0.62);
    pill(W / 2 - kw * 0.52, y, kw, H * 0.08, color);
    fitText(key, W / 2 - kw * 0.52, y + H * 0.004, H * 0.042, kw * 0.88, INK, 'center');
    ctx.font = `${Math.round(H * 0.04)}px ${FONT}`;
    fitText(what, W / 2 + H * 0.03, y, H * 0.04, W / 2 - H * 0.06, CREAM, 'left');
  }

  function drawTitle() {
    overlay(0.55);
    fitText(up(labels.title), W / 2, H * 0.2, H * 0.2, W * 0.9, YELLOW, 'center');
    fitText(`${up(labels.stage)} · ${up(labels.stageName)}`, W / 2, H * 0.35, H * 0.055, W * 0.9, CREAM, 'center');
    howRow(H * 0.48, `▲ ${up(labels.left)}`, up(labels.howUp), BLUE);
    howRow(H * 0.58, `${up(labels.right)} ▼`, up(labels.howDown), BLUE);
    howRow(H * 0.68, up(labels.punch), up(labels.howPunch), RED);
    const pulse = 1 + 0.05 * Math.sin(time * 5);
    fitText(up(labels.start), W / 2, H * 0.86, H * 0.085 * pulse, W * 0.9, GREEN, 'center');
  }

  function drawGameover() {
    overlay(0.62);
    const won = sim.won;
    fitText(up(won ? labels.clear : labels.lost), W / 2, H * 0.24, H * 0.16, W * 0.92, won ? YELLOW : RED, 'center');
    fitText(`${up(labels.score)}  ${sim.score}`, W / 2, H * 0.45, H * 0.1, W * 0.9, CREAM, 'center');
    const isBest = sim.score >= sim.best && sim.score > 0;
    fitText(isBest ? up(labels.newBest) : `${up(labels.best)}  ${sim.best}`, W / 2, H * 0.58, H * 0.055, W * 0.9, isBest ? GREEN : CREAM, 'center');
    if (sim.lock <= 0) fitText(up(labels.again || labels.start), W / 2, H * 0.8, H * 0.075 * (1 + 0.05 * Math.sin(time * 5)), W * 0.9, GREEN, 'center');
  }

  // ---------------------------------------------------------------- one frame
  function draw(dt) {
    time += dt;
    if (shake > 0) shake = Math.max(0, shake - dt);
    if (flash > 0) flash = Math.max(0, flash - dt);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, W, H);
    if (sim.state === STATES.PLAYING && sim.grace <= 0 && (sim.phase === PHASES.TRAIL || sim.phase === PHASES.INTRO)) scroll += dt * H * 0.22;
    ctx.save();
    if (shake > 0) ctx.translate((Math.random() - 0.5) * shake * H * 0.08, (Math.random() - 0.5) * shake * H * 0.08);
    drawBackground();
    const state = sim.state, phase = sim.phase;
    const inPlay = state === STATES.PLAYING || state === STATES.PAUSED || state === STATES.GAMEOVER;
    if (inPlay && phase) {
      drawDanger();
      if (state !== STATES.GAMEOVER) laneShape(sim.hero.col, 'rgba(255,248,225,0.10)');      // the lane he is in
      const layers = [{ y: LANE_FEET[sim.hero.col] + 0.001, draw: () => drawHero(dt) }];
      if (phase === PHASES.TRAIL || phase === PHASES.INTRO) for (const th of sim.things) layers.push({ y: LANE_FEET[th.col], draw: () => drawThing(th) });
      else layers.push({ y: LANE_FEET[1] + 0.02, draw: drawBoss });
      for (const layer of layers.sort((p, q) => p.y - q.y)) layer.draw();
      if (phase === PHASES.BOSS && sim.boss.mode === 'dazed') {
        const left = 1 - sim.boss.t / RULES.bossOpenS;
        fitText(up(labels.hitHim), W / 2, H * 0.2, H * 0.09 * (1 + 0.07 * Math.sin(time * 16)), W * 0.9, YELLOW, 'center');
        ctx.fillStyle = INK; ctx.fillRect(W * 0.35 - 3, H * 0.262 - 3, W * 0.3 + 6, H * 0.02 + 6);
        ctx.fillStyle = GREEN; ctx.fillRect(W * 0.35, H * 0.262, W * 0.3 * clamp(left, 0, 1), H * 0.02);
      }
      drawDangerWords();
    }
    for (let i = floats.length - 1; i >= 0; i--) {
      const f = floats[i];
      f.t += dt;
      if (f.t > 0.9) { floats.splice(i, 1); continue; }
      ctx.globalAlpha = clamp(1.6 - f.t * 2, 0, 1);
      text(f.text, f.x * W, f.y * H - f.t * H * 0.12, H * f.size * (1 + 0.3 * Math.max(0, 0.15 - f.t) / 0.15), f.color);
      ctx.globalAlpha = 1;
    }
    ctx.restore();
    if (flash > 0) { ctx.fillStyle = `rgba(255,60,80,${flash * 1.2})`; ctx.fillRect(0, 0, W, H); }

    if (state === STATES.TITLE) drawTitle();
    else {
      if (phase) drawHud();
      if (state === STATES.PLAYING) {
        if (sim.grace > 0) banner(' ', up(labels.ready), GREEN);
        else if (phase === PHASES.INTRO) banner(up(labels.stage), up(labels.stageName));
        else if (phase === PHASES.BOSS_INTRO && sim.phaseTime > RULES.bossIntroS * 0.35) banner('!', up(labels.boss), RED);
        else if (phase === PHASES.CLEAR && sim.phaseTime > 1.2) banner(up(labels.stage), up(labels.clear), GREEN);
      } else if (state === STATES.PAUSED) {
        overlay(0.6);
        const byPlayer = sim.pausedBy === 'player';
        fitText(up(byPlayer ? labels.pausedByPlayer : labels.paused), W / 2, H * 0.42, H * 0.14, W * 0.9, CREAM, 'center');
        if (byPlayer) fitText(up(labels.resume), W / 2, H * 0.6, H * 0.07, W * 0.9, GREEN, 'center');
      } else if (state === STATES.GAMEOVER) drawGameover();
    }

    const say = state === STATES.TITLE ? `${labels.title}. ${labels.start}`
      : state === STATES.GAMEOVER ? `${sim.won ? labels.clear : labels.lost} ${labels.score} ${sim.score}`
      : `${labels.score} ${sim.score}, ${sim.lives} lives`;
    if (say !== hudText) { hudText = say; hud.textContent = say; }
  }

  function say(textValue, x, y, color = CREAM, size = 0.07) { floats.push({ text: textValue, x, y, t: 0, color, size }); }
  /** Things that happened, from the rules: words that pop up, a shake, a red flash. */
  function fx(name, data = {}) {
    const hx = (heroX() + H * 0.3) / W;
    if (name === 'ko') { say('POW!', hx, LANE_FEET[data.col] - 0.3, YELLOW, 0.11); say(`+${data.points}`, hx, LANE_FEET[data.col] - 0.18, CREAM, 0.055); shake = 0.12; }
    else if (name === 'hurt') { shake = 0.4; flash = 0.3; say('OUCH!', heroX() / W, 0.5, RED, 0.1); }
    else if (name === 'dodge') say('DODGED!', 0.5, 0.46, GREEN, 0.075);
    else if (name === 'boss_hit') { say('POW!', bossX() / W - 0.08 + Math.random() * 0.08, 0.36 + Math.random() * 0.12, YELLOW, 0.1); shake = 0.1; }
    else if (name === 'block') say('BLOCKED', 0.5, 0.44, '#b8c0d8', 0.05);
    else if (name === 'slam') shake = 0.5;
    else if (name === 'swing') shake = 0.25;
    else if (name === 'boss_down') shake = 0.8;
  }

  return {
    resize, draw, fx,
    info: () => ({ width: W, height: H, floats: floats.length }),
    dispose() { canvas.remove(); hud.remove(); },
  };
}
