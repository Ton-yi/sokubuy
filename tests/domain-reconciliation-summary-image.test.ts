import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SUMMARY_ACCENTS,
  SUMMARY_BADGES,
  SUMMARY_BRAND,
  SUMMARY_IMAGE_COMPACT_ABOVE_H,
  SUMMARY_IMAGE_MAX_CANVAS_AREA,
  SUMMARY_IMAGE_MAX_PAGE_H,
  SUMMARY_PAPER,
  SUMMARY_TONES,
  SummaryImageError,
  boothLinkHint,
  buildSummaryImageFilename,
  canShareSummaryImageFiles,
  computeSummaryStats,
  deriveSummaryRowBadges,
  diffSubLabel,
  formatSummaryFileSize,
  formatSummaryTimestamp,
  formatSummaryYen,
  groupSummaryBooths,
  isSummaryDiffRow,
  measureSummaryImageLayout,
  nextLowerSummaryImageDpr,
  pickSummaryImageDpr,
  planSummaryImage,
  renderReconciliationSummaryImages,
  resolveSummaryTheme,
  shareSummaryImageFiles,
  summaryAccent,
  summaryCanvasSize,
  summaryInputSignature,
  summaryRowFromFieldComparison,
  summaryRowsFromLedgerLines,
  summaryScopeChipsText,
  traceRoundRect,
  truncateText,
  wrapCanvasText,
  type SummaryCanvasLike,
  type SummaryDrawOp,
  type SummaryImageInput,
  type SummaryImageRow,
  type SummaryMeasure,
} from '../src/lib/reconciliation-summary-image.ts';
import type { ReconciliationLine } from '../src/lib/field-reconciliation.ts';

// Deterministic measurer: CJK/full-width = 1em, Latin = 0.55em.
const measure: SummaryMeasure = (value, font) => {
  const size = Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 12);
  let width = 0;
  for (const ch of value) width += ch.codePointAt(0)! > 0x2e80 ? size : size * 0.55;
  return width;
};
const plain = (size: number) => (value: string) => measure(value, `500 ${size}px x`);

const NOW = Date.UTC(2026, 10, 27, 5, 8); // 2026-11-27 14:08 JST

function row(overrides: Partial<SummaryImageRow> = {}): SummaryImageRow {
  return {
    key: 'r1', hallName: '东1', boothCode: 'A-01', boothName: '月见堂', itemName: '新刊 合集', plannedQty: 3, plannedUnitMinor: 1000,
    actualQty: 3, actualUnitMinor: 1000, actualMinor: 3000, result: 'purchased', ...overrides,
  };
}

function input(rows: SummaryImageRow[], extra: Partial<SummaryImageInput> = {}): SummaryImageInput {
  return { eventName: '秋季即卖会', dayLabel: '第 1 日', teamName: '星屑队', theme: 'pine', rows, generatedAt: NOW, fileKey: 'evt-123', ...extra };
}

function manyBooths(boothCount: number, itemsPerBooth: number): SummaryImageRow[] {
  const rows: SummaryImageRow[] = [];
  for (let b = 0; b < boothCount; b++) {
    for (let i = 0; i < itemsPerBooth; i++) {
      rows.push(row({ key: `b${b}-i${i}`, boothCode: `B-${b}`, boothName: `社团${b}`, itemName: `商品名称很长很长很长很长很长很长很长很长很长很长很长很长很长很长 ${b}-${i}`,
        actualQty: i % 2 ? 1 : 3, actualMinor: i % 2 ? 1000 : 3000 }));
    }
  }
  return rows;
}

function allText(ops: readonly SummaryDrawOp[]) {
  return ops.flatMap(op => op.op === 'text' ? [op.text] : []);
}

test('palette: themes map to sRGB hex, unknown themes fall back to pine, no CSS colour functions', () => {
  assert.equal(SUMMARY_PAPER, '#FBF8F2');
  assert.deepEqual(Object.keys(SUMMARY_ACCENTS), ['pine', 'sky', 'terracotta', 'indigo']);
  assert.equal(summaryAccent('sky').accent, '#3758B5');
  assert.equal(summaryAccent('terracotta').soft, '#F3E7D9');
  assert.equal(resolveSummaryTheme('indigo'), 'indigo');
  assert.equal(resolveSummaryTheme('toString'), 'pine');
  assert.equal(resolveSummaryTheme(undefined), 'pine');
  const hex = /^#[0-9A-F]{6}$/i;
  for (const accent of Object.values(SUMMARY_ACCENTS)) for (const color of Object.values(accent)) assert.match(color, hex);
  for (const tone of Object.values(SUMMARY_TONES)) { assert.match(tone.bg, hex); assert.match(tone.fg, hex); }
});

