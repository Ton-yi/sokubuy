import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { MAP_TEMPLATE_FILE_FORMAT, type MapTemplateFile } from '../domain/map-template-file.ts';
import { eventFieldHash, loadTemplateHalls, publishEventMap, type HallRow } from '../lib/event-maps.ts';
import type { Venue } from '../lib/venues.ts';
import { operationId } from '../lib/id.ts';
import { readMapDrafts, reserveMapPublication, saveMapDraft, type MapDraft } from '../lib/map-drafts.ts';
import { createTemplateDownload, readTemplateImage, readTemplateImport, type TemplateImage } from '../lib/map-template-package.ts';
import MapTemplateEditor from './MapTemplateEditor.tsx';
import TemplateVenuePicker, { type TemplateLocation } from './TemplateVenuePicker.tsx';
import './map-draft-workbench.css';

type Target = 'template' | 'activity';
type Drafts = Record<Target, MapDraft[]>;
type Edit = Omit<MapDraft, 'scope'> & { dirty: boolean };
type Props = {
  scope: string;
  eventId?: string;
  eventName?: string;
  client?: SupabaseClient;
  teamId?: string;
  venues?: readonly Pick<Venue, 'id' | 'name'>[];
  allowLocalVenue: boolean;
  onOpenChange: (open: boolean) => void;
  onEditLockChange?: (locked: boolean) => void;
  onPublish: (eventId: string, mapId: string) => void;
};

function editSaved(draft: MapDraft | undefined): Edit | null {
  if (!draft) return null;
  const { id, file, revision, location, image } = draft;
  return { id, file, revision, location, image, dirty: false };
}

function newEdit(file: MapTemplateFile, location?: TemplateLocation, image?: TemplateImage): Edit {
  return { id: operationId(), file, revision: 0, location, image, dirty: false };
}

