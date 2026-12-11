import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BoothUnit } from '../src/domain/types.ts';
import type { CloudDemandTask } from '../src/lib/cloud-demand.ts';
import { groupFieldBoothTodos } from '../src/lib/field-booth-todos.ts';
import type { FieldChatBooth } from '../src/lib/field-chat-booths.ts';
import {
  countFieldMapSearchFilters,
  filterFieldMapBooths,
  mapSearchFocusOnActivation,
  mapSearchDismissOnKey,
  type FieldMapSearchFilterContext,
} from '../src/lib/field-map-search.ts';
import {
  defaultFieldPreferences,
  FIELD_TASK_DENSITIES,
  parseFieldPreferences,
} from '../src/lib/field-preferences.ts';
import {
  defaultFieldRouteArrowStyle,
  fieldRouteCollinearCurveSetting,
  isFieldRouteArrowStyleEqual,
  parseFieldRouteArrowStyle,
  parseFieldRouteArrowStyleOverride,
  resolveFieldRouteArrowStyle,
  serializeFieldRouteArrowStyle,
  updateFieldRouteArrowStyleOverride,
} from '../src/lib/field-route-arrow-style.ts';
import { resolveFieldRouteIntrinsicStyle, type FieldSavedRoute } from '../src/lib/field-route-library.ts';
import {
  fieldRouteArrowEndpoints,
  fieldRouteArrowMetrics,
  fieldRouteCollinearInfo,
  fieldRouteMapGeometry,
  fieldRouteSegmentShapes,
} from '../src/lib/field-route-map.ts';
import { detectFieldTaskPreset, FIELD_TASK_PRESETS, summarizeRouteArrowStyle } from '../src/lib/field-settings-presets.ts';

function unit(id: string, code: string, x: number, y: number, width = 0.06, height = 0.06): BoothUnit {
  return {
    id,
    cellId: id,
    code,
    prefix: code.split('-')[0] ?? 'A',
    number: Number(code.replace(/\D+/g, '')) || 1,
    suffix: '',
    hitArea: { x, y, width, height },
  };
}

function makeTask(overrides: Partial<CloudDemandTask> = {}): CloudDemandTask {
  return {
    taskId: 't-1',
    requestId: 'req-1',
    eventMapId: 'east',
    eventBoothId: 'b-1',
    boothCode: 'A-01',
    boothName: '月见社',
    hallName: '东1',
    venueName: '会场',
    customerRef: 'c-1',
    customerName: '客户A',
    itemName: '新刊套装',
    quantityRequested: 1,
    unitLabel: '件',
    maxUnitPriceMinor: 1500,
    priority: 'normal',
    note: null,
    boothCustomerNote: null,
    boothURL: null,
    executionStatus: 'assigned',
    resultStatus: 'not_recorded',
    ...overrides,
  };
}

// ============================================================================
// ② Collinear route detour curve geometry & preference serialization
// ============================================================================

