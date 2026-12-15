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

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  // Auth callbacks and API traffic always go directly to their servers.
  if (request.method !== 'GET' || request.mode !== 'navigate' || url.origin !== self.location.origin || url.search) return;
  event.respondWith(fetch(request).catch(() => new Response(offlinePage, {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  })));
});

const pushCache = 'stallrun-field-push-v1';
const pushId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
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
  if (data.kind === 'deferral' && data.deferralKind === 'signing') params.set('deferralKind', 'signing');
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
