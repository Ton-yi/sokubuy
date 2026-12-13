import { signManagedMediaPaths, mediaUrlExpiresAt } from './media-storage.ts';
import type { FieldPreloadBudget } from './field-image-byte-store.ts';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  fieldImageBytes,
  fieldPrivateImageAge,
  isMapBackgroundBucket,
  MAP_BACKGROUND_DOWNLOAD_TIMEOUT_MS,
  MAP_BACKGROUND_MAX_CACHE_BYTES,
  type FieldImageReadOptions,
  type FieldImageScope,
} from './field-image-bytes.ts';
import { mapRequestBearer } from './map-request-auth.ts';
import type { FieldPhoto } from './field-photos.ts';

function unrefTimer(timer: ReturnType<typeof setTimeout>) {
  if (typeof timer === 'object' && timer !== null && 'unref' in timer && typeof timer.unref === 'function') {
    timer.unref();
  }
}

function refTimer(timer: ReturnType<typeof setTimeout>) {
  if (typeof timer === 'object' && timer !== null && 'ref' in timer && typeof timer.ref === 'function') {
    timer.ref();
  }
}

async function withMediaRequestDeadline<T>(
  lifetime: AbortSignal,
  run: (signal: AbortSignal) => Promise<T>,
  timeoutMs = 15_000,
  unref = false,
): Promise<T> {
  lifetime.throwIfAborted();
  const request = new AbortController();
  const cancel = () => request.abort(lifetime.reason);
  const timer = setTimeout(() => request.abort(new Error('连接超时，未及时收到服务器响应。')), timeoutMs);
  if (unref) unrefTimer(timer);
  lifetime.addEventListener('abort', cancel, { once: true });
  const stopped = new Promise<never>((_, reject) => {
    request.signal.addEventListener('abort', () => reject(request.signal.reason), { once: true });
  });
  try { return await Promise.race([stopped, run(request.signal)]); }
  finally {
    clearTimeout(timer);
    lifetime.removeEventListener('abort', cancel);
  }
}

type Entry<T> = { expires: number; value?: T; pending?: Promise<T | undefined> };

/** Reuse only successful values while their storage signatures still have time to live. */
export class FieldMediaCache<T> {
  private entries = new Map<string, Entry<T>>();
  private readonly lifetime: number;
  private readonly capacity: number;

  private readonly expiresAt?: (value: T) => number | undefined;

  constructor(lifetime: number, capacity: number, expiresAt?: (value: T) => number | undefined) {
    this.expiresAt = expiresAt;
    this.lifetime = lifetime;
    this.capacity = capacity;
  }

  peek(key: string) {
    const entry = this.entries.get(key);
    return entry && entry.expires > Date.now() ? entry.value : undefined;
  }

  hasActive(key: string) {
    const entry = this.entries.get(key);
    return Boolean(entry && entry.expires > Date.now() && (entry.value !== undefined || entry.pending !== undefined));
  }

  clear() { this.entries.clear(); }

  forget(keys: readonly string[]) {
    for (const key of keys) this.entries.delete(key);
  }

  async read(
    keys: readonly string[],
    fetch: (missing: string[], signal: AbortSignal) => Promise<Map<string,T>>,
    options?: { unref?: boolean },
  ) {
    const unique = [...new Set(keys)];
    const now = Date.now();
    const missing = unique.filter(key => {
      const entry = this.entries.get(key);
      return !entry || entry.expires <= now;
    });
    if (missing.length) {
      const batch = withMediaRequestDeadline(new AbortController().signal, signal => fetch(missing, signal), 15_000, options?.unref);
      for (const key of missing) {
        const entry: Entry<T> = { expires: now + this.lifetime };
        entry.pending = batch.then(values => {
          const value = values.get(key);
          if (value !== undefined) {
            entry.value = value;
            entry.expires = Math.min(entry.expires, this.expiresAt?.(value) ?? Infinity);
          }
          return value;
        }).finally(() => {
          entry.pending = undefined;
          if (entry.value === undefined && this.entries.get(key) === entry) this.entries.delete(key);
        });
        this.entries.delete(key);
        this.entries.set(key, entry);
      }
    }
    // Capture promises before eviction so even an unusually large gallery can finish.
    const result = unique.map(async key => {
      const entry = this.entries.get(key);
      return [key, await (entry?.pending ?? entry?.value)] as const;
    });
    while (this.entries.size > this.capacity) this.entries.delete(this.entries.keys().next().value!);
    return new Map((await Promise.all(result)).flatMap(([key,value]) => value === undefined ? [] : [[key,value] as const]));
  }
}

