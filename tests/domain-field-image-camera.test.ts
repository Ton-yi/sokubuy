import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyEmptyImageViewerSwipe, classifyFieldImageSwipe, dampEmptyImageViewerPull, emptyImageViewerSwipeVelocity,
  fitFieldImage, panFieldImage, reframeFieldImage, toggleFieldImageZoom, zoomFieldImage,
} from '../src/lib/field-image-camera.ts';

const layout = { viewport: { width: 400, height: 600 }, image: { width: 2000, height: 3000 }, pixelRatio: 2 };
const center = { x: 200, y: 300 };

test('image fit is centered and a double zoom retains the touched point', () => {
  const fit = fitFieldImage(layout);
  assert.deepEqual(fit, { ...center, scale: .2, turns: 0 });
  const anchor = { x: 100, y: 200 };
  const zoomed = toggleFieldImageZoom(layout, fit, anchor);
  assert.deepEqual(zoomed, { x: 300, y: 400, scale: .4, turns: 0 });
  assert.deepEqual(toggleFieldImageZoom(layout, zoomed, anchor), fit);
});

test('double tap zooms in below fit and restores fit after rotating a zoomed photo', () => {
  const fit = fitFieldImage(layout);
  const reduced = zoomFieldImage(layout, fit, center, center, .8);
  assert.equal(toggleFieldImageZoom(layout, reduced, center).scale, reduced.scale * 2);
  const rotated = reframeFieldImage(layout, layout, toggleFieldImageZoom(layout, fit, center), true);
  assert.deepEqual(toggleFieldImageZoom(layout, rotated, { x: 100, y: 200 }), fitFieldImage(layout, 1));
});

test('image zoom respects 80 percent of fit and two physical pixels per source pixel', () => {
  const fit = fitFieldImage(layout);
  assert.equal(zoomFieldImage(layout, fit, center, center, 20).scale, 1);
  assert.ok(Math.abs(zoomFieldImage(layout, fit, center, center, .1).scale - .16) < 1e-10);
  const tiny = { ...layout, image: { width: 100, height: 50 } };
  assert.deepEqual(zoomFieldImage(tiny, fitFieldImage(tiny), center, center, 2), fitFieldImage(tiny));
});

test('only drag distance over the image edge can switch images or dismiss', () => {
  const zoomed = zoomFieldImage(layout, fitFieldImage(layout), center, center, 2);
  const drag = { x: -250, y: 0 };
  const panned = panFieldImage(layout, zoomed, drag);
  assert.deepEqual(panned.camera, { x: 0, y: 300, scale: .4, turns: 0 });
  assert.equal(classifyFieldImageSwipe(drag, panned.overflow, 100), null);
  assert.equal(classifyFieldImageSwipe({ x: -100, y: 0 }, panFieldImage(layout, panned.camera, { x: -100, y: 0 }).overflow, 100), 'left');
  assert.equal(classifyFieldImageSwipe({ x: 80, y: 0 }, { x: 80, y: 0 }, 100), 'right');
  assert.equal(classifyFieldImageSwipe({ x: 3, y: 90 }, { x: 0, y: 80 }, 100), 'down');
  assert.equal(classifyFieldImageSwipe({ x: 0, y: -90 }, { x: 0, y: -90 }, 100), 'up');
  assert.equal(classifyFieldImageSwipe({ x: 60, y: 80 }, { x: 60, y: 80 }, 100), null);
  const vertical = { x: 0, y: 310 };
  const bottomEdge = panFieldImage(layout, zoomed, vertical);
  assert.equal(bottomEdge.camera.y, 600);
  assert.equal(classifyFieldImageSwipe(vertical, bottomEdge.overflow, 100), null);
  const beyondEdge = { x: 0, y: 60 };
  assert.equal(classifyFieldImageSwipe(beyondEdge, panFieldImage(layout, bottomEdge.camera, beyondEdge).overflow, 100), 'down');
});

