import { listManagedEventFieldPhotos } from './media-storage.ts';
import { loadCloudDemandTasks, type CloudDemandTask, type FieldDemandImage } from './cloud-demand.ts';
import { taskBoothPhoto, taskCatalogImages, taskProductImages } from './field-task-images.ts';
import { listBoothPurchaseNotePaths } from './field-booth-purchase.ts';
import { downloadFieldChatImage } from './field-chat.ts';
import { downloadFieldTaskCommentImage } from './field-task-comments.ts';
import { fieldImageByteLimits, fieldPreloadInventory, writeFieldImagePreloadManifest, type FieldPreloadBudget } from './field-image-byte-store.ts';
import {
  fetchFieldImageBlob,
  fieldExternalImageAge,
  fieldImageBytes,
  fieldImageResourceKey,
  fieldPrivateImageAge,
  isMapBackgroundBucket,
  MAP_BACKGROUND_DOWNLOAD_TIMEOUT_MS,
  MAP_BACKGROUND_MAX_CACHE_BYTES,
  type FieldImageScope,
} from './field-image-bytes.ts';
import { fieldMediaPathKey, signFieldMediaPaths } from './field-media-cache.ts';
import {
  countCachedEventMapGeometries,
  loadEventFieldMap,
  loadEventMaps,
  validFieldMapImagePath,
  type EventMapGeometryCacheStore,
  type EventMapRow,
} from './event-maps.ts';
import { mapRequestBearer } from './map-request-auth.ts';
import { loadFieldOperations, withFieldRequestDeadline, type FieldOperationsSnapshot } from './field-operations.ts';
import { loadEventDays } from './map-management.ts';
import {
  isConsistentFieldDataPair,
  purgeEventFieldOfflineCaches,
  readFieldOfflineReadCache,
  writeFieldOfflineReadCachePatch,
  type FieldOfflineReadCacheStore,
} from './field-offline-read-cache.ts';
import {
  readFieldAppShellReadiness,
  warmFieldLazyChunks,
  type FieldAppShellReadiness,
  type FieldChunkWarmupSummary,
} from './field-chunk-warmup.ts';
import { isAccessLostError, isSessionAccountChangedError } from './field-sync-watermarks.ts';
import { orderFieldEventMaps } from './field-event-menu.ts';
import { readFieldImageCacheSummary, type FieldImageCacheSummary } from './field-image-byte-store.ts';

type StoredItem = { kind: 'storage'; key: string; path: string; bucket: string; owner?: string; size?: number };
export type PreloadImage = StoredItem | { kind: 'external' | 'inline' | 'direct'; key: string; url: string };
export type PreloadProgress = {
  phase: 'collect' | 'maps' | 'load' | 'done'; total: number; processed: number; retained: number;
  failed: number; inline: number; notStored: number; partialDiscovery?: boolean;
  mapsTotal?: number; mapsReady?: number; mapsFailed?: number;
  snapshotSaved?: boolean; chunksWarmed?: boolean; appShellReady?: boolean;
};
export const initialPreloadProgress: PreloadProgress = { phase: 'collect', total: 0, processed: 0, retained: 0, failed: 0, inline: 0, notStored: 0 };
const demandBucket = 'stallrun-demand-images', photoBucket = 'stallrun-field-photos';
const chatBucket = 'stallrun-field-chat', commentBucket = 'stallrun-field-task-comments';
const pageSize = 100;
const PRELOAD_BATCH_SIZE = 100;
const PRELOAD_DOWNLOAD_CONCURRENCY = 6;

function stored(bucket: string, path: string, owner?: string, size?: number): StoredItem {
  return { kind: 'storage', key: fieldMediaPathKey(bucket, path), bucket, path, owner, size };
}

