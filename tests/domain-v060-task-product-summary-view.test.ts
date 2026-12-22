import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import type { DemandPriority, FieldDemandImage } from '../src/lib/cloud-demand.ts';
import { buildAdaptiveTaskGroups, buildDesktopTaskGroups } from '../src/lib/task-management-adaptive.ts';
import {
  DEFAULT_TASK_MANAGEMENT_FILTERS,
  matchesTaskManagementFilters,
  shouldShowEmptyTaskHalls,
  visibleTaskEntryHalls,
  type TaskManagementFilterState,
} from '../src/lib/task-management-filters.ts';
import type { ManagedTask } from '../src/lib/task-management.ts';
import type { TaskEntryCatalog, TaskEntryHall } from '../src/lib/task-entry.ts';
import {
  PRODUCTLESS_DISPLAY_LABEL,
  TASK_LIST_VIEW_MODE_STORAGE_KEY,
  aggregateBoothProducts,
  buildTaskProductSummaryGroups,
  collectProductSummaryCollapsibleBoothIds,
  formatProductProgressLabel,
  formatProductReferencePriceDisplay,
  readTaskListViewMode,
  summarizeTaskProductGroups,
  writeTaskListViewMode,
} from '../src/lib/task-management-product-view.ts';

type TaskOverrides = {
  eventDay?: string | null;
  eventMapId?: string;
  venueName?: string;
  hallName?: string;
  eventBoothId?: string;
  boothCode?: string;
  boothName?: string | null;
  boothInfoUrl?: string | null;
  joinedBoothIds?: [string, string];
  joinedBoothCodes?: [string, string];
  boothIsMapped?: boolean;
  customerName?: string;
  customerDemandId?: string | null;
  itemName?: string;
  quantityRequested?: number;
  unitLabel?: string;
  referenceUnitPriceMinor?: number | null;
  maxUnitPriceMinor?: number | null;
  priority?: DemandPriority;
  productImages?: FieldDemandImage[];
  requestImage?: FieldDemandImage[];
  assigneeIds?: string[];
  resultStatus?: ManagedTask['state']['resultStatus'];
  provisional?: ManagedTask['state']['provisional'];
  purchase?: ManagedTask['state']['purchase'];
  boothPurchase?: ManagedTask['state']['boothPurchase'];
};

function makeTask(id: string, overrides: TaskOverrides = {}): ManagedTask {
  const purchase = overrides.purchase ?? null;
  const resultStatus = overrides.resultStatus ?? purchase?.resultStatus ?? 'not_recorded';
  return {
    row: {
      taskId: id,
      requestId: `req-${id}`,
      eventMapId: overrides.eventMapId ?? 'map-1',
      eventBoothId: overrides.eventBoothId ?? 'booth-1',
      eventDay: overrides.eventDay === undefined ? '2026-12-30' : overrides.eventDay,
      venueName: overrides.venueName ?? '东京国际展示场',
      hallName: overrides.hallName ?? '东1展厅',
      boothCode: overrides.boothCode ?? 'A-01a',
      boothName: overrides.boothName === undefined ? '示例社团' : overrides.boothName,
      boothInfoUrl: overrides.boothInfoUrl,
      joinedBoothIds: overrides.joinedBoothIds,
      joinedBoothCodes: overrides.joinedBoothCodes,
      boothIsMapped: overrides.boothIsMapped,
      customerRef: `cust-${id}`,
      customerName: overrides.customerName ?? '客户A',
      customerDemandId: overrides.customerDemandId === undefined ? `dem-${id}` : overrides.customerDemandId,
      itemName: overrides.itemName ?? '新刊セット',
      quantityRequested: overrides.quantityRequested ?? 1,
      unitLabel: overrides.unitLabel ?? '件',
      maxUnitPriceMinor: overrides.maxUnitPriceMinor ?? null,
      referenceUnitPriceMinor: overrides.referenceUnitPriceMinor === undefined ? 1500 : overrides.referenceUnitPriceMinor,
      priority: overrides.priority ?? 'normal',
      productImages: overrides.productImages,
      requestImage: overrides.requestImage,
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
      purchase,
      boothPurchase: overrides.boothPurchase,
    },
  };
}

function makePurchase(
  id: string,
  quantity: number,
  resultStatus: 'purchased' | 'partial' | 'unavailable' | 'cancelled' = 'purchased',
  unitPriceMinor: number | null = 1500,
): NonNullable<ManagedTask['state']['purchase']> {
  return {
    id: `pur-${id}`,
    quantity,
    unitPriceMinor,
    amountMinor: unitPriceMinor != null ? unitPriceMinor * quantity : null,
    note: '',
    resultStatus,
    recordedBy: 'runner-1',
    recordedAt: '2026-12-30T03:00:00Z',
  };
}

