// The inside of a game's sealed room (frame.html). It builds one game, feeds it button presses that arrive
// from the console as messages, and reports the game's events back. Nothing else crosses the wall:
//
//   console -> room : which game, its options, button presses, pause / resume
//   room -> console : the game's events (state, score, ...), "the screen was tapped", "ready" / "failed"
//
// The game gets its own controllers here, so to a game a sealed room looks exactly like the console page.
import { createController } from './controller/controller.js';
import { describeGame, importGame } from './games/index.js';

const TAG = 'motion-console';
const EVENTS = ['state', 'score', 'gameover', 'hit', 'phase', 'judge', 'save', 'goal'];
const params = new URLSearchParams(location.search);
const container = document.getElementById('game');

let consoleOrigin = null;            // set by the first message from the page that framed us, then never changed
let game = null;
let debugOn = false;
const controllers = [createController(), createController()];
const heldBy = [new Map(), new Map()];   // per player: button -> Set of sources the console holds it with

// Two counters the console may ask about, to tell a room that is alive from one that has stopped: presses
// received, and pictures the browser let this frame draw.
let pressesSeen = 0;
let picturesDrawn = 0;
(function count() { picturesDrawn++; requestAnimationFrame(count); })();
setInterval(() => { if (game) send({ type: 'alive', buttons: pressesSeen, frames: picturesDrawn }); }, 1000);

function send(message) {
  if (window.parent === window) return;
  // Before the console has spoken there is no origin to name; "hello" carries nothing worth keeping from anyone.
  window.parent.postMessage({ tag: TAG, ...message }, consoleOrigin || '*');
}

/** What this room can reach, measured here and now. The console refuses to use a room that is not sealed. */
function sealCheck() {
  let parentPage = true;
  try { void window.parent.document.body; } catch { parentPage = false; }
  const policy = document.permissionsPolicy || document.featurePolicy;
  let camera = null;
  try { camera = policy ? policy.allowsFeature('camera') : null; } catch { camera = null; }
  return { parentPage, camera, sameOrigin: location.origin === consoleOrigin };
}

function setButton(player, kind, button, source) {
  const controller = controllers[player];
  const held = heldBy[player];
  if (!controller) return;
  if (kind === 'down') {
    if (!held.has(button)) held.set(button, new Set());
    held.get(button).add(source);
    controller.press(button, source);
  } else {
    for (const s of held.get(button) || []) controller.release(button, s);
    held.delete(button);
  }
}

async function build(init) {
  const info = await describeGame(init.id, { theme: init.theme });
  if (!info) throw new Error(`unknown game ${init.id}`);
  const createGame = await importGame(init.id);
  const players = info.meta.players || 1;
  // Buttons already held when the game opens (hands still up from choosing it): down, but not a new press.
  (init.held || []).forEach((list, player) => { for (const [button, source] of list) setButton(player, 'down', button, source); });
  (init.axes || []).forEach((axes, player) => {
    for (const [name, value] of Object.entries(axes || {})) if (value) controllers[player].setAxis(name, value, 'console');
  });
  debugOn = !!(init.options && init.options.debug);
  game = createGame({
    container,
    controller: controllers[0],
    controllers: controllers.slice(0, players),
    assets: { baseUrl: info.assetsUrl, manifest: info.manifest },
    options: init.options || {},
  });
  for (const name of EVENTS) {
    try { game.on(name, (payload) => send({ type: 'event', name, payload: plain(payload) })); } catch { /* this game has no such event */ }
  }
  game.start();
  if (init.paused) game.pause();
  send({ type: 'ready', state: game.state, seal: sealCheck() });
}

/** Only plain data crosses the wall. */
function plain(value) {
  try { return JSON.parse(JSON.stringify(value === undefined ? null : value)); } catch { return null; }
}

addEventListener('message', (e) => {
  const m = e.data;
  if (e.source !== window.parent || !m || m.tag !== TAG) return;
  if (consoleOrigin === null) consoleOrigin = e.origin;
  if (e.origin !== consoleOrigin) return;
  if (m.type === 'init' && !game) {
    build(m).catch((err) => send({ type: 'failed', message: String(err && err.message || err).slice(0, 200) }));
  } else if (m.type === 'button') {
    if (m.kind === 'down') pressesSeen++;
    setButton(m.player | 0, m.kind, m.button, String(m.source || 'console'));
  } else if (m.type === 'axis') {
    const c = controllers[m.player | 0];
    if (c) c.setAxis(m.name, m.value, 'console');
  } else if (m.type === 'cmd' && game) {
    if (m.name === 'pause') game.pause();
    else if (m.name === 'resume') game.resume();
    else if (m.name === 'unlockAudio') game.unlockAudio();
  } else if (m.type === 'debug' && game && debugOn && game.debug) {
    // Test hooks, only when the console was opened with ?debug=1.
    let result = null;
    if (m.op === 'snapshot') result = plain(game.debug.snapshot());
    else if (m.op === 'step') { game.debug.manual = true; for (let i = 0; i < (m.times || 1); i++) game.debug.step(m.dt); result = plain(game.debug.snapshot()); }
    send({ type: 'debug', id: m.id, result });
  }
});

// A finger on the picture (phones): sound may start now, and the console decides what the tap means.
addEventListener('pointerup', (e) => {
  if (e.pointerType === 'mouse') return;
  if (game) game.unlockAudio();
  send({ type: 'tap' });
});

// Keep this address's own copy of the games for playing with the internet off (sw.js, when there is one).
if ('serviceWorker' in navigator) {
  const OFFLINE = 'motion-console-offline';
  navigator.serviceWorker.addEventListener('message', (e) => {
    if (e.data && e.data.tag === OFFLINE) send({ type: 'offline', ready: !!e.data.ready });
  });
  navigator.serviceWorker.register('./sw.js?role=games')
    .then(() => navigator.serviceWorker.ready)
    .then((reg) => { if (reg.active) reg.active.postMessage({ tag: OFFLINE }); })
    .catch(() => {});
}

send({ type: 'hello', warm: params.has('warm'), seal: sealCheck() });

// Opened on its own instead of inside the console (somebody followed the address by hand, for example to
// let a phone accept this address's certificate while developing): say so and point back.
if (window.parent === window) {
  const note = document.createElement('p');
  note.style.cssText = 'position:fixed;inset:0;margin:0;display:flex;flex-direction:column;gap:1em;align-items:center;'
    + 'justify-content:center;text-align:center;padding:1em;color:#fff8e1;font:900 5vmin system-ui,sans-serif;letter-spacing:.04em';
  note.textContent = 'THE GAMES ADDRESS IS READY ON THIS DEVICE.';
  if (location.port) {
    const back = document.createElement('a');
    back.href = `${location.protocol}//${location.hostname}:${Number(location.port) - 1}/`;
    back.textContent = 'BACK TO THE CONSOLE';
    back.style.cssText = 'color:#ffd23f';
    note.append(back);
  }
  document.body.append(note);
}
