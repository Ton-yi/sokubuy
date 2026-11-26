import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { desktopLedgerMatchesQueue, desktopLedgerMetrics, desktopLedgerStatus, loadDesktopLedger } from '../src/lib/desktop-reconciliation.ts';
import type { FormalReport, FormalVersion } from '../src/lib/field-formal-settlement.ts';
import type { ReconciliationLine } from '../src/lib/field-reconciliation.ts';
import { DEFAULT_COMPARISON_FILTERS, classifyComparison, comparisonCustomerKey, comparisonFromLedgerLine, matchesComparisonFilters } from '../src/lib/comparison-filters.ts';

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
