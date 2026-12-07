import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import {
  COMPARISON_ALL,
  DEFAULT_COMPARISON_FILTERS,
  comparisonCustomerKey,
  comparisonFilterOptions,
  comparisonHallKey,
  comparisonScopeLabels,
  isComparisonFiltersClean,
  matchesComparisonFilters,
  normalizeComparisonKeys,
} from '../src/lib/comparison-filters.ts';
import { resolveFilteredCustomerIdentity } from '../src/lib/task-entry-ux.ts';
import { taskHallFilter, type ManagedTask } from '../src/lib/task-management.ts';
import { countSecondaryFilters } from '../src/lib/task-management-adaptive.ts';
import {
  DEFAULT_TASK_MANAGEMENT_FILTERS,
  TASK_FILTER_NO_ASSIGNEE,
  formatMultiFilterTrigger,
  hasActiveTaskManagementFilters,
  matchesTaskManagementFilters,
  resolvePriorityFilterOrder,
  shouldShowEmptyTaskHalls,
  toPurchaseStatusFilter,
  toggleMultiFilterValue,
  visibleTaskEntryHalls,
} from '../src/lib/task-management-filters.ts';
import type { TaskEntryCatalog } from '../src/lib/task-entry.ts';

function makeTask(
  id: string,
  rowOverrides: Partial<ManagedTask['row']> = {},
  stateOverrides: Partial<ManagedTask['state']> = {},
): ManagedTask {
  const executionStatus = stateOverrides.executionStatus ?? rowOverrides.executionStatus ?? 'assigned';
  const resultStatus = stateOverrides.resultStatus ?? rowOverrides.resultStatus ?? 'not_recorded';
  return {
    row: {
      taskId: id,
      requestId: id,
      eventDay: '2026-12-29',
      eventMapId: 'map-1',
      eventBoothId: `booth-${id}`,
      boothCode: `A-${id}`,
      venueName: 'Big Sight',
      hallName: '东1',
      customerRef: id,
      customerName: 'flame',
      itemName: `新刊 ${id}`,
      quantityRequested: 1,
      unitLabel: '本',
      maxUnitPriceMinor: null,
      referenceUnitPriceMinor: 500,
      priority: 'normal',
      note: null,
      boothCustomerNote: null,
      boothURL: null,
      executionStatus,
      resultStatus,
      ...rowOverrides,
    },
    state: {
      taskId: id,
      version: '1',
      executionStatus,
      resultStatus,
      provisional: null,
      purchase: null,
      assigneeIds: [],
      ...stateOverrides,
    },
  };
}

test('formatMultiFilterTrigger produces compact labels for 0, 1, and 2+ selections', () => {
  const labels = new Map([
    ['c1', 'flame'],
    ['c2', 'aki'],
    ['c3', 'bea'],
  ]);
  const labelFor = (value: string) => labels.get(value) ?? value;

  assert.deepEqual(formatMultiFilterTrigger([], labelFor, '全部客户'), {
    isAll: true,
    selectedCount: 0,
    primaryLabel: '全部客户',
    fullText: '全部客户',
  });

  assert.deepEqual(formatMultiFilterTrigger(['c1'], labelFor, '全部客户'), {
    isAll: false,
    selectedCount: 1,
    primaryLabel: 'flame',
    fullText: 'flame',
    tooltip: 'flame',
  });

  assert.deepEqual(formatMultiFilterTrigger(['c1', 'c2', 'c3', 'c1'], labelFor, '全部客户'), {
    isAll: false,
    selectedCount: 3,
    primaryLabel: 'flame',
    countSuffix: '等 3 项',
    fullText: 'flame 等 3 项',
    tooltip: 'flame、aki、bea',
  });
});

test('toggleMultiFilterValue adds/removes values without clobbering unrelated selections', () => {
  let selected = toggleMultiFilterValue<string>([], 'flame');
  assert.deepEqual(selected, ['flame']);
  selected = toggleMultiFilterValue(selected, 'aki');
  assert.deepEqual(selected, ['flame', 'aki']);
  selected = toggleMultiFilterValue(selected, 'bea');
  assert.deepEqual(selected, ['flame', 'aki', 'bea']);
  selected = toggleMultiFilterValue(selected, 'aki');
  assert.deepEqual(selected, ['flame', 'bea']);
});

