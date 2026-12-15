import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { mergeBoothExistingProducts, type BoothExistingProduct } from '../../lib/booth-product-catalog.ts';
import { customerNameKey, normalizeCustomerName } from '../../lib/customer-selection-memory.ts';
import { buildFieldBoothExistingMetaIndex } from '../../lib/tweet-ai-entry-adapters.ts';
import { orderFieldEventMaps } from '../../lib/field-event-menu.ts';
import { type CloudDemandTask } from '../../lib/cloud-demand.ts';
import { withFieldRequestDeadline } from '../../lib/field-operations.ts';
import { type FieldDeferralReminder } from '../../lib/field-deferrals.ts';
import { fieldJoinedBooths } from '../../lib/field-joined-booths.ts';
import { fieldBoothTodoKey } from '../../lib/field-booth-todos.ts';
import { createFieldChatBoothIndex, fieldChatBoothKey, normalizeFieldChatBoothCode,
  splitFieldChatBoothText, type FieldChatBooth } from '../../lib/field-chat-booths.ts';
import { searchFieldChatBooths, type FieldChatBoothCatalogEntry } from '../../lib/field-chat-booth-catalog.ts';
import { isDetailSheet, type Reminder, chatBoothStatus } from './fieldPageShared.tsx';
import type { FieldPagePorts } from './fieldPageShared.tsx';
import type { useFieldSessionState, useFieldMapChatState, useFieldViewportState } from './fieldPageState.tsx';

type FieldPageModels = Pick<FieldPagePorts, 'updates' | 'props' | 'markUpdates'> & {
  session: ReturnType<typeof useFieldSessionState>;
  mapChat: ReturnType<typeof useFieldMapChatState>;
  directory: ReturnType<typeof useBoothDirectory>;
  viewportState: ReturnType<typeof useFieldViewportState>;
};

