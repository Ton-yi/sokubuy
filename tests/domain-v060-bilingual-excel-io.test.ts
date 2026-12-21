import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { DOUJIN_GLOSSARY_BY_KEY } from '../src/i18n/glossary.ts';
import type { CloudDemandTask } from '../src/lib/cloud-demand.ts';
import type { FieldTaskState } from '../src/lib/field-operations.ts';
import { createZipArchive, isZipMagic, readZipArchive } from '../src/lib/zip-container.ts';
import { createRehearsalSupabaseClient } from '../src/lib/rehearsal-field-client.ts';
import { loadManagedTasks, type ManagedTask } from '../src/lib/task-management.ts';
import { loadTaskEntryCatalog, type TaskEntryCatalog } from '../src/lib/task-entry.ts';
import { groupBatchActivityEntries } from '../src/lib/field-task-activity-log-view.ts';
import type { TaskActivityEntry } from '../src/lib/field-task-activity-log.ts';
import {
  buildExcelExportBundle,
  computeSplitMatrixPreview,
  DEFAULT_EXCEL_FILENAME_ORDER,
  EXCEL_PRIORITY_LABELS,
  executeExcelImportPlan,
  formatExcelDayLabel,
  formatExcelPriority,
  getExcelColumnHeader,
  normalizeExcelColumnOptions,
  parseExcelImportFiles,
  parseExcelPriority,
  planExcelImport,
  recognizeExcelHeader,
  resolveExcelColumnConstraints,
  type ExcelEventContext,
  type ExcelExportOptions,
  type ExcelFileNameSegmentKey,
  type ExcelSplitMatrix,
  type ExcelSplitStrategy,
} from '../src/lib/excel/index.ts';

const textDecoder = new TextDecoder('utf-8');
const textEncoder = new TextEncoder();

const DAY_1 = '2026-12-30';
const DAY_2 = '2026-12-31';

const sampleCatalog: TaskEntryCatalog = {
  days: [DAY_1, DAY_2],
  customers: ['甲客户', '乙客户', '无料测试客户'],
  canAdd: true,
  halls: [
    {
      id: 'hall-e4-d1',
      day: DAY_1,
      name: '東4ホール',
      venueName: '東京ビッグサイト',
      mapId: 'map-e4-d1',
      canAdd: true,
      boothsLoaded: true,
      booths: [
        { id: 'b-d1-e4-a01a', code: 'A-01a', prefix: 'A', number: 1, suffix: 'a', cellId: 'c1', boothName: '星屑社' },
        { id: 'b-d1-e4-a01b', code: 'A-01b', prefix: 'A', number: 1, suffix: 'b', cellId: 'c1' },
        { id: 'b-d1-e4-a02a', code: 'A-02a', prefix: 'A', number: 2, suffix: 'a', cellId: 'c2' },
        { id: 'b-d1-e4-b05', code: 'B-05', prefix: 'B', number: 5, suffix: '', cellId: 'c3' },
      ],
    },
    {
      id: 'hall-w1-d1',
      day: DAY_1,
      name: '西1ホール',
      venueName: '東京ビッグサイト',
      mapId: 'map-w1-d1',
      canAdd: true,
      boothsLoaded: true,
      booths: [
        { id: 'b-d1-w1-c10a', code: 'C-10a', prefix: 'C', number: 10, suffix: 'a', cellId: 'c4' },
        { id: 'b-d1-w1-d12', code: 'D-12', prefix: 'D', number: 12, suffix: '', cellId: 'c5' },
      ],
    },
    {
      id: 'hall-e4-d2',
      day: DAY_2,
      name: '東4ホール',
      venueName: '東京ビッグサイト',
      mapId: 'map-e4-d2',
      canAdd: true,
      boothsLoaded: true,
      booths: [
        { id: 'b-d2-e4-a01a', code: 'A-01a', prefix: 'A', number: 1, suffix: 'a', cellId: 'c6' },
        { id: 'b-d2-e4-e03b', code: 'E-03b', prefix: 'E', number: 3, suffix: 'b', cellId: 'c7' },
      ],
    },
    {
      id: 'hall-w1-d2',
      day: DAY_2,
      name: '西1ホール',
      venueName: '東京ビッグサイト',
      mapId: 'map-w1-d2',
      canAdd: true,
      boothsLoaded: true,
      booths: [
        { id: 'b-d2-w1-f08a', code: 'F-08a', prefix: 'F', number: 8, suffix: 'a', cellId: 'c8' },
      ],
    },
  ],
};

function makeManagedTask(overrides: Partial<CloudDemandTask>, stateOverrides: Partial<FieldTaskState> = {}): ManagedTask {
  const taskId = overrides.taskId ?? '00000000-0000-4000-8000-000000000001';
  const row: CloudDemandTask = {
    taskId,
    taskVersion: '1',
    requestId: '00000000-0000-4000-8000-000000000101',
    eventMapId: 'map-e4-d1',
    eventBoothId: 'b-d1-e4-a01a',
    day: 1,
    eventDay: DAY_1,
    venueName: '東京ビッグサイト',
    hallName: '東4ホール',
    boothCode: 'A-01a',
    boothName: '星屑社',
    boothInfoUrl: 'https://x.com/hoshikuzu_circle/status/1234567890123456789?ref=long_query_param_example',
    boothURL: 'https://x.com/hoshikuzu_circle/status/1234567890123456789?ref=long_query_param_example',
    customerRef: 'cust-1',
    customerName: '甲客户',
    itemName: '冬コミ新刊セット',
    quantityRequested: 2,
    unitLabel: '件',
    referenceUnitPriceMinor: 1500,
    maxUnitPriceMinor: 2000,
    priority: 'high',
    note: '优先拿特典纸袋',
    boothCustomerNote: null,
    boothIsMapped: true,
    executionStatus: 'assigned',
    resultStatus: 'not_recorded',
    ...overrides,
  };
  const state: FieldTaskState = {
    taskId,
    version: row.taskVersion ?? '1',
    assigneeIds: [],
    executionStatus: row.executionStatus,
    resultStatus: row.resultStatus,
    provisional: null,
    purchase: null,
    ...stateOverrides,
  };
  return { row, state };
}

const multiContext: ExcelEventContext = {
  eventId: 'evt-c109-0001',
  eventName: 'C109 冬季即売会',
  days: [DAY_1, DAY_2],
  halls: [
    { day: DAY_1, venueName: '東京ビッグサイト', hallName: '東4ホール' },
    { day: DAY_1, venueName: '東京ビッグサイト', hallName: '西1ホール' },
    { day: DAY_2, venueName: '東京ビッグサイト', hallName: '東4ホール' },
    { day: DAY_2, venueName: '東京ビッグサイト', hallName: '西1ホール' },
  ],
  assignmentEnabled: true,
  requireTaskProducts: false,
  priorityMode: 'five_tier',
  baselineRevision: '42',
};

const sampleTasks: ManagedTask[] = [
  // Normal priced item + long URL + high priority
  makeManagedTask({
    taskId: '10000000-0000-4000-8000-000000000001',
    eventDay: DAY_1,
    day: 1,
    hallName: '東4ホール',
    eventBoothId: 'b-d1-e4-a01a',
    boothCode: 'A-01a',
    boothName: '星屑 & <月光> "社团" \'A\'',
    itemName: '新刊 & 特典 <限定>',
    quantityRequested: 2,
    referenceUnitPriceMinor: 1500,
    maxUnitPriceMinor: 2000,
    priority: 'must',
    note: '第一行备注\n第二行注意 <别折角>',
  }),
  // Free ¥0 item (Wave 2-B: 0 !== null)
  makeManagedTask({
    taskId: '10000000-0000-4000-8000-000000000002',
    eventDay: DAY_1,
    day: 1,
    hallName: '西1ホール',
    eventMapId: 'map-w1-d1',
    eventBoothId: 'b-d1-w1-c10a',
    boothCode: 'C-10a',
    boothName: '無料配布サークル',
    boothInfoUrl: null,
    boothURL: null,
    customerName: '无料测试客户',
    itemName: '無料折页',
    quantityRequested: 1,
    referenceUnitPriceMinor: 0,
    maxUnitPriceMinor: 0,
    priority: 'normal',
    note: null,
  }),
  // Blank price (null -> 待补价) + formula injection payload in circle/item/note
  makeManagedTask({
    taskId: '10000000-0000-4000-8000-000000000003',
    eventDay: DAY_2,
    day: 2,
    hallName: '東4ホール',
    eventMapId: 'map-e4-d2',
    eventBoothId: 'b-d2-e4-e03b',
    boothCode: 'E-03b',
    boothName: "=CMD|'/C calc'!A0",
    boothInfoUrl: 'https://example.com/very/long/path/to/circle/catalog?item=1&view=full#top',
    boothURL: 'https://example.com/very/long/path/to/circle/catalog?item=1&view=full#top',
    customerName: '乙客户',
    itemName: '+SUM(A1:A5) 特装版',
    quantityRequested: 3,
    referenceUnitPriceMinor: null,
    maxUnitPriceMinor: null,
    priority: 'casual',
    note: '-2+3 @HYPERLINK("http://evil")',
  }),
  // Productless pure-booth task (requireTaskProducts === false)
  makeManagedTask({
    taskId: '10000000-0000-4000-8000-000000000004',
    eventDay: DAY_2,
    day: 2,
    hallName: '西1ホール',
    eventMapId: 'map-w1-d2',
    eventBoothId: 'b-d2-w1-f08a',
    boothCode: 'F-08a',
    boothName: '纯摊位社团',
    boothInfoUrl: null,
    boothURL: null,
    customerName: '甲客户',
    itemName: '',
    quantityRequested: 1,
    referenceUnitPriceMinor: null,
    maxUnitPriceMinor: null,
    priority: 'low',
    note: '现场看品书现选',
  }),
];

async function injectGlobalNoteIntoXlsx(xlsxBytes: Uint8Array, noteLine1: string, noteLine2 = ''): Promise<Uint8Array> {
  const entries = await readZipArchive(xlsxBytes, { maxEntries: 128, maxEntryBytes: 12 * 1024 * 1024, maxTotalBytes: 32 * 1024 * 1024 });
  const wbXml = textDecoder.decode(entries.get('xl/workbook.xml')!.data);
  const relsXml = textDecoder.decode(entries.get('xl/_rels/workbook.xml.rels')!.data);

  // Locate summary sheet (汇总 or 集計)
  const sheetMatch = /<sheet\b[^>]*name="(汇总|集計)"[^>]*r:id="([^"]+)"/u.exec(wbXml);
  assert.ok(sheetMatch, 'Workbook must contain 汇总 or 集計 summary sheet');
  const rId = sheetMatch[2];
  const relMatch = new RegExp(`<Relationship\\b[^>]*Id="${rId}"[^>]*Target="([^"]+)"`, 'u').exec(relsXml);
  assert.ok(relMatch, 'Summary sheet relationship must exist');
  const targetPath = relMatch[1].startsWith('xl/') ? relMatch[1] : `xl/${relMatch[1].replace(/^\/+/, '')}`;
  const summaryEntry = entries.get(targetPath);
  assert.ok(summaryEntry, `Summary sheet XML ${targetPath} must exist`);

  let xml = textDecoder.decode(summaryEntry.data);
  // Locate the footer Global Note title row (skip Row 1 banner which may also mention 全局备注/全体メモ)
  const labelMatches = [...xml.matchAll(/<row\b[^>]*r="(\d+)"[^>]*>(?:(?!<\/row>).)*(?:全局备注|全体メモ|全体備考)(?:(?!<\/row>).)*<\/row>/gsu)]
    .filter(m => Number(m[1]) > 1);
  const labelRowMatch = labelMatches[labelMatches.length - 1];
  assert.ok(labelRowMatch, 'Summary sheet must contain footer 全局备注 / 全体メモ label row');
  const labelRowNum = Number(labelRowMatch[1]);
  const noteRow1 = labelRowNum + 1;

  const esc = (value: string) => value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  const combinedNote = noteLine2 ? `${noteLine1}\n${noteLine2}` : noteLine1;
  const rowRe = new RegExp(`(<row\\b[^>]*r="${noteRow1}"[^>]*>)([\\s\\S]*?)(<\\/row>)`, 'u');
  assert.match(xml, rowRe, `Summary sheet must contain global note input row ${noteRow1}`);
  xml = xml.replace(rowRe, `$1<c r="A${noteRow1}" t="inlineStr"><is><t xml:space="preserve">${esc(combinedNote)}</t></is></c>$3`);

  const nextEntries = [...entries.values()].map(entry => ({
    name: entry.name,
    data: entry.name === targetPath ? textEncoder.encode(xml) : entry.data,
    compress: true,
  }));
  return createZipArchive(nextEntries);
}

