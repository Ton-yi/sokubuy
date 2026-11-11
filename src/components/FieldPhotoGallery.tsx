import { useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { loadFieldPhotos } from '../lib/field-photos.ts';

export default function FieldPhotoGallery({ client, teamId, eventId, userId, taskId }: {
  client: SupabaseClient;
  teamId: string;
  eventId: string;
  userId: string;
  taskId: string;
}) {
  const [photos, setPhotos] = useState<string[]>();
  const [error, setError] = useState('');

  useEffect(() => {
    const request = new AbortController();
    setPhotos(undefined);
    setError('');
    void loadFieldPhotos(client, { teamId, eventId, userId, taskId }, request.signal).then(value => {
      if (!request.signal.aborted) setPhotos(value);
    }).catch(cause => {
      if (!request.signal.aborted) setError(cause instanceof Error ? cause.message : '暂时无法读取实拍图。');
    });
    return () => request.abort();
  }, [client, teamId, eventId, userId, taskId]);

  if (error) return <p className="field-error" role="alert">{error}</p>;
  if (!photos) return <p role="status">正在读取照片…</p>;
  return <FieldImageGallery images={photos.map((url, index) => ({ url, alt: '实拍图 ' + (index + 1) }))} />;
}

export function FieldImageGallery({ images }: { images: readonly { url: string; alt: string }[] }) {
  return images.length ? <div className="live-field-gallery">{images.map((image, index) => <a key={image.url + index}
    href={image.url} target="_blank" rel="noreferrer"><img src={image.url} alt={image.alt || '任务图片 ' + (index + 1)}
      loading="lazy" referrerPolicy="no-referrer" /></a>)}</div> : <p className="field-shared-empty">这项任务还没有此类图片。</p>;
}
