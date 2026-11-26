import { cellBoothSpan, occupiedBoothNumbers } from './booths.ts';
import { assertDomain } from './common.ts';
import { mapGroupBounds } from './map-groups.ts';
import { compareMapBoothCells, compareMapPrefixes, nextFreeMapPrefix, normalizeMapPrefix } from './map-order.ts';
import type { MapTemplateGroup } from './map-template-file.ts';
import type { BoothCell, NumberingRule, Rect } from './types.ts';

type SplitRule = Pick<NumberingRule, 'splitNumbering'>;
type Point = Pick<Rect, 'x' | 'y'>;
type Size = Pick<Rect, 'width' | 'height'>;
const boundaryTolerance = 1e-9;

function centeredGeometry(size: Size, center: Point): Rect {
  assertDomain([size.width, size.height, center.x, center.y].every(Number.isFinite) && size.width > 0 && size.height > 0,
    'INVALID_GEOMETRY', '格子尺寸或中心坐标无效。');
  assertDomain(size.width <= 1 + boundaryTolerance && size.height <= 1 + boundaryTolerance,
    'CELL_OUTSIDE_CANVAS', '格子超出画布，无法保持尺寸和中心。');
  const width = Math.min(1, size.width), height = Math.min(1, size.height);
  const x = center.x - width / 2, y = center.y - height / 2;
  assertDomain(x >= -boundaryTolerance && y >= -boundaryTolerance && x + width <= 1 + boundaryTolerance && y + height <= 1 + boundaryTolerance,
    'CELL_OUTSIDE_CANVAS', '格子超出画布，无法保持尺寸和中心。');
  return { x: Math.max(0, x), y: Math.max(0, y), width, height };
}

function centerMapCells(sources: readonly BoothCell[], center: Point): BoothCell[] {
  assertDomain(sources.length > 0, 'EMPTY_CELL_SELECTION', '请先复制要粘贴的摊位格子。');
  const sourceIds = new Set(sources.map(cell => cell.id));
  assertDomain(sourceIds.size === sources.length, 'DUPLICATE_CELL', '复制的摊位格子包含重复 ID。');
  assertDomain(sources.every(({ geometry }) => [geometry.x, geometry.y, geometry.width, geometry.height].every(Number.isFinite) && geometry.width > 0 && geometry.height > 0),
    'INVALID_GEOMETRY', '格子尺寸或中心坐标无效。');
  const bounds = sources.length === 1 ? sources[0].geometry : mapGroupBounds(sources, [...sourceIds])!;
  const placement = centeredGeometry(bounds, center);
  return sources.map(source => ({ ...source, geometry: { ...source.geometry,
    x: placement.x + (source.geometry.x - bounds.x), y: placement.y + (source.geometry.y - bounds.y) } }));
}

function copyId(usedIds: Set<string>, makeId: () => string, existingIds?: ReadonlySet<string>): string {
  const id = makeId();
  assertDomain(typeof id === 'string' && id.trim() && !usedIds.has(id) && !existingIds?.has(id), 'DUPLICATE_CELL', '副本需要新的 ID，不能与现有对象重复。');
  usedIds.add(id);
  return id;
}

/** Copy a single cell at the exact map point, with the next number for its prefix. */
export function pasteMapBoothCell(cells: readonly BoothCell[], source: BoothCell, id: string, center: Point, numbering?: SplitRule): BoothCell {
  return pasteMapBoothCells(cells, [source], () => id, center, numbering)[0];
}

/** Keep the copied selection's relative layout and center its bounds at the map point. */
export function pasteMapBoothCells(cells: readonly BoothCell[], sources: readonly BoothCell[], makeId: () => string, center: Point, numbering?: SplitRule): BoothCell[] {
  const highestByPrefix = new Map<string, number>();
  for (const cell of cells) {
    const prefix = normalizeMapPrefix(cell.prefix);
    highestByPrefix.set(prefix, Math.max(highestByPrefix.get(prefix) ?? 0, ...occupiedBoothNumbers(cell, numbering)));
  }
  // Check every number before generating identities, so a later overflow cannot
  // consume IDs or leave the caller with a partially planned selection.
  const planned = centerMapCells(sources, center).sort(compareMapBoothCells).map(source => {
    const prefix = normalizeMapPrefix(source.prefix);
    const number = (highestByPrefix.get(prefix) ?? 0) + 1;
    const last = number + (cellBoothSpan(source, numbering) - 1);
    assertDomain(Number.isSafeInteger(last), 'INVALID_INTEGER', '当前前缀已达到可用编号上限。');
    highestByPrefix.set(prefix, last);
    return { ...source, number };
  });
  const usedIds = new Set([...cells.map(cell => cell.id), ...sources.map(cell => cell.id)]);
  return planned.map(source => ({ ...source, id: copyId(usedIds, makeId) }));
}

