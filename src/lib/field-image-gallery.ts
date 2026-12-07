import { useCallback, useEffect, useMemo, useState } from 'react';
import type { CloudDemandTask, FieldDemandImage } from './cloud-demand.ts';
import type { FieldImageResource } from './field-image-bytes.ts';
import { fieldMediaCache, fieldMediaPathKey } from './field-media-cache.ts';
import { withFieldRequestDeadline } from './field-operations.ts';
import { taskBoothPhoto, taskCatalogImages } from './field-task-images.ts';
import { signDemandImages, type FieldTaskLocationScope } from './field-task-location.ts';

export type FieldImageGalleryKind = 'catalog' | 'booth' | 'product' | 'actual' | 'note';
export type FieldImageGalleryEntry = {
  id: string;
  kind: FieldImageGalleryKind;
  label: string;
  image: FieldDemandImage;
};

export type FieldImageSource = Omit<FieldImageGalleryEntry, 'image'> & {
  alt: string;
  resource: FieldImageResource;
  url?: string;
  loading: boolean;
  failed: boolean;
};

export function buildFieldImageGallery(rows: readonly CloudDemandTask[]): FieldImageGalleryEntry[] {
  function entries(kind: 'catalog' | 'booth', label: string, images: readonly FieldDemandImage[]) {
    const bySource = new Map<string, FieldDemandImage>();
    for (const image of images) {
      if (image.path) bySource.set(`path:${image.path}`, image);
      else if (image.url) bySource.set(`url:${image.url}`, image);
    }
    return [...bySource].map(([source, image], index): FieldImageGalleryEntry => ({
      id: `${kind}:${source}`, kind, label: `${label} ${index + 1}`, image,
    }));
  }

  const catalog = rows.flatMap(row => taskCatalogImages(row));
  const booths = rows.flatMap(row => {
    const photo = taskBoothPhoto(row);
    return photo ? [photo] : [];
  });
  return [...entries('catalog', '品书图', catalog), ...entries('booth', '摊位图', booths)];
}

type SignedImages = { key: string; client: FieldTaskLocationScope['client']; urls: Map<string, string> };

export function useFieldImageSource({ client, teamId, eventId, userId }: FieldTaskLocationScope, entries: readonly FieldImageGalleryEntry[]) {
  const [attempt, setAttempt] = useState(0);
  const [signed, setSigned] = useState<SignedImages>();
  const pathsKey = useMemo(() => JSON.stringify([...new Set(entries.flatMap(
    ({ image }) => image.path ? [image.path] : [],
  ))].sort()), [entries]);
  const key = JSON.stringify([teamId, eventId, userId, pathsKey, attempt]);
  const cache = fieldMediaCache({ client, teamId, eventId, userId }).urls;
  const available = signed?.client === client && signed.key === key ? signed.urls : undefined;

  useEffect(() => {
    const paths = JSON.parse(pathsKey) as string[];
    if (!paths.length) return;
    const request = new AbortController();
    const images = paths.map(path => ({ path, url: '', alt: '' }));
    void withFieldRequestDeadline(request.signal, signal => signDemandImages({ client, teamId, eventId, userId }, images, signal))
      .then(result => {
        if (!request.signal.aborted) setSigned({ key, client, urls: new Map(result.flatMap(({ path, url }) => path && url ? [[path, url]] : [])) });
      }, () => {
        if (!request.signal.aborted) setSigned({ key, client, urls: new Map() });
      });
    return () => request.abort();
  }, [client, teamId, eventId, userId, key, pathsKey]);

  const images = useMemo(() => entries.map(({ id, kind, label, image }): FieldImageSource => {
    const url = image.path ? (available?.get(image.path) ?? cache.peek(fieldMediaPathKey('stallrun-demand-images', image.path))) : image.url || undefined;
    const loading = Boolean(image.path && !url && !available);
    const resource = { scope: { client, teamId, eventId, userId }, bucket: 'stallrun-demand-images', path: image.path };
    return { id, kind, label, resource, alt: image.alt || label, url, loading, failed: !loading && !url };
  }), [entries, available, cache, client, teamId, eventId, userId]);
  const retry = useCallback(() => {
    cache.forget((JSON.parse(pathsKey) as string[]).map(path => fieldMediaPathKey('stallrun-demand-images', path)));
    setAttempt(previous => previous + 1);
  }, [cache, pathsKey]);
  return { images, retry };
}
