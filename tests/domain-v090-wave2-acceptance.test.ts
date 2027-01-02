import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import * as filterEngineMod from '../src/components/field/field-booth-filter-engine.ts';
import * as eventPrefsMod from '../src/lib/event-preferences.ts';
import * as deferralsMod from '../src/lib/field-deferrals.ts';
import { loadFieldOperations } from '../src/lib/field-operations.ts';
import * as fieldPrefsMod from '../src/lib/field-preferences.ts';
import * as todoSortMod from '../src/lib/field-todo-sort.ts';
import { createRehearsalSupabaseClient } from '../src/lib/rehearsal-field-client.ts';

type DeferralListItem = {
  id: string;
  name: string;
  icon: string;
  color: string;
  builtIn?: boolean;
};

type EventDeferralDefaultsLike = {
  defaultTime: string;
  timeStep: 5 | 10 | 15;
  leadMinutes: number;
  reminderTemplate: string;
};

/* ============================================================================
 * 1. Flexible Deferral Lists (1->signing, 2->一般滞后2, 3->一般滞后3) & Auto-Mode
 * ============================================================================ */

test('flexible deferral lists default to single general list, auto-append signing then numbered unique lists, and auto-derive modes', () => {
  const mod = eventPrefsMod as Record<string, unknown>;

  assert.equal(mod.REQUIRED_DEFERRAL_LIST_ID, 'general');
  assert.equal(mod.DEFERRAL_LIST_MIN_COUNT, 1);

  const defaultLists = mod.DEFAULT_DEFERRAL_LISTS as readonly DeferralListItem[];
  assert.ok(Array.isArray(defaultLists), 'DEFAULT_DEFERRAL_LISTS must be an array');
  assert.equal(defaultLists.length, 1, 'DEFAULT_DEFERRAL_LISTS must default to 1 item ([general])');
  assert.equal(defaultLists[0]!.id, 'general');

  const isDeletable = mod.isDeletableDeferralListId as (id: string) => boolean;
  const deriveMode = mod.deriveDeferralModeFromLists as (lists: readonly DeferralListItem[]) => string;
  const appendNext = mod.appendNextDeferralList as (
    lists: readonly DeferralListItem[],
    locale?: string,
  ) => DeferralListItem[];
  const validateLists = mod.validateDeferralLists as (value: unknown) => { ok: boolean; lists?: DeferralListItem[] };
  const resolveActive = mod.resolveActiveDeferralLists as (prefs: Record<string, unknown>) => DeferralListItem[];

  assert.equal(typeof isDeletable, 'function', 'event-preferences must export isDeletableDeferralListId');
  assert.equal(typeof deriveMode, 'function', 'event-preferences must export deriveDeferralModeFromLists');
  assert.equal(typeof appendNext, 'function', 'event-preferences must export appendNextDeferralList');

  assert.equal(isDeletable('general'), false);
  assert.equal(isDeletable('signing'), true);
  assert.equal(isDeletable('custom_a'), true);

  // 1 -> single
  const step1 = defaultLists.map(x => ({ ...x }));
  assert.equal(deriveMode(step1), 'single');
  assert.equal(validateLists(step1).ok, true, '1-item [general] must pass validateDeferralLists');

  // 1 -> 2 appends signing -> dual
  const step2 = appendNext(step1, 'zh-CN');
  assert.equal(step2.length, 2);
  assert.equal(step2[0]!.id, 'general');
  assert.equal(step2[1]!.id, 'signing');
  assert.equal(deriveMode(step2), 'dual');
  assert.equal(validateLists(step2).ok, true);

  // 2 -> 3 appends 一般滞后2 -> multi, with unique icon & color
  const step3 = appendNext(step2, 'zh-CN');
  assert.equal(step3.length, 3);
  assert.equal(step3[2]!.name, '一般滞后2');
  assert.equal(deriveMode(step3), 'multi');
  assert.notEqual(step3[2]!.icon, step3[0]!.icon);
  assert.notEqual(step3[2]!.icon, step3[1]!.icon);
  assert.notEqual(step3[2]!.color, step3[0]!.color);
  assert.notEqual(step3[2]!.color, step3[1]!.color);

  // 3 -> 4 appends 一般滞后3 -> multi, icons & colors still unique across all 4
  const step4 = appendNext(step3, 'zh-CN');
  assert.equal(step4.length, 4);
  assert.equal(step4[3]!.name, '一般滞后3');
  assert.equal(new Set(step4.map(x => x.icon)).size, 4, 'Appended lists must pick unused icons');
  assert.equal(new Set(step4.map(x => x.color)).size, 4, 'Appended lists must pick unused colors');

  // Japanese & English default auto-naming
  const step3Ja = appendNext(step2, 'ja');
  assert.equal(step3Ja[2]!.name, '通常後回し2');
  const step3En = appendNext(step2, 'en');
  assert.equal(step3En[2]!.name, 'General 2');

  // Deleting signing leaves [general, custom] -> dual and valid
  const withoutSigning = [step3[0]!, step3[2]!];
  assert.equal(deriveMode(withoutSigning), 'dual');
  assert.equal(validateLists(withoutSigning).ok, true, 'Deleting signing must remain valid');
  assert.deepEqual(
    resolveActive({ deferralMode: 'dual', deferralLists: withoutSigning }).map(x => x.id),
    [step3[0]!.id, step3[2]!.id],
    'resolveActiveDeferralLists must preserve custom 2nd list when signing is deleted',
  );

  // Deleting general or moving general away from index 0 rejected
  assert.equal(validateLists([]).ok, false);
  assert.equal(validateLists([step2[1]!]).ok, false);
  assert.equal(validateLists([step2[1]!, step2[0]!]).ok, false, 'general must stay first');

  // Capped at 12 lists
  let capped = step4;
  while (capped.length < 12) capped = appendNext(capped, 'zh-CN');
  assert.equal(capped.length, 12);
  assert.equal(appendNext(capped, 'zh-CN').length, 12, 'appendNextDeferralList must stop at max 12');
});

