// Keeps a copy of the console on this device, so it plays with the internet off.
//
// One file, two addresses: the console page registers it as sw.js?role=console, the games address (the
// sealed frame) as sw.js?role=games. Each keeps only its own half of the list in offline.json.
//
//   - Public build (STAMP is a version): the kept copy answers first, so the console starts with no network
//     at all. A new build has a new STAMP, which makes the browser install this worker afresh; it fetches the
//     new files and then drops the old copy.
//   - Development (STAMP is "dev"): the server answers first, so an edit shows on reload; the kept copy
//     answers only when the server cannot be reached.
//
// Nothing is ever sent from here, and nothing is fetched from any other address.
const STAMP = 'a38b30f270162c10';
const ROLE = new URL(self.location.href).searchParams.get('role') === 'games' ? 'games' : 'console';
const KEEP_FIRST = STAMP !== 'dev';
const CACHE = `motion-console-${ROLE}-${STAMP}`;
const DONE = new URL('./__offline-copy-complete__', self.location.href).href;
const NETWORK_WAIT_MS = 2500;

async function keepEverything() {
  const response = await fetch('./offline.json', { cache: 'no-store' });
  if (!response.ok) throw new Error('no file list');
  const list = await response.json();
  const cache = await caches.open(CACHE);
  const marker = await cache.match(DONE);
  if (marker && (await marker.text()) === list.version) return list.version;
  const files = list[ROLE] || [];
  for (let i = 0; i < files.length; i += 6) {
    await Promise.all(files.slice(i, i + 6).map(async (rel) => {
      const url = new URL(rel === 'index.html' ? './' : `./${rel}`, self.location.href).href;
      const got = await fetch(url, { cache: 'no-cache' });
      if (!got.ok) throw new Error(`${rel}: ${got.status}`);
      await cache.put(url, got);
    }));
  }
  await cache.put(DONE, new Response(list.version));
  return list.version;
}

async function tell(message) {
  for (const client of await self.clients.matchAll({ includeUncontrolled: true })) client.postMessage({ tag: 'motion-console-offline', role: ROLE, ...message });
}

let keeping = null;
function keep() {
  if (!keeping) {
    keeping = keepEverything()
      .then((version) => { tell({ ready: true, version }); return true; }, () => { tell({ ready: false }); return false; })
      .finally(() => { keeping = null; });
  }
  return keeping;
}

self.addEventListener('install', (event) => {
  // A public build must have its whole copy before it takes over; in development a partial copy is fine.
  event.waitUntil(KEEP_FIRST ? keepEverything() : keep());
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith(`motion-console-${ROLE}-`) && name !== CACHE) await caches.delete(name);
    }
    await self.clients.claim();
    if (KEEP_FIRST) tell({ ready: true, version: STAMP });
  })());
});

self.addEventListener('message', (event) => {
  if (!event.data || event.data.tag !== 'motion-console-offline') return;
  event.waitUntil((async () => {
    const marker = await (await caches.open(CACHE)).match(DONE);
    if (marker) event.source.postMessage({ tag: 'motion-console-offline', role: ROLE, ready: true, version: await marker.text() });
    else keep();
  })());
});

const keyOf = (request) => {
  const url = new URL(request.url);
  url.search = '';
  url.hash = '';
  if (url.pathname.endsWith('/index.html')) url.pathname = url.pathname.slice(0, -'index.html'.length);
  return url.href;
};

async function fromNetwork(request, cache, key) {
  const response = await fetch(request, KEEP_FIRST ? undefined : { cache: 'no-cache' });
  if (response.ok && response.type === 'basic') cache.put(key, response.clone());
  return response;
}

async function answer(request) {
  const cache = await caches.open(CACHE);
  const key = keyOf(request);
  const kept = await cache.match(key);
  if (KEEP_FIRST) return kept || fromNetwork(request, cache, key);
  if (!kept) return fromNetwork(request, cache, key);
  // Development: the server first, but never wait long for it when a kept copy exists.
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(kept), NETWORK_WAIT_MS);
    fromNetwork(request, cache, key).then(
      (response) => { clearTimeout(timer); resolve(response.ok ? response : kept); },
      () => { clearTimeout(timer); resolve(kept); },
    );
  });
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;       // nothing else is ours
  if (request.headers.has('range') || url.pathname.endsWith('/offline.json') || url.pathname.endsWith('/sw.js')) return;
  if (!KEEP_FIRST && request.mode === 'navigate') keep();                              // development: refresh the copy when the list changed
  event.respondWith(answer(request));
});
