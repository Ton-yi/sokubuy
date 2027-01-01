import { useMemo } from 'react';
import { canonicalBoothCodeLookupKey } from '../../domain/booths.ts';
import { getFieldV090Translator } from '../../i18n/field-v090-wave1.ts';
import { fieldBoothTodoKey } from '../../lib/field-booth-todos.ts';
import { boothPurchaseResult } from '../../lib/field-task-search.ts';
import { FIELD_BOOTH_NO_CUSTOMER_TOKEN, normalizeFilterCustomerKey } from '../field/field-booth-filter-engine.ts';
import type { FieldPagePorts } from './fieldPageShared.tsx';
import type { useBoothDirectory, useDayRosterState } from './boothDirectory.tsx';
import type { useFieldSessionState, useFieldMapChatState } from './fieldPageState.tsx';
import type { useFieldDataRefresh } from './fieldDataRefresh.tsx';
import type { useDayRoutes } from './fieldDayRoutes.ts';

type FilterSource = Pick<FieldPagePorts, 'updates' | 'props' | 'markUpdates'> & {
  session: ReturnType<typeof useFieldSessionState>;
  mapChat: ReturnType<typeof useFieldMapChatState>;
  dayRoutes: ReturnType<typeof useDayRoutes>;
  directory: ReturnType<typeof useBoothDirectory>;
  sync: ReturnType<typeof useFieldDataRefresh>;
  roster: ReturnType<typeof useDayRosterState>;
};

export function useFieldBoothFilterEntries(model: Pick<FilterSource, 'updates' | 'sync'>) {
  const { boothsById, displayedStates } = model.updates;
  const { personalIndex } = model.sync;
  return useMemo(() => Array.from(boothsById.values(), group => ({
    boothId: group.id,
    purchaseStatus: boothPurchaseResult(group, displayedStates),
    activeDeferralKind: personalIndex.get(group.task.taskId)?.deferralKind,
    assigneeIds: [...new Set(group.rows.flatMap(row => displayedStates.get(row.taskId)?.assigneeIds ?? []))],
    customerNames: group.rows.map(row => row.customerName?.trim() || FIELD_BOOTH_NO_CUSTOMER_TOKEN),
  })), [boothsById, displayedStates, personalIndex]);
}

export function useFieldBoothOptions(
  model: Pick<FilterSource, 'dayRoutes' | 'session' | 'props' | 'roster'>,
  entries: ReturnType<typeof useFieldBoothFilterEntries>,
  matchedBoothIds: ReadonlySet<string> | null,
  assignmentEnabled: boolean,
) {
  const { dayRows } = model.dayRoutes;
  const { mapId, locale } = model.session;
  const { userId } = model.props;
  const { assigneeCounts, customerOptions } = useMemo(() => {
    const dayIds = new Set(dayRows.map(fieldBoothTodoKey));
    const assigneeCounts = new Map<string, number>();
    const customers = new Map<string, { key: string; name: string; boothCount: number }>();
    const unnamed = getFieldV090Translator(locale)('boothFilterClientNone');
    for (const entry of entries) {
      if (!dayIds.has(entry.boothId)) continue;
      for (const id of entry.assigneeIds) assigneeCounts.set(id, (assigneeCounts.get(id) ?? 0) + 1);
      const seen = new Set<string>();
      for (const name of entry.customerNames) {
        const key = normalizeFilterCustomerKey(name);
        if (seen.has(key)) continue;
        seen.add(key);
        const item = customers.get(key) ?? { key, name: key === FIELD_BOOTH_NO_CUSTOMER_TOKEN ? unnamed : name, boothCount: 0 };
        item.boothCount++;
        customers.set(key, item);
      }
    }
    return { assigneeCounts, customerOptions: [...customers.values()] };
  }, [entries, dayRows, locale]);
  const assigneeOptions = assignmentEnabled && model.roster.members.length ? {
    selfId: userId,
    members: model.roster.members.map(member => ({ ...member, boothCount: assigneeCounts.get(member.id) ?? 0 })),
  } : undefined;
  const { mapMatchedBoothIds, matchedMapBoothCodes } = useMemo(() => {
    const mapMatchedBoothIds = new Set<string>();
    const matchedMapBoothCodes = new Set<string>();
    for (const row of dayRows) {
      if (row.eventMapId !== mapId || row.boothIsMapped === false) continue;
      const id = fieldBoothTodoKey(row);
      if (matchedBoothIds && !matchedBoothIds.has(id)) continue;
      mapMatchedBoothIds.add(id);
      for (const code of [row.boothCode, ...row.joinedBoothCodes ?? []]) matchedMapBoothCodes.add(canonicalBoothCodeLookupKey(code));
    }
    return { mapMatchedBoothIds, matchedMapBoothCodes };
  }, [dayRows, mapId, matchedBoothIds]);
  return { assigneeOptions, customerOptions, mapMatchedBoothIds, matchedMapBoothCodes };
}

export function usePreviousMapMark(model: FilterSource) {
  const { lastTaskMark } = model.mapChat;
  const { eventId, mapId } = model.session;
  const { rows, states } = model.updates;
  const { mapMarks } = model.markUpdates;
  const { userId } = model.props;
  const { boothUnits } = model.directory;
  return useMemo(() => {
    let result = lastTaskMark?.eventId === eventId ? lastTaskMark : undefined;
    for (const row of rows) {
      const purchase = states.get(row.taskId)?.purchase;
      if (!purchase || purchase.recordedBy !== userId || !row.eventMapId || row.boothIsMapped === false) continue;
      const at = Date.parse(purchase.recordedAt);
      if (Number.isFinite(at) && (!result || at > result.at)) result = { eventId, mapId: row.eventMapId, code: row.boothCode, at };
    }
    const mark = mapMarks.marks.find(entry => entry.userId === userId);
    const unit = mark && boothUnits.get(mark.boothId);
    const at = mark && Date.parse(mark.markedAt);
    if (unit && at && (!result || at > result.at)) result = { eventId, mapId, code: unit.code, at };
    return result;
  }, [lastTaskMark, eventId, rows, states, userId, mapMarks.marks, boothUnits, mapId]);
}