export function useBoothDirectory(
  model: Pick<FieldPageModels, 'props' | 'session' | 'mapChat' | 'updates'>,
) {
  const { maps, activity, userId, client } = model.props;
  const { mapId, teamId, eventId, online, accessLost } = model.session;
  const { chatBoothSearchCache, setDiscoveredChatBooths, discoveredChatBooths } = model.mapChat;
  const { fieldMarks, rows, mapsById, boothsById, displayedStates } = model.updates;

  const markNotice = fieldMarks.queue[0];
  const markHalls = useMemo(() => orderFieldEventMaps(maps).flatMap(map => map.hall
    ? [{ id: map.hall.id, mapId: map.id, name: map.hall.name, venueName: map.hall.venue?.name, eventDay: map.event_day ?? null }] : []), [maps]);
  const rowsByBooth = useMemo(() => {
    const groups = new Map<string, CloudDemandTask[]>();
    for (const row of rows) {
      if (row.eventMapId !== mapId || row.boothIsMapped === false) continue;
      const group = groups.get(row.boothCode);
      if (group) group.push(row);
      else groups.set(row.boothCode, [row]);
    }
    return groups;
  }, [rows, mapId]);
  const boothUnits = useMemo(() => new Map(activity?.map.units.map(unit => [unit.id, unit])), [activity?.map]);
  const boothUnitsByCode = useMemo(() => new Map(activity?.map.units.map(unit => [unit.code, unit])), [activity?.map]);
  const joinedBooths = useMemo(() => fieldJoinedBooths(activity?.map, rows), [activity?.map, rows]);
  const chatCatalogScope = `${userId}:${teamId}:${eventId}`;
  const mapsVersionKey = useMemo(
    () => maps.map(map => `${map.id}:${map.template_version_id ?? ''}`).join(','),
    [maps],
  );
  const chatSearchGenerationKey = `${chatCatalogScope}:${mapsVersionKey}`;
  useEffect(() => {
    chatBoothSearchCache.current.clear();
    setDiscoveredChatBooths(undefined);
  }, [chatSearchGenerationKey]);
  const chatBooths = useMemo(() => {
    const byKey = new Map<string, FieldChatBooth>();
    const byGroup = new Map<string, FieldChatBooth>();
    const add = (booth: FieldChatBooth) => byKey.set(fieldChatBoothKey(booth), booth);
    for (const entry of discoveredChatBooths?.key === chatSearchGenerationKey ? discoveredChatBooths.entries : []) {
      const map = mapsById.get(entry.mapId);
      if (!map) continue;
      add({
        code: entry.code, mapId: entry.mapId, boothId: entry.boothId, eventDay: entry.eventDay, hallName: entry.hallName,
        venueName: map.hall?.venue?.name, boothName: entry.name, aliases: entry.aliases, status: 'empty',
      });
    }
    if (activity) {
      const location = { mapId: activity.map.id, eventDay: activity.eventDay ?? null, hallName: activity.hallName,
        venueName: activity.venueName, status: 'empty' as const };
      const joinedHalves = new Set([...joinedBooths.values()].flatMap(joined => joined.halves.map(half => half.id)));
      for (const unit of activity.map.units) {
        if (!joinedHalves.has(unit.id)) add({ ...location, code: unit.code, boothId: unit.id });
      }
      for (const joined of joinedBooths.values()) add({ ...location, code: joined.code, boothId: joined.id, aliases: joined.halves.map(half => half.code) });
    }
    for (const group of boothsById.values()) {
      const { task: row } = group;
      const map = mapsById.get(row.eventMapId);
      const booth: FieldChatBooth = {
        code: row.boothCode, mapId: row.boothIsMapped === false || !row.eventMapId ? null : row.eventMapId,
        boothId: row.boothIsMapped === false || !row.eventMapId ? undefined : row.eventBoothId,
        eventDay: row.eventDay ?? map?.event_day ?? null, hallName: row.hallName, venueName: row.venueName,
        boothName: row.boothName ?? undefined, groupId: group.id, aliases: row.joinedBoothCodes,
        status: chatBoothStatus(group, displayedStates),
      };
      const existing = byKey.get(fieldChatBoothKey(booth));
      if (existing?.aliases?.length && !booth.aliases?.length) booth.aliases = existing.aliases;
      if (existing?.boothName && !booth.boothName) booth.boothName = existing.boothName;
      if (booth.mapId) for (const alias of booth.aliases ?? []) {
        const key = fieldChatBoothKey({ ...booth, code: alias });
        if (byKey.get(key)?.status === 'empty') byKey.delete(key);
      }
      add(booth);
      byGroup.set(group.id, booth);
    }
    return { entries: [...byKey.values()], byKey, byGroup };
  }, [discoveredChatBooths, chatSearchGenerationKey, mapsById, activity, joinedBooths, boothsById, displayedStates]);

  const searchRemoteChatBooths = useCallback(async (rawQuery: string, signal: AbortSignal): Promise<readonly FieldChatBooth[]> => {
    const normalized = normalizeFieldChatBoothCode(rawQuery).trim();
    if (!normalized || !online || accessLost || !maps.length) return [];
    // If this event only has the currently loaded map, local units already cover every booth.
    if (activity && maps.length === 1 && maps[0].id === activity.map.id) return [];
    const cacheKey = `${chatSearchGenerationKey}:${normalized.toLowerCase()}`;
    let entries = chatBoothSearchCache.current.get(cacheKey);
    if (!entries) {
      entries = await withFieldRequestDeadline(signal, active =>
        searchFieldChatBooths(client, { teamId, eventId, userId }, normalized, active, 40));
      if (signal.aborted) return [];
      if (chatBoothSearchCache.current.size >= 64) {
        const oldest = chatBoothSearchCache.current.keys().next().value;
        if (oldest !== undefined) chatBoothSearchCache.current.delete(oldest);
      }
      chatBoothSearchCache.current.set(cacheKey, entries);
      if (entries.length) {
        const incoming = entries;
        setDiscoveredChatBooths(previous => {
          const merged = new Map<string, FieldChatBoothCatalogEntry>();
          for (const item of previous?.key === chatSearchGenerationKey ? previous.entries : []) {
            merged.set(`${item.mapId}:${item.code}`, item);
          }
          for (const item of incoming) merged.set(`${item.mapId}:${item.code}`, item);
          // Bound retained cross-hall discoveries to avoid unbounded growth.
          const bounded = merged.size > 400 ? [...merged.values()].slice(-400) : [...merged.values()];
          return { key: chatSearchGenerationKey, entries: bounded };
        });
      }
    }
    return entries.flatMap(entry => {
      const map = mapsById.get(entry.mapId);
      if (!map) return [];
      return [{
        code: entry.code,
        mapId: entry.mapId,
        boothId: entry.boothId,
        eventDay: entry.eventDay,
        hallName: entry.hallName,
        venueName: map.hall?.venue?.name,
        boothName: entry.name,
        aliases: entry.aliases,
        status: 'empty' as const,
      }];
    });
  }, [accessLost, activity, chatSearchGenerationKey, client, eventId, maps, mapsById, online, teamId, userId]);
  const temporaryBoothMetaIndex = useMemo(
    () => buildFieldBoothExistingMetaIndex(rows, chatBooths.entries, mapId),
    [rows, chatBooths.entries, mapId],
  );
  const temporaryTaskBackedBoothIds = useMemo(() => {
    const ids = new Set<string>();
    for (const row of rows) {
      if (row.eventMapId === mapId && row.boothIsMapped !== false && row.eventBoothId) {
        ids.add(row.eventBoothId);
      }
    }
    return ids;
  }, [rows, mapId]);
  const temporaryCustomerStats = useMemo(() => {
    const counts = new Map<string, number>();
    const names: string[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
      const clean = normalizeCustomerName(row.customerName);
      const key = customerNameKey(clean);
      if (!key) continue;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      if (!seen.has(key)) {
        seen.add(key);
        names.push(clean);
      }
    }
    return { names, counts };
  }, [rows]);
  const getTemporaryBoothProducts = useCallback((targetBoothId: string): readonly BoothExistingProduct[] => {
    if (!targetBoothId) return [];
    const joined = Array.from(joinedBooths.values()).find(entry => entry.id === targetBoothId);
    const matched = rows.filter(row => {
      if (joined) {
        return row.eventBoothId === joined.id
          || (row.joinedBoothIds != null && joined.halves.every(half => row.joinedBoothIds!.includes(half.id)));
      }
      return !row.joinedBoothIds && row.eventBoothId === targetBoothId;
    });
    return mergeBoothExistingProducts({ rows: matched });
  }, [rows, joinedBooths]);
  return {
    boothUnits, chatBooths, markHalls, joinedBooths, boothUnitsByCode, rowsByBooth, searchRemoteChatBooths,
    temporaryBoothMetaIndex, temporaryTaskBackedBoothIds, temporaryCustomerStats, getTemporaryBoothProducts,
    markNotice,
  };
}

