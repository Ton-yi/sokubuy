import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { MapReplacementSourceMissingError, type EventMapRow, type HallRow, type MapReplacementPreview } from '../../lib/event-maps.ts';
import { applySavedActivityMap, type EventMapHallConfiguration } from '../../lib/map-management.ts';
import { updateAppliedActivityMapTemplates } from '../../lib/activity-map-template-selection.ts';
import {
  activityDraftLabel, activityUnsyncedEditLabel, canStartEditorActivityApply, eventDayLabel, liveMapLabel,
  replacementCheckKey, replacementConfirmState, teamTemplateLabel,
} from '../../lib/activity-map-template-ux.ts';
import type { SaveActivityMapToLibrarySource } from '../../lib/map-library-decouple.ts';
import type { CloudMapDraft } from '../../lib/cloud-map-drafts.ts';
import { hallAssociatedOnDay, type MultiDayActivitySyncResult, type MultiDayConflict, type NumberedEventDay } from '../../lib/map-multiday.ts';
import type { ActivityDayContext } from '../ActivityCalendar.tsx';
import type { MapWorkbenchDialog, Target, Draft, Edit, SaveReason, MapDraftDirectory, MapOperations } from './useMapDraftDirectory.ts';

type Options = {
  directory: Pick<MapDraftDirectory,
    'halls' | 'configurations' | 'activeConfigurations' | 'activityMaps' | 'appliedActivityTemplates' | 'activityDay' |
    'activityLoading' | 'capabilities' | 'drafts' | 'venues' | 'setAppliedActivityTemplates'>;
  operations: Pick<MapOperations,
    'busy' | 'syncing' | 'editingCell' | 'setError' | 'activityCloudScope' | 'managementMutation' |
    'stableManagementOperation'>;
  edit: Edit | null;
  activeMapForHall: (hallId: string) => EventMapRow | undefined;
  mode: Target;
  saved: Draft | undefined;
  eventId: string | undefined;
  canApplyActivity: boolean;
  fileValidationError: string;
  locked: boolean;
  entryDisabled: boolean | undefined;
  dirty: boolean;
  activityDayContext: ActivityDayContext | undefined;
  dialog: MapWorkbenchDialog;
  previewActivityMapReplacement: (template: CloudMapDraft, map: EventMapRow) => Promise<MapReplacementPreview>;
  setDialog: Dispatch<SetStateAction<MapWorkbenchDialog>>;
  pinTemplateForLegacyReplacement: (template: CloudMapDraft) => Promise<void>;
  persist: (reason?: SaveReason) => Promise<Draft | undefined>;
  setEditorSaveToLibrarySource: Dispatch<SetStateAction<SaveActivityMapToLibrarySource | null>>;
  applyTemplate: (template: CloudMapDraft, hall: HallRow, replacement?: { map: EventMapRow; preview: MapReplacementPreview; }) => Promise<void>;
  client: SupabaseClient;
  finishApplication: (result: EventMapHallConfiguration, mapName: string) => void;
  onWorkspaceChange: (open: boolean) => void;
  replaceAppliedMap: (template: CloudMapDraft, map: EventMapRow, preview: MapReplacementPreview) => Promise<void>;
  syncActivityMapAcrossDays?: (
    sourceDraft: CloudMapDraft,
    hall: HallRow,
    targetDays: readonly NumberedEventDay[],
    sourceDayOverride?: string | null,
  ) => Promise<MultiDayActivitySyncResult>;
};

