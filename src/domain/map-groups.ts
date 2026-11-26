import { buildBoothCode, cellBoothSpan, generateBoothUnits, occupiedBoothNumbers } from './booths.ts';
import { assertDomain } from './common.ts';
import { compareMapBoothCells, compareMapPrefixes, nextFreeMapPrefix, normalizeMapPrefix } from './map-order.ts';
import { nearestFreeMapRect } from './map-pattern.ts';
import type { BoothCell, NumberingRule, Rect } from './types.ts';

export interface MapBoothGroup {
  readonly id: string;
  readonly name: string;
  readonly cellIds: readonly string[];
}

export interface DuplicateMapBoothCode {
  readonly code: string;
  readonly cellIds: readonly string[];
}

/** First surviving group wins membership; stale, repeated, and singleton groups are removed. */
export function pruneMapGroups(groups: readonly MapBoothGroup[], cells: readonly BoothCell[]): readonly MapBoothGroup[] {
  const existing = new Set(cells.map(cell => cell.id));
  const assigned = new Set<string>();
  const groupIds = new Set<string>();
  const pruned: MapBoothGroup[] = [];
  for (const group of groups) {
    if (!group.id.trim() || groupIds.has(group.id)) continue;
    const cellIds = [...new Set(group.cellIds)].filter(id => existing.has(id) && !assigned.has(id));
    if (cellIds.length < 2) continue;
    groupIds.add(group.id);
    cellIds.forEach(id => assigned.add(id));
    pruned.push({ ...group, cellIds });
  }
  return pruned;
}

/** Detach only the requested group's members; cells and other groups remain in place. */
export function removeMapGroupMembers(groups: readonly MapBoothGroup[], cells: readonly BoothCell[], groupId: string,
  cellIds: readonly string[]): readonly MapBoothGroup[] {
  const removing = new Set(cellIds);
  return pruneMapGroups(groups.map(group => group.id === groupId
    ? { ...group, cellIds: group.cellIds.filter(id => !removing.has(id)) } : group), cells);
}

export function mapGroupBounds(cells: readonly BoothCell[], cellIds: readonly string[]): Rect | null {
  const selected = new Set(cellIds);
  const members = cells.filter(cell => selected.has(cell.id));
  if (!members.length) return null;
  const x = Math.min(...members.map(cell => cell.geometry.x));
  const y = Math.min(...members.map(cell => cell.geometry.y));
  const right = Math.max(...members.map(cell => cell.geometry.x + cell.geometry.width));
  const bottom = Math.max(...members.map(cell => cell.geometry.y + cell.geometry.height));
  return { x, y, width: right - x, height: bottom - y };
}

export function translateMapCells(cells: readonly BoothCell[], cellIds: readonly string[], dx: number, dy: number): readonly BoothCell[] {
  assertDomain(Number.isFinite(dx) && Number.isFinite(dy), 'INVALID_GEOMETRY', '移动距离必须为有效数值。');
  const bounds = mapGroupBounds(cells, cellIds);
  if (!bounds) return cells;
  const offsetX = Math.max(-bounds.x, Math.min(1 - bounds.x - bounds.width, dx));
  const offsetY = Math.max(-bounds.y, Math.min(1 - bounds.y - bounds.height, dy));
  if (offsetX === 0 && offsetY === 0) return cells;
  const selected = new Set(cellIds);
  return cells.map(cell => selected.has(cell.id)
    ? { ...cell, geometry: { ...cell.geometry, x: Math.max(0, cell.geometry.x + offsetX), y: Math.max(0, cell.geometry.y + offsetY) } } : cell);
}

/** Target bounds are clamped as a whole; relative spacing and each member's proportions are retained. */
export function scaleMapCells(cells: readonly BoothCell[], cellIds: readonly string[], targetBounds: Rect): readonly BoothCell[] {
  assertDomain([targetBounds.x, targetBounds.y, targetBounds.width, targetBounds.height].every(Number.isFinite) && targetBounds.width > 0 && targetBounds.height > 0,
    'INVALID_GEOMETRY', '群组宽高须大于 0，位置及尺寸必须为有效数值。');
  const bounds = mapGroupBounds(cells, cellIds);
  if (!bounds) return cells;
  const width = Math.min(1, targetBounds.width), height = Math.min(1, targetBounds.height);
  const target = { x: Math.max(0, Math.min(1 - width, targetBounds.x)), y: Math.max(0, Math.min(1 - height, targetBounds.y)), width, height };
  const selected = new Set(cellIds);
  return cells.map(cell => selected.has(cell.id) ? { ...cell, geometry: {
    x: Math.max(0, target.x + (cell.geometry.x - bounds.x) / bounds.width * target.width),
    y: Math.max(0, target.y + (cell.geometry.y - bounds.y) / bounds.height * target.height),
    width: cell.geometry.width / bounds.width * target.width,
    height: cell.geometry.height / bounds.height * target.height,
  } } : cell);
}

