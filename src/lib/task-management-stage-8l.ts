import type { DemandPriority, FieldDemandImage } from './cloud-demand.ts';
import { customerNameKey, normalizeCustomerName } from './customer-selection-memory.ts';
import { orderPictureKey } from './field-order-notes.ts';
import type { LocationTask } from './field-task-location.ts';
import type { ManagedTask } from './task-management.ts';

export type TaskDeleteClassification = {
  deletable: ManagedTask[];
  protectedTasks: { task: ManagedTask; reason: string }[];
  canDeleteAll: boolean;
  canDeletePartial: boolean;
};

/**
 * Classify tasks for deletion safety guardrails.
 * Never allow deletion of transacted (purchased/recorded) or settlement-locked tasks.
 */
export function classifyTasksForDeletion(
  tasks: readonly ManagedTask[],
  lockedDays?: readonly (string | null)[],
): TaskDeleteClassification {
  const deletable: ManagedTask[] = [];
  const protectedTasks: { task: ManagedTask; reason: string }[] = [];

  for (const task of tasks) {
    const { row, state } = task;
    const isTransacted =
      state.purchase != null ||
      state.resultStatus !== 'not_recorded' ||
      state.boothPurchase != null ||
      state.executionStatus === 'done';
    const isSettlementLocked = Boolean(
      state.settlementFrozen ||
      state.settlementLocationLocked ||
      (lockedDays && lockedDays.includes(row.eventDay ?? null)),
    );

    if (isTransacted) {
      protectedTasks.push({ task, reason: '已有购买记录或执行结果' });
    } else if (isSettlementLocked) {
      protectedTasks.push({ task, reason: '处于结算保护或活动日已锁定' });
    } else {
      deletable.push(task);
    }
  }

  return {
    deletable,
    protectedTasks,
    canDeleteAll: protectedTasks.length === 0 && deletable.length > 0,
    canDeletePartial: protectedTasks.length > 0 && deletable.length > 0,
  };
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
