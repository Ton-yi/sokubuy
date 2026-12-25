/**
 * Stage 3 deterministic compiler: turns detected geometry + AI Vision block labels
 * (with safe editable placeholder fallbacks) into a validated `stallrun.map-template.v1` object.
 */
import {
  MAP_TEMPLATE_FILE_FORMAT,
  validateMapTemplateFile,
  type MapTemplateBackground,
  type MapTemplateFile,
  type MapTemplateGroup,
} from '../domain/map-template-file.ts';
import type { BoothCell } from '../domain/types.ts';
import type { MapGeometryDetectionResult } from './map-ai-geometry.ts';

type SplitDirection = NonNullable<BoothCell['splitDirection']>;

export type MapAiStartCorner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

export type MapAiNumberingFlow =
  | 'snake'
  | 'parallel-down'
  | 'parallel-up'
  | 'clockwise'
  | 'counterclockwise'
  | 'left-to-right'
  | 'right-to-left'
  | 'top-to-bottom'
  | 'bottom-to-top';

export type MapAiVisionBlockLabel = {
  id: string;
  prefix: string;
  startNumber?: number;
  startCorner?: MapAiStartCorner;
  flow?: MapAiNumberingFlow;
  split?: 'single' | 'double';
  splitReversed?: boolean;
  confidence?: 'high' | 'medium';
};

export type MapAiBlockDraft = {
  id: string;
  kind: 'island' | 'wall';
  prefix: string;
  startNumber: number;
  rows: number;
  cols: 1 | 2;
  orientation: 'vertical' | 'horizontal';
  startCorner: MapAiStartCorner;
  flow: MapAiNumberingFlow;
  split: 'single' | 'double';
  splitReversed: boolean;
  bboxPx: { x: number; y: number; w: number; h: number };
  centerDividerX: number | null;
  included: boolean;
  confidence: 'high' | 'medium' | 'fallback';
};

export type CompileAiDraftOptions = {
  name: string;
  background: MapTemplateBackground;
  hyphenated: boolean;
  blocks: readonly MapAiBlockDraft[];
};

const START_CORNERS: readonly MapAiStartCorner[] = ['top-left', 'top-right', 'bottom-right', 'bottom-left'];
const ALLOWED_PREFIX_CHAR_RE = /[\p{Script=Latin}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}\p{Script=Hangul}]/gu;

function alphabeticFallback(lead: string, index: number): string {
  const first = String.fromCharCode(65 + (Math.floor(index / 26) % 26));
  const second = String.fromCharCode(65 + (index % 26));
  return `${lead}${first}${second}`;
}

function sanitizePrefix(raw: string | undefined, fallback: string): string {
  const letters = (raw ?? '').normalize('NFKC').match(ALLOWED_PREFIX_CHAR_RE)?.join('') ?? '';
  return [...letters].slice(0, 16).join('') || fallback;
}

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const round6 = (value: number) => Math.round(value * 1e6) / 1e6;

function rectPxToNorm(x0: number, y0: number, x1: number, y1: number, imgW: number, imgH: number, insetPx = 0.12) {
  let ix0 = Math.max(0, x0 + insetPx), iy0 = Math.max(0, y0 + insetPx);
  let ix1 = Math.min(imgW, x1 - insetPx), iy1 = Math.min(imgH, y1 - insetPx);
  if (ix1 <= ix0) { ix0 = Math.max(0, x0); ix1 = Math.min(imgW, x1); }
  if (iy1 <= iy0) { iy0 = Math.max(0, y0); iy1 = Math.min(imgH, y1); }
  const nx = round6(clamp01(ix0 / imgW)), ny = round6(clamp01(iy0 / imgH));
  const nx1 = round6(clamp01(ix1 / imgW)), ny1 = round6(clamp01(iy1 / imgH));
  let nw = round6(Math.max(1e-5, nx1 - nx)), nh = round6(Math.max(1e-5, ny1 - ny));
  if (nx + nw > 1) nw = round6(Math.max(1e-5, 1 - nx));
  if (ny + nh > 1) nh = round6(Math.max(1e-5, 1 - ny));
  return { x: nx, y: ny, width: nw, height: nh };
}

