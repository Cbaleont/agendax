// Service worker: guarda una copia de la app para que abra aunque no haya internet.
// Estrategia "primero la red": si hay conexiÃ³n usa la versiÃ³n mÃ¡s nueva,
// y si no la hay, usa la copia guardada.

const CACHE = 'chronos-v5';
const ASSETS = [
  './', 'index.html', 'css/styles.css', 'js/app.js', 'manifest.json',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) =>
    Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request).then((r) => r || caches.match('index.html'))));
});

// Cuando tocas una notificaciÃ³n (o sus botones Completar / Posponer)
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const taskId = e.notification.data?.taskId;
  const action = e.action || 'open';

  e.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (windows.length) {
      // La app ya estÃ¡ abierta: le avisamos quÃ© botÃ³n tocaste y la traemos al frente
      const client = windows[0];
      client.postMessage({ type: 'reminder-action', action, taskId });
      if ('focus' in client) await client.focus();
      return;
    }
    // La app estÃ¡ cerrada: la abrimos indicando la tarea y la acciÃ³n
    const url = new URL('./', self.registration.scope);
    if (taskId) {
      url.searchParams.set('task', taskId);
      url.searchParams.set('action', action);
    }
    await self.clients.openWindow(url.href);
  })());
});