export function useActivityMapApplication({
  directory, operations, edit, activeMapForHall, mode, saved, eventId, canApplyActivity, fileValidationError,
  locked, entryDisabled, dirty, activityDayContext, dialog, previewActivityMapReplacement, setDialog,
  pinTemplateForLegacyReplacement, persist, setEditorSaveToLibrarySource, applyTemplate, client,
  finishApplication, onWorkspaceChange, replaceAppliedMap, syncActivityMapAcrossDays
}: Options) {
  const {
    busy, syncing, editingCell, setError, activityCloudScope, managementMutation, stableManagementOperation
  } = operations;
  const {
    halls, configurations, activeConfigurations, activityMaps, appliedActivityTemplates, activityDay, activityLoading,
    capabilities, drafts, venues, setAppliedActivityTemplates
  } = directory;
  const [applyDay, setApplyDay] = useState<{ date: string | null; number: number }>();
  const [applyCheck, setApplyCheck] = useState<{ key: string; status: 'checking' | 'error' | 'needs-legacy-pin' } | { key: string; status: 'ready'; preview: MapReplacementPreview }>();
  const activeApplyCheck = useRef<string | undefined>(undefined);
  const [returnToActivity, setReturnToActivity] = useState(true);
  const [syncOtherDays, setSyncOtherDays] = useState(false);
  const [selectedSyncDates, setSelectedSyncDates] = useState<string[]>([]);
  const [multiDaySyncConflicts, setMultiDaySyncConflicts] = useState<MultiDayConflict[]>([]);

  // Prefer the edited location so a not-yet-saved hall choice is honoured by "save and apply"; after saving both agree.
  const currentHallId = edit?.location?.hallId ?? edit?.hallId;
  const currentHall = currentHallId ? halls.find(hall => hall.id === currentHallId) : undefined;
  const currentConfiguration = currentHall ? activeConfigurations.find(row => row.hall.id === currentHall.id) : undefined;
  const currentLiveMap = currentHall
    ? activityMaps.find(map => map.id === currentConfiguration?.publishedMapId) ?? activeMapForHall(currentHall.id) : undefined;
  const otherDays = currentHall && mode === 'activity'
    ? (activityDayContext?.numberedDays ?? []).filter(day => day.date !== activityDay).map(day => ({
      ...day, associated: hallAssociatedOnDay(currentHall.id, day.date, configurations, activityMaps),
    })) : [];
  const selectedOtherDays = otherDays.filter(day => selectedSyncDates.includes(day.date));
  const hallHasAppliedMap = Boolean(currentConfiguration?.publishedMapId || currentLiveMap);
  const draftMatchesDay = mode === 'template' || Boolean(currentConfiguration?.draft && currentConfiguration.draft.id === edit?.id &&
    currentConfiguration.draft.revision === saved?.revision);
  // Both team templates (via Copy & Detach) and decoupled independent activity drafts can hot-update an existing live map.
  const replacingLiveMap = hallHasAppliedMap;
  const currentLiveUse = currentHall ? appliedActivityTemplates.find(use => use.published && use.eventDay === activityDay && use.template.hallId === currentHall.id) : undefined;
  const canApplyCurrent = Boolean(eventId && canApplyActivity && edit && currentHall && saved && saved.revision === edit.revision &&
    !saved.localOnly && edit.file.cells.length && !fileValidationError && !locked && !entryDisabled && !activityLoading && draftMatchesDay);
  const applyNeedsSave = Boolean(edit && (dirty || edit.localOnly || !saved || saved.revision !== edit.revision));
  const canSaveForApply = Boolean(mode === 'activity' ? capabilities?.canEditActivity : capabilities?.canEditTemplates);
  const canStartApply = canStartEditorActivityApply({
    eventId, canApplyActivity, mode, hasEdit: Boolean(edit), hasCurrentHall: Boolean(currentHall), hasDrafts: Boolean(drafts),
    cellCount: edit?.file.cells.length ?? 0, fileValidationError, busy, syncing, editingCell, entryDisabled: Boolean(entryDisabled),
    activityLoading, applyNeedsSave, canSaveForApply, hallHasAppliedMap,
    activityDraftMatchesHall: Boolean(currentConfiguration?.draft?.id === edit?.id),
  });
  const activityDayLabel = eventDayLabel(activityDayContext?.number ?? 1, activityDay);
  const canSaveEditorToLibrary = Boolean(
    mode === 'activity' && eventId && edit && currentHall &&
    capabilities?.canEditTemplates && capabilities?.canEditActivity &&
    !fileValidationError && !busy && !syncing && !editingCell && !entryDisabled && !activityLoading &&
    (edit.revision > 0 || (edit.file.cells.length > 0 && !applyNeedsSave) || canSaveForApply),
  );
  const liveStatus = eventId && capabilities?.canReadActivity && edit && currentHall && !activityLoading
    ? mode === 'activity'
      ? hallHasAppliedMap
        ? typeof currentConfiguration?.publishedDraftRevision === 'number'
          ? !applyNeedsSave && edit.revision <= currentConfiguration.publishedDraftRevision
            ? { label: liveMapLabel(activityDayLabel, currentConfiguration.publishedDraftRevision), tone: 'current' as const }
            : { label: activityUnsyncedEditLabel(currentConfiguration.publishedDraftRevision, edit.revision), tone: 'stale' as const }
          : { label: `${activityDayLabel}现场地图待更新`, tone: 'stale' as const }
        : { label: `${activityDayLabel}尚未套用到现场`, tone: 'none' as const }
      : hallHasAppliedMap
        ? currentLiveUse
          ? currentLiveUse.template.eventId && typeof currentConfiguration?.publishedDraftRevision !== 'number'
            ? { label: `${activityDayLabel}线上 · ${currentLiveUse.template.file.name}`, tone: 'stale' as const }
            : { label: liveMapLabel(activityDayLabel, currentConfiguration?.publishedDraftRevision ?? currentLiveUse.template.revision,
              currentLiveUse.template.id === edit.id ? undefined : currentLiveUse.template.file.name),
            tone: 'stale' as const }
          : { label: `${activityDayLabel}现场已有地图`, tone: 'stale' as const }
        : { label: `${activityDayLabel}尚未套用此展厅地图`, tone: 'none' as const }
    : undefined;
  const liveStatusHint = mode === 'activity'
    ? liveStatus?.tone === 'current'
      ? '此活动独立模板与现场生效地图一致，不会影响团队模板库。'
      : liveStatus?.tone === 'stale'
        ? '此活动独立模板的修改仅影响本活动。点击「更新本活动地图」即可同步到现场。'
        : liveStatus ? '保存活动独立模板后，可点击「套用到本活动」让成员在现场使用。' : undefined
    : liveStatus?.tone === 'stale'
      ? '团队模板库与活动地图相互独立。点击「更新本活动地图」会复制当前版本替换现场地图。'
      : liveStatus ? '保存团队模板后，可点击「套用到本活动」复制为本活动独立地图。' : undefined;
  const replacementTarget = dialog === 'apply' && replacingLiveMap && currentLiveMap && saved && !saved.localOnly && saved.revision === edit?.revision
    ? { template: saved, map: currentLiveMap, key: replacementCheckKey(saved, currentLiveMap.id) } : undefined;
  const applyCheckCurrent = replacementTarget && applyCheck?.key === replacementTarget.key ? applyCheck : undefined;
  const applyPreview = applyCheckCurrent?.status === 'ready' ? applyCheckCurrent.preview : undefined;
  const applyChecking = applyCheckCurrent?.status === 'checking';
  const applyGate = replacementConfirmState(replacingLiveMap, applyPreview);

  // Opening the update dialog runs the booth-match preview automatically; results for a closed/changed dialog are dropped.
  useEffect(() => {
    if (!replacementTarget || !canApplyCurrent || applyDay?.date !== activityDay || applyCheck?.key === replacementTarget.key) return;
    const { key, template, map } = replacementTarget;
    activeApplyCheck.current = key;
    setApplyCheck({ key, status: 'checking' });
    void (async () => {
      try {
        const preview = await previewActivityMapReplacement(template, map);
        setApplyCheck(current => current?.key === key ? { key, status: 'ready', preview } : current);
      } catch (cause) {
        const needsLegacyPin = cause instanceof MapReplacementSourceMissingError && !template.eventId;
        setApplyCheck(current => current?.key === key ? { key, status: needsLegacyPin ? 'needs-legacy-pin' : 'error' } : current);
        if (activeApplyCheck.current === key && !(cause instanceof DOMException && cause.name === 'AbortError')) {
          setError(needsLegacyPin
            ? '当前数据库尚未完成解耦升级，核对摊位前需先将此模板加入本活动。'
            : cause instanceof Error ? cause.message : '摊位匹配暂时无法核对，请重试。');
        }
      }
    })();
  }, [replacementTarget?.key, canApplyCurrent, applyDay?.date, activityDay, applyCheck?.key]);

  function closeApplyDialog() {
    activeApplyCheck.current = undefined;
    setApplyCheck(undefined);
    setSyncOtherDays(false);
    setMultiDaySyncConflicts([]);
    setDialog(null);
  }

  function retryApplyCheck() {
    activeApplyCheck.current = undefined;
    setError('');
    setApplyCheck(undefined);
  }

  async function pinLegacyAndRetryApplyCheck() {
    if (!replacementTarget || busy) return;
    setError('');
    try {
      await pinTemplateForLegacyReplacement(replacementTarget.template);
      retryApplyCheck();
    } catch (cause) {
      if (!(cause instanceof DOMException && cause.name === 'AbortError')) {
        setError(cause instanceof Error ? cause.message : '加入活动模板失败，请重试。');
      }
    }
  }

  /** Top-bar entry: saves first when needed, then opens the apply/update dialog against the freshly saved revision. */
  async function startActivityApply() {
    if (!canStartApply) return;
    setError('');
    const day = { date: activityDay, number: activityDayContext?.number ?? 1 };
    // `persist` updates state; the dialog reads the saved revision from the next render instead of this closure.
    if (applyNeedsSave && !(await persist('manual'))) return;
    activeApplyCheck.current = undefined;
    setApplyCheck(undefined);
    setSyncOtherDays(false);
    setMultiDaySyncConflicts([]);
    setSelectedSyncDates(otherDays.filter(entry => entry.associated).map(entry => entry.date));
    setApplyDay(day);
    setDialog('apply');
  }

  async function startEditorSaveToLibrary() {
    if (!canSaveEditorToLibrary || !currentHall || !edit) return;
    setError('');
    let targetDraft: Draft | undefined = saved;
    if (applyNeedsSave) {
      targetDraft = await persist('manual');
      if (!targetDraft) return;
    }
    if (!targetDraft || targetDraft.revision < 1 || !targetDraft.eventId) return;
    const venueName = venues.find(row => row.id === currentHall.venue_id)?.name ?? edit.location?.venueName;
    setEditorSaveToLibrarySource({
      kind: 'activity_draft',
      draft: targetDraft,
      hall: currentHall,
      venueName,
      eventDay: activityDay,
      dayLabel: activityDayLabel,
    });
    setDialog('save-to-library');
  }

  async function applyCurrentMap() {
    if (!canApplyCurrent || !saved || !currentHall || !activityCloudScope || !applyDay || applyDay.date !== activityDay || replacingLiveMap) return;
    try {
      if (mode === 'template') await applyTemplate(saved, currentHall);
      else {
        if (!currentConfiguration) return;
        const expectedConfigurationRevision = currentConfiguration.configurationRevision;
        const result = await managementMutation(signal => applySavedActivityMap(client, activityCloudScope, {
          hallId: currentHall.id, eventDay: activityDay, draftId: saved.id, draftRevision: saved.revision, expectedConfigurationRevision,
          operationId: stableManagementOperation(`apply-saved:${eventId}:${activityDay ?? ''}:${saved.id}:${saved.revision}:${expectedConfigurationRevision}`),
        }, signal));
        const appliedDraft = result.draft ?? saved;
        finishApplication(result, appliedDraft.file.name);
        setAppliedActivityTemplates(current => updateAppliedActivityMapTemplates(current, currentHall.id, result.eventDay,
          { eventDay: result.eventDay, template: appliedDraft, published: true }));
      }
      closeApplyDialog();
      if (returnToActivity) onWorkspaceChange(false);
    } catch (cause) {
      if (!(cause instanceof DOMException && cause.name === 'AbortError')) {
        setError(cause instanceof Error ? cause.message : '套用结果尚未确认，请重试。');
      }
    }
  }

  /** Hot-updates the live day map (and optionally syncs other published days atomically after full pre-flight). */
  async function updateCurrentMap() {
    if (!canApplyCurrent || !replacementTarget || !applyDay || applyDay.date !== activityDay) return;
    const preview = applyPreview;
    if (!applyGate.allowed || !preview || preview.blocked.length) return;
    setMultiDaySyncConflicts([]);
    try {
      if (mode === 'activity' && syncOtherDays && selectedOtherDays.length > 0 && currentHall && syncActivityMapAcrossDays && applyDay.date) {
        const currentDayEntry: NumberedEventDay = { date: applyDay.date, number: applyDay.number };
        const result = await syncActivityMapAcrossDays(
          replacementTarget.template,
          currentHall,
          [currentDayEntry, ...selectedOtherDays],
          activityDay,
        );
        if (!result.ok) {
          setMultiDaySyncConflicts(result.conflicts);
          return;
        }
      } else {
        await replaceAppliedMap(replacementTarget.template, replacementTarget.map, preview);
      }
      closeApplyDialog();
      if (returnToActivity) onWorkspaceChange(false);
    } catch (cause) {
      if (!(cause instanceof DOMException && cause.name === 'AbortError')) {
        setError(cause instanceof Error ? cause.message : '活动地图更新结果尚未确认，请重试。');
      }
    }
  }

  const applyHint = activityLoading ? '正在读取当天的活动地图。'
    : !currentHall ? '请先设置团队会场与展厅。'
    : !edit?.file.cells.length ? '请先添加摊位。'
    : fileValidationError ? '请先修正地图中的无效内容。'
    : mode === 'activity' && currentConfiguration?.draft?.id !== edit?.id ? '请先选择这份活动独立模板对应的举办日。'
    : applyNeedsSave && !canSaveForApply ? '当前账号不能保存此地图。'
    : '请先完成当前操作。';
  const applyActionHint = replacingLiveMap
    ? mode === 'template'
      ? `${applyNeedsSave ? '保存团队模板后' : ''}将复制为本活动独立副本并自动核对摊位匹配，再替换${activityDayLabel}现场地图。`
      : `${applyNeedsSave ? '保存最新修订后' : ''}自动核对摊位匹配，再更新${activityDayLabel}现场地图（不影响团队模板库）。`
    : mode === 'template'
      ? `${applyNeedsSave ? '保存后' : ''}将复制为本活动独立模板并套用到${activityDayLabel}现场，后续修改互不影响。`
      : `${applyNeedsSave ? '保存后' : ''}套用到${activityDayLabel}现场，成员即可使用这张地图。`;
  const saveToLibraryHint = !currentHall ? '请先确定所属会场与展厅。'
    : fileValidationError ? '请先修正地图中的无效内容。'
    : applyNeedsSave ? '将先保存活动修改，再选择另存为新模板或覆盖团队既有模板。'
    : '将本活动独立地图反向回存至团队模板库（可另存新模板或覆盖既有模板）。';
  const editRevisionLabel = edit
    ? mode === 'activity'
      ? edit.revision > 0 ? activityDraftLabel(activityDayLabel, edit.revision) : `${activityDayLabel}活动独立模板（尚未保存）`
      : edit.revision && !edit.localOnly ? teamTemplateLabel(edit.revision) : '团队模板库（尚未保存）'
    : undefined;
  return {
    editRevisionLabel, liveStatus, liveStatusHint, canSaveEditorToLibrary, saveToLibraryHint,
    startEditorSaveToLibrary, replacingLiveMap, applyNeedsSave, canStartApply, applyActionHint, applyHint,
    startActivityApply, applyDay, closeApplyDialog, activityDayLabel, replacementTarget, currentLiveMap,
    applyChecking, applyPreview, applyGate, returnToActivity, setReturnToActivity, applyCheckCurrent,
    pinLegacyAndRetryApplyCheck, retryApplyCheck, canApplyCurrent, updateCurrentMap, applyCurrentMap,
    otherDays, selectedSyncDates, setSelectedSyncDates, syncOtherDays, setSyncOtherDays, multiDaySyncConflicts, setMultiDaySyncConflicts
  };
}
