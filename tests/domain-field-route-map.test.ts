import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boothLabelPoint, generateBoothUnits } from '../src/domain/booths.ts';
import type { FieldJoinedBooth } from '../src/lib/field-joined-booths.ts';
import { fieldRouteMapGeometry } from '../src/lib/field-route-map.ts';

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
  assert.deepEqual(geometry.segments, [
    { index: 0, from: boothLabelPoint(secondHalf.hitArea), to: boothLabelPoint(firstHalf.hitArea) },
    { index: 1, from: boothLabelPoint(firstHalf.hitArea), to: { x: .75, y: .75 } },
  ]);
});

test('route geometry uses the whole joined booth and preserves gaps when a saved stop has no map target', () => {
  const joined: FieldJoinedBooth = { id: 'joined', code: 'A-01ab', halves: [firstHalf, secondHalf], area: split };
  const geometry = fieldRouteMapGeometry(units, new Map([[joined.code, joined]]),
    route(firstHalf.code, joined.code, single.code, 'missing', joined.code));
  assert.deepEqual(Array.from(geometry.codes), [joined.code, single.code]);
  assert.deepEqual(geometry.positions[0], { code: joined.code, point: { x: .25, y: .25 } });
  assert.equal(geometry.positions[3], undefined);
  assert.deepEqual(geometry.segments, [{ index: 1, from: { x: .25, y: .25 }, to: { x: .75, y: .75 } }]);
});
