import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  boundFieldMapCamera, coastFieldMapCamera, defaultFieldMapScale, fieldMapAnchor, fieldMapCanvasSize, fieldMapFocusDuration, focusFieldMapFrame, moveFieldMapCamera,
  positionFieldMap, recordFieldMapPan, releaseFieldMapPan, updateFieldMapLayout, type FieldMapLayout, type FieldMapPanSample,
} from '../src/lib/field-map-camera.ts';
import { mapSheetCameraCover } from '../src/lib/field-map-sheet-motion.ts';

test('field map zoom uses the full requested axis and preserves the editor percentage baseline', () => {
  const viewport = { width: 390, height: 720 };
  for (const image of [{ width: 1800, height: 900 }, { width: 900, height: 1800 }]) {
    const canvas = fieldMapCanvasSize(image);
    const width = defaultFieldMapScale({ mode: 'width', percent: 100 }, viewport, canvas);
    const height = defaultFieldMapScale({ mode: 'height', percent: 100 }, viewport, canvas);
    assert.equal(canvas.width * width, viewport.width);
    assert.equal(canvas.height * height, viewport.height);
    assert.equal(defaultFieldMapScale({ mode: 'percent', percent: 175 }, viewport, canvas),
      Math.min(width, height) / 1.18 * 1.75);
  }
});

test('only a booth focus request moves the camera through a drawer or keyboard change', () => {
  const rule = { mode: 'width', percent: 100 } as const;
  const initial: FieldMapLayout = {
    mapId: 'hall-a', viewport: { width: 400, height: 800 }, canvas: { width: 1000, height: 1000 }, focus: { x: .5, y: .5 },
  };
  const zoomed = positionFieldMap(1.2, fieldMapAnchor(initial.viewport), { x: 275, y: 640 });
  const booth = { ...initial, focusCode: 'E-11', focusRevision: 1, focus: { x: .15, y: .3 } };
  const anchor = fieldMapAnchor(initial.viewport, 800 * .65);
  const centered = positionFieldMap(zoomed.scale, anchor, { x: 150, y: 300 });
  assert.deepEqual(updateFieldMapLayout(zoomed, initial, booth, rule, anchor), centered);
  assert.deepEqual(updateFieldMapLayout(zoomed, booth, { ...booth, focusRevision: 2 }, rule, anchor), centered);
  assert.equal(updateFieldMapLayout(centered, booth, booth, rule), centered);
  const keyboard = { ...booth, viewport: { width: 400, height: 425 } };
  assert.equal(updateFieldMapLayout(centered, booth, keyboard, rule), centered);
  assert.equal(updateFieldMapLayout(centered, keyboard, booth, rule), centered);
  assert.equal(updateFieldMapLayout(centered, booth, { ...booth, focusCode: undefined }, rule), centered);
});

test('booth focus accelerates and decelerates in both axes and can restart from the visible frame', () => {
  const start = { x: 120, y: -300, scale: .75 };
  const end = { x: -600, y: 500, scale: .75 };
  const at = (fraction: number) => focusFieldMapFrame(start, end, fieldMapFocusDuration * fraction);
  assert.equal(at(0), start);
  assert.equal(at(1), end);
  assert.equal(focusFieldMapFrame(start, end, 230), end);
  assert.ok(at(.25).x > (at(.5).x + start.x) / 2);
  assert.ok(at(.75).y > (at(.5).y + end.y) / 2);
  const caught = at(.35);
  assert.equal(focusFieldMapFrame(caught, start, 0), caught);
  assert.ok(focusFieldMapFrame(caught, start, 100).x > caught.x);
});

test('dragging after closing a drawer returns to the normal map bounds without a first-frame jump', () => {
  const previous = { scale: 1, x: 0, y: -760 };
  const canvas = { width: 1000, height: 1000 };
  const anchor = { x: 200, y: 400 };
  assert.equal(boundFieldMapCamera({ ...previous, y: -750 }, anchor, canvas, previous).y, -750);
  assert.equal(boundFieldMapCamera({ ...previous, y: -770 }, anchor, canvas, previous).y, previous.y);
});

test('field map uses the zoom rule for the first view or an explicit locate request', () => {
  const rule = { mode: 'height', percent: 100 } as const;
  const initial: FieldMapLayout = {
    mapId: 'hall-a', viewport: { width: 400, height: 800 }, canvas: { width: 1000, height: 1000 },
    focus: { x: .5, y: .5 }, resetRevision: 0,
  };
  const manual = { scale: 1.4, x: -240, y: -80 };
  const defaultCamera = positionFieldMap(.8, fieldMapAnchor(initial.viewport), { x: 500, y: 500 });
  assert.deepEqual(updateFieldMapLayout(manual, undefined, initial, rule), defaultCamera);
  assert.deepEqual(updateFieldMapLayout(manual, initial, { ...initial, resetRevision: 1 }, rule), defaultCamera);
  assert.deepEqual(updateFieldMapLayout(manual, initial, { ...initial, mapId: 'hall-b' }, rule), defaultCamera);
  assert.equal(updateFieldMapLayout(manual, initial, initial, { mode: 'percent', percent: 125 }), manual);
});

