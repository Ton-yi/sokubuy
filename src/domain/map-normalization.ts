import { assertDomain } from './common.ts';
import { cellShapes, type CellShape } from './map-batch.ts';
import { duplicateMapBoothCodes } from './map-groups.ts';
import { validateMapTemplateFile, type MapTemplateFile } from './map-template-file.ts';
import type { BoothCell, Rect } from './types.ts';

export type MapNormalization = { readonly width?: number; readonly height?: number; readonly shape?: CellShape };
export type MapNormalizationInputs = { readonly width: string; readonly height: string; readonly shape: CellShape | '' };

/** Blank fields deliberately leave that property unchanged; an entered invalid value is never ignored. */
export function mapNormalizationFromInputs(inputs: MapNormalizationInputs): MapNormalization {
  function dimension(input: string, label: string): number | undefined {
    const text = input.normalize('NFKC').trim().replace(',', '.');
    if (!text) return undefined;
    const percent = Number(text);
    assertDomain(/^(?:\d+(?:\.\d*)?|\.\d+)$/u.test(text) && Number.isFinite(percent) && percent > 0 && percent <= 100,
      'INVALID_NORMALIZATION', `${label}须大于 0%，且不超过 100%；留空则不统一。`);
    return percent / 100;
  }
  assertDomain(inputs.shape === '' || Object.hasOwn(cellShapes, inputs.shape),
    'INVALID_NORMALIZATION', '请选择有效的格子类型。');
  return {
    width: dimension(inputs.width, '宽度'),
    height: dimension(inputs.height, '高度'),
    shape: inputs.shape || undefined,
  };
}

function overlaps(a: Rect, b: Rect): boolean {
  return Math.max(a.x, b.x) < Math.min(a.x + a.width, b.x + b.width) - 1e-9 &&
    Math.max(a.y, b.y) < Math.min(a.y + a.height, b.y + b.height) - 1e-9;
}

/** Only enabled dimensions may move their corresponding position back inside the artboard. */
export function planMapNormalization(value: MapTemplateFile, changes: MapNormalization) {
  for (const [field, dimension] of [['宽度', changes.width], ['高度', changes.height]] as const) {
    assertDomain(dimension === undefined || (Number.isFinite(dimension) && dimension > 0 && dimension <= 1),
      'INVALID_NORMALIZATION', `${field}须大于 0%，且不超过 100%。`);
  }
  assertDomain(changes.shape === undefined || Object.hasOwn(cellShapes, changes.shape),
    'INVALID_NORMALIZATION', '请选择有效的格子类型。');
  let changed = 0;
  let adjusted = 0;
  const cells = value.cells.map(cell => {
    const geometry = {
      ...cell.geometry,
      width: changes.width ?? cell.geometry.width,
      height: changes.height ?? cell.geometry.height,
      x: changes.width === undefined ? cell.geometry.x : Math.min(cell.geometry.x, 1 - changes.width),
      y: changes.height === undefined ? cell.geometry.y : Math.min(cell.geometry.y, 1 - changes.height),
    };
    let next: BoothCell = { ...cell, geometry };
    if (changes.shape !== undefined) {
      const { split: _split, splitDirection: _direction, splitReversed: _reverse, ...rest } = next;
      const { label: _label, ...shape } = cellShapes[changes.shape];
      next = { ...rest, ...shape };
    }
    // Draft conflicts between valid cells are previewed separately, rather than discarded.
    validateMapTemplateFile({ ...value, cells: [next], groups: undefined });
    const cellChanged = next.geometry.x !== cell.geometry.x || next.geometry.y !== cell.geometry.y ||
      next.geometry.width !== cell.geometry.width || next.geometry.height !== cell.geometry.height ||
      next.split !== cell.split || next.splitDirection !== cell.splitDirection || next.splitReversed !== cell.splitReversed;
    if (cellChanged) changed += 1;
    if (geometry.x !== cell.geometry.x || geometry.y !== cell.geometry.y) adjusted += 1;
    return cellChanged ? next : cell;
  });
  const file = { ...value, cells };
  let overlapPairCount = 0;
  const overlapping = new Set<string>();
  for (let index = 0; index < cells.length; index += 1) {
    for (let previous = 0; previous < index; previous += 1) {
      if (!overlaps(cells[index].geometry, cells[previous].geometry)) continue;
      overlapPairCount += 1;
      overlapping.add(cells[index].id);
      overlapping.add(cells[previous].id);
    }
  }
  const duplicateCodes = duplicateMapBoothCodes(cells, value.numbering).map(duplicate => duplicate.code);
  let saveBlockReason = '';
  try { validateMapTemplateFile(file); }
  catch (cause) { saveBlockReason = cause instanceof Error ? cause.message : '地图需要修正后才能保存。'; }
  return { file, changed, adjusted, overlapPairCount, overlappingCellIds: [...overlapping], duplicateCodes, saveBlockReason };
}
