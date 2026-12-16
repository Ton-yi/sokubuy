import { useId, useState, type ChangeEvent, type DragEvent } from 'react';
import { ArrowLeft, ArrowRight, GripVertical, ImageIcon, ImagePlus, Trash2 } from 'lucide-react';
import type { TeamGalleryEditorItem } from '../../lib/team-editor-flow.ts';
import { TEAM_GALLERY_CAPTION_MAX, TEAM_GALLERY_MAX_ITEMS } from '../../lib/team-profile.ts';
import { useObjectUrls } from './useObjectUrls.ts';
import './team-editor.css';

const ACCEPT = 'image/jpeg,image/png,image/webp';
let localCounter = 0;
function localId(): string {
  localCounter += 1;
  const random = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : String(Date.now());
  return `local:${random}:${localCounter}`;
}

export interface TeamGalleryEditorProps {
  items: readonly TeamGalleryEditorItem[];
  /** Signed URLs for already-saved (remote) images keyed by storage path. */
  assetUrls?: ReadonlyMap<string, string> | undefined;
  disabled?: boolean | undefined;
  onChange: (items: TeamGalleryEditorItem[]) => void;
}

/**
 * Centered 3×3 gallery editor. Picked files stay local drafts (`kind: 'local'`); nothing is
 * uploaded here — `saveTeamProfile` compresses and uploads them in one batch on save.
 */
export function TeamGalleryEditor({ items, assetUrls, disabled = false, onChange }: TeamGalleryEditorProps) {
  const inputId = useId();
  const [dragId, setDragId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const localFiles = items.flatMap(item => item.kind === 'local' ? [{ id: item.id, file: item.file }] : []);
  const previews = useObjectUrls(localFiles);
  const remaining = TEAM_GALLERY_MAX_ITEMS - items.length;
  const full = remaining <= 0;

  function pick(event: ChangeEvent<HTMLInputElement>) {
    const files = [...(event.currentTarget.files ?? [])];
    event.currentTarget.value = '';
    if (!files.length || disabled) return;
    const accepted = files.filter(file => ACCEPT.split(',').includes(file.type));
    const added = accepted.slice(0, Math.max(0, remaining));
    const skipped = files.length - added.length;
    setNotice(skipped > 0 ? `已加入 ${added.length} 张，${skipped} 张因格式不符或超过 ${TEAM_GALLERY_MAX_ITEMS} 张上限未加入。` : '');
    if (added.length) onChange([...items, ...added.map(file => ({ id: localId(), kind: 'local' as const, file, caption: '' }))]);
  }

  function move(from: number, to: number) {
    if (disabled || from === to || to < 0 || to >= items.length) return;
    const next = [...items];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    onChange(next);
  }

  function remove(id: string) {
    if (!disabled) onChange(items.filter(item => item.id !== id));
  }

  function caption(id: string, value: string) {
    const text = [...value].slice(0, TEAM_GALLERY_CAPTION_MAX).join('');
    onChange(items.map(item => item.id === id ? { ...item, caption: text } : item));
  }

  function onDrop(event: DragEvent<HTMLLIElement>, targetIndex: number) {
    event.preventDefault();
    const from = items.findIndex(item => item.id === dragId);
    setDragId(null);
    if (from >= 0) move(from, targetIndex);
  }

  return (
    <div className="team-gallery-editor">
      <div className="team-gallery-editor-head">
        <span className="team-gallery-editor-count ui-num" data-full={full ? 'true' : 'false'}>{`${items.length} / ${TEAM_GALLERY_MAX_ITEMS}`}</span>
        <span className="team-gallery-progress" aria-hidden="true">
          <span style={{ width: `${(items.length / TEAM_GALLERY_MAX_ITEMS) * 100}%` }} />
        </span>
        <label htmlFor={inputId} className="team-upload-label" data-disabled={disabled || full ? 'true' : 'false'}>
          <ImagePlus size={14} aria-hidden="true" />批量选图
        </label>
        <input id={inputId} className="team-visually-hidden" type="file" accept={ACCEPT} multiple
          disabled={disabled || full} onChange={pick} />
      </div>
      <p className="team-field-hint">最多 9 张，拖拽或用左右按钮调整顺序。图片在点击「保存」时才统一压缩上传。</p>
      {notice ? <p className="team-notice" data-tone="info" role="status">{notice}</p> : null}

      <ol className="team-gallery-wall team-gallery-edit-grid">
        {items.map((item, index) => {
          const url = item.kind === 'remote' ? assetUrls?.get(item.path) : previews.get(item.id);
          return (
            <li key={item.id} className="team-gallery-cell" data-dragging={dragId === item.id ? 'true' : 'false'}
              data-local={item.kind === 'local' ? 'true' : 'false'} draggable={!disabled}
              onDragStart={event => { setDragId(item.id); event.dataTransfer.effectAllowed = 'move'; }}
              onDragOver={event => { if (dragId) event.preventDefault(); }}
              onDrop={event => onDrop(event, index)} onDragEnd={() => setDragId(null)}>
              <div className="team-gallery-thumb">
                {url ? <img src={url} alt={item.caption || `展示图 ${index + 1}`} draggable={false} />
                  : <span className="team-wall-pending"><ImageIcon size={18} aria-hidden="true" /></span>}
                <span className="team-gallery-index ui-num" aria-hidden="true"><GripVertical size={11} />{index + 1}</span>
                {item.kind === 'local' ? <span className="team-gallery-new">待上传</span> : null}
              </div>
              <div className="team-gallery-tools">
                <button type="button" className="team-icon-btn" aria-label={`将第 ${index + 1} 张前移`}
                  disabled={disabled || index === 0} onClick={() => move(index, index - 1)}>
                  <ArrowLeft size={13} aria-hidden="true" />
                </button>
                <button type="button" className="team-icon-btn" aria-label={`将第 ${index + 1} 张后移`}
                  disabled={disabled || index === items.length - 1} onClick={() => move(index, index + 1)}>
                  <ArrowRight size={13} aria-hidden="true" />
                </button>
                <button type="button" className="team-icon-btn" data-tone="danger" aria-label={`移除第 ${index + 1} 张`}
                  disabled={disabled} onClick={() => remove(item.id)}>
                  <Trash2 size={13} aria-hidden="true" />
                </button>
              </div>
              <input className="team-gallery-caption" value={item.caption} maxLength={TEAM_GALLERY_CAPTION_MAX}
                placeholder="说明（可选）" aria-label={`第 ${index + 1} 张说明`} disabled={disabled}
                onChange={event => caption(item.id, event.currentTarget.value)} />
            </li>
          );
        })}
        {!full ? (
          <li className="team-gallery-cell" data-slot="add">
            <label htmlFor={inputId} className="team-gallery-add" data-disabled={disabled ? 'true' : 'false'}>
              <ImagePlus size={20} aria-hidden="true" />
              <span>添加图片</span>
              <small className="ui-num">还可加 {remaining} 张</small>
            </label>
          </li>
        ) : null}
      </ol>
    </div>
  );
}

export default TeamGalleryEditor;
