/**
 * Domain D（地图管理、模板库、工作台、编辑器、弹窗）格式化与结构化文案辅助。
 * 保持纯函数与无循环依赖，不得引入 glossary.ts。
 */
import type { MessageParams, SupportedLocale } from './index.ts';
import type { MapsManageMessages } from './maps-manage-zh.ts';
import type { MapsLibraryMessages } from './maps-library-zh.ts';
import type { MapsWorkbenchMessages } from './maps-workbench-zh.ts';
import type { MapsEditorMessages } from './maps-editor-zh.ts';
import type { MapsToolsMessages } from './maps-tools-zh.ts';
import type { MapsDialogsMessages } from './maps-dialogs-zh.ts';
import type { CellShape } from '../domain/map-batch.ts';
import type { SplitNumbering } from '../domain/types.ts';
import type { MapExitConfirmDecision, MapExitDialogCopy } from '../lib/map-editor-exit.ts';
import {
  LAST_ACTIVITY_HALL_MESSAGE, LAST_ACTIVITY_VENUE_MESSAGE, VENUE_WITH_ALL_HALLS_MESSAGE,
} from '../lib/activity-map-venues.ts';
import type { ImageIntakeOptions, ImageIntakePlan } from '../lib/image-drop-routing.ts';
import { acceptsUploadImageType } from '../lib/upload-image.ts';
import { formatShortEventDay, type HallMultiDayCoverage, type MultiDayConflict, type NumberedEventDay } from '../lib/map-multiday.ts';

export type AllMapsMessages = MapsManageMessages & MapsLibraryMessages & MapsWorkbenchMessages &
  MapsEditorMessages & MapsToolsMessages & MapsDialogsMessages;
export type MapsTranslator = (key: keyof AllMapsMessages, params?: MessageParams) => string;

const SHAPE_SUFFIX_KEYS: Record<CellShape, keyof MapsToolsMessages> = {
  single: 'shapeSingle',
  vertical: 'shapeVerticalSuffix',
  'vertical-reversed': 'shapeVerticalReversedSuffix',
  horizontal: 'shapeHorizontalSuffix',
  'horizontal-reversed': 'shapeHorizontalReversedSuffix',
  diagonal: 'shapeDiagonalSuffix',
  'diagonal-reversed': 'shapeDiagonalReversedSuffix',
  'anti-diagonal': 'shapeAntiDiagonalSuffix',
  'anti-diagonal-reversed': 'shapeAntiDiagonalReversedSuffix',
};

const SHAPE_INCREMENT_KEYS: Record<CellShape, keyof MapsToolsMessages> = {
  single: 'shapeSingle',
  vertical: 'shapeVerticalIncrement',
  'vertical-reversed': 'shapeVerticalReversedIncrement',
  horizontal: 'shapeHorizontalIncrement',
  'horizontal-reversed': 'shapeHorizontalReversedIncrement',
  diagonal: 'shapeDiagonalIncrement',
  'diagonal-reversed': 'shapeDiagonalReversedIncrement',
  'anti-diagonal': 'shapeAntiDiagonalIncrement',
  'anti-diagonal-reversed': 'shapeAntiDiagonalReversedIncrement',
};

export function mapsCellShapeLabel(t: MapsTranslator, shape: CellShape, splitNumbering?: SplitNumbering): string {
  return t(splitNumbering === 'increment' ? SHAPE_INCREMENT_KEYS[shape] : SHAPE_SUFFIX_KEYS[shape]);
}

export function mapsEventDayLabel(t: MapsTranslator, dayNumber: number | undefined, eventDay: string | null): string {
  return dayNumber ? t('mgmtDayShort', { dayNumber }) : eventDay ?? t('mgmtDayPending');
}

export function mapsTeamTemplateLabel(t: MapsTranslator, revision: number): string {
  return t('uxTeamTemplateLabel', { revision });
}

export function mapsActivityIndependentLabel(t: MapsTranslator, revision: number): string {
  return t('uxActivityIndependentLabel', { revision });
}

