import { useBoothCodeDisplay } from '../BoothCodeDisplay.ts';
import { memo, useMemo } from 'react';
import { Check, Clock, ExternalLink, ImageOff, Loader2, RotateCcw } from 'lucide-react';
import {
  catalogFinderImageDataUrl,
  catalogJobBucket,
  catalogReviewDetails,
  type BatchCatalogJob,
  type CatalogFinderBucket,
  type CatalogFinderSourceTier,
} from '../../lib/booth-catalog-finder.ts';
import { normalizeBoothInfoUrl } from '../../lib/booth-info-url.ts';
import { useTasksMessages, type TasksMessageKey } from '../../i18n/tasks.ts';
import { Button } from '../../ui/index.ts';

export { catalogJobBucket, type CatalogFinderBucket };

const BUCKET_KEYS: Record<CatalogFinderBucket, TasksMessageKey> = {
  high: 'cfBatchConfHigh',
  medium: 'cfBatchConfMedium',
  none: 'cfBatchConfNone',
  queued: 'cfBatchStatusQueued',
  searching: 'cfBatchStatusSearching',
  error: 'cfBatchStatusError',
  saved: 'cfBatchStatusSaved',
};
const TIER_KEYS: Record<Exclude<CatalogFinderSourceTier, 'none'>, TasksMessageKey> = {
  booth_url: 'cfBatchTierBoothUrl',
  x_profile: 'cfBatchTierXProfile',
  x_search: 'cfBatchTierXSearch',
  pixiv: 'cfBatchTierPixiv',
  public_web: 'cfBatchTierPublicWeb',
};
const ERROR_KEYS: Partial<Record<string, TasksMessageKey>> = {
  RATE_LIMITED: 'cfRateLimited',
  QUOTA_EXCEEDED: 'cfQuotaExceeded',
  FORBIDDEN: 'cfForbidden',
  REFUND_PENDING: 'cfRefundPending',
  SEARCH_UNAVAILABLE: 'cfSearchUnavailable',
  STALE: 'cfTargetChanged',
  UNAVAILABLE: 'cfUnavailable',
};

export const catalogFinderErrorKey = (code = ''): TasksMessageKey => ERROR_KEYS[code] ?? 'cfSingleFailed';
export const isCatalogJobSaveable = (job: BatchCatalogJob) => !job.saved && job.status === 'done' && Boolean(job.result?.images.length);

export type CatalogFinderCardProps = {
  job: BatchCatalogJob;
  locked: boolean;
  onPatch: (id: string, next: Partial<BatchCatalogJob>) => void;
  onRetry: (ids: readonly string[]) => void;
  onPreview: (job: BatchCatalogJob, index: number, trigger: HTMLElement) => void;
};

