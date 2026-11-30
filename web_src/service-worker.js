const cacheName = 'type2learn-static-v2';
const shell = [
  './index.html', './styles.css', './app.js', './state.js',
  './study-task.js', './cloud.js', './type2learn.svg', './favicon.ico',
  new URL('../data/dicts/word-books.json', self.location.href).href,
  new URL('../data/dicts/en/article/NCE_1.json', self.location.href).href,
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(shell)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(caches.open(cacheName).then(async cache => {
    try {
      const response = await fetch(request);
      if (response.ok) cache.put(request, response.clone());
      return response;
    } catch {
      return await cache.match(request) ?? Response.error();
    }
  }));
});
