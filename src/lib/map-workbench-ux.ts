import type { SupabaseClient } from '@supabase/supabase-js';
import type { MapTemplateFile } from '../domain/map-template-file.ts';
import type { TemplateLocation } from '../components/TemplateVenuePicker.tsx';
import { saveCloudMapDraft, type CloudMapDraft, type CloudMapScope } from './cloud-map-drafts.ts';
import type { HallRow } from './event-maps.ts';
import { operationId as createOperationId } from './id.ts';
import { resolveImportedTemplateLocation, type MapCatalogLocationDirectory } from './map-draft-location.ts';
import { assignMapTemplateHall } from './map-management.ts';
import type { TemplateImage } from './map-template-package.ts';
import type { Venue } from './venues.ts';

/**
 * Resolves the default venue/hall location for a newly imported template by inheriting the
 * currently selected hall (reconciled against the active team directory so stale/archived halls never leak).
 */
export function resolveDefaultImportLocation(
  selectedHall: Pick<HallRow, 'id' | 'venue_id' | 'name'> | undefined,
  directory: MapCatalogLocationDirectory | undefined,
): TemplateLocation | null {
  if (!selectedHall || !directory) return null;
  const venue = directory.venues.find(row => row.id === selectedHall.venue_id);
  if (!venue) return null;
  return resolveImportedTemplateLocation(
    { venueId: venue.id, venueName: venue.name, hallId: selectedHall.id, hallName: selectedHall.name },
    directory,
  ).location;
}

export type DirectImportSaveOptions = {
  location: TemplateLocation | null;
  name?: string;
  draftId?: string;
  operationId?: string;
};

/**
 * Directly uploads any packaged background raster and saves the imported template to the team
 * library (`revision = 0`, optional cloud `hallId`) without opening the map canvas editor.
 */
export async function saveImportedTemplateDirectly(
  client: SupabaseClient,
  scope: CloudMapScope,
  imported: { template: MapTemplateFile; image?: TemplateImage },
  options: DirectImportSaveOptions,
  signal?: AbortSignal,
): Promise<CloudMapDraft> {
  if (scope.eventId) throw new Error('导入的地图模板只能直接保存到团队模板库。');
  const trimmedName = options.name?.trim();
  const file: MapTemplateFile = trimmedName && trimmedName !== imported.template.name
    ? { ...imported.template, name: trimmedName }
    : imported.template;
  const draftId = options.draftId ?? createOperationId();
  return saveCloudMapDraft(
    client,
    { ...scope, eventId: null },
    {
      id: draftId,
      revision: 0,
      file,
      location: options.location ?? undefined,
      image: imported.image,
      operationId: options.operationId,
    },
    signal,
  );
}

export type PreparedActivityTemplateResult = {
  template: CloudMapDraft;
  mutatedSource: boolean;
  createdCopy: boolean;
};

/**
 * Prepares a team-library template for application to a target activity hall without ever violating
 * the Copy & Detach contract or mutating another hall's template:
 * - Matching hall: returned as-is (zero writes).
 * - Unassigned template (`assignUnassignedInPlace !== false`): archived into `hall` via `assignMapTemplateHall`.
 * - Other-hall template (or unassigned when preserving original untouched): cloned into a new team draft
 *   for `hall` reusing the team-scoped immutable image path (zero re-upload, original template untouched).
 */
export async function prepareActivityTemplateForHall(
  client: SupabaseClient,
  teamScope: CloudMapScope,
  template: CloudMapDraft,
  hall: HallRow,
  venue: Pick<Venue, 'id' | 'name'>,
  options: { assignUnassignedInPlace?: boolean; operationId: string; copyDraftId?: string },
  signal?: AbortSignal,
): Promise<PreparedActivityTemplateResult> {
  if (teamScope.eventId || template.eventId || ('localOnly' in template && template.localOnly)) {
    throw new Error('只能从团队模板库准备待套用的模板。');
  }
  if (template.hallId === hall.id) {
    return { template, mutatedSource: false, createdCopy: false };
  }
  if (template.fileSummaryOnly) {
    throw new Error('请先读取完整模板内容后再套用。');
  }
  const isUnassigned = !template.hallId;
  if (isUnassigned && options.assignUnassignedInPlace !== false) {
    const assigned = await assignMapTemplateHall(
      client,
      { ...teamScope, eventId: null },
      template,
      hall,
      venue,
      options.operationId,
      signal,
    );
    return { template: assigned, mutatedSource: true, createdCopy: false };
  }
  const copy = await saveCloudMapDraft(
    client,
    { ...teamScope, eventId: null },
    {
      id: options.copyDraftId ?? createOperationId(),
      revision: 0,
      file: template.file,
      location: { venueId: venue.id, venueName: venue.name, hallId: hall.id, hallName: hall.name },
      image: template.image,
      imageHash: template.imageHash,
      imagePath: template.imagePath,
      operationId: options.operationId,
    },
    signal,
  );
  return { template: copy, mutatedSource: false, createdCopy: true };
}
