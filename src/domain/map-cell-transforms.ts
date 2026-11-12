import { assertDomain } from './common.ts';
import { normalizeMapPrefix } from './map-order.ts';
import type { BoothCell, Rect } from './types.ts';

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

/** Copy a single cell at the exact map point, with the next number for its prefix. */
export function pasteMapBoothCell(cells: readonly BoothCell[], source: BoothCell, id: string, center: Point): BoothCell {
  assertDomain(id.trim() && id !== source.id && !cells.some(cell => cell.id === id), 'DUPLICATE_CELL', '复制的格子需要新的 ID。');
  const prefix = normalizeMapPrefix(source.prefix);
  let highest = 0;
  for (const cell of cells) {
    if (normalizeMapPrefix(cell.prefix) === prefix) highest = Math.max(highest, cell.number);
  }
  const number = highest + 1;
  assertDomain(Number.isSafeInteger(number), 'INVALID_INTEGER', '当前前缀已达到可用编号上限。');
  return { ...source, id, number, geometry: centeredGeometry(source.geometry, center) };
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
