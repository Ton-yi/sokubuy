import assert from 'node:assert/strict';
import test from 'node:test';
import * as boothsMod from '../src/domain/booths.ts';
import * as eventPrefsMod from '../src/lib/event-preferences.ts';
import * as deferralsMod from '../src/lib/field-deferrals.ts';
import { loadFieldOperations } from '../src/lib/field-operations.ts';
import { createRehearsalSupabaseClient } from '../src/lib/rehearsal-field-client.ts';

type FormatBoothCodeFn = (
  boothCode: string,
  mapBoothHyphenated: boolean,
  options?: { prefix?: string },
) => string;

type CanonicalKeyFn = (boothCode: string) => string;

/* ============================================================================
 * 1. O(1) Booth Code Display Formatting & Hyphen-Insensitive Equivalence
 * ============================================================================ */

test('formatBoothCodeForDisplay handles ASCII, kana, kanji (incl. Ext-B), hangul, half-booths, joined booths, and free text idempotently', () => {
  const format = (boothsMod as Record<string, unknown>).formatBoothCodeForDisplay as FormatBoothCodeFn;
  assert.equal(typeof format, 'function', 'src/domain/booths.ts must export formatBoothCodeForDisplay');

  const pairs: readonly [compact: string, hyphenated: string][] = [
    ['A01', 'A-01'],
    ['A01a', 'A-01a'],
    ['AB12b', 'AB-12b'],
    ['ab03b', 'ab-03b'],
    ['あ01a', 'あ-01a'],
    ['アー12b', 'アー-12b'],
    ['カ05', 'カ-05'],
    ['東01a', '東-01a'],
    ['𠀀03b', '𠀀-03b'],
    ['가04a', '가-04a'],
    ['A01ab', 'A-01ab'],
    ['A01·02', 'A-01·02'],
    ['A01a·02b', 'A-01a·02b'],
    ['A01·A02', 'A-01·A-02'],
    ['東12ab', '東-12ab'],
    ['가09a·09b', '가-09a·09b'],
  ];

  for (const [compact, hyphenated] of pairs) {
    assert.equal(format(compact, true), hyphenated, `compact -> hyphenated: ${compact}`);
    assert.equal(format(hyphenated, false), compact, `hyphenated -> compact: ${hyphenated}`);
    // Idempotency
    assert.equal(format(hyphenated, true), hyphenated, `idempotent hyphenated: ${hyphenated}`);
    assert.equal(format(compact, false), compact, `idempotent compact: ${compact}`);
    // Round-trip reversibility
    assert.equal(format(format(compact, true), false), compact, `roundtrip compact: ${compact}`);
    assert.equal(format(format(hyphenated, false), true), hyphenated, `roundtrip hyphenated: ${hyphenated}`);
  }

  // Free text or non-standard labels are returned untouched without throwing
  for (const freeText of ['', '东馆入口处', '临时摊位', '123', '---', '大厅北侧集合']) {
    assert.equal(format(freeText, true), freeText, `free text hyphenated: ${freeText}`);
    assert.equal(format(freeText, false), freeText, `free text compact: ${freeText}`);
  }
});

test('canonicalBoothCodeLookupKey provides hyphen-insensitive search/match equivalence across scripts', () => {
  const canonical = (boothsMod as Record<string, unknown>).canonicalBoothCodeLookupKey as CanonicalKeyFn;
  assert.equal(typeof canonical, 'function', 'src/domain/booths.ts must export canonicalBoothCodeLookupKey');

  const equivalentPairs: readonly [string, string][] = [
    ['A-01a', 'A01a'],
    ['Ａ－０１ａ', 'A01a'],
    ['東-12ab', '東12ab'],
    ['가-04b', '가04b'],
    ['アー-09a', 'アー09a'],
    ['A-01·02', 'A01·02'],
  ];
  for (const [a, b] of equivalentPairs) {
    assert.equal(canonical(a), canonical(b), `expected canonical equivalence for ${a} vs ${b}`);
  }
  assert.notEqual(canonical('A-01a'), canonical('A-01b'));
  assert.notEqual(canonical('A-01a'), canonical('B-01a'));
});

