import Dexie, { type Table } from 'dexie';

export type FieldImageByteScope = { userId: string; teamId: string; eventId: string };
export type FieldImageCacheSummary = {
  count: number;
  preloadedCount: number;
  bytes: number;
  updatedAt: number | null;
  manifestTotal?: number;
  manifestReadyCount?: number;
};
export type FieldImageManifestRecord = {
  total: number;
  hashes?: string[];
  updatedAt: number;
};

const MiB = 1024 * 1024;
export const fieldImageByteLimits = { bytes: 64 * MiB, count: 160, single: 10 * MiB } as const;
const manifestTotalStorageKey = 'stallrun.fieldImagePreloadManifest.v1';

type ManifestTotalStore = { userId: string; scopes: Record<string, FieldImageManifestRecord> };

type ImageSize = { id: string; size: number; lastUsed: number; expiresAt: number };
export type FieldPreloadBudget = { bytes: number; count: number };
type Metadata = ImageSize & { scope: string; userId: string; storedAt: number; preloaded?: boolean };
type StoredImage = { id: string; blob: Blob };

const db = new Dexie('stallrun-field-image-bytes');
db.version(1).stores({ metadata: 'id, userId, scope, lastUsed', images: 'id' });
const metadata: Table<Metadata, string> = db.table('metadata');
const images: Table<StoredImage, string> = db.table('images');

function scopeKey({ userId, teamId, eventId }: FieldImageByteScope) {
  return JSON.stringify([userId, teamId, eventId]);
}

function readManifestTotalStore(): ManifestTotalStore | undefined {
  if (typeof localStorage === 'undefined') return undefined;
  try {
    const raw = localStorage.getItem(manifestTotalStorageKey);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as Partial<ManifestTotalStore> | null;
    if (!parsed || typeof parsed.userId !== 'string' || !parsed.scopes || typeof parsed.scopes !== 'object') return undefined;
    return { userId: parsed.userId, scopes: parsed.scopes as Record<string, FieldImageManifestRecord> };
  } catch { return undefined; }
}

function writeManifestTotalStore(store: ManifestTotalStore | null) {
  if (typeof localStorage === 'undefined') return;
  try {
    if (!store || !Object.keys(store.scopes).length) localStorage.removeItem(manifestTotalStorageKey);
    else localStorage.setItem(manifestTotalStorageKey, JSON.stringify(store));
  } catch { /* Storage may be restricted in private browsing. */ }
}

export async function fieldImageByteKeyHash(key: string): Promise<string> {
  // Imported external URLs can contain private query strings. Store only their digest.
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
}

export async function fieldImageByteId(scope: FieldImageByteScope, key: string): Promise<string> {
  return JSON.stringify([scopeKey(scope), await fieldImageByteKeyHash(key)]);
}

export async function writeFieldImagePreloadManifest(scope: FieldImageByteScope, keys: readonly string[]): Promise<void> {
  const unique = [...new Set(keys.filter(Boolean))];
  const hashes: string[] = [];
  for (let index = 0; index < unique.length; index += 100) {
    const batch = await Promise.all(unique.slice(index, index + 100).map(key => fieldImageByteKeyHash(key)));
    hashes.push(...batch);
  }
  const existing = readManifestTotalStore();
  const scopes = existing && existing.userId === scope.userId ? { ...existing.scopes } : {};
  scopes[scopeKey(scope)] = { total: hashes.length, hashes, updatedAt: Date.now() };
  writeManifestTotalStore({ userId: scope.userId, scopes });
}

export function writeFieldImagePreloadManifestTotal(scope: FieldImageByteScope, total: number): void {
  if (!Number.isFinite(total) || total < 0) return;
  const existing = readManifestTotalStore();
  const scopes = existing && existing.userId === scope.userId ? { ...existing.scopes } : {};
  scopes[scopeKey(scope)] = { total: Math.floor(total), updatedAt: Date.now() };
  writeManifestTotalStore({ userId: scope.userId, scopes });
}

export function readFieldImagePreloadManifest(scope: FieldImageByteScope): FieldImageManifestRecord | undefined {
  const store = readManifestTotalStore();
  if (!store || store.userId !== scope.userId) return undefined;
  const record = store.scopes[scopeKey(scope)];
  if (!record || !Number.isFinite(record.total) || record.total < 0) return undefined;
  const hashes = Array.isArray(record.hashes) && record.hashes.every(item => typeof item === 'string')
    ? record.hashes
    : undefined;
  return {
    total: hashes ? hashes.length : Math.floor(record.total),
    ...(hashes ? { hashes } : {}),
    updatedAt: Number.isFinite(record.updatedAt) ? record.updatedAt : 0,
  };
}

export function readFieldImagePreloadManifestTotal(scope: FieldImageByteScope): number | undefined {
  return readFieldImagePreloadManifest(scope)?.total;
}

