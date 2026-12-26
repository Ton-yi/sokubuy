import { isConflictCode } from './conflict-code.ts';
import type { NumberingRule } from '../domain/types.ts';
import type { BoothExistingProductSource } from './booth-product-catalog.ts';
import type { BoothTaskNote, DemandPriority, FieldDemandImage } from './cloud-demand.ts';
import { withFieldRequestDeadline } from './field-operations.ts';
import { createDemandImagePreparer, demandImagePath, uploadPreparedDemandImages, type DemandImageProfile } from './field-task-location.ts';
import { operationId } from './id.ts';
import { mapRequestBearer } from './map-request-auth.ts';
import { DictionaryMismatch, discardBoothDictionary, loadBoothDictionaries, type DictionaryRequest } from './map-booth-dictionary-cache.ts';
import { catalogLookupIndex, hallBoothIndex, indexPatchedHalls } from './task-entry-booth.ts';
import { mergeBoothExistingProducts } from './booth-product-catalog.ts';
import { customerNameKey, normalizeCustomerName } from './customer-selection-memory.ts';
import type { ManagedTask, TaskManagementScope } from './task-management.ts';

export type TaskEntryJoinedBooth = {
  id: string;
  code: string;
  boothIds: [string, string];
  boothCodes: [string, string];
  hasTasks: boolean;
  boothName?: string | null;
  boothInfoUrl?: string | null;
  boothURL?: string | null;
  note?: BoothTaskNote;
  catalogImages?: FieldDemandImage[];
  existingProducts?: BoothExistingProductSource[];
};

export type TaskEntryBooth = {
  id: string;
  code: string;
  prefix: string;
  number: number;
  suffix: string;
  cellId?: string;
  hasIndependentTasks?: boolean;
  joinedBooth?: TaskEntryJoinedBooth;
  boothName?: string | null;
  boothInfoUrl?: string | null;
  boothURL?: string | null;
  note?: BoothTaskNote;
  catalogImages?: FieldDemandImage[];
  existingProducts?: BoothExistingProductSource[];
};

export type TaskEntryHall = {
  id: string;
  day: string | null;
  name: string;
  venueName: string;
  venueId?: string;
  templateVersionId?: string | null;
  boothCount?: number;
  mapId?: string | null;
  numbering?: NumberingRule;
  canAdd?: boolean;
  /** False when this day's booth dictionary was deferred on initial multi-day load. */
  boothsLoaded?: boolean;
  booths: TaskEntryBooth[];
};

export type LoadTaskEntryCatalogOptions = {
  /** Preferred day to hydrate eagerly on initial load. Defaults to the first day with halls. */
  activeDay?: string | null;
  /** When true, eagerly hydrates every day in one batch (legacy behavior). Defaults to false. */
  loadAllDays?: boolean;
  /** Restrict dictionary hydration to these published maps for a scoped workbench operation. */
  mapIds?: ReadonlySet<string>;
};

export type TaskEntryCatalog = {
  days: (string | null)[];
  halls: TaskEntryHall[];
  customers: string[];
  teamCustomers?: string[];
  canAdd: boolean;
};

export type TaskEntryItemDraft = {
  name: string;
  referenceUnitPriceMinor: number | null;
  quantity: number;
  maxUnitPriceMinor: number | null;
  productImages: File[];
  productImagesHd?: boolean;
};

export type TaskEntryOrderNoteDraft = {
  text: string;
  images: File[];
  hd?: boolean;
};

export type TaskEntryCustomerDraft = {
  customerName: string;
  customerId?: string;
  anchorTaskId?: string;
  priority: DemandPriority;
  orderNote?: TaskEntryOrderNoteDraft;
  items: TaskEntryItemDraft[];
};

export type TaskEntryDraft = {
  boothId: string;
  joinedBoothId?: string;
  boothName?: string;
  expectedBoothName?: string | null;
  boothInfoUrl?: string | null;
  customerName: string;
  customerId?: string;
  anchorTaskId?: string;
  priority: DemandPriority;
  boothNote?: { text: string; version: string | null };
  catalogImages?: File[];
  existingCatalogImagePaths?: string[];
  syncBoothToEventDays?: string[];
  catalogImagesHd?: boolean;
  orderNote?: TaskEntryOrderNoteDraft;
  items: TaskEntryItemDraft[];
  customers?: TaskEntryCustomerDraft[];
};

type Upload = { file: File; path: string };
type TaskEntryItem = Omit<TaskEntryItemDraft, 'productImages' | 'productImagesHd'> & {
  taskId: string;
  images: string[];
  orderNote?: { text: string; images: string[] };
};
type TaskEntryCustomerCommand = {
  demandId: string;
  customerName: string;
  customerId?: string;
  anchorTaskId?: string;
  priority: DemandPriority;
  items: TaskEntryItem[];
};
type TaskEntryNote = NonNullable<TaskEntryDraft['boothNote']> & { images: string[] };
type TaskEntrySharedCommand = Omit<
  TaskEntryDraft,
  | 'customerName' | 'customerId' | 'anchorTaskId' | 'priority' | 'items' | 'customers'
  | 'boothNote' | 'catalogImages' | 'existingCatalogImagePaths' | 'catalogImagesHd' | 'orderNote'
