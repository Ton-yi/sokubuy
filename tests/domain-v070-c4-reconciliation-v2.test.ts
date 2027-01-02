import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import type { ReconciliationLine } from '../src/lib/field-reconciliation.ts';
import {
  DEFAULT_RECONCILIATION_V2_KPI_SLOTS,
  DEFAULT_TASKS_V2_KPI_SLOTS,
  addKpiSlot,
  buildClientReconciliationDeck,
  buildPortalUrlMapByCustomerKey,
  clampAllocationStep,
  classifyReconciliationLineGap,
  cycleCustomKpiSlot,
  evaluateAllocationProduct,
  isKpiPanelPrefsCustomized,
  kpiPanelPrefsStorageKey,
  kpiSlotsStorageKey,
  readCustomKpiSlots,
  readKpiPanelPrefs,
  removeKpiSlot,
  reorderKpiSlots,
  replaceKpiSlotInList,
  setCustomKpiSlot,
  summarizeReconciliationV2Kpis,
  writeCustomKpiSlots,
  writeKpiPanelPrefs,
  type StorageLike,
} from '../src/lib/reconciliation-workbench-v2.ts';
import { summarizeReconciliationItems, reconciliationGroupItemFromLedgerLine } from '../src/lib/reconciliation-grouped-view.ts';
import { comparisonCustomerKey } from '../src/lib/comparison-filters.ts';

function memoryStorage(): StorageLike {
  const store = new Map<string, string>();
  return {
    getItem: key => store.get(key) ?? null,
    setItem: (key, value) => { store.set(key, value); },
    removeItem: key => { store.delete(key); },
  };
}

function makeLine(overrides: Partial<ReconciliationLine> = {}): ReconciliationLine {
  return {
    requestId: 'req-1',
    taskId: 'task-1',
    boothId: 'booth-1',
    boothCode: '東A-12a',
    eventDay: '2026-12-30',
    dayNumber: 1,
    venueName: '東京ビッグサイト',
    hallName: '東1-3',
    itemName: '新刊セット',
    unitLabel: '份',
    quantityRequested: 2,
    referencePriceMinor: 1500,
    plannedMinor: '3000',
    correctionMinor: null,
    actualMinor: '3000',
    quantity: 2,
    unitPriceMinor: 1500,
    resultStatus: 'purchased',
    note: null,
    customerName: '小林',
    customerRef: null,
    customerSource: null,
    purchaseId: 'p-1',
    buyerId: 'u-buyer',
    buyerName: '花子',
    boughtAt: '2026-12-30T02:00:00Z',
    recorderId: 'u-rec',
    recorderName: '司',
    reconciledAt: '2026-12-30T03:00:00Z',
    reviewRevision: '1',
    proposal: null,
    ...overrides,
  };
}

test('customizable KPI slots persist per account and surface, reject corrupt JSON, and keep all 4 slots distinct', () => {
  const storage = memoryStorage();
  assert.deepEqual(readCustomKpiSlots(storage, 'u-1', 'reconciliation'), [...DEFAULT_RECONCILIATION_V2_KPI_SLOTS]);
  assert.deepEqual(readCustomKpiSlots(storage, 'u-1', 'tasks'), [...DEFAULT_TASKS_V2_KPI_SLOTS]);

  // Swap slot 0 to 'planned' and persist for u-1; u-2 must stay independent
  const next = setCustomKpiSlot(DEFAULT_RECONCILIATION_V2_KPI_SLOTS, 0, 'planned', 'reconciliation');
  assert.equal(next[0], 'planned');
  assert.equal(new Set(next).size, 4);
  assert.equal(writeCustomKpiSlots(storage, 'u-1', 'reconciliation', next), true);
  assert.deepEqual(readCustomKpiSlots(storage, 'u-1', 'reconciliation'), next);
  assert.deepEqual(readCustomKpiSlots(storage, 'u-2', 'reconciliation'), [...DEFAULT_RECONCILIATION_V2_KPI_SLOTS]);

  // Swapping to a key already in slot 2 exchanges them cleanly instead of duplicating
  const swapped = setCustomKpiSlot(next, 0, next[2]!, 'reconciliation');
  assert.equal(swapped[0], next[2]);
  assert.equal(swapped[2], next[0]);
  assert.equal(new Set(swapped).size, 4);

  // Cycling never duplicates another slot
  const cycled = cycleCustomKpiSlot(DEFAULT_TASKS_V2_KPI_SLOTS, 1, 'tasks');
  assert.notEqual(cycled[1], DEFAULT_TASKS_V2_KPI_SLOTS[1]);
  assert.equal(new Set(cycled).size, 4);

  // Corrupt JSON or unknown keys fall back safely without throwing
  storage.setItem(kpiSlotsStorageKey('u-1', 'reconciliation'), '{bad-json');
  assert.deepEqual(readCustomKpiSlots(storage, 'u-1', 'reconciliation'), [...DEFAULT_RECONCILIATION_V2_KPI_SLOTS]);
  storage.setItem(kpiSlotsStorageKey('u-1', 'tasks'), JSON.stringify(['bogus', 'covered_booths', 'covered_booths', null]));
  const repaired = readCustomKpiSlots(storage, 'u-1', 'tasks');
  assert.equal(repaired.length, 4);
  assert.equal(new Set(repaired).size, 4);
});

