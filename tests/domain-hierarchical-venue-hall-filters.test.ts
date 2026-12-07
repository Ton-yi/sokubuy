import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import {
  TASK_FILTER_NO_DAY,
  buildVenueHallFilterGroups,
  filterFilterPopoverGroups,
  formatGroupedMultiFilterTrigger,
  getFilterGroupCheckState,
  parseHallFilterKey,
  shouldShowDayFilter,
  shouldShowHallFilter,
  toggleFilterGroupValues,
  type FilterPopoverGroup,
} from '../src/lib/task-management-filters.ts';

function hallKey(venue: string, hall: string): string {
  return JSON.stringify([venue, hall]);
}

test('shouldShowDayFilter hides for <= 1 dated day without undated orphans or active selection', () => {
  // 0 days, no undated, no active selection -> hide
  assert.equal(shouldShowDayFilter({ days: [], hasUndated: false, selectedDay: '' }), false);
  assert.equal(shouldShowDayFilter({ days: [], hasUndated: false, selectedDay: 'all' }), false);

  // 1 day (even with duplicates), no undated, no active selection -> hide
  assert.equal(shouldShowDayFilter({ days: ['2026-12-29'], hasUndated: false, selectedDay: '' }), false);
  assert.equal(shouldShowDayFilter({ days: ['2026-12-29', '2026-12-29'], hasUndated: false, selectedDay: 'all' }), false);

  // >= 2 distinct days -> show
  assert.equal(shouldShowDayFilter({ days: ['2026-12-29', '2026-12-30'], hasUndated: false, selectedDay: '' }), true);

  // <= 1 day WITH undated orphan task (via flag or null entry in days) -> show
  assert.equal(shouldShowDayFilter({ days: ['2026-12-29'], hasUndated: true, selectedDay: '' }), true);
  assert.equal(shouldShowDayFilter({ days: ['2026-12-29', null], hasUndated: false, selectedDay: '' }), true);
  assert.equal(shouldShowDayFilter({ days: [], hasUndated: true, selectedDay: '' }), true);

  // <= 1 day WITH residual active day filter -> show so user can inspect and clear it
  assert.equal(shouldShowDayFilter({ days: ['2026-12-29'], hasUndated: false, selectedDay: '2026-12-29' }), true);
  assert.equal(shouldShowDayFilter({ days: ['2026-12-29'], hasUndated: false, selectedDay: TASK_FILTER_NO_DAY }), true);
});

test('shouldShowHallFilter hides for <= 1 hall without unlocated orphans or active selection', () => {
  const h1 = hallKey('東京ビッグサイト', '東1ホール');
  const h2 = hallKey('東京ビッグサイト', '東2ホール');
  const hNoVenue = hallKey('', '第一展示場');
  const hUnlocated = hallKey('', '');

  // 0 halls -> hide
  assert.equal(shouldShowHallFilter({ hallKeys: [], selectedHalls: [] }), false);

  // 1 hall (with duplicates) -> hide
  assert.equal(shouldShowHallFilter({ hallKeys: [h1], selectedHalls: [] }), false);
  assert.equal(shouldShowHallFilter({ hallKeys: [h1, h1], selectedHalls: [] }), false);
  assert.equal(shouldShowHallFilter({ hallKeys: [hNoVenue], selectedHalls: [] }), false);

  // >= 2 distinct halls -> show
  assert.equal(shouldShowHallFilter({ hallKeys: [h1, h2], selectedHalls: [] }), true);

  // 1 hall + unlocated orphan task (via key or flag) -> show
  assert.equal(shouldShowHallFilter({ hallKeys: [h1, hUnlocated], selectedHalls: [] }), true);
  assert.equal(shouldShowHallFilter({ hallKeys: [h1], hasUnlocated: true, selectedHalls: [] }), true);
  assert.equal(shouldShowHallFilter({ hallKeys: [hUnlocated], selectedHalls: [] }), true);

  // 1 hall WITH residual active hall selection -> show
  assert.equal(shouldShowHallFilter({ hallKeys: [h1], selectedHalls: [h1] }), true);
  // 'all' sentinel is treated as empty selection
  assert.equal(shouldShowHallFilter({ hallKeys: [h1], selectedHalls: ['all'] }), false);
});

