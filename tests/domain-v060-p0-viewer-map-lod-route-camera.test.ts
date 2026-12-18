import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { act, createElement, type PointerEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { generateBoothUnits } from '../src/domain/booths.ts';
import { defaultMapLabelStyle, layoutMapBoothLabels } from '../src/domain/map-label-style.ts';
import type { EventMapSnapshot } from '../src/domain/types.ts';
import * as imageCamera from '../src/lib/field-image-camera.ts';
import * as mapCamera from '../src/lib/field-map-camera.ts';
import * as mapSparse from '../src/lib/field-map-sparse.ts';
import * as labelCulling from '../src/lib/map-label-culling.ts';
import * as routeArrowStyle from '../src/lib/field-route-arrow-style.ts';
import {
  commitSavedFieldRoute,
  fieldRouteLibraryKeys,
  patchStoredFieldRouteStyleOverride,
  readFieldRouteLibrary,
} from '../src/lib/field-route-library.ts';

const { fitFieldImage, reframeFieldImage, zoomFieldImage } = imageCamera;
const { fieldMapAnchor, positionFieldMap } = mapCamera;
const { MAX_VISIBLE_EMPTY_BOOTHS, partitionFieldMapBooths, visibleFieldMapBooths } = mapSparse;
const { selectVisibleBoothLabels } = labelCulling;
const {
  defaultFieldRouteArrowStyle,
  isFieldRouteArrowStyleEqual,
  parseFieldRouteArrowStyle,
  parseFieldRouteArrowStyleOverride,
  resolveFieldRouteArrowStyle,
  serializeFieldRouteArrowStyle,
  updateFieldRouteArrowStyleOverride,
} = routeArrowStyle;

async function withViteModules<T>(run: (ssrLoad: (path: string) => Promise<Record<string, unknown>>) => Promise<T>): Promise<T> {
  const server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    return await run(path => server.ssrLoadModule(path));
  } finally {
    await server.close();
  }
}

// ============================================================================
// P0-A: FieldImageViewer UX, 200% wheel zoom, backdrop click vs drag, clipboard
// ============================================================================

test('P0-A: isPointInsideFieldImage classifies image body vs blank letterbox across rotation and zoom', () => {
  const isPointInsideFieldImage = (imageCamera as Record<string, unknown>).isPointInsideFieldImage as
    | ((layout: imageCamera.FieldImageLayout, camera: imageCamera.FieldImageCamera, point: imageCamera.FieldImagePoint) => boolean)
    | undefined;
  assert.equal(typeof isPointInsideFieldImage, 'function', 'isPointInsideFieldImage must be exported');

  // Landscape 1200x800 viewport with portrait 600x1000 image => fit scale = 0.8 => rendered 480x800 centered at (600, 400).
  const layout = { viewport: { width: 1200, height: 800 }, image: { width: 600, height: 1000 }, pixelRatio: 2 };
  const fit = fitFieldImage(layout);
  // x in [360, 840], y in [0, 800]
  assert.equal(isPointInsideFieldImage!(layout, fit, { x: 600, y: 400 }), true);
  assert.equal(isPointInsideFieldImage!(layout, fit, { x: 365, y: 20 }), true);
  assert.equal(isPointInsideFieldImage!(layout, fit, { x: 100, y: 400 }), false, 'left blank backdrop must be outside');
  assert.equal(isPointInsideFieldImage!(layout, fit, { x: 1100, y: 400 }), false, 'right blank backdrop must be outside');

  // Rotated 90° clockwise => becomes 1000x600 aspect, fits 1200x800 at scale 1.2 => rendered 1200x720 centered at (600, 400).
  // y in [40, 760]
  const rotated = fitFieldImage(layout, 1);
  assert.equal(isPointInsideFieldImage!(layout, rotated, { x: 100, y: 400 }), true, 'rotated wide image covers x=100');
  assert.equal(isPointInsideFieldImage!(layout, rotated, { x: 600, y: 10 }), false, 'top letterbox strip must be outside');
  assert.equal(isPointInsideFieldImage!(layout, rotated, { x: 600, y: 790 }), false, 'bottom letterbox strip must be outside');

  // Empty image size returns false
  assert.equal(isPointInsideFieldImage!({ ...layout, image: { width: 0, height: 0 } }, fit, { x: 600, y: 400 }), false);
});

