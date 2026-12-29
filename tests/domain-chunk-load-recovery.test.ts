import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import {
  attemptChunkLoadRecovery,
  CHUNK_RELOAD_COOLDOWN_MS,
  CHUNK_RELOAD_GUARD_KEY,
  clearChunkReloadGuard,
  installChunkLoadRecovery,
  isChunkLoadError,
  pruneExpiredChunkReloadGuard,
  readChunkReloadGuard,
  shouldShowReturnWorkspace,
  type ChunkReloadStorage,
} from '../src/lib/chunk-load-recovery.ts';

function createMemoryStorage(): ChunkReloadStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, value); },
    removeItem: key => { map.delete(key); },
  };
}

test('isChunkLoadError recognizes Vite preload, dynamic import, and CSS chunk failures safely', () => {
  const chunkErr = new Error('something went wrong');
  chunkErr.name = 'ChunkLoadError';
  assert.equal(isChunkLoadError(chunkErr), true);
  assert.equal(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: https://s.bbeday.cc/assets/FieldPage-abc.js')), true);
  assert.equal(isChunkLoadError(new Error('Importing a module script failed.')), true);
  assert.equal(isChunkLoadError(new Error('error loading dynamically imported module: https://s.bbeday.cc/assets/x.js')), true);
  assert.equal(isChunkLoadError(new Error('Loading chunk 12 failed')), true);
  assert.equal(isChunkLoadError(new Error('Loading CSS chunk main failed')), true);
  assert.equal(isChunkLoadError(new Error('Unable to preload CSS for /assets/style.css')), true);

  // Wrapped Vite preloadError payload / PromiseRejectionEvent / cause chain
  assert.equal(isChunkLoadError({ payload: new TypeError('Failed to fetch dynamically imported module: /a.js') }), true);
  assert.equal(isChunkLoadError({ reason: { cause: new Error('Importing a module script failed') } }), true);

  // Cyclic objects do not throw or recurse infinitely
  const cyclic: Record<string, unknown> = { message: 'ordinary error' };
  cyclic.cause = cyclic;
  assert.equal(isChunkLoadError(cyclic), false);

  // Unrelated errors return false
  assert.equal(isChunkLoadError(new Error('Network request timed out')), false);
  assert.equal(isChunkLoadError(null), false);
  assert.equal(isChunkLoadError(undefined), false);
  assert.equal(isChunkLoadError(42), false);
});

test('attemptChunkLoadRecovery reloads once preserving #field hash and blocks reload loops on repeat failure', () => {
  const storage = createMemoryStorage();
  const fieldHref = 'https://s.bbeday.cc/#field/team-1/event-1/map-1';
  let reloadCount = 0;
  let preventedCount = 0;

  // 1st failure: prevents default, records guard, triggers single reload
  const first = attemptChunkLoadRecovery({
    storage,
    href: fieldHref,
    now: 100_000,
    reload: () => { reloadCount += 1; },
    event: { preventDefault: () => { preventedCount += 1; } },
  });
  assert.equal(first, true);
  assert.equal(reloadCount, 1);
  assert.equal(preventedCount, 1);
  assert.deepEqual(readChunkReloadGuard(storage, 105_000), { href: fieldHref, timestamp: 100_000 });

  // 2nd failure within cooldown on the same #field URL: MUST NOT reload or preventDefault
  const second = attemptChunkLoadRecovery({
    storage,
    href: fieldHref,
    now: 100_000 + 5_000,
    reload: () => { reloadCount += 1; },
    event: { preventDefault: () => { preventedCount += 1; } },
  });
  assert.equal(second, false);
  assert.equal(reloadCount, 1);
  assert.equal(preventedCount, 1);

  // Failure on a different route hash is allowed to attempt 1 reload
  const otherHash = 'https://s.bbeday.cc/#field/team-1/event-1/map-2';
  const third = attemptChunkLoadRecovery({
    storage,
    href: otherHash,
    now: 100_000 + 6_000,
    reload: () => { reloadCount += 1; },
    event: { preventDefault: () => { preventedCount += 1; } },
  });
  assert.equal(third, true);
  assert.equal(reloadCount, 2);
  assert.equal(preventedCount, 2);

  // After cooldown elapses, the same URL may recover again on a future deploy
  const afterCooldown = attemptChunkLoadRecovery({
    storage,
    href: otherHash,
    now: 100_000 + 6_000 + CHUNK_RELOAD_COOLDOWN_MS + 1,
    reload: () => { reloadCount += 1; },
    event: { preventDefault: () => { preventedCount += 1; } },
  });
  assert.equal(afterCooldown, true);
  assert.equal(reloadCount, 3);

  // Explicit clear resets guard immediately (used before manual reload button)
  clearChunkReloadGuard(storage);
  assert.equal(storage.getItem(CHUNK_RELOAD_GUARD_KEY), null);
});

test('attemptChunkLoadRecovery never loops when storage is unavailable, throws, or drops writes', () => {
  let reloads = 0;
  const reload = () => { reloads += 1; };

  assert.equal(attemptChunkLoadRecovery({ storage: null, href: 'https://s.bbeday.cc/#field', reload }), false);

  const throwingStorage: ChunkReloadStorage = {
    getItem() { throw new Error('SecurityError'); },
    setItem() { throw new Error('QuotaExceededError'); },
    removeItem() { throw new Error('SecurityError'); },
  };
  assert.equal(attemptChunkLoadRecovery({ storage: throwingStorage, href: 'https://s.bbeday.cc/#field', reload }), false);

  const dropWriteStorage: ChunkReloadStorage = {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
  };
  assert.equal(attemptChunkLoadRecovery({ storage: dropWriteStorage, href: 'https://s.bbeday.cc/#field', reload }), false);
  assert.equal(reloads, 0);
});

test('installChunkLoadRecovery wires vite:preloadError and prunes expired guard on pageshow', () => {
  const storage = createMemoryStorage();
  const listeners = new Map<string, Set<EventListener>>();
  const fakeWindow = {
    addEventListener(type: string, listener: EventListener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type: string, listener: EventListener) {
      listeners.get(type)?.delete(listener);
    },
  } as unknown as Pick<Window, 'addEventListener' | 'removeEventListener'>;

  const prevWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { location: { href: 'https://s.bbeday.cc/#field/t/e/m', reload: () => {} } },
  });

  let reloads = 0;
  const cleanup = installChunkLoadRecovery({
    target: fakeWindow,
    storage,
    cooldownMs: 25_000,
    reload: () => { reloads += 1; },
  });

  try {
    let prevented1 = false;
    const evt1 = { preventDefault: () => { prevented1 = true; } } as unknown as Event;
    for (const fn of listeners.get('vite:preloadError') ?? []) fn(evt1);
    assert.equal(reloads, 1);
    assert.equal(prevented1, true);

    let prevented2 = false;
    const evt2 = { preventDefault: () => { prevented2 = true; } } as unknown as Event;
    for (const fn of listeners.get('vite:preloadError') ?? []) fn(evt2);
    assert.equal(reloads, 1);
    assert.equal(prevented2, false);

    // Unexpired record survives prune; expired record is removed
    pruneExpiredChunkReloadGuard(storage, Date.now(), 25_000);
    assert.ok(storage.getItem(CHUNK_RELOAD_GUARD_KEY));
    pruneExpiredChunkReloadGuard(storage, Date.now() + 30_000, 25_000);
    assert.equal(storage.getItem(CHUNK_RELOAD_GUARD_KEY), null);
  } finally {
    cleanup();
    assert.equal(listeners.get('vite:preloadError')?.size ?? 0, 0);
    assert.equal(listeners.get('pageshow')?.size ?? 0, 0);
    if (prevWindow) Object.defineProperty(globalThis, 'window', prevWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

test('shouldShowReturnWorkspace hides root/login/portal routes and enables sub-routes', () => {
  for (const hidden of ['', '#', '#environment', '#login', '#portal=tok123', '#intake=tok456', '#p/tok123', '#i/tok456']) {
    assert.equal(shouldShowReturnWorkspace(hidden), false, `expected false for ${hidden}`);
  }
  for (const visible of ['#field', '#field/t/e/m', '#tasks/t/e', '#maps', '#team-maps/123', '#overview']) {
    assert.equal(shouldShowReturnWorkspace(visible), true, `expected true for ${visible}`);
  }
});

test('RouteErrorBoundary captures errors and renders themed recovery card via SSR', async t => {
  const server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  t.after(() => server.close());

  const { RouteErrorBoundary, RouteErrorFallback } = await server.ssrLoadModule('/src/components/RouteErrorBoundary.tsx') as
    typeof import('../src/components/RouteErrorBoundary.tsx');

  // Normal children pass through unchanged
  const healthyHtml = renderToStaticMarkup(
    createElement(RouteErrorBoundary, { resetKey: 'ok', children: createElement('div', null, 'healthy-content') }),
  );
  assert.match(healthyHtml, /healthy-content/);
  assert.doesNotMatch(healthyHtml, /检测到新版本或界面加载异常/);

  // Static error state transition
  const chunkErr = new TypeError('Failed to fetch dynamically imported module: /assets/TaskManagementPage.js');
  assert.deepEqual(RouteErrorBoundary.getDerivedStateFromError(chunkErr), {
    hasError: true,
    error: chunkErr,
    reloading: false,
  });

  // Chunk error page fallback with return-to-workspace button
  const chunkPageHtml = renderToStaticMarkup(
    createElement(RouteErrorFallback, {
      error: chunkErr,
      variant: 'page',
      showReturnWorkspace: true,
    }),
  );
  assert.match(chunkPageHtml, /data-ui-root=""/);
  assert.match(chunkPageHtml, /role="alert"/);
  assert.match(chunkPageHtml, /data-tone="update"/);
  assert.match(chunkPageHtml, /检测到新版本或界面加载异常/);
  assert.match(chunkPageHtml, /重新加载页面/);
  assert.match(chunkPageHtml, /返回工作区/);

  // Embedded panel fallback on generic render error without return button
  const panelErrHtml = renderToStaticMarkup(
    createElement(RouteErrorFallback, {
      error: new Error('Unexpected render crash'),
      variant: 'panel',
      showReturnWorkspace: false,
    }),
  );
  assert.match(panelErrHtml, /data-variant="panel"/);
  assert.match(panelErrHtml, /data-tone="error"/);
  assert.match(panelErrHtml, /检测到新版本或界面加载异常/);
  assert.match(panelErrHtml, /重新加载页面/);
  assert.doesNotMatch(panelErrHtml, /返回工作区/);
  assert.match(panelErrHtml, /Unexpected render crash/);
});

test('main.tsx, App.tsx, and EnvironmentPage.tsx install chunk recovery and RouteErrorBoundary wrappers', () => {
  const mainTsx = readFileSync(new URL('../src/main.tsx', import.meta.url), 'utf8');
  const appTsx = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  const envTsx = readFileSync(new URL('../src/components/EnvironmentPage.tsx', import.meta.url), 'utf8');

  assert.match(mainTsx, /installChunkLoadRecovery\(\)/);
  assert.match(appTsx, /RouteErrorBoundary/);
  assert.ok((appTsx.match(/<RouteErrorBoundary\b/g)?.length ?? 0) >= 8, 'App.tsx should wrap top-level and lazy routes');
  assert.ok((envTsx.match(/<RouteErrorBoundary\b/g)?.length ?? 0) >= 7, 'EnvironmentPage.tsx should wrap all 7 lazy sub-panels');
});
