import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ArrowLeft } from 'lucide-react';
import { useMapsMessages } from '../../i18n/maps.ts';
import { draftBoothCount, type CloudMapDraft } from '../../lib/cloud-map-drafts.ts';
import { fieldMapCanvasSize } from '../../lib/field-map-camera.ts';
import { getMapMarketplaceDetail, type MarketplaceListingDetail, type MarketplaceListingSummary } from '../../lib/map-marketplace.ts';
import { mapRequestBearer } from '../../lib/map-request-auth.ts';
import { signManagedMediaPaths } from '../../lib/media-storage.ts';
import { MapGeometryPreview } from '../MapGeometryPreview.tsx';

const MAX_ACTIVE_LOADS = 3;
const MAX_CACHED_DETAILS = 48;
const SIGNED_URL_SECONDS = 300;
const tokyoDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' });
export const MARKETPLACE_SERIES_LABEL = { all: 'mktSeriesAll', comiket: 'mktSeriesComiket', comitia: 'mktSeriesComitia', other: 'mktSeriesOther' } as const;

const details = new Map<string, MarketplaceListingDetail>();
const pendingDetails = new Map<string, Promise<MarketplaceListingDetail>>();
const backgroundUrls = new Map<string, { url: string | null; expiresAt: number }>();
const detailKey = (userId: string, id: string, version: number) => `${userId}:${id}:${version}`;
const bgKey = (userId: string, path: string) => `${userId}:${path}`;

function storeDetail(key: string, detail: MarketplaceListingDetail) {
  details.delete(key);
  details.set(key, detail);
  const oldest = details.size > MAX_CACHED_DETAILS ? details.keys().next().value : undefined;
  if (oldest !== undefined) details.delete(oldest);
}

export function getCachedMarketplaceDetail(userId: string, id: string, version: number): MarketplaceListingDetail | undefined {
  return details.get(detailKey(userId, id, version));
}
export function setCachedMarketplaceDetail(userId: string, detail: MarketplaceListingDetail): void {
  storeDetail(detailKey(userId, detail.id, detail.version), detail);
}

/** `undefined`: not signed yet, or about to lapse. `null`: the last attempt gave no usable image. */
export function getCachedMarketplaceBgUrl(userId: string, path: string): string | null | undefined {
  const entry = backgroundUrls.get(bgKey(userId, path));
  return entry && entry.expiresAt > Date.now() ? entry.url : undefined;
}
/** Reuse stops a minute before the signature itself lapses. */
export function setCachedMarketplaceBgUrl(userId: string, path: string, url: string | null): void {
  backgroundUrls.set(bgKey(userId, path), { url, expiresAt: Date.now() + (SIGNED_URL_SECONDS - 60) * 1000 });
}

/** Reads one path's URL whether the signer answers with a Map, a keyed record or a list. */
export function signedUrlFor(signed: unknown, path: string): string | null {
  const entry: unknown = signed instanceof Map ? signed.get(path)
    : Array.isArray(signed) ? signed[0]
      : signed && typeof signed === 'object' ? (signed as Record<string, unknown>)[path] : null;
  const url = entry && typeof entry === 'object' ? (entry as { signedUrl?: unknown }).signedUrl : entry;
  return typeof url === 'string' && url ? url : null;
}

export function formatListingDate(value: string): string {
  const time = Date.parse(value);
  return Number.isFinite(time) ? tokyoDate.format(time) : '';
}

/** One request per listing version, shared by the card thumbnail and the detail view. */
export function fetchMarketplaceDetail(client: SupabaseClient, userId: string, id: string, version: number): Promise<MarketplaceListingDetail> {
  const key = detailKey(userId, id, version);
  const cached = details.get(key);
  if (cached) return Promise.resolve(cached);
  const running = pendingDetails.get(key);
  if (running) return running;
  const task = getMapMarketplaceDetail(client, userId, id).then(detail => {
    setCachedMarketplaceDetail(userId, detail);
    // Republished since the list was read: keep it under the version that was asked for as well.
    if (detail.version !== version) storeDetail(key, detail);
    return detail;
  }).finally(() => { pendingDetails.delete(key); });
  pendingDetails.set(key, task);
  return task;
}

