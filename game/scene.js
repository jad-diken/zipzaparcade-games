// Sidestep Ruins: the Three.js view. Corridor, runner, obstacles, gems, fog, camera.
// It only reads the simulation; all game rules live in sim.js. Everything is an unlit textured
// plane (MeshBasicMaterial), meshes are pooled, and the per-frame update allocates nothing.
import * as THREE from '../vendor/three/three.module.js';
import { idOfKey } from './assets.js';
import { drawPlaceholder, drawShadow } from './placeholders.js';
import { LANE_X } from './spawner.js';

const FOG_COLOR = 0x12261a;
const Z_NEAR = 8;                 // corridor runs from z = +8 ...
const Z_FAR = -72;                // ... to z = -72
const LENGTH = Z_NEAR - Z_FAR;
const Z_MID = (Z_NEAR + Z_FAR) / 2;
const FLOOR_W = 5.4;
const WALL_X = 2.7;
const WALL_H = 5;
const CAM_Y = 4.2;
const CAM_Z = 6.2;
const EASE_TAU = 0.04;            // visual slide: about 95% of the way in 120 ms
const LEAN = (10 * Math.PI) / 180;
const STREAKS = 12;
// Real art keeps its subject on a 5% bottom margin; these planes drop by that much so it stands on the floor.
// A manifest entry may give its own `baseMargin`.
const BASE_MARGIN = { runner: 0.05, pillar: 0.05, gate: 0.05 };
const SPRITE_IDS = ['runner', 'pillar', 'boulder', 'vines', 'gate', 'gem', 'bump'];

/** Stable pick for a row (and lane): the same seed always draws the same street. Never Math.random. */
function pickVariant(count, index, lane) {
  if (count < 2) return 0;
  let h = Math.imul((index | 0) ^ Math.imul(lane + 1, 0x9e3779b1), 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) % count;
}
const CUE_LEN = 2.6;              // the cyan "jump" mark on the floor in front of a bump, metres along the road
const CUE_GAP = 0.25;
const JUMP_PEAK = 1.6;            // only for scaling the shadow

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * @param {{container:HTMLElement, assets:object, sim:object}} deps
 */
