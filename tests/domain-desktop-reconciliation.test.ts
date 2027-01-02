import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { DEFAULT_DESKTOP_QUEUE_KIND, desktopLedgerMatchesPurchaseStatus, desktopLedgerMatchesQueue, desktopLedgerMetrics, desktopLedgerPurchaseStatus,
  desktopLedgerStatus, desktopPurchaseStatusFilters, desktopPurchaseStatusLabel, loadDesktopLedger, resolveDesktopLedgerSelection,
  type DesktopPurchaseStatus } from '../src/lib/desktop-reconciliation.ts';
import type { FormalReport, FormalVersion } from '../src/lib/field-formal-settlement.ts';
import type { ReconciliationLine } from '../src/lib/field-reconciliation.ts';
import { DEFAULT_COMPARISON_FILTERS, classifyComparison, comparisonCustomerKey, comparisonFilterOptions, comparisonFromLedgerLine,
  comparisonHallKey, filterComparisonCustomerOptions, matchesComparisonFilters } from '../src/lib/comparison-filters.ts';

const openDay = '2026-11-10';
const closedDay = '2026-11-11';
const userId = '00000000-0000-4000-8000-000000000021';
const unrecorded: ReconciliationLine = {
  requestId: 'request', taskId: 'task', boothId: 'booth', boothCode: 'A-12', eventDay: openDay, dayNumber: 1,
  venueName: '会场', hallName: '展厅', itemName: '商品', unitLabel: '件', quantityRequested: 1, referencePriceMinor: 300,
  plannedMinor: '300', correctionMinor: null, actualMinor: null, quantity: null, unitPriceMinor: null,
  resultStatus: null, note: null, customerName: null, customerRef: null, customerSource: null, purchaseId: null,
  buyerId: null, buyerName: null, boughtAt: null, recorderId: null, recorderName: null, reconciledAt: null,
  reviewRevision: null, proposal: null,
};
const latest: FormalVersion = {
  id: 'latest', version: 2, day: closedDay, kind: 'correction', createdAt: '2026-11-12T00:00:00Z', createdByName: '管理者',
  reason: null, previousId: 'first', plannedMinor: '300', actualMinor: '200', correctionMinor: '-100', eventName: '活动',
  lines: [{ ...unrecorded, taskId: 'closed', eventDay: closedDay, purchaseId: 'purchase', quantity: 1, unitPriceMinor: 200,
    actualMinor: '200', resultStatus: 'purchased', recorderId: 'recorder', boothName: 'Circle  Original　Name' }],
  adjustments: [],
};
const summary: FormalReport = {
  eventName: '活动', revision: '4', canManage: true, legacyFinalized: false, version: null, versions: [], proposals: [],
  days: [
    { day: openDay, dayNumber: 1, latestVersion: null, blockers: { unrecorded: 1, unpriced: 0, unconfirmed: 0 } },
    { day: closedDay, dayNumber: 2, latestVersion: latest, blockers: { unrecorded: 0, unpriced: 0, unconfirmed: 0 } },
  ],
};

function ledgerClient(getData: (name: string, args: Record<string, unknown>) => unknown): SupabaseClient {
  return {
    auth: { async getSession() { return { data: { session: { user: { id: userId }, access_token: 'test-token' } } }; } },
    rpc(name: string, args: Record<string, unknown>) {
      const result = Promise.resolve({ data: getData(name, args), error: null });
      return {
        setHeader() { return this; },
        abortSignal() { return this; },
        then: result.then.bind(result),
      };
    },
  } as unknown as SupabaseClient;
}

test('reconciliation queues distinguish a missing price from a valid zero-quantity purchase and count known differences', () => {
  const unpriced = { ...unrecorded, quantity: 1, purchaseId: 'pending-price' };
  const cancelled = { ...unrecorded, quantity: 0, purchaseId: 'cancelled', actualMinor: '0' };
  assert.equal(desktopLedgerStatus(unrecorded), '待记录');
  assert.equal(desktopLedgerStatus(unpriced), '待补价');
  assert.equal(desktopLedgerMatchesQueue(cancelled, 'price'), false);
  assert.equal(desktopLedgerStatus(cancelled), '待核对');
  assert.equal(desktopLedgerStatus(latest.lines[0], summary), '已结算');
  assert.deepEqual(desktopLedgerMetrics([unrecorded, unpriced, cancelled, latest.lines[0]], () => summary), {
    planned: 1200n, actual: 200n, delta: -400n, pending: 3, plannedUnknown: 0, actualUnknown: 2, deltaUnknown: 2,
  });
});

