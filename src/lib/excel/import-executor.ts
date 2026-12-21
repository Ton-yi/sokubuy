import type { DemandPriority } from '../../domain/priority.ts';
import {
  BoothManagementConflictError,
  createBoothManagementWriter,
  type BoothManagementDraft,
  type BoothManagementItem,
} from '../booth-management.ts';
import { customerNameKey } from '../customer-selection-memory.ts';
import { saveTaskLocation } from '../field-task-location.ts';
import { operationId } from '../id.ts';
import { createTaskEntryWriter, type TaskEntryDraft } from '../task-entry.ts';
import { chunkLocationItems, isTransactedTask, toLocationTasks } from '../task-management-stage-8l.ts';
import type { ManagedTask } from '../task-management.ts';
import { sanitizePriorityForMode } from './booth-matcher.ts';
import type {
  ExcelImportCommitResult,
  ExcelImportExecutionInput,
  ExcelImportPlanItem,
} from './types.ts';

const MAX_ENTRY_ITEMS_PER_CALL = 50;
const MAX_EDIT_ITEMS_PER_CALL = 200;

function boothTrackKey(boothId: string, joinedBoothId?: string): string {
  return joinedBoothId ? [boothId, joinedBoothId].sort().join('+') : boothId;
}

export async function executeExcelImportPlan(input: ExcelImportExecutionInput): Promise<ExcelImportCommitResult> {
  const { scope, plan, baselineRevision, priorityMode = 'three_tier', signal, onProgress } = input;
  const boothWriter = createBoothManagementWriter(scope);
  const entryWriter = createTaskEntryWriter(scope);

  const updates = plan.items.filter(
    (item): item is ExcelImportPlanItem & { existingTask: ManagedTask } =>
      item.status === 'update' && item.resolution === 'apply' && Boolean(item.existingTask),
  );
  const additions = plan.items.filter(
    item => item.status === 'new' && item.resolution === 'apply' && Boolean(item.matchedBooth),
  );
  const deletions = plan.mode === 'full_sync'
    ? plan.deleteCandidates
        .filter(c => c.selected
          && !isTransactedTask(c.existingTask)
          && !c.existingTask.state.settlementFrozen
          && !c.existingTask.state.settlementLocationLocked)
        .map(c => c.existingTask)
    : [];

  // Group updates by boothGroupId (eventBoothId)
  const updateGroups = new Map<string, (ExcelImportPlanItem & { existingTask: ManagedTask })[]>();
  for (const item of updates) {
    const boothGroupId = item.existingTask.row.eventBoothId;
    const list = updateGroups.get(boothGroupId);
    if (list) list.push(item);
    else updateGroups.set(boothGroupId, [item]);
  }

  // Group additions into task_entry_add batches:
  // Productless tasks (itemName === '') must be sent as standalone 1-item batches per SQL contract.
  type AddBatch = {
    boothId: string;
    joinedBoothId?: string;
    boothCode: string;
    boothName?: string;
    boothInfoUrl?: string | null;
    customerName: string;
    priority: DemandPriority;
    orderNoteText?: string;
    boothNoteText?: string;
    items: ExcelImportPlanItem[];
    initialKnownBoothName: string | null;
    initialKnownBoothNoteText: string | null;
    initialKnownBoothNoteVersion: string | null;
  };
  const addBatches: AddBatch[] = [];
  const groupedAddMap = new Map<string, AddBatch>();

  for (const item of additions) {
    const booth = item.matchedBooth!;
    const trimmedName = item.row.itemName.trim();
    const effectiveNote = plan.ignoreOrderNotes ? '' : (item.row.orderNote ?? '');
    const priority: DemandPriority = sanitizePriorityForMode(item.row.priority, priorityMode);

    // Productless rows (SQL contract) and rows carrying an orderNote (createTaskEntryWriter attaches orderNote
    // only to items[0]) are sent as standalone 1-item batches so no row's orderNote is dropped.
    if (!trimmedName || effectiveNote) {
      addBatches.push({
        boothId: booth.boothId,
        joinedBoothId: booth.joinedBoothId,
        boothCode: booth.boothCode,
        boothName: item.row.boothName ?? undefined,
        boothInfoUrl: item.row.boothInfoUrl ?? undefined,
        customerName: item.row.customerName.trim(),
        priority,
        orderNoteText: effectiveNote || undefined,
        boothNoteText: item.row.boothNote ?? undefined,
        items: [item],
        initialKnownBoothName: booth.currentBoothName,
        initialKnownBoothNoteText: booth.currentBoothNoteText ?? null,
        initialKnownBoothNoteVersion: booth.currentBoothNoteVersion ?? null,
      });
      continue;
    }

    const groupKey = JSON.stringify([
      booth.boothId,
      booth.joinedBoothId ?? null,
      customerNameKey(item.row.customerName),
      priority,
      effectiveNote,
    ]);
    let batch = groupedAddMap.get(groupKey);
    if (!batch || batch.items.length >= MAX_ENTRY_ITEMS_PER_CALL) {
      batch = {
        boothId: booth.boothId,
        joinedBoothId: booth.joinedBoothId,
        boothCode: booth.boothCode,
        boothName: item.row.boothName ?? undefined,
        boothInfoUrl: item.row.boothInfoUrl ?? undefined,
        customerName: item.row.customerName.trim(),
        priority,
        orderNoteText: effectiveNote || undefined,
        boothNoteText: item.row.boothNote ?? undefined,
        items: [],
        initialKnownBoothName: booth.currentBoothName,
        initialKnownBoothNoteText: booth.currentBoothNoteText ?? null,
        initialKnownBoothNoteVersion: booth.currentBoothNoteVersion ?? null,
      };
      groupedAddMap.set(groupKey, batch);
      addBatches.push(batch);
    }
    if (!batch.boothName && item.row.boothName) batch.boothName = item.row.boothName;
    if (batch.boothInfoUrl === undefined && item.row.boothInfoUrl) batch.boothInfoUrl = item.row.boothInfoUrl;
    if (!batch.boothNoteText && item.row.boothNote) batch.boothNoteText = item.row.boothNote;
    batch.items.push(item);
  }

  const deleteChunks = deletions.length ? chunkLocationItems(deletions, 100) : [];
  const updateChunks: { boothGroupId: string; physicalBoothId: string; items: (ExcelImportPlanItem & { existingTask: ManagedTask })[] }[] = [];
  for (const [boothGroupId, groupItems] of updateGroups.entries()) {
    const first = groupItems[0].existingTask.row;
    const physicalBoothId = first.joinedBoothIds?.[0] ?? boothGroupId;
    for (const slice of chunkLocationItems(groupItems, MAX_EDIT_ITEMS_PER_CALL)) {
      updateChunks.push({ boothGroupId, physicalBoothId, items: slice });
    }
  }

  const totalSteps = updateChunks.length + deleteChunks.length + addBatches.length;
  let completedSteps = 0;
  let currentRevision = baselineRevision;
  const boothNameTracker = new Map<string, string | null>();
  const boothNoteTracker = new Map<string, { text: string; version: string | null }>();
  let updatedCount = 0;
  let deletedCount = 0;
  let addedCount = 0;
  const errors: string[] = [];

  // Phase 1: Updates (chains latest expectedEventRevision sequentially)
  let revisionConflictAborted = false;
  for (const chunk of updateChunks) {
    signal.throwIfAborted();
    const firstRow = chunk.items[0].existingTask.row;
    onProgress?.({
      completedSteps,
      totalSteps,
      phase: 'updating',
      label: `正在更新摊位 ${firstRow.boothCode}（${chunk.items.length} 项）…`,
    });

    const editItems: BoothManagementItem[] = [];
    let nextBoothName: string | undefined;
    let nextBoothInfoUrl: string | undefined;
    let nextBoothNote: string | undefined;

    for (const item of chunk.items) {
      const patch: BoothManagementItem = {
        taskId: item.existingTask.row.taskId,
        version: item.existingTask.state.version,
      };
      let hasItemChange = false;
      for (const diff of item.diffs) {
        switch (diff.field) {
          case 'boothName':
            if (item.row.boothName) nextBoothName = item.row.boothName;
            break;
          case 'boothInfoUrl':
            if (item.row.boothInfoUrl) nextBoothInfoUrl = item.row.boothInfoUrl;
            break;
          case 'boothNote':
            if (item.row.boothNote) nextBoothNote = item.row.boothNote;
            break;
          case 'itemName':
            patch.itemName = item.row.itemName;
            hasItemChange = true;
            break;
          case 'quantityRequested':
            if (item.row.quantityRequested !== null) {
              patch.quantityRequested = item.row.quantityRequested;
              hasItemChange = true;
            }
            break;
          case 'referenceUnitPriceMinor':
            patch.referenceUnitPriceMinor = item.row.referenceUnitPriceMinor;
            hasItemChange = true;
            break;
          case 'maxUnitPriceMinor':
            patch.maxUnitPriceMinor = item.row.maxUnitPriceMinor;
            hasItemChange = true;
            break;
          case 'priority':
            if (item.row.priority && priorityMode !== 'off') {
              patch.priority = sanitizePriorityForMode(item.row.priority, priorityMode);
              hasItemChange = true;
            }
            break;
          case 'orderNote':
            patch.note = item.row.orderNote;
            hasItemChange = true;
            break;
        }
      }
      if (hasItemChange) editItems.push(patch);
    }

    const boothKey = boothTrackKey(firstRow.joinedBoothIds?.[0] ?? firstRow.eventBoothId, firstRow.joinedBoothIds?.[1]);
    const currentTrackedNoteText = boothNoteTracker.get(boothKey)?.text ?? (firstRow.boothTaskNote?.text ?? '');
    const effectiveNextBoothNote = nextBoothNote !== undefined && nextBoothNote !== currentTrackedNoteText
      ? nextBoothNote
      : undefined;

    const draft: BoothManagementDraft = {
      boothId: chunk.boothGroupId,
      expectedEventRevision: currentRevision,
      ...(nextBoothName !== undefined ? { boothName: nextBoothName } : {}),
      ...(nextBoothInfoUrl !== undefined ? { boothInfoUrl: nextBoothInfoUrl } : {}),
      ...(effectiveNextBoothNote !== undefined ? { boothNote: { text: effectiveNextBoothNote } } : {}),
      ...(editItems.length ? { items: editItems } : {}),
    };

    try {
      const nextRev = await boothWriter(draft, chunk.physicalBoothId, signal);
      currentRevision = nextRev;
      updatedCount += chunk.items.length;
      if (nextBoothName !== undefined) {
        boothNameTracker.set(boothKey, nextBoothName);
      }
      if (effectiveNextBoothNote !== undefined) {
        const prevVer = boothNoteTracker.get(boothKey)?.version ?? firstRow.boothTaskNote?.version ?? null;
        const nextVerNum = prevVer && /^\d+$/u.test(prevVer) ? Number(prevVer) + 1 : 1;
        boothNoteTracker.set(boothKey, { text: effectiveNextBoothNote, version: String(nextVerNum) });
      }
    } catch (cause) {
      if (signal.aborted) throw cause;
      if (cause instanceof BoothManagementConflictError) {
        errors.push(`活动任务已被其他成员更新（摊位 ${firstRow.boothCode} 版本冲突），已中止后续写入。请关闭弹窗并刷新列表后重新导入。`);
        revisionConflictAborted = true;
        break;
      }
      errors.push(`更新摊位 ${firstRow.boothCode} 失败：${cause instanceof Error ? cause.message : '未知错误'}`);
    }
    completedSteps += 1;
  }

  // Phase 2: Full-sync deletions (strictly non-transacted, unlocked tasks only)
  for (const chunk of revisionConflictAborted ? [] : deleteChunks) {
    signal.throwIfAborted();
    onProgress?.({
      completedSteps,
      totalSteps,
      phase: 'deleting',
      label: `正在清理表外未执行任务（${chunk.length} 项）…`,
    });
    try {
      const nextRev = await saveTaskLocation(
        scope,
        { type: 'remove', items: toLocationTasks(chunk) },
        operationId(),
        signal,
      );
      if (nextRev) currentRevision = nextRev;
      deletedCount += chunk.length;
    } catch (cause) {
      if (signal.aborted) throw cause;
      errors.push(`移除表外任务失败：${cause instanceof Error ? cause.message : '未知错误'}`);
    }
    completedSteps += 1;
  }

  // Phase 3: Additions via task_entry_add
  for (const batch of revisionConflictAborted ? [] : addBatches) {
    signal.throwIfAborted();
    onProgress?.({
      completedSteps,
      totalSteps,
      phase: 'adding',
      label: `正在导入摊位 ${batch.boothCode} · ${batch.customerName}（${batch.items.length} 项）…`,
    });

    const trackKey = boothTrackKey(batch.boothId, batch.joinedBoothId);
    const knownBoothName = boothNameTracker.has(trackKey)
      ? boothNameTracker.get(trackKey)!
      : batch.initialKnownBoothName;
    const shouldWriteBoothName = Boolean(batch.boothName && batch.boothName !== (knownBoothName ?? ''));
    const knownBoothNote = boothNoteTracker.get(trackKey) ?? {
      text: batch.initialKnownBoothNoteText ?? '',
      version: batch.initialKnownBoothNoteVersion ?? null,
    };
    // Avoid reverting a boothNote already updated in Phase 1 if a Phase 3 row still carries the old baseline text.
    const isStaleBaselineNote = boothNoteTracker.has(trackKey) && batch.boothNoteText === (batch.initialKnownBoothNoteText ?? '');
    const shouldWriteBoothNote = Boolean(
      batch.boothNoteText && !isStaleBaselineNote && batch.boothNoteText !== knownBoothNote.text,
    );

    const draft: TaskEntryDraft = {
      boothId: batch.boothId,
      ...(batch.joinedBoothId ? { joinedBoothId: batch.joinedBoothId } : {}),
      ...(shouldWriteBoothName ? { boothName: batch.boothName, expectedBoothName: knownBoothName } : {}),
      ...(batch.boothInfoUrl !== undefined ? { boothInfoUrl: batch.boothInfoUrl } : {}),
      ...(shouldWriteBoothNote ? { boothNote: { text: batch.boothNoteText!, version: knownBoothNote.version } } : {}),
      customerName: batch.customerName,
      priority: batch.priority,
      ...(batch.orderNoteText ? { orderNote: { text: batch.orderNoteText, images: [] } } : {}),
      items: batch.items.map(item => ({
        name: item.row.itemName.trim(),
        referenceUnitPriceMinor: item.row.referenceUnitPriceMinor,
        quantity: item.row.quantityRequested ?? 1,
        maxUnitPriceMinor: item.row.maxUnitPriceMinor,
        productImages: [],
      })),
    };

    try {
      const createdIds = await entryWriter(draft, signal);
      addedCount += createdIds.length;
      if (shouldWriteBoothName) boothNameTracker.set(trackKey, batch.boothName ?? null);
      if (shouldWriteBoothNote) {
        const nextVerNum = knownBoothNote.version && /^\d+$/u.test(knownBoothNote.version)
          ? Number(knownBoothNote.version) + 1
          : 1;
        boothNoteTracker.set(trackKey, { text: batch.boothNoteText!, version: String(nextVerNum) });
      }
    } catch (cause) {
      if (signal.aborted) throw cause;
      errors.push(`导入摊位 ${batch.boothCode}（${batch.customerName}）失败：${cause instanceof Error ? cause.message : '未知错误'}`);
    }
    completedSteps += 1;
  }

  onProgress?.({
    completedSteps: totalSteps,
    totalSteps,
    phase: 'done',
    label: '导入处理已完成',
  });

  const skippedCount = plan.items.length - addedCount - updatedCount;
  return {
    addedCount,
    updatedCount,
    deletedCount,
    skippedCount: Math.max(0, skippedCount),
    errors,
    globalNotes: plan.globalNotes,
  };
}
