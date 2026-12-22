import { useCallback, useEffect, useMemo, useRef } from 'react';
import { type CloudDemandTask } from '../../lib/cloud-demand.ts';
import { displayDayHours } from '../../lib/event-calendar.ts';
import { fieldBoothTodoKey, type FieldBoothTodo } from '../../lib/field-booth-todos.ts';
import { normalizeFieldChatBoothCode } from '../../lib/field-chat-booths.ts';
import type { FieldRouteStop } from '../../lib/field-route.ts';
import { parseFieldRouteArrowStyle } from '../../lib/field-route-arrow-style.ts';
import { duplicateFieldRouteDraft, resolveFieldRouteIntrinsicStyle, useFieldRouteLibrary,
  type FieldRouteDraft, type FieldSavedRoute } from '../../lib/field-route-library.ts';
import { isAccountId } from '../../lib/team-members.ts';
import { operationId } from '../../lib/id.ts';
import { cloudConfig } from '../../lib/supabase.ts';
import { fieldFormatDayShort, getFieldTranslator } from '../../i18n/field.ts';
import { type RouteVisit, type Sheet } from './fieldPageShared.tsx';
import type { FieldPagePorts } from './fieldPageShared.tsx';
import type { useBoothDirectory } from './boothDirectory.tsx';
import type { useFieldSessionState, useFieldMapChatState, useFieldViewportState } from './fieldPageState.tsx';
import type { useFieldDataRefresh } from './fieldDataRefresh.tsx';
import type { createSheetNavigation } from './fieldNavigation.tsx';

type FieldPageModels = Pick<FieldPagePorts, 'updates' | 'props' | 'routeUpdates'> & {
  directory: ReturnType<typeof useBoothDirectory>;
  session: ReturnType<typeof useFieldSessionState>;
  mapChat: ReturnType<typeof useFieldMapChatState>;
  dayRoutes: ReturnType<typeof useDayRoutes>;
  sync: ReturnType<typeof useFieldDataRefresh>;
  viewportState: ReturnType<typeof useFieldViewportState>;
  sheetNavigation: ReturnType<typeof createSheetNavigation>;
};