export function useDayRosterState(
  model: Pick<FieldPageModels, 'props' | 'session' | 'mapChat' | 'viewportState' | 'updates' | 'directory' | 'markUpdates'>,
) {
  const { maps } = model.props;
  const { mapId, eventId, tab, baseEntry, sheetStack } = model.session;
  const { lastTaskMark, boothMentions, setReminders } = model.mapChat;
  const { baseMapDetailOpen, mapSheetControl } = model.viewportState;
  const { fieldMarks, tasksById, boothsById } = model.updates;
  const { boothUnits, chatBooths } = model.directory;
  const { mapMarksEnabled, mapMarks } = model.markUpdates;

  useEffect(() => {
    if (mapMarksEnabled && fieldMarks.queue.some(mark => mark.mapId === mapId && mark.boothId)) void mapMarks.refresh();
  }, [fieldMarks.queue, mapId, mapMarks.refresh, mapMarksEnabled]);
  const mapActiveBoothCodes = useMemo(() => {
    const codes = new Set<string>();
    for (const mark of mapMarks.marks) {
      if (!mark.boothId) continue;
      const unit = boothUnits.get(mark.boothId);
      if (unit) codes.add(unit.code);
    }
    if (lastTaskMark?.eventId === eventId && lastTaskMark.mapId === mapId) {
      codes.add(lastTaskMark.code);
    }
    return codes;
  }, [mapMarks.marks, boothUnits, lastTaskMark, eventId, mapId]);
  const mapScope = useRef(tab);
  mapScope.current = tab;
  const mentionedBooths = useMemo(() => {
    const index = createFieldChatBoothIndex(chatBooths.entries);
    const keys = new Set<string>();
    for (const mention of boothMentions.values()) {
      if (mention.eventId !== eventId) continue;
      const group = mention.taskId && tasksById.get(mention.taskId);
      const attached = group && chatBooths.byGroup.get(fieldBoothTodoKey(group));
      if (attached) keys.add(fieldChatBoothKey(attached));
      for (const part of splitFieldChatBoothText(mention.body, index, { eventDay: mention.eventDay })) {
        if (part.kind === 'booth') keys.add(fieldChatBoothKey(part.booth));
      }
    }
    return keys;
  }, [boothMentions, chatBooths, eventId, tasksById]);
  const baseDetailSheet = isDetailSheet(baseEntry?.sheet) ? baseEntry.sheet : undefined;
  const requestedMapSection = baseDetailSheet?.showDeferral ? 'deferral'
    : baseDetailSheet?.kind === 'task' ? baseDetailSheet.focusCommentId ?? (baseDetailSheet.showCommentFailure ? 'comment-failure' : undefined)
    : baseDetailSheet?.focusComments ? 'comments' : undefined;
  useLayoutEffect(() => {
    if (baseMapDetailOpen && requestedMapSection) mapSheetControl.current?.('high');
  }, [baseMapDetailOpen, baseEntry?.id, requestedMapSection]);
  const venues = useMemo(() => [...new Map(maps.flatMap(map => map.hall?.venue ? [[map.hall.venue.id, map.hall.venue] as const] : [])).values()], [maps]);
  const [members, setMembers] = useState<{ id: string; name: string }[]>([]);
  const [assignmentMembers, setAssignmentMembers] = useState<{ id: string; name: string }[]>([]);
  const assignment = sheetStack.find(entry => entry.sheet.kind === 'booth-tools' && entry.sheet.view === 'assign')?.sheet;
  const assignmentGroup = assignment?.kind === 'booth-tools' ? boothsById.get(assignment.groupId) : undefined;
  const assignmentDay = assignmentGroup ? assignmentGroup.task.eventDay ?? null : undefined;
  const enqueueReminder = useCallback((value: Reminder) => setReminders(queue => queue.some(item => item.id === value.id) ? queue : [...queue, value]), []);
  const reminder = useCallback((message: FieldDeferralReminder) => enqueueReminder({ id: message.taskId + ':' + message.dueAt + ':' + message.deferralKind, deferralKind: message.deferralKind,
    body: message.body, tab: 'deferred', taskId: message.taskId }), [enqueueReminder]);
  return {
    reminder, setMembers, setAssignmentMembers, assignmentDay, mapScope, mentionedBooths, members, venues,
    assignmentMembers, mapActiveBoothCodes, enqueueReminder,
  };
}