export function mapsActivityUnsyncedLabel(t: MapsTranslator, publishedRevision: number, draftRevision: number): string {
  return t('uxActivityUnsyncedLabel', { publishedRevision, draftRevision });
}

export function mapsLiveMapLabel(t: MapsTranslator, dayLabel: string, revision: number, otherTemplateName?: string): string {
  return otherTemplateName
    ? t('uxLiveMapOtherLabel', { dayLabel, name: otherTemplateName, revision })
    : t('uxLiveMapLabel', { dayLabel, revision });
}

export function mapsActivityDraftLabel(t: MapsTranslator, dayLabel: string, revision: number): string {
  return t('uxActivityDraftLabel', { dayLabel, revision });
}

export function mapsActivityCopyApplyLabel(t: MapsTranslator, _replacing: boolean): string {
  return t('uxActivityCopyApply');
}

export function mapsConfirmCopyApplyLabel(t: MapsTranslator, replacing: boolean): string {
  return replacing ? t('uxConfirmCopyReplace') : t('uxConfirmCopyApply');
}

export function mapsActivityApplyActionLabel(t: MapsTranslator, hasLiveMap: boolean, needsSave: boolean): string {
  if (hasLiveMap) return needsSave ? t('uxActionSaveAndUpdate') : t('uxActionUpdate');
  return needsSave ? t('uxActionSaveAndApply') : t('uxActionApply');
}

export function mapsConfirmApplyLabel(t: MapsTranslator, replacing: boolean): string {
  return replacing ? t('uxConfirmUpdate') : t('uxConfirmApply');
}

export function mapsFormatCoverageLabel(
  t: MapsTranslator,
  locale: SupportedLocale,
  coverage: HallMultiDayCoverage,
  days: readonly NumberedEventDay[],
): string {
  if (locale === 'zh-CN' || !coverage.label) return coverage.label;
  if (coverage.status === 'single') {
    if (coverage.label === '已套用') return t('mgmtHallStatusApplied');
    if (coverage.label === '待套用草稿') return t('mgmtHallStatusDraft');
    return coverage.label;
  }
  if (coverage.status === 'empty') {
    return coverage.label === '待套用草稿' ? t('mgmtHallStatusDraft') : t('covUnmapped');
  }
  if (coverage.status === 'partial') {
    const numbers = days.filter(day => coverage.coveredDays.includes(day.date)).map(day => day.number);
    return t('covPartialDays', { days: numbers.join(t('listSep')) });
  }
  if (coverage.status === 'universal') {
    return t('covUniversal', { covered: coverage.totalDays, total: coverage.totalDays });
  }
  return coverage.label === '按日区分' ? t('covPerDay') : t('covPerDayUnchecked');
}

export function mapsFormatMultiDayConflicts(t: MapsTranslator, conflicts: readonly MultiDayConflict[]): string {
  return conflicts
    .map(item => t('wbConflictDayEntry', {
      dayNumber: item.dayNumber,
      shortDate: formatShortEventDay(item.day),
      codes: item.blocked.join(t('listSep')),
    }))
    .join(t('wbConflictJoinSep'));
}

export function mapsRemovalGuardReason(
  t: MapsTranslator,
  locale: SupportedLocale,
  reason: string | undefined,
  kind: 'venue' | 'hall',
): string {
  if (locale === 'zh-CN') {
    return reason ?? (kind === 'venue' ? t('dlgKeepOneVenueFallback') : t('dlgKeepOneHallFallback'));
  }
  if (reason === LAST_ACTIVITY_VENUE_MESSAGE) return t('dlgKeepOneVenueMsg');
  if (reason === LAST_ACTIVITY_HALL_MESSAGE) return t('dlgKeepOneHallMsg');
  if (reason === VENUE_WITH_ALL_HALLS_MESSAGE) return t('dlgVenueWithAllHallsMsg');
  return reason || (kind === 'venue' ? t('dlgKeepOneVenueFallback') : t('dlgKeepOneHallFallback'));
}

