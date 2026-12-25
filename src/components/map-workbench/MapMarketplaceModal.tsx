import { useEffect, useId, useRef, useState, type ComponentProps, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ArrowLeft, CheckCircle2, Globe, Plus, RotateCcw, Search, X, ZoomIn, ZoomOut } from 'lucide-react';
import { useMapsMessages } from '../../i18n/maps.ts';
import type { CloudMapDraft } from '../../lib/cloud-map-drafts.ts';
import { fieldMapCanvasSize } from '../../lib/field-map-camera.ts';
import {
  importMarketplaceMapToTeam, listMapMarketplace, listMyTeamMarketplaceMaps, mergeMarketplaceSeriesTags, unpublishMarketplaceMap,
  type MarketplaceListingDetail, type MarketplaceListingSummary, type MarketplaceSeriesFilter,
} from '../../lib/map-marketplace.ts';
import { MapGeometryPreview } from '../MapGeometryPreview.tsx';
import TemplateVenuePicker, { type TemplateLocation } from '../TemplateVenuePicker.tsx';
import { MarketplaceListingCard, fetchMarketplaceBgUrl, fetchMarketplaceDetail, getCachedMarketplaceBgUrl,
  getCachedMarketplaceDetail, setCachedMarketplaceBgUrl } from './MarketplaceCardThumb.tsx';
import MarketplaceSeriesFilterMenu from './MarketplaceSeriesFilterMenu.tsx';
import MarketplaceSharePicker from './MarketplaceSharePicker.tsx';
import './map-marketplace.css';
import './map-marketplace-v081.css';

type PickerProps = ComponentProps<typeof TemplateVenuePicker>;
type Venue = NonNullable<PickerProps['venues']>[number];
type HallRow = NonNullable<PickerProps['halls']>[number];

export type MapMarketplaceModalProps = {
  /** Renders inline as a map workspace tab instead of opening a modal dialog. */
  embedded?: boolean;
  /** The host raises this after sharing elsewhere, so an open browse list is read again. */
  catalogVersion?: number;
  client: SupabaseClient;
  userId: string;
  teamId: string;
  canImport: boolean;
  /** Search text to open with, e.g. the hall the user is adding a map to. */
  initialSearch?: string;
  venues: readonly Pick<Venue, 'id' | 'name'>[];
  halls: readonly HallRow[];
  scope: string;
  /** Sharing needs both the permission and a host that can open the publish dialog. */
  canPublish?: boolean;
  teamDrafts?: readonly CloudMapDraft[];
  /** The team's published listings; read from the server when the host does not pass them. */
  teamListings?: readonly MarketplaceListingSummary[];
  /** Hall an import goes to unless the user picks another one. */
  defaultLocation?: TemplateLocation | null;
  inActivityContext?: boolean;
  onRequestPublish?: (draft: CloudMapDraft) => void;
  onApplyImported?: (draft: CloudMapDraft) => void;
  onCreateVenue?: (name: string) => Promise<Pick<Venue, 'id' | 'name'>>;
  onCreateHall?: (venue: Pick<Venue, 'id' | 'name'>, name: string) => Promise<HallRow>;
  onImported: (draft: CloudMapDraft) => Promise<void> | void;
  onCatalogChanged?: () => void;
  /** Every series in use, for the host's publish dialog to offer. */
  onSeriesTagsChange?: (tags: string[]) => void;
  onBusyChange?: (busy: boolean) => void;
  onClose: () => void;
};

type ListRequest = { search: string; series: MarketplaceSeriesFilter; offset: number };
type ListPage = { items: MarketplaceListingSummary[]; total: number; next: number };
type View = { scale: number; x: number; y: number };

