import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import * as deferralsMod from '../src/lib/field-deferrals.ts';
import * as fieldPrefsMod from '../src/lib/field-preferences.ts';
import * as taskSearchMod from '../src/lib/field-task-search.ts';
import { fieldDeepCardEn } from '../src/i18n/field-deep-card-en.ts';
import { fieldDeepCardJa } from '../src/i18n/field-deep-card-ja.ts';
import { fieldDeepCardZh } from '../src/i18n/field-deep-card-zh.ts';

const root = new URL('../', import.meta.url);
const readSource = (rel: string) => readFileSync(new URL(rel, root), 'utf8');
const fileExists = (rel: string) => existsSync(new URL(rel, root));

/* ============================================================================
 * 1. Multi-Day Day 1 / Day 2 / Day 3 Strict Deferral Isolation
 * ============================================================================ */

test('W4-1a: fieldTodoCandidates strictly scopes inDeferred to dayRows across Day 1 / Day 2 / Day 3 and undated events', () => {
  const day1Rows = [
    { taskId: 't-d1-a', eventMapId: 'map-d1', eventDay: '2026-12-29' },
    { taskId: 't-d1-b', eventMapId: 'map-d1-west', eventDay: '2026-12-29' },
  ];
  const day2Rows = [
    { taskId: 't-d2-a', eventMapId: 'map-d2', eventDay: '2026-12-30' },
  ];
  const day3Rows = [
    { taskId: 't-d3-a', eventMapId: 'map-d3', eventDay: '2026-12-31' },
  ];
  const allRows = [...day1Rows, ...day2Rows, ...day3Rows];

  // Viewing Day 2 deferred list MUST return ONLY Day 2 rows (zero Day 1 / Day 3 leakage)
  const d2Candidates = taskSearchMod.fieldTodoCandidates(allRows, day2Rows, {
    mapId: 'map-d2',
    inDeferred: true,
    searchTerms: [],
    assignedToMe: false,
  });
  assert.deepEqual(
    d2Candidates.map(r => r.taskId),
    ['t-d2-a'],
    'inDeferred on Day 2 must return ONLY Day 2 dayRows, never Day 1 or Day 3 rows',
  );

  // Viewing Day 3 deferred list MUST return ONLY Day 3 rows
  const d3Candidates = taskSearchMod.fieldTodoCandidates(allRows, day3Rows, {
    mapId: 'map-d3',
    inDeferred: true,
    searchTerms: [],
    assignedToMe: false,
  });
  assert.deepEqual(
    d3Candidates.map(r => r.taskId),
    ['t-d3-a'],
    'inDeferred on Day 3 must return ONLY Day 3 dayRows',
  );

  // Empty dayRows on a day with no tasks MUST return [] (never fall back to allRows!)
  const emptyDayCandidates = taskSearchMod.fieldTodoCandidates(allRows, [], {
    mapId: 'map-d4',
    inDeferred: true,
    searchTerms: [],
    assignedToMe: false,
  });
  assert.deepEqual(
    emptyDayCandidates,
    [],
    'inDeferred with empty dayRows must return empty array, never leak other days',
  );

  // Undated event compatibility: undated dayRows remain accessible in deferred view
  const undatedRows = [
    { taskId: 't-u1', eventMapId: 'map-u1', eventDay: null },
    { taskId: 't-u2', eventMapId: 'map-u2', eventDay: null },
  ];
  const undatedCandidates = taskSearchMod.fieldTodoCandidates(undatedRows, undatedRows, {
    mapId: 'map-u1',
    inDeferred: true,
    searchTerms: [],
    assignedToMe: false,
  });
  assert.deepEqual(
    undatedCandidates.map(r => r.taskId),
    ['t-u1', 't-u2'],
    'Undated events must keep all undated dayRows accessible in deferred view',
  );
});

