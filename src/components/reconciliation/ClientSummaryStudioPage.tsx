import '../reconciliation-share-sheet.css';
import './reconciliation-v2.css';
import './client-summary-studio.css';
import { BoothCodeDisplayContext } from '../BoothCodeDisplay.ts';
import { useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, Check, ChevronDown, Copy, Download, ImageDown, Layers, Link2, RotateCcw, Search, Share2, SlidersHorizontal, X } from 'lucide-react';
import { comparisonCustomerKey, type ComparisonKind } from '../../lib/comparison-filters.ts';
import { ledgerMoney, type ReconciliationLine } from '../../lib/field-reconciliation.ts';
import { taskBoothPhoto, taskCatalogImages } from '../../lib/field-task-images.ts';
import {
  SummaryImageError, canShareSummaryImageFiles, filterSummaryScopeChips, formatSummaryFileSize, isSummaryInputEmpty,
  renderReconciliationSummaryImages, shareSummaryImageFiles, summaryImageFiles, summaryInputSignature, summaryRowsFromLedgerLines, summaryScopeChipsText,
  type SummaryImageInput, type SummaryImageResult, type SummaryImageTheme, type SummaryScopeChip,
} from '../../lib/reconciliation-summary-image.ts';
import { createDefaultSummaryCustomOptions, loadSummaryCustomOptions, saveSummaryCustomOptions, type SummaryImageCustomOptions } from '../../lib/reconciliation-summary-options.ts';
import { loadSummaryBoothThumbnails, type SummaryLoadedThumbnail, type SummaryThumbnailSource } from '../../lib/reconciliation-summary-thumbnails.ts';
import type { ClientReconciliationDeckCard } from '../../lib/reconciliation-workbench-v2.ts';
import type { ManagedTask, TaskManagementScope } from '../../lib/task-management.ts';
import { useTasksMessages } from '../../i18n/tasks.ts';
import { ReconciliationShareCustomizer, countActiveSummaryBlocks } from '../ReconciliationShareCustomizer.tsx';
import { InkStamp, PortalLink, formatGapSummary } from './ClientSummaryFanDeck.tsx';
import { useReconciliationV2Copy } from './reconciliation-v2-i18n.ts';

export interface ClientSummaryStudioPageProps {
  scope: TaskManagementScope;
  eventName: string;
  dayLabel: string;
  theme: SummaryImageTheme;
  loaded: boolean;
  loading: boolean;
  isMobile?: boolean;
  cards: readonly ClientReconciliationDeckCard[];
  /** All base-scoped lines (day + hall filtered). */
  baseScopedLines: readonly ReconciliationLine[];
  tasks: readonly ManagedTask[];
  lineKind: (line: ReconciliationLine) => ComparisonKind;
  /** Chips naming the active day/hall filter, and the controls that change it. */
  baseScopeChips?: readonly SummaryScopeChip[];
  scopeControls?: ReactNode;
  onBackToLedger: () => void;
  onOpenPortalLinks?: () => void;
  /** The client to show. Applied once for each new focusRequestNonce, so later picks in the studio stay. */
  focusCustomerKey?: string | null;
  focusRequestNonce?: number;
}

type Generated = { result: SummaryImageResult; urls: string[]; signature: string };
type ThumbnailMap = Map<string, SummaryLoadedThumbnail>;

const ALL_KEY = '__all__';
const TYPING_DEBOUNCE_MS = 120;
const NO_THUMBNAILS: ThumbnailMap = new Map();

const FILTERS = [
  { key: 'all', label: 'studioFilterAll', test: () => true },
  { key: 'verified', label: 'studioFilterVerified', test: (card: ClientReconciliationDeckCard) => card.verified },
  // Only confirmed shortages. Copies still waiting for a decision count as pending.
  { key: 'shortage', label: 'studioFilterShortage', test: (card: ClientReconciliationDeckCard) => card.gaps.short > 0 },
  { key: 'pending', label: 'studioFilterPending', test: (card: ClientReconciliationDeckCard) => !card.verified },
] as const;

const foldText = (text: string) => text.normalize('NFKC').toLowerCase().trim();
const disposeThumbnails = (map: ThumbnailMap) => { for (const item of map.values()) item.dispose(); };

