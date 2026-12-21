import type { ZipReadLimits } from '../zip-container.ts';

export const DEFAULT_XLSX_ZIP_LIMITS: Required<ZipReadLimits> = Object.freeze({
  maxEntries: 128,
  maxEntryBytes: 12 * 1024 * 1024,
  maxTotalBytes: 32 * 1024 * 1024,
});

/** Style indices matching `buildStylesXml()` cellXfs order (v3 pine-green palette + formula-safe quotePrefix variants). */
export const XLSX_STYLE = Object.freeze({
  DEFAULT: 0,
  /** Pine green banner (#1F4E3D, white bold 11pt, wrap). */
  BANNER: 1,
  /** Required column header (#E3EFEA bg, #163A2D bold, center). */
  HEADER_REQUIRED: 2,
  /** Optional column header (#F3F4F6 bg, #374151 bold, center). */
  HEADER_OPTIONAL: 3,
  /** Scrollable Row 3 hint cell (#FAFAFA bg, #6B7280 9pt, left wrap). */
  HINT: 4,
  /** Data text (@, left, wrap=1, thin border). */
  TEXT: 5,
  /** Data text with quotePrefix="1" for formula-leading strings. */
  TEXT_FORMULA_SAFE: 6,
  /** Data number / Yen (#,##0, right, thin border). */
  YEN: 7,
  /** Data integer / centered general (center, thin border). */
  INTEGER: 8,
  /** Centered text (@, center, thin border). */
  CENTER: 9,
  /** Centered text with quotePrefix="1". */
  CENTER_FORMULA_SAFE: 10,
  /** Section / Group Header (#EEF5F2 bg, #1F4E3D bold, left). */
  SECTION_HEADER: 11,
  /** Grand Total bold number (#E3EFEA bg, #163A2D bold 11pt, right #,##0). */
  GRAND_TOTAL_NUM: 12,
  /** Sub-indent Hall Row (left indent=2, thin border). */
  SUB_INDENT: 13,
  /** Global Note Input Box (#FFFDF5 warm ivory bg, medium #1F4E3D border, top-left wrap). */
  NOTE_INPUT: 14,
  /** Single-line no-wrap URL cell (@, left, wrapText="0", thin border). */
  URL: 15,
  /** Single-line no-wrap URL cell with quotePrefix="1" (wrapText="0"). */
  URL_FORMULA_SAFE: 16,
} as const);

export type XlsxStyleId = (typeof XLSX_STYLE)[keyof typeof XLSX_STYLE];

export type XlsxCellInput =
  | { kind: 'empty'; style?: XlsxStyleId }
  | { kind: 'string'; value: string; style?: XlsxStyleId; isUrl?: boolean; centered?: boolean }
  | { kind: 'number'; value: number; style?: XlsxStyleId }
  /** System-generated static workbook formula ONLY (never constructed from user text). */
  | { kind: 'formula'; formula: string; cached?: number | string | null; style?: XlsxStyleId };

export type XlsxDataValidation = {
  sqref: string;
  formula1: string;
  allowBlank?: boolean;
};

export type XlsxDefinedName = {
  name: string;
  formula: string;
};

export type XlsxSheetSpec = {
  name: string;
  state?: 'visible' | 'hidden' | 'veryHidden';
  /** Number of top rows to freeze (e.g. 2 freezes Banner + Header while letting Row 3 Hint scroll). */
  freezeRow?: number;
  /** Legacy shorthand for freezeRow: 1. */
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
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    if (hex) {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    switch (named) {
      case 'lt': return '<';
      case 'gt': return '>';
      case 'amp': return '&';
      case 'quot': return '"';
      case 'apos': return '\'';
      default: return match;
    }
  });
}

export function indexToColLetters(index: number): string {
  let n = index + 1;
  let result = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    result = String.fromCharCode(65 + rem) + result;
    n = Math.floor((n - 1) / 26);
  }
  return result;
}

export function colLettersToIndex(letters: string): number {
  let acc = 0;
  for (let i = 0; i < letters.length; i++) {
    const code = letters.charCodeAt(i);
    if (code < 65 || code > 90) return -1;
    acc = acc * 26 + (code - 64);
  }
  return acc - 1;
}

