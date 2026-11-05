import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { MAP_TEMPLATE_FILE_FORMAT, parseMapTemplateFile, serializeMapTemplateFile, type MapTemplateFile } from '../domain/map-template-file.ts';
import { operationId } from '../lib/id.ts';
import { readMapDrafts, saveMapDraft, type MapDraft } from '../lib/map-drafts.ts';
import MapTemplateEditor from './MapTemplateEditor.tsx';
import './map-draft-workbench.css';

type Target = 'template' | 'activity';
type Drafts = Record<Target, MapDraft[]>;
type Edit = { id: string; file: MapTemplateFile; revision: number; dirty: boolean };
type Props = { scope: string; eventId: string; eventName: string; onOpenChange: (open: boolean) => void };
const maxFileBytes = 2 * 1024 * 1024;

const newTemplate = (): MapTemplateFile => ({
  format: MAP_TEMPLATE_FILE_FORMAT, name: '未命名地图模板', numbering: { format: 'hyphenated', numberWidth: 2 }, cells: [],
});

function editSaved(draft: MapDraft | undefined): Edit | null {
  return draft ? { id: draft.id, file: draft.file, revision: draft.revision, dirty: false } : null;
}

function newEdit(file: MapTemplateFile, dirty = true): Edit {
  return { id: operationId(), file, revision: 0, dirty };
}

