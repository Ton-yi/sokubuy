import { assertDomain, DomainError, frozenCopy, integer, nonempty, timestamp } from './common.ts';
import type { BoothCell, BoothCodeContext, BoothHitArea, BoothUnit, EventMapSnapshot, MapTemplateDraft, NumberingRule, PublishedMapTemplate, Rect, SplitNumbering } from './types.ts';

// The contiguous ranges include Extensions C–F and I, and Extensions G–H.
const han = '\u3005\u3006\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u{20000}-\u{2A6DF}\u{2A700}-\u{2EE5F}\u{2F800}-\u{2FA1F}\u{30000}-\u{323AF}';
const hangul = '\u3131-\u3163\uAC00-\uD7A3';
const hangulRun = hangul + '\u1100-\u11FF';
export const BOOTH_PREFIX_CHAR_CLASS = 'A-Za-z\u3041-\u3096\u30A1-\u30FA\u30FC' + han + hangul;
export const BOOTH_PREFIX_PATTERN = new RegExp('^[' + BOOTH_PREFIX_CHAR_CLASS + ']+$', 'u');
const legacyPrefixPattern = /^[A-Za-zぁ-ゖァ-ヺー]+$/u;
const boothLabelPattern = new RegExp('^([' + BOOTH_PREFIX_CHAR_CLASS + ']+)-?[0-9]+([a-z]?)$', 'u');
const normalizationRuns = new RegExp('([' + han + ']+)|([' + hangulRun + ']+)|[^' + han + hangulRun + ']+', 'gu');
const halfwidthJamo = new Map<string, string>();
let compatibilityCode = 0x3131;
for (const [start, end] of [[0xffa1, 0xffbe], [0xffc2, 0xffc7], [0xffca, 0xffcf], [0xffd2, 0xffd7], [0xffda, 0xffdc]]) {
  for (let code = start; code <= end; code += 1) {
    halfwidthJamo.set(String.fromCodePoint(code), String.fromCodePoint(compatibilityCode++));
  }
}

export function normalizeBoothText(text: string): string {
  const mapped = text.replace(/[\uFFA1-\uFFDC]/gu, letter => halfwidthJamo.get(letter) ?? letter);
  return mapped.replace(normalizationRuns, (run, hanLetters, hangulLetters) =>
    hanLetters ? run : run.normalize(hangulLetters ? 'NFC' : 'NFKC'));
}
export function normalizeBoothPrefix(prefix: string): string {
  return normalizeBoothText(prefix).replace(/\s/gu, '');
}
export function normalizeBoothCodeInput(code: string): string {
  return normalizeBoothPrefix(code).replace(/[\u2010-\u2015\u2212\uFE63\uFF0D]/gu, '-');
}

export interface FormatBoothCodeDisplayOptions {
  prefix?: string;
}

// Keep in sync with BOOTH_PREFIX_CHAR_CLASS. Supplementary Han characters take two UTF-16 units.
function isBoothPrefixCodePoint(cp: number): boolean {
  if (cp < 128) return (cp >= 65 && cp <= 90) || (cp >= 97 && cp <= 122);
  return (cp >= 0x3041 && cp <= 0x3096) || (cp >= 0x30a1 && cp <= 0x30fa) || cp === 0x30fc
    || cp === 0x3005 || cp === 0x3006 || (cp >= 0x3400 && cp <= 0x4dbf)
    || (cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0xf900 && cp <= 0xfaff)
    || (cp >= 0x20000 && cp <= 0x2a6df) || (cp >= 0x2a700 && cp <= 0x2ee5f)
    || (cp >= 0x2f800 && cp <= 0x2fa1f) || (cp >= 0x30000 && cp <= 0x323af)
    || (cp >= 0x3131 && cp <= 0x3163) || (cp >= 0xac00 && cp <= 0xd7a3);
}