test('parseHallFilterKey and buildVenueHallFilterGroups organize venues cleanly and place ungrouped orphans last', () => {
  assert.deepEqual(parseHallFilterKey(hallKey('東京ビッグサイト', '東1ホール')), {
    venueName: '東京ビッグサイト',
    hallName: '東1ホール',
    isUnlocated: false,
  });
  assert.deepEqual(parseHallFilterKey(hallKey('', '')), {
    venueName: '',
    hallName: '',
    isUnlocated: true,
  });

  const groups = buildVenueHallFilterGroups([
    { key: hallKey('幕張メッセ', '2ホール'), venueName: '幕張メッセ', hallName: '2ホール', count: 2 },
    { key: hallKey('東京ビッグサイト', '東2ホール'), venueName: '東京ビッグサイト', hallName: '東2ホール', count: 3 },
    { key: hallKey('東京ビッグサイト', '東1ホール'), venueName: '東京ビッグサイト', hallName: '東1ホール', count: 4 },
    { key: hallKey('東京ビッグサイト', '東1ホール'), venueName: '東京ビッグサイト', hallName: '東1ホール', count: 1 },
    { key: hallKey('幕張メッセ', '1ホール'), venueName: '幕張メッセ', hallName: '1ホール', count: 5 },
    { key: hallKey('', ''), venueName: '', hallName: '', count: 1 },
    { key: hallKey('', '特設会場'), venueName: '', hallName: '特設会場', count: 2 },
  ], {
    selectedHalls: [hallKey('幕張メッセ', '3ホール')],
    unlocatedLabel: '未指定展厅',
  });

  // Named venues come first; ungrouped/no-venue group is always last
  assert.equal(groups.length, 3);
  assert.equal(groups[2].id, '__ungrouped__');
  assert.equal(groups[2].muted, true);
  assert.equal(groups[2].count, 3);
  // Named no-venue hall precedes muted unlocated item inside fallback group
  assert.deepEqual(groups[2].options.map(o => ({ label: o.label, count: o.count, muted: Boolean(o.muted) })), [
    { label: '特設会場', count: 2, muted: false },
    { label: '未指定展厅', count: 1, muted: true },
  ]);

  const bigSight = groups.find(g => g.label === '東京ビッグサイト');
  assert.ok(bigSight);
  assert.equal(bigSight.count, 8);
  assert.deepEqual(bigSight.options.map(o => ({ label: o.label, fullLabel: o.fullLabel, count: o.count })), [
    { label: '東1ホール', fullLabel: '東京ビッグサイト · 東1ホール', count: 5 },
    { label: '東2ホール', fullLabel: '東京ビッグサイト · 東2ホール', count: 3 },
  ]);

  const makuhari = groups.find(g => g.label === '幕張メッセ');
  assert.ok(makuhari);
  assert.equal(makuhari.count, 7);
  // Residual selected hall not in current items is preserved with count 0
  assert.deepEqual(makuhari.options.map(o => ({ label: o.label, count: o.count })), [
    { label: '1ホール', count: 5 },
    { label: '2ホール', count: 2 },
    { label: '3ホール', count: 0 },
  ]);
});

test('parent venue tri-state check calculation and unchecked/indeterminate/checked toggle math', () => {
  const bs1 = hallKey('東京ビッグサイト', '東1ホール');
  const bs2 = hallKey('東京ビッグサイト', '東2ホール');
  const bs3 = hallKey('東京ビッグサイト', '西1ホール');
  const mk1 = hallKey('幕張メッセ', '1ホール');
  const bigSightHalls = [bs1, bs2, bs3];

  // Unchecked -> select all in venue (preserving other venues)
  assert.equal(getFilterGroupCheckState([mk1], bigSightHalls), 'unchecked');
  const afterAll = toggleFilterGroupValues([mk1], bigSightHalls);
  assert.deepEqual(afterAll, [mk1, bs1, bs2, bs3]);
  assert.equal(getFilterGroupCheckState(afterAll, bigSightHalls), 'checked');

  // Checked -> deselect all in venue (preserving other venues)
  const afterClear = toggleFilterGroupValues(afterAll, bigSightHalls);
  assert.deepEqual(afterClear, [mk1]);
  assert.equal(getFilterGroupCheckState(afterClear, bigSightHalls), 'unchecked');

  // Indeterminate -> clicking parent promotes to full venue selection without duplicating
  const partial = [mk1, bs2];
  assert.equal(getFilterGroupCheckState(partial, bigSightHalls), 'indeterminate');
  const afterPromote = toggleFilterGroupValues(partial, bigSightHalls);
  assert.deepEqual(afterPromote, [mk1, bs2, bs1, bs3]);
  assert.equal(getFilterGroupCheckState(afterPromote, bigSightHalls), 'checked');
});