test('formatBoothCodeForDisplay meets O(1) performance budget on 33,000+ booths', t => {
  const format = (boothsMod as Record<string, unknown>).formatBoothCodeForDisplay as FormatBoothCodeFn;
  assert.equal(typeof format, 'function', 'src/domain/booths.ts must export formatBoothCodeForDisplay');

  const prefixes = ['A', 'AB', 'あ', 'アー', '東', '𠀀', '가'];
  const codes = Array.from({ length: 33_600 }, (_, i) => {
    const p = prefixes[i % prefixes.length]!;
    const num = String((i % 99) + 1).padStart(2, '0');
    const suf = i % 5 === 0 ? 'ab' : i % 2 === 0 ? 'a' : 'b';
    return i % 3 === 0 ? `${p}-${num}${suf}` : `${p}${num}${suf}`;
  });

  // Warmup
  for (let i = 0; i < 1000; i++) {
    format(codes[i]!, true);
    format(codes[i]!, false);
  }

  const start = performance.now();
  let formattedCount = 0;
  for (let i = 0; i < codes.length; i++) {
    const h = format(codes[i]!, true);
    const c = format(h, false);
    if (c.length > 0) formattedCount++;
  }
  const elapsedMs = performance.now() - start;
  t.diagnostic(`33,600 x 2 formatBoothCodeForDisplay took ${elapsedMs.toFixed(2)} ms`);
  assert.equal(formattedCount, codes.length);
  assert.ok(elapsedMs < 120, `Expected 33,600 x 2 display format passes < 120ms, got ${elapsedMs.toFixed(2)}ms`);
});

/* ============================================================================
 * 2. Activity-level Multi-Deferral Domain Helpers & Validation
 * ============================================================================ */

test('event-preferences exposes single/dual/multi modes, built-in protection, and strict validation', () => {
  const mod = eventPrefsMod as Record<string, unknown>;
  assert.deepEqual(mod.EVENT_DEFERRAL_MODES, ['single', 'dual', 'multi']);
  assert.deepEqual(mod.BUILTIN_DEFERRAL_LIST_IDS, ['general', 'signing']);
  assert.equal(mod.DEFERRAL_LIST_NAME_MAX_LENGTH, 10);
  assert.equal(mod.DEFERRAL_LIST_MAX_COUNT, 12);

  const defaults = eventPrefsMod.readEventPreferences({}) as unknown as Record<string, unknown>;
  assert.equal(defaults.deferralMode, 'single');
  assert.equal(defaults.dualDeferralEnabled, false);
  assert.ok(Array.isArray(defaults.deferralLists));
  // Wave 2: default deferralLists starts with single [general] list
  assert.equal((defaults.deferralLists as unknown[]).length, 1);

  const legacyDual = eventPrefsMod.readEventPreferences({ dualDeferralEnabled: true }) as unknown as Record<string, unknown>;
  assert.equal(legacyDual.deferralMode, 'dual');
  assert.equal(legacyDual.dualDeferralEnabled, true);

  const validate = mod.validateDeferralLists as (lists: unknown[]) => { ok: boolean; error?: string; lists?: unknown[] };
  const resolveActive = mod.resolveActiveDeferralLists as (prefs: unknown) => Array<{ id: string }>;
  const countChars = mod.countDeferralNameChars as (name: string) => number;
  const genId = mod.generateCustomDeferralListId as (existing: readonly string[]) => string;
  const isBuiltin = mod.isBuiltinDeferralListId as (id: string) => boolean;
  const isValidId = mod.isValidDeferralListId as (id: string) => boolean;

  assert.equal(typeof validate, 'function');
  assert.equal(typeof resolveActive, 'function');
  assert.equal(typeof countChars, 'function');
  assert.equal(typeof genId, 'function');
  assert.equal(isBuiltin('general'), true);
  assert.equal(isBuiltin('signing'), true);
  assert.equal(isBuiltin('custom_vip'), false);
  assert.equal(isValidId('custom_vip'), true);
  assert.equal(isValidId('BadId'), false);
  assert.equal(countChars('𠀀一二三四五六七八九'), 10);

  // Valid multi-list with customized built-ins and custom entry
  const validLists = [
    { id: 'general', name: '', icon: 'clock', color: 'amber', builtIn: true },
    { id: 'signing', name: '签绘色纸', icon: 'sparkles', color: 'violet', builtIn: true },
    { id: 'custom_vip', name: 'VIP优先', icon: 'star', color: 'rose' },
  ];
  assert.equal(validate(validLists).ok, true);

  // Missing general rejected (Wave 2: signing is deletable, general stays required & first)
  assert.equal(validate([validLists[0]!, validLists[2]!]).ok, true);
  assert.equal(validate([validLists[1]!, validLists[2]!]).ok, false);
  // Empty custom name rejected
  assert.equal(validate([validLists[0]!, validLists[1]!, { id: 'custom_a', name: '   ', icon: 'star', color: 'rose' }]).ok, false);
  // > 10 chars rejected
  assert.equal(validate([validLists[0]!, validLists[1]!, { id: 'custom_a', name: '一二三四五六七八九十超', icon: 'star', color: 'rose' }]).ok, false);
  // Duplicate ID rejected
  assert.equal(validate([...validLists, { id: 'custom_vip', name: '重复', icon: 'flag', color: 'sky' }]).ok, false);
  // > 12 total lists rejected
  const thirteen = [
    validLists[0]!,
    validLists[1]!,
    ...Array.from({ length: 11 }, (_, i) => ({ id: `custom_${i + 1}`, name: `列表${i + 1}`, icon: 'tag', color: 'sky' })),
  ];
  assert.equal(validate(thirteen).ok, false);

  // resolveActiveDeferralLists filters by mode
  assert.deepEqual(resolveActive({ deferralMode: 'single', deferralLists: validLists }).map(l => l.id), ['general']);
  assert.deepEqual(resolveActive({ deferralMode: 'dual', deferralLists: validLists }).map(l => l.id), ['general', 'signing']);
  assert.deepEqual(resolveActive({ deferralMode: 'multi', deferralLists: validLists }).map(l => l.id), ['general', 'signing', 'custom_vip']);

  // generateCustomDeferralListId returns valid unique ID
  const nextId = genId(validLists.map(l => l.id));
  assert.equal(isValidId(nextId), true);
  assert.equal(validLists.some(l => l.id === nextId), false);
});

