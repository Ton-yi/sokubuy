export const FIELD_APP_SHELL_CACHE_NAME = 'sokubuy-app-shell-v1';
export const FIELD_STATIC_ASSET_CACHE_NAME = 'sokubuy-static-assets-v1';

export type FieldChunkWarmupSummary = {
  total: number;
  warmed: number;
  failed: number;
  appShellReady: boolean;
};

export type FieldAppShellReadiness = {
  swSupported: boolean;
  swControlled: boolean;
  shellCached: boolean;
  chunksWarmed: boolean;
};

type ChunkLoader = {
  id: string;
  load: () => Promise<unknown>;
};

// Strictly only modules that are genuinely code-split via React.lazy() in #field so Vite
// never emits "dynamically imported but also statically imported" warnings.
// (FieldImageViewer is already statically bundled inside LiveFieldPage's base chunk.)
const FIELD_LAZY_CHUNKS: readonly ChunkLoader[] = [
  { id: 'field-settings', load: () => import('../components/FieldSettingsPanel.tsx') },
  { id: 'field-temp-order', load: () => import('../components/FieldTemporaryOrder.tsx') },
  { id: 'field-reconcile-share', load: () => import('../components/ReconciliationShareSheet.tsx') },
  { id: 'field-chat-room-manager', load: () => import('../components/FieldChatRoomManagerModal.tsx') },
  { id: 'field-task-checkpoints', load: () => import('../components/TaskManualCheckpoints.tsx') },
];

const warmedIds = new Set<string>();
let inFlightWarmup: Promise<FieldChunkWarmupSummary> | null = null;

export function areFieldLazyChunksWarmed(): boolean {
  return warmedIds.size >= FIELD_LAZY_CHUNKS.length;
}

export function extractShellAssetPaths(html: string): string[] {
  if (typeof html !== 'string' || !html) return [];
  const paths = new Set<string>();
  const pattern = /(?:src|href)=["'](\/assets\/[^"'?#]+)["']/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(html)) !== null) {
    paths.add(match[1]);
  }
  return [...paths];
}

function collectDomEntryAssetPaths(): string[] {
  if (typeof document === 'undefined' || typeof location === 'undefined') return [];
  const paths = new Set<string>();
  for (const node of document.querySelectorAll('script[src], link[href]')) {
    const raw = node.getAttribute('src') ?? node.getAttribute('href');
    if (!raw) continue;
    try {
      const parsed = new URL(raw, location.origin);
      if (parsed.origin === location.origin && !parsed.search && parsed.pathname.startsWith('/assets/')) {
        paths.add(parsed.pathname);
      }
    } catch { /* ignore malformed URLs */ }
  }
  return [...paths];
}

function collectLoadedRouteAssetPaths(): string[] {
  if (typeof location === 'undefined') return [];
  const paths = new Set<string>(collectDomEntryAssetPaths());
  // Also capture dynamically imported route/module chunks (e.g. EventFieldPage, LiveFieldPage,
  // and their CSS/module dependencies) that loaded before the service worker took control.
  if (typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function') {
    try {
      for (const entry of performance.getEntriesByType('resource')) {
        if (typeof entry?.name !== 'string') continue;
        try {
          const parsed = new URL(entry.name, location.origin);
          if (
            parsed.origin === location.origin
            && !parsed.search
            && parsed.pathname.startsWith('/assets/')
            && /\.(?:mjs|js|css)$/i.test(parsed.pathname)
          ) {
            paths.add(parsed.pathname);
          }
        } catch { /* ignore malformed URLs */ }
      }
    } catch { /* ignore performance API restrictions */ }
  }
  return [...paths];
}

function shellMatchesCurrentBuild(htmlAssetPaths: readonly string[], domEntryPaths: readonly string[]): boolean {
  if (domEntryPaths.length === 0) return true;
  if (htmlAssetPaths.length === 0) return false;
  const htmlSet = new Set(htmlAssetPaths);
  return domEntryPaths.some(path => htmlSet.has(path));
}

async function ensureAssetsCached(assetCache: Cache, paths: readonly string[]): Promise<boolean> {
  if (typeof location === 'undefined') return false;
  const concurrency = 6;
  let allOk = true;
  let cursor = 0;
  async function worker() {
    while (cursor < paths.length) {
      const path = paths[cursor++];
      const url = new URL(path, location.origin).href;
      try {
        const hit = await assetCache.match(url);
        if (hit) continue;
        const response = await fetch(url);
        const ct = (response.headers.get('content-type') || '').toLowerCase();
        if (!response.ok || ct.includes('text/html')) {
          allOk = false;
          continue;
        }
        await assetCache.put(url, response.clone());
      } catch {
        allOk = false;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, paths.length) }, () => worker()));
  return allOk;
}

