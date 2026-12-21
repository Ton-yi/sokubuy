/**
 * Pure view helpers for the task activity timeline (`FieldTaskActivityLog`).
 *
 * This module is imported directly by Node (`node --experimental-strip-types --test`):
 * keep it free of React, CSS and browser-only APIs, use explicit `.ts` extensions on
 * relative imports, `import type` for type-only imports, and only erasable TypeScript
 * syntax (no `enum`, no parameter properties).
 */
import { ledgerResultLabels } from './field-reconciliation.ts';
import { taskActivityFilters } from './field-task-activity-log.ts';
import type { TaskActivityEntry, TaskActivityKind, TaskActivitySubject } from './field-task-activity-log.ts';

/* --------------------------------------------------------------------------
   Action labels
   -------------------------------------------------------------------------- */

/** Human-readable label for every recorded command (31 commands). */
export const commandLabels: Readonly<Record<string, string>> = Object.freeze({
  commit_demand_import: '导入任务',
  task_entry_add: '添加任务',
  task_booth_edit: '编辑摊位资料与需求',
  field_add: '追加临时订单',
  field_claim: '旧版领取记录',
  field_handoff: '旧版交接记录',
  field_task_assign: '更新任务指派',
  field_record: '记录购买结果',
  field_booth_purchase: '记录摊位购买结果',
  field_booth_allocate: '分配少货商品',
  field_booth_complete: '完成摊位任务',
  field_booth_reopen: '取消摊位任务完成',
  field_mark: '更新购买标记',
  field_task_relocate: '调整任务位置',
  field_task_edit: '编辑商品与摊位',
  field_task_images: '更新任务图片',
  field_task_remove: '删除摊位任务',
  field_comment_add: '发表评论',
  field_comment_edit: '编辑评论',
  field_comment_remove: '删除评论',
  field_reconciliation_propose: '提出补正',
  field_reconciliation_confirm: '确认对照',
  field_finalize: '确认正式结算',
  field_formal_settlement_freeze: '确认并冻结当日结算',
  field_formal_settlement_propose: '提出结算后更正',
  field_formal_settlement_propose_transfer: '提出结算后移日',
  field_formal_settlement_approve: '批准正式结算更正',
  field_formal_settlement_reject: '驳回正式结算更正',
  customer_portal_add: '客户自主新增需求',
  customer_portal_edit: '客户自主编辑需求',
  customer_portal_remove: '客户自主撤回需求',
});

/** Fallback when neither the command nor the kind is known to this client build. */
export const unknownActionLabel = '其他操作';

/** Own-property lookup so commands like `constructor` never resolve to prototype members. */
function ownLabel(map: Readonly<Record<string, string | undefined>>, key: unknown): string | undefined {
  if (typeof key !== 'string' || !Object.hasOwn(map, key)) return undefined;
  const value = map[key];
  return typeof value === 'string' ? value : undefined;
}

export function getActivityActionLabel(entry: Pick<TaskActivityEntry, 'command' | 'kind'>): string {
  return ownLabel(commandLabels, entry.command) ?? ownLabel(taskActivityFilters, entry.kind) ?? unknownActionLabel;
}

/* --------------------------------------------------------------------------
   Filter rail options
   -------------------------------------------------------------------------- */

export type ActivityFilterOption = { value: TaskActivityKind | null; label: string };

/** `全部` followed by every server-side kind filter, in `taskActivityFilters` order. */
export const activityFilterOptions: readonly ActivityFilterOption[] = Object.freeze([
  { value: null, label: '全部' },
  ...(Object.keys(taskActivityFilters) as TaskActivityKind[]).map(value => ({ value, label: taskActivityFilters[value] })),
]);

export function formatLoadedCount(count: number, hasMore: boolean): string {
  return `已载入 ${count} 条${hasMore ? '+' : ''}`;
}

/* --------------------------------------------------------------------------
   Semantic classification
   -------------------------------------------------------------------------- */

export type ActivityTone = 'accent' | 'ok' | 'warn' | 'danger' | 'info' | 'neutral' | 'muted' | 'portal';
export type ActivityCategory = 'demand' | 'purchase' | 'field' | 'settlement' | 'portal' | 'comment' | 'removed';

