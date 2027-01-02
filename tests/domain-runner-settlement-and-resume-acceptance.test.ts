import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import type { CloudDemandTask } from '../src/lib/cloud-demand.ts';
import type { FieldOperationsSnapshot, FieldTaskState } from '../src/lib/field-operations.ts';
import { ledgerTotal, type ReconciliationLine } from '../src/lib/field-reconciliation.ts';
import {
  buildRunnerSettlementCsv,
  formatRunnerSettlementText,
  summarizeFieldDayByRunner,
  summarizeReconciliationByRunner,
} from '../src/lib/reconciliation-runner-summary.ts';
import {
  clearLastFieldLocation,
  LAST_FIELD_LOCATION_STORAGE_KEY,
  LAST_FIELD_LOCATION_TTL_MS,
  markFieldLocationInactive,
  readLastFieldLocationRecord,
  resolveAutoResumeFieldLocation,
  resolveOfflineLastFieldLocation,
  saveLastFieldLocation,
  shouldAutoResumeLastField,
  updateLastFieldProgress,
} from '../src/lib/field-last-location.ts';

const TEAM_ID = '00000000-0000-4000-8000-000000000101';
const EVENT_ID = '00000000-0000-4000-8000-000000000102';
const MAP_A_ID = '00000000-0000-4000-8000-000000000103';
const MAP_B_ID = '00000000-0000-4000-8000-000000000104';
const USER_A = '00000000-0000-4000-8000-000000000201';
const USER_B = '00000000-0000-4000-8000-000000000202';
const PROJECT_REF = 'muatxhjhpynhkpogkbog';

function makeLine(overrides: Partial<ReconciliationLine> = {}): ReconciliationLine {
  return {
    requestId: 'req-1',
    taskId: 'task-1',
    boothId: 'booth-1',
    boothCode: '東A-01a',
    boothName: '月白書房',
    eventDay: '2026-12-30',
    dayNumber: 1,
    venueName: '東京ビッグサイト',
    hallName: '東1-3',
    itemName: '新刊セット',
    unitLabel: '部',
    quantityRequested: 1,
    referencePriceMinor: 1000,
    plannedMinor: '1000',
    correctionMinor: '0',
    actualMinor: '1000',
    quantity: 1,
    unitPriceMinor: 1000,
    resultStatus: 'purchased',
    note: null,
    customerName: '小林',
    customerRef: null,
    customerSource: null,
    purchaseId: 'pur-1',
    buyerId: USER_A,
    buyerName: '花子',
    boughtAt: '2026-12-30T01:30:00Z',
    recorderId: 'u-rec',
    recorderName: '司',
    reconciledAt: '2026-12-30T04:00:00Z',
    reviewRevision: '1',
    proposal: null,
    ...overrides,
  };
}

function makeMemoryStorage() {
  const store = new Map<string, string>();
  return {
    get length() { return store.size; },
    key(index: number) { return [...store.keys()][index] ?? null; },
    getItem(key: string) { return store.get(key) ?? null; },
    setItem(key: string, value: string) { store.set(key, value); },
    removeItem(key: string) { store.delete(key); },
  };
}

// ============================================================================
// 1. Runner Settlement Mathematical & Export Acceptance Invariants
// ============================================================================