test('rotation and device resizing preserve zoom relative to fit', () => {
  const fit = fitFieldImage(layout);
  assert.deepEqual(reframeFieldImage(layout, layout, fit, true), fitFieldImage(layout, 1));
  let turn = fit;
  for (let i = 0; i < 4; i++) turn = reframeFieldImage(layout, layout, turn, true);
  assert.deepEqual(turn, fit);
  const zoomed = zoomFieldImage(layout, fit, center, center, 2);
  const landscape = { ...layout, viewport: { width: 600, height: 400 } };
  const reframed = reframeFieldImage(layout, landscape, zoomed);
  assert.equal(reframed.scale, fitFieldImage(landscape).scale * 2);
  assert.deepEqual({ x: reframed.x, y: reframed.y }, { x: 300, y: 200 });
});

test('empty-state viewer swipe dismisses in cardinal directions and all four 45-degree quadrants', () => {
  // Cardinal directions (including slow deliberate drags)
  assert.equal(classifyEmptyImageViewerSwipe({ x: 0, y: -60 }, 500), true);
  assert.equal(classifyEmptyImageViewerSwipe({ x: 0, y: 65 }, 600), true);
  assert.equal(classifyEmptyImageViewerSwipe({ x: -60, y: 0 }, 500), true);
  assert.equal(classifyEmptyImageViewerSwipe({ x: 70, y: 0 }, 800), true);

  // 45-degree diagonals across all 4 quadrants (hypot(43, 43) ≈ 60.81 >= 60)
  assert.equal(classifyEmptyImageViewerSwipe({ x: 43, y: 43 }, 400), true);
  assert.equal(classifyEmptyImageViewerSwipe({ x: -43, y: 43 }, 400), true);
  assert.equal(classifyEmptyImageViewerSwipe({ x: 43, y: -43 }, 400), true);
  assert.equal(classifyEmptyImageViewerSwipe({ x: -43, y: -43 }, 400), true);
  assert.equal(classifyEmptyImageViewerSwipe({ x: 60, y: 80 }, 300), true);
});

test('empty-state viewer swipe supports omnidirectional velocity flicks and cancels below threshold', () => {
  // Fast flicks below 60px distance threshold in cardinal and diagonal directions
  assert.equal(classifyEmptyImageViewerSwipe({ x: 34, y: 0 }, 60), true);
  assert.equal(classifyEmptyImageViewerSwipe({ x: 0, y: -32 }, 55), true);
  assert.equal(classifyEmptyImageViewerSwipe({ x: 24, y: -24 }, 60), true);
  assert.equal(classifyEmptyImageViewerSwipe({ x: -24, y: 24 }, 60), true);

  // Explicit outward velocity after an initial hold
  assert.equal(classifyEmptyImageViewerSwipe({ x: 32, y: 18 }, 450, { x: 0.45, y: 0.25 }), true);

  // Below-threshold cancellations: tiny jitters, short slow drags, pull-backs, invalid inputs
  assert.equal(classifyEmptyImageViewerSwipe({ x: 0, y: 0 }, 50), false);
  assert.equal(classifyEmptyImageViewerSwipe({ x: 10, y: -12 }, 16), false);
  assert.equal(classifyEmptyImageViewerSwipe({ x: 34, y: 0 }, 350), false);
  assert.equal(classifyEmptyImageViewerSwipe({ x: 40, y: 40 }, 400), false);
  assert.equal(classifyEmptyImageViewerSwipe({ x: 36, y: 0 }, 70, { x: -0.6, y: 0 }), false);
  assert.equal(classifyEmptyImageViewerSwipe({ x: 70, y: 0 }, 200, { x: -0.5, y: 0 }), false);
  assert.equal(classifyEmptyImageViewerSwipe({ x: Number.NaN, y: 80 }, 100), false);
  assert.equal(classifyEmptyImageViewerSwipe({ x: 80, y: 0 }, -10), false);
  assert.equal(classifyEmptyImageViewerSwipe({ x: 40, y: 0 }, 60, { x: Number.POSITIVE_INFINITY, y: 0 }), false);
});

