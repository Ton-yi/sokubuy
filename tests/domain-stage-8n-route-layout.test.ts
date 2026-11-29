import assert from 'node:assert/strict';
import test from 'node:test';
import { createMapSheetDrag } from '../src/components/fieldMapSheetDrag.ts';
import {
  defaultFieldMapPreferences,
  FIELD_MAP_CORNERS,
  parseFieldMapPreferences,
} from '../src/lib/field-map-preferences.ts';
import type { MapSheetLevel } from '../src/lib/field-map-sheet-motion.ts';
import type { FieldRouteStop } from '../src/lib/field-route.ts';
import {
  firstLiveRouteIndex,
  formatRouteProgress,
  isLiveRouteStopSkipped,
  liveRouteNavigableIndices,
  nextHighlightRouteStopIndex,
  projectFieldMapRoute,
  resolveFieldRouteNavPlacement,
  sortFieldTasksByRoute,
  stepLiveRouteIndex,
  type RouteSortableTask,
} from '../src/lib/field-route-live.ts';

function stop(boothId: string, boothCode: string, visited = false, mapId = 'map-1'): FieldRouteStop {
  return { mapId, boothId, boothCode, visited };
}

test('live route skips visited, all-done, and off-map stops while keeping empty-task and pending stops', () => {
  const stops = [
    stop('b1', 'A-01', true),   // visited -> skip
    stop('b2', 'A-02', false),  // tasks all done -> skip
    stop('b3', 'A-03', false),  // pending tasks -> keep
    stop('b4', 'A-04', false),  // off-map -> skip
    stop('b5', 'A-05', false),  // no tasks & unvisited -> keep
    stop('b6', 'A-06', false),  // pending tasks -> keep
  ];
  const completed = new Set(['b2']);
  const offMap = new Set(['b4']);
  const opts = {
    mode: 'live' as const,
    resolveBoothCode: (s: FieldRouteStop) => (offMap.has(s.boothId) ? undefined : s.boothCode),
    isStopCompleted: (s: FieldRouteStop) => completed.has(s.boothId),
  };

  assert.equal(isLiveRouteStopSkipped(stops[0], 0, opts), true);
  assert.equal(isLiveRouteStopSkipped(stops[1], 1, opts), true);
  assert.equal(isLiveRouteStopSkipped(stops[2], 2, opts), false);
  assert.equal(isLiveRouteStopSkipped(stops[3], 3, opts), true);
  assert.equal(isLiveRouteStopSkipped(stops[4], 4, opts), false);
  assert.deepEqual(liveRouteNavigableIndices(stops, opts), [2, 4, 5]);
  assert.equal(firstLiveRouteIndex(stops, 0, opts), 2);
  assert.equal(firstLiveRouteIndex(stops, 3, opts), 4);
  assert.equal(firstLiveRouteIndex(stops, 6, opts), 6);

  // Practice mode keeps all on-map stops regardless of visited/completed state.
  const practiceOpts = { ...opts, mode: 'practice' as const };
  assert.deepEqual(liveRouteNavigableIndices(stops, practiceOpts), [0, 1, 2, 4, 5]);
});

