import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyTasksForDeletion,
  chunkLocationItems,
  groupBoothTasksByCustomer,
  customerOrderPictures,
  inlineAddSubmitButtonLabel,
  countCustomerTaskFrequencies,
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
      resultStatus: overrides.resultStatus ?? 'not_recorded',
      purchase: overrides.purchase ?? null,
      boothPurchase: overrides.boothPurchase ?? null,
      settlementFrozen: overrides.settlementFrozen ?? false,
      settlementLocationLocked: overrides.settlementLocationLocked ?? false,
      assigneeIds: [],
    } as any,
  };
}

test('Item #2: classifyTasksForDeletion separates deletable from purchase-locked and settlement-locked tasks', () => {
  const t1 = createMockTask({ taskId: 't1', eventDay: '2026-12-29' }); // deletable
  const t2 = createMockTask({ taskId: 't2', purchase: { id: 'p1' } }); // purchase locked
  const t3 = createMockTask({ taskId: 't3', resultStatus: 'purchased' }); // resultStatus locked
  const t4 = createMockTask({ taskId: 't4', settlementFrozen: true }); // settlement frozen
  const t5 = createMockTask({ taskId: 't5', eventDay: '2026-12-30' }); // day locked

  const resAll = classifyTasksForDeletion([t1]);
  assert.equal(resAll.canDeleteAll, true);
  assert.equal(resAll.canDeletePartial, false);
  assert.equal(resAll.deletable.length, 1);
  assert.equal(resAll.protectedTasks.length, 0);

  const resMixed = classifyTasksForDeletion([t1, t2, t3, t4, t5], ['2026-12-30']);
  assert.equal(resMixed.canDeleteAll, false);
  assert.equal(resMixed.canDeletePartial, true);
  assert.equal(resMixed.deletable.length, 1);
  assert.equal(resMixed.deletable[0].row.taskId, 't1');
  assert.equal(resMixed.protectedTasks.length, 4);

  const resNone = classifyTasksForDeletion([t2, t4]);
  assert.equal(resNone.canDeleteAll, false);
  assert.equal(resNone.canDeletePartial, false);
  assert.equal(resNone.deletable.length, 0);
  assert.equal(resNone.protectedTasks.length, 2);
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
