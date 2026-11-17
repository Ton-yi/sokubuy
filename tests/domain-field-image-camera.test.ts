import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyFieldImageSwipe, fitFieldImage, panFieldImage, reframeFieldImage, toggleFieldImageZoom, zoomFieldImage } from '../src/lib/field-image-camera.ts';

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
