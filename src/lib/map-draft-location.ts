import type { TemplateLocation } from '../components/TemplateVenuePicker.tsx';
import type { HallRow } from './event-maps.ts';
import type { Venue } from './venues.ts';

export type MapCatalogLocationDirectory = {
  readonly venues: readonly Pick<Venue, 'id' | 'name'>[];
  readonly halls: readonly Pick<HallRow, 'id' | 'venue_id' | 'name'>[];
};

export type TemplateLocationSyncStatus = 'empty' | 'unchanged' | 'renamed' | 'cleared';

export type ReconcileTemplateLocationResult = {
  location: TemplateLocation | null;
  status: TemplateLocationSyncStatus;
};

export type ReconcileTemplateLocationOptions = {
  readonly clearWhenDirectoryMissing?: boolean;
};

export type EditableLocationDraft = {
  readonly revision: number;
  readonly localOnly?: boolean;
  readonly eventId?: string | null;
  readonly hallId?: string;
  readonly venueId?: string;
  readonly location?: TemplateLocation;
};

function sameLocation(a: TemplateLocation | null | undefined, b: TemplateLocation | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  return a.venueId === b.venueId && a.venueName === b.venueName &&
    a.hallId === b.hallId && a.hallName === b.hallName;
}

/**
 * Reconciles a template's selected venue/hall location against the active team directory.
 * - Keeps the same object reference when still valid and unchanged.
 * - Refreshes venueId/venueName/hallName when the hall still exists under updated names.
 * - Clears to `null` when the hall or its venue is absent/archived in the active team directory.
 */
export function reconcileTemplateLocation(
  location: TemplateLocation | null | undefined,
  directory: MapCatalogLocationDirectory | undefined,
  options?: ReconcileTemplateLocationOptions,
): ReconcileTemplateLocationResult {
  if (!location) return { location: null, status: 'empty' };
  if (!directory) {
    return options?.clearWhenDirectoryMissing
      ? { location: null, status: 'cleared' }
      : { location, status: 'unchanged' };
  }
  const hall = directory.halls.find(row => row.id === location.hallId);
  const venue = hall ? directory.venues.find(row => row.id === hall.venue_id) : undefined;
  if (!hall || !venue) return { location: null, status: 'cleared' };
  const refreshed: TemplateLocation = {
    venueId: venue.id,
    venueName: venue.name,
    hallId: hall.id,
    hallName: hall.name,
  };
  if (sameLocation(location, refreshed)) {
    return { location, status: 'unchanged' };
  }
  return { location: refreshed, status: 'renamed' };
}

/**
 * Resolves the initial location for newly imported, duplicated, or created drafts.
 * Unverified locations (including while the team directory is unloaded) are cleared so a
 * revision-0 save never submits a cross-team, archived, or stale-named hall to `save_map_draft`.
 */
export function resolveImportedTemplateLocation(
  location: TemplateLocation | null | undefined,
  directory: MapCatalogLocationDirectory | undefined,
): ReconcileTemplateLocationResult {
  return reconcileTemplateLocation(location, directory, { clearWhenDirectoryMissing: true });
}

/**
 * Legacy pre-cloud unassigned drafts (`revision > 0`, no cloud `hallId`) are allowed by
 * `save_map_draft` to keep their unchanged historical label until explicitly archived to a cloud hall.
 */
export function shouldPreserveLegacyUnassignedLocation(
  draft: EditableLocationDraft,
  savedLocation?: TemplateLocation,
): boolean {
  return draft.revision > 0 && !draft.localOnly && !draft.hallId &&
    Boolean(draft.location) && sameLocation(draft.location, savedLocation);
}

/**
 * Saved activity-scoped drafts bound to a hall cannot be reassigned to another hall or unassigned
 * (`save_map_draft` rejects hall changes on configured activity drafts). Keep their binding intact
 * even if the hall or venue is absent from the active team directory, while still refreshing renames.
 */
export function isActivityBoundDraft(draft: EditableLocationDraft): boolean {
  return Boolean(draft.eventId && draft.hallId && draft.revision > 0 && !draft.localOnly);
}

/**
 * Synchronizes an editable draft's location with the loaded team directory without losing
 * unrelated draft fields or erroneously stripping preserved legacy unassigned labels or
 * activity-bound hall assignments.
 */
export function syncEditableDraftLocation<T extends EditableLocationDraft>(
  edit: T,
  directory: MapCatalogLocationDirectory | undefined,
  savedLocation?: TemplateLocation,
): { edit: T; status: TemplateLocationSyncStatus } {
  if (!edit.location) return { edit, status: 'empty' };
  if (shouldPreserveLegacyUnassignedLocation(edit, savedLocation)) {
    return { edit, status: 'unchanged' };
  }
  const synced = reconcileTemplateLocation(edit.location, directory);
  if (synced.status === 'unchanged' || synced.status === 'empty') {
    return { edit, status: synced.status };
  }
  if (synced.status === 'renamed' && synced.location) {
    return {
      edit: {
        ...edit,
        location: synced.location,
        ...(edit.venueId !== undefined ? { venueId: synced.location.venueId } : {}),
      },
      status: 'renamed',
    };
  }
  if (isActivityBoundDraft(edit)) {
    return { edit, status: 'unchanged' };
  }
  return {
    edit: {
      ...edit,
      location: undefined,
      hallId: undefined,
      venueId: undefined,
    },
    status: 'cleared',
  };
}
