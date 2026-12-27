const CACHE_NAME = 'casa-em-dia-v20';
const APP_SHELL = [
  './',
  './index.html',
  './casa-em-dia.html',
  './app.js',
  './analytics.mjs',
  './monthly-carry.mjs',
  './month-report.mjs',
  './card-statement.mjs',
  './card-merchant-rules.mjs',
  './smart-classify.mjs',
  './backup.mjs',
  './supabase-config.js',
  './manifest.webmanifest',
  './icone_casa_em_dia.png',
  './icon.svg',
  './icone_casa_em_dia-192.png',
  './icone_casa_em_dia-512.png',
  './icone_casa_em_dia-maskable-512.png',
  './icone_casa_em_dia-apple-touch.png'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(key => key.startsWith('casa-em-dia-') && key !== CACHE_NAME)
          .map(key => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET' || new URL(event.request.url).origin !== self.location.origin) {
    return;
  }

  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request).catch(async () =>
          (await caches.match(event.request)) ||
          caches.match('./casa-em-dia.html')
      )
    );
    return;
  }

  if (event.request.destination === 'script') {
    event.respondWith(
      fetch(event.request)
        .then(async response => {
          if (response.ok) {
            const cache = await caches.open(CACHE_NAME);
            await cache.put(event.request, response.clone());
          }
          return response;
        })
        .catch(async error => {
          const cached = await caches.match(event.request);
          if (cached) return cached;
          throw error;
        })
    );
    return;
  }

  event.respondWith(
    caches.match(event.request).then(cached => cached || fetch(event.request))
  );
});

self.addEventListener('push', event => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data?.text?.() ?? '' };
  }

  const title = data.title || 'Casa em Dia';
  const options = {
    body: data.body || 'Abra o Casa em Dia para conferir as contas da casa.',
    icon: './icone_casa_em_dia-192.png',
    badge: './icone_casa_em_dia-192.png',
    tag: data.tag || 'casa-em-dia',
    renotify: false,
    data: { url: data.url || './casa-em-dia.html' },
    vibrate: [80, 40, 80]
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target = event.notification.data?.url || './casa-em-dia.html';
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      if (client.url.includes('casa-em-dia') && 'focus' in client) return client.focus();
    }
    return self.clients.openWindow(target);
  })());
});