test('v2 KPI panel preferences support variable 0..4 active slots, drag reorder, toggle, collapse, and v1 migration', () => {
  const storage = memoryStorage();
  // Inherits legacy v1 4-slot storage seamlessly when v2 key does not exist yet
  writeCustomKpiSlots(storage, 'u-legacy', 'reconciliation', ['planned', 'actual', 'delta', 'copies']);
  const migrated = readKpiPanelPrefs(storage, 'u-legacy', 'reconciliation');
  assert.deepEqual(migrated, { slots: ['planned', 'actual', 'delta', 'copies'], collapsed: false });

  // Reorder moves slot cleanly without mutating original
  const reordered = reorderKpiSlots(migrated.slots, 0, 2);
  assert.deepEqual(reordered, ['actual', 'delta', 'planned', 'copies']);

  // Removing individual metrics works down to 0 slots; adding respects cap=4 & uniqueness
  const removed = removeKpiSlot(reordered, 'delta');
  assert.deepEqual(removed, ['actual', 'planned', 'copies']);
  const replaced = replaceKpiSlotInList(removed, 1, 'copies', 'reconciliation');
  assert.deepEqual(replaced, ['actual', 'copies', 'planned']);
  const added = addKpiSlot(replaced, 'pending', 'reconciliation');
  assert.deepEqual(added, ['actual', 'copies', 'planned', 'pending']);
  assert.equal(addKpiSlot(added, 'delta', 'reconciliation').length, 4);

  // Persists collapsed=true and empty slots=[] cleanly per account
  assert.equal(writeKpiPanelPrefs(storage, 'u-3', 'reconciliation', { slots: [], collapsed: true }), true);
  assert.deepEqual(readKpiPanelPrefs(storage, 'u-3', 'reconciliation'), { slots: [], collapsed: true });
  assert.equal(isKpiPanelPrefsCustomized({ slots: [], collapsed: true }, 'reconciliation'), true);
  assert.equal(
    isKpiPanelPrefsCustomized({ slots: [...DEFAULT_RECONCILIATION_V2_KPI_SLOTS], collapsed: false }, 'reconciliation'),
    false,
  );
  storage.setItem(kpiPanelPrefsStorageKey('u-3', 'reconciliation'), '{corrupt');
  assert.deepEqual(readKpiPanelPrefs(storage, 'u-3', 'reconciliation'), {
    slots: [...DEFAULT_RECONCILIATION_V2_KPI_SLOTS],
    collapsed: false,
  });
});

