// Sidestep Ruins: image loader with the placeholder rule (docs/CONTRACTS.md section 5) and the theme
// rules of ruling 14. The ids, their fallback colours and world sizes are hard-coded here, so the game
// is fully playable with no manifest and with any image missing. Loading never blocks anything: the
// scene starts on placeholders and swaps an image in when (and if) it arrives.
//
// A theme manifest may override, per image: `world` [w, h] (metres), `tileWorld` [w, h] (metres of one
// texture repeat), `tile` ('none' | 'x' | 'y' | 'xy'), `transparent`, `fallback` (#rrggbb), `spin`,
// `baseMargin` (fraction of the height below the subject), and `variants` (a list of
// { file, world }; variant 0 keeps the id as its key, variant n is `<id>@<n>`). And for the whole
// theme: `title`, `colors`, `scene`, `sounds`, and `style` / `pixelArt`. Nothing here looks at the
// theme's name.

/** id -> { color, w, h (metres), alpha, tile }. For floor and wall, w/h is the size of one tile. */
export const ASSET_TABLE = Object.freeze({
  floor:    Object.freeze({ color: '#5a5648', w: 2.7,  h: 2.7,   alpha: false, tile: 'xy' }),
  wall:     Object.freeze({ color: '#3f4a3a', w: 5,    h: 5,     alpha: false, tile: 'x' }),
  backdrop: Object.freeze({ color: '#17301f', w: 20,   h: 11.25, alpha: false, tile: 'none' }),
  runner:   Object.freeze({ color: '#ffd23f', w: 1.1,  h: 1.5,   alpha: true,  tile: 'none' }),
  pillar:   Object.freeze({ color: '#c8b88a', w: 1.3,  h: 2.6,   alpha: true,  tile: 'none' }),
  boulder:  Object.freeze({ color: '#8d8f94', w: 1.5,  h: 1.5,   alpha: true,  tile: 'none' }),
  vines:    Object.freeze({ color: '#3fae4a', w: 3.2,  h: 3.2,   alpha: true,  tile: 'none' }),
  gate:     Object.freeze({ color: '#a67c52', w: 1.5,  h: 2.25,  alpha: true,  tile: 'none' }),
  gem:      Object.freeze({ color: '#35e0ff', w: 0.5,  h: 0.5,   alpha: true,  tile: 'none' }),
  bump:     Object.freeze({ color: '#f2c200', w: 4.8,  h: 0.45,  alpha: true,  tile: 'none' }),   // jumped, spans all lanes
  title:    Object.freeze({ color: '#12261a', w: 16,   h: 9,     alpha: false, tile: 'none' }),
  logo:     Object.freeze({ color: '#ec2028', w: 1,    h: 1.1,   alpha: true,  tile: 'none' }),   // HUD only
});

/** Optional ids that stand in for a base id when a manifest lists them. */
const ALIAS = Object.freeze({ wall_left: 'wall', wall_right: 'wall' });

const SAFE_FILE = /^[A-Za-z0-9_][A-Za-z0-9_.-]*\.(png|jpe?g|webp)$/;
const SAFE_SOUND = /^[A-Za-z0-9_][A-Za-z0-9_.-]*\.(mp3|m4a|ogg|wav)$/;
const HEX = /^#[0-9a-fA-F]{6}$/;
const TILES = ['none', 'x', 'y', 'xy'];

const pair = (v) => (Array.isArray(v) && v.length === 2 && v[0] > 0 && v[1] > 0 ? v : null);

/** The asset id a texture key belongs to: 'pillar@2' -> 'pillar'. */
export function idOfKey(key) {
  const at = key.indexOf('@');
  return at < 0 ? key : key.slice(0, at);
}

/**
 * @param {{baseUrl?:string, manifest?:object|null}} [cfg]
 * @returns {{load:()=>void, get:(key:string)=>HTMLImageElement|null, tileOf:(id:string)=>string,
 *            has:(id:string)=>boolean, spec:(id:string)=>object, theme:object,
 *            onLoad:(fn:(key:string, img:HTMLImageElement)=>void)=>(()=>void), dispose:()=>void,
 *            status:()=>Record<string,string>}}
 */
