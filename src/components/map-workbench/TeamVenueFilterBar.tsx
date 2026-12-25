import { useEffect, useRef, type ReactNode } from 'react';
import { Building2, ChevronDown, MapPin, Search, Star, X } from 'lucide-react';
import { useMapsMessages } from '../../i18n/maps.ts';
import type { FilterableHall } from '../../lib/team-venue-pins.ts';
import type { Venue } from '../../lib/venues.ts';

export type TeamVenueFilterBarProps = {
  query: string;
  onQueryChange: (next: string) => void;
  totalCount: number;
  matchedCount: number;
  pinnedCount: number;
  disabled?: boolean;
};

/** Compact search field above the team venue list. */
export default function TeamVenueFilterBar({ query, onQueryChange, totalCount, matchedCount, pinnedCount, disabled = false }: TeamVenueFilterBarProps) {
  const { t } = useMapsMessages();
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="team-venue-filter" role="search">
      <Search size={14} aria-hidden="true" />
      <input ref={input} type="search" value={query} placeholder={t('mgmtVenueSearchPlaceholder')} aria-label={t('mgmtVenueSearchAria')}
        autoComplete="off" disabled={disabled} onChange={event => onQueryChange(event.currentTarget.value)} />
      {query.trim() && (
        <span className="team-venue-filter-count" role="status"
          title={pinnedCount > 0 ? `${t('mgmtVenueGroupPinned')} ${pinnedCount}` : undefined}>{matchedCount} / {totalCount}</span>
      )}
      {query && (
        <button type="button" aria-label={t('mgmtVenueSearchClear')} disabled={disabled}
          onClick={() => { onQueryChange(''); input.current?.focus(); }}>
          <X size={13} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

export type TeamVenueListProps = {
  /** Already filtered and ordered by `partitionTeamVenues`. */
  groups: { pinned: readonly Venue[]; others: readonly Venue[] };
  halls: readonly FilterableHall[];
  query: string;
  selectedId?: string;
  disabled: boolean;
  pinnedOpen: boolean;
  othersOpen: boolean;
  onPinnedOpenChange: (open: boolean) => void;
  onOthersOpenChange: (open: boolean) => void;
  onSelect: (venueId: string) => void;
  onTogglePin: (venueId: string) => void;
  /** Optional row-right overflow menu; when provided, replaces the standalone pin button. */
  renderRowActions?: (venue: Venue, isPinned: boolean) => ReactNode;
};

/** Team venue rows with a sibling pin or overflow menu; group headings appear only once something is pinned. */
export function TeamVenueList({ groups, halls, query, selectedId, disabled, pinnedOpen, othersOpen,
  onPinnedOpenChange, onOthersOpenChange, onSelect, onTogglePin, renderRowActions }: TeamVenueListProps) {
  const { t } = useMapsMessages();
  // Pinning moves the row to the other group and remounts it, so hand focus back to the same star.
  const refocusId = useRef<string | undefined>(undefined);
  useEffect(() => { refocusId.current = undefined; });

  const renderRow = (venue: Venue, isPinned: boolean) => {
    const address = venue.address?.trim();
    const pinLabel = t(isPinned ? 'mgmtVenueUnpinAria' : 'mgmtVenuePinAria', { name: venue.name });
    return (
      <div className="map-management-venue-item" data-pinned={isPinned || undefined} key={venue.id}>
        <button type="button" className="map-management-row" aria-pressed={selectedId === venue.id} disabled={disabled} onClick={() => onSelect(venue.id)}>
          <Building2 size={17} />
          <span><strong>{venue.name}</strong>
            {address && <small className="map-management-row-address" title={address}><MapPin size={10} aria-hidden="true" /><span>{address}</span></small>}
            <small className="map-management-count">{t('mgmtHallCount', { count: halls.filter(hall => hall.venue_id === venue.id).length })}</small></span>
        </button>
        {renderRowActions ? renderRowActions(venue, isPinned) : (
          <button type="button" className="map-management-pin-btn" aria-pressed={isPinned} aria-label={pinLabel} title={pinLabel} disabled={disabled}
            ref={node => { if (node && refocusId.current === venue.id) node.focus({ preventScroll: true }); }}
            onClick={() => { refocusId.current = venue.id; onTogglePin(venue.id); }}>
            <Star size={13} aria-hidden="true" />
          </button>
        )}
      </div>
    );
  };

  const renderGroup = (label: string, rows: readonly Venue[], isPinned: boolean, open: boolean, onOpenChange: (open: boolean) => void) => (
    <div className="map-management-venue-group" role="group" aria-label={label}>
      <button type="button" className="map-management-venue-group-toggle" aria-expanded={open} onClick={() => onOpenChange(!open)}>
        <ChevronDown size={13} aria-hidden="true" /><span>{label}</span><small>{rows.length}</small>
      </button>
      {open && <div className="map-management-navigation-list">{rows.map(venue => renderRow(venue, isPinned))}</div>}
    </div>
  );

  const { pinned, others } = groups;
  if (!pinned.length && !others.length) {
    return query.trim() ? <p className="map-management-empty-copy">{t('mgmtVenueSearchEmpty', { query: query.trim() })}</p> : null;
  }
  if (!pinned.length) return <div className="map-management-navigation-list">{others.map(venue => renderRow(venue, false))}</div>;
  return <>
    {renderGroup(t('mgmtVenueGroupPinned'), pinned, true, pinnedOpen, onPinnedOpenChange)}
    {others.length > 0 && renderGroup(t('mgmtVenueGroupOther'), others, false, othersOpen, onOthersOpenChange)}
  </>;
}