test('P0-A: desktop wheel zoom reaches 200% ceiling on HiDPI and small/medium images and respects 80% floor', () => {
  const wheelZoomFieldImage = (imageCamera as Record<string, unknown>).wheelZoomFieldImage as
    | ((layout: imageCamera.FieldImageLayout, camera: imageCamera.FieldImageCamera, point: imageCamera.FieldImagePoint, deltaY: number, deltaMode?: number) => imageCamera.FieldImageCamera)
    | undefined;
  const wheelLimits = (imageCamera as Record<string, unknown>).FIELD_IMAGE_WHEEL_ZOOM_LIMITS as Record<string, unknown> | undefined;
  assert.equal(typeof wheelZoomFieldImage, 'function', 'wheelZoomFieldImage must be exported');
  assert.ok(wheelLimits, 'FIELD_IMAGE_WHEEL_ZOOM_LIMITS must be exported');

  // 1. Large photo on HiDPI desktop (pixelRatio=2): previously capped at 1.0 (100% CSS); now reaches 2.0 (200%).
  const largeHiDpi = { viewport: { width: 1200, height: 800 }, image: { width: 2000, height: 3000 }, pixelRatio: 2 };
  let cam = fitFieldImage(largeHiDpi);
  for (let i = 0; i < 30; i++) cam = wheelZoomFieldImage!(largeHiDpi, cam, { x: 600, y: 400 }, -200, 0);
  assert.ok(Math.abs(cam.scale - 2) < 1e-6, `Expected HiDPI wheel ceiling at 2.0 (200%), got ${cam.scale}`);

  // 2. Medium image (800x600 in 1200x800, fit = 4/3, pixelRatio = 2): previously stuck at fit (cannot zoom!); now reaches 200% of fit (8/3).
  const medium = { viewport: { width: 1200, height: 800 }, image: { width: 800, height: 600 }, pixelRatio: 2 };
  const mediumFit = fitFieldImage(medium);
  let medCam = mediumFit;
  for (let i = 0; i < 30; i++) medCam = wheelZoomFieldImage!(medium, medCam, { x: 600, y: 400 }, -200, 0);
  assert.ok(Math.abs(medCam.scale - mediumFit.scale * 2) < 1e-6, `Expected 200% of fit (${mediumFit.scale * 2}), got ${medCam.scale}`);

  // 3. 1:1 square (800x800 in 800x800, fit = 1): wheel-up reaches exact 2.0 (200%), wheel-down stops at 0.8 (80%).
  const square = { viewport: { width: 800, height: 800 }, image: { width: 800, height: 800 }, pixelRatio: 2 };
  let sqCam = fitFieldImage(square);
  for (let i = 0; i < 30; i++) sqCam = wheelZoomFieldImage!(square, sqCam, { x: 400, y: 400 }, -200, 0);
  assert.ok(Math.abs(sqCam.scale - 2) < 1e-6, `Expected 200% scale 2.0, got ${sqCam.scale}`);
  for (let i = 0; i < 30; i++) sqCam = wheelZoomFieldImage!(square, sqCam, { x: 400, y: 400 }, 200, 0);
  assert.ok(Math.abs(sqCam.scale - 0.8) < 1e-6, `Expected floor 0.8, got ${sqCam.scale}`);

  // 4. Rotation after zooming to 200% preserves 200% zoom ratio instead of snapping back down.
  const rotated = (reframeFieldImage as unknown as (
    prev: imageCamera.FieldImageLayout,
    next: imageCamera.FieldImageLayout,
    camera: imageCamera.FieldImageCamera,
    rotate: boolean,
    limits: unknown,
  ) => imageCamera.FieldImageCamera)(medium, medium, medCam, true, wheelLimits);
  const rotatedFit = fitFieldImage(medium, 1);
  assert.ok(Math.abs(rotated.scale - rotatedFit.scale * 2) < 1e-6, `Expected rotated 200% scale ${rotatedFit.scale * 2}, got ${rotated.scale}`);

  // 5. Default 5-arg zoomFieldImage preserves backwards-compatible limits.
  const legacyLayout = { viewport: { width: 400, height: 600 }, image: { width: 2000, height: 3000 }, pixelRatio: 2 };
  assert.equal(zoomFieldImage(legacyLayout, fitFieldImage(legacyLayout), { x: 200, y: 300 }, { x: 200, y: 300 }, 20).scale, 1);
});

test('P0-A: useFieldImageViewerGesture closes on blank backdrop click but NOT on drag or image-body tap', async (t: TestContext) => {
  await withViteModules(async ssrLoad => {
    const { useFieldImageViewerGesture } = await ssrLoad('/src/components/useFieldImageViewerGesture.ts') as {
      useFieldImageViewerGesture: (options: Record<string, unknown>) => {
        surfaceRef: { current: unknown };
        surfaceHandlers: {
          onPointerDown: (e: PointerEvent<HTMLDivElement>) => void;
          onPointerMove: (e: PointerEvent<HTMLDivElement>) => void;
          onPointerUp: (e: PointerEvent<HTMLDivElement>) => void;
        };
      };
    };

    const doc = Object.assign(new EventTarget(), { hidden: false });
    const win = Object.assign(new EventTarget(), { document: doc, devicePixelRatio: 2, HTMLIFrameElement: class {} });
    class Surface extends EventTarget {
      clientWidth = 1200;
      clientHeight = 800;
      ownerDocument = doc;
      isConnected = true;
      getBoundingClientRect() { return { left: 0, top: 0, width: 1200, height: 800 }; }
      closest() { return null; }
      setPointerCapture() {}
    }
    const surfaceEl = new Surface();
    const globals = {
      window: win,
      document: doc,
      Element: Surface,
      ResizeObserver: class { observe() {} disconnect() {} },
      IS_REACT_ACT_ENVIRONMENT: true,
    };
    const previous = Object.getOwnPropertyDescriptors(globalThis);
    Object.assign(globalThis, globals);
    const root = createRoot(Object.assign(new EventTarget(), { nodeType: 11, ownerDocument: doc }) as unknown as DocumentFragment);
    t.after(async () => {
      await act(async () => root.unmount());
      for (const key of Object.keys(globals)) {
        if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
        else Reflect.deleteProperty(globalThis, key);
      }
    });

    const events: string[] = [];
    let hook!: ReturnType<typeof useFieldImageViewerGesture>;
    function Probe() {
      // Portrait 600x1000 in 1200x800 => image occupies x=[360, 840], blank left x=[0, 360), blank right x=(840, 1200].
      hook = useFieldImageViewerGesture({
        open: true,
        imageKey: 'img-1',
        imageSize: { width: 600, height: 1000 },
        onTap: () => events.push('image-tap'),
        onBackdropTap: () => events.push('backdrop-close'),
        onPrevious: () => events.push('prev'),
        onNext: () => events.push('next'),
        onDismiss: () => events.push('dismiss'),
      });
      hook.surfaceRef.current = surfaceEl;
      return null;
    }

    await act(async () => root.render(createElement(Probe)));

    const ptr = (x: number, y: number, timeStamp: number, target: unknown = surfaceEl) => ({
      target,
      currentTarget: surfaceEl,
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      clientX: x,
      clientY: y,
      timeStamp,
      preventDefault() {},
    }) as unknown as PointerEvent<HTMLDivElement>;

    // 1. Light click on blank left margin (x=100, y=400) => triggers backdrop-close immediately.
    await act(async () => {
      hook.surfaceHandlers.onPointerDown(ptr(100, 400, 100));
      hook.surfaceHandlers.onPointerUp(ptr(102, 401, 140));
    });
    assert.deepEqual(events.splice(0), ['backdrop-close'], 'Blank backdrop click must close viewer');

    // 2. Drag starting on blank margin (moves 24px, not enough for swipe dismiss) => MUST NOT close.
    await act(async () => {
      hook.surfaceHandlers.onPointerDown(ptr(100, 400, 300));
      hook.surfaceHandlers.onPointerMove(ptr(124, 400, 340));
      hook.surfaceHandlers.onPointerUp(ptr(124, 400, 380));
    });
    assert.deepEqual(events, [], 'Drag on blank area must NOT trigger backdrop close');

    // 3. Drag out 25px and return back to start (x=100) => phase is already 'pan', MUST NOT close.
    await act(async () => {
      hook.surfaceHandlers.onPointerDown(ptr(100, 400, 500));
      hook.surfaceHandlers.onPointerMove(ptr(125, 400, 530));
      hook.surfaceHandlers.onPointerMove(ptr(100, 400, 560));
      hook.surfaceHandlers.onPointerUp(ptr(100, 400, 590));
    });
    assert.deepEqual(events, [], 'Out-and-back drag must NOT trigger backdrop close');

    // 4. Tap ON the image body (x=600, y=400) => toggles chrome ('image-tap'), NOT backdrop-close.
    await act(async () => {
      hook.surfaceHandlers.onPointerDown(ptr(600, 400, 700));
      hook.surfaceHandlers.onPointerUp(ptr(600, 400, 720));
    });
    await new Promise(resolve => setTimeout(resolve, 330));
    assert.deepEqual(events.splice(0), ['image-tap'], 'Tap on image body must toggle chrome, not close');

    // 5. Click starting inside toolbar/menu interactive element => MUST NOT close.
    const menuEl = Object.assign(new Surface(), {
      closest(sel: string) { return sel.includes('[role="menu"]') || sel.includes('.field-image-viewer__toolbar') ? this : null; },
    });
    await act(async () => {
      hook.surfaceHandlers.onPointerDown(ptr(100, 20, 1200, menuEl));
      hook.surfaceHandlers.onPointerUp(ptr(100, 20, 1220, menuEl));
    });
    assert.deepEqual(events, [], 'Click on toolbar/menu must NOT close viewer');
  });
});

