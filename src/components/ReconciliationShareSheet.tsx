import { BoothCodeDisplayContext } from './BoothCodeDisplay.ts';
import { useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronUp, Download, ImageDown, RotateCcw, Share2, SlidersHorizontal, X } from 'lucide-react';
import {
  SummaryImageError,
  canShareSummaryImageFiles,
  filterSummaryScopeChips,
  formatSummaryFileSize,
  isSummaryInputEmpty,
  renderReconciliationSummaryImages,
  shareSummaryImageFiles,
  summaryImageFiles,
  summaryInputSignature,
  summaryScopeChipsText,
  type SummaryImageInput,
  type SummaryImageResult,
} from '../lib/reconciliation-summary-image.ts';
import {
  createDefaultSummaryCustomOptions,
  loadSummaryCustomOptions,
  saveSummaryCustomOptions,
  type SummaryImageCustomOptions,
} from '../lib/reconciliation-summary-options.ts';
import { loadSummaryBoothThumbnails, type SummaryLoadedThumbnail } from '../lib/reconciliation-summary-thumbnails.ts';
import type { FieldImageScope } from '../lib/field-image-bytes.ts';
import type { SupportedLocale } from '../i18n/index.ts';
import { useTasksMessages } from '../i18n/tasks.ts';
import { ReconciliationShareCustomizer, countActiveSummaryBlocks } from './ReconciliationShareCustomizer.tsx';
import './reconciliation-share-sheet.css';

export type ReconciliationShareSheetProps = {
  open: boolean;
  onClose: () => void;
  variant: 'mobile' | 'desktop';
  input: SummaryImageInput;
  title?: string;
  mediaScope?: FieldImageScope | null;
  locale?: SupportedLocale;
};

type Status = 'loading' | 'ready' | 'empty' | 'error';

type Generated = { result: SummaryImageResult; urls: string[]; signature: string };

type ThumbnailMap = Map<string, SummaryLoadedThumbnail>;
type ThumbnailCache = { key: string; map: ThumbnailMap };

const TYPING_DEBOUNCE_MS = 120;
/** Passing an empty map while covers load keeps the renderer from fetching them a second time. */
const NO_THUMBNAILS: ThumbnailMap = new Map();

function revoke(urls: readonly string[]) {
  for (const url of urls) URL.revokeObjectURL(url);
}

function disposeThumbnails(map: ThumbnailMap) {
  for (const item of map.values()) item.dispose();
}

/** Identifies the covers to load: the first usable source per booth, as `loadSummaryBoothThumbnails` picks them. */
function thumbnailSourceKey(rows: SummaryImageInput['rows'], hasScope: boolean): string {
  const sources = new Map<string, string>();
  for (const row of rows) {
    const path = row.boothThumbnail?.path?.trim();
    const url = row.boothThumbnail?.url?.trim();
    if (!path && !url) continue;
    const key = row.boothKey ?? JSON.stringify([row.dayLabel ?? '', row.venueName ?? '', row.hallName ?? '', row.boothCode]);
    if (sources.has(key)) continue;
    // A stored path outlives its signed URL, so a refreshed URL alone does not reload the cover.
    sources.set(key, (hasScope && path) || url || '');
  }
  const usable = [...sources].filter(([, source]) => source !== '');
  return usable.length ? JSON.stringify(usable) : '';
}

/** Only free typing is debounced. Switches, layout, currency and reset apply at once. */
function onlyTypingChanged(a: SummaryImageCustomOptions, b: SummaryImageCustomOptions): boolean {
  return (Object.keys(b) as (keyof SummaryImageCustomOptions)[]).every(key =>
    key === 'footerNote' || key === 'fxRate' || key === 'serviceFeeJpy' || a[key] === b[key]);
}

