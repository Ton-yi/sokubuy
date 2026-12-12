import { isConflictCode } from './conflict-code.ts';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { CloudDemandTask } from './cloud-demand.ts';
import { FieldWriteRejectedError, type FieldTaskState } from './field-operations.ts';
import { mapRequestBearer } from './map-request-auth.ts';
import type { FieldBoothTodo } from './field-booth-todos.ts';
import { boothCompletionMemberReflected, type BoothCompletionAttempt } from './field-booth-outbox.ts';

export type FieldBoothAction = { type: 'mark'; mark: 'partial' | 'unavailable' }
  | { type: 'completion'; completed: boolean }
  | { type: 'complete_purchase'; completed: true }
  | { type: 'cancel' } | { type: 'remove' }
  | { type: 'assign'; assigneeIds: string[] };

// Mirrors isTransactedTask in task-management-stage-8l.ts: such tasks need the
// task-management confirmation (allowTransacted) instead of the field quick remove.
export function isFieldTaskTransacted(
  state: Pick<FieldTaskState, 'purchase' | 'boothPurchase' | 'resultStatus' | 'executionStatus'>,
): boolean {
  return state.purchase != null
    || state.boothPurchase != null
    || state.resultStatus !== 'not_recorded'
    || state.executionStatus === 'done';
}

export type FieldBoothQuickRemoveState =
  | { allowed: true; reason: null; message: null }
  | { allowed: false; reason: 'missing' | 'settlement_locked' | 'pending_allocation' | 'transacted'; message: string };

export function inspectFieldBoothQuickRemove(
  taskStates: readonly (FieldTaskState | undefined)[],
): FieldBoothQuickRemoveState {
  if (!taskStates.length || taskStates.some(state => state === undefined)) {
    return { allowed: false, reason: 'missing', message: '任务状态尚未同步，请刷新摊位后再试。' };
  }
  const states = taskStates as readonly FieldTaskState[];
  if (states.some(state => state.settlementFrozen || state.settlementLocationLocked)) {
    return { allowed: false, reason: 'settlement_locked', message: '此摊位受结算保护，无法删除。请到「对照」核对。' };
  }
  if (states.some(state => state.boothPurchase?.pendingAllocation)) {
    return { allowed: false, reason: 'pending_allocation',
      message: '此摊位有待分配购买记录，请到「任务管理」确认处理方式后再删除，或到「对照」分配。' };
  }
  if (states.some(isFieldTaskTransacted)) {
    return { allowed: false, reason: 'transacted', message: '此摊位已有购买或执行记录，请到「任务管理」进行二次确认删除。' };
  }
  return { allowed: true, reason: null, message: null };
}

export function displayBoothCompletions(states: ReadonlyMap<string, FieldTaskState>, groups: ReadonlyMap<string, FieldBoothTodo>,
  attempts: ReadonlyMap<string, Pick<BoothCompletionAttempt, 'rows' | 'states' | 'target' | 'completed' | 'rejected' | 'acknowledged' | 'confirmedVersions'>>) {
  if (!attempts.size) return states;
  let display: Map<string, FieldTaskState> | undefined;
  for (const [groupId, attempt] of attempts) {
    if (attempt.rejected) continue;
    const group = groups.get(groupId);
    const members = new Set(attempt.rows.map(row => row.taskId));
    if (!group || members.size !== group.rows.length || group.rows.some(row => !members.has(row.taskId))) continue;
    for (const row of group.rows) {
      const state = states.get(row.taskId);
      if (state && (state.executionStatus === 'done') !== attempt.completed) {
        if (attempt.acknowledged && boothCompletionMemberReflected(attempt, state)) continue;
        display ??= new Map(states);
        display.set(row.taskId, { ...state, executionStatus: attempt.completed ? 'done' : 'assigned' });
      }
    }
  }
  return display ?? states;
}

export async function executeFieldBoothAction(
  client: SupabaseClient, scope: { teamId: string; eventId: string; userId: string }, operationId: string,
  rows: readonly CloudDemandTask[], states: ReadonlyMap<string, FieldTaskState>, action: FieldBoothAction, signal: AbortSignal,
): Promise<{ changedCount: number; taskVersions?: Record<string, string> }> {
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
  if (error?.code === 'SR101') throw new FieldWriteRejectedError('请在摊位详情填写少货商品的实购数量，再完成任务。');
  if (isConflictCode(error?.code)) throw new FieldWriteRejectedError('摊位的任务或状态已变化，请刷新后核对。');
  if (error?.code === '42501') throw new FieldWriteRejectedError('当前账号或所选成员无法操作这个摊位。');
  if (error?.code === '23514' && action.type === 'remove') {
    throw new FieldWriteRejectedError('该摊位已有购买或执行记录、受结算保护或仍待分配，请到「任务管理」二次确认删除或到「对照」核对。');
  }
  if (error?.code === '22023' && action.type === 'complete_purchase') {
    throw new FieldWriteRejectedError('请刷新页面或等待服务端更新后再完成摊位。');
  }
  if (error?.code === '23514' && (action.type === 'completion' || action.type === 'complete_purchase')) {
    throw new FieldWriteRejectedError('活动或当天结算已关闭，无法更改任务完成状态。');
  }
  if (error && ['22023', '22P02', '23505', '23514'].includes(error.code)) {
    throw new FieldWriteRejectedError('请核对摊位状态和操作内容。');
  }
  if (error || data?.operationId !== operationId || data?.boothId !== first.eventBoothId || !Number.isInteger(data.changedCount)) {
    throw new Error('摊位操作尚未确认，请重试同一次操作。');
  }
  const versionsFromServer = data.taskVersions;
  if (versionsFromServer && typeof versionsFromServer === 'object' && !Array.isArray(versionsFromServer)
    && Object.values(versionsFromServer).every(value => typeof value === 'string' && /^[1-9]\d*$/.test(value))) {
    return { changedCount: data.changedCount, taskVersions: versionsFromServer };
  }
  return { changedCount: data.changedCount };
}
