import { useEffect, useMemo, useRef } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { type PurchaseDraft, type PurchaseRecordCommand } from '../../lib/field-purchase-recovery.ts';
import { type FieldBoothTodo } from '../../lib/field-booth-todos.ts';
import type { FieldRouteStop } from '../../lib/field-route.ts';
import { firstLiveRouteIndex, formatRouteProgress, liveRouteNavigableIndices,
  nextHighlightRouteStopIndex, projectFieldMapRoute, resolveFieldRouteNavPlacement,
  stepLiveRouteIndex, type FieldRouteLiveOptions } from '../../lib/field-route-live.ts';
import { isFieldRouteArrowStyleEqual, parseFieldRouteArrowStyle, resolveEffectiveFieldRouteStyle,
  type FieldRouteArrowStyle } from '../../lib/field-route-arrow-style.ts';
import { resolveFieldRouteIntrinsicStyle, type FieldSavedRoute } from '../../lib/field-route-library.ts';
import { getFieldTranslator } from '../../i18n/field.ts';
import { type BoothSheet, type RouteVisit, fieldEditableTarget } from './fieldPageShared.tsx';
import type { FieldPagePorts } from './fieldPageShared.tsx';
import type { useRouteLibraryActions, useDayRoutes } from './fieldRouteLibrary.tsx';
import type { useBoothDirectory, useDayRosterState } from './boothDirectory.tsx';
import type { useFieldViewportState, useFieldMapChatState, useFieldSessionState } from './fieldPageState.tsx';
import type { createSheetNavigation } from './fieldNavigation.tsx';
import type { useFieldDataRefresh } from './fieldDataRefresh.tsx';
import type { useFieldPurchaseActions } from './fieldPurchases.tsx';
import type { useFieldRouteLiveCollab } from '../field-route/useFieldRouteLiveCollab.ts';
import { handleLiveRouteKey } from './route-shortcuts.ts';

type FieldPageModels = Pick<FieldPagePorts, 'focus' | 'props' | 'updates' | 'routeUpdates'> & {
  routeLibrary: ReturnType<typeof useRouteLibraryActions>;
  routeCollab?: ReturnType<typeof useFieldRouteLiveCollab>;
  directory: ReturnType<typeof useBoothDirectory>;
  viewportState: ReturnType<typeof useFieldViewportState>;
  mapChat: ReturnType<typeof useFieldMapChatState>;
  sheetNavigation: ReturnType<typeof createSheetNavigation>;
  dayRoutes: ReturnType<typeof useDayRoutes>;
  session: ReturnType<typeof useFieldSessionState>;
  roster: ReturnType<typeof useDayRosterState>;
  sync: ReturnType<typeof useFieldDataRefresh>;
  purchases: ReturnType<typeof useFieldPurchaseActions>;
};

