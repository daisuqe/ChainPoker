/* Chain Poker — © 2026 daisuqe. All rights reserved.
   オフラインでも遊べるようにするための Service Worker。
   ・どのファイルも「ネット優先」：つながれば毎回最新を取って保存し直し、取れないときだけ保存した版を返す
   ・?v= などが付いていても、保存した版を見つけられるようにする
   ・ランキングのサーバー（別のドメイン）には手を出さない */
const CACHE = 'chainpoker-v2';
const ASSETS = ['./', 'index.html', 'manifest.webmanifest', 'montserrat-bold.woff2', 'montserrat-black.woff2', 'montserrat-x.woff2', 'favicon-16.png', 'apple-touch-icon.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

// ネットが遅いときは、この時間で保存した版に切り替える
const timeout = (p, ms) => new Promise((ok, ng) => { const t = setTimeout(() => ng(new Error('timeout')), ms); p.then(r => { clearTimeout(t); ok(r); }, e => { clearTimeout(t); ng(e); }); });

self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  const page = req.mode === 'navigate';
  e.respondWith(timeout(fetch(req), page ? 4000 : 8000).then(res => {
    if (res && res.ok) {
      const copy = res.clone();
      // ページは index.html として保存（?xx= 付きで開いても、オフラインで同じものを返せるように）
      caches.open(CACHE).then(c => c.put(page ? 'index.html' : url.origin + url.pathname, copy));
    }
    return res;
  }).catch(() => caches.match(page ? 'index.html' : req, { ignoreSearch: true })
    .then(r => r || (page ? caches.match('./') : undefined))
    .then(r => r || Response.error())));
});
