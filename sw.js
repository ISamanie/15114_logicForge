const CACHE = 'logicforge-oscilloscope-v16';
const assets = ['./index.html', './style.css', './app.js', './engine.js', './board.js', './circuits.js', './storage.js', './icons.js', './simulator.worker.js', './waveform-csv.js', './favicon.svg', './fonts/PressStart2P-Regular.ttf', './fonts/OFL-PressStart2P.txt', './blueprints/catalog.json'];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(assets.map(path => new Request(path, { cache: 'reload' })));
    const catalog = await (await cache.match('./blueprints/catalog.json')).json();
    await cache.addAll(catalog.map(item => new Request(`./blueprints/${item.moduleId}.json`, { cache: 'reload' })));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET' || new URL(event.request.url).origin !== self.location.origin) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try { return await fetch(event.request); }
    catch {
      const scope = new URL(self.registration.scope);
      const path = new URL(event.request.url).pathname;
      if (event.request.mode === 'navigate' && path === scope.pathname) return cache.match('./index.html');
      return await cache.match(event.request, { ignoreSearch: true }) || Response.error();
    }
  })());
});
