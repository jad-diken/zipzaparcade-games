// Jump Rope Duel: the picture. One canvas, 1920 x 1080 logical. Every picture has a drawn stand-in, so the
// game plays with no art at all.
import { createStage, STATES, W, H } from '../mini/kit.js';

export const ASSET_IDS = ['background', 'p1_stand', 'p1_jump', 'p2_stand', 'p2_jump', 'title'];
const FLOOR = 900;                 // where the feet stand
const POSTS = [230, 1690];         // the rope's two ends
const HANDLE_Y = 540;              // height of the rope's ends
const SWING = FLOOR - HANDLE_Y;    // how far the middle of the rope swings from that height
const SPOTS = { 1: [960], 2: [700, 1220] };
const COLORS = ['#ff5a4d', '#3d8bff'];
const BODY = 400;                  // how tall a jumper is drawn
const HOP = 150;                   // how high a jump is drawn

export function createView({ container, sim, assets, labels }) {
  const stage = createStage(container, { background: '#1a2238' });
  const { ctx } = stage;
  let time = 0;

  function drawBackground() {
    if (stage.cover(assets.get('background'))) return;
    const sky = ctx.createLinearGradient(0, 0, 0, FLOOR);
    sky.addColorStop(0, '#5cc4ff'); sky.addColorStop(1, '#c9f0ff');
    ctx.fillStyle = sky; ctx.fillRect(0, 0, W, FLOOR);
    ctx.fillStyle = '#58b34c'; ctx.fillRect(0, FLOOR - 40, W, 60);
    ctx.fillStyle = '#c98f55'; ctx.fillRect(0, FLOOR + 20, W, H - FLOOR);
  }

  // The rope: angle 0 = sweeping the floor, half a turn later it is overhead. It comes down in front of the
  // players and goes up behind them.
  function ropeAngle() {
    return sim.rope.turning ? (sim.rope.sincePass / sim.rope.period) * Math.PI * 2 : 0.35;
  }
  function drawRope(front) {
    const a = ropeAngle();
    const behind = Math.sin(a) > 0;                    // on its way up
    if (behind === front) return;
    const midY = HANDLE_Y + SWING * Math.cos(a) * 1.0;
    const ctrlY = HANDLE_Y + (midY - HANDLE_Y) * 2;     // a quadratic curve passes half-way to its control point
    ctx.lineCap = 'round';
    for (const [width, color] of [[behind ? 16 : 24, '#10131f'], [behind ? 8 : 14, behind ? '#c9a227' : '#ffd23f']]) {
      ctx.strokeStyle = color; ctx.lineWidth = width;
      ctx.beginPath(); ctx.moveTo(POSTS[0], HANDLE_Y); ctx.quadraticCurveTo(W / 2, ctrlY, POSTS[1], HANDLE_Y); ctx.stroke();
    }
  }
  function drawPosts() {
    for (const x of POSTS) {
      ctx.fillStyle = '#10131f'; ctx.fillRect(x - 17, HANDLE_Y - 30, 34, FLOOR - HANDLE_Y + 50);
      ctx.fillStyle = '#e9edf5'; ctx.fillRect(x - 11, HANDLE_Y - 24, 22, FLOOR - HANDLE_Y + 38);
      ctx.fillStyle = '#ff5a4d'; ctx.fillRect(x - 11, HANDLE_Y - 24, 22, 40);
    }
  }

  function drawPlayer(p, x) {
    const clock = sim.core.clock;
    const left = p.airUntil - clock;
    const air = left > 0 && left <= sim.RULES.airS ? Math.sin(Math.PI * (1 - left / sim.RULES.airS)) : 0;
    const tripped = p.tripAt >= 0 && clock - p.tripAt < 0.6;
    const shake = tripped ? Math.sin(clock * 60) * 10 : 0;
    const y = FLOOR - air * HOP;
    const waiting = sim.state === STATES.READY && !p.joined;
    const alpha = p.out ? 0.35 : waiting ? 0.55 : 1;
    // shadow
    ctx.fillStyle = `rgba(0,0,0,${0.28 * (1 - air * 0.5)})`;
    ctx.beginPath(); ctx.ellipse(x, FLOOR + 6, 90 - air * 30, 18 - air * 6, 0, 0, Math.PI * 2); ctx.fill();
    const img = assets.get(`p${p.player}_${air > 0.05 ? 'jump' : 'stand'}`);
    if (!stage.sprite(img, x + shake, y, BODY, { alpha })) {
      ctx.save(); ctx.globalAlpha = alpha;
      ctx.fillStyle = '#10131f'; ctx.fillRect(x + shake - 66, y - BODY + 94, 132, BODY - 94);
      ctx.fillStyle = COLORS[p.player - 1]; ctx.fillRect(x + shake - 56, y - BODY + 104, 112, BODY - 114);
      ctx.fillStyle = '#10131f'; ctx.beginPath(); ctx.arc(x + shake, y - BODY + 60, 66, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#ffd9b0'; ctx.beginPath(); ctx.arc(x + shake, y - BODY + 60, 56, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }
    if (tripped) stage.text('OUCH!', x, y - BODY - 40, 70, { fill: '#ff4d5e' });
    else if (p.clearAt >= 0 && clock - p.clearAt < 0.35 && sim.state === STATES.PLAYING) stage.text('+1', x, y - BODY - 40 - (clock - p.clearAt) * 120, 64, { fill: '#7dff8a' });
  }

  function drawHud(p, x, many) {
    const name = many ? (p.player === 1 ? labels.p1 || 'PLAYER 1' : labels.p2 || 'PLAYER 2') : '';
    const top = 80;
    if (name) stage.text(name, x, top, 44, { fill: COLORS[p.player - 1] });
    stage.text(String(p.jumps), x, top + 90, 110, { fill: '#ffffff' });
    stage.hearts(p.hearts, sim.RULES.hearts, x - 85, top + 190, 26);
    if (p.out && sim.state === STATES.PLAYING) stage.text('OUT', x, FLOOR - BODY / 2, 110, { fill: '#ff4d5e' });
  }

  function render(dt) {
    time += dt;
    stage.begin();
    drawBackground();
    const state = sim.state;
    const playing = sim.players.filter((p) => p.joined || state === STATES.READY || state === STATES.TITLE);
    const spots = SPOTS[sim.players.length] || SPOTS[2];
    const xOf = (p) => (sim.players.length === 1 ? spots[0] : spots[p.player - 1]);

    if (state === STATES.TITLE) {
      if (!stage.cover(assets.get('title'))) { drawPosts(); drawRope(false); drawRope(true); }
      stage.veil(0.35);
      stage.text(labels.title || 'JUMP ROPE DUEL', W / 2, 300, 150, { fill: '#ffd23f' });
      stage.text('JUMP EVERY TIME THE ROPE COMES ROUND', W / 2, 470, 62);
      stage.text('ONE OR TWO PLAYERS', W / 2, 560, 54, { fill: '#9fe0ff' });
      if (Math.floor(time * 2) % 2 === 0) stage.text(labels.start || 'PRESS START', W / 2, 800, 96, { fill: '#7dff8a' });
      if (sim.run.best > 0) stage.text(`BEST ${sim.run.best}`, W / 2, 940, 60, { fill: '#ffd23f' });
      stage.end();
      return;
    }

    drawPosts();
    drawRope(false);
    for (const p of playing) drawPlayer(p, xOf(p));
    drawRope(true);
    const many = sim.players.filter((p) => p.joined).length > 1 || (state === STATES.READY && sim.players.length > 1);
    for (const p of playing) if (state !== STATES.READY) drawHud(p, xOf(p), many);

    if (state === STATES.READY) {
      stage.text('WARM-UP', W / 2, 90, 80, { fill: '#ffd23f' });
      stage.text(`${labels.jump || 'JUMP'} TO JOIN`, W / 2, 190, 64);
      for (const p of sim.players) {
        stage.text(p.joined ? 'IN!' : (labels.jump || 'JUMP!'), xOf(p), FLOOR - BODY - 70, p.joined ? 90 : 64 + Math.sin(time * 6) * 6,
          { fill: p.joined ? '#7dff8a' : '#ffffff' });
      }
    } else if (state === STATES.COUNTDOWN) {
      const n = Math.ceil(sim.core.count);
      stage.text(String(n), W / 2, 500, 320 - (sim.core.count % 1) * 60, { fill: '#ffd23f' });
    } else if (state === STATES.PLAYING) {
      stage.text(`${Math.round(60 / sim.rope.period)} A MINUTE`, W / 2, H - 60, 44, { fill: '#ffffff', alpha: 0.8 });
    } else if (state === STATES.PAUSED) {
      stage.veil();
      stage.text((sim.core.pausedBy === 'player' ? labels.pausedByPlayer : labels.paused) || 'PAUSED', W / 2, 440, 150);
      if (sim.core.pausedBy === 'player') stage.text(labels.resume || 'PRESS START', W / 2, 620, 72, { fill: '#7dff8a' });
    } else if (state === STATES.GAMEOVER) {
      const r = sim.core.result || {};
      stage.veil();
      const head = r.duel ? (r.winner ? `${(r.winner === 1 ? labels.p1 : labels.p2) || `PLAYER ${r.winner}`} WINS!` : 'A DRAW!') : `${r.score} JUMPS!`;
      stage.text(head, W / 2, 330, 140, { fill: r.duel && r.winner ? COLORS[r.winner - 1] : '#ffd23f' });
      if (r.duel) stage.text((r.players || []).map((p) => `${p.jumps}`).join('  :  '), W / 2, 500, 120);
      stage.text(r.isBest ? 'NEW BEST!' : `BEST ${r.best || 0}`, W / 2, 660, 72, { fill: r.isBest ? '#7dff8a' : '#ffffff' });
      if (sim.core.stateTime > 1.5 && Math.floor(time * 2) % 2 === 0) stage.text(labels.start || 'PRESS START', W / 2, 850, 80, { fill: '#7dff8a' });
    }
    stage.end();
  }

  return { render, resize: stage.resize, dispose: stage.dispose, info: () => ({ w: stage.canvas.width, h: stage.canvas.height }) };
}
