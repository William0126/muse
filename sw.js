/* Niseko雪道GPS地圖 service worker for GitHub Pages. Lives at the site root so it can control the page scope and cache the app shell for offline opening. */
'use strict';

var VERSION = 'niseko-github-pages-v2';
var SHELL_CACHE = VERSION + '-shell';
var TILE_CACHE = VERSION + '-tiles';
var TILE_MAX_ENTRIES = 500; /* ~a few ski areas of tiles + DEM, bounded */

var SHELL_URLS = [
  './',
  'index.html',
  'manifest.webmanifest',
  'assets/maplibre-gl.js',
  'assets/maplibre-gl.css',
  'assets/icon.svg'
];

/* online basemap / piste tiles + Terrarium DEM (3D terrain) */
var TILE_HOSTS = [
  'cyberjapandata.gsi.go.jp',
  'tiles.opensnowmap.org',
  's3.amazonaws.com'
];
function isTileRequest(url) {
  if (TILE_HOSTS.indexOf(url.hostname) >= 0) return true;
  return /(^|\.)tile\.opentopomap\.org$/.test(url.hostname);
}

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(SHELL_CACHE).then(function (cache) {
      /* add one by one: a single 404 must not sink the whole shell */
      return Promise.all(SHELL_URLS.map(function (u) {
        return cache.add(new Request(u, { cache: 'reload' })).catch(function () {});
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (key) {
        if (key !== SHELL_CACHE && key !== TILE_CACHE) return caches.delete(key);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

function trimCache(cacheName, maxEntries) {
  return caches.open(cacheName).then(function (cache) {
    return cache.keys().then(function (keys) {
      if (keys.length <= maxEntries) return;
      var excess = keys.slice(0, keys.length - maxEntries); /* oldest first */
      return Promise.all(excess.map(function (req) { return cache.delete(req); }));
    });
  }).catch(function () {});
}

/* navigation: network-first so a new published version is picked up when
   online; the cached shell (HTML incl. embedded offline vector data) is
   the offline fallback. */
function handleNavigate(request) {
  return fetch(request).then(function (res) {
    if (res && res.ok) {
      var copy = res.clone();
      caches.open(SHELL_CACHE).then(function (cache) {
        cache.put('index.html', copy);
      }).catch(function () {});
    }
    return res;
  }).catch(function () {
    return caches.match('index.html', { ignoreSearch: true }).then(function (hit) {
      return hit || caches.match('./', { ignoreSearch: true });
    });
  });
}

/* same-origin assets: stale-while-revalidate */
function handleSameOrigin(request) {
  return caches.open(SHELL_CACHE).then(function (cache) {
    return cache.match(request, { ignoreSearch: true }).then(function (hit) {
      var network = fetch(request).then(function (res) {
        if (res && res.ok) cache.put(request, res.clone());
        return res;
      }).catch(function () { return hit; });
      return hit || network;
    });
  });
}

/* tiles / DEM: cache-first (they are immutable per z/x/y), bounded size.
   Opaque (no-cors) responses are cached too — status 0 still renders. */
function handleTile(request) {
  return caches.open(TILE_CACHE).then(function (cache) {
    return cache.match(request).then(function (hit) {
      if (hit) return hit;
      return fetch(request).then(function (res) {
        if (res && (res.ok || res.type === 'opaque')) {
          cache.put(request, res.clone()).then(function () {
            trimCache(TILE_CACHE, TILE_MAX_ENTRIES);
          }).catch(function () {});
        }
        return res;
      });
    });
  });
}

self.addEventListener('fetch', function (event) {
  var request = event.request;
  if (request.method !== 'GET') return;
  var url;
  try { url = new URL(request.url); } catch (e) { return; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return;
  /* the page's online-probe must really hit the network, never the cache */
  if (request.cache === 'no-store' || url.searchParams.has('probe')) return;

  if (request.mode === 'navigate') {
    event.respondWith(handleNavigate(request));
  } else if (url.origin === self.location.origin) {
    event.respondWith(handleSameOrigin(request));
  } else if (isTileRequest(url)) {
    event.respondWith(handleTile(request));
  }
  /* anything else cross-origin: plain network, untouched */
});