export function preloadDemandImages(scope: FieldImageScope, rows: readonly CloudDemandTask[]) {
  const images = new Map<string, PreloadImage>();
  function add(image?: FieldDemandImage | null) {
    if (!image) return;
    if (image.path) {
      const item = stored(demandBucket, image.path);
      images.set(item.key, item);
    } else if (image.url) {
      const url = image.url;
      const key = fieldImageResourceKey({ scope }, url);
      images.set(key ?? url, { key: key ?? url, url, kind: key ? 'external' : /^data:image\//i.test(url) ? 'inline' : 'direct' });
    }
  }
  for (const row of rows) {
    for (const image of taskCatalogImages(row)) add(image);
    for (const image of taskProductImages(row)) add(image);
    add(taskBoothPhoto(row));
    for (const image of row.boothTaskNote?.images ?? []) add(image);
    for (const image of row.orderNoteImages ?? []) add(image);
    for (const image of row.importedOrderNote?.images ?? []) add(image);
  }
  return [...images.values()];
}

async function workers<T>(rows: readonly T[], parallel: number, signal: AbortSignal, handle: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(parallel, rows.length) }, async () => {
    while (next < rows.length) {
      signal.throwIfAborted();
      await handle(rows[next++]);
    }
  }));
}

type BackgroundMeta = { bucket?: string; path?: string } | null;
type EmbeddedTemplate = { background?: BackgroundMeta } | null;
type ManifestRow = {
  id: string;
  image_paths?: string[];
  owner?: string;
  background?: BackgroundMeta;
  template?: EmbeddedTemplate | EmbeddedTemplate[];
  template_version?: EmbeddedTemplate | EmbeddedTemplate[];
  template_versions?: EmbeddedTemplate | EmbeddedTemplate[];
};

function extractMapBackground(row: ManifestRow): BackgroundMeta {
  const embedded = row.template ?? row.template_version ?? row.template_versions;
  if (Array.isArray(embedded)) return embedded[0]?.background ?? row.background ?? null;
  return embedded?.background ?? row.background ?? null;
}

async function attachmentRows(scope: FieldImageScope, table: 'field_chat_messages' | 'field_task_comments' | 'event_maps',
  signal: AbortSignal, consume: (row: ManifestRow) => void) {
  const fields = table === 'event_maps' ? 'id,template:template_versions(background)'
    : table === 'field_chat_messages' ? 'id,image_paths,owner:room_id' : 'id,image_paths,owner:task_id';
  let cursor = '';
  while (true) {
    const rows = await withFieldRequestDeadline(signal, async active => {
      const bearer = await mapRequestBearer(scope.client, scope.userId, active);
      let query = scope.client.from(table).select(fields).eq('team_id', scope.teamId).eq('event_id', scope.eventId);
      if (table !== 'event_maps') query = query.neq('image_paths', '{}');
      if (cursor) query = query.gt('id', cursor);
      const { data, error } = await query.order('id').limit(pageSize).setHeader('Authorization', bearer).abortSignal(active);
      if (error || !Array.isArray(data)) throw new Error('无法读取活动图片清单，请重试。');
      await mapRequestBearer(scope.client, scope.userId, active);
      return data as unknown as ManifestRow[];
    });
    for (const row of rows) {
      if (!row?.id || row.id <= cursor) throw new Error('活动图片清单有变化，请重试。');
      consume(row);
      cursor = row.id;
    }
    if (rows.length < pageSize) break;
  }
}

async function listPhotoDirectory(scope: FieldImageScope, directory: string, signal: AbortSignal,
  consume: (entry: {id?: string | null; name: string; metadata?: {size?: number} | null}) => void, skipForbidden = false) {
  let previous = '';
  for (let offset = 0; ; offset += pageSize) {
    const entries = await withFieldRequestDeadline(signal, async active => {
      const bearer = await mapRequestBearer(scope.client, scope.userId, active);
      const { data, error } = await scope.client.storage.from(photoBucket).setHeader('Authorization', bearer)
        .list(directory, { limit: pageSize, offset, sortBy: { column: 'name', order: 'asc' } }, { signal: active });
      await mapRequestBearer(scope.client, scope.userId, active);
      if (skipForbidden && error && Number(error.statusCode ?? error.status) === 403) return [];
      if (error || !data) throw new Error('无法读取活动实拍图清单，请重试。');
      return data;
    });
    for (const entry of entries) if (entry.name && !entry.name.includes('/')) consume(entry);
    if (entries.length < pageSize) break;
    const last = entries.at(-1)!.name;
    if (last === previous) throw new Error('实拍图清单有变化，请重试。');
    previous = last;
  }
}

