import { assertDomain, DomainError, frozenCopy, integer, nonempty, timestamp } from './common.ts';
import type { BoothCell, BoothCodeContext, BoothHitArea, BoothUnit, EventMapSnapshot, MapTemplateDraft, NumberingRule, PublishedMapTemplate, Rect } from './types.ts';

const normalize = (text: string): string => text.normalize('NFKC').replace(/[\u2010-\u2015\u2212\uFE63\uFF0D]/g, '-').replace(/\s/gu, '');
function ruleValid(rule: NumberingRule): void {
  assertDomain(rule.format === 'hyphenated' || rule.format === 'compact', 'INVALID_NUMBERING', '不支持的编号拼接规则。');
  integer(rule.numberWidth, '编号补零位数', 1);
  assertDomain(rule.numberWidth <= 8, 'INVALID_NUMBERING', '编号补零位数最多为 8。');
}
function prefixValid(prefix: string): string {
  const value = normalize(nonempty(prefix, '摊位前缀'));
  assertDomain(/^[A-Za-z\u3041-\u3096\u30A1-\u30FA\u30FC]+$/u.test(value), 'INVALID_PREFIX', '前缀只支持大小写英文字母、平假名和片假名。');
  return value;
}
function suffixValid(suffix: string): string {
  const value = normalize(suffix);
  assertDomain(/^[a-z]?$/.test(value), 'INVALID_SUFFIX', '后缀必须为空或一个小写英文字母。');
  return value;
}
export function buildBoothCode(parts: { prefix: string; number: number; suffix?: string }, rule: NumberingRule): string {
  ruleValid(rule);
  const prefix = prefixValid(parts.prefix), suffix = suffixValid(parts.suffix ?? '');
  integer(parts.number, '摊位数字');
  return `${prefix}${rule.format === 'hyphenated' ? '-' : ''}${String(parts.number).padStart(rule.numberWidth, '0')}${suffix}`;
}
/** Normalizes only within an explicit prefix/suffix/format. Case and kana type remain distinct. */
export function normalizeBoothCode(input: string, context: BoothCodeContext): string {
  ruleValid(context);
  const prefix = prefixValid(context.prefix), suffix = suffixValid(context.suffix ?? '');
  const value = normalize(nonempty(input, '摊位号'));
  const stem = `${prefix}${context.format === 'hyphenated' ? '-' : ''}`;
  assertDomain(value.startsWith(stem) && (!suffix || value.endsWith(suffix)), 'BOOTH_CODE_MISMATCH', '摊位号不符合当前前缀、后缀或拼接规则。');
  const digits = value.slice(stem.length, suffix ? -suffix.length : undefined);
  assertDomain(/^\d+$/.test(digits), 'BOOTH_CODE_MISMATCH', '摊位数字不符合当前上下文。');
  const number = integer(Number(digits), '摊位数字');
  const canonicalDigits = String(number).padStart(context.numberWidth, '0');
  assertDomain(digits === String(number) || digits === canonicalDigits, 'BOOTH_CODE_MISMATCH', '补零方式不符合当前编号规则。');
  return buildBoothCode({ prefix, number, suffix }, context);
}
function validateRect(rect: Rect): void {
  const values = [rect.x, rect.y, rect.width, rect.height];
  assertDomain(values.every(Number.isFinite) && rect.x >= 0 && rect.y >= 0 && rect.width > 0 && rect.height > 0 && rect.x + rect.width <= 1 + 1e-9 && rect.y + rect.height <= 1 + 1e-9, 'INVALID_GEOMETRY', '摊位坐标必须是归一化画布内的有效矩形。');
}
function overlaps(a: Rect, b: Rect): boolean {
  return Math.max(a.x, b.x) < Math.min(a.x + a.width, b.x + b.width) - 1e-9 && Math.max(a.y, b.y) < Math.min(a.y + a.height, b.y + b.height) - 1e-9;
}

function cellHitAreas(cell: BoothCell): BoothHitArea[] {
  const bounds = cell.geometry;
  assertDomain(cell.splitReversed === undefined || typeof cell.splitReversed === 'boolean', 'INVALID_SPLIT', '双格型的 a／b 位置设置无效。');
  if (cell.split === 'single') return [{ ...bounds }];

  let areas: BoothHitArea[];
  const direction = cell.splitDirection;
  if (direction === 'vertical') {
    const width = bounds.width / 2;
    areas = [{ ...bounds, width }, { ...bounds, x: bounds.x + width, width }];
  } else if (direction === 'horizontal') {
    const height = bounds.height / 2;
    areas = [{ ...bounds, height }, { ...bounds, y: bounds.y + height, height }];
  } else {
    assertDomain(direction === 'diagonal' || direction === 'anti-diagonal', 'INVALID_SPLIT', '双格型必须明确选择分割方向。');
    areas = [
      { ...bounds, diagonal: { direction, part: 0 } },
      { ...bounds, diagonal: { direction, part: 1 } },
    ];
  }
  return cell.splitReversed ? areas.reverse() : areas;
}

type Point = { x: number; y: number };

export function boothHitPolygon(area: BoothHitArea): readonly [Point, Point, Point] | undefined {
  if (!area.diagonal) return undefined;
  const { x, y, width, height } = area;
  const topLeft = { x, y }, topRight = { x: x + width, y };
  const bottomLeft = { x, y: y + height }, bottomRight = { x: x + width, y: y + height };
  const first = area.diagonal.part === 0;
  if (area.diagonal.direction === 'diagonal') {
    return first ? [topLeft, bottomRight, bottomLeft] : [topLeft, topRight, bottomRight];
  }
  return first ? [topRight, bottomRight, bottomLeft] : [topLeft, topRight, bottomLeft];
}

