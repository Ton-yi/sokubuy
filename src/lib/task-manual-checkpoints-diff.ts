/**
 * Pure diff engine & display formatters for read-only manual task checkpoints.
 * Node-safe: zero React, CSS, Dexie, or browser-only APIs; runtime acyclic.
 */
import { PRIORITY_LABELS, type DemandPriority } from '../domain/priority.ts';
import type {
  CheckpointExecutionStatus,
  CheckpointResultStatus,
  CheckpointTaskSnapshot,
} from './task-manual-checkpoints.ts';

export const EXECUTION_STATUS_LABELS: Readonly<Record<CheckpointExecutionStatus, string>> = Object.freeze({
  assigned: '待处理',
  en_route: '前往中',
  queuing: '排队中',
  buying: '购买中',
  done: '已完成',
});

export const RESULT_STATUS_LABELS: Readonly<Record<CheckpointResultStatus, string>> = Object.freeze({
  not_recorded: '未记录',
  purchased: '买全',
  partial: '少货',
  unavailable: '无货',
  cancelled: '取消',
});

export type CheckpointSpecFieldKey =
  | 'eventDay'
  | 'venueName'
  | 'hallName'
  | 'boothCode'
  | 'boothName'
  | 'customerName'
  | 'itemName'
  | 'quantityRequested'
  | 'unitLabel'
  | 'referenceUnitPriceMinor'
  | 'maxUnitPriceMinor'
  | 'priority';

export type CheckpointPurchaseFieldKey =
  | 'resultStatus'
  | 'executionStatus'
  | 'purchasedQuantity'
  | 'actualUnitPriceMinor'
  | 'actualAmountMinor';

export type CheckpointFieldKey = CheckpointSpecFieldKey | CheckpointPurchaseFieldKey;

export type CheckpointFieldDelta<K extends CheckpointFieldKey = CheckpointFieldKey> = {
  field: K;
  label: string;
  beforeRaw: string | number | null;
  afterRaw: string | number | null;
  beforeText: string;
  afterText: string;
};

export type CheckpointTaskDelta<K extends CheckpointFieldKey = CheckpointFieldKey> = {
  taskId: string;
  baseline: CheckpointTaskSnapshot;
  current: CheckpointTaskSnapshot;
  deltas: CheckpointFieldDelta<K>[];
  hasBothSpecAndPurchaseChanges: boolean;
};

export type CheckpointDiffSummary = {
  baselineCount: number;
  currentCount: number;
  addedCount: number;
  removedCount: number;
  changedCount: number;
  purchaseProgressCount: number;
  unchangedCount: number;
  totalDiffItems: number;
};

export type CheckpointDiffResult = {
  added: CheckpointTaskSnapshot[];
  removed: CheckpointTaskSnapshot[];
  changed: CheckpointTaskDelta<CheckpointSpecFieldKey>[];
  purchaseProgress: CheckpointTaskDelta<CheckpointPurchaseFieldKey>[];
  unchangedCount: number;
  summary: CheckpointDiffSummary;
};

const yenFormatter = new Intl.NumberFormat('ja-JP');
const asciiCmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function compareCheckpointTasks(a: CheckpointTaskSnapshot, b: CheckpointTaskSnapshot): number {
  return asciiCmp(a.eventDay ?? '\uffff', b.eventDay ?? '\uffff')
    || asciiCmp(a.hallName, b.hallName)
    || asciiCmp(a.boothCode, b.boothCode)
    || asciiCmp(a.taskId, b.taskId);
}

export function formatCheckpointPrice(minor: number | null, emptyLabel = '未填写', showFreeLabel = true): string {
  if (minor === null) return emptyLabel;
  if (minor === 0) return showFreeLabel ? '¥0（無料）' : '¥0';
  return `¥${yenFormatter.format(minor)}`;
}

export function formatCheckpointTaskTitle(task: Pick<CheckpointTaskSnapshot, 'itemName'>): string {
  return task.itemName.trim() || '纯摊位任务';
}

export function formatCheckpointLocation(task: Pick<CheckpointTaskSnapshot, 'eventDay' | 'hallName' | 'boothCode'>): string {
  return [task.eventDay, task.hallName, task.boothCode].filter(Boolean).join(' · ');
}