test('clampAllocationStep enforces zero floor, per-client demand cap, and bought-quantity total cap', () => {
  const requests = [
    { taskId: 't1', customerName: '小林', requested: 2 },
    { taskId: 't2', customerName: '阿晴', requested: 2 },
  ];
  // Bought 3 total across two clients wanting 2 each
  let assigned: Record<string, number> = { t1: 0, t2: 0 };

  // Cannot decrement below 0
  const neg = clampAllocationStep({ boughtQty: 3, requests, assignedByTaskId: assigned }, 't1', -1);
  assert.equal(neg.nextQty, 0);
  assert.equal(neg.changed, false);

  // Step t1 up to 2 (its demand cap), 3rd increment blocked by client demand cap
  assigned = clampAllocationStep({ boughtQty: 3, requests, assignedByTaskId: assigned }, 't1', 1).assignedByTaskId;
  assigned = clampAllocationStep({ boughtQty: 3, requests, assignedByTaskId: assigned }, 't1', 1).assignedByTaskId;
  const overDemand = clampAllocationStep({ boughtQty: 3, requests, assignedByTaskId: assigned }, 't1', 1);
  assert.equal(overDemand.nextQty, 2);
  assert.equal(overDemand.changed, false);
  assert.equal(overDemand.unallocatedRemaining, 1);

  // Step t2 up by 1 -> reaches total boughtQty (3); 2nd increment blocked by total bought cap even though t2 asked for 2!
  const stepT2 = clampAllocationStep({ boughtQty: 3, requests, assignedByTaskId: assigned }, 't2', 1);
  assert.equal(stepT2.nextQty, 1);
  assert.equal(stepT2.unallocatedRemaining, 0);
  const overBought = clampAllocationStep({ boughtQty: 3, requests, assignedByTaskId: stepT2.assignedByTaskId }, 't2', 1);
  assert.equal(overBought.nextQty, 1);
  assert.equal(overBought.changed, false);

  const evalSettled = evaluateAllocationProduct({ boughtQty: 3, requests, assignedByTaskId: stepT2.assignedByTaskId });
  assert.equal(evalSettled.settled, true);
  assert.equal(evalSettled.unallocatedRemaining, 0);
  assert.equal(evalSettled.requests[1]!.canIncrement, false);
  assert.equal(evalSettled.requests[1]!.canDecrement, true);
});

test('classifyReconciliationLineGap separates short, pending_allocation, floor_unhandled, and fulfilled accurately', () => {
  assert.deepEqual(classifyReconciliationLineGap(makeLine({ quantityRequested: 2, quantity: 2 })), {
    reason: 'none', missingQty: 0, fulfilledQty: 2, requestedQty: 2,
  });
  assert.deepEqual(classifyReconciliationLineGap(makeLine({ quantityRequested: 3, quantity: 1, resultStatus: 'partial' })), {
    reason: 'short', missingQty: 2, fulfilledQty: 1, requestedQty: 3,
  });
  assert.deepEqual(classifyReconciliationLineGap(makeLine({
    quantityRequested: 2,
    quantity: null,
    purchaseId: null,
    actualMinor: null,
  })), {
    reason: 'floor_unhandled', missingQty: 2, fulfilledQty: 0, requestedQty: 2,
  });
  assert.deepEqual(classifyReconciliationLineGap(makeLine({
    quantityRequested: 2,
    quantity: null,
    boothPricing: {
      receiptId: 'r1',
      productKey: 'k1',
      pendingRequestCount: 2,
      amountSource: 'products',
      referenceUnitPriceMinor: 1500,
      actualUnitPriceMinor: 1500,
      productQuantity: 1,
      productAmountMinor: 1500,
      receiptAmountMinor: 1500,
      pendingAllocation: true,
    },
  })), {
    reason: 'pending_allocation', missingQty: 2, fulfilledQty: 0, requestedQty: 2,
  });
});

