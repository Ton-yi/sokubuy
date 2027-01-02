import { readEventPreferences, type ResolvedEventPreferences } from './event-preferences.ts';
import { isConflictCode } from './conflict-code.ts';
import {
  decodeEventPriorityMode,
  decodeResolvedPriorityDisplayStyle,
  type EventPriorityMode,
  type ResolvedPriorityDisplayStyle,
} from '../domain/priority.ts';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { BoothProductEdit, BoothPurchaseSummary } from './field-booth-purchase.ts';
import { mapRequestBearer } from './map-request-auth.ts';

type PurchaseResult = 'purchased' | 'partial' | 'unavailable' | 'cancelled';
type ProvisionalResult = 'partial' | 'unavailable' | null;
type TaskVersion = { taskId: string; version: string };

export type FieldTaskState = TaskVersion & {
  assigneeIds?: string[];
  boothPurchase?: BoothPurchaseSummary;
  boothProductEdit?: BoothProductEdit;
  settlementFrozen?: boolean;
  settlementLocationLocked?: boolean;
  executionStatus: 'assigned' | 'en_route' | 'queuing' | 'buying' | 'done';
  resultStatus: 'not_recorded' | PurchaseResult;
  provisional: ProvisionalResult;
  purchase: null | {
    id: string;
    quantity: number;
    unitPriceMinor: number | null;
    amountMinor: number | null;
    note: string;
    resultStatus: PurchaseResult;
    recordedBy: string;
    recordedAt: string;
  };
};

export type FieldOperationsSnapshot = Partial<ResolvedEventPreferences> & {
  priorityMode?: EventPriorityMode;
  priorityDisplayStyle?: ResolvedPriorityDisplayStyle;
  tasks: FieldTaskState[];
  boothExpenses?: { receiptId: string; eventDay: string | null; amountMinor: number | null }[];
  unallocatedItems?: readonly {
    id: string;
    receiptId: string;
    eventDay: string | null;
    hallName: string;
    boothCode: string;
    boothName?: string | null;
    itemName: string;
    unitLabel: string;
    quantity: number;
    unitPriceMinor: number | null;
    amountMinor: number | null;
  }[];
  revision: string;
  startsAt: string | null;
  canWrite: boolean;
  canFinalize: boolean;
  canManageEvent?: boolean;
  finalized: boolean;
  frozenDays?: (string | null)[];
  settlementId: string | null;
  remainingCount: number;
  pendingPriceCount: number;
  knownTotalMinor: number | null;
  totalMinor: number | null;
};

export type FieldOperation =
  | ({ type: 'assign'; assigneeIds: string[] } & TaskVersion)
  | ({ type: 'record'; quantity: number; unitPriceMinor: number | null; note: string; resultStatus: PurchaseResult } & TaskVersion)
  | ({ type: 'mark'; mark: ProvisionalResult } & TaskVersion)
  | { type: 'add'; boothId: string; itemName: string; quantity: number; unitPriceMinor: number | null; customerName: string; note: string;
      referenceUnitPriceMinor?: number | null; productImages?: string[]; temporaryTaskId?: string }
  | { type: 'finalize'; expectedRevision: string };

export type FieldOperationReceipt = {
  revision: string;
  taskId?: string;
  taskVersion?: string;
  purchaseId?: string;
  settlementId?: string;
  totalMinor?: number;
};

type RequestOptions = { expectedUserId?: string; signal?: AbortSignal };
const revision = /^(0|[1-9]\d*)$/;
const isMinor = (amount: unknown): amount is number | null =>
  amount === null || (typeof amount === 'number' && Number.isSafeInteger(amount) && amount >= 0);

function validUnallocatedItems(items: unknown) {
  return items === undefined || (Array.isArray(items) && items.every(item => item &&
    typeof item.id === 'string' && typeof item.receiptId === 'string' &&
    (item.eventDay === null || typeof item.eventDay === 'string') &&
    typeof item.hallName === 'string' && typeof item.boothCode === 'string' &&
    (item.boothName == null || typeof item.boothName === 'string') &&
    typeof item.itemName === 'string' && typeof item.unitLabel === 'string' &&
    Number.isInteger(item.quantity) && item.quantity >= 0 && item.quantity <= 1_000_000 &&
    isMinor(item.unitPriceMinor) && isMinor(item.amountMinor)));
}

