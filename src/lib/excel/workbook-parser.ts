import { DEFAULT_PRIORITY_DISPLAY_STYLE, decodeResolvedPriorityDisplayStyle, type ResolvedPriorityDisplayStyle } from '../../domain/priority.ts';
import { normalizeBoothInfoUrl } from '../booth-info-url.ts';
import { isZipMagic, readZipArchive } from '../zip-container.ts';
import {
  EXCEL_META_SHEET_NAME,
  GLOBAL_NOTE_PLACEHOLDERS,
  isExcelHintRowValues,
  isNonDataSheetName,
  isSummarySheetName,
  parseExcelDayLabel,
  parseExcelPriority,
  recognizeExcelHeader,
  type ExcelRecognizedHeader,
} from './bilingual-dictionary.ts';
import { decodeXlsxWorkbook } from './ooxml-reader.ts';
import {
  DEFAULT_XLSX_ZIP_LIMITS,
  type XlsxParsedCell,
  type XlsxParsedRow,
  type XlsxParsedSheet,
} from './ooxml-xml.ts';
import type {
  ExcelColumnKey,
  ExcelEventContext,
  ExcelGlobalNote,
  ExcelMetaMismatch,
  ExcelParsedBatch,
  ExcelParsedRow,
  ExcelParsedWorkbook,
  ExcelParseInputFile,
  ExcelParseLimits,
  ExcelWorkbookMeta,
} from './types.ts';

const DEFAULT_MAX_XLSX_FILES = 64;
const DEFAULT_MAX_TOTAL_ROWS = 20_000;

function cellText(row: XlsxParsedRow, colIndex: number): string {
  const cell = row.cells.get(colIndex);
  return cell ? cell.text : '';
}

function parseMetaSheet(sheet: XlsxParsedSheet | undefined): ExcelWorkbookMeta | null {
  if (!sheet) return null;
  const chunks: { index: number; text: string }[] = [];
  let singleJson = '';
  for (const row of sheet.rows) {
    const key = cellText(row, 0).trim();
    const val = cellText(row, 1);
    if (key === 'meta_json') {
      singleJson = val;
    } else {
      const m = /^meta_chunk_(\d+)$/u.exec(key);
      if (m) chunks.push({ index: Number(m[1]), text: val });
    }
  }
  const raw = singleJson || chunks.sort((a, b) => a.index - b.index).map(c => c.text).join('');
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ExcelWorkbookMeta>;
    if (parsed && parsed.format === 'sokubuy.excel.v1' && typeof parsed.eventId === 'string') {
      return parsed as ExcelWorkbookMeta;
    }
  } catch {
    return null;
  }
  return null;
}

function extractGlobalNote(
  sheet: XlsxParsedSheet | undefined,
  sourceFile: string,
  meta: ExcelWorkbookMeta | null,
): ExcelGlobalNote | null {
  if (!sheet) return null;
  const rowsByNumber = new Map(sheet.rows.map(row => [row.rowNumber, row] as const));

  let startRowNumber = -1;
  if (meta?.globalNoteCell) {
    const m = /![A-Z]+(\d+)$/iu.exec(meta.globalNoteCell.trim());
    if (m) startRowNumber = Number(m[1]);
  }
  if (startRowNumber < 0) {
    // Scan from the last row upward (ignoring Row 1 banner) to locate the footer Global Note heading reliably.
    for (let i = sheet.rows.length - 1; i >= 0; i--) {
      const row = sheet.rows[i];
      if (row.rowNumber <= 1) continue;
      const combined = [...row.cells.values()].map(c => c.text).join(' ');
      if (/全局备注|全体メモ|全体備考/u.test(combined)) {
        startRowNumber = row.rowNumber + 1;
        break;
      }
    }
  }
  if (startRowNumber < 0) return null;

  const lines: string[] = [];
  for (const offset of [0, 1]) {
    const row = rowsByNumber.get(startRowNumber + offset);
    if (!row) continue;
    const rawLine = [...row.cells.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, cell]) => cell.text.replace(/\r\n?/gu, '\n').trim())
      .filter(Boolean)
      .join(' ')
      .trim();
    if (!rawLine || GLOBAL_NOTE_PLACEHOLDERS.has(rawLine)) continue;
    lines.push(rawLine);
  }
  if (!lines.length) return null;
  return {
    sourceFile,
    sheetName: sheet.name,
    text: lines.join('\n'),
  };
}