describe('v0.6.0 Bilingual Excel IO — Suite 1: Glossary, Bilingual Round-trip, Wave 2-B, URL wrapText & Security', () => {
  test('bilingual headers align with v3 locked template and recognize all src/i18n/glossary.ts terms', () => {
    assert.equal(formatExcelDayLabel(1), '1日目');
    assert.equal(formatExcelDayLabel(2), '2日目');
    assert.equal(formatExcelDayLabel(3), '3日目');

    assert.equal(recognizeExcelHeader(DOUJIN_GLOSSARY_BY_KEY.get('venue.spaceNumber')!.zhCN), 'boothCode');
    assert.equal(recognizeExcelHeader(DOUJIN_GLOSSARY_BY_KEY.get('venue.spaceNumber')!.ja), 'boothCode');
    assert.equal(recognizeExcelHeader(DOUJIN_GLOSSARY_BY_KEY.get('catalog.circleName')!.zhCN), 'boothName');
    assert.equal(recognizeExcelHeader(DOUJIN_GLOSSARY_BY_KEY.get('catalog.circleName')!.ja), 'boothName');
    assert.equal(recognizeExcelHeader(DOUJIN_GLOSSARY_BY_KEY.get('venue.hall')!.zhCN), 'hall');
    assert.equal(recognizeExcelHeader(DOUJIN_GLOSSARY_BY_KEY.get('venue.hall')!.ja), 'hall');
    assert.equal(recognizeExcelHeader(DOUJIN_GLOSSARY_BY_KEY.get('collaboration.client')!.zhCN), 'customerName');
    assert.equal(recognizeExcelHeader(DOUJIN_GLOSSARY_BY_KEY.get('collaboration.client')!.ja), 'customerName');
    assert.equal(recognizeExcelHeader(DOUJIN_GLOSSARY_BY_KEY.get('catalog.item')!.zhCN), 'itemName');
    assert.equal(recognizeExcelHeader(DOUJIN_GLOSSARY_BY_KEY.get('catalog.item')!.ja), 'itemName');
    assert.equal(recognizeExcelHeader(DOUJIN_GLOSSARY_BY_KEY.get('catalog.price')!.zhCN), 'referencePrice');
    assert.equal(recognizeExcelHeader(DOUJIN_GLOSSARY_BY_KEY.get('catalog.price')!.ja), 'referencePrice');

    // v3 locked bilingual display headers round-trip through recognizeExcelHeader
    assert.equal(getExcelColumnHeader('boothName', 'zh-CN'), '社团名');
    assert.equal(getExcelColumnHeader('boothName', 'ja'), 'サークル名');
    assert.equal(getExcelColumnHeader('hall', 'zh-CN'), '展厅');
    assert.equal(getExcelColumnHeader('hall', 'ja'), 'ホール');
    assert.equal(recognizeExcelHeader(getExcelColumnHeader('boothCode', 'zh-CN')), 'boothCode');
    assert.equal(recognizeExcelHeader(getExcelColumnHeader('boothCode', 'ja')), 'boothCode');
    assert.equal(recognizeExcelHeader(getExcelColumnHeader('boothNote', 'zh-CN')), 'boothNote');
    assert.equal(recognizeExcelHeader(getExcelColumnHeader('boothNote', 'ja')), 'boothNote');
  });

  for (const locale of ['zh-CN', 'ja'] as const) {
    test(`blank template (${locale}) has valid OOXML structure, frozen header, Data Validation, summary dates, and hidden _sokubuy_meta`, async () => {
      const options: ExcelExportOptions = {
        mode: 'template',
        locale,
        splitMatrix: { byDay: 'none', byHall: 'none' },
        columns: normalizeExcelColumnOptions(multiContext),
      };
      const bundle = await buildExcelExportBundle({ context: multiContext, options, tasks: [] });
      assert.equal(bundle.isZip, false);
      assert.equal(bundle.files.length, 1);
      assert.ok(bundle.fileName.endsWith('.xlsx'));
      assert.equal(isZipMagic(bundle.bytes), true);

      const entries = await readZipArchive(bundle.bytes, { maxEntries: 128, maxEntryBytes: 12 * 1024 * 1024, maxTotalBytes: 32 * 1024 * 1024 });
      const wbXml = textDecoder.decode(entries.get('xl/workbook.xml')!.data);
      const stylesXml = textDecoder.decode(entries.get('xl/styles.xml')!.data);
      const sheet1Xml = textDecoder.decode(entries.get('xl/worksheets/sheet1.xml')!.data);

      assert.match(wbXml, /name="_sokubuy_meta"[^>]*state="(?:veryHidden|hidden)"/u);
      assert.match(wbXml, locale === 'zh-CN' ? /name="汇总"/u : /name="集計"/u);
      assert.match(sheet1Xml, /<pane\b[^>]*ySplit="2"[^>]*topLeftCell="A3"[^>]*state="frozen"/u, 'Banner + Header rows (1..2) must be frozen while Row 3 hint scrolls');
      assert.match(sheet1Xml, /<dataValidations\b/u, 'Template sheet must include Excel Data Validation dropdowns');
      assert.match(stylesXml, /wrapText="0"/u, 'Styles must define explicit wrapText="0" for URL cells');

      const parsed = await parseExcelImportFiles([{ name: bundle.fileName, bytes: bundle.bytes }], multiContext);
      assert.equal(parsed.rows.length, 0);
      assert.equal(parsed.metaMismatches.length, 0);
      assert.equal(parsed.globalNotes.length, 0);
      assert.equal(parsed.workbooks[0]?.meta?.locale, locale);
      assert.equal(parsed.workbooks[0]?.meta?.exportMode, 'template');
    });

    test(`populated export (${locale}) round-trips 100% losslessly with ¥0 vs null, productless row, XML escapes, wrapText=0, and formula injection guard`, async () => {
      const options: ExcelExportOptions = {
        mode: 'tasks',
        locale,
        splitMatrix: { byDay: 'none', byHall: 'none' },
        columns: normalizeExcelColumnOptions(multiContext),
      };
      const bundle = await buildExcelExportBundle({ context: multiContext, options, tasks: sampleTasks });
      assert.equal(bundle.isZip, false);

      const entries = await readZipArchive(bundle.bytes, { maxEntries: 128, maxEntryBytes: 12 * 1024 * 1024, maxTotalBytes: 32 * 1024 * 1024 });
      const sheet1Xml = textDecoder.decode(entries.get('xl/worksheets/sheet1.xml')!.data);
      const stylesXml = textDecoder.decode(entries.get('xl/styles.xml')!.data);

      // User-controlled payloads must NEVER appear inside <f> formula nodes; they must be inlineStr with quotePrefix="1"
      const formulaTags = [...sheet1Xml.matchAll(/<f\b[^>]*>([\s\S]*?)<\/f>/gu)].map(m => m[1]);
      for (const fBody of formulaTags) {
        assert.doesNotMatch(fBody, /CMD|calc|HYPERLINK|evil|特装版/u, 'User text must never be emitted inside <f> formula nodes');
      }
      assert.match(sheet1Xml, /t="inlineStr"><is><t[^>]*>=CMD\|&apos;\/C calc&apos;!A0<\/t>/u);
      // Formula-guarded style must include quotePrefix="1"
      assert.match(stylesXml, /quotePrefix="1"/u, 'Formula-leading text cells must use a quotePrefix="1" style');
      // Day values must be 1日目 / 2日目 regardless of zh-CN or ja
      assert.match(sheet1Xml, />1日目</u);
      assert.match(sheet1Xml, />2日目</u);
      // URL cell must reference a style with wrapText="0"
      const urlCellMatch = /<c\b[^>]*s="(\d+)"[^>]*t="inlineStr"><is><t[^>]*>https:\/\/x\.com\/hoshikuzu_circle/u.exec(sheet1Xml);
      assert.ok(urlCellMatch, 'URL cell must be written as inlineStr with a style index');
      const urlStyleIdx = Number(urlCellMatch[1]);
      const cellXfsBlock = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/u.exec(stylesXml)?.[1] ?? '';
      const xfs = [...cellXfsBlock.matchAll(/<xf\b[\s\S]*?(?:\/>|<\/xf>)/gu)].map(m => m[0]);
      assert.ok(xfs[urlStyleIdx], `cellXfs must contain index ${urlStyleIdx}`);
      assert.match(xfs[urlStyleIdx], /wrapText="0"/u, 'URL cell style must explicitly specify wrapText="0"');

      // Summary sheet includes ISO calendar dates
      const summaryEntry = [...entries.entries()].find(([name]) => name.startsWith('xl/worksheets/sheet') && textDecoder.decode(entries.get(name)!.data).includes(DAY_1));
      assert.ok(summaryEntry, 'Summary sheet must display ISO dates like 2026-12-30');

      // Round-trip parse
      const parsed = await parseExcelImportFiles([{ name: bundle.fileName, bytes: bundle.bytes }], multiContext);
      assert.equal(parsed.metaMismatches.length, 0);
      assert.equal(parsed.rows.length, sampleTasks.length);

      const byTaskId = new Map(parsed.rows.map(row => [row.taskId, row]));
      const r1 = byTaskId.get('10000000-0000-4000-8000-000000000001')!;
      assert.equal(r1.eventDay, DAY_1);
      assert.equal(r1.dayNumber, 1);
      assert.equal(r1.hallName, '東4ホール');
      assert.equal(r1.boothCode, 'A-01a');
      assert.equal(r1.boothName, '星屑 & <月光> "社团" \'A\'');
      assert.equal(r1.itemName, '新刊 & 特典 <限定>');
      assert.equal(r1.quantityRequested, 2);
      assert.equal(r1.referenceUnitPriceMinor, 1500);
      assert.equal(r1.maxUnitPriceMinor, 2000);
      assert.equal(r1.priority, 'must');
      assert.equal(r1.orderNote, '第一行备注\n第二行注意 <别折角>');
      assert.equal(r1.boothInfoUrl, 'https://x.com/hoshikuzu_circle/status/1234567890123456789?ref=long_query_param_example');

      // Wave 2-B: 0 stays strictly 0
      const r2 = byTaskId.get('10000000-0000-4000-8000-000000000002')!;
      assert.strictEqual(r2.referenceUnitPriceMinor, 0);
      assert.strictEqual(r2.maxUnitPriceMinor, 0);
      assert.equal(r2.hallName, '西1ホール');

      // Wave 2-B: null stays strictly null + formula strings preserved verbatim as plain text
      const r3 = byTaskId.get('10000000-0000-4000-8000-000000000003')!;
      assert.strictEqual(r3.referenceUnitPriceMinor, null);
      assert.strictEqual(r3.maxUnitPriceMinor, null);
      assert.equal(r3.boothName, "=CMD|'/C calc'!A0");
      assert.equal(r3.itemName, '+SUM(A1:A5) 特装版');
      assert.equal(r3.orderNote, '-2+3 @HYPERLINK("http://evil")');
      assert.equal(r3.eventDay, DAY_2);
      assert.equal(r3.priority, 'casual');

      // Pure booth row (itemName === '') round-trips cleanly
      const r4 = byTaskId.get('10000000-0000-4000-8000-000000000004')!;
      assert.strictEqual(r4.itemName, '');
      assert.strictEqual(r4.referenceUnitPriceMinor, null);
      assert.equal(r4.orderNote, '现场看品书现选');
    });
  }

  test('parser supports Excel-resaved xl/sharedStrings.xml (t="s" with rich text) and rejects XXE / zip bomb limits', async () => {
    const sharedStringsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="10" uniqueCount="10">
  <si><t>開催日</t></si>
  <si><t>ホール</t></si>
  <si><t>配置番号</t></si>
  <si><t>サークル名</t></si>
  <si><t>依頼者</t></si>
  <si><t>頒布物</t></si>
  <si><t>数量</t></si>
  <si><t>頒布価格</t></si>
  <si><r><t>1日目</t></r></si>
  <si><r><t>東4</t></r><r><t>ホール</t></r></si>
</sst>`;
    const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="s"><v>0</v></c>
      <c r="B1" t="s"><v>1</v></c>
      <c r="C1" t="s"><v>2</v></c>
      <c r="D1" t="s"><v>3</v></c>
      <c r="E1" t="s"><v>4</v></c>
      <c r="F1" t="s"><v>5</v></c>
      <c r="G1" t="s"><v>6</v></c>
      <c r="H1" t="s"><v>7</v></c>
    </row>
    <row r="2">
      <c r="A2" t="s"><v>8</v></c>
      <c r="B2" t="s"><v>9</v></c>
      <c r="C2" t="inlineStr"><is><t>A-02a</t></is></c>
      <c r="D2" t="inlineStr"><is><t>Excel再保存社</t></is></c>
      <c r="E2" t="inlineStr"><is><t>甲客户</t></is></c>
      <c r="F2" t="inlineStr"><is><t>新刊画集</t></is></c>
      <c r="G2"><v>2</v></c>
      <c r="H2"><v>0</v></c>
    </row>
  </sheetData>
</worksheet>`;
    const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="依頼一覧" sheetId="1" r:id="rId1"/></sheets>
</workbook>`;
    const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>`;
    const ctXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
</Types>`;

    const validXlsx = await createZipArchive([
      { name: '[Content_Types].xml', data: textEncoder.encode(ctXml), compress: true },
      { name: 'xl/workbook.xml', data: textEncoder.encode(workbookXml), compress: true },
      { name: 'xl/_rels/workbook.xml.rels', data: textEncoder.encode(relsXml), compress: true },
      { name: 'xl/sharedStrings.xml', data: textEncoder.encode(sharedStringsXml), compress: true },
      { name: 'xl/worksheets/sheet1.xml', data: textEncoder.encode(sheetXml), compress: true },
    ]);
    const parsed = await parseExcelImportFiles([{ name: 'resaved.xlsx', bytes: validXlsx }], multiContext);
    assert.equal(parsed.rows.length, 1);
    assert.equal(parsed.rows[0].eventDay, DAY_1);
    assert.equal(parsed.rows[0].hallName, '東4ホール');
    assert.equal(parsed.rows[0].boothCode, 'A-02a');
    assert.strictEqual(parsed.rows[0].referenceUnitPriceMinor, 0);

    // XXE rejection
    const xxeSheetXml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE foo [ <!ENTITY xxe SYSTEM "file:///etc/passwd"> ]>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/></worksheet>`;
    const xxeXlsx = await createZipArchive([
      { name: '[Content_Types].xml', data: textEncoder.encode(ctXml), compress: true },
      { name: 'xl/workbook.xml', data: textEncoder.encode(workbookXml), compress: true },
      { name: 'xl/_rels/workbook.xml.rels', data: textEncoder.encode(relsXml), compress: true },
      { name: 'xl/worksheets/sheet1.xml', data: textEncoder.encode(xxeSheetXml), compress: true },
    ]);
    await assert.rejects(
      () => parseExcelImportFiles([{ name: 'xxe.xlsx', bytes: xxeXlsx }], multiContext),
      /DOCTYPE|实体|安全|无效/u,
    );

    // ZipReadLimits enforcement
    await assert.rejects(
      () => parseExcelImportFiles([{ name: 'tiny-limit.xlsx', bytes: validXlsx }], multiContext, { maxTotalBytes: 128 }),
      /大小限制/u,
    );
  });
});