export function mapsRemovalPrompt(
  t: MapsTranslator,
  kind: 'venue' | 'hall',
  name: string,
  taskCount?: number,
  dayNumber?: number,
): { title: string; label: string; summary: string } {
  const kindLabel = kind === 'hall' ? t('selectorHall') : t('selectorVenue');
  if (dayNumber) {
    return taskCount === undefined
      ? {
        title: t('dlgRemoveDayHallTitle', { dayNumber }),
        label: t('dlgConfirmRemoveShort'),
        summary: t('dlgRemoveDayHallBody', { name, dayNumber }),
      }
      : {
        title: t('dlgRemoveDayHallTasksTitle'),
        label: t('dlgRemoveDayHallTasksLabel', { taskCount }),
        summary: t('dlgRemoveDayHallTasksBody', { name, dayNumber, taskCount }),
      };
  }
  return taskCount === undefined
    ? {
      title: t('dlgRemoveLocationTitle', { kind: kindLabel }),
      label: t('dlgConfirmRemoveActivity'),
      summary: t('dlgRemoveLocationBody', { kind: kindLabel, name }),
    }
    : {
      title: t('dlgRemoveLocationTasksTitle'),
      label: t('dlgRemoveLocationTasksLabel', { taskCount, kind: kindLabel }),
      summary: t('dlgRemoveLocationTasksBody', { kind: kindLabel, name, taskCount }),
    };
}

export function mapsDescribeExitDialog(t: MapsTranslator, decision: MapExitConfirmDecision): MapExitDialogCopy {
  const cancelLabel = t('batchLeaveContinueEditing');
  if (decision.cleanupMode === 'delete-unsaved-draft') {
    if (decision.hasValidationIssues) {
      return {
        title: t('exitTitleDeleteInvalid'),
        description: t('exitDescDeleteInvalid'),
        confirmLabel: t('exitConfirmDeleteDraft'),
        cancelLabel,
        issueHeading: t('exitHeadingInvalid'),
        tone: 'danger',
      };
    }
    return {
      title: t('exitTitleDeleteUnsaved'),
      description: t('exitDescDeleteUnsaved'),
      confirmLabel: t('exitConfirmDeleteDraft'),
      cancelLabel,
      issueHeading: t('exitHeadingStatus'),
      tone: 'danger',
    };
  }
  if (decision.hasValidationIssues) {
    return {
      title: t('exitTitleDiscardInvalid'),
      description: t('exitDescDiscardInvalid'),
      confirmLabel: t('exitConfirmDiscardChanges'),
      cancelLabel,
      issueHeading: t('exitHeadingInvalid'),
      tone: 'danger',
    };
  }
  if (decision.hasUnsavedChanges || decision.hasPendingCellEdit) {
    return {
      title: t('exitTitleDiscardUnsaved'),
      description: t('exitDescDiscardUnsaved'),
      confirmLabel: t('exitConfirmDiscardChanges'),
      cancelLabel,
      issueHeading: t('exitHeadingStatus'),
      tone: 'danger',
    };
  }
  return {
    title: t('exitTitleUnsyncedLocal'),
    description: t('exitDescUnsyncedLocal'),
    confirmLabel: t('exitConfirmLeaveAnyway'),
    cancelLabel,
    issueHeading: t('exitHeadingStatus'),
    tone: 'warn',
  };
}