const SIGN_COALESCE_WINDOW_MS = 16;
const SIGN_MAX_BATCH_PATHS = 100;
const SIGN_EXPIRES_IN_SECONDS = 1800;
const SIGN_RAM_CACHE_TTL_MS = 25 * 60 * 1000;

type Scope = { client: SupabaseClient; teamId: string; eventId: string; userId: string };
type PendingSignWaiter = {
  resolve: (url: string | undefined) => void;
  reject: (error: unknown) => void;
};
type BucketSignQueue = {
  timer?: ReturnType<typeof setTimeout>;
  bearer: string;
  hasForeground: boolean;
  entries: Map<string, PendingSignWaiter[]>;
};
type Media = {
  urls: FieldMediaCache<string>;
  albums: FieldMediaCache<FieldPhoto[]>;
  signQueues: Map<string, BucketSignQueue>;
};
const scopes = new WeakMap<SupabaseClient, Map<string, Media>>();
const scopeKey = (scope: Scope) => JSON.stringify([scope.userId, scope.teamId, scope.eventId]);

function errorHttpStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const record = error as { status?: unknown; statusCode?: unknown; context?: unknown };
  const fromStatus = Number(record.status);
  if (Number.isFinite(fromStatus) && fromStatus > 0) return fromStatus;
  const fromCode = Number(record.statusCode);
  if (Number.isFinite(fromCode) && fromCode > 0) return fromCode;
  if (typeof Response !== 'undefined' && record.context instanceof Response) return record.context.status;
  return undefined;
}

export function isExplicitMediaAuthDenial(error: unknown): boolean {
  const status = errorHttpStatus(error);
  if (status === 401 || status === 403) return true;
  if (error && typeof error === 'object' && (error as { code?: unknown }).code === '42501') return true;
  return false;
}

function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      value => { signal.removeEventListener('abort', onAbort); resolve(value); },
      error => { signal.removeEventListener('abort', onAbort); reject(error); },
    );
  });
}

function cancelSignQueues(media: Media) {
  for (const [bucket, queue] of media.signQueues) {
    if (queue.timer !== undefined) clearTimeout(queue.timer);
    media.signQueues.delete(bucket);
    const error = new Error('媒体缓存已重置。');
    for (const waiters of queue.entries.values()) {
      for (const waiter of waiters) waiter.reject(error);
    }
    queue.entries.clear();
  }
}

export function fieldMediaCache(scope: Scope) {
  let byScope = scopes.get(scope.client);
  if (!byScope) { byScope = new Map(); scopes.set(scope.client, byScope); }
  const key = scopeKey(scope);
  let cache = byScope.get(key);
  if (!cache) {
    cache = {
      urls: new FieldMediaCache<string>(SIGN_RAM_CACHE_TTL_MS, 1024, mediaUrlExpiresAt),
      albums: new FieldMediaCache<FieldPhoto[]>(40_000, 64),
      signQueues: new Map(),
    };
    byScope.set(key, cache);
  }
  return cache;
}

export function releaseFieldMediaCache(scope: Scope) {
  const group = scopes.get(scope.client);
  const cache = group?.get(scopeKey(scope));
  if (cache) {
    cancelSignQueues(cache);
    cache.urls.clear();
    cache.albums.clear();
  }
  group?.delete(scopeKey(scope));
}

export function clearFieldMediaCache(scope: Scope) {
  releaseFieldMediaCache(scope);
  return fieldImageBytes(scope.client).clear(scope);
}

export const fieldMediaPathKey = (bucket: string, path: string) => JSON.stringify([bucket, path]);

