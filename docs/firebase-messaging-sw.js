// Service worker de avisos (Firebase Cloud Messaging).
// Muestra las notificaciones cuando la app está cerrada.
// No necesitas editar este archivo.
importScripts('config.js');
importScripts('https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging-compat.js');

firebase.initializeApp(self.SECRETARIA_CONFIG.firebase);
firebase.messaging();

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