test('every colour drawn into the canvas is a plain hex and the brand uses the formal name', () => {
  for (const theme of ['pine', 'sky', 'terracotta', 'indigo'] as const) {
    const { pages } = measureSummaryImageLayout(input([row(), row({ key: 'e', kind: 'expense', itemName: '摊位费', actualMinor: 500, plannedQty: null })], { theme }), measure);
    for (const op of pages[0].ops) {
      const colors = op.op === 'rect' ? [op.fill, op.stroke] : op.op === 'line' ? [op.color] : [op.color];
      for (const color of colors) if (color) assert.match(color, /^#[0-9A-F]{6}$/i);
      if (op.op === 'text') assert.ok(!/oklch|var\(|color-mix/i.test(op.font));
    }
    assert.ok(allText(pages[0].ops).includes(SUMMARY_BRAND));
  }
  assert.equal(SUMMARY_BRAND, '即売会オーダーメイド · ソクバイ');
});

test('wrapCanvasText wraps CJK per character, keeps Latin words and ends with an ellipsis at the line cap', () => {
  const m = plain(10);
  const cjk = wrapCanvasText('一二三四五六七八九十甲乙丙丁戊己庚辛壬癸子丑', 100, m, 2);
  assert.equal(cjk.length, 2);
  assert.equal(cjk[0], '一二三四五六七八九十');
  assert.ok(cjk[1].endsWith('…'));
  assert.ok(m(cjk[1]) <= 100);

  const latin = wrapCanvasText('Hello wonderful world', 70, m, 3);
  assert.deepEqual(latin, ['Hello', 'wonderful', 'world']);

  const long = wrapCanvasText('Supercalifragilisticexpialidocious', 60, m, 5);
  assert.ok(long.length > 1);
  assert.ok(long.every(l => m(l) <= 60));
  assert.equal(long.join(''), 'Supercalifragilisticexpialidocious');

  const kinsoku = wrapCanvasText('一二三四五六七八九、十', 90, m, 2);
  assert.equal(kinsoku[0], '一二三四五六七八九、');
  assert.deepEqual(wrapCanvasText('short', 200, m, 2), ['short']);
  assert.deepEqual(wrapCanvasText('', 200, m, 2), ['']);
  assert.equal(wrapCanvasText('一二三四五六七八九十', 50, m, 1)[0].endsWith('…'), true);
});

test('truncateText keeps text that fits and ellipsizes the rest', () => {
  const m = plain(10);
  assert.equal(truncateText('abc', 100, m), 'abc');
  const cut = truncateText('一二三四五六七八九十', 55, m);
  assert.ok(cut.endsWith('…'));
  assert.ok(m(cut) <= 55);
  assert.equal(truncateText('  spaced   out ', 200, m), 'spaced out');
});

test('money, timestamp, file size and filename formatting', () => {
  assert.equal(formatSummaryYen(1234567), '¥1,234,567');
  assert.equal(formatSummaryYen(0), '¥0');
  assert.equal(formatSummaryYen(-1500), '-¥1,500');
  assert.equal(formatSummaryYen(null), '—');
  assert.equal(formatSummaryTimestamp(NOW), '2026-11-27 14:08 JST');
  assert.equal(formatSummaryFileSize(0), '0 KB');
  assert.equal(formatSummaryFileSize(2048), '2 KB');
  assert.equal(formatSummaryFileSize(3.5 * 1024 * 1024), '3.5 MB');
  assert.equal(buildSummaryImageFilename({ fileKey: 'Evt_123-ABC', generatedAt: NOW }), 'stallrun-reconciliation-evt-123-abc-20261127.png');
  assert.equal(buildSummaryImageFilename({ eventName: '秋季即卖会', generatedAt: NOW }), 'stallrun-reconciliation-event-20261127.png');
  assert.equal(buildSummaryImageFilename({ fileKey: 'e', generatedAt: NOW, pageIndex: 1, pageCount: 3 }), 'stallrun-reconciliation-e-20261127-2of3.png');
  // 23:30 UTC is already the next day in JST
  assert.match(buildSummaryImageFilename({ fileKey: 'e', generatedAt: Date.UTC(2026, 0, 1, 23, 30) }), /-20260102\.png$/);
  assert.equal(summaryScopeChipsText([{ key: 'a', label: '展厅 东1' }, { key: 'b', label: '仅有差异', tone: 'warn' }]), '展厅 东1 / 仅有差异');
  assert.equal(boothLinkHint('https://www.example.com/shop'), 'example.com');
  assert.equal(boothLinkHint('https://twitter.com/moon_circle/status/1'), 'x.com/@moon_circle');
  assert.equal(boothLinkHint('https://x.com/i/status/1'), 'x.com');
  assert.equal(boothLinkHint('not a url'), null);
  assert.equal(boothLinkHint(null), null);
});

test('badge derivation and diff stats', () => {
  const kinds = (r: Partial<SummaryImageRow>) => deriveSummaryRowBadges(row(r));
  assert.deepEqual(kinds({}), ['full']);
  assert.deepEqual(kinds({ actualQty: 2, actualMinor: 2000 }), ['short']);
  assert.deepEqual(kinds({ actualQty: 5, actualMinor: 5000 }), ['over']);
  assert.deepEqual(kinds({ result: 'partial' }), ['short']);
  assert.deepEqual(kinds({ result: 'unavailable', actualQty: 0, actualMinor: 0 }), ['unavailable']);
  assert.deepEqual(kinds({ result: 'cancelled' }), ['cancelled']);
  assert.deepEqual(kinds({ actualUnitMinor: 1200, actualMinor: 3600 }), ['full', 'price']);
  assert.deepEqual(kinds({ corrected: true }), ['full', 'correction']);
  assert.deepEqual(kinds({ result: null, actualQty: null, actualMinor: null }), ['pending']);
  assert.deepEqual(kinds({ kind: 'expense' }), ['expense']);
  assert.equal(SUMMARY_BADGES.full.label, '买全');
  assert.equal(isSummaryDiffRow(row()), false);
  assert.equal(isSummaryDiffRow(row({ actualQty: 1 })), true);

  const rows = [row(), row({ key: 'b', actualQty: 1, actualMinor: 1000 }), row({ key: 'c', boothCode: 'A-02', result: null, actualQty: null, actualMinor: null }),
    row({ key: 'd', kind: 'expense', itemName: '摊位费', actualMinor: 500, plannedQty: null, plannedUnitMinor: null }),
    row({ key: 'e', actualUnitMinor: null, actualMinor: null })];
  const stats = computeSummaryStats(rows);
  assert.equal(stats.boothCount, 2);
  assert.equal(stats.itemCount, 4);
  assert.equal(stats.plannedQty, 12);
  assert.equal(stats.actualQty, 7);
  assert.equal(stats.productMinor, 4000);
  assert.equal(stats.expenseMinor, 500);
  assert.equal(stats.totalMinor, 4500);
  assert.equal(stats.hasExpense, true);
  assert.equal(stats.unknownAmountCount, 1);
  assert.equal(stats.diffCount, 1);
});

test('converters: ledger lines (desktop) and field comparison rows (mobile)', () => {
  const base = {
    requestId: 'req-1', taskId: 'task-1', boothId: 'b1', boothCode: 'A-01', boothName: '月见堂', boothInfoUrl: 'https://x.com/moon', eventDay: '2026-11-27',
    dayNumber: 1, venueName: 'Big Site', hallName: '东1', itemName: '新刊', unitLabel: '册', quantityRequested: 3, referencePriceMinor: 1000,
    plannedMinor: '3000', correctionMinor: '-1000', actualMinor: '2000', quantity: 2, unitPriceMinor: 1000, resultStatus: 'partial', note: null,
    customerName: '小明', customerRef: null, customerSource: null, purchaseId: 'p1', buyerId: 'u1', buyerName: 'A', boughtAt: null, recorderId: 'u2', recorderName: 'B',
    reconciledAt: null, reviewRevision: null, proposal: null,
  } as unknown as ReconciliationLine;
  const [item, expense, unpriced] = summaryRowsFromLedgerLines([
    base,
    { ...base, taskId: null, requestId: 'req-2', boothExpenseId: 'exp-1', itemName: '摊位费', actualMinor: '500' } as ReconciliationLine,
    { ...base, requestId: 'req-3', taskId: 'task-3', boothCode: '', actualMinor: '9007199254740993', proposal: {} as ReconciliationLine['proposal'], resultStatus: null, quantity: null, purchaseId: null } as ReconciliationLine,
  ]);
  assert.equal(item.key, 'task-1');
  assert.equal(item.actualMinor, 2000);
  assert.equal(item.plannedUnitMinor, 1000);
  assert.deepEqual(deriveSummaryRowBadges(item), ['short']);
  assert.equal(expense.kind, 'expense');
  assert.equal(expense.key, 'req-2');
  assert.equal(expense.actualMinor, 500);
  assert.equal(unpriced.boothCode, '未定位摊位');
  assert.equal(unpriced.actualMinor, null);
  assert.equal(unpriced.corrected, true);

  const field = summaryRowFromFieldComparison({ taskId: 't9', boothCode: 'C-3', hallName: '西2', itemName: '色纸', quantityRequested: 2, referenceUnitPriceMinor: 800,
    purchase: { quantity: 2, unitPriceMinor: 900, amountMinor: 1800, resultStatus: 'purchased' } });
  assert.equal(field.actualMinor, 1800);
  assert.deepEqual(deriveSummaryRowBadges(field), ['full', 'price']);
  const pending = summaryRowFromFieldComparison({ taskId: 't10', boothCode: 'C-3', hallName: '西2', itemName: '色纸', quantityRequested: 2, referenceUnitPriceMinor: null });
  assert.deepEqual(deriveSummaryRowBadges(pending), ['pending']);
  const receipt = summaryRowFromFieldComparison({ taskId: 't11', boothCode: 'C-3', hallName: null, itemName: '色纸', quantityRequested: 2, referenceUnitPriceMinor: 800,
    purchase: { quantity: 2, unitPriceMinor: null, amountMinor: 1600, resultStatus: 'purchased' }, receiptProduct: { referenceUnitPriceMinor: 700, actualUnitPriceMinor: 800 } });
  assert.equal(receipt.plannedUnitMinor, 700);
  assert.equal(receipt.actualUnitMinor, 800);
});

test('layout: header, scope chips, KPI cards, booth card and footer are laid out inside the paper', () => {
  const rows = [row(), row({ key: 'r2', itemName: 'A very long English product title that has to wrap onto a second line nicely', actualQty: 1, actualMinor: 1000, customerName: '小明', boothInfoUrl: 'https://x.com/moon' }),
    row({ key: 'x', kind: 'expense', itemName: '摊位费', actualMinor: 500, plannedQty: null, plannedUnitMinor: null, actualQty: null, actualUnitMinor: null, result: null })];
  const chips = [{ key: 'h', label: '展厅 东1', tone: 'accent' as const }, { key: 'd', label: '仅有差异', tone: 'warn' as const }];
  const { pages, stats } = measureSummaryImageLayout(input(rows, { scopeChips: chips }), measure);
  assert.equal(pages.length, 1);
  const page = pages[0];
  const text = allText(page.ops);
  for (const expected of ['秋季即卖会', '第 1 日', '星屑队', '2026-11-27 14:08 JST', '展厅 东1', '仅有差异', '摊位数', '商品小计', '摊位费', '差异项', '实付合计 JPY',
    '¥4,000', '¥4,500', '东1 · A-01', '月见堂', '↗ x.com/@moon', '摊位小计', '客户 小明', '少货', '买全']) {
    assert.ok(text.includes(expected), `missing ${expected}`);
  }
  assert.ok(text.some(t => t.startsWith('ソクバイ · 现场帐 · 星屑队')));
  assert.equal(stats.totalMinor, 4500);
  assert.equal(page.width, 750);
  for (const op of page.ops) {
    if (op.op === 'rect') { assert.ok(op.x >= 0 && op.x + op.w <= 750.001); assert.ok(op.y + op.h <= page.height + 0.001); }
    if (op.op === 'text') { assert.ok(op.y <= page.height); assert.ok(op.x >= 0 && op.x <= 750); }
  }
  // 2-line wrapped Latin title: both halves are drawn
  assert.ok(text.some(t => t.startsWith('A very long English')));
  assert.ok(page.height > 700 && page.height < SUMMARY_IMAGE_COMPACT_ABOVE_H);
  // without an expense there are only 3 KPI columns on the first row and no 摊位费 card
  const noExpense = allText(measureSummaryImageLayout(input([row()]), measure).pages[0].ops);
  assert.ok(!noExpense.includes('摊位费'));
  // chips beyond three lines collapse to …+N
  const manyChips = Array.from({ length: 40 }, (_, i) => ({ key: `c${i}`, label: `筛选条件编号 ${i}` }));
  const collapsed = allText(measureSummaryImageLayout(input([row()], { scopeChips: manyChips }), measure).pages[0].ops);
  assert.ok(collapsed.some(t => /^…\+\d+$/.test(t)));
  // a booth with only a long name is truncated, never wider than the card
  const longName = allText(measureSummaryImageLayout(input([row({ boothName: '社团名称'.repeat(40) })]), measure).pages[0].ops);
  assert.ok(longName.some(t => t.startsWith('社团名称') && t.endsWith('…')));
});

test('layout is deterministic and groupSummaryBooths preserves first-seen order', () => {
  const rows = [row({ key: '1', boothCode: 'B-2' }), row({ key: '2', boothCode: 'A-1' }), row({ key: '3', boothCode: 'B-2', boothName: null })];
  const booths = groupSummaryBooths(rows);
  assert.deepEqual(booths.map(b => b.boothCode), ['B-2', 'A-1']);
  assert.equal(booths[0].items.length, 2);
  assert.equal(booths[0].subtotalMinor, 6000);
  const a = JSON.stringify(measureSummaryImageLayout(input(rows), measure));
  const b = JSON.stringify(measureSummaryImageLayout(input(rows), measure));
  assert.equal(a, b);
  assert.equal(summaryInputSignature(input(rows, { generatedAt: 1 })), summaryInputSignature(input(rows, { generatedAt: 2 })));
  assert.notEqual(summaryInputSignature(input(rows)), summaryInputSignature(input(rows.slice(1))));
});

test('DPR selection respects the iOS 16 777 216 px area cap with a 2% margin', () => {
  assert.equal(pickSummaryImageDpr(3000), 2);
  assert.equal(pickSummaryImageDpr(5400), 2);
  assert.equal(pickSummaryImageDpr(5600), 1.75);
  assert.equal(pickSummaryImageDpr(7000), 1.75);
  assert.equal(pickSummaryImageDpr(8000), 1.5);
  assert.equal(pickSummaryImageDpr(10000), 1.25);
  assert.equal(pickSummaryImageDpr(SUMMARY_IMAGE_COMPACT_ABOVE_H), 1.25);
  assert.equal(pickSummaryImageDpr(20000), 1);
  assert.equal(pickSummaryImageDpr(60000), 1);
  assert.equal(pickSummaryImageDpr(3000, 750, 1.5), 1.5);
  for (const h of [1000, 5400, 5600, 7000, 8000, 10000, 11000, 20000]) {
    const dpr = pickSummaryImageDpr(h);
    const { pixelWidth, pixelHeight } = summaryCanvasSize(750, h, dpr);
    assert.ok(pixelWidth * pixelHeight <= SUMMARY_IMAGE_MAX_CANVAS_AREA, `h=${h}`);
  }
  assert.equal(nextLowerSummaryImageDpr(2), 1.75);
  assert.equal(nextLowerSummaryImageDpr(1.25), 1);
  assert.equal(nextLowerSummaryImageDpr(1), null);
  assert.deepEqual(summaryCanvasSize(750, 100.2, 1.75), { pixelWidth: 1313, pixelHeight: 176 });
});

test('plan: full -> compact -> paged as the content grows, every page stays inside the pixel cap', () => {
  const small = planSummaryImage(input(manyBooths(3, 3)), measure);
  assert.equal(small.mode, 'full');
  assert.equal(small.pages.length, 1);

  const compact = planSummaryImage(input(manyBooths(45, 6)), measure);
  assert.equal(measureSummaryImageLayout(input(manyBooths(45, 6)), measure).pages[0].height > SUMMARY_IMAGE_COMPACT_ABOVE_H, true);
  assert.equal(compact.mode, 'compact');
  assert.equal(compact.pages.length, 1);
  assert.ok(compact.pages[0].height <= SUMMARY_IMAGE_COMPACT_ABOVE_H);
  const compactText = allText(compact.pages[0].ops);
  assert.ok(compactText.some(t => t.startsWith('共 6 项')));
  assert.ok(!compactText.some(t => t.startsWith('商品名称')));

  const rows = manyBooths(220, 6);
  const paged = planSummaryImage(input(rows), measure);
  assert.equal(paged.mode, 'paged');
  assert.ok(paged.pages.length > 1);
  const seenBooths = new Set<string>();
  paged.pages.forEach((page, index) => {
    assert.ok(page.height <= SUMMARY_IMAGE_MAX_PAGE_H, `page ${index} height ${page.height}`);
    assert.equal(page.count, paged.pages.length);
    const text = allText(page.ops);
    assert.ok(text.includes(`${index + 1}/${paged.pages.length}`));
    assert.ok(text.includes(SUMMARY_BRAND));
    for (const t of text) { const m = /^(?:东1 · )?(B-\d+)/.exec(t); if (m) seenBooths.add(m[1]); }
    const dpr = pickSummaryImageDpr(page.height);
    const { pixelWidth, pixelHeight } = summaryCanvasSize(page.width, page.height, dpr);
    assert.ok(pixelWidth * pixelHeight <= SUMMARY_IMAGE_MAX_CANVAS_AREA);
  });
  assert.equal(seenBooths.size, 220);
  // KPI cards are only on the first page
  assert.ok(allText(paged.pages[0].ops).includes('摊位数'));
  assert.ok(!allText(paged.pages[1].ops).includes('摊位数'));
});

test('detailed layout splits one oversized booth across pages and marks the continuation', () => {
  const rows = Array.from({ length: 400 }, (_, i) => row({ key: `i${i}`, itemName: `商品 ${i} `.repeat(6), actualMinor: 100 }));
  const { pages } = measureSummaryImageLayout(input(rows), measure, { maxPageHeight: SUMMARY_IMAGE_MAX_PAGE_H });
  assert.ok(pages.length >= 2);
  assert.ok(pages.every(p => p.height <= SUMMARY_IMAGE_MAX_PAGE_H));
  assert.ok(allText(pages[1].ops).some(t => t.includes('（续）')));
  const footers = pages.map(p => allText(p.ops).includes('摊位小计'));
  assert.deepEqual(footers.slice(0, -1).every(v => !v), true);
  assert.equal(footers[footers.length - 1], true);
  const rendered = pages.flatMap(p => allText(p.ops)).filter(t => t.startsWith('商品 '));
  assert.ok(rendered.length >= 400);
});

// ── Canvas pipeline with an injected fake canvas ──

function fakeCanvasFactory(options: { failBlobs?: number; noContext?: boolean } = {}) {
  const state = { created: 0, blobCalls: 0, sizes: [] as [number, number][], arcTo: 0 };
  let failures = options.failBlobs ?? 0;
  const create = (): SummaryCanvasLike => {
    state.created++;
    let font = '';
    const noop = () => undefined;
    const ctx = {
      beginPath: noop, moveTo: noop, lineTo: noop, rect: noop, roundRect: noop, arcTo: noop, closePath: noop, fill: noop, stroke: noop,
      fillRect: noop, fillText: noop, setTransform: noop,
      set font(value: string) { font = value; }, get font() { return font; },
      fillStyle: '', strokeStyle: '', lineWidth: 1, textAlign: 'left', textBaseline: 'alphabetic',
      measureText: (value: string) => ({ width: measure(value, font) }),
    } as unknown as CanvasRenderingContext2D;
    const canvas: SummaryCanvasLike = {
      width: 0, height: 0,
      getContext: () => options.noContext ? null : ctx,
      toBlob(callback) {
        state.blobCalls++;
        state.sizes.push([canvas.width, canvas.height]);
        if (failures > 0) { failures--; callback(null); } else callback(new Blob(['png-bytes'], { type: 'image/png' }));
      },
    };
    return canvas;
  };
  return { create, state };
}

test('renderReconciliationSummaryImages encodes one PNG per page with stallrun-* filenames', async () => {
  const fake = fakeCanvasFactory();
  const result = await renderReconciliationSummaryImages(input([row(), row({ key: 'z', boothCode: 'Z-9' })]), { createCanvas: fake.create, waitForFonts: false });
  assert.equal(result.mode, 'full');
  assert.equal(result.pages.length, 1);
  const [page] = result.pages;
  assert.equal(page.dpr, 2);
  assert.equal(page.pixelWidth, 1500);
  assert.equal(page.pixelHeight, Math.ceil(page.logicalHeight * 2));
  assert.equal(page.filename, 'stallrun-reconciliation-evt-123-20261127.png');
  assert.equal(page.blob.type, 'image/png');
  assert.equal(page.byteSize, 9);
  assert.equal(result.generatedAt, NOW);
  assert.equal(fake.state.blobCalls, 1);
  assert.deepEqual(fake.state.sizes[0], [1500, page.pixelHeight]);
});

test('toBlob returning null retries once one DPR step lower, then fails with encode-failed', async () => {
  const retry = fakeCanvasFactory({ failBlobs: 1 });
  const ok = await renderReconciliationSummaryImages(input([row()]), { createCanvas: retry.create, waitForFonts: false });
  assert.equal(ok.pages[0].dpr, 1.75);
  assert.equal(retry.state.blobCalls, 2);
  assert.equal(ok.pages[0].pixelWidth, Math.ceil(750 * 1.75));

  const dead = fakeCanvasFactory({ failBlobs: 5 });
  await assert.rejects(renderReconciliationSummaryImages(input([row()]), { createCanvas: dead.create, waitForFonts: false }),
    (error: unknown) => error instanceof SummaryImageError && error.code === 'encode-failed');
  assert.equal(dead.state.blobCalls, 2);

  const nothing = fakeCanvasFactory({ noContext: true });
  await assert.rejects(renderReconciliationSummaryImages(input([row()]), { createCanvas: nothing.create, waitForFonts: false }),
    (error: unknown) => error instanceof SummaryImageError && error.code === 'canvas-unavailable');
});

test('empty input and aborted signals are rejected without drawing', async () => {
  const fake = fakeCanvasFactory();
  await assert.rejects(renderReconciliationSummaryImages(input([]), { createCanvas: fake.create, waitForFonts: false }),
    (error: unknown) => error instanceof SummaryImageError && error.code === 'empty');
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(renderReconciliationSummaryImages(input([row()]), { createCanvas: fake.create, waitForFonts: false, signal: controller.signal }),
    (error: unknown) => error instanceof SummaryImageError && error.code === 'aborted');
  assert.equal(fake.state.blobCalls, 0);
});

test('paged render yields numbered filenames and one blob per page', async () => {
  const fake = fakeCanvasFactory();
  const result = await renderReconciliationSummaryImages(input(manyBooths(220, 6)), { createCanvas: fake.create, waitForFonts: false });
  assert.equal(result.mode, 'paged');
  assert.ok(result.pages.length > 1);
  result.pages.forEach((page, index) => {
    assert.match(page.filename, new RegExp(`^stallrun-reconciliation-evt-123-20261127-${index + 1}of${result.pages.length}\\.png$`));
    assert.ok(page.pixelWidth * page.pixelHeight <= SUMMARY_IMAGE_MAX_CANVAS_AREA);
  });
});

test('traceRoundRect falls back to arcTo when roundRect is missing', () => {
  const calls: string[] = [];
  const ctx = { beginPath: () => calls.push('begin'), moveTo: () => calls.push('move'), arcTo: () => calls.push('arc'), closePath: () => calls.push('close') } as unknown as CanvasRenderingContext2D;
  traceRoundRect(ctx, 0, 0, 100, 50, 20);
  assert.deepEqual(calls, ['begin', 'move', 'arc', 'arc', 'arc', 'arc', 'close']);
  const native: string[] = [];
  traceRoundRect({ beginPath: () => native.push('begin'), roundRect: () => native.push('round') } as unknown as CanvasRenderingContext2D, 0, 0, 100, 50, 20);
  assert.deepEqual(native, ['begin', 'round']);
});

test('canShare feature detection and AbortError handling', async () => {
  const file = new File([new Blob(['x'])], 'a.png', { type: 'image/png' });
  assert.equal(canShareSummaryImageFiles(undefined, [file]), false);
  assert.equal(canShareSummaryImageFiles({ share: async () => undefined }, [file]), false);
  assert.equal(canShareSummaryImageFiles({ canShare: () => true }, [file]), false);
  assert.equal(canShareSummaryImageFiles({ canShare: () => true, share: async () => undefined }, [file]), true);
  assert.equal(canShareSummaryImageFiles({ canShare: () => false, share: async () => undefined }, [file]), false);
  assert.equal(canShareSummaryImageFiles({ canShare: () => { throw new Error('boom'); }, share: async () => undefined }, [file]), false);
  assert.equal(canShareSummaryImageFiles({ canShare: data => Boolean(data?.files?.[0]?.name === 'probe.png'), share: async () => undefined }), true);

  let payload: ShareData | undefined;
  assert.equal(await shareSummaryImageFiles({ share: async data => { payload = data; } }, [file], { title: 't', text: 'x' }), 'shared');
  assert.equal(payload?.files?.[0].name, 'a.png');
  assert.equal(payload?.title, 't');
  const abort = Object.assign(new Error('cancelled'), { name: 'AbortError' });
  assert.equal(await shareSummaryImageFiles({ share: async () => { throw abort; } }, [file]), 'cancelled');
  await assert.rejects(shareSummaryImageFiles({ share: async () => { throw new Error('NotAllowedError'); } }, [file]), /NotAllowedError/);
});

// ── Review fixes: pending allocation, grouping, shared classification, KPI wording, receipt price ──

const alloc = (groupKey: string, candidateCount: number, productQty: number | null = 5, productAmountMinor: number | null = 5000) =>
  ({ groupKey, candidateCount, productQty, productAmountMinor, productUnitMinor: 1000 });
const allocRow = (key: string, groupKey: string, candidateCount: number, extra: Partial<SummaryImageRow> = {}) =>
  row({ key, itemName: `共买商品 ${key}`, plannedQty: 2, actualQty: null, actualUnitMinor: null, actualMinor: null, result: null,
    pendingAllocation: alloc(groupKey, candidateCount), ...extra });

test('pending allocation: product money counts once and only when every candidate row is present', () => {
  const full = [allocRow('a', 'g1', 2), allocRow('b', 'g1', 2), row({ key: 'n', boothCode: 'Z-1', actualMinor: 1000, actualQty: 1, plannedQty: 1, actualUnitMinor: 1000 })];
  assert.deepEqual(deriveSummaryRowBadges(full[0]), ['allocation']);
  const stats = computeSummaryStats(full);
  assert.equal(stats.productMinor, 6000);
  assert.equal(stats.actualQty, 6);
  assert.equal(stats.totalMinor, 6000);
  assert.equal(stats.unknownAmountCount, 0);
  assert.equal(stats.pendingCount, 2);
  assert.equal(groupSummaryBooths(full)[0].subtotalMinor, 5000);

  // a customer filter that leaves only one of the two candidates must not charge the receipt
  const filtered = computeSummaryStats([allocRow('a', 'g1', 2)]);
  assert.equal(filtered.productMinor, 0);
  assert.equal(filtered.actualQty, 0);
  assert.equal(filtered.unknownAmountCount, 1);
  assert.equal(groupSummaryBooths([allocRow('a', 'g1', 2)])[0].subtotalMinor, 0);
  // unknown product amount stays unknown even with all candidates present
  const noAmount = [allocRow('a', 'g2', 1)].map(r => ({ ...r, pendingAllocation: alloc('g2', 1, 3, null) }));
  assert.equal(computeSummaryStats(noAmount).unknownAmountCount, 1);

  const text = allText(measureSummaryImageLayout(input(full), measure).pages[0].ops);
  assert.ok(text.includes('待分配'));
  assert.ok(text.includes('¥6,000'));
});

test('ledger converter keeps pending allocation, receipt unit price, venue/day grouping and shared classification', () => {
  const base = {
    requestId: 'req-1', taskId: 'task-1', boothId: 'b1', boothCode: 'A-01', boothName: '月见堂', eventDay: '2026-11-27', dayNumber: 1, venueName: 'Big Site',
    hallName: '东1', itemName: '新刊', unitLabel: '册', quantityRequested: 3, referencePriceMinor: 1000, plannedMinor: '3000', correctionMinor: null,
    actualMinor: '1200', quantity: 3, unitPriceMinor: 400, resultStatus: 'purchased', note: null, customerName: '小明', purchaseId: 'p1', recorderId: 'u2', proposal: null,
  };
  const pricing = { receiptId: 'rc1', productKey: 'k1', pendingRequestCount: 2, amountSource: 'products', referenceUnitPriceMinor: 1000, actualUnitPriceMinor: 1500,
    productQuantity: 6, productRequestedQuantity: 6, productAmountMinor: 9000, receiptAmountMinor: 9000, pendingAllocation: true };
  const lines = [
    { ...base, boothPricing: pricing } as unknown as ReconciliationLine,
    { ...base, taskId: 'task-2', requestId: 'req-2', boothPricing: { ...pricing, pendingAllocation: false } } as unknown as ReconciliationLine,
    { ...base, taskId: 'task-3', requestId: 'req-3', eventDay: '2026-11-28', dayNumber: 2 } as unknown as ReconciliationLine,
  ];
  const rows = summaryRowsFromLedgerLines(lines, line => line.taskId === 'task-3' ? 'diff' : 'identical');
  assert.deepEqual(rows[0].pendingAllocation, { groupKey: JSON.stringify(['rc1', 'k1']), candidateCount: 2, productQty: 6, productAmountMinor: 9000, productUnitMinor: 1500 });
  assert.equal(rows[0].actualMinor, null);
  assert.equal(rows[0].actualQty, null);
  assert.equal(rows[0].result, null);
  // allocated receipt row: shop price from the receipt, allocated money from the line
  assert.equal(rows[1].actualUnitMinor, 1500);
  assert.equal(rows[1].actualMinor, 1200);
  assert.equal(rows[1].pendingAllocation, null);
  // plain line keeps the line unit price
  assert.equal(rows[2].actualUnitMinor, 400);
  assert.equal(rows[0].venueName, 'Big Site');
  assert.equal(rows[0].dayLabel, '第 1 日');
  assert.equal(rows[2].dayLabel, '第 2 日');
  assert.equal(rows[0].boothKey, JSON.stringify(['2026-11-27', 'Big Site', '东1', 'A-01']));
  assert.deepEqual(rows.map(r => r.comparisonKind), ['identical', 'identical', 'diff']);
  // same booth code on two days stays two cards and the headers carry the day
  const booths = groupSummaryBooths(rows);
  assert.equal(booths.length, 2);
  const text = allText(measureSummaryImageLayout(input(rows), measure).pages[0].ops);
  assert.ok(text.includes('第 1 日 · 东1 · A-01'));
  assert.ok(text.includes('第 2 日 · 东1 · A-01'));
  // single-day export keeps the compact header
  assert.ok(allText(measureSummaryImageLayout(input(rows.slice(0, 2)), measure).pages[0].ops).includes('东1 · A-01'));
});

test('comparisonKind keeps row badges and the diff KPI in sync with the on-screen classification', () => {
  const manual = row({ key: 'm', comparisonKind: 'diff' });
  assert.deepEqual(deriveSummaryRowBadges(manual), ['full', 'diff']);
  assert.equal(isSummaryDiffRow(manual), true);
  assert.equal(SUMMARY_BADGES.diff.label, '有差异');
  const same = row({ key: 's', actualQty: 1, comparisonKind: 'identical' });
  assert.deepEqual(deriveSummaryRowBadges(same), []);
  assert.equal(isSummaryDiffRow(same), false);
  const specific = row({ key: 'p', actualQty: 1, comparisonKind: 'diff' });
  assert.deepEqual(deriveSummaryRowBadges(specific), ['short']);
  const pending = row({ key: 'q', result: null, actualQty: null, actualMinor: null, comparisonKind: 'pending' });
  assert.equal(isSummaryDiffRow(pending), false);
  const stats = computeSummaryStats([manual, same, specific, pending]);
  assert.equal(stats.diffCount, 2);
  const unallocated = summaryRowFromFieldComparison({ taskId: 'u', boothCode: 'U-1', hallName: null, itemName: '未分配商品', quantityRequested: 2,
    referenceUnitPriceMinor: null, purchase: { quantity: 2, unitPriceMinor: 300, amountMinor: 600, resultStatus: 'purchased' }, comparisonKind: 'diff', boothKey: 'u-key', venueName: 'V', dayLabel: '第 1 日' });
  assert.equal(unallocated.boothKey, 'u-key');
  assert.equal(unallocated.venueName, 'V');
  assert.ok(deriveSummaryRowBadges(unallocated).includes('diff'));
});

test('KPI wording: all-identical is only claimed when nothing is pending', () => {
  assert.equal(diffSubLabel({ diffCount: 2, pendingCount: 1, itemCount: 5 }), '需留意');
  assert.equal(diffSubLabel({ diffCount: 0, pendingCount: 3, itemCount: 3 }), '尚未记录');
  assert.equal(diffSubLabel({ diffCount: 0, pendingCount: 2, itemCount: 5 }), '另有 2 项待记录');
  assert.equal(diffSubLabel({ diffCount: 0, pendingCount: 0, itemCount: 5 }), '全部一致');
  assert.equal(diffSubLabel({ diffCount: 0, pendingCount: 0, itemCount: 0 }), '');
  const onlyPending = allText(measureSummaryImageLayout(input([row({ result: null, actualQty: null, actualMinor: null })]), measure).pages[0].ops);
  assert.ok(onlyPending.includes('尚未记录'));
  assert.ok(!onlyPending.includes('全部一致'));
  const mixed = allText(measureSummaryImageLayout(input([row(), row({ key: 'x', result: null, actualQty: null, actualMinor: null })]), measure).pages[0].ops);
  assert.ok(mixed.includes('另有 1 项待记录'));
  assert.ok(allText(measureSummaryImageLayout(input([row()]), measure).pages[0].ops).includes('全部一致'));
});

test('field comparison: receipt product price wins over the prorated purchase unit price', () => {
  const withProduct = summaryRowFromFieldComparison({ taskId: 'r', boothCode: 'C-3', hallName: null, itemName: '色纸', quantityRequested: 2, referenceUnitPriceMinor: 800,
    purchase: { quantity: 2, unitPriceMinor: 350, amountMinor: 700, resultStatus: 'purchased' }, receiptProduct: { referenceUnitPriceMinor: 800 } });
  assert.equal(withProduct.actualUnitMinor, null);
  assert.equal(withProduct.actualMinor, 700);
  const priced = summaryRowFromFieldComparison({ taskId: 'r2', boothCode: 'C-3', hallName: null, itemName: '色纸', quantityRequested: 2, referenceUnitPriceMinor: 800,
    purchase: { quantity: 2, unitPriceMinor: 350, amountMinor: 700, resultStatus: 'purchased' }, receiptProduct: { referenceUnitPriceMinor: 800, actualUnitPriceMinor: 900 } });
  assert.equal(priced.actualUnitMinor, 900);
  const pend = summaryRowFromFieldComparison({ taskId: 'r3', boothCode: 'C-3', hallName: null, itemName: '色纸', quantityRequested: 2, referenceUnitPriceMinor: 800,
    purchase: { quantity: 2, unitPriceMinor: 350, amountMinor: 700, resultStatus: 'purchased' }, pendingAllocation: alloc('g', 2) });
  assert.equal(pend.actualQty, null);
  assert.equal(pend.actualMinor, null);
  assert.deepEqual(deriveSummaryRowBadges(pend), ['allocation']);
});