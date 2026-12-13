/* Chain Poker — © 2026 daisuqe. All rights reserved.
   オフラインでも遊べるようにするための Service Worker。
   ・index.html は「ネット優先」：つながれば最新を取り、取れなければ保存しておいた版で開く
   ・フォントやアイコンは「保存優先」：保存したものを使い、なければ取りに行って保存する
   ・ランキングのサーバー（別のドメイン）には手を出さない */
const CACHE = 'chainpoker-v1';
const ASSETS = ['./', 'index.html', 'montserrat-bold.woff2', 'montserrat-black.woff2', 'montserrat-x.woff2', 'favicon-16.png', 'apple-touch-icon.png'];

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
  const page = req.mode === 'navigate' || url.pathname.endsWith('/') || url.pathname.endsWith('.html');
  if (page) {
    e.respondWith(timeout(fetch(req), 4000).then(res => {
      if (res && res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put('index.html', copy)); }
      return res;
    }).catch(() => caches.match('index.html').then(r => r || caches.match('./'))));
    return;
  }
  e.respondWith(caches.match(req, { ignoreSearch: true }).then(hit => hit || fetch(req).then(res => {
    if (res && res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
    return res;
  })));
});