/** Merges Stage 1 geometry detection with optional Stage 2 AI Vision labels, always filling editable fallbacks. */
export function buildInitialAiBlocks(
  detection: MapGeometryDetectionResult,
  aiLabels: readonly MapAiVisionBlockLabel[] = [],
): MapAiBlockDraft[] {
  const labelMap = new Map(aiLabels.map(item => [item.id, item]));
  const blocks: MapAiBlockDraft[] = [];

  detection.islands.forEach((isl, idx) => {
    const label = labelMap.get(isl.id);
    const fallbackPrefix = alphabeticFallback('B', idx);
    const sanitized = sanitizePrefix(label?.prefix, '');
    const hasAiPrefix = sanitized.length > 0;
    const startCorner: MapAiStartCorner = label?.startCorner ?? 'bottom-left';
    const flow: MapAiNumberingFlow = label?.flow ?? 'snake';
    const split: 'single' | 'double' = label?.split ?? 'double';
    blocks.push({
      id: isl.id, kind: 'island', prefix: hasAiPrefix ? sanitized : fallbackPrefix,
      startNumber: Math.max(1, Math.min(999, Math.floor(label?.startNumber ?? 1))),
      rows: Math.max(1, Math.min(60, isl.estRowsByPitch || isl.rawRowCount)),
      cols: isl.cols, orientation: 'vertical', startCorner, flow, split,
      splitReversed: Boolean(label?.splitReversed ?? false),
      bboxPx: { x: isl.x, y: isl.y, w: isl.w, h: isl.h }, centerDividerX: isl.centerDividerX,
      included: true, confidence: hasAiPrefix ? (label?.confidence ?? 'medium') : 'fallback',
    });
  });

  detection.wallCandidates.forEach((wc, idx) => {
    const label = labelMap.get(wc.id);
    const fallbackPrefix = alphabeticFallback('W', idx);
    const sanitized = sanitizePrefix(label?.prefix, '');
    const hasAiPrefix = sanitized.length > 0;
    const orientation: 'horizontal' | 'vertical' = wc.side === 'top' ? 'horizontal' : 'vertical';
    const defaultFlow: MapAiNumberingFlow = orientation === 'horizontal' ? 'left-to-right' : 'top-to-bottom';
    blocks.push({
      id: wc.id, kind: 'wall', prefix: hasAiPrefix ? sanitized : fallbackPrefix,
      startNumber: Math.max(1, Math.min(999, Math.floor(label?.startNumber ?? 1))),
      rows: Math.max(1, Math.min(50, wc.estCells)), cols: 1, orientation,
      startCorner: label?.startCorner ?? 'top-left', flow: label?.flow ?? defaultFlow,
      split: label?.split ?? 'double', splitReversed: Boolean(label?.splitReversed ?? false),
      bboxPx: { x: wc.x, y: wc.y, w: wc.w, h: wc.h }, centerDividerX: null,
      included: true, confidence: hasAiPrefix ? (label?.confidence ?? 'medium') : 'fallback',
    });
  });

  return blocks;
}

export function updateAiBlockPrefix(blocks: readonly MapAiBlockDraft[], id: string, prefix: string): MapAiBlockDraft[] {
  return blocks.map(block => block.id === id ? { ...block, prefix: prefix.replace(/[\u0000-\u001f\u007f]/gu, '').slice(0, 24) } : block);
}

export function updateAiBlockRows(blocks: readonly MapAiBlockDraft[], id: string, rows: number): MapAiBlockDraft[] {
  if (!Number.isFinite(rows)) return [...blocks];
  const safeRows = Math.max(1, Math.min(60, Math.round(rows)));
  return blocks.map(block => block.id === id ? { ...block, rows: safeRows } : block);
}

export function flipAiBlockDirection(blocks: readonly MapAiBlockDraft[], id: string): MapAiBlockDraft[] {
  return blocks.map(block => {
    if (block.id !== id) return block;
    if (block.kind === 'wall') {
      const nextFlow: MapAiNumberingFlow = block.orientation === 'horizontal'
        ? (block.flow === 'right-to-left' ? 'left-to-right' : 'right-to-left')
        : (block.flow === 'bottom-to-top' ? 'top-to-bottom' : 'bottom-to-top');
      return { ...block, flow: nextFlow };
    }
    const nextFlow: MapAiNumberingFlow = block.flow === 'snake'
      ? 'clockwise'
      : block.flow === 'clockwise'
        ? 'counterclockwise'
        : block.flow === 'counterclockwise'
          ? 'parallel-down'
          : block.flow === 'parallel-down'
            ? 'parallel-up'
            : 'snake';
    return { ...block, flow: nextFlow };
  });
}

export function cycleAiBlockStartCorner(blocks: readonly MapAiBlockDraft[], id: string): MapAiBlockDraft[] {
  return blocks.map(block => {
    if (block.id !== id) return block;
    const idx = START_CORNERS.indexOf(block.startCorner);
    const nextCorner = START_CORNERS[(idx + 1) % START_CORNERS.length];
    return { ...block, startCorner: nextCorner };
  });
}

export const toggleAiBlockCols = (blocks: readonly MapAiBlockDraft[], id: string): MapAiBlockDraft[] =>
  blocks.map(b => b.id === id && b.kind === 'island' ? { ...b, cols: b.cols === 2 ? 1 : 2 } : b);