async function collectLegacyEventFieldPhotos(scope: FieldImageScope, signal: AbortSignal,
  add: (photo: StoredItem) => void, update: () => void) {
  const root = scope.teamId + '/' + scope.eventId;
  const folders = new Set<string>();
  await listPhotoDirectory(scope, root, signal, entry => { if (!entry.id) folders.add(entry.name); });
  await workers([...folders], PRELOAD_DOWNLOAD_CONCURRENCY, signal, async taskId => {
    await listPhotoDirectory(scope, root + '/' + taskId, signal, entry => {
      if (entry.id) add(stored(photoBucket, root + '/' + taskId + '/' + entry.name, undefined, entry.metadata?.size));
    }, true);
    update();
  });
}

async function collectManagedEventFieldPhotos(scope: FieldImageScope, signal: AbortSignal,
  add: (photo: StoredItem) => void, update: () => void) {
  let cursor: string | null = null;
  do {
    const page = await withFieldRequestDeadline(signal, async active => {
      const bearer = await mapRequestBearer(scope.client, scope.userId, active);
      const result = await listManagedEventFieldPhotos(scope.client, scope.teamId, scope.eventId, cursor, active, bearer);
      await mapRequestBearer(scope.client, scope.userId, active);
      return result;
    });
    for (const row of page.items) add(stored(photoBucket, row.logical_path, undefined, row.byte_size));
    update();
    cursor = page.nextCursor;
  } while (cursor !== null);
}

export async function collectEventFieldPhotos(scope: FieldImageScope, signal: AbortSignal,
  add: (photo: StoredItem) => void, update: () => void) {
  await collectLegacyEventFieldPhotos(scope, signal, add, update);
  await collectManagedEventFieldPhotos(scope, signal, add, update);
}

export type FieldEventImageManifest = {
  images: PreloadImage[];
  partialDiscovery: boolean;
  failedSources: number;
};

