import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  defaultFieldMapScale, fieldMapAnchor, fieldMapCanvasSize, moveFieldMapCamera, positionFieldMap,
} from '../src/lib/field-map-camera.ts';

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

test('field detail focus and anchored pinch preserve their map coordinates', () => {
  const viewport = { width: 400, height: 800 };
  const anchor = fieldMapAnchor(viewport, true);
  assert.equal(anchor.x, 200);
  assert.equal(Math.round(anchor.y), 232);
  const booth = { x: 950, y: 50 };
  const camera = positionFieldMap(.5, anchor, booth);
  const nextAnchor = { x: 145, y: 150 };
  const next = moveFieldMapCamera(camera, anchor, nextAnchor, 1);
  assert.deepEqual(next, positionFieldMap(1, nextAnchor, booth));
});
