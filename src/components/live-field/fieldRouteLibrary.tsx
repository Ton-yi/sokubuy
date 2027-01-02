import { canonicalBoothCodeLookupKey } from '../../domain/booths.ts';
import { planDeferralListRoute } from '../../domain/route-auto-planner.ts';
import { fieldMapCanvasSize } from '../../lib/field-map-camera.ts';
import type { EventDeferralListConfig } from '../../lib/event-preferences.ts';
import { buildRouteBoothCoordsMap } from '../field-route/useFieldRouteLiveCollab.ts';
import { formatDeferralListDisplayName, getFieldV090Translator } from '../../i18n/field-v090-wave1.ts';
import type { DeferralRouteSelection } from '../field/DeferralRoutePanel.tsx';
import { deferralRouteName, readRouteOriginMap, useDayRoutes, useDeferralRouteCandidates, writeRouteOriginMap, type DeferralRouteSource } from './fieldDayRoutes.ts';
import type { PendingDeferralRoute } from './fieldPageShared.tsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { type CloudDemandTask } from '../../lib/cloud-demand.ts';
import { fieldBoothTodoKey, type FieldBoothTodo } from '../../lib/field-booth-todos.ts';
import { normalizeFieldChatBoothCode } from '../../lib/field-chat-booths.ts';
import type { FieldRouteStop } from '../../lib/field-route.ts';
import { firstLiveRouteIndex } from '../../lib/field-route-live.ts';
import type { useRouteNavigation } from './fieldRouteNavigation.tsx';
import { parseFieldRouteArrowStyle } from '../../lib/field-route-arrow-style.ts';
import { duplicateFieldRouteDraft, resolveFieldRouteIntrinsicStyle,
  type FieldRouteDraft, type FieldSavedRoute } from '../../lib/field-route-library.ts';
import { getFieldTranslator } from '../../i18n/field.ts';
import { type RouteVisit, type Sheet } from './fieldPageShared.tsx';
import type { FieldPagePorts } from './fieldPageShared.tsx';
import type { useBoothDirectory } from './boothDirectory.tsx';
import type { useFieldSessionState, useFieldMapChatState, useFieldViewportState } from './fieldPageState.tsx';
import type { useFieldDataRefresh } from './fieldDataRefresh.tsx';
import type { createSheetNavigation } from './fieldNavigation.tsx';

type FieldPageModels = Pick<FieldPagePorts, 'updates' | 'props' | 'routeUpdates' | 'deferralUpdates'> & {
  directory: ReturnType<typeof useBoothDirectory>;
  session: ReturnType<typeof useFieldSessionState>;
  mapChat: ReturnType<typeof useFieldMapChatState>;
  dayRoutes: ReturnType<typeof useDayRoutes>;
  sync: ReturnType<typeof useFieldDataRefresh>;
  viewportState: ReturnType<typeof useFieldViewportState>;
  sheetNavigation: ReturnType<typeof createSheetNavigation>;
};

export { useDayRoutes };

