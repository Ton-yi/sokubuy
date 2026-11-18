import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  afterBoothCompletion, boothCompletionReflected, BoothOutboxConflict, enqueueBoothCompletion, enqueueBoothPurchase,
  type BoothCompletionAttempt, type BoothPurchaseAttempt,
} from '../src/lib/field-booth-outbox.ts';
import type { FieldTaskState } from '../src/lib/field-operations.ts';

function state(taskId: string, version: string, executionStatus: FieldTaskState['executionStatus']): FieldTaskState {
  return { taskId, version, executionStatus, resultStatus: 'partial', provisional: 'unavailable',
    purchase: { id: 'receipt', quantity: 2, unitPriceMinor: 475, amountMinor: 950, note: '原记录', resultStatus: 'partial',
      recordedBy: 'buyer', recordedAt: '2026-11-17T12:00:00Z' } };
}

const buying = state('a', '9007199254740995', 'buying');
const done = state('b', '8', 'done');
function attempt(id: string, completed: boolean, tasks: FieldTaskState[] = [buying]): BoothCompletionAttempt {
  return { key: 'group-key', scope: 'account/event/completion', id, groupId: 'group', rows: [],
    states: new Map(tasks.map(task => [task.taskId, task])), kind: 'completion', completed, target: completed };
}
const legacyPurchase: BoothPurchaseAttempt = { key: 'group-key', scope: 'account/event', id: 'purchase-id', groupId: 'group',
  rows: [], states: new Map(), draft: { outcome: 'partial', note: '购买草稿', amountMinor: 950, products: [], images: [] } };

test('legacy purchase entries replay with their original shape and exclude new completion entries', () => {
  assert.equal(enqueueBoothPurchase(legacyPurchase, { ...legacyPurchase }), legacyPurchase);
  assert.throws(() => enqueueBoothCompletion(legacyPurchase, attempt('toggle', true)), BoothOutboxConflict);
  assert.throws(() => enqueueBoothPurchase(attempt('toggle', true), legacyPurchase), BoothOutboxConflict);
  assert.equal(Object.hasOwn(legacyPurchase, 'kind'), false);
});

test('offline toggles cancel before dispatch, preserving any in-progress status and purchase', () => {
  const first = attempt('finish', true);
  assert.equal(enqueueBoothCompletion(undefined, first), first);
  assert.equal(enqueueBoothCompletion(first, attempt('same', true)), first);
  assert.equal(enqueueBoothCompletion(first, attempt('undo', false)), undefined);
  assert.equal(buying.executionStatus, 'buying');
  assert.equal(enqueueBoothCompletion(attempt('open', false, [done]), attempt('restore', true)), undefined);
});

test('a mixed booth retains the original members and versions for the latest explicit offline target', () => {
  const first = attempt('finish', true, [done, buying]);
  const latest = enqueueBoothCompletion(first, attempt('undo', false, [state('a', '30', 'assigned')]));
  assert.equal(latest?.id, 'undo');
  assert.equal(latest?.target, false);
  assert.equal(latest?.states, first.states);
  assert.equal(latest?.states.size, 2);
});

test('an in-flight or ambiguous receipt stays immutable until it is acknowledged', () => {
  const sent = { ...attempt('finish', true, [buying, done]), sent: true, error: '连接中断' };
  const undo = enqueueBoothCompletion(sent, attempt('other-tab', false))!;
  assert.equal(undo.id, 'finish');
  assert.equal(undo.target, true);
  assert.equal(undo.completed, false);
  assert.equal(undo.states, sent.states);
  const follow = afterBoothCompletion(undo)!;
  assert.notEqual(follow.id, undo.id);
  assert.equal(follow.sent, false);
  assert.equal(follow.error, undefined);
  assert.equal(follow.target, false);
  assert.deepEqual(follow.states.get('a'), { ...buying, executionStatus: 'done', version: '9007199254740996' });
  assert.equal(follow.states.get('b'), done);
  assert.equal(afterBoothCompletion(structuredClone(follow)), undefined);
  const restoreBeforeFollowUpSends = enqueueBoothCompletion(follow, attempt('again', true));
  assert.equal(restoreBeforeFollowUpSends, undefined);
  const again = enqueueBoothCompletion(undo, attempt('again', true))!;
  assert.equal(again.id, sent.id);
  assert.equal(afterBoothCompletion(again), undefined);
});

test('reopening advances only done members and leaves progress untouched for other members', () => {
  const undo = { ...attempt('open', false, [done, buying]), sent: true, completed: true };
  const follow = afterBoothCompletion(undo)!;
  assert.deepEqual(follow.states.get('b'), { ...done, version: '9', executionStatus: 'assigned' });
  assert.equal(follow.states.get('a'), buying);
});

test('a successful receipt keeps its projection for stale reads; a later edit supersedes it', () => {
  const confirmed = { ...attempt('finish', true, [buying, done]), sent: true, acknowledged: true };
  const current = new Map(confirmed.states);
  assert.equal(boothCompletionReflected(confirmed, current), false);
  current.set('a', { ...buying, version: '9007199254740996' });
  assert.equal(boothCompletionReflected(confirmed, current), false);
  current.set('a', { ...buying, version: '9007199254740996', executionStatus: 'done' });
  assert.equal(boothCompletionReflected(confirmed, current), true);
  current.set('a', { ...buying, version: '9007199254740997', executionStatus: 'assigned' });
  assert.equal(boothCompletionReflected(confirmed, current), true);
  const reopen = enqueueBoothCompletion(confirmed, attempt('new', false))!;
  assert.equal(reopen.target, false);
  assert.notEqual(reopen.id, confirmed.id);
  assert.equal(reopen.sent, false);
  assert.equal(reopen.acknowledged, false);
  assert.equal(reopen.states.get('a')?.version, '9007199254740996');
});

test('a rejection requires explicit review, a new operation ID and current server versions', () => {
  const rejected = { ...attempt('stale', true), sent: true, rejected: '任务版本已变化' };
  const reviewed = attempt('reviewed', true, [state('a', '40', 'assigned')]);
  assert.throws(() => enqueueBoothCompletion(rejected, reviewed), BoothOutboxConflict);
  assert.throws(() => enqueueBoothCompletion(rejected, reviewed, 'another-tab'), BoothOutboxConflict);
  assert.throws(() => enqueueBoothCompletion(rejected, { ...reviewed, id: 'stale' }, 'stale'), BoothOutboxConflict);
  assert.throws(() => enqueueBoothCompletion(undefined, reviewed, 'stale'), BoothOutboxConflict);
  assert.equal(enqueueBoothCompletion(rejected, reviewed, 'stale'), reviewed);
});

test('a newer full snapshot can remove an acknowledged member and explicitly complete someone else’s reopened task', () => {
  const accepted = { ...attempt('old', true, [buying, done]), baseRevision: '20', sent: true, acknowledged: true };
  const current = new Map([['a', { ...buying, version: '9007199254740996', executionStatus: 'done' as const }]]);
  assert.equal(boothCompletionReflected(accepted, current, '19'), false);
  assert.equal(boothCompletionReflected(accepted, current, '20'), false);
  assert.equal(boothCompletionReflected(accepted, current, '21'), true);
  const newer = { ...buying, version: '9007199254740997' };
  const explicit = { ...attempt('finish-again', true, [newer]), baseRevision: '23' };
  const next = enqueueBoothCompletion(accepted, explicit)!;
  assert.equal(next.id, 'finish-again');
  assert.deepEqual([...next.states.values()], [newer]);
  assert.equal(next.target, true);
  assert.equal(next.sent, false);
});
