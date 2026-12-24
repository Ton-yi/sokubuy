import Dexie, { type Table } from 'dexie';
import { isAuthRetryableFetchError, type SupabaseClient } from '@supabase/supabase-js';
import type { CloudDemandTask } from './cloud-demand.ts';
import type { FieldOperationsSnapshot, FieldTaskState } from './field-operations.ts';
import type { EventDays } from './map-management.ts';
import {
  deleteEventMapGeometryCacheForEvent,
  peekEventMapGeometryCache,
  type EventMapGeometryCacheStore,
  type EventMapRow,
} from './event-maps.ts';
import { displayBoothCompletions } from './field-booth-actions.ts';
import { groupFieldBoothTodos } from './field-booth-todos.ts';
import type { BoothCompletionAttempt, BoothPurchaseAttempt } from './field-booth-outbox.ts';
import type { PurchaseAttempt } from './field-purchase-recovery.ts';
import { isNetworkOrTimeoutError } from './field-sync-watermarks.ts';

export type FieldOfflineReadScope = {
  projectRef: string;
  userId: string;
  teamId: string;
  eventId: string;
};

export type FieldOfflineFieldData = {
  rows: CloudDemandTask[];
  snapshot: FieldOperationsSnapshot;
};

export type FieldOfflineReadSnapshot = {
  schemaVersion: 1;
  projectRef: string;
  userId: string;
  teamId: string;
  eventId: string;
  updatedAt: number;
  maps?: EventMapRow[];
  mapsUpdatedAt?: number;
  calendar?: EventDays;
  calendarUpdatedAt?: number;
  fieldData?: FieldOfflineFieldData;
  fieldDataUpdatedAt?: number;
};

export type FieldOfflineReadPatch = {
  maps?: EventMapRow[];
  calendar?: EventDays;
  fieldData?: FieldOfflineFieldData;
};

type StoredFieldOfflineReadRecord = FieldOfflineReadSnapshot & {
  id: string;
};

export interface FieldOfflineReadCacheStore {
  get(id: string): Promise<StoredFieldOfflineReadRecord | undefined>;
  put(record: StoredFieldOfflineReadRecord): Promise<void>;
  delete(id: string): Promise<void>;
  deleteOtherUsers(keepUserId: string): Promise<void>;
  clearAll(): Promise<void>;
  patchRecord?(
    id: string,
    userId: string,
    mutate: (existing: StoredFieldOfflineReadRecord | undefined) => StoredFieldOfflineReadRecord | undefined,
  ): Promise<void>;
}

const OFFLINE_READ_CACHE_DB = 'sokubuy-field-offline-read-cache';
let readCacheDb: Dexie | undefined;
let readCacheTable: Table<StoredFieldOfflineReadRecord, string> | undefined;

function getOfflineReadCacheTable(): { db: Dexie; table: Table<StoredFieldOfflineReadRecord, string> } | undefined {
  if (typeof indexedDB === 'undefined') return undefined;
  if (!readCacheDb || !readCacheTable) {
    const db = new Dexie(OFFLINE_READ_CACHE_DB);
    db.version(1).stores({ snapshots: 'id, userId, [projectRef+userId], updatedAt' });
    readCacheDb = db;
    readCacheTable = db.table<StoredFieldOfflineReadRecord, string>('snapshots');
  }
  return { db: readCacheDb, table: readCacheTable };
}

const storePurgeGeneration = new WeakMap<FieldOfflineReadCacheStore, number>();

function readPurgeGeneration(store: FieldOfflineReadCacheStore): number {
  return storePurgeGeneration.get(store) ?? 0;
}

function bumpPurgeGeneration(store: FieldOfflineReadCacheStore): void {
  storePurgeGeneration.set(store, readPurgeGeneration(store) + 1);
}