export type ActivityClassification = {
  category: ActivityCategory;
  label: string;
  tone: ActivityTone;
  /** `customer_portal_*` commands: the customer acted through the self-service portal. */
  isCustomerPortal: boolean;
  /** Removals (task/comment deletion, customer withdrawing a demand). */
  isDestructive: boolean;
};

export const activityCategoryLabels: Readonly<Record<ActivityCategory, string>> = Object.freeze({
  demand: '需求变更',
  purchase: '现场购买',
  field: '现场操作',
  settlement: '对照结算',
  portal: '客户自主',
  comment: '评论',
  removed: '删除',
});

/** Concise labels for the field-operation kinds (category `field`). */
export const fieldOperationLabels: Readonly<Partial<Record<TaskActivityKind, string>>> = Object.freeze({
  assignment: '任务指派',
  mark: '状态标记',
  location: '调整位置',
  images: '任务图片',
});

const customerPortalCommands: ReadonlySet<string> = new Set([
  'customer_portal_add', 'customer_portal_edit', 'customer_portal_remove',
]);
const removalCommands: ReadonlySet<string> = new Set(['field_task_remove', 'field_comment_remove']);
const demandCommands: ReadonlySet<string> = new Set([
  'task_entry_add', 'task_booth_edit', 'commit_demand_import', 'field_add', 'field_task_edit',
]);

function classification(category: ActivityCategory, tone: ActivityTone, label = activityCategoryLabels[category],
  isDestructive = false): ActivityClassification {
  return { category, label, tone, isCustomerPortal: category === 'portal', isDestructive };
}

export function classifyActivityEntry(entry: Pick<TaskActivityEntry, 'command' | 'kind'>): ActivityClassification {
  const { command, kind } = entry;
  if (customerPortalCommands.has(command)) {
    return classification('portal', 'portal', activityCategoryLabels.portal, command === 'customer_portal_remove');
  }
  if (kind === 'removed' || removalCommands.has(command)) {
    return classification('removed', 'danger', activityCategoryLabels.removed, true);
  }
  if (kind === 'settlement') return classification('settlement', 'warn');
  if (kind === 'comment') return classification('comment', 'neutral');
  if (kind === 'created' || demandCommands.has(command)) return classification('demand', 'accent');
  if (kind === 'purchase') return classification('purchase', 'ok');
  return classification('field', 'info', ownLabel(fieldOperationLabels, kind) ?? activityCategoryLabels.field);
}

/* --------------------------------------------------------------------------
   Asia/Tokyo time formatting & date grouping
   -------------------------------------------------------------------------- */

/** Asia/Tokyo has been a fixed UTC+09:00 without DST since 1951. */
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

export const jstWeekdayLabels = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

export type JstTimeParts = { dateKey: string; dateLabel: string; timeText: string; fullText: string };

export const invalidJstDateKey = 'invalid';

function pad(value: number, length = 2): string {
  return String(value).padStart(length, '0');
}

export function formatJstTimeParts(occurredAt: string | null | undefined): JstTimeParts {
  const epoch = typeof occurredAt === 'string' && occurredAt.trim() ? Date.parse(occurredAt) : Number.NaN;
  const jst = new Date(Number.isFinite(epoch) ? epoch + JST_OFFSET_MS : Number.NaN);
  if (Number.isNaN(jst.getTime())) {
    return { dateKey: invalidJstDateKey, dateLabel: '日期未知', timeText: '--:--:--', fullText: '时间未知' };
  }
  const dateKey = `${pad(jst.getUTCFullYear(), 4)}-${pad(jst.getUTCMonth() + 1)}-${pad(jst.getUTCDate())}`;
  const timeText = `${pad(jst.getUTCHours())}:${pad(jst.getUTCMinutes())}:${pad(jst.getUTCSeconds())}`;
  return {
    dateKey,
    dateLabel: `${dateKey}（${jstWeekdayLabels[jst.getUTCDay()]}）`,
    timeText,
    fullText: `${dateKey} ${timeText} JST`,
  };
}

export type JstDateGroup<T = TaskActivityEntry> = { dateKey: string; dateLabel: string; entries: T[] };

