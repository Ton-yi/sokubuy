import { resolveBoothInfoUrl } from '../booth-info-url.ts';
import { createZipArchive } from '../zip-container.ts';
import type { ManagedTask } from '../task-management.ts';
import {
  EXCEL_META_SHEET_NAME,
  EXCEL_TASK_ID_HEADER,
  formatEventDayToExcelLabel,
  formatExcelDayLabel,
  formatExcelPriority,
  getExcelColumnHeader,
  getExcelSummaryCopy,
} from './bilingual-dictionary.ts';
import { encodeXlsxWorkbook } from './ooxml-writer.ts';
import {
  indexToColLetters,
  measureDisplayWidth,
  quoteSheetNameForFormula,
  sanitizeSheetName,
  XLSX_STYLE,
  type XlsxCellInput,
  type XlsxDataValidation,
  type XlsxSheetSpec,
} from './ooxml-xml.ts';
import {
  activeColumnKeys,
  computeSplitMatrixPreview,
  normalizeExcelColumnOptions,
  resolveSplitBuckets,
  uniqueNonEmpty,
} from './split-matrix.ts';
import { buildMetaSheet, buildReferenceSheet, buildSummarySheet } from './summary-sheets.ts';
import type {
  ExcelColumnKey,
  ExcelEventContext,
  ExcelExportBundle,
  ExcelExportedFile,
  ExcelExportOptions,
  ExcelMetaTaskBaseline,
  ExcelWorkbookMeta,
} from './types.ts';

const TEMPLATE_EMPTY_ROWS = 20;

