import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { executeFieldOperation } from '../src/lib/field-operations.ts';
import { createFieldPurchaseRecovery, FieldPurchasePendingError, FieldPurchaseStorageError,
  type PurchaseDraftInput, type PurchaseRecordCommand } from '../src/lib/field-purchase-recovery.ts';

class BrowserStorage {
  items = new Map<string, string>();
  get length() { return this.items.size; }
  key(index: number) { return [...this.items.keys()][index] ?? null; }
  getItem(key: string) { return this.items.get(key) ?? null; }
  setItem(key: string, value: string) { this.items.set(key, value); }
  removeItem(key: string) { this.items.delete(key); }
}

const scope = { projectRef: 'project', userId: 'user', teamId: 'team', eventId: 'event' };
const input: PurchaseDraftInput = { version: '5', quantity: '２', price: '', note: '已经买到，稍后补价', cancelled: false };
const record: PurchaseRecordCommand = { type: 'record', taskId: 'task', version: '5', quantity: 2,
  unitPriceMinor: null, note: input.note, resultStatus: 'purchased' };

test('typing restores raw fields after reopen and stays separate across project, account, team and activity', () => {
  const storage = new BrowserStorage();
  const opened = createFieldPurchaseRecovery(scope, storage);
  const previous = opened.saveDraft('task', 'first-editor', { ...input, note: '' });
  const draft = opened.saveDraft('task', 'first-editor', input, previous);
  const reopened = createFieldPurchaseRecovery(scope, storage);
  assert.deepEqual(reopened.drafts('task'), [draft]);
  assert.deepEqual(reopened.attempts(), []);
  for (const dimension of ['projectRef', 'userId', 'teamId', 'eventId'] as const) {
    const another = createFieldPurchaseRecovery({ ...scope, [dimension]: 'another' }, storage);
    assert.deepEqual(another.drafts(), []);
    assert.deepEqual(another.attempts(), []);
  }
});

test('a lost response reopens with the exact operation ID and command until the receipt is accepted', () => {
  const storage = new BrowserStorage();
  const first = createFieldPurchaseRecovery(scope, storage);
  const typed = first.saveDraft('task', 'editor', input);
  const submitted = { ...record };
  const queued = first.queue(submitted, typed);
  submitted.note = '调用方修改了表单';
  assert.deepEqual(queued.command, record);
  const reopened = createFieldPurchaseRecovery(scope, storage);
  assert.deepEqual(reopened.attempts(), [queued]);
  assert.deepEqual(reopened.queue({ ...record }, typed), queued);
  assert.throws(() => reopened.queue({ ...record, note: 'changed' }), FieldPurchasePendingError);
  reopened.confirm(queued);
  assert.deepEqual(first.attempts(), []);
  assert.deepEqual(first.drafts('task'), []);
});

test('a transient failure is shown only after an attempt and survives reopening without changing its command', () => {
  const storage = new BrowserStorage();
  const opened = createFieldPurchaseRecovery(scope, storage);
  const queued = opened.queue(record, undefined, 'recoverable-request');
  assert.equal(queued.error, undefined);
  assert.equal(queued.failedAt, undefined);
  opened.fail(queued, '服务器未及时响应，请重试。');
  const reopened = createFieldPurchaseRecovery(scope, storage);
  const [pending] = reopened.attempts();
  assert.equal(pending.id, queued.id);
  assert.equal(pending.status, 'pending');
  assert.equal(pending.error, '服务器未及时响应，请重试。');
  assert.ok(typeof pending.failedAt === 'number' && pending.failedAt >= queued.createdAt);
  assert.deepEqual(pending.command, record);
  assert.deepEqual(reopened.queue(record), pending);
  reopened.reject(pending, '任务资料有更新。');
  reopened.fail(pending, '已过时的失败通知。');
  assert.deepEqual(reopened.attempts(), [{ ...queued, status: 'rejected', error: '任务资料有更新。' }]);
  reopened.discardRejected(pending);
  assert.deepEqual(reopened.attempts(), []);
});

test('an accepted legacy purchase receipt missing taskVersion resumes through the original operation', async () => {
  const recovery = createFieldPurchaseRecovery(scope, new BrowserStorage());
  const command = { ...record, version: '9007199254740993' };
  const attempt = recovery.queue(command, undefined, 'existing-operation');
  const legacyReceipt = { revision: '57', taskId: record.taskId, purchaseId: 'already-saved' };
  const client = {
    rpc(name: string, params: Record<string, unknown>) {
      assert.equal(name, 'field_command');
      assert.equal(params.p_operation_id, attempt.id);
      assert.deepEqual(params.p_command, command);
      return Promise.resolve({ data: legacyReceipt, error: null });
    },
  } as unknown as SupabaseClient;
  const receipt = await executeFieldOperation(client, scope.teamId, scope.eventId, attempt.id, attempt.command);
  assert.deepEqual(receipt, { ...legacyReceipt, taskVersion: '9007199254740994' });
  recovery.confirm(attempt);
  assert.deepEqual(recovery.attempts(), []);
  assert.deepEqual(recovery.drafts(), []);
});

