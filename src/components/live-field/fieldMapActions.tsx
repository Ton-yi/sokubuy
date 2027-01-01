import { canonicalBoothCodeLookupKey } from '../../domain/booths.ts';
import { useCallback, useMemo } from 'react';
import { type CloudDemandTask } from '../../lib/cloud-demand.ts';
import { type FieldGesture } from '../../lib/field-preferences.ts';
import { fieldBoothTodoKey, type FieldBoothTodo } from '../../lib/field-booth-todos.ts';
import { fieldChatBoothKey, type FieldChatBooth } from '../../lib/field-chat-booths.ts';
import type { FieldChatMessage } from '../../lib/field-chat.ts';
import { resolveFieldMapHighlight, type FieldMapBoothAction, type FieldMapHighlightRule } from '../../lib/field-map-preferences.ts';
import { type FieldLocationMark, type FieldMarkTarget } from '../../lib/field-marks.ts';
import { expandFieldMarkCommand, type FieldMarkCommand } from '../../lib/field-mark-commands.ts';
import type { FieldRouteStop } from '../../lib/field-route.ts';
import { isLiveRouteStopSkipped } from '../../lib/field-route-live.ts';
import type { FieldMapSearchFilterContext } from '../../lib/field-map-search.ts';
import { getFieldTranslator } from '../../i18n/field.ts';
import { type FieldMarkSelection } from '../FieldMarkPanel.tsx';
import { type Sheet } from './fieldPageShared.tsx';
import type { FieldPagePorts } from './fieldPageShared.tsx';
import type { useFieldViewportState, useFieldSessionState, useFieldMapChatState } from './fieldPageState.tsx';
import type { createSheetNavigation } from './fieldNavigation.tsx';
import type { useBoothDirectory, useDayRosterState } from './boothDirectory.tsx';
import type { useRouteLibraryActions, useDayRoutes } from './fieldRouteLibrary.tsx';
import type { useRouteNavigation } from './fieldRouteNavigation.tsx';
import type { useFieldTaskSearch, useFieldListSummary } from './fieldComparison.tsx';
import type { useFieldDataRefresh } from './fieldDataRefresh.tsx';

type FieldPageModels = Pick<FieldPagePorts, 'focus' | 'props' | 'updates' | 'routeUpdates' | 'markUpdates'> & {
  viewportState: ReturnType<typeof useFieldViewportState>;
  session: ReturnType<typeof useFieldSessionState>;
  sheetNavigation: ReturnType<typeof createSheetNavigation>;
  directory: ReturnType<typeof useBoothDirectory>;
  routeLibrary: ReturnType<typeof useRouteLibraryActions>;
  routes: ReturnType<typeof useRouteNavigation>;
  mapChat: ReturnType<typeof useFieldMapChatState>;
  chatActions: ReturnType<typeof createFieldChatActions>;
  roster: ReturnType<typeof useDayRosterState>;
  taskSearch: ReturnType<typeof useFieldTaskSearch>;
  sync: ReturnType<typeof useFieldDataRefresh>;
  list: ReturnType<typeof useFieldListSummary>;
  dayRoutes: ReturnType<typeof useDayRoutes>;
  mapActions: ReturnType<typeof useFieldMapActions>;
};

