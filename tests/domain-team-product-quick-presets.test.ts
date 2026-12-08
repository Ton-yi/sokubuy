import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  DEFAULT_FALLBACK_PRESET_ID,
  DEFAULT_PRODUCT_QUICK_PRESETS,
  PRODUCT_QUICK_PRESET_MAX_COUNT,
  PRODUCT_QUICK_PRESET_MAX_FILL_LENGTH,
  TeamProductQuickPresetAccessError,
  TeamProductQuickPresetConflictError,
  applyProductQuickPreset,
  decodeProductQuickPresetsList,
  describeProductQuickPresetAction,
  isProductQuickPresetActive,
  isSingleEmojiCluster,
  loadTeamProductQuickPresets,
  previewProductQuickPreset,
  reorderPresetList,
  saveTeamProductQuickPresets,
  utf8ByteLength,
  validateProductQuickPresetDraft,
  validateProductQuickPresetFillText,
  validateProductQuickPresetShortLabel,
  type ProductQuickPreset,
} from '../src/lib/team-product-quick-presets.ts';
import {
  DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
  createCustomerPortalLink,
  loadCustomerPortalLinks,
  loadCustomerPortalSnapshot,
  saveCustomerPortalProfile,
  summarizePortalFieldPolicy,
  updateCustomerPortalEventSettings,
  updateCustomerPortalLink,
} from '../src/lib/customer-portal.ts';
import {
  createCustomerPortalIntakeLink,
  updateCustomerPortalIntakeLink,
} from '../src/lib/customer-portal-intake.ts';

const TEAM_ID = '70000000-0000-4000-8000-000000000001';
const EVENT_ID = '70000000-0000-4000-8000-000000000002';
const USER_ID = '70000000-0000-4000-8000-000000000003';
const LINK_ID = '70000000-0000-4000-8000-000000000004';
const CUSTOMER_ID = '70000000-0000-4000-8000-000000000005';
const OP_ID = '70000000-0000-4000-8000-000000000006';
const PRESET_ID_1 = '70000000-0000-4000-8000-000000000011';
const PRESET_ID_2 = '70000000-0000-4000-8000-000000000012';
const INTAKE_ID = '70000000-0000-4000-8000-000000000021';
const VALID_TOKEN = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

type RpcReply = { data: unknown; error: { code?: string; message?: string } | null };

function createMockClient(
  reply: (name: string, args: Record<string, unknown>, signal?: AbortSignal) => RpcReply | Promise<RpcReply>,
  options: { anonymous?: boolean } = {},
) {
  const calls: Array<{
    name: string;
    args: Record<string, unknown>;
    headers: Record<string, string>;
    signal?: AbortSignal;
  }> = [];
  const client = {
    auth: {
      async getSession() {
        if (options.anonymous) {
          return { data: { session: null }, error: null };
        }
        return {
          data: {
            session: {
              access_token: 'mock-jwt-token',
              user: { id: USER_ID },
            },
          },
          error: null,
        };
      },
    },
    rpc(name: string, args: Record<string, unknown> = {}) {
      const headers: Record<string, string> = {};
      let attachedSignal: AbortSignal | undefined;
      const builder = {
        setHeader(key: string, value: string) {
          headers[key] = value;
          return builder;
        },
        abortSignal(signal: AbortSignal) {
          attachedSignal = signal;
          return builder;
        },
        then<TResult1 = RpcReply, TResult2 = never>(
          onfulfilled?: ((value: RpcReply) => TResult1 | PromiseLike<TResult1>) | null,
          onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
        ) {
          calls.push({ name, args, headers: { ...headers }, signal: attachedSignal });
          return Promise.resolve(reply(name, args, attachedSignal)).then(onfulfilled, onrejected);
        },
      };
      return builder;
    },
  } as unknown as SupabaseClient;
  return { client, calls };
}

