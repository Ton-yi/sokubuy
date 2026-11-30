import { generateBoothUnits } from './booths.ts';
import { assertDomain, DomainError } from './common.ts';
import { validMapCellLabelStyle, validMapLabelStyle } from './map-label-style.ts';
import { validMapZoomRule } from './map-zoom-rule.ts';
import type { MapTemplateDraft } from './types.ts';

export const MAP_IMAGE_MAX_LONG_EDGE = 12_288;
export const MAP_IMAGE_MAX_EDGE = 16_384;
export const MAP_IMAGE_MAX_PIXELS = 128 * 1024 * 1024;

export const MAP_TEMPLATE_FILE_FORMAT = 'stallrun.map-template.v1';
export type MapTemplateBackground = {
  readonly name: string; readonly width: number; readonly height: number; readonly opacity: number;
};
export type MapTemplateGroup = {
  readonly id: string; readonly name: string; readonly cellIds: readonly string[];
};
export type MapTemplateFile = Pick<MapTemplateDraft, 'name' | 'numbering' | 'cells' | 'zoomRule' | 'labelStyle'> & {
  readonly format: typeof MAP_TEMPLATE_FILE_FORMAT;
  readonly background?: MapTemplateBackground;
  readonly groups?: readonly MapTemplateGroup[];
};

const INVALID_FILE = 'INVALID_MAP_TEMPLATE_FILE';

function readObject(value: unknown, keys: readonly string[], label: string): Record<string, unknown> {
  assertDomain(typeof value === 'object' && value !== null && !Array.isArray(value), INVALID_FILE, `${label}须为 JSON 对象。`);
  const unknown = Object.keys(value).find(key => !keys.includes(key));
  assertDomain(unknown === undefined, INVALID_FILE, `${label}包含未识别字段「${unknown}」。`);
  return value as Record<string, unknown>;
}

function validateText(value: unknown, limit: number, label: string): void {
  assertDomain(typeof value === 'string' && value.trim().length > 0 && [...value].length <= limit &&
    !/[\u0000-\u001f\u007f]/u.test(value), INVALID_FILE, `${label}须为 1 至 ${limit} 字，不能包含控制字符。`);
}

export function validMapImageSize(width: unknown, height: unknown): boolean {
  return typeof width === 'number' && typeof height === 'number' && Number.isSafeInteger(width) && Number.isSafeInteger(height) &&
    width > 0 && height > 0 && width <= MAP_IMAGE_MAX_EDGE && height <= MAP_IMAGE_MAX_EDGE && width * height <= MAP_IMAGE_MAX_PIXELS;
}

