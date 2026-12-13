import type { SupabaseClient } from '@supabase/supabase-js';
import { deleteFieldImageBytes, readFieldImageBytes, retainFieldImageByteActor, writeFieldImageBytes, type FieldImageByteScope, type FieldPreloadBudget } from './field-image-byte-store.ts';
import { withFieldRequestDeadline } from './field-operations.ts';

export type FieldImageScope = FieldImageByteScope & { client: SupabaseClient };
export type FieldImageResource = { scope: FieldImageScope; bucket?: string; path?: string };
export class DirectImageFallback extends Error {
  readonly url: string;
  constructor(url: string, message?: string) {
    super(message);
    this.url = url;
  }
}
type Download = { blob: Blob; retain?: boolean; maxAge?: number };
const day = 86_400_000;
export const fieldPrivateImageAge = 7 * day;
export const fieldExternalImageAge = 60 * 60_000;
export const MAP_BACKGROUND_DOWNLOAD_TIMEOUT_MS = 60_000;
export const MAP_BACKGROUND_MAX_CACHE_BYTES = 20 * 1024 * 1024;
export type FieldImageReadOptions = { timeoutMs?: number; maxBytes?: number };
const memoryLimit = 24 * 1024 * 1024;
const imageLimit = 10 * 1024 * 1024;

export function isMapBackgroundBucket(bucket?: string): boolean {
  return bucket === 'stallrun-event-maps' || bucket === 'stallrun-map-drafts';
}

const disk = { read: readFieldImageBytes, write: writeFieldImageBytes, remove: deleteFieldImageBytes };
const scopeKey = (scope: FieldImageByteScope) => JSON.stringify([scope.userId, scope.teamId, scope.eventId]);

// A hot image and any open <img> elements share one browser decode identity.
const views = new WeakMap<Blob, { references: number; url?: string }>();
function retainBlob(blob: Blob) {
  let record = views.get(blob);
  if (!record) { record = { references: 0 }; views.set(blob, record); }
  record.references++;
  return record;
}
function releaseBlob(blob: Blob) {
  const record = views.get(blob);
  if (record && --record.references === 0) {
    if (record.url) URL.revokeObjectURL(record.url);
    views.delete(blob);
  }
}
export function openFieldImageBlob(blob: Blob) {
  const record = retainBlob(blob);
  try { record.url ??= URL.createObjectURL(blob); }
  catch (error) { releaseBlob(blob); throw error; }
  return { url: record.url, release: () => releaseBlob(blob) };
}

/** One in-flight transfer per scoped resource. Mounted images own their object URLs. */
export class FieldImageBytes {
  private memory = new Map<string, { scope: FieldImageByteScope; key: string; blob: Blob; expires: number }>();
  private size = 0;
  private pending = new Map<string, { scope: FieldImageByteScope; key: string; controller: AbortController; value: Promise<Blob> }>();
  private writes = new Map<string, { scope: FieldImageByteScope; key: string; controller: AbortController; done: Promise<void> }>();
  private storage: typeof disk;
  private capacity: number;
  private removing = Promise.resolve();
  private actor: string | null | undefined;

  constructor(storage = disk, capacity = memoryLimit) {
    this.storage = storage;
    this.capacity = capacity;
  }

  private evict(id: string) {
    const row = this.memory.get(id);
    if (row) {
      this.size -= row.blob.size;
      this.memory.delete(id);
      releaseBlob(row.blob);
    }
  }

  private remember(id: string, scope: FieldImageByteScope, key: string, blob: Blob, expires: number) {
    if (blob.size > this.capacity) return;
    retainBlob(blob);
    this.memory.set(id, { scope, key, blob, expires });
    this.size += blob.size;
    while (this.size > this.capacity || this.memory.size > 64) this.evict(this.memory.keys().next().value!);
  }

  private write(scope: FieldImageByteScope, id: string, key: string, blob: Blob, lifetime: number, preload?: FieldPreloadBudget, maxSingleBytes?: number) {
    // Display immediately. Account/scope invalidation also cancels a pending write.
    const previous = this.writes.get(id);
    previous?.controller.abort();
    const writer = new AbortController();
    const done = Promise.resolve(previous?.done).then(() => {
      if (!writer.signal.aborted) return this.storage.write(scope, key, blob, lifetime, writer.signal, preload, maxSingleBytes);
    }).catch(() => {}).finally(() => {
      if (this.writes.get(id)?.controller === writer) this.writes.delete(id);
    });
    this.writes.set(id, { scope, key, controller: writer, done });
  }

  private clearMatching(matches: (scope: FieldImageByteScope, key: string) => boolean) {
    for (const [id, row] of this.memory) if (matches(row.scope, row.key)) this.evict(id);
    for (const [id, row] of this.writes) if (matches(row.scope, row.key)) {
      this.writes.delete(id);
      row.controller.abort();
    }
    for (const [id, row] of this.pending) if (matches(row.scope, row.key)) {
      this.pending.delete(id);
      row.controller.abort();
    }
  }

  setActor(userId: string | null) {
    this.actor = userId;
    this.clearMatching(scope => scope.userId !== userId);
  }

  clear(scope: FieldImageByteScope, key?: string) {
    this.clearMatching((other, resource) => scopeKey(scope) === scopeKey(other) && (key === undefined || key === resource));
    // A retry for a damaged image must wait for its old durable copy to be deleted.
    this.removing = this.removing.then(() => this.storage.remove(scope, key));
    return this.removing;
  }

