import test from 'node:test';
import assert from 'node:assert/strict';
import type { CloudDemandTask } from '../src/lib/cloud-demand.ts';
import { groupFieldBoothTodos } from '../src/lib/field-booth-todos.ts';
import type { FieldRouteStop } from '../src/lib/field-route.ts';
import {
  buildFieldRouteNoteSummary,
  formatFieldRouteNotePreview,
} from '../src/lib/field-route-note-summary.ts';
import {
  isFieldTodoBoothComplete,
  resolveEffectiveTodoSortRoute,
  sortFieldTodoBooths,
} from '../src/lib/field-todo-sort.ts';

function makeTask(overrides: Partial<CloudDemandTask> = {}): CloudDemandTask {
  return {
    taskId: 't-1',
    teamId: 'team-1',
    eventId: 'event-1',
    eventDay: '2026-08-15',
    day: '2026-08-15',
    eventMapId: 'map-east',
    eventBoothId: 'booth-a01',
    venueName: 'Big Sight',
    hallName: '東1',
    boothCode: 'A-01',
    boothName: 'Circle Alpha',
    itemName: '新刊套装',
    quantityRequested: 1,
    unitLabel: '本',
    referenceUnitPriceMinor: 1000,
    maxUnitPriceMinor: 1000,
    customerName: 'flame',
    customerRef: 'cust-flame',
    sourceSystem: 'manual',
    executionStatus: 'assigned',
    resultStatus: 'not_recorded',
    note: null,
    boothCustomerNote: null,
    boothTaskNote: null,
    orderNoteImages: [],
    ...overrides,
  } as CloudDemandTask;
}

// ============================================================================
// ③ Route Mode Single-line Note Summary
// ============================================================================

test('buildFieldRouteNoteSummary returns null when booth has no notes or images', () => {
  const rows = [
    makeTask({ taskId: 't-1', note: '   ', boothCustomerNote: '', boothTaskNote: { text: '  ', images: [], version: '1' } }),
    makeTask({ taskId: 't-2', note: null, orderNoteImages: [] }),
  ];
  assert.equal(buildFieldRouteNoteSummary(rows), null);
  assert.equal(buildFieldRouteNoteSummary([]), null);
});

test('buildFieldRouteNoteSummary puts shared booth note first with [摊] tag and combines customer notes & image counts', () => {
  const rows = [
    makeTask({
      taskId: 't-1',
      customerName: 'flame',
      customerRef: 'c1',
      note: '要签名\nTo:flame',
      orderNoteImages: [{ path: 'img/t-1/sig.jpg', url: '', alt: '签名参考' }],
    }),
    makeTask({
      taskId: 't-2',
      customerName: 'yuki',
      customerRef: 'c2',
      boothTaskNote: { text: '只收百元零钱', images: [], version: '1' },
      boothCustomerNote: '无特典则不买',
      orderNoteImages: [
        { path: 'img/t-2/ref1.jpg', url: '', alt: '参考1' },
        { path: 'img/t-2/ref2.jpg', url: '', alt: '参考2' },
      ],
    }),
  ];

  const summary = buildFieldRouteNoteSummary(rows);
  assert.ok(summary);
  assert.equal(summary.entries.length, 3);
  assert.equal(summary.entries[0].id, 'shared');
  assert.equal(summary.entries[0].shortLabel, '摊');
  assert.equal(summary.entries[0].label, '摊位');
  assert.equal(summary.entries[0].text, '只收百元零钱');

  assert.equal(summary.entries[1].shortLabel, 'flame');
  assert.equal(summary.entries[1].text, '要签名\nTo:flame');
  assert.equal(summary.entries[1].images.length, 1);

  assert.equal(summary.entries[2].shortLabel, 'yuki');
  assert.equal(summary.entries[2].images.length, 2);

  assert.equal(summary.totalImages, 3);
  assert.equal(summary.previewText, '[摊] 只收百元零钱 · [flame] 要签名 To:flame · [yuki] 无特典则不买');
});

