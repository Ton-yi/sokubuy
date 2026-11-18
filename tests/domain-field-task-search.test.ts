import test from 'node:test';
import assert from 'node:assert/strict';
import { fieldTodoCandidates, matchesBoothPurchaseFilter, matchesFieldTask, taskSearchTerms } from '../src/lib/field-task-search.ts';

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
  assert.equal(fieldTodoCandidates(rows, dayRows, { ...scope, inDeferred: true }), rows);
});
