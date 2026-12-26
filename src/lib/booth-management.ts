import { isConflictCode } from './conflict-code.ts';
import { catalogWriteMatches } from './booth-catalog-finder.ts';
import type { DemandPriority } from './cloud-demand.ts';
import { withFieldRequestDeadline } from './field-operations.ts';
import { ManagedTaskEditConflictError, createDemandImagePreparer, demandImagePath, uploadPreparedDemandImages, type DemandImageProfile } from './field-task-location.ts';
import { operationId } from './id.ts';
import { mapRequestBearer } from './map-request-auth.ts';
import { loadTaskEntryBoothMeta } from './task-entry.ts';
import type { TaskManagementEditorMode } from './task-management-ux.ts';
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
  /** Finder only. The original server values, before any edits to the local draft. */
  catalogGuard?: { boothCode: string; boothName: string | null; boothInfoUrl: string | null; eventDay: string | null };
  boothName?: string | null;
  boothInfoUrl?: string | null;
  boothNote?: { text: string };
  catalogImages?: (string | File)[];
  syncBoothToEventDays?: string[];
  catalogImagesHd?: boolean;
  items?: BoothManagementItem[];
};

type Upload = { path: string; file: File };
type BoothCommand = Omit<BoothManagementDraft, 'catalogGuard' | 'catalogImages' | 'items'> & {
  catalogImages?: string[];
  items?: (Omit<BoothManagementItem, 'productImages' | 'noteImages'> & { productImages?: string[]; noteImages?: string[] })[];
};
type Attempt = { id: string; signature: string; uploads: Upload[]; command: BoothCommand };

export class BoothManagementConflictError extends Error {}

export type ManagedTaskSaveMeta = {
  catalogAffected: boolean;
  markCatalogStale?: boolean;
  /** Cross-day changes also affect booths which have no task rows to patch. */
  syncBoothMetadata?: boolean;
  revision?: string;
};

export function assertUnmappedOrderRevision(savedRevision: string | undefined, snapshotRevision: string) {
  if (savedRevision !== snapshotRevision) {
    throw new ManagedTaskEditConflictError('商品保存后活动资料已有更新，请重新加载并核对订单后再保存。');
  }
}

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

export function isTaskCatalogVisible(input: {
  editor: TaskManagementEditorMode; detailVisible: boolean; taskEditing: boolean; hasAddableBooths: boolean;
}) {
  return !input.hasAddableBooths || (input.detailVisible && (
    input.editor === 'add' || input.editor === 'ai' || input.editor === 'booth' || (input.editor === 'task' && input.taskEditing)
  ));
}

export function productPresetChanged(product: Pick<BoothManagementItem, 'itemName' | 'referenceUnitPriceMinor' | 'maxUnitPriceMinor'>) {
  return product.itemName !== undefined || product.referenceUnitPriceMinor !== undefined || product.maxUnitPriceMinor !== undefined;
}

export type TaskRefreshCoordinatorOptions = {
  /** loadTasks also applies server-confirmed rows to the current entry catalog. */
  catalogFromTasks?: boolean;
  loadTasks: () => Promise<string | undefined>;
  loadCatalog: () => Promise<void>;
  isCatalogUiActive: () => boolean;
};

function parseRevision(revision?: string): bigint | null {
  return revision && /^\d+$/.test(revision) ? BigInt(revision) : null;
}

/** Task rows cannot reconstruct a map publication or a change to the event calendar. */
export function subscribeTaskManagementChanges(
  client: TaskManagementScope['client'], eventId: string, refresh: (revision?: string, structural?: boolean) => void,
) {
  const channel = client.channel(`task-management-changes:${eventId}`)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'event_changes', filter: `event_id=eq.${eventId}` }, payload => {
      const { revision, command_type: command, changes } = payload.new;
      const structural = /(?:^|_)(?:map|calendar|schedule|settlement|finalize|membership)(?:_|$)/.test(command ?? '')
        || (Array.isArray(changes) && changes.some(change => change?.entity === 'event_map' || change?.entity === 'event_booth'));
      refresh(typeof revision === 'string' || Number.isSafeInteger(revision) ? String(revision) : undefined, structural);
    })
    .subscribe(status => { if (status === 'SUBSCRIBED') refresh(); });
  return () => { void client.removeChannel(channel); };
}