test('route arrow style defaults collinear curve smoothly for legacy stored objects and supports overrides', () => {
  const legacy = parseFieldRouteArrowStyle({ color: '#2563eb', width: 3, opacity: 70 });
  assert.deepEqual(fieldRouteCollinearCurveSetting(legacy), { direction: 'auto', amount: 35 });

  // Cloud serialization preserves non-default collinear keys and keeps defaults sparsely omitted.
  const custom = parseFieldRouteArrowStyle({
    ...legacy,
    collinearCurveDirection: 'down-right',
    collinearCurveAmount: 65,
  });
  assert.deepEqual(fieldRouteCollinearCurveSetting(custom), { direction: 'down-right', amount: 65 });
  assert.equal(isFieldRouteArrowStyleEqual(legacy, custom), false);

  const cloudPayload = serializeFieldRouteArrowStyle(custom) as Record<string, unknown>;
  assert.equal(cloudPayload.collinearCurveDirection, 'down-right');
  assert.equal(cloudPayload.collinearCurveAmount, 65);

  const defaultCloudPayload = serializeFieldRouteArrowStyle({
    ...legacy,
    collinearCurveDirection: 'auto',
    collinearCurveAmount: 35,
  }) as Record<string, unknown>;
  assert.equal('collinearCurveDirection' in defaultCloudPayload, false);
  assert.equal('collinearCurveAmount' in defaultCloudPayload, false);

  const straightCloudPayload = serializeFieldRouteArrowStyle({
    ...legacy,
    collinearCurveDirection: 'up-left',
    collinearCurveAmount: 0,
  }) as Record<string, unknown>;
  assert.equal(straightCloudPayload.collinearCurveDirection, 'up-left');
  assert.equal(straightCloudPayload.collinearCurveAmount, 0);

  // Local route intrinsic style keeps collinear curve settings intact for drafts and local saves.
  const localRoute: FieldSavedRoute = {
    id: 'route-1',
    name: '东馆测试路线',
    mapId: 'east',
    stops: [],
    style: custom,
  };
  const intrinsic = resolveFieldRouteIntrinsicStyle(localRoute, defaultFieldRouteArrowStyle);
  assert.deepEqual(fieldRouteCollinearCurveSetting(intrinsic), { direction: 'down-right', amount: 65 });
  assert.equal(isFieldRouteArrowStyleEqual(intrinsic, custom), true);

  // Invalid direction and out-of-range amount clamp cleanly.
  const clamped = parseFieldRouteArrowStyle({
    collinearCurveDirection: 'sideways',
    collinearCurveAmount: 180,
  });
  assert.deepEqual(fieldRouteCollinearCurveSetting(clamped), { direction: 'auto', amount: 100 });
  const negative = parseFieldRouteArrowStyle({ collinearCurveAmount: -20 });
  assert.deepEqual(fieldRouteCollinearCurveSetting(negative), { direction: 'auto', amount: 0 });
  for (const amount of [NaN, Infinity, -Infinity]) {
    const invalid = parseFieldRouteArrowStyle({ collinearCurveAmount: amount });
    assert.equal(fieldRouteCollinearCurveSetting(invalid).amount, 35);
    assert.equal('collinearCurveAmount' in serializeFieldRouteArrowStyle(invalid), false);
  }

  // Per-route override merges and resets back to account default.
  const override = updateFieldRouteArrowStyleOverride(defaultFieldRouteArrowStyle, undefined, {
    collinearCurveDirection: 'up-left',
    collinearCurveAmount: 55,
  });
  assert.deepEqual(parseFieldRouteArrowStyleOverride(override), {
    collinearCurveDirection: 'up-left',
    collinearCurveAmount: 55,
  });
  const merged = resolveFieldRouteArrowStyle(defaultFieldRouteArrowStyle, override);
  assert.deepEqual(fieldRouteCollinearCurveSetting(merged), { direction: 'up-left', amount: 55 });
  const cleared = updateFieldRouteArrowStyleOverride(defaultFieldRouteArrowStyle, override, {
    collinearCurveDirection: 'auto',
    collinearCurveAmount: 35,
  });
  assert.equal(cleared, undefined);

  // Summary stays unchanged for default curve and annotates customized curve.
  const defaultSummary = summarizeRouteArrowStyle(defaultFieldRouteArrowStyle);
  assert.ok(!defaultSummary.includes('共线'), defaultSummary);
  assert.ok(summarizeRouteArrowStyle(merged).includes('上／左'), summarizeRouteArrowStyle(merged));
  assert.ok(summarizeRouteArrowStyle({ ...defaultFieldRouteArrowStyle, collinearCurveAmount: 0 }).includes('共线直线'));
});

