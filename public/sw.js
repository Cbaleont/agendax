// Service worker: guarda una copia de la app para que abra aunque no haya internet.
// Estrategia "primero la red": si hay conexión usa la versión más nueva,
// y si no la hay, usa la copia guardada.

const CACHE = 'agendax-v35';
const ASSETS = [
  './', 'index.html', 'css/styles.css', 'js/app.js', 'js/sync.js', 'js/install.js', 'manifest.json',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
  'icons/ui/grupo.svg', 'icons/ui/proyecto.svg', 'icons/ui/tarea.svg', 'icons/ui/check.svg', 'icons/corex-c.webp',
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
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/')) return;   // los datos de tu cuenta nunca se guardan en la copia
  e.respondWith(
    // no-cache: siempre pregunta al servidor si hay versión nueva (no usa una copia vieja del navegador)
    fetch(e.request, { cache: 'no-cache' })
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request).then((r) => r || caches.match('index.html'))));
});

// Cuando tocas una notificación (o sus botones Completar / Posponer)
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const taskId = e.notification.data?.taskId;
  const action = e.action || 'open';
  // "Unirse": abre la reunión directamente (solo enlaces https)
  const joinUrl = e.notification.data?.joinUrl;
  if (action === 'join' && typeof joinUrl === 'string' && joinUrl.startsWith('https://')) {
    e.waitUntil(self.clients.openWindow(joinUrl));
    return;
  }

  e.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (windows.length) {
      // La app ya está abierta: le avisamos qué botón tocaste y la traemos al frente
      const client = windows[0];
      client.postMessage({ type: 'reminder-action', action, taskId });
      if ('focus' in client) await client.focus();
      return;
    }
    // La app está cerrada: la abrimos indicando la tarea y la acción
    const url = new URL('./', self.registration.scope);
    if (taskId) {
      url.searchParams.set('task', taskId);
      url.searchParams.set('action', action);
    }
    await self.clients.openWindow(url.href);
  })());
});