test('buildClientReconciliationDeck links InkStamp verification, shortage breakdown, and active skby.app #p/ URLs', () => {
  const token = 'a'.repeat(64);
  const portalMap = buildPortalUrlMapByCustomerKey([
    {
      customerId: 'c1',
      customerName: '小林',
      sourceSystem: 'manual',
      taskCount: 1,
      recordedCount: 1,
      activeLink: {
        linkId: 'l1',
        customerId: 'c1',
        customerName: '小林',
        accessMode: 'read_only',
        status: 'active',
        token,
        tokenHint: 'aaaa',
        expiresAt: null,
        revokedAt: null,
        createdAt: '2026-12-30T00:00:00Z',
        updatedAt: '2026-12-30T00:00:00Z',
        lastAccessedAt: null,
        lastEditedAt: null,
        revision: 1,
        fieldPolicyOverride: null,
        effectiveFieldPolicy: { allowAdd: false, allowRemove: false, referenceUnitPriceMinor: 'optional', maxUnitPriceMinor: 'hidden', note: 'optional', priority: 'optional' },
        noticeOverride: null,
        effectiveNotice: null,
        allowRealtimeImportOverride: null,
        effectiveAllowRealtimeImport: false,
        cutoffLocked: false,
        effectiveCutoffLocked: false,
        showProductQuickPresets: false,
        effectiveShowProductQuickPresets: false,
        chatPermissions: [],
      },
    },
  ], 'https://skby.app', '/');

  const lines: ReconciliationLine[] = [
    makeLine({ requestId: 'r1', customerName: '小林', quantityRequested: 2, quantity: 2, actualMinor: '3000', recorderId: 'u-rec' }),
    makeLine({ requestId: 'r2', customerName: '阿晴', quantityRequested: 2, quantity: 1, actualMinor: '1500', resultStatus: 'partial', recorderId: null }),
    makeLine({ requestId: 'r3', customerName: '阿晴', quantityRequested: 1, quantity: null, purchaseId: null, actualMinor: null, recorderId: null }),
  ];

  const deck = buildClientReconciliationDeck({
    lines,
    formalForDay: () => undefined,
    portalUrlByCustomerKey: portalMap,
  });
  assert.equal(deck.length, 2);

  const lin = deck.find(c => c.customerName === '小林')!;
  assert.equal(lin.verified, true);
  assert.equal(lin.shortageQty, 0);
  assert.equal(lin.portalUrl, `https://skby.app/#p/${Buffer.from(token, 'hex').toString('base64url')}`);

  const qing = deck.find(c => c.customerName === '阿晴')!;
  assert.equal(qing.verified, false);
  assert.equal(qing.gaps.short, 1);
  assert.equal(qing.gaps.floor_unhandled, 1);
  assert.equal(qing.portalUrl, null);

  const overview = summarizeReconciliationItems(lines.map(l => reconciliationGroupItemFromLedgerLine(l)));
  const kpi = summarizeReconciliationV2Kpis({ lines, overview, clientDeck: deck, formalForDay: () => undefined });
  assert.equal(kpi.boughtCopies, 3);
  assert.equal(kpi.requestedCopies, 5);
  assert.equal(kpi.verifiedClientCount, 1);
  assert.equal(kpi.totalClientCount, 2);
  assert.equal(kpi.floorUnhandledCount, 1);
});