test('collinear same-row and same-column segments crossing intermediate booths emit quadratic curves with tangent arrowheads', () => {
  const canvas = { width: 1000, height: 1000 };
  const rowUnits = [
    unit('u1', 'A-01', 0.10, 0.50),
    unit('u2', 'A-02', 0.22, 0.50),
    unit('u3', 'A-03', 0.34, 0.50),
    unit('u4', 'B-01', 0.10, 0.70),
  ];

  // Crossing A-02 horizontally -> collinear detour curve
  const crossGeo = fieldRouteMapGeometry(rowUnits, undefined, [{ boothCode: 'A-01' }, { boothCode: 'A-03' }]);
  assert.equal(crossGeo.segments.length, 1);
  assert.equal(crossGeo.segments[0].collinear?.axis, 'horizontal');
  assert.equal(crossGeo.segments[0].collinear?.crossedCount, 1);

  const styleUp = { ...defaultFieldRouteArrowStyle, collinearCurveDirection: 'up-left' as const, collinearCurveAmount: 50 };
  const metrics = fieldRouteArrowMetrics(styleUp);
  const endpoints = fieldRouteArrowEndpoints(crossGeo.segments[0], canvas, 1, styleUp, metrics.minArrowPixels);
  const curvedUp = fieldRouteSegmentShapes(endpoints, canvas, 1, styleUp, crossGeo.segments[0].collinear);
  assert.ok(curvedUp?.curvePath?.startsWith('M') && curvedUp.curvePath.includes('Q'), curvedUp?.curvePath);
  assert.ok(curvedUp?.controlPoint && curvedUp.controlPoint.y < 530, 'up-left horizontal curve bends upward (-y)');
  assert.ok(curvedUp?.arrowHeadPath, 'curved segment keeps rotated arrowhead');

  const styleDown = { ...defaultFieldRouteArrowStyle, collinearCurveDirection: 'down-right' as const, collinearCurveAmount: 50 };
  const curvedDown = fieldRouteSegmentShapes(endpoints, canvas, 1, styleDown, crossGeo.segments[0].collinear);
  assert.ok(curvedDown?.controlPoint && curvedDown.controlPoint.y > 530, 'down-right horizontal curve bends downward (+y)');

  // 0% curvature falls back to straight line
  const styleZero = { ...defaultFieldRouteArrowStyle, collinearCurveAmount: 0 };
  const straightZero = fieldRouteSegmentShapes(endpoints, canvas, 1, styleZero, crossGeo.segments[0].collinear);
  assert.equal(straightZero?.curvePath, undefined);

  // Adjacent booths (no intermediate blocker) stay straight
  const adjGeo = fieldRouteMapGeometry(rowUnits, undefined, [{ boothCode: 'A-01' }, { boothCode: 'A-02' }]);
  assert.equal(adjGeo.segments[0].collinear, undefined);

  // Diagonal booths stay straight
  const diagGeo = fieldRouteMapGeometry(rowUnits, undefined, [{ boothCode: 'A-01' }, { boothCode: 'B-01' }]);
  assert.equal(diagGeo.segments[0].collinear, undefined);

  // Vertical column crossing intermediate booth
  const colUnits = [
    unit('v1', 'C-01', 0.50, 0.10),
    unit('v2', 'C-02', 0.50, 0.24),
    unit('v3', 'C-03', 0.50, 0.38),
  ];
  const colGeo = fieldRouteMapGeometry(colUnits, undefined, [{ boothCode: 'C-01' }, { boothCode: 'C-03' }]);
  assert.equal(colGeo.segments[0].collinear?.axis, 'vertical');
  const colEp = fieldRouteArrowEndpoints(colGeo.segments[0], canvas, 1, styleUp, metrics.minArrowPixels);
  const colLeft = fieldRouteSegmentShapes(colEp, canvas, 1, styleUp, colGeo.segments[0].collinear);
  const colRight = fieldRouteSegmentShapes(colEp, canvas, 1, styleDown, colGeo.segments[0].collinear);
  assert.ok(colLeft?.controlPoint && colLeft.controlPoint.x < 530, 'up-left vertical curve bends left (-x)');
  assert.ok(colRight?.controlPoint && colRight.controlPoint.x > 530, 'down-right vertical curve bends right (+x)');
});