> & { boothNote?: TaskEntryNote };
type SingleCustomerCommand = TaskEntrySharedCommand & {
  customerName: string;
  customerId?: string;
  anchorTaskId?: string;
  priority: DemandPriority;
  items: TaskEntryItem[];
};
type MultiCustomerCommand = TaskEntrySharedCommand & {
  customers: TaskEntryCustomerCommand[];
};

type EntryAttempt = {
  id: string;
  signature: string;
  uploads: Upload[];
  expectedTaskCount: number;
  command: SingleCustomerCommand | MultiCustomerCommand;
};

export class TaskEntryConflictError extends Error {}

type SparseHall = Omit<TaskEntryHall, 'booths' | 'numbering'> & {
  venueId: string;
  mapId: string | null;
  templateVersionId: string | null;
  boothCount: number;
  numbering: NumberingRule | null;
  activeBooths: Omit<TaskEntryBooth, 'code' | 'prefix' | 'number' | 'suffix' | 'cellId'>[];
};
export type SparseTaskEntryCatalog = Omit<TaskEntryCatalog, 'halls'> & { halls: SparseHall[] };
export type CrossDayBoothCandidate = Pick<TaskEntryBooth, 'code' | 'boothName' | 'boothInfoUrl' | 'boothURL' | 'catalogImages' | 'existingProducts'> & {
  day: string; mapId: string; boothId: string; note?: BoothTaskNote | null; boothCodes?: string[] | null;
};
export type TaskEntryBoothMeta = {
  revision: string; mapId: string; day: string | null; booth: TaskEntryBooth;
  crossDayBooths?: CrossDayBoothCandidate[]; crossDayJoinedBooths?: CrossDayBoothCandidate[];
};
export type BoothSyncResult = { syncedDays: string[]; skippedSyncDays: string[] };
export function syncResultMessage(result?: BoothSyncResult) {
  if (!result) return '';
  return [result.syncedDays.length ? '已同步 ' + result.syncedDays.join('、') : '',
    result.skippedSyncDays.length ? '已跳过 ' + result.skippedSyncDays.join('、') : ''].filter(Boolean).join('，');
}

class MissingCatalogRpc extends Error {}

function unavailable(cause: unknown, name: string) {
  const error = cause as { code?: string; message?: string };
  if (error?.code) return ['PGRST202', '42883'].includes(error.code);
  const message = error?.message ?? String(cause);
  if (/^(?:PGRST202|42883|not implemented|unimplemented|unsupported rpc)\b/i.test(message)) return true;
  return /function .*does not exist|could not find the function|(?:unexpected|unknown|unimplemented|unsupported) (?:mock )?rpc|rpc.*not implemented/i.test(message)
    || message === name || (message.includes(name) && /unexpected|unknown|not implemented|mock/i.test(message));
}

async function readEntryRpc(scope: TaskManagementScope, name: string, signal: AbortSignal, args = {}) {
  const { client, teamId, eventId, userId } = scope;
  const bearer = await mapRequestBearer(client, userId, signal);
  try {
    const request = client.rpc(name, { p_team_id: teamId, p_event_id: eventId, ...args });
    if (!request) throw new MissingCatalogRpc();
    const response = typeof request.setHeader === 'function'
      ? await request.setHeader('Authorization', bearer).abortSignal(signal)
      : await request; // older in-memory clients
    if (response?.error) throw response.error;
    if (response?.data == null) throw new MissingCatalogRpc();
    return response.data;
  } catch (cause) {
    signal.throwIfAborted();
    if (cause instanceof MissingCatalogRpc || unavailable(cause, name)) throw new MissingCatalogRpc();
    if ((cause as { code?: string })?.code === '42501') throw new Error('当前账号无法读取录入所需的活动地图和客户。');
    throw new Error('暂时无法读取活动摊位和客户。', { cause });
  } finally {
    await mapRequestBearer(client, userId, signal);
  }
}

export async function loadTaskEntryBoothMeta(scope: TaskManagementScope, boothId: string, signal: AbortSignal): Promise<TaskEntryBoothMeta | null> {
  try {
    const point = await readEntryRpc(scope, 'task_entry_booth_meta', signal, { p_booth_id: boothId });
    if (typeof point.revision !== 'string' || !/^\d+$/.test(point.revision) || typeof point.mapId !== 'string'
      || (point.day !== null && typeof point.day !== 'string')
      || (point.booth?.id !== boothId && point.booth?.joinedBooth?.id !== boothId)) {
      throw new Error('暂时无法核对摊位资料。');
    }
    return point;
  } catch (cause) {
    if (cause instanceof MissingCatalogRpc) return null;
    throw cause;
  }
}

