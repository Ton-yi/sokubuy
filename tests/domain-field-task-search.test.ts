import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cyclePurchaseStatusFilter, fieldTodoCandidates, isPurchaseStatusFilterEmpty, matchesBoothPurchaseFilter,
  matchesFieldTask, matchesPurchaseFilterValue, matchesUnallocatedPurchaseFilter, purchaseStatusFilterSummary,
  taskSearchTerms, type PurchaseStatusFilter,
} from '../src/lib/field-task-search.ts';

const task = {
  boothCode: '東Ａ－１２', itemName: '画集', customerName: '第一组', hallName: '東１', venueName: 'Big Sight',
  note: null, boothCustomerNote: '附赠明信片', executionStatus: 'assigned', resultStatus: 'not_recorded',
} as const;

test('field search matches full-width booth and combines item and comment terms', () => {
  const terms = taskSearchTerms('A-12　画集 买错');
  assert.equal(matchesFieldTask(task, undefined, terms, 'all', ['买错']), true);
  assert.equal(matchesFieldTask(task, undefined, terms, 'all'), false);
  assert.equal(matchesFieldTask(task, undefined, taskSearchTerms('明信片'), 'all'), true);
  assert.equal(matchesFieldTask({ ...task, boothTaskNote: { text: '摊位正门排队', images: [], version: '1' } },
    undefined, taskSearchTerms('第一组 排队'), 'all'), true);
  assert.equal(matchesFieldTask({ ...task, boothCode: 'T02ab', joinedBoothCodes: ['T02a', 'T02b'] },
    undefined, taskSearchTerms('T02b 画集'), 'all'), true);
  assert.equal(matchesFieldTask({ ...task, boothName: '月見　研究会' },
    undefined, taskSearchTerms('月見 研究会 画集'), 'all'), true);
});

test('field search distinguishes provisional and recorded purchase statuses', () => {
  assert.equal(matchesFieldTask(task, {
    executionStatus: 'assigned', resultStatus: 'not_recorded', provisional: 'partial', purchase: null,
  }, [], 'partial'), true);
  assert.equal(matchesFieldTask(task, {
    executionStatus: 'assigned', resultStatus: 'not_recorded', provisional: 'unavailable', purchase: null,
  }, [], 'purchased'), false);
  assert.equal(matchesFieldTask({ ...task, executionStatus: 'done', resultStatus: 'purchased' }, undefined, [], 'pending'), false);
  assert.equal(matchesFieldTask({ ...task, executionStatus: 'done', resultStatus: 'purchased' }, undefined, [], 'purchased'), true);
});

test('a booth shortage awaiting allocation is searchable before customer results exist', () => {
  const result: Parameters<typeof matchesFieldTask>[1] = { executionStatus: 'done', resultStatus: 'not_recorded', provisional: null, purchase: null,
    boothPurchase: { id: 'receipt', outcome: 'partial', amountMinor: 300, note: '作者手渡', products: [], pendingAllocation: true } };
  assert.equal(matchesFieldTask(task, result, taskSearchTerms('手渡'), 'partial'), true);
  assert.equal(matchesFieldTask(task, result, [], 'purchased'), false);
  assert.equal(matchesFieldTask(task, result, [], 'pending'), false);
});

test('a mixed final allocation stays a single booth shortage and retains the two customer results', () => {
  const a = { ...task, taskId: 'a', quantityRequested: 1, executionStatus: 'done', resultStatus: 'purchased' } as const;
  const b = { ...a, taskId: 'b', resultStatus: 'unavailable' } as const;
  const group = { rows: [a, b] };
  assert.equal(matchesBoothPurchaseFilter(group, undefined, 'partial'), true);
  for (const filter of ['purchased', 'unavailable', 'pending'] as const) assert.equal(matchesBoothPurchaseFilter(group, undefined, filter), false);
  assert.equal(matchesFieldTask(a, undefined, [], 'purchased'), true);
  assert.equal(matchesFieldTask(b, undefined, [], 'unavailable'), true);
  assert.equal(matchesBoothPurchaseFilter({ rows: [a, { ...b, executionStatus: 'assigned', resultStatus: 'not_recorded' }] }, undefined, 'pending'), true);
  assert.equal(matchesBoothPurchaseFilter({ rows: [a, a] }, undefined, 'purchased'), true);
  assert.equal(matchesBoothPurchaseFilter({ rows: [b, b] }, undefined, 'unavailable'), true);
});

