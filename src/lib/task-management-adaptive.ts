import { hallBoothIndex } from './task-entry-booth.ts';
import { customerGroupKey } from './task-management-stage-8l.ts';
import { normalizeCustomerName } from './customer-selection-memory.ts';
import { sortManagedTasks } from './task-management.ts';
import { compareMapPrefixes } from '../domain/map-order.ts';
import { resolveBoothInfoUrl } from './booth-info-url.ts';
import { ledgerMoney } from './field-reconciliation.ts';
import type { TaskEntryBooth, TaskEntryHall } from './task-entry.ts';
import type { ManagedTask, ManagedTaskSummary } from './task-management.ts';
import { shouldGuardEditorSwitch, type TaskManagementEditorMode } from './task-management-ux.ts';

export const TASK_MANAGEMENT_MOBILE_QUERY = '(max-width: 859px)';
export const TASK_MANAGEMENT_TABLET_QUERY = '(min-width: 860px) and (max-width: 1179px)';

export function resolveTaskManagementViewport(width: number) {
  if (width < 860) return { mode: 'mobile', scene: 'expressive' } as const;
  return { mode: width < 1180 ? 'tablet' : 'desktop', scene: 'crisp' } as const;
}

export type ReviewFilter = 'all' | 'pending' | 'confirmed';

export const cleanEditors = { booth: false, item: false, assignment: false, entry: false, comment: false, batch: false, ai: false };
export type DirtyFlags = typeof cleanEditors;

export function editorDirty(editor: TaskManagementEditorMode, flags: DirtyFlags) {
  switch (editor) {
    case 'task': return flags.item || flags.assignment || flags.comment;
    case 'booth': return flags.booth;
    case 'add': return flags.entry;
    case 'batch': return flags.batch;
    case 'ai': return flags.ai;
  }
}

export function mobileTaskBudget({ plannedMinor, plannedUnknown }: Pick<ManagedTaskSummary, 'plannedMinor' | 'plannedUnknown'>) {
  const pending = plannedUnknown > 0 ? `${plannedUnknown} 项参考价待定` : '';
  return { label: `预算 ${ledgerMoney(plannedMinor)}${pending ? `（${pending}）` : ''}`, pending };
}

function hasFilterSelection(value: string | readonly string[] | undefined): boolean {
  if (!value) return false;
  if (typeof value === 'string') return value.length > 0;
  return value.some(item => item.length > 0);
}

export function countSecondaryFilters(filters: {
  day: string;
  hall: string | readonly string[];
  member: string | readonly string[];
  customer: string | readonly string[];
  priority?: string | readonly string[];
  reviewFilter: ReviewFilter;
}, reviewActive: boolean, priorityActive = true) {
  return [filters.day, filters.hall, filters.member, filters.customer].filter(hasFilterSelection).length
    + Number(priorityActive && hasFilterSelection(filters.priority))
    + Number(reviewActive && filters.reviewFilter !== 'all');
}

export function mobileSheetTitle(editor: TaskManagementEditorMode, boothCode?: string) {
  if (editor === 'booth') return ['摊位编辑', boothCode].filter(Boolean).join(' ');
  return { task: '任务详情', add: '添加任务', batch: '批量改日', ai: 'AI 追加功能' }[editor];
}

export function planEditorTransition(dirty: boolean, intent: 'same' | 'switch' | 'close') {
  const requiresConfirmation = shouldGuardEditorSwitch(dirty, intent === 'same');
  if (intent === 'close') return { intent, requiresConfirmation, open: false, editor: 'task' } as const;
  return { intent, requiresConfirmation } as const;
}

type CustomerGroup = { id: string; name: string; tasks: ManagedTask[] };
type BoothGroup = {
  id: string;
  code: string;
  boothName?: string | null;
  boothInfoUrl?: string | null;
  booth?: TaskEntryBooth;
  joined: boolean;
  unmatched: boolean;
  customers: Map<string, CustomerGroup>;
  count: number;
  recorded: number;
};
type HallGroup = {
  id: string;
  name: string;
  venueName: string;
  hall?: TaskEntryHall;
  booths: Map<string, BoothGroup>;
  count: number;
};
type DayGroup = { day: string | null; halls: Map<string, HallGroup> };


const nameOrder = new Intl.Collator('zh-Hans', { numeric: true });

