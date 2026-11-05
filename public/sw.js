const offlinePage = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#1f463d"><title>StallRun · 暂时离线</title>
<style>body{margin:0;min-height:100svh;display:grid;place-items:center;padding:24px;box-sizing:border-box;background:#f6f7f3;color:#1f463d;font:16px system-ui}main{max-width:26rem}a{display:inline-block;padding:12px 18px;background:#1f463d;color:white;border-radius:10px;text-decoration:none}</style>
</head><body><main><p>StallRun</p><h1>暂时连不上网络</h1><p>恢复网络后，重新打开活动。</p><a href="/">重试</a></main></body></html>`;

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
