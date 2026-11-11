import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isTaskManagementConfirmed,
  readTaskManagementReview,
  setTaskManagementConfirmation,
  startTaskManagementReview,
  taskManagementReviewKey,
  writeTaskManagementReview,
} from '../src/lib/task-management-review.ts';

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
}

const first = { taskId: 'first', version: '1' };
const second = { taskId: 'second', version: '3' };
const key = taskManagementReviewKey('team', 'event', 'person');

test('personal task confirmations persist for only their account and event', () => {
  const storage = memoryStorage();
  assert.equal(readTaskManagementReview(storage, key), null);
  const review = setTaskManagementConfirmation(startTaskManagementReview(), [first, second], true);
  assert.equal(writeTaskManagementReview(storage, key, review), true);
  assert.equal(isTaskManagementConfirmed(readTaskManagementReview(storage, key), first), true);
  for (const otherKey of [
    taskManagementReviewKey('team', 'event', 'another-person'),
    taskManagementReviewKey('team', 'another-event', 'person'),
    taskManagementReviewKey('another-team', 'event', 'person'),
  ]) assert.equal(readTaskManagementReview(storage, otherKey), null);
});

test('restarting clears even confirmations outside the active filter and versions can be reviewed again', () => {
  const review = setTaskManagementConfirmation(startTaskManagementReview(), [first, second], true);
  assert.equal(isTaskManagementConfirmed(review, { ...first, version: '2' }), false);
  const updated = setTaskManagementConfirmation(review, [second], false);
  assert.equal(isTaskManagementConfirmed(updated, first), true);
  assert.equal(isTaskManagementConfirmed(updated, second), false);
  const storage = memoryStorage();
  writeTaskManagementReview(storage, key, review);
  writeTaskManagementReview(storage, key, startTaskManagementReview());
  const reset = readTaskManagementReview(storage, key);
  assert.deepEqual(reset, { confirmations: {} });
  assert.equal(isTaskManagementConfirmed(reset, first), false);
  assert.equal(isTaskManagementConfirmed(reset, second), false);
});

test('invalid or unavailable browser storage cannot mark tasks confirmed', () => {
  const storage = memoryStorage();
  for (const raw of ['null', '{', '{"confirmations":[]}', '{"confirmations":{"first":1}}']) {
    storage.setItem(key, raw);
    assert.equal(readTaskManagementReview(storage, key), null);
  }
  assert.equal(readTaskManagementReview(null, key), null);
  assert.equal(writeTaskManagementReview(null, key, startTaskManagementReview()), false);
  assert.equal(writeTaskManagementReview({ setItem() { throw new Error('unavailable'); } }, key, startTaskManagementReview()), false);
});
