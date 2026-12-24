import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { CalendarDays, ChevronDown, FilterX, Search, X } from 'lucide-react';
import { isDemandPriority, resolvePriorityLabel, type DemandPriority, type ResolvedPriorityDisplayStyle } from '../../domain/priority.ts';
import { mergeBoothExistingProducts, type BoothExistingProductSource } from '../../lib/booth-product-catalog.ts';
import { loadEventDayRoster } from '../../lib/event-day-access.ts';
import { withFieldRequestDeadline } from '../../lib/field-operations.ts';
import { matchesFieldTask, taskSearchTerms, type PurchaseStatusKey } from '../../lib/field-task-search.ts';
import { countCustomerTaskFrequencies } from '../../lib/task-management-stage-8l.ts';
import type { EventMember } from '../../lib/member-operations.ts';
import type { TaskEntryCatalog } from '../../lib/task-entry.ts';
import {
  sortManagedTasks, summarizeManagedTasks, taskBoothGroup, taskHallFilter, type ManagedTasks,
  type TaskManagementScope,
} from '../../lib/task-management.ts';
import {
  buildVenueHallFilterGroups, hasActiveTaskManagementFilters, matchesTaskManagementFilters,
  resolvePriorityFilterOrder, shouldShowDayFilter, shouldShowEmptyTaskHalls, shouldShowHallFilter,
} from '../../lib/task-management-filters.ts';
import type { TaskManagementReview } from '../../lib/task-management-review.ts';
import FilterPopoverSelect, { type FilterPopoverOption } from '../FilterPopoverSelect.tsx';
import { taskEntryHallFilter, visibleTaskEntryHalls } from '../TaskManagementGroups.tsx';
import { useFieldTaskCommentSearch } from '../useFieldTaskCommentSearch.ts';
import { countSecondaryFilters, resolveTaskManagementViewport, type ReviewFilter } from '../../lib/task-management-adaptive.ts';
import { TaskManagementMobileFilters } from '../TaskManagementMobileShell.tsx';
import { noDay, noAssignee, emptyTasks, purchaseStatusOptions, nameSort, dayLabel, type TaskManagementSubPage } from './TaskManagementViews.tsx';
import { tasksPurchaseStatusLabel, useTasksMessages } from '../../i18n/tasks.ts';

type Rosters = Map<string | null, EventMember[] | null>;

function useTaskManagementRosters({ client, userId, teamId, eventId }: TaskManagementScope, daysKey: string, refresh: number) {
  const [rosters, setRosters] = useState<Rosters>(new Map());
  useEffect(() => {
    const lifetime = new AbortController();
    const days = JSON.parse(daysKey) as (string | null)[];
    void Promise.all(days.map(async day => {
      try {
        const members = await withFieldRequestDeadline(lifetime.signal,
          signal => loadEventDayRoster(client, userId, teamId, eventId, day, signal));
        return [day, members] as const;
      } catch {
        return [day, null] as const;
      }
    })).then(entries => {
      if (!lifetime.signal.aborted) setRosters(new Map(entries));
    });
    return () => lifetime.abort();
  }, [client, userId, teamId, eventId, daysKey, refresh]);
  return rosters;
}

type Options = {
  externalDay: string | undefined;
  callbacks: React.RefObject<{ onDaysLoaded?: (days: readonly string[]) => void; onDayChange?: (day: string) => void }>;
  data: ManagedTasks | undefined;
  editingBooth: string | undefined;
  calendar: string[] | undefined;
  catalog: TaskEntryCatalog | undefined;
  scope: TaskManagementScope;
  metadataAttempt: number;
  authorized: boolean;
  page: TaskManagementSubPage;
  review: TaskManagementReview | null;
  viewport: ReturnType<typeof resolveTaskManagementViewport>;
  isMobile: boolean;
  priorityDisplayStyle?: ResolvedPriorityDisplayStyle;
  initialFilter?: { assigneeId?: string; boothCode?: string; nonce: number } | null;
};

