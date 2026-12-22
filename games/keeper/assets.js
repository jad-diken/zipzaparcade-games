// Penalty Keeper: image loader. Images are looked up by id in `manifest.images`; anything missing,
// broken or absent stays null and the view draws its own flat placeholder, so the game is fully
// playable with no manifest at all. Loading never blocks anything.
//
// Optional per-image manifest fields this game reads:
//   baseMargin  fraction of the image height that is empty below the subject (default 0)
//   mouth       goal only: [x0, y0, x1, y1] as fractions of the image, the opening between the posts,
//               under the crossbar, down to the goal line (default: the whole image)

/** id -> placeholder colour and whether the picture is opaque. */
export const ASSET_TABLE = Object.freeze({
  background:    Object.freeze({ color: '#0b1030', alpha: false }),
  goal:          Object.freeze({ color: '#f4f4f4', alpha: true }),
  keeper_idle:   Object.freeze({ color: '#ff8a1f', alpha: true }),
  keeper_side:   Object.freeze({ color: '#ff8a1f', alpha: true }),
  keeper_up:     Object.freeze({ color: '#ff8a1f', alpha: true }),
  keeper_low:    Object.freeze({ color: '#ff8a1f', alpha: true }),
  striker_ready: Object.freeze({ color: '#2f6fe0', alpha: true }),
  striker_kick:  Object.freeze({ color: '#2f6fe0', alpha: true }),
  ball:          Object.freeze({ color: '#ffffff', alpha: true }),
  title:         Object.freeze({ color: '#0b1030', alpha: false }),
});

const SAFE_FILE = /^[A-Za-z0-9_][A-Za-z0-9_.-]*\.(png|jpe?g|webp)$/;

/**
 * @param {{baseUrl?:string, manifest?:object|null}} [cfg]
 * @returns {{load:()=>void, get:(id:string)=>HTMLImageElement|null, entry:(id:string)=>object,
 *            pixelArt:boolean, status:()=>Record<string,string>, dispose:()=>void}}
 */
export function createAssets(cfg = {}) {
  let base = typeof cfg.baseUrl === 'string' ? cfg.baseUrl : '';
  if (base && !base.endsWith('/')) base += '/';
  const manifest = cfg.manifest && typeof cfg.manifest === 'object' ? cfg.manifest : null;
  const entries = new Map();
  const images = manifest && Array.isArray(manifest.images) ? manifest.images : [];
  for (const entry of images) {
    if (!entry || typeof entry.id !== 'string' || entries.has(entry.id) || !ASSET_TABLE[entry.id]) continue;
    entries.set(entry.id, entry);
  }

  const loaded = new Map();
  const pending = new Map();
  const state = {};
  let disposed = false;
  for (const id of Object.keys(ASSET_TABLE)) state[id] = entries.has(id) ? 'idle' : 'fallback';

  function load() {
    if (disposed || typeof Image === 'undefined') return;
    for (const [id, entry] of entries) {
      if (state[id] !== 'idle') continue;
      const file = typeof entry.file === 'string' && SAFE_FILE.test(entry.file) ? entry.file : `${id}.png`;
      const img = new Image();
      img.decoding = 'async';
      state[id] = 'loading';
      pending.set(id, img);
      img.onload = () => {
        pending.delete(id);
        if (disposed) return;
        if (!img.naturalWidth || !img.naturalHeight) { state[id] = 'fallback'; return; }
        state[id] = 'loaded';
        loaded.set(id, img);
      };
      img.onerror = () => { pending.delete(id); state[id] = 'fallback'; };     // the placeholder stays
      img.src = base + file;
    }
  }

  return {
    load,
    get: (id) => loaded.get(id) || null,
    entry: (id) => entries.get(id) || {},
    pixelArt: !manifest || manifest.pixelArt !== false,
    status: () => ({ ...state }),
    dispose() {
      disposed = true;
      for (const img of pending.values()) { img.onload = null; img.onerror = null; img.src = ''; }
      pending.clear();
      loaded.clear();
    },
  };
}