test('fieldDeferralSummaries and resolveVisibleDeferralKinds support arbitrary custom deferral lists', () => {
  const mod = deferralsMod as Record<string, unknown>;
  assert.equal(typeof mod.isValidDeferralKind, 'function');
  const isValidKind = mod.isValidDeferralKind as (v: unknown) => boolean;
  assert.equal(isValidKind('general'), true);
  assert.equal(isValidKind('custom_vip'), true);
  assert.equal(isValidKind('INVALID'), false);

  const rows = [
    { taskId: 't1', boothId: 'b1', eventDay: '2026-12-30', dueAt: '2026-12-30T05:00Z', deferralKind: 'general' },
    { taskId: 't2', boothId: 'b2', eventDay: '2026-12-30', dueAt: '2026-12-30T04:00Z', deferralKind: 'custom_vip' },
    { taskId: 't3', boothId: 'b3', eventDay: '2026-12-30', dueAt: '2026-12-30T08:00Z', deferralKind: 'custom_vip' },
  ];
  const tasks = [
    { taskId: 't1', eventBoothId: 'b1', eventDay: '2026-12-30' },
    { taskId: 't2', eventBoothId: 'b2', eventDay: '2026-12-30' },
    { taskId: 't3', eventBoothId: 'b3', eventDay: '2026-12-30' },
  ];
  const summaries = deferralsMod.fieldDeferralSummaries(rows as never, tasks, Date.parse('2026-12-30T06:00Z')) as Record<string, { count: number; dueCount: number }>;
  assert.deepEqual(summaries.general, { count: 1, dueCount: 1 });
  assert.deepEqual(summaries.signing, { count: 0, dueCount: 0 });
  assert.deepEqual(summaries.custom_vip, { count: 2, dueCount: 1 });
});

/* ============================================================================
 * 3. Rehearsal Client Parity: O(1) Separator & Multi-Deferral Mutex / Deletion
 * ============================================================================ */

test('rehearsal client switches mapBoothHyphenated in O(1) without rewriting map units or templateVersionId', async () => {
  const sandbox = createRehearsalSupabaseClient({ reset: true });
  const { client, teamId, eventId, location } = sandbox;
  const beforeMap = sandbox.getActivity(location.mapId)!.map;
  const beforeVersion = beforeMap.templateVersionId;
  const beforeCodes = beforeMap.units.map(u => [u.id, u.code]);

  for (const enabled of [true, false, true]) {
    const res = await client.rpc('update_event_preferences', {
      p_team_id: teamId,
      p_event_id: eventId,
      p_preferences: { mapBoothHyphenated: enabled },
    });
    assert.equal(res.error, null);
    assert.equal(res.data.mapBoothHyphenated, enabled);
    const snap = await loadFieldOperations(client, teamId, eventId, new AbortController().signal);
    assert.equal(Reflect.get(snap, 'mapBoothHyphenated'), enabled);
    const afterMap = sandbox.getActivity(location.mapId)!.map;
    assert.equal(afterMap.templateVersionId, beforeVersion, 'rehearsal templateVersionId must not change on separator toggle');
    assert.deepEqual(afterMap.units.map(u => [u.id, u.code]), beforeCodes, 'rehearsal map units must not be rewritten on separator toggle');
  }
});

