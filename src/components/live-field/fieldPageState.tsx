import { useBoothCodeDisplay } from '../BoothCodeDisplay.ts';
import type { FieldDeferralKind } from '../../lib/field-deferrals.ts';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  createFieldOfflineNoticeState,
  deriveFieldOfflineUi,
  dismissFieldOfflineToast,
  setFieldOfflineNetworkStatus,
  type FieldOfflineNoticeState,
} from '../../lib/field-offline-notice.ts';
import { DEFAULT_COMPARISON_FILTERS, type ComparisonFilters } from '../../lib/comparison-filters.ts';
import { useAppearance } from '../../lib/use-appearance.ts';
import { type FieldChromeScroll } from '../../lib/field-chrome.ts';
import { resolveVisibleFieldTab, useFieldPreferences, type FieldSide, type FieldTab } from '../../lib/field-preferences.ts';
import { useFieldScreenWakeLock } from '../../lib/field-wake-lock.ts';
import { cloudConfig } from '../../lib/supabase.ts';
import { type FieldChatBooth } from '../../lib/field-chat-booths.ts';
import { DEFAULT_FIELD_TODO_INCOMPLETE_FIRST, type FieldTodoPrioritySort, type FieldTodoRouteSortState } from '../../lib/field-todo-sort.ts';
import { useFieldRouteArrowStyle } from '../../lib/field-route-arrow-style.ts';
import { type FieldRouteDraft, type FieldSavedRoute } from '../../lib/field-route-library.ts';
import { type FieldChatBoothCatalogEntry } from '../../lib/field-chat-booth-catalog.ts';
import { clearFieldMediaCache, releaseFieldMediaCache } from '../../lib/field-media-cache.ts';
import { useSelectionExitGuard } from '../useSelectionExitGuard.ts';
import {
  readFieldBoothSharedFilter, writeFieldBoothSharedFilter, sanitizeFieldBoothSharedFilter, type FieldBoothSharedFilter,
} from '../field/field-booth-filter-engine.ts';
import {
  readFieldMapNavUiState, writeFieldMapNavUiState, toggleFieldMapNavSection, setFieldMapNavAllRoutesExpanded,
  type FieldMapNavUiState, type FieldMapNavSectionId,
} from '../../lib/field-preferences.ts';
import type { MapSheetLevel } from '../../lib/field-map-sheet-motion.ts';
import { useFieldImagePreload } from '../FieldImagePreload.tsx';
import { type SettingsExitGuard, type SettingsExitKind } from '../FieldSettingsPanel.tsx';
import { type FieldSettingsSubpage } from '../../lib/field-settings-presets.ts';
import { useFieldMarkCommands } from '../useFieldMarkCommands.ts';
import { type FieldChatImageFailure, type FieldChatSharedDraft } from '../FieldChat.tsx';
import { useFieldCommentImages } from '../useFieldCommentImages.ts';
import { useFieldListPull } from '../useFieldListPull.ts';
import { useFieldViewport } from '../useFieldViewport.ts';
import { INITIAL_CHAT_KEYBOARD_STATE, resolveChatKeyboardState } from '../../lib/field-chat-keyboard-state.ts';
import { useFieldMessages } from '../../i18n/field.ts';
import { type RouteVisit, type SheetEntry, isDetailSheet, type Data, type Notice, type Reminder,
  type PendingPhoto, landscape } from './fieldPageShared.tsx';
import type { FieldPagePorts } from './fieldPageShared.tsx';

type FieldPageModels = Pick<FieldPagePorts, 'props'> & {
  session: ReturnType<typeof useFieldSessionState>;
  mapChat: ReturnType<typeof useFieldMapChatState>;
};