export function useDayRoutes(
  model: Pick<FieldPageModels, 'props' | 'session' | 'mapChat' | 'updates' | 'directory'>,
) {
  const { eventDays, eventDayHours, maps, activity, userId, mapsLoaded } = model.props;
  const { markOpen, mapId, accessLost, teamId, eventId, setSheetStack, locale } = model.session;
  const t = getFieldTranslator(locale);
  const {
    routeVisitState, loadingRoute, routeDraftState, setLoadingRoute, setRouteVisit, setRouteStyleOpen,
    setRouteStyleNotice, setNotice, setRouteDraft, setEditingOriginalVisibility, setRouteError,
  } = model.mapChat;
  const { selectedDay, rows, activeMap } = model.updates;
  const { markHalls, chatBooths } = model.directory;

  const dayIndex = selectedDay ? eventDays?.indexOf(selectedDay) ?? -1 : -1;
  const dayName = dayIndex >= 0 ? fieldFormatDayShort(dayIndex, locale) : undefined;
  const dayHoursLabel = displayDayHours(eventDayHours?.find(hours => hours.date === selectedDay));
  const dayMaps = useMemo(() => selectedDay ? maps.filter(map => map.event_day === selectedDay) : maps, [selectedDay, maps]);
  const dayMarkHalls = useMemo(() => markHalls.filter(hall => hall.eventDay === selectedDay), [markHalls, selectedDay]);
  const markHallOptions = useMemo(() => [...new Map(dayMarkHalls.map(hall => [hall.id, hall])).values()], [dayMarkHalls]);
  const markBoothOptions = useMemo(() => {
    if (!markOpen) return [];
    const hallByMap = new Map(dayMarkHalls.map(hall => [hall.mapId, hall]));
    return chatBooths.entries.flatMap(booth => {
      const hall = booth.mapId && hallByMap.get(booth.mapId);
      return hall && booth.boothId ? [{ id: booth.boothId, code: booth.code, hallId: hall.id, mapId: hall.mapId,
        hasTasks: Boolean(booth.groupId), name: booth.boothName, aliases: booth.aliases }] : [];
    });
  }, [chatBooths.entries, dayMarkHalls, markOpen]);
  const selectableDays = eventDays?.filter(day => maps.some(map => map.event_day === day)
    || rows.some(row => row.eventDay === day)) ?? [];
  const dayMapIds = useMemo(() => new Set(dayMaps.map(map => map.id)), [dayMaps]);
  const dayRows = useMemo(() => rows.filter(row => {
    if (selectedDay) return row.eventDay === selectedDay || (row.eventDay == null && (dayMapIds.has(row.eventMapId) || row.eventMapId === mapId));
    if (activeMap || activity?.eventDay === null) return row.eventDay == null;
    return row.eventMapId === mapId;
  }), [rows, selectedDay, dayMapIds, mapId, activeMap, activity?.eventDay]);
  const projectRef = cloudConfig.status === 'configured' ? cloudConfig.projectRef : 'local';
  const cloudRoutesEnabled = !accessLost && isAccountId(userId) && mapsLoaded;
  const localRouteLibrary = useFieldRouteLibrary({ teamId, eventId, userId, eventDay: selectedDay }, dayMaps);
  const activeCloudRouteId = routeVisitState?.mode === 'live'
    ? routeVisitState.route.id
    : loadingRoute?.id ?? (!routeDraftState?.isNew ? routeDraftState?.id : undefined);
  const handleCloudRouteVanished = useCallback((vanishedId: string) => {
    const liveVanished = (routeVisitState?.mode === 'live' && routeVisitState.route.id === vanishedId)
      || loadingRoute?.id === vanishedId;
    if (liveVanished) {
      setSheetStack(stack => stack.map(entry => {
        if (entry.sheet.kind === 'booth' && entry.sheet.routeVisit === vanishedId) {
          return { ...entry, sheet: { ...entry.sheet, routeVisit: undefined } };
        }
        if (entry.sheet.kind === 'task' && entry.sheet.backToBooth?.routeVisit === vanishedId) {
          return { ...entry, sheet: { ...entry.sheet, backToBooth: { ...entry.sheet.backToBooth, routeVisit: undefined } } };
        }
        return entry;
      }));
      setLoadingRoute(current => current?.id === vanishedId ? undefined : current);
      setRouteVisit(current => current?.mode === 'live' && current.route.id === vanishedId ? undefined : current);
      setRouteStyleOpen(false);
      setRouteStyleNotice(undefined);
      setNotice({ body: t('routeVanishedLive') });
    }
    if (routeDraftState?.id === vanishedId && !routeDraftState.isNew) {
      const detachedId = operationId();
      setRouteDraft(current => current && current.id === vanishedId && !current.isNew
        ? { ...current, id: detachedId, isNew: true, version: undefined, ownerUserId: userId }
        : current);
      setRouteVisit(current => current?.mode === 'practice' && current.route.id === vanishedId
        ? { ...current, route: { ...current.route, id: detachedId, version: undefined } }
        : current);
      setEditingOriginalVisibility('shared');
      setRouteError(t('routeVanishedDraftError'));
      if (!liveVanished) {
        setNotice({ body: t('routeVanishedDraftNotice') });
      }
    }
  }, [loadingRoute?.id, routeDraftState?.id, routeDraftState?.isNew, routeVisitState, userId, t]);
  const handleCloudRouteAccessDenied = useCallback(() => {
    setSheetStack(stack => stack.map(entry => {
      if (entry.sheet.kind === 'booth' && entry.sheet.routeVisit) {
        return { ...entry, sheet: { ...entry.sheet, routeVisit: undefined } };
      }
      if (entry.sheet.kind === 'task' && entry.sheet.backToBooth?.routeVisit) {
        return { ...entry, sheet: { ...entry.sheet, backToBooth: { ...entry.sheet.backToBooth, routeVisit: undefined } } };
      }
      return entry;
    }));
    const hadActiveRoute = Boolean(routeVisitState || loadingRoute || routeDraftState);
    setLoadingRoute(undefined);
    setRouteVisit(undefined);
    setRouteDraft(undefined);
    setRouteStyleOpen(false);
    setRouteStyleNotice(undefined);
    setRouteError('');
    if (hadActiveRoute) {
      setNotice({ body: t('routeAccessChanged') });
    }
  }, [loadingRoute, routeDraftState, routeVisitState, t]);
  return {
    projectRef, dayMapIds, activeCloudRouteId, handleCloudRouteVanished, handleCloudRouteAccessDenied,
    cloudRoutesEnabled, localRouteLibrary, dayMaps, dayRows, markHallOptions, dayMarkHalls, dayName,
    selectableDays, dayHoursLabel, markBoothOptions,
  };
}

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
    if (!id || !code) return;
    const group = (routeGroups.byMap.get(id) ?? []).find(({ task: row }) =>
      [row.boothCode, ...(row.joinedBoothCodes ?? [])].some(item => normalizeFieldChatBoothCode(item) === code));
    if (group) return { mapId: id, boothId: group.task.eventBoothId, boothCode: group.task.boothCode, visited: false };
    if (activity?.map.id !== id) return;
    const unit = [...boothUnitsByCode.values()].find(item => normalizeFieldChatBoothCode(item.code) === code);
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
    canManageRouteVisibility, canDeleteRoutes, deleteEditingRoute,
  };
}