const PAGE_SIZE = 24, SEARCH_DEBOUNCE_MS = 220, NOTICE_MS = 4000;
const ZOOM_MIN = 0.5, ZOOM_MAX = 4, ZOOM_STEP = 0.25, WHEEL_THRESHOLD = 50;
const HOME_VIEW: View = { scale: 1, x: 0, y: 0 };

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
  const { backgroundPath, templatePayload: file } = detail;
  const canvas = fieldMapCanvasSize(file.background);
  const canvasRatio = canvas.width / Math.max(1, canvas.height);

  useEffect(() => {
    setImageUrl((backgroundPath && getCachedMarketplaceBgUrl(userId, backgroundPath)) || null);
    setImageFailed(false);
    if (!backgroundPath) return;
    const controller = new AbortController();
    const settle = (url: string | null) => { if (!controller.signal.aborted) { setImageUrl(url); setImageFailed(!url); } };
    void fetchMarketplaceBgUrl(client, userId, backgroundPath, controller.signal).then(settle, () => settle(null));
    return () => controller.abort();
  }, [client, userId, backgroundPath, imageAttempt]);

  function zoom(direction: 1 | -1, point = { x: 0, y: 0 }) {
    setView(previous => {
      const scale = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, previous.scale + direction * ZOOM_STEP));
      const ratio = scale / previous.scale;
      const x = point.x - (point.x - previous.x) * ratio, y = point.y - (point.y - previous.y) * ratio;
      return ratio === 1 ? previous : clampView({ scale, x, y }, viewportRef.current, canvasRatio);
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
    const x = drag.x + event.clientX - drag.startX, y = drag.y + event.clientY - drag.startY;
    setView(previous => clampView({ scale: previous.scale, x, y }, viewportRef.current, canvasRatio));
  }
  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => { if (dragRef.current?.id === event.pointerId) dragRef.current = null; };

  const showImage = Boolean(imageUrl) && !imageFailed;
  const stageStyle = { aspectRatio: `${canvas.width} / ${canvas.height}`, '--mkt-stage-ratio': canvas.width / canvas.height } as CSSProperties;
  return <div className="map-marketplace-canvas-shell">
    <div ref={viewportRef} className="map-marketplace-viewport" onPointerDown={startDrag} onPointerMove={moveDrag}
      onPointerUp={endDrag} onPointerCancel={endDrag} onLostPointerCapture={endDrag}>
      <div className="map-marketplace-transform" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}>
        <div className={`map-marketplace-stage${showImage ? ' has-bg' : ''}`} style={stageStyle}>
          {showImage && <img className="map-marketplace-bg" src={imageUrl ?? undefined} alt="" draggable={false} style={{ opacity: file.background?.opacity ?? 0.85 }}
            onError={() => { if (backgroundPath) setCachedMarketplaceBgUrl(userId, backgroundPath, null); setImageFailed(true); }} />}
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

