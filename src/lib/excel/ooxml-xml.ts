import type { ZipReadLimits } from '../zip-container.ts';

export const DEFAULT_XLSX_ZIP_LIMITS: Required<ZipReadLimits> = Object.freeze({
  maxEntries: 128,
  maxEntryBytes: 12 * 1024 * 1024,
  maxTotalBytes: 32 * 1024 * 1024,
});

/** Style indices matching `buildStylesXml()` cellXfs order. */
export const XLSX_STYLE = Object.freeze({
  DEFAULT: 0,
  HEADER: 1,
  TEXT: 2,
  TEXT_FORMULA_SAFE: 3,
  URL: 4,
  URL_FORMULA_SAFE: 5,
  INTEGER: 6,
  YEN: 7,
  SUMMARY_TITLE: 8,
  SUMMARY_LABEL: 9,
  SUMMARY_VALUE: 10,
  NOTE_HEADER: 11,
  NOTE_INPUT: 12,
  HINT: 13,
  CENTER: 14,
  CENTER_FORMULA_SAFE: 15,
} as const);

export type XlsxStyleId = (typeof XLSX_STYLE)[keyof typeof XLSX_STYLE];

export type XlsxCellInput =
  | { kind: 'empty'; style?: XlsxStyleId }
  | { kind: 'string'; value: string; style?: XlsxStyleId; isUrl?: boolean; centered?: boolean }
  | { kind: 'number'; value: number; style?: XlsxStyleId };

export type XlsxDataValidation = {
  sqref: string;
  formula1: string;
  allowBlank?: boolean;
};

export type XlsxSheetSpec = {
  name: string;
  state?: 'visible' | 'hidden' | 'veryHidden';
  freezeTopRow?: boolean;
  columnWidths?: readonly number[];
  hiddenColumns?: readonly number[];
  rowHeights?: Readonly<Record<number, number>>;
  merges?: readonly string[];
  dataValidations?: readonly XlsxDataValidation[];
  rows: readonly (readonly XlsxCellInput[])[];
};

export type XlsxParsedCell = {
  colIndex: number;
  kind: 'empty' | 'string' | 'number' | 'boolean';
  text: string;
  numberValue: number | null;
};

export type XlsxParsedRow = {
  rowNumber: number;
  cells: Map<number, XlsxParsedCell>;
};

export type XlsxParsedSheet = {
  name: string;
  state: 'visible' | 'hidden' | 'veryHidden';
  rows: readonly XlsxParsedRow[];
};

const FORMULA_TRIGGER_RE = /^[=+\-@\t\r]/u;
const ILLEGAL_XML_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/gu;
const FORBIDDEN_XML_DECL_RE = /<!(?:DOCTYPE|ENTITY)\b/iu;

export function isFormulaTriggerText(value: string): boolean {
  return FORMULA_TRIGGER_RE.test(value);
}

export function hasForbiddenXmlDeclaration(xml: string): boolean {
  return FORBIDDEN_XML_DECL_RE.test(xml);
}