const defaultFieldOfflineReadCacheStore: FieldOfflineReadCacheStore = {
  async get(id) {
    const target = getOfflineReadCacheTable();
    if (!target) return undefined;
    try {
      return await target.table.get(id);
    } catch {
      return undefined;
    }
  },
  async put(record) {
    const target = getOfflineReadCacheTable();
    if (!target) return;
    try {
      await target.table.put(record);
    } catch { /* Private browsing / storage quota failures never block online reads. */ }
  },
  async patchRecord(id, userId, mutate) {
    const target = getOfflineReadCacheTable();
    if (!target) return;
    try {
      await target.db.transaction('rw', target.table, async () => {
        const stale = await target.table.where('userId').notEqual(userId).primaryKeys();
        if (stale.length) await target.table.bulkDelete(stale);
        const existing = await target.table.get(id);
        const next = mutate(existing);
        if (next) await target.table.put(next);
      });
    } catch { /* Private browsing / storage quota failures never block online reads. */ }
  },
  async delete(id) {
    const target = getOfflineReadCacheTable();
    if (!target) return;
    try {
      await target.table.delete(id);
    } catch { /* Storage may be unavailable. */ }
  },
  async deleteOtherUsers(keepUserId) {
    const target = getOfflineReadCacheTable();
    if (!target) return;
    try {
      const stale = await target.table.where('userId').notEqual(keepUserId).primaryKeys();
      if (stale.length) await target.table.bulkDelete(stale);
    } catch { /* Storage may be unavailable. */ }
  },
  async clearAll() {
    const target = getOfflineReadCacheTable();
    if (!target) return;
    try {
      await target.table.clear();
    } catch { /* Storage may be unavailable. */ }
  },
};

export function createMemoryFieldOfflineReadCacheStore(): FieldOfflineReadCacheStore & { size(): number } {
  const rows = new Map<string, StoredFieldOfflineReadRecord>();
  return {
    size: () => rows.size,
    async get(id) {
      return rows.get(id);
    },
    async put(record) {
      rows.set(record.id, structuredClone(record));
    },
    async patchRecord(id, userId, mutate) {
      for (const [key, row] of rows) {
        if (row.userId !== userId) rows.delete(key);
      }
      const next = mutate(rows.get(id));
      if (next) rows.set(next.id, structuredClone(next));
    },
    async delete(id) {
      rows.delete(id);
    },
    async deleteOtherUsers(keepUserId) {
      for (const [key, row] of rows) {
        if (row.userId !== keepUserId) rows.delete(key);
      }
    },
    async clearAll() {
      rows.clear();
    },
  };
}

function nonEmpty(value: string | undefined): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function validScope(scope: FieldOfflineReadScope): boolean {
  return nonEmpty(scope.projectRef)
    && nonEmpty(scope.userId)
    && nonEmpty(scope.teamId)
    && nonEmpty(scope.eventId);
}

function scopeRecordId(scope: FieldOfflineReadScope): string {
  return JSON.stringify([scope.projectRef, scope.userId, scope.teamId, scope.eventId]);
}

function parseRevisionBigInt(revision: string | undefined): bigint | null {
  if (typeof revision !== 'string' || !/^\d+$/.test(revision)) return null;
  try {
    return BigInt(revision);
  } catch {
    return null;
  }
}

/**
 * Checks whether demand rows and field operations snapshot describe the exact same
 * visible task set and statuses (rejecting torn reads where an import or purchase
 * committed between the two queries).
 */
export function isConsistentFieldDataPair(
  rows: readonly CloudDemandTask[],
  snapshot: FieldOperationsSnapshot,
): boolean {
  const states = new Map(snapshot.tasks.map(state => [state.taskId, state]));
  if (rows.length !== states.size) return false;
  return rows.every(row => {
    const state = states.get(row.taskId);
    return Boolean(
      state
      && (!row.taskVersion || row.taskVersion === state.version)
      && row.executionStatus === state.executionStatus
      && row.resultStatus === state.resultStatus,
    );
  });
}

export function mergeFieldDataMonotonic(
  previous: FieldOfflineFieldData | undefined,
  incoming: FieldOfflineFieldData,
): FieldOfflineFieldData {
  if (!previous) return incoming;
  const prevRev = parseRevisionBigInt(previous.snapshot.revision);
  const nextRev = parseRevisionBigInt(incoming.snapshot.revision);
  if (prevRev !== null && nextRev !== null && prevRev > nextRev) {
    return previous;
  }
  return incoming;
}

function isValidStoredRecord(
  scope: FieldOfflineReadScope,
  record: StoredFieldOfflineReadRecord | undefined,
): record is StoredFieldOfflineReadRecord {
  if (!record || record.schemaVersion !== 1) return false;
  return record.projectRef === scope.projectRef
    && record.userId === scope.userId
    && record.teamId === scope.teamId
    && record.eventId === scope.eventId;
}

