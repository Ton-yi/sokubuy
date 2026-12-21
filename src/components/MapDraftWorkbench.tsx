import { useEffect, useMemo, useRef, useState, useId, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Hand, ListTree, MapPlus, MousePointer2, Scan, Settings2 } from 'lucide-react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { validateMapTemplateFile, type MapTemplateFile } from '../domain/map-template-file.ts';
import {
  eventFieldHash, MapReplacementSourceMissingError, previewEventMapReplacement,
  previewEventMapReplacementWithPreferences, replaceEventMap,
  type EventMapRow, type HallRow, type MapReplacementPreview,
} from '../lib/event-maps.ts';
import type { Venue } from '../lib/venues.ts';
import {
  addEventMapTemplate, applyMapTemplateRevision, applySavedActivityMap, loadEventMapConfigurationSummaries,
  type EventMapHallConfiguration,
} from '../lib/map-management.ts';
import { activityRemovalDirectory } from '../lib/activity-map-venues.ts';
import {
  loadAppliedActivityMapTemplateSummaries, updateAppliedActivityMapTemplates, type AppliedActivityMapTemplate,
} from '../lib/activity-map-template-selection.ts';
import {
  activityApplyActionLabel, activityDraftLabel, activityIndependentTemplateLabel, confirmApplyLabel,
  confirmCopyApplyLabel, teamTemplateLabel,
} from '../lib/activity-map-template-ux.ts';
import type { SaveActivityMapToLibrarySource } from '../lib/map-library-decouple.ts';
import { removeLocalMapDraft } from '../lib/map-drafts.ts';
import {
  draftCellCount, loadCloudMapDraftSummaries, loadCloudMapDraftImage, draftConflictGuard, type CloudMapDraft,
} from '../lib/cloud-map-drafts.ts';
import { reconcileTemplateLocation, resolveImportedTemplateLocation, syncEditableDraftLocation } from '../lib/map-draft-location.ts';
import { resolveDefaultImportLocation } from '../lib/map-workbench-ux.ts';
import { formatShortEventDay } from '../lib/map-multiday.ts';
import { sortActivityHalls, sortActivityVenues } from '../lib/map-lifecycle-preferences.ts';
import type { InspectedTemplateImport } from '../lib/map-template-package.ts';
import { useMapWorkspaceCollaboration } from '../lib/map-workspace-collaboration.ts';
import {
  clearWorkspaceCursorIfMatches, evaluateMapEditorExit, pruneUnsavedDraftFromCollections,
  type MapExitConfirmDecision,
} from '../lib/map-editor-exit.ts';
import type { SplitNumbering } from '../domain/types.ts';
import {
  backgroundImageTypes, editSaved, draftLocation, draftAutosaveKey, useMapDraftDirectory, useMapOperations,
  type MapWorkbenchDialog, type Target, type Draft, type Edit,
} from './map-workbench/useMapDraftDirectory.ts';
import MapExitConfirmDialog from './MapExitConfirmDialog.tsx';
import TeamLibrarySaveModePanel from './TeamLibrarySaveModePanel.tsx';
import MapTemplateEditor, { mapEditorToolShortcuts, type MapEditorTool } from './MapTemplateEditor.tsx';
import MapWorkspaceShell from './MapWorkspaceShell.tsx';
import { SplitNumberingSelect } from './SplitTypePicker.tsx';
import MapDrawPreset from './MapDrawPreset.tsx';
import MapManagement, { type MapManagementActivityHall, type MapManagementProps } from './MapManagement.tsx';
import FieldChatRoomEditor from './FieldChatRoomEditor.tsx';
import HallMapBackgroundLibrary from './HallMapBackgroundLibrary.tsx';
import ImageUpload from './ImageUpload.tsx';
import type { ActivityDayContext } from './ActivityCalendar.tsx';
import TemplateVenuePicker, { type TemplateLocation } from './TemplateVenuePicker.tsx';
import { useMapEditorCanvas, createMapFileActions } from './map-workbench/mapEditorTools.ts';
import { useMapDraftPersistence, createMapVersionActions } from './map-workbench/mapDraftPersistence.ts';
import { createMapCatalogueActions, createActivityDraftActions } from './map-workbench/mapManagementActions.ts';
import { useActivityMapApplication } from './map-workbench/useActivityMapApplication.ts';
import { createMapWorkbenchExtraActions } from './map-workbench/mapWorkbenchExtras.ts';
import { createMapLifecycleActions } from './map-workbench/mapLifecycleActions.ts';
import ImportTemplateDialog, { type ImportedTemplatePayload } from './map-workbench/ImportTemplateDialog.tsx';
import './map-draft-workbench.css';

type Props = {
  scope: string;
  eventId?: string;
  eventName?: string;
  activityDayContext?: ActivityDayContext;
  activityView?: boolean;
  mapBoothHyphenated?: boolean;
  client: SupabaseClient;
  teamId: string;
  userId: string;
  venues?: readonly Pick<Venue, 'id' | 'name'>[];
  teamName?: string;
  onManagementBusyChange?: (busy: boolean) => void;
  onManagementDialogChange?: (open: boolean) => void;
  allowLocalVenue: boolean;
  workspaceOpen: boolean;
  onWorkspaceChange: (open: boolean) => void;
  entryDisabled?: boolean;
  onOpenChange: (open: boolean) => void;
  onEditLockChange?: (locked: boolean) => void;
  onMapApplied: (eventId: string, mapId: string) => void;
  appliedMapId?: string;
};

const tools = [
  { id: 'select', label: '选取指针', Icon: MousePointer2 }, { id: 'pan', label: '平移画布', Icon: Hand },
  { id: 'draw', label: '绘制摊位', Icon: MapPlus }, { id: 'browse', label: '摊位查看工具', Icon: ListTree },
  { id: 'settings', label: '地图与编号设置', Icon: Settings2 },
] satisfies { id: MapEditorTool; label: string; Icon: typeof Hand }[];

