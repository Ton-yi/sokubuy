import type { Dispatch, SetStateAction } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { draftCellCount, type CloudMapDraft } from '../../lib/cloud-map-drafts.ts';
import {
  previewEventMapReplacementWithPreferences, type EventMapRow, type HallRow,
} from '../../lib/event-maps.ts';
import type { Venue } from '../../lib/venues.ts';
import {
  applyActivityMapWithPreferences, unapplyActivityMap,
  type ApplyActivityMapWithPreferencesResult, type EventMapHallConfiguration,
  type UnapplyActivityMapResult, type UnapplyExpectedTarget,
} from '../../lib/map-management.ts';
import {
  reorderActivityMapLocations, type ActivityOrderedVenue,
} from '../../lib/activity-map-venues.ts';
import {
  buildApplyPreferenceDayPlans, type PerDayApplyOverride,
} from '../../lib/map-lifecycle-preferences.ts';
import {
  loadMultiDayBoothConflicts, type MultiDayConflict, type NumberedEventDay,
} from '../../lib/map-multiday.ts';
import { updateAppliedActivityMapTemplates } from '../../lib/activity-map-template-selection.ts';
import { operationId } from '../../lib/id.ts';
import type { Edit, MapDraftDirectory, MapOperations } from './useMapDraftDirectory.ts';
import { getLocale } from '../../i18n/index.ts';
import { getMapsTranslator } from '../../i18n/maps.ts';

export type ApplyTemplateWithPreferencesInput = {
  template: CloudMapDraft;
  hall: HallRow;
  targetDays: readonly { date: string | null; number: number }[];
  uniformName: string;
  perDayOverrides?: Readonly<Record<string, PerDayApplyOverride | undefined>>;
  assignUnassignedToHall?: boolean;
};

export type ApplyTemplateWithPreferencesResult =
  | { ok: true; applied: ApplyActivityMapWithPreferencesResult; preparedTemplate?: CloudMapDraft }
  | { ok: false; conflicts: MultiDayConflict[]; preparedTemplate?: CloudMapDraft };

type MapLifecycleActionsOptions = {
  directory: Pick<
    MapDraftDirectory,
    'capabilities' | 'venues' | 'configurations' | 'activityMaps' | 'setActivityMaps' |
    'explicitActivityVenues' | 'setExplicitActivityVenues' | 'orderRevision' | 'setOrderRevision' |
    'hallOrders' | 'setHallOrders' | 'activityDay' | 'ensureFullCloudDraft' | 'setDrafts' |
    'setAppliedActivityTemplates' | 'setLoadAttempt'
  >;
  operations: Pick<
    MapOperations,
    'managementMutation' | 'activityCloudScope' | 'stableManagementOperation' | 'managementAttempts'
  >;
  client: SupabaseClient;
  teamId: string;
  userId: string;
  eventId: string | undefined;
  dirty: boolean;
  canApplyActivity: boolean;
  prepareManagedActivityTemplate: (
    template: CloudMapDraft,
    hall: HallRow,
    options?: { assignUnassignedToHall?: boolean },
  ) => Promise<CloudMapDraft>;
  updateConfiguration: (result: EventMapHallConfiguration) => void;
  onMapApplied: (eventId: string, mapId: string) => void;
  setEdit: Dispatch<SetStateAction<Edit | null>>;
  notify: (message: string) => void;
};