function applyRecordPatch(
  scope: FieldOfflineReadScope,
  id: string,
  existing: StoredFieldOfflineReadRecord | undefined,
  patch: FieldOfflineReadPatch,
): StoredFieldOfflineReadRecord {
  const base: StoredFieldOfflineReadRecord = isValidStoredRecord(scope, existing)
    ? structuredClone(existing)
    : {
        id,
        schemaVersion: 1,
        projectRef: scope.projectRef,
        userId: scope.userId,
        teamId: scope.teamId,
        eventId: scope.eventId,
        updatedAt: 0,
      };
  const now = Date.now();
  if (patch.maps !== undefined) {
    base.maps = structuredClone(patch.maps);
    base.mapsUpdatedAt = now;
  }
  if (patch.calendar !== undefined) {
    base.calendar = structuredClone(patch.calendar);
    base.calendarUpdatedAt = now;
  }
  if (patch.fieldData !== undefined) {
    const merged = mergeFieldDataMonotonic(base.fieldData, patch.fieldData);
    if (merged === patch.fieldData) {
      base.fieldData = structuredClone(patch.fieldData);
      base.fieldDataUpdatedAt = now;
    }
  }
  base.updatedAt = now;
  return base;
}

export async function readFieldOfflineReadCache(
  scope: FieldOfflineReadScope,
  store: FieldOfflineReadCacheStore = defaultFieldOfflineReadCacheStore,
): Promise<FieldOfflineReadSnapshot | undefined> {
  if (!validScope(scope)) return undefined;
  await store.deleteOtherUsers(scope.userId);
  const entry = await store.get(scopeRecordId(scope));
  if (!isValidStoredRecord(scope, entry)) return undefined;
  const { id: _id, ...snapshot } = entry;
  return structuredClone(snapshot);
}

export async function writeFieldOfflineReadCachePatch(
  scope: FieldOfflineReadScope,
  patch: FieldOfflineReadPatch,
  store: FieldOfflineReadCacheStore = defaultFieldOfflineReadCacheStore,
): Promise<void> {
  if (!validScope(scope)) return;
  if (!patch.maps && !patch.calendar && !patch.fieldData) return;
  const id = scopeRecordId(scope);
  const startGen = readPurgeGeneration(store);
  if (typeof store.patchRecord === 'function') {
    await store.patchRecord(id, scope.userId, existing => {
      if (readPurgeGeneration(store) !== startGen) return undefined;
      return applyRecordPatch(scope, id, existing, patch);
    });
    return;
  }
  await store.deleteOtherUsers(scope.userId);
  if (readPurgeGeneration(store) !== startGen) return;
  const existing = await store.get(id);
  if (readPurgeGeneration(store) !== startGen) return;
  await store.put(applyRecordPatch(scope, id, existing, patch));
}

export async function deleteFieldOfflineReadCacheScope(
  scope: FieldOfflineReadScope,
  store: FieldOfflineReadCacheStore = defaultFieldOfflineReadCacheStore,
): Promise<void> {
  if (!validScope(scope)) return;
  bumpPurgeGeneration(store);
  await store.delete(scopeRecordId(scope));
}

export async function clearFieldOfflineReadCache(
  options?: { keepUserId?: string },
  store: FieldOfflineReadCacheStore = defaultFieldOfflineReadCacheStore,
): Promise<void> {
  const keepUserId = options?.keepUserId;
  bumpPurgeGeneration(store);
  if (nonEmpty(keepUserId)) {
    await store.deleteOtherUsers(keepUserId);
  } else {
    await store.clearAll();
  }
}

/**
 * Purges BOTH the offline read snapshot AND all cached hall map geometries for
 * an event scope (used on 42501 / access revocation so pre-warmed sibling halls
 * cannot remain on disk).
 */
export async function purgeEventFieldOfflineCaches(
  scope: FieldOfflineReadScope,
  options?: {
    readStore?: FieldOfflineReadCacheStore;
    geometryStore?: EventMapGeometryCacheStore;
  },
): Promise<void> {
  await Promise.all([
    deleteFieldOfflineReadCacheScope(scope, options?.readStore),
    deleteEventMapGeometryCacheForEvent(
      { userId: scope.userId, teamId: scope.teamId, eventId: scope.eventId },
      options?.geometryStore,
    ),
  ]);
}

