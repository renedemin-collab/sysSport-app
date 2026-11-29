// me ist umgezogen nach /me/. Dieser Service Worker meldet sich ab und leitet weiter.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => {
  e.waitUntil(self.registration.unregister()
    .then(() => self.clients.matchAll()).then(cs => cs.forEach(c => c.navigate("https://renedemin-collab.github.io/Me/"))));
});
