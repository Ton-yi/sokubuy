import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_DIRECTORY_SORT,
  DEFAULT_DIRECTORY_VIEW,
  DIRECTORY_TIMELINE_STORAGE_KEY,
  DIRECTORY_VIEWS,
  DIRECTORY_VIEW_STORAGE_KEY,
  availableDirectoryViews,
  directoryEntryDate,
  directoryEntryRecordTotal,
  directoryViewHref,
  effectiveDirectoryView,
  isDirectoryView,
  normalizeDirectoryView,
  readDirectoryViewFromSearch,
  readStoredDirectoryTimeline,
  readStoredDirectoryView,
  resolveInitialDirectoryView,
  sortDirectoryEntries,
  toggleDirectorySort,
  writeStoredDirectoryTimeline,
  writeStoredDirectoryView,
  type DirectorySortableEntry,
} from '../src/lib/directory-view-prefs.ts';

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
}

test('directory view guard accepts grid and list and normalizes legacy cards/split to grid', () => {
  assert.deepEqual(DIRECTORY_VIEWS, ['grid', 'list']);
  assert.equal(DEFAULT_DIRECTORY_VIEW, 'grid');
  assert.equal(isDirectoryView('grid'), true);
  assert.equal(isDirectoryView('list'), true);
  assert.equal(isDirectoryView('cards'), false);
  assert.equal(isDirectoryView('split'), false);
  assert.equal(isDirectoryView(null), false);
  assert.equal(isDirectoryView(1), false);

  assert.equal(normalizeDirectoryView('grid'), 'grid');
  assert.equal(normalizeDirectoryView('cards'), 'grid');
  assert.equal(normalizeDirectoryView('split'), 'grid');
  assert.equal(normalizeDirectoryView('list'), 'list');
  assert.equal(normalizeDirectoryView('table'), null);
});

test('stored preference uses the versioned key, migrates legacy values, and ignores invalid or failing storage', () => {
  const storage = memoryStorage();
  assert.equal(readStoredDirectoryView(storage), null);
  assert.equal(writeStoredDirectoryView(storage, 'list'), true);
  assert.equal(storage.values.get(DIRECTORY_VIEW_STORAGE_KEY), 'list');
  assert.equal(readStoredDirectoryView(storage), 'list');
  storage.values.set(DIRECTORY_VIEW_STORAGE_KEY, 'split');
  assert.equal(readStoredDirectoryView(storage), 'grid');
  storage.values.set(DIRECTORY_VIEW_STORAGE_KEY, 'cards');
  assert.equal(readStoredDirectoryView(storage), 'grid');
  storage.values.set(DIRECTORY_VIEW_STORAGE_KEY, 'mosaic');
  assert.equal(readStoredDirectoryView(storage), null);
  assert.equal(readStoredDirectoryView(undefined), null);
  const throwing = {
    getItem: () => { throw new Error('denied'); },
    setItem: () => { throw new Error('quota'); },
  };
  assert.equal(readStoredDirectoryView(throwing), null);
  assert.equal(writeStoredDirectoryView(throwing, 'grid'), false);

  assert.equal(readStoredDirectoryTimeline(storage), false);
  assert.equal(writeStoredDirectoryTimeline(storage, true), true);
  assert.equal(storage.values.get(DIRECTORY_TIMELINE_STORAGE_KEY), 'on');
  assert.equal(readStoredDirectoryTimeline(storage), true);
  assert.equal(writeStoredDirectoryTimeline(throwing, true), false);
});

test('URL view parameter is read with or without the leading question mark and maps legacy split/cards', () => {
  assert.equal(readDirectoryViewFromSearch('?view=split'), 'grid');
  assert.equal(readDirectoryViewFromSearch('?view=cards'), 'grid');
  assert.equal(readDirectoryViewFromSearch('?view=grid'), 'grid');
  assert.equal(readDirectoryViewFromSearch('a=1&view=list'), 'list');
  assert.equal(readDirectoryViewFromSearch('?view=table'), null);
  assert.equal(readDirectoryViewFromSearch(''), null);
});

test('URL sync sets ?view= and preserves other parameters and the #team hash route', () => {
  assert.equal(
    directoryViewHref('https://s.bbeday.cc/#team/11111111-1111-4111-8111-111111111111', 'list'),
    '/?view=list#team/11111111-1111-4111-8111-111111111111',
  );
  assert.equal(
    directoryViewHref('https://s.bbeday.cc/app/?lang=ja&view=cards#team/abc', 'grid'),
    '/app/?lang=ja&view=grid#team/abc',
  );
  assert.equal(directoryViewHref('/?view=split#environment', 'grid'), '/?view=grid#environment');
});

test('initial view prefers the URL, then local storage, then grid', () => {
  const storage = memoryStorage({ [DIRECTORY_VIEW_STORAGE_KEY]: 'list' });
  assert.equal(resolveInitialDirectoryView({ search: '?view=split', storage }), 'grid');
  assert.equal(resolveInitialDirectoryView({ search: '?view=cards', storage }), 'grid');
  assert.equal(resolveInitialDirectoryView({ search: '', storage }), 'list');
  assert.equal(resolveInitialDirectoryView({ search: '?view=bad', storage: memoryStorage() }), 'grid');
  assert.equal(resolveInitialDirectoryView({ search: '', storage: undefined }), 'grid');
});

