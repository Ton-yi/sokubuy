/**
 * Schema, snapshot builders, and JSON export/import validation for read-only manual task checkpoints.
 *
 * Node-safe (`node --experimental-strip-types --test`): zero React, CSS, Dexie,
 * or browser-only APIs; explicit `.ts` extensions and erasable TypeScript only.
 */
import { isDemandPriority, type DemandPriority } from '../domain/priority.ts';
import type { CloudDemandTask } from './cloud-demand.ts';
import type { FieldTaskState } from './field-operations.ts';
import { formatJstTimeParts } from './field-task-activity-log-view.ts';
import {
  EXECUTION_STATUS_LABELS,
  RESULT_STATUS_LABELS,
  compareCheckpointTasks,
} from './task-manual-checkpoints-diff.ts';

export {
  EXECUTION_STATUS_LABELS,
  RESULT_STATUS_LABELS,
  collectCheckpointDays,
  compareCheckpointTasks,
  diffCheckpointAgainstCurrent,
  filterCheckpointDiffByDay,
  formatCheckpointLocation,
  formatCheckpointPrice,
  formatCheckpointTaskTitle,
  type CheckpointDiffResult,
  type CheckpointDiffSummary,
  type CheckpointFieldDelta,
  type CheckpointFieldKey,
  type CheckpointPurchaseFieldKey,
  type CheckpointSpecFieldKey,
  type CheckpointTaskDelta,
} from './task-manual-checkpoints-diff.ts';

export const TASK_CHECKPOINT_FORMAT = 'sokubuy.task-checkpoint.v1' as const;
export const MAX_CHECKPOINT_NOTE_LENGTH = 120;

export type CheckpointExecutionStatus = CloudDemandTask['executionStatus'];
export type CheckpointResultStatus = CloudDemandTask['resultStatus'];

export type CheckpointTaskSnapshot = {
  taskId: string;
  eventDay: string | null;
  venueName: string;
  hallName: string;
  boothCode: string;
  boothName: string | null;
  customerName: string;
  itemName: string;
  quantityRequested: number;
  unitLabel: string;
  referenceUnitPriceMinor: number | null;
  maxUnitPriceMinor: number | null;
  priority: DemandPriority;
  note: string | null;
  executionStatus: CheckpointExecutionStatus;
  resultStatus: CheckpointResultStatus;
  purchasedQuantity: number | null;
  actualUnitPriceMinor: number | null;
  actualAmountMinor: number | null;
  recordedAt: string | null;
};

export type TaskManualCheckpoint = {
  format: typeof TASK_CHECKPOINT_FORMAT;
  checkpointId: string;
  teamId: string;
  eventId: string;
  createdAt: string;
  createdBy: string;
  note: string;
  taskCount: number;
  tasks: CheckpointTaskSnapshot[];
};

export type CheckpointImportResult =
  | { ok: true; checkpoint: TaskManualCheckpoint; crossEventWarning: string | null }
  | { ok: false; error: string };

const isNonNegativeInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isNullableNonNegativeInt = (v: unknown): v is number | null => v === null || isNonNegativeInt(v);
const isNullableString = (v: unknown): v is string | null => v === null || typeof v === 'string';
const normalizeOptionalText = (v: string | null | undefined): string | null => {
  if (typeof v !== 'string') return null;
  const trimmed = v.trim();
  return trimmed ? trimmed : null;
};
const isExecutionStatus = (v: unknown): v is CheckpointExecutionStatus =>
  typeof v === 'string' && Object.hasOwn(EXECUTION_STATUS_LABELS, v);
const isResultStatus = (v: unknown): v is CheckpointResultStatus =>
  typeof v === 'string' && Object.hasOwn(RESULT_STATUS_LABELS, v);