describe('v0.6.0 Bilingual Excel IO — Suite 2: All 9 Split Matrix Combinations (byDay × byHall)', () => {
  const strategies: readonly ExcelSplitStrategy[] = ['none', 'sheet', 'file'];
  const expectedCounts: Record<string, { files: number; dataSheetsPerFile: number[]; isZip: boolean }> = {
    'none:none': { files: 1, dataSheetsPerFile: [1], isZip: false },
    'none:sheet': { files: 1, dataSheetsPerFile: [2], isZip: false },
    'none:file': { files: 2, dataSheetsPerFile: [1, 1], isZip: true },
    'sheet:none': { files: 1, dataSheetsPerFile: [2], isZip: false },
    'sheet:sheet': { files: 1, dataSheetsPerFile: [4], isZip: false },
    'sheet:file': { files: 2, dataSheetsPerFile: [2, 2], isZip: true },
    'file:none': { files: 2, dataSheetsPerFile: [1, 1], isZip: true },
    'file:sheet': { files: 2, dataSheetsPerFile: [2, 2], isZip: true },
    'file:file': { files: 4, dataSheetsPerFile: [1, 1, 1, 1], isZip: true },
  };

  for (const byDay of strategies) {
    for (const byHall of strategies) {
      const key = `${byDay}:${byHall}`;
      test(`matrix (${key}) exports expected files/sheets and merges back 100% identically`, async () => {
        const splitMatrix: ExcelSplitMatrix = { byDay, byHall };
        const options: ExcelExportOptions = {
          mode: 'tasks',
          locale: 'zh-CN',
          splitMatrix,
          columns: normalizeExcelColumnOptions(multiContext),
        };
        const preview = computeSplitMatrixPreview(multiContext, options, sampleTasks);
        const expected = expectedCounts[key];
        assert.equal(preview.fileCount, expected.files, `${key} fileCount mismatch`);
        assert.equal(preview.isZip, expected.isZip, `${key} isZip mismatch`);
        assert.deepEqual(preview.files.map(f => f.sheets.length), expected.dataSheetsPerFile, `${key} dataSheetsPerFile mismatch`);

        const bundle = await buildExcelExportBundle({ context: multiContext, options, tasks: sampleTasks });
        assert.equal(bundle.isZip, expected.isZip);
        assert.equal(bundle.files.length, expected.files);
        assert.ok(bundle.fileName.endsWith(expected.isZip ? '.zip' : '.xlsx'));

        // Feed the exported bundle (.xlsx or .zip) directly into the parser
        const parsed = await parseExcelImportFiles([{ name: bundle.fileName, bytes: bundle.bytes }], multiContext);
        assert.equal(parsed.metaMismatches.length, 0);
        assert.equal(parsed.rows.length, sampleTasks.length, `${key} must round-trip all ${sampleTasks.length} rows`);

        const parsedIds = parsed.rows.map(r => r.taskId).sort();
        const expectedIds = sampleTasks.map(t => t.row.taskId).sort();
        assert.deepEqual(parsedIds, expectedIds, `${key} round-tripped task IDs must match exactly`);

        // Spot-check price & day/hall fidelity across every split mode
        const freeRow = parsed.rows.find(r => r.taskId === '10000000-0000-4000-8000-000000000002')!;
        assert.strictEqual(freeRow.referenceUnitPriceMinor, 0);
        assert.equal(freeRow.eventDay, DAY_1);
        assert.equal(freeRow.hallName, '西1ホール');

        const nullPriceRow = parsed.rows.find(r => r.taskId === '10000000-0000-4000-8000-000000000003')!;
        assert.strictEqual(nullPriceRow.referenceUnitPriceMinor, null);
        assert.equal(nullPriceRow.eventDay, DAY_2);
        assert.equal(nullPriceRow.hallName, '東4ホール');
      });
    }
  }
});

describe('v0.6.0 Bilingual Excel IO — Suite 3: Column Constraints, Preferences & Cross-Event Guard', () => {
  test('multi-day/multi-hall locks Day and Hall columns; single-day/single-hall allows omitting them and infers on import', async () => {
    const multiConstraints = resolveExcelColumnConstraints(multiContext);
    assert.equal(multiConstraints.dayLocked, true);
    assert.equal(multiConstraints.hallLocked, true);
    assert.equal(multiConstraints.orderNoteLocked, true);

    const forced = normalizeExcelColumnOptions(multiContext, {
      includeDay: false,
      includeHall: false,
      includeOrderNote: false as unknown as true,
    });
    assert.equal(forced.includeDay, true, 'Multi-day event must force includeDay=true');
    assert.equal(forced.includeHall, true, 'Multi-hall event must force includeHall=true');
    assert.equal(forced.includeOrderNote, true, 'Order note must always be included on export');

    const singleContext: ExcelEventContext = {
      eventId: 'evt-single-0001',
      eventName: '单日单厅即売会',
      days: [DAY_1],
      halls: [{ day: DAY_1, venueName: '東京ビッグサイト', hallName: '東4ホール' }],
      assignmentEnabled: false,
      requireTaskProducts: false,
      priorityMode: 'off',
    };
    const singleConstraints = resolveExcelColumnConstraints(singleContext);
    assert.equal(singleConstraints.dayLocked, false);
    assert.equal(singleConstraints.hallLocked, false);
    assert.equal(singleConstraints.priorityAvailable, false);

    const compactColumns = normalizeExcelColumnOptions(singleContext, {
      includeDay: false,
      includeHall: false,
      includePriority: true,
    });
    assert.equal(compactColumns.includeDay, false);
    assert.equal(compactColumns.includeHall, false);
    assert.equal(compactColumns.includePriority, false, 'priorityMode=off must disable priority column');
    assert.equal(compactColumns.includeOrderNote, true);

    const singleTask = sampleTasks[0];
    const bundle = await buildExcelExportBundle({
      context: singleContext,
      options: { mode: 'tasks', locale: 'zh-CN', splitMatrix: { byDay: 'none', byHall: 'none' }, columns: compactColumns },
      tasks: [singleTask],
    });

    // Verify assignment guidance is hidden when assignmentEnabled === false
    const entries = await readZipArchive(bundle.bytes, { maxEntries: 128, maxEntryBytes: 12 * 1024 * 1024, maxTotalBytes: 32 * 1024 * 1024 });
    const summaryXml = [...entries.entries()]
      .filter(([name]) => name.startsWith('xl/worksheets/sheet'))
      .map(([, entry]) => textDecoder.decode(entry.data))
      .find(xml => xml.includes('全局备注'))!;
    assert.ok(summaryXml, 'Summary sheet must exist');
    assert.doesNotMatch(summaryXml, /指派|買い出し担当/u, 'When assignmentEnabled=false, summary must omit assignment guidance');

    // Re-import infers the sole day and sole hall even though Day/Hall columns were omitted
    const parsed = await parseExcelImportFiles([{ name: bundle.fileName, bytes: bundle.bytes }], singleContext);
    assert.equal(parsed.rows.length, 1);
    assert.equal(parsed.rows[0].eventDay, DAY_1);
    assert.equal(parsed.rows[0].hallName, '東4ホール');
  });

  test('_sokubuy_meta detects cross-event workbook mismatch and blocks quick commit', async () => {
    const bundle = await buildExcelExportBundle({
      context: multiContext,
      options: {
        mode: 'tasks',
        locale: 'ja',
        splitMatrix: { byDay: 'none', byHall: 'none' },
        columns: normalizeExcelColumnOptions(multiContext),
      },
      tasks: [sampleTasks[0]],
    });
    const otherContext: ExcelEventContext = { ...multiContext, eventId: 'evt-other-9999', eventName: '其他活动' };
    const parsed = await parseExcelImportFiles([{ name: bundle.fileName, bytes: bundle.bytes }], otherContext);
    assert.equal(parsed.metaMismatches.length, 1);
    assert.equal(parsed.metaMismatches[0].workbookEventId, multiContext.eventId);

    const plan = planExcelImport({
      batch: parsed,
      catalog: sampleCatalog,
      existingTasks: [],
      context: otherContext,
      options: { mode: 'incremental', ignoreOrderNotes: false },
    });
    assert.equal(plan.canQuickCommit, false, 'Cross-event mismatch must disable quick commit');
  });
});