test('a whole-event ledger uses immutable frozen lines and retries when the draft revision does not match', async () => {
  let draftReads = 0;
  const client = ledgerClient((name, args) => {
    if (name === 'field_reconciliation_report') return { eventName: '活动', revision: ++draftReads === 1 ? '3' : '4',
      lines: [unrecorded, { ...latest.lines[0], actualMinor: '9000', boothName: 'New circle' }] };
    return args.p_version_id ? { ...summary, version: latest, versions: [latest] } : summary;
  });
  const result = await loadDesktopLedger({ client, userId, teamId: 'team', eventId: 'event' }, undefined, null, '4',
    new AbortController().signal);
  assert.equal(draftReads, 2);
  assert.deepEqual(result.lines.map(line => line.actualMinor), [null, '200']);
  assert.deepEqual(result.lines.map(line => line.boothName), [undefined, 'Circle  Original　Name']);
  assert.equal(result.dayReports.get(closedDay)?.version?.id, 'latest');
  assert.equal(result.dayReports.get(openDay)?.version, null);
});

test('an exact historical version never uses current draft lines or the latest frozen snapshot', async () => {
  const previous: FormalVersion = { ...latest, id: 'first', version: 1, kind: 'freeze', previousId: null, actualMinor: '300',
    lines: [{ ...latest.lines[0], actualMinor: '300', boothName: undefined }] };
  const client = ledgerClient((name, args) => {
    assert.equal(name, 'field_formal_settlement_report');
    if (args.p_version_id === null) return summary;
    assert.equal(args.p_version_id, 'first');
    return { ...summary, version: previous, versions: [latest, previous] };
  });
  const result = await loadDesktopLedger({ client, userId, teamId: 'team', eventId: 'event' }, closedDay, 'first', undefined,
    new AbortController().signal);
  assert.equal(result.lines[0].actualMinor, '300');
  assert.equal(result.lines[0].boothName, undefined);
  assert.equal(result.dayReports.get(closedDay)?.version?.id, 'first');
  assert.equal(result.dayReports.has(openDay), false);
});

test('a pending product total is counted once for the booth, without assigning spend to either customer', () => {
  const boothPricing = { receiptId: 'r', productKey: 'p', pendingRequestCount: 2, amountSource: 'manual' as const,
    referenceUnitPriceMinor: 300, actualUnitPriceMinor: 250, productQuantity: 1,
    productAmountMinor: 277, receiptAmountMinor: 277, pendingAllocation: true };
  const first = { ...unrecorded, plannedMinor: '300', boothPricing };
  const second = { ...first, taskId: 'other', requestId: 'other' };
  assert.equal(desktopLedgerStatus(first), '待分配');
  const paired = desktopLedgerMetrics([first, second], () => undefined);
  assert.deepEqual([paired.actual, paired.delta, paired.actualUnknown, paired.pending], [277n, -323n, 0, 2]);
  assert.equal(desktopLedgerMetrics([first], () => undefined).actual, null);
});
test('desktop ledger lines classify and filter through the shared 3D comparison filters', () => {
  const kindOf = (line: ReconciliationLine) => classifyComparison(comparisonFromLedgerLine(line)).kind;
  const priced = { ...latest.lines[0], customerName: 'Aki', unitPriceMinor: 300, actualMinor: '300' };
  const changed = { ...latest.lines[0], customerName: 'Bea' };
  assert.equal(kindOf(unrecorded), 'pending');
  assert.equal(kindOf(priced), 'identical');
  assert.equal(kindOf(changed), 'diff');
  assert.equal(kindOf({ ...priced, proposal: { quantity: 2, unitPriceMinor: 300, amountMinor: '600', resultStatus: 'purchased', note: '', actorName: 'x', proposedAt: '' } }), 'diff');
  const filters = { ...DEFAULT_COMPARISON_FILTERS, hall: 'all' };
  const visible = (line: ReconciliationLine, next: typeof filters) => matchesComparisonFilters(
    { customerName: line.customerName, venueName: line.venueName, hallName: line.hallName, kind: kindOf(line) }, next);
  assert.deepEqual([unrecorded, priced, changed].filter(line => visible(line, { ...filters, diff: 'diff-only' })), [changed]);
  assert.deepEqual([unrecorded, priced, changed].filter(line => visible(line, { ...filters, diff: 'identical' })), [priced]);
  assert.deepEqual([unrecorded, priced, changed].filter(line => visible(line, { ...filters, customer: comparisonCustomerKey('Aki') })), [priced]);
  assert.equal([unrecorded, priced, changed].filter(line => visible(line, filters)).length, 3);
});

