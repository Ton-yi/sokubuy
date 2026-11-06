import { useEffect, useId, useRef, useState, type ChangeEvent, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Hand, LayoutGrid, MapPlus, MousePointer2, Plus, Settings2 } from 'lucide-react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { MAP_TEMPLATE_FILE_FORMAT, type MapTemplateFile } from '../domain/map-template-file.ts';
import { eventFieldHash, loadTemplateHalls, publishEventMap, type HallRow } from '../lib/event-maps.ts';
import type { Venue } from '../lib/venues.ts';
import { operationId } from '../lib/id.ts';
import { readMapDrafts, readMapDraftVersions, reserveMapPublication, saveMapDraft, type MapDraft, type MapDraftVersion } from '../lib/map-drafts.ts';
import { createTemplateDownload, readTemplateImage, readTemplateImport, type TemplateImage } from '../lib/map-template-package.ts';
import { useMapWorkspaceCollaboration } from '../lib/map-workspace-collaboration.ts';
import MapTemplateEditor, { type MapEditorTool } from './MapTemplateEditor.tsx';
import MapWorkspaceShell from './MapWorkspaceShell.tsx';
import TemplateVenuePicker, { type TemplateLocation } from './TemplateVenuePicker.tsx';
import './map-draft-workbench.css';