test('buildFieldRouteNoteSummary handles image-only customer note and preview char truncation', () => {
  const rows = [
    makeTask({
      taskId: 't-img',
      customerName: 'akira',
      customerRef: 'c-img',
      note: null,
      orderNoteImages: [
        { path: 'img/t-img/a.png', url: '', alt: '' },
        { path: 'img/t-img/b.png', url: '', alt: '' },
      ],
    }),
  ];
  const summary = buildFieldRouteNoteSummary(rows);
  assert.ok(summary);
  assert.equal(summary.totalImages, 2);
  assert.equal(summary.previewText, '[akira] 附图 2 张');

  const truncated = formatFieldRouteNotePreview(
    [{ shortLabel: '摊', text: '排队在西馆外侧楼梯口请提前准备零钱不要插队', images: [] }],
    12,
  );
  assert.equal(truncated, '[摊] 排队在西馆外侧楼…');
});

// ============================================================================
// ④ Todo Sort & Route Resolution
// ============================================================================

test('resolveEffectiveTodoSortRoute respects off, auto, and manual with deleted-route fallback', () => {
  const routes = [
    { id: 'r1', name: '东馆冲刺', stops: [] },
    { id: 'r2', name: '西馆补漏', stops: [] },
  ];
  const applied = routes[0];

  assert.equal(resolveEffectiveTodoSortRoute(routes, applied, { mode: 'off' }), undefined);
  assert.equal(resolveEffectiveTodoSortRoute(routes, applied, { mode: 'auto' }), applied);
  assert.equal(resolveEffectiveTodoSortRoute(routes, undefined, { mode: 'auto' }), undefined);
  assert.equal(resolveEffectiveTodoSortRoute(routes, applied, { mode: 'manual', routeId: 'r2' }), routes[1]);
  // Deleted manual route falls back to appliedLiveRoute (or undefined if none)
  assert.equal(resolveEffectiveTodoSortRoute(routes, applied, { mode: 'manual', routeId: 'deleted' }), applied);
  assert.equal(resolveEffectiveTodoSortRoute(routes, undefined, { mode: 'manual', routeId: 'deleted' }), undefined);
});

test('sortFieldTodoBooths stacks incompleteFirst and route stop order with exact boothId and boothCode fallback', () => {
  const rows: CloudDemandTask[] = [
    // Done booth, stop #1 in route
    makeTask({ taskId: 't-done-1', eventMapId: 'm1', eventBoothId: 'b1', hallName: '東1', boothCode: 'A-01', executionStatus: 'done' }),
    // Incomplete booth, stop #2 in route (matched by boothCode fallback because eventBoothId differs)
    makeTask({ taskId: 't-inc-2', eventMapId: 'm1', eventBoothId: 'b2-alt', hallName: '東1', boothCode: 'Ｂ－１０', executionStatus: 'assigned' }),
    // Incomplete booth, stop #0 in route (exact mapId + eventBoothId)
    makeTask({ taskId: 't-inc-0', eventMapId: 'm1', eventBoothId: 'b0', hallName: '東2', boothCode: 'Z-99', executionStatus: 'assigned' }),
    // Incomplete booth, NOT in route (same hall, natural sort)
    makeTask({ taskId: 't-inc-off-2', eventMapId: 'm1', eventBoothId: 'b-off-2', hallName: '東1', boothCode: 'A-12', executionStatus: 'assigned' }),
    makeTask({ taskId: 't-inc-off-1', eventMapId: 'm1', eventBoothId: 'b-off-1', hallName: '東1', boothCode: 'A-02', executionStatus: 'assigned' }),
    // Done booth, NOT in route
    makeTask({ taskId: 't-done-off', eventMapId: 'm1', eventBoothId: 'b-done-off', hallName: '東1', boothCode: 'A-03', executionStatus: 'done' }),
  ];

  const groups = groupFieldBoothTodos(rows);
  const stops: FieldRouteStop[] = [
    { mapId: 'm1', boothId: 'b0', boothCode: 'Z-99', visited: false },
    { mapId: 'm1', boothId: 'b1', boothCode: 'A-01', visited: true },
    { mapId: 'm1', boothId: 'b2-original', boothCode: 'B-10', visited: false },
  ];

  // 1. Stacked: incompleteFirst + route
  const stacked = sortFieldTodoBooths(groups, undefined, {
    inDeferred: false,
    incompleteFirst: true,
    route: { stops },
  });
  assert.deepEqual(
    stacked.map(g => g.task.taskId),
    ['t-inc-0', 't-inc-2', 't-inc-off-1', 't-inc-off-2', 't-done-1', 't-done-off'],
  );

  // 2. Route only (incompleteFirst: false) -> done stop #1 stays in route order between #0 and #2
  const routeOnly = sortFieldTodoBooths(groups, undefined, {
    inDeferred: false,
    incompleteFirst: false,
    route: { stops },
  });
  assert.deepEqual(
    routeOnly.map(g => g.task.taskId),
    ['t-inc-0', 't-done-1', 't-inc-2', 't-inc-off-1', 't-done-off', 't-inc-off-2'],
  );

  // 3. incompleteFirst only (no route) -> incomplete in natural hall/booth order, then done in natural order
  const incompleteOnly = sortFieldTodoBooths(groups, undefined, {
    inDeferred: false,
    incompleteFirst: true,
  });
  assert.deepEqual(
    incompleteOnly.map(g => g.task.taskId),
    ['t-inc-off-1', 't-inc-off-2', 't-inc-2', 't-inc-0', 't-done-1', 't-done-off'],
  );

  // 4. Default (neither active) -> natural hall + numeric boothCode order
  const natural = sortFieldTodoBooths(groups, undefined, {
    inDeferred: false,
    incompleteFirst: false,
  });
  assert.deepEqual(
    natural.map(g => g.task.taskId),
    ['t-done-1', 't-inc-off-1', 't-done-off', 't-inc-off-2', 't-inc-2', 't-inc-0'],
  );
});