export function escapeXml(raw: string): string {
  return raw
    .replace(ILLEGAL_XML_CHARS_RE, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function unescapeXml(raw: string): string {
  const withoutOoxmlEscapes = raw.replace(/_x([0-9A-Fa-f]{4})_/gu, (full, hex: string) => {
    const code = Number.parseInt(hex, 16);
    if (code === 0x0d || code === 0x0a || code === 0x09) return String.fromCharCode(code);
    return full;
  });
  return withoutOoxmlEscapes.replace(/&(?:#(\d+)|#x([0-9a-fA-F]+)|([a-zA-Z]+));/gu, (match, dec?: string, hex?: string, named?: string) => {
    if (dec) {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    }
    if (hex) {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    }
    switch (named) {
      case 'lt': return '<';
      case 'gt': return '>';
      case 'quot': return '"';
      case 'apos': return "'";
      case 'amp': return '&';
      default: return match;
    }
  });
}

export function indexToColLetters(index0Based: number): string {
  let n = index0Based + 1;
  let result = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    result = String.fromCharCode(65 + rem) + result;
    n = Math.floor((n - 1) / 26);
  }
  return result;
}

export function colLettersToIndex(letters: string): number {
  let result = 0;
  for (let i = 0; i < letters.length; i++) {
    const code = letters.charCodeAt(i);
    if (code < 65 || code > 90) return -1;
    result = result * 26 + (code - 64);
  }
  return result - 1;
}

export function sanitizeSheetName(raw: string, usedLower: Set<string>, fallback = 'Sheet'): string {
  let cleaned = raw
    .replace(ILLEGAL_XML_CHARS_RE, '')
    .replace(/[:\\/?*\[\]]/gu, ' ')
    .replace(/^'+|'+$/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
  if (!cleaned) cleaned = fallback;
  if (cleaned.length > 31) cleaned = cleaned.slice(0, 31).trim();
  if (!usedLower.has(cleaned.toLowerCase())) {
    usedLower.add(cleaned.toLowerCase());
    return cleaned;
  }
  for (let n = 2; n < 1000; n++) {
    const suffix = ` (${n})`;
    const candidate = cleaned.slice(0, 31 - suffix.length).trimEnd() + suffix;
    if (!usedLower.has(candidate.toLowerCase())) {
      usedLower.add(candidate.toLowerCase());
      return candidate;
    }
  }
  const unique = `${fallback.slice(0, 24)}_${usedLower.size + 1}`;
  usedLower.add(unique.toLowerCase());
  return unique;
}

export function quoteSheetNameForFormula(sheetName: string): string {
  return `'${sheetName.replace(/'/g, "''")}'`;
}

export function measureDisplayWidth(text: string): number {
  let maxLine = 0;
  for (const line of text.split(/\r?\n/u)) {
    let width = 0;
    for (const ch of line) {
      const cp = ch.codePointAt(0) ?? 0;
      width += cp > 0x2e7f ? 2.05 : 1.05;
    }
    if (width > maxLine) maxLine = width;
  }
  return maxLine;
}

export function buildStylesXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="1">
    <numFmt numFmtId="164" formatCode="&quot;¥&quot;#,##0"/>
  </numFmts>
  <fonts count="6">
    <font><sz val="11"/><color rgb="FF1F2937"/><name val="Meiryo UI"/></font>
    <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Meiryo UI"/></font>
    <font><sz val="10"/><color rgb="FF1D4ED8"/><u/><name val="Meiryo UI"/></font>
    <font><b/><sz val="13"/><color rgb="FF1E4D3B"/><name val="Meiryo UI"/></font>
    <font><b/><sz val="11"/><color rgb="FF92400E"/><name val="Meiryo UI"/></font>
    <font><i/><sz val="10"/><color rgb="FF64748B"/><name val="Meiryo UI"/></font>
  </fonts>
  <fills count="6">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF1E4D3B"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFECF3EF"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFEF3C7"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFFFBEB"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="3">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFD6DFDA"/></left>
      <right style="thin"><color rgb="FFD6DFDA"/></right>
      <top style="thin"><color rgb="FFD6DFDA"/></top>
      <bottom style="thin"><color rgb="FFD6DFDA"/></bottom>
      <diagonal/>
    </border>
    <border>
      <left style="thin"><color rgb="FFF59E0B"/></left>
      <right style="thin"><color rgb="FFF59E0B"/></right>
      <top style="thin"><color rgb="FFF59E0B"/></top>
      <bottom style="thin"><color rgb="FFF59E0B"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
  </cellStyleXfs>
  <cellXfs count="16">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="0"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" quotePrefix="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="2" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="0"/></xf>
    <xf numFmtId="0" fontId="2" fillId="0" borderId="1" xfId="0" quotePrefix="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="0"/></xf>
    <xf numFmtId="3" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center" wrapText="0"/></xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center" wrapText="0"/></xf>
    <xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="0"/></xf>
    <xf numFmtId="0" fontId="0" fillId="3" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="0"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="4" fillId="4" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="0"/></xf>
    <xf numFmtId="0" fontId="0" fillId="5" borderId="2" xfId="0" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="5" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="0"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" quotePrefix="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="0"/></xf>
  </cellXfs>
</styleSheet>`;
}