export type PersistedSessionUser = { id: string; is_anonymous?: boolean };

/**
 * Safely reads the persisted Supabase auth user from localStorage when an offline
 * cold start occurs after the short-lived access JWT has expired (causing supabase-js
 * `getSession()` to fail refreshing online). Returns null if the user signed out or
 * the persisted session record is absent/incomplete.
 */
export function readPersistedSupabaseSessionUser(
  options?: { storageKey?: string | null; projectRef?: string; environment?: string },
): PersistedSessionUser | null {
  if (typeof localStorage === 'undefined') return null;
  const candidateKeys: string[] = [];
  if (options?.storageKey) {
    candidateKeys.push(options.storageKey);
  } else if (options?.projectRef) {
    if (options.environment) {
      candidateKeys.push(`stallrun-${options.environment}-${options.projectRef}-auth`);
    }
    const suffix = `-${options.projectRef}-auth`;
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.startsWith('stallrun-') && key.endsWith(suffix) && !candidateKeys.includes(key)) {
          candidateKeys.push(key);
        }
      }
    } catch { /* ignore storage enumeration failures */ }
  }
  for (const key of candidateKeys) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as {
        refresh_token?: unknown;
        user?: { id?: unknown; is_anonymous?: unknown } | null;
        currentSession?: {
          refresh_token?: unknown;
          user?: { id?: unknown; is_anonymous?: unknown } | null;
        } | null;
      } | null;
      if (!parsed || typeof parsed !== 'object') continue;
      const container = parsed.user ? parsed : parsed.currentSession;
      if (!container || typeof container !== 'object') continue;
      if (typeof container.refresh_token !== 'string' || !container.refresh_token.trim()) continue;
      const user = container.user;
      if (!user || typeof user.id !== 'string' || !user.id.trim()) continue;
      return { id: user.id, is_anonymous: user.is_anonymous === true };
    } catch { /* continue checking next key */ }
  }
  return null;
}

function isRetryableSessionError(error: unknown): boolean {
  if (!error) return false;
  if (isAuthRetryableFetchError(error as Parameters<typeof isAuthRetryableFetchError>[0])) return true;
  if (isNetworkOrTimeoutError(error)) return true;
  if (typeof error === 'object' && error !== null && 'status' in error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === 'number' && (status === 429 || status >= 500 || status === 0)) return true;
  }
  return false;
}

async function getSessionWithDeadline(client: SupabaseClient, timeoutMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      client.auth.getSession(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('AUTH_SESSION_TIMEOUT')), timeoutMs);
        if (typeof timer === 'object' && timer !== null && 'unref' in timer && typeof timer.unref === 'function') {
          timer.unref();
        }
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export type OfflineColdStartIdentityResult =
  | { allowed: true; userId: string; cached: FieldOfflineReadSnapshot }
  | { allowed: false; reason: 'no_session' | 'anonymous' | 'no_directory' | 'no_geometry' | 'invalid_scope' };

/**
 * Checks whether a persisted non-anonymous local session may enter `#field` in read-only
 * cold-start offline mode. Strictly requires BOTH a cached event map directory and cached
 * map geometry for the requested `(projectRef, userId, teamId, eventId, mapId)`.
 */
