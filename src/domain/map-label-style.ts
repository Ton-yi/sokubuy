import { boothLabelPoint } from './booths.ts';
import type { BoothHitArea, BoothUnit, NumberingRule, Rect } from './types.ts';

export const mapLabelDisplayModes = ['auto', 'merged', 'split'] as const;
export type MapLabelDisplayMode = typeof mapLabelDisplayModes[number];

export interface MapLabelStyle {
  readonly showPrefix: boolean;
  readonly fontScale: number;
  readonly mode: MapLabelDisplayMode;
  readonly splitZoom: number;
}

export type MapCellLabelStyle = Partial<Omit<MapLabelStyle, 'splitZoom'>>;

export const mapLabelFontScaleMin = .5;
export const mapLabelFontScaleMax = 2;
export const mapLabelSplitZoomMin = .25;
export const mapLabelSplitZoomMax = 4;

export const defaultMapLabelStyle: MapLabelStyle = Object.freeze({
  showPrefix: true,
  fontScale: 1,
  mode: 'auto',
  splitZoom: 2,
});

function inRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && value >= min && value <= max;
}

export function validMapCellLabelStyle(value: unknown): value is MapCellLabelStyle {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.entries(value).every(([key, setting]) => {
    if (key === 'showPrefix') return typeof setting === 'boolean';
    if (key === 'fontScale') return inRange(setting, mapLabelFontScaleMin, mapLabelFontScaleMax);
    if (key === 'mode') return mapLabelDisplayModes.some(mode => mode === setting);
    return false;
  });
}

export function validMapLabelStyle(value: unknown): value is MapLabelStyle {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { splitZoom, ...display } = value as Partial<MapLabelStyle>;
  return Object.keys(display).length === 3 && validMapCellLabelStyle(display)
    && inRange(splitZoom, mapLabelSplitZoomMin, mapLabelSplitZoomMax);
}

export interface MapBoothLabel {
  readonly key: string;
  readonly code: string;
  /** All unit codes represented by a merged split-cell label, so priority checks match either half. */
  readonly codes?: readonly string[];
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly fontSize: number;
}

interface AutoLabelPair {
  readonly cellId: string;
  readonly merged: MapBoothLabel;
  readonly separated: readonly MapBoothLabel[];
  readonly minPixelsPerUnit: number;
}

export interface MapBoothLabelLayout {
  readonly fixed: readonly MapBoothLabel[];
  /** Sorted by the screen scale required to display both labels legibly. */
  readonly auto: readonly AutoLabelPair[];
}

type CanvasSize = Pick<Rect, 'width' | 'height'>;
const labelPadding = .07;
const labelHeightEm = .9;
const readableLabelPixels = 10;
const splitHysteresis = .9;

const wideGlyph = /[\u3040-\u30ff\u3005\u3006\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u{20000}-\u{323af}\uac00-\ud7a3\u3131-\u3163\u1100-\u11ff]/u;
function estimatedWidthEm(text: string) {
  let width = 0;
  for (const letter of text) {
    if (letter === '·' || letter === '・') width += .42;
    else if (wideGlyph.test(letter)) width += 1.05;
    else if ('MWm'.includes(letter)) width += 1.08;
    else if (letter === 'w') width += .95;
    else if ('GOQ'.includes(letter)) width += .8;
    else if ('Iilj'.includes(letter)) width += .38;
    else if (letter === '-') width += .46;
    else width += .68;
  }
  return width;
}

function labelFor(unit: BoothUnit, area: BoothHitArea, text: string, key: string, canvas: CanvasSize, fontScale: number, centerInHalf = false): MapBoothLabel {
  const { width, height } = canvas;
  const left = area.x * width, top = area.y * height;
  const boxWidth = area.width * width, boxHeight = area.height * height;
  const widthEm = estimatedWidthEm(text);
  let x = left + boxWidth / 2, y = top + boxHeight / 2;
  const innerSpace = 1 - 2 * labelPadding;
  // Keep all settings effective while approaching the geometry limit at the largest size.
  const sizeFraction = fontScale <= 1 ? .78 * fontScale : .78 + .22 * (fontScale - 1);
  let fontSize = sizeFraction * innerSpace * Math.min(boxWidth / widthEm, boxHeight / labelHeightEm);
  if (area.diagonal) {
    const { direction, part } = area.diagonal;
    const diagonalEm = widthEm / boxWidth + labelHeightEm / boxHeight;
    if (centerInHalf) {
      // The centroid is one third of the way from each edge. Bound the text box by the split seam.
      const point = boothLabelPoint(area);
      return { key, code: unit.code, text, x: point.x * width, y: point.y * height,
        fontSize: sizeFraction * (2 / 3 - 2 * labelPadding) / diagonalEm };
    }
    const diagonalSpace = innerSpace - .07;
    fontSize = sizeFraction * diagonalSpace / diagonalEm;
    const spare = (diagonalSpace - fontSize * diagonalEm) / 3;
    // Distances from the triangle's right-angle corner keep the full text box inside its own region.
    const insetX = labelPadding + fontSize * widthEm / (2 * boxWidth) + spare;
    const insetY = labelPadding + fontSize * labelHeightEm / (2 * boxHeight) + spare;
    const fromRight = direction === 'diagonal' ? part === 1 : part === 0;
    const fromBottom = part === 0;
    x = left + boxWidth * (fromRight ? 1 - insetX : insetX);
    y = top + boxHeight * (fromBottom ? 1 - insetY : insetY);
  }
  return { key, code: unit.code, text, x, y, fontSize };
}

