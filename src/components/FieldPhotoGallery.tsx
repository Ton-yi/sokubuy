import type { FieldImageResource } from '../lib/field-image-bytes.ts';
import FieldCachedImage from './FieldCachedImage.tsx';
import { useCallback, useEffect, useMemo, useState, type MouseEventHandler } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ImageOff } from 'lucide-react';
import type { CloudDemandTask } from '../lib/cloud-demand.ts';
import { useFieldImageSource } from '../lib/field-image-gallery.ts';
import { fieldMediaCache, fieldMediaPathKey } from '../lib/field-media-cache.ts';
import { withFieldRequestDeadline } from '../lib/field-operations.ts';
import { loadFieldPhotos, type FieldPhoto } from '../lib/field-photos.ts';
import type { FieldTaskLocationScope } from '../lib/field-task-location.ts';
import {
  buildTaskDemandGalleryEntries, buildUnifiedTaskImages, resolveUnifiedTaskImages, shouldRenderUnifiedTaskGallery,
} from '../lib/field-task-images.ts';
import FieldImageViewer, { type ImageViewerEntry } from './FieldImageViewer.tsx';
import { useFieldDeepMessages } from '../i18n/field-deep.ts';
import { fieldDeepTaskImageCategoryLabel } from '../i18n/field-deep-format.ts';
import './field-image-gallery.css';

export default function FieldPhotoGallery({ client, teamId, eventId, userId, taskId }: {
  client: SupabaseClient;
  teamId: string;
  eventId: string;
  userId: string;
  taskId: string;
}) {
  const { t } = useFieldDeepMessages();
  const scope = useMemo(() => ({ client, teamId, eventId, userId, taskId }), [client, teamId, eventId, userId, taskId]);
  const [result, setResult] = useState<{ scope: typeof scope; photos: FieldPhoto[]; error?: string }>();
  const [attempt, setAttempt] = useState(0);
  const current = result?.scope === scope ? result : undefined;

  useEffect(() => {
    const request = new AbortController();
    void loadFieldPhotos(scope.client, scope, request.signal).then(photos => {
      if (!request.signal.aborted) setResult({ scope, photos });
    }).catch(cause => {
      if (!request.signal.aborted) setResult({ scope, photos: [], error: cause instanceof Error ? cause.message : t('photoLoadError') });
    });
    return () => request.abort();
  }, [scope, attempt, t]);

  if (!current) return <p role="status">{t('photoLoading')}</p>;
  return <>
    {current.error && <p className="field-error" role="alert">{current.error}</p>}
    <FieldImageGallery images={current.photos} label={t('boothMediaPhoto')} empty={current.error ? null : undefined}
      onRetry={() => setAttempt(previous => previous + 1)} />
  </>;
}

export function FieldGalleryThumbnail({ url, label, onClick, resource }: {
  url: string; resource?: FieldImageResource; label: string; onClick: MouseEventHandler<HTMLButtonElement>;
}) {
  const { t } = useFieldDeepMessages();
  return <button type="button" className="field-gallery-thumbnail" aria-label={t('boothViewLabel', { label })} data-no-swipe onClick={onClick}>
    <FieldCachedImage resource={resource} src={url} alt="" draggable={false} loading="lazy" referrerPolicy="no-referrer" />
  </button>;
}

export function FieldImageGallery({ images, label, className = 'live-field-gallery', textButtons = false, onRetry,
  empty }: {
  images: readonly { id?: string; url: string; alt?: string; resource?: FieldImageResource }[]; label: string; className?: string;
  textButtons?: boolean; empty?: string | null; onRetry?: () => void;
}) {
  const { t } = useFieldDeepMessages();
  const resolvedEmpty = empty === undefined ? t('photoGalleryEmpty') : empty;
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
        ? <button key={entry.id} className="text-button" type="button" data-no-swipe onClick={open}>{entry.alt || t('boothViewLabel', { label: entry.label })}</button>
        : <FieldGalleryThumbnail key={entry.id} url={entry.url} resource={entry.resource} label={entry.alt || entry.label} onClick={open} />;
    })}</div> : resolvedEmpty && <p className="field-shared-empty">{resolvedEmpty}</p>}
    {opening && viewerEntries && <FieldImageViewer entries={viewerEntries} initialImageId={opening.id}
      onRetry={onRetry} onClose={() => setOpening(undefined)} restoreTo={opening.trigger} />}
  </>;
}

type UnifiedFieldPhotoResult = {
  client: SupabaseClient;
  key: string;
  attempt: number;
  photos: FieldPhoto[];
  error?: string;
};

/**
 * Flat, category-captioned gallery of every image tied to a task (品书图 / 商品图 /
 * 现场图 / 备注图 / 摊位图). Renders nothing at all when the task has no images and
 * no load error, so image-less rows keep a zero-height footprint.
 */
