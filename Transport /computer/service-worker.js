const CACHE_NAME = "ride-gambia-shell-v11";
const APP_SHELL = [
  "/",
  "/welcome.html",
  "/welcome.css",
  "/welcome.js",
  "/c.html",
  "/c.css",
  "/c.js",
  "/tracking.html",
  "/tracking.css",
  "/tracking.js",
  "/auth.css",
  "/login.html",
  "/login.js",
  "/register.html",
  "/register.js",
  "/driver.html",
  "/driver.js",
  "/dashboard.html",
  "/dashboard.js",
  "/manifest.webmanifest",
  "/pwa.css",
  "/pwa.js",
  "/offline.html",
  "/icons/ride-gambia-car-192.png",
  "/icons/ride-gambia-car-512.png",
  "/icons/ride-gambia-car-apple-touch.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys
        .filter((key) => key.startsWith("ride-gambia-shell-") && key !== CACHE_NAME)
        .map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (
    request.method !== "GET" ||
    url.origin !== self.location.origin ||
    url.pathname === "/api" ||
    url.pathname.startsWith("/api/")
  ) {
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response.ok) {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(request, response.clone()).catch((error) => {
            console.error("Navigation cache update failed:", error.message);
          });
        }
        return response;
      } catch {
        return await caches.match("/offline.html") || await caches.match(request);
      }
    })());
    return;
  }

  if (!APP_SHELL.includes(url.pathname)) return;
  event.respondWith((async () => {
    const cached = await caches.match(request);
    if (cached) return cached;

    try {
      const response = await fetch(request);
      if (response.ok) {
        const cache = await caches.open(CACHE_NAME);
        await cache.put(request, response.clone()).catch((error) => {
          console.error("App shell cache update failed:", error.message);
        });
      }
      return response;
    } catch (error) {
      console.error("App shell request failed:", error.message);
      return Response.error();
    }
  })());
});
