// アプリの裏方。圏外でも前回の内容を表示し、朝の通知を受け取る。
const CACHE = "brief-v1";
const SHELL = ["./", "app.css", "app.js", "manifest.webmanifest", "icons/icon-192.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// いつも最新を取りに行き、取れないときだけ保存しておいたものを使う。
// 音声は大きく、途中から読む取り方もするので、ここでは扱わない（ブラウザに任せる）。
self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== location.origin) return;
  if (/\.(mp3|wav)$/.test(url.pathname) || request.headers.has("range")) return;

  const key = url.origin + url.pathname; // ?openExternalBrowser=1 などが付いても同じページとして扱う
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      try {
        const res = await fetch(request);
        if (res.ok) event.waitUntil(cache.put(key, res.clone()));
        return res;
      } catch (error) {
        const saved = await cache.match(key);
        if (saved) return saved;
        throw error;
      }
    })(),
  );
});

self.addEventListener("push", (event) => {
  let message = {};
  try { message = event.data.json(); } catch {}
  event.waitUntil(
    self.registration.showNotification(message.title || "モーニングブリーフ", {
      body: message.body || "今朝のニュースが届きました。",
      icon: "icons/icon-192.png",
      badge: "icons/badge-96.png",
      tag: "morning-brief",
      renotify: true,
      data: { url: message.url || "./" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data.url, self.registration.scope).href;
  event.waitUntil(
    (async () => {
      if (url.startsWith(self.registration.scope)) {
        const [open] = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
        if (open) {
          open.postMessage("refresh");
          return open.focus();
        }
      }
      return self.clients.openWindow(url);
    })(),
  );
});