test('rehearsal client supports multi-deferral lists, single-active-queue mutex, and safe deletion migration to general', async () => {
  const sandbox = createRehearsalSupabaseClient({ reset: true });
  const { client, teamId, eventId, userId } = sandbox;
  const signal = new AbortController().signal;

  const enable = await client.rpc('update_event_preferences', {
    p_team_id: teamId,
    p_event_id: eventId,
    p_preferences: {
      deferralMode: 'multi',
      deferralLists: [
        { id: 'general', name: '', icon: 'clock', color: 'amber' },
        { id: 'signing', name: '签绘', icon: 'pen', color: 'violet' },
        { id: 'custom_vip', name: 'VIP优先', icon: 'star', color: 'rose' },
        { id: 'custom_pack', name: '打包', icon: 'shopping-bag', color: 'sky' },
      ],
    },
  });
  assert.equal(enable.error, null);
  assert.equal(enable.data.deferralMode, 'multi');
  assert.equal(enable.data.deferralLists.length, 4);

  const initial = await deferralsMod.requestSnapshot(client, { teamId, eventId, userId }, signal);
  const sample = initial.rows[0]!;
  assert.ok(sample && sample.boothId);

  // Move booth into custom_vip -> strictly 1 active row for that booth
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
      signingNote: 'rehearsal-vip',
      revision: null,
      audience: { kind: 'self' },
    },
  });
  const activeForBooth = inVip.rows.filter(r => r.boothId === sample.boothId);
  assert.equal(activeForBooth.length, 1, 'rehearsal must maintain single active deferral per booth');
  assert.equal(activeForBooth[0]!.deferralKind, 'custom_vip');

  // Delete custom_vip -> Wave 2: active deferral is cancelled directly (back to un-deferred, 0 active rows)
  const afterDelete = await client.rpc('update_event_preferences', {
    p_team_id: teamId,
    p_event_id: eventId,
    p_preferences: {
      deferralLists: [
        { id: 'general', name: '', icon: 'clock', color: 'amber' },
        { id: 'signing', name: '签绘', icon: 'pen', color: 'violet' },
        { id: 'custom_pack', name: '打包', icon: 'shopping-bag', color: 'sky' },
      ],
    },
  });
  assert.equal(afterDelete.error, null);
  const reread = await deferralsMod.requestSnapshot(client, { teamId, eventId, userId }, signal);
  const remaining = reread.rows.filter(r => r.boothId === sample.boothId);
  assert.equal(remaining.length, 0);
});

/* ============================================================================
 * 4. Shared 4-Row Booth Filter State Engine & 33,000+ Booth Perf Budget
 * ============================================================================ */

