import type { EventPriorityMode } from '../../domain/priority.ts';
import { sortManagedTasks, type ManagedTask } from '../task-management.ts';
import {
  EXCEL_CATALOG_SHEET_NAMES,
  EXCEL_COLUMN_ORDER,
  EXCEL_DICTIONARY_SHEET_NAMES,
  EXCEL_META_SHEET_NAME,
  EXCEL_SUMMARY_SHEET_NAMES,
  formatEventDayToExcelLabel,
  getExcelDefaultDataSheetName,
} from './bilingual-dictionary.ts';
import { sanitizeSheetName } from './ooxml-xml.ts';
import type {
  ExcelAudience,
  ExcelColumnConstraints,
  ExcelColumnKey,
  ExcelColumnOptions,
  ExcelEventContext,
  ExcelExportOptions,
  ExcelFileNameSegmentKey,
  ExcelSplitFilePreview,
  ExcelSplitPreview,
  ExcelSplitSheetPreview,
} from './types.ts';

export const DEFAULT_EXCEL_FILENAME_ORDER: readonly ExcelFileNameSegmentKey[] = Object.freeze([
  'eventWithDate',
  'teamName',
  'day',
  'locale',
  'hallAndKind',
]);

export const EXCEL_FILENAME_SEGMENT_LABELS: Readonly<Record<ExcelFileNameSegmentKey, string>> = Object.freeze({
  eventWithDate: '活动名+日期',
  teamName: '团队名',
  day: '举办日',
  locale: '语言',
  hallAndKind: '展厅区分/类别',
});

export function normalizeFileNameOrder(order?: readonly ExcelFileNameSegmentKey[]): ExcelFileNameSegmentKey[] {
  const validSet = new Set<ExcelFileNameSegmentKey>(DEFAULT_EXCEL_FILENAME_ORDER);
  const out: ExcelFileNameSegmentKey[] = [];
  if (order) {
    for (const key of order) {
      if (validSet.has(key) && !out.includes(key)) out.push(key);
    }
  }
  for (const key of DEFAULT_EXCEL_FILENAME_ORDER) {
    if (!out.includes(key)) out.push(key);
  }
  return out;
}

export function uniqueNonEmpty(values: Iterable<string | null | undefined>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of values) {
    const val = raw?.trim();
    if (!val || seen.has(val)) continue;
    seen.add(val);
    out.push(val);
  }
  return out;
}

export function resolveExcelColumnConstraints(context: ExcelEventContext): ExcelColumnConstraints {
  const distinctDays = uniqueNonEmpty([...context.days, ...context.halls.map(h => h.day)]);
  const distinctHalls = uniqueNonEmpty(context.halls.map(h => h.hallName));
  return {
    dayLocked: distinctDays.length > 1,
    hallLocked: distinctHalls.length > 1,
    orderNoteLocked: true,
    priorityAvailable: context.priorityMode !== 'off',
    maxPriorityMode: context.priorityMode,
    distinctDayCount: distinctDays.length,
    distinctHallCount: distinctHalls.length,
  };
}

export function clampPriorityTier(
  maxMode: EventPriorityMode,
  requested: EventPriorityMode | undefined,
  includePriorityFallback: boolean,
): EventPriorityMode {
  if (maxMode === 'off') return 'off';
  if (requested === 'off') return 'off';
  if (requested === 'five_tier') return maxMode === 'five_tier' ? 'five_tier' : 'three_tier';
  if (requested === 'three_tier') return 'three_tier';
  return includePriorityFallback ? maxMode : 'off';
}

export function normalizeExcelColumnOptions(
  context: ExcelEventContext,
  requested?: Partial<ExcelColumnOptions>,
): ExcelColumnOptions {
  const constraints = resolveExcelColumnConstraints(context);
  const audience: ExcelAudience = requested?.audience === 'customer' ? 'customer' : 'admin';
  const effectivePriorityTier = clampPriorityTier(
    constraints.maxPriorityMode,
    requested?.priorityTierOverride,
    requested?.includePriority ?? true,
  );
  const includePriority = effectivePriorityTier !== 'off';
  return {
    audience,
    includeDay: constraints.dayLocked ? true : (requested?.includeDay ?? true),
    includeHall: constraints.hallLocked ? true : (requested?.includeHall ?? true),
    includeOrderNote: true,
    includePriority,
    priorityTierOverride: effectivePriorityTier,
    includeMaxPrice: requested?.includeMaxPrice ?? (audience === 'admin'),
    includeBoothInfoUrl: requested?.includeBoothInfoUrl ?? true,
    includeBoothNote: audience === 'customer' ? false : (requested?.includeBoothNote ?? true),
  };
}