test('shortLabel validation aligns with 6 UTF-8 bytes and single Emoji cluster rules', () => {
  const accepted: Array<[string, string]> = [
    ['新作', '新作'],
    ['  新作  ', '新作'],
    ['限定', '限定'],
    ['NEW', 'NEW'],
    ['NEW123', 'NEW123'],
    ['A新', 'A新'],
    ['新123', '新123'],
    ['🔥', '🔥'],
    ['✨', '✨'],
    ['🏷️', '🏷️'],
    ['1️⃣', '1️⃣'],
    ['🇯🇵', '🇯🇵'],
    ['👍🏻', '👍🏻'],
    ['❤️‍🔥', '❤️‍🔥'],
    ['🏴󠁧󠁢󠁥󠁮󠁧󠁿', '🏴󠁧󠁢󠁥󠁮󠁧󠁿'],
  ];
  for (const [input, expected] of accepted) {
    const res = validateProductQuickPresetShortLabel(input);
    assert.equal(res.ok, true, `expected "${input}" to be accepted`);
    if (res.ok) assert.equal(res.value, expected);
  }

  const rejected = [
    '',
    '   ',
    '\u3000',
    '新作品',
    '新作!',
    'abcdefg',
    '新\n作',
    '新\t作',
    '🔥🔥',
    '🔥abc',
    '🏷️新',
    '🔥新作',
    '1️⃣2️⃣',
    '🇯🇵🇺🇸',
  ];
  for (const input of rejected) {
    const res = validateProductQuickPresetShortLabel(input);
    assert.equal(res.ok, false, `expected "${input}" to be rejected`);
  }

  assert.equal(utf8ByteLength('新作'), 6);
  assert.equal(utf8ByteLength('NEW123'), 6);
  assert.equal(isSingleEmojiCluster('🏷️'), true);
  assert.equal(isSingleEmojiCluster('🔥🔥'), false);
  assert.equal(isSingleEmojiCluster('新作'), false);
});

test('fillText validation trims overwrite while preserving prefix/suffix spacing', () => {
  const overwrite = validateProductQuickPresetFillText('  新作套装  ', 'overwrite');
  assert.deepEqual(overwrite, { ok: true, value: '新作套装' });

  const prefix = validateProductQuickPresetFillText('【新刊】 ', 'prefix');
  assert.deepEqual(prefix, { ok: true, value: '【新刊】 ' });

  const suffix = validateProductQuickPresetFillText('（先着特典付）', 'suffix');
  assert.deepEqual(suffix, { ok: true, value: '（先着特典付）' });

  const suffixWithSpace = validateProductQuickPresetFillText(' 特典付', 'suffix');
  assert.deepEqual(suffixWithSpace, { ok: true, value: ' 特典付' });

  assert.equal(validateProductQuickPresetFillText('   ', 'prefix').ok, false);
  assert.equal(validateProductQuickPresetFillText('新作\n换行', 'overwrite').ok, false);
  assert.equal(validateProductQuickPresetFillText('a'.repeat(PRODUCT_QUICK_PRESET_MAX_FILL_LENGTH), 'overwrite').ok, true);
  assert.equal(validateProductQuickPresetFillText('🔥'.repeat(PRODUCT_QUICK_PRESET_MAX_FILL_LENGTH), 'overwrite').ok, true);
  assert.equal(validateProductQuickPresetFillText('a'.repeat(PRODUCT_QUICK_PRESET_MAX_FILL_LENGTH + 1), 'overwrite').ok, false);

  assert.equal(
    validateProductQuickPresetDraft({ shortLabel: '新作', fillText: '新作', applyMode: 'overwrite' }).ok,
    true,
  );
  assert.equal(
    validateProductQuickPresetDraft({ shortLabel: '新作品', fillText: '新作', applyMode: 'overwrite' }).ok,
    false,
  );
});

