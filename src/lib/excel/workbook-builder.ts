import { normalizeResolvedPriorityDisplayStyle } from '../../domain/priority.ts';
import { resolveBoothInfoUrl } from '../booth-info-url.ts';
import { createZipArchive } from '../zip-container.ts';
import type { ManagedTask } from '../task-management.ts';
import {
  EXCEL_EFF_QTY_HEADER,
  EXCEL_LINE_AMT_HEADER,
  EXCEL_LOOKUP_KEY_HEADER,
  EXCEL_META_SHEET_NAME,
  EXCEL_TASK_ID_HEADER,
  EXCEL_UNIQ_BOOTH_HEADER,
  formatEventDayToExcelLabel,
  formatExcelDayLabel,
  formatExcelPriority,
  getExcelColumnHeader,
  getExcelColumnHint,
  getExcelWorkbookCopy,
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
  type XlsxDefinedName,
  type XlsxSheetSpec,
} from './ooxml-xml.ts';
import {
  activeColumnKeys,
  computeSplitMatrixPreview,
  normalizeExcelColumnOptions,
  resolveSplitBuckets,
  uniqueNonEmpty,
} from './split-matrix.ts';
import {
  buildDictionaryAndTipsSheet,
  buildExistingCatalogSheet,
  buildMetaSheet,
  buildSummarySheet,
  type SummaryDataSheetRef,
} from './summary-sheets.ts';
import type {
  ExcelAudience,
  ExcelColumnKey,
  ExcelEventContext,
  ExcelExportBundle,
  ExcelExportedFile,
  ExcelExportOptions,
  ExcelMetaTaskBaseline,
  ExcelWorkbookMeta,
} from './types.ts';

const TEMPLATE_EMPTY_ROWS = 36;
const TASKS_EXTRA_BLANK_ROWS = 15;

function excelNormBoothExpr(cellRef: string): string {
  return `UPPER(SUBSTITUTE(SUBSTITUTE(SUBSTITUTE(SUBSTITUTE(${cellRef},"-","")," ",""),"　",""),"・",""))`;
}

function excelStrLiteral(raw: string): string {
  return `"${raw.replace(/"/gu, '""')}"`;
}

function isRequiredColumn(key: ExcelColumnKey, context: ExcelEventContext): boolean {
  switch (key) {
    case 'customerName':
    case 'day':
    case 'hall':
    case 'boothCode':
    case 'quantity':
      return true;
    case 'itemName':
      return context.requireTaskProducts;
    default:
      return false;
  }
}

function defaultColumnWidth(key: ExcelColumnKey): number {
  switch (key) {
    case 'customerName': return 15;
    case 'day': return 11;
    case 'hall': return 14;
    case 'boothCode': return 14;
    case 'boothName': return 18;
    case 'boothInfoUrl': return 26;
    case 'itemName': return 24;
    case 'referencePrice': return 15;
    case 'quantity': return 11;
    case 'maxPrice': return 14;
    case 'priority': return 12;
    case 'orderNote': return 26;
    case 'boothNote': return 24;
  }
}

