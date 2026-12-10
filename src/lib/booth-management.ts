import { isConflictCode } from './conflict-code.ts';
import type { DemandPriority } from './cloud-demand.ts';
import { withFieldRequestDeadline } from './field-operations.ts';
import { createDemandImagePreparer, demandImagePath, mapWithConcurrency, UPLOAD_IMAGE_CONCURRENCY, uploadPreparedDemandImage, type DemandImageProfile } from './field-task-location.ts';
import { operationId } from './id.ts';
import { mapRequestBearer } from './map-request-auth.ts';
import type { TaskManagementScope } from './task-management.ts';

export type BoothManagementItem = {
  taskId: string;
  version: string;
  customerName?: string;
  itemName?: string;
  quantityRequested?: number;
  referenceUnitPriceMinor?: number | null;
  maxUnitPriceMinor?: number | null;
  priority?: DemandPriority;
  note?: string | null;
  productImagesHd?: boolean;
  noteImagesHd?: boolean;
  productImages?: (string | File)[];
  noteImages?: (string | File)[];
};

export type BoothManagementDraft = {
  boothId: string;
  expectedEventRevision: string;
  boothName?: string | null;
  boothInfoUrl?: string | null;
  boothNote?: { text: string };
  catalogImages?: (string | File)[];
  catalogImagesHd?: boolean;
  items?: BoothManagementItem[];
};

type Upload = { path: string; file: File };
type BoothCommand = Omit<BoothManagementDraft, 'catalogImages' | 'items'> & {
  catalogImages?: string[];
  items?: (Omit<BoothManagementItem, 'productImages' | 'noteImages'> & { productImages?: string[]; noteImages?: string[] })[];
};
type Attempt = { id: string; signature: string; uploads: Upload[]; command: BoothCommand };

export class BoothManagementConflictError extends Error {}

export type ManagedTaskSaveMeta = {
  catalogAffected: boolean;
  markCatalogStale?: boolean;
  revision?: string;
  eventChangesCount?: number;
};

export function shouldRunUnmappedOrderEditStep(input: {
  rowIsMapped: boolean;
  orderChanged: boolean;
  includeOrderInPreMove: boolean;
  includeOrderInPostMove: boolean;
  locationChanged: boolean;
  targetBoothMapped: boolean;
  unmatchedDateOnly: boolean;
}): boolean {
  return !input.rowIsMapped
    && input.orderChanged
    && !input.includeOrderInPreMove
    && !input.includeOrderInPostMove
    && (!input.locationChanged || input.unmatchedDateOnly);
}

export type TaskRefreshCoordinatorOptions = {
  loadTasks: () => Promise<string | undefined>;
  loadCatalog: () => Promise<void>;
  isCatalogUiActive: () => boolean;
  selfEchoTtlMs?: number;
};

function parseRevision(revision?: string): bigint | null {
  return revision && /^\d+$/.test(revision) ? BigInt(revision) : null;
}

/**
 * Coordinates task-list and entry-catalog refreshes across local saves and Supabase Realtime
 * `event_changes` events so single-task saves never double-fetch `loadManagedTasks` or trigger
 * redundant full `loadTaskEntryCatalog` reloads.
 */
