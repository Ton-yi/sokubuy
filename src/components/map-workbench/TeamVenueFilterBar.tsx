import { useEffect, useRef, type ReactNode } from 'react';
import { Building2, ChevronDown, Map as MapIcon, MapPin, Search, Star, X } from 'lucide-react';
import { useMapsMessages } from '../../i18n/maps.ts';
import type { FilterableHall } from '../../lib/team-venue-pins.ts';
import type { Venue } from '../../lib/venues.ts';
import './map-template-org.css';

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

/** A template whose name matches the venue search, with the place it is filed under (if any). */
export type TeamVenueTemplateMatch = {
  template: { id: string; file: { name: string } };
  venueId?: string;
  venueName?: string;
  hallId?: string;
  hallName?: string;
};

function TemplateMatchList({ matches, disabled, onSelect }: {
  matches: readonly TeamVenueTemplateMatch[]; disabled: boolean; onSelect: (match: TeamVenueTemplateMatch) => void;
}) {
  const { t } = useMapsMessages();
  const heading = t('orgCrossSearchHeading', { count: matches.length });
  const unassigned = t('orgCrossSearchUnassigned');
  const groups = new Map<string, TeamVenueTemplateMatch[]>();
  for (const match of matches) {
    const place = [match.venueName, match.hallName].filter(Boolean).join(' · ') || unassigned;
    const rows = groups.get(place);
    if (rows) rows.push(match);
    else groups.set(place, [match]);
  }
  const jumpLabel = ({ template, venueName, hallName }: TeamVenueTemplateMatch) => venueName || hallName
    ? t('orgCrossSearchJumpAria', { venue: venueName || unassigned, hall: hallName || unassigned, name: template.file.name })
    : `${unassigned} · ${template.file.name}`;
  return (
    <div className="map-org-cross-search" role="group" aria-label={heading}>
      <p>{heading}</p>
      <div className="map-org-match-groups">
        {[...groups].map(([place, rows]) => (
          <div className="map-org-match-group" key={place}>
            <small>{place}</small>
            {rows.map(match => (
              <button type="button" className="map-org-match" key={match.template.id} aria-label={jumpLabel(match)} disabled={disabled}
                onClick={() => onSelect(match)}>
                <MapIcon size={13} aria-hidden="true" /><span>{match.template.file.name}</span>
              </button>
            ))}
          </div>
        ))}
      </div>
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
  /** Templates matching `query` in any venue; listed above the venues only together with `onSelectMatchedTemplate`. */
  matchedTemplates?: readonly TeamVenueTemplateMatch[];
  onSelectMatchedTemplate?: (match: TeamVenueTemplateMatch) => void;
};

/** Team venue rows with a sibling pin or overflow menu; group headings appear only once something is pinned. */
export function TeamVenueList({ groups, halls, query, selectedId, disabled, pinnedOpen, othersOpen,
  onPinnedOpenChange, onOthersOpenChange, onSelect, onTogglePin, renderRowActions, matchedTemplates, onSelectMatchedTemplate }: TeamVenueListProps) {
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
  const templateMatches = query.trim() && matchedTemplates && matchedTemplates.length > 0 && onSelectMatchedTemplate
    ? <TemplateMatchList matches={matchedTemplates} disabled={disabled} onSelect={onSelectMatchedTemplate} /> : null;
  if (!pinned.length && !others.length) {
    if (templateMatches) return templateMatches;
    return query.trim() ? <p className="map-management-empty-copy">{t('mgmtVenueSearchEmpty', { query: query.trim() })}</p> : null;
  }
  if (!pinned.length) return <>
    {templateMatches}
    <div className="map-management-navigation-list">{others.map(venue => renderRow(venue, false))}</div>
  </>;
  return <>
    {templateMatches}
    {renderGroup(t('mgmtVenueGroupPinned'), pinned, true, pinnedOpen, onPinnedOpenChange)}
    {others.length > 0 && renderGroup(t('mgmtVenueGroupOther'), others, false, othersOpen, onOthersOpenChange)}
  </>;
}