test('empty-state viewer velocity window tracks recent 2d motion and pauses accurately', () => {
  assert.deepEqual(emptyImageViewerSwipeVelocity([]), { x: 0, y: 0 });
  assert.deepEqual(emptyImageViewerSwipeVelocity([{ x: 0, y: 0, at: 10 }]), { x: 0, y: 0 });
  assert.deepEqual(emptyImageViewerSwipeVelocity([
    { x: 0, y: 0, at: 100 },
    { x: 30, y: -40, at: 150 },
  ]), { x: 0.6, y: -0.8 });
  // Uses recent 100ms window even after an earlier slow start
  const recent = emptyImageViewerSwipeVelocity([
    { x: 0, y: 0, at: 0 },
    { x: 4, y: 0, at: 200 },
    { x: 44, y: 20, at: 280 },
  ]);
  assert.ok(Math.abs(recent.x - 0.5) < 1e-10);
  assert.ok(Math.abs(recent.y - 0.25) < 1e-10);
  // Pausing before release drops velocity back to zero
  assert.deepEqual(emptyImageViewerSwipeVelocity([
    { x: 0, y: 0, at: 0 },
    { x: 35, y: 0, at: 60 },
    { x: 35, y: 0, at: 260 },
  ]), { x: 0, y: 0 });
});

test('empty-state viewer pull damps isotropically with bounded backdrop opacity', () => {
  assert.deepEqual(dampEmptyImageViewerPull({ x: 0, y: 0 }), { x: 0, y: 0, backdropOpacity: 1 });
  assert.deepEqual(dampEmptyImageViewerPull({ x: Number.NaN, y: 10 }), { x: 0, y: 0, backdropOpacity: 1 });

  const right = dampEmptyImageViewerPull({ x: 100, y: 0 });
  const diag = dampEmptyImageViewerPull({ x: 100 / Math.SQRT2, y: -100 / Math.SQRT2 });
  assert.ok(right.x > 0 && right.x < 100 && right.y === 0);
  assert.ok(Math.abs(Math.hypot(diag.x, diag.y) - Math.abs(right.x)) < 1e-10);
  assert.ok(Math.abs(diag.backdropOpacity - right.backdropOpacity) < 1e-10);
  assert.ok(right.backdropOpacity < 1 && right.backdropOpacity >= 0.72);

  const extreme = dampEmptyImageViewerPull({ x: 2000, y: -2000 });
  assert.ok(Math.abs(Math.hypot(extreme.x, extreme.y) - 64) < 1e-10);
  assert.equal(extreme.backdropOpacity, 0.72);
});

test('non-empty classifyFieldImageSwipe retains cardinal-only axis rules and diagonal rejection', () => {
  assert.equal(classifyFieldImageSwipe({ x: -80, y: 0 }, { x: -80, y: 0 }, 150), 'left');
  assert.equal(classifyFieldImageSwipe({ x: 80, y: 0 }, { x: 80, y: 0 }, 150), 'right');
  assert.equal(classifyFieldImageSwipe({ x: 0, y: -80 }, { x: 0, y: -80 }, 150), 'up');
  assert.equal(classifyFieldImageSwipe({ x: 0, y: 80 }, { x: 0, y: 80 }, 150), 'down');
  assert.equal(classifyFieldImageSwipe({ x: 80, y: 80 }, { x: 80, y: 80 }, 150), null);
  assert.equal(classifyFieldImageSwipe({ x: -80, y: 80 }, { x: -80, y: 80 }, 150), null);
  assert.equal(classifyFieldImageSwipe({ x: 80, y: -80 }, { x: 80, y: -80 }, 150), null);
  assert.equal(classifyFieldImageSwipe({ x: -80, y: -80 }, { x: -80, y: -80 }, 150), null);
});
