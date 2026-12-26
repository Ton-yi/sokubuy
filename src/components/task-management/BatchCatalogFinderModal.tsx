import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Check, Clock, ExternalLink, ImageOff, Loader2, Pause, Play, RotateCcw, Sparkles } from 'lucide-react';
import {
  buildCatalogFinderDraft, catalogFinderImageDataUrl, findBoothCatalog, runConcurrentCatalogQueue, sortBatchCatalogJobsForReview,
  catalogReviewDetails, catalogTargetMatches, reconcileCatalogJob,
  type BatchCatalogJob, type CatalogFinderConfidence, type CatalogFinderSourceTier, type MissingCatalogBooth,
} from '../../lib/booth-catalog-finder.ts';
import { normalizeBoothInfoUrl } from '../../lib/booth-info-url.ts';
import { BoothManagementConflictError, type BoothManagementDraft } from '../../lib/booth-management.ts';
import type { TaskManagementScope } from '../../lib/task-management.ts';
import { useTasksMessages, type TasksMessageKey } from '../../i18n/tasks.ts';
import {
  Button, Dialog, DialogCompactHeader, DialogContent, DialogDescription, DialogScrollBody, DialogStickyFooter, DialogTitle,
} from '../../ui/index.ts';
import type { ImageViewerEntry } from '../FieldImageViewer.tsx';
import './batch-catalog-finder.css';

const FieldImageViewer = lazy(() => import('../FieldImageViewer.tsx'));

export type BatchCatalogFinderModalProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  scope: TaskManagementScope;
  /** Pass the live list: a booth that leaves it (someone else added images) is neither searched nor overwritten. */
  booths: readonly MissingCatalogBooth[];
  /** Optional single-booth focus mode: auto-starts search for just this booth when opened. */
  initialBoothId?: string | null;
  revision: string;
  scene: 'crisp' | 'expressive';
  onSaveBooth: (draft: BoothManagementDraft, physicalBoothId: string, signal: AbortSignal) => Promise<string>;
  onBatchSaved: (summary: { savedCount: number; failedCount: number }) => void;
};

type Bucket = CatalogFinderConfidence | 'queued' | 'searching' | 'error' | 'saved';
type Filter = 'all' | CatalogFinderConfidence;
type Viewer = { entries: ImageViewerEntry[]; id: string; trigger: HTMLElement };

/** The Escape / backdrop tap that closes the lightbox must not also close the workbench. */
const VIEWER_GRACE_MS = 300;
const FILTERS = [
  ['all', 'cfBatchFilterAll'], ['medium', 'cfBatchFilterMedium'], ['high', 'cfBatchFilterHigh'], ['none', 'cfBatchFilterNone'],
] as const satisfies readonly (readonly [Filter, TasksMessageKey])[];
const BUCKET_KEYS: Record<Bucket, TasksMessageKey> = {
  high: 'cfBatchConfHigh', medium: 'cfBatchConfMedium', none: 'cfBatchConfNone', queued: 'cfBatchStatusQueued',
  searching: 'cfBatchStatusSearching', error: 'cfBatchStatusError', saved: 'cfBatchStatusSaved',
};
const TIER_KEYS: Record<Exclude<CatalogFinderSourceTier, 'none'>, TasksMessageKey> = {
  booth_url: 'cfBatchTierBoothUrl', x_profile: 'cfBatchTierXProfile', x_search: 'cfBatchTierXSearch',
  pixiv: 'cfBatchTierPixiv', public_web: 'cfBatchTierPublicWeb',
};
const ERROR_KEYS: Partial<Record<string, TasksMessageKey>> = {
  QUOTA_EXCEEDED: 'cfQuotaExceeded', FORBIDDEN: 'cfForbidden', UNAVAILABLE: 'cfUnavailable',
  REFUND_PENDING: 'cfRefundPending', SEARCH_UNAVAILABLE: 'cfSearchUnavailable',
  RATE_LIMITED: 'cfRateLimited', STALE: 'cfTargetChanged',
};