type FilterEngineModule = {
  FIELD_BOOTH_FILTER_STATUS_OPTIONS: readonly string[];
  FIELD_BOOTH_FILTER_STORAGE_PREFIX: string;
  defaultFieldBoothSharedFilter: () => {
    statuses: Record<string, 'include' | 'exclude' | undefined>;
    deferralListId: string | null;
    assigneeEnabled: boolean;
    assigneeUserId: string | null;
    customerNames: string[];
  };
  normalizeFilterCustomerKey: (name: string) => string;
  sanitizeFieldBoothStatusFilter: (raw: unknown) => Record<string, 'include' | 'exclude'>;
  sanitizeFieldBoothSharedFilter: (raw: unknown) => {
    statuses: Record<string, 'include' | 'exclude'>;
    deferralListId: string | null;
    assigneeEnabled: boolean;
    assigneeUserId: string | null;
    customerNames: string[];
  };
  cycleFieldBoothStatusFilter: (
    current: Record<string, 'include' | 'exclude'>,
    status: 'partial' | 'unavailable' | 'purchased',
  ) => Record<string, 'include' | 'exclude'>;
  matchesFieldBoothStatusFilter: (
    status: 'partial' | 'unavailable' | 'purchased' | 'not_recorded' | 'cancelled',
    filter: Record<string, 'include' | 'exclude'>,
  ) => boolean;
  resolveEffectiveAssigneeFilterId: (
    filter: { assigneeEnabled: boolean; assigneeUserId: string | null },
    currentUserId: string,
  ) => string | null;
  isFieldBoothSharedFilterActive: (filter: unknown) => boolean;
  countActiveFieldBoothFilters: (filter: unknown) => number;
  resetFieldBoothSharedFilter: () => ReturnType<FilterEngineModule['defaultFieldBoothSharedFilter']>;
  readFieldBoothSharedFilter: (scope: string, storage?: Pick<Storage, 'getItem'>) => ReturnType<FilterEngineModule['sanitizeFieldBoothSharedFilter']>;
  writeFieldBoothSharedFilter: (scope: string, filter: unknown, storage?: Pick<Storage, 'setItem'>) => void;
  buildFieldBoothFilterIndex: (entries: ReadonlyArray<{
    boothId: string;
    purchaseStatus: 'partial' | 'unavailable' | 'purchased' | 'not_recorded' | 'cancelled';
    activeDeferralKind?: string | null;
    assigneeIds?: readonly string[];
    customerNames?: readonly string[];
  }>) => {
    readonly totalCount: number;
    match: (filter: unknown, currentUserId: string) => Set<string> | null;
  };
  filterFieldBoothEntries: <T extends {
    boothId: string;
    purchaseStatus: 'partial' | 'unavailable' | 'purchased' | 'not_recorded' | 'cancelled';
    activeDeferralKind?: string | null;
    assigneeIds?: readonly string[];
    customerNames?: readonly string[];
  }>(entries: readonly T[], filter: unknown, currentUserId: string) => T[];
};

const filterEngineModulePath = '../src/components/field/field-booth-filter-engine.ts';

test('shared 4-row booth filter engine supports 4-state tri-mode statuses, legacy pending/cancelled cleanup, deferral, assignee, and multi-customer filters', async () => {
  const engine = (await import(filterEngineModulePath)) as FilterEngineModule;

  assert.deepEqual([...engine.FIELD_BOOTH_FILTER_STATUS_OPTIONS], ['all', 'partial', 'unavailable', 'purchased']);

  // Tri-state cycle: off -> include -> exclude -> off
  const s1 = engine.cycleFieldBoothStatusFilter({}, 'partial');
  assert.deepEqual(s1, { partial: 'include' });
  const s2 = engine.cycleFieldBoothStatusFilter(s1, 'partial');
  assert.deepEqual(s2, { partial: 'exclude' });
  const s3 = engine.cycleFieldBoothStatusFilter(s2, 'partial');
  assert.deepEqual(s3, {});

  // Smooth cleanup of legacy pending & cancelled keys from local storage
  const cleanedStatuses = engine.sanitizeFieldBoothStatusFilter({
    pending: 'include',
    cancelled: 'exclude',
    partial: 'include',
    purchased: 'exclude',
    bogus: 'include',
  });
  assert.deepEqual(cleanedStatuses, { partial: 'include', purchased: 'exclude' });
  assert.equal('pending' in cleanedStatuses, false);
  assert.equal('cancelled' in cleanedStatuses, false);

  const mem = new Map<string, string>();
  const storage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, v); },
  };
  mem.set(
    `${engine.FIELD_BOOTH_FILTER_STORAGE_PREFIX}scope-1`,
    JSON.stringify({
      statuses: { pending: 'include', cancelled: 'include', unavailable: 'exclude' },
      deferralListId: 'custom_vip',
      assigneeEnabled: true,
      assigneeUserId: null,
      customerNames: ['  客户甲 ', '客户甲', '客户乙'],
    }),
  );
  const restored = engine.readFieldBoothSharedFilter('scope-1', storage);
  assert.deepEqual(restored.statuses, { unavailable: 'exclude' });
  assert.equal(restored.deferralListId, 'custom_vip');
  assert.equal(restored.assigneeEnabled, true);
  assert.equal(restored.assigneeUserId, null);
  assert.equal(restored.customerNames.length, 2);
  assert.equal(engine.isFieldBoothSharedFilterActive(restored), true);
  assert.ok(engine.countActiveFieldBoothFilters(restored) >= 4);

  // Round-trip write/read
  engine.writeFieldBoothSharedFilter('scope-2', restored, storage);
  assert.deepEqual(engine.readFieldBoothSharedFilter('scope-2', storage), restored);

  // Assignee resolution: disabled -> null; enabled + null -> currentUserId; enabled + teammate -> teammate
  assert.equal(engine.resolveEffectiveAssigneeFilterId({ assigneeEnabled: false, assigneeUserId: 'u-2' }, 'u-me'), null);
  assert.equal(engine.resolveEffectiveAssigneeFilterId({ assigneeEnabled: true, assigneeUserId: null }, 'u-me'), 'u-me');
  assert.equal(engine.resolveEffectiveAssigneeFilterId({ assigneeEnabled: true, assigneeUserId: 'u-2' }, 'u-me'), 'u-2');

  // Compound filtering across all 4 rows
  const entries = [
    { boothId: 'b1', purchaseStatus: 'partial' as const, activeDeferralKind: 'custom_vip', assigneeIds: ['u-me'], customerNames: ['客户甲'] },
    { boothId: 'b2', purchaseStatus: 'purchased' as const, activeDeferralKind: 'custom_vip', assigneeIds: ['u-me'], customerNames: ['客户甲'] },
    { boothId: 'b3', purchaseStatus: 'partial' as const, activeDeferralKind: 'general', assigneeIds: ['u-me'], customerNames: ['客户乙'] },
    { boothId: 'b4', purchaseStatus: 'unavailable' as const, activeDeferralKind: 'custom_vip', assigneeIds: ['u-2'], customerNames: ['客户乙', '客户丙'] },
    { boothId: 'b5', purchaseStatus: 'not_recorded' as const, activeDeferralKind: null, assigneeIds: ['u-2'], customerNames: ['客户丙'] },
  ];

  // Empty filter returns all
  assert.equal(engine.filterFieldBoothEntries(entries, engine.resetFieldBoothSharedFilter(), 'u-me').length, 5);

  // Status include partial + exclude purchased
  assert.deepEqual(
    engine.filterFieldBoothEntries(
      entries,
      { ...engine.defaultFieldBoothSharedFilter(), statuses: { partial: 'include', purchased: 'exclude' } },
      'u-me',
    ).map(e => e.boothId),
    ['b1', 'b3'],
  );

  // Deferral list + assignee (self) + multi-customer
  assert.deepEqual(
    engine.filterFieldBoothEntries(
      entries,
      {
        statuses: { unavailable: 'exclude' },
        deferralListId: 'custom_vip',
        assigneeEnabled: true,
        assigneeUserId: null,
        customerNames: ['客户甲', '客户丙'],
      },
      'u-me',
    ).map(e => e.boothId),
    ['b1', 'b2'],
  );

  // Assignee switched to teammate u-2 + customer 客户丙
  assert.deepEqual(
    engine.filterFieldBoothEntries(
      entries,
      {
        statuses: {},
        deferralListId: null,
        assigneeEnabled: true,
        assigneeUserId: 'u-2',
        customerNames: ['客户丙'],
      },
      'u-me',
    ).map(e => e.boothId),
    ['b4', 'b5'],
  );
});

