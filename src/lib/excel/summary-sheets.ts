import { taskBoothGroup, type ManagedTask } from '../task-management.ts';
import {
  EXCEL_META_SHEET_NAME,
  excelPriorityDropdownLabels,
  formatEventDayToExcelLabel,
  formatExcelDayLabel,
  getExcelWorkbookCopy,
} from './bilingual-dictionary.ts';
import {
  quoteSheetNameForFormula,
  XLSX_STYLE,
  type XlsxCellInput,
  type XlsxSheetSpec,
} from './ooxml-xml.ts';
import { uniqueNonEmpty } from './split-matrix.ts';
import type {
  ExcelAudience,
  ExcelEventContext,
  ExcelExistingCatalogItem,
  ExcelExportOptions,
  ExcelLocale,
  ExcelWorkbookMeta,
} from './types.ts';

const META_JSON_CHUNK_SIZE = 24_000;
const MAX_CATALOG_SHEET_ROWS = 2_000;

export type SummaryDataSheetRef = {
  sheetName: string;
  eventDay?: string | null;
  dayLabel?: string;
  hallName?: string;
  dayCol?: string;
  hallCol?: string;
  qtyCol: string;
  uniqCol: string;
  amtCol: string;
  lastDataRow: number;
};

function escapeExcelFormulaLiteral(raw: string): string {
  return raw.replace(/"/gu, '""');
}

export function normalizeBoothForExcelLookup(code: string): string {
  return code
    .replace(/-/gu, '')
    .replace(/ /gu, '')
    .replace(/\u3000/gu, '')
    .replace(/・/gu, '')
    .toUpperCase();
}

function buildMultiSheetMetricFormula(
  refs: readonly SummaryDataSheetRef[],
  metric: 'uniqCol' | 'qtyCol' | 'amtCol',
  filter?: { dayLabel?: string; hallName?: string },
): string {
  const terms: string[] = [];
  for (const ref of refs) {
    if (filter?.dayLabel && ref.dayLabel && ref.dayLabel !== filter.dayLabel) continue;
    if (filter?.hallName && ref.hallName !== undefined && ref.hallName !== filter.hallName) continue;

    const q = quoteSheetNameForFormula(ref.sheetName);
    const col = ref[metric];
    const sumRange = `${q}!$${col}$4:$${col}$${ref.lastDataRow}`;

    const criteria: string[] = [];
    if (filter?.dayLabel && !ref.dayLabel) {
      if (!ref.dayCol) continue;
      criteria.push(`${q}!$${ref.dayCol}$4:$${ref.dayCol}$${ref.lastDataRow},"${escapeExcelFormulaLiteral(filter.dayLabel)}"`);
    }
    if (filter?.hallName && ref.hallName === undefined) {
      if (!ref.hallCol) continue;
      criteria.push(`${q}!$${ref.hallCol}$4:$${ref.hallCol}$${ref.lastDataRow},"${escapeExcelFormulaLiteral(filter.hallName)}"`);
    }

    if (criteria.length === 0) {
      terms.push(`SUM(${sumRange})`);
    } else {
      terms.push(`SUMIFS(${sumRange},${criteria.join(',')})`);
    }
  }
  return terms.length > 0 ? terms.join('+') : '0';
}

function summarizeTaskMetrics(tasks: readonly ManagedTask[]): { booths: number; qty: number; amount: number } {
  const booths = new Set<string>();
  let qty = 0;
  let amount = 0;
  for (const { row } of tasks) {
    booths.add(taskBoothGroup(row));
    qty += row.quantityRequested;
    if (row.referenceUnitPriceMinor != null) {
      amount += row.referenceUnitPriceMinor * row.quantityRequested;
    }
  }
  return { booths: booths.size, qty, amount };
}

export function buildSummarySheet(input: {
  context: ExcelEventContext;
  options: ExcelExportOptions;
  fileTasks: readonly ManagedTask[];
  sheetRefs: readonly SummaryDataSheetRef[];
  summarySheetName: string;
}): { spec: XlsxSheetSpec; globalNoteCell: string } {
  const { context, options, fileTasks, sheetRefs, summarySheetName } = input;
  const audience: ExcelAudience = options.audience ?? options.columns.audience ?? 'admin';
  const copy = getExcelWorkbookCopy(options.locale, {
    eventName: context.eventName,
    audience,
    mode: options.mode,
    assignmentEnabled: context.assignmentEnabled,
    requireTaskProducts: context.requireTaskProducts,
  });

  const grand = summarizeTaskMetrics(fileTasks);
  const rows: XlsxCellInput[][] = [
    [
      { kind: 'string', value: copy.summaryBanner, style: XLSX_STYLE.BANNER },
      { kind: 'empty', style: XLSX_STYLE.BANNER },
      { kind: 'empty', style: XLSX_STYLE.BANNER },
      { kind: 'empty', style: XLSX_STYLE.BANNER },
    ],
    copy.grandTotalHeaders.map(h => ({ kind: 'string' as const, value: h, style: XLSX_STYLE.HEADER_REQUIRED })),
    [
      { kind: 'string', value: copy.grandTotalLabel, style: XLSX_STYLE.SECTION_HEADER },
      { kind: 'formula', formula: buildMultiSheetMetricFormula(sheetRefs, 'uniqCol'), cached: grand.booths, style: XLSX_STYLE.GRAND_TOTAL_NUM },
      { kind: 'formula', formula: buildMultiSheetMetricFormula(sheetRefs, 'qtyCol'), cached: grand.qty, style: XLSX_STYLE.GRAND_TOTAL_NUM },
      { kind: 'formula', formula: buildMultiSheetMetricFormula(sheetRefs, 'amtCol'), cached: grand.amount, style: XLSX_STYLE.GRAND_TOTAL_NUM },
    ],
    [{ kind: 'empty' }, { kind: 'empty' }, { kind: 'empty' }, { kind: 'empty' }],
    copy.groupHeaders.map(h => ({ kind: 'string' as const, value: h, style: XLSX_STYLE.SECTION_HEADER })),
  ];

  // Build hierarchical schedule: Level 1 = Day (with ISO calendar date), Level 2 = Raw Hall name
  const knownDays = uniqueNonEmpty([...context.days, ...fileTasks.map(t => t.row.eventDay)]);
  const allKnownHalls = uniqueNonEmpty([...context.halls.map(h => h.hallName), ...fileTasks.map(t => t.row.hallName)]);

  if (knownDays.length > 0) {
    knownDays.forEach(isoDate => {
      const dayCode = formatEventDayToExcelLabel(isoDate, context.days);
      const dayDisplay = `${dayCode} (${isoDate})`;
      const dayTasks = fileTasks.filter(t => t.row.eventDay === isoDate);
      const dayStats = summarizeTaskMetrics(dayTasks);
      rows.push([
        { kind: 'string', value: `▼ ${dayDisplay}`, style: XLSX_STYLE.SECTION_HEADER },
        { kind: 'formula', formula: buildMultiSheetMetricFormula(sheetRefs, 'uniqCol', { dayLabel: dayCode }), cached: dayStats.booths, style: XLSX_STYLE.YEN },
        { kind: 'formula', formula: buildMultiSheetMetricFormula(sheetRefs, 'qtyCol', { dayLabel: dayCode }), cached: dayStats.qty, style: XLSX_STYLE.YEN },
        { kind: 'formula', formula: buildMultiSheetMetricFormula(sheetRefs, 'amtCol', { dayLabel: dayCode }), cached: dayStats.amount, style: XLSX_STYLE.YEN },
      ]);

      const dayHalls = uniqueNonEmpty([
        ...context.halls.filter(h => h.day === isoDate).map(h => h.hallName),
        ...dayTasks.map(t => t.row.hallName),
      ]);
      const hallsToShow = dayHalls.length > 0 ? dayHalls : allKnownHalls;
      for (const hallRaw of hallsToShow) {
        const hallTasks = dayTasks.filter(t => t.row.hallName === hallRaw);
        const hallStats = summarizeTaskMetrics(hallTasks);
        rows.push([
          { kind: 'string', value: `└ ${hallRaw}`, style: XLSX_STYLE.SUB_INDENT },
          { kind: 'formula', formula: buildMultiSheetMetricFormula(sheetRefs, 'uniqCol', { dayLabel: dayCode, hallName: hallRaw }), cached: hallStats.booths, style: XLSX_STYLE.YEN },
          { kind: 'formula', formula: buildMultiSheetMetricFormula(sheetRefs, 'qtyCol', { dayLabel: dayCode, hallName: hallRaw }), cached: hallStats.qty, style: XLSX_STYLE.YEN },
          { kind: 'formula', formula: buildMultiSheetMetricFormula(sheetRefs, 'amtCol', { dayLabel: dayCode, hallName: hallRaw }), cached: hallStats.amount, style: XLSX_STYLE.YEN },
        ]);
      }
    });
  } else if (allKnownHalls.length > 0) {
    for (const hallRaw of allKnownHalls) {
      const hallTasks = fileTasks.filter(t => t.row.hallName === hallRaw);
      const hallStats = summarizeTaskMetrics(hallTasks);
      rows.push([
        { kind: 'string', value: `└ ${hallRaw}`, style: XLSX_STYLE.SUB_INDENT },
        { kind: 'formula', formula: buildMultiSheetMetricFormula(sheetRefs, 'uniqCol', { hallName: hallRaw }), cached: hallStats.booths, style: XLSX_STYLE.YEN },
        { kind: 'formula', formula: buildMultiSheetMetricFormula(sheetRefs, 'qtyCol', { hallName: hallRaw }), cached: hallStats.qty, style: XLSX_STYLE.YEN },
        { kind: 'formula', formula: buildMultiSheetMetricFormula(sheetRefs, 'amtCol', { hallName: hallRaw }), cached: hallStats.amount, style: XLSX_STYLE.YEN },
      ]);
    }
  }

  rows.push([{ kind: 'empty' }, { kind: 'empty' }, { kind: 'empty' }, { kind: 'empty' }]);

  const titleRowIdx = rows.length + 1;
  rows.push([
    { kind: 'string', value: copy.globalNoteTitle, style: XLSX_STYLE.SECTION_HEADER },
    { kind: 'empty', style: XLSX_STYLE.SECTION_HEADER },
    { kind: 'empty', style: XLSX_STYLE.SECTION_HEADER },
    { kind: 'empty', style: XLSX_STYLE.SECTION_HEADER },
  ]);

  const bodyRowIdx = rows.length + 1;
  rows.push([
    { kind: 'empty', style: XLSX_STYLE.NOTE_INPUT },
    { kind: 'empty', style: XLSX_STYLE.NOTE_INPUT },
    { kind: 'empty', style: XLSX_STYLE.NOTE_INPUT },
    { kind: 'empty', style: XLSX_STYLE.NOTE_INPUT },
  ]);

  const merges = [
    'A1:D1',
    `A${titleRowIdx}:D${titleRowIdx}`,
    `A${bodyRowIdx}:D${bodyRowIdx}`,
  ];
  const rowHeights: Record<number, number> = {
    1: 34,
    2: 26,
    3: 28,
    [titleRowIdx]: 26,
    [bodyRowIdx]: 72,
  };

  return {
    spec: {
      name: summarySheetName,
      freezeRow: 2,
      columnWidths: [32, 18, 18, 22],
      rowHeights,
      merges,
      rows,
    },
    globalNoteCell: `${summarySheetName}!A${bodyRowIdx}`,
  };
}

export function buildExistingCatalogSheet(
  context: ExcelEventContext,
  locale: ExcelLocale,
  sheetName: string,
  fileScope?: { dayLabel?: string; hallName?: string },
): { spec: XlsxSheetSpec; rowCount: number; lastRow: number } {
  const copy = getExcelWorkbookCopy(locale, {
    eventName: context.eventName,
    audience: 'admin',
    mode: 'template',
    assignmentEnabled: context.assignmentEnabled,
    requireTaskProducts: context.requireTaskProducts,
  });

  // Deduplicate public booth+product rows and sort by (dayLabel, hallName, normBooth, itemName)
  // so OFFSET/MATCH/COUNTIF blocks per (day, hall, booth) are strictly contiguous and collision-free across days/halls.
  const seen = new Set<string>();
  const normalizedItems: (ExcelExistingCatalogItem & { dayLabel: string; normBooth: string; lookupKey: string })[] = [];
  for (const item of context.existingCatalog ?? []) {
    const boothCode = item.boothCode.trim();
    if (!boothCode) continue;
    const dayLabel = formatEventDayToExcelLabel(item.day, context.days);
    if (fileScope?.dayLabel && dayLabel && dayLabel !== fileScope.dayLabel) continue;
    if (fileScope?.hallName !== undefined && item.hallName !== fileScope.hallName) continue;
    const normBooth = normalizeBoothForExcelLookup(boothCode);
    const lookupKey = `${dayLabel}|${item.hallName}|${normBooth}`;
    const dedupKey = `${lookupKey}::${item.itemName.trim()}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    normalizedItems.push({ ...item, boothCode, dayLabel, normBooth, lookupKey });
    if (normalizedItems.length >= MAX_CATALOG_SHEET_ROWS) break;
  }
  normalizedItems.sort((a, b) =>
    a.lookupKey.localeCompare(b.lookupKey)
    || a.itemName.localeCompare(b.itemName),
  );

  const rows: XlsxCellInput[][] = [
    [
      { kind: 'string', value: copy.catalogBanner, style: XLSX_STYLE.BANNER },
      ...Array.from({ length: 8 }, () => ({ kind: 'empty' as const, style: XLSX_STYLE.BANNER })),
    ],
    [
      { kind: 'string', value: copy.catalogSubtitle, style: XLSX_STYLE.HINT },
      ...Array.from({ length: 8 }, () => ({ kind: 'empty' as const, style: XLSX_STYLE.HINT })),
    ],
    copy.catalogHeaders.map(h => ({ kind: 'string' as const, value: h, style: XLSX_STYLE.SECTION_HEADER })),
  ];

  for (const item of normalizedItems) {
    rows.push([
      item.dayLabel ? { kind: 'string', value: item.dayLabel, centered: true } : { kind: 'empty', style: XLSX_STYLE.CENTER },
      item.hallName ? { kind: 'string', value: item.hallName } : { kind: 'empty', style: XLSX_STYLE.TEXT },
      { kind: 'string', value: item.boothCode },
      item.boothName ? { kind: 'string', value: item.boothName } : { kind: 'string', value: '', style: XLSX_STYLE.TEXT },
      item.boothInfoUrl ? { kind: 'string', value: item.boothInfoUrl, isUrl: true } : { kind: 'string', value: '', style: XLSX_STYLE.URL },
      item.itemName ? { kind: 'string', value: item.itemName } : { kind: 'string', value: '', style: XLSX_STYLE.TEXT },
      // CRITICAL (Wave 2-B): emit empty string (NOT empty cell) when price is null so Excel INDEX(...) evaluates to "" instead of numeric 0!
      item.referenceUnitPriceMinor != null
        ? { kind: 'number', value: item.referenceUnitPriceMinor, style: XLSX_STYLE.YEN }
        : { kind: 'string', value: '', style: XLSX_STYLE.YEN },
      { kind: 'string', value: item.lookupKey },
      { kind: 'string', value: `${item.lookupKey}|${item.itemName}` },
    ]);
  }

  const lastRow = Math.max(4, 3 + normalizedItems.length);
  return {
    spec: {
      name: sheetName,
      freezeRow: 3,
      columnWidths: [11, 14, 14, 18, 28, 26, 16, 8, 8],
      hiddenColumns: [7, 8],
      rowHeights: { 1: 34, 2: 24, 3: 24 },
      merges: ['A1:G1', 'A2:G2'],
      rows,
    },
    rowCount: normalizedItems.length,
    lastRow,
  };
}

export function buildDictionaryAndTipsSheet(
  context: ExcelEventContext,
  options: ExcelExportOptions,
  sheetName: string,
): { spec: XlsxSheetSpec; dayCount: number; hallCount: number; priorityCount: number; customerCount: number } {
  const audience: ExcelAudience = options.audience ?? options.columns.audience ?? 'admin';
  const isAdmin = audience === 'admin';
  const copy = getExcelWorkbookCopy(options.locale, {
    eventName: context.eventName,
    audience,
    mode: options.mode,
    assignmentEnabled: context.assignmentEnabled,
    requireTaskProducts: context.requireTaskProducts,
  });

  const dayLabels = context.days.map((_, idx) => formatExcelDayLabel(idx + 1));
  const hallNames = uniqueNonEmpty(context.halls.map(h => h.hallName));
  const effectivePriorityMode = options.columns.includePriority
    ? (options.columns.priorityTierOverride ?? context.priorityMode)
    : 'off';
  const priorityLabels = excelPriorityDropdownLabels(effectivePriorityMode, options.locale, context.priorityDisplayStyle);
  const customers = isAdmin ? uniqueNonEmpty(context.existingCustomers ?? []).slice(0, 200) : [];
  const tips = copy.keyboardTips;

  const headers = isAdmin ? copy.dictionaryHeadersAdmin : copy.dictionaryHeadersCustomer;
  const colWidths = isAdmin ? [14, 16, 16, 18, 90] : [14, 16, 18, 90];
  const lastMergeCol = isAdmin ? 'E' : 'D';

  const rows: XlsxCellInput[][] = [
    [
      { kind: 'string', value: copy.dictionaryBanner, style: XLSX_STYLE.BANNER },
      ...Array.from({ length: headers.length - 1 }, () => ({ kind: 'empty' as const, style: XLSX_STYLE.BANNER })),
    ],
    headers.map(h => ({ kind: 'string' as const, value: h, style: XLSX_STYLE.SECTION_HEADER })),
  ];

  const dataRowCount = Math.max(dayLabels.length, hallNames.length, priorityLabels.length, customers.length, tips.length, 1);
  const rowHeights: Record<number, number> = { 1: 34, 2: 26 };
  for (let i = 0; i < dataRowCount; i++) {
    rowHeights[i + 3] = 26;
    const row: XlsxCellInput[] = [
      dayLabels[i] ? { kind: 'string', value: dayLabels[i], centered: true } : { kind: 'empty', style: XLSX_STYLE.CENTER },
      hallNames[i] ? { kind: 'string', value: hallNames[i] } : { kind: 'empty', style: XLSX_STYLE.TEXT },
      priorityLabels[i] ? { kind: 'string', value: priorityLabels[i], centered: true } : { kind: 'empty', style: XLSX_STYLE.CENTER },
    ];
    if (isAdmin) {
      row.push(customers[i] ? { kind: 'string', value: customers[i] } : { kind: 'empty', style: XLSX_STYLE.TEXT });
    }
    row.push(tips[i] ? { kind: 'string', value: tips[i] } : { kind: 'empty', style: XLSX_STYLE.TEXT });
    rows.push(row);
  }

  return {
    spec: {
      name: sheetName,
      freezeRow: 2,
      columnWidths: colWidths,
      rowHeights,
      merges: [`A1:${lastMergeCol}1`],
      rows,
    },
    dayCount: dayLabels.length,
    hallCount: hallNames.length,
    priorityCount: priorityLabels.length,
    customerCount: customers.length,
  };
}

export function buildMetaSheet(meta: ExcelWorkbookMeta): XlsxSheetSpec {
  const encoded = JSON.stringify(meta);
  const rows: XlsxCellInput[][] = [
    [
      { kind: 'string', value: 'key', style: XLSX_STYLE.DEFAULT },
      { kind: 'string', value: 'value', style: XLSX_STYLE.DEFAULT },
    ],
  ];
  for (let offset = 0, idx = 0; offset < encoded.length; offset += META_JSON_CHUNK_SIZE, idx++) {
    rows.push([
      { kind: 'string', value: `meta_chunk_${idx}`, style: XLSX_STYLE.DEFAULT },
      { kind: 'string', value: encoded.slice(offset, offset + META_JSON_CHUNK_SIZE), style: XLSX_STYLE.DEFAULT },
    ]);
  }
  return {
    name: EXCEL_META_SHEET_NAME,
    state: 'veryHidden',
    columnWidths: [16, 40],
    rows,
  };
}