function parsePriceCell(cell: XlsxParsedCell | undefined): { value: number | null; raw: string; invalid: boolean } {
  if (!cell || cell.kind === 'empty') return { value: null, raw: '', invalid: false };
  if (cell.kind === 'number') {
    if (cell.numberValue === null || !Number.isFinite(cell.numberValue)) {
      return { value: null, raw: cell.text, invalid: true };
    }
    if (Number.isSafeInteger(cell.numberValue) && cell.numberValue >= 0) {
      return { value: cell.numberValue, raw: cell.text, invalid: false };
    }
    return { value: null, raw: cell.text, invalid: true };
  }
  const normalized = cell.text.normalize('NFKC').trim();
  if (!normalized || /^[-—–－]+$/u.test(normalized) || /^(?:待补价|待補價|価格未定|未定|tbd)$/iu.test(normalized)) {
    return { value: null, raw: normalized, invalid: false };
  }
  if (/^(?:无料|無料|free)$/iu.test(normalized)) {
    return { value: 0, raw: normalized, invalid: false };
  }
  const stripped = normalized.replace(/^[¥￥]\s*/u, '').replace(/\s*(?:円|日元|jpy)$/iu, '').replace(/,/gu, '').trim();
  if (/^\d+$/u.test(stripped)) {
    const num = Number(stripped);
    if (Number.isSafeInteger(num) && num >= 0) {
      return { value: num, raw: normalized, invalid: false };
    }
  }
  return { value: null, raw: normalized, invalid: true };
}

function parseQuantityCell(cell: XlsxParsedCell | undefined): { value: number | null; raw: string } {
  if (!cell || cell.kind === 'empty') return { value: null, raw: '' };
  if (cell.kind === 'number') {
    const n = cell.numberValue;
    if (n !== null && Number.isSafeInteger(n) && n >= 1 && n <= 1_000_000) {
      return { value: n, raw: cell.text };
    }
    return { value: null, raw: cell.text };
  }
  const normalized = cell.text.normalize('NFKC').trim().replace(/,/gu, '');
  if (!normalized) return { value: null, raw: '' };
  if (/^\d+$/u.test(normalized)) {
    const n = Number(normalized);
    if (Number.isSafeInteger(n) && n >= 1 && n <= 1_000_000) {
      return { value: n, raw: normalized };
    }
  }
  return { value: null, raw: normalized };
}

function inferSheetScope(
  sheetName: string,
  meta: ExcelWorkbookMeta | null,
  context: ExcelEventContext,
): { eventDay: string | null; hallName: string } {
  const fromMeta = meta?.sheetScopes?.[sheetName];
  if (fromMeta) {
    return {
      eventDay: fromMeta.eventDay ?? null,
      hallName: fromMeta.hallName ?? '',
    };
  }
  // Heuristic fallback when sheet was renamed or created without metadata (e.g. "1日目_東4ホール")
  let eventDay: string | null = null;
  let hallName = '';
  const dayTokenMatch = /(\d+\s*日目|第\s*\d+\s*[天日]|day\s*\d+|\d{4}-\d{2}-\d{2})/iu.exec(sheetName);
  if (dayTokenMatch) {
    eventDay = parseExcelDayLabel(dayTokenMatch[1], context.days, meta?.dayDates).eventDay;
  }
  const uniqueHalls = [...new Set(context.halls.map(h => h.hallName).filter(Boolean))];
  for (const candidate of uniqueHalls) {
    if (sheetName.includes(candidate)) {
      hallName = candidate;
      break;
    }
  }
  return { eventDay, hallName };
}