/**
 * Groups entries by Asia/Tokyo calendar day. Groups appear in order of first occurrence and
 * entries keep their existing relative order, so each `dateKey` is unique (safe as a React key).
 */
export function groupEntriesByJstDate<T extends Pick<TaskActivityEntry, 'occurredAt'>>(entries: readonly T[]): JstDateGroup<T>[] {
  const groups: JstDateGroup<T>[] = [];
  const byKey = new Map<string, JstDateGroup<T>>();
  for (const entry of entries) {
    const { dateKey, dateLabel } = formatJstTimeParts(entry.occurredAt);
    let group = byKey.get(dateKey);
    if (!group) {
      group = { dateKey, dateLabel, entries: [] };
      byKey.set(dateKey, group);
      groups.push(group);
    }
    group.entries.push(entry);
  }
  return groups;
}

/* --------------------------------------------------------------------------
   Task subject details
   -------------------------------------------------------------------------- */

export type TaskLocationView = { from: string; to: string; isRelocated: boolean; display: string };

export function formatTaskLocation(
  task: Pick<TaskActivitySubject, 'eventDay' | 'boothCode' | 'toEventDay' | 'toBoothCode'>,
): TaskLocationView {
  const from = [task.eventDay, task.boothCode].filter(Boolean).join(' · ');
  const to = [task.toEventDay, task.toBoothCode].filter(Boolean).join(' · ');
  const isRelocated = Boolean(from && to && from !== to);
  return { from, to, isRelocated, display: isRelocated ? `${from} → ${to}` : from || to };
}

export type TaskResultTone = 'ok' | 'warn' | 'danger' | 'muted';
export type TaskResultView = { label: string; tone: TaskResultTone };

const resultTones: Readonly<Record<string, TaskResultTone>> = Object.freeze({
  purchased: 'ok',
  partial: 'warn',
  unavailable: 'danger',
  cancelled: 'muted',
});

export function getTaskResultTone(resultStatus: string | null | undefined): TaskResultView | null {
  const label = ownLabel(ledgerResultLabels, resultStatus);
  const tone = typeof resultStatus === 'string' && Object.hasOwn(resultTones, resultStatus)
    ? resultTones[resultStatus] : undefined;
  return label && tone ? { label, tone } : null;
}

export type TaskMetaBadgeKey = 'markCleared' | 'quantity' | 'assigneeCount' | 'imageCount';
export type TaskMetaBadge = { key: TaskMetaBadgeKey; label: string; tone: 'neutral' | 'muted' };

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** Metadata pills in a stable order: cleared mark, quantity, assignees, images. */
export function getTaskMetaBadges(
  task: Pick<TaskActivitySubject, 'markCleared' | 'quantity' | 'assigneeCount' | 'imageCount'>,
): TaskMetaBadge[] {
  const badges: TaskMetaBadge[] = [];
  if (task.markCleared) badges.push({ key: 'markCleared', label: '清除购买标记', tone: 'muted' });
  if (isCount(task.quantity)) badges.push({ key: 'quantity', label: `数量 ${task.quantity}`, tone: 'neutral' });
  if (isCount(task.assigneeCount)) {
    badges.push(task.assigneeCount > 0
      ? { key: 'assigneeCount', label: `已指派 ${task.assigneeCount} 人`, tone: 'neutral' }
      : { key: 'assigneeCount', label: '清除指派', tone: 'muted' });
  }
  if (isCount(task.imageCount)) badges.push({ key: 'imageCount', label: `${task.imageCount} 张图片`, tone: 'neutral' });
  return badges;
}

/* --------------------------------------------------------------------------
   Removed-task purchase audit
   -------------------------------------------------------------------------- */

export type RemovedPurchaseAuditView = {
  label: string;
  tone: 'warn' | 'danger';
  transferred: boolean;
};

/** ASCII `¥` + ja-JP grouping (`¥2,000`); `style: 'currency'` would render a full-width `￥`. */
const yenFormatter = new Intl.NumberFormat('ja-JP');