test('both wide and narrow viewports expose grid and list and map legacy split to grid', () => {
  assert.deepEqual(availableDirectoryViews({ narrow: false }), ['grid', 'list']);
  assert.deepEqual(availableDirectoryViews({ narrow: true }), ['grid', 'list']);
  assert.equal(effectiveDirectoryView('split', { narrow: true }), 'grid');
  assert.equal(effectiveDirectoryView('split', { narrow: false }), 'grid');
  assert.equal(effectiveDirectoryView('cards', { narrow: true }), 'grid');
  assert.equal(effectiveDirectoryView('list', { narrow: true }), 'list');
});

test('sort toggling flips the active column and starts record counts descending', () => {
  assert.deepEqual(DEFAULT_DIRECTORY_SORT, { key: 'status', direction: 'asc' });
  assert.deepEqual(toggleDirectorySort(DEFAULT_DIRECTORY_SORT, 'status'), { key: 'status', direction: 'desc' });
  assert.deepEqual(toggleDirectorySort({ key: 'status', direction: 'desc' }, 'status'), { key: 'status', direction: 'asc' });
  assert.deepEqual(toggleDirectorySort(DEFAULT_DIRECTORY_SORT, 'records'), { key: 'records', direction: 'desc' });
  assert.deepEqual(toggleDirectorySort(DEFAULT_DIRECTORY_SORT, 'date'), { key: 'date', direction: 'asc' });
  assert.deepEqual(toggleDirectorySort({ key: 'records', direction: 'desc' }, 'name'), { key: 'name', direction: 'asc' });
});

const counts = (tasks: number, purchases = 0, settlements = 0) => ({ tasks, purchases, settlements });
const entries: DirectorySortableEntry[] = [
  { id: 'e1', name: '冬季即卖会 10', status: 'archived', startsAt: null, days: ['2026-12-30'], recordCounts: counts(4, 2, 1) },
  { id: 'e2', name: '冬季即卖会 2', status: 'active', startsAt: null, days: ['2026-08-10', '2026-08-11'], recordCounts: counts(0) },
  { id: 'e3', name: 'Autumn Fair', status: 'draft', startsAt: '2026-10-01T01:00:00Z', days: [] },
  { id: 'e4', name: '春季场', status: 'prepared', startsAt: null, days: [], recordCounts: counts(1, 1, 0) },
];
const ids = (list: readonly DirectorySortableEntry[]) => list.map(entry => entry.id);

test('date and record helpers fall back to startsAt and report missing values', () => {
  assert.equal(directoryEntryDate(entries[1]), Date.parse('2026-08-10T00:00:00+09:00'));
  assert.equal(directoryEntryDate(entries[2]), Date.parse('2026-10-01T01:00:00Z'));
  assert.equal(directoryEntryDate(entries[3]), null);
  assert.equal(directoryEntryRecordTotal(entries[0]), 7);
  assert.equal(directoryEntryRecordTotal(entries[2]), null);
});

test('status sort follows the lifecycle order in both directions', () => {
  assert.deepEqual(ids(sortDirectoryEntries(entries, { key: 'status', direction: 'asc' })), ['e2', 'e4', 'e3', 'e1']);
  assert.deepEqual(ids(sortDirectoryEntries(entries, { key: 'status', direction: 'desc' })), ['e1', 'e3', 'e4', 'e2']);
});

test('date sort keeps undated activities last in both directions', () => {
  assert.deepEqual(ids(sortDirectoryEntries(entries, { key: 'date', direction: 'asc' })), ['e2', 'e3', 'e1', 'e4']);
  assert.deepEqual(ids(sortDirectoryEntries(entries, { key: 'date', direction: 'desc' })), ['e1', 'e3', 'e2', 'e4']);
});

test('name sort uses natural numeric collation', () => {
  const sorted = ids(sortDirectoryEntries(entries, { key: 'name', direction: 'asc' }));
  assert.ok(sorted.indexOf('e2') < sorted.indexOf('e1'), '「2」排在「10」之前');
  const reversed = ids(sortDirectoryEntries(entries, { key: 'name', direction: 'desc' }));
  assert.deepEqual(reversed, [...sorted].reverse());
});

test('record sort keeps activities without loaded counts last', () => {
  assert.deepEqual(ids(sortDirectoryEntries(entries, { key: 'records', direction: 'desc' })), ['e1', 'e4', 'e2', 'e3']);
  assert.deepEqual(ids(sortDirectoryEntries(entries, { key: 'records', direction: 'asc' })), ['e2', 'e4', 'e1', 'e3']);
});

test('sorting never mutates the input array', () => {
  const before = ids(entries);
  sortDirectoryEntries(entries, { key: 'name', direction: 'desc' });
  assert.deepEqual(ids(entries), before);
});
