import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { generateBoothUnits } from '../src/domain/booths.ts';
import type { EventMapSnapshot } from '../src/domain/types.ts';
import type { CloudDemandTask } from '../src/lib/cloud-demand.ts';
import type { FieldBoothTodo } from '../src/lib/field-booth-todos.ts';
import {
  DEFAULT_FIELD_ROUTE_SKIP_CLOSE_DISTANCE_UNITS,
  defaultFieldRouteArrowStyle,
  fieldRouteArrowBounds,
  fieldRouteSkipCloseDistanceUnits,
  mergeFieldRouteClientOnlyStyle,
  parseFieldRouteArrowStyle,
  parseFieldRouteArrowStyleOverride,
  resolveFieldRouteArrowStyle,
  serializeFieldRouteArrowStyle,
  updateFieldRouteArrowStyleOverride,
} from '../src/lib/field-route-arrow-style.ts';
import {
  fieldRouteMapGeometry,
  fieldRouteSegmentDistanceUnits,
  shouldSkipCloseFieldRouteSegment,
} from '../src/lib/field-route-map.ts';
import {
  cycleFieldTodoPrioritySort,
  resolveRouteStopPriority,
  sortFieldTodoBooths,
  type FieldTodoPrioritySort,
} from '../src/lib/field-todo-sort.ts';
import {
  activateRouteDragHold,
  cancelRouteDragSession,
  createRouteDragSession,
  endRouteDragPointer,
  moveRouteDragPointer,
  notifyRouteListNativeScroll,
  startRouteDragPointer,
} from '../src/lib/field-route-drag.ts';

const HOSTED_STYLE_WHITELIST = new Set([
  'color', 'opacity', 'width', 'pattern', 'arrowHead', 'startCap', 'startCapSize',
  'startOffset', 'endOffset', 'startCapColor', 'arrowHeadColor',
  'collinearCurveDirection', 'collinearCurveAmount',
]);

let server: ViteDevServer | undefined;
let FieldMapCanvas: (typeof import('../src/components/FieldMapCanvas.tsx'))['default'];

before(async () => {
  server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  FieldMapCanvas = ((await server.ssrLoadModule('/src/components/FieldMapCanvas.tsx')) as typeof import('../src/components/FieldMapCanvas.tsx')).default;
});

after(async () => {
  await server?.close();
});

function makeTask(
  taskId: string,
  boothCode: string,
  priority: CloudDemandTask['priority'],
  overrides: Partial<CloudDemandTask> = {},
): CloudDemandTask {
  return {
    taskId,
    requestId: taskId,
    eventDay: '2026-12-30',
    eventMapId: 'map-1',
    eventBoothId: `booth-${boothCode}`,
    venueName: '东京国际展示场',
    hallName: '东1',
    boothCode,
    boothName: `社团 ${boothCode}`,
    itemName: '新刊套装',
    customerName: '客户',
    customerRef: 'cust-1',
    priority,
    quantityRequested: 1,
    unitLabel: '套',
    maxUnitPriceMinor: 1000,
    boothURL: null,
    note: null,
    boothCustomerNote: null,
    executionStatus: 'assigned',
    resultStatus: 'not_recorded',
    ...overrides,
  };
}

function makeBoothTodo(
  id: string,
  boothCode: string,
  priorities: readonly CloudDemandTask['priority'][],
  done = false,
): FieldBoothTodo {
  const rows = priorities.map((priority, idx) =>
    makeTask(`${id}-${idx}`, boothCode, priority, {
      eventBoothId: `booth-${boothCode}`,
      executionStatus: done ? 'done' : 'assigned',
    }),
  );
  return {
    id,
    task: rows[0]!,
    rows,
    summary: {
      products: [],
      quantity: rows.length,
      totalMinor: 1000 * rows.length,
      pricedSubtotalMinor: 1000 * rows.length,
      unpricedCount: 0,
    },
  };
}

