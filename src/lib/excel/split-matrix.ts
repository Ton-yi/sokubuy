import { sortManagedTasks, type ManagedTask } from '../task-management.ts';
import {
  EXCEL_COLUMN_ORDER,
  EXCEL_DEFAULT_DATA_SHEET_NAMES,
  formatEventDayToExcelLabel,
} from './bilingual-dictionary.ts';
import { sanitizeSheetName } from './ooxml-xml.ts';
import type {
  ExcelColumnConstraints,
  ExcelColumnKey,
  ExcelColumnOptions,
  ExcelEventContext,
  ExcelExportOptions,
  ExcelSplitFilePreview,
  ExcelSplitPreview,
  ExcelSplitSheetPreview,
} from './types.ts';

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
    distinctDayCount: distinctDays.length,
    distinctHallCount: distinctHalls.length,
  };
}

export function normalizeExcelColumnOptions(
  context: ExcelEventContext,
  requested?: Partial<ExcelColumnOptions>,
): ExcelColumnOptions {
  const constraints = resolveExcelColumnConstraints(context);
  return {
    includeDay: constraints.dayLocked ? true : (requested?.includeDay ?? true),
    includeHall: constraints.hallLocked ? true : (requested?.includeHall ?? true),
    includeOrderNote: true,
    includePriority: constraints.priorityAvailable ? (requested?.includePriority ?? true) : false,
    includeMaxPrice: requested?.includeMaxPrice ?? true,
    includeBoothInfoUrl: requested?.includeBoothInfoUrl ?? true,
  };
}

export function activeColumnKeys(columns: ExcelColumnOptions): ExcelColumnKey[] {
  return EXCEL_COLUMN_ORDER.filter(key => {
    if (key === 'day') return columns.includeDay;
    if (key === 'hall') return columns.includeHall;
    if (key === 'boothInfoUrl') return columns.includeBoothInfoUrl;
    if (key === 'maxPrice') return columns.includeMaxPrice;
    if (key === 'priority') return columns.includePriority;
    return true;
  });
}

function sanitizeFileSegment(raw: string, fallback: string): string {
  const cleaned = raw
    .replace(/[<>:"/\\|?*\u0000-\u001f]/gu, '_')
    .replace(/\s+/gu, '_')
    .replace(/_+/gu, '_')
    .replace(/^_+|_+$/gu, '')
    .slice(0, 48);
  return cleaned || fallback;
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
  const sorted = options.mode === 'tasks' ? tasks.slice().sort(sortManagedTasks) : [];
  const defaultSheetLabel = EXCEL_DEFAULT_DATA_SHEET_NAMES[options.locale];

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

  const { byDay, byHall } = options.splitMatrix;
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
          const sheetLabel = labelParts.length > 0 ? labelParts.join('_') : defaultSheetLabel;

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
  const baseName = sanitizeFileSegment(context.eventName, 'sokubuy');
  const modeTag = options.mode === 'template' ? 'template' : 'tasks';
  const langTag = options.locale === 'ja' ? 'ja' : 'zh';
  const isZip = buckets.length > 1;
  const usedFileNames = new Set<string>();

  const files: ExcelSplitFilePreview[] = buckets.map(bucket => {
    const usedSheetNames = new Set<string>();
    const sheets: ExcelSplitSheetPreview[] = bucket.sheets.map(sheet => ({
      sheetName: sanitizeSheetName(sheet.sheetLabel, usedSheetNames, 'Sheet'),
      rowCount: sheet.tasks.length,
      dayLabel: sheet.dayLabel,
      eventDay: sheet.eventDay,
      hallName: sheet.hallName,
    }));
    const rawFile = [
      'stallrun',
      baseName,
      modeTag,
      langTag,
      bucket.fileSuffix ? sanitizeFileSegment(bucket.fileSuffix, 'part') : '',
    ].filter(Boolean).join('-') + '.xlsx';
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

  const archiveFileName = isZip
    ? `stallrun-${baseName}-${modeTag}-${langTag}.zip`
    : (files[0]?.fileName ?? `stallrun-${baseName}-${modeTag}-${langTag}.xlsx`);

  return {
    isZip,
    fileCount: files.length,
    totalSheetCount: files.reduce((sum, f) => sum + f.sheets.length, 0),
    totalRows: files.reduce((sum, f) => sum + f.totalRows, 0),
    archiveFileName,
    files,
  };
}
