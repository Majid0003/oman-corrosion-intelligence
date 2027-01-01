// Offline support: the whole interface is served from the device first, and the network only refreshes it.
// VERSION is a hash of the SHELL files. After changing any of them, run the tests: they print the new value.
const VERSION = "68d365a36a0c";

const SHELL_CACHE = `rasd-shell-${VERSION}`;
const DATA_CACHE = "rasd-data";
const TILE_CACHE = "rasd-tiles";
const MAX_TILES = 600;

const SHELL = [
  "index.html", "manifest.json", "css/style.css",
  "js/app.js", "js/branding.js", "js/cloud.js", "js/cmms.js", "js/decision.js", "js/dispatch.js", "js/engineering.js", "js/evidence.js", "js/field.js", "js/forecast.js", "js/i18n.js", "js/mission-engine.js", "js/mission.js", "js/offline.js", "js/passport.js", "js/planner.js", "js/plant.js", "js/scenario.js", "js/search.js", "js/telemetry.js", "js/twin3d.js", "js/vision.js",
  "icons/icon.svg", "icons/icon-maskable.svg", "icons/icon-192.png", "icons/icon-512.png", "icons/apple-touch-icon.png",
];
const DATA = ["data/latest_status.json", "data/regional_insights.json", "data/oman_corrosion_archive.csv"];
const FONTS = "https://unpkg.com/@fontsource/ibm-plex-sans-arabic@6.0.0";
const CDN = [
  "https://unpkg.com/maplibre-gl@5.24.2/dist/maplibre-gl.js",
  "https://unpkg.com/maplibre-gl@5.24.2/dist/maplibre-gl.css",
  "https://unpkg.com/@supabase/supabase-js@2.121.0/dist/umd/supabase.js",
  "https://unpkg.com/qrcode-generator@2.0.4/dist/qrcode.js",
  ...[400, 600].flatMap((weight) => [
    `${FONTS}/${weight}.css`,
    ...["arabic", "latin", "latin-ext", "extra"].map((subset) => `${FONTS}/files/ibm-plex-sans-arabic-${subset}-${weight}-normal.woff2`),
  ]),
];
const TILE_HOST = /^(?:[a-d]\.basemaps\.cartocdn\.com|server\.arcgisonline\.com)$/;
const MATCH = { ignoreSearch: true, ignoreVary: true };

// One failed download fails the whole installation, so an installed worker always has everything it needs.
async function precache() {
  const [shell, data] = await Promise.all([caches.open(SHELL_CACHE), caches.open(DATA_CACHE)]);
  await Promise.all([
    shell.addAll(SHELL.map((path) => new Request(path, { cache: "reload" }))),
    shell.addAll(CDN),
    data.addAll(DATA.map((path) => new Request(path, { cache: "no-cache" }))),
  ]);
}

async function removeOldCaches() {
  // The origin can host other sites, so only this app's caches are touched.
  const names = (await caches.keys()).filter((name) => name.startsWith("rasd-") && ![SHELL_CACHE, DATA_CACHE, TILE_CACHE].includes(name));
  await Promise.all(names.map((name) => caches.delete(name)));
}

async function shellFirst(request, key) {
  const cache = await caches.open(SHELL_CACHE);
  return (await cache.match(key, MATCH)) ?? fetch(request);
}

async function refreshData(cache, path, cached) {
  const response = await fetch(path, { cache: "no-cache" });
  if (!response.ok) return response;
  if (cached) {
    const [before, after] = await Promise.all([cached.text(), response.clone().text()]);
    if (before === after) return response;
  }
  await cache.put(path, response.clone());
  if (cached) for (const client of await self.clients.matchAll()) client.postMessage({ type: "data-updated", path });
  return response;
}

/** Answers from the device at once, then tells the open pages if the network had newer figures. */
async function dataFirst(event, path) {
  const cache = await caches.open(DATA_CACHE);
  const cached = await cache.match(path, MATCH);
  const refresh = refreshData(cache, path, cached?.clone());
  if (!cached) return refresh;
  event.waitUntil(refresh.catch(() => { /* offline: the saved copy stands */ }));
  return cached;
}

async function storeTile(cache, request, response) {
  await cache.put(request, response);
  const tiles = await cache.keys();
  await Promise.all(tiles.slice(0, Math.max(0, tiles.length - MAX_TILES)).map((tile) => cache.delete(tile)));
}

/** Keeps the map tiles the user has already seen, up to a fixed number. */
async function tileFirst(event) {
  const cache = await caches.open(TILE_CACHE);
  const cached = await cache.match(event.request, { ignoreVary: true });
  if (cached) return cached;
  const response = await fetch(event.request);
  if (response.ok) event.waitUntil(storeTile(cache, event.request, response.clone()).catch(() => { /* storage full */ }));
  return response;
}

self.addEventListener("install", (event) => event.waitUntil(precache()));
self.addEventListener("activate", (event) => event.waitUntil(removeOldCaches().then(() => self.clients.claim())));
self.addEventListener("message", (event) => {
  if (event.data?.type === "activate") self.skipWaiting();
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  // Other methods always reach the network: the connection check relies on HEAD not being answered from the cache.
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  const root = new URL("./", self.location);
  const path = url.origin === root.origin && url.pathname.startsWith(root.pathname) ? url.pathname.slice(root.pathname.length) : null;
  if (DATA.includes(path)) event.respondWith(dataFirst(event, path));
  else if (path === "") event.respondWith(shellFirst(request, "index.html"));
  else if (SHELL.includes(path) || CDN.includes(url.href)) event.respondWith(shellFirst(request, request));
  else if (TILE_HOST.test(url.hostname)) event.respondWith(tileFirst(event));
});