function buildGroups(tasks: readonly ManagedTask[], halls: readonly TaskEntryHall[], showEmptyHalls: boolean, desktop: boolean) {
  const byDay = new Map<string | null, DayGroup>();
  const taskGroups = new Map<string, readonly [string, string]>();
  const catalogByMap = new Map<string, TaskEntryHall>();
  const catalogByHall = new Map<string, TaskEntryHall | null>();

  function getHall(day: string | null, name: string, venueName: string, hall?: TaskEntryHall): HallGroup {
    let dayGroup = byDay.get(day);
    if (!dayGroup) {
      dayGroup = { day, halls: new Map() };
      byDay.set(day, dayGroup);
    }
    const id = JSON.stringify([day, hall?.id ?? null, venueName, name]);
    let hallGroup = dayGroup.halls.get(id);
    if (!hallGroup) {
      hallGroup = { id, name, venueName, hall, booths: new Map(), count: 0 };
      dayGroup.halls.set(id, hallGroup);
    }
    return hallGroup;
  }

  for (const hall of halls) {
    if (showEmptyHalls) getHall(hall.day, hall.name, hall.venueName, hall);
    if (hall.mapId) catalogByMap.set(hall.mapId, hall);
    const key = JSON.stringify([hall.day, hall.venueName, hall.name]);
    catalogByHall.set(key, catalogByHall.has(key) ? null : hall);
  }

  for (const task of desktop ? [...tasks].sort(sortManagedTasks) : tasks) {
    const { row } = task;
    const day = row.eventDay ?? null;
    const physicalId = row.joinedBoothIds?.[0] ?? row.eventBoothId;
    const mapped = catalogByMap.get(row.eventMapId);
    const owner = mapped && hallBoothIndex(mapped.booths).byId.get(physicalId) ? mapped
      : halls.find(h => hallBoothIndex(h.booths).byId.get(physicalId));
    const location = owner && hallBoothIndex(owner.booths).byId.get(physicalId);
    const applied = owner ?? mapped ?? catalogByHall.get(JSON.stringify([day, row.venueName, row.hallName])) ?? undefined;
    const hall = getHall(day, applied?.name ?? row.hallName, applied?.venueName ?? row.venueName, applied);
    hall.count += 1;
    const boothId = JSON.stringify([hall.id, row.eventBoothId || row.taskId]);
    let booth = hall.booths.get(boothId);
    if (!booth) {
      booth = { id: boothId, code: row.boothCode, boothName: row.boothName, booth: location,
        joined: !!row.joinedBoothIds, unmatched: row.boothIsMapped === false,
        customers: new Map(), count: 0, recorded: 0 };
      hall.booths.set(boothId, booth);
    }
    if (!booth.boothName && row.boothName) booth.boothName = row.boothName;
    if (!booth.boothInfoUrl) {
      // 任务行带有 boothInfoUrl 栏位时以任务行为准（含显式清空的 null），不回退目录；
      // 仅旧资料缺少该栏位时才回退目录，合摊使用合摊记录而不是第一半摊。
      const resolved = Object.hasOwn(row, 'boothInfoUrl') ? resolveBoothInfoUrl(row)
        : resolveBoothInfoUrl(row) ?? resolveBoothInfoUrl(row.joinedBoothIds ? location?.joinedBooth : location);
      if (resolved) booth.boothInfoUrl = resolved;
    }
    booth.count += 1;
    if (task.state.resultStatus !== 'not_recorded') booth.recorded += 1;
    const customerId = JSON.stringify([booth.id, desktop ? customerGroupKey(row) : row.customerDemandId || row.taskId]);
    let customer = booth.customers.get(customerId);
    if (!customer) {
      customer = { id: customerId, name: desktop ? normalizeCustomerName(row.customerName) : row.customerName, tasks: [] };
      booth.customers.set(customerId, customer);
    }
    customer.tasks.push(task);
    if (desktop) taskGroups.set(row.taskId, [boothId, customerId]);
  }

  const days = [...byDay.values()].sort((a, b) => (a.day ?? '\uffff').localeCompare(b.day ?? '\uffff'));
  return { days, taskGroups };
}

export function buildDesktopTaskGroups(tasks: readonly ManagedTask[], halls: readonly TaskEntryHall[], showEmptyHalls: boolean) {
  return buildGroups(tasks, halls, showEmptyHalls, true);
}

export function buildAdaptiveTaskGroups(tasks: readonly ManagedTask[], halls: readonly TaskEntryHall[], showEmptyHalls: boolean) {
  const { days } = buildGroups(tasks, halls, showEmptyHalls, false);
  return days.map(group => ({
    day: group.day,
    halls: [...group.halls.values()]
      .sort((a, b) => nameOrder.compare(a.venueName, b.venueName) || nameOrder.compare(a.name, b.name))
      .map(hall => ({
        ...hall,
        prefixes: hall.hall && hallBoothIndex(hall.hall.booths).prefixRanges,
        emptyStatus: hall.hall && !hall.hall.booths.length
          ? (hall.hall.mapId ? '地图无摊位' : '未套用地图') : '暂无任务',
        booths: [...hall.booths.values()].sort(compareBooths)
          .map(booth => ({ ...booth, customers: [...booth.customers.values()] })),
      })),
  }));
}


export function compareBooths(a: BoothGroup, b: BoothGroup) {
  if (a.booth && b.booth) return compareMapPrefixes(a.booth.prefix, b.booth.prefix)
    || a.booth.number - b.booth.number || nameOrder.compare(a.booth.suffix, b.booth.suffix);
  if (a.booth || b.booth) return a.booth ? -1 : 1;
  return nameOrder.compare(a.code, b.code);
}