export default function MapMarketplaceModal({ client, userId, teamId, canImport, initialSearch, venues, halls, scope, canPublish = false, teamDrafts,
  teamListings, defaultLocation = null, inActivityContext = false, onRequestPublish, onApplyImported, onCreateVenue, onCreateHall,
  onImported, onCatalogChanged, onSeriesTagsChange, onBusyChange, onClose, embedded = false, catalogVersion = 0 }: MapMarketplaceModalProps) {
  const { t } = useMapsMessages();
  const headingId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const actionRef = useRef<AbortController | null>(null);
  const trimmedInitial = (initialSearch ?? '').trim();
  const [query, setQuery] = useState(trimmedInitial);
  const [request, setRequest] = useState<ListRequest>({ search: trimmedInitial, series: 'all', offset: 0 });
  const [list, setList] = useState<ListPage>({ items: [], total: 0, next: 0 });
  const [listState, setListState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [discoveredSeriesTags, setDiscoveredSeriesTags] = useState<string[]>([]);
  const [tab, setTab] = useState<'explore' | 'mine'>('explore');
  const [fetchedMine, setFetchedMine] = useState<readonly MarketplaceListingSummary[] | null>(null);
  const [mineFailed, setMineFailed] = useState(false);
  const [mineAttempt, setMineAttempt] = useState(0);
  const [sharePickerOpen, setSharePickerOpen] = useState(false);
  const [selected, setSelected] = useState<MarketplaceListingSummary | null>(null);
  const [detail, setDetail] = useState<MarketplaceListingDetail | null>(null);
  const [detailFailed, setDetailFailed] = useState(false);
  const [detailAttempt, setDetailAttempt] = useState(0);
  const [customName, setCustomName] = useState('');
  const [location, setLocation] = useState<TemplateLocation | null>(null);
  const [importedDraft, setImportedDraft] = useState<CloudMapDraft | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState<'import' | 'unpublish' | null>(null);
  const [failure, setFailure] = useState<{ kind: 'import' | 'unpublish'; text: string } | null>(null);
  const [notice, setNotice] = useState('');

  const shareable = Boolean(canPublish && onRequestPublish), canApply = Boolean(inActivityContext && onApplyImported);
  const selectedId = selected?.id ?? null, selectedVersion = selected?.version ?? 1;
  const shown = detail ?? selected, exploring = tab === 'explore';
  const screen = sharePickerOpen && shareable ? 'share' : selected ? 'detail' : tab;
  const hostListsMine = teamListings !== undefined;
  const mine = teamListings ?? fetchedMine;
  const seriesOptions = mergeMarketplaceSeriesTags(discoveredSeriesTags, mine?.map(item => item.seriesTag), [request.series]);
  const hasMore = listState === 'ready' && list.next < list.total;
  const showItems = request.offset > 0 || listState === 'ready';
  // A listing updated from this dialog is newer in the team's own list than in the page read earlier.
  const rows = !exploring ? mine ?? [] : showItems ? list.items.map(item => mine?.find(own => own.id === item.id && own.version > item.version) ?? item) : [];
  const loading = exploring ? listState === 'loading' : !mine && !mineFailed;
  const failed = exploring ? listState === 'error' : !mine && mineFailed;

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

  useEffect(() => { if (notice) { const timer = setTimeout(() => setNotice(''), NOTICE_MS); return () => clearTimeout(timer); } }, [notice]);
  // Compared by content: the host's listings are a new array on every render, so identity would loop.
  useEffect(() => { if (discoveredSeriesTags.length) onSeriesTagsChange?.(seriesOptions); }, [discoveredSeriesTags.length > 0, seriesOptions.join('\n')]);

  useEffect(() => {
    const controller = new AbortController(), { signal } = controller, { search, series, offset } = request;
    setListState('loading');
    void listMapMarketplace(client, userId, { search, seriesTag: series, limit: PAGE_SIZE, offset }, signal).then(page => {
      if (signal.aborted) return;
      setList(previous => {
        const kept = offset ? previous.items : [];
        const known = new Set(kept.map(item => item.id));
        return { items: [...kept, ...page.items.filter(item => !known.has(item.id))], total: page.totalCount,
          next: page.items.length ? offset + page.items.length : page.totalCount };
      });
      setListState('ready'); setDiscoveredSeriesTags(page.seriesTags);
    }).catch(() => { if (!signal.aborted) setListState('error'); });
    return () => controller.abort();
  }, [client, userId, request]);
  useEffect(() => { if (catalogVersion) setRequest(previous => ({ ...previous, offset: 0 })); }, [catalogVersion]);

  useEffect(() => {
    if (hostListsMine) return;
    const controller = new AbortController(), { signal } = controller;
    setMineFailed(false);
    void listMyTeamMarketplaceMaps(client, userId, teamId, signal).then(items => { if (!signal.aborted) setFetchedMine(items); })
      .catch(() => { if (!signal.aborted) setMineFailed(true); });
    return () => controller.abort();
  }, [client, userId, teamId, hostListsMine, mineAttempt]);

  // Later pages load as the end of the grid approaches, so every counted listing stays reachable.
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!hasMore || screen !== 'explore' || !sentinel || typeof IntersectionObserver !== 'function') return;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      setRequest(previous => ({ ...previous, offset: list.next }));
    }, { root: embedded ? null : resultsRef.current, rootMargin: '240px' });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMore, screen, list.next, embedded]);

  // A thumbnail that already loaded this version opens at once; otherwise the running request is joined.
  useEffect(() => {
    const cached = selectedId ? getCachedMarketplaceDetail(userId, selectedId, selectedVersion) : undefined;
    setDetail(cached ?? null); setDetailFailed(false);
    if (!selectedId || cached) return;
    let active = true;
    void fetchMarketplaceDetail(client, userId, selectedId, selectedVersion)
      .then(loaded => { if (active) setDetail(loaded); }, () => { if (active) setDetailFailed(true); });
    return () => { active = false; };
  }, [client, userId, selectedId, selectedVersion, detailAttempt]);

  function openListing(item: MarketplaceListingSummary | null) {
    setSelected(item); setNotice(''); setFailure(null); setConfirming(false); setCustomName(''); setImportedDraft(null);
    setLocation(item ? defaultLocation : null);
  }
  function openTab(next: 'explore' | 'mine') {
    openListing(null); setSharePickerOpen(false); setTab(next);
    if (next === 'mine') setMineAttempt(attempt => attempt + 1);
  }

  /** One server action at a time; answers false when it failed or the dialog has gone. */
  async function run(kind: 'import' | 'unpublish', action: (signal: AbortSignal) => Promise<unknown>): Promise<boolean> {
    if (busy || actionRef.current) return false;
    const controller = new AbortController(), { signal } = controller;
    actionRef.current = controller; setBusy(kind); setFailure(null); onBusyChange?.(true);
    try {
      await action(signal);
      return !signal.aborted;
    } catch (error) {
      const denied = error instanceof Error && error.message === 'PERMISSION_DENIED';
      if (!signal.aborted) setFailure({ kind, text: t(!denied ? 'mktActionError' : kind === 'import' ? 'mktImportReadOnlyHint' : 'mktPublishPermissionError') });
      return false;
    } finally {
      if (actionRef.current === controller) actionRef.current = null;
      if (!signal.aborted) setBusy(null);
      onBusyChange?.(false);
    }
  }

  async function unpublish() {
    const id = detail?.id;
    if (!id || !await run('unpublish', signal => unpublishMarketplaceMap(client, userId, id, signal))) return;
    setFetchedMine(current => current?.filter(item => item.id !== id) ?? null);
    setListState('loading'); setRequest(previous => ({ ...previous, offset: 0 }));
    openListing(null); setNotice(t('mktUnpublishedNotice')); onCatalogChanged?.();
  }

  async function importListing() {
    if (!detail || !canImport || importedDraft) return;
    await run('import', async signal => {
      const { draft } = await importMarketplaceMapToTeam(client, {
        listingId: detail.id, targetTeamId: teamId, userId, localScope: scope, venueId: location?.venueId ?? null, hallId: location?.hallId ?? null,
        customName: customName.trim() || null, backgroundPath: detail.backgroundPath,
      }, signal);
      if (signal.aborted) return;
      // The team copy exists from here on: a failing host refresh must not invite a second, duplicate import.
      try { await onImported(draft); } catch { /* The host owns reporting for its own refresh. */ }
      setImportedDraft(draft);
    });
  }

  const shareButton = shareable && <button type="button" className="map-marketplace-quiet mkt-v081-share" disabled={busy !== null}
    onClick={() => { openListing(null); setSharePickerOpen(true); }}><Plus size={16} aria-hidden="true" />{t('mktShareOursBtn')}</button>;
  const tabs = <div className="mkt-v081-tabs" role="group" aria-label={t('mktModalTitle')}>{(['explore', 'mine'] as const).map(id => <button key={id} type="button"
    aria-pressed={screen !== 'share' && tab === id} disabled={busy !== null} onClick={() => openTab(id)}>{id === 'explore' ? t('mktTabExplore') : t('mktTabMine', { count: mine?.length ?? '…' })}</button>)}</div>;
  const content = screen === 'share' ? <MarketplaceSharePicker drafts={teamDrafts ?? []} venues={venues} halls={halls} preferredLocation={defaultLocation}
      publishedByDraftId={new Map(mine?.flatMap(item => item.sourceDraftId ? [[item.sourceDraftId, item] as const] : []))}
      onBack={() => setSharePickerOpen(false)} onPick={draft => { setSharePickerOpen(false); onRequestPublish?.(draft); }} /> : screen !== 'detail' ? <>
      {!embedded && tabs}
      {exploring && <div className="map-marketplace-toolbar">
        <label className="map-marketplace-search"><Search size={16} aria-hidden="true" />
          <input type="search" value={query} placeholder={t('mktSearchPlaceholder')} aria-label={t('mktSearchAria')} onChange={event => { setNotice(''); setQuery(event.currentTarget.value); }} /></label>
        <MarketplaceSeriesFilterMenu value={request.series} tags={seriesOptions} disabled={busy !== null}
          onChange={tag => { setNotice(''); setRequest(previous => previous.series === tag ? previous : { ...previous, series: tag, offset: 0 }); }} />
        {showItems && <span className="map-marketplace-pill">{t('mktTotalCount', { count: list.total })}</span>}
      </div>}
      <div key={tab} ref={resultsRef} className="map-marketplace-results">
        {notice && <p className="map-marketplace-notice" role="status">{notice}</p>}
        {rows.length > 0 && <ul className="map-marketplace-grid">{rows.map(item => <MarketplaceListingCard key={item.id} client={client} userId={userId} listing={item} scrollRoot={embedded ? undefined : resultsRef}
          localDraft={exploring ? undefined : teamDrafts?.find(draft => draft.id === item.sourceDraftId)}
          onOpen={() => openListing(item)} onUpdateShare={shareable ? onRequestPublish : undefined} />)}</ul>}
        {loading && <p className="map-marketplace-state" role="status">{t('mktLoading')}</p>}
        {failed && <div className="map-marketplace-state" role="alert"><p>{t('mktActionError')}</p>
          <button type="button" className="map-marketplace-quiet" onClick={() => exploring ? setRequest(previous => ({ ...previous })) : setMineAttempt(attempt => attempt + 1)}>{t('mktRetry')}</button></div>}
        {exploring && listState === 'ready' && !hasMore && rows.length === 0 && <p className="map-marketplace-state">{t('mktEmpty')}</p>}
        {!exploring && mine?.length === 0 && <div className="map-marketplace-state"><strong>{t('mktMineEmptyTitle')}</strong><p>{t('mktMineEmptyDesc')}</p>{shareButton}</div>}
        {exploring && hasMore && <div ref={sentinelRef} className="map-marketplace-sentinel" aria-hidden="true" />}
      </div>
    </> : <>
      <div className="map-marketplace-subhead">
        <button type="button" className="map-marketplace-quiet" autoFocus disabled={busy !== null} onClick={() => openListing(null)}><ArrowLeft size={16} aria-hidden="true" />{t('mktBackToList')}</button>
        {shown && <div className="map-marketplace-subhead-text"><h3>{shown.title}</h3><p className="map-marketplace-meta"><span>{t('mktByTeam', { team: shown.publisherTeamName })}</span>
          <span>{t('mktBoothsCount', { count: shown.boothCount })}</span><span>{t('mktImportsCount', { count: shown.importsCount })}</span></p></div>}
        {detail && selected?.canUnpublish && !confirming && <button type="button" className="map-marketplace-quiet is-danger" disabled={busy !== null} onClick={() => setConfirming(true)}>{t('mktUnpublishButton')}</button>}
      </div>
      {detail && confirming && <div className="map-marketplace-confirm" role="group" aria-label={t('mktUnpublishButton')}><p>{t('mktUnpublishConfirm', { title: detail.title })}</p>
        <button type="button" className="map-marketplace-quiet" disabled={busy !== null} onClick={() => setConfirming(false)}>{t('bgLibCancel')}</button>
        <button type="button" className="map-marketplace-quiet is-danger" disabled={busy !== null} onClick={() => void unpublish()}>{t(busy === 'unpublish' ? 'mktUnpublishing' : 'mktUnpublishButton')}</button></div>}
      {failure?.kind === 'unpublish' && <p className="map-marketplace-error" role="alert">{failure.text}</p>}
      {detail ? <div className="map-marketplace-detail">
        <MarketplaceMapCanvas key={detail.id} client={client} userId={userId} detail={detail} />
        <section className="map-marketplace-import-panel">{importedDraft ? <div className="mkt-v081-done" role="status">
          <CheckCircle2 size={24} aria-hidden="true" /><h4>{t('mktImportDoneTitle', { target: location?.hallName || importedDraft.file.name })}</h4>
          {canApply && Boolean(importedDraft.hallId && halls.some(h => h.id === importedDraft.hallId)) && <button type="button" className="map-marketplace-primary is-wide" autoFocus onClick={() => { onApplyImported?.(importedDraft); onClose(); }}>{t('mktImportDoneApplyBtn')}</button>}
          <button type="button" className={canApply && Boolean(importedDraft.hallId && halls.some(h => h.id === importedDraft.hallId)) ? 'map-marketplace-quiet' : 'map-marketplace-primary is-wide'} autoFocus={!(canApply && Boolean(importedDraft.hallId && halls.some(h => h.id === importedDraft.hallId)))} onClick={onClose}>{t('mktImportDoneViewBtn')}</button>
        </div> : <>
          <h4>{t('mktImportSectionTitle')}</h4>
          {detail.description && <p className="map-marketplace-panel-desc">{detail.description}</p>}
          <label className="map-marketplace-field"><span>{t('mktImportNameLabel')}</span>
            <input type="text" maxLength={80} value={customName} placeholder={t('mktImportNamePlaceholder')} disabled={busy !== null || !canImport} onChange={event => setCustomName(event.currentTarget.value)} /></label>
          <TemplateVenuePicker scope={scope} value={location} onChange={setLocation} disabled={busy !== null || !canImport} venues={venues} halls={halls}
            allowLocalVenue={false} cloudCatalogue onCreateVenue={onCreateVenue} onCreateHall={onCreateHall} />
          <p className="map-marketplace-hint">{t('mktImportLocationHint')}</p>
          {failure?.kind === 'import' && <p className="map-marketplace-error" role="alert">{failure.text}</p>}
          {canImport ? <button type="button" className="map-marketplace-primary is-wide" disabled={busy !== null} onClick={() => void importListing()}>{busy === 'import' ? t('mktImporting')
            : location?.hallName ? t('mktImportIntoHallBtn', { hall: location.hallName }) : t('mktImportButton')}</button> : <p className="map-marketplace-notice">{t('mktImportReadOnlyHint')}</p>}
        </>}</section>
      </div> : detailFailed ? <div className="map-marketplace-state" role="alert"><p>{t('mktDetailError')}</p>
        <button type="button" className="map-marketplace-quiet" onClick={() => setDetailAttempt(attempt => attempt + 1)}>{t('mktRetry')}</button></div>
        : <p className="map-marketplace-state" role="status">{t('mktDetailLoading')}</p>}
    </>;
  if (embedded) return <section className="map-marketplace-embedded" aria-label={t('mktModalTitle')}>
    <div className="mkt-embedded-bar">{tabs}
      {(screen === 'detail' || screen === 'share') && <button type="button" className="mkt-embedded-back" disabled={busy !== null} onClick={onClose}><ArrowLeft size={14} aria-hidden="true" />{t('mktBackToWorkspace')}</button>}
      {screen !== 'share' && shareButton}</div>
    {content}</section>;
  return <dialog ref={dialogRef} className="map-marketplace-dialog" aria-labelledby={headingId}
    onCancel={event => { if (event.target !== event.currentTarget) return; event.preventDefault(); if (!busy) onClose(); }}
    onClose={() => { if (dialogRef.current && !dialogRef.current.open) onClose(); }}>
    <header className="map-marketplace-header">
      <span className="map-marketplace-mark"><Globe size={20} aria-hidden="true" /></span>
      <div><h2 id={headingId}>{t('mktModalTitle')}</h2><p>{t('mktModalSubtitle')}</p></div>
      {screen !== 'share' && shareButton}
      <button type="button" className="map-marketplace-close" aria-label={t('mktClose')} disabled={busy !== null} onClick={onClose}><X size={18} aria-hidden="true" /></button>
    </header>
    {content}</dialog>;
}
