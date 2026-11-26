import { occupiedBoothNumbers } from './booths.ts';
import { DomainError } from './common.ts';
import { MAX_TEMPLATE_CELLS } from './map-batch.ts';
import { prepareMapBoothGroupCopy } from './map-cell-transforms.ts';
import { mapGroupBounds } from './map-groups.ts';
import { normalizeMapPrefix, stepMapPrefix } from './map-order.ts';
import { mapPatternFillSteps } from './map-pattern-fill.ts';
import { analyzeMapGroupPatternGeometry, isMapPatternRectOnCanvas, mapPatternRectsOverlap, type MapPatternGeometry, type MapPatternIssue } from './map-pattern.ts';
import type { MapTemplateGroup } from './map-template-file.ts';
import type { BoothCell, NumberingRule, Rect } from './types.ts';

type SplitRule = Pick<NumberingRule, 'splitNumbering'>;
type GroupLayout = { readonly group: MapTemplateGroup; readonly cells: readonly BoothCell[]; readonly bounds: Rect };
export type MapGroupPattern = MapPatternGeometry & {
  readonly layouts: readonly GroupLayout[];
  readonly prefixes: readonly string[];
  readonly prefixStep: 1 | -1;
};
export type MapGroupPatternAnalysis = { readonly pattern: MapGroupPattern | null; readonly issue: MapPatternIssue | null };

type MapGroupPatternFillInput = {
  readonly cells: readonly BoothCell[];
  readonly groups: readonly MapTemplateGroup[];
  readonly selectedGroupIds: readonly string[];
  readonly delta: Pick<Rect, 'x' | 'y'>;
  /** Called once for each generated cell or group, with one index sequence. */
  readonly makeId: (index: number) => string;
  readonly max?: number;
  readonly numbering?: SplitRule;
};

export type MapGroupPatternFill = {
  readonly cells: BoothCell[];
  readonly groups: MapTemplateGroup[];
  stop?: { reason: 'prefix-in-use'; prefix: string } | { reason: 'prefix-boundary' };
};

function groupLayout(group: MapTemplateGroup, byId: ReadonlyMap<string, BoothCell>): GroupLayout | null {
  const cells = group.cellIds.flatMap(id => {
    const cell = byId.get(id);
    return cell ? [cell] : [];
  });
  const bounds = mapGroupBounds(cells, group.cellIds);
  return bounds ? { group, cells, bounds } : null;
}

function analyzeGroupLayouts(groups: readonly MapTemplateGroup[], selectedGroupIds: readonly string[], byId: ReadonlyMap<string, BoothCell>, numbering?: SplitRule): MapGroupPatternAnalysis {
  const fail = (issue: MapPatternIssue): MapGroupPatternAnalysis => ({ pattern: null, issue });
  if (selectedGroupIds.length < 3) return fail('too-few');
  const ids = new Set(selectedGroupIds);
  const selected = groups.filter(group => ids.has(group.id));
  if (ids.size !== selectedGroupIds.length || selected.length !== ids.size || new Set(selected.map(group => group.id)).size !== ids.size) return fail('identity');

  const layouts: GroupLayout[] = [], memberIds = new Set<string>();
  for (const group of selected) {
    const layout = groupLayout(group, byId);
    if (!layout || layout.cells.length < 2 || layout.cells.length !== group.cellIds.length) return fail('identity');
    for (const cell of layout.cells) {
      if (memberIds.has(cell.id)) return fail('identity');
      if (!isMapPatternRectOnCanvas(cell.geometry)) return fail('bounds');
      memberIds.add(cell.id);
    }
    layouts.push(layout);
  }

  // Near-aligned columns may have small x variation, so sort on the wider span.
  const xs = layouts.map(layout => layout.bounds.x), ys = layouts.map(layout => layout.bounds.y);
  const axis = Math.max(...xs) - Math.min(...xs) >= Math.max(...ys) - Math.min(...ys) ? 'x' : 'y';
  layouts.sort((a, b) => a.bounds[axis] - b.bounds[axis]);
  const geometry = analyzeMapGroupPatternGeometry(layouts.map(layout => layout.bounds));
  if (!geometry.pattern) return { pattern: null, issue: geometry.issue };
  const prefixes: string[] = [];
  for (const layout of layouts) {
    const prefix = normalizeMapPrefix(layout.cells[0].prefix);
    if (!prefix || layout.cells.some(cell => normalizeMapPrefix(cell.prefix) !== prefix)) return fail('prefix');
    // Group fill advances prefixes and preserves every source number within each copy.
    if (numbering?.splitNumbering === 'increment') {
      const occupied = layout.cells.flatMap(cell => occupiedBoothNumbers(cell, numbering));
      if (new Set(occupied).size !== occupied.length || !occupied.every(Number.isSafeInteger)) return fail('numbering');
    }
    prefixes.push(prefix);
  }
  const prefixStep = stepMapPrefix(prefixes[0], 1) === prefixes[1] ? 1 : -1;
  if (!prefixes.slice(1).every((prefix, index) => stepMapPrefix(prefixes[index], prefixStep) === prefix)) return fail('prefix');
  return { pattern: { ...geometry.pattern, layouts, prefixes, prefixStep }, issue: null };
}