test('P0-A: clipboard image/URL helpers convert non-PNG blobs to image/png and clamp context menu', async () => {
  const clipboardLib = await import('../src/lib/field-image-clipboard.ts' as string) as {
    clampImageContextMenuPosition: (
      point: { x: number; y: number },
      menu: { width: number; height: number },
      viewport: { width: number; height: number },
      margin?: number,
    ) => { x: number; y: number };
    resolveCopyableFieldImageUrl: (candidates: { directUrl?: string; displayUrl?: string; entryUrl?: string }) => string | undefined;
    copyFieldImageToClipboard: (options: {
      blob?: Blob;
      convertToPng?: (blob: Blob) => Promise<Blob>;
      capturePng?: () => Promise<Blob | null>;
      clipboard?: { write?: (items: unknown[]) => Promise<void> };
      createClipboardItem?: (data: Record<string, Blob>) => unknown;
    }) => Promise<{ ok: boolean; reason?: string }>;
    copyFieldImageUrlToClipboard: (
      url: string | undefined,
      clipboard?: { writeText?: (text: string) => Promise<void> },
    ) => Promise<{ ok: boolean; reason?: string }>;
  };

  // Context menu clamping near bottom-right and top-left edges
  assert.deepEqual(
    clipboardLib.clampImageContextMenuPosition({ x: 1180, y: 780 }, { width: 184, height: 132 }, { width: 1200, height: 800 }, 10),
    { x: 1006, y: 658 },
  );
  assert.deepEqual(
    clipboardLib.clampImageContextMenuPosition({ x: 2, y: 4 }, { width: 184, height: 132 }, { width: 1200, height: 800 }, 10),
    { x: 10, y: 10 },
  );

  // URL resolution skips local placeholder protocol and prefers direct HTTPS URL over ephemeral blob: URL
  assert.equal(
    clipboardLib.resolveCopyableFieldImageUrl({
      directUrl: 'https://cdn.example.test/signed/pic.jpg',
      displayUrl: 'blob:https://s.bbeday.cc/uuid-1',
      entryUrl: 'sokubuy-local://entry-1',
    }),
    'https://cdn.example.test/signed/pic.jpg',
  );
  assert.equal(
    clipboardLib.resolveCopyableFieldImageUrl({ entryUrl: 'sokubuy-local://entry-1' }),
    undefined,
  );

  // PNG blob writes directly without conversion
  const written: unknown[] = [];
  let convertCalls = 0;
  const pngBlob = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' });
  const resPng = await clipboardLib.copyFieldImageToClipboard({
    blob: pngBlob,
    convertToPng: async () => { convertCalls++; return pngBlob; },
    clipboard: { write: async items => { written.push(...items); } },
    createClipboardItem: data => data,
  });
  assert.equal(resPng.ok, true);
  assert.equal(convertCalls, 0);
  assert.equal((written[0] as Record<string, Blob>)['image/png'], pngBlob);

  // JPEG blob converts to image/png before writing ClipboardItem
  const jpgBlob = new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' });
  const convertedPng = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d])], { type: 'image/png' });
  const writtenJpg: unknown[] = [];
  const resJpg = await clipboardLib.copyFieldImageToClipboard({
    blob: jpgBlob,
    convertToPng: async input => {
      assert.equal(input, jpgBlob);
      convertCalls++;
      return convertedPng;
    },
    clipboard: { write: async items => { writtenJpg.push(...items); } },
    createClipboardItem: data => data,
  });
  assert.equal(resJpg.ok, true);
  assert.equal(convertCalls, 1);
  assert.equal((writtenJpg[0] as Record<string, Blob>)['image/png'], convertedPng);

  // URL copy writes text cleanly
  const copiedTexts: string[] = [];
  const urlRes = await clipboardLib.copyFieldImageUrlToClipboard('https://cdn.example.test/img.png', {
    writeText: async text => { copiedTexts.push(text); },
  });
  assert.equal(urlRes.ok, true);
  assert.deepEqual(copiedTexts, ['https://cdn.example.test/img.png']);
});

// ============================================================================
// P0-B: Zoom-Adaptive Map LOD (no empty grey masks over background, crisp priority LOD)
// ============================================================================

function buildDenseMap(cols = 50, rows = 53): EventMapSnapshot {
  const numbering = { format: 'hyphenated', numberWidth: 2 } as const;
  return {
    id: 'lod-map',
    eventId: 'ev-1',
    hallId: 'hall-1',
    name: '东456大馆',
    templateId: 'tpl-1',
    templateVersionId: 'ver-1',
    createdAt: '2026-12-15T00:00:00Z',
    numbering,
    labelStyle: { ...defaultMapLabelStyle, mode: 'split' },
    units: generateBoothUnits(Array.from({ length: cols * rows }, (_, i) => {
      const row = Math.floor(i / cols);
      const col = i % cols;
      return {
        id: 'cell-' + i,
        prefix: String.fromCharCode(65 + Math.floor(row / 26), 65 + (row % 26)),
        number: col + 1,
        split: 'double',
        splitDirection: 'vertical',
        geometry: { x: (col + 0.05) / cols, y: (row + 0.05) / rows, width: 0.9 / cols, height: 0.9 / rows },
      };
    }), numbering),
  };
}

