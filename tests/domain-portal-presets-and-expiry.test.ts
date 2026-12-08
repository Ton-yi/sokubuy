import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
  decodeCustomerPortalIntakeLinkSummary,
  isCustomerPortalProfileExpiryMode,
  isCustomerPortalProfileScopeKind,
  loadCustomerPortalLinks,
  saveCustomerPortalProfile,
  type CustomerPortalProfile,
  type CustomerPortalSaveProfileInput,
} from '../src/lib/customer-portal.ts';
import {
  decodeIntakeSnapshot,
  isCustomerPortalIntakeChildExpiryMode,
} from '../src/lib/customer-portal-intake-model.ts';
import {
  serializeIntakePayload,
  type CustomerPortalIntakeLinkPayloadInput,
} from '../src/lib/customer-portal-intake.ts';
import {
  applyProfileExpiryToLinkEditor,
  defaultExpiryDaysToLinkExpiryState,
  eventSettingsExpiryConfirmationError,
  filterProfilesByScope,
  profileExpiryMatchesEventSettings,
  resolveEventSettingsProfileExpiry,
  resolveLinkEditorPresetExpiry,
  resolveProfileExactDateTimeForEvent,
  sanitizeCrossEventNoticeImages,
} from '../src/lib/customer-portal-settings.ts';

const TEAM_ID = '90000000-0000-4000-8000-000000000001';
const EVENT_1 = '90000000-0000-4000-8000-000000000011';
const EVENT_2 = '90000000-0000-4000-8000-000000000012';
const USER_ID = '90000000-0000-4000-8000-000000000003';
const OP_ID = '90000000-0000-4000-8000-000000000004';
const PROFILE_1 = '90000000-0000-4000-8000-000000000101';
const PROFILE_2 = '90000000-0000-4000-8000-000000000102';
const PROFILE_3 = '90000000-0000-4000-8000-000000000103';
const PROFILE_4 = '90000000-0000-4000-8000-000000000104';
const INTAKE_ID = '90000000-0000-4000-8000-000000000201';
const TOKEN = 'b'.repeat(64);
const SIGNAL = new AbortController().signal;
const BASE_NOTICE = { enabled: false, title: '', body: '', images: [] as string[], version: 0 };
const BASE_NOTICE_INPUT = { enabled: false, title: '', body: '', images: [] as string[] };

function createMockManager(reply: (name: string, args: Record<string, unknown>) => unknown) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const client = {
    auth: {
      async getSession() {
        return { data: { session: { user: { id: USER_ID }, access_token: 'mock-jwt' } }, error: null };
      },
    },
    rpc(name: string, args: Record<string, unknown>) {
      calls.push({ name, args: structuredClone(args) });
      return {
        setHeader() { return this; },
        abortSignal: async () => ({ data: reply(name, args), error: null }),
      };
    },
  } as unknown as SupabaseClient;
  return { calls, scope: { client, teamId: TEAM_ID, eventId: EVENT_1, userId: USER_ID } };
}

function makeWireProfile(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    profileId: PROFILE_1,
    sourceEventId: EVENT_1,
    scopeKind: 'existing_customer',
    name: '常用模板',
    description: '',
    isDefault: false,
    accessMode: 'editable',
    defaultExpiryDays: 14,
    expiryMode: 'days',
    expiryExactAt: null,
    intakeChildExpiryMode: 'follow_mother',
    intakeChildExpiryOffsetDays: 0,
    intakeChildExpiryDays: null,
    intakeChildExpiryExactAt: null,
    intakeShowTeamName: false,
    intakeShowEventName: true,
    allowRealtimeImport: true,
    cutoffLocked: false,
    showProductQuickPresets: true,
    fieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
    notice: BASE_NOTICE,
    revision: 1,
    updatedAt: '2026-12-07T00:00:00Z',
    ...overrides,
  };
}

function makeWireIntakeSummary(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    intakeId: INTAKE_ID,
    label: '公开招单母链接',
    status: 'active',
    token: TOKEN,
    tokenHint: TOKEN.slice(-4),
    expiresAt: '2099-05-10T15:00:00Z',
    revokedAt: null,
    maxClaims: 50,
    claimCount: 2,
    maxVisits: 300,
    visitCount: 10,
    activeSpawnedCount: 2,
    spawnedWithRecordedCount: 0,
    verificationMode: 'none',
    verificationQuestion: '',
    passcode: '',
    answers: [],
    accessMode: 'editable',
    childExpiryMode: 'follow_mother',
    childExpiryDays: null,
    childExpiryOffsetDays: 0,
    childExpiryExactAt: null,
    showTeamName: false,
    showEventName: true,
    allowRealtimeImportOverride: null,
    cutoffLocked: false,
    showProductQuickPresets: true,
    effectiveShowProductQuickPresets: true,
    fieldPolicyOverride: null,
    effectiveFieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
    noticeOverride: null,
    effectiveNotice: null,
    chatPermissionsOverride: false,
    chatPermissions: [],
    effectiveChatPermissions: [],
    lastClaimedAt: null,
    lastVisitedAt: null,
    createdAt: '2026-12-07T00:00:00Z',
    updatedAt: '2026-12-07T00:00:00Z',
    revision: 1,
    ...overrides,
  };
}

