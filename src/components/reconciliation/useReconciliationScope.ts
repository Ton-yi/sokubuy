import { useMemo } from 'react';
import type { ReconciliationLine } from '../../lib/field-reconciliation.ts';
import type { FormalReport } from '../../lib/field-formal-settlement.ts';
import {
  desktopLedgerMatchesPurchaseStatus, desktopLedgerMatchesQueue, desktopLedgerPurchaseStatus,
  desktopPurchaseStatusFilters, desktopQueueKinds,
  type DesktopPurchaseStatusFilter, type DesktopQueueKind,
} from '../../lib/desktop-reconciliation.ts';
import {
  classifyComparison, comparisonFilterOptions, comparisonFromLedgerLine, matchesComparisonFilters,
  type ComparisonFilters,
} from '../../lib/comparison-filters.ts';
import {
  flattenReconciliationGroups, groupReconciliationItems, reconciliationGroupItemFromLedgerLine,
  summarizeReconciliationItems, type ReconciliationGroupBy,
} from '../../lib/reconciliation-grouped-view.ts';
import { matchesTaskSearch, taskSearchTerms } from '../../lib/field-task-search.ts';
import type { ManagedTask } from '../../lib/task-management.ts';
import {
  buildVenueHallFilterGroups, shouldShowDayFilter, shouldShowHallFilter,
} from '../../lib/task-management-filters.ts';
import { useTasksMessages } from '../../i18n/tasks.ts';

const all = 'all';
const unassigned = 'unassigned';
const collator = new Intl.Collator('zh-Hans', { numeric: true, sensitivity: 'base' });
const hallKey = (venue: string | null, hall: string | null) => JSON.stringify([venue ?? '', hall ?? '']);

function compareLines(a: ReconciliationLine, b: ReconciliationLine) {
  return collator.compare(a.eventDay ?? '', b.eventDay ?? '') || collator.compare(a.venueName ?? '', b.venueName ?? '')
    || collator.compare(a.hallName ?? '', b.hallName ?? '') || collator.compare(a.boothCode, b.boothCode)
    || collator.compare(a.itemName, b.itemName) || a.requestId.localeCompare(b.requestId);
}