function checkCatalog(data: TaskEntryCatalog | SparseTaskEntryCatalog) {
  if (!Array.isArray(data?.days) || !Array.isArray(data.halls) || !Array.isArray(data.customers)
    || (data.teamCustomers !== undefined && (!Array.isArray(data.teamCustomers) || !data.teamCustomers.every(item => typeof item === 'string')))
    || typeof data.canAdd !== 'boolean') throw new Error('暂时无法读取活动摊位和客户。');
}

const deferredSparseHalls = new WeakMap<TaskEntryCatalog, Map<string, SparseHall>>();

function sparseHallKey(hall: Pick<TaskEntryHall, 'day' | 'id' | 'mapId'>): string {
  return JSON.stringify([hall.day ?? null, hall.id, hall.mapId ?? null]);
}

function resolveInitialActiveDay(sparse: SparseTaskEntryCatalog, requestedDay?: string | null): string | null {
  if (requestedDay !== undefined && sparse.halls.some(hall => hall.day === requestedDay)) {
    return requestedDay;
  }
  const firstDayWithHalls = sparse.days.find(day => sparse.halls.some(hall => hall.day === day));
  if (firstDayWithHalls !== undefined) return firstDayWithHalls;
  return sparse.halls[0]?.day ?? sparse.days[0] ?? null;
}

async function hydrateSparseHall(
  sparseHall: SparseHall,
  dictionary: { templateVersionId: string; booths: [string, string, string, number, string, string][] } | undefined,
): Promise<TaskEntryHall> {
  const { activeBooths, numbering, ...hall } = sparseHall;
  const active = new Map(activeBooths.map(booth => [booth.id, booth]));
  if (dictionary && (dictionary.templateVersionId !== hall.templateVersionId || dictionary.booths.length !== hall.boothCount)) {
    throw new DictionaryMismatch();
  }
  const booths = (dictionary?.booths ?? []).map(([id, code, prefix, number, suffix, cellId]) => {
    const metadata = active.get(id);
    if (metadata) active.delete(id);
    return {
      id, code, prefix, number, suffix, cellId, hasIndependentTasks: false,
      boothName: null, boothInfoUrl: null, boothURL: null, catalogImages: [], existingProducts: [], ...metadata,
    };
  });
  if (active.size) {
    if (hall.mapId) await discardBoothDictionary(hall.mapId);
    throw new DictionaryMismatch();
  }
  return { ...hall, numbering: numbering ?? undefined, boothsLoaded: true, booths };
}

export function isTaskEntryCatalogDayLoaded(catalog: TaskEntryCatalog | undefined, day: string | null): boolean {
  if (!catalog) return false;
  return !catalog.halls.some(hall => hall.day === day && hall.boothsLoaded === false);
}

async function loadSparse(
  scope: TaskManagementScope,
  signal: AbortSignal,
  options?: LoadTaskEntryCatalogOptions,
): Promise<TaskEntryCatalog> {
  const response: SparseTaskEntryCatalog = await readEntryRpc(scope, 'task_entry_catalog_sparse', signal);
  checkCatalog(response);
  const selected = options?.mapIds;
  const sparse = selected
    ? { ...response, halls: response.halls.filter(hall => hall.mapId && selected.has(hall.mapId)) }
    : response;
  const distinctHallDays = new Set(sparse.halls.map(hall => hall.day));
  const eagerAll = Boolean(options?.loadAllDays) || distinctHallDays.size <= 1;
  const activeDay = eagerAll ? null : resolveInitialActiveDay(sparse, options?.activeDay);

  const requests = new Map<string, DictionaryRequest>();
  const deferred = new Map<string, SparseHall>();
  for (const hall of sparse.halls) {
    if (!Array.isArray(hall.activeBooths)) throw new MissingCatalogRpc();
    const { mapId, templateVersionId, boothCount } = hall;
    if (mapId && templateVersionId) {
      if (eagerAll || hall.day === activeDay) {
        requests.set(mapId, { mapId, templateVersionId, boothCount });
      } else if (boothCount > 0) {
        deferred.set(sparseHallKey(hall), hall);
      }
    } else if (boothCount || hall.activeBooths.length) {
      throw new MissingCatalogRpc();
    }
  }
  const dictionaries = requests.size
    ? await loadBoothDictionaries([...requests.values()],
      JSON.stringify([scope.userId, scope.teamId, scope.eventId]), signal, async ids => {
        const data = await readEntryRpc(scope, 'get_event_map_booth_dictionary', signal, { p_map_ids: ids });
        if (!Array.isArray(data)) throw new MissingCatalogRpc();
        return data;
      })
    : new Map();
  await mapRequestBearer(scope.client, scope.userId, signal);
  const halls: TaskEntryHall[] = [];
  for (const sparseHall of sparse.halls) {
    const key = sparseHallKey(sparseHall);
    if (deferred.has(key)) {
      const { activeBooths: _active, numbering, ...rest } = sparseHall;
      halls.push({ ...rest, numbering: numbering ?? undefined, boothsLoaded: false, booths: [] });
      continue;
    }
    const dictionary = sparseHall.mapId ? dictionaries.get(sparseHall.mapId) : undefined;
    halls.push(await hydrateSparseHall(sparseHall, dictionary));
  }
  const catalog: TaskEntryCatalog = { ...sparse, halls };
  if (deferred.size) deferredSparseHalls.set(catalog, deferred);
  return catalog;
}

