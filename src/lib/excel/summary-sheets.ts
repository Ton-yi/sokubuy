import { taskBoothGroup, type ManagedTask } from '../task-management.ts';
import {
  EXCEL_META_SHEET_NAME,
  excelPriorityDropdownLabels,
  formatExcelDayLabel,
  getExcelSummaryCopy,
} from './bilingual-dictionary.ts';
import { XLSX_STYLE, type XlsxCellInput, type XlsxSheetSpec } from './ooxml-xml.ts';
import { uniqueNonEmpty } from './split-matrix.ts';
import type { ExcelEventContext, ExcelExportOptions, ExcelWorkbookMeta } from './types.ts';

const META_JSON_CHUNK_SIZE = 24_000;

export function buildReferenceSheet(
  context: ExcelEventContext,
  locale: ExcelExportOptions['locale'],
  refSheetName: string,
): { spec: XlsxSheetSpec; hallCount: number; dayCount: number; priorityCount: number } {
  const copy = getExcelSummaryCopy(locale, {
    assignmentEnabled: context.assignmentEnabled,
    requireTaskProducts: context.requireTaskProducts,
  });
  const hallNames = uniqueNonEmpty(context.halls.map(h => h.hallName));
  const dayLabels = context.days.map((_, idx) => formatExcelDayLabel(idx + 1));
  const priorityLabels = excelPriorityDropdownLabels(context.priorityMode, locale);
  const sampleBooths = uniqueNonEmpty(context.halls.flatMap(h => h.sampleBoothCodes ?? [])).slice(0, 60);
  const rowCount = Math.max(hallNames.length, dayLabels.length, priorityLabels.length, sampleBooths.length, 1);

  const rows: XlsxCellInput[][] = [
    [
      { kind: 'string', value: copy.refHallHeader, style: XLSX_STYLE.HEADER },
      { kind: 'string', value: copy.refDayHeader, style: XLSX_STYLE.HEADER },
      { kind: 'string', value: copy.refPriorityHeader, style: XLSX_STYLE.HEADER },
      { kind: 'string', value: copy.refSampleBoothHeader, style: XLSX_STYLE.HEADER },
    ],
  ];

  for (let i = 0; i < rowCount; i++) {
    rows.push([
      hallNames[i] ? { kind: 'string', value: hallNames[i], style: XLSX_STYLE.TEXT } : { kind: 'empty' },
      dayLabels[i] ? { kind: 'string', value: dayLabels[i], style: XLSX_STYLE.CENTER } : { kind: 'empty' },
      priorityLabels[i] ? { kind: 'string', value: priorityLabels[i], style: XLSX_STYLE.CENTER } : { kind: 'empty' },
      sampleBooths[i] ? { kind: 'string', value: sampleBooths[i], style: XLSX_STYLE.TEXT } : { kind: 'empty' },
    ]);
  }

  return {
    spec: {
      name: refSheetName,
      freezeTopRow: true,
      columnWidths: [22, 14, 14, 18],
      rows,
    },
    hallCount: hallNames.length,
    dayCount: dayLabels.length,
    priorityCount: priorityLabels.length,
  };
}

