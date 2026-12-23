import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import {
  SUMMARY_BRAND,
  measureSummaryImageLayout,
  summaryInputSignature,
  type SummaryDrawOp,
  type SummaryImageInput,
  type SummaryImageRow,
  type SummaryMeasure,
} from '../src/lib/reconciliation-summary-image.ts';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

// Deterministic measurer: CJK/full-width = 1em, Latin = 0.55em.
const measure: SummaryMeasure = (value, font) => {
  const size = Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 12);
  let width = 0;
  for (const ch of value) width += ch.codePointAt(0)! > 0x2e80 ? size : size * 0.55;
  return width;
};

const NOW = Date.UTC(2026, 11, 30, 5, 15); // 2026-12-30 14:15 JST
const HEX_COLOR = /^#[0-9A-F]{6}$/i;

function row(overrides: Partial<SummaryImageRow> = {}): SummaryImageRow {
  return {
    key: 'r1',
    hallName: '东1',
    boothCode: 'A-01',
    boothName: '月见堂',
    boothInfoUrl: 'https://x.com/moon_circle',
    boothKey: 'booth-a',
    itemName: '新刊 合集',
    plannedQty: 3,
    plannedUnitMinor: 1000,
    actualQty: 3,
    actualUnitMinor: 1000,
    actualMinor: 3000,
    result: 'purchased',
    confirmed: true,
    ...overrides,
  };
}

function input(rows: SummaryImageRow[], extra: Partial<SummaryImageInput> = {}): SummaryImageInput {
  return {
    eventName: '冬コミ C107',
    dayLabel: '第 1 日',
    teamName: '星屑队',
    theme: 'pine',
    rows,
    generatedAt: NOW,
    fileKey: 'c107-d1',
    ...extra,
  };
}

function allText(ops: readonly SummaryDrawOp[]): string[] {
  return ops.flatMap(op => (op.op === 'text' ? [op.text] : []));
}

let server: ViteDevServer;
before(async () => {
  server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
});
after(async () => {
  await server.close();
});

// ============================================================================
// 1. Pure options, storage, FX totals, verification state & row filtering
// ============================================================================

test('M06-1: constants, defaults, and normalizeSummaryCustomOptions validation/clamping', async () => {
  const mod = await import('../src/lib/reconciliation-summary-options.ts');

  assert.deepEqual([...mod.SUMMARY_FX_CURRENCIES], ['CNY', 'TWD', 'HKD', 'USD']);
  assert.equal(mod.SUMMARY_CUSTOM_OPTIONS_STORAGE_KEY, 'sokubuy.reconciliation-summary-options.v1');
  assert.deepEqual(mod.DEFAULT_FX_RATES, { CNY: 0.048, TWD: 0.21, HKD: 0.052, USD: 0.0066 });

  const defaults = mod.createDefaultSummaryCustomOptions();
  assert.deepEqual(defaults, {
    layout: 'receipt',
    includeOshinagaki: true,
    showBoothInfo: true,
    showUnfulfilled: true,
    showFxSummary: false,
    fxCurrency: 'CNY',
    fxRate: 0.048,
    serviceFeeJpy: 0,
    showFooterNote: false,
    footerNote: '',
    showVerifiedStamp: true,
  });

  // Null/invalid inputs fall back cleanly to defaults
  assert.deepEqual(mod.normalizeSummaryCustomOptions(null), defaults);
  assert.deepEqual(mod.normalizeSummaryCustomOptions(undefined), defaults);
  assert.deepEqual(mod.normalizeSummaryCustomOptions('bad'), defaults);

  // Rejects invalid layout & fxCurrency, clamps fxRate & serviceFeeJpy, truncates >200-char footerNote
  const bad = mod.normalizeSummaryCustomOptions({
    layout: 'poster',
    fxCurrency: 'EUR',
    fxRate: Number.NaN,
    serviceFeeJpy: -500,
    footerNote: '备'.repeat(260),
    showFxSummary: true,
    showVerifiedStamp: false,
  });
  assert.equal(bad.layout, 'receipt');
  assert.equal(bad.fxCurrency, 'CNY');
  assert.equal(bad.fxRate, mod.DEFAULT_FX_RATES.CNY);
  assert.equal(bad.serviceFeeJpy, 0);
  assert.equal(bad.footerNote.length, 200);
  assert.equal(bad.showFxSummary, true);
  assert.equal(bad.showVerifiedStamp, false);

  const extreme = mod.normalizeSummaryCustomOptions({
    layout: 'oshinagaki',
    fxCurrency: 'TWD',
    fxRate: 9999,
    serviceFeeJpy: 999_999_999,
  });
  assert.equal(extreme.layout, 'oshinagaki');
  assert.equal(extreme.fxCurrency, 'TWD');
  assert.ok(Number.isFinite(extreme.fxRate) && extreme.fxRate >= 0 && extreme.fxRate <= 100);
  assert.equal(extreme.serviceFeeJpy, 10_000_000);

  const negativeFx = mod.normalizeSummaryCustomOptions({
    fxCurrency: 'USD',
    fxRate: -3.5,
    serviceFeeJpy: 123.8,
  });
  assert.ok(Number.isFinite(negativeFx.fxRate) && negativeFx.fxRate >= 0 && negativeFx.fxRate <= 100);
  assert.equal(Number.isInteger(negativeFx.serviceFeeJpy), true);
  assert.ok(negativeFx.serviceFeeJpy >= 0 && negativeFx.serviceFeeJpy <= 10_000_000);
});

