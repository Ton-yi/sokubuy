import assert from 'node:assert/strict';
import test from 'node:test';
import { isCommentDraftDirty } from '../src/lib/field-task-comments.ts';
import {
  buildAdaptiveTaskGroups, cleanEditors, countSecondaryFilters, editorDirty, mobileSheetTitle, mobileTaskBudget, planEditorTransition,
  resolveTaskManagementViewport, TASK_MANAGEMENT_MOBILE_QUERY, TASK_MANAGEMENT_TABLET_QUERY,
} from '../src/lib/task-management-adaptive.ts';
import type { TaskEntryBooth, TaskEntryHall } from '../src/lib/task-entry.ts';
import type { ManagedTask } from '../src/lib/task-management.ts';

const day = '2026-12-29';
const secondDay = '2026-12-30';

function booth(prefix: string, number: number, suffix = ''): TaskEntryBooth {
  const code = `${prefix}-${number}${suffix}`;
  return { id: code, code, prefix, number, suffix, boothInfoUrl: 'https://example.org/catalog' };
}

function hall(id: string, booths: TaskEntryBooth[] = [], overrides: Partial<TaskEntryHall> = {}): TaskEntryHall {
  return { id, booths, day, venueName: '展馆', name: id, mapId: id, ...overrides };
}

function task(id: string, boothId: string, overrides: Partial<ManagedTask['row']> = {}, recorded = false): ManagedTask {
  const resultStatus = recorded ? 'purchased' : 'not_recorded';
  return {
    row: { taskId: id, requestId: id, eventDay: day, eventMapId: 'H1', eventBoothId: boothId, boothCode: boothId,
      venueName: '展馆', hallName: 'H1', customerRef: id, customerName: '客户', itemName: id,
      quantityRequested: 1, unitLabel: '件', maxUnitPriceMinor: null, referenceUnitPriceMinor: 500,
      priority: 'normal', note: null, boothCustomerNote: null, boothURL: null, executionStatus: 'assigned',
      resultStatus, ...overrides },
    state: { taskId: id, version: '1', executionStatus: 'assigned', resultStatus, provisional: null, purchase: null },
  };
}

test('viewport tiers and scenes meet at the two media query boundaries', () => {
  assert.equal(TASK_MANAGEMENT_MOBILE_QUERY, '(max-width: 859px)');
  assert.equal(TASK_MANAGEMENT_TABLET_QUERY, '(min-width: 860px) and (max-width: 1179px)');
  for (const width of [375, 859]) assert.deepEqual(resolveTaskManagementViewport(width), { mode: 'mobile', scene: 'expressive' });
  for (const width of [860, 1179]) assert.deepEqual(resolveTaskManagementViewport(width), { mode: 'tablet', scene: 'crisp' });
  assert.deepEqual(resolveTaskManagementViewport(1180), { mode: 'desktop', scene: 'crisp' });
});

test('secondary filters count independent nondefaults and only the active review session', () => {
  const defaults = { day: '', hall: '', member: '', customer: '', reviewFilter: 'all' as const };
  assert.equal(countSecondaryFilters(defaults, true), 0);
  for (const key of ['day', 'hall', 'member', 'customer']) {
    assert.equal(countSecondaryFilters({ ...defaults, [key]: 'selected' }, false), 1, key);
  }
  for (const reviewFilter of ['confirmed', 'pending'] as const) {
    const filters = { day: 'undated', hall: 'H1', member: 'unassigned', customer: '客户A', reviewFilter };
    assert.equal(countSecondaryFilters(filters, true), 5);
    assert.equal(countSecondaryFilters(filters, false), 4);
  }
});

test('grouping orders dates, halls, mapped prefixes, numbers and suffixes; preserves order within each demand', () => {
  const booths = [booth('B', 1), booth('A', 10), booth('A', 2, 'b'), booth('A', 2, 'a'), booth('D', 1)];
  const locations = [hall('H10'), hall('H2', [], { mapId: null }), hall('H1', booths)];
  const rows = [
    task('undated', 'unknown', { eventDay: null, eventMapId: '' }),
    task('tomorrow', 'elsewhere', { eventDay: secondDay, eventMapId: '' }),
    task('unknown10', 'X10', { boothIsMapped: false }),
    task('unknown2', 'X2', { boothIsMapped: false }),
    ...booths.map(b => task(b.id, b.id, { customerDemandId: 'first' })),
    task('same demand', booths[0].id, { customerDemandId: 'first', boothName: '社团' }, true),
    task('second demand', booths[0].id, { customerDemandId: 'second' }),
  ];
  const groups = buildAdaptiveTaskGroups(rows, locations, true);
  assert.deepEqual(groups.map(g => g.day), [day, secondDay, null]);
  assert.deepEqual(groups[0].halls.map(h => h.name), ['H1', 'H2', 'H10']);
  const [first, noMap, emptyMap] = groups[0].halls;
  assert.equal(first.prefixes, 'A–B、D');
  assert.equal(first.count, 9);
  assert.equal(noMap.emptyStatus, '未套用地图');
  assert.equal(emptyMap.emptyStatus, '地图无摊位');
  assert.deepEqual(first.booths.map(b => b.code), ['A-2a', 'A-2b', 'A-10', 'B-1', 'D-1', 'X2', 'X10']);
  const b = first.booths[3];
  assert.equal(b.boothName, '社团');
  assert.deepEqual([b.count, b.recorded, b.customers.length], [3, 1, 2]);
  assert.deepEqual(b.customers.map(c => c.tasks.map(t => t.row.taskId)), [['B-1', 'same demand'], ['second demand']]);
  assert.equal(first.booths[5].unmatched, true);
  assert.deepEqual(buildAdaptiveTaskGroups(rows, locations, false)[0].halls.map(h => h.name), ['H1']);
  assert.deepEqual(buildAdaptiveTaskGroups([], locations, false), []);
  assert.equal(buildAdaptiveTaskGroups([], locations, true)[0].halls[0].emptyStatus, '暂无任务');
});