function makeHall(overrides: Partial<TaskEntryHall> = {}): TaskEntryHall {
  return {
    id: overrides.id ?? 'hall-e1',
    day: overrides.day === undefined ? '2026-12-30' : overrides.day,
    venueName: overrides.venueName ?? '东京国际展示场',
    name: overrides.name ?? '东1展厅',
    mapId: overrides.mapId ?? 'map-1',
    canAdd: overrides.canAdd ?? true,
    booths: overrides.booths ?? [
      { id: 'booth-1', code: 'A-01a', prefix: 'A', number: 1, suffix: 'a', boothName: '示例社团' },
      { id: 'booth-2', code: 'A-02b', prefix: 'A', number: 2, suffix: 'b', boothName: '第二社团' },
    ],
  };
}

function filterTasks(
  tasks: readonly ManagedTask[],
  overrides: Partial<TaskManagementFilterState>,
  options: { priorityMode?: 'three_tier' | 'five_tier' | 'off' } = {},
): ManagedTask[] {
  const filters: TaskManagementFilterState = { ...DEFAULT_TASK_MANAGEMENT_FILTERS, ...overrides };
  const terms = filters.query.trim() ? filters.query.trim().toLowerCase().split(/\s+/u) : [];
  return tasks.filter(task =>
    matchesTaskManagementFilters(task, filters, {
      priorityMode: options.priorityMode ?? 'five_tier',
      review: null,
      terms,
    }),
  );
}

test('view mode storage defaults to tasks and persists valid values safely', () => {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
  };
  assert.equal(readTaskListViewMode(null), 'tasks');
  assert.equal(readTaskListViewMode(mockStorage), 'tasks');
  store.set(TASK_LIST_VIEW_MODE_STORAGE_KEY, 'invalid');
  assert.equal(readTaskListViewMode(mockStorage), 'tasks');
  assert.equal(writeTaskListViewMode(mockStorage, 'products'), true);
  assert.equal(readTaskListViewMode(mockStorage), 'products');
  assert.equal(writeTaskListViewMode({ setItem: () => { throw new Error('quota'); } }, 'tasks'), false);
});

test('aggregates normalized product name variants (full-width, case, whitespace) and picks canonical displayName & thumbnail', () => {
  const imgA: FieldDemandImage = { path: 'team/ev/t2/cover.jpg', url: '', alt: '封面' };
  const imgB: FieldDemandImage = { url: 'https://example.com/extra.png', alt: '特典' };
  const tasks = [
    makeTask('t1', {
      customerName: '张三',
      itemName: '  ＡＢＣ　Vol.1  ',
      quantityRequested: 2,
      referenceUnitPriceMinor: 1500,
      productImages: [],
    }),
    makeTask('t2', {
      customerName: '李四',
      itemName: 'ABC Vol.1',
      quantityRequested: 1,
      referenceUnitPriceMinor: 1500,
      productImages: [imgA, imgB],
    }),
    makeTask('t3', {
      customerName: '王五',
      itemName: 'abc   vol.1',
      quantityRequested: 3,
      referenceUnitPriceMinor: 1500,
      productImages: [imgA], // duplicate path should deduplicate
    }),
    makeTask('t4', {
      customerName: '赵六',
      itemName: 'ABC Vol.1',
      quantityRequested: 1,
      referenceUnitPriceMinor: 1500,
    }),
  ];

  const products = aggregateBoothProducts(tasks, 'booth-group-1');
  assert.equal(products.length, 1);
  const [product] = products;
  assert.equal(product.key, 'abc vol.1');
  assert.equal(product.isProductless, false);
  // 'ABC Vol.1' appeared twice (most frequent)
  assert.equal(product.displayName, 'ABC Vol.1');
  assert.equal(product.totalRequested, 7);
  assert.equal(product.taskCount, 4);
  assert.deepEqual(product.thumbnailImage, imgA);
  assert.equal(product.images.length, 2);
});