function buildDataSheet(input: {
  sheetName: string;
  context: ExcelEventContext;
  options: ExcelExportOptions;
  columns: readonly ExcelColumnKey[];
  tasks: readonly ManagedTask[];
  refSheetName: string;
  refCounts: { hallCount: number; dayCount: number; priorityCount: number };
}): XlsxSheetSpec {
  const { sheetName, context, options, columns, tasks, refSheetName, refCounts } = input;
  const includeHiddenTaskId = options.mode === 'tasks';
  const headers = columns.map(key => getExcelColumnHeader(key, options.locale));
  const colWidths = columns.map((key, idx) => {
    const base = measureDisplayWidth(headers[idx]) + 4;
    if (key === 'boothInfoUrl') return Math.max(base, 26);
    if (key === 'orderNote') return Math.max(base, 26);
    if (key === 'itemName' || key === 'boothName') return Math.max(base, 18);
    return Math.max(base, 12);
  });

  const rows: XlsxCellInput[][] = [
    [
      ...headers.map(label => ({ kind: 'string' as const, value: label, style: XLSX_STYLE.HEADER })),
      ...(includeHiddenTaskId ? [{ kind: 'string' as const, value: EXCEL_TASK_ID_HEADER, style: XLSX_STYLE.DEFAULT }] : []),
    ],
  ];

  const rowHeights: Record<number, number> = { 1: 26 };

  if (options.mode === 'template') {
    for (let r = 0; r < TEMPLATE_EMPTY_ROWS; r++) {
      rows.push(columns.map(key => {
        if (key === 'quantity') return { kind: 'empty', style: XLSX_STYLE.INTEGER };
        if (key === 'referencePrice' || key === 'maxPrice') return { kind: 'empty', style: XLSX_STYLE.YEN };
        if (key === 'boothInfoUrl') return { kind: 'empty', style: XLSX_STYLE.URL };
        if (key === 'day' || key === 'priority') return { kind: 'empty', style: XLSX_STYLE.CENTER };
        return { kind: 'empty', style: XLSX_STYLE.TEXT };
      }));
    }
  } else {
    for (const { row } of tasks) {
      const cells: XlsxCellInput[] = columns.map((key, idx): XlsxCellInput => {
        switch (key) {
          case 'day': {
            const val = formatEventDayToExcelLabel(row.eventDay, context.days);
            colWidths[idx] = Math.max(colWidths[idx], Math.min(18, measureDisplayWidth(val) + 3));
            return val ? { kind: 'string', value: val, centered: true } : { kind: 'empty', style: XLSX_STYLE.CENTER };
          }
          case 'hall': {
            const val = row.hallName ?? '';
            colWidths[idx] = Math.max(colWidths[idx], Math.min(26, measureDisplayWidth(val) + 3));
            return val ? { kind: 'string', value: val } : { kind: 'empty', style: XLSX_STYLE.TEXT };
          }
          case 'boothCode': {
            const val = row.boothCode ?? '';
            colWidths[idx] = Math.max(colWidths[idx], Math.min(18, measureDisplayWidth(val) + 3));
            return val ? { kind: 'string', value: val } : { kind: 'empty', style: XLSX_STYLE.TEXT };
          }
          case 'boothName': {
            const val = row.boothName ?? '';
            colWidths[idx] = Math.max(colWidths[idx], Math.min(34, measureDisplayWidth(val) + 3));
            return val ? { kind: 'string', value: val } : { kind: 'empty', style: XLSX_STYLE.TEXT };
          }
          case 'boothInfoUrl': {
            const url = resolveBoothInfoUrl(row) ?? '';
            return url ? { kind: 'string', value: url, isUrl: true } : { kind: 'empty', style: XLSX_STYLE.URL };
          }
          case 'customerName': {
            const val = row.customerName ?? '';
            colWidths[idx] = Math.max(colWidths[idx], Math.min(24, measureDisplayWidth(val) + 3));
            return val ? { kind: 'string', value: val } : { kind: 'empty', style: XLSX_STYLE.TEXT };
          }
          case 'itemName': {
            const val = row.itemName ?? '';
            colWidths[idx] = Math.max(colWidths[idx], Math.min(38, measureDisplayWidth(val) + 3));
            return val ? { kind: 'string', value: val } : { kind: 'empty', style: XLSX_STYLE.TEXT };
          }
          case 'quantity':
            return { kind: 'number', value: row.quantityRequested, style: XLSX_STYLE.INTEGER };
          case 'referencePrice':
            return row.referenceUnitPriceMinor != null
              ? { kind: 'number', value: row.referenceUnitPriceMinor, style: XLSX_STYLE.YEN }
              : { kind: 'empty', style: XLSX_STYLE.YEN };
          case 'maxPrice':
            return row.maxUnitPriceMinor != null
              ? { kind: 'number', value: row.maxUnitPriceMinor, style: XLSX_STYLE.YEN }
              : { kind: 'empty', style: XLSX_STYLE.YEN };
          case 'priority': {
            const val = formatExcelPriority(row.priority ?? 'normal', options.locale);
            return { kind: 'string', value: val, centered: true };
          }
          case 'orderNote': {
            const val = row.note ?? '';
            colWidths[idx] = Math.max(colWidths[idx], Math.min(44, measureDisplayWidth(val) + 3));
            return val ? { kind: 'string', value: val } : { kind: 'empty', style: XLSX_STYLE.TEXT };
          }
        }
      });
      if (includeHiddenTaskId) {
        cells.push(row.taskId ? { kind: 'string', value: row.taskId, style: XLSX_STYLE.DEFAULT } : { kind: 'empty' });
      }
      rows.push(cells);
    }
  }

  const maxDvRow = Math.max(500, rows.length + 200);
  const quotedRef = quoteSheetNameForFormula(refSheetName);
  const dataValidations: XlsxDataValidation[] = [];
  columns.forEach((key, idx) => {
    const col = indexToColLetters(idx);
    if (key === 'hall' && refCounts.hallCount > 0) {
      dataValidations.push({ sqref: `${col}2:${col}${maxDvRow}`, formula1: `${quotedRef}!$A$2:$A$${refCounts.hallCount + 1}` });
    } else if (key === 'day' && refCounts.dayCount > 0) {
      dataValidations.push({ sqref: `${col}2:${col}${maxDvRow}`, formula1: `${quotedRef}!$B$2:$B$${refCounts.dayCount + 1}` });
    } else if (key === 'priority' && refCounts.priorityCount > 0) {
      dataValidations.push({ sqref: `${col}2:${col}${maxDvRow}`, formula1: `${quotedRef}!$C$2:$C$${refCounts.priorityCount + 1}` });
    }
  });

  return {
    name: sheetName,
    freezeTopRow: true,
    columnWidths: includeHiddenTaskId ? [...colWidths, 0.1] : colWidths,
    hiddenColumns: includeHiddenTaskId ? [columns.length] : undefined,
    rowHeights,
    dataValidations,
    rows,
  };
}