test('an inconsistent or incomplete purchase receipt leaves its operation unconfirmed', async () => {
  const receipt = { revision: '57', taskId: record.taskId, purchaseId: 'saved', taskVersion: '6' };
  for (const data of [{ ...receipt, taskId: 'other' }, { ...receipt, taskVersion: '7' }, { ...receipt, purchaseId: '' }]) {
    const client = { rpc: () => Promise.resolve({ data, error: null }) } as unknown as SupabaseClient;
    await assert.rejects(executeFieldOperation(client, scope.teamId, scope.eventId, 'operation', record), /服务器回执暂未确认/);
  }
});

test('a conflict keeps the original quick submission for review until it is explicitly replaced', () => {
  const storage = new BrowserStorage();
  const opened = createFieldPurchaseRecovery(scope, storage);
  const pending = opened.queue(record, undefined, 'retained-request-id');
  opened.discardRejected(pending);
  assert.equal(opened.attempts()[0].status, 'pending');
  opened.reject(pending, '任务已由队友更新。');
  const reopened = createFieldPurchaseRecovery(scope, storage);
  assert.deepEqual(reopened.attempts(), [{ ...pending, status: 'rejected', error: '任务已由队友更新。' }]);
  assert.equal(reopened.drafts('task')[0].quantity, '2');
  const corrected = reopened.saveDraft('task', 'new-editor', { ...input, version: '6' }, pending.draft);
  reopened.discardRejected(reopened.attempts()[0]);
  assert.deepEqual(reopened.attempts(), []);
  assert.deepEqual(reopened.drafts('task'), [corrected]);
});

test('a receipt from another tab removes its submitted draft and preserves later or unrelated edits', () => {
  const storage = new BrowserStorage();
  const first = createFieldPurchaseRecovery(scope, storage);
  const second = createFieldPurchaseRecovery(scope, storage);
  const submitted = first.saveDraft('task', 'first-editor', input);
  const pending = first.queue(record, submitted);
  const newer = second.saveDraft('task', 'second-editor', { ...input, note: '后来修改' }, submitted);
  const other = second.saveDraft('other-task', 'second-editor', { ...input, note: '另一项任务' });
  first.confirm(pending);
  second.reject(pending, '任务已更新。');
  assert.deepEqual(second.drafts('task'), [newer]);
  assert.deepEqual(second.drafts('other-task'), [other]);
  assert.deepEqual(second.attempts(), []);
});

test('a later successful queue preserves exact submitted inputs even if the last draft save failed', () => {
  const storage = new BrowserStorage();
  const opened = createFieldPurchaseRecovery(scope, storage);
  const previous = opened.saveDraft('task', 'editor', { ...input, note: '之前的输入' });
  const pending = opened.queue(record, previous);
  assert.notEqual(pending.draft.stamp, previous.stamp);
  const reopened = createFieldPurchaseRecovery(scope, storage);
  assert.deepEqual(reopened.drafts('task')[0], pending.draft);
  assert.equal(reopened.drafts('task')[0].note, record.note);
  reopened.confirm(pending);
  assert.deepEqual(reopened.drafts('task'), [previous]);
});

test('read-only or unavailable storage reports failure so offline input is not presented as saved', () => {
  const disabled = createFieldPurchaseRecovery(scope, null);
  assert.throws(() => disabled.drafts(), FieldPurchaseStorageError);
  const storage = new BrowserStorage();
  storage.setItem = () => { throw new Error('quota'); };
  const readOnly = createFieldPurchaseRecovery(scope, storage);
  assert.throws(() => readOnly.saveDraft('task', 'editor', input), FieldPurchaseStorageError);
  assert.throws(() => readOnly.queue(record), FieldPurchaseStorageError);
  assert.deepEqual(readOnly.attempts(), []);
});

test('another replay for the same scope skips while the first is sending', async () => {
  const storage = new BrowserStorage();
  const first = createFieldPurchaseRecovery(scope, storage);
  const second = createFieldPurchaseRecovery(scope, storage);
  let finish!: (value: string) => void;
  const sending = new Promise<string>(resolve => { finish = resolve; });
  const run = first.withReplayLock(() => sending);
  assert.equal(await second.withReplayLock(async () => 'unexpected'), undefined);
  finish('confirmed');
  assert.equal(await run, 'confirmed');
  assert.equal(await second.withReplayLock(async () => 'next'), 'next');
});

test('a slow purchase does not take the replay lock for another task', async () => {
  const storage = new BrowserStorage();
  const first = createFieldPurchaseRecovery(scope, storage);
  const second = createFieldPurchaseRecovery(scope, storage);
  let finish!: () => void;
  const sending = new Promise<void>(resolve => { finish = resolve; });
  const run = first.withReplayLock(() => sending, 'slow-task');
  assert.equal(await second.withReplayLock(async () => 'unexpected', 'slow-task'), undefined);
  assert.equal(await second.withReplayLock(async () => 'confirmed', 'another-task'), 'confirmed');
  finish();
  await run;
});