test('type guards validate 3 profile scopes, 4 profile expiry modes, and 6 intake child expiry modes', () => {
  for (const scope of ['existing_customer', 'new_customer', 'public_intake']) {
    assert.equal(isCustomerPortalProfileScopeKind(scope), true);
  }
  for (const bad of ['', 'all', 'customer', null, undefined, 1]) {
    assert.equal(isCustomerPortalProfileScopeKind(bad), false);
  }

  for (const mode of ['days', 'never', 'exact_datetime', 'until_event_end']) {
    assert.equal(isCustomerPortalProfileExpiryMode(mode), true);
  }
  for (const bad of ['', 'custom', 'follow_mother', null, undefined]) {
    assert.equal(isCustomerPortalProfileExpiryMode(bad), false);
  }

  for (const mode of ['inherit', 'follow_mother', 'until_event_end', 'days', 'never', 'custom']) {
    assert.equal(isCustomerPortalIntakeChildExpiryMode(mode), true);
  }
  for (const bad of ['', 'exact_datetime', 'event_end', null, undefined]) {
    assert.equal(isCustomerPortalIntakeChildExpiryMode(bad), false);
  }
});

test('3-scope profile isolation filters strictly per scope, allows independent per-scope defaults, and forbids label on save', async () => {
  const pExisting: CustomerPortalProfile = {
    profileId: PROFILE_1,
    sourceEventId: EVENT_1,
    scopeKind: 'existing_customer',
    name: '标准模板',
    description: '',
    isDefault: true,
    accessMode: 'editable',
    defaultExpiryDays: 14,
    expiryMode: 'days',
    expiryExactAt: null,
    allowRealtimeImport: true,
    cutoffLocked: false,
    showProductQuickPresets: true,
    fieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
    notice: BASE_NOTICE,
    revision: 1,
    updatedAt: '2026-12-07T00:00:00Z',
  };
  const pLegacyWithoutScope: CustomerPortalProfile = {
    ...pExisting,
    profileId: PROFILE_4,
    scopeKind: undefined,
    isDefault: false,
  };
  const pNew: CustomerPortalProfile = {
    ...pExisting,
    profileId: PROFILE_2,
    scopeKind: 'new_customer',
    isDefault: true,
  };
  const pIntake: CustomerPortalProfile = {
    ...pExisting,
    profileId: PROFILE_3,
    scopeKind: 'public_intake',
    isDefault: true,
  };

  const all = [pExisting, pLegacyWithoutScope, pNew, pIntake];
  assert.deepEqual(filterProfilesByScope(all, 'existing_customer').map(p => p.profileId), [PROFILE_1, PROFILE_4]);
  assert.deepEqual(filterProfilesByScope(all, 'new_customer').map(p => p.profileId), [PROFILE_2]);
  assert.deepEqual(filterProfilesByScope(all, 'public_intake').map(p => p.profileId), [PROFILE_3]);

  // loadCustomerPortalLinks allows 1 default per scope in profiles + cross-event teamProfiles + v0.5.0 metadata
  const listMock = createMockManager(() => ({
    eventId: EVENT_1,
    eventName: '冬日即卖会',
    teamName: '青空跑摊团',
    eventStatus: 'prepared',
    eventStartsAt: '2026-12-30T01:00:00Z',
    eventEndsAt: '2026-12-31T08:00:00Z',
    eventDays: ['2026-12-30', '2026-12-31'],
    isTeamMember: true,
    profiles: [
      makeWireProfile({ profileId: PROFILE_1, scopeKind: 'existing_customer', isDefault: true }),
      makeWireProfile({ profileId: PROFILE_2, scopeKind: 'new_customer', isDefault: true }),
      makeWireProfile({ profileId: PROFILE_3, scopeKind: 'public_intake', isDefault: true }),
    ],
    teamProfiles: [
      makeWireProfile({ profileId: PROFILE_1, sourceEventId: EVENT_1, sourceEventName: '冬日即卖会', scopeKind: 'existing_customer', isDefault: true }),
      makeWireProfile({ profileId: PROFILE_4, sourceEventId: EVENT_2, sourceEventName: '夏日即卖会', scopeKind: 'existing_customer', isDefault: true }),
    ],
    v050IntakeLinks: [],
    customers: [],
    links: [],
    recentEvents: [],
  }));

  const listed = await loadCustomerPortalLinks(listMock.scope, SIGNAL);
  assert.equal(listed.supportsPortalV050Controls, true);
  assert.equal(listed.teamName, '青空跑摊团');
  assert.equal(listed.eventStartsAt, '2026-12-30T01:00:00Z');
  assert.deepEqual(listed.eventDays, ['2026-12-30', '2026-12-31']);
  assert.equal(listed.profiles.length, 3);
  assert.equal(listed.teamProfiles?.length, 2);
  assert.equal(listed.teamProfiles?.[1].sourceEventId, EVENT_2);
  assert.equal(listed.teamProfiles?.[1].sourceEventName, '夏日即卖会');

  // Two defaults in the SAME scope must still fail decoding
  const dupDefaultMock = createMockManager(() => ({
    eventId: EVENT_1,
    eventName: '冬日即卖会',
    eventStatus: 'prepared',
    isTeamMember: true,
    profiles: [
      makeWireProfile({ profileId: PROFILE_1, scopeKind: 'new_customer', isDefault: true }),
      makeWireProfile({ profileId: PROFILE_2, scopeKind: 'new_customer', isDefault: true }),
    ],
    customers: [],
    links: [],
    recentEvents: [],
  }));
  await assert.rejects(loadCustomerPortalLinks(dupDefaultMock.scope, SIGNAL), /分享链接列表资料无法识别/);

  // saveCustomerPortalProfile rejects any attempt to smuggle `label`
  const saveMock = createMockManager(() => ({ profile: makeWireProfile() }));
  const baseInput: CustomerPortalSaveProfileInput = {
    scopeKind: 'public_intake',
    name: '招单模板',
    fieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
    notice: BASE_NOTICE_INPUT,
  };
  await assert.rejects(
    saveCustomerPortalProfile(
      saveMock.scope,
      { ...baseInput, label: '禁止存入母链接备注' } as unknown as CustomerPortalSaveProfileInput,
      OP_ID,
      SIGNAL,
    ),
    /活动设定档资料无效/,
  );
  assert.equal(saveMock.calls.length, 0);
});

