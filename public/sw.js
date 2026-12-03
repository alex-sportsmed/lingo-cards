// Оболочка приложения: сеть в приоритете, при отсутствии сети — кэш. Запросы к Supabase не кэшируются.
const CACHE = "lingo-shell-v7";
const SHELL = ["/", "/index.html", "/admin.html", "/app.css", "/config.js", "/strings.js", "/api.js", "/app.js", "/admin.js",
  "/core/audio.js", "/core/markup.js", "/core/normalize.js", "/core/sm2.js", "/core/answers.js", "/core/import.js", "/vendor/supabase.js", "/manifest.webmanifest"];
self.addEventListener("install", e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL).catch(() => {})).then(() => self.skipWaiting())); });
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin || u.pathname.startsWith("/api/")) return;
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request).then(m => m || caches.match("/index.html"))));
});
