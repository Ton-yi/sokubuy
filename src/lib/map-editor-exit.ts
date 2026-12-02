import { BOOTH_PREFIX_PATTERN, buildBoothCode, cellBoothSpan, normalizeBoothPrefix } from '../domain/booths.ts';
import { validMapCellLabelStyle, validMapLabelStyle } from '../domain/map-label-style.ts';
import { MAP_TEMPLATE_FILE_FORMAT, validMapImageSize, validateMapTemplateFile, type MapTemplateFile } from '../domain/map-template-file.ts';
import { validMapZoomRule } from '../domain/map-zoom-rule.ts';
import type { BoothCell, Rect } from '../domain/types.ts';

export const PENDING_CELL_EDIT_ISSUE = '当前有正在编辑但尚未确认的摊位格子。';

export type MapExitCleanupMode = 'discard-changes' | 'delete-unsaved-draft';

export type MapExitConfirmDecision = {
  readonly action: 'confirm';
  readonly cleanupMode: MapExitCleanupMode;
  readonly hasValidationIssues: boolean;
  readonly hasUnsavedChanges: boolean;
  readonly hasPendingCellEdit: boolean;
  readonly isUnsavedFirstRevision: boolean;
  readonly isUnsyncedLocalDraft: boolean;
  readonly issues: readonly string[];
};

export type MapExitDecision =
  | { readonly action: 'blocked-busy' }
  | { readonly action: 'close-immediately' }
  | MapExitConfirmDecision;

export interface MapEditorExitInput {
  readonly edit: {
    readonly id: string;
    readonly revision: number;
    readonly file: MapTemplateFile;
    readonly dirty: boolean;
    readonly localOnly?: true;
  } | null;
  readonly busy: boolean;
  readonly syncing: boolean;
  readonly editingCell: boolean;
  readonly fileValidationError?: string;
}

export interface MapExitDialogCopy {
  readonly title: string;
  readonly description: string;
  readonly confirmLabel: string;
  readonly cancelLabel: string;
  readonly issueHeading: string;
  readonly tone: 'danger' | 'warn';
}

const controlCharPattern = /[\u0000-\u001f\u007f]/u;
const legacyPrefixPattern = /^[A-Za-zぁ-ゖァ-ヺー]+$/u;
const validSplitDirections = new Set(['vertical', 'horizontal', 'diagonal', 'anti-diagonal']);

function isValidText(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && [...value].length <= limit && !controlCharPattern.test(value);
}

function isValidRect(rect: unknown): rect is Rect {
  if (!rect || typeof rect !== 'object' || Array.isArray(rect)) return false;
  const { x, y, width, height } = rect as Partial<Rect>;
  if (typeof x !== 'number' || typeof y !== 'number' || typeof width !== 'number' || typeof height !== 'number') return false;
  return [x, y, width, height].every(Number.isFinite)
    && x >= 0 && y >= 0 && x <= 1 && y <= 1
    && width > 0 && height > 0 && width <= 1 && height <= 1
    && x + width <= 1 + 1e-9 && y + height <= 1 + 1e-9;
}

function rectsOverlap(a: Rect, b: Rect): boolean {
  return Math.max(a.x, b.x) < Math.min(a.x + a.width, b.x + b.width) - 1e-9
    && Math.max(a.y, b.y) < Math.min(a.y + a.height, b.y + b.height) - 1e-9;
}

function formatCellTag(cell: Partial<BoothCell> | null | undefined, index: number, numbering?: MapTemplateFile['numbering']): string {
  const fallback = `第 ${index + 1} 个格子`;
  if (!cell || typeof cell !== 'object') return fallback;
  const prefix = typeof cell.prefix === 'string' ? normalizeBoothPrefix(cell.prefix) : '';
  const numberOk = typeof cell.number === 'number' && Number.isSafeInteger(cell.number) && cell.number >= 0;
  if (!prefix || !numberOk) return fallback;
  const width = numbering && Number.isSafeInteger(numbering.numberWidth) && numbering.numberWidth >= 1 && numbering.numberWidth <= 8
    ? numbering.numberWidth : 2;
  const sep = numbering?.format === 'compact' ? '' : '-';
  return `${prefix}${sep}${String(cell.number).padStart(width, '0')}`;
}

function summarizeExamples(items: readonly string[], limit: number, unit: string): string {
  const shown = items.slice(0, limit).join('、');
  return items.length > limit ? `${shown} 等共 ${items.length} ${unit}` : shown;
}