test('saveCustomerPortalProfile serializes and decodes all profile expiry rules and intake child/visibility settings', async () => {
  const exactTs = '2099-05-01T14:30:00Z';
  const childExactTs = '2099-05-15T12:00:00Z';

  // 1. exact_datetime + public_intake follow_mother with negative offset + visibility toggles
  const mock1 = createMockManager(() => ({
    profile: makeWireProfile({
      scopeKind: 'public_intake',
      name: '精准截单招单模板',
      defaultExpiryDays: null,
      expiryMode: 'exact_datetime',
      expiryExactAt: exactTs,
      intakeChildExpiryMode: 'follow_mother',
      intakeChildExpiryOffsetDays: -3,
      intakeChildExpiryDays: null,
      intakeChildExpiryExactAt: null,
      intakeShowTeamName: true,
      intakeShowEventName: false,
    }),
  }));
  const saved1 = await saveCustomerPortalProfile(mock1.scope, {
    scopeKind: 'public_intake',
    name: '精准截单招单模板',
    expiryMode: 'exact_datetime',
    expiryExactAt: exactTs,
    defaultExpiryDays: 30, // cleared automatically when expiryMode = exact_datetime
    intakeChildExpiryMode: 'follow_mother',
    intakeChildExpiryOffsetDays: -3,
    intakeShowTeamName: true,
    intakeShowEventName: false,
    fieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
    notice: BASE_NOTICE_INPUT,
  }, OP_ID, SIGNAL);

  const payload1 = mock1.calls[0].args.p_payload as Record<string, unknown>;
  assert.equal(payload1.scopeKind, 'public_intake');
  assert.equal(payload1.expiryMode, 'exact_datetime');
  assert.equal(payload1.expiryExactAt, exactTs);
  assert.equal(payload1.defaultExpiryDays, null);
  assert.equal(payload1.intakeChildExpiryMode, 'follow_mother');
  assert.equal(payload1.intakeChildExpiryOffsetDays, -3);
  assert.equal(payload1.intakeShowTeamName, true);
  assert.equal(payload1.intakeShowEventName, false);
  assert.equal(saved1.expiryMode, 'exact_datetime');
  assert.equal(saved1.expiryExactAt, exactTs);
  assert.equal(saved1.intakeChildExpiryOffsetDays, -3);
  assert.equal(saved1.intakeShowTeamName, true);
  assert.equal(saved1.intakeShowEventName, false);

  // 2. until_event_end + custom child exact datetime
  const mock2 = createMockManager(() => ({
    profile: makeWireProfile({
      scopeKind: 'public_intake',
      name: '活动结束招单模板',
      defaultExpiryDays: null,
      expiryMode: 'until_event_end',
      expiryExactAt: null,
      intakeChildExpiryMode: 'custom',
      intakeChildExpiryOffsetDays: 0,
      intakeChildExpiryDays: null,
      intakeChildExpiryExactAt: childExactTs,
    }),
  }));
  const saved2 = await saveCustomerPortalProfile(mock2.scope, {
    scopeKind: 'public_intake',
    name: '活动结束招单模板',
    expiryMode: 'until_event_end',
    intakeChildExpiryMode: 'custom',
    intakeChildExpiryExactAt: childExactTs,
    fieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
    notice: BASE_NOTICE_INPUT,
  }, OP_ID, SIGNAL);
  const payload2 = mock2.calls[0].args.p_payload as Record<string, unknown>;
  assert.equal(payload2.expiryMode, 'until_event_end');
  assert.equal(payload2.defaultExpiryDays, null);
  assert.equal(payload2.expiryExactAt, null);
  assert.equal(payload2.intakeChildExpiryMode, 'custom');
  assert.equal(payload2.intakeChildExpiryExactAt, childExactTs);
  assert.equal(payload2.intakeChildExpiryDays, null);
  assert.equal(saved2.intakeChildExpiryExactAt, childExactTs);

  // 3. Invalid combinations rejected client-side before RPC
  const badInputs: Partial<CustomerPortalSaveProfileInput>[] = [
    { expiryMode: 'exact_datetime', expiryExactAt: null },
    { expiryMode: 'exact_datetime', expiryExactAt: 'not-a-date' },
    { expiryMode: 'days', defaultExpiryDays: null },
    { expiryMode: 'never', expiryExactAt: exactTs },
    { intakeChildExpiryMode: 'days', intakeChildExpiryDays: null },
    { intakeChildExpiryMode: 'custom', intakeChildExpiryDays: 7, intakeChildExpiryExactAt: childExactTs },
    { intakeChildExpiryMode: 'follow_mother', intakeChildExpiryOffsetDays: -366 },
  ];
  for (const bad of badInputs) {
    await assert.rejects(
      saveCustomerPortalProfile(mock2.scope, {
        name: '非法配置',
        fieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
        notice: BASE_NOTICE_INPUT,
        ...bad,
      }, OP_ID, SIGNAL),
      /活动设定档资料无效/,
    );
  }
});

