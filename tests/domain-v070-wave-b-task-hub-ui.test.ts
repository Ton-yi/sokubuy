import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import type { DemandPriority, FieldDemandImage } from '../src/lib/cloud-demand.ts';
import { taskBoothGroup, taskHallFilter, type ManagedTask } from '../src/lib/task-management.ts';
import { buildDesktopTaskGroups } from '../src/lib/task-management-adaptive.ts';
import {
  DEFAULT_TASK_MANAGEMENT_FILTERS,
  matchesTaskManagementFilters,
  shouldShowDayFilter,
  shouldShowHallFilter,
} from '../src/lib/task-management-filters.ts';
import { buildTaskProductSummaryGroups } from '../src/lib/task-management-product-view.ts';
import { tasksManageViewsZh } from '../src/i18n/tasks-manage-views-zh.ts';
import { tasksManageViewsJa } from '../src/i18n/tasks-manage-views-ja.ts';
import { tasksManageViewsEn } from '../src/i18n/tasks-manage-views-en.ts';
import { tasksManageZh } from '../src/i18n/tasks-manage-zh.ts';
import { tasksManageJa } from '../src/i18n/tasks-manage-ja.ts';
import { tasksManageEn } from '../src/i18n/tasks-manage-en.ts';

const root = new URL('../', import.meta.url);
const readSource = (rel: string) => readFileSync(new URL(rel, root), 'utf8');
const fileExists = (rel: string) => existsSync(new URL(rel, root));
const countLines = (rel: string) => readSource(rel).replace(/\r?\n$/, '').split(/\r?\n/).length;

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

type TaskOverrides = {
  eventDay?: string | null;
  eventMapId?: string;
  venueName?: string;
  hallName?: string;
  eventBoothId?: string;
  boothCode?: string;
  boothName?: string | null;
  customerName?: string;
  customerDemandId?: string | null;
  itemName?: string;
  quantityRequested?: number;
  unitLabel?: string;
  referenceUnitPriceMinor?: number | null;
  priority?: DemandPriority;
  catalogImages?: FieldDemandImage[];
  productImages?: FieldDemandImage[];
  boothPhoto?: FieldDemandImage | null;
  note?: string | null;
  boothCustomerNote?: string | null;
  boothTaskNoteText?: string | null;
  resultStatus?: ManagedTask['state']['resultStatus'];
  purchase?: ManagedTask['state']['purchase'];
  boothPurchase?: ManagedTask['state']['boothPurchase'];
  assigneeIds?: string[];
};

function makeManagedTask(id: string, overrides: TaskOverrides = {}): ManagedTask {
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
      boothName: overrides.boothName === undefined ? '月见堂' : overrides.boothName,
      customerRef: `cust-${id}`,
      customerName: overrides.customerName ?? '客户甲',
      customerDemandId: overrides.customerDemandId === undefined ? `dem-${id}` : overrides.customerDemandId,
      itemName: overrides.itemName ?? '新刊套组',
      quantityRequested: overrides.quantityRequested ?? 1,
      unitLabel: overrides.unitLabel ?? '本',
      maxUnitPriceMinor: null,
      referenceUnitPriceMinor: overrides.referenceUnitPriceMinor === undefined ? 1500 : overrides.referenceUnitPriceMinor,
      priority: overrides.priority ?? 'normal',
      catalogImages: overrides.catalogImages,
      productImages: overrides.productImages,
      boothPhoto: overrides.boothPhoto,
      note: overrides.note ?? null,
      boothCustomerNote: overrides.boothCustomerNote ?? null,
      boothTaskNote: overrides.boothTaskNoteText
        ? { text: overrides.boothTaskNoteText, images: [], version: '1' }
        : null,
      boothURL: null,
      executionStatus: resultStatus === 'not_recorded' ? 'assigned' : 'done',
      resultStatus,
    },
    state: {
      taskId: id,
      version: '1',
      executionStatus: resultStatus === 'not_recorded' ? 'assigned' : 'done',
      resultStatus,
      provisional: null,
      purchase,
      ...(overrides.boothPurchase !== undefined ? { boothPurchase: overrides.boothPurchase } : {}),
      ...(overrides.assigneeIds !== undefined ? { assigneeIds: overrides.assigneeIds } : {}),
    },
  };
}

const dummyScope = {
  client: {} as never,
  teamId: 'team-1',
  eventId: 'event-1',
  userId: 'user-1',
};

let server: ViteDevServer;

before(async () => {
  server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
});

after(async () => {
  await server.close();
});

// ============================================================================
// 1. Pure helpers: 3-mode view persistence & buildTaskGalleryCards
// ============================================================================

test('B2-1: readTaskListViewMode / writeTaskListViewMode accept tasks, products, and gallery with safe fallback', async () => {
  const mod = await server.ssrLoadModule('/src/lib/task-management-product-view.ts');

  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
  };

  assert.equal(mod.readTaskListViewMode(null), 'tasks');
  assert.equal(mod.readTaskListViewMode(mockStorage), 'tasks');

  store.set(mod.TASK_LIST_VIEW_MODE_STORAGE_KEY, 'unknown-mode');
  assert.equal(mod.readTaskListViewMode(mockStorage), 'tasks');

  assert.equal(mod.writeTaskListViewMode(mockStorage, 'products'), true);
  assert.equal(mod.readTaskListViewMode(mockStorage), 'products');

  assert.equal(mod.writeTaskListViewMode(mockStorage, 'gallery'), true);
  assert.equal(store.get(mod.TASK_LIST_VIEW_MODE_STORAGE_KEY), 'gallery');
  assert.equal(mod.readTaskListViewMode(mockStorage), 'gallery');

  assert.equal(mod.writeTaskListViewMode(mockStorage, 'tasks'), true);
  assert.equal(mod.readTaskListViewMode(mockStorage), 'tasks');
});