test('M06-2: loadSummaryCustomOptions & saveSummaryCustomOptions round-trip and survive corrupt/throwing storage', async () => {
  const mod = await import('../src/lib/reconciliation-summary-options.ts');

  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
  };

  const custom = {
    ...mod.createDefaultSummaryCustomOptions(),
    layout: 'oshinagaki' as const,
    showFxSummary: true,
    fxCurrency: 'HKD' as const,
    fxRate: 0.055,
    serviceFeeJpy: 800,
    showFooterNote: true,
    footerNote: '周五前确认汇款',
  };
  mod.saveSummaryCustomOptions(custom, mockStorage);
  assert.ok(store.has(mod.SUMMARY_CUSTOM_OPTIONS_STORAGE_KEY));
  assert.deepEqual(mod.loadSummaryCustomOptions(mockStorage), custom);

  // Corrupt JSON recovers gracefully to defaults
  store.set(mod.SUMMARY_CUSTOM_OPTIONS_STORAGE_KEY, '{bad');
  assert.deepEqual(mod.loadSummaryCustomOptions(mockStorage), mod.createDefaultSummaryCustomOptions());

  // Throwing storage never throws
  const throwingStorage = {
    getItem: () => { throw new Error('SecurityError'); },
    setItem: () => { throw new Error('QuotaExceededError'); },
  };
  assert.doesNotThrow(() => mod.saveSummaryCustomOptions(custom, throwingStorage));
  assert.deepEqual(mod.loadSummaryCustomOptions(throwingStorage), mod.createDefaultSummaryCustomOptions());
  assert.deepEqual(mod.loadSummaryCustomOptions(null), mod.createDefaultSummaryCustomOptions());
});

test('M06-3: computeSummaryFxTotals computes exact JPY totals and converted values across all 4 currencies', async () => {
  const mod = await import('../src/lib/reconciliation-summary-options.ts');

  for (const currency of mod.SUMMARY_FX_CURRENCIES) {
    const fxRate = mod.DEFAULT_FX_RATES[currency];
    const totals = mod.computeSummaryFxTotals(10_000, {
      fxCurrency: currency,
      fxRate,
      serviceFeeJpy: 1_500,
    });
    const expectedConverted = Math.round(11_500 * fxRate * 100) / 100;
    assert.equal(totals.goodsJpy, 10_000);
    assert.equal(totals.serviceFeeJpy, 1_500);
    assert.equal(totals.totalJpy, 11_500);
    assert.equal(totals.currency, currency);
    assert.equal(totals.fxRate, fxRate);
    assert.equal(totals.convertedAmount, expectedConverted);
    assert.ok(totals.formattedConverted.includes(currency), `formattedConverted for ${currency} must include currency code`);
    assert.ok(
      totals.formattedConverted.replace(/,/g, '').includes(expectedConverted.toFixed(2)),
      `formattedConverted (${totals.formattedConverted}) must include ${expectedConverted.toFixed(2)}`,
    );
  }
});

test('M06-4: deriveSummaryVerificationState enforces real verification red-line (A4)', async () => {
  const mod = await import('../src/lib/reconciliation-summary-options.ts');

  const verifiedItem = row({ key: 'ok-1', confirmed: true, result: 'purchased', pendingAllocation: null });
  const expenseRow = row({
    key: 'exp-1',
    kind: 'expense',
    confirmed: undefined,
    result: null,
    actualQty: null,
    actualUnitMinor: null,
    actualMinor: 500,
    plannedQty: null,
    plannedUnitMinor: null,
  });

  // Empty rows or expense-only rows are unverified
  assert.equal(mod.deriveSummaryVerificationState([]), 'unverified');
  assert.equal(mod.deriveSummaryVerificationState([expenseRow]), 'unverified');

  // All non-expense rows confirmed with non-null result and no pendingAllocation -> verified
  assert.equal(mod.deriveSummaryVerificationState([verifiedItem]), 'verified');
  assert.equal(mod.deriveSummaryVerificationState([verifiedItem, expenseRow]), 'verified');

  // Any single unconfirmed row -> unverified
  assert.equal(
    mod.deriveSummaryVerificationState([verifiedItem, row({ key: 'u1', confirmed: false })]),
    'unverified',
  );
  assert.equal(
    mod.deriveSummaryVerificationState([verifiedItem, row({ key: 'u2', confirmed: undefined })]),
    'unverified',
  );

  // Any pendingAllocation row -> unverified even if confirmed === true
  assert.equal(
    mod.deriveSummaryVerificationState([
      verifiedItem,
      row({
        key: 'alloc-1',
        confirmed: true,
        result: 'purchased',
        pendingAllocation: { groupKey: 'g1', candidateCount: 2, productQty: 4, productAmountMinor: 4000 },
      }),
    ]),
    'unverified',
  );

  // Any null result row -> unverified even if confirmed === true
  assert.equal(
    mod.deriveSummaryVerificationState([
      verifiedItem,
      row({ key: 'null-res', confirmed: true, result: null, actualQty: null, actualMinor: null }),
    ]),
    'unverified',
  );

  // Explicit override honored
  assert.equal(mod.deriveSummaryVerificationState([], true), 'verified');
  assert.equal(mod.deriveSummaryVerificationState([verifiedItem], false), 'unverified');
});