test('event-preferences validates and reads activity cloud deferralDefaults', () => {
  const mod = eventPrefsMod as Record<string, unknown>;
  const defaults = mod.DEFAULT_EVENT_DEFERRAL_DEFAULTS as EventDeferralDefaultsLike;
  const validateDefaults = mod.validateEventDeferralDefaults as (
    v: unknown,
  ) => { ok: boolean; defaults?: EventDeferralDefaultsLike };
  const readDefaults = mod.readEventDeferralDefaults as (v: unknown) => EventDeferralDefaultsLike;

  assert.equal(typeof validateDefaults, 'function', 'event-preferences must export validateEventDeferralDefaults');
  assert.equal(typeof readDefaults, 'function', 'event-preferences must export readEventDeferralDefaults');
  assert.deepEqual(defaults, {
    defaultTime: '12:00',
    timeStep: 10,
    leadMinutes: 0,
    reminderTemplate: '{booth} · {time} 的滞后任务到了',
  });

  const valid = validateDefaults({
    defaultTime: '13:30',
    timeStep: 15,
    leadMinutes: 15,
    reminderTemplate: '{booth} 马上回摊',
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.defaults?.defaultTime, '13:30');
  assert.equal(valid.defaults?.timeStep, 15);
  assert.equal(valid.defaults?.leadMinutes, 15);

  // Blank template falls back cleanly
  const blankTpl = validateDefaults({
    defaultTime: '12:00',
    timeStep: 5,
    leadMinutes: 10,
    reminderTemplate: '   ',
  });
  assert.equal(blankTpl.ok, true);
  assert.equal(blankTpl.defaults?.reminderTemplate, defaults.reminderTemplate);

  // Invalid cases rejected
  assert.equal(validateDefaults({ defaultTime: '25:00', timeStep: 10, leadMinutes: 0, reminderTemplate: 'ok' }).ok, false);
  assert.equal(validateDefaults({ defaultTime: '12:00', timeStep: 7, leadMinutes: 0, reminderTemplate: 'ok' }).ok, false);
  assert.equal(validateDefaults({ defaultTime: '12:00', timeStep: 10, leadMinutes: 3, reminderTemplate: 'ok' }).ok, false);
  assert.equal(validateDefaults({ defaultTime: '12:00', timeStep: 10, leadMinutes: 0, reminderTemplate: 'a'.repeat(241) }).ok, false);
  assert.equal(validateDefaults({ defaultTime: '12:00', timeStep: 10, leadMinutes: 0, reminderTemplate: 'a\nb' }).ok, false);

  // readEventDeferralDefaults falls back on malformed/missing input
  assert.deepEqual(readDefaults(null), defaults);
  assert.deepEqual(readDefaults({ defaultTime: 'bad' }), defaults);
});

test('rehearsal client parity: deleting list cancels active deferrals back to un-deferred, auto-derives mode, and syncs deferralDefaults', async () => {
  const sandbox = createRehearsalSupabaseClient({ reset: true });
  const { client, teamId, eventId, userId } = sandbox;
  const signal = new AbortController().signal;

  // Update deferralLists to 3 lists without explicit deferralMode -> auto-derives multi
  const addCustom = await client.rpc('update_event_preferences', {
    p_team_id: teamId,
    p_event_id: eventId,
    p_preferences: {
      deferralLists: [
        { id: 'general', name: '', icon: 'clock', color: 'amber' },
        { id: 'signing', name: '', icon: 'pen', color: 'violet' },
        { id: 'custom_vip', name: '一般滞后2', icon: 'star', color: 'rose' },
      ],
    },
  });
  assert.equal(addCustom.error, null);
  assert.equal(addCustom.data.deferralMode, 'multi');
  assert.equal(addCustom.data.dualDeferralEnabled, true);

  // Update cloud deferralDefaults and verify read paths
  const customDefaults = {
    defaultTime: '13:45',
    timeStep: 15 as const,
    leadMinutes: 10,
    reminderTemplate: '{booth} · 准备回摊',
  };
  const saveDefaults = await client.rpc('update_event_preferences', {
    p_team_id: teamId,
    p_event_id: eventId,
    p_preferences: { deferralDefaults: customDefaults },
  });
  assert.equal(saveDefaults.error, null);
  assert.deepEqual(saveDefaults.data.deferralDefaults, customDefaults);

  const opsSnap = await loadFieldOperations(client, teamId, eventId, signal);
  assert.deepEqual(Reflect.get(opsSnap, 'deferralDefaults'), customDefaults);

  const initial = await deferralsMod.requestSnapshot(client, { teamId, eventId, userId }, signal);
  assert.deepEqual(Reflect.get(initial, 'deferralDefaults'), customDefaults);
  const sample = initial.rows[0]!;
  assert.ok(sample && sample.boothId);

  // Move sample booth into custom_vip
  const inVip = await deferralsMod.requestSnapshot(client, { teamId, eventId, userId }, signal, {
    id: crypto.randomUUID(),
    command: {
      kind: 'save',
      deferralKind: 'custom_vip' as never,
      taskId: sample.taskId,
      boothId: sample.boothId,
      eventDay: sample.eventDay ?? null,
      dueAt: sample.dueAt,
      leadMinutes: 5,
      messageTemplate: '{booth}',
      signingNote: 'cancel-me-on-delete',
      revision: null,
      audience: { kind: 'self' },
    },
  });
  assert.equal(
    inVip.rows.filter(r => r.boothId === sample.boothId && r.deferralKind === 'custom_vip').length,
    1,
  );

  // Round 1 P1 CAS regression in rehearsal: stale expectedDeferralListIds returns PT409 without cancelling active deferrals
  const staleDelete = await client.rpc('update_event_preferences', {
    p_team_id: teamId,
    p_event_id: eventId,
    p_preferences: {
      expectedDeferralListIds: ['general', 'signing'],
      deferralLists: [
        { id: 'general', name: '', icon: 'clock', color: 'amber' },
        { id: 'signing', name: '改名', icon: 'pen', color: 'violet' },
      ],
    },
  });
  assert.equal(staleDelete.error?.code, 'PT409', 'Stale expectedDeferralListIds must reject with PT409');
  const stillActive = await deferralsMod.requestSnapshot(client, { teamId, eventId, userId }, signal);
  assert.equal(
    stillActive.rows.filter(r => r.boothId === sample.boothId && r.deferralKind === 'custom_vip').length,
    1,
    'Rejected PT409 write must not cancel active deferrals',
  );

  // Delete custom_vip with matching expectedDeferralListIds -> active deferral MUST BE CANCELLED (0 active rows for that booth, NOT moved to general!)
  const afterDelete = await client.rpc('update_event_preferences', {
    p_team_id: teamId,
    p_event_id: eventId,
    p_preferences: {
      expectedDeferralListIds: ['general', 'signing', 'custom_vip'],
      deferralLists: [
        { id: 'general', name: '', icon: 'clock', color: 'amber' },
        { id: 'signing', name: '', icon: 'pen', color: 'violet' },
      ],
    },
  });
  assert.equal(afterDelete.error, null);
  assert.equal(afterDelete.data.deferralMode, 'dual');

  const reread = await deferralsMod.requestSnapshot(client, { teamId, eventId, userId }, signal);
  assert.equal(
    reread.rows.filter(r => r.boothId === sample.boothId).length,
    0,
    'Deleting a deferral list in rehearsal must cancel active rows back to un-deferred state, NOT migrate to general',
  );
});

/* ============================================================================
 * 2. Booth Filter Engine: Include-Only (No Tri-State), Legacy Cleanup, 33.6k Perf
 * ============================================================================ */

test('booth filter engine removes tri-state exclude mode, cleans legacy exclude/pending/cancelled, and stays fast on 33,600 booths', t => {
  const engine = filterEngineMod as Record<string, unknown>;
  const toggleStatus = engine.toggleFieldBoothStatusFilter as (
    current: Record<string, unknown>,
    status: 'partial' | 'unavailable' | 'purchased',
  ) => Record<string, string>;
  assert.equal(typeof toggleStatus, 'function', 'field-booth-filter-engine must export toggleFieldBoothStatusFilter');

  assert.deepEqual([...filterEngineMod.FIELD_BOOTH_FILTER_STATUS_OPTIONS], ['all', 'partial', 'unavailable', 'purchased']);

  // Binary toggle: off -> include -> off (never exclude!)
  const on = toggleStatus({}, 'partial');
  assert.deepEqual(on, { partial: 'include' });
  const off = toggleStatus(on, 'partial');
  assert.deepEqual(off, {});

  // cycleFieldBoothStatusFilter compatibility alias must also never emit 'exclude'
  const cyc1 = filterEngineMod.cycleFieldBoothStatusFilter({}, 'unavailable');
  assert.deepEqual(cyc1, { unavailable: 'include' });
  const cyc2 = filterEngineMod.cycleFieldBoothStatusFilter(cyc1, 'unavailable');
  assert.deepEqual(cyc2, {}, 'cycleFieldBoothStatusFilter must toggle off instead of entering exclude');

  // Legacy storage cleanup: strip exclude, pending, cancelled, all, unknown keys
  const sanitized = filterEngineMod.sanitizeFieldBoothStatusFilter({
    partial: 'include',
    unavailable: 'exclude',
    purchased: 'exclude',
    pending: 'include',
    cancelled: 'exclude',
    all: 'include',
  });
  assert.deepEqual(sanitized, { partial: 'include' });

  const mem = new Map<string, string>();
  const storage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, v); },
  };
  mem.set(
    `${filterEngineMod.FIELD_BOOTH_FILTER_STORAGE_PREFIX}w2-legacy`,
    JSON.stringify({
      statuses: { partial: 'include', purchased: 'exclude', pending: 'include', cancelled: 'exclude' },
      deferralListId: null,
      assigneeEnabled: false,
      assigneeUserId: null,
      customerNames: [],
    }),
  );
  const restored = filterEngineMod.readFieldBoothSharedFilter('w2-legacy', storage);
  assert.deepEqual(restored.statuses, { partial: 'include' });

  // Even if raw filter somehow passes an 'exclude' entry, matchesFieldBoothStatusFilter ignores exclude
  assert.equal(
    filterEngineMod.matchesFieldBoothStatusFilter('purchased', { purchased: 'exclude' } as never),
    true,
    'matchesFieldBoothStatusFilter must ignore legacy exclude entries',
  );

  // 33,600-booth index perf budget (< 20ms) and O(1) empty fast-path (< 2ms)
  const statuses = ['partial', 'unavailable', 'purchased', 'not_recorded'] as const;
  const deferrals = [null, 'general', 'signing', 'custom_2'] as const;
  const users = ['u-me', 'u-2', 'u-3', 'u-4'] as const;
  const customers = Array.from({ length: 40 }, (_, i) => `客户${i}`);
  const entries = Array.from({ length: 33_600 }, (_, i) => ({
    boothId: `booth-${i}`,
    purchaseStatus: statuses[i % statuses.length]!,
    activeDeferralKind: deferrals[i % deferrals.length]!,
    assigneeIds: [users[i % users.length]!],
    customerNames: [customers[i % customers.length]!],
  }));
  const index = filterEngineMod.buildFieldBoothFilterIndex(entries);

  const emptyStart = performance.now();
  assert.equal(index.match(filterEngineMod.defaultFieldBoothSharedFilter(), 'u-me'), null);
  const emptyMs = performance.now() - emptyStart;
  assert.ok(emptyMs < 2, `Empty filter fast-path must be O(1) < 2ms, got ${emptyMs.toFixed(2)}ms`);

  const compound = {
    statuses: { partial: 'include' as const, unavailable: 'include' as const },
    deferralListId: 'custom_2',
    assigneeEnabled: true,
    assigneeUserId: 'u-2',
    customerNames: ['客户1', '客户5', '客户9'],
  };
  index.match(compound, 'u-me'); // warmup
  const t0 = performance.now();
  const matched = index.match(compound, 'u-me');
  const queryMs = performance.now() - t0;
  t.diagnostic(`Wave 2 33,600-booth include-only filter took ${queryMs.toFixed(2)}ms (hits=${matched?.size ?? 0})`);
  assert.ok(matched instanceof Set);
  assert.ok(queryMs < 20, `Expected 33,600-booth filter < 20ms, got ${queryMs.toFixed(2)}ms`);
});