test('stepLiveRouteIndex skips completed stops in live mode and steps sequentially in practice mode', () => {
  const stops = [
    stop('b1', 'A-01'), // done
    stop('b2', 'A-02'), // pending
    stop('b3', 'A-03'), // done
    stop('b4', 'A-04'), // pending
  ];
  const done = new Set(['b1', 'b3']);
  const live = { mode: 'live' as const, isStopCompleted: (s: FieldRouteStop) => done.has(s.boothId) };

  // At first pending stop (index 1): prev disabled (null), next jumps over b3 to index 3.
  assert.equal(stepLiveRouteIndex(stops, 1, -1, live), null);
  assert.equal(stepLiveRouteIndex(stops, 1, 1, live), 3);

  // At last pending stop (index 3): prev jumps over b3 to index 1, next enters finished state (stops.length).
  assert.equal(stepLiveRouteIndex(stops, 3, -1, live), 1);
  assert.equal(stepLiveRouteIndex(stops, 3, 1, live), 4);

  // At finished state (index 4): prev returns last pending stop (3), next disabled (null).
  assert.equal(stepLiveRouteIndex(stops, 4, -1, live), 3);
  assert.equal(stepLiveRouteIndex(stops, 4, 1, live), null);

  // When all stops are completed: prev is null from any position, next enters finished state (or null if already there).
  const allDone = { mode: 'live' as const, isStopCompleted: () => true };
  assert.equal(stepLiveRouteIndex(stops, 1, -1, allDone), null);
  assert.equal(stepLiveRouteIndex(stops, 1, 1, allDone), 4);
  assert.equal(stepLiveRouteIndex(stops, 4, -1, allDone), null);
  assert.equal(stepLiveRouteIndex(stops, 4, 1, allDone), null);

  // Practice mode preserves stop-by-stop stepping.
  const practice = { mode: 'practice' as const, isStopCompleted: (s: FieldRouteStop) => done.has(s.boothId) };
  assert.equal(stepLiveRouteIndex(stops, 0, -1, practice), null);
  assert.equal(stepLiveRouteIndex(stops, 0, 1, practice), 1);
  assert.equal(stepLiveRouteIndex(stops, 1, 1, practice), 2);
  assert.equal(stepLiveRouteIndex(stops, 3, 1, practice), 4);
  assert.equal(stepLiveRouteIndex(stops, 4, 1, practice), null);
  assert.equal(stepLiveRouteIndex(stops, 4, -1, practice), 3);
});

test('projectFieldMapRoute filters completed stops in live mode while preserving practice and draft stops', () => {
  const stops = [
    stop('b1', 'A-01'), // pending
    stop('b2', 'A-02'), // done
    stop('b3', 'A-03'), // pending
    stop('b4', 'A-04'), // done
  ];
  const done = new Set(['b2', 'b4']);
  const isStopCompleted = (s: FieldRouteStop) => done.has(s.boothId);

  // Live mode removes b2 and b4, connecting A-01 -> A-03 directly and remapping currentIndex 2 -> 1.
  const projectedLive = projectFieldMapRoute(stops, 2, { mode: 'live', isStopCompleted });
  assert.deepEqual(projectedLive, {
    stops: [{ boothCode: 'A-01' }, { boothCode: 'A-03' }],
    currentIndex: 1,
  });

  // If current stop itself just became completed, it is excluded and currentIndex becomes undefined.
  const projectedCurrentDone = projectFieldMapRoute(stops, 1, { mode: 'live', isStopCompleted });
  assert.deepEqual(projectedCurrentDone, {
    stops: [{ boothCode: 'A-01' }, { boothCode: 'A-03' }],
    currentIndex: undefined,
  });

  // Practice and draft preview keep every original stop intact.
  const projectedPractice = projectFieldMapRoute(stops, 2, { mode: 'practice', isStopCompleted });
  assert.deepEqual(projectedPractice, {
    stops: [{ boothCode: 'A-01' }, { boothCode: 'A-02' }, { boothCode: 'A-03' }, { boothCode: 'A-04' }],
    currentIndex: 2,
  });
  const projectedDraft = projectFieldMapRoute(stops, undefined, { mode: 'practice', isStopCompleted });
  assert.equal(projectedDraft.stops.length, 4);
  assert.equal(projectedDraft.currentIndex, undefined);
});

