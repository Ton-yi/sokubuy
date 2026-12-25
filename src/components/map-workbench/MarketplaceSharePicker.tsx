import { useId, useMemo, useState, type ReactNode } from 'react';
import { ArrowLeft, Building2, Inbox } from 'lucide-react';
import { useMapsMessages } from '../../i18n/maps.ts';
import { draftBoothCount, type CloudMapDraft } from '../../lib/cloud-map-drafts.ts';
import type { MarketplaceListingSummary } from '../../lib/map-marketplace.ts';
import { SHARE_PICKER_UNASSIGNED_ID, buildShareableCatalogTree } from '../../lib/map-share-picker.ts';
import { formatListingDate } from './MarketplaceCardThumb.tsx';

export type MarketplaceSharePickerProps = {
  drafts: readonly CloudMapDraft[];
  venues: readonly { id: string; name: string }[];
  halls: readonly { id: string; name: string; venue_id: string }[];
  /** Hall the user came from; it is selected first when it has something to share. */
  preferredLocation?: { venueId: string; hallId: string } | null;
  publishedByDraftId: ReadonlyMap<string, MarketplaceListingSummary>;
  onPick: (draft: CloudMapDraft) => void;
  onBack: () => void;
};

function Column({ kind, heading, children }: { kind: 'venues' | 'halls' | 'templates'; heading: string; children: ReactNode }) {
  const headingId = useId();
  return <section className={`mkt-share-column is-${kind}`} aria-labelledby={headingId}>
    <h4 id={headingId}>{heading}</h4>
    {children}
  </section>;
}

function PickerRow({ icon, name, count, selected, onSelect }: {
  icon?: ReactNode; name: string; count: number; selected: boolean; onSelect: () => void;
}) {
  return <li>
    <button type="button" className="mkt-share-row" aria-pressed={selected} onClick={onSelect}>
      {icon}<span className="mkt-share-row-name">{name}</span><span className="map-marketplace-pill">{count}</span>
    </button>
  </li>;
}

function TemplateOption({ draft, listing, onPick }: {
  draft: CloudMapDraft; listing?: MarketplaceListingSummary; onPick: (draft: CloudMapDraft) => void;
}) {
  const { t } = useMapsMessages();
  const date = draft.savedAt ? formatListingDate(draft.savedAt) : '';
  const changed = Boolean(listing && draft.savedAt && Date.parse(draft.savedAt) > Date.parse(listing.updatedAt));
  const action = t(listing ? 'mktShareUpdateAction' : 'mktShareAction');
  return <li className="mkt-share-card">
    <strong>{draft.file.name}</strong>
    <p className="map-marketplace-meta">
      <span>{t('mktBoothsCount', { count: draftBoothCount(draft) })}</span>
      {date && <span>{t('mktUpdatedDateLabel', { date })}</span>}
    </p>
    {listing && <div className="mkt-share-card-tags">
      <span className="map-marketplace-pill is-accent">{t('mktSharePickerPublishedTag', { version: listing.version })}</span>
      {changed && <span className="mkt-v081-update-badge">{t('mktMineHasUpdatesBadge')}</span>}
    </div>}
    <button type="button" className={listing && !changed ? 'map-marketplace-quiet' : 'map-marketplace-primary'}
      aria-label={`${action} · ${draft.file.name}`} onClick={() => onPick(draft)}>{action}</button>
  </li>;
}

/** Venue -> hall -> template, in the same order as the map workspace columns. */
export default function MarketplaceSharePicker({ drafts, venues, halls, preferredLocation, publishedByDraftId, onPick, onBack }: MarketplaceSharePickerProps) {
  const { t } = useMapsMessages();
  const tree = useMemo(() => buildShareableCatalogTree(drafts, venues, halls, preferredLocation), [drafts, venues, halls, preferredLocation]);
  // Until the user picks something the tree's own suggestion applies, also when the catalogue arrives after this view.
  const [picked, setPicked] = useState<{ venueId: string; hallId: string | null } | null>(null);
  const venueId = picked ? picked.venueId : tree.initialVenueId;
  const hallId = picked ? picked.hallId : tree.initialHallId;
  const showUnassigned = tree.unassigned.length > 0 && (venueId === SHARE_PICKER_UNASSIGNED_ID || tree.venues.length === 0);
  const venue = showUnassigned ? undefined : tree.venues.find(item => item.id === venueId) ?? tree.venues[0];
  const hall = venue?.halls.find(item => item.id === hallId) ?? venue?.halls[0];
  const templates = showUnassigned ? tree.unassigned : hall?.drafts ?? [];

  return <>
    <div className="map-marketplace-subhead">
      <button type="button" className="map-marketplace-quiet" autoFocus onClick={onBack}><ArrowLeft size={16} aria-hidden="true" />{t('mktBackToList')}</button>
      <div className="map-marketplace-subhead-text"><h3>{t('mktSharePickerTitle')}</h3><p className="map-marketplace-hint">{t('mktSharePickerSubtitle')}</p></div>
    </div>
    {tree.totalEligible === 0 ? <p className="map-marketplace-state">{t('mktSharePickerEmpty')}</p> : <div className="mkt-share-columns">
      <Column kind="venues" heading={t('mktSharePickVenueHeading')}>
        <ul className="mkt-share-rows">
          {tree.venues.map(item => <PickerRow key={item.id} icon={<Building2 size={16} aria-hidden="true" />} name={item.name} count={item.totalCount}
            selected={venue?.id === item.id} onSelect={() => setPicked({ venueId: item.id, hallId: null })} />)}
          {tree.unassigned.length > 0 && <PickerRow icon={<Inbox size={16} aria-hidden="true" />} name={t('mktSharePickUnassigned')} count={tree.unassigned.length}
            selected={showUnassigned} onSelect={() => setPicked({ venueId: SHARE_PICKER_UNASSIGNED_ID, hallId: null })} />}
        </ul>
      </Column>
      <Column kind="halls" heading={t('mktSharePickHallHeading')}>
        {showUnassigned ? <p className="mkt-share-note">{t('mktSharePickUnassigned')}</p>
          : venue?.halls.length ? <ul className="mkt-share-rows">
            {venue.halls.map(item => <PickerRow key={item.id} name={item.name} count={item.drafts.length}
              selected={hall?.id === item.id} onSelect={() => setPicked({ venueId: venue.id, hallId: item.id })} />)}
          </ul> : <p className="mkt-share-note">{t('mktSharePickNoHalls')}</p>}
      </Column>
      <Column kind="templates" heading={t('mktSharePickTemplateHeading')}>
        {templates.length ? <ul className="mkt-share-cards">
          {templates.map(draft => <TemplateOption key={draft.id} draft={draft} listing={publishedByDraftId.get(draft.id)} onPick={onPick} />)}
        </ul> : <p className="mkt-share-note">{t('mktSharePickNoTemplates')}</p>}
      </Column>
    </div>}
  </>;
}