/** Memoised because image data URLs run to megabytes: a progress tick must not re-render every card. */
export const CatalogFinderCard = memo(function CatalogFinderCard({
  job, locked, onPatch, onRetry, onPreview,
}: CatalogFinderCardProps) {
  const { t } = useTasksMessages();
  const displayCode = useBoothCodeDisplay();
  const { booth, result } = job;
  const id = booth.boothId;
  const bucket = catalogJobBucket(job);
  const thumbs = useMemo(() => (result?.images ?? []).slice(0, 3).map(image => catalogFinderImageDataUrl(image)), [result]);
  const sourceHref = normalizeBoothInfoUrl(result?.sourceUrl);
  const place = [booth.hallName, booth.eventDay].filter(Boolean).join(' · ');
  return (
    <li className="bcf-card" data-tone={bucket} data-selected={job.selected || undefined}>
      <label className="bcf-card-head">
        <input
          type="checkbox"
          checked={job.selected}
          disabled={locked || !isCatalogJobSaveable(job)}
          aria-label={t('cfBatchSelectCardAria', { code: displayCode(booth.boothCode) })}
          onChange={event => onPatch(id, { selected: event.target.checked })}
        />
        <span className="bcf-card-title">
          <span className="bcf-code ui-mono">{displayCode(booth.boothCode)}</span>
          {booth.boothName && <span className="bcf-name">{booth.boothName}</span>}
        </span>
        <span className="bcf-badge" data-tone={bucket}>
          {bucket === 'searching' && <Loader2 className="bcf-spin" size={12} aria-hidden="true" />}
          {bucket === 'saved' && <Check size={12} aria-hidden="true" />}
          {(bucket === 'high' || bucket === 'medium') && <span className="bcf-badge-dot" aria-hidden="true" />}
          {t(BUCKET_KEYS[bucket])}
        </span>
      </label>
      {(bucket === 'high' || bucket === 'medium') && isCatalogJobSaveable(job) && (
        <span className="bcf-select-hint" data-tone={bucket}>
          {t(bucket === 'high' ? 'cfBatchHighAutoHint' : 'cfBatchMediumManualHint')}
        </span>
      )}
      {place && <span className="bcf-place ui-num">{place}</span>}
      {thumbs.length > 0 ? (
        <div className="bcf-thumbs" data-count={thumbs.length}>
          {thumbs.map((src, index) => (
            <button
              key={index}
              type="button"
              className="bcf-thumb"
              aria-label={`${t('cfBatchPreviewImageAria')} ${displayCode(booth.boothCode)} ${index + 1}/${thumbs.length}`}
              onClick={event => onPreview(job, index, event.currentTarget)}
            >
              <img src={src} alt="" loading="lazy" decoding="async" draggable={false} />
            </button>
          ))}
        </div>
      ) : (
        <div className="bcf-blank" aria-hidden="true">
          {bucket === 'searching' ? <Loader2 className="bcf-spin" size={20} /> : bucket === 'queued' ? <Clock size={20} /> : <ImageOff size={20} />}
        </div>
      )}
      {result?.editionMismatch && result.detectedEventLabel && (
        <p className="bcf-text" data-tone="medium">{t('cfSingleEditionMismatch', { edition: result.detectedEventLabel })}</p>
      )}
      {result && catalogReviewDetails(result, t) && (
        <p className="bcf-text">{catalogReviewDetails(result, t)}</p>
      )}
      {result?.reason && <p className="bcf-text" data-clamp="" title={result.reason}>{result.reason}</p>}
      {job.status === 'error' && <p className="bcf-text" data-tone="error">{t(catalogFinderErrorKey(job.error))}</p>}
      {result && (result.sourceTier !== 'none' || sourceHref) && (
        <div className="bcf-source">
          {result.sourceTier !== 'none' && <span className="bcf-pill">{t('cfBatchTierLabel', { tier: t(TIER_KEYS[result.sourceTier]) })}</span>}
          {sourceHref && (
            <a className="bcf-link" href={sourceHref} target="_blank" rel="noopener noreferrer">
              {t('cfBatchOpenSource')}<ExternalLink size={12} aria-hidden="true" />
            </a>
          )}
        </div>
      )}
      {!booth.boothInfoUrl && sourceHref && isCatalogJobSaveable(job) && (
        <label className="bcf-apply">
          <input
            type="checkbox"
            checked={job.applySourceUrl}
            disabled={locked}
            onChange={event => onPatch(id, { applySourceUrl: event.target.checked })}
          />
          <span>{t('cfBatchApplyUrlLabel')}</span>
        </label>
      )}
      {job.saveError && <p className="bcf-text" data-tone="error" role="alert">{job.saveError}</p>}
      {(bucket === 'error' || bucket === 'none') && (
        <Button variant="ghost" size="sm" className="bcf-retry" disabled={locked} onClick={() => onRetry([id])}>
          <RotateCcw size={13} aria-hidden="true" />{t('cfBatchSingleRetry')}
        </Button>
      )}
    </li>
  );
});