test('1a. Runner settlement preserves 1-yen exact identity with ledgerTotal across multi-runner, multi-customer, manual receipt, pendingAllocation, expense, unallocated, unknown price, and unrecorded lines', () => {
  const lines: ReconciliationLine[] = [
    // Runner A (花子): same booth 東A-01a with 2 customers (must count as 1 booth, not 2)
    makeLine({
      requestId: 'r-a1', taskId: 't-a1', boothCode: '東A-01a', customerName: '小林',
      itemName: '新刊セット', quantityRequested: 2, quantity: 2, actualMinor: '3000',
      buyerId: USER_A, buyerName: '花子', boughtAt: '2026-12-30T01:10:00Z',
    }),
    makeLine({
      requestId: 'r-a2', taskId: 't-a2', boothCode: '東A-01a', customerName: '阿晴',
      itemName: '既刊', quantityRequested: 1, quantity: 1, actualMinor: '500',
      buyerId: USER_A, buyerName: '花子', boughtAt: '2026-12-30T01:12:00Z',
    }),
    // Runner A: pendingAllocation shortage group (2/2 candidates present -> productAmountMinor 2400 counted ONCE, qty 3 ONCE)
    makeLine({
      requestId: 'r-pa1', taskId: 't-pa1', boothCode: '東B-05b', boothName: '星屑工坊',
      customerName: '小林', itemName: '限定アクスタ', quantityRequested: 2,
      quantity: null, actualMinor: null, resultStatus: 'partial', purchaseId: null,
      buyerId: USER_A, buyerName: '花子', boughtAt: '2026-12-30T01:25:00Z',
      boothPricing: {
        receiptId: 'rec-pa-full', productKey: 'p-1', pendingRequestCount: 2,
        amountSource: 'manual', referenceUnitPriceMinor: 800, actualUnitPriceMinor: 800,
        productQuantity: 3, productRequestedQuantity: 4, productAmountMinor: 2400,
        receiptAmountMinor: 2400, pendingAllocation: true,
      },
    }),
    makeLine({
      requestId: 'r-pa2', taskId: 't-pa2', boothCode: '東B-05b', boothName: '星屑工坊',
      customerName: '阿晴', itemName: '限定アクスタ', quantityRequested: 2,
      quantity: null, actualMinor: null, resultStatus: 'partial', purchaseId: null,
      buyerId: null, buyerName: null, boughtAt: '2026-12-30T01:25:00Z',
      boothPricing: {
        receiptId: 'rec-pa-full', productKey: 'p-1', pendingRequestCount: 2,
        amountSource: 'manual', referenceUnitPriceMinor: 800, actualUnitPriceMinor: 800,
        productQuantity: 3, productRequestedQuantity: 4, productAmountMinor: 2400,
        receiptAmountMinor: 2400, pendingAllocation: true,
      },
    }),
    // Runner A: independent boothExpenseId on its own booth (expenseOnlyBoothCount = 1)
    makeLine({
      requestId: 'r-exp1', taskId: null, boothCode: '東C-10a', boothName: '整攤手填',
      boothExpenseId: 'rec-exp-1', originalReceiptAmountMinor: 1200,
      itemName: '整摊费用', quantityRequested: 0, quantity: null, actualMinor: '1200',
      resultStatus: null, purchaseId: null, buyerId: USER_A, buyerName: '花子',
      boughtAt: '2026-12-30T01:40:00Z',
    }),
    // Runner B (太郎): manual whole-booth receipt + unallocatedItemId on same booth 西A-02a
    makeLine({
      requestId: 'r-b1', taskId: 't-b1', hallName: '西1-2', boothCode: '西A-02a', boothName: '青葉堂',
      itemName: '画集', quantityRequested: 1, quantity: 1, actualMinor: '2500',
      resultStatus: 'purchased', buyerId: USER_B, buyerName: '太郎', boughtAt: '2026-12-30T01:20:00Z',
      boothPricing: {
        receiptId: 'rec-manual-b', productKey: 'artbook', pendingRequestCount: 0,
        amountSource: 'manual', referenceUnitPriceMinor: 2500, actualUnitPriceMinor: 2500,
        productQuantity: 1, productRequestedQuantity: 1, productAmountMinor: 2500,
        receiptAmountMinor: 3500, pendingAllocation: false,
      },
    }),
    makeLine({
      requestId: 'r-b-unalloc', taskId: null, hallName: '西1-2', boothCode: '西A-02a', boothName: '青葉堂',
      unallocatedItemId: 'unalloc-1', itemName: '色紙（追加）', quantityRequested: 0,
      quantity: 1, actualMinor: '1000', resultStatus: null, purchaseId: null,
      buyerId: USER_B, buyerName: '太郎', boughtAt: '2026-12-30T01:20:00Z',
    }),
    // Runner B: partial candidate pendingAllocation (only 1 of 2 candidates in scope -> unknownCount++ ONCE, 0 yen added)
    makeLine({
      requestId: 'r-b-partial-pa', taskId: 't-b-partial-pa', hallName: '西1-2', boothCode: '西B-09a',
      itemName: 'タペストリー', quantityRequested: 1, quantity: null, actualMinor: null,
      resultStatus: 'partial', purchaseId: null, buyerId: USER_B, buyerName: '太郎',
      boughtAt: '2026-12-30T02:00:00Z',
      boothPricing: {
        receiptId: 'rec-pa-missing', productKey: 'tap', pendingRequestCount: 2,
        amountSource: 'products', referenceUnitPriceMinor: 3000, actualUnitPriceMinor: 3000,
        productQuantity: 1, productRequestedQuantity: 2, productAmountMinor: 3000,
        receiptAmountMinor: 3000, pendingAllocation: true,
      },
    }),
    // Runner B: unavailable booth
    makeLine({
      requestId: 'r-b-unavail', taskId: 't-b-unavail', hallName: '西1-2', boothCode: '西C-03b',
      itemName: '完売本', quantityRequested: 1, quantity: 0, actualMinor: '0',
      resultStatus: 'unavailable', buyerId: USER_B, buyerName: '太郎', boughtAt: '2026-12-30T02:15:00Z',
    }),
    // Unknown buyer: recorded purchase with unknown price (actualMinor === null)
    makeLine({
      requestId: 'r-unk-price', taskId: 't-unk-price', boothCode: '南A-01a',
      itemName: '会場限定本', quantityRequested: 1, quantity: 1, actualMinor: null,
      resultStatus: 'purchased', purchaseId: 'pur-unk', buyerId: null, buyerName: null,
      boughtAt: '2026-12-30T02:30:00Z',
    }),
    // Purely unrecorded line -> MUST count in unrecordedLineCount, NOT create a runner booth
    makeLine({
      requestId: 'r-unrec', taskId: 't-unrec', boothCode: '南B-99a',
      itemName: '未着手本', quantityRequested: 1, quantity: null, actualMinor: null,
      resultStatus: null, purchaseId: null, buyerId: null, buyerName: null, boughtAt: null,
    }),
  ];

  const ledger = ledgerTotal(lines, 'actualMinor');
  const report = summarizeReconciliationByRunner(lines);

  // Sacred 1-yen exact identity
  const runnerSum = report.runners.reduce((acc, r) => acc + r.actualMinorKnown, 0n);
  assert.equal(runnerSum, ledger.amount ?? 0n);
  assert.equal(report.totalActualMinorKnown, ledger.amount ?? 0n);
  assert.equal(report.totalActualMinor, ledger.amount);
  assert.equal(report.totalUnknownCount + report.unrecordedLineCount, ledger.unknown);

  // Exact numeric expectations: Runner A = 3000 + 500 + 2400 + 1200 = 7100; Runner B = 2500 + 1000 + 0 = 3500; Unknown = 0 (1 unknown)
  assert.equal(report.totalActualMinorKnown, 10600n);
  assert.equal(report.unrecordedLineCount, 1);
  assert.equal(report.totalUnknownCount, 2);
  assert.equal(report.runners.length, 3);

  // Sort order: Runner A (7100) -> Runner B (3500) -> Unknown buyer last
  assert.equal(report.runners[0]!.buyerName, '花子');
  assert.equal(report.runners[1]!.buyerName, '太郎');
  assert.equal(report.runners[2]!.isUnknownBuyer, true);

  // Booth deduplication & outcome accounting
  const hanako = report.runners[0]!;
  assert.equal(hanako.boothCount, 3, 'Same booth 東A-01a with 2 customers must count as 1 booth');
  assert.equal(hanako.fullBoothCount, 1);
  assert.equal(hanako.partialBoothCount, 1);
  assert.equal(hanako.unavailableBoothCount, 0);
  assert.equal(hanako.expenseOnlyBoothCount, 1);
  assert.equal(hanako.totalActualQuantity, 6, '2 + 1 + 3 (pendingAllocation productQuantity counted once)');

  const taro = report.runners[1]!;
  assert.equal(taro.boothCount, 3, '西A-02a with task + unallocatedItemId must count as 1 booth');
  assert.equal(taro.fullBoothCount, 1);
  assert.equal(taro.partialBoothCount, 1);
  assert.equal(taro.unavailableBoothCount, 1);
  assert.equal(taro.unknownCount, 1);

  for (const runner of report.runners) {
    assert.equal(
      runner.fullBoothCount + runner.partialBoothCount + runner.unavailableBoothCount + runner.expenseOnlyBoothCount,
      runner.boothCount,
    );
  }

  // Live-field parity: passing reconciliationLines produces identical totals
  const quickFromLedger = summarizeFieldDayByRunner({
    dayRows: [],
    states: new Map(),
    eventDay: '2026-12-30',
    reconciliationLines: lines,
  });
  assert.equal(quickFromLedger.totalActualMinorKnown, report.totalActualMinorKnown);
  assert.equal(quickFromLedger.totalUnknownCount, report.totalUnknownCount);
  assert.equal(quickFromLedger.totalBoothCount, report.totalBoothCount);

  // Live-field fallback without reconciliationLines dedupes receipts & boothExpenses
  const dayRows: CloudDemandTask[] = [
    {
      taskId: 'ft-1', requestId: 'fr-1', eventBoothId: 'fb-1', boothCode: '東A-01a',
      eventDay: '2026-12-30', day: 1, venueName: '東京ビッグサイト', hallName: '東1-3',
      itemName: '限定本', quantityRequested: 2,
    } as CloudDemandTask,
    {
      taskId: 'ft-2', requestId: 'fr-2', eventBoothId: 'fb-1', boothCode: '東A-01a',
      eventDay: '2026-12-30', day: 1, venueName: '東京ビッグサイト', hallName: '東1-3',
      itemName: '限定本', quantityRequested: 2,
    } as CloudDemandTask,
  ];
  const sharedReceipt = {
    id: 'frec-1',
    pendingAllocation: true,
    memberPendingAllocation: true,
    memberProductKey: 'p-shared',
    amountSource: 'products' as const,
    amountMinor: 2000,
    products: [{ key: 'p-shared', quantity: 2, amountMinor: 2000 }],
  };
  const states = new Map<string, FieldTaskState>([
    ['ft-1', {
      taskId: 'ft-1', version: '1', executionStatus: 'done', resultStatus: 'partial', provisional: null,
      purchase: { id: 'fp-1', quantity: 1, unitPriceMinor: 1000, amountMinor: 1000, note: '', resultStatus: 'partial', recordedBy: USER_A, recordedAt: '2026-12-30T01:00:00Z' },
      boothPurchase: sharedReceipt as never,
    }],
    ['ft-2', {
      taskId: 'ft-2', version: '1', executionStatus: 'done', resultStatus: 'partial', provisional: null,
      purchase: null,
      boothPurchase: sharedReceipt as never,
    }],
  ]);
  const boothExpenses: FieldOperationsSnapshot['boothExpenses'] = [
    { receiptId: 'frec-exp', eventDay: '2026-12-30', amountMinor: 800 } as never,
    { receiptId: 'frec-exp', eventDay: '2026-12-30', amountMinor: 800 } as never, // duplicate ignored
  ];
  const unallocatedItems: FieldOperationsSnapshot['unallocatedItems'] = [
    { id: 'u-1', receiptId: 'frec-1', eventDay: '2026-12-30', boothCode: '東A-01a', hallName: '東1-3', quantity: 1, amountMinor: 500 } as never,
  ];
  const quickFallback = summarizeFieldDayByRunner({ dayRows, states, eventDay: '2026-12-30', boothExpenses, unallocatedItems });
  assert.equal(quickFallback.totalActualMinorKnown, 3300n, '2000 pending receipt + 800 deduped expense + 500 unallocated');
});