test('P0-B: visibleFieldMapBooths suppresses empty grey masks at low zoom when background exists, preserves high-zoom & no-background fallback', () => {
  const dense = buildDenseMap(50, 53); // 5,300 units, each half-booth is ~9x17 canvas units on 1000x1000
  const canvas = { width: 1000, height: 1000 };
  const overview = { minX: 0, minY: 0, maxX: 1000, maxY: 1000 };
  const activeSet = new Set([dense.units[0].code, dense.units[2500].code, dense.units[5299].code]);
  const partition = partitionFieldMapBooths({
    units: dense.units,
    published: true,
    isActive: code => activeSet.has(code),
  });
  const emptyJoined = new Map();
  const visibleWithOpts = visibleFieldMapBooths as unknown as (
    units: typeof dense.units,
    part: typeof partition,
    joined: typeof emptyJoined,
    size: typeof canvas,
    vp: typeof overview | undefined,
    scale: number,
    options?: { hasBackground?: boolean },
  ) => readonly (typeof dense.units)[number][];

  // 1. With valid background at low/half-hall zoom (scale = 0.12, 0.5, 1.0 => cell <= 9px < readable threshold):
  //    MUST emit ONLY the 3 active units (0 empty grey blocks, no 33x33 checkerboard!).
  for (const scale of [0.12, 0.5, 1.0]) {
    const result = visibleWithOpts(dense.units, partition, emptyJoined, canvas, overview, scale, { hasBackground: true });
    assert.deepEqual(
      result.map(u => u.code),
      [...activeSet],
      `At scale=${scale} with background, empty booths must not occlude native floorplan numbers`,
    );
  }

  // 2. With valid background at high zoom (scale = 6, tight viewport covering top-left):
  //    Each half-booth is ~54x102px (readable) => empty booths in viewport ARE rendered normally.
  const closeVp = { minX: 0, minY: 0, maxX: 100, maxY: 100 };
  const closeResult = visibleWithOpts(dense.units, partition, emptyJoined, canvas, closeVp, 6, { hasBackground: true });
  assert.ok(closeResult.length > activeSet.size, 'High zoom with background must render readable empty booths in viewport');
  assert.ok(closeResult.length <= MAX_VISIBLE_EMPTY_BOOTHS + activeSet.size);

  // 3. Without background (fallback): scale = 1.0 still outputs sampled overview geometry (> activeSet.size).
  const noBgOverview = visibleWithOpts(dense.units, partition, emptyJoined, canvas, overview, 1.0, { hasBackground: false });
  assert.ok(noBgOverview.length > activeSet.size && noBgOverview.length <= MAX_VISIBLE_EMPTY_BOOTHS + activeSet.size);

  // 4. Non-sparse small map with valid background at tiny zoom also suppresses unreadable empty booths.
  const smallMap = { ...dense, units: dense.units.slice(0, 40) };
  const smallActive = new Set([smallMap.units[0].code]);
  const smallPart = partitionFieldMapBooths({
    units: smallMap.units,
    published: true,
    isActive: code => smallActive.has(code),
  });
  assert.equal(smallPart.sparse, false);
  const smallLow = visibleWithOpts(smallMap.units, smallPart, emptyJoined, canvas, overview, 0.5, { hasBackground: true });
  assert.deepEqual(smallLow.map(u => u.code), [smallMap.units[0].code]);
});

test('P0-B: priority booth labels and FieldMapCanvas switch cleanly between outline LOD and crisp readable halo', async () => {
  const minPriorityReadablePx = (labelCulling as Record<string, unknown>).MIN_READABLE_PRIORITY_LABEL_PX as number | undefined;
  const computeStrokeWidth = (labelCulling as Record<string, unknown>).computeBoothLabelStrokeWidth as
    | ((fontSize: number, pixelsPerUnit: number) => number)
    | undefined;
  assert.equal(typeof minPriorityReadablePx, 'number', 'MIN_READABLE_PRIORITY_LABEL_PX must be exported');
  assert.ok(minPriorityReadablePx! >= 5.5 && minPriorityReadablePx! <= 10);
  assert.equal(typeof computeStrokeWidth, 'function', 'computeBoothLabelStrokeWidth must be exported');

  // Adaptive SVG stroke width never balloons past font size on tiny-unit dense maps
  const denseFontSize = 2.0;
  const crispHighStroke = computeStrokeWidth!(denseFontSize, 6.0);
  assert.ok(crispHighStroke > 0 && crispHighStroke <= denseFontSize * 0.35, `Expected crisp proportional stroke, got ${crispHighStroke}`);

  // selectVisibleBoothLabels hides unreadable priority labels when minPriorityReadablePx is supplied
  const dense = buildDenseMap(50, 53);
  const canvas = { width: 1000, height: 1000 };
  const layout = layoutMapBoothLabels(dense.units, dense.numbering, canvas, dense.labelStyle!);
  const allLabels = layout.fixed.concat(layout.auto.flatMap(pair => [pair.merged]));
  const priorityCodes = new Set([dense.units[0].code, dense.units[2500].code]);
  const overview = { minX: 0, minY: 0, maxX: 1000, maxY: 1000 };

  const hiddenPriority = (selectVisibleBoothLabels as unknown as (
    labels: typeof allLabels,
    opts: Record<string, unknown>,
  ) => typeof allLabels)(allLabels, {
    viewportBounds: overview,
    pixelsPerUnit: 0.4,
    priorityCodes,
    minPriorityReadablePx,
  });
  assert.equal(hiddenPriority.length, 0, 'Sub-threshold priority labels must hide at low zoom instead of turning into white blobs');

  const visiblePriority = (selectVisibleBoothLabels as unknown as (
    labels: typeof allLabels,
    opts: Record<string, unknown>,
  ) => typeof allLabels)(allLabels, {
    viewportBounds: overview,
    pixelsPerUnit: 8,
    priorityCodes,
    minPriorityReadablePx,
  });
  assert.ok(visiblePriority.some(label => priorityCodes.has(label.code)), 'Readable zoomed-in priority labels must render');

  // Full SSR check on FieldMapCanvas with valid background image
  await withViteModules(async ssrLoad => {
    const { default: FieldMapCanvas } = await ssrLoad('/src/components/FieldMapCanvas.tsx') as typeof import('../src/components/FieldMapCanvas.tsx');
    const bg = { url: 'https://example.test/comiket-east.png', width: 4000, height: 4000, opacity: 1 };
    const taskCode = dense.units[0].code;

    // Low zoom with background: only task booth rendered, in hollow outline LOD mode, with zero white-blob labels.
    const lowZoomSvg = renderToStaticMarkup(createElement(FieldMapCanvas, {
      map: dense,
      published: true,
      managed: false,
      background: bg,
      zoom: 0.5,
      labelScale: 0.5,
      viewportBounds: overview,
      tone: () => 'empty',
      requestCount: code => code === taskCode ? 1 : 0,
      highlight: code => code === taskCode ? '#2563eb99' : undefined,
      open() {},
    }));
    const lowBooths = Array.from(lowZoomSvg.matchAll(/<g [^>]*?data-field-booth="([^"]+)"[^>]*>/g), m => m[1]);
    assert.deepEqual(lowBooths, [taskCode], 'Low-zoom canvas with background must render only active booth, zero empty grey masks');
    assert.match(lowZoomSvg, /data-field-lod="outline"/, 'Low-zoom active booth must switch to hollow outline LOD');
    const lowTexts = Array.from(lowZoomSvg.matchAll(/<text [^>]*>([^<]+)<\/text>/g), m => m[1]);
    assert.equal(lowTexts.length, 0, 'Low-zoom canvas with background must hide sub-pixel white-halo text');

    // High zoom with background: readable empty booths and active booth label both appear, no outline LOD.
    const closeVp = { minX: 0, minY: 0, maxX: 80, maxY: 80 };
    const highZoomSvg = renderToStaticMarkup(createElement(FieldMapCanvas, {
      map: dense,
      published: true,
      managed: false,
      background: bg,
      zoom: 12,
      labelScale: 12,
      viewportBounds: closeVp,
      tone: () => 'empty',
      requestCount: code => code === taskCode ? 1 : 0,
      highlight: code => code === taskCode ? '#2563eb99' : undefined,
      open() {},
    }));
    const highBooths = Array.from(highZoomSvg.matchAll(/<g [^>]*?data-field-booth="([^"]+)"[^>]*>/g), m => m[1]);
    assert.ok(highBooths.length > 1, 'High zoom must render readable empty booths alongside active booth');
    assert.doesNotMatch(highZoomSvg, /data-field-lod="outline"/, 'High zoom must exit outline LOD');
    assert.ok(highZoomSvg.includes(`>${taskCode}</text>`), 'High zoom must render crisp readable booth label');
  });
});

