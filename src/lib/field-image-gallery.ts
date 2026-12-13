import { useCallback, useMemo, useState } from 'react';
import type { CloudDemandTask, FieldDemandImage } from './cloud-demand.ts';
import type { FieldImageResource } from './field-image-bytes.ts';
import { fieldMediaCache, fieldMediaPathKey } from './field-media-cache.ts';
import { taskBoothPhoto, taskCatalogImages } from './field-task-images.ts';
import type { FieldTaskLocationScope } from './field-task-location.ts';

export const FIELD_MEDIA_LOCAL_URL_PREFIX = 'field-media://';
const DEMAND_IMAGE_BUCKET = 'stallrun-demand-images';

export function fieldMediaLocalUrl(bucket: string, path: string, attempt = 0): string {
  return `${FIELD_MEDIA_LOCAL_URL_PREFIX}${bucket}/${encodeURIComponent(path)}${attempt > 0 ? `#retry=${attempt}` : ''}`;
}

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

export function useFieldImageSource({ client, teamId, eventId, userId }: FieldTaskLocationScope, entries: readonly FieldImageGalleryEntry[]) {
  const [attempt, setAttempt] = useState(0);
  const pathsKey = useMemo(() => JSON.stringify([...new Set(entries.flatMap(
    ({ image }) => image.path ? [image.path] : [],
  ))].sort()), [entries]);
  const cache = fieldMediaCache({ client, teamId, eventId, userId }).urls;

  const images = useMemo(() => entries.map(({ id, kind, label, image }): FieldImageSource => {
    const resource: FieldImageResource = {
      scope: { client, teamId, eventId, userId },
      bucket: DEMAND_IMAGE_BUCKET,
      path: image.path,
    };
    if (image.path) {
      // Expose a stable local-first sentinel URL so mounted views render FieldCachedImage
      // immediately from RAM/IndexedDB without waiting on a signing round-trip.
      const url = fieldMediaLocalUrl(DEMAND_IMAGE_BUCKET, image.path, attempt);
      return { id, kind, label, resource, alt: image.alt || label, url, loading: false, failed: false };
    }
    const url = image.url || undefined;
    return { id, kind, label, resource, alt: image.alt || label, url, loading: false, failed: !url };
  }), [entries, attempt, client, teamId, eventId, userId]);

  const retry = useCallback(() => {
    cache.forget((JSON.parse(pathsKey) as string[]).map(path => fieldMediaPathKey(DEMAND_IMAGE_BUCKET, path)));
    setAttempt(previous => previous + 1);
  }, [cache, pathsKey]);
  return { images, retry };
}