test('1b. Runner settlement text & CSV exports enforce BOM, CRLF, trilingual headers, and CSV formula-injection neutralization', () => {
  const report = summarizeReconciliationByRunner([
    makeLine({
      buyerId: USER_A,
      buyerName: '=CMD("calc")',
      boothName: '+EvilCircle',
      itemName: '-DangerousItem',
      note: '@FormulaNote',
      actualMinor: '1500',
    }),
    makeLine({
      requestId: 'r-2',
      taskId: 't-2',
      boothCode: '\t東A-02b',
      buyerId: USER_B,
      buyerName: '  =TabTrimmed',
      note: ' \r\n@LeadingAt',
      actualMinor: '2000',
    }),
  ]);

  for (const locale of ['zh-CN', 'ja', 'en'] as const) {
    const text = formatRunnerSettlementText(report, {
      eventName: 'C109',
      scopeLabel: 'Day 1',
      locale,
    });
    assert.match(text, /C109/);
    assert.match(text, /3,500/);

    const csv = buildRunnerSettlementCsv(report, {
      eventName: '\t=EVENT',
      scopeLabel: '\r\n+SCOPE',
      locale,
    });
    assert.equal(csv.startsWith('\uFEFF'), true, `CSV (${locale}) must start with UTF-8 BOM`);
    assert.ok(csv.includes('\r\n'), `CSV (${locale}) must use CRLF line endings`);
    // Every formula-triggering or control-char-leading string cell must be prefixed with a single quote inside CSV quotes
    assert.ok(csv.includes('"\'\t=EVENT"'));
    assert.ok(csv.includes('"\'\r\n+SCOPE"'));
    assert.ok(csv.includes('"\'=CMD(""calc"")"'));
    assert.ok(csv.includes('"\'+EvilCircle"'));
    assert.ok(csv.includes('"\'-DangerousItem"'));
    assert.ok(csv.includes('"\'@FormulaNote"'));
    assert.ok(csv.includes('"\'\t東A-02b"'));
    assert.ok(csv.includes('"\'=TabTrimmed"'));
    assert.ok(csv.includes('"\'@LeadingAt"'));
  }
});