export function useRouteNavigation(
  model: Pick<FieldPageModels,
    'props' | 'session' | 'mapChat' | 'viewportState' | 'updates' | 'directory' | 'roster' | 'sync' | 'focus' |
    'sheetNavigation' | 'purchases' | 'dayRoutes' | 'routeUpdates' | 'routeLibrary' | 'routeCollab'>,
  quickBoothPurchase: (group: FieldBoothTodo, outcome: 'purchased' | 'unavailable') => Promise<boolean>,
) {
  const { activity, copilotOpen } = model.props;
  const {
    setTodoRouteSort, data, tab, busy, batchBusy, visibleSheet, sheet, navigationRevision,
    originNavigationRevision, accessLost, setWriteError, mapId, setSettingsSubpage, preferences, baseEntry, locale,
  } = model.session;
  const t = getFieldTranslator(locale);
  const {
    setRouteVisit, setRouteDraft, setLoadingRoute, loadingRoute, root, setActiveBooth, eventMenuOpen,
    routeStyleOpen, routeArrowStyle, mapSearch, setRouteStyleOpen, setRouteStyleNotice, setEventMenuOpen,
    setMapChromeHidden, setRouteError, activeBooth,
  } = model.mapChat;
  const {
    write, batchWriting, mapControlsHidden, baseMapDetailOpen, setChromeHidden, mounted,
    effectiveMapSheetLevel,
  } = model.viewportState;
  const { states, pollerRef } = model.updates;
  const { chatBooths } = model.directory;
  const { mapScope } = model.roster;
  const { purchaseQueue } = model.sync;
  const { focusMapBooth } = model.focus;
  const { clearSheets, openSheet, chooseTab, selectFieldMap, updateTopSheet } = model.sheetNavigation;
  const { save } = model.purchases;
  const { dayMapIds, localRouteLibrary } = model.dayRoutes;
  const { cloudRoutes } = model.routeUpdates;
  const {
    routeGroup, routeBoothCode, completeRouteTask, routeVisit, activeVisit, routeStop, routeOwnsDetail,
    routeOwnsSheet, visitSheet, routeDisplayed, routeDraft, availableRoutes, updateRouteDraft, useCloudRoutes,
    editRoute,
  } = model.routeLibrary;

  function routeBoothSheet(stop: FieldRouteStop): BoothSheet {
    const group = routeGroup(stop);
    return { kind: 'booth', code: routeBoothCode(stop) ?? stop.boothCode, groupId: group?.id, routeTarget: stop,
      ...(group ? { chatBooth: chatBooths.byGroup.get(group.id) } : {}) };
  }

  function routeLiveOptions(mode: RouteVisit['mode'], recordedTask?: string, route = routeVisit?.route): FieldRouteLiveOptions {
    const originListKey = route && model.routeLibrary.originListKey(route.id);
    const originStopIdList = route ? model.routeLibrary.originStopIds(route.id) : undefined;
    const originStopSet = originStopIdList ? new Set(originStopIdList) : undefined;
    const listExists = originListKey && model.sync.deferralLists.some(list => list.id === originListKey);
    return {
      mode,
      resolveBoothCode: routeBoothCode,
      isStopCompleted: stop => {
        const group = routeGroup(stop);
        const isOriginStop = Boolean(originListKey) && (!originStopSet || originStopSet.has(stop.boothId));
        if (isOriginStop) {
          if (!model.sync.deferralsLoaded) return false;
          const active = group && model.sync.allDeferrals.get(group.task.taskId);
          return listExists ? active?.deferralKind !== originListKey : !active;
        }
        return Boolean(
          group
            && group.rows.length > 0
            && group.rows.every(row => row.taskId === recordedTask || completeRouteTask(row)),
        );
      },
    };
  }

  function nextRouteStop(visit: RouteVisit, first: number, recordedTask?: string) {
    return firstLiveRouteIndex(visit.route.stops, first, routeLiveOptions(visit.mode, recordedTask, visit.route));
  }

  function showRouteStop(visit: RouteVisit, target?: HTMLElement | SVGElement, previousStop?: FieldRouteStop) {
    if (write.current || batchWriting.current) return;
    const stop = visit.route.stops[visit.index];
    setRouteVisit(visit);
    if (!stop) {
      clearSheets();
      return;
    }
    const booth = { ...routeBoothSheet(stop), routeVisit: visit.route.id,
      showDeferral: Boolean(model.routeLibrary.originListKey(visit.route.id)) };
    const code = routeBoothCode(stop);
    if (code) {
      // Moving from another stop on the same map lets the camera frame both stops instead of jumping blindly.
      let routeFrom: { code: string; aliases?: readonly string[] } | undefined;
      if (previousStop && previousStop.mapId === stop.mapId) {
        const prevCode = routeBoothCode(previousStop);
        const prevAliases = routeBoothSheet(previousStop).chatBooth?.aliases;
        if (prevCode && prevCode !== code) routeFrom = { code: prevCode, aliases: prevAliases };
      }
      focusMapBooth(stop.mapId, code, booth.chatBooth?.aliases, false, false, routeFrom, true);
    }
    openSheet(booth, target);
  }

  function startRoute(route: FieldSavedRoute, mode: RouteVisit['mode']) {
    if (!dayMapIds.has(route.mapId) || !route.stops.length || write.current || batchWriting.current) return;
    chooseTab('map');
    if (mode === 'live') {
      setTodoRouteSort({ mode: 'auto' });
      setRouteDraft(undefined);
      selectFieldMap(route.mapId);
      if (activity?.map.id !== route.mapId || !data) {
        setRouteVisit(undefined);
        setLoadingRoute(route);
        return;
      }
    }
    const visit = { route, mode, index: 0 };
    showRouteStop({ ...visit, index: nextRouteStop(visit, 0) });
  }

  useEffect(() => {
    if (tab !== 'map' || !loadingRoute || activity?.map.id !== loadingRoute.mapId || !data || busy || batchBusy) return;
    setLoadingRoute(undefined);
    const visit = { route: loadingRoute, mode: 'live' as const, index: 0 };
    showRouteStop({ ...visit, index: nextRouteStop(visit, 0) });
  }, [tab, loadingRoute, activity, data, busy, batchBusy]);

  function stepRoute(direction: -1 | 1) {
    if (!routeVisit || write.current || batchWriting.current) return;
    const index = stepLiveRouteIndex(
      routeVisit.route.stops,
      routeVisit.index,
      direction,
      routeLiveOptions(routeVisit.mode),
    );
    if (index === null) return;
    const previousStop = routeVisit.route.stops[routeVisit.index];
    const previousIndex = direction === 1 && routeVisit.index < index ? routeVisit.index : undefined;
    showRouteStop({ ...routeVisit, index, previousIndex }, undefined, previousStop);
  }

  function advanceRecordedVisit(visit: RouteVisit, recordedTask?: string) {
    const base = activeVisit.current;
    if (!base || base.route.id !== visit.route.id || base.mode !== visit.mode) return;
    const expectedStop = visit.route.stops[visit.index];
    const activeStop = base.route.stops[base.index];
    if (expectedStop && (!activeStop || activeStop.mapId !== expectedStop.mapId || activeStop.boothId !== expectedStop.boothId)) return;
    const next = { ...base, index: nextRouteStop(base, base.index + 1, recordedTask), previousIndex: base.index };
    // A late receipt advances the active route without reopening a drawer the user left.
    if (mapScope.current === 'map' && visibleSheet.current === sheet && navigationRevision.current === originNavigationRevision) {
      const previousStop = base.route.stops[base.index];
      showRouteStop(next, undefined, previousStop);
    } else setRouteVisit(next);
  }

  async function completeCurrentRouteStop() {
    if (accessLost || !routeVisit || !routeStop || (sheet && !routeOwnsDetail(sheet)) || write.current || batchWriting.current) return;
    if (activity?.map.id !== routeStop.mapId) return;
    if (routeVisit.mode === 'live' && routeBoothCode(routeStop)) {
      const group = routeGroup(routeStop);
      if (group && group.rows.some(row => !completeRouteTask(row))) {
        if (root.current?.querySelector('[data-purchase-input-unsaved]') ||
          group.rows.some(row => purchaseQueue.tasks.has(row.taskId) || states.get(row.taskId)?.provisional)) {
          setWriteError(t('routeCheckDraftFirst'));
          return;
        }
        if (!await quickBoothPurchase(group, 'purchased')) return;
      }
    }
    advanceRecordedVisit(routeVisit);
  }

  function stopRoute() {
    if (write.current || batchWriting.current) return;
    clearSheets();
    setLoadingRoute(undefined);
    setRouteVisit(undefined);
    setActiveBooth(undefined);
  }

  async function savePurchaseForRoute(command: PurchaseRecordCommand, draft?: PurchaseDraft) {
    const current = routeVisit && routeVisit.mode === 'live' && routeOwnsSheet && routeStop;
    const group = current ? routeGroup(current) : undefined;
    const belongs = Boolean(group?.rows.some(row => row.taskId === command.taskId));
    if (!await save(command, !belongs, false, draft) || !belongs || !routeVisit || !group) return;
    const remaining = group.rows.some(row => row.taskId !== command.taskId && !completeRouteTask(row));
    if (remaining && visitSheet) {
      if (sheet && visibleSheet.current === sheet) updateTopSheet(sheet, visitSheet);
      return;
    }
    advanceRecordedVisit(routeVisit, command.taskId);
  }

  const routeKeys = useRef({ step: stepRoute, complete: completeCurrentRouteStop });
  routeKeys.current = { step: stepRoute, complete: completeCurrentRouteStop };
  useEffect(() => {
    if (accessLost || !routeVisit || tab !== 'map' || eventMenuOpen || routeStyleOpen || (sheet && !routeOwnsSheet)) return;
    function keyDown(event: KeyboardEvent) {
      if (document.visibilityState === 'hidden' || document.querySelector('dialog[open], [data-field-sheet-subpanel], [data-field-sheet-stacked]')) return;
      handleLiveRouteKey(event, {
        assistantOpen: Boolean(copilotOpen),
        editable: event.target instanceof Element && Boolean(event.target.closest(fieldEditableTarget)),
      }, routeKeys.current);
    }
    window.addEventListener('keydown', keyDown);
    return () => window.removeEventListener('keydown', keyDown);
  }, [accessLost, routeVisit, tab, eventMenuOpen, routeStyleOpen, sheet, routeOwnsSheet, copilotOpen]);

  const canEditRouteStyle = Boolean(tab === 'map' && routeDisplayed && (routeVisit || (routeDraft && routeDraft.mapId === mapId)));
  const isDraftPreviewMode = Boolean(!routeVisit && !loadingRoute && routeDraft && routeDraft.mapId === mapId && routeDisplayed?.id === routeDraft.id);
  const capsuleMode: 'run' | 'draft' = isDraftPreviewMode ? 'draft' : 'run';
  const savedDisplayedRoute = routeDisplayed ? availableRoutes.find(item => item.id === routeDisplayed.id) : undefined;
  const displayedRouteRecord = routeDisplayed && routeDraft?.id === routeDisplayed.id
    ? routeDraft
    : (savedDisplayedRoute ?? routeDisplayed);
  const displayedIntrinsicStyle = useMemo(
    () => displayedRouteRecord ? resolveFieldRouteIntrinsicStyle(displayedRouteRecord, routeArrowStyle) : routeArrowStyle,
    [displayedRouteRecord, routeArrowStyle],
  );
  const displayedUsePersonalStyle = Boolean(displayedRouteRecord?.usePersonalStyle);
  const effectiveRouteArrowStyle = useMemo(
    () => resolveEffectiveFieldRouteStyle(displayedIntrinsicStyle, routeArrowStyle, displayedUsePersonalStyle),
    [displayedIntrinsicStyle, routeArrowStyle, displayedUsePersonalStyle],
  );
  const matchesPersonalDefaultStyle = isFieldRouteArrowStyleEqual(displayedIntrinsicStyle, routeArrowStyle);

  useEffect(() => {
    if (!canEditRouteStyle || eventMenuOpen || mapSearch || mapControlsHidden || (sheet && !baseMapDetailOpen)) {
      setRouteStyleOpen(false);
    }
  }, [canEditRouteStyle, eventMenuOpen, mapSearch, mapControlsHidden, sheet, baseMapDetailOpen]);

  useEffect(() => {
    setRouteStyleOpen(false);
    setRouteStyleNotice(undefined);
  }, [routeDisplayed?.id]);

  function handleRouteStyleOpenChange(nextOpen: boolean) {
    if (nextOpen) {
      setEventMenuOpen(false);
      setChromeHidden(false);
      setMapChromeHidden(false);
    }
    setRouteStyleOpen(nextOpen);
  }

  function patchDraftRouteStyle(patch: Partial<FieldRouteArrowStyle>) {
    updateRouteDraft(current => {
      const baseStyle = resolveFieldRouteIntrinsicStyle(current, routeArrowStyle);
      const nextStyle: FieldRouteArrowStyle = { ...baseStyle };
      for (const [key, val] of Object.entries(patch) as [keyof FieldRouteArrowStyle, FieldRouteArrowStyle[keyof FieldRouteArrowStyle]][]) {
        if ((key === 'startCapColor' || key === 'arrowHeadColor') && val === undefined) {
          delete nextStyle[key];
        } else if (val !== undefined) {
          (nextStyle as Record<string, unknown>)[key] = val;
        }
      }
      return {
        ...current,
        style: parseFieldRouteArrowStyle(nextStyle),
        stylePatch: undefined,
        styleOverride: undefined,
        styleReset: true,
      };
    });
  }

  function loadDraftPersonalDefaultStyle() {
    updateRouteDraft(current => ({
      ...current,
      style: parseFieldRouteArrowStyle(routeArrowStyle),
      stylePatch: undefined,
      styleOverride: undefined,
      styleReset: true,
    }));
  }

  async function toggleActiveRoutePersonalStyle(usePersonalStyle: boolean) {
    if (!routeDisplayed) return;
    if (routeDraft && routeDisplayed.id === routeDraft.id) {
      updateRouteDraft(current => ({ ...current, usePersonalStyle }));
      return;
    }
    setRouteStyleNotice(undefined);
    if (useCloudRoutes) {
      const ok = await cloudRoutes.togglePersonalStyle(routeDisplayed.id, usePersonalStyle);
      if (ok) pollerRef.current?.recordLocalMutation();
      if (mounted.current && !ok) {
        setRouteStyleNotice(t('routePersonalStyleSyncFailed'));
      }
      return;
    }
    if (!localRouteLibrary.setUsePersonalStyle(routeDisplayed.id, usePersonalStyle)) {
      setRouteStyleNotice(t('routePersonalStyleLocalFailed'));
    }
  }

  function editActiveDisplayedRoute() {
    if (!routeDisplayed) return;
    if (routeDraft && routeDisplayed.id === routeDraft.id) {
      setRouteVisit(undefined);
      clearSheets();
      setRouteError('');
      chooseTab('tasks');
      return;
    }
    editRoute(savedDisplayedRoute ?? routeDisplayed);
  }

  function openPersonalRouteSettings() {
    setSettingsSubpage('route-style');
    openSheet({ kind: 'settings' });
  }

  const activeRouteLiveOptions = routeVisit ? routeLiveOptions(routeVisit.mode) : undefined;
  const routeLiveIsComplete = Boolean(
    routeVisit?.mode === 'live'
      && activeRouteLiveOptions
      && liveRouteNavigableIndices(routeVisit.route.stops, activeRouteLiveOptions).length === 0,
  );
  useEffect(() => {
    if (!sheet && routeVisit?.mode === 'live' && routeLiveIsComplete && routeVisit.index < routeVisit.route.stops.length) {
      const finishedRoute = routeVisit.route;
      const endIndex = finishedRoute.stops.length;
      setRouteVisit(current => {
        if (!current || current.mode !== 'live' || current.route.id !== finishedRoute.id) return current;
        if (current.route === finishedRoute && current.index === endIndex) return current;
        return { ...current, route: finishedRoute, index: endIndex };
      });
    }
  }, [sheet, routeVisit, routeLiveIsComplete]);

  const { routeCollab } = model;
  const resolvedDisplayedRoute = routeDisplayed?.mapId === mapId
    ? (routeCollab
        ? routeCollab.resolvePreviewStops(routeDisplayed.id, routeDisplayed.mapId, routeDisplayed.stops)
        : { stops: routeDisplayed.stops, isRemotePreview: false })
    : undefined;
  const isRemoteRoutePreview = Boolean(resolvedDisplayedRoute?.isRemotePreview);
  const routeViewport = routeDisplayed?.mapId === mapId && resolvedDisplayedRoute ? (() => {
    const mode: RouteVisit['mode'] = routeVisit?.mode === 'live' ? 'live' : 'practice';
    let currentIndex = routeVisit?.index;
    let previousIndex = routeVisit?.previousIndex;
    if (resolvedDisplayedRoute.isRemotePreview && routeVisit) {
      const currentStopId = routeVisit.route.stops[routeVisit.index]?.boothId;
      const prevStopId = routeVisit.previousIndex !== undefined
        ? routeVisit.route.stops[routeVisit.previousIndex]?.boothId
        : undefined;
      const remappedCurrent = currentStopId
        ? resolvedDisplayedRoute.stops.findIndex(stop => stop.boothId === currentStopId)
        : -1;
      const remappedPrev = prevStopId
        ? resolvedDisplayedRoute.stops.findIndex(stop => stop.boothId === prevStopId)
        : -1;
      currentIndex = remappedCurrent >= 0 ? remappedCurrent : undefined;
      previousIndex = remappedPrev >= 0 ? remappedPrev : undefined;
    }
    const projected = projectFieldMapRoute(
      resolvedDisplayedRoute.stops,
      currentIndex,
      { ...routeLiveOptions(mode), previousIndex },
    );
    return {
      stops: projected.stops,
      currentIndex: projected.currentIndex,
      arrowStyle: effectiveRouteArrowStyle,
    };
  })() : undefined;

  const routeProgress = routeVisit
    ? formatRouteProgress(routeVisit.route.stops, routeVisit.index, routeVisit.mode, activeRouteLiveOptions)
    : undefined;
  const canStepRoutePrev = Boolean(
    routeVisit
      && activeRouteLiveOptions
      && stepLiveRouteIndex(routeVisit.route.stops, routeVisit.index, -1, activeRouteLiveOptions) !== null,
  );
  const canStepRouteNext = Boolean(
    routeVisit
      && activeRouteLiveOptions
      && stepLiveRouteIndex(routeVisit.route.stops, routeVisit.index, 1, activeRouteLiveOptions) !== null,
  );
  const routeNextIndex = routeVisit && activeRouteLiveOptions
    ? nextHighlightRouteStopIndex(routeVisit.route.stops, routeVisit.index, activeRouteLiveOptions)
    : undefined;
  const routeNextStop = routeNextIndex !== undefined ? routeVisit?.route.stops[routeNextIndex] : undefined;
  const routeNavPlacement = resolveFieldRouteNavPlacement({
    hasRouteVisit: Boolean(routeVisit),
    baseMapDetailOpen,
    mapSheetLevel: effectiveMapSheetLevel,
    routeNavLowCorner: preferences.map.routeNavLowCorner,
    routeNavMiddlePlacement: preferences.map.routeNavMiddlePlacement,
  });
  const locateRouteIndex = routeVisit
    ? routeVisit.mode === 'live' && activeRouteLiveOptions
      ? (() => {
          const next = firstLiveRouteIndex(routeVisit.route.stops, routeVisit.index, activeRouteLiveOptions);
          if (next < routeVisit.route.stops.length) return next;
          const first = firstLiveRouteIndex(routeVisit.route.stops, 0, activeRouteLiveOptions);
          return first < routeVisit.route.stops.length ? first : undefined;
        })()
      : routeStop ? routeVisit.index : undefined
    : undefined;
  const locateRouteStop = routeVisit && locateRouteIndex !== undefined ? routeVisit.route.stops[locateRouteIndex] : undefined;
  const locateRouteCode = locateRouteStop ? routeBoothCode(locateRouteStop) : undefined;
  const routeStopAlreadyOpen = Boolean(
    locateRouteStop
      && baseMapDetailOpen
      && baseEntry?.sheet.kind === 'booth'
      && baseEntry.sheet.routeVisit === routeVisit?.route.id
      && baseEntry.sheet.routeTarget?.boothId === locateRouteStop.boothId
      && activeBooth?.mapId === mapId
      && (!locateRouteCode || activeBooth.code === locateRouteCode),
  );
  const routeNavigation = routeVisit && <div className="live-field-route-navigation" role="group" aria-label={t('routeNavAria')} data-no-swipe>
    <button type="button" className="secondary" disabled={busy || batchBusy || !canStepRoutePrev}
      onClick={() => stepRoute(-1)}><ChevronLeft size={16} aria-hidden="true" />{t('routePrevBooth')}</button>
    <button type="button" className="secondary" disabled={busy || batchBusy || !canStepRouteNext}
      onClick={() => stepRoute(1)}>{t('routeNextBooth')}<ChevronRight size={16} aria-hidden="true" /></button>
  </div>;
  return {
    routeLiveOptions, showRouteStop, routeBoothSheet, activeRouteLiveOptions, routeNextStop, startRoute,
    stopRoute, routeNavigation, advanceRecordedVisit, savePurchaseForRoute, routeStopAlreadyOpen,
    locateRouteIndex, routeNavPlacement, canStepRoutePrev, canStepRouteNext, stepRoute, routeViewport, isRemoteRoutePreview,
    routeProgress, canEditRouteStyle, handleRouteStyleOpenChange, effectiveRouteArrowStyle, capsuleMode,
    displayedRouteRecord, displayedUsePersonalStyle, toggleActiveRoutePersonalStyle, editActiveDisplayedRoute,
    openPersonalRouteSettings, displayedIntrinsicStyle, matchesPersonalDefaultStyle,
    loadDraftPersonalDefaultStyle, patchDraftRouteStyle,
  };
}