export function createFieldChatActions(
  model: Pick<FieldPageModels,
    'props' | 'session' | 'mapChat' | 'viewportState' | 'updates' | 'directory' | 'focus' | 'sheetNavigation' |
    'routeUpdates' | 'routeLibrary' | 'routes'>,
) {
  const { onMapChange, activity, userId, maps } = model.props;
  const { setDayWithoutMap, mapId, eventId, tab, locale } = model.session;
  const t = getFieldTranslator(locale);
  const { setBoothMentions, setNotice, setFocusedTodoBooth } = model.mapChat;
  const { write, batchWriting } = model.viewportState;
  const { selectedDay, tasksById, mapsById } = model.updates;
  const { chatBooths } = model.directory;
  const { focusMapBooth } = model.focus;
  const { openSheet, clearSheets, chooseTab } = model.sheetNavigation;
  const { cloudRoutes } = model.routeUpdates;
  const { routeVisit, routeBoothCode, routeDraft, resolveRouteBooth } = model.routeLibrary;
  const { routeLiveOptions, showRouteStop, routeBoothSheet } = model.routes;

  function openMapBooth(booth: FieldChatBooth, target: HTMLElement | SVGElement) {
    if (write.current || batchWriting.current) return;
    if (booth.mapId) {
      setDayWithoutMap(undefined);
      focusMapBooth(booth.mapId, booth.code, booth.aliases, false, false, undefined, true);
      if (booth.mapId !== mapId) onMapChange(booth.mapId);
    }
    openSheet({ kind: 'booth', code: booth.code, chatBooth: booth }, target);
  }

  function mapBoothEntry(code: string) {
    return chatBooths.byKey.get(fieldChatBoothKey({ code, mapId, eventDay: selectedDay,
      hallName: activity?.hallName ?? '', status: 'empty' }));
  }

  function openMapCell(code: string, target: SVGElement) {
    if (routeVisit) {
      const liveOpts = routeLiveOptions(routeVisit.mode);
      const index = routeVisit.route.stops.findIndex((stop, stopIndex) =>
        routeBoothCode(stop) === code
          && (routeVisit.mode !== 'live' || !isLiveRouteStopSkipped(stop, stopIndex, liveOpts)));
      if (index >= 0) showRouteStop({ ...routeVisit, index }, target);
      return;
    }
    if (routeDraft) {
      if (cloudRoutes.saving) return;
      const stop = resolveRouteBooth(code);
      if (stop) {
        focusMapBooth(stop.mapId, stop.boothCode, undefined, false, false, undefined, true);
        openSheet({ ...routeBoothSheet(stop), routePick: stop }, target);
      }
      return;
    }
    const booth = mapBoothEntry(code);
    if (booth) openMapBooth(booth, target);
  }

  function resolveBoothReference(id: string) {
    const row = tasksById.get(id);
    return row ? chatBooths.byGroup.get(fieldBoothTodoKey(row)) : undefined;
  }

  function rememberBoothMentions(messages: readonly FieldChatMessage[], eventDay?: string | null) {
    const incoming = messages.filter(message => message.authorId !== userId &&
      (message.body || (message.referenceKind === 'booth' && message.taskId)));
    if (!incoming.length) return;
    setBoothMentions(previous => {
      const next = new Map([...previous].filter(([, mention]) => mention.eventId === eventId));
      for (const message of incoming) next.set(message.id, { eventId, eventDay, body: message.body,
        taskId: message.referenceKind === 'booth' ? message.taskId : null });
      return new Map([...next].slice(-250));
    });
  }

  function openChatBooth(booth: FieldChatBooth, gesture: FieldGesture, target?: HTMLElement) {
    if (write.current || batchWriting.current) return;
    const entry = chatBooths.byKey.get(fieldChatBoothKey(booth))
      ?? (booth.mapId && mapsById.has(booth.mapId) ? booth : undefined);
    if (!entry) return;
    if (gesture === 'hold') {
      openSheet({ kind: 'booth', code: entry.code, chatBooth: entry }, target);
      return;
    }
    const mapped = entry.mapId && (mapsById.has(entry.mapId) || entry.mapId === activity?.map.id) ? entry.mapId : undefined;
    if (gesture === 'double') {
      if (!mapped) { setNotice({ body: t('errBoothNoMapPosition', { code: model.session.formatBoothCode(entry.code) }) }); return; }
      clearSheets();
      chooseTab('map');
      setNotice(undefined);
      setDayWithoutMap(undefined);
      focusMapBooth(mapped, entry.code, entry.aliases, tab !== 'map', false, undefined, true);
      if (mapped !== mapId) onMapChange(mapped);
      return;
    }
    clearSheets();
    chooseTab('tasks');
    model.session.setDeferred(false);
    setNotice(undefined);
    const targetMapId = mapped ?? maps.find(map => (map.event_day ?? null) === entry.eventDay)?.id;
    setDayWithoutMap(targetMapId ? undefined : entry.eventDay ?? undefined);
    if (targetMapId && targetMapId !== mapId) onMapChange(targetMapId);
    setFocusedTodoBooth(entry);
  }

  function openTask(id: string, focusCommentId?: string, referenceKind?: 'booth') {
    if (write.current) return;
    const row = tasksById.get(id);
    if (!row) { setNotice({ body: t('errTaskNotFound') }); return; }
    const targetMap = maps.find(map => map.id === row.eventMapId) ?? maps.find(map => map.event_day === row.eventDay);
    if (targetMap) {
      setDayWithoutMap(undefined);
      if (targetMap.id !== mapId) onMapChange(targetMap.id);
    } else if (row.eventDay) setDayWithoutMap(row.eventDay);
    openSheet(referenceKind === 'booth' ? { kind: 'booth', code: row.boothCode, groupId: fieldBoothTodoKey(row) }
      : { kind: 'task', id, intent: 'detail', focusCommentId });
  }
  return {
    mapBoothEntry, openChatBooth, resolveBoothReference, openMapBooth, openTask, openMapCell,
    rememberBoothMentions,
  };
}