export async function resolveOfflineColdStartIdentity(input: {
  client: SupabaseClient;
  projectRef: string;
  teamId: string;
  eventId: string;
  mapId: string;
  readStore?: FieldOfflineReadCacheStore;
  geometryStore?: EventMapGeometryCacheStore;
  getSessionTimeoutMs?: number;
  persistedStorageKey?: string | null;
  readPersistedUser?: () => PersistedSessionUser | null;
}): Promise<OfflineColdStartIdentityResult> {
  if (!nonEmpty(input.projectRef) || !nonEmpty(input.teamId) || !nonEmpty(input.eventId) || !nonEmpty(input.mapId)) {
    return { allowed: false, reason: 'invalid_scope' };
  }
  if (typeof input.client?.auth?.getSession !== 'function') {
    return { allowed: false, reason: 'no_session' };
  }
  const readPersisted = () => (
    input.readPersistedUser
      ? input.readPersistedUser()
      : readPersistedSupabaseSessionUser({
          storageKey: input.persistedStorageKey,
          projectRef: input.projectRef,
        })
  );
  let sessionUser: { id?: string; is_anonymous?: boolean } | null = null;
  try {
    const { data, error } = await getSessionWithDeadline(input.client, input.getSessionTimeoutMs ?? 2_500);
    if (error) {
      if (!isRetryableSessionError(error)) {
        return { allowed: false, reason: 'no_session' };
      }
      sessionUser = readPersisted();
    } else {
      sessionUser = data?.session?.user ?? null;
      if (!sessionUser && typeof navigator !== 'undefined' && navigator.onLine === false) {
        // After an offline expired-token refresh failure during SDK init, getSession() can
        // return { session: null, error: null } while the signed-in record remains in storage.
        sessionUser = readPersisted();
      }
    }
  } catch (cause) {
    if (!isRetryableSessionError(cause)) {
      return { allowed: false, reason: 'no_session' };
    }
    sessionUser = readPersisted();
  }
  if (!sessionUser || !nonEmpty(sessionUser.id)) {
    return { allowed: false, reason: 'no_session' };
  }
  if (sessionUser.is_anonymous) {
    return { allowed: false, reason: 'anonymous' };
  }

  const scope: FieldOfflineReadScope = {
    projectRef: input.projectRef,
    userId: sessionUser.id,
    teamId: input.teamId,
    eventId: input.eventId,
  };
  const cached = await readFieldOfflineReadCache(scope, input.readStore);
  if (!cached?.maps?.length) {
    return { allowed: false, reason: 'no_directory' };
  }
  const geometry = await peekEventMapGeometryCache(
    { userId: sessionUser.id, teamId: input.teamId, eventId: input.eventId, mapId: input.mapId },
    input.geometryStore,
  );
  if (!geometry) {
    return { allowed: false, reason: 'no_geometry' };
  }
  return { allowed: true, userId: sessionUser.id, cached };
}

/**
 * Projects pending local outbox writes (booth completions, booth purchase attempts,
 * and legacy task purchases) on top of a hydrated cached or cloud snapshot so stale
 * snapshot states never visually overwrite unsynced local runner actions.
 */
export function projectOfflineSnapshotWithOutbox(input: {
  rows: readonly CloudDemandTask[];
  snapshot: FieldOperationsSnapshot;
  boothCompletions?: ReadonlyMap<string, BoothCompletionAttempt>;
  boothPurchases?: ReadonlyMap<string, BoothPurchaseAttempt>;
  legacyPurchases?: ReadonlyMap<string, { pending?: PurchaseAttempt }>;
}): Map<string, FieldTaskState> {
  const baseStates = new Map<string, FieldTaskState>(
    input.snapshot.tasks.map(state => [state.taskId, state]),
  );
  const groups = new Map(groupFieldBoothTodos(input.rows).map(group => [group.id, group]));
  const projected = input.boothCompletions?.size
    ? new Map(displayBoothCompletions(baseStates, groups, input.boothCompletions))
    : baseStates;

  if (input.boothPurchases?.size) {
    for (const [groupId, attempt] of input.boothPurchases) {
      if (attempt.rejected) continue;
      const group = groups.get(groupId);
      if (!group) continue;
      const outcome = attempt.draft?.outcome ?? 'purchased';
      for (const row of group.rows) {
        const current = projected.get(row.taskId);
        if (!current) continue;
        // Preserve local pending booth purchase overlay until server reflects a newer version.
        const before = attempt.states.get(row.taskId);
        if (before && /^\d+$/.test(before.version) && /^\d+$/.test(current.version)
          && BigInt(current.version) > BigInt(before.version)) {
          continue;
        }
        projected.set(row.taskId, {
          ...current,
          executionStatus: 'done',
          resultStatus: outcome,
        });
      }
    }
  }

  if (input.legacyPurchases?.size) {
    for (const [taskId, entry] of input.legacyPurchases) {
      const pending = entry.pending;
      if (!pending || pending.status !== 'pending') continue;
      const current = projected.get(taskId);
      if (!current) continue;
      if (/^\d+$/.test(pending.command.version) && /^\d+$/.test(current.version)
        && BigInt(current.version) > BigInt(pending.command.version)) {
        continue;
      }
      projected.set(taskId, {
        ...current,
        executionStatus: 'done',
        resultStatus: pending.command.resultStatus,
      });
    }
  }

  return projected;
}
