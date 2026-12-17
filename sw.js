// 인터넷이 없어도 앱이 열리도록 파일을 폰에 저장해 둡니다. 파일을 고치면 VERSION을 올립니다.
const VERSION = 'v0.6-4';
const FILES = ['./', 'index.html', 'app.css', 'app.js', 'dim.js', 'backup.js', 'drive.js', 'lib/pdf.min.js', 'lib/pdf.worker.min.js', 'lib/pdf-lib.min.js',
  'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'test.html'];
// 브라우저가 들고 있는 옛 파일(최대 10분)을 쓰지 않고 항상 서버에서 새로 받음
self.addEventListener('install', e => { e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' }))))); self.skipWaiting(); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
// 인터넷이 되면 새 파일을 받아 쓰고, 안 되면 저장해 둔 파일을 씁니다.
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request.url, { cache: 'no-cache' }).then(r => {
    if (r.ok) { const copy = r.clone(); caches.open(VERSION).then(c => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html'))));
});
