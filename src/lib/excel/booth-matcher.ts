import { allowedPrioritiesForEventMode, type DemandPriority, type EventPriorityMode } from '../../domain/priority.ts';
import { resolveBoothInfoUrl } from '../booth-info-url.ts';
import { customerNameKey } from '../customer-selection-memory.ts';
import { catalogLookupIndex, taskEntryBoothCandidates } from '../task-entry-booth.ts';
import type { TaskEntryBooth, TaskEntryCatalog, TaskEntryHall } from '../task-entry.ts';
import { isTransactedTask } from '../task-management-stage-8l.ts';
import type { ManagedTask } from '../task-management.ts';
import { formatExcelPriority } from './bilingual-dictionary.ts';
import type { ExcelEventContext, ExcelFieldDiff, ExcelMatchedBooth, ExcelParsedRow } from './types.ts';

export function sanitizePriorityForMode(
  priority: DemandPriority | null | undefined,
  mode: EventPriorityMode,
): DemandPriority {
  if (mode === 'off' || !priority) return 'normal';
  const allowed = allowedPrioritiesForEventMode(mode);
  return allowed.includes(priority) ? priority : 'normal';
}

export function normText(value: string | null | undefined): string {
  return (value ?? '').normalize('NFKC').trim().toLowerCase();
}

function formatYenOrPending(value: number | null | undefined): string {
  if (value == null) return '待补价';
  return `¥${value.toLocaleString('en-US')}`;
}

export function getProtectedTaskReason(task: ManagedTask, lockedDays?: readonly (string | null)[]): string | null {
  if (task.state.settlementFrozen) return '结算已冻结';
  if (task.state.settlementLocationLocked) return '结算位置已锁定';
  if (lockedDays?.includes(task.row.eventDay ?? null)) return '活动日已锁定';
  if (isTransactedTask(task)) return '已有现场购买记录或执行结果';
  return null;
}

function toMatchedBooth(
  hall: TaskEntryHall,
  booth: TaskEntryBooth,
  joined?: { left: TaskEntryBooth; right: TaskEntryBooth; code: string },
): ExcelMatchedBooth {
  if (joined) {
    const existingJoined = joined.left.joinedBooth?.boothIds.includes(joined.right.id) ? joined.left.joinedBooth : undefined;
    return {
      boothId: joined.left.id,
      joinedBoothId: joined.right.id,
      boothCode: joined.code,
      hallName: hall.name,
      venueName: hall.venueName,
      eventDay: hall.day,
      currentBoothName: existingJoined?.boothName ?? null,
      currentBoothInfoUrl: existingJoined?.boothInfoUrl ?? existingJoined?.boothURL ?? null,
      currentBoothNoteText: existingJoined?.note?.text ?? null,
      currentBoothNoteVersion: existingJoined?.note?.version ?? null,
    };
  }
  return {
    boothId: booth.id,
    boothCode: booth.code,
    hallName: hall.name,
    venueName: hall.venueName,
    eventDay: hall.day,
    currentBoothName: booth.boothName ?? null,
    currentBoothInfoUrl: booth.boothInfoUrl ?? booth.boothURL ?? null,
    currentBoothNoteText: booth.note?.text ?? null,
    currentBoothNoteVersion: booth.note?.version ?? null,
  };
}

function hallMatchesName(hall: TaskEntryHall, hallName: string): boolean {
  const target = normText(hallName);
  if (!target) return true;
  if (normText(hall.name) === target) return true;
  return normText(`${hall.venueName} ${hall.name}`) === target
    || normText(`${hall.venueName} · ${hall.name}`) === target;
}

export function resolveBoothForRow(
  row: ExcelParsedRow,
  catalog: TaskEntryCatalog,
  override?: { boothId: string; joinedBoothId?: string },
): { matched?: ExcelMatchedBooth; candidates: ExcelMatchedBooth[]; ambiguous: boolean } {
  const lookup = catalogLookupIndex(catalog);
  if (override) {
    const found = lookup.byId.get(override.boothId);
    if (found) {
      if (override.joinedBoothId) {
        const partner = lookup.byId.get(override.joinedBoothId);
        if (partner && partner.hall.id === found.hall.id) {
          return {
            matched: toMatchedBooth(found.hall, found.booth, {
              left: found.booth,
              right: partner.booth,
              code: found.booth.joinedBooth?.code ?? `${found.booth.code}·${partner.booth.code}`,
            }),
            candidates: [],
            ambiguous: false,
          };
        }
      }
      return { matched: toMatchedBooth(found.hall, found.booth), candidates: [], ambiguous: false };
    }
  }

  if (!row.boothCode.trim()) return { candidates: [], ambiguous: false };

  const dayHalls = catalog.halls.filter(hall => {
    if (row.eventDay !== null && hall.day !== row.eventDay) return false;
    return hall.canAdd !== false;
  });
  const hasExplicitHall = Boolean(row.hallName.trim());
  const hallFiltered = hasExplicitHall
    ? dayHalls.filter(hall => hallMatchesName(hall, row.hallName))
    : dayHalls;
  // If an explicit hall name matched nothing on this day, never silently auto-match a booth in another hall;
  // only surface other-hall booths as manual candidates.
  const hallUnmatched = hasExplicitHall && hallFiltered.length === 0;
  const searchHalls = hallUnmatched ? dayHalls : hallFiltered;

  const exactMatches: ExcelMatchedBooth[] = [];
  const suggestions: ExcelMatchedBooth[] = [];

  for (const hall of searchHalls) {
    if (!hall.booths.length) continue;
    const result = taskEntryBoothCandidates(hall.booths, row.boothCode, hall.numbering);
    if (result.joined) {
      exactMatches.push(toMatchedBooth(hall, result.joined.left, result.joined));
    } else if (result.match) {
      exactMatches.push(toMatchedBooth(hall, result.match));
    } else if (result.suggestions.length > 0 && suggestions.length < 12) {
      for (const s of result.suggestions.slice(0, 6)) {
        suggestions.push(toMatchedBooth(hall, s));
      }
    }
  }

  if (hallUnmatched) {
    return { candidates: [...exactMatches, ...suggestions].slice(0, 12), ambiguous: false };
  }
  if (exactMatches.length === 1) return { matched: exactMatches[0], candidates: [], ambiguous: false };
  if (exactMatches.length > 1) return { candidates: exactMatches, ambiguous: true };
  return { candidates: suggestions.slice(0, 12), ambiguous: false };
}

