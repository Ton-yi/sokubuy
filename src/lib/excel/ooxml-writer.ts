import { createZipArchive } from '../zip-container.ts';
import {
  buildStylesXml,
  escapeXml,
  indexToColLetters,
  isFormulaTriggerText,
  XLSX_STYLE,
  type XlsxCellInput,
  type XlsxDefinedName,
  type XlsxSheetSpec,
  type XlsxStyleId,
} from './ooxml-xml.ts';

const textEncoder = new TextEncoder();

function resolveStringStyle(cell: Extract<XlsxCellInput, { kind: 'string' }>): XlsxStyleId {
  const triggered = isFormulaTriggerText(cell.value);
  if (cell.isUrl) return triggered ? XLSX_STYLE.URL_FORMULA_SAFE : XLSX_STYLE.URL;
  if (cell.style !== undefined) {
    if (!triggered) return cell.style;
    if (cell.style === XLSX_STYLE.URL) return XLSX_STYLE.URL_FORMULA_SAFE;
    if (cell.style === XLSX_STYLE.CENTER) return XLSX_STYLE.CENTER_FORMULA_SAFE;
    if (cell.style === XLSX_STYLE.TEXT || cell.style === XLSX_STYLE.DEFAULT) {
      return XLSX_STYLE.TEXT_FORMULA_SAFE;
    }
    return cell.style;
  }
  if (cell.centered) return triggered ? XLSX_STYLE.CENTER_FORMULA_SAFE : XLSX_STYLE.CENTER;
  return triggered ? XLSX_STYLE.TEXT_FORMULA_SAFE : XLSX_STYLE.TEXT;
}

function buildWorksheetXml(spec: XlsxSheetSpec, isFirstVisible: boolean): string {
  const parts: string[] = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
  ];

  const tabSelectedAttr = isFirstVisible ? ' tabSelected="1"' : '';
  const freezeRow = spec.freezeRow ?? (spec.freezeTopRow ? 1 : 0);
  if (freezeRow > 0) {
    parts.push(
      `<sheetViews><sheetView${tabSelectedAttr} workbookViewId="0">`
      + `<pane ySplit="${freezeRow}" topLeftCell="A${freezeRow + 1}" activePane="bottomLeft" state="frozen"/>`
      + '</sheetView></sheetViews>',
    );
  } else {
    parts.push(`<sheetViews><sheetView${tabSelectedAttr} workbookViewId="0"/></sheetViews>`);
  }

  const hiddenSet = new Set(spec.hiddenColumns ?? []);
  const colCount = Math.max(spec.columnWidths?.length ?? 0, hiddenSet.size ? Math.max(...hiddenSet) + 1 : 0);
  if (colCount > 0) {
    parts.push('<cols>');
    for (let i = 0; i < colCount; i++) {
      const colNum = i + 1;
      const hidden = hiddenSet.has(i);
      const width = hidden ? 8 : Math.max(6, Math.min(96, spec.columnWidths?.[i] ?? 14));
      parts.push(`<col min="${colNum}" max="${colNum}" width="${width.toFixed(1)}" customWidth="1"${hidden ? ' hidden="1"' : ''}/>`);
    }
    parts.push('</cols>');
  }

  parts.push('<sheetData>');
  for (let r = 0; r < spec.rows.length; r++) {
    const rowNum = r + 1;
    const row = spec.rows[r];
    const customHeight = spec.rowHeights?.[rowNum];
    const htAttr = customHeight ? ` ht="${customHeight}" customHeight="1"` : '';
    parts.push(`<row r="${rowNum}"${htAttr}>`);
    for (let c = 0; c < row.length; c++) {
      const cell = row[c];
      const ref = `${indexToColLetters(c)}${rowNum}`;
      if (cell.kind === 'empty') {
        if (cell.style !== undefined) parts.push(`<c r="${ref}" s="${cell.style}"/>`);
        continue;
      }
      if (cell.kind === 'number') {
        const sAttr = cell.style !== undefined ? ` s="${cell.style}"` : '';
        parts.push(`<c r="${ref}"${sAttr} t="n"><v>${cell.value}</v></c>`);
        continue;
      }
      if (cell.kind === 'formula') {
        const sAttr = cell.style !== undefined ? ` s="${cell.style}"` : '';
        const escapedFormula = escapeXml(cell.formula);
        if (cell.cached === undefined || cell.cached === null) {
          parts.push(`<c r="${ref}"${sAttr}><f>${escapedFormula}</f></c>`);
        } else if (typeof cell.cached === 'number') {
          parts.push(`<c r="${ref}"${sAttr}><f>${escapedFormula}</f><v>${cell.cached}</v></c>`);
        } else {
          parts.push(`<c r="${ref}"${sAttr} t="str"><f>${escapedFormula}</f><v>${escapeXml(cell.cached)}</v></c>`);
        }
        continue;
      }
      const styleId = resolveStringStyle(cell);
      const escaped = escapeXml(cell.value);
      parts.push(`<c r="${ref}" s="${styleId}" t="inlineStr"><is><t xml:space="preserve">${escaped}</t></is></c>`);
    }
    parts.push('</row>');
  }
  parts.push('</sheetData>');

  if (spec.merges?.length) {
    parts.push(`<mergeCells count="${spec.merges.length}">`);
    for (const ref of spec.merges) parts.push(`<mergeCell ref="${escapeXml(ref)}"/>`);
    parts.push('</mergeCells>');
  }

  if (spec.dataValidations?.length) {
    parts.push(`<dataValidations count="${spec.dataValidations.length}">`);
    for (const dv of spec.dataValidations) {
      const allowBlank = dv.allowBlank === false ? '0' : '1';
      parts.push(
        `<dataValidation type="list" allowBlank="${allowBlank}" showDropDown="0" showInputMessage="1" showErrorMessage="0" sqref="${escapeXml(dv.sqref)}">`
        + `<formula1>${escapeXml(dv.formula1)}</formula1></dataValidation>`,
      );
    }
    parts.push('</dataValidations>');
  }

  parts.push('</worksheet>');
  return parts.join('');
}