export function useFieldMapActions(
  model: Pick<FieldPageModels,
    'props' | 'session' | 'mapChat' | 'viewportState' | 'updates' | 'directory' | 'markUpdates' | 'roster' |
    'sync' | 'focus' | 'sheetNavigation' | 'dayRoutes' | 'routeLibrary' | 'routes' | 'taskSearch' | 'list' |
    'chatActions'>,
) {
  const { onMapChange } = model.props;
  const { mapId, preferences, setDayWithoutMap, sheet, eventId, tab, locale } = model.session;
  const t = getFieldTranslator(locale);
  const {
    activeBooth, setSharedTask, setReminderRoom, setRequestedMessage, setSharedDraft, setLastTaskMark,
    setNotice, setActiveBooth, setMapResetRevision, setFocusedComparisonBooth,
  } = model.mapChat;
  const { write, batchWriting, mounted } = model.viewportState;
  const { displayedStates, mapsById, fieldMarks, selectedDay, pollerRef, boothsById } = model.updates;
  const { joinedBooths, boothUnitsByCode, rowsByBooth, chatBooths, markHalls } = model.directory;
  const { mapMarks } = model.markUpdates;
  const { mentionedBooths } = model.roster;
  const { allDeferrals } = model.sync;
  const { focusMapBooth } = model.focus;
  const { clearSheets, chooseTab, closeSheet, openSheet } = model.sheetNavigation;
  const { markHallOptions, dayMarkHalls } = model.dayRoutes;
  const { routeBoothCode, routeVisit, routeStop, routeDisplayed } = model.routeLibrary;
  const { activeRouteLiveOptions, routeNextStop } = model.routes;
  const { markedByTeammates, previousMapMark, matchedMapBoothCodes, mapFilterActive } = model.taskSearch;
  const mapBoothTone = useCallback((code: string) =>
    mapFilterActive && !matchedMapBoothCodes.has(canonicalBoothCodeLookupKey(code)) ? 'filter-dimmed' : 'empty',
  [mapFilterActive, matchedMapBoothCodes]);
  const { priorityMode } = model.list;
  const { mapBoothEntry, openChatBooth } = model.chatActions;

  function mapBoothIds(code: string) {
    const joined = joinedBooths.get(code);
    if (joined) return joined.halves.map(unit => unit.id);
    const unit = boothUnitsByCode.get(code);
    return unit ? [unit.id] : [];
  }

  function mapHighlight(code: string) {
    const active = new Set<FieldMapHighlightRule>();
    const booth = mapBoothEntry(code);
    const ids = mapBoothIds(code);
    const aliases = booth?.aliases ?? [];
    const matches = (value?: { mapId: string; code: string; aliases?: readonly string[] }) => value?.mapId === mapId &&
      (value.code === code || aliases.includes(value.code) || value.aliases?.includes(code));
    const matchesRouteStop = (stop?: FieldRouteStop) => {
      if (!stop || stop.mapId !== mapId) return false;
      const stopCode = routeBoothCode(stop);
      if (stopCode && (stopCode === code || aliases.includes(stopCode))) return true;
      return ids.includes(stop.boothId);
    };
    if ((booth && mentionedBooths.has(fieldChatBoothKey(booth))) || ids.some(id => markedByTeammates.has(id))) active.add('teammate');
    if (matches(activeBooth)) active.add('focused');
    if (routeVisit && routeStop && activeRouteLiveOptions
      && !(routeVisit.mode === 'live' && isLiveRouteStopSkipped(routeStop, routeVisit.index, activeRouteLiveOptions))
      && matchesRouteStop(routeStop)) {
      active.add('route-current');
    }
    if (matches(previousMapMark)) active.add('previous');
    if (routeVisit && routeNextStop && matchesRouteStop(routeNextStop)) active.add('route-next');
    const demands = rowsByBooth.get(code);
    if (demands?.length) {
      const pending = demands.filter(row => (displayedStates.get(row.taskId)?.executionStatus ?? row.executionStatus) !== 'done');
      if (demands.some(row => allDeferrals.has(row.taskId))) active.add('deferred');
      if (pending.length) {
        active.add('incomplete');
        if (priorityMode !== 'off') for (const { priority } of pending) {
          active.add(priority === 'must' ? 'high' : priority === 'casual' ? 'low' : priority);
        }
      } else active.add('completed');
    }
    const highlight = resolveFieldMapHighlight(preferences.map, active);
    return highlight ? highlight.color + Math.round(highlight.opacity * 255).toString(16).padStart(2, '0') : undefined;
  }

  const boothForMapSearchGroup = useCallback(
    (group: FieldBoothTodo) => chatBooths.byGroup.get(group.id),
    [chatBooths.byGroup],
  );
  const mapSearchHasRoute = Boolean(routeDisplayed && routeDisplayed.stops.length > 0);
  const mapSearchFilterContext = useMemo<FieldMapSearchFilterContext>(() => {
    const markedBoothIds = new Set(mapMarks.marks.map(mark => mark.boothId));
    const routeStopIds = new Set<string>();
    const routeStopCodes = new Set<string>();
    if (routeDisplayed) {
      for (const stop of routeDisplayed.stops) {
        if (stop.boothId) routeStopIds.add(`${stop.mapId}:${stop.boothId}`);
        const stopCode = stop.mapId === mapId ? routeBoothCode(stop) : stop.boothCode;
        if (stopCode) routeStopCodes.add(`${stop.mapId}:${stopCode}`);
      }
    }
    const matchesMarkedBooth = (booth?: FieldChatBooth) => {
      if (!booth) return false;
      if (mentionedBooths.has(fieldChatBoothKey(booth))) return true;
      if (booth.mapId === mapId) {
        const joined = joinedBooths.get(booth.code);
        const ids = joined ? joined.halves.map(unit => unit.id)
          : boothUnitsByCode.get(booth.code) ? [boothUnitsByCode.get(booth.code)!.id] : [];
        if (ids.some(id => markedBoothIds.has(id))) return true;
      } else if (booth.boothId && markedBoothIds.has(booth.boothId)) {
        return true;
      }
      if (previousMapMark && previousMapMark.mapId === booth.mapId) {
        if (previousMapMark.code === booth.code
          || booth.aliases?.includes(previousMapMark.code)) return true;
      }
      return false;
    };
    const matchesRouteBooth = (booth?: FieldChatBooth, fallbackMapId?: string | null, fallbackCode?: string, fallbackBoothIds?: readonly (string | null | undefined)[]) => {
      const targetMapId = booth?.mapId ?? fallbackMapId ?? undefined;
      if (!targetMapId) return false;
      if (booth?.boothId && routeStopIds.has(`${targetMapId}:${booth.boothId}`)) return true;
      if (fallbackBoothIds?.some(id => id && routeStopIds.has(`${targetMapId}:${id}`))) return true;
      const code = booth?.code ?? fallbackCode;
      if (code && routeStopCodes.has(`${targetMapId}:${code}`)) return true;
      if (booth?.aliases?.some(alias => routeStopCodes.has(`${targetMapId}:${alias}`))) return true;
      if (targetMapId === mapId && code) {
        const joined = joinedBooths.get(code);
        if (joined?.halves.some(half => routeStopIds.has(`${targetMapId}:${half.id}`) || routeStopCodes.has(`${targetMapId}:${half.code}`))) return true;
      }
      return false;
    };
    return {
      isPendingGroup: group => group.rows.some(row => (displayedStates.get(row.taskId)?.executionStatus ?? row.executionStatus) !== 'done'),
      isHighPriorityGroup: group => priorityMode !== 'off' && group.rows.some(row => row.priority === 'must' || row.priority === 'high'),
      isMarkedGroup: group => {
        const booth = chatBooths.byGroup.get(group.id);
        if (matchesMarkedBooth(booth)) return true;
        return group.rows.some(row => row.eventBoothId && markedBoothIds.has(row.eventBoothId));
      },
      isMarkedEmpty: booth => matchesMarkedBooth(booth),
      isRouteGroup: group => matchesRouteBooth(
        chatBooths.byGroup.get(group.id),
        group.task.eventMapId,
        group.task.boothCode,
        group.rows.map(row => row.eventBoothId),
      ),
      isRouteEmpty: booth => matchesRouteBooth(booth),
    };
  }, [mapMarks.marks, routeDisplayed, mapId, routeBoothCode, mentionedBooths, joinedBooths, boothUnitsByCode, previousMapMark, displayedStates, priorityMode, chatBooths.byGroup]);

  function mapMarkTarget(id: string, boothId: string | null = null, boothNumber: string | null = null): FieldMarkTarget | undefined {
    const hall = mapsById.get(id)?.hall;
    if (hall) return { mapId: id, hallId: hall.id, hallName: hall.name, boothId, boothNumber };
  }

  function startMarkDraft(target: FieldMarkTarget, command?: FieldMarkCommand) {
    if (write.current || batchWriting.current || fieldMarks.busy) return;
    const map = mapsById.get(target.mapId);
    if (!map) return;
    clearSheets();
    setSharedTask(undefined);
    setReminderRoom(undefined);
    setRequestedMessage(undefined);
    if (command) {
      const { text, caret } = expandFieldMarkCommand(command.template);
      const booth = target.boothId ? chatBooths.entries.find(item =>
        item.mapId === target.mapId && item.boothId === target.boothId && item.code === target.boothNumber) : undefined;
      const hallVenue = map.hall?.venue?.name;
      const qualifyHall = hallVenue && markHallOptions.some(hall => hall.id !== target.hallId && hall.name === target.hallName);
      const hallLabel = qualifyHall ? `${target.hallName}（${hallVenue}）` : target.hallName;
      const mention = target.boothId ? undefined : { kind: 'hall' as const, id: target.hallId, label: hallLabel };
      const token = mention ? `@${mention.label}` : `@@${target.boothNumber ?? ''}`;
      const prefix = token + ' ';
      setSharedDraft({ body: prefix + text, caret: prefix.length + caret, mark: target, mention,
        boothPick: booth ? { booth, start: 0, end: token.length } : undefined });
    } else setSharedDraft({ body: '', mark: target });
    if ((map.event_day ?? null) !== selectedDay) {
      setDayWithoutMap(undefined);
      if (map.id !== mapId) onMapChange(map.id);
    }
    chooseTab('chat');
  }

  async function saveLocationMark(target: FieldMarkTarget, expected = sheet) {
    const result = await fieldMarks.mark(target.mapId, target.boothId);
    if (!result || !mounted.current) return;
    pollerRef.current?.recordLocalMutation();
    if (result.boothNumber && result.mapId === mapId) {
      setLastTaskMark({ eventId, mapId, code: result.boothNumber, at: Date.parse(result.createdAt) });
      void mapMarks.refresh();
    }
    closeSheet(expected);
  }

  function submitMark(selection: FieldMarkSelection, mode: 'direct' | 'chat', command?: FieldMarkCommand) {
    const preferred = dayMarkHalls.find(hall => hall.id === selection.hallId && hall.mapId === mapId);
    const chosen = preferred ?? markHallOptions.find(hall => hall.id === selection.hallId);
    const target = selection.kind === 'booth' ? mapMarkTarget(selection.mapId, selection.boothId, selection.boothCode)
      : chosen && mapMarkTarget(chosen.mapId);
    if (!target) return;
    if (mode === 'chat') startMarkDraft(target, command);
    else void saveLocationMark(target);
  }

  function locateMapMark(target: FieldMarkTarget) {
    const map = mapsById.get(target.mapId) ?? markHalls.find(hall => hall.id === target.hallId && hall.eventDay === selectedDay &&
      (!target.boothNumber || chatBooths.entries.some(booth => booth.mapId === hall.mapId && booth.code === target.boothNumber)));
    if (!map) { setNotice({ body: t('errMarkMapUnavailable') }); return; }
    const id = 'mapId' in map ? map.mapId : map.id;
    clearSheets();
    chooseTab('map');
    setDayWithoutMap(undefined);
    if (id !== mapId) onMapChange(id);
    if (target.boothNumber) {
      const booth = chatBooths.entries.find(entry => entry.mapId === id && entry.code === target.boothNumber);
      focusMapBooth(id, target.boothNumber, booth?.aliases, tab !== 'map', false, undefined, true);
    } else {
      setActiveBooth(undefined);
      setMapResetRevision(previous => previous + 1);
    }
  }

  function openMarkNotice(mark: FieldLocationMark) {
    if (write.current || batchWriting.current || fieldMarks.busy) return;
    if (mark.roomId && mark.messageId && mark.messageSequence) {
      clearSheets();
      setSharedDraft(undefined);
      setReminderRoom(undefined);
      setRequestedMessage({ roomId: mark.roomId, id: mark.messageId, sequence: mark.messageSequence });
      chooseTab('chat');
    } else locateMapMark(mark);
    fieldMarks.dismiss(mark);
  }

  function performMapBooth(code: string, action: FieldMapBoothAction, target: SVGElement) {
    if (write.current || batchWriting.current) return;
    const booth = mapBoothEntry(code);
    if (!booth) return;
    const group = booth.groupId ? boothsById.get(booth.groupId) : undefined;
    if (action === 'focus-todo') { openChatBooth(booth, 'single'); return; }
    if (action === 'focus-comparison') {
      clearSheets();
      chooseTab('differences');
      setFocusedComparisonBooth(booth);
      return;
    }
    if (action === 'catalog-images' || action === 'booth-photo') {
      if (group) openBoothImage(group, action === 'catalog-images' ? 'catalog' : 'booth', target);
      else setNotice({ body: t(action === 'catalog-images' ? 'errBoothNoCatalogImage' : 'errBoothNoPhoto', { code }) });
      return;
    }
    const mark = booth.boothId && mapMarkTarget(mapId, booth.boothId, booth.code);
    if (!mark) return;
    if (action === 'mark-chat') startMarkDraft(mark);
    else {
      const markSheet: Sheet = { kind: 'mark', boothId: booth.boothId };
      openSheet(markSheet, target);
      if (action === 'mark') void saveLocationMark(mark, markSheet);
    }
  }

  function openBoothImage(group: FieldBoothTodo, image: 'catalog' | 'booth', target?: HTMLElement | SVGElement) {
    openSheet({ kind: 'image', id: group.task.taskId, image, groupId: group.id }, target);
  }
  return {
    mapMarkTarget, startMarkDraft, openBoothImage, submitMark, mapBoothIds, mapBoothTone, mapHighlight, performMapBooth,
    boothForMapSearchGroup, mapSearchFilterContext, mapSearchHasRoute, locateMapMark, openMarkNotice,
  };
}