export async function collectFieldEventImageManifest(
  scope: FieldImageScope,
  signal: AbortSignal,
  update?: (count: number) => void,
): Promise<FieldEventImageManifest> {
  const tier1Maps = new Map<string, PreloadImage>();
  const tier2Demand = new Map<string, PreloadImage>();
  const tier3Photos = new Map<string, PreloadImage>();
  const tier4Attachments = new Map<string, PreloadImage>();
  const seenKeys = new Set<string>();

  const notify = () => update?.(seenKeys.size);
  const record = (tier: Map<string, PreloadImage>, image: PreloadImage) => {
    tier.set(image.key, image);
    seenKeys.add(image.key);
  };

  let succeededSources = 0;
  let failedSources = 0;
  let firstError: unknown;
  const runSource = async <T>(work: () => Promise<T>): Promise<T | undefined> => {
    signal.throwIfAborted();
    try {
      const result = await work();
      signal.throwIfAborted();
      succeededSources++;
      return result;
    } catch (error) {
      signal.throwIfAborted();
      if (isSessionAccountChangedError(error)) throw error;
      failedSources++;
      if (firstError === undefined) firstError = error;
      return undefined;
    }
  };

  // Existing table and storage reads apply the same day, task and room RLS as normal screens.
  // Each source is fault-isolated so a transient failure in non-core media never blocks core maps/demand images.
  await Promise.all([
    // Tier 1: Map backgrounds
    runSource(async () => {
      await attachmentRows(scope, 'event_maps', signal, row => {
        const background = extractMapBackground(row);
        const path = background?.path;
        const bucket = background?.bucket ?? 'stallrun-event-maps';
        if (path && validFieldMapImagePath(scope.teamId, scope.eventId, bucket, path)) {
          record(tier1Maps, stored(bucket, path));
        }
      });
      notify();
    }),

    // Tier 2: Demand catalog/product/booth/order-note images + booth purchase note images
    (async () => {
      const tasks = await runSource(async () => {
        const rows = await withFieldRequestDeadline(signal, active =>
          loadCloudDemandTasks(scope.client, scope.teamId, scope.eventId, active, scope.userId), 60_000);
        for (const image of preloadDemandImages(scope, rows)) record(tier2Demand, image);
        notify();
        return rows;
      });
      if (!tasks?.length) return;
      const ids = tasks.map(row => row.taskId);
      await runSource(async () => {
        for (let after = 0; after < ids.length; after += pageSize) {
          const paths = await withFieldRequestDeadline(signal, active =>
            listBoothPurchaseNotePaths(scope.client, scope, ids.slice(after, after + pageSize), active));
          for (const path of paths) record(tier2Demand, stored('stallrun-booth-notes', path));
          notify();
        }
      });
    })(),

    // Tier 3a: Legacy storage field photos
    runSource(() => collectLegacyEventFieldPhotos(scope, signal, photo => record(tier3Photos, photo), notify)),

    // Tier 3b: Managed S3 field photos
    runSource(() => collectManagedEventFieldPhotos(scope, signal, photo => record(tier3Photos, photo), notify)),

    // Tier 4a: Chat image attachments
    runSource(async () => {
      await attachmentRows(scope, 'field_chat_messages', signal, row => {
        for (const path of row.image_paths ?? []) record(tier4Attachments, stored(chatBucket, path, row.owner));
      });
      notify();
    }),

    // Tier 4b: Task comment image attachments
    runSource(async () => {
      await attachmentRows(scope, 'field_task_comments', signal, row => {
        for (const path of row.image_paths ?? []) record(tier4Attachments, stored(commentBucket, path, row.owner));
      });
      notify();
    }),
  ]);

  signal.throwIfAborted();
  if (succeededSources === 0 && firstError !== undefined) throw firstError;

  const ordered = new Map<string, PreloadImage>();
  for (const tier of [tier1Maps, tier2Demand, tier3Photos, tier4Attachments]) {
    for (const [key, item] of tier) {
      if (!ordered.has(key)) ordered.set(key, item);
    }
  }
  update?.(ordered.size);
  return {
    images: [...ordered.values()],
    partialDiscovery: failedSources > 0,
    failedSources,
  };
}

export async function collectFieldEventImages(scope: FieldImageScope, signal: AbortSignal, update?: (count: number) => void): Promise<PreloadImage[]> {
  return (await collectFieldEventImageManifest(scope, signal, update)).images;
}

type PreloadIO = {
  prepare?: (items: PreloadImage[], signal: AbortSignal) => Promise<void>;
  budget: FieldPreloadBudget;
  stored: (keys: string[]) => Promise<Map<string, number>>;
  load: (item: StoredItem | Extract<PreloadImage, { url: string }>, signal: AbortSignal) => Promise<void>;
  finishWrites: () => Promise<void>;
};