test('nextHighlightRouteStopIndex and formatRouteProgress track remaining stops in live mode', () => {
  const stops = [
    stop('b1', 'A-01'), // pending
    stop('b2', 'A-02'), // done
    stop('b3', 'A-03'), // pending
  ];
  const done = new Set(['b2']);
  const isStopCompleted = (s: FieldRouteStop) => done.has(s.boothId);

  assert.equal(nextHighlightRouteStopIndex(stops, 0, { mode: 'live', isStopCompleted }), 2);
  assert.equal(nextHighlightRouteStopIndex(stops, 2, { mode: 'live', isStopCompleted }), undefined);
  assert.equal(nextHighlightRouteStopIndex(stops, 3, { mode: 'live', isStopCompleted }), undefined);
  assert.equal(nextHighlightRouteStopIndex(stops, 0, { mode: 'practice', isStopCompleted }), 1);

  assert.equal(formatRouteProgress(stops, 0, 'live', { isStopCompleted }), 'A-01 · 1 / 2');
  assert.equal(formatRouteProgress(stops, 2, 'live', { isStopCompleted }), 'A-03 · 2 / 2');
  assert.equal(formatRouteProgress(stops, 3, 'live', { isStopCompleted }), '路线已走完');
  assert.equal(formatRouteProgress(stops, 0, 'live', { isStopCompleted: () => true }), '路线已走完');

  assert.equal(formatRouteProgress(stops, 0, 'practice', { isStopCompleted }), 'A-01 · 1 / 3');
  assert.equal(formatRouteProgress(stops, 3, 'practice', { isStopCompleted }), '演练已走完');
});

test('sortFieldTasksByRoute orders route stops by mapId+boothId first, boothCode fallback, then remaining booths naturally', () => {
  const routeStops: FieldRouteStop[] = [
    stop('b-third', '东A-10', false, 'map-1'),
    stop('b-first', '东A-02', false, 'map-1'),
    stop('b-code-fallback', '东B-01', false, 'map-1'),
  ];
  const tasks: RouteSortableTask[] = [
    { taskId: 't-other-2', eventMapId: 'map-1', eventBoothId: 'b-other-2', boothCode: '东A-09', hallName: '东1' },
    { taskId: 't-other-1', eventMapId: 'map-2', eventBoothId: 'b-other-1', boothCode: '东A-02', hallName: '东2' },
    { taskId: 't-fallback', eventMapId: 'map-1', eventBoothId: 'replaced-id', boothCode: '东B-01', hallName: '东1' },
    { taskId: 't-first', eventMapId: 'map-1', eventBoothId: 'b-first', boothCode: '东A-02', hallName: '东1' },
    { taskId: 't-third', eventMapId: 'map-1', eventBoothId: 'b-third', boothCode: '东A-10', hallName: '东1' },
    { taskId: 't-other-0', eventMapId: 'map-1', eventBoothId: 'b-other-0', boothCode: '东A-01', hallName: '东1' },
  ];

  const sorted = sortFieldTasksByRoute(tasks, { inDeferred: false, routeStops });
  assert.deepEqual(sorted.map(t => t.taskId), [
    't-third',      // route stop #0 (matched by mapId + eventBoothId)
    't-first',      // route stop #1 (matched by mapId + eventBoothId)
    't-fallback',   // route stop #2 (matched by mapId + boothCode fallback)
    't-other-0',    // non-route: 东1 东A-01
    't-other-2',    // non-route: 东1 东A-09
    't-other-1',    // non-route: 东2 东A-02 (different mapId does not collide!)
  ]);

  // Deferred mode ignores route order and keeps dueAt ascending.
  const deferrals = new Map([
    ['t-other-1', { dueAt: '2026-08-15T11:00:00Z' }],
    ['t-third', { dueAt: '2026-08-15T12:00:00Z' }],
  ]);
  const deferredSorted = sortFieldTasksByRoute([tasks[4], tasks[1]], {
    inDeferred: true,
    deferralRows: deferrals,
    routeStops,
  });
  assert.deepEqual(deferredSorted.map(t => t.taskId), ['t-other-1', 't-third']);
});

