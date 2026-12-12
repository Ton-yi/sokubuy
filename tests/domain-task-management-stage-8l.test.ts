import test from 'node:test';
import assert from 'node:assert/strict';
import type { SupabaseClient } from '@supabase/supabase-js';
import { readFileSync } from 'node:fs';
import { saveTaskLocation } from '../src/lib/field-task-location.ts';
import {
  buildTaskRemoveCommand,
  classifyTasksForDeletion,
  chunkLocationItems,
  groupBoothTasksByCustomer,
  customerOrderPictures,
  inlineAddSubmitButtonLabel,
  countCustomerTaskFrequencies,
  summarizeTransactedDeleteTask,
} from '../src/lib/task-management-stage-8l.ts';
import {
  readLastSelectedCustomerName,
  writeLastSelectedCustomerName,
  sortCustomerCandidates,
  type CustomerSelectionScope,
} from '../src/lib/customer-selection-memory.ts';
import { fieldOrderNotes } from '../src/lib/field-order-notes.ts';
import type { ManagedTask } from '../src/lib/task-management.ts';

function createMockTask(overrides: {
  taskId: string;
  customerName?: string;
  itemName?: string;
  quantityRequested?: number;
  priority?: 'normal' | 'high' | 'low';
  eventDay?: string | null;
  version?: string;
  purchase?: unknown;
  resultStatus?: string;
  executionStatus?: string;
  boothPurchase?: unknown;
  settlementFrozen?: boolean;
  settlementLocationLocked?: boolean;
}): ManagedTask {
  return {
    row: {
      taskId: overrides.taskId,
      teamId: 'team-1',
      eventId: 'event-1',
      eventBoothId: 'booth-1',
      boothCode: 'A01a',
      boothName: 'Circle Alpha',
      hallName: 'East 1',
      venueName: 'Tokyo Big Sight',
      eventDay: overrides.eventDay ?? '2026-12-30',
      customerName: overrides.customerName ?? 'Alice',
      itemName: overrides.itemName ?? 'Book 1',
      quantityRequested: overrides.quantityRequested ?? 1,
      priority: overrides.priority ?? 'normal',
      sourceRequestId: 'req-1',
      importedOrderNote: null,
      boothTaskNote: null,
    } as any,
    state: {
      taskId: overrides.taskId,
      version: overrides.version ?? 'v1',
      executionStatus: overrides.executionStatus ?? 'assigned',
      resultStatus: overrides.resultStatus ?? 'not_recorded',
      purchase: overrides.purchase ?? null,
      boothPurchase: overrides.boothPurchase ?? null,
      settlementFrozen: overrides.settlementFrozen ?? false,
      settlementLocationLocked: overrides.settlementLocationLocked ?? false,
      assigneeIds: [],
    } as any,
  };
}