test('links respect task values, explicit clears, legacy URLs and joined catalog records', () => {
  const mapped = booth('A', 2);
  mapped.joinedBooth = { id: 'joined', code: 'A-2/3', boothIds: [mapped.id, 'right'],
    boothCodes: [mapped.code, 'A-3'], hasTasks: true, boothInfoUrl: 'https://example.org/joined' };
  const locations = [hall('H1', [mapped])];
  const group = (row: Partial<ManagedTask['row']>) =>
    buildAdaptiveTaskGroups([task('1', mapped.id, row)], locations, false)[0].halls[0].booths[0];
  assert.equal(group({}).boothInfoUrl, mapped.boothInfoUrl);
  assert.equal(group({ boothInfoUrl: 'https://example.org/task' }).boothInfoUrl, 'https://example.org/task');
  assert.equal(group({ boothURL: 'https://example.org/legacy' }).boothInfoUrl, 'https://example.org/legacy');
  assert.equal(group({ boothInfoUrl: null }).boothInfoUrl, undefined);
  const joined = group({ eventBoothId: 'joined', joinedBoothIds: [mapped.id, 'right'] });
  assert.equal(joined.joined, true);
  assert.equal(joined.boothInfoUrl, mapped.joinedBooth.boothInfoUrl);
  assert.equal(joined.booth, mapped);
});

test('hall fallback uses a map or a unique day and location, never an ambiguous map', () => {
  const a = hall('map-1', [], { name: 'H1' });
  const b = hall('map-2', [], { name: 'H1' });
  const resolve = (map: string, halls: TaskEntryHall[]) =>
    buildAdaptiveTaskGroups([task('1', 'unknown', { eventMapId: map })], halls, false)[0].halls[0].hall;
  assert.equal(resolve(b.id, [a, b]), b);
  assert.equal(resolve('', [a]), a);
  assert.equal(resolve('', [a, b]), undefined);
});

test('sheet navigation preserves same-target drafts, guards dirty closes and resets to task after discard', () => {
  assert.equal(mobileSheetTitle('task'), '任务详情');
  assert.equal(mobileSheetTitle('add'), '添加任务');
  assert.equal(mobileSheetTitle('batch'), '批量改日');
  assert.equal(mobileSheetTitle('booth', 'A-01'), '摊位编辑 A-01');
  assert.equal(mobileSheetTitle('booth'), '摊位编辑');
  assert.equal(planEditorTransition(true, 'same').requiresConfirmation, false);
  assert.equal(planEditorTransition(true, 'switch').requiresConfirmation, true);
  assert.equal(planEditorTransition(true, 'close').requiresConfirmation, true);
  assert.equal(planEditorTransition(false, 'switch').requiresConfirmation, false);
  assert.deepEqual(planEditorTransition(false, 'close'), { intent: 'close', requiresConfirmation: false, open: false, editor: 'task' });
});

test('unsaved comments and batch dates guard dismissal and switches only in their own editor', () => {
  for (const [flag, editor, other] of [['comment', 'task', 'batch'], ['batch', 'batch', 'task']] as const) {
    const flags = { ...cleanEditors, [flag]: true };
    const dirty = editorDirty(editor, flags);
    assert.equal(planEditorTransition(dirty, 'close').requiresConfirmation, true);
    assert.equal(planEditorTransition(dirty, 'switch').requiresConfirmation, true);
    assert.equal(planEditorTransition(dirty, 'same').requiresConfirmation, false);
    assert.equal(editorDirty(other, flags), false);
    assert.equal(editorDirty(editor, { ...flags, [flag]: false }), false);
  }
});

test('new and edited comments become clean when text and attachments match their saved state', () => {
  const empty = { body: '', files: [], keptImages: [] };
  assert.equal(isCommentDraftDirty(empty), false);
  assert.equal(isCommentDraftDirty({ ...empty, body: '草稿' }), true);
  assert.equal(isCommentDraftDirty({ ...empty, files: [new File([], 'draft.png')] }), true);
  const original = { body: '已保存', images: ['original.png'] };
  const draft = { ...empty, body: original.body, keptImages: [...original.images] };
  assert.equal(isCommentDraftDirty(draft, original), false);
  assert.equal(isCommentDraftDirty({ ...draft, body: '' }, original), true);
  assert.equal(isCommentDraftDirty({ ...draft, keptImages: [] }, original), true);
  assert.equal(isCommentDraftDirty({ ...draft, keptImages: ['replacement.png'] }, original), true);
});

test('mobile budget identifies missing reference prices alongside the known subtotal and in the breakdown', () => {
  const yen = new Intl.NumberFormat('ja-JP', { style: 'currency', currency: 'JPY' });
  assert.deepEqual(mobileTaskBudget({ plannedMinor: 0n, plannedUnknown: 0 }), {
    label: `预算 ${yen.format(0n)}`, pending: '',
  });
  assert.deepEqual(mobileTaskBudget({ plannedMinor: 1200n, plannedUnknown: 2 }), {
    label: `预算 ${yen.format(1200n)}（2 项参考价待定）`, pending: '2 项参考价待定',
  });
  assert.deepEqual(mobileTaskBudget({ plannedMinor: null, plannedUnknown: 1 }), {
    label: '预算 —（1 项参考价待定）', pending: '1 项参考价待定',
  });
});
