import assert from 'node:assert/strict';
import test from 'node:test';
import { summarizeManagedTasks, type ManagedTask } from '../src/lib/task-management.ts';

function makeTask(
  id: string,
  overrides: {
    eventDay?: string | null;
    venueName?: string;
    hallName?: string;
    eventBoothId?: string;
    boothCode?: string;
    customerName?: string;
    quantityRequested?: number;
    referenceUnitPriceMinor?: number | null;
    assigneeIds?: string[];
    resultStatus?: ManagedTask['state']['resultStatus'];
    provisional?: ManagedTask['state']['provisional'];
    purchaseStatus?: 'purchased' | 'partial' | 'unavailable' | 'cancelled';
  } = {},
): ManagedTask {
  const resultStatus = overrides.resultStatus ?? 'not_recorded';
  return {
    row: {
      taskId: id,
      requestId: `req-${id}`,
      eventMapId: 'map-1',
      eventBoothId: overrides.eventBoothId ?? 'booth-1',
      eventDay: overrides.eventDay === undefined ? '2026-12-30' : overrides.eventDay,
      venueName: overrides.venueName ?? '东京国际展示场',
      hallName: overrides.hallName ?? '东1展厅',
      boothCode: overrides.boothCode ?? 'A-01a',
      customerRef: `cust-${id}`,
      customerName: overrides.customerName ?? '客户A',
      itemName: `商品-${id}`,
      quantityRequested: overrides.quantityRequested ?? 1,
      unitLabel: '件',
      maxUnitPriceMinor: null,
      referenceUnitPriceMinor: overrides.referenceUnitPriceMinor === undefined ? 1000 : overrides.referenceUnitPriceMinor,
      priority: 'normal',
      note: null,
      boothCustomerNote: null,
      boothURL: null,
      executionStatus: resultStatus === 'not_recorded' ? 'assigned' : 'done',
      resultStatus,
    },
    state: {
      taskId: id,
      version: '1',
      assigneeIds: overrides.assigneeIds,
      executionStatus: resultStatus === 'not_recorded' ? 'assigned' : 'done',
      resultStatus,
      provisional: overrides.provisional ?? null,
      purchase: overrides.purchaseStatus
        ? {
          id: `purchase-${id}`,
          quantity: 1,
          unitPriceMinor: 1000,
          amountMinor: 1000,
          note: '',
          resultStatus: overrides.purchaseStatus,
          recordedBy: 'runner-1',
          recordedAt: '2026-12-30T02:00:00Z',
        }
        : null,
    },
  };
}

test('summarizeManagedTasks handles empty task lists safely', () => {
  assert.deepEqual(summarizeManagedTasks([]), {
    total: 0,
    recorded: 0,
    purchased: 0,
    partial: 0,
    unavailable: 0,
    cancelled: 0,
    pending: 0,
    unassigned: 0,
    boothCount: 0,
    hallCount: 0,
    customerCount: 0,
    plannedMinor: 0n,
    plannedUnknown: 0,
  });
});

test('summarizeManagedTasks counts statuses, booths, halls, customers, assignees, and exact BigInt budget', () => {
  const tasks = [
    makeTask('1', {
      eventBoothId: 'b-1',
      boothCode: 'A-01a',
      hallName: '东1展厅',
      customerName: '小鸟游',
      quantityRequested: 2,
      referenceUnitPriceMinor: 1500,
      assigneeIds: ['u1'],
      purchaseStatus: 'purchased',
    }),
    makeTask('2', {
      eventBoothId: 'b-1',
      boothCode: 'A-01a',
      hallName: '东1展厅',
      customerName: '白石',
      quantityRequested: 3,
      referenceUnitPriceMinor: 500,
      assigneeIds: [],
      provisional: 'partial',
    }),
    makeTask('3', {
      eventBoothId: 'b-2',
      boothCode: 'B-04b',
      hallName: '西2展厅',
      customerName: '小鸟游',
      quantityRequested: 1,
      referenceUnitPriceMinor: null,
      resultStatus: 'not_recorded',
    }),
    makeTask('4', {
      eventBoothId: 'b-3',
      boothCode: 'C-02a',
      hallName: '西2展厅',
      customerName: '黑川',
      quantityRequested: 1,
      referenceUnitPriceMinor: 2000,
      assigneeIds: ['u2'],
      resultStatus: 'unavailable',
    }),
    makeTask('5', {
      eventBoothId: 'b-4',
      boothCode: 'C-09a',
      eventDay: '2026-12-31',
      hallName: '西2展厅',
      customerName: '黑川',
      quantityRequested: 2,
      referenceUnitPriceMinor: 800,
      assigneeIds: ['u1', 'u2'],
      resultStatus: 'cancelled',
    }),
  ];

  assert.deepEqual(summarizeManagedTasks(tasks), {
    total: 5,
    recorded: 4,
    purchased: 1,
    partial: 1,
    unavailable: 1,
    cancelled: 1,
    pending: 1,
    unassigned: 2,
    boothCount: 4,
    hallCount: 2,
    customerCount: 3,
    plannedMinor: 8100n,
    plannedUnknown: 1,
  });
});

test('summarizeManagedTasks returns null plannedMinor when every task has an unknown reference price', () => {
  const tasks = [
    makeTask('1', { referenceUnitPriceMinor: null }),
    makeTask('2', { referenceUnitPriceMinor: null, eventBoothId: 'b-2' }),
  ];
  const summary = summarizeManagedTasks(tasks);
  assert.equal(summary.plannedMinor, null);
  assert.equal(summary.plannedUnknown, 2);
});