export async function loadTaskEntryCatalog(
  scope: TaskManagementScope,
  signal: AbortSignal,
  options?: LoadTaskEntryCatalogOptions,
): Promise<TaskEntryCatalog> {
  let catalog: TaskEntryCatalog;
  for (let attempt = 0; ; attempt++) {
    try {
      catalog = await loadSparse(scope, signal, options);
    } catch (cause) {
      if (cause instanceof DictionaryMismatch) {
        if (attempt === 0) continue;
      } else if (!(cause instanceof MissingCatalogRpc)) throw cause;
      // A persistent mismatch needs one complete snapshot, with no sparse overlays.
      catalog = await readEntryRpc(scope, 'task_entry_catalog', signal);
      checkCatalog(catalog);
    }
    break;
  }
  // Warm once outside React, including the legacy path.
  catalogLookupIndex(catalog);
  return catalog;
}

/**
 * Lazily loads and merges the booth dictionaries for a single event day on demand.
 * Returns the exact same catalog reference with zero RPCs when the day is already hydrated.
 */
export async function ensureDayBoothDictionariesLoaded(
  catalog: TaskEntryCatalog,
  scope: TaskManagementScope,
  day: string | null,
  signal: AbortSignal,
): Promise<TaskEntryCatalog> {
  const pendingHalls = catalog.halls.filter(hall => hall.day === day && hall.boothsLoaded === false);
  if (!pendingHalls.length) return catalog;
  const deferred = deferredSparseHalls.get(catalog);
  if (!deferred) return catalog;

  const requests = new Map<string, DictionaryRequest>();
  const matchedKeys = new Set<string>();
  for (const hall of pendingHalls) {
    const key = sparseHallKey(hall);
    const sparseHall = deferred.get(key);
    if (!sparseHall || !sparseHall.mapId || !sparseHall.templateVersionId) continue;
    matchedKeys.add(key);
    requests.set(sparseHall.mapId, {
      mapId: sparseHall.mapId,
      templateVersionId: sparseHall.templateVersionId,
      boothCount: sparseHall.boothCount,
    });
  }
  if (!requests.size) return catalog;

  try {
    const dictionaries = await loadBoothDictionaries(
      [...requests.values()],
      JSON.stringify([scope.userId, scope.teamId, scope.eventId]),
      signal,
      async ids => {
        const data = await readEntryRpc(scope, 'get_event_map_booth_dictionary', signal, { p_map_ids: ids });
        if (!Array.isArray(data)) throw new MissingCatalogRpc();
        return data;
      },
    );
    await mapRequestBearer(scope.client, scope.userId, signal);
    const nextHalls: TaskEntryHall[] = [];
    for (const hall of catalog.halls) {
      const key = sparseHallKey(hall);
      if (!matchedKeys.has(key)) {
        nextHalls.push(hall);
        continue;
      }
      const sparseHall = deferred.get(key)!;
      const dictionary = sparseHall.mapId ? dictionaries.get(sparseHall.mapId) : undefined;
      nextHalls.push(await hydrateSparseHall(sparseHall, dictionary));
    }
    const remaining = new Map(deferred);
    for (const key of matchedKeys) remaining.delete(key);
    const nextCatalog: TaskEntryCatalog = { ...catalog, halls: nextHalls };
    if (remaining.size) deferredSparseHalls.set(nextCatalog, remaining);
    catalogLookupIndex(nextCatalog);
    return nextCatalog;
  } catch (cause) {
    if (cause instanceof DictionaryMismatch || cause instanceof MissingCatalogRpc) {
      return loadTaskEntryCatalog(scope, signal, { activeDay: day });
    }
    throw cause;
  }
}

/**
 * Merges a freshly hydrated day's halls into the latest `current` catalog (which may have been
 * patched by realtime task updates while the dictionary RPC was in flight), preserving any
 * remaining deferred days in `deferredSparseHalls`.
 */
