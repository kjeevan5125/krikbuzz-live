/* Krikbuzz Live service worker: opens offline with the last scorecard, and shows wicket alerts. */
const CACHE = 'krikbuzz-v1';

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const page = await fetch('/', { cache: 'reload' });
    const html = await page.clone().text();
    await cache.put('/', page);
    // Read the built page to find the files it needs, so the first visit is enough to work offline.
    const files = [...html.matchAll(/(?:src|href)="(\/(?:assets\/)?[^"]+\.(?:js|css|svg|png|webmanifest))"/g)].map((m) => m[1]);
    for (const file of new Set(files)) {
      const res = await fetch(file);
      if (!res.ok) continue;
      await cache.put(file, res.clone());
      if (file.endsWith('.css')) {
        const css = await res.text();
        const fonts = [...css.matchAll(/url\(["']?(\/assets\/[^"')]*latin-wght[^"')]*)/g)].map((m) => m[1]).filter((f) => !f.includes('latin-ext'));
        await Promise.all(fonts.map((f) => cache.add(f).catch(() => {})));
      }
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).then((res) => {
      const copy = res.clone();
      if (res.ok) caches.open(CACHE).then((c) => c.put('/', copy));
      return res;
    }).catch(() => caches.match('/')));
  } else if (url.pathname.startsWith('/assets/')) {
    event.respondWith(caches.match(request).then((hit) => hit || fetch(request).then((res) => {
      const copy = res.clone();
      if (res.ok) caches.open(CACHE).then((c) => c.put(request, copy));
      return res;
    })));
  } else if (/^\/api\/matches(\/[\w-]+\/summaries)?$/.test(url.pathname)) {
    // Fresh when online, last known when not. A single match is left out on purpose: the page
    // keeps its own timestamped copy, and must know that it is offline to label it as saved.
    event.respondWith(fetch(request).then((res) => {
      const copy = res.clone();
      if (res.ok) caches.open(CACHE).then((c) => c.put(url.pathname, copy));
      return res;
    }).catch(async () => (await caches.match(url.pathname)) || Response.error()));
  } else if (!url.pathname.startsWith('/api/')) {
    event.respondWith(fetch(request).catch(async () => (await caches.match(request)) || Response.error()));
  }
});

self.addEventListener('push', (event) => {
  const data = event.data ? event.data.json() : { title: 'Wicket!', body: '', url: '/match/demo' };
  // One tag, so a new wicket replaces the last alert instead of piling up.
  event.waitUntil(self.registration.showNotification(data.title, { body: data.body, icon: '/icon-192.png', badge: '/icon-192.png', tag: 'wicket', renotify: true, data: { url: data.url } }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const url = event.notification.data.url;
    for (const client of await self.clients.matchAll({ type: 'window' })) if (new URL(client.url).pathname === url) return client.focus();
    return self.clients.openWindow(url);
  })());
});
