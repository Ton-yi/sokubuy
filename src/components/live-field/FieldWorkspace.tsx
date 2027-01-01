import { FieldDeferredViewBar } from '../field/FieldDeferredViewBar.tsx';
import { DeferralRoutePanel } from '../field/DeferralRoutePanel.tsx';
import { type CSSProperties } from 'react';
import { ImageOff, MapPin, Plus, RotateCw } from 'lucide-react';
import { comparisonScopeLabels } from '../../lib/comparison-filters.ts';
import { eventFieldHash } from '../../lib/event-maps.ts';
import { moveFieldChromeScroll } from '../../lib/field-chrome.ts';
import { fieldMarkLabel } from '../../lib/field-marks.ts';
import { purchaseStatusFilterSummary } from '../../lib/field-task-search.ts';
import { cycleFieldTodoPrioritySort } from '../../lib/field-todo-sort.ts';
import { fieldTabLabels, getFieldTranslator } from '../../i18n/field.ts';
import { FieldMapHeaderSearch, FieldMapSearchBar, FieldMapSearchResults } from '../FieldMapSearch.tsx';
import FieldTodoRows from '../FieldTodoRows.tsx';
import { MobileReconciliationPanel } from '../FieldSettlementReview.tsx';
import { createRetryableLazy } from '../FieldLazySheetBoundary.tsx';
import FieldPurchaseFilterMenu from '../FieldPurchaseFilterMenu.tsx';
const ReconciliationShareSheet = createRetryableLazy(() => import('../ReconciliationShareSheet.tsx'));
import FieldMapNavMenu from '../FieldMapNavMenu.tsx';
import { FieldNavDialogs } from '../FieldNavDialog.tsx';
import FieldChat from '../FieldChat.tsx';
import FieldMentionToast from '../FieldMentionToast.tsx';
import FieldRouteArrowSettings from '../FieldRouteArrowSettings.tsx';
import FieldEdgePullIndicator, { FieldListEdgePull } from '../FieldEdgePullIndicator.tsx';
import { LiveCollabSyncBadge } from '../field-route/LiveCollabSyncBadge.tsx';
import { FieldRouteDraftPanel } from '../field-route/FieldRouteDraftPanel.tsx';
import type { useFieldRouteLiveCollab } from '../field-route/useFieldRouteLiveCollab.ts';
import { tokyoDeferralTime, fieldEditableTarget, NavigationButton, type FieldPagePorts } from './fieldPageShared.tsx';
import type { useFieldMapChatState, useFieldSessionState, useFieldViewportState } from './fieldPageState.tsx';
import type { createFieldMenus } from './fieldMenus.tsx';
import type { createSheetNavigation, useFieldNavigationEffects } from './fieldNavigation.tsx';
import type { useFieldListSummary, useFieldTaskSearch, useFieldComparison } from './fieldComparison.tsx';
import type { useDeferralRoutes, useRouteLibraryActions, useDayRoutes } from './fieldRouteLibrary.tsx';
import type { useRouteNavigation } from './fieldRouteNavigation.tsx';
import type { createBoothPurchaseActions } from './boothPurchaseActions.tsx';
import type { useFieldMapActions, createFieldChatActions } from './fieldMapActions.tsx';
import type { useFieldPurchaseActions } from './fieldPurchases.tsx';
import type { useFieldDataRefresh } from './fieldDataRefresh.tsx';
import type { useBoothDirectory, useDayRosterState } from './boothDirectory.tsx';

type FieldPageModels = Pick<FieldPagePorts, 'viewport' | 'routeUpdates' | 'props' | 'deferralUpdates' | 'updates' | 'sheets'> & {
  mapChat: ReturnType<typeof useFieldMapChatState>;
  session: ReturnType<typeof useFieldSessionState>;
  menus: ReturnType<typeof createFieldMenus>;
  viewportState: ReturnType<typeof useFieldViewportState>;
  sheetNavigation: ReturnType<typeof createSheetNavigation>;
  list: ReturnType<typeof useFieldListSummary>;
  deferralRoutes: ReturnType<typeof useDeferralRoutes>;
  routeLibrary: ReturnType<typeof useRouteLibraryActions>;
  routeCollab: ReturnType<typeof useFieldRouteLiveCollab>;
  draftBoothCoords: ReadonlyMap<string, { x: number; y: number }>;
  draftMapAspectRatio: number;
  routes: ReturnType<typeof useRouteNavigation>;
  navigationEffects: ReturnType<typeof useFieldNavigationEffects>;
  dayRoutes: ReturnType<typeof useDayRoutes>;
  taskSearch: ReturnType<typeof useFieldTaskSearch>;
  boothActions: ReturnType<typeof createBoothPurchaseActions>;
  mapActions: ReturnType<typeof useFieldMapActions>;
  chatActions: ReturnType<typeof createFieldChatActions>;
  purchases: ReturnType<typeof useFieldPurchaseActions>;
  sync: ReturnType<typeof useFieldDataRefresh>;
  comparison: ReturnType<typeof useFieldComparison>;
  directory: ReturnType<typeof useBoothDirectory>;
  roster: ReturnType<typeof useDayRosterState>;
};

