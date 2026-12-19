import { customerNameKey } from '../customer-selection-memory.ts';
import type { TaskEntryCatalog } from '../task-entry.ts';
import type { ManagedTask } from '../task-management.ts';
import {
  boothIdentityKey,
  computeRowDiffs,
  existingTaskBoothIdentity,
  getProtectedTaskReason,
  naturalTaskKey,
  normText,
  resolveBoothForRow,
  sanitizePriorityForMode,
} from './booth-matcher.ts';
import type {
  ExcelDeleteCandidate,
  ExcelEventContext,
  ExcelImportPlan,
  ExcelImportPlanItem,
  ExcelImportPlanOptions,
  ExcelParsedBatch,
  ExcelProtectedKeepItem,
} from './types.ts';

function dayHallPairKey(eventDay: string | null, hallName: string): string {
  return JSON.stringify([eventDay ?? null, normText(hallName)]);
}

type FullSyncScope = {
  /** When exported task metadata exists, restrict deletions strictly to baseline task IDs (prevents deleting tasks outside filtered export). */
  baselineTaskIds: ReadonlySet<string> | null;
  /** Exact (day, hall) pairs covered by non-metadata sheets (never Cartesian days × halls). */
  pairs: ReadonlySet<string>;
  days: (string | null)[];
  halls: string[];
  empty: boolean;
};

function resolveFullSyncScope(
  batch: ExcelParsedBatch,
  items: readonly ExcelImportPlanItem[],
): FullSyncScope {
  const days = new Set<string | null>();
  const halls = new Set<string>();
  const pairs = new Set<string>();

  const hasFilteredExportMeta = batch.workbooks.some(wb => wb.meta?.isFilteredExport === true);
  const allBlankTemplates = batch.workbooks.length > 0
    && batch.workbooks.every(wb => wb.meta?.exportMode === 'template')
    && batch.rows.length === 0;

  if (allBlankTemplates) {
    return { baselineTaskIds: null, pairs, days: [], halls: [], empty: true };
  }

  if (hasFilteredExportMeta) {
    const baselineTaskIds = new Set<string>();
    for (const wb of batch.workbooks) {
      for (const t of wb.meta?.exportedTasks ?? []) {
        if (t.taskId) baselineTaskIds.add(t.taskId);
        days.add(t.eventDay ?? null);
        if (t.hallName.trim()) halls.add(t.hallName.trim());
        pairs.add(dayHallPairKey(t.eventDay ?? null, t.hallName));
      }
    }
    return {
      baselineTaskIds,
      pairs,
      days: [...days],
      halls: [...halls],
      empty: baselineTaskIds.size === 0,
    };
  }

  // Exact (day, hall) pairs from sheet scopes / exported tasks / parsed rows (never Cartesian days × halls).
  for (const wb of batch.workbooks) {
    for (const t of wb.meta?.exportedTasks ?? []) {
      days.add(t.eventDay ?? null);
      if (t.hallName.trim()) halls.add(t.hallName.trim());
      pairs.add(dayHallPairKey(t.eventDay ?? null, t.hallName));
    }
    for (const scope of Object.values(wb.meta?.sheetScopes ?? {})) {
      if (scope.eventDay !== undefined && scope.hallName !== undefined) {
        days.add(scope.eventDay ?? null);
        if (scope.hallName.trim()) halls.add(scope.hallName.trim());
        pairs.add(dayHallPairKey(scope.eventDay ?? null, scope.hallName));
      }
    }
  }
  for (const item of items) {
    const d = item.matchedBooth ? (item.matchedBooth.eventDay ?? null) : (item.row.eventDay ?? null);
    const h = item.matchedBooth ? item.matchedBooth.hallName : item.row.hallName;
    if (d !== null || h.trim()) {
      days.add(d);
      if (h.trim()) halls.add(h.trim());
      pairs.add(dayHallPairKey(d, h));
    }
  }
  return {
    baselineTaskIds: null,
    pairs,
    days: [...days],
    halls: [...halls],
    empty: pairs.size === 0,
  };
}

