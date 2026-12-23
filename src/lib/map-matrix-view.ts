import { isValidBoothPrefix, normalizeBoothPrefix } from '../domain/booths.ts';
import type { CloudMapDraft } from './cloud-map-drafts.ts';
import type { EventMapRow, HallRow } from './event-maps.ts';
import type { EventMapHallConfiguration } from './map-management.ts';
import {
  hallAssociatedOnDay, summarizeHallMultiDayCoverage,
  type HallMultiDayCoverageStatus, type NumberedEventDay,
} from './map-multiday.ts';

export type MapMatrixCellScope = 'universal' | 'override' | 'draft' | 'empty' | 'closed';
export type MapMatrixCell = {
  day: string;
  dayNumber: number;
  scope: MapMatrixCellScope;
  mapName?: string;
  version?: number;
  mapId?: string;
};
export type MapMatrixRow = {
  hallId: string;
  hallName: string;
  venueId: string;
  coverageStatus: HallMultiDayCoverageStatus;
  sharedSummary: string;
  cells: MapMatrixCell[];
};
export type ActivityCrossDayMatrix = {
  rows: MapMatrixRow[];
  openSlots: number;
  overrideCount: number;
};
export type BoothSeparatorPreviewSample = {
  full: string;
  prefixAndBlock: string;
  separator: '-' | '';
  numberAndSuffix: string;
};
export type DroppedTemplateFileValidation = { valid: true; format: 'zip' | 'json' } | { valid: false };

export function buildActivityCrossDayMatrix({
  halls, days, configurations, publishedMaps, contentHashes,
}: {
  halls: readonly HallRow[];
  days: readonly NumberedEventDay[];
  configurations: readonly EventMapHallConfiguration[];
  publishedMaps: readonly EventMapRow[];
  contentHashes?: ReadonlyMap<string, string>;
}): ActivityCrossDayMatrix {
  let openSlots = 0;
  let overrideCount = 0;
  const rows = halls.map(hall => {
    const coverage = summarizeHallMultiDayCoverage({ hallId: hall.id, days, configurations, publishedMaps, contentHashes });
    const hallHasExplicitScope = configurations.some(row => row.hall.id === hall.id)
      || publishedMaps.some(row => row.hall?.id === hall.id);
    const groups = new Map<string, MapMatrixCell[]>();
    const cells = days.map(({ date, number }): MapMatrixCell => {
      const slot = { day: date, dayNumber: number };
      if (hallHasExplicitScope && !hallAssociatedOnDay(hall.id, date, configurations, publishedMaps)) {
        return { ...slot, scope: 'closed' };
      }
      openSlots++;
      const config = configurations.find(row => row.hall.id === hall.id && row.eventDay === date);
      const map = publishedMaps.find(row => row.hall?.id === hall.id && (row.event_day ?? null) === date);
      const mapId = map?.id ?? config?.publishedMapId;
      if (!mapId) {
        return config?.draft ? { ...slot, scope: 'draft', mapName: config.draft.file.name } : { ...slot, scope: 'empty' };
      }
      const hash = contentHashes?.get(mapId) ?? map?.template_content_hash;
      const fingerprint = hash ? `hash:${hash}` : map?.template_version_id ? `ver:${map.template_version_id}` : `map:${mapId}`;
      const cell: MapMatrixCell = { ...slot, scope: 'universal', mapId, mapName: map?.name, version: map?.template?.version };
      const group = groups.get(fingerprint);
      if (group) group.push(cell);
      else groups.set(fingerprint, [cell]);
      return cell;
    });

    // A tie has no shared baseline. Only a unique most frequent publication can be shared.
    const ranked = [...groups.values()].sort((a, b) => b.length - a.length);
    const shared = ranked.length < 2 || ranked[0].length > ranked[1].length ? ranked[0] : undefined;
    for (const group of ranked) {
      if (group === shared) continue;
      for (const cell of group) cell.scope = 'override';
      overrideCount += group.length;
    }
    const first = shared?.[0];
    const sharedSummary = first?.mapName
      ? first.mapName + (typeof first.version === 'number' ? ` · v${first.version}` : '') : '';
    return {
      hallId: hall.id, hallName: hall.name, venueId: hall.venue_id,
      coverageStatus: coverage.status, sharedSummary, cells,
    };
  });
  return { rows, openSlots, overrideCount };
}

export function buildBoothSeparatorPreviewSamples(
  template: Pick<CloudMapDraft, 'file'> | undefined,
  hyphenated: boolean,
  maxSamples = 4,
): BoothSeparatorPreviewSample[] {
  if (maxSamples <= 0) return [];
  const numberWidth = template?.file.numbering.numberWidth ?? 2;
  const splitNumbering = template?.file.numbering.splitNumbering ?? 'suffix';
  const separator = hyphenated ? '-' : '';
  const cells = template?.file.cells ?? [];
  const samples: BoothSeparatorPreviewSample[] = [];
  const prefixes = new Set<string>();
  const codes = new Set<string>();

  function add(prefixAndBlock: string, number: number, suffix: string) {
    const numberAndSuffix = String(number).padStart(numberWidth, '0') + suffix;
    const full = prefixAndBlock + separator + numberAndSuffix;
    if (codes.has(full)) return;
    codes.add(full);
    prefixes.add(prefixAndBlock);
    samples.push({ full, prefixAndBlock, separator, numberAndSuffix });
  }

  for (const distinctPrefixes of [true, false]) {
    for (const cell of cells) {
      if (!Number.isSafeInteger(cell.number) || cell.number < 0) continue;
      const prefix = normalizeBoothPrefix(cell.prefix || '') || 'あ';
      if (distinctPrefixes && prefixes.has(prefix)) continue;
      if (!isValidBoothPrefix(prefix, Infinity)) continue;
      const halves = cell.split === 'double' && splitNumbering !== 'increment';
      add(prefix, cell.number, halves ? 'a' : '');
      if (samples.length >= maxSamples) return samples;
      if (!distinctPrefixes && halves) add(prefix, cell.number, 'b');
      if (samples.length >= maxSamples) return samples;
    }
  }
  if (!samples.length) {
    add('あ', 1, 'a');
    if (maxSamples > 1) add('A', 12, '');
  }
  return samples;
}

export function validateDroppedTemplateFile(file: { name: string }): DroppedTemplateFileValidation {
  const name = file.name.trim().toLowerCase();
  if (name.endsWith('.zip')) return { valid: true, format: 'zip' };
  if (name.endsWith('.json')) return { valid: true, format: 'json' };
  return { valid: false };
}