test('M06-5: filterSummaryRowsForOptions keeps fulfilled & expenses and accurately counts omitted short/pending rows', async () => {
  const mod = await import('../src/lib/reconciliation-summary-options.ts');

  const rows: SummaryImageRow[] = [
    row({ key: 'purchased', result: 'purchased', actualQty: 3, actualMinor: 3000 }),
    row({ key: 'partial', result: 'partial', actualQty: 1, actualMinor: 1000 }),
    row({ key: 'expense', kind: 'expense', result: null, actualQty: null, actualMinor: 500, plannedQty: null }),
    row({ key: 'unavail', result: 'unavailable', actualQty: 0, actualMinor: 0 }),
    row({ key: 'cancelled', result: 'cancelled', actualQty: 0, actualMinor: 0 }),
    row({ key: 'zero-bought', result: 'partial', actualQty: 0, actualMinor: 0 }),
    row({ key: 'pending', result: null, actualQty: null, actualMinor: null }),
    row({
      key: 'unallocated',
      result: null,
      actualQty: null,
      actualMinor: null,
      pendingAllocation: { groupKey: 'g1', candidateCount: 2, productQty: 2, productAmountMinor: 2000 },
    }),
  ];

  // showUnfulfilled: true keeps all rows with 0 omitted
  const all = mod.filterSummaryRowsForOptions(rows, true);
  assert.equal(all.visibleRows.length, rows.length);
  assert.equal(all.omittedShortCount, 0);
  assert.equal(all.omittedPendingCount, 0);
  assert.equal(all.omittedTotalCount, 0);

  // showUnfulfilled: false keeps purchased, partial(>0), expense; drops unavailable, cancelled, 0-bought, pending, unallocated
  const filtered = mod.filterSummaryRowsForOptions(rows, false);
  assert.deepEqual(
    filtered.visibleRows.map(r => r.key),
    ['purchased', 'partial', 'expense'],
  );
  assert.equal(filtered.omittedShortCount, 3);
  assert.equal(filtered.omittedPendingCount, 2);
  assert.equal(filtered.omittedTotalCount, 5);
});

// ============================================================================
// 2. Layout planner & backward-compatibility: reconciliation-summary-image.ts
// ============================================================================

test('M06-6: backward compatibility — omitting customOptions preserves legacy layout with zero image/stamp ops', () => {
  const { pages } = measureSummaryImageLayout(input([row()]), measure);
  assert.equal(pages.length, 1);
  const ops = pages[0].ops;
  assert.equal(ops.some(op => op.op === 'image' || op.op === 'stamp'), false);
  const text = allText(ops);
  assert.ok(text.includes(SUMMARY_BRAND));
  assert.ok(text.includes('摊位数'));
  assert.ok(text.includes('实付合计 JPY'));
  assert.ok(text.includes('摊位小计'));
});