function detectHeaderRow(rows: readonly XlsxParsedRow[]): {
  headerRowIndex: number;
  columnMap: Map<ExcelRecognizedHeader, number>;
} | null {
  const scanLimit = Math.min(rows.length, 5);
  for (let i = 0; i < scanLimit; i++) {
    const map = new Map<ExcelRecognizedHeader, number>();
    for (const [colIndex, cell] of rows[i].cells.entries()) {
      const recognized = recognizeExcelHeader(cell.text);
      if (recognized && !map.has(recognized)) map.set(recognized, colIndex);
    }
    if (map.size >= 2 && (map.has('boothCode') || map.has('customerName') || map.has('itemName'))) {
      return { headerRowIndex: i, columnMap: map };
    }
  }
  return null;
}

async function expandInputFiles(
  files: readonly ExcelParseInputFile[],
  limits: ExcelParseLimits,
): Promise<{ name: string; bytes: Uint8Array }[]> {
  const maxXlsxFiles = limits.maxXlsxFiles ?? DEFAULT_MAX_XLSX_FILES;
  const expanded: { name: string; bytes: Uint8Array }[] = [];

  for (const file of files) {
    if (!isZipMagic(file.bytes)) {
      throw new Error(`文件「${file.name}」不是有效的 Excel（.xlsx）或 ZIP 压缩包。`);
    }
    const zipEntries = await readZipArchive(file.bytes, {
      maxEntries: limits.maxEntries ?? DEFAULT_XLSX_ZIP_LIMITS.maxEntries,
      maxEntryBytes: limits.maxEntryBytes ?? DEFAULT_XLSX_ZIP_LIMITS.maxEntryBytes,
      maxTotalBytes: limits.maxTotalBytes ?? DEFAULT_XLSX_ZIP_LIMITS.maxTotalBytes,
    });

    // Direct .xlsx workbook
    if (zipEntries.has('xl/workbook.xml')) {
      expanded.push({ name: file.name, bytes: file.bytes });
      if (expanded.length > maxXlsxFiles) {
        throw new Error(`单次最多支持合并导入 ${maxXlsxFiles} 份 Excel 工作簿。`);
      }
      continue;
    }

    // Outer .zip bundle containing .xlsx files
    const innerXlsx = [...zipEntries.values()]
      .filter(entry => !entry.name.startsWith('__MACOSX/') && !entry.name.split('/').pop()?.startsWith('._'))
      .filter(entry => entry.name.toLowerCase().endsWith('.xlsx'))
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans', { numeric: true }));

    if (!innerXlsx.length) {
      throw new Error(`压缩包「${file.name}」中未找到任何 .xlsx 工作簿文件。`);
    }
    for (const entry of innerXlsx) {
      if (!isZipMagic(entry.data)) {
        throw new Error(`压缩包内的「${entry.name}」不是有效的 .xlsx 文件。`);
      }
      expanded.push({ name: `${file.name} / ${entry.name}`, bytes: entry.data });
      if (expanded.length > maxXlsxFiles) {
        throw new Error(`单次最多支持合并导入 ${maxXlsxFiles} 份 Excel 工作簿。`);
      }
    }
  }

  return expanded;
}

