import { useCallback, useEffect, useRef, useState } from 'react';
import { withFieldRequestDeadline } from '../lib/field-operations.ts';
import FieldImageViewer from './FieldImageViewer.tsx';
import { useFieldDeepMessages } from '../i18n/field-deep.ts';

type LoadImage = (id: string, signal: AbortSignal) => Promise<Blob>;
type OpenImage = { id: string; url?: string; readThumbnail?: () => Promise<Blob>; opener: HTMLButtonElement };
type ThumbnailRequest = { controller: AbortController; download: Promise<Blob>; url?: string };

function AttachmentThumbnail({ id, label, loadImage, onOpen }: {
  id: string;
  label: string;
  loadImage: LoadImage;
  onOpen: (image: OpenImage) => void;
}) {
  const { t } = useFieldDeepMessages();
  const target = useRef<HTMLButtonElement>(null);
  const inFlight = useRef<ThumbnailRequest>(undefined);
  const [result, setResult] = useState<{ loadImage: LoadImage; loading?: boolean; url?: string }>();
  const current = result?.loadImage === loadImage ? result : undefined;
  const url = current?.url;
  const failed = Boolean(current && !current.loading && !url);

  const readThumbnail = useCallback(() => {
    if (inFlight.current) return inFlight.current.download;
    const controller = new AbortController();
    const download = loadImage(id, controller.signal);
    const request: ThumbnailRequest = { controller, download };
    inFlight.current = request;
    setResult({ loadImage, loading: true });
    void download.then(blob => {
      if (controller.signal.aborted) return;
      request.url = URL.createObjectURL(blob);
      setResult({ loadImage, url: request.url });
    }).catch(() => {
      if (controller.signal.aborted) return;
      inFlight.current = undefined;
      setResult({ loadImage });
    });
    return download;
  }, [id, loadImage]);

  useEffect(() => {
    if (!target.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        observer.disconnect();
        void readThumbnail();
      }
    }, { rootMargin: '80px' });
    observer.observe(target.current);
    return () => observer.disconnect();
  }, [readThumbnail]);

  useEffect(() => () => {
    const request = inFlight.current;
    inFlight.current = undefined;
    request?.controller.abort();
    if (request?.url) URL.revokeObjectURL(request.url);
  }, [readThumbnail]);

  return <button ref={target} className="field-chat-image" type="button" data-no-swipe
    aria-label={failed ? t('attachRetryLabel', { label }) : t('boothViewLabel', { label })} aria-haspopup="dialog" onClick={event => {
      onOpen({ id, url, readThumbnail: url ? undefined : readThumbnail, opener: event.currentTarget });
    }}>
    {url ? <img src={url} alt={label} draggable={false} decoding="async" /> : failed ? t('attachRetryText') : <span className="field-chat-image-placeholder" aria-hidden="true" />}
  </button>;
}

export default function FieldAttachmentGallery({ paths, label, loadImage, active = true }: {
  paths: readonly string[];
  label: string;
  loadImage: LoadImage;
  active?: boolean;
}) {
  const requestImage = useCallback<LoadImage>((id, signal) =>
    withFieldRequestDeadline(signal, request => loadImage(id, request)), [loadImage]);
  const [opened, setOpened] = useState<(OpenImage & { source: LoadImage })>();
  const selected = active && opened?.source === requestImage && paths.includes(opened.id) ? opened : undefined;
  const loadForViewer = useCallback<LoadImage>((id, signal) => {
    if (id === selected?.id && selected.readThumbnail) return selected.readThumbnail();
    return requestImage(id, signal);
  }, [requestImage, selected]);

  useEffect(() => {
    if (!selected && opened) setOpened(undefined);
  }, [selected, opened]);

  return <div className="field-chat-images">
    {paths.map((id, index) => <AttachmentThumbnail key={id} id={id} label={`${label} ${index + 1}`}
      loadImage={requestImage} onOpen={image => setOpened({ ...image, source: requestImage })} />)}
    {selected && <FieldImageViewer entries={paths.map((id, index) => ({
      id, label: `${label} ${index + 1}`, url: id === selected.id ? selected.url : undefined,
    }))} initialImageId={selected.id} loadImage={loadForViewer} restoreTo={selected.opener} onClose={() => setOpened(undefined)} />}
  </div>;
}