// ============================================================================
// P0-C: Smart Route Transition Camera & Current Segment Highlighting
// ============================================================================

test('P0-C: frameRouteTransitionCamera handles in-viewport focus, out-of-viewport pair framing, and ultra-far floor clamping', () => {
  const frameRouteTransitionCamera = (mapCamera as Record<string, unknown>).frameRouteTransitionCamera as
    | ((options: {
        camera: mapCamera.FieldMapCamera;
        from: mapCamera.FieldMapPoint;
        to: mapCamera.FieldMapPoint;
        canvas: { width: number; height: number };
        viewport: { width: number; height: number };
        anchor: mapCamera.FieldMapPoint;
        minScale: number;
        maxScale: number;
        defaultScale?: number;
        minFramingScale?: number;
      }) => { mode: 'focus' | 'frame-pair' | 'clamped'; camera: mapCamera.FieldMapCamera })
    | undefined;
  assert.equal(typeof frameRouteTransitionCamera, 'function', 'frameRouteTransitionCamera must be exported');

  const viewport = { width: 390, height: 760 };
  const canvas = { width: 1000, height: 750 };
  const coveredHeight = 320; // Open middle drawer
  const anchor = fieldMapAnchor(viewport, coveredHeight); // x=195, y=220, visible height=440
  const visibleHeight = anchor.y * 2;
  const project = (cam: mapCamera.FieldMapCamera, norm: mapCamera.FieldMapPoint) => ({
    x: cam.x + norm.x * canvas.width * cam.scale,
    y: cam.y + norm.y * canvas.height * cam.scale,
  });

  // Scenario 1: Both from & to are inside the current viewport safe margin => smooth focus on `to` at unchanged scale.
  const from1 = { x: 0.45, y: 0.45 };
  const to1 = { x: 0.52, y: 0.48 };
  const cam1 = positionFieldMap(1.0, anchor, { x: from1.x * canvas.width, y: from1.y * canvas.height });
  const res1 = frameRouteTransitionCamera!({
    camera: cam1,
    from: from1,
    to: to1,
    canvas,
    viewport,
    anchor,
    minScale: 0.05,
    maxScale: 24,
    defaultScale: 0.39,
  });
  assert.equal(res1.mode, 'focus');
  assert.equal(res1.camera.scale, cam1.scale, 'In-viewport transition must preserve current zoom');
  assert.deepEqual(res1.camera, positionFieldMap(cam1.scale, anchor, { x: to1.x * canvas.width, y: to1.y * canvas.height }));

  // Scenario 2: `to` is outside the current viewport (moderate jump) => zooms out & pans so BOTH `from` and `to` fit in safe bounds above drawer.
  const from2 = { x: 0.25, y: 0.35 };
  const to2 = { x: 0.65, y: 0.55 };
  const cam2 = positionFieldMap(1.2, anchor, { x: from2.x * canvas.width, y: from2.y * canvas.height });
  const res2 = frameRouteTransitionCamera!({
    camera: cam2,
    from: from2,
    to: to2,
    canvas,
    viewport,
    anchor,
    minScale: 0.05,
    maxScale: 24,
    defaultScale: 0.39,
    minFramingScale: 0.4,
  });
  assert.equal(res2.mode, 'frame-pair');
  assert.ok(res2.camera.scale < cam2.scale && res2.camera.scale >= 0.4, `Expected adaptive zoom-out above floor, got ${res2.camera.scale}`);
  const screenFrom2 = project(res2.camera, from2);
  const screenTo2 = project(res2.camera, to2);
  for (const [label, pt] of [['from', screenFrom2], ['to', screenTo2]] as const) {
    assert.ok(pt.x >= 20 && pt.x <= viewport.width - 20, `${label}.x=${pt.x} must be inside viewport safe width`);
    assert.ok(pt.y >= 20 && pt.y <= visibleHeight - 20, `${label}.y=${pt.y} must be inside uncovered height above drawer (${visibleHeight})`);
  }

  // Scenario 3: Extreme opposite-corner cross-hall jump => clamps at minFramingScale floor and keeps new target `to` visible inside safe area.
  const from3 = { x: 0.04, y: 0.05 };
  const to3 = { x: 0.96, y: 0.95 };
  const cam3 = positionFieldMap(3.0, anchor, { x: from3.x * canvas.width, y: from3.y * canvas.height });
  const floorScale = 1.05;
  const res3 = frameRouteTransitionCamera!({
    camera: cam3,
    from: from3,
    to: to3,
    canvas,
    viewport,
    anchor,
    minScale: 0.05,
    maxScale: 24,
    defaultScale: 0.39,
    minFramingScale: floorScale,
  });
  assert.equal(res3.mode, 'clamped');
  assert.ok(Math.abs(res3.camera.scale - floorScale) < 1e-6, `Ultra-far jump must respect floor ${floorScale}, got ${res3.camera.scale}`);
  const screenTo3 = project(res3.camera, to3);
  assert.ok(screenTo3.x >= 20 && screenTo3.x <= viewport.width - 20, `Clamped target x=${screenTo3.x} must stay visible`);
  assert.ok(screenTo3.y >= 20 && screenTo3.y <= visibleHeight - 20, `Clamped target y=${screenTo3.y} must stay visible above drawer`);
});