// ============================================================================
// 1. skipCloseDistanceUnits style defaults, bounds, override merge & whitelist
// ============================================================================

test('skipCloseDistanceUnits defaults to 2, clamps 0..6, merges personal & per-route overrides, and stays out of hosted DB payload', () => {
  assert.equal(DEFAULT_FIELD_ROUTE_SKIP_CLOSE_DISTANCE_UNITS, 2);
  assert.deepEqual(fieldRouteArrowBounds.skipCloseDistanceUnits, { min: 0, max: 6, step: 1 });
  assert.equal(fieldRouteSkipCloseDistanceUnits(defaultFieldRouteArrowStyle), 2);
  assert.equal(Object.hasOwn(defaultFieldRouteArrowStyle, 'skipCloseDistanceUnits'), false);

  // Sparse storage: default 2 is kept implicit, non-defaults are preserved and clamped to 0..6 integers.
  const parsedDefault = parseFieldRouteArrowStyle({ skipCloseDistanceUnits: 2 });
  assert.equal(Object.hasOwn(parsedDefault, 'skipCloseDistanceUnits'), false);
  assert.equal(fieldRouteSkipCloseDistanceUnits(parsedDefault), 2);

  assert.equal(parseFieldRouteArrowStyle({ skipCloseDistanceUnits: 0 }).skipCloseDistanceUnits, 0);
  assert.equal(parseFieldRouteArrowStyle({ skipCloseDistanceUnits: -3 }).skipCloseDistanceUnits, 0);
  assert.equal(parseFieldRouteArrowStyle({ skipCloseDistanceUnits: 6 }).skipCloseDistanceUnits, 6);
  assert.equal(parseFieldRouteArrowStyle({ skipCloseDistanceUnits: 12 }).skipCloseDistanceUnits, 6);
  assert.equal(parseFieldRouteArrowStyle({ skipCloseDistanceUnits: 3.6 }).skipCloseDistanceUnits, 4);
  assert.equal(fieldRouteSkipCloseDistanceUnits(parseFieldRouteArrowStyle({ skipCloseDistanceUnits: '3' })), 2);

  // Per-route override merges cleanly with personal base and clears when matching base.
  const baseDefault = parseFieldRouteArrowStyle({});
  const ovZero = updateFieldRouteArrowStyleOverride(baseDefault, undefined, { skipCloseDistanceUnits: 0 });
  assert.deepEqual(ovZero, { skipCloseDistanceUnits: 0 });
  assert.equal(fieldRouteSkipCloseDistanceUnits(resolveFieldRouteArrowStyle(baseDefault, ovZero)), 0);

  const baseCustom = parseFieldRouteArrowStyle({ skipCloseDistanceUnits: 5 });
  const ovBackToDefault = updateFieldRouteArrowStyleOverride(baseCustom, undefined, { skipCloseDistanceUnits: 2 });
  assert.deepEqual(ovBackToDefault, { skipCloseDistanceUnits: 2 });
  const resolvedDefault = resolveFieldRouteArrowStyle(baseCustom, ovBackToDefault);
  assert.equal(fieldRouteSkipCloseDistanceUnits(resolvedDefault), 2);
  assert.equal(Object.hasOwn(resolvedDefault, 'skipCloseDistanceUnits'), false);

  const cleared = updateFieldRouteArrowStyleOverride(baseCustom, ovBackToDefault, { skipCloseDistanceUnits: 5 });
  assert.equal(cleared, undefined);

  assert.deepEqual(parseFieldRouteArrowStyleOverride({ skipCloseDistanceUnits: -1 }), { skipCloseDistanceUnits: 0 });
  assert.deepEqual(parseFieldRouteArrowStyleOverride({ skipCloseDistanceUnits: 9 }), { skipCloseDistanceUnits: 6 });

  // Hosted DB whitelist compatibility: client-only key must be omitted from serializeFieldRouteArrowStyle.
  const serialized = serializeFieldRouteArrowStyle({
    ...defaultFieldRouteArrowStyle,
    skipCloseDistanceUnits: 4,
    highlightCurrentSegment: false,
    currentSegmentOpacity: 80,
  });
  for (const key of Object.keys(serialized)) {
    assert.ok(HOSTED_STYLE_WHITELIST.has(key), `unexpected hosted payload key: ${key}`);
  }
  assert.equal(Object.hasOwn(serialized, 'skipCloseDistanceUnits'), false);

  // Client-only merge keeps device value when remote lacks it, while explicit remote wins.
  const mergedLocal = mergeFieldRouteClientOnlyStyle(
    { color: '#2563eb', opacity: 50 },
    { skipCloseDistanceUnits: 4 },
  );
  assert.equal(fieldRouteSkipCloseDistanceUnits(mergedLocal), 4);
  const mergedRemote = mergeFieldRouteClientOnlyStyle(
    { color: '#2563eb', skipCloseDistanceUnits: 1 },
    { skipCloseDistanceUnits: 4 },
  );
  assert.equal(fieldRouteSkipCloseDistanceUnits(mergedRemote), 1);
});

