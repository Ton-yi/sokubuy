import type { SupabaseClient } from '@supabase/supabase-js';
import { isEventPriorityMode, type EventPriorityMode } from '../domain/priority.ts';
import { mapRequestBearer } from './map-request-auth.ts';
import { withFieldRequestDeadline } from './field-operations.ts';

export { updateEventPriorityDisplayStyle } from './priority-display-style.ts';

export async function updateEventPriorityMode(client: SupabaseClient, scope: { teamId: string; eventId: string; userId: string },
  priorityMode: EventPriorityMode, signal: AbortSignal, initOperationId?: string) {
  const { teamId, eventId, userId } = scope;
  if (!isEventPriorityMode(priorityMode)) throw new Error('请选择有效的活动优先级模式。');
  return withFieldRequestDeadline(signal, async deadline => {
    const bearer = await mapRequestBearer(client, userId, deadline);
    const { data, error } = await client.rpc('update_event_priority_mode', {
      p_team_id: teamId, p_event_id: eventId, p_priority_mode: priorityMode,
      ...(initOperationId === undefined ? {} : { p_init_operation_id: initOperationId }),
    }).setHeader('Authorization', bearer).abortSignal(deadline);
    await mapRequestBearer(client, userId, deadline);
    if (error?.code === '42501') throw new Error('只有活动管理者可以修改优先级模式。');
    if (error || !isEventPriorityMode(data?.priorityMode) || (initOperationId === undefined && data.priorityMode !== priorityMode)
      || data.teamId !== teamId || data.eventId !== eventId
      || typeof data.revision !== 'string' || !/^[1-9]\d*$/.test(data.revision)) throw new Error('活动优先级模式保存结果尚未确认，请刷新核对。');
    return { teamId, eventId, priorityMode: data.priorityMode as EventPriorityMode, revision: data.revision as string };
  });
}
