import assert from 'node:assert/strict';
import test from 'node:test';
import { fieldImageDisplayTurn, fieldImageGravityTurn, fieldImageLocalPoint } from '../src/lib/field-image-orientation.ts';

test('image viewer follows stable gravity quadrants and ignores flat or diagonal positions', () => {
  assert.equal(fieldImageGravityTurn(80, 8), 0);
  assert.equal(fieldImageGravityTurn(3, -80), 1);
  assert.equal(fieldImageGravityTurn(-80, 8), 2);
  assert.equal(fieldImageGravityTurn(-3, 80), 3);
  assert.equal(fieldImageGravityTurn(160, 75), 1);
  assert.equal(fieldImageGravityTurn(0, 0), undefined);
  assert.equal(fieldImageGravityTurn(45, -90), undefined);
  assert.equal(fieldImageGravityTurn(null, 80), undefined);
});

test('image viewer adds CSS rotation only where native display has not followed', () => {
  assert.equal(fieldImageDisplayTurn(3, 0), 3);
  assert.equal(fieldImageDisplayTurn(3, 90), 0);
  assert.equal(fieldImageDisplayTurn(1, 270), 0);
  assert.equal(fieldImageDisplayTurn(0, 90), 1);
  assert.equal(fieldImageDisplayTurn(2, 180), 0);
});

test('pointer positions map back to the same viewer-local point through four orientations', () => {
  const normal = { left: 12, top: 19, width: 410, height: 270 };
  const swapped = { ...normal, width: 270, height: 410 };
  const point = { x: 50, y: 70 };
  assert.deepEqual(fieldImageLocalPoint(62, 89, normal, 0), point);
  assert.deepEqual(fieldImageLocalPoint(212, 69, swapped, 1), point);
  assert.deepEqual(fieldImageLocalPoint(372, 219, normal, 2), point);
  assert.deepEqual(fieldImageLocalPoint(82, 379, swapped, 3), point);
});