test('collinear auto direction avoids densely occupied neighbour lanes and clamps long span offsets inside canvas', () => {
  const canvas = { width: 1000, height: 1000 };
  // Row at y=0.50, crowded above at y=0.42, open aisle below -> auto should bend downward (+1)
  const booths = [
    { code: 'A-01', point: { x: 0.13, y: 0.53 }, area: { x: 0.10, y: 0.50, width: 0.06, height: 0.06 } },
    { code: 'A-02', point: { x: 0.25, y: 0.53 }, area: { x: 0.22, y: 0.50, width: 0.06, height: 0.06 } },
    { code: 'A-03', point: { x: 0.37, y: 0.53 }, area: { x: 0.34, y: 0.50, width: 0.06, height: 0.06 } },
    { code: 'N-01', point: { x: 0.19, y: 0.45 }, area: { x: 0.16, y: 0.42, width: 0.06, height: 0.06 } },
    { code: 'N-02', point: { x: 0.31, y: 0.45 }, area: { x: 0.28, y: 0.42, width: 0.06, height: 0.06 } },
  ];
  const info = fieldRouteCollinearInfo(booths[0], booths[2], booths, { fromBoundary: 0.125, toBoundary: 0.875 });
  assert.equal(info?.autoSign, 1);

  // Very long span near top edge stays clamped within canvas margins and bounded by max screen pixel offset.
  const longUnits = [
    unit('l1', 'L-01', 0.04, 0.04, 0.04, 0.04),
    unit('l2', 'L-02', 0.50, 0.04, 0.04, 0.04),
    unit('l3', 'L-03', 0.92, 0.04, 0.04, 0.04),
  ];
  const longGeo = fieldRouteMapGeometry(longUnits, undefined, [{ boothCode: 'L-01' }, { boothCode: 'L-03' }]);
  const maxStyle = { ...defaultFieldRouteArrowStyle, collinearCurveDirection: 'down-right' as const, collinearCurveAmount: 100 };
  const metrics = fieldRouteArrowMetrics(maxStyle);
  const longEp = fieldRouteArrowEndpoints(longGeo.segments[0], canvas, 1, maxStyle, metrics.minArrowPixels);
  const longShapes = fieldRouteSegmentShapes(longEp, canvas, 1, maxStyle, longGeo.segments[0].collinear);
  assert.ok(longShapes?.controlPoint);
  // Midpoint arch height = (controlPoint.y - chordY) / 2 must be bounded (<= ~60px at scale=1) and inside canvas.
  const archHeight = Math.abs(longShapes.controlPoint.y - 60) / 2;
  assert.ok(archHeight <= 62, `expected bounded arch height, got ${archHeight}`);
  assert.ok(longShapes.controlPoint.y >= 8 && longShapes.controlPoint.y <= canvas.height - 8);
});

// ============================================================================
// ③ Task card 4-level density preference & backward compatibility
// ============================================================================

test('task card density parses all 4 levels per list and falls back to standard for legacy or invalid storage', () => {
  assert.deepEqual(FIELD_TASK_DENSITIES, ['standard', 'medium', 'compact', 'minimal']);
  const defaults = defaultFieldPreferences();
  assert.equal(defaults.normal.density, 'standard');
  assert.equal(defaults.deferred.density, 'standard');

  // Legacy saved object without density field falls back smoothly to standard
  const fromLegacy = parseFieldPreferences({
    normal: { controls: 'both', checkSide: 'left' },
    deferred: { controls: 'checkbox', density: 'unknown-size' },
  }, 3);
  assert.equal(fromLegacy.normal.density, 'standard');
  assert.equal(fromLegacy.deferred.density, 'standard');

  // Normal and deferred lists persist density independently
  const custom = parseFieldPreferences({
    normal: { density: 'minimal' },
    deferred: { density: 'medium' },
  }, 3);
  assert.equal(custom.normal.density, 'minimal');
  assert.equal(custom.deferred.density, 'medium');

  // Changing density moves preset detection to custom (null)
  const standardPreset = FIELD_TASK_PRESETS.find(p => p.id === 'standard')!;
  assert.equal(detectFieldTaskPreset(standardPreset.task), 'standard');
  assert.equal(detectFieldTaskPreset({ ...standardPreset.task, density: 'compact' }), null);
});

// ============================================================================
// ⑤ Map search quick filters & hit counts
// ============================================================================