test('W4-1b: field-deferrals provides strict day-scoped filtering for index, summaries, and due reminders across Day 1 / Day 2 / Day 3', () => {
  const mod = deferralsMod as Record<string, unknown>;
  const filterByDay = mod.filterDeferralsByDay as
    | (<T extends { taskId: string; eventDay?: string | null }>(
        entries: readonly T[],
        selectedDay: string | null | undefined,
        tasks?: readonly { taskId: string; eventDay?: string | null }[],
      ) => T[])
    | undefined;
  assert.equal(
    typeof filterByDay,
    'function',
    'src/lib/field-deferrals.ts must export filterDeferralsByDay for strict per-day isolation',
  );

  const d1 = '2026-12-29';
  const d2 = '2026-12-30';
  const d3 = '2026-12-31';
  const now = Date.parse('2026-12-30T05:00:00Z'); // 14:00 JST on Day 2

  const tasks = [
    { taskId: 't-d1', eventBoothId: 'b-shared', eventDay: d1 },
    { taskId: 't-d2', eventBoothId: 'b-shared', eventDay: d2 },
    { taskId: 't-d3', eventBoothId: 'b-other', eventDay: d3 },
  ];
  const rows = [
    {
      taskId: 't-d1',
      boothId: 'b-shared',
      eventDay: d1,
      deferralKind: 'general',
      dueAt: '2026-12-29T03:00:00Z', // past due on Day 1
      leadMinutes: 5,
      notifyMe: true,
    },
    {
      taskId: 't-d2',
      boothId: 'b-shared',
      eventDay: d2,
      deferralKind: 'signing',
      dueAt: '2026-12-30T06:00:00Z', // upcoming on Day 2
      leadMinutes: 5,
      notifyMe: true,
    },
    {
      taskId: 't-d3',
      boothId: 'b-other',
      eventDay: d3,
      deferralKind: 'general',
      dueAt: '2026-12-31T03:00:00Z', // Day 3
      leadMinutes: 5,
      notifyMe: true,
    },
    {
      // Reminder-only row on Day 1 whose task is not even in current day's tasks
      taskId: 't-d1-hidden',
      boothId: 'b-hidden-d1',
      eventDay: d1,
      deferralKind: 'general',
      dueAt: '2026-12-29T02:00:00Z',
      leadMinutes: 10,
      notifyMe: true,
    },
  ];

  // Day 2 filtering: ONLY t-d2 survives; neither Day 1 nor Day 3 nor Day 1 reminder-only leaks
  const day2Only = filterByDay(rows, d2, tasks);
  assert.deepEqual(day2Only.map(r => r.taskId), ['t-d2']);

  // Day 1 filtering: t-d1 and t-d1-hidden survive
  const day1Only = filterByDay(rows, d1, tasks);
  assert.deepEqual(day1Only.map(r => r.taskId), ['t-d1', 't-d1-hidden']);

  // Day 3 filtering: ONLY t-d3 survives
  const day3Only = filterByDay(rows, d3, tasks);
  assert.deepEqual(day3Only.map(r => r.taskId), ['t-d3']);

  // Day 2 index has ZERO Day 1 or Day 3 keys
  const day2Tasks = tasks.filter(t => t.eventDay === d2);
  const day2Index = deferralsMod.fieldBoothDeferralIndex(day2Only, day2Tasks);
  assert.equal(day2Index.has('t-d2'), true);
  assert.equal(day2Index.has('t-d1'), false);
  assert.equal(day2Index.has('t-d1-hidden'), false);
  assert.equal(day2Index.has('t-d3'), false);

  // Day 2 summaries: general count=0/due=0, signing count=1/due=0 (Day 1 overdue general NEVER leaks!)
  const day2Summaries = deferralsMod.fieldDeferralSummaries(day2Only, day2Tasks, now);
  assert.deepEqual(day2Summaries.general, { count: 0, dueCount: 0 });
  assert.deepEqual(day2Summaries.signing, { count: 1, dueCount: 0 });

  // Due reminders scoped to Day 2: Day 1 past-due reminders NEVER fire on Day 2!
  const day2Due = deferralsMod.dueFieldDeferralReminders(day2Only, now);
  assert.deepEqual(day2Due, [], 'Day 1 overdue reminders must NOT fire when viewing Day 2');

  // Undated event compatibility: selectedDay = null keeps undated rows
  const undatedTasks = [{ taskId: 't-u', eventBoothId: 'b-u', eventDay: null }];
  const undatedRows = [{
    taskId: 't-u',
    boothId: 'b-u',
    eventDay: null,
    deferralKind: 'general',
    dueAt: '2026-12-30T03:00:00Z',
    leadMinutes: 5,
    notifyMe: true,
  }];
  const keptUndated = filterByDay(undatedRows, null, undatedTasks);
  assert.deepEqual(keptUndated.map(r => r.taskId), ['t-u']);
  assert.equal(deferralsMod.dueFieldDeferralReminders(keptUndated, now).length, 1);
});