test('Wave C4 structural guards: DesktopReconciliation sliced <= 420 lines, submodules <= 400 lines, and CSS OKLCH-only', () => {
  const root = process.cwd();
  const countLines = (rel: string) => readFileSync(resolve(root, rel), 'utf8').split(/\r?\n/).length;

  assert.ok(countLines('src/components/DesktopReconciliation.tsx') <= 420, 'DesktopReconciliation.tsx must be sliced <= 420 lines');
  for (const rel of [
    'src/components/reconciliation/ReconciliationKpiStrip.tsx',
    'src/components/reconciliation/KpiSlotMenu.tsx',
    'src/components/reconciliation/ReconciliationNavMenu.tsx',
    'src/components/reconciliation/ClientSummaryStudioPage.tsx',
    'src/components/reconciliation/ShortageAllocationCard.tsx',
    'src/components/reconciliation/ClientSummaryFanDeck.tsx',
    'src/components/reconciliation/ReconciliationLedgerList.tsx',
    'src/components/reconciliation/ReconciliationDialogs.tsx',
    'src/components/reconciliation/ReconciliationChrome.tsx',
    'src/components/reconciliation/useReconciliationScope.ts',
    'src/components/reconciliation/useReconciliationWorkbench.ts',
    'src/components/reconciliation/reconciliation-v2-i18n.ts',
  ]) {
    const lines = countLines(rel);
    assert.ok(lines <= 400, `${rel} exceeded 400 lines (${lines})`);
  }

  for (const cssRel of [
    'src/components/reconciliation/reconciliation-v2.css',
    'src/components/reconciliation/client-summary-studio.css',
  ]) {
    const css = readFileSync(resolve(root, cssRel), 'utf8');
    assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/, `${cssRel} must not contain hex colors`);
    assert.doesNotMatch(css, /\brgba?\s*\(|\bhsla?\s*\(/i, `${cssRel} must use OKLCH/tokens only`);
  }
});

test('Wave C4 Studio 06 components render cleanly via Vite SSR in zh-CN, ja, and en', async t => {
  const server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
    logLevel: 'silent',
  });
  t.after(() => server.close());

  const { setLocale } = await server.ssrLoadModule('/src/i18n/index.ts');
  const { ReconciliationKpiStrip } = await server.ssrLoadModule('/src/components/reconciliation/ReconciliationKpiStrip.tsx');
  const { ReconciliationNavMenu } = await server.ssrLoadModule('/src/components/reconciliation/ReconciliationNavMenu.tsx');
  const { ClientSummaryStudioPage } = await server.ssrLoadModule('/src/components/reconciliation/ClientSummaryStudioPage.tsx');
  const { ShortageAllocationCard } = await server.ssrLoadModule('/src/components/reconciliation/ShortageAllocationCard.tsx');
  const { ClientSummaryFanDeck } = await server.ssrLoadModule('/src/components/reconciliation/ClientSummaryFanDeck.tsx');

  const receipt = {
    id: 'rec-1',
    teamId: 'team',
    eventId: 'event',
    eventDay: '2026-12-30',
    eventBoothId: 'booth-1',
    boothCode: '東A-12a',
    boothName: '月白書房',
    buyerId: 'u1',
    buyerName: '花子',
    boughtAt: '2026-12-30T02:00:00Z',
    amountSource: 'products',
    receiptAmountMinor: 3000,
    revision: '1',
    products: [{
      key: 'prod-1',
      name: '新刊セット',
      quantity: 3,
      referenceUnitPriceMinor: 1000,
      actualUnitPriceMinor: 1000,
      amountMinor: 3000,
      requests: [
        { taskId: 't1', customerName: '小林', requested: 2, allocated: null },
        { taskId: 't2', customerName: '阿晴', requested: 2, allocated: null },
      ],
    }],
  };

  const token = 'b'.repeat(64);
  const linKey = comparisonCustomerKey('小林');
  const deckCards = buildClientReconciliationDeck({
    lines: [
      makeLine({ requestId: 'r1', customerName: '小林', quantityRequested: 2, quantity: 2, actualMinor: '3000', recorderId: 'u-rec' }),
      makeLine({ requestId: 'r2', customerName: '阿晴', quantityRequested: 2, quantity: 1, actualMinor: '1500', resultStatus: 'partial', recorderId: null }),
    ],
    formalForDay: () => undefined,
    portalUrlByCustomerKey: new Map([[linKey, `https://skby.app/#portal=${token}`]]),
  });

  try {
    for (const locale of ['zh-CN', 'ja', 'en'] as const) {
      setLocale(locale);
      const html = renderToStaticMarkup(createElement(
        'div',
        null,
        createElement(ReconciliationKpiStrip, {
          ariaLabel: 'KPI',
          activeKeys: [...DEFAULT_RECONCILIATION_V2_KPI_SLOTS],
          options: DEFAULT_RECONCILIATION_V2_KPI_SLOTS.map(key => ({ key, label: key, value: '42' })),
          onSelectMetric() {},
          onReorderMetrics() {},
          onRemoveMetric() {},
          onAddMetric() {},
          onCollapsedChange() {},
        }),
        createElement(ReconciliationKpiStrip, {
          ariaLabel: 'KPI collapsed',
          activeKeys: [...DEFAULT_RECONCILIATION_V2_KPI_SLOTS],
          options: DEFAULT_RECONCILIATION_V2_KPI_SLOTS.map(key => ({ key, label: key, value: '42' })),
          collapsed: true,
          onSelectMetric() {},
          onCollapsedChange() {},
        }),
        createElement(ReconciliationNavMenu, {
          active: true,
          subTab: 'summary',
          clientCount: deckCards.length,
          onSelect() {},
        }),
        createElement(ClientSummaryStudioPage, {
          scope: { client: {} as never, teamId: 'team', eventId: 'event', userId: 'u1' },
          eventName: 'C109',
          dayLabel: '2026-12-30',
          theme: 'light',
          loaded: true,
          loading: false,
          cards: deckCards,
          baseScopedLines: [
            makeLine({ requestId: 'r1', customerName: '小林', quantityRequested: 2, quantity: 2, actualMinor: '3000', recorderId: 'u-rec' }),
            makeLine({ requestId: 'r2', customerName: '阿晴', quantityRequested: 2, quantity: 1, actualMinor: '1500', resultStatus: 'partial', recorderId: null }),
          ],
          tasks: [],
          lineKind: () => 'identical',
          onBackToLedger() {},
          onOpenPortalLinks() {},
        }),
        createElement(ShortageAllocationCard, {
          receipts: [receipt],
          drafts: { 'rec-1:prod-1': { t1: 2, t2: 1 } },
          savingReceiptId: null,
          onStep() {},
          onSaveReceipt() {},
          onOpenModal() {},
        }),
        createElement(ClientSummaryFanDeck, {
          cards: deckCards,
          selectedKey: linKey,
          onSelectKey() {},
          onOpenShareCustomizer() {},
          onToggleFilterCustomer() {},
          onOpenPortalLinks() {},
        }),
      ));

      assert.match(html, /rv2-kpi-strip/);
      assert.match(html, /rv2-kpis-collapse/);
      assert.match(html, /rv2-kpis-collapsed/);
      assert.match(html, /rss-nav-popover/);
      assert.match(html, /role="menuitemradio"/);
      assert.match(html, /rss-studio/);
      assert.match(html, /rv2-alloc/);
      assert.match(html, /data-settled="true"/);
      assert.match(html, /rv2-fan-deck/);
      assert.match(html, /rv2-stamp/);
      assert.match(html, new RegExp(`https://skby\\.app/#portal=${token}`));
      assert.doesNotMatch(html, /\bNaN\b|\bundefined\b/);
    }
  } finally {
    setLocale('zh-CN');
  }
});