export function summarizeFieldImageCacheRows(
  rows: readonly Pick<Metadata, 'id' | 'size' | 'storedAt' | 'expiresAt' | 'preloaded'>[],
  scope: FieldImageByteScope,
  now = Date.now(),
  manifest?: FieldImageManifestRecord,
): FieldImageCacheSummary {
  const scoped = scopeKey(scope);
  const manifestIds = manifest?.hashes
    ? new Set(manifest.hashes.map(hex => JSON.stringify([scoped, hex])))
    : undefined;
  let count = 0;
  let preloadedCount = 0;
  let bytes = 0;
  let updatedAt: number | null = null;
  let manifestReadyCount = 0;
  for (const row of rows) {
    if (row.expiresAt <= now || row.storedAt > now) continue;
    count++;
    if (row.preloaded) preloadedCount++;
    bytes += row.size;
    if (updatedAt === null || row.storedAt > updatedAt) updatedAt = row.storedAt;
    if (manifestIds?.has(row.id)) manifestReadyCount++;
  }
  return {
    count,
    preloadedCount,
    bytes,
    updatedAt,
    ...(manifest !== undefined ? { manifestTotal: manifest.total } : {}),
    ...(manifestIds !== undefined ? { manifestReadyCount } : {}),
  };
}

export async function readFieldImageCacheSummary(scope: FieldImageByteScope): Promise<FieldImageCacheSummary> {
  const manifest = readFieldImagePreloadManifest(scope);
  const empty = summarizeFieldImageCacheRows([], scope, Date.now(), manifest);
  if (typeof indexedDB === 'undefined') return empty;
  try {
    const rows = await metadata.where('scope').equals(scopeKey(scope)).toArray();
    return summarizeFieldImageCacheRows(rows, scope, Date.now(), manifest);
  } catch {
    return empty;
  }
}

async function imageId(scope: FieldImageByteScope, key: string) {
  return fieldImageByteId(scope, key);
}

export function fieldImageByteEvictions(rows: readonly ImageSize[], incoming: Pick<ImageSize, 'id' | 'size'>, now: number, limit: FieldPreloadBudget = fieldImageByteLimits) {
  const expired: string[] = [];
  const retained: ImageSize[] = [];
  let bytes = incoming.size;
  for (const entry of rows) {
    if (entry.id === incoming.id) continue;
    if (entry.expiresAt <= now) expired.push(entry.id);
    else {
      bytes += entry.size;
      retained.push(entry);
    }
  }
  retained.sort((a, b) => a.lastUsed - b.lastUsed);
  let count = retained.length + 1;
  for (const entry of retained) {
    if (bytes <= limit.bytes && count <= limit.count) break;
    expired.push(entry.id);
    bytes -= entry.size;
    count--;
  }
  return expired;
}

function removeImages(ids: string[]) {
  return Promise.all([metadata.bulkDelete(ids), images.bulkDelete(ids)]);
}

export async function readFieldImageBytes(scope: FieldImageByteScope, key: string, maxAgeMs: number): Promise<{ blob: Blob; expires: number } | undefined> {
  if (!key || !(maxAgeMs > 0) || typeof indexedDB === 'undefined') return;
  try {
    const id = await imageId(scope, key);
    return await db.transaction('rw', metadata, images, async () => {
      const record = await metadata.get(id);
      if (!record) return;
      const now = Date.now();
      const expires = Math.min(record.expiresAt, record.storedAt + maxAgeMs);
      if (now < record.storedAt || now >= expires) {
        await removeImages([id]);
        return;
      }
      const body = await images.get(id);
      if (!body || !(body.blob instanceof Blob) || body.blob.size !== record.size) {
        await removeImages([id]);
        return;
      }
      // Use a logical access counter, including across tabs and reads within the same millisecond.
      const newest = await metadata.orderBy('lastUsed').last();
      await metadata.update(id, { lastUsed: (newest?.lastUsed ?? 0) + 1 });
      return { blob: body.blob, expires };
    });
  } catch { return undefined; }
}

export function fieldPreloadBudget(estimate?: StorageEstimate, existingBytes = 0): FieldPreloadBudget {
  const quota = estimate?.quota, usage = estimate?.usage;
  const bytes = typeof quota === 'number' && Number.isFinite(quota) && typeof usage === 'number' && Number.isFinite(usage)
    ? Math.min(512 * MiB, existingBytes + Math.floor(Math.max(0, quota - usage) / 2))
    : Math.max(existingBytes, 128 * MiB);
  return { bytes: Math.min(bytes, 512 * MiB), count: 4096 };
}