test('desktop purchase filters expose the ordered status keys and their labels', () => {
  assert.deepEqual(desktopPurchaseStatusFilters.map(([key]) => [key, desktopPurchaseStatusLabel(key)]), [
    ['all', '全部状态'], ['pending', '待处理'], ['purchased', '买全'], ['partial', '少货'],
    ['unavailable', '无货'], ['cancelled', '已取消'],
  ]);
});

test('desktop purchase filters classify recorded, pending and receipt-only lines', () => {
  const boothPricing = { receiptId: 'receipt', productKey: 'product', pendingRequestCount: 2, amountSource: null,
    referenceUnitPriceMinor: null, productQuantity: 1, productAmountMinor: null, receiptAmountMinor: null, pendingAllocation: true };
  function check(fields: Partial<ReconciliationLine>, expected: DesktopPurchaseStatus | null) {
    const line = { ...unrecorded, ...fields };
    assert.equal(desktopLedgerPurchaseStatus(line), expected);
    for (const [filter] of desktopPurchaseStatusFilters) {
      assert.equal(desktopLedgerMatchesPurchaseStatus(line, filter), filter === 'all' || filter === expected);
    }
  }
  check({}, 'pending');
  for (const resultStatus of ['purchased', 'partial', 'unavailable', 'cancelled'] as const) {
    check({ resultStatus, boothPricing }, resultStatus);
  }
  check({ boothPricing }, 'partial');
  check({ unallocatedItemId: 'item', quantity: 2 }, 'purchased');
  check({ unallocatedItemId: 'item', quantity: 0 }, 'unavailable');
  check({ unallocatedItemId: 'item', quantity: null }, 'unavailable');
  check({ boothExpenseId: 'expense' }, null);
  check({ boothExpenseId: 'expense', resultStatus: 'purchased' }, null);

  // Draft rows without a recorded result reflect provisional task status; frozen rows stay authoritative.
  assert.equal(desktopLedgerPurchaseStatus(unrecorded, { provisional: 'unavailable', formal: summary }), 'unavailable');
  assert.equal(desktopLedgerPurchaseStatus(unrecorded, { provisional: 'partial', formal: summary }), 'partial');
  assert.equal(desktopLedgerMatchesPurchaseStatus(unrecorded, 'unavailable', { provisional: 'unavailable', formal: summary }), true);
  assert.equal(desktopLedgerMatchesPurchaseStatus(unrecorded, 'pending', { provisional: 'unavailable', formal: summary }), false);
  const frozenPending = { ...unrecorded, eventDay: closedDay };
  assert.equal(desktopLedgerPurchaseStatus(frozenPending, { provisional: 'unavailable', formal: summary }), 'pending');
  assert.equal(desktopLedgerPurchaseStatus(latest.lines[0], { provisional: 'unavailable', formal: summary }), 'purchased');
});

test('desktop selection prefers the remembered request within its task and follows external task changes', () => {
  const first = unrecorded;
  const second = { ...first, requestId: 'second' };
  const orphan = { ...first, requestId: 'expense', taskId: null };
  const rows = [first, second, orphan];
  assert.deepEqual(resolveDesktopLedgerSelection(rows, second.requestId, second.taskId, 0),
    { current: second, index: 1, previous: first, next: orphan, directMatched: true });
  assert.deepEqual(resolveDesktopLedgerSelection(rows, orphan.requestId, null, 0),
    { current: orphan, index: 2, previous: second, next: undefined, directMatched: true });
  assert.deepEqual(resolveDesktopLedgerSelection(rows, orphan.requestId, first.taskId, 2),
    { current: first, index: 0, previous: undefined, next: second, directMatched: true });
  assert.deepEqual(resolveDesktopLedgerSelection(rows, second.requestId, null, 0),
    { current: first, index: 0, previous: undefined, next: second, directMatched: false });
});

