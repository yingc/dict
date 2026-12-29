/* 离线缓存：应用外壳全部缓存到本机，之后无需网络 */
const CACHE = 'suishen-dict-v1';
const FILES = ['./', 'index.html', 'mdx.js', 'manifest.webmanifest', 'icon-180.png', 'icon-512.png'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(FILES); }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (ks) {
    return Promise.all(ks.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
self.addEventListener('fetch', function (e) {
  const r = e.request;
  if (r.method !== 'GET' || new URL(r.url).origin !== location.origin) return;
  e.respondWith(caches.open(CACHE).then(function (c) {
    return c.match(r, { ignoreSearch: true }).then(function (hit) {
      const net = fetch(r).then(function (res) {
        if (hit && res && res.ok) c.put(r, res.clone());   // 只更新应用自身的文件
        return res;
      });
      if (hit) { net.catch(function () {}); return hit; }
      return net.catch(function () { return c.match('index.html'); });
    });
  }));
});
