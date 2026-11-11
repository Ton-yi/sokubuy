import type { SupabaseClient } from '@supabase/supabase-js';
import { loadCloudDemandTasks, type CloudDemandTask } from './cloud-demand.ts';
import { FieldReadAccessError, loadFieldOperations, type FieldOperationsSnapshot, type FieldTaskState } from './field-operations.ts';
import type { PurchaseFilter } from './field-task-search.ts';

export type TaskManagementScope = { client: SupabaseClient; teamId: string; eventId: string; userId: string };
export type ManagedTask = { row: CloudDemandTask; state: FieldTaskState };
export type ManagedTasks = { tasks: ManagedTask[]; snapshot: FieldOperationsSnapshot };

export async function loadManagedTasks({ client, teamId, eventId, userId }: TaskManagementScope, signal: AbortSignal): Promise<ManagedTasks> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const [rowResult, snapshotResult] = await Promise.allSettled([
      loadCloudDemandTasks(client, teamId, eventId, signal, userId),
      loadFieldOperations(client, teamId, eventId, signal, userId),
    ]);
    if (snapshotResult.status === 'rejected') throw snapshotResult.reason;
    const snapshot = snapshotResult.value;
    if (snapshot.canManageEvent !== true) throw new FieldReadAccessError('当前账号没有本活动的任务管理权限。');
    if (rowResult.status === 'rejected') throw rowResult.reason;
    const rows = rowResult.value;
    const states = new Map(snapshot.tasks.map(state => [state.taskId, state]));
    if (rows.length !== states.size) continue;
    const tasks = rows.flatMap(row => {
      const state = states.get(row.taskId);
      return state && (!row.taskVersion || row.taskVersion === state.version) && row.executionStatus === state.executionStatus
        && row.resultStatus === state.resultStatus ? [{ row, state }] : [];
    });
    if (tasks.length === rows.length) return { tasks, snapshot };
  }
  throw new Error('任务正在同步，请刷新后重试。');
}

const sortText = new Intl.Collator('zh-Hans', { numeric: true, sensitivity: 'base' });

export function sortManagedTasks(a: ManagedTask, b: ManagedTask): number {
  return sortText.compare(a.row.eventDay ?? '', b.row.eventDay ?? '') || sortText.compare(a.row.venueName, b.row.venueName)
    || sortText.compare(a.row.hallName, b.row.hallName) || sortText.compare(a.row.boothCode, b.row.boothCode)
    || sortText.compare(a.row.itemName, b.row.itemName) || a.row.taskId.localeCompare(b.row.taskId);
}

export function taskBoothGroup(row: CloudDemandTask): string {
  return JSON.stringify([row.eventDay ?? null, row.venueName, row.hallName, row.boothCode || row.taskId]);
}

export function taskHallFilter(row: CloudDemandTask): string {
  return JSON.stringify([row.venueName, row.hallName]);
}

export function managedTaskStatus({ row, state }: ManagedTask): Exclude<PurchaseFilter, 'all'> {
  const result = state.purchase?.resultStatus ?? state.provisional ?? state.resultStatus ?? row.resultStatus;
  return result === 'not_recorded' ? 'pending' : result;
}