export function useTaskListFilters({
  externalDay, callbacks, data, editingBooth, calendar, catalog, scope, metadataAttempt, authorized, page, review, viewport, isMobile, priorityDisplayStyle, initialFilter,
}: Options) {
  const { locale, t } = useTasksMessages();
  const { client, teamId, eventId, userId } = scope;
  const [query, setQuery] = useState('');
  const [day, setDayState] = useState(externalDay ?? '');
  const [halls, setHalls] = useState<string[]>([]);
  const [statuses, setStatuses] = useState<PurchaseStatusKey[]>([]);
  const assignmentEnabled = data?.snapshot.assignmentEnabled !== false;
  const [selectedMembers, setMembers] = useState<string[]>([]);
  const members = useMemo(() => assignmentEnabled ? selectedMembers : [], [assignmentEnabled, selectedMembers]);
  const [customers, setCustomers] = useState<string[]>([]);
  const [priorities, setPriorities] = useState<DemandPriority[]>([]);
  const [reviewFilter, setReviewFilter] = useState<ReviewFilter>('all');

  const dayFilterId = useId();
  const hallFilterId = useId();
  const statusFilterId = useId();
  const priorityFilterId = useId();
  const memberFilterId = useId();
  const customerFilterId = useId();

  function setDay(next: string) {
    setDayState(next);
    callbacks.current.onDayChange?.(next);
  }

  useEffect(() => {
    if (externalDay !== undefined) setDayState(externalDay);
  }, [externalDay]);

  const appliedInitialFilterNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!initialFilter || appliedInitialFilterNonceRef.current === initialFilter.nonce) return;
    appliedInitialFilterNonceRef.current = initialFilter.nonce;
    if (initialFilter.assigneeId) setMembers([initialFilter.assigneeId]);
    if (initialFilter.boothCode) setQuery(initialFilter.boothCode);
  }, [initialFilter]);

  const tasks = useMemo(() => data?.tasks.slice().sort(sortManagedTasks) ?? emptyTasks, [data]);
  const customerTaskCounts = useMemo(() => countCustomerTaskFrequencies(tasks), [tasks]);
  const getExtraBoothProducts = useCallback((target: { boothId: string; joinedBoothId?: string; partnerBoothId?: string }): readonly BoothExistingProductSource[] => {
    const matched = tasks.filter(({ row }) => {
      if (target.joinedBoothId || target.partnerBoothId) {
        if (target.joinedBoothId && row.eventBoothId === target.joinedBoothId) return true;
        if (target.partnerBoothId && row.joinedBoothIds) {
          return row.joinedBoothIds.includes(target.boothId) && row.joinedBoothIds.includes(target.partnerBoothId);
        }
        return false;
      }
      return !row.joinedBoothIds && row.eventBoothId === target.boothId;
    }).map(({ row }) => row);
    return mergeBoothExistingProducts({ rows: matched }).map(({ name, referenceUnitPriceMinor }) => ({
      name,
      referenceUnitPriceMinor,
    }));
  }, [tasks]);
  const customerOptions = useMemo(() => [...new Set(tasks.map(({ row }) => row.customerName).filter(Boolean))].sort(nameSort.compare), [tasks]);
  const editingBoothTasks = useMemo(() => editingBooth ? tasks.filter(({ row }) => taskBoothGroup(row) === editingBooth) : emptyTasks,
    [editingBooth, tasks]);
  const taskDays = useMemo(() => [...new Set(tasks.flatMap(({ row }) => row.eventDay ? [row.eventDay] : []))].sort(), [tasks]);
  const days = calendar ?? catalog?.days.filter((value): value is string => value !== null) ?? taskDays;
  const daysSignature = days.join(',');
  useEffect(() => {
    callbacks.current.onDaysLoaded?.(days);
  }, [daysSignature]);
  const rosterKey = JSON.stringify([...taskDays, ...(tasks.some(({ row }) => !row.eventDay) ? [null] : [])]);
  const rosters = useTaskManagementRosters(scope, rosterKey, metadataAttempt);
  const memberNames = useMemo(() => new Map([...rosters.values()].flatMap(members =>
    members?.map(item => [item.userId, item.displayName] as const) ?? [])), [rosters]);
  const memberOptions = useMemo(() => [...memberNames.entries()].sort((a, b) => nameSort.compare(a[1], b[1])), [memberNames]);
  const priorityMode = data?.snapshot.priorityMode ?? 'three_tier';
  const memberFilterOptions = useMemo<FilterPopoverOption[]>(() => {
    let unassignedCount = 0;
    const assignedCounts = new Map<string, number>();
    for (const { state } of tasks) {
      const ids = state.assigneeIds ?? [];
      if (ids.length === 0) {
        unassignedCount += 1;
      } else {
        for (const id of ids) assignedCounts.set(id, (assignedCounts.get(id) ?? 0) + 1);
      }
    }
    const items: FilterPopoverOption[] = [
      { value: noAssignee, label: t('commonUnassigned'), count: unassignedCount, muted: true },
      ...memberOptions.map(([id, label]) => ({ value: id, label, count: assignedCounts.get(id) ?? 0 })),
    ];
    for (const selectedId of members) {
      if (selectedId !== noAssignee && !items.some(item => item.value === selectedId)) {
        items.push({ value: selectedId, label: memberNames.get(selectedId) ?? t('tmFiltSelectedMember'), count: assignedCounts.get(selectedId) ?? 0 });
      }
    }
    return items;
  }, [tasks, memberOptions, members, memberNames, t]);
  const customerFilterOptions = useMemo<FilterPopoverOption[]>(() => {
    const exactCounts = new Map<string, number>();
    for (const { row } of tasks) {
      if (row.customerName) exactCounts.set(row.customerName, (exactCounts.get(row.customerName) ?? 0) + 1);
    }
    const items: FilterPopoverOption[] = customerOptions.map(name => ({
      value: name,
      label: name,
      count: exactCounts.get(name) ?? 0,
    }));
    for (const selectedName of customers) {
      if (!items.some(item => item.value === selectedName)) {
        items.push({ value: selectedName, label: selectedName, count: exactCounts.get(selectedName) ?? 0 });
      }
    }
    return items;
  }, [tasks, customerOptions, customers]);
  const hasUndatedDay = Boolean(catalog?.days.includes(null) || tasks.some(({ row }) => !row.eventDay));
  const showDayFilter = shouldShowDayFilter({ days, hasUndated: hasUndatedDay, selectedDay: day });
  const hallFilterGroups = useMemo(() => buildVenueHallFilterGroups(
    [
      ...tasks.map(({ row }) => ({
        key: taskHallFilter(row),
        venueName: row.venueName,
        hallName: row.hallName,
        count: 1,
      })),
      ...(catalog?.halls ?? []).map(item => ({
        key: taskEntryHallFilter(item),
        venueName: item.venueName,
        hallName: item.name,
        count: 0,
      })),
    ],
    { selectedHalls: halls, unlocatedLabel: t('commonUnspecifiedHall') },
  ), [tasks, catalog, halls, t]);
  const showHallFilter = useMemo(() => shouldShowHallFilter({
    hallKeys: hallFilterGroups.flatMap(group => group.options.map(option => option.value)),
    selectedHalls: halls,
  }), [hallFilterGroups, halls]);
  const statusFilterOptions = useMemo<FilterPopoverOption[]>(() => {
    const counts = new Map<PurchaseStatusKey, number>();
    for (const [key] of purchaseStatusOptions) counts.set(key, 0);
    for (const { row, state } of tasks) {
      for (const [key] of purchaseStatusOptions) {
        if (matchesFieldTask(row, state, [], key)) counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    return purchaseStatusOptions.map(([value, label]) => ({
      value,
      label: locale === 'zh-CN' ? label : tasksPurchaseStatusLabel(value, locale),
      count: counts.get(value) ?? 0,
      tone: value,
    }));
  }, [tasks, locale]);
  const priorityFilterOptions = useMemo<FilterPopoverOption[]>(() => {
    const order = resolvePriorityFilterOrder(priorityMode, tasks, priorities);
    if (order.length === 0) return [];
    const counts = new Map<DemandPriority, number>();
    for (const { row } of tasks) {
      const priority: DemandPriority = isDemandPriority(row.priority) ? row.priority : 'normal';
      counts.set(priority, (counts.get(priority) ?? 0) + 1);
    }
    return order.map(priority => ({
      value: priority,
      label: resolvePriorityLabel(priority, { mode: priorityMode, style: priorityDisplayStyle, locale, variant: 'label' }),
      count: counts.get(priority) ?? 0,
      tone: priority,
    }));
  }, [priorityMode, priorityDisplayStyle, locale, tasks, priorities]);
  const terms = useMemo(() => taskSearchTerms(query), [query]);
  const commentSearch = useFieldTaskCommentSearch(client, { teamId, eventId, userId, day: day && day !== noDay ? day : null },
    terms.join(' '), authorized && page === 'tasks');
  const displayed = useMemo(() => tasks.filter(task => matchesTaskManagementFilters(
    task,
    { day, halls, statuses, members, customers, priorities, reviewFilter },
    { priorityMode, review, terms, commentMatches: commentSearch.matches.get(task.row.taskId) },
  )), [tasks, day, halls, statuses, members, customers, priorities, reviewFilter, priorityMode, review, terms, commentSearch.matches]);
  const summary = useMemo(() => summarizeManagedTasks(displayed), [displayed]);

  const visibleHalls = useMemo(() => visibleTaskEntryHalls(catalog, day, halls), [catalog, day, halls]);
  const showEmptyHalls = shouldShowEmptyTaskHalls(
    { statuses, members, customers, priorities, reviewFilter },
    { priorityMode, reviewActive: Boolean(review), terms },
  );

  const hasActiveFilters = hasActiveTaskManagementFilters(
    { query, day, halls, statuses, members, customers, priorities, reviewFilter },
    { priorityMode, reviewActive: Boolean(review) },
  );

  function clearFilters() {
    setQuery('');
    setDay('');
    setHalls([]);
    setStatuses([]);
    setMembers([]);
    setCustomers([]);
    setPriorities([]);
    setReviewFilter('all');
  }

  // The mobile sheet shows a label above each field; the desktop bar is a single row, so its labels are for screen readers only.
  const fieldLabel = (text: string, htmlFor: string) => (
    isMobile
      ? <label className="tm-filter-field-label" htmlFor={htmlFor}>{text}</label>
      : <label className="task-management-sr" htmlFor={htmlFor}>{text}</label>
  );
  const searchControl = <label className="task-management-filter-search">
    <span className="task-management-sr">{t('tmFiltSearchLabel')}</span>
    <span className="task-management-search">
      <Search size={15} aria-hidden="true" />
      <input type="search" value={query} placeholder={t('tmFiltSearchPlaceholder')} onChange={event => setQuery(event.target.value)} />
      {query && <button type="button" className="task-management-search-clear" aria-label={t('tmFiltClearSearchAria')} onClick={() => setQuery('')}>
        <X size={13} aria-hidden="true" />
      </button>}
    </span>
  </label>;
  const locationFilters = <>
    {showDayFilter && <div className="task-management-filter-field task-management-filter-day" data-active={Boolean(day) || undefined}>
      {fieldLabel(t('tmFiltEventDayLabel'), dayFilterId)}
      <span className="task-management-day-select">
        <CalendarDays size={14} aria-hidden="true" className="task-management-day-icon" />
        <select id={dayFilterId} value={day} onChange={event => setDay(event.target.value)}>
          <option value="">{t('tmFiltAllDays')}</option>
          {days.map(item => <option key={item} value={item}>{dayLabel(item, days, locale)}</option>)}
          {day && day !== noDay && !days.includes(day) && <option value={day}>{dayLabel(day, days, locale)}</option>}
          {(hasUndatedDay || day === noDay) && <option value={noDay}>{t('commonUnspecifiedDay')}</option>}
        </select>
        <ChevronDown size={13} aria-hidden="true" className="task-management-day-chevron" />
      </span>
    </div>}
    {showHallFilter && <div className="task-management-filter-field">
      {fieldLabel(t('tmFiltVenueHallLabel'), hallFilterId)}
      <FilterPopoverSelect
        id={hallFilterId}
        multiple
        variant="field"
        scene={viewport.scene}
        icon="building"
        values={halls}
        allLabel={t('tmFiltAllHalls')}
        totalCount={tasks.length}
        groups={hallFilterGroups}
        ariaLabelPrefix={t('tmFiltHallAria')}
        searchPlaceholder={t('tmFiltHallSearchPlaceholder')}
        searchAriaLabel={t('tmFiltHallSearchLabel')}
        listboxLabel={t('tmFiltHallListLabel')}
        emptySearchText={t('tmFiltHallEmpty')}
        onChange={setHalls}
      />
    </div>}
  </>;
  const statusControl = <div className="task-management-filter-field">
    {fieldLabel(t('tmFiltStatusLabel'), statusFilterId)}
    <FilterPopoverSelect
      id={statusFilterId}
      multiple
      searchable={false}
      variant="field"
      scene={viewport.scene}
      icon="status"
      values={statuses}
      allLabel={t('commonStatusAll')}
      totalCount={tasks.length}
      options={statusFilterOptions}
      ariaLabelPrefix={t('tmFiltStatusAria')}
      listboxLabel={t('tmFiltStatusListLabel')}
      onChange={next => setStatuses(next as PurchaseStatusKey[])}
    />
  </div>;
  const priorityControl = priorityMode !== 'off' ? <div className="task-management-filter-field">
    {fieldLabel(t('tmFiltPriorityLabel'), priorityFilterId)}
    <FilterPopoverSelect
      id={priorityFilterId}
      multiple
      searchable={false}
      variant="field"
      scene={viewport.scene}
      icon="priority"
      values={priorities}
      allLabel={t('tmFiltAllPriorities')}
      totalCount={tasks.length}
      options={priorityFilterOptions}
      ariaLabelPrefix={t('tmFiltPriorityAria')}
      listboxLabel={t('tmFiltPriorityListLabel')}
      onChange={next => setPriorities(next as DemandPriority[])}
    />
  </div> : null;
  const peopleFilters = <>
    {assignmentEnabled && <div className="task-management-filter-field">
      {fieldLabel(t('tmFiltAssigneeLabel'), memberFilterId)}
      <FilterPopoverSelect
        id={memberFilterId}
        multiple
        variant="field"
        scene={viewport.scene}
        icon="users"
        values={members}
        allLabel={t('tmFiltAllMembers')}
        totalCount={tasks.length}
        options={memberFilterOptions}
        ariaLabelPrefix={t('tmFiltAssigneeAria')}
        searchPlaceholder={t('tmFiltAssigneeSearchPlaceholder')}
        searchAriaLabel={t('tmFiltAssigneeSearchLabel')}
        listboxLabel={t('tmFiltAssigneeListLabel')}
        emptySearchText={t('tmFiltAssigneeEmpty')}
        onChange={setMembers}
      />
    </div>}
    <div className="task-management-filter-field">
      {fieldLabel(t('tmFiltCustomerLabel'), customerFilterId)}
      <FilterPopoverSelect
        id={customerFilterId}
        multiple
        variant="field"
        scene={viewport.scene}
        icon="user"
        values={customers}
        allLabel={t('tmFiltAllCustomers')}
        totalCount={tasks.length}
        options={customerFilterOptions}
        ariaLabelPrefix={t('tmFiltCustomerAria')}
        searchPlaceholder={t('tmFiltCustomerSearchPlaceholder')}
        searchAriaLabel={t('tmFiltCustomerSearchLabel')}
        listboxLabel={t('tmFiltCustomerListLabel')}
        emptySearchText={t('tmFiltCustomerEmpty')}
        onChange={setCustomers}
      />
    </div>
  </>;
  const visibleDesktopFilterCount = Number(showDayFilter) + Number(showHallFilter) + 1 + Number(priorityMode !== 'off') + 1 + Number(assignmentEnabled);
  const filterControls = isMobile ? <TaskManagementMobileFilters search={searchControl} statuses={statuses} onStatuses={setStatuses}
    count={countSecondaryFilters({ day, hall: halls, member: members, customer: customers, priority: priorities, reviewFilter }, !!review, priorityMode !== 'off')}
    hasActiveFilters={hasActiveFilters} clearFilters={clearFilters}>
    {locationFilters}{priorityControl}{peopleFilters}
    {review && <label>{t('tmFiltReviewStatusLabel')}<select value={reviewFilter} onChange={event => setReviewFilter(event.target.value as ReviewFilter)}>
      <option value="all">{t('commonAll')}</option><option value="pending">{t('tmUnconfirmed')}</option><option value="confirmed">{t('tmConfirmed')}</option>
    </select></label>}
  </TaskManagementMobileFilters> : <div className="task-management-filters-panel">
    <div
      className="task-management-filters"
      data-has-priority={priorityMode !== 'off' || undefined}
      data-filter-count={visibleDesktopFilterCount}
    >
      {searchControl}{locationFilters}{statusControl}{priorityControl}{peopleFilters}
    </div>
    <button
      type="button"
      className="task-management-filters-reset"
      aria-label={t('tmMobResetAllFilters')}
      title={t(hasActiveFilters ? 'tmMobResetAllFilters' : 'tmFiltNoActiveFilters')}
      disabled={!hasActiveFilters}
      data-active={hasActiveFilters || undefined}
      onClick={clearFilters}
    >
      <FilterX size={15} aria-hidden="true" />
    </button>
  </div>;
  return {
    tasks, displayed, visibleHalls, showEmptyHalls, days, summary, setReviewFilter, editingBoothTasks, halls,
    day, customers, clearFilters, setDay, setHalls, priorityMode, customerTaskCounts, getExtraBoothProducts,
    assignmentEnabled, rosters, commentSearch, hasActiveFilters, reviewFilter, filterControls, memberNames
  };
}

export type TaskManagementList = ReturnType<typeof useTaskListFilters>;
