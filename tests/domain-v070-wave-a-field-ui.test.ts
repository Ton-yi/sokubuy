import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import type { CloudDemandTask } from '../src/lib/cloud-demand.ts';
import type { BoothProductEdit } from '../src/lib/field-booth-purchase.ts';
import {
  initialBoothPurchaseInput,
  type BoothPurchaseInput,
} from '../src/lib/field-booth-purchase-draft.ts';
import {
  fieldBoothProductGroups,
  groupFieldBoothTodos,
} from '../src/lib/field-booth-todos.ts';
import type { FieldTaskState } from '../src/lib/field-operations.ts';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function makeTask(index: number, overrides: Partial<CloudDemandTask> = {}): CloudDemandTask {
  return {
    taskId: `task-${index}`,
    requestId: `req-${index}`,
    eventMapId: 'map-1',
    eventBoothId: 'booth-1',
    eventDay: '2026-12-30',
    boothCode: 'A-01a',
    boothName: '月见堂',
    venueName: '东展馆',
    hallName: '东1厅',
    customerRef: `C-${index}`,
    customerName: `客户${index}`,
    itemName: `新刊套组 ${index}`,
    quantityRequested: 2,
    unitLabel: '册',
    referenceUnitPriceMinor: 500,
    maxUnitPriceMinor: null,
    priority: 'normal',
    note: null,
    boothCustomerNote: null,
    boothURL: null,
    executionStatus: 'assigned',
    resultStatus: 'not_recorded',
    ...overrides,
  };
}

function makeStates(rows: readonly CloudDemandTask[]): Map<string, FieldTaskState> {
  return new Map(
    rows.map(row => [
      row.taskId,
      {
        taskId: row.taskId,
        version: '1',
        executionStatus: 'assigned',
        resultStatus: 'not_recorded',
        provisional: null,
        purchase: null,
      },
    ]),
  );
}

const dummyScope = {
  client: {} as never,
  teamId: 'team-1',
  eventId: 'event-1',
  userId: 'user-1',
};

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
// 1. Pure logic: field-booth-dense-filter.ts
// ============================================================================

test('M05-1: dense booth filter threshold & compact-stop visibility', async () => {
  const mod = await import('../src/lib/field-booth-dense-filter.ts');

  assert.equal(mod.FIELD_BOOTH_DENSE_ITEMS_THRESHOLD, 6);
  assert.equal(mod.shouldShowDenseProductFilter(0, false), false);
  assert.equal(mod.shouldShowDenseProductFilter(5, false), false);
  assert.equal(mod.shouldShowDenseProductFilter(6, false), true);
  assert.equal(mod.shouldShowDenseProductFilter(12, false), true);
  // Low / compact stop MUST hide the dense filter bar even for dense booths
  assert.equal(mod.shouldShowDenseProductFilter(6, true), false);
  assert.equal(mod.shouldShowDenseProductFilter(20, true), false);
});

