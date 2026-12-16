import { useEffect, useId, useRef, useState, type ChangeEvent, type ClipboardEvent, type DragEvent } from 'react';
import { Check, Eraser, ExternalLink, ImagePlus, Pencil, X } from 'lucide-react';
import { MarkdownModeToggle, SafeMarkdown, type MarkdownEditorMode } from '../SafeMarkdown.tsx';
import {
  PERSONAL_NOTE_MAX_CHARS, PERSONAL_NOTE_MAX_IMAGES, addPersonalNoteImages, countPersonalNoteChars,
  removePersonalNoteImage, resolvePersonalNoteAction, validatePersonalNote,
} from '../../lib/ux-lab-notes.ts';
import type { UxLabEvent, UxLabPersonalNote, UxLabPersonalNoteImage } from '../../lib/ux-lab-types.ts';
import { EventArtwork } from './EventArtwork.tsx';
import { UxSheet } from './UxSheet.tsx';
import { createLocalId, useMediaSession } from './d2-media.ts';
import { formatLocalizedDateRange, useUxLabI18n } from './i18n.ts';

export interface D1PersonalNoteSheetProps {
  event: UxLabEvent | null;
  note: UxLabPersonalNote | null;
  initialMode: 'preview' | 'edit';
  onClose: () => void;
  /**
   * Persists the draft (the parent runs `upsertPersonalNote`). Opened in `preview`, the sheet returns
   * to preview after saving; opened in `edit`, the parent is expected to close it.
   */
  onSave: (eventId: string, draft: { markdown: string; images: UxLabPersonalNoteImage[] }) => void;
}

/** Remounts per event so every open starts with a fresh draft and its own blob-URL session. */
export function D1PersonalNoteSheet(props: D1PersonalNoteSheetProps) {
  if (!props.event) return null;
  return <NoteSheetBody key={props.event.id} {...props} event={props.event} />;
}

function NoteImage({ image, event, alt = '' }: { image: UxLabPersonalNoteImage; event: UxLabEvent; alt?: string }) {
  if (image.customUrl) {
    return <img className="ux-note-img" src={image.customUrl} alt={alt} draggable={false} decoding="async" />;
  }
  return (
    <EventArtwork className="ux-note-img" motif={image.motif ?? event.motif} palette={image.palette ?? event.palette}
      code={event.bannerCode} aspect="source" label={alt || undefined} />
  );
}

const isImageFile = (file: File | null): file is File => file !== null && file.type.startsWith('image/');
const carriesFiles = (event: DragEvent<HTMLElement>) => Array.from(event.dataTransfer.types).includes('Files');
const urlsOf = (list: readonly UxLabPersonalNoteImage[]) => list.flatMap(img => (img.customUrl ? [img.customUrl] : []));