function buildDataSheet(input: {
  sheetName: string;
  eventDay?: string | null;
  dayLabel?: string;
  hallName?: string;
  soleDayLabel?: string;
  soleHallName?: string;
  context: ExcelEventContext;
  options: ExcelExportOptions;
  audience: ExcelAudience;
  columns: readonly ExcelColumnKey[];
  tasks: readonly ManagedTask[];
  dictCounts: { dayCount: number; hallCount: number; priorityCount: number; customerCount: number };
  hasCatalogEntries: boolean;
}): { spec: XlsxSheetSpec; summaryRef: SummaryDataSheetRef } {
  const {
    sheetName,
    eventDay,
    dayLabel,
    hallName,
    soleDayLabel,
    soleHallName,
    context,
    options,
    audience,
    columns,
    tasks,
    dictCounts,
    hasCatalogEntries,
  } = input;

  const includeHiddenTaskId = options.mode === 'tasks';
  const effectivePriorityMode = options.columns.includePriority
    ? (options.columns.priorityTierOverride ?? context.priorityMode)
    : 'off';
  const copy = getExcelWorkbookCopy(options.locale, {
    eventName: context.eventName,
    audience,
    mode: options.mode,
    assignmentEnabled: context.assignmentEnabled,
    requireTaskProducts: context.requireTaskProducts,
  });

  const colIndexByKey = new Map<ExcelColumnKey, number>();
  columns.forEach((key, idx) => colIndexByKey.set(key, idx));
  const colLetterOf = (key: ExcelColumnKey): string | undefined => {
    const idx = colIndexByKey.get(key);
    return idx === undefined ? undefined : indexToColLetters(idx);
  };

  const dayCol = colLetterOf('day');
  const hallCol = colLetterOf('hall');
  const boothCol = colLetterOf('boothCode')!;
  const itemCol = colLetterOf('itemName')!;
  const priceCol = colLetterOf('referencePrice')!;
  const qtyCol = colLetterOf('quantity')!;

  const uniqColIdx = columns.length;
  const effQtyColIdx = columns.length + 1;
  const amtColIdx = columns.length + 2;
  const lookupKeyColIdx = columns.length + 3;
  const taskIdColIdx = columns.length + 4;
  const uniqCol = indexToColLetters(uniqColIdx);
  const effQtyCol = indexToColLetters(effQtyColIdx);
  const amtCol = indexToColLetters(amtColIdx);
  const lookupKeyCol = indexToColLetters(lookupKeyColIdx);

  const headers = columns.map(key => getExcelColumnHeader(key, options.locale, {
    audience,
    required: isRequiredColumn(key, context),
  }));
  const hints = columns.map(key => getExcelColumnHint(key, options.locale, {
    audience,
    requireTaskProducts: context.requireTaskProducts,
    priorityMode: effectivePriorityMode,
    priorityDisplayStyle: context.priorityDisplayStyle,
  }));

  const colWidths = columns.map((key, idx) => Math.max(defaultColumnWidth(key), measureDisplayWidth(headers[idx]) + 3));
  const hiddenColumns = includeHiddenTaskId
    ? [uniqColIdx, effQtyColIdx, amtColIdx, lookupKeyColIdx, taskIdColIdx]
    : [uniqColIdx, effQtyColIdx, amtColIdx, lookupKeyColIdx];
  const totalColCount = columns.length + hiddenColumns.length;

  const bannerRow: XlsxCellInput[] = [
    { kind: 'string', value: copy.dataBanner, style: XLSX_STYLE.BANNER },
    ...Array.from({ length: totalColCount - 1 }, () => ({ kind: 'empty' as const, style: XLSX_STYLE.BANNER })),
  ];
  const headerRow: XlsxCellInput[] = [
    ...columns.map((key, idx) => ({
      kind: 'string' as const,
      value: headers[idx],
      style: isRequiredColumn(key, context) ? XLSX_STYLE.HEADER_REQUIRED : XLSX_STYLE.HEADER_OPTIONAL,
    })),
    { kind: 'string', value: EXCEL_UNIQ_BOOTH_HEADER, style: XLSX_STYLE.HEADER_OPTIONAL },
    { kind: 'string', value: EXCEL_EFF_QTY_HEADER, style: XLSX_STYLE.HEADER_OPTIONAL },
    { kind: 'string', value: EXCEL_LINE_AMT_HEADER, style: XLSX_STYLE.HEADER_OPTIONAL },
    { kind: 'string', value: EXCEL_LOOKUP_KEY_HEADER, style: XLSX_STYLE.HEADER_OPTIONAL },
    ...(includeHiddenTaskId ? [{ kind: 'string' as const, value: EXCEL_TASK_ID_HEADER, style: XLSX_STYLE.HEADER_OPTIONAL }] : []),
  ];
  const hintRow: XlsxCellInput[] = [
    ...hints.map(h => ({ kind: 'string' as const, value: h, style: XLSX_STYLE.HINT })),
    ...Array.from({ length: hiddenColumns.length }, () => ({ kind: 'empty' as const, style: XLSX_STYLE.HINT })),
  ];

  const rows: XlsxCellInput[][] = [bannerRow, headerRow, hintRow];
  const rowHeights: Record<number, number> = { 1: 34, 2: 26, 3: 28 };

  const fallbackDayLit = excelStrLiteral(dayLabel ?? soleDayLabel ?? '');
  const fallbackHallLit = excelStrLiteral(hallName ?? soleHallName ?? '');

  const buildLookupKeyFormula = (rNum: number): string => {
    const bRef = `$${boothCol}${rNum}`;
    const dExpr = dayCol ? `IF($${dayCol}${rNum}="",${fallbackDayLit},$${dayCol}${rNum})` : fallbackDayLit;
    const hExpr = hallCol ? `IF($${hallCol}${rNum}="",${fallbackHallLit},$${hallCol}${rNum})` : fallbackHallLit;
    return `IF(${bRef}="","",${dExpr}&"|"&${hExpr}&"|"&${excelNormBoothExpr(bRef)})`;
  };
  const buildUniqBoothFormula = (rNum: number): string => {
    const bRef = `$${boothCol}${rNum}`;
    // Append &"" to every COUNTIFS criteria cell so blank cells never coerce to numeric 0 in Excel!
    const pairs: string[] = [];
    if (dayCol) pairs.push(`$${dayCol}$4:$${dayCol}${rNum},$${dayCol}${rNum}&""`);
    if (hallCol) pairs.push(`$${hallCol}$4:$${hallCol}${rNum},$${hallCol}${rNum}&""`);
    pairs.push(`$${boothCol}$4:$${boothCol}${rNum},${bRef}&""`);
    return `IF(${bRef}="","",IF(COUNTIFS(${pairs.join(',')})=1,1,0))`;
  };
  const buildEffQtyFormula = (rNum: number): string => {
    const qRef = `$${qtyCol}${rNum}`;
    return `IF($${boothCol}${rNum}="",0,IF(${qRef}="",1,N(${qRef})))`;
  };
  const buildLineAmtFormula = (rNum: number): string => {
    const pRef = `$${priceCol}${rNum}`;
    return `IF(OR($${boothCol}${rNum}="",NOT(ISNUMBER(${pRef}))),0,${pRef}*$${effQtyCol}${rNum})`;
  };

  const makeBlankTemplateRow = (rNum: number): XlsxCellInput[] => {
    const bRef = `$${boothCol}${rNum}`;
    const iRef = `$${itemCol}${rNum}`;
    const lkRef = `$${lookupKeyCol}${rNum}`;
    const cells: XlsxCellInput[] = columns.map((key): XlsxCellInput => {
      if (key === 'boothName' && hasCatalogEntries) {
        // Append &"" so empty catalog boothName cells evaluate to "" instead of numeric 0 in Excel!
        return {
          kind: 'formula',
          formula: `IF(${bRef}="","",IFERROR(INDEX(CatCircleCol,MATCH(${lkRef},CatNormBooth,0))&"",""))`,
          style: XLSX_STYLE.TEXT,
        };
      }
      if (key === 'boothInfoUrl') {
        if (hasCatalogEntries) {
          return {
            kind: 'formula',
            formula: `IF(${bRef}="","",IFERROR(INDEX(CatUrlCol,MATCH(${lkRef},CatNormBooth,0))&"",""))`,
            style: XLSX_STYLE.URL,
          };
        }
        return { kind: 'empty', style: XLSX_STYLE.URL };
      }
      if (key === 'referencePrice') {
        if (hasCatalogEntries) {
          return {
            kind: 'formula',
            formula: `IF(OR(${bRef}="",${iRef}=""),"",IFERROR(INDEX(CatPriceCol,MATCH(${lkRef}&"|"&${iRef},CatBoothProdKey,0)),""))`,
            style: XLSX_STYLE.YEN,
          };
        }
        return { kind: 'empty', style: XLSX_STYLE.YEN };
      }
      if (key === 'maxPrice') return { kind: 'empty', style: XLSX_STYLE.YEN };
      if (key === 'quantity') return { kind: 'empty', style: XLSX_STYLE.INTEGER };
      if (key === 'day' || key === 'priority') return { kind: 'empty', style: XLSX_STYLE.CENTER };
      return { kind: 'empty', style: XLSX_STYLE.TEXT };
    });
    cells.push(
      { kind: 'formula', formula: buildUniqBoothFormula(rNum), style: XLSX_STYLE.YEN },
      { kind: 'formula', formula: buildEffQtyFormula(rNum), style: XLSX_STYLE.YEN },
      { kind: 'formula', formula: buildLineAmtFormula(rNum), style: XLSX_STYLE.YEN },
      { kind: 'formula', formula: buildLookupKeyFormula(rNum), style: XLSX_STYLE.DEFAULT },
    );
    if (includeHiddenTaskId) cells.push({ kind: 'empty', style: XLSX_STYLE.DEFAULT });
    return cells;
  };

  if (options.mode === 'template') {
    for (let i = 0; i < TEMPLATE_EMPTY_ROWS; i++) {
      rows.push(makeBlankTemplateRow(4 + i));
    }
  } else {
    const seenBoothKeys = new Set<string>();
    for (let tIdx = 0; tIdx < tasks.length; tIdx++) {
      const { row } = tasks[tIdx];
      const rNum = 4 + tIdx;
      const boothDedupKey = `${dayCol ? (row.eventDay ?? '') : ''}::${hallCol ? row.hallName : ''}::${row.boothCode}`;
      const isFirstBoothOccurrence = seenBoothKeys.has(boothDedupKey) ? 0 : 1;
      seenBoothKeys.add(boothDedupKey);
      const cachedLineAmt = row.referenceUnitPriceMinor != null ? row.referenceUnitPriceMinor * row.quantityRequested : 0;

      // Populated task rows ALWAYS emit user-controlled fields as safe inlineStr / number (NEVER <f>).
      const cells: XlsxCellInput[] = columns.map((key, idx): XlsxCellInput => {
        switch (key) {
          case 'customerName': {
            const val = row.customerName ?? '';
            colWidths[idx] = Math.max(colWidths[idx], Math.min(24, measureDisplayWidth(val) + 3));
            return val ? { kind: 'string', value: val } : { kind: 'empty', style: XLSX_STYLE.TEXT };
          }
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
          case 'itemName': {
            const val = row.itemName ?? '';
            colWidths[idx] = Math.max(colWidths[idx], Math.min(38, measureDisplayWidth(val) + 3));
            return val ? { kind: 'string', value: val } : { kind: 'empty', style: XLSX_STYLE.TEXT };
          }
          case 'referencePrice':
            return row.referenceUnitPriceMinor != null
              ? { kind: 'number', value: row.referenceUnitPriceMinor, style: XLSX_STYLE.YEN }
              : { kind: 'empty', style: XLSX_STYLE.YEN };
          case 'quantity':
            return { kind: 'number', value: row.quantityRequested, style: XLSX_STYLE.INTEGER };
          case 'maxPrice':
            return row.maxUnitPriceMinor != null
              ? { kind: 'number', value: row.maxUnitPriceMinor, style: XLSX_STYLE.YEN }
              : { kind: 'empty', style: XLSX_STYLE.YEN };
          case 'priority': {
            const val = formatExcelPriority(row.priority ?? 'normal', options.locale, {
              mode: effectivePriorityMode,
              style: context.priorityDisplayStyle,
            });
            return val ? { kind: 'string', value: val, centered: true } : { kind: 'empty', style: XLSX_STYLE.CENTER };
          }
          case 'orderNote': {
            const val = row.note ?? '';
            colWidths[idx] = Math.max(colWidths[idx], Math.min(44, measureDisplayWidth(val) + 3));
            return val ? { kind: 'string', value: val } : { kind: 'empty', style: XLSX_STYLE.TEXT };
          }
          case 'boothNote': {
            const val = row.boothTaskNote?.text ?? '';
            colWidths[idx] = Math.max(colWidths[idx], Math.min(40, measureDisplayWidth(val) + 3));
            return val ? { kind: 'string', value: val } : { kind: 'empty', style: XLSX_STYLE.TEXT };
          }
        }
      });

      cells.push(
        { kind: 'formula', formula: buildUniqBoothFormula(rNum), cached: isFirstBoothOccurrence, style: XLSX_STYLE.YEN },
        { kind: 'formula', formula: buildEffQtyFormula(rNum), cached: row.quantityRequested, style: XLSX_STYLE.YEN },
        { kind: 'formula', formula: buildLineAmtFormula(rNum), cached: cachedLineAmt, style: XLSX_STYLE.YEN },
        { kind: 'formula', formula: buildLookupKeyFormula(rNum), style: XLSX_STYLE.DEFAULT },
      );
      if (includeHiddenTaskId) {
        cells.push(row.taskId ? { kind: 'string', value: row.taskId, style: XLSX_STYLE.DEFAULT } : { kind: 'empty' });
      }
      rows.push(cells);
    }

    const startExtra = 4 + tasks.length;
    for (let i = 0; i < TASKS_EXTRA_BLANK_ROWS; i++) {
      rows.push(makeBlankTemplateRow(startExtra + i));
    }
  }

  // Use workbook-level definedNames for cross-sheet Data Validation (prevents Excel Desktop repair warnings!).
  const lastDataRow = Math.max(200, rows.length + 100);
  const dataValidations: XlsxDataValidation[] = [];
  columns.forEach((key, idx) => {
    const col = indexToColLetters(idx);
    if (key === 'day' && dictCounts.dayCount > 0) {
      dataValidations.push({ sqref: `${col}4:${col}${lastDataRow}`, formula1: '=DictDays' });
    } else if (key === 'hall' && dictCounts.hallCount > 0) {
      dataValidations.push({ sqref: `${col}4:${col}${lastDataRow}`, formula1: '=DictHalls' });
    } else if (key === 'priority' && dictCounts.priorityCount > 0) {
      dataValidations.push({ sqref: `${col}4:${col}${lastDataRow}`, formula1: '=DictPriorities' });
    } else if (key === 'customerName' && audience === 'admin' && dictCounts.customerCount > 0) {
      dataValidations.push({ sqref: `${col}4:${col}${lastDataRow}`, formula1: '=DictCustomers' });
    } else if (key === 'itemName' && hasCatalogEntries) {
      const lkRef = `$${lookupKeyCol}4`;
      dataValidations.push({
        sqref: `${col}4:${col}${lastDataRow}`,
        formula1: `OFFSET(CatProdAnchor,MATCH(${lkRef},CatNormBooth,0),0,COUNTIF(CatNormBooth,${lkRef}),1)`,
      });
    }
  });

  const visibleLastCol = indexToColLetters(columns.length - 1);
  return {
    spec: {
      name: sheetName,
      freezeRow: 2,
      columnWidths: [...colWidths, ...hiddenColumns.map(() => 8)],
      hiddenColumns,
      rowHeights,
      merges: [`A1:${visibleLastCol}1`],
      dataValidations,
      rows,
    },
    summaryRef: {
      sheetName,
      eventDay,
      dayLabel: dayLabel ?? (!dayCol ? soleDayLabel : undefined),
      hallName: hallName ?? (!hallCol ? soleHallName : undefined),
      dayCol,
      hallCol,
      qtyCol: effQtyCol,
      uniqCol,
      amtCol,
      lastDataRow,
    },
  };
}

