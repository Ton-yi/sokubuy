import {
  DEFAULT_SIGNING_DEFERRAL_LIST, deriveDeferralModeFromLists, isEventPreferencesPatch, isValidDeferralListId,
  readEventPreferences, resolveActiveDeferralLists,
} from './event-preferences.ts';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { CloudDemandTask, DemandPriority } from './cloud-demand.ts';
import type { EventDayHours } from './event-calendar.ts';
import { defaultEventMap, type EventMapLocation, type EventMapRow } from './event-maps.ts';
import { orderFieldEventMaps } from './field-event-menu.ts';
import {
  fieldBoothProductGroups,
  suggestedPurchasePrice,
} from './field-booth-todos.ts';
import type {
  BoothPaidSource,
  BoothProductEdit,
  BoothPurchaseAllocation,
  BoothPurchaseOutcome,
  BoothPurchaseSummary,
} from './field-booth-purchase.ts';
import type { FieldBoothAction } from './field-booth-actions.ts';
import { deriveFieldChatRoomScope, type FieldChatEventHallOption, type FieldChatMessage, type FieldChatRoom } from './field-chat.ts';
import type { FieldChatBoothCatalogEntry } from './field-chat-booth-catalog.ts';
import type { FieldDeferral, FieldDeferralAudience, FieldDeferralKind, FieldDeferralOutcome, FieldDeferralResolution, FieldDeferralSnapshot } from './field-deferrals.ts';
import type { FormalCommand, FormalDay, FormalProposal, FormalReport, FormalVersionSummary } from './field-formal-settlement.ts';
import { fieldJoinedBooths } from './field-joined-booths.ts';
import type { FieldLocationMark, FieldMarkTarget } from './field-marks.ts';
import type { FieldMarkCommand, FieldMarkCommandScope } from './field-mark-commands.ts';
import type { FieldOperation, FieldOperationsSnapshot, FieldTaskState } from './field-operations.ts';
import type { FieldVenueMark } from './field-presence.ts';
import type { ReconciliationCommand, ReconciliationLine, ReconciliationReport } from './field-reconciliation.ts';
import type { FieldRouteArrowStyle } from './field-route-arrow-style.ts';
import type { FieldSavedRoute } from './field-route-library.ts';
import type { FieldSyncWatermarks } from './field-sync-watermarks.ts';
import type { TaskActivityEntry, TaskActivityKind } from './field-task-activity-log.ts';
import type { FieldTaskComment } from './field-task-comments.ts';
import { taskBoothMetadata, type SparseTaskEntryCatalog, type TaskEntryCatalog, type TaskEntryJoinedBooth } from './task-entry.ts';
import { formatJoinedBoothCode } from './task-entry-booth.ts';
import { refreshStaleRehearsalPresence } from './rehearsal-v060-presence.ts';
import { handleRehearsalPriorityRpc, resolveRehearsalPriorityDisplayStyle } from './rehearsal-v060-priority-rpc.ts';
import type { PrivateRehearsal } from './private-rehearsal.ts';
import {
  createInitialRehearsalState,
  createPrivateRehearsalDataset,
  createRehearsalDatasetMeta,
  deterministicUuid,
  REHEARSAL_DAY_1,
  REHEARSAL_IDS,
  type RehearsalDatasetMeta,
  type RehearsalFieldActivity,
  type RehearsalPersistedState,
} from './rehearsal-field-dataset.ts';

export const REHEARSAL_STATE_STORAGE_KEY = 'sokubuy.rehearsal-field-state.v1';
export const MAX_REHEARSAL_INLINE_UPLOAD_BYTES = 512 * 1024;

export type RehearsalFieldSandbox = {
  client: SupabaseClient;
  userId: string;
  teamId: string;
  eventId: string;
  location: EventMapLocation;
  maps: EventMapRow[];
  eventDays: string[];
  eventDayHours: EventDayHours[];
  getActivity: (mapId: string) => RehearsalFieldActivity | undefined;
  reset: () => void;
  clearIndexedDb: () => Promise<void>;
};

type RpcError = { code: string; message: string };
type QueryResult<T = unknown> = { data: T; error: RpcError | null; count?: number | null };

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() { return store.size; },
    clear() { store.clear(); },
    getItem(key: string) { return store.has(key) ? store.get(key)! : null; },
    key(index: number) { return [...store.keys()][index] ?? null; },
    removeItem(key: string) { store.delete(key); },
    setItem(key: string, value: string) { store.set(String(key), String(value)); },
  };
}

function defaultStorage(): Storage {
  if (typeof window !== 'undefined') {
    try {
      return window.localStorage;
    } catch {
      // Fallback when localStorage is blocked by browser privacy settings.
    }
  }
  return createMemoryStorage();
}

function generateUuid(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID().toLowerCase();
  }
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function nextRevisionString(value: string): string {
  return /^\d+$/.test(value) ? (BigInt(value) + 1n).toString() : '2';
}

function cancelRemovedDeferrals(state: RehearsalPersistedState, validIds: Set<string>) {
  const slot = (row: Pick<FieldDeferralOutcome, 'boothId' | 'taskId' | 'deferralKind'>) =>
    JSON.stringify([row.boothId ?? row.taskId, row.deferralKind ?? 'general']);
  const deferrals: FieldDeferral[] = [];
  const cancelled = new Map<string, RehearsalPersistedState['deferralOutcomes'][number]>();
  const resolvedAt = new Date().toISOString();
  for (const row of state.deferrals) {
    if (validIds.has(row.deferralKind ?? 'general')) {
      deferrals.push(row);
      continue;
    }
    cancelled.set(slot(row), {
      deferralKind: row.deferralKind, deferralId: row.deferralId, revision: nextRevisionString(row.revision),
      taskId: row.taskId, boothId: row.boothId, eventDay: row.eventDay ?? null,
      resolution: 'cancelled', resolvedAt, signingNote: row.signingNote ?? '',
    });
  }
  if (!cancelled.size) return null;
  const deferralOutcomes = state.deferralOutcomes.filter(row => !cancelled.has(slot(row)));
  for (const outcome of cancelled.values()) deferralOutcomes.push(outcome);
  return { deferrals, deferralOutcomes };
}

function encodeBytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function decodeDataUrlToBlob(dataUrl: string, fallbackType: string): Blob {
  const match = /^data:([^;,]+)?(?:;(base64))?,([\s\S]*)$/i.exec(dataUrl);
  if (!match) return new Blob([], { type: fallbackType });
  const mime = match[1] || fallbackType || 'application/octet-stream';
  if (match[2]) {
    if (typeof Buffer !== 'undefined') {
      const buf = Buffer.from(match[3], 'base64');
      return new Blob([new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)], { type: mime });
    }
    const binary = atob(match[3]);
    const arr = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) arr[i] = binary.charCodeAt(i);
    return new Blob([arr], { type: mime });
  }
  return new Blob([decodeURIComponent(match[3])], { type: mime });
}

const REHEARSAL_IDB_STORES: readonly { dbName: string; stores: readonly string[] }[] = [
  { dbName: 'stallrun-outbox-v1', stores: ['operations', 'sequences', 'chatImages', 'commentImages'] },
  { dbName: 'stallrun-booth-purchase-drafts', stores: ['drafts', 'photos'] },
  { dbName: 'stallrun-field-image-bytes', stores: ['metadata', 'images'] },
  { dbName: 'sokubuy-event-map-geometry-cache', stores: ['snapshots'] },
  { dbName: 'sokubuy-task-manual-checkpoints', stores: ['checkpoints'] },
];

function recordMatchesMarkers(key: unknown, value: unknown, markers: readonly string[]): boolean {
  const candidates: string[] = [];
  if (typeof key === 'string') candidates.push(key);
  else if (Array.isArray(key)) {
    for (const part of key) if (typeof part === 'string') candidates.push(part);
  }
  if (value && typeof value === 'object') {
    const row = value as Record<string, unknown>;
    for (const field of ['key', 'scope', 'id', 'eventId', 'teamId', 'userId', 'mapScope']) {
      if (typeof row[field] === 'string') candidates.push(row[field] as string);
    }
  }
  return candidates.some(text => markers.some(marker => text.includes(marker)));
}

async function purgeExistingIdbStores(dbName: string, storeNames: readonly string[], markers: readonly string[]): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  try {
    if (typeof indexedDB.databases === 'function') {
      const existing = await indexedDB.databases();
      if (!existing.some(entry => entry.name === dbName && (entry.version ?? 0) > 0)) return;
    }
  } catch {
    // Fall through to guarded open when indexedDB.databases() is unavailable.
  }

  let db: IDBDatabase | null = null;
  try {
    db = await new Promise<IDBDatabase | null>(resolve => {
      const request = indexedDB.open(dbName);
      let aborted = false;
      request.onupgradeneeded = () => {
        // Never create an empty schema-less database that wasn't initialized by the app.
        aborted = true;
        try { request.transaction?.abort(); } catch { /* ignore */ }
      };
      request.onsuccess = () => {
        if (aborted) {
          request.result.close();
          resolve(null);
        } else {
          resolve(request.result);
        }
      };
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    });
    if (!db) return;

    const targetStores = storeNames.filter(name => db!.objectStoreNames.contains(name));
    if (!targetStores.length) return;

    await new Promise<void>(resolve => {
      const tx = db!.transaction(targetStores, 'readwrite');
      for (const storeName of targetStores) {
        const store = tx.objectStore(storeName);
        const cursorReq = store.openCursor();
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (!cursor) return;
          if (recordMatchesMarkers(cursor.key, cursor.value, markers)) {
            cursor.delete();
          }
          cursor.continue();
        };
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    // Ignore restricted IndexedDB environments.
  } finally {
    db?.close();
  }
}

export async function clearRehearsalIndexedDbStores(
  markers: readonly string[] = [REHEARSAL_IDS.eventId, REHEARSAL_IDS.teamId, REHEARSAL_IDS.userSelf],
): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  await Promise.allSettled(
    REHEARSAL_IDB_STORES.map(({ dbName, stores }) => purgeExistingIdbStores(dbName, stores, markers)),
  );
}

export function resetRehearsalFieldState(
  storage?: Storage,
  options?: { storageKey?: string; markers?: readonly string[] },
): void {
  const target = storage ?? defaultStorage();
  const storageKey = options?.storageKey ?? REHEARSAL_STATE_STORAGE_KEY;
  const markers = options?.markers ?? [REHEARSAL_IDS.eventId, REHEARSAL_IDS.teamId, REHEARSAL_IDS.userSelf];
  try {
    target.removeItem(storageKey);
    target.removeItem(storageKey + ':separator');
    // Also remove rehearsal-scoped auxiliary caches (route migration markers, notice cursors, purchase recovery, reminders).
    const toRemove: string[] = [];
    for (let i = 0; i < target.length; i++) {
      const key = target.key(i);
      if (!key) continue;
      if (markers.some(marker => key.includes(marker))) {
        toRemove.push(key);
      }
    }
    for (const key of toRemove) target.removeItem(key);
  } catch {
    // Ignore restricted storage environments.
  }
  if (typeof indexedDB !== 'undefined' && (storage === undefined || (typeof window !== 'undefined' && storage === window.localStorage))) {
    void clearRehearsalIndexedDbStores(markers);
  }
}

export function stripRehearsalResetParam(loc: { pathname: string; search: string; hash: string }): string | null {
  let changed = false;

  const searchParams = new URLSearchParams(loc.search);
  if (searchParams.has('reset')) {
    searchParams.delete('reset');
    changed = true;
  }
  const nextSearch = searchParams.size ? `?${searchParams.toString()}` : '';

  let nextHash = loc.hash;
  const hashQueryIndex = loc.hash.indexOf('?');
  if (hashQueryIndex >= 0) {
    const hashBase = loc.hash.slice(0, hashQueryIndex);
    const hashParams = new URLSearchParams(loc.hash.slice(hashQueryIndex + 1));
    if (hashParams.has('reset')) {
      hashParams.delete('reset');
      changed = true;
      nextHash = hashParams.size ? `${hashBase}?${hashParams.toString()}` : hashBase;
    }
  }

  if (!changed) return null;
  return `${loc.pathname}${nextSearch}${nextHash}`;
}

function hydratePersistedState(
  raw: string | null,
  createBaseline: () => RehearsalPersistedState,
  refreshCatalogImages = false,
  meta?: Pick<RehearsalDatasetMeta, 'userId' | 'eventDays'>,
): { state: RehearsalPersistedState; raw: string | null } {
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<RehearsalPersistedState>;
      if (parsed && parsed.schemaVersion === 1 && Array.isArray(parsed.tasks) && Array.isArray(parsed.taskStates)) {
        const baseline = createBaseline();
        const baselineCatalogByTask = refreshCatalogImages
          ? new Map(baseline.tasks.map(t => [t.taskId, t.catalogImages]))
          : null;
        const tasks = baselineCatalogByTask
          ? parsed.tasks.map(task => {
            const liveCatalog = baselineCatalogByTask.get(task.taskId);
            if (!liveCatalog) return task;
            // Private package blob URLs are session-local. Preserve removals and
            // cross-day Storage paths when refreshing the remaining originals.
            const refresh = (images: CloudDemandTask['catalogImages']) => images?.map(image =>
              image.path ? image : liveCatalog.find(current => current.alt === image.alt) ?? image);
            return { ...task, catalogImages: refresh(task.catalogImages) ?? liveCatalog,
              ...(task.boothTaskNote && { boothTaskNote: { ...task.boothTaskNote, images: refresh(task.boothTaskNote.images) ?? [] } }) };
          })
          : parsed.tasks;
        const presenceByDay = parsed.presenceByDay && typeof parsed.presenceByDay === 'object'
          ? parsed.presenceByDay
          : Array.isArray(parsed.presence)
            ? { [REHEARSAL_DAY_1]: parsed.presence }
            : baseline.presenceByDay;
        const normalizedChatRooms = Array.isArray(parsed.chatRooms)
          ? parsed.chatRooms.map((room, index) => ({
            ...room,
            scope: deriveFieldChatRoomScope(room),
            isCustom: typeof room.isCustom === 'boolean' ? room.isCustom : room.kind === 'custom',
            hallId: room.hallId ?? null,
            hallName: room.hallName ?? null,
            hallVenueName: room.hallVenueName ?? null,
            sortOrder: typeof room.sortOrder === 'number' ? room.sortOrder : index,
            archivedAt: room.archivedAt ?? null,
          }))
          : baseline.chatRooms;
        const merged: RehearsalPersistedState = {
          ...baseline,
          ...parsed,
          tasks,
          chatRooms: normalizedChatRooms,
          watermarks: { ...baseline.watermarks, ...(parsed.watermarks ?? {}) },
          receiptMeta: { ...baseline.receiptMeta, ...(parsed.receiptMeta ?? {}) },
          boothExpenses: Array.isArray(parsed.boothExpenses) ? parsed.boothExpenses : baseline.boothExpenses ?? [],
          priorityMode: parsed.priorityMode ?? baseline.priorityMode,
          priorityDisplayStyle: parsed.priorityDisplayStyle ?? baseline.priorityDisplayStyle,
          teamPriorityDisplayStyles: Array.isArray(parsed.teamPriorityDisplayStyles)
            ? parsed.teamPriorityDisplayStyles
            : baseline.teamPriorityDisplayStyles,
          presenceByDay,
          markCommands: parsed.markCommands ?? baseline.markCommands,
          quickPresets: parsed.quickPresets ?? baseline.quickPresets,
          appliedOps: parsed.appliedOps ?? {},
          storageFiles: parsed.storageFiles ?? {},
        };
        const hydrated = !refreshCatalogImages && meta
          ? refreshStaleRehearsalPresence(merged, baseline, meta)
          : merged;
        return { raw, state: hydrated };
      }
    } catch {
      // Corrupt JSON falls back cleanly to initial seed.
    }
  }
  return { state: createBaseline(), raw: null };
}

function correctionStatus(command: { cancelled: boolean; quantity: number; resultStatus?: string | null },
  requested: number, previous?: { quantity: number | null; resultStatus: string | null } | null) {
  if (command.quantity === 0) return command.cancelled ? 'cancelled' : 'unavailable';
  if (command.quantity < requested) return 'partial';
  if (command.resultStatus === 'partial' || command.resultStatus === 'purchased') return command.resultStatus;
  return previous?.quantity === command.quantity && previous.resultStatus === 'partial' ? 'partial' : 'purchased';
}

function apportionAmountMinor(totalAmountMinor: number | null, weights: readonly number[]): (number | null)[] {
  if (totalAmountMinor === null) return weights.map(w => (w === 0 ? 0 : null));
  const totalWeight = weights.reduce((acc, w) => acc + BigInt(Math.max(0, w)), 0n);
  if (totalWeight === 0n) return weights.map(() => 0);
  const totalAmt = BigInt(totalAmountMinor);
  let accWeight = 0n;
  let lastAllocated = 0n;
  return weights.map(w => {
    const safeW = BigInt(Math.max(0, w));
    if (safeW === 0n) return 0;
    accWeight += safeW;
    const nextAllocated = (totalAmt * accWeight) / totalWeight;
    const share = Number(nextAllocated - lastAllocated);
    lastAllocated = nextAllocated;
    return share;
  });
}

function presenceDayKey(day: unknown): string {
  return typeof day === 'string' && day.trim() ? day.trim() : '__undated__';
}

type RealtimeListener = {
  event: string;
  table?: string;
  callback: (payload: { eventType: string; new: Record<string, unknown>; old: Record<string, unknown> }) => void;
};

class MockRealtimeChannel {
  readonly topic: string;
  readonly listeners: RealtimeListener[] = [];
  removed = false;
  private readonly onRemove: (channel: MockRealtimeChannel) => void;

  constructor(topic: string, onRemove: (channel: MockRealtimeChannel) => void) {
    this.topic = topic;
    this.onRemove = onRemove;
  }

  on(
    _type: string,
    filter: { event?: string; table?: string } | ((payload: never) => void),
    callback?: (payload: { eventType: string; new: Record<string, unknown>; old: Record<string, unknown> }) => void,
  ): this {
    if (typeof filter === 'object' && filter && typeof callback === 'function') {
      this.listeners.push({
        event: filter.event ?? '*',
        table: filter.table,
        callback,
      });
    }
    return this;
  }

  subscribe(callback?: (status: string, err?: Error) => void): this {
    queueMicrotask(() => {
      if (!this.removed) callback?.('SUBSCRIBED');
    });
    return this;
  }

  unsubscribe(): Promise<'ok'> {
    this.removed = true;
    this.onRemove(this);
    return Promise.resolve('ok');
  }
}

function createFluentRequest<T>(executor: (signal?: AbortSignal) => Promise<QueryResult<T>> | QueryResult<T>) {
  let signal: AbortSignal | undefined;
  let singleMode: 'none' | 'maybeSingle' | 'single' = 'none';
  let sortColumns: { column: string; ascending: boolean }[] = [];
  let rangeBounds: [number, number] | undefined;
  let limitCount: number | undefined;
  const filters: { op: 'eq' | 'neq' | 'gt' | 'in'; col: string; val: unknown }[] = [];

  const run = async (): Promise<QueryResult<T>> => {
    if (signal?.aborted) {
      throw signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
    }
    const raw = await executor(signal);
    if (signal?.aborted) {
      throw signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
    }
    if (raw.error || !Array.isArray(raw.data)) {
      if (singleMode === 'maybeSingle' && Array.isArray(raw.data)) {
        return { ...raw, data: (raw.data[0] ?? null) as T };
      }
      return raw;
    }
    let rows = [...(raw.data as Record<string, unknown>[])];
    for (const f of filters) {
      rows = rows.filter(row => {
        const value = row[f.col];
        if (f.op === 'eq') return value === f.val;
        if (f.op === 'neq') {
          if (f.val === '{}' && Array.isArray(value)) return value.length > 0;
          return value !== f.val;
        }
        if (f.op === 'gt') return String(value ?? '') > String(f.val ?? '');
        if (f.op === 'in') return Array.isArray(f.val) && f.val.includes(value);
        return true;
      });
    }
    const totalCount = rows.length;
    if (sortColumns.length) {
      rows.sort((a, b) => {
        for (const { column, ascending } of sortColumns) {
          const av = String(a[column] ?? '');
          const bv = String(b[column] ?? '');
          const cmp = av < bv ? -1 : av > bv ? 1 : 0;
          if (cmp !== 0) return ascending ? cmp : -cmp;
        }
        return 0;
      });
    }
    if (rangeBounds) rows = rows.slice(rangeBounds[0], rangeBounds[1] + 1);
    if (limitCount !== undefined) rows = rows.slice(0, limitCount);
    if (singleMode === 'maybeSingle') {
      return { data: (rows[0] ?? null) as T, error: null, count: totalCount };
    }
    if (singleMode === 'single') {
      if (!rows.length) return { data: null as T, error: { code: 'PGRST116', message: 'Not found' }, count: 0 };
      return { data: rows[0] as T, error: null, count: totalCount };
    }
    return { data: rows as T, error: null, count: totalCount };
  };

  const builder = {
    setHeader(_key: string, _value: string) { return builder; },
    abortSignal(next: AbortSignal) { signal = next; return builder; },
    select(_columns?: string, _options?: unknown) { return builder; },
    eq(col: string, val: unknown) { filters.push({ op: 'eq', col, val }); return builder; },
    neq(col: string, val: unknown) { filters.push({ op: 'neq', col, val }); return builder; },
    gt(col: string, val: unknown) { filters.push({ op: 'gt', col, val }); return builder; },
    in(col: string, val: unknown[]) { filters.push({ op: 'in', col, val }); return builder; },
    order(column: string, opts?: { ascending?: boolean }) {
      sortColumns.push({ column, ascending: opts?.ascending !== false });
      return builder;
    },
    range(from: number, to: number) { rangeBounds = [from, to]; return builder; },
    limit(count: number) { limitCount = count; return builder; },
    maybeSingle() { singleMode = 'maybeSingle'; return builder; },
    single() { singleMode = 'single'; return builder; },
    overrideTypes() { return builder; },
    then<TResult1 = QueryResult<T>, TResult2 = never>(
      onfulfilled?: ((value: QueryResult<T>) => TResult1 | PromiseLike<TResult1>) | null,
      onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
    ) {
      return run().then(onfulfilled, onrejected);
    },
    catch<TResult = never>(onrejected?: ((reason: unknown) => TResult | PromiseLike<TResult>) | null) {
      return run().catch(onrejected);
    },
    finally(onfinally?: (() => void) | null) {
      return run().finally(onfinally);
    },
  };
  return builder;
}

