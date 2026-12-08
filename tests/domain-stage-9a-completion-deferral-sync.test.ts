import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { CloudDemandTask } from '../src/lib/cloud-demand.ts';
import { classifyComparison, comparisonFromFieldRow, comparisonFromLedgerLine } from '../src/lib/comparison-filters.ts';
import { desktopLedgerStatus } from '../src/lib/desktop-reconciliation.ts';
import { displayBoothCompletions, executeFieldBoothAction } from '../src/lib/field-booth-actions.ts';
import { groupFieldBoothTodos } from '../src/lib/field-booth-todos.ts';
import { boothDeferralActions, boothResolutionCommand, requestSnapshot, resolvedReminderTaskIds } from '../src/lib/field-deferrals.ts';
import { checkBoothPurchaseDraft } from '../src/lib/field-booth-outbox.ts';
import type { FieldTaskState } from '../src/lib/field-operations.ts';
import { ledgerStatus, type ReconciliationLine } from '../src/lib/field-reconciliation.ts';
import { matchesBoothPurchaseFilter } from '../src/lib/field-task-search.ts';

const scope = { teamId: 'team', eventId: 'event', userId: '00000000-0000-4000-8000-000000000021' };
const row: CloudDemandTask = {
  taskId: 'book', requestId: 'request', eventBoothId: 'booth', eventMapId: 'map', eventDay: '2026-11-30',
  boothCode: 'A-01', venueName: '会场', hallName: '展厅', itemName: 'Book', customerRef: 'customer', customerName: 'Customer',
  quantityRequested: 2, maxUnitPriceMinor: null, referenceUnitPriceMinor: null, priority: 'normal', unitLabel: '件',
  boothURL: null, boothCustomerNote: null, note: null, executionStatus: 'assigned', resultStatus: 'not_recorded',
};
const waiting: FieldTaskState = { taskId: row.taskId, version: '7', executionStatus: 'assigned', resultStatus: 'not_recorded', provisional: null, purchase: null };
const unrecorded: ReconciliationLine = {
  requestId: row.requestId, taskId: row.taskId, boothId: row.eventBoothId, boothCode: row.boothCode, eventDay: row.eventDay!, dayNumber: 1,
  venueName: row.venueName, hallName: row.hallName, itemName: row.itemName, unitLabel: row.unitLabel, quantityRequested: 2,
  referencePriceMinor: null, plannedMinor: null, correctionMinor: null, actualMinor: null, quantity: null, unitPriceMinor: null,
  resultStatus: null, note: null, customerName: null, customerRef: null, customerSource: null, purchaseId: null, buyerId: null,
  buyerName: null, boughtAt: null, recorderId: null, recorderName: null, reconciledAt: null, reviewRevision: null, proposal: null,
};

function clientReturning(data: unknown, code?: string, requests?: Record<string, unknown>[]): SupabaseClient {
  return {
    auth: { getSession: async () => ({ data: { session: { user: { id: scope.userId }, access_token: 'fixture' } } }) },
    rpc: (_name: string, params: Record<string, unknown>) => {
      requests?.push(params);
      return {
      setHeader() { return this; },
      abortSignal: async () => ({ data, error: code ? { code } : null }),
      };
    },
  } as unknown as SupabaseClient;
}

test('the completion RPC carries only positive integer string versions and accepts historical receipts', async () => {
  const run = (data: unknown) => executeFieldBoothAction(clientReturning(data), scope, 'op', [row], new Map([[row.taskId, waiting]]),
    { type: 'completion', completed: true }, new AbortController().signal);
  const receipt = { operationId: 'op', boothId: row.eventBoothId, changedCount: 1 };
  const versions = { book: '9007199254740999' };
  assert.deepEqual(await run({ ...receipt, taskVersions: versions }), { changedCount: 1, taskVersions: versions });
  assert.deepEqual(await run(receipt), { changedCount: 1 });
  for (const taskVersions of [null, ['2'], '2', { book: 2 }, { book: '0' }, { book: '02' }, { book: '8', other: '-1' }]) {
    assert.deepEqual(await run({ ...receipt, taskVersions }), { changedCount: 1 });
  }
  await assert.rejects(run({ ...receipt, operationId: 'different' }), /尚未确认/);
});