/** Final totals use durable metadata after all writes/evictions, not successful responses. */
export async function warmEventImages(images: readonly PreloadImage[], io: PreloadIO, signal: AbortSignal, update: (progress: PreloadProgress) => void) {
  const unique = [...new Map(images.map(item => [item.key, item])).values()];
  const cacheable = unique.filter(item => item.kind === 'storage' || item.kind === 'external');
  const keys = cacheable.map(item => item.key);
  let retained = await io.stored(keys);
  const pending = cacheable.filter(item => !retained.has(item.key));
  const failed = new Set<string>();
  const inline = unique.filter(item => item.kind === 'inline').length;
  const progress: PreloadProgress = { ...initialPreloadProgress, phase: 'load', total: unique.length, retained: retained.size,
    processed: unique.length - pending.length, inline, notStored: unique.length - pending.length - inline - retained.size };
  update({ ...progress });
  let cursor = 0;
  while (cursor < pending.length) {
    signal.throwIfAborted();
    const slots = io.budget.count - retained.size;
    const space = io.budget.bytes - [...retained.values()].reduce((sum, size) => sum + size, 0);
    if (slots <= 0 || space <= 0) break;
    const batch = pending.slice(cursor, cursor + Math.min(slots, PRELOAD_BATCH_SIZE));
    cursor += batch.length;
    if (io.prepare) await io.prepare(batch, signal);
    await workers(batch, PRELOAD_DOWNLOAD_CONCURRENCY, signal, async item => {
      const maxSingle = item.kind === 'storage' && isMapBackgroundBucket(item.bucket)
        ? MAP_BACKGROUND_MAX_CACHE_BYTES
        : fieldImageByteLimits.single;
      if (item.kind !== 'storage' || item.size === undefined || item.size <= Math.min(space, maxSingle)) {
        try { await io.load(item, signal); }
        catch { signal.throwIfAborted(); failed.add(item.key); }
      }
      progress.processed++;
      update({ ...progress });
    });
    signal.throwIfAborted();
    await io.finishWrites();
    const previous = retained;
    retained = await io.stored(keys);
    progress.retained = retained.size;
    // Stop churning once this activity's own images begin to displace one another.
    if ([...previous.keys()].some(key => !retained.has(key))) break;
  }
  signal.throwIfAborted();
  const unreadable = [...failed].filter(key => !retained.has(key)).length;
  const result = { ...progress, phase: 'done' as const, processed: unique.length, retained: retained.size, failed: unreadable,
    notStored: Math.max(0, unique.length - retained.size - unreadable - inline) };
  update(result);
  return result;
}

export async function preloadFieldEventImages(scope: FieldImageScope, signal: AbortSignal, update: (progress: PreloadProgress) => void) {
  const { images: items, partialDiscovery } = await collectFieldEventImageManifest(
    scope,
    signal,
    count => update({ ...initialPreloadProgress, total: count }),
  );
  const cacheableKeys = items.filter(item => item.kind === 'storage' || item.kind === 'external').map(item => item.key);
  // Only persist the authoritative manifest when every discovery source succeeded so a
  // transient source timeout never overwrites the previous known manifest (especially with 0).
  if (!partialDiscovery) {
    await writeFieldImagePreloadManifest(scope, cacheableKeys);
  }
  const cache = fieldImageBytes(scope.client);
  const inventory = await fieldPreloadInventory(scope, cacheableKeys);
  let firstRead = true;
  const io: PreloadIO = {
    budget: inventory.budget,
    prepare: async (batch, active) => {
      const byBucket = new Map<string, string[]>();
      for (const item of batch) if (item.kind === 'storage' && item.bucket !== chatBucket && item.bucket !== commentBucket) {
        const paths = byBucket.get(item.bucket) ?? [];
        paths.push(item.path);
        byBucket.set(item.bucket, paths);
      }
      await workers([...byBucket], PRELOAD_DOWNLOAD_CONCURRENCY, active, async ([bucket, paths]) => {
        // Seed the normal signature cache in batches of up to 100. A failed batch can still retry per image.
        try { await signFieldMediaPaths(scope, bucket, paths, active); } catch { active.throwIfAborted(); }
      });
    },
    stored: async () => {
      const saved = await inventory.read();
      if (firstRead) {
        firstRead = false;
        const changed = await inventory.promote(new Set(saved.keys()));
        if (changed) {
          const present = await inventory.read();
          for (const key of saved.keys()) if (!present.has(key)) saved.delete(key);
        }
      }
      return saved;
    },
    finishWrites: () => cache.finishWrites(scope),
    load: async (item, active) => {
      active.throwIfAborted();
      if (item.kind === 'storage' && item.bucket === chatBucket) {
        await downloadFieldChatImage(scope.client, { ...scope, roomId: item.owner }, item.path, active, inventory.budget);
      } else if (item.kind === 'storage' && item.bucket === commentBucket) {
        if (!item.owner) throw new Error('无法核对评论所属任务。');
        await downloadFieldTaskCommentImage(scope.client, { ...scope, taskId: item.owner }, item.path, active, inventory.budget);
      } else {
        const external = item.kind !== 'storage';
        const url = item.kind === 'storage' ? (await signFieldMediaPaths(scope, item.bucket, [item.path], active)).get(item.path) : item.url;
        if (!url) throw new Error('图片不可用。');
        active.throwIfAborted();
        const isMapBg = item.kind === 'storage' && isMapBackgroundBucket(item.bucket);
        const readOptions = isMapBg
          ? { timeoutMs: MAP_BACKGROUND_DOWNLOAD_TIMEOUT_MS, maxBytes: MAP_BACKGROUND_MAX_CACHE_BYTES }
          : undefined;
        await cache.read(
          scope,
          item.key,
          external ? fieldExternalImageAge : fieldPrivateImageAge,
          current => fetchFieldImageBlob(url, current, external, readOptions?.maxBytes),
          undefined,
          inventory.budget,
          readOptions,
        );
      }
    },
  };
  await mapRequestBearer(scope.client, scope.userId, signal);
  const emit = (progress: PreloadProgress) =>
    update(partialDiscovery ? { ...progress, partialDiscovery: true } : progress);
  const result = await warmEventImages(items, io, signal, emit);
  await mapRequestBearer(scope.client, scope.userId, signal);
  return partialDiscovery ? { ...result, partialDiscovery: true } : result;
}