test('default todo follows the exact map instead of other maps on the same day', () => {
  const east = { eventMapId: 'east', boothCode: 'A-01' };
  const west = { eventMapId: 'west', boothCode: 'A-01' };
  const moved = { eventMapId: 'west', boothCode: 'A-02', boothIsMapped: false };
  const dayRows = [east, west, moved];
  const scope = { mapId: 'east', inDeferred: false, searchTerms: [], assignedToMe: false };
  assert.deepEqual(fieldTodoCandidates(dayRows, dayRows, scope), [east]);
  assert.deepEqual(fieldTodoCandidates(dayRows, dayRows, { ...scope, mapId: 'west', purchaseFilter: 'pending' }), [west, moved]);
  assert.deepEqual(fieldTodoCandidates(dayRows, dayRows, { ...scope, mapId: 'empty' }), []);
});

test('explicit todo filters and days without a map retain the day scope', () => {
  const dayRows = [{ eventMapId: 'east' }, { eventMapId: 'west' }, { eventMapId: '' }];
  const rows = [...dayRows, { eventMapId: 'other-day' }];
  const scope = { mapId: 'east', inDeferred: false, searchTerms: [], assignedToMe: false };
  assert.equal(fieldTodoCandidates(rows, dayRows, { ...scope, searchTerms: ['A-01'] }), dayRows);
  assert.equal(fieldTodoCandidates(rows, dayRows, { ...scope, purchaseFilter: 'all' }), dayRows);
  assert.equal(fieldTodoCandidates(rows, dayRows, { ...scope, purchaseFilter: 'purchased' }), dayRows);
  assert.equal(fieldTodoCandidates(rows, dayRows, { ...scope, assignedToMe: true }), dayRows);
  assert.equal(fieldTodoCandidates(rows, dayRows, { ...scope, dayWithoutMap: '2026-11-17' }), dayRows);
  assert.equal(fieldTodoCandidates(rows, dayRows, { ...scope, inDeferred: true }), dayRows);
});

test('each purchase status cycles independently and clears the filter on the last removal', () => {
  const first = cyclePurchaseStatusFilter(undefined, 'pending');
  assert.deepEqual(first, { pending: 'include' });
  const both = cyclePurchaseStatusFilter(first, 'partial');
  assert.deepEqual(both, { pending: 'include', partial: 'include' });
  const excluded = cyclePurchaseStatusFilter(both, 'pending');
  assert.deepEqual(excluded, { pending: 'exclude', partial: 'include' });
  const remaining = cyclePurchaseStatusFilter(excluded, 'pending');
  assert.deepEqual(remaining, { partial: 'include' });
  assert.deepEqual(both, { pending: 'include', partial: 'include' });
  assert.equal(cyclePurchaseStatusFilter(cyclePurchaseStatusFilter(remaining, 'partial'), 'partial'), undefined);
});

test('empty status filters match everything and legacy strings still select one status', () => {
  for (const filter of [undefined, 'all', {}, { pending: undefined }] as const) {
    assert.equal(isPurchaseStatusFilterEmpty(filter), true);
    assert.equal(matchesPurchaseFilterValue(() => assert.fail('empty filter evaluated a status'), filter), true);
    assert.equal(purchaseStatusFilterSummary(filter), undefined);
  }
  for (const filter of ['partial', { partial: 'include' }, { partial: 'exclude' }] as const) {
    assert.equal(isPurchaseStatusFilterEmpty(filter), false);
  }
  assert.equal(matchesPurchaseFilterValue(key => key === 'purchased', 'purchased'), true);
  assert.equal(matchesPurchaseFilterValue(key => key === 'purchased', 'partial'), false);
});

