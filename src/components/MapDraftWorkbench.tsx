import { useCallback, useEffect, useEffectEvent, useId, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Hand, ListTree, MapPlus, MousePointer2, Scan, Settings2 } from 'lucide-react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { MAP_TEMPLATE_FILE_FORMAT, validateMapTemplateFile, type MapTemplateFile } from '../domain/map-template-file.ts';
import { eventFieldHash, loadEventMapBackgroundReference, loadEventMaps, loadEventMapVersionId, MapReplacementSourceMissingError, previewEventMapReplacement, replaceEventMap,
  type EventMapRow, type HallRow, type MapReplacementPreview } from '../lib/event-maps.ts';
import type { Venue, VenueInput } from '../lib/venues.ts';
import { addEventMapTemplate, applyMapTemplateRevision, applySavedActivityMap, attachEventMapHall, cancelMapTemplateApplication, deleteTeamMapAsset, loadActivityMapAssetSummaries, loadEventMapConfigurationSummaries, loadMapAssetCapabilities, loadMapCatalog, saveMapHall, saveMapVenue, type EventMapHallConfiguration, type MapAssetCapabilities, type MapCatalog } from '../lib/map-management.ts';
import { activityRemovalDirectory, attachActivityVenue, detachActivityMapLocation, loadActivityVenues } from '../lib/activity-map-venues.ts';
import { loadAppliedActivityMapTemplateSummaries, removeAppliedActivityMapTemplate, updateAppliedActivityMapTemplates, type AppliedActivityMapTemplate } from '../lib/activity-map-template-selection.ts';
import { activityApplyActionLabel, activityDraftLabel, activityIndependentTemplateLabel, activityUnsyncedEditLabel, canStartEditorActivityApply, confirmApplyLabel, confirmCopyApplyLabel, eventDayLabel, liveMapLabel,
  replacementCheckKey, replacementConfirmState, teamTemplateLabel } from '../lib/activity-map-template-ux.ts';
import { ActivityMapSourceChangedError, ensureActivityMapTemplate, isIndependentActivityTemplate, saveActivityMapToTeamLibrary, type SaveActivityMapToLibrarySource } from '../lib/map-library-decouple.ts';
import { mapRequestBearer } from '../lib/map-request-auth.ts';
import { operationId } from '../lib/id.ts';
import { readMapDrafts, readMapDraftVersions, removeLocalMapDraft } from '../lib/map-drafts.ts';
import { draftCellCount, loadCloudMapDraftFile, loadCloudMapDraftSummaries, loadCloudMapDraftVersions, loadCloudMapDraftImage, migrateLocalMapDrafts,
  saveCloudMapDraft, draftConflictGuard, migrationWasRejected, CloudMapDraftConflict, CloudMapDraftLocationError, type CloudMapDraft, type CloudMapScope, type HallMapBackground } from '../lib/cloud-map-drafts.ts';
import { isActivityBoundDraft, reconcileTemplateLocation, resolveImportedTemplateLocation, syncEditableDraftLocation } from '../lib/map-draft-location.ts';
import { createTemplateDownload, readTemplateImage, readTemplateImport, type TemplateImage } from '../lib/map-template-package.ts';
import { useMapWorkspaceCollaboration } from '../lib/map-workspace-collaboration.ts';
import {
  defaultMapEditorZoomRule, mapEditorDefaultZoom, mapEditorMaxZoom, mapEditorMinZoom,
  type MapEditorSize, type MapEditorZoomRule,
} from '../lib/map-editor-zoom.ts';
import {
  clearWorkspaceCursorIfMatches, evaluateMapEditorExit, pruneUnsavedDraftFromCollections,
  type MapExitConfirmDecision,
} from '../lib/map-editor-exit.ts';
import MapExitConfirmDialog from './MapExitConfirmDialog.tsx';
import TeamLibrarySaveModePanel, { type SaveActivityMapToLibraryRequest } from './TeamLibrarySaveModePanel.tsx';
import MapTemplateEditor, { mapEditorToolShortcuts, type MapEditorChange, type MapEditorTool } from './MapTemplateEditor.tsx';
import MapWorkspaceShell from './MapWorkspaceShell.tsx';
import type { SplitNumbering } from '../domain/types.ts';
import { SplitNumberingSelect } from './SplitTypePicker.tsx';
import MapDrawPreset, { readPreferredDrawPreset, savePreferredDrawPreset, type DrawPreset } from './MapDrawPreset.tsx';
import MapManagement, { type MapManagementActivityHall, type MapManagementProps } from './MapManagement.tsx';
import FieldChatRoomEditor from './FieldChatRoomEditor.tsx';
import HallMapBackgroundLibrary from './HallMapBackgroundLibrary.tsx';
import ImageUpload from './ImageUpload.tsx';
import type { ActivityDayContext } from './ActivityCalendar.tsx';
import TemplateVenuePicker, { readLegacyTemplateDirectory, type TemplateLocation } from './TemplateVenuePicker.tsx';
import './map-draft-workbench.css';