export function mergeHydratedDayIntoCatalog(
  current: TaskEntryCatalog,
  hydrated: TaskEntryCatalog,
  day: string | null,
  base?: TaskEntryCatalog,
): TaskEntryCatalog {
  // Local task patches and day hydrations retain the immutable days array. Each
  // full RPC snapshot decodes its own array, even when its dates are identical.
  if (base && current.days !== base.days) return current;
  if (current === hydrated || current === base || (base && hydrated.days !== base.days)) return hydrated;
  const hydratedByKey = new Map(
    hydrated.halls
      .filter(hall => hall.day === day && hall.boothsLoaded !== false)
      .map(hall => [sparseHallKey(hall), hall] as const),
  );
  if (!hydratedByKey.size) return current;
  let changed = false;
  const nextHalls = current.halls.map(hall => {
    const key = sparseHallKey(hall);
    const replacement = hydratedByKey.get(key);
    if (!replacement || hall.boothsLoaded !== false) return hall;
    changed = true;
    return replacement;
  });
  if (!changed) return current;
  const merged: TaskEntryCatalog = { ...current, halls: nextHalls };
  const currentDeferred = deferredSparseHalls.get(current);
  if (currentDeferred) {
    const remaining = new Map(currentDeferred);
    for (const key of hydratedByKey.keys()) remaining.delete(key);
    if (remaining.size) deferredSparseHalls.set(merged, remaining);
  }
  catalogLookupIndex(merged);
  return merged;
}

type Row = ManagedTask['row'];

function groupTasks(tasks: readonly ManagedTask[]) {
  const groups = new Map<string, Row[]>();
  for (const { row } of tasks) {
    if (row.boothIsMapped === false || !row.eventBoothId) continue;
    const rows = groups.get(row.eventBoothId);
    if (rows) rows.push(row);
    else groups.set(row.eventBoothId, [row]);
  }
  return groups;
}

function sameImages(a?: FieldDemandImage[], b?: FieldDemandImage[]) {
  return a === b || (!!a && !!b && a.length === b.length
    && a.every((image, i) => image.path === b[i].path && image.url === b[i].url && image.alt === b[i].alt));
}

function sameCatalogRows(before: Row[], after: Row[]) {
  if (before.length !== after.length) return false;
  return before.every((a, i) => {
    const b = after[i];
    return a === b || (a.taskId === b.taskId && a.itemName === b.itemName
      && a.referenceUnitPriceMinor === b.referenceUnitPriceMinor && a.maxUnitPriceMinor === b.maxUnitPriceMinor
      && a.customerDemandId === b.customerDemandId && a.boothName === b.boothName
      && a.boothInfoUrl === b.boothInfoUrl && a.boothURL === b.boothURL
      && a.joinedBoothIds?.[0] === b.joinedBoothIds?.[0] && a.joinedBoothIds?.[1] === b.joinedBoothIds?.[1]
      && a.boothTaskNote?.text === b.boothTaskNote?.text && a.boothTaskNote?.version === b.boothTaskNote?.version
      && sameImages(a.boothTaskNote?.images, b.boothTaskNote?.images) && sameImages(a.catalogImages, b.catalogImages));
  });
}

export function taskBoothMetadata(rows: Row[]) {
  const row = rows[0];
  const url = row?.boothInfoUrl !== undefined ? row.boothInfoUrl : row?.boothURL ?? null;
  const existingProducts = mergeBoothExistingProducts({ rows }).map(({ name, referenceUnitPriceMinor, priceConflict }) =>
    ({ name, referenceUnitPriceMinor, ...(priceConflict ? { priceConflict } : {}) }));
  return {
    boothName: row?.boothName ?? null, boothInfoUrl: url, boothURL: url,
    catalogImages: row?.catalogImages ?? [], existingProducts,
    ...(row?.boothTaskNote && { note: row.boothTaskNote }),
  };
}