export default function MapDraftWorkbench({ scope, eventId, eventName, activityDayContext, activityView, mapBoothHyphenated, client, teamId, userId, teamName = '团队', onManagementBusyChange, onManagementDialogChange,
  workspaceOpen, onWorkspaceChange, entryDisabled, onOpenChange, onEditLockChange, onMapApplied, appliedMapId }: Props) {
  const [mode, setMode] = useState<Target>('template');
  const [edit, setEdit] = useState<Edit | null>(null);
  const [location, setLocation] = useState<TemplateLocation | null>(null);
  const [imageError, setImageError] = useState('');
  const [imageAttempt, setImageAttempt] = useState(0);
  const [notice, setNotice] = useState('');
  const [noticeId, setNoticeId] = useState(0);
  const [dialog, setDialog] = useState<MapWorkbenchDialog>(null);
  const [exitConfirm, setExitConfirm] = useState<MapExitConfirmDecision | null>(null);
  const [editorSaveToLibrarySource, setEditorSaveToLibrarySource] = useState<SaveActivityMapToLibrarySource | null>(null);
  const [editorResetKey, setEditorResetKey] = useState(0);
  const [createLocation, setCreateLocation] = useState<TemplateLocation | null>(null);
  const [createName, setCreateName] = useState('');
  const [createSplitNumbering, setCreateSplitNumbering] = useState<SplitNumbering>('suffix');
  const [versions, setVersions] = useState<Draft[]>();
  const [versionError, setVersionError] = useState('');
  const [conflicts] = useState(draftConflictGuard);
  const autosaveBlockedFor = useRef<string | null>(null);
  const failedLiveFile = useRef<MapTemplateFile | undefined>(undefined);
  const versionRequest = useRef<AbortController>(undefined);
  const creationFromManager = useRef(false);
  const templateInput = useRef<HTMLInputElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const includeImage = useRef(false);
  const [pendingImport, setPendingImport] = useState<{ inspected: InspectedTemplateImport; defaultLocation: TemplateLocation | null } | null>(null);
  const pendingImportLocationRef = useRef<TemplateLocation | null>(null);
  const operations = useMapOperations({
    scope, eventId, userId, teamId, client, entryDisabled
  });
  const {
    activityScope, templateScope, activityCloudScope, templateCloudScope, setError, setEditingCell, cloudScopes,
    busy, syncing, editingCell, managementMutation, saveInFlight, stableManagementOperation, managementAttempts,
    error
  } = operations;
  const currentScope = mode === 'activity' ? activityScope ?? templateScope : templateScope;
  const cursorKey = `stallrun.map-editor:${activityScope ?? templateScope}`;
  const imageBlob = edit?.image?.blob;
  const [imagePreview, setImagePreview] = useState<{ blob: Blob; url: string }>();
  const collaboration = useMapWorkspaceCollaboration({ scope: currentScope, draftId: edit?.id, enabled: workspaceOpen,
    lastCloudSave: edit?.savedAt });

  useEffect(() => {
    onOpenChange(workspaceOpen || dialog !== null || pendingImport !== null);
    return () => onOpenChange(false);
  }, [workspaceOpen, dialog, pendingImport, onOpenChange]);

  const directory = useMapDraftDirectory({
    operations, activityDayContext, client, userId, teamId, eventId, scope, workspaceOpen, setEdit,
    appliedMapId
  });
  const {
    catalogLoading, catalog, drafts, capabilities, activeDrafts, ensureFullCloudDraft, setConfigurations,
    setAppliedActivityTemplates, setDrafts, halls, venues, activityDay, configurations, setLoadAttempt,
    activeConfigurations, activityMaps, appliedActivityTemplates, activityLoading, draftFileCache,
    draftFileCacheKey, loadWarning, locationError, explicitActivityVenues, orderRevision, hallOrders,
    capabilitiesLoading, mapContentHashes
  } = directory;
  useEffect(() => {
    setMode('template'); setEdit(null); setLocation(null); setCreateLocation(null);
    setDialog(null); setExitConfirm(null); setEditorSaveToLibrarySource(null); setEditingCell(false); resetHistory(); setPendingImport(null);
  }, [templateScope, activityScope]);

  const activeDirectory = catalogLoading ? undefined : catalog;
  useEffect(() => {
    if (!activeDirectory) return;
    const syncedLocation = reconcileTemplateLocation(location, activeDirectory);
    if (syncedLocation.status === 'renamed' || syncedLocation.status === 'cleared') {
      setLocation(syncedLocation.location);
    }
    const syncedCreate = reconcileTemplateLocation(createLocation, activeDirectory);
    if (syncedCreate.status === 'renamed' || syncedCreate.status === 'cleared') {
      setCreateLocation(syncedCreate.location);
    }
    if (!edit) return;
    const savedLocation = drafts?.[mode].find(draft => draft.id === edit.id)?.location;
    const syncedEdit = syncEditableDraftLocation(edit, activeDirectory, savedLocation);
    if (syncedEdit.status === 'renamed' || syncedEdit.status === 'cleared') {
      setEdit(current => current?.id === edit.id && current.location === edit.location
        ? { ...current, location: syncedEdit.edit.location, hallId: syncedEdit.edit.hallId, venueId: syncedEdit.edit.venueId }
        : current);
      if (syncedEdit.status === 'cleared') {
        autosaveBlockedFor.current = draftAutosaveKey(edit);
        notify('原会场或展厅已变更或移除，已清空位置，请重新选择会场与展厅后保存。');
      }
    }
  }, [activeDirectory, location, createLocation, edit, drafts, mode]);

  const imageHash = edit?.imageHash;
  useEffect(() => {
    setImageError('');
    const selectedScope = cloudScopes[mode];
    if (!workspaceOpen || !imageHash || imageBlob || !edit || !selectedScope) return;
    const request = new AbortController();
    const id = edit.id;
    const draft = { ...edit, scope: selectedScope.localScope };
    void loadCloudMapDraftImage(client, selectedScope, draft, request.signal).then(image => {
      if (request.signal.aborted) return;
      setEdit(current => current?.id === id && current.imageHash === imageHash && !current.image ? { ...current, image } : current);
    }).catch(() => {
      if (!request.signal.aborted) setImageError('云端底图暂时无法加载。');
    });
    return () => request.abort();
  }, [client, cloudScopes, mode, workspaceOpen, edit?.id, imageHash, imageBlob, imageAttempt]);

  useEffect(() => () => versionRequest.current?.abort(), []);

  useEffect(() => {
    if (!imageBlob) return;
    const url = URL.createObjectURL(imageBlob);
    setImagePreview({ blob: imageBlob, url });
    return () => URL.revokeObjectURL(url);
  }, [imageBlob]);

  const fileValidationError = useMemo(() => {
    if (!edit) return '';
    try { validateMapTemplateFile(edit.file); return ''; }
    catch (cause) { return cause instanceof Error ? cause.message : '地图模板包含无效内容，请修正后保存。'; }
  }, [edit?.file]);
  const dirty = Boolean(edit?.dirty);
  const locked = busy || syncing || dirty || editingCell;
  const canEditActiveDraft = Boolean(edit && (mode === 'activity' ? capabilities?.canEditActivity : capabilities?.canEditTemplates));
  const canEditZoomRule = canEditActiveDraft && !busy && !syncing;
  const imageUnavailable = Boolean(imageHash && !edit?.image);
  const canApplyActivity = Boolean(capabilities?.canEditActivity && capabilities?.canPublishActivity);
  const {
    persist, autoSave, toggleAutoSave
  } = useMapDraftPersistence({
    directory, operations, workspaceOpen, mode, edit, fileValidationError, dialog, autosaveBlockedFor,
    failedLiveFile, dirty, notify, conflicts, activeDirectory, setLocation, setCreateLocation, setEdit, client
  });
  useEffect(() => {
    onEditLockChange?.(locked);
    return () => onEditLockChange?.(false);
  }, [locked, onEditLockChange]);
  useEffect(() => {
    if (!edit?.revision || !workspaceOpen) return;
    try { window.sessionStorage.setItem(cursorKey, `${mode}:${edit.id}`); } catch { /* The cursor is optional. */ }
  }, [cursorKey, edit?.id, edit?.revision, mode, workspaceOpen]);

  const canvas = useMapEditorCanvas({
    edit, workspaceOpen, canEditZoomRule, setEdit, busy, dialog, editingCell
  });
  const {
    resetHistory, setTool, setMainMenuOpen, fitCanvas, mainMenuOpen, openTemplatePreferences, onViewportResize,
    zoom, stepZoom, zoomRule, changeZoomRule, tool, chooseTool, drawPreset, setDrawPreset, openMatrix,
    editorToolChange, drawRequest, matrixRequest, registerActionGuard, maxZoom, changeZoom, fitKey,
    historyRevision, viewportSize, changeEditorFile
  } = canvas;

  function openDraft(draft: Draft | undefined) {
    if (draft?.fileSummaryOnly && !draft.localOnly) {
      setError('地图模板内容尚未加载完成，请重试打开。');
      return;
    }
    versionRequest.current?.abort();
    resetHistory();
    setExitConfirm(null);
    setDialog(null);
    const opened = editSaved(draft);
    const synced = opened && activeDirectory
      ? syncEditableDraftLocation(opened, activeDirectory, draft?.location)
      : undefined;
    const syncedEdit = synced ? synced.edit : opened;
    autosaveBlockedFor.current = synced?.status === 'cleared' && syncedEdit ? draftAutosaveKey(syncedEdit) : null;
    const syncedLocation = reconcileTemplateLocation(syncedEdit?.location ?? null, activeDirectory).location;
    setEdit(syncedEdit);
    setLocation(syncedLocation);
    setError('');
    if (synced?.status === 'cleared') notify('原会场或展厅已变更或移除，已清空位置，请重新选择会场与展厅后保存。');
    else setNotice('');
    setTool('select');
    setMainMenuOpen(false);
    fitCanvas();
  }

  function notify(message: string) {
    setNotice(message);
    setNoticeId(id => id + 1);
  }

  function applyLocation() {
    if (!edit || busy || editingCell || !createLocation) return;
    const synced = resolveImportedTemplateLocation(createLocation, activeDirectory);
    if (!synced.location) {
      setCreateLocation(null);
      setError('所选会场或展厅已失效或不属于当前团队，请重新选择会场与展厅。');
      return;
    }
    autosaveBlockedFor.current = null;
    failedLiveFile.current = undefined;
    setLocation(synced.location);
    setEdit({ ...edit, location: synced.location, dirty: true });
    setError('');
    setDialog(null);
  }

  const {
    newMap, blankShortcut, newTemplateDialog, exportFile, attachImage, importFile, openImportedInEditor, canImport
  } = createMapFileActions({
    canvas, operations, activeDirectory, capabilities, setMode, setLocation, setEdit, setDialog, creationFromManager, notify,
    workspaceOpen, onWorkspaceChange, locked, drafts, setCreateLocation, location, setCreateName,
    setCreateSplitNumbering, dialog, entryDisabled, mode, setNotice, includeImage, autosaveBlockedFor, edit,
    createLocation, createName, createSplitNumbering, eventId, mapBoothHyphenated,
    resetImportedActivityEditor: () => { resetHistory(); setEditorResetKey(key => key + 1); },
    onImportInspected: inspected => setPendingImport({ inspected, defaultLocation: pendingImportLocationRef.current }),
  });

  /** Single import entry: remembers the hall to pre-assign, then opens the unified import & assignment dialog. */
  function startSmartImport(selectedHall?: HallRow) {
    if (!canImport || locked || (!workspaceOpen && entryDisabled)) return;
    // Guard against callers wiring this straight to onClick (a MouseEvent is not a hall).
    const hall = selectedHall && typeof selectedHall === 'object' && 'venue_id' in selectedHall ? selectedHall : undefined;
    pendingImportLocationRef.current = hall
      ? resolveDefaultImportLocation(hall, activeDirectory)
      : workspaceOpen ? resolveImportedTemplateLocation(edit?.location ?? location, activeDirectory).location : null;
    includeImage.current = true;
    templateInput.current?.click();
  }

  function openLocationDialog() {
    if (!edit) return;
    setCreateLocation(edit.location ?? reconcileTemplateLocation(location, activeDirectory).location); setError(''); setDialog('location');
  }

  const {
    updateConfiguration, createManagedVenue, createManagedHall, createManagedTemplateFromBackground,
    attachManagedVenue, editManagedVenue, deleteManagedVenue, attachManagedHall, editManagedHall,
    deleteManagedHall, createManagedTemplate, openManagedTemplate, deleteManagedTemplate,
    removeManagedActivityLocation, removeManagedActivityTemplate, unapplyTemplate
  } = createMapCatalogueActions({
    directory, operations, client, locked, entryDisabled, setMode, openDraft, onWorkspaceChange, setLocation,
    newMap, creationFromManager, setCreateLocation, setCreateName, setCreateSplitNumbering, setDialog, dirty,
    eventId, notify, setEdit, activityDayContext
  });
  const extras = createMapWorkbenchExtraActions({
    directory, operations, client, teamId, userId, eventId, dirty, canApplyActivity, activityDayContext,
    updateConfiguration, finishApplication, onMapApplied, setEdit, notify,
  });
  const lifecycle = createMapLifecycleActions({
    directory, operations, client, teamId, userId, eventId, dirty, canApplyActivity,
    prepareManagedActivityTemplate: extras.prepareManagedActivityTemplate,
    updateConfiguration, onMapApplied, setEdit, notify,
  });
  function activeMapForHall(hallId: string) {
    return activityMaps.find(map => map.hall?.id === hallId && (map.event_day ?? null) === activityDay);
  }

  async function applyTemplate(template: CloudMapDraft, hall: HallRow, replacement?: { map: EventMapRow; preview: MapReplacementPreview }) {
    if (dirty || !activityCloudScope || !canApplyActivity || ('localOnly' in template && template.localOnly) || template.hallId !== hall.id) {
      throw new Error('请先保存并归档地图模板，再套用到本活动的对应展厅。');
    }
    if (!draftCellCount(template)) throw new Error('请先在地图模板中添加摊位。');
    if (replacement) return replaceAppliedMap(template, replacement.map, replacement.preview);
    const configuration = activeConfigurations.find(row => row.hall.id === hall.id);
    if (configuration?.publishedMapId || activeMapForHall(hall.id)) {
      throw new Error('此展厅当天已有活动地图，请从活动地图工作区更换。');
    }
    const expectedConfigurationRevision = configuration?.configurationRevision ?? 0;
    const isActivityDraft = Boolean(template.eventId);
    const result = await managementMutation(signal => isActivityDraft
      ? applySavedActivityMap(client, activityCloudScope, {
        hallId: hall.id, eventDay: activityDay, draftId: template.id, draftRevision: template.revision, expectedConfigurationRevision,
        operationId: stableManagementOperation(`apply-saved:${eventId}:${activityDay ?? ''}:${template.id}:${template.revision}:${expectedConfigurationRevision}`),
      }, signal)
      : applyMapTemplateRevision(client, activityCloudScope, {
        hallId: hall.id, eventDay: activityDay, templateId: template.id, templateRevision: template.revision, expectedConfigurationRevision,
        operationId: stableManagementOperation(`apply:${eventId}:${activityDay ?? ''}:${hall.id}:${template.id}:${template.revision}:${expectedConfigurationRevision}`),
      }, signal));
    const appliedTemplate = result.draft ?? template;
    finishApplication(result, appliedTemplate.file.name);
    setAppliedActivityTemplates(current => updateAppliedActivityMapTemplates(current, hall.id, result.eventDay,
      { eventDay: result.eventDay, template: appliedTemplate, published: true }));
  }
  function mapReplacementTarget(template: CloudMapDraft, map: EventMapRow) {
    if (!eventId || !canApplyActivity || !activityCloudScope || dirty ||
      (map.event_day ?? null) !== activityDay || template.hallId !== map.hall?.id) {
      throw new Error('请确认当天展厅及已保存的活动模板。');
    }
    return { teamId, eventId, mapId: map.id, templateId: template.id, templateRevision: template.revision, expectedUserId: userId };
  }
  function previewActivityMapReplacement(
    template: CloudMapDraft,
    map: EventMapRow,
    options?: { boothHyphenated?: boolean },
  ) {
    const target = mapReplacementTarget(template, map);
    return managementMutation(signal => options?.boothHyphenated !== undefined
      ? previewEventMapReplacementWithPreferences(client, { ...target, boothHyphenated: options.boothHyphenated }, signal)
      : previewEventMapReplacement(client, target, signal));
  }
  async function pinTemplateForLegacyReplacement(template: CloudMapDraft) {
    if (!activityCloudScope || !canApplyActivity || dirty || template.eventId) {
      throw new Error('请确认活动地图管理权限与团队模板。');
    }
    await managementMutation(signal => addEventMapTemplate(client, activityCloudScope, template, signal));
  }
  async function replaceAppliedMap(template: CloudMapDraft, map: EventMapRow, preview: MapReplacementPreview) {
    const target = mapReplacementTarget(template, map);
    const expectedVersionId = preview.template_version_id;
    const operation = stableManagementOperation(`replace:${map.id}:${expectedVersionId}:${template.id}:${template.revision}`);
    const result = await managementMutation(async signal => {
      try {
        return await replaceEventMap(client, {
          ...target, expectedVersionId, reuseDraftBackground: true, operationId: operation,
        }, signal);
      } catch (cause) {
        if (!(cause instanceof MapReplacementSourceMissingError) || !template.imageHash) throw cause;
        const imageScope = template.eventId ? activityCloudScope : templateCloudScope;
        if (!imageScope) throw cause;
        const image = await loadCloudMapDraftImage(client, imageScope, template, signal);
        if (!image) throw cause;
        return replaceEventMap(client, {
          ...target, expectedVersionId, image, reuseDraftBackground: false, operationId: operation,
        }, signal);
      }
    });
    notify(`已更新「${map.hall?.name ?? map.name}」当天地图，共 ${result.booth_count} 个摊位。`);
    setLoadAttempt(value => value + 1);
    onMapApplied(target.eventId, result.id);
  }
  const {
    handleSaveActivityMapToLibrary, openManagedActivityDraft, editActivityMap
  } = createActivityDraftActions({
    directory, operations, locked, entryDisabled, setMode, openDraft, onWorkspaceChange, eventId, client,
    teamId, updateConfiguration, notify
  });

  const saved = drafts?.[mode].find(draft => draft.id === edit?.id);
  const {
    editRevisionLabel, liveStatus, liveStatusHint, canSaveEditorToLibrary, saveToLibraryHint,
    startEditorSaveToLibrary, replacingLiveMap, applyNeedsSave, canStartApply, applyActionHint, applyHint,
    startActivityApply, applyDay, closeApplyDialog, activityDayLabel, replacementTarget, currentLiveMap,
    applyChecking, applyPreview, applyGate, returnToActivity, setReturnToActivity, applyCheckCurrent,
    pinLegacyAndRetryApplyCheck, retryApplyCheck, canApplyCurrent, updateCurrentMap, applyCurrentMap,
    otherDays, selectedSyncDates, setSelectedSyncDates, syncOtherDays, setSyncOtherDays, multiDaySyncConflicts, setMultiDaySyncConflicts
  } = useActivityMapApplication({
    directory, operations, edit, activeMapForHall, mode, saved, eventId, canApplyActivity, fileValidationError,
    locked, entryDisabled, dirty, activityDayContext, dialog, previewActivityMapReplacement, setDialog,
    pinTemplateForLegacyReplacement, persist, setEditorSaveToLibrarySource, applyTemplate, client,
    finishApplication, onWorkspaceChange, replaceAppliedMap, syncActivityMapAcrossDays: extras.syncActivityMapAcrossDays
  });

  function finishApplication(result: EventMapHallConfiguration, mapName: string) {
    if (!result.publishedMapId) throw new Error('套用结果无法核对，请重新读取活动地图。');
    updateConfiguration(result);
    notify(`已将「${mapName}」套用到第${activityDayContext?.number ?? 1}天的活动地图，可进入活动现场。`);
    onMapApplied(result.eventId, result.publishedMapId);
  }

  const {
    retryCloudRead, duplicate, showVersions, restoreVersion, refreshTeamTemplates
  } = createMapVersionActions({
    directory, operations, mode, edit, locked, imageUnavailable, activeDirectory, autosaveBlockedFor,
    setLocation, setEdit, notify, saved, versionRequest, setVersions, setVersionError, setDialog, client,
    currentScope, resetHistory, fitCanvas, includeImage, templateInput, setExitConfirm, setNotice
  });

  function closeExitDialog() {
    setExitConfirm(null);
    setDialog(current => current === 'exit' ? null : current);
  }

  function requestWorkspaceExit() {
    const decision = evaluateMapEditorExit({
      edit,
      busy,
      syncing,
      editingCell,
      fileValidationError,
    });
    if (decision.action === 'blocked-busy') return;
    if (decision.action === 'close-immediately') {
      closeExitDialog();
      setMainMenuOpen(false);
      onWorkspaceChange(false);
      return;
    }
    setExitConfirm(decision);
    setDialog('exit');
  }

  function discardAndClearUnsavedDraft(exitingEdit: Edit) {
    versionRequest.current?.abort();
    autosaveBlockedFor.current = null;
    failedLiveFile.current = undefined;
    creationFromManager.current = false;
    resetHistory();
    setEditingCell(false);
    setEditorResetKey(key => key + 1);
    setExitConfirm(null);
    setDialog(null);
    setMainMenuOpen(false);
    setTool('select');
    setError('');
    setNotice('');
    setEdit(null);
    setDrafts(current => pruneUnsavedDraftFromCollections(current, exitingEdit.id));
    clearWorkspaceCursorIfMatches(typeof window === 'undefined' ? undefined : window.sessionStorage, cursorKey, exitingEdit.id);
    void removeLocalMapDraft(currentScope, exitingEdit.id).catch(() => {
      /* Best-effort cleanup if any local IndexedDB copy existed for this unsaved draft. */
    });
    onWorkspaceChange(false);
  }

  async function reloadConflictedDraft(targetMode: Target, draftId: string) {
    const targetScope = cloudScopes[targetMode];
    if (!targetScope) {
      retryCloudRead();
      return;
    }
    try {
      await managementMutation(async signal => {
        const refreshedRows = await loadCloudMapDraftSummaries(client, targetScope, signal);
        let refreshedConfigurations: EventMapHallConfiguration[] | undefined;
        let refreshedApplied: AppliedActivityMapTemplate[] | undefined;
        if (targetMode === 'activity' && activityCloudScope) {
          [refreshedConfigurations, refreshedApplied] = await Promise.all([
            loadEventMapConfigurationSummaries(client, activityCloudScope, signal),
            loadAppliedActivityMapTemplateSummaries(client, activityCloudScope, signal),
          ]);
        }
        setDrafts(current => current ? { ...current, [targetMode]: refreshedRows } : current);
        if (refreshedConfigurations) setConfigurations(refreshedConfigurations);
        if (refreshedApplied) setAppliedActivityTemplates(refreshedApplied);
        const latestSummary = refreshedRows.find(row => row.id === draftId) ?? saved;
        const latest = latestSummary ? await ensureFullCloudDraft(latestSummary, signal) : undefined;
        setMode(targetMode);
        openDraft(latest);
        if (!latest) setLocation(location);
      });
    } catch {
      /* managementMutation already surfaces the error while keeping the workspace on the current mode. */
    }
  }

  async function discardChangesToSaved(closeAfter: boolean) {
    versionRequest.current?.abort();
    const wasConflict = Boolean(edit && autosaveBlockedFor.current === draftAutosaveKey(edit));
    if (wasConflict) {
      autosaveBlockedFor.current = null;
      failedLiveFile.current = undefined;
      setEditingCell(false);
      setEditorResetKey(key => key + 1);
      setExitConfirm(null);
      setDialog(null);
      if (closeAfter) {
        setMainMenuOpen(false);
        onWorkspaceChange(false);
        retryCloudRead();
        return;
      }
      if (edit) {
        void reloadConflictedDraft(mode, edit.id);
        return;
      }
      retryCloudRead();
      return;
    }
    let restoredSaved = saved;
    if (saved && saved.fileSummaryOnly && !saved.localOnly) {
      const cached = draftFileCache.current.get(draftFileCacheKey(saved));
      if (cached) {
        restoredSaved = cached;
      } else {
        try {
          restoredSaved = await managementMutation(signal => ensureFullCloudDraft(saved, signal));
        } catch {
          // Keep the current edit open if fetching the saved revision fails.
          return;
        }
      }
    }
    autosaveBlockedFor.current = null;
    failedLiveFile.current = undefined;
    setEditingCell(false);
    setEditorResetKey(key => key + 1);
    setExitConfirm(null);
    setDialog(null);
    const previousLocation = location;
    openDraft(restoredSaved);
    if (!restoredSaved) setLocation(previousLocation);
    if (closeAfter) {
      setMainMenuOpen(false);
      onWorkspaceChange(false);
    }
  }

  function confirmWorkspaceExit() {
    if (busy || syncing) return;
    const decision = exitConfirm ?? evaluateMapEditorExit({
      edit,
      busy,
      syncing,
      editingCell,
      fileValidationError,
    });
    if (decision.action === 'blocked-busy') return;
    if (decision.action === 'close-immediately' || !edit) {
      closeExitDialog();
      setMainMenuOpen(false);
      onWorkspaceChange(false);
      return;
    }
    if (decision.cleanupMode === 'delete-unsaved-draft') {
      discardAndClearUnsavedDraft(edit);
      return;
    }
    void discardChangesToSaved(true);
  }

  function handleDiscardFromMenu() {
    if (!edit || busy || syncing) return;
    if (edit.revision <= 0) {
      requestWorkspaceExit();
      return;
    }
    void discardChangesToSaved(false);
  }

  const background = edit?.file.background;
  const badgeHallId = edit?.location?.hallId ?? edit?.hallId;
  const badgeSavedHallId = edit ? drafts?.[mode].find(draft => draft.id === edit.id)?.location?.hallId : undefined;
  // A stale hall missing from the loaded directory is not shown as assigned unless the user just picked it.
  const locationBadgeAssigned = Boolean(edit?.location && (!activeDirectory || !badgeHallId
    || activeDirectory.halls.some(hall => hall.id === badgeHallId) || badgeHallId !== badgeSavedHallId));
  const previewUrl = imageBlob && imagePreview?.blob === imageBlob ? imagePreview.url : undefined;
  const selectors = { scope, venues, halls, allowLocalVenue: false, cloudCatalogue: true,
    onCreateVenue: capabilities?.canManageCatalogue ? async (name: string) => {
      const createKey = `venue:picker:${name}`;
      const venue = await createManagedVenue({ id: stableManagementOperation(createKey), name, address: '', description: '' });
      managementAttempts.current.delete(createKey);
      return venue;
    } : undefined,
    onCreateHall: capabilities?.canManageCatalogue ? createManagedHall : undefined };
  async function saveImportDirect(imported: ImportedTemplatePayload, target: TemplateLocation | null, name: string, attemptKey?: string) {
    try {
      await extras.saveImportedTemplate(imported, target, name, attemptKey);
      setPendingImport(null);
    } catch { /* managementMutation surfaces the error inside the import dialog. */ }
  }
  // A modal <dialog> inside the hidden management shell would not render while the editor is open, so mount it where it is visible.
  const importDialog = pendingImport && <ImportTemplateDialog inspected={pendingImport.inspected}
    defaultLocation={pendingImport.defaultLocation} pickerProps={selectors} busy={busy || syncing}
    activityEditorLabel={workspaceOpen && mode === 'activity' && edit
      ? [activityDayLabel, draftLocation(edit), edit.file.name].filter(Boolean).join(' · ') : undefined}
    canSaveDirect={Boolean(capabilities?.canEditTemplates)} error={error}
    onSaveDirect={saveImportDirect}
    onOpenEditor={(imported, target) => { setPendingImport(null); setError(''); openImportedInEditor(imported, target); }}
    onClose={() => { setPendingImport(null); setError(''); }} />;
  const switchableTemplates = drafts && (eventId && capabilities?.canEditActivity ? ['template', 'activity'] as const : ['template'] as const).flatMap(target => (target === 'activity' ? activeDrafts ?? [] : drafts.template).map(draft => ({
    id: draft.id, name: draft.file.name, target, draft,
    detail: [target === 'activity' ? `第${activityDayContext?.number ?? 1}天` : '模板', draftLocation(draft), draft.localOnly ? '待同步' : undefined].filter(Boolean).join(' · '),
  })));
  const members = [
    ...collaboration.activeEditors.map(member => ({ id: `active-${member.id}`, name: member.name, status: 'editing' as const, detail: member.sessionCount && member.sessionCount > 1 ? `${member.sessionCount} 个编辑标签页` : undefined })),
    ...collaboration.previousEditors.map(member => ({ id: `past-${member.id}`, name: member.name, status: 'previous' as const, detail: member.lastEditedAt ? new Date(member.lastEditedAt).toLocaleString('zh-CN') : undefined })),
  ];
  const syncWarning = loadWarning && <div className="map-draft-sync-warning" role="status">
    <span>{loadWarning}</span><button type="button" className="text-button" disabled={locked} onClick={retryCloudRead}>重试读取与同步</button>
  </div>;
  const workspace = workspaceOpen && createPortal(<div className="map-editor-page-root" onKeyDown={blankShortcut}>
    <MapWorkspaceShell title={edit?.file.name ?? '地图模板'} subtitle={editRevisionLabel ?? '地图工作区'}
      locationBadge={edit ? {
        label: draftLocation(edit) ?? '＋ 分配会场与展厅',
        assigned: locationBadgeAssigned,
        // Keep the editable badge a <button> while temporarily busy so focus and title do not flicker.
        editable: canEditActiveDraft && !(mode === 'activity' && Boolean(edit.hallId)),
        disabled: busy || syncing || editingCell,
        title: mode === 'activity' && edit.hallId ? '活动独立地图固定归属当前展厅'
          : !canEditActiveDraft ? '当前账号仅可查看，无权更改所属会场与展厅' : '点击设置或更改所属会场与展厅',
        onClick: openLocationDialog,
      } : undefined}
      liveStatus={liveStatus && { ...liveStatus, hint: liveStatusHint }}
      mainMenuOpen={mainMenuOpen} onMainMenuOpenChange={setMainMenuOpen}
      templates={switchableTemplates ?? []} currentTemplateId={edit?.id}
      onSwitchTemplate={id => {
        if (locked) return;
        const entry = switchableTemplates?.find(row => row.id === id);
        if (!entry || !(entry.target === 'template' ? capabilities?.canEditTemplates : capabilities?.canEditActivity)) return;
        if (entry.draft.fileSummaryOnly && !entry.draft.localOnly) {
          void managementMutation(async signal => {
            const full = await ensureFullCloudDraft(entry.draft, signal);
            setMode(entry.target);
            openDraft(full);
          }).catch(() => {});
          return;
        }
        setMode(entry.target); openDraft(entry.draft);
      }}
      canRename={canEditActiveDraft && !busy && !syncing && !editingCell} onRenameTemplate={name => {
        if (edit && canEditActiveDraft && !busy && !syncing && !editingCell && name.trim() && name.trim() !== edit.file.name) {
          setEdit({ ...edit, file: { ...edit.file, name: name.trim() }, dirty: true });
        }
      }}
      onOpenPreferences={edit ? openTemplatePreferences : undefined}
      onUploadBackground={() => newTemplateDialog('image')} onCreateBlank={() => newTemplateDialog('blank')}
      onClose={requestWorkspaceExit} onSave={() => void persist()}
      autoSave={mode === 'template' && edit ? autoSave : undefined} onToggleAutoSave={mode === 'template' && edit ? toggleAutoSave : undefined}
      saveToLibraryAction={mode === 'activity' && eventId && capabilities?.canEditTemplates && capabilities?.canEditActivity && edit ? {
        label: '回存至模板库', enabled: canSaveEditorToLibrary,
        hint: saveToLibraryHint,
        onClick: () => void startEditorSaveToLibrary(),
      } : undefined}
      applyAction={eventId && canApplyActivity ? {
        label: activityApplyActionLabel(replacingLiveMap, applyNeedsSave), enabled: canStartApply,
        hint: canStartApply ? applyActionHint : applyHint,
        onClick: () => void startActivityApply(),
      } : undefined}
      onDuplicate={mode === 'template' && edit && !imageUnavailable ? duplicate : undefined} onReplaceBackground={edit && canEditActiveDraft && !editingCell ? () => imageInput.current?.click() : undefined}
      onImport={canImport ? () => startSmartImport() : undefined} onExport={edit ? withImage => void exportFile(withImage) : undefined} hasBackgroundImage={Boolean(edit?.image)}
      onShowVersions={saved ? () => void showVersions() : undefined}
      onDiscard={edit && (dirty || editingCell || edit.revision <= 0 || Boolean(fileValidationError)) ? handleDiscardFromMenu : undefined}
      discardLabel={edit && edit.revision <= 0 ? '清除未保存草稿' : '放弃未保存修改'}
      canSave={Boolean((mode === 'activity' ? capabilities?.canEditActivity : capabilities?.canEditTemplates) && drafts && edit && !fileValidationError && !busy && !syncing && !editingCell && dialog !== 'exit' && (dirty || edit.localOnly))}
      navigationLocked={locked} busy={busy || syncing}
      savedLabel={edit ? (saveInFlight.current ? '保存中…' : dirty ? '未保存' : edit.localOnly ? '待同步' : `已保存 · 版本 ${edit.revision}`) : undefined}
      notice={notice} noticeId={noticeId} error={fileValidationError || error} members={members}
      onViewportResize={onViewportResize}
      zoom={{ percent: zoom * 100, onIn: () => stepZoom(.25), onOut: () => stepZoom(-.25), onFit: fitCanvas,
        rule: zoomRule, onRuleChange: canEditZoomRule ? changeZoomRule : undefined }}
      tools={{ items: tools.map(({ id, label, Icon }) => ({ id, label, shortcut: id === 'browse' ? undefined : mapEditorToolShortcuts[id],
        icon: id === 'select' && tool === 'range' ? <Scan size={20} /> : <Icon size={20} />, active: tool === id || (id === 'select' && tool === 'range') || (id === 'draw' && tool === 'matrix'), disabled: busy || !edit,
        onClick: () => chooseTool(id, id === 'draw'),
        popup: id === 'draw' ? <MapDrawPreset splitNumbering={edit?.file.numbering.splitNumbering} client={client} userId={userId} value={drawPreset} onChange={setDrawPreset} onOpenMatrix={openMatrix} prefixes={[...new Set(edit?.file.cells.map(cell => cell.prefix).filter(Boolean) ?? [])]} /> : undefined,
        subtools: id === 'select' ? [
          { id: 'select', label: '选取指针', shortcut: mapEditorToolShortcuts.select, icon: <MousePointer2 size={17} />, active: tool === 'select', onClick: () => chooseTool('select') },
          { id: 'range', label: '范围选取指针', shortcut: mapEditorToolShortcuts.range, icon: <Scan size={17} />, active: tool === 'range', onClick: () => chooseTool('range') },
        ] : undefined,
      })) }}
      overlays={<>
        {(loadWarning || imageError) && <div className="map-editor-sync-notices">
          {syncWarning}
          {imageError && <div className="map-draft-sync-warning" role="status">
            <span>{imageError}</span><button type="button" className="text-button" onClick={() => setImageAttempt(attempt => attempt + 1)}>重载底图</button>
          </div>}
        </div>}
        {(dialog === 'blank' || dialog === 'image' || dialog === 'location') && <WorkspaceDialog title={dialog === 'location' ? '会场与展厅' : dialog === 'blank' ? '新建空白地图模板' : '上传底图并新建模板'} busy={busy} onClose={() => { setDialog(null); if (creationFromManager.current) { creationFromManager.current = false; onWorkspaceChange(false); } }}>
          {dialog !== 'location' && <label className="map-workspace-name-field">模板名称<input maxLength={200} value={createName} onChange={event => setCreateName(event.currentTarget.value)} placeholder="默认使用展厅名称" /></label>}
          {dialog !== 'location' && <SplitNumberingSelect numbering={{ format: 'hyphenated', numberWidth: 2, splitNumbering: createSplitNumbering }}
            onChange={setCreateSplitNumbering} disabled={busy} />}
          <TemplateVenuePicker {...selectors} value={createLocation} onChange={setCreateLocation} disabled={busy} />
          {locationError && <p className="event-map-note">团队展厅目录暂时无法读取，请重试后选择。</p>}
          {error && <p className="environment-error" role="alert">{error}</p>}
          {dialog === 'image' ? <ImageUpload accept={backgroundImageTypes} disabled={locked} onFile={file => attachImage(file, 'new-template')} />
          : <button type="button" className="primary" disabled={busy || (dialog === 'location' && !createLocation)} onClick={() => {
            if (dialog === 'location') applyLocation();
            else newMap('template', createLocation, { title: createName, splitNumbering: createSplitNumbering });
          }}>{dialog === 'location' ? '应用展厅' : '添加空白底图'}</button>}
        </WorkspaceDialog>}
        {dialog === 'versions' && <WorkspaceDialog title="模板版本记录" busy={busy} onClose={() => setDialog(null)}>
          <p>恢复时会载入该版本。再次保存会建立新版本，旧记录仍可查阅。</p>
          {!versions && !versionError && <p role="status">正在读取版本…</p>}
          {versionError && <p className="environment-error" role="alert">{versionError}</p>}
          <ul className="map-workspace-versions">{versions?.map(version => <li key={`${version.localOnly ? 'local' : 'cloud'}:${version.revision}`}>
            <div><strong>{version.localOnly ? '旧浏览器' : '云端'}版本 {version.revision} · {version.file.name}</strong><small>{version.savedAt ? new Date(version.savedAt).toLocaleString('zh-CN') : '早期保存'} · {version.file.cells.length} 个格子</small></div>
            {Boolean(version.localOnly) === Boolean(edit?.localOnly) && version.revision === edit?.revision ? <span>当前已保存</span> : <button type="button" className="secondary" disabled={locked} onClick={() => restoreVersion(version)}>恢复此版本</button>}
          </li>)}</ul>
        </WorkspaceDialog>}
        {dialog === 'apply' && applyDay && <WorkspaceDialog title={replacingLiveMap ? (mode === 'template' ? '复制并替换本活动地图' : '更新本活动地图') : (mode === 'template' ? '复制并套用到本活动' : '套用到本活动')} busy={busy} onClose={closeApplyDialog}>
          <p>将{mode === 'template' ? teamTemplateLabel(saved?.revision ?? 0) : activityDraftLabel(activityDayLabel, saved?.revision ?? 0)}「{saved?.file.name}」
            {mode === 'template'
              ? replacingLiveMap ? '复制为本活动独立副本并替换' : '复制为本活动独立模板并套用到'
              : replacingLiveMap ? '更新到' : '套用到'}
            「{eventName}」第{applyDay.number}天{applyDay.date ? `（${applyDay.date}）` : ''}的「{draftLocation(edit)}」。
            {mode === 'template'
              ? '套用后与团队模板库彻底脱离联动，在活动内自由修改摊位不会影响团队模板。'
              : replacingLiveMap ? '更新后成员在现场看到的地图会立即替换为此修订，不影响团队模板库。' : '套用后可直接进入活动现场使用这张地图。'}</p>
          {replacingLiveMap && liveStatus && <p className="map-workspace-apply-revisions">
            <span data-tone="live">{liveStatus.label}</span><span aria-hidden="true">→</span>
            <span data-tone="team">{mode === 'activity' ? activityIndependentTemplateLabel(saved?.revision ?? 0) : teamTemplateLabel(saved?.revision ?? 0)}</span>
          </p>}
          {applyDay.date !== activityDay && <p className="environment-error" role="alert">举办日已变更，请关闭后重新选择套用。</p>}
          {replacingLiveMap && !replacementTarget && !busy && <p className="environment-error" role="alert">
            {currentLiveMap ? '请先保存当前地图，再更新活动地图。' : '当天活动地图尚未读取完成，请关闭后重新读取。'}</p>}
          {applyChecking && <p className="map-workspace-apply-status is-checking" role="status">正在自动核对现有任务摊位匹配…</p>}
          {applyPreview && (applyGate.conflicts.length
            ? <div className="map-workspace-apply-status is-blocked" role="alert">
              <p>以下 {applyGate.conflicts.length} 个摊位无法按新地图编号唯一匹配，已暂停更新。请关闭此窗口修正模板后重新核对。</p>
              <ul className="map-workspace-conflicts">{applyGate.conflicts.map(code => <li key={code}>{code}</li>)}</ul>
            </div>
            : <p className="map-workspace-apply-status is-clear" role="status">
              核对通过：已匹配 {applyPreview.matched_count} 个有清单资料的摊位，新地图共 {applyPreview.booth_count} 个摊位。
            </p>)}
          {mode === 'activity' && replacingLiveMap && otherDays.length > 0 && <fieldset className="map-workspace-multiday-sync" disabled={busy}>
            <legend>其他举办日</legend>
            <label className="map-workspace-return-option">
              <input type="checkbox" checked={syncOtherDays} onChange={event => {
                const checked = event.currentTarget.checked;
                setSyncOtherDays(checked);
                if (!checked) setMultiDaySyncConflicts([]);
              }} />
              同步将此次修改更新至其他举办日
            </label>
            <small>不勾选则仅更新当前日程，自然保留按日独立地图。</small>
            {syncOtherDays && <ul className="map-workspace-sync-days" aria-label="将同步更新的举办日">
              {otherDays.map(day => <li key={day.date}><label><input type="checkbox" checked={selectedSyncDates.includes(day.date)}
                onChange={event => {
                  const checked = event.currentTarget.checked;
                  setSelectedSyncDates(current => checked ? [...new Set([...current, day.date])] : current.filter(date => date !== day.date));
                  setMultiDaySyncConflicts([]);
                }} />第{day.number}天 · {formatShortEventDay(day.date)}{day.associated ? '' : '（将一并关联此展厅）'}</label></li>)}
            </ul>}
          </fieldset>}
          {syncOtherDays && multiDaySyncConflicts.length > 0 && <div className="map-workspace-apply-status is-blocked" role="alert">
            <p>以下举办日的既有任务摊位无法按新地图编号唯一匹配。所有举办日的现场地图均保留原版本。</p>
            {multiDaySyncConflicts.map(conflict => <div key={conflict.day} className="map-workspace-sync-conflict">
              <strong>第{conflict.dayNumber}天（{formatShortEventDay(conflict.day)}）</strong>
              <ul className="map-workspace-conflicts">{conflict.blocked.map(code => <li key={code}>{code}</li>)}</ul>
            </div>)}
          </div>}
          {error && <p className="environment-error" role="alert">{error}</p>}
          <label className="map-workspace-return-option">
            <input type="checkbox" checked={returnToActivity} disabled={busy} onChange={event => setReturnToActivity(event.currentTarget.checked)} />
            完成后返回活动地图
          </label>
          <div className="map-workspace-apply-actions">
            {replacementTarget && !applyChecking && applyCheckCurrent?.status === 'needs-legacy-pin' &&
              <button type="button" className="secondary" disabled={busy} onClick={() => void pinLegacyAndRetryApplyCheck()}>加入本活动并核对</button>}
            {replacementTarget && !applyChecking && (applyPreview || applyCheckCurrent?.status === 'error') &&
              <button type="button" className="secondary" disabled={busy} onClick={retryApplyCheck}>重新核对</button>}
            <button type="button" className="primary" disabled={!canApplyCurrent || applyDay.date !== activityDay || !applyGate.allowed}
              onClick={() => void (replacingLiveMap ? updateCurrentMap() : applyCurrentMap())}>
              {busy && !applyChecking ? replacingLiveMap ? '正在更新…' : '正在套用…' : (mode === 'template' ? confirmCopyApplyLabel(replacingLiveMap) : confirmApplyLabel(replacingLiveMap))}
            </button>
          </div>
        </WorkspaceDialog>}
        {dialog === 'save-to-library' && editorSaveToLibrarySource && <TeamLibrarySaveModePanel
          key={`${editorSaveToLibrarySource.kind}:${editorSaveToLibrarySource.kind === 'activity_draft' ? editorSaveToLibrarySource.draft.id : editorSaveToLibrarySource.map.id}:${editorSaveToLibrarySource.hall.id}`}
          variant="modal"
          source={editorSaveToLibrarySource}
          teamTemplates={drafts?.template ?? []}
          disabled={busy || syncing}
          onSubmit={handleSaveActivityMapToLibrary}
          onLoadDraftFile={ensureFullCloudDraft}
          onRefreshTemplates={refreshTeamTemplates}
          onClose={() => { setEditorSaveToLibrarySource(null); setDialog(null); }}
        />}
        {dialog === 'exit' && exitConfirm && <MapExitConfirmDialog
          templateName={edit?.file.name}
          decision={exitConfirm}
          busy={busy || syncing}
          onCancel={closeExitDialog}
          onConfirm={confirmWorkspaceExit}
        />}
        {importDialog}
      </>}>
      {edit ? <MapTemplateEditor key={`${edit.id}:${editorResetKey}`} value={edit.file} disabled={busy || (mode === 'activity' ? !capabilities?.canEditActivity : !capabilities?.canEditTemplates)} workspace tool={tool} onToolChange={editorToolChange} drawPreset={drawPreset} drawRequest={drawRequest} matrixRequest={matrixRequest} registerActionGuard={registerActionGuard} zoom={zoom} maxZoom={maxZoom} onZoomChange={changeZoom} fitKey={fitKey} historyRevision={historyRevision} viewportSize={viewportSize}
        background={background && { width: background.width, height: background.height, opacity: background.opacity, url: previewUrl }}
        backgroundControls={<div className="map-workspace-background-controls">
          <button type="button" className="secondary" disabled={!canEditActiveDraft || busy || syncing || editingCell || (mode === 'activity' && Boolean(edit.hallId))}
            title={mode === 'activity' && edit.hallId ? '活动独立地图固定归属当前展厅' : !canEditActiveDraft ? '当前账号仅可查看' : undefined}
            onClick={openLocationDialog}>设置会场与展厅</button>
          <button type="button" className="secondary" disabled={!canEditActiveDraft || busy || syncing || editingCell} onClick={() => imageInput.current?.click()}>{edit.image ? '更换底图' : '上传底图'}</button>
          {edit.image && background && <label>底图透明度 <output>{Math.round(background.opacity * 100)}%</output>
            <input type="range" min={0} max={100} value={Math.round(background.opacity * 100)} disabled={!canEditActiveDraft || busy || syncing || editingCell} onChange={event => {
              setEdit({ ...edit, file: { ...edit.file, background: { ...background, opacity: Number(event.currentTarget.value) / 100 } }, dirty: true });
            }} />
          </label>}
        </div>}
        onChange={changeEditorFile} onCellEditChange={setEditingCell} /> :
        <div className="map-workspace-empty">
          <MapPlus size={28} /><h1>地图模板编辑器</h1>
          <p>{drafts ? '从已保存模板开始，或选择空白底图、上传图片来制作地图。' : error || '正在读取地图草稿…'}</p>
          <div className="map-draft-actions">
            <button type="button" className="primary" disabled={!drafts || locked} aria-keyshortcuts="Shift+N" title="Shift+N" onClick={() => newTemplateDialog('blank')}>添加空白底图</button>
            <button type="button" className="secondary" disabled={!drafts || locked} onClick={() => newTemplateDialog('image')}>上传底图</button>
          </div>
        </div>}
    </MapWorkspaceShell>
  </div>, document.body);

  const venueChatEditor: MapManagementProps['venueChatEditor'] = eventId && eventName && activityDay && capabilities?.canEditActivity ? {
    dayLabel: `${eventName} · 第${activityDayContext?.number ?? 1}天 · ${activityDay}`,
    venueIds: new Set([
      ...activeConfigurations.map(row => row.venue.id),
      ...activityMaps.flatMap(map => map.event_day === activityDay && map.hall?.venue ? [map.hall.venue.id] : []),
    ]),
    render: (venueId, disabled, onBusyChange) => <FieldChatRoomEditor client={client} scope={{ teamId, eventId, userId }}
      eventDay={activityDay} venueId={venueId} disabled={disabled} onBusyChange={onBusyChange} />,
  } : undefined;
  const publishedActivityRevisions = useMemo(() => {
    const map: Record<string, number> = {};
    for (const row of configurations) {
      if (typeof row.publishedDraftRevision === 'number') {
        map[`${row.hall.id}:${row.eventDay ?? ''}`] = row.publishedDraftRevision;
      }
    }
    return map;
  }, [configurations]);
  const activityVenues = new Map(explicitActivityVenues.map(venue => [venue.id, venue]));
  const attachedActivityHalls = new Map<string, HallRow>();
  const activeActivityHalls = new Map<string, MapManagementActivityHall>();
  for (const row of configurations) {
    activityVenues.set(row.venue.id, row.venue);
    attachedActivityHalls.set(row.hall.id, row.hall);
    if (row.eventDay === activityDay) activeActivityHalls.set(row.hall.id, { hall: row.hall, venue: row.venue, draft: row.draft,
      published: row.publishedMapId ? activityMaps.find(map => map.id === row.publishedMapId) : undefined,
      publishedDraftRevision: row.publishedDraftRevision });
  }
  for (const map of activityMaps) {
    if (!map.hall?.venue) continue;
    const venue = map.hall.venue;
    const hall = { id: map.hall.id, name: map.hall.name, venue_id: venue.id };
    activityVenues.set(venue.id, venue);
    attachedActivityHalls.set(hall.id, hall);
    if ((map.event_day ?? null) === activityDay) activeActivityHalls.set(hall.id, { ...activeActivityHalls.get(hall.id), hall, venue, published: map });
  }
  for (const venue of venues) {
    if (activityVenues.has(venue.id)) activityVenues.set(venue.id, venue);
  }
  for (const hall of halls) {
    if (attachedActivityHalls.has(hall.id)) attachedActivityHalls.set(hall.id, hall);
  }
  const venueOrderMap = new Map<string, number>();
  for (const venue of explicitActivityVenues) {
    if (typeof venue.sortOrder === 'number') venueOrderMap.set(venue.id, venue.sortOrder);
  }
  for (const map of activityMaps) {
    if (map.hall?.venue?.id && typeof map.venue_sort_order === 'number' && !venueOrderMap.has(map.hall.venue.id)) {
      venueOrderMap.set(map.hall.venue.id, map.venue_sort_order);
    }
  }
  const hallOrderMap = new Map<string, number>(Object.entries(hallOrders));
  for (const map of activityMaps) {
    if (map.hall?.id && typeof map.hall_sort_order === 'number' && !hallOrderMap.has(map.hall.id)) {
      hallOrderMap.set(map.hall.id, map.hall_sort_order);
    }
  }
  const orderedActivityVenues = sortActivityVenues([...activityVenues.values()], venueOrderMap);
  const orderedAttachedHalls = sortActivityHalls([...attachedActivityHalls.values()], hallOrderMap);
  const activeHallOrderIndex = new Map(
    sortActivityHalls([...activeActivityHalls.values()].map(item => item.hall), hallOrderMap)
      .map((hall, index) => [hall.id, index]),
  );
  const orderedActiveActivityHalls = [...activeActivityHalls.values()]
    .sort((left, right) => (activeHallOrderIndex.get(left.hall.id) ?? 0) - (activeHallOrderIndex.get(right.hall.id) ?? 0));

  return <>
    <div className="map-management-workspace" onKeyDown={blankShortcut}>
      <MapManagement key={`${userId}:${teamId}:${eventId ?? ''}`} teamName={teamName} venues={venues} halls={halls} templates={drafts?.template ?? []}
        appliedActivityTemplates={appliedActivityTemplates}
        activityMapDrafts={activeDrafts}
        publishedActivityRevisions={publishedActivityRevisions}
        venueChatEditor={venueChatEditor}
        renderBackgroundLibrary={capabilities?.canReadTemplates ? (hall, disabled, _inActivity, onBusyChange) => <HallMapBackgroundLibrary
          key={`${teamId}:${userId}:${hall.id}`} client={client} scope={templateCloudScope} hallId={hall.id} disabled={disabled}
          allowDelete={capabilities.canManageCatalogue} onBusyChange={onBusyChange}
          revisionKey={drafts?.template.filter(draft => draft.hallId === hall.id).map(draft => `${draft.id}:${draft.revision}`).join(',') ?? ''}
          onCreate={capabilities.canEditTemplates ? background => createManagedTemplateFromBackground(hall, background) : undefined} /> : undefined}
        loading={catalogLoading || capabilitiesLoading || activityLoading} busy={Boolean(entryDisabled || locked)} error={error || loadWarning}
        canEdit={capabilities?.canEditTemplates ?? false} canEditActivity={capabilities?.canEditActivity ?? false}
        activityOnly={Boolean(activityView || (!capabilities?.canReadTemplates && capabilities?.canReadActivity))}
        initialTab={activityView ? 'activity' : 'venues'}
        activity={eventId && eventName && capabilities?.canReadActivity ? { id: eventId, name: eventName, dayNumber: activityDayContext?.number ?? 1,
          day: activityDay, days: activityDayContext?.numberedDays, onDayChange: activityDayContext?.onDayChange,
          dayChangeDisabled: activityDayContext?.dayChangeDisabled, venues: orderedActivityVenues,
          mapBoothHyphenated: mapBoothHyphenated ?? true,
          orderRevision,
          removalDirectory: activityRemovalDirectory({ venues, halls }, explicitActivityVenues, [
            ...attachedActivityHalls.keys(), ...(drafts?.activity ?? []).flatMap(draft => draft.hallId ? [draft.hallId] : []),
          ]),
          attachedHalls: orderedAttachedHalls, halls: orderedActiveActivityHalls, publishedMaps: activityMaps,
          allConfigurations: configurations, mapContentHashes } : undefined}
        onRetry={retryCloudRead}
        onCreateVenue={capabilities?.canManageCatalogue ? createManagedVenue : undefined}
        onAttachVenue={capabilities?.canEditActivity ? attachManagedVenue : undefined}
        onEditVenue={capabilities?.canManageCatalogue ? editManagedVenue : undefined}
        onDeleteVenue={capabilities?.canManageCatalogue ? deleteManagedVenue : undefined}
        onCreateHall={capabilities?.canManageCatalogue ? createManagedHall : undefined}
        onAttachHall={capabilities?.canEditActivity ? attachManagedHall : undefined}
        onEditHall={capabilities?.canManageCatalogue ? editManagedHall : undefined}
        onDeleteHall={capabilities?.canManageCatalogue ? deleteManagedHall : undefined}
        onCreateTemplate={capabilities?.canEditTemplates ? createManagedTemplate : undefined}
        onEditTemplate={openManagedTemplate}
        onDeleteTemplate={capabilities?.canEditTemplates && capabilities?.canManageCatalogue ? deleteManagedTemplate : undefined}
        onRemoveActivityVenue={capabilities?.canEditActivity ? (venue, count) => removeManagedActivityLocation('venue', venue, count) : undefined}
        onRemoveActivityHall={capabilities?.canEditActivity ? (hall, count, day) => removeManagedActivityLocation('hall', hall, count, day) : undefined}
        onRemoveActivityTemplate={capabilities?.canEditActivity ? removeManagedActivityTemplate : undefined}
        onOpenActivityDraft={capabilities?.canEditActivity ? openManagedActivityDraft : undefined}
        onApplyTemplate={canApplyActivity ? applyTemplate : undefined}
        onApplyTemplateWithPreferences={canApplyActivity ? lifecycle.applyTemplateWithPreferences : undefined}
        onUnapplyTemplate={capabilities?.canEditActivity ? unapplyTemplate : undefined}
        onUnapplyActivityMap={capabilities?.canEditActivity ? lifecycle.unapplyManagedActivityMap : undefined}
        onReorderActivityLocations={capabilities?.canEditActivity ? lifecycle.reorderManagedActivityLocations : undefined}
        onPreviewReplacement={canApplyActivity ? previewActivityMapReplacement : undefined}
        onPinLegacyReplacement={canApplyActivity ? pinTemplateForLegacyReplacement : undefined}
        onViewActivityMap={map => { window.location.hash = eventFieldHash({ teamId, eventId: eventId!, mapId: map.id }); }}
        onEditActivityMap={capabilities?.canEditActivity ? editActivityMap : undefined}
        onSaveActivityMapToLibrary={capabilities?.canEditTemplates && capabilities?.canEditActivity ? handleSaveActivityMapToLibrary : undefined}
        onLoadDraftFile={ensureFullCloudDraft}
        onImportTemplate={capabilities?.canEditTemplates ? startSmartImport : undefined}
        onAssignTemplateHall={capabilities?.canEditTemplates ? extras.assignManagedTemplateHall : undefined}
        onCreatePickerVenue={selectors.onCreateVenue}
        onApplyTemplateMultiDay={canApplyActivity ? extras.applyTemplateMultiDay : undefined}
        onSyncActivityMapDays={canApplyActivity ? extras.syncActivityMapAcrossDays : undefined}
        onPrepareActivityTemplate={canApplyActivity && capabilities?.canEditTemplates ? extras.prepareManagedActivityTemplate : undefined}
        onBusyChange={onManagementBusyChange} onDialogOpenChange={onManagementDialogChange} />
      {notice && !workspaceOpen && <p className="environment-message" role="status">{notice}</p>}
    </div>
    {!workspaceOpen && importDialog}
    <input type="file" accept=".zip,.json,application/zip,application/json" ref={templateInput} hidden onChange={event => void importFile(event)} />
    <input type="file" accept={backgroundImageTypes} ref={imageInput} hidden onChange={event => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = '';
      if (file) void attachImage(file, 'replace');
    }} />
    {workspace}
  </>;
}

export function WorkspaceDialog({ title, children, busy, onClose }: { title: string; children: ReactNode; busy: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => { if (dialog?.open) dialog.close(); };
  }, []);
  return <dialog ref={ref} className="map-workspace-dialog" aria-labelledby={titleId} onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <header><h2 id={titleId}>{title}</h2><button type="button" className="text-button" disabled={busy} onClick={onClose}>关闭</button></header>
    {children}
  </dialog>;
}
