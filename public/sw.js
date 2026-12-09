// Service worker: makes the app open without network, and lets Chrome install it.
//
// - The page itself: network first, so a new version shows up on the next start.
//   Falls back to the saved copy when offline (or the network is slower than 3 s).
// - Built files (assets/…): saved on first use. Their names change with every build,
//   so a saved file never goes stale. Files no longer used are cleared out.
// - Fonts from fonts.bunny.net: served from the cache, refreshed in the background.
//
// Plain JavaScript on purpose: this file is copied as-is, not built.

const CACHE = 'wattie-v1';
const FONT_CACHE = 'wattie-fonts-v1';
const scope = self.registration.scope;
const PAGE = new URL('./', scope).href;
const CORE = ['manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/favicon-48.png']
    .map((p) => new URL(p, scope).href);

const assetsIn = (html) =>
    [...html.matchAll(/(?:src|href)="(?:\.\/)?(assets\/[^"]+)"/g)].map((m) => new URL(m[1], scope).href);

async function savePage(cache, response) {
    const html = await response.clone().text();
    await cache.put(PAGE, response);
    // Remove built files the new page no longer uses.
    const keep = new Set(assetsIn(html));
    for (const req of await cache.keys()) {
        if (req.url.includes('/assets/') && !keep.has(req.url)) await cache.delete(req);
    }
    return html;
}

self.addEventListener('install', (event) => {
    event.waitUntil((async () => {
        const cache = await caches.open(CACHE);
        const response = await fetch(PAGE, { cache: 'no-cache' });
        const html = await savePage(cache, response);
        await cache.addAll([...CORE, ...assetsIn(html)]);
        await self.skipWaiting();
    })());
});

self.addEventListener('activate', (event) => {
    event.waitUntil((async () => {
        for (const name of await caches.keys()) {
            if (name !== CACHE && name !== FONT_CACHE) await caches.delete(name);
        }
        await self.clients.claim();
    })());
});

function withTimeout(promise, ms) {
    return Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))]);
}

async function pageNetworkFirst(request) {
    const cache = await caches.open(CACHE);
    try {
        const response = await withTimeout(fetch(request), 3000);
        if (response.ok) await savePage(cache, response.clone());
        return response;
    } catch {
        return (await cache.match(PAGE)) ?? Response.error();
    }
}

async function cacheFirst(request) {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(request);
    if (hit) return hit;
    const response = await fetch(request);
    if (response.ok) await cache.put(request, response.clone());
    return response;
}

async function staleWhileRevalidate(request) {
    const cache = await caches.open(FONT_CACHE);
    const hit = await cache.match(request);
    const refresh = fetch(request)
        .then((response) => { if (response.ok || response.type === 'opaque') cache.put(request, response.clone()); return response; })
        .catch(() => hit ?? Response.error());
    return hit ?? refresh;
}

self.addEventListener('fetch', (event) => {
    const { request } = event;
    if (request.method !== 'GET') return;
    const url = new URL(request.url);

    if (url.hostname === 'fonts.bunny.net') { event.respondWith(staleWhileRevalidate(request)); return; }
    if (!url.href.startsWith(scope)) return;
    if (request.mode === 'navigate') { event.respondWith(pageNetworkFirst(request)); return; }
    event.respondWith(cacheFirst(request));
});
