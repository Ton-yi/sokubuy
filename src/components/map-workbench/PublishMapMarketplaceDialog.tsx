import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { Globe, Plus, ShieldCheck, X } from 'lucide-react';
import type { MapTemplateFile } from '../../domain/map-template-file.ts';
import { useMapsMessages } from '../../i18n/maps.ts';
import { draftBoothCount, draftCellCount, loadCloudMapDraftFile, type CloudMapDraft } from '../../lib/cloud-map-drafts.ts';
import { fieldMapCanvasSize } from '../../lib/field-map-camera.ts';
import {
  MARKETPLACE_SERIES_TAG_MAX_LEN, mergeMarketplaceSeriesTags, normalizeMarketplaceSeriesTag, publishTeamMapToMarketplace, unpublishMarketplaceMap,
  type MarketplaceListingSummary, type MarketplaceSeriesTag,
} from '../../lib/map-marketplace.ts';
import { buildTemplateBoothSamples, inferMarketplaceSeriesTag } from '../../lib/map-template-series.ts';
import { MapGeometryPreview } from '../MapGeometryPreview.tsx';
import { fetchMarketplaceBgUrl, formatMarketplaceSeriesLabel, setCachedMarketplaceBgUrl } from './MarketplaceCardThumb.tsx';
import './map-marketplace.css';
import './map-marketplace-v081.css';

export type PublishMapMarketplaceDialogProps = {
  client: SupabaseClient;
  userId: string;
  teamId: string;
  template: CloudMapDraft;
  existingListing?: MarketplaceListingSummary | null;
  /** Series already in use on the marketplace, offered next to the built-in ones. */
  availableSeriesTags?: readonly string[];
  onChanged: (listing: MarketplaceListingSummary | null) => void;
  onClose: () => void;
};