function formatJstTimestamp(iso: string): string {
  const epoch = Date.parse(iso);
  if (!Number.isFinite(epoch)) return iso;
  const jst = new Date(epoch + 9 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${jst.getUTCFullYear()}-${pad(jst.getUTCMonth() + 1)}-${pad(jst.getUTCDate())} ${pad(jst.getUTCHours())}:${pad(jst.getUTCMinutes())} JST`;
}

export function buildSummarySheet(
  context: ExcelEventContext,
  options: ExcelExportOptions,
  fileTasks: readonly ManagedTask[],
  exportedAt: string,
  summarySheetName: string,
): XlsxSheetSpec {
  const copy = getExcelSummaryCopy(options.locale, {
    assignmentEnabled: context.assignmentEnabled,
    requireTaskProducts: context.requireTaskProducts,
  });

  const booths = new Set<string>();
  let knownBudget = 0n;
  let knownCount = 0;
  let pendingPriceCount = 0;
  for (const { row } of fileTasks) {
    booths.add(taskBoothGroup(row));
    if (row.referenceUnitPriceMinor == null) {
      pendingPriceCount += 1;
    } else {
      knownCount += 1;
      knownBudget += BigInt(row.referenceUnitPriceMinor) * BigInt(row.quantityRequested);
    }
  }
  const budgetText = options.mode === 'template'
    ? '—'
    : (knownCount === 0 && pendingPriceCount > 0 ? (options.locale === 'ja' ? '価格未定' : '待补价') : `¥${knownBudget.toLocaleString('en-US')}`);

  const rows: XlsxCellInput[][] = [];
  const merges: string[] = [];
  const rowHeights: Record<number, number> = {};

  rows.push([{ kind: 'string', value: copy.title, style: XLSX_STYLE.SUMMARY_TITLE }]);
  merges.push('A1:D1');
  rowHeights[1] = 28;

  const kvPairs: readonly [string, XlsxCellInput][] = [
    [copy.eventLabel, { kind: 'string', value: context.eventName, style: XLSX_STYLE.SUMMARY_VALUE }],
    [copy.modeLabel, { kind: 'string', value: options.mode === 'template' ? copy.modeTemplate : copy.modeTasks, style: XLSX_STYLE.SUMMARY_VALUE }],
    [copy.exportedAtLabel, { kind: 'string', value: formatJstTimestamp(exportedAt), style: XLSX_STYLE.SUMMARY_VALUE }],
    [copy.scopeLabel, { kind: 'string', value: options.scopeLabel || (options.locale === 'ja' ? '全範囲' : '当前导出范围'), style: XLSX_STYLE.SUMMARY_VALUE }],
    [copy.taskCountLabel, { kind: 'number', value: fileTasks.length, style: XLSX_STYLE.INTEGER }],
    [copy.boothCountLabel, { kind: 'number', value: booths.size, style: XLSX_STYLE.INTEGER }],
    [copy.knownBudgetLabel, { kind: 'string', value: budgetText, style: XLSX_STYLE.SUMMARY_VALUE }],
    [copy.pendingPriceLabel, { kind: 'number', value: pendingPriceCount, style: XLSX_STYLE.INTEGER }],
  ];
  for (const [label, valueCell] of kvPairs) {
    const r = rows.length + 1;
    rows.push([
      { kind: 'string', value: label, style: XLSX_STYLE.SUMMARY_LABEL },
      valueCell,
      { kind: 'empty', style: XLSX_STYLE.SUMMARY_VALUE },
      { kind: 'empty', style: XLSX_STYLE.SUMMARY_VALUE },
    ]);
    merges.push(`B${r}:D${r}`);
  }

  rows.push([{ kind: 'empty' }]);

  const dayHeadRow = rows.length + 1;
  rows.push([
    { kind: 'string', value: copy.dayScheduleHeading, style: XLSX_STYLE.SUMMARY_LABEL },
    { kind: 'empty', style: XLSX_STYLE.SUMMARY_LABEL },
    { kind: 'empty', style: XLSX_STYLE.SUMMARY_LABEL },
    { kind: 'empty', style: XLSX_STYLE.SUMMARY_LABEL },
  ]);
  merges.push(`A${dayHeadRow}:D${dayHeadRow}`);
  rows.push([
    { kind: 'string', value: copy.dayCodeCol, style: XLSX_STYLE.HEADER },
    { kind: 'string', value: copy.dayDateCol, style: XLSX_STYLE.HEADER },
  ]);
  if (context.days.length > 0) {
    context.days.forEach((date, idx) => {
      rows.push([
        { kind: 'string', value: formatExcelDayLabel(idx + 1), style: XLSX_STYLE.CENTER },
        { kind: 'string', value: date, style: XLSX_STYLE.SUMMARY_VALUE },
      ]);
    });
  } else {
    rows.push([
      { kind: 'string', value: '—', style: XLSX_STYLE.CENTER },
      { kind: 'string', value: options.locale === 'ja' ? '日程未設定' : '未设定日期', style: XLSX_STYLE.SUMMARY_VALUE },
    ]);
  }

  rows.push([{ kind: 'empty' }]);

  const guideHeadRow = rows.length + 1;
  rows.push([
    { kind: 'string', value: copy.guideHeading, style: XLSX_STYLE.SUMMARY_LABEL },
    { kind: 'empty', style: XLSX_STYLE.SUMMARY_LABEL },
    { kind: 'empty', style: XLSX_STYLE.SUMMARY_LABEL },
    { kind: 'empty', style: XLSX_STYLE.SUMMARY_LABEL },
  ]);
  merges.push(`A${guideHeadRow}:D${guideHeadRow}`);
  for (const line of copy.guideLines) {
    const r = rows.length + 1;
    rows.push([{ kind: 'string', value: line, style: XLSX_STYLE.HINT }]);
    merges.push(`A${r}:D${r}`);
  }

  rows.push([{ kind: 'empty' }]);

  // Footer: two-row Global Note input block
  const noteHeaderRow = rows.length + 1;
  rows.push([
    { kind: 'string', value: copy.globalNoteHeading, style: XLSX_STYLE.NOTE_HEADER },
    { kind: 'empty', style: XLSX_STYLE.NOTE_HEADER },
    { kind: 'empty', style: XLSX_STYLE.NOTE_HEADER },
    { kind: 'empty', style: XLSX_STYLE.NOTE_HEADER },
  ]);
  merges.push(`A${noteHeaderRow}:D${noteHeaderRow}`);
  rowHeights[noteHeaderRow] = 24;

  const noteRow1 = rows.length + 1;
  rows.push([
    { kind: 'string', value: copy.globalNotePlaceholder, style: XLSX_STYLE.NOTE_INPUT },
    { kind: 'empty', style: XLSX_STYLE.NOTE_INPUT },
    { kind: 'empty', style: XLSX_STYLE.NOTE_INPUT },
    { kind: 'empty', style: XLSX_STYLE.NOTE_INPUT },
  ]);
  merges.push(`A${noteRow1}:D${noteRow1}`);
  rowHeights[noteRow1] = 28;

  const noteRow2 = rows.length + 1;
  rows.push([
    { kind: 'empty', style: XLSX_STYLE.NOTE_INPUT },
    { kind: 'empty', style: XLSX_STYLE.NOTE_INPUT },
    { kind: 'empty', style: XLSX_STYLE.NOTE_INPUT },
    { kind: 'empty', style: XLSX_STYLE.NOTE_INPUT },
  ]);
  merges.push(`A${noteRow2}:D${noteRow2}`);
  rowHeights[noteRow2] = 28;

  return {
    name: summarySheetName,
    columnWidths: [24, 24, 18, 22],
    rowHeights,
    merges,
    rows,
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