function getBucketSignQueue(media: Media, bucket: string, bearer: string, background: boolean): BucketSignQueue {
  let queue = media.signQueues.get(bucket);
  if (!queue) {
    queue = { bearer, hasForeground: !background, entries: new Map() };
    media.signQueues.set(bucket, queue);
  } else {
    queue.bearer = bearer;
    if (!background && !queue.hasForeground) {
      queue.hasForeground = true;
      if (queue.timer !== undefined) refTimer(queue.timer);
    }
  }
  return queue;
}

function flushBucketSignQueue(scope: FieldImageScope, media: Media, bucket: string, queue: BucketSignQueue, maxCount = SIGN_MAX_BATCH_PATHS) {
  if (!queue.entries.size) {
    if (queue.timer !== undefined) {
      clearTimeout(queue.timer);
      queue.timer = undefined;
    }
    if (media.signQueues.get(bucket) === queue) media.signQueues.delete(bucket);
    return;
  }
  const chunk: Array<[string, PendingSignWaiter[]]> = [];
  for (const [path, waiters] of queue.entries) {
    chunk.push([path, waiters]);
    queue.entries.delete(path);
    if (chunk.length >= maxCount) break;
  }
  const backgroundOnly = !queue.hasForeground;
  if (!queue.entries.size) {
    if (queue.timer !== undefined) {
      clearTimeout(queue.timer);
      queue.timer = undefined;
    }
    if (media.signQueues.get(bucket) === queue) media.signQueues.delete(bucket);
  }
  const batchPaths = chunk.map(([path]) => path);
  const bearer = queue.bearer;
  void (async () => {
    try {
      const signed = await withMediaRequestDeadline(new AbortController().signal, async active => {
        const result = await signManagedMediaPaths(scope.client, bucket, batchPaths, SIGN_EXPIRES_IN_SECONDS, active, bearer);
        await mapRequestBearer(scope.client, scope.userId, active);
        return result;
      }, 15_000, backgroundOnly);
      const omitted = batchPaths.filter(path => !signed.has(path));
      if (omitted.length) {
        const byteCache = fieldImageBytes(scope.client);
        await Promise.all(omitted.map(path => byteCache.clear(scope, fieldMediaPathKey(bucket, path))));
      }
      for (const [path, waiters] of chunk) {
        const url = signed.get(path);
        for (const waiter of waiters) waiter.resolve(url);
      }
    } catch (error) {
      if (isExplicitMediaAuthDenial(error)) {
        const byteCache = fieldImageBytes(scope.client);
        media.urls.forget(batchPaths.map(path => fieldMediaPathKey(bucket, path)));
        await Promise.all(batchPaths.map(path => byteCache.clear(scope, fieldMediaPathKey(bucket, path))));
      }
      for (const [, waiters] of chunk) {
        for (const waiter of waiters) waiter.reject(error);
      }
    }
  })();
}

function enqueueSignPaths(
  scope: FieldImageScope,
  media: Media,
  bucket: string,
  paths: readonly string[],
  bearer: string,
  background = false,
): Promise<Map<string, string>> {
  const promises = paths.map(path => new Promise<[string, string | undefined]>((resolve, reject) => {
    const queue = getBucketSignQueue(media, bucket, bearer, background);
    let waiters = queue.entries.get(path);
    if (!waiters) {
      waiters = [];
      queue.entries.set(path, waiters);
    }
    waiters.push({
      resolve: url => resolve([path, url]),
      reject,
    });
    if (queue.entries.size >= SIGN_MAX_BATCH_PATHS) {
      flushBucketSignQueue(scope, media, bucket, queue, SIGN_MAX_BATCH_PATHS);
    }
  }));
  const activeQueue = media.signQueues.get(bucket);
  if (activeQueue && activeQueue.entries.size > 0 && activeQueue.timer === undefined) {
    activeQueue.timer = setTimeout(() => {
      activeQueue.timer = undefined;
      while (activeQueue.entries.size > 0) {
        flushBucketSignQueue(scope, media, bucket, activeQueue, SIGN_MAX_BATCH_PATHS);
      }
    }, SIGN_COALESCE_WINDOW_MS);
    if (!activeQueue.hasForeground) unrefTimer(activeQueue.timer);
  }
  return Promise.all(promises).then(results =>
    new Map(results.flatMap(([path, url]) => url === undefined ? [] : [[fieldMediaPathKey(bucket, path), url] as const])),
  );
}