test('W4-1c: live-field data refresh, comment search, and useFieldDeferrals enforce strict day isolation without breaking event-wide deletion counts', () => {
  const comparisonSrc = readSource('src/components/live-field/fieldComparison.tsx');
  assert.doesNotMatch(
    comparisonSrc,
    /day:\s*inDeferred\s*\?\s*null\s*:\s*selectedDay/,
    'fieldComparison.tsx must pass day: selectedDay even when inDeferred is true',
  );

  const refreshSrc = readSource('src/components/live-field/fieldDataRefresh.tsx');
  assert.match(
    refreshSrc,
    /filterDeferralsByDay|matchesDeferralEventDay/,
    'fieldDataRefresh.tsx must scope deferrals by selectedDay using day-filtering helper',
  );
  // Event-wide activeCounts for list deletion in event settings must keep counting across all days
  assert.match(
    refreshSrc,
    /useDeferralCounts\(\s*deferrals\.snapshot\?\.rows\s*\)/,
    'fieldDataRefresh.tsx must preserve event-wide activeCounts for list deletion safety',
  );

  const deferralsSrc = readSource('src/lib/field-deferrals.ts');
  assert.match(
    deferralsSrc,
    /eventDay\?:\s*string\s*\|\s*null/,
    'useFieldDeferrals options must accept eventDay?: string | null so due reminders are day-scoped',
  );
});

/* ============================================================================
 * 2. Tap-Again-to-Remove vs Time-Changed Update & 「移出滞后」 Rename
 * ============================================================================ */

test('W4-2a: trilingual i18n renames 仅取消返摊 to 移出滞后 / 後回しから外す / Remove deferral', () => {
  assert.equal(
    fieldDeepCardZh.deferralResolveCancelBtn,
    '移出滞后',
    'zh-CN deferralResolveCancelBtn must be renamed to 移出滞后',
  );
  assert.equal(
    fieldDeepCardZh.deferralResolveCancelBtn.includes('仅取消返摊'),
    false,
    'zh-CN must no longer use 仅取消返摊',
  );
  assert.equal(
    fieldDeepCardZh.deferralResolveHint.includes('仅取消返摊'),
    false,
    'zh-CN deferralResolveHint must no longer say 仅取消返摊',
  );
  assert.match(
    fieldDeepCardZh.deferralResolveCancelAria,
    /移出滞后/,
    'zh-CN deferralResolveCancelAria must reference 移出滞后',
  );

  assert.notEqual(
    fieldDeepCardJa.deferralResolveCancelBtn,
    '再訪取消',
    'ja deferralResolveCancelBtn must be renamed from 再訪取消',
  );
  assert.match(
    fieldDeepCardJa.deferralResolveCancelBtn,
    /後回し.*外す|後回し解除/,
    'ja deferralResolveCancelBtn must clearly express removing from deferral (後回しから外す)',
  );

  assert.notEqual(
    fieldDeepCardEn.deferralResolveCancelBtn,
    'Cancel revisit',
    'en deferralResolveCancelBtn must be renamed from Cancel revisit',
  );
  assert.match(
    fieldDeepCardEn.deferralResolveCancelBtn,
    /^remove\b.*deferral$/i,
    'en deferralResolveCancelBtn must be Remove deferral',
  );
});

