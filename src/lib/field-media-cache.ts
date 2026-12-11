import { signManagedMediaPaths, mediaUrlExpiresAt } from './media-storage.ts';
import type { FieldPreloadBudget } from './field-image-byte-store.ts';
import type { SupabaseClient } from '@supabase/supabase-js';
import { withFieldRequestDeadline } from './field-operations.ts';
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

  clear() { this.entries.clear(); }

  forget(keys: readonly string[]) {
    for (const key of keys) this.entries.delete(key);
  }

  async read(keys: readonly string[], fetch: (missing: string[], signal: AbortSignal) => Promise<Map<string,T>>) {
    const unique = [...new Set(keys)];
    const now = Date.now();
    const missing = unique.filter(key => {
      const entry = this.entries.get(key);
      return !entry || entry.expires <= now;
    });
    if (missing.length) {
      const batch = withFieldRequestDeadline(new AbortController().signal, signal => fetch(missing, signal));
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

type Scope = { client: SupabaseClient; teamId: string; eventId: string; userId: string };
type Media = { urls: FieldMediaCache<string>; albums: FieldMediaCache<FieldPhoto[]> };
const scopes = new WeakMap<SupabaseClient, Map<string, Media>>();
const scopeKey = (scope: Scope) => JSON.stringify([scope.userId, scope.teamId, scope.eventId]);

export function fieldMediaCache(scope: Scope) {
  let byScope = scopes.get(scope.client);
  if (!byScope) { byScope = new Map(); scopes.set(scope.client, byScope); }
  const key = scopeKey(scope);
  let cache = byScope.get(key);
  if (!cache) {
    cache = { urls: new FieldMediaCache<string>(80_000, 384, mediaUrlExpiresAt), albums: new FieldMediaCache<FieldPhoto[]>(40_000, 64) };
    byScope.set(key, cache);
  }
  return cache;
}

export function releaseFieldMediaCache(scope: Scope) {
  const group = scopes.get(scope.client);
  const cache = group?.get(scopeKey(scope));
  cache?.urls.clear();
  cache?.albums.clear();
  group?.delete(scopeKey(scope));
}

export function clearFieldMediaCache(scope: Scope) {
  releaseFieldMediaCache(scope);
  return fieldImageBytes(scope.client).clear(scope);
}

export const fieldMediaPathKey = (bucket: string, path: string) => JSON.stringify([bucket, path]);

export async function signFieldMediaPaths(scope: FieldImageScope, bucket: string, paths: string[], signal?: AbortSignal) {
  const bearer = await mapRequestBearer(scope.client, scope.userId, signal);
  const urls = await fieldMediaCache(scope).urls.read(paths.map(path => fieldMediaPathKey(bucket, path)), async (keys, active) => {
    const missing = keys.map(key => (JSON.parse(key) as [string, string])[1]);
    const signed = await signManagedMediaPaths(scope.client, bucket, missing, 120, active, bearer);
    await mapRequestBearer(scope.client, scope.userId, active);
    return new Map([...signed].map(([path, url]) => [fieldMediaPathKey(bucket, path), url]));
  });
  await mapRequestBearer(scope.client, scope.userId, signal);
  return new Map(paths.flatMap(path => {
    const url = urls.get(fieldMediaPathKey(bucket, path));
    return url ? [[path, url] as const] : [];
  }));
}

export function discardOtherFieldMediaActors(client: SupabaseClient, userId: string | null) {
  const entries = scopes.get(client);
  if (!entries) return;
  for (const [key, cache] of entries) {
    if (userId !== null && JSON.parse(key)[0] === userId) continue;
    cache.albums.clear();
    cache.urls.clear();
    entries.delete(key);
  }
}

class RecheckAttachmentAccess extends Error {}

export async function readFieldAttachmentBytes(scope: FieldImageScope, bucket: string, path: string,
  download: (signal: AbortSignal) => Promise<Blob>, verify: (bytes: Blob) => Promise<boolean>, signal?: AbortSignal, preload?: FieldPreloadBudget) {
  signal?.throwIfAborted();
  const cache = fieldImageBytes(scope.client);
  const key = fieldMediaPathKey(bucket, path);
  const readOptions: FieldImageReadOptions | undefined = isMapBackgroundBucket(bucket)
    ? { timeoutMs: MAP_BACKGROUND_DOWNLOAD_TIMEOUT_MS, maxBytes: MAP_BACKGROUND_MAX_CACHE_BYTES }
    : undefined;
  try {
    const bytes = await cache.read(scope, key, fieldPrivateImageAge,
      async active => ({ blob: await download(active) }), async (active, bytes, fromDisk) => {
        if (fromDisk && !await verify(bytes)) throw new RecheckAttachmentAccess();
        try {
          if ((await signFieldMediaPaths(scope, bucket, [path], active)).has(path)) return;
        } catch { active.throwIfAborted(); }
        throw new RecheckAttachmentAccess();
      }, preload, readOptions);
    signal?.throwIfAborted();
    return bytes;
  } catch (cause) {
    signal?.throwIfAborted();
    if (!(cause instanceof RecheckAttachmentAccess)) throw cause;
    await cache.clear(scope, key);
    signal?.throwIfAborted();
    // A damaged body or unavailable signature requires a fresh authenticated download.
    return withFieldRequestDeadline(signal ?? new AbortController().signal, download, readOptions?.timeoutMs);
  }
}