export function renderFieldWorkspace(model: FieldPageModels) {
  const {
    activity, mapError, onRetryMap, backgroundError, onRetryBackground, backgroundLoading, client, userId,
    eventDays, location, maps,
  } = model.props;
  const {
    setNavDialogs, sheet, navDialogs, tab, preferences, setPreferences, selected, teamId, eventId, busy, data, online,
    setWriteError, readError, dayWithoutMap, comparisonFilters, setComparisonShareTarget, mapId, navigation,
    batchBusy, sharedBoothFilter, formatBoothCode, deferred, todoIncompleteFirst,
    setTodoIncompleteFirst, todoPrioritySort, setTodoPrioritySort, setTodoRouteSort, comparisonShareTarget, appearanceTheme, settingsOpen,
    guardSettingsExit, accessLost, locale,
  } = model.session;
  const t = getFieldTranslator(locale);
  const tabLabels = fieldTabLabels(locale);
  const {
    root, routeStyleOpen, viewportBounds, eventMenuOpen, routeStyleNotice, mapSearch, mapQuery,
    setEventMenuOpen, setMapSearch, setMapQuery, loadingRoute, routeSearchTarget, routeFooterTarget,
    editingOriginalVisibility, routeArrowStyle, routeError,
    setFocusedTodoBooth, setActiveBooth, setFocusedComparisonBooth, setChatImageFailure,
    chatRoomControlsTarget, chatRoomMembersTarget, reminderRoom, requestedMessage, setRequestedMessage,
    setReminderRoom, sharedTask, setSharedTask, sharedDraft, setSharedDraft, setRouteFooterTarget,
    setReminderTask, notice, setNotice, routeDraftState, imageFailureId, dismissedImageFailure,
    setDismissedImageFailure, commentImageFailure, chatImageFailure,
  } = model.mapChat;
  const {
    baseMapDetailOpen, effectiveMapSheetLevel, mapControlsHidden, chatKeyboardVisible, mapKeyboardVisible,
    chromeHidden, mapAvailable, mainViewport, chromeScroll, setChromeHidden, todoFocusTarget,
    comparisonFocusTarget, write, camera, listSearchInputRef,
  } = model.viewportState;
  const {
    canWrite, states, pollerRef, selectedDay, displayedStates, chatDay, tasksById, orderedMaps, fieldMarks,
    taskNotifications, rows, activeMap,
  } = model.updates;
  const { chatBooths, searchRemoteChatBooths, markHalls, markNotice } = model.directory;
  const { enqueueReminder } = model.roster;
  const { deferrals } = model.deferralUpdates;
  const { inDeferred, refreshAfterMutation, activeDeferralLists, refresh } = model.sync;
  const { closeMapSearch } = model.navigationEffects;
  const { openSheet, clearSheets, chooseTab, showDeferred, selectNextFieldMap } = model.sheetNavigation;
  const { endSelection, choosePhoto } = model.purchases;
  const { markHallOptions, dayMaps, localRouteLibrary, dayRows, dayName, selectableDays } = model.dayRoutes;
  const { cloudRoutes } = model.routeUpdates;
  const {
    routeDisplayed, routeVisit, routeStop, routeDraft, routeGroups, resolveRouteBooth, updateRouteDraft,
    changeRouteHall, addRouteStop, saveRouteDraft, canManageRouteVisibility, canDeleteRoutes, duplicateRoute,
    deleteEditingRoute, useCloudRoutes,
  } = model.routeLibrary;
  const { routeCollab, draftBoothCoords, draftMapAspectRatio, deferralRoutes } = model;
  const viewedList = deferralRoutes.list;
  const {
    routeProgress, canEditRouteStyle, handleRouteStyleOpenChange, effectiveRouteArrowStyle, capsuleMode,
    displayedRouteRecord, displayedUsePersonalStyle, toggleActiveRoutePersonalStyle, editActiveDisplayedRoute,
    openPersonalRouteSettings, displayedIntrinsicStyle, matchesPersonalDefaultStyle,
    loadDraftPersonalDefaultStyle, patchDraftRouteStyle, stopRoute, startRoute, routeBoothSheet, isRemoteRoutePreview,
  } = model.routes;
  const {
    mapGroups, mapEmptyBooths, todoFocus, todoFocusId, shownReminders, commentSearch, searchTerms,
    purchaseFilterEmpty,
  } = model.taskSearch;
  const {
    progress, comparisonRows, comparisonStrictIds, comparisonUnallocatedAll, comparisonUnallocatedItems,
    comparisonKinds, comparisonOptions, comparisonScoped, comparisonScope, comparisonItemVenue,
    comparisonFocus, comparisonFocusId, changeComparisonFilters, comparisonShareRows,
  } = model.comparison;
  const {
    errors, capture, draftCount, syncLabel, selectedBoothCount, combinedDemand,
    commentSearchError, visibleBooths, priorityMode, selectedDayFrozen, displayedProgress, deferredReminder,
    dismissReminder, activeNav, todoSortRouteOptions, effectiveTodoSortRoute, appliedLiveRoute, mentions,
    taskNotification, mention, mapProgress, routeProgress: routeProgressMap,
  } = model.list;
  const { openMapBooth, openChatBooth, resolveBoothReference, rememberBoothMentions, openTask } = model.chatActions;
  const {
    boothForMapSearchGroup, mapSearchFilterContext, mapSearchHasRoute, locateMapMark, openMarkNotice,
  } = model.mapActions;
  const { card } = model.boothActions;
  const {
    routeEditingTasks, hideNavigation, coveredNavigation, topbar, settingsTrigger, offlineToast, listPanel, pageStatus, pageFeedback,
    queueHasAttention, purchaseSyncButton, eventMenu, queueTitle, selectFromNavigation, mapMenuDisabled,
    routeMenuProps, purchaseFilterProps, changeMapFromMenu, showDayWithoutMap, openFailedComment, openFailedChat,
  } = model.menus;
  const longPressList = activeDeferralLists.find(list => list.id === preferences.deferral.longPressListKey)?.id ?? 'general';
  const { renderSheetAt } = model.sheets;
  const { renderMapViewport } = model.viewport;

  const navKeyboardParked = chatKeyboardVisible || coveredNavigation;
  const navHardHidden = mapKeyboardVisible || routeEditingTasks
    || (sheet?.kind === 'image' && (sheet.image === 'booth' || sheet.image === 'catalog'));
  const edgePullEnabled = !sheet && !accessLost && !routeEditingTasks && !eventMenuOpen && navDialogs.length === 0
    && (tab === 'tasks' || tab === 'differences');
  const edgePullSearch = () => { setChromeHidden(false); listSearchInputRef.current?.focus({ preventScroll: true }); };

  return <FieldNavDialogs.Provider value={{ page: root, setDialogs: setNavDialogs, active: sheet ? undefined : navDialogs.at(-1) }}>
  <div className="field-page live-field-page" ref={root} data-ui-root="" data-ui-scene="expressive" data-panel={tab} data-route-editing={routeEditingTasks || undefined}
    data-map-sheet-level={baseMapDetailOpen ? effectiveMapSheetLevel : undefined} data-map-chrome-hidden={mapControlsHidden || undefined}
    data-route-style-open={routeStyleOpen || undefined}
    data-sheet-navigation={sheet && !baseMapDetailOpen && !hideNavigation || undefined}
    data-chat-keyboard={chatKeyboardVisible || undefined} data-sheet-keyboard={sheet && (viewportBounds?.keyboardVisible || coveredNavigation) || undefined}
    data-map-keyboard={mapKeyboardVisible || undefined} data-nav-keyboard={coveredNavigation || undefined}
    data-compact-viewport={tab === 'chat' && viewportBounds?.compactViewport || undefined}
    style={{ '--live-field-map-middle-height': preferences.map.mapSheetMiddlePercent + '%' } as CSSProperties}>
    <div className="field-frame" data-chrome-hidden={!sheet && !routeEditingTasks && tab !== 'chat' && tab !== 'map' && !eventMenuOpen && chromeHidden}>
      <div className="live-field-workspace" inert={Boolean(sheet && !mapAvailable) || navDialogs.length > 0}>
      {tab === 'chat' && topbar}
      <main className="field-main" ref={mainViewport} data-panel={tab}
        onScroll={event => {
          const main = event.currentTarget;
          if (routeEditingTasks || tab === 'chat' || tab === 'map' || event.target !== main) return;
          const hidden = moveFieldChromeScroll(chromeScroll.current, main.scrollTop, main.scrollHeight - main.clientHeight);
          if (hidden !== undefined && !document.activeElement?.matches(fieldEditableTarget)) setChromeHidden(hidden);
        }} onFocusCapture={event => { if (event.target.matches(fieldEditableTarget)) setChromeHidden(false); }}>
        {listPanel && topbar}
        {listPanel && <FieldEdgePullIndicator edge="top" />}
        {tab !== 'map' && (tab === 'chat' ? pageStatus && <button type="button" className="live-field-status-bar" title={pageStatus}
          onClick={event => openSheet({ kind: 'status' }, event.currentTarget)}><span role="status">{pageStatus}</span> · {t('statusViewDetails')}</button>
          : <>{pageFeedback}{!sheet && errors}{!sheet && capture}</>)}
        {tab !== 'map' && (queueHasAttention || (tab === 'tasks' && draftCount > 0)) && purchaseSyncButton}
        <section className="live-field-map-panel" aria-label={t('panelMapAria')} hidden={tab !== 'map'}>
          {renderMapViewport()}
          <div className="live-field-map-overlay" inert={mapControlsHidden}>
            <FieldMapHeaderSearch mapSearch={mapSearch}>{(mapSearchExpanded, setMapSearchExpanded) =>
            <header className="live-field-map-header" data-search-open={!routeDisplayed && mapSearch && mapSearchExpanded || undefined}>
              {tab === 'map' && eventMenu}
              {routeDisplayed ? <FieldRouteArrowSettings
                routeName={routeDisplayed.name}
                progress={routeProgress}
                practice={Boolean(routeVisit?.mode === 'practice' && routeStop)}
                editable={canEditRouteStyle}
                open={routeStyleOpen}
                onOpenChange={handleRouteStyleOpenChange}
                value={effectiveRouteArrowStyle}
                mode={capsuleMode}
                visibility={displayedRouteRecord?.visibility ?? 'shared'}
                usePersonalStyle={displayedUsePersonalStyle}
                toggleDisabled={cloudRoutes.saving}
                onTogglePersonalStyle={checked => void toggleActiveRoutePersonalStyle(checked)}
                onEditRoute={editActiveDisplayedRoute}
                onOpenPersonalSettings={openPersonalRouteSettings}
                draftIntrinsicStyle={displayedIntrinsicStyle}
                matchesPersonalDefault={matchesPersonalDefaultStyle}
                onLoadPersonalDefault={loadDraftPersonalDefaultStyle}
                saveNotice={routeStyleNotice}
                onPatch={patchDraftRouteStyle} />
                : <FieldMapSearchBar open={mapSearch} query={mapQuery} onOpen={() => { if (baseMapDetailOpen) clearSheets(); setEventMenuOpen(false); setMapSearch(true); }}
                  onQuery={setMapQuery} onClose={closeMapSearch} onExpandedChange={setMapSearchExpanded} />}
              <div className="live-field-map-header-actions" inert={!routeDisplayed && mapSearch && mapSearchExpanded || undefined}
                aria-hidden={!routeDisplayed && mapSearch && mapSearchExpanded || undefined}>
                {!eventMenuOpen && !routeDraft && routeVisit?.mode !== 'practice' && !!markHallOptions.length &&
                  <button type="button" className="field-icon-button" aria-label={t('mapMarkButtonAria')} title={t('mapMarkButtonAria')}
                    onClick={event => openSheet({ kind: 'mark' }, event.currentTarget)}><MapPin size={20} aria-hidden="true" /></button>}
                {settingsTrigger}
              </div>
            </header>}</FieldMapHeaderSearch>
            {!mapSearch && !eventMenuOpen && <div className="live-field-map-context">
              <LiveCollabSyncBadge
                active={isRemoteRoutePreview}
                pulsing={routeCollab.remotePreview?.pulsing}
                senderName={routeCollab.remotePreview?.senderName}
                onDismiss={routeCollab.dismissRemotePreview}
              />
              {(pageStatus || queueHasAttention) && <button type="button" className="live-field-map-context-button" title={pageStatus || queueTitle}
                onClick={event => openSheet({ kind: queueHasAttention ? 'purchase-sync' : 'status' }, event.currentTarget)}>
                <RotateCw size={15} /><span>{queueHasAttention ? syncLabel : pageStatus}</span></button>}
              {!routeVisit && (loadingRoute ? <div className="live-field-route-preview-actions">
                <span role="status">{t('routePreparing')}</span><button type="button" className="text-button" onClick={stopRoute}>{t('cancelAction')}</button>
              </div> : routeDraft ? <div className="live-field-route-preview-actions">
                <span>{t('mapNavStopCount', { count: routeDraft.stops.length })}</span>
                <button type="button" className="secondary" onClick={() => chooseTab('tasks')}>{t('routeEditOrder')}</button>
                <button type="button" className="primary" disabled={!routeDraft.stops.length || activity?.map.id !== routeDraft.mapId}
                  onClick={() => startRoute(routeDraft, 'practice')}>{t('routePracticeBtn')}</button>
              </div> : null)}
              {activity && mapError && <p className="field-error" role="alert">{mapError} <button className="text-button" onClick={onRetryMap}>{t('retryAction')}</button></p>}
              {activity && !mapError && backgroundError && <p className="field-background-note" role="status">{backgroundError} {onRetryBackground && <button type="button" className="text-button" onClick={onRetryBackground}>{t('mapBackgroundRetry')}</button>}</p>}
              {activity && !mapError && !backgroundError && backgroundLoading && <p className="field-background-note" role="status">{t('mapBackgroundLoading')}</p>}
            </div>}
          </div>
          {tab === 'map' && mapSearch && <FieldMapSearchResults groups={mapGroups} emptyBooths={mapEmptyBooths} query={mapQuery}
            renderCard={group => card(group, true)} boothForGroup={boothForMapSearchGroup}
            filterContext={mapSearchFilterContext} hasRoute={mapSearchHasRoute}
            onOpenEmpty={openMapBooth} onClose={closeMapSearch}>
            {selected && <div className="live-field-list-tools"><span>{t('multiSelectSummary', { booths: selectedBoothCount, tasks: selected.size })}</span>
              <button type="button" className="text-button" onClick={endSelection}>{t('multiSelectEnd')}</button></div>}
            {combinedDemand()}
          </FieldMapSearchResults>}
        </section>
        <section hidden={tab !== 'tasks'} className="field-task-section" aria-label={routeDraft ? t('panelEditRouteAria') : inDeferred ? t('panelDeferredAria') : t('panelTasksAria')}>
          {routeDraft ? <FieldRouteDraftPanel
            draft={routeDraft} maps={dayMaps} groups={routeGroups.byMap.get(routeDraft.mapId) ?? []}
            scope={{ client, teamId, eventId, userId }} priorityMode={priorityMode} resolveBooth={resolveRouteBooth}
            searchTarget={routeSearchTarget} footerTarget={routeFooterTarget}
            boothCoords={draftBoothCoords} mapAspectRatio={draftMapAspectRatio} routeCollab={routeCollab}
            originalVisibility={editingOriginalVisibility} canManageVisibility={canManageRouteVisibility}
            canDelete={canDeleteRoutes} saving={cloudRoutes.saving} personalDefaultStyle={routeArrowStyle}
            onUpdateDraft={updateRouteDraft} onChangeHall={changeRouteHall} onAddStop={addRouteStop}
            onOpenBooth={(stop, target) => openSheet(routeBoothSheet(stop), target)} onSave={() => void saveRouteDraft()}
            onCancel={deferralRoutes.cancelDraft}
            onPreview={() => chooseTab('map')} onStyleChange={patchDraftRouteStyle}
            onLoadPersonalDefault={loadDraftPersonalDefaultStyle}
            onDuplicate={!routeDraft.isNew ? () => duplicateRoute(routeDraft) : undefined}
            onDelete={!routeDraft.isNew && canDeleteRoutes ? () => void deleteEditingRoute() : undefined}
            error={routeError || (!useCloudRoutes && localRouteLibrary.storageFailed ? t('routeStorageUnavailable') : undefined)}
          /> : <>
          {inDeferred && viewedList && <>
            <FieldDeferredViewBar list={viewedList} count={visibleBooths.length + shownReminders.length}
              dueCount={deferralRoutes.dueCount} hiddenByFilterCount={model.taskSearch.hiddenDeferredCount}
              mappedCount={deferralRoutes.mappedCount} otherDayCount={deferralRoutes.otherDayCount}
              busy={deferralRoutes.busy || busy || batchBusy}
              onGenerateRoute={deferralRoutes.show}
              onExit={() => showDeferred(true, viewedList.id)}
              onClearFilters={purchaseFilterProps.onResetSharedFilter} />
            {deferralRoutes.open && <DeferralRoutePanel list={viewedList} maps={deferralRoutes.maps} initialMapId={mapId}
              unmappedCount={deferralRoutes.unmappedCount} otherDayCount={deferralRoutes.otherDayCount}
              hiddenByFilterCount={model.taskSearch.hiddenDeferredCount} activeRouteName={routeVisit?.route.name}
              busy={deferralRoutes.busy} error={deferralRoutes.panelError}
              onDismiss={deferralRoutes.dismiss}
              onPreview={selection => deferralRoutes.generateRouteFromDeferralList(viewedList, selection, 'preview')}
              onStartNow={selection => deferralRoutes.generateRouteFromDeferralList(viewedList, selection, 'start')} />}
          </>}
          {preferences.deferral.enabled && deferrals.error && <p className="field-notice" role="status">{deferrals.error}</p>}
          {commentSearchError}
          {selected && <div className="live-field-list-tools"><span>{t('multiSelectSummary', { booths: selectedBoothCount, tasks: selected.size })}</span>
            {!inDeferred && eventDays && eventDays.length > 1 && <button type="button" className="secondary"
              disabled={busy || !canWrite || !selected.size || [...selected].some(id => states.get(id)?.settlementFrozen
                || states.get(id)?.settlementLocationLocked || !dayRows.some(row => row.taskId === id))}
              onClick={event => openSheet({ kind: 'location', ids: [...selected], mode: 'day' }, event.currentTarget)}>{t('multiSelectBatchDay')}</button>}
            <button type="button" className="text-button" onClick={endSelection}>{t('multiSelectEnd')}</button></div>}
          {combinedDemand()}
          <div className="field-list-motion" data-list-content="tasks">
          {todoFocus && !todoFocusId && <div className="live-field-booth-empty-focus" ref={todoFocusTarget} tabIndex={-1}>
            <p role="status">{data ? t('boothFocusEmpty', { code: formatBoothCode(todoFocus.code) }) : t('boothFocusLoading', { code: formatBoothCode(todoFocus.code) })}</p>
            <button type="button" className="text-button" onClick={() => setFocusedTodoBooth(undefined)}>{t('boothFocusClear')}</button>
          </div>}
          <FieldTodoRows groups={visibleBooths} renderCard={card} focusedId={todoFocusId} focusTarget={todoFocusTarget} />
          {shownReminders.length > 0 && <section className="field-task-list live-field-reminders" aria-label={t('otherDayRemindersTitle')}>
            <h3>{t('otherDayRemindersTitle')}</h3>
            {shownReminders.map(row => <article key={row.deferralId ?? row.taskId} data-field-reminder={row.taskId} className="field-difference-card">
              <strong>{formatBoothCode(row.boothCode)} · {row.itemName}</strong>
              <span>{tokyoDeferralTime.format(new Date(row.dueAt))} · {row.audienceLabel}</span>
              {row.signingNote && <p>{row.signingNote}</p>}
              {row.canEdit && row.boothId && <button className="text-button" disabled={!online} onClick={() => {
                void deferrals.resolveBooth({ taskId: row.taskId, eventBoothId: row.boothId!, eventDay: row.eventDay }, 'cancelled', row.revision, undefined, row.deferralKind)
                  .then(() => pollerRef.current?.recordLocalMutation())
                  .catch(cause => setWriteError(cause instanceof Error ? cause.message : t('cancelRevisitError')));
              }}>{t('cancelRevisitBtn')}</button>}
            </article>)}
          </section>}
          {!visibleBooths.length && !shownReminders.length && !todoFocus && <p className="field-empty" role="status">{!data && !readError ? t('emptyLoadingTasks')
            : commentSearch.loading ? t('emptySearchingComments') : inDeferred && !searchTerms.length && purchaseFilterEmpty ? t('emptyNoDeferred') : t('emptyNoMatchingTodos')}</p>}
          </div>
          {canWrite && !selectedDayFrozen && activity && !dayWithoutMap && !inDeferred && !selected && <button type="button" className="live-field-add" aria-label={t('addTempOrderAria')}
            onClick={event => { setActiveBooth(undefined); openSheet({ kind: 'add' }, event.currentTarget); }}><Plus size={24} /></button>}
          </>}
        </section>
        <section hidden={tab !== 'differences'} className="field-differences" aria-label={t('panelDifferencesAria')}>
          <MobileReconciliationPanel
            active={tab === 'differences'}
            client={client}
            userId={userId}
            teamId={teamId}
            eventId={eventId}
            eventDay={selectedDay}
            dayName={dayName}
            revision={progress?.revision}
            canWrite={canWrite}
            frozen={Boolean(selectedDayFrozen || progress?.finalized)}
            loaded={Boolean(data)}
            hasProgress={Boolean(progress)}
            dayRows={dayRows}
            comparisonRows={comparisonRows}
            comparisonStrictIds={comparisonStrictIds}
            comparisonUnallocatedAll={comparisonUnallocatedAll}
            comparisonUnallocatedItems={comparisonUnallocatedItems}
            states={displayedStates}
            comparisonKinds={comparisonKinds}
            comparisonFilters={comparisonFilters}
            comparisonOptions={comparisonOptions}
            comparisonScoped={comparisonScoped}
            comparisonScope={comparisonScope}
            displayedProgress={displayedProgress}
            comparisonVenueForHall={comparisonItemVenue}
            comparisonFocus={comparisonFocus}
            comparisonFocusId={comparisonFocusId}
            comparisonFocusTarget={comparisonFocusTarget}
            onClearComparisonFocus={() => setFocusedComparisonBooth(undefined)}
            commentSearchLoading={commentSearch.loading}
            commentSearchError={commentSearchError}
            onChangeFilters={changeComparisonFilters}
            onOpenShare={target => setComparisonShareTarget(target ?? {})}
            onOpenSettlement={opener => openSheet({ kind: 'settle', scope: 'day', mode: 'settlement' }, opener)}
            onOpenAllocation={opener => openSheet({ kind: 'settle', scope: 'day', mode: 'allocation' }, opener)}
            onOpenItem={(target, opener) => openSheet({ kind: 'settle', scope: 'day', mode: 'single', ...target }, opener)}
            onRevision={refreshAfterMutation}
          />
        </section>
        {listPanel && <FieldListEdgePull scroller={mainViewport} enabled={edgePullEnabled} onSearch={edgePullSearch} onRefresh={() => { pollerRef.current?.resetBackoff(); return refresh(); }} />}
        <section hidden={tab !== 'chat'} className="live-field-chat-panel" aria-label={t('panelChatAria')}>
          <FieldChat client={client} teamId={teamId} eventId={eventId} userId={userId}
            eventDay={chatDay}
            activeHallId={dayWithoutMap ? null : (activeMap?.hall?.id ?? null)}
            autoFollowMapChatRoom={preferences.autoFollowMapChatRoom}
            onAutoFollowMapChatRoomChange={enabled => setPreferences(previous => ({ ...previous, autoFollowMapChatRoom: enabled }))}
            onImageFailureChange={setChatImageFailure} roomControlsTarget={chatRoomControlsTarget} roomMembersTarget={chatRoomMembersTarget}
            requestedRoomId={reminderRoom ?? location.chatRoomId}
            requestedMessage={requestedMessage} onRequestedMessageConsumed={() => setRequestedMessage(undefined)}
            booths={chatBooths.entries} onSearchBooths={searchRemoteChatBooths} preferredBoothMapId={dayWithoutMap ? undefined : mapId} markHalls={markHalls}
            onMarkOpen={locateMapMark}
            onBoothOpen={openChatBooth} resolveBoothReference={resolveBoothReference} onBoothMessages={rememberBoothMentions}
            onRequestedRoomConsumed={reminderRoom ? () => setReminderRoom(undefined) : undefined}
            sharedTask={sharedTask} onSharedTaskConsumed={() => setSharedTask(undefined)}
            sharedDraft={sharedDraft} onSharedDraftConsumed={() => setSharedDraft(undefined)}
            onTaskOpen={(id, referenceKind) => openTask(id, undefined, referenceKind)} taskHref={(id, referenceKind) => {
              const row = tasksById.get(id);
              return row ? eventFieldHash({ teamId, eventId, mapId: row.eventMapId || mapId, taskId: id, taskReferenceKind: referenceKind }) : undefined;
            }} active={tab === 'chat'} onMention={message => enqueueReminder({ id: message.id, body: message.body || t('chatMentionOpenFallback'),
              tab: 'chat', roomId: message.roomId, sender: message.authorName })} />
        </section>
      </main>
      {routeEditingTasks && <div className="live-field-route-footer" ref={setRouteFooterTarget} hidden={coveredNavigation} />}
      {!sheet && model.sync.move ? <div className="live-field-notice">{model.boothActions.moveNotice}</div> : deferredReminder ? <div className="live-field-notice" role="status">
        <button type="button" onClick={() => { setReminderTask(deferredReminder.taskId ? { id: deferredReminder.taskId } : undefined); showDeferred(false, deferredReminder.deferralKind ?? 'general'); dismissReminder(deferredReminder.id); }}>{model.sync.reminderBody(deferredReminder)}</button>
        <button type="button" className="text-button" onClick={() => dismissReminder(deferredReminder.id)}>{t('closeAction')}</button>
      </div> : notice && <div className="live-field-notice" role="status">
        <span>{notice.body}</span>
        {notice.signingTask && <button type="button" onClick={() => { if (write.current || !notice.signingTask) return; openSheet({ kind: 'task', id: notice.signingTask, intent: 'detail', showDeferral: true }); setNotice(undefined); }}>{t('arrangeRevisitBtn')}</button>}
        <button type="button" className="text-button" onClick={() => setNotice(undefined)}>{t('closeAction')}</button>
      </div>}
      </div>
      <nav ref={navigation} className="field-bottom-nav live-field-nav" hidden={navHardHidden}
        inert={baseMapDetailOpen || mapControlsHidden || navKeyboardParked} aria-hidden={navKeyboardParked || undefined}
        data-keyboard-parked={navKeyboardParked || undefined} aria-label={t('navAria')} onFocusCapture={() => setChromeHidden(false)}
        onContextMenu={event => event.preventDefault()} style={{ gridTemplateColumns: 'repeat(' + activeNav.length + ',1fr)' }}>
        {activeNav.map(({ tab: item }) => {
          const trigger = preferences.deferral.enabled && item === preferences.deferral.trigger.tab ? preferences.deferral.trigger.gesture : undefined;
          const selectTab = () => selectFromNavigation(item);
          const toggleDeferred = () => showDeferred(true, item === 'tasks' ? longPressList : 'general');
          const holdTasks = activeDeferralLists.length > 1 && preferences.deferral.enabled && item === 'tasks' ? toggleDeferred : undefined;
          const button = (onSelect = selectTab, suppressNextMap = false) => <NavigationButton key={item} tab={item} current={item === tab} deferred={Boolean(deferred)} filterActive={model.taskSearch.mapFilterActive}
            trigger={sheet ? undefined : trigger} onSelect={onSelect} onDeferred={toggleDeferred} onHoldDeferred={sheet ? undefined : holdTasks}
            onNextMap={!sheet && !suppressNextMap && item === 'map' && !routeDisplayed && (orderedMaps.length > 1 || dayWithoutMap && orderedMaps.length > 0) ? selectNextFieldMap : undefined} />;
          if (sheet || item !== tab) return button();
          if (item === 'map') return <FieldMapNavMenu key={item} maps={maps} selectedMapId={dayWithoutMap ? undefined : mapId} selectedDay={selectedDay}
            eventDays={eventDays} selectableDays={selectableDays} disabled={mapMenuDisabled} mapProgress={mapProgress} routeProgress={routeProgressMap}
            {...routeMenuProps} activeRoute={routeVisit ? { name: routeVisit.route.name, practice: routeVisit.mode === 'practice', onStop: stopRoute, stopDisabled: busy || batchBusy } : undefined}
            onMapChange={changeMapFromMenu} onDayWithoutMap={showDayWithoutMap} onHold={trigger === 'hold' ? toggleDeferred : undefined}
            onOpen={() => { setEventMenuOpen(false); if (mapSearch) closeMapSearch(); setChromeHidden(false); }}>{(openMenu, menuOpen) => button(openMenu, menuOpen)}</FieldMapNavMenu>;
          if (!listPanel) return button();
          const menu = <FieldPurchaseFilterMenu key={item} label={t('filterTabPrefix', { label: tabLabels[item] })}
            {...purchaseFilterProps} host={item === 'differences' ? 'differences' : 'tasks'}
            nativeTap={trigger !== 'double'} onHold={holdTasks ?? (trigger === 'hold' ? toggleDeferred : undefined)}
            sort={item === 'tasks' && !inDeferred ? {
              incompleteFirst: todoIncompleteFirst,
              onToggleIncompleteFirst: () => {
                setFocusedTodoBooth(undefined);
                setTodoIncompleteFirst(value => !value);
              },
              ...(priorityMode !== 'off' ? {
                prioritySort: todoPrioritySort,
                onCyclePrioritySort: () => {
                  setFocusedTodoBooth(undefined);
                  setTodoPrioritySort(current => cycleFieldTodoPrioritySort(current));
                },
                onClearPrioritySort: () => {
                  setFocusedTodoBooth(undefined);
                  setTodoPrioritySort('off');
                },
              } : {}),
              routes: todoSortRouteOptions,
              activeRouteId: effectiveTodoSortRoute?.id ?? null,
              appliedRouteId: appliedLiveRoute?.id ?? null,
              onSelectRoute: routeId => {
                setFocusedTodoBooth(undefined);
                setTodoRouteSort(routeId ? { mode: 'manual', routeId } : { mode: 'off' });
              },
            } : undefined}>{openMenu => button(openMenu)}</FieldPurchaseFilterMenu>;
          return menu;
        })}
      </nav>
      {comparisonShareTarget && <ReconciliationShareSheet open={Boolean(comparisonShareTarget)} variant="mobile" onClose={() => setComparisonShareTarget(null)}
        title={comparisonShareTarget.customerLabel ? t('reconcileShareTitle', { customer: comparisonShareTarget.customerLabel }) : undefined}
        mediaScope={{ client, teamId, eventId, userId }} locale={locale} input={{
          eventName: activity?.eventName ?? t('panelDifferencesAria'), dayLabel: dayName ?? selectedDay ?? null, theme: appearanceTheme, locale,
          scopeChips: comparisonScopeLabels(comparisonShareTarget.customerKey ? { ...comparisonFilters, customer: comparisonShareTarget.customerKey } : comparisonFilters,
            { purchase: purchaseStatusFilterSummary(sharedBoothFilter.statuses), search: searchTerms.join(' ') }),
          rows: comparisonShareRows(comparisonShareTarget.customerKey), fileKey: eventId,
        }} />}
    </div>
    {markNotice ? <FieldMentionToast key={markNotice.id} body={fieldMarkLabel({ ...markNotice, boothNumber: markNotice.boothNumber && formatBoothCode(markNotice.boothNumber) })}
      title={t(markNotice.boothId ? 'toastMarkBoothTitle' : 'toastMarkHallTitle', { actor: markNotice.actorName })}
      persistent dismissLabel={t('toastDismissMark')} more={fieldMarks.queue.length + taskNotifications.queue.length + mentions.length - 1}
      onOpen={() => {
        const proceed = () => openMarkNotice(markNotice);
        if (settingsOpen) guardSettingsExit(proceed, 'navigate');
        else proceed();
      }} onDismiss={() => fieldMarks.dismiss(markNotice)} />
      : taskNotification ? <FieldMentionToast key={taskNotification.id} manualDismiss={taskNotification.kind === 'mention'} persistent={taskNotification.kind === 'mention'} body={taskNotification.body} sender={taskNotification.actorName}
      title={taskNotification.kind === 'assignment' ? t('toastAssignmentTitle') : taskNotification.kind === 'progress' ? t('toastProgressTitle') : undefined}
      more={taskNotifications.queue.length + mentions.length - 1}
      onOpen={() => {
        const proceed = () => {
          if (write.current) return;
          if (!rows.some(row => row.taskId === taskNotification.taskId)) {
            void refresh().then(() => setNotice({ body: t('toastLoadingTaskNotice') }));
            return;
          }
          openTask(taskNotification.taskId, taskNotification.commentId ?? undefined);
          taskNotifications.dismiss(taskNotification);
        };
        if (settingsOpen) guardSettingsExit(proceed, 'navigate');
        else proceed();
      }} onDismiss={() => taskNotifications.dismiss(taskNotification)} />
      : mention && <FieldMentionToast key={mention.id} manualDismiss persistent body={mention.body} sender={mention.sender} more={mentions.length - 1}
        onOpen={() => {
          const proceed = () => {
            if (write.current) return;
            clearSheets(); setReminderRoom(mention.roomId); chooseTab('chat'); dismissReminder(mention.id);
          };
          if (settingsOpen) guardSettingsExit(proceed, 'navigate');
          else proceed();
        }}
        onDismiss={() => dismissReminder(mention.id)} />}
    {!markNotice && !taskNotification && !mention && offlineToast}
    {!sheet && !markNotice && !taskNotification && !mention && !offlineToast && imageFailureId && imageFailureId !== dismissedImageFailure &&
      <FieldMentionToast key={imageFailureId} title={t('toastImageFailedTitle')} body={t('toastImageFailedBody')} more={0} icon={ImageOff}
        persistent dismissLabel={t('toastDismissImageFailed')} onDismiss={() => setDismissedImageFailure(imageFailureId)}
        onOpen={() => {
          setDismissedImageFailure(imageFailureId);
          if (commentImageFailure) openFailedComment();
          else if (chatImageFailure) openFailedChat(chatImageFailure);
          else openSheet({ kind: 'status' });
        }} />}
    <input ref={camera} className="live-field-camera-input" type="file" accept="image/*" capture="environment" tabIndex={-1} aria-hidden="true" onChange={choosePhoto} />
    {renderSheetAt(0)}
  </div></FieldNavDialogs.Provider>;
}