test('M05-2: dense filter anti-misclick invariant keeps restored rows visible until switching back to all', async () => {
  const mod = await import('../src/lib/field-booth-dense-filter.ts');

  const items = [
    { key: 'k1', label: 'A' },
    { key: 'k2', label: 'B' },
    { key: 'k3', label: 'C' },
    { key: 'k4', label: 'D' },
    { key: 'k5', label: 'E' },
    { key: 'k6', label: 'F' },
  ];

  const snapList1 = [
    { key: 'k1', isRecorded: false, isChanged: false },
    { key: 'k2', isRecorded: true, isChanged: true },
    { key: 'k3', isRecorded: false, isChanged: false },
    { key: 'k4', isRecorded: true, isChanged: true },
    { key: 'k5', isRecorded: false, isChanged: false },
    { key: 'k6', isRecorded: false, isChanged: false },
  ];
  const snapMap1 = new Map(snapList1.map(s => [s.key, s]));

  // Mode 'all' (keptKeys === null) shows every item in original order
  assert.deepEqual(
    mod.selectVisibleDenseProducts(items, snapMap1, null).map(i => i.key),
    ['k1', 'k2', 'k3', 'k4', 'k5', 'k6'],
  );

  // Switch to 'changed' -> captures changed keys ['k2', 'k4']
  const kept = mod.toggleDenseProductFilter(null, snapList1, 'changed');
  assert.deepEqual(kept, ['k2', 'k4']);
  assert.deepEqual(
    mod.selectVisibleDenseProducts(items, snapMap1, kept).map(i => i.key),
    ['k2', 'k4'],
  );

  // Anti-misclick red-line: operator steps k2 back to full (isChanged -> false)
  // AND simultaneously edits k5 so k5 becomes newly changed (isChanged -> true).
  // k2 MUST STAY visible (no sudden disappearance causing misclicks) and k5 MUST appear!
  const snapList2 = snapList1.map(s =>
    s.key === 'k2'
      ? { ...s, isChanged: false }
      : s.key === 'k5'
        ? { ...s, isRecorded: true, isChanged: true }
        : s,
  );
  const snapMap2 = new Map(snapList2.map(s => [s.key, s]));
  assert.deepEqual(
    mod.selectVisibleDenseProducts(items, snapMap2, kept).map(i => i.key),
    ['k2', 'k4', 'k5'],
  );

  // Even if ALL kept rows are restored to full, kept rows stay visible until user returns to 'all'
  const snapListAllFull = snapList1.map(s => ({ ...s, isChanged: false }));
  const snapMapAllFull = new Map(snapListAllFull.map(s => [s.key, s]));
  assert.deepEqual(
    mod.selectVisibleDenseProducts(items, snapMapAllFull, kept).map(i => i.key),
    ['k2', 'k4'],
  );

  // Switching back to 'all' clears keptKeys -> null and shows all 6 rows
  const cleared = mod.toggleDenseProductFilter(kept, snapListAllFull, 'all');
  assert.equal(cleared, null);
  assert.deepEqual(
    mod.selectVisibleDenseProducts(items, snapMapAllFull, cleared).map(i => i.key),
    ['k1', 'k2', 'k3', 'k4', 'k5', 'k6'],
  );

  // Switching to 'changed' when zero items are changed yields empty kept list -> []
  const emptyKept = mod.toggleDenseProductFilter(null, snapListAllFull, 'changed');
  assert.deepEqual(emptyKept, []);
  assert.deepEqual(mod.selectVisibleDenseProducts(items, snapMapAllFull, emptyKept), []);
});

test('M05-3: boothAutoProductTotalInput & canResetManualBoothAmount edge cases', async () => {
  const mod = await import('../src/lib/field-booth-dense-filter.ts');

  const rows = [
    makeTask(1, { quantityRequested: 2, referenceUnitPriceMinor: 500 }),
    makeTask(2, { quantityRequested: 3, referenceUnitPriceMinor: 1000 }),
  ];
  const products = fieldBoothProductGroups(rows);
  const states = makeStates(rows);
  const versions = Object.fromEntries(rows.map(r => [r.taskId, '1']));
  const base = initialBoothPurchaseInput(rows, products, states, versions);

  // Auto product total ignores manual override and computes 2*500 + 3*1000 = 4000
  const manualInput: BoothPurchaseInput = {
    ...base,
    amountSource: 'manual',
    amount: '3500',
  };
  const autoTotal = mod.boothAutoProductTotalInput(manualInput, products);
  assert.equal(autoTotal, '4000');

  // Productless booth -> auto total is '' and reset is NEVER offered
  const productlessRow = makeTask(9, { itemName: '', referenceUnitPriceMinor: null });
  const productlessGroups = fieldBoothProductGroups([productlessRow]);
  assert.equal(mod.boothAutoProductTotalInput(manualInput, productlessGroups), '');
  assert.equal(mod.canResetManualBoothAmount({ amount: '3500', amountSource: 'manual' }, '4000', true), false);

  // amountSource === 'products' -> reset is false
  assert.equal(mod.canResetManualBoothAmount({ amount: '3500', amountSource: 'products' }, '4000', false), false);
  assert.equal(mod.canResetManualBoothAmount({ amount: '', amountSource: undefined }, '4000', false), false);

  // Empty auto total (e.g. unpriced product) -> reset is false
  assert.equal(mod.canResetManualBoothAmount({ amount: '3500', amountSource: 'manual' }, '', false), false);

  // Manual amount equals auto total (including whitespace) -> reset is false
  assert.equal(mod.canResetManualBoothAmount({ amount: '4000', amountSource: 'manual' }, '4000', false), false);
  assert.equal(mod.canResetManualBoothAmount({ amount: ' 4000 ', amountSource: 'manual' }, '4000', false), false);

  // Manual amount diverges from non-empty auto total on named-product booth -> reset is true
  assert.equal(mod.canResetManualBoothAmount({ amount: '3500', amountSource: 'manual' }, '4000', false), true);
  // Legacy draft with undefined amountSource and non-empty divergent manual amount -> true
  assert.equal(mod.canResetManualBoothAmount({ amount: '3500', amountSource: undefined }, '4000', false), true);
});

