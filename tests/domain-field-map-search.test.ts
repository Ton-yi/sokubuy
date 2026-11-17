import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CloudDemandTask } from '../src/lib/cloud-demand.ts';
import { groupFieldBoothTodos } from '../src/lib/field-booth-todos.ts';
import type { FieldChatBooth } from '../src/lib/field-chat-booths.ts';
import { filterFieldMapBooths } from '../src/lib/field-map-search.ts';

const task: CloudDemandTask = {
  taskId: 'book', requestId: 'book-order', eventMapId: 'east', eventBoothId: 'merged',
  boothCode: 'Ａ–０８ab', joinedBoothCodes: ['Ａ–０８a', 'Ａ–０８b'], hallName: '东展厅',
  venueName: '会场', customerRef: 'first', customerName: '客户', itemName: '画集',
  quantityRequested: 1, unitLabel: '件', maxUnitPriceMinor: null, priority: 'normal',
  note: null, boothCustomerNote: null, boothURL: null, executionStatus: 'assigned', resultStatus: 'not_recorded',
};
const empty: FieldChatBooth = {
  code: 'B-01', mapId: 'east', eventDay: null, hallName: '东展厅', boothName: '月見研究会', status: 'empty',
};

test('map search matches combined booth aliases and descriptions without trimming the returned demands', () => {
  const groups = groupFieldBoothTodos([task, {
    ...task, taskId: 'card', itemName: '卡片', boothTaskNote: { text: '正门排队', images: [], version: '1' },
  }]);
  const found = filterFieldMapBooths(groups, [empty], 'a-8b　画集 正门');

  assert.deepEqual(found.groups, groups);
  assert.deepEqual(found.emptyBooths, []);
  assert.deepEqual(filterFieldMapBooths(groups, [empty], 'A08b 队').groups, groups);
});

test('map search keeps both known empty booths and groups searchable by catalog name', () => {
  const groups = groupFieldBoothTodos([task]);
  assert.deepEqual(filterFieldMapBooths(groups, [empty], 'b1 月見').emptyBooths, [empty]);
  assert.deepEqual(filterFieldMapBooths(groups, [empty], '露天画室', () => ({
    ...empty, code: task.boothCode, boothName: '露天画室', status: 'pending',
  })).groups, groups);
  const unfiltered = filterFieldMapBooths(groups, [empty], '　');
  assert.equal(unfiltered.groups, groups);
  assert.deepEqual(unfiltered.emptyBooths, [empty]);
});