test('B2-2: buildTaskGalleryCards aggregates multi-customer booths, pricing, images, notes, status, and priorityMode', async () => {
  const galleryMod = await server.ssrLoadModule('/src/lib/task-management-gallery.ts');
  assert.equal(
    typeof galleryMod.buildTaskGalleryCards,
    'function',
    'src/lib/task-management-gallery.ts must export buildTaskGalleryCards',
  );

  const catalogImg: FieldDemandImage = { path: 'team/ev/b1/oshinagaki.jpg', url: 'https://example.test/oshinagaki.jpg', alt: '品书图' };
  const boothImg: FieldDemandImage = { path: 'team/ev/b2/booth.jpg', url: 'https://example.test/booth.jpg', alt: '摊位图' };
  const productImg: FieldDemandImage = { path: 'team/ev/b3/item.jpg', url: 'https://example.test/item.jpg', alt: '商品图' };

  // Intentionally unsorted input order to verify deterministic booth sorting
  const tBooth4 = makeManagedTask('t4', {
    eventDay: '2026-12-31',
    venueName: '东京国际展示场',
    hallName: '西1展厅',
    eventBoothId: 'booth-4',
    boothCode: 'B-02a',
    boothName: '无图社团',
    customerName: '客户丁',
    itemName: '限定画集',
    quantityRequested: 1,
    referenceUnitPriceMinor: 2500,
    priority: 'low',
    resultStatus: 'unavailable',
  });
  const tBooth1A = makeManagedTask('t1a', {
    eventDay: '2026-12-30',
    eventBoothId: 'booth-1',
    boothCode: 'A-01a',
    boothName: '月见堂',
    customerName: '客户甲',
    itemName: '新刊套组',
    quantityRequested: 2,
    referenceUnitPriceMinor: 1500,
    priority: 'normal',
    catalogImages: [catalogImg],
    productImages: [productImg],
    boothTaskNoteText: '先确认新刊特典纸袋',
    resultStatus: 'purchased',
    purchase: {
      id: 'p1',
      quantity: 2,
      unitPriceMinor: 1500,
      amountMinor: 3000,
      note: '',
      resultStatus: 'purchased',
      recordedBy: 'runner-1',
      recordedAt: '2026-12-30T03:00:00Z',
    },
  });
  const tBooth1B = makeManagedTask('t1b', {
    eventDay: '2026-12-30',
    eventBoothId: 'booth-1',
    boothCode: 'A-01a',
    boothName: '月见堂',
    customerName: '客户乙',
    itemName: '亚克力立牌',
    quantityRequested: 3,
    referenceUnitPriceMinor: 800,
    priority: 'must',
    productImages: [productImg],
    resultStatus: 'not_recorded',
  });
  const tBooth1C = makeManagedTask('t1c', {
    eventDay: '2026-12-30',
    eventBoothId: 'booth-1',
    boothCode: 'A-01a',
    boothName: '月见堂',
    customerName: '客户甲', // duplicate customer in same booth
    itemName: '贴纸组',
    quantityRequested: 1,
    referenceUnitPriceMinor: null, // unpriced alongside priced items
    priority: 'high',
    resultStatus: 'not_recorded',
  });
  const tBooth2 = makeManagedTask('t2', {
    eventDay: '2026-12-30',
    eventBoothId: 'booth-2',
    boothCode: 'A-02b',
    boothName: '星尘工房',
    customerName: '客户丙',
    itemName: '既刊合集',
    quantityRequested: 2,
    referenceUnitPriceMinor: null, // all items unpriced -> plannedMinor null
    priority: 'high',
    boothPhoto: boothImg,
    resultStatus: 'not_recorded',
  });
  const tBooth3 = makeManagedTask('t3', {
    eventDay: '2026-12-30',
    eventBoothId: 'booth-3',
    boothCode: 'B-01a',
    boothName: '苍月书房',
    customerName: '客户乙',
    itemName: '海报筒',
    quantityRequested: 1,
    referenceUnitPriceMinor: 1200,
    priority: 'normal',
    productImages: [productImg],
    resultStatus: 'purchased',
    purchase: {
      id: 'p3',
      quantity: 1,
      unitPriceMinor: 1200,
      amountMinor: 1200,
      note: '',
      resultStatus: 'purchased',
      recordedBy: 'runner-1',
      recordedAt: '2026-12-30T03:05:00Z',
    },
  });

  const input = [tBooth4, tBooth1B, tBooth3, tBooth2, tBooth1C, tBooth1A];
  const cards = galleryMod.buildTaskGalleryCards(input, { priorityMode: 'five_tier' });

  assert.equal(cards.length, 4, 'should group 6 tasks across 4 distinct booths');
  assert.deepEqual(
    cards.map((c: { boothCode: string }) => c.boothCode),
    ['A-01a', 'A-02b', 'B-01a', 'B-02a'],
    'cards must be sorted deterministically by day/venue/hall/boothCode',
  );

  // Card 0: multi-customer same-booth aggregation
  const c1 = cards[0];
  assert.equal(c1.boothId, taskBoothGroup(tBooth1A.row));
  assert.equal(c1.boothCode, 'A-01a');
  assert.equal(c1.boothName, '月见堂');
  assert.equal(c1.day, '2026-12-30');
  assert.equal(c1.hallName, '东1展厅');
  assert.equal(c1.venueName, '东京国际展示场');
  assert.equal(c1.priority, 'must');
  assert.equal(c1.purchaseStatus, 'partial');
  assert.equal(c1.itemCount, 3);
  assert.equal(c1.totalRequested, 6);
  assert.equal(Number(c1.plannedMinor), 5400);
  assert.deepEqual([...c1.customers].sort(), ['客户甲', '客户乙'].sort());
  assert.equal(c1.customers.length, 2, 'customers must be deduplicated');
  assert.deepEqual(c1.coverImage, catalogImg, 'coverImage should prefer catalog image over product image');
  assert.ok(typeof c1.noteSnippet === 'string' && c1.noteSnippet.includes('先确认新刊特典纸袋'));
  assert.equal(c1.representativeTask.row.eventBoothId, 'booth-1');
  assert.equal(c1.tasks.length, 3);

  // Card 1: booth photo fallback + all-unpriced plannedMinor === null
  const c2 = cards[1];
  assert.equal(c2.boothCode, 'A-02b');
  assert.equal(c2.plannedMinor, null, 'all-unpriced booth must report plannedMinor as null');
  assert.equal(c2.purchaseStatus, 'pending');
  assert.deepEqual(c2.coverImage, boothImg);
  assert.equal(c2.noteSnippet, null);

  // Card 2: product image fallback + purchased status
  const c3 = cards[2];
  assert.equal(c3.boothCode, 'B-01a');
  assert.equal(c3.purchaseStatus, 'purchased');
  assert.deepEqual(c3.coverImage, productImg);
  assert.equal(Number(c3.plannedMinor), 1200);

  // Card 3: no-image fallback -> coverImage === null, unavailable status, Day 2
  const c4 = cards[3];
  assert.equal(c4.day, '2026-12-31');
  assert.equal(c4.coverImage, null, 'booth without any image must report coverImage as null');
  assert.equal(c4.purchaseStatus, 'unavailable');

  // priorityMode: 'off' clears priority on every gallery card
  const cardsOff = galleryMod.buildTaskGalleryCards(input, { priorityMode: 'off' });
  assert.equal(cardsOff.length, 4);
  for (const card of cardsOff) {
    assert.equal(card.priority, undefined, 'priorityMode: "off" must omit card priority');
  }

  // Pending-allocation or unallocated booth receipt must report 'partial' (never 'purchased' or 'pending')
  const tPendingAlloc = makeManagedTask('t-pa', {
    eventBoothId: 'booth-pa',
    boothCode: 'C-01a',
    resultStatus: 'purchased',
    purchase: {
      id: 'p-pa',
      quantity: 1,
      unitPriceMinor: 1000,
      amountMinor: 1000,
      note: '',
      resultStatus: 'purchased',
      recordedBy: 'runner-1',
      recordedAt: '2026-12-30T03:10:00Z',
    },
    boothPurchase: {
      id: 'bp-pa',
      outcome: 'purchased',
      amountMinor: 2000,
      note: '',
      products: [{ key: '["新刊",1000]', quantity: 2 }],
      pendingAllocation: true,
    },
  });
  const tUnallocOnly = makeManagedTask('t-ua', {
    eventBoothId: 'booth-ua',
    boothCode: 'C-02a',
    resultStatus: 'not_recorded',
    boothPurchase: {
      id: 'bp-ua',
      outcome: 'purchased',
      amountMinor: 1000,
      note: '',
      products: [{ key: '["新刊",1000]', quantity: 1 }],
      pendingAllocation: false,
    },
  });
  const receiptCards = galleryMod.buildTaskGalleryCards([tPendingAlloc, tUnallocOnly]);
  assert.equal(receiptCards.find((c: { boothCode: string }) => c.boothCode === 'C-01a')?.purchaseStatus, 'partial');
  assert.equal(receiptCards.find((c: { boothCode: string }) => c.boothCode === 'C-02a')?.purchaseStatus, 'partial');
});