export function createTaskRefreshCoordinator(options: TaskRefreshCoordinatorOptions) {
  const ttlMs = options.selfEchoTtlMs ?? 5_000;
  let latestRevision: bigint | null = null;
  let inFlightTasks: Promise<string | undefined> | null = null;
  let queuedTasks: Promise<void> | null = null;
  let inFlightCatalog: Promise<void> | null = null;
  let catalogStale = false;
  let catalogLoaded = false;
  let stopped = false;
  const pendingSelfEchoes: number[] = [];

  function pruneSelfEchoes() {
    const now = Date.now();
    while (pendingSelfEchoes.length && pendingSelfEchoes[0] <= now) pendingSelfEchoes.shift();
  }

  function recordSelfEchoes(count: number) {
    pruneSelfEchoes();
    const expiry = Date.now() + ttlMs;
    for (let i = 0; i < count; i++) pendingSelfEchoes.push(expiry);
  }

  function consumeSelfEcho(): boolean {
    pruneSelfEchoes();
    if (!pendingSelfEchoes.length) return false;
    pendingSelfEchoes.shift();
    return true;
  }

  function startTasksLoad(): Promise<string | undefined> {
    const promise = Promise.resolve().then(() => options.loadTasks()).then(rev => {
      const parsed = parseRevision(rev);
      if (parsed !== null && (latestRevision === null || parsed > latestRevision)) {
        latestRevision = parsed;
      }
      return rev;
    }).finally(() => {
      if (inFlightTasks === promise) inFlightTasks = null;
    });
    inFlightTasks = promise;
    return promise;
  }

  function refreshTasks(): Promise<void> {
    if (stopped) return Promise.resolve();
    if (queuedTasks) return queuedTasks;
    if (inFlightTasks) {
      const next = inFlightTasks.then(() => {
        queuedTasks = null;
        return stopped ? undefined : refreshTasks();
      }, () => {
        queuedTasks = null;
        return stopped ? undefined : refreshTasks();
      });
      queuedTasks = next;
      return next;
    }
    return startTasksLoad().then(() => undefined);
  }

  function refreshCatalog(): Promise<void> {
    if (stopped) return Promise.resolve();
    if (inFlightCatalog) return inFlightCatalog;
    catalogStale = false;
    const promise = Promise.resolve().then(() => options.loadCatalog()).then(() => {
      catalogLoaded = true;
    }).catch(cause => {
      catalogStale = true;
      throw cause;
    }).finally(() => {
      if (inFlightCatalog === promise) inFlightCatalog = null;
    });
    inFlightCatalog = promise;
    return promise;
  }

  async function afterSave(meta: ManagedTaskSaveMeta): Promise<void> {
    if (stopped) return;
    const targetRev = parseRevision(meta.revision);
    const echoCount = Math.max(0, meta.eventChangesCount ?? 1);
    const catalogPromise = meta.catalogAffected ? refreshCatalog() : undefined;

    let tasksSatisfied = false;
    if (inFlightTasks) {
      await inFlightTasks.catch(() => undefined);
      if (stopped) return;
      if (targetRev !== null && latestRevision !== null && latestRevision >= targetRev) {
        tasksSatisfied = true;
        if (echoCount > 1) recordSelfEchoes(echoCount - 1);
      }
    } else if (targetRev !== null && latestRevision !== null && latestRevision >= targetRev) {
      tasksSatisfied = true;
      if (echoCount > 1) recordSelfEchoes(echoCount - 1);
    }

    const tasksPromise = tasksSatisfied
      ? undefined
      : (() => {
        recordSelfEchoes(echoCount);
        return refreshTasks();
      })();

    await Promise.all([tasksPromise, catalogPromise]);
  }

  async function onRealtimeEvent(): Promise<void> {
    if (stopped) return;
    if (consumeSelfEcho()) return;
    const tasksPromise = refreshTasks();
    if (options.isCatalogUiActive()) {
      await Promise.all([tasksPromise, refreshCatalog()]);
    } else {
      catalogStale = true;
      await tasksPromise;
    }
  }

  function ensureCatalogFresh(): Promise<void> {
    if (stopped) return Promise.resolve();
    if (!catalogLoaded || catalogStale) return refreshCatalog();
    return Promise.resolve();
  }

  return {
    refreshTasks,
    refreshCatalog,
    afterSave,
    onRealtimeEvent,
    ensureCatalogFresh,
    markCatalogStale() { catalogStale = true; },
    stop() {
      stopped = true;
      pendingSelfEchoes.length = 0;
    },
  };
}