export async function readFieldAppShellReadiness(): Promise<FieldAppShellReadiness> {
  const swSupported = typeof navigator !== 'undefined' && 'serviceWorker' in navigator;
  let swControlled = false;
  if (swSupported) {
    try {
      swControlled = Boolean(navigator.serviceWorker.controller);
      if (!swControlled && typeof navigator.serviceWorker.getRegistration === 'function') {
        const reg = await navigator.serviceWorker.getRegistration();
        swControlled = Boolean(reg?.active);
      }
    } catch { /* ignore */ }
  }
  let shellCached = false;
  if (typeof caches !== 'undefined' && typeof location !== 'undefined') {
    try {
      const [shellCache, assetCache] = await Promise.all([
        caches.open(FIELD_APP_SHELL_CACHE_NAME),
        caches.open(FIELD_STATIC_ASSET_CACHE_NAME),
      ]);
      const hit = await shellCache.match(new URL('/', location.origin).href);
      if (hit) {
        const html = await hit.clone().text();
        const htmlAssetPaths = extractShellAssetPaths(html);
        const domEntryPaths = collectDomEntryAssetPaths();
        const routeAssetPaths = shellMatchesCurrentBuild(htmlAssetPaths, domEntryPaths)
          ? collectLoadedRouteAssetPaths()
          : [];
        const requiredPaths = [...new Set([...htmlAssetPaths, ...routeAssetPaths])];
        if (requiredPaths.length === 0) {
          shellCached = true;
        } else {
          const matches = await Promise.all(
            requiredPaths.map(path => assetCache.match(new URL(path, location.origin).href)),
          );
          shellCached = matches.every(Boolean);
        }
      }
    } catch { /* ignore */ }
  }
  return {
    swSupported,
    swControlled,
    shellCached,
    chunksWarmed: areFieldLazyChunksWarmed(),
  };
}

export async function warmFieldAppShellCache(): Promise<boolean> {
  if (typeof caches === 'undefined' || typeof fetch !== 'function' || typeof location === 'undefined') {
    return false;
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    const status = await readFieldAppShellReadiness();
    return status.shellCached;
  }
  try {
    const [shellCache, assetCache] = await Promise.all([
      caches.open(FIELD_APP_SHELL_CACHE_NAME),
      caches.open(FIELD_STATIC_ASSET_CACHE_NAME),
    ]);
    // Ensure all currently loaded entry & dynamically imported route chunks (e.g. EventFieldPage,
    // LiveFieldPage, and lazy sheets) exist in SW Cache Storage, covering first-session SW install.
    const domEntryPaths = collectDomEntryAssetPaths();
    const loadedRoutePaths = collectLoadedRouteAssetPaths();
    const loadedAssetsOk = loadedRoutePaths.length === 0 || await ensureAssetsCached(assetCache, loadedRoutePaths);

    const shellUrl = new URL('/', location.origin).href;
    const response = await fetch(shellUrl, { cache: 'no-cache' });
    const ct = (response.headers.get('content-type') || '').toLowerCase();
    if (response.ok && ct.includes('text/html')) {
      const html = await response.clone().text();
      const assetPaths = extractShellAssetPaths(html);
      // Only commit the new shell HTML after EVERY /assets/* entry it points to is cached.
      const allAssetsCached = await ensureAssetsCached(assetCache, assetPaths);
      if (allAssetsCached) {
        await shellCache.put(shellUrl, response.clone());
        return shellMatchesCurrentBuild(assetPaths, domEntryPaths) ? loadedAssetsOk : true;
      }
    }
  } catch { /* keep offline readiness truthful */ }
  const status = await readFieldAppShellReadiness();
  return status.shellCached;
}

export async function warmFieldLazyChunks(options?: {
  warmAppShell?: boolean;
}): Promise<FieldChunkWarmupSummary> {
  if (inFlightWarmup) return inFlightWarmup;
  const run = (async (): Promise<FieldChunkWarmupSummary> => {
    const pending = FIELD_LAZY_CHUNKS.filter(chunk => !warmedIds.has(chunk.id));
    if (pending.length > 0 && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
      await Promise.allSettled(pending.map(async chunk => {
        try {
          await chunk.load();
          warmedIds.add(chunk.id);
        } catch { /* keep uncached so next online opportunity retries */ }
      }));
    }
    const appShellReady = options?.warmAppShell
      ? await warmFieldAppShellCache()
      : (await readFieldAppShellReadiness()).shellCached;
    const total = FIELD_LAZY_CHUNKS.length;
    const warmed = warmedIds.size;
    return {
      total,
      warmed,
      failed: Math.max(0, total - warmed),
      appShellReady,
    };
  })().finally(() => {
    inFlightWarmup = null;
  });
  inFlightWarmup = run;
  return run;
}

export function scheduleFieldLazyChunkWarmup(options?: {
  delayMs?: number;
  run?: () => Promise<unknown> | void;
}): () => void {
  const delayMs = options?.delayMs ?? 1500;
  // Also persist App Shell + loaded #field route chunks automatically on idle so offline
  // reload works even if the runner never tapped the manual pre-battle prep button.
  const execute = options?.run ?? (() => warmFieldLazyChunks({ warmAppShell: true }));
  let cancelled = false;
  let idleHandle: number | undefined;

  const timer = setTimeout(() => {
    if (cancelled) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    const ric = typeof globalThis !== 'undefined'
      ? (globalThis as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback
      : undefined;
    if (typeof ric === 'function') {
      idleHandle = ric(() => {
        idleHandle = undefined;
        if (!cancelled) void execute();
      }, { timeout: 4000 });
    } else {
      void execute();
    }
  }, delayMs);
  if (typeof timer === 'object' && timer !== null && 'unref' in timer && typeof timer.unref === 'function') {
    timer.unref();
  }

  return () => {
    cancelled = true;
    clearTimeout(timer);
    if (idleHandle !== undefined) {
      const cic = typeof globalThis !== 'undefined'
        ? (globalThis as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback
        : undefined;
      if (typeof cic === 'function') cic(idleHandle);
      idleHandle = undefined;
    }
  };
}