// ============================================================================
// 2. Existing filter & grouping invariants remain intact
// ============================================================================

test('B2-3: existing filter visibility, matching, desktop groups, and product summary groups remain intact', () => {
  const t1 = makeManagedTask('f1', { eventDay: '2026-12-30', hallName: '东1展厅', boothCode: 'A-01a', customerName: '客户甲', priority: 'high' });
  const t2 = makeManagedTask('f2', { eventDay: '2026-12-31', hallName: '西1展厅', eventBoothId: 'booth-2', boothCode: 'B-02b', customerName: '客户乙', priority: 'low' });

  assert.equal(shouldShowDayFilter({ days: ['2026-12-30'] }), false);
  assert.equal(shouldShowDayFilter({ days: ['2026-12-30', '2026-12-31'] }), true);
  assert.equal(shouldShowHallFilter({ hallKeys: [taskHallFilter(t1.row)] }), false);
  assert.equal(shouldShowHallFilter({ hallKeys: [taskHallFilter(t1.row), taskHallFilter(t2.row)] }), true);

  assert.equal(
    matchesTaskManagementFilters(
      t1,
      { ...DEFAULT_TASK_MANAGEMENT_FILTERS, day: '2026-12-30', customers: ['客户甲'], priorities: ['high'] },
      { priorityMode: 'three_tier', review: null, terms: ['月见堂'] },
    ),
    true,
  );
  assert.equal(
    matchesTaskManagementFilters(
      t2,
      { ...DEFAULT_TASK_MANAGEMENT_FILTERS, day: '2026-12-30' },
      { priorityMode: 'three_tier', review: null, terms: [] },
    ),
    false,
  );

  const desktop = buildDesktopTaskGroups([t1, t2], [], false);
  assert.equal(desktop.days.length, 2);
  assert.equal(desktop.taskGroups.size, 2);

  const productDays = buildTaskProductSummaryGroups([t1, t2], [], false, { priorityMode: 'three_tier' });
  assert.equal(productDays.length, 2);
  assert.equal(productDays[0].halls[0].booths[0].products.length, 1);
});

// ============================================================================
// 3. Trilingual SSR: TaskListViewModeToggle, TaskGalleryView, TaskBatchBar
// ============================================================================