test('task management compound filters apply OR within each dimension and AND across dimensions', () => {
  const hall1 = taskHallFilter(makeTask('h1', { venueName: 'Big Sight', hallName: '东1' }).row);
  const hall2 = taskHallFilter(makeTask('h2', { venueName: 'Big Sight', hallName: '东2' }).row);
  const hall3 = taskHallFilter(makeTask('h3', { venueName: 'Big Sight', hallName: '西1' }).row);

  const tasks = [
    makeTask('1', { customerName: 'flame', hallName: '东1', priority: 'must', executionStatus: 'assigned', resultStatus: 'not_recorded' }, { assigneeIds: [] }),
    makeTask('2', { customerName: 'aki', hallName: '东2', priority: 'high', executionStatus: 'done', resultStatus: 'partial' }, { assigneeIds: ['u1', 'u2'] }),
    makeTask('3', { customerName: 'flame', hallName: '东1', priority: 'normal', executionStatus: 'done', resultStatus: 'purchased' }, { assigneeIds: ['u1'] }),
    makeTask('4', { customerName: 'bea', hallName: '东1', priority: 'must', executionStatus: 'assigned', resultStatus: 'not_recorded' }, { assigneeIds: [] }),
    makeTask('5', { customerName: 'flame', hallName: '西1', priority: 'must', executionStatus: 'assigned', resultStatus: 'not_recorded' }, { assigneeIds: ['u1'] }),
    makeTask('6', { customerName: 'aki', hallName: '东2', priority: 'high', executionStatus: 'done', resultStatus: 'partial' }, { assigneeIds: ['u2'] }),
  ];

  const matchIds = (patch: Partial<typeof DEFAULT_TASK_MANAGEMENT_FILTERS>, priorityMode: 'three_tier' | 'five_tier' | 'off' = 'five_tier') =>
    tasks
      .filter(task => matchesTaskManagementFilters(
        task,
        { ...DEFAULT_TASK_MANAGEMENT_FILTERS, ...patch },
        { priorityMode, review: null, terms: [] },
      ))
      .map(task => task.row.taskId);

  // Within-dimension OR: customer, hall, status, priority
  assert.deepEqual(matchIds({ customers: ['flame', 'aki'] }), ['1', '2', '3', '5', '6']);
  assert.deepEqual(matchIds({ halls: [hall1, hall2] }), ['1', '2', '3', '4', '6']);
  assert.deepEqual(matchIds({ halls: [hall3] }), ['5']);
  assert.deepEqual(matchIds({ statuses: ['pending', 'partial'] }), ['1', '2', '4', '5', '6']);
  assert.deepEqual(matchIds({ priorities: ['must', 'high'] }), ['1', '2', '4', '5', '6']);

  // Assignee union: unassigned + specific member u1
  assert.deepEqual(matchIds({ members: [TASK_FILTER_NO_ASSIGNEE] }), ['1', '4']);
  assert.deepEqual(matchIds({ members: ['u1'] }), ['2', '3', '5']);
  assert.deepEqual(matchIds({ members: [TASK_FILTER_NO_ASSIGNEE, 'u1'] }), ['1', '2', '3', '4', '5']);
  assert.deepEqual(matchIds({ members: ['u1', 'u2'] }), ['2', '3', '5', '6']);

  // Cross-dimension AND of all multi-select dimensions simultaneously
  assert.deepEqual(
    matchIds({
      customers: ['flame', 'aki'],
      halls: [hall1, hall2],
      members: [TASK_FILTER_NO_ASSIGNEE, 'u1'],
      statuses: ['pending', 'partial'],
      priorities: ['must', 'high'],
    }),
    ['1', '2'],
  );

  // When priorityMode is 'off', priority selections are ignored everywhere
  assert.deepEqual(matchIds({ priorities: ['must'] }, 'off'), ['1', '2', '3', '4', '5', '6']);
  assert.equal(
    hasActiveTaskManagementFilters({ ...DEFAULT_TASK_MANAGEMENT_FILTERS, priorities: ['must'] }, { priorityMode: 'off', reviewActive: false }),
    false,
  );
  assert.equal(
    hasActiveTaskManagementFilters({ ...DEFAULT_TASK_MANAGEMENT_FILTERS, priorities: ['must'] }, { priorityMode: 'three_tier', reviewActive: false }),
    true,
  );
  assert.equal(
    shouldShowEmptyTaskHalls({ ...DEFAULT_TASK_MANAGEMENT_FILTERS, priorities: ['must'] }, { priorityMode: 'off', reviewActive: false, terms: [] }),
    true,
  );
  assert.equal(
    shouldShowEmptyTaskHalls({ ...DEFAULT_TASK_MANAGEMENT_FILTERS, priorities: ['must'] }, { priorityMode: 'five_tier', reviewActive: false, terms: [] }),
    false,
  );
  assert.deepEqual(resolvePriorityFilterOrder('off', tasks, ['must']), []);
  assert.deepEqual(resolvePriorityFilterOrder('three_tier', [makeTask('x', { priority: 'must' })]), ['must', 'high', 'normal', 'low']);
  assert.deepEqual(toPurchaseStatusFilter([]), 'all');
  assert.deepEqual(toPurchaseStatusFilter(['pending', 'partial']), { pending: 'include', partial: 'include' });
});

