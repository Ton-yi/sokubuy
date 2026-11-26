import { cellBoothSpan, generateBoothUnits } from './booths.ts';
import { assertDomain, integer } from './common.ts';
import { compareMapBoothCells, normalizeMapPrefix } from './map-order.ts';
import { validateMapTemplateFile, type MapTemplateFile } from './map-template-file.ts';
import type { BoothCell, BoothUnit, Rect, SplitNumbering } from './types.ts';

export const cellShapes = {
  single: { label: '单格', split: 'single' },
  vertical: { label: '横向 · 左 a，右 b', split: 'double', splitDirection: 'vertical' },
  'vertical-reversed': { label: '横向 · 右 a，左 b', split: 'double', splitDirection: 'vertical', splitReversed: true },
  horizontal: { label: '纵向 · 上 a，下 b', split: 'double', splitDirection: 'horizontal' },
  'horizontal-reversed': { label: '纵向 · 下 a，上 b', split: 'double', splitDirection: 'horizontal', splitReversed: true },
  diagonal: { label: '斜向 · 左下 a，右上 b', split: 'double', splitDirection: 'diagonal' },
  'diagonal-reversed': { label: '斜向 · 右上 a，左下 b', split: 'double', splitDirection: 'diagonal', splitReversed: true },
  'anti-diagonal': { label: '反转斜向 · 右下 a，左上 b', split: 'double', splitDirection: 'anti-diagonal' },
  'anti-diagonal-reversed': { label: '反转斜向 · 左上 a，右下 b', split: 'double', splitDirection: 'anti-diagonal', splitReversed: true },
} as const;

export type CellShape = keyof typeof cellShapes;
export function cellShapeLabel(shape: CellShape, splitNumbering?: SplitNumbering): string {
  const label = cellShapes[shape].label;
  return splitNumbering === 'increment' ? label.replace('a', '1').replace('b', '2') : label;
}
export type MatrixOrder = 'rows' | 'columns' | 'snake-rows' | 'snake-columns';
export const MAX_BOOTH_MATRIX_CELLS = 500;
export const MAX_TEMPLATE_CELLS = 5000;

export type BoothMatrix = Rect & {
  rows: number; columns: number; gapX: number; gapY: number;
  prefix: string; startNumber: number; shape: CellShape; order: MatrixOrder;
};

type BatchPlan = {
  value: MapTemplateFile;
  previewCells: readonly BoothCell[];
  previewUnits: readonly BoothUnit[];
};

function completePlan(value: MapTemplateFile, previewCells: readonly BoothCell[]): BatchPlan {
  validateMapTemplateFile(value);
  return { value, previewCells, previewUnits: generateBoothUnits(previewCells, value.numbering) };
}

export function previewBoothMatrix(
  value: MapTemplateFile, options: BoothMatrix, makeId: (index: number) => string,
): BatchPlan {
  const { x, y, width, height, rows, columns, gapX, gapY, prefix, startNumber, shape, order } = options;
  integer(rows, '行数', 1);
  integer(columns, '列数', 1);
  integer(startNumber, '起始编号');
  const count = rows * columns;
  assertDomain(count <= MAX_BOOTH_MATRIX_CELLS, 'MATRIX_SIZE', `每批最多生成 ${MAX_BOOTH_MATRIX_CELLS} 个格子。`);
  assertDomain(value.cells.length + count <= MAX_TEMPLATE_CELLS, 'MATRIX_SIZE', `每张地图最多可容纳 ${MAX_TEMPLATE_CELLS} 个格子。`);
  const step = cellBoothSpan(cellShapes[shape], value.numbering);
  assertDomain(Number.isSafeInteger(startNumber + (count * step - 1)), 'INVALID_INTEGER', '末尾编号超过可保存范围。');
  assertDomain([x, y, width, height, gapX, gapY].every(Number.isFinite) && x >= 0 && y >= 0 && width > 0 && height > 0 &&
    gapX >= 0 && gapX <= 1 && gapY >= 0 && gapY <= 1, 'INVALID_MATRIX_GEOMETRY', '起点须大于等于 0，格子宽高须大于 0，间距须在 0% 到 100% 之间。');
  assertDomain(x + columns * width + (columns - 1) * gapX <= 1 + 1e-9 && y + rows * height + (rows - 1) * gapY <= 1 + 1e-9,
    'INVALID_MATRIX_GEOMETRY', '矩阵超出底图边界，请调整起点、格子尺寸或间距。');

  const byRows = order === 'rows' || order === 'snake-rows';
  const snake = order === 'snake-rows' || order === 'snake-columns';
  const bandSize = byRows ? columns : rows;
  const { label: _label, ...split } = cellShapes[shape];
  const previewCells = Array.from({ length: count }, (_, index): BoothCell => {
    const band = Math.floor(index / bandSize), offset = index % bandSize;
    const position = snake && band % 2 === 1 ? bandSize - 1 - offset : offset;
    const column = byRows ? position : band, row = byRows ? band : position;
    return { id: makeId(index), prefix: prefix.trim(), number: startNumber + index * step, ...split,
      geometry: { x: x + column * (width + gapX), y: y + row * (height + gapY), width, height } };
  });
  return { value: { ...value, cells: [...value.cells, ...previewCells] }, previewCells, previewUnits: generateBoothUnits(previewCells, value.numbering) };
}