/** Coordinate task snapshots and the independently loaded entry catalog for one event. */
export function createTaskRefreshCoordinator(options: TaskRefreshCoordinatorOptions) {
  let generation = 0;
  let stopped = false;
  let coveredRevision: bigint | null = null;
  let inFlightTasks: Promise<void> | undefined;
  let queuedTasks: Promise<void> | undefined;
  let inFlightCatalog: Promise<void> | undefined;
  let catalogGeneration = 0;
  let loadedCatalogGeneration = -1;
  let catalogReadRevision: bigint | null = null;
  let observedRevision = 0n;
  let lastCatalogNeutralSave: bigint | null = null;

  function observe(revision: bigint | null) {
    if (revision !== null && revision > observedRevision) observedRevision = revision;
  }

  function tasksCover(revision: bigint | null) {
    return revision !== null && coveredRevision !== null && revision <= coveredRevision;
  }

  function refreshTasks(): Promise<void> {
    if (stopped) return Promise.resolve();
    const mount = generation;
    if (inFlightTasks) {
      const runQueued = () => {
        if (mount !== generation) return;
        queuedTasks = undefined;
        return refreshTasks();
      };
      return queuedTasks ??= inFlightTasks.then(runQueued, runQueued);
    }
    inFlightTasks = (async () => {
      try {
        const revision = parseRevision(await options.loadTasks());
        if (mount === generation && revision !== null) {
          coveredRevision = revision;
          observe(revision);
        }
      } finally {
        if (mount === generation) inFlightTasks = undefined;
      }
    })();
    return inFlightTasks;
  }

  async function refreshTasksThrough(revision: bigint | null) {
    if (stopped || tasksCover(revision)) return;
    const mount = generation;
    if (revision !== null && inFlightTasks) {
      await inFlightTasks.catch(() => {});
      if (mount !== generation || tasksCover(revision)) return;
    }
    await refreshTasks();
  }

  function invalidateCatalog() {
    catalogGeneration++;
  }

  function refreshCatalog(): Promise<void> {
    if (stopped) return Promise.resolve();
    if (inFlightCatalog) return inFlightCatalog;
    const mount = generation;
    inFlightCatalog = (async () => {
      try {
        do {
          const requested = catalogGeneration;
          // This read starts after all commits observed so far, even if its response is still pending.
          catalogReadRevision = observedRevision;
          try {
            await options.loadCatalog();
          } catch (cause) {
            if (mount === generation && requested !== catalogGeneration) continue;
            if (mount === generation) {
              loadedCatalogGeneration = -1;
              catalogReadRevision = null;
            }
            throw cause;
          }
          if (mount !== generation) return;
          loadedCatalogGeneration = requested;
        } while (mount === generation && loadedCatalogGeneration !== catalogGeneration);
      } finally {
        if (mount === generation) inFlightCatalog = undefined;
      }
    })();
    return inFlightCatalog;
  }

  function catalogChanged(revision: bigint | null, refreshNow: boolean) {
    if (revision === null || catalogReadRevision === null || revision > catalogReadRevision) invalidateCatalog();
    if (refreshNow) return ensureCatalogFresh();
  }

  async function afterSave(meta: ManagedTaskSaveMeta): Promise<void> {
    if (stopped) return;
    const revision = parseRevision(meta.revision);
    observe(revision);
    const affectsCatalog = meta.syncBoothMetadata || (!options.catalogFromTasks && (meta.catalogAffected || meta.markCatalogStale));
    lastCatalogNeutralSave = affectsCatalog ? null : revision;
    await Promise.all([
      refreshTasksThrough(revision),
      affectsCatalog && catalogChanged(revision, meta.catalogAffected || options.isCatalogUiActive()),
    ]);
  }

  async function onRealtimeEvent(revision?: string, structural = false): Promise<void> {
    if (stopped) return;
    const parsed = parseRevision(revision);
    observe(parsed);
    // A numbered event can arrive before its save receipt. The same task
    // snapshot patches both paths. Unversioned subscription resumes still resync.
    const affectsCatalog = structural || parsed === null || (!options.catalogFromTasks && parsed !== lastCatalogNeutralSave);
    // Realtime does not await its callbacks. The loaders report failures to the UI.
    await Promise.all([
      refreshTasksThrough(parsed),
      affectsCatalog && catalogChanged(parsed, options.isCatalogUiActive()),
    ]).catch(() => {});
  }

  function ensureCatalogFresh(): Promise<void> {
    if (inFlightCatalog) return inFlightCatalog;
    return loadedCatalogGeneration === catalogGeneration ? Promise.resolve() : refreshCatalog();
  }

  return {
    refreshTasks, refreshCatalog, afterSave, onRealtimeEvent, ensureCatalogFresh, invalidateCatalog,
    start() { stopped = false; },
    stop() {
      stopped = true;
      generation++;
      inFlightTasks = queuedTasks = inFlightCatalog = undefined;
      coveredRevision = catalogReadRevision = lastCatalogNeutralSave = null;
      observedRevision = 0n;
      loadedCatalogGeneration = -1;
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
    const { catalogImages, catalogGuard: _guard, catalogImagesHd: _catalogImagesHd, items, ...booth } = draft;
    const command: BoothCommand = { ...booth };
    if (catalogImages) command.catalogImages = imagePaths(catalogImages);
    if (items?.length) command.items = items.map(({ productImages, noteImages, ...item }) => ({ ...item,
      ...(productImages ? { productImages: imagePaths(productImages, item.taskId) } : {}),
      ...(noteImages ? { noteImages: imagePaths(noteImages, item.taskId) } : {}),
    }));
    return { id: operationId(), signature, uploads, command };
  }

  return async function save(draft: BoothManagementDraft, physicalBoothId: string, signal: AbortSignal,
    onSync?: (result: import('./task-entry.ts').BoothSyncResult) => void) {
    function prepareImages(images: (string | File)[], profile: DemandImageProfile = 'default', hd?: boolean) {
      return Promise.all(images.map(image => typeof image === 'string' ? image : getPrepared(image, signal, profile, { hd })));
    }
    const { catalogImagesHd, ...preparedDraft } = draft;
    const effectiveCatalogHd = catalogImagesHd ?? true;
    [preparedDraft.catalogImages, preparedDraft.items] = await Promise.all([
      draft.catalogImages && prepareImages(draft.catalogImages, effectiveCatalogHd ? 'catalog' : 'default', effectiveCatalogHd),
      draft.items && Promise.all(draft.items.map(async ({ productImagesHd, noteImagesHd, ...item }) => {
        const [productImages, noteImages] = await Promise.all([
          item.productImages && prepareImages(item.productImages, 'default', productImagesHd),
          item.noteImages && prepareImages(item.noteImages, 'default', noteImagesHd),
        ]);
        return { ...item, productImages, noteImages };
      })),
    ]);
    const current = prepare(preparedDraft, physicalBoothId);
    // A retry with the same operation ID can still recover the original receipt.
    // New fills must verify the missing images and original URL against one versioned row.
    if (draft.catalogGuard && current !== attempt) {
      const point = await withFieldRequestDeadline(signal, deadline => loadTaskEntryBoothMeta(scope, draft.boothId, deadline));
      if (!catalogWriteMatches(draft, point)) {
        throw new BoothManagementConflictError('摊位资料已有更新，请核对最新品书图和链接后重试。');
      }
    }
    attempt = current;
    const pendingUploads = current.uploads.filter(({ path }) => !uploaded.has(path));
    const verified = await uploadPreparedDemandImages(scope, pendingUploads, signal, path => uploaded.add(path));

    const savedRevision = await withFieldRequestDeadline(signal, async deadline => {
      const { client, teamId, eventId, userId } = scope;
      const bearer = verified ?? await mapRequestBearer(client, userId, deadline);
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
      if (Array.isArray(data.syncedDays) && Array.isArray(data.skippedSyncDays)) onSync?.(data);
      return data.revision as string;
    });
    if (attempt === current) {
      attempt = undefined;
      uploaded.clear();
    }
    return savedRevision;
  };
}