test('P0-C: highlightCurrentSegment & currentSegmentOpacity defaults, overrides, local persistence, cloud whitelist safety & SVG rendering', async () => {
  const fieldRouteCurrentSegmentSetting = (routeArrowStyle as Record<string, unknown>).fieldRouteCurrentSegmentSetting as
    | ((style: routeArrowStyle.FieldRouteArrowStyle) => { highlight: boolean; opacity: number })
    | undefined;
  const resolveFieldRouteSegmentOpacities = (routeArrowStyle as Record<string, unknown>).resolveFieldRouteSegmentOpacities as
    | ((style: routeArrowStyle.FieldRouteArrowStyle, hasCurrentSegment: boolean) => {
        activeHighlight: boolean;
        currentOpacity: number;
        otherOpacity: number;
      })
    | undefined;
  assert.equal(typeof fieldRouteCurrentSegmentSetting, 'function', 'fieldRouteCurrentSegmentSetting must be exported');
  assert.equal(typeof resolveFieldRouteSegmentOpacities, 'function', 'resolveFieldRouteSegmentOpacities must be exported');

  // 1. Legacy objects without new fields default to highlight=true, opacity=100 and stay sparsely omitted.
  const legacy = parseFieldRouteArrowStyle({ color: '#2563eb', opacity: 40, width: 2 });
  assert.deepEqual(fieldRouteCurrentSegmentSetting!(legacy), { highlight: true, opacity: 100 });
  assert.equal('highlightCurrentSegment' in legacy, false);
  assert.equal('currentSegmentOpacity' in legacy, false);

  // 2. Non-default values parse, clamp [10, 100], round-trip, and compare accurately.
  const custom = parseFieldRouteArrowStyle({
    ...legacy,
    highlightCurrentSegment: false,
    currentSegmentOpacity: 65,
  }) as routeArrowStyle.FieldRouteArrowStyle & { highlightCurrentSegment?: boolean; currentSegmentOpacity?: number };
  assert.deepEqual(fieldRouteCurrentSegmentSetting!(custom), { highlight: false, opacity: 65 });
  assert.equal(custom.highlightCurrentSegment, false);
  assert.equal(custom.currentSegmentOpacity, 65);
  assert.equal(isFieldRouteArrowStyleEqual(legacy, custom), false);

  const clampedLow = parseFieldRouteArrowStyle({ currentSegmentOpacity: 2 });
  assert.deepEqual(fieldRouteCurrentSegmentSetting!(clampedLow), { highlight: true, opacity: 10 });
  const clampedHigh = parseFieldRouteArrowStyle({ currentSegmentOpacity: 250 });
  assert.deepEqual(fieldRouteCurrentSegmentSetting!(clampedHigh), { highlight: true, opacity: 100 });
  assert.equal('currentSegmentOpacity' in clampedHigh, false);

  // 3. Per-route styleOverride merges & prunes cleanly.
  const override = updateFieldRouteArrowStyleOverride(
    defaultFieldRouteArrowStyle,
    undefined,
    { highlightCurrentSegment: false, currentSegmentOpacity: 75 } as Partial<routeArrowStyle.FieldRouteArrowStyle>,
  );
  assert.deepEqual(override, { highlightCurrentSegment: false, currentSegmentOpacity: 75 });
  const resolved = resolveFieldRouteArrowStyle(defaultFieldRouteArrowStyle, override);
  assert.deepEqual(fieldRouteCurrentSegmentSetting!(resolved), { highlight: false, opacity: 75 });
  const parsedOverride = parseFieldRouteArrowStyleOverride({ highlightCurrentSegment: true, currentSegmentOpacity: 5 });
  assert.deepEqual(parsedOverride, { highlightCurrentSegment: true, currentSegmentOpacity: 10 });

  // 4. Local route library persists per-route segment highlight fields cleanly.
  const keys = fieldRouteLibraryKeys({ teamId: 't1', eventId: 'e1', userId: 'u1', eventDay: '2026-12-15' });
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
  };
  const maps = new Set(['east']);
  const stops = [
    { mapId: 'east', boothId: 'b1', boothCode: 'A-01', visited: false },
    { mapId: 'east', boothId: 'b2', boothCode: 'A-02', visited: false },
  ];
  assert.equal(commitSavedFieldRoute(storage, keys, maps, { id: 'r1', name: '冲刺线', mapId: 'east', stops }), true);
  assert.equal(
    patchStoredFieldRouteStyleOverride(
      storage,
      keys,
      maps,
      'r1',
      defaultFieldRouteArrowStyle,
      { highlightCurrentSegment: false, currentSegmentOpacity: 80 } as Partial<routeArrowStyle.FieldRouteArrowStyle>,
    ),
    true,
  );
  const reloaded = readFieldRouteLibrary(storage, keys, maps);
  assert.deepEqual(reloaded.routes[0].styleOverride, { highlightCurrentSegment: false, currentSegmentOpacity: 80 });

  // 5. Cloud payload serialization remains compatible with hosted private.valid_field_route_style 13-key whitelist.
  const hostedWhitelist = new Set([
    'color', 'opacity', 'width', 'pattern', 'arrowHead', 'startCap', 'startCapSize',
    'startOffset', 'endOffset', 'startCapColor', 'arrowHeadColor',
    'collinearCurveDirection', 'collinearCurveAmount',
  ]);
  const cloudPayload = serializeFieldRouteArrowStyle(custom) as Record<string, unknown>;
  for (const key of Object.keys(cloudPayload)) {
    assert.ok(hostedWhitelist.has(key), `Cloud payload key "${key}" violates hosted DB whitelist`);
  }

  // 6. Opacity resolution math: current segment highlighted at currentSegmentOpacity, non-current dimmed below both base & current.
  const defaultActive = resolveFieldRouteSegmentOpacities!(defaultFieldRouteArrowStyle, true);
  assert.equal(defaultActive.activeHighlight, true);
  assert.equal(defaultActive.currentOpacity, 1);
  assert.ok(defaultActive.otherOpacity > 0 && defaultActive.otherOpacity < 0.4, `Expected dimmed otherOpacity < 0.4, got ${defaultActive.otherOpacity}`);

  const fullBaseActive = resolveFieldRouteSegmentOpacities!({ ...defaultFieldRouteArrowStyle, opacity: 100 }, true);
  assert.equal(fullBaseActive.currentOpacity, 1);
  assert.ok(fullBaseActive.otherOpacity <= 0.55, `Even when base opacity=100, non-current legs must be clearly dimmed, got ${fullBaseActive.otherOpacity}`);

  const disabledHighlight = resolveFieldRouteSegmentOpacities!(custom, true);
  assert.equal(disabledHighlight.activeHighlight, false);
  assert.equal(disabledHighlight.currentOpacity, 0.4);
  assert.equal(disabledHighlight.otherOpacity, 0.4);

  // 7. SVG rendering in FieldMapCanvas & settings controls in FieldRouteArrowSettings
  const units = generateBoothUnits([
    { id: 'a1', prefix: 'A', number: 1, split: 'single', geometry: { x: 0.1, y: 0.2, width: 0.12, height: 0.16 } },
    { id: 'a2', prefix: 'A', number: 2, split: 'single', geometry: { x: 0.45, y: 0.2, width: 0.12, height: 0.16 } },
    { id: 'a3', prefix: 'A', number: 3, split: 'single', geometry: { x: 0.8, y: 0.6, width: 0.12, height: 0.16 } },
  ], { format: 'hyphenated', numberWidth: 2 });
  const map: EventMapSnapshot = {
    id: 'route-map',
    eventId: 'ev-1',
    hallId: 'hall-1',
    templateId: 'tpl-1',
    templateVersionId: 'ver-1',
    name: '东1厅',
    createdAt: '2026-12-15T00:00:00Z',
    numbering: { format: 'hyphenated', numberWidth: 2 },
    units,
  };

  await withViteModules(async ssrLoad => {
    const { default: FieldMapCanvas } = await ssrLoad('/src/components/FieldMapCanvas.tsx') as typeof import('../src/components/FieldMapCanvas.tsx');
    const { FieldRouteArrowStyleEditor } = await ssrLoad('/src/components/FieldRouteArrowSettings.tsx') as typeof import('../src/components/FieldRouteArrowSettings.tsx');

    // Highlight enabled (default): at stop 1, incoming segment 0 (A-01 -> A-02) is current (opacity 1),
    // segment 1 is dimmed (< 0.4), current painted after dimmed.
    const highlightedSvg = renderToStaticMarkup(createElement(FieldMapCanvas, {
      map,
      zoom: 1,
      labelScale: 1,
      published: true,
      tone: () => 'empty',
      requestCount: () => 0,
      open() {},
      route: {
        stops: [{ boothCode: 'A-01' }, { boothCode: 'A-02' }, { boothCode: 'A-03' }],
        currentIndex: 1,
        arrowStyle: defaultFieldRouteArrowStyle,
      },
    }));
    const seg0Tag = highlightedSvg.match(/<g[^>]*data-field-route-segment="0"[^>]*>/)?.[0] ?? '';
    const seg1Tag = highlightedSvg.match(/<g[^>]*data-field-route-segment="1"[^>]*>/)?.[0] ?? '';
    assert.match(seg0Tag, /data-field-route-segment-state="current"/);
    assert.match(seg0Tag, /opacity="1"/);
    assert.match(seg1Tag, /data-field-route-segment-state="dimmed"/);
    const seg1Opacity = Number(seg1Tag.match(/opacity="([^"]+)"/)?.[1]);
    assert.ok(Number.isFinite(seg1Opacity) && seg1Opacity > 0 && seg1Opacity < 0.4, `Expected dimmed seg1 opacity < 0.4, got ${seg1Opacity}`);
    assert.ok(
      highlightedSvg.indexOf('data-field-route-segment="1"') < highlightedSvg.indexOf('data-field-route-segment="0"'),
      'Highlighted current segment must render on top of dimmed segments',
    );

    // Custom currentSegmentOpacity: 70 => incoming segment 0 renders with opacity 0.7 at stop 1
    const customOpacitySvg = renderToStaticMarkup(createElement(FieldMapCanvas, {
      map,
      zoom: 1,
      labelScale: 1,
      published: true,
      tone: () => 'empty',
      requestCount: () => 0,
      open() {},
      route: {
        stops: [{ boothCode: 'A-01' }, { boothCode: 'A-02' }, { boothCode: 'A-03' }],
        currentIndex: 1,
        arrowStyle: parseFieldRouteArrowStyle({ ...defaultFieldRouteArrowStyle, currentSegmentOpacity: 70 }),
      },
    }));
    const customSeg0Tag = customOpacitySvg.match(/<g[^>]*data-field-route-segment="0"[^>]*>/)?.[0] ?? '';
    assert.match(customSeg0Tag, /opacity="0\.7"/);

    // Disabled highlightCurrentSegment: false => no dimmed state
    const offSvg = renderToStaticMarkup(createElement(FieldMapCanvas, {
      map,
      zoom: 1,
      labelScale: 1,
      published: true,
      tone: () => 'empty',
      requestCount: () => 0,
      open() {},
      route: {
        stops: [{ boothCode: 'A-01' }, { boothCode: 'A-02' }, { boothCode: 'A-03' }],
        currentIndex: 1,
        arrowStyle: custom,
      },
    }));
    assert.doesNotMatch(offSvg, /data-field-route-segment-state="dimmed"/);
    assert.doesNotMatch(offSvg, /data-field-route-segment-state="current"/);

    // Editor renders current-segment group with slider 10-100 and collapses with inert when off
    const editorOn = renderToStaticMarkup(createElement(FieldRouteArrowStyleEditor, {
      value: defaultFieldRouteArrowStyle,
      onChange() {},
    }));
    assert.match(editorOn, /data-group="current-segment"/);
    const sliderTag = editorOn.match(/<input[^>]*aria-label="当前路段不透明度"[^>]*>/)?.[0] ?? '';
    assert.match(sliderTag, /min="10"/);
    assert.match(sliderTag, /max="100"/);
    assert.match(sliderTag, /value="100"/);

    const editorOff = renderToStaticMarkup(createElement(FieldRouteArrowStyleEditor, {
      value: custom,
      onChange() {},
    }));
    assert.match(editorOff, /data-group="current-segment"[\s\S]*?data-collapsed="true"[^>]*aria-hidden="true"[^>]*inert=""/);
  });
});