// The consistent task snapshot contains server IDs (including a newly created pair),
// image paths and note versions. Never invent receipts or put pending Files in the catalog.
export function patchTaskEntryCatalog(catalog: TaskEntryCatalog, previous: readonly ManagedTask[], next: readonly ManagedTask[]) {
  if (previous === next) return catalog;
  const before = groupTasks(previous), after = groupTasks(next);
  const index = catalogLookupIndex(catalog);
  const copies = new Map<TaskEntryHall, TaskEntryHall>();
  const changed = new Map<TaskEntryHall, Set<number>>();
  function update(id: string, patch: Partial<TaskEntryBooth>) {
    const location = index.byId.get(id);
    if (!location) return;
    const { hall } = location;
    const slot = hallBoothIndex(hall.booths).layout.positions.get(id);
    if (slot === undefined) return;
    let copy = copies.get(hall);
    if (!copy) {
      copy = { ...hall, booths: hall.booths.slice() };
      copies.set(hall, copy);
      changed.set(hall, new Set());
    }
    const booth = { ...copy.booths[slot], ...patch };
    if (booth.note === undefined) delete booth.note;
    copy.booths[slot] = booth;
    changed.get(hall)!.add(slot);
  }

  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const old = before.get(id) ?? [], rows = after.get(id) ?? [];
    if (sameCatalogRows(old, rows)) continue;
    const source = rows[0] ?? old[0];
    const ids = source.joinedBoothIds;
    const a = index.byId.get(ids?.[0] ?? id)?.booth;
    if (!a) continue;
    // An empty booth retains its circle, note and images when the last task moves away.
    const metadata = rows.length ? { ...taskBoothMetadata(rows), note: source.boothTaskNote ?? undefined }
      : { existingProducts: [] };
    if (ids) {
      const b = index.byId.get(ids[1])?.booth;
      if (!b) continue;
      const joinedBooth: TaskEntryJoinedBooth = {
        ...(a.joinedBooth?.id === id && a.joinedBooth), id, boothIds: ids,
        code: source.boothCode, boothCodes: source.joinedBoothCodes ?? [a.code, b.code],
        hasTasks: rows.length > 0, ...metadata,
      };
      if (joinedBooth.note === undefined) delete joinedBooth.note;
      update(ids[0], { joinedBooth });
      update(ids[1], { joinedBooth });
    } else update(id, { hasIndependentTasks: rows.length > 0, ...metadata });
  }

  // Team customers can outlive every task in this event. Only a server catalog can remove them.
  const known = new Set(catalog.customers.map(customerNameKey));
  const additions: string[] = [];
  for (const { row } of next) {
    const key = customerNameKey(row.customerName);
    if (!key || known.has(key)) continue;
    known.add(key);
    additions.push(normalizeCustomerName(row.customerName));
  }
  const customers = additions.length ? catalog.customers.concat(additions) : catalog.customers;
  if (!copies.size) {
    if (customers === catalog.customers) return catalog;
    const nextCatalog = { ...catalog, customers };
    const deferred = deferredSparseHalls.get(catalog);
    if (deferred) deferredSparseHalls.set(nextCatalog, deferred);
    return nextCatalog;
  }
  const halls = catalog.halls.map(hall => copies.get(hall) ?? hall);
  indexPatchedHalls(catalog.halls, halls, changed);
  const nextCatalog = { ...catalog, halls, customers };
  const deferred = deferredSparseHalls.get(catalog);
  if (deferred) deferredSparseHalls.set(nextCatalog, deferred);
  return nextCatalog;
}