export async function parseExcelImportFiles(
  files: readonly ExcelParseInputFile[],
  context: ExcelEventContext,
  limits: ExcelParseLimits = {},
): Promise<ExcelParsedBatch> {
  if (!files.length) {
    return { workbooks: [], rows: [], globalNotes: [], metaMismatches: [], warnings: [] };
  }

  const maxTotalRows = limits.maxTotalRows ?? DEFAULT_MAX_TOTAL_ROWS;
  const expanded = await expandInputFiles(files, limits);
  const uniqueContextHalls = [...new Set(context.halls.map(h => h.hallName).filter(Boolean))];
  const soleDay = context.days.length === 1 ? context.days[0] : null;
  const soleHall = uniqueContextHalls.length === 1 ? uniqueContextHalls[0] : '';

  const workbooks: ExcelParsedWorkbook[] = [];
  const allRows: ExcelParsedRow[] = [];
  const globalNotes: ExcelGlobalNote[] = [];
  const metaMismatches: ExcelMetaMismatch[] = [];
  const allWarnings: string[] = [];

  for (const item of expanded) {
    const sheets = await decodeXlsxWorkbook(item.bytes, limits);
    const metaSheet = sheets.find(s => s.name === EXCEL_META_SHEET_NAME);
    const meta = parseMetaSheet(metaSheet);
    let workbookPriorityStyle: ResolvedPriorityDisplayStyle | null = null;
    if (meta) {
      if (meta.priorityDisplayStyle !== undefined) {
        try {
          workbookPriorityStyle = decodeResolvedPriorityDisplayStyle(meta.priorityDisplayStyle);
        } catch {
          workbookPriorityStyle = DEFAULT_PRIORITY_DISPLAY_STYLE;
        }
      } else {
        // Recognized legacy `sokubuy.excel.v1` exports predating custom priority styles always used standard labels.
        workbookPriorityStyle = DEFAULT_PRIORITY_DISPLAY_STYLE;
      }
    }
    const workbookPriorityMode = meta?.columns?.priorityTierOverride ?? context.priorityMode;
    const wbWarnings: string[] = [];

    if (meta && meta.eventId !== context.eventId) {
      metaMismatches.push({
        sourceFile: item.name,
        workbookEventId: meta.eventId,
        workbookEventName: meta.eventName || meta.eventId,
        currentEventId: context.eventId,
      });
    }

    const summarySheet = sheets.find(s => isSummarySheetName(s.name));
    const globalNote = extractGlobalNote(summarySheet, item.name, meta);
    if (globalNote) globalNotes.push(globalNote);

    let workbookRowCount = 0;
    const dataSheets = sheets.filter(s => s.state === 'visible' && !isNonDataSheetName(s.name));

    for (const sheet of dataSheets) {
      const detected = detectHeaderRow(sheet.rows);
      if (!detected) {
        if (sheet.rows.length > 0) {
          wbWarnings.push(`工作表「${sheet.name}」未识别到标准任务表头，已跳过。`);
        }
        continue;
      }
      const { headerRowIndex, columnMap } = detected;
      const isCustomerWorkbook = meta?.audience === 'customer';
      const presentColumns: ExcelColumnKey[] = [...columnMap.keys()].filter(
        (key): key is ExcelColumnKey => key !== 'taskId' && (!isCustomerWorkbook || key !== 'boothNote'),
      );
      const sheetScope = inferSheetScope(sheet.name, meta, context);

      const getCell = (row: XlsxParsedRow, key: ExcelRecognizedHeader): XlsxParsedCell | undefined => {
        const col = columnMap.get(key);
        return col === undefined ? undefined : row.cells.get(col);
      };
      const getText = (row: XlsxParsedRow, key: ExcelRecognizedHeader): string => getCell(row, key)?.text ?? '';

      for (let i = headerRowIndex + 1; i < sheet.rows.length; i++) {
        const row = sheet.rows[i];
        const rawDay = getText(row, 'day').trim();
        const rawHall = getText(row, 'hall').trim();
        const boothCode = getText(row, 'boothCode').trim();
        const rawBoothName = getText(row, 'boothName').trim();
        const rawUrl = getText(row, 'boothInfoUrl').trim();
        const customerName = getText(row, 'customerName').trim();
        const itemName = getText(row, 'itemName').trim();
        const qtyParsed = parseQuantityCell(getCell(row, 'quantity'));
        const refPrice = parsePriceCell(getCell(row, 'referencePrice'));
        const maxPrice = parsePriceCell(getCell(row, 'maxPrice'));
        const rawPriority = getText(row, 'priority').trim();
        const rawOrderNote = getText(row, 'orderNote').replace(/\r\n?/gu, '\n').trim();
        // Customer-audience workbooks must never modify internal staff booth notes.
        const rawBoothNote = isCustomerWorkbook ? '' : getText(row, 'boothNote').replace(/\r\n?/gu, '\n').trim();
        const rawTaskId = getText(row, 'taskId').trim();

        // Skip v3 scrollable Row 3 hint row immediately following the header row.
        if (i === headerRowIndex + 1 && !rawTaskId && isExcelHintRowValues({
          rawDay,
          rawHall,
          boothCode,
          boothName: rawBoothName,
          rawQuantity: qtyParsed.raw,
          quantityValue: qtyParsed.value,
          rawReferencePrice: refPrice.raw,
          referencePriceValue: refPrice.value,
          rawOrderNote,
        })) {
          continue;
        }

        // Skip completely blank trailing template rows
        const hasAnyContent = Boolean(
          rawDay || rawHall || boothCode || rawBoothName || rawUrl || customerName
          || itemName || qtyParsed.raw || refPrice.raw || maxPrice.raw || rawPriority || rawOrderNote || rawBoothNote || rawTaskId,
        );
        if (!hasAnyContent) continue;

        if (allRows.length >= maxTotalRows) {
          throw new Error(`单次导入行数超过上限（最多 ${maxTotalRows} 行），请拆分后分批导入。`);
        }

        const parsedDay = rawDay ? parseExcelDayLabel(rawDay, context.days, meta?.dayDates) : { dayNumber: null, eventDay: null };
        const eventDay = parsedDay.eventDay ?? (!rawDay ? (sheetScope.eventDay ?? soleDay) : null);
        const dayNumber = parsedDay.dayNumber ?? (eventDay ? (context.days.indexOf(eventDay) >= 0 ? context.days.indexOf(eventDay) + 1 : null) : null);
        const hallName = rawHall || sheetScope.hallName || soleHall;

        const normalizedUrl = rawUrl ? normalizeBoothInfoUrl(rawUrl) : null;
        const hasInvalidUrl = Boolean(rawUrl && !normalizedUrl);

        allRows.push({
          rowKey: `${item.name}::${sheet.name}::${row.rowNumber}`,
          sourceFile: item.name,
          sheetName: sheet.name,
          rowNumber: row.rowNumber,
          taskId: rawTaskId || null,
          dayNumber,
          rawDay,
          eventDay,
          hallName,
          boothCode,
          boothName: rawBoothName || null,
          boothInfoUrl: normalizedUrl,
          customerName,
          itemName,
          quantityRequested: qtyParsed.value,
          rawQuantity: qtyParsed.raw,
          referenceUnitPriceMinor: refPrice.value,
          rawReferencePrice: refPrice.raw,
          maxUnitPriceMinor: maxPrice.value,
          rawMaxPrice: maxPrice.raw,
          priority: parseExcelPriority(rawPriority, {
            mode: context.priorityMode,
            style: context.priorityDisplayStyle,
            workbookMode: workbookPriorityMode,
            workbookStyle: workbookPriorityStyle,
          }),
          rawPriority,
          orderNote: rawOrderNote || null,
          boothNote: rawBoothNote || null,
          hasInvalidPrice: refPrice.invalid,
          hasInvalidMaxPrice: maxPrice.invalid,
          hasInvalidUrl,
          presentColumns,
        });
        workbookRowCount += 1;
      }
    }

    workbooks.push({
      sourceFile: item.name,
      meta,
      globalNote,
      sheetNames: sheets.map(s => s.name),
      rowCount: workbookRowCount,
      warnings: wbWarnings,
    });
    allWarnings.push(...wbWarnings);
  }

  return {
    workbooks,
    rows: allRows,
    globalNotes,
    metaMismatches,
    warnings: allWarnings,
  };
}