export function createScene({ container, assets, sim }) {
  // Everything a theme can change comes from its manifest; with none of it, this is the first look.
  const theme = assets.theme;
  const look = theme.scene;                           // null without a `scene` block
  const BG_COLOR = new THREE.Color(theme.colors.background || FOG_COLOR);
  const HAZE_COLOR = new THREE.Color(theme.colors.fog || FOG_COLOR);
  const wallH = (look && look.wallHeight) || WALL_H;
  const BOB = look && look.bob !== null ? look.bob : 0.08;
  const SPEC = {};
  for (const id of ['floor', 'backdrop', ...SPRITE_IDS]) SPEC[id] = assets.spec(id);
  const leftKey = assets.has('wall_left') ? 'wall_left' : 'wall';
  const rightKey = assets.has('wall_right') ? 'wall_right' : 'wall';
  SPEC[leftKey] = assets.spec(leftKey);
  SPEC[rightKey] = assets.spec(rightKey);

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, 2));
  renderer.setClearColor(BG_COLOR, 1);
  const canvas = renderer.domElement;
  canvas.className = 'ssr-canvas';
  canvas.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;display:block;';
  container.appendChild(canvas);

  const scene = new THREE.Scene();
  scene.background = BG_COLOR;
  scene.fog = new THREE.Fog(HAZE_COLOR, (look && look.fogNear) || 35, (look && look.fogFar) || 65);
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 140);
  const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());

  let width = 1;
  let height = 1;
  let disposed = false;

  // ------------------------------------------------------------------ textures
  /** id -> current texture (placeholder first, the real image when it arrives) */
  const tex = {};
  /** id -> materials that show it */
  const users = {};
  const realArt = {};

  function configure(texture, key) {
    const id = idOfKey(key);
    const spec = SPEC[id];
    const tile = spec.tile;
    const isWall = spec.shape === 'wall';
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.wrapS = tile === 'x' || tile === 'xy' ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
    texture.wrapT = tile === 'y' || tile === 'xy' ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
    texture.anisotropy = id === 'floor' || isWall ? maxAniso : Math.min(4, maxAniso);
    if (id === 'floor') texture.repeat.set(tile === 'y' ? 1 : FLOOR_W / spec.tileW, LENGTH / spec.tileH);
    if (isWall) texture.repeat.set(LENGTH / spec.tileW, 1);
    // Pixel art: hard texels up close, ordinary mip-mapping far away so distant sprites do not shimmer.
    if (theme.pixelArt) texture.magFilter = THREE.NearestFilter;
    texture.needsUpdate = true;
    return texture;
  }

  function blankCanvas() {
    const c = document.createElement('canvas');
    c.width = 2;
    c.height = 2;
    return c;
  }

  // The key art and the logo are shown by the HUD; everything else gets a placeholder texture first.
  const KEYS = ['floor', 'backdrop', leftKey];
  if (rightKey !== leftKey) KEYS.push(rightKey);
  for (const id of SPRITE_IDS) for (const v of SPEC[id].variants) KEYS.push(v.key);
  for (const key of KEYS) {
    const spec = SPEC[idOfKey(key)];
    // A see-through street front has no sensible flat stand-in: until its picture arrives it is simply absent.
    const blank = spec.shape === 'wall' && spec.alpha;
    tex[key] = configure(new THREE.CanvasTexture(blank ? blankCanvas() : drawPlaceholder(spec.shape, spec.color)), key);
    users[key] = [];
    realArt[key] = false;
  }

  // Real images are swapped in one per frame, so a batch arriving together does not stall a frame.
  const arrivals = [];
  function queueImage(id, img) {
    if (!disposed && tex[id]) arrivals.push(id, img);
  }

  function useImage(id, img) {
    if (disposed || !tex[id]) return;
    const old = tex[id];
    const next = configure(new THREE.Texture(img), id);
    next.offset.copy(old.offset);
    tex[id] = next;
    realArt[id] = true;
    for (const material of users[id]) material.map = next;
    // the first painted floor is a little light: tint it down (a theme may name its own tint)
    if (id === 'floor') floorMat.color.set((look && look.floorTint) || 0xb4b6ac);
    old.dispose();
    try { renderer.initTexture(next); } catch { /* uploaded on first draw instead */ }
  }

  function spriteMaterial(key) {
    const material = new THREE.MeshBasicMaterial({ map: tex[key], alphaTest: 0.4, transparent: false, side: THREE.FrontSide });
    users[key].push(material);
    return material;
  }

  /** How far a plane drops so that real art, drawn on a bottom margin, stands on the floor. */
  function baseDropOf(key, h) {
    if (!realArt[key]) return 0;
    const id = idOfKey(key);
    const margin = SPEC[id].baseMargin !== null ? SPEC[id].baseMargin : BASE_MARGIN[id] || 0;
    return margin * h;
  }

  // ------------------------------------------------------------------ corridor
  const floorMat = new THREE.MeshBasicMaterial({ map: tex.floor });
  users.floor.push(floorMat);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(FLOOR_W, LENGTH).rotateX(-Math.PI / 2), floorMat);
  floor.position.set(0, 0, Z_MID);
  scene.add(floor);

  // Side walls. A see-through wall picture (a street front with gaps between buildings) is cut out with
  // an alpha test, so nothing needs sorting and there is no fringe; the background shows through.
  function wallMaterial(key) {
    const cutOut = SPEC[key].alpha;
    const material = new THREE.MeshBasicMaterial({ map: tex[key], alphaTest: cutOut ? 0.5 : 0 });
    users[key].push(material);
    return material;
  }
  const leftMat = wallMaterial(leftKey);
  const rightMat = rightKey === leftKey ? leftMat : wallMaterial(rightKey);
  const leftGeo = new THREE.PlaneGeometry(LENGTH, wallH).rotateY(Math.PI / 2);
  const rightGeo = new THREE.PlaneGeometry(LENGTH, wallH).rotateY(-Math.PI / 2);
  // One shared wall picture is mirrored on the right so both sides scroll with one offset. A picture
  // made for the right side is shown as drawn (its lettering reads the right way round from the road)
  // and scrolls the other way.
  const rightMirrored = rightKey === 'wall';
  if (rightMirrored) {
    const uv = rightGeo.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setX(i, 1 - uv.getX(i));
  }
  const leftWall = new THREE.Mesh(leftGeo, leftMat);
  leftWall.position.set(-WALL_X, wallH / 2, Z_MID);
  const rightWall = new THREE.Mesh(rightGeo, rightMat);
  rightWall.position.set(WALL_X, wallH / 2, Z_MID);
  scene.add(leftWall, rightWall);

  // Behind a see-through street front there has to be land, or the sky would show below the horizon.
  let groundGeo = null;
  if (SPEC[leftKey].alpha || SPEC[rightKey].alpha) {
    groundGeo = new THREE.PlaneGeometry(240, LENGTH + 40).rotateX(-Math.PI / 2);
    const ground = new THREE.Mesh(groundGeo, new THREE.MeshBasicMaterial({ color: (look && look.ground) || SPEC[leftKey].color }));
    ground.position.set(0, -0.03, Z_MID - 20);
    scene.add(ground);
  }

  const backdropMat = new THREE.MeshBasicMaterial({ map: tex.backdrop, fog: false });
  users.backdrop.push(backdropMat);
  const backdrop = new THREE.Mesh(new THREE.PlaneGeometry(SPEC.backdrop.w, SPEC.backdrop.h), backdropMat);
  backdrop.position.set(0, 3.0, -70);                // the glowing doorway sits at the end of the floor
  scene.add(backdrop);

  // Code-drawn floor marks. They sit a hair above the floor and never write depth.
  function decalMaterial(color, opacity, extra) {
    return new THREE.MeshBasicMaterial({
      color, opacity, transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, ...extra,
    });
  }
  const dividerMat = decalMaterial(0xf4ecd0, 0.42);
  const dividerGeo = new THREE.PlaneGeometry(0.07, LENGTH).rotateX(-Math.PI / 2);
  for (const x of look && !look.laneLines ? [] : [-0.8, 0.8]) {     // a theme may bake its lane lines into the floor
    const divider = new THREE.Mesh(dividerGeo, dividerMat);
    divider.position.set(x, 0.012, Z_MID);
    divider.renderOrder = 1;
    scene.add(divider);
  }

  // Warm-up: the lane to stand in glows.
  const targetMat = decalMaterial(0x7dff9a, 0.4);
  const targetStrip = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 7).rotateX(-Math.PI / 2), targetMat);
  targetStrip.position.set(0, 0.016, -1.5);
  targetStrip.renderOrder = 2;
  targetStrip.visible = false;
  scene.add(targetStrip);

  // ------------------------------------------------------------------ obstacles and gems (pooled)
  const geoBase = new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0);    // origin at the base
  const geoCentre = new THREE.PlaneGeometry(1, 1);                       // origin at the centre
  const stripGeo = new THREE.PlaneGeometry(1.6, 2.0).rotateX(-Math.PI / 2);
  const stripMat = decalMaterial((look && look.blockedStrip) || 0xff7a1a, 0.5);
  // A row that must be jumped is marked differently: one bright cyan band across all three lanes.
  const cueGeo = new THREE.PlaneGeometry(4.8, CUE_LEN).rotateX(-Math.PI / 2);
  const cueMat = decalMaterial((look && look.jumpStrip) || 0x35e0ff, 0.8);
  const mats = {};                                   // texture key -> material (one per variant)
  for (const id of SPRITE_IDS) for (const v of SPEC[id].variants) mats[v.key] = spriteMaterial(v.key);
  // A soft blob under every obstacle, when the theme's scene block does not turn it off.
  const shadeOn = !!look && look.obstacleShadows;
  const shadowTex = new THREE.CanvasTexture(drawShadow());
  shadowTex.colorSpace = THREE.SRGBColorSpace;
  const shadeGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const shadeMat = decalMaterial(0xffffff, 0.9, { map: shadowTex });
  const pools = { pillar: [], boulder: [], vines: [], gate: [], gem: [], bump: [], strip: [], cue: [], shade: [] };
  const all = [];                                    // every pooled mesh, for disposal

  function take(kind) {
    let mesh = pools[kind].pop();
    if (!mesh) {
      if (kind === 'strip') { mesh = new THREE.Mesh(stripGeo, stripMat); mesh.renderOrder = 2; }
      else if (kind === 'cue') { mesh = new THREE.Mesh(cueGeo, cueMat); mesh.renderOrder = 2; }
      else if (kind === 'shade') { mesh = new THREE.Mesh(shadeGeo, shadeMat); mesh.renderOrder = 3; }
      else mesh = new THREE.Mesh(kind === 'boulder' || kind === 'gem' ? geoCentre : geoBase, mats[kind]);
      mesh.userData.kind = kind;
      all.push(mesh);
      scene.add(mesh);
    }
    mesh.visible = true;
    mesh.rotation.set(0, 0, 0);
    return mesh;
  }
  function give(mesh) {
    mesh.visible = false;
    pools[mesh.userData.kind].push(mesh);
  }

  /** One obstacle picture: the variant picked for this row (and lane), at its own world size. */
  function takeSprite(row, lane, x) {
    const spec = SPEC[row.type];
    const v = spec.variants[pickVariant(spec.variants.length, row.index, lane)];
    const mesh = take(row.type);
    mesh.material = mats[v.key];
    mesh.scale.set(v.w, v.h, 1);
    mesh.userData.w = v.w;
    mesh.userData.h = v.h;
    mesh.userData.x = x;
    mesh.userData.y = row.type === 'boulder' ? v.h / 2 : -baseDropOf(v.key, v.h);
    return mesh;
  }

  function addRow(row) {
    const meshes = [];
    const strips = [];
    const shades = [];
    let cue = null;
    if (row.jump) {
      meshes.push(takeSprite(row, -1, 0));             // one wide low plane across the whole road
      cue = take('cue');
      cue.position.set(0, 0.02, row.z + CUE_GAP + CUE_LEN / 2);
    } else if (row.type === 'vines') {
      meshes.push(takeSprite(row, -1, row.mask === 3 ? -0.8 : 0.8));   // centred between its two lanes
    } else {
      for (let i = 0; i < row.lanes.length; i++) meshes.push(takeSprite(row, row.lanes[i], LANE_X[row.lanes[i]]));
    }
    for (let i = 0; i < row.lanes.length; i++) {
      const strip = take('strip');
      strip.position.set(LANE_X[row.lanes[i]], 0.02, row.z);
      strips.push(strip);
    }
    if (shadeOn && !row.jump) {
      for (let i = 0; i < meshes.length; i++) {
        const shade = take('shade');
        shade.scale.set(meshes[i].userData.w * 1.25, 1, 1.3);
        shade.position.set(meshes[i].userData.x, 0.026, row.z + 0.1);
        shades.push(shade);
      }
    }
    row.view = { meshes, strips, shades, cue };
    placeRow(row);
  }

  function removeRow(row) {
    const view = row.view;
    if (!view) return;
    for (let i = 0; i < view.meshes.length; i++) give(view.meshes[i]);
    for (let i = 0; i < view.strips.length; i++) give(view.strips[i]);
    for (let i = 0; i < view.shades.length; i++) give(view.shades[i]);
    if (view.cue) give(view.cue);
    row.view = null;
  }

  const rolls = SPEC.boulder.spin;
  function placeRow(row) {
    const view = row.view;
    const k = row.knocked ? Math.min(1, row.knockT / 0.6) : 0;
    for (let i = 0; i < view.meshes.length; i++) {
      const mesh = view.meshes[i];
      const side = view.meshes.length > 1 ? (i === 0 ? -1 : 1) : row.knockDir;
      mesh.position.set(mesh.userData.x + side * 7 * k, mesh.userData.y + 6 * k - 2 * k * k, row.z - 1.5 * k);
      if (row.type === 'boulder' && rolls) mesh.rotation.z = -(row.dist - sim.distance) / (mesh.userData.h / 2) - side * 5 * k;
      else mesh.rotation.z = -side * 4 * k;
      const s = 1 - 0.45 * k;
      mesh.scale.set(mesh.userData.w * s, mesh.userData.h * s, 1);
    }
    for (let i = 0; i < view.strips.length; i++) {
      const strip = view.strips[i];
      strip.position.z = row.z;
      strip.visible = !row.knocked;
    }
    for (let i = 0; i < view.shades.length; i++) {
      view.shades[i].position.z = row.z + 0.1;
      view.shades[i].visible = !row.knocked;
    }
    if (view.cue) {
      view.cue.position.z = row.z + CUE_GAP + CUE_LEN / 2;
      view.cue.visible = !row.knocked;
    }
  }

  function addGem(gem) {
    const mesh = take('gem');
    mesh.userData.x = LANE_X[gem.lane];
    gem.view = mesh;
    placeGem(gem);
  }
  function removeGem(gem) {
    if (gem.view) give(gem.view);
    gem.view = null;
  }
  function placeGem(gem) {
    const mesh = gem.view;
    const grow = clamp01(gem.age / 0.3);
    const size = SPEC.gem.w * (0.2 + 0.8 * grow) * 1.25;
    mesh.position.set(mesh.userData.x, 0.9 + 0.07 * Math.sin(time * 5 + gem.id), gem.z);
    mesh.rotation.z = 0.18 * Math.sin(time * 3.3 + gem.id * 1.7);
    mesh.scale.set(size, size, 1);
  }

  // ------------------------------------------------------------------ the runner
  const pip = new THREE.Group();
  const pipSprite = new THREE.Mesh(geoBase, mats.runner);
  pipSprite.scale.set(SPEC.runner.w, SPEC.runner.h, 1);
  pip.add(pipSprite);
  scene.add(pip);
  const shadowMat = decalMaterial(0xffffff, 1, { map: shadowTex });
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 0.6).rotateX(-Math.PI / 2), shadowMat);
  shadow.renderOrder = 3;
  scene.add(shadow);

  // ------------------------------------------------------------------ speed streaks
  const streakMat = new THREE.MeshBasicMaterial({
    color: 0xffffff, transparent: true, opacity: 0, depthWrite: false, fog: false,
    blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  });
  const streakGeo = new THREE.PlaneGeometry(1, 1).rotateY(Math.PI / 2);   // lies along z, thin in y
  const streaks = [];
  for (let i = 0; i < STREAKS; i++) {
    const streak = new THREE.Mesh(streakGeo, streakMat);
    streak.position.set((i % 2 ? 1 : -1) * (WALL_X - 0.12), 0.5 + ((i * 0.37) % 1) * 4.2, -5 - i * 4.3);
    streak.scale.set(1, 0.035, 3 + (i % 3) * 1.5);
    streak.visible = false;
    streak.renderOrder = 4;
    scene.add(streak);
    streaks.push(streak);
  }

  // ------------------------------------------------------------------ per-frame state
  let time = 0;
  let pipX = LANE_X[sim.lane];
  let runPhase = 0;
  let squash = 0;
  let stretch = 0;
  let shake = 0;
  let tumble = 0;
  let tumbleDir = 1;
  let fov = 46;
  let appliedFov = 0;
  let streakLevel = 0;
  const projected = new THREE.Vector3();

  function resize(w, h) {
    width = Math.max(1, Math.floor(w));
    height = Math.max(1, Math.floor(h));
    renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, 2));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    appliedFov = 0;                                   // force a projection update
  }

  /** Narrow containers get a taller field of view so all three lanes stay on screen. */
  function verticalFov(base) {
    const aspect = camera.aspect;
    if (aspect >= 1.5) return base;
    const half = Math.atan((Math.tan((base * Math.PI) / 360) * 1.5) / aspect);
    return Math.min(105, (half * 360) / Math.PI);
  }

  function fx(name) {
    if (name === 'hit_thud') {
      squash = 1;
      shake = 0.4;
      tumbleDir = sim.lane === 0 ? -1 : sim.lane === 2 ? 1 : tumbleDir;
    } else if (name === 'jump') {
      stretch = 1;                                    // thin and tall on take-off
    } else if (name === 'land') {
      squash = Math.max(squash, 0.5);                 // flat and wide on landing
    }
  }

  function update(dt) {
    time += dt;
    if (arrivals.length) useImage(arrivals.shift(), arrivals.shift());
    const state = sim.state;
    const running = state === 'playing' || state === 'hit';
    const speed = sim.speed;

    // corridor scroll
    tex.floor.offset.y = (sim.scroll / SPEC.floor.tileH) % 1;
    tex[leftKey].offset.x = (sim.scroll / SPEC[leftKey].tileW) % 1;
    const rightOffset = (sim.scroll / SPEC[rightKey].tileW) % 1;
    tex[rightKey].offset.x = rightMirrored ? rightOffset : 1 - rightOffset;

    // rows and gems
    const rows = sim.rows;
    for (let i = 0; i < rows.length; i++) if (rows[i].view) placeRow(rows[i]);
    const gems = sim.gemList;
    for (let i = 0; i < gems.length; i++) if (gems[i].view) placeGem(gems[i]);

    // runner
    const targetX = LANE_X[sim.lane];
    const dx = targetX - pipX;
    pipX += dx * (1 - Math.exp(-dt / EASE_TAU));
    const down = state === 'gameover' || (state === 'hit' && sim.lives <= 0);
    if (down) tumble = Math.min(1, tumble + dt / 0.9);
    else if (state !== 'paused') tumble = 0;
    const rate = Math.min(1.7, speed / 9);
    runPhase += dt * Math.PI * 3 * (0.35 + 0.65 * rate) * (speed > 0.05 ? 1 : 0);
    const air = sim.y;
    const bob = down || sim.airborne ? 0 : Math.abs(Math.sin(runPhase)) * BOB;
    if (squash > 0) squash = Math.max(0, squash - dt / 0.3);
    if (stretch > 0) stretch = Math.max(0, stretch - dt / 0.25);
    // Lean into the slide (about the feet); on the last heart, tumble about the body centre and end lying down.
    const ease = tumble * tumble * (3 - 2 * tumble);
    const spin = -tumbleDir * ease * (Math.PI / 2 + Math.PI * 2);
    const lean = -Math.sign(dx) * clamp01(Math.abs(dx)) * LEAN + (down ? 0 : Math.sin(runPhase) * 0.035);
    const half = SPEC.runner.h / 2;
    pip.position.set(
      pipX + Math.sin(spin) * half,
      air + bob + half * (1 - Math.cos(spin)) + Math.sin(Math.PI * tumble) * 0.6 - 0.2 * ease,
      0,
    );
    pip.rotation.z = lean + spin;
    pip.scale.set((1 + 0.3 * squash) * (1 - 0.14 * stretch), (1 - 0.35 * squash) * (1 + 0.2 * stretch), 1);
    pipSprite.position.y = -baseDropOf('runner', SPEC.runner.h);
    const blinking = sim.invuln > 0 && running && sim.lives > 0;
    pip.visible = !blinking || Math.floor(time * 14) % 2 === 0;
    shadow.position.set(pipX, 0.024, 0.05);
    const lift = 1 - clamp01(bob * 3 + Math.sin(Math.PI * tumble));
    const high = clamp01(air / JUMP_PEAK);            // the shadow shrinks and fades as the runner rises
    const shadowSize = (0.8 + 0.2 * lift) * (1 - 0.5 * high);
    shadow.scale.set(shadowSize, 1, shadowSize);
    shadowMat.opacity = 1 - 0.65 * high;
    cueMat.opacity = 0.68 + 0.2 * Math.sin(time * 9);

    // warm-up target lane
    if (state === 'ready' && sim.readyStep < 4) {
      const lane = sim.readyStep === 1 ? 0 : sim.readyStep === 2 ? 2 : 1;
      targetStrip.visible = true;
      targetStrip.position.x = LANE_X[lane];
      targetMat.opacity = sim.lane === lane ? 0.7 : 0.3 + 0.2 * Math.sin(time * 7);
    } else if (targetStrip.visible) {
      targetStrip.visible = false;
    }

    // speed: wider view and streaks along the walls above 12 m/s
    const fovTarget = running ? 46 + 8 * clamp01((speed - 9) / 7) : 46;
    fov += (fovTarget - fov) * Math.min(1, dt * 3);
    const streakTarget = state === 'playing' ? clamp01((speed - 12) / 4) : 0;
    streakLevel += (streakTarget - streakLevel) * Math.min(1, dt * 4);
    const showStreaks = streakLevel > 0.01;
    streakMat.opacity = 0.1 + 0.4 * streakLevel;
    for (let i = 0; i < STREAKS; i++) {
      const streak = streaks[i];
      streak.visible = showStreaks;
      if (!showStreaks) continue;
      streak.position.z += speed * 2.2 * dt;
      if (streak.position.z > Z_NEAR + 4) {
        streak.position.z = -38 - Math.random() * 14;
        streak.position.y = 0.4 + Math.random() * 4.3;
      }
    }

    // camera
    let sx = 0;
    let sy = 0;
    if (shake > 0) {
      shake = Math.max(0, shake - dt);
      const amp = 0.25 * (shake / 0.4);
      sx = Math.sin(time * 91) * amp;
      sy = Math.sin(time * 113 + 1.3) * amp * 0.7;
    }
    const camX = 0.3 * pipX;
    camera.position.set(camX + sx, CAM_Y + sy, CAM_Z);
    camera.lookAt(camX + sx * 0.5, 0.3, -8);
    const wantFov = verticalFov(fov);
    if (Math.abs(wantFov - appliedFov) > 0.02) {
      appliedFov = wantFov;
      camera.fov = wantFov;
      camera.updateProjectionMatrix();
    }
  }

  function render() {
    if (!disposed) renderer.render(scene, camera);
  }

  /** World point -> pixel position inside the container. Writes into `out` ({x, y}). */
  function project(x, y, z, out) {
    projected.set(x, y, z).project(camera);
    out.x = (projected.x * 0.5 + 0.5) * width;
    out.y = (-projected.y * 0.5 + 0.5) * height;
    return out;
  }

  const offAssets = assets.onLoad(queueImage);
  for (const id of Object.keys(tex)) {
    const img = assets.get(id);
    if (img) queueImage(id, img);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    offAssets();
    arrivals.length = 0;
    const geometries = new Set();
    const materials = new Set();
    scene.traverse((obj) => {
      if (obj.geometry) geometries.add(obj.geometry);
      if (obj.material) materials.add(obj.material);
    });
    for (const g of [geoBase, geoCentre, stripGeo, cueGeo, shadeGeo, streakGeo, dividerGeo, leftGeo, rightGeo]) geometries.add(g);
    if (groundGeo) geometries.add(groundGeo);
    for (const m of [stripMat, cueMat, shadeMat, ...Object.values(mats)]) materials.add(m);
    for (const g of geometries) g.dispose();
    for (const m of materials) m.dispose();
    for (const id of Object.keys(tex)) tex[id].dispose();
    shadowTex.dispose();
    all.length = 0;
    renderer.dispose();
    try { renderer.forceContextLoss(); } catch { /* context already gone */ }
    if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
  }

  update(0);

  return {
    canvas, resize, update, render, project, fx, dispose,
    addRow, removeRow, addGem, removeGem,
    info: () => ({ calls: renderer.info.render.calls, triangles: renderer.info.render.triangles,
      geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures, width, height,
      pixelRatio: renderer.getPixelRatio() }),
  };
}