test('applyProductQuickPreset handles overwrite, prefix, and suffix toggling without stacking', () => {
  const overwritePreset = { shortLabel: '新作', fillText: '新作', applyMode: 'overwrite' as const };
  assert.equal(applyProductQuickPreset('', overwritePreset), '新作');
  assert.equal(applyProductQuickPreset('旧刊', overwritePreset), '新作');
  assert.equal(applyProductQuickPreset('新作', overwritePreset), '');
  assert.equal(applyProductQuickPreset('  新作  ', overwritePreset), '');
  assert.equal(isProductQuickPresetActive('新作', overwritePreset), true);
  assert.equal(isProductQuickPresetActive('新作套装', overwritePreset), false);
  assert.equal(describeProductQuickPresetAction('', overwritePreset), '填入「新作」');
  assert.equal(describeProductQuickPresetAction('新作', overwritePreset), '清空「新作」');

  const prefixPreset = { shortLabel: '【新】', fillText: '【新刊】', applyMode: 'prefix' as const };
  const prefixed = applyProductQuickPreset('画集', prefixPreset);
  assert.equal(prefixed, '【新刊】画集');
  assert.equal(isProductQuickPresetActive(prefixed, prefixPreset), true);
  assert.equal(applyProductQuickPreset(prefixed, prefixPreset), '画集');
  assert.equal(applyProductQuickPreset('  【新刊】画集', prefixPreset), '画集');
  assert.equal(describeProductQuickPresetAction('画集', prefixPreset), '追加前缀「【新刊】」');
  assert.equal(describeProductQuickPresetAction(prefixed, prefixPreset), '移除前缀「【新刊】」');

  const spacedPrefix = { shortLabel: '新', fillText: 'NEW ', applyMode: 'prefix' as const };
  assert.equal(applyProductQuickPreset('Book', spacedPrefix), 'NEW Book');
  assert.equal(applyProductQuickPreset('NEW Book', spacedPrefix), 'Book');

  const leadSpacedPrefix = { shortLabel: '限', fillText: ' 【限定】', applyMode: 'prefix' as const };
  const leadApplied = applyProductQuickPreset('画集', leadSpacedPrefix);
  assert.equal(leadApplied, ' 【限定】画集');
  assert.equal(isProductQuickPresetActive(leadApplied.trim(), leadSpacedPrefix), true);
  assert.equal(applyProductQuickPreset(leadApplied.trim(), leadSpacedPrefix), '画集');

  const trailSpacedSuffix = { shortLabel: '特', fillText: '【特典】 ', applyMode: 'suffix' as const };
  const trailApplied = applyProductQuickPreset('画集', trailSpacedSuffix);
  assert.equal(trailApplied, '画集【特典】 ');
  assert.equal(isProductQuickPresetActive(trailApplied.trim(), trailSpacedSuffix), true);
  assert.equal(applyProductQuickPreset(trailApplied.trim(), trailSpacedSuffix), '画集');

  const suffixPreset = { shortLabel: '特典', fillText: '（特典付）', applyMode: 'suffix' as const };
  const suffixed = applyProductQuickPreset('画集', suffixPreset);
  assert.equal(suffixed, '画集（特典付）');
  assert.equal(isProductQuickPresetActive(suffixed, suffixPreset), true);
  assert.equal(applyProductQuickPreset(suffixed, suffixPreset), '画集');
  assert.equal(applyProductQuickPreset('画集（特典付）  ', suffixPreset), '画集');
  assert.equal(describeProductQuickPresetAction('画集', suffixPreset), '追加后缀「（特典付）」');
  assert.equal(describeProductQuickPresetAction(suffixed, suffixPreset), '移除后缀「（特典付）」');

  // Truncation respects maxLength
  assert.equal(applyProductQuickPreset('123456', { fillText: 'PRE-', applyMode: 'prefix' }, 8), 'PRE-1234');
  assert.equal(applyProductQuickPreset('123456', { fillText: '-SUF', applyMode: 'suffix' }, 8), '123456-S');

  // Preview helper shows before -> after -> toggledBack
  assert.deepEqual(previewProductQuickPreset('同人志', prefixPreset), {
    before: '同人志',
    after: '【新刊】同人志',
    toggledBack: '同人志',
  });
});

test('reorderPresetList moves items immutably and ignores out-of-range indices', () => {
  const list = ['a', 'b', 'c', 'd'];
  assert.deepEqual(reorderPresetList(list, 0, 2), ['b', 'c', 'a', 'd']);
  assert.deepEqual(reorderPresetList(list, 3, 1), ['a', 'd', 'b', 'c']);
  assert.deepEqual(reorderPresetList(list, 1, 1), ['a', 'b', 'c', 'd']);
  assert.deepEqual(reorderPresetList(list, -1, 2), ['a', 'b', 'c', 'd']);
  assert.deepEqual(reorderPresetList(list, 1, 9), ['a', 'b', 'c', 'd']);
  assert.deepEqual(list, ['a', 'b', 'c', 'd']);
});