function formatActualPrice(minor: number | null, purchasedQuantity: number | null): string {
  if (minor !== null) return formatCheckpointPrice(minor, '未记录', false);
  if (purchasedQuantity === null) return '未记录';
  return purchasedQuantity > 0 ? '待补价' : '—';
}

function pushDelta<K extends CheckpointFieldKey>(
  list: CheckpointFieldDelta<K>[],
  field: K,
  label: string,
  beforeRaw: string | number | null,
  afterRaw: string | number | null,
  formatBefore: (v: string | number | null) => string,
  formatAfter: (v: string | number | null) => string = formatBefore,
) {
  if (beforeRaw === afterRaw) return;
  list.push({
    field,
    label,
    beforeRaw,
    afterRaw,
    beforeText: formatBefore(beforeRaw),
    afterText: formatAfter(afterRaw),
  });
}

export function diffCheckpointAgainstCurrent(
  baselineTasks: readonly CheckpointTaskSnapshot[],
  currentTasks: readonly CheckpointTaskSnapshot[],
): CheckpointDiffResult {
  const baseMap = new Map<string, CheckpointTaskSnapshot>();
  for (const task of baselineTasks) baseMap.set(task.taskId, task);
  const currMap = new Map<string, CheckpointTaskSnapshot>();
  for (const task of currentTasks) currMap.set(task.taskId, task);

  const added: CheckpointTaskSnapshot[] = [];
  const removed: CheckpointTaskSnapshot[] = [];
  const changed: CheckpointTaskDelta<CheckpointSpecFieldKey>[] = [];
  const purchaseProgress: CheckpointTaskDelta<CheckpointPurchaseFieldKey>[] = [];
  let unchangedCount = 0;

  for (const curr of currentTasks) {
    if (!baseMap.has(curr.taskId)) added.push(curr);
  }

  for (const base of baselineTasks) {
    const curr = currMap.get(base.taskId);
    if (!curr) {
      removed.push(base);
      continue;
    }

    const baseUnit = base.unitLabel || '件';
    const currUnit = curr.unitLabel || '件';
    const spec: CheckpointFieldDelta<CheckpointSpecFieldKey>[] = [];
    pushDelta(spec, 'eventDay', '活动日', base.eventDay, curr.eventDay, v => (v ? String(v) : '未定日期'));
    pushDelta(spec, 'venueName', '会场', base.venueName, curr.venueName, v => (v ? String(v) : '未指定会场'));
    pushDelta(spec, 'hallName', '展厅', base.hallName, curr.hallName, v => (v ? String(v) : '未分厅'));
    pushDelta(spec, 'boothCode', '摊位号', base.boothCode, curr.boothCode, v => (v ? String(v) : '未指定摊位'));
    pushDelta(spec, 'boothName', '社团名', base.boothName, curr.boothName, v => (v ? String(v) : '未填社团名'));
    pushDelta(spec, 'customerName', '客户', base.customerName, curr.customerName, v => (v ? String(v) : '未指定客户'));
    pushDelta(spec, 'itemName', '商品名', base.itemName, curr.itemName, v => (v ? String(v) : '纯摊位任务'));
    pushDelta(spec, 'quantityRequested', '需求数量', base.quantityRequested, curr.quantityRequested,
      v => `${v} ${baseUnit}`, v => `${v} ${currUnit}`);
    pushDelta(spec, 'unitLabel', '单位', base.unitLabel, curr.unitLabel, v => (v ? String(v) : '件'));
    pushDelta(spec, 'referenceUnitPriceMinor', '参考单价', base.referenceUnitPriceMinor, curr.referenceUnitPriceMinor,
      v => formatCheckpointPrice(v as number | null, '未填写', true));
    pushDelta(spec, 'maxUnitPriceMinor', '最高单价', base.maxUnitPriceMinor, curr.maxUnitPriceMinor,
      v => formatCheckpointPrice(v as number | null, '无上限', true));
    pushDelta(spec, 'priority', '优先级', base.priority, curr.priority,
      v => PRIORITY_LABELS[v as DemandPriority] ?? String(v));

    const pur: CheckpointFieldDelta<CheckpointPurchaseFieldKey>[] = [];
    pushDelta(pur, 'resultStatus', '购买结果', base.resultStatus, curr.resultStatus,
      v => RESULT_STATUS_LABELS[v as CheckpointResultStatus] ?? String(v));
    pushDelta(pur, 'executionStatus', '执行状态', base.executionStatus, curr.executionStatus,
      v => EXECUTION_STATUS_LABELS[v as CheckpointExecutionStatus] ?? String(v));
    pushDelta(pur, 'purchasedQuantity', '实购数量', base.purchasedQuantity, curr.purchasedQuantity,
      v => (v === null ? '未记录' : `${v} ${baseUnit}`),
      v => (v === null ? '未记录' : `${v} ${currUnit}`));
    pushDelta(pur, 'actualUnitPriceMinor', '实际单价', base.actualUnitPriceMinor, curr.actualUnitPriceMinor,
      v => formatActualPrice(v as number | null, base.purchasedQuantity),
      v => formatActualPrice(v as number | null, curr.purchasedQuantity));
    pushDelta(pur, 'actualAmountMinor', '实际金额', base.actualAmountMinor, curr.actualAmountMinor,
      v => formatActualPrice(v as number | null, base.purchasedQuantity),
      v => formatActualPrice(v as number | null, curr.purchasedQuantity));

    const both = spec.length > 0 && pur.length > 0;
    if (spec.length > 0) {
      changed.push({ taskId: base.taskId, baseline: base, current: curr, deltas: spec, hasBothSpecAndPurchaseChanges: both });
    }
    if (pur.length > 0) {
      purchaseProgress.push({ taskId: base.taskId, baseline: base, current: curr, deltas: pur, hasBothSpecAndPurchaseChanges: both });
    }
    if (!spec.length && !pur.length) unchangedCount += 1;
  }

  added.sort(compareCheckpointTasks);
  removed.sort(compareCheckpointTasks);
  changed.sort((a, b) => compareCheckpointTasks(a.current, b.current));
  purchaseProgress.sort((a, b) => compareCheckpointTasks(a.current, b.current));

  return {
    added,
    removed,
    changed,
    purchaseProgress,
    unchangedCount,
    summary: {
      baselineCount: baselineTasks.length,
      currentCount: currentTasks.length,
      addedCount: added.length,
      removedCount: removed.length,
      changedCount: changed.length,
      purchaseProgressCount: purchaseProgress.length,
      unchangedCount,
      totalDiffItems: added.length + removed.length + changed.length + purchaseProgress.length,
    },
  };
}

