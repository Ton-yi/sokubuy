const offlinePage = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover">
<meta name="theme-color" content="#1f463d"><title>ソクバイ · 暂时离线</title>
<style>html{touch-action:pan-x pan-y}body{margin:0;min-height:100svh;display:grid;place-items:center;padding:24px;box-sizing:border-box;background:#f6f7f3;color:#1f463d;font:16px system-ui}main{max-width:26rem}button{padding:12px 18px;background:#1f463d;color:white;border:0;border-radius:10px;font:inherit;cursor:pointer}</style>
</head><body><main><p>ソクバイ</p><h1>暂时连不上网络</h1><p>网络恢复后会重新打开当前页面，可以继续处理已保存在本机的录入。</p><button type="button" id="retry">重试</button></main>
<script>
const retry = () => window.location.reload();
document.getElementById('retry').addEventListener('click', retry);
window.addEventListener('online', retry, { once: true });
const gestureListener = { capture: true, passive: false };
const preventPageZoom = event => event.preventDefault();
document.addEventListener('gesturestart', preventPageZoom, gestureListener);
document.addEventListener('gesturechange', preventPageZoom, gestureListener);
document.addEventListener('wheel', event => { if (event.ctrlKey) preventPageZoom(event); }, gestureListener);
</script></body></html>`;

const APP_SHELL_CACHE = 'sokubuy-app-shell-v1';
const STATIC_ASSET_CACHE = 'sokubuy-static-assets-v1';
const NAVIGATE_TIMEOUT_MS = 3500;
const ASSET_PRECACHE_TIMEOUT_MS = 8000;
const MAX_STATIC_ASSET_ENTRIES = 240;
const pushCache = 'stallrun-field-push-v1';
const BYPASS_NAVIGATE_QUERY_KEYS = new Set(['code', 'error', 'error_code', 'error_description', 'token_hash', 'type', 'reset', 'state']);

function canonicalShellUrl() {
  return new URL('/', self.location.origin).href;
}

function isHtmlResponse(response) {
  const ct = (response?.headers?.get('content-type') || '').toLowerCase();
  return ct.includes('text/html');
}

function isCacheableBasicResponse(response) {
  return Boolean(response && response.ok && (response.type === 'basic' || response.type === 'default'));
}

function extractShellAssetPaths(html) {
  if (typeof html !== 'string' || !html) return [];
  const paths = new Set();
  const pattern = /(?:src|href)=["'](\/assets\/[^"'?#]+)["']/gi;
  let match;
  while ((match = pattern.exec(html)) !== null) {
    paths.add(match[1]);
  }
  return [...paths];
}

function hasBypassNavigateQuery(url) {
  if (!url.search) return false;
  for (const key of url.searchParams.keys()) {
    if (BYPASS_NAVIGATE_QUERY_KEYS.has(key)) return true;
  }
  return false;
}

function isAppShellNavigate(request, url) {
  return request.method === 'GET'
    && request.mode === 'navigate'
    && url.origin === self.location.origin
    && !hasBypassNavigateQuery(url)
    && (url.pathname === '/' || url.pathname === '/index.html');
}

function isHashedStaticAsset(url) {
  return url.origin === self.location.origin
    && !url.search
    && url.pathname.startsWith('/assets/');
}

function isShellStaticAsset(url) {
  return url.origin === self.location.origin
    && !url.search
    && (url.pathname.startsWith('/icons/')
      || url.pathname === '/icon.svg'
      || url.pathname === '/manifest.webmanifest');
}

async function fetchWithTimeout(request, timeoutMs) {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  let timer;
  try {
    const networkPromise = fetch(request, controller ? { signal: controller.signal } : undefined);
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller?.abort();
        reject(new Error('SW_FETCH_TIMEOUT'));
      }, timeoutMs);
    });
    return await Promise.race([networkPromise, timeoutPromise]);
  } finally {
    clearTimeout(timer);
  }
}

async function pruneStaticAssetCache(cache) {
  try {
    const keys = await cache.keys();
    if (keys.length <= MAX_STATIC_ASSET_ENTRIES) return;
    const excess = keys.length - MAX_STATIC_ASSET_ENTRIES;
    let removed = 0;
    for (const key of keys) {
      if (removed >= excess) break;
      const pathname = new URL(key.url).pathname;
      // Preserve small shell assets (/icon.svg, /icons/*, /manifest.webmanifest); prune oldest hashed chunks first.
      if (pathname.startsWith('/assets/')) {
        await cache.delete(key);
        removed++;
      }
    }
  } catch { /* ignore cache maintenance failures */ }
}

async function putStaticAsset(cache, request, response) {
  try {
    await cache.put(request, response);
    await pruneStaticAssetCache(cache);
  } catch { /* quota or storage errors must never break network responses */ }
}

async function cacheAppShellAtomically(shellUrl, htmlResponse, shellCache, assetCache) {
  try {
    const htmlText = await htmlResponse.clone().text();
    const assetPaths = extractShellAssetPaths(htmlText);
    const concurrency = 6;
    let allCached = true;
    let cursor = 0;
    async function worker() {
      while (cursor < assetPaths.length && allCached) {
        const path = assetPaths[cursor++];
        const targetUrl = new URL(path, self.location.origin).href;
        const existing = await safeMatchCache(assetCache, targetUrl);
        if (existing) continue;
        const assetRes = await fetchWithTimeout(new Request(targetUrl), ASSET_PRECACHE_TIMEOUT_MS).catch(() => null);
        if (!isCacheableBasicResponse(assetRes) || isHtmlResponse(assetRes)) {
          allCached = false;
          return;
        }
        await putStaticAsset(assetCache, targetUrl, assetRes.clone());
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, assetPaths.length) }, () => worker()));
    if (!allCached) {
      // Never commit a new HTML shell unless every entry /assets/* file it references is cached.
      return false;
    }
    await shellCache.put(shellUrl, htmlResponse);
    return true;
  } catch {
    return false;
  }
}

async function warmCoreShell() {
  try {
    const [shell, assets] = await Promise.all([
      caches.open(APP_SHELL_CACHE),
      caches.open(STATIC_ASSET_CACHE),
    ]);
    const shellUrl = canonicalShellUrl();
    const shellRes = await fetchWithTimeout(new Request(shellUrl, { cache: 'no-cache' }), NAVIGATE_TIMEOUT_MS).catch(() => null);
    if (isCacheableBasicResponse(shellRes) && isHtmlResponse(shellRes)) {
      await cacheAppShellAtomically(shellUrl, shellRes.clone(), shell, assets);
    }
    for (const path of ['/manifest.webmanifest', '/icon.svg']) {
      const target = new URL(path, self.location.origin).href;
      const res = await fetchWithTimeout(new Request(target), NAVIGATE_TIMEOUT_MS).catch(() => null);
      if (isCacheableBasicResponse(res) && !isHtmlResponse(res)) {
        await assets.put(target, res.clone()).catch(() => {});
      }
    }
  } catch { /* install must still succeed offline */ }
}

async function cleanupOldCaches() {
  try {
    const names = await caches.keys();
    await Promise.all(names.map(name => {
      if (name === pushCache || name === APP_SHELL_CACHE || name === STATIC_ASSET_CACHE) return undefined;
      if (name.startsWith('sokubuy-app-shell-') || name.startsWith('sokubuy-static-assets-')) {
        return caches.delete(name);
      }
      return undefined;
    }));
  } catch { /* ignore cleanup errors */ }
}

async function safeOpenCache(name) {
  try {
    return await caches.open(name);
  } catch {
    return null;
  }
}

async function safeMatchCache(cache, key, options) {
  if (!cache) return undefined;
  try {
    return await cache.match(key, options);
  } catch {
    return undefined;
  }
}

async function handleAppShellNavigate(request, event) {
  const shellUrl = canonicalShellUrl();
  const [shellCache, assetCache] = await Promise.all([
    safeOpenCache(APP_SHELL_CACHE),
    safeOpenCache(STATIC_ASSET_CACHE),
  ]);
  try {
    const response = await fetchWithTimeout(request, NAVIGATE_TIMEOUT_MS);
    if (isCacheableBasicResponse(response) && isHtmlResponse(response)) {
      if (shellCache && assetCache) {
        const work = cacheAppShellAtomically(shellUrl, response.clone(), shellCache, assetCache);
        if (event && typeof event.waitUntil === 'function') event.waitUntil(work);
        else void work;
      }
      return response;
    }
    // Preserve redirects (e.g. domain cutover) and 4xx challenges/auth responses verbatim.
    if (response && (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 500))) {
      return response;
    }
    const cached = await safeMatchCache(shellCache, shellUrl);
    if (cached) return cached;
    return response;
  } catch {
    const cached = await safeMatchCache(shellCache, shellUrl);
    if (cached) return cached;
    return new Response(offlinePage, {
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }
}

async function handleHashedAsset(request, event) {
  const cache = await safeOpenCache(STATIC_ASSET_CACHE);
  const cached = await safeMatchCache(cache, request)
    ?? await safeMatchCache(cache, request.url, { ignoreVary: true });
  if (cached) return cached;
  const response = await fetch(request);
  // Guard against SPA HTML fallback being cached under a deleted /assets/*.js URL.
  if (cache && isCacheableBasicResponse(response) && !isHtmlResponse(response)) {
    const work = putStaticAsset(cache, request.url, response.clone());
    if (event && typeof event.waitUntil === 'function') event.waitUntil(work);
    else void work;
  }
  return response;
}

async function handleShellStaticAsset(request, event) {
  const cache = await safeOpenCache(STATIC_ASSET_CACHE);
  const cached = await safeMatchCache(cache, request);
  const revalidation = fetch(request).then(response => {
    if (cache && isCacheableBasicResponse(response) && !isHtmlResponse(response)) {
      return putStaticAsset(cache, request, response.clone()).then(() => response);
    }
    return response;
  });
  if (cached) {
    if (event && typeof event.waitUntil === 'function') event.waitUntil(revalidation.catch(() => {}));
    else void revalidation.catch(() => {});
    return cached;
  }
  return revalidation;
}

self.addEventListener('install', event => {
  event.waitUntil(Promise.all([warmCoreShell(), self.skipWaiting()]));
});

self.addEventListener('activate', event => {
  event.waitUntil(cleanupOldCaches().then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  // Never intercept cross-origin APIs (Supabase/S3/CloudFront), OAuth callbacks (?code=), or non-app routes.
  if (url.origin !== self.location.origin) return;
  if (isAppShellNavigate(request, url)) {
    event.respondWith(handleAppShellNavigate(request, event));
    return;
  }
  if (isHashedStaticAsset(url)) {
    event.respondWith(handleHashedAsset(request, event));
    return;
  }
  if (isShellStaticAsset(url)) {
    event.respondWith(handleShellStaticAsset(request, event));
  }
});

const pushId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const deferralKindId = /^[a-z][a-z0-9_-]{1,31}$/;
async function pushMetadata(path) {
  const cache = await caches.open(pushCache);
  const response = await cache.match(new URL(path, self.location.origin).href);
  return response ? response.json() : null;
}

async function authorizedPush(value) {
  if (!value || !pushId.test(value.userId) || !pushId.test(value.subscriptionId)) return false;
  const [actor, enrollment] = await Promise.all([
    pushMetadata('/__stallrun-field-push-actor'),
    pushMetadata('/__stallrun-field-push-enrollment'),
  ]);
  return actor?.userId === value.userId && enrollment?.userId === value.userId
    && enrollment?.subscriptionId === value.subscriptionId;
}

function pushDestination(data) {
  if (![data.teamId, data.eventId, data.mapId].every(id => typeof id === 'string' && pushId.test(id))) return null;
  if (data.kind !== 'deferral' && data.kind !== 'chat') return null;
  const params = new URLSearchParams({ view: data.kind === 'deferral' ? 'deferred' : 'chat' });
  if (data.kind === 'deferral' && pushId.test(data.taskId)) params.set('task', data.taskId);
  if (data.kind === 'deferral' && typeof data.deferralKind === 'string' && data.deferralKind !== 'general' && deferralKindId.test(data.deferralKind)) {
    params.set('deferralKind', data.deferralKind);
  }
  if (data.kind === 'chat' && pushId.test(data.taskId)) params.set('room', data.taskId);
  return new URL(`/#field/${data.teamId}/${data.eventId}/${data.mapId}?${params}`, self.location.origin).href;
}