test('desktop selection clamps the fallback index to the remaining rows and handles an empty ledger', () => {
  const first = unrecorded;
  const last = { ...first, requestId: 'last', taskId: 'last-task' };
  const rows = [first, last];
  assert.deepEqual(resolveDesktopLedgerSelection(rows, 'removed', 'removed-task', 3),
    { current: last, index: 1, previous: first, next: undefined, directMatched: false });
  assert.deepEqual(resolveDesktopLedgerSelection(rows, null, null, -1),
    { current: first, index: 0, previous: undefined, next: last, directMatched: false });
  assert.deepEqual(resolveDesktopLedgerSelection([], first.requestId, first.taskId, 1),
    { current: undefined, index: -1, previous: undefined, next: undefined, directMatched: false });
});

test('comparison options count subjects and keep absent selections searchable', () => {
  const options = comparisonFilterOptions([
    { customerName: 'Alice', venueName: 'V', hallName: 'H10' },
    { customerName: 'Bob', venueName: 'V', hallName: 'H2' },
    { customerName: ' Alice ', venueName: 'V', hallName: 'H2' },
  ], { customer: comparisonCustomerKey('Carol'), hall: comparisonHallKey('V', 'H3') });
  assert.deepEqual(options.customers, [
    { value: comparisonCustomerKey('Alice'), label: 'Alice', count: 2 },
    { value: comparisonCustomerKey('Bob'), label: 'Bob', count: 1 },
    { value: comparisonCustomerKey('Carol'), label: 'Carol', count: 0 },
  ]);
  assert.deepEqual(options.halls, [
    { value: comparisonHallKey('V', 'H2'), label: 'V · H2', count: 2 },
    { value: comparisonHallKey('V', 'H3'), label: 'V · H3', count: 0 },
    { value: comparisonHallKey('V', 'H10'), label: 'V · H10', count: 1 },
  ]);
  assert.deepEqual(filterComparisonCustomerOptions(options.customers, '  LiC '), [options.customers[0]]);
  assert.deepEqual(filterComparisonCustomerOptions(options.customers, 'n:'), []);
  const all = filterComparisonCustomerOptions(options.customers, '   ');
  assert.deepEqual(all, options.customers);
  assert.notEqual(all, options.customers);
});

test('desktop reconciliation day filter uses popover chip and line detail omits purchase time', async () => {
  const server = await createServer({
    root: process.cwd(),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });
  try {
    const reconciliation = await server.ssrLoadModule('/src/components/DesktopReconciliation.tsx');
    const actions = await server.ssrLoadModule('/src/components/DesktopLedgerActions.tsx');
    const DesktopReconciliation = reconciliation.default;
    const { DesktopLedgerLineDetail } = actions;
    const noop = () => {};
    const baseProps = {
      scope: { client: {} as SupabaseClient, teamId: 'team', eventId: 'event', userId },
      tasks: [],
      day: 'all',
      halls: [],
      selectedTaskId: null,
      onDayChange: noop,
      onHallsChange: noop,
      onSelectTask: noop,
      onOpenTask: noop,
    };

    const multiDayHtml = renderToStaticMarkup(createElement(DesktopReconciliation,
      { ...baseProps, days: [openDay, closedDay] }));
    assert.equal(DEFAULT_DESKTOP_QUEUE_KIND, 'unverified');
    assert.match(multiDayHtml, /data-kind="unverified" aria-pressed="true"/);
    assert.match(multiDayHtml, /data-kind="price" aria-pressed="false"/);
    assert.match(multiDayHtml, /filter-popover-trigger--chip/);
    assert.match(multiDayHtml, /desktop-ledger-day-filter/);
    assert.match(multiDayHtml, /aria-label="按活动日筛选：全部活动日"/);
    assert.match(multiDayHtml, />全部活动日</);
    assert.doesNotMatch(multiDayHtml, /desktop-ledger-day-chip/);
    assert.doesNotMatch(multiDayHtml, /<select/);

    const singleDayHtml = renderToStaticMarkup(createElement(DesktopReconciliation,
      { ...baseProps, days: [openDay] }));
    assert.doesNotMatch(singleDayHtml, /desktop-ledger-day-filter/);
    assert.doesNotMatch(singleDayHtml, /按活动日筛选/);
    assert.doesNotMatch(singleDayHtml, /desktop-ledger-day-chip/);

    const detailHtml = renderToStaticMarkup(createElement(DesktopLedgerLineDetail, {
      line: { ...unrecorded, buyerId: 'buyer', buyerName: '小明', recorderId: 'recorder', recorderName: '小红',
        boughtAt: '2026-11-10T02:30:00Z' },
      day: openDay,
      draftWritable: false,
      frozen: false,
      busy: false,
      transferDays: [],
    }));
    assert.match(detailHtml, /买手/);
    assert.match(detailHtml, /小明/);
    assert.match(detailHtml, /录入人/);
    assert.match(detailHtml, /小红/);
    assert.doesNotMatch(detailHtml, /购买时间/);
    assert.doesNotMatch(detailHtml, /desktop-ledger-meta-wide/);
    assert.doesNotMatch(detailHtml, /日本时间/);
  } finally {
    await server.close();
  }
});