type Target = 'template' | 'activity';
type Draft = CloudMapDraft & { localOnly?: true };
type Drafts = Record<Target, Draft[]>;
type Edit = Omit<Draft, 'scope'> & { dirty: boolean; liveDirty?: boolean };
type EditSnapshot = Pick<MapTemplateFile, 'cells' | 'numbering' | 'groups' | 'labelStyle'>;
type EditHistory = { id: string; past: EditSnapshot[]; future: EditSnapshot[]; latest: EditSnapshot; group?: string };
type SaveReason = 'manual' | 'interval' | 'booth';
type CreateMode = 'blank' | 'image';
type Props = {
  scope: string;
  eventId?: string;
  eventName?: string;
  activityDayContext?: ActivityDayContext;
  activityView?: boolean;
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

const blankBackground = { name: '空白底图', width: 1600, height: 1000, opacity: 1 };
const backgroundImageTypes = 'image/png,image/jpeg,image/webp,image/heic,image/heif,.heic,.heif';
const autosaveKey = 'stallrun.map-editor.autosave';
const autosaveInterval = 60_000;
const boothSyncDelay = 650;
const historyLimit = 80;
const tools = [
  { id: 'select', label: '选取指针', Icon: MousePointer2 }, { id: 'pan', label: '平移画布', Icon: Hand },
  { id: 'draw', label: '绘制摊位', Icon: MapPlus }, { id: 'browse', label: '摊位查看工具', Icon: ListTree },
  { id: 'settings', label: '地图与编号设置', Icon: Settings2 },
] satisfies { id: MapEditorTool; label: string; Icon: typeof Hand }[];

function editorSnapshot({ cells, numbering, groups, labelStyle }: MapTemplateFile): EditSnapshot {
  return { cells, numbering, groups, labelStyle };
}

function editSaved(draft: Draft | undefined): Edit | null {
  if (!draft) return null;
  const { scope: _scope, ...rest } = draft;
  return { ...rest, dirty: false };
}

function newEdit(file: MapTemplateFile, location?: TemplateLocation, image?: TemplateImage): Edit {
  return { id: operationId(), file, revision: 0, location, image, dirty: true };
}

function draftLocation(draft: { location?: TemplateLocation } | null | undefined) {
  return draft?.location ? `${draft.location.venueName} · ${draft.location.hallName}` : undefined;
}

function draftAutosaveKey(draft: { id: string; revision: number }): string {
  return `${draft.id}:${draft.revision}`;
}

function WorkspaceDialog({ title, children, busy, onClose }: { title: string; children: ReactNode; busy: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} className="map-workspace-dialog" aria-labelledby={titleId} onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <header><h2 id={titleId}>{title}</h2><button type="button" className="text-button" disabled={busy} onClick={onClose}>关闭</button></header>
    {children}
  </dialog>;
}

export default function MapDraftWorkbench({ scope, eventId, eventName, activityDayContext, activityView, client, teamId, userId, teamName = '团队', onManagementBusyChange, onManagementDialogChange,
  workspaceOpen, onWorkspaceChange, entryDisabled, onOpenChange, onEditLockChange, onMapApplied, appliedMapId }: Props) {
  const [mode, setMode] = useState<Target>('template');
  const [drafts, setDrafts] = useState<Drafts | null>(null);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [location, setLocation] = useState<TemplateLocation | null>(null);
  const [catalog, setCatalog] = useState<MapCatalog>();
  const [capabilities, setCapabilities] = useState<MapAssetCapabilities>();
  const [capabilitiesLoading, setCapabilitiesLoading] = useState(true);
  const [configurations, setConfigurations] = useState<EventMapHallConfiguration[]>([]);
  const [activityMaps, setActivityMaps] = useState<EventMapRow[]>([]);
  const [explicitActivityVenues, setExplicitActivityVenues] = useState<Pick<Venue, 'id' | 'name'>[]>([]);
  const [appliedActivityTemplates, setAppliedActivityTemplates] = useState<AppliedActivityMapTemplate[]>([]);
  const activityDay = activityDayContext?.date ?? null;
  const activeConfigurations = configurations.filter(row => row.eventDay === activityDay);
  const activeDraftIds = new Set(activeConfigurations.flatMap(row => row.draft ? [row.draft.id] : []));
  const activeDrafts = drafts?.activity.filter(draft => activeDraftIds.has(draft.id));
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [activityLoading, setActivityLoading] = useState(false);
  const templateReadAllowed = capabilities?.canReadTemplates ?? (capabilitiesLoading && catalog !== undefined);
  const venues = catalog?.venues ?? [];
  const halls = catalog?.halls ?? [];
  const managementAttempts = useRef(new Map<string, string>());
  const [locationError, setLocationError] = useState(false);
  const [editingCell, setEditingCell] = useState(false);
  const [busy, setBusy] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [historyRevision, setHistoryRevision] = useState(0);
  const [error, setError] = useState('');
  const [loadWarning, setLoadWarning] = useState('');
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [imageError, setImageError] = useState('');
  const [imageAttempt, setImageAttempt] = useState(0);
  const [notice, setNotice] = useState('');
  const [noticeId, setNoticeId] = useState(0);
  const [autoSave, setAutoSave] = useState(() => {
    try { return window.localStorage.getItem(autosaveKey) !== 'off'; }
    catch { return true; }
  });
  const [dialog, setDialog] = useState<CreateMode | 'apply' | 'versions' | 'location' | 'exit' | 'save-to-library' | null>(null);
  const [exitConfirm, setExitConfirm] = useState<MapExitConfirmDecision | null>(null);
  const [editorSaveToLibrarySource, setEditorSaveToLibrarySource] = useState<SaveActivityMapToLibrarySource | null>(null);
  const [editorResetKey, setEditorResetKey] = useState(0);
  const [applyDay, setApplyDay] = useState<{ date: string | null; number: number }>();
  const [applyCheck, setApplyCheck] = useState<{ key: string; status: 'checking' | 'error' | 'needs-legacy-pin' } | { key: string; status: 'ready'; preview: MapReplacementPreview }>();
  const activeApplyCheck = useRef<string | undefined>(undefined);
  const [returnToActivity, setReturnToActivity] = useState(true);
  const [createLocation, setCreateLocation] = useState<TemplateLocation | null>(null);
  const [createName, setCreateName] = useState('');
  const [createSplitNumbering, setCreateSplitNumbering] = useState<SplitNumbering>('suffix');
  const [versions, setVersions] = useState<Draft[]>();
  const [versionError, setVersionError] = useState('');
  const [tool, setTool] = useState<MapEditorTool>('select');
  const [drawPreset, setDrawPreset] = useState<DrawPreset>(readPreferredDrawPreset);
  const [drawRequest, setDrawRequest] = useState(0);
  const [matrixRequest, setMatrixRequest] = useState(0);
  const [mainMenuOpen, setMainMenuOpen] = useState(false);
  const editorActionGuard = useRef<((action: () => void) => void) | null>(null);
  const registerActionGuard = useCallback((guard: ((action: () => void) => void) | null) => { editorActionGuard.current = guard; }, []);
  useEffect(() => { savePreferredDrawPreset(drawPreset); }, [drawPreset]);
  const zoomRule = edit?.file.zoomRule ?? defaultMapEditorZoomRule;
  const [viewportSize, setViewportSize] = useState<MapEditorSize>();
  const [manualZoom, setManualZoom] = useState<{ draftId: string; value: number }>();
  const [fitKey, setFitKey] = useState(0);
  const defaultZoom = mapEditorDefaultZoom(zoomRule, viewportSize, edit?.file.background);
  const zoom = manualZoom && manualZoom.draftId === edit?.id ? manualZoom.value : defaultZoom;
  const maxZoom = Math.max(mapEditorMaxZoom, defaultZoom, zoom);
  const onViewportResize = useCallback((size: MapEditorSize) => {
    setViewportSize(previous => previous?.width === size.width && previous.height === size.height ? previous : size);
  }, []);
  const fitCanvas = useCallback(() => {
    setManualZoom(undefined);
    setFitKey(key => key + 1);
  }, []);
  useEffect(() => { if (!workspaceOpen) fitCanvas(); }, [fitCanvas, workspaceOpen]);
  const saveInFlight = useRef(false);
  const mutationRequest = useRef<{ owner: object; controller: AbortController } | null>(null);
  const saveToLibraryRequest = useRef<{ owner: object; controller: AbortController } | null>(null);
  const draftFileCache = useRef(new Map<string, CloudMapDraft>());
  const draftFilePending = useRef(new Map<string, Promise<CloudMapDraft>>());
  const [conflicts] = useState(draftConflictGuard);
  const autosaveBlockedFor = useRef<string | null>(null);
  const failedLiveFile = useRef<MapTemplateFile | undefined>(undefined);
  const history = useRef<EditHistory | undefined>(undefined);
  const versionRequest = useRef<AbortController>(undefined);
  const creationFromManager = useRef(false);
  const templateInput = useRef<HTMLInputElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const includeImage = useRef(false);
  const templateScope = `${scope}:template`;
  const activityScope = eventId ? `${scope}:event:${eventId}` : null;
  const currentScope = mode === 'activity' ? activityScope ?? templateScope : templateScope;
  const templateCloudScope = useMemo<CloudMapScope>(() => ({ userId, teamId, localScope: templateScope }), [userId, teamId, templateScope]);
  const activityCloudScope = useMemo<CloudMapScope | null>(() => activityScope && eventId ? { userId, teamId, eventId, localScope: activityScope } : null, [userId, teamId, eventId, activityScope]);
  const cloudScopes = { template: templateCloudScope, activity: activityCloudScope };
  const operationScope = useMemo(() => ({ client, userId, teamId, eventId, scope }), [client, userId, teamId, eventId, scope]);
  const latestOperationScope = useRef(operationScope);
  latestOperationScope.current = operationScope;
  useEffect(() => {
    saveInFlight.current = false;
    setBusy(false);
    setSyncing(false);
    return () => {
      const request = mutationRequest.current;
      if (request?.owner === operationScope) {
        request.controller.abort();
        mutationRequest.current = null;
      }
      const saveReq = saveToLibraryRequest.current;
      if (saveReq?.owner === operationScope) {
        saveReq.controller.abort();
        saveToLibraryRequest.current = null;
      }
    };
  }, [operationScope]);
  const cursorKey = `stallrun.map-editor:${activityScope ?? templateScope}`;
  const imageBlob = edit?.image?.blob;
  const [imagePreview, setImagePreview] = useState<{ blob: Blob; url: string }>();
  const collaboration = useMapWorkspaceCollaboration({ scope: currentScope, draftId: edit?.id, enabled: workspaceOpen,
    lastCloudSave: edit?.savedAt });

  useEffect(() => {
    onOpenChange(workspaceOpen || dialog !== null);
    return () => onOpenChange(false);
  }, [workspaceOpen, dialog, onOpenChange]);

  useEffect(() => {
    draftFileCache.current.clear();
    draftFilePending.current.clear();
  }, [client, userId, teamId, eventId]);

  const draftFileCacheKey = (draft: Pick<CloudMapDraft, 'id' | 'revision' | 'eventId'>) =>
    `${draft.eventId ?? 'template'}:${draft.id}:${draft.revision}`;

  const ensureFullCloudDraft = useCallback(async (draft: Draft, signal?: AbortSignal): Promise<Draft> => {
    if (!draft.fileSummaryOnly || draft.localOnly || draft.revision < 1) return draft;
    const key = draftFileCacheKey(draft);
    const cached = draftFileCache.current.get(key);
    if (cached) return cached;
    const scopeForDraft = draft.eventId
      ? (activityCloudScope ?? { userId, teamId, eventId: draft.eventId, localScope: `${scope}:event:${draft.eventId}` })
      : templateCloudScope;
    const existing = draftFilePending.current.get(key);
    const run = existing ?? loadCloudMapDraftFile(
      client,
      scopeForDraft,
      draft.id,
      draft.revision,
      undefined,
      draft.eventId ? null : (eventId ?? null),
    ).then(loaded => {
      if (draftFileCache.current.size >= 48) {
        const oldest = draftFileCache.current.keys().next().value;
        if (oldest !== undefined) draftFileCache.current.delete(oldest);
      }
      draftFileCache.current.set(key, loaded);
      return loaded;
    }).finally(() => {
      if (draftFilePending.current.get(key) === run) draftFilePending.current.delete(key);
    });
    if (!existing) draftFilePending.current.set(key, run);
    if (!signal) return run;
    signal.throwIfAborted();
    return new Promise<Draft>((resolve, reject) => {
      const onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
      run.then(value => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      }, error => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      });
    });
  }, [activityCloudScope, client, eventId, scope, teamId, templateCloudScope, userId]);

  async function loadTarget(selectedScope: CloudMapScope, signal: AbortSignal): Promise<{ rows: Draft[]; warning: boolean }> {
    const [local, cloud] = await Promise.allSettled([readMapDrafts(selectedScope.localScope), loadCloudMapDraftSummaries(client, selectedScope, signal)]);
    signal.throwIfAborted();
    const legacy: Draft[] = local.status === 'fulfilled' ? local.value.map(row => ({ ...row, localOnly: true })) : [];
    if (cloud.status === 'rejected') return { rows: legacy, warning: true };
    if (!legacy.length) return { rows: cloud.value, warning: false };
    const migrated = await migrateLocalMapDrafts(client, selectedScope, legacy, cloud.value, signal);
    return { rows: [...migrated.drafts, ...legacy.filter(row => migrated.failedIds.includes(row.id))], warning: Boolean(migrated.failedIds.length) };
  }

  useEffect(() => {
    const request = new AbortController();
    setCapabilities(undefined);
    setCapabilitiesLoading(true);
    void loadMapAssetCapabilities(client, activityCloudScope ?? templateCloudScope, request.signal).then(value => {
      if (!request.signal.aborted) setCapabilities(value);
    }).catch(cause => { if (!request.signal.aborted) setError(cause instanceof Error ? cause.message : '地图权限暂时无法读取。'); })
      .finally(() => { if (!request.signal.aborted) setCapabilitiesLoading(false); });
    return () => request.abort();
  }, [client, templateCloudScope, activityCloudScope, loadAttempt]);

  useEffect(() => {
    const request = new AbortController(), signal = request.signal;
    if (!templateReadAllowed) {
      setCatalog(undefined); setCatalogLoading(false);
      setDrafts(current => ({ template: [], activity: current?.activity ?? [] }));
      if (activityCloudScope && capabilities?.canEditActivity) {
        setCatalogLoading(true);
        void loadActivityMapAssetSummaries(client, activityCloudScope, signal).then(({ catalog: directory, templates }) => {
          if (signal.aborted) return;
          setCatalog(directory);
          setDrafts(current => ({ template: templates, activity: current?.activity ?? [] }));
        }).catch(cause => {
          if (!signal.aborted) setError(cause instanceof Error ? cause.message : '活动可用模板暂时无法读取。');
        }).finally(() => { if (!signal.aborted) setCatalogLoading(false); });
      }
      return () => request.abort();
    }
    setCatalogLoading(true); setLoadWarning(''); setLocationError(false);
    void (async () => {
      let directory = await loadMapCatalog(client, templateCloudScope, signal);
      let directoryWarning = false;
      const legacy = await readLegacyTemplateDirectory(scope).catch(() => []);
      // Only this account/team's legacy directory is considered. IDs remain stable;
      // a conflicting name is left for explicit organization instead of silently merged.
      let changed = false;
      for (const row of legacy.filter(row => row.venue_id === null)) {
        signal.throwIfAborted();
        if (directory.venues.some(item => item.id === row.id)) continue;
        if (directory.venues.some(item => item.name.trim().normalize('NFC') === row.name.trim().normalize('NFC'))) { directoryWarning = true; continue; }
        try {
          const venue = await saveMapVenue(client, templateCloudScope, { id: row.id, expectedRevision: 0, name: row.name, address: '', description: '', operationId: row.id }, signal);
          directory = { ...directory, venues: [...directory.venues, venue] }; changed = true;
        } catch { signal.throwIfAborted(); directoryWarning = true; }
      }
      for (const row of legacy.filter(row => row.venue_id !== null)) {
        signal.throwIfAborted();
        if (directory.halls.some(item => item.id === row.id)) continue;
        if (!directory.venues.some(item => item.id === row.venue_id) || directory.halls.some(item => item.venue_id === row.venue_id && item.name.trim().normalize('NFC') === row.name.trim().normalize('NFC'))) { directoryWarning = true; continue; }
        try {
          const hall = await saveMapHall(client, templateCloudScope, { id: row.id, venueId: row.venue_id!, expectedRevision: 0, name: row.name, operationId: row.id }, signal);
          directory = { ...directory, halls: [...directory.halls, hall] }; changed = true;
        } catch { signal.throwIfAborted(); directoryWarning = true; }
      }
      if (changed) directory = await loadMapCatalog(client, templateCloudScope, signal);
      const result = await loadTarget(templateCloudScope, signal);
      await mapRequestBearer(client, userId, signal);
      if (signal.aborted) return;
      setCatalog(directory);
      setDrafts(current => ({ template: result.rows, activity: current?.activity ?? [] }));
      if (workspaceOpen && result.rows[0]) {
        void ensureFullCloudDraft(result.rows[0], signal).then(full => {
          if (!signal.aborted) setEdit(current => current ?? editSaved(full));
        }).catch(() => {});
      }
      if (result.warning || directoryWarning) setLoadWarning('部分旧浏览器资料尚未同步。未归属团队展厅的模板仍可从「待整理」打开，原资料不会删除。');
    })().catch(cause => {
      if (!signal.aborted) { setLocationError(true); setError(cause instanceof Error ? cause.message : '团队地图资料暂时无法读取。'); }
    }).finally(() => { if (!signal.aborted) setCatalogLoading(false); });
    return () => request.abort();
  }, [client, templateCloudScope, activityCloudScope, capabilities?.canEditActivity, scope, templateReadAllowed, loadAttempt]);

  useEffect(() => {
    const request = new AbortController(), signal = request.signal;
    setConfigurations([]); setActivityMaps([]); setExplicitActivityVenues([]);
    setAppliedActivityTemplates([]);
    setDrafts(current => current ? { ...current, activity: [] } : current);
    if (!activityCloudScope || !capabilities?.canReadActivity) { setActivityLoading(false); return () => request.abort(); }
    setActivityLoading(true);
    void Promise.all([loadTarget(activityCloudScope, signal), loadEventMapConfigurationSummaries(client, activityCloudScope, signal),
      loadEventMaps(client, teamId, eventId!, signal),
      loadActivityVenues(client, activityCloudScope, signal).catch(cause => {
        if (!signal.aborted) setError(cause instanceof Error ? cause.message : '活动会场暂时无法读取。');
        return [];
      }),
      loadAppliedActivityMapTemplateSummaries(client, activityCloudScope, signal).catch(cause => {
        if (!signal.aborted) setError(cause instanceof Error ? cause.message : '已套用的地图模板暂时无法读取。');
        return [];
      })])
      .then(async ([result, configured, maps, attachedVenues, appliedTemplates]) => {
        await mapRequestBearer(client, userId, signal);
        if (signal.aborted) return;
        setDrafts(current => ({ template: current?.template ?? [], activity: result.rows }));
        setConfigurations(configured); setActivityMaps(maps); setExplicitActivityVenues(attachedVenues); setAppliedActivityTemplates(appliedTemplates);
        if (result.warning) setLoadWarning('部分旧活动草稿尚未同步；原浏览器资料仍保留。');
      }).catch(cause => { if (!signal.aborted) setError(cause instanceof Error ? cause.message : '活动地图配置暂时无法读取。'); })
      .finally(() => { if (!signal.aborted) setActivityLoading(false); });
    return () => request.abort();
  }, [client, activityCloudScope, activityDayContext?.revision, capabilities?.canReadActivity, loadAttempt, appliedMapId]);

  useEffect(() => {
    setCatalog(undefined);
  }, [templateScope]);

  useEffect(() => {
    setMode('template'); setEdit(null); setLocation(null); setCreateLocation(null);
    setDialog(null); setExitConfirm(null); setEditorSaveToLibrarySource(null); setEditingCell(false); resetHistory();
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
  const canEditZoomRule = Boolean(edit && !busy && !syncing && (mode === 'activity' ? capabilities?.canEditActivity : capabilities?.canEditTemplates));
  const imageUnavailable = Boolean(imageHash && !edit?.image);
  const canApplyActivity = Boolean(capabilities?.canEditActivity && capabilities?.canPublishActivity);
  const saveOnTimer = useEffectEvent((reason: 'interval' | 'booth') => { void persist(reason); });
  useEffect(() => {
    if (!workspaceOpen || mode !== 'template' || !edit?.id || !autoSave || fileValidationError) return;
    const timer = window.setInterval(() => saveOnTimer('interval'), autosaveInterval);
    return () => window.clearInterval(timer);
  }, [workspaceOpen, mode, edit?.id, autoSave, fileValidationError]);
  useEffect(() => {
    if (!workspaceOpen || fileValidationError || !edit?.liveDirty || (mode === 'template' && !autoSave) || busy || syncing || editingCell || dialog ||
      autosaveBlockedFor.current === draftAutosaveKey(edit) || failedLiveFile.current === edit.file) return;
    const timer = window.setTimeout(() => saveOnTimer('booth'), boothSyncDelay);
    return () => window.clearTimeout(timer);
  }, [workspaceOpen, mode, autoSave, edit?.id, edit?.revision, edit?.file, edit?.liveDirty, busy, syncing, editingCell, dialog, fileValidationError]);
  useEffect(() => {
    if (!dirty && !editingCell) return;
    function beforeUnload(event: BeforeUnloadEvent) { event.preventDefault(); event.returnValue = ''; }
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [dirty, editingCell]);
  useEffect(() => {
    onEditLockChange?.(locked);
    return () => onEditLockChange?.(false);
  }, [locked, onEditLockChange]);
  useEffect(() => {
    if (!edit?.revision || !workspaceOpen) return;
    try { window.sessionStorage.setItem(cursorKey, `${mode}:${edit.id}`); } catch { /* The cursor is optional. */ }
  }, [cursorKey, edit?.id, edit?.revision, mode, workspaceOpen]);

  function chooseTool(next: MapEditorTool, insert = false) {
    const action = () => {
      if (next === 'settings') {
        const open = !mainMenuOpen;
        setMainMenuOpen(open);
        setTool(open ? 'settings' : 'select');
      } else {
        const alreadyDrawing = tool === 'draw';
        setTool(next === 'browse' && tool === 'browse' ? 'select' : next);
        setMainMenuOpen(false);
        if (insert && alreadyDrawing) setDrawRequest(request => request + 1);
      }
    };
    if (editorActionGuard.current) editorActionGuard.current(action); else action();
  }

  function editorToolChange(next: MapEditorTool) {
    setTool(next);
    setMainMenuOpen(next === 'settings');
  }

  function openTemplatePreferences() {
    const action = () => { setTool('settings'); setMainMenuOpen(false); };
    if (editorActionGuard.current) editorActionGuard.current(action); else action();
  }

  function openMatrix() {
    const action = () => { setTool('matrix'); setMainMenuOpen(false); setMatrixRequest(request => request + 1); };
    if (editorActionGuard.current) editorActionGuard.current(action); else action();
  }

  function changeZoom(value: number) {
    if (edit && value !== zoom) setManualZoom({ draftId: edit.id, value });
  }

  function stepZoom(delta: number) {
    changeZoom(Math.max(mapEditorMinZoom, Math.min(maxZoom, Math.round((zoom + delta) * 100) / 100)));
  }

  function changeZoomRule(rule: MapEditorZoomRule) {
    if (!canEditZoomRule || !edit || (rule.mode === zoomRule.mode && rule.percent === zoomRule.percent)) return;
    setEdit(current => current?.id === edit.id ? { ...current, file: { ...current.file, zoomRule: rule }, dirty: true } : current);
    fitCanvas();
  }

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

  function toggleAutoSave() {
    const enabled = !autoSave;
    setAutoSave(enabled);
    try { window.localStorage.setItem(autosaveKey, enabled ? 'on' : 'off'); } catch { /* This session still honors the toggle. */ }
    notify(enabled ? '已开启自动保存，摊位改动会自动同步。' : '已关闭云端自动保存。');
  }

  function resetHistory() {
    history.current = undefined;
    setHistoryRevision(revision => revision + 1);
  }

  function changeEditorFile(file: MapTemplateFile, change?: MapEditorChange) {
    if (!edit || busy) return;
    const journal: EditHistory = history.current?.id === edit.id ? history.current : {
      id: edit.id, past: [], future: [], latest: editorSnapshot(edit.file),
    };
    const before = journal.latest;
    if (file.cells !== before.cells || file.numbering !== before.numbering || file.groups !== before.groups || file.labelStyle !== before.labelStyle) {
      if (!change?.historyGroup || journal.group !== change.historyGroup) {
        if (journal.past.length >= historyLimit) journal.past.shift();
        journal.past.push(before);
      }
      journal.future.length = 0;
      journal.latest = editorSnapshot(file);
      journal.group = change?.historyGroup;
      history.current = journal;
    }
    setEdit(current => current?.id === edit.id ? { ...current, file, dirty: true, liveDirty: current.liveDirty || change?.kind === 'booth' } : current);
  }

  const onHistoryKey = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || (!event.ctrlKey && !event.metaKey) || event.altKey || !edit || busy || dialog ||
      document.querySelector('dialog[open], [data-map-workspace-shortcuts-paused]')) return;
    const key = event.key.toLowerCase();
    if (key !== 'z' && key !== 'y') return;
    const target = event.target instanceof Element ? event.target : null;
    const liveForm = target?.closest('[data-live-booth-editor="valid"]');
    if (!liveForm && (editingCell || target?.closest('input, select, textarea, [contenteditable]'))) return;
    const journal = history.current;
    if (!journal || journal.id !== edit.id) return;
    const redo = key === 'y' || event.shiftKey;
    const from = redo ? journal.future : journal.past;
    const to = redo ? journal.past : journal.future;
    const snapshot = from.pop();
    if (!snapshot) return;
    event.preventDefault();
    to.push(journal.latest);
    journal.latest = snapshot;
    journal.group = undefined;
    setEdit(current => current?.id === edit.id ? { ...current, file: { ...current.file, ...snapshot }, dirty: true, liveDirty: true } : current);
    setHistoryRevision(revision => revision + 1);
  });

  useEffect(() => {
    if (!workspaceOpen) return;
    const keydown = (event: globalThis.KeyboardEvent) => onHistoryKey(event);
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [workspaceOpen]);

  function switchMode(next: Target) {
    if (!drafts || locked || next === mode) return;
    setMode(next);
    const previousLocation = location;
    const candidates = next === 'activity' ? activeDrafts ?? [] : drafts.template;
    const draft = candidates.find(row => row.location?.hallId === previousLocation?.hallId) ?? candidates[0];
    if (!draft) {
      openDraft(undefined);
      setLocation(previousLocation);
      return;
    }
    if (draft.fileSummaryOnly && !draft.localOnly) {
      void managementMutation(async signal => {
        const full = await ensureFullCloudDraft(draft, signal);
        openDraft(full);
      }).catch(() => {});
      return;
    }
    openDraft(draft);
  }

  function chooseLocation(next: TemplateLocation | null) {
    if (locked || next?.hallId === location?.hallId) return;
    const matching = next && (mode === 'activity' ? activeDrafts : drafts?.template)?.find(draft => draft.location?.hallId === next.hallId);
    if (matching && matching.fileSummaryOnly && !matching.localOnly) {
      void managementMutation(async signal => {
        const full = await ensureFullCloudDraft(matching, signal);
        openDraft(full);
        setLocation(next);
      }).catch(() => {});
      return;
    }
    openDraft(matching || undefined);
    setLocation(next);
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

  function newMap(target: Target, nextLocation: TemplateLocation | null, {
    title, image, libraryBackground, splitNumbering,
  }: { title?: string; image?: TemplateImage; libraryBackground?: HallMapBackground; splitNumbering?: SplitNumbering } = {}) {
    const resolvedLocation = resolveImportedTemplateLocation(nextLocation, activeDirectory).location;
    const name = title?.trim() || (resolvedLocation ? `${resolvedLocation.hallName}摊位模板` : '未命名地图模板');
    const imageMetadata = libraryBackground?.background ?? image;
    const background = imageMetadata ? { name: imageMetadata.name, width: imageMetadata.width, height: imageMetadata.height, opacity: 1 } : blankBackground;
    const draft = newEdit({ format: MAP_TEMPLATE_FILE_FORMAT, name, numbering: { format: 'hyphenated', numberWidth: 2,
      ...(splitNumbering === 'increment' ? { splitNumbering } : {}) }, cells: [], background }, resolvedLocation ?? undefined, image);
    setMode(target);
    setLocation(resolvedLocation);
    setEdit(libraryBackground ? { ...draft, imageHash: libraryBackground.imageHash, imagePath: libraryBackground.imagePath } : draft);
    setDialog(null);
    creationFromManager.current = false;
    setError('');
    notify(libraryBackground ? '已选用底图库图片。' : image ? '已载入底图，可以开始配置摊位。' : '已添加空白底图，可以开始配置摊位。');
    setTool('select');
    setMainMenuOpen(false);
    fitCanvas();
    if (!workspaceOpen) onWorkspaceChange(true);
  }

  function newTemplateDialog(kind: CreateMode) {
    if (locked || !drafts) return;
    setCreateLocation(resolveImportedTemplateLocation(location, activeDirectory).location);
    setCreateName('');
    setCreateSplitNumbering('suffix');
    setError('');
    setDialog(kind);
  }

  function blankShortcut(event: KeyboardEvent) {
    if (event.defaultPrevented || event.repeat || event.nativeEvent.isComposing || !event.shiftKey || event.ctrlKey || event.metaKey || event.altKey || event.code !== 'KeyN' ||
      (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]')) || !drafts || locked || dialog ||
      document.querySelector('dialog[open], [data-map-workspace-shortcuts-paused]')) return;
    if (workspaceOpen) newTemplateDialog('blank');
    else if (!entryDisabled) newMap(mode, location);
    else return;
    event.preventDefault();
  }

  async function importFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file || locked || (!workspaceOpen && entryDisabled)) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const imported = await readTemplateImport(file, includeImage.current);
      const synced = resolveImportedTemplateLocation(location, activeDirectory);
      const created = newEdit(imported.template, synced.location ?? undefined, imported.image);
      autosaveBlockedFor.current = synced.status === 'cleared' ? draftAutosaveKey(created) : null;
      setLocation(synced.location);
      setEdit(created);
      if (synced.status === 'cleared') {
        notify(imported.image
          ? '已导入模板和底图，原会场或展厅已失效，请重新选择会场与展厅后保存。'
          : '已导入模板，原会场或展厅已失效，请重新选择会场与展厅后保存。');
      } else {
        notify(imported.image ? '已导入模板和底图，可核对图上的摊位。' : '已导入模板，可继续编辑或选择底图。');
      }
      setTool('select');
      fitCanvas();
      if (!workspaceOpen) onWorkspaceChange(true);
    } catch (cause) { setError(cause instanceof Error ? cause.message : '模板暂时无法导入。'); }
    finally { setBusy(false); }
  }

  async function attachImage(file: File, action: 'new-template' | 'replace') {
    if (busy || syncing || editingCell || (action === 'new-template' ? locked : !edit)) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const image = await readTemplateImage(file);
      if (action === 'new-template') {
        newMap('template', createLocation, { title: createName, image, splitNumbering: createSplitNumbering });
        return;
      }
      if (!edit) return;
      const background = { name: image.name, width: image.width, height: image.height, opacity: edit.file.background?.opacity ?? 1 };
      setEdit({ ...edit, file: { ...edit.file, background }, image, imageHash: undefined, imagePath: undefined, dirty: true });
      notify(edit.file.cells.length ? '已更换底图并保留格子，请核对它们在新底图上的位置。' : '已载入底图，可以开始配置摊位。');
      fitCanvas();
    } catch (cause) {
      if (action === 'new-template') throw cause;
      setError(cause instanceof Error ? cause.message : '底图暂时无法读取。');
    }
    finally { setBusy(false); }
  }

  async function exportFile(withImage: boolean) {
    if (!edit || busy || syncing || (withImage && !edit.image)) return;
    setBusy(true);
    setError('');
    try {
      const blob = await createTemplateDownload(edit.file, withImage ? edit.image : undefined);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      const name = edit.file.name.trim().replace(/[\\/:*?"<>|]/g, '-').slice(0, 100);
      link.href = url;
      link.download = `${name}${withImage ? '.stallrun-map-with-image.json' : '.stallrun-map.json'}`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) { setError(cause instanceof Error ? cause.message : '模板暂时无法导出。'); }
    finally { setBusy(false); }
  }

  /** Saves the current edit. Resolves with the saved draft, or `undefined` when nothing was saved (skipped, conflict or failure). */
  async function persist(reason: SaveReason = 'manual'): Promise<Draft | undefined> {
    if ((mode === 'activity' ? !capabilities?.canEditActivity : !capabilities?.canEditTemplates) || !edit || edit.fileSummaryOnly || fileValidationError || busy || editingCell || dialog === 'exit' || !drafts || saveInFlight.current) return;
    if (!edit.dirty && !edit.localOnly) return;
    if (reason !== 'manual' && (dialog || autosaveBlockedFor.current === draftAutosaveKey(edit) || !edit.dirty)) return;
    const live = reason === 'booth' || (reason === 'interval' && Boolean(edit.liveDirty));
    const target = mode;
    const targetScope = cloudScopes[target];
    if (!targetScope) return;
    if (reason !== 'manual' && (conflicts.has(targetScope, edit.id, edit.revision)
      || (edit.localOnly && migrationWasRejected(targetScope, edit.id)))) return;
    let locationToSave = edit.location;
    if (activeDirectory && locationToSave) {
      const savedLocation = drafts[target].find(draft => draft.id === edit.id)?.location;
      const syncedForSave = syncEditableDraftLocation(edit, activeDirectory, savedLocation);
      if (syncedForSave.status === 'cleared') {
        autosaveBlockedFor.current = draftAutosaveKey(edit);
        if (live) failedLiveFile.current = edit.file;
        setLocation(null);
        setCreateLocation(null);
        setEdit(current => current?.id === edit.id
          ? { ...current, location: undefined, hallId: undefined, venueId: undefined }
          : current);
        setError('所选会场或展厅已失效或不属于当前团队，请重新选择会场与展厅后保存。');
        return;
      }
      if (syncedForSave.status === 'renamed' && syncedForSave.edit.location) {
        locationToSave = syncedForSave.edit.location;
        setLocation(locationToSave);
        setEdit(current => current?.id === edit.id && current.location === edit.location
          ? { ...current, location: locationToSave }
          : current);
      }
    }
    const id = edit.id;
    saveInFlight.current = true;
    const request = { owner: operationScope, controller: new AbortController() };
    mutationRequest.current = request;
    const currentRequest = () => !request.controller.signal.aborted && latestOperationScope.current === request.owner && mutationRequest.current === request;
    if (live) setSyncing(true); else setBusy(true);
    setError('');
    try {
      const saved = await saveCloudMapDraft(client, targetScope, {
        id, revision: edit.localOnly ? 0 : edit.revision, file: edit.file, location: locationToSave,
        image: edit.imagePath ? undefined : edit.image,
        imageHash: edit.imageHash, imagePath: edit.imagePath,
      }, request.controller.signal);
      if (!currentRequest()) return;
      failedLiveFile.current = undefined;
      if (target === 'activity' && activityCloudScope) {
        const latestConfigurations = await loadEventMapConfigurationSummaries(client, activityCloudScope, request.controller.signal);
        if (!currentRequest()) return;
        setConfigurations(latestConfigurations);
        setAppliedActivityTemplates(current => current.map(use => use.template.id === saved.id ? { ...use, template: saved } : use));
      }
      setDrafts(current => currentRequest() && current ? { ...current, [target]: [saved, ...current[target].filter(draft => draft.id !== saved.id)] } : current);
      setEdit(current => {
        if (!currentRequest() || current?.id !== edit.id || current.revision !== edit.revision) return current;
        const locationChanged = current.location !== edit.location && current.location !== locationToSave;
        const changed = current.file !== edit.file || locationChanged || current.imageHash !== edit.imageHash;
        return { ...current, revision: saved.revision, savedAt: saved.savedAt, localOnly: undefined,
          location: locationChanged ? current.location : saved.location,
          imagePath: current.imageHash === edit.imageHash ? saved.imagePath : current.imagePath,
          teamId: saved.teamId, eventId: saved.eventId, createdBy: saved.createdBy, createdAt: saved.createdAt, savedBy: saved.savedBy, source: saved.source,
          hallId: saved.hallId, venueId: saved.venueId, image: current.image ?? saved.image,
          imageHash: current.imageHash === edit.imageHash ? saved.imageHash : current.imageHash,
          dirty: changed, liveDirty: changed && current.liveDirty };
      });
      if (reason === 'manual') notify(target === 'activity' ? `版本 ${saved.revision} 已保存到本活动。` : `版本 ${saved.revision} 已保存到团队模板库。`);
      return saved;
    } catch (cause) {
      if (!currentRequest()) return;
      if (cause instanceof CloudMapDraftConflict) {
        conflicts.block(targetScope, edit.id, edit.revision);
        failedLiveFile.current = edit.file;
      }
      if (cause instanceof CloudMapDraftConflict || cause instanceof CloudMapDraftLocationError) {
        autosaveBlockedFor.current = draftAutosaveKey(edit);
      }
      if (cause instanceof CloudMapDraftLocationError) {
        if (!isActivityBoundDraft(edit)) {
          setLocation(null);
          setCreateLocation(null);
          setEdit(current => current?.id === edit.id
            ? { ...current, location: undefined, hallId: undefined, venueId: undefined }
            : current);
        }
        if (templateReadAllowed) {
          void loadMapCatalog(client, templateCloudScope).then(directory => {
            if (latestOperationScope.current === request.owner) setCatalog(directory);
          }).catch(() => { /* Best-effort directory refresh after server-side hall mismatch. */ });
        } else if (activityCloudScope && capabilities?.canEditActivity) {
          void loadActivityMapAssetSummaries(client, activityCloudScope).then(({ catalog: directory, templates }) => {
            if (latestOperationScope.current === request.owner) {
              setCatalog(directory);
              setDrafts(current => current ? { ...current, template: templates } : current);
            }
          }).catch(() => { /* Best-effort directory refresh after server-side hall mismatch. */ });
        }
      }
      if (live) failedLiveFile.current = edit.file;
      setError(cause instanceof Error ? cause.message : '草稿暂时无法保存到云端，编辑内容仍在当前页面。');
    } finally {
      if (currentRequest()) {
        saveInFlight.current = false;
        if (live) setSyncing(false); else setBusy(false);
      }
    }
  }

  function stableManagementOperation(key: string) {
    let id = managementAttempts.current.get(key);
    if (!id) { id = operationId(); if (managementAttempts.current.size >= 80) managementAttempts.current.clear(); managementAttempts.current.set(key, id); }
    return id;
  }
  async function managementMutation<T>(action: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (busy || syncing || editingCell || entryDisabled) throw new Error('请先完成当前操作。');
    const request = { owner: operationScope, controller: new AbortController() };
    mutationRequest.current = request; setBusy(true); setError('');
    const active = () => !request.controller.signal.aborted && latestOperationScope.current === request.owner && mutationRequest.current === request;
    try { const result = await action(request.controller.signal); if (!active()) throw new DOMException('地图工作区已变化。', 'AbortError'); return result; }
    catch (cause) { if (active()) setError(cause instanceof Error ? cause.message : '操作结果尚未确认，请重试。'); throw cause; }
    finally { if (active()) setBusy(false); }
  }
  async function createManagedVenue(input: VenueInput) {
    if (!capabilities?.canManageCatalogue) throw new Error('当前账号不能管理团队目录。');
    return managementMutation(async signal => {
      const result = await saveMapVenue(client, templateCloudScope, { ...input, expectedRevision: 0,
        operationId: stableManagementOperation(`venue:new:${input.id}`) }, signal);
      setCatalog(current => current ? { ...current, venues: [result, ...current.venues.filter(row => row.id !== result.id)] } : current);
      return result;
    });
  }
  async function editManagedVenue(venue: Venue, input: VenueInput) {
    const previous = catalog?.venues.find(row => row.id === venue.id);
    if (!previous || !capabilities?.canManageCatalogue) throw new Error('请先重新读取团队会场。');
    return managementMutation(async signal => {
      const result = await saveMapVenue(client, templateCloudScope, { ...input, id: venue.id, expectedRevision: previous.revision,
        operationId: stableManagementOperation(`venue:edit:${venue.id}:${previous.revision}:${JSON.stringify(input)}`) }, signal);
      setCatalog(current => current ? { ...current, venues: current.venues.map(row => row.id === result.id ? result : row) } : current);
      return result;
    });
  }
  async function createManagedHall(venue: Pick<Venue, 'id' | 'name'>, name: string) {
    if (!capabilities?.canManageCatalogue) throw new Error('当前账号不能管理团队目录。');
    const known = halls.find(row => row.venue_id === venue.id && row.name.trim().normalize('NFC') === name.trim().normalize('NFC'));
    if (known) return known;
    const createKey = `hall:id:${venue.id}:${name.trim().normalize('NFC')}`;
    const id = stableManagementOperation(createKey);
    return managementMutation(async signal => {
      const result = await saveMapHall(client, templateCloudScope, { id, venueId: venue.id, name, expectedRevision: 0,
        operationId: stableManagementOperation(`hall:new:${id}`) }, signal);
      managementAttempts.current.delete(createKey);
      setCatalog(current => current ? { ...current, halls: [...current.halls.filter(row => row.id !== result.id), result] } : current);
      return result;
    });
  }
  async function editManagedHall(hall: HallRow, name: string) {
    const previous = halls.find(row => row.id === hall.id);
    if (!previous || !capabilities?.canManageCatalogue) throw new Error('请先重新读取团队展厅。');
    return managementMutation(async signal => {
      const result = await saveMapHall(client, templateCloudScope, { id: hall.id, venueId: hall.venue_id, name, expectedRevision: previous.revision,
        operationId: stableManagementOperation(`hall:edit:${hall.id}:${previous.revision}:${name}`) }, signal);
      setCatalog(current => current ? { ...current, halls: current.halls.map(row => row.id === result.id ? result : row) } : current);
      return result;
    });
  }
  function managedLocation(hall: HallRow): TemplateLocation {
    const venue = venues.find(row => row.id === hall.venue_id);
    if (!venue) throw new Error('展厅会场已变化，请重新读取。');
    return { venueId: venue.id, venueName: venue.name, hallId: hall.id, hallName: hall.name };
  }
  async function openManagedTemplate(template: CloudMapDraft) {
    if (locked || entryDisabled || !capabilities?.canEditTemplates) return;
    const full = template.fileSummaryOnly
      ? await managementMutation(signal => ensureFullCloudDraft(template, signal))
      : template;
    setMode('template'); openDraft(full); onWorkspaceChange(true);
  }
  function createManagedTemplate(hall: HallRow | undefined, kind: CreateMode) {
    if (locked || entryDisabled || !capabilities?.canEditTemplates || !drafts) return;
    const next = hall ? managedLocation(hall) : null;
    setMode('template'); setLocation(next);
    if (kind === 'blank') newMap('template', next);
    else {
      creationFromManager.current = true;
      setCreateLocation(next); setCreateName(''); setCreateSplitNumbering('suffix');
      setError(''); setDialog('image'); onWorkspaceChange(true);
    }
  }
  function createManagedTemplateFromBackground(hall: HallRow, background: HallMapBackground) {
    if (locked || entryDisabled || !capabilities?.canEditTemplates || !drafts) return;
    try { newMap('template', managedLocation(hall), { libraryBackground: background }); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '无法在此展厅新建地图模板。'); }
  }
  function updateConfiguration(result: EventMapHallConfiguration) {
    const sameHall = (row: EventMapHallConfiguration) => row.hall.id === result.hall.id && row.eventDay === result.eventDay;
    setConfigurations(current => current.some(row => sameHall(row) && row.configurationRevision > result.configurationRevision)
      ? current : [...current.filter(row => !sameHall(row)), result]);
    if (result.draft) setDrafts(current => current ? { ...current, activity: [result.draft!, ...current.activity.filter(row => row.id !== result.draft!.id)] } : current);
  }
  async function attachManagedVenue(venue: Pick<Venue, 'id' | 'name'>) {
    if (!activityCloudScope || !capabilities?.canEditActivity || dirty) throw new Error('当前无法为活动添加会场。');
    await managementMutation(async signal => {
      const key = `attach:venue:${eventId}:${venue.id}`;
      const id = await attachActivityVenue(client, activityCloudScope, venue.id,
        stableManagementOperation(key), signal);
      managementAttempts.current.delete(key);
      setExplicitActivityVenues(current => current.some(row => row.id === id) ? current : [...current, venue]);
      notify(`已将「${venue.name}」加入活动。`);
    });
  }
  async function attachManagedHall(hall: HallRow) {
    if (!activityCloudScope || !capabilities?.canEditActivity || dirty) throw new Error('当前无法为活动添加展厅。');
    await managementMutation(async signal => {
      const key = `attach:hall:${eventId}:${activityDay ?? ''}:${hall.id}`;
      const result = await attachEventMapHall(client, activityCloudScope, { hallId: hall.id, eventDay: activityDay,
        operationId: stableManagementOperation(key) }, signal);
      managementAttempts.current.delete(key);
      updateConfiguration(result);
      notify(`已将「${hall.name}」加入活动。`);
    });
  }
  async function removeManagedActivityLocation(kind: 'venue' | 'hall', location: Pick<Venue, 'id' | 'name'>, confirmedTaskCount?: number) {
    if (!activityCloudScope || !capabilities?.canEditActivity || dirty) throw new Error('当前无法从活动移除场地。');
    const parentVenue = kind === 'hall' ? configurations.find(row => row.hall.id === location.id)?.venue : undefined;
    return managementMutation(async signal => {
      const key = `detach:${eventId}:${kind}:${location.id}:${confirmedTaskCount ?? 'probe'}`;
      const result = await detachActivityMapLocation(client, activityCloudScope, {
        kind, id: location.id, operationId: stableManagementOperation(key), confirmedTaskCount,
      }, signal);
      managementAttempts.current.delete(key);
      if (!result.removed) return result;
      setConfigurations(current => current.filter(row => (kind === 'venue' ? row.venue.id : row.hall.id) !== location.id));
      if (kind === 'venue') setExplicitActivityVenues(current => current.filter(venue => venue.id !== location.id));
      else if (parentVenue) setExplicitActivityVenues(current => current.some(venue => venue.id === parentVenue.id) ? current : [...current, parentVenue]);
      setLoadAttempt(value => value + 1);
      notify(`已从本活动移除「${location.name}」。`);
      return result;
    });
  }
  async function removeManagedActivityTemplate(template: CloudMapDraft) {
    if (!activityCloudScope || !capabilities?.canEditActivity || dirty) throw new Error('当前无法从活动移除地图模板。');
    const expectedDrafts = configurations.flatMap(row => row.draft && !row.publishedMapId && row.source?.templateId === template.id
      ? [{ hallId: row.hall.id, eventDay: row.eventDay, draftId: row.draft.id, configurationRevision: row.configurationRevision }] : [])
      .sort((left, right) => left.draftId.localeCompare(right.draftId));
    const removedDraftIds = new Set(expectedDrafts.map(row => row.draftId));
    await managementMutation(async signal => {
      const key = `detach:template:${eventId}:${template.id}:${expectedDrafts.map(row => `${row.draftId}:${row.configurationRevision}`).join(',')}`;
      const result = await removeAppliedActivityMapTemplate(client, activityCloudScope,
        { templateId: template.id, expectedDrafts, operationId: stableManagementOperation(key) }, signal);
      managementAttempts.current.delete(key);
      result.configurations.forEach(updateConfiguration);
      setAppliedActivityTemplates(current => current.filter(row => row.template.id !== result.templateId));
      setDrafts(current => current && { ...current, activity: current.activity.filter(row => !removedDraftIds.has(row.id)) });
      setEdit(current => current && removedDraftIds.has(current.id) ? null : current);
      notify(`已从本活动移除地图模板「${template.file.name}」。`);
    });
  }
  async function deleteManagedVenue(venue: Pick<Venue, 'id' | 'name'>) {
    const previous = catalog?.venues.find(row => row.id === venue.id);
    if (!previous || !capabilities?.canManageCatalogue || dirty) throw new Error('请确认团队会场权限并重新读取目录。');
    return managementMutation(async signal => {
      await deleteTeamMapAsset(client, templateCloudScope, { kind: 'venue', id: venue.id, expectedRevision: previous.revision,
        operationId: stableManagementOperation(`delete:venue:${venue.id}:${previous.revision}`) }, signal);
      setCatalog(current => current && { ...current, venues: current.venues.filter(row => row.id !== venue.id) });
      setExplicitActivityVenues(current => current.filter(row => row.id !== venue.id));
      notify(`已删除会场「${venue.name}」。`);
    });
  }
  async function deleteManagedHall(hall: HallRow) {
    const previous = catalog?.halls.find(row => row.id === hall.id);
    if (!previous || !capabilities?.canManageCatalogue || dirty) throw new Error('请确认团队展厅权限并重新读取目录。');
    return managementMutation(async signal => {
      await deleteTeamMapAsset(client, templateCloudScope, { kind: 'hall', id: hall.id, expectedRevision: previous.revision,
        operationId: stableManagementOperation(`delete:hall:${hall.id}:${previous.revision}`) }, signal);
      setCatalog(current => current && { ...current, halls: current.halls.filter(row => row.id !== hall.id) });
      setLoadAttempt(value => value + 1);
      notify(`已删除展厅「${hall.name}」。`);
    });
  }
  async function deleteManagedTemplate(template: CloudMapDraft) {
    const current = drafts?.template.find(row => row.id === template.id && row.revision === template.revision);
    if (!current || !capabilities?.canEditTemplates || (!current.localOnly && !capabilities?.canManageCatalogue) || dirty) {
      throw new Error('请确认团队模板权限并重新读取目录。');
    }
    return managementMutation(async signal => {
      if (current.localOnly) await removeLocalMapDraft(templateScope, template.id, template.revision);
      else {
        await deleteTeamMapAsset(client, templateCloudScope, { kind: 'template', id: template.id, expectedRevision: template.revision,
          operationId: stableManagementOperation(`delete:template:${template.id}:${template.revision}`) }, signal);
        await removeLocalMapDraft(templateScope, template.id).catch(() => { /* The archived server template remains unavailable. */ });
      }
      signal.throwIfAborted();
      setDrafts(value => value && { ...value, template: value.template.filter(row => row.id !== template.id) });
      setEdit(value => value?.id === template.id ? null : value);
      notify(`已删除地图模板「${template.file.name}」。`);
    });
  }
  async function unapplyTemplate(hall: HallRow) {
    const configuration = activeConfigurations.find(row => row.hall.id === hall.id);
    const draft = configuration?.draft;
    if (dirty || !activityCloudScope || !capabilities?.canEditActivity || !draft || !configuration.source || configuration.publishedMapId) {
      throw new Error('请先核对当前日期和待移除的活动地图草稿。');
    }
    return managementMutation(async signal => {
      const result = await cancelMapTemplateApplication(client, activityCloudScope, { hallId: hall.id, eventDay: activityDay,
        draftId: draft.id, expectedConfigurationRevision: configuration.configurationRevision,
        operationId: stableManagementOperation(`cancel:${eventId}:${activityDay ?? ''}:${hall.id}:${draft.id}:${configuration.configurationRevision}`) }, signal);
      updateConfiguration(result);
      setAppliedActivityTemplates(current => updateAppliedActivityMapTemplates(current, hall.id, result.eventDay));
      setDrafts(value => value && { ...value, activity: value.activity.filter(row => row.id !== draft.id) });
      setEdit(value => value?.id === draft.id ? null : value);
      notify(`已移除第${activityDayContext?.number ?? 1}天「${hall.name}」的活动地图草稿。`);
    });
  }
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
  function previewActivityMapReplacement(template: CloudMapDraft, map: EventMapRow) {
    const target = mapReplacementTarget(template, map);
    return managementMutation(signal => previewEventMapReplacement(client, target, signal));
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
  async function openManagedActivityDraft(draft: CloudMapDraft) {
    if (locked || entryDisabled || !capabilities?.canEditActivity || !configurations.some(row => row.draft?.id === draft.id)) return;
    const full = draft.fileSummaryOnly
      ? await managementMutation(signal => ensureFullCloudDraft(draft, signal))
      : draft;
    setMode('activity'); openDraft(full); onWorkspaceChange(true);
  }
  async function editActivityMap(target: { hall: HallRow; eventDay: string | null; draft?: CloudMapDraft; published?: EventMapRow }) {
    if (locked || entryDisabled || !activityCloudScope || !capabilities?.canEditActivity) return;
    if (target.draft && isIndependentActivityTemplate(target.draft, eventId)) {
      const full = target.draft.fileSummaryOnly
        ? await managementMutation(signal => ensureFullCloudDraft(target.draft!, signal))
        : target.draft;
      setMode('activity');
      openDraft(full);
      onWorkspaceChange(true);
      return;
    }
    if (target.published) {
      const ensured = await managementMutation(async signal => {
        let legacyBackground: { bucket: string; path: string } | undefined;
        if (!target.draft) {
          const bgRef = await loadEventMapBackgroundReference(client, { teamId, eventId: eventId!, mapId: target.published!.id }, signal);
          if (bgRef?.path && bgRef.bucket !== 'stallrun-map-drafts') {
            legacyBackground = { bucket: bgRef.bucket, path: bgRef.path };
          }
        }
        const key = `ensure-activity-map:${eventId}:${target.eventDay ?? ''}:${target.hall.id}:${target.published!.id}`;
        const row = await ensureActivityMapTemplate(client, activityCloudScope, {
          hallId: target.hall.id, eventDay: target.eventDay, operationId: stableManagementOperation(key), legacyBackground,
        }, signal);
        managementAttempts.current.delete(key);
        return row;
      });
      if (!ensured.draft) throw new Error('活动独立地图副本暂不可用，请重新读取。');
      updateConfiguration(ensured);
      setAppliedActivityTemplates(current => updateAppliedActivityMapTemplates(current, target.hall.id, ensured.eventDay,
        { eventDay: ensured.eventDay, template: ensured.draft!, published: Boolean(ensured.publishedMapId) }));
      setMode('activity');
      openDraft(ensured.draft);
      onWorkspaceChange(true);
      return;
    }
    if (target.draft) {
      const full = target.draft.fileSummaryOnly
        ? await managementMutation(signal => ensureFullCloudDraft(target.draft!, signal))
        : target.draft;
      setMode('activity');
      openDraft(full);
      onWorkspaceChange(true);
    }
  }
  async function handleSaveActivityMapToLibrary(
    request: SaveActivityMapToLibraryRequest,
    onProgress: (stage: 'bridging_image' | 'saving') => void,
  ): Promise<CloudMapDraft> {
    if (!activityCloudScope || !eventId || !capabilities?.canEditTemplates || !capabilities?.canEditActivity) {
      throw new Error('当前账号无权将活动地图回存至团队模板库（需要活动管理与团队模板编辑权限）。');
    }
    const controller = new AbortController();
    const token = { owner: operationScope, controller };
    saveToLibraryRequest.current?.controller.abort();
    saveToLibraryRequest.current = token;
    const isActive = () => !controller.signal.aborted && latestOperationScope.current === token.owner && saveToLibraryRequest.current === token;
    try {
      let enrichedRequest = request;
      if (request.sourceKind === 'event_map') {
        let expectedVersionId = request.expectedSourceVersionId;
        let sourceImage = request.sourceImage;
        if (!sourceImage) {
          const bgRef = await loadEventMapBackgroundReference(client, { teamId, eventId, mapId: request.sourceId }, controller.signal);
          if (bgRef) {
            sourceImage = { bucket: bgRef.bucket, path: bgRef.path };
            if (!expectedVersionId && bgRef.templateVersionId) expectedVersionId = bgRef.templateVersionId;
            if (expectedVersionId && bgRef.templateVersionId && bgRef.templateVersionId !== expectedVersionId) {
              throw new ActivityMapSourceChangedError();
            }
          }
        }
        if (!expectedVersionId) {
          expectedVersionId = (await loadEventMapVersionId(client, { teamId, eventId, mapId: request.sourceId }, controller.signal)) ?? undefined;
        }
        enrichedRequest = { ...request, expectedSourceVersionId: expectedVersionId, sourceImage };
      }
      const savedTemplate = await saveActivityMapToTeamLibrary(client, activityCloudScope, enrichedRequest, controller.signal, onProgress);
      if (!isActive()) throw new DOMException('地图工作区已变化。', 'AbortError');
      setDrafts(current => current
        ? { ...current, template: [savedTemplate, ...current.template.filter(row => row.id !== savedTemplate.id)] }
        : current);
      notify(request.mode === 'create_new'
        ? `已将活动地图另存为团队模板「${savedTemplate.file.name}」。`
        : `已覆盖更新团队模板「${savedTemplate.file.name}」（修订 ${savedTemplate.revision}）。`);
      return savedTemplate;
    } finally {
      if (saveToLibraryRequest.current === token) saveToLibraryRequest.current = null;
    }
  }

  const saved = drafts?.[mode].find(draft => draft.id === edit?.id);
  // Prefer the edited location so a not-yet-saved hall choice is honoured by "save and apply"; after saving both agree.
  const currentHallId = edit?.location?.hallId ?? edit?.hallId;
  const currentHall = currentHallId ? halls.find(hall => hall.id === currentHallId) : undefined;
  const currentConfiguration = currentHall ? activeConfigurations.find(row => row.hall.id === currentHall.id) : undefined;
  const currentLiveMap = currentHall
    ? activityMaps.find(map => map.id === currentConfiguration?.publishedMapId) ?? activeMapForHall(currentHall.id) : undefined;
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

  function finishApplication(result: EventMapHallConfiguration, mapName: string) {
    if (!result.publishedMapId) throw new Error('套用结果无法核对，请重新读取活动地图。');
    updateConfiguration(result);
    notify(`已将「${mapName}」套用到第${activityDayContext?.number ?? 1}天的活动地图，可进入活动现场。`);
    onMapApplied(result.eventId, result.publishedMapId);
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

  /** Hot-updates the live day map. Only reachable after a preview of this exact revision reported zero blocked booths. */
  async function updateCurrentMap() {
    if (!canApplyCurrent || !replacementTarget || !applyDay || applyDay.date !== activityDay) return;
    const preview = applyPreview;
    if (!applyGate.allowed || !preview || preview.blocked.length) return;
    try {
      await replaceAppliedMap(replacementTarget.template, replacementTarget.map, preview);
      closeApplyDialog();
      if (returnToActivity) onWorkspaceChange(false);
    } catch (cause) {
      if (!(cause instanceof DOMException && cause.name === 'AbortError')) {
        setError(cause instanceof Error ? cause.message : '活动地图更新结果尚未确认，请重试。');
      }
    }
  }

  function duplicate() {
    if (mode !== 'template' || !edit || locked || imageUnavailable) return;
    const name = [...edit.file.name].slice(0, 194).join('');
    const synced = resolveImportedTemplateLocation(edit.location, activeDirectory);
    const created = newEdit({ ...edit.file, name: `${name}（副本）` }, synced.location ?? undefined, edit.image);
    autosaveBlockedFor.current = synced.status === 'cleared' ? draftAutosaveKey(created) : null;
    setLocation(synced.location);
    setEdit(created);
    notify(synced.status === 'cleared'
      ? '已复制当前模板和底图，原会场或展厅已失效，请重新选择会场与展厅后保存。'
      : '已复制当前模板和底图，请保存副本。');
    setError('');
  }

  async function showVersions() {
    const selectedScope = cloudScopes[mode];
    if (!saved || busy || syncing || editingCell || !selectedScope) return;
    versionRequest.current?.abort();
    const request = new AbortController();
    versionRequest.current = request;
    setVersions(undefined);
    setVersionError('');
    setDialog('versions');
    const [cloud, local] = await Promise.allSettled([
      saved.localOnly ? [] : loadCloudMapDraftVersions(client, selectedScope, saved.id, request.signal),
      readMapDraftVersions(currentScope, saved.id),
    ]);
    if (request.signal.aborted) return;
    setVersions([
      ...(cloud.status === 'fulfilled' ? cloud.value : []),
      ...(local.status === 'fulfilled' ? local.value.map(row => ({ ...row, localOnly: true as const })) : []),
    ]);
    if (cloud.status === 'rejected') setVersionError('暂时无法读取云端版本记录。');
  }

  function restoreVersion(version: Draft) {
    if (!edit || locked || version.id !== edit.id || (Boolean(version.localOnly) === Boolean(edit.localOnly) && version.revision >= edit.revision)) return;
    resetHistory();
    const savedLocation = drafts?.[mode].find(draft => draft.id === edit.id)?.location;
    const syncedEdit = syncEditableDraftLocation({ ...edit, location: version.location }, activeDirectory, savedLocation);
    const restoredLocation = syncedEdit.edit.location;
    if (syncedEdit.status === 'cleared') {
      autosaveBlockedFor.current = draftAutosaveKey(edit);
    }
    setEdit({ ...edit, file: version.file, location: restoredLocation, hallId: syncedEdit.edit.hallId, venueId: syncedEdit.edit.venueId,
      image: version.image, imageHash: version.imageHash, imagePath: version.imagePath, dirty: true });
    setLocation(reconcileTemplateLocation(restoredLocation ?? null, activeDirectory).location);
    setDialog(null);
    notify(syncedEdit.status === 'cleared'
      ? `已载入版本 ${version.revision}，原会场或展厅已失效，请重新选择会场与展厅后保存。`
      : `已载入版本 ${version.revision}。保存后将建立新版本。`);
    setError('');
    fitCanvas();
  }

  function chooseImport(withImage: boolean) {
    includeImage.current = withImage;
    templateInput.current?.click();
  }

  function retryCloudRead() {
    resetHistory();
    setExitConfirm(null);
    setEdit(null);
    setLoadWarning('');
    setError('');
    setNotice('');
    setLoadAttempt(attempt => attempt + 1);
  }

  async function refreshTeamTemplates() {
    if (!templateReadAllowed) {
      setLoadAttempt(attempt => attempt + 1);
      return;
    }
    const controller = new AbortController();
    const rows = await loadCloudMapDraftSummaries(client, templateCloudScope, controller.signal);
    if (latestOperationScope.current !== operationScope) return;
    setDrafts(current => current ? { ...current, template: rows } : current);
  }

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
  const previewUrl = imageBlob && imagePreview?.blob === imageBlob ? imagePreview.url : undefined;
  const selectors = { scope, venues, halls, allowLocalVenue: false, cloudCatalogue: true,
    onCreateVenue: capabilities?.canManageCatalogue ? async (name: string) => {
      const createKey = `venue:picker:${name}`;
      const venue = await createManagedVenue({ id: stableManagementOperation(createKey), name, address: '', description: '' });
      managementAttempts.current.delete(createKey);
      return venue;
    } : undefined,
    onCreateHall: capabilities?.canManageCatalogue ? createManagedHall : undefined };
  const switchableTemplates = drafts && (eventId && capabilities?.canEditActivity ? ['template', 'activity'] as const : ['template'] as const).flatMap(target => (target === 'activity' ? activeDrafts ?? [] : drafts.template).map(draft => ({
    id: draft.id, name: draft.file.name, target, draft,
    detail: [target === 'activity' ? `第${activityDayContext?.number ?? 1}天` : '模板', draftLocation(draft), draft.localOnly ? '待同步' : undefined].filter(Boolean).join(' · '),
  })));
  const members = [
    ...collaboration.activeEditors.map(member => ({ id: `active-${member.id}`, name: member.name, status: 'editing' as const, detail: member.sessionCount && member.sessionCount > 1 ? `${member.sessionCount} 个编辑标签页` : undefined })),
    ...collaboration.previousEditors.map(member => ({ id: `past-${member.id}`, name: member.name, status: 'previous' as const, detail: member.lastEditedAt ? new Date(member.lastEditedAt).toLocaleString('zh-CN') : undefined })),
  ];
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
  const syncWarning = loadWarning && <div className="map-draft-sync-warning" role="status">
    <span>{loadWarning}</span><button type="button" className="text-button" disabled={locked} onClick={retryCloudRead}>重试读取与同步</button>
  </div>;
  const workspace = workspaceOpen && createPortal(<div className="map-editor-page-root" onKeyDown={blankShortcut}>
    <MapWorkspaceShell title={edit?.file.name ?? '地图模板'} subtitle={[editRevisionLabel,
      draftLocation(edit) ?? (edit ? '未设置会场与展厅' : '地图工作区')].filter(Boolean).join(' · ')}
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
      canRename={Boolean(edit && !busy && !syncing && !editingCell)} onRenameTemplate={name => {
        if (edit && !busy && !syncing && !editingCell && name.trim() && name.trim() !== edit.file.name) {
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
      onDuplicate={mode === 'template' && edit && !imageUnavailable ? duplicate : undefined} onReplaceBackground={edit && !editingCell ? () => imageInput.current?.click() : undefined}
      onImport={chooseImport} onExport={edit ? withImage => void exportFile(withImage) : undefined} hasBackgroundImage={Boolean(edit?.image)}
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
      </>}>
      {edit ? <MapTemplateEditor key={`${edit.id}:${editorResetKey}`} value={edit.file} disabled={busy || (mode === 'activity' ? !capabilities?.canEditActivity : !capabilities?.canEditTemplates)} workspace tool={tool} onToolChange={editorToolChange} drawPreset={drawPreset} drawRequest={drawRequest} matrixRequest={matrixRequest} registerActionGuard={registerActionGuard} zoom={zoom} maxZoom={maxZoom} onZoomChange={changeZoom} fitKey={fitKey} historyRevision={historyRevision} viewportSize={viewportSize}
        background={background && { width: background.width, height: background.height, opacity: background.opacity, url: previewUrl }}
        backgroundControls={<div className="map-workspace-background-controls">
          <button type="button" className="secondary" disabled={busy || syncing || editingCell || (mode === 'activity' && Boolean(edit.hallId))}
            title={mode === 'activity' && edit.hallId ? '活动独立地图固定归属当前展厅' : undefined}
            onClick={() => { setCreateLocation(edit.location ?? reconcileTemplateLocation(location, activeDirectory).location); setError(''); setDialog('location'); }}>设置会场与展厅</button>
          <button type="button" className="secondary" disabled={busy || syncing || editingCell} onClick={() => imageInput.current?.click()}>{edit.image ? '更换底图' : '上传底图'}</button>
          {edit.image && background && <label>底图透明度 <output>{Math.round(background.opacity * 100)}%</output>
            <input type="range" min={0} max={100} value={Math.round(background.opacity * 100)} disabled={busy || editingCell} onChange={event => {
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
          dayChangeDisabled: activityDayContext?.dayChangeDisabled, venues: [...activityVenues.values()],
          removalDirectory: activityRemovalDirectory({ venues, halls }, explicitActivityVenues, [
            ...attachedActivityHalls.keys(), ...(drafts?.activity ?? []).flatMap(draft => draft.hallId ? [draft.hallId] : []),
          ]),
          attachedHalls: [...attachedActivityHalls.values()], halls: [...activeActivityHalls.values()], publishedMaps: activityMaps } : undefined}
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
        onRemoveActivityHall={capabilities?.canEditActivity ? (hall, count) => removeManagedActivityLocation('hall', hall, count) : undefined}
        onRemoveActivityTemplate={capabilities?.canEditActivity ? removeManagedActivityTemplate : undefined}
        onOpenActivityDraft={capabilities?.canEditActivity ? openManagedActivityDraft : undefined}
        onApplyTemplate={canApplyActivity ? applyTemplate : undefined}
        onUnapplyTemplate={capabilities?.canEditActivity ? unapplyTemplate : undefined}
        onPreviewReplacement={canApplyActivity ? previewActivityMapReplacement : undefined}
        onPinLegacyReplacement={canApplyActivity ? pinTemplateForLegacyReplacement : undefined}
        onViewActivityMap={map => { window.location.hash = eventFieldHash({ teamId, eventId: eventId!, mapId: map.id }); }}
        onEditActivityMap={capabilities?.canEditActivity ? editActivityMap : undefined}
        onSaveActivityMapToLibrary={capabilities?.canEditTemplates && capabilities?.canEditActivity ? handleSaveActivityMapToLibrary : undefined}
        onLoadDraftFile={ensureFullCloudDraft}
        onBusyChange={onManagementBusyChange} onDialogOpenChange={onManagementDialogChange} />
      {!activityView && capabilities?.canEditTemplates && <div className="map-draft-actions" aria-label="导入现有地图模板">
        {[false, true].map(withImage => <button key={String(withImage)} type="button" className="secondary"
          disabled={Boolean(entryDisabled || locked || !capabilities?.canEditTemplates)} onClick={() => { setMode('template'); setLocation(null); chooseImport(withImage); }}>
          导入{withImage ? '含底图模板包' : '模板 JSON'}</button>)}
      </div>}
      {notice && !workspaceOpen && <p className="environment-message" role="status">{notice}</p>}
    </div>
    <input type="file" accept=".json,application/json" ref={templateInput} hidden onChange={event => void importFile(event)} />
    <input type="file" accept={backgroundImageTypes} ref={imageInput} hidden onChange={event => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = '';
      if (file) void attachImage(file, 'replace');
    }} />
    {workspace}
  </>;
}