export class FieldReadAccessError extends Error {}
export class FieldWriteRejectedError extends Error {}

export async function withFieldRequestDeadline<T>(lifetime: AbortSignal, run: (signal: AbortSignal) => Promise<T>, timeoutMs = 15_000) {
  lifetime.throwIfAborted();
  const request = new AbortController();
  const cancel = () => request.abort(lifetime.reason);
  const timer = setTimeout(() => request.abort(new Error('连接超时，未及时收到服务器响应。')), timeoutMs);
  lifetime.addEventListener('abort', cancel, { once: true });
  const stopped = new Promise<never>((_, reject) => {
    request.signal.addEventListener('abort', () => reject(request.signal.reason), { once: true });
  });
  try { return await Promise.race([stopped, run(request.signal)]); }
  finally {
    clearTimeout(timer);
    lifetime.removeEventListener('abort', cancel);
  }
}

export async function loadFieldOperations(
  client: SupabaseClient, teamId: string, eventId: string, signal: AbortSignal, expectedUserId?: string,
): Promise<FieldOperationsSnapshot> {
  const bearer = expectedUserId ? await mapRequestBearer(client, expectedUserId, signal) : undefined;
  const request = client.rpc('field_snapshot', { p_team_id: teamId, p_event_id: eventId }).abortSignal(signal);
  if (bearer) request.setHeader('Authorization', bearer);
  const { data, error } = await request;
  signal.throwIfAborted();
  if (expectedUserId) await mapRequestBearer(client, expectedUserId, signal);
  if (error?.code === '42501') throw new FieldReadAccessError('当前账号无权查看本场活动的购买记录。');
  if (error || !Array.isArray(data?.tasks) || typeof data.revision !== 'string' || !revision.test(data.revision)
    || typeof data.finalized !== 'boolean' || typeof data.canWrite !== 'boolean' || typeof data.canFinalize !== 'boolean'
    || !isMinor(data.totalMinor) || !isMinor(data.knownTotalMinor) || !validUnallocatedItems(data.unallocatedItems)) {
    throw new Error('现场购买记录暂时无法读取，请刷新重试。');
  }
  const decodedPriorityMode = decodeEventPriorityMode(data.priorityMode);
  const decodedPriorityDisplayStyle = decodeResolvedPriorityDisplayStyle(data.priorityDisplayStyle);
  const preferences = readEventPreferences(data);
  publishFieldSnapshotPriorityDisplay(teamId, eventId, {
    mapBoothHyphenated: preferences.mapBoothHyphenated,
    priorityMode: decodedPriorityMode,
    priorityDisplayStyle: decodedPriorityDisplayStyle,
  });
  return {
    ...data,
    ...preferences,
    priorityMode: decodedPriorityMode,
    priorityDisplayStyle: decodedPriorityDisplayStyle,
  } as FieldOperationsSnapshot;
}

export type FieldSnapshotPriorityDisplay = {
  mapBoothHyphenated?: boolean;
  priorityMode: EventPriorityMode;
  priorityDisplayStyle: ResolvedPriorityDisplayStyle;
};

const fieldPriorityDisplayStore = new Map<string, FieldSnapshotPriorityDisplay>();
const fieldPriorityDisplayListeners = new Map<string, Set<() => void>>();

function fieldPriorityDisplayKey(teamId: string, eventId: string): string {
  return `${teamId}:${eventId}`;
}

function publishFieldSnapshotPriorityDisplay(
  teamId: string,
  eventId: string,
  next: FieldSnapshotPriorityDisplay,
): void {
  const key = fieldPriorityDisplayKey(teamId, eventId);
  const prev = fieldPriorityDisplayStore.get(key);
  if (
    prev
    && prev.mapBoothHyphenated === next.mapBoothHyphenated
    && prev.priorityMode === next.priorityMode
    && JSON.stringify(prev.priorityDisplayStyle) === JSON.stringify(next.priorityDisplayStyle)
  ) {
    return;
  }
  fieldPriorityDisplayStore.set(key, next);
  const listeners = fieldPriorityDisplayListeners.get(key);
  if (listeners) {
    for (const listener of listeners) listener();
  }
}

export function getFieldSnapshotPriorityDisplay(
  teamId: string,
  eventId: string,
): FieldSnapshotPriorityDisplay | undefined {
  return fieldPriorityDisplayStore.get(fieldPriorityDisplayKey(teamId, eventId));
}

