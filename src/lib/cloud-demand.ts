import { isConflictCode } from './conflict-code.ts';
import type { DemandPriority } from '../domain/priority.ts';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { CloudDemandFile, CloudDemandImage } from './cloud-demand-file.ts';
import { mapRequestBearer } from './map-request-auth.ts';

export type { CloudDemandImage } from './cloud-demand-file.ts';
export type FieldDemandImage = CloudDemandImage & { path?: string };
export type { DemandPriority, EventPriorityMode } from '../domain/priority.ts';
export type DemandSourceType = 'manual' | 'portal' | 'external_hub';
export type BoothTaskNote = { text: string; images: FieldDemandImage[]; version: string };
export type CloudDemandMatch = {
  eventBoothId: string;
  joinedBoothBId?: string;
  day?: number | null;
  eventDay?: string | null;
  venueName: string;
  hallName: string;
  boothCode: string;
};

export type CloudDemandPreviewRow = Omit<CloudDemandMatch, 'eventBoothId'> & {
  externalRequestId: string;
  boothRef: string;
  customerName: string;
  itemName: string;
  quantityRequested: number;
  unitLabel: string;
  maxUnitPriceMinor: number | null;
  status: 'ready' | 'duplicate' | 'unmatched' | 'ambiguous' | 'conflict';
  eventBoothId: string | null;
  candidates: CloudDemandMatch[];
};

export type CloudDemandPreview = {
  batchId: string;
  basedOnRevision: string;
  expiresAt: string;
  canCommit: boolean;
  rows: CloudDemandPreviewRow[];
};

export type CloudDemandCommit = {
  batchId: string;
  added: number;
  duplicates: number;
  revision: string;
};

export type CloudDemandTask = CloudDemandMatch & {
  taskId: string;
  taskVersion?: string;
  requestId: string;
  eventMapId: string;
  sourceSystem?: string;
  sourceType?: DemandSourceType;
  externalOrderId?: string | null;
  externalItemId?: string | null;
  customerRef: string;
  customerName: string;
  itemName: string;
  quantityRequested: number;
  unitLabel: string;
  maxUnitPriceMinor: number | null;
  referenceUnitPriceMinor?: number | null;
  customerDemandId?: string | null;
  joinedBoothIds?: [string, string];
  joinedBoothCodes?: [string, string];
  priority: DemandPriority;
  catalogImages?: FieldDemandImage[];
  productImages?: FieldDemandImage[];
  boothPhoto?: FieldDemandImage | null;
  /** Compatibility with snapshots from before the image roles were split. */
  requestImage?: FieldDemandImage[];
  boothIsMapped?: boolean;
  note: string | null;
  boothCustomerNote: string | null;
  orderNoteCustomerId?: string;
  orderNoteImages?: FieldDemandImage[];
  importedOrderNote?: { customerId: string; customerName: string; text: string; images: FieldDemandImage[] };
  boothTaskNote?: BoothTaskNote | null;
  boothName?: string | null;
  /** Compatibility with old imported catalog images. */
  boothImage?: CloudDemandImage[];
  boothInfoUrl?: string | null;
  boothURL: string | null;
  executionStatus: 'assigned' | 'en_route' | 'queuing' | 'buying' | 'done';
  resultStatus: 'not_recorded' | 'purchased' | 'partial' | 'unavailable' | 'cancelled';
};

export async function previewCloudDemand(
  client: SupabaseClient, teamId: string, eventId: string, document: CloudDemandFile,
  overrides: Record<string, string | { eventBoothId: string; joinedBoothBId: string }>, signal: AbortSignal,
): Promise<CloudDemandPreview> {
  const { data, error } = await client.rpc('preview_demand_import', {
    p_team_id: teamId, p_event_id: eventId, p_document: document, p_overrides: overrides,
  }).abortSignal(signal);
  if (error?.code === '42501') throw new Error('当前账号不能在这场活动导入需求。');
  if (error?.code === '22023') {
    if (error.message === 'Each booth in a multi-day activity requires a day number.') {
      throw new Error('多日活动的每个摊位都需要填写日序 day，或者明确选择旧清单的导入日。');
    }
    if (error.message === 'The booth day number does not match an activity day.') {
      throw new Error('清单中的日序超出活动的举办天数。请核对 day 字段和活动日期。');
    }
    throw new Error('云端校验未通过。请核对清单内容和手动选择的摊位。');
  }
  if (error || typeof data?.batchId !== 'string' || !Array.isArray(data.rows)) {
    throw new Error('暂时无法生成云端预览。请稍后重试。');
  }
  return data as CloudDemandPreview;
}

export async function commitCloudDemand(
  client: SupabaseClient, teamId: string, eventId: string, batchId: string, signal: AbortSignal,
): Promise<CloudDemandCommit> {
  const { data, error } = await client.rpc('commit_demand_import', {
    p_team_id: teamId, p_event_id: eventId, p_batch_id: batchId,
  }).abortSignal(signal);
  if (error?.code === '42501') throw new Error('当前账号不能确认这场活动的导入。');
  if (error?.code === '23P01') throw new Error('合摊任务与独立半摊任务重叠，请核对摊位后重新导入。');
  if (error && (isConflictCode(error.code) || ['22023', '23505'].includes(error.code))) {
    throw new Error('预览已过期或活动资料有变化，请重新预览并核对结果。');
  }
  if (error || data?.batchId !== batchId || !Number.isSafeInteger(data.added) || !Number.isSafeInteger(data.duplicates)) {
    throw new Error('暂时无法确认导入结果。可重试确认同一次导入，或刷新共享待办核对。');
  }
  return data as CloudDemandCommit;
}

export async function loadCloudDemandTasks(
  client: SupabaseClient, teamId: string, eventId: string, signal: AbortSignal, expectedUserId?: string,
): Promise<CloudDemandTask[]> {
  const tasks: CloudDemandTask[] = [];
  let after: string | null = null;
  while (true) {
    const bearer = expectedUserId ? await mapRequestBearer(client, expectedUserId, signal) : undefined;
    const request = client.rpc('list_demand_tasks', {
      p_team_id: teamId, p_event_id: eventId, p_after: after,
    }).abortSignal(signal);
    if (bearer) request.setHeader('Authorization', bearer);
    const result = await request;
    if (expectedUserId) await mapRequestBearer(client, expectedUserId, signal);
    if (result.error?.code === '42501') throw new Error('当前账号不能读取这场活动的共享待办。');
    if (result.error || !Array.isArray(result.data)) throw new Error('暂时无法读取共享待办，请刷新重试。');
    const rows = result.data as CloudDemandTask[];
    if (!rows.length) return tasks;
    const next = rows[rows.length - 1]?.taskId;
    if (typeof next !== 'string' || (after && next <= after)) throw new Error('共享待办读取不完整，请刷新重试。');
    tasks.push(...rows);
    if (rows.length < 100) return tasks;
    after = next;
  }
}
