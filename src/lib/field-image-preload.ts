import { listManagedEventFieldPhotos } from './media-storage.ts';
import { loadCloudDemandTasks, type CloudDemandTask, type FieldDemandImage } from './cloud-demand.ts';
import { taskBoothPhoto, taskCatalogImages, taskProductImages } from './field-task-images.ts';
import { listBoothPurchaseNotePaths } from './field-booth-purchase.ts';
import { downloadFieldChatImage } from './field-chat.ts';
import { downloadFieldTaskCommentImage } from './field-task-comments.ts';
import { fieldImageByteLimits, fieldPreloadInventory, type FieldPreloadBudget } from './field-image-byte-store.ts';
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
import { validFieldMapImagePath } from './event-maps.ts';
import { mapRequestBearer } from './map-request-auth.ts';
import { withFieldRequestDeadline } from './field-operations.ts';

type StoredItem = { kind: 'storage'; key: string; path: string; bucket: string; owner?: string; size?: number };
export type PreloadImage = StoredItem | { kind: 'external' | 'inline' | 'direct'; key: string; url: string };
export type PreloadProgress = {
  phase: 'collect' | 'load' | 'done'; total: number; processed: number; retained: number;
  failed: number; inline: number; notStored: number;
};
export const initialPreloadProgress: PreloadProgress = { phase: 'collect', total: 0, processed: 0, retained: 0, failed: 0, inline: 0, notStored: 0 };
const demandBucket = 'stallrun-demand-images', photoBucket = 'stallrun-field-photos';
const chatBucket = 'stallrun-field-chat', commentBucket = 'stallrun-field-task-comments';
const pageSize = 100;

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

type ManifestRow = { id: string; image_paths?: string[]; owner?: string; background?: { bucket?: string; path?: string } | null };

async function attachmentRows(scope: FieldImageScope, table: 'field_chat_messages' | 'field_task_comments' | 'event_maps',
  signal: AbortSignal, consume: (row: ManifestRow) => void) {
  const fields = table === 'event_maps' ? 'id,background:template_snapshot->background'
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

export async function collectEventFieldPhotos(scope: FieldImageScope, signal: AbortSignal,
  add: (photo: StoredItem) => void, update: () => void) {
  const root = scope.teamId + '/' + scope.eventId;
  const folders = new Set<string>();
  await listPhotoDirectory(scope, root, signal, entry => { if (!entry.id) folders.add(entry.name); });
  await workers([...folders], 3, signal, async taskId => {
    await listPhotoDirectory(scope, root + '/' + taskId, signal, entry => {
      if (entry.id) add(stored(photoBucket, root + '/' + taskId + '/' + entry.name, undefined, entry.metadata?.size));
    }, true);
    update();
  });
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

async function eventImages(scope: FieldImageScope, signal: AbortSignal, update: (count: number) => void) {
  const manifest = new Map<string, PreloadImage>();
  const add = (image: PreloadImage) => { manifest.set(image.key, image); };
  const tasks = await withFieldRequestDeadline(signal, active =>
    loadCloudDemandTasks(scope.client, scope.teamId, scope.eventId, active, scope.userId), 60_000);
  preloadDemandImages(scope, tasks).forEach(add);
  update(manifest.size);
  // Existing table and storage reads apply the same day, task and room RLS as the normal screens.
  await Promise.all([
    attachmentRows(scope, 'field_chat_messages', signal, row => {
      for (const path of row.image_paths ?? []) add(stored(chatBucket, path, row.owner));
    }),
    attachmentRows(scope, 'field_task_comments', signal, row => {
      for (const path of row.image_paths ?? []) add(stored(commentBucket, path, row.owner));
    }),
    attachmentRows(scope, 'event_maps', signal, row => {
      const path = row.background?.path;
      const bucket = row.background?.bucket ?? 'stallrun-event-maps';
      if (path && validFieldMapImagePath(scope.teamId, scope.eventId, bucket, path)) add(stored(bucket, path));
    }),
  ]);
  update(manifest.size);
  const ids = tasks.map(row => row.taskId);
  for (let after = 0; after < ids.length; after += pageSize) {
    const paths = await withFieldRequestDeadline(signal, active => listBoothPurchaseNotePaths(scope.client, scope, ids.slice(after, after + pageSize), active));
    for (const path of paths) add(stored('stallrun-booth-notes', path));
    update(manifest.size);
  }
  await collectEventFieldPhotos(scope, signal, add, () => update(manifest.size));
  return [...manifest.values()];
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
    const batch = pending.slice(cursor, cursor + Math.min(slots, 12));
    cursor += batch.length;
    if (io.prepare) await io.prepare(batch, signal);
    await workers(batch, 3, signal, async item => {
      if (item.kind !== 'storage' || item.size === undefined || item.size <= Math.min(space, fieldImageByteLimits.single)) {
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
  const items = await eventImages(scope, signal, count => update({ ...initialPreloadProgress, total: count }));
  const cache = fieldImageBytes(scope.client);
  const inventory = await fieldPreloadInventory(scope, items.filter(item => item.kind === 'storage' || item.kind === 'external').map(item => item.key));
  const byKey = new Map(items.map(item => [item.key, item]));
  const verified = new Map<string, boolean>();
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
      await workers([...byBucket], 3, active, async ([bucket, paths]) => {
        // Seed the normal signature cache in batches. A failed batch can still retry each image.
        try { await signFieldMediaPaths(scope, bucket, paths, active); } catch { active.throwIfAborted(); }
      });
    },
    stored: async () => {
      const saved = await inventory.read();
      const buckets = new Map<string, string[]>();
      for (const key of saved.keys()) {
        const item = byKey.get(key);
        if (item?.kind === 'storage' && !verified.has(key)) {
          const list = buckets.get(item.bucket) ?? [];
          list.push(item.path);
          buckets.set(item.bucket, list);
        }
      }
      // Cached bytes count only after the current account can still sign the object.
      for (const [bucket, paths] of buckets) for (let i = 0; i < paths.length; i += 40) {
        const batch = paths.slice(i, i + 40);
        const grants = await signFieldMediaPaths(scope, bucket, batch, signal);
        for (const path of batch) verified.set(fieldMediaPathKey(bucket, path), grants.has(path));
      }
      for (const key of saved.keys()) if (verified.get(key) === false) saved.delete(key);
      if (firstRead) {
        firstRead = false;
        await inventory.promote(new Set(saved.keys()));
        const present = await inventory.read();
        for (const key of saved.keys()) if (!present.has(key)) saved.delete(key);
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
  const result = await warmEventImages(items, io, signal, update);
  await mapRequestBearer(scope.client, scope.userId, signal);
  return result;
}