test('Item #2: classifyTasksForDeletion separates plain deletable, transacted-confirmable, and settlement-locked tasks', () => {
  const t1 = createMockTask({ taskId: 't1', eventDay: '2026-12-29' }); // plain deletable
  const t2 = createMockTask({ taskId: 't2', eventDay: '2026-12-29', purchase: { id: 'p1', quantity: 2, amountMinor: 2000, unitPriceMinor: 1000, resultStatus: 'purchased' } }); // unlocked transacted
  const t3 = createMockTask({ taskId: 't3', eventDay: '2026-12-29', resultStatus: 'unavailable' }); // unlocked recorded result
  const t4 = createMockTask({ taskId: 't4', eventDay: '2026-12-29', settlementFrozen: true, purchase: { id: 'p4', quantity: 1, amountMinor: 500, unitPriceMinor: 500, resultStatus: 'purchased' } }); // settlement frozen WINS over purchase
  const t5 = createMockTask({ taskId: 't5', eventDay: '2026-12-30' }); // locked day
  const t6 = createMockTask({ taskId: 't6', eventDay: '2026-12-29', settlementLocationLocked: true }); // settlement location locked
  const t7 = createMockTask({ taskId: 't7', eventDay: '2026-12-29', executionStatus: 'done' }); // done without purchase -> transacted confirmable
  const t8 = createMockTask({ taskId: 't8', eventDay: '2026-12-30', purchase: { id: 'p8', quantity: 1, amountMinor: 1000, unitPriceMinor: 1000, resultStatus: 'purchased' } }); // locked day WINS over purchase

  // Plain only
  const resAll = classifyTasksForDeletion([t1]);
  assert.equal(resAll.canDeleteAll, true);
  assert.equal(resAll.canDeletePartial, false);
  assert.equal(resAll.requiresTransactedConfirmation, false);
  assert.deepEqual(resAll.deletable.map(t => t.row.taskId), ['t1']);
  assert.equal(resAll.transactedDeletableTasks.length, 0);
  assert.deepEqual(resAll.allDeletable.map(t => t.row.taskId), ['t1']);
  assert.equal(resAll.settlementLockedTasks.length, 0);
  assert.equal(resAll.protectedTasks.length, 0);

  // Unlocked transacted single task -> deletable with Scheme B confirmation
  const resTransacted = classifyTasksForDeletion([t2]);
  assert.equal(resTransacted.canDeleteAll, true);
  assert.equal(resTransacted.canDeletePartial, false);
  assert.equal(resTransacted.requiresTransactedConfirmation, true);
  assert.equal(resTransacted.deletable.length, 0);
  assert.deepEqual(resTransacted.transactedDeletableTasks.map(t => t.row.taskId), ['t2']);
  assert.deepEqual(resTransacted.allDeletable.map(t => t.row.taskId), ['t2']);
  assert.equal(resTransacted.settlementLockedTasks.length, 0);

  // Mixed batch: settlement locks always win even when task also has purchase
  const resMixed = classifyTasksForDeletion([t1, t2, t3, t4, t5, t6, t7, t8], ['2026-12-30']);
  assert.equal(resMixed.canDeleteAll, false);
  assert.equal(resMixed.canDeletePartial, true);
  assert.equal(resMixed.requiresTransactedConfirmation, true);
  assert.deepEqual(resMixed.deletable.map(t => t.row.taskId), ['t1']);
  assert.deepEqual(resMixed.transactedDeletableTasks.map(t => t.row.taskId), ['t2', 't3', 't7']);
  assert.deepEqual(resMixed.allDeletable.map(t => t.row.taskId), ['t1', 't2', 't3', 't7']);
  assert.deepEqual(resMixed.settlementLockedTasks.map(x => x.task.row.taskId), ['t4', 't5', 't6', 't8']);
  assert.equal(resMixed.protectedTasks.length, 4);

  // Only settlement-locked tasks -> nothing deletable
  const resNone = classifyTasksForDeletion([t4, t5, t6], ['2026-12-30']);
  assert.equal(resNone.canDeleteAll, false);
  assert.equal(resNone.canDeletePartial, false);
  assert.equal(resNone.requiresTransactedConfirmation, false);
  assert.equal(resNone.allDeletable.length, 0);
  assert.equal(resNone.settlementLockedTasks.length, 3);
});

