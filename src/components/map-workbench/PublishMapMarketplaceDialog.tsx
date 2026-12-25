import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { Globe, X } from 'lucide-react';
import { useMapsMessages } from '../../i18n/maps.ts';
import { draftCellCount, type CloudMapDraft } from '../../lib/cloud-map-drafts.ts';
import {
  publishTeamMapToMarketplace, unpublishMarketplaceMap,
  type MarketplaceListingSummary, type MarketplaceSeriesTag,
} from '../../lib/map-marketplace.ts';
import './map-marketplace.css';

export type PublishMapMarketplaceDialogProps = {
  client: SupabaseClient;
  userId: string;
  teamId: string;
  template: CloudMapDraft;
  existingListing?: MarketplaceListingSummary | null;
  onChanged: (listing: MarketplaceListingSummary | null) => void;
  onClose: () => void;
};

const SERIES_OPTIONS = [
  { tag: 'comiket', label: 'mktSeriesComiket' },
  { tag: 'comitia', label: 'mktSeriesComitia' },
  { tag: 'other', label: 'mktSeriesOther' },
] as const satisfies readonly { tag: MarketplaceSeriesTag; label: string }[];

export default function PublishMapMarketplaceDialog({ client, userId, teamId, template, existingListing = null,
  onChanged, onClose }: PublishMapMarketplaceDialogProps) {
  const { t } = useMapsMessages();
  const headingId = useId();
  const seriesId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const actionRef = useRef<AbortController | null>(null);
  const dirtyRef = useRef(false);
  const [title, setTitle] = useState(existingListing?.title || template.file.name);
  const [description, setDescription] = useState(existingListing?.description ?? '');
  const [venueName, setVenueName] = useState(existingListing?.venueName || template.location?.venueName || '');
  const [hallName, setHallName] = useState(existingListing?.hallName || template.location?.hallName || '');
  const [seriesTag, setSeriesTag] = useState<MarketplaceSeriesTag>(existingListing?.seriesTag ?? 'comiket');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState<'publish' | 'unpublish' | null>(null);
  const [error, setError] = useState('');
  const hasCells = draftCellCount(template) > 0;
  const locked = busy !== null;

  useEffect(() => {
    if (!existingListing || dirtyRef.current) return;
    setTitle(existingListing.title || template.file.name);
    setDescription(existingListing.description ?? '');
    setVenueName(existingListing.venueName || template.location?.venueName || '');
    setHallName(existingListing.hallName || template.location?.hallName || '');
    setSeriesTag(existingListing.seriesTag);
  }, [existingListing?.id, existingListing?.version]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => { actionRef.current?.abort(); dialog?.close(); };
  }, []);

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

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!hasCells || !title.trim()) return;
    void run('publish', signal => publishTeamMapToMarketplace(client, userId, {
      teamId,
      draftId: template.id,
      title: title.trim(),
      description: description.trim(),
      venueName: venueName.trim(),
      hallName: hallName.trim(),
      seriesTag,
    }, signal));
  }

  function unpublish(listingId: string) {
    void run('unpublish', async signal => {
      await unpublishMarketplaceMap(client, userId, listingId, signal);
      return null;
    });
  }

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
      <div className="map-marketplace-field-row">
        <label className="map-marketplace-field"><span>{t('mktPublishVenueLabel')}</span>
          <input type="text" maxLength={80} value={venueName} disabled={locked} onChange={event => { dirtyRef.current = true; setVenueName(event.currentTarget.value); }} />
        </label>
        <label className="map-marketplace-field"><span>{t('mktPublishHallLabel')}</span>
          <input type="text" maxLength={80} value={hallName} disabled={locked} onChange={event => { dirtyRef.current = true; setHallName(event.currentTarget.value); }} />
        </label>
      </div>
      <div className="map-marketplace-field"><span id={seriesId}>{t('mktPublishSeriesLabel')}</span>
        <div className="map-marketplace-segments" role="group" aria-labelledby={seriesId}>
          {SERIES_OPTIONS.map(option => <button key={option.tag} type="button" aria-pressed={seriesTag === option.tag} disabled={locked}
            onClick={() => { dirtyRef.current = true; setSeriesTag(option.tag); }}>{t(option.label)}</button>)}
        </div>
      </div>
      <label className="map-marketplace-field"><span>{t('mktPublishDescLabel')}</span>
        <textarea rows={3} maxLength={500} value={description} placeholder={t('mktPublishDescPlaceholder')} disabled={locked}
          onChange={event => { dirtyRef.current = true; setDescription(event.currentTarget.value); }} />
      </label>
      {!hasCells && <p className="map-marketplace-error" role="alert">{t('mktPublishNoCellsError')}</p>}
      {error && <p className="map-marketplace-error" role="alert">{error}</p>}
      <footer className="map-marketplace-form-foot">
        <button type="button" className="map-marketplace-quiet" disabled={locked} onClick={onClose}>{t('bgLibCancel')}</button>
        <button type="submit" className="map-marketplace-primary" disabled={locked || !hasCells || !title.trim()}>
          {t(busy === 'publish' ? 'mktPublishing' : existingListing ? 'mktPublishUpdateSubmit' : 'mktPublishSubmit')}
        </button>
      </footer>
    </form>
  </dialog>;
}
