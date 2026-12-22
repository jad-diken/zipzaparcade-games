// Sidestep Ruins: DOM overlay. Hearts, score, best, title, prompts, dwell ring, countdown, game over.
// Built for a TV seen from 3 m: few words, very large type, thick outlines. All wording that names an
// input comes from `labels`, so this file never mentions how the player is controlling the game.
// It reads the simulation every frame and touches the DOM only when a shown value changes.
// A theme manifest may give the title, a logo picture and two colours (title, accent); all text keeps
// its dark outline, so it reads on a light background as well as on a dark one.

export const TITLE = 'Sidestep Ruins';

export const DEFAULT_LABELS = Object.freeze({
  start: 'START', left: 'LEFT', right: 'RIGHT', centre: 'MIDDLE',
  // extra, optional wording
  paused: 'PAUSED', gameOver: 'GAME OVER', newBest: 'NEW BEST!', best: 'BEST', go: 'GO!',
  // shown when the player paused with START: a heading and how to carry on
  pausedByPlayer: 'PAUSED', resume: 'START',
  // the third move: shown in the warm-up and when a row that must be jumped is close
  jump: 'JUMP',
});

const RING = 2 * Math.PI * 16;
const HEART = 'M16 28C5 19 1 13.5 1 8.5a7.5 7.5 0 0 1 15-1.6A7.5 7.5 0 0 1 31 8.5C31 13.5 27 19 16 28Z';

