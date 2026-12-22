import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, ImageDown, RotateCcw, Share2, X } from 'lucide-react';
import {
  SummaryImageError,
  canShareSummaryImageFiles,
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
import { useTasksMessages } from '../i18n/tasks.ts';
import './reconciliation-share-sheet.css';

export type ReconciliationShareSheetProps = {
  open: boolean;
  onClose: () => void;
  variant: 'mobile' | 'desktop';
  input: SummaryImageInput;
  title?: string;
};

type Status = 'loading' | 'ready' | 'empty' | 'error';

type Generated = { result: SummaryImageResult; urls: string[] };

function revoke(urls: readonly string[]) {
  for (const url of urls) URL.revokeObjectURL(url);
}

export function ReconciliationShareSheet({ open, onClose, variant, input, title }: ReconciliationShareSheetProps) {
  const { t } = useTasksMessages();
  const resolvedTitle = title ?? t('recShareDefaultTitle');
  const tRef = useRef(t); tRef.current = t;
  const [status, setStatus] = useState<Status>('loading');
  const [generated, setGenerated] = useState<Generated>();
  const [errorText, setErrorText] = useState('');
  const [notice, setNotice] = useState('');
  const [zoom, setZoom] = useState<1 | 2>(1);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef(input);
  inputRef.current = input;
  const signature = useMemo(() => summaryInputSignature(input), [input]);
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const dragRef = useRef<{ pointerId: number; startY: number } | undefined>(undefined);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Generate while open; any regenerate/close/unmount revokes the old object URLs.
  useEffect(() => {
    if (!open) return undefined;
    const current = inputRef.current;
    setZoom(1);
    setNotice('');
    setErrorText('');
    if (isSummaryInputEmpty(current)) {
      setGenerated(undefined);
      setStatus('empty');
      return undefined;
    }
    const controller = new AbortController();
    let urls: string[] = [];
    setStatus('loading');
    setGenerated(undefined);
    renderReconciliationSummaryImages(current, { signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return;
      urls = result.pages.map(page => URL.createObjectURL(page.blob));
      setGenerated({ result, urls });
      setStatus('ready');
    }, (error: unknown) => {
      if (controller.signal.aborted) return;
      if (error instanceof SummaryImageError && error.code === 'empty') { setStatus('empty'); return; }
      setErrorText(error instanceof Error && error.message ? error.message : tRef.current('recShareGenerateError'));
      setStatus('error');
    });
    return () => {
      controller.abort();
      revoke(urls);
      setGenerated(undefined);
    };
  }, [open, signature, attempt]);

  useEffect(() => {
    if (!open) return undefined;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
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
      const outcome = await shareSummaryImageFiles(navigator, files, {
        title: t('recShareNativeTitle', { event: input.eventName }),
        text: summaryScopeChipsText(input.scopeChips) || input.dayLabel || undefined,
      });
      if (outcome === 'shared') setNotice(t('recShareOpened'));
    } catch {
      setNotice(t('recShareFallbackDownload'));
    } finally {
      setBusy(false);
    }
  }, [generated, busy, files, input.eventName, input.scopeChips, input.dayLabel, t]);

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
  const chips = input.scopeChips ?? [];

  return <div className="rec-share" data-variant={variant} data-ui-scene={variant === 'mobile' ? 'expressive' : 'crisp'}
    role="dialog" aria-modal="true" aria-label={resolvedTitle}>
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
      <div className="rec-share__preview" data-state={dataState} aria-busy={status === 'loading'}>
        {status === 'loading' && <div className="rec-share__skeleton" role="status">{t('recShareGenerating')}</div>}
        {status === 'empty' && <div className="rec-share__empty" role="status">{t('recShareNoData')}</div>}
        {status === 'error' && <div className="rec-share__error" role="alert">
          <p>{errorText || t('recShareGenerateError')}</p>
          <button type="button" className="rec-share__secondary" onClick={() => setAttempt(value => value + 1)}>
            <RotateCcw size={15} /> {t('commonRetry')}
          </button>
        </div>}
        {status === 'ready' && <div className="rec-share__stack">
          {mode !== 'full' && <div className="rec-share__notice" role="status">
            {mode === 'compact' ? t('recShareCompactSingle')
              : t('recShareCompactMulti', { count: pages.length })}
          </div>}
          <button type="button" className="rec-share__paper" data-zoom={zoom}
            aria-label={t(zoom === 1 ? 'recShareTapZoomIn' : 'recShareTapZoomOut')} onClick={() => setZoom(value => value === 1 ? 2 : 1)}>
            {generated?.urls.map((url, index) => <img key={url} src={url} alt={t('recSharePageAlt', { index: index + 1, total: pages.length })}
              draggable={false} width={pages[index].logicalWidth} height={pages[index].logicalHeight} />)}
          </button>
        </div>}
      </div>
      <footer className="rec-share__actions">
        <span className="rec-share__size" aria-live="polite">
          {first ? `${formatSummaryFileSize(totalBytes)} · ${first.pixelWidth}×${first.pixelHeight}${pages.length > 1 ? t('recSharePagesSuffix', { count: pages.length }) : ''}`
            : status === 'loading' ? t('recShareGenerating') : '—'}
        </span>
        {notice && <span className="rec-share__notice-inline" role="status">{notice}</span>}
        {canShare && <button type="button" className="rec-share__primary" disabled={status !== 'ready' || busy} onClick={share}>
          <Share2 size={16} /> {t('recShareActionBtn')}
        </button>}
        <button type="button" className={canShare ? 'rec-share__secondary' : 'rec-share__primary'} disabled={status !== 'ready'} onClick={download}>
          <Download size={16} /> {t('recShareDownloadPng')}
        </button>
      </footer>
    </div>
  </div>;
}

export default ReconciliationShareSheet;