export function UnifiedTaskImageGallery({ scope, taskId, task, className }: {
  scope: FieldTaskLocationScope;
  taskId: string;
  task?: CloudDemandTask;
  className?: string;
}) {
  const { locale, t } = useFieldDeepMessages();
  const { client, teamId, eventId, userId } = scope;
  const demandEntries = useMemo(() => buildTaskDemandGalleryEntries(task), [task]);
  const signedDemand = useFieldImageSource(scope, demandEntries);
  const retryDemand = signedDemand.retry;

  const [fieldAttempt, setFieldAttempt] = useState(0);
  const [retryNonce, setRetryNonce] = useState(0);
  const [brokenThumbs, setBrokenThumbs] = useState<ReadonlySet<string>>(() => new Set());
  const [fieldResult, setFieldResult] = useState<UnifiedFieldPhotoResult>();
  const scopeKey = JSON.stringify([teamId, eventId, userId, taskId]);
  // Results are only trusted for the exact client + row they were loaded for, so switching rows never flashes
  // another task's photos. During a same-row retry the last good photos (or error banner) stay mounted until
  // the new attempt settles, avoiding focus loss and layout collapse.
  const sameRowField = fieldResult && fieldResult.client === client && fieldResult.key === scopeKey ? fieldResult : undefined;
  const fieldPhotos = sameRowField?.photos;
  const photoError = sameRowField?.error ?? null;
  const retryingField = Boolean(photoError && sameRowField && sameRowField.attempt < fieldAttempt);

  useEffect(() => {
    const request = new AbortController();
    const key = scopeKey;
    const attempt = fieldAttempt;
    void withFieldRequestDeadline(request.signal, signal =>
      loadFieldPhotos(client, { teamId, eventId, userId, taskId }, signal))
      .then(photos => {
        if (!request.signal.aborted) setFieldResult({ client, key, attempt, photos });
      }, cause => {
        if (!request.signal.aborted) {
          setFieldResult({ client, key, attempt, photos: [],
            error: cause instanceof Error && cause.message ? cause.message : t('photoUnifiedLoadError') });
        }
      });
    return () => request.abort();
  }, [client, teamId, eventId, userId, taskId, scopeKey, fieldAttempt, t]);

  const resolved = useMemo(
    () => resolveUnifiedTaskImages(buildUnifiedTaskImages(task, fieldPhotos ?? []), signedDemand.images),
    [task, fieldPhotos, signedDemand.images],
  );
  const localizedResolved = useMemo(() => locale === 'zh-CN' ? resolved : resolved.map(item => {
    const categoryLabel = fieldDeepTaskImageCategoryLabel(item.category, locale);
    const viewerLabel = item.viewerLabel.startsWith(item.categoryLabel)
      ? categoryLabel + item.viewerLabel.slice(item.categoryLabel.length)
      : item.viewerLabel;
    return { ...item, categoryLabel, viewerLabel };
  }), [resolved, locale]);
  const viewerEntries = useMemo(() => localizedResolved.map((item): ImageViewerEntry => ({
    id: item.id, label: item.viewerLabel, alt: item.alt, url: item.url,
    loading: item.loading, failed: item.failed, resource: item.resource,
  })), [localizedResolved]);

  const [opening, setOpening] = useState<{ taskId: string; id: string; trigger: HTMLButtonElement }>();
  const activeOpening = opening?.taskId === taskId ? opening : undefined;

  const handleRetry = useCallback(() => {
    const fieldPaths = (fieldPhotos ?? []).flatMap(photo => {
      const path = photo.resource?.path?.trim();
      return path ? [fieldMediaPathKey('stallrun-field-photos', path)] : [];
    });
    if (fieldPaths.length) {
      fieldMediaCache({ client, teamId, eventId, userId }).urls.forget(fieldPaths);
    }
    setBrokenThumbs(new Set());
    setRetryNonce(previous => previous + 1);
    retryDemand();
    setFieldAttempt(previous => previous + 1);
  }, [client, teamId, eventId, userId, fieldPhotos, retryDemand]);

  if (!shouldRenderUnifiedTaskGallery({ items: resolved, error: photoError })) return null;

  return <section className={'desktop-ledger-media' + (className ? ` ${className}` : '')} aria-label={t('photoUnifiedSectionAria')}>
    {localizedResolved.length > 0 && <div className="desktop-ledger-media-grid" role="group" aria-label={t('photoUnifiedGridAria')}>
      {localizedResolved.map(item => {
        const thumbKey = `${scopeKey}\0${item.id}\0${item.url ?? ''}\0${retryNonce}`;
        const thumbBroken = brokenThumbs.has(thumbKey);
        const ready = Boolean(item.url && !item.failed && !thumbBroken);
        const pending = !ready && !thumbBroken && item.loading && !item.url;
        return <button key={item.id} type="button" className="desktop-ledger-media-tile" data-category={item.category}
          aria-label={t('boothViewLabel', { label: item.viewerLabel })} data-no-swipe
          onClick={event => setOpening({ taskId, id: item.id, trigger: event.currentTarget })}>
          <span className="desktop-ledger-media-thumb">
            {ready
              ? <FieldCachedImage key={`${item.id}:${retryNonce}`} resource={item.resource} src={item.url!} alt=""
                draggable={false} loading="lazy" referrerPolicy="no-referrer"
                onError={() => setBrokenThumbs(previous => previous.has(thumbKey) ? previous : new Set(previous).add(thumbKey))} />
              : pending
                ? <span className="desktop-ledger-media-skeleton" aria-hidden="true" />
                : <span className="desktop-ledger-media-fallback"><ImageOff size={16} strokeWidth={1.75} aria-hidden="true" /></span>}
          </span>
          <span className="desktop-ledger-media-label">{item.categoryLabel}</span>
        </button>;
      })}
    </div>}
    {photoError && <div className="desktop-ledger-media-error" role="alert">
      <span>{photoError}</span>
      <button type="button" disabled={retryingField} onClick={handleRetry}>{retryingField ? t('photoUnifiedRetrying') : t('boothRetryBtn')}</button>
    </div>}
    {activeOpening && <FieldImageViewer entries={viewerEntries} initialImageId={activeOpening.id}
      restoreTo={activeOpening.trigger} onRetry={handleRetry} onClose={() => setOpening(undefined)} />}
  </section>;
}