export function validateMapTemplateFile(value: unknown): asserts value is MapTemplateFile {
  const document = readObject(value, ['format', 'name', 'numbering', 'cells', 'background', 'groups', 'zoomRule', 'labelStyle'], '地图模板');
  assertDomain(document.format === MAP_TEMPLATE_FILE_FORMAT, INVALID_FILE, '请选择ソクバイ的地图模板 JSON 文件。');
  validateText(document.name, 200, '模板名称');
  assertDomain(document.zoomRule === undefined || validMapZoomRule(document.zoomRule), INVALID_FILE, '默认放大规则无效。');
  assertDomain(document.labelStyle === undefined || validMapLabelStyle(document.labelStyle), INVALID_FILE, '模板的编号显示设置无效。');

  if (document.background !== undefined) {
    const background = readObject(document.background, ['name', 'width', 'height', 'opacity'], '底图信息');
    validateText(background.name, 200, '底图名称');
    assertDomain(validMapImageSize(background.width, background.height), INVALID_FILE, '底图尺寸无效或超过支持范围。');
    assertDomain(typeof background.opacity === 'number' && background.opacity >= 0 && background.opacity <= 1,
      INVALID_FILE, '底图透明度须为 0 至 1 的数字。');
  }

  const rule = readObject(document.numbering, ['format', 'numberWidth', 'splitNumbering'], '编号规则');
  assertDomain(typeof rule.numberWidth === 'number', INVALID_FILE, '编号补零位数须为数字。');
  assertDomain(Array.isArray(document.cells), INVALID_FILE, '摊位格子须为 JSON 数组。');
  for (const [index, row] of document.cells.entries()) {
    const label = `第 ${index + 1} 个格子`;
    const cell = readObject(row, ['id', 'prefix', 'number', 'split', 'splitDirection', 'splitReversed', 'geometry', 'labelStyle'], label);
    validateText(cell.id, 100, `${label} ID`);
    assertDomain(typeof cell.prefix === 'string' && typeof cell.number === 'number', INVALID_FILE, `${label}须填写前缀和数字编号。`);
    assertDomain(cell.split !== 'single' || cell.splitDirection === undefined, INVALID_FILE, `${label}为单格，无须填写分割方向。`);
    assertDomain(cell.splitReversed === undefined || (cell.split === 'double' && typeof cell.splitReversed === 'boolean'),
      INVALID_FILE, `${label}的双格顺序无效。`);
    assertDomain(cell.labelStyle === undefined || validMapCellLabelStyle(cell.labelStyle), INVALID_FILE, `${label}的编号显示设置无效。`);
    const { x, y, width, height } = readObject(cell.geometry, ['x', 'y', 'width', 'height'], `${label}坐标`);
    assertDomain([x, y, width, height].every(n => typeof n === 'number' && n >= 0 && n <= 1),
      INVALID_FILE, `${label}的坐标及尺寸须为 0 至 1 的数字。`);
  }
  const { cells, numbering } = document as MapTemplateFile;
  const units = generateBoothUnits(cells, numbering);
  assertDomain(units.every(({ code }) => [...code].length <= 80), INVALID_FILE, '摊位编号不能超过 80 字。');
  if (document.groups !== undefined) {
    assertDomain(Array.isArray(document.groups), INVALID_FILE, '组合须为 JSON 数组。');
    const cellIds = new Set(cells.map(cell => cell.id));
    const groupIds = new Set<string>();
    const groupedCells = new Set<string>();
    for (const [index, row] of document.groups.entries()) {
      const label = `第 ${index + 1} 个组合`;
      const group = readObject(row, ['id', 'name', 'cellIds'], label);
      validateText(group.id, 100, `${label} ID`);
      validateText(group.name, 200, `${label}名称`);
      const id = group.id as string;
      assertDomain(!groupIds.has(id), INVALID_FILE, '组合 ID 不能重复。');
      groupIds.add(id);
      assertDomain(Array.isArray(group.cellIds) && group.cellIds.length >= 2, INVALID_FILE, `${label}至少须包含两个不同格子。`);
      for (const cellId of group.cellIds) {
        assertDomain(typeof cellId === 'string' && cellIds.has(cellId), INVALID_FILE, `${label}包含不存在的格子。`);
        assertDomain(!groupedCells.has(cellId), INVALID_FILE, '每个格子只能在一个组合中出现一次。');
        groupedCells.add(cellId);
      }
    }
  }
}

export function parseMapTemplateFile(text: string): MapTemplateFile {
  let value: unknown;
  try {
    value = JSON.parse(text.replace(/^\uFEFF/u, ''));
  } catch {
    throw new DomainError(INVALID_FILE, '无法读取地图模板 JSON，请检查文件格式。');
  }
  validateMapTemplateFile(value);
  return value;
}

export function serializeMapTemplateFile(value: MapTemplateFile): string {
  validateMapTemplateFile(value);
  const { name, numbering, cells, background, groups, zoomRule, labelStyle } = value;
  const portable = {
    format: MAP_TEMPLATE_FILE_FORMAT,
    name,
    numbering: { format: numbering.format, numberWidth: numbering.numberWidth,
      ...(numbering.splitNumbering === 'increment' ? { splitNumbering: 'increment' } : {}) },
    cells: cells.map(({ id, prefix, number, split, splitDirection, splitReversed, labelStyle: style, geometry: { x, y, width, height } }) => ({
      id, prefix, number, split, splitDirection, splitReversed, geometry: { x, y, width, height },
      labelStyle: style && { showPrefix: style.showPrefix, fontScale: style.fontScale, mode: style.mode },
    })),
    background: background && { name: background.name, width: background.width, height: background.height, opacity: background.opacity },
    groups: groups?.map(({ id, name, cellIds }) => ({ id, name, cellIds: [...cellIds] })),
    zoomRule: zoomRule && { mode: zoomRule.mode, percent: zoomRule.percent },
    labelStyle: labelStyle && { showPrefix: labelStyle.showPrefix, fontScale: labelStyle.fontScale, mode: labelStyle.mode, splitZoom: labelStyle.splitZoom },
  };
  return JSON.stringify(portable, null, 2) + '\n';
}