export function buildCheckpointTasks(
  demandTasks: readonly CloudDemandTask[],
  fieldStates: readonly FieldTaskState[],
): CheckpointTaskSnapshot[] {
  const stateById = new Map<string, FieldTaskState>();
  for (const state of fieldStates) stateById.set(state.taskId, state);

  return demandTasks.map(row => {
    const state = stateById.get(row.taskId);
    const purchase = state?.purchase ?? null;
    const executionStatus = state?.executionStatus ?? row.executionStatus;
    const resultStatus = purchase?.resultStatus ?? state?.resultStatus ?? row.resultStatus;
    return {
      taskId: row.taskId,
      eventDay: normalizeOptionalText(row.eventDay),
      venueName: row.venueName ?? '',
      hallName: row.hallName ?? '',
      boothCode: row.boothCode ?? '',
      boothName: normalizeOptionalText(row.boothName),
      customerName: row.customerName ?? '',
      itemName: row.itemName ?? '',
      quantityRequested: isNonNegativeInt(row.quantityRequested) ? row.quantityRequested : 0,
      unitLabel: row.unitLabel?.trim() || '件',
      referenceUnitPriceMinor: isNonNegativeInt(row.referenceUnitPriceMinor) ? row.referenceUnitPriceMinor : null,
      maxUnitPriceMinor: isNonNegativeInt(row.maxUnitPriceMinor) ? row.maxUnitPriceMinor : null,
      priority: isDemandPriority(row.priority) ? row.priority : 'normal',
      note: normalizeOptionalText(row.note),
      executionStatus: isExecutionStatus(executionStatus) ? executionStatus : 'assigned',
      resultStatus: isResultStatus(resultStatus) ? resultStatus : 'not_recorded',
      purchasedQuantity: purchase && isNonNegativeInt(purchase.quantity) ? purchase.quantity : null,
      actualUnitPriceMinor: purchase && isNonNegativeInt(purchase.unitPriceMinor) ? purchase.unitPriceMinor : null,
      actualAmountMinor: purchase && isNonNegativeInt(purchase.amountMinor) ? purchase.amountMinor : null,
      recordedAt: purchase?.recordedAt ?? null,
    };
  }).sort(compareCheckpointTasks);
}

