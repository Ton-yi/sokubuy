import { useCallback, useMemo } from 'react';
import type { DeferralRouteBoothNode } from '../../domain/route-auto-planner.ts';
import { fieldTokyoDateTime, type FieldDeferral } from '../../lib/field-deferrals.ts';
import type { EventDeferralListConfig } from '../../lib/event-preferences.ts';
import type { DeferralRouteMap } from '../field/DeferralRoutePanel.tsx';
import { displayDayHours } from '../../lib/event-calendar.ts';
import type { FieldBoothTodo } from '../../lib/field-booth-todos.ts';
import { useFieldRouteLibrary, type FieldSavedRoute } from '../../lib/field-route-library.ts';
import { isAccountId } from '../../lib/team-members.ts';
import { operationId } from '../../lib/id.ts';
import { cloudConfig } from '../../lib/supabase.ts';
import { fieldFormatDayShort, getFieldTranslator } from '../../i18n/field.ts';
import type { FieldPagePorts } from './fieldPageShared.tsx';
import type { useBoothDirectory } from './boothDirectory.tsx';
import type { useFieldSessionState, useFieldMapChatState } from './fieldPageState.tsx';
import type { useFieldDataRefresh } from './fieldDataRefresh.tsx';

type FieldPageModels = Pick<FieldPagePorts, 'updates' | 'props' | 'deferralUpdates'> & {
  directory: ReturnType<typeof useBoothDirectory>;
  session: ReturnType<typeof useFieldSessionState>;
  mapChat: ReturnType<typeof useFieldMapChatState>;
  dayRoutes: ReturnType<typeof useDayRoutes>;
  sync: ReturnType<typeof useFieldDataRefresh>;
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

export function deferralRouteName(listName: string, routes: readonly FieldSavedRoute[]) {
  const base = listName + ' ' + fieldTokyoDateTime(Date.now()).time;
  const names = new Set(routes.map(route => route.name.trim()));
  for (let index = 1; ; index++) {
    const suffix = index === 1 ? '' : ' ' + index;
    const name = Array.from(base).slice(0, 80 - suffix.length).join('') + suffix;
    if (!names.has(name)) return name;
  }
}

export type DeferralRouteSource = {
  list: { visibleBooths: readonly FieldBoothTodo[] };
  taskSearch: { previousMapMark?: { mapId: string; code: string }; shownReminders: readonly FieldDeferral[] };
};

export function useDeferralRouteCandidates(
  model: Pick<FieldPageModels, 'dayRoutes' | 'updates' | 'session' | 'sync' | 'deferralUpdates'> & DeferralRouteSource,
  list?: EventDeferralListConfig,
) {
  const { formatBoothCode } = model.session;
  const { deferralRows } = model.sync;
  const { selectedDay } = model.updates;
  const { dayMaps, dayMapIds } = model.dayRoutes;
  const { previousMapMark, shownReminders } = model.taskSearch;
  const { now } = model.deferralUpdates.deferrals;
  return useMemo(() => {
    const byMap = new Map<string, DeferralRouteBoothNode[]>();
    let unmappedCount = 0, otherDayCount = 0, mappedCount = 0, dueCount = 0;
    if (list) {
      for (const reminder of shownReminders) {
        if (Date.parse(reminder.dueAt) <= now) dueCount++;
        if (reminder.eventDay !== selectedDay) otherDayCount++;
        else unmappedCount++;
      }
      for (const { task } of model.list.visibleBooths) {
        const reminder = deferralRows.get(task.taskId);
        if (!reminder || reminder.deferralKind !== list.id) continue;
        if (Date.parse(reminder.dueAt) <= now) dueCount++;
        if (task.eventDay && task.eventDay !== selectedDay) { otherDayCount++; continue; }
        const id = task.eventMapId;
        if (!id || !dayMapIds.has(id) || task.boothIsMapped === false) { unmappedCount++; continue; }
        const nodes = byMap.get(id) ?? [];
        nodes.push({ mapId: id, boothId: task.eventBoothId, boothCode: task.boothCode, dueAt: reminder.dueAt });
        byMap.set(id, nodes);
        mappedCount++;
      }
    }
    const maps: DeferralRouteMap[] = [];
    for (const map of dayMaps) {
      const nodes = byMap.get(map.id);
      if (!nodes) continue;
      nodes.sort((a, b) => Date.parse(String(a.dueAt)) - Date.parse(String(b.dueAt)));
      maps.push({
        mapId: map.id, name: map.name || map.hall?.name || map.id,
        count: nodes.length, earliestDueAt: nodes[0].dueAt,
        lastMarkedBoothCode: previousMapMark?.mapId === map.id ? formatBoothCode(previousMapMark.code) : undefined,
      });
    }
    return { byMap, maps, unmappedCount, otherDayCount, mappedCount, dueCount };
  }, [list, model.list.visibleBooths, deferralRows, selectedDay, dayMapIds, dayMaps, previousMapMark, shownReminders, formatBoothCode, now]);
}

export interface RouteOriginRecord { listId: string; stopIds?: string[] }

export function readRouteOriginMap(storageKey: string): Map<string, RouteOriginRecord> {
  const index = new Map<string, RouteOriginRecord>();
  try {
    const entries = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
    for (const [key, value] of Object.entries(entries)) {
      if (typeof value === 'string' && value.trim()) {
        index.set(key, { listId: value });
      } else if (value && typeof value === 'object' && !Array.isArray(value)) {
        const rec = value as { listId?: unknown; stopIds?: unknown };
        if (typeof rec.listId === 'string' && rec.listId.trim()) {
          const stopIds = Array.isArray(rec.stopIds)
            ? rec.stopIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
            : undefined;
          index.set(key, stopIds ? { listId: rec.listId, stopIds } : { listId: rec.listId });
        }
      }
    }
  } catch { /* Storage may be unavailable. Keep this session's index. */ }
  return index;
}

export function writeRouteOriginMap(storageKey: string, index: Map<string, RouteOriginRecord>): void {
  try { localStorage.setItem(storageKey, JSON.stringify(Object.fromEntries(index))); }
  catch { /* The live route can still use the in-memory origin. */ }
}