/** Change only prefix/number boundaries. A partial match leaves the entire label intact. */
export function formatBoothCodeForDisplay(
  boothCode: string, mapBoothHyphenated: boolean, options?: FormatBoothCodeDisplayOptions,
): string {
  let i = 0, copied = 0;
  let result = '';
  while (i < boothCode.length) {
    const start = i;
    while (i < boothCode.length) {
      const cp = boothCode.codePointAt(i)!;
      if (!isBoothPrefixCodePoint(cp)) break;
      i += cp > 0xffff ? 2 : 1;
    }
    // Only a joined number can omit the prefix (A01·02).
    if (start === 0 && (!i || (options?.prefix && boothCode.slice(0, i) !== options.prefix))) return boothCode;
    if (i > start) {
      const hasHyphen = boothCode[i] === '-';
      if (hasHyphen !== mapBoothHyphenated) {
        result += boothCode.slice(copied, i) + (mapBoothHyphenated ? '-' : '');
        copied = hasHyphen ? i + 1 : i;
      }
      if (hasHyphen) i++;
    }
    const digits = i;
    while (boothCode.charCodeAt(i) >= 48 && boothCode.charCodeAt(i) <= 57) i++;
    if (digits === i) return boothCode;
    const suffix = boothCode.charCodeAt(i);
    if (suffix >= 97 && suffix <= 122) {
      i++;
      if (suffix === 97 && boothCode[i] === 'b') i++;
    }
    if (i === boothCode.length) break;
    if (!'+.·・/,、&-'.includes(boothCode[i]) || i + 1 === boothCode.length) return boothCode;
    i++;
    if (boothCode[i - 2] === 'a' && boothCode[i] === 'b' && i + 1 === boothCode.length) break;
  }
  return copied ? result + boothCode.slice(copied) : boothCode;
}

export function canonicalBoothCodeLookupKey(boothCode: string): string {
  return formatBoothCodeForDisplay(normalizeBoothCodeInput(boothCode), false);
}