test('decodeProductQuickPresetsList sorts cleanly and rejects leaked internal keys', () => {
  const decoded = decodeProductQuickPresetsList([
    { id: PRESET_ID_2, sortOrder: 1, shortLabel: '🔥', fillText: '（特典付）', applyMode: 'suffix' },
    { id: PRESET_ID_1, sortOrder: 0, shortLabel: '新作', fillText: '新作', applyMode: 'overwrite' },
  ]);
  assert.deepEqual(decoded.map(item => item.shortLabel), ['新作', '🔥']);

  // Must reject any extra/internal metadata keys to protect anon/portal boundary
  assert.throws(() => decodeProductQuickPresetsList([
    { id: PRESET_ID_1, sortOrder: 0, shortLabel: '新作', fillText: '新作', applyMode: 'overwrite', teamId: TEAM_ID },
  ]));
  assert.throws(() => decodeProductQuickPresetsList([
    { id: PRESET_ID_1, sortOrder: 0, shortLabel: '新作', fillText: '新作', applyMode: 'overwrite', createdBy: USER_ID },
  ]));
  // Duplicate IDs rejected
  assert.throws(() => decodeProductQuickPresetsList([
    { id: PRESET_ID_1, sortOrder: 0, shortLabel: '新作', fillText: '新作', applyMode: 'overwrite' },
    { id: PRESET_ID_1, sortOrder: 1, shortLabel: '限定', fillText: '限定', applyMode: 'overwrite' },
  ]));
  // Over max count rejected
  const overMax = Array.from({ length: PRODUCT_QUICK_PRESET_MAX_COUNT + 1 }, (_, i) => ({
    id: `70000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
    sortOrder: i,
    shortLabel: '新作',
    fillText: `项 ${i}`,
    applyMode: 'overwrite',
  }));
  assert.throws(() => decodeProductQuickPresetsList(overMax));
});

test('loadTeamProductQuickPresets and saveTeamProductQuickPresets enforce auth, fallback, and error mapping', async () => {
  // Unmigrated fallback
  const unmigrated = createMockClient(() => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } }));
  const fallbackSnap = await loadTeamProductQuickPresets({ client: unmigrated.client, teamId: TEAM_ID, eventId: EVENT_ID, userId: USER_ID });
  assert.equal(fallbackSnap.unsupported, true);
  assert.equal(fallbackSnap.canManage, false);
  assert.deepEqual(fallbackSnap.presets, [...DEFAULT_PRODUCT_QUICK_PRESETS]);
  assert.equal(unmigrated.calls[0]?.headers.Authorization, 'Bearer mock-jwt-token');

  // Normal load & save strips placeholder fallback ID
  const normal = createMockClient((name, args) => {
    if (name === 'list_team_product_quick_presets') {
      return {
        data: {
          teamId: TEAM_ID,
          revision: 3,
          canManage: true,
          presets: [
            { id: PRESET_ID_1, sortOrder: 0, shortLabel: '新作', fillText: '新作', applyMode: 'overwrite' },
          ],
        },
        error: null,
      };
    }
    assert.equal(name, 'save_team_product_quick_presets');
    const submitted = args.p_presets as Array<Record<string, unknown>>;
    assert.equal(submitted.length, 2);
    assert.equal('id' in submitted[0]!, false, 'fallback placeholder UUID must be stripped before RPC');
    assert.equal(submitted[1]!.id, PRESET_ID_2);
    return {
      data: {
        teamId: TEAM_ID,
        revision: 4,
        canManage: true,
        presets: [
          { id: PRESET_ID_1, sortOrder: 0, shortLabel: '新作', fillText: '新作', applyMode: 'overwrite' },
          { id: PRESET_ID_2, sortOrder: 1, shortLabel: '🏷️', fillText: '【限定】', applyMode: 'prefix' },
        ],
      },
      error: null,
    };
  });

  const loaded = await loadTeamProductQuickPresets({ client: normal.client, teamId: TEAM_ID, userId: USER_ID });
  assert.equal(loaded.canManage, true);
  assert.equal(loaded.revision, 3);

  const saved = await saveTeamProductQuickPresets(
    { client: normal.client, teamId: TEAM_ID, userId: USER_ID },
    {
      expectedRevision: 3,
      operationId: OP_ID,
      presets: [
        { id: DEFAULT_FALLBACK_PRESET_ID, shortLabel: '新作', fillText: '新作', applyMode: 'overwrite' },
        { id: PRESET_ID_2, shortLabel: '🏷️', fillText: '【限定】', applyMode: 'prefix' },
      ],
    },
  );
  assert.equal(saved.revision, 4);
  assert.equal(saved.presets.length, 2);

  // Access denied & conflict errors
  const denied = createMockClient(() => ({ data: null, error: { code: '42501', message: 'forbidden' } }));
  await assert.rejects(
    () => saveTeamProductQuickPresets({ client: denied.client, teamId: TEAM_ID, userId: USER_ID }, {
      expectedRevision: 0,
      operationId: OP_ID,
      presets: [],
    }),
    TeamProductQuickPresetAccessError,
  );

  const conflict = createMockClient(() => ({ data: null, error: { code: 'PT409', message: 'conflict' } }));
  await assert.rejects(
    () => saveTeamProductQuickPresets({ client: conflict.client, teamId: TEAM_ID, userId: USER_ID }, {
      expectedRevision: 0,
      operationId: OP_ID,
      presets: [],
    }),
    TeamProductQuickPresetConflictError,
  );
});

test('loadTeamProductQuickPresets and saveTeamProductQuickPresets enforce default withFieldRequestDeadline timeout and caller abort', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });

  // Hanging save WITHOUT caller-supplied AbortSignal must still attach a deadline signal and time out at 15s
  let saveTransportSignal: AbortSignal | undefined;
  let saveStarted!: () => void;
  const saveStartedReady = new Promise<void>(resolve => { saveStarted = resolve; });
  const hangingSave = createMockClient((_name, _args, sig) => {
    saveTransportSignal = sig;
    saveStarted();
    return new Promise<RpcReply>(() => {});
  });
  const savePending = saveTeamProductQuickPresets(
    { client: hangingSave.client, teamId: TEAM_ID, userId: USER_ID },
    { expectedRevision: 1, operationId: OP_ID, presets: [] },
  );
  let saveSettled = false;
  const saveCheck = assert.rejects(savePending, /连接超时/).finally(() => { saveSettled = true; });
  await saveStartedReady;
  assert.ok(saveTransportSignal instanceof AbortSignal, 'save must attach a default deadline AbortSignal');
  assert.equal(saveTransportSignal.aborted, false);
  t.mock.timers.tick(14_999);
  await Promise.resolve();
  assert.equal(saveSettled, false);
  t.mock.timers.tick(1);
  await saveCheck;
  assert.equal(saveTransportSignal.aborted, true);

  // Hanging load WITHOUT caller-supplied AbortSignal must also time out at 15s
  let loadTransportSignal: AbortSignal | undefined;
  let loadStarted!: () => void;
  const loadStartedReady = new Promise<void>(resolve => { loadStarted = resolve; });
  const hangingLoad = createMockClient((_name, _args, sig) => {
    loadTransportSignal = sig;
    loadStarted();
    return new Promise<RpcReply>(() => {});
  });
  const loadPending = loadTeamProductQuickPresets({ client: hangingLoad.client, teamId: TEAM_ID, userId: USER_ID });
  const loadCheck = assert.rejects(loadPending, /连接超时/);
  await loadStartedReady;
  assert.ok(loadTransportSignal instanceof AbortSignal, 'load must attach a default deadline AbortSignal');
  t.mock.timers.tick(15_000);
  await loadCheck;
  assert.equal(loadTransportSignal.aborted, true);

  // Caller-supplied AbortSignal cancels in-flight save immediately and rejects pre-aborted calls before RPC
  let cancelTransportSignal: AbortSignal | undefined;
  let cancelStarted!: () => void;
  const cancelStartedReady = new Promise<void>(resolve => { cancelStarted = resolve; });
  const cancellableSave = createMockClient((_name, _args, sig) => {
    cancelTransportSignal = sig;
    cancelStarted();
    return new Promise<RpcReply>(() => {});
  });
  const controller = new AbortController();
  const cancelPending = saveTeamProductQuickPresets(
    { client: cancellableSave.client, teamId: TEAM_ID, userId: USER_ID },
    { expectedRevision: 1, operationId: OP_ID, presets: [] },
    controller.signal,
  );
  const cancelCheck = assert.rejects(cancelPending, /caller cancelled/);
  await cancelStartedReady;
  controller.abort(new Error('caller cancelled'));
  await cancelCheck;
  assert.equal(cancelTransportSignal?.aborted, true);

  const preAborted = new AbortController();
  preAborted.abort(new Error('already cancelled'));
  const untouched = createMockClient(() => {
    throw new Error('RPC should not be invoked for pre-aborted signal');
  });
  await assert.rejects(
    () => saveTeamProductQuickPresets(
      { client: untouched.client, teamId: TEAM_ID, userId: USER_ID },
      { expectedRevision: 1, operationId: OP_ID, presets: [] },
      preAborted.signal,
    ),
    /already cancelled/,
  );
  assert.equal(untouched.calls.length, 0);
});

function makeRawPortalSnapshot(portalOverrides: Record<string, unknown> = {}) {
  return {
    portal: {
      supportsBoothPriority: true,
      priorityMode: 'three_tier',
      allowedPriorities: ['high', 'normal', 'low'],
      linkId: LINK_ID,
      fieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
      notice: null,
      allowRealtimeImport: true,
      cutoffLocked: false,
      writeLockReason: null,
      hasValidCustomerName: true,
      chatRooms: [],
      eventName: 'C109 冬季同人展',
      eventStatus: 'active',
      eventClosed: false,
      eventFinalized: false,
      customerName: '小鸟游',
      accessMode: 'editable',
      effectiveCanEdit: true,
      expiresAt: '2026-12-31T15:00:00Z',
      tokenHint: 'cdef',
      revision: '12',
      days: ['2026-12-30'],
      frozenDays: [],
      ...portalOverrides,
    },
    tasks: [],
    catalog: null,
  };
}

test('customer_portal_snapshot enforces showProductQuickPresets visibility and blocks leaked keys', async () => {
  const samplePresets: ProductQuickPreset[] = [
    { id: PRESET_ID_1, sortOrder: 0, shortLabel: '新作', fillText: '新作', applyMode: 'overwrite' },
    { id: PRESET_ID_2, sortOrder: 1, shortLabel: '🎁', fillText: '（含特典）', applyMode: 'suffix' },
  ];

  const signal = new AbortController().signal;

  // Enabled -> presets returned
  const enabledMock = createMockClient(() => ({
    data: makeRawPortalSnapshot({ showProductQuickPresets: true, productQuickPresets: samplePresets }),
    error: null,
  }), { anonymous: true });
  const enabledSnap = await loadCustomerPortalSnapshot(enabledMock.client, VALID_TOKEN, signal);
  assert.equal(enabledSnap.portal.showProductQuickPresets, true);
  assert.deepEqual(enabledSnap.portal.productQuickPresets, samplePresets);

  // Disabled with empty presets -> ok
  const disabledMock = createMockClient(() => ({
    data: makeRawPortalSnapshot({ showProductQuickPresets: false, productQuickPresets: [] }),
    error: null,
  }), { anonymous: true });
  const disabledSnap = await loadCustomerPortalSnapshot(disabledMock.client, VALID_TOKEN, signal);
  assert.equal(disabledSnap.portal.showProductQuickPresets, false);
  assert.deepEqual(disabledSnap.portal.productQuickPresets, []);

  // Invariant violation: disabled yet server returned non-empty presets -> must throw
  const violationMock = createMockClient(() => ({
    data: makeRawPortalSnapshot({ showProductQuickPresets: false, productQuickPresets: samplePresets }),
    error: null,
  }), { anonymous: true });
  await assert.rejects(() => loadCustomerPortalSnapshot(violationMock.client, VALID_TOKEN, signal));

  // Internal metadata leaked inside portal presets -> must throw
  const leakedMock = createMockClient(() => ({
    data: makeRawPortalSnapshot({
      showProductQuickPresets: true,
      productQuickPresets: [{ ...samplePresets[0], teamId: TEAM_ID }],
    }),
    error: null,
  }), { anonymous: true });
  await assert.rejects(() => loadCustomerPortalSnapshot(leakedMock.client, VALID_TOKEN, signal));

  // Unmigrated legacy snapshot (missing both fields) -> safe defaults
  const legacyMock = createMockClient(() => ({
    data: makeRawPortalSnapshot(),
    error: null,
  }), { anonymous: true });
  const legacySnap = await loadCustomerPortalSnapshot(legacyMock.client, VALID_TOKEN, signal);
  assert.equal(legacySnap.portal.showProductQuickPresets, true);
  assert.deepEqual(legacySnap.portal.productQuickPresets, []);
});

test('portal management RPC wrappers propagate showProductQuickPresets across links, settings, profiles, and intake', async () => {
  const { client, calls } = createMockClient((name) => {
    if (name === 'list_customer_portal_links') {
      return {
        data: {
          eventId: EVENT_ID,
          eventName: 'C109 冬季同人展',
          eventStatus: 'active',
          isTeamMember: true,
          eventSettings: {
            configured: true,
            defaultAccessMode: 'editable',
            fieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
            notice: { enabled: false, title: '', body: '', images: [], version: 0 },
            defaultExpiryDays: 30,
            allowRealtimeImport: true,
            cutoffLocked: false,
            showProductQuickPresets: false,
            sourceProfileId: null,
            sourceProfileName: null,
            updatedAt: '2026-12-06T00:00:00Z',
            revision: 1,
          },
          profiles: [
            {
              profileId: PRESET_ID_1,
              name: '精简模式',
              description: '',
              isDefault: false,
              accessMode: 'editable',
              fieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
              notice: { enabled: false, title: '', body: '', images: [], version: 0 },
              defaultExpiryDays: 14,
              allowRealtimeImport: true,
              cutoffLocked: false,
              showProductQuickPresets: false,
              revision: 1,
              updatedAt: '2026-12-06T00:00:00Z',
            },
          ],
          links: [],
          customers: [],
          recentEvents: [],
          chatRooms: [],
        },
        error: null,
      };
    }
    if (name === 'create_customer_portal_link' || name === 'update_customer_portal_link') {
      const link = {
        linkId: LINK_ID,
        fieldPolicyOverride: null,
        effectiveFieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
        noticeOverride: null,
        effectiveNotice: null,
        allowRealtimeImportOverride: null,
        effectiveAllowRealtimeImport: true,
        cutoffLocked: false,
        effectiveCutoffLocked: false,
        showProductQuickPresets: false,
        effectiveShowProductQuickPresets: false,
        chatPermissions: [],
        customerId: CUSTOMER_ID,
        customerName: '测试客户',
        accessMode: 'editable',
        status: 'active',
        token: VALID_TOKEN,
        tokenHint: 'cdef',
        expiresAt: '2026-12-31T15:00:00Z',
        revokedAt: null,
        createdAt: '2026-12-06T00:00:00Z',
        updatedAt: '2026-12-06T00:00:00Z',
        lastAccessedAt: null,
        lastEditedAt: null,
        revision: 1,
      };
      return {
        data: name === 'create_customer_portal_link'
          ? { duplicate: false, token: VALID_TOKEN, link }
          : { link },
        error: null,
      };
    }
    if (name === 'update_customer_portal_event_settings') {
      return {
        data: {
          eventSettings: {
            configured: true,
            defaultAccessMode: 'editable',
            fieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
            notice: { enabled: false, title: '', body: '', images: [], version: 0 },
            defaultExpiryDays: 30,
            allowRealtimeImport: true,
            cutoffLocked: false,
            showProductQuickPresets: false,
            sourceProfileId: null,
            sourceProfileName: null,
            updatedAt: '2026-12-06T00:00:00Z',
            revision: 2,
          },
        },
        error: null,
      };
    }
    if (name === 'save_customer_portal_profile') {
      return {
        data: {
          profile: {
            profileId: PRESET_ID_1,
            name: '精简模式',
            description: '',
            isDefault: false,
            accessMode: 'editable',
            fieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
            notice: { enabled: false, title: '', body: '', images: [], version: 0 },
            defaultExpiryDays: 14,
            allowRealtimeImport: true,
            cutoffLocked: false,
            showProductQuickPresets: false,
            revision: 2,
            updatedAt: '2026-12-06T00:00:00Z',
          },
        },
        error: null,
      };
    }
    if (name === 'create_customer_portal_intake_link' || name === 'update_customer_portal_intake_link') {
      const intakeLink = {
        intakeId: INTAKE_ID,
        label: '冬季招单',
        status: 'active',
        token: VALID_TOKEN,
        tokenHint: 'cdef',
        expiresAt: null,
        revokedAt: null,
        maxClaims: 0,
        claimCount: 0,
        maxVisits: 0,
        visitCount: 0,
        activeSpawnedCount: 0,
        spawnedWithRecordedCount: 0,
        verificationMode: 'none',
        verificationQuestion: '',
        passcode: '',
        answers: [],
        accessMode: 'editable',
        childExpiryMode: 'inherit',
        childExpiryDays: null,
        allowRealtimeImportOverride: null,
        cutoffLocked: false,
        showProductQuickPresets: false,
        effectiveShowProductQuickPresets: false,
        fieldPolicyOverride: null,
        effectiveFieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
        noticeOverride: null,
        effectiveNotice: null,
        chatPermissionsOverride: false,
        chatPermissions: [],
        effectiveChatPermissions: [],
        lastClaimedAt: null,
        lastVisitedAt: null,
        createdAt: '2026-12-06T00:00:00Z',
        updatedAt: '2026-12-06T00:00:00Z',
        revision: 1,
      };
      return {
        data: name === 'create_customer_portal_intake_link'
          ? { duplicate: false, token: VALID_TOKEN, intakeLink }
          : { intakeLink },
        error: null,
      };
    }
    throw new Error(`Unexpected RPC ${name}`);
  });

  const signal = new AbortController().signal;
  const scope = { client, teamId: TEAM_ID, eventId: EVENT_ID, userId: USER_ID };
  const listed = await loadCustomerPortalLinks(scope, signal);
  assert.equal(listed.supportsProductQuickPresets, true);
  assert.equal(listed.eventSettings.showProductQuickPresets, false);
  assert.equal(listed.profiles[0]?.showProductQuickPresets, false);

  await createCustomerPortalLink(scope, {
    customerId: CUSTOMER_ID,
    accessMode: 'editable',
    showProductQuickPresets: false,
  }, OP_ID, signal);
  await updateCustomerPortalLink(scope, {
    linkId: LINK_ID,
    expectedRevision: 1,
    accessMode: 'editable',
    showProductQuickPresets: true,
  }, OP_ID, signal);
  await updateCustomerPortalEventSettings(scope, {
    expectedRevision: 1,
    defaultAccessMode: 'editable',
    fieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
    notice: { enabled: false, title: '', body: '', images: [] },
    defaultExpiryDays: 30,
    allowRealtimeImport: true,
    cutoffLocked: false,
    showProductQuickPresets: false,
  }, OP_ID, signal);
  await saveCustomerPortalProfile(scope, {
    profileId: PRESET_ID_1,
    expectedRevision: 1,
    name: '精简模式',
    fieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
    notice: { enabled: false, title: '', body: '', images: [] },
    defaultExpiryDays: 14,
    allowRealtimeImport: true,
    cutoffLocked: false,
    showProductQuickPresets: false,
  }, OP_ID, signal);
  await createCustomerPortalIntakeLink(scope, {
    label: '冬季招单',
    maxClaims: 0,
    maxVisits: 0,
    verificationMode: 'none',
    accessMode: 'editable',
    childExpiryMode: 'inherit',
    childExpiryDays: null,
    showProductQuickPresets: false,
  }, OP_ID, signal);
  await updateCustomerPortalIntakeLink(scope, {
    intakeId: INTAKE_ID,
    expectedRevision: 1,
    payload: {
      label: '冬季招单',
      maxClaims: 0,
      maxVisits: 0,
      verificationMode: 'none',
      accessMode: 'editable',
      childExpiryMode: 'inherit',
      childExpiryDays: null,
      showProductQuickPresets: false,
    },
  }, OP_ID, signal);

  const byName = new Map(calls.map(c => [c.name, c.args]));
  assert.equal(byName.get('create_customer_portal_link')?.p_show_product_quick_presets, false);
  assert.equal(byName.get('update_customer_portal_link')?.p_show_product_quick_presets, true);
  assert.equal((byName.get('update_customer_portal_event_settings')?.p_settings as Record<string, unknown>).showProductQuickPresets, false);
  assert.equal((byName.get('save_customer_portal_profile')?.p_payload as Record<string, unknown>).showProductQuickPresets, false);
  assert.equal((byName.get('create_customer_portal_intake_link')?.p_payload as Record<string, unknown>).showProductQuickPresets, false);
  assert.equal((byName.get('update_customer_portal_intake_link')?.p_payload as Record<string, unknown>).showProductQuickPresets, false);

  assert.match(
    summarizePortalFieldPolicy(DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, 'three_tier', { showProductQuickPresets: false }),
    /隐藏商品名快捷按钮/,
  );
  assert.doesNotMatch(
    summarizePortalFieldPolicy(DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, 'three_tier', { showProductQuickPresets: true }),
    /隐藏商品名快捷按钮/,
  );
});
