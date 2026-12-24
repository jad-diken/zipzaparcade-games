// Dust Road: image loader (the same loader as Penalty Keeper's). Images are looked up by id in
// `manifest.images`; anything missing or broken stays null and the view draws a flat placeholder, so the
// game is fully playable with no manifest at all. Loading never blocks anything.

/** id -> placeholder colour and whether the picture is opaque. */
export const ASSET_TABLE = Object.freeze({
  background:    Object.freeze({ color: '#3a2a4a', alpha: false }),
  hero_ready:    Object.freeze({ color: '#2f6fe0', alpha: true }),
  hero_walk:     Object.freeze({ color: '#2f6fe0', alpha: true }),
  hero_punch:    Object.freeze({ color: '#2f6fe0', alpha: true }),
  hero_hurt:     Object.freeze({ color: '#2f6fe0', alpha: true }),
  bandit_ready:  Object.freeze({ color: '#5a8a3a', alpha: true }),
  bandit_attack: Object.freeze({ color: '#5a8a3a', alpha: true }),
  bandit_out:    Object.freeze({ color: '#5a8a3a', alpha: true }),
  boss_ready:    Object.freeze({ color: '#8a3030', alpha: true }),
  boss_swing:    Object.freeze({ color: '#8a3030', alpha: true }),
  boss_slam:     Object.freeze({ color: '#8a3030', alpha: true }),
  boss_dazed:    Object.freeze({ color: '#8a3030', alpha: true }),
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