test('ledger thumbnail uses fixed grid tracks so portrait images cannot push hover preview badge outside the frame', async t => {
  const css = readFileSync(new URL('../src/components/reconciliation/reconciliation-v2.css', import.meta.url), 'utf8');
  assert.match(css, /\.rv2-thumb\s*\{[^}]*grid-template:\s*minmax\(0,\s*1fr\)\s*\/\s*minmax\(0,\s*1fr\)/s);
  assert.match(css, /\.rv2-thumb\s*\{[^}]*width:\s*38px;\s*height:\s*38px;/s);
  assert.match(css, /\.rv2-thumb\s*>\s*img\s*\{[^}]*min-width:\s*0;\s*min-height:\s*0;[^}]*max-width:\s*100%;\s*max-height:\s*100%;/s);
  assert.match(css, /\.desktop-ledger-group-rows:has\(\.rv2-thumb\)\s*\.desktop-ledger-row-main\s*\{[^}]*grid-template-columns:\s*38px\s+minmax\(0,\s*1fr\)/s);

  const server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
    logLevel: 'silent',
  });
  t.after(() => server.close());

  const [{ ReconciliationLedgerList }, { groupReconciliationItems }] = await Promise.all([
    server.ssrLoadModule('/src/components/reconciliation/ReconciliationLedgerList.tsx'),
    server.ssrLoadModule('/src/lib/reconciliation-grouped-view.ts'),
  ]);
  const lineWithImg = makeLine({ requestId: 'r-thumb', taskId: 't-thumb', buyerId: 'u-runner', buyerName: '小张' });
  const groups = groupReconciliationItems([reconciliationGroupItemFromLedgerLine(lineWithImg)], 'runner');
  const taskMap = new Map([['t-thumb', {
    row: { taskId: 't-thumb', catalogImages: [{ id: 'img1', url: 'https://example.com/portrait.png', alt: 'cover' }] },
    state: {},
  }]]);
  const html = renderToStaticMarkup(createElement(ReconciliationLedgerList, {
    query: '',
    onQueryChange() {},
    groupBy: 'runner',
    onGroupByChange() {},
    commentSearchLoading: false,
    commentSearchError: false,
    onRetryCommentSearch() {},
    categoryLabel: '全部账目',
    loading: false,
    loaded: true,
    countLabel: '1 位成员 · 1 项',
    groups,
    clientCardByKey: new Map(),
    orderedCount: 1,
    formalForDay: () => undefined,
    linePurchaseContext: () => ({}),
    onSelectRow() {},
    onShareGroup() {},
    emptyText: 'empty',
    showAllQueueAction: false,
    allQueueForPurchaseStatusCount: 0,
    onShowAllQueue() {},
    taskMap: taskMap as never,
  }));
  assert.match(html, /data-group-by="runner"/);
  assert.match(html, /class="rv2-thumb"/);
  assert.match(html, /class="desktop-ledger-row-text"/);
  assert.match(html, /https:\/\/example\.com\/portrait\.png/);
});