test('filterFilterPopoverGroups expands all halls on venue match and keeps parent context on hall match', () => {
  const groups: FilterPopoverGroup[] = [
    {
      id: 'venue:東京ビッグサイト',
      label: '東京ビッグサイト',
      count: 10,
      options: [
        { value: hallKey('東京ビッグサイト', '東1ホール'), label: '東1ホール', fullLabel: '東京ビッグサイト · 東1ホール', count: 6 },
        { value: hallKey('東京ビッグサイト', '西1ホール'), label: '西1ホール', fullLabel: '東京ビッグサイト · 西1ホール', count: 4 },
      ],
    },
    {
      id: 'venue:幕張メッセ',
      label: '幕張メッセ',
      count: 5,
      options: [
        { value: hallKey('幕張メッセ', '1ホール'), label: '1ホール', fullLabel: '幕張メッセ · 1ホール', count: 3 },
        { value: hallKey('幕張メッセ', '2ホール'), label: '2ホール', fullLabel: '幕張メッセ · 2ホール', count: 2 },
      ],
    },
  ];

  // Empty query returns all groups untouched
  assert.equal(filterFilterPopoverGroups(groups, '  ').length, 2);

  // Matching parent venue name expands ALL its halls
  const venueHit = filterFilterPopoverGroups(groups, 'ビッグサイト');
  assert.equal(venueHit.length, 1);
  assert.equal(venueHit[0].group.label, '東京ビッグサイト');
  assert.equal(venueHit[0].matchedGroup, true);
  assert.deepEqual(venueHit[0].options.map(o => o.label), ['東1ホール', '西1ホール']);

  // Matching child hall name retains parent venue header with only matching child(ren)
  const hallHit = filterFilterPopoverGroups(groups, '東1');
  assert.equal(hallHit.length, 1);
  assert.equal(hallHit[0].group.label, '東京ビッグサイト');
  assert.equal(hallHit[0].matchedGroup, false);
  assert.deepEqual(hallHit[0].options.map(o => o.label), ['東1ホール']);

  // Cross-venue child keyword ("1ホール") matches relevant children under both venue headers
  const crossHit = filterFilterPopoverGroups(groups, '1ホール');
  assert.equal(crossHit.length, 2);
  assert.deepEqual(crossHit[0].options.map(o => o.label), ['東1ホール', '西1ホール']);
  assert.deepEqual(crossHit[1].options.map(o => o.label), ['1ホール']);

  // Matching fullLabel ("幕張メッセ · 2ホール") narrows to that specific child
  const fullHit = filterFilterPopoverGroups(groups, '幕張メッセ · 2');
  assert.equal(fullHit.length, 1);
  assert.deepEqual(fullHit[0].options.map(o => o.label), ['2ホール']);

  // No match returns empty array
  assert.deepEqual(filterFilterPopoverGroups(groups, 'インテックス'), []);
});