export function sanitizeSheetName(raw: string, used: Set<string>, fallback = 'Sheet'): string {
  let base = raw
    .replace(/[\[\]:*?/\\]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/^'+|'+$/gu, '');
  if (!base) base = fallback;
  if (base.length > 31) base = base.slice(0, 31).trim() || fallback;

  let candidate = base;
  let suffix = 2;
  while (used.has(candidate.toLowerCase())) {
    const tag = `_${suffix++}`;
    candidate = `${base.slice(0, Math.max(1, 31 - tag.length))}${tag}`;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

export function quoteSheetNameForFormula(sheetName: string): string {
  return `'${sheetName.replace(/'/gu, '\'\'')}'`;
}

export function measureDisplayWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    width += code > 0xff ? 2 : 1.05;
  }
  return Math.ceil(width);
}

/** Builds exact v3 pine-green styles.xml matching XLSX_STYLE indices 0..16. */
export function buildStylesXml(fontName = 'Microsoft YaHei UI'): string {
  const fn = escapeXml(fontName);
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="2">
    <numFmt numFmtId="164" formatCode="@"/>
    <numFmt numFmtId="165" formatCode="#,##0"/>
  </numFmts>
  <fonts count="7">
    <font><sz val="10"/><name val="${fn}"/></font>
    <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="${fn}"/></font>
    <font><b/><sz val="10"/><color rgb="FF163A2D"/><name val="${fn}"/></font>
    <font><b/><sz val="10"/><color rgb="FF374151"/><name val="${fn}"/></font>
    <font><sz val="9"/><color rgb="FF6B7280"/><name val="${fn}"/></font>
    <font><b/><sz val="10"/><color rgb="FF1F4E3D"/><name val="${fn}"/></font>
    <font><b/><sz val="11"/><color rgb="FF163A2D"/><name val="${fn}"/></font>
  </fonts>
  <fills count="8">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF1F4E3D"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFE3EFEA"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF3F4F6"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFAFAFA"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFEEF5F2"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFFFDF5"/></patternFill></fill>
  </fills>
  <borders count="3">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFD1D5DB"/></left>
      <right style="thin"><color rgb="FFD1D5DB"/></right>
      <top style="thin"><color rgb="FFD1D5DB"/></top>
      <bottom style="thin"><color rgb="FFD1D5DB"/></bottom>
      <diagonal/>
    </border>
    <border>
      <left style="medium"><color rgb="FF1F4E3D"/></left>
      <right style="medium"><color rgb="FF1F4E3D"/></right>
      <top style="medium"><color rgb="FF1F4E3D"/></top>
      <bottom style="medium"><color rgb="FF1F4E3D"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
  </cellStyleXfs>
  <cellXfs count="17">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1">
      <alignment horizontal="left" vertical="center" wrapText="1"/>
    </xf>
    <xf numFmtId="164" fontId="2" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">
      <alignment horizontal="center" vertical="center" wrapText="1"/>
    </xf>
    <xf numFmtId="164" fontId="3" fillId="4" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">
      <alignment horizontal="center" vertical="center" wrapText="1"/>
    </xf>
    <xf numFmtId="164" fontId="4" fillId="5" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">
      <alignment horizontal="left" vertical="center" wrapText="1"/>
    </xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1">
      <alignment horizontal="left" vertical="center" wrapText="1"/>
    </xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" quotePrefix="1" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1">
      <alignment horizontal="left" vertical="center" wrapText="1"/>
    </xf>
    <xf numFmtId="165" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1">
      <alignment horizontal="right" vertical="center"/>
    </xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1">
      <alignment horizontal="center" vertical="center"/>
    </xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1">
      <alignment horizontal="center" vertical="center"/>
    </xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" quotePrefix="1" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1">
      <alignment horizontal="center" vertical="center"/>
    </xf>
    <xf numFmtId="164" fontId="5" fillId="6" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">
      <alignment horizontal="left" vertical="center" wrapText="1"/>
    </xf>
    <xf numFmtId="165" fontId="6" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">
      <alignment horizontal="right" vertical="center"/>
    </xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1">
      <alignment horizontal="left" vertical="center" indent="2"/>
    </xf>
    <xf numFmtId="164" fontId="0" fillId="7" borderId="2" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">
      <alignment horizontal="left" vertical="top" wrapText="1"/>
    </xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1">
      <alignment horizontal="left" vertical="center" wrapText="0"/>
    </xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" quotePrefix="1" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1">
      <alignment horizontal="left" vertical="center" wrapText="0"/>
    </xf>
  </cellXfs>
</styleSheet>`;
}