type Target = 'template' | 'activity';
type Drafts = Record<Target, MapDraft[]>;
type Edit = Omit<MapDraft, 'scope'> & { dirty: boolean };
type CreateMode = 'blank' | 'image';
type Props = {
  scope: string;
  eventId?: string;
  eventName?: string;
  client?: SupabaseClient;
  teamId?: string;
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
const tools = [
  { id: 'select', label: '选择与调整', Icon: MousePointer2 }, { id: 'pan', label: '平移画布', Icon: Hand },
  { id: 'draw', label: '在画布上画格子', Icon: MapPlus }, { id: 'add', label: '添加单个格子', Icon: Plus },
  { id: 'batch', label: '批量摊位', Icon: LayoutGrid }, { id: 'settings', label: '地图与编号设置', Icon: Settings2 },
] satisfies { id: MapEditorTool; label: string; Icon: typeof Hand }[];

function editSaved(draft: MapDraft | undefined): Edit | null {
  if (!draft) return null;
  const { id, file, revision, location, image } = draft;
  return { id, file, revision, location, image, dirty: false };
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

export default function MapDraftWorkbench({ scope, eventId, eventName, client, teamId, venues, allowLocalVenue,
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
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [dialog, setDialog] = useState<CreateMode | 'publish' | 'versions' | 'location' | null>(null);
  const [createLocation, setCreateLocation] = useState<TemplateLocation | null>(null);
  const [createName, setCreateName] = useState('');
  const [versions, setVersions] = useState<MapDraftVersion[]>();
  const [versionError, setVersionError] = useState('');
  const [tool, setTool] = useState<MapEditorTool>('select');
  const [zoom, setZoom] = useState(1);
  const [fitKey, setFitKey] = useState(0);
  const [published, setPublished] = useState<{ draftId: string; revision: number; mapId: string }>();
  const publishInFlight = useRef(false);
  const templateInput = useRef<HTMLInputElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const newImageInput = useRef<HTMLInputElement>(null);
  const includeImage = useRef(false);
  const imageAction = useRef<'new' | 'replace' | 'new-template'>('new');
  const templateScope = `${scope}:template`;
  const activityScope = eventId ? `${scope}:event:${eventId}` : null;
  const currentScope = mode === 'activity' ? activityScope ?? templateScope : templateScope;
  const cursorKey = `stallrun.map-editor:${activityScope ?? templateScope}`;
  const imageBlob = edit?.image?.blob;
  const [imagePreview, setImagePreview] = useState<{ blob: Blob; url: string }>();
  const started = opened || workspaceOpen;
  const collaboration = useMapWorkspaceCollaboration({ scope: currentScope, draftId: edit?.id, enabled: workspaceOpen });

  useEffect(() => {
    onOpenChange(started);
    return () => onOpenChange(false);
  }, [started, onOpenChange]);
  useEffect(() => { if (workspaceOpen) setOpened(true); }, [workspaceOpen]);

  useEffect(() => {
    if (!started) return;
    let active = true;
    void Promise.all([readMapDrafts(templateScope), activityScope ? readMapDrafts(activityScope) : []]).then(([template, activity]) => {
      if (!active) return;
      const all = { template, activity };
      let cursor = '';
      try { cursor = window.sessionStorage.getItem(cursorKey) ?? ''; } catch { /* Selection is optional. */ }
      const rememberedMode = cursor.startsWith('activity:') ? 'activity' : 'template';
      const remembered = all[rememberedMode].find(draft => `${rememberedMode}:${draft.id}` === cursor);
      const target = remembered ? rememberedMode : template.length || !activity.length ? 'template' : 'activity';
      const draft = remembered ?? all[target][0];
      setDrafts(all);
      setMode(target);
      setEdit(editSaved(draft));
      setLocation(draft?.location ?? null);
      setError('');
    }).catch(() => {
      if (active) setError('暂时无法读取此浏览器中的地图草稿，请刷新页面后重试。');
    });
    return () => { active = false; };
  }, [started, templateScope, activityScope, cursorKey]);

  useEffect(() => {
    if (!started || !client || !teamId) return;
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

  const dirty = Boolean(edit?.dirty);
  const locked = busy || dirty || editingCell;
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
    try { window.sessionStorage.setItem(cursorKey, `${mode}:${edit.id}`); } catch { /* The draft itself is already stored in IndexedDB. */ }
  }, [cursorKey, edit?.id, edit?.revision, mode, workspaceOpen]);

  function fitCanvas() {
    setZoom(1);
    setFitKey(key => key + 1);
  }

  function openDraft(draft: MapDraft | undefined) {
    setDialog(null);
    setEdit(editSaved(draft));
    setLocation(draft?.location ?? null);
    setError('');
    setNotice('');
    setTool('select');
    fitCanvas();
  }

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
    setNotice(image ? '已载入底图，可以开始配置摊位。' : '已添加空白底图，可以开始配置摊位。');
    setTool('select');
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
      (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]')) || !drafts || locked || dialog) return;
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
      setNotice(imported.image ? '已导入模板和底图，可核对图上的摊位。' : '已导入模板，可继续编辑或选择底图。');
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
    if (!file || busy || editingCell || (action !== 'replace' && locked) || (action === 'replace' && !edit)) return;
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
      setEdit({ ...edit, file: { ...edit.file, background }, image, dirty: true });
      setNotice(edit.file.cells.length ? '已更换底图并保留格子，请核对它们在新底图上的位置。' : '已载入底图，可以开始配置摊位。');
      fitCanvas();
    } catch (cause) { setError(cause instanceof Error ? cause.message : '底图暂时无法读取。'); }
    finally { setBusy(false); }
  }

  async function exportFile(withImage: boolean) {
    if (!edit || busy || (withImage && !edit.image)) return;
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

  async function persist(apply: boolean) {
    if (!edit || busy || editingCell || !drafts) return;
    const target = apply ? 'activity' : mode;
    const targetScope = target === 'template' ? templateScope : activityScope;
    if (!targetScope) return;
    setBusy(true);
    setError('');
    setNotice('');
    const { id, revision, file, location: mapLocation, image } = apply ? newEdit(edit.file, edit.location, edit.image) : edit;
    try {
      const saved = await saveMapDraft(targetScope, id, revision, file, { location: mapLocation, image });
      setDrafts(current => current && { ...current, [target]: [saved, ...current[target].filter(draft => draft.id !== saved.id)] });
      setMode(target);
      setEdit(editSaved(saved));
      setNotice(apply ? `已套用到「${eventName}」，可以单独调整和发布这场活动的地图。` : `已保存版本 ${saved.revision} 到此浏览器。`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : '草稿暂时无法保存。'); }
    finally { setBusy(false); }
  }

  const saved = drafts?.[mode].find(draft => draft.id === edit?.id);
  const cloudVenue = edit?.location && venues?.some(venue => venue.id === edit.location?.venueId);
  const isPublished = Boolean(edit && published && !dirty && published.draftId === edit.id && published.revision === edit.revision);
  const canPublish = Boolean(mode === 'activity' && !locked && saved && edit?.file.cells.length && cloudVenue && client && teamId && activityScope && eventId);

  async function publish() {
    if (!canPublish || !edit?.location || !activityScope || !eventId || !teamId || !client || publishInFlight.current) return;
    publishInFlight.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const publicationId = await reserveMapPublication(activityScope, edit.id, edit.revision);
      const result = await publishEventMap(client, { teamId, eventId, operationId: publicationId, location: edit.location, file: edit.file, image: edit.image });
      setPublished({ draftId: edit.id, revision: edit.revision, mapId: result.id });
      setDialog(null);
      setNotice(`已发布「${edit.location.venueName} · ${edit.location.hallName}」，共 ${result.booth_count} 个摊位。`);
      onPublish(eventId, result.id);
    } catch (cause) { setError(cause instanceof Error ? cause.message : '发布结果暂未确认。请重试发布同一份草稿。'); }
    finally { publishInFlight.current = false; setBusy(false); }
  }

  function duplicate() {
    if (!edit || locked) return;
    const name = [...edit.file.name].slice(0, 194).join('');
    setEdit(newEdit({ ...edit.file, name: `${name}（副本）` }, edit.location, edit.image));
    setNotice('已复制当前模板和底图，请保存副本。');
    setError('');
  }

  async function showVersions() {
    if (!saved || busy || editingCell) return;
    setVersions(undefined);
    setVersionError('');
    setDialog('versions');
    try { setVersions(await readMapDraftVersions(currentScope, saved.id)); }
    catch { setVersionError('暂时无法读取此模板的版本记录。'); }
  }

  function restoreVersion(version: MapDraftVersion) {
    if (!edit || locked || version.id !== edit.id || version.revision >= edit.revision) return;
    setEdit({ ...edit, file: version.file, location: version.location, image: version.image, dirty: true });
    setLocation(version.location ?? null);
    setDialog(null);
    setNotice(`已载入版本 ${version.revision}。保存后将建立新版本。`);
    setError('');
    fitCanvas();
  }

  function chooseImport(withImage: boolean) {
    includeImage.current = withImage;
    templateInput.current?.click();
  }

  const background = edit?.file.background;
  const previewUrl = imageBlob && imagePreview?.blob === imageBlob ? imagePreview.url : undefined;
  const selectors = { scope, venues, halls, allowLocalVenue };
  const switchableTemplates = drafts && (eventId ? ['template', 'activity'] as const : ['template'] as const).flatMap(target => drafts[target].map(draft => ({
    id: draft.id, name: draft.file.name, target, draft,
    detail: [target === 'activity' ? '本场活动' : '模板', draftLocation(draft)].filter(Boolean).join(' · '),
  })));
  const members = [
    ...collaboration.activeEditors.map(member => ({ id: `active-${member.id}`, name: member.name, status: 'editing' as const, detail: member.sessionCount && member.sessionCount > 1 ? `${member.sessionCount} 个编辑标签页` : undefined })),
    ...collaboration.previousEditors.map(member => ({ id: `past-${member.id}`, name: member.name, status: 'previous' as const, detail: member.lastEditedAt ? new Date(member.lastEditedAt).toLocaleString('zh-CN') : undefined })),
  ];
  const publishHint = mode === 'template' ? '保存模板后，先从主菜单套用到本场活动。' : !cloudVenue ? '请选择团队的云端会场及其展厅。' : '添加摊位并保存活动草稿后即可发布。';
  const workspace = workspaceOpen && createPortal(<div className="map-editor-page-root" onKeyDown={blankShortcut}>
    <MapWorkspaceShell title={edit?.file.name ?? '地图模板'} subtitle={draftLocation(edit) ?? (edit ? '未设置会场与展厅' : 'STALLRUN · 地图工作区')}
      templates={switchableTemplates ?? []} currentTemplateId={edit?.id}
      onSwitchTemplate={id => {
        if (locked) return;
        const entry = switchableTemplates?.find(row => row.id === id);
        if (entry) { setMode(entry.target); openDraft(entry.draft); }
      }}
      canRename={Boolean(edit && !busy && !editingCell)} onRenameTemplate={name => {
        if (edit && !busy && !editingCell && name.trim() && name.trim() !== edit.file.name) {
          setEdit({ ...edit, file: { ...edit.file, name: name.trim() }, dirty: true });
        }
      }}
      onUploadBackground={() => newTemplateDialog('image')} onCreateBlank={() => newTemplateDialog('blank')}
      onClose={() => { if (!locked) onWorkspaceChange(false); }} onSave={() => void persist(false)}
      onPublish={() => {
        if (isPublished && published && eventId && teamId) window.location.hash = eventFieldHash({ teamId, eventId, mapId: published.mapId });
        else if (canPublish) { setError(''); setDialog('publish'); }
      }}
      onDuplicate={edit ? duplicate : undefined} onReplaceBackground={edit && !editingCell ? () => chooseImage('replace') : undefined}
      onImport={chooseImport} onExport={edit ? withImage => void exportFile(withImage) : undefined} hasBackgroundImage={Boolean(edit?.image)}
      onApply={mode === 'template' && edit?.file.cells.length && eventId && !locked ? () => void persist(true) : undefined}
      onShowVersions={saved ? () => void showVersions() : undefined}
      onDiscard={dirty && !editingCell ? () => {
        const previousLocation = location;
        openDraft(saved);
        if (!saved) setLocation(previousLocation);
      } : undefined}
      canSave={Boolean(edit && !busy && !editingCell && (dirty || !edit.revision))} canPublish={canPublish || isPublished}
      publishHint={publishHint} publishLabel={isPublished ? '现场演练' : undefined} navigationLocked={locked} busy={busy}
      savedLabel={edit ? (dirty ? '未保存' : `已保存 · 版本 ${edit.revision}`) : undefined} notice={notice} error={error} members={members}
      zoom={{ percent: Math.round(zoom * 100), onIn: () => setZoom(value => Math.min(4, Math.round((value + .25) * 100) / 100)),
        onOut: () => setZoom(value => Math.max(.25, Math.round((value - .25) * 100) / 100)), onFit: fitCanvas }}
      tools={{ items: tools.map(({ id, label, Icon }) => ({ id, label, icon: <Icon size={20} />, active: tool === id, disabled: busy || !edit,
        onClick: () => setTool(id) })) }}
      overlays={<>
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
          <ul className="map-workspace-versions">{versions?.map(version => <li key={version.revision}>
            <div><strong>版本 {version.revision} · {version.file.name}</strong><small>{version.savedAt ? new Date(version.savedAt).toLocaleString('zh-CN') : '早期保存'} · {version.file.cells.length} 个格子</small></div>
            {version.revision === edit?.revision ? <span>当前已保存</span> : <button type="button" className="secondary" disabled={locked} onClick={() => restoreVersion(version)}>恢复此版本</button>}
          </li>)}</ul>
        </WorkspaceDialog>}
        {dialog === 'publish' && <WorkspaceDialog title="发布活动地图" busy={busy} onClose={() => setDialog(null)}>
          <p>将「{draftLocation(edit)}」发布到「{eventName}」。每场活动的每个展厅可发布一份固定快照。{edit?.image ? '底图会一并发布。' : '此地图使用白色底图。'}</p>
          {error && <p className="environment-error" role="alert">{error}</p>}
          <button type="button" className="primary" disabled={!canPublish} onClick={() => void publish()}>{busy ? '正在发布…' : '确认发布'}</button>
        </WorkspaceDialog>}
      </>}>
      {edit ? <MapTemplateEditor key={edit.id} value={edit.file} disabled={busy} workspace tool={tool} onToolChange={setTool} zoom={zoom} fitKey={fitKey}
        background={background && { width: background.width, height: background.height, opacity: background.opacity, url: previewUrl }}
        backgroundControls={<div className="map-workspace-background-controls">
          <button type="button" className="secondary" disabled={busy || editingCell} onClick={() => {
            setCreateLocation(location); setError(''); setDialog('location');
          }}>设置会场与展厅</button>
          <button type="button" className="secondary" disabled={busy || editingCell} onClick={() => chooseImage('replace')}>{edit.image ? '更换底图' : '上传底图'}</button>
          {edit.image && background && <label>底图透明度 <output>{Math.round(background.opacity * 100)}%</output>
            <input type="range" min={0} max={100} value={Math.round(background.opacity * 100)} disabled={busy || editingCell} onChange={event => {
              setEdit({ ...edit, file: { ...edit.file, background: { ...background, opacity: Number(event.currentTarget.value) / 100 } }, dirty: true });
            }} />
          </label>}
        </div>}
        onChange={file => setEdit(current => current && { ...current, file, dirty: true })} onCellEditChange={setEditingCell} /> :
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
          <p className="event-map-note">上传底图或从空白底图开始，进入独立地图编辑器。草稿保存在此浏览器。</p>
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
        {started && !drafts && !error && <p className="environment-loading" role="status">正在读取地图草稿…</p>}
        {error && <p className="environment-error" role="alert">{error}</p>}
      </div>
    </details>
    <input type="file" accept=".json,application/json" ref={templateInput} hidden onChange={event => void importFile(event)} />
    <input type="file" accept="image/png,image/jpeg,image/webp" ref={imageInput} hidden onChange={event => void attachImage(event)} />
    {workspace}
  </>;
}