test('Scheme B delete helpers summarize transacted tasks and assemble remove commands accurately', () => {
  const plain = createMockTask({ taskId: 'plain-1', eventDay: '2026-12-29', version: '10' });
  const bought = createMockTask({
    taskId: 'bought-1',
    eventDay: '2026-12-29',
    version: '11',
    customerName: '小鸟游',
    itemName: '新刊套组',
    purchase: { id: 'p1', quantity: 2, unitPriceMinor: 1000, amountMinor: 2000, resultStatus: 'purchased' },
  });
  const unitFallback = createMockTask({
    taskId: 'bought-2',
    eventDay: '2026-12-29',
    version: '12',
    purchase: { id: 'p2', quantity: 3, unitPriceMinor: 500, amountMinor: null, resultStatus: 'partial' },
  });
  const unavail = createMockTask({
    taskId: 'unavail-1',
    eventDay: '2026-12-29',
    version: '13',
    purchase: { id: 'p3', quantity: 0, unitPriceMinor: null, amountMinor: null, resultStatus: 'unavailable' },
  });
  const pendingAlloc = createMockTask({
    taskId: 'alloc-1',
    eventDay: '2026-12-29',
    version: '14',
    boothPurchase: {
      id: 'bp1',
      outcome: 'partial',
      amountMinor: 3000,
      note: '',
      pendingAllocation: true,
      memberPendingAllocation: true,
      memberProductKey: '["新刊",1000]',
      products: [{ key: '["新刊",1000]', quantity: 3, amountMinor: 3000 }],
    },
  });
  const doneOnly = createMockTask({ taskId: 'done-1', eventDay: '2026-12-29', version: '15', executionStatus: 'done' });

  assert.deepEqual(summarizeTransactedDeleteTask(bought), {
    taskId: 'bought-1',
    boothCode: 'A01a',
    itemName: '新刊套组',
    customerName: '小鸟游',
    statusLabel: '买全',
    purchasedQuantity: 2,
    amountMinor: 2000,
    detailText: '买全 · 实购 2 件 · ¥2,000',
  });
  assert.equal(summarizeTransactedDeleteTask(unitFallback).detailText, '少货 · 实购 3 件 · ¥1,500');
  assert.equal(summarizeTransactedDeleteTask(unavail).detailText, '无货');
  assert.equal(summarizeTransactedDeleteTask(pendingAlloc).detailText, '摊位已购（待分配） · 实购 3 件 · ¥3,000');
  assert.equal(summarizeTransactedDeleteTask(doneOnly).detailText, '已完成');

  // Plain removal keeps exact legacy command shape without allowTransacted/purchaseHandling
  const plainCmd = buildTaskRemoveCommand([plain], { purchaseHandling: 'void' });
  assert.deepEqual(plainCmd, { type: 'remove', items: [{ taskId: 'plain-1', version: '10' }] });
  assert.equal('allowTransacted' in plainCmd, false);
  assert.equal('purchaseHandling' in plainCmd, false);

  // Transacted removal passes allowTransacted: true and selected purchaseHandling
  assert.deepEqual(
    buildTaskRemoveCommand([plain, bought], { purchaseHandling: 'void' }),
    {
      type: 'remove',
      items: [{ taskId: 'plain-1', version: '10' }, { taskId: 'bought-1', version: '11' }],
      allowTransacted: true,
      purchaseHandling: 'void',
    },
  );
  assert.deepEqual(
    buildTaskRemoveCommand([bought], {
      transactedTaskIds: new Set(['bought-1']),
      purchaseHandling: 'to_unallocated',
    }),
    {
      type: 'remove',
      items: [{ taskId: 'bought-1', version: '11' }],
      allowTransacted: true,
      purchaseHandling: 'to_unallocated',
    },
  );

  // Verify Scheme B dialog options, BoothManagementEditor delete button guard, and DesktopReconciliation error boundary wiring
  const taskPageTsx = readFileSync(new URL('../src/components/TaskManagementPage.tsx', import.meta.url), 'utf8');
  const boothEditorTsx = readFileSync(new URL('../src/components/BoothManagementEditor.tsx', import.meta.url), 'utf8');
  assert.match(taskPageTsx, /连同购买记录一并作废移除/);
  assert.match(taskPageTsx, /删除此客户需求，但将已购商品保留为该摊位「未分配商品（待分配）」/);
  assert.match(taskPageTsx, /RouteErrorBoundary/);
  assert.match(boothEditorTsx, /classifyTasksForDeletion\(\[task\],\s*lockedDays\)\.canDeleteAll/);
});