export function subscribeFieldSnapshotPriorityDisplay(
  teamId: string,
  eventId: string,
  listener: () => void,
): () => void {
  const key = fieldPriorityDisplayKey(teamId, eventId);
  let set = fieldPriorityDisplayListeners.get(key);
  if (!set) {
    set = new Set();
    fieldPriorityDisplayListeners.set(key, set);
  }
  set.add(listener);
  return () => {
    const current = fieldPriorityDisplayListeners.get(key);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) fieldPriorityDisplayListeners.delete(key);
  };
}

export async function executeFieldOperation(
  client: SupabaseClient, teamId: string, eventId: string, operationId: string, command: FieldOperation,
  { expectedUserId, signal }: RequestOptions = {},
): Promise<FieldOperationReceipt> {
  signal?.throwIfAborted();
  const payload = structuredClone(command);
  async function requireSession() {
    if (!expectedUserId) return;
    try { return await mapRequestBearer(client, expectedUserId, signal); }
    catch {
      signal?.throwIfAborted();
      throw new Error('暂时无法确认当前登录，请检查账号后重试。');
    }
  }
  const bearer = await requireSession();
  const request = client.rpc('field_command', {
    p_team_id: teamId, p_event_id: eventId, p_operation_id: operationId, p_command: payload,
  });
  if (bearer) request.setHeader('Authorization', bearer);
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  signal?.throwIfAborted();
  await requireSession();
  if (error?.code === '42501') throw new FieldWriteRejectedError(command.type === 'assign'
    ? '当前账号或所选队友已无法操作这项任务。' : '当前账号无权执行此操作。');
  if (isConflictCode(error?.code)) throw new FieldWriteRejectedError('任务或活动记录已变更，请刷新后核对。');
  if (error?.code === '23503' && command.type === 'add') throw new FieldWriteRejectedError('商品图尚未保存，请保留图片后重试。');
  if (error?.code === '23P01' && command.type === 'add') throw new FieldWriteRejectedError(
    error.message === 'An independent booth task already uses one of these halves.'
      ? '这个合摊的半摊已有独立任务，请刷新后核对摊位。'
      : '该半摊已有合摊任务，请刷新后从地图打开合摊。');
  if (error?.code === '23514') throw new FieldWriteRejectedError(command.type === 'finalize'
    ? '还有需求未记录或价格待补，或活动已结算。请刷新并核对。'
    : '活动已结束或此记录不符合保存条件，请刷新并核对。');
  if (error && ['22023', '22P02', '22003'].includes(error.code)) throw new FieldWriteRejectedError('请核对任务、数量、价格或输入内容。');
  if (error?.code === '23505') throw new FieldWriteRejectedError('此操作编号已经保存过其他内容，请刷新核对。');
  if (error || typeof data?.revision !== 'string' || !revision.test(data.revision)) {
    throw new Error('保存结果暂未确认，请重试同一次操作。');
  }
  if (command.type === 'record') {
    const nextVersion = revision.test(command.version) ? (BigInt(command.version) + 1n).toString() : undefined;
    if (!nextVersion || data.taskId !== command.taskId || typeof data.purchaseId !== 'string' || !data.purchaseId
      || (data.taskVersion != null && data.taskVersion !== nextVersion)) {
      throw new Error('服务器回执暂未确认，请重试同一次购买记录。');
    }
    // Older accepted purchase receipts omitted the version, but still identify the purchase and task.
    return { ...data, taskVersion: nextVersion } as FieldOperationReceipt;
  }
  if (data.taskVersion !== undefined && (typeof data.taskVersion !== 'string' || !revision.test(data.taskVersion))) {
    throw new Error('保存结果暂未确认，请重试同一次操作。');
  }
  return data as FieldOperationReceipt;
}

export function subscribeFieldOperations(client: SupabaseClient, eventId: string, refresh: (revision?: string) => void): () => void {
  const channel = client.channel(`field-changes:${eventId}`)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'event_changes', filter: `event_id=eq.${eventId}` }, payload => {
      const revision = payload.new.revision;
      refresh(typeof revision === 'string' || Number.isSafeInteger(revision) ? String(revision) : undefined);
    })
    .subscribe(status => { if (status === 'SUBSCRIBED') refresh(); });
  return () => { void client.removeChannel(channel); };
}