// ============================================================================
// 2. Adjacent-booth omission preserves stop highlights, currentIndex & currentSegment
// ============================================================================

test('skipCloseDistanceUnits omits close segments without shifting segment indices or stop highlights', () => {
  const units = generateBoothUnits([
    { id: 'b1', prefix: 'A', number: 1, split: 'single', geometry: { x: 0.1, y: 0.3, width: 0.1, height: 0.1 } },
    { id: 'b2', prefix: 'A', number: 2, split: 'single', geometry: { x: 0.2, y: 0.3, width: 0.1, height: 0.1 } }, // 1.0 unit from A-01
    { id: 'b3', prefix: 'A', number: 3, split: 'single', geometry: { x: 0.4, y: 0.3, width: 0.1, height: 0.1 } }, // 2.0 units from A-02
    { id: 'b4', prefix: 'A', number: 4, split: 'single', geometry: { x: 0.8, y: 0.3, width: 0.1, height: 0.1 } }, // 4.0 units from A-03
  ], { format: 'hyphenated', numberWidth: 2 });

  const stops = units.map(unit => ({ boothCode: unit.code }));
  const full = fieldRouteMapGeometry(units, undefined, stops);
  assert.deepEqual(Array.from(full.codes), ['A-01', 'A-02', 'A-03', 'A-04']);
  assert.equal(full.segments.length, 3);

  const dist01 = fieldRouteSegmentDistanceUnits(full.positions[0]!, full.positions[1]!);
  const dist12 = fieldRouteSegmentDistanceUnits(full.positions[1]!, full.positions[2]!);
  const dist23 = fieldRouteSegmentDistanceUnits(full.positions[2]!, full.positions[3]!);
  assert.ok(Math.abs(dist01 - 1) < 1e-6);
  assert.ok(Math.abs(dist12 - 2) < 1e-6);
  assert.ok(Math.abs(dist23 - 4) < 1e-6);

  assert.equal(shouldSkipCloseFieldRouteSegment(dist01, 0), false);
  assert.equal(shouldSkipCloseFieldRouteSegment(dist01, 1), true);
  assert.equal(shouldSkipCloseFieldRouteSegment(dist12, 1), false);
  assert.equal(shouldSkipCloseFieldRouteSegment(dist12, 2), true);
  assert.equal(shouldSkipCloseFieldRouteSegment(dist23, 2), false);
  assert.equal(shouldSkipCloseFieldRouteSegment(dist23, 4), true);

  // Filtered geometry preserves original stop codes, positions, and segment.index values.
  const filteredDefault = fieldRouteMapGeometry(units, undefined, stops, { skipCloseDistanceUnits: 2 });
  assert.deepEqual(Array.from(filteredDefault.codes), ['A-01', 'A-02', 'A-03', 'A-04']);
  assert.equal(filteredDefault.positions.length, 4);
  assert.deepEqual(filteredDefault.segments.map(segment => segment.index), [2]);

  const filteredOne = fieldRouteMapGeometry(units, undefined, stops, { skipCloseDistanceUnits: 1 });
  assert.deepEqual(filteredOne.segments.map(segment => segment.index), [1, 2]);

  const filteredZero = fieldRouteMapGeometry(units, undefined, stops, { skipCloseDistanceUnits: 0 });
  assert.deepEqual(filteredZero.segments.map(segment => segment.index), [0, 1, 2]);

  // Verify FieldMapCanvas renders all 4 stop highlights, skips close arrows (0 and 1), and keeps current segment=2 highlighted.
  const map: EventMapSnapshot = {
    id: 'map-1',
    eventId: 'event-1',
    hallId: 'hall-1',
    templateId: 'tpl-1',
    templateVersionId: 'tpl-v1',
    name: '东1',
    numbering: { format: 'hyphenated', numberWidth: 2 },
    units,
    createdAt: '2026-12-30T00:00:00Z',
  };
  const html = renderToStaticMarkup(createElement(FieldMapCanvas, {
    map,
    zoom: 1,
    published: true,
    tone: () => 'pending',
    requestCount: () => 1,
    open: () => {},
    route: {
      stops,
      currentIndex: 3, // incoming leg A-03 -> A-04 (segment index 2)
      arrowStyle: defaultFieldRouteArrowStyle, // default skipCloseDistanceUnits = 2
    },
  }));

  // All 4 stops stay highlighted on the map, with A-04 marked current.
  assert.match(html, /data-field-booth="A-01"[^>]*data-field-route-stop="included"/);
  assert.match(html, /data-field-booth="A-02"[^>]*data-field-route-stop="included"/);
  assert.match(html, /data-field-booth="A-03"[^>]*data-field-route-stop="included"/);
  assert.match(html, /data-field-booth="A-04"[^>]*data-field-route-stop="current"/);

  // Close segments 0 and 1 are omitted; incoming segment 2 renders and stays matched as current.
  assert.equal(html.includes('data-field-route-segment="0"'), false);
  assert.equal(html.includes('data-field-route-segment="1"'), false);
  assert.match(html, /data-field-route-segment="2"[^>]*data-field-route-segment-state="current"/);

  // Setting skipCloseDistanceUnits = 0 draws all 3 segments; stop 1 highlights incoming segment 0.
  const htmlAll = renderToStaticMarkup(createElement(FieldMapCanvas, {
    map,
    zoom: 1,
    published: true,
    tone: () => 'pending',
    requestCount: () => 1,
    open: () => {},
    route: {
      stops,
      currentIndex: 1,
      arrowStyle: { ...defaultFieldRouteArrowStyle, skipCloseDistanceUnits: 0 },
    },
  }));
  assert.match(htmlAll, /data-field-route-segment="0"[^>]*data-field-route-segment-state="current"/);
  assert.match(htmlAll, /data-field-route-segment="1"/);
  assert.match(htmlAll, /data-field-route-segment="2"/);
});