export const toggleAiBlockSplit = (blocks: readonly MapAiBlockDraft[], id: string): MapAiBlockDraft[] =>
  blocks.map(b => b.id === id ? { ...b, split: b.split === 'double' ? 'single' : 'double' } : b);
export const toggleAiBlockSplitReversed = (blocks: readonly MapAiBlockDraft[], id: string): MapAiBlockDraft[] =>
  blocks.map(b => b.id === id ? { ...b, splitReversed: !b.splitReversed } : b);
export const toggleAiBlockIncluded = (blocks: readonly MapAiBlockDraft[], id: string): MapAiBlockDraft[] =>
  blocks.map(b => b.id === id ? { ...b, included: !b.included } : b);

export function countAiDraftBooths(blocks: readonly MapAiBlockDraft[]) {
  let includedBlocks = 0;
  let totalCells = 0;
  let totalBooths = 0;
  for (const block of blocks) {
    if (!block.included) continue;
    includedBlocks++;
    const cells = block.kind === 'island' ? block.rows * block.cols : block.rows;
    totalCells += cells;
    totalBooths += cells * (block.split === 'double' ? 2 : 1);
  }
  return { includedBlocks, totalCells, totalBooths };
}

type ColumnTraversal = { colIndex: 0 | 1; direction: 'up' | 'down' };

function resolveIslandTraversal(block: MapAiBlockDraft): ColumnTraversal[] {
  const startTop = block.startCorner === 'top-left' || block.startCorner === 'top-right';
  const startLeft = block.startCorner === 'top-left' || block.startCorner === 'bottom-left';
  const firstDir: 'up' | 'down' = startTop ? 'down' : 'up';
  const oppDir: 'up' | 'down' = firstDir === 'down' ? 'up' : 'down';

  if (block.cols === 1) {
    if (block.flow === 'parallel-up') return [{ colIndex: 0, direction: 'up' }];
    if (block.flow === 'parallel-down') return [{ colIndex: 0, direction: 'down' }];
    return [{ colIndex: 0, direction: firstDir }];
  }

  const firstCol: 0 | 1 = startLeft ? 0 : 1;
  const secondCol: 0 | 1 = firstCol === 0 ? 1 : 0;

  if (block.flow === 'parallel-down') return [{ colIndex: firstCol, direction: 'down' }, { colIndex: secondCol, direction: 'down' }];
  if (block.flow === 'parallel-up') return [{ colIndex: firstCol, direction: 'up' }, { colIndex: secondCol, direction: 'up' }];
  if (block.flow === 'clockwise') {
    // Clockwise around 2-column perimeter: left goes up, right goes down
    return startLeft
      ? [{ colIndex: 0, direction: 'up' }, { colIndex: 1, direction: 'down' }]
      : [{ colIndex: 1, direction: 'down' }, { colIndex: 0, direction: 'up' }];
  }
  if (block.flow === 'counterclockwise') {
    // Counter-clockwise around 2-column perimeter: left goes down, right goes up
    return startLeft
      ? [{ colIndex: 0, direction: 'down' }, { colIndex: 1, direction: 'up' }]
      : [{ colIndex: 1, direction: 'up' }, { colIndex: 0, direction: 'down' }];
  }
  // Default 'snake': first column travels away from start corner, second column reverses back
  return [{ colIndex: firstCol, direction: firstDir }, { colIndex: secondCol, direction: oppDir }];
}