export type FieldOfflinePrepScope = FieldImageScope & {
  projectRef: string;
  maps?: readonly EventMapRow[];
  eventDay?: string | null;
};

export type FieldOfflinePrepReadiness = {
  images: FieldImageCacheSummary;
  mapsReady: number;
  mapsTotal: number;
  hasMapsSnapshot: boolean;
  hasTaskSnapshot: boolean;
  snapshotUpdatedAt: number | null;
  appShell: FieldAppShellReadiness;
};

export async function readFieldOfflinePrepReadiness(
  scope: { projectRef: string; userId: string; teamId: string; eventId: string },
  maps: readonly EventMapRow[],
  options?: {
    geometryStore?: EventMapGeometryCacheStore;
    readCacheStore?: FieldOfflineReadCacheStore;
  },
): Promise<FieldOfflinePrepReadiness> {
  const [images, cachedRead, appShell] = await Promise.all([
    readFieldImageCacheSummary(scope),
    readFieldOfflineReadCache(scope, options?.readCacheStore),
    readFieldAppShellReadiness(),
  ]);
  const effectiveMaps = maps.length > 0 ? maps : (cachedRead?.maps ?? []);
  const mapCounts = await countCachedEventMapGeometries(scope, effectiveMaps, options?.geometryStore);
  return {
    images,
    mapsReady: mapCounts.ready,
    mapsTotal: mapCounts.total,
    hasMapsSnapshot: Boolean(cachedRead?.maps?.length),
    hasTaskSnapshot: Boolean(cachedRead?.fieldData),
    snapshotUpdatedAt: cachedRead?.fieldDataUpdatedAt ?? cachedRead?.updatedAt ?? null,
    appShell,
  };
}

function prioritizeMapsForPrewarm(maps: readonly EventMapRow[], activeEventDay?: string | null): EventMapRow[] {
  const ordered = orderFieldEventMaps(maps);
  if (!activeEventDay) return ordered;
  const today = ordered.filter(map => (map.event_day ?? null) === activeEventDay);
  const others = ordered.filter(map => (map.event_day ?? null) !== activeEventDay);
  return [...today, ...others];
}