/** Keep the group's name, member order, and numeric labels while assigning fresh prefixes and identities. */
export function pasteMapBoothGroup(cells: readonly BoothCell[], groups: readonly MapTemplateGroup[], sources: readonly BoothCell[],
  sourceGroup: MapTemplateGroup, makeId: () => string, center: Point): { copiedCells: BoothCell[]; group: MapTemplateGroup } {
  const copy = prepareMapBoothGroupCopy(cells, groups, sources, sourceGroup);
  const usedPrefixes = new Set(cells.map(cell => normalizeMapPrefix(cell.prefix)));
  const sourcePrefixes = [...new Set(sources.map(cell => normalizeMapPrefix(cell.prefix)))].sort(compareMapPrefixes);
  const prefixMap = new Map<string, string>();
  let after = [...usedPrefixes].sort(compareMapPrefixes).at(-1);
  for (const sourcePrefix of sourcePrefixes) {
    const prefix = nextFreeMapPrefix(usedPrefixes, after);
    prefixMap.set(sourcePrefix, prefix);
    usedPrefixes.add(prefix);
    after = prefix;
  }
  return copy(makeId, center, source => prefixMap.get(normalizeMapPrefix(source))!);
}

/** Reuse a group's layout and identity checks when placing copies with caller-assigned prefixes. */
export function prepareMapBoothGroupCopy(cells: readonly BoothCell[], groups: readonly MapTemplateGroup[], sources: readonly BoothCell[], sourceGroup: MapTemplateGroup) {
  const members = new Map(sources.map(cell => [cell.id, cell]));
  const memberIds = new Set(sourceGroup.cellIds);
  assertDomain(memberIds.size >= 2 && memberIds.size === sourceGroup.cellIds.length && members.size === sources.length &&
    members.size === memberIds.size && sourceGroup.cellIds.every(id => members.has(id)),
    'INVALID_GROUP', '复制的分组格子与原分组成员不一致。');
  const ordered = sourceGroup.cellIds.map(id => members.get(id)!);
  const usedIds = new Set([...cells.map(cell => cell.id), ...groups.map(group => group.id), ...memberIds, sourceGroup.id]);

  return (makeId: () => string, center: Point, assignPrefix: (source: string) => string): { copiedCells: BoothCell[]; group: MapTemplateGroup } => {
    const placed = centerMapCells(ordered, center);
    const copyIds = new Set<string>();
    const copiedCells = placed.map(cell => ({ ...cell, prefix: assignPrefix(cell.prefix), id: copyId(copyIds, makeId, usedIds) }));
    const group = { ...sourceGroup, id: copyId(copyIds, makeId, usedIds), cellIds: copiedCells.map(cell => cell.id) };
    for (const id of copyIds) usedIds.add(id);
    return { copiedCells, group };
  };
}

const clockwiseSplit = {
  vertical: { direction: 'horizontal', invert: false },
  horizontal: { direction: 'vertical', invert: true },
  diagonal: { direction: 'anti-diagonal', invert: true },
  'anti-diagonal': { direction: 'diagonal', invert: false },
} as const;

/** Rotate rendered dimensions and the physical a/b regions around the cell center. */
export function rotateMapBoothCellClockwise(cell: BoothCell, canvas: Size): BoothCell {
  const aspect = canvas.width / canvas.height;
  assertDomain(Number.isFinite(aspect) && canvas.width > 0 && canvas.height > 0, 'INVALID_GEOMETRY', '画布尺寸无效。');
  const { x, y, width, height } = cell.geometry;
  const geometry = centeredGeometry({ width: height / aspect, height: width * aspect }, { x: x + width / 2, y: y + height / 2 });
  if (cell.split === 'single') return { ...cell, geometry };

  const { splitDirection, splitReversed, ...rest } = cell;
  assertDomain(splitDirection, 'INVALID_SPLIT', '双格型必须明确选择分割方向。');
  const { direction, invert } = clockwiseSplit[splitDirection];
  const reversed = invert ? !splitReversed : splitReversed;
  return { ...rest, geometry, splitDirection: direction, ...(reversed ? { splitReversed: true } : {}) };
}
