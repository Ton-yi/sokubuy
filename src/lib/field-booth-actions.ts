import type { SupabaseClient } from '@supabase/supabase-js';
import type { CloudDemandTask } from './cloud-demand.ts';
import { FieldWriteRejectedError, type FieldTaskState } from './field-operations.ts';
import { mapRequestBearer } from './map-request-auth.ts';

export type FieldBoothAction = { type: 'mark'; mark: 'partial' | 'unavailable' }
  | { type: 'cancel' } | { type: 'remove' }
  | { type: 'assign'; assigneeIds: string[] };

export async function executeFieldBoothAction(
  client: SupabaseClient, scope: { teamId: string; eventId: string; userId: string }, operationId: string,
  rows: readonly CloudDemandTask[], states: ReadonlyMap<string, FieldTaskState>, action: FieldBoothAction, signal: AbortSignal,
): Promise<void> {
  const first = rows[0];
  if (!first || rows.some(row => row.eventBoothId !== first.eventBoothId || row.eventDay !== first.eventDay)) {
    throw new FieldWriteRejectedError('请重新打开摊位后核对。');
  }
  const versions: Record<string, string> = {};
  for (const row of rows) {
    const version = states.get(row.taskId)?.version;
    if (!version || versions[row.taskId]) throw new FieldWriteRejectedError('任务已变更，请刷新摊位。');
    versions[row.taskId] = version;
  }
  const bearer = await mapRequestBearer(client, scope.userId, signal);
  const { data, error } = await client.rpc('execute_field_booth_action', {
    p_team_id: scope.teamId, p_event_id: scope.eventId, p_expected_user_id: scope.userId, p_operation_id: operationId,
    p_booth_id: first.eventBoothId, p_event_day: first.eventDay ?? null, p_versions: versions, p_action: action,
  }).setHeader('Authorization', bearer).abortSignal(signal);
  signal.throwIfAborted();
  await mapRequestBearer(client, scope.userId, signal);
  if (error?.code === '40001') throw new FieldWriteRejectedError('摊位的任务或状态已变化，请刷新后核对。');
  if (error?.code === '42501') throw new FieldWriteRejectedError('当前账号或所选成员无法操作这个摊位。');
  if (error?.code === '23514' && action.type === 'remove') {
    throw new FieldWriteRejectedError('该摊位有受结算保护或仍待分配的记录，暂时无法删除。');
  }
  if (error && ['22023', '22P02', '23505', '23514'].includes(error.code)) {
    throw new FieldWriteRejectedError('请核对摊位状态和操作内容。');
  }
  if (error || data?.operationId !== operationId || data?.boothId !== first.eventBoothId || !Number.isInteger(data.changedCount)) {
    throw new Error('摊位操作尚未确认，请重试同一次操作。');
  }
}