test('B2-4: TaskListViewModeToggle, TaskGalleryView, and TaskBatchBar SSR render cleanly across zh-CN/ja/en', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const { TaskListViewModeToggle } = await server.ssrLoadModule('/src/components/task-management/TaskProductSummaryRowItem.tsx');
  const { buildTaskGalleryCards } = await server.ssrLoadModule('/src/lib/task-management-gallery.ts');
  const { default: TaskGalleryView } = await server.ssrLoadModule('/src/components/task-management/TaskGalleryView.tsx');
  const { default: TaskBatchBar } = await server.ssrLoadModule('/src/components/task-management/TaskBatchBar.tsx');

  const withImgTask = makeManagedTask('g1', {
    eventBoothId: 'booth-g1',
    boothCode: 'A-01a',
    boothName: '月见堂',
    customerName: '客户甲',
    itemName: '新刊套组',
    quantityRequested: 2,
    referenceUnitPriceMinor: 1500,
    priority: 'must',
    catalogImages: [{ path: 'team/ev/g1/menu.jpg', url: 'https://example.test/menu.jpg', alt: '品书图' }],
  });
  const noImgTask = makeManagedTask('g2', {
    eventBoothId: 'booth-g2',
    boothCode: 'B-02a',
    boothName: '无图社团',
    customerName: '客户乙',
    itemName: '明信片',
    quantityRequested: 1,
    referenceUnitPriceMinor: 500,
    priority: 'normal',
  });
  const cards = buildTaskGalleryCards([withImgTask, noImgTask], { priorityMode: 'five_tier' });

  try {
    for (const locale of ['zh-CN', 'ja', 'en'] as const) {
      i18n.setLocale(locale);

      // 1) TaskListViewModeToggle has 3 segments: tasks, products, gallery
      const toggleHtml = renderToStaticMarkup(createElement(TaskListViewModeToggle, {
        value: 'gallery',
        onChange() {},
        isMobile: false,
        scene: 'crisp',
      }));
      const segButtons = toggleHtml.match(/<button\b[^>]*>/g) ?? [];
      assert.equal(segButtons.length, 3, `TaskListViewModeToggle (${locale}) must render 3 view segments (tasks, products, gallery)`);
      assert.ok(
        segButtons.some(tag => /aria-pressed="true"|data-pressed/.test(tag)),
        `TaskListViewModeToggle (${locale}) must mark active gallery segment pressed`,
      );
      assert.equal(toggleHtml.includes('undefined'), false, `TaskListViewModeToggle (${locale}) leaked undefined`);

      // 2) TaskGalleryView renders image & placeholder cards, booth code, circle name, customers, planned JPY, and review check
      const galleryHtml = renderToStaticMarkup(createElement(TaskGalleryView, {
        cards,
        scope: dummyScope,
        priorityMode: 'five_tier',
        isMobile: false,
        dayLabel: (d: string | null) => d ?? '未指定',
        selected: new Set<string>(),
        activeBoothId: cards[0]?.boothId,
        review: { confirmations: { [withImgTask.row.taskId]: withImgTask.state.version } },
        onSelectBooth() {},
        onSelectTasks() {},
        onConfirmTasks() {},
        empty: createElement('div', null, 'empty'),
      }));
      assert.ok(galleryHtml.includes('A-01a') && galleryHtml.includes('B-02a'), `TaskGalleryView (${locale}) missing booth codes`);
      assert.ok(galleryHtml.includes('月见堂') && galleryHtml.includes('无图社团'), `TaskGalleryView (${locale}) missing circle names`);
      assert.ok(galleryHtml.includes('客户甲') && galleryHtml.includes('客户乙'), `TaskGalleryView (${locale}) missing customer pills`);
      assert.match(galleryHtml, /3,000|3000/, `TaskGalleryView (${locale}) missing planned JPY amount`);
      assert.match(galleryHtml, /<img\b/, `TaskGalleryView (${locale}) must render real image for image-bearing booth`);
      assert.match(
        galleryHtml,
        /placeholder|no-image|empty-cover|fallback/i,
        `TaskGalleryView (${locale}) must render dedicated placeholder surface for booths without images`,
      );
      assert.match(
        galleryHtml,
        /type="checkbox"|data-review|review/i,
        `TaskGalleryView (${locale}) must render review check control when review is non-null`,
      );
      assert.equal(galleryHtml.includes('undefined'), false, `TaskGalleryView (${locale}) leaked undefined`);

      // 3) TaskBatchBar renders sticky .task-management-batch-dock with count + 3 action buttons
      const batchHtml = renderToStaticMarkup(createElement(TaskBatchBar, {
        selectedCount: 3,
        canMove: true,
        canDelete: true,
        deleting: false,
        scene: 'crisp',
        onMoveDay() {},
        onDelete() {},
        onClear() {},
      }));
      assert.match(batchHtml, /class="[^"]*\btask-management-batch-dock\b/, `TaskBatchBar (${locale}) must render .task-management-batch-dock`);
      assert.ok(batchHtml.includes('3'), `TaskBatchBar (${locale}) must render selected count`);
      const batchButtons = batchHtml.match(/<button\b[^>]*>/g) ?? [];
      assert.ok(batchButtons.length >= 3, `TaskBatchBar (${locale}) must render move day, delete, and clear selection buttons`);
      assert.equal(batchHtml.includes('undefined'), false, `TaskBatchBar (${locale}) leaked undefined`);
    }
  } finally {
    i18n.setLocale('zh-CN');
  }
});

// ============================================================================
// 4. Structural, line-count, CSS token, i18n parity & desktop filter guards
// ============================================================================