/* ============================================================================
 * 3. Todo Sort: incompleteFirst Defaults to true and Survives Reset
 * ============================================================================ */

test('todo sort defaults incompleteFirst to true, preserves it across reset, and excludes it from resettable badge count', () => {
  const mod = todoSortMod as Record<string, unknown>;
  assert.equal(mod.DEFAULT_FIELD_TODO_INCOMPLETE_FIRST, true);

  const getDefaults = mod.defaultFieldTodoSortPreferences as () => todoSortMod.FieldTodoSortPreferences;
  const resetSort = mod.resetFieldTodoSortPreferences as (
    current: todoSortMod.FieldTodoSortPreferences,
  ) => todoSortMod.FieldTodoSortPreferences;
  const countResettable = mod.countResettableFieldTodoSorts as (opts: {
    prioritySort?: todoSortMod.FieldTodoPrioritySort;
    activeRouteId: string | null;
  }) => number;

  assert.equal(typeof getDefaults, 'function', 'field-todo-sort must export defaultFieldTodoSortPreferences');
  assert.equal(typeof resetSort, 'function', 'field-todo-sort must export resetFieldTodoSortPreferences');
  assert.equal(typeof countResettable, 'function', 'field-todo-sort must export countResettableFieldTodoSorts');

  const initial = getDefaults();
  assert.deepEqual(initial, {
    incompleteFirst: true,
    prioritySort: 'off',
    routeSort: { mode: 'auto' },
  });

  // Reset keeps incompleteFirst=true untouched
  const resetFromTrue = resetSort({
    incompleteFirst: true,
    prioritySort: 'desc',
    routeSort: { mode: 'manual', routeId: 'route-1' },
  });
  assert.deepEqual(resetFromTrue, {
    incompleteFirst: true,
    prioritySort: 'off',
    routeSort: { mode: 'off' },
  });

  // Reset keeps incompleteFirst=false untouched if user explicitly turned it off
  const resetFromFalse = resetSort({
    incompleteFirst: false,
    prioritySort: 'asc',
    routeSort: { mode: 'auto' },
  });
  assert.deepEqual(resetFromFalse, {
    incompleteFirst: false,
    prioritySort: 'off',
    routeSort: { mode: 'off' },
  });

  // Resettable count does NOT count incompleteFirst
  assert.equal(countResettable({ prioritySort: 'off', activeRouteId: null }), 0);
  assert.equal(countResettable({ prioritySort: 'desc', activeRouteId: null }), 1);
  assert.equal(countResettable({ prioritySort: 'off', activeRouteId: 'route-1' }), 1);
  assert.equal(countResettable({ prioritySort: 'asc', activeRouteId: 'route-1' }), 2);
});

