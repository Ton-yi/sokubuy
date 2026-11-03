import Dexie, { type Table } from 'dexie';
import { applyCommand, type Actor, type Command, type WorkbenchState } from '../domain/index.ts';
import { commitDemoImport } from '../domain/demo-import.ts';
import { createDemoState } from '../data/demo.ts';

interface DemoRow { id: string; state: WorkbenchState; updatedAt: string }
const database = new Dexie('stallrun-foundation-demo');
database.version(1).stores({ workbench: 'id' });
const workbench = database.table('workbench') as Table<DemoRow, string>;

export async function loadDemo(): Promise<WorkbenchState> {
  return (await workbench.get('demo'))?.state ?? createDemoState();
}

/** Local IndexedDB transaction only. This does not acknowledge a server operation. */
export async function commitDemo(command: Command, actor: Actor): Promise<WorkbenchState> {
  return database.transaction('rw', workbench, async () => {
    const current = (await workbench.get('demo'))?.state ?? createDemoState();
    const { state } = applyCommand(current, command, actor);
    await workbench.put({ id: 'demo', state: structuredClone(state), updatedAt: new Date().toISOString() });
    return state;
  });
}

/** Confirm against the latest revision and persist all new requests and tasks in one write. */
export async function saveDemoImport(input: string, expectedRevision: number): Promise<WorkbenchState> {
  return database.transaction('rw', workbench, async () => {
    const current = (await workbench.get('demo'))?.state ?? createDemoState();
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