test('resolveProfileExactDateTimeForEvent and sanitizeCrossEventNoticeImages handle same-event and cross-event reuse', () => {
  const nowMs = Date.parse('2026-12-15T12:00:00Z');
  const pastExact = '2026-12-01T15:00:00Z';
  const futureExact = '2026-12-25T15:00:00Z';
  const newEventEnd = '2026-12-31T08:00:00Z';

  // Same event: restores exact datetime verbatim even if already expired
  assert.deepEqual(
    resolveProfileExactDateTimeForEvent({
      exactAt: pastExact,
      profileEventId: EVENT_1,
      currentEventId: EVENT_1,
      currentEventEndsAt: newEventEnd,
      nowMs,
    }),
    { resolvedAt: pastExact, adaptedToEventEnd: false },
  );

  // Cross event + expired exact datetime -> snaps to currentEventEndsAt with adaptedToEventEnd=true
  assert.deepEqual(
    resolveProfileExactDateTimeForEvent({
      exactAt: pastExact,
      profileEventId: EVENT_1,
      currentEventId: EVENT_2,
      currentEventEndsAt: newEventEnd,
      nowMs,
    }),
    { resolvedAt: newEventEnd, adaptedToEventEnd: true },
  );

  // Cross event + expired exact datetime + boundary exact === nowMs -> snaps to currentEventEndsAt
  assert.deepEqual(
    resolveProfileExactDateTimeForEvent({
      exactAt: '2026-12-15T12:00:00Z',
      profileEventId: EVENT_1,
      currentEventId: EVENT_2,
      currentEventEndsAt: newEventEnd,
      nowMs,
    }),
    { resolvedAt: newEventEnd, adaptedToEventEnd: true },
  );

  // Cross event + future exact datetime -> keeps exact datetime verbatim
  assert.deepEqual(
    resolveProfileExactDateTimeForEvent({
      exactAt: futureExact,
      profileEventId: EVENT_1,
      currentEventId: EVENT_2,
      currentEventEndsAt: newEventEnd,
      nowMs,
    }),
    { resolvedAt: futureExact, adaptedToEventEnd: false },
  );

  // Cross event + expired exact datetime + no currentEventEndsAt -> returns null with adaptedToEventEnd=true
  assert.deepEqual(
    resolveProfileExactDateTimeForEvent({
      exactAt: pastExact,
      profileEventId: EVENT_1,
      currentEventId: EVENT_2,
      currentEventEndsAt: null,
      nowMs,
    }),
    { resolvedAt: null, adaptedToEventEnd: true },
  );

  // Notice images: preserved in same event, cleared cross-event
  const imgs = [`${TEAM_ID}/${EVENT_1}/${USER_ID}/${OP_ID}.png`];
  assert.deepEqual(sanitizeCrossEventNoticeImages(imgs, EVENT_1, EVENT_1), imgs);
  assert.deepEqual(sanitizeCrossEventNoticeImages(imgs, undefined, EVENT_1), imgs);
  assert.deepEqual(sanitizeCrossEventNoticeImages(imgs, EVENT_1, EVENT_2), []);
  assert.deepEqual(sanitizeCrossEventNoticeImages([], EVENT_1, EVENT_1), []);
});