test('M06-7: oshinagaki & receipt thumbnails follow A3 red-line (real thumbnails only, no placeholder gap for missing booths)', () => {
  const rows = [
    row({ key: 'a1', boothKey: 'booth-a', boothCode: 'A-01', boothName: '月见堂', itemName: '新刊A' }),
    row({ key: 'b1', boothKey: 'booth-b', boothCode: 'B-02', boothName: '星屑屋', itemName: '新刊B' }),
  ];
  const boothThumbnails = new Map([
    ['booth-a', { width: 400, height: 600 }],
  ]);

  // Oshinagaki layout with partial thumbnails: Booth A gets image op, Booth B expands full width with NO image op
  const osh = measureSummaryImageLayout(
    input(rows, {
      boothThumbnails,
      customOptions: { layout: 'oshinagaki', includeOshinagaki: true },
    }),
    measure,
  );
  const oshOps = osh.pages[0].ops;
  const oshImages = oshOps.filter(op => op.op === 'image');
  assert.equal(oshImages.length, 1, 'only Booth A has a real thumbnail');
  assert.equal(oshImages[0].key, 'booth-a');
  assert.ok(oshImages[0].w > 0 && oshImages[0].h > 0);

  const boothAText = oshOps.find(op => op.op === 'text' && op.text.includes('新刊A'));
  const boothBText = oshOps.find(op => op.op === 'text' && op.text.includes('新刊B'));
  assert.ok(boothAText && boothAText.op === 'text');
  assert.ok(boothBText && boothBText.op === 'text');
  assert.ok(boothAText.x >= oshImages[0].x + oshImages[0].w, 'Booth A text must sit to the right of its cover thumbnail');
  assert.ok(boothBText.x < boothAText.x - 60, 'Booth B without thumbnail must expand to full width (A3 red-line)');

  // Receipt layout with includeOshinagaki: true -> tilted cover strip ONLY for Booth A
  const receiptWithStrip = measureSummaryImageLayout(
    input(rows, {
      boothThumbnails,
      customOptions: { layout: 'receipt', includeOshinagaki: true },
    }),
    measure,
  );
  const stripImages = receiptWithStrip.pages[0].ops.filter(op => op.op === 'image');
  assert.equal(stripImages.length, 1);
  assert.equal(stripImages[0].key, 'booth-a');
  assert.ok(typeof stripImages[0].angleDeg === 'number' && stripImages[0].angleDeg !== 0, 'receipt cover strip thumbnail should have tilt angleDeg');

  // includeOshinagaki: false -> ZERO image ops in both layouts
  for (const layout of ['receipt', 'oshinagaki'] as const) {
    const noImg = measureSummaryImageLayout(
      input(rows, { boothThumbnails, customOptions: { layout, includeOshinagaki: false } }),
      measure,
    );
    assert.equal(noImg.pages[0].ops.some(op => op.op === 'image'), false);
  }
});

test('M06-8: showBoothInfo, showUnfulfilled, showFxSummary, showFooterNote, and showVerifiedStamp (all 3 locales)', async () => {
  const optsMod = await import('../src/lib/reconciliation-summary-options.ts');

  // 1. showBoothInfo: false hides booth code, hall, circle name, and link hint
  const hiddenBooth = measureSummaryImageLayout(
    input([row({ boothCode: 'A-99', hallName: '西4', boothName: '秘密社团', boothInfoUrl: 'https://x.com/secret_circle', itemName: '限定画集' })], {
      customOptions: { showBoothInfo: false },
    }),
    measure,
  );
  const hiddenBoothText = allText(hiddenBooth.pages[0].ops);
  assert.ok(hiddenBoothText.some(t => t.includes('限定画集')));
  for (const forbidden of ['A-99', '西4', '秘密社团', 'secret_circle']) {
    assert.equal(hiddenBoothText.some(t => t.includes(forbidden)), false, `showBoothInfo:false must hide ${forbidden}`);
  }

  // 2. showUnfulfilled: false omits unfulfilled rows and emits an omitted-count notice
  const mixedRows = [
    row({ key: 'bought', itemName: '实买画册', result: 'purchased', actualQty: 2, actualMinor: 2000 }),
    row({ key: 'soldout', itemName: '售罄色纸', result: 'unavailable', actualQty: 0, actualMinor: 0 }),
    row({ key: 'wait', itemName: '待录立牌', result: null, actualQty: null, actualMinor: null }),
  ];
  const hideUnfulfilled = measureSummaryImageLayout(
    input(mixedRows, { customOptions: { showUnfulfilled: false } }),
    measure,
  );
  const hideUnfulfilledText = allText(hideUnfulfilled.pages[0].ops);
  assert.ok(hideUnfulfilledText.some(t => t.includes('实买画册')));
  assert.equal(hideUnfulfilledText.some(t => t.includes('售罄色纸')), false);
  assert.equal(hideUnfulfilledText.some(t => t.includes('待录立牌')), false);
  assert.ok(hideUnfulfilledText.some(t => /2|1/.test(t) && /未|省|略|omit|hid|非表示/i.test(t)), 'must emit omitted-count notice');

  // Even when ALL rows are unfulfilled, planner must still emit a valid non-empty page
  const allUnfulfilled = measureSummaryImageLayout(
    input([row({ key: 'only-soldout', itemName: '售罄色纸', result: 'unavailable', actualQty: 0, actualMinor: 0 })], {
      customOptions: { showUnfulfilled: false },
    }),
    measure,
  );
  assert.equal(allUnfulfilled.pages.length, 1);
  assert.ok(allUnfulfilled.pages[0].height > 0 && allUnfulfilled.pages[0].ops.length > 0);
  assert.equal(allText(allUnfulfilled.pages[0].ops).some(t => t.includes('售罄色纸')), false);

  // 3. showFxSummary: true across all 4 currencies (CNY, TWD, HKD, USD)
  for (const currency of optsMod.SUMMARY_FX_CURRENCIES) {
    const rate = optsMod.DEFAULT_FX_RATES[currency];
    const fx = optsMod.computeSummaryFxTotals(3000, { fxCurrency: currency, fxRate: rate, serviceFeeJpy: 500 });
    const fxLayout = measureSummaryImageLayout(
      input([row({ actualMinor: 3000 })], {
        customOptions: { showFxSummary: true, fxCurrency: currency, fxRate: rate, serviceFeeJpy: 500 },
      }),
      measure,
    );
    const fxText = allText(fxLayout.pages[0].ops);
    assert.ok(fxText.some(t => t.includes('¥3,000')), `FX block (${currency}) must show goods subtotal ¥3,000`);
    assert.ok(fxText.some(t => t.includes('¥500')), `FX block (${currency}) must show service fee ¥500`);
    assert.ok(fxText.some(t => t.includes('¥3,500')), `FX block (${currency}) must show grand total ¥3,500`);
    assert.ok(
      fxText.some(t => t.includes(fx.formattedConverted) || (t.includes(currency) && t.replace(/,/g, '').includes(fx.convertedAmount.toFixed(2)))),
      `FX block (${currency}) must show converted amount`,
    );
  }

  // 4. showFooterNote: true emits wrapped custom note; false omits it
  const noteText = '请于本周五前核对并确认汇款，如有疑问随时联系。';
  const withNote = allText(measureSummaryImageLayout(
    input([row()], { customOptions: { showFooterNote: true, footerNote: noteText } }),
    measure,
  ).pages[0].ops);
  assert.ok(withNote.join('').includes('请于本周五前核对'));

  const withoutNote = allText(measureSummaryImageLayout(
    input([row()], { customOptions: { showFooterNote: false, footerNote: noteText } }),
    measure,
  ).pages[0].ops);
  assert.equal(withoutNote.join('').includes('请于本周五前核对'), false);

  // 5. showVerifiedStamp: true emits 'stamp' op when verified, and unverified pill text (NOT 'stamp') when unverified
  const localeExpectations = [
    ['zh-CN', '已核对', '待核对'],
    ['ja', '照合済み', '照合待ち'],
    ['en', 'VERIFIED', 'UNVERIFIED'],
  ] as const;

  for (const [locale, verifiedText, unverifiedText] of localeExpectations) {
    const verifiedOps = measureSummaryImageLayout(
      input([row({ confirmed: true, result: 'purchased' })], {
        locale,
        customOptions: { showVerifiedStamp: true },
      }),
      measure,
    ).pages[0].ops;
    const stamps = verifiedOps.filter(op => op.op === 'stamp');
    assert.equal(stamps.length, 1, `verified (${locale}) must emit exactly 1 stamp op`);
    assert.equal(stamps[0].text, verifiedText);

    const unverifiedOps = measureSummaryImageLayout(
      input([row({ confirmed: false, result: 'purchased' })], {
        locale,
        customOptions: { showVerifiedStamp: true },
      }),
      measure,
    ).pages[0].ops;
    assert.equal(unverifiedOps.some(op => op.op === 'stamp'), false, `unverified (${locale}) must NOT emit stamp op`);
    assert.ok(
      allText(unverifiedOps).includes(unverifiedText),
      `unverified (${locale}) must emit badge text ${unverifiedText}`,
    );
  }
});

