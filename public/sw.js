// 让“添加到桌面 / 主屏幕”的 jr-agent 在本机服务没开时，显示一页“怎么启动”，而不是浏览器的报错页。
// 只管打开页面这一种请求；接口和静态文件一律直接走网络，不缓存（数据都在本机，缓存只会显示旧的）。
const CACHE = 'jot-shell-v1';
const OFFLINE = '/offline.html';

self.addEventListener('install', (ev) => {
  ev.waitUntil(caches.open(CACHE).then((c) => c.addAll([OFFLINE, '/icons/favicon-32.png'])).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (ev) => {
  ev.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (ev) => {
  if (ev.request.mode !== 'navigate') return;
  ev.respondWith(fetch(ev.request).catch(() => caches.match(OFFLINE)));
});