test('resolveFilteredCustomerIdentity prefills only when exactly one customer is filtered', () => {
  const rows = [
    { customerName: 'flame', orderNoteCustomerId: 'cust-flame' },
    { customerName: 'Alice #AB12', orderNoteCustomerId: 'cust-alice' },
    { customerName: 'aki', orderNoteCustomerId: 'cust-aki' },
  ];

  // Empty selection -> no prefill
  assert.deepEqual(resolveFilteredCustomerIdentity(rows, []), {});
  // Exactly 1 customer -> preserves PR #67 identity + customerId
  assert.deepEqual(resolveFilteredCustomerIdentity(rows, ['Alice #AB12']), {
    customerName: 'Alice #AB12',
    customerId: 'cust-alice',
  });
  // Duplicate entries of the exact same customer still count as 1 customer
  assert.deepEqual(resolveFilteredCustomerIdentity(rows, ['flame', ' flame ']), {
    customerName: 'flame',
    customerId: 'cust-flame',
  });
  // 2+ distinct customers -> do not prefill a single customer
  assert.deepEqual(resolveFilteredCustomerIdentity(rows, ['flame', 'aki']), {});
  assert.deepEqual(resolveFilteredCustomerIdentity(rows, ['flame', 'Alice #AB12', 'aki']), {});
});

test('countSecondaryFilters counts active multi-select dimensions and respects priorityMode / review flags', () => {
  const empty = { day: '', hall: [] as string[], member: [] as string[], customer: [] as string[], priority: [] as string[], reviewFilter: 'all' as const };
  assert.equal(countSecondaryFilters(empty, true, true), 0);
  assert.equal(
    countSecondaryFilters({ ...empty, hall: ['h1', 'h2'], customer: ['flame', 'aki'], priority: ['must', 'high'] }, false, true),
    3,
  );
  assert.equal(
    countSecondaryFilters({ ...empty, hall: ['h1', 'h2'], customer: ['flame', 'aki'], priority: ['must', 'high'] }, false, false),
    2,
  );
  assert.equal(
    countSecondaryFilters({ day: '2026-12-29', hall: ['h1'], member: ['unassigned', 'u1'], customer: ['flame'], priority: ['high'], reviewFilter: 'pending' }, true, true),
    6,
  );
});