/** Fixed wording for voided records that carry no purchased quantity. */
const voidedWithoutQuantityLabels: Readonly<Record<string, string>> = Object.freeze({
  unavailable: '原记录（无货）已作废',
  cancelled: '原记录（取消）已作废',
  done: '原已完成记录已作废',
});

/**
 * Describes how a deleted task's recorded purchase was handled (`field_task_remove`):
 * transferred to the booth's unallocated goods (`warn`) or voided (`danger`).
 * Returns `null` when the task had no purchase.
 */
export function formatRemovedPurchaseAudit(
  task: Pick<
    TaskActivitySubject,
    'hadPurchase' | 'purchaseHandling' | 'removedQuantity' | 'removedAmountMinor' | 'removedResultStatus' | 'transferredToUnallocated'
  >,
): RemovedPurchaseAuditView | null {
  if (task.hadPurchase !== true) return null;
  const flooredQty = isCount(task.removedQuantity) ? Math.floor(task.removedQuantity) : 0;
  const qty = flooredQty > 0 ? flooredQty : null;
  const amountText = isCount(task.removedAmountMinor) && task.removedAmountMinor >= 0
    ? `¥${yenFormatter.format(task.removedAmountMinor)}` : null;

  if (task.transferredToUnallocated === true) {
    const subject = qty !== null
      ? (amountText ? `原已购 ${qty} 件 · ${amountText} ` : `原已购 ${qty} 件`)
      : (amountText ? `原购买记录 · ${amountText} ` : '原购买记录');
    return { label: `${subject}已转为摊位未分配商品`, tone: 'warn', transferred: true };
  }

  const voided = (label: string): RemovedPurchaseAuditView => ({ label, tone: 'danger', transferred: false });
  if (qty !== null) return voided(amountText ? `原已购 ${qty} 件 · ${amountText} 已作废` : `原已购 ${qty} 件已作废`);
  const fixed = ownLabel(voidedWithoutQuantityLabels, task.removedResultStatus);
  if (fixed) return voided(fixed);
  const statusLabel = ownLabel(ledgerResultLabels, task.removedResultStatus);
  if (statusLabel) {
    return voided(amountText ? `原购买记录（${statusLabel}）· ${amountText} 已作废` : `原购买记录（${statusLabel}）已作废`);
  }
  return voided(amountText ? `原购买记录 · ${amountText} 已作废` : '原购买记录已作废');
}

/* --------------------------------------------------------------------------
   Batch preview (multi-task entries)
   -------------------------------------------------------------------------- */

export const taskPreviewLimit = 2;
export const taskCollapseThreshold = 3;

export type EntryTaskSummary<T = TaskActivitySubject> = {
  visibleTasks: T[];
  /** Loaded tasks currently hidden behind the expand toggle. */
  hiddenLoadedCount: number;
  /** Tasks counted by the server but not shipped in `entry.tasks`. */
  unloadedCount: number;
  isCollapsible: boolean;
  totalCount: number;
};

/**
 * 1–3 loaded tasks are always shown in full. Larger batches preview the first `previewLimit`
 * tasks until expanded. `unloadedCount` reports tasks the server counted but did not include.
 */
export function summarizeEntryTasks<T>(entry: { tasks: readonly T[]; taskCount: number }, expanded: boolean,
  previewLimit = taskPreviewLimit, collapseThreshold = taskCollapseThreshold): EntryTaskSummary<T> {
  const loaded = entry.tasks.length;
  const limit = Math.max(0, Math.floor(previewLimit));
  const isCollapsible = loaded > collapseThreshold && loaded > limit;
  const collapsed = isCollapsible && !expanded;
  const declared = isCount(entry.taskCount) ? Math.floor(entry.taskCount) : loaded;
  const unloadedCount = Math.max(0, declared - loaded);
  return {
    visibleTasks: entry.tasks.slice(0, collapsed ? limit : loaded),
    hiddenLoadedCount: collapsed ? loaded - limit : 0,
    unloadedCount,
    isCollapsible,
    totalCount: loaded + unloadedCount,
  };
}

/* --------------------------------------------------------------------------
   Batch burst folding (consecutive same-actor import / bulk writes)
   -------------------------------------------------------------------------- */