test('groups productless tasks (empty / spaces / ideographic space) into dedicated productless bucket sorted after named products', () => {
  const legacyImg: FieldDemandImage = { url: 'https://example.com/legacy.jpg', alt: '旧商品图' };
  const tasks = [
    makeTask('t1', { customerName: '客户甲', itemName: '', quantityRequested: 2 }),
    makeTask('t2', { customerName: '客户乙', itemName: '   \u3000  ', quantityRequested: 1, requestImage: [legacyImg] }),
    makeTask('t3', { customerName: '客户丙', itemName: '既刊本', quantityRequested: 1 }),
  ];

  const products = aggregateBoothProducts(tasks, 'booth-group-1');
  assert.equal(products.length, 2);
  assert.equal(products[0].isProductless, false);
  assert.equal(products[0].displayName, '既刊本');

  const productless = products[1];
  assert.equal(productless.isProductless, true);
  assert.equal(productless.key, '');
  assert.equal(productless.displayName, PRODUCTLESS_DISPLAY_LABEL);
  assert.equal(productless.totalRequested, 3);
  assert.equal(productless.allocations.length, 2);
  assert.deepEqual(productless.allocations.map(a => a.taskId).sort(), ['t1', 't2']);
  assert.deepEqual(productless.thumbnailImage, legacyImg);
});

test('formats reference prices cleanly for uniform, ¥0 free, blank 待补价, partial blank, and 2-way/3-way conflicts', () => {
  const boothTasks = [
    // Uniform ¥1,500
    makeTask('p1', { itemName: 'A-常规价', referenceUnitPriceMinor: 1500 }),
    makeTask('p2', { itemName: 'A-常规价', referenceUnitPriceMinor: 1500 }),
    // ¥0 free
    makeTask('f1', { itemName: 'B-無料配布', referenceUnitPriceMinor: 0 }),
    makeTask('f2', { itemName: 'B-無料配布', referenceUnitPriceMinor: 0 }),
    // Blank 待补价
    makeTask('u1', { itemName: 'C-未定价', referenceUnitPriceMinor: null }),
    // Uniform + blank
    makeTask('m1', { itemName: 'D-部分未定价', referenceUnitPriceMinor: 800 }),
    makeTask('m2', { itemName: 'D-部分未定价', referenceUnitPriceMinor: null }),
    // 2-way conflict
    makeTask('c2a', { itemName: 'E-双价冲突', referenceUnitPriceMinor: 1000 }),
    makeTask('c2b', { itemName: 'E-双价冲突', referenceUnitPriceMinor: 1500 }),
    // 3-way conflict + blank
    makeTask('c3a', { itemName: 'F-三价冲突', referenceUnitPriceMinor: 2000 }),
    makeTask('c3b', { itemName: 'F-三价冲突', referenceUnitPriceMinor: 500 }),
    makeTask('c3c', { itemName: 'F-三价冲突', referenceUnitPriceMinor: 1200 }),
    makeTask('c3d', { itemName: 'F-三价冲突', referenceUnitPriceMinor: null }),
  ];

  const byName = new Map(aggregateBoothProducts(boothTasks, 'b1').map(p => [p.displayName, p]));

  const priced = byName.get('A-常规价')!;
  assert.equal(priced.referenceUnitPriceMinor, 1500);
  assert.deepEqual(priced.referencePrices, [1500]);
  assert.equal(priced.priceConflict, false);
  assert.deepEqual(formatProductReferencePriceDisplay(priced), { label: '¥1,500', tone: 'priced' });

  const free = byName.get('B-無料配布')!;
  assert.equal(free.referenceUnitPriceMinor, 0);
  assert.deepEqual(free.referencePrices, [0]);
  assert.equal(free.priceConflict, false);
  assert.deepEqual(formatProductReferencePriceDisplay(free), { label: '¥0 無料', tone: 'free' });

  const pending = byName.get('C-未定价')!;
  assert.equal(pending.referenceUnitPriceMinor, null);
  assert.deepEqual(pending.referencePrices, []);
  assert.equal(pending.priceConflict, false);
  assert.equal(pending.unpricedCount, 1);
  assert.deepEqual(formatProductReferencePriceDisplay(pending), { label: '待补价', tone: 'pending' });

  const partialBlank = byName.get('D-部分未定价')!;
  assert.equal(partialBlank.referenceUnitPriceMinor, 800);
  assert.equal(partialBlank.unpricedCount, 1);
  assert.deepEqual(formatProductReferencePriceDisplay(partialBlank), {
    label: '¥800',
    tone: 'priced',
    hint: '含 1 项待补价',
  });

  const conflict2 = byName.get('E-双价冲突')!;
  assert.equal(conflict2.referenceUnitPriceMinor, null);
  assert.deepEqual(conflict2.referencePrices, [1000, 1500]);
  assert.equal(conflict2.priceConflict, true);
  assert.deepEqual(formatProductReferencePriceDisplay(conflict2), {
    label: '¥1,000 / ¥1,500',
    tone: 'conflict',
    hint: '参考价不一',
  });

  const conflict3 = byName.get('F-三价冲突')!;
  assert.equal(conflict3.referenceUnitPriceMinor, null);
  assert.deepEqual(conflict3.referencePrices, [500, 1200, 2000]);
  assert.equal(conflict3.priceConflict, true);
  assert.equal(conflict3.unpricedCount, 1);
  assert.deepEqual(formatProductReferencePriceDisplay(conflict3), {
    label: '¥500–¥2,000',
    tone: 'conflict',
    hint: '参考价不一 · 含 1 项待补价',
  });
});