export function createChatShareAction(
  model: Pick<FieldPageModels,
    'props' | 'session' | 'mapChat' | 'viewportState' | 'updates' | 'sheetNavigation' | 'chatActions' |
    'mapActions'>,
) {
  const { maps, onMapChange } = model.props;
  const { setDayWithoutMap, mapId } = model.session;
  const { setSharedTask } = model.mapChat;
  const { write, batchWriting } = model.viewportState;
  const { chatDay } = model.updates;
  const { clearSheets, chooseTab } = model.sheetNavigation;
  const { resolveBoothReference } = model.chatActions;
  const { mapMarkTarget, startMarkDraft } = model.mapActions;

  function share(row: CloudDemandTask, referenceKind?: 'booth') {
    if (write.current || batchWriting.current) return;
    clearSheets();
    if (referenceKind) {
      const booth = resolveBoothReference(row.taskId);
      const mark = booth?.mapId && booth.boothId ? mapMarkTarget(booth.mapId, booth.boothId, booth.code) : undefined;
      if (mark) { startMarkDraft(mark); return; }
      const targetMap = maps.find(map => map.id === row.eventMapId) ?? maps.find(map => map.event_day === row.eventDay);
      if (targetMap) {
        setDayWithoutMap(undefined);
        if (targetMap.id !== mapId) onMapChange(targetMap.id);
      } else if (row.eventDay) setDayWithoutMap(row.eventDay);
      setSharedTask({ id: row.taskId, label: [row.boothCode, row.boothName].filter(Boolean).join(' · '),
        referenceKind, eventDay: row.eventDay ?? targetMap?.event_day ?? chatDay });
    } else {
      setSharedTask({ id: row.taskId, label: row.boothCode + ' · ' + row.itemName });
    }
    chooseTab('chat');
  }
  return {
    share,
  };
}