function collectFileValidationIssues(file: MapTemplateFile | null | undefined, fallbackError = ''): string[] {
  const issues: string[] = [];
  const push = (message: string) => {
    const trimmed = message.trim();
    if (trimmed && !issues.includes(trimmed)) issues.push(trimmed);
  };

  if (!file || typeof file !== 'object' || Array.isArray(file)) {
    if (fallbackError.trim()) push(fallbackError);
    return issues;
  }

  if (file.format !== MAP_TEMPLATE_FILE_FORMAT) {
    push('模板格式标识无效，须为ソクバイ地图模板格式。');
  }

  if (typeof file.name !== 'string' || file.name.trim().length === 0) {
    push('模板名称不能为空。');
  } else if ([...file.name].length > 200 || controlCharPattern.test(file.name)) {
    push('模板名称须为 1 至 200 字，不能包含控制字符。');
  }

  if (file.zoomRule !== undefined && !validMapZoomRule(file.zoomRule)) {
    push('默认放大规则无效。');
  }

  if (file.labelStyle !== undefined && !validMapLabelStyle(file.labelStyle)) {
    push('模板的编号显示设置无效。');
  }

  if (file.background !== undefined) {
    if (!file.background || typeof file.background !== 'object' || Array.isArray(file.background)) {
      push('底图信息无效。');
    } else {
      if (!isValidText(file.background.name, 200)) {
        push('底图名称须为 1 至 200 字，不能包含控制字符。');
      }
      if (!validMapImageSize(file.background.width, file.background.height)) {
        push('底图尺寸无效或超过支持范围。');
      }
      if (typeof file.background.opacity !== 'number' || !Number.isFinite(file.background.opacity)
        || file.background.opacity < 0 || file.background.opacity > 1) {
        push('底图透明度须为 0 至 1 的数字。');
      }
    }
  }

  let numberingValid = true;
  if (!file.numbering || typeof file.numbering !== 'object' || Array.isArray(file.numbering)) {
    numberingValid = false;
    push('编号规则无效。');
  } else {
    if (file.numbering.format !== 'hyphenated' && file.numbering.format !== 'compact') {
      numberingValid = false;
      push('不支持的编号拼接规则。');
    }
    if (file.numbering.splitNumbering !== undefined
      && file.numbering.splitNumbering !== 'suffix'
      && file.numbering.splitNumbering !== 'increment') {
      numberingValid = false;
      push('双格编号方式无效。');
    }
    if (typeof file.numbering.numberWidth !== 'number'
      || !Number.isSafeInteger(file.numbering.numberWidth)
      || file.numbering.numberWidth < 1
      || file.numbering.numberWidth > 8) {
      numberingValid = false;
      push('编号补零位数须为 1 至 8 的整数。');
    }
  }

  if (!Array.isArray(file.cells)) {
    push('摊位格子须为数组。');
  } else {
    const seenIds = new Set<string>();
    const duplicateIds = new Set<string>();
    const invalidIdCells: string[] = [];
    const emptyPrefixCells: string[] = [];
    const invalidPrefixValues: string[] = [];
    const longPrefixValues: string[] = [];
    const invalidNumberCells: string[] = [];
    const invalidSplitCells: string[] = [];
    const invalidCellStyleCells: string[] = [];
    const invalidGeometryCells: string[] = [];
    const validRects: { readonly index: number; readonly label: string; readonly rect: Rect }[] = [];
    const MAX_OVERLAP_SAMPLES = 3;
    const MAX_OVERLAP_COUNT = 100;
    const overlapSamples: string[] = [];
    let overlapCount = 0;
    let overlapCountCapped = false;
    const seenCodes = new Set<string>();
    const duplicateCodes: string[] = [];
    const duplicateCodeSet = new Set<string>();
    const longCodes: string[] = [];

    file.cells.forEach((rawCell, index) => {
      const label = formatCellTag(rawCell, index, file.numbering);
      if (!rawCell || typeof rawCell !== 'object' || Array.isArray(rawCell)) {
        invalidGeometryCells.push(`第 ${index + 1} 个格子`);
        return;
      }

      if (!isValidText(rawCell.id, 100)) {
        invalidIdCells.push(label);
      } else if (seenIds.has(rawCell.id)) {
        duplicateIds.add(rawCell.id);
      } else {
        seenIds.add(rawCell.id);
      }

      let normalizedPrefix = '';
      let prefixValid = false;
      if (typeof rawCell.prefix !== 'string' || rawCell.prefix.trim().length === 0) {
        emptyPrefixCells.push(`第 ${index + 1} 个格子`);
      } else {
        normalizedPrefix = normalizeBoothPrefix(rawCell.prefix);
        if (normalizedPrefix.length === 0) {
          emptyPrefixCells.push(`第 ${index + 1} 个格子`);
        } else if (rawCell.prefix.length > 500 || ([...normalizedPrefix].length > 16 && !legacyPrefixPattern.test(normalizedPrefix))) {
          longPrefixValues.push(`「${rawCell.prefix.trim().slice(0, 18)}」`);
        } else if (!BOOTH_PREFIX_PATTERN.test(normalizedPrefix)) {
          invalidPrefixValues.push(`「${rawCell.prefix.trim()}」`);
        } else {
          prefixValid = true;
        }
      }

      const numberValid = typeof rawCell.number === 'number' && Number.isSafeInteger(rawCell.number) && rawCell.number >= 0;
      if (!numberValid) {
        invalidNumberCells.push(label);
      }

      let splitValid = true;
      if (rawCell.split !== 'single' && rawCell.split !== 'double') {
        splitValid = false;
        invalidSplitCells.push(label);
      } else if (rawCell.split === 'single' && rawCell.splitDirection !== undefined) {
        splitValid = false;
        invalidSplitCells.push(label);
      } else if (rawCell.split === 'double' && !validSplitDirections.has(String(rawCell.splitDirection))) {
        splitValid = false;
        invalidSplitCells.push(label);
      } else if (rawCell.splitReversed !== undefined && (rawCell.split !== 'double' || typeof rawCell.splitReversed !== 'boolean')) {
        splitValid = false;
        invalidSplitCells.push(label);
      }

      if (rawCell.labelStyle !== undefined && !validMapCellLabelStyle(rawCell.labelStyle)) {
        invalidCellStyleCells.push(label);
      }

      if (!isValidRect(rawCell.geometry)) {
        invalidGeometryCells.push(label);
      } else {
        if (!overlapCountCapped) {
          for (const previous of validRects) {
            if (rectsOverlap(rawCell.geometry, previous.rect)) {
              overlapCount += 1;
              if (overlapSamples.length < MAX_OVERLAP_SAMPLES) {
                overlapSamples.push(`${previous.label} 与 ${label}`);
              }
              if (overlapCount > MAX_OVERLAP_COUNT) {
                overlapCountCapped = true;
                break;
              }
            }
          }
          validRects.push({ index, label, rect: rawCell.geometry });
        }
      }

      if (numberingValid && prefixValid && numberValid && splitValid) {
        const increment = cellBoothSpan(rawCell, file.numbering) === 2;
        const parts = rawCell.split === 'single' ? [0] : [0, 1];
        for (const part of parts) {
          const suffix = rawCell.split === 'single' || increment ? '' : part === 0 ? 'a' : 'b';
          const num = increment ? rawCell.number + part : rawCell.number;
          const code = buildBoothCode({ prefix: normalizedPrefix, number: num, suffix }, file.numbering);
          if ([...code].length > 80 && !longCodes.includes(code)) {
            longCodes.push(code);
          }
          if (seenCodes.has(code)) {
            if (!duplicateCodeSet.has(code)) {
              duplicateCodeSet.add(code);
              duplicateCodes.push(code);
            }
          } else {
            seenCodes.add(code);
          }
        }
      }
    });

    if (duplicateCodes.length > 0) {
      push(`存在重复摊位号：${summarizeExamples(duplicateCodes, 5, '个')}。`);
    }
    if (overlapCount > 0) {
      const overlapSummary = overlapCountCapped
        ? `${overlapSamples.join('、')} 等超过 ${MAX_OVERLAP_COUNT} 处`
        : overlapCount <= MAX_OVERLAP_SAMPLES
          ? overlapSamples.join('、')
          : `${overlapSamples.join('、')} 等 ${overlapCount} 处`;
      push(`存在重叠的摊位格子：${overlapSummary}。`);
    }
    if (emptyPrefixCells.length > 0) {
      push(`摊位前缀不能为空（${summarizeExamples(emptyPrefixCells, 3, '个格子')}）。`);
    }
    if (invalidPrefixValues.length > 0) {
      push(`存在无效摊位前缀：${summarizeExamples(invalidPrefixValues, 3, '项')}（仅支持英文字母、平假名、片假名、汉字和韩文）。`);
    }
    if (longPrefixValues.length > 0) {
      push(`含汉字或韩文的摊位前缀超出 16 字上限：${summarizeExamples(longPrefixValues, 3, '项')}。`);
    }
    if (invalidNumberCells.length > 0) {
      push(`存在无效摊位数字编号（须为非负整数）：${summarizeExamples(invalidNumberCells, 3, '个格子')}。`);
    }
    if (longCodes.length > 0) {
      push(`存在超过 80 字的摊位编号（共 ${longCodes.length} 个）。`);
    }
    if (invalidSplitCells.length > 0) {
      push(`存在无效的摊位分割或方向设置：${summarizeExamples(invalidSplitCells, 3, '个格子')}。`);
    }
    if (invalidGeometryCells.length > 0) {
      push(`存在超出画布范围或尺寸无效的格子坐标：${summarizeExamples(invalidGeometryCells, 3, '个格子')}。`);
    }
    if (invalidCellStyleCells.length > 0) {
      push(`存在无效的格子编号显示设置：${summarizeExamples(invalidCellStyleCells, 3, '个格子')}。`);
    }
    if (invalidIdCells.length > 0) {
      push(`存在无效的格子 ID（共 ${invalidIdCells.length} 个）。`);
    }
    if (duplicateIds.size > 0) {
      push(`存在重复的格子 ID（共 ${duplicateIds.size} 个）。`);
    }

    if (file.groups !== undefined) {
      if (!Array.isArray(file.groups)) {
        push('组合须为数组。');
      } else {
        const groupIds = new Set<string>();
        const groupedCells = new Set<string>();
        let hasInvalidGroupMeta = false;
        let hasDuplicateGroupId = false;
        let hasTooSmallGroup = false;
        let hasMissingGroupCell = false;
        let hasDuplicateGroupCell = false;

        for (const group of file.groups) {
          if (!group || typeof group !== 'object' || Array.isArray(group) || !isValidText(group.id, 100) || !isValidText(group.name, 200)) {
            hasInvalidGroupMeta = true;
            continue;
          }
          if (groupIds.has(group.id)) hasDuplicateGroupId = true;
          groupIds.add(group.id);
          if (!Array.isArray(group.cellIds) || group.cellIds.length < 2) {
            hasTooSmallGroup = true;
            continue;
          }
          for (const cellId of group.cellIds) {
            if (typeof cellId !== 'string' || !seenIds.has(cellId)) {
              hasMissingGroupCell = true;
            } else if (groupedCells.has(cellId)) {
              hasDuplicateGroupCell = true;
            } else {
              groupedCells.add(cellId);
            }
          }
        }
        if (hasInvalidGroupMeta) push('存在名称或 ID 无效的摊位组合。');
        if (hasDuplicateGroupId) push('存在重复的组合 ID。');
        if (hasTooSmallGroup) push('每个组合至少须包含两个不同格子。');
        if (hasMissingGroupCell) push('存在指向无效格子的摊位组合。');
        if (hasDuplicateGroupCell) push('同一格子不能同时属于多个组合。');
      }
    }
  }

  // Fallback to canonical schema validation so unknown fields or any future rule are never missed.
  try {
    validateMapTemplateFile(file);
  } catch (cause) {
    if (issues.length === 0) {
      push(cause instanceof Error ? cause.message : '地图模板包含无效内容，请修正后保存。');
    }
  }

  if (issues.length === 0 && fallbackError.trim()) {
    push(fallbackError);
  }

  return issues;
}

