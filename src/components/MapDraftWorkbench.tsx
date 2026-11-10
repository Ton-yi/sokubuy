import { useCallback, useEffect, useEffectEvent, useId, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Hand, MapPlus, MousePointer2, Scan, Settings2 } from 'lucide-react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { MAP_TEMPLATE_FILE_FORMAT, validateMapTemplateFile, type MapTemplateFile } from '../domain/map-template-file.ts';
import { eventFieldHash, loadTemplateHalls, publishEventMap, type HallRow } from '../lib/event-maps.ts';
import type { Venue } from '../lib/venues.ts';
import { operationId } from '../lib/id.ts';
import { readMapDrafts, readMapDraftVersions } from '../lib/map-drafts.ts';
import { loadCloudMapDrafts, loadCloudMapDraftVersions, loadCloudMapDraftImage, migrateLocalMapDrafts, reserveCloudMapPublication,
  saveCloudMapDraft, CloudMapDraftConflict, type CloudMapDraft, type CloudMapScope } from '../lib/cloud-map-drafts.ts';
import { createTemplateDownload, readTemplateImage, readTemplateImport, type TemplateImage } from '../lib/map-template-package.ts';
import { useMapWorkspaceCollaboration } from '../lib/map-workspace-collaboration.ts';
import MapTemplateEditor, { mapEditorToolShortcuts, type MapEditorChange, type MapEditorTool } from './MapTemplateEditor.tsx';
import MapWorkspaceShell from './MapWorkspaceShell.tsx';
import MapDrawPreset, { readPreferredDrawPreset, savePreferredDrawPreset, type DrawPreset } from './MapDrawPreset.tsx';
import TemplateVenuePicker, { type TemplateLocation } from './TemplateVenuePicker.tsx';
import './map-draft-workbench.css';

type Target = 'template' | 'activity';
type Draft = CloudMapDraft & { localOnly?: true };
type Drafts = Record<Target, Draft[]>;
type Edit = Omit<Draft, 'scope'> & { dirty: boolean; liveDirty?: boolean };
type EditSnapshot = Pick<MapTemplateFile, 'cells' | 'numbering' | 'groups'>;
type EditHistory = { id: string; past: EditSnapshot[]; future: EditSnapshot[]; latest: EditSnapshot; group?: string };
type SaveReason = 'manual' | 'interval' | 'booth';
type CreateMode = 'blank' | 'image';
type Props = {
  scope: string;
  eventId?: string;
  eventName?: string;
  client: SupabaseClient;
  teamId: string;
  userId: string;
  venues?: readonly Pick<Venue, 'id' | 'name'>[];
  allowLocalVenue: boolean;
  workspaceOpen: boolean;
  onWorkspaceChange: (open: boolean) => void;
  entryDisabled?: boolean;
  onOpenChange: (open: boolean) => void;
  onEditLockChange?: (locked: boolean) => void;
  onPublish: (eventId: string, mapId: string) => void;
};

const blankBackground = { name: '空白底图', width: 1600, height: 1000, opacity: 1 };
const autosaveKey = 'stallrun.map-editor.autosave';
const autosaveInterval = 60_000;
const boothSyncDelay = 650;
const historyLimit = 80;
const tools = [
  { id: 'select', label: '选取指针', Icon: MousePointer2 }, { id: 'pan', label: '平移画布', Icon: Hand },
  { id: 'draw', label: '绘制摊位', Icon: MapPlus }, { id: 'settings', label: '地图与编号设置', Icon: Settings2 },
] satisfies { id: MapEditorTool; label: string; Icon: typeof Hand }[];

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

