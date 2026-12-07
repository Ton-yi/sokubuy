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
  filterProfilesByScope,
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