/** Only fold suffixes at input boundaries. Prefixes, including a repeated prefix, are case-sensitive. */
export function normalizeTolerantBoothCodeInput(code: string): string {
  return normalizeBoothCodeInput(code)
    .replace(/(\d)[aA]([+.·・/,、&-](?:[^\d]*\d+)?)?[bB]$/u, '$1a$2b')
    .replace(/\d[A-Z]$/u, tail => tail.toLowerCase());
}
export function isValidBoothPrefix(prefix: string, maxLegacyLength = 16): boolean {
  const value = normalizeBoothPrefix(prefix);
  const maxLength = legacyPrefixPattern.test(value) ? maxLegacyLength : 16;
  return [...value].length <= maxLength && BOOTH_PREFIX_PATTERN.test(value);
}
type SplitRule = Pick<NumberingRule, 'splitNumbering'>;
export function resolvedSplitNumbering(numbering?: SplitRule): SplitNumbering {
  return numbering?.splitNumbering ?? 'suffix';
}
export function cellBoothSpan(cell: Pick<BoothCell, 'split'>, numbering?: SplitRule): 1 | 2 {
  return cell.split === 'double' && resolvedSplitNumbering(numbering) === 'increment' ? 2 : 1;
}
export function occupiedBoothNumbers(cell: Pick<BoothCell, 'number' | 'split'>, numbering?: SplitRule): readonly number[] {
  return cellBoothSpan(cell, numbering) === 2 ? [cell.number, cell.number + 1] : [cell.number];
}
function ruleValid(rule: NumberingRule): void {
  assertDomain(rule.format === 'hyphenated' || rule.format === 'compact', 'INVALID_NUMBERING', '不支持的编号拼接规则。');
  assertDomain(rule.splitNumbering === undefined || rule.splitNumbering === 'suffix' || rule.splitNumbering === 'increment',
    'INVALID_NUMBERING', '双格编号方式无效。');
  integer(rule.numberWidth, '编号补零位数', 1);
  assertDomain(rule.numberWidth <= 8, 'INVALID_NUMBERING', '编号补零位数最多为 8。');
}
function prefixValid(prefix: string): string {
  const value = normalizeBoothPrefix(nonempty(prefix, '摊位前缀'));
  // Early templates accepted longer Latin and kana prefixes. They must remain editable and publishable.
  assertDomain([...value].length <= 16 || legacyPrefixPattern.test(value), 'INVALID_PREFIX', '含汉字或韩文的前缀最多支持 16 字。');
  assertDomain(BOOTH_PREFIX_PATTERN.test(value), 'INVALID_PREFIX', '前缀支持英文字母、平假名、片假名、汉字和韩文。');
  return value;
}
function suffixValid(suffix: string): string {
  const value = normalizeBoothCodeInput(suffix);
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
  const value = normalizeBoothCodeInput(nonempty(input, '摊位号'));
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

/**
 * Adaptive sweep-line overlap check (O(N log N + K)) with exact parity to pairwise `overlaps(a, b)`.
 * Sweeps along the axis with smaller total span so both tall columns and wide strips exit early.
 */
function assertNoOverlappingCells(cells: readonly BoothCell[]): void {
  const count = cells.length;
  if (count <= 1) return;
  let sumWidth = 0;
  let sumHeight = 0;
  for (let i = 0; i < count; i += 1) {
    sumWidth += cells[i].geometry.width;
    sumHeight += cells[i].geometry.height;
  }
  const sweepX = sumWidth <= sumHeight;
  const order = Array.from({ length: count }, (_, index) => index);
  order.sort((ia, ib) => {
    const a = cells[ia].geometry;
    const b = cells[ib].geometry;
    const diff = sweepX ? a.x - b.x : a.y - b.y;
    return diff !== 0 ? diff : ia - ib;
  });
  for (let i = 0; i < count - 1; i += 1) {
    const a = cells[order[i]].geometry;
    const limit = (sweepX ? a.x + a.width : a.y + a.height) - 1e-9;
    for (let j = i + 1; j < count; j += 1) {
      const b = cells[order[j]].geometry;
      if ((sweepX ? b.x : b.y) >= limit) break;
      assertDomain(!overlaps(a, b), 'OVERLAPPING_CELLS', '摊位格子不能重叠。');
    }
  }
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
  for (const cell of cells) {
    nonempty(cell.id, '格子 ID');
    validateRect(cell.geometry);
    assertDomain(!ids.has(cell.id), 'DUPLICATE_CELL', '格子 ID 重复。');
    ids.add(cell.id);
  }
  assertNoOverlappingCells(cells);
  for (const cell of cells) {
    assertDomain(cell.split === 'single' || cell.split === 'double', 'INVALID_SPLIT', '摊位分割类型无效。');
    const increment = cellBoothSpan(cell, rule) === 2;
    const prefix = prefixValid(cell.prefix);
    cellHitAreas(cell).forEach((hitArea, part) => {
      const suffix = cell.split === 'single' || increment ? '' : part === 0 ? 'a' : 'b';
      const number = increment ? cell.number + part : cell.number;
      const code = buildBoothCode({ prefix, number, suffix }, rule);
      assertDomain(!codes.has(code), 'DUPLICATE_BOOTH_CODE', `摊位号重复：${code}`); codes.add(code);
      const partId = increment ? String(part + 1) : suffix || 'single';
      units.push({ id: `${cell.id}:${partId}`, cellId: cell.id, prefix, number, suffix, code, hitArea });
    });
  }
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
  const normalized = normalizeTolerantBoothCodeInput(input);
  const parts = boothLabelPattern.exec(normalized);
  if (!parts) return undefined;
  try {
    return findBooth(map, normalized, { eventMapId: map.id, hallId: map.hallId, prefix: parts[1], suffix: parts[2] });
  } catch (error) {
    if (error instanceof DomainError && (error.code === 'BOOTH_CODE_MISMATCH' || error.code === 'INVALID_INTEGER' || error.code === 'INVALID_PREFIX')) return undefined;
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

const SPATIAL_GRID_DIM = 64;
const SPATIAL_INDEX_THRESHOLD = 64;
const spatialGrids = new WeakMap<readonly BoothUnit[], Array<BoothUnit[] | undefined>>();

function clampGridCell(value: number): number {
  const index = Math.floor(value * SPATIAL_GRID_DIM);
  return index < 0 ? 0 : index >= SPATIAL_GRID_DIM ? SPATIAL_GRID_DIM - 1 : index;
}

function spatialGridForUnits(units: readonly BoothUnit[]): Array<BoothUnit[] | undefined> {
  let grid = spatialGrids.get(units);
  if (grid) return grid;
  grid = new Array<BoothUnit[] | undefined>(SPATIAL_GRID_DIM * SPATIAL_GRID_DIM);
  for (let i = 0; i < units.length; i++) {
    const unit = units[i];
    const { x, y, width, height } = unit.hitArea;
    const minCol = clampGridCell(x);
    const maxCol = clampGridCell(Math.max(x, x + width - 1e-12));
    const minRow = clampGridCell(y);
    const maxRow = clampGridCell(Math.max(y, y + height - 1e-12));
    for (let row = minRow; row <= maxRow; row++) {
      const rowOffset = row * SPATIAL_GRID_DIM;
      for (let col = minCol; col <= maxCol; col++) {
        const idx = rowOffset + col;
        let bucket = grid[idx];
        if (!bucket) {
          bucket = [];
          grid[idx] = bucket;
        }
        bucket.push(unit);
      }
    }
  }
  spatialGrids.set(units, grid);
  return grid;
}

/** The camera and point hit tests share one spatial index per immutable map snapshot. */
export function boothUnitsInBounds(units: readonly BoothUnit[], bounds: Rect): readonly BoothUnit[] {
  if (bounds.width <= 0 || bounds.height <= 0) return [];
  const right = bounds.x + bounds.width, bottom = bounds.y + bounds.height;
  if (bounds.x <= 0 && bounds.y <= 0 && right >= 1 && bottom >= 1) return units;
  const grid = spatialGridForUnits(units);
  const result = new Set<BoothUnit>();
  const lastRow = clampGridCell(bottom), lastCol = clampGridCell(right);
  for (let row = clampGridCell(bounds.y); row <= lastRow; row++) {
    for (let col = clampGridCell(bounds.x); col <= lastCol; col++) {
      const bucket = grid[row * SPATIAL_GRID_DIM + col];
      if (!bucket) continue;
      for (const unit of bucket) {
        const a = unit.hitArea;
        if (a.x >= right || a.x + a.width <= bounds.x || a.y >= bottom || a.y + a.height <= bounds.y) continue;
        if (a.diagonal) {
          // The two triangles share a bounding box. Reflect the x-axis for the opposite seam,
          // then check the viewport corner furthest into this half against y = x.
          const forward = a.diagonal.direction === 'diagonal';
          if (a.diagonal.part === 0) {
            const left = forward ? bounds.x - a.x : a.x + a.width - right;
            if ((bottom - a.y) / a.height <= left / a.width) continue;
          } else {
            const far = forward ? right - a.x : a.x + a.width - bounds.x;
            if ((bounds.y - a.y) / a.height >= far / a.width) continue;
          }
        }
        result.add(unit);
      }
    }
  }
  return [...result];
}

/** All regions use half-open right/bottom bounds and a single owner for each split seam. */
export function hitTestBooth(map: EventMapSnapshot, point: Point): BoothUnit | undefined {
  assertDomain(Number.isFinite(point.x) && Number.isFinite(point.y), 'INVALID_GEOMETRY', '点击坐标无效。');
  if (point.x < 0 || point.y < 0 || point.x > 1 + 1e-9 || point.y > 1 + 1e-9) return undefined;
  if (map.units.length <= SPATIAL_INDEX_THRESHOLD) {
    return map.units.find(unit => containsBoothPoint(unit.hitArea, point));
  }
  const grid = spatialGridForUnits(map.units);
  const bucket = grid[clampGridCell(point.y) * SPATIAL_GRID_DIM + clampGridCell(point.x)];
  if (!bucket) return undefined;
  for (let i = 0; i < bucket.length; i++) {
    if (containsBoothPoint(bucket[i].hitArea, point)) return bucket[i];
  }
  return undefined;
}