export async function fetchMarketplaceBgUrl(client: SupabaseClient, userId: string, path: string, signal: AbortSignal): Promise<string | null> {
  const cached = getCachedMarketplaceBgUrl(userId, path);
  if (cached) return cached;
  const bearer = await mapRequestBearer(client, userId, signal);
  const url = signedUrlFor(await signManagedMediaPaths(client, 'stallrun-map-drafts', [path], SIGNED_URL_SECONDS, signal, bearer), path);
  setCachedMarketplaceBgUrl(userId, path, url);
  return url;
}

let activeLoads = 0;
const waitingLoads: Array<() => void> = [];

/** Runs at most three loads at once; a card that leaves the grid gives up its place in the queue. */
export async function runThrottledThumbLoad(signal: AbortSignal, load: () => Promise<void>): Promise<void> {
  if (activeLoads < MAX_ACTIVE_LOADS) activeLoads += 1;
  else await new Promise<void>((resolve, reject) => {
    const start = () => { signal.removeEventListener('abort', leave); resolve(); };
    const leave = () => { waitingLoads.splice(waitingLoads.indexOf(start), 1); reject(signal.reason); };
    signal.addEventListener('abort', leave, { once: true });
    waitingLoads.push(start);
  });
  try {
    if (!signal.aborted) await load();
  } finally {
    // The slot is handed straight to the next card, so a newcomer cannot slip in between.
    const next = waitingLoads.shift();
    if (next) next(); else activeLoads -= 1;
  }
}

type ThumbProps = { client: SupabaseClient; userId: string; listing: MarketplaceListingSummary; scrollRoot?: RefObject<HTMLElement | null> };