test('B2-5: Task Hub line caps, OKLCH-only CSS, i18n parity, and single-row compact desktop filter bar', () => {
  assert.ok(countLines('src/components/TaskManagementPage.tsx') < 1200, 'TaskManagementPage.tsx must stay < 1200 lines');

  const caps: readonly [string, number][] = [
    ['src/lib/task-management-gallery.ts', 260],
    ['src/components/task-management/TaskGalleryView.tsx', 350],
    ['src/components/task-management/task-gallery-view.css', 300],
    ['src/components/task-management/TaskBatchBar.tsx', 150],
  ];
  for (const [rel, max] of caps) {
    assert.ok(fileExists(rel), `${rel} must exist`);
    const lines = countLines(rel);
    assert.ok(lines <= max, `${rel} has ${lines} lines (limit <= ${max})`);
  }

  const galleryCss = stripCssComments(readSource('src/components/task-management/task-gallery-view.css'));
  assert.doesNotMatch(
    galleryCss,
    /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/,
    'task-gallery-view.css must use OKLCH / --ui-* tokens only (zero hardcoded hex/rgb/hsl)',
  );
  assert.match(
    galleryCss,
    /@media\s*\(\s*min-width:\s*860px\s*\)[\s\S]*\.tm-gallery-scroll[\s\S]*overflow-y:\s*auto/,
    'task-gallery-view.css must bound desktop gallery scroll so the right inspector stays beside long lists',
  );

  // i18n key parity + <= 350 lines
  for (const rel of [
    'src/i18n/tasks-manage-views-zh.ts',
    'src/i18n/tasks-manage-views-ja.ts',
    'src/i18n/tasks-manage-views-en.ts',
    'src/i18n/tasks-manage-zh.ts',
    'src/i18n/tasks-manage-ja.ts',
    'src/i18n/tasks-manage-en.ts',
  ]) {
    assert.ok(countLines(rel) <= 350, `${rel} must stay <= 350 lines`);
  }

  const placeholdersOf = (text: string) => [...text.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map(m => m[1]).sort();
  for (const [name, zhObj, jaObj, enObj] of [
    ['tasks-manage-views', tasksManageViewsZh, tasksManageViewsJa, tasksManageViewsEn],
    ['tasks-manage', tasksManageZh, tasksManageJa, tasksManageEn],
  ] as const) {
    const zhKeys = Object.keys(zhObj).sort();
    const jaKeys = Object.keys(jaObj).sort();
    const enKeys = Object.keys(enObj).sort();
    assert.deepEqual(jaKeys, zhKeys, `${name} ja keys must match zh keys`);
    assert.deepEqual(enKeys, zhKeys, `${name} en keys must match zh keys`);
    for (const key of zhKeys) {
      const zh = (zhObj as Record<string, string>)[key];
      const ja = (jaObj as Record<string, string>)[key];
      const en = (enObj as Record<string, string>)[key];
      assert.ok(typeof zh === 'string' && zh.trim().length > 0, `${name} zh.${key} must be non-empty`);
      assert.ok(typeof ja === 'string' && ja.trim().length > 0, `${name} ja.${key} must be non-empty`);
      assert.ok(typeof en === 'string' && en.trim().length > 0, `${name} en.${key} must be non-empty`);
      assert.deepEqual(placeholdersOf(ja), placeholdersOf(zh), `${name} ja.${key} placeholders must match zh`);
      assert.deepEqual(placeholdersOf(en), placeholdersOf(zh), `${name} en.${key} placeholders must match zh`);
    }
  }

  // Desktop filter bar keeps .task-management-filters-reset and visually-hidden labels (.task-management-sr)
  const filtersSrc = readSource('src/components/task-management/useTaskListFilters.tsx');
  assert.match(filtersSrc, /task-management-filters-reset/, 'useTaskListFilters.tsx must keep .task-management-filters-reset');
  assert.match(
    filtersSrc,
    /className="[^"]*\btask-management-sr\b/,
    'useTaskListFilters.tsx desktop filter controls must use visually-hidden .task-management-sr labels',
  );
  assert.doesNotMatch(
    filtersSrc,
    /<label\s+htmlFor=\{[^}]+\}>/,
    'useTaskListFilters.tsx desktop filter fields must not render visible stacked top <label htmlFor={...}> without .task-management-sr',
  );
});

// ============================================================================
// 5. Right inspector collapse toggle, magnetic-snap drag resize & Lab UX/UI
// ============================================================================

test('B2-6: task-management-inspector computes bounds, magnetic snap at default width, keyboard stepping, and safe storage persistence', async () => {
  const mod = await server.ssrLoadModule('/src/lib/task-management-inspector.ts');
  assert.equal(typeof mod.computeInspectorWidthBounds, 'function');
  assert.equal(typeof mod.resolveDraggedInspectorWidth, 'function');
  assert.equal(typeof mod.stepInspectorWidth, 'function');
  assert.equal(typeof mod.readInspectorLayout, 'function');
  assert.equal(typeof mod.writeInspectorLayout, 'function');

  // Responsive bounds across desktop widths
  const wideBounds = mod.computeInspectorWidthBounds(1400);
  assert.equal(wideBounds.min, 320);
  assert.equal(wideBounds.max, 720);
  assert.ok(wideBounds.defaultWidth >= 360 && wideBounds.defaultWidth <= 480);

  const midBounds = mod.computeInspectorWidthBounds(960);
  assert.equal(midBounds.min, 320);
  assert.ok(midBounds.max <= 960 - 420, 'max inspector width must keep the list readable');
  assert.ok(midBounds.defaultWidth >= midBounds.min && midBounds.defaultWidth <= midBounds.max);

  // Magnetic snap engages within threshold of defaultWidth and clears storedWidth to null
  const snapNearPlus = mod.resolveDraggedInspectorWidth(wideBounds.defaultWidth + 10, 1400);
  assert.equal(snapNearPlus.snappedToDefault, true);
  assert.equal(snapNearPlus.widthPx, wideBounds.defaultWidth);
  assert.equal(snapNearPlus.storedWidth, null);

  const snapNearMinus = mod.resolveDraggedInspectorWidth(wideBounds.defaultWidth - 12, 1400);
  assert.equal(snapNearMinus.snappedToDefault, true);
  assert.equal(snapNearMinus.widthPx, wideBounds.defaultWidth);
  assert.equal(snapNearMinus.storedWidth, null);

  // Outside snap window keeps exact clamped width
  const wider = mod.resolveDraggedInspectorWidth(wideBounds.defaultWidth + 90, 1400);
  assert.equal(wider.snappedToDefault, false);
  assert.equal(wider.widthPx, wideBounds.defaultWidth + 90);
  assert.equal(wider.storedWidth, wideBounds.defaultWidth + 90);

  // Extreme drags clamp to [min, max]
  assert.equal(mod.resolveDraggedInspectorWidth(120, 1400).widthPx, wideBounds.min);
  assert.equal(mod.resolveDraggedInspectorWidth(1200, 1400).widthPx, wideBounds.max);

  // Explicit disableSnap bypasses magnetism
  const fine = mod.resolveDraggedInspectorWidth(wideBounds.defaultWidth + 6, 1400, { disableSnap: true });
  assert.equal(fine.snappedToDefault, false);
  assert.equal(fine.widthPx, wideBounds.defaultWidth + 6);

  // Keyboard stepping moves width & snaps when landing near default
  const stepped = mod.stepInspectorWidth(wideBounds.defaultWidth, 48, 1400);
  assert.equal(stepped.widthPx, wideBounds.defaultWidth + 48);
  assert.equal(stepped.snappedToDefault, false);

  // Persistence round-trip + malformed fallback
  const map = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
  };
  assert.deepEqual(mod.readInspectorLayout(mockStorage), { collapsed: false, width: null });
  assert.equal(mod.writeInspectorLayout(mockStorage, { collapsed: true, width: 520 }), true);
  assert.deepEqual(mod.readInspectorLayout(mockStorage), { collapsed: true, width: 520 });
  map.set(mod.TASK_INSPECTOR_LAYOUT_STORAGE_KEY, '{bad-json');
  assert.deepEqual(mod.readInspectorLayout(mockStorage), { collapsed: false, width: null });
  map.set(mod.TASK_INSPECTOR_LAYOUT_STORAGE_KEY, JSON.stringify({ collapsed: false, width: 9999 }));
  assert.deepEqual(mod.readInspectorLayout(mockStorage), { collapsed: false, width: null });
});

