import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ImagePlus, X } from 'lucide-react';
import type { EntryDraftImage } from '../../lib/task-entry-multi-customer.ts';
import { useTasksMessages } from '../../i18n/tasks.ts';
import FieldImageViewer, { type ImageViewerEntry } from '../FieldImageViewer.tsx';

export type DraftImage = EntryDraftImage;
export const ENTRY_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'] as const;

export function ImagePicker({ label, disabled, onFiles }: { label: string; disabled?: boolean; onFiles: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return <>
    <button type="button" className="task-entry-icon" aria-label={label} title={label} disabled={disabled} onClick={() => input.current?.click()}>
      <ImagePlus size={15} aria-hidden="true" />
    </button>
    <input ref={input} type="file" accept={ENTRY_IMAGE_TYPES.join(',')} multiple hidden disabled={disabled} onChange={event => {
      onFiles(Array.from(event.currentTarget.files ?? []));
      event.currentTarget.value = '';
    }} />
  </>;
}

/** 商品名框内嵌的上传按钮：按下时不抢走输入框焦点，选图后可继续输入。 */
export function InlineImageUpload({ label, onFiles }: { label: string; onFiles: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return <>
    <button type="button" className="task-entry-inline-upload" aria-label={label} title={label}
      onMouseDown={event => event.preventDefault()} onPointerDown={event => event.preventDefault()}
      onClick={() => input.current?.click()}>
      <ImagePlus size={15} aria-hidden="true" />
    </button>
    <input ref={input} type="file" accept={ENTRY_IMAGE_TYPES.join(',')} multiple hidden onChange={event => {
      onFiles(Array.from(event.currentTarget.files ?? []));
      event.currentTarget.value = '';
    }} />
  </>;
}

function DraftImagePreview({ image, disabled, onRemove, onOpen }: {
  image: DraftImage; disabled?: boolean; onRemove: () => void; onOpen: (opener: HTMLElement) => void;
}) {
  const { t } = useTasksMessages();
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const next = URL.createObjectURL(image.file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [image.file]);
  const name = image.file.name || t('teImgPastedDefault');
  return <li title={name}>
    <button type="button" className="task-entry-image-thumb" aria-label={t('teImgViewAria', { name })} onClick={event => onOpen(event.currentTarget)}>
      {url && !failed ? <img src={url} alt="" onError={() => setFailed(true)} /> : <span>{name}</span>}
    </button>
    <button type="button" className="task-entry-icon task-entry-image-remove" aria-label={t('teImgRemoveAria', { name })} disabled={disabled} onClick={onRemove}>
      <X size={12} aria-hidden="true" />
    </button>
  </li>;
}

function DraftImageViewer({ images, label, initialId, restoreTo, onClose }: {
  images: readonly DraftImage[]; label: string; initialId: number; restoreTo: HTMLElement | null; onClose: () => void;
}) {
  const { t } = useTasksMessages();
  const [entries, setEntries] = useState<ImageViewerEntry[]>([]);
  useEffect(() => {
    const urls = images.map(image => URL.createObjectURL(image.file));
    setEntries(images.map((image, index) => ({
      id: String(image.id), label, alt: image.file.name || t('teImgPastedDefault'), url: urls[index],
    })));
    return () => urls.forEach(url => URL.revokeObjectURL(url));
  }, [images, label, t]);
  useEffect(() => { if (!images.length) onClose(); }, [images.length, onClose]);
  if (!entries.length) return null;
  return <FieldImageViewer entries={entries} initialImageId={String(initialId)} restoreTo={restoreTo} onClose={onClose} />;
}

export function DraftImages({ images, label, disabled, onRemove, children }: {
  images: DraftImage[]; label: string; disabled?: boolean; children?: ReactNode; onRemove: (id: number) => void;
}) {
  const [viewer, setViewer] = useState<{ id: number; opener: HTMLElement } | null>(null);
  if (!images.length) return null;
  return <>
    <ul className="task-entry-images">
      {images.map(image => <DraftImagePreview key={image.id} image={image} disabled={disabled} onRemove={() => onRemove(image.id)}
        onOpen={opener => setViewer({ id: image.id, opener })} />)}
      {children && <li className="task-entry-images__toggle">{children}</li>}
    </ul>
    {viewer && <DraftImageViewer images={images} label={label} initialId={viewer.id} restoreTo={viewer.opener}
      onClose={() => setViewer(null)} />}
  </>;
}
