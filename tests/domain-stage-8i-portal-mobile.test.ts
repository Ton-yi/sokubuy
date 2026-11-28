import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, summarizePortalTasks } from '../src/lib/customer-portal.ts';
import { activePortalSecondaryFilters, compactPortalSummary, groupPortalMobileTasks, isPortalSheetOpen,
  MOBILE_PORTAL_MEDIA_QUERY, nextPortalAddDraft, resolvePortalScene } from '../src/lib/customer-portal-mobile.ts';
import type { TaskEntryBooth, TaskEntryHall } from '../src/lib/task-entry.ts';
import type { ManagedTask } from '../src/lib/task-management.ts';

const first = '2026-12-30';
const last = '2026-12-31';
function task(taskId: string, boothCode: string, overrides: Partial<ManagedTask['row']> = {}): ManagedTask {
  return {
    row: { taskId, requestId: taskId, itemName: taskId, eventDay: first, eventMapId: '', eventBoothId: boothCode,
      venueName: '馆2', hallName: '厅2', boothCode, customerName: '客户', customerRef: 'customer', priority: 'normal',
      quantityRequested: 1, unitLabel: '', maxUnitPriceMinor: null, boothURL: null, note: null, boothCustomerNote: null,
      resultStatus: 'not_recorded', executionStatus: 'assigned', ...overrides },
    state: { taskId, version: '1', executionStatus: 'assigned', resultStatus: 'not_recorded', purchase: null, provisional: null },
  };
}
function booth(code: string, prefix: string, number: number, suffix = ''): TaskEntryBooth {
  return { id: code, code, prefix, number, suffix };
}
const hall: TaskEntryHall = { id: 'hall', day: first, name: '厅2', venueName: '馆2', mapId: 'map',
  booths: [booth('A10', 'A', 10), booth('A2b', 'A', 2, 'b'), booth('A2a', 'A', 2, 'a'), booth('B1', 'B', 1)] };

test('group filtered tasks by chronological day, venue and hall, map prefix/number/suffix, then unmatched code', () => {
  const joined = task('joined', 'A2ab', { eventBoothId: 'pair', joinedBoothIds: ['A2a', 'A2b'],
    joinedBoothCodes: ['A2a', 'A2b'], hallName: '旧展厅名', boothInfoUrl: null });
  const recorded = task('recorded', 'A2ab', { ...joined.row, taskId: 'recorded',
    boothName: '社团', boothInfoUrl: 'https://example.org/info' });
  recorded.state.resultStatus = 'partial';
  const tasks = [task('undated', 'C', { eventDay: null }), task('later', 'C', { eventDay: last }),
    task('venue', 'Z', { venueName: '馆10', hallName: '厅1' }), task('hall', 'Z', { hallName: '厅10' }),
    task('b', 'B1'), task('10', 'A10'), task('unknown10', '01-10'), task('unknown2', '01-2'),
    task('2b', 'A2b'), joined, recorded];
  const days = groupPortalMobileTasks(tasks, [hall]);
  assert.deepEqual(days.map(d => d.day), [first, last, null]);
  assert.deepEqual(days[0].halls.map(h => [h.venue, h.name]), [['馆2', '厅2'], ['馆2', '厅10'], ['馆10', '厅1']]);
  const section = days[0].halls[0];
  assert.equal(section.count, 7);
  assert.equal(section.hall, hall);
  assert.deepEqual(section.booths.map(b => b.code), ['A2ab', 'A2b', 'A10', 'B1', '01-2', '01-10']);
  const pair = section.booths[0];
  assert.equal(pair.joined, true);
  assert.deepEqual(pair.joinedBoothCodes, ['A2a', 'A2b']);
  assert.equal(pair.booth, hall.booths[2]);
  assert.equal(pair.name, '社团');
  assert.equal(pair.infoUrl, 'https://example.org/info');
  assert.deepEqual(pair.tasks, [joined, recorded]);
  assert.equal(pair.recorded, 1);
  assert.deepEqual(groupPortalMobileTasks([], [hall]), []);
});

