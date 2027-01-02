import { useNoticeTimeout } from '../useNoticeTimeout.ts';
import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { deriveFieldSettingsOutboxIndicator } from '../../lib/field-outbox-backup.ts';
import { resolveBoothInfoUrl } from '../../lib/booth-info-url.ts';
import { DEFAULT_COMPARISON_FILTERS, classifyComparison, comparisonCustomerKey,
  comparisonFilterOptions, comparisonFromFieldRow, isComparisonFiltersClean,
  matchesComparisonFilters, type ComparisonFilters, type ComparisonKind } from '../../lib/comparison-filters.ts';
import { summaryRowFromFieldComparison, type SummaryImageRow } from '../../lib/reconciliation-summary-image.ts';
import { taskBoothPhoto, taskCatalogImages } from '../../lib/field-task-images.ts';
import { type CloudDemandTask } from '../../lib/cloud-demand.ts';
import { type FieldTaskState } from '../../lib/field-operations.ts';
import { fieldBoothTodoKey, groupFieldBoothTodos } from '../../lib/field-booth-todos.ts';
import { summarizeFieldDays, summarizeFieldMaps, summarizeFieldRoutes } from '../../lib/field-menu-progress.ts';
import { fieldChatBoothKey } from '../../lib/field-chat-booths.ts';
import { resolveEffectiveTodoSortRoute, sortFieldTodoBooths, type FieldTodoSortRouteOption } from '../../lib/field-todo-sort.ts';
import { fieldTodoCandidates, isPurchaseStatusFilterEmpty,
  matchesFieldTask, matchesTaskSearch, matchesUnallocatedPurchaseFilter, taskSearchTerms } from '../../lib/field-task-search.ts';
import { suggestedPurchasePrice } from '../FieldPurchaseEditor.tsx';
import { useFieldTaskCommentSearch } from '../useFieldTaskCommentSearch.ts';
import { getFieldTranslator } from '../../i18n/field.ts';
import { comparisonReceiptProductKey, comparisonReceiptProduct } from './fieldPageShared.tsx';
import type { FieldPagePorts } from './fieldPageShared.tsx';
import type { useFieldMapChatState, useFieldSessionState, useFieldViewportState } from './fieldPageState.tsx';
import type { useDayRoutes, useRouteLibraryActions } from './fieldRouteLibrary.tsx';
import { buildFieldBoothFilterIndex, countActiveFieldBoothFilters, countNonDeferralBoothFilters, resolveEffectiveAssigneeFilterId } from '../field/field-booth-filter-engine.ts';
import { useFieldBoothFilterEntries, useFieldBoothOptions, usePreviousMapMark } from './fieldBoothFilterData.ts';
import type { useBoothDirectory, useDayRosterState } from './boothDirectory.tsx';
import type { useFieldDataRefresh } from './fieldDataRefresh.tsx';
import type { useFieldPurchaseActions } from './fieldPurchases.tsx';

type FieldPageModels = Pick<FieldPagePorts, 'updates' | 'props' | 'markUpdates' | 'deferralUpdates'> & {
  mapChat: ReturnType<typeof useFieldMapChatState>;
  dayRoutes: ReturnType<typeof useDayRoutes>;
  session: ReturnType<typeof useFieldSessionState>;
  roster: ReturnType<typeof useDayRosterState>;
  directory: ReturnType<typeof useBoothDirectory>;
  sync: ReturnType<typeof useFieldDataRefresh>;
  viewportState: ReturnType<typeof useFieldViewportState>;
  taskSearch: ReturnType<typeof useFieldTaskSearch>;
  routeLibrary: ReturnType<typeof useRouteLibraryActions>;
  comparison: ReturnType<typeof useFieldComparison>;
  purchases: ReturnType<typeof useFieldPurchaseActions>;
};

