import { BoothCodeDisplayContext } from './BoothCodeDisplay.ts';
import { highestPriority } from '../domain/priority.ts';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { Users, Camera, Clock3, ClipboardList, ExternalLink, MapPin, MessageCircle, Pencil, Plus,
  Share2, Trash2 } from 'lucide-react';
import { openBoothInfoUrl, resolveBoothInfoUrl } from '../lib/booth-info-url.ts';
import { orderFieldEventMaps } from '../lib/field-event-menu.ts';
import { type CloudDemandTask } from '../lib/cloud-demand.ts';
import { subscribeFieldOperations } from '../lib/field-operations.ts';
import { createFieldSyncWatermarkPoller, type FieldSyncWatermarkPoller } from '../lib/field-sync-watermarks.ts';
import { useFieldDeferrals } from '../lib/field-deferrals.ts';
import { fieldBoothProductGroups, fieldBoothTodoKey, groupFieldBoothTodos } from '../lib/field-booth-todos.ts';
import { fieldChatBoothKey } from '../lib/field-chat-booths.ts';
import { useFieldBoothMarks } from '../lib/field-booth-marks.ts';
import { useFieldMarks } from '../lib/field-marks.ts';
import { isLiveRouteStopSkipped } from '../lib/field-route-live.ts';
import { fieldMapCanvasSize } from '../lib/field-map-camera.ts';
import { useFieldCloudRoutes } from '../lib/field-cloud-routes.ts';
import { buildRouteBoothCoordsMap, useFieldRouteLiveCollab } from './field-route/useFieldRouteLiveCollab.ts';
import { taskProductImages } from '../lib/field-task-images.ts';
import { buildFieldImageGallery } from '../lib/field-image-gallery.ts';
import { operationId } from '../lib/id.ts';
import { cloudConfig } from '../lib/supabase.ts';
import { getFieldTranslator } from '../i18n/field.ts';
import { purgeEventFieldOfflineCaches, saveLastFieldLocation } from '../lib/field-offline-read-cache.ts';
import FieldMapViewport from './FieldMapViewport.tsx';
import { FieldSheet, type FieldActivity } from './live-field/FieldSheet.tsx';
import FieldPurchaseEditor, { FieldTaskAssignment, fieldMoney, type PurchaseEditorRecovery } from './FieldPurchaseEditor.tsx';
import { guardSheetHeaderControls } from './MobileBottomSheet.tsx';
import { TweetAiHeaderTrigger } from './TweetAiAutofillPanel.tsx';
import { FieldSettingsAppearanceTrigger } from './FieldSettingsAppearance.tsx';
import FieldProductImageEditor from './FieldProductImageEditor.tsx';
import FieldBoothPurchaseEditor, { boothRecordingRows } from './FieldBoothPurchaseEditor.tsx';
import { FieldBoothProducts, FieldBoothDetailMedia, FieldBoothNotes, FieldBoothImages } from './FieldBoothDetailSections.tsx';
import FieldDetailSections from './FieldDetailSections.tsx';
import type { FieldDetailHeaderOptions } from './FieldDetailHeader.tsx';
import { useBoothPurchaseQueue } from './useBoothPurchaseQueue.ts';
import { displayBoothCompletions, inspectFieldBoothQuickRemove } from '../lib/field-booth-actions.ts';
import { buildFieldSettingsOutboxModel } from './live-field/fieldOutboxModel.ts';
import { createRetryableLazy } from './FieldLazySheetBoundary.tsx';

const FieldSettingsPanel = createRetryableLazy(() => import('./FieldSettingsPanel.tsx'));
const FieldTemporaryOrder = createRetryableLazy(() => import('./FieldTemporaryOrder.tsx'));
import FieldSettlementReview, { FieldAllocationDrawer, FieldSingleReconciliationDrawer } from './FieldSettlementReview.tsx';
import FieldDeferralDisclosure from './FieldDeferralDisclosure.tsx';
import FieldTaskComments from './FieldTaskComments.tsx';
import { subscribeFieldTaskCommentSaves } from '../lib/field-task-comments.ts';
import FieldTaskActivityLog from './FieldTaskActivityLog.tsx';
import FieldTaskLocationEditor, { FieldDemandGallery } from './FieldTaskLocationEditor.tsx';
import FieldPhotoGallery from './FieldPhotoGallery.tsx';
import FieldImageViewer from './FieldImageViewer.tsx';
import { useFieldTaskNotifications } from './useFieldTaskNotifications.ts';
import FieldTeamTools from './FieldTeamTools.tsx';
import FieldMarkPanel from './FieldMarkPanel.tsx';
import FieldRouteNoteBar from './FieldRouteNoteBar.tsx';
import { useMemberAvatarUrls } from './useMemberAvatars.ts';
import { type LiveFieldPageProps, type MapDetailSection, type BoothSheet, type Sheet, type SheetEntry,
  isDetailSheet, useSheetEditorTargets, MountedFieldSheet, emptyTasks, emptyStates } from './live-field/fieldPageShared.tsx';
import type { FieldPagePorts, FieldSyncTargets } from './live-field/fieldPageShared.tsx';
import { useFieldSessionState, useFieldMapChatState, useFieldViewportState } from './live-field/fieldPageState.tsx';
import { useBoothDirectory, useDayRosterState } from './live-field/boothDirectory.tsx';
import { useFieldDataRefresh, useFieldRosterRefresh } from './live-field/fieldDataRefresh.tsx';
import { useFieldNavigationEffects, createSheetNavigation } from './live-field/fieldNavigation.tsx';
import { useFieldPurchaseActions, createBoothDraftReader, createDeferralPanel } from './live-field/fieldPurchases.tsx';
import { useDayRoutes, useRouteLibraryActions, useDeferralRoutes, useInitialLiveRoute } from './live-field/fieldRouteLibrary.tsx';
import { useRouteNavigation } from './live-field/fieldRouteNavigation.tsx';
import { useFieldTaskSearch, useFieldComparison, useFieldListSummary } from './live-field/fieldComparison.tsx';
import { createFieldChatActions, useFieldMapActions, createChatShareAction } from './live-field/fieldMapActions.tsx';
import { createBoothPurchaseActions } from './live-field/boothPurchaseActions.tsx';
import { createFieldMenus } from './live-field/fieldMenus.tsx';
import { useLiveTeammatePresence } from './live-field/fieldTeammatePresence.tsx';
import { renderFieldWorkspace } from './live-field/FieldWorkspace.tsx';
import './live-field-page.css';

export { stepInlineBoothQuantity } from './live-field/fieldPageShared.tsx';

type FieldPageModels = Pick<FieldPagePorts, 'props' | 'updates' | 'markUpdates' | 'deferralUpdates' | 'focus' | 'detailLocation'> & {
  session: ReturnType<typeof useFieldSessionState>;
  viewportState: ReturnType<typeof useFieldViewportState>;
  mapChat: ReturnType<typeof useFieldMapChatState>;
  roster: ReturnType<typeof useDayRosterState>;
  sync: ReturnType<typeof useFieldDataRefresh>;
  dayRoutes: ReturnType<typeof useDayRoutes>;
  sheetNavigation: ReturnType<typeof createSheetNavigation>;
  navigationEffects: ReturnType<typeof useFieldNavigationEffects>;
  routeLibrary: ReturnType<typeof useRouteLibraryActions>;
  routeCollab: ReturnType<typeof useFieldRouteLiveCollab>;
  draftReader: ReturnType<typeof createBoothDraftReader>;
  directory: ReturnType<typeof useBoothDirectory>;
  sharing: ReturnType<typeof createChatShareAction>;
  purchases: ReturnType<typeof useFieldPurchaseActions>;
  list: ReturnType<typeof useFieldListSummary>;
  boothActions: ReturnType<typeof createBoothPurchaseActions>;
  routes: ReturnType<typeof useRouteNavigation>;
  menus: ReturnType<typeof createFieldMenus>;
  mapActions: ReturnType<typeof useFieldMapActions>;
  chatActions: ReturnType<typeof createFieldChatActions>;
  comparison: ReturnType<typeof useFieldComparison>;
  deferralPanelView: ReturnType<typeof createDeferralPanel>;
  teammatePresence: ReturnType<typeof useLiveTeammatePresence>;
};

function useFieldTaskUpdates(
  model: Pick<FieldPageModels, 'props' | 'session' | 'mapChat' | 'viewportState'>,
  refresh: () => Promise<void>,
) {
  const { client, userId, maps, activity, liveAccessLost } = model.props;
  const {
    data, setData, setSheetStack, setWriteError, setSelected, setAccessLost, teamId, eventId, accessLost,
    preferences, online, readError, sheetStack, mapId, dayWithoutMap,
  } = model.session;
  const {
    setEventMenuOpen, setMapSearch, setMapQuery, setLoadingRoute, setRouteVisit, setRouteDraft,
    setRouteStyleOpen, setRouteStyleNotice,
  } = model.mapChat;
  const { write } = model.viewportState;

  const rows = data?.rows ?? emptyTasks;
  const tasksById = useMemo(() => new Map(rows.map(row => [row.taskId, row])), [rows]);
  const boothsById = useMemo(() => new Map(groupFieldBoothTodos(rows).map(group => [group.id, group])), [rows]);
  const states = useMemo(() => new Map((data?.snapshot.tasks ?? emptyStates).map(state => [state.taskId, state])), [data?.snapshot]);
  const refreshDeferralsRef = useRef<() => void>(() => {});
  const pollerRef = useRef<FieldSyncWatermarkPoller | null>(null);
  const readsStopRef = useRef<() => void>(() => {});
  const syncTargetsRef = useRef<FieldSyncTargets>({
    refresh: () => Promise.resolve(),
    refreshTaskNotifications: () => undefined,
    refreshFieldMarks: () => undefined,
  });
  const projectRef = cloudConfig.status === 'configured' ? cloudConfig.projectRef : 'local';
  const accessScopeRef = useRef({ projectRef, userId, teamId, eventId });
  accessScopeRef.current = { projectRef, userId, teamId, eventId };
  useEffect(() => {
    if (liveAccessLost) liveAccessLost.current = accessLost;
  }, [liveAccessLost, accessLost]);
  const handleAccessLost = useCallback(() => {
    pollerRef.current?.stop();
    readsStopRef.current();
    write.current?.abort();
    if (liveAccessLost) liveAccessLost.current = true;
    void purgeEventFieldOfflineCaches(accessScopeRef.current);
    setData(undefined);
    setSheetStack([]);
    setWriteError('');
    setEventMenuOpen(false);
    setMapSearch(false);
    setMapQuery('');
    setSelected(null);
    setLoadingRoute(undefined);
    setRouteVisit(undefined);
    setRouteDraft(undefined);
    setRouteStyleOpen(false);
    setRouteStyleNotice(undefined);
    setAccessLost(true);
  }, [liveAccessLost]);
  const boothQueue = useBoothPurchaseQueue(client, accessScopeRef.current, Boolean(data) && !accessLost, preferences.purchaseSyncSeconds, () => {
    pollerRef.current?.recordLocalMutation();
    refreshDeferralsRef.current();
    return refresh();
  }, states, data?.snapshot.revision);
  const displayedStates = useMemo(() => displayBoothCompletions(states, boothsById, boothQueue.completions),
    [states, boothsById, boothQueue.completions]);
  const canWrite = Boolean(data?.snapshot.canWrite && !data.snapshot.finalized && online && !readError);
  const taskNotifications = useFieldTaskNotifications(client, teamId, eventId, userId, Boolean(data) && !accessLost, {
    polling: false,
    onAccessLost: handleAccessLost,
    assignmentEnabled: data?.snapshot.assignmentEnabled,
  });
  const taskDetailOpen = sheetStack.some(entry => isDetailSheet(entry.sheet) || entry.sheet.kind === 'booth-tools');
  const mapsById = useMemo(() => new Map(maps.map(map => [map.id, map])), [maps]);
  const orderedMaps = useMemo(() => orderFieldEventMaps(maps), [maps]);
  const activeMap = mapsById.get(mapId);
  const selectedDay = dayWithoutMap ?? activeMap?.event_day ?? activity?.eventDay ?? null;
  const chatDay = activeMap || activity?.eventDay !== undefined ? selectedDay : undefined;
  const fieldMarks = useFieldMarks(client, { teamId, eventId, userId, eventDay: selectedDay }, !accessLost && chatDay !== undefined, {
    polling: false,
    onAccessLost: handleAccessLost,
  });
  return {
    fieldMarks, rows, mapsById, boothsById, displayedStates, handleAccessLost, tasksById, refreshDeferralsRef,
    pollerRef, readsStopRef, syncTargetsRef, chatDay, taskDetailOpen, orderedMaps, states, canWrite,
    selectedDay, activeMap, taskNotifications, boothQueue,
  };
}