test('M06-9: sRGB hex-only invariant across all 4 themes × 2 layouts × 3 locales (every op color is #RRGGBB)', () => {
  const rows = [
    row({ key: 'r1', boothKey: 'booth-a', confirmed: true }),
    row({ key: 'r2', boothKey: 'booth-b', boothCode: 'B-02', itemName: '周边徽章', actualQty: 1, actualMinor: 800, result: 'partial', confirmed: true }),
    row({ key: 'e1', boothKey: 'booth-a', kind: 'expense', itemName: '摊位费', plannedQty: null, actualQty: null, actualUnitMinor: null, actualMinor: 500, result: null }),
  ];
  const boothThumbnails = new Map([['booth-a', { width: 320, height: 420 }]]);

  for (const theme of ['pine', 'sky', 'terracotta', 'indigo'] as const) {
    for (const layout of ['receipt', 'oshinagaki'] as const) {
      for (const locale of ['zh-CN', 'ja', 'en'] as const) {
        for (const verified of [true, false]) {
          const { pages } = measureSummaryImageLayout(
            input(rows, {
              theme,
              locale,
              verified,
              boothThumbnails,
              customOptions: {
                layout,
                includeOshinagaki: true,
                showBoothInfo: true,
                showUnfulfilled: true,
                showFxSummary: true,
                fxCurrency: 'CNY',
                fxRate: 0.048,
                serviceFeeJpy: 300,
                showFooterNote: true,
                footerNote: '核对无误后请回复确认。',
                showVerifiedStamp: true,
              },
            }),
            measure,
          );
          assert.ok(
            pages.some(p => p.ops.some(op => op.op === 'image')),
            `expected real image op for ${theme}/${layout}/${locale}`,
          );
          assert.equal(
            pages.some(p => p.ops.some(op => op.op === 'stamp')),
            verified,
            `stamp op presence must match verified=${verified} for ${theme}/${layout}/${locale}`,
          );
          for (const page of pages) {
            for (const op of page.ops) {
              if (op.op === 'rect') {
                if (op.fill) assert.match(op.fill, HEX_COLOR, `rect.fill (${theme}/${layout}/${locale})`);
                if (op.stroke) assert.match(op.stroke, HEX_COLOR, `rect.stroke (${theme}/${layout}/${locale})`);
              } else if (op.op === 'line') {
                assert.match(op.color, HEX_COLOR, `line.color (${theme}/${layout}/${locale})`);
              } else if (op.op === 'text') {
                assert.match(op.color, HEX_COLOR, `text.color (${theme}/${layout}/${locale})`);
                assert.ok(!/oklch|var\(|color-mix/i.test(op.font));
              } else if (op.op === 'stamp') {
                assert.match(op.color, HEX_COLOR, `stamp.color (${theme}/${layout}/${locale})`);
                assert.match(op.bg, HEX_COLOR, `stamp.bg (${theme}/${layout}/${locale})`);
                assert.match(op.border, HEX_COLOR, `stamp.border (${theme}/${layout}/${locale})`);
                assert.ok(!/oklch|var\(|color-mix/i.test(op.font));
              }
            }
          }
        }
      }
    }
  }
});

test('M06-10: summaryInputSignature reacts to every custom option, locale, verified flag, and thumbnail key (while ignoring generatedAt)', () => {
  const baseRows = [row()];
  const base = input(baseRows, {
    locale: 'zh-CN',
    verified: true,
    customOptions: {
      layout: 'receipt',
      includeOshinagaki: true,
      showBoothInfo: true,
      showUnfulfilled: true,
      showFxSummary: false,
      fxCurrency: 'CNY',
      fxRate: 0.048,
      serviceFeeJpy: 0,
      showFooterNote: false,
      footerNote: '',
      showVerifiedStamp: true,
    },
    boothThumbnails: new Map([['booth-a', { width: 100, height: 100 }]]),
  });
  const baseSig = summaryInputSignature(base);

  // generatedAt is still ignored
  assert.equal(summaryInputSignature({ ...base, generatedAt: NOW + 999_999 }), baseSig);

  const variants: SummaryImageInput[] = [
    { ...base, locale: 'ja' },
    { ...base, verified: false },
    { ...base, boothThumbnails: new Map([['booth-b', { width: 100, height: 100 }]]) },
    { ...base, boothThumbnails: new Map() },
    { ...base, customOptions: { ...base.customOptions, layout: 'oshinagaki' } },
    { ...base, customOptions: { ...base.customOptions, includeOshinagaki: false } },
    { ...base, customOptions: { ...base.customOptions, showBoothInfo: false } },
    { ...base, customOptions: { ...base.customOptions, showUnfulfilled: false } },
    { ...base, customOptions: { ...base.customOptions, showFxSummary: true } },
    { ...base, customOptions: { ...base.customOptions, fxCurrency: 'USD' } },
    { ...base, customOptions: { ...base.customOptions, fxRate: 0.051 } },
    { ...base, customOptions: { ...base.customOptions, serviceFeeJpy: 500 } },
    { ...base, customOptions: { ...base.customOptions, showFooterNote: true } },
    { ...base, customOptions: { ...base.customOptions, footerNote: '补充说明' } },
    { ...base, customOptions: { ...base.customOptions, showVerifiedStamp: false } },
  ];

  for (const variant of variants) {
    assert.notEqual(summaryInputSignature(variant), baseSig);
  }
});

// ============================================================================
// 3. UI SSR & trilingual i18n
// ============================================================================

test('M06-11: ReconciliationShareSheet / ReconciliationShareCustomizer SSR renders layout buttons, 6 switches, and FX currency selector', async () => {
  const optsMod = await import('../src/lib/reconciliation-summary-options.ts');
  const customizerMod = await server.ssrLoadModule('/src/components/ReconciliationShareCustomizer.tsx') as Record<string, unknown>;
  assert.equal(
    typeof customizerMod.ReconciliationShareCustomizer === 'function' || typeof customizerMod.default === 'function',
    true,
    'ReconciliationShareCustomizer must export a React component',
  );

  const { ReconciliationShareSheet } = await server.ssrLoadModule('/src/components/ReconciliationShareSheet.tsx') as
    typeof import('../src/components/ReconciliationShareSheet.tsx');

  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const store = new Map<string, string>();
  const fakeLocalStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
    clear: () => { store.clear(); },
    key: (index: number) => [...store.keys()][index] ?? null,
    get length() { return store.size; },
  };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: fakeLocalStorage });

  try {
    // Default options (FX disabled, footer note disabled)
    const defaultHtml = renderToStaticMarkup(createElement(ReconciliationShareSheet, {
      open: true,
      onClose: () => {},
      variant: 'desktop',
      input: input([row()]),
    }));

    const switchCount = defaultHtml.match(/role="switch"/g)?.length ?? 0;
    assert.equal(switchCount, 6, 'customizer must render exactly 6 role="switch" toggles');
    assert.match(defaultHtml, /aria-checked="true"/);
    assert.match(defaultHtml, /aria-checked="false"/);
    // Both layout options (receipt / oshinagaki) rendered
    assert.match(defaultHtml, /经典明细|明细单|receipt/i);
    assert.match(defaultHtml, /品书图文|品书|oshinagaki/i);

    // With FX and footer note enabled in persisted options
    optsMod.saveSummaryCustomOptions(
      {
        ...optsMod.createDefaultSummaryCustomOptions(),
        showFxSummary: true,
        fxCurrency: 'TWD',
        fxRate: 0.21,
        serviceFeeJpy: 500,
        showFooterNote: true,
        footerNote: '核对备注',
      },
      fakeLocalStorage,
    );

    const fxHtml = renderToStaticMarkup(createElement(ReconciliationShareSheet, {
      open: true,
      onClose: () => {},
      variant: 'desktop',
      input: input([row()]),
    }));
    assert.equal(fxHtml.match(/role="switch"/g)?.length ?? 0, 6);
    for (const currency of ['CNY', 'TWD', 'HKD', 'USD']) {
      assert.ok(fxHtml.includes(currency), `FX currency selector must include ${currency}`);
    }
    assert.match(fxHtml, /<textarea\b[^>]*maxlength="200"/i);
  } finally {
    if (previousStorage) Object.defineProperty(globalThis, 'localStorage', previousStorage);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }

  const sheetTsx = read('src/components/ReconciliationShareSheet.tsx');
  assert.match(sheetTsx, /ReconciliationShareCustomizer/);
});