export default function MapDraftWorkbench({ scope, eventId, eventName, onOpenChange }: Props) {
  const [opened, setOpened] = useState(false);
  const [mode, setMode] = useState<Target>('template');
  const [drafts, setDrafts] = useState<Drafts | null>(null);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [editingCell, setEditingCell] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const templateScope = `${scope}:template`;
  const activityScope = `${scope}:event:${eventId}`;

  useEffect(() => () => onOpenChange(false), [onOpenChange]);

  useEffect(() => {
    if (!opened) return;
    let active = true;
    void Promise.all([readMapDrafts(templateScope), readMapDrafts(activityScope)]).then(([template, activity]) => {
      if (!active) return;
      setDrafts({ template, activity });
      setEdit(editSaved(template[0]) ?? newEdit(newTemplate(), false));
    }).catch(() => {
      if (active) setError('暂时无法读取此浏览器中的地图草稿，请刷新页面后重试。');
    });
    return () => { active = false; };
  }, [opened, templateScope, activityScope]);

  const dirty = Boolean(edit?.dirty);
  useEffect(() => {
    if (!dirty && !editingCell) return;
    function beforeUnload(event: BeforeUnloadEvent) { event.preventDefault(); event.returnValue = ''; }
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [dirty, editingCell]);
  const locked = busy || dirty || editingCell;

  function switchMode(next: Target) {
    if (!drafts || locked) return;
    setMode(next);
    setEdit(editSaved(drafts[next][0]) ?? (next === 'template' ? newEdit(newTemplate(), false) : null));
    setError('');
    setNotice('');
  }

  async function importFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file || locked) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (file.size > maxFileBytes) throw new Error('请选择 2 MiB 以内的模板文件。');
      setEdit(newEdit(parseMapTemplateFile(await file.text())));
      setNotice(mode === 'activity' ? '已导入为本场活动的独立草稿，可以调整摊位编号。' : '已导入模板，可以继续编辑摊位。');
    } catch (cause) { setError(cause instanceof Error ? cause.message : '模板暂时无法导入。'); }
    finally { setBusy(false); }
  }

  function exportFile() {
    if (!edit) return;
    setError('');
    try {
      const blob = new Blob([serializeMapTemplateFile(edit.file)], { type: 'application/json' });
      if (blob.size > maxFileBytes) throw new Error('模板超过 2 MiB，请拆成较小的地图再导出。');
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${edit.file.name.trim().replace(/[\\/:*?"<>|]/g, '-').slice(0, 100)}.stallrun-map.json`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) { setError(cause instanceof Error ? cause.message : '模板暂时无法导出。'); }
  }

  async function persist(apply: boolean) {
    if (!edit || busy || editingCell || !drafts) return;
    setBusy(true);
    setError('');
    setNotice('');
    const target = apply ? 'activity' : mode;
    const { id, revision, file } = apply ? newEdit(edit.file) : edit;
    try {
      const saved = await saveMapDraft(target === 'template' ? templateScope : activityScope, id, revision, file);
      setDrafts(current => current && { ...current, [target]: [saved, ...current[target].filter(draft => draft.id !== saved.id)] });
      setMode(target);
      setEdit(editSaved(saved));
      setNotice(apply ? `已套用到「${eventName}」，可单独调整这场活动的摊位。` : '已保存到此浏览器。');
    } catch (cause) { setError(cause instanceof Error ? cause.message : '草稿暂时无法保存。'); }
    finally { setBusy(false); }
  }

  const saved = drafts?.[mode].find(draft => draft.id === edit?.id);
  return <details className="panel map-draft-panel" onToggle={event => {
    const open = event.currentTarget.open;
    onOpenChange(open);
    if (open) setOpened(true);
  }}>
    <summary>制作模板与准备活动地图</summary>
    <div className="map-draft-workbench">
    <p className="event-map-note">活动先导入模板，再为这一场调整摊位。完成修改后，点「保存草稿」存入此浏览器。</p>
    <div className="map-draft-actions" aria-label="编辑目标">
      <button type="button" className="secondary" aria-pressed={mode === 'template'} disabled={!drafts || locked} onClick={() => switchMode('template')}>模板制作</button>
      <button type="button" className="secondary" aria-pressed={mode === 'activity'} disabled={!drafts || locked} onClick={() => switchMode('activity')}>本场活动草稿</button>
    </div>
    {drafts && <>
      <div className="environment-workspace-picker map-draft-picker">
        {drafts[mode].length > 0 && <label>已保存草稿<select value={saved?.id ?? ''} disabled={locked} onChange={event => {
          setEdit(editSaved(drafts[mode].find(draft => draft.id === event.target.value))); setError(''); setNotice('');
        }}><option value="" disabled>选择已保存草稿</option>{drafts[mode].map(draft => <option key={draft.id} value={draft.id}>{draft.file.name}</option>)}</select></label>}
      </div>
      <div className="map-draft-actions">
        {mode === 'template' && <button type="button" className="secondary" disabled={locked} onClick={() => { setEdit(newEdit(newTemplate(), false)); setNotice(''); setError(''); }}>新建空白模板</button>}
        <button type="button" className="secondary" disabled={locked} onClick={() => fileInput.current?.click()}>{mode === 'activity' ? '导入模板到本场活动' : '导入模板文件'}</button>
        <input type="file" accept=".json,application/json" ref={fileInput} hidden onChange={event => void importFile(event)} />
      </div>
      {edit ? <>
        <fieldset className="map-draft-fields" disabled={busy}>
          <MapTemplateEditor key={edit.id} value={edit.file} onChange={file => setEdit({ ...edit, file, dirty: true })} onCellEditChange={setEditingCell} />
        </fieldset>
        <div className="map-draft-actions">
          <button type="button" className="primary" disabled={busy || editingCell || (!dirty && edit.revision > 0)} onClick={() => void persist(false)}>保存草稿</button>
          <button type="button" className="secondary" disabled={busy || editingCell} onClick={exportFile}>导出结构化文件</button>
          {mode === 'template' && <button type="button" className="secondary" disabled={locked || !edit.file.cells.length} onClick={() => void persist(true)}>套用到本场活动</button>}
          {dirty && <button type="button" className="text-button" disabled={busy || editingCell} onClick={() => {
            setEdit(editSaved(saved) ?? (mode === 'template' ? newEdit(newTemplate(), false) : null)); setError(''); setNotice('');
          }}>放弃未保存修改</button>}
        </div>
      </> : <p className="event-map-note">先导入结构化模板，即可编辑本场活动的摊位。</p>}
    </>}
    {!drafts && !error && <p className="environment-loading" role="status">正在读取地图草稿…</p>}
    {error && <p className="environment-error" role="alert">{error}</p>}
    {notice && <p className="environment-message" role="status">{notice}</p>}
    </div>
  </details>;
}
