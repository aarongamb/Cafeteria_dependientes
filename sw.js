/* sw.js — Permite que la app abra y funcione sin internet.
   Estrategia: muestra enseguida lo guardado y, si hay internet, se actualiza en segundo plano
   Al detectar una versión nueva, la app avisa con un botón “Actualizar”.
   Importante: todo se pide saltándose la copia temporal del navegador (cache 'reload' / 'no-cache'),
   porque GitHub Pages deja guardadas las copias 10 minutos y así se instalaban archivos viejos. */

const CACHE = 'cafeteria-dep-v10';
const ARCHIVOS = ['./', './index.html', './app.js', './db.js', './voz.js', './manifest.json', './icon.svg'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => Promise.all(ARCHIVOS.map(u => fetch(u, { cache: 'reload' }).then(r => { if (!r.ok) throw new Error(u); return c.put(u, r); })))));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  // primero toma el control (así la versión vieja ya no vuelve a crear su copia) y luego borra las copias viejas
  e.waitUntil(
    self.clients.claim()
      .then(() => caches.keys())
      .then(claves => Promise.all(claves.filter(k => k !== CACHE).map(k => caches.delete(k))))
  );
});

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    caches.open(CACHE).then(async cache => {
      const guardado = await cache.match(e.request);
      const red = fetch(e.request, { cache: 'no-cache' })
        .then(r => { if (r && r.ok) cache.put(e.request, r.clone()); return r; })
        .catch(() => null);
      return guardado || (await red) || new Response('Sin conexión', { status: 503 });
    })
  );
});