export function useFieldTaskSearch(
  model: Pick<FieldPageModels, 'props' | 'session' | 'mapChat' | 'viewportState' | 'updates' | 'directory' | 'markUpdates' | 'sync' | 'dayRoutes' | 'roster'>,
) {
  const { userId, client } = model.props;
  const { mapId, eventId, query, teamId, accessLost, tab, sharedBoothFilter, dayWithoutMap } = model.session;
  const assignmentEnabled = model.session.data?.snapshot.assignmentEnabled !== false;
  const deferralEnabled = model.session.preferences.deferral.enabled;
  const effectiveFilter = useMemo(() => ({
    ...sharedBoothFilter, ...(assignmentEnabled ? {} : { assigneeEnabled: false }), ...(deferralEnabled ? {} : { deferralListId: null }),
  }), [assignmentEnabled, deferralEnabled, sharedBoothFilter]);
  const purchaseFilter = sharedBoothFilter.statuses;
  const { mapSearch, focusedTodoBooth } = model.mapChat;
  const { todoFocusTarget, chromeScroll, mainViewport } = model.viewportState;
  const { rows, states, selectedDay, boothsById } = model.updates;
  const { chatBooths } = model.directory;
  const { mapMarks } = model.markUpdates;
  const { inDeferred, deferralRows, reminderOnly, focusedReminder, deferredSummary, selectedKind } = model.sync;
  const { dayRows, dayMapIds } = model.dayRoutes;

  const mapGroups = mapSearch ? groupFieldBoothTodos(dayRows.filter(row => row.boothIsMapped !== false && row.eventMapId &&
    (row.eventMapId === mapId || dayMapIds.has(row.eventMapId)))) : [];
  const mapEmptyBooths = mapSearch ? chatBooths.entries.filter(booth => !booth.groupId && booth.mapId &&
    (booth.mapId === mapId || dayMapIds.has(booth.mapId))) : [];
  const previousMapMark = usePreviousMapMark(model);
  const markedByTeammates = useMemo(() => new Set(mapMarks.marks.filter(mark => mark.userId !== userId).map(mark => mark.boothId)), [mapMarks.marks, userId]);
  const searchTerms = useMemo(() => taskSearchTerms(query), [query]);
  const commentSearch = useFieldTaskCommentSearch(client, { teamId, eventId, userId, day: inDeferred ? null : selectedDay },
    searchTerms.join(' '), !accessLost && (tab === 'tasks' || tab === 'differences'));
  const purchaseFilterEmpty = isPurchaseStatusFilterEmpty(purchaseFilter);
  const todoFocus = focusedTodoBooth && (chatBooths.byKey.get(fieldChatBoothKey(focusedTodoBooth)) ?? focusedTodoBooth);
  const todoFocusGroup = todoFocus?.groupId ? boothsById.get(todoFocus.groupId) : undefined;
  const entries = useFieldBoothFilterEntries(model);
  const boothFilterIndex = useMemo(() => buildFieldBoothFilterIndex(entries), [entries]);
  const matchedBoothIds = useMemo(() => boothFilterIndex.match(effectiveFilter, userId), [boothFilterIndex, effectiveFilter, userId]);
  const mapFilterActive = countActiveFieldBoothFilters(effectiveFilter) > 0;
  const otherFilterCount = countNonDeferralBoothFilters(effectiveFilter);
  const { assigneeOptions, customerOptions, mapMatchedBoothIds, matchedMapBoothCodes } =
    useFieldBoothOptions(model, entries, matchedBoothIds, assignmentEnabled);
  const candidates = fieldTodoCandidates(rows, dayRows, {
    mapId, dayWithoutMap, inDeferred, searchTerms, purchaseFilter,
    assignedToMe: Boolean(resolveEffectiveAssigneeFilterId(effectiveFilter, userId)) || effectiveFilter.customerNames.length > 0,
  });
  const deferredCandidateCount = !inDeferred ? candidates.filter(row => deferralRows.has(row.taskId)).length : 0;
  const shown = candidates.filter(row => {
    if (inDeferred !== deferralRows.has(row.taskId)) return false;
    return (!matchedBoothIds || matchedBoothIds.has(fieldBoothTodoKey(row))) &&
      matchesFieldTask(row, states.get(row.taskId), searchTerms, 'all', commentSearch.matches.get(row.taskId));
  });
  if (!inDeferred && todoFocusGroup) {
    const visibleIds = new Set(shown.map(row => row.taskId));
    for (const row of todoFocusGroup.rows) if (!visibleIds.has(row.taskId)) shown.push(row);
  }
  const todoFocusId = todoFocusGroup?.id;
  useLayoutEffect(() => {
    if (tab !== 'tasks' || !focusedTodoBooth || !todoFocusTarget.current) return;
    const element = todoFocusTarget.current;
    element.focus({ preventScroll: true });
    element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    chromeScroll.current = { top: mainViewport.current?.scrollTop ?? 0, distance: 0 };
  }, [tab, focusedTodoBooth, todoFocusId]);
  const shownReminders = reminderOnly.filter(row => row.taskId === focusedReminder || !otherFilterCount
    && matchesTaskSearch(searchTerms, [row.boothCode, row.itemName, row.signingNote]));
  const hiddenDeferredCount = inDeferred && otherFilterCount
    ? Math.max(0, (deferredSummary[selectedKind]?.count ?? 0) - (matchedBoothIds?.size ?? 0)
      - shownReminders.length) : 0;
  return {
    effectiveFilter, matchedBoothIds, mapMatchedBoothIds, mapMatchCount: mapMatchedBoothIds.size,
    matchedMapBoothCodes, mapFilterActive, hiddenDeferredCount, deferredCandidateCount, assigneeOptions, customerOptions,
    searchTerms, commentSearch, purchaseFilterEmpty, shown, mapGroups, markedByTeammates, previousMapMark,
    mapEmptyBooths, todoFocus, todoFocusId, shownReminders,
  };
}