export default function PublishMapMarketplaceDialog({ client, userId, teamId, template, existingListing = null,
  availableSeriesTags, onChanged, onClose }: PublishMapMarketplaceDialogProps) {
  const { t, locale } = useMapsMessages();
  const headingId = useId();
  const seriesId = useId();
  const customErrorId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const seriesListRef = useRef<HTMLDivElement>(null);
  const customInputRef = useRef<HTMLInputElement>(null);
  const actionRef = useRef<AbortController | null>(null);
  const dirtyRef = useRef(false);
  const knownVenue = existingListing?.venueName || template.location?.venueName || '';
  const knownHall = existingListing?.hallName || template.location?.hallName || '';
  const [title, setTitle] = useState(existingListing?.title || template.file.name);
  const [description, setDescription] = useState(existingListing?.description ?? '');
  const [venueName, setVenueName] = useState(knownVenue);
  const [hallName, setHallName] = useState(knownHall);
  const [locationOpen, setLocationOpen] = useState(!knownVenue && !knownHall);
  const [seriesTag, setSeriesTag] = useState<MarketplaceSeriesTag>(
    () => existingListing?.seriesTag ?? inferMarketplaceSeriesTag(template.file.name, knownVenue, knownHall));
  const [customTags, setCustomTags] = useState<string[]>([]);
  const [addingCustom, setAddingCustom] = useState(false);
  const [customInput, setCustomInput] = useState('');
  const [customError, setCustomError] = useState('');
  const [includeBackground, setIncludeBackground] = useState(() => (existingListing ? Boolean(existingListing.backgroundPath) : true));
  const [loadedFile, setLoadedFile] = useState<MapTemplateFile | null>(null);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState<'publish' | 'unpublish' | null>(null);
  const [error, setError] = useState('');
  const hasCells = draftCellCount(template) > 0;
  const locked = busy !== null;
  const boothCount = draftBoothCount(template);
  const boothDelta = existingListing ? boothCount - existingListing.boothCount : 0;
  const hasBackground = Boolean(template.imageHash || template.imagePath || template.file.background);
  const sharesBackground = hasBackground && includeBackground;
  const sharedImagePath = sharesBackground ? template.imagePath : undefined;
  const location = [venueName.trim(), hallName.trim()].filter(Boolean).join(' · ');
  const seriesOptions = mergeMarketplaceSeriesTags(availableSeriesTags, existingListing ? [existingListing.seriesTag] : [], customTags, [seriesTag]);

  // Library lists carry templates without their cells, so the geometry is read once the dialog opens.
  const needsFile = Boolean(template.fileSummaryOnly && hasCells && template.file.cells.length === 0);
  const file = loadedFile ?? template.file;
  const samples = useMemo(() => file.cells.length > 0 ? buildTemplateBoothSamples(file) : [], [file]);
  // Sharing without the background also drops its proportions; the preview shows the same result.
  const previewFile = useMemo<MapTemplateFile>(() => sharesBackground ? file : { ...file, background: undefined }, [file, sharesBackground]);
  const canvas = fieldMapCanvasSize(previewFile.background);

  useEffect(() => {
    if (!existingListing || dirtyRef.current) return;
    setTitle(existingListing.title || template.file.name);
    setDescription(existingListing.description ?? '');
    setVenueName(knownVenue);
    setHallName(knownHall);
    setIncludeBackground(Boolean(existingListing.backgroundPath));
    setLocationOpen(!knownVenue && !knownHall);
    setSeriesTag(existingListing.seriesTag);
  }, [existingListing?.id, existingListing?.version]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => { actionRef.current?.abort(); dialog?.close(); };
  }, []);

  useEffect(() => {
    setLoadedFile(null);
    setPreviewFailed(false);
    if (!needsFile) return;
    const controller = new AbortController();
    const { signal } = controller;
    void loadCloudMapDraftFile(client, { userId, teamId, eventId: null, localScope: template.scope }, template.id, template.revision, signal)
      .then(full => { if (!signal.aborted) setLoadedFile(full.file); })
      .catch(() => { if (!signal.aborted) setPreviewFailed(true); });
    return () => controller.abort();
  }, [client, userId, teamId, template.scope, template.id, template.revision, needsFile]);

  useEffect(() => {
    setImageUrl(null);
    if (!sharedImagePath) return;
    const controller = new AbortController();
    const { signal } = controller;
    void fetchMarketplaceBgUrl(client, userId, sharedImagePath, signal)
      .then(url => { if (!signal.aborted) setImageUrl(url); })
      .catch(() => { /* The booths alone still make a usable preview. */ });
    return () => controller.abort();
  }, [client, userId, sharedImagePath]);

  async function run(kind: 'publish' | 'unpublish', action: (signal: AbortSignal) => Promise<MarketplaceListingSummary | null>) {
    if (busy || actionRef.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    actionRef.current = controller;
    setBusy(kind);
    setError('');
    try {
      const listing = await action(signal);
      if (signal.aborted) return;
      onChanged(listing);
      onClose();
    } catch (failure) {
      if (signal.aborted) return;
      const denied = failure instanceof Error && failure.message === 'PERMISSION_DENIED';
      setError(t(denied ? 'mktPublishPermissionError' : 'mktActionError'));
      setBusy(null);
    } finally {
      if (actionRef.current === controller) actionRef.current = null;
    }
  }

  function selectSeries(tag: MarketplaceSeriesTag) {
    dirtyRef.current = true;
    setSeriesTag(tag);
    setCustomError('');
  }

  function closeCustomSeries() {
    setAddingCustom(false);
    setCustomInput('');
    setCustomError('');
    // The field is about to unmount; without this, keyboard focus would fall back to the top of the dialog.
    seriesListRef.current?.focus({ preventScroll: true });
  }

  /** Answers the tag now selected, or null when the entry is not usable and stays open. */
  function confirmCustomSeries(): MarketplaceSeriesTag | null {
    const entered = normalizeMarketplaceSeriesTag(customInput);
    if (!entered) {
      setCustomError(t('mktSeriesCustomInvalid'));
      customInputRef.current?.focus();
      return null;
    }
    const known = seriesOptions.find(tag => tag.toLowerCase() === entered.toLowerCase());
    if (!known) setCustomTags(current => [...current, entered]);
    selectSeries(known ?? entered);
    closeCustomSeries();
    return known ?? entered;
  }

  function customSeriesKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    const composing = event.nativeEvent.isComposing || event.keyCode === 229;
    if (event.key === 'Enter') {
      event.preventDefault();
      if (!composing) confirmCustomSeries();
    } else if (event.key === 'Escape' && !composing) {
      // Cancelling the key keeps the surrounding dialog open.
      event.preventDefault();
      event.stopPropagation();
      closeCustomSeries();
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!hasCells || !title.trim()) return;
    // A series name that was typed but not added yet still counts; otherwise the map would go out under the old one.
    const chosenSeries = addingCustom && customInput.trim() ? confirmCustomSeries() : seriesTag;
    if (!chosenSeries) return;
    void run('publish', signal => publishTeamMapToMarketplace(client, userId, {
      teamId,
      draftId: template.id,
      title: title.trim(),
      description: description.trim(),
      venueName: venueName.trim(),
      hallName: hallName.trim(),
      seriesTag: normalizeMarketplaceSeriesTag(chosenSeries) ?? 'other',
      includeBackground,
    }, signal));
  }

  function unpublish(listingId: string) {
    void run('unpublish', async signal => {
      await unpublishMarketplaceMap(client, userId, listingId, signal);
      return null;
    });
  }

  // The English sentence carries the minus sign itself; Chinese and Japanese say "fewer" in words.
  const diffLabel = boothDelta > 0 ? t('mktPubDiffAdded', { delta: boothDelta })
    : boothDelta < 0 ? t('mktPubDiffRemoved', { delta: locale === 'en' ? boothDelta : -boothDelta })
      : t('mktPubDiffSame', { count: boothCount });
  const stageStyle = { aspectRatio: `${canvas.width} / ${canvas.height}`, '--mkt-stage-ratio': canvas.width / canvas.height } as CSSProperties;

  return <dialog ref={dialogRef} className="map-marketplace-publish" aria-labelledby={headingId}
    onCancel={event => { if (event.target !== event.currentTarget) return; event.preventDefault(); if (!locked) onClose(); }}
    onClose={() => { if (dialogRef.current && !dialogRef.current.open) onClose(); }}>
    <header className="map-marketplace-header">
      <span className="map-marketplace-mark"><Globe size={20} aria-hidden="true" /></span>
      <div>
        <h2 id={headingId}>{t(existingListing ? 'mktPublishDialogUpdateTitle' : 'mktPublishDialogTitle')}</h2>
        <p>{t('mktPublishDialogSubtitle')}</p>
      </div>
      <button type="button" className="map-marketplace-close" aria-label={t('mktClose')} disabled={locked} onClick={onClose}>
        <X size={18} aria-hidden="true" />
      </button>
    </header>
    <form className="map-marketplace-form" onSubmit={submit}>
      <div className="mkt-pub-scroll">
      <div className="mkt-pub-layout">
        <section className="mkt-pub-preview-col">
          <h3>{t('mktPubPreviewHeading')}</h3>
          <div className="mkt-pub-preview" aria-busy={needsFile && !loadedFile && !previewFailed}>
            {needsFile && !loadedFile
              ? <span className="mkt-v081-thumb-state">{previewFailed ? t('geoPreviewUnavailable', { booths: boothCount }) : t('mktThumbLoading')}</span>
              : <div className={`mkt-v081-stage${imageUrl ? ' has-bg' : ''}`} style={stageStyle}>
                {imageUrl && <img src={imageUrl} alt="" draggable={false} decoding="async"
                  style={{ opacity: file.background?.opacity ?? 0.85 }}
                  onError={() => { if (sharedImagePath) setCachedMarketplaceBgUrl(userId, sharedImagePath, null); setImageUrl(null); }} />}
                <MapGeometryPreview file={previewFile} />
              </div>}
          </div>
          <div className="mkt-pub-facts">
            <span className="map-marketplace-pill">{t('mktBoothsCount', { count: boothCount })}</span>
            <span className={`map-marketplace-pill${sharesBackground ? ' is-accent' : ''}`}>
              {t(!hasBackground ? 'mktPubBgNoneStatus' : includeBackground ? 'mktPubBgIncludedStatus' : 'mktPubBgExcludedStatus')}
            </span>
            {existingListing && <span className="map-marketplace-pill mkt-pub-diff" data-changed={boothDelta !== 0}>{diffLabel}</span>}
          </div>
          {samples.length > 0 && <p className="mkt-pub-samples">
            <span>{t('mktPubBoothSampleLabel')}</span>
            {samples.map(code => <code key={code}>{code}</code>)}
          </p>}
        </section>

        <div className="mkt-pub-form-col">
          {existingListing && <div className="map-marketplace-status">
            <span className="map-marketplace-pill is-accent">{t('mktPublishedBadge')}</span>
            <span className="map-marketplace-pill">{t('mktVersionBadge', { version: existingListing.version })}</span>
            <span className="map-marketplace-meta">{t('mktImportsCount', { count: existingListing.importsCount })}</span>
            {!confirming && <button type="button" className="map-marketplace-quiet is-danger" disabled={locked}
              onClick={() => setConfirming(true)}>{t('mktUnpublishButton')}</button>}
          </div>}
          {existingListing && confirming && <div className="map-marketplace-confirm" role="group" aria-label={t('mktUnpublishButton')}>
            <p>{t('mktUnpublishConfirm', { title: existingListing.title })}</p>
            <button type="button" className="map-marketplace-quiet" disabled={locked} onClick={() => setConfirming(false)}>{t('bgLibCancel')}</button>
            <button type="button" className="map-marketplace-quiet is-danger" disabled={locked} onClick={() => unpublish(existingListing.id)}>
              {t(busy === 'unpublish' ? 'mktUnpublishing' : 'mktUnpublishButton')}
            </button>
          </div>}

          <label className="map-marketplace-field"><span>{t('mktPublishTitleLabel')}</span>
            <input type="text" required maxLength={80} value={title} placeholder={t('mktPublishTitlePlaceholder')} disabled={locked}
              onChange={event => { dirtyRef.current = true; setTitle(event.currentTarget.value); }} />
          </label>

          {locationOpen ? <div className="map-marketplace-field-row">
            <label className="map-marketplace-field"><span>{t('mktPublishVenueLabel')}</span>
              <input type="text" maxLength={80} value={venueName} disabled={locked} autoFocus={Boolean(knownVenue || knownHall)}
                onChange={event => { dirtyRef.current = true; setVenueName(event.currentTarget.value); }} />
            </label>
            <label className="map-marketplace-field"><span>{t('mktPublishHallLabel')}</span>
              <input type="text" maxLength={80} value={hallName} disabled={locked}
                onChange={event => { dirtyRef.current = true; setHallName(event.currentTarget.value); }} />
            </label>
          </div> : <div className="mkt-pub-location">
            <span>{t('mktPubLocationSummaryLabel')}</span>
            <strong>{location || t('mktPubLocationEmpty')}</strong>
            <button type="button" className="map-marketplace-quiet" disabled={locked} onClick={() => setLocationOpen(true)}>{t('mktPubLocationEditBtn')}</button>
          </div>}

          <div className="map-marketplace-field"><span id={seriesId}>{t('mktPublishSeriesLabel')}</span>
            <div ref={seriesListRef} className="mkt-pub-series-list" role="group" aria-labelledby={seriesId} tabIndex={-1}>
              {seriesOptions.map(tag => <button key={tag.toLowerCase()} type="button" className="mkt-pub-series-chip" disabled={locked}
                aria-pressed={seriesTag.toLowerCase() === tag.toLowerCase()} onClick={() => selectSeries(tag)}>{formatMarketplaceSeriesLabel(tag, t)}</button>)}
              {!addingCustom && <button type="button" className="mkt-pub-series-add" disabled={locked} onClick={() => setAddingCustom(true)}>
                <Plus size={14} aria-hidden="true" />{t('mktSeriesCustomAddBtn')}
              </button>}
            </div>
            {addingCustom && <div className="mkt-pub-custom-series">
              <input ref={customInputRef} type="text" maxLength={MARKETPLACE_SERIES_TAG_MAX_LEN} value={customInput} autoFocus autoComplete="off"
                placeholder={t('mktSeriesCustomPlaceholder')} aria-label={t('mktSeriesCustomAddBtn')} disabled={locked}
                aria-invalid={customError ? true : undefined} aria-describedby={customError ? customErrorId : undefined}
                onKeyDown={customSeriesKeyDown} onChange={event => { setCustomInput(event.currentTarget.value); setCustomError(''); }} />
              <button type="button" className="map-marketplace-quiet" disabled={locked} onClick={confirmCustomSeries}>{t('mktSeriesCustomConfirm')}</button>
              <button type="button" className="map-marketplace-close" aria-label={t('bgLibCancel')} title={t('bgLibCancel')} disabled={locked}
                onClick={closeCustomSeries}><X size={15} aria-hidden="true" /></button>
              {customError && <p id={customErrorId} className="mkt-pub-custom-error" role="alert">{customError}</p>}
            </div>}
          </div>

          <label className="map-marketplace-field"><span>{t('mktPublishDescLabel')}</span>
            <textarea rows={3} maxLength={500} value={description} placeholder={t('mktPublishDescPlaceholder')} disabled={locked}
              onChange={event => { dirtyRef.current = true; setDescription(event.currentTarget.value); }} />
          </label>

          {hasBackground && <label className="mkt-pub-toggle">
            <input type="checkbox" checked={includeBackground} disabled={locked}
              onChange={event => { dirtyRef.current = true; setIncludeBackground(event.currentTarget.checked); }} />
            <span><strong>{t('mktPubIncludeBgLabel')}</strong><small>{t('mktPubIncludeBgHint')}</small></span>
          </label>}

          <section className="mkt-pub-privacy">
            <h3><ShieldCheck size={16} aria-hidden="true" />{t('mktPubPrivacyTitle')}</h3>
            <p>{t('mktPubPrivacyPublic')}</p>
            <p>{t('mktPubPrivacyPrivate')}</p>
          </section>

          {!hasCells && <p className="map-marketplace-error" role="alert">{t('mktPublishNoCellsError')}</p>}
          {error && <p className="map-marketplace-error" role="alert">{error}</p>}
        </div>
      </div>
      </div>
      <footer className="map-marketplace-form-foot">
        <button type="button" className="map-marketplace-quiet" disabled={locked} onClick={onClose}>{t('bgLibCancel')}</button>
        <button type="submit" className="map-marketplace-primary" disabled={locked || !hasCells || !title.trim()}>
          {t(busy === 'publish' ? 'mktPublishing' : existingListing ? 'mktPublishUpdateSubmit' : 'mktPublishSubmit')}
        </button>
      </footer>
    </form>
  </dialog>;
}
