/* Service Worker leve da Central do Botafogo.
 * - Dados (data/*.json): network-first com cache: 'no-store' (fallback offline).
 * - Shell da aplicação: stale-while-revalidate para abertura rápida no iPhone.
 */

const CACHE_NAME = "central-botafogo-v3";
const SHELL_ASSETS = [
  "./",
  "./index.html",
  "./style.css",
  "./app.js",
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
      .then((cache) => cache.addAll(SHELL_ASSETS))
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
            // Armazena sempre na chave sem query string para fallback offline confiável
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

  // Stale-while-revalidate para o shell estático
  event.respondWith(
    caches.match(request).then((cached) => {
      const networkFetch = fetch(request)
        .then((response) => {
          if (response.ok) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
          }
          return response;
        })
        .catch(() => cached);

      return cached || networkFetch;
    }),
  );
});