test('B2-7: TaskInspectorChrome SSR, separator ARIA, line caps, and OKLCH-only inspector CSS across zh-CN/ja/en', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const chromeMod = await server.ssrLoadModule('/src/components/task-management/TaskInspectorChrome.tsx');
  assert.equal(typeof chromeMod.TaskInspectorToggleButton, 'function');
  assert.equal(typeof chromeMod.TaskInspectorResizeHandle, 'function');

  try {
    for (const locale of ['zh-CN', 'ja', 'en'] as const) {
      i18n.setLocale(locale);

      const expandedToggle = renderToStaticMarkup(createElement(chromeMod.TaskInspectorToggleButton, {
        collapsed: false,
        onToggle() {},
      }));
      assert.match(expandedToggle, /aria-expanded="true"/, `toggle expanded (${locale}) must set aria-expanded="true"`);
      assert.equal(expandedToggle.includes('undefined'), false);

      const collapsedToggle = renderToStaticMarkup(createElement(chromeMod.TaskInspectorToggleButton, {
        collapsed: true,
        onToggle() {},
      }));
      assert.match(collapsedToggle, /aria-expanded="false"/, `toggle collapsed (${locale}) must set aria-expanded="false"`);
      assert.equal(collapsedToggle.includes('undefined'), false);

      const handleHtml = renderToStaticMarkup(createElement(chromeMod.TaskInspectorResizeHandle, {
        widthPx: 420,
        defaultWidthPx: 420,
        minWidthPx: 320,
        maxWidthPx: 720,
        dragging: true,
        snappedToDefault: true,
        onPointerDown() {},
        onDoubleClick() {},
        onKeyDown() {},
      }));
      assert.match(handleHtml, /role="separator"/, `resize handle (${locale}) must render role="separator"`);
      assert.match(handleHtml, /aria-orientation="vertical"/, `resize handle (${locale}) must set aria-orientation="vertical"`);
      assert.match(handleHtml, /aria-valuemin="320"/);
      assert.match(handleHtml, /aria-valuemax="720"/);
      assert.match(handleHtml, /aria-valuenow="420"/);
      assert.match(handleHtml, /data-snapped="true"/, `resize handle (${locale}) must expose data-snapped="true" when snapped`);
      assert.equal(handleHtml.includes('undefined'), false);
    }
  } finally {
    i18n.setLocale('zh-CN');
  }

  // Modular line caps & OKLCH-only CSS
  for (const [rel, max] of [
    ['src/lib/task-management-inspector.ts', 220],
    ['src/components/task-management/useTaskInspectorPane.ts', 200],
    ['src/components/task-management/TaskInspectorChrome.tsx', 240],
    ['src/components/task-management/task-inspector.css', 350],
  ] as const) {
    assert.ok(fileExists(rel), `${rel} must exist`);
    const lines = countLines(rel);
    assert.ok(lines <= max, `${rel} has ${lines} lines (limit <= ${max})`);
  }

  const inspectorCss = stripCssComments(readSource('src/components/task-management/task-inspector.css'));
  assert.doesNotMatch(
    inspectorCss,
    /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/,
    'task-inspector.css must use OKLCH / --ui-* tokens only (zero hardcoded hex/rgb/hsl)',
  );
  // Keep Chinese passphrase terminology clean across updated view messages
  for (const [key, value] of Object.entries(tasksManageViewsZh)) {
    assert.equal(value.includes('口令'), false, `tasks-manage-views-zh.${key} must never use 口令`);
    assert.equal(value.includes('合言葉'), false, `tasks-manage-views-zh.${key} must never use 合言葉`);
  }
});

// ============================================================================
// 6. Lab Hall-card Task List, Product Summary cards & Reconciliation unification
// ============================================================================