test('aggregates totalRequested, totalPurchased, status counts, and deduplicates pending-allocation booth purchases', () => {
  const boothTasks = [
    // Unrecorded product
    makeTask('u1', { itemName: '未购买项', quantityRequested: 2, unitLabel: '本' }),
    makeTask('u2', { itemName: '未购买项', quantityRequested: 3, unitLabel: '本' }),
    // Mixed progress product
    makeTask('m1', { itemName: '部分已购', quantityRequested: 2, purchase: makePurchase('m1', 2, 'purchased') }),
    makeTask('m2', { itemName: '部分已购', quantityRequested: 2, purchase: makePurchase('m2', 1, 'partial') }),
    makeTask('m3', { itemName: '部分已购', quantityRequested: 1, purchase: makePurchase('m3', 0, 'unavailable') }),
    makeTask('m4', { itemName: '部分已购', quantityRequested: 1, purchase: makePurchase('m4', 0, 'cancelled') }),
    makeTask('m5', { itemName: '部分已购', quantityRequested: 2 }),
    // Fully purchased product
    makeTask('d1', { itemName: '已买齐', quantityRequested: 2, purchase: makePurchase('d1', 2, 'purchased') }),
    makeTask('d2', { itemName: '已买齐', quantityRequested: 1, purchase: makePurchase('d2', 1, 'purchased') }),
    // All unavailable
    makeTask('x1', { itemName: '完售项', quantityRequested: 2, purchase: makePurchase('x1', 0, 'unavailable') }),
    // Pending-allocation booth receipt shared across 2 tasks (must NOT double count quantity=3)
    makeTask('bp1', {
      itemName: '待分配套装',
      quantityRequested: 2,
      resultStatus: 'purchased',
      boothPurchase: {
        id: 'receipt-1',
        outcome: 'partial',
        amountMinor: 4500,
        note: '',
        pendingAllocation: true,
        memberPendingAllocation: true,
        memberProductKey: '["待分配套装",1500,"件"]',
        products: [{ key: '["待分配套装",1500,"件"]', quantity: 3 }],
      },
    }),
    makeTask('bp2', {
      itemName: '待分配套装',
      quantityRequested: 2,
      resultStatus: 'purchased',
      boothPurchase: {
        id: 'receipt-1',
        outcome: 'partial',
        amountMinor: 4500,
        note: '',
        pendingAllocation: true,
        memberPendingAllocation: true,
        memberProductKey: '["待分配套装",1500,"件"]',
        products: [{ key: '["待分配套装",1500,"件"]', quantity: 3 }],
      },
    }),
  ];

  const byName = new Map(aggregateBoothProducts(boothTasks, 'b1').map(p => [p.displayName, p]));

  const unrecorded = byName.get('未购买项')!;
  assert.equal(unrecorded.totalRequested, 5);
  assert.equal(unrecorded.totalPurchased, 0);
  assert.equal(unrecorded.recordedCount, 0);
  assert.equal(unrecorded.pendingCount, 2);
  assert.equal(unrecorded.progressStatus, 'pending');
  assert.equal(formatProductProgressLabel(unrecorded), '共需 5 本');

  const mixed = byName.get('部分已购')!;
  assert.equal(mixed.totalRequested, 8);
  assert.equal(mixed.totalPurchased, 3);
  assert.equal(mixed.recordedCount, 4);
  assert.equal(mixed.completedCount, 1);
  assert.equal(mixed.partialCount, 1);
  assert.equal(mixed.unavailableCount, 1);
  assert.equal(mixed.cancelledCount, 1);
  assert.equal(mixed.pendingCount, 1);
  assert.equal(mixed.progressStatus, 'partial');
  assert.equal(formatProductProgressLabel(mixed), '已购 3 / 共需 8 件');

  const done = byName.get('已买齐')!;
  assert.equal(done.totalRequested, 3);
  assert.equal(done.totalPurchased, 3);
  assert.equal(done.completedCount, 2);
  assert.equal(done.progressStatus, 'purchased');
  assert.equal(formatProductProgressLabel(done), '已购 3 / 共需 3 件');

  const soldOut = byName.get('完售项')!;
  assert.equal(soldOut.progressStatus, 'unavailable');
  assert.equal(formatProductProgressLabel(soldOut), '无货 · 共需 2 件');

  const pendingAlloc = byName.get('待分配套装')!;
  assert.equal(pendingAlloc.totalRequested, 4);
  assert.equal(pendingAlloc.totalPurchased, 0);
  assert.equal(pendingAlloc.unallocatedPurchased, 3);
  assert.equal(pendingAlloc.hasPendingAllocation, true);
  assert.equal(pendingAlloc.progressStatus, 'partial');
  assert.equal(formatProductProgressLabel(pendingAlloc), '共需 4 件 · 待分配（摊位共 3 件）');

  // Filtering to a single customer under a pending-allocation booth receipt must not inflate their allocated totalPurchased.
  const singleCustomerPending = aggregateBoothProducts(
    boothTasks.filter(t => t.row.itemName === '待分配套装').slice(0, 1),
    'b1',
  )[0]!;
  assert.equal(singleCustomerPending.totalRequested, 2);
  assert.equal(singleCustomerPending.totalPurchased, 0);
  assert.equal(singleCustomerPending.unallocatedPurchased, 3);
  assert.equal(singleCustomerPending.progressStatus, 'partial');
  assert.equal(formatProductProgressLabel(singleCustomerPending), '共需 2 件 · 待分配（摊位共 3 件）');

  // Wave 2b explicit partial status with purchased === requested must stay 'partial', not 'purchased'.
  const explicitPartial = aggregateBoothProducts([
    makeTask('wave2b-partial-eq', {
      itemName: '波次2b显式部分',
      customerName: '张三',
      quantityRequested: 2,
      resultStatus: 'partial',
      purchase: makePurchase('wave2b-partial-eq', 2, 'partial'),
    }),
  ], 'b1')[0]!;
  assert.equal(explicitPartial.totalRequested, 2);
  assert.equal(explicitPartial.totalPurchased, 2);
  assert.equal(explicitPartial.partialCount, 1);
  assert.equal(explicitPartial.progressStatus, 'partial');
});