test('formatGroupedMultiFilterTrigger prefers clean short hall names and collapses fully selected multi-hall venues', () => {
  const bs1 = hallKey('東京ビッグサイト', '東1ホール');
  const bs2 = hallKey('東京ビッグサイト', '東2ホール');
  const mk1 = hallKey('幕張メッセ', '1ホール');
  const mk2 = hallKey('幕張メッセ', '2ホール');
  const trc1 = hallKey('TRC 東京流通センター', '第一展示場');

  const multiVenueGroups: FilterPopoverGroup[] = [
    {
      id: 'venue:東京ビッグサイト',
      label: '東京ビッグサイト',
      count: 10,
      options: [
        { value: bs1, label: '東1ホール', fullLabel: '東京ビッグサイト · 東1ホール', count: 6 },
        { value: bs2, label: '東2ホール', fullLabel: '東京ビッグサイト · 東2ホール', count: 4 },
      ],
    },
    {
      id: 'venue:幕張メッセ',
      label: '幕張メッセ',
      count: 5,
      options: [
        { value: mk1, label: '1ホール', fullLabel: '幕張メッセ · 1ホール', count: 3 },
        { value: mk2, label: '2ホール', fullLabel: '幕張メッセ · 2ホール', count: 2 },
      ],
    },
    {
      id: 'venue:TRC 東京流通センター',
      label: 'TRC 東京流通センター',
      count: 2,
      options: [
        { value: trc1, label: '第一展示場', fullLabel: 'TRC 東京流通センター · 第一展示場', count: 2 },
      ],
    },
  ];

  // 0 selected -> allLabel
  assert.deepEqual(formatGroupedMultiFilterTrigger([], multiVenueGroups, '全部展厅'), {
    isAll: true,
    selectedCount: 0,
    primaryLabel: '全部展厅',
    fullText: '全部展厅',
  });

  // Partial selection of 1 hall -> clean short hall name + full venue·hall tooltip
  assert.deepEqual(formatGroupedMultiFilterTrigger([bs1], multiVenueGroups, '全部展厅'), {
    isAll: false,
    selectedCount: 1,
    primaryLabel: '東1ホール',
    fullText: '東1ホール',
    tooltip: '東京ビッグサイト · 東1ホール',
    badgeCount: 6,
  });

  // Single-hall venue selected (< 2 halls in TRC) -> keeps short hall name instead of long venue name
  assert.deepEqual(formatGroupedMultiFilterTrigger([trc1], multiVenueGroups, '全部展厅'), {
    isAll: false,
    selectedCount: 1,
    primaryLabel: '第一展示場',
    fullText: '第一展示場',
    tooltip: 'TRC 東京流通センター · 第一展示場',
    badgeCount: 2,
  });

  // Cross-venue partial selection -> clean short hall names
  assert.deepEqual(formatGroupedMultiFilterTrigger([bs1, mk1], multiVenueGroups, '全部展厅'), {
    isAll: false,
    selectedCount: 2,
    primaryLabel: '東1ホール',
    countSuffix: '等 2 项',
    fullText: '東1ホール 等 2 项',
    tooltip: '東京ビッグサイト · 東1ホール、幕張メッセ · 1ホール',
  });

  // Entire multi-hall venue selected -> collapses to 1 summary unit with venue name & venue task count
  assert.deepEqual(formatGroupedMultiFilterTrigger([bs1, bs2], multiVenueGroups, '全部展厅'), {
    isAll: false,
    selectedCount: 1,
    primaryLabel: '東京ビッグサイト',
    fullText: '東京ビッグサイト',
    tooltip: '東京ビッグサイト · 東1ホール、東京ビッグサイト · 東2ホール',
    badgeCount: 10,
  });

  // Whole venue + 1 hall from another venue -> 2 summary units ("東京ビッグサイト 等 2 项")
  assert.deepEqual(formatGroupedMultiFilterTrigger([bs1, bs2, mk1], multiVenueGroups, '全部展厅'), {
    isAll: false,
    selectedCount: 2,
    primaryLabel: '東京ビッグサイト',
    countSuffix: '等 2 项',
    fullText: '東京ビッグサイト 等 2 项',
    tooltip: '東京ビッグサイト · 東1ホール、東京ビッグサイト · 東2ホール、幕張メッセ · 1ホール',
  });

  // Two whole venues -> 2 summary units ("東京ビッグサイト 等 2 项")
  assert.deepEqual(formatGroupedMultiFilterTrigger([bs1, bs2, mk1, mk2], multiVenueGroups, '全部展厅'), {
    isAll: false,
    selectedCount: 2,
    primaryLabel: '東京ビッグサイト',
    countSuffix: '等 2 项',
    fullText: '東京ビッグサイト 等 2 项',
    tooltip: '東京ビッグサイト · 東1ホール、東京ビッグサイト · 東2ホール、幕張メッセ · 1ホール、幕張メッセ · 2ホール',
  });

  // Single-venue-only event -> always prefer clean short hall names, never collapse to venue name
  const singleVenueGroups: FilterPopoverGroup[] = [multiVenueGroups[0]];
  assert.deepEqual(formatGroupedMultiFilterTrigger([bs1, bs2], singleVenueGroups, '全部展厅'), {
    isAll: false,
    selectedCount: 2,
    primaryLabel: '東1ホール',
    countSuffix: '等 2 项',
    fullText: '東1ホール 等 2 项',
    tooltip: '東京ビッグサイト · 東1ホール、東京ビッグサイト · 東2ホール',
  });
});

