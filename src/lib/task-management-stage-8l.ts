import type { DemandPriority, FieldDemandImage } from './cloud-demand.ts';
import { customerNameKey, normalizeCustomerName } from './customer-selection-memory.ts';
import { orderPictureKey } from './field-order-notes.ts';
import type { FieldTaskLocationCommand, LocationTask, PurchaseDeletionHandling } from './field-task-location.ts';
import type { ManagedTask } from './task-management.ts';

export type ProtectedTaskReason = { task: ManagedTask; reason: string };

export type TaskDeleteClassification = {
  /** 普通尚未执行、可直接删除的任务 */
  deletable: ManagedTask[];
  /** 未结算锁定但已有购买记录或执行结果、需二次确认删除的任务 */
  transactedDeletableTasks: ManagedTask[];
  /** 全部允许删除的任务（保持原始顺序：`deletable` + `transactedDeletableTasks`） */
  allDeletable: ManagedTask[];
  /** 结算冻结／结算位置锁定／活动日锁定的任务，严禁删除 */
  settlementLockedTasks: ProtectedTaskReason[];
  /** 与 `settlementLockedTasks` 等价（受结算硬锁定而不可删的任务） */
  protectedTasks: ProtectedTaskReason[];
  /** 待删集合中是否包含需二次确认的已购／已记录任务 */
  requiresTransactedConfirmation: boolean;
  /** 选中任务全部可删（无结算硬锁定且至少 1 项可删） */
  canDeleteAll: boolean;
  /** 部分可删、部分受结算硬锁定阻断 */
  canDeletePartial: boolean;
};

/** Task already has a purchase record, a recorded result or was marked done. */
export function isTransactedTask(task: ManagedTask): boolean {
  const { state } = task;
  return state.purchase != null
    || state.boothPurchase != null
    || state.resultStatus !== 'not_recorded'
    || state.executionStatus === 'done';
}

function settlementLockReason(task: ManagedTask, lockedDays?: readonly (string | null)[]): string | null {
  const { row, state } = task;
  if (state.settlementFrozen) return '结算已冻结';
  if (state.settlementLocationLocked) return '结算位置已锁定';
  if (lockedDays && lockedDays.includes(row.eventDay ?? null)) return '活动日已锁定';
  return null;
}

/**
 * Classify tasks for deletion safety guardrails.
 * Settlement-locked tasks (frozen, location locked or locked day) can never be deleted,
 * even when they also carry purchases. Unlocked transacted tasks may be deleted only
 * after an explicit second confirmation choosing how to handle the purchase records.
 */
export function classifyTasksForDeletion(
  tasks: readonly ManagedTask[],
  lockedDays?: readonly (string | null)[],
): TaskDeleteClassification {
  const deletable: ManagedTask[] = [];
  const transactedDeletableTasks: ManagedTask[] = [];
  const allDeletable: ManagedTask[] = [];
  const settlementLockedTasks: ProtectedTaskReason[] = [];

  for (const task of tasks) {
    const lockReason = settlementLockReason(task, lockedDays);
    if (lockReason) {
      settlementLockedTasks.push({ task, reason: lockReason });
    } else if (isTransactedTask(task)) {
      transactedDeletableTasks.push(task);
      allDeletable.push(task);
    } else {
      deletable.push(task);
      allDeletable.push(task);
    }
  }

  return {
    deletable,
    transactedDeletableTasks,
    allDeletable,
    settlementLockedTasks,
    protectedTasks: settlementLockedTasks,
    requiresTransactedConfirmation: transactedDeletableTasks.length > 0,
    canDeleteAll: settlementLockedTasks.length === 0 && allDeletable.length > 0,
    canDeletePartial: settlementLockedTasks.length > 0 && allDeletable.length > 0,
  };
}

export type TransactedDeleteTaskSummary = {
  taskId: string;
  boothCode: string;
  itemName: string;
  customerName: string;
  statusLabel: string;
  purchasedQuantity: number | null;
  amountMinor: number | null;
  detailText: string;
};