export function useRouteLibraryActions(
  model: Pick<FieldPageModels,
    'props' | 'session' | 'mapChat' | 'viewportState' | 'updates' | 'directory' | 'sync' | 'sheetNavigation' |
    'dayRoutes' | 'routeUpdates'>,
) {
  const { activity } = model.props;
  const { mapId, dayWithoutMap, sheet, sheetStack, setSheetStack, locale } = model.session;
  const t = getFieldTranslator(locale);
  const {
    routeDraftState, routeVisitState, loadingRoute, setNotice, setLoadingRoute, setRouteVisit,
    setRouteStyleOpen, setRouteStyleNotice, setRouteError, setEditingOriginalVisibility, setRouteDraft,
    routeArrowStyle, editingOriginalVisibility,
  } = model.mapChat;
  const { write, batchWriting, mounted } = model.viewportState;
  const { boothsById, displayedStates, boothQueue, pollerRef } = model.updates;
  const { boothUnits, joinedBooths, boothUnitsByCode } = model.directory;
  const { syncedPurchases, purchaseQueue, deferralRows } = model.sync;
  const { clearSheets, chooseTab, selectFieldMap } = model.sheetNavigation;
  const { cloudRoutesEnabled, dayMapIds, localRouteLibrary, dayMaps } = model.dayRoutes;
  const { cloudRoutes } = model.routeUpdates;

  const originStorageKey = 'stallrun.field-route-origin-list.v1:' + model.session.teamId + ':' + model.session.eventId;
  const origins = useMemo(() => readRouteOriginMap(originStorageKey), [originStorageKey]);
  function rememberRouteOrigin(routeId: string, listId?: string, stopIds?: readonly string[]) {
    if (listId) origins.set(routeId, stopIds ? { listId, stopIds: [...stopIds] } : { listId });
    else origins.delete(routeId);
    writeRouteOriginMap(originStorageKey, origins);
  }
  const originListKey = (routeId: string) => origins.get(routeId)?.listId;
  const originStopIds = (routeId: string) => origins.get(routeId)?.stopIds;

  const useCloudRoutes = cloudRoutesEnabled && !cloudRoutes.unavailable;
  const availableRoutes = useMemo(
    () => useCloudRoutes
      ? cloudRoutes.routes.filter(item => dayMapIds.has(item.mapId))
      : localRouteLibrary.routes,
    [useCloudRoutes, cloudRoutes.routes, dayMapIds, localRouteLibrary.routes],
  );
  const canManageRouteVisibility = useCloudRoutes ? cloudRoutes.canManageRouteVisibility : true;
  const canDeleteRoutes = useCloudRoutes ? cloudRoutes.canDeleteRoutes : true;
  const routeDraft = routeDraftState && dayMapIds.has(routeDraftState.mapId) ? routeDraftState : undefined;
  const liveSavedVisitRoute = routeVisitState?.mode === 'live'
    ? availableRoutes.find(item => item.id === routeVisitState.route.id)
    : undefined;
  const effectiveVisitState = useMemo((): RouteVisit | undefined => {
    if (!routeVisitState) return undefined;
    if (routeVisitState.mode === 'practice' && routeDraft && routeDraft.id === routeVisitState.route.id) {
      return { ...routeVisitState, route: routeDraft, index: Math.min(routeVisitState.index, routeDraft.stops.length) };
    }
    if (liveSavedVisitRoute) {
      const currentStop = routeVisitState.route.stops[routeVisitState.index];
      let nextIndex = Math.min(routeVisitState.index, liveSavedVisitRoute.stops.length);
      if (currentStop) {
        const matchedIndex = liveSavedVisitRoute.stops.findIndex(stop => stop.boothId === currentStop.boothId);
        if (matchedIndex >= 0) nextIndex = matchedIndex;
      }
      return { ...routeVisitState, route: liveSavedVisitRoute, index: nextIndex };
    }
    return routeVisitState;
  }, [routeVisitState, routeDraft, liveSavedVisitRoute]);
  const routeVisit = effectiveVisitState && effectiveVisitState.route.mapId === mapId && !dayWithoutMap ? effectiveVisitState : undefined;
  const activeVisit = useRef(routeVisit);
  activeVisit.current = routeVisit;
  const routeDisplayed = routeVisit?.route ?? loadingRoute ?? (routeDraft?.mapId === mapId ? routeDraft : undefined);
  const routeStop = routeVisit?.route.stops[routeVisit.index];
  const visitSheet = sheet?.kind === 'booth' ? sheet : sheet?.kind === 'task' ? sheet.backToBooth : undefined;
  function routeOwnsDetail(value?: Sheet) {
    const booth = value?.kind === 'booth' ? value : value?.kind === 'task' ? value.backToBooth : undefined;
    return Boolean(
      routeVisit
        && booth?.routeVisit === routeVisit.route.id
        && routeStop
        && booth?.routeTarget?.boothId === routeStop.boothId,
    );
  }
  const routeOwnsSheet = routeOwnsDetail(sheet);
  useEffect(() => {
    if (!routeVisit || routeVisit.mode !== 'live') return;
    const stopBoothIds = new Set(routeVisit.route.stops.map(stop => stop.boothId));
    const hasDetachedSheet = sheetStack.some(entry => {
      const booth = entry.sheet.kind === 'booth' ? entry.sheet : entry.sheet.kind === 'task' ? entry.sheet.backToBooth : undefined;
      return booth?.routeVisit === routeVisit.route.id && Boolean(booth.routeTarget && !stopBoothIds.has(booth.routeTarget.boothId));
    });
    if (!hasDetachedSheet) return;
    setSheetStack(stack => stack.map(entry => {
      if (entry.sheet.kind === 'booth' && entry.sheet.routeVisit === routeVisit.route.id
        && entry.sheet.routeTarget && !stopBoothIds.has(entry.sheet.routeTarget.boothId)) {
        return { ...entry, sheet: { ...entry.sheet, routeVisit: undefined } };
      }
      if (entry.sheet.kind === 'task' && entry.sheet.backToBooth?.routeVisit === routeVisit.route.id
        && entry.sheet.backToBooth.routeTarget && !stopBoothIds.has(entry.sheet.backToBooth.routeTarget.boothId)) {
        return { ...entry, sheet: { ...entry.sheet, backToBooth: { ...entry.sheet.backToBooth, routeVisit: undefined } } };
      }
      return entry;
    }));
    setNotice({ body: t('routeStopRemoved') });
  }, [routeVisit, sheetStack]);
  const routeGroups = useMemo(() => {
    const byMap = new Map<string, FieldBoothTodo[]>();
    const byStop = new Map<string, FieldBoothTodo>();
    for (const group of boothsById.values()) {
      const row = group.task;
      if (!row.eventMapId || row.boothIsMapped === false) continue;
      const groups = byMap.get(row.eventMapId) ?? [];
      groups.push(group);
      byMap.set(row.eventMapId, groups);
      byStop.set(`${row.eventMapId}/${row.eventBoothId}`, group);
    }
    return { byMap, byStop };
  }, [boothsById]);
  const routeUnitsById = useMemo(() => new Map([...boothUnits.values(), ...joinedBooths.values()].map(unit => [unit.id, unit])),
    [boothUnits, joinedBooths]);

  function routeGroup(stop: FieldRouteStop) {
    return routeGroups.byStop.get(`${stop.mapId}/${stop.boothId}`);
  }

  function routeBoothCode(stop: FieldRouteStop) {
    if (activity?.map.id === stop.mapId) return routeUnitsById.get(stop.boothId)?.code;
    return routeGroup(stop)?.task.boothCode ?? stop.boothCode;
  }

  function completeRouteTask(row: CloudDemandTask) {
    const state = displayedStates.get(row.taskId);
    const synced = syncedPurchases.get(row.taskId);
    const waitingForReceipt = synced && state && BigInt(state.version) < BigInt(synced.version);
    return (state?.executionStatus ?? row.executionStatus) === 'done' ||
      Boolean(purchaseQueue.tasks.get(row.taskId)?.pending || waitingForReceipt || (boothQueue.entries.has(fieldBoothTodoKey(row)) && !boothQueue.entries.get(fieldBoothTodoKey(row))?.rejected));
  }

  function routeSeed(id: string): FieldRouteStop[] {
    return (routeGroups.byMap.get(id) ?? []).filter(group => group.rows.some(row => !completeRouteTask(row) && !deferralRows.has(row.taskId)))
      .sort((a, b) => a.task.boothCode.localeCompare(b.task.boothCode, 'ja', { numeric: true }))
      .slice(0, 500)
      .map(({ task: row }) => ({ mapId: id, boothId: row.eventBoothId, boothCode: row.boothCode, visited: false }));
  }

  function resolveRouteBooth(value: string, id = routeDraft?.mapId): FieldRouteStop | undefined {
    const code = normalizeFieldChatBoothCode(value);
    const canonical = canonicalBoothCodeLookupKey(value);
    if (!id || (!code && !canonical)) return;
    const matchesCode = (candidate: string) =>
      (canonical !== '' && canonicalBoothCodeLookupKey(candidate) === canonical)
      || (code !== '' && normalizeFieldChatBoothCode(candidate) === code);
    const group = (routeGroups.byMap.get(id) ?? []).find(({ task: row }) =>
      [row.boothCode, ...(row.joinedBoothCodes ?? [])].some(matchesCode));
    if (group) return { mapId: id, boothId: group.task.eventBoothId, boothCode: group.task.boothCode, visited: false };
    if (activity?.map.id !== id) return;
    const unit = [...boothUnitsByCode.values()].find(item => matchesCode(item.code));
    return unit && { mapId: id, boothId: unit.id, boothCode: unit.code, visited: false };
  }

  function editRoute(existing?: FieldSavedRoute) {
    const id = existing?.mapId ?? (dayMapIds.has(mapId) ? mapId : dayMaps[0]?.id);
    if (!id || write.current || batchWriting.current || cloudRoutes.saving) return;
    setLoadingRoute(undefined);
    setRouteVisit(undefined);
    setRouteStyleOpen(false);
    setRouteStyleNotice(undefined);
    setRouteError('');
    clearSheets();
    chooseTab('tasks');
    selectFieldMap(id);
    if (existing) {
      const latest = availableRoutes.find(item => item.id === existing.id) ?? existing;
      const visibility = latest.visibility ?? 'shared';
      setEditingOriginalVisibility(visibility);
      setRouteDraft({
        ...latest,
        isNew: false,
        visibility,
        usePersonalStyle: Boolean(latest.usePersonalStyle),
        style: resolveFieldRouteIntrinsicStyle(latest, routeArrowStyle),
        stops: latest.stops.map(stop => ({ ...stop })),
      });
    } else {
      setEditingOriginalVisibility('shared');
      const created = useCloudRoutes
        ? cloudRoutes.createDraft(id, routeSeed(id))
        : {
            ...localRouteLibrary.createDraft(id, routeSeed(id)),
            isNew: true,
            visibility: 'shared' as const,
            usePersonalStyle: false,
            style: parseFieldRouteArrowStyle(routeArrowStyle),
          };
      setRouteDraft(created);
    }
  }

  function duplicateRoute(source: FieldSavedRoute) {
    const id = source.mapId;
    if (!dayMapIds.has(id) || write.current || batchWriting.current || cloudRoutes.saving) return;
    const desiredVisibility: 'shared' | 'private' = canManageRouteVisibility
      ? (source.visibility ?? 'shared')
      : 'shared';
    const duplicated = useCloudRoutes
      ? cloudRoutes.duplicateDraft(source, desiredVisibility)
      : duplicateFieldRouteDraft(
          source,
          availableRoutes.map(item => item.name),
          routeArrowStyle,
          desiredVisibility,
        );
    setLoadingRoute(undefined);
    setRouteVisit(undefined);
    setRouteStyleOpen(false);
    setRouteStyleNotice(undefined);
    setRouteError('');
    clearSheets();
    chooseTab('tasks');
    selectFieldMap(id);
    setEditingOriginalVisibility(duplicated.visibility ?? 'shared');
    setRouteDraft(duplicated);
    setNotice({ body: t('routeDuplicatedNotice', { name: duplicated.name }) });
  }

  function changeRouteHall(id: string) {
    if (!routeDraft || id === routeDraft.mapId || !dayMapIds.has(id) || cloudRoutes.saving) return;
    setRouteError('');
    setRouteVisit(undefined);
    rememberRouteOrigin(routeDraft.id, undefined);
    selectFieldMap(id);
    setRouteDraft({ ...routeDraft, mapId: id, stops: routeSeed(id) });
  }

  function updateRouteDraft(update: (current: FieldRouteDraft) => FieldRouteDraft) {
    if (cloudRoutes.saving) return;
    setRouteError('');
    setRouteDraft(current => current ? update(current) : current);
  }

  function addRouteStop(stop: FieldRouteStop) {
    if (routeDraft && routeDraft.stops.length >= 500) {
      setRouteError(t('routeMaxStops'));
      return;
    }
    updateRouteDraft(current => current.mapId !== stop.mapId || current.stops.some(item => item.boothId === stop.boothId) || current.stops.length >= 500
      ? current : { ...current, stops: [...current.stops, stop] });
  }

  async function saveRouteDraft() {
    if (!routeDraft || cloudRoutes.saving) return;
    if (!routeDraft.name.trim()) { setRouteError(t('routeNameRequired')); return; }
    if (!routeDraft.stops.length) { setRouteError(t('routeStopsRequired')); return; }
    if (routeDraft.stops.length > 500) {
      setRouteError(t('routeTooManyStops', { excess: routeDraft.stops.length - 500 }));
      return;
    }
    const desiredVisibility: 'shared' | 'private' = routeDraft.visibility ?? 'shared';
    if (routeDraft.isNew && !canManageRouteVisibility && desiredVisibility !== 'shared') {
      setRouteDraft(current => current ? { ...current, visibility: 'shared' } : current);
      setRouteError(t('routePrivateDisabled'));
      return;
    }
    if (!routeDraft.isNew && !canManageRouteVisibility && desiredVisibility !== editingOriginalVisibility) {
      setRouteDraft(current => current ? { ...current, visibility: editingOriginalVisibility } : current);
      setRouteError(t('routeVisibilityLocked'));
      return;
    }
    const normalizedDraft: FieldRouteDraft = {
      ...routeDraft,
      name: routeDraft.name.trim(),
      visibility: desiredVisibility,
      usePersonalStyle: Boolean(routeDraft.usePersonalStyle),
      style: resolveFieldRouteIntrinsicStyle(routeDraft, routeArrowStyle),
    };
    if (useCloudRoutes) {
      const result = await cloudRoutes.saveRoute(normalizedDraft);
      if (!mounted.current) return;
      if (!result.ok) {
        setRouteError(result.message);
        return;
      }
      pollerRef.current?.recordLocalMutation();
      setRouteDraft(undefined);
      setRouteVisit(undefined);
      setRouteError('');
      setNotice({ body: normalizedDraft.isNew ? t('routeCreatedNotice') : t('routeSavedNotice') });
      return;
    }
    if (!localRouteLibrary.save(normalizedDraft)) {
      setRouteError(t('routeLocalSaveFailed'));
      return;
    }
    setRouteDraft(undefined);
    setRouteVisit(undefined);
    setRouteError('');
  }

  async function deleteEditingRoute() {
    if (!routeDraft || routeDraft.isNew || !canDeleteRoutes || cloudRoutes.saving) return;
    const deletedName = routeDraft.name.trim() || t('routeUnnamed');
    if (useCloudRoutes) {
      const result = await cloudRoutes.deleteRoute(routeDraft.id, routeDraft.version);
      if (!mounted.current) return;
      if (!result.ok) {
        setRouteError(result.message);
        return;
      }
      pollerRef.current?.recordLocalMutation();
      setRouteDraft(undefined);
      setRouteVisit(undefined);
      setRouteError('');
      setNotice({ body: t('routeDeletedNotice', { name: deletedName }) });
      return;
    }
    if (!localRouteLibrary.remove(routeDraft.id)) {
      setRouteError(t('routeLocalDeleteFailed'));
      return;
    }
    setRouteDraft(undefined);
    setRouteVisit(undefined);
    setRouteError('');
    setNotice({ body: t('routeDeletedNotice', { name: deletedName }) });
  }
  return {
    routeOwnsDetail, routeGroup, routeBoothCode, completeRouteTask, routeVisit, activeVisit, routeStop,
    routeOwnsSheet, visitSheet, routeDisplayed, routeDraft, availableRoutes, updateRouteDraft, useCloudRoutes,
    editRoute, resolveRouteBooth, duplicateRoute, addRouteStop, routeGroups, changeRouteHall, saveRouteDraft,
    canManageRouteVisibility, canDeleteRoutes, deleteEditingRoute, originListKey, originStopIds, rememberRouteOrigin,
  };
}

