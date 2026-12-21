import { buildBoothCode } from '../domain/booths.ts';
import type { NumberingRule } from '../domain/types.ts';
import type { CloudMapDraft } from './cloud-map-drafts.ts';
import type { EventMapRow, HallRow } from './event-maps.ts';
import type { EventMapHallConfiguration } from './map-management.ts';
import type { NumberedEventDay } from './map-multiday.ts';
import type { Venue } from './venues.ts';

export type PerDayApplyOverride = {
  mapName?: string;
  boothHyphenated?: boolean;
};

export type ApplyActivityMapDayPlan = {
  eventDay: string | null;
  expectedConfigurationRevision: number;
  mapName: string;
  boothHyphenated: boolean;
  replaceMapId?: string;
  expectedVersionId?: string;
};

const nameOrder = new Intl.Collator('zh-CN', { numeric: true });

export function formatBoothSeparatorSample(
  template: Pick<CloudMapDraft, 'file'> | undefined,
  hyphenated: boolean,
): string {
  const numbering: NumberingRule = {
    format: hyphenated ? 'hyphenated' : 'compact',
    numberWidth: template?.file.numbering.numberWidth ?? 2,
    splitNumbering: template?.file.numbering.splitNumbering ?? 'suffix',
  };
  const firstCell = template?.file.cells[0];
  if (firstCell) {
    const suffix = firstCell.split === 'double' && numbering.splitNumbering !== 'increment' ? 'a' : '';
    return buildBoothCode(
      { prefix: firstCell.prefix || 'あ', number: firstCell.number, suffix },
      numbering,
    );
  }
  return buildBoothCode({ prefix: 'あ', number: 1, suffix: 'a' }, numbering);
}

export function buildApplyPreferenceDayPlans({
  hallId,
  selectedDays,
  uniformName,
  uniformHyphenated,
  perDayOverrides = {},
  configurations,
  publishedMaps,
  replacementVersionsByDay,
}: {
  hallId: string;
  selectedDays: readonly (Pick<NumberedEventDay, 'date'> | { date: string | null })[];
  uniformName: string;
  uniformHyphenated: boolean;
  perDayOverrides?: Readonly<Record<string, PerDayApplyOverride | undefined>>;
  configurations: readonly EventMapHallConfiguration[];
  publishedMaps: readonly EventMapRow[];
  replacementVersionsByDay?: ReadonlyMap<string | null, string>;
}): ApplyActivityMapDayPlan[] {
  const trimmedUniform = uniformName.trim();
  return selectedDays.map(dayEntry => {
    const eventDay = dayEntry.date ?? null;
    const override = eventDay !== null ? perDayOverrides[eventDay] : undefined;
    const customName = override?.mapName?.trim();
    const mapName = customName || trimmedUniform;
    const boothHyphenated = override?.boothHyphenated ?? uniformHyphenated;
    const config = configurations.find(row => row.hall.id === hallId && (row.eventDay ?? null) === eventDay);
    const liveMap = publishedMaps.find(map => map.hall?.id === hallId && (map.event_day ?? null) === eventDay);
    const expectedVersionId = replacementVersionsByDay?.get(eventDay) ?? liveMap?.template_version_id;
    return {
      eventDay,
      expectedConfigurationRevision: config?.configurationRevision ?? 0,
      mapName,
      boothHyphenated,
      ...(liveMap && expectedVersionId ? { replaceMapId: liveMap.id, expectedVersionId } : {}),
    };
  });
}

export function computeReorderedIds(ids: readonly string[], fromIndex: number, toIndex: number): string[] {
  if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0 || fromIndex >= ids.length || toIndex >= ids.length) {
    return [...ids];
  }
  const next = [...ids];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

export function moveLocationId(ids: readonly string[], id: string, direction: -1 | 1): string[] {
  const from = ids.indexOf(id);
  const to = from + direction;
  if (from === -1 || to < 0 || to >= ids.length) return [...ids];
  return computeReorderedIds(ids, from, to);
}

function finiteOrder(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : Number.POSITIVE_INFINITY;
}

export function sortActivityVenues<T extends Pick<Venue, 'id' | 'name'>>(
  venues: readonly T[],
  venueOrders?: ReadonlyMap<string, number>,
): T[] {
  return [...venues].sort((left, right) => {
    const lo = finiteOrder(venueOrders?.get(left.id));
    const ro = finiteOrder(venueOrders?.get(right.id));
    if (lo !== ro) return lo - ro;
    return nameOrder.compare(left.name, right.name)
      || left.name.localeCompare(right.name, 'zh-CN')
      || left.id.localeCompare(right.id, 'en');
  });
}

export function sortActivityHalls<T extends Pick<HallRow, 'id' | 'name'>>(
  halls: readonly T[],
  hallOrders?: ReadonlyMap<string, number>,
): T[] {
  return [...halls].sort((left, right) => {
    const lo = finiteOrder(hallOrders?.get(left.id));
    const ro = finiteOrder(hallOrders?.get(right.id));
    if (lo !== ro) return lo - ro;
    return nameOrder.compare(left.name, right.name)
      || left.name.localeCompare(right.name, 'zh-CN')
      || left.id.localeCompare(right.id, 'en');
  });
}
