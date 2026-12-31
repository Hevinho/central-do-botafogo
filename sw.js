/* Service Worker da Central do Botafogo (v18).
 * - Dados (data/*.json): network-first com cache: 'no-store' (fallback offline).
 * - Shell (HTML/CSS/JS/manifest/navigate): network-first com cache: 'no-cache' (evita versão presa no iPhone).
 * - Ícones (icons/*): cache-first com fallback de rede.
 * - Web Push + Badge (Declarative Web Push e fallback via push/notificationclick).
 */

const CACHE_NAME = "central-botafogo-v18";
const SHELL_ASSETS = [
  "./",
  "./index.html",
  "./style.css?v=18",
  "./app.js?v=18",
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

// ---------------------------------------------------------------------------
// Web Push + Badge no ícone (compatível com iOS Safari PWA e Desktop)
// ---------------------------------------------------------------------------

async function atualizarBadgeNoWorker(badge) {
  if (!Number.isSafeInteger(badge) || badge < 0) return;
  if (!self.navigator || typeof self.navigator.setAppBadge !== "function") return;
  try {
    if (badge > 0) {
      await self.navigator.setAppBadge(badge);
    } else if (typeof self.navigator.clearAppBadge === "function") {
      await self.navigator.clearAppBadge();
    } else {
      await self.navigator.setAppBadge(0);
    }
  } catch {
    // Nunca deixa erro de badge impedir a exibição da notificação
  }
}

async function tratarPush(event) {
  // Declarative Web Push mutável (iOS 18.4+): Safari já traz a notificação proposta
  if (event.notification) {
    try {
      const p = event.notification;
      await self.registration.showNotification(p.title || "Central do Botafogo", {
        body: p.body || "Há novas notícias do Botafogo.",
        icon: "./icons/icon-192.png",
        tag: p.tag || "central-botafogo-novidades",
        lang: p.lang || "pt-BR",
        dir: p.dir || "auto",
        data: p.data || { url: "./" },
        navigate: p.navigate,
      });
    } catch {
      // Safari exibe a notificação declarativa proposta como fallback
    }
    return;
  }

  let payload = null;
  try {
    payload = event.data ? event.data.json() : null;
  } catch {
    payload = null;
  }

  const notif = payload?.notification ?? payload ?? {};
  const titulo =
    typeof notif.title === "string" && notif.title.trim()
      ? notif.title.trim()
      : "Central do Botafogo";
  const corpo =
    typeof notif.body === "string" && notif.body.trim()
      ? notif.body.trim()
      : "Há novas notícias do Botafogo.";
  const urlDestino =
    typeof notif.navigate === "string" && notif.navigate.trim()
      ? notif.navigate.trim()
      : typeof notif.data?.url === "string" && notif.data.url.trim()
        ? notif.data.url.trim()
        : "./";
  const tag =
    typeof notif.tag === "string" && notif.tag.trim()
      ? notif.tag.trim()
      : "central-botafogo-novidades";
  const badgeBruto = payload?.app_badge ?? notif?.app_badge ?? notif?.data?.badge;
  const badge = Number.isSafeInteger(badgeBruto) ? badgeBruto : undefined;

  // Regra crítica do iOS/Safari: TODO evento push precisa chamar showNotification()
  try {
    await self.registration.showNotification(titulo, {
      body: corpo,
      icon: "./icons/icon-192.png",
      tag,
      renotify: true,
      lang: "pt-BR",
      dir: "auto",
      data: { url: urlDestino },
    });
  } catch {
    await self.registration.showNotification("Central do Botafogo", {
      body: "Há novas notícias do Botafogo.",
      tag: "central-botafogo-novidades",
      data: { url: "./" },
    });
  }

  if (badge !== undefined) {
    await atualizarBadgeNoWorker(badge);
  }
}

self.addEventListener("push", (event) => {
  event.waitUntil(tratarPush(event));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const destinoBruto = event.notification.data?.url || "./";
  let targetUrl = self.location.origin + "/";
  try {
    targetUrl = new URL(destinoBruto, self.location.href).href;
  } catch {
    targetUrl = self.location.origin + "/";
  }

  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then(async (windows) => {
        for (const client of windows) {
          try {
            if (new URL(client.url).origin === self.location.origin) {
              await client.focus();
              client.postMessage({ type: "PUSH_OPENED" });
              return;
            }
          } catch {
            // Ignora cliente inválido
          }
        }
        return self.clients.openWindow(targetUrl);
      }),
  );
});