test('computes strict highestPriority on both product and booth levels and preserves exact taskId per customer pill', () => {
  const tasks = [
    makeTask('t-low', {
      eventBoothId: 'booth-1',
      itemName: '周边挂件',
      customerName: '赵六',
      priority: 'low',
      quantityRequested: 1,
    }),
    makeTask('t-must', {
      eventBoothId: 'booth-1',
      itemName: '新刊セット',
      customerName: '周九',
      priority: 'must',
      quantityRequested: 2,
    }),
    makeTask('t-high-1', {
      eventBoothId: 'booth-1',
      itemName: '新刊セット',
      customerName: '安一',
      priority: 'high',
      quantityRequested: 1,
    }),
    // Same customer '安一' with a second task row for the same normalized product
    makeTask('t-high-2', {
      eventBoothId: 'booth-1',
      itemName: '  新刊セット  ',
      customerName: '安一',
      priority: 'high',
      quantityRequested: 3,
      purchase: makePurchase('t-high-2', 2, 'partial'),
    }),
    makeTask('t-unnamed', {
      eventBoothId: 'booth-1',
      itemName: '新刊セット',
      customerName: '   ',
      priority: 'high',
      quantityRequested: 1,
    }),
  ];

  const days = buildTaskProductSummaryGroups(tasks, [makeHall()], false, { priorityMode: 'five_tier' });
  assert.equal(days.length, 1);
  const booth = days[0].halls[0].booths[0];
  assert.equal(booth.highestPriority, 'must');
  assert.equal(booth.productCount, 2);
  assert.equal(booth.taskCount, 5);

  const setProduct = booth.products.find(p => p.displayName === '新刊セット')!;
  const charmProduct = booth.products.find(p => p.displayName === '周边挂件')!;
  assert.equal(setProduct.highestPriority, 'must');
  assert.equal(charmProduct.highestPriority, 'low');

  // Ordered by priority desc (must -> high), then named before unnamed, then name, then taskId
  assert.deepEqual(
    setProduct.allocations.map(a => ({
      taskId: a.taskId,
      customerName: a.customerName,
      qty: a.quantityRequested,
      purchased: a.purchasedQuantity,
    })),
    [
      { taskId: 't-must', customerName: '周九', qty: 2, purchased: 0 },
      { taskId: 't-high-1', customerName: '安一', qty: 1, purchased: 0 },
      { taskId: 't-high-2', customerName: '安一', qty: 3, purchased: 2 },
      { taskId: 't-unnamed', customerName: '未指定客户', qty: 1, purchased: 0 },
    ],
  );
  // Each allocation keeps its own ManagedTask reference
  assert.equal(setProduct.allocations[1].task.row.taskId, 't-high-1');
  assert.equal(setProduct.allocations[2].task.row.taskId, 't-high-2');

  // When priorityMode === 'off', allocations sort purely by customer name (unnamed last) -> taskId
  const daysNoPrio = buildTaskProductSummaryGroups(tasks, [makeHall()], false, { priorityMode: 'off' });
  const setNoPrio = daysNoPrio[0].halls[0].booths[0].products.find(p => p.displayName === '新刊セット')!;
  assert.deepEqual(
    setNoPrio.allocations.map(a => a.taskId),
    ['t-high-1', 't-high-2', 't-must', 't-unnamed'],
  );
});

