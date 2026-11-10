import { assertDomain } from './common.ts';
import { validateMapTemplateFile, type MapTemplateFile } from './map-template-file.ts';
import type { Rect } from './types.ts';

function overlaps(a: Rect, b: Rect): boolean {
  return Math.max(a.x, b.x) < Math.min(a.x + a.width, b.x + b.width) - 1e-9 &&
    Math.max(a.y, b.y) < Math.min(a.y + a.height, b.y + b.height) - 1e-9;
}

/** Changes only explicitly supplied dimensions of members. Positions and identities never move. */
export function planMapGroupDimensions(value: MapTemplateFile, groupId: string, dimensions: { readonly width?: number; readonly height?: number }) {
  for (const [field, dimension] of [['宽度', dimensions.width], ['高度', dimensions.height]] as const) {
    assertDomain(dimension === undefined || (Number.isFinite(dimension) && dimension > 0 && dimension <= 1),
      'INVALID_NORMALIZATION', `${field}须大于 0%，且不超过 100%；留空则不统一。`);
  }
  const group = value.groups?.find(item => item.id === groupId);
  assertDomain(group && new Set(group.cellIds).size >= 2, 'MISSING_GROUP', '分组不存在或少于两个格子。');
  const ids = new Set(group.cellIds);
  const members = value.cells.filter(cell => ids.has(cell.id));
  assertDomain(members.length === ids.size, 'MISSING_GROUP', '分组包含已删除的格子，请重新选择分组。');
  for (const member of members) validateMapTemplateFile({ ...value, cells: [member], groups: undefined });
  const changedIds = new Set<string>();
  const cells = value.cells.map(cell => {
    if (!ids.has(cell.id)) return cell;
    const width = dimensions.width ?? cell.geometry.width, height = dimensions.height ?? cell.geometry.height;
    if (cell.geometry.width === width && cell.geometry.height === height) return cell;
    changedIds.add(cell.id);
    return { ...cell, geometry: { ...cell.geometry, width, height } };
  });
  const outOfBoundsCellIds = cells.filter(cell => changedIds.has(cell.id) &&
    (cell.geometry.x + cell.geometry.width > 1 + 1e-9 || cell.geometry.y + cell.geometry.height > 1 + 1e-9)).map(cell => cell.id);
  const overlappingCellIds = new Set<string>();
  let overlapPairCount = 0;
  for (let index = 0; index < cells.length; index += 1) {
    for (let previous = 0; previous < index; previous += 1) {
      // Unrelated pre-existing draft conflicts do not change this dimensional operation.
      if ((!changedIds.has(cells[index].id) && !changedIds.has(cells[previous].id)) || !overlaps(cells[index].geometry, cells[previous].geometry)) continue;
      overlapPairCount += 1;
      overlappingCellIds.add(cells[index].id); overlappingCellIds.add(cells[previous].id);
    }
  }
  const blockedReason = outOfBoundsCellIds.length
    ? `${outOfBoundsCellIds.length} 个格子会超出画布，请先调整位置或使用较小的尺寸。`
    : overlapPairCount ? `规格化后会有 ${overlapPairCount} 对格子重叠，请先调整间距或使用较小的尺寸。` : '';
  return { file: changedIds.size ? { ...value, cells } : value, group, changed: changedIds.size,
    memberCount: members.length, outOfBoundsCellIds, overlapPairCount, overlappingCellIds: [...overlappingCellIds], blockedReason };
}

/** Copies only the reference cell's width and height. Positions and identities never move. */
export function planMapGroupNormalization(value: MapTemplateFile, groupId: string, referenceCellId: string) {
  const group = value.groups?.find(item => item.id === groupId);
  assertDomain(group && new Set(group.cellIds).size >= 2, 'MISSING_GROUP', '分组不存在或少于两个格子。');
  const reference = value.cells.find(cell => cell.id === referenceCellId && group.cellIds.includes(cell.id));
  assertDomain(reference, 'MISSING_GROUP_REFERENCE', '基准格子不在该分组中，请重新选择。');
  return { ...planMapGroupDimensions(value, groupId, reference.geometry), reference };
}