export function createMapLifecycleActions({
  directory, operations, client, teamId, userId, eventId, dirty, canApplyActivity,
  prepareManagedActivityTemplate, updateConfiguration, onMapApplied, setEdit, notify,
}: MapLifecycleActionsOptions) {
  const {
    capabilities, venues, configurations, activityMaps, setActivityMaps,
    explicitActivityVenues, setExplicitActivityVenues, orderRevision, setOrderRevision,
    hallOrders, setHallOrders, activityDay, ensureFullCloudDraft, setDrafts,
    setAppliedActivityTemplates, setLoadAttempt,
  } = directory;
  const {
    managementMutation, activityCloudScope, stableManagementOperation, managementAttempts,
  } = operations;

  async function unapplyManagedActivityMap(
    hall: HallRow,
    eventDays: readonly (string | null)[],
    options?: {
      confirmUnmapTasks?: boolean;
      expectedTaskCount?: number;
      expectedTargets?: readonly UnapplyExpectedTarget[];
    },
  ): Promise<UnapplyActivityMapResult> {
    if (!activityCloudScope || !capabilities?.canEditActivity || dirty) {
      throw new Error(getMapsTranslator(getLocale())('wbCannotUnapplyError'));
    }
    const normalizedDays = eventDays.length ? eventDays : [activityDay];
    const dayKey = [...normalizedDays].map(day => day ?? '').sort().join(',');
    const expectedTargets: UnapplyExpectedTarget[] = options?.expectedTargets?.length
      ? [...options.expectedTargets]
      : normalizedDays.map(day => {
        const cfg = configurations.find(row => row.hall.id === hall.id && (row.eventDay ?? null) === day);
        const liveMap = activityMaps.find(map => map.hall?.id === hall.id && (map.event_day ?? null) === day);
        return {
          eventDay: day,
          expectedConfigurationRevision: cfg?.configurationRevision ?? 0,
          expectedMapId: liveMap?.id ?? null,
          expectedVersionId: liveMap?.template_version_id ?? null,
        };
      });
    const previousDraftIds = new Set(
      configurations
        .filter(row => row.hall.id === hall.id && normalizedDays.includes(row.eventDay) && row.draft)
        .map(row => row.draft!.id),
    );
    return managementMutation(async signal => {
      const targetSig = expectedTargets
        .map(t => `${t.eventDay ?? ''}:${t.expectedConfigurationRevision ?? ''}:${t.expectedMapId ?? ''}:${t.expectedVersionId ?? ''}`)
        .join('|');
      const key = `unapply-map:${eventId}:${hall.id}:${dayKey}:${targetSig}:${options?.confirmUnmapTasks ? `confirm:${options.expectedTaskCount ?? 0}` : 'probe'}`;
      const result = await unapplyActivityMap(client, activityCloudScope, {
        hallId: hall.id,
        eventDays: normalizedDays,
        operationId: stableManagementOperation(key),
        confirmUnmapTasks: options?.confirmUnmapTasks,
        expectedTaskCount: options?.expectedTaskCount,
        expectedTargets,
      }, signal);
      managementAttempts.current.delete(key);
      if (!result.unapplied) return result;
      result.configurations.forEach(updateConfiguration);
      for (const cfg of result.configurations) {
        setAppliedActivityTemplates(current => updateAppliedActivityMapTemplates(current, hall.id, cfg.eventDay));
      }
      if (previousDraftIds.size) {
        setDrafts(value => value && { ...value, activity: value.activity.filter(row => !previousDraftIds.has(row.id)) });
        setEdit(value => value && previousDraftIds.has(value.id) ? null : value);
      }
      setLoadAttempt(value => value + 1);
      if (eventId) onMapApplied(eventId, '');
      const t = getMapsTranslator(getLocale());
      notify(result.unmappedTaskCount > 0
        ? t('wbUnappliedWithTasksNotice', { hallName: hall.name, count: result.unmappedTaskCount })
        : t('wbUnappliedCleanNotice', { hallName: hall.name }));
      return result;
    });
  }

  async function reorderManagedActivityLocations(input: {
    kind: 'venue' | 'hall';
    orderedIds: readonly string[];
    venueId?: string | null;
  }): Promise<void> {
    if (!activityCloudScope || !capabilities?.canEditActivity || dirty) {
      throw new Error(getMapsTranslator(getLocale())('wbCannotReorderError'));
    }
    if (!input.orderedIds.length) return;
    const prevVenues = explicitActivityVenues;
    const prevHallOrders = hallOrders;
    const prevRevision = orderRevision;
    const prevMaps = activityMaps;
    if (input.kind === 'venue') {
      const known = new Map<string, Pick<Venue, 'id' | 'name'>>();
      for (const v of venues) known.set(v.id, v);
      for (const v of explicitActivityVenues) known.set(v.id, v);
      for (const cfg of configurations) known.set(cfg.venue.id, cfg.venue);
      const orderIndex = new Map(input.orderedIds.map((id, idx) => [id, idx]));
      const nextVenues: ActivityOrderedVenue[] = input.orderedIds.map((id, idx) => {
        const match = known.get(id);
        return { id, name: match?.name ?? id, sortOrder: idx };
      });
      for (const existing of explicitActivityVenues) {
        if (!orderIndex.has(existing.id)) nextVenues.push(existing);
      }
      setExplicitActivityVenues(nextVenues);
      setActivityMaps(current => current.map(map => {
        const idx = map.hall?.venue?.id ? orderIndex.get(map.hall.venue.id) : undefined;
        if (idx === undefined) return map;
        return {
          ...map,
          venue_sort_order: idx,
          hall: map.hall ? {
            ...map.hall,
            venue: map.hall.venue ? { ...map.hall.venue, sort_order: idx } : null,
          } : null,
        };
      }));
    } else {
      const nextHallOrders: Record<string, number> = { ...hallOrders };
      const orderIndex = new Map(input.orderedIds.map((id, idx) => [id, idx]));
      input.orderedIds.forEach((id, idx) => { nextHallOrders[id] = idx; });
      setHallOrders(nextHallOrders);
      setActivityMaps(current => current.map(map => {
        const idx = map.hall?.id ? orderIndex.get(map.hall.id) : undefined;
        if (idx === undefined) return map;
        return {
          ...map,
          hall_sort_order: idx,
          hall: map.hall ? { ...map.hall, sort_order: idx } : null,
        };
      }));
    }
    try {
      await managementMutation(async signal => {
        const result = await reorderActivityMapLocations(client, activityCloudScope, {
          kind: input.kind,
          orderedIds: input.orderedIds,
          venueId: input.venueId ?? null,
          expectedRevision: prevRevision,
          operationId: operationId(),
        }, signal);
        setOrderRevision(result.orderRevision);
        if (eventId) onMapApplied(eventId, '');
        const t = getMapsTranslator(getLocale());
        notify(input.kind === 'venue' ? t('wbSavedVenueOrderNotice') : t('wbSavedHallOrderNotice'));
      });
    } catch (cause) {
      setExplicitActivityVenues(prevVenues);
      setHallOrders(prevHallOrders);
      setOrderRevision(prevRevision);
      setActivityMaps(prevMaps);
      setLoadAttempt(value => value + 1);
      throw cause;
    }
  }

  async function applyTemplateWithPreferences(
    input: ApplyTemplateWithPreferencesInput,
  ): Promise<ApplyTemplateWithPreferencesResult> {
    const { template, hall, targetDays, uniformName, perDayOverrides, assignUnassignedToHall } = input;
    const t = getMapsTranslator(getLocale());
    if (dirty || !activityCloudScope || !eventId || !canApplyActivity || ('localOnly' in template && template.localOnly)) {
      throw new Error(t('wbApplySaveArchiveError'));
    }
    if (!draftCellCount(template)) throw new Error(t('wbApplyAddBoothsError'));
    if (!targetDays.length) throw new Error(t('wbSelectOneDayError'));
    if (!uniformName.trim()) throw new Error(t('wbFillMapNameError'));

    const datedTargets: NumberedEventDay[] = targetDays
      .filter((day): day is NumberedEventDay => typeof day.date === 'string' && day.date.length > 0);

    // Read-only preflight before preparing an unassigned/other-hall template so conflicts leave zero side effects.
    if (template.hallId !== hall.id && !template.eventId && datedTargets.length > 0) {
      const preflightConflicts = await managementMutation(async signal => {
        const full = await ensureFullCloudDraft(template, signal);
        return loadMultiDayBoothConflicts({ client, teamId, eventId, userId }, full.file,
          hall.id, datedTargets, activityMaps, signal);
      });
      if (preflightConflicts.length > 0) {
        return { ok: false, conflicts: preflightConflicts };
      }
    }

    const readyTemplate = template.hallId === hall.id || template.eventId
      ? template
      : await prepareManagedActivityTemplate(template, hall, { assignUnassignedToHall });

    return managementMutation(async signal => {
      const conflicts: MultiDayConflict[] = [];
      // The RPC accepts legacy separator overrides. Keep the source format for every day.
      const source = await ensureFullCloudDraft(readyTemplate, signal);
      const uniformHyphenated = source.file.numbering.format === 'hyphenated';
      const replacementVersionsByDay = new Map<string | null, string>();
      for (const day of targetDays) {
        const liveMap = activityMaps.find(map => map.hall?.id === hall.id && (map.event_day ?? null) === day.date);
        if (!liveMap) continue;
        const preview = await previewEventMapReplacementWithPreferences(client, {
          teamId,
          eventId,
          mapId: liveMap.id,
          templateId: readyTemplate.id,
          templateRevision: readyTemplate.revision,
          expectedUserId: userId,
          boothHyphenated: uniformHyphenated,
        }, signal);
        if (preview.blocked.length > 0) {
          conflicts.push({
            day: day.date ?? '',
            dayNumber: day.number,
            mapId: liveMap.id,
            blocked: [...preview.blocked],
          });
        } else {
          replacementVersionsByDay.set(day.date, preview.template_version_id);
        }
      }
      if (conflicts.length > 0) {
        return readyTemplate !== template
          ? { ok: false as const, conflicts, preparedTemplate: readyTemplate }
          : { ok: false as const, conflicts };
      }
      const dayPlans = buildApplyPreferenceDayPlans({
        hallId: hall.id,
        selectedDays: targetDays,
        uniformName,
        uniformHyphenated,
        perDayOverrides: perDayOverrides && Object.fromEntries(Object.entries(perDayOverrides)
          .map(([date, override]) => [date, { mapName: override?.mapName }])),
        configurations,
        publishedMaps: activityMaps,
        replacementVersionsByDay,
      });
      const opKey = `apply-prefs:${eventId}:${hall.id}:${readyTemplate.id}:${readyTemplate.revision}:${JSON.stringify(dayPlans)}`;
      const applied = await applyActivityMapWithPreferences(client, activityCloudScope, {
        hallId: hall.id,
        sourceId: readyTemplate.id,
        sourceRevision: readyTemplate.revision,
        dayPlans,
        operationId: stableManagementOperation(opKey),
      }, signal);
      managementAttempts.current.delete(opKey);
      let lastPublishedMapId: string | undefined;
      for (const item of applied.results) {
        updateConfiguration(item.configuration);
        const appliedDraft = item.configuration.draft ?? readyTemplate;
        setAppliedActivityTemplates(current => updateAppliedActivityMapTemplates(current, hall.id, item.eventDay, {
          eventDay: item.eventDay, template: appliedDraft, published: true,
        }));
        lastPublishedMapId = item.mapId;
      }
      setLoadAttempt(value => value + 1);
      if (lastPublishedMapId) onMapApplied(eventId, lastPublishedMapId);
      const count = applied.results.length;
      notify(count === 1
        ? t('wbAppliedOneDayPrefsNotice', { mapName: applied.results[0].mapName, hallName: hall.name })
        : t('wbAppliedMultiDayPrefsNotice', { hallName: hall.name, count }));
      return readyTemplate !== template
        ? { ok: true as const, applied, preparedTemplate: readyTemplate }
        : { ok: true as const, applied };
    });
  }

  return {
    unapplyManagedActivityMap,
    reorderManagedActivityLocations,
    applyTemplateWithPreferences,
  };
}
