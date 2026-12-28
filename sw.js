// Keeps a copy of the page so it opens offline. Your data never passes through here.
const CACHE = 'slate-20';
const FILES = ['./', 'app.css', 'app.js', 'styles/material.css', 'styles/compact.css', 'styles/print.css', 'styles/terminal.css', 'styles/poster.css', 'styles/swiss.css', 'styles/eink.css', 'vendor/katex.min.js', 'vendor/katex.min.css', 'icons/pentagon.svg', 'manifest.webmanifest',
  'vendor/fonts/geist-latin-wght-normal.woff2',
  'vendor/fonts/KaTeX_Main-Regular.woff2', 'vendor/fonts/KaTeX_Math-Italic.woff2', 'vendor/fonts/KaTeX_Size1-Regular.woff2',
  'vendor/fonts/KaTeX_Size2-Regular.woff2', 'vendor/fonts/KaTeX_AMS-Regular.woff2'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request.mode === 'navigate' ? './' : e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request.mode === 'navigate' ? './' : e.request, { ignoreSearch: true })));
});