export function useInitialLiveRoute(model: Pick<FieldPageModels, 'props' | 'session' | 'mapChat' | 'dayRoutes' | 'routeUpdates'> & {
  routeLibrary: ReturnType<typeof useRouteLibraryActions>;
  routes: Pick<ReturnType<typeof useRouteNavigation>, 'startRoute' | 'routeLiveOptions'>;
}) {
  const { initialProgress, location, mapsLoaded } = model.props;
  const { mapId, dayWithoutMap, tab, accessLost } = model.session;
  const { routeVisitState, loadingRoute, routeDraftState, setRouteVisit } = model.mapChat;
  const { dayMapIds } = model.dayRoutes;
  const { cloudRoutes } = model.routeUpdates;
  const { availableRoutes, useCloudRoutes } = model.routeLibrary;
  const { startRoute, routeLiveOptions } = model.routes;
  const [pending, setPending] = useState(() => initialProgress?.liveRouteId
    ? { id: initialProgress.liveRouteId, mapId, tab, hasSavedTab: Boolean(initialProgress.tab) } : null);
  const attempted = useRef(false);
  const cancelled = Boolean(accessLost || dayWithoutMap || location.view || location.taskId
    || pending?.mapId !== mapId || routeVisitState || loadingRoute || routeDraftState);
  // Until the directory arrives, useCloudRoutes is false and the local list is empty.
  // A failed offline request also isn't an authoritative empty route list.
  const routesLoaded = mapsLoaded && (!useCloudRoutes
    || (!cloudRoutes.loading && (cloudRoutes.ready || !cloudRoutes.error)));
  useEffect(() => {
    if (!pending || attempted.current || (!cancelled && !routesLoaded)) return;
    attempted.current = true;
    setPending(null);
    if (cancelled) return;
    const matched = availableRoutes.find(item => item.id === pending.id);
    if (!matched || !dayMapIds.has(matched.mapId) || !matched.stops.length) return;
    if (tab === 'map' || (!pending.hasSavedTab && tab === pending.tab)) {
      startRoute(matched, 'live');
    } else if (matched.mapId === mapId) {
      // Keep the visible tab and don't open the next stop's map sheet behind it.
      const index = firstLiveRouteIndex(matched.stops, 0, routeLiveOptions('live', undefined, matched));
      setRouteVisit({ route: matched, mode: 'live', index });
    }
  }, [pending, cancelled, routesLoaded, availableRoutes, dayMapIds, mapId, tab,
    startRoute, routeLiveOptions, setRouteVisit]);
  return cancelled ? null : pending?.id ?? null;
}

