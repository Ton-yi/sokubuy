import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { generateBoothUnits, type EventMapSnapshot } from '../src/domain/index.ts';
import * as mapCamera from '../src/lib/field-map-camera.ts';
import * as locateGesture from '../src/lib/field-map-locate-gesture.ts';
import { defaultFieldRouteArrowStyle } from '../src/lib/field-route-arrow-style.ts';
import { projectFieldMapRoute } from '../src/lib/field-route-live.ts';
import * as routeMap from '../src/lib/field-route-map.ts';
import type { FieldRouteStop } from '../src/lib/field-route.ts';

function stop(boothId: string, boothCode: string, visited = false, mapId = 'map-1'): FieldRouteStop {
  return { mapId, boothId, boothCode, visited };
}

async function withViteModules<T>(run: (ssrLoad: (url: string) => Promise<Record<string, unknown>>) => Promise<T>): Promise<T> {
  const server = await createServer({
    root: process.cwd(),
    logLevel: 'silent',
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    return await run(url => server.ssrLoadModule(url));
  } finally {
    await server.close();
  }
}

// ============================================================================
// 1. Incoming route segment highlight (previous -> current) & live projection
// ============================================================================

test('C7-1: fieldRouteActiveSegmentIndex highlights previous -> current and omits stop 0', () => {
  const fieldRouteActiveSegmentIndex = (routeMap as Record<string, unknown>).fieldRouteActiveSegmentIndex as
    | ((currentIndex: number | undefined) => number | undefined)
    | undefined;
  assert.equal(typeof fieldRouteActiveSegmentIndex, 'function', 'fieldRouteActiveSegmentIndex must be exported from field-route-map.ts');

  assert.equal(fieldRouteActiveSegmentIndex!(undefined), undefined);
  assert.equal(fieldRouteActiveSegmentIndex!(0), undefined, 'Stop 0 has no predecessor and must not highlight 0 -> 1');
  assert.equal(fieldRouteActiveSegmentIndex!(1), 0, 'Stop 1 must highlight incoming leg 0 -> 1');
  assert.equal(fieldRouteActiveSegmentIndex!(2), 1, 'Stop 2 must highlight incoming leg 1 -> 2');
});

test('C7-1: projectFieldMapRoute preserves incoming leg origin in live mode when predecessors are completed', () => {
  const stops = [
    stop('b1', 'A-01'),
    stop('b2', 'A-02'),
    stop('b3', 'A-03'),
    stop('b4', 'A-04'),
  ];

  // After completing stop 0 and advancing to stop 1, stop 0 must remain as incoming leg start.
  const doneFirst = new Set(['b1']);
  const proj1 = projectFieldMapRoute(stops, 1, {
    mode: 'live',
    isStopCompleted: s => doneFirst.has(s.boothId),
  });
  assert.deepEqual(proj1, {
    stops: [{ boothCode: 'A-01' }, { boothCode: 'A-02' }, { boothCode: 'A-03' }, { boothCode: 'A-04' }],
    currentIndex: 1,
  });

  // After completing stops 0 and 1 and advancing to stop 2, only immediate predecessor A-02 is kept.
  const doneFirstTwo = new Set(['b1', 'b2']);
  const proj2 = projectFieldMapRoute(stops, 2, {
    mode: 'live',
    isStopCompleted: s => doneFirstTwo.has(s.boothId),
  });
  assert.deepEqual(proj2, {
    stops: [{ boothCode: 'A-02' }, { boothCode: 'A-03' }, { boothCode: 'A-04' }],
    currentIndex: 1,
  });

  // When stop 0 is still pending, stop 1 was just finished (previousIndex: 1), and current is stop 2:
  // retaining explicit previousIndex keeps A-02 -> A-03 as the incoming leg.
  const doneMiddle = new Set(['b2', 'b4']);
  const projWithPrev = projectFieldMapRoute(stops, 2, {
    mode: 'live',
    isStopCompleted: s => doneMiddle.has(s.boothId),
    previousIndex: 1,
  } as Parameters<typeof projectFieldMapRoute>[2]);
  assert.deepEqual(projWithPrev, {
    stops: [{ boothCode: 'A-01' }, { boothCode: 'A-02' }, { boothCode: 'A-03' }],
    currentIndex: 2,
  });

  // Stale non-adjacent previousIndex (e.g. finished stop 0, then tapped stop 3 directly) must not resurrect stop 0.
  const projStalePrev = projectFieldMapRoute(stops, 3, {
    mode: 'live',
    isStopCompleted: s => s.boothId === 'b1',
    previousIndex: 0,
  } as Parameters<typeof projectFieldMapRoute>[2]);
  assert.deepEqual(projStalePrev, {
    stops: [{ boothCode: 'A-02' }, { boothCode: 'A-03' }, { boothCode: 'A-04' }],
    currentIndex: 2,
  });

  // At stop 0, no predecessor exists.
  const projStart = projectFieldMapRoute(stops, 0, {
    mode: 'live',
    isStopCompleted: () => false,
  });
  assert.equal(projStart.currentIndex, 0);
});

test('C7-1: FieldMapCanvas highlights incoming segment (currentIndex - 1) and never highlights outgoing leg at stop 0', async () => {
  const units = generateBoothUnits([
    { id: 'a1', prefix: 'A', number: 1, split: 'single', geometry: { x: 0.1, y: 0.2, width: 0.12, height: 0.16 } },
    { id: 'a2', prefix: 'A', number: 2, split: 'single', geometry: { x: 0.45, y: 0.2, width: 0.12, height: 0.16 } },
    { id: 'a3', prefix: 'A', number: 3, split: 'single', geometry: { x: 0.8, y: 0.6, width: 0.12, height: 0.16 } },
  ], { format: 'hyphenated', numberWidth: 2 });
  const map: EventMapSnapshot = {
    id: 'c7-route-map',
    eventId: 'ev-1',
    hallId: 'hall-1',
    templateId: 'tpl-1',
    templateVersionId: 'ver-1',
    name: '东1厅',
    createdAt: '2026-12-18T00:00:00Z',
    numbering: { format: 'hyphenated', numberWidth: 2 },
    units,
  };

  await withViteModules(async ssrLoad => {
    const { default: FieldMapCanvas } = await ssrLoad('/src/components/FieldMapCanvas.tsx') as typeof import('../src/components/FieldMapCanvas.tsx');
    const baseProps = {
      map,
      zoom: 1,
      labelScale: 1,
      published: true,
      tone: () => 'empty',
      requestCount: () => 0,
      open() {},
    };

    // Stop 0: no incoming leg -> neither segment should be marked current/dimmed.
    const stop0Svg = renderToStaticMarkup(createElement(FieldMapCanvas, {
      ...baseProps,
      route: {
        stops: [{ boothCode: 'A-01' }, { boothCode: 'A-02' }, { boothCode: 'A-03' }],
        currentIndex: 0,
        arrowStyle: defaultFieldRouteArrowStyle,
      },
    }));
    assert.equal(stop0Svg.includes('data-field-route-segment-state="current"'), false, 'Stop 0 must not highlight outgoing segment 0 -> 1');

    // Stop 1: segment 0 (A-01 -> A-02) is current and painted last; segment 1 is dimmed.
    const stop1Svg = renderToStaticMarkup(createElement(FieldMapCanvas, {
      ...baseProps,
      route: {
        stops: [{ boothCode: 'A-01' }, { boothCode: 'A-02' }, { boothCode: 'A-03' }],
        currentIndex: 1,
        arrowStyle: defaultFieldRouteArrowStyle,
      },
    }));
    const seg0Tag = stop1Svg.match(/<g[^>]*data-field-route-segment="0"[^>]*>/)?.[0] ?? '';
    const seg1Tag = stop1Svg.match(/<g[^>]*data-field-route-segment="1"[^>]*>/)?.[0] ?? '';
    assert.match(seg0Tag, /data-field-route-segment-state="current"/);
    assert.match(seg0Tag, /opacity="1"/);
    assert.match(seg1Tag, /data-field-route-segment-state="dimmed"/);
    assert.ok(
      stop1Svg.indexOf('data-field-route-segment="1"') < stop1Svg.indexOf('data-field-route-segment="0"'),
      'Incoming highlighted segment must paint on top of dimmed legs',
    );

    // Stop 2: segment 1 (A-02 -> A-03) is current; segment 0 is dimmed.
    const stop2Svg = renderToStaticMarkup(createElement(FieldMapCanvas, {
      ...baseProps,
      route: {
        stops: [{ boothCode: 'A-01' }, { boothCode: 'A-02' }, { boothCode: 'A-03' }],
        currentIndex: 2,
        arrowStyle: defaultFieldRouteArrowStyle,
      },
    }));
    assert.match(stop2Svg.match(/<g[^>]*data-field-route-segment="1"[^>]*>/)?.[0] ?? '', /data-field-route-segment-state="current"/);
    assert.match(stop2Svg.match(/<g[^>]*data-field-route-segment="0"[^>]*>/)?.[0] ?? '', /data-field-route-segment-state="dimmed"/);
  });
});

// ============================================================================
// 2. Snap drawer (low/middle) camera realignment, route framing & overview + CSS
// ============================================================================

test('C7-2: snapDrawerRealignCamera avoids low/middle drawer occlusion and respects top safe inset', () => {
  const snapDrawerRealignCamera = (mapCamera as Record<string, unknown>).snapDrawerRealignCamera as
    | ((options: {
        camera: mapCamera.FieldMapCamera;
        focus: mapCamera.FieldMapPoint;
        canvas: { width: number; height: number };
        viewport: { width: number; height: number };
        coveredHeight: number;
        topInset?: number;
        bottomInset?: number;
      }) => mapCamera.FieldMapCamera | undefined)
    | undefined;
  assert.equal(typeof snapDrawerRealignCamera, 'function', 'snapDrawerRealignCamera must be exported from field-map-camera.ts');

  const viewport = { width: 390, height: 760 };
  const canvas = { width: 1000, height: 750 };
  const focus = { x: 0.5, y: 0.6 };
  const focusCanvas = { x: focus.x * canvas.width, y: focus.y * canvas.height };
  const topInset = 64;

  // Focused booth is currently down at y=500 (visible while closed or low, covered once middle drawer opens at coveredHeight=340 -> uncoveredBottom=420).
  const coveredMiddle = 340;
  const occludedCam = mapCamera.positionFieldMap(1.2, { x: 195, y: 500 }, focusCanvas);
  const realigned = snapDrawerRealignCamera!({
    camera: occludedCam,
    focus,
    canvas,
    viewport,
    coveredHeight: coveredMiddle,
    topInset,
  });
  assert.ok(realigned, 'Occluded focus booth must trigger snap drawer realignment');
  assert.equal(realigned!.scale, occludedCam.scale, 'Drawer realignment must preserve current zoom scale');
  const screenY = realigned!.y + focusCanvas.y * realigned!.scale;
  assert.ok(screenY >= topInset && screenY <= viewport.height - coveredMiddle, `Realigned y=${screenY} must sit inside uncovered band [${topInset}, ${viewport.height - coveredMiddle}]`);

  // Already aligned at the exact uncovered anchor -> returns undefined (no redundant flyTo).
  const alreadyAligned = snapDrawerRealignCamera!({
    camera: realigned!,
    focus,
    canvas,
    viewport,
    coveredHeight: coveredMiddle,
    topInset,
  });
  assert.equal(alreadyAligned, undefined);

  // Switching middle -> low (coveredHeight=148) shifts the uncovered anchor lower and realigns smoothly.
  const coveredLow = 148;
  const realignedLow = snapDrawerRealignCamera!({
    camera: realigned!,
    focus,
    canvas,
    viewport,
    coveredHeight: coveredLow,
    topInset,
  });
  assert.ok(realignedLow, 'Switching middle -> low must realign off-anchor focus booth');
  const lowScreenY = realignedLow!.y + focusCanvas.y * realignedLow!.scale;
  assert.ok(lowScreenY > screenY && lowScreenY <= viewport.height - coveredLow);

  // When a flight is in progress (`onlyIfOccluded: true`) and the target will still be visible in low,
  // do not cancel the in-flight transition just because it is off-anchor.
  const inFlightKept = (snapDrawerRealignCamera as (o: Record<string, unknown>) => unknown)({
    camera: realigned!,
    focus,
    canvas,
    viewport,
    coveredHeight: coveredLow,
    topInset,
    onlyIfOccluded: true,
  });
  assert.equal(inFlightKept, undefined);
});

test('C7-2: frameRouteTransitionCamera strictly avoids top header capsule and bottom low/middle drawer + route nav bar', () => {
  const viewport = { width: 390, height: 760 };
  const canvas = { width: 1000, height: 750 };
  const topInset = 68;
  const bottomInset = 54; // 44px floating route nav + 10px gap
  const project = (cam: mapCamera.FieldMapCamera, norm: mapCamera.FieldMapPoint) => ({
    x: cam.x + norm.x * canvas.width * cam.scale,
    y: cam.y + norm.y * canvas.height * cam.scale,
  });

  for (const coveredHeight of [148, 340, 420]) {
    const uncoveredBottom = viewport.height - coveredHeight;
    const safeCeiling = uncoveredBottom - bottomInset;
    const anchor = (mapCamera.fieldMapAnchor as (v: { width: number; height: number }, c?: number, t?: number) => mapCamera.FieldMapPoint)(
      viewport, coveredHeight, topInset,
    );

    // Pair framing case: vertical span pushes against both topInset and safeCeiling.
    const from = { x: 0.48, y: 0.12 };
    const to = { x: 0.52, y: 0.78 };
    const startCam = mapCamera.positionFieldMap(1.3, anchor, { x: from.x * canvas.width, y: from.y * canvas.height });

    const framed = mapCamera.frameRouteTransitionCamera({
      camera: startCam,
      from,
      to,
      canvas,
      viewport,
      anchor,
      coveredHeight,
      topInset,
      bottomInset,
      minScale: 0.05,
      maxScale: 24,
      defaultScale: 0.39,
      minFramingScale: 0.2,
    } as Parameters<typeof mapCamera.frameRouteTransitionCamera>[0]);

    assert.equal(framed.mode, 'frame-pair');
    for (const [label, pt] of [['from', project(framed.camera, from)], ['to', project(framed.camera, to)]] as const) {
      assert.ok(pt.y >= topInset, `${label}.y=${pt.y} must clear topInset=${topInset} (coveredHeight=${coveredHeight})`);
      assert.ok(pt.y <= safeCeiling, `${label}.y=${pt.y} must clear drawer+nav ceiling=${safeCeiling} (coveredHeight=${coveredHeight})`);
    }
  }

  // When bottomInset=0 (route nav inside sheet), bottom margin must still keep full >= 12% clearance above drawer.
  const coveredMiddle = 375;
  const uncoveredMiddle = viewport.height - coveredMiddle; // 385
  const noFloatAnchor = (mapCamera.fieldMapAnchor as (v: { width: number; height: number }, c?: number, t?: number) => mapCamera.FieldMapPoint)(
    viewport, coveredMiddle, topInset,
  );
  const fromNoFloat = { x: 0.48, y: 0.12 };
  const toNoFloat = { x: 0.52, y: 0.78 };
  const framedNoFloat = mapCamera.frameRouteTransitionCamera({
    camera: mapCamera.positionFieldMap(1.3, noFloatAnchor, { x: fromNoFloat.x * canvas.width, y: fromNoFloat.y * canvas.height }),
    from: fromNoFloat,
    to: toNoFloat,
    canvas,
    viewport,
    anchor: noFloatAnchor,
    coveredHeight: coveredMiddle,
    topInset,
    bottomInset: 0,
    minScale: 0.05,
    maxScale: 24,
    defaultScale: 0.39,
    minFramingScale: 0.2,
  } as Parameters<typeof mapCamera.frameRouteTransitionCamera>[0]);
  const toNoFloatPt = project(framedNoFloat.camera, toNoFloat);
  assert.ok(
    toNoFloatPt.y <= uncoveredMiddle - Math.max(24, uncoveredMiddle * 0.12) + 0.5,
    `Bottom stop y=${toNoFloatPt.y} must retain >=12% clearance above middle drawer (${uncoveredMiddle}) even when bottomInset=0`,
  );
});

test('C7-2: computeFullMapOverviewCamera fits whole map inside uncovered height above low/middle drawer and below topInset', () => {
  const viewport = { width: 390, height: 760 };
  const canvas = { width: 1000, height: 1000 };
  const coveredHeight = 340;
  const topInset = 68;
  const anchor = (mapCamera.fieldMapAnchor as (v: { width: number; height: number }, c?: number, t?: number) => mapCamera.FieldMapPoint)(
    viewport, coveredHeight, topInset,
  );
  const overview = (locateGesture.computeFullMapOverviewCamera as (
    v: { width: number; height: number },
    c: { width: number; height: number },
    a: mapCamera.FieldMapPoint,
    minS: number,
    maxS: number,
    pad?: number,
    bounds?: { topInset?: number; coveredHeight?: number },
  ) => mapCamera.FieldMapCamera)(viewport, canvas, anchor, 0.05, 24, 0.94, { topInset, coveredHeight });

  const mapTop = overview.y;
  const mapBottom = overview.y + canvas.height * overview.scale;
  assert.ok(mapTop >= topInset - 0.5, `Overview map top ${mapTop} must stay below topInset ${topInset}`);
  assert.ok(mapBottom <= viewport.height - coveredHeight + 0.5, `Overview map bottom ${mapBottom} must stay above drawer top ${viewport.height - coveredHeight}`);
});

test('C7-3: field-detail-sheet.css hides product table thead on middle & non-high map sheets while keeping high/standalone visible', async () => {
  const css = await fs.readFile(path.join(process.cwd(), 'src/components/field-detail-sheet.css'), 'utf8');
  assert.match(
    css,
    /\.field-sheet\[data-map-level\]:not\(\[data-map-level="high"\]\)\s+\.booth-detail-products\s+thead/,
    'Map sheet non-high levels (low, middle, free parked) must hide .booth-detail-products thead',
  );
});

// ============================================================================
// 3. Dual-edge pull gesture pure state machine (Craft.do style search / refresh)
// ============================================================================

test('C7-4: dual-edge pull state machine handles top search, bottom refresh, thresholds, and horizontal swipe exclusion', async () => {
  const mod = await import('../src/lib/field-edge-pull.ts') as Record<string, unknown>;
  const {
    FIELD_EDGE_PULL_THRESHOLD_PX,
    beginFieldEdgePull,
    moveFieldEdgePull,
    finishFieldEdgePull,
  } = mod as {
    FIELD_EDGE_PULL_THRESHOLD_PX: number;
    beginFieldEdgePull: (input: {
      pointerType: string;
      pointerId: number;
      x: number;
      y: number;
      scrollTop: number;
      clientHeight: number;
      scrollHeight: number;
      disabled?: boolean;
    }) => { phase: string; edge: string | null; rawDistance: number; offset: number; progress: number; armed: boolean };
    moveFieldEdgePull: (
      state: unknown,
      input: { x: number; y: number; scrollTop: number; clientHeight: number; scrollHeight: number },
    ) => { phase: string; edge: string | null; rawDistance: number; offset: number; progress: number; armed: boolean };
    finishFieldEdgePull: (state: unknown) => { action: 'search' | 'refresh' | 'none' };
  };

  assert.equal(FIELD_EDGE_PULL_THRESHOLD_PX, 120);

  // Mouse pointer or disabled modal overlay never activates.
  const mouseStart = beginFieldEdgePull({ pointerType: 'mouse', pointerId: 1, x: 100, y: 100, scrollTop: 0, clientHeight: 600, scrollHeight: 1200 });
  assert.equal(mouseStart.phase, 'idle');
  const disabledStart = beginFieldEdgePull({ pointerType: 'touch', pointerId: 1, x: 100, y: 100, scrollTop: 0, clientHeight: 600, scrollHeight: 1200, disabled: true });
  assert.equal(disabledStart.phase, 'idle');

  // Top edge downward pull below raised threshold (120px) -> does not trigger search.
  let s = beginFieldEdgePull({ pointerType: 'touch', pointerId: 1, x: 150, y: 120, scrollTop: 0, clientHeight: 600, scrollHeight: 1200 });
  s = moveFieldEdgePull(s, { x: 152, y: 224, scrollTop: 0, clientHeight: 600, scrollHeight: 1200 }); // dy=104 < 120
  assert.equal(s.edge, 'top');
  assert.equal(s.armed, false);
  assert.equal(finishFieldEdgePull(s).action, 'none');

  // Top edge downward pull past threshold (>= 120px) -> arms and triggers search on release.
  s = beginFieldEdgePull({ pointerType: 'touch', pointerId: 2, x: 150, y: 120, scrollTop: 0, clientHeight: 600, scrollHeight: 1200 });
  s = moveFieldEdgePull(s, { x: 154, y: 256, scrollTop: 0, clientHeight: 600, scrollHeight: 1200 }); // dy=136 >= 120
  assert.equal(s.phase, 'pulling');
  assert.equal(s.edge, 'top');
  assert.equal(s.armed, true);
  assert.ok(s.progress >= 1 && s.offset > 0);
  assert.equal(finishFieldEdgePull(s).action, 'search');

  // Anti-misoperation: scrolling back to top from mid-list in ONE gesture must NOT trigger search
  // even if the finger continues dragging far past scrollTop=0; only the NEXT gesture after reaching top can pull.
  s = beginFieldEdgePull({ pointerType: 'touch', pointerId: 21, x: 150, y: 120, scrollTop: 120, clientHeight: 600, scrollHeight: 1200 });
  s = moveFieldEdgePull(s, { x: 150, y: 420, scrollTop: 0, clientHeight: 600, scrollHeight: 1200 });
  assert.equal(s.edge, null);
  assert.equal(s.armed, false);
  assert.equal(finishFieldEdgePull(s).action, 'none');

  // Anti-misoperation (bottom): scrolling down to the bottom from mid-list in ONE gesture must NOT trigger refresh.
  s = beginFieldEdgePull({ pointerType: 'touch', pointerId: 22, x: 150, y: 500, scrollTop: 480, clientHeight: 600, scrollHeight: 1200 });
  s = moveFieldEdgePull(s, { x: 150, y: 200, scrollTop: 600, clientHeight: 600, scrollHeight: 1200 });
  assert.equal(s.edge, null);
  assert.equal(s.armed, false);
  assert.equal(finishFieldEdgePull(s).action, 'none');

  // Bottom edge upward pull starting already at bottom past threshold (>= 120px) -> arms and triggers refresh on release.
  s = beginFieldEdgePull({ pointerType: 'touch', pointerId: 3, x: 150, y: 500, scrollTop: 600, clientHeight: 600, scrollHeight: 1200 });
  s = moveFieldEdgePull(s, { x: 148, y: 364, scrollTop: 600, clientHeight: 600, scrollHeight: 1200 }); // dy=-136 <= -120
  assert.equal(s.phase, 'pulling');
  assert.equal(s.edge, 'bottom');
  assert.equal(s.armed, true);
  assert.equal(finishFieldEdgePull(s).action, 'refresh');

  // Mid-list scroll never arms edge pull.
  s = beginFieldEdgePull({ pointerType: 'touch', pointerId: 4, x: 150, y: 200, scrollTop: 200, clientHeight: 600, scrollHeight: 1200 });
  s = moveFieldEdgePull(s, { x: 150, y: 300, scrollTop: 100, clientHeight: 600, scrollHeight: 1200 });
  assert.equal(s.armed, false);
  assert.equal(finishFieldEdgePull(s).action, 'none');

  // Horizontal card swipe yields immediately and never arms even if finger moves down later.
  s = beginFieldEdgePull({ pointerType: 'touch', pointerId: 5, x: 150, y: 200, scrollTop: 0, clientHeight: 600, scrollHeight: 1200 });
  s = moveFieldEdgePull(s, { x: 185, y: 205, scrollTop: 0, clientHeight: 600, scrollHeight: 1200 });
  assert.equal(s.phase, 'yielded');
  s = moveFieldEdgePull(s, { x: 185, y: 350, scrollTop: 0, clientHeight: 600, scrollHeight: 1200 });
  assert.equal(s.phase, 'yielded');
  assert.equal(s.armed, false);
  assert.equal(finishFieldEdgePull(s).action, 'none');

  // Backdrop vertical gradient fade: 1.0 at rest -> 0.40 at trigger -> continues to 0.20 on overpull,
  // with top (near search box) always most transparent and lower bands progressively more opaque.
  const fieldEdgePullBackdropOpacity = mod.fieldEdgePullBackdropOpacity as (progress: number) => { top: number; mid: number; bottom: number };
  assert.equal(typeof fieldEdgePullBackdropOpacity, 'function');
  assert.deepEqual(fieldEdgePullBackdropOpacity(0), { top: 1, mid: 1, bottom: 1 });
  const atTrigger = fieldEdgePullBackdropOpacity(1);
  assert.ok(Math.abs(atTrigger.top - 0.4) < 1e-6, `Expected top opacity 0.40 at trigger, got ${atTrigger.top}`);
  assert.ok(atTrigger.top < atTrigger.mid && atTrigger.mid < atTrigger.bottom && atTrigger.bottom < 1);
  const atOverpull = fieldEdgePullBackdropOpacity(2.5);
  assert.ok(Math.abs(atOverpull.top - 0.2) < 1e-6, `Expected top opacity 0.20 at overpull end, got ${atOverpull.top}`);
  assert.ok(atOverpull.top < atOverpull.mid && atOverpull.mid < atOverpull.bottom && atOverpull.bottom < 1);

  // Two-stage search box widening: 0 -> 80% before trigger, snapping to 100% once armed.
  const fieldEdgePullSearchWiden = mod.fieldEdgePullSearchWiden as (progress: number, armed: boolean) => number;
  assert.equal(typeof fieldEdgePullSearchWiden, 'function');
  assert.equal(fieldEdgePullSearchWiden(0, false), 0);
  assert.ok(Math.abs(fieldEdgePullSearchWiden(0.5, false) - 0.4) < 1e-6);
  assert.ok(Math.abs(fieldEdgePullSearchWiden(0.99, false) - 0.792) < 1e-6);
  assert.equal(fieldEdgePullSearchWiden(1, true), 1);

  // Regression guard: todo task cards carry [data-no-swipe], so useFieldEdgePullGesture must NOT ignore [data-no-swipe]
  // and must listen to native touchstart/touchmove/touchend in capture phase.
  const hookSrc = await fs.readFile(path.join(process.cwd(), 'src/components/useFieldEdgePullGesture.ts'), 'utf8');
  const ignoredLine = hookSrc.match(/const IGNORED_START = ([^;]+);/)?.[1] ?? '';
  assert.equal(ignoredLine.includes('data-no-swipe'), false, 'IGNORED_START must not block task cards carrying [data-no-swipe]');
  assert.match(hookSrc, /addEventListener\('touchstart'/);
  assert.match(hookSrc, /addEventListener\('touchend'/);

  // Regression guard: CSS animates progressive search box widening (80% -> 100% detent), seamless return, vertical gradient fade, and prominent bottom refresh phases.
  const pullCss = await fs.readFile(path.join(process.cwd(), 'src/components/field-edge-pull.css'), 'utf8');
  assert.match(pullCss, /\.field-main\[data-edge-pull="top"\]\s*>\s*\.live-field-search-topbar\s+\.field-task-search-box/);
  assert.match(pullCss, /--field-edge-pull-expand-left/);
  assert.match(pullCss, /--field-edge-pull-snap/);
  assert.match(pullCss, /data-edge-pull-settling="search"/);
  assert.match(pullCss, /--field-edge-pull-fade-top/);
  assert.match(pullCss, /--field-edge-pull-fade-dir:\s*to top/);
  assert.match(pullCss, /\[data-phase="done"\]/);
});

// ============================================================================
// 4. Mobile folder drawer: second-tap confirm, stacked overlay, dynamic done tone
// ============================================================================

test('C7-5: folder drawer second-tap confirmation, stacked dialog ownership, and dynamic button tone', async () => {
  const mod = await import('../src/lib/directory-folder-drawer.ts') as Record<string, unknown>;
  const {
    resolveFolderDrawerTap,
    resolveFolderDrawerOverlayState,
    folderDrawerDoneTone,
  } = mod as {
    resolveFolderDrawerTap: (
      current: string | null,
      tapped: string | null,
    ) => { nextSelection: string | null; shouldConfirmClose: boolean };
    resolveFolderDrawerOverlayState: (input: {
      drawerOpen: boolean;
      folderRequestOpen: boolean;
      folderDialogLocked?: boolean;
    }) => {
      drawerOpen: boolean;
      topLayer: 'folder-dialog' | 'drawer' | 'none';
      drawerSwipeEnabled: boolean;
      dialogSwipeEnabled: boolean;
      drawerEscapeEnabled: boolean;
      dialogEscapeEnabled: boolean;
    };
    folderDrawerDoneTone: (folder: { colorTone: string } | null | undefined) => string | null;
  };

  // First tap on a different folder selects for preview without closing drawer.
  assert.deepEqual(resolveFolderDrawerTap(null, 'f-1'), { nextSelection: 'f-1', shouldConfirmClose: false });
  assert.deepEqual(resolveFolderDrawerTap('f-1', 'f-2'), { nextSelection: 'f-2', shouldConfirmClose: false });

  // Second tap on the already-selected folder confirms and closes drawer.
  assert.deepEqual(resolveFolderDrawerTap('f-2', 'f-2'), { nextSelection: 'f-2', shouldConfirmClose: true });
  assert.deepEqual(resolveFolderDrawerTap('__unfiled__', '__unfiled__'), { nextSelection: '__unfiled__', shouldConfirmClose: true });
  assert.deepEqual(resolveFolderDrawerTap(null, null), { nextSelection: null, shouldConfirmClose: true });

  // Opening FolderDialog from the folder drawer preserves stacked drawer open,
  // and transfers swipe-dismiss + Escape ownership exclusively to FolderDialog.
  assert.deepEqual(
    resolveFolderDrawerOverlayState({ drawerOpen: true, folderRequestOpen: true, folderDialogLocked: false }),
    {
      drawerOpen: true,
      topLayer: 'folder-dialog',
      drawerSwipeEnabled: false,
      dialogSwipeEnabled: true,
      drawerEscapeEnabled: false,
      dialogEscapeEnabled: true,
    },
  );

  // While FolderDialog is submitting (locked), swipe-dismiss and Escape are blocked on both layers.
  assert.deepEqual(
    resolveFolderDrawerOverlayState({ drawerOpen: true, folderRequestOpen: true, folderDialogLocked: true }),
    {
      drawerOpen: true,
      topLayer: 'folder-dialog',
      drawerSwipeEnabled: false,
      dialogSwipeEnabled: false,
      drawerEscapeEnabled: false,
      dialogEscapeEnabled: false,
    },
  );

  // After closing FolderDialog, the underlying folder drawer remains open and regains swipe + Escape.
  assert.deepEqual(
    resolveFolderDrawerOverlayState({ drawerOpen: true, folderRequestOpen: false }),
    {
      drawerOpen: true,
      topLayer: 'drawer',
      drawerSwipeEnabled: true,
      dialogSwipeEnabled: false,
      drawerEscapeEnabled: true,
      dialogEscapeEnabled: false,
    },
  );

  // Done button tone tracks concrete folder tone and falls back to null for All / Unfiled.
  assert.equal(folderDrawerDoneTone({ colorTone: 'sakura' }), 'sakura');
  assert.equal(folderDrawerDoneTone({ colorTone: 'pine' }), 'pine');
  assert.equal(folderDrawerDoneTone(null), null);
  assert.equal(folderDrawerDoneTone(undefined), null);
});