export default function MapDraftWorkbench({ scope, eventId, eventName, client, teamId, userId, venues, allowLocalVenue,
  workspaceOpen, onWorkspaceChange, entryDisabled, onOpenChange, onEditLockChange, onPublish }: Props) {
  const [opened, setOpened] = useState(workspaceOpen);
  const [mode, setMode] = useState<Target>('template');
  const [drafts, setDrafts] = useState<Drafts | null>(null);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [location, setLocation] = useState<TemplateLocation | null>(null);
  const [halls, setHalls] = useState<HallRow[]>();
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
  const [dialog, setDialog] = useState<CreateMode | 'publish' | 'versions' | 'location' | null>(null);
  const [createLocation, setCreateLocation] = useState<TemplateLocation | null>(null);
  const [createName, setCreateName] = useState('');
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
  const [zoom, setZoom] = useState(1);
  const [fitKey, setFitKey] = useState(0);
  const [published, setPublished] = useState<{ draftId: string; revision: number; mapId: string }>();
  const publishInFlight = useRef(false);
  const saveInFlight = useRef(false);
  const mutationRequest = useRef<{ owner: object; controller: AbortController } | null>(null);
  const autosaveBlocked = useRef(false);
  const failedLiveFile = useRef<MapTemplateFile | undefined>(undefined);
  const history = useRef<EditHistory | undefined>(undefined);
  const versionRequest = useRef<AbortController>(undefined);
  const applicationAttempt = useRef<{ key: string; id: string }>(undefined);
  const templateInput = useRef<HTMLInputElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const newImageInput = useRef<HTMLInputElement>(null);
  const includeImage = useRef(false);
  const imageAction = useRef<'new' | 'replace' | 'new-template'>('new');
  const templateScope = `${scope}:template`;
  const activityScope = eventId ? `${scope}:event:${eventId}` : null;
  const currentScope = mode === 'activity' ? activityScope ?? templateScope : templateScope;
  const cloudScopes = useMemo<Record<Target, CloudMapScope | null>>(() => ({
    template: { userId, teamId, localScope: templateScope },
    activity: activityScope && eventId ? { userId, teamId, eventId, localScope: activityScope } : null,
  }), [userId, teamId, templateScope, activityScope, eventId]);
  const operationScope = useMemo(() => ({ client, userId, teamId, eventId, scope }), [client, userId, teamId, eventId, scope]);
  const latestOperationScope = useRef(operationScope);
  latestOperationScope.current = operationScope;
  useEffect(() => {
    saveInFlight.current = false;
    publishInFlight.current = false;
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
  const started = opened || workspaceOpen;
  const collaboration = useMapWorkspaceCollaboration({ scope: currentScope, draftId: edit?.id, enabled: workspaceOpen,
    lastCloudSave: edit?.savedAt });

  useEffect(() => {
    onOpenChange(started);
    return () => onOpenChange(false);
  }, [started, onOpenChange]);
  useEffect(() => { if (workspaceOpen) setOpened(true); }, [workspaceOpen]);

  useEffect(() => {
    if (!started) return;
    const request = new AbortController();
    const signal = request.signal;
    setDrafts(null);
    setLoadWarning('');

    async function loadTarget(target: Target): Promise<{ rows: Draft[]; warning: boolean }> {
      const selectedScope = cloudScopes[target];
      if (!selectedScope) return { rows: [], warning: false };
      const [local, cloud] = await Promise.allSettled([readMapDrafts(selectedScope.localScope), loadCloudMapDrafts(client, selectedScope, signal)]);
      if (signal.aborted) return { rows: [], warning: false };
      const legacy: Draft[] = local.status === 'fulfilled' ? local.value.map(row => ({ ...row, localOnly: true })) : [];
      if (cloud.status === 'rejected') return { rows: legacy, warning: true };
      if (!legacy.length) return { rows: cloud.value, warning: false };
      const result = await migrateLocalMapDrafts(client, selectedScope, legacy, cloud.value, signal);
      return { rows: [...result.drafts, ...legacy.filter(row => result.failedIds.includes(row.id))], warning: Boolean(result.failedIds.length) };
    }

    void Promise.all([loadTarget('template'), loadTarget('activity')]).then(([template, activity]) => {
      if (signal.aborted) return;
      const all = { template: template.rows, activity: activity.rows };
      let cursor = '';
      try { cursor = window.sessionStorage.getItem(cursorKey) ?? ''; } catch { /* Selection is optional. */ }
      const rememberedMode = cursor.startsWith('activity:') ? 'activity' : 'template';
      const remembered = all[rememberedMode].find(draft => `${rememberedMode}:${draft.id}` === cursor);
      const target = remembered ? rememberedMode : all.template.length || !all.activity.length ? 'template' : 'activity';
      const draft = remembered ?? all[target][0];
      setDrafts(all);
      setMode(target);
      setEdit(editSaved(draft));
      setLocation(draft?.location ?? null);
      setError('');
      if (template.warning || activity.warning) setLoadWarning('部分地图草稿尚未从云端读取或同步。原浏览器中的文件仍保留，可重试。');
    }).catch(() => {
      if (!signal.aborted) setLoadWarning('地图草稿暂时无法读取，请重试。');
    });
    return () => request.abort();
  }, [started, client, cloudScopes, cursorKey, loadAttempt]);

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
    if (!started) return;
    const request = new AbortController();
    setLocationError(false);
    void loadTemplateHalls(client, teamId, request.signal).then(result => {
      if (!request.signal.aborted) setHalls(result);
    }).catch(() => { if (!request.signal.aborted) setLocationError(true); });
    return () => request.abort();
  }, [started, client, teamId]);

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
  const imageUnavailable = Boolean(imageHash && !edit?.image);
  const saveOnTimer = useEffectEvent((reason: 'interval' | 'booth') => { void persist(false, reason); });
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
        setTool(next);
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

  function openMatrix() {
    const action = () => { setTool('matrix'); setMainMenuOpen(false); setMatrixRequest(request => request + 1); };
    if (editorActionGuard.current) editorActionGuard.current(action); else action();
  }

  function fitCanvas() {
    setZoom(1);
    setFitKey(key => key + 1);
  }

  function openDraft(draft: Draft | undefined) {
    versionRequest.current?.abort();
    resetHistory();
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
      id: edit.id, past: [], future: [], latest: edit.file,
    };
    const before = journal.latest;
    if (file.cells !== before.cells || file.numbering !== before.numbering || file.groups !== before.groups) {
      if (!change?.historyGroup || journal.group !== change.historyGroup) {
        if (journal.past.length >= historyLimit) journal.past.shift();
        journal.past.push({ cells: before.cells, numbering: before.numbering, groups: before.groups });
      }
      journal.future.length = 0;
      journal.latest = { cells: file.cells, numbering: file.numbering, groups: file.groups };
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
    const draft = drafts[next].find(row => row.location?.hallId === previousLocation?.hallId) ?? drafts[next][0];
    openDraft(draft);
    if (!draft) setLocation(previousLocation);
  }

  function chooseLocation(next: TemplateLocation | null) {
    if (locked || next?.hallId === location?.hallId) return;
    const matching = next && drafts?.[mode].find(draft => draft.location?.hallId === next.hallId);
    openDraft(matching || undefined);
    setLocation(next);
  }

  function applyLocation() {
    if (!edit || busy || editingCell || !createLocation) return;
    setLocation(createLocation);
    setEdit({ ...edit, location: createLocation, dirty: true });
    setDialog(null);
  }

  function newMap(target: Target, nextLocation: TemplateLocation | null, title?: string, image?: TemplateImage) {
    const name = title?.trim() || (nextLocation ? `${nextLocation.hallName}摊位模板` : '未命名地图模板');
    const background = image ? { name: image.name, width: image.width, height: image.height, opacity: 1 } : blankBackground;
    setMode(target);
    setLocation(nextLocation);
    setEdit(newEdit({ format: MAP_TEMPLATE_FILE_FORMAT, name, numbering: { format: 'hyphenated', numberWidth: 2 }, cells: [], background }, nextLocation ?? undefined, image));
    setDialog(null);
    setError('');
    notify(image ? '已载入底图，可以开始配置摊位。' : '已添加空白底图，可以开始配置摊位。');
    setTool('select');
    setMainMenuOpen(false);
    fitCanvas();
    if (!workspaceOpen) onWorkspaceChange(true);
  }

  function newTemplateDialog(kind: CreateMode) {
    if (locked || !drafts) return;
    setCreateLocation(location);
    setCreateName('');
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

  function chooseImage(action: typeof imageAction.current) {
    imageAction.current = action;
    (action === 'new-template' ? newImageInput : imageInput).current?.click();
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

  async function attachImage(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    const action = imageAction.current;
    event.currentTarget.value = '';
    if (!file || busy || syncing || editingCell || (action !== 'replace' && locked) || (action === 'replace' && !edit)) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const image = await readTemplateImage(file);
      if (action !== 'replace' || !edit) {
        const fromDialog = action === 'new-template';
        newMap(fromDialog ? 'template' : mode, fromDialog ? createLocation : location, fromDialog ? createName : undefined, image);
        return;
      }
      const background = { name: image.name, width: image.width, height: image.height, opacity: edit.file.background?.opacity ?? 1 };
      setEdit({ ...edit, file: { ...edit.file, background }, image, imageHash: undefined, dirty: true });
      notify(edit.file.cells.length ? '已更换底图并保留格子，请核对它们在新底图上的位置。' : '已载入底图，可以开始配置摊位。');
      fitCanvas();
    } catch (cause) { setError(cause instanceof Error ? cause.message : '底图暂时无法读取。'); }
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

  async function persist(apply: boolean, reason: SaveReason = 'manual') {
    if (!edit || fileValidationError || busy || editingCell || !drafts || saveInFlight.current || (apply && imageUnavailable)) return;
    if (!apply && !edit.dirty && !edit.localOnly) return;
    if (reason !== 'manual' && (dialog || autosaveBlocked.current || !edit.dirty)) return;
    const live = reason === 'booth' || (reason === 'interval' && Boolean(edit.liveDirty));
    const target = apply ? 'activity' : mode;
    const targetScope = cloudScopes[target];
    if (!targetScope) return;
    let id = edit.id;
    if (apply) {
      const key = `${edit.id}:${edit.revision}:${eventId}`;
      if (applicationAttempt.current?.key !== key) applicationAttempt.current = { key, id: operationId() };
      id = applicationAttempt.current.id;
    }
    saveInFlight.current = true;
    const request = { owner: operationScope, controller: new AbortController() };
    mutationRequest.current = request;
    const currentRequest = () => !request.controller.signal.aborted && latestOperationScope.current === request.owner && mutationRequest.current === request;
    if (live) setSyncing(true); else setBusy(true);
    setError('');
    try {
      const saved = await saveCloudMapDraft(client, targetScope, {
        id, revision: apply || edit.localOnly ? 0 : edit.revision, file: edit.file, location: edit.location, image: edit.image,
        imageHash: apply ? undefined : edit.imageHash,
      }, request.controller.signal);
      if (!currentRequest()) return;
      if (apply) applicationAttempt.current = undefined;
      failedLiveFile.current = undefined;
      setDrafts(current => currentRequest() && current ? { ...current, [target]: [saved, ...current[target].filter(draft => draft.id !== saved.id)] } : current);
      if (apply) {
        setMode(target);
        setEdit(editSaved({ ...saved, image: saved.image ?? edit.image }));
      } else {
        setEdit(current => {
          if (!currentRequest() || current?.id !== edit.id || current.revision !== edit.revision) return current;
          const changed = current.file !== edit.file || current.location !== edit.location || current.imageHash !== edit.imageHash;
          return { ...current, revision: saved.revision, savedAt: saved.savedAt, localOnly: undefined,
            image: current.image ?? saved.image, imageHash: current.imageHash === edit.imageHash ? saved.imageHash : current.imageHash,
            dirty: changed, liveDirty: changed && current.liveDirty };
        });
      }
      if (reason === 'manual') notify(apply ? `已套用到「${eventName}」，可以单独调整和发布这场活动的地图。` : `版本 ${saved.revision} 已保存到云端。`);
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

  const saved = drafts?.[mode].find(draft => draft.id === edit?.id);
  const cloudVenue = edit?.location && venues?.some(venue => venue.id === edit.location?.venueId);
  const isPublished = Boolean(edit && published && !dirty && published.draftId === edit.id && published.revision === edit.revision);
  const canPublish = Boolean(mode === 'activity' && !fileValidationError && !locked && saved && !saved.localOnly && !imageUnavailable && edit?.file.cells.length && cloudVenue && cloudScopes.activity && eventId);

  async function publish() {
    if (!canPublish || !edit?.location || !cloudScopes.activity || !eventId || publishInFlight.current) return;
    publishInFlight.current = true;
    const request = { owner: operationScope, controller: new AbortController() };
    mutationRequest.current = request;
    const currentRequest = () => !request.controller.signal.aborted && latestOperationScope.current === request.owner && mutationRequest.current === request;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const publicationId = await reserveCloudMapPublication(client, cloudScopes.activity, edit.id, edit.revision, request.controller.signal);
      if (!currentRequest()) return;
      const result = await publishEventMap(client, { teamId, eventId, operationId: publicationId, location: edit.location, file: edit.file, image: edit.image, expectedUserId: userId }, request.controller.signal);
      if (!currentRequest()) return;
      setPublished({ draftId: edit.id, revision: edit.revision, mapId: result.id });
      setDialog(null);
      notify(`已发布「${edit.location.venueName} · ${edit.location.hallName}」，共 ${result.booth_count} 个摊位。`);
      onPublish(eventId, result.id);
    } catch (cause) { if (currentRequest()) setError(cause instanceof Error ? cause.message : '发布结果暂未确认。请重试发布同一份草稿。'); }
    finally { if (currentRequest()) { publishInFlight.current = false; setBusy(false); } }
  }

  function duplicate() {
    if (!edit || locked || imageUnavailable) return;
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
    setEdit({ ...edit, file: version.file, location: version.location, image: version.image, imageHash: version.imageHash, dirty: true });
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
    setEdit(null);
    setLoadWarning('');
    setError('');
    setNotice('');
    setLoadAttempt(attempt => attempt + 1);
  }

  const background = edit?.file.background;
  const previewUrl = imageBlob && imagePreview?.blob === imageBlob ? imagePreview.url : undefined;
  const selectors = { scope, venues, halls, allowLocalVenue };
  const switchableTemplates = drafts && (eventId ? ['template', 'activity'] as const : ['template'] as const).flatMap(target => drafts[target].map(draft => ({
    id: draft.id, name: draft.file.name, target, draft,
    detail: [target === 'activity' ? '本场活动' : '模板', draftLocation(draft), draft.localOnly ? '待同步' : undefined].filter(Boolean).join(' · '),
  })));
  const members = [
    ...collaboration.activeEditors.map(member => ({ id: `active-${member.id}`, name: member.name, status: 'editing' as const, detail: member.sessionCount && member.sessionCount > 1 ? `${member.sessionCount} 个编辑标签页` : undefined })),
    ...collaboration.previousEditors.map(member => ({ id: `past-${member.id}`, name: member.name, status: 'previous' as const, detail: member.lastEditedAt ? new Date(member.lastEditedAt).toLocaleString('zh-CN') : undefined })),
  ];
  const publishHint = mode === 'template' ? '保存模板后，先从主菜单套用到本场活动。' : imageUnavailable ? '待云端底图加载后即可发布。' : !cloudVenue ? '请选择团队的云端会场及其展厅。' : '添加摊位并保存活动草稿后即可发布。';
  const syncWarning = loadWarning && <div className="map-draft-sync-warning" role="status">
    <span>{loadWarning}</span><button type="button" className="text-button" disabled={locked} onClick={retryCloudRead}>重试读取与同步</button>
  </div>;
  const workspace = workspaceOpen && createPortal(<div className="map-editor-page-root" onKeyDown={blankShortcut}>
    <MapWorkspaceShell title={edit?.file.name ?? '地图模板'} subtitle={draftLocation(edit) ?? (edit ? '未设置会场与展厅' : 'STALLRUN · 地图工作区')}
      mainMenuOpen={mainMenuOpen} onMainMenuOpenChange={setMainMenuOpen}
      templates={switchableTemplates ?? []} currentTemplateId={edit?.id}
      onSwitchTemplate={id => {
        if (locked) return;
        const entry = switchableTemplates?.find(row => row.id === id);
        if (entry) { setMode(entry.target); openDraft(entry.draft); }
      }}
      canRename={Boolean(edit && !busy && !syncing && !editingCell)} onRenameTemplate={name => {
        if (edit && !busy && !syncing && !editingCell && name.trim() && name.trim() !== edit.file.name) {
          setEdit({ ...edit, file: { ...edit.file, name: name.trim() }, dirty: true });
        }
      }}
      onUploadBackground={() => newTemplateDialog('image')} onCreateBlank={() => newTemplateDialog('blank')}
      onClose={() => { if (!locked) onWorkspaceChange(false); }} onSave={() => void persist(false)}
      autoSave={mode === 'template' && edit ? autoSave : undefined} onToggleAutoSave={mode === 'template' && edit ? toggleAutoSave : undefined}
      onPublish={() => {
        if (isPublished && published && eventId && teamId) window.location.hash = eventFieldHash({ teamId, eventId, mapId: published.mapId });
        else if (canPublish) { setError(''); setDialog('publish'); }
      }}
      onDuplicate={edit && !imageUnavailable ? duplicate : undefined} onReplaceBackground={edit && !editingCell ? () => chooseImage('replace') : undefined}
      onImport={chooseImport} onExport={edit ? withImage => void exportFile(withImage) : undefined} hasBackgroundImage={Boolean(edit?.image)}
      onApply={mode === 'template' && edit?.file.cells.length && eventId && !locked && !edit.localOnly && !imageUnavailable ? () => void persist(true) : undefined}
      onShowVersions={saved ? () => void showVersions() : undefined}
      onDiscard={dirty && !editingCell ? () => {
        if (autosaveBlocked.current) { retryCloudRead(); return; }
        const previousLocation = location;
        openDraft(saved);
        if (!saved) setLocation(previousLocation);
      } : undefined}
      canSave={Boolean(drafts && edit && !fileValidationError && !busy && !syncing && !editingCell && (dirty || edit.localOnly))} canPublish={canPublish || isPublished}
      publishHint={publishHint} publishLabel={isPublished ? '现场演练' : undefined} navigationLocked={locked} busy={busy || syncing}
      savedLabel={edit ? (saveInFlight.current ? '保存中…' : dirty ? '未保存' : edit.localOnly ? '待同步' : `已保存 · 版本 ${edit.revision}`) : undefined}
      notice={notice} noticeId={noticeId} error={fileValidationError || error} members={members}
      zoom={{ percent: Math.round(zoom * 100), onIn: () => setZoom(value => Math.min(4, Math.round((value + .25) * 100) / 100)),
        onOut: () => setZoom(value => Math.max(.25, Math.round((value - .25) * 100) / 100)), onFit: fitCanvas }}
      tools={{ items: tools.map(({ id, label, Icon }) => ({ id, label, shortcut: mapEditorToolShortcuts[id],
        icon: id === 'select' && tool === 'range' ? <Scan size={20} /> : <Icon size={20} />, active: tool === id || (id === 'select' && tool === 'range') || (id === 'draw' && tool === 'matrix'), disabled: busy || !edit,
        onClick: () => chooseTool(id, id === 'draw'),
        popup: id === 'draw' ? <MapDrawPreset client={client} userId={userId} value={drawPreset} onChange={setDrawPreset} onOpenMatrix={openMatrix} prefixes={[...new Set(edit?.file.cells.map(cell => cell.prefix).filter(Boolean) ?? [])]} /> : undefined,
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
        {(dialog === 'blank' || dialog === 'image' || dialog === 'location') && <WorkspaceDialog title={dialog === 'location' ? '会场与展厅' : dialog === 'blank' ? '新建空白地图模板' : '上传底图并新建模板'} busy={busy} onClose={() => setDialog(null)}>
          {dialog !== 'location' && <label className="map-workspace-name-field">模板名称<input maxLength={200} value={createName} onChange={event => setCreateName(event.currentTarget.value)} placeholder="默认使用展厅名称" /></label>}
          <TemplateVenuePicker {...selectors} value={createLocation} onChange={setCreateLocation} disabled={busy} />
          {locationError && <p className="event-map-note">暂时无法读取云端展厅，可继续使用本浏览器的展厅。</p>}
          {error && <p className="environment-error" role="alert">{error}</p>}
          {dialog === 'image' && <input type="file" accept="image/png,image/jpeg,image/webp" ref={newImageInput} hidden onChange={event => void attachImage(event)} />}
          <button type="button" className="primary" disabled={busy || (dialog === 'location' && !createLocation)} onClick={() => {
            if (dialog === 'location') applyLocation();
            else if (dialog === 'image') chooseImage('new-template');
            else newMap('template', createLocation, createName);
          }}>{dialog === 'location' ? '应用展厅' : dialog === 'image' ? '选择图片' : '添加空白底图'}</button>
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
        {dialog === 'publish' && <WorkspaceDialog title="发布活动地图" busy={busy} onClose={() => setDialog(null)}>
          <p>将「{draftLocation(edit)}」发布到「{eventName}」。每场活动的每个展厅可发布一份固定快照。{edit?.image ? '底图会一并发布。' : '此地图使用白色底图。'}</p>
          {error && <p className="environment-error" role="alert">{error}</p>}
          <button type="button" className="primary" disabled={!canPublish} onClick={() => void publish()}>{busy ? '正在发布…' : '确认发布'}</button>
        </WorkspaceDialog>}
      </>}>
      {edit ? <MapTemplateEditor key={edit.id} value={edit.file} disabled={busy} workspace tool={tool} onToolChange={editorToolChange} drawPreset={drawPreset} drawRequest={drawRequest} matrixRequest={matrixRequest} registerActionGuard={registerActionGuard} zoom={zoom} onZoomChange={setZoom} fitKey={fitKey} historyRevision={historyRevision}
        background={background && { width: background.width, height: background.height, opacity: background.opacity, url: previewUrl }}
        backgroundControls={<div className="map-workspace-background-controls">
          <button type="button" className="secondary" disabled={busy || syncing || editingCell} onClick={() => {
            setCreateLocation(location); setError(''); setDialog('location');
          }}>设置会场与展厅</button>
          <button type="button" className="secondary" disabled={busy || syncing || editingCell} onClick={() => chooseImage('replace')}>{edit.image ? '更换底图' : '上传底图'}</button>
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

  return <>
    <details className="panel map-draft-panel" open={opened} onToggle={event => setOpened(event.currentTarget.open)} onKeyDown={blankShortcut}>
      <summary>地图模板与活动草稿</summary>
      <div className="map-draft-workbench">
        {drafts && <>
          <p className="event-map-note">上传底图或从空白底图开始，进入独立地图编辑器。草稿和底图保存后可在其他浏览器用同一账号继续编辑。</p>
          {eventId && <div className="map-draft-actions" aria-label="编辑目标">
            <button type="button" className="secondary" aria-pressed={mode === 'template'} disabled={entryDisabled || locked} onClick={() => switchMode('template')}>模板制作</button>
            <button type="button" className="secondary" aria-pressed={mode === 'activity'} disabled={entryDisabled || locked} onClick={() => switchMode('activity')}>本场活动草稿</button>
          </div>}
          <TemplateVenuePicker {...selectors} value={location} onChange={chooseLocation} disabled={Boolean(entryDisabled || locked)} />
          {locationError && <p className="event-map-note">暂时无法读取云端展厅，可继续使用本浏览器的展厅。</p>}
          {drafts[mode].length > 0 && <div className="environment-workspace-picker map-draft-picker">
            <label>已保存草稿<select value={saved?.id ?? ''} disabled={entryDisabled || locked} onChange={event => openDraft(drafts[mode].find(draft => draft.id === event.target.value))}>
              <option value="" disabled>选择已保存草稿</option>
              {drafts[mode].map(draft => <option key={draft.id} value={draft.id}>{[draftLocation(draft), draft.file.name].filter(Boolean).join(' · ')}</option>)}
            </select></label>
          </div>}
          <div className="map-draft-actions">
            {edit && <button type="button" className="primary" disabled={entryDisabled || locked} onClick={() => onWorkspaceChange(true)}>打开地图编辑器</button>}
            <button type="button" className="secondary" disabled={entryDisabled || locked} onClick={() => chooseImage('new')}>上传底图</button>
            <button type="button" className="secondary" disabled={entryDisabled || locked} aria-keyshortcuts="Shift+N" title="Shift+N" onClick={() => newMap(mode, location)}>添加空白底图</button>
            {[false, true].map(withImage => <button key={String(withImage)} type="button" className="secondary" disabled={entryDisabled || locked} onClick={() => chooseImport(withImage)}>导入（{withImage ? '带底图' : '无底图'}）</button>)}
          </div>
        </>}
        {started && !drafts && !error && !loadWarning && <p className="environment-loading" role="status">正在读取云端地图草稿…</p>}
        {syncWarning}
        {error && <p className="environment-error" role="alert">{error}</p>}
      </div>
    </details>
    <input type="file" accept=".json,application/json" ref={templateInput} hidden onChange={event => void importFile(event)} />
    <input type="file" accept="image/png,image/jpeg,image/webp" ref={imageInput} hidden onChange={event => void attachImage(event)} />
    {workspace}
  </>;
}
