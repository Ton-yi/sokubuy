import { lazy, Suspense, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { ArrowLeft, ArrowRight, GripVertical, ImageIcon, ImagePlus, Trash2 } from 'lucide-react';
import { classifyDrag, galleryRemaining, planImageIntake } from '../../lib/image-drop-routing.ts';
import type { TeamGalleryEditorItem } from '../../lib/team-editor-flow.ts';
import { TEAM_GALLERY_CAPTION_MAX, TEAM_GALLERY_MAX_ITEMS } from '../../lib/team-profile.ts';
import { useWorkspaceMessages } from '../../i18n/workspace.ts';
import ImageUpload from '../ImageUpload.tsx';
import { useObjectUrls } from './useObjectUrls.ts';
import { useRegisteredPasteHandler, type PasteHandlerRegistrar } from './useTeamPasteRegistration.ts';
import './team-editor.css';

const FieldImageViewer = lazy(() => import('../FieldImageViewer.tsx'));
const ACCEPT = 'image/jpeg,image/png,image/webp';
const STORABLE_TYPES: ReadonlySet<string> = new Set(ACCEPT.split(','));
/** Custom type: Firefox needs data to start a drag, and it never matches `Files` or text inputs. */
const REORDER_MIME = 'application/x-sokubuy-gallery-item';

let localCounter = 0;
function localId(): string {
  localCounter += 1;
  const random = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : String(Date.now());
  return `local:${random}:${localCounter}`;
}

/** Only formats the save pipeline can store; filtered before the slot cap on every intake path. */
const acceptsStorable = (mime: string) => STORABLE_TYPES.has(mime);

/** Shared by the uploader, grid drops and drawer pastes so all report the same counts. */
function planGalleryIntake(files: readonly File[], count: number, formatHint: string) {
  return planImageIntake(files, {
    remaining: galleryRemaining(count, TEAM_GALLERY_MAX_ITEMS), multiple: true, capacity: TEAM_GALLERY_MAX_ITEMS,
    acceptsType: acceptsStorable, formatHint,
  });
}

type FilesOver = 'accept' | 'full' | null;

export interface TeamGalleryEditorProps {
  items: readonly TeamGalleryEditorItem[];
  /** Signed URLs for already-saved (remote) images keyed by storage path. */
  assetUrls?: ReadonlyMap<string, string> | undefined;
  disabled?: boolean | undefined;
  onChange: (items: TeamGalleryEditorItem[]) => void;
  /** Drawer-level Ctrl+V routing: receives this tab's image handler on mount, `null` on unmount. */
  registerPasteHandler?: PasteHandlerRegistrar | undefined;
  /** Fires when the full-size viewer opens / closes so the drawer can hold off its own dismissal. */
  onViewerOpenChange?: ((open: boolean) => void) | undefined;
}

/**
 * Centered 3×3 gallery editor. Picked files stay local drafts (`kind: 'local'`); nothing is
 * uploaded here — `saveTeamProfile` compresses and uploads them in one batch on save.
 */
export function TeamGalleryEditor({
  items, assetUrls, disabled = false, onChange, registerPasteHandler, onViewerOpenChange,
}: TeamGalleryEditorProps) {
  const { t } = useWorkspaceMessages();
  const formatHint = t('teamGalleryFormatHint');
  const chooserRef = useRef<HTMLInputElement | null>(null);
  const restoreRef = useRef<HTMLElement | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  const [filesOver, setFilesOver] = useState<FilesOver>(null);
  const [notice, setNotice] = useState('');
  const [uploadEpoch, setUploadEpoch] = useState(0);
  const [viewerId, setViewerId] = useState<string | null>(null);
  const localFiles = items.flatMap(item => item.kind === 'local' ? [{ id: item.id, file: item.file }] : []);
  const previews = useObjectUrls(localFiles);
  const remaining = galleryRemaining(items.length, TEAM_GALLERY_MAX_ITEMS);
  const full = remaining <= 0;
  const dragIndex = dragId === null ? -1 : items.findIndex(item => item.id === dragId);
  const urlOf = (item: TeamGalleryEditorItem) => item.kind === 'remote' ? assetUrls?.get(item.path) : previews.get(item.id);
  const labelOf = (item: TeamGalleryEditorItem, index: number) => item.caption || t('teamGalleryItemLabel', { index: index + 1 });

  /** Appends what fits and returns the notice explaining anything left out. */
  function admit(files: readonly File[]): string {
    if (disabled) return '';
    const { accepted, notice: next } = planGalleryIntake(files, items.length, formatHint);
    if (accepted.length) onChange([...items, ...accepted.map(file => ({ id: localId(), kind: 'local' as const, file, caption: '' }))]);
    return next;
  }

  // Grid drops and routed pastes report here; remounting the uploader clears its now-stale message.
  function admitExternal(files: readonly File[]) {
    if (disabled) return;
    setNotice(admit(files));
    setUploadEpoch(value => value + 1);
  }

  useRegisteredPasteHandler(registerPasteHandler, admitExternal);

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

  function resetDrag() {
    setDragId(null); setOverIndex(null); setFilesOver(null);
  }

  function finishReorder(to: number | null) {
    const from = dragIndex;
    resetDrag();
    if (from >= 0 && to !== null) move(from, to);
  }

  function dragStart(event: DragEvent<HTMLDivElement>, id: string) {
    if (disabled) { event.preventDefault(); return; }
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData(REORDER_MIME, id);
    setDragId(id);
  }

  // Cells only claim internal reorder; external files bubble to the grid handlers below.
  function cellDragOver(event: DragEvent<HTMLLIElement>, index: number) {
    if (classifyDrag(event.dataTransfer.types, dragId) !== 'internal-reorder') return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    if (overIndex !== index) setOverIndex(index);
  }

  function cellDrop(event: DragEvent<HTMLLIElement>, index: number) {
    if (classifyDrag(event.dataTransfer.types, dragId) !== 'internal-reorder') return;
    event.preventDefault();
    event.stopPropagation();
    finishReorder(index);
  }

  function gridDragOver(event: DragEvent<HTMLOListElement>) {
    const kind = classifyDrag(event.dataTransfer.types, dragId);
    if (kind === 'ignore') return;
    event.preventDefault();
    if (kind === 'internal-reorder') { event.dataTransfer.dropEffect = 'move'; return; }
    event.dataTransfer.dropEffect = disabled || full ? 'none' : 'copy';
    const next: FilesOver = disabled ? null : full ? 'full' : 'accept';
    if (filesOver !== next) setFilesOver(next);
  }

  function gridDragLeave(event: DragEvent<HTMLOListElement>) {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setFilesOver(null); setOverIndex(null);
  }

  function gridDrop(event: DragEvent<HTMLOListElement>) {
    const kind = classifyDrag(event.dataTransfer.types, dragId);
    if (kind === 'ignore') return;
    event.preventDefault();
    // A drop in a gap lands where the indicator last pointed.
    if (kind === 'internal-reorder') { finishReorder(overIndex); return; }
    setFilesOver(null);
    admitExternal(Array.from(event.dataTransfer.files));
  }

  function openViewer(id: string, opener: HTMLElement) {
    restoreRef.current = opener;
    setViewerId(id);
    onViewerOpenChange?.(true);
  }

  function closeViewer() {
    setViewerId(null);
    onViewerOpenChange?.(false);
  }

  function thumbKeyDown(event: KeyboardEvent<HTMLDivElement>, id: string) {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    openViewer(id, event.currentTarget);
  }

  const lastIndex = items.length - 1;
  return (
    <div className="team-gallery-editor">
      <div className="team-gallery-editor-head">
        <span className="team-gallery-editor-count ui-num" data-full={full ? 'true' : 'false'}>{`${items.length} / ${TEAM_GALLERY_MAX_ITEMS}`}</span>
        <span className="team-gallery-progress" aria-hidden="true">
          <span style={{ width: `${(items.length / TEAM_GALLERY_MAX_ITEMS) * 100}%` }} />
        </span>
      </div>
      <ImageUpload key={uploadEpoch} multiple compact className="team-gallery-upload" accept={ACCEPT}
        maxFiles={remaining} capacity={TEAM_GALLERY_MAX_ITEMS} acceptsType={acceptsStorable} formatHint={formatHint}
        disabled={disabled} chooserRef={chooserRef}
        dropLabel={t('teamGalleryDropLabel', { remaining })}
        onNotice={() => setNotice('')} onFiles={files => { setNotice(admit(files)); }} />
      <p className="team-field-hint">
        {full ? t('teamGalleryFullHint', { max: TEAM_GALLERY_MAX_ITEMS }) : t('teamGalleryUsageHint', { max: TEAM_GALLERY_MAX_ITEMS })}
        {t('teamGalleryUploadOnSave')}
      </p>
      {notice ? <p className="team-notice" data-tone="info" role="status">{notice}</p> : null}

      <ol className="team-gallery-wall team-gallery-edit-grid" data-files-over={filesOver ?? undefined}
        data-reordering={dragId !== null ? 'true' : undefined}
        onDragOver={gridDragOver} onDragLeave={gridDragLeave} onDrop={gridDrop}>
        {items.map((item, index) => {
          const url = urlOf(item);
          const dropSide = dragIndex >= 0 && overIndex === index && dragIndex !== index
            ? dragIndex < index ? 'after' : 'before' : undefined;
          return (
            <li key={item.id} className="team-gallery-cell" data-dragging={dragId === item.id ? 'true' : 'false'}
              data-local={item.kind === 'local' ? 'true' : 'false'} data-drop={dropSide}
              onDragOver={event => cellDragOver(event, index)} onDrop={event => cellDrop(event, index)}>
              <div className="team-gallery-thumb" role="button" tabIndex={0} draggable={!disabled}
                aria-label={item.caption
                  ? t('teamGalleryViewLargeCaptionAria', { index: index + 1, caption: item.caption })
                  : t('teamGalleryViewLargeAria', { index: index + 1 })}
                onClick={event => openViewer(item.id, event.currentTarget)} onKeyDown={event => thumbKeyDown(event, item.id)}
                onDragStart={event => dragStart(event, item.id)} onDragEnd={resetDrag}>
                {url ? <img src={url} alt="" draggable={false} />
                  : <span className="team-wall-pending"><ImageIcon size={18} aria-hidden="true" /></span>}
                <span className="team-gallery-index ui-num" aria-hidden="true"><GripVertical size={11} />{index + 1}</span>
                {item.kind === 'local' ? <span className="team-gallery-new">{t('teamGalleryPendingTag')}</span> : null}
              </div>
              <div className="team-gallery-tools">
                <button type="button" className="team-icon-btn" aria-label={t('teamGalleryMovePrevAria', { index: index + 1 })}
                  disabled={disabled || index === 0} onClick={event => { event.stopPropagation(); move(index, index - 1); }}>
                  <ArrowLeft size={13} aria-hidden="true" />
                </button>
                <button type="button" className="team-icon-btn" aria-label={t('teamGalleryMoveNextAria', { index: index + 1 })}
                  disabled={disabled || index === lastIndex} onClick={event => { event.stopPropagation(); move(index, index + 1); }}>
                  <ArrowRight size={13} aria-hidden="true" />
                </button>
                <button type="button" className="team-icon-btn" data-tone="danger" aria-label={t('teamGalleryRemoveAria', { index: index + 1 })}
                  disabled={disabled} onClick={event => { event.stopPropagation(); remove(item.id); }}>
                  <Trash2 size={13} aria-hidden="true" />
                </button>
              </div>
              <input className="team-gallery-caption" value={item.caption} maxLength={TEAM_GALLERY_CAPTION_MAX}
                placeholder={t('teamGalleryCaptionPlaceholder')} aria-label={t('teamGalleryCaptionAria', { index: index + 1 })} disabled={disabled}
                onChange={event => caption(item.id, event.currentTarget.value)} />
            </li>
          );
        })}
        {!full ? (
          // Internal drags released here move the card to the end.
          <li className="team-gallery-cell" data-slot="add"
            onDragOver={event => cellDragOver(event, lastIndex)} onDrop={event => cellDrop(event, lastIndex)}>
            <button type="button" className="team-gallery-add" disabled={disabled} onClick={() => chooserRef.current?.click()}>
              <ImagePlus size={20} aria-hidden="true" />
              <span>{t('teamGalleryAddImages')}</span>
              <small className="ui-num">{t('teamGalleryRemainingCount', { remaining })}</small>
            </button>
          </li>
        ) : null}
      </ol>

      {viewerId !== null && items.some(item => item.id === viewerId) ? (
        <Suspense fallback={null}>
          <FieldImageViewer entries={items.map((item, index) => {
            const url = urlOf(item);
            return { id: item.id, label: labelOf(item, index), alt: labelOf(item, index), url, loading: !url };
          })} initialImageId={viewerId} restoreTo={restoreRef.current} onClose={closeViewer} />
        </Suspense>
      ) : null}
    </div>
  );
}

export default TeamGalleryEditor;