/** Renaming one source to an unused target preserves numbers; merging sources appends after the target maximum. */
export function mergeMapPrefixes(cells: readonly BoothCell[], cellIds: readonly string[], targetPrefix: string,
  numbering?: Pick<NumberingRule, 'splitNumbering'>): readonly BoothCell[] {
  buildBoothCode({ prefix: targetPrefix, number: 0 }, { format: 'hyphenated', numberWidth: 1 });
  const prefix = normalizeMapPrefix(targetPrefix);
  const selected = new Set(cellIds);
  const changing = cells.filter(cell => selected.has(cell.id) && normalizeMapPrefix(cell.prefix) !== prefix).sort(compareMapBoothCells);
  const existing = cells.filter(cell => normalizeMapPrefix(cell.prefix) === prefix);
  const preserveNumbers = !existing.length && new Set(changing.map(cell => normalizeMapPrefix(cell.prefix))).size === 1;
  if (preserveNumbers) {
    const replacements = new Map(changing.map(cell => [cell.id, { ...cell, prefix }]));
    return cells.map(cell => replacements.get(cell.id) ?? cell);
  }
  let maximum = Math.max(0, ...existing.flatMap(cell => occupiedBoothNumbers(cell, numbering)));
  const replacements = new Map(changing.map(cell => {
    const number = maximum + 1;
    maximum += cellBoothSpan(cell, numbering);
    assertDomain(Number.isSafeInteger(maximum), 'INVALID_INTEGER', '合并后的摊位数字超出安全整数范围。');
    return [cell.id, { ...cell, prefix, number }];
  }));
  return cells.map(cell => replacements.get(cell.id) ?? cell);
}

/** Reports every colliding generated label without treating unrelated geometry overlaps as label collisions. */
export function duplicateMapBoothCodes(cells: readonly BoothCell[], numbering: NumberingRule): readonly DuplicateMapBoothCode[] {
  const byCode = new Map<string, string[]>();
  for (const cell of cells) {
    for (const unit of generateBoothUnits([cell], numbering)) {
      const ids = byCode.get(unit.code) ?? [];
      ids.push(cell.id);
      byCode.set(unit.code, ids);
    }
  }
  return [...byCode].filter(([, ids]) => ids.length > 1).map(([code, cellIds]) => ({ code, cellIds: [...new Set(cellIds)] }))
    .sort((a, b) => a.code < b.code ? -1 : a.code > b.code ? 1 : 0);
}

export function duplicateMapGroup(cells: readonly BoothCell[], groups: readonly MapBoothGroup[], groupId: string,
  makeId: () => string, offset: { readonly x: number; readonly y: number } = { x: .02, y: .02 }): {
    readonly cells: readonly BoothCell[];
    readonly groups: readonly MapBoothGroup[];
    readonly group: MapBoothGroup;
    readonly copiedCells: readonly BoothCell[];
    readonly prefixMap: Readonly<Record<string, string>>;
  } {
  assertDomain(Number.isFinite(offset.x) && Number.isFinite(offset.y), 'INVALID_GEOMETRY', '复制偏移必须为有效数值。');
  const validGroups = pruneMapGroups(groups, cells);
  const original = validGroups.find(group => group.id === groupId);
  assertDomain(original, 'MISSING_GROUP', '要复制的摊位群组不存在或少于两个摊位。');
  const ids = new Set(original.cellIds);
  const originals = cells.filter(cell => ids.has(cell.id));
  const bounds = mapGroupBounds(cells, original.cellIds)!;
  const placement = nearestFreeMapRect(cells, bounds, { x: bounds.x + offset.x + bounds.width / 2, y: bounds.y + offset.y + bounds.height / 2 });
  assertDomain(placement, 'NO_GROUP_SPACE', '底图内没有足够空间放置复制的群组。');
  const prefixMap: Record<string, string> = {};
  const usedPrefixes = new Set(cells.map(cell => normalizeMapPrefix(cell.prefix)));
  for (const prefix of [...new Set(originals.map(cell => normalizeMapPrefix(cell.prefix)))].sort(compareMapPrefixes)) {
    const next = nextFreeMapPrefix(usedPrefixes, prefix);
    prefixMap[prefix] = next;
    usedPrefixes.add(next);
  }
  const usedIds = new Set([...cells.map(cell => cell.id), ...validGroups.map(group => group.id)]);
  function newId(): string {
    const id = makeId();
    assertDomain(typeof id === 'string' && id.trim().length > 0 && !usedIds.has(id), 'DUPLICATE_CELL', '复制生成的 ID 为空或与现有对象重复。');
    usedIds.add(id);
    return id;
  }
  const copiedCells = originals.map(cell => ({ ...cell, id: newId(), prefix: prefixMap[normalizeMapPrefix(cell.prefix)], geometry: {
    ...cell.geometry, x: Math.max(0, placement.x + cell.geometry.x - bounds.x), y: Math.max(0, placement.y + cell.geometry.y - bounds.y),
  } }));
  const group: MapBoothGroup = { id: newId(), name: `${original.name}（副本）`.slice(0, 200), cellIds: copiedCells.map(cell => cell.id) };
  return { cells: [...cells, ...copiedCells], groups: [...validGroups, group], group, copiedCells, prefixMap };
}