test('serializeIntakePayload and decodeCustomerPortalIntakeLinkSummary handle follow_mother offsets, custom modes, and visibility flags', () => {
  const baseInput: CustomerPortalIntakeLinkPayloadInput = {
    label: '测试母链接',
    expiresAt: '2099-05-10T15:00:00Z',
    maxClaims: 20,
    maxVisits: 100,
    verificationMode: 'none',
    accessMode: 'editable',
    childExpiryMode: 'follow_mother',
  };

  // follow_mother with negative/zero/positive offsets + showTeamName/showEventName
  for (const offset of [-3, 0, 5]) {
    const serialized = serializeIntakePayload({
      ...baseInput,
      childExpiryMode: 'follow_mother',
      childExpiryOffsetDays: offset,
      showTeamName: true,
      showEventName: false,
    });
    assert.equal(serialized.childExpiryMode, 'follow_mother');
    assert.equal(serialized.childExpiryDays, null);
    assert.equal(serialized.childExpiryOffsetDays, offset);
    assert.equal(serialized.showTeamName, true);
    assert.equal(serialized.showEventName, false);

    const decoded = decodeCustomerPortalIntakeLinkSummary(makeWireIntakeSummary({
      childExpiryMode: 'follow_mother',
      childExpiryOffsetDays: offset,
      showTeamName: true,
      showEventName: false,
    }));
    assert.equal(decoded.childExpiryMode, 'follow_mother');
    assert.equal(decoded.childExpiryOffsetDays, offset);
    assert.equal(decoded.showTeamName, true);
    assert.equal(decoded.showEventName, false);
  }

  for (const badOffset of [-366, 366, 1.5]) {
    assert.throws(() => serializeIntakePayload({
      ...baseInput,
      childExpiryMode: 'follow_mother',
      childExpiryOffsetDays: badOffset,
    }), /偏移天数/);
  }

  // custom: 0 days -> null (long-term), 7 days -> 7, exact datetime -> exactAt
  const customZero = serializeIntakePayload({ ...baseInput, childExpiryMode: 'custom', childExpiryDays: 0 });
  assert.equal(customZero.childExpiryMode, 'custom');
  assert.equal(customZero.childExpiryDays, null);
  assert.equal(customZero.childExpiryExactAt, null);

  const customDays = serializeIntakePayload({ ...baseInput, childExpiryMode: 'custom', childExpiryDays: 7 });
  assert.equal(customDays.childExpiryDays, 7);
  assert.equal(customDays.childExpiryExactAt, null);

  const exactAt = '2099-05-20T12:00:00Z';
  const customExact = serializeIntakePayload({ ...baseInput, childExpiryMode: 'custom', childExpiryExactAt: exactAt });
  assert.equal(customExact.childExpiryDays, null);
  assert.equal(customExact.childExpiryExactAt, exactAt);

  assert.throws(() => serializeIntakePayload({
    ...baseInput,
    childExpiryMode: 'custom',
    childExpiryDays: 7,
    childExpiryExactAt: exactAt,
  }), /不能同时指定/);
  assert.throws(() => serializeIntakePayload({
    ...baseInput,
    childExpiryMode: 'custom',
    childExpiryExactAt: 'bad-date',
  }), /截止时间/);

  // Decode custom summaries & reject inconsistent wire rows
  assert.equal(
    decodeCustomerPortalIntakeLinkSummary(makeWireIntakeSummary({ childExpiryMode: 'custom', childExpiryDays: null, childExpiryExactAt: null })).childExpiryDays,
    null,
  );
  assert.equal(
    decodeCustomerPortalIntakeLinkSummary(makeWireIntakeSummary({ childExpiryMode: 'custom', childExpiryDays: 7, childExpiryExactAt: null })).childExpiryDays,
    7,
  );
  assert.equal(
    decodeCustomerPortalIntakeLinkSummary(makeWireIntakeSummary({ childExpiryMode: 'custom', childExpiryDays: null, childExpiryExactAt: exactAt })).childExpiryExactAt,
    exactAt,
  );
  assert.throws(() => decodeCustomerPortalIntakeLinkSummary(makeWireIntakeSummary({
    childExpiryMode: 'custom',
    childExpiryDays: 7,
    childExpiryExactAt: exactAt,
  })));
  assert.throws(() => decodeCustomerPortalIntakeLinkSummary(makeWireIntakeSummary({
    childExpiryMode: 'custom',
    childExpiryOffsetDays: 2,
  })));
});