export function createRehearsalSupabaseClient(options?: {
  storage?: Storage;
  reset?: boolean;
  privateRehearsal?: PrivateRehearsal;
}): RehearsalFieldSandbox {
  const storage = options?.storage ?? defaultStorage();
  const privateDataset = options?.privateRehearsal ? createPrivateRehearsalDataset(options.privateRehearsal) : null;
  const seed = privateDataset ? privateDataset.meta : createRehearsalDatasetMeta();
  const meta: RehearsalDatasetMeta = { ...seed, halls: seed.halls.map(hall => ({ ...hall })) };
  const storageKey = privateDataset ? privateDataset.storageKey : REHEARSAL_STATE_STORAGE_KEY;
  const resetMarkers = privateDataset
    ? [meta.eventId]
    : [REHEARSAL_IDS.eventId, REHEARSAL_IDS.teamId, REHEARSAL_IDS.userSelf];
  // Give embedded demo artwork a stable virtual Storage key. Keep the original
  // seed display URLs intact, and persist only the key on the receiving day.
  const fixtureMedia = new Map<string, string>();
  const fixturePaths = new Map<string, string>();
  function sharedImages(images: CloudDemandTask['catalogImages']) {
    return (images ?? []).map(image => {
      const path = fixturePaths.get(image.url);
      return !image.path && path ? { ...image, path, url: '' } : image;
    });
  }
  function createInitial() {
    const initial = privateDataset ? privateDataset.createInitialState() : createInitialRehearsalState(seed);
    for (const row of initial.tasks) {
      const id = row.joinedBoothIds?.[0] ?? row.eventBoothId;
      for (const [index, image] of (row.catalogImages ?? []).entries()) {
        if (!image.url?.startsWith('data:image/') && !image.url?.startsWith('blob:')) continue;
        const file = meta.userId + '-' + deterministicUuid(id + ':catalog:' + index) + '.webp';
        const path = [meta.teamId, meta.eventId, id, 'note', file].join('/');
        fixtureMedia.set('stallrun-demand-images/' + path, image.url);
        fixturePaths.set(image.url, path);
      }
    }
    return initial;
  }

  if (options?.reset) {
    resetRehearsalFieldState(storage, { storageKey, markers: resetMarkers });
  }

  function safeReadRaw(key = storageKey): string | null {
    try {
      return storage.getItem(key);
    } catch {
      return null;
    }
  }

  const refreshCatalogImages = Boolean(privateDataset);
  const initialHydrated = hydratePersistedState(safeReadRaw(), createInitial, refreshCatalogImages, meta);
  // The real catalog keeps booth metadata after the last demand is removed.
  type RetainedBooth = ReturnType<typeof taskBoothMetadata> & {
    id: string; code: string; boothIds?: [string, string]; boothCodes?: [string, string];
  };
  let state: RehearsalPersistedState & { retainedBooths?: Record<string, RetainedBooth> } = initialHydrated.state;
  let loadedStorageRaw = initialHydrated.raw;
  const separatorKey = storageKey + ':separator';
  let loadedSeparator: string | null = null;
  const blobCache = new Map<string, Blob>();
  // Fixture SVGs are embedded for offline use. Keep them in storage, but return
  // short, reusable image references just like the member RPCs return paths.
  const fixtureUrls = new Map<string, string>();
  function catalogImageRefs(images: CloudDemandTask['catalogImages']) {
    if (!images || typeof URL.createObjectURL !== 'function') return images;
    const prefix = 'data:image/svg+xml;charset=utf-8,';
    return images.map(image => {
      if (!image.url?.startsWith(prefix)) return image;
      let url = fixtureUrls.get(image.url);
      if (!url) {
        const svg = decodeURIComponent(image.url.slice(prefix.length));
        url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
        fixtureUrls.set(image.url, url);
      }
      return { ...image, url };
    });
  }
  const channels = new Set<MockRealtimeChannel>();

  const hallById = new Map(meta.halls.map(h => [h.hallId, h]));
  const hallByMapId = new Map(meta.halls.map(h => [h.mapId, h]));
  const rosterById = new Map(meta.roster.map(m => [m.userId, m]));
  const selfMember = rosterById.get(meta.userId)!;

  // Keep a separator-only write independent of the number of tasks and embedded images.
  // The next regular save folds this small override back into the main snapshot.
  function readSeparator(raw: string | null) {
    loadedSeparator = raw;
    if (!raw) return;
    try {
      const { revision, mapBoothHyphenated } = JSON.parse(raw);
      if (!Number.isSafeInteger(revision) || revision <= state.revision || typeof mapBoothHyphenated !== 'boolean') return;
      state.eventPreferences = readEventPreferences({ ...state.eventPreferences, mapBoothHyphenated });
      state.revision = revision;
      state.watermarks.fieldData = `rehearsal-field-${revision}`;
    } catch { /* Ignore a malformed local override. */ }
  }

  function syncFromStorage() {
    const currentRaw = safeReadRaw();
    const separator = safeReadRaw(separatorKey);
    if (currentRaw === loadedStorageRaw && separator === loadedSeparator) return;
    if (currentRaw !== loadedStorageRaw || !separator) {
      const hydrated = hydratePersistedState(currentRaw, createInitial, refreshCatalogImages, meta);
      state = hydrated.state;
      loadedStorageRaw = hydrated.raw;
      refreshMapViews();
    }
    readSeparator(separator);
  }

  function persist(): boolean {
    try {
      const serialized = JSON.stringify(state);
      storage.setItem(storageKey, serialized);
      loadedStorageRaw = serialized;
      if (loadedSeparator) {
        storage.removeItem(separatorKey);
        loadedSeparator = null;
      }
      return true;
    } catch {
      return false;
    }
  }

  function emitRealtime(table: string, eventType: string, row: Record<string, unknown>) {
    const active = [...channels];
    if (!active.length) return;
    queueMicrotask(() => {
      for (const ch of active) {
        if (ch.removed) continue;
        for (const listener of ch.listeners) {
          if (listener.table && listener.table !== table) continue;
          if (listener.event !== '*' && listener.event !== eventType) continue;
          try {
            listener.callback({ eventType, new: row, old: {} });
          } catch {
            // Ignore listener errors in synthetic broadcast.
          }
        }
      }
    });
  }

  function advanceFieldData() {
    state.revision += 1;
    state.watermarks.fieldData = `rehearsal-field-${state.revision}`;
  }

  function notifyFieldData(commandType: string) {
    emitRealtime('event_changes', 'INSERT', {
      event_id: meta.eventId,
      revision: String(state.revision),
      command_type: commandType,
    });
  }

  function bumpFieldData(commandType = 'field_command') {
    advanceFieldData();
    notifyFieldData(commandType);
  }

  function bumpMarks() {
    const n = Number(state.watermarks.marks.split('-').pop() ?? '1') + 1;
    state.watermarks.marks = `rehearsal-marks-${n}`;
  }

  function bumpRoutes() {
    const n = Number(state.watermarks.routes.split('-').pop() ?? '1') + 1;
    state.watermarks.routes = `rehearsal-routes-${n}`;
    emitRealtime('field_route_changes', 'INSERT', { event_id: meta.eventId });
  }

  function advanceDeferrals() {
    const n = Number(state.watermarks.deferrals.split('-').pop() ?? '1') + 1;
    state.watermarks.deferrals = `rehearsal-deferrals-${n}`;
  }

  function notifyDeferrals() {
    emitRealtime('field_booth_deferrals', 'UPDATE', { event_id: meta.eventId });
  }

  function bumpDeferrals() {
    advanceDeferrals();
    notifyDeferrals();
  }

  function appendActivity(
    command: string,
    kind: TaskActivityKind,
    subjects: TaskActivityEntry['tasks'],
    actorId = meta.userId,
  ) {
    state.activityLog.unshift({
      revision: String(state.revision),
      command,
      kind,
      occurredAt: new Date().toISOString(),
      actorName: rosterById.get(actorId)?.displayName ?? selfMember.displayName,
      tasks: subjects,
      taskCount: subjects.length,
    });
    if (state.activityLog.length > 200) state.activityLog.length = 200;
  }

  function stateMap(): Map<string, FieldTaskState> {
    return new Map(state.taskStates.map(s => [s.taskId, s]));
  }

  function taskMap(): Map<string, CloudDemandTask> {
    return new Map(state.tasks.map(t => [t.taskId, t]));
  }

  function syncTaskSummaryFields(task: CloudDemandTask, taskState: FieldTaskState | undefined): CloudDemandTask {
    const boothPhoto = task.boothPhoto ? catalogImageRefs([task.boothPhoto])?.[0] ?? task.boothPhoto : task.boothPhoto;
    if (!taskState) {
      return clone({
        ...task,
        catalogImages: catalogImageRefs(task.catalogImages),
        productImages: catalogImageRefs(task.productImages),
        boothPhoto,
      });
    }
    return clone({
      ...task,
      catalogImages: catalogImageRefs(task.catalogImages),
      productImages: catalogImageRefs(task.productImages),
      boothPhoto,
      taskVersion: taskState.version,
      executionStatus: taskState.executionStatus,
      resultStatus: taskState.resultStatus,
    });
  }

  function buildFieldSnapshot(): FieldOperationsSnapshot {
    let remainingCount = 0;
    let pendingPriceCount = 0;
    let knownTotal = 0;
    let allPriced = true;
    const seenReceipts = new Set<string>();

    for (const taskState of state.taskStates) {
      if (taskState.executionStatus !== 'done') remainingCount++;
      if (taskState.boothPurchase) {
        if (!seenReceipts.has(taskState.boothPurchase.id)) {
          seenReceipts.add(taskState.boothPurchase.id);
          if (taskState.boothPurchase.amountMinor !== null) {
            knownTotal += taskState.boothPurchase.amountMinor;
          } else if (taskState.boothPurchase.outcome !== 'unavailable' || taskState.boothPurchase.boothExpenseMinor !== undefined) {
            pendingPriceCount++;
            allPriced = false;
          }
        }
      } else if (taskState.purchase) {
        if (taskState.purchase.amountMinor !== null) {
          knownTotal += taskState.purchase.amountMinor;
        } else if (taskState.purchase.quantity > 0) {
          pendingPriceCount++;
          allPriced = false;
        }
      }
    }

    const boothExpenses = (state.boothExpenses ?? []).map(exp => {
      if (!seenReceipts.has(exp.receiptId)) {
        seenReceipts.add(exp.receiptId);
        if (exp.amountMinor !== null) knownTotal += exp.amountMinor;
        else {
          pendingPriceCount++;
          allPriced = false;
        }
      }
      return { receiptId: exp.receiptId, eventDay: exp.eventDay, amountMinor: exp.amountMinor };
    });

    return {
      priorityMode: state.priorityMode ?? 'five_tier',
      priorityDisplayStyle: resolveRehearsalPriorityDisplayStyle(state),
      ...readEventPreferences(state.eventPreferences ?? {}),
      tasks: clone(state.taskStates),
      boothExpenses,
      unallocatedItems: clone(state.unallocatedItems),
      revision: String(state.revision),
      startsAt: state.startsAt,
      canWrite: true,
      canFinalize: true,
      canManageEvent: true,
      finalized: state.finalized,
      frozenDays: clone(state.frozenDays),
      settlementId: state.settlementId,
      remainingCount,
      pendingPriceCount,
      knownTotalMinor: knownTotal,
      totalMinor: allPriced ? knownTotal : null,
    };
  }

  function buildChatBoothCatalog(): FieldChatBoothCatalogEntry[] {
    const entries: FieldChatBoothCatalogEntry[] = [];
    for (const hall of meta.halls) {
      const hallTasks = state.tasks.filter(t => t.eventMapId === hall.mapId);
      const joined = fieldJoinedBooths(hall.map, hallTasks);
      const joinedHalfIds = new Set<string>();
      for (const jb of joined.values()) {
        joinedHalfIds.add(jb.halves[0].id);
        joinedHalfIds.add(jb.halves[1].id);
        const sample = hallTasks.find(t => t.eventBoothId === jb.id);
        entries.push({
          code: jb.code,
          mapId: hall.mapId,
          boothId: jb.id,
          eventDay: hall.eventDay,
          hallName: hall.hallName,
          ...(sample?.boothName ? { name: sample.boothName } : {}),
          aliases: [jb.halves[0].code, jb.halves[1].code],
        });
      }
      for (const unit of hall.map.units) {
        if (joinedHalfIds.has(unit.id)) continue;
        const sample = hallTasks.find(t => t.eventBoothId === unit.id);
        entries.push({
          code: unit.code,
          mapId: hall.mapId,
          boothId: unit.id,
          eventDay: hall.eventDay,
          hallName: hall.hallName,
          ...(sample?.boothName ? { name: sample.boothName } : {}),
        });
      }
    }
    return entries;
  }

  function buildReconciliationReport(eventDay: string | null): ReconciliationReport {
    const states = stateMap();
    const lines: ReconciliationLine[] = [];
    const targetTasks = eventDay
      ? state.tasks.filter(t => (t.eventDay ?? null) === eventDay)
      : state.tasks;

    for (const task of targetTasks) {
      const ts = states.get(task.taskId);
      const rec = state.reconciliation[task.taskId];
      const refPrice = suggestedPurchasePrice(task) ?? null;
      const planned = refPrice !== null ? BigInt(refPrice) * BigInt(task.quantityRequested) : null;
      const bp = ts?.boothPurchase;
      const purchase = ts?.purchase;

      let actual: bigint | null = null;
      if (purchase && purchase.amountMinor !== null) {
        actual = BigInt(purchase.amountMinor);
      } else if (purchase && purchase.quantity === 0) {
        actual = 0n;
      }

      const correction = planned !== null && actual !== null ? actual - planned : null;
      const receiptOrigin = bp ? state.receiptMeta[bp.id] : undefined;
      const buyerId = purchase?.recordedBy ?? receiptOrigin?.buyerId ?? (bp ? meta.userId : null);
      const buyerName = buyerId ? (rosterById.get(buyerId)?.displayName ?? '小林') : null;

      let boothPricing: ReconciliationLine['boothPricing'];
      if (bp) {
        const prod = bp.products.find(p => p.key === bp.memberProductKey) ?? bp.products[0];
        const pendingPeers = state.taskStates.filter(
          other => other.boothPurchase?.id === bp.id && other.boothPurchase.memberProductKey === prod?.key,
        );
        boothPricing = {
          receiptId: bp.id,
          productKey: prod?.key ?? bp.memberProductKey ?? JSON.stringify([task.itemName, refPrice, task.unitLabel]),
          pendingRequestCount: Math.max(1, pendingPeers.length),
          amountSource: bp.amountSource ?? 'products',
          referenceUnitPriceMinor: prod?.referenceUnitPriceMinor ?? refPrice,
          actualUnitPriceMinor: prod?.actualUnitPriceMinor !== undefined ? prod.actualUnitPriceMinor : purchase ? purchase.unitPriceMinor : refPrice,
          productQuantity: prod?.quantity ?? purchase?.quantity ?? 0,
          productRequestedQuantity: prod?.requestedQuantity ?? task.quantityRequested,
          productAmountMinor: prod?.amountMinor === undefined ? bp.amountMinor : prod.amountMinor,
          receiptAmountMinor: bp.amountMinor,
          pendingAllocation: Boolean(bp.memberPendingAllocation ?? bp.pendingAllocation),
        };
      }

      lines.push({
        ...(boothPricing ? { boothPricing } : {}),
        requestId: task.requestId,
        taskId: task.taskId,
        boothId: task.eventBoothId,
        boothCode: task.boothCode,
        boothName: task.boothName ?? null,
        boothInfoUrl: task.boothInfoUrl ?? null,
        eventDay: task.eventDay ?? null,
        dayNumber: task.day ?? 1,
        venueName: task.venueName,
        hallName: task.hallName,
        itemName: task.itemName,
        unitLabel: task.unitLabel,
        quantityRequested: task.quantityRequested,
        referencePriceMinor: refPrice,
        plannedMinor: planned !== null ? planned.toString() : null,
        correctionMinor: correction !== null ? correction.toString() : null,
        actualMinor: actual !== null ? actual.toString() : null,
        quantity: purchase ? purchase.quantity : null,
        unitPriceMinor: purchase ? purchase.unitPriceMinor : null,
        resultStatus: ts && ts.resultStatus !== 'not_recorded' ? ts.resultStatus : null,
        note: purchase?.note ?? bp?.note ?? null,
        customerName: task.customerName,
        customerRef: task.customerRef,
        customerSource: task.sourceSystem ?? 'rehearsal',
        purchaseId: purchase?.id ?? null,
        buyerId,
        buyerName,
        boughtAt: purchase?.recordedAt ?? receiptOrigin?.boughtAt ?? null,
        recorderId: rec?.recorderId ?? null,
        recorderName: rec?.recorderName ?? null,
        reconciledAt: rec?.reconciledAt ?? null,
        reviewRevision: rec?.reviewRevision ?? null,
        proposal: rec?.proposal ?? null,
      });
    }

    const targetUnallocated = eventDay
      ? state.unallocatedItems.filter(u => (u.eventDay ?? null) === eventDay)
      : state.unallocatedItems;
    for (const item of targetUnallocated) {
      const origin = state.receiptMeta[item.receiptId];
      const buyerId = origin?.buyerId ?? meta.userId;
      const buyerName = rosterById.get(buyerId)?.displayName ?? '小林';
      const actualMinor = item.amountMinor !== null ? String(item.amountMinor) : null;
      lines.push({
        unallocatedItemId: item.id,
        requestId: item.id,
        taskId: null,
        boothId: null,
        boothCode: item.boothCode,
        boothName: item.boothName ?? null,
        boothInfoUrl: null,
        eventDay: item.eventDay ?? null,
        dayNumber: item.eventDay ? Math.max(1, meta.eventDays.indexOf(item.eventDay) + 1) : 1,
        venueName: meta.venueName,
        hallName: item.hallName,
        itemName: item.itemName,
        unitLabel: item.unitLabel,
        quantityRequested: 0,
        referencePriceMinor: item.unitPriceMinor,
        plannedMinor: '0',
        correctionMinor: actualMinor,
        actualMinor,
        quantity: item.quantity,
        unitPriceMinor: item.unitPriceMinor,
        resultStatus: item.quantity > 0 ? 'purchased' : 'unavailable',
        note: null,
        customerName: null,
        customerRef: null,
        customerSource: null,
        purchaseId: null,
        buyerId,
        buyerName,
        boughtAt: origin?.boughtAt ?? null,
        recorderId: null,
        recorderName: null,
        reconciledAt: null,
        reviewRevision: null,
        proposal: null,
      });
    }

    const targetExpenses = eventDay
      ? (state.boothExpenses ?? []).filter(e => (e.eventDay ?? null) === eventDay)
      : (state.boothExpenses ?? []);
    for (const expense of targetExpenses) {
      const rec = state.reconciliation[expense.receiptId];
      const buyerName = rosterById.get(expense.buyerId)?.displayName ?? '小林';
      const effectiveAmount = rec?.recorderId && !rec.proposal && expense.amountMinor !== null
        ? expense.amountMinor
        : expense.amountMinor;
      const actualMinor = effectiveAmount !== null ? String(effectiveAmount) : null;
      lines.push({
        boothExpenseId: expense.receiptId,
        originalReceiptAmountMinor: expense.amountMinor,
        requestId: expense.receiptId,
        taskId: expense.receiptId,
        boothId: expense.boothId,
        boothCode: expense.boothCode,
        boothName: expense.boothName ?? null,
        boothInfoUrl: null,
        eventDay: expense.eventDay ?? null,
        dayNumber: expense.eventDay ? Math.max(1, meta.eventDays.indexOf(expense.eventDay) + 1) : 1,
        venueName: expense.venueName,
        hallName: expense.hallName,
        itemName: '摊位费用',
        unitLabel: '笔',
        quantityRequested: 0,
        referencePriceMinor: 0,
        plannedMinor: '0',
        correctionMinor: actualMinor,
        actualMinor,
        quantity: 1,
        unitPriceMinor: effectiveAmount,
        resultStatus: 'purchased',
        note: expense.note || null,
        customerName: null,
        customerRef: null,
        customerSource: null,
        purchaseId: expense.receiptId,
        buyerId: expense.buyerId,
        buyerName,
        boughtAt: expense.boughtAt,
        recorderId: rec?.recorderId ?? null,
        recorderName: rec?.recorderName ?? null,
        reconciledAt: rec?.reconciledAt ?? null,
        reviewRevision: rec?.reviewRevision ?? null,
        proposal: rec?.proposal ?? null,
      });
    }

    return {
      eventName: meta.eventName,
      revision: String(state.revision),
      lines,
    };
  }

  function buildFormalReport(day: string | null, versionId: string | null): FormalReport {
    const days: FormalDay[] = meta.eventDays.map((d, idx) => {
      const report = buildReconciliationReport(d);
      let unrecorded = 0;
      let unpriced = 0;
      let unconfirmed = 0;
      for (const line of report.lines) {
        if (line.unallocatedItemId) {
          if (line.actualMinor === null) unpriced++;
          continue;
        }
        if (!line.resultStatus) unrecorded++;
        else if (line.boothPricing?.pendingAllocation) unconfirmed++;
        else if (line.actualMinor === null) unpriced++;
        else if (!line.recorderId || line.proposal) unconfirmed++;
      }
      const latest = state.formalVersions.filter(v => v.day === d).sort((a, b) => b.version - a.version)[0] ?? null;
      const latestSummary: FormalVersionSummary | null = latest ? {
        id: latest.id,
        version: latest.version,
        day: latest.day,
        kind: latest.kind,
        createdAt: latest.createdAt,
        createdByName: latest.createdByName,
        reason: latest.reason,
        previousId: latest.previousId,
        plannedMinor: latest.plannedMinor,
        actualMinor: latest.actualMinor,
        correctionMinor: latest.correctionMinor,
      } : null;
      return {
        day: d,
        dayNumber: idx + 1,
        latestVersion: latestSummary,
        blockers: { unrecorded, unpriced, unconfirmed },
      };
    });

    const filteredVersions = day
      ? state.formalVersions.filter(v => v.day === day)
      : state.formalVersions;
    const versions: FormalVersionSummary[] = filteredVersions.map(v => ({
      id: v.id,
      version: v.version,
      day: v.day,
      kind: v.kind,
      createdAt: v.createdAt,
      createdByName: v.createdByName,
      reason: v.reason,
      previousId: v.previousId,
      plannedMinor: v.plannedMinor,
      actualMinor: v.actualMinor,
      correctionMinor: v.correctionMinor,
    }));
    const selectedVersion = versionId
      ? state.formalVersions.find(v => v.id === versionId) ?? null
      : filteredVersions.at(-1) ?? null;

    return {
      eventName: meta.eventName,
      revision: String(state.revision),
      canManage: true,
      legacyFinalized: state.finalized,
      days,
      version: selectedVersion ? clone(selectedVersion) : null,
      versions,
      proposals: clone(state.formalProposals),
    };
  }

  type Hall = RehearsalDatasetMeta['halls'][number];
  type Unit = Hall['map']['units'][number];
  const units = new Map<string, { hall: Hall; unit: Unit }>();
  const ordered = new Map<string, Unit[]>();
  for (const hall of meta.halls) {
    for (const unit of hall.map.units) units.set(unit.id, { hall, unit });
  }
  const seedHyphenated = seed.halls.length > 0 && seed.halls.every(h => h.numbering.format === 'hyphenated');
  let currentInitialLocation: EventMapLocation = { ...meta.initialLocation };
  let lastOrderSignature = '';
  function hallLocationOrderKey(hall: Hall) {
    const venueOrder = state.venueOrder ?? [];
    const venueIdx = venueOrder.indexOf(hall.venueId);
    const hallOrder = state.hallOrderByVenue?.[hall.venueId] ?? [];
    const hallIdx = hallOrder.indexOf(hall.hallId);
    return {
      venueSortOrder: venueIdx >= 0 ? venueIdx : null,
      hallSortOrder: hallIdx >= 0 ? hallIdx : null,
    };
  }
  function refreshMapViews() {
    const enabled = state.eventPreferences?.mapBoothHyphenated ?? seedHyphenated;
    state.eventPreferences = readEventPreferences({ ...state.eventPreferences, mapBoothHyphenated: enabled });
    const orderSignature = JSON.stringify([state.venueOrder ?? null, state.hallOrderByVenue ?? null, state.locationOrderRevision ?? 0]);
    const orderChanged = orderSignature !== lastOrderSignature;
    if (orderChanged) {
      lastOrderSignature = orderSignature;
      for (const hall of meta.halls) {
        const { venueSortOrder, hallSortOrder } = hallLocationOrderKey(hall);
        hall.row = {
          ...hall.row,
          venue_sort_order: venueSortOrder,
          hall_sort_order: hallSortOrder,
          hall: hall.row.hall ? {
            ...hall.row.hall,
            sort_order: hallSortOrder,
            venue: hall.row.hall.venue ? {
              ...hall.row.hall.venue,
              sort_order: venueSortOrder,
            } : null,
          } : null,
        };
      }
      meta.maps = orderFieldEventMaps(meta.halls.map(h => h.row));
      const firstMapId = defaultEventMap(meta.maps, meta.eventDays[0])?.id ?? meta.maps[0]?.id ?? meta.initialLocation.mapId;
      if (firstMapId !== currentInitialLocation.mapId) {
        currentInitialLocation = { ...meta.initialLocation, mapId: firstMapId };
        meta.initialLocation = currentInitialLocation;
      }
    }
  }
  refreshMapViews();
  readSeparator(safeReadRaw(separatorKey));

  function publishedUnits(hall: Hall) {
    let sorted = ordered.get(hall.mapId);
    if (!sorted) {
      const compare = (a: string, b: string) => a === b ? 0 : a < b ? -1 : 1;
      sorted = [...hall.map.units].sort((a, b) => compare(a.prefix, b.prefix) || a.number - b.number
        || compare(a.suffix, b.suffix) || compare(a.id, b.id));
      ordered.set(hall.mapId, sorted);
    }
    return sorted;
  }

  function physical({ id, code, prefix, number, suffix, cellId }: Unit) {
    return { id, code, prefix, number, suffix, cellId };
  }

  function retainBoothMetadata(ids: Set<string>) {
    for (const row of state.tasks) {
      if (!ids.has(row.taskId) || row.boothIsMapped === false) continue;
      const retained = state.retainedBooths ??= {};
      retained[row.eventBoothId] = {
        id: row.eventBoothId, code: row.boothCode, boothIds: row.joinedBoothIds, boothCodes: row.joinedBoothCodes,
        ...taskBoothMetadata([row]), existingProducts: [],
      };
    }
  }

  function boothRows(target?: string) {
    const groups = new Map<string, CloudDemandTask[]>();
    const joinedByHalf = new Map<string, CloudDemandTask>();
    const retainedPairs = new Map<string, TaskEntryJoinedBooth>();
    for (const booth of Object.values(state.retainedBooths ?? {})) {
      const { boothIds, boothCodes } = booth;
      if (boothIds && boothCodes) {
        for (const id of boothIds) retainedPairs.set(id, { ...booth, boothIds, boothCodes, hasTasks: false });
      }
    }
    for (const row of state.tasks) {
      if (row.boothIsMapped === false) continue;
      if (target && row.eventBoothId !== target && !row.joinedBoothIds?.includes(target)) continue;
      const rows = groups.get(row.eventBoothId);
      if (rows) rows.push(row);
      else groups.set(row.eventBoothId, [row]);
      if (row.joinedBoothIds) for (const id of row.joinedBoothIds) joinedByHalf.set(id, row);
    }
    function metadata(id: string, forResponse = true) {
      const rows = groups.get(id) ?? [];
      const pair = joinedByHalf.get(id);
      const ids = pair?.joinedBoothIds;
      const left = ids && units.get(ids[0]), right = ids && units.get(ids[1]);
      const joinedBooth: TaskEntryJoinedBooth | undefined = pair && ids && left && right ? {
        id: pair.eventBoothId, code: pair.boothCode, boothIds: ids, boothCodes: [left.unit.code, right.unit.code],
        hasTasks: true, ...taskBoothMetadata(groups.get(pair.eventBoothId)!),
      } : retainedPairs.get(id);
      const retained = state.retainedBooths?.[id];
      const info = rows.length || !retained ? taskBoothMetadata(rows) : {
        boothName: retained.boothName, boothInfoUrl: retained.boothInfoUrl, boothURL: retained.boothURL,
        catalogImages: retained.catalogImages, existingProducts: [], ...(retained.note && { note: retained.note }),
      };
      if (forResponse) {
        info.catalogImages = catalogImageRefs(info.catalogImages) ?? [];
        if (joinedBooth) joinedBooth.catalogImages = catalogImageRefs(joinedBooth.catalogImages);
      }
      return { id, hasIndependentTasks: !!rows.length, ...info, ...(joinedBooth && { joinedBooth }) };
    }
    return { groups, joinedByHalf, retainedPairs, metadata };
  }

  function siblingUnits(id: string) {
    const source = units.get(id);
    if (!source) return [];
    return meta.halls.flatMap(hall => {
      if (hall.hallId !== source.hall.hallId || hall.eventDay === source.hall.eventDay) return [];
      const unit = hall.map.units.find(u => u.code === source.unit.code);
      return unit ? [{ hall, unit }] : [];
    });
  }

  function crossDayCandidates(id: string, joined: boolean) {
    return siblingUnits(id).flatMap(({ hall, unit }) => {
      const info = boothRows(unit.id).metadata(unit.id, false);
      const pair = joined ? info.joinedBooth : undefined;
      if (joined && pair?.boothIds[0] !== unit.id) return [];
      const source = pair ?? info;
      if (!(source.boothName || source.boothInfoUrl || source.note?.text || source.catalogImages?.length
        || source.existingProducts?.length)) return [];
      return [{ day: hall.eventDay, mapId: hall.mapId, boothId: source.id, code: pair?.code ?? unit.code,
        boothCodes: pair?.boothCodes, boothName: source.boothName, boothInfoUrl: source.boothInfoUrl, boothURL: source.boothURL,
        note: source.note, catalogImages: sharedImages(source.catalogImages), existingProducts: source.existingProducts }];
    });
  }

  function syncBoothDays(source: CloudDemandTask, days?: string[]) {
    if (!days) return {};
    const syncedDays: string[] = [], skippedSyncDays: string[] = [];
    const siblings = siblingUnits(source.joinedBoothIds?.[0] ?? source.eventBoothId);
    for (const day of days) {
      const match = siblings.find(s => s.hall.eventDay === day);
      if (!match || state.finalized || state.frozenDays.includes(day)) { skippedSyncDays.push(day); continue; }
      const { hall, unit } = match;
      const info = boothRows(unit.id).metadata(unit.id, false);
      const pair = source.joinedBoothIds;
      let id = unit.id, code = unit.code;
      let boothIds: [string, string] | undefined, boothCodes: [string, string] | undefined;
      if (pair) {
        const partner = hall.map.units.find(u => u.cellId === unit.cellId && u.code === units.get(pair[1])?.unit.code);
        if (!partner || info.hasIndependentTasks || boothRows(partner.id).metadata(partner.id).hasIndependentTasks
          || (info.joinedBooth && info.joinedBooth.boothIds[1] !== partner.id)) {
          skippedSyncDays.push(day); continue;
        }
        id = info.joinedBooth?.id ?? generateUuid();
        code = formatJoinedBoothCode(unit, partner);
        boothIds = [unit.id, partner.id];
        boothCodes = [unit.code, partner.code];
      } else if (info.joinedBooth?.hasTasks) { skippedSyncDays.push(day); continue; }
      const previous = pair ? info.joinedBooth : info;
      const images = sharedImages(source.catalogImages);
      const note = { text: source.boothTaskNote?.text ?? '', images: images.filter(image => image.path),
        version: nextRevisionString(previous?.note?.version ?? '0') };
      const shared = { boothName: source.boothName ?? null, boothInfoUrl: source.boothInfoUrl ?? null,
        boothURL: source.boothInfoUrl ?? null, catalogImages: images };
      (state.retainedBooths ??= {})[id] = { id, code, boothIds, boothCodes, ...shared, existingProducts: [], note };
      for (const row of state.tasks) {
        if (row.eventBoothId === id) Object.assign(row, shared, { boothTaskNote: note });
      }
      syncedDays.push(day);
    }
    return { syncedDays, skippedSyncDays };
  }

  function buildSparseCatalog(): SparseTaskEntryCatalog {
    const { groups, joinedByHalf, retainedPairs, metadata } = boothRows();
    const orderedHalls = meta.maps.map(row => hallByMapId.get(row.id)!).filter(Boolean);
    const halls: SparseTaskEntryCatalog['halls'] = orderedHalls.map(hall => ({
      id: hall.hallId, day: hall.eventDay, name: hall.hallName, venueId: hall.venueId, venueName: hall.venueName,
      mapId: hall.mapId, templateVersionId: hall.templateVersionId, boothCount: hall.map.units.length,
      numbering: hall.numbering, activeBooths: [],
      canAdd: !state.finalized && !state.frozenDays.includes(hall.eventDay) && hall.map.units.length > 0,
    }));
    const byMap = new Map(halls.map(h => [h.mapId, h]));
    for (const id of [...new Set([...groups.keys(), ...joinedByHalf.keys(), ...retainedPairs.keys(), ...Object.keys(state.retainedBooths ?? {})])].sort()) {
      const unit = units.get(id);
      if (unit) byMap.get(unit.hall.mapId)!.activeBooths.push(metadata(id));
    }
    const teamCustomers = (state.customerPresets?.presets ?? [])
      .slice()
      .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .map(item => item.displayName);
    const eventCustomers = state.tasks.map(t => t.customerName.trim()).filter(Boolean);
    return clone({ days: [...meta.eventDays], halls, canAdd: halls.some(h => h.canAdd),
      customers: [...new Set([...teamCustomers, ...eventCustomers])].sort(),
      teamCustomers });
  }

  function buildTaskEntryCatalog(): TaskEntryCatalog {
    const sparse = buildSparseCatalog();
    const halls = sparse.halls.map(({ activeBooths, numbering, ...hall }) => {
      const active = new Map(activeBooths.map(b => [b.id, b]));
      const booths = publishedUnits(hallByMapId.get(hall.mapId!)!).map(unit => ({
        ...physical(unit), hasIndependentTasks: false, ...taskBoothMetadata([]), ...active.get(unit.id),
      }));
      return { ...hall, numbering: numbering ?? undefined, booths };
    });
    return { ...sparse, halls };
  }

  function buildDeferralSnapshot(): FieldDeferralSnapshot {
    const { deferralMode, deferralLists, deferralDefaults, mapBoothHyphenated } = readEventPreferences(state.eventPreferences ?? {});
    return {
      deferralMode, deferralLists, deferralDefaults, mapBoothHyphenated,
      teamId: meta.teamId,
      eventId: meta.eventId,
      userId: meta.userId,
      startsAt: state.startsAt,
      endsAt: state.endsAt,
      scheduleRevision: String(state.scheduleRevision),
      canManage: true,
      canWrite: true,
      serverNow: new Date().toISOString(),
      rows: clone(state.deferrals.map(row => ({ ...row, deferralKind: row.deferralKind ?? 'general' }))),
      outcomes: clone(state.deferralOutcomes.map(row => ({ ...row, deferralKind: row.deferralKind ?? 'general' }))),
    };
  }

  function resolveMarkTarget(mapId: string, boothId: string | null): FieldMarkTarget | null {
    const hall = hallByMapId.get(mapId);
    if (!hall) return null;
    if (boothId === null) {
      return {
        mapId: hall.mapId,
        hallId: hall.hallId,
        hallName: hall.hallName,
        boothId: null,
        boothNumber: null,
      };
    }
    const unit = hall.map.units.find(u => u.id === boothId);
    if (unit) {
      return {
        mapId: hall.mapId,
        hallId: hall.hallId,
        hallName: hall.hallName,
        boothId: unit.id,
        boothNumber: unit.code,
      };
    }
    const task = state.tasks.find(t => t.eventMapId === mapId && t.eventBoothId === boothId);
    if (task) {
      return {
        mapId: hall.mapId,
        hallId: hall.hallId,
        hallName: hall.hallName,
        boothId: task.eventBoothId,
        boothNumber: task.boothCode,
      };
    }
    return null;
  }

  function unrecordedRows(ids: string[]) {
    const roster = new Set(ids);
    const states = new Map(state.taskStates.map(ts => [ts.taskId, ts]));
    return state.tasks.filter(task => {
      const ts = states.get(task.taskId);
      return roster.has(task.taskId) && ts && !ts.purchase && !ts.boothPurchase && ts.resultStatus === 'not_recorded';
    });
  }

  function orderedHallsList(): Hall[] {
    const seen = new Set<string>();
    const list: Hall[] = [];
    for (const row of meta.maps) {
      const h = hallByMapId.get(row.id);
      if (!h || seen.has(h.mapId)) continue;
      seen.add(h.mapId);
      list.push(h);
    }
    for (const h of meta.halls) {
      if (!seen.has(h.mapId)) {
        seen.add(h.mapId);
        list.push(h);
      }
    }
    return list;
  }

  function orderedUniqueVenueOptions(): { id: string; name: string }[] {
    const map = new Map<string, { id: string; name: string }>();
    for (const h of orderedHallsList()) {
      if (!map.has(h.venueId)) map.set(h.venueId, { id: h.venueId, name: h.venueName });
    }
    return [...map.values()];
  }

  function orderedEventHallOptions(): FieldChatEventHallOption[] {
    const hallOptionMap = new Map<string, FieldChatEventHallOption>();
    for (const h of orderedHallsList()) {
      const existing = hallOptionMap.get(h.hallId);
      if (existing) {
        if (!existing.eventDays.includes(h.eventDay)) existing.eventDays.push(h.eventDay);
      } else {
        hallOptionMap.set(h.hallId, {
          id: h.hallId,
          name: h.hallName,
          venueId: h.venueId,
          venueName: h.venueName,
          eventDays: [h.eventDay],
        });
      }
    }
    for (const option of hallOptionMap.values()) option.eventDays.sort();
    return [...hallOptionMap.values()];
  }

  function handleRpc(name: string, rawArgs?: Record<string, unknown>): QueryResult {
    syncFromStorage();
    const args = rawArgs ?? {};
    const priorityResult = handleRehearsalPriorityRpc(name, args, {
      meta,
      state,
      clone,
      generateUuid,
      bumpFieldData,
      persist,
    });
    if (priorityResult) return priorityResult;
    const boothOp = args.p_operation_id ? 'booth:' + args.p_operation_id : '';
    if (['task_entry_add', 'task_booth_edit', 'task_booth_edit_with_order_images'].includes(name)) {
      const command = args.p_command as { boothId?: string; syncBoothToEventDays?: string[] } | undefined;
      const days = command?.syncBoothToEventDays;
      if (boothOp && Object.hasOwn(state.appliedOps, boothOp)) {
        const receipt = state.appliedOps[boothOp] as { signature: string; data: unknown };
        return receipt.signature === JSON.stringify([name, command]) ? { data: clone(receipt.data), error: null }
          : { data: null, error: { code: '23505', message: 'Operation already used.' } };
      }
      if (days !== undefined) {
        const id = command?.boothId;
        const sourceDay = units.get(id ?? '')?.hall.eventDay ?? state.tasks.find(t => t.eventBoothId === id)?.eventDay;
        if (!Array.isArray(days) || new Set(days).size !== days.length || days.some(d => !meta.eventDays.includes(d) || d === sourceDay)) {
          return { data: null, error: { code: '22023', message: 'Invalid sync dates.' } };
        }
      }
    }
    function finishBoothWrite(data: unknown) {
      if (boothOp) state.appliedOps[boothOp] = { signature: JSON.stringify([name, args.p_command]), data };
      persist();
      return { data: clone(data), error: null };
    }

    switch (name) {
      case 'list_field_tasks':
      case 'list_demand_tasks': {
        const after = typeof args.p_after === 'string' ? args.p_after : null;
        const states = stateMap();
        const sorted = [...state.tasks]
          .sort((a, b) => (a.taskId < b.taskId ? -1 : a.taskId > b.taskId ? 1 : 0))
          .filter(t => !after || t.taskId > after)
          .slice(0, 100)
          .map(t => syncTaskSummaryFields(t, states.get(t.taskId)));
        return { data: sorted, error: null };
      }

      case 'update_event_preferences': {
        const patch = args.p_preferences;
        if (args.p_team_id !== meta.teamId || args.p_event_id !== meta.eventId) {
          return { data: null, error: { code: '42501', message: 'Unknown rehearsal event.' } };
        }
        if (!isEventPreferencesPatch(patch)) {
          return { data: null, error: { code: '22023', message: 'Invalid preference.' } };
        }
        const current = readEventPreferences(state.eventPreferences ?? {});
        if (patch.expectedDeferralListIds !== undefined) {
          const currentIds = current.deferralLists.map(list => list.id);
          if (currentIds.length !== patch.expectedDeferralListIds.length
            || currentIds.some((id, index) => id !== patch.expectedDeferralListIds![index])) {
            return { data: null, error: { code: 'PT409', message: 'Deferral list membership changed.' } };
          }
        }
        let { deferralMode, deferralLists } = current;
        if (patch.deferralLists) {
          deferralLists = patch.deferralLists;
          deferralMode = deriveDeferralModeFromLists(deferralLists);
        } else if (patch.deferralMode !== undefined || patch.dualDeferralEnabled !== undefined) {
          deferralMode = patch.deferralMode ?? (!patch.dualDeferralEnabled ? 'single'
            : current.deferralMode === 'multi' ? 'multi' : 'dual');
          deferralLists = resolveActiveDeferralLists({ deferralMode, deferralLists });
          if (deferralMode === 'multi' && deferralLists.length < 2) {
            deferralLists.push({ ...DEFAULT_SIGNING_DEFERRAL_LIST });
          }
        }
        const next = readEventPreferences({ ...current, ...patch, deferralMode, deferralLists });
        if (patch.mapBoothHyphenated !== undefined && Object.keys(patch).length === 1) {
          const raw = JSON.stringify({ revision: state.revision + 1, mapBoothHyphenated: next.mapBoothHyphenated });
          try {
            storage.setItem(separatorKey, raw);
            loadedSeparator = raw;
          } catch {
            return { data: null, error: { code: 'STORAGE', message: 'Cannot save rehearsal separator.' } };
          }
          state.eventPreferences = next;
          bumpFieldData('update_event_preferences');
          return { data: clone(next), error: null };
        }
        const previous = state;
        const listsChanged = JSON.stringify(current.deferralLists) !== JSON.stringify(next.deferralLists);
        const cancelled = patch.deferralLists || listsChanged
          ? cancelRemovedDeferrals(state, new Set(next.deferralLists.map(list => list.id))) : null;
        state = { ...state, ...cancelled, eventPreferences: next, watermarks: { ...state.watermarks } };
        const deferralsChanged = cancelled !== null || listsChanged || current.deferralMode !== next.deferralMode
          || JSON.stringify(current.deferralDefaults) !== JSON.stringify(next.deferralDefaults);
        if (deferralsChanged) advanceDeferrals();
        advanceFieldData();
        if (!persist()) {
          state = previous;
          return { data: null, error: { code: 'STORAGE', message: 'Cannot save rehearsal preferences.' } };
        }
        if (deferralsChanged) notifyDeferrals();
        notifyFieldData('update_event_preferences');
        return { data: clone(next), error: null };
      }

      case 'field_snapshot': {
        return { data: buildFieldSnapshot(), error: null };
      }

      case 'get_field_sync_watermarks': {
        const payload: FieldSyncWatermarks = {
          event_revision: state.revision,
          schedule_revision: state.scheduleRevision,
          field_data_watermark: state.watermarks.fieldData,
          marks_watermark: state.watermarks.marks,
          routes_watermark: state.watermarks.routes,
          deferrals_watermark: state.watermarks.deferrals,
        };
        return { data: payload, error: null };
      }

      case 'field_command': {
        const opId = String(args.p_operation_id ?? '');
        const opKey = `field_command:${opId}`;
        if (opId && Object.hasOwn(state.appliedOps, opKey)) {
          return { data: clone(state.appliedOps[opKey]), error: null };
        }
        const command = args.p_command as FieldOperation | undefined;
        if (!command || typeof command !== 'object') {
          return { data: null, error: { code: '22023', message: 'Missing command.' } };
        }
        const now = new Date().toISOString();

        if (command.type === 'record') {
          const ts = state.taskStates.find(s => s.taskId === command.taskId);
          const task = state.tasks.find(t => t.taskId === command.taskId);
          if (!ts || !task) return { data: null, error: { code: '22023', message: 'Task not found.' } };
          const purchaseId = generateUuid();
          const amountMinor = command.quantity === 0
            ? 0
            : command.unitPriceMinor !== null
              ? command.quantity * command.unitPriceMinor
              : null;
          ts.version = nextRevisionString(command.version);
          ts.executionStatus = 'done';
          ts.resultStatus = command.resultStatus;
          ts.provisional = null;
          ts.purchase = {
            id: purchaseId,
            quantity: command.quantity,
            unitPriceMinor: command.unitPriceMinor,
            amountMinor,
            note: command.note,
            resultStatus: command.resultStatus,
            recordedBy: meta.userId,
            recordedAt: now,
          };
          if (ts.boothPurchase?.pendingAllocation) {
            state.allocations = state.allocations.filter(a => a.id !== ts.boothPurchase?.id);
          }
          ts.boothPurchase = undefined;
          task.taskVersion = ts.version;
          task.executionStatus = ts.executionStatus;
          task.resultStatus = ts.resultStatus;
          bumpFieldData('field_record');
          appendActivity('field_command', 'purchase', [{
            taskId: task.taskId,
            boothCode: task.boothCode,
            eventDay: task.eventDay ?? undefined,
            resultStatus: command.resultStatus,
            quantity: command.quantity,
          }]);
          const receipt = {
            revision: String(state.revision),
            taskId: task.taskId,
            taskVersion: ts.version,
            purchaseId,
          };
          if (opId) state.appliedOps[opKey] = receipt;
          persist();
          return { data: clone(receipt), error: null };
        }

        if (command.type === 'assign') {
          const ts = state.taskStates.find(s => s.taskId === command.taskId);
          const task = state.tasks.find(t => t.taskId === command.taskId);
          if (!ts || !task) return { data: null, error: { code: '22023', message: 'Task not found.' } };
          ts.assigneeIds = [...new Set(command.assigneeIds)];
          ts.version = nextRevisionString(command.version);
          task.taskVersion = ts.version;
          bumpFieldData('field_assign');
          appendActivity('field_command', 'assignment', [{
            taskId: task.taskId,
            boothCode: task.boothCode,
            eventDay: task.eventDay ?? undefined,
            assigneeCount: ts.assigneeIds.length,
          }]);
          const receipt = { revision: String(state.revision), taskId: task.taskId, taskVersion: ts.version };
          if (opId) state.appliedOps[opKey] = receipt;
          persist();
          return { data: clone(receipt), error: null };
        }

        if (command.type === 'mark') {
          const ts = state.taskStates.find(s => s.taskId === command.taskId);
          const task = state.tasks.find(t => t.taskId === command.taskId);
          if (!ts || !task) return { data: null, error: { code: '22023', message: 'Task not found.' } };
          ts.provisional = command.mark;
          ts.version = nextRevisionString(command.version);
          task.taskVersion = ts.version;
          bumpFieldData('field_mark');
          appendActivity('field_command', 'mark', [{
            taskId: task.taskId,
            boothCode: task.boothCode,
            eventDay: task.eventDay ?? undefined,
            markCleared: command.mark === null,
          }]);
          const receipt = { revision: String(state.revision), taskId: task.taskId, taskVersion: ts.version };
          if (opId) state.appliedOps[opKey] = receipt;
          persist();
          return { data: clone(receipt), error: null };
        }

        if (command.type === 'add') {
          const itemName = command.itemName?.trim();
          if (itemName === undefined || (!itemName && state.eventPreferences?.requireTaskProducts !== false)) {
            return { data: null, error: { code: '22023', message: 'Enter the product name.' } };
          }
          const newTaskId = command.temporaryTaskId ?? generateUuid();
          const newReqId = generateUuid();
          const existing = state.tasks.find(row => row.eventBoothId === command.boothId);
          let foundHall = meta.halls.find(hall => hall.mapId === existing?.eventMapId) ?? meta.halls[0];
          let boothCode = 'A-02a';
          for (const hall of meta.halls) {
            const unit = hall.map.units.find(u => u.id === command.boothId);
            if (unit) {
              foundHall = hall;
              boothCode = unit.code;
              break;
            }
          }
          const newTask: CloudDemandTask = {
            taskId: newTaskId,
            taskVersion: '1',
            requestId: newReqId,
            eventMapId: foundHall.mapId,
            eventBoothId: command.boothId,
            day: meta.eventDays.indexOf(foundHall.eventDay) + 1,
            eventDay: foundHall.eventDay,
            venueName: foundHall.venueName,
            hallName: foundHall.hallName,
            boothCode: existing?.boothCode ?? boothCode,
            joinedBoothIds: existing?.joinedBoothIds,
            joinedBoothCodes: existing?.joinedBoothCodes,
            boothIsMapped: true,
            sourceType: 'manual',
            customerRef: 'TEMP-' + newTaskId.slice(0, 6),
            customerName: command.customerName || '临时加单',
            itemName,
            quantityRequested: itemName ? command.quantity : 1,
            unitLabel: '件',
            maxUnitPriceMinor: command.unitPriceMinor ?? null,
            referenceUnitPriceMinor: command.referenceUnitPriceMinor === undefined ? command.unitPriceMinor ?? null : command.referenceUnitPriceMinor,
            priority: 'normal',
            catalogImages: [],
            productImages: (command.productImages ?? []).map((path, i) => ({
              path,
              url: '',
              alt: `商品图 ${i + 1}`,
            })),
            note: command.note || null,
            boothCustomerNote: null,
            boothInfoUrl: null,
            boothURL: null,
            executionStatus: 'assigned',
            resultStatus: 'not_recorded',
          };
          const newState: FieldTaskState = {
            taskId: newTaskId,
            version: '1',
            assigneeIds: [meta.userId],
            executionStatus: 'assigned',
            resultStatus: 'not_recorded',
            provisional: null,
            purchase: null,
          };
          state.tasks.push(newTask);
          state.taskStates.push(newState);
          bumpFieldData('field_add');
          appendActivity('field_command', 'created', [{
            taskId: newTaskId,
            boothCode,
            eventDay: foundHall.eventDay,
          }]);
          const receipt = { revision: String(state.revision), taskId: newTaskId, taskVersion: '1' };
          if (opId) state.appliedOps[opKey] = receipt;
          persist();
          return { data: clone(receipt), error: null };
        }

        if (command.type === 'finalize') {
          state.finalized = true;
          state.settlementId = generateUuid();
          bumpFieldData('field_finalize');
          const snap = buildFieldSnapshot();
          const receipt = {
            revision: String(state.revision),
            settlementId: state.settlementId,
            totalMinor: snap.knownTotalMinor ?? 0,
          };
          if (opId) state.appliedOps[opKey] = receipt;
          persist();
          return { data: clone(receipt), error: null };
        }

        return { data: null, error: { code: '22023', message: 'Unsupported field command.' } };
      }

      case 'execute_field_booth_action': {
        const opId = String(args.p_operation_id ?? '');
        const opKey = `execute_field_booth_action:${opId}`;
        if (opId && Object.hasOwn(state.appliedOps, opKey)) {
          return { data: clone(state.appliedOps[opKey]), error: null };
        }
        const boothId = String(args.p_booth_id ?? '');
        const versions = (args.p_versions ?? {}) as Record<string, string>;
        const action = args.p_action as FieldBoothAction | undefined;
        if (!action) return { data: null, error: { code: '22023', message: 'Missing booth action.' } };
        const taskIds = Object.keys(versions);
        const now = new Date().toISOString();
        const taskVersions: Record<string, string> = {};
        let changedCount = 0;

        if (action.type === 'remove') {
          const removeSet = new Set(taskIds);
          retainBoothMetadata(removeSet);
          const removed = state.deferrals.filter(row => row.boothId === boothId);
          if (removed.length) {
            state.deferrals = state.deferrals.filter(row => row.boothId !== boothId);
            for (const row of removed) {
              state.deferralOutcomes.push({ taskId: row.taskId, boothId, eventDay: row.eventDay, deferralId: row.deferralId,
                revision: nextRevisionString(row.revision),
                deferralKind: row.deferralKind ?? 'general', resolution: 'cancelled', resolvedAt: now, signingNote: row.signingNote });
            }
            bumpDeferrals();
          }
          state.tasks = state.tasks.filter(t => !removeSet.has(t.taskId));
          state.taskStates = state.taskStates.filter(s => !removeSet.has(s.taskId));
          changedCount = removeSet.size;
          bumpFieldData('booth_remove');
          appendActivity('execute_field_booth_action', 'removed', taskIds.map(id => ({ taskId: id })));
        } else {
          const isCompleting = action.type === 'complete_purchase' || (action.type === 'completion' && action.completed);
          if (isCompleting) {
            const unrecorded = unrecordedRows(taskIds);
            if (unrecorded.length && unrecorded.every(row => !row.itemName.trim())) {
              const members = unrecorded.map(row => state.taskStates.find(ts => ts.taskId === row.taskId)!);
              const outcome = members.some(ts => ts.provisional === 'partial') ? 'partial'
                : members.every(ts => ts.provisional === 'unavailable') ? 'unavailable' : 'purchased';
              if (outcome === 'purchased' && members.some(ts => ts.provisional === 'unavailable')) {
                return { data: null, error: { code: 'SR101', message: 'Confirm the purchased quantities for a partially available booth.' } };
              }
              const groups = fieldBoothProductGroups(unrecorded);
              const amountMinor = outcome === 'unavailable' ? 0 : null;
              const saved = handleRpc('record_field_booth_purchase', { p_record: {
                outcome, amountMinor, amountSource: 'manual', note: '', imagePaths: [],
                products: groups.map(g => ({ key: g.key, quantity: outcome === 'unavailable' ? 0 : g.quantity,
                  actualUnitPriceMinor: null, amountMinor })),
                lines: groups.flatMap(g => g.rows.map(row => ({ taskId: row.taskId, version: versions[row.taskId], key: g.key }))),
              } });
              if (saved.error) return saved;
              changedCount += members.length;
            }
            for (const taskId of taskIds) {
              const ts = state.taskStates.find(s => s.taskId === taskId);
              if (!ts) continue;
              const alreadyRecorded = Boolean(ts.purchase || ts.boothPurchase?.pendingAllocation || ts.resultStatus !== 'not_recorded');
              if (!alreadyRecorded && ts.provisional === 'partial' && typeof ts.boothProductEdit?.quantity !== 'number') {
                return {
                  data: null,
                  error: { code: 'SR101', message: 'Partial quantity required before completing booth.' },
                };
              }
            }
          }

          for (const taskId of taskIds) {
            const ts = state.taskStates.find(s => s.taskId === taskId);
            const task = state.tasks.find(t => t.taskId === taskId);
            if (!ts || !task) continue;

            if (action.type === 'completion' && !action.completed) {
              // Reopening a completed booth reverts only executionStatus, preserving all purchase/allocation/provisional facts.
              if (ts.executionStatus !== 'done') {
                taskVersions[taskId] = ts.version;
                continue;
              }
              ts.version = nextRevisionString(versions[taskId] ?? ts.version);
              ts.executionStatus = 'assigned';
              taskVersions[taskId] = ts.version;
              changedCount++;
              task.taskVersion = ts.version;
              task.executionStatus = ts.executionStatus;
              continue;
            }

            if (isCompleting) {
              const alreadyRecorded = Boolean(ts.purchase || ts.boothPurchase?.pendingAllocation || ts.resultStatus !== 'not_recorded');
              if (alreadyRecorded) {
                if (ts.executionStatus === 'done') {
                  taskVersions[taskId] = ts.version;
                  continue;
                }
                // Re-completing a reopened booth preserves its existing purchase and allocation facts.
                ts.version = nextRevisionString(versions[taskId] ?? ts.version);
                ts.executionStatus = 'done';
                taskVersions[taskId] = ts.version;
                changedCount++;
                task.taskVersion = ts.version;
                task.executionStatus = ts.executionStatus;
                continue;
              }
              ts.version = nextRevisionString(versions[taskId] ?? ts.version);
              ts.executionStatus = 'done';
              if (ts.provisional === 'unavailable') {
                ts.resultStatus = 'unavailable';
                ts.provisional = null;
                ts.purchase = {
                  id: generateUuid(),
                  quantity: 0,
                  unitPriceMinor: null,
                  amountMinor: 0,
                  note: '',
                  resultStatus: 'unavailable',
                  recordedBy: meta.userId,
                  recordedAt: now,
                };
              } else {
                const unitPrice = ts.boothProductEdit?.actualUnitPriceMinor === undefined ? suggestedPurchasePrice(task) ?? null : ts.boothProductEdit.actualUnitPriceMinor;
                const qty = typeof ts.boothProductEdit?.quantity === 'number'
                  ? ts.boothProductEdit.quantity
                  : task.quantityRequested;
                const resultStatus = qty === 0 ? 'unavailable' : ts.provisional === 'partial' || qty < task.quantityRequested ? 'partial' : 'purchased';
                ts.resultStatus = resultStatus;
                ts.provisional = null;
                ts.purchase = {
                  id: generateUuid(),
                  quantity: qty,
                  unitPriceMinor: qty === 0 ? null : unitPrice,
                  amountMinor: qty === 0 ? 0 : unitPrice !== null ? qty * unitPrice : null,
                  note: '',
                  resultStatus,
                  recordedBy: meta.userId,
                  recordedAt: now,
                };
              }
              taskVersions[taskId] = ts.version;
              changedCount++;
              task.taskVersion = ts.version;
              task.executionStatus = ts.executionStatus;
              task.resultStatus = ts.resultStatus;
              continue;
            }

            ts.version = nextRevisionString(versions[taskId] ?? ts.version);
            taskVersions[taskId] = ts.version;
            changedCount++;

            if (action.type === 'assign') {
              ts.assigneeIds = [...new Set(action.assigneeIds)];
            } else if (action.type === 'mark') {
              ts.provisional = action.mark;
            } else if (action.type === 'cancel') {
              ts.executionStatus = 'done';
              ts.resultStatus = 'cancelled';
              ts.provisional = null;
              ts.purchase = {
                id: generateUuid(),
                quantity: 0,
                unitPriceMinor: null,
                amountMinor: 0,
                note: '现场取消',
                resultStatus: 'cancelled',
                recordedBy: meta.userId,
                recordedAt: now,
              };
              ts.boothPurchase = undefined;
            }
            task.taskVersion = ts.version;
            task.executionStatus = ts.executionStatus;
            task.resultStatus = ts.resultStatus;
          }
          if (changedCount > 0) {
            bumpFieldData(`booth_${action.type}`);
            appendActivity(
              'execute_field_booth_action',
              action.type === 'assign' ? 'assignment' : action.type === 'mark' ? 'mark' : 'purchase',
              taskIds.map(id => {
                const t = state.tasks.find(row => row.taskId === id);
                return { taskId: id, boothCode: t?.boothCode, eventDay: t?.eventDay ?? undefined };
              }),
            );
          }
        }

        const receipt = { operationId: opId, boothId, changedCount, taskVersions };
        if (opId) state.appliedOps[opKey] = receipt;
        persist();
        return { data: clone(receipt), error: null };
      }

      case 'save_field_booth_product_edit': {
        const opId = String(args.p_operation_id ?? generateUuid());
        const versions = (args.p_versions ?? {}) as Record<string, string>;
        const key = String(args.p_key ?? '');
        const field = args.p_field as 'price' | 'quantity';
        const value = args.p_value as number | null;
        let updated: BoothProductEdit = { key };
        for (const taskId of Object.keys(versions)) {
          const ts = state.taskStates.find(s => s.taskId === taskId);
          if (!ts) continue;
          const prev = ts.boothProductEdit?.key === key ? ts.boothProductEdit : { key };
          const nextEdit: BoothProductEdit = {
            ...prev,
            ...(field === 'price'
              ? { actualUnitPriceMinor: value, priceRevision: opId }
              : { quantity: value ?? undefined, quantityRevision: opId }),
          };
          ts.boothProductEdit = nextEdit;
          updated = nextEdit;
        }
        bumpFieldData('booth_product_edit');
        persist();
        return { data: clone(updated), error: null };
      }

      case 'record_field_booth_purchase': {
        const opId = String(args.p_operation_id ?? '');
        const opKey = `record_field_booth_purchase:${opId}`;
        if (opId && Object.hasOwn(state.appliedOps, opKey)) {
          return { data: clone(state.appliedOps[opKey]), error: null };
        }
        const record = args.p_record as {
          outcome: BoothPurchaseOutcome;
          amountMinor: number | null;
          amountSource?: BoothPaidSource;
          note: string;
          products: { key: string; quantity: number; actualUnitPriceMinor?: number | null; amountMinor: number | null }[];
          lines: { taskId: string; version: string; key: string }[];
          imagePaths: string[];
        };
        if (!record || !Array.isArray(record.lines) || !record.lines.length || !Array.isArray(record.products)
          || !['purchased', 'partial', 'unavailable'].includes(record.outcome)) {
          return { data: null, error: { code: '22023', message: 'Invalid booth purchase payload.' } };
        }
        const receiptId = generateUuid();
        const now = new Date().toISOString();
        const tasksById = taskMap();
        const lineTasks = record.lines
          .map(line => tasksById.get(line.taskId))
          .filter((t): t is CloudDemandTask => Boolean(t));
        const groupedProducts = fieldBoothProductGroups(lineTasks);
        const byProductKey = new Map(groupedProducts.map(g => [g.key, g]));
        const sharedProducts = new Set(groupedProducts.filter(g =>
          new Set(g.rows.map(row => row.customerRef || row.customerName)).size > 1).map(g => g.key));
        const receiptHasShortage = record.products.some(p => p.quantity < (byProductKey.get(p.key)?.quantity ?? 0));
        const boughtAny = record.products.some(p => p.quantity > 0);
        const expectedKeys = new Map(groupedProducts.flatMap(g => g.rows.map(row => [row.taskId, g.key] as const)));
        if (expectedKeys.size !== record.lines.length || record.lines.some(line => expectedKeys.get(line.taskId) !== line.key)
          || record.products.length !== groupedProducts.length || record.products.some(p =>
            !byProductKey.has(p.key) || !Number.isSafeInteger(p.quantity) || p.quantity < 0 || p.quantity > 1000000)
          || new Set(record.products.map(p => p.key)).size !== groupedProducts.length
          || (record.outcome === 'partial' && !boughtAny) || (record.outcome === 'unavailable' && boughtAny)
          || (record.outcome === 'purchased' && receiptHasShortage)) {
          return { data: null, error: { code: '22023', message: 'Product quantities do not match this purchase.' } };
        }

        // Determine which product keys need multi-customer shortage allocation.
        const allocationProducts: BoothPurchaseAllocation['products'] = [];
        const pendingKeys = new Set<string>();
        for (const prod of record.products) {
          const group = byProductKey.get(prod.key);
          if (!group) continue;
          const totalReq = group.quantity;
          if (prod.quantity > 0 && prod.quantity < totalReq && sharedProducts.has(prod.key)) {
            pendingKeys.add(prod.key);
            allocationProducts.push({
              key: prod.key,
              name: group.name,
              unitLabel: group.unitLabel,
              quantity: prod.quantity,
              actualUnitPriceMinor: prod.actualUnitPriceMinor === undefined ? group.unitPriceMinor : prod.actualUnitPriceMinor,
              referenceUnitPriceMinor: group.unitPriceMinor ?? null,
              amountMinor: prod.amountMinor,
              requests: group.rows.map(r => ({
                taskId: r.taskId,
                customerName: r.customerName,
                requested: r.quantityRequested,
              })),
            });
          }
        }

        const pendingAllocation = allocationProducts.length > 0;
        const summaryProducts = record.products.map(prod => {
          const group = byProductKey.get(prod.key);
          return {
            key: prod.key,
            quantity: prod.quantity,
            requestedQuantity: group?.quantity,
            amountMinor: prod.amountMinor,
            actualUnitPriceMinor: prod.actualUnitPriceMinor === undefined ? group?.unitPriceMinor ?? null : prod.actualUnitPriceMinor,
            referenceUnitPriceMinor: group?.unitPriceMinor ?? null,
          };
        });

        // Clean up allocations & unallocated items from any superseded receipts on these tasks.
        const replacedReceiptIds = new Set<string>();
        for (const line of record.lines) {
          const existingState = state.taskStates.find(s => s.taskId === line.taskId);
          if (existingState?.boothPurchase?.id) replacedReceiptIds.add(existingState.boothPurchase.id);
        }
        if (replacedReceiptIds.size) {
          state.allocations = state.allocations.filter(a => !replacedReceiptIds.has(a.id));
          state.unallocatedItems = state.unallocatedItems.filter(item => !replacedReceiptIds.has(item.receiptId));
          state.boothExpenses = (state.boothExpenses ?? []).filter(exp => !replacedReceiptIds.has(exp.receiptId));
        }

        const qtySum = record.products.reduce((sum, prod) => sum + prod.quantity, 0);
        const hasBoothExpense = record.amountSource === 'manual' && qtySum === 0 && record.amountMinor !== 0;

        state.receiptMeta[receiptId] = { buyerId: meta.userId, boughtAt: now };

        // Precompute exact per-task quantities, apportioned amounts, and surplus unallocated items.
        const perTaskDistribution = new Map<string, { quantity: number; amountMinor: number | null; unitPriceMinor: number | null; resultStatus: 'purchased' | 'partial' | 'unavailable' }>();
        for (const prod of record.products) {
          const group = byProductKey.get(prod.key);
          if (!group || pendingKeys.has(prod.key)) continue;
          const totalReq = group.rows.reduce((sum, r) => sum + r.quantityRequested, 0);
          const effectiveQty = record.outcome === 'unavailable' ? 0 : Math.max(0, Math.floor(prod.quantity));

          let rowQtys: number[];
          let surplus = 0;
          if (effectiveQty === 0) {
            rowQtys = group.rows.map(() => 0);
          } else if (!sharedProducts.has(prod.key)) {
            // Same customer, possibly several requests. Give any excess to the last one.
            let remaining = effectiveQty;
            rowQtys = group.rows.map((row, index) => {
              const qty = index === group.rows.length - 1 ? remaining : Math.min(remaining, row.quantityRequested);
              remaining -= qty;
              return qty;
            });
          } else {
            rowQtys = group.rows.map(r => r.quantityRequested);
            surplus = Math.max(0, effectiveQty - totalReq);
          }

          const weights = surplus > 0 ? [...rowQtys, surplus] : rowQtys;
          const apportioned = apportionAmountMinor(effectiveQty === 0 ? 0 : prod.amountMinor, weights);
          const fallbackUnitPrice = prod.actualUnitPriceMinor === undefined ? group.unitPriceMinor : prod.actualUnitPriceMinor;

          group.rows.forEach((row, index) => {
            const qty = rowQtys[index];
            const amountMinor = apportioned[index];
            const unitPriceMinor = qty === 0
              ? null
              : amountMinor !== null && amountMinor % qty === 0
                ? amountMinor / qty
                : fallbackUnitPrice;
            const resultStatus: 'purchased' | 'partial' | 'unavailable' = record.outcome === 'unavailable' || qty === 0
              ? 'unavailable'
              : qty < row.quantityRequested || (record.outcome === 'partial' && !receiptHasShortage) ? 'partial' : 'purchased';
            perTaskDistribution.set(row.taskId, { quantity: qty, amountMinor, unitPriceMinor, resultStatus });
          });

          if (surplus > 0) {
            const sample = group.rows[0];
            const surplusAmount = apportioned[group.rows.length];
            state.unallocatedItems.push({
              id: generateUuid(),
              receiptId,
              eventDay: sample.eventDay ?? null,
              hallName: sample.hallName,
              boothCode: sample.boothCode,
              boothName: sample.boothName ?? null,
              itemName: group.name,
              unitLabel: group.unitLabel,
              quantity: surplus,
              unitPriceMinor: surplusAmount !== null && surplusAmount % surplus === 0
                ? surplusAmount / surplus
                : fallbackUnitPrice,
              amountMinor: surplusAmount,
            });
          }
        }

        const purchaseIds: string[] = [];
        for (const line of record.lines) {
          const ts = state.taskStates.find(s => s.taskId === line.taskId);
          const task = tasksById.get(line.taskId);
          if (!ts || !task) continue;
          const memberPending = pendingKeys.has(line.key);
          const summary: BoothPurchaseSummary = {
            id: receiptId,
            outcome: record.outcome,
            amountMinor: record.amountMinor,
            note: record.note,
            amountSource: record.amountSource ?? 'products',
            ...(hasBoothExpense ? { boothExpenseMinor: record.amountMinor } : {}),
            products: clone(summaryProducts),
            pendingAllocation,
            memberPendingAllocation: memberPending,
            memberProductKey: line.key,
          };
          ts.version = nextRevisionString(line.version);
          ts.executionStatus = 'done';
          ts.provisional = null;
          ts.boothPurchase = summary;
          if (memberPending) {
            ts.resultStatus = record.outcome;
            ts.purchase = null;
          } else {
            const { quantity: qty, amountMinor, unitPriceMinor: unitPrice, resultStatus: rowStatus } = perTaskDistribution.get(line.taskId)!;
            const purchaseId = generateUuid();
            purchaseIds.push(purchaseId);
            ts.resultStatus = rowStatus;
            ts.purchase = {
              id: purchaseId,
              quantity: qty,
              unitPriceMinor: unitPrice,
              amountMinor,
              note: record.note,
              resultStatus: rowStatus,
              recordedBy: meta.userId,
              recordedAt: now,
            };
          }
          task.taskVersion = ts.version;
          task.executionStatus = ts.executionStatus;
          task.resultStatus = ts.resultStatus;

          if (record.imagePaths?.length) {
            const existing = state.boothPurchaseImages[task.taskId] ?? [];
            state.boothPurchaseImages[task.taskId] = [...new Set([...existing, ...record.imagePaths])];
          }
        }

        if (hasBoothExpense && lineTasks[0]) {
          (state.boothExpenses ??= []).push({
            receiptId,
            eventDay: lineTasks[0].eventDay ?? null,
            boothId: lineTasks[0].eventBoothId,
            boothCode: lineTasks[0].boothCode,
            boothName: lineTasks[0].boothName ?? null,
            venueName: lineTasks[0].venueName,
            hallName: lineTasks[0].hallName,
            amountMinor: record.amountMinor,
            note: record.note,
            buyerId: meta.userId,
            boughtAt: now,
          });
        }

        if (pendingAllocation && lineTasks[0]) {
          state.allocations.push({
            id: receiptId,
            revision: '1',
            eventDay: lineTasks[0].eventDay ?? null,
            boothCode: lineTasks[0].boothCode,
            note: record.note,
            amountMinor: record.amountMinor,
            amountSource: record.amountSource ?? 'products',
            products: allocationProducts,
          });
        }

        bumpFieldData('record_field_booth_purchase');
        appendActivity('record_field_booth_purchase', 'purchase', lineTasks.map(t => ({
          taskId: t.taskId,
          boothCode: t.boothCode,
          eventDay: t.eventDay ?? undefined,
          resultStatus: record.outcome,
        })));
        const receipt = { revision: String(state.revision), purchaseIds };
        if (opId) state.appliedOps[opKey] = receipt;
        persist();
        return { data: clone(receipt), error: null };
      }

      case 'list_field_booth_purchase_images': {
        const taskIds = Array.isArray(args.p_task_ids) ? (args.p_task_ids as string[]) : [];
        const paths = [...new Set(taskIds.flatMap(id => state.boothPurchaseImages[id] ?? []))];
        return { data: paths, error: null };
      }

      case 'list_field_booth_purchase_allocations': {
        const allDays = args.p_all_days === true;
        const eventDay = (args.p_event_day as string | null | undefined) ?? null;
        const list = allDays
          ? state.allocations
          : state.allocations.filter(a => (a.eventDay ?? null) === eventDay);
        return { data: clone(list), error: null };
      }

      case 'allocate_field_booth_purchase': {
        const opId = String(args.p_operation_id ?? '');
        const opKey = `allocate_field_booth_purchase:${opId}`;
        if (opId && Object.hasOwn(state.appliedOps, opKey)) {
          return { data: clone(state.appliedOps[opKey]), error: null };
        }
        const receiptId = String(args.p_receipt_id ?? '');
        const quantities = (args.p_quantities ?? {}) as Record<string, number>;
        const unallocated = (args.p_unallocated ?? {}) as Record<string, number>;
        const allocation = state.allocations.find(a => a.id === receiptId);
        if (!allocation || allocation.revision !== args.p_expected_revision) {
          return { data: null, error: { code: 'PT409', message: 'Allocation changed.' } };
        }
        for (const product of allocation.products) {
          const counts = [...product.requests.map(req => quantities[req.taskId]), unallocated[product.key] ?? 0];
          if (counts.some(count => !Number.isSafeInteger(count) || count < 0)
            || counts.reduce((sum, count) => sum + count, 0) !== product.quantity) {
            return { data: null, error: { code: '22023', message: 'Allocate the purchased quantity exactly.' } };
          }
        }
        const now = new Date().toISOString();
        const origin = state.receiptMeta[receiptId];
        const buyerId = origin?.buyerId ?? meta.userId;
        const boughtAt = origin?.boughtAt ?? now;
        const tasksById = taskMap();
        for (const prod of allocation.products) {
          const fallbackUnitPrice = prod.actualUnitPriceMinor === undefined ? prod.referenceUnitPriceMinor ?? null : prod.actualUnitPriceMinor;
          const reqQtys = prod.requests.map(req => quantities[req.taskId]);
          const leftover = unallocated[prod.key] ?? 0;
          const weights = leftover > 0 ? [...reqQtys, leftover] : reqQtys;
          const apportioned = apportionAmountMinor(prod.amountMinor, weights);

          prod.requests.forEach((req, idx) => {
            const qty = reqQtys[idx];
            const amountMinor = apportioned[idx];
            const unitPrice = qty === 0
              ? null
              : amountMinor !== null && amountMinor % qty === 0
                ? amountMinor / qty
                : fallbackUnitPrice;
            const ts = state.taskStates.find(s => s.taskId === req.taskId);
            const task = tasksById.get(req.taskId);
            if (!ts || !task) return;
            const status = qty >= req.requested ? 'purchased' : qty > 0 ? 'partial' : 'unavailable';
            ts.version = nextRevisionString(ts.version);
            ts.executionStatus = 'done';
            ts.resultStatus = status;
            if (ts.boothPurchase) {
              ts.boothPurchase = {
                ...ts.boothPurchase,
                pendingAllocation: false,
                memberPendingAllocation: false,
              };
            }
            ts.purchase = {
              id: generateUuid(),
              quantity: qty,
              unitPriceMinor: unitPrice,
              amountMinor,
              note: allocation.note,
              resultStatus: status,
              recordedBy: buyerId,
              recordedAt: boughtAt,
            };
            task.taskVersion = ts.version;
            task.executionStatus = 'done';
            task.resultStatus = status;
          });
          if (leftover > 0) {
            const sampleTask = tasksById.get(prod.requests[0]?.taskId ?? '');
            const leftoverAmount = apportioned[prod.requests.length];
            state.unallocatedItems.push({
              id: generateUuid(),
              receiptId: allocation.id,
              eventDay: allocation.eventDay,
              hallName: sampleTask?.hallName ?? meta.halls[0].hallName,
              boothCode: allocation.boothCode,
              boothName: sampleTask?.boothName ?? null,
              itemName: prod.name,
              unitLabel: prod.unitLabel,
              quantity: leftover,
              unitPriceMinor: leftoverAmount !== null && leftoverAmount % leftover === 0
                ? leftoverAmount / leftover
                : fallbackUnitPrice,
              amountMinor: leftoverAmount,
            });
          }
        }
        for (const ts of state.taskStates) {
          if (ts.boothPurchase?.id === receiptId) ts.boothPurchase.pendingAllocation = false;
        }
        state.allocations = state.allocations.filter(a => a.id !== receiptId);
        bumpFieldData('allocate_field_booth_purchase');
        appendActivity('allocate_field_booth_purchase', 'settlement', allocation.products.flatMap(p =>
          p.requests.map(r => ({ taskId: r.taskId, boothCode: allocation.boothCode, eventDay: allocation.eventDay ?? undefined })),
        ));
        const receipt = { revision: String(state.revision) };
        if (opId) state.appliedOps[opKey] = receipt;
        persist();
        return { data: clone(receipt), error: null };
      }

      case 'get_event_days': {
        return {
          data: { days: [...meta.eventDays], revision: String(state.revision) },
          error: null,
        };
      }

      case 'get_event_day_roster': {
        return {
          data: meta.roster.map(m => ({
            userId: m.userId,
            displayName: m.displayName,
            role: m.role,
            activityRole: m.activityRole,
            email: m.email,
          })),
          error: null,
        };
      }

      case 'get_my_event_day_scope': {
        return {
          data: { full: true, days: [...meta.eventDays], visibleDays: [...meta.eventDays] },
          error: null,
        };
      }

      case 'list_field_chat_rooms': {
        const eventDay = (args.p_event_day as string | null | undefined) ?? null;
        const rooms = state.chatRooms
          .filter(r => !r.archivedAt && (r.kind === 'main' || (r.kind === 'custom' && r.eventDay === null) || r.eventDay === eventDay))
          .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
        const hallMap = new Map<string, { id: string; name: string; venueId: string; venueName: string }>();
        for (const h of orderedHallsList()) {
          if (eventDay !== null && h.eventDay !== eventDay) continue;
          if (!hallMap.has(h.hallId)) {
            hallMap.set(h.hallId, { id: h.hallId, name: h.hallName, venueId: h.venueId, venueName: h.venueName });
          }
        }
        return {
          data: {
            rooms: clone(rooms),
            venueOptions: orderedUniqueVenueOptions(),
            hallOptions: [...hallMap.values()],
            canManage: true,
          },
          error: null,
        };
      }

      case 'list_event_field_chat_rooms': {
        const includeArchived = args.p_include_archived === true;
        const messageCounts = new Map<string, number>();
        for (const msg of state.chatMessages) {
          if (msg.roomId) messageCounts.set(msg.roomId, (messageCounts.get(msg.roomId) ?? 0) + 1);
        }
        const rooms = state.chatRooms
          .filter(r => includeArchived || !r.archivedAt)
          .sort((a, b) => {
            const archivedDiff = Number(Boolean(a.archivedAt)) - Number(Boolean(b.archivedAt));
            if (archivedDiff !== 0) return archivedDiff;
            return (a.sortOrder ?? 0) - (b.sortOrder ?? 0);
          })
          .map(r => ({ ...clone(r), messageCount: messageCounts.get(r.id) ?? 0 }));
        return {
          data: {
            teamId: meta.teamId,
            eventId: meta.eventId,
            canManage: true,
            eventDays: [...meta.eventDays],
            hallOptions: orderedEventHallOptions(),
            rooms,
          },
          error: null,
        };
      }

      case 'create_field_chat_room': {
        const rawName = typeof args.p_name === 'string' ? args.p_name.trim() : '';
        const hallId = typeof args.p_hall_id === 'string' && args.p_hall_id ? args.p_hall_id : null;
        const eventDay = typeof args.p_event_day === 'string' && args.p_event_day ? args.p_event_day : null;
        const requestedOrder = typeof args.p_sort_order === 'number' ? args.p_sort_order : null;
        if ((!rawName && !hallId) || [...rawName].length > 80 || (requestedOrder !== null && requestedOrder < 0)) {
          return { data: null, error: { code: '22023', message: 'Invalid chat room name or order.' } };
        }
        if (eventDay && !meta.eventDays.includes(eventDay)) {
          return { data: null, error: { code: '22023', message: 'Choose a scheduled activity day.' } };
        }
        const matchedHall = hallId ? meta.halls.find(h => h.hallId === hallId && (!eventDay || h.eventDay === eventDay)) : null;
        if (hallId && !matchedHall) {
          return { data: null, error: { code: '22023', message: 'Choose a hall configured for this activity.' } };
        }
        const activeRooms = state.chatRooms.filter(r => !r.archivedAt);
        if (activeRooms.length >= 100) {
          return { data: null, error: { code: '23514', message: 'An activity can have at most 100 active chat rooms.' } };
        }
        const duplicate = activeRooms.some(r =>
          r.kind === 'custom' &&
          (r.eventDay ?? null) === eventDay &&
          (r.hallId ?? null) === hallId &&
          (hallId !== null || (r.customName ?? '').toLowerCase() === rawName.toLowerCase()),
        );
        if (duplicate) {
          return { data: null, error: { code: '23505', message: 'An active chat room already exists for this selection.' } };
        }
        const nextOrder = requestedOrder ?? (Math.max(-1, ...activeRooms.map(r => r.sortOrder ?? 0)) + 1);
        const defaultLabel = matchedHall?.hallName ?? (rawName || '自定义聊天室');
        const customName = rawName || null;
        const created: FieldChatRoom = {
          id: generateUuid(),
          kind: 'custom',
          scope: hallId && eventDay ? 'hall_day' : hallId ? 'hall' : eventDay ? 'day' : 'event',
          isCustom: true,
          eventDay,
          venueId: null,
          hallId,
          hallName: matchedHall?.hallName ?? null,
          hallVenueName: matchedHall?.venueName ?? null,
          defaultLabel,
          customName,
          label: customName ?? defaultLabel,
          sortOrder: nextOrder,
          archivedAt: null,
          updatedAt: new Date().toISOString(),
        };
        state.chatRooms.push(created);
        persist();
        return { data: clone(created), error: null };
      }

      case 'update_field_chat_room': {
        const roomId = typeof args.p_room_id === 'string' ? args.p_room_id : '';
        const room = state.chatRooms.find(r => r.id === roomId);
        if (!room) return { data: null, error: { code: '42501', message: 'This chat room is unavailable.' } };
        const expectedUpdatedAt = typeof args.p_expected_updated_at === 'string' && args.p_expected_updated_at ? args.p_expected_updated_at : null;
        if (expectedUpdatedAt && (room.updatedAt ?? null) !== expectedUpdatedAt) {
          return { data: null, error: { code: 'PT409', message: 'This chat room was updated by another member. Refresh and try again.' } };
        }
        const clearHall = args.p_clear_hall === true;
        const clearEventDay = args.p_clear_event_day === true;
        const hallIdArg = typeof args.p_hall_id === 'string' && args.p_hall_id ? args.p_hall_id : null;
        const eventDayArg = typeof args.p_event_day === 'string' && args.p_event_day ? args.p_event_day : null;
        const sortOrderArg = typeof args.p_sort_order === 'number' ? args.p_sort_order : null;
        const archivedArg = typeof args.p_archived === 'boolean' ? args.p_archived : null;
        if ((clearHall && hallIdArg) || (clearEventDay && eventDayArg) || (sortOrderArg !== null && sortOrderArg < 0)) {
          return { data: null, error: { code: '22023', message: 'Invalid chat room changes.' } };
        }
        if (room.kind === 'main' && archivedArg === true) {
          return { data: null, error: { code: '23514', message: 'The main chat room cannot be archived.' } };
        }
        if (room.kind !== 'custom' && (hallIdArg || clearHall || eventDayArg || clearEventDay)) {
          return { data: null, error: { code: '22023', message: 'Only custom rooms can change scope.' } };
        }
        const nextHallId = clearHall ? null : (hallIdArg ?? room.hallId ?? null);
        const nextEventDay = clearEventDay ? null : (eventDayArg ?? room.eventDay ?? null);
        const nextCustomName = typeof args.p_name === 'string' ? (args.p_name.trim() || null) : room.customName;
        const nextArchivedAt = archivedArg === true ? (room.archivedAt ?? new Date().toISOString())
          : archivedArg === false ? null : (room.archivedAt ?? null);
        if ((!nextArchivedAt && room.kind === 'custom' && !nextHallId && !nextCustomName) || (nextCustomName && [...nextCustomName].length > 80)) {
          return { data: null, error: { code: '22023', message: 'Invalid chat room name.' } };
        }
        if (nextEventDay && !meta.eventDays.includes(nextEventDay)) {
          return { data: null, error: { code: '22023', message: 'Choose a scheduled activity day.' } };
        }
        const matchedHall = nextHallId ? meta.halls.find(h => h.hallId === nextHallId && (!nextEventDay || h.eventDay === nextEventDay)) : null;
        if (nextHallId && !matchedHall) {
          return { data: null, error: { code: '22023', message: 'Choose a hall configured for this activity.' } };
        }
        if (!nextArchivedAt) {
          const otherActive = state.chatRooms.filter(r => !r.archivedAt && r.id !== room.id);
          if (room.archivedAt && otherActive.length >= 100) {
            return { data: null, error: { code: '23514', message: 'An activity can have at most 100 active chat rooms.' } };
          }
          const dup = otherActive.some(r =>
            r.kind === room.kind &&
            (r.eventDay ?? null) === nextEventDay &&
            (room.kind === 'main' || room.kind === 'day'
              || (room.kind === 'venue' && r.venueId === room.venueId)
              || (room.kind === 'custom' && (r.hallId ?? null) === nextHallId
                && (nextHallId !== null || (r.customName ?? '').toLowerCase() === (nextCustomName ?? '').toLowerCase()))),
          );
          if (dup) {
            return { data: null, error: { code: '23505', message: 'An active chat room already exists for this selection.' } };
          }
        }
        room.hallId = nextHallId;
        room.hallName = matchedHall?.hallName ?? null;
        room.hallVenueName = matchedHall?.venueName ?? null;
        room.eventDay = nextEventDay;
        room.customName = nextCustomName;
        if (room.kind === 'custom') {
          room.defaultLabel = matchedHall?.hallName ?? nextCustomName ?? '自定义聊天室';
          room.scope = deriveFieldChatRoomScope({ kind: room.kind, hallId: nextHallId, eventDay: nextEventDay });
        }
        room.label = nextCustomName ?? room.defaultLabel;
        if (sortOrderArg !== null) room.sortOrder = sortOrderArg;
        room.archivedAt = nextArchivedAt;
        room.updatedAt = new Date().toISOString();
        persist();
        return { data: clone(room), error: null };
      }

      case 'reorder_field_chat_rooms': {
        const roomIds = Array.isArray(args.p_room_ids) ? (args.p_room_ids as string[]) : null;
        if (!roomIds || new Set(roomIds).size !== roomIds.length) {
          return { data: null, error: { code: '22023', message: 'Provide distinct chat room IDs.' } };
        }
        const activeIds = state.chatRooms.filter(r => !r.archivedAt).map(r => r.id).sort();
        const requestedSorted = [...roomIds].sort();
        if (requestedSorted.length !== activeIds.length || requestedSorted.some((val, i) => val !== activeIds[i])) {
          const allKnown = roomIds.every(rid => state.chatRooms.some(r => r.id === rid));
          return {
            data: null,
            error: allKnown
              ? { code: 'PT409', message: 'Chat rooms changed. Refresh before reordering.' }
              : { code: '22023', message: 'Invalid chat room selection.' },
          };
        }
        roomIds.forEach((rid, idx) => {
          const target = state.chatRooms.find(r => r.id === rid);
          if (target) target.sortOrder = idx;
        });
        persist();
        const messageCounts = new Map<string, number>();
        for (const msg of state.chatMessages) {
          if (msg.roomId) messageCounts.set(msg.roomId, (messageCounts.get(msg.roomId) ?? 0) + 1);
        }
        const activeSorted = state.chatRooms
          .filter(r => !r.archivedAt)
          .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
          .map(r => ({ ...clone(r), messageCount: messageCounts.get(r.id) ?? 0 }));
        return {
          data: {
            teamId: meta.teamId,
            eventId: meta.eventId,
            canManage: true,
            eventDays: [...meta.eventDays],
            hallOptions: orderedEventHallOptions(),
            rooms: activeSorted,
          },
          error: null,
        };
      }

      case 'list_field_chat_room_messages':
      case 'list_field_chat': {
        const roomId = typeof args.p_room_id === 'string' ? args.p_room_id : undefined;
        const after = typeof args.p_after === 'string' && /^\d+$/.test(args.p_after) ? BigInt(args.p_after) : null;
        const before = typeof args.p_before === 'string' && /^\d+$/.test(args.p_before) ? BigInt(args.p_before) : null;
        const filtered = state.chatMessages
          .filter(msg => (!roomId || msg.roomId === roomId))
          .filter(msg => after === null || BigInt(msg.sequence) > after)
          .filter(msg => before === null || BigInt(msg.sequence) < before)
          .sort((a, b) => (BigInt(a.sequence) < BigInt(b.sequence) ? -1 : BigInt(a.sequence) > BigInt(b.sequence) ? 1 : 0));
        return { data: clone(filtered), error: null };
      }

      case 'send_field_chat_message':
      case 'send_field_chat_room_message':
      case 'send_field_chat_room_message_with_halls':
      case 'send_field_chat_room_message_with_booth':
      case 'send_field_chat_room_message_with_mark': {
        const opId = String(args.p_operation_id ?? generateUuid());
        const existing = state.chatMessages.find(m => m.id === opId);
        if (existing) return { data: clone(existing), error: null };

        const roomId = typeof args.p_room_id === 'string' ? args.p_room_id : REHEARSAL_IDS.roomMainId;
        const body = String(args.p_body ?? '');
        const kind = (args.p_kind === 'rescue' ? 'rescue' : 'message') as FieldChatMessage['kind'];
        const taskId = typeof args.p_task_id === 'string' ? args.p_task_id : null;
        const images = Array.isArray(args.p_images) ? (args.p_images as string[]) : [];
        const mentionUsers = Array.isArray(args.p_mention_users) ? (args.p_mention_users as string[]) : [];
        const mentionAll = args.p_mention_all === true;
        const mentionHallIds = Array.isArray(args.p_mention_hall_ids) ? (args.p_mention_hall_ids as string[]) : [];
        const isBoothRef = args.p_booth_reference === true || name === 'send_field_chat_room_message_with_booth';
        const rawMarkTargets = Array.isArray(args.p_mark_targets)
          ? (args.p_mark_targets as { mapId: string; boothId: string | null }[])
          : [];

        const mentionLabels: string[] = [];
        if (mentionAll) mentionLabels.push('全体');
        for (const uid of mentionUsers) {
          const member = rosterById.get(uid);
          if (member) mentionLabels.push(member.displayName);
        }
        const hallMentionLabels = mentionHallIds
          .map(id => hallById.get(id)?.hallName)
          .filter((label): label is string => Boolean(label));

        const linkedTask = taskId ? state.tasks.find(t => t.taskId === taskId) : undefined;
        const taskLabel = linkedTask
          ? (linkedTask.boothName ? `${linkedTask.boothCode} · ${linkedTask.boothName}` : [linkedTask.boothCode, linkedTask.itemName].filter(Boolean).join(' · '))
          : null;

        const resolvedMarks: FieldMarkTarget[] = [];
        for (const target of rawMarkTargets) {
          const resolved = resolveMarkTarget(target.mapId, target.boothId);
          if (resolved) resolvedMarks.push(resolved);
        }

        const seq = String(state.nextChatSequence++);
        const now = new Date().toISOString();
        const message: FieldChatMessage = {
          id: opId,
          roomId,
          sequence: seq,
          authorId: meta.userId,
          authorKind: 'member',
          authorName: selfMember.displayName,
          kind,
          body,
          taskId,
          taskLabel,
          ...(isBoothRef && taskId ? { referenceKind: 'booth' as const } : {}),
          ...(resolvedMarks.length === 1 ? { mark: resolvedMarks[0] } : {}),
          ...(resolvedMarks.length > 0 ? { marks: resolvedMarks } : {}),
          ...(hallMentionLabels.length > 0 ? { hallMentionLabels } : {}),
          images: [...images],
          mentionLabels,
          mentioned: mentionAll || mentionUsers.includes(meta.userId),
          createdAt: now,
        };
        state.chatMessages.push(message);

        if (resolvedMarks.length) {
          const room = state.chatRooms.find(r => r.id === roomId);
          for (const target of resolvedMarks) {
            const markSeq = String(state.nextMarkSequence++);
            state.locationMarks.push({
              ...target,
              id: generateUuid(),
              sequence: markSeq,
              eventDay: hallByMapId.get(target.mapId)?.eventDay ?? room?.eventDay ?? meta.eventDays[0] ?? null,
              actorId: meta.userId,
              actorName: selfMember.displayName,
              roomId,
              messageId: message.id,
              messageSequence: message.sequence,
              createdAt: now,
            });
          }
          bumpMarks();
        }
        emitRealtime('field_chat_messages', 'INSERT', { id: message.id, room_id: roomId, event_id: meta.eventId });
        persist();
        return { data: clone(message), error: null };
      }

      case 'list_field_chat_room_members': {
        return {
          data: meta.roster.map(m => ({ userId: m.userId, displayName: m.displayName })),
          error: null,
        };
      }

      case 'pulse_field_chat_presence': {
        return { data: null, error: null };
      }

      case 'list_field_chat_presence': {
        return {
          data: meta.roster.map(m => ({ userId: m.userId, displayName: m.displayName, online: m.online })),
          error: null,
        };
      }

      case 'list_field_chat_room_halls': {
        return {
          data: orderedEventHallOptions().map(h => ({ id: h.id, name: h.name, venueName: h.venueName })),
          error: null,
        };
      }

      case 'set_field_chat_room_name': {
        const roomId = String(args.p_room_id ?? '');
        const nextName = (args.p_name as string | null) ?? null;
        const room = state.chatRooms.find(r => r.id === roomId);
        if (!room) return { data: null, error: { code: '22023', message: 'Room not found.' } };
        room.customName = nextName;
        room.label = nextName ?? room.defaultLabel;
        persist();
        return { data: clone(room), error: null };
      }

      case 'create_named_field_chat_venue_room': {
        const eventDay = String(args.p_event_day ?? meta.eventDays[0]);
        const venueId = String(args.p_venue_id ?? meta.venueId);
        const roomName = String(args.p_name ?? '').trim();
        const newRoom: FieldChatRoom = {
          id: generateUuid(),
          kind: 'venue',
          scope: 'venue',
          isCustom: false,
          eventDay,
          venueId,
          hallId: null,
          hallName: null,
          hallVenueName: null,
          label: roomName || meta.venueName,
          customName: roomName || null,
          defaultLabel: meta.venueName,
          sortOrder: Math.max(-1, ...state.chatRooms.map(r => r.sortOrder ?? 0)) + 1,
          archivedAt: null,
        };
        state.chatRooms.push(newRoom);
        persist();
        return { data: newRoom.id, error: null };
      }

      case 'list_field_chat_main_grants': {
        return {
          data: meta.roster.map(m => ({
            userId: m.userId,
            displayName: m.displayName,
            granted: m.mainChatGranted,
          })),
          error: null,
        };
      }

      case 'set_field_chat_main_grant': {
        const targetId = String(args.p_user_id ?? '');
        const granted = args.p_granted === true;
        const target = rosterById.get(targetId);
        if (target) target.mainChatGranted = granted;
        return {
          data: meta.roster.map(m => ({
            userId: m.userId,
            displayName: m.displayName,
            granted: m.mainChatGranted,
          })),
          error: null,
        };
      }

      case 'list_field_chat_author_avatars':
      case 'list_member_avatars': {
        return { data: [], error: null };
      }

      case 'get_member_profile_card': {
        const targetId = String(args.p_target_user_id ?? '');
        const member = rosterById.get(targetId);
        if (!member) return { data: null, error: { code: '42501', message: 'Member not found.' } };
        return {
          data: {
            userId: member.userId,
            displayName: member.displayName,
            avatarPath: null,
            fallbackAvatarUrl: null,
            bio: member.bio,
            bioImages: [],
          },
          error: null,
        };
      }

      case 'list_field_chat_booths': {
        return { data: { booths: buildChatBoothCatalog(), next: null }, error: null };
      }

      case 'search_field_chat_booths': {
        const query = String(args.p_query ?? '').trim().toLowerCase();
        const limit = typeof args.p_limit === 'number' ? args.p_limit : 40;
        const booths = buildChatBoothCatalog()
          .filter(entry => {
            const hay = [entry.code, entry.name ?? '', entry.hallName, ...(entry.aliases ?? [])]
              .join(' ')
              .toLowerCase();
            return hay.includes(query) || hay.replaceAll('-', '').includes(query.replaceAll('-', ''));
          })
          .slice(0, limit);
        return { data: { booths }, error: null };
      }

      case 'list_field_task_comments': {
        const taskId = String(args.p_task_id ?? '');
        const comments = state.taskComments
          .filter(c => c.taskId === taskId)
          .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
        return { data: clone(comments), error: null };
      }

      case 'list_field_booth_comments': {
        const taskId = String(args.p_task_id ?? '');
        const anchor = state.tasks.find(t => t.taskId === taskId);
        const peerIds = anchor
          ? new Set(state.tasks.filter(t => t.eventBoothId === anchor.eventBoothId && t.eventDay === anchor.eventDay).map(t => t.taskId))
          : new Set([taskId]);
        const comments = state.taskComments
          .filter(c => peerIds.has(c.taskId))
          .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
        return { data: clone(comments), error: null };
      }

      case 'get_field_task_comment': {
        const commentId = String(args.p_comment_id ?? '');
        const found = state.taskComments.find(c => c.id === commentId) ?? null;
        return { data: found ? clone(found) : null, error: null };
      }

      case 'list_field_task_comment_targets': {
        return {
          data: {
            members: meta.roster.map(m => ({ userId: m.userId, displayName: m.displayName })),
            halls: orderedEventHallOptions().map(h => ({ id: h.id, name: h.name, venueName: h.venueName })),
          },
          error: null,
        };
      }

      case 'write_field_task_comment':
      case 'write_field_booth_comment': {
        const opId = String(args.p_operation_id ?? generateUuid());
        const taskId = String(args.p_task_id ?? '');
        const commentId = typeof args.p_comment_id === 'string' ? args.p_comment_id : null;
        const body = String(args.p_body ?? '');
        const images = Array.isArray(args.p_images) ? (args.p_images as string[]) : [];
        const mentionUserIds = Array.isArray(args.p_mention_users) ? (args.p_mention_users as string[]) : [];
        const mentionAll = args.p_mention_all === true;
        const mentionHallIds = Array.isArray(args.p_mention_hall_ids) ? (args.p_mention_hall_ids as string[]) : [];
        const mentionLabels: string[] = [];
        if (mentionAll) mentionLabels.push('全体');
        for (const uid of mentionUserIds) {
          const member = rosterById.get(uid);
          if (member) mentionLabels.push(member.displayName);
        }
        const now = new Date().toISOString();

        if (commentId) {
          const existing = state.taskComments.find(c => c.id === commentId);
          if (!existing) return { data: null, error: { code: '22023', message: 'Comment not found.' } };
          existing.body = body;
          existing.images = [...images];
          existing.mentionUserIds = mentionUserIds;
          existing.mentionAll = mentionAll;
          existing.mentionHallIds = mentionHallIds;
          existing.mentionLabels = mentionLabels;
          existing.editedAt = now;
          existing.version = nextRevisionString(existing.version);
          persist();
          return { data: clone(existing), error: null };
        }

        const existingByOp = state.taskComments.find(c => c.id === opId);
        if (existingByOp) return { data: clone(existingByOp), error: null };

        const created: FieldTaskComment = {
          id: opId,
          taskId,
          authorId: meta.userId,
          authorName: selfMember.displayName,
          body,
          images: [...images],
          mentionUserIds,
          mentionAll,
          mentionHallIds,
          mentionLabels,
          createdAt: now,
          editedAt: null,
          version: '1',
        };
        state.taskComments.push(created);
        appendActivity(name, 'comment', [{ taskId }]);
        persist();
        return { data: clone(created), error: null };
      }

      case 'list_field_location_marks': {
        const eventDay = (args.p_event_day as string | null | undefined) ?? null;
        const after = typeof args.p_after_sequence === 'string' && /^\d+$/.test(args.p_after_sequence)
          ? BigInt(args.p_after_sequence)
          : 0n;
        const list = state.locationMarks
          .filter(m => m.eventDay === eventDay && BigInt(m.sequence) > after)
          .sort((a, b) => (BigInt(a.sequence) < BigInt(b.sequence) ? -1 : 1));
        return { data: clone(list), error: null };
      }

      case 'mark_field_location': {
        const opId = String(args.p_operation_id ?? generateUuid());
        const existing = state.locationMarks.find(m => m.id === opId);
        if (existing) return { data: clone(existing), error: null };
        const mapId = String(args.p_map_id ?? '');
        const boothId = typeof args.p_booth_id === 'string' ? args.p_booth_id : null;
        const target = resolveMarkTarget(mapId, boothId);
        if (!target) return { data: null, error: { code: '22023', message: 'Invalid mark target.' } };
        const hall = hallByMapId.get(mapId);
        const mark: FieldLocationMark = {
          ...target,
          id: opId,
          sequence: String(state.nextMarkSequence++),
          eventDay: hall?.eventDay ?? meta.eventDays[0] ?? null,
          actorId: meta.userId,
          actorName: selfMember.displayName,
          roomId: null,
          messageId: null,
          messageSequence: null,
          createdAt: new Date().toISOString(),
        };
        state.locationMarks.push(mark);
        bumpMarks();
        emitRealtime('field_location_marks', 'INSERT', { id: mark.id, event_id: meta.eventId });
        persist();
        return { data: clone(mark), error: null };
      }

      case 'get_field_booth_marks': {
        const mapId = String(args.p_map_id ?? '');
        return { data: clone(state.boothMarks[mapId] ?? []), error: null };
      }

      case 'set_field_booth_mark': {
        const mapId = String(args.p_map_id ?? '');
        const boothId = String(args.p_booth_id ?? '');
        const marked = args.p_marked === true;
        const current = (state.boothMarks[mapId] ?? []).filter(
          m => !(m.boothId === boothId && m.userId === meta.userId),
        );
        if (marked) {
          current.push({ boothId, userId: meta.userId, markedAt: new Date().toISOString() });
        }
        state.boothMarks[mapId] = current;
        bumpMarks();
        persist();
        return { data: clone(current), error: null };
      }

      case 'list_field_mark_commands': {
        return {
          data: {
            shared: clone(state.markCommands.shared),
            personal: state.markCommands.personal.revision ? clone(state.markCommands.personal) : null,
            canManage: true,
          },
          error: null,
        };
      }

      case 'set_field_mark_commands': {
        const scope = args.p_scope as FieldMarkCommandScope;
        const items = Array.isArray(args.p_items) ? (args.p_items as FieldMarkCommand[]) : [];
        const prevRev = state.markCommands[scope]?.revision ?? '0';
        state.markCommands[scope] = {
          revision: nextRevisionString(prevRev),
          items: clone(items),
        };
        persist();
        return {
          data: {
            shared: clone(state.markCommands.shared),
            personal: state.markCommands.personal.revision ? clone(state.markCommands.personal) : null,
            canManage: true,
          },
          error: null,
        };
      }

      case 'get_field_day_presence': {
        const key = presenceDayKey(args.p_day);
        return { data: clone(state.presenceByDay[key] ?? []), error: null };
      }

      case 'set_field_day_hall_presence': {
        const key = presenceDayKey(args.p_day);
        const hallId = typeof args.p_hall_id === 'string' ? args.p_hall_id : null;
        const dayMarks = (state.presenceByDay[key] ?? []).filter(p => p.userId !== meta.userId);
        if (hallId) {
          const hall = hallById.get(hallId);
          if (!hall) return { data: null, error: { code: '22023', message: 'Hall not found.' } };
          dayMarks.unshift({
            userId: meta.userId,
            displayName: selfMember.displayName,
            venueId: hall.venueId,
            venueName: hall.venueName,
            hallId: hall.hallId,
            hallName: hall.hallName,
            markedAt: new Date().toISOString(),
          });
        }
        state.presenceByDay[key] = dayMarks;
        if (key === REHEARSAL_DAY_1) state.presence = dayMarks;
        persist();
        return { data: clone(dayMarks), error: null };
      }

      case 'get_field_booth_deferrals': {
        return { data: buildDeferralSnapshot(), error: null };
      }

      case 'write_field_booth_deferral': {
        const command = args.p_command as
          | { kind: 'schedule'; startsAt: string; endsAt: string; revision: string }
          | {
              kind: 'save';
              deferralKind?: FieldDeferralKind;
              taskId: string;
              boothId: string;
              eventDay: string | null;
              dueAt: string;
              leadMinutes: number;
              messageTemplate: string;
              signingNote: string;
              revision: string | null;
              expectedSourceKind?: FieldDeferralKind;
              expectedSourceRevision?: string | number;
              preserveRecipient?: boolean;
              audience: FieldDeferralAudience;
            }
          | {
              kind: 'resolve' | 'resolve_complete';
              deferralKind?: FieldDeferralKind;
              revision: string;
              taskId: string;
              boothId: string;
              eventDay: string | null;
              resolution: FieldDeferralResolution;
              taskVersions?: Record<string, string>;
            };
        if (!command) return { data: null, error: { code: '22023', message: 'Missing deferral command.' } };

        const opId = String(args.p_operation_id ?? '');
        const receiptKey = 'write_field_booth_deferral:' + opId;
        const intent = JSON.stringify(command);
        if (opId && Object.hasOwn(state.appliedOps, receiptKey)) {
          return state.appliedOps[receiptKey] === intent ? { data: buildDeferralSnapshot(), error: null }
            : { data: null, error: { code: '22023', message: 'Operation already used.' } };
        }
        function commitDeferral() {
          if (opId) state.appliedOps[receiptKey] = intent;
          bumpDeferrals();
          persist();
          return { data: buildDeferralSnapshot(), error: null };
        }

        if (command.kind === 'schedule') {
          state.startsAt = command.startsAt;
          state.endsAt = command.endsAt;
          state.scheduleRevision += 1;
          return commitDeferral();
        }

        const deferralKind = command.deferralKind ?? 'general';
        if (!isValidDeferralListId(deferralKind) ||
            (deferralKind !== 'general' && 'legacyTaskId' in command && command.legacyTaskId != null)) {
          return { data: null, error: { code: '22023', message: 'Invalid deferral kind.' } };
        }
        const rawSourceKind = command.kind === 'save' ? command.expectedSourceKind : undefined;
        const rawSourceRev = command.kind === 'save' ? command.expectedSourceRevision : undefined;
        const hasSourceKind = rawSourceKind !== undefined && rawSourceKind !== null;
        const hasSourceRev = rawSourceRev !== undefined && rawSourceRev !== null;
        const rawPreserve = command.kind === 'save' ? command.preserveRecipient : undefined;
        const hasPreserve = rawPreserve !== undefined && rawPreserve !== null;
        if (hasSourceKind !== hasSourceRev) {
          return { data: null, error: { code: '22023', message: 'Expected both source kind and source revision.' } };
        }
        let expectedSourceKind: FieldDeferralKind | null = null;
        let expectedSourceRevision: string | null = null;
        if (hasSourceKind) {
          if (!isValidDeferralListId(rawSourceKind)) {
            return { data: null, error: { code: '22023', message: 'Invalid source deferral kind.' } };
          }
          const normalizedRev = typeof rawSourceRev === 'number'
            ? (Number.isSafeInteger(rawSourceRev) && rawSourceRev > 0 ? String(rawSourceRev) : '')
            : typeof rawSourceRev === 'string' && /^[1-9]\d*$/.test(rawSourceRev)
              ? rawSourceRev
              : '';
          if (!normalizedRev) {
            return { data: null, error: { code: '22023', message: 'Invalid source deferral revision.' } };
          }
          expectedSourceKind = rawSourceKind;
          expectedSourceRevision = normalizedRev;
        }
        if (hasPreserve && typeof rawPreserve !== 'boolean') {
          return { data: null, error: { code: '22023', message: 'Invalid preserveRecipient flag.' } };
        }
        const preserveRecipient = rawPreserve === true;
        type Slot = { boothId?: string; eventDay?: string | null; deferralKind?: FieldDeferralKind };
        const sameBooth = (row: Slot) => row.boothId === command.boothId;
        const sameSlot = (row: Slot) => sameBooth(row) && (row.deferralKind ?? 'general') === deferralKind;
        const existing = state.deferrals.find(sameSlot);
        if (command.kind === 'save') {
          const configuredLists = readEventPreferences(state.eventPreferences ?? {}).deferralLists;
          if (!configuredLists.some(list => list.id === deferralKind)) {
            return { data: null, error: { code: '22023', message: 'Unknown deferral list.' } };
          }
        }
        if ((existing?.revision ?? null) !== (command.revision ?? null) || (!existing && command.kind !== 'save')) {
          return { data: null, error: { code: 'PT409', message: 'Deferral revision changed.' } };
        }

        if (command.kind === 'save') {
          let sourceRow: FieldDeferral | undefined;
          if (expectedSourceKind !== null) {
            sourceRow = state.deferrals.find(row =>
              sameBooth(row) && (row.deferralKind ?? 'general') === expectedSourceKind && row.revision === expectedSourceRevision);
            if (!sourceRow) {
              return { data: null, error: { code: 'PT409', message: 'Source deferral changed.' } };
            }
          } else if (preserveRecipient) {
            sourceRow = existing ?? state.deferrals.find(sameBooth);
          }
          const task = state.tasks.find(t => t.taskId === command.taskId);
          const prior = state.deferralOutcomes.find(sameSlot);
          const oppositeSlot = (row: Slot) => sameBooth(row) && (row.deferralKind ?? 'general') !== deferralKind;
          const cancelled = state.deferrals.filter(oppositeSlot);
          if (cancelled.length) {
            state.deferrals = state.deferrals.filter(row => !oppositeSlot(row));
            const cancelledKinds = new Set(cancelled.map(row => row.deferralKind ?? 'general'));
            state.deferralOutcomes = state.deferralOutcomes.filter(row => !sameBooth(row) || !cancelledKinds.has(row.deferralKind ?? 'general'));
            const resolvedAt = new Date().toISOString();
            for (const other of cancelled) {
              state.deferralOutcomes.push({
                deferralKind: other.deferralKind ?? 'general', deferralId: other.deferralId,
                revision: nextRevisionString(other.revision),
                taskId: other.taskId, boothId: other.boothId, eventDay: other.eventDay ?? null,
                resolution: 'cancelled', resolvedAt, signingNote: other.signingNote ?? '',
              });
            }
          }
          const existingIdx = state.deferrals.findIndex(sameSlot);
          const prevRev = existing?.revision ?? prior?.revision ?? '0';
          const audience = command.audience ?? { kind: 'self' as const };
          const recipientId = preserveRecipient
            ? (sourceRow?.recipientId ?? existing?.recipientId ?? meta.userId)
            : audience.kind === 'self'
              ? meta.userId
              : audience.kind === 'person'
                ? audience.userId
                : (existing?.recipientId ?? meta.userId);
          const recipientName = rosterById.get(recipientId)?.displayName
            ?? (sourceRow?.recipientId === recipientId ? sourceRow.recipientName : undefined)
            ?? (existing?.recipientId === recipientId ? existing.recipientName : undefined)
            ?? selfMember.displayName;
          const audienceLabel = audience.kind === 'all'
            ? '提醒全员'
            : audience.kind === 'person'
              ? `提醒 ${rosterById.get(audience.userId)?.displayName ?? '队友'}`
              : audience.kind === 'venue'
                ? `提醒 ${meta.venueName}`
                : recipientId === meta.userId
                  ? '仅提醒自己'
                  : recipientName;
          const row: FieldDeferral = {
            deferralKind,
            deferralId: existing?.deferralId ?? prior?.deferralId ?? generateUuid(),
            taskId: command.taskId,
            boothId: command.boothId,
            eventDay: command.eventDay,
            dueAt: command.dueAt,
            leadMinutes: command.leadMinutes,
            messageTemplate: command.messageTemplate,
            signingNote: command.signingNote,
            audience,
            recipientId,
            recipientName,
            audienceLabel,
            notifyMe: audience.kind === 'all'
              || (audience.kind === 'person' ? audience.userId === meta.userId : audience.kind === 'venue' ? true : recipientId === meta.userId),
            boothCode: task?.boothCode ?? 'A-01a',
            itemName: task?.itemName ?? '演练商品',
            revision: nextRevisionString(prevRev),
            canEdit: true,
          };
          if (existingIdx >= 0) state.deferrals[existingIdx] = row;
          else state.deferrals.push(row);
          state.deferralOutcomes = state.deferralOutcomes.filter(outcome => !sameSlot(outcome));
          return commitDeferral();
        }

        if (command.kind === 'resolve' || command.kind === 'resolve_complete') {
          if (command.kind === 'resolve_complete' && command.taskVersions) {
            const productless = unrecordedRows(Object.keys(command.taskVersions)).every(row => !row.itemName.trim());
            for (const taskId of Object.keys(command.taskVersions)) {
              const ts = state.taskStates.find(s => s.taskId === taskId);
              if (!ts) continue;
              const alreadyRecorded = Boolean(ts.purchase || ts.boothPurchase?.pendingAllocation || ts.resultStatus !== 'not_recorded');
              if (!productless && !alreadyRecorded && ts.provisional === 'partial' && typeof ts.boothProductEdit?.quantity !== 'number') {
                return {
                  data: null,
                  error: { code: 'SR101', message: 'Partial quantity required before completing deferred booth.' },
                };
              }
            }
          }
          state.deferrals = state.deferrals.filter(row => !sameSlot(row));
          state.deferralOutcomes = state.deferralOutcomes.filter(row => !sameSlot(row));
          state.deferralOutcomes.push({
            deferralKind,
            deferralId: existing?.deferralId,
            revision: nextRevisionString(command.revision),
            taskId: command.taskId,
            boothId: command.boothId,
            eventDay: command.eventDay,
            resolution: command.resolution,
            resolvedAt: new Date().toISOString(),
            signingNote: existing?.signingNote ?? '',
          });
          if (command.kind === 'resolve_complete' && command.taskVersions) {
            const now = new Date().toISOString();
            for (const [taskId, version] of Object.entries(command.taskVersions)) {
              const ts = state.taskStates.find(s => s.taskId === taskId);
              const task = state.tasks.find(t => t.taskId === taskId);
              if (!ts || !task) continue;
              ts.version = nextRevisionString(version);
              ts.executionStatus = 'done';
              const alreadyRecorded = Boolean(ts.purchase || ts.boothPurchase?.pendingAllocation || ts.resultStatus !== 'not_recorded');
              if (!alreadyRecorded) {
                if (ts.provisional === 'unavailable') {
                  ts.resultStatus = 'unavailable';
                  ts.provisional = null;
                  ts.purchase = {
                    id: generateUuid(),
                    quantity: 0,
                    unitPriceMinor: null,
                    amountMinor: 0,
                    note: existing?.signingNote ?? '',
                    resultStatus: 'unavailable',
                    recordedBy: meta.userId,
                    recordedAt: now,
                  };
                } else {
                  const price = ts.boothProductEdit?.actualUnitPriceMinor === undefined ? suggestedPurchasePrice(task) ?? null : ts.boothProductEdit.actualUnitPriceMinor;
                  const qty = typeof ts.boothProductEdit?.quantity === 'number'
                    ? ts.boothProductEdit.quantity
                    : task.quantityRequested;
                  const status = qty === 0 ? 'unavailable' : ts.provisional === 'partial' || qty < task.quantityRequested ? 'partial' : 'purchased';
                  ts.resultStatus = status;
                  ts.provisional = null;
                  ts.purchase = {
                    id: generateUuid(),
                    quantity: qty,
                    unitPriceMinor: qty === 0 ? null : price,
                    amountMinor: qty === 0 ? 0 : price !== null ? price * qty : null,
                    note: existing?.signingNote ?? '',
                    resultStatus: status,
                    recordedBy: meta.userId,
                    recordedAt: now,
                  };
                }
              }
              task.taskVersion = ts.version;
              task.executionStatus = ts.executionStatus;
              task.resultStatus = ts.resultStatus;
            }
            bumpFieldData('deferral_resolve_complete');
          }
          return commitDeferral();
        }

        return { data: buildDeferralSnapshot(), error: null };
      }

      case 'list_field_routes': {
        const eventDay = (args.p_event_day as string | null | undefined) ?? null;
        const mapIdsForDay = new Set(
          meta.halls.filter(h => !eventDay || h.eventDay === eventDay).map(h => h.mapId),
        );
        const routes = state.routes.filter(r => mapIdsForDay.has(r.mapId));
        return {
          data: {
            routes: clone(routes),
            canManageRouteVisibility: true,
            canDeleteRoutes: true,
            isTeamAdmin: true,
            personalDefaultStyle: clone(state.routeArrowStyle),
          },
          error: null,
        };
      }

      case 'save_field_route': {
        const routeId = String(args.p_route_id ?? generateUuid());
        const mapId = String(args.p_event_map_id ?? meta.halls[0].mapId);
        const routeName = String(args.p_name ?? '演练路线').trim() || '演练路线';
        const rawStops = Array.isArray(args.p_stops)
          ? (args.p_stops as { mapId: string; boothId: string; boothCode: string }[])
          : [];
        const style = (args.p_style ?? state.routeArrowStyle) as FieldRouteArrowStyle;
        const visibility = args.p_visibility === 'private' ? 'private' : 'shared';
        const usePersonalStyle = args.p_use_personal_style === true;
        const now = new Date().toISOString();
        const existingIdx = state.routes.findIndex(r => r.id === routeId);
        const prev = existingIdx >= 0 ? state.routes[existingIdx] : undefined;
        const saved: FieldSavedRoute = {
          id: routeId,
          mapId,
          name: routeName,
          stops: rawStops.map(s => ({ mapId: s.mapId, boothId: s.boothId, boothCode: s.boothCode, visited: false })),
          style: clone(style),
          visibility,
          ownerUserId: prev?.ownerUserId ?? meta.userId,
          ownerName: prev?.ownerName ?? selfMember.displayName,
          version: prev?.version ? nextRevisionString(prev.version) : '1',
          usePersonalStyle,
          createdBy: prev?.createdBy ?? meta.userId,
          updatedBy: meta.userId,
          createdAt: prev?.createdAt ?? now,
          updatedAt: now,
        };
        if (existingIdx >= 0) state.routes[existingIdx] = saved;
        else state.routes.push(saved);
        bumpRoutes();
        persist();
        return { data: { route: clone(saved) }, error: null };
      }

      case 'delete_field_route': {
        const routeId = String(args.p_route_id ?? '');
        state.routes = state.routes.filter(r => r.id !== routeId);
        bumpRoutes();
        persist();
        return { data: { deletedRouteId: routeId }, error: null };
      }

      case 'set_field_route_personal_style': {
        const routeId = String(args.p_route_id ?? '');
        const usePersonalStyle = args.p_use_personal_style === true;
        const route = state.routes.find(r => r.id === routeId);
        if (route) route.usePersonalStyle = usePersonalStyle;
        bumpRoutes();
        persist();
        return { data: { routeId, usePersonalStyle }, error: null };
      }

      case 'migrate_local_field_routes': {
        return { data: { migratedCount: 0 }, error: null };
      }

      case 'get_user_field_route_style_default': {
        return { data: { style: clone(state.routeArrowStyle) }, error: null };
      }

      case 'set_user_field_route_style_default': {
        if (args.p_style && typeof args.p_style === 'object') {
          state.routeArrowStyle = clone(args.p_style as FieldRouteArrowStyle);
          persist();
        }
        return { data: { style: clone(state.routeArrowStyle) }, error: null };
      }

      case 'field_reconciliation_report': {
        const eventDay = (args.p_event_day as string | null | undefined) ?? null;
        return { data: buildReconciliationReport(eventDay), error: null };
      }

      case 'field_reconciliation_command': {
        const command = args.p_command as ReconciliationCommand | undefined;
        if (!command) return { data: null, error: { code: '22023', message: 'Missing reconciliation command.' } };
        const now = new Date().toISOString();
        const prev = state.reconciliation[command.taskId];
        const nextRev = nextRevisionString(prev?.reviewRevision ?? '0');

        const expense = (state.boothExpenses ?? []).find(e => e.receiptId === command.taskId);
        if (expense) {
          if (command.type === 'confirm') {
            if (prev?.proposal) {
              const correctedAmount = prev.proposal.amountMinor !== null ? Number(prev.proposal.amountMinor) : null;
              expense.amountMinor = correctedAmount;
              expense.note = prev.proposal.note;
              for (const taskState of state.taskStates) {
                if (taskState.boothPurchase?.id === expense.receiptId) {
                  taskState.boothPurchase.amountMinor = correctedAmount;
                  taskState.boothPurchase.boothExpenseMinor = correctedAmount;
                  taskState.boothPurchase.note = prev.proposal.note;
                }
              }
            }
            state.reconciliation[command.taskId] = {
              recorderId: meta.userId,
              recorderName: selfMember.displayName,
              reconciledAt: now,
              reviewRevision: nextRev,
              proposal: null,
            };
          } else if (command.type === 'propose') {
            const amountMinor = command.unitPriceMinor !== null ? String(command.unitPriceMinor) : null;
            state.reconciliation[command.taskId] = {
              recorderId: prev?.recorderId ?? null,
              recorderName: prev?.recorderName ?? null,
              reconciledAt: prev?.reconciledAt ?? null,
              reviewRevision: nextRev,
              proposal: {
                quantity: 1,
                unitPriceMinor: command.unitPriceMinor,
                amountMinor,
                resultStatus: 'purchased',
                note: command.note,
                actorName: selfMember.displayName,
                proposedAt: now,
              },
            };
          }
          bumpFieldData('field_reconciliation');
          persist();
          return { data: { revision: String(state.revision) }, error: null };
        }

        const ts = state.taskStates.find(s => s.taskId === command.taskId);
        const task = state.tasks.find(t => t.taskId === command.taskId);
        if (!ts || !task) return { data: null, error: { code: '22023', message: 'Task not found.' } };
        if (!ts.purchase || (ts.boothPurchase?.memberPendingAllocation ?? ts.boothPurchase?.pendingAllocation)) {
          return { data: null, error: { code: '23514', message: 'Allocate the purchase before reconciliation.' } };
        }

        if (command.type === 'confirm') {
          if (prev?.proposal && ts.purchase) {
            ts.purchase.quantity = prev.proposal.quantity;
            ts.purchase.unitPriceMinor = prev.proposal.unitPriceMinor;
            ts.purchase.amountMinor = prev.proposal.amountMinor !== null ? Number(prev.proposal.amountMinor) : null;
            ts.purchase.resultStatus = prev.proposal.resultStatus;
            ts.purchase.note = prev.proposal.note;
            ts.resultStatus = prev.proposal.resultStatus;
            task.resultStatus = prev.proposal.resultStatus;
          }
          state.reconciliation[command.taskId] = {
            recorderId: meta.userId,
            recorderName: selfMember.displayName,
            reconciledAt: now,
            reviewRevision: nextRev,
            proposal: null,
          };
        } else if (command.type === 'propose') {
          const previous = prev?.proposal ?? ts.purchase;
          const resultStatus = correctionStatus(command, task.quantityRequested, previous);
          const amountMinor = command.quantity === 0
            ? '0'
            : command.unitPriceMinor !== null
              ? String(command.quantity * command.unitPriceMinor)
              : null;
          state.reconciliation[command.taskId] = {
            recorderId: prev?.recorderId ?? null,
            recorderName: prev?.recorderName ?? null,
            reconciledAt: prev?.reconciledAt ?? null,
            reviewRevision: nextRev,
            proposal: {
              quantity: command.quantity,
              unitPriceMinor: command.unitPriceMinor,
              amountMinor,
              resultStatus,
              note: command.note,
              actorName: selfMember.displayName,
              proposedAt: now,
            },
          };
        }
        bumpFieldData('field_reconciliation');
        persist();
        return { data: { revision: String(state.revision) }, error: null };
      }

      case 'field_formal_settlement_report': {
        const day = (args.p_event_day as string | null | undefined) ?? null;
        const versionId = (args.p_version_id as string | null | undefined) ?? null;
        return { data: buildFormalReport(day, versionId), error: null };
      }

      case 'field_formal_settlement_command': {
        const command = args.p_command as FormalCommand | undefined;
        if (!command) return { data: null, error: { code: '22023', message: 'Missing formal command.' } };
        const now = new Date().toISOString();
        if (command.type === 'freeze') {
          const report = buildReconciliationReport(command.day);
          if (report.lines.some(line => line.boothPricing?.pendingAllocation || line.actualMinor === null
            || (!line.unallocatedItemId && (!line.recorderId || line.proposal)))) {
            return { data: null, error: { code: '23514', message: 'Resolve all pending, unpriced and unconfirmed lines before freezing.' } };
          }
          let planned = 0n;
          let actual = 0n;
          let allPlanned = true;
          for (const line of report.lines) {
            if (line.plannedMinor !== null) planned += BigInt(line.plannedMinor);
            else allPlanned = false;
            if (line.actualMinor !== null) actual += BigInt(line.actualMinor);
          }
          const prevVersions = state.formalVersions.filter(v => v.day === command.day);
          const versionId = generateUuid();
          state.formalVersions.push({
            id: versionId,
            version: prevVersions.length + 1,
            day: command.day,
            kind: 'freeze',
            createdAt: now,
            createdByName: selfMember.displayName,
            reason: null,
            previousId: prevVersions.at(-1)?.id ?? null,
            plannedMinor: allPlanned ? planned.toString() : null,
            actualMinor: actual.toString(),
            correctionMinor: allPlanned ? (actual - planned).toString() : null,
            eventName: meta.eventName,
            lines: report.lines,
            adjustments: [],
          });
          if (!state.frozenDays.includes(command.day)) state.frozenDays.push(command.day);
          for (const task of state.tasks) {
            if ((task.eventDay ?? null) === command.day) {
              const ts = state.taskStates.find(s => s.taskId === task.taskId);
              if (ts) ts.settlementFrozen = true;
            }
          }
          bumpFieldData('formal_freeze');
          persist();
          return { data: { revision: String(state.revision), versionId }, error: null };
        }

        if (command.type === 'propose' || command.type === 'propose_transfer') {
          const baseVersion = state.formalVersions.find(v => v.id === command.baseVersionId && v.day === command.day);
          const targetLine = baseVersion?.lines.find(line => line.taskId === command.taskId);
          if (!baseVersion || !targetLine) {
            return { data: null, error: { code: '22023', message: 'Formal settlement version or task not found.' } };
          }
          if (state.formalProposals.some(p => p.status === 'pending' && p.taskId === command.taskId && p.day === command.day)) {
            return { data: null, error: { code: '23505', message: 'Pending proposal already exists for this task.' } };
          }
          if (command.type === 'propose_transfer' && command.targetDay === command.day) {
            return { data: null, error: { code: '22023', message: 'Target day must differ from source day.' } };
          }
          const prevActual = BigInt(targetLine.actualMinor ?? '0');
          const nextQuantity = command.type === 'propose' ? (command.cancelled ? 0 : command.quantity) : (targetLine.quantity ?? 0);
          const nextUnitPrice = command.type === 'propose' ? (command.cancelled || nextQuantity === 0 ? null : command.unitPriceMinor) : targetLine.unitPriceMinor;
          const nextResult: ReconciliationLine['resultStatus'] = command.type === 'propose'
            ? correctionStatus({ ...command, quantity: nextQuantity }, targetLine.quantityRequested, targetLine)
            : targetLine.resultStatus;
          if (command.type === 'propose' && !command.cancelled && nextQuantity > 0 && nextUnitPrice === null) {
            return { data: null, error: { code: '22023', message: 'Unit price is required for a formal correction.' } };
          }
          const nextActual = command.type === 'propose_transfer'
            ? 0n
            : (nextQuantity === 0 || nextUnitPrice === null ? 0n : BigInt(nextQuantity) * BigInt(nextUnitPrice));
          const proposalId = generateUuid();
          const proposal: FormalProposal = {
            id: proposalId,
            day: command.day,
            taskId: command.taskId,
            baseVersionId: command.baseVersionId,
            kind: command.type === 'propose_transfer' ? 'transfer' : 'correction',
            reason: command.reason,
            createdAt: now,
            createdByName: selfMember.displayName,
            quantity: nextQuantity,
            unitPriceMinor: nextUnitPrice,
            resultStatus: nextResult,
            previousActualMinor: prevActual.toString(),
            nextActualMinor: nextActual.toString(),
            deltaMinor: (nextActual - prevActual).toString(),
            previousBoothCode: targetLine.boothCode,
            nextBoothCode: command.boothCode ?? targetLine.boothCode,
            ...(command.type === 'propose_transfer' ? { targetDay: command.targetDay } : {}),
            status: 'pending',
          };
          state.formalProposals.push(proposal);
          bumpFieldData(`formal_${command.type}`);
          persist();
          return { data: { revision: String(state.revision), proposalId }, error: null };
        }

        if (command.type === 'reject') {
          const idx = state.formalProposals.findIndex(p => p.id === command.proposalId);
          if (idx < 0) return { data: null, error: { code: '40001', message: 'Proposal not found.' } };
          state.formalProposals.splice(idx, 1);
          bumpFieldData('formal_reject');
          persist();
          return { data: { revision: String(state.revision) }, error: null };
        }

        if (command.type === 'approve') {
          const idx = state.formalProposals.findIndex(p => p.id === command.proposalId && p.status === 'pending');
          if (idx < 0) return { data: null, error: { code: '40001', message: 'Proposal no longer pending.' } };
          const proposal = state.formalProposals[idx];
          const dayVersions = state.formalVersions.filter(v => v.day === proposal.day).sort((a, b) => a.version - b.version);
          const latest = dayVersions.at(-1);
          if (!latest || latest.id !== proposal.baseVersionId) {
            proposal.status = 'stale';
            persist();
            return { data: null, error: { code: '40001', message: 'Base version changed before approval.' } };
          }

          const task = state.tasks.find(t => t.taskId === proposal.taskId);
          const ts = state.taskStates.find(s => s.taskId === proposal.taskId);
          if (task && ts) {
            if (proposal.kind === 'transfer' && proposal.targetDay) {
              task.eventDay = proposal.targetDay;
              if (proposal.nextBoothCode) task.boothCode = proposal.nextBoothCode;
            } else {
              if (proposal.nextBoothCode) task.boothCode = proposal.nextBoothCode;
              const nextStatus = proposal.resultStatus ?? 'purchased';
              ts.resultStatus = nextStatus;
              ts.executionStatus = 'done';
              ts.purchase = {
                id: ts.purchase?.id ?? generateUuid(),
                quantity: proposal.quantity,
                unitPriceMinor: proposal.unitPriceMinor,
                amountMinor: Number(proposal.nextActualMinor),
                note: proposal.reason,
                resultStatus: nextStatus,
                recordedBy: ts.purchase?.recordedBy ?? meta.userId,
                recordedAt: ts.purchase?.recordedAt ?? now,
              };
              task.resultStatus = nextStatus;
            }
            ts.version = nextRevisionString(ts.version);
            task.taskVersion = ts.version;
          }

          const updatedLines: ReconciliationLine[] = proposal.kind === 'transfer'
            ? latest.lines.filter(line => line.taskId !== proposal.taskId)
            : latest.lines.map(line => {
                if (line.taskId !== proposal.taskId) return line;
                const planned = line.plannedMinor !== null ? BigInt(line.plannedMinor) : null;
                const actual = BigInt(proposal.nextActualMinor);
                return {
                  ...line,
                  boothCode: proposal.nextBoothCode ?? line.boothCode,
                  quantity: proposal.quantity,
                  unitPriceMinor: proposal.unitPriceMinor,
                  actualMinor: actual.toString(),
                  correctionMinor: planned !== null ? (actual - planned).toString() : null,
                  resultStatus: proposal.resultStatus,
                  note: proposal.reason,
                  originalQuantity: line.originalQuantity ?? line.quantity,
                  originalUnitPriceMinor: line.originalUnitPriceMinor ?? line.unitPriceMinor,
                  originalActualMinor: line.originalActualMinor ?? line.actualMinor,
                  originalResultStatus: line.originalResultStatus ?? line.resultStatus,
                };
              });

          let plannedTotal = 0n;
          let actualTotal = 0n;
          let allPlanned = true;
          for (const line of updatedLines) {
            if (line.plannedMinor !== null) plannedTotal += BigInt(line.plannedMinor);
            else allPlanned = false;
            if (line.actualMinor !== null) actualTotal += BigInt(line.actualMinor);
          }

          const versionId = generateUuid();
          const transferId = proposal.kind === 'transfer' ? generateUuid() : undefined;
          state.formalVersions.push({
            id: versionId,
            version: latest.version + 1,
            day: proposal.day,
            kind: proposal.kind,
            createdAt: now,
            createdByName: selfMember.displayName,
            reason: proposal.reason,
            previousId: latest.id,
            plannedMinor: allPlanned ? plannedTotal.toString() : null,
            actualMinor: actualTotal.toString(),
            correctionMinor: allPlanned ? (actualTotal - plannedTotal).toString() : null,
            eventName: meta.eventName,
            lines: updatedLines,
            adjustments: [{
              taskId: proposal.taskId,
              kind: proposal.kind === 'transfer' ? 'transfer_out' : 'correction',
              previousActualMinor: proposal.previousActualMinor,
              nextActualMinor: proposal.nextActualMinor,
              deltaMinor: proposal.deltaMinor,
              previousBoothCode: proposal.previousBoothCode,
              nextBoothCode: proposal.nextBoothCode,
              ...(proposal.kind === 'transfer' ? { sourceDay: proposal.day, targetDay: proposal.targetDay, transferId } : {}),
            }],
          });

          state.formalProposals.splice(idx, 1);
          for (const other of state.formalProposals) {
            if (other.day === proposal.day && other.baseVersionId === latest.id && other.status === 'pending') {
              other.status = 'stale';
            }
          }
          bumpFieldData('formal_approve');
          persist();
          return { data: { revision: String(state.revision), versionId }, error: null };
        }

        return { data: null, error: { code: '22023', message: 'Unsupported formal settlement command.' } };
      }

      case 'list_field_task_activity': {
        const kind = (args.p_kind as TaskActivityKind | null | undefined) ?? null;
        const eventDay = (args.p_event_day as string | null | undefined) ?? null;
        const entries = state.activityLog.filter(entry => {
          if (kind && entry.kind !== kind) return false;
          if (eventDay && entry.tasks.length && !entry.tasks.some(t => !t.eventDay || t.eventDay === eventDay)) {
            return false;
          }
          return true;
        });
        return { data: { entries: clone(entries), nextBefore: null }, error: null };
      }

      case 'task_entry_catalog_sparse':
      case 'get_event_map_booth_dictionary':
      case 'task_entry_booth_meta': {
        if (args.p_team_id !== meta.teamId || args.p_event_id !== meta.eventId) {
          return { data: null, error: { code: '42501', message: 'This activity is unavailable.' } };
        }
        if (name === 'task_entry_catalog_sparse') return { data: buildSparseCatalog(), error: null };
        if (name === 'get_event_map_booth_dictionary') {
          if (!Array.isArray(args.p_map_ids) || args.p_map_ids.some(id => !hallByMapId.has(id))) {
            return { data: null, error: { code: '42501', message: 'Map is unavailable.' } };
          }
          const data = [...new Set<string>(args.p_map_ids)].map(mapId => {
            const hall = hallByMapId.get(mapId)!;
            return { mapId, templateVersionId: hall.templateVersionId,
              booths: publishedUnits(hall).map(u => [u.id, u.code, u.prefix, u.number, u.suffix, u.cellId]) };
          });
          return { data, error: null };
        }
        const requested = String(args.p_booth_id);
        const id = state.tasks.find(t => t.eventBoothId === requested && t.joinedBoothIds)?.joinedBoothIds?.[0] ?? state.retainedBooths?.[requested]?.boothIds?.[0] ?? requested;
        const target = units.get(id);
        if (!target) return { data: null, error: { code: '42501', message: 'Booth is unavailable.' } };
        const booth = { ...physical(target.unit), ...boothRows(id).metadata(id) };
        return { data: { revision: String(state.revision), day: target.hall.eventDay,
          mapId: target.hall.mapId, booth: clone(booth), crossDayBooths: clone(crossDayCandidates(id, requested !== id)),
          crossDayJoinedBooths: clone(crossDayCandidates(id, true)) }, error: null };
      }

      case 'task_entry_catalog': {
        return { data: buildTaskEntryCatalog(), error: null };
      }

      case 'task_entry_add': {
        type RehearsalEntryItem = {
          taskId: string;
          name: string;
          referenceUnitPriceMinor: number | null;
          quantity: number;
          maxUnitPriceMinor: number | null;
          images: string[];
          orderNote?: { text: string; images: string[] };
        };
        type RehearsalEntryCustomer = {
          demandId?: string | null;
          customerName: string;
          customerId?: string | null;
          anchorTaskId?: string | null;
          priority?: DemandPriority;
          orderNote?: { text: string; images: string[] } | null;
          items: RehearsalEntryItem[];
        };
        const command = args.p_command as {
          syncBoothToEventDays?: string[];
          boothId: string;
          joinedBoothId?: string;
          boothName?: string;
          boothInfoUrl?: string | null;
          customerName?: string;
          customerId?: string;
          anchorTaskId?: string;
          priority?: DemandPriority;
          boothNote?: { text: string; images: string[] };
          orderNote?: { text: string; images: string[] };
          items?: RehearsalEntryItem[];
          customers?: RehearsalEntryCustomer[];
        };
        const opId = typeof args.p_operation_id === 'string' ? args.p_operation_id : '';
        const opKey = opId ? `task_entry_add:${opId}` : '';
        const payloadSig = JSON.stringify(command ?? null);
        if (opKey && Object.hasOwn(state.appliedOps, opKey)) {
          const cached = state.appliedOps[opKey] as { sig?: string; response?: unknown };
          if (cached?.sig !== payloadSig) {
            return { data: null, error: { code: '23505', message: 'This operation identifier has already been used.' } };
          }
          return { data: clone(cached.response), error: null };
        }
        const required = state.eventPreferences?.requireTaskProducts !== false;
        const isMulti = Boolean(command && Object.hasOwn(command, 'customers'));
        if (!command) {
          return { data: null, error: { code: '22023', message: 'Invalid task entry payload.' } };
        }
        const validateItemList = (list: RehearsalEntryItem[] | undefined): boolean => {
          if (!Array.isArray(list) || list.length > 50 || (required && !list.length)) return false;
          return !list.some(item => typeof item?.name !== 'string'
            || (!item.name.trim() && (required || list.length > 1))
            || ((item.name.trim() || item.quantity !== undefined)
              && (!Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 1000000)));
        };

        let normalizedCustomers: {
          demandId: string;
          customerId: string;
          customerName: string;
          priority: DemandPriority;
          items: RehearsalEntryItem[];
        }[];

        if (isMulti) {
          const legacyKeys = ['customerName', 'customerId', 'anchorTaskId', 'priority', 'items', 'orderNote'] as const;
          if (legacyKeys.some(key => Object.hasOwn(command, key))
            || !Array.isArray(command.customers)
            || command.customers.length < 1
            || command.customers.length > 50) {
            return { data: null, error: { code: '22023', message: 'Invalid multi-customer task entry payload.' } };
          }
          const seenDemandIds = new Set<string>();
          const seenTaskIds = new Set<string>();
          let totalTaskCount = 0;
          normalizedCustomers = [];
          for (const entry of command.customers) {
            if (!entry || typeof entry !== 'object' || typeof entry.customerName !== 'string') {
              return { data: null, error: { code: '22023', message: 'Invalid multi-customer entry.' } };
            }
            const trimmedName = entry.customerName.trim();
            if (!trimmedName || !validateItemList(entry.items)) {
              return { data: null, error: { code: '22023', message: 'Invalid multi-customer items.' } };
            }
            totalTaskCount += Math.max(entry.items.length, 1);
            if (totalTaskCount > 100) {
              return { data: null, error: { code: '22023', message: 'Enter at most one hundred tasks per batch.' } };
            }
            const demandId = (typeof entry.demandId === 'string' && entry.demandId) ? entry.demandId : generateUuid();
            if (seenDemandIds.has(demandId)) {
              return { data: null, error: { code: '22023', message: 'Each demand needs its own ID.' } };
            }
            seenDemandIds.add(demandId);
            const items: RehearsalEntryItem[] = entry.items.length
              ? entry.items.map((item, idx) => ({
                ...item,
                ...(idx === 0 && !item.name.trim() && entry.items.length === 1 && !item.orderNote && entry.orderNote
                  ? { orderNote: entry.orderNote }
                  : {}),
              }))
              : [{
                taskId: generateUuid(),
                name: '',
                quantity: 1,
                referenceUnitPriceMinor: null,
                maxUnitPriceMinor: null,
                images: [],
                ...(entry.orderNote ? { orderNote: entry.orderNote } : {}),
              }];
            for (const item of items) {
              const tid = item.taskId || generateUuid();
              if (seenTaskIds.has(tid)) {
                return { data: null, error: { code: '22023', message: 'Each product needs its own task ID.' } };
              }
              seenTaskIds.add(tid);
              item.taskId = tid;
            }
            const customerId = (typeof entry.customerId === 'string' && entry.customerId)
              || generateUuid();
            normalizedCustomers.push({
              demandId,
              customerId,
              customerName: trimmedName,
              priority: entry.priority ?? 'normal',
              items,
            });
          }
        } else {
          if (!validateItemList(command.items)) {
            return { data: null, error: { code: '22023', message: 'Invalid task entry payload.' } };
          }
          const items = command.items!.length ? command.items! : [{ taskId: generateUuid(), name: '', quantity: 1,
            referenceUnitPriceMinor: null, maxUnitPriceMinor: null, images: [], orderNote: command.orderNote }];
          normalizedCustomers = [{
            demandId: opId || generateUuid(),
            customerId: command.customerId || generateUuid(),
            customerName: command.customerName || '临时客户',
            priority: command.priority ?? 'normal',
            items,
          }];
        }

        const joined = state.tasks.find(row => row.eventBoothId === command.boothId)?.joinedBoothIds;
        const target = units.get(joined?.[0] ?? command.boothId);
        if (!target) return { data: null, error: { code: '42501', message: 'Booth is unavailable.' } };
        const { unit, hall: targetHall } = target;
        let boothCode = unit.code;
        let eventBoothId = command.boothId;
        let joinedBoothIds: [string, string] | undefined;
        let joinedBoothCodes: [string, string] | undefined;
        const physicalInfo = boothRows(unit.id).metadata(unit.id, false);
        const partnerId = command.joinedBoothId ?? joined?.[1];
        if (partnerId) {
          const partner = units.get(partnerId);
          if (!partner || partner.hall !== targetHall || partner.unit.id === unit.id || partner.unit.cellId !== unit.cellId) {
            return { data: null, error: { code: '22023', message: 'Invalid booth pair.' } };
          }
          const pair = [unit, partner.unit].sort((a, b) => a.number - b.number || a.suffix.localeCompare(b.suffix));
          boothCode = formatJoinedBoothCode(pair[0], pair[1]);
          joinedBoothIds = [pair[0].id, pair[1].id];
          joinedBoothCodes = [pair[0].code, pair[1].code];
          eventBoothId = physicalInfo.joinedBooth?.id ?? generateUuid();
        }
        const previous = joinedBoothIds ? physicalInfo.joinedBooth : physicalInfo;
        const addedImages = [...new Set(command.boothNote?.images ?? [])].filter(path =>
          !previous?.catalogImages?.some(image => image.path === path)).map((path, i) => ({ path, url: '', alt: `品书图 ${i + 1}` }));
        const boothInfoUrl = command.boothInfoUrl === undefined ? previous?.boothInfoUrl ?? null : command.boothInfoUrl;
        const shared = {
          boothName: command.boothName ?? previous?.boothName ?? null, boothInfoUrl, boothURL: boothInfoUrl,
          catalogImages: [...(previous?.catalogImages ?? []), ...addedImages],
          boothTaskNote: command.boothNote ? {
            text: command.boothNote.text, images: [...(previous?.note?.images ?? []), ...addedImages],
            version: nextRevisionString(previous?.note?.version ?? '0'),
          } : previous?.note,
        };
        for (const row of state.tasks) if (row.eventBoothId === eventBoothId) Object.assign(row, shared);
        const createdIds: string[] = [];
        const customerTaskIds: { customerId: string; demandId: string; taskIds: string[] }[] = [];
        for (const entry of normalizedCustomers) {
          const perCustomerTaskIds: string[] = [];
          for (const item of entry.items) {
            const taskId = item.taskId || generateUuid();
            createdIds.push(taskId);
            perCustomerTaskIds.push(taskId);
            state.tasks.push({
              taskId,
              taskVersion: '1',
              requestId: generateUuid(),
              eventMapId: targetHall.mapId,
              eventBoothId,
              ...(joinedBoothIds ? { joinedBoothIds, joinedBoothCodes } : {}),
              day: meta.eventDays.indexOf(targetHall.eventDay) + 1,
              eventDay: targetHall.eventDay,
              venueName: targetHall.venueName,
              hallName: targetHall.hallName,
              boothCode,
              ...shared,
              boothIsMapped: true,
              sourceType: 'manual',
              customerDemandId: entry.demandId,
              customerRef: 'REHEARSAL-' + (entry.customerName.trim() || '临时客户'),
              customerName: entry.customerName,
              itemName: item.name.trim(),
              quantityRequested: item.quantity ?? 1,
              unitLabel: '件',
              maxUnitPriceMinor: item.maxUnitPriceMinor ?? null,
              referenceUnitPriceMinor: item.referenceUnitPriceMinor ?? null,
              priority: entry.priority,
              productImages: (item.images ?? []).map((path, i) => ({ path, url: '', alt: `商品图 ${i + 1}` })),
              note: item.orderNote?.text || null,
              ...(item.orderNote?.images?.length
                ? { orderNoteImages: item.orderNote.images.map((path, i) => ({ path, url: '', alt: `订单备注图 ${i + 1}` })) }
                : {}),
              boothCustomerNote: null,
              executionStatus: 'assigned',
              resultStatus: 'not_recorded',
            });
            state.taskStates.push({
              taskId,
              version: '1',
              assigneeIds: [meta.userId],
              executionStatus: 'assigned',
              resultStatus: 'not_recorded',
              provisional: null,
              purchase: null,
            });
          }
          customerTaskIds.push({
            customerId: entry.customerId,
            demandId: entry.demandId,
            taskIds: perCustomerTaskIds,
          });
        }
        bumpFieldData('task_entry_add');
        appendActivity('task_entry_add', 'created', createdIds.map(id => ({ taskId: id, boothCode, eventDay: targetHall.eventDay })));
        const payload = {
          taskIds: createdIds,
          ...(isMulti ? { customerTaskIds } : {}),
          revision: String(state.revision),
          ...syncBoothDays(state.tasks.at(-1)!, command.syncBoothToEventDays),
        };
        if (opKey) state.appliedOps[opKey] = { sig: payloadSig, response: clone(payload) };
        return finishBoothWrite(payload);
      }

      case 'task_booth_edit':
      case 'task_booth_edit_with_order_images': {
        const command = args.p_command as {
          syncBoothToEventDays?: string[];
          boothId: string;
          boothName?: string | null;
          boothInfoUrl?: string | null;
          boothNote?: { text: string };
          catalogImages?: string[];
          items?: {
            taskId: string;
            version: string;
            customerName?: string;
            itemName?: string;
            quantityRequested?: number;
            referenceUnitPriceMinor?: number | null;
            maxUnitPriceMinor?: number | null;
            priority?: DemandPriority;
            note?: string | null;
          }[];
        };
        if (state.eventPreferences?.requireTaskProducts !== false && command.items?.some(item =>
          item.itemName !== undefined && !item.itemName.trim() && state.tasks.find(t => t.taskId === item.taskId)?.itemName.trim())) {
          return { data: null, error: { code: '22023', message: 'Enter the product name.' } };
        }
        const updatedTaskIds: string[] = [];
        for (const task of state.tasks) {
          if (task.eventBoothId === command?.boothId) {
            if (command.boothName !== undefined) task.boothName = command.boothName;
            if (command.boothInfoUrl !== undefined) task.boothURL = task.boothInfoUrl = command.boothInfoUrl;
            if (command.catalogImages) {
              const existing = task.catalogImages;
              task.catalogImages = command.catalogImages.map((path, i) =>
                existing?.find(image => (image.path || image.url) === path || fixtureUrls.get(image.url) === path) ?? { path, url: '', alt: `品书图 ${i + 1}` });
            }
            if (command.boothNote || command.catalogImages) {
              task.boothTaskNote = {
                text: command.boothNote?.text ?? task.boothTaskNote?.text ?? '',
                images: (command.catalogImages ? task.catalogImages : task.boothTaskNote?.images) ?? [],
                version: nextRevisionString(task.boothTaskNote?.version ?? '0'),
              };
            }
          }
        }
        for (const item of command?.items ?? []) {
          const task = state.tasks.find(t => t.taskId === item.taskId);
          const ts = state.taskStates.find(s => s.taskId === item.taskId);
          if (!task || !ts) continue;
          if (item.customerName !== undefined) task.customerName = item.customerName;
          if (item.itemName !== undefined) task.itemName = item.itemName.trim();
          if (item.quantityRequested !== undefined) task.quantityRequested = item.quantityRequested;
          if (item.referenceUnitPriceMinor !== undefined) task.referenceUnitPriceMinor = item.referenceUnitPriceMinor;
          if (item.maxUnitPriceMinor !== undefined) task.maxUnitPriceMinor = item.maxUnitPriceMinor;
          if (item.priority !== undefined) task.priority = item.priority;
          if (item.note !== undefined) task.note = item.note;
          ts.version = nextRevisionString(item.version ?? ts.version);
          task.taskVersion = ts.version;
          updatedTaskIds.push(task.taskId);
        }
        const source = state.tasks.find(t => t.eventBoothId === command.boothId);
        bumpFieldData('task_booth_edit');
        if (updatedTaskIds.length) {
          appendActivity('task_booth_edit', 'location', updatedTaskIds.map(id => {
            const edited = state.tasks.find(t => t.taskId === id);
            return { taskId: id, taskLabel: edited?.itemName || '纯摊位任务', boothCode: edited?.boothCode, eventDay: edited?.eventDay ?? undefined };
          }));
        }
        return finishBoothWrite({ revision: String(state.revision), taskIds: updatedTaskIds,
          ...(source && syncBoothDays(source, command.syncBoothToEventDays)) });
      }

      case 'field_task_location_command': {
        const command = args.p_command as {
          type: 'relocate' | 'remove' | 'images' | 'edit';
          items: { taskId: string; version: string }[];
          targetDay?: string | null;
          boothCode?: string;
          boothName?: string;
          boothInfoUrl?: string | null;
          product?: {
            itemName?: string;
            quantityRequested?: number;
            referenceUnitPriceMinor?: number | null;
            maxUnitPriceMinor?: number | null;
          };
          productImages?: string[];
        };
        if (!command) return { data: null, error: { code: '22023', message: 'Missing location command.' } };
        const ids = new Set(command.items.map(i => i.taskId));
        if (command.type === 'remove' || command.type === 'relocate' || command.boothCode) retainBoothMetadata(ids);
        const removedSnapshots = command.type === 'remove'
          ? state.tasks.filter(t => ids.has(t.taskId)).map(t => ({ taskId: t.taskId, taskLabel: t.itemName || '纯摊位任务', boothCode: t.boothCode, eventDay: t.eventDay ?? undefined }))
          : [];
        if (command.type === 'remove') {
          state.tasks = state.tasks.filter(t => !ids.has(t.taskId));
          state.taskStates = state.taskStates.filter(s => !ids.has(s.taskId));
          if (removedSnapshots.length) appendActivity('field_task_remove', 'removed', removedSnapshots);
        } else {
          if (command.product?.itemName !== undefined && !command.product.itemName.trim()
            && state.eventPreferences?.requireTaskProducts !== false
            && command.items.some(item => state.tasks.find(t => t.taskId === item.taskId)?.itemName.trim())) {
            return { data: null, error: { code: '22023', message: 'Enter the product name.' } };
          }
          for (const item of command.items) {
            const task = state.tasks.find(t => t.taskId === item.taskId);
            const ts = state.taskStates.find(s => s.taskId === item.taskId);
            if (!task || !ts) continue;
            if (command.targetDay !== undefined) task.eventDay = command.targetDay;
            if (command.boothCode) {
              task.boothCode = command.boothCode;
              for (const hall of meta.halls) {
                const matched = hall.map.units.find(u => u.code === command.boothCode);
                if (matched) {
                  task.eventMapId = hall.mapId;
                  task.eventBoothId = matched.id;
                  task.hallName = hall.hallName;
                  task.joinedBoothIds = undefined;
                  task.joinedBoothCodes = undefined;
                  break;
                }
              }
            }
            if (command.boothName !== undefined) task.boothName = command.boothName;
            if (command.boothInfoUrl !== undefined) task.boothInfoUrl = command.boothInfoUrl;
            if (command.product) {
              if (command.product.itemName !== undefined) task.itemName = command.product.itemName.trim();
              if (command.product.quantityRequested !== undefined) task.quantityRequested = command.product.quantityRequested;
              if (command.product.referenceUnitPriceMinor !== undefined) task.referenceUnitPriceMinor = command.product.referenceUnitPriceMinor;
              if (command.product.maxUnitPriceMinor !== undefined) task.maxUnitPriceMinor = command.product.maxUnitPriceMinor;
            }
            if (command.productImages) {
              task.productImages = command.productImages.map((val, idx) =>
                val.startsWith('data:')
                  ? { url: val, alt: `商品图 ${idx + 1}` }
                  : { path: val, url: '', alt: `商品图 ${idx + 1}` },
              );
            }
            ts.version = nextRevisionString(item.version ?? ts.version);
            task.taskVersion = ts.version;
          }
        }
        bumpFieldData(`task_location_${command.type}`);
        persist();
        return { data: { revision: String(state.revision), updatedCount: command.items.length }, error: null };
      }

      case 'save_field_product_images': {
        const opId = String(args.p_operation_id ?? generateUuid());
        const boothId = String(args.p_booth_id ?? '');
        const imagesByTask = (args.p_images ?? {}) as Record<string, string[]>;
        for (const [taskId, entries] of Object.entries(imagesByTask)) {
          const task = state.tasks.find(t => t.taskId === taskId);
          const ts = state.taskStates.find(s => s.taskId === taskId);
          if (!task || !ts) continue;
          task.productImages = entries.map((val, idx) =>
            val.startsWith('data:')
              ? { url: val, alt: `商品图 ${idx + 1}` }
              : { path: val, url: '', alt: `商品图 ${idx + 1}` },
          );
          ts.version = nextRevisionString(ts.version);
          task.taskVersion = ts.version;
        }
        bumpFieldData('save_field_product_images');
        persist();
        return { data: { operationId: opId, boothId }, error: null };
      }

      case 'list_team_product_quick_presets': {
        return {
          data: {
            teamId: meta.teamId,
            revision: state.quickPresets.revision,
            canManage: true,
            presets: clone(state.quickPresets.presets),
          },
          error: null,
        };
      }

      case 'save_team_product_quick_presets': {
        const rawPresets = Array.isArray(args.p_presets)
          ? (args.p_presets as { id?: string; shortLabel: string; fillText: string; applyMode: 'overwrite' | 'prefix' | 'suffix' }[])
          : [];
        state.quickPresets = {
          revision: state.quickPresets.revision + 1,
          presets: rawPresets.map((item, idx) => ({
            id: item.id ?? generateUuid(),
            sortOrder: idx,
            shortLabel: item.shortLabel,
            fillText: item.fillText,
            applyMode: item.applyMode,
          })),
        };
        persist();
        return {
          data: {
            teamId: meta.teamId,
            revision: state.quickPresets.revision,
            canManage: true,
            presets: clone(state.quickPresets.presets),
          },
          error: null,
        };
      }

      case 'list_team_customer_presets': {
        if (args.p_team_id !== meta.teamId) {
          return { data: null, error: { code: '42501', message: 'Team customer presets are unavailable.' } };
        }
        const current = state.customerPresets ?? { revision: 0, presets: [] };
        return {
          data: {
            teamId: meta.teamId,
            revision: current.revision,
            canManage: true,
            presets: clone(current.presets),
          },
          error: null,
        };
      }

      case 'save_team_customer_presets': {
        if (args.p_team_id !== meta.teamId) {
          return { data: null, error: { code: '42501', message: 'Only team owners and admins can manage customer presets.' } };
        }
        const current = state.customerPresets ?? { revision: 0, presets: [] };
        const rawPresets = Array.isArray(args.p_presets)
          ? (args.p_presets as { id?: string; displayName?: string }[])
          : null;
        if (!rawPresets) {
          return { data: null, error: { code: '22023', message: 'Invalid customer presets payload.' } };
        }
        if (rawPresets.length > 200) {
          return { data: null, error: { code: '23514', message: 'A team can have up to 200 customer presets.' } };
        }
        const opId = typeof args.p_operation_id === 'string' ? args.p_operation_id : '';
        const opKey = opId ? `save_team_customer_presets:${opId}` : '';
        const payloadSig = JSON.stringify({
          expectedRevision: args.p_expected_revision,
          presets: rawPresets.map(item => ({
            id: typeof item?.id === 'string' ? item.id : null,
            displayName: typeof item?.displayName === 'string' ? item.displayName.trim() : null,
          })),
        });
        if (opKey && Object.hasOwn(state.appliedOps, opKey)) {
          const cached = state.appliedOps[opKey] as { sig?: string; response?: unknown };
          if (cached?.sig !== payloadSig) {
            return { data: null, error: { code: '23505', message: 'This operation identifier has already been used.' } };
          }
          return { data: clone(cached.response), error: null };
        }
        if (typeof args.p_expected_revision !== 'number' || args.p_expected_revision !== current.revision) {
          return { data: null, error: { code: 'PT409', message: 'Team customer presets changed. Refresh before saving.' } };
        }
        const byId = new Map(current.presets.map(item => [item.id, item]));
        const seenNames = new Set<string>();
        const seenIds = new Set<string>();
        const now = new Date().toISOString();
        const nextPresets: { id: string; displayName: string; sortOrder: number; createdAt: string; updatedAt: string }[] = [];
        for (let idx = 0; idx < rawPresets.length; idx++) {
          const item = rawPresets[idx];
          const trimmed = typeof item?.displayName === 'string' ? item.displayName.trim() : '';
          if (!trimmed || trimmed.length > 200 || /[\u0000-\u001F\u007F-\u009F]/u.test(trimmed)) {
            return { data: null, error: { code: '22023', message: 'Invalid customer preset name.' } };
          }
          if (item.id !== undefined && item.id !== null) {
            if (typeof item.id !== 'string' || seenIds.has(item.id.toLowerCase())) {
              return { data: null, error: { code: '22023', message: 'Duplicate customer preset ID.' } };
            }
            seenIds.add(item.id.toLowerCase());
          }
          const key = trimmed.toLowerCase();
          if (seenNames.has(key)) {
            return { data: null, error: { code: '23505', message: 'Duplicate customer preset name in list.' } };
          }
          seenNames.add(key);
          const existing = item.id ? byId.get(item.id) : undefined;
          nextPresets.push({
            id: existing?.id ?? generateUuid(),
            displayName: trimmed,
            sortOrder: idx,
            createdAt: existing?.createdAt ?? now,
            updatedAt: now,
          });
        }
        state.customerPresets = { revision: current.revision + 1, presets: nextPresets };
        const response = {
          teamId: meta.teamId,
          revision: state.customerPresets.revision,
          canManage: true,
          presets: clone(state.customerPresets.presets),
        };
        if (opKey) state.appliedOps[opKey] = { sig: payloadSig, response: clone(response) };
        persist();
        return { data: response, error: null };
      }

      case 'field_push_browser': {
        return {
          data: { publicKey: null, subscribed: false, subscriptionId: null },
          error: null,
        };
      }

      case 'list_event_maps_ordered': {
        if (args.p_team_id !== meta.teamId || args.p_event_id !== meta.eventId) {
          return { data: null, error: { code: '42501', message: 'This activity is unavailable.' } };
        }
        return { data: clone(meta.maps), error: null };
      }

      case 'list_activity_map_venues': {
        if (args.p_team_id !== meta.teamId || args.p_event_id !== meta.eventId) {
          return { data: null, error: { code: '42501', message: 'This activity is unavailable.' } };
        }
        const uniqueVenues = new Map<string, { id: string; name: string; sortOrder?: number }>();
        for (const hall of meta.halls) {
          if (uniqueVenues.has(hall.venueId)) continue;
          const idx = state.venueOrder?.indexOf(hall.venueId) ?? -1;
          uniqueVenues.set(hall.venueId, {
            id: hall.venueId,
            name: hall.venueName,
            ...(idx >= 0 ? { sortOrder: idx } : {}),
          });
        }
        const venues = [...uniqueVenues.values()].sort((a, b) =>
          (a.sortOrder ?? Number.POSITIVE_INFINITY) - (b.sortOrder ?? Number.POSITIVE_INFINITY)
          || a.name.localeCompare(b.name, 'zh-CN')
          || a.id.localeCompare(b.id, 'en'));
        const hallOrders: Record<string, number> = {};
        for (const ids of Object.values(state.hallOrderByVenue ?? {})) {
          ids.forEach((id, idx) => { hallOrders[id] = idx; });
        }
        return {
          data: {
            teamId: meta.teamId,
            eventId: meta.eventId,
            orderRevision: state.locationOrderRevision ?? 0,
            venues,
            hallOrders,
          },
          error: null,
        };
      }

      case 'reorder_activity_map_locations': {
        if (args.p_team_id !== meta.teamId || args.p_event_id !== meta.eventId) {
          return { data: null, error: { code: '42501', message: 'This activity is unavailable.' } };
        }
        const kind = args.p_kind === 'venue' || args.p_kind === 'hall' ? args.p_kind : null;
        const orderedIds = Array.isArray(args.p_ordered_ids) ? args.p_ordered_ids.map(id => String(id).toLowerCase()) : [];
        const venueId = typeof args.p_venue_id === 'string' && args.p_venue_id ? args.p_venue_id.toLowerCase() : null;
        const expectedRevision = typeof args.p_expected_revision === 'number' ? args.p_expected_revision : null;
        const opId = typeof args.p_operation_id === 'string' ? args.p_operation_id : '';
        if (!kind || !opId || !orderedIds.length || new Set(orderedIds).size !== orderedIds.length) {
          return { data: null, error: { code: '22023', message: 'Invalid reorder parameters.' } };
        }
        const opKey = `reorder:${opId}`;
        const sig = JSON.stringify([kind, venueId, orderedIds]);
        if (Object.hasOwn(state.appliedOps, opKey)) {
          const prev = state.appliedOps[opKey] as { signature: string; data: unknown };
          return prev.signature === sig
            ? { data: clone(prev.data), error: null }
            : { data: null, error: { code: '23505', message: 'Operation already used with different payload.' } };
        }
        const currentRev = state.locationOrderRevision ?? 0;
        if (expectedRevision !== null && expectedRevision !== currentRev) {
          return { data: null, error: { code: 'PT409', message: 'Location order changed.' } };
        }
        const knownVenues = new Set(meta.halls.map(h => h.venueId));
        if (kind === 'venue') {
          if (orderedIds.some(id => !knownVenues.has(id))) {
            return { data: null, error: { code: '23503', message: 'Unknown venue in reorder list.' } };
          }
          state.venueOrder = [...orderedIds];
        } else {
          const targetVenueId = venueId ?? meta.venueId;
          const venueHallIds = new Set(meta.halls.filter(h => h.venueId === targetVenueId).map(h => h.hallId));
          if (!venueHallIds.size || orderedIds.some(id => !venueHallIds.has(id))) {
            return { data: null, error: { code: '23503', message: 'Unknown hall in reorder list.' } };
          }
          state.hallOrderByVenue = { ...(state.hallOrderByVenue ?? {}), [targetVenueId]: [...orderedIds] };
        }
        state.locationOrderRevision = currentRev + 1;
        refreshMapViews();
        bumpFieldData('reorder_activity_map_locations');
        emitRealtime('event_maps', 'UPDATE', { event_id: meta.eventId, order_revision: state.locationOrderRevision });
        const receipt = {
          teamId: meta.teamId,
          eventId: meta.eventId,
          kind,
          venueId: kind === 'hall' ? (venueId ?? meta.venueId) : null,
          orderedIds: [...orderedIds],
          orderRevision: state.locationOrderRevision,
          revision: String(state.revision),
        };
        state.appliedOps[opKey] = { signature: sig, data: receipt };
        persist();
        return { data: clone(receipt), error: null };
      }

      case 'get_event_field_map': {
        const mapId = String(args.p_map_id ?? meta.halls[0].mapId);
        const hall = hallByMapId.get(mapId);
        if (!hall) return { data: null, error: { code: '42501', message: 'Map unavailable.' } };
        return {
          data: {
            id: hall.mapId,
            hall_id: hall.hallId,
            name: hall.mapName,
            event_day: hall.eventDay,
            created_at: hall.map.createdAt,
            template_id: hall.templateId,
            template_version_id: hall.templateVersionId,
            schema_version: 1,
            rules: hall.numbering,
            units: hall.map.units,
            units_complete: true,
            background: null,
            hall_name: hall.hallName,
            venue_name: hall.venueName,
            event_name: meta.eventName,
          },
          error: null,
        };
      }

      default:
        return { data: null, error: { code: 'PGRST202', message: `Rehearsal mock RPC not implemented: ${name}` } };
    }
  }

  function handleTable(table: string): QueryResult<Record<string, unknown>[]> {
    syncFromStorage();
    if (table === 'event_maps') {
      return {
        data: meta.maps.map(row => {
          const h = hallByMapId.get(row.id)!;
          return {
            id: h.mapId,
            team_id: meta.teamId,
            event_id: meta.eventId,
            name: h.mapName,
            event_day: h.eventDay,
            published_booth_count: h.map.units.length,
            created_at: h.map.createdAt,
            venue_sort_order: row.venue_sort_order ?? null,
            hall_sort_order: row.hall_sort_order ?? null,
            event: { name: meta.eventName },
            template_version_id: h.templateVersionId,
            background: null,
            hall: row.hall,
            template: { version: 1, ...row.template, template_id: h.templateId, background: null },
          };
        }),
        error: null,
      };
    }
    if (table === 'field_chat_messages') {
      return {
        data: state.chatMessages.map(m => ({
          id: m.id,
          team_id: meta.teamId,
          event_id: meta.eventId,
          image_paths: m.images,
          owner: m.roomId ?? REHEARSAL_IDS.roomMainId,
        })),
        error: null,
      };
    }
    if (table === 'field_task_comments') {
      return {
        data: state.taskComments.map(c => ({
          id: c.id,
          team_id: meta.teamId,
          event_id: meta.eventId,
          image_paths: c.images,
          owner: c.taskId,
        })),
        error: null,
      };
    }
    return { data: [], error: null };
  }

  const rehearsalUser = {
    id: meta.userId,
    aud: 'authenticated',
    role: 'authenticated',
    email: selfMember.email,
    is_anonymous: false,
    app_metadata: { provider: 'rehearsal' },
    user_metadata: { display_name: selfMember.displayName },
    created_at: '2026-12-30T00:00:00.000Z',
  };

  const rehearsalSession = {
    access_token: 'rehearsal-offline-sandbox-token',
    refresh_token: 'rehearsal-offline-refresh-token',
    token_type: 'bearer',
    expires_in: 86400,
    expires_at: Math.floor(Date.now() / 1000) + 86400,
    user: rehearsalUser,
  };

  function createStorageBucket(bucket: string) {
    const bucketApi = {
      setHeader(_key: string, _value: string) {
        return bucketApi;
      },
      async upload(path: string, file: Blob | File, opts?: { contentType?: string }) {
        syncFromStorage();
        if (file.size > MAX_REHEARSAL_INLINE_UPLOAD_BYTES) {
          return {
            data: null,
            error: {
              status: 413,
              statusCode: '413',
              message: '本机演练仅支持 512 KB 以内的图片上传。',
            },
          };
        }
        const storageKey = `${bucket}/${path}`;
        const contentType = opts?.contentType || file.type || 'application/octet-stream';
        try {
          const buffer = new Uint8Array(await file.arrayBuffer());
          const base64 = encodeBytesToBase64(buffer);
          state.storageFiles[storageKey] = {
            dataUrl: `data:${contentType};base64,${base64}`,
            contentType,
            size: file.size,
            createdAt: new Date().toISOString(),
          };
          if (!persist()) {
            delete state.storageFiles[storageKey];
            blobCache.delete(storageKey);
            return {
              data: null,
              error: {
                status: 507,
                statusCode: '507',
                message: '浏览器本机存储空间不足，无法保存演练图片。',
              },
            };
          }
          blobCache.set(storageKey, file);
          return { data: { path }, error: null };
        } catch {
          delete state.storageFiles[storageKey];
          blobCache.delete(storageKey);
          return {
            data: null,
            error: {
              status: 500,
              statusCode: '500',
              message: '演练图片暂时无法保存，请重试。',
            },
          };
        }
      },
      async download(path: string) {
        syncFromStorage();
        const storageKey = `${bucket}/${path}`;
        const cached = blobCache.get(storageKey);
        if (cached) return { data: cached, error: null };
        const fixture = fixtureMedia.get(storageKey);
        const persisted = state.storageFiles[storageKey];
        if (fixture || persisted) {
          const blob = fixture?.startsWith('blob:') ? await (await fetch(fixture)).blob()
            : fixture ? decodeDataUrlToBlob(fixture.replace(';charset=utf-8,', ','), 'image/svg+xml')
              : decodeDataUrlToBlob(persisted.dataUrl, persisted.contentType);
          blobCache.set(storageKey, blob);
          return { data: blob, error: null };
        }
        return { data: null, error: { status: 404, statusCode: '404', message: 'Object not found' } };
      },
      async createSignedUrls(paths: string[]) {
        syncFromStorage();
        const rows = paths.map(path => {
          const storageKey = `${bucket}/${path}`;
          const signedUrl = state.storageFiles[storageKey]?.dataUrl ?? fixtureMedia.get(storageKey);
          if (signedUrl) return { path, signedUrl, error: null };
          const cached = blobCache.get(storageKey);
          if (cached && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
            return { path, signedUrl: URL.createObjectURL(cached), error: null };
          }
          return { path, signedUrl: null, error: 'Not found' };
        });
        return { data: rows, error: null };
      },
      async list(prefix = '', opts?: { limit?: number; offset?: number }) {
        syncFromStorage();
        const cleanPrefix = prefix ? `${prefix.replace(/\/+$/, '')}/` : '';
        const fullPrefix = `${bucket}/${cleanPrefix}`;
        const allKeys = new Set<string>([
          ...blobCache.keys(),
          ...Object.keys(state.storageFiles),
        ]);
        const folderNames = new Set<string>();
        const files: { id: string; name: string; created_at: string; metadata: { size: number } }[] = [];
        for (const key of allKeys) {
          if (!key.startsWith(fullPrefix)) continue;
          const rest = key.slice(fullPrefix.length);
          const slash = rest.indexOf('/');
          if (slash >= 0) {
            folderNames.add(rest.slice(0, slash));
          } else if (rest) {
            const stored = state.storageFiles[key];
            const blob = blobCache.get(key);
            files.push({
              id: key,
              name: rest,
              created_at: stored?.createdAt ?? new Date().toISOString(),
              metadata: { size: stored?.size ?? blob?.size ?? 0 },
            });
          }
        }
        const entries = [
          ...[...folderNames].sort().map(name => ({ id: null, name, created_at: null, metadata: null })),
          ...files.sort((a, b) => a.name.localeCompare(b.name)),
        ];
        const offset = opts?.offset ?? 0;
        const limit = opts?.limit ?? 100;
        return { data: entries.slice(offset, offset + limit), error: null };
      },
      async remove(paths: string[]) {
        syncFromStorage();
        for (const path of paths) {
          const storageKey = `${bucket}/${path}`;
          blobCache.delete(storageKey);
          delete state.storageFiles[storageKey];
        }
        persist();
        return { data: [], error: null };
      },
    };
    return bucketApi;
  }

  const mockClient = {
    auth: {
      async getUser() {
        return { data: { user: clone(rehearsalUser) }, error: null };
      },
      async getSession() {
        return { data: { session: clone(rehearsalSession) }, error: null };
      },
      onAuthStateChange(_callback: (event: string, session: unknown) => void) {
        return {
          data: {
            subscription: {
              id: 'rehearsal-auth-subscription',
              unsubscribe() {},
            },
          },
        };
      },
      async signOut() {
        return { error: null };
      },
    },
    rpc(name: string, args?: Record<string, unknown>) {
      return createFluentRequest(() => handleRpc(name, args));
    },
    from(table: string) {
      return createFluentRequest(() => handleTable(table));
    },
    storage: {
      from(bucket: string) {
        return createStorageBucket(bucket);
      },
    },
    functions: {
      async invoke(fnName: string) {
        if (fnName === 'media-storage-gateway') {
          return { data: { mode: 'supabase_fallback' }, error: null };
        }
        return { data: null, error: { message: `Rehearsal function unavailable: ${fnName}` } };
      },
    },
    channel(topic: string) {
      const ch = new MockRealtimeChannel(topic, removed => {
        channels.delete(removed);
      });
      channels.add(ch);
      return ch;
    },
    async removeChannel(channel: MockRealtimeChannel) {
      if (channel && typeof channel.unsubscribe === 'function') {
        await channel.unsubscribe();
      }
      channels.delete(channel);
      return 'ok';
    },
    async removeAllChannels() {
      const list = [...channels];
      channels.clear();
      for (const ch of list) ch.removed = true;
      return list.map(() => 'ok');
    },
  } as unknown as SupabaseClient;

  return {
    client: mockClient,
    userId: meta.userId,
    teamId: meta.teamId,
    eventId: meta.eventId,
    get location() { syncFromStorage(); return currentInitialLocation; },
    get maps() { syncFromStorage(); return meta.maps; },
    eventDays: [...meta.eventDays],
    eventDayHours: clone(meta.eventDayHours),
    getActivity(mapId: string): RehearsalFieldActivity | undefined {
      syncFromStorage();
      const hall = hallByMapId.get(mapId);
      return hall ? clone(hall.activity) : undefined;
    },
    reset() {
      resetRehearsalFieldState(storage, { storageKey, markers: resetMarkers });
      blobCache.clear();
      for (const url of fixtureUrls.values()) URL.revokeObjectURL(url);
      fixtureUrls.clear();
      state = createInitial();
      loadedStorageRaw = null;
      loadedSeparator = null;
      refreshMapViews();
    },
    clearIndexedDb() {
      return clearRehearsalIndexedDbStores(resetMarkers);
    },
  };
}