test('P2 review regressions: small map background hides tiny labels, 0% background opacity restores empty booths, and native ClipboardItem keeps sync user activation', async () => {
  // 1. Native ClipboardItem receives a Promise<Blob> synchronously before JPEG->PNG conversion settles (Safari/WebKit activation guard).
  const clipboardLib = await import('../src/lib/field-image-clipboard.ts');
  const prevClipboardItem = (globalThis as { ClipboardItem?: unknown }).ClipboardItem;
  let constructedSync = false;
  let receivedPromise: Promise<Blob> | undefined;
  let writeCalledBeforeConvertDone = false;
  let resolveConvert!: (blob: Blob) => void;
  const converted = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' });
  class MockClipboardItem {
    items: Record<string, Blob | Promise<Blob>>;
    constructor(items: Record<string, Blob | Promise<Blob>>) {
      constructedSync = true;
      this.items = items;
      receivedPromise = items['image/png'] as Promise<Blob>;
    }
  }
  Object.defineProperty(globalThis, 'ClipboardItem', { configurable: true, writable: true, value: MockClipboardItem });
  try {
    let convertFinished = false;
    const jpg = new Blob([new Uint8Array([0xff, 0xd8])], { type: 'image/jpeg' });
    const copyPromise = clipboardLib.copyFieldImageToClipboard({
      blob: jpg,
      convertToPng: () => new Promise<Blob>(resolve => {
        resolveConvert = blob => { convertFinished = true; resolve(blob); };
      }),
      clipboard: {
        write: async items => {
          writeCalledBeforeConvertDone = !convertFinished;
          assert.equal(items.length, 1);
          const resolved = await (items[0] as MockClipboardItem).items['image/png'];
          assert.equal(resolved, converted);
        },
      },
    });
    assert.equal(constructedSync, true, 'ClipboardItem must be constructed synchronously on native path');
    assert.ok(receivedPromise instanceof Promise, 'Non-PNG native ClipboardItem must carry Promise<Blob>');
    assert.equal(writeCalledBeforeConvertDone, true, 'clipboard.write must be invoked synchronously before async conversion completes');
    resolveConvert(converted);
    assert.deepEqual(await copyPromise, { ok: true });
  } finally {
    if (prevClipboardItem !== undefined) {
      Object.defineProperty(globalThis, 'ClipboardItem', { configurable: true, writable: true, value: prevClipboardItem });
    } else {
      Reflect.deleteProperty(globalThis, 'ClipboardItem');
    }
  }

  // 2. Small map (<= 200 units) with background hides sub-7px labels at low zoom, AND 0% background opacity restores empty booths.
  const dense = buildDenseMap(50, 53);
  const smallMap: EventMapSnapshot = { ...dense, units: dense.units.slice(0, 40) };
  const taskCode = smallMap.units[0].code;
  const overview = { minX: 0, minY: 0, maxX: 1000, maxY: 1000 };
  const bg = { url: 'https://example.test/small-hall.png', width: 4000, height: 4000, opacity: 1 };

  await withViteModules(async ssrLoad => {
    const { default: FieldMapCanvas } = await ssrLoad('/src/components/FieldMapCanvas.tsx') as typeof import('../src/components/FieldMapCanvas.tsx');

    // Small map with visible background at low zoom: only active booth in outline LOD, zero sub-7px text labels.
    const smallLowSvg = renderToStaticMarkup(createElement(FieldMapCanvas, {
      map: smallMap,
      published: true,
      managed: false,
      background: bg,
      backgroundOpacity: 1,
      zoom: 0.5,
      labelScale: 0.5,
      viewportBounds: overview,
      tone: () => 'empty',
      requestCount: code => code === taskCode ? 1 : 0,
      highlight: code => code === taskCode ? '#2563eb99' : undefined,
      open() {},
    }));
    const smallLowBooths = Array.from(smallLowSvg.matchAll(/<g [^>]*?data-field-booth="([^"]+)"[^>]*>/g), m => m[1]);
    assert.deepEqual(smallLowBooths, [taskCode]);
    assert.match(smallLowSvg, /data-field-lod="outline"/);
    const smallLowTexts = Array.from(smallLowSvg.matchAll(/<text [^>]*>([^<]+)<\/text>/g), m => m[1]);
    assert.equal(smallLowTexts.length, 0, 'Non-sparse map with background must also hide sub-7px text inside hollow outlines');

    // Same map when user turns floorplan backgroundOpacity to 0%: falls back to rendering empty booths so canvas is not blank.
    const zeroOpacitySvg = renderToStaticMarkup(createElement(FieldMapCanvas, {
      map: smallMap,
      published: true,
      managed: false,
      background: bg,
      backgroundOpacity: 0,
      zoom: 0.5,
      labelScale: 0.5,
      viewportBounds: overview,
      tone: () => 'empty',
      requestCount: code => code === taskCode ? 1 : 0,
      highlight: code => code === taskCode ? '#2563eb99' : undefined,
      open() {},
    }));
    const zeroOpacityBooths = Array.from(zeroOpacitySvg.matchAll(/<g [^>]*?data-field-booth="([^"]+)"[^>]*>/g), m => m[1]);
    assert.ok(zeroOpacityBooths.length > 1, '0% background opacity must restore empty booth geometry fallback');
    assert.doesNotMatch(zeroOpacitySvg, /data-field-lod="outline"/);
  });
});