test('field detail focus and anchored pinch preserve their map coordinates', () => {
  const viewport = { width: 400, height: 800 };
  const anchor = fieldMapAnchor(viewport, 336);
  assert.equal(anchor.x, 200);
  assert.equal(Math.round(anchor.y), 232);
  const booth = { x: 950, y: 50 };
  const camera = positionFieldMap(.5, anchor, booth);
  const nextAnchor = { x: 145, y: 150 };
  const next = moveFieldMapCamera(camera, anchor, nextAnchor, 1);
  assert.deepEqual(next, positionFieldMap(1, nextAnchor, booth));
});

test('field map inertia uses recent camera movement and leaves a held or slow release in place', () => {
  const samples: FieldMapPanSample[] = [];
  recordFieldMapPan(samples, { x: 0, y: 0 }, 0);
  recordFieldMapPan(samples, { x: 90, y: 0 }, 135);
  recordFieldMapPan(samples, { x: 72, y: 0 }, 165);
  assert.deepEqual(releaseFieldMapPan(samples, 170), { x: -.6, y: 0 });

  recordFieldMapPan(samples, { x: 72, y: 0 }, 250);
  assert.equal(releaseFieldMapPan(samples, 250), undefined);
  assert.equal(releaseFieldMapPan([{ x: 0, y: 0, at: 0 }, { x: 2, y: 2, at: 70 }], 70), undefined);
});

test('field map inertia decelerates, caps travel and follows the same camera bounds as dragging', () => {
  const velocity = releaseFieldMapPan([{ x: 0, y: 0, at: 0 }, { x: 200, y: 0, at: 60 }], 60);
  assert.ok(velocity);
  const start = { x: 0, y: 10, scale: .5 };
  const first = coastFieldMapCamera(start, velocity, 50);
  const second = coastFieldMapCamera(start, velocity, 100);
  const end = coastFieldMapCamera(start, velocity, 250);
  assert.ok(first.camera.x > second.camera.x - first.camera.x);
  assert.ok(end.camera.x < 90);
  assert.equal(end.done, true);
  assert.equal(end.camera.y, start.y);
  assert.equal(end.camera.scale, start.scale);
  assert.deepEqual(coastFieldMapCamera(start, velocity, 300), end);
  assert.deepEqual(boundFieldMapCamera(end.camera, { x: 25, y: 25 }, { width: 200, height: 100 }),
    { x: 25, y: 10, scale: .5 });
});

test('free-mode camera anchor dynamically centers the visible map above the live parked sheet height', () => {
  const viewport = { width: 390, height: 800 };
  const middleStop = 336;
  // Snap mode always uses the stop height even if a stale parked height exists.
  assert.equal(mapSheetCameraCover('snap', middleStop, 510), middleStop);
  assert.deepEqual(fieldMapAnchor(viewport, mapSheetCameraCover('snap', middleStop, 510)), { x: 195, y: (800 - 336) / 2 });

  // Free mode uses the live parked height whenever present, falling back to middleStop before first drag.
  assert.equal(mapSheetCameraCover('free', middleStop, undefined), middleStop);
  assert.equal(mapSheetCameraCover('free', middleStop, 0), middleStop);
  assert.equal(mapSheetCameraCover('free', middleStop, 220), 220);
  assert.equal(mapSheetCameraCover('free', middleStop, 540), 540);

  const lowParkedAnchor = fieldMapAnchor(viewport, mapSheetCameraCover('free', middleStop, 220));
  const highParkedAnchor = fieldMapAnchor(viewport, mapSheetCameraCover('free', middleStop, 540));
  assert.deepEqual(lowParkedAnchor, { x: 195, y: 290 });
  assert.deepEqual(highParkedAnchor, { x: 195, y: 130 });

  // Focusing a booth centers it on the dynamic anchor; closing the drawer preserves the camera position.
  const rule = { mode: 'width', percent: 100 } as const;
  const base: FieldMapLayout = {
    mapId: 'hall-a', viewport, canvas: { width: 1000, height: 1000 }, focusCode: 'A-01', focusRevision: 1, focus: { x: .4, y: .6 },
  };
  const nextBooth: FieldMapLayout = { ...base, focusCode: 'B-02', focusRevision: 2, focus: { x: .7, y: .25 } };
  const startCamera = positionFieldMap(1, lowParkedAnchor, { x: 400, y: 600 });
  const focused = updateFieldMapLayout(startCamera, base, nextBooth, rule, highParkedAnchor);
  assert.deepEqual(focused, positionFieldMap(1, highParkedAnchor, { x: 700, y: 250 }));
  assert.equal(updateFieldMapLayout(focused, nextBooth, { ...nextBooth, focusCode: undefined }, rule, fieldMapAnchor(viewport)), focused);
});