const RESULT_LABELS: Record<string, string> = {
  purchased: '买全',
  partial: '少货',
  unavailable: '无货',
  cancelled: '取消',
};

const yenFormatter = new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 0 });

export function formatDeleteYen(amountMinor: number): string {
  return `¥${yenFormatter.format(amountMinor)}`;
}

function purchaseDetail(label: string, quantity: number | null, amountMinor: number | null): string {
  if (quantity == null || quantity <= 0) return label;
  const parts = [label, `实购 ${quantity} 件`];
  if (amountMinor != null) parts.push(formatDeleteYen(amountMinor));
  return parts.join(' · ');
}

/** Human-readable summary of what a transacted task already recorded, for the delete confirmation. */
export function summarizeTransactedDeleteTask(task: ManagedTask): TransactedDeleteTaskSummary {
  const { row, state } = task;
  const base = {
    taskId: row.taskId,
    boothCode: row.boothCode,
    itemName: row.itemName,
    customerName: normalizeCustomerName(row.customerName) || '未指定客户',
  };

  if (state.purchase != null) {
    const purchase = state.purchase;
    const statusLabel = RESULT_LABELS[purchase.resultStatus] ?? '已记录';
    const amountMinor = purchase.amountMinor
      ?? (purchase.unitPriceMinor != null ? purchase.unitPriceMinor * purchase.quantity : null);
    return {
      ...base,
      statusLabel,
      purchasedQuantity: purchase.quantity,
      amountMinor,
      detailText: purchaseDetail(statusLabel, purchase.quantity, amountMinor),
    };
  }

  if (state.boothPurchase != null) {
    const booth = state.boothPurchase;
    const product = booth.memberProductKey
      ? booth.products.find(item => item.key === booth.memberProductKey)
      : undefined;
    const quantity = product ? product.quantity : null;
    const amountMinor = product ? product.amountMinor ?? null : null;
    if (booth.memberPendingAllocation || booth.pendingAllocation) {
      const detail = quantity != null && quantity > 0
        ? purchaseDetail('摊位已购（待分配）', quantity, amountMinor)
        : '摊位已购（待分配）';
      return { ...base, statusLabel: '待分配', purchasedQuantity: quantity, amountMinor, detailText: detail };
    }
    const statusLabel = RESULT_LABELS[booth.outcome] ?? '已记录';
    return {
      ...base,
      statusLabel,
      purchasedQuantity: quantity,
      amountMinor,
      detailText: purchaseDetail(statusLabel, quantity, amountMinor),
    };
  }

  if (state.resultStatus !== 'not_recorded') {
    const statusLabel = RESULT_LABELS[state.resultStatus] ?? '已记录';
    return { ...base, statusLabel, purchasedQuantity: null, amountMinor: null, detailText: statusLabel };
  }

  return { ...base, statusLabel: '已完成', purchasedQuantity: null, amountMinor: null, detailText: '已完成' };
}

/**
 * Build the `remove` command for one batch. Only batches that actually contain transacted
 * tasks carry `allowTransacted` + `purchaseHandling`, so plain deletions stay unchanged.
 */
export function buildTaskRemoveCommand(
  tasks: readonly ManagedTask[],
  options: { transactedTaskIds?: ReadonlySet<string>; purchaseHandling: PurchaseDeletionHandling },
): FieldTaskLocationCommand {
  const ids = options.transactedTaskIds;
  const hasTransacted = tasks.some(task => (ids ? ids.has(task.row.taskId) : isTransactedTask(task)));
  const items = toLocationTasks(tasks);
  if (!hasTransacted) return { type: 'remove', items };
  return { type: 'remove', items, allowTransacted: true, purchaseHandling: options.purchaseHandling };
}

/**
 * Automatically chunk items into sequential batches of <= chunkSize (default 100).
 */
export function chunkLocationItems<T>(items: readonly T[], chunkSize = 100): T[][] {
  if (chunkSize < 1) throw new Error('chunkSize must be at least 1');
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}

