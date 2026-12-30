const CACHE = "raglan-stableford-v2";
const SHELL = [
  "/",
  "/index.html",
  "/manifest.webmanifest",
  "/icon-192.png",
  "/icon-512.png",
  "/apple-touch-icon.png",
  "/favicon-32.png",
];

function cacheable(response) {
  return response && response.ok && response.status === 200 && response.type === "basic";
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then(async (cache) => {
        await cache.addAll(SHELL.map((path) => new Request(path, { cache: "reload" })));
        // Keep the current build available for offline use.
        try {
          const page = await cache.match("/index.html");
          if (page) {
            const html = await page.text();
            const assets = [
              ...new Set(
                [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((match) => match[1]),
              ),
            ];
            await Promise.all(
              assets.map(async (path) => {
                try {
                  const response = await fetch(path, { cache: "no-cache" });
                  if (cacheable(response)) await cache.put(path, response);
                } catch {
                  // Assets can also be cached when they are requested later.
                }
              }),
            );
          }
        } catch {
          // The shell itself is already cached.
        }
      })
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith("raglan-stableford-") && key !== CACHE)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

async function save(request, response) {
  if (!cacheable(response)) return;
  const cache = await caches.open(CACHE);
  await cache.put(request, response.clone());
}

async function cachedPage() {
  const cache = await caches.open(CACHE);
  return (await cache.match("/index.html")) || (await cache.match("/"));
}

async function networkFirst(event, isPage) {
  const request = event.request;
  try {
    const response = await fetch(request.url, {
      method: "GET",
      credentials: "same-origin",
      cache: isPage && request.cache === "no-store" ? "no-store" : "no-cache",
      redirect: "follow",
    });
    if (cacheable(response)) {
      const type = response.headers.get("content-type") || "";
      if (isPage) {
        if (type.includes("text/html") && !response.redirected) {
          const cache = await caches.open(CACHE);
          await cache.put("/index.html", response.clone());
        }
      } else {
        await save(request, response);
      }
    } else if (isPage && response.status >= 500) {
      return (await cachedPage()) || response;
    }
    return response;
  } catch (error) {
    const cache = await caches.open(CACHE);
    const hit = isPage ? await cachedPage() : await cache.match(request);
    if (hit) return hit;
    throw error;
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  const liveData =
    url.hostname.includes("google") ||
    url.hostname.includes("googleusercontent") ||
    url.pathname.startsWith("/api/");

  if (liveData) {
    event.respondWith(fetch(request, { cache: "no-store" }));
    return;
  }

  if (url.origin !== self.location.origin) return;

  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(
      (async () => {
        try {
          const cache = await caches.open(CACHE);
          const hit = await cache.match(request);
          if (hit && cacheable(hit)) return hit;
          const response = await fetch(request);
          if (cacheable(response)) {
            try {
              await cache.put(request, response.clone());
            } catch {
              // Serving the response is still fine if storage fails.
            }
          }
          return response;
        } catch {
          return fetch(request);
        }
      })(),
    );
    return;
  }

  const isPage =
    request.mode === "navigate" || url.pathname === "/" || url.pathname === "/index.html";
  event.respondWith(networkFirst(event, isPage));
});