export function planExcelImport(input: {
  batch: ExcelParsedBatch;
  catalog: TaskEntryCatalog;
  existingTasks: readonly ManagedTask[];
  context: ExcelEventContext;
  options: ExcelImportPlanOptions;
}): ExcelImportPlan {
  const { batch, catalog, existingTasks, context, options } = input;
  const existingById = new Map(existingTasks.map(task => [task.row.taskId, task] as const));
  const existingByNatural = new Map<string, ManagedTask[]>();
  for (const task of existingTasks) {
    const key = naturalTaskKey({
      eventDay: task.row.eventDay ?? null,
      boothIdentity: existingTaskBoothIdentity(task),
      customerName: task.row.customerName,
      itemName: task.row.itemName,
    });
    const list = existingByNatural.get(key);
    if (list) list.push(task);
    else existingByNatural.set(key, [task]);
  }

  // Track tasks referenced by ANY row (even errored/unmatched rows) so a typo never causes full_sync to delete the task.
  const referencedByAnyRow = new Set<string>();
  const claimedTaskIds = new Set<string>();
  const items: ExcelImportPlanItem[] = [];

  for (const rawRow of batch.rows) {
    const key = rawRow.rowKey;
    const override = options.manualBoothOverrides?.get(key);
    const customResolution = options.rowResolutions?.get(key);

    if (rawRow.taskId && existingById.has(rawRow.taskId)) {
      referencedByAnyRow.add(rawRow.taskId);
    }

    // Blank quantity defaults to 1 across all rows (aligning with Row 3 hint "留空默认 1" / "空欄=1" and _EffQty/_LineAmt).
    const isBlankDefaultQty = rawRow.quantityRequested === null && !rawRow.rawQuantity;
    const fallbackCustomer = !rawRow.customerName.trim() ? (options.fallbackCustomerName?.trim() ?? '') : '';
    const row = (isBlankDefaultQty || fallbackCustomer)
      ? {
          ...rawRow,
          ...(isBlankDefaultQty ? { quantityRequested: 1 } : {}),
          ...(fallbackCustomer ? { customerName: fallbackCustomer } : {}),
        }
      : rawRow;

    const invalidReasons: string[] = [];
    if (!row.customerName.trim()) invalidReasons.push('缺少客户名');
    if (row.rawDay && !row.eventDay) invalidReasons.push(`无法识别举办日「${row.rawDay}」`);
    if (context.days.length > 1 && !row.eventDay) invalidReasons.push('多日活动缺少有效举办日');
    if (row.eventDay && context.lockedDays?.includes(row.eventDay)) invalidReasons.push(`活动日 ${row.eventDay} 已结算冻结`);
    if (context.requireTaskProducts && !row.itemName.trim()) invalidReasons.push('本活动要求填写摊位商品名称');
    if (row.quantityRequested === null) invalidReasons.push(row.rawQuantity ? `数量「${row.rawQuantity}」无效（须为 ≥1 整数）` : '缺少数量');
    if (row.hasInvalidPrice) invalidReasons.push(`頒布价「${row.rawReferencePrice}」格式无效`);
    if (row.hasInvalidMaxPrice) invalidReasons.push(`单价上限「${row.rawMaxPrice}」格式无效`);
    if (row.hasInvalidUrl) invalidReasons.push('摊位资讯链接须为有效的 http(s) 地址');

    if (invalidReasons.length > 0) {
      items.push({
        key,
        row,
        status: 'conflict_invalid_row',
        boothCandidates: [],
        diffs: [],
        reason: invalidReasons.join('；'),
        resolution: 'skip',
      });
      continue;
    }

    const boothResult = resolveBoothForRow(row, catalog, override);
    if (!boothResult.matched) {
      items.push({
        key,
        row,
        status: boothResult.ambiguous ? 'conflict_ambiguous_booth' : 'conflict_unmatched_booth',
        boothCandidates: boothResult.candidates,
        diffs: [],
        reason: boothResult.ambiguous
          ? `摊位「${row.boothCode}」在多个展厅或日期存在重号，请手动指定目标摊位。`
          : `在活动地图字典中未找到摊位「${row.boothCode || '（空）'}」${row.hallName ? `（展厅：${row.hallName}）` : ''}，请核对编号或手动指定。`,
        resolution: 'skip',
      });
      continue;
    }

    const matchedBooth = boothResult.matched;
    if (context.lockedDays?.includes(matchedBooth.eventDay ?? null)) {
      items.push({
        key,
        row,
        status: 'conflict_invalid_row',
        matchedBooth,
        boothCandidates: [],
        diffs: [],
        reason: `目标摊位所在活动日 ${matchedBooth.eventDay ?? ''} 已结算冻结。`,
        resolution: 'skip',
      });
      continue;
    }

    let existingTask: ManagedTask | undefined;
    if (row.taskId && existingById.has(row.taskId) && !claimedTaskIds.has(row.taskId)) {
      const byId = existingById.get(row.taskId)!;
      // Require BOTH booth AND customer identity to match so changing/copying customer never silently drops or overwrites another customer's task.
      if (
        existingTaskBoothIdentity(byId) === boothIdentityKey(matchedBooth.boothId, matchedBooth.joinedBoothId)
        && customerNameKey(row.customerName) === customerNameKey(byId.row.customerName)
      ) {
        existingTask = byId;
      }
    }
    if (!existingTask) {
      const natKey = naturalTaskKey({
        eventDay: matchedBooth.eventDay ?? null,
        boothIdentity: boothIdentityKey(matchedBooth.boothId, matchedBooth.joinedBoothId),
        customerName: row.customerName,
        itemName: row.itemName,
      });
      const candidates = existingByNatural.get(natKey) ?? [];
      existingTask = candidates.find(candidate => !claimedTaskIds.has(candidate.row.taskId));
    }

    if (!existingTask) {
      items.push({
        key,
        row,
        status: 'new',
        matchedBooth,
        boothCandidates: [],
        diffs: [],
        resolution: customResolution ?? 'apply',
      });
      continue;
    }

    claimedTaskIds.add(existingTask.row.taskId);
    referencedByAnyRow.add(existingTask.row.taskId);
    const diffs = computeRowDiffs(row, existingTask, context, options.ignoreOrderNotes);
    if (diffs.length === 0) {
      items.push({
        key,
        row,
        status: 'unchanged',
        matchedBooth,
        boothCandidates: [],
        existingTask,
        diffs: [],
        resolution: 'skip',
      });
      continue;
    }

    const lockReason = getProtectedTaskReason(existingTask, context.lockedDays);
    if (lockReason) {
      items.push({
        key,
        row,
        status: 'conflict_locked_task',
        matchedBooth,
        boothCandidates: [],
        existingTask,
        diffs,
        reason: `该任务${lockReason}，受保护禁止覆盖修改。`,
        resolution: 'skip',
      });
      continue;
    }

    items.push({
      key,
      row,
      status: 'update',
      matchedBooth,
      boothCandidates: [],
      existingTask,
      diffs,
      resolution: customResolution ?? 'apply',
    });
  }

  // Enforce private.task_booth_edit group invariant: every task sharing a customerDemandId must end up with the same priority.
  const demandGroups = new Map<string, ManagedTask[]>();
  for (const task of existingTasks) {
    const demandId = task.row.customerDemandId;
    if (!demandId) continue;
    const list = demandGroups.get(demandId);
    if (list) list.push(task);
    else demandGroups.set(demandId, [task]);
  }
  const updateByTaskId = new Map<string, ExcelImportPlanItem>();
  for (const item of items) {
    if (item.status === 'update' && item.existingTask) {
      updateByTaskId.set(item.existingTask.row.taskId, item);
    }
  }
  for (const groupTasks of demandGroups.values()) {
    if (groupTasks.length <= 1) continue;
    const changingPriorityItems = groupTasks
      .map(task => updateByTaskId.get(task.row.taskId))
      .filter((item): item is ExcelImportPlanItem =>
        Boolean(item && item.resolution === 'apply' && item.diffs.some(d => d.field === 'priority')),
      );
    if (!changingPriorityItems.length) continue;

    const resultingPriorities = new Set<string>();
    for (const task of groupTasks) {
      const planned = updateByTaskId.get(task.row.taskId);
      const effectivePriority = planned && planned.resolution === 'apply' && planned.diffs.some(d => d.field === 'priority')
        ? sanitizePriorityForMode(planned.row.priority, context.priorityMode)
        : (task.row.priority ?? 'normal');
      resultingPriorities.add(effectivePriority);
    }
    if (resultingPriorities.size > 1) {
      for (const item of changingPriorityItems) {
        item.status = 'conflict_invalid_row';
        item.resolution = 'skip';
        item.reason = '同摊同一客户需求组内的全部商品须保持相同优先级，请同步修改该组其余商品后再导入。';
      }
    }
  }

  const scope = resolveFullSyncScope(batch, items);
  const deleteCandidates: ExcelDeleteCandidate[] = [];
  const protectedKeep: ExcelProtectedKeepItem[] = [];

  if (options.mode === 'full_sync' && !scope.empty) {
    for (const task of existingTasks) {
      if (claimedTaskIds.has(task.row.taskId) || referencedByAnyRow.has(task.row.taskId)) continue;
      if (scope.baselineTaskIds) {
        if (!scope.baselineTaskIds.has(task.row.taskId)) continue;
      } else {
        if (!scope.pairs.has(dayHallPairKey(task.row.eventDay ?? null, task.row.hallName))) continue;
      }

      const lockReason = getProtectedTaskReason(task, context.lockedDays);
      if (lockReason) {
        protectedKeep.push({ key: `protected:${task.row.taskId}`, existingTask: task, reason: lockReason });
      } else {
        deleteCandidates.push({
          key: `delete:${task.row.taskId}`,
          existingTask: task,
          selected: options.deleteSelections?.get(task.row.taskId) ?? true,
        });
      }
    }
  }

  let newCount = 0;
  let unchangedCount = 0;
  let updateCount = 0;
  let unmatchedBoothCount = 0;
  let ambiguousBoothCount = 0;
  let lockedTaskCount = 0;
  let invalidRowCount = 0;
  let actionableCount = 0;

  for (const item of items) {
    switch (item.status) {
      case 'new':
        newCount += 1;
        if (item.resolution === 'apply') actionableCount += 1;
        break;
      case 'unchanged':
        unchangedCount += 1;
        break;
      case 'update':
        updateCount += 1;
        if (item.resolution === 'apply') actionableCount += 1;
        break;
      case 'conflict_unmatched_booth':
        unmatchedBoothCount += 1;
        break;
      case 'conflict_ambiguous_booth':
        ambiguousBoothCount += 1;
        break;
      case 'conflict_locked_task':
        lockedTaskCount += 1;
        break;
      case 'conflict_invalid_row':
        invalidRowCount += 1;
        break;
    }
  }

  actionableCount += deleteCandidates.filter(c => c.selected).length;
  const conflictCount = unmatchedBoothCount + ambiguousBoothCount + lockedTaskCount + invalidRowCount;

  const canQuickCommit = options.mode === 'incremental'
    && batch.metaMismatches.length === 0
    && batch.globalNotes.length === 0
    && conflictCount === 0
    && updateCount === 0
    && actionableCount > 0;

  return {
    mode: options.mode,
    ignoreOrderNotes: options.ignoreOrderNotes,
    items,
    deleteCandidates,
    protectedKeep,
    globalNotes: batch.globalNotes,
    metaMismatches: batch.metaMismatches,
    warnings: batch.warnings,
    summary: {
      totalRows: items.length,
      newCount,
      unchangedCount,
      updateCount,
      conflictCount,
      unmatchedBoothCount,
      ambiguousBoothCount,
      lockedTaskCount,
      invalidRowCount,
      deleteCandidateCount: deleteCandidates.length,
      protectedKeepCount: protectedKeep.length,
      actionableCount,
    },
    canQuickCommit,
    syncScopeDays: scope.days,
    syncScopeHalls: scope.halls,
  };
}