export function createAssets(cfg = {}) {
  let base = typeof cfg.baseUrl === 'string' ? cfg.baseUrl : '';
  if (base && !base.endsWith('/')) base += '/';
  const manifest = cfg.manifest && typeof cfg.manifest === 'object' ? cfg.manifest : null;
  const entries = new Map();
  const images = manifest && Array.isArray(manifest.images) ? manifest.images : [];
  for (const entry of images) {
    if (!entry || typeof entry.id !== 'string' || entries.has(entry.id)) continue;
    if (ASSET_TABLE[entry.id] || ALIAS[entry.id]) entries.set(entry.id, entry);
  }

  // ---------------------------------------------------------------- specs
  const specs = new Map();
  function spec(id) {
    let s = specs.get(id);
    if (s) return s;
    const table = ASSET_TABLE[id] || ASSET_TABLE[ALIAS[id]];
    if (!table) throw new Error(`Unknown asset id: ${id}`);
    const entry = entries.get(id) || {};
    const world = pair(entry.world);
    const tileWorld = pair(entry.tileWorld);
    const list = Array.isArray(entry.variants) ? entry.variants.filter((v) => v && typeof v === 'object') : [];
    const variants = (list.length ? list : [{}]).map((v, i) => {
      const size = pair(v.world) || world;
      return {
        key: i === 0 ? id : `${id}@${i}`,
        file: typeof v.file === 'string' ? v.file : i === 0 && typeof entry.file === 'string' ? entry.file : null,
        w: size ? size[0] : table.w,
        h: size ? size[1] : table.h,
      };
    });
    s = {
      id,
      shape: ALIAS[id] || id,                               // which placeholder drawing stands in for it
      color: typeof entry.fallback === 'string' && HEX.test(entry.fallback) ? entry.fallback : table.color,
      w: variants[0].w,
      h: variants[0].h,
      alpha: typeof entry.transparent === 'boolean' ? entry.transparent : table.alpha,
      tile: TILES.includes(entry.tile) ? entry.tile : table.tile,
      tileW: tileWorld ? tileWorld[0] : table.w,
      tileH: tileWorld ? tileWorld[1] : table.h,
      spin: entry.spin !== false,
      baseMargin: Number.isFinite(entry.baseMargin) ? Math.max(0, Math.min(0.5, entry.baseMargin)) : null,
      variants,
    };
    specs.set(id, s);
    return s;
  }

  // ---------------------------------------------------------------- theme
  const colors = manifest && manifest.colors && typeof manifest.colors === 'object' ? manifest.colors : {};
  const sceneCfg = manifest && manifest.scene && typeof manifest.scene === 'object' ? manifest.scene : null;
  const hex = (v) => (typeof v === 'string' && HEX.test(v) ? v : null);
  const sounds = {};
  let music = null;
  if (manifest && manifest.sounds && typeof manifest.sounds === 'object') {
    for (const cue of Object.keys(manifest.sounds)) {
      const file = manifest.sounds[cue];
      if (typeof file !== 'string' || !SAFE_SOUND.test(file)) continue;
      if (cue === 'music') music = base + file; else sounds[cue] = base + file;
    }
  }
  const theme = Object.freeze({
    title: manifest && typeof manifest.title === 'string' && manifest.title ? manifest.title : null,
    pixelArt: !!manifest && (manifest.pixelArt === true ||
      (manifest.pixelArt !== false && typeof manifest.style === 'string' && /pixel[\s-]?art/i.test(manifest.style))),
    colors: Object.freeze({
      background: hex(colors.background), fog: hex(colors.fog), title: hex(colors.title), accent: hex(colors.accent),
    }),
    /** null when the manifest has no `scene` block (the original look). */
    scene: sceneCfg && Object.freeze({
      wallHeight: sceneCfg.wallHeight > 0 ? Number(sceneCfg.wallHeight) : null,
      laneLines: sceneCfg.laneLines !== false,
      fogNear: sceneCfg.fogNear > 0 ? Number(sceneCfg.fogNear) : null,
      fogFar: sceneCfg.fogFar > 0 ? Number(sceneCfg.fogFar) : null,
      floorTint: hex(sceneCfg.floorTint),
      blockedStrip: hex(sceneCfg.blockedStrip),
      jumpStrip: hex(sceneCfg.jumpStrip),
      ground: hex(sceneCfg.ground),                       // land beside the road, seen between buildings
      obstacleShadows: sceneCfg.obstacleShadows !== false,
      bob: Number.isFinite(sceneCfg.bob) ? Math.max(0, Number(sceneCfg.bob)) : null,
    }),
    sounds: Object.freeze(sounds),
    music,
  });

  // ---------------------------------------------------------------- loading
  /** key -> file, for every picture the manifest offers (variants included) */
  const files = new Map();
  for (const id of entries.keys()) {
    for (const v of spec(id).variants) files.set(v.key, v.file && SAFE_FILE.test(v.file) ? v.file : `${v.key.replace('@', '_')}.png`);
  }

  const loaded = new Map();
  const pending = new Map();
  const state = {};
  const listeners = new Set();
  let disposed = false;
  for (const id of Object.keys(ASSET_TABLE)) state[id] = entries.has(id) ? 'idle' : 'fallback';
  for (const key of files.keys()) state[key] = 'idle';

  function load() {
    if (disposed || typeof Image === 'undefined') return;
    for (const [key, file] of files) {
      if (state[key] !== 'idle') continue;
      const img = new Image();
      img.decoding = 'async';
      state[key] = 'loading';
      pending.set(key, img);
      img.onload = () => {
        pending.delete(key);
        if (disposed) return;
        if (!img.naturalWidth || !img.naturalHeight) { state[key] = 'fallback'; return; }
        state[key] = 'loaded';
        loaded.set(key, img);
        for (const fn of [...listeners]) {
          try { fn(key, img); } catch (err) { console.error('[game] asset listener failed', err); }
        }
      };
      img.onerror = () => { pending.delete(key); state[key] = 'fallback'; };   // placeholder stays
      img.src = base + file;
    }
  }

  return {
    load,
    get: (key) => loaded.get(key) || null,
    has: (id) => entries.has(id),
    spec,
    theme,
    tileOf: (id) => spec(id).tile,
    onLoad(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    status: () => ({ ...state }),
    dispose() {
      disposed = true;
      listeners.clear();
      for (const img of pending.values()) { img.onload = null; img.onerror = null; img.src = ''; }
      pending.clear();
      loaded.clear();
    },
  };
}