export function useFieldSessionState(
  model: Pick<FieldPageModels, 'props'>,
) {
  const { location, userId, client, initialProgress } = model.props;
  const { locale } = useFieldMessages();

  const { teamId, eventId, mapId } = location;
  const [preferences, setPreferences] = useFieldPreferences('stallrun:' + userId);
  const [data, setData] = useState<Data>();
  const formatBoothCode = useBoothCodeDisplay(data?.snapshot.mapBoothHyphenated ?? false);
  const [hydratedFromCache, setHydratedFromCache] = useState(false);
  const [readError, setReadError] = useState('');
  const [accessLost, setAccessLost] = useState(false);
  useFieldScreenWakeLock(preferences.keepScreenAwake && !accessLost);
  const [writeError, setWriteError] = useState('');
  const [photoRevision, setPhotoRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const [settleBusy, setSettleBusy] = useState(false);
  const [preparingMark, setPreparingMark] = useState(false);
  const [online, setOnline] = useState(navigator.onLine);
  const [offlineNoticeState, setOfflineNoticeState] = useState<FieldOfflineNoticeState>(() => createFieldOfflineNoticeState(online));
  useEffect(() => {
    setOfflineNoticeState(current => setFieldOfflineNetworkStatus(current, online));
  }, [online]);
  const dismissOfflineToast = useCallback(() => {
    setOfflineNoticeState(current => dismissFieldOfflineToast(current));
  }, []);
  const [tab, setTab] = useState<FieldTab>(() => {
    if (location.view === 'chat') return 'chat';
    if (location.view === 'deferred') return 'tasks';
    if (initialProgress?.tab) return resolveVisibleFieldTab(preferences.nav, initialProgress.tab);
    return resolveVisibleFieldTab(preferences.nav, preferences.rotate && landscape() ? 'map' : 'tasks');
  });
  const fieldNavPreference = useRef(preferences.nav);
  fieldNavPreference.current = preferences.nav;
  const [dayWithoutMap, setDayWithoutMap] = useState<string | undefined>(() =>
    location.view || location.taskId ? undefined : initialProgress?.dayWithoutMap || undefined);
  const filterScope = [userId, teamId, eventId].join(':');
  const [sharedBoothFilter, updateFilter] = useState<FieldBoothSharedFilter>(() => {
    const saved = readFieldBoothSharedFilter(filterScope);
    return {
      ...saved,
      assigneeUserId: saved.assigneeUserId ?? preferences.boothFilter.lastAssigneeUserId,
      deferralListId: !preferences.deferral.enabled
        ? null
        : location.view === 'deferred'
          ? location.deferralKind ?? 'general'
          : initialProgress?.deferredListId !== undefined ? initialProgress.deferredListId : saved.deferralListId,
    };
  });
  const deferred = preferences.deferral.enabled && (sharedBoothFilter.deferralListId || false);
  const setSharedBoothFilter = useCallback((update: (current: FieldBoothSharedFilter) => FieldBoothSharedFilter) => {
    updateFilter(current => {
      const next = update(current);
      return next === current ? current : sanitizeFieldBoothSharedFilter(next);
    });
  }, []);
  const setDeferred = useCallback((next: FieldDeferralKind | false | ((current: FieldDeferralKind | false) => FieldDeferralKind | false)) => {
    setSharedBoothFilter(current => {
      const id = (typeof next === 'function' ? next(current.deferralListId || false) : next) || null;
      return current.deferralListId === id ? current : { ...current, deferralListId: id };
    });
  }, [setSharedBoothFilter]);
  useEffect(() => {
    writeFieldBoothSharedFilter(filterScope, sharedBoothFilter);
    const lastAssigneeUserId = sharedBoothFilter.assigneeUserId;
    if (lastAssigneeUserId !== preferences.boothFilter.lastAssigneeUserId) {
      setPreferences(prev => ({ ...prev, boothFilter: { lastAssigneeUserId } }));
    }
  }, [filterScope, sharedBoothFilter]);
  useEffect(() => {
    if (!preferences.deferral.enabled) setDeferred(false);
  }, [preferences.deferral.enabled, setDeferred]);
  useEffect(() => {
    const mapNav = readFieldMapNavUiState(filterScope);
    setPreferences(prev => ({ ...prev, mapNav }));
  }, [filterScope]);
  function saveMapNav(mapNav: FieldMapNavUiState) {
    writeFieldMapNavUiState(filterScope, mapNav);
    setPreferences(prev => ({ ...prev, mapNav }));
  }
  const onToggleSection = (section: FieldMapNavSectionId) => saveMapNav(toggleFieldMapNavSection(preferences.mapNav, section));
  const onToggleAllRoutes = (expanded: boolean) => saveMapNav(setFieldMapNavAllRoutesExpanded(preferences.mapNav, expanded));
  const [sheetStack, setSheetStack] = useState<SheetEntry[]>([]);
  const topEntry = sheetStack.at(-1);
  const sheet = topEntry?.sheet;
  const baseEntry = sheetStack[0];
  const hasStackedOverlay = sheetStack.length > 1;
  const settingsOpen = sheetStack.some(entry => entry.sheet.kind === 'settings');
  const offlineUi = useMemo(
    () => deriveFieldOfflineUi(offlineNoticeState, { settingsOpen }),
    [offlineNoticeState, settingsOpen],
  );
  const markOpen = sheetStack.some(entry => entry.sheet.kind === 'mark');
  const visibleSheet = useRef(sheet);
  visibleSheet.current = sheet;
  const navigation = useRef<HTMLElement>(null);
  const [navDialogs, setNavDialogs] = useState<string[]>([]);
  const navigationRevision = useRef(0);
  const originNavigationRevision = navigationRevision.current;
  const markCommands = useFieldMarkCommands(client, { teamId, eventId, userId }, !accessLost, settingsOpen || markOpen);
  const [settingsSubpage, setSettingsSubpage] = useState<FieldSettingsSubpage | null>(null);
  const settingsExitGuardRef = useRef<SettingsExitGuard | null>(null);
  useEffect(() => {
    if (!settingsOpen) setSettingsSubpage(null);
  }, [settingsOpen]);
  const guardSettingsExit = useCallback((continueExit: () => void, kind: SettingsExitKind): boolean => {
    const guard = settingsExitGuardRef.current;
    if (guard && !guard(continueExit, kind)) return false;
    continueExit();
    return true;
  }, []);
  const [query, setQuery] = useState('');
  const [comparisonFilters, setComparisonFilters] = useState<ComparisonFilters>(DEFAULT_COMPARISON_FILTERS);
  const [comparisonShareTarget, setComparisonShareTarget] = useState<null | { customerKey?: string; customerLabel?: string }>(null);
  const { theme: appearanceTheme } = useAppearance();
  const [todoIncompleteFirst, setTodoIncompleteFirst] = useState<boolean>(DEFAULT_FIELD_TODO_INCOMPLETE_FIRST);
  const [todoPrioritySort, setTodoPrioritySort] = useState<FieldTodoPrioritySort>('off');
  const [todoRouteSort, setTodoRouteSort] = useState<FieldTodoRouteSortState>({ mode: 'auto' });
  const [selected, setSelected] = useState<Set<string> | null>(null);
  // Document-capture guard. When a toggle auto-exits multi-select (previous
  // !== null → null), the toolbar disappears and every row shifts up; a
  // trailing tap from a double-click can land on a different card's check /
  // thumbnail / body, a floating "+" button, or an empty map-search booth.
  // The hook mounts a single document-level pointer/click listener that
  // blocks anything within the guard radius, so no per-control wrapping is
  // needed.
  const { armSelectionExit } = useSelectionExitGuard();
  const [openTaskSwipe, setOpenTaskSwipe] = useState<{ groupId: string; direction: FieldSide; list: string }>();
  const [showCombinedDemand, setShowCombinedDemand] = useState(false);
  return {
    teamId, eventId, formatBoothCode, accessLost, tab, sheet, baseEntry, preferences, hasStackedOverlay, deferred, sheetStack,
    setSettleBusy, mapId, data, setData, setSheetStack, setWriteError, setSelected, setAccessLost, online,
    readError, dayWithoutMap, setReadError, setBatchBusy, visibleSheet, setOnline, fieldNavPreference,
    setDeferred, setTab, setDayWithoutMap, setOpenTaskSwipe, setBusy, setPreparingMark, setPhotoRevision,
    setShowCombinedDemand, armSelectionExit, markOpen, setTodoRouteSort, busy, batchBusy, navigationRevision,
    originNavigationRevision, setSettingsSubpage, query, sharedBoothFilter, setSharedBoothFilter, comparisonFilters,
    setComparisonFilters, todoRouteSort, todoIncompleteFirst, todoPrioritySort, setTodoPrioritySort, selected, openTaskSwipe, writeError,
    showCombinedDemand, navigation, settingsOpen, guardSettingsExit, setQuery, settingsExitGuardRef,
    settleBusy, setPreferences, markCommands, settingsSubpage, photoRevision, preparingMark, setNavDialogs,
    navDialogs, setComparisonShareTarget, onToggleSection, onToggleAllRoutes, setTodoIncompleteFirst,
    comparisonShareTarget, appearanceTheme, offlineUi, dismissOfflineToast, hydratedFromCache, setHydratedFromCache, locale,
  };
}

export function useFieldMapChatState(
  model: Pick<FieldPageModels, 'props' | 'session'>,
) {
  const { userId, client, maps, activity } = model.props;
  const { teamId, eventId, accessLost } = model.session;
  const projectRef = cloudConfig.status === 'configured' ? cloudConfig.projectRef : 'local';

  const [mapSearch, setMapSearch] = useState(false);
  const [mapQuery, setMapQuery] = useState('');
  const [routeDraftState, setRouteDraft] = useState<FieldRouteDraft>();
  const [routeVisitState, setRouteVisit] = useState<RouteVisit>();
  const [loadingRoute, setLoadingRoute] = useState<FieldSavedRoute>();
  const [routeSearchTarget, setRouteSearchTarget] = useState<HTMLDivElement | null>(null);
  const [routeFooterTarget, setRouteFooterTarget] = useState<HTMLDivElement | null>(null);
  const [routeArrowStyle, setRouteArrowStyle, applyRemoteRouteArrowStyle] = useFieldRouteArrowStyle(userId, client);
  const [routeStyleOpen, setRouteStyleOpen] = useState(false);
  const [routeStyleNotice, setRouteStyleNotice] = useState<string>();
  const [editingOriginalVisibility, setEditingOriginalVisibility] = useState<'shared' | 'private'>('shared');
  const [routeError, setRouteError] = useState('');
  const editingRoute = Boolean(routeDraftState);
  // fromRevision matches revision only for a route transition, whose previous stop the map frames together with the new one.
  const [mapFocus, setMapFocus] = useState<{
    revision: number;
    readableRevision: number;
    readableMapId: string;
    effectRevision: number;
    effectMapId: string;
    fromRevision: number;
    fromMapId: string;
    fromCode?: string;
    fromAliases?: readonly string[];
  }>({
    revision: 0,
    readableRevision: 0,
    readableMapId: '',
    effectRevision: 0,
    effectMapId: '',
    fromRevision: 0,
    fromMapId: '',
  });
  const [mapResetRevision, setMapResetRevision] = useState(0);
  const [mapChromeHidden, setMapChromeHidden] = useState(false);
  const [eventMenuOpen, setEventMenuOpen] = useState(false);
  const [notice, setNotice] = useState<Notice>();
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [reminderRoom, setReminderRoom] = useState<string>();
  const [requestedMessage, setRequestedMessage] = useState<{ roomId: string; id: string; sequence: string }>();
  const [chatRoomControlsTarget, setChatRoomControlsTarget] = useState<HTMLDivElement | null>(null);
  const [chatRoomMembersTarget, setChatRoomMembersTarget] = useState<HTMLDivElement | null>(null);
  const [reminderTask, setReminderTask] = useState<{ id: string }>();
  const [sharedTask, setSharedTask] = useState<{ id: string; label: string; referenceKind?: 'booth'; eventDay?: string | null }>();
  const [sharedDraft, setSharedDraft] = useState<FieldChatSharedDraft>();
  const [failedPhotos, setFailedPhotos] = useState<{ photo: PendingPhoto; reason: string }[]>([]);
  const photoRequests = useRef(new Map<string, AbortController>());
  const [activeBooth, setActiveBooth] = useState<{ mapId: string; code: string; aliases?: readonly string[] }>();
  const [lastTaskMark, setLastTaskMark] = useState<{ eventId: string; mapId: string; code: string; at: number }>();
  const [focusedTodoBooth, setFocusedTodoBooth] = useState<FieldChatBooth>();
  const [focusedComparisonBooth, setFocusedComparisonBooth] = useState<FieldChatBooth>();
  const [boothMentions, setBoothMentions] = useState<Map<string, { eventId: string; taskId: string | null; body: string; eventDay?: string | null }>>(() => new Map());
  const [discoveredChatBooths, setDiscoveredChatBooths] = useState<{ key: string; entries: readonly FieldChatBoothCatalogEntry[] }>();
  const chatBoothSearchCache = useRef(new Map<string, readonly FieldChatBoothCatalogEntry[]>());
  const root = useRef<HTMLDivElement>(null);
  const imagePreload = useFieldImagePreload({ client, projectRef, teamId, eventId, userId, maps, eventDay: activity?.eventDay }, !accessLost);
  const viewportBounds = useFieldViewport(!accessLost, root);
  const commentImages = useFieldCommentImages(client, { teamId, eventId, userId }, !accessLost);
  const commentImageFailure = commentImages.find(item => item.failure);
  const [chatImageFailure, setChatImageFailure] = useState<FieldChatImageFailure | null>(null);
  const [dismissedImageFailure, setDismissedImageFailure] = useState<string>();
  const imageFailureId = commentImageFailure?.id ?? chatImageFailure?.operationId ?? failedPhotos[0]?.photo.id;
  useEffect(() => { if (!imageFailureId) setDismissedImageFailure(undefined); }, [imageFailureId]);
  // The visual viewport can stay shortened for a frame after leaving a purchase input.
  return {
    viewportBounds, mapSearch, mapChromeHidden, editingRoute, setMapChromeHidden, setEventMenuOpen,
    setMapSearch, setMapQuery, setLoadingRoute, setRouteVisit, setRouteDraft, setRouteStyleOpen,
    setRouteStyleNotice, chatBoothSearchCache, setDiscoveredChatBooths, discoveredChatBooths, lastTaskMark,
    boothMentions, setReminders, reminderTask, setNotice, routeVisitState, loadingRoute, setReminderRoom,
    setReminderTask, setActiveBooth, setMapFocus, setMapResetRevision, setFocusedTodoBooth,
    setFocusedComparisonBooth, routeDraftState, setLastTaskMark, photoRequests, setFailedPhotos,
    setEditingOriginalVisibility, setRouteError, routeArrowStyle, applyRemoteRouteArrowStyle,
    editingOriginalVisibility, root, eventMenuOpen, routeStyleOpen, activeBooth, focusedTodoBooth,
    focusedComparisonBooth, mapQuery, reminders, notice, failedPhotos, setBoothMentions, setSharedTask,
    setRequestedMessage, setSharedDraft, commentImageFailure, chatImageFailure, setChatRoomMembersTarget,
    setChatRoomControlsTarget, setRouteSearchTarget, setRouteArrowStyle, imagePreload, commentImages,
    mapFocus, mapResetRevision, routeStyleNotice, routeSearchTarget, routeFooterTarget, routeError,
    setChatImageFailure, chatRoomControlsTarget, chatRoomMembersTarget, reminderRoom, requestedMessage,
    sharedTask, sharedDraft, setRouteFooterTarget, imageFailureId, dismissedImageFailure,
    setDismissedImageFailure,
  };
}

export function useFieldViewportState(
  model: Pick<FieldPageModels, 'props' | 'session' | 'mapChat'>,
) {
  const { client, userId } = model.props;
  const {
    tab, sheet, baseEntry, preferences, hasStackedOverlay, teamId, eventId, accessLost, deferred, sheetStack,
    setSettleBusy, mapId,
  } = model.session;
  const {
    viewportBounds, mapSearch, mapChromeHidden, editingRoute, setMapChromeHidden, setEventMenuOpen,
  } = model.mapChat;

  const activeElement = typeof document !== 'undefined' ? document.activeElement : null;
  const keyboardField = viewportBounds?.keyboardVisible ? activeElement : null;
  const chatInputFocused = Boolean(activeElement?.closest('.live-field-chat-panel'));
  const chatKeyboardStateRef = useRef(INITIAL_CHAT_KEYBOARD_STATE);
  const chatKeyboardState = resolveChatKeyboardState(chatKeyboardStateRef.current, {
    tab,
    hasSheet: Boolean(sheet),
    chatInputFocused,
    viewportKeyboardVisible: Boolean(viewportBounds?.keyboardVisible),
    viewportKeyboardReduced: Boolean(viewportBounds?.keyboardReduced),
    navigationCovered: Boolean(viewportBounds?.navigationCovered),
    navigationOffset: viewportBounds?.navigationOffset ?? 0,
  });
  chatKeyboardStateRef.current = chatKeyboardState;
  const chatKeyboardVisible = chatKeyboardState.visible;
  const mapKeyboardVisible = tab === 'map' && !sheet && mapSearch && Boolean(keyboardField?.hasAttribute('data-field-map-query'));
  const baseMapDetailOpen = tab === 'map' && isDetailSheet(baseEntry?.sheet);
  const [mapSheetLevel, setMapSheetLevel] = useState<MapSheetLevel>('middle');
  const [mapSubpanelOpen, setMapSubpanelOpen] = useState(false);
  const mapSheetControl = useRef<((level: MapSheetLevel, onSettled?: () => void) => void) | null>(null);
  const isFreeMapSheet = preferences.map.sheetDragMode === 'free';
  // Host-owned free parking height so a remounted drawer reopens where it was released,
  // paired with the clamped active cover height reported for map camera anchoring.
  const mapSheetParkedHeight = useRef<number | undefined>(undefined);
  const mapSheetCoverHeight = useRef<number | undefined>(undefined);
  // Free mode has no low stop; a stale 'low' (e.g. switched mid-session) reads as 'middle'.
  const effectiveMapSheetLevel: MapSheetLevel = isFreeMapSheet && mapSheetLevel === 'low' ? 'middle' : mapSheetLevel;
  const mapAvailable = baseMapDetailOpen && !hasStackedOverlay && effectiveMapSheetLevel !== 'high' && !mapSubpanelOpen;
  const mapControlsHidden = tab === 'map' && mapChromeHidden && (!sheet || baseMapDetailOpen);
  const expandMapSheet = (onSettled?: () => void) => mapSheetControl.current?.('high', onSettled);
  useLayoutEffect(() => {
    if (baseMapDetailOpen) return;
    setMapSheetLevel('middle');
    mapSheetParkedHeight.current = undefined;
    mapSheetCoverHeight.current = undefined;
  }, [baseMapDetailOpen]);
  useLayoutEffect(() => {
    if (isFreeMapSheet) setMapSheetLevel(level => level === 'low' ? 'middle' : level);
    else {
      mapSheetParkedHeight.current = undefined;
      mapSheetCoverHeight.current = undefined;
    }
  }, [isFreeMapSheet]);
  const [chromeHidden, setChromeHidden] = useState(false);
  const chromeScroll = useRef<FieldChromeScroll>({ top: 0, distance: 0 });
  const previousSheetKind = useRef<string | undefined>(undefined);
  useEffect(() => {
    const scope = { client, teamId, eventId, userId };
    if (accessLost) void clearFieldMediaCache(scope);
    return () => releaseFieldMediaCache(scope);
  }, [client, teamId, eventId, userId, accessLost]);
  const mainViewport = useRef<HTMLElement>(null);
  useFieldListPull(mainViewport, !sheet && !accessLost && (tab === 'tasks' || tab === 'differences') ? tab : undefined);
  // Shared Todo / Comparison topbar search; the top-edge pull focuses it inside the release gesture.
  const listSearchInputRef = useRef<HTMLInputElement>(null);
  const todoFocusTarget = useRef<HTMLDivElement>(null);
  const comparisonFocusTarget = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const main = mainViewport.current;
    if (tab === 'chat' && main) main.scrollTop = 0;
    chromeScroll.current = { top: main?.scrollTop ?? 0, distance: 0 };
    setChromeHidden(false);
  }, [tab, deferred, editingRoute]);
  useLayoutEffect(() => {
    const previous = previousSheetKind.current;
    previousSheetKind.current = sheet?.kind;
    // Closing a task-tab sheet must leave the topbar and bottom nav awake so
    // the next tap lands on a visible target instead of the hidden pre-open state.
    if (previous && !sheet && tab === 'tasks') {
      chromeScroll.current = { top: mainViewport.current?.scrollTop ?? 0, distance: 0 };
      setChromeHidden(false);
    }
  }, [sheet?.kind, tab]);
  const settlementOpen = sheetStack.some(entry => entry.sheet.kind === 'settle');
  useEffect(() => { if (!settlementOpen) setSettleBusy(false); }, [settlementOpen]);
  useLayoutEffect(() => {
    setMapChromeHidden(false);
    setEventMenuOpen(false);
  }, [tab, mapId]);
  const camera = useRef<HTMLInputElement>(null);
  const photoTask = useRef<string>(undefined);
  const write = useRef<AbortController>(undefined);
  const batchWriting = useRef(false);
  const retry = useRef<{ key: string; id: string }>(undefined);
  const mounted = useRef(true);
  const openedLink = useRef<string>(undefined);
  const scrolledReminder = useRef<string>(undefined);
  return {
    write, baseMapDetailOpen, mapSheetControl, batchWriting, mounted, setChromeHidden, scrolledReminder,
    mainViewport, openedLink, retry, photoTask, camera, mapControlsHidden, effectiveMapSheetLevel,
    todoFocusTarget, chromeScroll, comparisonFocusTarget, setMapSheetLevel, chatKeyboardVisible,
    mapKeyboardVisible, isFreeMapSheet, mapSheetLevel, expandMapSheet, setMapSubpanelOpen,
    mapSheetParkedHeight, mapSheetCoverHeight, mapAvailable, chromeHidden, listSearchInputRef,
  };
}
