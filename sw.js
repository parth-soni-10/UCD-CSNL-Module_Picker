// CSNL Module Picker service worker - offline support.
//
// Strategy:
//   • Page documents (a navigation): network first, cache only when offline.
//     A returning visitor always gets the deployed HTML, never last deploy's.
//   • Assets (CSS/JS/fonts/icons/manifest): cache first - instant - with a
//     background refresh that bypasses the browser's own copy.
//   • Function endpoints (/.netlify/functions/*): network-only. Timetable and
//     assessment data must be live; when offline the app degrades to its
//     localStorage caches.
//   • Never cache POSTs or non-GET requests.
//
// Versioning. The page names the shell: index.html loads `app.js?v=N`, and that
// N is the deploy's stamp. The cache is named after the `?v=` on this worker's
// own script URL, which app.js copies from the same tag. When a navigation
// arrives with a different stamp, the page is newer than this worker, so the
// shell is refilled from the same deploy before the page is answered. That is
// what stops a new page pairing with old CSS or JS (and the other way round):
// the shell cache is renamed with the page, not with the worker alone.
//
// Everything the shell reads is fetched with `cache: "reload"` or
// `cache: "no-cache"`, so a long HTTP cache on an asset can never hand this
// worker the bytes of a previous deploy - see _headers.

const VERSION = (() => {
  try {
    return new URL(self.location.href).searchParams.get("v") || "1";
  } catch {
    return "1";
  }
})();

let version = VERSION; // the shell stamp this worker is holding
let cacheName = `csnl-picker-v${version}`;

/** The offline shell for one version stamp. */
const shellUrls = (stamp) => [
  "/",
  "/index.html",
  `/app.js?v=${stamp}`,
  "/csnl-core.js",
  "/best-plan.js",
  "/styles.css",
  "/time-undo.css",
  "/time-undo.js",
  "/stepper.css",
  "/stepper.js",
  "/inline-menu.css",
  "/inline-menu.js",
  "/switch-mode.css",
  "/switch-mode.js",
  "/manifest.webmanifest",
  "/icon.svg",
  "/icon-192.png",
  "/icon-512.png",
  "/modules.json",
];

/** Fill a cache with one deploy's shell, ignoring any browser HTTP copy. */
async function fill(name, stamp) {
  const cache = await caches.open(name);
  await cache.addAll(shellUrls(stamp).map((url) => new Request(url, { cache: "reload" })));
  return cache;
}

/**
 * If the page was built by a newer deploy than this worker, swap the whole
 * shell over to it and return the cache that is now in use. The page and its
 * assets then come from one deploy, never two.
 */
async function syncShell(html) {
  const match = /app\.js\?v=([^"'&\s]+)/.exec(html || "");
  const stamp = match ? match[1] : "";
  if (!stamp || stamp === version) return caches.open(cacheName);
  const next = `csnl-picker-v${stamp}`;
  const cache = await fill(next, stamp);
  const keys = await caches.keys();
  await Promise.all(keys.filter((key) => key !== next).map((key) => caches.delete(key)));
  version = stamp;
  cacheName = next;
  return cache;
}

async function navigate(req, url) {
  const key = new Request(url.pathname); // every deep link shares the "/" entry
  try {
    // No browser cache for a page: this is the request that decides which
    // deploy the visitor sees.
    const res = await fetch(new Request(req, { cache: "no-cache" }));
    if (res && res.ok) {
      // A failed refill must never cost the visitor this page.
      const cache = await syncShell(await res.clone().text()).catch(() => caches.open(cacheName));
      await cache.put(key, res.clone());
    }
    return res;
  } catch {
    const cache = await caches.open(cacheName);
    return (
      (await cache.match(key)) ||
      (await cache.match("/index.html")) ||
      new Response("Offline", { status: 503, headers: { "Content-Type": "text/plain" } })
    );
  }
}

async function asset(req, url) {
  const cache = await caches.open(cacheName);
  const key = new Request(url.pathname + url.search);
  const cached = await cache.match(key);
  if (cached) {
    // Refresh the copy for the next load. `no-cache` revalidates past the
    // asset's long HTTP cache; without it the browser could keep answering
    // with the bytes of an old deploy.
    fetch(new Request(req.url, { cache: "no-cache" }))
      .then((res) => {
        if (res && res.ok) cache.put(key, res.clone());
      })
      .catch(() => {});
    return cached;
  }
  try {
    const res = await fetch(req);
    if (res && res.ok) cache.put(key, res.clone());
    return res;
  } catch {
    return new Response("Offline", { status: 503, headers: { "Content-Type": "text/plain" } });
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(fill(cacheName, version).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== cacheName).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (url.pathname.startsWith("/.netlify/functions/")) return; // always live

  event.respondWith(req.mode === "navigate" ? navigate(req, url) : asset(req, url));
});