export function analyzeMapGroupPattern(cells: readonly BoothCell[], groups: readonly MapTemplateGroup[], selectedGroupIds: readonly string[], numbering?: SplitRule): MapGroupPatternAnalysis {
  const byId = new Map(cells.map(cell => [cell.id, cell]));
  return byId.size === cells.length ? analyzeGroupLayouts(groups, selectedGroupIds, byId, numbering) : { pattern: null, issue: 'identity' };
}

/** Extend complete independent groups from the selected row or column's drag-facing edge. */
export function planMapGroupPatternFill({ cells, groups, selectedGroupIds, delta, makeId, numbering, max = 200 }: MapGroupPatternFillInput): MapGroupPatternFill {
  const result: MapGroupPatternFill = { cells: [], groups: [] };
  if (![delta.x, delta.y, max].every(Number.isFinite)) return result;
  const byId = new Map(cells.map(cell => [cell.id, cell]));
  if (byId.size !== cells.length) return result;
  const { pattern } = analyzeGroupLayouts(groups, selectedGroupIds, byId, numbering);
  if (!pattern) return result;

  const axis = pattern.axis === 'horizontal' ? 'x' : 'y';
  const direction = Math.sign(delta[axis]);
  const edgeIndex = direction < 0 ? 0 : pattern.layouts.length - 1;
  const edge = pattern.layouts[edgeIndex];
  const step = pattern.gap + (axis === 'x' ? edge.bounds.width : edge.bounds.height);
  const capacity = Math.floor((MAX_TEMPLATE_CELLS - cells.length) / edge.cells.length);
  const count = mapPatternFillSteps(delta[axis], step, pattern.tolerance, Math.min(max, capacity));
  if (!count) return result;

  const lane = axis === 'x' ? { x: 0, y: pattern.alignment, width: 1, height: edge.bounds.height }
    : { x: pattern.alignment, y: 0, width: edge.bounds.width, height: 1 };
  const occupied: Rect[] = [], groupedIds = new Set<string>();
  for (const group of groups) {
    const layout = groupLayout(group, byId);
    if (!layout) continue;
    if (mapPatternRectsOverlap(layout.bounds, lane)) occupied.push(layout.bounds);
    for (const cell of layout.cells) groupedIds.add(cell.id);
  }
  for (const cell of cells) {
    if (!groupedIds.has(cell.id) && mapPatternRectsOverlap(cell.geometry, lane)) occupied.push(cell.geometry);
  }

  const copyGroup = prepareMapBoothGroupCopy(cells, groups, edge.cells, edge.group);
  const usedPrefixes = new Set(cells.map(cell => normalizeMapPrefix(cell.prefix)));
  const prefixDirection = direction < 0 ? (pattern.prefixStep === 1 ? -1 : 1) : pattern.prefixStep;
  let prefix = pattern.prefixes[edgeIndex];
  let identityIndex = 0;
  for (let index = 1; index <= count; index += 1) {
    const bounds = { ...edge.bounds, [axis]: edge.bounds[axis] + direction * step * index,
      [axis === 'x' ? 'y' : 'x']: pattern.alignment };
    if (!isMapPatternRectOnCanvas(bounds) || occupied.some(rect => mapPatternRectsOverlap(rect, bounds))) break;
    const next = stepMapPrefix(prefix, prefixDirection);
    if (next === undefined) { result.stop = { reason: 'prefix-boundary' }; break; }
    if (usedPrefixes.has(next)) { result.stop = { reason: 'prefix-in-use', prefix: next }; break; }
    try {
      const { copiedCells, group } = copyGroup(() => makeId(identityIndex++),
        { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }, () => next);
      result.cells.push(...copiedCells);
      result.groups.push(group);
      occupied.push(bounds);
      prefix = next;
    } catch (failure) {
      if (!(failure instanceof DomainError)) throw failure;
      break;
    }
  }
  return result;
}