// ============================================================================
// 3. Todo priority sort (direction cycling + stable sorting) & route stop highest priority
// ============================================================================

test('todo priority sort toggles high-to-low, low-to-high, and off with stable tie-breaking', () => {
  const s0: FieldTodoPrioritySort = 'off';
  const s1 = cycleFieldTodoPrioritySort(s0);
  const s2 = cycleFieldTodoPrioritySort(s1);
  const s3 = cycleFieldTodoPrioritySort(s2);
  assert.deepEqual([s1, s2, s3], ['desc', 'asc', 'off']);

  const groups = [
    makeBoothTodo('b-normal-2', 'A-04', ['normal']),
    makeBoothTodo('b-low', 'A-01', ['low']),
    makeBoothTodo('b-must', 'A-03', ['low', 'must']), // multi-row -> highest is must
    makeBoothTodo('b-high-b', 'A-05', ['high']),
    makeBoothTodo('b-high-a', 'A-02', ['normal', 'high']),
    makeBoothTodo('b-done-must', 'A-06', ['must'], true),
  ];

  // Descending (high -> low) with incompleteFirst = true: incomplete ordered must > high > normal > low, tie-broken stably by natural booth order, completed last.
  const desc = sortFieldTodoBooths(groups, undefined, {
    inDeferred: false,
    incompleteFirst: true,
    prioritySort: 'desc',
  });
  assert.deepEqual(desc.map(group => group.id), [
    'b-must',      // must
    'b-high-a',    // high (A-02 before A-05)
    'b-high-b',    // high
    'b-normal-2',  // normal
    'b-low',       // low
    'b-done-must', // done stays after incomplete when incompleteFirst is true
  ]);

  // Ascending (low -> high) with incompleteFirst = false: includes done booth sorted purely by priority then stable booth tie-breaker.
  const asc = sortFieldTodoBooths(groups, undefined, {
    inDeferred: false,
    incompleteFirst: false,
    prioritySort: 'asc',
  });
  assert.deepEqual(asc.map(group => group.id), [
    'b-low',       // low
    'b-normal-2',  // normal
    'b-high-a',    // high (A-02)
    'b-high-b',    // high (A-05)
    'b-must',      // must (A-03)
    'b-done-must', // must (A-06)
  ]);

  // Route order acts as stable tie-breaker inside equal priority tier.
  const route = {
    stops: [
      { mapId: 'map-1', boothId: 'booth-A-05', boothCode: 'A-05', visited: false },
      { mapId: 'map-1', boothId: 'booth-A-02', boothCode: 'A-02', visited: false },
    ],
  };
  const descWithRoute = sortFieldTodoBooths(groups, undefined, {
    inDeferred: false,
    incompleteFirst: true,
    prioritySort: 'desc',
    route,
  });
  assert.deepEqual(descWithRoute.map(group => group.id), [
    'b-must',
    'b-high-b', // route stop #0 beats route stop #1 inside 'high' tier
    'b-high-a',
    'b-normal-2',
    'b-low',
    'b-done-must',
  ]);
});

