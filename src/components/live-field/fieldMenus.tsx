import { flushSync } from 'react-dom';
import { AlertCircle, Map as MapIcon, RotateCw, Settings, Sparkles, WifiOff } from 'lucide-react';
import { orderFieldEventMaps } from '../../lib/field-event-menu.ts';
import type { FieldOfflineUiState } from '../../lib/field-offline-notice.ts';
import {
  resolveFieldNavLongPressDeferralKey, type FieldNavItem, type FieldTab,
} from '../../lib/field-preferences.ts';
import { DEFAULT_COMPARISON_FILTERS, isComparisonFiltersClean } from '../../lib/comparison-filters.ts';
import { fieldBoothTodoKey } from '../../lib/field-booth-todos.ts';
import { type FieldSavedRoute } from '../../lib/field-route-library.ts';
import { taskCatalogImages } from '../../lib/field-task-images.ts';
import { fieldFormatTokyoDate, getFieldTranslator } from '../../i18n/field.ts';
import { getFieldV090Wave2Translator } from '../../i18n/field-v090-wave2.ts';
import { getWorkspaceTranslator } from '../../i18n/workspace.ts';
import { countNonDeferralBoothFilters } from '../field/field-booth-filter-engine.ts';
import { fieldNavHoldLabel } from '../field/FieldNavButtonEditor.tsx';
import FieldEventMenu from '../FieldEventMenu.tsx';
import FieldMapNavMenu from '../FieldMapNavMenu.tsx';
import FieldMentionToast from '../FieldMentionToast.tsx';
import { FieldSearchBox } from '../FieldTaskSearch.tsx';
import { FieldEventSchedule } from '../FieldDeferral.tsx';
import { type FieldChatImageFailure } from '../FieldChat.tsx';
import type { FieldPagePorts } from './fieldPageShared.tsx';
import type { useFieldViewportState, useFieldSessionState, useFieldMapChatState } from './fieldPageState.tsx';
import type { createSheetNavigation, useFieldNavigationEffects } from './fieldNavigation.tsx';
import type { useFieldDataRefresh } from './fieldDataRefresh.tsx';
import type { FieldBoothFilterChange } from '../field/FieldSharedBoothFilterSection.tsx';
import type { useFieldListSummary, useFieldTaskSearch } from './fieldComparison.tsx';
import type { useRouteLibraryActions, useDayRoutes } from './fieldRouteLibrary.tsx';
import type { useRouteNavigation } from './fieldRouteNavigation.tsx';
import type { useLiveTeammatePresence } from './fieldTeammatePresence.tsx';
import type { useBoothDirectory } from './boothDirectory.tsx';
import '../field-offline-resilience.css';

type FieldPageModels = Pick<FieldPagePorts, 'updates' | 'props' | 'routeUpdates' | 'deferralUpdates'> & {
  viewportState: ReturnType<typeof useFieldViewportState>;
  sheetNavigation: ReturnType<typeof createSheetNavigation>;
  session: ReturnType<typeof useFieldSessionState>;
  mapChat: ReturnType<typeof useFieldMapChatState>;
  sync: ReturnType<typeof useFieldDataRefresh>;
  taskSearch: ReturnType<typeof useFieldTaskSearch>;
  list: ReturnType<typeof useFieldListSummary>;
  routeLibrary: ReturnType<typeof useRouteLibraryActions>;
  dayRoutes: ReturnType<typeof useDayRoutes>;
  routes: ReturnType<typeof useRouteNavigation>;
  navigationEffects: ReturnType<typeof useFieldNavigationEffects>;
  teammatePresence: ReturnType<typeof useLiveTeammatePresence>;
  directory: ReturnType<typeof useBoothDirectory>;
};