const BATCH_FOLDABLE_COMMANDS: ReadonlySet<string> = new Set([
  'commit_demand_import',
  'task_entry_add',
  'task_booth_edit',
  'field_task_remove',
]);

export const DEFAULT_BATCH_FOLD_WINDOW_MS = 20_000;

export type ActivityTimelineItem =
  | { kind: 'single'; entry: TaskActivityEntry }
  | {
      kind: 'batch';
      key: string;
      occurredAt: string;
      actorName: string;
      entries: readonly TaskActivityEntry[];
      tasks: readonly (TaskActivitySubject & { actionLabel: string; command: string })[];
      totalTaskCount: number;
      addedCount: number;
      updatedCount: number;
      removedCount: number;
    };

/**
 * Folds consecutive same-actor batch demand/removal writes occurring within `windowMs`
 * (e.g., an Excel batch import/sync) into one collapsible timeline card with per-item detail.
 */
export function groupBatchActivityEntries(
  entries: readonly TaskActivityEntry[],
  windowMs = DEFAULT_BATCH_FOLD_WINDOW_MS,
): ActivityTimelineItem[] {
  const result: ActivityTimelineItem[] = [];
  let i = 0;
  while (i < entries.length) {
    const first = entries[i];
    if (!BATCH_FOLDABLE_COMMANDS.has(first.command)) {
      result.push({ kind: 'single', entry: first });
      i += 1;
      continue;
    }

    const firstEpoch = Date.parse(first.occurredAt);
    const firstDateKey = formatJstTimeParts(first.occurredAt).dateKey;
    const run: TaskActivityEntry[] = [first];
    let prevEpoch = firstEpoch;
    let j = i + 1;

    while (j < entries.length) {
      const next = entries[j];
      if (!BATCH_FOLDABLE_COMMANDS.has(next.command) || next.actorName !== first.actorName) break;
      const nextEpoch = Date.parse(next.occurredAt);
      const nextDateKey = formatJstTimeParts(next.occurredAt).dateKey;
      if (nextDateKey !== firstDateKey) break;
      if (Number.isFinite(prevEpoch) && Number.isFinite(nextEpoch) && Math.abs(prevEpoch - nextEpoch) > windowMs) break;
      run.push(next);
      prevEpoch = nextEpoch;
      j += 1;
    }

    if (run.length < 2) {
      result.push({ kind: 'single', entry: first });
      i += 1;
      continue;
    }

    let addedCount = 0;
    let updatedCount = 0;
    let removedCount = 0;
    let totalTaskCount = 0;
    const mergedTasks: (TaskActivitySubject & { actionLabel: string; command: string })[] = [];

    for (const item of run) {
      const count = isCount(item.taskCount) ? Math.max(Math.floor(item.taskCount), item.tasks.length) : item.tasks.length;
      totalTaskCount += count;
      if (item.command === 'task_entry_add' || item.command === 'commit_demand_import') addedCount += count;
      else if (item.command === 'field_task_remove') removedCount += count;
      else updatedCount += count;

      const actionLabel = getActivityActionLabel(item);
      for (const task of item.tasks) {
        mergedTasks.push({ ...task, actionLabel, command: item.command });
      }
    }

    result.push({
      kind: 'batch',
      key: `batch:${run[0].revision}:${run[run.length - 1].revision}`,
      occurredAt: run[0].occurredAt,
      actorName: first.actorName,
      entries: run,
      tasks: mergedTasks,
      totalTaskCount,
      addedCount,
      updatedCount,
      removedCount,
    });
    i = j;
  }
  return result;
}

/* --------------------------------------------------------------------------
   Actor avatar
   -------------------------------------------------------------------------- */

/** First letter/digit of the actor name (CJK kept as-is, Latin uppercased), or `?`. */
export function getActorInitial(actorName: string | null | undefined): string {
  const name = typeof actorName === 'string' ? actorName.trim() : '';
  if (!name) return '?';
  const chars = Array.from(name);
  const first = chars.find(char => /[\p{L}\p{N}]/u.test(char)) ?? chars[0];
  const upper = first.toUpperCase();
  return Array.from(upper).length === 1 ? upper : first;
}
