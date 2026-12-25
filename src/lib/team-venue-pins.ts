const PIN_STORAGE_PREFIX = 'sokubuy.team-venue-pins.v1:';

export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function getDefaultStorage(): StorageLike | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function readPinnedVenueIds(teamKey: string, storage: StorageLike | null = getDefaultStorage()): string[] {
  const normalizedKey = teamKey.trim();
  if (!normalizedKey || !storage) return [];
  try {
    const raw = storage.getItem(`${PIN_STORAGE_PREFIX}${normalizedKey}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0))];
  } catch {
    return [];
  }
}

export function writePinnedVenueIds(
  teamKey: string,
  ids: readonly string[],
  storage: StorageLike | null = getDefaultStorage(),
): string[] {
  const normalizedKey = teamKey.trim();
  const deduped = [...new Set(ids.filter(id => typeof id === 'string' && id.trim().length > 0))];
  if (!normalizedKey || !storage) return deduped;
  try {
    if (deduped.length === 0) {
      storage.removeItem(`${PIN_STORAGE_PREFIX}${normalizedKey}`);
    } else {
      storage.setItem(`${PIN_STORAGE_PREFIX}${normalizedKey}`, JSON.stringify(deduped));
    }
  } catch {
    // Ignore quota/private-mode storage errors.
  }
  return deduped;
}

export function togglePinnedVenueId(
  teamKey: string,
  venueId: string,
  storage: StorageLike | null = getDefaultStorage(),
  fallbackCurrent?: readonly string[],
): string[] {
  const stored = readPinnedVenueIds(teamKey, storage);
  const current = stored.length > 0 || !fallbackCurrent ? stored : [...fallbackCurrent];
  const next = current.includes(venueId)
    ? current.filter(id => id !== venueId)
    : [venueId, ...current];
  return writePinnedVenueIds(teamKey, next, storage);
}

function normalizeQuery(text: string): string {
  return text.normalize('NFKC').trim().toLocaleLowerCase();
}

export type FilterableVenue = { id: string; name: string; address?: string | null };
export type FilterableHall = { id: string; venue_id: string; name: string };
export type FilterableTemplate = { hallId?: string | null; file: { name: string } };

export function partitionTeamVenues<V extends FilterableVenue>({
  venues,
  halls,
  templates,
  pinnedIds,
  query,
}: {
  venues: readonly V[];
  halls: readonly FilterableHall[];
  templates: readonly FilterableTemplate[];
  pinnedIds: readonly string[];
  query: string;
}): { pinned: V[]; others: V[] } {
  const needle = normalizeQuery(query);
  const pinOrder = new Map<string, number>(pinnedIds.map((id, idx) => [id, idx]));

  const hallIdsByVenue = new Map<string, Set<string>>();
  const hallNamesByVenue = new Map<string, string[]>();
  for (const hall of halls) {
    let idSet = hallIdsByVenue.get(hall.venue_id);
    if (!idSet) {
      idSet = new Set();
      hallIdsByVenue.set(hall.venue_id, idSet);
    }
    idSet.add(hall.id);
    const names = hallNamesByVenue.get(hall.venue_id) ?? [];
    names.push(hall.name);
    hallNamesByVenue.set(hall.venue_id, names);
  }

  const templateNamesByHall = new Map<string, string[]>();
  for (const tpl of templates) {
    if (!tpl.hallId) continue;
    const names = templateNamesByHall.get(tpl.hallId) ?? [];
    names.push(tpl.file.name);
    templateNamesByHall.set(tpl.hallId, names);
  }

  const matched = !needle
    ? [...venues]
    : venues.filter(venue => {
        if (normalizeQuery(venue.name).includes(needle)) return true;
        if (venue.address && normalizeQuery(venue.address).includes(needle)) return true;
        const venueHallNames = hallNamesByVenue.get(venue.id);
        if (venueHallNames?.some(name => normalizeQuery(name).includes(needle))) return true;
        const venueHallIds = hallIdsByVenue.get(venue.id);
        if (venueHallIds) {
          for (const hallId of venueHallIds) {
            if (templateNamesByHall.get(hallId)?.some(name => normalizeQuery(name).includes(needle))) {
              return true;
            }
          }
        }
        return false;
      });

  const pinned: V[] = [];
  const others: V[] = [];
  for (const venue of matched) {
    if (pinOrder.has(venue.id)) pinned.push(venue);
    else others.push(venue);
  }
  pinned.sort((a, b) => (pinOrder.get(a.id) ?? 0) - (pinOrder.get(b.id) ?? 0));
  return { pinned, others };
}
