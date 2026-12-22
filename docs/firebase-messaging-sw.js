// Service worker de la app: avisos (Firebase Cloud Messaging) + funcionar sin señal.
// No necesitas editar este archivo. Si cambias algo grande en la app, sube el número de VERSION.
const VERSION = 'secretaria-v2';
const SHELL = ['./', 'index.html', 'config.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png'];
const FB = ['firebase-app.js', 'firebase-auth.js', 'firebase-firestore.js', 'firebase-messaging.js']
  .map(f => 'https://www.gstatic.com/firebasejs/10.12.2/' + f);

importScripts('config.js');
importScripts('https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging-compat.js');
firebase.initializeApp(self.SECRETARIA_CONFIG.firebase);
firebase.messaging();

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => Promise.all([...SHELL, ...FB].map(u => c.add(u).catch(() => null)))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('secretaria-') && k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

// La app abre al tiro desde lo guardado; si hay internet, se actualiza por detrás.
self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET') return;
  const own = url.origin === location.origin, fb = url.href.startsWith('https://www.gstatic.com/firebasejs/');
  if (!own && !fb && !url.hostname.endsWith('cdn.shopify.com')) return; // Firestore, worker, etc.: directo a la red
  if (fb || url.hostname.endsWith('cdn.shopify.com')) {
    // librerías e imágenes de ejercicios: primero lo guardado
    e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(res => {
      if (res.ok || res.type === 'opaque') { const cp = res.clone(); caches.open(VERSION).then(c => c.put(req, cp)); }
      return res;
    })));
    return;
  }
  // archivos de la app: red con tiempo límite, si no, lo guardado
  const key = req.mode === 'navigate' ? 'index.html' : req;
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const cached = await cache.match(key, {ignoreSearch: true});
    const net = fetch(req).then(res => { if (res.ok) cache.put(key, res.clone()); return res; }).catch(() => null);
    if (cached) { e.waitUntil(net); return Promise.race([net.then(r => r || cached), new Promise(r => setTimeout(() => r(cached), 2500))]); }
    return (await net) || new Response('Sin conexión', {status: 503});
  })());
});
