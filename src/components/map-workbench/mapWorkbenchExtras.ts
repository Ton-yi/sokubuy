import type { Dispatch, SetStateAction } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { MapTemplateFile } from '../../domain/map-template-file.ts';
import {
  CloudMapDraftConflict, draftCellCount, loadCloudMapDraftFile, loadCloudMapDraftImage, saveCloudMapDraft, type CloudMapDraft,
} from '../../lib/cloud-map-drafts.ts';
import {
  loadEventMapBackgroundReference, MapReplacementSourceMissingError, previewEventMapReplacement, replaceEventMap,
  type EventMapRow, type HallRow, type MapReplacementPreview,
} from '../../lib/event-maps.ts';
import {
  applyMapTemplateRevision, assignMapTemplateHall, copyActivityDraftToDay, reassignMapTemplateHall,
  type EventMapHallConfiguration,
} from '../../lib/map-management.ts';
import { ensureActivityMapTemplate } from '../../lib/map-library-decouple.ts';
import {
  executeMultiDayTeamTemplateApply, loadMultiDayBoothConflicts,
  syncActivityDraftAcrossDays, type MultiDayActivitySyncResult, type MultiDayConflict,
  type MultiDayTeamApplyResult, type NumberedEventDay,
} from '../../lib/map-multiday.ts';
import type { TemplateImage } from '../../lib/map-template-package.ts';
import {
  prepareActivityTemplateForHall, saveImportedTemplateDirectly,
} from '../../lib/map-workbench-ux.ts';
import { updateAppliedActivityMapTemplates } from '../../lib/activity-map-template-selection.ts';
import type { ActivityDayContext } from '../ActivityCalendar.tsx';
import type { TemplateLocation } from '../TemplateVenuePicker.tsx';
import type { Edit, MapDraftDirectory, MapOperations } from './useMapDraftDirectory.ts';
import { getLocale } from '../../i18n/index.ts';
import { getMapsTranslator, mapsFormatMultiDayConflicts } from '../../i18n/maps.ts';

type MapWorkbenchExtrasOptions = {
  directory: Pick<
    MapDraftDirectory,
    'capabilities' | 'halls' | 'venues' | 'drafts' | 'configurations' | 'activityMaps' |
    'ensureFullCloudDraft' | 'setDrafts' | 'setAppliedActivityTemplates' | 'setLoadAttempt' | 'activityDay'
  >;
  operations: Pick<
    MapOperations,
    'managementMutation' | 'templateCloudScope' | 'activityCloudScope' | 'stableManagementOperation' |
    'managementAttempts'
  >;
  client: SupabaseClient;
  teamId: string;
  userId: string;
  eventId: string | undefined;
  dirty: boolean;
  canApplyActivity: boolean;
  activityDayContext: ActivityDayContext | undefined;
  updateConfiguration: (result: EventMapHallConfiguration) => void;
  finishApplication: (result: EventMapHallConfiguration, mapName: string) => void;
  onMapApplied: (eventId: string, mapId: string) => void;
  setEdit: Dispatch<SetStateAction<Edit | null>>;
  notify: (message: string) => void;
};