// ============================================================================
// 2. Cold-Start Auto-Resume Acceptance Invariants (Online + Offline + Anti-Loop)
// ============================================================================

test('2a. Cold-start auto-resume enforces 48h TTL, preserves progress, stops loops on deactivation/42501/SIGNED_OUT, and never intercepts non-root routes', () => {
  assert.equal(LAST_FIELD_LOCATION_TTL_MS, 48 * 60 * 60 * 1000);

  const storage = makeMemoryStorage();
  const authKey = `stallrun-staging-${PROJECT_REF}-auth`;
  storage.setItem(authKey, JSON.stringify({
    refresh_token: 'rt-valid',
    user: { id: USER_A, is_anonymous: false },
  }));

  const t0 = 1_760_000_000_000;
  saveLastFieldLocation({
    projectRef: PROJECT_REF,
    userId: USER_A,
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    mapId: MAP_A_ID,
    activeInField: true,
    now: t0,
    progress: {
      selectedDay: '2026-12-30',
      dayWithoutMap: null,
      tab: 'tasks',
      deferredListId: 'def-1',
      liveRouteId: 'route-1',
    },
  }, storage);

  // Subsequent map-load save without `progress` preserves existing fine-grained progress
  saveLastFieldLocation({
    projectRef: PROJECT_REF,
    userId: USER_A,
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    mapId: MAP_B_ID,
    now: t0 + 1_000,
  }, storage);
  const preserved = readLastFieldLocationRecord({ projectRef: PROJECT_REF, userId: USER_A }, storage);
  assert.equal(preserved?.mapId, MAP_B_ID);
  assert.equal(preserved?.progress?.tab, 'tasks');
  assert.equal(preserved?.progress?.liveRouteId, 'route-1');

  // updateLastFieldProgress merges partial changes without wiping other keys
  updateLastFieldProgress({
    projectRef: PROJECT_REF,
    userId: USER_A,
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    mapId: MAP_B_ID,
    now: t0 + 2_000,
    progress: { tab: 'differences' },
  }, storage);

  // Exactly at 48h TTL boundary -> still resumes
  const atBoundary = resolveAutoResumeFieldLocation({
    projectRef: PROJECT_REF,
    environment: 'staging',
    storage,
    now: t0 + 2_000 + LAST_FIELD_LOCATION_TTL_MS,
  });
  assert.ok(atBoundary);
  assert.equal(atBoundary.location.mapId, MAP_B_ID);
  assert.equal(atBoundary.progress?.tab, 'differences');
  assert.equal(atBoundary.progress?.deferredListId, 'def-1');
  assert.equal(atBoundary.progress?.liveRouteId, 'route-1');

  // 1ms past 48h TTL -> stays on home
  assert.equal(resolveAutoResumeFieldLocation({
    projectRef: PROJECT_REF,
    environment: 'staging',
    storage,
    now: t0 + 2_000 + LAST_FIELD_LOCATION_TTL_MS + 1,
  }), null);

  // Clock rollback (now < updatedAt) -> stays on home
  assert.equal(resolveAutoResumeFieldLocation({
    projectRef: PROJECT_REF,
    environment: 'staging',
    storage,
    now: t0,
  }), null);

  // Explicit exit / workspace switch / needsLogin -> markFieldLocationInactive sets activeInField: false (zero loop!)
  markFieldLocationInactive({ projectRef: PROJECT_REF }, storage);
  assert.equal(resolveAutoResumeFieldLocation({
    projectRef: PROJECT_REF,
    environment: 'staging',
    storage,
    now: t0 + 5_000,
  }), null);
  // Manual offline entry fallback still knows the last map
  assert.deepEqual(resolveOfflineLastFieldLocation({ projectRef: PROJECT_REF, environment: 'staging', storage }), {
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    mapId: MAP_B_ID,
  });

  // Re-activate, then verify 42501 event clear & SIGNED_OUT full clear wipe the record completely
  saveLastFieldLocation({ projectRef: PROJECT_REF, userId: USER_A, teamId: TEAM_ID, eventId: EVENT_ID, mapId: MAP_A_ID, now: t0 }, storage);
  clearLastFieldLocation({ projectRef: PROJECT_REF, teamId: TEAM_ID, eventId: EVENT_ID, storage });
  assert.equal(storage.getItem(LAST_FIELD_LOCATION_STORAGE_KEY), null);

  saveLastFieldLocation({ projectRef: PROJECT_REF, userId: USER_A, teamId: TEAM_ID, eventId: EVENT_ID, mapId: MAP_A_ID, now: t0 }, storage);
  clearLastFieldLocation({ storage });
  assert.equal(storage.getItem(LAST_FIELD_LOCATION_STORAGE_KEY), null);

  // Strict route detection matrix (online + offline)
  for (const onLine of [true, false]) {
    assert.equal(shouldAutoResumeLastField({ pathname: '/', search: '', hash: '', hasCleanRoute: false, onLine }), true);
    assert.equal(shouldAutoResumeLastField({ pathname: '/', search: '?lang=ja', hash: '#', hasCleanRoute: false, onLine }), true);
    assert.equal(shouldAutoResumeLastField({ pathname: '/index.html', search: '', hash: '', hasCleanRoute: false, onLine }), true);

    // Non-interception invariants
    for (const blocked of [
      { pathname: '/', search: '', hash: '#p/abc123', hasCleanRoute: false },
      { pathname: '/', search: '', hash: '#portal=deadbeef', hasCleanRoute: false },
      { pathname: '/', search: '', hash: '#i/abc123', hasCleanRoute: false },
      { pathname: '/', search: '', hash: '#intake=deadbeef', hasCleanRoute: false },
      { pathname: '/', search: '', hash: `#task-management/${TEAM_ID}/${EVENT_ID}`, hasCleanRoute: false },
      { pathname: '/', search: '', hash: '#promo', hasCleanRoute: false },
      { pathname: '/', search: '', hash: '#promo/c109', hasCleanRoute: false },
      { pathname: '/', search: '', hash: '#glossary', hasCleanRoute: false },
      { pathname: '/', search: '', hash: '#ux-lab', hasCleanRoute: false },
      { pathname: '/', search: '', hash: '#maps', hasCleanRoute: false },
      { pathname: '/', search: '', hash: `#team-maps/${TEAM_ID}`, hasCleanRoute: false },
      { pathname: '/', search: '', hash: '#join=invite123', hasCleanRoute: false },
      { pathname: '/', search: '', hash: `#field/${TEAM_ID}/${EVENT_ID}/${MAP_A_ID}`, hasCleanRoute: false },
      { pathname: '/', search: '?code=pkce-token', hash: '', hasCleanRoute: false },
      { pathname: '/', search: '?error=access_denied', hash: '', hasCleanRoute: false },
      { pathname: '/', search: '?token_hash=abc&type=recovery', hash: '', hasCleanRoute: false },
      { pathname: '/t/demo/e/c109', search: '', hash: '', hasCleanRoute: true },
    ]) {
      assert.equal(
        shouldAutoResumeLastField({ ...blocked, onLine }),
        false,
        `Must NEVER intercept ${blocked.pathname}${blocked.search}${blocked.hash} (onLine=${onLine})`,
      );
    }
  }

  // Online #environment / #login MUST NOT be intercepted; offline retains compatibility
  assert.equal(shouldAutoResumeLastField({ pathname: '/', search: '', hash: '#environment', hasCleanRoute: false, onLine: true }), false);
  assert.equal(shouldAutoResumeLastField({ pathname: '/', search: '', hash: '#login', hasCleanRoute: false, onLine: true }), false);
  assert.equal(shouldAutoResumeLastField({ pathname: '/', search: '', hash: '#environment', hasCleanRoute: false, onLine: false }), true);
  assert.equal(shouldAutoResumeLastField({ pathname: '/', search: '', hash: '#login', hasCleanRoute: false, onLine: false }), true);
});