test('signed resolution binds the roster and maps stale versions, incomplete quantities and closed days to definitive errors', async () => {
  const versions = { [row.taskId]: waiting.version };
  const write = { id: 'op', command: boothResolutionCommand(row, 'signed', '1', undefined, versions) };
  assert.deepEqual(write.command, { kind: 'resolve_complete', taskId: row.taskId, boothId: row.eventBoothId, eventDay: row.eventDay,
    legacyTaskId: undefined, revision: '1', resolution: 'signed', taskVersions: versions });
  assert.throws(() => boothResolutionCommand(row, 'signed', '1'), /核对摊位/);
  assert.equal(boothResolutionCommand(row, 'signed', '1', undefined, {}).kind, 'resolve_complete');
  const cancel = boothResolutionCommand(row, 'cancelled', '2', row.taskId, versions);
  assert.equal(cancel.kind, 'resolve');
  assert.equal(cancel.legacyTaskId, row.taskId);
  assert.equal('taskVersions' in cancel, false);
  for (const [code, message] of [
    ['SR101', '请在摊位详情填写少货商品的实购数量，再完成滞后任务。'],
    ['23514', '活动或当天结算已关闭，无法完成摊位任务。'],
    ['PT409', '其他页面已修改这项安排，请重新打开后核对。'],
  ]) {
    await assert.rejects(requestSnapshot(clientReturning(null, code), scope, new AbortController().signal, write), { message, definitive: true });
  }
});

test('older servers reject new purchase commands visibly without sending a legacy fallback', async () => {
  const requests: Record<string, unknown>[] = [];
  const client = clientReturning(null, '22023', requests);
  const signal = new AbortController().signal;
  const action = { type: 'complete_purchase', completed: true } as const;
  await assert.rejects(executeFieldBoothAction(client, scope, 'op', [row], new Map([[row.taskId, waiting]]), action, signal),
    /请刷新页面或等待服务端更新后再完成摊位/);
  const command = boothResolutionCommand(row, 'signed', '1', undefined, { [row.taskId]: waiting.version });
  await assert.rejects(requestSnapshot(client, scope, signal, { command, id: 'resolve' }), {
    message: '请刷新页面或等待服务端更新后再完成摊位并结案。', definitive: true,
  });
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0].p_action, action);
  assert.deepEqual(requests[1].p_command, command);
});

test('any booth or member purchase awaiting sync or review prevents scheduling and signing a return', async () => {
  const member = { ...waiting, taskId: 'sibling' };
  const members = [waiting, member];
  const states = new Map(members.map(s => [s.taskId, s]));
  for (const source of ['purchase', 'completion', 'pending', 'rejected', 'other']) {
    const groupId = row.eventBoothId;
    const entries = new Map([[source === 'purchase' ? groupId : 'other', {}]]);
    const completions = new Map([[source === 'completion' ? groupId : 'other', {}]]);
    const tasks = new Map([[source === 'other' ? 'other-task' : member.taskId, { pending: source === 'pending', rejected: source === 'rejected' }]]);
    const actions = boothDeferralActions(groupId, members, states, { entries, completions }, tasks);
    if (source === 'other') {
      actions.checkSave();
      assert.deepEqual(await actions.completionVersions(async () => undefined), { book: '7', sibling: '7' });
    } else {
      assert.throws(actions.checkSave, /购买记录同步完成后，再安排返摊提醒/);
      await assert.rejects(actions.completionVersions(async () => assert.fail('checked draft before the queue')), /同步完成，再结案/);
    }
  }
});

test('legacy done rows expose the purchase warning and preserve a local draft, while recorded signatures can proceed', async () => {
  const done = { ...waiting, executionStatus: 'done' as const };
  const allocated = { ...done, boothPurchase: { id: 'receipt', pendingAllocation: true, products: [], outcome: 'partial' as const,
    amountMinor: 370, note: '' } };
  const purchase = { ...done, purchase: { id: 'p', quantity: 1, unitPriceMinor: 500, amountMinor: 500, resultStatus: 'partial' as const,
    note: '', recordedBy: scope.userId, recordedAt: '2031-06-01' } };
  const actions = (members: FieldTaskState[]) => boothDeferralActions(row.eventBoothId, members, new Map(members.map(s => [s.taskId, s])),
    { entries: new Map(), completions: new Map() }, new Map());
  for (const state of [done, { ...purchase, executionStatus: 'assigned' as const }]) {
    const guarded = actions([allocated, { ...state, taskId: 'other' }]);
    assert.equal(guarded.alreadyCompleted, false);
    await assert.rejects(guarded.completionVersions(async () => ({ amountMinor: 371 })), /未提交的购买草稿/);
    assert.deepEqual(await guarded.completionVersions(async () => undefined), { book: '7', other: '7' });
  }
  for (const members of [[purchase], [allocated], []]) {
    const signature = actions(members);
    assert.equal(signature.alreadyCompleted, true);
    assert.deepEqual(await signature.completionVersions(async () => assert.fail('unnecessary purchase draft read')), members.length ? { book: '7' } : {});
  }
});