export function createMapWorkbenchExtraActions({
  directory, operations, client, teamId, userId, eventId, dirty, canApplyActivity, activityDayContext,
  updateConfiguration, finishApplication, onMapApplied, setEdit, notify,
}: MapWorkbenchExtrasOptions) {
  const {
    capabilities, halls, venues, configurations, activityMaps, ensureFullCloudDraft,
    setDrafts, setAppliedActivityTemplates, setLoadAttempt, activityDay,
  } = directory;
  const {
    managementMutation, templateCloudScope, activityCloudScope, stableManagementOperation,
    managementAttempts,
  } = operations;

  function upsertTeamTemplate(saved: CloudMapDraft) {
    setDrafts(current => current
      ? { ...current, template: [saved, ...current.template.filter(row => row.id !== saved.id)] }
      : current);
  }

  const t = () => getMapsTranslator(getLocale());
  async function assignManagedTemplateHall(template: CloudMapDraft, targetLocation: TemplateLocation): Promise<CloudMapDraft> {
    if (!capabilities?.canEditTemplates || dirty || template.eventId) {
      throw new Error(t()('wbCannotAssignHallError'));
    }
    const hall = halls.find(row => row.id === targetLocation.hallId);
    const venue = venues.find(row => row.id === (hall?.venue_id ?? targetLocation.venueId));
    if (!hall || !venue) throw new Error(t()('wbLocationChangedRetryError'));
    return managementMutation(async signal => {
      const full = await ensureFullCloudDraft(template, signal);
      // Any template with a non-empty hallId (including deleted/orphaned halls) must use reassignMapTemplateHall.
      const alreadyAssigned = Boolean(full.hallId);
      const key = `assign-hall:${full.id}:${full.revision}:${hall.id}`;
      const operation = stableManagementOperation(key);
      const saved = alreadyAssigned
        ? await reassignMapTemplateHall(client, templateCloudScope, full, hall, venue, operation, signal)
        : await assignMapTemplateHall(client, templateCloudScope, full, hall, venue, operation, signal);
      managementAttempts.current.delete(key);
      upsertTeamTemplate(saved);
      setEdit(current => current?.id === saved.id
        ? { ...current, revision: saved.revision, location: saved.location, hallId: saved.hallId, venueId: saved.venueId, savedAt: saved.savedAt }
        : current);
      notify(alreadyAssigned
        ? t()('wbReassignedHallNotice', { name: saved.file.name, venue: venue.name, hall: hall.name })
        : t()('wbAssignedHallNotice', { name: saved.file.name, venue: venue.name, hall: hall.name }));
      return saved;
    });
  }

  async function saveImportedTemplate(
    imported: { template: MapTemplateFile; image?: TemplateImage },
    targetLocation: TemplateLocation | null,
    titleOverride?: string,
    attemptKey?: string,
  ): Promise<CloudMapDraft> {
    if (!capabilities?.canEditTemplates) throw new Error(t()('wbNoSaveTeamTemplatePermError'));
    const keyBase = attemptKey || `import:${titleOverride ?? imported.template.name}:${targetLocation?.hallId ?? 'none'}:${imported.template.cells.length}`;
    const draftId = stableManagementOperation(`${keyBase}:id`);
    const opId = stableManagementOperation(`${keyBase}:op`);
    return managementMutation(async signal => {
      const saved = await saveImportedTemplateDirectly(
        client,
        templateCloudScope,
        imported,
        { location: targetLocation, name: titleOverride, draftId, operationId: opId },
        signal,
      );
      managementAttempts.current.delete(`${keyBase}:id`);
      managementAttempts.current.delete(`${keyBase}:op`);
      upsertTeamTemplate(saved);
      const dest = saved.location
        ? t()('wbDestLocation', { venue: saved.location.venueName, hall: saved.location.hallName })
        : t()('wbDestUnassigned');
      notify(t()('wbSavedImportNotice', { name: saved.file.name, dest }));
      return saved;
    });
  }

  async function prepareManagedActivityTemplate(
    template: CloudMapDraft,
    hall: HallRow,
    options?: { assignUnassignedToHall?: boolean },
  ): Promise<CloudMapDraft> {
    if (template.hallId === hall.id) return template;
    if (!capabilities?.canEditTemplates) {
      throw new Error(t()('wbPrepareCrossHallPermError'));
    }
    const venue = venues.find(row => row.id === hall.venue_id);
    if (!venue) throw new Error(t()('wbHallParentVenueChangedError'));
    return managementMutation(async signal => {
      const full = await ensureFullCloudDraft(template, signal);
      const key = `prepare-activity-tpl:${full.id}:${full.revision}:${hall.id}:${options?.assignUnassignedToHall ?? true}`;
      const opId = stableManagementOperation(key);
      const copyDraftId = stableManagementOperation(`${key}:copyId`);
      const prepared = await prepareActivityTemplateForHall(
        client,
        templateCloudScope,
        full,
        hall,
        venue,
        {
          assignUnassignedInPlace: options?.assignUnassignedToHall ?? true,
          operationId: opId,
          copyDraftId,
        },
        signal,
      );
      managementAttempts.current.delete(key);
      managementAttempts.current.delete(`${key}:copyId`);
      upsertTeamTemplate(prepared.template);
      return prepared.template;
    });
  }

  async function replaceOneDayMap(
    draft: CloudMapDraft,
    map: EventMapRow,
    preview: MapReplacementPreview,
    operationKey: string,
    signal: AbortSignal,
  ) {
    const operation = stableManagementOperation(operationKey);
    const target = {
      teamId,
      eventId: eventId!,
      mapId: map.id,
      templateId: draft.id,
      templateRevision: draft.revision,
      expectedUserId: userId,
      expectedVersionId: preview.template_version_id,
      operationId: operation,
    };
    try {
      return await replaceEventMap(client, { ...target, reuseDraftBackground: true }, signal);
    } catch (cause) {
      if (!(cause instanceof MapReplacementSourceMissingError) || !draft.imageHash) throw cause;
      const imageScope = draft.eventId ? activityCloudScope : templateCloudScope;
      if (!imageScope) throw cause;
      const image = await loadCloudMapDraftImage(client, imageScope, draft, signal);
      if (!image) throw cause;
      return replaceEventMap(client, { ...target, image, reuseDraftBackground: false }, signal);
    }
  }

  async function applyTemplateMultiDay(
    template: CloudMapDraft,
    hall: HallRow,
    targetDays: readonly NumberedEventDay[],
    options?: { assignUnassignedToHall?: boolean },
  ): Promise<MultiDayTeamApplyResult> {
    if (dirty || !activityCloudScope || !eventId || !canApplyActivity || ('localOnly' in template && template.localOnly)) {
      throw new Error(t()('wbApplySaveArchiveError'));
    }
    if (!draftCellCount(template)) throw new Error(t()('wbApplyAddBoothsError'));
    if (template.eventId) throw new Error(t()('wbMultiDayTeamOnlyError'));
    if (!targetDays.length) throw new Error(t()('wbSelectOneDayError'));

    // Read-only preflight BEFORE mutating an unassigned/other-hall template so conflicts leave zero side effects.
    if (template.hallId !== hall.id) {
      const preflightConflicts = await managementMutation(async signal => {
        const full = await ensureFullCloudDraft(template, signal);
        return loadMultiDayBoothConflicts({ client, teamId, eventId, userId }, full.file,
          hall.id, targetDays, activityMaps, signal);
      });
      if (preflightConflicts.length > 0) {
        return { ok: false, conflicts: preflightConflicts };
      }
    }

    const readyTemplate = template.hallId === hall.id
      ? template
      : await prepareManagedActivityTemplate(template, hall, options);

    return managementMutation(async signal => {
      let lastPublishedMapId: string | undefined;
      let mutated = false;
      try {
        const result = await executeMultiDayTeamTemplateApply({
          targetDays,
          hallId: hall.id,
          template: readyTemplate,
          configurations,
          publishedMaps: activityMaps,
          previewReplacement: (_day, map) => previewEventMapReplacement(client, {
            teamId, eventId, mapId: map.id, templateId: readyTemplate.id, templateRevision: readyTemplate.revision,
            expectedUserId: userId,
          }, signal),
          applyNewDay: async (day, expectedConfigurationRevision, operationKey) => {
            mutated = true;
            const applied = await applyMapTemplateRevision(client, activityCloudScope, {
              hallId: hall.id,
              eventDay: day,
              templateId: readyTemplate.id,
              templateRevision: readyTemplate.revision,
              expectedConfigurationRevision,
              operationId: stableManagementOperation(operationKey),
            }, signal);
            managementAttempts.current.delete(operationKey);
            const appliedDraft = applied.draft ?? readyTemplate;
            updateConfiguration(applied);
            setAppliedActivityTemplates(current => updateAppliedActivityMapTemplates(current, hall.id, applied.eventDay, {
              eventDay: applied.eventDay, template: appliedDraft, published: true,
            }));
            if (applied.publishedMapId) lastPublishedMapId = applied.publishedMapId;
          },
          replaceExistingDay: async (_day, map, preview, operationKey) => {
            mutated = true;
            const replaced = await replaceOneDayMap(readyTemplate, map, preview, operationKey, signal);
            managementAttempts.current.delete(operationKey);
            lastPublishedMapId = replaced.id;
          },
        });
        if (!result.ok) {
          return readyTemplate !== template ? { ...result, preparedTemplate: readyTemplate } : result;
        }
        if (lastPublishedMapId) onMapApplied(eventId, lastPublishedMapId);
        const count = result.appliedDays.length + result.replacedDays.length;
        notify(t()('wbAppliedMultiDayNotice', { name: readyTemplate.file.name, hallName: hall.name, count }));
        return result;
      } finally {
        if (mutated) setLoadAttempt(value => value + 1);
      }
    });
  }

  async function syncActivityMapAcrossDays(
    sourceDraft: CloudMapDraft,
    hall: HallRow,
    targetDays: readonly NumberedEventDay[],
    sourceDayOverride?: string | null,
  ): Promise<MultiDayActivitySyncResult> {
    if (dirty || !activityCloudScope || !eventId || !canApplyActivity) {
      throw new Error(t()('wbSaveBeforeSyncDaysError'));
    }
    if (!draftCellCount(sourceDraft)) throw new Error(t()('wbAddBoothsFirstError'));
    if (!targetDays.length) throw new Error(t()('wbSelectTargetDayError'));

    const hallPublishedMaps = activityMaps.filter(row => row.hall?.id === hall.id);
    const sourceDay = sourceDayOverride !== undefined ? sourceDayOverride : activityDay;

    return managementMutation(async signal => {
      const fullSource = await ensureFullCloudDraft(sourceDraft, signal);
      const conflicts = await loadMultiDayBoothConflicts({ client, teamId, eventId, userId }, fullSource.file,
        hall.id, targetDays, hallPublishedMaps, signal);
      if (conflicts.length) return { ok: false as const, conflicts };
      const staged: { day: string; original: CloudMapDraft; revision: number }[] = [];
      const showDraft = (saved: CloudMapDraft) => setDrafts(current => current
        ? { ...current, activity: [saved, ...current.activity.filter(row => row.id !== saved.id)] }
        : current);
      let lastPublishedMapId: string | undefined;
      let mutated = false;
      try {
        const result = await syncActivityDraftAcrossDays({
          sourceDay,
          targetDays,
          sourceDraft: fullSource,
          publishedMaps: hallPublishedMaps,
          applyEmptyDay: async day => {
            const expectedConfigurationRevision = configurations.find(row => row.hall.id === hall.id && row.eventDay === day)?.configurationRevision ?? 0;
            const key = `sync-copy:${eventId}:${day}:${hall.id}:${fullSource.id}:${fullSource.revision}:${expectedConfigurationRevision}`;
            mutated = true;
            const target = { hallId: hall.id, eventDay: day, expectedConfigurationRevision, operationId: stableManagementOperation(key) };
            const applied = fullSource.eventId
              ? await copyActivityDraftToDay(client, activityCloudScope, { ...target, draftId: fullSource.id, draftRevision: fullSource.revision }, signal)
              : await applyMapTemplateRevision(client, activityCloudScope, { ...target, templateId: fullSource.id, templateRevision: fullSource.revision }, signal);
            managementAttempts.current.delete(key);
            updateConfiguration(applied);
            if (applied.draft) {
              const saved = applied.draft;
              setAppliedActivityTemplates(current => updateAppliedActivityMapTemplates(current, hall.id, day, {
                eventDay: day, template: saved, published: true,
              }));
            }
            lastPublishedMapId = applied.publishedMapId ?? lastPublishedMapId;
            return key;
          },
          prepareTargetDraft: async (day, liveMap) => {
            mutated = true;
            const existingConfig = configurations.find(row => row.hall.id === hall.id && row.eventDay === day);
            let targetDraft = existingConfig?.draft;
            if (!targetDraft || !targetDraft.eventId) {
              let legacyBackground: { bucket: string; path: string } | undefined;
              if (!targetDraft) {
                const bgRef = await loadEventMapBackgroundReference(client, { teamId, eventId, mapId: liveMap.id }, signal);
                if (bgRef?.path && bgRef.bucket !== 'stallrun-map-drafts') {
                  legacyBackground = { bucket: bgRef.bucket, path: bgRef.path };
                }
              }
              const ensureKey = `sync-ensure:${eventId}:${day}:${hall.id}:${liveMap.id}`;
              const ensured = await ensureActivityMapTemplate(client, activityCloudScope, {
                hallId: hall.id,
                eventDay: day,
                operationId: stableManagementOperation(ensureKey),
                legacyBackground,
              }, signal);
              managementAttempts.current.delete(ensureKey);
              if (!ensured.draft) throw new Error(t()('wbReadDayCopyError', { day }));
              updateConfiguration(ensured);
              targetDraft = ensured.draft;
            }
            if (targetDraft.fileSummaryOnly) {
              targetDraft = await loadCloudMapDraftFile(client, activityCloudScope, targetDraft.id, targetDraft.revision, signal);
            }
            const saveKey = `sync-save:${eventId}:${day}:${targetDraft.id}:${targetDraft.revision}:${fullSource.id}:${fullSource.revision}`;
            const saved = await saveCloudMapDraft(client, activityCloudScope, {
              id: targetDraft.id,
              revision: targetDraft.revision,
              file: fullSource.file,
              location: targetDraft.location ?? fullSource.location,
              image: fullSource.image,
              imageHash: fullSource.imageHash,
              imagePath: fullSource.imagePath,
              operationId: stableManagementOperation(saveKey),
            }, signal);
            staged.push({ day, original: targetDraft, revision: saved.revision });
            managementAttempts.current.delete(saveKey);
            showDraft(saved);
            return saved;
          },
          previewReplacement: (_day, map, draft) => previewEventMapReplacement(client, {
            teamId, eventId, mapId: map.id, templateId: draft.id, templateRevision: draft.revision,
            expectedUserId: userId,
          }, signal),
          replaceExistingDay: async (_day, map, draft, preview, operationKey) => {
            mutated = true;
            const replaced = await replaceOneDayMap(draft, map, preview, operationKey, signal);
            managementAttempts.current.delete(operationKey);
            lastPublishedMapId = replaced.id;
          },
        });
        if (!result.ok) {
          // A blocked preview guarantees no live replacement was attempted. Restore only
          // acknowledged draft saves, using their revisions so another edit always wins.
          const warnings: string[] = [];
          for (const { day, original, revision } of staged) {
            const restoreKey = `sync-restore:${eventId}:${day}:${original.id}:${revision}`;
            try {
              const restored = await saveCloudMapDraft(client, activityCloudScope, {
                id: original.id, revision, file: original.file, location: original.location,
                imageHash: original.imageHash, imagePath: original.imagePath,
                image: original.imageHash ? undefined : original.image,
                operationId: stableManagementOperation(restoreKey),
              }, signal);
              managementAttempts.current.delete(restoreKey);
              showDraft(restored);
            } catch (cause) {
              warnings.push(cause instanceof CloudMapDraftConflict
                ? t()('wbRestoreConflictWarn', { day })
                : t()('wbRestoreUnconfirmedWarn', { day }));
            }
          }
          if (warnings.length) throw new Error([formatSyncConflictNotice(result), ...warnings].join('\n'));
          return result;
        }
        if (lastPublishedMapId) onMapApplied(eventId, lastPublishedMapId);
        const count = result.updatedDays.length;
        notify(t()('wbSyncedMultiDayNotice', { name: fullSource.file.name, hallName: hall.name, count }));
        return result;
      } finally {
        if (mutated) setLoadAttempt(value => value + 1);
      }
    });
  }

  function formatSyncConflictNotice(result: { ok: false; conflicts: readonly MultiDayConflict[] }) {
    return t()('wbMultiDayConflictHeader', { details: mapsFormatMultiDayConflicts(t(), result.conflicts) });
  }

  // Expose finishApplication/activityDayContext usage cleanly for type completeness.
  void finishApplication;
  void activityDayContext;

  return {
    assignManagedTemplateHall,
    saveImportedTemplate,
    prepareManagedActivityTemplate,
    applyTemplateMultiDay,
    syncActivityMapAcrossDays,
    formatSyncConflictNotice,
  };
}