test('desktop reconciliation detail panel keeps a fixed desktop height and lets wheel scroll chain', () => {
  const reconciliationCss = readFileSync(new URL('../src/components/desktop-reconciliation.css', import.meta.url), 'utf8');
  const actionsCss = readFileSync(new URL('../src/components/desktop-ledger-actions.css', import.meta.url), 'utf8');
  const topLevelRule = (css: string, selector: string) => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = new RegExp(`^${escaped} \\{([^}]*)\\}`, 'm').exec(css);
    assert.ok(match, `missing top-level rule ${selector}`);
    return match[1];
  };

  const detail = topLevelRule(reconciliationCss, '.desktop-ledger-detail');
  assert.match(detail, /height: calc\(100dvh - var\(--ui-topbar-height\) - 28px\);/);
  assert.match(detail, /min-height: 440px;/);
  assert.match(detail, /overscroll-behavior-y: auto;/);
  assert.doesNotMatch(detail, /overscroll-behavior: contain/);

  const empty = topLevelRule(reconciliationCss, '.desktop-ledger-detail-empty');
  assert.match(empty, /flex: 1 1 auto;/);
  assert.match(empty, /min-height: 0;/);

  const mobileBlocks = reconciliationCss.split('@media (max-width: 960px)').slice(1)
    .map(chunk => chunk.slice(0, chunk.search(/\n\}\n/)));
  const mobileDetail = mobileBlocks
    .map(block => /\.desktop-ledger-detail \{([^}]*)\}/.exec(block)?.[1])
    .find(Boolean);
  assert.ok(mobileDetail, 'missing 960px fallback for .desktop-ledger-detail');
  assert.match(mobileDetail, /height: auto;/);
  assert.match(mobileDetail, /min-height: 0;/);
  assert.match(mobileDetail, /max-height: none;/);
  assert.match(mobileDetail, /overflow: visible;/);

  const body = topLevelRule(actionsCss, '.desktop-ledger-detail-body');
  assert.match(body, /overscroll-behavior-y: auto;/);
  assert.doesNotMatch(body, /overscroll-behavior: contain/);

  const tableScroll = topLevelRule(reconciliationCss, '.desktop-ledger-table-scroll');
  assert.match(tableScroll, /overscroll-behavior-y: auto;/);
  assert.doesNotMatch(tableScroll, /overscroll-behavior: contain/);

  const queueRail = topLevelRule(reconciliationCss, '.desktop-ledger-queue');
  assert.match(queueRail, /overscroll-behavior-y: auto;/);
  assert.doesNotMatch(queueRail, /overscroll-behavior: contain/);

  for (const css of [reconciliationCss, actionsCss]) {
    assert.doesNotMatch(css, /\.desktop-ledger-day-chip/);
    assert.doesNotMatch(css, /\.desktop-ledger-meta-wide/);
  }
  assert.match(reconciliationCss,
    /\.desktop-ledger-day-filter \.filter-popover-trigger__label \{\s*max-width: 220px;/);
  assert.match(actionsCss,
    /\.desktop-ledger-correction label\.desktop-ledger-correction-check \{[^}]*flex-direction: row;[^}]*align-items: center;/);
  assert.match(actionsCss,
    /\.desktop-ledger-correction-check input\[type='checkbox'\] \{[^}]*width: 15px;[^}]*height: 15px;/);
});
