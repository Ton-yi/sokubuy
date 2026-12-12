import type { SupabaseClient } from '@supabase/supabase-js';
import { mapRequestBearer } from './map-request-auth.ts';

export const taskActivityFilters = {
  created: '新增任务',
  assignment: '指派',
  purchase: '购买结果',
  mark: '任务状态与购买标记',
  location: '日期和摊位',
  images: '任务图片',
  removed: '删除摊位',
  comment: '评论',
  settlement: '对照和结算',
} as const;

export type TaskActivityKind = keyof typeof taskActivityFilters;

export type TaskActivitySubject = {
  taskId?: string;
  taskLabel?: string;
  eventDay?: string;
  boothCode?: string;
  toEventDay?: string;
  toBoothCode?: string;
  resultStatus?: string;
  markCleared?: boolean;
  quantity?: number;
  assigneeCount?: number;
  imageCount?: number;
  /** `field_task_remove`: the deleted task had recorded purchases. */
  hadPurchase?: boolean;
  purchaseHandling?: 'void' | 'to_unallocated';
  removedQuantity?: number;
  removedAmountMinor?: number;
  removedResultStatus?: string;
  transferredToUnallocated?: boolean;
};

export type TaskActivityEntry = {
  revision: string;
  command: string;
  kind: TaskActivityKind;
  occurredAt: string;
  actorName: string;
  tasks: TaskActivitySubject[];
  taskCount: number;
};

export type TaskActivityPage = { entries: TaskActivityEntry[]; nextBefore: string | null };

export type TaskActivityScope = {
  client: SupabaseClient;
  userId: string;
  teamId: string;
  eventId: string;
  eventDay?: string | null;
};

export async function loadTaskActivity({ client, userId, teamId, eventId, eventDay }: TaskActivityScope,
  kind: TaskActivityKind | null, before: string | null, signal: AbortSignal): Promise<TaskActivityPage> {
  const bearer = await mapRequestBearer(client, userId, signal);
  const { data, error } = await client.rpc('list_field_task_activity', {
    p_team_id: teamId, p_event_id: eventId, p_event_day: eventDay ?? null, p_kind: kind, p_before: before,
  }).setHeader('Authorization', bearer).abortSignal(signal);
  await mapRequestBearer(client, userId, signal);
  signal.throwIfAborted();
  if (error?.code === '42501') throw new Error('当前账号不能查看该活动日的操作记录。');
  if (error || !data || !Array.isArray(data.entries) || !(data.nextBefore === null || typeof data.nextBefore === 'string')) {
    throw new Error('操作记录暂时无法读取。');
  }
  return data as TaskActivityPage;
}