// ============================================================================
// 2. Component SSR & DOM hooks: FieldBoothProducts
// ============================================================================

test('M05-4: FieldBoothProducts SSR renders dense filter >=6 non-compact, hides <6 or compact, marks data-out, preserves lift hooks', async () => {
  const { FieldBoothProducts } = await server.ssrLoadModule('/src/components/FieldBoothDetailSections.tsx') as
    typeof import('../src/components/FieldBoothDetailSections.tsx');

  // 5 items, non-compact -> NO dense filter bar
  const fiveRows = Array.from({ length: 5 }, (_, i) => makeTask(i + 1));
  const fiveStates = makeStates(fiveRows);
  const htmlFive = renderToStaticMarkup(createElement(FieldBoothProducts, {
    rows: fiveRows,
    scope: dummyScope,
    states: fiveStates,
    compact: false,
    onEdit: () => {},
  }));
  assert.doesNotMatch(htmlFive, /class="[^"]*\bbooth-products-filter\b/);

  // 6 items, non-compact -> dense filter bar visible + product count in first <th>
  const sixRows = Array.from({ length: 6 }, (_, i) => makeTask(i + 1));
  const sixStates = makeStates(sixRows);
  const sixProducts = fieldBoothProductGroups(sixRows);
  const edits = new Map<string, BoothProductEdit>([
    [sixProducts[0].key, { key: sixProducts[0].key, quantity: 0, quantityRevision: 'r1' }],
    [sixProducts[1].key, { key: sixProducts[1].key, quantity: 1, quantityRevision: 'r2' }],
  ]);
  const htmlSix = renderToStaticMarkup(createElement(FieldBoothProducts, {
    rows: sixRows,
    scope: dummyScope,
    states: sixStates,
    edits,
    compact: false,
    onEdit: () => {},
  }));
  assert.match(htmlSix, /class="[^"]*\bbooth-products-filter\b/);
  assert.match(htmlSix, /aria-pressed="true"/);
  assert.match(htmlSix, /aria-pressed="false"/);
  assert.match(htmlSix, /<small class="booth-products-count">6<\/small>/);

  // 0-quantity row MUST have data-out="true"; non-zero row MUST NOT
  const trMatches = [...htmlSix.matchAll(/<tr\b[^>]*>/g)].map(m => m[0]);
  const dataOutRows = trMatches.filter(tag => /data-out="true"/.test(tag));
  assert.equal(dataOutRows.length, 1, 'exactly one 0-qty row should be marked data-out="true"');

  // Preserve liftBoothProducts DOM hooks
  assert.match(htmlSix, /<section[^>]*class="[^"]*\bbooth-detail-products\b[^"]*"[^>]*data-editable="true"/);
  assert.match(htmlSix, /class="booth-product-list"[^>]*data-product-rows="3"/);
  assert.match(htmlSix, /data-summary-product-key=/);
  assert.match(htmlSix, /<td class="booth-product-price"><button[^>]*class="booth-product-value"/);
  assert.match(htmlSix, /<td class="booth-product-quantity">[\s\S]*?<button[^>]*class="booth-product-value"/);

  // 6 items, compact=true -> dense filter bar MUST be hidden
  const htmlSixCompact = renderToStaticMarkup(createElement(FieldBoothProducts, {
    rows: sixRows,
    scope: dummyScope,
    states: sixStates,
    edits,
    compact: true,
    onEdit: () => {},
  }));
  assert.doesNotMatch(htmlSixCompact, /class="[^"]*\bbooth-products-filter\b/);

  // Source wiring check for booth-change reset & empty filtered state row
  const sectionsTsx = read('src/components/FieldBoothDetailSections.tsx');
  assert.match(sectionsTsx, /shouldShowDenseProductFilter/);
  assert.match(sectionsTsx, /toggleDenseProductFilter/);
  assert.match(sectionsTsx, /selectVisibleDenseProducts/);
  assert.match(sectionsTsx, /booth-products-allset/);
});

// ============================================================================
// 3. Component SSR & invariants: FieldBoothPurchaseEditor
// ============================================================================