test('B2-8: task-management-booth-summary aggregates booth metrics, tones, status, overview, and default-collapsed state', async () => {
  const mod = await server.ssrLoadModule('/src/lib/task-management-booth-summary.ts');
  assert.equal(typeof mod.customerAvatarTone, 'function');
  assert.equal(typeof mod.customerAvatarInitial, 'function');
  assert.equal(typeof mod.summarizeBoothCard, 'function');
  assert.equal(typeof mod.summarizeDisplayedOverview, 'function');
  assert.equal(typeof mod.resolveDefaultCollapsedSet, 'function');

  // Deterministic customer avatar tones and initials
  const t1 = mod.customerAvatarTone('田中');
  const t2 = mod.customerAvatarTone('田中');
  assert.equal(t1, t2, 'same customer name must always produce the same avatar tone');
  assert.ok(['emerald', 'violet', 'terracotta', 'sky', 'rose', 'amber'].includes(t1));
  assert.equal(mod.customerAvatarInitial('田中'), '田');
  assert.equal(mod.customerAvatarInitial('  Alice '), 'A');

  const tasks = [
    makeManagedTask('b1-1', {
      eventBoothId: 'booth-a12',
      boothCode: '東A-12a',
      boothName: '蒼月書房',
      customerName: '田中',
      itemName: '新刊套组',
      quantityRequested: 2,
      referenceUnitPriceMinor: 3000,
      priority: 'high',
      resultStatus: 'purchased',
      assigneeIds: ['u-1'],
      catalogImages: [{ url: 'https://example.com/menu.jpg', alt: '品书图' }],
    }),
    makeManagedTask('b1-2', {
      eventBoothId: 'booth-a12',
      boothCode: '東A-12a',
      boothName: '蒼月書房',
      customerName: '佐藤',
      itemName: '挂画',
      quantityRequested: 3,
      referenceUnitPriceMinor: 2000,
      priority: 'normal',
      resultStatus: 'not_recorded',
      assigneeIds: ['u-1', 'u-2'],
    }),
  ];

  const memberNames = new Map([['u-1', 'アキラ'], ['u-2', 'ミナ']]);
  const card = mod.summarizeBoothCard(tasks, { memberNames, priorityMode: 'three_tier', assignmentEnabled: true });
  assert.equal(card.highestPriority, 'high');
  assert.equal(card.hasOshinagaki, true);
  assert.equal(card.status, 'partial', 'mixed purchased + pending booth aggregates to partial');
  assert.deepEqual(card.assignees, ['アキラ', 'ミナ']);
  assert.equal(card.customers.length, 2);
  assert.equal(card.customers[0].initial, '田');
  assert.equal(card.customers[1].initial, '佐');
  assert.equal(card.itemCount, 2);
  assert.equal(card.totalQuantity, 5);
  assert.equal(card.knownTotalMinor, 12000);
  assert.equal(card.unpricedCount, 0);

  const overview = mod.summarizeDisplayedOverview(tasks, 1);
  assert.equal(overview.boothCount, 1);
  assert.equal(overview.itemCount, 2);
  assert.equal(overview.totalQuantity, 5);
  assert.equal(overview.knownTotalMinor, 12000);

  // Regression: duplicate product name across two customers counts as 1 distinct product,
  // unresolved boothPurchase receipt yields partial status, boothPhoto alone does not set hasOshinagaki,
  // and distinct unresolved assignee IDs do not collapse into one fallback label.
  const sharedProductTasks = [
    makeManagedTask('dup-1', {
      eventBoothId: 'booth-dup',
      customerName: '田中',
      itemName: '新刊　A',
      quantityRequested: 2,
      referenceUnitPriceMinor: 0,
      resultStatus: 'not_recorded',
      assigneeIds: ['u-unknown-1', 'u-unknown-2'],
      boothPhoto: { url: 'https://example.com/booth.jpg', alt: '摊位照' },
      boothPurchase: {
        version: '1',
        pendingAllocation: true,
        memberPendingAllocation: true,
        totalAmountMinor: 1000,
        products: [{ name: '新刊 A', quantity: 2, unitPriceMinor: 500 }],
      } as never,
    }),
    makeManagedTask('dup-2', {
      eventBoothId: 'booth-dup',
      customerName: '佐藤',
      itemName: '新刊 a',
      quantityRequested: 3,
      referenceUnitPriceMinor: null,
      resultStatus: 'not_recorded',
      assigneeIds: ['u-unknown-1'],
    }),
  ];
  const dupCard = mod.summarizeBoothCard(sharedProductTasks, { memberNames: new Map(), priorityMode: 'three_tier', assignmentEnabled: true });
  assert.equal(dupCard.itemCount, 1, 'same normalized product across 2 customers counts as 1 product');
  assert.equal(dupCard.totalQuantity, 5);
  assert.equal(dupCard.status, 'partial', 'unresolved booth receipt must display partial, not pending');
  assert.equal(dupCard.hasOshinagaki, false, 'boothPhoto alone must not trigger oshinagaki menu icon');
  assert.equal(dupCard.assignees.length, 2, 'distinct assignee IDs must deduplicate by ID rather than display label');
  assert.equal(dupCard.pricedCount, 1);
  assert.equal(dupCard.unpricedCount, 1);
  const dupOverview = mod.summarizeDisplayedOverview(sharedProductTasks, 1);
  assert.equal(dupOverview.itemCount, 1);
  assert.equal(dupOverview.unpricedCount, 1);

  // Default collapsed in tasks view: every booth starts collapsed unless explicitly expanded
  const collapsedAll = mod.resolveDefaultCollapsedSet(['b1', 'b2'], new Set(), new Set());
  assert.equal(collapsedAll.has('b1'), true);
  assert.equal(collapsedAll.has('b2'), true);
  const oneExpanded = mod.resolveDefaultCollapsedSet(['b1', 'b2'], new Set(['b1']), new Set(['c1']));
  assert.equal(oneExpanded.has('b1'), false);
  assert.equal(oneExpanded.has('b2'), true);
  assert.equal(oneExpanded.has('c1'), true);
});