test('visibleTaskEntryHalls supports multi-select hall arrays and legacy string values', () => {
  const catalog: TaskEntryCatalog = {
    days: ['2026-12-29'],
    customers: [],
    canAdd: true,
    halls: [
      { id: '1', day: '2026-12-29', venueName: 'Big Sight', name: '东1', mapId: 'm1', booths: [] },
      { id: '2', day: '2026-12-29', venueName: 'Big Sight', name: '东2', mapId: 'm2', booths: [] },
      { id: '3', day: '2026-12-29', venueName: 'Big Sight', name: '西1', mapId: 'm3', booths: [] },
    ],
  };
  assert.deepEqual(visibleTaskEntryHalls(catalog, '', []).map(h => h.name), ['东1', '东2', '西1']);
  assert.deepEqual(
    visibleTaskEntryHalls(catalog, '', [JSON.stringify(['Big Sight', '东1']), JSON.stringify(['Big Sight', '西1'])]).map(h => h.name),
    ['东1', '西1'],
  );
  assert.deepEqual(visibleTaskEntryHalls(catalog, '', JSON.stringify(['Big Sight', '东2'])).map(h => h.name), ['东2']);
});

test('comparison filters support multi-select customers/halls and generate multi-select summary image scopeChips', () => {
  const cFlame = comparisonCustomerKey('flame');
  const cAki = comparisonCustomerKey('aki');
  const cBea = comparisonCustomerKey('bea');
  const cNone = comparisonCustomerKey(null);
  const h1 = comparisonHallKey('Big Sight', '东1');
  const h2 = comparisonHallKey('Big Sight', '东2');
  const h3 = comparisonHallKey('Big Sight', '西1');

  assert.deepEqual(normalizeComparisonKeys(COMPARISON_ALL), []);
  assert.deepEqual(normalizeComparisonKeys([]), []);
  assert.deepEqual(normalizeComparisonKeys([cFlame, cAki, cFlame, COMPARISON_ALL]), [cFlame, cAki]);

  assert.equal(isComparisonFiltersClean({ customer: [], hall: [], diff: 'all' }), true);
  assert.equal(isComparisonFiltersClean({ customer: [cFlame], hall: [], diff: 'all' }), false);
  assert.equal(isComparisonFiltersClean({ customer: [], hall: [h1], diff: 'all' }), false);

  const subjects = [
    { customerName: 'flame', venueName: 'Big Sight', hallName: '东1', kind: 'diff' as const },
    { customerName: 'aki', venueName: 'Big Sight', hallName: '东2', kind: 'diff' as const },
    { customerName: 'bea', venueName: 'Big Sight', hallName: '东1', kind: 'diff' as const },
    { customerName: null, venueName: 'Big Sight', hallName: '西1', kind: 'identical' as const },
  ];

  assert.deepEqual(
    subjects.filter(s => matchesComparisonFilters(s, { customer: [cFlame, cAki], hall: [h1, h2], diff: 'diff-only' })).map(s => s.customerName),
    ['flame', 'aki'],
  );
  assert.deepEqual(
    subjects.filter(s => matchesComparisonFilters(s, { customer: [cFlame, cNone], hall: [], diff: 'all' })).map(s => s.customerName),
    ['flame', null],
  );

  const opts = comparisonFilterOptions(subjects, { customer: [cFlame, comparisonCustomerKey('ghost')], hall: [h1, comparisonHallKey('Big Sight', '南1')] });
  assert.ok(opts.customers.some(o => o.label === 'ghost' && o.count === 0));
  assert.ok(opts.halls.some(o => o.label === 'Big Sight · 南1' && o.count === 0));

  // Scope chips for summary long image: 0, 1, 2, 3+ selections
  assert.deepEqual(comparisonScopeLabels({ customer: [], hall: [], diff: 'all' }), []);
  assert.deepEqual(
    comparisonScopeLabels({ customer: [cFlame], hall: [h1], diff: 'all' }),
    [
      { key: 'customer', label: '客户：flame', tone: 'accent' },
      { key: 'hall', label: '展厅：Big Sight · 东1', tone: 'accent' },
    ],
  );
  assert.deepEqual(
    comparisonScopeLabels({ customer: [cFlame, cAki], hall: [h1, h2], diff: 'diff-only' }, { search: '新刊', purchase: '购买状态：少货' }),
    [
      { key: 'customer', label: '客户：flame、aki', tone: 'accent' },
      { key: 'hall', label: '展厅：Big Sight · 东1、Big Sight · 东2', tone: 'accent' },
      { key: 'diff', label: '仅有差异', tone: 'warn' },
      { key: 'purchase', label: '购买状态：少货' },
      { key: 'search', label: '搜索：新刊' },
    ],
  );
  assert.deepEqual(
    comparisonScopeLabels({ ...DEFAULT_COMPARISON_FILTERS, customer: [cFlame, cAki, cBea], hall: [h1, h2, h3] }),
    [
      { key: 'customer', label: '客户：flame、aki 等 3 项', tone: 'accent' },
      { key: 'hall', label: '展厅：Big Sight · 东1、Big Sight · 东2 等 3 项', tone: 'accent' },
    ],
  );
});