export function createBoothManagementWriter(scope: TaskManagementScope) {
  const getPrepared = createDemandImagePreparer();
  const fileIds = new WeakMap<File, string>();
  const uploaded = new Set<string>();
  let attempt: Attempt | undefined;

  function fileId(file: File) {
    const existing = fileIds.get(file);
    if (existing) return existing;
    const id = operationId();
    fileIds.set(file, id);
    return id;
  }

  function prepare(draft: BoothManagementDraft, physicalBoothId: string): Attempt {
    const signature = JSON.stringify([physicalBoothId, draft], (_key, value: unknown) => value instanceof File ? fileId(value) : value);
    if (attempt?.signature === signature) return attempt;
    const uploads: Upload[] = [];
    function imagePaths(images: (string | File)[], taskId?: string) {
      return images.map(image => {
        if (typeof image === 'string') return image;
        const path = demandImagePath(scope, taskId ?? 'note', image, fileId(image));
        const stagedPath = taskId ? path : [scope.teamId, scope.eventId, physicalBoothId, 'note', path.split('/').pop()].join('/');
        uploads.push({ path: stagedPath, file: image });
        return stagedPath;
      });
    }
    const { catalogImages, catalogImagesHd: _catalogImagesHd, items, ...booth } = draft;
    const command: BoothCommand = { ...booth };
    if (catalogImages) command.catalogImages = imagePaths(catalogImages);
    if (items?.length) command.items = items.map(({ productImages, noteImages, ...item }) => ({ ...item,
      ...(productImages ? { productImages: imagePaths(productImages, item.taskId) } : {}),
      ...(noteImages ? { noteImages: imagePaths(noteImages, item.taskId) } : {}),
    }));
    return { id: operationId(), signature, uploads, command };
  }

  return async function save(draft: BoothManagementDraft, physicalBoothId: string, signal: AbortSignal) {
    async function prepareImages(images: (string | File)[], profile: DemandImageProfile = 'default', hd?: boolean) {
      const result: (string | File)[] = [];
      for (const image of images) result.push(typeof image === 'string' ? image : await getPrepared(image, signal, profile, { hd }));
      return result;
    }
    const { catalogImagesHd, ...preparedDraft } = draft;
    if (draft.catalogImages) {
      preparedDraft.catalogImages = await prepareImages(draft.catalogImages, catalogImagesHd === false ? 'default' : 'catalog');
    }
    if (draft.items) {
      preparedDraft.items = [];
      for (const { productImagesHd, noteImagesHd, ...item } of draft.items) {
        preparedDraft.items.push({ ...item,
          productImages: item.productImages && await prepareImages(item.productImages, 'default', productImagesHd),
          noteImages: item.noteImages && await prepareImages(item.noteImages, 'default', noteImagesHd),
        });
      }
    }
    const current = prepare(preparedDraft, physicalBoothId);
    attempt = current;
    const seenPaths = new Set<string>();
    const pendingUploads = current.uploads.filter(({ path }) => {
      if (uploaded.has(path) || seenPaths.has(path)) return false;
      seenPaths.add(path);
      return true;
    });
    await mapWithConcurrency(pendingUploads, UPLOAD_IMAGE_CONCURRENCY, async ({ path, file }) => {
      await uploadPreparedDemandImage(scope, path, file, signal);
      uploaded.add(path);
    }, signal);

    const savedRevision = await withFieldRequestDeadline(signal, async deadline => {
      const { client, teamId, eventId, userId } = scope;
      const bearer = await mapRequestBearer(client, userId, deadline);
      const { data, error } = await client.rpc(current.command.items?.some(item => item.noteImages) ? 'task_booth_edit_with_order_images' : 'task_booth_edit', {
        p_team_id: teamId, p_event_id: eventId, p_operation_id: current.id, p_command: current.command,
      }).setHeader('Authorization', bearer).abortSignal(deadline);
      await mapRequestBearer(client, userId, deadline);
      if (isConflictCode(error?.code)) {
        if (attempt === current) attempt = undefined;
        throw new BoothManagementConflictError('摊位或任务刚刚有更新，已保留输入。请核对最新资料后再保存。');
      }
      if (error?.code === '42501') throw new Error('当前账号没有编辑此摊位的权限。');
      if (error?.code === '23514') throw new Error('已购买或已结算的资料受保护。请核对任务状态后再保存。');
      if (error?.code === '23503') {
        for (const { path } of current.uploads) uploaded.delete(path);
        throw new Error('有图片尚未保存成功，请保留当前输入并重试。');
      }
      if (error && ['22023', '22P02', '23505'].includes(error.code)) throw new Error('请核对摊位资料、商品和图片后再保存。');
      if (error || typeof data?.revision !== 'string' || !Array.isArray(data.taskIds)) {
        throw new Error('暂时无法确认保存结果。可保留当前输入重试。');
      }
      return data.revision as string;
    });
    if (attempt === current) {
      attempt = undefined;
      uploaded.clear();
    }
    return savedRevision;
  };
}