function useMapMarkUpdates(
  model: Pick<FieldPageModels, 'props' | 'session' | 'updates'>,
) {
  const { activity, client, userId } = model.props;
  const { tab, dayWithoutMap, accessLost, teamId, eventId, mapId } = model.session;
  const { handleAccessLost } = model.updates;

  const mapMarksEnabled = tab === 'map' && Boolean(activity) && !dayWithoutMap && !accessLost;
  const mapMarks = useFieldBoothMarks(client, { teamId, eventId, userId, mapId }, mapMarksEnabled, {
    polling: false,
    onAccessLost: handleAccessLost,
  });
  return {
    mapMarksEnabled, mapMarks,
  };
}

function useFieldDeferralUpdates(
  model: Pick<FieldPageModels, 'props' | 'session' | 'updates' | 'roster'>,
) {
  const { client, userId } = model.props;
  const { teamId, eventId, accessLost, preferences } = model.session;
  const { handleAccessLost, refreshDeferralsRef } = model.updates;
  const { reminder } = model.roster;

  const deferrals = useFieldDeferrals(client, { teamId, eventId, userId }, {
    enabled: !accessLost,
    remindersEnabled: !accessLost && preferences.deferral.enabled,
    polling: false,
    onReminder: reminder,
    onAccessLost: handleAccessLost,
  });
  refreshDeferralsRef.current = deferrals.refresh;
  return {
    deferrals,
  };
}

