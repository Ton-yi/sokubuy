import { useCallback, useEffect, useEffectEvent, useId, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Hand, ListTree, MapPlus, MousePointer2, Scan, Settings2 } from 'lucide-react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { MAP_TEMPLATE_FILE_FORMAT, validateMapTemplateFile, type MapTemplateFile } from '../domain/map-template-file.ts';
import { eventFieldHash, loadEventMaps, previewEventMapReplacement, replaceEventMap,
  type EventMapRow, type HallRow, type MapReplacementPreview } from '../lib/event-maps.ts';
import type { Venue, VenueInput } from '../lib/venues.ts';
import { addEventMapTemplate, applyMapTemplateRevision, applySavedActivityMap, attachEventMapHall, cancelMapTemplateApplication, deleteTeamMapAsset, listEventMapTemplates, loadActivityMapAssets, loadEventMapConfiguration, loadMapAssetCapabilities, loadMapCatalog, saveMapHall, saveMapVenue, type EventMapHallConfiguration, type MapAssetCapabilities, type MapCatalog } from '../lib/map-management.ts';
import { attachActivityVenue, detachActivityMapLocation, loadActivityVenues } from '../lib/activity-map-venues.ts';
import { loadAppliedActivityMapTemplates, removeAppliedActivityMapTemplate, updateAppliedActivityMapTemplates, type AppliedActivityMapTemplate } from '../lib/activity-map-template-selection.ts';
import { activityApplyActionLabel, activityDraftLabel, canStartEditorActivityApply, confirmApplyLabel, eventDayLabel, liveMapLabel,
  replacementCheckKey, replacementConfirmState, teamTemplateLabel } from '../lib/activity-map-template-ux.ts';