export function toLocationTasks(tasks: readonly ManagedTask[]): LocationTask[] {
  return tasks.map(task => ({
    taskId: task.row.taskId,
    version: task.state.version,
  }));
}

// Each task owns its Storage paths. The booth writer uses the same upload filename
// when a single selected File is attached to several tasks in one customer section.
export function customerOrderPictures(tasks: readonly ManagedTask[]) {
  const images = new Map<string, FieldDemandImage>();
  const pathsByTask = new Map<string, Map<string, string>>();
  for (const { row } of tasks) {
    const paths = new Map<string, string>();
    for (const image of row.orderNoteImages ?? []) {
      const path = image.path || image.url;
      const key = orderPictureKey(image, row.taskId);
      const display = images.get(key) ?? image;
      images.set(key, display);
      paths.set(display.path || display.url, path);
    }
    pathsByTask.set(row.taskId, paths);
  }
  function forTask(taskId: string, selected: readonly (File | string)[]) {
    const paths = pathsByTask.get(taskId);
    const result: (File | string)[] = [];
    for (const picture of selected) {
      if (typeof picture !== 'string') result.push(picture);
      else {
        const own = paths?.get(picture);
        if (own) result.push(own);
      }
    }
    return result;
  }
  return { images: [...images.values()], forTask };
}

export type MergedCustomerGroup = {
  key: string;
  customerName: string;
  priority: DemandPriority;
  tasks: ManagedTask[];
  hasLockedTasks: boolean;
  allTasksLocked: boolean;
};

export function customerGroupKey(row: ManagedTask['row']): string {
  if (row.orderNoteCustomerId) return `id:${row.orderNoteCustomerId}`;
  if (row.customerDemandId) return `demand:${row.customerDemandId}`;
  return `name:${customerNameKey(row.customerName)}`;
}

export function groupBoothTasksByCustomer(
  tasks: readonly ManagedTask[],
): MergedCustomerGroup[] {
  const groups = new Map<string, MergedCustomerGroup>();

  for (const task of tasks) {
    const { row, state } = task;
    const cleanName = normalizeCustomerName(row.customerName) || '未指定客户';
    const key = customerGroupKey(row);

    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        customerName: cleanName,
        priority: row.priority ?? 'normal',
        tasks: [],
        hasLockedTasks: false,
        allTasksLocked: true,
      };
      groups.set(key, group);
    }

    const isLocked = Boolean(
      state.purchase != null ||
      state.resultStatus !== 'not_recorded' ||
      state.boothPurchase != null ||
      state.executionStatus === 'done' ||
      state.settlementFrozen,
    );

    group.tasks.push(task);
    if (isLocked) {
      group.hasLockedTasks = true;
    } else {
      group.allTasksLocked = false;
    }
  }

  // Preserve stable natural order of customer names
  return [...groups.values()].sort((a, b) =>
    a.customerName.localeCompare(b.customerName, undefined, { numeric: true, sensitivity: 'base' }),
  );
}

/**
 * Compute the dynamic submit button label for ManagedTaskEditor:
 * - edit-only: '保存商品修改'
 * - append-only: `添加 ${appendCount} 项商品`
 * - edit + append: `保存并添加 ${appendCount} 项商品`
 */
export function inlineAddSubmitButtonLabel(hasEdits: boolean, appendCount: number): string {
  if (appendCount > 0 && hasEdits) {
    return `保存并添加 ${appendCount} 项商品`;
  }
  if (appendCount > 0) {
    return `添加 ${appendCount} 项商品`;
  }
  return '保存商品修改';
}

/**
 * Count task occurrences per customer in an event.
 */
export function countCustomerTaskFrequencies(tasks: readonly ManagedTask[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const { row } of tasks) {
    const key = customerNameKey(row.customerName);
    if (!key) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

export function taskEntryAmount(raw: string, label: string, min: number, max = Number.MAX_SAFE_INTEGER) {
  const text = raw.normalize('NFKC').trim();
  if (!text && !min) return null;
  const value = Number(text);
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`请填写有效的${label}。`);
  }
  return value;
}