function useFieldRealtimeSync(
  model: Pick<FieldPageModels, 'props' | 'session' | 'viewportState' | 'updates' | 'sync'>,
) {
  const { client, userId } = model.props;
  const { accessLost, teamId, eventId } = model.session;
  const { write, batchWriting } = model.viewportState;
  const { pollerRef, syncTargetsRef, handleAccessLost } = model.updates;
  const { reads, refresh } = model.sync;

  useEffect(() => {
    if (accessLost) {
      pollerRef.current?.stop();
      pollerRef.current = null;
      reads.stop();
      return;
    }
    const mountedAt = Date.now();
    let sawInitialSubscribe = false;
    let debounce: ReturnType<typeof setTimeout> | undefined;
    const poller = createFieldSyncWatermarkPoller({
      client,
      teamId,
      eventId,
      expectedUserId: userId,
      seedInitialBaseline: true,
      enabled: true,
      baseIntervalMs: 7_000,
      canPoll: () => !document.hidden && navigator.onLine && !write.current && !batchWriting.current,
      onSync: async diff => {
        const targets = syncTargetsRef.current;
        const tasks: Promise<unknown>[] = [];
        if (diff.fieldDataChanged) {
          tasks.push(Promise.resolve(targets.refresh()));
          tasks.push(Promise.resolve(targets.refreshTaskNotifications()));
        }
        if (diff.marksChanged) {
          tasks.push(Promise.resolve(targets.refreshFieldMarks()));
          if (targets.refreshMapMarks) tasks.push(Promise.resolve(targets.refreshMapMarks()));
          if (targets.refreshHallPresence) tasks.push(Promise.resolve(targets.refreshHallPresence()));
        }
        if (diff.routesChanged && targets.refreshCloudRoutes) {
          tasks.push(Promise.resolve(targets.refreshCloudRoutes()));
        }
        if (diff.deferralsChanged && targets.refreshDeferrals) {
          tasks.push(Promise.resolve(targets.refreshDeferrals()));
        }
        await Promise.allSettled(tasks);
      },
      onAccessLost: handleAccessLost,
    });
    pollerRef.current = poller;
    poller.start();
    // Capture the baseline alongside the initial reads, before the first scheduled poll.
    void poller.pollNow();
    void refresh();
    const refreshSoon = () => {
      poller.invalidate();
      clearTimeout(debounce);
      debounce = setTimeout(() => void refresh(), 120);
    };
    const unsubscribe = subscribeFieldOperations(client, eventId, revision => {
      if (revision === undefined && !sawInitialSubscribe) {
        sawInitialSubscribe = true;
        if (Date.now() - mountedAt < 5_000) return;
      }
      refreshSoon();
    });
    const unsubscribeComments = subscribeFieldTaskCommentSaves({ teamId, eventId, userId }, comment => {
      if (comment.mentionUserIds.length) refreshSoon();
    });
    function wake() {
      if (navigator.onLine && !document.hidden) {
        poller.resetBackoff();
        poller.invalidate();
        void refresh();
      }
    }
    window.addEventListener('online', wake);
    document.addEventListener('visibilitychange', wake);
    return () => {
      poller.stop();
      if (pollerRef.current === poller) pollerRef.current = null;
      reads.stop();
      clearTimeout(debounce);
      unsubscribe();
      unsubscribeComments();
      window.removeEventListener('online', wake);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [accessLost, client, teamId, eventId, userId, reads, refresh, handleAccessLost]);
}

function createMapFocusAction(
  model: Pick<FieldPageModels, 'mapChat'>,
) {
  const { setActiveBooth, setMapFocus, setMapResetRevision } = model.mapChat;

  function focusMapBooth(id: string, code: string, aliases?: readonly string[], restoreZoom = false, readable = false,
    routeFrom?: { code: string; aliases?: readonly string[] }, animateLocate = false) {
    setActiveBooth({ mapId: id, code, aliases });
    setMapFocus(previous => {
      const nextRevision = previous.revision + 1;
      return {
        revision: nextRevision,
        readableRevision: readable ? nextRevision : 0,
        readableMapId: readable ? id : '',
        effectRevision: animateLocate ? nextRevision : 0,
        effectMapId: animateLocate ? id : '',
        // A route transition remembers its previous stop so the map can frame both stops.
        ...(routeFrom
          ? { fromRevision: nextRevision, fromMapId: id, fromCode: routeFrom.code, fromAliases: routeFrom.aliases }
          : { fromRevision: 0, fromMapId: '' }),
      };
    });
    if (restoreZoom) setMapResetRevision(previous => previous + 1);
  }
  return {
    focusMapBooth,
  };
}

function useFieldRouteUpdates(
  model: Pick<FieldPageModels,
    'props' | 'session' | 'mapChat' | 'updates' | 'markUpdates' | 'deferralUpdates' | 'sync' |
    'dayRoutes' | 'teammatePresence'>,
) {
  const { client, userId, mapsLoaded } = model.props;
  const { teamId, eventId, accessLost } = model.session;
  const { routeArrowStyle, applyRemoteRouteArrowStyle } = model.mapChat;
  const { selectedDay, handleAccessLost, syncTargetsRef, taskNotifications, fieldMarks } = model.updates;
  const { mapMarksEnabled, mapMarks } = model.markUpdates;
  const { deferrals } = model.deferralUpdates;
  const { refresh } = model.sync;
  const {
    projectRef, dayMapIds, activeCloudRouteId, handleCloudRouteVanished, handleCloudRouteAccessDenied,
    cloudRoutesEnabled,
  } = model.dayRoutes;
  const { refreshHallPresence } = model.teammatePresence;

  const cloudRoutes = useFieldCloudRoutes(client, {
    teamId,
    eventId,
    userId,
    eventDay: selectedDay,
    projectRef,
    mapIds: mapsLoaded ? dayMapIds : undefined,
    personalDefaultStyle: routeArrowStyle,
    activeRouteId: activeCloudRouteId,
    onRouteVanished: handleCloudRouteVanished,
    onAccessDenied: handleCloudRouteAccessDenied,
    onAccessLost: handleAccessLost,
    onPersonalDefaultStyle: applyRemoteRouteArrowStyle,
    enabled: cloudRoutesEnabled,
    polling: false,
  });
  syncTargetsRef.current = {
    refresh,
    refreshTaskNotifications: taskNotifications.refresh,
    refreshFieldMarks: fieldMarks.refresh,
    refreshMapMarks: mapMarksEnabled ? mapMarks.refresh : undefined,
    refreshHallPresence: !accessLost ? refreshHallPresence : undefined,
    refreshCloudRoutes: cloudRoutesEnabled ? cloudRoutes.refresh : undefined,
    refreshDeferrals: !accessLost ? deferrals.refresh : undefined,
  };
  return {
    cloudRoutes,
  };
}

function createDetailLocationActions(
  model: Pick<FieldPageModels, 'props' | 'session' | 'mapChat' | 'viewportState' | 'navigationEffects' | 'focus' | 'sheetNavigation'>,
) {
  const { onMapChange } = model.props;
  const { setDayWithoutMap, tab, mapId, sheetStack, setSheetStack } = model.session;
  const { setMapChromeHidden, setEventMenuOpen, mapSearch, routeVisitState, setRouteVisit } = model.mapChat;
  const { baseMapDetailOpen, setMapSheetLevel, mapSheetControl, effectiveMapSheetLevel } = model.viewportState;
  const { closeMapSearch } = model.navigationEffects;
  const { focusMapBooth } = model.focus;
  const { openSheet, clearSheets, chooseTab } = model.sheetNavigation;

  function locateTask(row: CloudDemandTask, target: HTMLElement, booth?: BoothSheet) {
    if (row.boothIsMapped === false || !row.eventMapId) {
      openSheet(booth ?? { kind: 'task', id: row.taskId, intent: 'detail' }, target);
      return;
    }
    clearSheets();
    chooseTab('map');
    setDayWithoutMap(undefined);
    focusMapBooth(row.eventMapId, row.boothCode, row.joinedBoothCodes, tab !== 'map', false, undefined, true);
    if (row.eventMapId !== mapId) onMapChange(row.eventMapId);
  }

  function locateDetailBooth(row: CloudDemandTask) {
    if (row.boothIsMapped === false || !row.eventMapId) return;
    const targetMapId = row.eventMapId;
    const alreadyMapDetail = tab === 'map' && baseMapDetailOpen && sheetStack.length === 1;
    // Promote the currently viewed detail sheet to be the sole base sheet (so opening from a stacked
    // parent such as the purchase-sync drawer never leaves that parent covering the map) and strip
    // one-shot section-focus flags so switching to map does not auto-expand back to the high stop.
    setSheetStack(stack => {
      const activeDetail = [...stack].reverse().find(entry => isDetailSheet(entry.sheet));
      if (!activeDetail || !isDetailSheet(activeDetail.sheet)) return [];
      const sanitized: Sheet = activeDetail.sheet.kind === 'task'
        ? { ...activeDetail.sheet, showDeferral: undefined, focusCommentId: undefined, showCommentFailure: undefined }
        : { ...activeDetail.sheet, showDeferral: undefined, focusComments: undefined };
      return [{ ...activeDetail, sheet: sanitized }];
    });
    if (!alreadyMapDetail) {
      setMapSheetLevel('middle');
      if (tab === 'map') {
        setMapChromeHidden(false);
        setEventMenuOpen(false);
        if (mapSearch) closeMapSearch();
        mapSheetControl.current?.('middle');
      } else {
        chooseTab('map');
      }
    } else {
      setMapChromeHidden(false);
      setEventMenuOpen(false);
      if (mapSearch) closeMapSearch();
      if (effectiveMapSheetLevel === 'high') {
        if (mapSheetControl.current) mapSheetControl.current('middle');
        else setMapSheetLevel('middle');
      }
    }
    setDayWithoutMap(undefined);
    focusMapBooth(targetMapId, row.boothCode, row.joinedBoothCodes, false, true, undefined, true);
    if (targetMapId !== mapId) {
      if (routeVisitState?.route.mapId !== targetMapId) setRouteVisit(undefined);
      onMapChange(targetMapId);
    }
  }
  return {
    locateTask, locateDetailBooth,
  };
}

function createFieldSheetRenderer(
  model: Pick<FieldPageModels,
    'props' | 'session' | 'mapChat' | 'viewportState' | 'updates' | 'directory' | 'markUpdates' | 'roster' |
    'deferralUpdates' | 'sync' | 'sheetNavigation' | 'purchases' | 'dayRoutes' | 'routeLibrary' | 'routeCollab' | 'routes' |
    'comparison' | 'list' | 'detailLocation' | 'chatActions' | 'mapActions' | 'sharing' | 'draftReader' |
    'deferralPanelView' | 'boothActions' | 'menus'>,
) {
  const { activity, mapsLoaded, userId, client, eventDays, onMapChange, mapError, onRetryMap } = model.props;
  const {
    sheetStack, preferences, mapId, online, setWriteError, visibleSheet, busy, navigation, batchBusy,
    settingsExitGuardRef, settleBusy, teamId, eventId, setPreferences, markCommands, settingsSubpage,
    setSettingsSubpage, setSelected, photoRevision, setBatchBusy, data, readError, dayWithoutMap,
    preparingMark, setSettleBusy, setDayWithoutMap, locale,
  } = model.session;
  const t = getFieldTranslator(locale);
  const {
    activeBooth, setNotice, root, setActiveBooth, routeArrowStyle, setRouteArrowStyle, imagePreload,
    setLastTaskMark, commentImages,
  } = model.mapChat;
  const {
    baseMapDetailOpen, isFreeMapSheet, mapSheetLevel, effectiveMapSheetLevel, expandMapSheet,
    setMapSheetLevel, mapSheetControl, setMapSubpanelOpen, mapSheetParkedHeight, mapSheetCoverHeight, mounted,
    batchWriting, write,
  } = model.viewportState;
  const {
    tasksById, states, boothsById, rows, boothQueue, canWrite, mapsById, selectedDay, fieldMarks, activeMap,
    pollerRef, orderedMaps,
  } = model.updates;
  // Switching maps temporarily clears activity. Keep the open order and its local file URLs alive.
  const scopeKey = `${userId}:${teamId}:${eventId}`;
  const addOpen = sheetStack.some(entry => entry.sheet.kind === 'add');
  const lastAddActivity = useRef<{ scopeKey: string; activity: FieldActivity } | null>(null);
  useEffect(() => {
    if (!addOpen || lastAddActivity.current?.scopeKey !== scopeKey) lastAddActivity.current = null;
    if (addOpen && activity) lastAddActivity.current = { scopeKey, activity };
  }, [scopeKey, addOpen, activity]);
  const retainedAddActivity = addOpen && lastAddActivity.current?.scopeKey === scopeKey
    ? lastAddActivity.current.activity : null;
  const effectiveAddActivity = activity ?? retainedAddActivity;
  const addMapSwitching = !activity;
  const {
    chatBooths, rowsByBooth, searchRemoteChatBooths, joinedBooths, temporaryBoothMetaIndex,
    temporaryTaskBackedBoothIds, temporaryCustomerStats, getTemporaryBoothProducts,
  } = model.directory;
  const { mapMarks } = model.markUpdates;
  const { assignmentMembers } = model.roster;
  const assignSheetOpen = sheetStack.some(entry => entry.sheet.kind === 'booth-tools' && entry.sheet.view === 'assign');
  const assignmentAvatarTargetIds = useMemo(
    () => assignSheetOpen ? assignmentMembers.map(member => member.id) : [],
    [assignSheetOpen, assignmentMembers],
  );
  const assignmentAvatarUrls = useMemberAvatarUrls(client, userId, assignmentAvatarTargetIds);
  const { deferrals } = model.deferralUpdates;
  const {
    canSavePurchase, purchaseQueue, productEdits, syncedPurchases, refreshAfterMutation,
    saveTemporaryOrderItem, finishTemporaryOrderBatch, handleTemporaryBusyChange,
  } = model.sync;
  const { closeSheet, updateTopSheet, openSheet, finishBoothEdit } = model.sheetNavigation;
  const { beginPhoto, save } = model.purchases;
  const { markBoothOptions, markHallOptions } = model.dayRoutes;
  const { routeOwnsDetail, routeVisit, routeDraft, addRouteStop, routeBoothCode } = model.routeLibrary;
  const { routeCollab } = model;
  const { routeNavigation, advanceRecordedVisit, savePurchaseForRoute } = model.routes;
  const { progress } = model.comparison;
  const assignmentEnabled = progress?.assignmentEnabled !== false;
  const {
    canManageEvent, selectedDayFrozen, priorityMode, syncLabel, errors, capture, failedCount,
    completionEntries, boothEntries, recoveryRows, allBoothEntries, pendingCount,
  } = model.list;
  const { locateTask, locateDetailBooth } = model.detailLocation;
  const { openTask } = model.chatActions;
  const { submitMark, mapBoothIds } = model.mapActions;
  const { share } = model.sharing;
  const { purchaseScope, groupDraftKey } = model.draftReader;
  const { deferralPanel } = model.deferralPanelView;
  const { formatBoothCode } = model.session;
  const { groupAction, setBoothCompletion, stepInlineQuantity, storeBoothPurchase } = model.boothActions;
  const { pageFeedback, singleSettleCatalogImages } = model.menus;
  const buildSettingsOutbox = () => buildFieldSettingsOutboxModel({
    teamId, eventId, eventName: activity?.eventName, eventDay: selectedDay,
    rows, states, boothsById,
    boothPurchases: boothEntries,
    boothCompletions: completionEntries,
    legacyPurchases: recoveryRows.flatMap(([, item]) => [item.pending, item.rejected].filter((x): x is NonNullable<typeof x> => Boolean(x))),
    productEdits: productEdits.entries,
    onRetryAll: () => {
      pollerRef.current?.resetBackoff();
      purchaseQueue.retry();
      boothQueue.retry();
      productEdits.retryAll();
    },
  });

  function renderSheetAt(index: number): ReactNode {
    const entry = sheetStack[index];
    if (!entry) return null;
    return <MountedFieldSheet key={entry.id}>{targets => renderSheet(entry, index, targets)}</MountedFieldSheet>;
  }

  function renderSheet(entry: SheetEntry, index: number, {
    purchaseEditor, statusTarget, setStatusTarget, estimateTarget, setEstimateTarget, routeConfirmTarget, setRouteConfirmTarget,
    tempOrderAiExpanded, setTempOrderAiExpanded, tempOrderAiHasDraft, setTempOrderAiHasDraft,
  }: ReturnType<typeof useSheetEditorTargets>): ReactNode {
    const { sheet } = entry;
    const closeEntry = () => closeSheet(sheet);
    const entryMapDetail = baseMapDetailOpen && index === 0;
    const compactMapDetail = entryMapDetail && !isFreeMapSheet && mapSheetLevel === 'low';
    const routeOwnsEntrySheet = entryMapDetail && routeOwnsDetail(sheet);
    const showRouteSheetActions = routeOwnsEntrySheet && !compactMapDetail
      && (effectiveMapSheetLevel !== 'middle' || preferences.map.routeNavMiddlePlacement === 'sheet');
    const task = sheet && (sheet.kind === 'task' || sheet.kind === 'legacy-purchase' || sheet.kind === 'image') ? tasksById.get(sheet.id) : undefined;
    const imageViewerCategory = sheet?.kind === 'image' && (sheet.image === 'booth' || sheet.image === 'catalog') ? sheet.image : undefined;
    const taskState = task && states.get(task.taskId);
    if (imageViewerCategory && sheet.kind === 'image') {
      const groupId = sheet.groupId ?? (task && fieldBoothTodoKey(task));
      const group = groupId ? boothsById.get(groupId) : undefined;
      return <FieldImageViewer key={groupId ?? task?.taskId} scope={purchaseScope}
        entries={buildFieldImageGallery(group?.rows ?? (task ? [task] : []))} initialCategory={imageViewerCategory}
        onClose={closeEntry} restoreTo={entry.opener} />;
    }
    const focusedMarkBooth = sheet?.kind === 'mark' ? (sheet.boothId
      ? markBoothOptions.find(booth => booth.id === sheet.boothId)
      : activeBooth?.mapId === mapId ? markBoothOptions.find(booth => booth.mapId === mapId &&
        (booth.code === activeBooth.code || booth.aliases?.includes(activeBooth.code))) : undefined) : undefined;
    const locationRows = sheet?.kind === 'location' ? sheet.ids.flatMap(id => rows.find(row => row.taskId === id) ?? []) : [];
    const locationItems = locationRows.flatMap(row => {
      const version = states.get(row.taskId)?.version;
      return version ? [{ taskId: row.taskId, version }] : [];
    });
    const boothSheetEntry = sheet?.kind === 'booth' && sheet.chatBooth
      ? chatBooths.byKey.get(fieldChatBoothKey(sheet.chatBooth)) ?? sheet.chatBooth : undefined;
    const boothSheetStop = sheet?.kind === 'booth' ? sheet.routeTarget : undefined;
    const boothSheetGroupId = sheet?.kind === 'booth' ? boothSheetEntry?.groupId ?? sheet.groupId ?? (boothSheetStop &&
      [...boothsById.values()].find(({ task }) => task.boothIsMapped !== false && task.eventMapId === boothSheetStop.mapId && task.eventBoothId === boothSheetStop.boothId)?.id) : undefined;
    const boothSheetRows = sheet?.kind === 'booth'
      ? boothSheetGroupId ? boothsById.get(boothSheetGroupId)?.rows : boothSheetEntry || boothSheetStop ? undefined : rowsByBooth.get(sheet.code)
      : undefined;
    const boothSheetName = boothSheetRows?.find(row => row.boothName?.trim())?.boothName ?? boothSheetEntry?.boothName;
    const detailSheet = sheet?.kind === 'task' || sheet?.kind === 'booth' ? sheet : undefined;
    const detailRow = sheet?.kind === 'task' ? task : boothSheetRows?.[0];
    const detailGroup = detailRow ? boothsById.get(fieldBoothTodoKey(detailRow)) : undefined;
    const mapDetailIdentity = detailGroup?.id ?? (detailSheet?.kind === 'task' ? detailSheet.id : detailSheet?.code);
    const detailIds = detailGroup?.rows.map(row => row.taskId).sort() ?? [];
    const toolGroup = sheet?.kind === 'booth-tools' ? boothsById.get(sheet.groupId) : undefined;
    const detailAttempt = detailGroup && boothQueue.entries.get(detailGroup.id);
    const previewDetail = Boolean(routeOwnsEntrySheet && routeVisit?.mode === 'practice' || sheet?.kind === 'booth' && sheet.routePick);
    const detailWritable = !!detailGroup && !previewDetail && detailGroup.rows.every(row => canSavePurchase(states.get(row.taskId)));
    const legacyWithDraft = detailGroup?.rows.find(row => purchaseQueue.tasks.has(row.taskId));
    const canEditPurchase = detailWritable && !legacyWithDraft && (!detailAttempt || Boolean(detailAttempt.rejected));
    const canEditProducts = canEditPurchase && productEdits.ready;
    const hiddenDetailSections = preferences.hiddenDetailSections;
    const hidePurchaseSummary = !compactMapDetail && hiddenDetailSections.includes('purchase') && !detailSheet?.showPurchase &&
      (!detailSheet?.intent || detailSheet.intent === 'detail') && !legacyWithDraft && !detailAttempt?.rejected;
    const sectionOrder = preferences.detailOrder.filter(id => {
      if (id === 'goods' && detailGroup?.summary.products.length === 0) return false;
      if (!hiddenDetailSections.includes(id) || id === 'purchase' || detailSheet?.revealSection === id) return true;
      if (id === 'deferral') return detailSheet?.showDeferral;
      if (id === 'comments') return detailSheet?.kind === 'task' ? Boolean(detailSheet.focusCommentId || detailSheet.showCommentFailure) : detailSheet?.focusComments;
      return false;
    });
    const detailProductEdits = detailGroup ? productEdits.forGroup(detailGroup, states) : undefined;
    const detailProductStatus = detailGroup ? productEdits.status(detailGroup) : undefined;
    const detailEditableProductKeys = detailGroup && new Set(
      fieldBoothProductGroups(boothRecordingRows(detailGroup.rows, states)).map(product => product.key));
    const editable = canWrite && Boolean(taskState);
    const purchaseEditable = canSavePurchase(taskState);
    const taskRecovery = taskState && purchaseQueue.tasks.get(taskState.taskId);
    const recoveredDraft = taskRecovery?.pending?.draft ?? taskRecovery?.draft;
    const purchaseSyncing = !!taskState && purchaseQueue.syncingTaskIds.has(taskState.taskId);
    const confirmedPurchase = taskState && syncedPurchases.get(taskState.taskId);
    const waitingForPurchaseRead = Boolean(taskState && confirmedPurchase?.version && BigInt(taskState.version) < BigInt(confirmedPurchase.version));
    const recovery: PurchaseEditorRecovery | undefined = taskState && (canSavePurchase(taskState) || taskRecovery) ? {
      draft: recoveredDraft,
      pending: Boolean(taskRecovery?.pending),
      pendingError: taskRecovery?.pending?.error,
      rejected: taskRecovery?.rejected?.error,
      offline: !online,
      persistDraft(input, previous) { return purchaseQueue.journal.saveDraft(taskState.taskId, previous?.id ?? operationId(), input, previous); },
      onRetry: purchaseQueue.retry,
      onReview: editable && taskRecovery?.rejected ? () => {
        try { purchaseQueue.journal.discardRejected(taskRecovery.rejected!); setWriteError(''); }
        catch (cause) { setWriteError(cause instanceof Error ? cause.message : t('syncUpdateLocalSimpleError')); }
      } : undefined,
    } : undefined;
    let header: FieldDetailHeaderOptions | undefined;
    if (detailSheet && detailGroup) {
      const { task: anchor, rows: members } = detailGroup;
      const canEdit = canWrite && !previewDetail;
      const boothCircleName = members.find(row => row.boothName?.trim())?.boothName?.trim();
      const boothInfoUrl = members.map(row => resolveBoothInfoUrl(row)).find(Boolean) ?? null;
      const actions: FieldDetailHeaderOptions['actions'][number][] = [
        { label: t('detailActionShareChat'), icon: Share2, onSelect: () => share(anchor, 'booth') },
      ];
      if (boothInfoUrl) {
        actions.push({ label: t('detailActionOpenBoothLink'), icon: ExternalLink, onSelect: () => {
          if (!openBoothInfoUrl(boothInfoUrl)) setNotice({ body: t('detailBoothNoInfoLink') });
        } });
      }
      if (compactMapDetail) {
        const reveal = (section: MapDetailSection) => expandMapSheet(() => {
          if (visibleSheet.current !== detailSheet) return;
          flushSync(() => updateTopSheet(detailSheet, { ...detailSheet, revealSection: section }));
          const panel = root.current?.querySelector<HTMLElement>('.field-sheet[data-booth-detail]');
          const target = panel?.querySelector<HTMLElement>(section === 'comments' ? '.field-task-comments' : '.field-deferral-disclosure');
          if (!panel || !target) return;
          const toggle = section === 'deferral' && target.querySelector<HTMLButtonElement>('button[aria-expanded]');
          if (toggle && toggle.getAttribute('aria-expanded') === 'false') {
            toggle.focus({ preventScroll: true });
            toggle.click();
            return;
          }
          const top = panel.querySelector('.field-sheet-grip')?.getBoundingClientRect().bottom ?? panel.getBoundingClientRect().top;
          panel.scrollBy({ top: target.getBoundingClientRect().top - top - 6,
            behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
        });
        actions.unshift({ label: t('detailActionComments'), icon: MessageCircle, onSelect: () => reveal('comments') });
        if (preferences.deferral.enabled && !previewDetail && deferrals.snapshot) {
          actions.splice(1, 0, { label: t('detailActionDeferral'), icon: Clock3, onSelect: () => reveal('deferral') });
        }
      }
      if (hidePurchaseSummary) actions.push({ label: t('detailActionViewPurchase'), icon: ClipboardList, onSelect: () => {
        updateTopSheet(detailSheet, { ...detailSheet, showPurchase: true });
        requestAnimationFrame(() => document.querySelector('.field-detail-sections .booth-purchase')?.scrollIntoView({ block: 'nearest' }));
      } });
      if (anchor.boothIsMapped !== false && anchor.eventMapId) actions.push({ label: t('detailActionLocateMap'), icon: MapPin, onSelect: target => locateTask(anchor, target) });
      if (canEdit) {
        actions.push({ label: t('detailActionEditBoothImages'), icon: Pencil, onSelect: () => openSheet({ kind: 'booth-tools', groupId: detailGroup.id, view: 'edit' }) },
          { label: t('detailActionPhoto'), icon: Camera, onSelect: () => beginPhoto(detailIds[0]) });
        if (assignmentEnabled && canManageEvent) actions.push({ label: t('detailActionAssign'), icon: Users, onSelect: () => openSheet({ kind: 'booth-tools', groupId: detailGroup.id, view: 'assign' }) });
        if (activity && !selectedDayFrozen && anchor.eventMapId === mapId && anchor.boothIsMapped !== false) {
          actions.push({ label: t('detailActionAddTempOrder'), icon: Plus, onSelect: () => {setActiveBooth({ mapId, code: anchor.boothCode }); openSheet({ kind: 'add' });} });
        }
        if (!compactMapDetail) {
          const quickRemove = inspectFieldBoothQuickRemove(members.map(row => states.get(row.taskId)));
          const viaTaskManagement = !quickRemove.allowed && (quickRemove.reason === 'transacted' || quickRemove.reason === 'pending_allocation');
          const deleteCopy = locale === 'zh-CN'
            ? { label: viaTaskManagement ? '删除该摊位（请到任务管理）' : '删除该摊位', confirmLabel: '确认删除' }
            : { label: viaTaskManagement ? t('detailActionDeleteBoothViaTasks') : t('detailActionDeleteBooth'), confirmLabel: t('detailActionConfirmDelete') };
          actions.push({
            ...deleteCopy,
            tone: 'danger',
            icon: Trash2,
            disabled: busy || !quickRemove.allowed,
            title: quickRemove.message ?? undefined,
            onSelect: () => {
              if (!quickRemove.allowed) return;
              void groupAction(detailGroup, { type: 'remove' });
            },
          });
        }
      }
      const canLocateOnMap = anchor.boothIsMapped !== false
        && Boolean(anchor.eventMapId)
        && (!mapsLoaded || anchor.eventMapId === mapId || mapsById.has(anchor.eventMapId) || anchor.eventMapId === activity?.map.id);
      header = { subtitle: [anchor.hallName, [...new Set(members.map(row => row.customerName).filter(Boolean))].join(' ')].filter(Boolean).join(' · '),
        subtitleEnd: compactMapDetail ? <span className="field-detail-estimate" ref={setEstimateTarget} /> : undefined,
        status: <span ref={setStatusTarget} />,
        titleCode: formatBoothCode(anchor.boothCode),
        priority: priorityMode === 'off' ? undefined : highestPriority(members.map(row => row.priority)),
        titleCircleName: boothCircleName,
        titleHref: boothInfoUrl,
        onOpenTitleLink: url => {
          if (!openBoothInfoUrl(url)) setNotice({ body: t('detailBoothNoInfoLink') });
        },
        onLocateBooth: canLocateOnMap ? () => locateDetailBooth(anchor) : undefined,
        actions };
    }

    return <FieldSheet stacked={index > 0}
      navigation={baseMapDetailOpen ? undefined : navigation} detailHeader={header} revealEditor={sheet.kind === 'mark'}
      headerAction={sheet.kind === 'add' && effectiveAddActivity
        ? <span className="inline-flex" ref={guardSheetHeaderControls} data-no-swipe="">
          <TweetAiHeaderTrigger
            scene="expressive"
            expanded={tempOrderAiExpanded}
            hasDraft={tempOrderAiHasDraft}
            disabled={busy || batchBusy || addMapSwitching}
            onClick={() => setTempOrderAiExpanded(prev => !prev)}
          />
        </span>
        : sheet.kind === 'settings'
          ? <span className="inline-flex" ref={guardSheetHeaderControls} data-no-swipe=""><FieldSettingsAppearanceTrigger /></span>
          : undefined}
      title={detailGroup ? [formatBoothCode(detailGroup.task.boothCode), detailGroup.rows.find(row => row.boothName?.trim())?.boothName].filter(Boolean).join(' · ')
      : sheet.kind === 'task' ? t('sheetTitleTaskDetail')
      : sheet.kind === 'booth' ? [formatBoothCode(sheet.code), boothSheetName].filter(Boolean).join(' · ')
        : sheet.kind === 'mark' ? t('sheetTitleMark')
        : sheet.kind === 'booth-tools' ? sheet.view === 'edit' ? t('sheetTitleEditBoothAndImages') : sheet.view === 'product-images' ? t('sheetTitleEditProductImages') : sheet.view === 'assign' ? t('sheetTitleAssignBooth') : t('sheetTitleCancelBoothTasks')
        : sheet.kind === 'legacy-purchase' ? t('sheetTitleLegacyPurchase')
        : sheet.kind === 'settings' ? t('sheetTitleSettings')
        : sheet.kind === 'add' ? t('sheetTitleTempAdd') : sheet.kind === 'image' ? sheet.image === 'actual' ? t('sheetTitleActualPhotos') : t('sheetTitleProductImages')
          : sheet.kind === 'log' ? t('sheetTitleActivityLog') : sheet.kind === 'status' ? t('sheetTitleFieldStatus') : sheet.kind === 'purchase-sync' ? syncLabel
          : sheet.kind === 'location' ? sheet.mode === 'day' ? t('sheetTitleBatchDay') : sheet.mode === 'booth' ? t('sheetTitleEditBooth') : t('sheetTitleEditBoothAndImages')
          : sheet.kind === 'settle' ? (sheet.mode === 'single' ? t('sheetTitleSingleReconcile') : sheet.mode === 'allocation' ? t('sheetTitlePendingAllocation') : sheet.scope === 'event' ? t('sheetTitleEventSettle') : selectedDay ? t('sheetTitleDaySettle') : t('sheetTitlePurchaseSettle'))
          : t('sheetTitlePurchaseSettle')}
      beforeClose={sheet.kind === 'settings' ? () => settingsExitGuardRef.current?.(() => { closeEntry(); }, 'close') ?? true : undefined}
      close={() => (!fieldMarks.busy && !mapMarks.busy ? closeEntry() : false)} restoreTo={entry.opener} label={t('sheetLabelOps')}
      mapSheet={entryMapDetail ? { identity: mapDetailIdentity ?? mapId, level: effectiveMapSheetLevel, onLevel: setMapSheetLevel, control: mapSheetControl, onSubpanelChange: setMapSubpanelOpen,
        productRows: detailGroup?.summary.products.length ?? 0,
        dragMode: preferences.map.sheetDragMode, parkedHeightRef: mapSheetParkedHeight,
        onParkedChange: height => { mapSheetCoverHeight.current = height; } } : undefined} settingsList={sheet.kind === 'settings'}
      dragBody={sheet.kind === 'task' || sheet.kind === 'booth' || sheet.kind === 'settings' || sheet.kind === 'add' || sheet.kind === 'settle' || sheet.kind === 'legacy-purchase' || sheet.kind === 'log' || sheet.kind === 'status' || sheet.kind === 'purchase-sync'}
      dismissDisabled={busy || batchBusy || mapMarks.busy || fieldMarks.busy || settleBusy}>
      {errors}{capture}
      {showRouteSheetActions && <div className="live-field-route-sheet-actions">{routeNavigation}
        {routeVisit?.mode === 'live' && <span className="live-field-route-confirm-slot" ref={setRouteConfirmTarget} />}
      </div>}
      {sheet.kind === 'booth' && sheet.routePick && routeDraft && (!compactMapDetail || !detailGroup) && <button type="button" className="primary"
        disabled={routeDraft.stops.some(stop => stop.boothId === sheet.routePick?.boothId)} onClick={() => {
          if (sheet.routePick) {
            addRouteStop(sheet.routePick);
            if (routeDraft.mapId === sheet.routePick.mapId && !routeDraft.stops.some(item => item.boothId === sheet.routePick?.boothId) && routeDraft.stops.length < 500) {
              routeCollab.publishOrder(routeDraft.mapId, [...routeDraft.stops, sheet.routePick]);
            }
          }
          closeEntry();
        }}>{routeDraft.stops.some(stop => stop.boothId === sheet.routePick?.boothId) ? t('detailInRouteAlready') : t('detailAddToRoute')}</button>}
      {sheet.kind === 'status' && <>
        {!online && <p className="field-notice" role="status">{t('offlineStatusNotice')}</p>}
        {pageFeedback}
      </>}
      {sheet.kind === 'purchase-sync' && <section className="live-field-recovery" aria-label={t('syncRecordAria', { label: syncLabel })}>
        {failedCount > 0 && <p className="field-notice" role="status">{t('syncSavedOnDevice')}</p>}
        {completionEntries.length > 0 && <ul>{completionEntries.map(entry => {
          const group = boothsById.get(entry.groupId);
          return <li key={entry.id}>
            <strong>{formatBoothCode(entry.rows[0].boothCode)} · {entry.completed ? t('syncMarkDone') : t('syncUndoDone')}</strong>
            <small>{entry.rejected ?? entry.error ?? (online ? t('syncWaiting') : t('syncWaitingOnline'))}</small>
            {entry.rejected && <>
              {group && <button type="button" className="secondary" disabled={!canWrite || busy || batchBusy}
                onClick={() => void setBoothCompletion(group, entry.completed, entry.id)}>{t('syncResubmitCurrent')}</button>}
              <button type="button" className="text-button" onClick={() => void boothQueue.discardCompletion(entry.groupId, entry.id)
                .catch(() => setWriteError(t('syncUpdateLocalError')))}>{t('syncUseServerState')}</button>
            </>}
          </li>;
        })}</ul>}
        {boothEntries.length > 0 && <ul>{boothEntries.map(entry => <li key={entry.id}>
          <button className="text-button" onClick={() => openSheet({ kind: 'booth', code: entry.rows[0].boothCode, groupId: entry.groupId })}>{formatBoothCode(entry.rows[0].boothCode)}</button>
          <small>{entry.rejected ?? entry.error ?? (online ? t('syncWaiting') : t('syncWaitingOnline'))}</small></li>)}</ul>}
        {recoveryRows.length > 0 ? <ul>{recoveryRows.map(([taskId, item]) => {
          const row = rows.find(candidate => candidate.taskId === taskId);
          const draft = item.pending?.draft ?? item.draft;
          const label = item.pending ? !online ? t('syncWaitingOnline') : purchaseQueue.syncingTaskIds.has(taskId) ? t('syncInProgress')
            : item.pending.error ? t('syncRetryNeeded') : t('syncWaitingSend') : item.rejected ? t('syncReviewNeeded') : t('syncDraft');
          return <li key={taskId}>
            {row ? <button type="button" className="text-button" onClick={() => openSheet({ kind: 'legacy-purchase', id: taskId })}>{formatBoothCode(row.boothCode)} · {row.itemName}</button>
              : <strong>{t('syncPurchaseRecordFallback')}</strong>}
            <small>{label}</small>
            {draft && <p>{row?.eventDay && `${row.eventDay} · `}{t('syncDraftSummary', { quantity: draft.quantity || '—', price: draft.price.trim() ? `¥${draft.price.trim()}` : t('syncPricePending') })}</p>}
            {(item.pending?.error || item.rejected?.error) && <p>{item.pending?.error ?? item.rejected?.error}</p>}
            {draft?.note && <p>{draft.note}</p>}
          </li>;
        })}</ul> : !allBoothEntries.length && <p className="field-shared-empty" role="status">{t('syncEmpty')}</p>}
        {pendingCount > 0 && <button type="button" className="secondary" disabled={!online} onClick={() => { pollerRef.current?.resetBackoff(); purchaseQueue.retry(); boothQueue.retry(); productEdits.retryAll(); }}>{t('syncNow')}</button>}
        <button type="button" className="secondary" onClick={() => void buildSettingsOutbox().onExportBackup()}>{t('syncExportBackupBtn')}</button>
      </section>}
      {sheet.kind === 'settings' && <FieldSettingsPanel eventDeferral={model.sync.eventDeferral}
        key={JSON.stringify([userId, teamId, eventId])}
        markDraftScopeKey={JSON.stringify([userId, teamId, eventId])}
        preferences={preferences} onChange={setPreferences}
        routeArrowStyle={routeArrowStyle} onRouteArrowStyleChange={setRouteArrowStyle}
        client={client} userId={userId}
        online={online}
        outbox={buildSettingsOutbox()}
        markCommands={markCommands} imagePreload={imagePreload}
        subpage={settingsSubpage} onSubpageChange={setSettingsSubpage}
        navigation={navigation}
        markExitGuardRef={settingsExitGuardRef} />}
      {sheet.kind === 'mark' && <div className="live-field-mark-sheet" data-field-park-nav="">
        <FieldMarkPanel halls={markHallOptions} booths={markBoothOptions} commands={markCommands.commands}
          initialHallId={focusedMarkBooth?.hallId ?? activeMap?.hall?.id}
          initialBoothId={focusedMarkBooth?.id} busy={fieldMarks.busy || mapMarks.busy}
          error={fieldMarks.error || mapMarks.error} onMark={submitMark} />
        {focusedMarkBooth && mapMarks.marks.some(mark => mark.userId === userId && mapBoothIds(focusedMarkBooth.code).includes(mark.boothId)) &&
          <button type="button" className="text-button" disabled={!online || mapMarks.busy || fieldMarks.busy} onClick={async () => {
            const ownMark = mapMarks.marks.find(mark => mark.userId === userId && mapBoothIds(focusedMarkBooth.code).includes(mark.boothId));
            if (!ownMark || !await mapMarks.setMarked(ownMark.boothId, false) || !mounted.current) return;
            pollerRef.current?.recordLocalMutation();
            setLastTaskMark(previous => previous?.eventId === eventId && previous.mapId === mapId &&
              previous.code === focusedMarkBooth.code ? undefined : previous);
            closeEntry();
          }}>{t('mapUnmarkMyBooth', { code: formatBoothCode(focusedMarkBooth.code) })}</button>}
        <FieldTeamTools key={selectedDay ?? 'undated'} client={client} teamId={teamId} eventId={eventId} userId={userId} eventDay={selectedDay} />
      </div>}
      {sheet.kind === 'log' && <FieldTaskActivityLog assignmentEnabled={assignmentEnabled} client={client} userId={userId} teamId={teamId} eventId={eventId}
        onTask={id => openTask(id)} />}
      {sheet.kind === 'location' && (locationItems.length === sheet.ids.length && locationRows[0]
        ? <FieldTaskLocationEditor client={client} userId={userId} teamId={teamId} eventId={eventId} items={locationItems}
          sourceDay={locationRows[0].eventDay ?? null} dates={eventDays ?? []} lockedDates={progress?.frozenDays}
          lockLocation={locationItems.some(item => states.get(item.taskId)?.settlementFrozen || states.get(item.taskId)?.settlementLocationLocked)}
          boothCode={sheet.mode === 'day' ? undefined : locationRows[0].boothCode}
          images={sheet.mode === 'task' ? taskProductImages(locationRows[0]) : undefined} allowRemove={sheet.mode === 'booth'}
          removeBlockedReason={(() => {
            if (sheet.mode !== 'booth') return undefined;
            const locationRemoveGuard = inspectFieldBoothQuickRemove(locationItems.map(item => states.get(item.taskId)));
            return !locationRemoveGuard.allowed && locationRemoveGuard.reason !== 'settlement_locked' ? locationRemoveGuard.message : undefined;
          })()}
          onCancel={closeEntry} onSaved={type => {
            setSelected(null);
            setNotice({ body: type === 'remove' ? t('noticeBoothRemoved') : t('noticeTaskAdjustmentSaved') });
            finishBoothEdit(sheet, type === 'remove');
            void refreshAfterMutation();
          }} /> : <p className="field-notice" role="status">{t('detailLocationUnavailable')}</p>)}
      {detailSheet && detailGroup && <FieldBoothDetailMedia key={detailGroup.id} scope={purchaseScope} rows={detailGroup.rows} showGallery={!hiddenDetailSections.includes('images')}
        revision={photoRevision + ':' + [...new Set(detailGroup.rows.map(row => states.get(row.taskId)?.boothPurchase?.id ?? ''))].join(',')}>
        {entryMapDetail && !hiddenDetailSections.includes('notes') && effectiveMapSheetLevel === 'middle' && (
          <FieldRouteNoteBar scope={purchaseScope} rows={detailGroup.rows} boothKey={detailGroup.id} />
        )}
        <FieldDetailSections order={sectionOrder} sections={{
          goods: <FieldBoothProducts priorityMode={priorityMode} compact={compactMapDetail} scope={purchaseScope} rows={detailGroup.rows} states={states} edits={detailProductEdits}
            syncStatus={hidePurchaseSummary ? detailProductStatus : undefined}
            retrySync={() => productEdits.retry(detailGroup)} editableKeys={detailEditableProductKeys}
            onEdit={canEditProducts && !busy && !batchBusy
              ? (key, field, trigger) => purchaseEditor.current?.openProducts(key, field, trigger) : undefined}
            onStepQuantity={canEditProducts && !detailAttempt && !busy && !batchBusy
              ? (key, delta) => stepInlineQuantity(detailGroup, key, delta) : undefined} />,
          purchase: <>
            {legacyWithDraft && <button type="button" className="secondary" onClick={() => openSheet({ kind: 'legacy-purchase', id: legacyWithDraft.taskId })}>{t('detailCheckLegacyDraft')}</button>}
            {detailAttempt && <p className="field-notice" role="status">{detailAttempt.rejected ? t('detailAttemptRejectedPrefix', { reason: detailAttempt.rejected }) : t('detailAttemptSavedLocal')}</p>}
            {!hidePurchaseSummary && detailGroup.rows.some(row => states.get(row.taskId)?.boothPurchase?.pendingAllocation) && <p className="field-notice">{t('detailPendingAllocationNotice')}</p>}
            <FieldBoothPurchaseEditor ref={purchaseEditor} scope={purchaseScope} estimateTarget={compactMapDetail ? estimateTarget : null} hideSummary={hidePurchaseSummary} key={[detailGroup.id, detailSheet.intent, detailAttempt?.rejected && detailAttempt.id].join(':')}
              confirmTarget={showRouteSheetActions && routeVisit?.mode === 'live' ? routeConfirmTarget : null}
              getProductEdits={() => productEdits.forGroup(detailGroup, states)} hasPendingEdit={productEdits.hasPendingEdit}
              productEditStatus={detailProductStatus} retryProductEdits={() => productEdits.retry(detailGroup)}
              onProductEdit={(key, field, value, revision, versions) => productEdits.save(detailGroup, versions, key, field, value, revision)}
              flushProductEdits={() => productEdits.flush(detailGroup)}
              group={detailGroup} states={states} storageKey={groupDraftKey(detailGroup)} statusTarget={statusTarget}
              canEdit={canEditPurchase} productEditsReady={productEdits.ready}
              busy={busy || batchBusy} intent={detailSheet.intent} restoredDraft={detailAttempt?.draft} restoredOperationId={detailAttempt?.id}
              onSave={async (draft, id, versions, closeEditor) => {
                if (batchWriting.current || write.current) return false;
                batchWriting.current = true;
                setBatchBusy(true);
                try {
                  await storeBoothPurchase(detailGroup, draft, id, versions);
                } finally {
                  batchWriting.current = false;
                  if (mounted.current) setBatchBusy(false);
                }
                if (mounted.current) {
                  if (visibleSheet.current === sheet) {
                    closeEditor();
                    if (routeOwnsEntrySheet && routeVisit?.mode === 'live') advanceRecordedVisit(routeVisit);
                    else closeEntry();
                  }
                  setNotice({ body: t('noticeBoothPurchaseRecorded'), signingTask: draft.outcome !== 'unavailable' && preferences.deferral.enabled ? detailIds[0] : undefined });
                }
                return true;
              }} />
          </>,
          notes: <FieldBoothNotes scope={purchaseScope} rows={detailGroup.rows} />,
          images: <FieldBoothImages scope={purchaseScope} rows={detailGroup.rows} />,
          comments: <FieldTaskComments assignmentEnabled={assignmentEnabled} client={client} userId={userId} teamId={teamId} eventId={eventId}
            taskId={detailIds[0]} taskIds={detailIds} imageJobs={commentImages} canWrite={!previewDetail && online && Boolean(data?.snapshot.canWrite) && !readError}
            booths={chatBooths.entries} onSearchBooths={searchRemoteChatBooths} eventDay={selectedDay} preferredBoothMapId={dayWithoutMap ? undefined : mapId}
            focusImageFailure={detailSheet.kind === 'task' && detailSheet.showCommentFailure}
            focusCommentId={detailSheet.kind === 'task' ? detailSheet.focusCommentId : undefined}
            focusTaskId={detailSheet.kind === 'task' ? detailSheet.id : undefined}
            autoFocusComposer={detailSheet.kind === 'booth' && detailSheet.focusComments} />,
          deferral: preferences.deferral.enabled && !previewDetail && deferrals.snapshot && <FieldDeferralDisclosure reveal={detailSheet.showDeferral}>
            {deferralPanel(detailGroup.task, true)}</FieldDeferralDisclosure>,
        }} />
      </FieldBoothDetailMedia>}
      {sheet.kind === 'task' && !detailGroup && <p className="field-shared-empty">{t('detailTaskUnavailable')}</p>}
      {sheet.kind === 'booth' && !detailGroup && <div className="field-task-list">
        <p className="field-shared-empty">{sheet.routeTarget && !routeBoothCode(sheet.routeTarget) ? t('detailRouteBoothMissing')
          : data ? t('detailBoothNoDemand') : t('detailBoothLoadingDemand')}</p>
        {!previewDetail && canWrite && !selectedDayFrozen && activity && (!sheet.routeTarget || routeBoothCode(sheet.routeTarget)) &&
          (!boothSheetEntry || boothSheetEntry.mapId === mapId) && <button className="secondary" onClick={() => {
          setActiveBooth({ mapId, code: sheet.code }); openSheet({ kind: 'add' });
        }}>{t('addTempOrderForBooth')}</button>}
      </div>}
      {sheet.kind === 'legacy-purchase' && task && taskState && (waitingForPurchaseRead
        ? <p role="status">{t('detailWaitingSyncedPurchase')}</p>
        : <FieldPurchaseEditor key={task.taskId} task={task} state={taskState} intent="detail" canEdit={purchaseEditable}
          busy={busy || purchaseSyncing} recovery={recovery} preparingMark={preparingMark}
          onSave={(command, draft) => void savePurchaseForRoute(command, draft)} />)}
      {sheet.kind === 'booth-tools' && toolGroup && <div className="live-field-form">
        {sheet.view === 'edit' && <>
          <button type="button" className="secondary" onClick={() => openSheet({ kind: 'location', mode: 'booth', ids: toolGroup.rows.map(row => row.taskId) })}>{t('detailEditWholeBooth')}</button>
          {fieldBoothProductGroups(toolGroup.rows).map((product, _, products) => <button type="button" className="secondary" key={product.key}
            onClick={() => openSheet({ ...sheet, view: 'product-images', productKey: product.key })}>{product.name}{products.some(other => other.key !== product.key && other.name === product.name)
              ? '（' + fieldMoney(product.unitPriceMinor) + '/' + product.unitLabel + '）' : ''} · {t('sheetTitleProductImages')}</button>)}
        </>}
        {sheet.view === 'product-images' && fieldBoothProductGroups(toolGroup.rows).filter(product => product.key === sheet.productKey).map(product =>
          <FieldProductImageEditor key={product.key} scope={purchaseScope} product={product}
            boothVersions={Object.fromEntries(toolGroup.rows.map(row => [row.taskId, states.get(row.taskId)?.version ?? '']))}
            disabled={!canWrite} onCancel={closeEntry}
            onSaved={() => { void refreshAfterMutation(); finishBoothEdit(sheet); setNotice({ body: t('noticeProductImagesSaved') }); }} />)}
        {assignmentEnabled && sheet.view === 'assign' && states.has(toolGroup.task.taskId) && <FieldTaskAssignment
          key={toolGroup.id} state={{ ...states.get(toolGroup.task.taskId)!, assigneeIds: [...new Set(toolGroup.rows.flatMap(row => states.get(row.taskId)?.assigneeIds ?? []))] }}
          members={assignmentMembers} currentUserId={userId} avatarUrls={assignmentAvatarUrls} busy={busy}
          onSave={command => void groupAction(toolGroup, { type: 'assign', assigneeIds: command.assigneeIds })} />}
        {sheet.view === 'cancel' && <button type="button" className="primary" disabled={!canWrite || busy} onClick={() => void groupAction(toolGroup, { type: 'cancel' })}>{t('detailCancelIncompleteConfirm', { code: formatBoothCode(toolGroup.task.boothCode) })}</button>}
        <button type="button" className="text-button" onClick={closeEntry}>{t('detailBackToBooth')}</button>
      </div>}
      {sheet.kind === 'image' && task && sheet.image === 'actual' &&
        <FieldPhotoGallery client={client} teamId={teamId} eventId={eventId} userId={userId} taskId={task.taskId} />}
      {sheet.kind === 'image' && task && sheet.image === 'product' &&
        <FieldDemandGallery client={client} teamId={teamId} eventId={eventId} userId={userId} images={taskProductImages(task)} label={t('sheetTitleProductImages')} />}
      {sheet.kind === 'add' && effectiveAddActivity && <FieldTemporaryOrder
        aiBoothNoteEnabled={progress?.aiBoothNoteEnabled} requireTaskProducts={progress?.requireTaskProducts ?? true}
        key={scopeKey} client={client} userId={userId} teamId={teamId} eventId={eventId}
        activity={effectiveAddActivity}
        maps={orderedMaps} mapSwitching={!activity}
        mapError={addMapSwitching ? mapError : undefined} onRetryMap={onRetryMap} frozenDays={progress?.frozenDays}
        hallId={activity ? activeMap?.hall?.id : mapsById.get(effectiveAddActivity.map.id)?.hall?.id}
        onSwitchMap={targetMapId => {
          setDayWithoutMap(undefined);
          onMapChange(targetMapId);
        }}
        joinedBooths={joinedBooths}
        boothCode={activeBooth?.mapId === mapId ? activeBooth.code : undefined}
        busy={busy}
        canManageEvent={Boolean(canManageEvent)}
        revision={progress?.revision}
        boothMetaIndex={temporaryBoothMetaIndex}
        authoritativeBoothIds={temporaryTaskBackedBoothIds}
        customerCandidates={temporaryCustomerStats.names}
        customerTaskCounts={temporaryCustomerStats.counts}
        getBoothExistingProducts={getTemporaryBoothProducts}
        aiExpanded={tempOrderAiExpanded}
        onAiExpandedChange={setTempOrderAiExpanded}
        onAiDraftStateChange={setTempOrderAiHasDraft}
        onSave={command => save(command, true)}
        onSaveItem={saveTemporaryOrderItem}
        onBatchFinished={finishTemporaryOrderBatch}
        onBusyChange={handleTemporaryBusyChange}
      />}
      {sheet.kind === 'settle' && (
        sheet.mode === 'single' ? <FieldSingleReconciliationDrawer client={client} userId={userId} teamId={teamId} eventId={eventId}
          eventDay={selectedDay} taskId={sheet.taskId} unallocatedItemId={sheet.unallocatedItemId}
          revision={progress?.revision} eventDays={eventDays} onRevision={refreshAfterMutation} onBusyChange={setSettleBusy}
          onEditTask={canWrite ? id => openSheet({ kind: 'location', mode: 'task', ids: [id] }) : undefined}
          onOpenAllocation={() => openSheet({ kind: 'settle', scope: 'day', mode: 'allocation' })}
          catalogImages={singleSettleCatalogImages(sheet.taskId, sheet.unallocatedItemId)} mediaScope={purchaseScope} />
        : sheet.mode === 'allocation' ? <FieldAllocationDrawer client={client} userId={userId} teamId={teamId} eventId={eventId}
          day={selectedDay} revision={progress?.revision} onSaved={refreshAfterMutation} />
        : <FieldSettlementReview client={client} userId={userId} teamId={teamId} eventId={eventId}
          revision={progress?.revision} eventDay={sheet.scope === 'day' ? selectedDay : undefined} focusTaskId={sheet.taskId}
          scope={sheet.scope} allowScopeSwitch={Boolean(selectedDay)} eventDays={eventDays} onRevision={refreshAfterMutation} onBusyChange={setSettleBusy}
          onEditTask={canWrite ? id => openSheet({ kind: 'location', mode: 'task', ids: [id] }) : undefined}
          onEditBooth={canWrite ? ids => openSheet({ kind: 'location', mode: 'booth', ids }) : undefined} />
      )}
      {renderSheetAt(index + 1)}
    </FieldSheet>;
  }
  return {
    renderSheetAt,
  };
}

function createFieldMapViewport(
  model: Pick<FieldPageModels,
    'props' | 'session' | 'mapChat' | 'viewportState' | 'updates' | 'directory' | 'roster' | 'navigationEffects' |
    'routeLibrary' | 'routes' | 'chatActions' | 'mapActions' | 'teammatePresence'> & { mapRequestCount: (code: string) => number },
) {
  const { activity, mapError, onRetryMap } = model.props;
  const { dayWithoutMap, tab, preferences, busy, batchBusy, mapId, locale } = model.session;
  const t = getFieldTranslator(locale);
  const { mapSearch, activeBooth, mapFocus, mapResetRevision, setMapChromeHidden } = model.mapChat;
  const {
    mapControlsHidden, baseMapDetailOpen, mapAvailable, effectiveMapSheetLevel, mapSheetCoverHeight,
  } = model.viewportState;
  const { boothsById } = model.updates;
  const { joinedBooths } = model.directory;
  const { mapActiveBoothCodes } = model.roster;
  const { toggleMapChrome } = model.navigationEffects;
  const { routeVisit, routeBoothCode, routeDisplayed } = model.routeLibrary;
  const {
    routeStopAlreadyOpen, locateRouteIndex, routeNavPlacement, canStepRoutePrev, canStepRouteNext, stepRoute,
    routeViewport, activeRouteLiveOptions, routeLiveOptions, showRouteStop,
  } = model.routes;
  const { mapBoothEntry, openMapCell } = model.chatActions;
  const { mapHighlight, performMapBooth } = model.mapActions;
  const { teammatePresence, mapRequestCount } = model;

  function renderMapViewport() {
    const sameFocusMap = activeBooth?.mapId === mapId;
    const activeFocusRev = (rev: number, revMapId: string) =>
      rev > 0 && rev === mapFocus.revision && revMapId === mapId && sameFocusMap ? rev : 0;
    const routeTransition = activeFocusRev(mapFocus.fromRevision, mapFocus.fromMapId) > 0;
    return activity && !dayWithoutMap ? <FieldMapViewport key={activity.map.id} map={activity.map} background={activity.background}
            active={tab === 'map'} controlsVisible={!mapControlsHidden && !mapSearch && (!baseMapDetailOpen || mapAvailable)}
            showZoomButtons={preferences.map.showZoomButtons}
            controlsCorner={preferences.map.mapControlsCorner}
            locateDragMode={preferences.map.locateDragMode}
            teammateMarkers={teammatePresence.activeMapMarkers}
            teammatePresence={preferences.map.teammatePresence}
            routeStopAlreadyOpen={routeStopAlreadyOpen}
            routeStopKey={routeVisit && locateRouteIndex !== undefined ? `${routeVisit.route.id}:${routeVisit.mode}:${locateRouteIndex}` : undefined}
            routeNav={routeVisit && routeNavPlacement.mapCorner ? {
              corner: routeNavPlacement.mapCorner,
              canPrev: canStepRoutePrev,
              canNext: canStepRouteNext,
              onPrev: () => stepRoute(-1),
              onNext: () => stepRoute(1),
              disabled: busy || batchBusy,
            } : undefined}
            zoomRule={activity.map.zoomRule} joinedBooths={joinedBooths} tone={model.mapActions.mapBoothTone}
            highlight={mapHighlight} route={routeViewport} backgroundOpacity={preferences.map.backgroundOpacity / 100}
            showPrefixOverride={preferences.map.boothPrefix === 'template' ? undefined : preferences.map.boothPrefix === 'show'}
            requestCount={mapRequestCount}
            requestLabel={(code, count) => {
              const booth = mapBoothEntry(code);
              return [booth?.boothName, t('mapBoothRequestCount', { count })].filter(Boolean).join('，');
            }}
            focusCode={activeBooth?.mapId === mapId ? activeBooth.code : undefined}
            focusAliases={activeBooth?.mapId === mapId ? activeBooth.aliases : undefined}
            activeCodes={mapActiveBoothCodes}
            focusRevision={mapFocus.revision}
            focusReadableRevision={sameFocusMap && mapFocus.readableRevision > 0 && mapFocus.readableRevision === mapFocus.revision && mapFocus.readableMapId === mapId ? mapFocus.readableRevision : 0}
            focusEffectRevision={activeFocusRev(mapFocus.effectRevision, mapFocus.effectMapId)}
            focusFromCode={routeTransition ? mapFocus.fromCode : undefined}
            focusFromAliases={routeTransition ? mapFocus.fromAliases : undefined}
            focusFromRevision={routeTransition ? mapFocus.fromRevision : 0}
            resetRevision={mapResetRevision} detailLevel={baseMapDetailOpen ? effectiveMapSheetLevel : undefined} searchOpen={mapSearch}
            sheetDragMode={preferences.map.sheetDragMode} freeSheetHeightRef={mapSheetCoverHeight}
            boothProductRows={code => {
              if (routeVisit) {
                const liveOpts = activeRouteLiveOptions ?? routeLiveOptions(routeVisit.mode);
                const matched = routeVisit.route.stops.some((stop, stopIndex) =>
                  routeBoothCode(stop) === code
                    && (routeVisit.mode !== 'live' || !isLiveRouteStopSkipped(stop, stopIndex, liveOpts)));
                if (!matched) return undefined;
              }
              const booth = mapBoothEntry(code);
              if (!booth) return undefined;
              return (booth.groupId && boothsById.get(booth.groupId)?.summary.products.length) || 0;
            }}
            onLocateCurrentRouteStop={routeVisit && locateRouteIndex !== undefined ? trigger => showRouteStop({ ...routeVisit, index: locateRouteIndex }, trigger) : undefined}
            onBackgroundTap={!routeDisplayed || baseMapDetailOpen ? toggleMapChrome : undefined} onMapInteraction={() => setMapChromeHidden(false)}
            onBoothSingle={openMapCell}
            onBoothDouble={(code, target) => routeDisplayed ? openMapCell(code, target) : performMapBooth(code, preferences.map.gestures.double, target)}
            onBoothHold={(code, target) => routeDisplayed ? openMapCell(code, target) : performMapBooth(code, preferences.map.gestures.hold, target)} />
            : <div className="live-field-map-loading">
              {dayWithoutMap ? <p role="status">{t('mapDayWithoutMapNotice')}</p>
                : mapError ? <p role="alert">{mapError} <button className="text-button" onClick={onRetryMap}>{t('retryAction')}</button></p>
                  : <p role="status">{t('mapLoadingText')}</p>}
            </div>;
  }
  return {
    renderMapViewport,
  };
}


function useFieldProgress(
  model: Pick<FieldPageModels, 'props' | 'session' | 'updates' | 'mapChat' | 'dayRoutes' | 'routeLibrary'>,
  pendingInitialLiveRouteId: string | null,
) {
  const { userId, initialProgress, liveAccessLost, mapsLoaded, maps, onMapChange, location } = model.props;
  const { teamId, eventId, mapId, tab, dayWithoutMap, setDayWithoutMap, sharedBoothFilter, accessLost } = model.session;
  const { mapsById, selectedDay } = model.updates;
  const { projectRef } = model.dayRoutes;
  const { routeVisit } = model.routeLibrary;
  const { loadingRoute } = model.mapChat;
  const liveRouteId = routeVisit?.mode === 'live' ? routeVisit.route.id : loadingRoute?.id ?? pendingInitialLiveRouteId;
  const deferredListId = sharedBoothFilter.deferralListId;
  const [initialDay] = useState(() => ({ mapId, savedDay: initialProgress?.selectedDay }));
  const dayChecked = useRef(false);
  const { savedDay } = initialDay;
  useEffect(() => {
    if (dayChecked.current || !savedDay) return;
    if (accessLost || dayWithoutMap || location.view || location.taskId || mapId !== initialDay.mapId) {
      dayChecked.current = true;
      return;
    }
    if (!mapsLoaded) return;
    dayChecked.current = true;
    if (mapsById.has(mapId)) return;
    const replacement = maps.find(map => map.event_day === savedDay);
    if (replacement) onMapChange(replacement.id);
    else setDayWithoutMap(savedDay);
  }, [accessLost, dayWithoutMap, location.view, location.taskId, mapId, mapsLoaded, mapsById, maps,
    initialDay.mapId, savedDay, onMapChange, setDayWithoutMap]);

  // Keep the day while maps load. Only changes in progress should write, including during navigation away.
  const pendingDay = mapId === initialDay.mapId && !mapsById.has(mapId) ? savedDay : null;
  const dayToSave = selectedDay ?? pendingDay ?? null;
  useEffect(() => {
    if (accessLost) return;
    if (!liveAccessLost || liveAccessLost.current) return;
    saveLastFieldLocation({
      projectRef, userId, teamId, eventId, mapId, activeInField: true,
      progress: {
        selectedDay: dayToSave, dayWithoutMap: dayWithoutMap ?? null,
        tab, deferredListId, liveRouteId,
      },
    });
  }, [accessLost, liveAccessLost, projectRef, userId, teamId, eventId, mapId, dayToSave, dayWithoutMap,
    tab, deferredListId, liveRouteId]);
}

export default function LiveFieldPage({ backgroundLoading = false, mapsLoaded = true, ...rest }: LiveFieldPageProps) {
  const props = { ...rest, backgroundLoading, mapsLoaded };
  const session = useFieldSessionState({ props });
  const mapChat = useFieldMapChatState({ props, session });
  const viewportState = useFieldViewportState({ props, session, mapChat });
  const updates = useFieldTaskUpdates({ props, session, mapChat, viewportState },
    () => sync.refresh());
  const directory = useBoothDirectory({ props, session, mapChat, updates });
  const mapRequestCount = useCallback((code: string) => directory.rowsByBooth.get(code)?.length ?? 0, [directory.rowsByBooth]);
  const markUpdates = useMapMarkUpdates({ props, session, updates });
  const roster = useDayRosterState({ props, session, mapChat, viewportState, updates, directory, markUpdates });
  const deferralUpdates = useFieldDeferralUpdates({ props, session, updates, roster });
  const sync = useFieldDataRefresh({ props, session, mapChat, viewportState, updates, deferralUpdates },
    expected => sheetNavigation.popSheet(expected));
  useFieldRealtimeSync({ props, session, viewportState, updates, sync });
  useFieldRosterRefresh({ props, session, updates, roster });
  const navigationEffects = useFieldNavigationEffects({ props, session, mapChat, viewportState, updates, sync },
    (value, target) => sheetNavigation.openSheet(value, target),
    () => purchases.endSelection());
  const focus = createMapFocusAction({ mapChat });
  const sheetNavigation = createSheetNavigation({ props, session, mapChat, viewportState, updates, navigationEffects },
    value => routeLibrary.routeOwnsDetail(value));
  const purchases = useFieldPurchaseActions({ props, session, mapChat, viewportState, updates, sync, sheetNavigation });
  const shared = { props, session, mapChat, viewportState, updates, directory, markUpdates, roster, deferralUpdates, sync,
    navigationEffects, focus, sheetNavigation, purchases };

  const dayRoutes = useDayRoutes(shared);
  const teammatePresence = useLiveTeammatePresence({ props, session, updates, markUpdates, roster, dayRoutes });
  const routeUpdates = useFieldRouteUpdates({ ...shared, dayRoutes, teammatePresence });
  const routeLibrary = useRouteLibraryActions({ ...shared, dayRoutes, routeUpdates });
  const collabRouteRecord = routeLibrary.routeDisplayed ?? routeLibrary.routeDraft;
  const collabRouteIsUnsavedNew = Boolean(routeLibrary.routeDraft?.isNew && collabRouteRecord?.id === routeLibrary.routeDraft.id);
  const collabLiveRouteVersion = collabRouteRecord
    ? (routeLibrary.availableRoutes.find(item => item.id === collabRouteRecord.id)?.version ?? collabRouteRecord.version)
    : undefined;
  const collabSenderName = roster.members.find(member => member.id === props.userId)?.name;
  const routeCollab = useFieldRouteLiveCollab({
    client: props.client,
    enabled: routeLibrary.useCloudRoutes && !session.accessLost && session.online && !collabRouteIsUnsavedNew,
    eventId: session.eventId,
    routeId: collabRouteRecord?.id,
    routeVersion: collabLiveRouteVersion,
    userId: props.userId,
    senderName: collabSenderName,
  });
  const draftBoothCoords = useMemo(
    () => buildRouteBoothCoordsMap(
      props.activity?.map.id === routeLibrary.routeDraft?.mapId ? props.activity?.map.units : undefined,
      props.activity?.map.id === routeLibrary.routeDraft?.mapId ? directory.joinedBooths : undefined,
    ),
    [props.activity, routeLibrary.routeDraft?.mapId, directory.joinedBooths],
  );
  const draftMapCanvas = fieldMapCanvasSize(props.activity?.background);
  const draftMapAspectRatio = draftMapCanvas.height > 0 ? draftMapCanvas.width / draftMapCanvas.height : 1;
  const routes = useRouteNavigation({ ...shared, dayRoutes, routeUpdates, routeLibrary, routeCollab },
    (group, outcome) => boothActions.quickBoothPurchase(group, outcome));
  const pendingInitialLiveRouteId = useInitialLiveRoute({ ...shared, dayRoutes, routeUpdates, routeLibrary, routes });
  useFieldProgress({ ...shared, dayRoutes, routeLibrary }, pendingInitialLiveRouteId);
  const taskSearch = useFieldTaskSearch({ ...shared, dayRoutes });
  const comparison = useFieldComparison({ ...shared, dayRoutes, taskSearch });
  const list = useFieldListSummary({ ...shared, dayRoutes, routeLibrary, taskSearch, comparison });
  const deferralRoutes = useDeferralRoutes({ ...shared, dayRoutes, routeUpdates, routeLibrary, routes, list, taskSearch });
  const detailLocation = createDetailLocationActions(shared);
  const chatActions = createFieldChatActions({ ...shared, routeUpdates, routeLibrary, routes });
  const mapActions = useFieldMapActions({ ...shared, dayRoutes, routeLibrary, routes, taskSearch, list, chatActions });
  const sharing = createChatShareAction({ ...shared, chatActions, mapActions });
  const draftReader = createBoothDraftReader(shared);
  const deferralPanelView = createDeferralPanel({ ...shared, draftReader });
  const boothActions = createBoothPurchaseActions({ ...shared, list, detailLocation, chatActions, mapActions, sharing, draftReader, deferralPanelView });
  const { accessLost, locale } = session;
  const t = getFieldTranslator(locale);
  const { onBack } = props;
  const { refresh } = sync;

  if (accessLost) return <main className="main-content">
    <section className="panel event-maps" aria-label={t('eventLiveTitle')}>
      <h1>{t('eventLiveTitle')}</h1>
      <p role="alert">{t('accessLostMessage')}</p>
      <div className="map-draft-actions">
        <button type="button" className="secondary" onClick={onBack}>{t('accessLostBack')}</button>
        <button type="button" className="text-button" onClick={() => void refresh()}>{t('accessLostRetry')}</button>
      </div>
    </section>
  </main>;

  const menus = createFieldMenus({ ...shared, dayRoutes, routeUpdates, routeLibrary, routes, list, taskSearch, teammatePresence });
  const sheets = createFieldSheetRenderer({ ...shared, dayRoutes, routeLibrary, routeCollab, routes, comparison, list, detailLocation, chatActions,
    mapActions, sharing, draftReader, deferralPanelView, boothActions, menus });
  const viewport = createFieldMapViewport({ ...shared, routeLibrary, routes, chatActions, mapActions, teammatePresence, mapRequestCount });
  const mapBoothHyphenated = session.data?.snapshot.mapBoothHyphenated ?? false;
  return <BoothCodeDisplayContext.Provider value={mapBoothHyphenated}>{renderFieldWorkspace({ ...shared, deferralRoutes, dayRoutes, routeUpdates, routeLibrary, routeCollab, draftBoothCoords, draftMapAspectRatio, routes, taskSearch, comparison, list, chatActions,
    mapActions, boothActions, menus, sheets, viewport })}</BoothCodeDisplayContext.Provider>;
}