function deterministicUuid(seed: string, salt: string): string {
  const input = `${seed}:${salt}`;
  const h = [0x811c9dc5, 0x9e3779b1, 0x85ebca6b, 0xc2b2ae35];
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i);
    h[0] = Math.imul(h[0]! ^ c, 0x01000193) >>> 0;
    h[1] = Math.imul(h[1]! ^ (c + i), 0x85ebca6b) >>> 0;
    h[2] = Math.imul(h[2]! ^ (c * 31 + i), 0xc2b2ae35) >>> 0;
    h[3] = Math.imul(h[3]! ^ ((c << 3) + i), 0x27d4eb2f) >>> 0;
  }
  for (let r = 0; r < 4; r += 1) {
    h[r] = Math.imul(h[r]! ^ (h[r]! >>> 15), 0x735a2d97) >>> 0;
    h[r] = (h[r]! ^ (h[r]! >>> 16)) >>> 0;
  }
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 4; i += 1) {
    const v = h[i]!;
    bytes[i * 4] = (v >>> 24) & 0xff;
    bytes[i * 4 + 1] = (v >>> 16) & 0xff;
    bytes[i * 4 + 2] = (v >>> 8) & 0xff;
    bytes[i * 4 + 3] = v & 0xff;
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function createTaskEntryWriter(scope: TaskManagementScope, writerOptions?: { fixedOperationId?: string }) {
  return createTaskEntrySession(scope, writerOptions).save;
}

const fixedOperationIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Stage media without creating tasks. Copilot commits one or more prepared commands in the claim transaction. */
export async function prepareTaskEntryCommand(
  scope: TaskManagementScope, operationId: string, draft: TaskEntryDraft, signal: AbortSignal,
) {
  if (!fixedOperationIdPattern.test(operationId)) throw new Error('PROPOSAL_CONFLICT');
  const session = createTaskEntrySession(scope, { fixedOperationId: operationId });
  const { current } = await session.stage(draft, signal);
  return current.command;
}

function createTaskEntrySession(scope: TaskManagementScope, writerOptions?: { fixedOperationId?: string }) {
  const fixedOpId = writerOptions?.fixedOperationId && fixedOperationIdPattern.test(writerOptions.fixedOperationId)
    ? writerOptions.fixedOperationId.toLowerCase()
    : null;
  const getPrepared = createDemandImagePreparer();
  const fileIds = new WeakMap<File, string>();
  const uploaded = new Set<string>();
  let attempt: EntryAttempt | undefined;

  function imageId(file: File) {
    const existing = fileIds.get(file);
    if (existing) return existing;
    const id = operationId();
    fileIds.set(file, id);
    return id;
  }

  function prepare(draft: TaskEntryDraft): EntryAttempt {
    const {
      items: draftItems,
      customers: draftCustomers,
      boothNote,
      catalogImages,
      existingCatalogImagePaths,
      catalogImagesHd: _catalogImagesHd,
      orderNote,
      expectedBoothName,
      ...entry
    } = draft;

    const uploads: Upload[] = [];
    function imagePaths(files: File[], owner: string, uniqueId = false) {
      return files.map(file => {
        const uploadId = uniqueId ? operationId() : imageId(file);
        const fileName = demandImagePath(scope, owner, file, uploadId).split('/').pop();
        const path = [scope.teamId, scope.eventId, draft.boothId, owner, fileName].join('/');
        uploads.push({ file, path });
        return path;
      });
    }

    if (draftCustomers && draftCustomers.length > 0) {
      const {
        customerName: _customerName,
        customerId: _customerId,
        anchorTaskId: _anchorTaskId,
        priority: _priority,
        ...sharedEntry
      } = entry;
      const signature = JSON.stringify(
        { ...sharedEntry, customers: draftCustomers, boothNote, catalogImages, existingCatalogImagePaths },
        (_key, value: unknown) => value instanceof File ? imageId(value) : value,
      );
      if (attempt?.signature === signature) return attempt;

      const sharedProductPaths = new Map<string, string>();
      function sharedProductImagePaths(files: File[], ownerTaskId: string) {
        return files.map(file => {
          const id = imageId(file);
          const existingPath = sharedProductPaths.get(id);
          if (existingPath) return existingPath;
          const fileName = demandImagePath(scope, ownerTaskId, file, id).split('/').pop();
          const path = [scope.teamId, scope.eventId, draft.boothId, ownerTaskId, fileName].join('/');
          sharedProductPaths.set(id, path);
          uploads.push({ file, path });
          return path;
        });
      }

      let expectedTaskCount = 0;
      const customers: TaskEntryCustomerCommand[] = draftCustomers.map((customer, custIndex) => {
        const demandId = fixedOpId ? deterministicUuid(fixedOpId, `demand:${custIndex}`) : operationId();
        const sourceItems: TaskEntryItemDraft[] = customer.items.length > 0
          ? customer.items
          : [{ name: '', quantity: 1, referenceUnitPriceMinor: null, maxUnitPriceMinor: null, productImages: [] }];
        const items: TaskEntryItem[] = sourceItems.map(({ productImages, productImagesHd: _hd, ...item }, index) => {
          const taskId = fixedOpId ? deterministicUuid(fixedOpId, `task:${custIndex}:${index}`) : operationId();
          return {
            ...item,
            taskId,
            images: sharedProductImagePaths(productImages, taskId),
            ...(index === 0 && customer.orderNote
              ? { orderNote: { text: customer.orderNote.text, images: imagePaths(customer.orderNote.images, taskId, true) } }
              : {}),
          };
        });
        expectedTaskCount += items.length;
        return {
          demandId,
          customerName: customer.customerName,
          ...(customer.customerId ? { customerId: customer.customerId } : {}),
          ...(customer.anchorTaskId ? { anchorTaskId: customer.anchorTaskId } : {}),
          priority: customer.priority,
          items,
        };
      });

      const command: MultiCustomerCommand = {
        ...sharedEntry,
        ...(expectedBoothName !== undefined ? { expectedBoothName } : {}),
        customers,
      };
      if (boothNote || existingCatalogImagePaths?.length || catalogImages?.length) {
        command.boothNote = {
          ...(boothNote ?? { text: '', version: null }),
          images: [...new Set([...(existingCatalogImagePaths ?? []), ...imagePaths(catalogImages ?? [], 'note')])],
        };
      }
      return { id: fixedOpId ?? operationId(), signature, uploads, expectedTaskCount, command };
    }

    // A refreshed catalog may show the new name before the save receipt arrives.
    // Replay that write with its original expected name and operation ID.
    const signature = JSON.stringify({ ...entry, items: draftItems, boothNote, catalogImages, existingCatalogImagePaths, orderNote },
      (_key, value: unknown) => value instanceof File ? imageId(value) : value);
    if (attempt?.signature === signature) return attempt;

    const items: TaskEntryItem[] = draftItems.map(({ productImages, productImagesHd: _hd, ...item }, index) => {
      const taskId = fixedOpId ? deterministicUuid(fixedOpId, `task:${index}`) : operationId();
      return { ...item, taskId, images: imagePaths(productImages, taskId),
        ...(index === 0 && orderNote ? { orderNote: { text: orderNote.text, images: imagePaths(orderNote.images, taskId) } } : {}) };
    });
    const command: SingleCustomerCommand = { ...entry, expectedBoothName, items };
    if (boothNote || existingCatalogImagePaths?.length || catalogImages?.length) {
      command.boothNote = { ...(boothNote ?? { text: '', version: null }),
        images: [...new Set([...(existingCatalogImagePaths ?? []), ...imagePaths(catalogImages ?? [], 'note')])] };
    }
    return { id: fixedOpId ?? operationId(), signature, uploads, expectedTaskCount: items.length, command };
  }

  async function stage(draft: TaskEntryDraft, signal: AbortSignal) {
    function prepareImages(files: File[], profile: DemandImageProfile = 'default', hd?: boolean) {
      return Promise.all(files.map(file => getPrepared(file, signal, profile, { hd })));
    }
    const catalogImagesHd = draft.catalogImagesHd ?? true;
    let preparedDraft: TaskEntryDraft;
    if (draft.customers && draft.customers.length > 0) {
      const [catalogImages, customers] = await Promise.all([
        draft.catalogImages && prepareImages(draft.catalogImages, catalogImagesHd ? 'catalog' : 'default', catalogImagesHd),
        Promise.all(draft.customers.map(async customer => {
          const [customerNoteImages, customerItems] = await Promise.all([
            customer.orderNote && prepareImages(customer.orderNote.images, 'default', customer.orderNote.hd),
            Promise.all(customer.items.map(async ({ productImagesHd, ...item }) => ({
              ...item,
              productImages: await prepareImages(item.productImages, 'default', productImagesHd),
            }))),
          ]);
          return {
            ...customer,
            items: customerItems,
            ...(customer.orderNote && customerNoteImages
              ? { orderNote: { text: customer.orderNote.text, images: customerNoteImages } }
              : {}),
          };
        })),
      ]);
      preparedDraft = { ...draft, catalogImages, customers, items: [] };
    } else {
      const [catalogImages, noteImages, items] = await Promise.all([
        draft.catalogImages && prepareImages(draft.catalogImages, catalogImagesHd ? 'catalog' : 'default', catalogImagesHd),
        draft.orderNote && prepareImages(draft.orderNote.images, 'default', draft.orderNote.hd),
        Promise.all(draft.items.map(async ({ productImagesHd, ...item }) => ({
          ...item, productImages: await prepareImages(item.productImages, 'default', productImagesHd),
        }))),
      ]);
      preparedDraft = { ...draft, items, catalogImages };
      if (draft.orderNote && noteImages) preparedDraft.orderNote = { ...draft.orderNote, images: noteImages };
    }
    const current = prepare(preparedDraft);
    attempt = current;
    const pendingUploads = current.uploads.filter(({ path }) => !uploaded.has(path));
    const verified = await uploadPreparedDemandImages(scope, pendingUploads, signal, path => uploaded.add(path));
    return { current, verified };
  }

  async function save(draft: TaskEntryDraft, signal: AbortSignal, onSync?: (result: BoothSyncResult) => void): Promise<string[]> {
    const { current, verified } = await stage(draft, signal);
    const { client, teamId, eventId, userId } = scope;
    const taskIds = await withFieldRequestDeadline(signal, async deadline => {
      const bearer = verified ?? await mapRequestBearer(client, userId, deadline);
      const { data, error } = await client.rpc('task_entry_add', {
        p_team_id: teamId, p_event_id: eventId, p_operation_id: current.id, p_command: current.command,
      }).setHeader('Authorization', bearer).abortSignal(deadline);
      await mapRequestBearer(client, userId, deadline);
      if (error?.code === '42501') throw new Error('当前账号无法在这个活动日添加任务。');
      if (isConflictCode(error?.code) && error.message === 'The booth circle name changed. Refresh before saving.') {
        if (attempt === current) attempt = undefined;
        throw new TaskEntryConflictError('这个摊位的社团名刚刚有更新，请核对后重试。');
      }
      if (isConflictCode(error?.code) && (error.message === 'The selected customer no longer matches.'
        || error.message === 'The task customer changed. Refresh before saving.')) {
        throw new TaskEntryConflictError('客户资料已更新，请核对该商品所属的客户后重试。');
      }
      if (isConflictCode(error?.code)) throw new TaskEntryConflictError('摊位备注或活动地图刚刚有更新，请核对最新资料后重试。');
      if (error?.code === '23P01') throw new TaskEntryConflictError(draft.joinedBoothId
        ? '两个半摊中已有独立任务，请核对摊位后再录入合摊。' : '这个半摊已有合摊任务，请输入合摊编号。');
      if (error?.code === '23514') throw new Error('活动或该活动日当前无法接收新任务，请检查结算状态。');
      if (error?.code === '23503') {
        for (const { path } of current.uploads) uploaded.delete(path);
        throw new Error('有图片尚未保存成功，请保留当前输入并重试。');
      }
      if (error && ['22023', '22P02', '23505'].includes(error.code)) throw new Error('请核对摊位、客户、商品及图片后再保存。');
      if (error || !Array.isArray(data?.taskIds) || data.taskIds.length !== current.expectedTaskCount
        || !data.taskIds.every((id: unknown) => typeof id === 'string')) {
        throw new Error('暂时无法确认保存结果。可保留当前输入重试。');
      }
      if (Array.isArray(data.syncedDays) && Array.isArray(data.skippedSyncDays)) onSync?.(data);
      return data.taskIds as string[];
    });
    if (attempt === current) {
      attempt = undefined;
      uploaded.clear();
    }
    return taskIds;
  }
  return { stage, save };
}