test('decodeIntakeSnapshot enforces showTeamName/showEventName redaction and allows empty eventName iff showEventName is false', () => {
  const baseSnap = {
    intakeId: INTAKE_ID,
    label: '招单入口',
    eventName: 'C109',
    eventStatus: 'prepared',
    eventPriorityMode: 'five_tier',
    available: true,
    unavailableReason: null,
    canRecoverExisting: true,
    claimCount: 1,
    maxClaims: 20,
    accessMode: 'editable',
    verificationMode: 'none',
    verificationQuestion: '',
    notice: null,
    expiresAt: null,
  };

  // Legacy payload omitting new flags defaults safely
  const legacy = decodeIntakeSnapshot(baseSnap);
  assert.equal(legacy.showTeamName, false);
  assert.equal(legacy.showEventName, true);
  assert.equal(legacy.teamName, null);
  assert.equal(legacy.eventName, 'C109');

  // All 4 valid combinations
  const ff = decodeIntakeSnapshot({ ...baseSnap, showTeamName: false, teamName: null, showEventName: false, eventName: '' });
  assert.equal(ff.showTeamName, false);
  assert.equal(ff.teamName, null);
  assert.equal(ff.showEventName, false);
  assert.equal(ff.eventName, '');

  const ft = decodeIntakeSnapshot({ ...baseSnap, showTeamName: false, teamName: null, showEventName: true, eventName: 'C109' });
  assert.equal(ft.teamName, null);
  assert.equal(ft.eventName, 'C109');

  const tf = decodeIntakeSnapshot({ ...baseSnap, showTeamName: true, teamName: '星光跑摊队', showEventName: false, eventName: '' });
  assert.equal(tf.showTeamName, true);
  assert.equal(tf.teamName, '星光跑摊队');
  assert.equal(tf.showEventName, false);
  assert.equal(tf.eventName, '');

  const tt = decodeIntakeSnapshot({ ...baseSnap, showTeamName: true, teamName: '星光跑摊队', showEventName: true, eventName: 'C109' });
  assert.equal(tt.teamName, '星光跑摊队');
  assert.equal(tt.eventName, 'C109');

  // Empty eventName rejected when showEventName === true
  assert.throws(() => decodeIntakeSnapshot({ ...baseSnap, showTeamName: false, teamName: null, showEventName: true, eventName: '' }));
  assert.throws(() => decodeIntakeSnapshot({ ...baseSnap, showTeamName: false, teamName: null, showEventName: true, eventName: '   ' }));
  // Leaked teamName rejected when showTeamName === false
  assert.throws(() => decodeIntakeSnapshot({ ...baseSnap, showTeamName: false, teamName: '泄露的团队名', showEventName: true, eventName: 'C109' }));
  // Missing teamName rejected when showTeamName === true
  assert.throws(() => decodeIntakeSnapshot({ ...baseSnap, showTeamName: true, teamName: null, showEventName: true, eventName: 'C109' }));
  assert.throws(() => decodeIntakeSnapshot({ ...baseSnap, showTeamName: true, teamName: '  ', showEventName: true, eventName: 'C109' }));
});