test('preserves exact Day -> Hall -> Booth hierarchy, joined booths, booth IDs matching existing views, and filter orthogonality', () => {
  const hallDay1East = makeHall({
    id: 'h-d1-e1',
    day: '2026-12-30',
    venueName: '东京国际展示场',
    name: '东1展厅',
    mapId: 'map-d1-e1',
    booths: [
      { id: 'b-a01', code: 'A-01a', prefix: 'A', number: 1, suffix: 'a', boothName: '合摊社团' },
      { id: 'b-a02', code: 'A-02a', prefix: 'A', number: 2, suffix: 'a', boothName: '单摊社团' },
    ],
  });
  const hallDay2West = makeHall({
    id: 'h-d2-w1',
    day: '2026-12-31',
    venueName: '东京国际展示场',
    name: '西1展厅',
    mapId: 'map-d2-w1',
    booths: [
      { id: 'b-w01', code: 'W-01a', prefix: 'W', number: 1, suffix: 'a', boothName: '西馆社团' },
    ],
  });
  const catalog: TaskEntryCatalog = {
    canAdd: true,
    days: ['2026-12-30', '2026-12-31'],
    halls: [hallDay1East, hallDay2West],
    customers: [],
  };

  const allTasks = [
    makeTask('d1-j1', {
      eventDay: '2026-12-30',
      eventMapId: 'map-d1-e1',
      hallName: '东1展厅',
      eventBoothId: 'joined-a01',
      joinedBoothIds: ['b-a01', 'b-a01b'],
      joinedBoothCodes: ['A-01a', 'A-01b'],
      boothCode: 'A-01ab',
      boothName: '合摊社团',
      boothInfoUrl: 'https://example.com/circle',
      customerName: '张三',
      itemName: '限定画集',
      quantityRequested: 2,
      priority: 'high',
      purchase: makePurchase('d1-j1', 2, 'purchased'),
    }),
    makeTask('d1-j2', {
      eventDay: '2026-12-30',
      eventMapId: 'map-d1-e1',
      hallName: '东1展厅',
      eventBoothId: 'joined-a01',
      joinedBoothIds: ['b-a01', 'b-a01b'],
      joinedBoothCodes: ['A-01a', 'A-01b'],
      boothCode: 'A-01ab',
      boothName: '合摊社团',
      boothInfoUrl: 'https://example.com/circle',
      customerName: '李四',
      itemName: '限定画集',
      quantityRequested: 1,
      priority: 'normal',
    }),
    makeTask('d2-w1', {
      eventDay: '2026-12-31',
      eventMapId: 'map-d2-w1',
      hallName: '西1展厅',
      eventBoothId: 'b-w01',
      boothCode: 'W-01a',
      boothName: '西馆社团',
      customerName: '张三',
      itemName: '色纸',
      quantityRequested: 1,
      priority: 'low',
    }),
  ];

  // Unfiltered projection matches booth IDs with both desktop & mobile adaptive groups
  const visibleAll = visibleTaskEntryHalls(catalog, '', []);
  const productDays = buildTaskProductSummaryGroups(allTasks, visibleAll, true);
  const adaptiveDays = buildAdaptiveTaskGroups(allTasks, visibleAll, true);
  const desktopGroups = buildDesktopTaskGroups(allTasks, visibleAll, true);

  assert.deepEqual(
    collectProductSummaryCollapsibleBoothIds(productDays),
    adaptiveDays.flatMap(d => d.halls.flatMap(h => h.booths.map(b => b.id))),
  );
  assert.deepEqual(
    collectProductSummaryCollapsibleBoothIds(productDays),
    desktopGroups.days.flatMap(d => [...d.halls.values()].flatMap(h => [...h.booths.values()].map(b => b.id))),
  );

  // Joined booth metadata & URL preserved
  const joinedBooth = productDays[0].halls[0].booths[0];
  assert.equal(joinedBooth.joined, true);
  assert.equal(joinedBooth.code, 'A-01ab');
  assert.equal(joinedBooth.boothName, '合摊社团');
  assert.equal(joinedBooth.boothInfoUrl, 'https://example.com/circle');
  assert.deepEqual(summarizeTaskProductGroups(productDays), {
    boothCount: 2,
    productCount: 2,
    taskCount: 3,
    totalRequested: 4,
    totalPurchased: 2,
  });

  // Orthogonal filter 1: Day filter ('2026-12-30')
  const day1Filtered = filterTasks(allTasks, { day: '2026-12-30' });
  const day1Projected = buildTaskProductSummaryGroups(
    day1Filtered,
    visibleTaskEntryHalls(catalog, '2026-12-30', []),
    true,
  );
  assert.equal(day1Projected.length, 1);
  assert.equal(day1Projected[0].day, '2026-12-30');
  assert.equal(summarizeTaskProductGroups(day1Projected).totalRequested, 3);

  // Orthogonal filter 2: Customer filter ('李四') + showEmptyHalls=false
  const customerFiltered = filterTasks(allTasks, { customers: ['李四'] });
  const customerShowEmpty = shouldShowEmptyTaskHalls(
    { ...DEFAULT_TASK_MANAGEMENT_FILTERS, customers: ['李四'] },
    { priorityMode: 'five_tier', reviewActive: false, terms: [] },
  );
  assert.equal(customerShowEmpty, false);
  const customerProjected = buildTaskProductSummaryGroups(customerFiltered, visibleAll, customerShowEmpty);
  assert.equal(customerProjected.length, 1);
  assert.equal(customerProjected[0].halls.length, 1);
  const filteredProduct = customerProjected[0].halls[0].booths[0].products[0];
  assert.equal(filteredProduct.totalRequested, 1);
  assert.equal(filteredProduct.totalPurchased, 0);
  assert.equal(filteredProduct.highestPriority, 'normal');
  assert.deepEqual(filteredProduct.allocations.map(a => a.customerName), ['李四']);

  // Orthogonal filter 3: Purchase status filter ('purchased')
  const purchasedFiltered = filterTasks(allTasks, { statuses: ['purchased'] });
  const purchasedProjected = buildTaskProductSummaryGroups(purchasedFiltered, visibleAll, false);
  assert.equal(summarizeTaskProductGroups(purchasedProjected).taskCount, 1);
  assert.equal(purchasedProjected[0].halls[0].booths[0].products[0].totalPurchased, 2);

  // Orthogonal filter 4: Hall filter ('西1展厅')
  const hallKey = JSON.stringify(['东京国际展示场', '西1展厅']);
  const hallFiltered = filterTasks(allTasks, { halls: [hallKey] });
  const hallProjected = buildTaskProductSummaryGroups(
    hallFiltered,
    visibleTaskEntryHalls(catalog, '', [hallKey]),
    true,
  );
  assert.equal(hallProjected.length, 1);
  assert.equal(hallProjected[0].halls[0].name, '西1展厅');
  assert.equal(hallProjected[0].halls[0].booths[0].code, 'W-01a');
});