test('FilterPopoverSelect renders compact trigger pills for 0, 1, and 3+ selections and stays backward-compatible with single-select', async () => {
  const server = await createServer({
    root: process.cwd(),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });
  try {
    const mod = await server.ssrLoadModule('/src/components/FilterPopoverSelect.tsx');
    const FilterPopoverSelect = mod.default;
    const options = [
      { value: 'flame', label: 'flame', count: 4 },
      { value: 'aki', label: 'aki', count: 2 },
      { value: 'bea', label: 'bea', count: 1 },
    ];

    const multiEmpty = renderToStaticMarkup(createElement(FilterPopoverSelect, {
      multiple: true,
      values: [],
      allLabel: '全部客户',
      totalCount: 7,
      options,
      ariaLabelPrefix: '按客户筛选',
      listboxLabel: '客户列表',
      onChange: () => {},
    }));
    assert.match(multiEmpty, />全部客户</);
    assert.match(multiEmpty, /filter-popover-trigger__count[^>]*>7</);
    assert.doesNotMatch(multiEmpty, /data-active="true"/);

    const multiSingle = renderToStaticMarkup(createElement(FilterPopoverSelect, {
      multiple: true,
      values: ['flame'],
      allLabel: '全部客户',
      totalCount: 7,
      options,
      ariaLabelPrefix: '按客户筛选',
      listboxLabel: '客户列表',
      onChange: () => {},
    }));
    assert.match(multiSingle, /data-active="true"/);
    assert.match(multiSingle, />flame</);
    assert.match(multiSingle, /filter-popover-trigger__count[^>]*>4</);
    assert.doesNotMatch(multiSingle, /data-multi-active="true"/);

    const multiThree = renderToStaticMarkup(createElement(FilterPopoverSelect, {
      multiple: true,
      values: ['flame', 'aki', 'bea'],
      allLabel: '全部客户',
      totalCount: 7,
      options,
      ariaLabelPrefix: '按客户筛选',
      listboxLabel: '客户列表',
      onChange: () => {},
    }));
    assert.match(multiThree, /data-active="true"/);
    assert.match(multiThree, /data-multi-active="true"/);
    assert.match(multiThree, /title="flame、aki、bea"/);
    assert.match(multiThree, />flame</);
    assert.match(multiThree, /filter-popover-trigger__multi-count[^>]*>等 3 项</);

    const singleLegacy = renderToStaticMarkup(createElement(FilterPopoverSelect, {
      value: 'aki',
      allValue: 'all',
      allLabel: '全部客户',
      totalCount: 7,
      options,
      ariaLabelPrefix: '按客户筛选',
      listboxLabel: '客户列表',
      onChange: () => {},
    }));
    assert.match(singleLegacy, /data-active="true"/);
    assert.match(singleLegacy, />aki</);
  } finally {
    await server.close();
  }
});

test('task management list scroll chains to the outer page and filter panel provides icon-only reset control', () => {
  const css = readFileSync(new URL('../src/components/task-management.css', import.meta.url), 'utf8');
  assert.match(css, /\.task-management-table-scroll\s*\{[^}]*overscroll-behavior:\s*auto;/);
  assert.match(css, /\.task-management-filters-reset\s*\{/);
});