export function useReconciliationScope({
  days,
  day,
  selectedDay,
  selectedHalls,
  tasks,
  memberNames,
  assignmentEnabled,
  assignees,
  filters,
  query,
  commentMatches,
  kind,
  purchaseStatus,
  groupBy,
  report,
  lines,
  formalForDay,
}: {
  days: readonly string[];
  day: string;
  selectedDay: string | null | undefined;
  selectedHalls: readonly string[];
  tasks: readonly ManagedTask[];
  memberNames: ReadonlyMap<string, string>;
  assignmentEnabled: boolean;
  assignees: readonly string[];
  filters: ComparisonFilters;
  query: string;
  commentMatches: ReadonlyMap<string, readonly string[]>;
  kind: DesktopQueueKind;
  purchaseStatus: DesktopPurchaseStatusFilter;
  groupBy: ReconciliationGroupBy;
  report?: FormalReport;
  lines: readonly ReconciliationLine[];
  formalForDay: (day: string | null) => FormalReport | undefined;
}) {
  const { locale, t } = useTasksMessages();

  const hasUndatedDay = Boolean(
    report?.days.some(item => item.day === null)
    || lines.some(line => line.eventDay === null)
    || tasks.some(({ row }) => !row.eventDay),
  );
  const calendar = useMemo(() => {
    const dated = [...new Set([
      ...days,
      ...(report?.days.flatMap(item => item.day ? [item.day] : []) ?? []),
      ...(typeof selectedDay === 'string' ? [selectedDay] : []),
    ])].sort();
    return [...dated, ...(selectedDay === null || hasUndatedDay ? [null] : [])];
  }, [days, report, hasUndatedDay, selectedDay]);

  const showDayFilter = useMemo(
    () => shouldShowDayFilter({ days: calendar, hasUndated: hasUndatedDay, selectedDay: day }),
    [calendar, hasUndatedDay, day],
  );
  const dayScopedLines = useMemo(
    () => lines.filter(line => selectedDay === undefined || line.eventDay === selectedDay),
    [lines, selectedDay],
  );
  const hallFilterGroups = useMemo(() => buildVenueHallFilterGroups([
    ...tasks.flatMap(({ row }) => {
      const key = hallKey(row.venueName, row.hallName);
      return selectedDay === undefined || (row.eventDay ?? null) === selectedDay || selectedHalls.includes(key)
        ? [{ key, venueName: row.venueName, hallName: row.hallName, count: 0 }] : [];
    }),
    ...dayScopedLines.map(line => ({ key: hallKey(line.venueName, line.hallName), venueName: line.venueName, hallName: line.hallName, count: 1 })),
  ], { selectedHalls, unlocatedLabel: t('commonUnlocatedHall') }), [dayScopedLines, tasks, selectedDay, selectedHalls, t]);

  const showHallFilter = useMemo(() => shouldShowHallFilter({
    hallKeys: hallFilterGroups.flatMap(group => group.options.map(option => option.value)),
    selectedHalls,
  }), [hallFilterGroups, selectedHalls]);

  const baseScoped = useMemo(() => dayScopedLines.filter(line =>
    selectedHalls.length === 0 || selectedHalls.includes(hallKey(line.venueName, line.hallName)),
  ).sort(compareLines), [dayScopedLines, selectedHalls]);

  const allocationTaskIds = useMemo(() => {
    if (selectedHalls.length === 0) return undefined;
    const ids = new Set(tasks.filter(({ row }) => selectedHalls.includes(hallKey(row.venueName, row.hallName))).map(({ row }) => row.taskId));
    for (const line of baseScoped) if (line.taskId) ids.add(line.taskId);
    return ids;
  }, [baseScoped, selectedHalls, tasks]);

  const terms = taskSearchTerms(query);
  const taskMap = useMemo(() => new Map(tasks.map(task => [task.row.taskId, task])), [tasks]);

  const memberOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const line of baseScoped) {
      const task = line.taskId ? taskMap.get(line.taskId) : undefined;
      if (!task) continue;
      for (const id of task.state.assigneeIds?.length ? task.state.assigneeIds : [unassigned]) {
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
    return [
      { value: unassigned, label: t('commonUnassigned'), count: counts.get(unassigned) ?? 0 },
      ...[...new Set([...memberNames.keys(), ...counts.keys(), ...assignees])].filter(id => id !== unassigned)
        .map(id => ({ value: id, label: memberNames.get(id) ?? t('commonMember'), count: counts.get(id) ?? 0 }))
        .sort((a, b) => collator.compare(a.label, b.label)),
    ];
  }, [baseScoped, taskMap, memberNames, assignees, t]);

  const matchesAssignees = (line: ReconciliationLine) => {
    if (!assignmentEnabled || !assignees.length) return true;
    const task = line.taskId ? taskMap.get(line.taskId) : undefined;
    if (!task) return false;
    const ids = task.state.assigneeIds;
    return ids?.length ? ids.some(id => assignees.includes(id)) : assignees.includes(unassigned);
  };
  const maxPriceFor = (line: ReconciliationLine) => line.taskId ? taskMap.get(line.taskId)?.row.maxUnitPriceMinor ?? null : null;
  const lineKind = (line: ReconciliationLine) => classifyComparison(comparisonFromLedgerLine(line, maxPriceFor(line))).kind;
  const lineGroupItem = (line: ReconciliationLine) => reconciliationGroupItemFromLedgerLine(line, {
    formal: formalForDay(line.eventDay), comparisonKind: lineKind(line), maxUnitPriceMinor: maxPriceFor(line),
  });
  const lineMatchesFilters = (line: ReconciliationLine) => matchesComparisonFilters(
    { customerName: line.customerName, venueName: line.venueName, hallName: line.hallName, kind: lineKind(line) },
    { ...filters, hall: all },
  );
  const filterOptions = useMemo(() => {
    const raw = comparisonFilterOptions(baseScoped, filters);
    if (locale === 'zh-CN') return raw;
    return {
      ...raw,
      customers: raw.customers.map(option => option.value === 'none' ? { ...option, label: t('commonUnspecifiedCustomer') } : option),
    };
  }, [baseScoped, filters, locale, t]);

  const scoped = baseScoped.filter(line => lineMatchesFilters(line) && matchesAssignees(line));
  const searched = scoped.filter(line => {
    if (!terms.length) return true;
    const id = line.taskId;
    const task = id ? taskMap.get(id) : undefined;
    return matchesTaskSearch(terms, [
      line.boothCode, ...(task?.row.joinedBoothCodes ?? []), line.boothName, line.itemName, line.venueName, line.hallName, line.buyerName, line.recorderName,
      line.customerName, line.note, line.proposal?.note, task?.row.note, task?.row.boothCustomerNote, task?.row.boothTaskNote?.text,
      ...(id ? commentMatches.get(id) ?? [] : []),
    ]);
  });
  const linePurchaseContext = (line: ReconciliationLine) => ({
    formal: formalForDay(line.eventDay),
    provisional: line.taskId ? taskMap.get(line.taskId)?.state.provisional : null,
  });
  const purchaseScoped = searched.filter(line => desktopLedgerMatchesPurchaseStatus(line, purchaseStatus, linePurchaseContext(line)));
  const queueRows = new Map(desktopQueueKinds.map(([key]) => [key, purchaseScoped.filter(line =>
    desktopLedgerMatchesQueue(line, key, formalForDay(line.eventDay)))]));
  const queueCounts = new Map(desktopQueueKinds.map(([key]) => [key, queueRows.get(key)?.length ?? 0]));
  const rows = queueRows.get(kind) ?? [];
  const currentQueueAllStatuses = kind === 'all' ? [] : searched.filter(line => desktopLedgerMatchesQueue(line, kind, formalForDay(line.eventDay)));
  const purchaseStatusCounts = (() => {
    const scopeLines = kind === 'all' ? searched : currentQueueAllStatuses;
    const counts = new Map<DesktopPurchaseStatusFilter, number>(desktopPurchaseStatusFilters.map(([key]) => [key, 0]));
    counts.set('all', scopeLines.length);
    for (const line of scopeLines) {
      const status = desktopLedgerPurchaseStatus(line, linePurchaseContext(line));
      if (status) counts.set(status, (counts.get(status) ?? 0) + 1);
    }
    return counts;
  })();
  const allQueueForPurchaseStatusCount = kind === 'all' ? 0
    : searched.filter(line => desktopLedgerMatchesPurchaseStatus(line, purchaseStatus, linePurchaseContext(line))).length;

  const overviewStats = summarizeReconciliationItems(baseScoped.map(lineGroupItem));
  const groups = groupReconciliationItems(rows.map(lineGroupItem), groupBy);
  const orderedRows = flattenReconciliationGroups(groups);
  const rowIndex = new Map(orderedRows.map((line, index) => [line.requestId, index]));

  return {
    calendar, showDayFilter, dayScopedLines, hallFilterGroups, showHallFilter, baseScoped, allocationTaskIds,
    terms, taskMap, memberOptions, matchesAssignees, lineKind, lineMatchesFilters, filterOptions,
    searched, linePurchaseContext, queueCounts, purchaseStatusCounts, allQueueForPurchaseStatusCount,
    overviewStats, groups, orderedRows, rowIndex,
  };
}