test('sortFieldTodoBooths uses live state overrides for completion and preserves dueAt order in deferred mode', () => {
  const rows: CloudDemandTask[] = [
    makeTask({ taskId: 'a1', eventBoothId: 'ba', hallName: '東1', boothCode: 'A-01', executionStatus: 'assigned' }),
    makeTask({ taskId: 'a2', eventBoothId: 'ba', hallName: '東1', boothCode: 'A-01', executionStatus: 'assigned' }),
    makeTask({ taskId: 'b1', eventBoothId: 'bb', hallName: '東1', boothCode: 'A-02', executionStatus: 'assigned' }),
  ];
  const groups = groupFieldBoothTodos(rows);

  // Booth A has 1 done + 1 assigned -> still incomplete; Booth B is done via states override
  const states = new Map([
    ['a1', { executionStatus: 'done' as const }],
    ['b1', { executionStatus: 'done' as const }],
  ]);
  assert.equal(isFieldTodoBoothComplete(groups[0], states), false);
  assert.equal(isFieldTodoBoothComplete(groups[1], states), true);

  const sortedByCompletion = sortFieldTodoBooths(groups, states, {
    inDeferred: false,
    incompleteFirst: true,
  });
  assert.deepEqual(sortedByCompletion.map(g => g.task.boothCode), ['A-01', 'A-02']);

  // Deferred mode always prioritizes dueAt ascending regardless of incompleteFirst / route
  const deferrals = new Map([
    ['a1', { dueAt: '2026-08-15T14:00:00Z' }],
    ['b1', { dueAt: '2026-08-15T11:30:00Z' }],
  ]);
  const deferred = sortFieldTodoBooths(groups, states, {
    inDeferred: true,
    deferralRows: deferrals,
    incompleteFirst: true,
    route: { stops: [{ mapId: 'map-east', boothId: 'ba', boothCode: 'A-01', visited: false }] },
  });
  assert.deepEqual(deferred.map(g => g.task.boothCode), ['A-02', 'A-01']);
});

test('sortFieldTodoBooths does not match boothCode across different maps', () => {
  const rows: CloudDemandTask[] = [
    makeTask({ taskId: 't-west', eventMapId: 'map-west', eventBoothId: 'bw', hallName: '西1', boothCode: 'A-01' }),
    makeTask({ taskId: 't-east', eventMapId: 'map-east', eventBoothId: 'be', hallName: '東1', boothCode: 'A-01' }),
  ];
  const groups = groupFieldBoothTodos(rows);
  const stops: FieldRouteStop[] = [
    { mapId: 'map-west', boothId: 'bw-other', boothCode: 'A-01', visited: false },
  ];

  const sorted = sortFieldTodoBooths(groups, undefined, {
    inDeferred: false,
    incompleteFirst: false,
    route: { stops },
  });
  assert.deepEqual(sorted.map(g => g.task.taskId), ['t-west', 't-east']);
});
