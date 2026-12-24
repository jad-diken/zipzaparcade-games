// Storm Flyer: the picture. One canvas, 1920 x 1080 logical. Every picture has a drawn stand-in.
import { createStage, STATES, W, H } from '../mini/kit.js';

export const ASSET_IDS = ['background', 'plane', 'mountain', 'storm', 'balloon', 'star', 'title'];
const PLANE_X = 430;
const LANE_H = 176;
const laneY = (lane) => 950 - lane * LANE_H;       // the middle of a height: 950 (lowest) to 246 (highest)
const STORM_W = 420;                               // how wide a storm cloud is drawn
const MOVE_S = 0.2;                               // how long the plane takes to slide to a new height

export function createView({ container, sim, assets, labels }) {
  const stage = createStage(container, { background: '#274b8f' });
  const { ctx } = stage;
  let time = 0, scroll = 0;

  function drawBackground(dt) {
    const img = assets.get('background');
    const moving = sim.state === STATES.PLAYING ? 1 : sim.state === STATES.TITLE ? 0.3 : 0;
    scroll += dt * moving * 160 * (3 / sim.leadS);
    if (img) {
      // the picture and its mirror image side by side, over and over: no seam whatever the picture is
      const s = H / img.naturalHeight, w = img.naturalWidth * s;
      let x = -(scroll % (2 * w));
      for (let k = 0; x < W; k++, x += w) {
        ctx.save();
        if (k % 2) { ctx.translate(x + w, 0); ctx.scale(-1, 1); ctx.drawImage(img, 0, 0, w + 1, H); }
        else ctx.drawImage(img, x, 0, w + 1, H);
        ctx.restore();
      }
      return;
    }
    const sky = ctx.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, '#2f6fd6'); sky.addColorStop(1, '#bfe6ff');
    ctx.fillStyle = sky; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    for (let k = 0; k < 6; k++) {
      const x = ((k * 420 - scroll * (0.3 + (k % 3) * 0.1)) % (W + 400) + W + 400) % (W + 400) - 200;
      const y = 140 + (k * 137) % 520;
      ctx.beginPath(); ctx.ellipse(x, y, 130, 42, 0, 0, Math.PI * 2); ctx.ellipse(x + 70, y - 28, 80, 40, 0, 0, Math.PI * 2); ctx.fill();
    }
  }

  const wallX = (at) => PLANE_X + ((at - sim.run.t) / sim.leadS) * (W - PLANE_X + 160);

  function drawWall(wall) {
    const x = wallX(wall.at);
    if (x < -400 || x > W + 400) return;
    const cells = wall.cells;
    // mountains: the lowest heights, as one peak
    let top = -1;
    for (let i = 0; i < cells.length && cells[i] === 'm'; i++) top = i;
    if (top >= 0) {
      const peak = laneY(top) - LANE_H * 0.46, height = H - peak;
      if (!stage.sprite(assets.get('mountain'), x, H, height)) {
        ctx.fillStyle = '#10131f'; ctx.beginPath(); ctx.moveTo(x - height * 0.5 - 14, H); ctx.lineTo(x, peak - 14); ctx.lineTo(x + height * 0.5 + 14, H); ctx.fill();
        ctx.fillStyle = '#7a6a5a'; ctx.beginPath(); ctx.moveTo(x - height * 0.5, H); ctx.lineTo(x, peak); ctx.lineTo(x + height * 0.5, H); ctx.fill();
        ctx.fillStyle = '#ffffff'; ctx.beginPath(); ctx.moveTo(x - 40, peak + 80); ctx.lineTo(x, peak); ctx.lineTo(x + 40, peak + 80); ctx.fill();
      }
    }
    // storm clouds: the highest heights, as one cloud hanging from the top
    let low = cells.length;
    for (let i = cells.length - 1; i >= 0 && cells[i] === 's'; i--) low = i;
    if (low < cells.length) {
      const bottom = laneY(low) + LANE_H * 0.46;
      // the cloud keeps one width: its lightning ends at the edge of the blocked heights and its top runs
      // off the screen (only a cloud reaching almost to the ground is enlarged to stay whole)
      const cloud = assets.get('storm');
      const full = cloud ? STORM_W * cloud.naturalHeight / cloud.naturalWidth : 0;
      if (!stage.sprite(cloud, x, bottom, Math.max(full, bottom + 20))) {
        ctx.fillStyle = '#10131f'; ctx.fillRect(x - 150, -10, 300, bottom - 50);
        ctx.fillStyle = '#4a5068'; ctx.fillRect(x - 138, -10, 276, bottom - 62);
        ctx.fillStyle = '#4a5068'; ctx.strokeStyle = '#10131f'; ctx.lineWidth = 12;
        for (const dx of [-90, 0, 90]) { ctx.beginPath(); ctx.arc(x + dx, bottom - 70, 62, 0, Math.PI); ctx.fill(); ctx.stroke(); }
        ctx.fillStyle = '#ffd23f'; ctx.beginPath(); ctx.moveTo(x - 10, bottom - 40); ctx.lineTo(x + 30, bottom - 40); ctx.lineTo(x + 4, bottom + 4); ctx.lineTo(x + 34, bottom + 4); ctx.lineTo(x - 26, bottom + 70); ctx.lineTo(x - 2, bottom + 14); ctx.lineTo(x - 30, bottom + 14); ctx.fill();
      }
    }
    for (let i = 0; i < cells.length; i++) {
      if (cells[i] !== 'b') continue;
      const y = laneY(i) + Math.sin(time * 3 + i) * 10;
      if (!stage.sprite(assets.get('balloon'), x, y + LANE_H * 0.44, LANE_H * 0.9)) {
        ctx.fillStyle = '#10131f'; ctx.beginPath(); ctx.ellipse(x, y - 12, 62, 72, 0, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = ['#ff5a4d', '#ffd23f', '#7dff8a', '#ff8ad8', '#9fe0ff'][i]; ctx.beginPath(); ctx.ellipse(x, y - 12, 52, 62, 0, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#10131f'; ctx.lineWidth = 5; ctx.beginPath(); ctx.moveTo(x, y + 50); ctx.lineTo(x, y + 80); ctx.stroke();
      }
    }
  }

  function drawStar(star) {
    if (star.taken) return;
    const x = wallX(star.at);
    if (x < -100 || x > W + 100) return;
    const y = laneY(star.lane), r = 46 + Math.sin(time * 8) * 5;
    if (stage.sprite(assets.get('star'), x, y + r, r * 2)) return;
    ctx.beginPath();
    for (let k = 0; k < 10; k++) {
      const a = -Math.PI / 2 + k * Math.PI / 5, rr = k % 2 ? r * 0.45 : r;
      ctx[k ? 'lineTo' : 'moveTo'](x + Math.cos(a) * rr, y + Math.sin(a) * rr);
    }
    ctx.closePath();
    ctx.fillStyle = '#ffd23f'; ctx.fill(); ctx.lineWidth = 8; ctx.strokeStyle = '#10131f'; ctx.stroke();
  }

  function drawPlane() {
    const p = sim.plane, t = sim.run.t;
    const k = p.movedAt >= 0 ? Math.min(1, (t - p.movedAt) / MOVE_S) : 1;
    const ease = 1 - (1 - k) * (1 - k);
    const y = laneY(p.from) + (laneY(p.lane) - laneY(p.from)) * ease + Math.sin(time * 5) * 6;
    const tilt = k < 1 ? (p.lane > p.from ? -0.3 : 0.3) * (1 - k) : 0;
    const hurt = t < p.safeUntil && sim.state === STATES.PLAYING;
    if (hurt && Math.floor(time * 12) % 2) return;                     // blinking after a crash
    const size = 150;
    if (stage.sprite(assets.get('plane'), PLANE_X, y + size / 2, size, { rotate: tilt })) return;
    ctx.save(); ctx.translate(PLANE_X, y); ctx.rotate(tilt);
    ctx.fillStyle = '#10131f'; ctx.beginPath(); ctx.ellipse(0, 0, 118, 46, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#ff5a4d'; ctx.beginPath(); ctx.ellipse(0, 0, 108, 36, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#10131f'; ctx.fillRect(-40, -78, 70, 156);
    ctx.fillStyle = '#ffd23f'; ctx.fillRect(-32, -70, 54, 140);
    ctx.fillStyle = '#10131f'; ctx.beginPath(); ctx.moveTo(-118, 0); ctx.lineTo(-150, -58); ctx.lineTo(-84, -12); ctx.fill();
    ctx.fillStyle = '#9fe0ff'; ctx.beginPath(); ctx.ellipse(50, -12, 26, 16, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.7)'; ctx.fillRect(112, -60 * Math.abs(Math.sin(time * 40)), 8, 120 * Math.abs(Math.sin(time * 40)));
    ctx.restore();
  }

  function render(dt) {
    time += dt;
    stage.begin();
    drawBackground(dt);
    const state = sim.state;
    if (state === STATES.TITLE) {
      stage.cover(assets.get('title'));
      stage.veil(0.3);
      stage.text(labels.title || 'STORM FLYER', W / 2, 290, 170, { fill: '#ffd23f' });
      stage.text(`${labels.jump || 'JUMP'} = CLIMB     ${labels.squat || 'SQUAT'} = DIVE`, W / 2, 470, 64);
      stage.text('FLY THROUGH THE GAPS, CATCH THE STARS', W / 2, 560, 54, { fill: '#9fe0ff' });
      if (Math.floor(time * 2) % 2 === 0) stage.text(labels.start || 'PRESS START', W / 2, 800, 96, { fill: '#7dff8a' });
      if (sim.run.best > 0) stage.text(`BEST ${sim.run.best}`, W / 2, 940, 60, { fill: '#ffd23f' });
      stage.end();
      return;
    }
    for (const star of sim.stars) drawStar(star);
    for (const wall of sim.walls) drawWall(wall);
    drawPlane();
    if (sim.plane.crashAt >= 0 && sim.run.t - sim.plane.crashAt < 0.5) stage.text('CRASH!', PLANE_X + 60, laneY(sim.plane.lane) - 120, 80, { fill: '#ff4d5e' });
    stage.text(String(sim.run.score), W - 70, 80, 100, { align: 'right' });
    stage.text(`★ ${sim.run.stars}`, W - 70, 170, 56, { align: 'right', fill: '#ffd23f' });
    stage.hearts(sim.plane.hearts, sim.RULES.hearts, 90, 80, 30);

    if (state === STATES.COUNTDOWN) {
      stage.text(String(Math.ceil(sim.core.count)), W / 2, 500, 320 - (sim.core.count % 1) * 60, { fill: '#ffd23f' });
      stage.text(`${labels.jump || 'JUMP'} = UP`, W / 2, 180, 70);
      stage.text(`${labels.squat || 'SQUAT'} = DOWN`, W / 2, 900, 70);
    } else if (state === STATES.PAUSED) {
      stage.veil();
      stage.text((sim.core.pausedBy === 'player' ? labels.pausedByPlayer : labels.paused) || 'PAUSED', W / 2, 440, 150);
      if (sim.core.pausedBy === 'player') stage.text(labels.resume || 'PRESS START', W / 2, 620, 72, { fill: '#7dff8a' });
    } else if (state === STATES.GAMEOVER) {
      const r = sim.core.result || {};
      stage.veil();
      stage.text(`${r.score || 0} POINTS`, W / 2, 330, 150, { fill: '#ffd23f' });
      stage.text(`${r.passed || 0} GAPS   ★ ${r.stars || 0}`, W / 2, 500, 80);
      stage.text(r.isBest ? 'NEW BEST!' : `BEST ${r.best || 0}`, W / 2, 650, 72, { fill: r.isBest ? '#7dff8a' : '#ffffff' });
      if (sim.core.stateTime > 1.5 && Math.floor(time * 2) % 2 === 0) stage.text(labels.start || 'PRESS START', W / 2, 850, 80, { fill: '#7dff8a' });
    }
    stage.end();
  }

  return { render, resize: stage.resize, dispose: stage.dispose, info: () => ({ w: stage.canvas.width, h: stage.canvas.height }) };
}
