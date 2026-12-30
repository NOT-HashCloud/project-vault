// ProjectVault v1.3.0 -- Offline-First Service Worker (#23)
// Uses network-first refresh when online and ignoreSearch cache fallback so stamped ?v=1.3.x URLs work offline.
"use strict";

var CACHE_NAME = "projectvault-shell-v1.3.0";
var SHELL_ASSETS = [
  "./",
  "./index.html",
  "./manifest.json",
  "./icon.svg",
  "./firebase-config.js",
  "./section-presets.js",
  "./vault-core.js",
  "./app.js"
];

self.addEventListener("install", function (event) {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then(function (cache) {
        return cache.addAll(SHELL_ASSETS);
      })
      .then(function () {
        return self.skipWaiting();
      })
  );
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches
      .keys()
      .then(function (keys) {
        return Promise.all(
          keys.map(function (k) {
            if (k !== CACHE_NAME) {
              return caches.delete(k);
            }
            return Promise.resolve();
          })
        );
      })
      .then(function () {
        return self.clients.claim();
      })
  );
});

self.addEventListener("fetch", function (event) {
  var req = event.request;
  if (req.method !== "GET") return;

  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(req)
      .then(function (netRes) {
        if (netRes && netRes.status === 200) {
          var clone = netRes.clone();
          caches.open(CACHE_NAME).then(function (cache) {
            cache.put(req, clone);
          });
        }
        return netRes;
      })
      .catch(function () {
        return caches.match(req, { ignoreSearch: true }).then(function (cached) {
          if (cached) return cached;
          if (req.mode === "navigate") {
            return caches.match("./index.html", { ignoreSearch: true });
          }
          return new Response("Offline", { status: 503, statusText: "Offline" });
        });
      })
  );
});