import { readZipArchive, type ZipReadLimits } from '../zip-container.ts';
import {
  colLettersToIndex,
  DEFAULT_XLSX_ZIP_LIMITS,
  hasForbiddenXmlDeclaration,
  unescapeXml,
  type XlsxParsedCell,
  type XlsxParsedRow,
  type XlsxParsedSheet,
} from './ooxml-xml.ts';

const textDecoder = new TextDecoder('utf-8', { fatal: true });

function decodeXmlSafe(bytes: Uint8Array, label: string): string {
  const xml = textDecoder.decode(bytes);
  if (hasForbiddenXmlDeclaration(xml)) {
    throw new Error(`Excel 文件（${label}）包含不安全的 XML 实体声明（DOCTYPE/ENTITY），已拒绝读取。`);
  }
  return xml;
}

function parseAttributes(tagHeader: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(tagHeader)) !== null) {
    attrs[m[1]] = unescapeXml(m[2] ?? m[3] ?? '');
  }
  return attrs;
}

function parseSharedStringsXml(xml: string): string[] {
  const result: string[] = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/gu;
  let siMatch: RegExpExecArray | null;
  while ((siMatch = siRe.exec(xml)) !== null) {
    // Strip Japanese phonetic ruby runs (<rPh>...</rPh>) so furigana never pollutes cell text.
    const body = siMatch[1].replace(/<rPh\b[^>]*>[\s\S]*?<\/rPh>/gu, '');
    const tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/gu;
    let combined = '';
    let tMatch: RegExpExecArray | null;
    while ((tMatch = tRe.exec(body)) !== null) {
      combined += unescapeXml(tMatch[1]);
    }
    result.push(combined);
  }
  return result;
}

function parseWorksheetXml(xml: string, sharedStrings: readonly string[]): XlsxParsedRow[] {
  const rows: XlsxParsedRow[] = [];
  const sheetDataMatch = /<sheetData\b[^>]*>([\s\S]*?)<\/sheetData>/u.exec(xml);
  if (!sheetDataMatch) return rows;
  const sheetData = sheetDataMatch[1];

  const rowRe = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/gu;
  let rowMatch: RegExpExecArray | null;
  let fallbackRowNum = 0;

  while ((rowMatch = rowRe.exec(sheetData)) !== null) {
    const rowAttrs = parseAttributes(rowMatch[1]);
    const parsedRowNum = rowAttrs.r ? Number.parseInt(rowAttrs.r, 10) : fallbackRowNum + 1;
    const rowNumber = Number.isSafeInteger(parsedRowNum) && parsedRowNum > 0 ? parsedRowNum : fallbackRowNum + 1;
    fallbackRowNum = rowNumber;

    const rowBody = rowMatch[2];
    if (!rowBody) continue;
    const cells = new Map<number, XlsxParsedCell>();
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/gu;
    let cellMatch: RegExpExecArray | null;
    let nextCol = 0;

    while ((cellMatch = cellRe.exec(rowBody)) !== null) {
      const attrs = parseAttributes(cellMatch[1]);
      const inner = cellMatch[2] ?? '';
      let colIndex = nextCol;
      if (attrs.r) {
        const refMatch = /^([A-Z]+)\d+$/u.exec(attrs.r.toUpperCase());
        if (refMatch) {
          const idx = colLettersToIndex(refMatch[1]);
          if (idx >= 0) colIndex = idx;
        }
      }
      nextCol = colIndex + 1;

      const cellType = attrs.t ?? '';
      if (!inner) {
        cells.set(colIndex, { colIndex, kind: 'empty', text: '', numberValue: null });
        continue;
      }

      if (cellType === 'inlineStr') {
        const cleaned = inner.replace(/<rPh\b[^>]*>[\s\S]*?<\/rPh>/gu, '');
        const tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/gu;
        let combined = '';
        let tMatch: RegExpExecArray | null;
        while ((tMatch = tRe.exec(cleaned)) !== null) {
          combined += unescapeXml(tMatch[1]);
        }
        cells.set(colIndex, { colIndex, kind: 'string', text: combined, numberValue: null });
        continue;
      }

      const vMatch = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/u.exec(inner);
      if (!vMatch) {
        cells.set(colIndex, { colIndex, kind: 'empty', text: '', numberValue: null });
        continue;
      }
      const rawVal = unescapeXml(vMatch[1]);

      if (cellType === 's') {
        const ssIndex = Number.parseInt(rawVal, 10);
        const text = Number.isSafeInteger(ssIndex) && ssIndex >= 0 && ssIndex < sharedStrings.length
          ? sharedStrings[ssIndex]
          : '';
        cells.set(colIndex, { colIndex, kind: 'string', text, numberValue: null });
      } else if (cellType === 'str' || cellType === 'e') {
        if (!rawVal) {
          cells.set(colIndex, { colIndex, kind: 'empty', text: '', numberValue: null });
        } else {
          cells.set(colIndex, { colIndex, kind: 'string', text: rawVal, numberValue: null });
        }
      } else if (cellType === 'b') {
        const text = rawVal === '1' || rawVal.toLowerCase() === 'true' ? 'TRUE' : 'FALSE';
        cells.set(colIndex, { colIndex, kind: 'boolean', text, numberValue: null });
      } else {
        const trimmed = rawVal.trim();
        const num = trimmed !== '' ? Number(trimmed) : Number.NaN;
        if (Number.isFinite(num)) {
          cells.set(colIndex, { colIndex, kind: 'number', text: trimmed, numberValue: num });
        } else {
          cells.set(colIndex, { colIndex, kind: 'string', text: rawVal, numberValue: null });
        }
      }
    }

    if (cells.size > 0) rows.push({ rowNumber, cells });
  }

  return rows;
}