export function planBoothMatrix(value: MapTemplateFile, options: BoothMatrix, makeId: (index: number) => string): BatchPlan {
  const plan = previewBoothMatrix(value, options, makeId);
  validateMapTemplateFile(plan.value);
  return plan;
}

export function planBoothEdits(value: MapTemplateFile, selection: readonly string[], changes: {
  prefix?: string; startNumber?: number; shape?: CellShape;
}): BatchPlan {
  const { prefix, startNumber, shape } = changes;
  assertDomain(prefix !== undefined || startNumber !== undefined || shape !== undefined, 'EMPTY_CELL_EDITS', '请选择至少一项要修改的设置。');
  const selected = new Set(selection);
  const originals = value.cells.filter(cell => selected.has(cell.id));
  assertDomain(originals.length > 0 && originals.length === selected.size, 'EMPTY_CELL_EDITS', '请选取要修改的摊位格子。');
  let nextNumber = startNumber;
  if (nextNumber !== undefined) integer(nextNumber, '起始编号');
  // Legacy templates number by physical reading order. Increment mode follows existing booth order.
  originals.sort(value.numbering.splitNumbering === 'increment' ? compareMapBoothCells
    : (a, b) => a.geometry.y - b.geometry.y || a.geometry.x - b.geometry.x);
  const previewCells = originals.map((cell): BoothCell => {
    const number = nextNumber ?? cell.number;
    if (nextNumber !== undefined) {
      const span = cellBoothSpan(shape === undefined ? cell : cellShapes[shape], value.numbering);
      assertDomain(Number.isSafeInteger(number + (span - 1)), 'INVALID_INTEGER', '末尾编号超过可保存范围。');
      nextNumber += span;
    }
    const updated = { ...cell, prefix: prefix?.trim() ?? cell.prefix, number };
    if (shape === undefined) return updated;
    const { split: _oldSplit, splitDirection: _oldDirection, splitReversed: _oldReverse, ...rest } = updated;
    const { label: _label, ...split } = cellShapes[shape];
    return { ...rest, ...split };
  });
  const byId = new Map(previewCells.map(cell => [cell.id, cell]));
  return completePlan({ ...value, cells: value.cells.map(cell => byId.get(cell.id) ?? cell) }, previewCells);
}

export function planBoothNumberReverse(value: MapTemplateFile, selection: readonly string[]): BatchPlan {
  const selected = new Set(selection);
  const originals = value.cells.filter(cell => selected.has(cell.id));
  assertDomain(originals.length >= 2 && originals.length === selected.size,
    'EMPTY_CELL_EDITS', '请选择至少两个要倒转序号的摊位格子。');

  const byPrefix = new Map<string, BoothCell[]>();
  for (const cell of originals) {
    const prefix = normalizeMapPrefix(cell.prefix);
    const group = byPrefix.get(prefix) ?? [];
    group.push(cell);
    byPrefix.set(prefix, group);
  }

  const changed = new Map<string, BoothCell>();
  for (const group of byPrefix.values()) {
    group.sort(compareMapBoothCells);
    group.forEach((cell, index) => {
      const number = group[group.length - 1 - index].number;
      if (cell.number !== number) changed.set(cell.id, { ...cell, number });
    });
  }
  if (!changed.size) return { value, previewCells: [], previewUnits: [] };
  return completePlan({ ...value, cells: value.cells.map(cell => changed.get(cell.id) ?? cell) }, [...changed.values()]);
}