const CSS = `
.ssr-hud{position:absolute;left:0;top:0;width:100%;height:100%;overflow:hidden;pointer-events:none;
  -webkit-user-select:none;user-select:none;--u:8px;color:#fff8e1;line-height:1;font-weight:900;
  font-family:ui-rounded,"SF Pro Rounded","Arial Rounded MT Bold","Nunito","Trebuchet MS",system-ui,sans-serif;
  font-variant-numeric:tabular-nums;letter-spacing:.01em;--ssr-title:#ffd23f;--ssr-accent:#ffd23f;--ssr-wash:10,22,15}
.ssr-hud *{box-sizing:border-box;margin:0;padding:0}
.ssr-ink{-webkit-text-stroke:calc(var(--u)*1.1) #170f08;paint-order:stroke fill;
  text-shadow:0 calc(var(--u)*.5) 0 rgba(0,0,0,.45)}
.ssr-art{position:absolute;left:0;top:0;width:100%;height:100%;opacity:0;transition:opacity .45s ease;
  background:linear-gradient(rgba(var(--ssr-wash),.82),rgba(var(--ssr-wash),.12) 50%,rgba(var(--ssr-wash),.5));
  background-size:cover;background-position:center}
.ssr-hud[data-state=title] .ssr-art{opacity:1}
.ssr-hud[data-state=gameover] .ssr-art{opacity:1;transition-delay:.9s}
.ssr-vignette{position:absolute;left:0;top:0;width:100%;height:100%;opacity:0;
  background:radial-gradient(ellipse at center,rgba(255,40,20,0) 42%,rgba(255,40,20,.8) 100%)}
.ssr-top{position:absolute;left:0;top:calc(var(--u)*3);width:100%;height:calc(var(--u)*11);opacity:0;transition:opacity .25s}
.ssr-hud.ssr-run .ssr-top{opacity:1}
.ssr-hearts{position:absolute;left:calc(var(--u)*4);top:0;display:flex;gap:calc(var(--u)*1.2)}
.ssr-heart{width:calc(var(--u)*8.5);height:calc(var(--u)*8);transition:transform .25s ease,opacity .25s ease}
.ssr-heart path{fill:#ff4658;stroke:#170f08;stroke-width:2.6;stroke-linejoin:round}
.ssr-heart.ssr-lost{transform:scale(.72);opacity:.55}
.ssr-heart.ssr-lost path{fill:#3b3f3c}
.ssr-score{position:absolute;left:0;top:0;width:100%;text-align:center;font-size:calc(var(--u)*10.5)}
.ssr-score span{display:inline-block}
.ssr-best{position:absolute;right:calc(var(--u)*4);top:calc(var(--u)*1.2);font-size:calc(var(--u)*5.6);color:#ffd23f;text-align:right}
.ssr-best small{font-size:.62em;font-weight:900;margin-right:.35em;color:#fff8e1}
.ssr-mid{position:absolute;left:0;width:100%;text-align:center;display:none}
.ssr-title{top:8%;font-size:calc(var(--u)*15.5);color:var(--ssr-title);letter-spacing:.02em;white-space:nowrap}
.ssr-logo{display:none;height:1.15em;width:auto;vertical-align:-.26em;margin-right:.2em;
  filter:drop-shadow(0 calc(var(--u)*.5) 0 rgba(0,0,0,.45))}
.ssr-hud.ssr-has-logo .ssr-logo{display:inline-block}
.ssr-title.ssr-ink{-webkit-text-stroke-width:calc(var(--u)*1.5)}
.ssr-hud[data-state=title] .ssr-title{display:block}
.ssr-over{top:5%;font-size:calc(var(--u)*9);color:#ff6a4d}
.ssr-final{top:15.5%;font-size:calc(var(--u)*15)}
.ssr-bestline{top:32%;font-size:calc(var(--u)*5.6);color:#ffd23f}
.ssr-hud[data-state=gameover] .ssr-over,.ssr-hud[data-state=gameover] .ssr-final,
.ssr-hud[data-state=gameover] .ssr-bestline{display:block}
.ssr-count{top:13%;font-size:calc(var(--u)*30)}
.ssr-hud.ssr-counting .ssr-count{display:block}
.ssr-count span{display:inline-block}
.ssr-promptwrap{top:12%}
.ssr-hud[data-state=title] .ssr-promptwrap{top:31%}
.ssr-hud[data-state=gameover] .ssr-promptwrap{top:41%}
.ssr-hud.ssr-prompting .ssr-promptwrap{display:block}
.ssr-prompt{display:inline-flex;align-items:center;gap:calc(var(--u)*2.2);white-space:nowrap;
  padding:calc(var(--u)*1.4) calc(var(--u)*5) calc(var(--u)*1.4) calc(var(--u)*1.8);
  font-size:calc(var(--u)*9);background:rgba(11,24,16,.88);border:calc(var(--u)*.7) solid var(--ssr-accent);
  border-radius:calc(var(--u)*12)}
.ssr-hud[data-state=title] .ssr-prompt,.ssr-hud[data-state=gameover] .ssr-prompt{animation:ssr-pulse 1.1s ease-in-out infinite alternate}
@keyframes ssr-pulse{from{transform:scale(1)}to{transform:scale(1.05)}}
.ssr-ring{width:calc(var(--u)*10);height:calc(var(--u)*10);flex:none;transform:rotate(-90deg)}
.ssr-ring circle{fill:none;stroke-width:6}
.ssr-ring .ssr-track{stroke:rgba(255,255,255,.22)}
.ssr-ring .ssr-fill{stroke:#7dff9a;stroke-linecap:round;stroke-dasharray:${RING.toFixed(2)}}
.ssr-arrow{width:calc(var(--u)*6);height:calc(var(--u)*7);flex:none;display:none}
.ssr-arrow path{fill:#7dff9a}
.ssr-prompt.ssr-go-left .ssr-arrow-l,.ssr-prompt.ssr-go-right .ssr-arrow-r{display:block}
.ssr-prompt.ssr-go-left .ssr-ring,.ssr-prompt.ssr-go-right .ssr-ring{display:none}
.ssr-prompt.ssr-go-left,.ssr-prompt.ssr-go-right{padding-left:calc(var(--u)*4)}
.ssr-arrow-u{width:calc(var(--u)*7);height:calc(var(--u)*6)}
.ssr-prompt.ssr-go-up .ssr-arrow-u{display:block}
.ssr-prompt.ssr-go-up .ssr-ring{display:none}
.ssr-prompt.ssr-go-up{padding-left:calc(var(--u)*4);border-color:#35e0ff}
.ssr-prompt.ssr-go-up .ssr-arrow path{fill:#35e0ff}
.ssr-hud[data-state=playing] .ssr-promptwrap{top:17%}
.ssr-hud[data-state=playing] .ssr-prompt{font-size:calc(var(--u)*13);border-width:calc(var(--u)*.9)}
.ssr-steps{top:29.5%}
.ssr-hud[data-state=ready] .ssr-steps{display:block}
.ssr-steps i{display:inline-block;width:calc(var(--u)*3.2);height:calc(var(--u)*3.2);margin:0 calc(var(--u)*1.1);
  border-radius:50%;background:rgba(11,24,16,.8);border:calc(var(--u)*.5) solid #fff8e1}
.ssr-steps i.ssr-done{background:#7dff9a;border-color:#170f08}
.ssr-steps i.ssr-now{background:var(--ssr-accent)}
.ssr-hud.ssr-isbest .ssr-bestline{color:#7dff9a;font-size:calc(var(--u)*7);top:31%;animation:ssr-pulse .5s ease-in-out infinite alternate}
.ssr-dim{position:absolute;left:0;top:0;width:100%;height:100%;display:none;align-items:center;justify-content:center;
  background:rgba(4,10,7,.68);font-size:calc(var(--u)*13)}
.ssr-hud[data-state=paused] .ssr-dim{display:flex}
.ssr-dim{flex-direction:column;gap:calc(var(--u)*3);text-align:center}
.ssr-dim small{font-size:calc(var(--u)*6.5);color:#ffd23f}
.ssr-dim small:empty{display:none}
.ssr-fly{position:absolute;left:0;top:0;width:calc(var(--u)*5);height:calc(var(--u)*5);margin:calc(var(--u)*-2.5) 0 0 calc(var(--u)*-2.5);
  background:#35e0ff;clip-path:polygon(50% 0,100% 40%,50% 100%,0 40%);opacity:0;will-change:transform,opacity}
.ssr-hud.ssr-coin .ssr-fly{background-color:transparent;background-size:contain;background-repeat:no-repeat;
  background-position:center;clip-path:none;width:calc(var(--u)*6);height:calc(var(--u)*6);
  margin:calc(var(--u)*-3) 0 0 calc(var(--u)*-3)}
.ssr-hud.ssr-pixel .ssr-fly{image-rendering:pixelated}
`;

