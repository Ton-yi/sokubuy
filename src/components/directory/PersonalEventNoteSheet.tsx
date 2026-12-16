import { lazy, Suspense, useCallback, useEffect, useId, useRef, useState, type ChangeEvent, type ClipboardEvent, type DragEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { AlertTriangle, Check, Eraser, ExternalLink, ImageOff, ImagePlus, Loader2, Pencil, RefreshCw, X } from 'lucide-react';
import { MarkdownModeToggle, SafeMarkdown, type MarkdownEditorMode } from '../SafeMarkdown.tsx';
import type { ImageViewerEntry } from '../FieldImageViewer.tsx';
import { isConflictCode } from '../../lib/conflict-code.ts';
import { extractClipboardImageFiles } from '../../lib/image-input-events.ts';
import { MemberRpcFailure } from '../../lib/member-operations.ts';
import {
  PERSONAL_NOTE_MAX_CHARS, PERSONAL_NOTE_MAX_IMAGES, addPersonalNoteImages, countPersonalNoteChars,
  forgetPersonalEventNoteImageUrls, removePersonalNoteImage, resolvePersonalNoteAction, savePersonalEventNote,
  signPersonalEventNoteImagePaths, validatePersonalNote,
  type PersonalEventNote, type PersonalEventNoteDraftImage, type SavePersonalEventNoteResult,
} from '../../lib/personal-event-notes.ts';
import {
  Button, Dialog, DialogCompactHeader, DialogContent, DialogDescription, DialogScrollBody, DialogStickyFooter, DialogTitle,
} from '../../ui/index.ts';
import './personal-event-note-sheet.css';

const FieldImageViewer = lazy(() => import('../FieldImageViewer.tsx'));

export interface PersonalEventNoteSheetEvent { id: string; teamId: string; name: string; subtitle?: string; officialUrl?: string | null }
type DraftImage = PersonalEventNoteDraftImage;
type NoteDraftInput = { teamId: string; eventId: string; markdown: string; images: readonly DraftImage[]; expectedRevision: number };

export interface PersonalEventNoteSheetProps {
  open: boolean;
  event: PersonalEventNoteSheetEvent | null;
  note: PersonalEventNote | null;
  initialMode?: 'preview' | 'edit';
  client: SupabaseClient | null;
  userId: string;
  /** Optional persistence override (for rehearsal / tests / parent-managed persistence). */
  onSaveNote?: (draft: NoteDraftInput, signal: AbortSignal) => Promise<SavePersonalEventNoteResult>;
  /** Optional signed URL resolver override (for rehearsal / tests). */
  resolveImageUrls?: (paths: readonly string[], signal: AbortSignal) => Promise<Map<string, string>>;
  onSaved: (result: SavePersonalEventNoteResult) => void;
  onOpenChange: (open: boolean) => void;
}

type GridKind = 'saved' | 'draft';
type ThumbStatus = { src: string | undefined; pending: boolean; failed: boolean };

/** Dismissals trailing a lightbox close (its Escape / backdrop tap) must never close the sheet. */
const LIGHTBOX_GRACE_MS = 300;
const toRemote = (paths: readonly string[]): DraftImage[] => paths.map(path => ({ kind: 'remote', id: path, path }));
const savedDraft = (note: PersonalEventNote | null) => ({
  markdown: note?.markdown ?? '', images: toRemote(note?.images ?? []), revision: note?.revision ?? 0,
});
const isUsableImage = (file: File) => file.size > 0 && file.type.startsWith('image/');
const carriesFiles = (event: DragEvent<HTMLElement>) => Array.from(event.dataTransfer.types).includes('Files');
const localId = () => `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

function describeSaveError(cause: unknown): string {
  const message = cause instanceof Error ? cause.message : '';
  if ((cause instanceof MemberRpcFailure && isConflictCode(cause.code)) || /revision|conflict|冲突|已被更新|版本/i.test(message)) {
    return '这条备注已在其他设备更新。请关闭后重新打开，载入最新版本再修改。';
  }
  return message ? `保存失败：${message}` : '保存失败，请检查网络后重试。';
}

export function PersonalEventNoteSheet(props: PersonalEventNoteSheetProps) {
  const { open, event, userId, onOpenChange } = props;
  const [saving, setSaving] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const lightbox = useRef({ open: false, closedAt: 0 });

  const handleLightboxChange = useCallback((next: boolean) => {
    if (next === lightbox.current.open) return;
    lightbox.current = { open: next, closedAt: next ? 0 : performance.now() };
    setLightboxOpen(next);
  }, []);
  // While saving or viewing images, Escape / outside-press dismissals are ignored so nothing in flight is lost.
  const handleOpenChange = (next: boolean) => {
    const { open: viewing, closedAt } = lightbox.current;
    if (!next && (saving || viewing || performance.now() - closedAt < LIGHTBOX_GRACE_MS)) return;
    onOpenChange(next);
  };

  return (
    <Dialog open={open && event !== null} onOpenChange={handleOpenChange} disablePointerDismissal={saving || lightboxOpen}>
      <DialogContent size="md" scene="crisp" scrollable showClose={!saving} closeLabel="关闭备注" className="pen-dialog">
        <span className="pen-mobile-handle" aria-hidden="true" />
        {event ? (
          <NoteSheetBody key={`${userId}:${event.teamId}:${event.id}`} {...props} event={event} saving={saving}
            onBusyChange={setSaving} onLightboxChange={handleLightboxChange} onClose={() => onOpenChange(false)} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function NoteThumb({ src, pending, failed, onFail }: ThumbStatus & { onFail: () => void }) {
  if (src && !failed) return <img className="pen-img" src={src} alt="" draggable={false} decoding="async" loading="lazy" onError={onFail} />;
  if (pending) return <span className="pen-skeleton" aria-hidden="true" />;
  return <span className="pen-img-failed" aria-hidden="true"><ImageOff size={16} /></span>;
}

type BodyProps = PersonalEventNoteSheetProps & { event: PersonalEventNoteSheetEvent; saving: boolean; onClose: () => void;
  onBusyChange: (busy: boolean) => void; onLightboxChange: (open: boolean) => void };

function NoteSheetBody({
  event, note, initialMode = 'preview', client, userId, onSaveNote, resolveImageUrls, onSaved, saving, onBusyChange, onLightboxChange, onClose,
}: BodyProps) {
  const hintId = useId();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const blobUrls = useRef<Set<string>>(new Set());
  const abortRef = useRef<AbortController | null>(null);
  const resolverRef = useRef(resolveImageUrls);
  resolverRef.current = resolveImageUrls;

  const [mode, setMode] = useState<'preview' | 'edit'>(initialMode);
  const [editorTab, setEditorTab] = useState<MarkdownEditorMode>('edit');
  const [markdown, setMarkdown] = useState(note?.markdown ?? '');
  const [images, setImages] = useState<DraftImage[]>(() => toRemote(note?.images ?? []));
  const [draftRevision, setDraftRevision] = useState(note?.revision ?? 0);
  const [dragOver, setDragOver] = useState(false);
  const [notice, setNotice] = useState<'limit' | 'unsupported' | null>(null);
  const [saveError, setSaveError] = useState('');
  const [signedUrls, setSignedUrls] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [signState, setSignState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [signAttempt, setSignAttempt] = useState(0);
  const [failedUrls, setFailedUrls] = useState<ReadonlySet<string>>(() => new Set());
  const [lightbox, setLightbox] = useState<{ list: GridKind; id: string } | null>(null);

  const savedImages = toRemote(note?.images ?? []);
  const pathsKey = [...new Set([...(note?.images ?? []), ...images.flatMap(img => (img.kind === 'remote' ? [img.path] : []))])].join('\n');
  const action = resolvePersonalNoteAction(note);
  const charCount = countPersonalNoteChars(markdown);
  const validation = validatePersonalNote({ markdown, images });
  const overLimit = charCount > PERSONAL_NOTE_MAX_CHARS;
  const imagesFull = images.length >= PERSONAL_NOTE_MAX_IMAGES;
  const draftHasContent = markdown.trim().length > 0 || images.length > 0;

  // Signed read URLs for saved + retained remote draft paths (replaces entries cleanly on retry).
  useEffect(() => {
    const paths = pathsKey ? pathsKey.split('\n') : [];
    if (paths.length === 0) { setSignState('ready'); return; }
    const resolve = resolverRef.current ?? (client
      ? (list: readonly string[], signal: AbortSignal) => signPersonalEventNoteImagePaths(client, userId, [...list], signal) : null);
    if (!resolve) { setSignState('error'); return; }
    const controller = new AbortController();
    setSignState('loading');
    resolve(paths, controller.signal).then(map => {
      if (controller.signal.aborted) return;
      setSignedUrls(prev => {
        const next = new Map(prev);
        for (const path of paths) { const url = map.get(path); if (url) next.set(path, url); else next.delete(path); }
        return next;
      });
      setSignState('ready');
    }).catch(() => { if (!controller.signal.aborted) setSignState('error'); });
    return () => controller.abort();
  }, [pathsKey, signAttempt, client, userId]);

  useEffect(() => { if (mode === 'edit' && editorTab === 'edit') textareaRef.current?.focus(); }, [mode, editorTab]);
  // Unmount: abort an in-flight save, release busy/lightbox flags and revoke every uncommitted blob: URL.
  useEffect(() => {
    const minted = blobUrls.current;
    return () => {
      abortRef.current?.abort(); onBusyChange(false); onLightboxChange(false);
      for (const url of minted) URL.revokeObjectURL(url);
      minted.clear();
    };
  }, [onBusyChange, onLightboxChange]);
  const revoke = (url: string) => { if (blobUrls.current.delete(url)) URL.revokeObjectURL(url); };
  const revokeAll = () => { for (const url of blobUrls.current) URL.revokeObjectURL(url); blobUrls.current.clear(); };

  const statusOf = (image: DraftImage): ThumbStatus => {
    const src = image.kind === 'local' ? image.previewUrl : signedUrls.get(image.path);
    const failed = image.kind === 'remote' && (src ? failedUrls.has(src) : signState !== 'loading');
    return { src, pending: !src && signState === 'loading', failed };
  };
  const markFailed = (url?: string) => { if (url) setFailedUrls(prev => (prev.has(url) ? prev : new Set(prev).add(url))); };
  const retrySigning = () => {
    const paths = pathsKey ? pathsKey.split('\n') : [];
    if (client && paths.length > 0) forgetPersonalEventNoteImageUrls(client, userId, paths);
    setSignedUrls(prev => { const next = new Map(prev); for (const path of paths) next.delete(path); return next; });
    setFailedUrls(new Set());
    setSignAttempt(n => n + 1);
  };
  const openLightbox = (list: GridKind, id: string) => { setLightbox({ list, id }); onLightboxChange(true); };
  const closeLightbox = () => { setLightbox(null); onLightboxChange(false); };
  const viewerEntries = (list: readonly DraftImage[]): ImageViewerEntry[] => list.map((image, index) => {
    const { src, pending, failed } = statusOf(image);
    return { id: image.id, label: `图片 ${index + 1}`, alt: `备注图片 ${index + 1}`, ...(src ? { url: src } : {}), loading: pending, failed };
  });

  /** One intake path for picker, drop and paste: enforces the 9-image cap and tracks every minted blob: URL. */
  const ingest = (files: readonly File[]) => {
    if (saving || files.length === 0) return;
    const usable = files.filter(isUsableImage);
    const capacity = Math.max(0, PERSONAL_NOTE_MAX_IMAGES - images.length);
    const incoming: DraftImage[] = usable.slice(0, capacity).map(file => {
      const previewUrl = URL.createObjectURL(file);
      blobUrls.current.add(previewUrl);
      return { kind: 'local', id: localId(), file, previewUrl };
    });
    const result = addPersonalNoteImages(images, incoming);
    for (const extra of incoming.slice(result.addedCount)) if (extra.kind === 'local') revoke(extra.previewUrl);
    setImages(result.items);
    setNotice(usable.length > capacity ? 'limit' : usable.length < files.length ? 'unsupported' : null);
  };
  const handleFileInput = ({ target }: ChangeEvent<HTMLInputElement>) => {
    const files = [...(target.files ?? [])];
    target.value = ''; // allow re-picking the same file
    ingest(files);
  };
  const handlePaste = (pasteEvent: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = extractClipboardImageFiles(pasteEvent.clipboardData);
    if (files.length === 0) return; // plain-text paste proceeds normally
    pasteEvent.preventDefault();
    ingest(files);
  };
  const handleDragOver = (dragEvent: DragEvent<HTMLDivElement>) => {
    if (!carriesFiles(dragEvent)) return;
    dragEvent.preventDefault();
    dragEvent.dataTransfer.dropEffect = saving || imagesFull ? 'none' : 'copy';
    if (!dragOver && !saving) setDragOver(true);
  };
  const handleDragLeave = ({ relatedTarget: next, currentTarget }: DragEvent<HTMLDivElement>) => {
    if (!(next instanceof Node && currentTarget.contains(next))) setDragOver(false);
  };
  const handleDrop = (dragEvent: DragEvent<HTMLDivElement>) => {
    setDragOver(false);
    if (!carriesFiles(dragEvent)) return;
    dragEvent.preventDefault();
    ingest(Array.from(dragEvent.dataTransfer.files));
  };
  const removeImage = (image: DraftImage) => {
    if (image.kind === 'local') revoke(image.previewUrl);
    setImages(prev => removePersonalNoteImage(prev, image.id));
    setNotice(null);
  };
  /** Replaces the draft wholesale; every local blob: URL belongs to the draft, so all of them are released. */
  const resetDraft = (next: { markdown: string; images: DraftImage[]; revision?: number }) => {
    revokeAll(); setMarkdown(next.markdown); setImages(next.images);
    if (next.revision !== undefined) setDraftRevision(next.revision);
    setNotice(null); setSaveError('');
  };
  const backToPreview = () => { setEditorTab('edit'); setMode('preview'); };
  const startEdit = () => { resetDraft(savedDraft(note)); setMode('edit'); };
  const cancelEdit = () => {
    if (saving) return;
    resetDraft(savedDraft(note));
    if (initialMode === 'edit') onClose(); else backToPreview();
  };

  const save = async () => {
    if (!validation.ok || saving || abortRef.current) return; // the ref also blocks a double tap before re-render
    const persist = onSaveNote ?? (client ? (draft: NoteDraftInput, signal: AbortSignal) =>
      savePersonalEventNote(client, userId, { ...draft, images: [...draft.images] }, signal) : null);
    if (!persist) { setSaveError('当前未连接数据库，暂时无法保存。'); return; }
    const controller = new AbortController();
    abortRef.current = controller;
    setSaveError('');
    onBusyChange(true);
    try {
      const draft = { teamId: event.teamId, eventId: event.id, markdown, images: [...images], expectedRevision: draftRevision };
      const result = await persist(draft, controller.signal);
      if (controller.signal.aborted) return;
      resetDraft(savedDraft(result.note));
      onBusyChange(false); // release the dismissal guard before handing control back
      onSaved(result);
      if (initialMode === 'preview' && result.note) backToPreview(); else onClose();
    } catch (cause) {
      if (!controller.signal.aborted) setSaveError(describeSaveError(cause));
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      if (!controller.signal.aborted) onBusyChange(false);
    }
  };
  const emptyFallback = (hasImages: boolean) => (hasImages ? null : <p className="pen-empty">还没有备注。可以记录攻略、集合点或想买的本子。</p>);
  const failedCount = savedImages.filter(image => statusOf(image).failed).length;
  const banner = (message: string) => <p className="pen-alert" role="alert">{message}</p>;
  /** Preview wall (3×3) and draft strip share one grid; only the draft strip carries remove buttons. */
  const renderGrid = (kind: GridKind, list: readonly DraftImage[]) => (
    <ul className={kind === 'saved' ? 'pen-wall' : 'pen-thumb-list'} aria-label={`备注图片（${list.length} 张）`}>
      {list.map((image, index) => {
        const status = statusOf(image);
        return (
          <li key={image.id} className="pen-thumb">
            <button type="button" className="pen-thumb-open" aria-label={`查看图片 ${index + 1}`} onClick={() => openLightbox(kind, image.id)}>
              <NoteThumb {...status} onFail={() => markFailed(status.src)} />
            </button>
            {kind === 'draft' ? (
              <button type="button" className="pen-thumb-remove" disabled={saving} aria-label={`移除图片 ${index + 1}`}
                title="移除图片" onClick={() => removeImage(image)}><X size={14} aria-hidden="true" /></button>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
  const eventContext = (
    <div className="pen-event"><strong>{event.name}</strong>{event.subtitle ? <small>{event.subtitle}</small> : null}</div>
  );
  const previewBody = (
    <div className="pen-body">
      {eventContext}
      <SafeMarkdown content={note?.markdown ?? ''} compact headingOffset={1} emptyFallback={emptyFallback(savedImages.length > 0)} />
      {savedImages.length > 0 ? renderGrid('saved', savedImages) : null}
      {failedCount > 0 ? (
        <div className="pen-alert pen-alert--retry" role="alert">
          <AlertTriangle size={15} aria-hidden="true" />
          <span>{failedCount} 张图片暂时无法加载。</span>
          <Button variant="ghost" size="sm" scene="crisp" onClick={retrySigning}><RefreshCw size={13} aria-hidden="true" />重试</Button>
        </div>
      ) : null}
    </div>
  );
  const editBody = (
    <div className="pen-body">
      {eventContext}
      <div className="pen-toolbar">
        <MarkdownModeToggle mode={editorTab} onModeChange={setEditorTab} disabled={saving} />
        <span className="pen-counter" data-over={overLimit ? 'true' : 'false'}>{charCount} / {PERSONAL_NOTE_MAX_CHARS}</span>
      </div>
      {editorTab === 'edit' ? (
        <div className="pen-composer" data-drag-over={dragOver ? 'true' : 'false'}
          onDragEnter={handleDragOver} onDragOver={handleDragOver} onDragLeave={handleDragLeave} onDrop={handleDrop}>
          <textarea ref={textareaRef} className="pen-textarea" rows={7} value={markdown} readOnly={saving}
            placeholder="支持 Markdown：攻略、集合点、想买的本子…" aria-label="备注内容" aria-describedby={hintId}
            aria-invalid={overLimit || undefined} onChange={changeEvent => setMarkdown(changeEvent.target.value)} onPaste={handlePaste} />
          <div className="pen-composer-bar">
            <p id={hintId} className="pen-hint">{dragOver ? '松开即可添加图片' : `可粘贴或拖入图片，最多 ${PERSONAL_NOTE_MAX_IMAGES} 张`}</p>
            <label className="pen-upload" data-disabled={imagesFull || saving ? 'true' : 'false'}
              title={imagesFull ? `最多 ${PERSONAL_NOTE_MAX_IMAGES} 张图片` : '添加图片'}>
              <ImagePlus size={16} aria-hidden="true" />
              <span className="sr-only">添加图片</span>
              <input type="file" className="pen-file-input" accept="image/jpeg,image/png,image/webp,image/*" multiple
                disabled={imagesFull || saving} onChange={handleFileInput} />
            </label>
          </div>
        </div>
      ) : (
        <section className="pen-live" aria-label="备注预览">
          <SafeMarkdown content={markdown} compact headingOffset={1} emptyFallback={emptyFallback(images.length > 0)} />
        </section>
      )}
      {overLimit ? banner(`备注最多 ${PERSONAL_NOTE_MAX_CHARS} 字，请删减后再保存。`) : null}
      {notice === 'limit' || validation.error === 'too_many_images'
        ? banner(`最多附加 ${PERSONAL_NOTE_MAX_IMAGES} 张图片，超出的部分未添加。`) : null}
      {notice === 'unsupported' ? banner('部分文件不是可识别的图片或为空文件，已跳过。') : null}
      {saveError ? banner(saveError) : null}
      {images.length > 0 ? (
        <div className="pen-thumbs">
          <div className="pen-thumbs-head">
            <span className="pen-pill">{images.length} / {PERSONAL_NOTE_MAX_IMAGES}</span>
            <span className="pen-caption">新图片会在保存时压缩上传</span>
          </div>
          {renderGrid('draft', images)}
        </div>
      ) : null}
    </div>
  );
  const footer = mode === 'edit' ? (
    <>
      {draftHasContent ? (
        <Button variant="ghost" size="sm" scene="crisp" className="pen-clear" disabled={saving}
          onClick={() => resetDraft({ markdown: '', images: [] })}><Eraser size={14} aria-hidden="true" />清空</Button>
      ) : null}
      <Button variant="ghost" size="sm" scene="crisp" disabled={saving} onClick={cancelEdit}>取消</Button>
      <Button variant="primary" size="sm" scene="crisp" disabled={!validation.ok || saving} onClick={() => void save()}>
        {saving ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <Check size={14} aria-hidden="true" />}
        {saving ? '正在保存…' : '保存'}
      </Button>
    </>
  ) : (
    <>
      <Button variant="ghost" size="sm" scene="crisp" onClick={onClose}>关闭</Button>
      {action.kind === 'direct_link' ? (
        <Button variant="secondary" size="sm" scene="crisp" nativeButton={false}
          render={<a href={action.href} target="_blank" rel="noopener noreferrer" />}><ExternalLink size={14} aria-hidden="true" />打开链接</Button>
      ) : null}
      <Button variant="primary" size="sm" scene="crisp" onClick={startEdit}>
        <Pencil size={14} aria-hidden="true" />{action.hasContent ? '编辑备注' : '添加备注'}
      </Button>
    </>
  );
  return (
    <>
      <DialogCompactHeader className="pen-header">
        <DialogTitle>{mode === 'edit' ? '编辑我的备注' : '我的活动备注'}</DialogTitle>
        <DialogDescription>仅自己可见，不会同步给团队其他成员。</DialogDescription>
      </DialogCompactHeader>
      <DialogScrollBody className="pen-scroll">{mode === 'edit' ? editBody : previewBody}</DialogScrollBody>
      <DialogStickyFooter className="pen-footer">{footer}</DialogStickyFooter>
      {lightbox ? (
        <Suspense fallback={null}>
          <FieldImageViewer entries={viewerEntries(lightbox.list === 'draft' ? images : savedImages)}
            initialImageId={lightbox.id} onClose={closeLightbox} onRetry={retrySigning} />
        </Suspense>
      ) : null}
    </>
  );
}

export default PersonalEventNoteSheet;