test('route stop highest priority aggregation respects multi-task booths and event priorityMode', () => {
  assert.equal(resolveRouteStopPriority(['low', 'normal', 'high'], 'three_tier'), 'high');
  assert.equal(resolveRouteStopPriority(['casual', 'must', 'high'], 'five_tier'), 'must');
  assert.equal(resolveRouteStopPriority(['normal'], 'three_tier'), 'normal');
  assert.equal(resolveRouteStopPriority([], 'three_tier'), undefined);
  assert.equal(resolveRouteStopPriority(['must', 'high'], 'off'), undefined);
});

// ============================================================================
// 4. Route drag vs native scroll mutual exclusion & dual-finger scroll-while-dragging
// ============================================================================

test('route drag state machine enforces mutual exclusion with native scroll before long-press triggers', () => {
  const rowRects = [
    { top: 100, height: 60 }, // mid 130
    { top: 160, height: 60 }, // mid 190
    { top: 220, height: 60 }, // mid 250
    { top: 280, height: 60 }, // mid 310
  ];

  // Case A: vertical movement past slop transitions pending -> scrolling; hold timer MUST NOT enter dragging.
  let s = createRouteDragSession();
  s = startRouteDragPointer(s, { pointerId: 1, index: 1, x: 100, y: 190, rowTop: 160, rowHeight: 60, itemCount: 4 });
  assert.equal(s.phase, 'pending');

  const movedScroll = moveRouteDragPointer(s, { pointerId: 1, x: 102, y: 205, rowRects });
  assert.equal(movedScroll.session.phase, 'scrolling');
  assert.equal(movedScroll.preventDefault, false);

  const lateHold = activateRouteDragHold(movedScroll.session, { rowRects });
  assert.equal(lateHold.phase, 'scrolling');
  assert.equal(lateHold.dragPointerId, null);

  // Case B: native container scroll event during pending also locks out drag hold.
  let sNative = startRouteDragPointer(createRouteDragSession(), {
    pointerId: 1, index: 0, x: 120, y: 130, rowTop: 100, rowHeight: 60, itemCount: 4,
  });
  sNative = notifyRouteListNativeScroll(sNative);
  assert.equal(sNative.phase, 'scrolling');
  assert.equal(activateRouteDragHold(sNative, { rowRects }).phase, 'scrolling');
});