export function useDeferralRoutes(model: FieldPageModels & DeferralRouteSource & {
  routeLibrary: ReturnType<typeof useRouteLibraryActions>;
  routes: { startRoute: (route: FieldSavedRoute, mode: RouteVisit['mode']) => void };
}) {
  const { activity, mapError } = model.props;
  const { mapId, locale, setSelected } = model.session;
  const { selectedKind, inDeferred, deferralLists } = model.sync;
  const { pollerRef } = model.updates;
  const { localRouteLibrary } = model.dayRoutes;
  const { previousMapMark } = model.taskSearch;
  const { cloudRoutes } = model.routeUpdates;
  const { useCloudRoutes, availableRoutes, canManageRouteVisibility, rememberRouteOrigin, originListKey, routeDraft } = model.routeLibrary;
  const { setLoadingRoute, setRouteVisit, setRouteStyleOpen, setRouteError, setRouteDraft, setEditingOriginalVisibility,
    setNotice, routeArrowStyle } = model.mapChat;
  const { chooseTab, selectFieldMap, clearSheets } = model.sheetNavigation;
  const { startRoute } = model.routes;
  const t90 = getFieldV090Translator(locale);
  const list = inDeferred ? deferralLists.find(item => item.id === selectedKind) : undefined;
  const [panelId, setPanelId] = useState<string>();
  const [pending, setPending] = useState<PendingDeferralRoute>();
  const [panelError, setPanelError] = useState<string>();
  const saving = useRef(false);
  const candidates = useDeferralRouteCandidates(model, list);

  function dismiss() {
    if (saving.current) return;
    setPanelId(undefined);
    setPanelError(undefined);
    setPending(undefined);
  }

  async function generateRouteFromDeferralList(list: EventDeferralListConfig, selection: DeferralRouteSelection, action: 'preview' | 'start') {
    if (saving.current || cloudRoutes.saving) return;
    const id = selection.mapId;
    const eligible = candidates.byMap.get(id);
    if (!eligible?.length) { setPanelError(t90('deferredRouteNoneMapped')); return; }
    if (activity?.map.id !== id || mapId !== id) {
      setPending({ listId: list.id, selection, action });
      selectFieldMap(id);
      return;
    }
    setPending(undefined);
    const coords = buildRouteBoothCoordsMap(activity.map.units, model.directory.joinedBooths);
    const nodes = eligible.slice(0, 500).map(node => ({ ...node, ...coords.get(node.boothId) }));
    const last = previousMapMark?.mapId === id ? previousMapMark.code : undefined;
    const lastId = last && (model.directory.joinedBooths.get(last)?.id ?? model.directory.boothUnitsByCode.get(last)?.id);
    const startNode = selection.start === 'last_marked' && lastId ? coords.get(lastId) : undefined;
    const anchor = selection.start === 'last_marked' ? 'keep_first' : selection.start;
    const canvas = fieldMapCanvasSize(activity.background);
    const aspectRatio = canvas.height > 0 ? canvas.width / canvas.height : 1;
    const plan = planDeferralListRoute({ nodes, strategy: selection.strategy, mapId: id, anchor, startNode, aspectRatio });
    const stops = plan.orderedNodes.map(({ boothId, boothCode }) => ({ mapId: id, boothId, boothCode, visited: false }));
    const library = useCloudRoutes ? cloudRoutes : localRouteLibrary;
    const visibility = canManageRouteVisibility ? 'private' : 'shared';
    const draft: FieldRouteDraft = {
      ...library.createDraft(selection.mapId, stops), isNew: true,
      visibility,
      style: parseFieldRouteArrowStyle(routeArrowStyle), usePersonalStyle: false,
      name: deferralRouteName(formatDeferralListDisplayName(list, locale), availableRoutes),
    };
    rememberRouteOrigin(draft.id, list.id, stops.map(stop => stop.boothId));
    dismiss();
    setLoadingRoute(undefined);
    setRouteVisit(undefined);
    setRouteStyleOpen(false);
    setRouteError('');
    setSelected(null);
    clearSheets();
    chooseTab('tasks');
    setEditingOriginalVisibility(visibility);
    setRouteDraft(draft);
    if (action === 'preview') return;
    saving.current = true;
    try {
      let saved: FieldSavedRoute | undefined;
      if (useCloudRoutes) {
        const result = await cloudRoutes.saveRoute(draft);
        if (result.ok) {
          saved = result.route;
          pollerRef.current?.recordLocalMutation();
        }
      } else if (localRouteLibrary.save(draft)) saved = draft;
      if (!model.viewportState.mounted.current) return;
      if (!saved) throw new Error(t90('deferredRouteSaveFailed'));
      startRoute(saved, 'live');
      setNotice({ body: t90('deferredRouteStarted', { name: saved.name, count: saved.stops.length }) });
    } catch {
      if (!model.viewportState.mounted.current) return;
      setRouteError(t90('deferredRouteSaveFailed'));
      setNotice({ body: t90('deferredRouteSaveFailed') });
    } finally {
      saving.current = false;
    }
  }

  // Only the active hall has geometry. Resume with the latest filtered rows once its map arrives.
  useEffect(() => {
    if (!list || list.id !== panelId) { if (panelId) dismiss(); return; }
    if (!pending || pending.listId !== list.id) return;
    if (mapError && mapId === pending.selection.mapId) {
      setPending(undefined);
      setPanelError(mapError);
    } else if (activity?.map.id === pending.selection.mapId && mapId === pending.selection.mapId) {
      setPending(undefined);
      void generateRouteFromDeferralList(list, pending.selection, pending.action);
    }
  }, [list, panelId, pending, mapId, activity?.map.id, mapError]);

  function cancelDraft() {
    const origin = routeDraft?.isNew && originListKey(routeDraft.id);
    if (origin && routeDraft) {
      rememberRouteOrigin(routeDraft.id, undefined);
      if (deferralLists.some(item => item.id === origin)) model.session.setDeferred(origin);
    }
    setRouteDraft(undefined);
    setRouteVisit(undefined);
    setRouteError('');
  }
  return {
    list, ...candidates, open: Boolean(list && panelId === list.id), panelError, dismiss, cancelDraft,
    show: () => { setPanelError(undefined); setPanelId(selectedKind); },
    busy: Boolean(pending || cloudRoutes.saving), generateRouteFromDeferralList,
  };
}
