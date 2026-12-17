import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

const index = new URL('../dist/index.html', import.meta.url);
const html = await readFile(index, 'utf8');
const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="(\/_expo\/[^"]+)"/g)].map((match) => match[1]);
if (!scripts.length) throw new Error('Expo web bundle was not found.');

const registration = '<script>if ("serviceWorker" in navigator) navigator.serviceWorker.register("/offline.js").catch(console.warn);</script>';
await writeFile(index, html.replace('</body>', registration + '</body>'));

const version = createHash('sha256').update(html).digest('hex').slice(0, 16);
const worker = `
const cacheName = ${JSON.stringify(`habit-shell-${version}`)};
const assets = ${JSON.stringify(['/', ...scripts])};

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(cacheName).then((cache) => cache.addAll(assets)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(
    keys.filter((key) => key.startsWith('habit-shell-') && key !== cacheName)
      .map((key) => caches.delete(key))
  )).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (event.request.mode === 'navigate' && url.pathname === '/') {
    event.respondWith(fetch(event.request).catch(() => caches.open(cacheName).then((cache) => cache.match('/'))));
  } else if (assets.includes(url.pathname)) {
    event.respondWith(caches.open(cacheName).then((cache) => cache.match(url.pathname))
      .then((response) => response || fetch(event.request)));
  }
});
`;
await writeFile(new URL('../dist/offline.js', import.meta.url), worker);
