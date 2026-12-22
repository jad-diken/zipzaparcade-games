// Hurdle Duel: image loader. Art lives in assets/games/hurdles/ (docs/CONTRACTS.md ruling 15.5) and is
// looked up by id in the manifest. Nothing here blocks: the view draws its own placeholder for every id
// that is missing, still loading, or failed, so the game is fully playable with `manifest: null`.

/** The ids this game knows, and what each is. */
export const IMAGE_IDS = Object.freeze([
  'background',     // opaque side view of a stadium stand, tiles horizontally
  'runner_a', 'runner_b', 'runner_jump',        // player 1: two running frames, one clearing a hurdle
  'runner2_a', 'runner2_b', 'runner2_jump',     // player 2 (missing: player 1's, tinted)
  'hurdle',
  'finish',         // finish gantry
  'title',          // opaque key art, top 40% calm
]);

const NO_ENTRY = Object.freeze({});
const SAFE_FILE = /^[A-Za-z0-9_][A-Za-z0-9_.-]*\.(png|jpe?g|webp)$/;

/**
 * @param {{baseUrl?:string, manifest?:object|null}} [cfg]
 * @returns {{load:()=>void, get:(id:string)=>HTMLImageElement|null, entry:(id:string)=>object,
 *            status:()=>Record<string,string>, dispose:()=>void, version:()=>number}}
 */
export function createAssets(cfg = {}) {
  let base = typeof cfg.baseUrl === 'string' ? cfg.baseUrl : '';
  if (base && !base.endsWith('/')) base += '/';
  const manifest = cfg.manifest && typeof cfg.manifest === 'object' ? cfg.manifest : null;
  const files = new Map();
  const entries = new Map();
  const images = manifest && Array.isArray(manifest.images) ? manifest.images : [];
  for (const entry of images) {
    if (!entry || typeof entry.id !== 'string' || files.has(entry.id) || !IMAGE_IDS.includes(entry.id)) continue;
    files.set(entry.id, typeof entry.file === 'string' && SAFE_FILE.test(entry.file) ? entry.file : `${entry.id}.png`);
    entries.set(entry.id, entry);
  }

  const loaded = new Map();
  const pending = new Map();
  const state = {};
  let disposed = false;
  let version = 0;                 // goes up whenever a picture arrives, so the view can drop its caches
  for (const id of IMAGE_IDS) state[id] = files.has(id) ? 'idle' : 'fallback';

  function load() {
    if (disposed || typeof Image === 'undefined') return;
    for (const [id, file] of files) {
      if (state[id] !== 'idle') continue;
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
        version += 1;
      };
      img.onerror = () => { pending.delete(id); state[id] = 'fallback'; };     // the placeholder stays
      img.src = base + file;
    }
  }

  return {
    load,
    get: (id) => loaded.get(id) || null,
    /** The manifest's notes about a picture (pivot, content, trackTop, pixel...), or an empty object. */
    entry: (id) => entries.get(id) || NO_ENTRY,
    status: () => ({ ...state }),
    version: () => version,
    dispose() {
      disposed = true;
      for (const img of pending.values()) { img.onload = null; img.onerror = null; img.src = ''; }
      pending.clear();
      loaded.clear();
    },
  };
}
