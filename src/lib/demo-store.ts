import Dexie, { type Table } from 'dexie';
import { applyCommand, type Actor, type Command, type EventMapSnapshot, type WorkbenchState } from '../domain/index.ts';
import { commitDemoImport } from '../domain/demo-import.ts';
import { createDemoState } from '../data/demo.ts';
import { addFieldRehearsalRequest, createFieldRehearsal } from './field-view.ts';

interface DemoRow {
  id: string;
  state?: WorkbenchState | Omit<WorkbenchState, 'map'>;
  batch?: ActivityRehearsalBatchStatus;
  updatedAt: string;
}
export interface ActivityRehearsal { scope: string; map: EventMapSnapshot }
export interface ActivityRehearsalBatchCounts { hallCount: number; boothCount: number; requestCount: number; customerCount: number }
export interface ActivityRehearsalBatchStatus extends ActivityRehearsalBatchCounts { generation: number }
const database = new Dexie('stallrun-foundation-demo');
database.version(1).stores({ workbench: 'id' });
const workbench = database.table('workbench') as Table<DemoRow, string>;
const rehearsalKey = (activity?: ActivityRehearsal) => activity ? `rehearsal:${activity.scope}:${activity.map.id}` : 'demo';

export async function loadDemo(activity?: ActivityRehearsal): Promise<WorkbenchState> {
  const saved = (await workbench.get(rehearsalKey(activity)))?.state;
  if (!activity) return saved && 'map' in saved ? saved : createDemoState();
  return saved ? { ...saved, map: activity.map } : createFieldRehearsal(activity.map);
}

async function writeActivityRehearsal(activity: ActivityRehearsal, state: WorkbenchState, updatedAt: string) {
  // The authorized map is provided on every open. Store only the local exercise data.
  const { map: _map, ...rehearsal } = state;
  await workbench.put({ id: rehearsalKey(activity), state: structuredClone(rehearsal), updatedAt });
}

const activityBatchKey = (scope: string) => `rehearsal-batch:${scope}`;

export async function readActivityRehearsalBatch(scope: string): Promise<ActivityRehearsalBatchStatus | null> {
  return (await workbench.get(activityBatchKey(scope)))?.batch ?? null;
}

/** Install a multi-map fixture as one operation. Each map keeps its own revision. */
export async function seedActivityRehearsals(
  scope: string, entries: readonly (ActivityRehearsal & { initial: WorkbenchState })[], counts: ActivityRehearsalBatchCounts, reset: boolean,
): Promise<ActivityRehearsalBatchStatus> {
  return database.transaction('rw', workbench, async () => {
    const id = activityBatchKey(scope);
    const existing = (await workbench.get(id))?.batch;
    const previous = await workbench.bulkGet(entries.map(rehearsalKey));
    if (!reset && existing && previous.every(row => row?.state)) return existing;
    const updatedAt = new Date().toISOString();
    for (const [index, entry] of entries.entries()) {
      const current = previous[index]?.state;
      if (current && !reset) continue;
      const revision = (current?.revision ?? 0) + 1;
      if (!Number.isSafeInteger(revision)) throw new Error('演练修订版本已超出安全范围。');
      await writeActivityRehearsal(entry, { ...entry.initial, revision }, updatedAt);
    }
    const generation = (existing?.generation ?? 0) + 1;
    if (!Number.isSafeInteger(generation)) throw new Error('测试清单的重置次数已超出安全范围。');
    const batch = { ...counts, generation };
    await workbench.put({ id, batch, updatedAt });
    return batch;
  });
}

/** Local IndexedDB transaction only. This does not acknowledge a server operation. */
export async function commitDemo(command: Command, actor: Actor, activity?: ActivityRehearsal): Promise<WorkbenchState> {
  return database.transaction('rw', workbench, async () => {
    const current = await loadDemo(activity);
    const { state } = applyCommand(current, command, actor);
    const updatedAt = new Date().toISOString();
    if (activity) await writeActivityRehearsal(activity, state, updatedAt);
    else await workbench.put({ id: 'demo', state: structuredClone(state), updatedAt });
    return state;
  });
}

export async function saveFieldRehearsalRequest(activity: ActivityRehearsal, boothCode: string): Promise<WorkbenchState> {
  return database.transaction('rw', workbench, async () => {
    const current = await loadDemo(activity);
    const updatedAt = new Date().toISOString();
    const state = addFieldRehearsalRequest(current, boothCode, updatedAt);
    if (state !== current) await writeActivityRehearsal(activity, state, updatedAt);
    return state;
  });
}

/** Confirm against the latest revision and persist all new requests and tasks in one write. */
export async function saveDemoImport(input: string, expectedRevision: number): Promise<WorkbenchState> {
  return database.transaction('rw', workbench, async () => {
    const current = await loadDemo();
    const updatedAt = new Date().toISOString();
    const state = commitDemoImport(current, input, expectedRevision, updatedAt);
    if (state !== current) {
      await workbench.put({ id: 'demo', state: structuredClone(state), updatedAt });
    }
    return state;
  });
}

export async function resetDemo(): Promise<WorkbenchState> {
  return database.transaction('rw', workbench, async () => {
    const current = (await workbench.get('demo'))?.state;
    const revision = (current?.revision ?? 0) + 1;
    if (!Number.isSafeInteger(revision)) throw new Error('演练修订版本已超出安全范围。');
    const state: WorkbenchState = { ...createDemoState(), revision };
    await workbench.put({ id: 'demo', state: structuredClone(state), updatedAt: new Date().toISOString() });
    return state;
  });
}