export type EncodeXlsxOptions = {
  fontName?: string;
  definedNames?: readonly XlsxDefinedName[];
  fullCalcOnLoad?: boolean;
};

export async function encodeXlsxWorkbook(
  sheets: readonly XlsxSheetSpec[],
  options: EncodeXlsxOptions = {},
): Promise<Uint8Array> {
  if (!sheets.length) throw new Error('工作簿至少需要包含一个工作表。');

  const sheetOverrides = sheets.map((_, index) =>
    `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
  ).join('');
  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  ${sheetOverrides}
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const sheetTags = sheets.map((sheet, index) => {
    const stateAttr = sheet.state && sheet.state !== 'visible' ? ` state="${sheet.state}"` : '';
    return `<sheet name="${escapeXml(sheet.name)}" sheetId="${index + 1}"${stateAttr} r:id="rId${index + 1}"/>`;
  }).join('');

  const definedNamesXml = options.definedNames?.length
    ? `\n  <definedNames>${options.definedNames.map(d => `<definedName name="${escapeXml(d.name)}">${escapeXml(d.formula)}</definedName>`).join('')}</definedNames>`
    : '';
  const calcPrXml = options.fullCalcOnLoad !== false
    ? '\n  <calcPr calcId="171027" fullCalcOnLoad="1"/>'
    : '';

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>${sheetTags}</sheets>${definedNamesXml}${calcPrXml}
</workbook>`;

  const sheetRels = sheets.map((_, index) =>
    `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`,
  ).join('');
  const stylesRelId = `rId${sheets.length + 1}`;
  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${sheetRels}
  <Relationship Id="${stylesRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  let selectedFirst = false;
  const entries = [
    { name: '[Content_Types].xml', data: textEncoder.encode(contentTypesXml), compress: true },
    { name: '_rels/.rels', data: textEncoder.encode(rootRelsXml), compress: true },
    { name: 'xl/workbook.xml', data: textEncoder.encode(workbookXml), compress: true },
    { name: 'xl/_rels/workbook.xml.rels', data: textEncoder.encode(workbookRelsXml), compress: true },
    { name: 'xl/styles.xml', data: textEncoder.encode(buildStylesXml(options.fontName)), compress: true },
    ...sheets.map((sheet, index) => {
      const isVisible = !sheet.state || sheet.state === 'visible';
      const firstVisible = isVisible && !selectedFirst;
      if (firstVisible) selectedFirst = true;
      return {
        name: `xl/worksheets/sheet${index + 1}.xml`,
        data: textEncoder.encode(buildWorksheetXml(sheet, firstVisible)),
        compress: true,
      };
    }),
  ];

  return createZipArchive(entries);
}