export function collectCheckpointDays(
  baselineTasks: readonly CheckpointTaskSnapshot[],
  currentTasks: readonly CheckpointTaskSnapshot[],
): string[] {
  const days = new Set<string>();
  for (const task of baselineTasks) if (task.eventDay) days.add(task.eventDay);
  for (const task of currentTasks) if (task.eventDay) days.add(task.eventDay);
  return [...days].sort(asciiCmp);
}

export function filterCheckpointDiffByDay(diff: CheckpointDiffResult, eventDay: string | null): CheckpointDiffResult {
  if (!eventDay) return diff;
  const added = diff.added.filter(task => task.eventDay === eventDay);
  const removed = diff.removed.filter(task => task.eventDay === eventDay);
  const changed = diff.changed.filter(item => item.baseline.eventDay === eventDay || item.current.eventDay === eventDay);
  const purchaseProgress = diff.purchaseProgress.filter(
    item => item.baseline.eventDay === eventDay || item.current.eventDay === eventDay,
  );
  return {
    added,
    removed,
    changed,
    purchaseProgress,
    unchangedCount: diff.unchangedCount,
    summary: {
      ...diff.summary,
      addedCount: added.length,
      removedCount: removed.length,
      changedCount: changed.length,
      purchaseProgressCount: purchaseProgress.length,
      totalDiffItems: added.length + removed.length + changed.length + purchaseProgress.length,
    },
  };
}