test('same-name halls keep distinct map identity and unmatched rows never gain a quick-add booth', () => {
  const other = { ...hall, id: 'other', mapId: 'other-map', booths: [] };
  const days = groupPortalMobileTasks([task('mapped', 'X', { eventMapId: 'other-map' }),
    task('unmatched', 'X'), task('known', 'A10')], [hall, other]);
  assert.deepEqual(days[0].halls.map(h => h.hall?.id), ['other', undefined, 'hall']);
  assert.equal(days[0].halls[1].booths[0].booth, undefined);
});

test('row URL clearing takes precedence over the catalog and legacy joined rows use the joined link', () => {
  const base = { ...hall.booths[2], boothInfoUrl: 'https://example.org/single', joinedBooth: {
    id: 'pair', code: 'A2ab', boothIds: ['A2a', 'A2b'], boothCodes: ['A2a', 'A2b'],
    hasTasks: true, boothInfoUrl: 'https://example.org/joined',
  } } satisfies TaskEntryBooth;
  const location = { ...hall, booths: [base] };
  const legacy = task('legacy', 'A2ab', { joinedBoothIds: ['A2a', 'A2b'] });
  const url = () => groupPortalMobileTasks([legacy], [location])[0].halls[0].booths[0].infoUrl;
  assert.equal(url(), 'https://example.org/joined');
  legacy.row.boothInfoUrl = null;
  assert.equal(url(), null);
});

test('secondary filter count includes undated, counts only day and hall', () => {
  assert.equal(activePortalSecondaryFilters('', ''), 0);
  assert.equal(activePortalSecondaryFilters('undated', ''), 1);
  assert.equal(activePortalSecondaryFilters('', 'hall'), 1);
  assert.equal(activePortalSecondaryFilters(first, 'hall'), 2);
});

test('mobile navigation returns immediately when a booth loses its detail', () => {
  assert.equal(isPortalSheetOpen('booth', true), true);
  assert.equal(isPortalSheetOpen('booth', false), false);
  assert.equal(isPortalSheetOpen('none', false), false);
  assert.equal(isPortalSheetOpen('none', true), false);
  assert.equal(isPortalSheetOpen('add', false), false);
  assert.equal(isPortalSheetOpen('add', true), true);
  assert.equal(isPortalSheetOpen('task', true), true);
});

test('compact metrics handle empty totals, unknown prices, zero and large exact yen amounts', () => {
  const empty = summarizePortalTasks([]);
  const metrics = compactPortalSummary({ ...empty, total: 3, boothCount: 2, recorded: 2,
    plannedMinor: 9007199254740993n, actualMinor: 0n });
  assert.equal(metrics.count, '需求 3 项 · 2 摊');
  assert.equal(metrics.progress, 67);
  assert.match(metrics.planned, /9,007,199,254,740,993$/);
  assert.match(metrics.actual, /[¥￥]0$/u);
  assert.equal(compactPortalSummary(empty).progress, 0);
  assert.equal(compactPortalSummary({ ...empty, plannedMinor: null }).planned, '预算 —');
});

test('continuous add starts an independent clean draft in the selected day and hall under each priority policy', () => {
  for (const priority of ['optional', 'required', 'hidden'] as const) {
    const policy = { ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, priority };
    const previous = nextPortalAddDraft(first, 'hall', 4, policy);
    previous.products[0].name = '已提交';
    previous.demandImages.push('submitted-image');
    for (const day of [first, null]) {
      const next = nextPortalAddDraft(day, previous.hallId, previous.nextId, policy);
      assert.deepEqual(next, { day, hallId: 'hall', boothValue: '', products: [{ id: 5, name: '', quantity: '1', price: '', cap: '' }],
        nextId: 6, priority: priority === 'optional' ? 'normal' : '', note: '', demandImages: [], error: '',
        attempt: undefined, dirty: false, submitting: false });
    }
    assert.equal(previous.products[0].name, '已提交');
    assert.deepEqual(previous.demandImages, ['submitted-image']);
  }
});

test('mobile media query resolves expressive through 859px and crisp from 860px', () => {
  assert.equal(MOBILE_PORTAL_MEDIA_QUERY, '(max-width: 859px)');
  const maxWidth = Number(MOBILE_PORTAL_MEDIA_QUERY.match(/(\d+)px/)![1]);
  for (const width of [320, 859, 860, 959, 960, 1280]) {
    assert.equal(resolvePortalScene(width <= maxWidth), width < 860 ? 'expressive' : 'crisp');
  }
});
