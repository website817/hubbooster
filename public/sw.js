const CACHE = 'hubbooster-shell-v1';
self.addEventListener('install', e => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil((async()=>{
  const keys = await caches.keys();
  await Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)));
  await self.clients.claim();
})()));
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== self.location.origin ||
      u.pathname.startsWith('/api/') || u.pathname.includes('pesapal')) return;
  if (r.mode === 'navigate') {
    e.respondWith((async()=>{
      try {
        const response = await fetch(r);
        if (response.ok && response.type === 'basic') {
          const c = await caches.open(CACHE);
          c.put(r, response.clone());
        }
        return response;
      } catch {
        const c = await caches.open(CACHE);
        return await c.match(r) || await c.match('/') ||
          new Response('Hubbooster is offline. Reconnect to use orders, login and payments.', {
            headers: {'Content-Type':'text/plain'}, status: 503
          });
      }
    })());
    return;
  }
  e.respondWith((async()=>{
    const c = await caches.open(CACHE);
    const saved = await c.match(r);
    if (saved) return saved;
    try {
      const response = await fetch(r);
      if (response.ok && response.type === 'basic') c.put(r, response.clone());
      return response;
    } catch {
      return new Response('Offline', {status: 503});
    }
  })());
});
