import test from 'node:test';
import assert from 'node:assert/strict';
import { createDemoState } from '../src/data/demo.ts';
import type { CloudDemandTask } from '../src/lib/cloud-demand.ts';
import { sharedDemandsForMap } from '../src/lib/field-shared-demands.ts';

const map = createDemoState().map;
const booth = map.units[0];
const request: CloudDemandTask = {
  taskId: 'cloud-task-1', requestId: 'cloud-request-1', eventMapId: map.id,
  eventBoothId: booth.id, boothCode: booth.code, venueName: '東京ビッグサイト', hallName: '東１２３',
  customerRef: 'customer-1', customerName: '客户', itemName: '画集', quantityRequested: 2, unitLabel: '本',
  maxUnitPriceMinor: 1000, priority: 'normal', requestImage: [], note: '购买需求备注', boothCustomerNote: '摊位备注',
  boothImage: [], boothURL: null, assignedTo: null, executionStatus: 'assigned', resultStatus: 'not_recorded',
};

test('shared map demand counts require both the current published map and its exact booth identity', () => {
  const rows = [request, { ...request, taskId: 'other-hall', eventMapId: 'other-map', eventBoothId: 'other-booth' }];
  const before = structuredClone(rows);
  assert.deepEqual(sharedDemandsForMap(map, rows), [request]);
  assert.deepEqual(rows, before);
  assert.deepEqual(sharedDemandsForMap(map, []), []);
});

test('inconsistent cloud booth identity is an unknown error rather than a false zero count', () => {
  for (const change of [{ eventBoothId: 'another-booth' }, { boothCode: 'Z-99' }]) {
    assert.throws(() => sharedDemandsForMap(map, [{ ...request, ...change }]), /无法核对/);
  }
});

test('duplicate or malformed cloud requests cannot produce misleading counts', () => {
  assert.throws(() => sharedDemandsForMap(map, [request, request]), /无法核对/);
  assert.throws(() => sharedDemandsForMap(map, [{ ...request, quantityRequested: 0 }]), /无法核对/);
  assert.throws(() => sharedDemandsForMap(map, [{ ...request, quantityRequested: Number.NaN }]), /无法核对/);
});
