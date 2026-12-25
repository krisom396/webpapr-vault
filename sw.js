// Keeps the page on the phone, so it opens without internet. It never sees a file or a code: the part after # is not sent to anyone.
const N = 'vault-67528d3f9af4239a', L = ['./', 'index.html', 'vault.css', 'w.css', 'w.js', 'qrcode.js', 'vault.js', 'locks.js', 'link.js', 'move.js', 'keep.js', 'read.js', 'disk.js', 'icon.png', 'app.webmanifest'];
addEventListener('install', (e) => e.waitUntil(caches.open(N).then((c) => c.addAll(L.map((u) => new Request(u, { cache: 'reload' })))).then(() => skipWaiting())));
addEventListener('activate', (e) => e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((x) => x.startsWith('vault-') && x !== N).map((x) => caches.delete(x)))).then(() => clients.claim())));
addEventListener('fetch', (e) => { if (e.request.method === 'GET' && new URL(e.request.url).origin === location.origin) e.respondWith(caches.open(N).then((c) => c.match(e.request, { ignoreSearch: true })).then((r) => r || fetch(e.request))); });