export async function buildExcelExportBundle(input: {
  context: ExcelEventContext;
  options: ExcelExportOptions;
  tasks: readonly ManagedTask[];
  exportedAt?: string;
}): Promise<ExcelExportBundle> {
  const { context, tasks } = input;
  const normalizedColumns = normalizeExcelColumnOptions(context, input.options.columns);
  const options: ExcelExportOptions = { ...input.options, columns: normalizedColumns };
  const exportedAt = input.exportedAt ?? new Date().toISOString();
  const columns = activeColumnKeys(normalizedColumns);
  const buckets = resolveSplitBuckets(context, options, tasks);
  const preview = computeSplitMatrixPreview(context, options, tasks);

  const dayDates: Record<string, string> = {};
  context.days.forEach((date, idx) => {
    dayDates[formatExcelDayLabel(idx + 1)] = date;
  });
  const hallNames = uniqueNonEmpty(context.halls.map(h => h.hallName));
  const summaryCopy = getExcelSummaryCopy(options.locale, {
    assignmentEnabled: context.assignmentEnabled,
    requireTaskProducts: context.requireTaskProducts,
  });

  const exportedFiles: ExcelExportedFile[] = [];
  for (let fileIndex = 0; fileIndex < buckets.length; fileIndex++) {
    const bucket = buckets[fileIndex];
    const filePreview = preview.files[fileIndex];
    const usedSheetNames = new Set<string>();

    const sheetSpecs: XlsxSheetSpec[] = [];
    const sheetScopes: Record<string, { eventDay?: string | null; hallName?: string }> = {};
    const fileTasks: ManagedTask[] = [];
    const initialRefName = sanitizeSheetName(
      summaryCopy.refSheetName,
      new Set([summaryCopy.sheetName.toLowerCase(), EXCEL_META_SHEET_NAME.toLowerCase()]),
      'Ref',
    );
    const refBuilt = buildReferenceSheet(context, options.locale, initialRefName);

    for (const sheetBucket of bucket.sheets) {
      const sheetName = sanitizeSheetName(sheetBucket.sheetLabel, usedSheetNames, 'Sheet');
      sheetScopes[sheetName] = {
        ...(sheetBucket.eventDay !== undefined ? { eventDay: sheetBucket.eventDay } : {}),
        ...(sheetBucket.hallName !== undefined ? { hallName: sheetBucket.hallName } : {}),
      };
      fileTasks.push(...sheetBucket.tasks);
      sheetSpecs.push(buildDataSheet({
        sheetName,
        context,
        options,
        columns,
        tasks: sheetBucket.tasks,
        refSheetName: initialRefName,
        refCounts: {
          hallCount: refBuilt.hallCount,
          dayCount: refBuilt.dayCount,
          priorityCount: refBuilt.priorityCount,
        },
      }));
    }

    const summarySheetName = sanitizeSheetName(summaryCopy.sheetName, usedSheetNames, 'Summary');
    const finalRefSheetName = sanitizeSheetName(initialRefName, usedSheetNames, 'Ref');
    refBuilt.spec.name = finalRefSheetName;
    if (finalRefSheetName !== initialRefName) {
      const oldPrefix = `${quoteSheetNameForFormula(initialRefName)}!`;
      const newPrefix = `${quoteSheetNameForFormula(finalRefSheetName)}!`;
      for (const spec of sheetSpecs) {
        if (!spec.dataValidations) continue;
        spec.dataValidations = spec.dataValidations.map(dv => ({
          ...dv,
          formula1: dv.formula1.startsWith(oldPrefix) ? newPrefix + dv.formula1.slice(oldPrefix.length) : dv.formula1,
        }));
      }
    }

    const exportedTasks: ExcelMetaTaskBaseline[] = fileTasks.map(({ row }) => ({
      taskId: row.taskId,
      eventDay: row.eventDay ?? null,
      hallName: row.hallName,
      boothCode: row.boothCode,
      customerName: row.customerName,
      itemName: row.itemName,
    }));

    const meta: ExcelWorkbookMeta = {
      format: 'sokubuy.excel.v1',
      eventId: context.eventId,
      eventName: context.eventName,
      locale: options.locale,
      exportMode: options.mode,
      exportedAt,
      baselineRevision: context.baselineRevision,
      splitMatrix: options.splitMatrix,
      columns: normalizedColumns,
      dayDates,
      hallNames,
      ...(options.isFilteredExport ? { isFilteredExport: true } : {}),
      ...(options.scopeDays?.length ? { scopeDays: [...options.scopeDays] } : {}),
      ...(options.scopeHalls?.length ? { scopeHalls: [...options.scopeHalls] } : {}),
      exportedTasks,
      sheetScopes,
    };

    const allSheets: XlsxSheetSpec[] = [
      ...sheetSpecs,
      buildSummarySheet(context, options, fileTasks, exportedAt, summarySheetName),
      refBuilt.spec,
      buildMetaSheet(meta),
    ];
    const bytes = await encodeXlsxWorkbook(allSheets);
    exportedFiles.push({
      fileName: filePreview.fileName,
      bytes,
      sheetNames: allSheets.map(s => s.name),
      rowCount: fileTasks.length,
    });
  }

  if (exportedFiles.length > 1) {
    const archiveBytes = await createZipArchive(
      exportedFiles.map(file => ({ name: file.fileName, data: file.bytes, compress: false })),
    );
    return {
      fileName: preview.archiveFileName,
      mimeType: 'application/zip',
      bytes: archiveBytes,
      isZip: true,
      files: exportedFiles,
      preview,
    };
  }

  const single = exportedFiles[0];
  return {
    fileName: single.fileName,
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    bytes: single.bytes,
    isZip: false,
    files: exportedFiles,
    preview,
  };
}