test('saveTaskLocation remove forwards Scheme B fields and distinguishes 23514 error guidance', async () => {
  const sent: Record<string, unknown>[] = [];
  const userId = crypto.randomUUID();
  const teamId = crypto.randomUUID();
  const eventId = crypto.randomUUID();
  const auth = { getSession: async () => ({ data: { session: { access_token: 'tok', user: { id: userId } } } }) };
  const makeClient = (reply: { data?: unknown; error?: { code: string; message?: string } | null }) => ({
    auth,
    rpc: (_name: string, args: Record<string, unknown>) => {
      sent.push(args);
      return { setHeader: () => ({ abortSignal: async () => reply }) };
    },
  }) as unknown as SupabaseClient;

  const rev = await saveTaskLocation(
    { client: makeClient({ data: { revision: '88' }, error: null }), teamId, eventId, userId },
    { type: 'remove', items: [{ taskId: 'task-1', version: '1' }], allowTransacted: true, purchaseHandling: 'to_unallocated' },
    'op-1',
    new AbortController().signal,
  );
  assert.equal(rev, '88');
  assert.deepEqual(sent[0].p_command, {
    type: 'remove',
    items: [{ taskId: 'task-1', version: '1' }],
    allowTransacted: true,
    purchaseHandling: 'to_unallocated',
  });

  await assert.rejects(
    saveTaskLocation(
      { client: makeClient({ error: { code: '23514', message: 'transacted' } }), teamId, eventId, userId },
      { type: 'remove', items: [{ taskId: 'task-1', version: '1' }] },
      'op-2',
      new AbortController().signal,
    ),
    /已有购买记录或受结算保护/,
  );

  await assert.rejects(
    saveTaskLocation(
      { client: makeClient({ error: { code: '23514', message: 'frozen' } }), teamId, eventId, userId },
      { type: 'remove', items: [{ taskId: 'task-1', version: '1' }], allowTransacted: true, purchaseHandling: 'void' },
      'op-3',
      new AbortController().signal,
    ),
    /受结算保护，无法删除/,
  );
});

test('Item #2: chunkLocationItems splits large arrays into sequential batches of <= 100', () => {
  const items = Array.from({ length: 250 }, (_, i) => ({ id: `item-${i}` }));
  const chunks = chunkLocationItems(items, 100);
  assert.equal(chunks.length, 3);
  assert.equal(chunks[0].length, 100);
  assert.equal(chunks[1].length, 100);
  assert.equal(chunks[2].length, 50);
  assert.equal(chunks[0][0].id, 'item-0');
  assert.equal(chunks[1][0].id, 'item-100');
  assert.equal(chunks[2][49].id, 'item-249');
});

test('Item #4: smart customer candidate sorting with persistence and frequency', () => {
  const mockStorage: Record<string, string> = {};
  const storage = {
    getItem: (key: string) => mockStorage[key] ?? null,
    setItem: (key: string, val: string) => { mockStorage[key] = val; },
    removeItem: (key: string) => { delete mockStorage[key]; },
  };

  const scope: CustomerSelectionScope = {
    userId: 'u1',
    teamId: 't1',
    eventId: 'e1',
  };

  assert.equal(readLastSelectedCustomerName(scope, storage), '');
  writeLastSelectedCustomerName(scope, 'Bob', storage);
  assert.equal(readLastSelectedCustomerName(scope, storage), 'Bob');

  const counts = new Map<string, number>([
    ['alice', 5],
    ['charlie', 10],
    ['bob', 2],
    ['david', 2],
  ]);

  const candidates = ['Charlie', 'Alice', 'David', 'Bob', 'Edward'];
  const sorted = sortCustomerCandidates(candidates, counts, 'Bob');

  // Bob must be pinned #1.
  assert.equal(sorted[0], 'Bob');
  // Next Charlie (10), Alice (5), David (2), Edward (0)
  assert.deepEqual(sorted, ['Bob', 'Charlie', 'Alice', 'David', 'Edward']);
  // Deduplication check: 'Bob' should not appear again
  assert.equal(sorted.filter(c => c.toLowerCase() === 'bob').length, 1);
});