test('LinkRuleEditor expiry helpers preserve custom relative days (e.g. 14d) and until_event_end on preset update', () => {
  const nowMs = Date.parse('2026-12-10T00:00:00.000Z');
  const eventEndsAt = '2026-12-31T08:00:00.000Z';
  const fallback = '2026-12-24T00:00:00.000Z';

  // Custom relative days (14d, 1d, 90d) convert to a concrete deadline for link creation while
  // keeping `preservedPresetExpiry` so updating notice alone does NOT freeze the preset to `exact_datetime`.
  for (const days of [1, 14, 90]) {
    const applied = applyProfileExpiryToLinkEditor(
      { expiryMode: 'days', defaultExpiryDays: days, expiryExactAt: null, sourceEventId: EVENT_1 },
      { currentEventId: EVENT_1, currentEventEndsAt: eventEndsAt, fallbackCustomExpiry: fallback, nowMs },
    );
    assert.equal(applied.expiry, 'custom');
    assert.equal(applied.customExpiry, new Date(nowMs + days * 24 * 60 * 60 * 1000).toISOString());
    assert.deepEqual(applied.preservedPresetExpiry, { mode: 'days', days });
    assert.equal(applied.adaptedExpiryNote, '');

    assert.deepEqual(
      resolveLinkEditorPresetExpiry({
        expiry: applied.expiry,
        customExpiryIso: applied.customExpiry,
        keepExactAt: null,
        preservedPresetExpiry: applied.preservedPresetExpiry,
      }),
      { expiryMode: 'days', defaultExpiryDays: days, expiryExactAt: null },
    );
  }

  // Once the user edits the datetime control (`preservedPresetExpiry` cleared), preset updates write `exact_datetime`.
  assert.deepEqual(
    resolveLinkEditorPresetExpiry({
      expiry: 'custom',
      customExpiryIso: '2026-12-25T12:00:00.000Z',
      keepExactAt: null,
      preservedPresetExpiry: null,
    }),
    { expiryMode: 'exact_datetime', defaultExpiryDays: null, expiryExactAt: '2026-12-25T12:00:00.000Z' },
  );

  // Built-in 7d, 30d, never, and exact_datetime presets do not need `preservedPresetExpiry`.
  const sevenDay = defaultExpiryDaysToLinkExpiryState(7, nowMs);
  assert.equal(sevenDay.expiry, '7d');
  assert.equal(sevenDay.preservedPresetExpiry, null);

  const thirtyDay = defaultExpiryDaysToLinkExpiryState(30, nowMs);
  assert.equal(thirtyDay.expiry, '30d');
  assert.equal(thirtyDay.preservedPresetExpiry, null);

  const neverState = defaultExpiryDaysToLinkExpiryState(null, nowMs);
  assert.equal(neverState.expiry, 'none');
  assert.equal(neverState.preservedPresetExpiry, null);

  // `until_event_end` preset also stays `until_event_end` until expiry is edited (with or without eventEndsAt).
  const untilEndWithDate = applyProfileExpiryToLinkEditor(
    { expiryMode: 'until_event_end', defaultExpiryDays: null, expiryExactAt: null, sourceEventId: EVENT_1 },
    { currentEventId: EVENT_1, currentEventEndsAt: eventEndsAt, fallbackCustomExpiry: fallback, nowMs },
  );
  assert.equal(untilEndWithDate.expiry, 'custom');
  assert.equal(untilEndWithDate.customExpiry, eventEndsAt);
  assert.deepEqual(untilEndWithDate.preservedPresetExpiry, { mode: 'until_event_end' });
  assert.deepEqual(
    resolveLinkEditorPresetExpiry({
      expiry: untilEndWithDate.expiry,
      customExpiryIso: untilEndWithDate.customExpiry,
      keepExactAt: null,
      preservedPresetExpiry: untilEndWithDate.preservedPresetExpiry,
    }),
    { expiryMode: 'until_event_end', defaultExpiryDays: null, expiryExactAt: null },
  );

  const untilEndWithoutDate = applyProfileExpiryToLinkEditor(
    { expiryMode: 'until_event_end', defaultExpiryDays: null, expiryExactAt: null, sourceEventId: EVENT_1 },
    { currentEventId: EVENT_1, currentEventEndsAt: null, fallbackCustomExpiry: fallback, nowMs },
  );
  assert.equal(untilEndWithoutDate.expiry, 'none');
  assert.deepEqual(untilEndWithoutDate.preservedPresetExpiry, { mode: 'until_event_end' });
  assert.deepEqual(
    resolveLinkEditorPresetExpiry({
      expiry: untilEndWithoutDate.expiry,
      customExpiryIso: null,
      keepExactAt: null,
      preservedPresetExpiry: untilEndWithoutDate.preservedPresetExpiry,
    }),
    { expiryMode: 'until_event_end', defaultExpiryDays: null, expiryExactAt: null },
  );
});

