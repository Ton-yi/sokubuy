import { useEffect, useId, useRef, useState, type ComponentProps, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ArrowLeft, Globe, RotateCcw, Search, X, ZoomIn, ZoomOut } from 'lucide-react';
import { useMapsMessages } from '../../i18n/maps.ts';
import type { CloudMapDraft } from '../../lib/cloud-map-drafts.ts';
import { fieldMapCanvasSize } from '../../lib/field-map-camera.ts';
import {
  MARKETPLACE_SERIES_TAGS, getMapMarketplaceDetail, importMarketplaceMapToTeam, listMapMarketplace, unpublishMarketplaceMap,
  type MarketplaceListingDetail, type MarketplaceListingSummary, type MarketplaceSeriesFilter,
} from '../../lib/map-marketplace.ts';
import { mapRequestBearer } from '../../lib/map-request-auth.ts';
import { signManagedMediaPaths } from '../../lib/media-storage.ts';
import { MapGeometryPreview } from '../MapGeometryPreview.tsx';
import TemplateVenuePicker, { type TemplateLocation } from '../TemplateVenuePicker.tsx';
import './map-marketplace.css';

type PickerProps = ComponentProps<typeof TemplateVenuePicker>;
type Venue = NonNullable<PickerProps['venues']>[number];
type HallRow = NonNullable<PickerProps['halls']>[number];

export type MapMarketplaceModalProps = {
  client: SupabaseClient;
  userId: string;
  teamId: string;
  canImport: boolean;
  /** Search text to open with, e.g. the hall the user is adding a map to. */
  initialSearch?: string;
  venues: readonly Pick<Venue, 'id' | 'name'>[];
  halls: readonly HallRow[];
  scope: string;
  onCreateVenue?: (name: string) => Promise<Pick<Venue, 'id' | 'name'>>;
  onCreateHall?: (venue: Pick<Venue, 'id' | 'name'>, name: string) => Promise<HallRow>;
  onImported: (draft: CloudMapDraft) => Promise<void> | void;
  onCatalogChanged?: () => void;
  onClose: () => void;
};

type ListRequest = { search: string; series: MarketplaceSeriesFilter; offset: number };
type ListPage = { items: MarketplaceListingSummary[]; total: number; next: number };
type View = { scale: number; x: number; y: number };

const PAGE_SIZE = 24;
const SEARCH_DEBOUNCE_MS = 220;
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 4;
const ZOOM_STEP = 0.25;
const WHEEL_THRESHOLD = 50;
const HOME_VIEW: View = { scale: 1, x: 0, y: 0 };
const SERIES_LABEL = { all: 'mktSeriesAll', comiket: 'mktSeriesComiket', comitia: 'mktSeriesComitia', other: 'mktSeriesOther' } as const;

const errorCode = (error: unknown) => error instanceof Error ? error.message : '';
const placeOf = (listing: MarketplaceListingSummary) => [listing.venueName, listing.hallName].filter(Boolean).join(' · ');

/** Reads one path's URL whether the signer answers with a Map, a keyed record or a list. */
function signedUrlFor(signed: unknown, path: string): string | null {
  const entry: unknown = signed instanceof Map ? signed.get(path)
    : Array.isArray(signed) ? signed[0]
      : signed && typeof signed === 'object' ? (signed as Record<string, unknown>)[path] : null;
  const url = entry && typeof entry === 'object' ? (entry as { signedUrl?: unknown }).signedUrl : entry;
  return typeof url === 'string' && url ? url : null;
}

function clampView(view: View, viewport: HTMLElement | null, ratio: number): View {
  if (!viewport) return view;
  const vw = viewport.clientWidth, vh = viewport.clientHeight;
  const stageW = vw / Math.max(1, vh) > ratio ? vh * ratio : vw;
  const limitX = Math.max(40, (stageW * view.scale) / 2);
  const limitY = Math.max(40, ((stageW / Math.max(0.01, ratio)) * view.scale) / 2);
  return { scale: view.scale, x: Math.min(limitX, Math.max(-limitX, view.x)), y: Math.min(limitY, Math.max(-limitY, view.y)) };
}