/* ============================================================================
 * 4. Bottom Nav Button Customization & Unified Cross-Tab Long-Press (No Double Tap)
 * ============================================================================ */

type FieldNavLongPressActionLike =
  | { kind: 'none' }
  | { kind: 'switch-map' }
  | { kind: 'open-deferral'; listKey: string }
  | { kind: 'reset-filters' }
  | { kind: 'mention-focused-booth' };

type FieldNavItemLike = {
  tab: fieldPrefsMod.FieldTab;
  visible: boolean;
  icon: string;
  color: string;
  label: string;
  longPress: FieldNavLongPressActionLike;
};

test('bottom nav supports custom icon/color/label/cross-tab long-press actions, persistence, and legacy migration (no double-tap)', () => {
  const mod = fieldPrefsMod as Record<string, unknown>;

  assert.equal(mod.FIELD_NAV_LABEL_MAX_LENGTH, 8);
  assert.deepEqual(
    mod.FIELD_NAV_LONG_PRESS_ACTION_KINDS,
    ['none', 'switch-map', 'open-deferral', 'reset-filters', 'mention-focused-booth'],
  );
  assert.ok(Array.isArray(mod.FIELD_NAV_ICON_KEYS) && (mod.FIELD_NAV_ICON_KEYS as unknown[]).length >= 16);
  assert.ok(Array.isArray(mod.FIELD_NAV_COLOR_KEYS) && (mod.FIELD_NAV_COLOR_KEYS as string[]).includes('default'));

  const defaultIcons = mod.DEFAULT_FIELD_NAV_ICONS as Record<string, string>;
  const defaultLongPress = mod.DEFAULT_FIELD_NAV_LONG_PRESS as Record<string, FieldNavLongPressActionLike>;
  assert.deepEqual(defaultIcons, {
    map: 'map',
    tasks: 'clipboard-list',
    differences: 'list-checks',
    chat: 'message-circle',
  });
  assert.deepEqual(defaultLongPress, {
    map: { kind: 'switch-map' },
    tasks: { kind: 'open-deferral', listKey: 'general' },
    differences: { kind: 'reset-filters' },
    chat: { kind: 'mention-focused-booth' },
  });

  const defaultNavItem = mod.defaultFieldNavItem as (tab: fieldPrefsMod.FieldTab) => FieldNavItemLike;
  const sanitizeLabel = mod.sanitizeFieldNavLabel as (raw: unknown) => string;
  const parseAction = mod.parseFieldNavLongPressAction as (
    raw: unknown,
    fallback: FieldNavLongPressActionLike,
  ) => FieldNavLongPressActionLike;
  const updateNavItem = mod.updateFieldNavItem as (
    nav: readonly FieldNavItemLike[],
    tab: fieldPrefsMod.FieldTab,
    patch: Partial<Omit<FieldNavItemLike, 'tab'>>,
  ) => FieldNavItemLike[];
  const resolveDeferralKey = mod.resolveFieldNavLongPressDeferralKey as (
    action: FieldNavLongPressActionLike,
    availableListIds: readonly string[],
  ) => string | null;

  assert.equal(typeof defaultNavItem, 'function');
  assert.equal(typeof sanitizeLabel, 'function');
  assert.equal(typeof parseAction, 'function');
  assert.equal(typeof updateNavItem, 'function');
  assert.equal(typeof resolveDeferralKey, 'function');

  // Default nav entries carry full custom fields
  const defaults = fieldPrefsMod.defaultFieldPreferences();
  const nav = defaults.nav as unknown as FieldNavItemLike[];
  assert.equal(nav.length, 4);
  for (const item of nav) {
    assert.deepEqual(item, defaultNavItem(item.tab));
  }

  // Label sanitization: trims, strips control chars, limits to 8 Unicode code points
  assert.equal(sanitizeLabel('  跑摊地图  '), '跑摊地图');
  assert.equal(sanitizeLabel('一二三四五六七八九十'), '一二三四五六七八');
  assert.equal(sanitizeLabel('𠀀二三四五六七八九'), '𠀀二三四五六七八');
  assert.equal(sanitizeLabel('a\nb\tc'), 'abc');
  assert.equal(sanitizeLabel(null), '');

  // Cross-tab free long-press assignment & appearance editing
  let edited = updateNavItem(nav, 'map', {
    icon: 'compass',
    color: 'sky',
    label: '场馆',
    longPress: { kind: 'open-deferral', listKey: 'custom_vip' },
  });
  edited = updateNavItem(edited, 'chat', {
    icon: 'send',
    color: 'rose',
    label: '联络',
    longPress: { kind: 'switch-map' },
  });
  edited = updateNavItem(edited, 'tasks', {
    longPress: { kind: 'none' },
  });

  // Visibility updates preserve all custom fields
  const hiddenDiff = fieldPrefsMod.setFieldTabVisibility(edited as never, 'differences', false) as unknown as FieldNavItemLike[];
  const mapAfterHide = hiddenDiff.find(item => item.tab === 'map')!;
  assert.equal(mapAfterHide.icon, 'compass');
  assert.equal(mapAfterHide.color, 'sky');
  assert.equal(mapAfterHide.label, '场馆');
  assert.deepEqual(mapAfterHide.longPress, { kind: 'open-deferral', listKey: 'custom_vip' });

  // Round 1 P2 regression: updateFieldNavItem hides when other tabs remain, and refuses hiding the last visible tab
  let navGuard = updateNavItem(edited, 'differences', { visible: false });
  assert.equal(navGuard.find(x => x.tab === 'differences')?.visible, false, 'updateFieldNavItem must allow hiding non-last tab');
  navGuard = updateNavItem(navGuard, 'chat', { visible: false });
  navGuard = updateNavItem(navGuard, 'tasks', { visible: false });
  assert.equal(navGuard.filter(x => x.visible).length, 1);
  const blockedLast = updateNavItem(navGuard, 'map', { visible: false });
  assert.equal(blockedLast.find(x => x.tab === 'map')?.visible, true, 'updateFieldNavItem must refuse hiding the last visible tab');

  // Deferral key resolution falls back to general if target list was deleted
  assert.equal(resolveDeferralKey({ kind: 'open-deferral', listKey: 'custom_vip' }, ['general', 'custom_vip']), 'custom_vip');
  assert.equal(resolveDeferralKey({ kind: 'open-deferral', listKey: 'custom_vip' }, ['general']), 'general');
  assert.equal(resolveDeferralKey({ kind: 'switch-map' }, ['general']), null);

  // Invalid / unknown action (e.g. double-tap) falls back safely
  assert.deepEqual(
    parseAction({ kind: 'double-tap' }, { kind: 'switch-map' }),
    { kind: 'switch-map' },
  );

  // Full persistence round-trip via parseFieldPreferences
  const reparsed = fieldPrefsMod.parseFieldPreferences({ nav: hiddenDiff }, 3);
  const reparsedNav = reparsed.nav as unknown as FieldNavItemLike[];
  assert.deepEqual(reparsedNav.find(x => x.tab === 'map'), mapAfterHide);
  assert.deepEqual(reparsedNav.find(x => x.tab === 'chat')?.longPress, { kind: 'switch-map' });
  assert.deepEqual(reparsedNav.find(x => x.tab === 'tasks')?.longPress, { kind: 'none' });
  assert.equal(reparsedNav.find(x => x.tab === 'differences')?.visible, false);

  // Legacy migration: old nav without custom fields + legacy deferral.longPressListKey migrates into tasks.longPress
  const legacyParsed = fieldPrefsMod.parseFieldPreferences({
    nav: [
      { tab: 'map', visible: true },
      { tab: 'tasks', visible: true },
      { tab: 'differences', visible: true },
      { tab: 'chat', visible: true },
    ],
    deferral: {
      longPressListKey: 'signing',
    },
  }, 3);
  const legacyNav = legacyParsed.nav as unknown as FieldNavItemLike[];
  assert.deepEqual(legacyNav.find(x => x.tab === 'tasks')?.longPress, {
    kind: 'open-deferral',
    listKey: 'signing',
  });
  assert.equal(legacyNav.find(x => x.tab === 'map')?.icon, 'map');
  assert.equal(legacyNav.find(x => x.tab === 'map')?.color, 'default');
  assert.equal(legacyNav.find(x => x.tab === 'map')?.label, '');
});