export function collectMapValidationIssues(
  file: MapTemplateFile | null | undefined,
  editingCell = false,
  fallbackError = '',
): string[] {
  const issues = collectFileValidationIssues(file, fallbackError);
  if (editingCell && !issues.includes(PENDING_CELL_EDIT_ISSUE)) {
    issues.push(PENDING_CELL_EDIT_ISSUE);
  }
  return issues;
}

export function evaluateMapEditorExit(input: MapEditorExitInput): MapExitDecision {
  const { edit, busy, syncing, editingCell, fileValidationError = '' } = input;
  if (busy || syncing) {
    return { action: 'blocked-busy' };
  }
  if (!edit) {
    return { action: 'close-immediately' };
  }

  const fileIssues = collectFileValidationIssues(edit.file, fileValidationError);
  const hasValidationIssues = Boolean(fileValidationError.trim()) || fileIssues.length > 0;
  const hasUnsavedChanges = Boolean(edit.dirty);
  const hasPendingCellEdit = Boolean(editingCell);
  const isUnsavedFirstRevision = edit.revision <= 0;
  const isUnsyncedLocalDraft = Boolean(edit.localOnly && edit.revision > 0);

  if (!hasUnsavedChanges && !hasPendingCellEdit && !hasValidationIssues && !isUnsavedFirstRevision && !isUnsyncedLocalDraft) {
    return { action: 'close-immediately' };
  }

  const issues = hasPendingCellEdit ? [...fileIssues, PENDING_CELL_EDIT_ISSUE] : fileIssues;
  const cleanupMode: MapExitCleanupMode = isUnsavedFirstRevision ? 'delete-unsaved-draft' : 'discard-changes';

  return {
    action: 'confirm',
    cleanupMode,
    hasValidationIssues,
    hasUnsavedChanges,
    hasPendingCellEdit,
    isUnsavedFirstRevision,
    isUnsyncedLocalDraft,
    issues,
  };
}