function MarketplaceMapCanvas({ client, userId, detail }: { client: SupabaseClient; userId: string; detail: MarketplaceListingDetail }) {
  const { t } = useMapsMessages();
  const viewportRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ id: number; startX: number; startY: number; x: number; y: number } | null>(null);
  const [view, setView] = useState<View>(HOME_VIEW);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [imageFailed, setImageFailed] = useState(false);
  const [imageAttempt, setImageAttempt] = useState(0);
  const file = detail.templatePayload;
  const canvas = fieldMapCanvasSize(file.background);
  const canvasRatio = canvas.width / Math.max(1, canvas.height);
  const { backgroundPath } = detail;

  useEffect(() => {
    setImageUrl(null);
    setImageFailed(false);
    if (!backgroundPath) return;
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      const bearer = await mapRequestBearer(client, userId, signal);
      const signed: unknown = await signManagedMediaPaths(client, 'stallrun-map-drafts', [backgroundPath], 300, signal, bearer);
      if (signal.aborted) return;
      const url = signedUrlFor(signed, backgroundPath);
      setImageUrl(url);
      setImageFailed(!url);
    })().catch(() => { if (!signal.aborted) setImageFailed(true); });
    return () => controller.abort();
  }, [client, userId, backgroundPath, imageAttempt]);

  function zoom(direction: 1 | -1, point = { x: 0, y: 0 }) {
    setView(previous => {
      const scale = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, previous.scale + direction * ZOOM_STEP));
      const ratio = scale / previous.scale;
      return ratio === 1 ? previous : clampView({
        scale,
        x: point.x - (point.x - previous.x) * ratio,
        y: point.y - (point.y - previous.y) * ratio,
      }, viewportRef.current, canvasRatio);
    });
  }

  // React registers wheel listeners as passive, so page scrolling can only be stopped from a native listener.
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    let travelled = 0;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      travelled += event.deltaY * (event.deltaMode === 1 ? 33 : 1);
      if (Math.abs(travelled) < WHEEL_THRESHOLD) return;
      const rect = viewport.getBoundingClientRect();
      dragRef.current = null;
      zoom(travelled > 0 ? -1 : 1, { x: event.clientX - rect.left - rect.width / 2, y: event.clientY - rect.top - rect.height / 2 });
      travelled = 0;
    };
    viewport.addEventListener('wheel', onWheel, { passive: false });
    return () => viewport.removeEventListener('wheel', onWheel);
  }, []);

  function startDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || dragRef.current) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { id: event.pointerId, startX: event.clientX, startY: event.clientY, x: view.x, y: view.y };
  }
  function moveDrag(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.id !== event.pointerId) return;
    const x = drag.x + event.clientX - drag.startX;
    const y = drag.y + event.clientY - drag.startY;
    setView(previous => clampView({ scale: previous.scale, x, y }, viewportRef.current, canvasRatio));
  }
  function endDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (dragRef.current?.id === event.pointerId) dragRef.current = null;
  }

  const showImage = Boolean(imageUrl) && !imageFailed;
  const stageStyle = { aspectRatio: `${canvas.width} / ${canvas.height}`, '--mkt-stage-ratio': canvas.width / canvas.height } as CSSProperties;
  return <div className="map-marketplace-canvas-shell">
    <div ref={viewportRef} className="map-marketplace-viewport" onPointerDown={startDrag} onPointerMove={moveDrag}
      onPointerUp={endDrag} onPointerCancel={endDrag} onLostPointerCapture={endDrag}>
      <div className="map-marketplace-transform" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}>
        <div className={`map-marketplace-stage${showImage ? ' has-bg' : ''}`} style={stageStyle}>
          {showImage && <img className="map-marketplace-bg" src={imageUrl ?? undefined} alt="" draggable={false}
            style={{ opacity: file.background?.opacity ?? 0.85 }} onError={() => setImageFailed(true)} />}
          <MapGeometryPreview file={file} large />
        </div>
      </div>
    </div>
    <div className="map-marketplace-zoom">
      <button type="button" aria-label={t('mktZoomOut')} title={t('mktZoomOut')} disabled={view.scale <= ZOOM_MIN} onClick={() => zoom(-1)}><ZoomOut size={16} aria-hidden="true" /></button>
      <output>{t('mktZoomLabel', { percent: Math.round(view.scale * 100) })}</output>
      <button type="button" aria-label={t('mktZoomIn')} title={t('mktZoomIn')} disabled={view.scale >= ZOOM_MAX} onClick={() => zoom(1)}><ZoomIn size={16} aria-hidden="true" /></button>
      <button type="button" aria-label={t('mktZoomReset')} title={t('mktZoomReset')} onClick={() => setView(HOME_VIEW)}><RotateCcw size={16} aria-hidden="true" /></button>
    </div>
    {imageFailed && <button type="button" className="map-marketplace-quiet map-marketplace-bg-retry" onClick={() => setImageAttempt(attempt => attempt + 1)}>
      <RotateCcw size={14} aria-hidden="true" />{t('mktRetry')}</button>}
  </div>;
}