export default function MapDraftWorkbench({ scope, eventId, eventName, client, teamId, venues, allowLocalVenue, onOpenChange, onEditLockChange, onPublish }: Props) {
  const [opened, setOpened] = useState(false);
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
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [published, setPublished] = useState<{ draftId: string; revision: number; mapId: string }>();
  const publishInFlight = useRef(false);
  const templateInput = useRef<HTMLInputElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const includeImage = useRef(false);
  const templateScope = `${scope}:template`;
  const activityScope = eventId ? `${scope}:event:${eventId}` : null;
  const imageBlob = edit?.image?.blob;
  const [imagePreview, setImagePreview] = useState<{ blob: Blob; url: string }>();

  useEffect(() => () => onOpenChange(false), [onOpenChange]);

  useEffect(() => {
    if (!opened) return;
    let active = true;
    void Promise.all([readMapDrafts(templateScope), activityScope ? readMapDrafts(activityScope) : []]).then(([template, activity]) => {
      if (!active) return;
      setDrafts({ template, activity });
      setEdit(editSaved(template[0]));
      setLocation(template[0]?.location ?? null);
    }).catch(() => {
      if (active) setError('暂时无法读取此浏览器中的地图草稿，请刷新页面后重试。');
    });
    return () => { active = false; };
  }, [opened, templateScope, activityScope]);

  useEffect(() => {
    if (!opened || !client || !teamId) return;
    const request = new AbortController();
    void loadTemplateHalls(client, teamId, request.signal).then(result => {
      if (!request.signal.aborted) setHalls(result);
    }).catch(() => {
      if (!request.signal.aborted) setLocationError(true);
    });
    return () => request.abort();
  }, [opened, client, teamId]);

  useEffect(() => {
    if (!imageBlob) return;
    const url = URL.createObjectURL(imageBlob);
    setImagePreview({ blob: imageBlob, url });
    return () => URL.revokeObjectURL(url);
  }, [imageBlob]);

  const dirty = Boolean(edit?.dirty);
  useEffect(() => {
    if (!dirty && !editingCell) return;
    function beforeUnload(event: BeforeUnloadEvent) { event.preventDefault(); event.returnValue = ''; }
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [dirty, editingCell]);
  const locked = busy || dirty || editingCell;
  useEffect(() => {
    onEditLockChange?.(locked);
    return () => onEditLockChange?.(false);
  }, [locked, onEditLockChange]);

  function openDraft(draft: MapDraft | undefined) {
    setPublishOpen(false);
    setEdit(editSaved(draft));
    setLocation(draft?.location ?? null);
    setError('');
    setNotice('');
  }

  function switchMode(next: Target) {
    if (!drafts || locked || next === mode) return;
    setMode(next);
    const draft = drafts[next][0];
    if (draft) openDraft(draft);
    else {
      setPublishOpen(false);
      setEdit(null);
      setError('');
      setNotice('');
    }
  }

  function chooseLocation(next: TemplateLocation | null) {
    setLocation(next);
    if (!edit || next?.hallId === edit.location?.hallId) return;
    if (!edit.location && next) {
      setEdit({ ...edit, location: next, dirty: true });
      setPublishOpen(false);
      return;
    }
    setEdit(editSaved(drafts?.[mode].find(draft => draft.location?.hallId === next?.hallId)));
    setPublishOpen(false);
    setError('');
    setNotice('');
  }

  async function importFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file || locked || (mode === 'template' && !location)) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const imported = await readTemplateImport(file, includeImage.current);
      setPublishOpen(false);
      setEdit({ ...newEdit(imported.template, location ?? undefined, imported.image), dirty: true });
      setNotice(imported.image ? '已导入模板和底图，可核对图上的摊位。' : '已导入模板，可继续编辑或选择底图。');
    } catch (cause) { setError(cause instanceof Error ? cause.message : '模板暂时无法导入。'); }
    finally { setBusy(false); }
  }

  async function attachImage(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file || !edit || busy || editingCell) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const image = await readTemplateImage(file);
      const background = { name: image.name, width: image.width, height: image.height, opacity: edit.file.background?.opacity ?? 1 };
      setEdit({ ...edit, file: { ...edit.file, background }, image, dirty: true });
      setNotice(edit.file.cells.length ? '已载入底图，请在画布上核对格子位置。' : '已载入底图，可在图上绘制摊位。');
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
      link.href = url;
      const name = edit.file.name.trim().replace(/[\\/:*?"<>|]/g, '-').slice(0, 100);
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
    const { id, revision, file, location: draftLocation, image } = apply ? newEdit(edit.file, edit.location, edit.image) : edit;
    try {
      const saved = await saveMapDraft(targetScope, id, revision, file, { location: draftLocation, image });
      setDrafts(current => current && { ...current, [target]: [saved, ...current[target].filter(draft => draft.id !== saved.id)] });
      setMode(target);
      setEdit(editSaved(saved));
      setNotice(apply ? `已套用到「${eventName}」，可单独调整这场活动的摊位。` : '已保存到此浏览器。');
    } catch (cause) { setError(cause instanceof Error ? cause.message : '草稿暂时无法保存。'); }
    finally { setBusy(false); }
  }

  const saved = drafts?.[mode].find(draft => draft.id === edit?.id);
  const cloudVenue = edit?.location && venues?.some(venue => venue.id === edit.location?.venueId);
  const isPublished = !dirty && published?.draftId === edit?.id && published?.revision === edit?.revision;
  const canPublish = Boolean(!locked && saved && edit?.file.cells.length && cloudVenue && client && teamId && activityScope && eventId);

  async function publish() {
    if (!canPublish || !edit?.location || !activityScope || !eventId || !teamId || !client || publishInFlight.current) return;
    publishInFlight.current = true;
    setBusy(true);
    setPublishing(true);
    setError('');
    setNotice('');
    try {
      const operationId = await reserveMapPublication(activityScope, edit.id, edit.revision);
      const result = await publishEventMap(client, { teamId, eventId, operationId, location: edit.location, file: edit.file, image: edit.image });
      setPublished({ draftId: edit.id, revision: edit.revision, mapId: result.id });
      setPublishOpen(false);
      setNotice(`已发布「${edit.location.venueName} · ${edit.location.hallName}」的地图，共 ${result.booth_count} 个摊位。`);
      onPublish(eventId, result.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '发布结果暂未确认。请重试发布同一份草稿。');
    } finally {
      publishInFlight.current = false;
      setPublishing(false);
      setBusy(false);
    }
  }

  const canImport = mode === 'activity' || Boolean(location);
  const background = edit?.file.background;
  const previewUrl = imageBlob && imagePreview?.blob === imageBlob ? imagePreview.url : undefined;
  return <details className="panel map-draft-panel" onToggle={event => {
    const open = event.currentTarget.open;
    onOpenChange(open);
    if (open) setOpened(true);
  }}>
    <summary>地图模板与活动草稿</summary>
    <div className="map-draft-workbench">
      {eventId && <div className="map-draft-actions" aria-label="编辑目标">
        <button type="button" className="secondary" aria-pressed={mode === 'template'} disabled={!drafts || locked} onClick={() => switchMode('template')}>模板制作</button>
        <button type="button" className="secondary" aria-pressed={mode === 'activity'} disabled={!drafts || locked} onClick={() => switchMode('activity')}>本场活动草稿</button>
      </div>}
      {drafts && <>
        <p className="event-map-note">{mode === 'template' ? '选择会场和展厅，新建地图模板后上传底图。' : '导入模板可为本场活动保留独立副本。'} 地图草稿与上传的底图保存在此浏览器。</p>
        <TemplateVenuePicker scope={scope} value={location} onChange={chooseLocation} disabled={locked} venues={venues} halls={halls} allowLocalVenue={allowLocalVenue} />
        {locationError && <p className="event-map-note">暂时无法读取云端展厅，可继续使用本浏览器的展厅。</p>}
        {drafts[mode].length > 0 && <div className="environment-workspace-picker map-draft-picker">
          <label>已保存草稿<select value={saved?.id ?? ''} disabled={locked} onChange={event => openDraft(drafts[mode].find(draft => draft.id === event.target.value))}>
            <option value="" disabled>选择已保存草稿</option>
            {drafts[mode].map(draft => <option key={draft.id} value={draft.id}>{draft.location ? `${draft.location.venueName} · ${draft.location.hallName} · ` : ''}{draft.file.name}</option>)}
          </select></label>
        </div>}
        <div className="map-draft-actions">
          {mode === 'template' && <button type="button" className="secondary" disabled={locked || !location} onClick={() => {
            if (!location) return;
            setEdit(newEdit({ format: MAP_TEMPLATE_FILE_FORMAT, name: `${location.hallName}摊位模板`, numbering: { format: 'hyphenated', numberWidth: 2 }, cells: [] }, location));
            setError(''); setNotice('');
          }}>新建地图模板</button>}
          {[false, true].map(withImage => <button key={String(withImage)} type="button" className="secondary" disabled={locked || !canImport} onClick={() => {
            includeImage.current = withImage;
            templateInput.current?.click();
          }}>导入（{withImage ? '带底图' : '无底图'}）</button>)}
          <input type="file" accept=".json,application/json" ref={templateInput} hidden onChange={event => void importFile(event)} />
        </div>
        {edit ? <>
          <fieldset className="map-draft-fields" disabled={busy}>
            <div className="map-draft-background">
              <button type="button" className="secondary" disabled={editingCell} onClick={() => imageInput.current?.click()}>{edit.image ? '更换底图' : '上传底图'}</button>
              <input type="file" accept="image/png,image/jpeg,image/webp" ref={imageInput} hidden onChange={event => void attachImage(event)} />
              {background && <span className="event-map-note">{background.name}{edit.image ? '' : ' · 可上传原图恢复底图'}</span>}
              {edit.image && background && <label>底图透明度 <output>{Math.round(background.opacity * 100)}%</output>
                <input type="range" min={0} max={100} value={Math.round(background.opacity * 100)} disabled={editingCell} onChange={event => {
                  setEdit({ ...edit, file: { ...edit.file, background: { ...background, opacity: Number(event.currentTarget.value) / 100 } }, dirty: true });
                }} />
              </label>}
            </div>
            <MapTemplateEditor key={edit.id} value={edit.file} disabled={busy}
              background={background && { width: background.width, height: background.height, opacity: background.opacity, url: previewUrl }}
              onChange={file => setEdit({ ...edit, file, dirty: true })} onCellEditChange={setEditingCell} />
          </fieldset>
          <div className="map-draft-actions">
            <button type="button" className="primary" disabled={busy || editingCell || (!dirty && edit.revision > 0)} onClick={() => void persist(false)}>保存草稿</button>
            <button type="button" className="secondary" disabled={busy || editingCell} onClick={() => void exportFile(false)}>导出（无底图）</button>
            <button type="button" className="secondary" disabled={busy || editingCell || !edit.image} onClick={() => void exportFile(true)}>导出（带底图）</button>
            {mode === 'template' && eventId && <button type="button" className="secondary" disabled={locked || !edit.file.cells.length} onClick={() => void persist(true)}>套用到本场活动</button>}
            {dirty && <button type="button" className="text-button" disabled={busy || editingCell} onClick={() => {
              openDraft(saved);
              if (!saved) setLocation(location);
            }}>放弃未保存修改</button>}
          </div>
          {mode === 'activity' && eventId && teamId && <div className="map-publication">
            {isPublished && published ? <a className="primary" href={eventFieldHash({ teamId, eventId, mapId: published.mapId })}>进入现场演练</a> : <>
              <button type="button" className="secondary" aria-expanded={publishOpen} disabled={!canPublish}
                onClick={() => setPublishOpen(value => !value)}>发布活动地图</button>
              {!canPublish && !publishing && <p className="event-map-note">{!cloudVenue ? '请选择团队的云端会场及其展厅。' : '请至少添加一个摊位并保存活动草稿。'}</p>}
              {publishOpen && <div>
                <p>将「{edit.location ? `${edit.location.venueName} · ${edit.location.hallName}` : '待选择展厅'}」发布到「{eventName}」。每场活动的每个展厅可发布一份固定快照。{edit.image ? '底图会一并发布。' : '这份快照只有摊位编辑层。'}</p>
                <div className="map-draft-actions">
                  <button type="button" className="primary" disabled={!canPublish} onClick={() => void publish()}>{publishing ? '正在发布…' : '确认发布'}</button>
                  <button type="button" className="text-button" disabled={publishing} onClick={() => setPublishOpen(false)}>收起</button>
                </div>
              </div>}
            </>}
          </div>}
        </> : <p className="event-map-note">{mode === 'template' ? '选定展厅后，可新建模板或导入已有文件。' : '导入模板或从模板制作页套用。'}</p>}
      </>}
      {opened && !drafts && !error && <p className="environment-loading" role="status">正在读取地图草稿…</p>}
      {error && <p className="environment-error" role="alert">{error}</p>}
      {notice && <p className="environment-message" role="status">{notice}</p>}
    </div>
  </details>;
}