const EXACT_EXIT_ISSUES: Readonly<Record<string, keyof MapsDialogsMessages>> = {
  '当前有正在编辑但尚未确认的摊位格子。': 'exitIssuePendingCell',
  '模板格式标识无效，须为ソクバイ地图模板格式。': 'exitIssueFormatInvalid',
  '模板名称不能为空。': 'exitIssueNameEmpty',
  '模板名称须为 1 至 200 字，不能包含控制字符。': 'exitIssueNameLength',
  '默认放大规则无效。': 'exitIssueZoomRuleInvalid',
  '模板的编号显示设置无效。': 'exitIssueLabelStyleInvalid',
  '底图信息无效。': 'exitIssueBgInvalid',
  '底图名称须为 1 至 200 字，不能包含控制字符。': 'exitIssueBgNameLength',
  '底图尺寸无效或超过支持范围。': 'exitIssueBgSizeInvalid',
  '底图透明度须为 0 至 1 的数字。': 'exitIssueBgOpacityInvalid',
  '编号规则无效。': 'exitIssueNumberingInvalid',
  '不支持的编号拼接规则。': 'exitIssueNumberingFormatInvalid',
  '双格编号方式无效。': 'exitIssueSplitNumberingInvalid',
  '编号补零位数须为 1 至 8 的整数。': 'exitIssueNumberWidthInvalid',
  '摊位格子须为数组。': 'exitIssueCellsArrayInvalid',
  '组合须为数组。': 'exitIssueGroupsArrayInvalid',
  '存在名称或 ID 无效的摊位组合。': 'exitIssueGroupMetaInvalid',
  '存在重复的组合 ID。': 'exitIssueGroupIdDuplicate',
  '每个组合至少须包含两个不同格子。': 'exitIssueGroupTooSmall',
  '存在指向无效格子的摊位组合。': 'exitIssueGroupCellMissing',
  '同一格子不能同时属于多个组合。': 'exitIssueGroupCellDuplicate',
};

const PATTERN_EXIT_ISSUES: readonly [RegExp, keyof MapsDialogsMessages, 'summary' | 'count'][] = [
  [/^存在重复摊位号：(.+)。$/u, 'exitIssueDuplicateCodes', 'summary'],
  [/^存在重叠的摊位格子：(.+)。$/u, 'exitIssueOverlapCells', 'summary'],
  [/^摊位前缀不能为空（(.+)）。$/u, 'exitIssueEmptyPrefix', 'summary'],
  [/^存在无效摊位前缀：(.+)（仅支持英文字母、平假名、片假名、汉字和韩文）。$/u, 'exitIssueInvalidPrefix', 'summary'],
  [/^含汉字或韩文的摊位前缀超出 16 字上限：(.+)。$/u, 'exitIssueLongPrefix', 'summary'],
  [/^存在无效摊位数字编号（须为非负整数）：(.+)。$/u, 'exitIssueInvalidNumber', 'summary'],
  [/^存在超过 80 字的摊位编号（共 (\d+) 个）。$/u, 'exitIssueLongCodes', 'count'],
  [/^存在无效的摊位分割或方向设置：(.+)。$/u, 'exitIssueInvalidSplit', 'summary'],
  [/^存在超出画布范围或尺寸无效的格子坐标：(.+)。$/u, 'exitIssueInvalidGeometry', 'summary'],
  [/^存在无效的格子编号显示设置：(.+)。$/u, 'exitIssueInvalidCellStyle', 'summary'],
  [/^存在无效的格子 ID（共 (\d+) 个）。$/u, 'exitIssueInvalidIds', 'count'],
  [/^存在重复的格子 ID（共 (\d+) 个）。$/u, 'exitIssueDuplicateIds', 'count'],
];

function localizeIssueSummary(t: MapsTranslator, raw: string): string {
  const localized = raw
    .replace(/第 (\d+) 个格子/gu, (_, index: string) => t('exitIssueCellOrdinal', { index }))
    .replace(/([^、]+) 与 ([^、]+)/gu, (_, left: string, right: string) => t('exitIssuePairJoin', { left, right }));
  const overLimit = /^(.+) 等超过 (\d+) 处$/u.exec(localized);
  if (overLimit) return t('exitIssueMoreOverLimit', { samples: overLimit[1]!, limit: overLimit[2]! });
  const places = /^(.+) 等 (\d+) 处$/u.exec(localized);
  if (places) return t('exitIssueMorePlaces', { samples: places[1]!, count: places[2]! });
  const total = /^(.+) 等共 (\d+) (?:个格子|个|项)$/u.exec(localized);
  if (total) return t('exitIssueMoreCount', { samples: total[1]!, count: total[2]! });
  return localized;
}