const errorKey = (code = ''): TasksMessageKey => ERROR_KEYS[code] ?? 'cfSingleFailed';
const boothIds = (jobs: readonly BatchCatalogJob[]) => jobs.map(job => job.booth.boothId);
const isSaveable = (job: BatchCatalogJob) => !job.saved && job.status === 'done' && Boolean(job.result?.images.length);
const bucketOf = (job: BatchCatalogJob): Bucket =>
  job.saved ? 'saved' : job.status === 'done' ? job.result?.confidence ?? 'none' : job.status;
/** The page snapshot can lag behind our own last save, so continue from whichever revision is higher. */
const newerRevision = (saved: string, current: string) =>
  /^\d+$/.test(saved) && /^\d+$/.test(current) && BigInt(saved) > BigInt(current) ? saved : current;

type CardProps = {
  job: BatchCatalogJob;
  locked: boolean;
  onPatch: (id: string, next: Partial<BatchCatalogJob>) => void;
  onRetry: (ids: readonly string[]) => void;
  onPreview: (job: BatchCatalogJob, index: number, trigger: HTMLElement) => void;
};

/** Memoised because image data URLs run to megabytes: a progress tick must not re-render every card. */
const CatalogCard = memo(function CatalogCard({ job, locked, onPatch, onRetry, onPreview }: CardProps) {
  const { t } = useTasksMessages();
  const { booth, result } = job;
  const id = booth.boothId;
  const bucket = bucketOf(job);
  const thumbs = useMemo(() => (result?.images ?? []).slice(0, 3).map(image => catalogFinderImageDataUrl(image)), [result]);
  const sourceHref = normalizeBoothInfoUrl(result?.sourceUrl);
  const place = [booth.hallName, booth.eventDay].filter(Boolean).join(' · ');
  return <li className="bcf-card" data-tone={bucket} data-selected={job.selected || undefined}>
    <label className="bcf-card-head">
      <input type="checkbox" checked={job.selected} disabled={locked || !isSaveable(job)}
        aria-label={t('cfBatchSelectCardAria', { code: booth.boothCode })}
        onChange={event => onPatch(id, { selected: event.target.checked })} />
      <span className="bcf-card-title">
        <span className="bcf-code ui-mono">{booth.boothCode}</span>
        {booth.boothName && <span className="bcf-name">{booth.boothName}</span>}
      </span>
      <span className="bcf-badge" data-tone={bucket}>
        {bucket === 'searching' && <Loader2 className="bcf-spin" size={12} aria-hidden="true" />}
        {bucket === 'saved' && <Check size={12} aria-hidden="true" />}
        {t(BUCKET_KEYS[bucket])}
      </span>
    </label>
    {place && <span className="bcf-place ui-num">{place}</span>}
    {thumbs.length > 0
      ? <div className="bcf-thumbs" data-count={thumbs.length}>
        {thumbs.map((src, index) => <button key={index} type="button" className="bcf-thumb"
          aria-label={`${t('cfBatchPreviewImageAria')} ${booth.boothCode} ${index + 1}/${thumbs.length}`}
          onClick={event => onPreview(job, index, event.currentTarget)}>
          <img src={src} alt="" loading="lazy" decoding="async" draggable={false} />
        </button>)}
      </div>
      : <div className="bcf-blank" aria-hidden="true">
        {bucket === 'searching' ? <Loader2 className="bcf-spin" size={20} /> : bucket === 'queued' ? <Clock size={20} /> : <ImageOff size={20} />}
      </div>}
    {result?.editionMismatch && result.detectedEventLabel && <p className="bcf-text" data-tone="medium">
      {t('cfSingleEditionMismatch', { edition: result.detectedEventLabel })}
    </p>}
    {result?.reason && <p className="bcf-text" data-clamp="" title={result.reason}>{result.reason}</p>}
    {result && <p className="bcf-text">{catalogReviewDetails(result, t)}</p>}
    {job.status === 'error' && <p className="bcf-text" data-tone="error">{t(errorKey(job.error))}</p>}
    {result && (result.sourceTier !== 'none' || sourceHref) && <div className="bcf-source">
      {result.sourceTier !== 'none' && <span className="bcf-pill">{t('cfBatchTierLabel', { tier: t(TIER_KEYS[result.sourceTier]) })}</span>}
      {sourceHref && <a className="bcf-link" href={sourceHref} target="_blank" rel="noopener noreferrer">
        {t('cfBatchOpenSource')}<ExternalLink size={12} aria-hidden="true" />
      </a>}
    </div>}
    {!booth.boothInfoUrl && sourceHref && isSaveable(job) && <label className="bcf-apply">
      <input type="checkbox" checked={job.applySourceUrl} disabled={locked}
        onChange={event => onPatch(id, { applySourceUrl: event.target.checked })} />
      <span>{t('cfBatchApplyUrlLabel')}</span>
    </label>}
    {job.saveError && <p className="bcf-text" data-tone="error" role="alert">{job.saveError}</p>}
    {(bucket === 'error' || bucket === 'none') && <Button variant="ghost" size="sm" className="bcf-retry" disabled={locked}
      onClick={() => onRetry([id])}>
      <RotateCcw size={13} aria-hidden="true" />{t('cfBatchSingleRetry')}
    </Button>}
  </li>;
});