// ============================================================================
// 3. Structural Line Budgets, OKLCH Token Guard, Frame-0 Boot & Trilingual SSR
// ============================================================================

test('3a. Structural file budgets, OKLCH CSS red lines, and frame-0 cold-start guards hold across all merged files', () => {
  const root = process.cwd();
  const countLines = (rel: string) => readFileSync(resolve(root, rel), 'utf8').split(/\r?\n/).length;

  assert.ok(countLines('src/lib/reconciliation-runner-summary.ts') <= 300, 'reconciliation-runner-summary.ts <= 300');
  assert.ok(countLines('src/components/DesktopReconciliation.tsx') <= 420, 'DesktopReconciliation.tsx <= 420');
  assert.ok(countLines('src/components/reconciliation/RunnerSettlementPage.tsx') <= 400, 'RunnerSettlementPage.tsx <= 400');
  assert.ok(countLines('src/components/reconciliation/ReconciliationNavMenu.tsx') <= 400, 'ReconciliationNavMenu.tsx <= 400');
  assert.ok(countLines('src/components/reconciliation/reconciliation-v2-i18n.ts') <= 400, 'reconciliation-v2-i18n.ts <= 400');
  assert.ok(countLines('src/components/live-field/FieldRunnerSubtotalSheet.tsx') <= 220, 'FieldRunnerSubtotalSheet.tsx <= 220');
  assert.ok(countLines('src/components/reconciliation/runner-settlement.css') <= 350, 'runner-settlement.css <= 350');
  assert.ok(countLines('src/components/LiveFieldPage.tsx') < 1200, 'LiveFieldPage.tsx < 1200');
  assert.ok(countLines('src/components/live-field/fieldRouteLibrary.tsx') <= 500, 'fieldRouteLibrary.tsx <= 500');

  const runnerCss = readFileSync(resolve(root, 'src/components/reconciliation/runner-settlement.css'), 'utf8');
  assert.doesNotMatch(runnerCss, /#[0-9a-fA-F]{3,8}\b/, 'runner-settlement.css must not hardcode hex colors');
  assert.doesNotMatch(runnerCss, /\brgba?\s*\(|\bhsla?\s*\(/i, 'runner-settlement.css must use OKLCH/tokens only');

  // Frame-0 boot + anti-loop integration guards
  const appSrc = readFileSync(resolve(root, 'src/App.tsx'), 'utf8');
  assert.match(appSrc, /shouldAutoResumeLastField\(/);
  assert.match(appSrc, /resolveAutoResumeFieldLocation\(/);
  assert.match(appSrc, /window\.history\.replaceState\(/);
  assert.match(appSrc, /markFieldLocationInactive\(\{ projectRef \}\)/);

  const resumeProgressSrc = readFileSync(resolve(root, 'src/components/live-field/fieldResumeProgress.ts'), 'utf8');
  assert.match(resumeProgressSrc, /if \(accessLost\) return;/);
  assert.match(resumeProgressSrc, /if \(!liveAccessLost \|\| liveAccessLost\.current\) return;/);
});

test('3b. RunnerSettlementPage, ReconciliationNavMenu (3 sub-views), and FieldRunnerSubtotalSheet SSR render cleanly in zh-CN, ja, and en', async t => {
  const server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
    logLevel: 'silent',
  });
  t.after(() => server.close());

  const { setLocale } = await server.ssrLoadModule('/src/i18n/index.ts');
  const { RunnerSettlementPage } = await server.ssrLoadModule('/src/components/reconciliation/RunnerSettlementPage.tsx');
  const { ReconciliationNavMenu } = await server.ssrLoadModule('/src/components/reconciliation/ReconciliationNavMenu.tsx');
  const { FieldRunnerSubtotalSheet } = await server.ssrLoadModule('/src/components/live-field/FieldRunnerSubtotalSheet.tsx');

  const lines: ReconciliationLine[] = [
    makeLine({ requestId: 'ssr-1', boothCode: '東A-01a', buyerId: USER_A, buyerName: '花子', actualMinor: '3000', quantity: 2 }),
    makeLine({ requestId: 'ssr-2', boothCode: '西B-02b', buyerId: USER_B, buyerName: '太郎', actualMinor: null, quantity: 1, resultStatus: 'partial' }),
    makeLine({ requestId: 'ssr-3', boothCode: '南C-03a', buyerId: null, buyerName: null, actualMinor: null, quantity: null, purchaseId: null, resultStatus: null }),
  ];
  const fullReport = summarizeReconciliationByRunner(lines);
  const emptyReport = summarizeReconciliationByRunner([]);
  const quickReport = summarizeFieldDayByRunner({ dayRows: [], states: new Map(), reconciliationLines: lines });
  const emptyQuickReport = summarizeFieldDayByRunner({ dayRows: [], states: new Map(), reconciliationLines: [] });

  try {
    function InlineSheetHost(props: {
      report: typeof quickReport;
      eventName: string;
      scopeLabel: string;
      onInspectSheet?: (sheetProps: { scene?: string; title?: string; hideTitle?: boolean }) => void;
    }) {
      const sheetEl = FieldRunnerSubtotalSheet({
        open: true,
        onClose() {},
        report: props.report,
        eventName: props.eventName,
        scopeLabel: props.scopeLabel,
      }) as { props: { scene?: string; title?: string; hideTitle?: boolean; children?: unknown } };
      props.onInspectSheet?.(sheetEl.props);
      return sheetEl.props.children as never;
    }

    for (const locale of ['zh-CN', 'ja', 'en'] as const) {
      setLocale(locale);
      // Verify closed MobileBottomSheet SSR renders cleanly without touching document.body
      const closedSheetHtml = renderToStaticMarkup(createElement(FieldRunnerSubtotalSheet, {
        open: false,
        onClose() {},
        report: quickReport,
        eventName: 'Comiket 109',
        scopeLabel: 'Day 1',
      }));
      assert.equal(closedSheetHtml, '');

      const sheetContract: { scene?: string; title?: string; hideTitle?: boolean } = {};
      const html = renderToStaticMarkup(createElement(
        'div',
        null,
        createElement(ReconciliationNavMenu, {
          active: true,
          subTab: 'runners',
          clientCount: 4,
          runnerCount: fullReport.runners.length,
          onSelect() {},
        }),
        createElement(ReconciliationNavMenu, {
          active: true,
          subTab: 'ledger',
          clientCount: 4,
          runnerCount: fullReport.runners.length,
          isMobile: true,
          onSelect() {},
        }),
        createElement(RunnerSettlementPage, {
          report: fullReport,
          eventName: 'Comiket 109',
          eventId: EVENT_ID,
          eventDay: '2026-12-30',
          scopeLabel: 'Day 1',
          loaded: true,
          loading: false,
          onBackToLedger() {},
          onInspectBooth() {},
        }),
        createElement(RunnerSettlementPage, {
          report: emptyReport,
          eventName: 'Comiket 109',
          eventId: EVENT_ID,
          scopeLabel: 'Day 1',
          loaded: true,
          loading: false,
          onBackToLedger() {},
          onInspectBooth() {},
        }),
        createElement(InlineSheetHost, {
          report: quickReport,
          eventName: 'Comiket 109',
          scopeLabel: 'Day 1',
          onInspectSheet: p => { Object.assign(sheetContract, p); },
        }),
        createElement(InlineSheetHost, {
          report: emptyQuickReport,
          eventName: 'Comiket 109',
          scopeLabel: 'Day 1',
        }),
      ));

      assert.equal(sheetContract.scene, 'expressive');
      assert.ok(typeof sheetContract.title === 'string' && sheetContract.title.length > 0);
      assert.equal(sheetContract.hideTitle, undefined);
      assert.match(html, /rs-page/);
      assert.match(html, /rs-summary/);
      assert.match(html, /rs-grid/);
      assert.match(html, /rs-quick/);
      assert.match(html, /rs-empty/);
      assert.match(html, /ui-mono/);
      assert.match(html, /whitespace-nowrap/);
      assert.equal((html.match(/role="menuitemradio"/g) ?? []).length, 6, `2 menus x 3 sub-views (${locale})`);
      assert.doesNotMatch(html, /\bNaN\b|\bundefined\b/, `Must not leak NaN/undefined (${locale})`);
    }
  } finally {
    setLocale('zh-CN');
  }
});