export function ReconciliationShareSheet({ open, onClose, variant, input, title, mediaScope, locale }: ReconciliationShareSheetProps) {
  const { t, locale: activeLocale } = useTasksMessages();
  const resolvedTitle = title ?? t('recShareDefaultTitle');
  const drawerId = useId();
  const tRef = useRef(t); tRef.current = t;
  const [status, setStatus] = useState<Status>('loading');
  const [generated, setGenerated] = useState<Generated>();
  const [errorText, setErrorText] = useState('');
  const [notice, setNotice] = useState('');
  const [zoom, setZoom] = useState<1 | 2>(1);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const optionsScopeKey = mediaScope ? `${mediaScope.userId}:${mediaScope.teamId}` : undefined;
  const [mobileCustomizerOpen, setMobileCustomizerOpen] = useState(false);
  const [customOptions, setCustomOptions] = useState(() => loadSummaryCustomOptions(undefined, optionsScopeKey));
  const [debouncedOptions, setDebouncedOptions] = useState(customOptions);
  const loadedScopeKeyRef = useRef(optionsScopeKey);
  useEffect(() => {
    if (loadedScopeKeyRef.current === optionsScopeKey) return;
    loadedScopeKeyRef.current = optionsScopeKey;
    clearTimeout(typingTimer.current);
    const scoped = loadSummaryCustomOptions(undefined, optionsScopeKey);
    setCustomOptions(scoped);
    setDebouncedOptions(scoped);
  }, [optionsScopeKey]);
  const [thumbnailCache, setThumbnailCache] = useState<ThumbnailCache>();
  const typingTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const thumbnailCacheRef = useRef<ThumbnailCache | undefined>(undefined);
  const generatedRef = useRef<Generated | undefined>(undefined);
  const mediaScopeRef = useRef(mediaScope);
  mediaScopeRef.current = mediaScope;

  const thumbSourceKey = useMemo(() => thumbnailSourceKey(input.rows, Boolean(mediaScope)), [input.rows, mediaScope]);
  const thumbCacheKey = thumbSourceKey
    && JSON.stringify([mediaScope?.userId, mediaScope?.teamId, mediaScope?.eventId, thumbSourceKey]);
  // Covers of an earlier selection are never handed to the renderer: their bitmaps are already closed.
  const loadedThumbnails = thumbnailCache?.key === thumbCacheKey ? thumbnailCache.map : NO_THUMBNAILS;
  const loadingThumbnails = customOptions.includeOshinagaki && thumbCacheKey !== '' && thumbnailCache?.key !== thumbCacheKey;

  const mapBoothHyphenated = useContext(BoothCodeDisplayContext);
  const effectiveInput = useMemo<SummaryImageInput>(() => ({
    ...input,
    mapBoothHyphenated: input.mapBoothHyphenated ?? mapBoothHyphenated,
    locale: locale ?? input.locale ?? activeLocale,
    customOptions: debouncedOptions,
    boothThumbnails: debouncedOptions.includeOshinagaki ? loadedThumbnails : undefined,
  }), [input, mapBoothHyphenated, locale, activeLocale, debouncedOptions, loadedThumbnails]);
  const inputRef = useRef(effectiveInput);
  inputRef.current = effectiveInput;
  const signature = useMemo(() => summaryInputSignature(effectiveInput), [effectiveInput]);
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const dragRef = useRef<{ pointerId: number; startY: number } | undefined>(undefined);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const changeOptions = useCallback((next: SummaryImageCustomOptions) => {
    setCustomOptions(next);
    saveSummaryCustomOptions(next, undefined, optionsScopeKey);
    clearTimeout(typingTimer.current);
    if (onlyTypingChanged(customOptions, next)) {
      typingTimer.current = setTimeout(() => setDebouncedOptions(next), TYPING_DEBOUNCE_MS);
    } else setDebouncedOptions(next);
  }, [customOptions, optionsScopeKey]);
  const resetOptions = useCallback(() => changeOptions(createDefaultSummaryCustomOptions()), [changeOptions]);
  useEffect(() => () => clearTimeout(typingTimer.current), []);

  /** Swaps the shown image and frees the object URLs of the one it replaces. */
  const replaceGenerated = useCallback((next: Generated | undefined) => {
    const previous = generatedRef.current;
    generatedRef.current = next;
    setGenerated(next);
    if (previous) revoke(previous.urls);
  }, []);

  /** Same for the decoded covers, which hold bitmap memory until disposed. */
  const replaceThumbnails = useCallback((next: ThumbnailCache | undefined) => {
    const previous = thumbnailCacheRef.current;
    thumbnailCacheRef.current = next;
    setThumbnailCache(next);
    if (previous) disposeThumbnails(previous.map);
  }, []);

  // Load the covers once per sheet session. Switching them off and on again reuses the cache.
  useEffect(() => {
    if (!open || !customOptions.includeOshinagaki || !thumbCacheKey) return undefined;
    if (thumbnailCacheRef.current?.key === thumbCacheKey) return undefined;
    const controller = new AbortController();
    loadSummaryBoothThumbnails(inputRef.current.rows, mediaScopeRef.current, controller.signal).then(map => {
      if (controller.signal.aborted) { disposeThumbnails(map); return; }
      replaceThumbnails({ key: thumbCacheKey, map });
    }, () => {
      // The image is still useful without covers.
      if (!controller.signal.aborted) replaceThumbnails({ key: thumbCacheKey, map: new Map() });
    });
    return () => controller.abort();
  }, [open, customOptions.includeOshinagaki, thumbCacheKey, replaceThumbnails]);

  useEffect(() => {
    if (!open) return undefined;
    return () => replaceThumbnails(undefined);
  }, [open, thumbCacheKey, replaceThumbnails]);

  // Generate while open. The previous image stays on screen until its replacement is ready.
  useEffect(() => {
    if (!open) return undefined;
    const current = inputRef.current;
    setNotice('');
    setErrorText('');
    if (isSummaryInputEmpty(current)) {
      replaceGenerated(undefined);
      setStatus('empty');
      return undefined;
    }
    const controller = new AbortController();
    setStatus(generatedRef.current ? 'ready' : 'loading');
    renderReconciliationSummaryImages(current, { signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return;
      replaceGenerated({ result, urls: result.pages.map(page => URL.createObjectURL(page.blob)), signature });
      setStatus('ready');
    }, (error: unknown) => {
      if (controller.signal.aborted) return;
      replaceGenerated(undefined);
      if (error instanceof SummaryImageError && error.code === 'empty') { setStatus('empty'); return; }
      setErrorText(error instanceof Error && error.message ? error.message : tRef.current('recShareGenerateError'));
      setStatus('error');
    });
    return () => controller.abort();
  }, [open, signature, attempt, replaceGenerated]);

  // Closing or unmounting drops the image, its object URLs and the per-session view state.
  useEffect(() => {
    if (!open) return undefined;
    setZoom(1);
    setMobileCustomizerOpen(false);
    return () => replaceGenerated(undefined);
  }, [open, replaceGenerated]);

  useEffect(() => {
    if (!open) return undefined;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      // Escape and Tab belong to the IME while the footer note is being composed.
      if (event.isComposing) return;
      if (event.key === 'Escape') { event.stopPropagation(); onCloseRef.current(); return; }
      if (event.key !== 'Tab') return;
      // Keep keyboard focus inside the dialog while it is open.
      const panel = panelRef.current;
      if (!panel) return;
      const focusable = Array.from(panel.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'))
        .filter(element => element.offsetParent !== null || element === document.activeElement);
      if (focusable.length === 0) { event.preventDefault(); return; }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (!panel.contains(active)) { event.preventDefault(); first.focus(); }
      else if (event.shiftKey && active === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && active === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      previous?.focus?.({ preventScroll: true });
    };
  }, [open]);

  const files = useMemo(() => generated ? summaryImageFiles(generated.result.pages) : [], [generated]);
  const canShare = variant === 'mobile' && files.length > 0
    && canShareSummaryImageFiles(typeof navigator === 'undefined' ? undefined : navigator, files);

  const download = useCallback(() => {
    if (!generated) return;
    generated.result.pages.forEach((page, index) => {
      window.setTimeout(() => {
        const url = URL.createObjectURL(page.blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = page.filename;
        document.body.append(anchor);
        anchor.click();
        anchor.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }, index * 300);
    });
    setNotice(generated.result.pages.length > 1 ? t('recShareDownloadingMulti', { count: generated.result.pages.length }) : t('recShareDownloadingSingle'));
  }, [generated, t]);

  const share = useCallback(async () => {
    if (!generated || busy) return;
    setBusy(true);
    setNotice('');
    try {
      const visibleChips = filterSummaryScopeChips(input.scopeChips, customOptions.showBoothInfo);
      const outcome = await shareSummaryImageFiles(navigator, files, {
        title: t('recShareNativeTitle', { event: input.eventName }),
        text: summaryScopeChipsText(visibleChips) || input.dayLabel || undefined,
      });
      if (outcome === 'shared') setNotice(t('recShareOpened'));
    } catch {
      setNotice(t('recShareFallbackDownload'));
    } finally {
      setBusy(false);
    }
  }, [generated, busy, files, input.eventName, input.scopeChips, input.dayLabel, customOptions.showBoothInfo, t]);

  const onGrabberDown = (event: React.PointerEvent<HTMLElement>) => {
    if (variant !== 'mobile') return;
    dragRef.current = { pointerId: event.pointerId, startY: event.clientY };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const onGrabberMove = (event: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    const panel = panelRef.current;
    if (!drag || drag.pointerId !== event.pointerId || !panel) return;
    panel.style.transition = 'none';
    panel.style.transform = `translateY(${Math.max(0, event.clientY - drag.startY)}px)`;
  };
  const onGrabberEnd = (event: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    const panel = panelRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = undefined;
    const delta = event.clientY - drag.startY;
    if (panel) { panel.style.transition = ''; panel.style.transform = ''; }
    if (delta > 90 || (event.type === 'pointerup' && Math.abs(delta) < 4)) onCloseRef.current();
  };

  if (!open) return null;

  const pages = generated?.result.pages ?? [];
  const mode = generated?.result.mode ?? 'full';
  const first = pages[0];
  const totalBytes = pages.reduce((sum, page) => sum + page.byteSize, 0);
  const dataState = status === 'ready' && mode !== 'full' ? 'oversized' : status;
  const chips = filterSummaryScopeChips(input.scopeChips, customOptions.showBoothInfo);
  // The shown image lags behind options or pending covers; hold export until caught up.
  const updating = status === 'ready' && (generated?.signature !== signature || customOptions !== debouncedOptions);
  const exportable = status === 'ready' && !updating && !loadingThumbnails;
  const customizer = <ReconciliationShareCustomizer options={customOptions} onChange={changeOptions} onReset={resetOptions}
    variant={variant} loadingThumbnails={loadingThumbnails} />;

  const sheet = <div className="rec-share" data-ui-root="" data-variant={variant} data-ui-scene={variant === 'mobile' ? 'expressive' : 'crisp'}
    data-customizing={variant === 'mobile' && mobileCustomizerOpen ? 'true' : undefined} role="dialog" aria-modal="true" aria-label={resolvedTitle}>
    <div className="rec-share__scrim" onClick={onClose} aria-hidden="true" />
    <div className="rec-share__panel" ref={panelRef}>
      {variant === 'mobile' && <span className="rec-share__grabber" aria-hidden="true"
        onPointerDown={onGrabberDown} onPointerMove={onGrabberMove} onPointerUp={onGrabberEnd} onPointerCancel={onGrabberEnd} />}
      <header className="rec-share__head">
        <h2><ImageDown size={16} aria-hidden="true" /> {resolvedTitle}</h2>
        <button type="button" className="rec-share__close" ref={closeRef} onClick={onClose} aria-label={t('commonClose')}><X size={18} /></button>
      </header>
      {chips.length > 0 && <ul className="rec-share__scope" aria-label={t('recShareScopeAria')}>
        {chips.map(chip => <li key={chip.key} data-tone={chip.tone ?? 'default'}>{chip.label}</li>)}
      </ul>}
      <div className="rec-share__body">
        {variant === 'mobile' && <button type="button" className="rec-share__mobile-bar" aria-expanded={mobileCustomizerOpen}
          aria-controls={mobileCustomizerOpen ? drawerId : undefined} onClick={() => setMobileCustomizerOpen(value => !value)}>
          <SlidersHorizontal size={16} aria-hidden="true" />
          <span className="rec-share__mobile-label">{t('recShareCustomizeToggle')}</span>
          <span className="rec-share__mobile-layout">
            {t(customOptions.layout === 'receipt' ? 'recShareLayoutReceipt' : 'recShareLayoutOshinagaki')}
          </span>
          <span className="rec-share__mobile-count">{t('recShareCustomizeActiveCount', { count: countActiveSummaryBlocks(customOptions) })}</span>
          {mobileCustomizerOpen ? <ChevronUp size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
        </button>}
        {variant === 'mobile' && mobileCustomizerOpen && <div className="rec-share__mobile-drawer" id={drawerId}>{customizer}</div>}
        <div className="rec-share__preview" data-state={dataState} data-updating={updating ? 'true' : undefined}
          aria-busy={status === 'loading' || updating}>
          {status === 'loading' && <div className="rec-share__skeleton" role="status">{t('recShareGenerating')}</div>}
          {status === 'empty' && <div className="rec-share__empty" role="status">{t('recShareNoData')}</div>}
          {status === 'error' && <div className="rec-share__error" role="alert">
            <p>{errorText || t('recShareGenerateError')}</p>
            <button type="button" className="rec-share__secondary" onClick={() => setAttempt(value => value + 1)}>
              <RotateCcw size={15} /> {t('commonRetry')}
            </button>
          </div>}
          {status === 'ready' && (updating || loadingThumbnails) && <div className="rec-share__updating">
            <span>{t(loadingThumbnails ? 'recShareLoadingThumbs' : 'recShareGenerating')}</span>
          </div>}
          {status === 'ready' && <div className="rec-share__stack">
            {mode !== 'full' && <div className="rec-share__notice" role="status">
              {mode === 'compact' ? t('recShareCompactSingle')
                : t('recShareCompactMulti', { count: pages.length })}
            </div>}
            <button type="button" className="rec-share__paper" data-zoom={zoom}
              aria-label={t(zoom === 1 ? 'recShareTapZoomIn' : 'recShareTapZoomOut')} onClick={() => setZoom(value => value === 1 ? 2 : 1)}>
              {/* Keyed by page, so an updated image replaces the old one in place without a blank frame. */}
              {generated?.urls.map((url, index) => <img key={index} src={url} alt={t('recSharePageAlt', { index: index + 1, total: pages.length })}
                draggable={false} width={pages[index].logicalWidth} height={pages[index].logicalHeight} />)}
            </button>
          </div>}
        </div>
        {variant === 'desktop' && <aside className="rec-share__side">{customizer}</aside>}
      </div>
      <footer className="rec-share__actions">
        <span className="rec-share__size" aria-live="polite">
          {first ? `${formatSummaryFileSize(totalBytes)} · ${first.pixelWidth}×${first.pixelHeight}${pages.length > 1 ? t('recSharePagesSuffix', { count: pages.length }) : ''}`
            : status === 'loading' ? t('recShareGenerating') : '—'}
        </span>
        {notice && <span className="rec-share__notice-inline" role="status">{notice}</span>}
        {canShare && <button type="button" className="rec-share__primary" disabled={!exportable || busy} onClick={share}>
          <Share2 size={16} /> {t('recShareActionBtn')}
        </button>}
        <button type="button" className={canShare ? 'rec-share__secondary' : 'rec-share__primary'} disabled={!exportable} onClick={download}>
          <Download size={16} /> {t('recShareDownloadPng')}
        </button>
      </footer>
    </div>
  </div>;
  return typeof document === 'undefined' ? sheet : createPortal(sheet, document.body);
}

export default ReconciliationShareSheet;