function pickThumb(row: ManagedTask['row']): SummaryThumbnailSource | null {
  const image = taskCatalogImages(row)[0] ?? taskBoothPhoto(row);
  const path = image?.path?.trim() || undefined;
  const url = image?.url?.trim() || undefined;
  return path || url ? { path, url } : null;
}

/** One cover per booth. A stored path outlives its signed URL, so a refreshed URL alone does not reload it. */
function thumbnailSourceKey(rows: SummaryImageInput['rows']): string {
  const sources = new Map<string, string>();
  for (const { boothKey, boothCode, boothThumbnail } of rows) {
    const source = boothThumbnail?.path || boothThumbnail?.url;
    if (source && !sources.has(boothKey ?? boothCode)) sources.set(boothKey ?? boothCode, source);
  }
  return sources.size ? JSON.stringify([...sources]) : '';
}

/** State that clears itself, for short feedback messages. */
function useExpiring<T>(ms: number) {
  const [value, setValue] = useState<T>();
  useEffect(() => {
    if (value === undefined) return undefined;
    const timer = setTimeout(() => setValue(undefined), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return [value, setValue] as const;
}

/** Options, booth covers and rendering. The previous image stays on screen until its replacement is ready. */
function useSummaryPreview(input: SummaryImageInput, scope: TaskManagementScope) {
  const optionsScopeKey = `${scope.userId}:${scope.teamId}`;
  const [options, setOptions] = useState(() => loadSummaryCustomOptions(undefined, optionsScopeKey));
  const [settledOptions, setSettledOptions] = useState(options);
  const [covers, setCovers] = useState<{ key: string; map: ThumbnailMap }>();
  const [generated, setGenerated] = useState<Generated>();
  const [status, setStatus] = useState<'loading' | 'ready' | 'empty' | 'error'>('loading');
  const [errorText, setErrorText] = useState('');
  const [attempt, setAttempt] = useState(0);
  const typingTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    const scoped = loadSummaryCustomOptions(undefined, optionsScopeKey);
    setOptions(scoped);
    setSettledOptions(scoped);
    return () => clearTimeout(typingTimer.current);
  }, [optionsScopeKey]);
  const changeOptions = useCallback((next: SummaryImageCustomOptions) => {
    setOptions(next);
    saveSummaryCustomOptions(next, undefined, optionsScopeKey);
    clearTimeout(typingTimer.current);
    const onlyTyping = (Object.keys(next) as (keyof SummaryImageCustomOptions)[]).every(key =>
      key === 'footerNote' || key === 'fxRate' || key === 'serviceFeeJpy' || options[key] === next[key]);
    if (onlyTyping) typingTimer.current = setTimeout(() => setSettledOptions(next), TYPING_DEBOUNCE_MS);
    else setSettledOptions(next);
  }, [options, optionsScopeKey]);
  const resetOptions = useCallback(() => changeOptions(createDefaultSummaryCustomOptions()), [changeOptions]);

  const wantsCovers = settledOptions.includeOshinagaki;
  const sourceKey = useMemo(() => thumbnailSourceKey(input.rows), [input.rows]);
  const coversKey = sourceKey && JSON.stringify([scope.userId, scope.teamId, scope.eventId, sourceKey]);
  const loadedCovers = covers?.key === coversKey ? covers.map : undefined;
  const loadingThumbnails = wantsCovers && coversKey !== '' && !loadedCovers;
  const effectiveInput = useMemo<SummaryImageInput>(() => ({
    ...input, customOptions: settledOptions,
    // An empty map while covers load keeps the renderer from fetching them a second time.
    boothThumbnails: wantsCovers ? loadedCovers ?? NO_THUMBNAILS : undefined,
  }), [input, settledOptions, wantsCovers, loadedCovers]);
  const signature = useMemo(() => summaryInputSignature(effectiveInput), [effectiveInput]);
  const latest = useRef({ input: effectiveInput, scope });
  latest.current = { input: effectiveInput, scope };

  // The effect that loaded the covers also frees their bitmaps. If loading fails, the image is still useful without them.
  useEffect(() => {
    if (!wantsCovers || !coversKey) return undefined;
    const controller = new AbortController();
    let held = NO_THUMBNAILS;
    const accept = (map: ThumbnailMap) => {
      if (controller.signal.aborted) { disposeThumbnails(map); return; }
      held = map;
      setCovers({ key: coversKey, map });
    };
    loadSummaryBoothThumbnails(latest.current.input.rows, latest.current.scope, controller.signal).then(accept, () => accept(new Map()));
    return () => { controller.abort(); disposeThumbnails(held); setCovers(undefined); };
  }, [wantsCovers, coversKey]);

  useEffect(() => {
    const finish = (next: 'ready' | 'empty' | 'error', image?: Generated) => { setGenerated(image); setStatus(next); };
    if (isSummaryInputEmpty(latest.current.input)) { finish('empty'); return undefined; }
    const controller = new AbortController();
    setStatus(current => current === 'ready' ? current : 'loading');
    renderReconciliationSummaryImages(latest.current.input, { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) finish('ready', { result, urls: result.pages.map(page => URL.createObjectURL(page.blob)), signature });
    }, (error: unknown) => {
      if (controller.signal.aborted) return;
      setErrorText(error instanceof Error ? error.message : '');
      finish(error instanceof SummaryImageError && error.code === 'empty' ? 'empty' : 'error');
    });
    return () => controller.abort();
  }, [signature, attempt]);
  // Frees the object URLs of an image once it is replaced, or when the studio closes.
  useEffect(() => () => generated?.urls.forEach(url => URL.revokeObjectURL(url)), [generated]);

  const updating = status === 'ready' && (generated?.signature !== signature || options !== settledOptions);
  return { options, changeOptions, resetOptions, loadingThumbnails, generated, status, errorText, updating, retry: () => setAttempt(value => value + 1) };
}