test('shared booth filter index meets performance budget on 33,600 booths', async t => {
  const engine = (await import(filterEngineModulePath)) as FilterEngineModule;

  const statuses = ['partial', 'unavailable', 'purchased', 'not_recorded'] as const;
  const deferrals = [null, 'general', 'signing', 'custom_vip', 'custom_pack'] as const;
  const users = ['u-me', 'u-2', 'u-3', 'u-4'] as const;
  const customers = Array.from({ length: 40 }, (_, i) => `客户${i}`);

  const entries = Array.from({ length: 33_600 }, (_, i) => ({
    boothId: `booth-${i}`,
    purchaseStatus: statuses[i % statuses.length]!,
    activeDeferralKind: deferrals[i % deferrals.length]!,
    assigneeIds: [users[i % users.length]!],
    customerNames: [customers[i % customers.length]!, customers[(i + 7) % customers.length]!],
  }));

  const buildStart = performance.now();
  const index = engine.buildFieldBoothFilterIndex(entries);
  const buildMs = performance.now() - buildStart;
  t.diagnostic(`buildFieldBoothFilterIndex(33,600) took ${buildMs.toFixed(2)} ms`);
  assert.equal(index.totalCount, 33_600);

  // Empty filter fast-path returns null in O(1)
  const emptyStart = performance.now();
  assert.equal(index.match(engine.defaultFieldBoothSharedFilter(), 'u-me'), null);
  const emptyMs = performance.now() - emptyStart;
  assert.ok(emptyMs < 2, `Empty filter fast-path must be O(1), took ${emptyMs.toFixed(2)}ms`);

  const compoundFilter = {
    statuses: { partial: 'include' as const, purchased: 'exclude' as const },
    deferralListId: 'custom_vip',
    assigneeEnabled: true,
    assigneeUserId: 'u-2',
    customerNames: ['客户1', '客户5', '客户9'],
  };

  // Warmup
  index.match(compoundFilter, 'u-me');

  const queryStart = performance.now();
  const matched = index.match(compoundFilter, 'u-me');
  const queryMs = performance.now() - queryStart;
  t.diagnostic(`33,600-booth compound index.match took ${queryMs.toFixed(2)} ms (hits=${matched?.size ?? 0})`);

  assert.ok(matched instanceof Set);
  assert.ok(queryMs < 20, `Expected 33,600-booth filter pass < 20ms, got ${queryMs.toFixed(2)}ms`);

  // Verify exact parity against reference linear filter
  const expectedIds = new Set(
    entries
      .filter(e =>
        e.purchaseStatus === 'partial'
        && e.activeDeferralKind === 'custom_vip'
        && e.assigneeIds.includes('u-2')
        && e.customerNames.some(c => c === '客户1' || c === '客户5' || c === '客户9'),
      )
      .map(e => e.boothId),
  );
  assert.deepEqual(matched, expectedIds);
});