test('B2-9: Lab Hall-card TaskHubCardList, Product Summary Lab cards, Reconciliation OKLCH CSS, and line caps', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const cardListMod = await server.ssrLoadModule('/src/components/task-management/TaskHubCardList.tsx');
  const productViewMod = await server.ssrLoadModule('/src/components/task-management/TaskProductSummaryView.tsx');
  assert.equal(typeof cardListMod.default, 'function');

  const sampleTasks = [
    makeManagedTask('c1', {
      eventBoothId: 'b-a12',
      boothCode: '東A-12a',
      boothName: '蒼月書房',
      hallName: '東1-3',
      venueName: '',
      customerName: '田中',
      itemName: '新刊套组',
      quantityRequested: 2,
      referenceUnitPriceMinor: 3000,
      priority: 'high',
      resultStatus: 'partial',
      assigneeIds: ['u-1'],
      catalogImages: [{ url: 'https://example.com/menu.jpg', alt: '品书图' }],
    }),
    makeManagedTask('c2', {
      eventBoothId: 'b-a12',
      boothCode: '東A-12a',
      boothName: '蒼月書房',
      hallName: '東1-3',
      venueName: '',
      customerName: '佐藤',
      itemName: '挂画',
      quantityRequested: 3,
      referenceUnitPriceMinor: 2000,
      priority: 'normal',
      resultStatus: 'not_recorded',
      assigneeIds: ['u-1'],
    }),
  ];
  const groups = buildDesktopTaskGroups(sampleTasks, [], false);
  const boothId = [...[...groups.days[0].halls.values()][0].booths.keys()][0];
  const memberNames = new Map([['u-1', 'アキラ']]);

  try {
    for (const locale of ['zh-CN', 'ja', 'en'] as const) {
      i18n.setLocale(locale);
      // Collapsed default state renders single-line Lab booth card without expanded task rows
      const collapsedHtml = renderToStaticMarkup(createElement(cardListMod.default, {
        groups,
        tasks: sampleTasks,
        priorityMode: 'three_tier',
        assignmentEnabled: true,
        memberNames,
        selected: new Set<string>(),
        dayLabel: () => '第 1 日',
        activeBoothId: taskBoothGroup(sampleTasks[0].row),
        collapsed: new Set([boothId]),
        onCollapsedChange() {},
        onSelectBooth() {},
        onSelectTask() {},
        onSelectTasks() {},
      }));
      assert.match(collapsedHtml, /tm-hall-card/, `TaskHubCardList (${locale}) must render detached .tm-hall-card sections`);
      assert.match(collapsedHtml, /task-management-group-booth/, `TaskHubCardList (${locale}) must preserve .task-management-group-booth`);
      assert.match(collapsedHtml, /data-active-booth="true"/, `TaskHubCardList (${locale}) must mark active booth`);
      assert.match(collapsedHtml, /data-runner-tone=/, `TaskHubCardList (${locale}) must render colored customer avatars`);
      assert.match(collapsedHtml, /東A-12a/);
      assert.match(collapsedHtml, /蒼月書房/);
      assert.match(collapsedHtml, /¥12,000/);
      assert.doesNotMatch(collapsedHtml, /task-management-task-row/, 'collapsed booth must hide task sub-rows');
      assert.equal(collapsedHtml.includes('undefined'), false);

      // Mixed priced + unpriced booth exposes inline incomplete-price indicator (data-incomplete="true")
      const partialPriceTasks = [
        makeManagedTask('p1', { eventBoothId: 'b-p', boothCode: '西あ-01a', referenceUnitPriceMinor: 0, quantityRequested: 1 }),
        makeManagedTask('p2', { eventBoothId: 'b-p', boothCode: '西あ-01a', itemName: '色纸', referenceUnitPriceMinor: null, quantityRequested: 1 }),
      ];
      const partialGroups = buildDesktopTaskGroups(partialPriceTasks, [], false);
      const partialBoothId = [...[...partialGroups.days[0].halls.values()][0].booths.keys()][0];
      const partialHtml = renderToStaticMarkup(createElement(cardListMod.default, {
        groups: partialGroups,
        tasks: partialPriceTasks,
        priorityMode: 'three_tier',
        assignmentEnabled: false,
        memberNames: new Map(),
        selected: new Set<string>(),
        dayLabel: () => '第 1 日',
        collapsed: new Set([partialBoothId]),
        onCollapsedChange() {},
        onSelectBooth() {},
        onSelectTask() {},
        onSelectTasks() {},
      }));
      assert.match(partialHtml, /data-incomplete="true"/, `mixed priced+unpriced card (${locale}) must mark incomplete total visibly`);
      assert.match(partialHtml, /¥0\+/, `mixed ¥0+unpriced card (${locale}) must append + suffix`);

      // Expanded state reveals customer & task sub-rows cleanly inside the booth card
      const expandedHtml = renderToStaticMarkup(createElement(cardListMod.default, {
        groups,
        tasks: sampleTasks,
        priorityMode: 'three_tier',
        assignmentEnabled: true,
        memberNames,
        selected: new Set<string>(),
        dayLabel: () => '第 1 日',
        activeTaskId: 'c1',
        collapsed: new Set<string>(),
        onCollapsedChange() {},
        onSelectBooth() {},
        onSelectTask() {},
        onSelectTasks() {},
      }));
      assert.match(expandedHtml, /task-management-task-row/, `expanded booth (${locale}) must render .task-management-task-row`);
      assert.match(expandedHtml, /新刊套组/);
    }

    // Desktop Product Summary also uses detached .tm-hall-card sections while preserving .task-product-table
    i18n.setLocale('zh-CN');
    const prodDays = buildTaskProductSummaryGroups(sampleTasks, [], false, { priorityMode: 'three_tier' });
    const prodHtml = renderToStaticMarkup(createElement(productViewMod.default, {
      days: prodDays,
      scope: dummyScope,
      priorityMode: 'three_tier',
      isMobile: false,
      dayLabel: () => '第 1 日',
      collapsed: new Set<string>(),
      onCollapsedChange() {},
      onSelectTask() {},
      onSelectBooth() {},
      empty: createElement('div', null, 'empty'),
    }));
    assert.match(prodHtml, /task-product-table/, 'desktop product summary must keep .task-product-table class');
    assert.match(prodHtml, /tm-hall-card/, 'desktop product summary must adopt .tm-hall-card sections');
    assert.match(readSource('src/components/task-management/TaskHubCardList.tsx'), /className="tm-booth-card-open"[\s\S]{0,160}onDoubleClick=/);
    assert.match(readSource('src/components/task-management/TaskProductSummaryView.tsx'), /className="tm-booth-card-open"[\s\S]{0,160}onDoubleClick=/);
  } finally {
    i18n.setLocale('zh-CN');
  }

  // Modular line caps & OKLCH-only CSS across new Task Hub card files & Reconciliation CSS
  for (const [rel, max] of [
    ['src/lib/task-management-booth-summary.ts', 180],
    ['src/components/task-management/TaskHubCardList.tsx', 320],
    ['src/components/task-management/task-hub-cards.css', 350],
    ['src/components/TaskManagementPage.tsx', 1199],
  ] as const) {
    assert.ok(fileExists(rel), `${rel} must exist`);
    const lines = countLines(rel);
    assert.ok(lines <= max, `${rel} has ${lines} lines (limit <= ${max})`);
  }

  for (const cssRel of [
    'src/components/task-management/task-hub-cards.css',
    'src/components/desktop-reconciliation.css',
  ]) {
    const css = stripCssComments(readSource(cssRel));
    assert.doesNotMatch(
      css,
      /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/,
      `${cssRel} must use OKLCH / --ui-* tokens only (zero hardcoded hex/rgb/hsl)`,
    );
  }
});