export function describeMapExitDialog(decision: MapExitConfirmDecision): MapExitDialogCopy {
  const cancelLabel = '继续编辑';
  if (decision.cleanupMode === 'delete-unsaved-draft') {
    if (decision.hasValidationIssues) {
      return {
        title: '新建草稿包含不合规内容，确定退出？',
        description: '当前新建模板尚未保存过第一版，且存在无法保存的不合规内容。是否仍要退出？本次更改将不会保存，该未保存草稿将被直接清除。',
        confirmLabel: '清除草稿并退出',
        cancelLabel,
        issueHeading: '以下问题导致当前模板无法保存',
        tone: 'danger',
      };
    }
    return {
      title: '新建草稿尚未保存，确定退出？',
      description: '当前模板尚未保存过第一版。是否仍要退出？本次更改将不会保存，该草稿将被直接清除，不会留在模板列表中。',
      confirmLabel: '清除草稿并退出',
      cancelLabel,
      issueHeading: '当前编辑状态提醒',
      tone: 'danger',
    };
  }

  if (decision.hasValidationIssues) {
    return {
      title: '地图模板包含不合规内容，确定退出？',
      description: '当前修改存在无法保存的不合规内容。是否仍要退出？本次更改将不会保存，模板将恢复到上次已保存的版本。',
      confirmLabel: '放弃更改并退出',
      cancelLabel,
      issueHeading: '以下问题导致当前模板无法保存',
      tone: 'danger',
    };
  }

  if (decision.hasUnsavedChanges || decision.hasPendingCellEdit) {
    return {
      title: '有未保存的更改，确定退出？',
      description: '当前地图模板仍有未保存的修改。是否仍要退出？本次更改将不会保存，模板将恢复到上次已保存的版本。',
      confirmLabel: '放弃更改并退出',
      cancelLabel,
      issueHeading: '当前编辑状态提醒',
      tone: 'danger',
    };
  }

  return {
    title: '本地草稿尚未同步到云端，确定退出？',
    description: '当前模板尚未完成云端同步。是否仍要退出？本次更改将不会保存或同步到云端，已保存的本地草稿仍会保留。',
    confirmLabel: '仍要退出',
    cancelLabel,
    issueHeading: '当前编辑状态提醒',
    tone: 'warn',
  };
}

export function pruneUnsavedDrafts<T extends { readonly id: string; readonly revision: number }>(
  rows: readonly T[],
  draftId: string,
): T[] {
  return rows.filter(row => !(row.id === draftId && row.revision <= 0));
}

export function pruneUnsavedDraftFromCollections<T extends { readonly id: string; readonly revision: number }>(
  drafts: { readonly template: readonly T[]; readonly activity: readonly T[] } | null,
  draftId: string,
): { template: T[]; activity: T[] } | null {
  if (!drafts) return null;
  return {
    template: pruneUnsavedDrafts(drafts.template, draftId),
    activity: pruneUnsavedDrafts(drafts.activity, draftId),
  };
}

export function clearWorkspaceCursorIfMatches(
  storage: Pick<Storage, 'getItem' | 'removeItem'> | null | undefined,
  cursorKey: string,
  draftId: string,
): boolean {
  if (!storage || !draftId) return false;
  try {
    const stored = storage.getItem(cursorKey);
    if (stored === draftId || stored === `template:${draftId}` || stored === `activity:${draftId}`) {
      storage.removeItem(cursorKey);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}
