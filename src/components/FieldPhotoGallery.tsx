import type { FieldImageResource } from '../lib/field-image-bytes.ts';
import FieldCachedImage from './FieldCachedImage.tsx';
import { useEffect, useMemo, useState, type MouseEventHandler } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { loadFieldPhotos, type FieldPhoto } from '../lib/field-photos.ts';
import FieldImageViewer, { type ImageViewerEntry } from './FieldImageViewer.tsx';
import './field-image-gallery.css';

export default function FieldPhotoGallery({ client, teamId, eventId, userId, taskId }: {
  client: SupabaseClient;
  teamId: string;
  eventId: string;
  userId: string;
  taskId: string;
}) {
  const scope = useMemo(() => ({ client, teamId, eventId, userId, taskId }), [client, teamId, eventId, userId, taskId]);
  const [result, setResult] = useState<{ scope: typeof scope; photos: FieldPhoto[]; error?: string }>();
  const [attempt, setAttempt] = useState(0);
  const current = result?.scope === scope ? result : undefined;

  useEffect(() => {
    const request = new AbortController();
    void loadFieldPhotos(scope.client, scope, request.signal).then(photos => {
      if (!request.signal.aborted) setResult({ scope, photos });
    }).catch(cause => {
      if (!request.signal.aborted) setResult({ scope, photos: [], error: cause instanceof Error ? cause.message : '暂时无法读取实拍图。' });
    });
    return () => request.abort();
  }, [scope, attempt]);

  if (!current) return <p role="status">正在读取照片…</p>;
  return <>
    {current.error && <p className="field-error" role="alert">{current.error}</p>}
    <FieldImageGallery images={current.photos} label="实拍图" empty={current.error ? null : undefined}
      onRetry={() => setAttempt(previous => previous + 1)} />
  </>;
}

export function FieldGalleryThumbnail({ url, label, onClick, resource }: {
  url: string; resource?: FieldImageResource; label: string; onClick: MouseEventHandler<HTMLButtonElement>;
}) {
  return <button type="button" className="field-gallery-thumbnail" aria-label={`查看${label}`} data-no-swipe onClick={onClick}>
    <FieldCachedImage resource={resource} src={url} alt="" draggable={false} loading="lazy" referrerPolicy="no-referrer" />
  </button>;
}

export function FieldImageGallery({ images, label, className = 'live-field-gallery', textButtons = false, onRetry,
  empty = '这项任务还没有此类图片。' }: {
  images: readonly { id?: string; url: string; alt?: string; resource?: FieldImageResource }[]; label: string; className?: string;
  textButtons?: boolean; empty?: string | null; onRetry?: () => void;
}) {
  const [opening, setOpening] = useState<{ entries: ImageViewerEntry[]; id: string; trigger: HTMLButtonElement }>();
  const entries = images.map(({ id, url, alt, resource }, index) => ({ resource, id: id ?? String(index), label: `${label} ${index + 1}`, alt, url }));
  const viewerEntries = onRetry ? opening?.entries.map(entry => {
    const url = entries.find(image => image.id === entry.id)?.url;
    return { ...entry, url, failed: !url };
  }) : opening?.entries;
  return <>
    {entries.length ? <div className={className} role="group" aria-label={label}>{entries.map(entry => {
      const open: MouseEventHandler<HTMLButtonElement> = event => setOpening({ entries, id: entry.id, trigger: event.currentTarget });
      return textButtons
        ? <button key={entry.id} className="text-button" type="button" data-no-swipe onClick={open}>{entry.alt || `查看${entry.label}`}</button>
        : <FieldGalleryThumbnail key={entry.id} url={entry.url} resource={entry.resource} label={entry.alt || entry.label} onClick={open} />;
    })}</div> : empty && <p className="field-shared-empty">{empty}</p>}
    {opening && viewerEntries && <FieldImageViewer entries={viewerEntries} initialImageId={opening.id}
      onRetry={onRetry} onClose={() => setOpening(undefined)} restoreTo={opening.trigger} />}
  </>;
}