self.addEventListener('push', event => {
  event.waitUntil((async () => {
    let value;
    try { value = event.data?.json(); } catch { return; }
    if (!value || !pushDestination(value) || typeof value.title !== 'string' ||
      typeof value.body !== 'string' || !/^stallrun-field-[0-9a-f-]{36}$/.test(value.tag) ||
      !await authorizedPush(value)) return;
    await self.registration.showNotification(value.title.slice(0, 80), {
      body: value.body.slice(0, 340),
      tag: value.tag,
      data: {
        stallrunField: true, userId: value.userId, subscriptionId: value.subscriptionId,
        teamId: value.teamId, eventId: value.eventId, mapId: value.mapId, taskId: value.taskId, kind: value.kind, deferralKind: value.deferralKind,
      },
    });
  })());
});

self.addEventListener('notificationclick', event => {
  const data = event.notification.data;
  event.notification.close();
  event.waitUntil((async () => {
    if (!data?.stallrunField || !await authorizedPush(data)) return;
    const destination = pushDestination(data);
    if (!destination) return;
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      if (new URL(client.url).origin !== self.location.origin) continue;
      try {
        const navigated = await client.navigate(destination);
        if (navigated) { await navigated.focus(); return; }
      } catch { /* open a new app window if navigation is unavailable */ }
    }
    await self.clients.openWindow(destination);
  })());
});
