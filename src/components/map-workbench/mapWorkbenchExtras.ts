import type { Dispatch, SetStateAction } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { MapTemplateFile } from '../../domain/map-template-file.ts';
import {
  draftCellCount, loadCloudMapDraftFile, loadCloudMapDraftImage, saveCloudMapDraft, type CloudMapDraft,
} from '../../lib/cloud-map-drafts.ts';
import {
  loadEventMapBackgroundReference, MapReplacementSourceMissingError, previewEventMapReplacement, replaceEventMap,
  type EventMapRow, type HallRow, type MapReplacementPreview,
} from '../../lib/event-maps.ts';
import {
  applyMapTemplateRevision, assignMapTemplateHall, reassignMapTemplateHall,
  type EventMapHallConfiguration,
} from '../../lib/map-management.ts';
import { ensureActivityMapTemplate } from '../../lib/map-library-decouple.ts';
import {
  executeMultiDayTeamTemplateApply, findTemplateBoothCodeConflicts, formatMultiDayConflicts,
  syncActivityDraftAcrossDays, type MultiDayActivitySyncResult, type MultiDayConflict,
  type MultiDayTeamApplyResult, type NumberedEventDay,
} from '../../lib/map-multiday.ts';
import { mapRequestBearer } from '../../lib/map-request-auth.ts';
import type { TemplateImage } from '../../lib/map-template-package.ts';
import {
  prepareActivityTemplateForHall, saveImportedTemplateDirectly,
} from '../../lib/map-workbench-ux.ts';
import { updateAppliedActivityMapTemplates } from '../../lib/activity-map-template-selection.ts';
import type { ActivityDayContext } from '../ActivityCalendar.tsx';
import type { TemplateLocation } from '../TemplateVenuePicker.tsx';
import type { Edit, MapDraftDirectory, MapOperations } from './useMapDraftDirectory.ts';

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

  async function assignManagedTemplateHall(template: CloudMapDraft, targetLocation: TemplateLocation): Promise<CloudMapDraft> {
    if (!capabilities?.canEditTemplates || dirty || template.eventId) {
      throw new Error('当前无法修改该模板的归属展厅。');
    }
    const hall = halls.find(row => row.id === targetLocation.hallId);
    const venue = venues.find(row => row.id === (hall?.venue_id ?? targetLocation.venueId));
    if (!hall || !venue) throw new Error('所选会场或展厅已变更，请重新读取后再试。');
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
        ? `已将「${saved.file.name}」更改至「${venue.name} · ${hall.name}」。`
        : `已将「${saved.file.name}」分配到「${venue.name} · ${hall.name}」。`);
      return saved;
    });
  }

  async function saveImportedTemplate(
    imported: { template: MapTemplateFile; image?: TemplateImage },
    targetLocation: TemplateLocation | null,
    titleOverride?: string,
    attemptKey?: string,
  ): Promise<CloudMapDraft> {
    if (!capabilities?.canEditTemplates) throw new Error('当前账号无权保存团队地图模板。');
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
      const dest = saved.location ? `「${saved.location.venueName} · ${saved.location.hallName}」` : '「未分配模板」';
      notify(`已将导入的模板「${saved.file.name}」直接保存到${dest}。`);
      return saved;
    });
  }

  async function loadActiveBoothCodesByMapId(signal: AbortSignal): Promise<Map<string, string[]> | null> {
    if (!eventId) return null;
    try {
      const bearer = await mapRequestBearer(client, userId, signal);
      const { data, error } = await client.rpc('task_entry_catalog_sparse', {
        p_team_id: teamId, p_event_id: eventId,
      }).setHeader('Authorization', bearer).abortSignal(signal);
      if (error || !data || typeof data !== 'object' || !Array.isArray((data as { halls?: unknown }).halls)) return null;
      const byMap = new Map<string, string[]>();
      for (const hall of (data as { halls: { mapId?: unknown; activeBooths?: unknown }[] }).halls) {
        if (typeof hall.mapId !== 'string' || !Array.isArray(hall.activeBooths)) continue;
        const codes: string[] = [];
        for (const booth of hall.activeBooths as { code?: unknown; hasIndependentTasks?: unknown; joinedBooth?: { hasTasks?: unknown; boothCodes?: unknown } }[]) {
          if (booth.hasIndependentTasks && typeof booth.code === 'string') codes.push(booth.code);
          if (booth.joinedBooth?.hasTasks && Array.isArray(booth.joinedBooth.boothCodes)) {
            for (const c of booth.joinedBooth.boothCodes) if (typeof c === 'string') codes.push(c);
          }
        }
        if (codes.length) byMap.set(hall.mapId, codes);
      }
      return byMap;
    } catch {
      return null;
    }
  }

  async function prepareManagedActivityTemplate(
    template: CloudMapDraft,
    hall: HallRow,
    options?: { assignUnassignedToHall?: boolean },
  ): Promise<CloudMapDraft> {
    if (template.hallId === hall.id) return template;
    if (!capabilities?.canEditTemplates) {
      throw new Error('需要团队模板编辑权限才能将未分配或其他展厅模板归入此展厅。');
    }
    const venue = venues.find(row => row.id === hall.venue_id);
    if (!venue) throw new Error('展厅所属会场已变化，请重新读取。');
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
      throw new Error('请先保存并归档地图模板，再套用到本活动。');
    }
    if (!draftCellCount(template)) throw new Error('请先在地图模板中添加摊位。');
    if (template.eventId) throw new Error('多日一键套用仅适用于团队模板库模板。');
    if (!targetDays.length) throw new Error('请至少选择一个举办日。');

    // Read-only preflight BEFORE mutating an unassigned/other-hall template so conflicts leave zero side effects.
    if (template.hallId !== hall.id) {
      const preflightConflicts = await managementMutation(async signal => {
        const full = await ensureFullCloudDraft(template, signal);
        const byMap = await loadActiveBoothCodesByMapId(signal);
        if (!byMap) return [] as MultiDayConflict[];
        const found: MultiDayConflict[] = [];
        for (const dayItem of targetDays) {
          const liveMap = activityMaps.find(row => row.hall?.id === hall.id && (row.event_day ?? null) === dayItem.date);
          if (!liveMap) continue;
          const activeCodes = byMap.get(liveMap.id);
          if (!activeCodes?.length) continue;
          const blocked = findTemplateBoothCodeConflicts(full.file, activeCodes);
          if (blocked.length > 0) found.push({ day: dayItem.date, dayNumber: dayItem.number, mapId: liveMap.id, blocked });
        }
        return found;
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
        notify(`已将「${readyTemplate.file.name}」套用到「${hall.name}」的 ${count} 个举办日。`);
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
      throw new Error('请先保存当前地图，再同步更新其他举办日。');
    }
    if (!draftCellCount(sourceDraft)) throw new Error('请先在地图中添加摊位。');
    if (!targetDays.length) throw new Error('请至少选择一个目标举办日。');

    const hallPublishedMaps = activityMaps.filter(row => row.hall?.id === hall.id);
    const sourceDay = sourceDayOverride !== undefined ? sourceDayOverride : activityDay;

    return managementMutation(async signal => {
      const fullSource = await ensureFullCloudDraft(sourceDraft, signal);
      const activeBoothCodesByMap = await loadActiveBoothCodesByMapId(signal);
      let lastPublishedMapId: string | undefined;
      let mutated = false;
      try {
        const result = await syncActivityDraftAcrossDays({
          sourceDay,
          targetDays,
          sourceDraft: fullSource,
          publishedMaps: hallPublishedMaps,
          preflightDay: activeBoothCodesByMap
            ? async (_day, map) => findTemplateBoothCodeConflicts(fullSource.file, activeBoothCodesByMap.get(map.id) ?? [])
            : undefined,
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
              if (!ensured.draft) throw new Error(`无法读取 ${day} 的活动独立副本，请刷新重试。`);
              updateConfiguration(ensured);
              targetDraft = ensured.draft;
            } else if (targetDraft.fileSummaryOnly) {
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
            managementAttempts.current.delete(saveKey);
            setDrafts(current => current
              ? { ...current, activity: [saved, ...current.activity.filter(row => row.id !== saved.id)] }
              : current);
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
        if (!result.ok) return result;
        if (lastPublishedMapId) onMapApplied(eventId, lastPublishedMapId);
        const count = result.updatedDays.length;
        notify(`已将「${fullSource.file.name}」同步更新至「${hall.name}」的 ${count} 个举办日。`);
        return result;
      } finally {
        if (mutated) setLoadAttempt(value => value + 1);
      }
    });
  }

  function formatSyncConflictNotice(result: { ok: false; conflicts: readonly MultiDayConflict[] }) {
    return `以下举办日存在无法匹配的既有任务摊位，已中止本次多日更新：\n${formatMultiDayConflicts(result.conflicts)}`;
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