test('a single-item draft permits scheduling but blocks both ways of purchasing the booth', async () => {
  const sibling = { ...waiting, taskId: 'sibling' };
  const rows = [waiting, sibling];
  const local = new Map([[sibling.taskId, { draft: {}, pending: undefined }]]);
  const actions = boothDeferralActions(row.eventBoothId, rows, new Map(rows.map(s => [s.taskId, s])),
    { entries: new Map(), completions: new Map() }, local);
  actions.checkSave();
  const noRead = async () => assert.fail('single-item draft should be checked first');
  await assert.rejects(actions.completionVersions(noRead), /已有的购买草稿或待同步记录/);
  await assert.rejects(checkBoothPurchaseDraft(rows, local, noRead), /已有的购买草稿或待同步记录/);
});

test('quick completion and signing fail closed on an unreadable local purchase draft', async () => {
  const actions = boothDeferralActions(row.eventBoothId, [waiting], new Map([[row.taskId, waiting]]),
    { entries: new Map(), completions: new Map() }, new Map());
  const cause = new Error('IndexedDB read failed');
  const unreadable = async () => { throw cause; };
  const error = { message: '无法核对本机购买草稿，请先打开购买区确认。', cause };
  await assert.rejects(actions.completionVersions(unreadable), error);
  await assert.rejects(checkBoothPurchaseDraft([row], new Map(), unreadable), error);
  await assert.rejects(checkBoothPurchaseDraft([row], new Map(), async () => ({ amountMinor: 375 })), /未提交的购买草稿/);
  await checkBoothPurchaseDraft([row], new Map(), async () => undefined);
});

test('cancelling the indexed sibling reminder dismisses only its notification, signing dismisses all booth members', () => {
  const members = [{ taskId: 'shown' }, { taskId: 'legacy' }];
  assert.deepEqual([...resolvedReminderTaskIds('cancelled', members, 'legacy')], ['legacy']);
  assert.deepEqual([...resolvedReminderTaskIds('signed', members, 'legacy')], ['shown', 'legacy']);
});

test('recorded full purchases leave the missing-record queues and remain on the ledger after reopening', () => {
  const [group] = groupFieldBoothTodos([row]);
  const groups = new Map([[group.id, group]]);
  assert.equal(desktopLedgerStatus(unrecorded), '待记录');
  assert.equal(ledgerStatus(unrecorded), '待记录');
  assert.equal(classifyComparison(comparisonFromLedgerLine(unrecorded)).kind, 'pending');
  assert.equal(matchesBoothPurchaseFilter(group, new Map([[row.taskId, waiting]]), 'pending'), true);
  for (const price of [500, null]) {
    const amount = price === null ? null : price * row.quantityRequested;
    const purchase = { id: 'receipt', quantity: row.quantityRequested, resultStatus: 'purchased' as const,
      unitPriceMinor: price, amountMinor: amount, recordedBy: scope.userId, recordedAt: '2026-11-30', note: '' };
    const states = new Map<string, FieldTaskState>([[row.taskId, { ...waiting, executionStatus: 'done', version: '8', purchase, resultStatus: purchase.resultStatus }]]);
    const ledger = { ...unrecorded, quantity: purchase.quantity, resultStatus: purchase.resultStatus, actualMinor: amount?.toString() ?? null,
      unitPriceMinor: price, referencePriceMinor: price, purchaseId: purchase.id };
    assert.equal(ledgerStatus(ledger), '待核对');
    assert.equal(desktopLedgerStatus(ledger), price === null ? '待补价' : '待核对');
    assert.equal(classifyComparison(comparisonFromLedgerLine(ledger)).kind, 'identical');
    assert.equal(classifyComparison(comparisonFromFieldRow(row, price, states.get(row.taskId))).kind, 'identical');
    assert.equal(matchesBoothPurchaseFilter(group, states, 'pending'), false);
    assert.equal(matchesBoothPurchaseFilter(group, states, 'purchased'), true);
    const reopened = displayBoothCompletions(states, groups, new Map([[group.id, { rows: group.rows, states, target: false, completed: false }]]));
    assert.equal(reopened.get(row.taskId)?.executionStatus, 'assigned');
    assert.equal(reopened.get(row.taskId)?.purchase, purchase);
    assert.equal(reopened.get(row.taskId)?.purchase?.amountMinor, amount);
    assert.equal(matchesBoothPurchaseFilter(group, reopened, 'purchased'), true);
  }
});