describe('v0.6.0 Bilingual Excel IO — Suite 4: Global Note, Diff/Conflict Planning, Protected Tasks, Execution & Activity Log', () => {
  test('Summary Global Note is extracted and blocks quick commit until acknowledged', async () => {
    const bundle = await buildExcelExportBundle({
      context: multiContext,
      options: {
        mode: 'tasks',
        locale: 'zh-CN',
        splitMatrix: { byDay: 'none', byHall: 'none' },
        columns: normalizeExcelColumnOptions(multiContext),
      },
      tasks: [sampleTasks[0]],
    });
    const withNote = await injectGlobalNoteIntoXlsx(bundle.bytes, '客户临时改单：A-01a 请优先排', '若完售改买既刊');
    const parsed = await parseExcelImportFiles([{ name: 'with-note.xlsx', bytes: withNote }], multiContext);
    assert.equal(parsed.globalNotes.length, 1);
    assert.match(parsed.globalNotes[0].text, /客户临时改单：A-01a 请优先排/);
    assert.match(parsed.globalNotes[0].text, /若完售改买既刊/);

    const plan = planExcelImport({
      batch: parsed,
      catalog: sampleCatalog,
      existingTasks: [],
      context: multiContext,
      options: { mode: 'incremental', ignoreOrderNotes: false },
    });
    assert.equal(plan.globalNotes.length, 1);
    assert.equal(plan.canQuickCommit, false, 'Non-empty global note must block quick commit');
  });

  test('incremental vs full_sync planning classifies new/unchanged/update/unmatched/locked and strictly protects transacted tasks', async () => {
    const purchasedTask = makeManagedTask(
      {
        taskId: '20000000-0000-4000-8000-000000000001',
        eventDay: DAY_1,
        hallName: '東4ホール',
        eventBoothId: 'b-d1-e4-a01a',
        boothCode: 'A-01a',
        customerName: '甲客户',
        itemName: '已实购新刊',
        quantityRequested: 1,
        referenceUnitPriceMinor: 1000,
        note: '原备注',
        executionStatus: 'done',
        resultStatus: 'purchased',
      },
      {
        executionStatus: 'done',
        resultStatus: 'purchased',
        purchase: {
          id: 'p-1',
          quantity: 1,
          unitPriceMinor: 1000,
          amountMinor: 1000,
          note: '',
          resultStatus: 'purchased',
          recordedBy: 'u1',
          recordedAt: '2026-12-30T02:00:00Z',
        },
      },
    );
    const openTaskToDelete = makeManagedTask({
      taskId: '20000000-0000-4000-8000-000000000002',
      eventDay: DAY_1,
      hallName: '東4ホール',
      eventBoothId: 'b-d1-e4-b05',
      boothCode: 'B-05',
      customerName: '乙客户',
      itemName: '未执行待删项',
      quantityRequested: 1,
      referenceUnitPriceMinor: 800,
      note: '旧备注',
    });
    const openTaskToEdit = makeManagedTask({
      taskId: '20000000-0000-4000-8000-000000000003',
      eventDay: DAY_1,
      hallName: '東4ホール',
      eventBoothId: 'b-d1-e4-a02a',
      boothCode: 'A-02a',
      customerName: '甲客户',
      itemName: '待更新商品',
      quantityRequested: 1,
      referenceUnitPriceMinor: 500,
      note: '旧订单备注',
    });

    // Build an import batch manually via export of modified rows
    const incomingTasks: ManagedTask[] = [
      // Modified orderNote & price on openTaskToEdit
      makeManagedTask({
        ...openTaskToEdit.row,
        referenceUnitPriceMinor: 600,
        note: '新订单备注',
      }),
      // Brand new task on valid booth
      makeManagedTask({
        taskId: '',
        eventDay: DAY_1,
        hallName: '東4ホール',
        eventBoothId: 'b-d1-e4-a01b',
        boothCode: 'A-01b',
        customerName: '甲客户',
        itemName: '新增商品',
        quantityRequested: 2,
        referenceUnitPriceMinor: 0,
        note: null,
      }),
      // Unmatched booth code
      makeManagedTask({
        taskId: '',
        eventDay: DAY_1,
        hallName: '東4ホール',
        eventBoothId: 'missing',
        boothCode: 'Z-99a',
        customerName: '甲客户',
        itemName: '错号商品',
        quantityRequested: 1,
        referenceUnitPriceMinor: 500,
      }),
    ];
    const bundle = await buildExcelExportBundle({
      context: multiContext,
      options: {
        mode: 'tasks',
        locale: 'zh-CN',
        splitMatrix: { byDay: 'none', byHall: 'none' },
        columns: normalizeExcelColumnOptions(multiContext),
      },
      tasks: incomingTasks,
    });
    const parsed = await parseExcelImportFiles([{ name: bundle.fileName, bytes: bundle.bytes }], multiContext);
    const existing = [purchasedTask, openTaskToDelete, openTaskToEdit];

    // Incremental mode with ignoreOrderNotes=false
    const incPlan = planExcelImport({
      batch: parsed,
      catalog: sampleCatalog,
      existingTasks: existing,
      context: multiContext,
      options: { mode: 'incremental', ignoreOrderNotes: false },
    });
    assert.equal(incPlan.summary.newCount, 1);
    assert.equal(incPlan.summary.updateCount, 1);
    assert.equal(incPlan.summary.conflictCount, 1);
    assert.equal(incPlan.summary.deleteCandidateCount, 0);
    assert.equal(incPlan.canQuickCommit, false);
    const updateItem = incPlan.items.find(item => item.status === 'update')!;
    assert.ok(updateItem.diffs.some(d => d.field === 'referenceUnitPriceMinor'));
    assert.ok(updateItem.diffs.some(d => d.field === 'orderNote'));

    // ignoreOrderNotes=true suppresses note diff when only note differs
    const noteOnlyBundle = await buildExcelExportBundle({
      context: multiContext,
      options: {
        mode: 'tasks',
        locale: 'zh-CN',
        splitMatrix: { byDay: 'none', byHall: 'none' },
        columns: normalizeExcelColumnOptions(multiContext),
      },
      tasks: [makeManagedTask({ ...openTaskToEdit.row, note: '仅备注变化' })],
    });
    const noteOnlyParsed = await parseExcelImportFiles([{ name: noteOnlyBundle.fileName, bytes: noteOnlyBundle.bytes }], multiContext);
    const ignoredPlan = planExcelImport({
      batch: noteOnlyParsed,
      catalog: sampleCatalog,
      existingTasks: [openTaskToEdit],
      context: multiContext,
      options: { mode: 'incremental', ignoreOrderNotes: true },
    });
    assert.equal(ignoredPlan.summary.unchangedCount, 1);
    assert.equal(ignoredPlan.summary.updateCount, 0);

    // Full sync mode: openTaskToDelete -> delete_candidate; purchasedTask -> protected_keep (NEVER delete!)
    const fullPlan = planExcelImport({
      batch: parsed,
      catalog: sampleCatalog,
      existingTasks: existing,
      context: multiContext,
      options: { mode: 'full_sync', ignoreOrderNotes: false },
    });
    assert.equal(fullPlan.canQuickCommit, false);
    assert.deepEqual(
      fullPlan.deleteCandidates.map(item => item.existingTask.row.taskId),
      [openTaskToDelete.row.taskId],
    );
    assert.deepEqual(
      fullPlan.protectedKeep.map(item => item.existingTask.row.taskId),
      [purchasedTask.row.taskId],
    );

    // Manual override resolves unmatched Z-99a to valid booth B-05
    const unmatchedItem = incPlan.items.find(item => item.status === 'conflict_unmatched_booth')!;
    const resolvedPlan = planExcelImport({
      batch: parsed,
      catalog: sampleCatalog,
      existingTasks: existing,
      context: multiContext,
      options: {
        mode: 'incremental',
        ignoreOrderNotes: false,
        manualBoothOverrides: new Map([[unmatchedItem.key, { boothId: 'b-d1-e4-b05' }]]),
      },
    });
    assert.equal(resolvedPlan.summary.conflictCount, 0);
    assert.equal(resolvedPlan.summary.newCount, 2);

    // requireTaskProducts=true rejects empty itemName
    const strictContext: ExcelEventContext = { ...multiContext, requireTaskProducts: true };
    const productlessBundle = await buildExcelExportBundle({
      context: multiContext,
      options: {
        mode: 'tasks',
        locale: 'zh-CN',
        splitMatrix: { byDay: 'none', byHall: 'none' },
        columns: normalizeExcelColumnOptions(multiContext),
      },
      tasks: [sampleTasks[3]],
    });
    const productlessParsed = await parseExcelImportFiles([{ name: productlessBundle.fileName, bytes: productlessBundle.bytes }], strictContext);
    const strictPlan = planExcelImport({
      batch: productlessParsed,
      catalog: sampleCatalog,
      existingTasks: [],
      context: strictContext,
      options: { mode: 'incremental', ignoreOrderNotes: false },
    });
    assert.equal(strictPlan.items[0].status, 'conflict_invalid_row');
  });

  test('end-to-end execution against rehearsal client creates ¥0 and null-price tasks and updates existing tasks', async () => {
    const sandbox = createRehearsalSupabaseClient({ reset: true });
    const scope = { client: sandbox.client, teamId: sandbox.teamId, eventId: sandbox.eventId, userId: sandbox.userId };
    const signal = new AbortController().signal;

    const loaded = await loadManagedTasks(scope, signal);
    const catalog = await loadTaskEntryCatalog(scope, signal, { loadAllDays: true });
    const context: ExcelEventContext = {
      eventId: sandbox.eventId,
      eventName: '演练活动',
      days: sandbox.eventDays,
      halls: catalog.halls.map(h => ({ day: h.day, venueName: h.venueName, hallName: h.name })),
      assignmentEnabled: loaded.snapshot.assignmentEnabled !== false,
      requireTaskProducts: loaded.snapshot.requireTaskProducts !== false,
      priorityMode: loaded.snapshot.priorityMode ?? 'three_tier',
      lockedDays: loaded.snapshot.frozenDays,
      baselineRevision: loaded.snapshot.revision,
    };

    const editable = loaded.tasks.find(t => t.row.boothIsMapped !== false && t.state.resultStatus === 'not_recorded' && t.state.purchase == null)!;
    assert.ok(editable, 'Rehearsal dataset must have at least one editable open task');

    const newFreeRow: ManagedTask = makeManagedTask({
      ...editable.row,
      taskId: '',
      customerName: 'Excel新客户',
      itemName: 'Excel无料册',
      quantityRequested: 2,
      referenceUnitPriceMinor: 0,
      maxUnitPriceMinor: null,
      note: '无料测试',
    });
    const newBlankRow: ManagedTask = makeManagedTask({
      ...editable.row,
      taskId: '',
      customerName: 'Excel新客户',
      itemName: 'Excel待补价画集',
      quantityRequested: 1,
      referenceUnitPriceMinor: null,
      maxUnitPriceMinor: 3000,
      note: '待补价测试',
    });
    const updatedEditable: ManagedTask = {
      ...editable,
      row: { ...editable.row, quantityRequested: editable.row.quantityRequested + 1 },
    };

    const bundle = await buildExcelExportBundle({
      context,
      options: {
        mode: 'tasks',
        locale: 'ja',
        splitMatrix: { byDay: 'none', byHall: 'none' },
        columns: normalizeExcelColumnOptions(context),
      },
      tasks: [updatedEditable, newFreeRow, newBlankRow],
    });

    const parsed = await parseExcelImportFiles([{ name: bundle.fileName, bytes: bundle.bytes }], context);
    const plan = planExcelImport({
      batch: parsed,
      catalog,
      existingTasks: loaded.tasks,
      context,
      options: { mode: 'incremental', ignoreOrderNotes: false },
    });
    assert.equal(plan.summary.newCount, 2);
    assert.equal(plan.summary.updateCount, 1);

    const commit = await executeExcelImportPlan({
      scope,
      plan,
      catalog,
      baselineRevision: loaded.snapshot.revision,
      signal,
    });
    assert.equal(commit.addedCount, 2);
    assert.equal(commit.updatedCount, 1);
    assert.equal(commit.deletedCount, 0);
    assert.equal(commit.errors.length, 0);

    const after = await loadManagedTasks(scope, signal);
    const createdFree = after.tasks.find(t => t.row.customerName === 'Excel新客户' && t.row.itemName === 'Excel无料册');
    const createdBlank = after.tasks.find(t => t.row.customerName === 'Excel新客户' && t.row.itemName === 'Excel待补价画集');
    const refreshedEdited = after.tasks.find(t => t.row.taskId === editable.row.taskId);
    assert.ok(createdFree, 'Created ¥0 task must persist in rehearsal client');
    assert.strictEqual(createdFree.row.referenceUnitPriceMinor, 0);
    assert.ok(createdBlank, 'Created null-price task must persist in rehearsal client');
    assert.strictEqual(createdBlank.row.referenceUnitPriceMinor, null);
    assert.equal(refreshedEdited?.row.quantityRequested, editable.row.quantityRequested + 1);
  });

  test('groupBatchActivityEntries folds consecutive same-actor batch writes into collapsible groups', () => {
    const entries: TaskActivityEntry[] = [
      {
        revision: '103',
        command: 'task_entry_add',
        kind: 'created',
        occurredAt: '2026-12-30T01:00:05Z',
        actorName: '管理员A',
        tasks: [{ taskId: 't3', taskLabel: '新刊3', boothCode: 'A-03a', eventDay: DAY_1 }],
        taskCount: 1,
      },
      {
        revision: '102',
        command: 'task_booth_edit',
        kind: 'location',
        occurredAt: '2026-12-30T01:00:03Z',
        actorName: '管理员A',
        tasks: [{ taskId: 't2', taskLabel: '新刊2', boothCode: 'A-02a', eventDay: DAY_1 }],
        taskCount: 1,
      },
      {
        revision: '101',
        command: 'task_entry_add',
        kind: 'created',
        occurredAt: '2026-12-30T01:00:01Z',
        actorName: '管理员A',
        tasks: [{ taskId: 't1', taskLabel: '新刊1', boothCode: 'A-01a', eventDay: DAY_1 }],
        taskCount: 1,
      },
      {
        revision: '99',
        command: 'field_booth_purchase',
        kind: 'purchase',
        occurredAt: '2026-12-30T00:59:59Z',
        actorName: '管理员A',
        tasks: [{ taskId: 't0', taskLabel: '现场购入', boothCode: 'B-01', eventDay: DAY_1 }],
        taskCount: 1,
      },
    ];
    const items = groupBatchActivityEntries(entries);
    assert.equal(items.length, 2, '3 consecutive batch demand writes fold into 1 group + 1 standalone purchase entry');
    assert.equal(items[0].kind, 'batch');
    assert.equal(items[0].entries.length, 3);
    assert.equal(items[0].totalTaskCount, 3);
    assert.equal(items[0].tasks.length, 3);
    assert.equal(items[1].kind, 'single');
  });

  test('TaskManagementPage lazily imports Excel IO host and stays under 1,200 lines with 0 KB static Excel engine imports', () => {
    const pageSrc = readFileSync(new URL('../src/components/TaskManagementPage.tsx', import.meta.url), 'utf8');
    const lineCount = pageSrc.replace(/\r?\n$/, '').split(/\r?\n/).length;
    assert.ok(lineCount < 1200, `TaskManagementPage.tsx must stay under 1,200 lines (got ${lineCount})`);
    assert.doesNotMatch(pageSrc, /^import\s+(?!type\b)[\s\S]*?from\s+['"][^'"]*lib\/excel/mu, 'TaskManagementPage must not statically import src/lib/excel');
    assert.doesNotMatch(pageSrc, /^import\s+(?!type\b)[\s\S]*?from\s+['"][^'"]*excel-io/mu, 'TaskManagementPage must not statically import src/components/excel-io');
    assert.match(pageSrc, /lazy\(\(\)\s*=>\s*import\(['"]\.\/excel-io\//u, 'TaskManagementPage must load Excel IO modals via React.lazy');
  });
});

describe('v0.6.0 Bilingual Excel IO — Suite 5: Blind Review Regression Guardrails (P1/P2 Fixes)', () => {
  test('P1-1: filtered export full_sync never deletes out-of-filter tasks; blank template full_sync produces 0 deletes; diagonal day×hall pairs do not cross-multiply', async () => {
    const custATask = makeManagedTask({
      taskId: '30000000-0000-4000-8000-000000000001',
      eventDay: DAY_1,
      hallName: '東4ホール',
      eventBoothId: 'b-d1-e4-a01a',
      boothCode: 'A-01a',
      customerName: '甲客户',
      itemName: '甲的新刊',
    });
    const custBTask = makeManagedTask({
      taskId: '30000000-0000-4000-8000-000000000002',
      eventDay: DAY_1,
      hallName: '東4ホール',
      eventBoothId: 'b-d1-e4-b05',
      boothCode: 'B-05',
      customerName: '乙客户',
      itemName: '乙的新刊',
    });
    const day1WestTask = makeManagedTask({
      taskId: '30000000-0000-4000-8000-000000000003',
      eventDay: DAY_1,
      hallName: '西1ホール',
      eventMapId: 'map-w1-d1',
      eventBoothId: 'b-d1-w1-c10a',
      boothCode: 'C-10a',
      customerName: '甲客户',
      itemName: '西1首日项',
    });
    const day2WestTask = makeManagedTask({
      taskId: '30000000-0000-4000-8000-000000000004',
      eventDay: DAY_2,
      hallName: '西1ホール',
      eventMapId: 'map-w1-d2',
      eventBoothId: 'b-d2-w1-f08a',
      boothCode: 'F-08a',
      customerName: '甲客户',
      itemName: '西1次日项',
    });
    const allExisting = [custATask, custBTask, day1WestTask, day2WestTask];

    // 1. Filtered export (only custATask): full_sync must NOT touch custBTask in the same day/hall!
    const filteredBundle = await buildExcelExportBundle({
      context: multiContext,
      options: {
        mode: 'tasks',
        locale: 'zh-CN',
        isFilteredExport: true,
        splitMatrix: { byDay: 'none', byHall: 'none' },
        columns: normalizeExcelColumnOptions(multiContext),
      },
      tasks: [custATask],
    });
    const filteredParsed = await parseExcelImportFiles([{ name: filteredBundle.fileName, bytes: filteredBundle.bytes }], multiContext);
    const filteredPlan = planExcelImport({
      batch: filteredParsed,
      catalog: sampleCatalog,
      existingTasks: allExisting,
      context: multiContext,
      options: { mode: 'full_sync', ignoreOrderNotes: false },
    });
    assert.equal(filteredPlan.deleteCandidates.length, 0, 'Filtered full_sync must never delete out-of-filter customer B tasks');

    // 2. Blank template in full_sync produces 0 delete candidates
    const blankBundle = await buildExcelExportBundle({
      context: multiContext,
      options: {
        mode: 'template',
        locale: 'zh-CN',
        splitMatrix: { byDay: 'none', byHall: 'none' },
        columns: normalizeExcelColumnOptions(multiContext),
      },
      tasks: [],
    });
    const blankParsed = await parseExcelImportFiles([{ name: blankBundle.fileName, bytes: blankBundle.bytes }], multiContext);
    const blankPlan = planExcelImport({
      batch: blankParsed,
      catalog: sampleCatalog,
      existingTasks: allExisting,
      context: multiContext,
      options: { mode: 'full_sync', ignoreOrderNotes: false },
    });
    assert.equal(blankPlan.deleteCandidates.length, 0, 'Blank template full_sync must produce 0 delete candidates');

    // 3. Diagonal day×hall split: (DAY_1, 東4ホール) + (DAY_2, 西1ホール) must NOT touch (DAY_1, 西1ホール)!
    const diagBundle = await buildExcelExportBundle({
      context: multiContext,
      options: {
        mode: 'tasks',
        locale: 'zh-CN',
        splitMatrix: { byDay: 'file', byHall: 'file' },
        columns: normalizeExcelColumnOptions(multiContext),
      },
      tasks: [custATask, day2WestTask],
    });
    const diagParsed = await parseExcelImportFiles([{ name: diagBundle.fileName, bytes: diagBundle.bytes }], multiContext);
    const diagPlan = planExcelImport({
      batch: diagParsed,
      catalog: sampleCatalog,
      existingTasks: allExisting,
      context: multiContext,
      options: { mode: 'full_sync', ignoreOrderNotes: false },
    });
    const deleteIds = diagPlan.deleteCandidates.map(c => c.existingTask.row.taskId);
    assert.ok(!deleteIds.includes(day1WestTask.row.taskId), 'Diagonal split (D1/E4 + D2/W1) must never delete off-diagonal D1/W1 task');
  });

  test('P1-2, P1-3, P1-4, P2-1, P2-6, P2-7: invalid-row claim, absent-column preservation, customer mismatch, self-closing rows, explicit unmatched hall, and blank-qty booth-only row', async () => {
    const existing = makeManagedTask({
      taskId: '40000000-0000-4000-8000-000000000001',
      eventDay: DAY_1,
      hallName: '東4ホール',
      eventBoothId: 'b-d1-e4-a01a',
      boothCode: 'A-01a',
      customerName: '甲客户',
      itemName: '新刊A',
      quantityRequested: 2,
      referenceUnitPriceMinor: 1200,
      maxUnitPriceMinor: 2000,
      note: '保留原备注',
    });

    // P1-3: Export with includeMaxPrice=false -> re-import must stay unchanged (never clear maxUnitPriceMinor to null)
    const noMaxBundle = await buildExcelExportBundle({
      context: multiContext,
      options: {
        mode: 'tasks',
        locale: 'zh-CN',
        splitMatrix: { byDay: 'none', byHall: 'none' },
        columns: normalizeExcelColumnOptions(multiContext, { includeMaxPrice: false }),
      },
      tasks: [existing],
    });
    const noMaxParsed = await parseExcelImportFiles([{ name: noMaxBundle.fileName, bytes: noMaxBundle.bytes }], multiContext);
    const noMaxPlan = planExcelImport({
      batch: noMaxParsed,
      catalog: sampleCatalog,
      existingTasks: [existing],
      context: multiContext,
      options: { mode: 'incremental', ignoreOrderNotes: false },
    });
    assert.equal(noMaxPlan.summary.unchangedCount, 1, 'Omitting maxPrice column must not produce a clear-to-null update');
    assert.equal(noMaxPlan.summary.updateCount, 0);

    // P1-4: Changing customerName on a row with existing taskId must NOT silently match as unchanged
    const renamedCustomerBundle = await buildExcelExportBundle({
      context: multiContext,
      options: {
        mode: 'tasks',
        locale: 'zh-CN',
        splitMatrix: { byDay: 'none', byHall: 'none' },
        columns: normalizeExcelColumnOptions(multiContext),
      },
      tasks: [{ ...existing, row: { ...existing.row, customerName: '乙客户' } }],
    });
    const renamedParsed = await parseExcelImportFiles([{ name: renamedCustomerBundle.fileName, bytes: renamedCustomerBundle.bytes }], multiContext);
    const renamedPlan = planExcelImport({
      batch: renamedParsed,
      catalog: sampleCatalog,
      existingTasks: [existing],
      context: multiContext,
      options: { mode: 'incremental', ignoreOrderNotes: false },
    });
    assert.equal(renamedPlan.summary.unchangedCount, 0, 'Changed customer must not be ignored as unchanged');
    assert.equal(renamedPlan.summary.newCount, 1);

    // P2-1, P1-2, P2-6, P2-7 via raw worksheet with self-closing <row r="2"/>
    const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="inlineStr"><is><t>举办日</t></is></c>
      <c r="B1" t="inlineStr"><is><t>展厅</t></is></c>
      <c r="C1" t="inlineStr"><is><t>摊位编号</t></is></c>
      <c r="D1" t="inlineStr"><is><t>客户</t></is></c>
      <c r="E1" t="inlineStr"><is><t>摊位商品</t></is></c>
      <c r="F1" t="inlineStr"><is><t>数量</t></is></c>
      <c r="G1" t="inlineStr"><is><t>_sokubuy_task_id</t></is></c>
    </row>
    <row r="2" ht="20" customHeight="1"/>
    <row r="3">
      <c r="A3" t="inlineStr"><is><t>1日目</t></is></c>
      <c r="B3" t="inlineStr"><is><t>東4ホール</t></is></c>
      <c r="C3" t="inlineStr"><is><t>A-01a</t></is></c>
      <c r="D3" t="inlineStr"><is><t>甲客户</t></is></c>
      <c r="E3" t="inlineStr"><is><t>新刊A</t></is></c>
      <c r="F3" t="inlineStr"><is><t>invalid-qty</t></is></c>
      <c r="G3" t="inlineStr"><is><t>${existing.row.taskId}</t></is></c>
    </row>
    <row r="4">
      <c r="A4" t="inlineStr"><is><t>1日目</t></is></c>
      <c r="B4" t="inlineStr"><is><t>拼错展厅名</t></is></c>
      <c r="C4" t="inlineStr"><is><t>A-01a</t></is></c>
      <c r="D4" t="inlineStr"><is><t>甲客户</t></is></c>
      <c r="E4" t="inlineStr"><is><t>错厅商品</t></is></c>
      <c r="F4"><v>1</v></c>
    </row>
    <row r="5">
      <c r="A5" t="inlineStr"><is><t>1日目</t></is></c>
      <c r="B5" t="inlineStr"><is><t>東4ホール</t></is></c>
      <c r="C5" t="inlineStr"><is><t>B-05</t></is></c>
      <c r="D5" t="inlineStr"><is><t>甲客户</t></is></c>
    </row>
  </sheetData>
</worksheet>`;
    const wbXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="任务清单" sheetId="1" r:id="rId1"/></sheets>
</workbook>`;
    const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>`;
    const ctXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
</Types>`;
    const rawXlsx = await createZipArchive([
      { name: '[Content_Types].xml', data: textEncoder.encode(ctXml), compress: true },
      { name: 'xl/workbook.xml', data: textEncoder.encode(wbXml), compress: true },
      { name: 'xl/_rels/workbook.xml.rels', data: textEncoder.encode(relsXml), compress: true },
      { name: 'xl/worksheets/sheet1.xml', data: textEncoder.encode(sheetXml), compress: true },
    ]);

    const parsed = await parseExcelImportFiles([{ name: 'edge.xlsx', bytes: rawXlsx }], multiContext);
    assert.equal(parsed.rows.length, 3);
    assert.equal(parsed.rows[0].rowNumber, 3, 'P2-1: self-closing <row r="2"/> must not shift row 3');

    const edgePlan = planExcelImport({
      batch: parsed,
      catalog: sampleCatalog,
      existingTasks: [existing],
      context: multiContext,
      options: { mode: 'full_sync', ignoreOrderNotes: false },
    });
    assert.equal(edgePlan.items[0].status, 'conflict_invalid_row');
    assert.equal(edgePlan.deleteCandidates.length, 0, 'P1-2: errored row carrying taskId must NOT mark existing task for full_sync deletion');
    assert.equal(edgePlan.items[1].status, 'conflict_unmatched_booth', 'P2-6: explicit wrong hall name must not silently match another hall');
    assert.equal(edgePlan.items[2].status, 'new', 'P2-7: booth-only row with blank qty must default to qty=1 when requireTaskProducts=false');
    assert.equal(edgePlan.items[2].row.quantityRequested, 1);
  });

  test('PR review P2 fixes: preserves orderNote on every new row in same booth/customer and flags divergent customerDemandId priority edits', async () => {
    // 1. Divergent priority within same customerDemandId is flagged at plan time instead of failing SQL at commit
    const sharedDemandId = '50000000-0000-4000-8000-000000000999';
    const siblingA = makeManagedTask({
      taskId: '50000000-0000-4000-8000-000000000001',
      customerDemandId: sharedDemandId,
      eventDay: DAY_1,
      hallName: '東4ホール',
      eventBoothId: 'b-d1-e4-a01a',
      boothCode: 'A-01a',
      customerName: '甲客户',
      itemName: '同组商品A',
      priority: 'normal',
    });
    const siblingB = makeManagedTask({
      taskId: '50000000-0000-4000-8000-000000000002',
      customerDemandId: sharedDemandId,
      eventDay: DAY_1,
      hallName: '東4ホール',
      eventBoothId: 'b-d1-e4-a01a',
      boothCode: 'A-01a',
      customerName: '甲客户',
      itemName: '同组商品B',
      priority: 'normal',
    });

    const partialEditBundle = await buildExcelExportBundle({
      context: multiContext,
      options: {
        mode: 'tasks',
        locale: 'zh-CN',
        splitMatrix: { byDay: 'none', byHall: 'none' },
        columns: normalizeExcelColumnOptions(multiContext),
      },
      tasks: [{ ...siblingA, row: { ...siblingA.row, priority: 'high' } }],
    });
    const partialParsed = await parseExcelImportFiles([{ name: partialEditBundle.fileName, bytes: partialEditBundle.bytes }], multiContext);
    const partialPlan = planExcelImport({
      batch: partialParsed,
      catalog: sampleCatalog,
      existingTasks: [siblingA, siblingB],
      context: multiContext,
      options: { mode: 'incremental', ignoreOrderNotes: false },
    });
    assert.equal(partialPlan.items[0].status, 'conflict_invalid_row');
    assert.match(partialPlan.items[0].reason ?? '', /同一客户需求组.*优先级/u);

    // Updating BOTH siblings to the same priority is accepted cleanly
    const syncedBundle = await buildExcelExportBundle({
      context: multiContext,
      options: {
        mode: 'tasks',
        locale: 'zh-CN',
        splitMatrix: { byDay: 'none', byHall: 'none' },
        columns: normalizeExcelColumnOptions(multiContext),
      },
      tasks: [
        { ...siblingA, row: { ...siblingA.row, priority: 'high' } },
        { ...siblingB, row: { ...siblingB.row, priority: 'high' } },
      ],
    });
    const syncedParsed = await parseExcelImportFiles([{ name: syncedBundle.fileName, bytes: syncedBundle.bytes }], multiContext);
    const syncedPlan = planExcelImport({
      batch: syncedParsed,
      catalog: sampleCatalog,
      existingTasks: [siblingA, siblingB],
      context: multiContext,
      options: { mode: 'incremental', ignoreOrderNotes: false },
    });
    assert.equal(syncedPlan.summary.updateCount, 2);
    assert.equal(syncedPlan.summary.conflictCount, 0);

    // 2. Multiple new rows with same booth, customer, priority, and non-empty orderNote ALL retain their orderNote
    const sandbox = createRehearsalSupabaseClient({ reset: true });
    const scope = { client: sandbox.client, teamId: sandbox.teamId, eventId: sandbox.eventId, userId: sandbox.userId };
    const signal = new AbortController().signal;
    const loaded = await loadManagedTasks(scope, signal);
    const catalog = await loadTaskEntryCatalog(scope, signal, { loadAllDays: true });
    const context: ExcelEventContext = {
      eventId: sandbox.eventId,
      eventName: '演练活动',
      days: sandbox.eventDays,
      halls: catalog.halls.map(h => ({ day: h.day, venueName: h.venueName, hallName: h.name })),
      assignmentEnabled: loaded.snapshot.assignmentEnabled !== false,
      requireTaskProducts: loaded.snapshot.requireTaskProducts !== false,
      priorityMode: loaded.snapshot.priorityMode ?? 'three_tier',
      lockedDays: loaded.snapshot.frozenDays,
      baselineRevision: loaded.snapshot.revision,
    };
    const anchor = loaded.tasks[0].row;
    const row1 = makeManagedTask({
      ...anchor,
      taskId: '',
      customerName: '备注双行客户',
      itemName: '双行商品1',
      quantityRequested: 1,
      referenceUnitPriceMinor: 500,
      priority: 'normal',
      note: '两条都必须保留的备注',
    });
    const row2 = makeManagedTask({
      ...anchor,
      taskId: '',
      customerName: '备注双行客户',
      itemName: '双行商品2',
      quantityRequested: 1,
      referenceUnitPriceMinor: 600,
      priority: 'normal',
      note: '两条都必须保留的备注',
    });
    const noteBundle = await buildExcelExportBundle({
      context,
      options: {
        mode: 'tasks',
        locale: 'zh-CN',
        splitMatrix: { byDay: 'none', byHall: 'none' },
        columns: normalizeExcelColumnOptions(context),
      },
      tasks: [row1, row2],
    });
    const noteParsed = await parseExcelImportFiles([{ name: noteBundle.fileName, bytes: noteBundle.bytes }], context);
    const notePlan = planExcelImport({
      batch: noteParsed,
      catalog,
      existingTasks: loaded.tasks,
      context,
      options: { mode: 'incremental', ignoreOrderNotes: false },
    });
    const res = await executeExcelImportPlan({
      scope,
      plan: notePlan,
      catalog,
      baselineRevision: loaded.snapshot.revision,
      priorityMode: context.priorityMode,
      signal,
    });
    assert.equal(res.addedCount, 2);
    const reloaded = await loadManagedTasks(scope, signal);
    const saved1 = reloaded.tasks.find(t => t.row.customerName === '备注双行客户' && t.row.itemName === '双行商品1');
    const saved2 = reloaded.tasks.find(t => t.row.customerName === '备注双行客户' && t.row.itemName === '双行商品2');
    assert.equal(saved1?.row.note, '两条都必须保留的备注');
    assert.equal(saved2?.row.note, '两条都必须保留的备注');
  });
});

describe('v0.6.0 Bilingual Excel IO — Suite 6: v3 Locked Format, Priority Labels, Custom Filename Order, Customer Audience & Booth Note', () => {
  test('priority labels strictly use 必須/高/中/低/任意 (ja) and 必得/高/中/低/随缘 (zh-CN) while remaining backward-compatible on import', () => {
    assert.deepEqual(EXCEL_PRIORITY_LABELS.ja, {
      must: '必須',
      high: '高',
      normal: '中',
      low: '低',
      casual: '任意',
    });
    assert.deepEqual(EXCEL_PRIORITY_LABELS['zh-CN'], {
      must: '必得',
      high: '高',
      normal: '中',
      low: '低',
      casual: '随缘',
    });
    assert.equal(formatExcelPriority('must', 'ja'), '必須');
    assert.equal(formatExcelPriority('normal', 'ja'), '中');
    assert.equal(formatExcelPriority('casual', 'ja'), '任意');
    assert.equal(formatExcelPriority('must', 'zh-CN'), '必得');
    assert.equal(formatExcelPriority('normal', 'zh-CN'), '中');
    assert.equal(formatExcelPriority('casual', 'zh-CN'), '随缘');

    // Backward-compatible parsing of older labels
    assert.equal(parseExcelPriority('必須'), 'must');
    assert.equal(parseExcelPriority('最優先'), 'must');
    assert.equal(parseExcelPriority('中'), 'normal');
    assert.equal(parseExcelPriority('普通'), 'normal');
    assert.equal(parseExcelPriority('任意'), 'casual');
    assert.equal(parseExcelPriority('おまかせ'), 'casual');
    assert.equal(parseExcelPriority('高优先'), 'high');
    assert.equal(parseExcelPriority('低优先'), 'low');
  });

  test('filename uses sokubuy- prefix with event+YYYYMMDD, teamName, day, locale, hall/kind and supports custom segment ordering', async () => {
    assert.deepEqual(DEFAULT_EXCEL_FILENAME_ORDER, ['eventWithDate', 'teamName', 'day', 'locale', 'hallAndKind']);
    const namedContext: ExcelEventContext = {
      ...multiContext,
      eventName: 'C109',
      teamName: '星屑跑团',
    };
    const defaultPreview = computeSplitMatrixPreview(namedContext, {
      mode: 'template',
      audience: 'admin',
      locale: 'ja',
      splitMatrix: { byDay: 'file', byHall: 'sheet' },
      columns: normalizeExcelColumnOptions(namedContext),
    }, []);
    assert.equal(defaultPreview.isZip, true);
    assert.ok(defaultPreview.archiveFileName.startsWith('sokubuy-'), `Archive filename must start with sokubuy-: ${defaultPreview.archiveFileName}`);
    assert.ok(!defaultPreview.archiveFileName.includes('stallrun'), 'Filename must not use legacy stallrun prefix');
    assert.ok(defaultPreview.archiveFileName.includes('C10920261230'), 'Filename must include eventName + YYYYMMDD');
    assert.ok(defaultPreview.archiveFileName.includes('星屑跑团'), 'Filename must include teamName');
    assert.equal(defaultPreview.files.length, 2);
    assert.match(defaultPreview.files[0].fileName, /^sokubuy-C10920261230-星屑跑团-1日目-日本語-.+\.xlsx$/u);
    assert.match(defaultPreview.files[1].fileName, /^sokubuy-C10920261230-星屑跑团-2日目-日本語-.+\.xlsx$/u);

    // Custom segment ordering
    const customOrder: ExcelFileNameSegmentKey[] = ['locale', 'day', 'hallAndKind', 'teamName', 'eventWithDate'];
    const customPreview = computeSplitMatrixPreview(namedContext, {
      mode: 'template',
      audience: 'customer',
      locale: 'zh-CN',
      splitMatrix: { byDay: 'file', byHall: 'none' },
      columns: normalizeExcelColumnOptions(namedContext, { audience: 'customer' }),
      fileNameOrder: customOrder,
    }, []);
    assert.match(customPreview.files[0].fileName, /^sokubuy-中文-1日目-[^-]+-星屑跑团-C10920261230\.xlsx$/u);

    // Missing teamName must never produce "--"
    const noTeamContext: ExcelEventContext = { ...multiContext, eventName: 'C109', teamName: '' };
    const noTeamPreview = computeSplitMatrixPreview(noTeamContext, {
      mode: 'template',
      locale: 'zh-CN',
      splitMatrix: { byDay: 'none', byHall: 'none' },
      columns: normalizeExcelColumnOptions(noTeamContext),
    }, []);
    assert.ok(!noTeamPreview.archiveFileName.includes('--'), 'Empty teamName must not leave double hyphens');
  });

  test('v3 four visible sheets + _sokubuy_meta: pine banner, green/gray headers, scrollable Row 3 hint, hierarchical Summary SUM/SUMIFS, Existing Catalog lookup formulas, and PC keyboard tips', async () => {
    const richContext: ExcelEventContext = {
      ...multiContext,
      teamName: '星屑跑团',
      existingCustomers: ['甲客户', '乙客户'],
      existingCatalog: [
        {
          day: DAY_1,
          hallName: '東4ホール',
          boothCode: 'A-01a',
          boothName: '星屑社',
          boothInfoUrl: 'https://x.com/hoshikuzu_circle/status/123',
          itemName: '新刊セット',
          referenceUnitPriceMinor: 2000,
        },
        {
          day: DAY_2,
          hallName: '西1ホール',
          boothCode: 'F-08a',
          boothName: '雪音工房',
          boothInfoUrl: null,
          itemName: '冬コミ限定セット',
          referenceUnitPriceMinor: 4000,
        },
      ],
    };

    for (const locale of ['zh-CN', 'ja'] as const) {
      const bundle = await buildExcelExportBundle({
        context: richContext,
        options: {
          mode: 'template',
          audience: 'admin',
          locale,
          splitMatrix: { byDay: 'none', byHall: 'none' },
          columns: normalizeExcelColumnOptions(richContext),
        },
        tasks: [],
      });

      const entries = await readZipArchive(bundle.bytes, { maxEntries: 128, maxEntryBytes: 12 * 1024 * 1024, maxTotalBytes: 32 * 1024 * 1024 });
      const wbXml = textDecoder.decode(entries.get('xl/workbook.xml')!.data);
      const sheet1Xml = textDecoder.decode(entries.get('xl/worksheets/sheet1.xml')!.data);
      const sheet2Xml = textDecoder.decode(entries.get('xl/worksheets/sheet2.xml')!.data);
      const sheet3Xml = textDecoder.decode(entries.get('xl/worksheets/sheet3.xml')!.data);
      const sheet4Xml = textDecoder.decode(entries.get('xl/worksheets/sheet4.xml')!.data);

      // 5 sheets: Data + Summary + Existing Catalog + Option Dictionary/Tips + veryHidden _sokubuy_meta
      assert.equal(bundle.files[0].sheetNames.length, 5);
      assert.match(wbXml, locale === 'zh-CN' ? /name="汇总"/u : /name="集計"/u);
      assert.match(wbXml, locale === 'zh-CN' ? /name="既有摊位与商品表"/u : /name="登録済スペース一覧"/u);
      assert.match(wbXml, locale === 'zh-CN' ? /name="选项字典与输入技巧"/u : /name="選択肢・入力のコツ"/u);
      assert.match(wbXml, /name="_sokubuy_meta"[^>]*state="veryHidden"/u);

      // Defined names for v3 auto-lookup formulas
      assert.match(wbXml, /<definedName name="CatNormBooth">/u);
      assert.match(wbXml, /<definedName name="CatBoothProdKey">/u);
      assert.match(wbXml, /<definedName name="CatCircleCol">/u);
      assert.match(wbXml, /<definedName name="CatUrlCol">/u);
      assert.match(wbXml, /<definedName name="CatPriceCol">/u);
      assert.match(wbXml, /<definedName name="CatProdAnchor">/u);

      // Data sheet: Row 1 pine banner merged, Row 2 frozen header (ySplit=2, topLeftCell=A3), Row 3 scrollable hint, blank rows have INDEX/MATCH formulas
      assert.match(sheet1Xml, /<pane\b[^>]*ySplit="2"[^>]*topLeftCell="A3"[^>]*state="frozen"/u);
      assert.match(sheet1Xml, /INDEX\(CatCircleCol,MATCH\(/u, 'Blank template rows must wire v3 circle auto-lookup formula');
      assert.match(sheet1Xml, /OFFSET\(CatProdAnchor,MATCH\(/u, 'Blank template must include booth-dependent existing product dropdown');

      // Summary sheet: hierarchical Day (Level 1 with ISO date) -> Hall (Level 2) + SUM/SUMIFS + Global Note box
      assert.match(sheet2Xml, /1日目 \(2026-12-30\)/u);
      assert.match(sheet2Xml, /東4ホール/u);
      assert.match(sheet2Xml, /SUM\(/u);
      assert.match(sheet2Xml, /SUMIFS\(/u);
      assert.match(sheet2Xml, locale === 'zh-CN' ? /全局备注/u : /全体メモ/u);

      // Existing catalog sheet: has public circle & item, zero private customer names
      assert.match(sheet3Xml, /星屑社/u);
      assert.match(sheet3Xml, /新刊セット/u);
      assert.doesNotMatch(sheet3Xml, /甲客户|乙客户/u, 'Existing catalog sheet must never expose customer names');

      // Dictionary + PC keyboard tips sheet: Alt + Enter, Ctrl + D, Ctrl + Shift + V, Alt + ↓, Ctrl + Z + wide column
      assert.match(sheet4Xml, /Alt \+ Enter/u);
      assert.match(sheet4Xml, /Ctrl \+ D/u);
      assert.match(sheet4Xml, /Ctrl \+ Shift \+ V/u);
      assert.match(sheet4Xml, /Ctrl \+ Z/u);
      assert.match(sheet4Xml, locale === 'zh-CN' ? /必得/u : /必須/u);
      assert.match(sheet4Xml, locale === 'zh-CN' ? /随缘/u : /任意/u);

      // Round-trip parse of blank template skips Row 3 hint row cleanly -> 0 rows
      const parsed = await parseExcelImportFiles([{ name: bundle.fileName, bytes: bundle.bytes }], richContext);
      assert.equal(parsed.rows.length, 0, 'Blank template with Row 3 hints and lookup formulas must parse to 0 task rows');
    }
  });

  test('customer audience omits customerName & boothNote, enforces priorityTierOverride, and admin import supports fallbackCustomerName + boothNote round-trip', async () => {
    const threeTierContext: ExcelEventContext = { ...multiContext, priorityMode: 'three_tier' };
    // Trying to request five_tier on a three_tier event clamps to three_tier
    const clampedCols = normalizeExcelColumnOptions(threeTierContext, { priorityTierOverride: 'five_tier' });
    assert.equal(clampedCols.priorityTierOverride, 'three_tier');

    // Customer workbook omits customerName and boothNote
    const custTask = makeManagedTask({
      taskId: '70000000-0000-4000-8000-000000000001',
      eventDay: DAY_1,
      hallName: '東4ホール',
      eventBoothId: 'b-d1-e4-a01a',
      boothCode: 'A-01a',
      customerName: '指定客户A',
      itemName: '客户版测试商品',
      quantityRequested: 2,
      referenceUnitPriceMinor: 1200,
      priority: 'high',
      note: '客户注文备注',
      boothTaskNote: { text: '内部秘密摊位备注', images: [], version: '1' },
    });
    const custBundle = await buildExcelExportBundle({
      context: multiContext,
      options: {
        mode: 'tasks',
        audience: 'customer',
        locale: 'zh-CN',
        splitMatrix: { byDay: 'none', byHall: 'none' },
        columns: normalizeExcelColumnOptions(multiContext, { audience: 'customer', priorityTierOverride: 'three_tier' }),
      },
      tasks: [custTask],
    });
    const custEntries = await readZipArchive(custBundle.bytes, { maxEntries: 128, maxEntryBytes: 12 * 1024 * 1024, maxTotalBytes: 32 * 1024 * 1024 });
    const custSheet1 = textDecoder.decode(custEntries.get('xl/worksheets/sheet1.xml')!.data);
    assert.doesNotMatch(custSheet1, /内部秘密摊位备注/u, 'Customer workbook must never export internal boothNote');
    assert.doesNotMatch(custSheet1, /指定客户A/u, 'Customer workbook must omit customerName column');

    const custParsed = await parseExcelImportFiles([{ name: custBundle.fileName, bytes: custBundle.bytes }], multiContext);
    assert.equal(custParsed.rows.length, 1);
    assert.equal(custParsed.rows[0].customerName, '');

    // Without fallbackCustomerName -> flagged invalid
    const planMissingCust = planExcelImport({
      batch: custParsed,
      catalog: sampleCatalog,
      existingTasks: [],
      context: multiContext,
      options: { mode: 'incremental', ignoreOrderNotes: false },
    });
    assert.equal(planMissingCust.summary.invalidRowCount, 1);

    // With fallbackCustomerName -> clean new task!
    const planWithFallback = planExcelImport({
      batch: custParsed,
      catalog: sampleCatalog,
      existingTasks: [],
      context: multiContext,
      options: { mode: 'incremental', ignoreOrderNotes: false, fallbackCustomerName: '客户归属补填' },
    });
    assert.equal(planWithFallback.summary.newCount, 1);
    assert.equal(planWithFallback.items[0].row.customerName, '客户归属补填');

    // Admin workbook preserves boothNote round-trip and diffs changes cleanly
    const adminBundle = await buildExcelExportBundle({
      context: multiContext,
      options: {
        mode: 'tasks',
        audience: 'admin',
        locale: 'zh-CN',
        splitMatrix: { byDay: 'none', byHall: 'none' },
        columns: normalizeExcelColumnOptions(multiContext, { audience: 'admin', includeBoothNote: true }),
      },
      tasks: [custTask],
    });
    const adminParsed = await parseExcelImportFiles([{ name: adminBundle.fileName, bytes: adminBundle.bytes }], multiContext);
    assert.equal(adminParsed.rows.length, 1);
    assert.equal(adminParsed.rows[0].boothNote, '内部秘密摊位备注');

    const modifiedBatch = {
      ...adminParsed,
      rows: adminParsed.rows.map(r => ({ ...r, boothNote: '更新后的内部摊位备注' })),
    };
    const boothNoteDiffPlan = planExcelImport({
      batch: modifiedBatch,
      catalog: sampleCatalog,
      existingTasks: [custTask],
      context: multiContext,
      options: { mode: 'incremental', ignoreOrderNotes: false },
    });
    assert.equal(boothNoteDiffPlan.summary.updateCount, 1);
    assert.ok(boothNoteDiffPlan.items[0].diffs.some(d => d.field === 'boothNote'));
  });

  test('v3 blind-review P0/P1/P2 guardrails: empty INDEX no-0 coercion, multi-day booth key isolation, definedName DV, 1-day omitted Summary SUM, blank qty=1, customer privacy, Row 3 overwrite, and system-name collision', async () => {
    // P0-1 & P0-2: Same booth code on Day 1 vs Day 2 + null URL/price in catalog
    const collisionContext: ExcelEventContext = {
      ...multiContext,
      existingCustomers: ['甲客户'],
      existingCatalog: [
        {
          day: DAY_1,
          hallName: '東4ホール',
          boothCode: 'A-01a',
          boothName: '第一天社团',
          boothInfoUrl: null,
          itemName: '新刊',
          referenceUnitPriceMinor: null, // 待补价!
        },
        {
          day: DAY_2,
          hallName: '東4ホール',
          boothCode: 'A-01a',
          boothName: '第二天社团',
          boothInfoUrl: 'https://x.com/day2_circle',
          itemName: '新刊',
          referenceUnitPriceMinor: 0, // 無料配布 ¥0!
        },
      ],
    };
    const tplBundle = await buildExcelExportBundle({
      context: collisionContext,
      options: {
        mode: 'template',
        audience: 'admin',
        locale: 'zh-CN',
        splitMatrix: { byDay: 'none', byHall: 'none' },
        columns: normalizeExcelColumnOptions(collisionContext),
      },
      tasks: [],
    });
    const tplEntries = await readZipArchive(tplBundle.bytes, { maxEntries: 128, maxEntryBytes: 12 * 1024 * 1024, maxTotalBytes: 32 * 1024 * 1024 });
    const wbXml = textDecoder.decode(tplEntries.get('xl/workbook.xml')!.data);
    const s1Xml = textDecoder.decode(tplEntries.get('xl/worksheets/sheet1.xml')!.data);
    const s3Xml = textDecoder.decode(tplEntries.get('xl/worksheets/sheet3.xml')!.data);

    // P0-1: String INDEX formulas append &"" (escaped as &amp;&quot;&quot;) so blank cells never become 0; null price in Sheet 3 is empty string inlineStr (NOT empty cell)
    assert.match(s1Xml, /INDEX\(CatCircleCol,MATCH\([^)]+\)\)&amp;&quot;&quot;/u);
    assert.match(s1Xml, /INDEX\(CatUrlCol,MATCH\([^)]+\)\)&amp;&quot;&quot;/u);
    assert.match(s3Xml, /<c r="G4" s="7" t="inlineStr"><is><t xml:space="preserve"><\/t><\/is><\/c>/u, 'Null price in catalog sheet must emit empty string cell so INDEX evaluates to "" instead of 0');
    assert.match(s3Xml, /<c r="G5" s="7" t="n"><v>0<\/v><\/c>/u, 'Free ¥0 price in catalog sheet stays numeric 0');

    // P0-2: CatNormBooth keys include day|hall|normBooth separating Day 1 vs Day 2 A-01a
    assert.match(s3Xml, /1日目\|東4ホール\|A01A/u);
    assert.match(s3Xml, /2日目\|東4ホール\|A01A/u);

    // P1-1: Data validations use workbook-level definedNames (=DictDays / =DictHalls / =DictPriorities / =DictCustomers), NEVER raw cross-sheet 'sheet'!$A$3 strings
    assert.match(wbXml, /<definedName name="DictDays">/u);
    assert.match(wbXml, /<definedName name="DictHalls">/u);
    assert.match(wbXml, /<definedName name="DictPriorities">/u);
    assert.match(wbXml, /<definedName name="DictCustomers">/u);
    assert.match(s1Xml, /<formula1>=DictDays<\/formula1>/u);
    assert.match(s1Xml, /<formula1>=DictHalls<\/formula1>/u);
    assert.doesNotMatch(s1Xml, /<formula1>'选项字典与输入技巧'!/u);

    // P1-2: 1-day, 1-hall event with BOTH Day and Hall omitted still emits real SUM formulas (never literal 0) and &"" in COUNTIFS
    const oneDayOneHall: ExcelEventContext = {
      eventId: 'evt-single',
      eventName: '单日单厅展',
      days: [DAY_1],
      halls: [{ day: DAY_1, venueName: '会场', hallName: '東1' }],
      assignmentEnabled: true,
      requireTaskProducts: true,
      priorityMode: 'three_tier',
    };
    const singleOmitBundle = await buildExcelExportBundle({
      context: oneDayOneHall,
      options: {
        mode: 'tasks',
        locale: 'zh-CN',
        splitMatrix: { byDay: 'none', byHall: 'none' },
        columns: normalizeExcelColumnOptions(oneDayOneHall, { includeDay: false, includeHall: false }),
      },
      tasks: [makeManagedTask({ eventDay: DAY_1, hallName: '東1', boothCode: 'A-01a', referenceUnitPriceMinor: 1000, quantityRequested: 2 })],
    });
    const singleEntries = await readZipArchive(singleOmitBundle.bytes, { maxEntries: 128, maxEntryBytes: 12 * 1024 * 1024, maxTotalBytes: 32 * 1024 * 1024 });
    const singleS1 = textDecoder.decode(singleEntries.get('xl/worksheets/sheet1.xml')!.data);
    const singleSummary = textDecoder.decode(singleEntries.get('xl/worksheets/sheet2.xml')!.data);
    assert.match(singleS1, /COUNTIFS\([^)]*&amp;&quot;&quot;\)=1/u);
    assert.doesNotMatch(singleSummary, /<f>0<\/f>/u, 'Single-day/single-hall omitted columns must still produce real SUM formulas in Summary');

    // P1-3: Normal product row with blank quantity defaults cleanly to 1
    const blankQtyPlan = planExcelImport({
      batch: {
        workbooks: [],
        globalNotes: [],
        metaMismatches: [],
        warnings: [],
        rows: [{
          rowKey: 'blank-qty-row',
          sourceFile: 'test.xlsx',
          sheetName: 'Sheet1',
          rowNumber: 4,
          taskId: null,
          dayNumber: 1,
          rawDay: '1日目',
          eventDay: DAY_1,
          hallName: '東4ホール',
          boothCode: 'A-01a',
          boothName: '星屑社',
          boothInfoUrl: null,
          customerName: '甲客户',
          itemName: '新刊A',
          quantityRequested: null,
          rawQuantity: '',
          referenceUnitPriceMinor: 1000,
          rawReferencePrice: '1000',
          maxUnitPriceMinor: null,
          rawMaxPrice: '',
          priority: 'normal',
          rawPriority: '中',
          orderNote: null,
          boothNote: null,
          presentColumns: ['customerName', 'day', 'hall', 'boothCode', 'itemName', 'quantity', 'referencePrice'],
        }],
      },
      catalog: sampleCatalog,
      existingTasks: [],
      context: { ...multiContext, requireTaskProducts: true },
      options: { mode: 'incremental', ignoreOrderNotes: false },
    });
    assert.equal(blankQtyPlan.summary.newCount, 1);
    assert.equal(blankQtyPlan.items[0].row.quantityRequested, 1);

    // P1-4: Customer workbook never writes plaintext customerName into _sokubuy_meta
    const custLeakBundle = await buildExcelExportBundle({
      context: multiContext,
      options: {
        mode: 'tasks',
        audience: 'customer',
        locale: 'zh-CN',
        splitMatrix: { byDay: 'none', byHall: 'none' },
        columns: normalizeExcelColumnOptions(multiContext, { audience: 'customer' }),
      },
      tasks: [makeManagedTask({ customerName: '绝密客户真名' })],
    });
    const custLeakEntries = await readZipArchive(custLeakBundle.bytes, { maxEntries: 128, maxEntryBytes: 12 * 1024 * 1024, maxTotalBytes: 32 * 1024 * 1024 });
    const metaXml = textDecoder.decode(custLeakEntries.get('xl/worksheets/sheet5.xml')!.data);
    assert.doesNotMatch(metaXml, /绝密客户真名/u, 'Customer workbook _sokubuy_meta must never leak plaintext customerName');

    // P2-2: A hall literally named "汇总" must NOT hijack the Summary sheet
    const reservedHallCtx: ExcelEventContext = {
      ...multiContext,
      halls: [
        { day: DAY_1, venueName: 'V', hallName: '汇总' },
        { day: DAY_1, venueName: 'V', hallName: '西1ホール' },
      ],
    };
    const reservedHallBundle = await buildExcelExportBundle({
      context: reservedHallCtx,
      options: {
        mode: 'tasks',
        locale: 'zh-CN',
        splitMatrix: { byDay: 'none', byHall: 'sheet' },
        columns: normalizeExcelColumnOptions(reservedHallCtx),
      },
      tasks: [makeManagedTask({ hallName: '汇总', boothCode: 'A-01a', itemName: '同名展厅商品' })],
    });
    const reservedParsed = await parseExcelImportFiles([{ name: reservedHallBundle.fileName, bytes: reservedHallBundle.bytes }], reservedHallCtx);
    assert.equal(reservedParsed.rows.length, 1, 'Hall named 汇总 must be disambiguated so its data sheet is never skipped on import');
    assert.equal(reservedParsed.rows[0].itemName, '同名展厅商品');

    // UI contract: FileNameOrderBuilder defaults collapsed and ExcelIoModals defaults exportLocale from useLocale()
    const exportDialogSource = readFileSync(new URL('../src/components/excel-io/ExcelExportDialog.tsx', import.meta.url), 'utf8');
    const modalsSource = readFileSync(new URL('../src/components/excel-io/ExcelIoModals.tsx', import.meta.url), 'utf8');
    assert.match(exportDialogSource, /const \[expanded, setExpanded\] = useState\(false\);/u, 'FileNameOrderBuilder must default to collapsed');
    assert.match(modalsSource, /import \{ useLocale \} from '\.\.\/\.\.\/i18n\/index\.ts';/u, 'ExcelIoModals must derive default export locale from active UI locale');
    assert.match(modalsSource, /useState<ExcelLocale>\(\(\) => \(uiLocale === 'ja' \? 'ja' : 'zh-CN'\)\)/u);
  });
});