async function signFieldMediaPathsInternal(
  scope: FieldImageScope,
  bucket: string,
  paths: string[],
  signal?: AbortSignal,
  background = false,
) {
  signal?.throwIfAborted();
  if (!paths.length) return new Map<string, string>();
  const bearer = await mapRequestBearer(scope.client, scope.userId, signal);
  const media = fieldMediaCache(scope);
  const urls = await raceAbort(
    media.urls.read(
      paths.map(path => fieldMediaPathKey(bucket, path)),
      async keys => {
        const missing = keys.map(key => (JSON.parse(key) as [string, string])[1]);
        return enqueueSignPaths(scope, media, bucket, missing, bearer, background);
      },
      background ? { unref: true } : undefined,
    ),
    signal,
  );
  await mapRequestBearer(scope.client, scope.userId, signal);
  return new Map(paths.flatMap(path => {
    const url = urls.get(fieldMediaPathKey(bucket, path));
    return url ? [[path, url] as const] : [];
  }));
}

export function signFieldMediaPaths(scope: FieldImageScope, bucket: string, paths: string[], signal?: AbortSignal) {
  return signFieldMediaPathsInternal(scope, bucket, paths, signal, false);
}

function revalidateAttachmentGrantInBackground(scope: FieldImageScope, bucket: string, path: string, key: string) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  const media = fieldMediaCache(scope);
  if (media.urls.hasActive(key)) return;
  void signFieldMediaPathsInternal(scope, bucket, [path], undefined, true).catch(() => {});
}

export function discardOtherFieldMediaActors(client: SupabaseClient, userId: string | null) {
  const entries = scopes.get(client);
  if (!entries) return;
  for (const [key, cache] of entries) {
    if (userId !== null && JSON.parse(key)[0] === userId) continue;
    cancelSignQueues(cache);
    cache.albums.clear();
    cache.urls.clear();
    entries.delete(key);
  }
}

class CorruptedAttachmentBytes extends Error {}

export async function readFieldAttachmentBytes(scope: FieldImageScope, bucket: string, path: string,
  download: (signal: AbortSignal) => Promise<Blob>, verify: (bytes: Blob) => Promise<boolean>, signal?: AbortSignal, preload?: FieldPreloadBudget) {
  signal?.throwIfAborted();
  const cache = fieldImageBytes(scope.client);
  const key = fieldMediaPathKey(bucket, path);
  const readOptions: FieldImageReadOptions | undefined = isMapBackgroundBucket(bucket)
    ? { timeoutMs: MAP_BACKGROUND_DOWNLOAD_TIMEOUT_MS, maxBytes: MAP_BACKGROUND_MAX_CACHE_BYTES }
    : undefined;
  let cacheHit = false;
  try {
    const bytes = await raceAbort(
      cache.read(
        scope,
        key,
        fieldPrivateImageAge,
        async active => ({ blob: await download(active) }),
        async (_active, cachedBytes) => {
          if (!await verify(cachedBytes)) throw new CorruptedAttachmentBytes();
          cacheHit = true;
        },
        preload,
        readOptions,
      ),
      signal,
    );
    signal?.throwIfAborted();
    if (cacheHit) {
      // Non-blocking online SWR revalidation: evicts cached bytes only on explicit
      // 401/403/omission while leaving offline/503/timeout hits intact.
      revalidateAttachmentGrantInBackground(scope, bucket, path, key);
    }
    return bytes;
  } catch (cause) {
    signal?.throwIfAborted();
    if (!(cause instanceof CorruptedAttachmentBytes)) throw cause;
    await cache.clear(scope, key);
    signal?.throwIfAborted();
    // Corrupted cached bytes are cleared and re-fetched into the local cache.
    const repaired = await raceAbort(
      cache.read(
        scope,
        key,
        fieldPrivateImageAge,
        async active => ({ blob: await download(active) }),
        undefined,
        preload,
        readOptions,
      ),
      signal,
    );
    signal?.throwIfAborted();
    return repaired;
  }
}