/* ============================================================================
 * 5. Deferral-List-to-Route Generation (due_time vs shortest_path 2-Opt)
 * ============================================================================ */

test('planDeferralListRoute supports ascending due_time order and 2-Opt shortest_path optimization', async () => {
  const plannerMod = (await import('../src/domain/route-auto-planner.ts')) as Record<string, unknown>;
  const planDeferralListRoute = plannerMod.planDeferralListRoute as
    (input: {
        nodes: ReadonlyArray<{
          boothId: string;
          boothCode: string;
          mapId: string;
          dueAt: string | number;
          x?: number | null;
          y?: number | null;
        }>;
        strategy: 'due_time' | 'shortest_path';
        mapId?: string;
        anchor?: 'keep_first' | 'top_left' | 'top_right' | 'bottom_left' | 'bottom_right';
      }) => {
        orderedNodes: Array<{ boothId: string }>;
        orderedBoothIds: string[];
        strategy: 'due_time' | 'shortest_path';
        beforeDistance: number;
        afterDistance: number;
        savedPercent: number;
        unlocatedCount: number;
        elapsedMs: number;
      };

  assert.equal(typeof planDeferralListRoute, 'function', 'src/domain/route-auto-planner.ts must export planDeferralListRoute');

  // Figure-8 crossed layout when visited strictly by dueAt order:
  // b1 (10:30, 0,0) -> b2 (11:00, 1,1) -> b3 (11:30, 0,1) -> b4 (12:00, 1,0) + unlocated b5 (11:15) + other-map b6
  const nodes = [
    { boothId: 'b4', boothCode: 'A-04', mapId: 'map-east', dueAt: '2026-12-30T12:00:00+09:00', x: 1, y: 0 },
    { boothId: 'b2', boothCode: 'A-02', mapId: 'map-east', dueAt: '2026-12-30T11:00:00+09:00', x: 1, y: 1 },
    { boothId: 'b5', boothCode: 'A-05', mapId: 'map-east', dueAt: '2026-12-30T11:15:00+09:00', x: null, y: null },
    { boothId: 'b1', boothCode: 'A-01', mapId: 'map-east', dueAt: '2026-12-30T10:30:00+09:00', x: 0, y: 0 },
    { boothId: 'b3', boothCode: 'A-03', mapId: 'map-east', dueAt: '2026-12-30T11:30:00+09:00', x: 0, y: 1 },
    { boothId: 'b6', boothCode: 'B-01', mapId: 'map-west', dueAt: '2026-12-30T10:00:00+09:00', x: 0.2, y: 0.2 },
  ];

  // 1) due_time strategy: strictly ascending dueAt, filtered to map-east
  const byTime = planDeferralListRoute({ nodes, strategy: 'due_time', mapId: 'map-east' });
  assert.equal(byTime.strategy, 'due_time');
  assert.deepEqual(byTime.orderedBoothIds, ['b1', 'b2', 'b5', 'b3', 'b4']);
  assert.equal(byTime.orderedNodes.length, 5);

  // 2) shortest_path strategy: starts at earliest due (b1) with keep_first, eliminates crossing (length ~3.83 -> 3.0), unlocated at tail
  const shortest = planDeferralListRoute({ nodes, strategy: 'shortest_path', mapId: 'map-east', anchor: 'keep_first' });
  assert.equal(shortest.strategy, 'shortest_path');
  assert.equal(shortest.orderedBoothIds[0], 'b1', 'keep_first must anchor at earliest due stop');
  assert.equal(shortest.orderedBoothIds[shortest.orderedBoothIds.length - 1], 'b5', 'unlocated stop must stay at tail');
  assert.equal(shortest.unlocatedCount, 1);
  assert.ok(
    shortest.afterDistance < shortest.beforeDistance - 0.5,
    `shortest_path must uncross bowtie (${shortest.afterDistance} < ${shortest.beforeDistance})`,
  );
  assert.ok(Math.abs(shortest.afterDistance - 3) < 1e-9);
});