export function useFieldComparison(
  model: Pick<FieldPageModels, 'session' | 'mapChat' | 'viewportState' | 'updates' | 'directory' | 'dayRoutes' | 'taskSearch'>,
) {
  const { data, sharedBoothFilter, tab, comparisonFilters, setComparisonFilters, locale } = model.session;
  const purchaseFilter = sharedBoothFilter.statuses;
  const t = getFieldTranslator(locale);
  const { focusedComparisonBooth, setFocusedComparisonBooth } = model.mapChat;
  const { comparisonFocusTarget, chromeScroll, mainViewport } = model.viewportState;
  const { boothsById, selectedDay, displayedStates } = model.updates;
  const { chatBooths } = model.directory;
  const { dayRows, selectableDays } = model.dayRoutes;
  const { searchTerms, commentSearch, purchaseFilterEmpty } = model.taskSearch;

  const progress = data?.snapshot;
  const comparisonFocus = focusedComparisonBooth && (chatBooths.byKey.get(fieldChatBoothKey(focusedComparisonBooth)) ?? focusedComparisonBooth);
  const comparisonFocusGroup = comparisonFocus?.groupId ? boothsById.get(comparisonFocus.groupId) : undefined;
  const comparisonFocusId = comparisonFocusGroup?.id;
  const comparisonUnallocatedAll = (data?.snapshot.unallocatedItems ?? []).filter(item => item.eventDay === selectedDay);
  const comparisonUnallocatedSearched = comparisonUnallocatedAll.filter(item =>
    matchesUnallocatedPurchaseFilter(item.quantity, purchaseFilter)
    && matchesTaskSearch(searchTerms, [item.boothCode, item.boothName, item.hallName, item.itemName, '未分配']));
  // Classified only while the comparison tab is open.
  const comparisonKinds = useMemo(() => {
    const kinds = new Map<string, ComparisonKind>();
    if (tab !== 'differences') return kinds;
    for (const row of dayRows) {
      const state = displayedStates.get(row.taskId);
      kinds.set(row.taskId, classifyComparison(comparisonFromFieldRow(row, suggestedPurchasePrice(row), state, comparisonReceiptProduct(row, state))).kind);
    }
    return kinds;
  }, [tab, dayRows, displayedStates]);
  // Unallocated purchases carry no venue; borrow it when exactly one venue uses that hall name.
  const comparisonVenueByHall = useMemo(() => {
    const venues = new Map<string, string | null>();
    for (const row of dayRows) {
      const venue = row.venueName ?? '';
      const known = venues.get(row.hallName);
      venues.set(row.hallName, known === undefined || known === venue ? venue : null);
    }
    return venues;
  }, [dayRows]);
  const comparisonItemVenue = (hallName: string) => comparisonVenueByHall.get(hallName) ?? '';
  const comparisonOptions = useMemo(() => comparisonFilterOptions([
    ...dayRows.map(row => ({ customerName: row.customerName, venueName: row.venueName ?? '', hallName: row.hallName })),
    ...comparisonUnallocatedAll.map(item => ({ customerName: null, venueName: comparisonItemVenue(item.hallName), hallName: item.hallName })),
  ], comparisonFilters), [dayRows, data?.snapshot.unallocatedItems, selectedDay, comparisonFilters, comparisonVenueByHall]);
  // Exports, KPIs and the inline editor use only rows that match every filter. The chat-focused booth may
  // stay visible in the list, but it never leaks into the totals.
  const comparisonStrictRows = dayRows.filter(row =>
    matchesFieldTask(row, displayedStates.get(row.taskId), searchTerms, purchaseFilter, commentSearch.matches.get(row.taskId))
    && matchesComparisonFilters({ customerName: row.customerName, venueName: row.venueName ?? '', hallName: row.hallName,
      kind: comparisonKinds.get(row.taskId) ?? 'pending' }, comparisonFilters));
  const comparisonStrictIds = new Set(comparisonStrictRows.map(row => row.taskId));
  const comparisonRows = comparisonFocusId
    ? dayRows.filter(row => comparisonStrictIds.has(row.taskId) || fieldBoothTodoKey(row) === comparisonFocusId) : comparisonStrictRows;
  const comparisonUnallocatedItems = comparisonUnallocatedSearched.filter(item =>
    matchesComparisonFilters({ customerName: null, venueName: comparisonItemVenue(item.hallName), hallName: item.hallName, kind: 'diff' }, comparisonFilters));
  const comparisonScoped = !isComparisonFiltersClean(comparisonFilters) || searchTerms.length > 0 || !purchaseFilterEmpty;
  const isMemberPendingAllocation = (state: FieldTaskState | undefined) =>
    Boolean(state?.boothPurchase?.pendingAllocation && (state.boothPurchase.memberPendingAllocation ?? !state.purchase));
  const comparisonScope = tab === 'differences' ? (() => {
    const receiptCandidates = new Map<string, Set<string>>();
    for (const row of dayRows) {
      const state = displayedStates.get(row.taskId);
      const receipt = state?.boothPurchase;
      if (!receipt || !isMemberPendingAllocation(state)) continue;
      const ids = receiptCandidates.get(receipt.id) ?? new Set<string>();
      ids.add(row.taskId);
      receiptCandidates.set(receipt.id, ids);
    }
    const seen = new Set<string>();
    const scope = { known: 0, remaining: 0, pendingPrice: 0, diff: 0, total: comparisonStrictRows.length + comparisonUnallocatedItems.length };
    for (const row of comparisonStrictRows) {
      const state = displayedStates.get(row.taskId);
      const receipt = state?.boothPurchase;
      const memberPending = isMemberPendingAllocation(state);
      if (receipt && memberPending && !seen.has(receipt.id)) {
        seen.add(receipt.id);
        const candidates = receiptCandidates.get(receipt.id);
        // A shared pending receipt belongs to nobody until every pending candidate is in scope.
        if (candidates && [...candidates].every(id => comparisonStrictIds.has(id))) {
          scope.known += receipt.unallocatedAmountMinor ?? 0;
          scope.pendingPrice += receipt.unpricedProductCount ?? 0;
        } else scope.pendingPrice++;
      }
      if (state?.purchase) {
        if (state.purchase.amountMinor === null) scope.pendingPrice++;
        else scope.known += state.purchase.amountMinor;
      } else if (!memberPending) scope.remaining++;
      if (comparisonKinds.get(row.taskId) === 'diff') scope.diff++;
    }
    for (const item of comparisonUnallocatedItems) {
      if (item.amountMinor === null) scope.pendingPrice++;
      else scope.known += item.amountMinor;
      scope.diff++;
    }
    return scope;
  })() : undefined;
  const comparisonBoothKey = (row: { venueName?: string | null; hallName: string | null; boothCode: string }) =>
    JSON.stringify([selectedDay, row.venueName ?? '', row.hallName, row.boothCode]);
  function comparisonExpenseRows(): SummaryImageRow[] {
    const expenses = new Map<string, number | null>();
    for (const expense of progress?.boothExpenses ?? []) if (expense.eventDay === selectedDay) expenses.set(expense.receiptId, expense.amountMinor);
    const owners = new Map<string, CloudDemandTask>();
    for (const row of dayRows) {
      const receipt = displayedStates.get(row.taskId)?.boothPurchase;
      if (!receipt) continue;
      if (!owners.has(receipt.id)) owners.set(receipt.id, row);
      if (!progress?.boothExpenses && receipt.boothExpenseMinor !== undefined && !expenses.has(receipt.id)) expenses.set(receipt.id, receipt.boothExpenseMinor);
    }
    return [...expenses].map(([receiptId, amount]): SummaryImageRow => {
      const owner = owners.get(receiptId);
      return {
        key: 'expense:' + receiptId, kind: 'expense', hallName: owner?.hallName ?? null, venueName: owner?.venueName ?? null,
        boothCode: owner?.boothCode ?? t('reconcileBoothFee'), boothName: owner?.boothName ?? null, boothInfoUrl: owner ? resolveBoothInfoUrl(owner) : null,
        boothKey: owner ? comparisonBoothKey(owner) : 'expense:' + receiptId, itemName: t('reconcileBoothFee'), unitLabel: null, customerName: null,
        plannedQty: null, plannedUnitMinor: null, actualQty: null, actualUnitMinor: null, actualMinor: amount, result: null,
      };
    });
  }
  // With a customer key the image covers that customer only: no unallocated items and no booth fees.
  function comparisonShareRows(customerKey?: string): SummaryImageRow[] {
    const shareRows = customerKey === undefined ? comparisonStrictRows
      : comparisonStrictRows.filter(row => comparisonCustomerKey(row.customerName) === customerKey);
    const shareUnallocated = customerKey === undefined || comparisonCustomerKey(null) === customerKey ? comparisonUnallocatedItems : [];
    return [
      ...shareRows.map(row => {
        const state = displayedStates.get(row.taskId);
        const receipt = state?.boothPurchase;
        const memberPending = isMemberPendingAllocation(state);
        const productKey = receipt && comparisonReceiptProductKey(row, state);
        const product = comparisonReceiptProduct(row, state);
        const pendingRows = receipt && memberPending
          ? dayRows.filter(other => {
            const otherState = displayedStates.get(other.taskId);
            return otherState?.boothPurchase?.id === receipt.id && isMemberPendingAllocation(otherState)
              && comparisonReceiptProductKey(other, otherState) === productKey;
          }).length : 0;
        const thumbImage = taskCatalogImages(row)[0] ?? taskBoothPhoto(row);
        const thumbPath = thumbImage?.path?.trim() || undefined;
        const thumbUrl = thumbImage?.url?.trim() || undefined;
        return summaryRowFromFieldComparison({
          taskId: row.taskId, boothCode: row.boothCode, boothName: row.boothName, hallName: row.hallName, venueName: row.venueName ?? null,
          boothKey: comparisonBoothKey(row),
          boothInfoUrl: resolveBoothInfoUrl(row), itemName: row.itemName, unitLabel: row.unitLabel, customerName: row.customerName,
          quantityRequested: row.quantityRequested, referenceUnitPriceMinor: suggestedPurchasePrice(row),
          purchase: state?.purchase ?? null,
          // Live-field snapshot records purchases, not formal reconciliation confirmation; leave unverified until confirmed in ledger.
          confirmed: false,
          boothThumbnail: thumbPath || thumbUrl ? { path: thumbPath, url: thumbUrl } : null,
          receiptProduct: product ? { referenceUnitPriceMinor: product.referenceUnitPriceMinor, actualUnitPriceMinor: product.actualUnitPriceMinor } : null,
          comparisonKind: comparisonKinds.get(row.taskId),
          pendingAllocation: receipt && memberPending ? {
            groupKey: JSON.stringify([receipt.id, productKey ?? null]), candidateCount: Math.max(1, pendingRows),
            productQty: product?.quantity ?? null, productAmountMinor: product?.amountMinor ?? null,
            productUnitMinor: product?.actualUnitPriceMinor ?? null,
          } : null,
        });
      }),
      ...shareUnallocated.map((item): SummaryImageRow => ({
        key: 'unallocated:' + item.id, kind: 'item', hallName: item.hallName, venueName: comparisonItemVenue(item.hallName) || null,
        boothCode: item.boothCode, boothName: item.boothName,
        boothKey: comparisonBoothKey({ venueName: comparisonItemVenue(item.hallName), hallName: item.hallName, boothCode: item.boothCode }),
        itemName: item.itemName, unitLabel: item.unitLabel, customerName: null, plannedQty: null, plannedUnitMinor: null,
        actualQty: item.quantity, actualUnitMinor: item.unitPriceMinor, actualMinor: item.amountMinor,
        result: item.quantity ? 'purchased' : 'unavailable', comparisonKind: 'diff',
      })),
      ...(comparisonScoped || customerKey !== undefined ? [] : comparisonExpenseRows()),
    ];
  }
  function changeComparisonFilters(next: ComparisonFilters) {
    setFocusedComparisonBooth(undefined);
    setComparisonFilters(next);
  }
  useEffect(() => { if (focusedComparisonBooth) setComparisonFilters(DEFAULT_COMPARISON_FILTERS); }, [focusedComparisonBooth]);
  useLayoutEffect(() => {
    if (tab !== 'differences' || !focusedComparisonBooth || !comparisonFocusTarget.current) return;
    const element = comparisonFocusTarget.current;
    element.focus({ preventScroll: true });
    element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    chromeScroll.current = { top: mainViewport.current?.scrollTop ?? 0, distance: 0 };
  }, [tab, focusedComparisonBooth, comparisonFocusId]);
  return {
    progress, comparisonRows, comparisonStrictIds, comparisonUnallocatedAll, comparisonUnallocatedItems,
    comparisonKinds, comparisonOptions, comparisonScoped, comparisonScope, comparisonItemVenue,
    comparisonFocus, comparisonFocusId, changeComparisonFilters, comparisonShareRows,
  };
}

