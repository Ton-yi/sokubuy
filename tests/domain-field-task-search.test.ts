import test from 'node:test';
import assert from 'node:assert/strict';
import { matchesFieldTask, taskSearchTerms } from '../src/lib/field-task-search.ts';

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