/** Deterministically compiles review blocks into a strictly validated `stallrun.map-template.v1`. */
export function compileAiDraftToMapTemplate({ name, background, hyphenated, blocks }: CompileAiDraftOptions): MapTemplateFile {
  const safeName = name.replace(/[\u0000-\u001f\u007f]/gu, '').trim().slice(0, 200) || 'AI Map Draft';
  const imgW = background.width;
  const imgH = background.height;
  const cells: BoothCell[] = [];
  const groups: MapTemplateGroup[] = [];
  const usedNumbersByPrefix = new Map<string, Set<number>>();
  const usedCellIds = new Set<string>();
  const usedGroupIds = new Set<string>();

  const allocateNumber = (prefix: string, desired: number): number => {
    let used = usedNumbersByPrefix.get(prefix);
    if (!used) { used = new Set(); usedNumbersByPrefix.set(prefix, used); }
    let assigned = Math.max(1, Math.floor(desired));
    while (used.has(assigned)) assigned++;
    used.add(assigned);
    return assigned;
  };

  const allocateCellId = (blockId: string, prefix: string, num: number): string => {
    let candidate = `ai-${blockId}-${num}`;
    let suffix = 1;
    while (usedCellIds.has(candidate)) candidate = `ai-${blockId}-${num}-${suffix++}`;
    usedCellIds.add(candidate);
    return candidate.slice(0, 100);
  };

  for (let bIdx = 0; bIdx < blocks.length; bIdx++) {
    const block = blocks[bIdx];
    if (!block.included) continue;
    const prefix = sanitizePrefix(block.prefix, alphabeticFallback(block.kind === 'wall' ? 'W' : 'B', bIdx));
    const groupCellIds: string[] = [];
    let currentNum = Math.max(1, block.startNumber);
    const { x: bx, y: by, w: bw, h: bh } = block.bboxPx;

    if (block.kind === 'island') {
      const colBounds: Array<[number, number]> = block.cols === 1
        ? [[bx, bx + bw]]
        : (() => {
          const midX = block.centerDividerX !== null
            && block.centerDividerX >= bx + bw * 0.3
            && block.centerDividerX <= bx + bw * 0.7
            ? block.centerDividerX + 0.5
            : bx + bw / 2;
          return [[bx, midX], [midX, bx + bw]];
        })();
      const rowH = bh / Math.max(1, block.rows);
      const splitDirection: SplitDirection | undefined = block.split === 'double' ? 'horizontal' : undefined;

      for (const step of resolveIslandTraversal(block)) {
        const [cx0, cx1] = colBounds[step.colIndex];
        const autoReversed = block.split === 'double' && splitDirection === 'horizontal' ? step.direction === 'up' : false;
        const effectiveReversed = block.splitReversed ? !autoReversed : autoReversed;

        for (let i = 0; i < block.rows; i++) {
          const r = step.direction === 'up' ? block.rows - 1 - i : i;
          const ry0 = by + r * rowH;
          const ry1 = by + (r + 1) * rowH;
          const num = allocateNumber(prefix, currentNum);
          currentNum = num + 1;
          const cid = allocateCellId(block.id, prefix, num);
          const cell: BoothCell = {
            id: cid,
            prefix,
            number: num,
            split: block.split,
            ...(block.split === 'double' ? { splitDirection, ...(effectiveReversed ? { splitReversed: true } : {}) } : {}),
            geometry: rectPxToNorm(cx0, ry0, cx1, ry1, imgW, imgH),
          };
          cells.push(cell);
          groupCellIds.push(cid);
        }
      }
    } else {
      const count = Math.max(1, block.rows);
      const isHoriz = block.orientation === 'horizontal';
      const splitDirection: SplitDirection | undefined = block.split === 'double'
        ? (isHoriz ? 'vertical' : 'horizontal')
        : undefined;
      const reverseOrder = isHoriz ? block.flow === 'right-to-left' : block.flow === 'bottom-to-top';
      const autoReversed = block.split === 'double' ? reverseOrder : false;
      const effectiveReversed = block.splitReversed ? !autoReversed : autoReversed;

      for (let i = 0; i < count; i++) {
        const slot = reverseOrder ? count - 1 - i : i;
        const x0 = isHoriz ? bx + (slot * bw) / count : bx;
        const x1 = isHoriz ? bx + ((slot + 1) * bw) / count : bx + bw;
        const y0 = isHoriz ? by : by + (slot * bh) / count;
        const y1 = isHoriz ? by + bh : by + ((slot + 1) * bh) / count;
        const num = allocateNumber(prefix, currentNum);
        currentNum = num + 1;
        const cid = allocateCellId(block.id, prefix, num);
        const cell: BoothCell = {
          id: cid,
          prefix,
          number: num,
          split: block.split,
          ...(block.split === 'double' ? { splitDirection, ...(effectiveReversed ? { splitReversed: true } : {}) } : {}),
          geometry: rectPxToNorm(x0, y0, x1, y1, imgW, imgH),
        };
        cells.push(cell);
        groupCellIds.push(cid);
      }
    }

    if (groupCellIds.length >= 2) {
      let gid = `grp-${block.id}`;
      let s = 1;
      while (usedGroupIds.has(gid)) gid = `grp-${block.id}-${s++}`;
      usedGroupIds.add(gid);
      groups.push({ id: gid, name: `${prefix} (${block.id})`, cellIds: groupCellIds });
    }
  }

  const template: MapTemplateFile = {
    format: MAP_TEMPLATE_FILE_FORMAT,
    name: safeName,
    numbering: {
      format: hyphenated ? 'hyphenated' : 'compact',
      numberWidth: 2,
      splitNumbering: 'suffix',
    },
    cells,
    background: {
      name: background.name.replace(/[\u0000-\u001f\u007f]/gu, '').trim().slice(0, 200) || 'hall-map.png',
      width: imgW,
      height: imgH,
      opacity: clamp01(background.opacity),
    },
    ...(groups.length ? { groups } : {}),
    zoomRule: { mode: 'width', percent: 100 },
  };

  validateMapTemplateFile(template);
  return template;
}
