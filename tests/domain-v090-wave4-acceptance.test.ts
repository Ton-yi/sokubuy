import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import {
  DEFERRAL_ACCIDENTAL_TAP_GUARD_MS,
  isDeferralNoteChanged,
  isDeferralTapGuarded,
  isDeferralTimeChanged,
  resolveDeferralTileIntent,
} from '../src/lib/field-deferral-intent.ts';
import {
  dueFieldDeferralReminders,
  fieldBoothDeferralIndex,
  fieldDeferralSummaries,
  filterDeferralsByDay,
  matchesDeferralEventDay,
} from '../src/lib/field-deferrals.ts';
import {
  goodsSwipeAxisIntent,
  goodsSwipeNextArmed,
  goodsSwipeTravel,
  isGoodsSwipeEdgeBlocked,
  purchaseDeferLiftDelta,
  purchaseDeferLiftOffsetY,
  purchaseSwipeOffset,
  purchaseSwipeRailWidth,
  resolveGoodsSwipeCommit,
  resolvePurchaseSwipeRelease,
  shouldUseRouteDraftCellAction,
} from '../src/lib/field-drawer-gestures.ts';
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
  const day2Only = filterDeferralsByDay(rows, d2, tasks);
  const tasksById = new Map(tasks.map(t => [t.taskId, t]));
  assert.deepEqual(day2Only.map(r => r.taskId), ['t-d2']);
  assert.equal(matchesDeferralEventDay(rows[0]!, d2, { tasksById }), false);
  assert.equal(matchesDeferralEventDay(rows[1]!, d2, { tasksById }), true);
  assert.equal(matchesDeferralEventDay(rows[2]!, d2, { tasksById }), false);

  // Day 1 filtering: t-d1 and t-d1-hidden survive
  const day1Only = filterDeferralsByDay(rows, d1, tasks);
  assert.deepEqual(day1Only.map(r => r.taskId), ['t-d1', 't-d1-hidden']);

  // Day 3 filtering: ONLY t-d3 survives
  const day3Only = filterDeferralsByDay(rows, d3, tasks);
  assert.deepEqual(day3Only.map(r => r.taskId), ['t-d3']);

  // Day 2 index has ZERO Day 1 or Day 3 keys (even when full unfiltered rows are passed with selectedDay!)
  const day2Tasks = tasks.filter(t => t.eventDay === d2);
  const day2Index = fieldBoothDeferralIndex(rows, day2Tasks, undefined, d2);
  assert.equal(day2Index.has('t-d2'), true);
  assert.equal(day2Index.has('t-d1'), false);
  assert.equal(day2Index.has('t-d1-hidden'), false);
  assert.equal(day2Index.has('t-d3'), false);

  // Day 2 summaries: general count=0/due=0, signing count=1/due=0 (Day 1 overdue general NEVER leaks!)
  const day2Summaries = fieldDeferralSummaries(rows, day2Tasks, now, [], d2);
  assert.deepEqual(day2Summaries.general, { count: 0, dueCount: 0 });
  assert.deepEqual(day2Summaries.signing, { count: 1, dueCount: 0 });

  // Due reminders scoped to Day 2: Day 1 past-due reminders NEVER fire on Day 2!
  const day2Due = dueFieldDeferralReminders(rows, now, d2);
  assert.deepEqual(day2Due, [], 'Day 1 overdue reminders must NOT fire when viewing Day 2');

  // Day 1 due reminders DO fire when viewing Day 1
  const day1Due = dueFieldDeferralReminders(rows, now, d1);
  assert.deepEqual(day1Due.map(r => r.taskId), ['t-d1', 't-d1-hidden']);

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
  const keptUndated = filterDeferralsByDay(undatedRows, null, undatedTasks);
  assert.deepEqual(keptUndated.map(r => r.taskId), ['t-u']);
  assert.equal(dueFieldDeferralReminders(undatedRows, now, null).length, 1);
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

  const livePageSrc = readSource('src/components/LiveFieldPage.tsx');
  assert.match(
    livePageSrc,
    /useFieldDeferrals\([\s\S]{0,400}eventDay:\s*selectedDay/,
    'LiveFieldPage.tsx must pass eventDay: selectedDay to useFieldDeferrals',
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

test('W4-2b: tap-again-to-remove intent engine & compact/drawer wiring handle unchanged time, scroll-back, note edit, move, and 600ms guard', () => {
  // 1) Pure intent state machine invariants (#6 §3.1 & §5)
  const baseDueAt = '2026-12-30T03:00:00.000Z'; // 12:00 JST
  const sameMinuteMs = Date.parse('2026-12-30T03:00:45.000Z'); // still 12:00 JST
  const changedTimeMs = Date.parse('2026-12-30T03:30:00.000Z'); // 12:30 JST

  assert.equal(isDeferralTimeChanged(baseDueAt, sameMinuteMs), false, 'Same JST day+HH:mm is unchanged');
  assert.equal(isDeferralTimeChanged(baseDueAt, changedTimeMs), true, 'Different JST HH:mm is changed');

  // Scroll away & back: remove -> update -> remove
  assert.equal(
    resolveDeferralTileIntent({
      hasExisting: true,
      isCurrent: true,
      timeChanged: isDeferralTimeChanged(baseDueAt, sameMinuteMs),
      noteChanged: false,
      canTapRemove: true,
    }),
    'remove',
  );
  assert.equal(
    resolveDeferralTileIntent({
      hasExisting: true,
      isCurrent: true,
      timeChanged: isDeferralTimeChanged(baseDueAt, changedTimeMs),
      noteChanged: false,
      canTapRemove: true,
    }),
    'update',
  );
  assert.equal(
    resolveDeferralTileIntent({
      hasExisting: true,
      isCurrent: true,
      timeChanged: isDeferralTimeChanged(baseDueAt, sameMinuteMs),
      noteChanged: false,
      canTapRemove: true,
    }),
    'remove',
  );

  // Unsaved note edit in drawer bottom mode yields 'update' (never silently discards note by removing)
  assert.equal(isDeferralNoteChanged('原备注', '改后备注', true), true);
  assert.equal(isDeferralNoteChanged('原备注', '改后备注', false), false);
  assert.equal(
    resolveDeferralTileIntent({
      hasExisting: true,
      isCurrent: true,
      timeChanged: false,
      noteChanged: true,
      canTapRemove: true,
    }),
    'update',
  );

  // Different list always yields 'move'; no existing yields 'add'
  assert.equal(
    resolveDeferralTileIntent({
      hasExisting: true,
      isCurrent: false,
      timeChanged: false,
      noteChanged: false,
      canTapRemove: true,
    }),
    'move',
  );
  assert.equal(
    resolveDeferralTileIntent({
      hasExisting: false,
      isCurrent: false,
      timeChanged: false,
      noteChanged: false,
      canTapRemove: false,
    }),
    'add',
  );

  // 600ms accidental-tap guard blocks immediate re-tap after save/remove
  assert.equal(DEFERRAL_ACCIDENTAL_TAP_GUARD_MS, 600);
  assert.equal(isDeferralTapGuarded(1000, 1600), true);
  assert.equal(isDeferralTapGuarded(1599, 1600), true);
  assert.equal(isDeferralTapGuarded(1600, 1600), false);

  // 2) Component wiring in fieldPurchases.tsx, FieldDeferral.tsx, and FieldDeferralListSheet.tsx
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

  assert.match(
    deferralTsx,
    /resolveDeferralTileIntent/,
    'FieldDeferral.tsx must use resolveDeferralTileIntent',
  );
  assert.match(
    deferralTsx,
    /onRemove|resolve\(\s*['"]cancelled['"]/,
    'FieldDeferral.tsx must wire tap-again-to-remove to resolve("cancelled")',
  );
  assert.match(
    listSheetTsx,
    /onRemove|canRemove|timeChanged/,
    'FieldDeferralListSheet.tsx must support tap-again-to-remove when tapping current list with unchanged time',
  );
});

/* ============================================================================
 * 3. Drawer Goods Row Swipe +1 / -1 & Settings Toggle
 * ============================================================================ */

test('W4-3a: field-preferences persists detailProductSwipeQuantity (defaults true) and FieldSettingsPanel exposes toggle', () => {
  const defaults = fieldPrefsMod.defaultFieldPreferences();
  assert.equal(
    defaults.detailProductSwipeQuantity,
    true,
    'defaultFieldPreferences().detailProductSwipeQuantity must default to true',
  );

  const parsedDefault = fieldPrefsMod.parseFieldPreferences({}, 3);
  assert.equal(
    parsedDefault.detailProductSwipeQuantity,
    true,
    'parseFieldPreferences({}) must default detailProductSwipeQuantity to true',
  );

  const parsedFalse = fieldPrefsMod.parseFieldPreferences({ detailProductSwipeQuantity: false }, 3);
  assert.equal(
    parsedFalse.detailProductSwipeQuantity,
    false,
    'parseFieldPreferences must persist detailProductSwipeQuantity: false',
  );

  const parsedMalformed = fieldPrefsMod.parseFieldPreferences({ detailProductSwipeQuantity: 'yes' }, 3);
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

test('W4-3b: drawer goods swipe physics enforce horizontal axis lock, left=+1, right=-1, and 0/max damping resistance (#6 §5)', () => {
  assert.ok(fileExists('src/lib/field-drawer-gestures.ts'));

  // iOS edge-back guard
  assert.equal(isGoodsSwipeEdgeBlocked(10, 390), true);
  assert.equal(isGoodsSwipeEdgeBlocked(380, 390), true);
  assert.equal(isGoodsSwipeEdgeBlocked(195, 390), false);

  // Axis lock: vertical drag locks vertical and NEVER triggers horizontal commit
  assert.equal(goodsSwipeAxisIntent(4, 24), 'vertical');
  assert.equal(goodsSwipeAxisIntent(20, 4), 'horizontal');
  assert.equal(
    resolveGoodsSwipeCommit({ dx: -45, dy: 60, velocityX: -0.2, locked: false, qty: 1, max: 5 }),
    null,
    'Unlocked vertical drag must NEVER emit a horizontal quantity step',
  );

  // #6 §5 exact physics cases:
  // dx=-40 still -> +1
  assert.equal(resolveGoodsSwipeCommit({ dx: -40, dy: 0, velocityX: 0, locked: true, qty: 1, max: 5 }), 1);
  // dx=+40 still -> -1
  assert.equal(resolveGoodsSwipeCommit({ dx: 40, dy: 0, velocityX: 0, locked: true, qty: 2, max: 5 }), -1);
  // dx=-39 still (unarmed) -> null
  assert.equal(resolveGoodsSwipeCommit({ dx: -39, dy: 0, velocityX: 0, locked: true, qty: 1, max: 5 }), null);
  // dx=-24 @ -0.45px/ms flick -> +1
  assert.equal(resolveGoodsSwipeCommit({ dx: -24, dy: 0, velocityX: -0.45, locked: true, qty: 1, max: 5 }), 1);
  // dx=-60 @ +0.3px/ms reverse cancel -> null
  assert.equal(resolveGoodsSwipeCommit({ dx: -60, dy: 0, velocityX: 0.3, locked: true, qty: 1, max: 5 }), null);

  // Armed hysteresis: arms at 40px, stays armed at 32px, disarms below 32px
  assert.equal(goodsSwipeNextArmed(false, -39, 1, 5), false);
  assert.equal(goodsSwipeNextArmed(false, -40, 1, 5), true);
  assert.equal(goodsSwipeNextArmed(true, -32, 1, 5), true);
  assert.equal(goodsSwipeNextArmed(true, -31, 1, 5), false);

  // 0-value damping resistance: qty=0 with dx=+200 -> null & travel < 10px
  const zeroTravel = goodsSwipeTravel(200, 0, 5);
  assert.equal(zeroTravel.bounded, true);
  assert.ok(zeroTravel.x > 0 && zeroTravel.x < 10, `0-bound travel must stay damped < 10px, got ${zeroTravel.x}`);
  assert.equal(
    resolveGoodsSwipeCommit({ dx: 200, dy: 0, velocityX: 1.5, locked: true, qty: 0, max: 5 }),
    null,
    'Swiping right at qty=0 must NEVER emit -1',
  );

  // Max-bound damping resistance: qty=max with dx=-200 -> null & |travel| < 10px
  const maxTravel = goodsSwipeTravel(-200, 5, 5);
  assert.equal(maxTravel.bounded, true);
  assert.ok(maxTravel.x < 0 && Math.abs(maxTravel.x) < 10, `max-bound travel must stay damped < 10px, got ${maxTravel.x}`);
  assert.equal(
    resolveGoodsSwipeCommit({ dx: -200, dy: 0, velocityX: -1.5, locked: true, qty: 5, max: 5 }),
    null,
    'Swiping left at qty=max must NEVER emit +1',
  );

  // Component wiring
  const sectionsSrc = readSource('src/components/FieldBoothDetailSections.tsx');
  assert.match(sectionsSrc, /field-drawer-gestures/, 'FieldBoothDetailSections.tsx must use field-drawer-gestures');
  assert.match(
    sectionsSrc,
    /swipeQuantityEnabled|detailProductSwipeQuantity/,
    'FieldBoothDetailSections.tsx must gate goods swipe on user preference',
  );

  // Sheet drag coexistence (#6 §0.4)
  const dragSrc = readSource('src/components/useFieldSheetDrag.ts');
  assert.match(dragSrc, /\[data-goods-swipe\]/, 'useFieldSheetDrag.ts must include [data-goods-swipe] in horizontalSurfaces');
  assert.match(dragSrc, /\.booth-purchase-slide/, 'useFieldSheetDrag.ts must include .booth-purchase-slide in horizontalSurfaces');
});

/* ============================================================================
 * 4. Drawer Action Block Whole-Block Left-Swipe Deferral
 * ============================================================================ */

test('W4-4: drawer action block (.booth-purchase-summary) supports left-swipe-only deferral rail, low-tier lift, and vertical pass-through', () => {
  // Pure physics invariants:
  const railWidth = purchaseSwipeRailWidth(390);
  assert.equal(railWidth, 338, 'Rail width leaves 52px face peek strip');

  // Right-swipe from closed is tightly clamped (<= 10px), never mounts rail, never arms, never opens
  const rightClosed = purchaseSwipeOffset(false, 120, railWidth);
  assert.ok(rightClosed.pos >= 0 && rightClosed.pos <= 10, `Right swipe from closed must clamp <= 10px, got ${rightClosed.pos}`);
  assert.equal(rightClosed.shouldMountRail, false, 'Right swipe from closed must NOT mount deferral rail');
  assert.equal(rightClosed.armed, false, 'Right swipe from closed must NOT arm');
  assert.equal(
    resolvePurchaseSwipeRelease(false, { x: 120, y: 0, durationMs: 120, velocityX: 1.0 }, true, railWidth),
    null,
    'Right swipe from closed must NEVER open',
  );

  // Left-swipe from closed mounts rail, arms past threshold, and opens on release
  const leftClosed = purchaseSwipeOffset(false, -60, railWidth);
  assert.equal(leftClosed.shouldMountRail, true);
  assert.equal(leftClosed.armed, true);
  assert.equal(
    resolvePurchaseSwipeRelease(false, { x: -60, y: 0, durationMs: 180, velocityX: -0.35 }, true, railWidth),
    'open',
  );

  // Right-swipe from open closes rail
  assert.equal(
    resolvePurchaseSwipeRelease(true, { x: 40, y: 0, durationMs: 140, velocityX: 0.3 }, true, railWidth),
    'close',
  );

  // Vertical drag does not open when unlocked
  assert.equal(
    resolvePurchaseSwipeRelease(false, { x: -12, y: 65, durationMs: 150, velocityX: -0.08 }, false, railWidth),
    null,
  );

  // Low-tier GPU lift: 34px summary lifts by 42px to 76px; 78px summary lifts by 0px
  const lowLift = purchaseDeferLiftDelta(34);
  assert.equal(lowLift, 42);
  assert.equal(purchaseDeferLiftDelta(78), 0);
  assert.equal(purchaseDeferLiftOffsetY(lowLift, 0), 42);
  assert.equal(purchaseDeferLiftOffsetY(lowLift, 1), 0);

  // Component & low-tier CSS wiring (#6 §0.3)
  const editorSrc = readSource('src/components/FieldBoothPurchaseEditor.tsx');
  const livePageSrc = readSource('src/components/LiveFieldPage.tsx');
  const sheetCss = readSource('src/components/field-detail-sheet.css');

  assert.match(editorSrc, /deferPanel/, 'FieldBoothPurchaseEditor.tsx must accept deferPanel');
  assert.match(editorSrc, /FieldBoothPurchaseSwipe/, 'FieldBoothPurchaseEditor.tsx must use FieldBoothPurchaseSwipe');
  assert.match(
    livePageSrc,
    /deferPanel=/,
    'LiveFieldPage.tsx must wire compact deferralPanel into FieldBoothPurchaseEditor',
  );
  assert.match(
    sheetCss,
    /\.booth-purchase-slide/,
    'field-detail-sheet.css must preserve .booth-purchase-slide in low-tier selectors and GPU lift rules',
  );
});

/* ============================================================================
 * 5. Drawer More Menu Ordering & Route Mode Map Cell Double-Tap / Long-Press
 * ============================================================================ */

test('W4-5a: drawer More menu puts 「滞后」 at the very bottom (including Mid tier), omits 「移出滞后」, and adapts button height without scroll overflow', async () => {
  const livePageSrc = readSource('src/components/LiveFieldPage.tsx');

  // 1) 「滞后」 must NOT be spliced near index 1 before Share/Edit/Delete
  assert.doesNotMatch(
    livePageSrc,
    /actions\.splice\(\s*1\s*,\s*0\s*,\s*\{\s*label:\s*t\(['"]detailActionDeferral['"]\)/,
    'LiveFieldPage.tsx must NOT splice detailActionDeferral at index 1; it must sit at the very bottom of the More menu',
  );

  // 2) 「滞后」 must be appended AFTER delete booth (at the very bottom of More menu)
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

  // 4) More menu must NOT include 「移出滞后」 button
  assert.doesNotMatch(
    livePageSrc,
    /detailActionRemoveDeferral/,
    'More menu must not render a separate Remove deferral button',
  );

  // 5) Adaptive height metrics: keeps 44px when spacious, flexibly shrinks button height when tight so no scrolling is needed
  const { computeDetailMenuItemMetrics } = await import('../src/lib/field-detail-menu-layout.ts');
  const spacious = computeDetailMenuItemMetrics(460, 8);
  assert.equal(spacious.itemHeight, 44);
  assert.equal(spacious.needsScroll, false);

  const tight = computeDetailMenuItemMetrics(300, 8);
  assert.ok(tight.itemHeight < 44 && tight.itemHeight >= 24, `expected adaptive height < 44, got ${tight.itemHeight}`);
  assert.equal(tight.needsScroll, false);
  assert.ok(
    tight.itemHeight * 8 + tight.containerPad * 2 + 2 <= 300,
    'adapted menu total height must fit cleanly inside available height without scroll overflow',
  );

  const headerSrc = readSource('src/components/FieldDetailHeader.tsx');
  assert.match(headerSrc, /computeDetailMenuItemMetrics/);
});

test('W4-5b: route mode (live & practice) preserves map cell double-tap and long-press via performMapBooth instead of overriding with openMapCell', () => {
  // Pure dispatch helper invariants:
  assert.equal(shouldUseRouteDraftCellAction(true, false), true, 'Route draft editing without visit uses openMapCell');
  assert.equal(shouldUseRouteDraftCellAction(false, true), false, 'Live/practice route visit preserves performMapBooth');
  assert.equal(shouldUseRouteDraftCellAction(true, true), false, 'Active visit alongside draft preserves performMapBooth');
  assert.equal(shouldUseRouteDraftCellAction(false, false), false, 'Normal map mode preserves performMapBooth');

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
    /onBoothDouble=\{[\s\S]{0,220}performMapBooth\(code,\s*preferences\.map\.gestures\.double,\s*target\)/,
    'onBoothDouble must dispatch performMapBooth with preferences.map.gestures.double',
  );
  assert.match(
    livePageSrc,
    /onBoothHold=\{[\s\S]{0,220}performMapBooth\(code,\s*preferences\.map\.gestures\.hold,\s*target\)/,
    'onBoothHold must dispatch performMapBooth with preferences.map.gestures.hold',
  );
});