  async finishWrites(scope: FieldImageByteScope) {
    await Promise.all([...this.writes.values()].filter(row => scopeKey(row.scope) === scopeKey(scope)).map(row => row.done));
  }

  async read(scope: FieldImageByteScope, key: string, maxAge: number, download: (signal: AbortSignal) => Promise<Download>,
    authorizeHit?: (signal: AbortSignal, bytes: Blob, fromDisk: boolean) => Promise<void>, preload?: FieldPreloadBudget, options?: FieldImageReadOptions): Promise<Blob> {
    if (this.actor !== undefined && scope.userId !== this.actor) throw new Error('图片所属账号已变更。');
    const maxBytes = options?.maxBytes ?? imageLimit;
    const timeoutMs = options?.timeoutMs;
    const id = JSON.stringify([scopeKey(scope), key]);
    const underway = this.pending.get(id);
    if (underway) return underway.value;
    const controller = new AbortController();
    const value = withFieldRequestDeadline(controller.signal, async signal => {
      await this.removing;
      signal.throwIfAborted();
      const cached = this.memory.get(id);
      const current = cached && cached.expires > Date.now() ? cached : undefined;
      if (cached && !current) this.evict(id);
      if (!current) await this.writes.get(id)?.done;
      const diskHit = current ? undefined : await this.storage.read(scope, key, maxAge);
      signal.throwIfAborted();
      const hit = current?.blob ?? diskHit?.blob;
      if (hit) {
        if (authorizeHit) await authorizeHit(signal, hit, !current);
        signal.throwIfAborted();
        if (current) {
          if (preload) this.write(scope, id, key, hit, Math.max(0, current.expires - Date.now()), preload, maxBytes);
          if (this.memory.get(id) === current) {
            this.memory.delete(id);
            this.memory.set(id, current);
          }
          return current.blob;
        }
        if (diskHit) this.remember(id, scope, key, hit, diskHit.expires);
        return hit;
      }
      const { blob, retain = true, maxAge: responseAge = maxAge } = await download(signal);
      signal.throwIfAborted();
      const lifetime = Math.min(maxAge, responseAge);
      if (retain && lifetime > 0 && blob.size > 0 && blob.size <= maxBytes) {
        this.remember(id, scope, key, blob, Date.now() + lifetime);
        this.write(scope, id, key, blob, lifetime, preload, maxBytes);
      }
      return blob;
    }, timeoutMs).finally(() => { if (this.pending.get(id)?.controller === controller) this.pending.delete(id); });
    this.pending.set(id, { scope, key, controller, value });
    return value;
  }
}

const clients = new WeakMap<SupabaseClient, FieldImageBytes>();
export function fieldImageBytes(client: SupabaseClient) {
  let cache = clients.get(client);
  if (!cache) { cache = new FieldImageBytes(); clients.set(client, cache); }
  return cache;
}

export function syncFieldImageByteActor(client: SupabaseClient, userId: string | null) {
  fieldImageBytes(client).setActor(userId);
  return retainFieldImageByteActor(userId);
}

export function fieldImageResourceKey(resource: FieldImageResource, url?: string) {
  if (resource.bucket && resource.path) return JSON.stringify([resource.bucket, resource.path]);
  if (!url || !/^https?:\/\//i.test(url)) return;
  try {
    const parsed = new URL(url);
    // A legacy bearer URL is an expiring capability, not a public cache identity.
    if (parsed.username || parsed.password || /\/object\/sign\//i.test(parsed.pathname) ||
        [...parsed.searchParams.keys()].some(name => /token|signature|credential|expires|^sig$|^x-amz-/i.test(name))) return;
    return JSON.stringify(['external', url]);
  } catch { return; }
}

export async function fetchFieldImageBlob(url: string, signal: AbortSignal, external: boolean, maxBytes = imageLimit): Promise<Download> {
  const reply = await fetch(url, { signal, cache: external ? 'default' : 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (!reply.ok || Number(reply.headers.get('content-length')) > maxBytes) throw new Error('图片由浏览器直接显示。');
  const contentType = reply.headers.get('content-type')?.split(';')[0] || '';
  if (contentType && !contentType.startsWith('image/') && contentType !== 'application/octet-stream') throw new Error('无法读取图片数据。');
  const reader = reply.body?.getReader();
  if (!reader) throw new Error('图片由浏览器直接显示。');
  const parts: ArrayBuffer[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) { await reader.cancel(); throw new Error('图片由浏览器直接显示。'); }
      parts.push(new Uint8Array(value).buffer);
    }
  } finally { reader.releaseLock(); }
  if (!size) throw new Error('图片为空。');
  const policy = reply.headers.get('cache-control') ?? '';
  const maxAge = /(?:^|,)\s*max-age\s*=\s*"?(\d+)/i.exec(policy);
  const age = Math.max(0, Number(reply.headers.get('age')) || 0);
  const originDate = Date.parse(reply.headers.get('date') ?? '');
  const expires = Date.parse(reply.headers.get('expires') ?? '');
  const elapsed = Math.max(age * 1000, Number.isFinite(originDate) ? Date.now() - originDate : 0);
  const freshness = maxAge ? Number(maxAge[1]) * 1000 - elapsed : expires - Date.now();
  return { blob: new Blob(parts, { type: contentType }),
    maxAge: external ? Math.max(0, freshness) || 0 : undefined,
    retain: !external || (freshness > 0 && !/\b(no-store|no-cache)\b/i.test(policy) &&
      reply.headers.get('vary')?.trim() !== '*' && !/no-cache/i.test(reply.headers.get('pragma') ?? '')) };
}