test('map corner preferences default cleanly and round-trip valid and invalid values', () => {
  const defaults = defaultFieldMapPreferences();
  assert.equal(defaults.mapControlsCorner, 'bottom-right');
  assert.equal(defaults.routeNavLowCorner, 'bottom-right');
  assert.equal(defaults.routeNavMiddlePlacement, 'sheet');

  for (const corner of FIELD_MAP_CORNERS) {
    const parsed = parseFieldMapPreferences({
      mapControlsCorner: corner,
      routeNavLowCorner: corner,
      routeNavMiddlePlacement: corner,
    });
    assert.equal(parsed.mapControlsCorner, corner);
    assert.equal(parsed.routeNavLowCorner, corner);
    assert.equal(parsed.routeNavMiddlePlacement, corner);
    assert.deepEqual(parseFieldMapPreferences(JSON.parse(JSON.stringify(parsed))), parsed);
  }

  assert.equal(parseFieldMapPreferences({ routeNavMiddlePlacement: 'sheet' }).routeNavMiddlePlacement, 'sheet');
  const repaired = parseFieldMapPreferences({
    mapControlsCorner: 'center',
    routeNavLowCorner: 123,
    routeNavMiddlePlacement: 'floating',
  });
  assert.equal(repaired.mapControlsCorner, 'bottom-right');
  assert.equal(repaired.routeNavLowCorner, 'bottom-right');
  assert.equal(repaired.routeNavMiddlePlacement, 'sheet');
});

test('resolveFieldRouteNavPlacement maps drawer levels and settings to floating corner or in-sheet actions', () => {
  const base = {
    hasRouteVisit: true,
    routeNavLowCorner: 'bottom-left' as const,
    routeNavMiddlePlacement: 'sheet' as const,
  };

  assert.deepEqual(resolveFieldRouteNavPlacement({ ...base, hasRouteVisit: false, baseMapDetailOpen: false, mapSheetLevel: 'middle' }),
    { mapCorner: null, showInSheet: false });
  assert.deepEqual(resolveFieldRouteNavPlacement({ ...base, baseMapDetailOpen: false, mapSheetLevel: 'middle' }),
    { mapCorner: 'bottom-left', showInSheet: false });
  assert.deepEqual(resolveFieldRouteNavPlacement({ ...base, baseMapDetailOpen: true, mapSheetLevel: 'low' }),
    { mapCorner: 'bottom-left', showInSheet: false });
  assert.deepEqual(resolveFieldRouteNavPlacement({ ...base, baseMapDetailOpen: true, mapSheetLevel: 'middle' }),
    { mapCorner: null, showInSheet: true });
  assert.deepEqual(resolveFieldRouteNavPlacement({ ...base, baseMapDetailOpen: true, mapSheetLevel: 'middle', routeNavMiddlePlacement: 'top-right' }),
    { mapCorner: 'top-right', showInSheet: false });
  assert.deepEqual(resolveFieldRouteNavPlacement({ ...base, baseMapDetailOpen: true, mapSheetLevel: 'high', routeNavMiddlePlacement: 'top-right' }),
    { mapCorner: null, showInSheet: true });
});