export function useFieldListSummary(
  model: Pick<FieldPageModels,
    'props' | 'session' | 'mapChat' | 'updates' | 'deferralUpdates' | 'sync' | 'purchases' | 'dayRoutes' | 'routeLibrary' |
    'taskSearch' | 'comparison'>,
) {
  const { maps, activity, eventDays } = model.props;
  const {
    todoRouteSort, todoIncompleteFirst, todoPrioritySort, teamId, eventId, mapId, tab, selected, openTaskSwipe,
    setOpenTaskSwipe, preferences, online, sheet, writeError, showCombinedDemand, setShowCombinedDemand, locale,
  } = model.session;
  const t = getFieldTranslator(locale);
  const {
    loadingRoute, mapQuery, mapSearch, reminders, setReminders, notice, setNotice, failedPhotos,
  } = model.mapChat;
  const {
    boothsById, displayedStates, selectedDay, states, boothQueue, taskNotifications, canWrite, rows,
  } = model.updates;
  const { deferrals } = model.deferralUpdates;
  const { inDeferred, deferralRows, purchaseQueue, syncedPurchases, productEdits } = model.sync;
  const { uploadPhoto } = model.purchases;
  const { dayRows, selectableDays } = model.dayRoutes;
  const { routeVisit, availableRoutes } = model.routeLibrary;
  const { shown, mapGroups, commentSearch } = model.taskSearch;
  const { progress } = model.comparison;

  const priorityMode = progress?.priorityMode ?? 'three_tier';
  const appliedLiveRoute = routeVisit?.mode === 'live' ? routeVisit.route : loadingRoute;
  const effectiveTodoSortRoute = useMemo(
    () => resolveEffectiveTodoSortRoute(availableRoutes, appliedLiveRoute, todoRouteSort),
    [availableRoutes, appliedLiveRoute, todoRouteSort],
  );
  const todoSortRouteOptions = useMemo<FieldTodoSortRouteOption[]>(
    () => availableRoutes.map(route => ({ id: route.id, name: route.name, stopCount: route.stops.length })),
    [availableRoutes],
  );
  const visibleBooths = useMemo(
    () => sortFieldTodoBooths(
      groupFieldBoothTodos(shown).map(group => boothsById.get(group.id) ?? group),
      displayedStates,
      {
        inDeferred,
        deferralRows,
        incompleteFirst: todoIncompleteFirst,
        prioritySort: !inDeferred && priorityMode !== 'off' ? todoPrioritySort : 'off',
        route: !inDeferred ? effectiveTodoSortRoute : undefined,
      },
    ),
    [shown, boothsById, displayedStates, inDeferred, deferralRows, todoIncompleteFirst, priorityMode, todoPrioritySort, effectiveTodoSortRoute],
  );
  const swipeList = JSON.stringify([teamId, eventId, mapId, selectedDay, tab, inDeferred, tab === 'map' ? mapQuery : null]);
  const swipeGroups = tab === 'tasks' ? visibleBooths : tab === 'map' && mapSearch ? mapGroups : [];
  const activeTaskSwipe = !selected && openTaskSwipe?.list === swipeList &&
    swipeGroups.some(group => group.id === openTaskSwipe.groupId) ? openTaskSwipe : undefined;
  useEffect(() => {
    if (openTaskSwipe && !activeTaskSwipe) {
      setOpenTaskSwipe(current => current === openTaskSwipe ? undefined : current);
    }
  }, [openTaskSwipe, activeTaskSwipe]);
  const selectedDayFrozen = progress?.frozenDays?.includes(selectedDay);
  const dayProgress = useMemo(() => {
    const total = { knownTotalMinor: 0, remainingCount: 0, pendingPriceCount: 0 };
    const seen = new Set<string>();
    const expenses = new Set<string>();
    function addExpense(id: string, amount: number | null) {
      if (expenses.has(id)) return;
      expenses.add(id);
      if (amount === null) total.pendingPriceCount++;
      else total.knownTotalMinor += amount;
    }
    for (const expense of progress?.boothExpenses ?? []) {
      if (expense.eventDay === selectedDay) addExpense(expense.receiptId, expense.amountMinor);
    }
    for (const item of progress?.unallocatedItems ?? []) {
      if (item.eventDay !== selectedDay) continue;
      if (item.amountMinor === null) total.pendingPriceCount++;
      else total.knownTotalMinor += item.amountMinor;
    }
    for (const row of dayRows) {
      const state = states.get(row.taskId);
      const receipt = state?.boothPurchase;
      if (!progress?.boothExpenses && receipt && receipt.boothExpenseMinor !== undefined) {
        addExpense(receipt.id, receipt.boothExpenseMinor);
      }
      if (receipt?.pendingAllocation && !seen.has(receipt.id)) {
        total.knownTotalMinor += receipt.unallocatedAmountMinor ?? 0;
        total.pendingPriceCount += receipt.unpricedProductCount ?? 0;
        seen.add(receipt.id);
      }
      if (state?.purchase) {
        if (state.purchase.amountMinor === null) total.pendingPriceCount++;
        else total.knownTotalMinor += state.purchase.amountMinor;
      } else if (!receipt?.pendingAllocation) total.remainingCount++;
    }
    return progress ? total : undefined;
  }, [dayRows, states, progress, selectedDay]);
  const displayedProgress = dayProgress;
  const canManageEvent = progress?.canManageEvent || progress?.canFinalize;
  const activeNav = preferences.nav.filter(item => item.visible);
  const boothEntries = [...boothQueue.entries.values()];
  const completionEntries = [...boothQueue.completions.values()];
  const allBoothEntries = [...boothEntries, ...completionEntries];
  const syncLabel = completionEntries.length ? t('syncLabelField') : t('syncLabelPurchase');
  const recoveryRows = [...purchaseQueue.tasks.entries()];
  const pendingCount = recoveryRows.filter(([, item]) => item.pending).length + allBoothEntries.filter(item => !item.rejected).length;
  const failedCount = recoveryRows.filter(([, item]) => item.pending && (!online || item.pending.error)).length + allBoothEntries.filter(item => !item.rejected && (!online || item.error)).length;
  const reviewCount = recoveryRows.filter(([, item]) => item.rejected && !item.pending).length + allBoothEntries.filter(item => item.rejected).length;
  const draftCount = recoveryRows.filter(([, item]) => !item.pending && !item.rejected).length;
  const [outboxClock, setOutboxClock] = useState(0);
  const legacyAttempts = useMemo(
    () => [...purchaseQueue.tasks.values()].flatMap(item =>
      [item.pending, item.rejected].filter((attempt): attempt is NonNullable<typeof attempt> => Boolean(attempt)),
    ),
    [purchaseQueue.tasks],
  );
  const settingsOutboxIndicator = deriveFieldSettingsOutboxIndicator({
    boothPurchases: boothEntries,
    boothCompletions: completionEntries,
    legacyPurchases: legacyAttempts,
    productEdits: productEdits.entries,
    online,
  });
  useEffect(() => {
    const overdueAt = settingsOutboxIndicator.overdueAtMs;
    if (overdueAt === null) return;
    const delay = Math.max(50, overdueAt - Date.now());
    const timer = window.setTimeout(() => setOutboxClock(tick => tick + 1), delay);
    return () => window.clearTimeout(timer);
  }, [settingsOutboxIndicator.overdueAtMs, outboxClock]);
  const mentions = reminders.filter(item => item.tab === 'chat');
  const mention = mentions[0];
  const taskNotification = taskNotifications.queue[0];
  const deferredReminder = reminders.find(item => item.tab === 'deferred');
  function dismissReminder(id: string) { setReminders(queue => queue.filter(item => item.id !== id)); }
  useNoticeTimeout(sheet ? undefined : deferredReminder?.id ?? notice, () => {
    if (deferredReminder) dismissReminder(deferredReminder.id);
    else setNotice(undefined);
  });
  const activeDate = selectedDay ? `${selectedDay}T12:00:00+09:00` : deferrals.snapshot?.startsAt ?? progress?.startsAt;
  const errors = writeError && <p role="alert" className="field-error">{writeError}</p>;
  const capture = failedPhotos.map(({ photo, reason }) => <div className="field-error" key={photo.id} role="alert">
    {reason} <button type="button" className="text-button" disabled={!canWrite} onClick={() => void uploadPhoto(photo)}>{t('photoRetryUpload')}</button>
  </div>);
  const commentSearchError = commentSearch.error && <p className="field-error" role="status">{t('commentSearchUnavailable')} <button type="button"
    className="text-button" onClick={commentSearch.retry}>{t('retryAction')}</button></p>;
  const selectedItems = selected?.size ? rows.filter(row => selected.has(row.taskId)) : [];
  const selectedBoothCount = new Set(selectedItems.map(fieldBoothTodoKey)).size;
  const sameProductSelection = selectedItems.length > 1 && selectedItems.length === selected?.size
    && selectedBoothCount === 1 && selectedItems.every(row =>
      row.itemName === selectedItems[0].itemName && row.unitLabel === selectedItems[0].unitLabel);

  function combinedDemand() {
    if (!sameProductSelection) return null;
    if (!showCombinedDemand) return <button type="button" className="text-button" onClick={() => setShowCombinedDemand(true)}>
      {t('combineSameProductBtn')}
    </button>;
    const total = selectedItems.reduce((sum, row) => sum + row.quantityRequested, 0);
    return <section className="live-field-combined-demand" aria-label={t('combineSameProductAria')} aria-live="polite">
      <h3>{t('combineSameProductHeading', { total })}</h3>
      <p>{selectedItems[0].itemName} × {total}{selectedItems[0].unitLabel}</p>
    </section>;
  }
  const isTaskEffectivelyDone = useMemo(() => (row: CloudDemandTask) => {
    const state = displayedStates.get(row.taskId);
    const synced = syncedPurchases.get(row.taskId);
    const waitingForReceipt = synced && state && BigInt(state.version) < BigInt(synced.version);
    const queuedBooth = boothQueue.entries.get(fieldBoothTodoKey(row));
    return (state?.executionStatus ?? row.executionStatus) === 'done'
      || Boolean(purchaseQueue.tasks.get(row.taskId)?.pending || waitingForReceipt || (queuedBooth && !queuedBooth.rejected));
  }, [displayedStates, syncedPurchases, purchaseQueue.tasks, boothQueue.entries]);
  const daySummaries = useMemo(() => summarizeFieldDays({
    maps, rows, states: displayedStates, isTaskCompleted: isTaskEffectivelyDone, eventDays, selectableDays, selectedDay,
  }), [maps, rows, displayedStates, isTaskEffectivelyDone, eventDays, selectableDays, selectedDay]);
  const activeMapUnitCount = activity ? { mapId: activity.map.id, count: activity.map.units.length } : null;
  const mapProgress = useMemo(() => summarizeFieldMaps({
    maps, rows, states: displayedStates, isTaskCompleted: isTaskEffectivelyDone, activeMapUnitCount,
  }), [maps, rows, displayedStates, isTaskEffectivelyDone, activeMapUnitCount?.mapId, activeMapUnitCount?.count]);
  const routeProgress = useMemo(() => summarizeFieldRoutes({
    routes: availableRoutes, rows, states: displayedStates, isTaskCompleted: isTaskEffectivelyDone,
  }), [availableRoutes, rows, displayedStates, isTaskEffectivelyDone]);
  return {
    priorityMode, activeTaskSwipe, swipeList, failedCount, reviewCount, pendingCount, draftCount, syncLabel, settingsOutboxIndicator,
    activeDate, canManageEvent, selectedDayFrozen, errors, capture, completionEntries, boothEntries,
    recoveryRows, allBoothEntries, selectedBoothCount, combinedDemand, commentSearchError, visibleBooths,
    displayedProgress, deferredReminder, dismissReminder, activeNav, todoSortRouteOptions,
    effectiveTodoSortRoute, appliedLiveRoute, mentions, taskNotification, mention,
    daySummaries, mapProgress, routeProgress,
  };
}