export type PreloadOfflineBundleOptions = {
  geometryStore?: EventMapGeometryCacheStore;
  readCacheStore?: FieldOfflineReadCacheStore;
  warmChunks?: () => Promise<FieldChunkWarmupSummary>;
  skipImageWarmup?: boolean;
  loadFieldSnapshot?: (signal: AbortSignal) => Promise<{ rows: CloudDemandTask[]; snapshot: FieldOperationsSnapshot }>;
};

/**
 * One-click pre-battle offline preparation:
 * 1. Pre-warms App Shell HTML + #field lazy chunks into the Service Worker cache.
 * 2. Fetches latest event map directory & pre-warms ALL applied hall map geometries into EventMapGeometryCache.
 * 3. Captures latest event calendar & field task/operations snapshot into field-offline-read-cache.
 * 4. Downloads map backgrounds, catalog/product/booth/note/photo/chat images into field-image-byte-store.
 */
export async function preloadFieldOfflineBundle(
  scope: FieldOfflinePrepScope,
  signal: AbortSignal,
  update: (progress: PreloadProgress) => void,
  options?: PreloadOfflineBundleOptions,
): Promise<PreloadProgress> {
  signal.throwIfAborted();
  const readCacheScope = {
    projectRef: scope.projectRef,
    userId: scope.userId,
    teamId: scope.teamId,
    eventId: scope.eventId,
  };
  const bundleController = new AbortController();
  const onParentAbort = () => bundleController.abort(signal.reason);
  signal.addEventListener('abort', onParentAbort, { once: true });
  const bundleSignal = bundleController.signal;

  const handleFatalAccessError = async (error: unknown) => {
    bundleController.abort(error);
    if (isAccessLostError(error)) {
      await purgeEventFieldOfflineCaches(readCacheScope, {
        readStore: options?.readCacheStore,
        geometryStore: options?.geometryStore,
      });
    }
  };

  try {
  let mapsTotal = scope.maps?.length ?? 0;
  let mapsReady = 0;
  let mapsFailed = 0;
  let snapshotSaved = false;
  let chunksWarmed = false;
  let appShellReady = false;

  const meta = () => ({
    mapsTotal,
    mapsReady,
    mapsFailed,
    snapshotSaved,
    chunksWarmed,
    appShellReady,
  });

  update({ ...initialPreloadProgress, phase: 'maps', ...meta() });

  // Kick off App Shell + #field lazy chunk warmup in parallel (non-fatal if offline/restricted).
  const chunkPromise = (options?.warmChunks ?? (() => warmFieldLazyChunks({ warmAppShell: true })))()
    .then(summary => {
      chunksWarmed = summary.failed === 0;
      appShellReady = summary.appShellReady;
    })
    .catch(() => {});

  // Step 1: Resolve authoritative map list and prioritize current day's halls.
  let allMaps: EventMapRow[] = scope.maps ? [...scope.maps] : [];
  try {
    const freshMaps = await withFieldRequestDeadline(
      bundleSignal,
      active => loadEventMaps(scope.client, scope.teamId, scope.eventId, active, true, { includeOrder: true }),
      20_000,
    );
    if (freshMaps.length > 0) allMaps = freshMaps;
  } catch (error) {
    signal.throwIfAborted();
    if (isAccessLostError(error) || isSessionAccountChangedError(error)) {
      await handleFatalAccessError(error);
      throw error;
    }
  }
  const orderedMaps = prioritizeMapsForPrewarm(allMaps, scope.eventDay);
  mapsTotal = orderedMaps.length;
  if (orderedMaps.length > 0 && !bundleSignal.aborted) {
    await writeFieldOfflineReadCachePatch(readCacheScope, { maps: orderedMaps }, options?.readCacheStore);
  }
  update({ ...initialPreloadProgress, phase: 'maps', ...meta() });

  // Step 2: Pre-warm geometry for ALL applied halls in this event (concurrency = 3).
  if (orderedMaps.length > 0) {
    let fatalError: unknown = null;
    await workers(orderedMaps, 3, bundleSignal, async map => {
      try {
        await withFieldRequestDeadline(
          bundleSignal,
          active => loadEventFieldMap(
            scope.client,
            { teamId: scope.teamId, eventId: scope.eventId, mapId: map.id },
            active,
            false,
            scope.userId,
            {
              expectedTemplateVersionId: map.template_version_id,
              fieldDirectory: orderedMaps,
              ...(options?.geometryStore ? { cacheStore: options.geometryStore } : {}),
            },
          ),
          30_000,
        );
        mapsReady++;
      } catch (error) {
        if (signal.aborted) throw error;
        if (isAccessLostError(error) || isSessionAccountChangedError(error)) {
          fatalError ??= error;
          await handleFatalAccessError(error);
          throw error;
        }
        if (bundleSignal.aborted) return;
        mapsFailed++;
      }
      if (!bundleSignal.aborted) {
        update({ ...initialPreloadProgress, phase: 'maps', ...meta() });
      }
    }).catch(error => {
      if (fatalError) throw fatalError;
      throw error;
    });
    if (fatalError) throw fatalError;
  }

  // Step 3: Persist latest calendar + consistent field tasks/operations snapshot for 0ms offline cold start.
  let step3Fatal: unknown = null;
  const snapshotWork = (async () => {
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        bundleSignal.throwIfAborted();
        const data = options?.loadFieldSnapshot
          ? await options.loadFieldSnapshot(bundleSignal)
          : await withFieldRequestDeadline(bundleSignal, async active => {
              const [rows, snapshot] = await Promise.all([
                loadCloudDemandTasks(scope.client, scope.teamId, scope.eventId, active, scope.userId),
                loadFieldOperations(scope.client, scope.teamId, scope.eventId, active, scope.userId),
              ]);
              return { rows, snapshot };
            }, 30_000);
        bundleSignal.throwIfAborted();
        if (!isConsistentFieldDataPair(data.rows, data.snapshot)) continue;
        await writeFieldOfflineReadCachePatch(readCacheScope, { fieldData: data }, options?.readCacheStore);
        snapshotSaved = true;
        return;
      }
    } catch (error) {
      if (signal.aborted) throw error;
      if (isAccessLostError(error) || isSessionAccountChangedError(error)) {
        step3Fatal ??= error;
        await handleFatalAccessError(error);
      }
    }
  })();

  const calendarWork = (async () => {
    if (options?.loadFieldSnapshot) return;
    try {
      const calendar = await withFieldRequestDeadline(
        bundleSignal,
        active => loadEventDays(
          scope.client,
          { teamId: scope.teamId, eventId: scope.eventId, userId: scope.userId, localScope: `field:${scope.userId}:${scope.eventId}` },
          active,
        ),
        15_000,
      );
      bundleSignal.throwIfAborted();
      await writeFieldOfflineReadCachePatch(readCacheScope, { calendar }, options?.readCacheStore);
    } catch (error) {
      if (signal.aborted) throw error;
      if (isAccessLostError(error) || isSessionAccountChangedError(error)) {
        step3Fatal ??= error;
        await handleFatalAccessError(error);
      }
    }
  })();

  await Promise.all([chunkPromise, snapshotWork, calendarWork]);
  signal.throwIfAborted();
  if (step3Fatal) throw step3Fatal;

  if (options?.skipImageWarmup) {
    const done: PreloadProgress = {
      ...initialPreloadProgress,
      phase: 'done',
      ...meta(),
    };
    update(done);
    return done;
  }

  // Step 4: Preload map backgrounds, catalog/product/booth/note/photo/chat images.
  try {
    const imageResult = await preloadFieldEventImages(scope, bundleSignal, progress => {
      update({ ...progress, ...meta() });
    });
    return { ...imageResult, ...meta() };
  } catch (error) {
    if (!signal.aborted && (isAccessLostError(error) || isSessionAccountChangedError(error))) {
      await handleFatalAccessError(error);
    }
    throw error;
  }
  } finally {
    signal.removeEventListener('abort', onParentAbort);
  }
}