test('route drag state machine supports two-finger list scrolling while holding a picked stop and recalculates drop slot', () => {
  const initialRects = [
    { top: 100, height: 60 }, // 0: mid 130
    { top: 160, height: 60 }, // 1: mid 190
    { top: 220, height: 60 }, // 2: mid 250
    { top: 280, height: 60 }, // 3: mid 310
    { top: 340, height: 60 }, // 4: mid 370
  ];

  // Finger 1 holds item 0 until drag activates.
  let session = startRouteDragPointer(createRouteDragSession(), {
    pointerId: 1, index: 0, x: 100, y: 130, rowTop: 100, rowHeight: 60, itemCount: 5,
  });
  session = activateRouteDragHold(session, { rowRects: initialRects });
  assert.equal(session.phase, 'dragging');
  assert.equal(session.dragPointerId, 1);
  assert.equal(session.scrollPointerId, null);
  assert.equal(session.dropBefore, 0);

  // Native scroll events are ignored once dragging owns the interaction.
  assert.equal(notifyRouteListNativeScroll(session).phase, 'dragging');

  // Finger 2 touches down while finger 1 is dragging -> registers as auxiliary scrollPointerId without cancelling drag!
  session = startRouteDragPointer(session, {
    pointerId: 2, index: 3, x: 220, y: 360, rowTop: 280, rowHeight: 60, itemCount: 5,
  });
  assert.equal(session.phase, 'dragging');
  assert.equal(session.dragPointerId, 1);
  assert.equal(session.scrollPointerId, 2);

  // Finger 2 drags upward by 150px (y: 360 -> 210), scrolling list content down (+150px scrollTop).
  // Simulated DOM row rects after scrollTop += 150: each row shifted up by 150px.
  const scrolledRects = initialRects.map(rect => ({ top: rect.top - 150, height: rect.height }));
  const scrollMove = moveRouteDragPointer(session, {
    pointerId: 2,
    x: 220,
    y: 210,
    rowRects: scrolledRects,
  });
  assert.equal(scrollMove.session.phase, 'dragging');
  assert.equal(scrollMove.preventDefault, true);
  assert.equal(scrollMove.scrollDeltaY, 150);
  // Finger 1 stayed at clientY = 130. In scrolledRects:
  // row 0 mid -20, row 1 mid 40, row 2 mid 100, row 3 mid 160, row 4 mid 220 -> clientY 130 falls before row 3!
  assert.equal(scrollMove.session.dropBefore, 3);
  session = scrollMove.session;

  // Lifting finger 2 releases scrollPointerId while keeping finger 1 dragging active!
  const endSecond = endRouteDragPointer(session, 2);
  assert.equal(endSecond.commit, null);
  assert.equal(endSecond.session.phase, 'dragging');
  assert.equal(endSecond.session.dragPointerId, 1);
  assert.equal(endSecond.session.scrollPointerId, null);
  assert.equal(endSecond.session.dropBefore, 3);

  // Lifting finger 1 commits the reorder from index 0 to index 2 (dropBefore 3 -> target index 2).
  const endPrimary = endRouteDragPointer(endSecond.session, 1);
  assert.deepEqual(endPrimary.commit, { fromIndex: 0, toIndex: 2 });
  assert.equal(endPrimary.session.phase, 'idle');

  // Explicit cancel resets cleanly without committing.
  assert.equal(cancelRouteDragSession(session).phase, 'idle');
});
