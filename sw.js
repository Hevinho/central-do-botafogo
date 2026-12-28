/* Service Worker da Central do Botafogo (v13).
 * - Dados (data/*.json): network-first com cache: 'no-store' (fallback offline).
 * - Shell (HTML/CSS/JS/manifest/navigate): network-first com cache: 'no-cache' (evita versão presa no iPhone).
 * - Ícones (icons/*): cache-first com fallback de rede.
 */

const CACHE_NAME = "central-botafogo-v13";
const SHELL_ASSETS = [
  "./",
  "./index.html",
  "./style.css?v=13",
  "./app.js?v=13",
  "./manifest.json",
  "./icons/icon.svg",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/apple-touch-icon.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        Promise.all(
          SHELL_ASSETS.map((asset) =>
            fetch(new Request(asset, { cache: "reload" })).then((resp) => {
              if (resp.ok) {
                return cache.put(asset, resp);
              }
              return undefined;
            }),
          ),
        ),
      )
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
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  const ehDadoJson =
    url.pathname.includes("/data/noticias.json") ||
    url.pathname.includes("/data/proximo_jogo.json");

  if (ehDadoJson) {
    event.respondWith(
      fetch(request, { cache: "no-store" })
        .then((response) => {
          if (response.ok) {
            const clone = response.clone();
            const cacheKey = new URL(url.pathname, url.origin).toString();
            caches.open(CACHE_NAME).then((cache) => cache.put(cacheKey, clone));
          }
          return response;
        })
        .catch(() => {
          const cacheKey = new URL(url.pathname, url.origin).toString();
          return caches.match(cacheKey);
        }),
    );
    return;
  }

  const ehIcone = url.pathname.includes("/icons/");
  if (ehIcone) {
    event.respondWith(
      caches.match(request).then(
        (cached) =>
          cached ||
          fetch(request).then((response) => {
            if (response.ok) {
              const clone = response.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
            }
            return response;
          }),
      ),
    );
    return;
  }

  const ehShell =
    request.mode === "navigate" ||
    url.pathname.endsWith("/") ||
    url.pathname.endsWith("/index.html") ||
    url.pathname.endsWith("/style.css") ||
    url.pathname.endsWith("/app.js") ||
    url.pathname.endsWith("/manifest.json");

  if (ehShell) {
    event.respondWith(
      fetch(request, { cache: "no-cache" })
        .then((response) => {
          if (response.ok) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
          }
          return response;
        })
        .catch(() =>
          caches.match(request).then(
            (cached) => cached || caches.match("./index.html"),
          ),
        ),
    );
    return;
  }

  // Fallback padrão: rede primeiro, cache se offline
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
        }
        return response;
      })
      .catch(() => caches.match(request)),
  );
});