test('M06-12: tasks-reconcile trilingual i18n has exact key/placeholder parity, non-empty values, and zh never uses 合言葉', async () => {
  const { tasksReconcileZh } = await import('../src/i18n/tasks-reconcile-zh.ts');
  const { tasksReconcileJa } = await import('../src/i18n/tasks-reconcile-ja.ts');
  const { tasksReconcileEn } = await import('../src/i18n/tasks-reconcile-en.ts');

  const zhKeys = Object.keys(tasksReconcileZh).sort();
  const jaKeys = Object.keys(tasksReconcileJa).sort();
  const enKeys = Object.keys(tasksReconcileEn).sort();

  assert.deepEqual(jaKeys, zhKeys, 'ja keys must exactly match zh keys');
  assert.deepEqual(enKeys, zhKeys, 'en keys must exactly match zh keys');

  const placeholdersOf = (text: string) => [...text.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map(m => m[1]).sort();

  for (const key of zhKeys as Array<keyof typeof tasksReconcileZh>) {
    const zh = tasksReconcileZh[key];
    const ja = tasksReconcileJa[key];
    const en = tasksReconcileEn[key];
    assert.equal(typeof zh === 'string' && zh.trim().length > 0, true, `zh.${key} must be non-empty`);
    assert.equal(typeof ja === 'string' && ja.trim().length > 0, true, `ja.${key} must be non-empty`);
    assert.equal(typeof en === 'string' && en.trim().length > 0, true, `en.${key} must be non-empty`);
    assert.ok(!zh.includes('合言葉'), `zh.${key} must use 暗号 and never 合言葉`);
    assert.deepEqual(placeholdersOf(ja), placeholdersOf(zh), `ja.${key} placeholders must match zh.${key}`);
    assert.deepEqual(placeholdersOf(en), placeholdersOf(zh), `en.${key} placeholders must match zh.${key}`);
  }
});

test('M06-13: blind-review regressions — decimal-safe FX, account-scoped storage, paid allocation preservation, unpriced FX, booth fee separation, hall chip hiding, hanging punctuation cap, and field confirmation guard', async () => {
  const optsMod = await import('../src/lib/reconciliation-summary-options.ts');
  const { wrapCanvasText } = await import('../src/lib/reconciliation-summary-image.ts');

  // 1. Half-cent decimal-safe rounding: 1225 * 0.0066 = 8.085 -> 8.09 (not 8.08)
  const usdBoundary = optsMod.computeSummaryFxTotals(1225, { fxCurrency: 'USD', fxRate: 0.0066, serviceFeeJpy: 0 });
  assert.equal(usdBoundary.convertedAmount, 8.09);
  assert.equal(usdBoundary.formattedConverted, '≈ 8.09 USD');

  // 2. Account-scoped persistence isolates payment notes and fees across accounts
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
  };
  optsMod.saveSummaryCustomOptions(
    { ...optsMod.createDefaultSummaryCustomOptions(), showFooterNote: true, footerNote: 'Account A Alipay', serviceFeeJpy: 800 },
    mockStorage,
    'user-a:team-1',
  );
  const loadedA = optsMod.loadSummaryCustomOptions(mockStorage, 'user-a:team-1');
  const loadedB = optsMod.loadSummaryCustomOptions(mockStorage, 'user-b:team-1');
  assert.equal(loadedA.footerNote, 'Account A Alipay');
  assert.equal(loadedA.serviceFeeJpy, 800);
  assert.equal(loadedB.footerNote, '');
  assert.equal(loadedB.serviceFeeJpy, 0);

  // 3. Hiding unfulfilled rows preserves paid pendingAllocation money & diffCount in stats
  const allocRow = row({
    key: 'alloc-1',
    boothCode: 'C-01',
    itemName: '共购品',
    actualQty: null,
    actualMinor: null,
    result: null,
    pendingAllocation: { groupKey: 'g1', candidateCount: 1, productQty: 2, productAmountMinor: 4000, productUnitMinor: 2000 },
  });
  const unavailRow = row({
    key: 'unavail-1',
    boothCode: 'C-02',
    itemName: '售罄品',
    actualQty: 0,
    actualMinor: 0,
    result: 'unavailable',
  });
  const hiddenPlan = measureSummaryImageLayout(
    input([row({ key: 'ok-1', actualMinor: 1000 }), allocRow, unavailRow], {
      customOptions: { showUnfulfilled: false },
    }),
    measure,
  );
  assert.equal(hiddenPlan.stats.totalMinor, 5000, 'must preserve paid pendingAllocation amount in totals');
  assert.equal(hiddenPlan.stats.diffCount, 1, 'must not claim zero differences when unavailable items were hidden');

  // 4. Unpriced purchases do not render ¥0 / ≈ 0.00 in FX block
  const unpricedPlan = measureSummaryImageLayout(
    input([row({ key: 'u-1', actualQty: 1, actualUnitMinor: null, actualMinor: null, result: 'purchased' })], {
      customOptions: { showFxSummary: true, fxCurrency: 'CNY', fxRate: 0.05, serviceFeeJpy: 0 },
    }),
    measure,
  );
  const unpricedTexts = allText(unpricedPlan.pages[0].ops);
  assert.ok(!unpricedTexts.some(t => t.includes('≈ 0.00')), 'must suppress ¥0 ≈ 0.00 when all purchases are unpriced');
  assert.ok(unpricedTexts.some(t => t.includes('未计价')), 'must display unpriced caveat in FX block');

  // 5. FX block separates booth fee from goods subtotal
  const feePlan = measureSummaryImageLayout(
    input([
      row({ key: 'g-1', actualMinor: 1000 }),
      row({ key: 'e-1', kind: 'expense', itemName: '摊位费', plannedQty: null, actualQty: null, actualMinor: 500, result: null }),
    ], {
      customOptions: { showFxSummary: true, fxCurrency: 'CNY', fxRate: 0.05, serviceFeeJpy: 200 },
    }),
    measure,
  );
  const feeTexts = allText(feePlan.pages[0].ops);
  assert.ok(feeTexts.includes('¥1,000'), 'FX goods subtotal must match productMinor (¥1,000)');
  assert.ok(feeTexts.includes('¥500'), 'FX block must show booth fee separately (¥500)');
  assert.ok(feeTexts.includes('¥1,700'), 'FX total due must equal goods + booth fee + service fee (¥1,700)');

  // 6. Hiding booth info also hides hall filter chip
  const noBoothPlan = measureSummaryImageLayout(
    input([row()], {
      scopeChips: [
        { key: 'customer', label: '客户：佐藤' },
        { key: 'hall', label: '展厅：东1厅' },
      ],
      customOptions: { showBoothInfo: false },
    }),
    measure,
  );
  const noBoothTexts = allText(noBoothPlan.pages[0].ops);
  assert.ok(noBoothTexts.some(t => t.includes('客户：佐藤')));
  assert.ok(!noBoothTexts.some(t => t.includes('展厅：东1厅')), 'hall scope chip must hide when showBoothInfo is false');

  // 7. Long NO_LINE_START punctuation runs wrap cleanly instead of overflowing width
  const longRun = wrapCanvasText('ー'.repeat(80), 100, s => measure(s, '500 10px x'), 6);
  assert.ok(longRun.length >= 2, 'long full-width punctuation run must wrap onto multiple lines');
  assert.ok(longRun.every(line => measure(line, '500 10px x') <= 115), 'wrapped punctuation lines must stay bounded');

  // 8. Field comparison export does not auto-confirm purchases before reconciliation
  const fieldComparisonTsx = read('src/components/live-field/fieldComparison.tsx');
  assert.match(fieldComparisonTsx, /confirmed:\s*false\b/);
  // 9. Share sheet gates export on !loadingThumbnails and uses scoped storage
  const shareSheetTsx = read('src/components/ReconciliationShareSheet.tsx');
  assert.match(shareSheetTsx, /!loadingThumbnails/);
  assert.match(shareSheetTsx, /optionsScopeKey/);
});
