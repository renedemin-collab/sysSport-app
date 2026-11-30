// App shell cache. Data (Supabase) is never cached here.
const CACHE = "syssport-v48";
const SHELL = ["./", "index.html", "vendor/supabase.js",
  "fonts/patua-one-latin-400-normal.woff2", "fonts/outfit-latin-300-normal.woff2", "fonts/outfit-latin-400-normal.woff2",
  "fonts/outfit-latin-600-normal.woff2", "fonts/outfit-latin-800-normal.woff2", "icons/v2-icon-192.png"];
self.addEventListener("install", e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith("syssport-") && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin) return;
  // Network first so updates arrive immediately; cache as offline fallback.
  e.respondWith(fetch(e.request, { cache: "no-cache" }).then(r => {
    const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); return r;
  }).catch(() => caches.match(e.request).then(r => r || caches.match("index.html"))));
});

// Push notifications (chat)
self.addEventListener("push", e => {
  let d = {}; try { d = e.data ? e.data.json() : {}; } catch { d = { title: "sysSport", body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || "sysSport", {
    body: d.body || "", tag: d.tag, renotify: !!d.tag, icon: "icons/v2-icon-192.png", badge: "icons/v2-icon-192.png", data: { url: d.url || "./#chat" }
  }));
});
self.addEventListener("notificationclick", e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || "./#chat", self.registration.scope).href;
  e.waitUntil(clients.matchAll({ type: "window", includeUncontrolled: true }).then(list => {
    for (const c of list) { if ("focus" in c) { c.navigate(url); return c.focus(); } }
    return clients.openWindow(url);
  }));
});
