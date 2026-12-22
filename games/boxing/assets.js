// Beat Boxing: image loader. The game knows these ids and nothing else about the art; any image that
// is absent from the manifest, missing or broken simply stays null and the renderer draws its own flat
// placeholder. Loading never blocks anything: a picture is used from the frame after it arrives.
//
// Optional facts a manifest entry may carry, all as fractions of the picture: `pivot` [x, y] (the
// point that stands on the layout's anchor; default bottom-centre), `native` [w, h] (the pixel-art
// grid, so the renderer can enlarge by a whole number of pixels), and boxes [x0, y0, x1, y1] named
// `pad` (coach_pad), `bat` (coach_swing) and `gloves` (coach_heavy): where a move starts from.

/** id -> what it is. `opaque` pictures cover the whole screen; the rest are sprites anchored bottom-centre. */
export const IMAGE_IDS = Object.freeze({
  background:  Object.freeze({ opaque: true }),     // boxing gym with a ring
  title:       Object.freeze({ opaque: true }),     // key art, top 40% calm for the title text
  coach_idle:  Object.freeze({ opaque: false }),    // coach facing us, guard up
  coach_pad:   Object.freeze({ opaque: false }),    // pad up on the left of the screen; mirrored for the right
  coach_swing: Object.freeze({ opaque: false }),    // winding up a wide swing: duck
  coach_heavy: Object.freeze({ opaque: false }),    // winding up a big straight punch: guard
  glove:       Object.freeze({ opaque: false }),    // one glove from behind; mirrored for the other hand
});

const SAFE_FILE = /^[A-Za-z0-9_][A-Za-z0-9_.-]*\.(png|jpe?g|webp)$/;

/**
 * @param {{baseUrl?:string, manifest?:object|null}} [cfg]
 * @returns {{load:()=>void, get:(id:string)=>HTMLImageElement|null, meta:(id:string)=>object, colors:Record<string,string>,
 *            status:()=>Record<string,string>, dispose:()=>void}}
 */
export function createAssets(cfg = {}) {
  let base = typeof cfg.baseUrl === 'string' ? cfg.baseUrl : '';
  if (base && !base.endsWith('/')) base += '/';
  const manifest = cfg.manifest && typeof cfg.manifest === 'object' ? cfg.manifest : null;
  const list = manifest && Array.isArray(manifest.images) ? manifest.images : [];

  const fractions = (v, n) => (Array.isArray(v) && v.length === n && v.every((x) => Number.isFinite(x) && x >= 0 && x <= 1) ? v.slice() : null);
  const files = new Map();
  const metas = new Map();
  for (const entry of list) {
    if (!entry || typeof entry.id !== 'string' || !IMAGE_IDS[entry.id] || files.has(entry.id)) continue;
    files.set(entry.id, typeof entry.file === 'string' && SAFE_FILE.test(entry.file) ? entry.file : `${entry.id}.png`);
    const native = Array.isArray(entry.native) && entry.native[0] > 0 && entry.native[1] > 0 ? [entry.native[0], entry.native[1]] : null;
    metas.set(entry.id, Object.freeze({
      pivot: fractions(entry.pivot, 2) || [0.5, 1], native,
      pad: fractions(entry.pad, 4), bat: fractions(entry.bat, 4), gloves: fractions(entry.gloves, 4),
    }));
  }
  const NO_META = Object.freeze({ pivot: [0.5, 1], native: null, pad: null, bat: null, gloves: null });
  const HEX = /^#[0-9a-fA-F]{6}$/;
  const colors = {};
  if (manifest && manifest.colors && typeof manifest.colors === 'object') {
    for (const key of Object.keys(manifest.colors)) if (typeof manifest.colors[key] === 'string' && HEX.test(manifest.colors[key])) colors[key] = manifest.colors[key];
  }

  const loaded = new Map();
  const pending = new Map();
  const state = {};
  let disposed = false;
  for (const id of Object.keys(IMAGE_IDS)) state[id] = files.has(id) ? 'idle' : 'placeholder';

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
        if (!img.naturalWidth || !img.naturalHeight) { state[id] = 'placeholder'; return; }
        state[id] = 'loaded';
        loaded.set(id, img);
      };
      img.onerror = () => { pending.delete(id); state[id] = 'placeholder'; };
      img.src = base + file;
    }
  }

  return {
    load,
    get: (id) => loaded.get(id) || null,
    /** The manifest's facts about a picture (see the top of this file); defaults when it says nothing. */
    meta: (id) => metas.get(id) || NO_META,
    colors: Object.freeze(colors),
    status: () => ({ ...state }),
    dispose() {
      disposed = true;
      for (const img of pending.values()) { img.onload = null; img.onerror = null; img.src = ''; }
      pending.clear();
      loaded.clear();
    },
  };
}