test('SSR renders TaskProductSummaryView cleanly on desktop and mobile, respecting priorityDisplayStyle and priorityMode=off', async () => {
  const server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const mod = await server.ssrLoadModule('/src/components/task-management/TaskProductSummaryView.tsx');
    const styleMod = await server.ssrLoadModule('/src/lib/priority-display-style.ts');
    const TaskProductSummaryView = mod.default;
    const PriorityDisplayStyleProvider = styleMod.PriorityDisplayStyleProvider;

    const tasks = [
      makeTask('s1', {
        boothCode: 'A-01ab',
        boothName: '星尘社团',
        joinedBoothIds: ['booth-1', 'booth-2'],
        boothInfoUrl: 'https://example.com/booth',
        customerName: '周九',
        itemName: '新刊セット',
        quantityRequested: 2,
        referenceUnitPriceMinor: 1500,
        priority: 'must',
        productImages: [{ url: 'https://example.com/cover.jpg', alt: '封面' }],
        purchase: makePurchase('s1', 2, 'purchased'),
      }),
      makeTask('s2', {
        boothCode: 'A-01ab',
        boothName: '星尘社团',
        joinedBoothIds: ['booth-1', 'booth-2'],
        customerName: '安一',
        itemName: '新刊セット',
        quantityRequested: 3,
        referenceUnitPriceMinor: 1500,
        priority: 'high',
      }),
      makeTask('s3', {
        boothCode: 'A-01ab',
        boothName: '星尘社团',
        joinedBoothIds: ['booth-1', 'booth-2'],
        customerName: '赵六',
        itemName: '',
        quantityRequested: 1,
        referenceUnitPriceMinor: 0,
        priority: 'normal',
      }),
    ];
    const days = buildTaskProductSummaryGroups(tasks, [makeHall()], false, { priorityMode: 'five_tier' });
    const fakeScope = { client: {} as never, teamId: 't-1', eventId: 'e-1', userId: 'u-1' };
    const baseProps = {
      days,
      scope: fakeScope,
      priorityMode: 'five_tier' as const,
      dayLabel: (d: string | null) => d ?? '未指定日期',
      activeTaskId: 's1',
      collapsed: new Set<string>(),
      onCollapsedChange: () => {},
      onSelectTask: () => {},
      onSelectBooth: () => {},
      empty: createElement('p', { className: 'empty-marker' }, '没有匹配的任务。'),
    };

    // Desktop with stars priority style: renders table, joined tag, thumbnail, ¥0 無料, merged progress, customer pills, and exact 2 priority badges (1 booth + 1 product; none on normal productless or customer pills)
    const desktopHtml = renderToStaticMarkup(
      createElement(
        PriorityDisplayStyleProvider,
        { mode: 'five_tier', style: { preset: 'stars', styleId: null, styleName: null, tiers: null } },
        createElement(TaskProductSummaryView, { ...baseProps, isMobile: false }),
      ),
    );
    assert.match(desktopHtml, /task-product-table/);
    assert.match(desktopHtml, /A-01ab/);
    assert.match(desktopHtml, /星尘社团/);
    assert.match(desktopHtml, /合摊/);
    assert.match(desktopHtml, /tm-product-thumb/);
    assert.match(desktopHtml, /¥1,500/);
    assert.match(desktopHtml, /¥0 無料/);
    assert.match(desktopHtml, /已购 2 \/ 共需 5 件/);
    assert.match(desktopHtml, /共需 1 件/);
    assert.match(desktopHtml, /纯摊位任务/);
    assert.match(desktopHtml, /周九/);
    assert.match(desktopHtml, /安一/);
    assert.match(desktopHtml, /data-current="true"/);
    assert.match(desktopHtml, /★★★★★/);
    assert.equal((desktopHtml.match(/field-priority-pill/gu) ?? []).length, 2);

    // Mobile layout renders compact cards without table
    const mobileHtml = renderToStaticMarkup(
      createElement(
        PriorityDisplayStyleProvider,
        { mode: 'five_tier', style: { preset: 'standard', styleId: null, styleName: null, tiers: null } },
        createElement(TaskProductSummaryView, { ...baseProps, isMobile: true }),
      ),
    );
    assert.match(mobileHtml, /tm-product-stream/);
    assert.match(mobileHtml, /tm-product-card/);
    assert.doesNotMatch(mobileHtml, /<table/);

    // priorityMode === 'off' hides ALL priority badges
    const noPrioHtml = renderToStaticMarkup(
      createElement(
        PriorityDisplayStyleProvider,
        { mode: 'off', style: { preset: 'stars', styleId: null, styleName: null, tiers: null } },
        createElement(TaskProductSummaryView, { ...baseProps, priorityMode: 'off', isMobile: false }),
      ),
    );
    assert.equal((noPrioHtml.match(/field-priority-pill/gu) ?? []).length, 0);

    // Empty state renders provided empty node
    const emptyHtml = renderToStaticMarkup(
      createElement(TaskProductSummaryView, { ...baseProps, days: [], isMobile: false }),
    );
    assert.match(emptyHtml, /empty-marker/);
    assert.match(emptyHtml, /没有匹配的任务。/);
  } finally {
    await server.close();
  }
});