test('FilterPopoverSelect grouped mode renders smart short hall names, collapsed venue badges, and tooltips', async () => {
  const bs1 = hallKey('東京ビッグサイト', '東1ホール');
  const bs2 = hallKey('東京ビッグサイト', '東2ホール');
  const mk1 = hallKey('幕張メッセ', '1ホール');
  const mk2 = hallKey('幕張メッセ', '2ホール');
  const groups: FilterPopoverGroup[] = [
    {
      id: 'venue:東京ビッグサイト',
      label: '東京ビッグサイト',
      count: 10,
      options: [
        { value: bs1, label: '東1ホール', fullLabel: '東京ビッグサイト · 東1ホール', count: 6 },
        { value: bs2, label: '東2ホール', fullLabel: '東京ビッグサイト · 東2ホール', count: 4 },
      ],
    },
    {
      id: 'venue:幕張メッセ',
      label: '幕張メッセ',
      count: 5,
      options: [
        { value: mk1, label: '1ホール', fullLabel: '幕張メッセ · 1ホール', count: 3 },
        { value: mk2, label: '2ホール', fullLabel: '幕張メッセ · 2ホール', count: 2 },
      ],
    },
  ];

  const server = await createServer({
    root: process.cwd(),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });
  try {
    const mod = await server.ssrLoadModule('/src/components/FilterPopoverSelect.tsx');
    const FilterPopoverSelect = mod.default;

    const emptyHtml = renderToStaticMarkup(createElement(FilterPopoverSelect, {
      multiple: true,
      variant: 'field',
      icon: 'building',
      values: [],
      allLabel: '全部展厅',
      totalCount: 15,
      groups,
      ariaLabelPrefix: '按会场或展厅筛选',
      listboxLabel: '会场与展厅列表',
      onChange: () => {},
    }));
    assert.match(emptyHtml, />全部展厅</);
    assert.match(emptyHtml, /filter-popover-trigger__count[^>]*>15</);
    assert.doesNotMatch(emptyHtml, /data-active="true"/);

    // Single hall selected -> short hall name + hall task count + full venue·hall tooltip
    const singleHallHtml = renderToStaticMarkup(createElement(FilterPopoverSelect, {
      multiple: true,
      variant: 'field',
      icon: 'building',
      values: [bs1],
      allLabel: '全部展厅',
      totalCount: 15,
      groups,
      ariaLabelPrefix: '按会场或展厅筛选',
      listboxLabel: '会场与展厅列表',
      onChange: () => {},
    }));
    assert.match(singleHallHtml, /data-active="true"/);
    assert.match(singleHallHtml, />東1ホール</);
    assert.match(singleHallHtml, /filter-popover-trigger__count[^>]*>6</);
    assert.match(singleHallHtml, /title="東京ビッグサイト · 東1ホール"/);
    assert.doesNotMatch(singleHallHtml, /data-multi-active="true"/);

    // Whole venue selected -> collapsed to venue name + venue total count (10)
    const wholeVenueHtml = renderToStaticMarkup(createElement(FilterPopoverSelect, {
      multiple: true,
      variant: 'field',
      icon: 'building',
      values: [bs1, bs2],
      allLabel: '全部展厅',
      totalCount: 15,
      groups,
      ariaLabelPrefix: '按会场或展厅筛选',
      listboxLabel: '会场与展厅列表',
      onChange: () => {},
    }));
    assert.match(wholeVenueHtml, /data-active="true"/);
    assert.match(wholeVenueHtml, />東京ビッグサイト</);
    assert.match(wholeVenueHtml, /filter-popover-trigger__count[^>]*>10</);
    assert.match(wholeVenueHtml, /title="東京ビッグサイト · 東1ホール、東京ビッグサイト · 東2ホール"/);
    assert.doesNotMatch(wholeVenueHtml, /data-multi-active="true"/);

    // Whole venue + 1 hall in another venue -> 2 summary units ("東京ビッグサイト" + "等 2 项")
    const mixedHtml = renderToStaticMarkup(createElement(FilterPopoverSelect, {
      multiple: true,
      variant: 'field',
      icon: 'building',
      values: [bs1, bs2, mk1],
      allLabel: '全部展厅',
      totalCount: 15,
      groups,
      ariaLabelPrefix: '按会场或展厅筛选',
      listboxLabel: '会场与展厅列表',
      onChange: () => {},
    }));
    assert.match(mixedHtml, /data-active="true"/);
    assert.match(mixedHtml, /data-multi-active="true"/);
    assert.match(mixedHtml, />東京ビッグサイト</);
    assert.match(mixedHtml, /filter-popover-trigger__multi-count[^>]*>等 2 项</);
    assert.match(mixedHtml, /title="東京ビッグサイト · 東1ホール、東京ビッグサイト · 東2ホール、幕張メッセ · 1ホール"/);

    // Single-venue event -> selecting all halls stays on short hall name ("東1ホール" + "等 2 项")
    const singleVenueHtml = renderToStaticMarkup(createElement(FilterPopoverSelect, {
      multiple: true,
      variant: 'field',
      icon: 'building',
      values: [bs1, bs2],
      allLabel: '全部展厅',
      totalCount: 10,
      groups: [groups[0]],
      ariaLabelPrefix: '按会场或展厅筛选',
      listboxLabel: '会场与展厅列表',
      onChange: () => {},
    }));
    assert.match(singleVenueHtml, /data-multi-active="true"/);
    assert.match(singleVenueHtml, />東1ホール</);
    assert.match(singleVenueHtml, /filter-popover-trigger__multi-count[^>]*>等 2 项</);
  } finally {
    await server.close();
  }
});