test('Item #5: groupBoothTasksByCustomer merges multiple batches for the same customer', () => {
  const tasks = [
    createMockTask({ taskId: 't1', customerName: 'flame', itemName: 'Book A' }),
    createMockTask({ taskId: 't2', customerName: '  Flame  ', itemName: 'Book B' }),
    createMockTask({ taskId: 't3', customerName: 'Alice', itemName: 'Badge' }),
  ];

  const groups = groupBoothTasksByCustomer(tasks);
  assert.equal(groups.length, 2);
  // Alice comes first alphabetically, then flame
  assert.equal(groups[0].customerName, 'Alice');
  assert.equal(groups[0].tasks.length, 1);
  assert.equal(groups[1].customerName, 'flame');
  assert.equal(groups[1].tasks.length, 2);
  assert.deepEqual(groups[1].tasks.map(t => t.row.itemName), ['Book A', 'Book B']);
});

test('distinct customer identities and fallback batches stay separate even with identical display names', () => {
  const tasks = ['import', 'entry', 'import', null, null, null].map((id, i) => {
    const task = createMockTask({ taskId: String(i), customerName: 'Alice' });
    task.row.orderNoteCustomerId = id ?? undefined;
    task.row.customerDemandId = i === 5 ? null : String(i);
    return task;
  });
  assert.deepEqual(groupBoothTasksByCustomer(tasks).map(group => group.tasks.map(task => task.row.taskId)),
    [['0', '2'], ['1'], ['3'], ['4'], ['5']]);
});

test('Item #6: inlineAddSubmitButtonLabel adapts dynamically to edit and append states', () => {
  assert.equal(inlineAddSubmitButtonLabel(false, 0), '保存商品修改');
  assert.equal(inlineAddSubmitButtonLabel(true, 0), '保存商品修改');
  assert.equal(inlineAddSubmitButtonLabel(false, 1), '添加 1 项商品');
  assert.equal(inlineAddSubmitButtonLabel(false, 3), '添加 3 项商品');
  assert.equal(inlineAddSubmitButtonLabel(true, 1), '保存并添加 1 项商品');
  assert.equal(inlineAddSubmitButtonLabel(true, 2), '保存并添加 2 项商品');
});

test('Item #4: countCustomerTaskFrequencies aggregates accurately across tasks', () => {
  const tasks = [
    createMockTask({ taskId: '1', customerName: 'Alice' }),
    createMockTask({ taskId: '2', customerName: '  alice ' }),
    createMockTask({ taskId: '3', customerName: 'Bob' }),
  ];
  const counts = countCustomerTaskFrequencies(tasks);
  assert.equal(counts.get('alice'), 2);
  assert.equal(counts.get('bob'), 1);
  assert.equal(counts.get('unknown'), undefined);
});

test('group attachments retain each task-owned path and apply new files to every item', () => {
  const first = createMockTask({ taskId: 'first' });
  const second = createMockTask({ taskId: 'second' });
  const sharedA = 'team/event/first/actor-upload.jpg';
  const sharedB = 'team/event/second/actor-upload.jpg';
  const secondOnly = 'team/event/second/actor-another.webp';
  first.row.orderNoteImages = [{ url: '', alt: '', path: sharedA }];
  second.row.orderNoteImages = [{ url: '', alt: '', path: sharedB }, { url: '', alt: '', path: secondOnly }];
  first.row.orderNoteCustomerId = second.row.orderNoteCustomerId = 'customer';
  const [fieldNote] = fieldOrderNotes([first.row, second.row]);
  assert.deepEqual(fieldNote.images.map(image => image.path), [sharedA, secondOnly]);
  const pictures = customerOrderPictures([first, second]);
  assert.deepEqual(pictures.images.map(image => image.path), [sharedA, secondOnly]);
  const added = new File(['new'], 'new.jpg');
  assert.deepEqual(pictures.forTask('first', [sharedA, added]), [sharedA, added]);
  assert.deepEqual(pictures.forTask('second', [sharedA, added]), [sharedB, added]);
  assert.deepEqual(pictures.forTask('first', [secondOnly]), []);
  assert.deepEqual(pictures.forTask('second', [secondOnly]), [secondOnly]);
});