test('EventSettingsPanel profile expiry resolution blocks silent fallback to never for exact_datetime and until_event_end', () => {
  const nowMs = Date.parse('2026-12-10T00:00:00.000Z');
  const eventEndsAt = '2026-12-22T06:00:00.000Z';

  // Relative days & never apply directly as before.
  assert.deepEqual(
    resolveEventSettingsProfileExpiry(
      { name: '14天规则', expiryMode: 'days', defaultExpiryDays: 14, expiryExactAt: null, sourceEventId: EVENT_1 },
      { currentEventId: EVENT_1, currentEventEndsAt: eventEndsAt, nowMs },
    ),
    { kind: 'direct', choice: 'custom', customDays: '14' },
  );
  assert.deepEqual(
    resolveEventSettingsProfileExpiry(
      { name: '不设期限规则', expiryMode: 'never', defaultExpiryDays: null, expiryExactAt: null, sourceEventId: EVENT_1 },
      { currentEventId: EVENT_1, currentEventEndsAt: eventEndsAt, nowMs },
    ),
    { kind: 'direct', choice: 'none', customDays: '14' },
  );

  // `exact_datetime` requires explicit confirmation instead of silently setting `choice: 'none'`.
  const exactRes = resolveEventSettingsProfileExpiry(
    {
      name: '截单日期模板',
      expiryMode: 'exact_datetime',
      defaultExpiryDays: null,
      expiryExactAt: '2026-12-20T12:00:00.000Z',
      sourceEventId: EVENT_1,
    },
    { currentEventId: EVENT_1, currentEventEndsAt: eventEndsAt, nowMs },
  );
  assert.equal(exactRes.kind, 'requires_confirmation');
  assert.deepEqual(exactRes.preservedPresetExpiry, {
    mode: 'exact_datetime',
    exactAt: '2026-12-20T12:00:00.000Z',
  });
  assert.equal(exactRes.confirmation.mode, 'exact_datetime');
  assert.equal(exactRes.confirmation.targetAt, '2026-12-20T12:00:00.000Z');
  assert.equal(exactRes.confirmation.adaptedToEventEnd, false);
  assert.equal(exactRes.confirmation.suggestedDays, 11);
  assert.match(eventSettingsExpiryConfirmationError(exactRes.confirmation), /指定具体日期时间/);

  // Cross-event expired `exact_datetime` adapts its target & suggestion to current eventEndsAt.
  const expiredRemoteRes = resolveEventSettingsProfileExpiry(
    {
      name: '上场截单模板',
      expiryMode: 'exact_datetime',
      defaultExpiryDays: null,
      expiryExactAt: '2026-11-01T12:00:00.000Z',
      sourceEventId: EVENT_2,
    },
    { currentEventId: EVENT_1, currentEventEndsAt: eventEndsAt, nowMs },
  );
  assert.equal(expiredRemoteRes.kind, 'requires_confirmation');
  assert.equal(expiredRemoteRes.confirmation.adaptedToEventEnd, true);
  assert.equal(expiredRemoteRes.confirmation.targetAt, eventEndsAt);
  assert.equal(expiredRemoteRes.confirmation.suggestedDays, 13);
  assert.equal(expiredRemoteRes.preservedPresetExpiry.exactAt, eventEndsAt);

  // `until_event_end` also requires explicit confirmation and offers bounded suggestedDays when eventEndsAt is future.
  const untilEndRes = resolveEventSettingsProfileExpiry(
    {
      name: '活动结束截止',
      expiryMode: 'until_event_end',
      defaultExpiryDays: null,
      expiryExactAt: null,
      sourceEventId: EVENT_1,
    },
    { currentEventId: EVENT_1, currentEventEndsAt: eventEndsAt, nowMs },
  );
  assert.equal(untilEndRes.kind, 'requires_confirmation');
  assert.deepEqual(untilEndRes.preservedPresetExpiry, { mode: 'until_event_end', exactAt: null });
  assert.equal(untilEndRes.confirmation.targetAt, eventEndsAt);
  assert.equal(untilEndRes.confirmation.suggestedDays, 13);
  assert.match(eventSettingsExpiryConfirmationError(untilEndRes.confirmation), /直到活动结束/);

  // Missing or past eventEndsAt yields suggestedDays: null while still blocking silent fallback to 'none'.
  const untilEndNoDate = resolveEventSettingsProfileExpiry(
    {
      name: '活动结束截止',
      expiryMode: 'until_event_end',
      defaultExpiryDays: null,
      expiryExactAt: null,
      sourceEventId: EVENT_1,
    },
    { currentEventId: EVENT_1, currentEventEndsAt: null, nowMs },
  );
  assert.equal(untilEndNoDate.kind, 'requires_confirmation');
  assert.equal(untilEndNoDate.confirmation.targetAt, null);
  assert.equal(untilEndNoDate.confirmation.suggestedDays, null);

  // Post-save / mount-time preset matching drops exact_datetime, until_event_end, and mismatched days
  // so saving event settings cannot leave a non-relative preset tracked without preservedPresetExpiry.
  assert.equal(profileExpiryMatchesEventSettings({ expiryMode: 'days', defaultExpiryDays: 14 }, 14), true);
  assert.equal(profileExpiryMatchesEventSettings({ expiryMode: 'days', defaultExpiryDays: 14 }, 30), false);
  assert.equal(profileExpiryMatchesEventSettings({ expiryMode: 'never', defaultExpiryDays: null }, null), true);
  assert.equal(profileExpiryMatchesEventSettings({ expiryMode: 'never', defaultExpiryDays: null }, 30), false);
  assert.equal(profileExpiryMatchesEventSettings({ expiryMode: 'exact_datetime', defaultExpiryDays: null }, null), false);
  assert.equal(profileExpiryMatchesEventSettings({ expiryMode: 'exact_datetime', defaultExpiryDays: null }, 14), false);
  assert.equal(profileExpiryMatchesEventSettings({ expiryMode: 'until_event_end', defaultExpiryDays: null }, null), false);
  assert.equal(profileExpiryMatchesEventSettings({ expiryMode: 'until_event_end', defaultExpiryDays: null }, 14), false);
});