test('booth and row filters accept any included status and veto every excluded status', () => {
  const pending = { ...task, taskId: 'pending', quantityRequested: 1 };
  const partial = { ...pending, taskId: 'partial' };
  const purchased = { ...pending, taskId: 'purchased', executionStatus: 'done', resultStatus: 'purchased' } as const;
  const unavailable = { ...purchased, taskId: 'unavailable', resultStatus: 'unavailable' } as const;
  const rows = [pending, partial, purchased, unavailable];
  // A provisional shortage still has pending execution, so it can hit both sides of a filter.
  const states = new Map([[partial.taskId, {
    executionStatus: 'assigned', provisional: 'partial', resultStatus: 'not_recorded', purchase: null,
  } as const]]);
  const cases: [PurchaseStatusFilter, string[]][] = [
    [{ partial: 'include', purchased: 'include' }, ['partial', 'purchased']],
    [{ partial: 'exclude', purchased: 'exclude' }, ['pending', 'unavailable']],
    [{ pending: 'include', partial: 'exclude' }, ['pending']],
    [{ partial: 'include', pending: 'exclude' }, []],
  ];
  for (const [filter, expected] of cases) {
    assert.deepEqual(rows.filter(row => matchesBoothPurchaseFilter({ rows: [row] }, states, filter)).map(row => row.taskId), expected);
    assert.deepEqual(rows.filter(row => matchesFieldTask(row, states.get(row.taskId), [], filter)).map(row => row.taskId), expected);
  }

  const mixed = { rows: [purchased, unavailable] };
  const shortage: PurchaseStatusFilter = { partial: 'include', purchased: 'exclude' };
  assert.equal(matchesBoothPurchaseFilter(mixed, states, shortage), true);
  assert.equal(matchesFieldTask(purchased, undefined, [], shortage), false);
  assert.equal(matchesFieldTask(unavailable, undefined, [], shortage), false);
  assert.equal(matchesFieldTask(partial, states.get(partial.taskId), ['评论'], shortage), false);
  assert.equal(matchesFieldTask(partial, states.get(partial.taskId), ['评论'], shortage, ['现场评论']), true);
});

test('unallocated quantities use purchased above zero and unavailable otherwise', () => {
  const quantities = [2, 0, -1];
  const filter = (value: Parameters<typeof matchesUnallocatedPurchaseFilter>[1]) =>
    quantities.filter(quantity => matchesUnallocatedPurchaseFilter(quantity, value));
  assert.deepEqual(filter(undefined), quantities);
  assert.deepEqual(filter('purchased'), [2]);
  assert.deepEqual(filter('unavailable'), [0, -1]);
  assert.deepEqual(filter({ partial: 'include' }), []);
  assert.deepEqual(filter({ purchased: 'include', unavailable: 'include' }), quantities);
  assert.deepEqual(filter({ purchased: 'exclude' }), [0, -1]);
  assert.deepEqual(filter({ unavailable: 'exclude', purchased: 'include' }), [2]);
});

test('purchase filter summary orders labels by the menu and prefixes only the exclusions', () => {
  assert.equal(purchaseStatusFilterSummary('purchased'), '买全');
  assert.equal(purchaseStatusFilterSummary({ partial: 'include', pending: 'include' }), '待处理、少货');
  assert.equal(purchaseStatusFilterSummary({ cancelled: 'exclude' }), '排除已取消');
  assert.equal(purchaseStatusFilterSummary({
    unavailable: 'exclude', partial: 'include', purchased: 'exclude', pending: 'include',
  }), '待处理、少货 · 排除买全、无货');
});

test('only empty and pending-only composite filters retain the default current-map scope', () => {
  const dayRows = [{ eventMapId: 'east' }, { eventMapId: 'west' }];
  const scope = { mapId: 'west', inDeferred: false, searchTerms: [], assignedToMe: false };
  for (const purchaseFilter of [undefined, {}, 'pending', { pending: 'include' }] as const) {
    assert.deepEqual(fieldTodoCandidates(dayRows, dayRows, { ...scope, purchaseFilter }), [dayRows[1]]);
  }
  for (const purchaseFilter of ['all', { partial: 'include' }, { pending: 'exclude' }, { purchased: 'exclude' },
    { pending: 'include', partial: undefined }, { pending: 'include', partial: 'include' },
    { pending: 'include', cancelled: 'exclude' }] as const) {
    assert.equal(fieldTodoCandidates(dayRows, dayRows, { ...scope, purchaseFilter }), dayRows);
  }
});
