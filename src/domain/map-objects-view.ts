import { generateBoothUnits, normalizeBoothText } from './booths.ts';
import { compareMapBoothCells, compareMapPrefixes, normalizeMapPrefix } from './map-order.ts';
import type { MapTemplateFile } from './map-template-file.ts';
import type { BoothCell } from './types.ts';

export type MapObjectCellRow = { kind: 'cell'; cell: BoothCell; label: string; grouped: boolean };
export type MapObjectGroupRow = { kind: 'group'; id: string; name: string; count: number; expanded: boolean };
export type MapObjectPrefixRow = { kind: 'prefix'; prefix: string; count: number; expanded: boolean };
export type MapObjectRow = MapObjectCellRow | MapObjectGroupRow | MapObjectPrefixRow | { kind: 'heading'; label: string };
export type MapObjectsViewOptions = {
  query: string;
  ascending: boolean;
  collapsedGroups: ReadonlySet<string>;
  collapsedPrefixes: ReadonlySet<string>;
};

/** Prefix sections are a view of ungrouped cells, never persisted map groups. */
export function buildMapObjectsView(value: MapTemplateFile, options: MapObjectsViewOptions) {
  const query = normalizeBoothText(options.query).trim().toLocaleLowerCase();
  const matches = (text: string) => normalizeBoothText(text).toLocaleLowerCase().includes(query);
  const direction = options.ascending ? 1 : -1;
  const sorted = [...value.cells].sort((a, b) => direction * compareMapBoothCells(a, b));
  const labels = new Map(sorted.map(cell => {
    let label: string;
    try { label = generateBoothUnits([cell], value.numbering).map(unit => unit.code).join(' / '); }
    catch { label = `${cell.prefix}-${cell.number} · 摊位号待修正`; }
    return [cell.id, label] as const;
  }));
  const groups = value.groups ?? [];
  const groupedIds = new Set(groups.flatMap(group => group.cellIds));
  const rows: MapObjectRow[] = [];
  let matchingCells = 0;
  for (const group of groups) {
    const ids = new Set(group.cellIds);
    const members = sorted.filter(cell => ids.has(cell.id));
    const matching = query && !matches(group.name) ? members.filter(cell => matches(labels.get(cell.id) ?? '')) : members;
    if (query && !matches(group.name) && !matching.length) continue;
    const expanded = Boolean(query) || !options.collapsedGroups.has(group.id);
    rows.push({ kind: 'group', id: group.id, name: group.name, count: members.length, expanded });
    matchingCells += matching.length;
    if (expanded) matching.forEach(cell => rows.push({ kind: 'cell', cell, label: labels.get(cell.id) ?? '', grouped: true }));
  }
  const prefixes = new Map<string, BoothCell[]>();
  for (const cell of sorted) {
    if (groupedIds.has(cell.id) || (query && !matches(labels.get(cell.id) ?? ''))) continue;
    const prefix = normalizeMapPrefix(cell.prefix);
    const section = prefixes.get(prefix) ?? [];
    section.push(cell); prefixes.set(prefix, section);
  }
  const prefixIndex: { prefix: string; rowIndex: number; count: number }[] = [];
  if (prefixes.size && groups.length) rows.push({ kind: 'heading', label: '未分组摊位 · 按前缀查看' });
  for (const prefix of [...prefixes.keys()].sort((a, b) => direction * compareMapPrefixes(a, b))) {
    const cells = prefixes.get(prefix)!;
    const expanded = Boolean(query) || !options.collapsedPrefixes.has(prefix);
    prefixIndex.push({ prefix, rowIndex: rows.length, count: cells.length });
    rows.push({ kind: 'prefix', prefix, count: cells.length, expanded });
    if (expanded) cells.forEach(cell => rows.push({ kind: 'cell', cell, label: labels.get(cell.id) ?? '', grouped: false }));
    matchingCells += cells.length;
  }
  return { rows, prefixIndex, matchingCells };
}

/** Reveal the target heading and a following page before attempting DOM scrolling. */
export function mapObjectsPrefixRevealCount(view: ReturnType<typeof buildMapObjectsView>, prefix: string, current: number, pageSize = 160): number {
  const target = view.prefixIndex.find(item => item.prefix === prefix);
  return target ? Math.max(current, target.rowIndex + pageSize) : current;
}

/** A checkbox only changes its own cell, including when other selections are filtered out. */
export function toggleMapObjectCellSelection(selectedIds: readonly string[], id: string, checked: boolean): readonly string[] {
  const next = new Set(selectedIds);
  if (checked) next.add(id); else next.delete(id);
  return [...next];
}