function generateCheckpointId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
  return `cp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function createTaskCheckpoint(params: {
  teamId: string;
  eventId: string;
  createdBy: string;
  note?: string;
  tasks: readonly CheckpointTaskSnapshot[];
  checkpointId?: string;
  createdAt?: string;
}): TaskManualCheckpoint {
  const tasks = [...params.tasks].sort(compareCheckpointTasks);
  return {
    format: TASK_CHECKPOINT_FORMAT,
    checkpointId: params.checkpointId?.trim() || generateCheckpointId(),
    teamId: params.teamId,
    eventId: params.eventId,
    createdAt: params.createdAt ?? new Date().toISOString(),
    createdBy: params.createdBy,
    note: (params.note ?? '').trim().slice(0, MAX_CHECKPOINT_NOTE_LENGTH),
    taskCount: tasks.length,
    tasks,
  };
}

export function serializeTaskCheckpoint(checkpoint: TaskManualCheckpoint): string {
  return JSON.stringify(checkpoint, null, 2);
}

export function buildCheckpointExportFilename(checkpoint: Pick<TaskManualCheckpoint, 'checkpointId' | 'createdAt'>): string {
  const parts = formatJstTimeParts(checkpoint.createdAt);
  const dateToken = parts.dateKey === 'invalid' ? '00000000' : parts.dateKey.replace(/-/gu, '');
  const timeToken = parts.timeText === '--:--:--' ? '0000' : parts.timeText.slice(0, 5).replace(':', '');
  const shortId = checkpoint.checkpointId.replace(/[^a-zA-Z0-9_-]/gu, '').slice(0, 8) || 'snapshot';
  return `sokubuy-checkpoint-${dateToken}-${timeToken}-${shortId}.json`;
}

function validateTaskSnapshot(raw: unknown): CheckpointTaskSnapshot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const t = raw as Record<string, unknown>;
  if (
    typeof t.taskId !== 'string' || !t.taskId.trim()
    || !isNullableString(t.eventDay)
    || typeof t.venueName !== 'string'
    || typeof t.hallName !== 'string'
    || typeof t.boothCode !== 'string'
    || !isNullableString(t.boothName)
    || typeof t.customerName !== 'string'
    || typeof t.itemName !== 'string'
    || !isNonNegativeInt(t.quantityRequested)
    || typeof t.unitLabel !== 'string'
    || !isNullableNonNegativeInt(t.referenceUnitPriceMinor)
    || !isNullableNonNegativeInt(t.maxUnitPriceMinor)
    || !isDemandPriority(t.priority)
    || !isNullableString(t.note)
    || !isExecutionStatus(t.executionStatus)
    || !isResultStatus(t.resultStatus)
    || !isNullableNonNegativeInt(t.purchasedQuantity)
    || !isNullableNonNegativeInt(t.actualUnitPriceMinor)
    || !isNullableNonNegativeInt(t.actualAmountMinor)
    || !isNullableString(t.recordedAt)
  ) return null;
  return {
    taskId: t.taskId,
    eventDay: t.eventDay,
    venueName: t.venueName,
    hallName: t.hallName,
    boothCode: t.boothCode,
    boothName: t.boothName,
    customerName: t.customerName,
    itemName: t.itemName,
    quantityRequested: t.quantityRequested,
    unitLabel: t.unitLabel || '件',
    referenceUnitPriceMinor: t.referenceUnitPriceMinor,
    maxUnitPriceMinor: t.maxUnitPriceMinor,
    priority: t.priority,
    note: t.note,
    executionStatus: t.executionStatus,
    resultStatus: t.resultStatus,
    purchasedQuantity: t.purchasedQuantity,
    actualUnitPriceMinor: t.actualUnitPriceMinor,
    actualAmountMinor: t.actualAmountMinor,
    recordedAt: t.recordedAt,
  };
}

export function parseTaskCheckpointJson(
  rawText: string,
  currentScope?: { teamId: string; eventId: string },
): CheckpointImportResult {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    return { ok: false, error: '导入文件内容为空，请选择有效的检查点 JSON 文件。' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: '文件不是合法的 JSON 格式，请确认未损坏或截断。' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: '检查点数据结构无效，应为 JSON 对象。' };
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.format !== TASK_CHECKPOINT_FORMAT) {
    return { ok: false, error: '文件格式不受支持，请选择由ソクバイ导出的手动检查点 JSON 文件。' };
  }
  if (
    typeof obj.checkpointId !== 'string' || !obj.checkpointId.trim()
    || typeof obj.teamId !== 'string' || !obj.teamId.trim()
    || typeof obj.eventId !== 'string' || !obj.eventId.trim()
    || typeof obj.createdAt !== 'string' || !Number.isFinite(Date.parse(obj.createdAt))
    || typeof obj.createdBy !== 'string'
    || typeof obj.note !== 'string'
    || !Array.isArray(obj.tasks)
    || !isNonNegativeInt(obj.taskCount)
    || obj.taskCount !== obj.tasks.length
  ) {
    return { ok: false, error: '检查点元数据缺失或任务数量不一致，请核对文件内容。' };
  }
  const tasks: CheckpointTaskSnapshot[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < obj.tasks.length; i += 1) {
    const valid = validateTaskSnapshot(obj.tasks[i]);
    if (!valid) return { ok: false, error: `第 ${i + 1} 条任务快照字段不合法，无法用于比对。` };
    if (seenIds.has(valid.taskId)) return { ok: false, error: `检查点包含重复任务编号（${valid.taskId}），已拒绝载入。` };
    seenIds.add(valid.taskId);
    tasks.push(valid);
  }
  const checkpoint: TaskManualCheckpoint = {
    format: TASK_CHECKPOINT_FORMAT,
    checkpointId: obj.checkpointId,
    teamId: obj.teamId,
    eventId: obj.eventId,
    createdAt: obj.createdAt,
    createdBy: obj.createdBy,
    note: obj.note.slice(0, MAX_CHECKPOINT_NOTE_LENGTH),
    taskCount: tasks.length,
    tasks,
  };
  const crossEventWarning = currentScope && (checkpoint.teamId !== currentScope.teamId || checkpoint.eventId !== currentScope.eventId)
    ? '该检查点文件来自其他活动或团队，当前仅支持临时只读比对，不可写入本场活动的本地检查点列表。'
    : null;
  return { ok: true, checkpoint, crossEventWarning };
}