import { mapRequestBearer } from '../lib/map-request-auth.ts';
import { operationId } from '../lib/id.ts';
import { readMapDrafts, readMapDraftVersions, removeLocalMapDraft } from '../lib/map-drafts.ts';
import { loadCloudMapDrafts, loadCloudMapDraftVersions, loadCloudMapDraftImage, migrateLocalMapDrafts,
  saveCloudMapDraft, CloudMapDraftConflict, type CloudMapDraft, type CloudMapScope, type HallMapBackground } from '../lib/cloud-map-drafts.ts';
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
  const [activityTemplates, setActivityTemplates] = useState<CloudMapDraft[]>([]);
  const [explicitActivityVenues, setExplicitActivityVenues] = useState<Pick<Venue, 'id' | 'name'>[]>([]);
  const [appliedActivityTemplates, setAppliedActivityTemplates] = useState<AppliedActivityMapTemplate[]>([]);
  const activityDay = activityDayContext?.date ?? null;
  const activeConfigurations = configurations.filter(row => row.eventDay === activityDay);
  const activeDraftIds = new Set(activeConfigurations.flatMap(row => row.draft && !row.publishedMapId ? [row.draft.id] : []));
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
  const [dialog, setDialog] = useState<CreateMode | 'apply' | 'versions' | 'location' | 'exit' | null>(null);
  const [exitConfirm, setExitConfirm] = useState<MapExitConfirmDecision | null>(null);
  const [editorResetKey, setEditorResetKey] = useState(0);
  const [applyDay, setApplyDay] = useState<{ date: string | null; number: number }>();
  const [applyCheck, setApplyCheck] = useState<{ key: string; status: 'checking' | 'error' } | { key: string; status: 'ready'; preview: MapReplacementPreview }>();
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
  const autosaveBlocked = useRef(false);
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

  async function loadTarget(selectedScope: CloudMapScope, signal: AbortSignal): Promise<{ rows: Draft[]; warning: boolean }> {
    const [local, cloud] = await Promise.allSettled([readMapDrafts(selectedScope.localScope), loadCloudMapDrafts(client, selectedScope, signal)]);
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
        void loadActivityMapAssets(client, activityCloudScope, signal).then(({ catalog: directory, templates }) => {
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
      setEdit(current => current ?? (workspaceOpen ? editSaved(result.rows[0]) : null));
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
    void Promise.all([loadTarget(activityCloudScope, signal), loadEventMapConfiguration(client, activityCloudScope, signal),
      loadEventMaps(client, teamId, eventId!, signal),
      loadActivityVenues(client, activityCloudScope, signal).catch(cause => {
        if (!signal.aborted) setError(cause instanceof Error ? cause.message : '活动会场暂时无法读取。');
        return [];
      }),
      loadAppliedActivityMapTemplates(client, activityCloudScope, signal).catch(cause => {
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
    const request = new AbortController();
    setActivityTemplates([]);
    if (activityCloudScope && capabilities?.canEditActivity) void listEventMapTemplates(client, activityCloudScope, request.signal)
      .then(rows => { if (!request.signal.aborted) setActivityTemplates(rows); })
      .catch(cause => { if (!request.signal.aborted) setError(cause instanceof Error ? cause.message : '活动地图模板暂时无法读取。'); });
    return () => request.abort();
  }, [client, activityCloudScope, capabilities?.canEditActivity, loadAttempt]);

  useEffect(() => { setMode('template'); setEdit(null); setDialog(null); setExitConfirm(null); setEditingCell(false); resetHistory(); }, [activityScope]);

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
      autosaveBlocked.current || failedLiveFile.current === edit.file) return;
    const timer = window.setTimeout(() => saveOnTimer('booth'), boothSyncDelay);
    return () => window.clearTimeout(timer);
  }, [workspaceOpen, mode, autoSave, edit?.id, edit?.file, edit?.liveDirty, busy, syncing, editingCell, dialog, fileValidationError]);
  useEffect(() => { autosaveBlocked.current = false; }, [edit?.id, edit?.revision]);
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
    versionRequest.current?.abort();
    resetHistory();
    setExitConfirm(null);
    setDialog(null);
    setEdit(editSaved(draft));
    setLocation(draft?.location ?? null);
    setError('');
    setNotice('');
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
    openDraft(draft);
    if (!draft) setLocation(previousLocation);
  }

  function chooseLocation(next: TemplateLocation | null) {
    if (locked || next?.hallId === location?.hallId) return;
    const matching = next && (mode === 'activity' ? activeDrafts : drafts?.template)?.find(draft => draft.location?.hallId === next.hallId);
    openDraft(matching || undefined);
    setLocation(next);
  }

  function applyLocation() {
    if (!edit || busy || editingCell || !createLocation) return;
    setLocation(createLocation);
    setEdit({ ...edit, location: createLocation, dirty: true });
    setDialog(null);
  }

  function newMap(target: Target, nextLocation: TemplateLocation | null, {
    title, image, libraryBackground, splitNumbering,
  }: { title?: string; image?: TemplateImage; libraryBackground?: HallMapBackground; splitNumbering?: SplitNumbering } = {}) {
    const name = title?.trim() || (nextLocation ? `${nextLocation.hallName}摊位模板` : '未命名地图模板');
    const imageMetadata = libraryBackground?.background ?? image;
    const background = imageMetadata ? { name: imageMetadata.name, width: imageMetadata.width, height: imageMetadata.height, opacity: 1 } : blankBackground;
    const draft = newEdit({ format: MAP_TEMPLATE_FILE_FORMAT, name, numbering: { format: 'hyphenated', numberWidth: 2,
      ...(splitNumbering === 'increment' ? { splitNumbering } : {}) }, cells: [], background }, nextLocation ?? undefined, image);
    setMode(target);
    setLocation(nextLocation);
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
    setCreateLocation(location);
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
      setEdit(newEdit(imported.template, location ?? undefined, imported.image));
      notify(imported.image ? '已导入模板和底图，可核对图上的摊位。' : '已导入模板，可继续编辑或选择底图。');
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
    if ((mode === 'activity' ? !capabilities?.canEditActivity : !capabilities?.canEditTemplates) || !edit || fileValidationError || busy || editingCell || !drafts || saveInFlight.current) return;
    if (!edit.dirty && !edit.localOnly) return;
    if (reason !== 'manual' && (dialog || autosaveBlocked.current || !edit.dirty)) return;
    const live = reason === 'booth' || (reason === 'interval' && Boolean(edit.liveDirty));
    const target = mode;
    const targetScope = cloudScopes[target];
    if (!targetScope) return;
    const id = edit.id;
    saveInFlight.current = true;
    const request = { owner: operationScope, controller: new AbortController() };
    mutationRequest.current = request;
    const currentRequest = () => !request.controller.signal.aborted && latestOperationScope.current === request.owner && mutationRequest.current === request;
    if (live) setSyncing(true); else setBusy(true);
    setError('');
    try {
      const saved = await saveCloudMapDraft(client, targetScope, {
        id, revision: edit.localOnly ? 0 : edit.revision, file: edit.file, location: edit.location,
        image: target === 'template' && edit.imagePath ? undefined : edit.image,
        imageHash: edit.imageHash, imagePath: edit.imagePath,
      }, request.controller.signal);
      if (!currentRequest()) return;
      failedLiveFile.current = undefined;
      if (target === 'activity' && activityCloudScope) {
        const latestConfigurations = await loadEventMapConfiguration(client, activityCloudScope, request.controller.signal);
        if (!currentRequest()) return;
        setConfigurations(latestConfigurations);
      }
      setDrafts(current => currentRequest() && current ? { ...current, [target]: [saved, ...current[target].filter(draft => draft.id !== saved.id)] } : current);
      setEdit(current => {
        if (!currentRequest() || current?.id !== edit.id || current.revision !== edit.revision) return current;
        const changed = current.file !== edit.file || current.location !== edit.location || current.imageHash !== edit.imageHash;
        return { ...current, revision: saved.revision, savedAt: saved.savedAt, localOnly: undefined,
          imagePath: current.imageHash === edit.imageHash ? saved.imagePath : current.imagePath,
          teamId: saved.teamId, eventId: saved.eventId, createdBy: saved.createdBy, createdAt: saved.createdAt, savedBy: saved.savedBy, source: saved.source,
          hallId: saved.hallId, venueId: saved.venueId, image: current.image ?? saved.image,
          imageHash: current.imageHash === edit.imageHash ? saved.imageHash : current.imageHash,
          dirty: changed, liveDirty: changed && current.liveDirty };
      });
      if (reason === 'manual') notify(`版本 ${saved.revision} 已保存到团队。`);
      return saved;
    } catch (cause) {
      if (!currentRequest()) return;
      if (cause instanceof CloudMapDraftConflict) autosaveBlocked.current = true;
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
  function openManagedTemplate(template: CloudMapDraft) {
    if (locked || entryDisabled || !capabilities?.canEditTemplates) return;
    setMode('template'); openDraft(template); onWorkspaceChange(true);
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
  async function removeManagedActivityLocation(kind: 'venue' | 'hall', location: Pick<Venue, 'id' | 'name'>) {
    if (!activityCloudScope || !capabilities?.canEditActivity || dirty) throw new Error('当前无法从活动移除场地。');
    const parentVenue = kind === 'hall' ? configurations.find(row => row.hall.id === location.id)?.venue : undefined;
    await managementMutation(async signal => {
      const key = `detach:${eventId}:${kind}:${location.id}`;
      await detachActivityMapLocation(client, activityCloudScope, { kind, id: location.id, operationId: stableManagementOperation(key) }, signal);
      managementAttempts.current.delete(key);
      setConfigurations(current => current.filter(row => (kind === 'venue' ? row.venue.id : row.hall.id) !== location.id));
      if (kind === 'venue') setExplicitActivityVenues(current => current.filter(venue => venue.id !== location.id));
      else if (parentVenue) setExplicitActivityVenues(current => current.some(venue => venue.id === parentVenue.id) ? current : [...current, parentVenue]);
      notify(`已从本活动移除「${location.name}」。`);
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
      setActivityTemplates(current => current.filter(row => row.id !== result.templateId));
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
      setActivityTemplates(value => value.filter(row => row.id !== template.id));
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
    if (dirty || !activityCloudScope || !canApplyActivity || ('localOnly' in template && template.localOnly) || template.hallId !== hall.id) throw new Error('请先保存并归档团队模板，再套用到本活动的对应展厅。');
    if (!template.file.cells.length) throw new Error('请先在地图模板中添加摊位。');
    if (replacement) return replaceAppliedMap(template, replacement.map, replacement.preview);
    const configuration = activeConfigurations.find(row => row.hall.id === hall.id);
    if (configuration?.publishedMapId || activeMapForHall(hall.id)) {
      throw new Error('此展厅当天已有活动地图，请从活动地图工作区更换。');
    }
    const expectedConfigurationRevision = configuration?.configurationRevision ?? 0;
    const result = await managementMutation(signal => applyMapTemplateRevision(client, activityCloudScope, { hallId: hall.id, eventDay: activityDay,
      templateId: template.id, templateRevision: template.revision, expectedConfigurationRevision,
      operationId: stableManagementOperation(`apply:${eventId}:${activityDay ?? ''}:${hall.id}:${template.id}:${template.revision}:${expectedConfigurationRevision}`) }, signal));
    finishApplication(result, template.file.name);
    setAppliedActivityTemplates(current => updateAppliedActivityMapTemplates(current, hall.id, result.eventDay,
      { eventDay: result.eventDay, template, published: true }));
    setActivityTemplates(current => current.some(row => row.id === template.id && row.revision === template.revision) ? current : [template, ...current]);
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
    return managementMutation(async signal => {
      if (!activityTemplates.some(row => row.id === template.id && row.revision === template.revision)) {
        const added = await addEventMapTemplate(client, activityCloudScope!, template, signal);
        setActivityTemplates(current => [added, ...current.filter(row => row.id !== added.id || row.revision !== added.revision)]);
      }
      return previewEventMapReplacement(client, target, signal);
    });
  }
  async function replaceAppliedMap(template: CloudMapDraft, map: EventMapRow, preview: MapReplacementPreview) {
    const target = mapReplacementTarget(template, map);
    const expectedVersionId = preview.template_version_id;
    const result = await managementMutation(async signal => {
      const image = await loadCloudMapDraftImage(client, activityCloudScope!, template, signal);
      return replaceEventMap(client, { ...target, image, expectedVersionId,
        operationId: stableManagementOperation(`replace:${map.id}:${expectedVersionId}:${template.id}:${template.revision}`),
      }, signal);
    });
    notify(`已更新「${map.hall?.name ?? map.name}」当天地图，共 ${result.booth_count} 个摊位。`);
    setLoadAttempt(value => value + 1);
    onMapApplied(target.eventId, result.id);
  }
  function openManagedActivityDraft(draft: CloudMapDraft) {
    if (locked || entryDisabled || !capabilities?.canEditActivity || !configurations.some(row => row.draft?.id === draft.id && !row.publishedMapId)) return;
    setMode('activity'); openDraft(draft); onWorkspaceChange(true);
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
  // Template mode may replace an existing live map (guarded by the booth-match preview); activity drafts only apply to empty halls.
  const replacingLiveMap = mode === 'template' && hallHasAppliedMap;
  const currentLiveUse = currentHall ? appliedActivityTemplates.find(use => use.published && use.eventDay === activityDay && use.template.hallId === currentHall.id) : undefined;
  const canApplyCurrent = Boolean(eventId && canApplyActivity && edit && currentHall && saved && saved.revision === edit.revision &&
    !saved.localOnly && edit.file.cells.length && !fileValidationError && !locked && !entryDisabled && !activityLoading &&
    (mode === 'template' || !hallHasAppliedMap) && draftMatchesDay);
  const applyNeedsSave = Boolean(edit && (dirty || edit.localOnly || !saved || saved.revision !== edit.revision));
  const canSaveForApply = Boolean(mode === 'activity' ? capabilities?.canEditActivity : capabilities?.canEditTemplates);
  const canStartApply = canStartEditorActivityApply({
    eventId, canApplyActivity, mode, hasEdit: Boolean(edit), hasCurrentHall: Boolean(currentHall), hasDrafts: Boolean(drafts),
    cellCount: edit?.file.cells.length ?? 0, fileValidationError, busy, syncing, editingCell, entryDisabled: Boolean(entryDisabled),
    activityLoading, applyNeedsSave, canSaveForApply, hallHasAppliedMap,
    activityDraftMatchesHall: Boolean(currentConfiguration?.draft?.id === edit?.id),
  });
  const activityDayLabel = eventDayLabel(activityDayContext?.number ?? 1, activityDay);
  const liveStatus = eventId && capabilities?.canReadActivity && edit && currentHall && mode === 'template' && !activityLoading ? hallHasAppliedMap
    ? currentLiveUse
      ? { label: liveMapLabel(activityDayLabel, currentLiveUse.template.revision, currentLiveUse.template.id === edit.id ? undefined : currentLiveUse.template.file.name),
        tone: !currentConfiguration?.draft && currentLiveUse.template.id === edit.id && currentLiveUse.template.revision === edit.revision && !applyNeedsSave
          ? 'current' as const : 'stale' as const }
      : { label: `${activityDayLabel}现场已有地图`, tone: 'stale' as const }
    : { label: `${activityDayLabel}尚未套用此展厅地图`, tone: 'none' as const } : undefined;
  const liveStatusHint = liveStatus?.tone === 'current' ? '现场地图源自当前团队模板修订。若曾通过活动草稿单独调整，仍可点击「更新本活动地图」核对并覆盖。'
    : liveStatus?.tone === 'stale' ? '保存团队模板不会自动改动现场地图。点击「更新本活动地图」同步到现场。'
    : liveStatus ? '保存团队模板后，可点击「套用到本活动」让成员在现场使用。' : undefined;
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
        setApplyCheck(current => current?.key === key ? { key, status: 'error' } : current);
        if (activeApplyCheck.current === key && !(cause instanceof DOMException && cause.name === 'AbortError')) {
          setError(cause instanceof Error ? cause.message : '摊位匹配暂时无法核对，请重试。');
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
        finishApplication(result, saved.file.name);
        setAppliedActivityTemplates(current => current.map(use => use.eventDay === result.eventDay && use.template.hallId === result.hall.id
          ? { ...use, published: true } : use));
        setMode('template');
        setEdit(null);
      }
      closeApplyDialog();
      if (mode === 'activity' || returnToActivity) onWorkspaceChange(false);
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
    setEdit(newEdit({ ...edit.file, name: `${name}（副本）` }, edit.location, edit.image));
    notify('已复制当前模板和底图，请保存副本。');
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
    setEdit({ ...edit, file: version.file, location: version.location, image: version.image, imageHash: version.imageHash, imagePath: version.imagePath, dirty: true });
    setLocation(version.location ?? null);
    setDialog(null);
    notify(`已载入版本 ${version.revision}。保存后将建立新版本。`);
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
    autosaveBlocked.current = false;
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

  function discardChangesToSaved(closeAfter: boolean) {
    versionRequest.current?.abort();
    autosaveBlocked.current = false;
    failedLiveFile.current = undefined;
    setEditingCell(false);
    setEditorResetKey(key => key + 1);
    setExitConfirm(null);
    const previousLocation = location;
    openDraft(saved);
    if (!saved) setLocation(previousLocation);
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
    discardChangesToSaved(true);
  }

  function handleDiscardFromMenu() {
    if (!edit || busy || syncing) return;
    if (edit.revision <= 0) {
      requestWorkspaceExit();
      return;
    }
    discardChangesToSaved(false);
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
    : mode === 'activity' && hallHasAppliedMap ? '此展厅当天已有活动地图，请改用团队模板更新。'
    : mode === 'activity' && currentConfiguration?.draft?.id !== edit?.id ? '请先选择这份活动草稿对应的举办日。'
    : applyNeedsSave && !canSaveForApply ? '当前账号不能保存此地图。'
    : '请先完成当前操作。';
  const applyActionHint = replacingLiveMap
    ? `${applyNeedsSave ? '保存最新修订后' : ''}自动核对摊位匹配，再更新${activityDayLabel}现场地图。`
    : `${applyNeedsSave ? '保存后' : ''}套用到${activityDayLabel}现场，成员即可使用这张地图。`;
  const editRevisionLabel = edit ? mode === 'activity' ? activityDraftLabel(activityDayLabel, edit.revision)
    : edit.revision && !edit.localOnly ? teamTemplateLabel(edit.revision) : '团队共享模板（尚未保存）' : undefined;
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
        if (entry && (entry.target === 'template' ? capabilities?.canEditTemplates : capabilities?.canEditActivity)) { setMode(entry.target); openDraft(entry.draft); }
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
      canSave={Boolean((mode === 'activity' ? capabilities?.canEditActivity : capabilities?.canEditTemplates) && drafts && edit && !fileValidationError && !busy && !syncing && !editingCell && (dirty || edit.localOnly))}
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
        {dialog === 'apply' && applyDay && <WorkspaceDialog title={replacingLiveMap ? '更新本活动地图' : '套用到本活动'} busy={busy} onClose={closeApplyDialog}>
          <p>将{mode === 'template' ? teamTemplateLabel(saved?.revision ?? 0) : activityDraftLabel(activityDayLabel, saved?.revision ?? 0)}「{saved?.file.name}」
            {replacingLiveMap ? '更新到' : '套用到'}「{eventName}」第{applyDay.number}天{applyDay.date ? `（${applyDay.date}）` : ''}的「{draftLocation(edit)}」。
            {replacingLiveMap ? '更新后成员在现场看到的地图会立即替换为此修订。' : '套用后可直接进入活动现场使用这张地图。'}</p>
          {replacingLiveMap && liveStatus && <p className="map-workspace-apply-revisions">
            <span data-tone="live">{liveStatus.label}</span><span aria-hidden="true">→</span>
            <span data-tone="team">{teamTemplateLabel(saved?.revision ?? 0)}</span>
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
          {mode === 'template' && <label className="map-workspace-return-option">
            <input type="checkbox" checked={returnToActivity} disabled={busy} onChange={event => setReturnToActivity(event.currentTarget.checked)} />
            完成后返回活动地图
          </label>}
          <div className="map-workspace-apply-actions">
            {replacementTarget && !applyChecking && (applyPreview || applyCheckCurrent?.status === 'error') &&
              <button type="button" className="secondary" disabled={busy} onClick={retryApplyCheck}>重新核对</button>}
            <button type="button" className="primary" disabled={!canApplyCurrent || applyDay.date !== activityDay || !applyGate.allowed}
              onClick={() => void (replacingLiveMap ? updateCurrentMap() : applyCurrentMap())}>
              {busy && !applyChecking ? replacingLiveMap ? '正在更新…' : '正在套用…' : confirmApplyLabel(replacingLiveMap)}
            </button>
          </div>
        </WorkspaceDialog>}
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
          <button type="button" className="secondary" disabled={busy || syncing || editingCell} onClick={() => {
            setCreateLocation(location); setError(''); setDialog('location');
          }}>设置会场与展厅</button>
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
  const activityVenues = new Map(explicitActivityVenues.map(venue => [venue.id, venue]));
  const attachedActivityHalls = new Map<string, HallRow>();
  const activeActivityHalls = new Map<string, MapManagementActivityHall>();
  for (const row of configurations) {
    activityVenues.set(row.venue.id, row.venue);
    attachedActivityHalls.set(row.hall.id, row.hall);
    if (row.eventDay === activityDay) activeActivityHalls.set(row.hall.id, { hall: row.hall, venue: row.venue, draft: row.draft,
      published: row.publishedMapId ? activityMaps.find(map => map.id === row.publishedMapId) : undefined });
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
      <MapManagement teamName={teamName} venues={venues} halls={halls} templates={drafts?.template ?? []}
        appliedActivityTemplates={appliedActivityTemplates}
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
          attachedHalls: [...attachedActivityHalls.values()], halls: [...activeActivityHalls.values()] } : undefined}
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
        onRemoveActivityVenue={capabilities?.canEditActivity ? venue => removeManagedActivityLocation('venue', venue) : undefined}
        onRemoveActivityHall={capabilities?.canEditActivity ? hall => removeManagedActivityLocation('hall', hall) : undefined}
        onRemoveActivityTemplate={capabilities?.canEditActivity ? removeManagedActivityTemplate : undefined}
        onOpenActivityDraft={capabilities?.canEditActivity ? openManagedActivityDraft : undefined}
        onApplyTemplate={canApplyActivity ? applyTemplate : undefined}
        onUnapplyTemplate={capabilities?.canEditActivity ? unapplyTemplate : undefined}
        onPreviewReplacement={canApplyActivity ? previewActivityMapReplacement : undefined}
        onViewActivityMap={map => { window.location.hash = eventFieldHash({ teamId, eventId: eventId!, mapId: map.id }); }}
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
