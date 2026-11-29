const CACHE_NAME = "anime-donghua-v4";
const STATIC_ASSETS = [
  "/icon.svg",
];

// Install event: Pre-cache static assets only
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(STATIC_ASSETS).catch((err) => {
        console.warn("ServiceWorker pre-caching non-fatal warning:", err);
      });
    })
  );
  self.skipWaiting();
});

// Activate event: Clean old caches (including v1 stale page cache)
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            return caches.delete(key);
          }
        })
      );
    })
  );
  self.clients.claim();
});

// Fetch event:
// - Never intercept cross-origin requests (video embeds, posters, CDNs) or API/Next RSC calls!
// - Cache immutable `/_next/static/*` assets cache-first for fast mobile loads.
// - Use network-first (without overhead on dynamic RSC streams) for HTML navigation.
self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;

  const url = new URL(event.request.url);

  // Only handle same-origin requests
  if (url.origin !== self.location.origin) return;

  // Never intercept API routes, admin routes, or Next.js RSC flight requests (`?_rsc=...`)
  if (
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/admin") ||
    url.searchParams.has("_rsc") ||
    event.request.headers.get("RSC") === "1"
  ) {
    return;
  }

  // Cache-first for hashed Next.js static chunks & icons
  if (
    url.pathname.startsWith("/_next/static/") ||
    url.pathname === "/icon.svg"
  ) {
    event.respondWith(
      caches.match(event.request).then((cached) => {
        if (cached) return cached;
        return fetch(event.request).then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const copy = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
          }
          return networkResponse;
        });
      })
    );
    return;
  }

  // Network-first with offline fallback for page navigations only (bypass browser HTTP cache so branding updates are instant!)
  if (event.request.mode === "navigate") {
    event.respondWith(
      fetch(event.request, { cache: "no-store" }).catch(() =>
        caches.match(event.request).then((cached) => cached || caches.match("/"))
      )
    );
  }
});