/* ============================================================================
 * 5. CSS Anti-Leak Invariants (Horizontal Search Bars & <label> Rows)
 * ============================================================================ */

function extractSelectorBlocks(css: string, selectorToken: string): string {
  const escaped = selectorToken.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`[^}]*${escaped}[^{]*\\{([^}]*)\\}`, 'g');
  let combined = '';
  for (const match of css.matchAll(pattern)) {
    combined += `\n${match[1] ?? ''}`;
  }
  return combined;
}

test('CSS prevents legacy label column leak via shared .ui-search-box and targeted horizontal row rules without breaking vertical forms', async () => {
  const foundationCss = await readFile(new URL('../src/styles/ui-foundation.css', import.meta.url), 'utf8');
  const searchBoxCss = await readFile(new URL('../src/ui/search-box.css', import.meta.url), 'utf8');
  const filterCss = await readFile(new URL('../src/components/field/field-shared-booth-filter.css', import.meta.url), 'utf8');
  const deferralCss = await readFile(new URL('../src/components/field/deferral-editor.css', import.meta.url), 'utf8');
  const glossaryCss = await readFile(new URL('../src/components/translation-glossary.css', import.meta.url), 'utf8');
  const excelIoCss = await readFile(new URL('../src/components/excel-io/excel-io.css', import.meta.url), 'utf8');

  // Per #33/#34: ui-foundation.css must import shared search-box.css and must NOT globally flip all [data-ui-root] labels to row
  assert.match(
    foundationCss,
    /@import\s+["']\.\.\/ui\/search-box\.css["']/,
    'src/styles/ui-foundation.css must import ../ui/search-box.css',
  );
  assert.doesNotMatch(
    foundationCss,
    /\[data-ui-root\]\s*:where\([^)]*\blabel\b[^)]*\)[^{]*\{[^}]*flex-direction\s*:\s*row\b/s,
    'src/styles/ui-foundation.css must NOT globally flip [data-ui-root] labels to row (preserves ~199 vertical forms)',
  );

  // Shared .ui-search-box provides horizontal single-frame search bar with borderless inner input and single focus ring
  const searchBoxRules = extractSelectorBlocks(searchBoxCss, '.ui-search-box');
  assert.match(
    searchBoxRules,
    /(?:display\s*:\s*grid|flex-direction\s*:\s*row\b)/,
    'src/ui/search-box.css .ui-search-box must define horizontal grid or row layout',
  );
  assert.match(
    searchBoxCss,
    /\.ui-search-box\s*>\s*input[\s\S]*?box-shadow\s*:\s*none/,
    'src/ui/search-box.css must suppress legacy input box-shadow inside .ui-search-box',
  );

  // Explicit horizontal guards on <label>-based rows/bars
  const pickerRowRules = extractSelectorBlocks(filterCss, '.field-booth-picker__row');
  assert.match(
    pickerRowRules,
    /(?:flex-direction\s*:\s*row\b|grid-template-columns\s*:)/,
    'field-shared-booth-filter.css .field-booth-picker__row must enforce horizontal layout (flex-direction: row or grid-template-columns)',
  );
  assert.match(
    extractSelectorBlocks(deferralCss, '.dl-name'),
    /flex-direction\s*:\s*row\b/,
    'deferral-editor.css .dl-name must declare flex-direction: row',
  );
  assert.match(
    extractSelectorBlocks(excelIoCss, '.excel-io-check'),
    /flex-direction\s*:\s*row\b/,
    'excel-io.css .excel-io-check must declare flex-direction: row',
  );

  // Glossary search either migrated to .ui-search-box (no vertical <label> leak) or declares flex-direction: row
  const glossaryTsx = await readFile(new URL('../src/components/TranslationGlossaryPage.tsx', import.meta.url), 'utf8');
  const glossaryUsesSharedBox = glossaryTsx.includes('ui-search-box');
  const glossaryDeclaresRow = /flex-direction\s*:\s*row\b/.test(extractSelectorBlocks(glossaryCss, '.glossary-search'));
  assert.ok(
    glossaryUsesSharedBox || glossaryDeclaresRow,
    'Glossary search must use .ui-search-box or explicitly declare flex-direction: row on .glossary-search',
  );
});
