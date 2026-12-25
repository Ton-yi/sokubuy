import { draftCellCount, type CloudMapDraft } from './cloud-map-drafts.ts';

export const SHARE_PICKER_UNASSIGNED_ID = '__unassigned__';

export type SharePickerVenueInput = { id: string; name: string };
export type SharePickerHallInput = { id: string; name: string; venue_id: string };

export type SharePickerHallGroup = {
  id: string;
  name: string;
  venueId: string;
  drafts: CloudMapDraft[];
};

export type SharePickerVenueGroup = {
  id: string;
  name: string;
  halls: SharePickerHallGroup[];
  totalCount: number;
};

export type SharePickerTree = {
  venues: SharePickerVenueGroup[];
  unassigned: CloudMapDraft[];
  totalEligible: number;
  initialVenueId: string | null;
  initialHallId: string | null;
};

function savedAtMs(value?: string): number {
  const ms = Date.parse(value ?? '');
  return Number.isFinite(ms) ? ms : 0;
}

export function isDraftEligibleForMarketplaceShare(draft: CloudMapDraft): boolean {
  return (
    draftCellCount(draft) > 0
    && draft.revision > 0
    && !draft.eventId
    && !('localOnly' in draft && draft.localOnly)
  );
}

/**
 * Organizes shareable team map drafts into a clean 3-level Venue -> Hall -> Template tree,
 * resolving smart default selection from the user's current hall/venue when available.
 */
export function buildShareableCatalogTree(
  drafts: readonly CloudMapDraft[],
  venues: readonly SharePickerVenueInput[],
  halls: readonly SharePickerHallInput[],
  preferred?: { venueId?: string | null; hallId?: string | null } | null,
): SharePickerTree {
  const eligible = drafts.filter(isDraftEligibleForMarketplaceShare);
  const hallById = new Map(halls.map(hall => [hall.id, hall] as const));
  const venueById = new Map(venues.map(venue => [venue.id, venue] as const));

  const draftsByHallId = new Map<string, CloudMapDraft[]>();
  const unassigned: CloudMapDraft[] = [];

  for (const draft of eligible) {
    const hallId = draft.hallId ?? draft.location?.hallId ?? null;
    const hall = hallId ? hallById.get(hallId) : undefined;
    if (hall && venueById.has(hall.venue_id)) {
      const list = draftsByHallId.get(hall.id);
      if (list) list.push(draft);
      else draftsByHallId.set(hall.id, [draft]);
    } else {
      unassigned.push(draft);
    }
  }

  const venueGroups: SharePickerVenueGroup[] = [];
  for (const venue of venues) {
    const venueHalls: SharePickerHallGroup[] = [];
    for (const hall of halls) {
      if (hall.venue_id !== venue.id) continue;
      const hallDrafts = draftsByHallId.get(hall.id);
      if (!hallDrafts?.length) continue;
      venueHalls.push({
        id: hall.id,
        name: hall.name,
        venueId: venue.id,
        drafts: [...hallDrafts].sort((a, b) => savedAtMs(b.savedAt) - savedAtMs(a.savedAt) || a.id.localeCompare(b.id)),
      });
    }
    if (venueHalls.length > 0) {
      venueGroups.push({
        id: venue.id,
        name: venue.name,
        halls: venueHalls,
        totalCount: venueHalls.reduce((sum, item) => sum + item.drafts.length, 0),
      });
    }
  }

  unassigned.sort((a, b) => savedAtMs(b.savedAt) - savedAtMs(a.savedAt) || a.id.localeCompare(b.id));

  let initialVenueId: string | null = null;
  let initialHallId: string | null = null;

  if (preferred?.hallId) {
    for (const vg of venueGroups) {
      const foundHall = vg.halls.find(h => h.id === preferred.hallId);
      if (foundHall) {
        initialVenueId = vg.id;
        initialHallId = foundHall.id;
        break;
      }
    }
  }
  if (!initialVenueId && preferred?.venueId) {
    const foundVenue = venueGroups.find(vg => vg.id === preferred.venueId);
    if (foundVenue) {
      initialVenueId = foundVenue.id;
      initialHallId = foundVenue.halls[0]?.id ?? null;
    }
  }
  if (!initialVenueId && venueGroups.length > 0) {
    initialVenueId = venueGroups[0].id;
    initialHallId = venueGroups[0].halls[0]?.id ?? null;
  } else if (!initialVenueId && unassigned.length > 0) {
    initialVenueId = SHARE_PICKER_UNASSIGNED_ID;
    initialHallId = SHARE_PICKER_UNASSIGNED_ID;
  }

  return {
    venues: venueGroups,
    unassigned,
    totalEligible: eligible.length,
    initialVenueId,
    initialHallId,
  };
}