function unionBounds(first: Rect, second: Rect): Rect {
  const x = Math.min(first.x, second.x), y = Math.min(first.y, second.y);
  return { x, y, width: Math.max(first.x + first.width, second.x + second.width) - x,
    height: Math.max(first.y + first.height, second.y + second.height) - y };
}

export function layoutMapBoothLabels(
  units: readonly BoothUnit[],
  numbering: NumberingRule,
  canvas: CanvasSize,
  template: MapLabelStyle,
  cellLabelStyles?: Readonly<Record<string, MapCellLabelStyle>>,
  showPrefixOverride?: boolean,
): MapBoothLabelLayout {
  const byCell = new Map<string, BoothUnit[]>();
  for (const unit of units) {
    const siblings = byCell.get(unit.cellId);
    if (siblings) siblings.push(unit);
    else byCell.set(unit.cellId, [unit]);
  }

  const fixed: MapBoothLabel[] = [], auto: AutoLabelPair[] = [];
  for (const [cellId, siblings] of byCell) {
    const style = cellLabelStyles?.[cellId];
    const showPrefix = showPrefixOverride ?? style?.showPrefix ?? template.showPrefix;
    const fontScale = style?.fontScale ?? template.fontScale;
    const mode = style?.mode ?? template.mode;
    const unitText = (unit: BoothUnit) => showPrefix
      ? unit.code
      : String(unit.number).padStart(numbering.numberWidth, '0') + unit.suffix;
    siblings.sort((a, b) => a.number - b.number);
    const [first, second] = siblings;
    const suffixPair = siblings.length === 2 && first.prefix === second.prefix && first.number === second.number
      && ((first.suffix === 'a' && second.suffix === 'b') || (first.suffix === 'b' && second.suffix === 'a'));
    const incrementPair = siblings.length === 2 && first.prefix === second.prefix && first.suffix === '' && second.suffix === ''
      && first.number + 1 === second.number;
    const separated = siblings.map(unit => labelFor(unit, unit.hitArea, unitText(unit), unit.id, canvas, fontScale, incrementPair));
    if (mode === 'split' || !(suffixPair || incrementPair)) {
      fixed.push(...separated);
      continue;
    }

    const text = incrementPair ? `${unitText(first)}·${String(second.number).padStart(numbering.numberWidth, '0')}` : unitText(first).slice(0, -1);
    const merged: MapBoothLabel = {
      ...labelFor(first, unionBounds(first.hitArea, second.hitArea), text, `${cellId}:merged`, canvas, fontScale),
      codes: [first.code, second.code],
    };
    if (mode === 'merged') fixed.push(merged);
    else auto.push({ cellId, merged, separated, minPixelsPerUnit: readableLabelPixels / Math.min(...separated.map(label => label.fontSize)) });
  }
  auto.sort((a, b) => a.minPixelsPerUnit - b.minPixelsPerUnit);
  return { fixed, auto };
}

function readablePairCount(pairs: readonly AutoLabelPair[], pixelsPerUnit: number) {
  let low = 0, high = pairs.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (pairs[middle].minPixelsPerUnit <= pixelsPerUnit) low = middle + 1;
    else high = middle;
  }
  return low;
}

export function countSplitBoothLabels(pairs: readonly AutoLabelPair[], previousCount: number, zoom: number, splitZoom: number, pixelsPerUnit: number) {
  if (zoom < splitZoom * splitHysteresis || pairs.length === 0) return 0;
  // On the way out of split view, allow a small band below both entry thresholds.
  const retained = Math.min(previousCount, readablePairCount(pairs, pixelsPerUnit / splitHysteresis));
  if (zoom < splitZoom) return retained;
  return Math.max(retained, readablePairCount(pairs, pixelsPerUnit));
}
