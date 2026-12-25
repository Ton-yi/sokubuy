import { lazy, Suspense, useEffect, useMemo, useRef, useState, useId, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Hand, ListTree, MapPlus, MousePointer2, Scan, Settings2 } from 'lucide-react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { generateBoothUnits } from '../domain/booths.ts';
import { validateMapTemplateFile, type MapTemplateFile } from '../domain/map-template-file.ts';
import { loadCloudDemandTasks } from '../lib/cloud-demand.ts';
import {
  eventFieldHash, loadEventFieldMap, MapReplacementSourceMissingError, previewEventMapReplacement,
  previewEventMapReplacementWithPreferences, replaceEventMap,
  type EventMapRow, type HallRow, type MapReplacementPreview,
} from '../lib/event-maps.ts';
import {
  computeMovedBoothPreview,
  summarizeParsedTemplatePackage,
  type MovedBoothReplacementDiff,
  type ParsedTemplatePackageSummary,
} from '../lib/event-studio-preview.ts';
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
  mapsActivityApplyActionLabel, mapsActivityDraftLabel, mapsActivityIndependentLabel, mapsConfirmApplyLabel,
  mapsConfirmCopyApplyLabel, mapsFormatDateTime, mapsTeamTemplateLabel, useMapsMessages,
} from '../i18n/maps.ts';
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
import MapManagement, { type MapManagementActivityHall } from './MapManagement.tsx';
import MapReplacementStatusCard from './map-workbench/MapReplacementStatusCard.tsx';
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
import { useMapWorkbenchV081 } from './map-workbench/useMapWorkbenchV081.ts';
import EventReadinessStrip from './workspace/EventReadinessStrip.tsx';
import { listMyTeamMarketplaceMaps, type MarketplaceListingSummary } from '../lib/map-marketplace.ts';
import './map-draft-workbench.css';

const MapMarketplaceModal = lazy(() => import('./map-workbench/MapMarketplaceModal.tsx'));
const PublishMapMarketplaceDialog = lazy(() => import('./map-workbench/PublishMapMarketplaceDialog.tsx'));
const MapAiStudioModal = lazy(() => import('./map-workbench/MapAiStudioModal.tsx'));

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
  canPublishToMarketplace?: boolean;
  hasCompletedHistory?: boolean;
  onOpenTasks?: () => void;
  onOpenMembers?: () => void;
};

const tools = [
  { id: 'select', labelKey: 'wbToolSelect', Icon: MousePointer2 }, { id: 'pan', labelKey: 'wbToolPan', Icon: Hand },
  { id: 'draw', labelKey: 'wbToolDraw', Icon: MapPlus }, { id: 'browse', labelKey: 'wbToolBrowse', Icon: ListTree },
  { id: 'settings', labelKey: 'wbToolSettings', Icon: Settings2 },
] as const;