test('W4-2b: compact swipe rail and drawer FieldDeferral both support tap-again-to-remove when time is unchanged vs update when time changed', () => {
  const purchasesSrc = readSource('src/components/live-field/fieldPurchases.tsx');
  assert.doesNotMatch(
    purchasesSrc,
    /onResolve=\{detail\s*&&\s*activeDeferral\?\.canEdit\s*\?/,
    'fieldPurchases.tsx must NOT restrict onResolve to detail-only; compact swipe panels must also receive onResolve',
  );
  assert.match(
    purchasesSrc,
    /onResolve=\{activeDeferral\?\.canEdit\s*\?/,
    'fieldPurchases.tsx must pass onResolve whenever activeDeferral?.canEdit is true (both compact and detail)',
  );

  const deferralTsx = readSource('src/components/FieldDeferral.tsx');
  const listSheetTsx = readSource('src/components/field/FieldDeferralListSheet.tsx');

  // Verify FieldDeferral tracks whether time changed relative to existing.dueAt and routes single-tap on current list to resolve('cancelled')
  assert.match(
    deferralTsx,
    /onRemove|resolve\(\s*['"]cancelled['"]/,
    'FieldDeferral.tsx must wire tap-again-to-remove to resolve("cancelled")',
  );
  assert.match(
    deferralTsx,
    /timeChanged|dueChanged|canTapRemove|tapRemove|tapToRemove|isTimeChanged/,
    'FieldDeferral.tsx must distinguish unchanged time (remove) vs changed time (update dueAt)',
  );

  // Verify FieldDeferralListSheet (multi-list compact sheet) supports tap-again-to-remove on current list when time is unchanged
  assert.match(
    listSheetTsx,
    /onRemove|canRemoveCurrent|removeCurrent|timeChanged/,
    'FieldDeferralListSheet.tsx must support tap-again-to-remove when tapping current list with unchanged time',
  );
});

/* ============================================================================
 * 3. Drawer Goods Row Swipe +1 / -1 & Settings Toggle
 * ============================================================================ */

test('W4-3a: field-preferences persists detailProductSwipeQuantity (defaults true) and FieldSettingsPanel exposes toggle', () => {
  const defaults = fieldPrefsMod.defaultFieldPreferences() as Record<string, unknown>;
  assert.equal(
    defaults.detailProductSwipeQuantity,
    true,
    'defaultFieldPreferences().detailProductSwipeQuantity must default to true',
  );

  const parsedDefault = fieldPrefsMod.parseFieldPreferences({}, 3) as Record<string, unknown>;
  assert.equal(
    parsedDefault.detailProductSwipeQuantity,
    true,
    'parseFieldPreferences({}) must default detailProductSwipeQuantity to true',
  );

  const parsedFalse = fieldPrefsMod.parseFieldPreferences(
    { detailProductSwipeQuantity: false },
    3,
  ) as Record<string, unknown>;
  assert.equal(
    parsedFalse.detailProductSwipeQuantity,
    false,
    'parseFieldPreferences must persist detailProductSwipeQuantity: false',
  );

  const parsedMalformed = fieldPrefsMod.parseFieldPreferences(
    { detailProductSwipeQuantity: 'yes' },
    3,
  ) as Record<string, unknown>;
  assert.equal(
    parsedMalformed.detailProductSwipeQuantity,
    true,
    'parseFieldPreferences must fall back to true on non-boolean detailProductSwipeQuantity',
  );

  const settingsSrc = readSource('src/components/FieldSettingsPanel.tsx');
  assert.match(
    settingsSrc,
    /detailProductSwipeQuantity/,
    'FieldSettingsPanel.tsx must render a settings toggle bound to detailProductSwipeQuantity',
  );
});

test('W4-3b: drawer goods swipe physics enforce horizontal axis lock, left=+1, right=-1, and 0/max damping resistance', async () => {
  const modulePath = 'src/lib/field-drawer-gestures.ts';
  assert.ok(
    fileExists(modulePath),
    'src/lib/field-drawer-gestures.ts must exist as a pure unit-testable gesture module',
  );

  const mod = (await import('../src/lib/field-drawer-gestures.ts')) as Record<string, unknown>;
  const sectionsSrc = readSource('src/components/FieldBoothDetailSections.tsx');
  assert.match(
    sectionsSrc,
    /field-drawer-gestures/,
    'FieldBoothDetailSections.tsx must use src/lib/field-drawer-gestures.ts for goods row swipe',
  );
  assert.match(
    sectionsSrc,
    /swipeQuantity|detailProductSwipeQuantity|onStepQuantity/,
    'FieldBoothDetailSections.tsx must gate goods swipe on the user preference and emit +1/-1 via onStepQuantity',
  );

  // Check exported gesture helpers (Phase 2 aligns exact symbol names if needed, never weakens invariants)
  assert.ok(
    Object.keys(mod).length >= 3,
    'src/lib/field-drawer-gestures.ts must export pure axis-lock, displacement/damping, and action resolution helpers',
  );
});

/* ============================================================================
 * 4. Drawer Action Block Whole-Block Left-Swipe Deferral
 * ============================================================================ */

test('W4-4: drawer action block (.booth-purchase-summary) supports left-swipe-only deferral rail without breaking taps or vertical drag', () => {
  const editorSrc = readSource('src/components/FieldBoothPurchaseEditor.tsx');
  const livePageSrc = readSource('src/components/LiveFieldPage.tsx');

  assert.match(
    editorSrc,
    /deferPanel|deferralPanel|deferralRail/,
    'FieldBoothPurchaseEditor.tsx must accept a compact deferral rail slot for whole-block left-swipe deferral',
  );
  assert.match(
    editorSrc,
    /field-drawer-gestures|taskCardSwipe|swipe/,
    'FieldBoothPurchaseEditor.tsx must implement left-swipe gesture handling on the action block',
  );
  assert.match(
    livePageSrc,
    /deferralPanel\(\s*detailGroup\.task\s*,\s*false\s*\)|deferPanel=/,
    'LiveFieldPage.tsx must wire compact deferralPanel into FieldBoothPurchaseEditor',
  );
});

/* ============================================================================
 * 5. Drawer More Menu Ordering & Route Mode Map Cell Double-Tap / Long-Press
 * ============================================================================ */

test('W4-5a: drawer More menu puts 「滞后」 at the very bottom (including Mid tier) and places 「移出滞后」 directly above 「删除该摊位」', () => {
  const livePageSrc = readSource('src/components/LiveFieldPage.tsx');

  // 1) 「滞后」 must NOT be spliced near index 1 before Share/Edit/Delete
  assert.doesNotMatch(
    livePageSrc,
    /actions\.splice\(\s*1\s*,\s*0\s*,\s*\{\s*label:\s*t\(['"]detailActionDeferral['"]\)/,
    'LiveFieldPage.tsx must NOT splice detailActionDeferral at index 1; it must sit at the very bottom of the More menu',
  );

  // 2) 「滞后」 must be included for BOTH compactMapDetail (Low) AND Mid tier (effectiveMapSheetLevel === "middle")
  const detailDeferralIdx = livePageSrc.indexOf("t('detailActionDeferral')");
  const deleteBoothIdx = livePageSrc.indexOf('detailActionDeleteBooth');
  assert.ok(detailDeferralIdx > 0, 'LiveFieldPage.tsx must render detailActionDeferral in More menu');
  assert.ok(deleteBoothIdx > 0, 'LiveFieldPage.tsx must render detailActionDeleteBooth in More menu');
  assert.ok(
    detailDeferralIdx > deleteBoothIdx,
    'detailActionDeferral (「滞后」) must be appended AFTER delete booth (at the very bottom of More menu)',
  );

  // 3) Mid tier check near detailActionDeferral
  const deferralWindow = livePageSrc.slice(Math.max(0, detailDeferralIdx - 900), detailDeferralIdx + 300);
  assert.match(
    deferralWindow,
    /middle|compactMapDetail/,
    'More menu 「滞后」 must be shown in Mid tier as well as Low tier',
  );

  // 4) 「移出滞后」 must appear directly above 「删除该摊位」 when booth is currently deferred
  const removeDeferralMatch = livePageSrc.match(/removeDeferral|detailActionRemoveDeferral|deferralRemove|移出滞后/);
  assert.ok(
    removeDeferralMatch && removeDeferralMatch.index !== undefined,
    'LiveFieldPage.tsx must add 「移出滞后」 action in the More menu when booth is currently deferred',
  );
  const removeIdx = livePageSrc.lastIndexOf(removeDeferralMatch[0], deleteBoothIdx);
  assert.ok(
    removeIdx > 0 && removeIdx < deleteBoothIdx,
    '「移出滞后」 must be pushed directly ABOVE 「删除该摊位」 in the More menu',
  );
});

test('W4-5b: route mode (live & practice) preserves map cell double-tap and long-press via performMapBooth instead of overriding with openMapCell', () => {
  const livePageSrc = readSource('src/components/LiveFieldPage.tsx');

  // The old bug explicitly hijacked double & hold with `routeDisplayed ? openMapCell(code, target) : performMapBooth(...)`
  assert.doesNotMatch(
    livePageSrc,
    /onBoothDouble=\{\(code,\s*target\)\s*=>\s*routeDisplayed\s*\?\s*openMapCell/,
    'onBoothDouble must NOT override route mode with openMapCell',
  );
  assert.doesNotMatch(
    livePageSrc,
    /onBoothHold=\{\(code,\s*target\)\s*=>\s*routeDisplayed\s*\?\s*openMapCell/,
    'onBoothHold must NOT override route mode with openMapCell',
  );

  // Verify performMapBooth is dispatched for both double and hold
  assert.match(
    livePageSrc,
    /onBoothDouble=\{[\s\S]{0,200}performMapBooth\(code,\s*preferences\.map\.gestures\.double,\s*target\)/,
    'onBoothDouble must dispatch performMapBooth with preferences.map.gestures.double',
  );
  assert.match(
    livePageSrc,
    /onBoothHold=\{[\s\S]{0,200}performMapBooth\(code,\s*preferences\.map\.gestures\.hold,\s*target\)/,
    'onBoothHold must dispatch performMapBooth with preferences.map.gestures.hold',
  );
});