test('two-stage map search uses the activation click and leaves candidate cancellation to the IME', () => {
  // Keyboard and assistive technology may dispatch an activation without any preceding keydown.
  assert.equal(mapSearchFocusOnActivation({ detail: 0 }), true);
  // A tap, including one following an abandoned Space keypress, only opens the results.
  assert.equal(mapSearchFocusOnActivation({ detail: 1 }), false);
  assert.equal(mapSearchFocusOnActivation({ detail: 2 }), false);
  assert.equal(mapSearchDismissOnKey({ key: 'Escape', isComposing: true, keyCode: 27 }), false);
  assert.equal(mapSearchDismissOnKey({ key: 'Escape', isComposing: false, keyCode: 229 }), false);
  assert.equal(mapSearchDismissOnKey({ key: 'Escape', isComposing: false, keyCode: 27 }), true);
  assert.equal(mapSearchDismissOnKey({ key: 'Enter', isComposing: false, keyCode: 13 }), false);
});

test('map search quick filters and counts separate tasked booths from empty booths accurately', () => {
  const highPending = makeTask({ taskId: 't-high', eventBoothId: 'b-1', boothCode: 'A-01', boothName: '重点社', priority: 'high', executionStatus: 'assigned' });
  const doneMarked = makeTask({ taskId: 't-done', eventBoothId: 'b-2', boothCode: 'A-02', boothName: '已完社', priority: 'normal', executionStatus: 'done' });
  const normalRoute = makeTask({ taskId: 't-route', eventBoothId: 'b-3', boothCode: 'A-03', boothName: '路线社', priority: 'low', executionStatus: 'assigned' });
  const groups = groupFieldBoothTodos([highPending, doneMarked, normalRoute]);
  const emptyMarked: FieldChatBooth = { code: 'B-01', mapId: 'east', eventDay: null, hallName: '东1', boothName: '空标记社', status: 'empty' };
  const emptyPlain: FieldChatBooth = { code: 'B-02', mapId: 'east', eventDay: null, hallName: '东1', boothName: '普通空摊', status: 'empty' };
  const empties = [emptyMarked, emptyPlain];

  const context: FieldMapSearchFilterContext = {
    isPendingGroup: g => g.rows.some(r => r.executionStatus !== 'done'),
    isHighPriorityGroup: g => g.rows.some(r => r.priority === 'high' || r.priority === 'must'),
    isMarkedGroup: g => g.task.boothCode === 'A-02',
    isMarkedEmpty: b => b.code === 'B-01',
    isRouteGroup: g => g.task.boothCode === 'A-03',
    isRouteEmpty: () => false,
  };

  const counts = countFieldMapSearchFilters(groups, empties, '', undefined, context);
  assert.deepEqual(counts, { all: 5, todo: 2, high: 1, marked: 2, route: 1 });

  const todoOnly = filterFieldMapBooths(groups, empties, '', undefined, 'todo', context);
  assert.deepEqual(todoOnly.groups.map(g => g.task.boothCode), ['A-01', 'A-03']);
  assert.deepEqual(todoOnly.emptyBooths, []);

  const highOnly = filterFieldMapBooths(groups, empties, '', undefined, 'high', context);
  assert.deepEqual(highOnly.groups.map(g => g.task.boothCode), ['A-01']);
  assert.deepEqual(highOnly.emptyBooths, []);

  const markedOnly = filterFieldMapBooths(groups, empties, '', undefined, 'marked', context);
  assert.deepEqual(markedOnly.groups.map(g => g.task.boothCode), ['A-02']);
  assert.deepEqual(markedOnly.emptyBooths.map(b => b.code), ['B-01']);

  const routeOnly = filterFieldMapBooths(groups, empties, '', undefined, 'route', context);
  assert.deepEqual(routeOnly.groups.map(g => g.task.boothCode), ['A-03']);
  assert.deepEqual(routeOnly.emptyBooths, []);

  // Query narrows counts across all quick filters consistently
  const queryCounts = countFieldMapSearchFilters(groups, empties, 'B-01', undefined, context);
  assert.deepEqual(queryCounts, { all: 1, todo: 0, high: 0, marked: 1, route: 0 });
});