export function MarketplaceCardThumb({ client, userId, listing, scrollRoot }: ThumbProps) {
  const { t } = useMapsMessages();
  const { id, version, backgroundPath } = listing;
  const hostRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [detail, setDetail] = useState(() => getCachedMarketplaceDetail(userId, id, version));
  const [imageUrl, setImageUrl] = useState<string | null>(() => (backgroundPath && getCachedMarketplaceBgUrl(userId, backgroundPath)) || null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || typeof IntersectionObserver !== 'function') { setVisible(true); return; }
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      setVisible(true);
    }, { root: scrollRoot?.current ?? null, rootMargin: '160px' });
    observer.observe(host);
    return () => observer.disconnect();
  }, [scrollRoot]);

  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    const { signal } = controller;
    void runThrottledThumbLoad(signal, async () => {
      const loaded = await fetchMarketplaceDetail(client, userId, id, version);
      if (signal.aborted) return;
      setDetail(loaded);
      // The booths are worth showing on their own when the background cannot be signed.
      const url = loaded.backgroundPath ? await fetchMarketplaceBgUrl(client, userId, loaded.backgroundPath, signal).catch(() => null) : null;
      if (!signal.aborted) setImageUrl(url);
    }).catch(() => { if (!signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [client, userId, id, version, visible]);

  const file = detail?.templatePayload;
  const canvas = fieldMapCanvasSize(file?.background);
  const stageStyle = { aspectRatio: `${canvas.width} / ${canvas.height}`, '--mkt-stage-ratio': canvas.width / canvas.height } as CSSProperties;
  return <div ref={hostRef} className="mkt-v081-thumb" aria-busy={!file && !failed}>
    {file ? <div className={`mkt-v081-stage${imageUrl ? ' has-bg' : ''}`} style={stageStyle}>
      {imageUrl && <img src={imageUrl} alt="" draggable={false} decoding="async" style={{ opacity: file.background?.opacity ?? 0.85 }}
        onError={() => { if (detail?.backgroundPath) setCachedMarketplaceBgUrl(userId, detail.backgroundPath, null); setImageUrl(null); }} />}
      <MapGeometryPreview file={file} />
    </div> : <span className="mkt-v081-thumb-state">{failed ? t('geoPreviewUnavailable', { booths: listing.boothCount }) : t('mktThumbLoading')}</span>}
    {!backgroundPath && <span className="map-marketplace-pill mkt-v081-thumb-pill">{t('mktThumbGridOnly')}</span>}
  </div>;
}

/** One grid card. `localDraft` is the team's own copy; it is only passed for listings the team shared. */
export function MarketplaceListingCard({ localDraft, onOpen, onUpdateShare, ...thumb }: ThumbProps & {
  localDraft?: CloudMapDraft; onOpen: () => void; onUpdateShare?: (draft: CloudMapDraft) => void;
}) {
  const { t } = useMapsMessages();
  const { listing } = thumb;
  const place = [listing.venueName, listing.hallName].filter(Boolean).join(' · ');
  const date = formatListingDate(listing.updatedAt);
  const behind = localDraft?.savedAt && listing.updatedAt && Date.parse(localDraft.savedAt) > Date.parse(listing.updatedAt) ? localDraft : null;
  return <li className="map-marketplace-card">
    <MarketplaceCardThumb key={detailKey(thumb.userId, listing.id, listing.version)} {...thumb} />
    <div className="map-marketplace-card-title"><h3>{listing.title}</h3><span className="map-marketplace-pill">{t('mktVersionBadge', { version: listing.version })}</span>
      <span className="map-marketplace-pill is-accent">{t(MARKETPLACE_SERIES_LABEL[listing.seriesTag])}</span></div>
    {behind && <span className="mkt-v081-update-badge">{t('mktMineHasUpdatesBadge')}</span>}
    {place && <p className="map-marketplace-place">{place}</p>}
    <p className="map-marketplace-team">{t('mktByTeam', { team: listing.publisherTeamName })}{date && ` · ${t('mktUpdatedDateLabel', { date })}`}</p>
    {listing.description && <p className="map-marketplace-desc">{listing.description}</p>}
    <div className="map-marketplace-card-foot">
      <div className="map-marketplace-meta"><span>{t('mktBoothsCount', { count: listing.boothCount })}</span><span>{t('mktImportsCount', { count: listing.importsCount })}</span>
        <span className="map-marketplace-pill">{t(listing.mapBoothHyphenated ? 'mktFormatHyphenated' : 'mktFormatCompact')}</span></div>
      {behind && onUpdateShare && <button type="button" className="map-marketplace-primary" onClick={() => onUpdateShare(behind)}>{t('mktMineUpdateShareBtn')}</button>}
      <button type="button" className={behind && onUpdateShare ? 'map-marketplace-quiet' : 'map-marketplace-primary'} onClick={onOpen}>{t('mktPreviewAction')}</button>
    </div>
  </li>;
}

export function MarketplaceSharePicker({ drafts, publishedByDraftId, onPick, onBack }: {
  drafts: readonly CloudMapDraft[]; publishedByDraftId: ReadonlyMap<string, MarketplaceListingSummary>;
  onPick: (draft: CloudMapDraft) => void; onBack: () => void;
}) {
  const { t } = useMapsMessages();
  return <>
    <div className="map-marketplace-subhead">
      <button type="button" className="map-marketplace-quiet" autoFocus onClick={onBack}><ArrowLeft size={16} aria-hidden="true" />{t('mktBackToList')}</button>
      <div className="map-marketplace-subhead-text"><h3>{t('mktSharePickerTitle')}</h3><p className="map-marketplace-hint">{t('mktSharePickerSubtitle')}</p></div>
    </div>
    <div className="map-marketplace-results">
      {drafts.length === 0 && <p className="map-marketplace-state">{t('mktSharePickerEmpty')}</p>}
      <ul className="mkt-v081-picker">{drafts.map(draft => {
        const listing = publishedByDraftId.get(draft.id);
        return <li key={draft.id}>
          <div><strong>{draft.file.name}</strong><p className="map-marketplace-meta">{draft.location && <span>{`${draft.location.venueName} · ${draft.location.hallName}`}</span>}
            <span>{t('mktBoothsCount', { count: draftBoothCount(draft) })}</span></p></div>
          {listing && <span className="map-marketplace-pill is-accent">{t('mktSharePickerPublishedTag', { version: listing.version })}</span>}
          <button type="button" className={listing ? 'map-marketplace-quiet' : 'map-marketplace-primary'} onClick={() => onPick(draft)}>{t(listing ? 'mktSharePickerUpdateBtn' : 'mktSharePickerSelectBtn')}</button>
        </li>;
      })}</ul>
    </div>
  </>;
}