export default function MapDraftWorkbench({ scope, eventId, eventName, activityDayContext, activityView, mapBoothHyphenated, client, teamId, userId, teamName, onManagementBusyChange, onManagementDialogChange,
  workspaceOpen, onWorkspaceChange, entryDisabled, onOpenChange, onEditLockChange, onMapApplied, appliedMapId, canPublishToMarketplace, hasCompletedHistory, onOpenTasks, onOpenMembers }: Props) {
  const { t, locale } = useMapsMessages();
  const resolvedTeamName = teamName ?? t('wbDefaultTeamName');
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
  const [lastParsedImport, setLastParsedImport] = useState<ParsedTemplatePackageSummary | null>(null);
  const pendingImportLocationRef = useRef<TemplateLocation | null>(null);
  const [marketplaceTab, setMarketplaceTab] = useState<{ active: boolean; initialSearch?: string; hall?: HallRow; catalogVersion?: number } | null>(null);
  const [marketSeriesTags, setMarketSeriesTags] = useState<string[]>([]);
  const [crossStepImport, setCrossStepImport] = useState<{ draft: CloudMapDraft; hall: HallRow; eventId: string } | null>(null);
  const [aiStudioSession, setAiStudioSession] = useState<{ hall: HallRow | null; initialFile?: File } | null>(null);
  const [publishTarget, setPublishTarget] = useState<CloudMapDraft | null>(null);
  const [teamMarketplaceListings, setTeamMarketplaceListings] = useState<ReadonlyMap<string, MarketplaceListingSummary>>(() => new Map());
  const [marketplaceSyncTick, setMarketplaceSyncTick] = useState(0);
  const marketplaceMutationEpoch = useRef(0);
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
    onOpenChange(workspaceOpen || dialog !== null || pendingImport !== null || publishTarget !== null || aiStudioSession !== null);
    return () => onOpenChange(false);
  }, [workspaceOpen, dialog, pendingImport, publishTarget, aiStudioSession, onOpenChange]);

  useEffect(() => {
    setTeamMarketplaceListings(new Map());
    const controller = new AbortController();
    const epoch = marketplaceMutationEpoch.current;
    void listMyTeamMarketplaceMaps(client, userId, teamId, controller.signal).then(items => {
      if (controller.signal.aborted || marketplaceMutationEpoch.current !== epoch) return;
      const map = new Map<string, MarketplaceListingSummary>();
      for (const item of items) {
        if (item.sourceDraftId && item.status === 'published') map.set(item.sourceDraftId, item);
      }
      setTeamMarketplaceListings(map);
    }).catch(() => { /* Marketplace index is optional when offline or unmigrated. */ });
    return () => controller.abort();
  }, [client, userId, teamId, marketplaceSyncTick]);

  const publishedMarketplaceDraftIds = useMemo(() => new Set(teamMarketplaceListings.keys()), [teamMarketplaceListings]);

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
    setDialog(null); setExitConfirm(null); setEditorSaveToLibrarySource(null); setEditingCell(false); resetHistory();
    setPendingImport(null); setLastParsedImport(null); setMarketplaceTab(null); setCrossStepImport(null); setPublishTarget(null); setAiStudioSession(null);
  }, [templateScope, activityScope]);
  const templateRevisionSignature = useMemo(() => drafts?.template.map(d => `${d.id}:${d.revision}`).join(',') ?? '', [drafts?.template]);
  const v081 = useMapWorkbenchV081({
    client, templateCloudScope, canReadTemplates: Boolean(capabilities?.canReadTemplates),
    canEditTemplates: Boolean(capabilities?.canEditTemplates),
    readinessEventId: eventId, needActivityTaskCheck: Boolean(activityView && eventId && !activityLoading && activityMaps.length === 0),
    ensureFullCloudDraft, managementMutation, templateRevisionSignature,
  });
  const effectiveCanPublishToMarketplace = Boolean((canPublishToMarketplace ?? true) && capabilities?.canManageCatalogue);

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
        notify(t('wbLocationClearedNotice'));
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
      if (!request.signal.aborted) setImageError(t('wbCloudBgLoadError'));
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
    catch (cause) { return cause instanceof Error ? cause.message : t('wbInvalidContentFallback'); }
  }, [edit?.file, t]);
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
      setError(t('wbDraftNotLoadedError'));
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
    if (synced?.status === 'cleared') notify(t('wbLocationClearedNotice'));
    else setNotice('');
    setTool('select');
    setMainMenuOpen(false);
    fitCanvas();
  }

  function notify(message: string) {
    setNotice(message);
    setNoticeId(id => id + 1);
  }

  useEffect(() => {
    if (!notice || workspaceOpen) return;
    const timer = window.setTimeout(() => setNotice(''), 4000);
    return () => window.clearTimeout(timer);
  }, [notice, noticeId, workspaceOpen]);

  function applyLocation() {
    if (!edit || busy || editingCell || !createLocation) return;
    const synced = resolveImportedTemplateLocation(createLocation, activeDirectory);
    if (!synced.location) {
      setCreateLocation(null);
      setError(t('wbLocationInvalidError'));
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
    newMap, blankShortcut, newTemplateDialog, exportFile, attachImage, importFile, importDroppedFile, openImportedInEditor, canImport
  } = createMapFileActions({
    canvas, operations, activeDirectory, capabilities, setMode, setLocation, setEdit, setDialog, creationFromManager, notify,
    workspaceOpen, onWorkspaceChange, locked, drafts, setCreateLocation, location, setCreateName,
    setCreateSplitNumbering, dialog, entryDisabled, mode, setNotice, includeImage, autosaveBlockedFor, edit,
    createLocation, createName, createSplitNumbering, eventId, eventName, mapBoothHyphenated,
    resetImportedActivityEditor: () => { resetHistory(); setEditorResetKey(key => key + 1); },
    onImportInspected: inspected => {
      setLastParsedImport(summarizeParsedTemplatePackage([{
        name: inspected.template.name,
        hallName: pendingImportLocationRef.current?.hallName ?? inspected.template.name,
        cells: inspected.template.cells,
      }], inspected.fileName));
      setPendingImport({ inspected, defaultLocation: pendingImportLocationRef.current });
    },
  });

  /** Picker and drop imports use the same pre-assignment and image defaults. */
  function prepareSmartImport(selectedHall?: HallRow) {
    if (!canImport || locked || (!workspaceOpen && entryDisabled)) return false;
    setLastParsedImport(null);
    // Guard against callers wiring this straight to onClick (a MouseEvent is not a hall).
    const hall = selectedHall && typeof selectedHall === 'object' && 'venue_id' in selectedHall ? selectedHall : undefined;
    pendingImportLocationRef.current = hall
      ? resolveDefaultImportLocation(hall, activeDirectory)
      : workspaceOpen ? resolveImportedTemplateLocation(edit?.location ?? location, activeDirectory).location : null;
    includeImage.current = true;
    return true;
  }

  function startSmartImport(selectedHall?: HallRow) {
    if (prepareSmartImport(selectedHall)) templateInput.current?.click();
  }

  async function importTemplateFile(file: File, selectedHall?: HallRow) {
    if (prepareSmartImport(selectedHall)) await importDroppedFile(file);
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
      throw new Error(t('wbApplySaveFirstError'));
    }
    if (!draftCellCount(template)) throw new Error(t('wbApplyAddBoothsError'));
    if (replacement) return replaceAppliedMap(template, replacement.map, replacement.preview);
    const configuration = activeConfigurations.find(row => row.hall.id === hall.id);
    if (configuration?.publishedMapId || activeMapForHall(hall.id)) {
      throw new Error(t('wbApplyHallAlreadyHasMap'));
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
      throw new Error(t('wbConfirmDayAndTemplateError'));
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
  async function loadReplacementDiff(
    template: CloudMapDraft,
    map: EventMapRow,
    options?: { boothHyphenated?: boolean },
    signal?: AbortSignal,
  ): Promise<MovedBoothReplacementDiff[]> {
    if (!eventId) return [];
    const abortSignal = signal ?? new AbortController().signal;
    const full = template.file.cells.length > 0 ? template : await ensureFullCloudDraft(template, abortSignal);
    if (abortSignal.aborted || full.file.cells.length === 0) return [];
    const live = await loadEventFieldMap(client, { teamId, eventId, mapId: map.id }, abortSignal, false, userId, {
      expectedTemplateVersionId: map.template_version_id,
    });
    if (abortSignal.aborted) return [];
    const stableKeys = (units: readonly { cellId: string; suffix: string; code: string; id?: string }[]) => {
      const seen = new Map<string, number>();
      return units.map(unit => {
        const count = (seen.get(unit.cellId) ?? 0) + 1;
        seen.set(unit.cellId, count);
        return { id: `${unit.cellId}:${unit.suffix || count}`, code: unit.code, boothId: unit.id };
      });
    };
    const oldEntries = stableKeys(live.map.units);
    const hyphenated = options?.boothHyphenated ?? (full.file.numbering.format === 'hyphenated');
    const newUnits = generateBoothUnits(full.file.cells, {
      ...full.file.numbering,
      format: hyphenated ? 'hyphenated' : 'compact',
    });
    const newEntries = stableKeys(newUnits);
    const taskCountsByStableId = new Map<string, number>();
    try {
      const tasks = await loadCloudDemandTasks(client, teamId, eventId, abortSignal);
      const stableByBoothId = new Map(oldEntries.filter(entry => entry.boothId).map(entry => [entry.boothId!, entry.id]));
      const stableByCode = new Map(oldEntries.map(entry => [entry.code, entry.id]));
      for (const task of tasks) {
        if ((task.eventDay ?? null) !== (map.event_day ?? null)) continue;
        const stableId = (task.eventBoothId && stableByBoothId.get(task.eventBoothId)) || stableByCode.get(task.boothCode);
        if (stableId) taskCountsByStableId.set(stableId, (taskCountsByStableId.get(stableId) ?? 0) + 1);
      }
    } catch {
      /* Task counts are advisory; fall back to 0 when unavailable. */
    }
    return computeMovedBoothPreview(oldEntries, newEntries, taskCountsByStableId);
  }
  async function pinTemplateForLegacyReplacement(template: CloudMapDraft) {
    if (!activityCloudScope || !canApplyActivity || dirty || template.eventId) {
      throw new Error(t('wbConfirmActivityPermError'));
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
    notify(t('wbReplacedMapNotice', { name: map.hall?.name ?? map.name, count: result.booth_count }));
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
    if (!result.publishedMapId) throw new Error(t('wbApplyVerifyError'));
    updateConfiguration(result);
    notify(t('wbAppliedMapNotice', { name: mapName, dayNumber: activityDayContext?.number ?? 1 }));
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
    onClose={() => { setPendingImport(null); setLastParsedImport(null); setError(''); }} />;
  const switchableTemplates = drafts && (eventId && capabilities?.canEditActivity ? ['template', 'activity'] as const : ['template'] as const).flatMap(target => (target === 'activity' ? activeDrafts ?? [] : drafts.template).map(draft => ({
    id: draft.id, name: draft.file.name, target, draft,
    detail: [target === 'activity' ? t('mgmtDayShort', { dayNumber: activityDayContext?.number ?? 1 }) : t('wbSwitchTypeTemplate'), draftLocation(draft), draft.localOnly ? t('wbPendingSync') : undefined].filter(Boolean).join(' · '),
  })));
  const members = [
    ...collaboration.activeEditors.map(member => ({ id: `active-${member.id}`, name: member.name, status: 'editing' as const, detail: member.sessionCount && member.sessionCount > 1 ? t('wbActiveTabsDetail', { count: member.sessionCount }) : undefined })),
    ...collaboration.previousEditors.map(member => ({ id: `past-${member.id}`, name: member.name, status: 'previous' as const, detail: member.lastEditedAt ? mapsFormatDateTime(member.lastEditedAt, locale) : undefined })),
  ];
  const syncWarning = loadWarning && <div className="map-draft-sync-warning" role="status">
    <span>{loadWarning}</span><button type="button" className="text-button" disabled={locked} onClick={retryCloudRead}>{t('wbRetrySyncButton')}</button>
  </div>;
  const workspace = workspaceOpen && createPortal(<div className="map-editor-page-root" onKeyDown={blankShortcut}>
    <MapWorkspaceShell title={edit?.file.name ?? t('mgmtMapTemplates')} subtitle={editRevisionLabel ?? t('wbMapWorkspace')}
      locationBadge={edit ? {
        label: draftLocation(edit) ?? t('wbAssignLocationPill'),
        assigned: locationBadgeAssigned,
        // Keep the editable badge a <button> while temporarily busy so focus and title do not flicker.
        editable: canEditActiveDraft && !(mode === 'activity' && Boolean(edit.hallId)),
        disabled: busy || syncing || editingCell,
        title: mode === 'activity' && edit.hallId ? t('wbActivityLocationFixedTitle')
          : !canEditActiveDraft ? t('wbLocationReadOnlyTitle') : t('wbLocationEditableTitle'),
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
        label: t('mgmtSaveToLibrary'), enabled: canSaveEditorToLibrary,
        hint: saveToLibraryHint,
        onClick: () => void startEditorSaveToLibrary(),
      } : undefined}
      applyAction={eventId && canApplyActivity ? {
        label: mapsActivityApplyActionLabel(t, replacingLiveMap, applyNeedsSave), enabled: canStartApply,
        hint: canStartApply ? applyActionHint : applyHint,
        onClick: () => void startActivityApply(),
      } : undefined}
      onDuplicate={mode === 'template' && edit && !imageUnavailable ? duplicate : undefined} onReplaceBackground={edit && canEditActiveDraft && !editingCell ? () => imageInput.current?.click() : undefined}
      onImport={canImport ? () => startSmartImport() : undefined} onExport={edit ? withImage => void exportFile(withImage) : undefined} hasBackgroundImage={Boolean(edit?.image)}
      onShowVersions={saved ? () => void showVersions() : undefined}
      onDiscard={edit && (dirty || editingCell || edit.revision <= 0 || Boolean(fileValidationError)) ? handleDiscardFromMenu : undefined}
      discardLabel={edit && edit.revision <= 0 ? t('wbClearUnsavedDraft') : t('wbDiscardUnsavedChanges')}
      canSave={Boolean((mode === 'activity' ? capabilities?.canEditActivity : capabilities?.canEditTemplates) && drafts && edit && !fileValidationError && !busy && !syncing && !editingCell && dialog !== 'exit' && (dirty || edit.localOnly))}
      navigationLocked={locked} busy={busy || syncing}
      savedLabel={edit ? (saveInFlight.current ? t('bgLibSaving') : dirty ? t('wbStatusUnsaved') : edit.localOnly ? t('wbPendingSync') : t('wbStatusSavedVersion', { revision: edit.revision })) : undefined}
      notice={notice} noticeId={noticeId} error={fileValidationError || error} members={members}
      onViewportResize={onViewportResize}
      zoom={{ percent: zoom * 100, onIn: () => stepZoom(.25), onOut: () => stepZoom(-.25), onFit: fitCanvas,
        rule: zoomRule, onRuleChange: canEditZoomRule ? changeZoomRule : undefined }}
      tools={{ items: tools.map(({ id, labelKey, Icon }) => ({ id, label: t(labelKey), shortcut: id === 'browse' ? undefined : mapEditorToolShortcuts[id],
        icon: id === 'select' && tool === 'range' ? <Scan size={20} /> : <Icon size={20} />, active: tool === id || (id === 'select' && tool === 'range') || (id === 'draw' && tool === 'matrix'), disabled: busy || !edit,
        onClick: () => chooseTool(id, id === 'draw'),
        popup: id === 'draw' ? <MapDrawPreset splitNumbering={edit?.file.numbering.splitNumbering} client={client} userId={userId} value={drawPreset} onChange={setDrawPreset} onOpenMatrix={openMatrix} prefixes={[...new Set(edit?.file.cells.map(cell => cell.prefix).filter(Boolean) ?? [])]} /> : undefined,
        subtools: id === 'select' ? [
          { id: 'select', label: t('wbToolSelect'), shortcut: mapEditorToolShortcuts.select, icon: <MousePointer2 size={17} />, active: tool === 'select', onClick: () => chooseTool('select') },
          { id: 'range', label: t('wbToolRange'), shortcut: mapEditorToolShortcuts.range, icon: <Scan size={17} />, active: tool === 'range', onClick: () => chooseTool('range') },
        ] : undefined,
      })) }}
      overlays={<>
        {(loadWarning || imageError) && <div className="map-editor-sync-notices">
          {syncWarning}
          {imageError && <div className="map-draft-sync-warning" role="status">
            <span>{imageError}</span><button type="button" className="text-button" onClick={() => setImageAttempt(attempt => attempt + 1)}>{t('wbReloadBgButton')}</button>
          </div>}
        </div>}
        {(dialog === 'blank' || dialog === 'image' || dialog === 'location') && <WorkspaceDialog title={dialog === 'location' ? t('wbDialogLocationTitle') : dialog === 'blank' ? t('wbDialogBlankTitle') : t('wbDialogImageTitle')} busy={busy} onClose={() => { setDialog(null); if (creationFromManager.current) { creationFromManager.current = false; onWorkspaceChange(false); } }}>
          {dialog !== 'location' && <label className="map-workspace-name-field">{t('importTemplateName')}<input maxLength={200} value={createName} onChange={event => setCreateName(event.currentTarget.value)} placeholder={t('wbNameDefaultHallPlaceholder')} /></label>}
          {dialog !== 'location' && <SplitNumberingSelect numbering={{ format: 'hyphenated', numberWidth: 2, splitNumbering: createSplitNumbering }}
            onChange={setCreateSplitNumbering} disabled={busy} />}
          <TemplateVenuePicker {...selectors} value={createLocation} onChange={setCreateLocation} disabled={busy} />
          {locationError && <p className="event-map-note">{t('wbCatalogLoadErrorNote')}</p>}
          {error && <p className="environment-error" role="alert">{error}</p>}
          {dialog === 'image' ? <ImageUpload accept={backgroundImageTypes} disabled={locked} onFile={file => attachImage(file, 'new-template')} />
          : <button type="button" className="primary" disabled={busy || (dialog === 'location' && !createLocation)} onClick={() => {
            if (dialog === 'location') applyLocation();
            else newMap('template', createLocation, { title: createName, splitNumbering: createSplitNumbering });
          }}>{dialog === 'location' ? t('wbApplyHallButton') : t('wbAddBlankBgButton')}</button>}
        </WorkspaceDialog>}
        {dialog === 'versions' && <WorkspaceDialog title={t('wbDialogVersionsTitle')} busy={busy} onClose={() => setDialog(null)}>
          <p>{t('wbVersionsIntro')}</p>
          {!versions && !versionError && <p role="status">{t('wbVersionsLoading')}</p>}
          {versionError && <p className="environment-error" role="alert">{versionError}</p>}
          <ul className="map-workspace-versions">{versions?.map(version => <li key={`${version.localOnly ? 'local' : 'cloud'}:${version.revision}`}>
            <div><strong>{version.localOnly
              ? t('wbVersionLocalTitle', { revision: version.revision, name: version.file.name })
              : t('wbVersionCloudTitle', { revision: version.revision, name: version.file.name })}</strong>
            <small>{t('wbVersionMeta', { time: version.savedAt ? mapsFormatDateTime(version.savedAt, locale) : t('wbVersionEarlySave'), cells: version.file.cells.length })}</small></div>
            {Boolean(version.localOnly) === Boolean(edit?.localOnly) && version.revision === edit?.revision ? <span>{t('wbVersionCurrent')}</span> : <button type="button" className="secondary" disabled={locked} onClick={() => restoreVersion(version)}>{t('wbVersionRestore')}</button>}
          </li>)}</ul>
        </WorkspaceDialog>}
        {dialog === 'apply' && applyDay && <WorkspaceDialog title={replacingLiveMap ? (mode === 'template' ? t('wbApplyTitleCopyReplace') : t('wbApplyTitleUpdate')) : (mode === 'template' ? t('wbApplyTitleCopyApply') : t('wbApplyTitleApply'))} busy={busy} onClose={closeApplyDialog}>
          <p>{t(mode === 'template' ? (replacingLiveMap ? 'wbApplyDescTeamReplace' : 'wbApplyDescTeamNew') : (replacingLiveMap ? 'wbApplyDescActivityReplace' : 'wbApplyDescActivityNew'), {
            sourceLabel: mode === 'template' ? mapsTeamTemplateLabel(t, saved?.revision ?? 0) : mapsActivityDraftLabel(t, activityDayLabel, saved?.revision ?? 0),
            name: saved?.file.name ?? '',
            eventName: eventName ?? '',
            dayPart: applyDay.date ? t('dlgDayWithParenDate', { dayNumber: applyDay.number, date: applyDay.date }) : t('mgmtDayShort', { dayNumber: applyDay.number }),
            location: draftLocation(edit) ?? '',
          })}</p>
          {replacingLiveMap && liveStatus && <p className="map-workspace-apply-revisions">
            <span data-tone="live">{liveStatus.label}</span><span aria-hidden="true">→</span>
            <span data-tone="team">{mode === 'activity' ? mapsActivityIndependentLabel(t, saved?.revision ?? 0) : mapsTeamTemplateLabel(t, saved?.revision ?? 0)}</span>
          </p>}
          {applyDay.date !== activityDay && <p className="environment-error" role="alert">{t('wbApplyDayChangedError')}</p>}
          {replacingLiveMap && !replacementTarget && !busy && <p className="environment-error" role="alert">
            {currentLiveMap ? t('wbApplySaveBeforeUpdateError') : t('wbApplyLiveNotReadyError')}</p>}
          <MapReplacementStatusCard checking={applyChecking} preview={applyPreview} />
          {mode === 'activity' && replacingLiveMap && otherDays.length > 0 && <fieldset className="map-workspace-multiday-sync" disabled={busy}>
            <legend>{t('wbOtherDaysLegend')}</legend>
            <label className="map-workspace-return-option">
              <input type="checkbox" checked={syncOtherDays} onChange={event => {
                const checked = event.currentTarget.checked;
                setSyncOtherDays(checked);
                if (!checked) setMultiDaySyncConflicts([]);
              }} />
              {t('wbSyncOtherDaysCheck')}
            </label>
            <small>{t('wbSyncOtherDaysHint')}</small>
            {syncOtherDays && <ul className="map-workspace-sync-days" aria-label={t('wbSyncDaysListAria')}>
              {otherDays.map(day => <li key={day.date}><label><input type="checkbox" checked={selectedSyncDates.includes(day.date)}
                onChange={event => {
                  const checked = event.currentTarget.checked;
                  setSelectedSyncDates(current => checked ? [...new Set([...current, day.date])] : current.filter(date => date !== day.date));
                  setMultiDaySyncConflicts([]);
                }} />{t('selectorDayNumbered', { dayNumber: day.number, day: formatShortEventDay(day.date) })}{day.associated ? '' : t('wbSyncDayWillAttach')}</label></li>)}
            </ul>}
          </fieldset>}
          {syncOtherDays && <MapReplacementStatusCard multiDayConflicts={multiDaySyncConflicts} />}
          {error && <p className="environment-error" role="alert">{error}</p>}
          <label className="map-workspace-return-option">
            <input type="checkbox" checked={returnToActivity} disabled={busy} onChange={event => setReturnToActivity(event.currentTarget.checked)} />
            {t('wbReturnToActivityCheck')}
          </label>
          <div className="map-workspace-apply-actions">
            {replacementTarget && !applyChecking && applyCheckCurrent?.status === 'needs-legacy-pin' &&
              <button type="button" className="secondary" disabled={busy} onClick={() => void pinLegacyAndRetryApplyCheck()}>{t('dlgPinLegacyAndCheck')}</button>}
            {replacementTarget && !applyChecking && (applyPreview || applyCheckCurrent?.status === 'error') &&
              <button type="button" className="secondary" disabled={busy} onClick={retryApplyCheck}>{t('dlgRecheckMatch')}</button>}
            <button type="button" className="primary" disabled={!canApplyCurrent || applyDay.date !== activityDay || !applyGate.allowed}
              onClick={() => void (replacingLiveMap ? updateCurrentMap() : applyCurrentMap())}>
              {busy && !applyChecking ? replacingLiveMap ? t('dlgUpdating') : t('dlgApplying') : (mode === 'template' ? mapsConfirmCopyApplyLabel(t, replacingLiveMap) : mapsConfirmApplyLabel(t, replacingLiveMap))}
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
            title={mode === 'activity' && edit.hallId ? t('wbActivityLocationFixedTitle') : !canEditActiveDraft ? t('wbReadOnlyShortTitle') : undefined}
            onClick={openLocationDialog}>{t('wbSetLocationButton')}</button>
          <button type="button" className="secondary" disabled={!canEditActiveDraft || busy || syncing || editingCell} onClick={() => imageInput.current?.click()}>{edit.image ? t('wbReplaceBgButton') : t('mgmtUploadBg')}</button>
          {edit.image && background && <label>{t('wbBgOpacityLabel')} <output>{Math.round(background.opacity * 100)}%</output>
            <input type="range" min={0} max={100} value={Math.round(background.opacity * 100)} disabled={!canEditActiveDraft || busy || syncing || editingCell} onChange={event => {
              setEdit({ ...edit, file: { ...edit.file, background: { ...background, opacity: Number(event.currentTarget.value) / 100 } }, dirty: true });
            }} />
          </label>}
        </div>}
        onChange={changeEditorFile} onCellEditChange={setEditingCell} /> :
        <div className="map-workspace-empty">
          <MapPlus size={28} /><h1>{t('wbEmptyEditorTitle')}</h1>
          <p>{drafts ? t('wbEmptyEditorBody') : error || t('wbEmptyEditorLoading')}</p>
          <div className="map-draft-actions">
            <button type="button" className="primary" disabled={!drafts || locked} aria-keyshortcuts="Shift+N" title="Shift+N" onClick={() => newTemplateDialog('blank')}>{t('wbAddBlankBgButton')}</button>
            <button type="button" className="secondary" disabled={!drafts || locked} onClick={() => newTemplateDialog('image')}>{t('mgmtUploadBg')}</button>
          </div>
        </div>}
    </MapWorkspaceShell>
  </div>, document.body);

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

  const marketplaceHall = marketplaceTab?.hall ?? (marketplaceTab?.initialSearch ? halls.find(hall => hall.name === marketplaceTab.initialSearch) : undefined);
  const marketplaceVenue = marketplaceHall && venues.find(venue => venue.id === marketplaceHall.venue_id);
  const renderMarketplacePanel = (onBusyChange: (busy: boolean) => void) => <Suspense
    fallback={<p className="map-management-feedback map-management-muted" role="status">{t('mktLoading')}</p>}><MapMarketplaceModal embedded
      key={`${userId}:${teamId}:${marketplaceTab?.hall?.id ?? marketplaceTab?.initialSearch ?? ''}`}
      client={client} userId={userId} teamId={teamId} canImport={Boolean(capabilities?.canEditTemplates)}
      canPublish={effectiveCanPublishToMarketplace} teamDrafts={drafts?.template ?? []}
      teamListings={[...teamMarketplaceListings.values()]} catalogVersion={marketplaceTab?.catalogVersion}
      defaultLocation={marketplaceHall && marketplaceVenue ? { venueId: marketplaceVenue.id, venueName: marketplaceVenue.name, hallId: marketplaceHall.id, hallName: marketplaceHall.name } : null}
      inActivityContext={Boolean(eventId && canApplyActivity)}
      onRequestPublish={setPublishTarget}
      onApplyImported={eventId && canApplyActivity ? (draft => {
        setCrossStepImport(null);
        const hall = halls.find(h => h.id === draft.hallId);
        if (hall) void applyTemplate(draft, hall).catch(cause => setError(cause instanceof Error ? cause.message : t('mgmtActionError')));
      }) : undefined}
      venues={venues} halls={halls} scope={scope} initialSearch={marketplaceTab?.initialSearch}
      onCreateVenue={selectors.onCreateVenue} onCreateHall={selectors.onCreateHall}
      onImported={async draft => {
        setLoadAttempt(attempt => attempt + 1);
        setMarketplaceSyncTick(tick => tick + 1);
        notify(t('mktImportSuccess', { name: draft.file.name }));
        if (eventId && canApplyActivity && draft.hallId) {
          const matchedHall = halls.find(h => h.id === draft.hallId);
          if (matchedHall) setCrossStepImport({ draft, hall: matchedHall, eventId });
        }
      }}
      onCatalogChanged={() => setMarketplaceSyncTick(tick => tick + 1)}
      onSeriesTagsChange={setMarketSeriesTags}
      onBusyChange={onBusyChange} onClose={() => setMarketplaceTab(null)}
    /></Suspense>;

  return <>
    <div className="map-management-workspace" onKeyDown={marketplaceTab?.active ? undefined : blankShortcut}>
      {activityView && eventId && !activityLoading && activityMaps.length === 0 && v081.activityTaskCount !== null && (
        <EventReadinessStrip key={eventId} hallsCount={orderedActiveActivityHalls.length} mapsCount={0} tasksCount={v081.activityTaskCount}
          hasCompletedHistory={hasCompletedHistory} canManageEvent={Boolean(capabilities?.canEditActivity)}
          onOpenTasks={onOpenTasks} onOpenMembers={onOpenMembers} />
      )}
      {crossStepImport && crossStepImport.eventId === eventId && !workspaceOpen && !marketplaceTab?.active && eventId && canApplyActivity && (
        <div className="map-cross-step-prompt" role="status">
          <span>{t('crossStepApplyPrompt', { target: crossStepImport.hall.name })}</span>
          <div className="map-cross-step-actions">
            <button type="button" className="map-management-button is-primary" disabled={Boolean(entryDisabled || locked || dirty)}
              onClick={() => {
                const next = crossStepImport;
                void applyTemplate(next.draft, next.hall).then(() => setCrossStepImport(cur => (cur === next ? null : cur)))
                  .catch(cause => setError(cause instanceof Error ? cause.message : t('mgmtActionError')));
              }}>{t('crossStepApplyBtn')}</button>
            <button type="button" className="map-management-button is-quiet" onClick={() => setCrossStepImport(null)}>{t('crossStepLaterBtn')}</button>
          </div>
        </div>
      )}
      <MapManagement key={`${userId}:${teamId}:${eventId ?? ''}`} teamId={teamId} teamName={resolvedTeamName} venues={venues} halls={halls} templates={drafts?.template ?? []}
        appliedActivityTemplates={appliedActivityTemplates} activityMapDrafts={activeDrafts} publishedActivityRevisions={publishedActivityRevisions}
        renderBackgroundLibrary={capabilities?.canReadTemplates ? (hall, disabled, _inActivity, onBusyChange) => <HallMapBackgroundLibrary
          key={`${teamId}:${userId}:${hall.id}`} client={client} scope={templateCloudScope} hallId={hall.id} disabled={disabled}
          allowDelete={capabilities.canManageCatalogue} defaultExpanded onBusyChange={onBusyChange}
          revisionKey={drafts?.template.filter(draft => draft.hallId === hall.id).map(draft => `${draft.id}:${draft.revision}`).join(',') ?? ''}
          onCreate={capabilities.canEditTemplates ? background => createManagedTemplateFromBackground(hall, background) : undefined} /> : undefined}
        loading={catalogLoading || capabilitiesLoading || activityLoading} busy={Boolean(entryDisabled || locked)} error={error || loadWarning}
        canEdit={capabilities?.canEditTemplates ?? false} canEditActivity={capabilities?.canEditActivity ?? false}
        activityOnly={Boolean(activityView || (!capabilities?.canReadTemplates && capabilities?.canReadActivity))} initialTab={activityView ? 'activity' : 'venues'}
        activity={eventId && eventName && capabilities?.canReadActivity ? { id: eventId, name: eventName, dayNumber: activityDayContext?.number ?? 1,
          day: activityDay, days: activityDayContext?.numberedDays, onDayChange: activityDayContext?.onDayChange,
          dayChangeDisabled: activityDayContext?.dayChangeDisabled, venues: orderedActivityVenues, mapBoothHyphenated: mapBoothHyphenated ?? true, orderRevision,
          removalDirectory: activityRemovalDirectory({ venues, halls }, explicitActivityVenues, [
            ...attachedActivityHalls.keys(), ...(drafts?.activity ?? []).flatMap(draft => draft.hallId ? [draft.hallId] : []),
          ]),
          attachedHalls: orderedAttachedHalls, halls: orderedActiveActivityHalls, publishedMaps: activityMaps, allConfigurations: configurations, mapContentHashes } : undefined}
        onRetry={retryCloudRead} onCreateVenue={capabilities?.canManageCatalogue ? createManagedVenue : undefined}
        onAttachVenue={capabilities?.canEditActivity ? attachManagedVenue : undefined} onEditVenue={capabilities?.canManageCatalogue ? editManagedVenue : undefined}
        onDeleteVenue={capabilities?.canManageCatalogue ? deleteManagedVenue : undefined} onCreateHall={capabilities?.canManageCatalogue ? createManagedHall : undefined}
        onAttachHall={capabilities?.canEditActivity ? attachManagedHall : undefined} onEditHall={capabilities?.canManageCatalogue ? editManagedHall : undefined}
        onDeleteHall={capabilities?.canManageCatalogue ? deleteManagedHall : undefined} onCreateTemplate={capabilities?.canEditTemplates ? createManagedTemplate : undefined}
        onEditTemplate={openManagedTemplate} onDeleteTemplate={capabilities?.canEditTemplates && capabilities?.canManageCatalogue ? deleteManagedTemplate : undefined}
        onRemoveActivityVenue={capabilities?.canEditActivity ? (venue, count) => removeManagedActivityLocation('venue', venue, count) : undefined}
        onRemoveActivityHall={capabilities?.canEditActivity ? (hall, count, day) => removeManagedActivityLocation('hall', hall, count, day) : undefined}
        onRemoveActivityTemplate={capabilities?.canEditActivity ? removeManagedActivityTemplate : undefined}
        onOpenActivityDraft={capabilities?.canEditActivity ? openManagedActivityDraft : undefined}
        onApplyTemplate={canApplyActivity ? applyTemplate : undefined} onApplyTemplateWithPreferences={canApplyActivity ? lifecycle.applyTemplateWithPreferences : undefined}
        onUnapplyTemplate={capabilities?.canEditActivity ? unapplyTemplate : undefined} onUnapplyActivityMap={capabilities?.canEditActivity ? lifecycle.unapplyManagedActivityMap : undefined}
        onReorderActivityLocations={capabilities?.canEditActivity ? lifecycle.reorderManagedActivityLocations : undefined}
        onPreviewReplacement={canApplyActivity ? previewActivityMapReplacement : undefined} onLoadReplacementDiff={canApplyActivity ? loadReplacementDiff : undefined}
        lastParsedImport={lastParsedImport} onPinLegacyReplacement={canApplyActivity ? pinTemplateForLegacyReplacement : undefined}
        onViewActivityMap={map => { window.location.hash = eventFieldHash({ teamId, eventId: eventId!, mapId: map.id }); }}
        onEditActivityMap={capabilities?.canEditActivity ? editActivityMap : undefined}
        onSaveActivityMapToLibrary={capabilities?.canEditTemplates && capabilities?.canEditActivity ? handleSaveActivityMapToLibrary : undefined}
        onLoadDraftFile={ensureFullCloudDraft} onImportTemplate={capabilities?.canEditTemplates ? startSmartImport : undefined}
        onImportTemplateFile={capabilities?.canEditTemplates ? importTemplateFile : undefined} onAssignTemplateHall={capabilities?.canEditTemplates ? extras.assignManagedTemplateHall : undefined}
        onCreatePickerVenue={selectors.onCreateVenue} onApplyTemplateMultiDay={canApplyActivity ? extras.applyTemplateMultiDay : undefined}
        onSyncActivityMapDays={canApplyActivity ? extras.syncActivityMapAcrossDays : undefined}
        onPrepareActivityTemplate={canApplyActivity && capabilities?.canEditTemplates ? extras.prepareManagedActivityTemplate : undefined}
        onOpenMarketplace={(initialSearch, hall) => setMarketplaceTab({ active: true, initialSearch, hall })} marketplaceActive={Boolean(marketplaceTab?.active)}
        onMarketplaceActiveChange={(active, hall) => setMarketplaceTab(prev => (active ? (prev?.active ? prev : { active: true, hall }) : null))} renderMarketplacePanel={renderMarketplacePanel}
        onOpenAiStudio={capabilities?.canEditTemplates ? ((hall, initialFile) => setAiStudioSession({ hall: hall ?? null, initialFile })) : undefined}
        canPublishToMarketplace={effectiveCanPublishToMarketplace} onPublishTemplateToMarketplace={effectiveCanPublishToMarketplace ? setPublishTarget : undefined}
        onExportTemplate={capabilities?.canReadTemplates ? v081.exportManagedTemplate : undefined}
        hallBackgroundsByHallId={v081.hallBackgroundsByHallId} loadingHallBackgroundsId={v081.loadingHallBackgroundsId}
        onEnsureHallBackgrounds={v081.ensureHallBackgrounds} onCreateTemplateFromBackground={capabilities?.canEditTemplates ? createManagedTemplateFromBackground : undefined}
        publishedMarketplaceDraftIds={publishedMarketplaceDraftIds} orgByDraftId={v081.orgByDraftId}
        onUpdateTemplateOrg={capabilities?.canEditTemplates ? v081.updateTemplateOrg : undefined}
        onBusyChange={onManagementBusyChange} onDialogOpenChange={onManagementDialogChange} />
      {notice && !workspaceOpen && <p className="environment-message" role="status">{notice}</p>}
    </div>
    {!workspaceOpen && importDialog}
    {aiStudioSession && <Suspense fallback={null}><MapAiStudioModal
      key={`${userId}:${teamId}:${aiStudioSession.hall?.id ?? 'none'}:${aiStudioSession.initialFile?.name ?? ''}`}
      client={client} userId={userId} teamId={teamId} eventId={eventId} eventName={eventName}
      venues={venues} halls={halls} scope={scope} initialFile={aiStudioSession.initialFile}
      defaultLocation={aiStudioSession.hall ? (() => {
        const venue = venues.find(v => v.id === aiStudioSession.hall!.venue_id);
        return venue ? { venueId: venue.id, venueName: venue.name, hallId: aiStudioSession.hall!.id, hallName: aiStudioSession.hall!.name } : null;
      })() : null}
      defaultHyphenated={mapBoothHyphenated ?? true}
      onCreateVenue={selectors.onCreateVenue} onCreateHall={selectors.onCreateHall}
      onConfirmDraft={(imported, targetLoc) => { setAiStudioSession(null); openImportedInEditor(imported, targetLoc); }}
      onClose={() => setAiStudioSession(null)}
    /></Suspense>}
    {publishTarget && <Suspense fallback={null}><PublishMapMarketplaceDialog
      key={`${teamId}:${publishTarget.id}`}
      client={client} userId={userId} teamId={teamId} template={publishTarget}
      existingListing={teamMarketplaceListings.get(publishTarget.id) ?? null}
      availableSeriesTags={[...marketSeriesTags, ...[...teamMarketplaceListings.values()].map(item => item.seriesTag)]}
      onChanged={listing => {
        const targetDraftId = publishTarget.id;
        marketplaceMutationEpoch.current += 1;
        setTeamMarketplaceListings(current => {
          const next = new Map(current);
          if (listing) next.set(targetDraftId, listing);
          else next.delete(targetDraftId);
          return next;
        });
        setMarketplaceTab(tab => tab && { ...tab, catalogVersion: (tab.catalogVersion ?? 0) + 1 });
        notify(listing ? t('mktPublishSuccess', { version: listing.version }) : t('mktUnpublishedNotice'));
      }}
      onClose={() => setPublishTarget(null)}
    /></Suspense>}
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
  const { t } = useMapsMessages();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => { if (dialog?.open) dialog.close(); };
  }, []);
  return <dialog ref={ref} className="map-workspace-dialog" aria-labelledby={titleId} onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <header><h2 id={titleId}>{title}</h2><button type="button" className="text-button" disabled={busy} onClick={onClose}>{t('saveLibClose')}</button></header>
    {children}
  </dialog>;
}