/** Build the key index once. Progress checks read metadata only, never the image bodies. */
export async function fieldPreloadInventory(scope: FieldImageByteScope, keys: readonly string[]) {
  if (typeof indexedDB === 'undefined') throw new Error('此浏览器无法保存图片缓存。');
  const byId = new Map<string, string>();
  const scoped = scopeKey(scope);
  for (let index = 0; index < keys.length; index += 100) {
    await Promise.all(keys.slice(index, index + 100).map(async key => byId.set(await imageId(scope, key), key)));
  }
  let all: Metadata[];
  try { all = await metadata.toArray(); }
  catch { throw new Error('浏览器未开放本机图片缓存，请检查储存空间后重试。'); }
  const estimate = await navigator.storage?.estimate?.().catch(() => undefined);
  const budget = fieldPreloadBudget(estimate, all.reduce((sum, row) => sum + row.size, 0));

  return { budget,
    read: async () => {
      const rows = await metadata.where('scope').equals(scoped).toArray();
      const now = Date.now();
      const entries = new Map<string, number>();
      for (const row of rows) {
        const key = byId.get(row.id);
        if (key && row.expiresAt > now && row.storedAt <= now) entries.set(key, row.size);
      }
      return entries;
    },
    promote: async (allowed: ReadonlySet<string>) => {
      let changed = false;
      await db.transaction('rw', metadata, images, async () => {
        const rows = await metadata.toArray();
        let lastUsed = rows.reduce((n, row) => Math.max(n, row.lastUsed), 0);
        const promoted = rows.filter(row => !row.preloaded && row.scope === scoped && allowed.has(byId.get(row.id) ?? ''));
        if (!promoted.length) return;
        let pool = rows.filter(row => row.preloaded);
        for (const row of promoted) {
          if (row.size > budget.bytes) continue;
          const remove = fieldImageByteEvictions(pool, row, Date.now(), budget);
          if (remove.length) {
            await removeImages(remove);
            const ids = new Set(remove);
            pool = pool.filter(existing => !ids.has(existing.id));
          }
          const next = { ...row, preloaded: true, lastUsed: ++lastUsed };
          await metadata.put(next);
          pool.push(next);
          changed = true;
        }
      });
      return changed;
    },
  };
}

export async function writeFieldImageBytes(scope: FieldImageByteScope, key: string, blob: Blob, maxAgeMs: number, signal?: AbortSignal, preload?: FieldPreloadBudget, maxSingleBytes: number = fieldImageByteLimits.single): Promise<void> {
  if (!key || !blob.size || blob.size > maxSingleBytes || (preload && blob.size > preload.bytes) || !Number.isFinite(maxAgeMs) || maxAgeMs <= 0 ||
    signal?.aborted || typeof indexedDB === 'undefined') return;
  try {
    const id = await imageId(scope, key);
    if (signal?.aborted) return;
    await db.transaction('rw', metadata, images, async () => {
      // Scan metadata only. A cache at its limit must never deserialize 64 MiB of cached bodies just to evict one.
      const rows = await metadata.toArray();
      if (signal?.aborted) return;
      const storedAt = Date.now();
      const retained = rows.find(row => row.id === id);
      const preloaded = Boolean(preload || (retained?.preloaded && retained.expiresAt > storedAt));
      const pool = rows.filter(row => Boolean(row.preloaded) === preloaded);
      const budget = preload ?? (preloaded ? { bytes: 512 * MiB, count: 4096 } : fieldImageByteLimits);
      const remove = fieldImageByteEvictions(pool, { id, size: blob.size }, storedAt, budget);
      const lastUsed = rows.reduce((latest, entry) => Math.max(latest, entry.lastUsed), 0) + 1;
      if (remove.length) await removeImages(remove);
      await images.put({ id, blob });
      await metadata.put({ id, scope: scopeKey(scope), userId: scope.userId, size: blob.size,
        storedAt, preloaded, expiresAt: storedAt + maxAgeMs, lastUsed });
    });
  } catch { /* Private browsing and quota failures leave normal image loading available. */ }
}

export async function deleteFieldImageBytes(scope: FieldImageByteScope, key?: string): Promise<void> {
  if (key === undefined) {
    const store = readManifestTotalStore();
    if (store && store.userId === scope.userId && Object.hasOwn(store.scopes, scopeKey(scope))) {
      const nextScopes = { ...store.scopes };
      delete nextScopes[scopeKey(scope)];
      writeManifestTotalStore({ userId: store.userId, scopes: nextScopes });
    }
  }
  if (typeof indexedDB === 'undefined') return;
  try {
    const id = key === undefined ? undefined : await imageId(scope, key);
    await db.transaction('rw', metadata, images, async () => {
      const ids = id === undefined ? await metadata.where('scope').equals(scopeKey(scope)).primaryKeys() : [id];
      await removeImages(ids);
    });
  } catch { /* Browser storage may be unavailable. */ }
}

export async function retainFieldImageByteActor(userId: string | null): Promise<void> {
  const store = readManifestTotalStore();
  if (store && (userId === null || store.userId !== userId)) writeManifestTotalStore(null);
  if (typeof indexedDB === 'undefined') return;
  try {
    await db.transaction('rw', metadata, images, async () => {
      if (userId === null) {
        await Promise.all([metadata.clear(), images.clear()]);
      } else {
        await removeImages(await metadata.where('userId').notEqual(userId).primaryKeys());
      }
    });
  } catch { /* Browser storage may be unavailable. */ }
}