function el(tag, className, parent, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  if (parent) parent.appendChild(node);
  return node;
}

function svg(className, viewBox, inner, parent) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  node.setAttribute('class', className);
  node.setAttribute('viewBox', viewBox);
  node.innerHTML = inner;
  parent.appendChild(node);
  return node;
}

/**
 * @param {{container:HTMLElement, sim:object, labels?:object, assets?:object}} deps
 */
export function createHud({ container, sim, labels: custom, assets }) {
  const labels = { ...DEFAULT_LABELS };
  if (custom) for (const key of Object.keys(custom)) if (typeof custom[key] === 'string' && custom[key]) labels[key] = custom[key];

  const root = el('div', 'ssr-hud');
  root.setAttribute('aria-live', 'off');
  el('style', '', root).textContent = CSS;
  const art = el('div', 'ssr-art', root);
  const vignette = el('div', 'ssr-vignette', root);

  const top = el('div', 'ssr-top', root);
  const heartsBox = el('div', 'ssr-hearts', top);
  const hearts = [];
  for (let i = 0; i < 3; i++) hearts.push(svg('ssr-heart', '0 0 32 30', `<path d="${HEART}"/>`, heartsBox));
  const scoreBox = el('div', 'ssr-score ssr-ink', top);
  const scoreText = el('span', '', scoreBox, '0');
  const bestBox = el('div', 'ssr-best ssr-ink', top);
  el('small', '', bestBox, labels.best);
  const bestText = el('span', '', bestBox, '0');

  // The title: the shell's label first, then the theme's own, then the first game's name.
  const theme = assets ? assets.theme : null;
  const titleText = (custom && typeof custom.title === 'string' && custom.title) || (theme && theme.title) || TITLE;
  if (theme && theme.colors.title) root.style.setProperty('--ssr-title', theme.colors.title);
  if (theme && theme.colors.accent) root.style.setProperty('--ssr-accent', theme.colors.accent);
  if (theme && theme.colors.background) root.style.setProperty('--ssr-wash', '10,24,44');
  const titleBox = el('div', 'ssr-mid ssr-title ssr-ink', root);
  const overBox = el('div', 'ssr-mid ssr-over ssr-ink', root);
  const logos = [el('img', 'ssr-logo', titleBox), el('img', 'ssr-logo', overBox)];
  for (const img of logos) { img.alt = ''; img.decoding = 'async'; }
  el('span', '', titleBox, titleText);
  el('span', '', overBox, labels.gameOver);
  const finalText = el('div', 'ssr-mid ssr-final ssr-ink', root, '0');
  const bestLine = el('div', 'ssr-mid ssr-bestline ssr-ink', root, '');
  const countBox = el('div', 'ssr-mid ssr-count ssr-ink', root);
  const countText = el('span', '', countBox, '');

  const promptWrap = el('div', 'ssr-mid ssr-promptwrap', root);
  const prompt = el('div', 'ssr-prompt', promptWrap);
  const ring = svg('ssr-ring', '0 0 40 40',
    '<circle class="ssr-track" cx="20" cy="20" r="16"/><circle class="ssr-fill" cx="20" cy="20" r="16"/>', prompt);
  const ringFill = ring.querySelector('.ssr-fill');
  svg('ssr-arrow ssr-arrow-l', '0 0 12 14', '<path d="M11 0v14L0 7z"/>', prompt);
  svg('ssr-arrow ssr-arrow-u', '0 0 14 12', '<path d="M0 11h14L7 0z"/>', prompt);
  const promptText = el('span', '', prompt, '');
  svg('ssr-arrow ssr-arrow-r', '0 0 12 14', '<path d="M1 0v14l11-7z"/>', prompt);

  const stepsBox = el('div', 'ssr-mid ssr-steps', root);
  const steps = [];
  for (let i = 0; i < 5; i++) steps.push(el('i', '', stepsBox));

  const dim = el('div', 'ssr-dim ssr-ink', root);
  const dimMain = el('span', '', dim, labels.paused);
  const dimSub = el('small', '', dim, '');
  const flyers = [];
  for (let i = 0; i < 6; i++) flyers.push(el('div', 'ssr-fly', root));
  let nextFlyer = 0;

  container.appendChild(root);

  const shown = {
    state: '', run: null, counting: null, prompting: null, isBest: null,
    score: -1, best: -1, lives: -1, count: '', prompt: '', arrow: 0, ring: -1, step: -1, final: -1, bestLine: -1,
  };
  let width = 1;
  let height = 1;
  let scoreTarget = null;
  let disposed = false;
  let hasArt = false;
  let stateSince = 0;

  function setClass(node, name, on) {
    if (on) node.classList.add(name); else node.classList.remove(name);
  }

  function animate(node, frames, options) {
    if (typeof node.animate !== 'function') return null;
    try { return node.animate(frames, options); } catch { return null; }
  }

  function resize(w, h) {
    width = Math.max(1, w);
    height = Math.max(1, h);
    const u = Math.max(2, Math.min(height / 100, width / 150));
    root.style.setProperty('--u', `${u.toFixed(3)}px`);
    scoreTarget = null;
  }

  function setArt(img) {
    if (disposed || !img || !img.src) return;
    art.style.backgroundImage =
      `linear-gradient(rgba(var(--ssr-wash),.3),rgba(var(--ssr-wash),0) 45%),url(${JSON.stringify(img.src)})`;
    root.classList.add('ssr-has-art');
    hasArt = true;
    stateSince = performance.now();
  }

  /** True while the key art hides the whole corridor, so the 3D scene need not be drawn. */
  function coversScene() {
    if (!hasArt) return false;
    const elapsed = performance.now() - stateSince;
    return (shown.state === 'title' && elapsed > 700) || (shown.state === 'gameover' && elapsed > 1700);
  }

  function setLogo(img) {
    if (disposed || !img || !img.src) return;
    for (const node of logos) node.src = img.src;
    root.classList.add('ssr-has-logo');
  }

  // A themed look (a manifest with a `scene` block) flies its own collectible picture to the score
  // instead of the first game's cyan gem shape.
  function setCoin(img) {
    if (disposed || !img || !img.src || !theme || !theme.scene) return;
    for (const flyer of flyers) flyer.style.backgroundImage = `url(${JSON.stringify(img.src)})`;
    root.classList.add('ssr-coin');
  }

  let offAssets = null;
  if (assets) {
    if (theme.pixelArt) root.classList.add('ssr-pixel');
    offAssets = assets.onLoad((id, img) => {
      if (id === 'title') setArt(img);
      if (id === 'logo') setLogo(img);
      if (id === 'gem') setCoin(img);
    });
    setArt(assets.get('title'));
    setLogo(assets.get('logo'));
    setCoin(assets.get('gem'));
  }

  function update() {
    if (disposed) return;
    const state = sim.state;
    if (state !== shown.state) {
      shown.state = state;
      root.dataset.state = state;
      stateSince = performance.now();
    }

    const pausedBy = state === 'paused' ? sim.pausedBy : null;
    if (pausedBy !== shown.pausedBy) {
      shown.pausedBy = pausedBy;
      dimMain.textContent = pausedBy === 'player' ? labels.pausedByPlayer : labels.paused;
      dimSub.textContent = pausedBy === 'player' ? labels.resume : '';
    }

    const run = state === 'countdown' || state === 'playing' || state === 'hit' || (state === 'paused' && sim.runActive);
    if (run !== shown.run) { shown.run = run; setClass(root, 'ssr-run', run); }

    if (sim.score !== shown.score) { shown.score = sim.score; scoreText.textContent = String(sim.score); }
    if (sim.best !== shown.best) { shown.best = sim.best; bestText.textContent = String(sim.best); }
    if (sim.lives !== shown.lives) {
      shown.lives = sim.lives;
      for (let i = 0; i < 3; i++) setClass(hearts[i], 'ssr-lost', i >= sim.lives);
    }

    // countdown, then GO for one beat
    let count = '';
    if (state === 'countdown') count = String(3 - Math.max(0, sim.beat));
    else if (state === 'playing' && sim.goTime > 0) count = labels.go;
    if (count !== shown.count) {
      shown.count = count;
      const counting = count !== '';
      if (counting !== shown.counting) { shown.counting = counting; setClass(root, 'ssr-counting', counting); }
      if (counting) {
        countText.textContent = count;
        animate(countText, [{ transform: 'scale(1.5)', opacity: 0.4 }, { transform: 'scale(1)', opacity: 1 }],
          { duration: 220, easing: 'cubic-bezier(.2,.9,.3,1.2)' });
      }
    }

    // prompt, arrows and ring
    let text = '';
    let arrow = 0;                              // -1 left, 1 right, 2 up
    let progress = 0;
    if (state === 'title') { text = labels.start; progress = sim.dwell; }
    else if (state === 'ready') {
      if (sim.readyStep === 1) { text = labels.left; arrow = -1; }
      else if (sim.readyStep === 2) { text = labels.right; arrow = 1; }
      else if (sim.readyStep === 4) { text = labels.jump; arrow = 2; }
      else { text = labels.centre; progress = sim.readyProgress; }
    } else if (state === 'gameover' && sim.lock <= 0) { text = labels.start; progress = sim.dwell; }
    // A row that must be jumped is next and a jump right now clears it. Gone once the runner is in the air.
    else if (state === 'playing' && sim.jumpCue && count === '') { text = labels.jump; arrow = 2; }
    const prompting = text !== '';
    if (prompting !== shown.prompting) { shown.prompting = prompting; setClass(root, 'ssr-prompting', prompting); }
    if (text !== shown.prompt) { shown.prompt = text; promptText.textContent = text; }
    if (arrow !== shown.arrow) {
      shown.arrow = arrow;
      setClass(prompt, 'ssr-go-left', arrow === -1);
      setClass(prompt, 'ssr-go-right', arrow === 1);
      setClass(prompt, 'ssr-go-up', arrow === 2);
    }
    const ringStep = Math.round(progress * 100);
    if (ringStep !== shown.ring) {
      shown.ring = ringStep;
      ringFill.style.strokeDashoffset = (RING * (1 - ringStep / 100)).toFixed(2);
    }

    if (state === 'ready' && sim.readyStep !== shown.step) {
      shown.step = sim.readyStep;
      for (let i = 0; i < steps.length; i++) {
        setClass(steps[i], 'ssr-done', i < sim.readyStep);
        setClass(steps[i], 'ssr-now', i === sim.readyStep);
      }
    } else if (state !== 'ready') shown.step = -1;

    if (state === 'gameover') {
      if (shown.final !== sim.score || shown.bestLine !== sim.best || shown.isBest !== sim.isBest) {
        shown.final = sim.score;
        shown.bestLine = sim.best;
        shown.isBest = sim.isBest;
        finalText.textContent = String(sim.score);
        bestLine.textContent = sim.isBest ? labels.newBest : `${labels.best} ${sim.best}`;
        setClass(root, 'ssr-isbest', sim.isBest);
      }
    } else {
      shown.final = -1;
    }
  }

  /** A collected gem flies from (x, y) in container pixels to the score, and the score bumps. */
  function flyGem(x, y) {
    if (disposed) return;
    if (!scoreTarget) {
      const a = root.getBoundingClientRect();
      const b = scoreText.getBoundingClientRect();
      scoreTarget = { x: b.left + b.width / 2 - a.left, y: b.top + b.height / 2 - a.top };
    }
    const flyer = flyers[nextFlyer];
    nextFlyer = (nextFlyer + 1) % flyers.length;
    animate(flyer, [
      { transform: `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) scale(1.5)`, opacity: 1 },
      { transform: `translate(${scoreTarget.x.toFixed(1)}px, ${scoreTarget.y.toFixed(1)}px) scale(0.5)`, opacity: 0.9 },
    ], { duration: 380, easing: 'cubic-bezier(.5,0,.8,.4)' });
    animate(scoreText, [{ transform: 'scale(1)' }, { transform: 'scale(1.28)' }, { transform: 'scale(1)' }],
      { duration: 260, delay: 300, easing: 'ease-out' });
  }

  function flash() {
    if (disposed) return;
    animate(vignette, [{ opacity: 0.95 }, { opacity: 0 }], { duration: 520, easing: 'ease-out' });
    animate(heartsBox, [{ transform: 'translateX(0)' }, { transform: 'translateX(-6px)' }, { transform: 'translateX(6px)' },
      { transform: 'translateX(0)' }], { duration: 240 });
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (offAssets) offAssets();
    if (typeof root.getAnimations === 'function') {
      try { for (const a of root.getAnimations({ subtree: true })) a.cancel(); } catch { /* nothing running */ }
    }
    if (root.parentNode) root.parentNode.removeChild(root);
  }

  update();
  return { el: root, update, resize, flyGem, flash, coversScene, dispose, labels };
}