test('M05-5: FieldBoothPurchaseEditor SSR renders data-outcome, note camera/photo count, sibling amount reset, and nextOutcome cycle', async () => {
  const { default: Editor } = await server.ssrLoadModule('/src/components/FieldBoothPurchaseEditor.tsx') as
    typeof import('../src/components/FieldBoothPurchaseEditor.tsx');

  const rows = [makeTask(1, { quantityRequested: 2, referenceUnitPriceMinor: 500 })];
  const [group] = groupFieldBoothTodos(rows);
  const products = fieldBoothProductGroups(rows);
  const states = makeStates(rows);

  // Verify data-outcome on .booth-purchase-summary and .booth-purchase-confirm for all 3 outcomes
  for (const outcome of ['purchased', 'partial', 'unavailable'] as const) {
    const html = renderToStaticMarkup(createElement(Editor, {
      group,
      states,
      storageKey: `draft-${outcome}`,
      canEdit: true,
      productEditsReady: true,
      onSave: async () => true,
      restoredDraft: {
        outcome,
        amountMinor: outcome === 'unavailable' ? 0 : 1000,
        amountSource: 'products',
        note: '',
        images: [],
        products: [{ key: products[0].key, quantity: outcome === 'unavailable' ? 0 : outcome === 'partial' ? 1 : 2, actualUnitPriceMinor: 500 }],
      },
    }));
    assert.match(html, new RegExp(`<div[^>]*class="[^"]*\\bbooth-purchase-summary\\b[^"]*"[^>]*data-outcome="${outcome}"`), `summary data-outcome=${outcome}`);
    assert.match(html, new RegExp(`<button[^>]*class="[^"]*\\bbooth-purchase-confirm\\b[^"]*"[^>]*data-outcome="${outcome}"`), `confirm data-outcome=${outcome}`);
    // Camera icon always rendered inside note entry
    assert.match(html, /class="[^"]*\bbooth-purchase-note-icon\b/);
    // No photo count badge when images is empty
    assert.doesNotMatch(html, /booth-purchase-photo-count/);
    // No nested <button> inside <button> anywhere
    assert.doesNotMatch(html, /<button\b(?:(?!<\/button>).)*<button\b/s, 'must never nest <button> inside <button>');
  }

  // With note text and 2 draft images -> data-filled="true" and photo count badge = 2
  const img1 = new File(['a'], 'a.jpg', { type: 'image/jpeg' });
  const img2 = new File(['b'], 'b.jpg', { type: 'image/jpeg' });
  const htmlWithMedia = renderToStaticMarkup(createElement(Editor, {
    group,
    states,
    storageKey: 'draft-media',
    canEdit: true,
    productEditsReady: true,
    onSave: async () => true,
    restoredDraft: {
      outcome: 'partial',
      amountMinor: 1800,
      amountSource: 'manual',
      note: '特典限购一份',
      images: [
        { id: 'p1', file: img1 },
        { id: 'p2', file: img2 },
      ],
      products: [{ key: products[0].key, quantity: 1, actualUnitPriceMinor: 500 }],
    },
  }));
  assert.match(htmlWithMedia, /class="[^"]*\bbooth-purchase-note-entry\b[^"]*"[^>]*data-filled="true"|data-filled="true"[^>]*class="[^"]*\bbooth-purchase-note-entry\b/);
  assert.match(htmlWithMedia, /<b class="booth-purchase-photo-count">2<\/b>/);
  assert.match(htmlWithMedia, /class="[^"]*\bbooth-purchase-amount-wrap\b/);
  assert.doesNotMatch(htmlWithMedia, /<button\b(?:(?!<\/button>).)*<button\b/s, 'must never nest <button> inside <button>');

  // Source wiring invariants on FieldBoothPurchaseEditor.tsx
  const editorTsx = read('src/components/FieldBoothPurchaseEditor.tsx');
  assert.match(
    editorTsx,
    /nextOutcome\s*:\s*Record<Outcome,\s*Outcome>\s*=\s*\{\s*unavailable:\s*'partial',\s*partial:\s*'purchased',\s*purchased:\s*'unavailable'\s*\}/,
    'must preserve nextOutcome cycle: unavailable -> partial -> purchased -> unavailable',
  );
  assert.match(editorTsx, /boothAutoProductTotalInput/);
  assert.match(editorTsx, /canResetManualBoothAmount/);
  assert.match(editorTsx, /className="booth-purchase-amount-wrap"/);
  assert.match(editorTsx, /className="booth-purchase-amount-reset"/);
  // Confirm button helper applies data-outcome to all confirm button instances (summary, route portal, dialog dock)
  assert.match(editorTsx, /renderConfirmButton[\s\S]*?data-outcome=\{input\.outcome\}/);
  // Verify amount-entry button closes BEFORE sibling amount-reset button inside amount-wrap
  const wrapBlock = editorTsx.match(/className="booth-purchase-amount-wrap"[\s\S]*?<\/div>/)?.[0] ?? '';
  assert.ok(wrapBlock.length > 0, 'booth-purchase-amount-wrap block must exist');
  const entryCloseIdx = wrapBlock.indexOf('</button>');
  const resetIdx = wrapBlock.indexOf('booth-purchase-amount-reset');
  assert.ok(entryCloseIdx > 0 && resetIdx > entryCloseIdx, 'booth-purchase-amount-reset MUST be a sibling after closing booth-purchase-amount-entry </button>');
});

