/**
 * Event-isolated local persistence for read-only manual task checkpoints.
 * Uses Dexie (IndexedDB) in browser environments with graceful memory fallback,
 * and exposes `createMemoryTaskCheckpointStore` for deterministic Node unit tests.
 */
import Dexie, { type Table } from 'dexie';
import type { TaskManualCheckpoint } from './task-manual-checkpoints.ts';

export const TASK_CHECKPOINTS_DB_NAME = 'sokubuy-task-manual-checkpoints';

export type CheckpointScopeKey = {
  teamId: string;
  eventId: string;
};

export interface TaskCheckpointStore {
  list(scope: CheckpointScopeKey): Promise<TaskManualCheckpoint[]>;
  save(checkpoint: TaskManualCheckpoint): Promise<TaskManualCheckpoint>;
  remove(scope: CheckpointScopeKey, checkpointId: string): Promise<boolean>;
}

function cloneCheckpoint(checkpoint: TaskManualCheckpoint): TaskManualCheckpoint {
  return {
    ...checkpoint,
    tasks: checkpoint.tasks.map(task => ({ ...task })),
  };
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
  const records = new Map<string, TaskManualCheckpoint>();
  return {
    async list(scope) {
      const matched: TaskManualCheckpoint[] = [];
      for (const item of records.values()) {
        if (item.teamId === scope.teamId && item.eventId === scope.eventId) {
          matched.push(cloneCheckpoint(item));
        }
      }
      return sortCheckpointsNewestFirst(matched);
    },
    async save(checkpoint) {
      const copy = cloneCheckpoint(checkpoint);
      records.set(copy.checkpointId, copy);
      return cloneCheckpoint(copy);
    },
    async remove(scope, checkpointId) {
      const existing = records.get(checkpointId);
      if (!existing || existing.teamId !== scope.teamId || existing.eventId !== scope.eventId) {
        return false;
      }
      return records.delete(checkpointId);
    },
  };
}

export function createDexieTaskCheckpointStore(dbName = TASK_CHECKPOINTS_DB_NAME): TaskCheckpointStore {
  const fallback = createMemoryTaskCheckpointStore();
  let table: Table<TaskManualCheckpoint, string> | undefined;
  let memoryOnly = false;

  async function withTable<T>(
    run: (store: Table<TaskManualCheckpoint, string>) => Promise<T>,
    onFallback: () => Promise<T>,
  ): Promise<T> {
    if (memoryOnly || typeof globalThis.indexedDB === 'undefined') return onFallback();
    try {
      if (!table) {
        const db = new Dexie(dbName);
        db.version(1).stores({
          checkpoints: 'checkpointId, [teamId+eventId], [teamId+eventId+createdAt], createdAt',
        });
        table = db.table<TaskManualCheckpoint, string>('checkpoints');
      }
      return await run(table);
    } catch {
      memoryOnly = true;
      return onFallback();
    }
  }

  return {
    list(scope) {
      return withTable(
        async store => {
          const rows = await store
            .where('[teamId+eventId]')
            .equals([scope.teamId, scope.eventId])
            .toArray();
          return sortCheckpointsNewestFirst(rows.map(cloneCheckpoint));
        },
        () => fallback.list(scope),
      );
    },
    save(checkpoint) {
      const copy = cloneCheckpoint(checkpoint);
      return withTable(
        async store => {
          await store.put(copy);
          return cloneCheckpoint(copy);
        },
        () => fallback.save(copy),
      );
    },
    remove(scope, checkpointId) {
      return withTable(
        async store => {
          const existing = await store.get(checkpointId);
          if (!existing || existing.teamId !== scope.teamId || existing.eventId !== scope.eventId) {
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

export function saveLocalTaskCheckpoint(checkpoint: TaskManualCheckpoint): Promise<TaskManualCheckpoint> {
  return defaultTaskCheckpointStore.save(checkpoint);
}

export function deleteLocalTaskCheckpoint(scope: CheckpointScopeKey, checkpointId: string): Promise<boolean> {
  return defaultTaskCheckpointStore.remove(scope, checkpointId);
}