function NoteSheetBody({ event, note, initialMode, onClose, onSave }: D1PersonalNoteSheetProps & { event: UxLabEvent }) {
  const { t, locale } = useUxLabI18n();
  const hintId = useId();
  const media = useMediaSession();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const zoomRef = useRef<HTMLElement>(null);
  const [mode, setMode] = useState<'preview' | 'edit'>(initialMode);
  const [editorTab, setEditorTab] = useState<MarkdownEditorMode>('edit');
  const [markdown, setMarkdown] = useState(note?.markdown ?? '');
  const [images, setImages] = useState<UxLabPersonalNoteImage[]>(() => [...(note?.images ?? [])]);
  const [dragOver, setDragOver] = useState(false);
  const [imageLimitHit, setImageLimitHit] = useState(false);
  const [zoomId, setZoomId] = useState<string | null>(null);

  const savedImages = note?.images ?? [];
  const savedUrls = new Set(urlsOf(savedImages));
  const action = resolvePersonalNoteAction(note);
  const charCount = countPersonalNoteChars(markdown);
  const validation = validatePersonalNote({ markdown, images });
  const overLimit = charCount > PERSONAL_NOTE_MAX_CHARS;
  const imagesFull = images.length >= PERSONAL_NOTE_MAX_IMAGES;
  const draftHasContent = markdown.trim().length > 0 || images.length > 0;
  const zoomed = savedImages.find(img => img.id === zoomId) ?? null;
  const limits = { max: PERSONAL_NOTE_MAX_IMAGES };

  useEffect(() => {
    if (mode === 'edit' && editorTab === 'edit') textareaRef.current?.focus();
  }, [mode, editorTab]);

  useEffect(() => {
    if (zoomId) zoomRef.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  }, [zoomId]);

  /** Revokes only URLs minted in this session that the saved note does not reference. */
  const releaseUnsaved = (list: readonly UxLabPersonalNoteImage[]) => {
    for (const url of urlsOf(list)) if (!savedUrls.has(url)) media.release(url);
  };

  /** Shared by the file picker, drag-and-drop and paste: one path, one 9-image cap. */
  const ingest = (files: readonly File[]) => {
    const picked = files.filter(isImageFile);
    if (picked.length === 0) return;
    const capacity = Math.max(0, PERSONAL_NOTE_MAX_IMAGES - images.length);
    const incoming: UxLabPersonalNoteImage[] = [];
    for (const file of picked.slice(0, capacity)) {
      const url = media.create(file);
      if (!url) break;
      const caption = file.name.replace(/\.[^.]+$/, '').slice(0, 40);
      incoming.push({ id: createLocalId('note-img'), customUrl: url, ...(caption ? { caption } : {}) });
    }
    const result = addPersonalNoteImages(images, incoming);
    releaseUnsaved(incoming.slice(result.addedCount));
    setImages(result.items);
    setImageLimitHit(!result.ok || picked.length > capacity);
  };

  const handleFileInput = (inputEvent: ChangeEvent<HTMLInputElement>) => {
    const files = [...(inputEvent.target.files ?? [])];
    inputEvent.target.value = '';
    ingest(files);
  };

  const handlePaste = (pasteEvent: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(pasteEvent.clipboardData.items)
      .filter(item => item.kind === 'file')
      .map(item => item.getAsFile())
      .filter(isImageFile);
    if (files.length === 0) return; // plain-text paste proceeds normally
    pasteEvent.preventDefault();
    ingest(files);
  };

  const handleDragOver = (dragEvent: DragEvent<HTMLDivElement>) => {
    if (!carriesFiles(dragEvent)) return;
    dragEvent.preventDefault();
    dragEvent.dataTransfer.dropEffect = 'copy';
    if (!dragOver) setDragOver(true);
  };

  const handleDragLeave = (dragEvent: DragEvent<HTMLDivElement>) => {
    const next = dragEvent.relatedTarget;
    if (!(next instanceof Node && dragEvent.currentTarget.contains(next))) setDragOver(false);
  };

  const handleDrop = (dragEvent: DragEvent<HTMLDivElement>) => {
    if (!carriesFiles(dragEvent)) return;
    dragEvent.preventDefault();
    setDragOver(false);
    ingest(Array.from(dragEvent.dataTransfer.files));
  };

  const removeImage = (image: UxLabPersonalNoteImage) => {
    releaseUnsaved([image]);
    setImages(prev => removePersonalNoteImage(prev, image.id));
    setImageLimitHit(false);
  };

  /** Replaces the draft (Clear empties it: Save persists, Cancel restores) and frees session-only URLs. */
  const resetDraft = (next: { markdown: string; images: UxLabPersonalNoteImage[] }) => {
    releaseUnsaved(images);
    setMarkdown(next.markdown);
    setImages(next.images);
    setImageLimitHit(false);
  };

  const backToPreview = () => {
    setEditorTab('edit');
    setMode('preview');
  };

  const cancelEdit = () => {
    // Opened straight into edit: cancelling closes (unmount revokes this session's uncommitted URLs).
    if (initialMode !== 'preview') return onClose();
    resetDraft({ markdown: note?.markdown ?? '', images: [...savedImages] });
    backToPreview();
  };

  const save = () => {
    if (!validation.ok) return;
    media.commit(urlsOf(images));
    onSave(event.id, { markdown, images: [...images] });
    if (initialMode === 'preview') backToPreview();
  };

  const dateRange = formatLocalizedDateRange(event.startDate, event.endDate, event.days, locale);
  const dateLine = [dateRange, event.venue].filter(Boolean).join(' · ');
  const eventContext = (
    <div className="ux-note-event" data-tone={event.palette}>
      <span className="ux-note-event-code ux-num">{event.bannerCode}</span>
      <span className="ux-note-event-text">
        <strong>{event.name}</strong>
        <small>{dateLine}</small>
      </span>
    </div>
  );
  const emptyFallback = (hasImages: boolean) => (hasImages ? null : <p className="ux-note-empty">{t('d1.note.empty')}</p>);

  const previewBody = (
    <div className="ux-note-view">
      {eventContext}
      <SafeMarkdown content={note?.markdown ?? ''} compact headingOffset={1} emptyFallback={emptyFallback(savedImages.length > 0)} />
      {zoomed ? (
        <figure ref={zoomRef} className="ux-note-zoom">
          <button type="button" className="ux-note-zoom-frame" aria-label={t('lab.close')} onClick={() => setZoomId(null)}>
            <NoteImage image={zoomed} event={event} alt={zoomed.caption ?? ''} />
          </button>
          {zoomed.caption ? <figcaption>{zoomed.caption}</figcaption> : null}
        </figure>
      ) : null}
      {savedImages.length > 0 ? (
        <ul className="ux-note-wall">
          {savedImages.map((img, index) => (
            <li key={img.id}>
              <button type="button" className="ux-note-wall-item" aria-pressed={zoomId === img.id}
                aria-label={t('d2.teamDetail.viewImage', { title: img.caption || String(index + 1) })}
                onClick={() => setZoomId(prev => (prev === img.id ? null : img.id))}>
                <NoteImage image={img} event={event} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );

  const editBody = (
    <div className="ux-note-editor">
      {eventContext}
      <div className="ux-note-toolbar">
        <MarkdownModeToggle mode={editorTab} onModeChange={setEditorTab} />
        <span className="ux-note-counter ux-num" data-over={charCount > PERSONAL_NOTE_MAX_CHARS ? 'true' : 'false'}
          title={t('d1.note.charCount', { count: charCount, max: PERSONAL_NOTE_MAX_CHARS })}>
          {charCount} / {PERSONAL_NOTE_MAX_CHARS}
        </span>
      </div>
      {editorTab === 'edit' ? (
        <div className="ux-note-composer" data-drag-over={dragOver ? 'true' : 'false'}
          onDragOver={handleDragOver} onDragLeave={handleDragLeave} onDrop={handleDrop}>
          <textarea
            ref={textareaRef} data-autofocus="" className="ux-input ux-note-textarea" rows={8} value={markdown}
            placeholder={t('d1.note.placeholder')} aria-label={t('d1.note.editTitle')}
            aria-describedby={hintId} aria-invalid={overLimit || undefined}
            onChange={changeEvent => setMarkdown(changeEvent.target.value)} onPaste={handlePaste}
          />
          <div className="ux-note-composer-bar">
            <p id={hintId} className="ux-note-hint">{t(dragOver ? 'd1.note.dropHint' : 'd1.note.hint')}</p>
            <label className="ux-btn ux-btn--ghost ux-btn--icon ux-note-upload-btn" data-disabled={imagesFull ? 'true' : 'false'}
              title={imagesFull ? t('d1.note.errMaxImages', limits) : t('d1.note.uploadImage')}>
              <ImagePlus size={16} aria-hidden="true" />
              <span className="ux-visually-hidden">{t('d1.note.uploadImage')}</span>
              <input type="file" accept="image/*" multiple disabled={imagesFull} className="ux-visually-hidden" onChange={handleFileInput} />
            </label>
          </div>
        </div>
      ) : (
        <section className="ux-note-live" aria-label={t('d1.note.preview')}>
          <SafeMarkdown content={markdown} compact headingOffset={1} emptyFallback={emptyFallback(images.length > 0)} />
        </section>
      )}
      {overLimit ? <p className="ux-error" role="alert">{t('d1.note.errTooLong', { max: PERSONAL_NOTE_MAX_CHARS })}</p> : null}
      {imageLimitHit ? <p className="ux-error" role="alert">{t('d1.note.errMaxImages', limits)}</p> : null}
      {images.length > 0 ? (
        <div className="ux-note-thumbs">
          <span className="ux-note-pill ux-num">{t('d1.note.imageCount', { count: images.length, ...limits })}</span>
          <ul className="ux-note-thumb-list">
            {images.map((img, index) => {
              const removeLabel = t('d1.note.removeImage', { index: index + 1 });
              return (
                <li key={img.id} className="ux-note-thumb">
                  <NoteImage image={img} event={event} />
                  <button type="button" className="ux-btn ux-btn--icon ux-note-thumb-remove"
                    aria-label={removeLabel} title={removeLabel} onClick={() => removeImage(img)}>
                    <X size={14} aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </div>
  );

  const previewFooter = (
    <>
      <button type="button" className="ux-btn ux-btn--ghost" onClick={onClose}>{t('lab.close')}</button>
      {action.kind === 'direct_link' ? (
        <a className="ux-btn" href={action.href} target="_blank" rel="noopener noreferrer">
          <ExternalLink size={15} aria-hidden="true" />
          <span>{t('d1.note.openExternal')}</span>
        </a>
      ) : null}
      <button type="button" className="ux-btn ux-btn--primary" onClick={() => setMode('edit')}>
        <Pencil size={15} aria-hidden="true" />
        <span>{t(action.hasContent ? 'd1.note.edit' : 'd1.note.add')}</span>
      </button>
    </>
  );

  const editFooter = (
    <>
      <button type="button" className="ux-btn ux-btn--ghost" onClick={cancelEdit}>{t('lab.cancel')}</button>
      {draftHasContent ? (
        <button type="button" className="ux-btn ux-btn--ghost ux-note-clear"
          onClick={() => resetDraft({ markdown: '', images: [] })}>
          <Eraser size={15} aria-hidden="true" />
          <span>{t('d1.note.clear')}</span>
        </button>
      ) : null}
      <button type="button" className="ux-btn ux-btn--primary" disabled={!validation.ok} onClick={save}>
        <Check size={15} aria-hidden="true" />
        <span>{t('lab.save')}</span>
      </button>
    </>
  );

  return (
    <UxSheet open title={t(mode === 'edit' ? 'd1.note.editTitle' : 'd1.note.modalTitle')} onClose={onClose}
      footer={mode === 'edit' ? editFooter : previewFooter}>
      {mode === 'edit' ? editBody : previewBody}
    </UxSheet>
  );
}

export default D1PersonalNoteSheet;