export default function MapMarketplaceModal({ client, userId, teamId, canImport, initialSearch, venues, halls, scope,
  onCreateVenue, onCreateHall, onImported, onCatalogChanged, onClose }: MapMarketplaceModalProps) {
  const { t } = useMapsMessages();
  const headingId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const listAbortRef = useRef<AbortController | null>(null);
  const actionRef = useRef<AbortController | null>(null);
  const trimmedInitial = (initialSearch ?? '').trim();
  const [query, setQuery] = useState(trimmedInitial);
  const [request, setRequest] = useState<ListRequest>({ search: trimmedInitial, series: 'all', offset: 0 });
  const [list, setList] = useState<ListPage>({ items: [], total: 0, next: 0 });
  const [listState, setListState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<MarketplaceListingDetail | null>(null);
  const [detailFailed, setDetailFailed] = useState(false);
  const [detailAttempt, setDetailAttempt] = useState(0);
  const [customName, setCustomName] = useState('');
  const [location, setLocation] = useState<TemplateLocation | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState<'import' | 'unpublish' | null>(null);
  const [failure, setFailure] = useState<{ kind: 'import' | 'unpublish'; text: string } | null>(null);
  const [notice, setNotice] = useState('');
  const importing = busy === 'import';
  const totalCount = list.total;
  const hasMore = listState === 'ready' && list.next < totalCount;
  const showItems = request.offset > 0 || listState === 'ready';
  const selected = detail ?? list.items.find(item => item.id === selectedId) ?? null;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => { actionRef.current?.abort(); dialog?.close(); };
  }, []);

  useEffect(() => {
    const search = query.trim();
    const timer = setTimeout(() => setRequest(previous => previous.search === search ? previous : { ...previous, search, offset: 0 }), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    const controller = new AbortController();
    listAbortRef.current = controller;
    const { signal } = controller;
    const { search, series, offset } = request;
    setListState('loading');
    void listMapMarketplace(client, userId, { search, seriesTag: series, limit: PAGE_SIZE, offset }, signal).then(page => {
      if (signal.aborted) return;
      setList(previous => {
        const kept = offset ? previous.items : [];
        const known = new Set(kept.map(item => item.id));
        return {
          items: [...kept, ...page.items.filter(item => !known.has(item.id))],
          total: page.totalCount,
          next: page.items.length ? offset + page.items.length : page.totalCount,
        };
      });
      setListState('ready');
    }).catch(() => { if (!signal.aborted) setListState('error'); });
    return () => { controller.abort(); if (listAbortRef.current === controller) listAbortRef.current = null; };
  }, [client, userId, request]);

  // Later pages load as the end of the grid approaches, so every counted listing stays reachable.
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!hasMore || selectedId !== null || !sentinel || typeof IntersectionObserver !== 'function') return;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      setRequest(previous => ({ ...previous, offset: list.next }));
    }, { root: resultsRef.current, rootMargin: '240px' });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMore, selectedId, list.next]);

  useEffect(() => {
    setDetail(null);
    setDetailFailed(false);
    if (selectedId === null) return;
    const controller = new AbortController();
    const { signal } = controller;
    void getMapMarketplaceDetail(client, userId, selectedId, signal)
      .then(loaded => { if (!signal.aborted) setDetail(loaded); })
      .catch(() => { if (!signal.aborted) setDetailFailed(true); });
    return () => controller.abort();
  }, [client, userId, selectedId, detailAttempt]);

  function openListing(id: string | null) {
    setSelectedId(id); setNotice(''); setFailure(null); setConfirming(false); setCustomName(''); setLocation(null);
  }
  function beginAction(kind: 'import' | 'unpublish') {
    if (actionRef.current) return null;
    const controller = new AbortController();
    actionRef.current = controller; setBusy(kind); setFailure(null);
    return controller;
  }

  async function unpublish() {
    if (!detail || busy) return;
    const controller = beginAction('unpublish');
    if (!controller) return;
    const { signal } = controller;
    const { id } = detail;
    try {
      await unpublishMarketplaceMap(client, userId, id, signal);
      if (signal.aborted) return;
      listAbortRef.current?.abort();
      setList(previous => {
        const present = previous.items.some(item => item.id === id);
        return {
          items: previous.items.filter(item => item.id !== id),
          total: present ? Math.max(0, previous.total - 1) : previous.total,
          next: present ? Math.max(0, previous.next - 1) : previous.next,
        };
      });
      openListing(null);
      setNotice(t('mktUnpublishedNotice'));
      onCatalogChanged?.();
    } catch (error) {
      if (!signal.aborted) setFailure({ kind: 'unpublish', text: t(errorCode(error) === 'PERMISSION_DENIED' ? 'mktPublishPermissionError' : 'mktActionError') });
    } finally {
      if (actionRef.current === controller) actionRef.current = null;
      if (!signal.aborted) setBusy(null);
    }
  }

  async function importListing() {
    if (!detail || !canImport || busy) return;
    const controller = beginAction('import');
    if (!controller) return;
    const { signal } = controller;
    let draft: CloudMapDraft;
    try {
      const result = await importMarketplaceMapToTeam(client, {
        listingId: detail.id, targetTeamId: teamId, userId, localScope: scope,
        venueId: location?.venueId ?? null, hallId: location?.hallId ?? null,
        customName: customName.trim() || null, backgroundPath: detail.backgroundPath,
      }, signal);
      if (signal.aborted) return;
      draft = result.draft;
    } catch (error) {
      if (actionRef.current === controller) actionRef.current = null;
      if (signal.aborted) return;
      setFailure({ kind: 'import', text: t(errorCode(error) === 'PERMISSION_DENIED' ? 'mktImportReadOnlyHint' : 'mktActionError') });
      setBusy(null);
      return;
    }
    // The team copy exists from here on: a failing host refresh must not invite a second, duplicate import.
    try { await onImported(draft); } catch { /* The host owns reporting for its own refresh. */ }
    if (actionRef.current === controller) actionRef.current = null;
    if (!signal.aborted) onClose();
  }

  return <dialog ref={dialogRef} className="map-marketplace-dialog" aria-labelledby={headingId}
    onCancel={event => { if (event.target !== event.currentTarget) return; event.preventDefault(); if (!busy) onClose(); }}
    onClose={() => { if (dialogRef.current && !dialogRef.current.open) onClose(); }}>
    <header className="map-marketplace-header">
      <span className="map-marketplace-mark"><Globe size={20} aria-hidden="true" /></span>
      <div><h2 id={headingId}>{t('mktModalTitle')}</h2><p>{t('mktModalSubtitle')}</p></div>
      <button type="button" className="map-marketplace-close" aria-label={t('mktClose')} disabled={busy !== null} onClick={onClose}><X size={18} aria-hidden="true" /></button>
    </header>
    {selectedId === null ? <>
      <div className="map-marketplace-toolbar">
        <label className="map-marketplace-search"><Search size={16} aria-hidden="true" />
          <input type="search" value={query} placeholder={t('mktSearchPlaceholder')} aria-label={t('mktSearchAria')} onChange={event => { setNotice(''); setQuery(event.currentTarget.value); }} /></label>
        <div className="map-marketplace-segments" role="group" aria-label={t('mktPublishSeriesLabel')}>{MARKETPLACE_SERIES_TAGS.map(tag => <button key={tag} type="button" aria-pressed={request.series === tag}
          onClick={() => { setNotice(''); setRequest(previous => previous.series === tag ? previous : { ...previous, series: tag, offset: 0 }); }}>{t(SERIES_LABEL[tag])}</button>)}</div>
        {showItems && <span className="map-marketplace-pill">{t('mktTotalCount', { count: totalCount })}</span>}
      </div>
      <div ref={resultsRef} className="map-marketplace-results">
        {notice && <p className="map-marketplace-notice" role="status">{notice}</p>}
        {showItems && list.items.length > 0 && <ul className="map-marketplace-grid">{list.items.map(item => <li key={item.id} className="map-marketplace-card">
          <div className="map-marketplace-card-title"><h3>{item.title}</h3><span className="map-marketplace-pill">{t('mktVersionBadge', { version: item.version })}</span>
            <span className="map-marketplace-pill is-accent">{t(SERIES_LABEL[item.seriesTag])}</span></div>
          {placeOf(item) && <p className="map-marketplace-place">{placeOf(item)}</p>}
          <p className="map-marketplace-team">{t('mktByTeam', { team: item.publisherTeamName })}</p>
          {item.description && <p className="map-marketplace-desc">{item.description}</p>}
          <div className="map-marketplace-card-foot">
            <div className="map-marketplace-meta"><span>{t('mktBoothsCount', { count: item.boothCount })}</span><span>{t('mktImportsCount', { count: item.importsCount })}</span>
              <span className="map-marketplace-pill">{t(item.mapBoothHyphenated ? 'mktFormatHyphenated' : 'mktFormatCompact')}</span></div>
            <button type="button" className="map-marketplace-primary" onClick={() => openListing(item.id)}>{t('mktPreviewAction')}</button>
          </div>
        </li>)}</ul>}
        {listState === 'loading' && <p className="map-marketplace-state" role="status">{t('mktLoading')}</p>}
        {listState === 'error' && <div className="map-marketplace-state" role="alert"><p>{t('mktActionError')}</p>
          <button type="button" className="map-marketplace-quiet" onClick={() => setRequest(previous => ({ ...previous }))}>{t('mktRetry')}</button></div>}
        {listState === 'ready' && !hasMore && list.items.length === 0 && <p className="map-marketplace-state">{t('mktEmpty')}</p>}
        {hasMore && <div ref={sentinelRef} className="map-marketplace-sentinel" aria-hidden="true" />}
      </div>
    </> : <>
      <div className="map-marketplace-subhead">
        <button type="button" className="map-marketplace-quiet" autoFocus disabled={busy !== null} onClick={() => openListing(null)}><ArrowLeft size={16} aria-hidden="true" />{t('mktBackToList')}</button>
        {selected && <div className="map-marketplace-subhead-text"><h3>{selected.title}</h3><p className="map-marketplace-meta"><span>{t('mktByTeam', { team: selected.publisherTeamName })}</span>
          <span>{t('mktBoothsCount', { count: selected.boothCount })}</span><span>{t('mktImportsCount', { count: selected.importsCount })}</span></p></div>}
        {detail?.canUnpublish && !confirming && <button type="button" className="map-marketplace-quiet is-danger" disabled={busy !== null} onClick={() => setConfirming(true)}>{t('mktUnpublishButton')}</button>}
      </div>
      {detail?.canUnpublish && confirming && <div className="map-marketplace-confirm" role="group" aria-label={t('mktUnpublishButton')}><p>{t('mktUnpublishConfirm', { title: detail.title })}</p>
        <button type="button" className="map-marketplace-quiet" disabled={busy !== null} onClick={() => setConfirming(false)}>{t('bgLibCancel')}</button>
        <button type="button" className="map-marketplace-quiet is-danger" disabled={busy !== null} onClick={() => void unpublish()}>{t(busy === 'unpublish' ? 'mktUnpublishing' : 'mktUnpublishButton')}</button></div>}
      {failure?.kind === 'unpublish' && <p className="map-marketplace-error" role="alert">{failure.text}</p>}
      {detail ? <div className="map-marketplace-detail">
        <MarketplaceMapCanvas key={detail.id} client={client} userId={userId} detail={detail} />
        <section className="map-marketplace-import-panel">
          <h4>{t('mktImportSectionTitle')}</h4>
          {detail.description && <p className="map-marketplace-panel-desc">{detail.description}</p>}
          <label className="map-marketplace-field"><span>{t('mktImportNameLabel')}</span>
            <input type="text" maxLength={80} value={customName} placeholder={t('mktImportNamePlaceholder')} disabled={busy !== null || !canImport} onChange={event => setCustomName(event.currentTarget.value)} /></label>
          <TemplateVenuePicker scope={scope} value={location} onChange={setLocation} disabled={busy !== null || !canImport} venues={venues} halls={halls}
            allowLocalVenue={false} cloudCatalogue onCreateVenue={onCreateVenue} onCreateHall={onCreateHall} />
          <p className="map-marketplace-hint">{t('mktImportLocationHint')}</p>
          {failure?.kind === 'import' && <p className="map-marketplace-error" role="alert">{failure.text}</p>}
          {canImport ? <button type="button" className="map-marketplace-primary is-wide" disabled={busy !== null} onClick={() => void importListing()}>{t(importing ? 'mktImporting' : 'mktImportButton')}</button>
            : <p className="map-marketplace-notice">{t('mktImportReadOnlyHint')}</p>}
        </section>
      </div> : detailFailed ? <div className="map-marketplace-state" role="alert"><p>{t('mktDetailError')}</p>
        <button type="button" className="map-marketplace-quiet" onClick={() => setDetailAttempt(attempt => attempt + 1)}>{t('mktRetry')}</button></div>
        : <p className="map-marketplace-state" role="status">{t('mktDetailLoading')}</p>}
    </>}
  </dialog>;
}