export function boothLabelPoint(area: BoothHitArea): Point {
  const polygon = boothHitPolygon(area);
  if (!polygon) return { x: area.x + area.width / 2, y: area.y + area.height / 2 };
  const [first, second, third] = polygon;
  return { x: (first.x + second.x + third.x) / 3, y: (first.y + second.y + third.y) / 3 };
}

export function generateBoothUnits(cells: readonly BoothCell[], rule: NumberingRule): readonly BoothUnit[] {
  ruleValid(rule);
  const units: BoothUnit[] = [], ids = new Set<string>(), codes = new Set<string>();
  cells.forEach((cell, index) => {
    nonempty(cell.id, '格子 ID'); validateRect(cell.geometry);
    assertDomain(!ids.has(cell.id), 'DUPLICATE_CELL', '格子 ID 重复。'); ids.add(cell.id);
    assertDomain(!cells.slice(0, index).some(other => overlaps(cell.geometry, other.geometry)), 'OVERLAPPING_CELLS', '摊位格子不能重叠。');
    assertDomain(cell.split === 'single' || cell.split === 'double', 'INVALID_SPLIT', '摊位分割类型无效。');
    cellHitAreas(cell).forEach((hitArea, part) => {
      const suffix = cell.split === 'single' ? '' : part === 0 ? 'a' : 'b';
      const code = buildBoothCode({ prefix: cell.prefix, number: cell.number, suffix }, rule);
      assertDomain(!codes.has(code), 'DUPLICATE_BOOTH_CODE', `摊位号重复：${code}`); codes.add(code);
      units.push({ id: `${cell.id}:${suffix || 'single'}`, cellId: cell.id, prefix: prefixValid(cell.prefix), number: cell.number, suffix, code, hitArea });
    });
  });
  return frozenCopy(units);
}
export function publishTemplate(draft: MapTemplateDraft, options: { versionId: string; publishedAt: string }): PublishedMapTemplate {
  nonempty(draft.id, '模板 ID'); nonempty(draft.name, '模板名称'); nonempty(draft.hallId, '展厅 ID');
  nonempty(options.versionId, '版本 ID'); integer(draft.revision, '模板修订', 1); timestamp(options.publishedAt);
  assertDomain(draft.cells.length > 0, 'EMPTY_TEMPLATE', '模板至少需要一个摊位格子。');
  return frozenCopy({ ...draft, ...options, kind: 'published' as const, units: generateBoothUnits(draft.cells, draft.numbering) });
}
export function createEventMapSnapshot(template: PublishedMapTemplate, options: { id: string; eventId: string; createdAt: string }): EventMapSnapshot {
  nonempty(options.id, '活动地图 ID'); nonempty(options.eventId, '活动 ID'); timestamp(options.createdAt);
  assertDomain(template.kind === 'published', 'UNPUBLISHED_TEMPLATE', '活动地图只能使用已发布模板。');
  const overrides = template.cells.flatMap(cell => cell.labelStyle ? [[cell.id, cell.labelStyle] as const] : []);
  return frozenCopy({ ...options, hallId: template.hallId, templateId: template.id, templateVersionId: template.versionId, name: template.name, numbering: template.numbering, units: template.units,
    ...(template.zoomRule ? { zoomRule: template.zoomRule } : {}),
    ...(template.labelStyle ? { labelStyle: template.labelStyle } : {}),
    ...(overrides.length ? { cellLabelStyles: Object.fromEntries(overrides) } : {}) });
}
export function findBooth(map: EventMapSnapshot, input: string, context: { eventMapId: string; hallId: string; prefix: string; suffix?: string }): BoothUnit | undefined {
  assertDomain(map.id === context.eventMapId && map.hallId === context.hallId, 'MAP_SCOPE_MISMATCH', '必须使用本活动地图和展厅上下文匹配摊位。');
  const code = normalizeBoothCode(input, { ...map.numbering, prefix: context.prefix, suffix: context.suffix });
  return map.units.find(unit => unit.code === code);
}
/** For imports that supply a complete label inside an already scoped event map. */
export function matchBoothLabel(map: EventMapSnapshot, input: string): BoothUnit | undefined {
  const parts = /^([A-Za-zぁ-ゖァ-ヺー]+)-?\d+([a-z]?)$/u.exec(normalize(input));
  if (!parts) return undefined;
  try {
    return findBooth(map, input, { eventMapId: map.id, hallId: map.hallId, prefix: parts[1], suffix: parts[2] });
  } catch (error) {
    if (error instanceof DomainError && (error.code === 'BOOTH_CODE_MISMATCH' || error.code === 'INVALID_INTEGER')) return undefined;
    throw error;
  }
}
/** A diagonal seam belongs to physical part 1, regardless of the assigned suffix. */
function containsBoothPoint(area: BoothHitArea, point: Point): boolean {
  const { x, y, width, height, diagonal } = area;
  if (point.x < x || point.y < y || point.x >= x + width || point.y >= y + height) return false;
  if (!diagonal) return true;
  const relativeX = (point.x - x) / width, relativeY = (point.y - y) / height;
  const first = diagonal.direction === 'diagonal' ? relativeY > relativeX : relativeX + relativeY > 1;
  return first === (diagonal.part === 0);
}

/** All regions use half-open right/bottom bounds and a single owner for each split seam. */
export function hitTestBooth(map: EventMapSnapshot, point: Point): BoothUnit | undefined {
  assertDomain(Number.isFinite(point.x) && Number.isFinite(point.y), 'INVALID_GEOMETRY', '点击坐标无效。');
  return map.units.find(unit => containsBoothPoint(unit.hitArea, point));
}