export function activeColumnKeys(columns: ExcelColumnOptions): ExcelColumnKey[] {
  const isCustomer = columns.audience === 'customer';
  return EXCEL_COLUMN_ORDER.filter(key => {
    if (key === 'customerName') return !isCustomer;
    if (key === 'day') return columns.includeDay;
    if (key === 'hall') return columns.includeHall;
    if (key === 'boothInfoUrl') return columns.includeBoothInfoUrl;
    if (key === 'maxPrice') return columns.includeMaxPrice;
    if (key === 'priority') return columns.includePriority;
    if (key === 'boothNote') return !isCustomer && columns.includeBoothNote !== false;
    return true;
  });
}

function sanitizeFileSegment(raw: string, fallback = ''): string {
  const cleaned = raw
    .replace(/[<>:"/\\|?*\u0000-\u001f]/gu, '_')
    .replace(/\s+/gu, '_')
    .replace(/-+/gu, '_')
    .replace(/_+/gu, '_')
    .replace(/^_+|_+$/gu, '')
    .slice(0, 48);
  return cleaned || fallback;
}

function extractFirstDateCompact(days: readonly string[]): string {
  const sorted = days
    .map(d => d.trim())
    .filter(d => /^\d{4}-\d{2}-\d{2}$/u.test(d))
    .sort();
  return sorted[0] ? sorted[0].replace(/-/gu, '') : '';
}

function buildCustomFileBaseName(input: {
  context: ExcelEventContext;
  options: ExcelExportOptions;
  order: readonly ExcelFileNameSegmentKey[];
  daySegment: string;
  hallSegment: string;
}): string {
  const { context, options, order, daySegment, hallSegment } = input;
  const audience: ExcelAudience = options.audience ?? options.columns.audience ?? 'admin';
  const dateCompact = extractFirstDateCompact(context.days);
  const eventBase = sanitizeFileSegment(context.eventName, 'event');
  const eventWithDate = `${eventBase}${dateCompact}`;
  const teamSegment = sanitizeFileSegment(context.teamName ?? '', '');
  const localeSegment = options.locale === 'ja' ? '日本語' : '中文';

  const kindLabel = options.mode === 'tasks'
    ? (options.locale === 'ja' ? '依頼一覧' : '任务清单')
    : audience === 'customer'
      ? (options.locale === 'ja' ? 'お客様用テンプレート' : '客户模板')
      : (options.locale === 'ja' ? '管理者用テンプレート' : '管理模板');

  const hallAndKind = [sanitizeFileSegment(hallSegment, ''), kindLabel].filter(Boolean).join('_');

  const segmentValues: Record<ExcelFileNameSegmentKey, string> = {
    eventWithDate,
    teamName: teamSegment,
    day: sanitizeFileSegment(daySegment, ''),
    locale: localeSegment,
    hallAndKind,
  };

  const parts = ['sokubuy'];
  for (const key of order) {
    const value = segmentValues[key];
    if (value) parts.push(value);
  }
  return parts.join('-');
}

export type SplitSheetBucket = {
  sheetLabel: string;
  eventDay?: string | null;
  dayLabel?: string;
  hallName?: string;
  tasks: ManagedTask[];
};

export type SplitFileBucket = {
  fileSuffix: string;
  dayLabel?: string;
  hallName?: string;
  sheets: SplitSheetBucket[];
};

export function resolveSplitBuckets(
  context: ExcelEventContext,
  options: ExcelExportOptions,
  tasks: readonly ManagedTask[],
): SplitFileBucket[] {
  const audience: ExcelAudience = options.audience ?? options.columns.audience ?? 'admin';
  const sorted = options.mode === 'tasks' ? tasks.slice().sort(sortManagedTasks) : [];
  const defaultSheetLabel = getExcelDefaultDataSheetName(options.locale, audience);

  const eventDays = uniqueNonEmpty([...context.days, ...sorted.map(t => t.row.eventDay)]);
  const dayKeys: (string | null)[] = options.mode === 'tasks' && sorted.length > 0
    ? [
        ...eventDays.filter(d => sorted.some(t => t.row.eventDay === d)),
        ...(sorted.some(t => !t.row.eventDay) ? [null] : []),
      ]
    : (eventDays.length > 0 ? eventDays : [null]);

  const contextHallOrder = uniqueNonEmpty(context.halls.map(h => h.hallName));
  const taskHalls = uniqueNonEmpty(sorted.map(t => t.row.hallName));
  const hallKeys: string[] = options.mode === 'tasks' && sorted.length > 0
    ? [
        ...contextHallOrder.filter(h => taskHalls.includes(h)),
        ...taskHalls.filter(h => !contextHallOrder.includes(h)),
        ...(sorted.some(t => !t.row.hallName.trim()) ? [''] : []),
      ]
    : (contextHallOrder.length > 0 ? contextHallOrder : ['']);

  const dayLabelOf = (day: string | null): string => {
    if (!day) return options.locale === 'ja' ? '日程未定' : '未定日期';
    return formatEventDayToExcelLabel(day, context.days);
  };
  const hallLabelOf = (hall: string): string => hall.trim() || (options.locale === 'ja' ? '未指定ホール' : '未指定展厅');

  const filterTasks = (day: string | null | undefined, hall: string | undefined): ManagedTask[] => {
    if (options.mode === 'template') return [];
    return sorted.filter(({ row }) => {
      if (day !== undefined && (row.eventDay ?? null) !== day) return false;
      if (hall !== undefined && (row.hallName.trim() || '') !== hall) return false;
      return true;
    });
  };

  const hasPair = (day: string | null, hall: string): boolean => {
    if (options.mode === 'tasks' && sorted.length > 0) {
      return sorted.some(({ row }) => (row.eventDay ?? null) === day && (row.hallName.trim() || '') === hall);
    }
    if (!context.halls.length) return true;
    return context.halls.some(h => (h.day ?? null) === day && h.hallName === hall)
      || !context.halls.some(h => (h.day ?? null) === day);
  };

  const constraints = resolveExcelColumnConstraints(context);
  const byDay = constraints.distinctDayCount <= 1 ? 'none' : options.splitMatrix.byDay;
  const byHall = constraints.distinctHallCount <= 1 ? 'none' : options.splitMatrix.byHall;
  const fileDays: (string | null | undefined)[] = byDay === 'file' ? dayKeys : [undefined];
  const fileHalls: (string | undefined)[] = byHall === 'file' ? hallKeys : [undefined];

  const files: SplitFileBucket[] = [];
  for (const fDay of fileDays) {
    for (const fHall of fileHalls) {
      if (fDay !== undefined && fHall !== undefined && !hasPair(fDay, fHall)) continue;

      const sheetDays: (string | null | undefined)[] = byDay === 'sheet' ? dayKeys : [fDay];
      const sheetHalls: (string | undefined)[] = byHall === 'sheet' ? hallKeys : [fHall];
      const sheets: SplitSheetBucket[] = [];

      for (const sDay of sheetDays) {
        for (const sHall of sheetHalls) {
          if (sDay !== undefined && sHall !== undefined && !hasPair(sDay, sHall)) continue;
          const bucketTasks = filterTasks(sDay, sHall);
          if (options.mode === 'tasks' && sorted.length > 0 && bucketTasks.length === 0) continue;

          const labelParts: string[] = [];
          if (byDay === 'sheet' && sDay !== undefined) labelParts.push(dayLabelOf(sDay));
          if (byHall === 'sheet' && sHall !== undefined) labelParts.push(hallLabelOf(sHall));
          const sheetLabel = labelParts.length > 0 ? labelParts.join('·') : defaultSheetLabel;

          sheets.push({
            sheetLabel,
            eventDay: sDay,
            dayLabel: sDay !== undefined ? dayLabelOf(sDay) : undefined,
            hallName: sHall !== undefined ? sHall : undefined,
            tasks: bucketTasks,
          });
        }
      }

      if (!sheets.length) continue;
      const suffixParts: string[] = [];
      if (fDay !== undefined) suffixParts.push(dayLabelOf(fDay));
      if (fHall !== undefined) suffixParts.push(hallLabelOf(fHall));
      files.push({
        fileSuffix: suffixParts.join('_'),
        dayLabel: fDay !== undefined ? dayLabelOf(fDay) : undefined,
        hallName: fHall !== undefined ? fHall : undefined,
        sheets,
      });
    }
  }

  if (!files.length) {
    files.push({ fileSuffix: '', sheets: [{ sheetLabel: defaultSheetLabel, tasks: sorted }] });
  }
  return files;
}

export function computeSplitMatrixPreview(
  context: ExcelEventContext,
  options: ExcelExportOptions,
  tasks: readonly ManagedTask[],
): ExcelSplitPreview {
  const buckets = resolveSplitBuckets(context, options, tasks);
  const order = normalizeFileNameOrder(options.fileNameOrder);
  const isZip = buckets.length > 1;
  const usedFileNames = new Set<string>();

  const distinctDays = uniqueNonEmpty([...context.days, ...context.halls.map(h => h.day)]);
  const distinctHalls = uniqueNonEmpty(context.halls.map(h => h.hallName));
  const soleDayLabel = distinctDays.length === 1 ? formatEventDayToExcelLabel(distinctDays[0], context.days) : '';
  const soleHallLabel = distinctHalls.length === 1 ? distinctHalls[0] : '';

  const defaultDaySegment = options.splitMatrix.byDay === 'sheet'
    ? (options.locale === 'ja' ? '日程別Tab' : '分日Tab')
    : (soleDayLabel || '全日程');
  const defaultHallSegment = options.splitMatrix.byHall === 'sheet'
    ? (options.locale === 'ja' ? 'ホール別Tab' : '分展厅Tab')
    : (soleHallLabel || (options.locale === 'ja' ? '全ホール' : '全展厅'));

  const files: ExcelSplitFilePreview[] = buckets.map(bucket => {
    const usedSheetNames = new Set<string>([
      EXCEL_META_SHEET_NAME.toLowerCase(),
      EXCEL_SUMMARY_SHEET_NAMES[options.locale].toLowerCase(),
      EXCEL_CATALOG_SHEET_NAMES[options.locale].toLowerCase(),
      EXCEL_DICTIONARY_SHEET_NAMES[options.locale].toLowerCase(),
    ]);
    const sheets: ExcelSplitSheetPreview[] = bucket.sheets.map(sheet => ({
      sheetName: sanitizeSheetName(sheet.sheetLabel, usedSheetNames, 'Sheet'),
      rowCount: sheet.tasks.length,
      dayLabel: sheet.dayLabel,
      eventDay: sheet.eventDay,
      hallName: sheet.hallName,
    }));

    const daySegment = bucket.dayLabel || defaultDaySegment;
    const hallSegment = bucket.hallName !== undefined
      ? (bucket.hallName.trim() || (options.locale === 'ja' ? '未指定ホール' : '未指定展厅'))
      : defaultHallSegment;

    const rawFile = `${buildCustomFileBaseName({
      context,
      options,
      order,
      daySegment,
      hallSegment,
    })}.xlsx`;
    let fileName = rawFile;
    let dup = 2;
    while (usedFileNames.has(fileName.toLowerCase())) {
      fileName = rawFile.replace(/\.xlsx$/u, `-${dup++}.xlsx`);
    }
    usedFileNames.add(fileName.toLowerCase());
    return {
      fileName,
      sheets,
      totalRows: sheets.reduce((sum, s) => sum + s.rowCount, 0),
      dayLabel: bucket.dayLabel,
      hallName: bucket.hallName,
    };
  });

  const archiveDaySeg = options.splitMatrix.byDay === 'file'
    ? (options.locale === 'ja' ? '日程別' : '按日拆档')
    : defaultDaySegment;
  const archiveHallSeg = options.splitMatrix.byHall === 'file'
    ? (options.locale === 'ja' ? 'ホール別' : '按展厅拆档')
    : defaultHallSegment;

  const archiveFileName = isZip
    ? `${buildCustomFileBaseName({ context, options, order, daySegment: archiveDaySeg, hallSegment: archiveHallSeg })}.zip`
    : (files[0]?.fileName ?? `${buildCustomFileBaseName({ context, options, order, daySegment: archiveDaySeg, hallSegment: archiveHallSeg })}.xlsx`);

  return {
    isZip,
    fileCount: files.length,
    totalSheetCount: files.reduce((sum, f) => sum + f.sheets.length, 0),
    totalRows: files.reduce((sum, f) => sum + f.totalRows, 0),
    archiveFileName,
    files,
  };
}