type WorkbenchProps = BatchCatalogFinderModalProps & { canClose: RefObject<() => boolean> };

function Workbench({ onOpenChange, scope, booths, initialBoothId, revision, onSaveBooth, onBatchSaved, canClose }: WorkbenchProps) {
  const { t, locale } = useTasksMessages();
  // Captured once: the host may clear `initialBoothId` while the dialog is still animating out.
  const [single] = useState(() => Boolean(initialBoothId));
  const [jobs, setJobs] = useState<BatchCatalogJob[]>(() => booths
    .filter(booth => !initialBoothId || booth.boothId === initialBoothId)
    .map((booth): BatchCatalogJob => ({ booth, status: 'queued', selected: false, applySourceUrl: true })));
  const [running, setRunning] = useState(() => single && jobs.length > 0);
  const [paused, setPaused] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
  const [saving, setSaving] = useState<{ done: number; total: number } | null>(null);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const [viewer, setViewer] = useState<Viewer | null>(null);
  const viewerClosedAt = useRef(-Infinity);
  const jobsRef = useRef(jobs);
  const pausedRef = useRef(false);
  const backlog = useRef<string[]>([]);
  const searchAbort = useRef<AbortController | null>(null);
  const saveAbort = useRef<AbortController | null>(null);
  const savedRevision = useRef('');
  const missing = useMemo(() => new Map(booths.map(booth => [booth.boothId, booth])), [booths]);
  const live = { scope, missing, revision, onSaveBooth, onBatchSaved, locale, t };
  const latest = useRef(live);
  latest.current = live;

  const update = useCallback((change: (job: BatchCatalogJob) => BatchCatalogJob) => {
    jobsRef.current = jobsRef.current.map(change);
    setJobs(jobsRef.current);
  }, []);
  const patch = useCallback((id: string, next: Partial<BatchCatalogJob>) => {
    update(job => job.booth.boothId === id ? { ...job, ...next } : job);
  }, [update]);
  const setPause = useCallback((next: boolean) => {
    pausedRef.current = next;
    setPaused(next);
  }, []);

  const search = useCallback(async (id: string, signal: AbortSignal) => {
    const { scope, missing, locale, t } = latest.current;
    const booth = missing.get(id);
    if (!booth) { patch(id, { status: 'done' }); return; }
    patch(id, { booth, status: 'searching' });
    try {
      const result = await findBoothCatalog(scope, { ...booth, locale }, signal);
      if (!signal.aborted) update(job => job.booth.boothId !== id ? job : reconcileCatalogJob({
        ...job, booth, status: 'done', result, selected: result.confidence === 'high' && result.images.length > 0,
      }, latest.current.missing.get(id)));
    } catch (cause) {
      if (signal.aborted) return;
      const code = cause instanceof Error ? cause.message : '';
      patch(id, { status: 'error', error: code });
      // Every remaining booth would fail the same way, so hold the queue until someone resumes it.
      if (code === 'QUOTA_EXCEEDED' || code === 'RATE_LIMITED' || code === 'FORBIDDEN') {
        setPause(true);
        setNotice({ text: t(errorKey(code)), error: true });
      }
    }
  }, [patch, setPause, update]);

  /** Retries join the backlog while a run is active, so there are never more than three searches in flight. */
  const enqueue = useCallback(async (ids: readonly string[]) => {
    const queuedSet = new Set(backlog.current);
    const activeIds = new Set(
      jobsRef.current.filter(job => job.status === 'searching').map(job => job.booth.boothId),
    );
    const deduped = [...new Set(ids)].filter(id => !queuedSet.has(id) && !activeIds.has(id));
    if (!deduped.length) return;
    const wanted = new Set(deduped);
    update(job => wanted.has(job.booth.boothId)
      ? { ...job, status: 'queued', result: undefined, error: undefined, saveError: undefined, selected: false } : job);
    backlog.current.push(...deduped);
    if (searchAbort.current) return;
    const { signal } = searchAbort.current = new AbortController();
    setRunning(true);
    setNotice(null);
    while (backlog.current.length && !signal.aborted) {
      await runConcurrentCatalogQueue(backlog.current.splice(0), id => search(id, signal), {
        concurrency: 3, signal,
        isPaused: () => {
          if (!pausedRef.current) return false;
          return jobsRef.current.some(job => job.status === 'queued' && latest.current.missing.has(job.booth.boothId));
        },
      });
    }
    if (signal.aborted) return;
    searchAbort.current = null;
    setRunning(false);
    setPause(false);
    setConfirmClose(false);
  }, [search, setPause, update]);

  useEffect(() => {
    // Deferred so StrictMode's mount / unmount / mount pass does not spend quota on a discarded request.
    const timer = single ? setTimeout(() => void enqueue(boothIds(jobsRef.current)), 0) : undefined;
    return () => {
      clearTimeout(timer);
      searchAbort.current?.abort();
      searchAbort.current = null;
      saveAbort.current?.abort();
    };
  }, [single, enqueue]);

  const openPreview = useCallback((job: BatchCatalogJob, index: number, trigger: HTMLElement) => {
    const images = job.result?.images ?? [];
    setViewer({ trigger, id: String(index), entries: images.map((image, i) => ({
      id: String(i), url: catalogFinderImageDataUrl(image),
      label: [job.booth.boothCode, job.booth.boothName, `${i + 1}/${images.length}`].filter(Boolean).join(' · '),
    })) });
  }, []);

  useEffect(() => {
    update(job => job.status === 'done' ? reconcileCatalogJob(job, missing.get(job.booth.boothId)) : job);
  }, [missing, update]);
  const visible = jobs.filter(job => job.saved || saving || missing.has(job.booth.boothId));
  const inBucket = (bucket: Bucket) => visible.filter(job => bucketOf(job) === bucket);
  const queued = inBucket('queued');
  const failed = inBucket('error');
  const notFound = inBucket('none');
  const counts: Record<Filter, number> = {
    all: visible.length, medium: inBucket('medium').length, high: inBucket('high').length, none: notFound.length,
  };
  const activeFilter = counts[filter] ? filter : 'all';
  const shown = sortBatchCatalogJobsForReview(activeFilter === 'all' ? visible : inBucket(activeFilter));
  const selected = visible.filter(job => job.selected && isSaveable(job));
  const searched = visible.filter(job => job.status === 'done' || job.status === 'error').length;
  const progress = t('cfBatchProgress', { done: searched, total: visible.length });
  const locked = saving !== null;
  const confirming = running && confirmClose;

  function selectWhere(test: (job: BatchCatalogJob) => boolean) {
    update(job => job.selected === test(job) ? job : { ...job, selected: test(job) });
  }

  async function saveSelected() {
    if (!selected.length || saveAbort.current) return;
    const { signal } = saveAbort.current = new AbortController();
    const total = selected.length;
    let nextRev = savedRevision.current;
    let savedCount = 0;
    let skippedCount = 0;
    let failedCount = 0;
    setNotice(null);
    // Strictly one at a time: the server only accepts the exact event revision left by the previous save.
    for (const [index, { booth: searchedBooth, result, applySourceUrl }] of selected.entries()) {
      if (signal.aborted) return;
      setSaving({ done: index + 1, total });
      const { missing, revision, onSaveBooth, t } = latest.current;
      const { boothId } = searchedBooth;
      const booth = missing.get(boothId);
      if (!booth || !result) { skippedCount++; patch(boothId, { selected: false }); continue; }
      if (!catalogTargetMatches(searchedBooth, booth)) { failedCount++; continue; }
      nextRev = newerRevision(nextRev, revision);
      try {
        const draft = buildCatalogFinderDraft({ booth, result, expectedEventRevision: nextRev, applySourceUrl });
        nextRev = await onSaveBooth(draft, booth.physicalBoothId, signal);
        savedRevision.current = nextRev;
        savedCount++;
        patch(boothId, { saved: true, selected: false, saveError: undefined });
      } catch (cause) {
        if (signal.aborted) return;
        patch(boothId, { saveError: cause instanceof Error && cause.message ? cause.message : t('cfBatchStatusError') });
        // A stale revision fails every later booth too; they stay selected for the next attempt.
        if (cause instanceof BoothManagementConflictError) { failedCount = total - savedCount - skippedCount; break; }
        failedCount++;
      }
    }
    saveAbort.current = null;
    setSaving(null);
    if (failedCount) setNotice({ text: t('cfBatchSavePartial', { saved: savedCount, failed: failedCount }), error: true });
    else if (savedCount) setNotice({ text: t('cfBatchSaveDone', { saved: savedCount }) });
    latest.current.onBatchSaved({ savedCount, failedCount });
  }

  canClose.current = () => {
    if (locked || viewer || performance.now() - viewerClosedAt.current < VIEWER_GRACE_MS) return false;
    if (!running || single || confirmClose) return true;
    setConfirmClose(true);
    return false;
  };

  return <>
    <DialogCompactHeader>
      <DialogTitle>{t(single ? 'cfSingleBtn' : 'cfBatchTitle')}</DialogTitle>
      <DialogDescription className="bcf-subtitle">{t(single ? 'cfSingleBtnTitle' : 'cfBatchSubtitle')}</DialogDescription>
    </DialogCompactHeader>
    {visible.length > 0 && <div className="bcf-queue">
      <div className="bcf-progress">
        <span className="ui-num">{progress}</span>
        {running && !paused && !single && <span className="bcf-pill">{t('cfBatchConcurrencyHint')}</span>}
        <div className="bcf-track" role="progressbar" aria-label={progress} aria-valuemin={0} aria-valuemax={visible.length} aria-valuenow={searched}>
          <span style={{ transform: `scaleX(${searched / visible.length})` }} />
        </div>
      </div>
      {!running && queued.length > 0 && <Button variant="primary" size="sm" disabled={locked} onClick={() => void enqueue(boothIds(queued))}>
        <Sparkles size={14} aria-hidden="true" />{t('cfBatchStart', { count: queued.length })}
      </Button>}
      {running && !single && <Button size="sm" onClick={() => { setPause(!paused); setNotice(null); }}>
        {paused ? <Play size={14} aria-hidden="true" /> : <Pause size={14} aria-hidden="true" />}
        {t(paused ? 'cfBatchResume' : 'cfBatchPause')}
      </Button>}
    </div>}
    <DialogScrollBody className="bcf-scroll">
      {!single && visible.length > 0 && <div className="bcf-tools">
        <div className="bcf-filters">
          {FILTERS.map(([key, label]) => <button key={key} type="button" className="bcf-filter ui-num" data-tone={key}
            aria-pressed={activeFilter === key} disabled={!counts[key]} onClick={() => setFilter(key)}>
            {t(label, { count: counts[key] })}
          </button>)}
        </div>
        <div className="bcf-actions">
          {([[failed, 'cfBatchRetryFailed'], [notFound, 'cfBatchRetryNotFound']] as const).map(([group, label]) => group.length > 0
            && <Button key={label} size="sm" disabled={locked} onClick={() => void enqueue(boothIds(group))}>{t(label, { count: group.length })}</Button>)}
          <Button variant="ghost" size="sm" disabled={locked || !counts.high}
            onClick={() => selectWhere(job => job.selected || (isSaveable(job) && bucketOf(job) === 'high'))}>{t('cfBatchSelectAllHigh')}</Button>
          <Button variant="ghost" size="sm" disabled={locked || !selected.length} onClick={() => selectWhere(() => false)}>{t('cfBatchDeselectAll')}</Button>
        </div>
      </div>}
      {visible.length > 0
        ? <ul className="bcf-grid">
          {shown.map(job => <CatalogCard key={job.booth.boothId} job={job} locked={locked} onPatch={patch} onRetry={enqueue} onPreview={openPreview} />)}
        </ul>
        : <p className="bcf-empty"><Check size={20} aria-hidden="true" />{t('cfBatchEmpty')}</p>}
    </DialogScrollBody>
    <DialogStickyFooter className="bcf-footer">
      <div className="bcf-footer-copy">
        <p className="bcf-notice" role="status" data-tone={confirming ? 'medium' : notice?.error ? 'error' : 'high'}>
          {confirming ? t('cfBatchCancelRunning') : notice?.text}
        </p>
        {!confirming && <p className="ui-num">{t('cfBatchFooterSummary', { count: selected.length })}</p>}
      </div>
      {confirming ? <>
        <Button onClick={() => setConfirmClose(false)}>{t('commonCancel')}</Button>
        <Button variant="danger" onClick={() => onOpenChange(false)}>{t('cfBatchClose')}</Button>
      </> : <>
        <Button disabled={locked} onClick={() => { if (canClose.current()) onOpenChange(false); }}>{t('cfBatchClose')}</Button>
        <Button variant="primary" loading={locked} disabled={!selected.length} onClick={() => void saveSelected()}>
          {saving ? t('cfBatchSaving', saving) : t('cfBatchSaveBtn', { count: selected.length })}
        </Button>
      </>}
    </DialogStickyFooter>
    {viewer && <Suspense fallback={null}>
      <FieldImageViewer entries={viewer.entries} initialImageId={viewer.id} restoreTo={viewer.trigger}
        onClose={() => { viewerClosedAt.current = performance.now(); setViewer(null); }} />
    </Suspense>}
  </>;
}

/** Batch AI catalog finder: searches missing booths, lets people review the matches, then writes only what is ticked. */
export default function BatchCatalogFinderModal(props: BatchCatalogFinderModalProps) {
  const { open, onOpenChange, scene } = props;
  const canClose = useRef<() => boolean>(() => true);
  return <Dialog open={open} onOpenChange={next => { if (next || canClose.current()) onOpenChange(next); }} disablePointerDismissal>
    <DialogContent size="xl" scrollable fixedHeight scene={scene} className="bcf-dialog">
      <Workbench {...props} canClose={canClose} />
    </DialogContent>
  </Dialog>;
}