function ExportBar({ generated, exportable, isMobile, input, showBoothInfo, meta }: {
  generated?: Generated; exportable: boolean; isMobile: boolean; input: SummaryImageInput; showBoothInfo: boolean; meta: string;
}) {
  const { t } = useTasksMessages();
  const { r } = useReconciliationV2Copy();
  const [notice, setNotice] = useExpiring<{ text: string; copied?: boolean }>(4000);
  const [busy, setBusy] = useState(false);
  const latest = useRef(generated);
  latest.current = generated;
  const pages = generated?.result.pages ?? [];
  const files = useMemo(() => generated ? summaryImageFiles(generated.result.pages) : [], [generated]);
  const canShare = isMobile && files.length > 0 && canShareSummaryImageFiles(navigator, files);
  useEffect(() => setNotice(undefined), [generated, setNotice]);
  /** Feedback about an image that has since been replaced is dropped. */
  const announce = (text: string, copied = false) => { if (latest.current === generated) setNotice({ text, copied }); };

  const download = () => {
    const triggerPage = (page: (typeof pages)[number]) => {
      const url = URL.createObjectURL(page.blob);
      const anchor = Object.assign(document.createElement('a'), { href: url, download: page.filename });
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
    pages.forEach((page, index) => (index === 0 ? triggerPage(page) : setTimeout(() => triggerPage(page), index * 300)));
    announce(pages.length > 1 ? t('recShareDownloadingMulti', { count: pages.length }) : t('recShareDownloadingSingle'));
  };
  const copyImage = async () => {
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': pages[0].blob })]);
      announce(r('studioCopyImgDone'), true);
    } catch { announce(r('studioCopyImgFail')); }
  };
  const share = async () => {
    setBusy(true);
    try {
      const text = summaryScopeChipsText(filterSummaryScopeChips(input.scopeChips, showBoothInfo)) || input.dayLabel || undefined;
      const outcome = await shareSummaryImageFiles(navigator, files, { title: t('recShareNativeTitle', { event: input.eventName }), text });
      if (outcome === 'shared') announce(t('recShareOpened'));
    } catch { announce(t('recShareFallbackDownload')); } finally { setBusy(false); }
  };

  return <footer className="rss-foot">
    <span className="rss-meta">{meta}</span>
    <span className={notice && !notice.copied ? 'rss-notice' : 'rss-sr'} role="status">{notice?.text}</span>
    {canShare && <button type="button" className="rv2-btn" disabled={!exportable || busy} onClick={share}><Share2 size={16} aria-hidden="true" />{t('recShareActionBtn')}</button>}
    {/* The clipboard holds one image, so a multi-page summary can only be downloaded or shared. */}
    <button type="button" className="rv2-btn" disabled={!exportable || pages.length !== 1} data-copied={notice?.copied || undefined} onClick={copyImage}>
      {notice?.copied ? <Check size={16} strokeWidth={2.6} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
      {r(notice?.copied ? 'studioCopyImgDone' : 'studioCopyImgBtn')}
    </button>
    <button type="button" className="rv2-btn rv2-btn--primary" disabled={!exportable} onClick={download}><Download size={16} aria-hidden="true" />{t('recShareDownloadPng')}</button>
  </footer>;
}

export function ClientSummaryStudioPage({
  scope, eventName, dayLabel, theme, loaded, loading, isMobile = false, cards, baseScopedLines, tasks, lineKind,
  baseScopeChips, scopeControls, onBackToLedger, onOpenPortalLinks, focusCustomerKey = null, focusRequestNonce = 0,
}: ClientSummaryStudioPageProps) {
  const { t, locale } = useTasksMessages();
  const { r } = useReconciliationV2Copy();
  const drawerId = useId();
  const stageRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<(typeof FILTERS)[number]['key']>('all');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [zoom, setZoom] = useState<1 | 2>(1);
  const [tuneOpen, setTuneOpen] = useState(false);
  const [handledFocus, setHandledFocus] = useState(0);
  // Applied during render, so the preview never starts on another client first.
  if (focusCustomerKey !== null && focusRequestNonce !== handledFocus) {
    setHandledFocus(focusRequestNonce);
    setSelectedKey(focusCustomerKey);
    setQuery('');
    setFilter('all');
    setZoom(1);
  }
  useEffect(() => {
    const stage = stageRef.current;
    if (!handledFocus || !stage) return;
    stage.scrollTo({ top: 0, left: 0 });
    stage.closest('.rss-work')?.querySelector('.rss-client[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    // The button that led here is hidden by now, so keyboard focus moves along with the view.
    stage.focus({ preventScroll: true });
    stage.scrollIntoView({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }, [handledFocus]);

  // A client who leaves the day/hall scope gives way to the first one still in it.
  const client = selectedKey === ALL_KEY ? undefined : cards.find(card => card.customerKey === selectedKey) ?? cards[0];
  const clientKey = client?.customerKey;
  const activeFilter = FILTERS.find(item => item.key === filter) ?? FILTERS[0];
  const needle = foldText(query);
  const visibleCards = cards.filter(card => activeFilter.test(card) && foldText(card.displayName).includes(needle));

  const thumbs = useMemo(() => {
    const byTask = new Map<string, SummaryThumbnailSource>();
    const byBooth = new Map<string, SummaryThumbnailSource>();
    for (const { row } of tasks) {
      const thumb = pickThumb(row);
      if (!thumb) continue;
      byTask.set(row.taskId, thumb);
      const key = JSON.stringify([row.eventDay ?? null, row.venueName || null, row.hallName || null, row.boothCode]);
      if (!byBooth.has(key)) byBooth.set(key, thumb);
    }
    return { byTask, byBooth };
  }, [tasks]);
  const rows = useMemo(() => {
    // Same rule as the client cards, so the image adds up to the card's total.
    const lines = clientKey === undefined ? baseScopedLines : baseScopedLines.filter(line =>
      !line.boothExpenseId && !line.unallocatedItemId && comparisonCustomerKey(line.customerName) === clientKey);
    return summaryRowsFromLedgerLines(lines, lineKind).map((row, index) => {
      const { taskId, recorderId, proposal, boothPricing } = lines[index];
      const boothThumbnail = (taskId ? thumbs.byTask.get(taskId) : undefined) ?? thumbs.byBooth.get(row.boothKey ?? '') ?? null;
      return { ...row, confirmed: Boolean(recorderId && !proposal && !boothPricing?.pendingAllocation), boothThumbnail };
    });
  }, [clientKey, baseScopedLines, lineKind, thumbs]);
  const clientChip = client ? t('recFilterPrefixCustomer') + client.displayName : '';
  const mapBoothHyphenated = useContext(BoothCodeDisplayContext);
  const input = useMemo<SummaryImageInput>(() => ({
    eventName, dayLabel, theme, locale, rows, mapBoothHyphenated, fileKey: scope.eventId,
    scopeChips: [...(baseScopeChips ?? []), ...(clientChip ? [{ key: 'customer', label: clientChip, tone: 'accent' as const }] : [])],
  }), [eventName, dayLabel, theme, locale, rows, mapBoothHyphenated, scope.eventId, baseScopeChips, clientChip]);

  const preview = useSummaryPreview(input, scope);
  const { options, generated, updating, loadingThumbnails } = preview;
  const status = !loaded && preview.status === 'empty' ? 'loading' : preview.status;
  const pages = generated?.result.pages ?? [];
  const bytes = pages.reduce((sum, page) => sum + page.byteSize, 0);
  const meta = pages.length === 0 ? (status === 'loading' ? t('recShareGenerating') : '—')
    : `${formatSummaryFileSize(bytes)} · ${pages[0].pixelWidth}×${pages[0].pixelHeight}${pages.length > 1 ? t('recSharePagesSuffix', { count: pages.length }) : ''}`;
  const pick = (key: string) => { setSelectedKey(key); setZoom(1); stageRef.current?.scrollTo({ top: 0, left: 0 }); };
  const gapPill = (card: ClientReconciliationDeckCard) => card.shortageQty > 0
    ? <span className="rv2-gap" data-kind={card.gaps.short > 0 ? 'short' : 'open'}>{formatGapSummary(r, card.gaps)}</span> : null;

  return <section className="rss-studio" data-mobile={isMobile || undefined} aria-label={r('studioTitle')} aria-busy={loading || !loaded}>
    <header className="rss-head">
      <div className="rss-head-text"><h2>{r('studioTitle')}</h2><p>{r('studioSubtitle')}</p></div>
      {scopeControls ? <div className="rss-scope">{scopeControls}</div> : null}
      <button type="button" className="rv2-btn" onClick={onBackToLedger}><ArrowLeft size={16} aria-hidden="true" />{r('studioBackToLedger')}</button>
    </header>
    <div className="rss-work">
      <div className="rss-rail">
        <div className="rss-search">
          <Search size={15} aria-hidden="true" />
          <input type="search" value={query} placeholder={r('studioSearchPlaceholder')} aria-label={r('studioSearchPlaceholder')} onChange={event => setQuery(event.target.value)} />
          {query ? <button type="button" aria-label={t('commonClear')} onClick={() => setQuery('')}><X size={15} aria-hidden="true" /></button> : null}
        </div>
        <div className="rss-filters" role="group" aria-label={r('studioClientCount', { n: cards.length })}>
          {FILTERS.map(({ key, label, test }) => <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}>
            {r(label)}<small>{cards.filter(card => test(card)).length}</small>
          </button>)}
        </div>
        <div className="rss-list" role="group" aria-label={r('deckTitle')}>
          <button type="button" className="rss-client rss-client--all" aria-pressed={!client} onClick={() => pick(ALL_KEY)}>
            <span className="rss-client-who"><Layers size={18} aria-hidden="true" /><b>{r('studioAllVisibleCard')}</b></span>
            <small>{r('studioAllVisibleSub')}</small>
          </button>
          {visibleCards.map(card => <button key={card.customerKey} type="button" className="rss-client" data-tone={card.tone} aria-pressed={card.customerKey === clientKey}
            onClick={event => { event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' }); pick(card.customerKey); }}>
            <span className="rss-client-who"><i className="rv2-avatar" data-tone={card.tone} aria-hidden="true">{card.initial}</i><b>{card.displayName}</b></span>
            <span className="rss-client-sum"><strong>{ledgerMoney(card.actualMinor)}</strong><small>{r('deckBoughtRatio', { got: card.fulfilledQty, want: card.requestedQty })}</small></span>
            {card.shortageQty > 0 || card.verified ? <span className="rss-client-foot">{gapPill(card)}{card.verified ? <InkStamp /> : null}</span> : null}
          </button>)}
          {loaded && visibleCards.length === 0 ? <p className="rss-none" role="status">{r(cards.length ? 'studioNoSearchMatch' : 'studioEmptyClients')}</p> : null}
          {!loaded && cards.length === 0 ? <i className="rss-ghost" aria-hidden="true" /> : null}
        </div>
      </div>

      {client ? <div className="rss-focus" data-tone={client.tone}>
        <p className="rss-focus-who">
          <i className="rv2-avatar" data-tone={client.tone} aria-hidden="true">{client.initial}</i><b>{client.displayName}</b><strong>{ledgerMoney(client.actualMinor)}</strong>
          <span className="rv2-badge" data-verified={client.verified}>{r(client.verified ? 'stampVerified' : 'stampPending')}</span>{gapPill(client)}
        </p>
        {/* Keyed by link, so "copied" never carries over to another client. */}
        {client.portalUrl ? <PortalLink key={client.portalUrl} r={r} url={client.portalUrl} /> : <div className="rv2-portal" data-missing="true">
          <p>{r('deckPortalMissing')}</p>
          {onOpenPortalLinks ? <button type="button" className="rv2-btn" onClick={onOpenPortalLinks}><Link2 size={16} aria-hidden="true" />{r('deckPortalEnableBtn')}</button> : null}
        </div>}
      </div> : null}

      <div className="rss-tune" data-open={tuneOpen || undefined}>
        <button type="button" className="rss-tune-bar" aria-expanded={tuneOpen} aria-controls={drawerId} onClick={() => setTuneOpen(value => !value)}>
          <SlidersHorizontal size={16} aria-hidden="true" /><b>{t('recShareCustomizeToggle')}</b>
          <span>{t(options.layout === 'receipt' ? 'recShareLayoutReceipt' : 'recShareLayoutOshinagaki')}</span>
          <small>{t('recShareCustomizeActiveCount', { count: countActiveSummaryBlocks(options) })}</small><ChevronDown size={16} aria-hidden="true" />
        </button>
        <div className="rss-tune-body" id={drawerId}>
          <ReconciliationShareCustomizer options={options} onChange={preview.changeOptions} onReset={preview.resetOptions}
            variant={isMobile ? 'mobile' : 'desktop'} loadingThumbnails={loadingThumbnails} />
        </div>
      </div>

      <div className="rss-canvas">
        <div className="rss-canvas-head"><h3><ImageDown size={16} aria-hidden="true" />{r('studioPreviewHeading')}</h3>{status === 'ready' ? <span>{r('studioZoomHint')}</span> : null}</div>
        <div className="rss-stage" ref={stageRef} tabIndex={-1} role="group" aria-label={r('studioPreviewHeading')} data-updating={updating || undefined} aria-busy={status === 'loading' || updating}>
          {(status === 'loading' || status === 'empty') && <div className="rss-state" data-kind={status} role="status">{t(status === 'loading' ? 'recShareGenerating' : 'recShareNoData')}</div>}
          {status === 'error' && <div className="rss-state" data-kind="error" role="alert">
            <p>{preview.errorText || t('recShareGenerateError')}</p>
            <button type="button" className="rv2-btn" onClick={preview.retry}><RotateCcw size={15} aria-hidden="true" />{t('commonRetry')}</button>
          </div>}
          {status === 'ready' && (updating || loadingThumbnails) && <div className="rss-updating"><span>{t(loadingThumbnails ? 'recShareLoadingThumbs' : 'recShareGenerating')}</span></div>}
          {generated && generated.result.mode !== 'full' && <p className="rss-compact" role="status">
            {generated.result.mode === 'compact' ? t('recShareCompactSingle') : t('recShareCompactMulti', { count: pages.length })}
          </p>}
          {generated && <button type="button" className="rss-paper" data-zoom={zoom} aria-label={t(zoom === 1 ? 'recShareTapZoomIn' : 'recShareTapZoomOut')}
            onClick={() => setZoom(value => value === 1 ? 2 : 1)}>
            {/* Keyed by page, so an updated image replaces the old one in place without a blank frame. */}
            {generated.urls.map((url, index) => <img key={index} src={url} alt={t('recSharePageAlt', { index: index + 1, total: pages.length })}
              draggable={false} width={pages[index].logicalWidth} height={pages[index].logicalHeight} />)}
          </button>}
        </div>
      </div>
      <ExportBar generated={generated} exportable={status === 'ready' && !updating && !loadingThumbnails} isMobile={isMobile}
        input={input} showBoothInfo={options.showBoothInfo} meta={meta} />
    </div>
  </section>;
}