export function createFieldMenus(
  model: Pick<FieldPageModels,
    'props' | 'session' | 'mapChat' | 'viewportState' | 'updates' | 'deferralUpdates' | 'sync' |
    'navigationEffects' | 'sheetNavigation' | 'dayRoutes' | 'routeUpdates' | 'routeLibrary' | 'routes' |
    'list' | 'taskSearch' | 'teammatePresence' | 'directory'>,
) {
  const { maps, activity, onBack, eventDays, eventDayHours } = model.props;
  const {
    setDayWithoutMap, offlineUi, dismissOfflineToast, readError, writeError, tab, sheet, navigationRevision, navigation, settingsOpen,
    guardSettingsExit, mapId, busy, batchBusy, data, dayWithoutMap, query, setQuery, online, hydratedFromCache, locale,
    comparisonFilters, setComparisonFilters,
  } = model.session;
  const t = getFieldTranslator(locale);
  const t90w2 = getFieldV090Wave2Translator(locale);
  const {
    setRequestedMessage, setReminderRoom, commentImageFailure, chatImageFailure, failedPhotos, viewportBounds,
    setMapChromeHidden, setFocusedComparisonBooth, setFocusedTodoBooth, setRouteVisit, setLoadingRoute,
    setRouteDraft, setActiveBooth, loadingRoute, eventMenuOpen, mapSearch, setEventMenuOpen,
    setChatRoomMembersTarget, setChatRoomControlsTarget, setRouteSearchTarget,
    activeBooth, focusedTodoBooth, focusedComparisonBooth, setSharedDraft, setNotice,
  } = model.mapChat;
  const {
    write, batchWriting, chatKeyboardVisible, mapKeyboardVisible, setChromeHidden, baseMapDetailOpen,
    listSearchInputRef,
  } = model.viewportState;
  const { chatDay, selectedDay, activeMap, orderedMaps, pollerRef, rows, tasksById, boothsById, states } = model.updates;
  const { deferrals } = model.deferralUpdates;
  const { purchaseQueue, refresh, activeDeferralLists } = model.sync;
  const { closeMapSearch } = model.navigationEffects;
  const { clearSheets, selectFieldMap, selectNextFieldMap, showDeferred, chooseTab, openSheet } = model.sheetNavigation;
  const { dayName, dayMaps, selectableDays, dayHoursLabel, dayRows } = model.dayRoutes;
  const { cloudRoutes } = model.routeUpdates;
  const { routeDraft, routeDisplayed, availableRoutes, routeVisit, editRoute, duplicateRoute, useCloudRoutes } = model.routeLibrary;
  const { startRoute, stopRoute } = model.routes;
  const { chatBooths } = model.directory;
  const {
    failedCount, reviewCount, pendingCount, draftCount, syncLabel, activeDate,
    activeNav, daySummaries, mapProgress, routeProgress, settingsOutboxIndicator,
  } = model.list;
  const { teammatePresence } = model;

  function openFailedChat(failure: FieldChatImageFailure) {
    if (write.current || batchWriting.current) return;
    clearSheets();
    if (failure.eventDay !== undefined && failure.eventDay !== chatDay) {
      const map = maps.find(candidate => (candidate.event_day ?? null) === failure.eventDay);
      if (map) selectFieldMap(map.id);
      else if (failure.eventDay !== null) setDayWithoutMap(failure.eventDay);
    }
    setRequestedMessage(undefined);
    setReminderRoom(failure.roomId);
    chooseTab('chat');
  }

  function openFailedComment(target?: HTMLButtonElement) {
    if (!commentImageFailure) return;
    openSheet({ kind: 'task', id: commentImageFailure.target.taskId, intent: 'detail', showCommentFailure: true }, target);
  }

  const pageFeedback = <>
    {purchaseQueue.error && <p className="field-error" role="status">{t('syncDraftUnavailableBanner')}</p>}
    {chatImageFailure && <div className="field-error" role="alert">{t('chatImageFailedBanner', { count: chatImageFailure.count })} <button type="button" className="text-button"
      onClick={() => openFailedChat(chatImageFailure)}>{t('chatImageFailedAction')}</button></div>}
    {commentImageFailure && <div className="field-error" role="alert">{t('commentImageFailedBanner')} <button type="button" className="text-button"
      onClick={event => openFailedComment(event.currentTarget)}>{t('commentImageFailedAction')}</button></div>}
    {readError && <div className="field-error" role="alert">{readError} <button type="button" className="text-button" onClick={() => { pollerRef.current?.resetBackoff(); void refresh(); }}>{t('retryAction')}</button></div>}
  </>;
  const queueHasAttention = failedCount > 0 || reviewCount > 0;
  const sendingCount = pendingCount - failedCount;
  const queueTitle = [failedCount && t('syncQueuePending', { count: failedCount }), sendingCount && t('syncQueueSending', { count: sendingCount }),
    reviewCount && t('syncQueueReview', { count: reviewCount }), draftCount && t('syncQueueDraft', { count: draftCount })].filter(Boolean).join(' · ');
  const purchaseSyncButton = <button type="button" className="live-field-sync-button secondary"
    onClick={event => openSheet({ kind: 'purchase-sync' }, event.currentTarget)}>
    <RotateCw size={16} aria-hidden="true" />
    <span><strong>{syncLabel}</strong><small>{failedCount ? t('syncSavedSubtitle') : queueTitle}</small></span>
    {failedCount > 0 && <span>{queueTitle}</span>}
  </button>;
  const hydratedCacheStatus = hydratedFromCache
    ? (online ? t('offlineCacheBadgeSyncing') : t('offlineCacheBadgeOffline'))
    : '';
  const pageStatus = readError || writeError || (commentImageFailure ? t('commentImageFailedStatus') : '') || (chatImageFailure ? t('chatImageFailedStatus') : '') || (purchaseQueue.error ? t('syncDraftUnavailableStatus') : failedPhotos.length ? t('photoWaitingUploadStatus') : '') || hydratedCacheStatus;
  const routeEditingTasks = tab === 'tasks' && Boolean(routeDraft);
  const coveredNavigation = Boolean(viewportBounds?.navigationCovered);
  const imageViewerOpen = sheet?.kind === 'image' && (sheet.image === 'booth' || sheet.image === 'catalog');
  const hideNavigation = chatKeyboardVisible || mapKeyboardVisible || coveredNavigation || routeEditingTasks || imageViewerOpen;
  function selectFromNavigation(item: FieldTab) {
    const commit = () => {
      navigationRevision.current++;
      if (!sheet) { chooseTab(item); return; }
      // Selecting even the current tab returns to its panel. Do not return focus to the old drawer opener.
      flushSync(() => {
        clearSheets();
        if (item !== tab) chooseTab(item);
        else { setChromeHidden(false); setMapChromeHidden(false); }
      });
      navigation.current?.querySelector<HTMLButtonElement>('button[aria-current="page"]')?.focus({ preventScroll: true });
    };
    if (settingsOpen) {
      guardSettingsExit(commit, 'navigate');
      return;
    }
    commit();
  }
  const listPanel = tab === 'tasks' || tab === 'differences';
  function clearListFocus() {
    if (tab === 'differences') setFocusedComparisonBooth(undefined);
    else setFocusedTodoBooth(undefined);
  }
  const eventHeading = <span className="live-field-event-heading" title={activity?.eventName}>
    <strong>{activity?.eventName ?? t('eventLiveTitle')}</strong>
    {activeDate && <span>{dayName && `${dayName} · `}{fieldFormatTokyoDate(new Date(activeDate), locale)}</span>}
  </span>;
  function changeMapFromMenu(id: string) {
    if (id === mapId) setRouteVisit(undefined);
    selectFieldMap(id);
  }
  function showDayWithoutMap(date: string) {
    setLoadingRoute(undefined);
    setRouteVisit(undefined);
    setRouteDraft(undefined);
    setDayWithoutMap(date);
    setActiveBooth(undefined);
    chooseTab('tasks');
  }
  function selectDayFromMenu(date: string | null) {
    const firstMap = orderFieldEventMaps(maps).find(candidate => (candidate.event_day ?? null) === date);
    if (firstMap) {
      changeMapFromMenu(firstMap.id);
    } else if (date !== null) {
      showDayWithoutMap(date);
    }
  }
  const mapMenuDisabled = busy || batchBusy || cloudRoutes.saving || Boolean(routeDraft);
  const { effectiveFilter, assigneeOptions, customerOptions, mapMatchCount } = model.taskSearch;
  const { setSharedBoothFilter, preferences, setSelected, onToggleSection, onToggleAllRoutes, formatBoothCode } = model.session;
  const changeFilter: FieldBoothFilterChange = update => {
    clearListFocus();
    setSelected(null);
    setSharedBoothFilter(update);
  };
  const resetBoothFilter = () => changeFilter(current => ({
    ...current, statuses: {}, assigneeEnabled: false, customerNames: [],
  }));
  function resetTodoEmptyFilters(listEl?: HTMLElement | null) {
    resetBoothFilter();
    clearListFocus();
    setQuery('');
    setNotice({ body: t90w2('filterResetDone') });
    requestAnimationFrame(() => listEl?.focus({ preventScroll: true }));
  }
  function navHoldDescription(item: FieldNavItem): string | undefined {
    if (item.longPress.kind === 'none') return undefined;
    return t90w2('navHoldSummary', { action: fieldNavHoldLabel(item.longPress, activeDeferralLists, locale) });
  }
  function navHoldFor(item: FieldNavItem): (() => void) | undefined {
    if (sheet || item.longPress.kind === 'none') return undefined;
    const action = item.longPress;
    return () => {
      if (action.kind === 'switch-map') {
        if (routeDisplayed) { setNotice({ body: t90w2('navHoldRouteShown') }); return; }
        if (orderedMaps.length <= 1 && !(dayWithoutMap && orderedMaps.length > 0)) {
          setNotice({ body: t90w2('navHoldSingleMap') });
          return;
        }
        selectNextFieldMap();
        return;
      }
      if (action.kind === 'open-deferral') {
        if (!preferences.deferral.enabled) { setNotice({ body: t90w2('navHoldDeferralOff') }); return; }
        const listKey = resolveFieldNavLongPressDeferralKey(action, activeDeferralLists.map(list => list.id)) ?? 'general';
        showDeferred(true, listKey);
        return;
      }
      if (action.kind === 'reset-filters') {
        if (tab === 'differences') {
          const hasDiff = !isComparisonFiltersClean(comparisonFilters) || Boolean(query.trim()) || Object.keys(effectiveFilter.statuses).length > 0;
          if (!hasDiff) { setNotice({ body: t90w2('navHoldNoFilters') }); return; }
          setComparisonFilters(DEFAULT_COMPARISON_FILTERS);
          changeFilter(current => ({ ...current, statuses: {} }));
          setQuery('');
          setNotice({ body: t90w2('filterResetDone') });
          return;
        }
        const hasFilters = countNonDeferralBoothFilters(effectiveFilter) > 0 || Boolean(query.trim());
        if (!hasFilters) { setNotice({ body: t90w2('navHoldNoFilters') }); return; }
        resetBoothFilter();
        setQuery('');
        setNotice({ body: t90w2('filterResetDone') });
        return;
      }
      if (action.kind === 'mention-focused-booth') {
        const focused = tab === 'map'
          ? (activeBooth ?? focusedTodoBooth ?? focusedComparisonBooth)
          : tab === 'tasks'
            ? (focusedTodoBooth ?? activeBooth ?? focusedComparisonBooth)
            : tab === 'differences'
              ? (focusedComparisonBooth ?? activeBooth ?? focusedTodoBooth)
              : (activeBooth ?? focusedTodoBooth ?? focusedComparisonBooth);
        if (!focused?.code) { setNotice({ body: t90w2('navHoldNoBooth') }); return; }
        const token = '@@' + formatBoothCode(focused.code);
        const matchBooth = chatBooths.entries.find(entry => entry.code === focused.code && (!focused.mapId || entry.mapId === focused.mapId));
        setSharedDraft({
          body: token + ' ',
          caret: token.length + 1,
          boothPick: matchBooth ? { booth: matchBooth, start: 0, end: token.length } : undefined,
        });
        chooseTab('chat');
      }
    };
  }
  const filterOptions = {
    assigneeOptions, customerOptions,
    deferralPills: preferences.deferral.enabled && !routeDraft ? model.sync.deferralPills : undefined,
    onSelectDeferral: (deferralListId: string | null) => changeFilter(current => ({ ...current, deferralListId })),
  };
  const purchaseFilterProps = {
    ...filterOptions, sharedFilter: effectiveFilter, onSharedFilterChange: changeFilter,
    onResetSharedFilter: tab === 'differences' ? () => changeFilter(current => ({ ...current, statuses: {} })) : resetBoothFilter,
  };
  const routeMenuProps = {
    ...filterOptions, mapMatchCount, formatBoothCode,
    uiState: preferences.mapNav, onToggleSection, onToggleAllRoutes,
    boothFilter: effectiveFilter, onBoothFilterChange: changeFilter, onResetBoothFilter: resetBoothFilter,
    routes: availableRoutes,
    currentRouteId: routeVisit?.mode === 'live' ? routeVisit.route.id : loadingRoute?.id,
    onRouteSelect: (route: FieldSavedRoute) => startRoute(route, 'live'),
    onRouteEdit: editRoute,
    onRouteDuplicate: duplicateRoute,
    onRouteAdd: dayMaps.length && data && (!useCloudRoutes || cloudRoutes.ready) ? () => editRoute() : undefined,
    routeError: useCloudRoutes ? cloudRoutes.error : undefined,
    onRouteRetry: useCloudRoutes && cloudRoutes.error ? () => void cloudRoutes.refresh() : undefined,
    mapTeammates: teammatePresence.byMapId,
    onPresenceRefresh: () => void teammatePresence.refreshHallPresence(),
  };
  const headingInTrigger = listPanel || tab === 'chat';
  const eventMenu = <FieldEventMenu triggerHeading={headingInTrigger ? eventHeading : undefined} open={eventMenuOpen} onOpenChange={open => {
    if (open) {
      if (baseMapDetailOpen) clearSheets();
      if (mapSearch) closeMapSearch();
      setChromeHidden(false);
    }
    setEventMenuOpen(open);
  }} onBack={onBack} onLog={trigger => openSheet({ kind: 'log' }, trigger)}
    daySummaries={daySummaries} onSelectDay={selectDayFromMenu}
    maps={maps} selectedMapId={dayWithoutMap ? undefined : mapId} selectedDay={selectedDay}
    eventDays={eventDays} selectableDays={selectableDays} eventName={activity?.eventName}
    venueName={dayWithoutMap ? undefined : activity?.venueName ?? activeMap?.hall?.venue?.name}
    hallName={dayWithoutMap ? undefined : activity?.hallName ?? activeMap?.hall?.name}
    dayHoursLabel={dayHoursLabel} disabled={mapMenuDisabled}
    onMapChange={changeMapFromMenu} onDayWithoutMap={showDayWithoutMap}>
    {(!selectedDay || !eventDayHours) && deferrals.snapshot && <FieldEventSchedule startsAt={deferrals.snapshot.startsAt} endsAt={deferrals.snapshot.endsAt}
      scheduleRevision={deferrals.snapshot.scheduleRevision} canManage={deferrals.snapshot.canManage} onSave={async (startsAt, endsAt, expectedRevision) => {
        await deferrals.saveSchedule(startsAt, endsAt, expectedRevision);
        pollerRef.current?.recordLocalMutation();
      }} />}
    {tab !== 'differences' && routeVisit && <button type="button" className="field-event-menu__log" disabled={busy || batchBusy} onClick={() => {
      setEventMenuOpen(false);
      stopRoute();
    }}>{routeVisit.mode === 'practice' ? t('mapNavStopPractice') : t('mapNavStopRoute')}</button>}
    {model.props.onOpenCopilot && online && <button type="button" className="field-event-menu__log" disabled={busy || batchBusy} onClick={() => {
      setEventMenuOpen(false);
      model.props.onOpenCopilot?.(data?.snapshot.canManageEvent ?? data?.snapshot.canFinalize ?? false);
    }}><Sparkles size={15} aria-hidden="true" style={{ marginInlineEnd: 6, verticalAlign: '-2px' }} />{getWorkspaceTranslator(locale)('copilotFieldMenuEntry')}</button>}
    {tab === 'chat' && <div className="field-event-menu__chat-slot" ref={setChatRoomMembersTarget} />}
  </FieldEventMenu>;
  const offlineState: FieldOfflineUiState = offlineUi;
  const settingsOffline = offlineState.settingsIcon === 'offline-alert';
  // Healthy syncs stay silent: only overdue, offline or errored writes earn a dot, and only conflicts a number.
  const indicator = settingsOutboxIndicator;
  const showSubtleDot = indicator.mode === 'subtle';
  const showRejectedBadge = indicator.mode === 'rejected';
  const settingsButtonLabel = indicator.mode !== 'hidden'
    ? (settingsOffline
      ? t('settingsTriggerOfflinePendingLabel', { count: indicator.totalAttentionCount })
      : t('settingsTriggerPendingLabel', { count: indicator.totalAttentionCount }))
    : (settingsOffline ? t('settingsTriggerOfflineLabel') : t('settingsTriggerLabel'));
  const settingsTrigger = <button type="button" className="field-icon-button field-settings-trigger"
    data-offline={settingsOffline || undefined}
    data-outbox-mode={indicator.mode !== 'hidden' ? indicator.mode : undefined}
    data-outbox-count={showRejectedBadge ? indicator.rejectedCount : undefined}
    aria-label={settingsButtonLabel}
    title={settingsButtonLabel}
    onClick={event => openSheet({ kind: 'settings' }, event.currentTarget)}>
    {settingsOffline ? <AlertCircle size={21} aria-hidden="true" /> : <Settings size={21} aria-hidden="true" />}
    {showRejectedBadge && <span className="field-settings-trigger__badge" data-rejected aria-hidden="true">
      {indicator.rejectedCount > 99 ? '99+' : indicator.rejectedCount}
    </span>}
    {showSubtleDot && <span className="field-settings-trigger__dot" aria-hidden="true" />}
  </button>;
  const offlineToast = offlineState.showToast ? <FieldMentionToast
    key={offlineState.toastKey} tone="offline" icon={WifiOff}
    title={t('offlineToastTitle')} body={t('offlineToastBody')}
    more={0} persistent manualDismiss dismissLabel={t('offlineToastDismiss')}
    onOpen={() => { dismissOfflineToast(); openSheet({ kind: 'settings' }); }}
    onDismiss={dismissOfflineToast} /> : null;
  const mapTabHidden = !activeNav.some(item => item.tab === 'map');
  const hiddenMapMenuTrigger = mapTabHidden && maps.length > 0 ? <FieldMapNavMenu
    maps={maps} selectedMapId={dayWithoutMap ? undefined : mapId} selectedDay={selectedDay}
    eventDays={eventDays} disabled={mapMenuDisabled} mapProgress={mapProgress} routeProgress={routeProgress}
    {...routeMenuProps}
    activeRoute={routeVisit ? { name: routeVisit.route.name, practice: routeVisit.mode === 'practice', onStop: stopRoute, stopDisabled: busy || batchBusy } : undefined}
    onMapChange={changeMapFromMenu} onOpen={() => { setEventMenuOpen(false); setChromeHidden(false); }}>
    {openMenu => <button type="button" className="field-icon-button" aria-label={t('mapNavTitle')} title={t('mapNavTitle')} onClick={openMenu}>
      <MapIcon size={20} aria-hidden="true" />
    </button>}
  </FieldMapNavMenu> : null;
  const topbar = <header className={`field-topbar${listPanel ? ' live-field-search-topbar' : ' live-field-chat-topbar'}`}
    onFocusCapture={() => setChromeHidden(false)}>
    {eventMenu}
    {!headingInTrigger && eventHeading}
    {tab === 'chat' && <div className="live-field-chat-room-slot" ref={setChatRoomControlsTarget} />}
    {listPanel && <div className="live-field-task-search-slot" ref={tab === 'tasks' ? setRouteSearchTarget : undefined}>
      {!routeEditingTasks && <FieldSearchBox query={query} onQuery={value => { clearListFocus(); setQuery(value); }} compact
        inputRef={listSearchInputRef} />}
    </div>}
    {hiddenMapMenuTrigger}
    {settingsTrigger}
  </header>;

  function singleSettleCatalogImages(taskId: string | undefined, unallocatedItemId: string | undefined) {
    let sources: readonly (typeof rows)[number][] = [];
    if (taskId) {
      const singleTask = tasksById.get(taskId);
      const singleGroup = singleTask ? boothsById.get(fieldBoothTodoKey(singleTask)) : undefined;
      sources = [...(singleTask ? [singleTask] : []), ...(singleGroup?.rows.filter(row => row.taskId !== singleTask?.taskId) ?? [])];
    } else if (unallocatedItemId) {
      const unallocated = data?.snapshot.unallocatedItems?.find(item => item.id === unallocatedItemId);
      if (unallocated) {
        const byReceipt = dayRows.filter(row => states.get(row.taskId)?.boothPurchase?.id === unallocated.receiptId);
        sources = byReceipt.length ? byReceipt : dayRows.filter(row => row.boothCode === unallocated.boothCode
          && (!unallocated.hallName || row.hallName === unallocated.hallName));
      }
    }
    const bySource = new Map<string, ReturnType<typeof taskCatalogImages>[number]>();
    for (const image of sources.flatMap(row => taskCatalogImages(row))) {
      const source = image.path ? `path:${image.path}` : image.url ? `url:${image.url}` : '';
      if (source && !bySource.has(source)) bySource.set(source, image);
    }
    return [...bySource.values()];
  }
  return {
    pageFeedback, singleSettleCatalogImages, routeEditingTasks, hideNavigation, coveredNavigation, topbar,
    settingsTrigger, offlineToast, listPanel, pageStatus, queueHasAttention, purchaseSyncButton, eventMenu, queueTitle, selectFromNavigation,
    mapMenuDisabled, routeMenuProps, purchaseFilterProps, changeMapFromMenu, showDayWithoutMap, clearListFocus, openFailedComment,
    openFailedChat, resetTodoEmptyFilters, navHoldFor, navHoldDescription,
  };
}