export async function buildExcelExportBundle(input: {
  context: ExcelEventContext;
  options: ExcelExportOptions;
  tasks: readonly ManagedTask[];
  exportedAt?: string;
}): Promise<ExcelExportBundle> {
  const { context, tasks } = input;
  const audience: ExcelAudience = input.options.audience ?? input.options.columns.audience ?? 'admin';
  const normalizedColumns = normalizeExcelColumnOptions(context, { ...input.options.columns, audience });
  const options: ExcelExportOptions = { ...input.options, audience, columns: normalizedColumns };
  const exportedAt = input.exportedAt ?? new Date().toISOString();
  const columns = activeColumnKeys(normalizedColumns);
  const buckets = resolveSplitBuckets(context, options, tasks);
  const preview = computeSplitMatrixPreview(context, options, tasks);

  const dayDates: Record<string, string> = {};
  context.days.forEach((date, idx) => {
    dayDates[formatExcelDayLabel(idx + 1)] = date;
  });
  const hallNames = uniqueNonEmpty(context.halls.map(h => h.hallName));
  const soleDayLabel = context.days.length === 1 ? formatExcelDayLabel(1) : undefined;
  const soleHallName = hallNames.length === 1 ? hallNames[0] : undefined;

  const copy = getExcelWorkbookCopy(options.locale, {
    eventName: context.eventName,
    audience,
    mode: options.mode,
    assignmentEnabled: context.assignmentEnabled,
    requireTaskProducts: context.requireTaskProducts,
  });

  const fontName = options.locale === 'ja' ? 'Yu Gothic UI' : 'Microsoft YaHei UI';
  const exportedFiles: ExcelExportedFile[] = [];

  for (let fileIndex = 0; fileIndex < buckets.length; fileIndex++) {
    const bucket = buckets[fileIndex];
    const filePreview = preview.files[fileIndex];

    // Reserve system sheet names FIRST so a hall named "汇总" / "集計" can never hijack the Summary sheet!
    const usedSheetNames = new Set<string>([EXCEL_META_SHEET_NAME.toLowerCase()]);
    const summarySheetName = sanitizeSheetName(copy.summarySheetName, usedSheetNames, 'Summary');
    const catalogSheetName = sanitizeSheetName(copy.catalogSheetName, usedSheetNames, 'Catalog');
    const dictSheetName = sanitizeSheetName(copy.dictionarySheetName, usedSheetNames, 'Options');
    const dataSheetNames = bucket.sheets.map(sheetBucket => sanitizeSheetName(sheetBucket.sheetLabel, usedSheetNames, 'Sheet'));

    const catalogBuilt = buildExistingCatalogSheet(context, options.locale, catalogSheetName, {
      dayLabel: bucket.dayLabel,
      hallName: bucket.hallName,
    });
    const dictBuilt = buildDictionaryAndTipsSheet(context, options, dictSheetName);

    const sheetSpecs: XlsxSheetSpec[] = [];
    const summaryRefs: SummaryDataSheetRef[] = [];
    const sheetScopes: Record<string, { eventDay?: string | null; hallName?: string }> = {};
    const fileTasks: ManagedTask[] = [];

    for (let sIdx = 0; sIdx < bucket.sheets.length; sIdx++) {
      const sheetBucket = bucket.sheets[sIdx];
      const sheetName = dataSheetNames[sIdx];
      sheetScopes[sheetName] = {
        ...(sheetBucket.eventDay !== undefined ? { eventDay: sheetBucket.eventDay } : {}),
        ...(sheetBucket.hallName !== undefined ? { hallName: sheetBucket.hallName } : {}),
      };
      fileTasks.push(...sheetBucket.tasks);
      const built = buildDataSheet({
        sheetName,
        eventDay: sheetBucket.eventDay,
        dayLabel: sheetBucket.dayLabel,
        hallName: sheetBucket.hallName,
        soleDayLabel,
        soleHallName,
        context,
        options,
        audience,
        columns,
        tasks: sheetBucket.tasks,
        dictCounts: {
          dayCount: dictBuilt.dayCount,
          hallCount: dictBuilt.hallCount,
          priorityCount: dictBuilt.priorityCount,
          customerCount: dictBuilt.customerCount,
        },
        hasCatalogEntries: catalogBuilt.rowCount > 0,
      });
      sheetSpecs.push(built.spec);
      summaryRefs.push(built.summaryRef);
    }

    const summaryBuilt = buildSummarySheet({
      context,
      options,
      fileTasks,
      sheetRefs: summaryRefs,
      summarySheetName,
    });

    const quotedCat = quoteSheetNameForFormula(catalogSheetName);
    const quotedDict = quoteSheetNameForFormula(dictSheetName);
    const catLastRow = catalogBuilt.lastRow;
    const definedNames: XlsxDefinedName[] = [
      { name: 'CatNormBooth', formula: `${quotedCat}!$H$4:$H$${catLastRow}` },
      { name: 'CatBoothProdKey', formula: `${quotedCat}!$I$4:$I$${catLastRow}` },
      { name: 'CatCircleCol', formula: `${quotedCat}!$D$4:$D$${catLastRow}` },
      { name: 'CatUrlCol', formula: `${quotedCat}!$E$4:$E$${catLastRow}` },
      { name: 'CatPriceCol', formula: `${quotedCat}!$G$4:$G$${catLastRow}` },
      { name: 'CatProdAnchor', formula: `${quotedCat}!$F$3` },
      ...(dictBuilt.dayCount > 0 ? [{ name: 'DictDays', formula: `${quotedDict}!$A$3:$A$${dictBuilt.dayCount + 2}` }] : []),
      ...(dictBuilt.hallCount > 0 ? [{ name: 'DictHalls', formula: `${quotedDict}!$B$3:$B$${dictBuilt.hallCount + 2}` }] : []),
      ...(dictBuilt.priorityCount > 0 ? [{ name: 'DictPriorities', formula: `${quotedDict}!$C$3:$C$${dictBuilt.priorityCount + 2}` }] : []),
      ...(audience === 'admin' && dictBuilt.customerCount > 0
        ? [{ name: 'DictCustomers', formula: `${quotedDict}!$D$3:$D$${dictBuilt.customerCount + 2}` }]
        : []),
    ];

    // Privacy guard: customer-audience workbooks never leak plaintext customerName into _sokubuy_meta.
    const exportedTasks: ExcelMetaTaskBaseline[] = audience === 'customer'
      ? fileTasks.map(({ row }) => ({
          taskId: row.taskId,
          eventDay: row.eventDay ?? null,
          hallName: row.hallName,
          boothCode: row.boothCode,
          customerName: '',
          itemName: row.itemName,
        }))
      : fileTasks.map(({ row }) => ({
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
      ...(context.teamName ? { teamName: context.teamName } : {}),
      locale: options.locale,
      audience,
      exportMode: options.mode,
      exportedAt,
      baselineRevision: context.baselineRevision,
      splitMatrix: options.splitMatrix,
      columns: normalizedColumns,
      ...(context.priorityDisplayStyle
        ? { priorityDisplayStyle: normalizeResolvedPriorityDisplayStyle(context.priorityDisplayStyle) }
        : {}),
      dayDates,
      hallNames,
      globalNoteCell: summaryBuilt.globalNoteCell,
      ...(options.isFilteredExport ? { isFilteredExport: true } : {}),
      ...(options.scopeDays?.length ? { scopeDays: [...options.scopeDays] } : {}),
      ...(options.scopeHalls?.length ? { scopeHalls: [...options.scopeHalls] } : {}),
      exportedTasks,
      sheetScopes,
    };

    const allSheets: XlsxSheetSpec[] = [
      ...sheetSpecs,
      summaryBuilt.spec,
      catalogBuilt.spec,
      dictBuilt.spec,
      buildMetaSheet(meta),
    ];
    const bytes = await encodeXlsxWorkbook(allSheets, {
      fontName,
      definedNames,
      fullCalcOnLoad: true,
    });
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