export function mapsLocalizeExitIssue(t: MapsTranslator, locale: SupportedLocale, issue: string): string {
  if (locale === 'zh-CN') return issue;
  const exact = EXACT_EXIT_ISSUES[issue];
  if (exact) return t(exact);
  for (const [pattern, key, mode] of PATTERN_EXIT_ISSUES) {
    const match = pattern.exec(issue);
    if (!match) continue;
    if (mode === 'count') return t(key, { count: match[1]! });
    return t(key, { summary: localizeIssueSummary(t, match[1]!) });
  }
  return issue;
}

export function mapsFormatImageIntakeNotice(
  t: MapsTranslator,
  locale: SupportedLocale,
  files: readonly File[],
  plan: ImageIntakePlan,
  options: ImageIntakeOptions,
): string {
  if (locale === 'zh-CN' || !plan.notice) return plan.notice;
  const acceptsType = options.acceptsType ?? acceptsUploadImageType;
  const unsupported = files.filter(file => !acceptsType(file.type) && acceptsUploadImageType(file.type)).length;
  const nonImage = plan.rejectedType - unsupported;
  const remaining = Number.isNaN(options.remaining) ? 0 : Math.max(0, Math.floor(options.remaining));
  const limit = options.capacity !== undefined && Number.isFinite(options.capacity)
    ? t('uploadIntakeLimitCap', { capacity: options.capacity }) : '';
  const skipped: string[] = [];
  const localizedFormatHint = options.formatHint === '（仅限 JPG、PNG、WebP）'
    ? (locale === 'en' ? ' (JPG, PNG, WebP only)' : '（JPG・PNG・WebPのみ）')
    : (options.formatHint ?? '');
  if (unsupported > 0) skipped.push(t('uploadIntakeSkippedUnsupported', { count: unsupported, formatHint: localizedFormatHint }));
  if (nonImage > 0) skipped.push(t('uploadIntakeSkippedNonImage', { count: nonImage }));
  if (remaining <= 0) return t('uploadIntakeFullNotice', { limit });
  if (!options.multiple && files.length > 1) return t('uploadIntakeSingleOnly');
  if (!plan.accepted.length) return unsupported > 0 ? `${skipped.join(t('uploadIntakeListSep'))}${t('uploadIntakeSentenceEnd')}` : t('uploadIntakePickImage');
  const parts = plan.overflow > 0 ? [t('uploadIntakeOverflow', { count: plan.overflow, limit }), ...skipped] : skipped;
  return parts.length ? t('uploadIntakeAddedWithNotes', { count: plan.accepted.length, notes: parts.join(t('uploadIntakeListSep')) }) : '';
}

export function mapsFormatDateTime(value: string, locale: SupportedLocale): string {
  const tag = locale === 'ja' ? 'ja-JP' : locale === 'en' ? 'en-US' : 'zh-CN';
  try {
    return new Date(value).toLocaleString(tag);
  } catch {
    return value;
  }
}

export function mapsFormatSavedTimestamp(saved: string | undefined, locale: SupportedLocale, fallback: string): string {
  if (!saved) return fallback;
  const ms = Date.parse(saved);
  if (!Number.isFinite(ms)) return fallback;
  const tag = locale === 'ja' ? 'ja-JP' : locale === 'en' ? 'en-US' : 'zh-CN';
  try {
    const date = new Date(ms);
    const d = new Intl.DateTimeFormat(tag, { year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
    const tm = new Intl.DateTimeFormat(tag, { hour: '2-digit', minute: '2-digit', hour12: false }).format(date);
    return `${d.replace(/-/g, '/')} ${tm}`;
  } catch {
    return fallback;
  }
}
