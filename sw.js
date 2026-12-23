/* 메모 앱: 푸시 받기 + 오프라인에서도 앱 열기 */
const CACHE = 'memo-shell-v1';
const SHELL = ['./', './index.html', './app.js', './fb.bundle.js', './manifest.webmanifest', './icons/icon-192.png', './icons/apple-touch-icon.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).catch(() => {}).then(() => self.skipWaiting()));
});
// 같은 주소에 다른 앱(할일·캘린더)도 있으니 메모 앱 것만 정리
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('memo-shell-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || !req.url.startsWith(self.registration.scope)) return;
  e.respondWith(fetch(req).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
    return res;
  }).catch(() => caches.open(CACHE).then(c => c.match(req, { ignoreSearch: true })).then(r => r || (req.mode === 'navigate' ? caches.match('./index.html') : Response.error()))));
});

self.addEventListener('push', e => {
  let d = {};
  try { d = (e.data && e.data.json().data) || {}; } catch (x) {}
  e.waitUntil(self.registration.showNotification(d.title || '새 메모', {
    body: d.body || '', icon: './icons/icon-192.png', tag: 'memo-' + (d.id || 'new'), data: { id: d.id || '', link: d.link || self.registration.scope }
  }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const d = e.notification.data || {};
  const link = d.link || self.registration.scope;
  const base = link.split('#')[0];
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const c = list.find(w => w.url.startsWith(base));
    if (!c) return self.clients.openWindow(link);
    c.postMessage({ type: 'open-memo', id: d.id });
    return c.focus();
  }));
});