function resolveWorkbookTarget(target: string): string {
  const cleaned = target.replace(/\\/gu, '/').replace(/^\/+/u, '');
  const full = cleaned.startsWith('xl/') ? cleaned : `xl/${cleaned}`;
  const segments: string[] = [];
  for (const part of full.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!segments.length) throw new Error('Excel 内部工作表路径无效。');
      segments.pop();
    } else {
      segments.push(part);
    }
  }
  return segments.join('/');
}

export async function decodeXlsxWorkbook(
  bytes: Uint8Array,
  limits: ZipReadLimits = DEFAULT_XLSX_ZIP_LIMITS,
): Promise<XlsxParsedSheet[]> {
  const mergedLimits: ZipReadLimits = {
    maxEntries: limits.maxEntries ?? DEFAULT_XLSX_ZIP_LIMITS.maxEntries,
    maxEntryBytes: limits.maxEntryBytes ?? DEFAULT_XLSX_ZIP_LIMITS.maxEntryBytes,
    maxTotalBytes: limits.maxTotalBytes ?? DEFAULT_XLSX_ZIP_LIMITS.maxTotalBytes,
  };
  const entries = await readZipArchive(bytes, mergedLimits);
  const wbEntry = entries.get('xl/workbook.xml');
  const relsEntry = entries.get('xl/_rels/workbook.xml.rels');
  if (!wbEntry || !relsEntry) {
    throw new Error('无效的 Excel（.xlsx）工作簿：缺少 workbook.xml 或关系清单。');
  }

  const wbXml = decodeXmlSafe(wbEntry.data, 'xl/workbook.xml');
  const relsXml = decodeXmlSafe(relsEntry.data, 'xl/_rels/workbook.xml.rels');

  const relTargets = new Map<string, string>();
  let sharedStringsTarget: string | null = null;
  const relRe = /<Relationship\b((?:[^>"']|"[^"]*"|'[^']*')*?)\/?\s*>/gu;
  let relMatch: RegExpExecArray | null;
  while ((relMatch = relRe.exec(relsXml)) !== null) {
    const attrs = parseAttributes(relMatch[1]);
    if (attrs.Id && attrs.Target) {
      relTargets.set(attrs.Id, attrs.Target);
      if (attrs.Type?.toLowerCase().endsWith('/sharedstrings')) {
        sharedStringsTarget = resolveWorkbookTarget(attrs.Target);
      }
    }
  }

  const findEntryCaseInsensitive = (targetPath: string) => {
    const direct = entries.get(targetPath);
    if (direct) return direct;
    const lower = targetPath.toLowerCase();
    for (const [k, v] of entries.entries()) {
      if (k.toLowerCase() === lower) return v;
    }
    return undefined;
  };

  const sharedStringsEntry = (sharedStringsTarget ? findEntryCaseInsensitive(sharedStringsTarget) : undefined)
    ?? findEntryCaseInsensitive('xl/sharedStrings.xml');
  const sharedStrings = sharedStringsEntry
    ? parseSharedStringsXml(decodeXmlSafe(sharedStringsEntry.data, sharedStringsTarget ?? 'xl/sharedStrings.xml'))
    : [];

  const sheets: XlsxParsedSheet[] = [];
  const sheetRe = /<sheet\b((?:[^>"']|"[^"]*"|'[^']*')*?)\/?\s*>/gu;
  let sheetMatch: RegExpExecArray | null;
  while ((sheetMatch = sheetRe.exec(wbXml)) !== null) {
    const attrs = parseAttributes(sheetMatch[1]);
    const name = attrs.name ?? '';
    const rId = attrs['r:id'] ?? attrs.id ?? '';
    const target = relTargets.get(rId);
    if (!name || !target) continue;
    const entryPath = resolveWorkbookTarget(target);
    const sheetEntry = findEntryCaseInsensitive(entryPath);
    if (!sheetEntry) continue;
    const sheetXml = decodeXmlSafe(sheetEntry.data, entryPath);
    const state = attrs.state === 'hidden' || attrs.state === 'veryHidden' ? attrs.state : 'visible';
    sheets.push({
      name,
      state,
      rows: parseWorksheetXml(sheetXml, sharedStrings),
    });
  }

  return sheets;
}