/* ============================================================================
 * 6. FieldMapNavMenu Collapse & Expand/Collapse-All-Routes State Persistence
 * ============================================================================ */

test('FieldMapNavMenu collapse sections and allRoutesExpanded persist cleanly via field-preferences', async () => {
  const prefsMod = (await import('../src/lib/field-preferences.ts')) as Record<string, unknown>;

  assert.deepEqual(prefsMod.FIELD_MAP_NAV_SECTIONS, ['maps', 'filters']);
  assert.equal(prefsMod.FIELD_MAP_NAV_UI_STORAGE_PREFIX, 'stallrun.field-map-nav-ui.v1:');

  const defaultUi = prefsMod.defaultFieldMapNavUiState as () => { collapsedSections: Record<string, boolean>; allRoutesExpanded: boolean };
  const parseUi = prefsMod.parseFieldMapNavUiState as (raw: unknown) => { collapsedSections: Record<string, boolean>; allRoutesExpanded: boolean };
  const toggleSection = prefsMod.toggleFieldMapNavSection as (state: ReturnType<typeof defaultUi>, section: string) => ReturnType<typeof defaultUi>;
  const setAllRoutes = prefsMod.setFieldMapNavAllRoutesExpanded as (state: ReturnType<typeof defaultUi>, expanded: boolean) => ReturnType<typeof defaultUi>;
  const readUi = prefsMod.readFieldMapNavUiState as (scope: string, storage?: Pick<Storage, 'getItem'>) => ReturnType<typeof defaultUi>;
  const writeUi = prefsMod.writeFieldMapNavUiState as (scope: string, state: ReturnType<typeof defaultUi>, storage?: Pick<Storage, 'setItem'>) => void;
  const parsePrefs = prefsMod.parseFieldPreferences as (raw: unknown, version?: 1 | 2 | 3) => { mapNav: ReturnType<typeof defaultUi> };

  assert.equal(typeof defaultUi, 'function');
  assert.equal(typeof parseUi, 'function');
  assert.equal(typeof toggleSection, 'function');
  assert.equal(typeof setAllRoutes, 'function');
  assert.equal(typeof readUi, 'function');
  assert.equal(typeof writeUi, 'function');

  const initial = defaultUi();
  assert.deepEqual(initial, { collapsedSections: { maps: false, filters: false }, allRoutesExpanded: true });

  const collapsedMaps = toggleSection(initial, 'maps');
  assert.equal(collapsedMaps.collapsedSections.maps, true);
  assert.equal(collapsedMaps.collapsedSections.filters, false);
  assert.equal(initial.collapsedSections.maps, false, 'toggleFieldMapNavSection must be immutable');

  const collapsedRoutes = setAllRoutes(collapsedMaps, false);
  assert.equal(collapsedRoutes.allRoutesExpanded, false);

  // Persistence round-trip
  const mem = new Map<string, string>();
  const storage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, v); },
  };
  writeUi('team:ev:u1', collapsedRoutes, storage);
  assert.deepEqual(readUi('team:ev:u1', storage), collapsedRoutes);

  // Malformed storage falls back cleanly
  mem.set(`${prefsMod.FIELD_MAP_NAV_UI_STORAGE_PREFIX}bad`, '{broken json');
  assert.deepEqual(readUi('bad', storage), initial);
  assert.deepEqual(parseUi({ collapsedSections: { maps: 'yes', filters: true }, allRoutesExpanded: 'no' }), {
    collapsedSections: { maps: false, filters: true },
    allRoutesExpanded: true,
  });

  // FieldPreferencesValue.mapNav parses and defaults cleanly on legacy profiles
  assert.deepEqual(parsePrefs({}, 1).mapNav, initial);
  assert.deepEqual(parsePrefs({ mapNav: collapsedRoutes }, 3).mapNav, collapsedRoutes);
});