// ============================================================================
// 4. CSS red-line invariants (A2 no sticky, low-stop 142px formula)
// ============================================================================

test('M05-6: CSS red-lines — no sticky on .booth-purchase-summary (A2) and preserve 142px low-stop variables & --map-header-t', () => {
  const editorCss = stripCssComments(read('src/components/field-booth-purchase-editor.css'));
  const sheetCss = stripCssComments(read('src/components/field-detail-sheet.css'));

  // A2 RED-LINE: .booth-purchase-summary MUST NOT use position: sticky
  for (const css of [editorCss, sheetCss]) {
    const summaryBlocks = [...css.matchAll(/([^{}]*\.booth-purchase-summary[^{}]*)\{([^}]*)\}/g)];
    for (const [, selector, body] of summaryBlocks) {
      assert.doesNotMatch(
        body,
        /\bposition\s*:\s*sticky\b/i,
        `User decision A2 forbids position: sticky on ${selector.trim()}`,
      );
    }
  }

  // Required new styling hooks exist in field-booth-purchase-editor.css
  assert.match(editorCss, /\.booth-purchase-summary\[data-outcome/);
  assert.match(editorCss, /\.booth-purchase-confirm\[data-outcome/);
  assert.match(editorCss, /\.booth-purchase-amount-wrap\b/);
  assert.match(editorCss, /\.booth-purchase-amount-reset\b/);
  assert.match(editorCss, /\.booth-purchase-note-icon\b/);
  assert.match(editorCss, /\.booth-purchase-photo-count\b/);

  // field-detail-sheet.css preserves 142px low-stop formula & --map-header-t interpolation
  assert.match(sheetCss, /--map-compact-header\s*:\s*38px\b/);
  assert.match(sheetCss, /--map-compact-action\s*:\s*34px\b/);
  assert.match(sheetCss, /--map-header-t\s*:\s*1\b/);
  assert.match(sheetCss, /--map-header-t\s*:\s*0\b/);
  assert.match(sheetCss, /var\(--map-header-t\b/);
});

// ============================================================================
// 5. Trilingual i18n completeness (field-deep-booth zh / ja / en)
// ============================================================================

test('M05-7: field-deep-booth trilingual i18n has exact key/placeholder parity, non-empty values, and zh never uses 合言葉', async () => {
  const { fieldDeepBoothZh } = await import('../src/i18n/field-deep-booth-zh.ts');
  const { fieldDeepBoothJa } = await import('../src/i18n/field-deep-booth-ja.ts');
  const { fieldDeepBoothEn } = await import('../src/i18n/field-deep-booth-en.ts');

  const zhKeys = Object.keys(fieldDeepBoothZh).sort();
  const jaKeys = Object.keys(fieldDeepBoothJa).sort();
  const enKeys = Object.keys(fieldDeepBoothEn).sort();

  assert.deepEqual(jaKeys, zhKeys, 'ja keys must exactly match zh keys');
  assert.deepEqual(enKeys, zhKeys, 'en keys must exactly match zh keys');

  const placeholdersOf = (text: string) => [...text.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map(m => m[1]).sort();

  for (const key of zhKeys as Array<keyof typeof fieldDeepBoothZh>) {
    const zh = fieldDeepBoothZh[key];
    const ja = fieldDeepBoothJa[key];
    const en = fieldDeepBoothEn[key];
    assert.equal(typeof zh === 'string' && zh.trim().length > 0, true, `zh.${key} must be non-empty`);
    assert.equal(typeof ja === 'string' && ja.trim().length > 0, true, `ja.${key} must be non-empty`);
    assert.equal(typeof en === 'string' && en.trim().length > 0, true, `en.${key} must be non-empty`);
    assert.ok(!zh.includes('合言葉'), `zh.${key} must use 暗号 and never 合言葉`);
    assert.deepEqual(placeholdersOf(ja), placeholdersOf(zh), `ja.${key} placeholders must match zh.${key}`);
    assert.deepEqual(placeholdersOf(en), placeholdersOf(zh), `en.${key} placeholders must match zh.${key}`);
  }
});
