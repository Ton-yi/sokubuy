import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boothLabelPoint, generateBoothUnits } from '../src/domain/booths.ts';
import type { FieldJoinedBooth } from '../src/lib/field-joined-booths.ts';
import { defaultFieldRouteArrowStyle } from '../src/lib/field-route-arrow-style.ts';
import { fieldRouteArrowEndpoints, fieldRouteMapGeometry } from '../src/lib/field-route-map.ts';

const split = { x: .125, y: .125, width: .25, height: .25 };
const units = generateBoothUnits([
  { id: 'split', prefix: 'A', number: 1, split: 'double', splitDirection: 'diagonal', geometry: split },
  { id: 'single', prefix: 'A', number: 2, split: 'single', geometry: { x: .625, y: .625, width: .25, height: .25 } },
], { format: 'hyphenated', numberWidth: 2 });
const [firstHalf, secondHalf, single] = units;
const route = (...boothCodes: string[]) => boothCodes.map(boothCode => ({ boothCode }));

test('route segments follow the ordered centroids of the exact split targets', () => {
  const geometry = fieldRouteMapGeometry(units, undefined, route(secondHalf.code, firstHalf.code, single.code));
  assert.deepEqual(Array.from(geometry.codes), [secondHalf.code, firstHalf.code, single.code]);
  assert.deepEqual(geometry.segments.map(({ index, from, to }) => ({ index, from, to })), [
    { index: 0, from: boothLabelPoint(secondHalf.hitArea), to: boothLabelPoint(firstHalf.hitArea) },
    { index: 1, from: boothLabelPoint(firstHalf.hitArea), to: { x: .75, y: .75 } },
  ]);
});

test('route geometry uses the whole joined booth and preserves gaps when a saved stop has no map target', () => {
  const joined: FieldJoinedBooth = { id: 'joined', code: 'A-01ab', halves: [firstHalf, secondHalf], area: split };
  const geometry = fieldRouteMapGeometry(units, new Map([[joined.code, joined]]),
    route(firstHalf.code, joined.code, single.code, 'missing', joined.code));
  assert.deepEqual(Array.from(geometry.codes), [joined.code, single.code]);
  assert.equal(geometry.positions[0]?.code, joined.code);
  assert.deepEqual(geometry.positions[0]?.point, { x: .25, y: .25 });
  assert.equal(geometry.positions[3], undefined);
  assert.deepEqual(geometry.segments.map(({ index, from, to }) => ({ index, from, to })), [{ index: 1, from: { x: .25, y: .25 }, to: { x: .75, y: .75 } }]);
});

test('arrow offsets leave the requested CSS-pixel gaps from each booth edge at any zoom', () => {
  const stops = generateBoothUnits([
    { id: 'a', prefix: 'A', number: 1, split: 'single', geometry: { x: .1, y: .2, width: .1, height: .2 } },
    { id: 'b', prefix: 'A', number: 2, split: 'single', geometry: { x: .7, y: .2, width: .1, height: .2 } },
  ], { format: 'hyphenated', numberWidth: 2 });
  const [segment] = fieldRouteMapGeometry(stops, undefined, route(...stops.map(stop => stop.code))).segments;
  const canvas = { width: 1000, height: 800 };
  for (const scale of [.5, 1, 2]) {
    const arrow = fieldRouteArrowEndpoints(segment, canvas, scale, defaultFieldRouteArrowStyle, 11);
    const departureGap = (arrow.from.x - .2) * canvas.width * scale;
    const arrivalGap = (.7 - arrow.to.x) * canvas.width * scale;
    assert.ok(Math.abs(departureGap - 4) < 1e-8);
    assert.ok(Math.abs(arrivalGap - 9) < 1e-8);
  }
});

test('the arrow remains visible in route order across a shared diagonal edge', () => {
  const [segment] = fieldRouteMapGeometry(units, undefined, route(firstHalf.code, secondHalf.code)).segments;
  assert.ok(Math.abs(segment.fromBoundary - .5) < 1e-8);
  assert.ok(Math.abs(segment.toBoundary - .5) < 1e-8);
  const canvas = { width: 1000, height: 800 };
  const arrow = fieldRouteArrowEndpoints(segment, canvas, 1, { startOffset: 30, endOffset: 30 }, 11);
  assert.ok(arrow.from.x < .25 && arrow.to.x > .25);
  assert.ok(arrow.from.y > .25 && arrow.to.y < .25);
  assert.ok(Math.hypot((arrow.to.x - arrow.from.x) * canvas.width, (arrow.to.y - arrow.from.y) * canvas.height) > 11);
});