export function boothIdentityKey(boothId: string, joinedBoothId?: string): string {
  return joinedBoothId ? [boothId, joinedBoothId].sort().join('+') : boothId;
}

export function existingTaskBoothIdentity(task: ManagedTask): string {
  return task.row.joinedBoothIds?.length === 2
    ? [task.row.joinedBoothIds[0], task.row.joinedBoothIds[1]].sort().join('+')
    : task.row.eventBoothId;
}

export function naturalTaskKey(input: {
  eventDay: string | null;
  boothIdentity: string;
  customerName: string;
  itemName: string;
}): string {
  return JSON.stringify([
    input.eventDay ?? null,
    input.boothIdentity,
    customerNameKey(input.customerName),
    normText(input.itemName),
  ]);
}

export function computeRowDiffs(
  row: ExcelParsedRow,
  existing: ManagedTask,
  context: ExcelEventContext,
  ignoreOrderNotes: boolean,
): ExcelFieldDiff[] {
  const diffs: ExcelFieldDiff[] = [];
  const cur = existing.row;
  const present = new Set(row.presentColumns);
  const hasCol = (key: ExcelParsedRow['presentColumns'][number]) => present.size === 0 || present.has(key);

  if (hasCol('boothName') && row.boothName && row.boothName !== (cur.boothName ?? '')) {
    diffs.push({ field: 'boothName', label: '社团名', before: cur.boothName || '（空）', after: row.boothName });
  }
  const curUrl = resolveBoothInfoUrl(cur) ?? '';
  if (hasCol('boothInfoUrl') && row.boothInfoUrl && row.boothInfoUrl !== curUrl) {
    diffs.push({ field: 'boothInfoUrl', label: '摊位链接', before: curUrl || '（空）', after: row.boothInfoUrl });
  }
  if (hasCol('itemName') && row.itemName !== cur.itemName) {
    diffs.push({
      field: 'itemName',
      label: '摊位商品',
      before: cur.itemName || '（纯摊位任务）',
      after: row.itemName || '（纯摊位任务）',
    });
  }
  if (hasCol('quantity') && row.quantityRequested !== null && row.quantityRequested !== cur.quantityRequested) {
    diffs.push({
      field: 'quantityRequested',
      label: '数量',
      before: String(cur.quantityRequested),
      after: String(row.quantityRequested),
    });
  }
  if (hasCol('referencePrice')) {
    const curPrice = cur.referenceUnitPriceMinor ?? null;
    if (row.referenceUnitPriceMinor !== curPrice) {
      diffs.push({
        field: 'referenceUnitPriceMinor',
        label: '頒布价',
        before: formatYenOrPending(curPrice),
        after: formatYenOrPending(row.referenceUnitPriceMinor),
      });
    }
  }
  if (hasCol('maxPrice')) {
    const curMax = cur.maxUnitPriceMinor ?? null;
    if (row.maxUnitPriceMinor !== curMax) {
      diffs.push({
        field: 'maxUnitPriceMinor',
        label: '单价上限',
        before: formatYenOrPending(curMax),
        after: formatYenOrPending(row.maxUnitPriceMinor),
      });
    }
  }
  if (hasCol('priority') && context.priorityMode !== 'off' && row.priority) {
    const effectivePriority = sanitizePriorityForMode(row.priority, context.priorityMode);
    const curPriority = cur.priority ?? 'normal';
    if (effectivePriority !== curPriority) {
      diffs.push({
        field: 'priority',
        label: '优先级',
        before: formatExcelPriority(curPriority, 'zh-CN', { mode: context.priorityMode, style: context.priorityDisplayStyle }),
        after: formatExcelPriority(effectivePriority, 'zh-CN', { mode: context.priorityMode, style: context.priorityDisplayStyle }),
      });
    }
  }
  if (hasCol('orderNote') && !ignoreOrderNotes) {
    const curNote = (cur.note ?? '').replace(/\r\n?/gu, '\n').trim();
    const nextNote = (row.orderNote ?? '').replace(/\r\n?/gu, '\n').trim();
    if (nextNote !== curNote) {
      diffs.push({
        field: 'orderNote',
        label: '订单备注',
        before: curNote || '（空）',
        after: nextNote || '（清空）',
      });
    }
  }
  if (hasCol('boothNote') && row.boothNote) {
    const curBoothNote = (cur.boothTaskNote?.text ?? '').replace(/\r\n?/gu, '\n').trim();
    const nextBoothNote = row.boothNote.replace(/\r\n?/gu, '\n').trim();
    if (nextBoothNote && nextBoothNote !== curBoothNote) {
      diffs.push({
        field: 'boothNote',
        label: '摊位备注',
        before: curBoothNote || '（空）',
        after: nextBoothNote,
      });
    }
  }

  return diffs;
}
