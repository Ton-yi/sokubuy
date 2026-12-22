/**
 * Event-isolated local persistence for read-only manual task checkpoints.
 * Uses Dexie (IndexedDB) in browser environments with graceful memory fallback,
 * and exposes `createMemoryTaskCheckpointStore` for deterministic Node unit tests.
 */
import Dexie, { type Table } from 'dexie';
import type { TaskManualCheckpoint } from './task-manual-checkpoints.ts';

export const TASK_CHECKPOINTS_DB_NAME = 'sokubuy-task-manual-checkpoints';

export type CheckpointScopeKey = {
  userId: string;
  teamId: string;
  eventId: string;
};

export interface TaskCheckpointStore {
  list(scope: CheckpointScopeKey): Promise<TaskManualCheckpoint[]>;
  save(scope: CheckpointScopeKey, checkpoint: TaskManualCheckpoint): Promise<TaskManualCheckpoint>;
  remove(scope: CheckpointScopeKey, checkpointId: string): Promise<boolean>;
}

type StoredTaskCheckpoint = TaskManualCheckpoint & {
  ownerUserId: string;
};

function cloneCheckpoint(checkpoint: TaskManualCheckpoint): TaskManualCheckpoint {
  return {
    format: checkpoint.format,
    checkpointId: checkpoint.checkpointId,
    teamId: checkpoint.teamId,
    eventId: checkpoint.eventId,
    createdAt: checkpoint.createdAt,
    createdBy: checkpoint.createdBy,
    note: checkpoint.note,
    taskCount: checkpoint.taskCount,
    tasks: checkpoint.tasks.map(task => ({ ...task })),
  };
}

function toStoredRecord(scope: CheckpointScopeKey, checkpoint: TaskManualCheckpoint): StoredTaskCheckpoint {
  return {
    ...cloneCheckpoint(checkpoint),
    teamId: scope.teamId,
    eventId: scope.eventId,
    ownerUserId: scope.userId,
  };
}

function matchesScope(record: StoredTaskCheckpoint | undefined, scope: CheckpointScopeKey): record is StoredTaskCheckpoint {
  return Boolean(
    record
    && record.ownerUserId === scope.userId
    && record.teamId === scope.teamId
    && record.eventId === scope.eventId,
  );
}

function sortCheckpointsNewestFirst(items: TaskManualCheckpoint[]): TaskManualCheckpoint[] {
  return items.sort((a, b) => {
    const timeDiff = Date.parse(b.createdAt) - Date.parse(a.createdAt);
    if (Number.isFinite(timeDiff) && timeDiff !== 0) return timeDiff;
    if (b.createdAt !== a.createdAt) return b.createdAt < a.createdAt ? -1 : 1;
    return b.checkpointId < a.checkpointId ? -1 : b.checkpointId > a.checkpointId ? 1 : 0;
  });
}

export function createMemoryTaskCheckpointStore(): TaskCheckpointStore {
  const records = new Map<string, StoredTaskCheckpoint>();
  return {
    async list(scope) {
      const matched: TaskManualCheckpoint[] = [];
      for (const item of records.values()) {
        if (matchesScope(item, scope)) {
          matched.push(cloneCheckpoint(item));
        }
      }
      return sortCheckpointsNewestFirst(matched);
    },
    async save(scope, checkpoint) {
      const stored = toStoredRecord(scope, checkpoint);
      records.set(stored.checkpointId, stored);
      return cloneCheckpoint(stored);
    },
    async remove(scope, checkpointId) {
      const existing = records.get(checkpointId);
      if (!matchesScope(existing, scope)) {
        return false;
      }
      return records.delete(checkpointId);
    },
  };
}

export function createDexieTaskCheckpointStore(dbName = TASK_CHECKPOINTS_DB_NAME): TaskCheckpointStore {
  const fallback = createMemoryTaskCheckpointStore();
  let table: Table<StoredTaskCheckpoint, string> | undefined;

  async function withTable<T>(
    run: (store: Table<StoredTaskCheckpoint, string>) => Promise<T>,
    onFallback: () => Promise<T>,
  ): Promise<T> {
    if (typeof globalThis.indexedDB === 'undefined') return onFallback();
    if (!table) {
      const db = new Dexie(dbName);
      db.version(1).stores({
        checkpoints: 'checkpointId, [ownerUserId+teamId+eventId], [ownerUserId+teamId+eventId+createdAt], createdAt',
      });
      table = db.table<StoredTaskCheckpoint, string>('checkpoints');
    }
    return run(table);
  }

  return {
    list(scope) {
      return withTable(
        async store => {
          const rows = await store
            .where('[ownerUserId+teamId+eventId]')
            .equals([scope.userId, scope.teamId, scope.eventId])
            .toArray();
          return sortCheckpointsNewestFirst(rows.filter(row => matchesScope(row, scope)).map(cloneCheckpoint));
        },
        () => fallback.list(scope),
      );
    },
    save(scope, checkpoint) {
      const stored = toStoredRecord(scope, checkpoint);
      return withTable(
        async store => {
          await store.put(stored);
          return cloneCheckpoint(stored);
        },
        () => fallback.save(scope, checkpoint),
      );
    },
    remove(scope, checkpointId) {
      return withTable(
        async store => {
          const existing = await store.get(checkpointId);
          if (!matchesScope(existing, scope)) {
            return false;
          }
          await store.delete(checkpointId);
          return true;
        },
        () => fallback.remove(scope, checkpointId),
      );
    },
  };
}

export const defaultTaskCheckpointStore: TaskCheckpointStore = createDexieTaskCheckpointStore();

export function listLocalTaskCheckpoints(scope: CheckpointScopeKey): Promise<TaskManualCheckpoint[]> {
  return defaultTaskCheckpointStore.list(scope);
}

export function saveLocalTaskCheckpoint(scope: CheckpointScopeKey, checkpoint: TaskManualCheckpoint): Promise<TaskManualCheckpoint> {
  return defaultTaskCheckpointStore.save(scope, checkpoint);
}

export function deleteLocalTaskCheckpoint(scope: CheckpointScopeKey, checkpointId: string): Promise<boolean> {
  return defaultTaskCheckpointStore.remove(scope, checkpointId);
}