test('createMapSheetDrag moves all bottom floating docks together while leaving top docks stationary', t => {
  const heights = { low: 120, middle: 260, high: 640 };
  let level: MapSheetLevel = 'middle';
  let nextFrame: FrameRequestCallback | undefined;

  function makeStyle() {
    const props = new Map<string, string>();
    const direct: Record<string, string | undefined> = {};
    const style = new Proxy({
      setProperty: (key: string, value: string) => props.set(key, value),
      removeProperty: (key: string) => { props.delete(key); direct[key] = undefined; },
    }, {
      set(target, key, value) {
        if (typeof key === 'string') direct[key] = value;
        return Reflect.set(target, key, value);
      },
      get(target, key) {
        if (key in target) return Reflect.get(target, key);
        if (typeof key === 'string') return direct[key];
        return undefined;
      },
    });
    return { props, direct, style };
  }

  function makeDock(top = false) {
    const s = makeStyle();
    const dataset: Record<string, string | undefined> = top ? { mapFloatTop: 'true' } : { mapFloatBottom: 'true' };
    return {
      dataset,
      style: s.style,
      direct: s.direct,
      closest: (sel: string) => (top && sel === '[data-map-float-top]' ? {} : null),
    };
  }

  const bottomRight = makeDock(false);
  const bottomLeft = makeDock(false);
  const topRight = makeDock(true);
  const mountedBottomDocks: ReturnType<typeof makeDock>[] = [bottomRight];
  const pageStyle = makeStyle();
  const sheetStyle = makeStyle();

  const page = {
    style: pageStyle.style,
    querySelectorAll: (selector: string) => {
      if (selector === '[data-map-float-bottom="true"]') return [...mountedBottomDocks];
      if (selector.includes('.field-map-camera-controls')) return [];
      return [];
    },
  };
  const sheet = {
    dataset: { mapLevel: level } as Record<string, string | undefined>,
    scrollTop: 0,
    style: sheetStyle.style,
    parentElement: { append() {} },
    closest: () => page,
    getBoundingClientRect: () => ({ height: heights[level] }),
  };

  const globals = {
    document: {
      createElement: () => ({
        style: { cssText: '' },
        setAttribute() {},
        remove() {},
        getBoundingClientRect() {
          const stop = /--map-sheet-(low|middle|high)-height/.exec(this.style.cssText)![1] as MapSheetLevel;
          return { height: heights[stop] };
        },
      }),
    },
    requestAnimationFrame: (callback: FrameRequestCallback) => { nextFrame = callback; return 1; },
    cancelAnimationFrame: () => { nextFrame = undefined; },
    matchMedia: () => ({ matches: false }),
    ResizeObserver: class { observe() {} disconnect() {} },
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : Reflect.deleteProperty(globalThis, key));
  }

  function finishFrame(elapsed = 500) {
    const seed = nextFrame;
    nextFrame = undefined;
    if (!seed) return;
    const start = performance.now();
    seed(start);
    const followup = nextFrame as FrameRequestCallback | undefined;
    if (followup) {
      nextFrame = undefined;
      followup(start + elapsed);
    }
  }

  const controller = createMapSheetDrag(
    sheet as unknown as HTMLElement,
    () => ({ level, onLevel: next => { level = next; sheet.dataset.mapLevel = next; } }),
    () => {},
  );
  finishFrame();

  // Start drag: bottomRight tracks the sheet, topRight stays untouched.
  controller.begin({ y: 400, at: 0 });
  assert.equal(bottomRight.dataset.sheetMoving, 'true');
  assert.equal(bottomRight.direct.transform, 'translate3d(0, -260px, 0)');
  assert.equal(topRight.dataset.sheetMoving, undefined);
  assert.equal(topRight.direct.transform, undefined);

  // Mount a second bottom dock mid-drag (simulates routeNav mounting into bottom-left).
  mountedBottomDocks.push(bottomLeft);
  controller.move({ y: 360, at: 40 }); // height = 300
  assert.equal(bottomRight.direct.transform, 'translate3d(0, -300px, 0)');
  assert.equal(bottomLeft.dataset.sheetMoving, 'true');
  assert.equal(bottomLeft.direct.transform, 'translate3d(0, -300px, 0)');
  assert.equal(topRight.direct.transform, undefined);

  // Release and settle: both bottom docks are cleanly released.
  controller.release({ y: 360, at: 60 });
  finishFrame();
  assert.equal(bottomRight.dataset.sheetMoving, undefined);
  assert.equal(bottomRight.direct.transform, undefined);
  assert.equal(bottomLeft.dataset.sheetMoving, undefined);
  assert.equal(bottomLeft.direct.transform, undefined);
  controller.destroy();
});
